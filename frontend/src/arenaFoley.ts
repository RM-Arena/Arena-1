import type {Frame,MatchEvent,Robot} from './types';
import {bankId,cues,sampleRate} from './foleyCues';
import {isBuyback} from './buyback';

type Cue=keyof typeof cues;
type Location={x:number;y:number;z?:number};
type SpatialVoice={source:AudioBufferSourceNode;gain:GainNode;panner:PannerNode;filter:BiquadFilterNode;room:GainNode};
type Loop=SpatialVoice&{seen:number;lastActive:number};
type Motion={yaw:number;pitch:number;arm?:number[];aux?:number[];legs?:number[];fold:number;grounded:boolean;vz:number};
type Family='ball'|'heavy'|'tower'|'plate'|'bounce'|'body';
const count:Record<Family,number>={ball:5,heavy:3,tower:5,plate:5,bounce:4,body:4};
const clamp=(v:number,min=0,max=1)=>Math.max(min,Math.min(max,v));
const delta=(a:number,b:number)=>Math.abs(Math.atan2(Math.sin(a-b),Math.cos(a-b)));
const driveSpeed=(r:Robot)=>Math.hypot(r.vx,r.vy)+.16*Math.abs(r.angular_velocity?.[2]??0);
// A cached bank must never be decoded with offsets from another build.
const url=`/assets/audio/match-foley.wav?v=${bankId}`;

// Mechanical event sounds and moving sources share one decode. No timers hold
// individual voices alive. Web Audio's clock controls playback, pause and fades.
export class ArenaFoley {
  private bank:AudioBuffer|null=null;
  private error:string|null=null;
  private loading=false;
  private shots=new Set<SpatialVoice>();
  private gate:AudioBufferSourceNode|null=null;
  private loops=new Map<string,Loop>();
  private previous=new Map<string,Motion>();
  private last=new Map<string,number>();
  private variants=new Map<Family,number>();
  private flywheels=new Map<string,number>();
  private buybackTicks=new Map<string,number>();
  private buybacks=0;
  private eventTicks=new Map<string,number>();
  private runeProgress=new Set<string>();
  private detail:GainNode;
  private reports={runeHits:0,runeActivations:0,knockouts:0,outposts:0};
  private listener={x:0,y:6,z:6};
  private pilot:string|null=null;
  private frame:Frame|null=null;
  private generation='';
  private update=0;
  private played=0;
  private dropped=0;

  constructor(private ctx:AudioContext,private direct:AudioNode,private wet:AudioNode){
    this.detail=ctx.createGain();
    this.detail.gain.value=1;
    this.detail.connect(direct);
  }
  async preload(){
    if(this.loading||this.bank)return;
    this.loading=true;
    try{
      const response=await fetch(url);
      if(!response.ok)throw Error('未找到机械音效');
      const decoded=await this.ctx.decodeAudioData(await response.arrayBuffer());
      if(this.ctx.state==='closed')return;
      this.bank=decoded;
      this.error=null;
    }catch(e){this.error=String(e);}
    finally{this.loading=false;}
  }
  get diagnostics(){
    return {ready:!!this.bank,error:this.error,active:this.shots.size,loops:this.loops.size,
      played:this.played,dropped:this.dropped,buybacks:this.buybacks,...this.reports,
      drones:[...this.loops.keys()].filter(k=>k.startsWith('rotor:')).length};
  }
  listen(p:{x:number;y:number;z:number},pilot?:string|null){
    this.listener.x=p.x;this.listener.y=p.y;this.listener.z=p.z;this.pilot=pilot??null;
  }
  private position(panner:PannerNode,at:Location){
    const x=at.x-(this.frame?.arena.width??28)*.5,y=at.z??.4,z=at.y-(this.frame?.arena.height??15)*.5;
    panner.positionX.value=x;panner.positionY.value=y;panner.positionZ.value=z;
  }
  private distance(at:Location){
    const x=at.x-(this.frame?.arena.width??28)*.5,z=at.y-(this.frame?.arena.height??15)*.5;
    return Math.hypot(x-this.listener.x,(at.z??.4)-this.listener.y,z-this.listener.z);
  }
  private voice(ambient:boolean,important=false):SpatialVoice{
    const c=this.ctx,source=c.createBufferSource(),gain=c.createGain(),panner=c.createPanner();
    const room=c.createGain(),filter=c.createBiquadFilter();
    source.buffer=this.bank;
    filter.type='lowpass';filter.Q.value=-3;
    panner.panningModel='equalpower';panner.distanceModel='inverse';
    panner.refDistance=4;panner.maxDistance=48;panner.rolloffFactor=.85;
    source.connect(filter).connect(gain);
    const bus=important?this.direct:this.detail;
    if(ambient)gain.connect(bus);
    else {gain.connect(panner);panner.connect(bus);panner.connect(room).connect(this.wet);}
    const v={source,gain,panner,room,filter};
    source.onended=()=>{
      this.shots.delete(v);
      source.disconnect();gain.disconnect();panner.disconnect();filter.disconnect();room.disconnect();
    };
    return v;
  }
  private stop(v:SpatialVoice){
    const t=this.ctx.currentTime;
    v.gain.gain.cancelScheduledValues(t);v.gain.gain.setTargetAtTime(0,t,.024);
    v.source.stop(t+.13);
  }
  clear(tails=false){
    this.buybackTicks.clear();
    this.eventTicks.clear();this.runeProgress.clear();
    if(!this.frame&&!this.shots.size&&!this.loops.size)return;
    if(!tails){
      this.detail.gain.cancelScheduledValues(this.ctx.currentTime);
      this.detail.gain.setTargetAtTime(1,this.ctx.currentTime,.02);
    }
    for(const v of this.loops.values())this.stop(v);
    if(!tails){
      for(const v of this.shots)this.stop(v);
      this.shots.clear();
    }
    this.loops.clear();this.last.clear();this.previous.clear();this.flywheels.clear();
    this.frame=null;
  }
  private next(family:Family):Cue{
    const n=count[family],last=this.variants.get(family)??0;
    const index=(last+1+Math.floor(Math.random()*(n-1)))%n;
    this.variants.set(family,index);
    return (family+index) as Cue;
  }
  private once(cue:Cue,where:Location|null,gain:number,rate:number,send:number,delay=0,important=false,rampTo?:number){
    const now=this.ctx.currentTime;
    // A full burst of heavy fire still leaves six slots for direct reports.
    const limit=important?(where?43:49):39;
    if(!this.bank||this.shots.size>=limit){this.dropped++;return;}
    const d=where?this.distance(where):0,v=this.voice(!where,important);
    const [first,length]=cues[cue];
    if(where)this.position(v.panner,where);
    v.filter.frequency.value=clamp(15800/(1+d*.076),3200,15800);
    v.room.gain.value=send*(1+Math.min(d*.042,.8));
    v.gain.gain.value=gain;
    v.source.playbackRate.value=rate;
    this.shots.add(v);
    // The distant answer arrives after the launch. Keep local feedback immediate.
    const start=now+.002+delay+Math.min(.045,d/343);
    if(rampTo){
      v.source.playbackRate.setValueAtTime(rate,start);
      v.source.playbackRate.exponentialRampToValueAtTime(rampTo,start+.31);
    }
    v.source.start(start,first/sampleRate,length/sampleRate);
    this.played++;
  }
  private allowed(key:string,seconds:number){
    const t=this.ctx.currentTime;
    if(t-(this.last.get(key)??-10)<seconds)return false;
    this.last.set(key,t);return true;
  }
  // A judgement needs a direct report in addition to its localised physical
  // impact. A wide camera or a busy firefight must not bury it. Duck only
  // machinery and incidental impacts, also in the recorded mix.
  private report(cue:Cue,level:number,rate=1,delay=0){
    const gain=this.detail.gain,t=this.ctx.currentTime;
    gain.cancelScheduledValues(t);
    gain.setTargetAtTime(.49,t,.012);
    gain.setTargetAtTime(1,t+delay+.19,.072);
    this.once(cue,null,level,rate,0,delay,true);
  }
  // The mechanical gate is cued before the first simulation frame.
  // Keep it independent of the field loop, which is reset during pre-roll.
  startGate(){
    if(!this.bank)return false;
    this.cancelGate();
    const node=this.ctx.createBufferSource(),[first,length]=cues.launchGate;
    this.gate=node;node.buffer=this.bank;node.connect(this.direct);
    node.onended=()=>{node.disconnect();if(this.gate===node)this.gate=null;};
    node.start(this.ctx.currentTime+.004,first/sampleRate,length/sampleRate);
    return true;
  }
  cancelGate(){
    this.gate?.stop();
    this.gate=null;
  }
  private fresh(key:string,tick:number){
    if(this.eventTicks.get(key)===tick)return false;
    this.eventTicks.set(key,tick);
    return true;
  }
  private structure(kind:'outpost'|'base',team:string|undefined){
    if(team!=='red'&&team!=='blue')return null;
    return (kind==='outpost'?this.frame?.outposts:this.frame?.bases)?.[team]??null;
  }
  private towerDown(team:string|undefined){
    if(!this.allowed('outpost-down:'+team,.4))return;
    this.reports.outposts++;
    this.once('break',this.structure('outpost',team),.68,.8,.56,0,true);
    this.report('towerDown',.94);
  }
  private openShell(team:string|undefined){
    if(!this.allowed('shell:'+team,.44))return;
    const where=this.structure('base',team);
    this.once('release',where,.62,.78,.34,0,true);
    this.once('lock',where,.57,1.02,.42,.27,true);
    this.report('moduleLock',.48,.72,.1);
  }
  play(e:MatchEvent){
    if(!this.bank)return;
    const actor=e.robot&&e.x===undefined?this.frame?.robots.find(r=>r.id===e.robot):null;
    const at:Location|null=e.x!==undefined&&e.y!==undefined?{x:e.x,y:e.y,z:e.z}:actor||null;
    const own=!!this.pilot&&e.robot===this.pilot;
    const id=e.robot??e.team??'world',v=.94+Math.random()*.12;
    // A frame may contain several actors. Only chatter from the *same*
    // mechanism is rate limited. Nearby impacts must not silence a teammate.
    const subTick=clamp((e.time??0)-e.tick*.05,0,.045)*.46;
    switch(e.type){
      case 'rune_start':
        this.runeProgress.delete(id);
        if(this.fresh('rune-start:'+id,e.tick)){
          this.once('slide',this.frame?.arena.rune??null,.36,.64,.28,0,true,1.52);
          this.report('lock',.3,1.28,.13);
        }
        return;
      case 'rune_hit':{
        const arm=(e as MatchEvent&{arm?:number}).arm??0;
        const key='rune:'+e.team+':'+arm+':'+id;
        if(!this.fresh(key,e.tick))return;
        const contact=e.x!==undefined&&e.y!==undefined?at:this.frame?.arena.rune??null;
        this.once(arm%2?'runePlate1':'runePlate0',contact,e.valid?.92:.48,v,.39,subTick,!!e.valid);
        if(e.valid){
          this.reports.runeHits++;
          this.runeProgress.add(e.team??id);
          this.report('runeLit',own?.88:.65,1,subTick+.021);
        }
        return;
      }
      case 'rune_reset':
        // The timer can replace a target every 2.5 s when nobody is
        // shooting. Only losing a real streak needs a failure report.
        if(this.runeProgress.delete(id))this.report('runeReset',.52);
        return;
      case 'rune_activated':{
        if(!this.fresh('rune-on:'+id,e.tick))return;
        this.runeProgress.delete(id);this.reports.runeActivations++;
        const large=(e as MatchEvent&{mode?:string}).mode==='large';
        const where=this.frame?.arena.rune??at;
        this.once('release',where,.56,large?.72:1.04,.5,.026,true);
        this.report('runeOn',large?1.02:.84,large?.81:1,.061);
        if(large)this.once('tower3',where,.46,1.44,.42,.26,true);
        return;
      }
      case 'shot':{
        const heavy=e.role==='heavy'||e.role==='hero';
        if(e.robot)this.flywheels.set(e.robot,this.ctx.currentTime);
        if(!this.allowed('shot:'+id,heavy?.055:.018))return;
        this.once(this.next(heavy?'heavy':'ball'),at,(heavy?.96:.64)*(own?1.08:1),
          v*(e.role==='aerial'?1.14:e.role==='sentry'?.93:1),.52,own?0:subTick,own||heavy);
        return;
      }
      case 'hit':case 'base_hit':case 'outpost_hit':{
        const big=(e.damage??0)>=60,structure=e.type!=='hit';
        if(!this.allowed(e.type+':'+id+':'+(e.source??''),.014))return;
        this.once(this.next(structure?'tower':'plate'),at,(big?.92:.65)*(own?1.18:1),
          v*(big?.80:1)*(e.type==='base_hit'?.91:1),.53,subTick,own||big);
        if(big)this.once(this.next('body'),at,.42,.96*v,.28,.015);
        return;
      }
      case 'impact':
        if(this.allowed('floor:'+id,.022))this.once(this.next('bounce'),at,.34,v,.37,subTick);
        return;
      case 'collision':{
        const impulse=e.impulse_n_s??12;
        if(impulse<5||!this.allowed('collision:'+id,.17))return;
        const k=clamp((impulse-5)/35);
        this.once(this.next('body'),at,.085+.60*k,v*(1.13-.33*k),.26);
        return;
      }
      case 'destroy':{
        if(!this.fresh('loss:'+id,e.tick))return;
        this.reports.knockouts++;
        if(e.robot)this.flywheels.delete(e.robot);
        this.once('break',at,.62,.98*v,.49,0,true);
        // Keep the radio cut-out short so first blood and multi-kill
        // announcements can follow without a second voice underneath.
        const front=own||!!this.pilot&&this.pilot===e.killer;
        if(front||this.allowed('knockout-mix',.11))this.report('knockout',front?.98:.8,own?.83:1);
        return;
      }
      case 'explosion':
        if(this.allowed('blast:'+id,.18))this.once('break',at,.82,.92*v,.55,0,true);
        return;
      case 'outpost_destroyed':
        if(this.fresh('outpost-down:'+id,e.tick))this.towerDown(e.team);
        return;
      case 'outpost_rebuilt':{
        const position=(e as MatchEvent&{position?:string}).position;
        if(!this.fresh('rebuild:'+(position??id),e.tick))return;
        const team=position?.split('_')[0]??e.team;
        this.once('release',this.structure('outpost',team),.55,.91,.51,0,true);
        this.report('rebuild',.84);
        return;
      }
      case 'base_armor_opened':
        this.openShell(e.team);return;
      case 'finish':
        if(e.reason==='base_destroyed'&&this.fresh('base-down',e.tick))this.report('towerDown',1.08,.69);
        return;
      case 'drone_strike':{
        if(!e.valid||!this.allowed('drone-strike:'+e.drone,.075))return;
        const target=this.structure(e.target==='base'?'base':'outpost',e.target_team);
        this.once('runePlate1',target,.51,.71,.44);
        this.once('hiss',target,.22,1.31,.25,.028);
        return;
      }
      case 'overheat':case 'remote_heal':
        if(this.allowed('vent:'+id,.52))this.once('hiss',at,own?.19:.10,.68*v,.19);
        return;
      case 'respawn':
        if(!isBuyback(e)){
          if(this.allowed('latch:'+id,.20))this.once('lock',at,.26,1.08*v,.32);
          return;
        }
        if(this.buybackTicks.get(id)===e.tick)return;
        this.buybackTicks.set(id,e.tick);
        this.buybacks++;
        // A heavy release and sharp double latch locate the returning chassis.
        // The central servo wind-up and brass click stay audible in a wide
        // broadcast shot. Simultaneous purchases share that central layer.
        this.once('release',at,own?.72:.9,.75,.46,0,true);
        if(this.allowed('buyback-mix',.38)){
          this.once('slide',null,.52,.54,0,.035,true,1.88);
          this.once('tower1',null,.43,1.96,0,.31,true);
        }
        this.once('lock',at,.74,1.32,.35,.42,true);
        return;
      case 'unit_pickup':case 'rescue_grip':case 'launcher_fitted':case 'assembly_start':
      case 'ammo_delivered':case 'posture':case 'jump':
        if(this.allowed('latch:'+id,.20))this.once('lock',at,e.type==='jump'?.14:.26,1.08*v,.32);
        return;
      case 'launcher_installed':case 'assembly_success':
        if(this.fresh(e.type+':'+id,e.tick))this.report('moduleLock',.66,e.type==='launcher_installed'?.84:1);
        return;
      case 'assembly_failed':
        if(this.allowed('assembly-fail:'+id,.38))this.report('runeReset',.55,.74);
        return;
    }
  }
  private loop(key:string,cue:Cue,where:Location,level:number,rate:number,brightness=6500){
    if(!Number.isFinite(rate)||!Number.isFinite(level))return;
    const c=this.ctx,t=c.currentTime;
    let v=this.loops.get(key);
    if(!v){
      v={...this.voice(false),seen:this.update,lastActive:t};
      const [first,length]=cues[cue];
      v.source.loop=true;v.source.loopStart=first/sampleRate;v.source.loopEnd=(first+length)/sampleRate;
      v.gain.gain.value=0;v.room.gain.value=.27;
      v.source.playbackRate.value=rate;
      v.source.start(t,v.source.loopStart+Math.random()*length/sampleRate*.83);
      this.loops.set(key,v);
    }
    v.seen=this.update;v.lastActive=t;
    this.position(v.panner,where);
    v.filter.frequency.setTargetAtTime(brightness,t,.065);
    v.gain.gain.setTargetAtTime(level,t,level<.01?.08:.04);
    v.source.playbackRate.setTargetAtTime(rate,t,.07);
  }

  updateFrame(frame:Frame|null,generation=''){
    if(!frame||frame.status!=='running'){
      if(this.frame||this.loops.size)this.clear();
      return;
    }
    if(!this.bank||this.ctx.state!=='running')return;
    const t=this.ctx.currentTime;
    if(this.frame===frame)return;
    if(this.frame&&(this.generation!==generation||frame.tick<this.frame.tick||frame.tick-this.frame.tick>20))this.clear();
    const dt=clamp((frame.time??0)-(this.frame?.time??frame.time??0),.025,.28);
    // The older ruleset sets structure state without always emitting a
    // separate judgement. Never infer a change from the first frame seen.
    if(this.frame){
      for(const team of ['red','blue'] as const){
        if(this.frame.outposts?.[team]?.hp>0&&frame.outposts?.[team]?.hp<=0)this.towerDown(team);
        if(this.frame.bases?.[team]?.armor_open===false&&frame.bases?.[team]?.armor_open)this.openShell(team);
      }
    }
    this.frame=frame;this.generation=generation;this.update++;
    const active: {robot:Robot;speed:number;score:number}[]=[];
    for(const r of frame.robots){
      if(r.role==='aerial'){
        if(r.drones){
          // The rotor is at the flying body, never at the stationary hangar.
          const flying=r.drones.filter(d=>d.state==='flying');
          for(const d of flying){
            const speed=Math.hypot(d.vx??0,d.vy??0,d.vz??0);
            this.loop('rotor:'+d.id,'rotor',d,.085/Math.sqrt(flying.length),.72+clamp(speed/28)*.38,5100);
          }
        }else if(r.support_active||r.powered!==false&&r.z>.25&&r.grounded!==true){
          this.loop('rotor:'+r.id,'rotor',r,.16,.56+.29*clamp((r.motor_power_w??400)/900),4800);
        }
        continue;
      }
      if(!r.alive){this.previous.delete(r.id);continue;}
      const speed=driveSpeed(r),distance=this.distance(r),own=r.id===this.pilot;
      const old=this.previous.get(r.id);
      const yaw=(r.aim??0)-(r.heading??0);
      if(old){
        const travel=(a?:number[],b?:number[])=>a&&b?
          Math.abs(a[0]-b[0])*.4+Math.abs(a[1]-b[1])+Math.abs(a[2]-b[2]):0;
        const legTravel=r.legs&&old.legs?Math.min(.01,Math.abs(r.legs[0]-old.legs[0])):0;
        const effort=(travel(r.arm_joints,old.arm)+travel(r.arm2_joints,old.aux)+Math.max(0,legTravel-.005)
          +Math.abs((r.transform_progress??0)-old.fold)*.4)/dt;
        const turret=(delta(yaw,old.yaw)+Math.abs((r.pitch??0)-old.pitch))/dt;
        if(effort>.045||own&&turret>.5){
          this.loop('joint:'+r.id,'slide',r,clamp(effort*.18+.009*turret,.032,.18),
            .57+clamp(effort*.45+turret*.035)*.59,4100);
        }
        if(!old.grounded&&r.grounded&&old.vz<-.85&&this.allowed('collision:'+r.id,.17))
          this.once(this.next('body'),r,clamp(-old.vz*.12,.16,.62),.92,.33);
      }
      this.previous.set(r.id,{yaw,pitch:r.pitch??0,arm:r.arm_joints,aux:r.arm2_joints,legs:r.legs,
        fold:r.transform_progress??0,grounded:!!r.grounded,vz:r.vz});
      const since=t-(this.flywheels.get(r.id)??-10);
      if(since<.8)this.loop('feeder:'+r.id,'flywheel',r,(own?.115:.067)*clamp((.80-since)*2.1),.89+.13*clamp(since/.2),7100);
      if(speed>.10&&r.grounded!==false){
        active.push({robot:r,speed,score:(own?20:0)+Math.min(2,speed)/(1+distance*.32)});
      }
    }
    active.sort((a,b)=>b.score-a.score);
    for(const {robot:r,speed} of active.slice(0,4)){
      const rolling=clamp(speed/2.9),load=clamp((r.motor_power_w??0)/135);
      const level=(r.id===this.pilot?1.32:1)*Math.sqrt(rolling);
      this.loop('wheel:'+r.id,'rollers',r,level*.22,.54+rolling*.56,5200);
      this.loop('drive:'+r.id,'gear',r,level*(.16+load*.08),.58+rolling*.63+load*.09,4100);
    }
    for(const [key,v] of this.loops)if(v.seen!==this.update){
      // A brief release smooths the tail of a coasting axle without running
      // silent emitters for the rest of the match.
      if(!key.startsWith('rotor:')&&t-v.lastActive<.19){
        if(v.seen===this.update-1)v.gain.gain.setTargetAtTime(0,t,.052);
        continue;
      }
      this.stop(v);this.loops.delete(key);
    }
  }
}
