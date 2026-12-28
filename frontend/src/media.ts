import {ArenaFoley} from './arenaFoley';
import {RecordingLayers} from './recordingLayers';
import type {Frame,Metadata,MatchEvent} from './types';
import {strategyDisplayName} from './strategyIdentity';
import {MUSIC,type BgmCue} from './audioPlaylist';
import {KILL_CUES,type KillCue,type KillAnnouncement,type KillHighlight} from './killAnnouncements';
export type {BgmCue} from './audioPlaylist';
export const clock=(s:number)=>{s=Math.ceil(Math.max(0,s));return `${String(Math.floor(s/60)).padStart(2,'0')}:${String(s%60).padStart(2,'0')}`;};
export function download(blob:Blob,name:string){const url=URL.createObjectURL(blob);const link=document.createElement('a');link.href=url;link.download=name;document.body.append(link);link.click();link.remove();setTimeout(()=>URL.revokeObjectURL(url),10000);}

type Vec={x:number;y:number;z:number};
// Every soundtrack is leveled to the same integrated loudness (-10 dBFS gated RMS) before playback,
// so moving between cues (or through the arena's own hand-off) never jumps in volume. The measurement
// is the gated RMS of 400 ms blocks: quiet intros and silence between phrases are excluded, which is
// close to the LUFS mastering target without pulling an OfflineAudioContext into the hot path.
const MUSIC_TARGET_DB=-10,MUSIC_CROSSFADE=1.4,MUSIC_SEEK_FADE=.22;
function trackLevel(buffer:AudioBuffer):number|null{
  if(typeof (buffer as {getChannelData?:unknown}).getChannelData!=='function')return null;
  const rate=buffer.sampleRate||48000;
  if(!(buffer.length>0)||!(rate>0))return null;
  const channels=Math.max(1,buffer.numberOfChannels||1),stride=Math.max(1,Math.floor(rate/8000));
  const window=Math.max(1,Math.round(rate*.4)),hop=Math.max(1,Math.round(rate*.5)),energies:number[]=[];
  for(let start=0;start<buffer.length;start+=hop){
    const end=Math.min(buffer.length,start+window);let sum=0,count=0;
    for(let ch=0;ch<channels;ch++){
      const data=buffer.getChannelData(ch);if(!data)continue;
      for(let i=start;i<end;i+=stride){const v=data[i]??0;sum+=v*v;count++;}
    }
    if(count)energies.push(sum/count);
  }
  if(!energies.length)return null;
  const db=(energy:number)=>10*Math.log10(energy+1e-12);
  const audible=energies.filter(energy=>db(energy)>-70);
  if(!audible.length)return null;
  const mean=audible.reduce((a,b)=>a+b,0)/audible.length;
  const gated=audible.filter(energy=>db(energy)>db(mean)-10);
  const kept=gated.length?gated:audible;
  return db(kept.reduce((a,b)=>a+b,0)/kept.length);
}

type Music={node:AudioBufferSourceNode;gain:GainNode;offset:number;startedAt:number;cue:BgmCue;scope:string;rate:number;duration:number;loop:boolean};
type MusicRequest={cue:BgmCue;scope:string;remaining:number;rate:number;at:number};
type AnnouncementRequest={announcement:KillAnnouncement;started:(seconds:number)=>void;queuedAt:number};
type AnnouncementVoice={node:AudioBufferSourceNode;gain:GainNode;request:AnnouncementRequest};
const ANNOUNCEMENT_DURATION:Record<KillCue,number>={'first-blood':3.142,'double-kill':3.671,'triple-kill':2.134,'quadra-kill':2.646,'penta-kill':3.650,aced:2.793};
export type InterfaceCue='hover'|'click'|'select'|'confirm'|'back'|'open'|'success'|'error';

// Match audio, interface feedback and the soundtrack use separate gain stages.
export class ArenaAudio {
  constructor(private options:{fieldOnly?:boolean}={}){}
  enabled=false;context:AudioContext|null=null;master!:GainNode;destination!:MediaStreamAudioDestinationNode;
  private bus!:GainNode;private wet!:GainNode;private noise!:AudioBuffer;private foley?:ArenaFoley;private fieldActive=false;
  private music!:GainNode;private buffers=new Map<string,AudioBuffer>();private loading=new Map<BgmCue,Promise<void>>();private resolved=new Map<BgmCue,string>();private levels=new Map<string,number>();private failures=new Map<BgmCue,string[]>();private source:Music|null=null;private musicError:string|null=null;private musicStarts=0;
  // Every stage owns its track; match sources always start at zero.
  private wanted:MusicRequest|null=null;private paused=false;
  // Which cue already played its opening recording out, per match/screen, so the hand-off to the
  // looping track happens exactly once and survives speed changes, pause and re-renders.
  private handedOver:{cue:BgmCue;scope:string}|null=null;
  // A `once` cue (the MVP card) has already been heard for this scope; the crossfade owner never
  // restarts it, however often the caller re-renders.
  private playedOnce:{cue:BgmCue;scope:string}|null=null;
  private bgmVolume=.6;
  private announcementBus!:GainNode;private announcementBuffers=new Map<KillCue,AudioBuffer>();
  private announcementLoads=new Map<KillCue,Promise<boolean>>();private announcementQueue:AnnouncementRequest[]=[];
  private announcementVoice:AnnouncementVoice|null=null;private announcementStarts=0;private announcementEpoch=0;private announcementError:string|null=null;
  // Interface feedback stays available while playback is paused, and follows the same sound switch.
  private interfaceContext:AudioContext|null=null;private interfaceGain:GainNode|null=null;
  private interfaceLast=new Map<InterfaceCue,number>();private interfaceCount=0;private interfaceCue:InterfaceCue|null=null;
  ui(cue:InterfaceCue){
    if(!this.enabled)return;
    const c=this.interfaceContext??(this.interfaceContext=new AudioContext({latencyHint:'interactive'}));
    if(!this.interfaceGain){this.interfaceGain=c.createGain();this.interfaceGain.gain.value=.2;this.interfaceGain.connect(c.destination);}
    const gap=cue==='hover'?.09:.045;
    if(c.currentTime-(this.interfaceLast.get(cue)??-1)<gap)return;
    this.interfaceLast.set(cue,c.currentTime);
    const play=()=>{
      if(!this.enabled||c.state!=='running')return;
      this.interfaceGain!.gain.setTargetAtTime(.2,c.currentTime,.01);
      const notes:Record<InterfaceCue,number[]>={hover:[980],click:[660,880],select:[740,1100],confirm:[523,784,1047],back:[880,587],open:[440,660,880],success:[659,880,1318],error:[294,220]};
      const duration=cue==='hover'?.035:cue==='click'||cue==='select'?.065:.11;
      notes[cue].forEach((frequency,i)=>{
        const o=c.createOscillator(),g=c.createGain(),at=c.currentTime+.003+i*.045;
        o.type=cue==='error'?'triangle':'sine';o.frequency.value=frequency;
        g.gain.setValueAtTime(.0001,at);g.gain.exponentialRampToValueAtTime(cue==='hover'?.12:.27,at+.003);g.gain.exponentialRampToValueAtTime(.0001,at+duration);
        o.connect(g).connect(this.interfaceGain!);o.start(at);o.stop(at+duration+.01);
        o.onended=()=>{o.disconnect();g.disconnect();};
      });
      this.interfaceCount++;this.interfaceCue=cue;
    };
    if(c.state==='running')play();else void c.resume().then(play).catch(()=>{});
  }
  setBgmVolume(value:number){
    if(!Number.isFinite(value))return;
    this.bgmVolume=Math.max(0,Math.min(1,value));
    if(this.context&&this.music){const t=this.context.currentTime;this.music.gain.cancelScheduledValues(t);this.music.gain.setTargetAtTime(.8*this.bgmVolume*(this.fieldActive?.34:1),t,.07);}
  }
  async enable(){
    if(!this.context){
      const c=this.context=new AudioContext({latencyHint:'interactive'});
      this.master=c.createGain();this.master.gain.value=.8;this.master.connect(c.destination);this.destination=c.createMediaStreamDestination();this.master.connect(this.destination);
      const limitedBus=(threshold=-9,knee=8,ratio=6)=>{const limiter=c.createDynamicsCompressor();limiter.threshold.value=threshold;limiter.knee.value=knee;limiter.ratio.value=ratio;limiter.attack.value=.002;limiter.release.value=.2;limiter.connect(this.master);return limiter;};
      const limiter=limitedBus();
      this.bus=c.createGain();this.bus.gain.value=.58;this.bus.connect(limiter);
      const reverb=c.createConvolver();reverb.buffer=this.room(c,1.25);this.wet=c.createGain();this.wet.gain.value=.34;this.wet.connect(reverb);reverb.connect(limiter);
      this.noise=c.createBuffer(1,c.sampleRate*2,c.sampleRate);const data=this.noise.getChannelData(0);for(let i=0;i<data.length;i++)data[i]=Math.random()*2-1;
      // Music is already leveled to the shared target, so its bus only needs a true-peak ceiling:
      // compressing the body of the mix here would undo the loudness normalization. Effects keep the
      // tighter -9 dB bus limiter; the -3 dB music ceiling leaves headroom for speech on top.
      this.music=c.createGain();this.music.gain.value=.8*this.bgmVolume;this.music.connect(limitedBus(-3,0,20));
      // Leave headroom when speech is added over a full-volume, unchanged BGM.
      this.announcementBus=c.createGain();this.announcementBus.gain.value=.65;this.announcementBus.connect(limiter);
      this.foley=new ArenaFoley(c,this.bus,this.wet);
    }
    this.enabled=true;this.master.gain.cancelScheduledValues(this.context.currentTime);this.master.gain.setTargetAtTime(.8,this.context.currentTime,.025);
    if(this.paused)await this.context.suspend();else await this.context.resume();
    const cue=this.wanted?.cue;
    await Promise.all([cue?this.loadTrack(cue):undefined,this.foley?.preload()]);
    // Standalone online sessions play the match sound bank only.
    if(this.options.fieldOnly)return;
    // Cache the competition and countdown tracks before their first transition (the match opening has
    // to hand over to the looping sting the moment it ends, four minutes into the match).
    void this.loadTrack('match');void this.loadTrack('match_alt');void this.loadTrack('countdown');this.sync();
    for(const cue of Object.keys(KILL_CUES) as KillCue[])void this.loadAnnouncement(cue);
    this.syncAnnouncements();
  }
  disable(){
    this.enabled=false;
    this.foley?.cancelGate();
    // A walk-on is scored once per match. Mute at the master and keep its
    // clock running, otherwise re-enabling sound would leave the rest silent.
    if(this.source?.cue!=='pick'&&this.source?.cue!=='self_check_free')this.fadeOut(.08);
    this.field(null);this.cancelAnnouncements();
    if(this.interfaceContext&&this.interfaceGain)this.interfaceGain.gain.setTargetAtTime(.0001,this.interfaceContext.currentTime,.01);
    if(this.context){const t=this.context.currentTime;this.master.gain.cancelScheduledValues(t);this.master.gain.setTargetAtTime(.0001,t,.025);}
  }
  setPaused(paused:boolean){
    if(paused===this.paused)return;this.paused=paused;
    if(!this.context||(!this.enabled&&!this.source))return;
    if(paused)void this.context.suspend();else void this.context.resume().then(()=>{this.sync();this.syncAnnouncements();});
  }
  bgm(cue:BgmCue|null,scope='default',remaining=5,rate=1){
    // The old track keeps playing until the new file is decoded: `sync` then crossfades the two, so
    // a slow decode never leaves a silent gap and every cue change is gradual.
    if(cue===null){this.wanted=null;this.fadeOut(MUSIC_CROSSFADE);return;}
    const changed=this.wanted?.cue!==cue||this.wanted?.scope!==scope;
    if(changed&&!this.enabled&&this.source)this.fadeOut(.08);
    if(changed||cue==='countdown')this.wanted={cue,scope,remaining,rate,at:this.context?.currentTime??0};
    if(this.enabled){void this.loadTrack(cue);this.sync();}
  }
  get musicPlaying(){return !!this.source;}
  preloadIntro(free:boolean){
    if(this.enabled)void this.loadTrack(free?'self_check_free':'pick');
  }
  introRemaining(scope:string){
    const s=this.source;
    if(!s||s.scope!==scope||!this.enabled||!this.context||!['pick','self_check_free'].includes(s.cue))return 0;
    return Math.max(0,s.duration-this.position(s));
  }
  get diagnostics(){return {state:this.context?.state??'none',cue:this.source?.cue??null,wanted:this.wanted?.cue??null,
    track:this.source?MUSIC[this.source.cue].url:null,file:this.source?this.resolved.get(this.source.cue)??null:null,
    failed:this.source?this.failures.get(this.source.cue)??[]:[],
    scope:this.source?.scope??null,startOffset:this.source?.offset??null,
    position:this.source&&this.context?Math.round(this.position(this.source)*100)/100:null,starts:this.musicStarts,error:this.musicError,bgmVolume:this.bgmVolume,drones:this.foley?.diagnostics.drones??0,foley:this.foley?.diagnostics,interfaceSounds:this.interfaceCount,interfaceCue:this.interfaceCue,
    announcer:{cue:this.announcementVoice?.request.announcement.cue??null,starts:this.announcementStarts,queued:this.announcementQueue.map(r=>r.announcement.cue),loaded:this.announcementBuffers.size,error:this.announcementError}};}
  announce(announcement:KillAnnouncement,started:(seconds:number)=>void){
    if(this.paused)return;
    if(!this.enabled||!this.context||this.context.state!=='running'){started(Math.max(3.4,ANNOUNCEMENT_DURATION[announcement.cue]+.2));return;}
    // Keep the current voice intact. Pending multi-kills upgrade to the newest
    // count for that robot; an ACE remains separate and follows the PENTA.
    if(KILL_CUES[announcement.cue].rank>=2&&KILL_CUES[announcement.cue].rank<=5)
      this.announcementQueue=this.announcementQueue.filter(r=>r.announcement.killer!==announcement.killer||KILL_CUES[r.announcement.cue].rank<2||KILL_CUES[r.announcement.cue].rank>5);
    this.announcementQueue.push({announcement,started,queuedAt:this.context.currentTime});
    if(this.announcementQueue.length>4){const rank=Math.min(...this.announcementQueue.map(r=>KILL_CUES[r.announcement.cue].rank));this.announcementQueue.splice(this.announcementQueue.findIndex(r=>KILL_CUES[r.announcement.cue].rank===rank),1);}
    this.syncAnnouncements();
  }
  cancelAnnouncements(){
    this.announcementEpoch++;this.announcementQueue=[];
    const voice=this.announcementVoice;this.announcementVoice=null;
    if(voice&&this.context){voice.gain.gain.cancelScheduledValues(this.context.currentTime);voice.gain.gain.setValueAtTime(.0001,this.context.currentTime);voice.node.stop(this.context.currentTime);}
    this.updateEffectsMix();
  }
  private updateEffectsMix(){
    if(!this.context||!this.bus)return;const t=this.context.currentTime,duck=!!this.announcementVoice;
    this.bus.gain.cancelScheduledValues(t);this.bus.gain.setTargetAtTime(.58*(duck?.7:1),t,.08);
  }
  private loadAnnouncement(cue:KillCue):Promise<boolean>{
    if(this.announcementBuffers.has(cue))return Promise.resolve(true);
    const pending=this.announcementLoads.get(cue);if(pending)return pending;if(!this.context)return Promise.resolve(false);
    const load=fetch(KILL_CUES[cue].url).then(r=>{if(!r.ok)throw new Error(`Announcer unavailable: ${cue}`);return r.arrayBuffer();})
      .then(data=>this.context!.decodeAudioData(data)).then(buffer=>{this.announcementBuffers.set(cue,buffer);return true;})
      .catch(error=>{this.announcementError=String(error.message||error);this.announcementLoads.delete(cue);return false;});
    this.announcementLoads.set(cue,load);return load;
  }
  private syncAnnouncements(){
    const c=this.context;if(!this.enabled||!c||this.paused||c.state!=='running'||this.announcementVoice)return;
    while(this.announcementQueue.length&&c.currentTime-this.announcementQueue[0].queuedAt>8)this.announcementQueue.shift();
    const request=this.announcementQueue[0];if(!request)return;
    const buffer=this.announcementBuffers.get(request.announcement.cue);
    if(!buffer){const epoch=this.announcementEpoch;void this.loadAnnouncement(request.announcement.cue).then(ok=>{
      if(epoch!==this.announcementEpoch||this.announcementQueue[0]!==request)return;
      if(!ok){this.announcementQueue.shift();if(!this.paused)request.started(Math.max(3.4,ANNOUNCEMENT_DURATION[request.announcement.cue]+.2));}
      this.syncAnnouncements();
    });return;}
    this.announcementQueue.shift();const node=c.createBufferSource(),gain=c.createGain();node.buffer=buffer;gain.gain.value=KILL_CUES[request.announcement.cue].gain;
    node.connect(gain).connect(this.announcementBus);const voice={node,gain,request};this.announcementVoice=voice;this.announcementStarts++;this.updateEffectsMix();
    node.onended=()=>{node.disconnect();gain.disconnect();if(this.announcementVoice!==voice)return;this.announcementVoice=null;this.updateEffectsMix();this.syncAnnouncements();};
    node.start(c.currentTime);request.started(Math.max(3.4,buffer.duration+.2));
  }
  // A decoded buffer is cached per file (several cues can share one soundtrack) but the *choice* of
  // file is cached per cue: `results` and `pick` both fall back to `home.mp3`, and a shared key
  // would let the first one's fallback answer for the second and hide its own uploaded track.
  private loadTrack(cue:BgmCue):Promise<void>{    const chosen=this.resolved.get(cue);
    if(chosen&&this.buffers.has(chosen))return Promise.resolve();
    const pending=this.loading.get(cue);if(pending)return pending;
    if(!this.context)return Promise.resolve();
    const url=MUSIC[cue].url;
    // A cue may name a file that is not shipped (`highlight.m4a`, `<cue>-theme.*`): try it, then fall
    // back to what the repository does ship, and remember the winner for this cue.
    const fetchTrack=(source:string)=>fetch(source).then(r=>{if(!r.ok)throw new Error(`Music unavailable: ${cue}`);return r.arrayBuffer();}).then(data=>this.context!.decodeAudioData(data));
    const listed=(value:string|string[]|undefined)=>Array.isArray(value)?value:value?[value]:[];
    // Walk the chain in order: an uploaded track, then the shipped one, then a format this browser
    // can actually decode. `used` remembers which file won and `failures` why the others did not, so
    // a track that silently falls back can be explained in the diagnostics panel.
    let used=url;
    this.failures.delete(cue);
    const attempt=(sources:string[]):Promise<AudioBuffer>=>{
      const [next,...rest]=sources;
      if(!next)return Promise.reject(new Error(`Music unavailable: ${cue}`));
      return fetchTrack(next).then(track=>{used=next;return track;}).catch(e=>{
        const list=this.failures.get(cue)??[];list.push(`${next} → ${String((e as Error)?.message||e).slice(0,90)}`);this.failures.set(cue,list);
        return attempt(rest);
      });
    };
    const load=attempt([...listed(MUSIC[cue].override),url,...listed(MUSIC[cue].fallback)])
      .then(track=>{
        this.buffers.set(used,track);
        const level=trackLevel(track);if(level!==null)this.levels.set(used,level);
        this.resolved.set(cue,used);this.musicError=null;this.sync();
      })
      .catch(e=>{
        this.musicError=String(e.message||e);this.loading.delete(cue);
        if(this.wanted?.cue===cue)this.fadeOut(MUSIC_CROSSFADE);
      });
    this.loading.set(cue,load);return load;
  }
  private position(m:Music){const p=m.offset+(this.context!.currentTime-m.startedAt)*m.rate;return m.loop?p%m.duration:Math.min(p,m.duration);}
  // The track a cue is currently scoring with. A cue with a hand-off target (`match` → the repository
  // sting) plays its own recording **once**, and from its end the target takes over on loop; a machine
  // that has no installed recording at all falls straight through to the target instead of going quiet.
  private scoring(want:MusicRequest):BgmCue{
    const then=MUSIC[want.cue].then;
    if(!then)return want.cue;
    const handedOver=this.handedOver?.cue===want.cue&&this.handedOver.scope===want.scope;
    const missing=!this.resolved.has(want.cue)&&!this.loading.has(want.cue);
    return handedOver||missing?then:want.cue;
  }
  private sync(){
    const want=this.wanted;if(!this.enabled||!this.context||!want||this.paused)return;
    const cue=this.scoring(want);
    if(MUSIC[cue].once&&this.playedOnce?.cue===cue&&this.playedOnce.scope===want.scope)return;
    const chosen=this.resolved.get(cue);
    const buffer=chosen?this.buffers.get(chosen):undefined;if(!buffer)return;
    const countdown=cue==='countdown',rate=countdown?Math.max(.5,Math.min(8,want.rate)):1;
    const target=countdown?Math.max(0,Math.min(buffer.duration-.001,5-Math.max(0,want.remaining-(this.context.currentTime-want.at)*rate))):0;
    const s=this.source,same=!!s&&s.cue===cue&&s.scope===want.scope;
    if(same&&(!countdown||Math.abs(this.position(s!)-target)<.35&&s!.rate===rate))return;
    // A cue change crossfades both recordings over the same window; seeking inside one countdown
    // uses a shorter fade so the pips stay in step with the referee clock.
    const fade=same?MUSIC_SEEK_FADE:MUSIC_CROSSFADE;
    if(s)this.retire(s,fade);
    const c=this.context,node=c.createBufferSource(),gain=c.createGain();node.buffer=buffer;
    // A hand-off cue runs to its end once, so the loop that follows is the other recording.
    node.loop=MUSIC[cue].loop&&!MUSIC[cue].then;node.loopStart=0;node.loopEnd=buffer.duration;node.playbackRate.value=rate;
    gain.gain.setValueAtTime(.0001,c.currentTime);
    gain.gain.exponentialRampToValueAtTime(Math.max(.0001,this.cueGain(cue)),c.currentTime+fade);
    node.connect(gain).connect(this.music);node.start(c.currentTime,target);
    if(MUSIC[cue].once)this.playedOnce={cue,scope:want.scope};
    const current:Music={node,gain,offset:target,startedAt:c.currentTime,cue,scope:want.scope,rate,duration:buffer.duration,loop:node.loop};this.source=current;this.musicStarts++;
    node.onended=()=>{node.disconnect();gain.disconnect();if(this.source!==current)return;
      this.source=null;
      if(!MUSIC[cue].then)return;
      this.handedOver={cue,scope:want.scope};
      this.sync();
    };
  }
  // The playback gain for a cue: its shared trim scaled so the decoded recording lands on the same
  // measured loudness as every other cue. Without a measurement (an older browser, a test stub) the
  // trim alone is used, which keeps the same relative levels including the MVP boost.
  private cueGain(cue:BgmCue){
    const trim=MUSIC[cue].gain,file=this.resolved.get(cue),level=file?this.levels.get(file):undefined;
    if(level===undefined)return trim;
    // The ceiling is +40 dB because real soundtracks here are mastered far below the target
    // (mvp-theme is about -36 dBFS gated RMS); a four-times ceiling left them inaudible. Clamp only
    // the measurement, so the shared trim stays exactly the same for every cue.
    const scale=Math.max(.05,Math.min(100,10**((MUSIC_TARGET_DB-level)/20)));
    return Math.max(.0001,trim*scale);
  }
  private retire(source:Music,seconds:number){
    if(this.source===source)this.source=null;
    if(!this.context)return;
    const t=this.context.currentTime,gain=source.gain.gain;
    gain.cancelScheduledValues(t);gain.setValueAtTime(Math.max(.0001,gain.value),t);
    gain.exponentialRampToValueAtTime(.0001,t+seconds);
    try{source.node.stop(t+seconds+.02);}catch{}
  }
  private fadeOut(seconds:number){const s=this.source;if(s)this.retire(s,seconds);}
  dispose(){this.enabled=false;this.wanted=null;this.fadeOut(.02);this.field(null);this.cancelAnnouncements();void this.context?.close();void this.interfaceContext?.close();}
  // Keep the stage mix behind the mechanisms. The user's music setting and
  // the menus retain their normal gain when a live match ends.
  field(frame:Frame|null,generation=''){
    const active=!!(this.enabled&&frame?.status==='running');
    if(active!==this.fieldActive){
      this.fieldActive=active;
      this.setBgmVolume(this.bgmVolume);
    }
    if(!active){this.foley?.clear(!!frame&&frame.status==='finished'&&this.enabled);return;}
    if(!this.paused)this.foley?.updateFrame(frame,generation);
  }
  // Countdown pips: 5..1 short, 0 the long start horn.
  countdown(n:number){
    if(!this.enabled||!this.context||this.paused||this.context.state!=='running')return;const c=this.context,t=c.currentTime+.005,o=c.createGain();o.gain.value=.5;o.connect(this.master);window.setTimeout(()=>o.disconnect(),2500);
    if(n>0){this.tone(o,t,'sine',n<=3?1320:880,n<=3?1320:880,.16,.5,.004);this.tone(o,t,'triangle',n<=3?2640:1760,n<=3?2640:1760,.08,.12,.002);}
    else{
      const gate=this.foley?.startGate();
      this.tone(o,t,'triangle',715,498,.47,.26,.008);
      if(!gate){this.tone(o,t,'sine',185,52,.48,.5,.004);this.hiss(o,t,'bandpass',2600,5200,.3,.15,1,.01);}
    }
  }
  // Lineup intro cuts: a swell and boom for the opening, a whoosh and hit for each team card and robot shot.
  sting(kind:'open'|'team'|'tactics'|'robot'|'faceoff'){
    if(!this.enabled||!this.context||this.paused||this.context.state!=='running')return;const c=this.context,t=c.currentTime+.005,o=c.createGain();o.gain.value=.42;o.connect(this.master);window.setTimeout(()=>o.disconnect(),3500);
    if(kind==='robot'){this.hiss(o,t,'bandpass',1400,6200,.28,.22,1.4,.04);this.tone(o,t+.16,'square',1900,1250,.05,.07,.002);this.tone(o,t+.16,'sine',96,52,.3,.5,.004);return;}
    // The plan: a long rise with the crane, then two console pings as the first route lights up.
    if(kind==='tactics'){this.hiss(o,t,'bandpass',220,2600,1.5,.2,1.2,.9);this.tone(o,t+1.35,'sine',62,40,.8,.55,.01);for(const [at,f] of [[1.4,880],[1.58,1318.5]])this.tone(o,t+at,'sine',f,f,.34,.1,.004);return;}
    if(kind==='team'){this.hiss(o,t,'bandpass',260,3600,.5,.3,1.1,.18);this.tone(o,t+.38,'sine',120,46,.7,.75,.004);this.tone(o,t+.38,'sawtooth',220,180,.35,.07,.01);this.hiss(o,t+.38,'lowpass',900,140,.5,.25);return;}
    this.hiss(o,t,'bandpass',300,5200,kind==='open'?1.1:.6,.26,1,kind==='open'?.9:.4);const hit=t+(kind==='open'?.95:.45);
    this.tone(o,hit,'sine',78,36,1.4,.9,.004);this.hiss(o,hit,'lowpass',1200,120,.9,.35);
    for(const f of kind==='open'?[146.83,220,293.66,440]:[164.81,246.94,329.63,493.88])this.tone(o,hit,'sawtooth',f,f,1.2,.05,.02);
  }
  listen(p:Vec,forward:Vec,up:Vec,pilot?:string|null){
    if(!this.context)return;this.foley?.listen(p,pilot);const l=this.context.listener;
    if(l.positionX){l.positionX.value=p.x;l.positionY.value=p.y;l.positionZ.value=p.z;l.forwardX.value=forward.x;l.forwardY.value=forward.y;l.forwardZ.value=forward.z;l.upX.value=up.x;l.upY.value=up.y;l.upZ.value=up.z;}
    else{l.setPosition(p.x,p.y,p.z);l.setOrientation(forward.x,forward.y,forward.z,up.x,up.y,up.z);}
  }
  play(e:MatchEvent){
    if(!this.enabled||this.paused||this.context?.state!=='running')return;
    this.foley?.play(e);
  }
  private envelope(param:AudioParam,t:number,peak:number,attack:number,dur:number){param.setValueAtTime(.0001,t);param.exponentialRampToValueAtTime(Math.max(.0002,peak),t+attack);param.exponentialRampToValueAtTime(.0001,t+Math.max(dur,attack+.005));}
  private tone(out:AudioNode,t:number,type:OscillatorType,f0:number,f1:number,dur:number,peak:number,attack=.003){
    const c=this.context!,o=c.createOscillator(),g=c.createGain();o.type=type;o.frequency.setValueAtTime(f0,t);if(f1!==f0)o.frequency.exponentialRampToValueAtTime(f1,t+dur);
    this.envelope(g.gain,t,peak,attack,dur);o.connect(g).connect(out);o.start(t);o.stop(t+dur+.05);
  }
  private hiss(out:AudioNode,t:number,type:BiquadFilterType,f0:number,f1:number,dur:number,peak:number,q=.8,attack=.002){
    const c=this.context!,s=c.createBufferSource(),f=c.createBiquadFilter(),g=c.createGain();s.buffer=this.noise;s.loop=true;f.type=type;f.Q.value=q;
    f.frequency.setValueAtTime(f0,t);if(f1!==f0)f.frequency.exponentialRampToValueAtTime(f1,t+dur);
    this.envelope(g.gain,t,peak,attack,dur);s.connect(f).connect(g).connect(out);s.start(t,Math.random()*1.9);s.stop(t+dur+.05);
  }
  private room(c:AudioContext,seconds:number){
    const length=Math.floor(c.sampleRate*seconds),buffer=c.createBuffer(2,length,c.sampleRate);
    for(let ch=0;ch<2;ch++){
      const data=buffer.getChannelData(ch);let low=0;
      for(let i=0;i<length;i++){const t=i/length;low+=(Math.random()*2-1-low)*(.5-.42*t);data[i]=low*Math.pow(1-t,3.2)*Math.min(1,i/(c.sampleRate*.008));}
      for(const [delay,gain] of [[.011,.5],[.019,.35],[.027+ch*.004,.3],[.041,.2]])data[Math.floor(delay*c.sampleRate)]+=gain*(ch?-1:1);
    }
    return buffer;
  }
}

// Compatibility overlay for bare WebGL surfaces or browsers that cannot paint DOM layers.
export type RecorderOverlay={kind:'countdown';n:number}|{kind:'title';title:string;sub:string;color:string}|{kind:'intro';title:string;sub:string;lines:string[];image?:string}|{kind:'results';headline:string;rows:{label:string;red:string;blue:string}[]}|{kind:'mvp';name:string;team:string;lines:string[];image?:string}|null;
// The capture half of a recording: the broadcast canvas plus the mixed soundtrack, encoded as WebM.
// Saving, converting and retrying belong to `RecordingSession` (recording.ts).
const RECORD_FPS=30,RECORD_INTERVAL=1000/RECORD_FPS;
const VIDEO_WIDTH=1920,VIDEO_HEIGHT=1080,FIELD_TOP=90,FIELD_HEIGHT=940;
type CaptureOutput={blob:Blob;duration:number;error:string|null};

export class BroadcastRecorder {
  canvas=document.createElement('canvas');
  ctx:CanvasRenderingContext2D;
  recorder:MediaRecorder|null=null;
  source:HTMLCanvasElement|null=null;
  stream:MediaStream|null=null;
  started=0;
  frames=0;
  overlay:RecorderOverlay=null;
  announcement:KillHighlight|null=null;
  private capture:Promise<CaptureOutput>|null=null;
  private enabling:object|null=null;
  private overlayImages=new Map<string,HTMLImageElement>();
  private nextFrame=0;
  private videoTrack:CanvasCaptureMediaStreamTrack|null=null;
  private scoreboard='';
  private finished=false;
  private discard=false;
  private layers:RecordingLayers|null=null;

  constructor(public audio:ArenaAudio){
    // The app also creates this object for people who never record. Only
    // allocate the 1080p backing store while a real capture needs it.
    this.ctx=this.canvas.getContext('2d',{alpha:false})!;
  }

  get active(){return this.recorder?.state==='recording';}
  get layerMode(){return this.layers?.mode??(this.active?'legacy':'idle');}

  private release(){
    this.layers?.dispose();
    this.layers=null;
    this.stream?.getTracks().forEach(track=>track.stop());
    this.stream=null;
    this.videoTrack=null;
    this.overlayImages.clear();
    this.canvas.width=0;
    this.canvas.height=0;
    this.scoreboard='';
    this.finished=false;
    this.overlay=null;
    this.announcement=null;
  }

  async start(withAudio=true){
    if(this.capture||this.enabling)throw new Error('录像已经开始');
    if(!this.source)throw new Error('请等待 3D 场景加载');
    if(!window.MediaRecorder||!this.canvas.captureStream)throw new Error('当前浏览器不支持录像，请使用 Chrome / Edge');
    const audioCodec=withAudio?',opus':'';
    const mime=['video/webm;codecs=vp9'+audioCodec,'video/webm;codecs=vp8'+audioCodec,'video/webm'].find(m=>MediaRecorder.isTypeSupported(m));
    if(!mime)throw new Error('当前浏览器不支持录像，请使用桌面应用或 Chrome / Edge');
    if(withAudio){
      // Enabling the audio context may wait for a gesture. Leaving the room
      // or cancelling while it is pending must not start a hidden recording.
      const token=this.enabling={};
      try{
        await this.audio.enable();
        if(this.enabling!==token)throw new Error('录像准备已取消');
      }finally{if(this.enabling===token)this.enabling=null;}
    }
    try{
      this.canvas.width=VIDEO_WIDTH;
      this.canvas.height=VIDEO_HEIGHT;
      this.frames=0;
      this.nextFrame=0;
      this.discard=false;
      const viewport=this.source.closest?.<HTMLElement>('#viewport');
      if(viewport){
        try{this.layers=new RecordingLayers(viewport,this.canvas);}
        catch{/* Keep the legacy composite when a browser blocks element capture. */}
      }
      // Chromium can capture exactly the completed composite. Other
      // implementations still get a normal capped captureStream.
      const manual=typeof CanvasCaptureMediaStreamTrack!=='undefined'&&
        typeof CanvasCaptureMediaStreamTrack.prototype.requestFrame==='function';
      let stream=this.stream=this.canvas.captureStream(manual?0:RECORD_FPS);
      if(manual){
        const video=stream.getVideoTracks()[0] as CanvasCaptureMediaStreamTrack;
        if(typeof video?.requestFrame==='function')this.videoTrack=video;
        else{
          stream.getTracks().forEach(track=>track.stop());
          stream=this.stream=this.canvas.captureStream(RECORD_FPS);
        }
      }
      if(withAudio)for(const track of this.audio.destination.stream.getAudioTracks()){
        const clone=track.clone();
        try{stream.addTrack(clone);}catch(error){clone.stop();throw error;}
      }
      const recorder=this.recorder=new MediaRecorder(stream,{mimeType:mime,videoBitsPerSecond:8000000});
      this.capture=new Promise(resolve=>{
        let error:string|null=null;
        // Keep native Blob parts: reading them into the JS heap would copy
        // an entire match. Drop them without assembling a file on cancellation.
        const chunks:Blob[]=[];
        recorder.ondataavailable=e=>{if(!this.discard&&e.data.size)chunks.push(e.data);};
        recorder.onerror=()=>{error='录像编码失败';};
        recorder.onstop=()=>{
          const duration=Math.max(.034,(performance.now()-this.started)/1000);
          const blob=new Blob(this.discard?[]:chunks,{type:recorder.mimeType||mime});
          chunks.length=0;
          recorder.ondataavailable=recorder.onerror=recorder.onstop=null;
          this.release();
          resolve({blob,duration,error});
        };
      });
      this.started=performance.now();
      recorder.start(1000);
      // Seed even a paused scene with a video frame alongside the audio.
      this.ctx.fillStyle='#10191f';
      this.ctx.fillRect(0,0,VIDEO_WIDTH,VIDEO_HEIGHT);
      this.videoTrack?.requestFrame();
    }catch(error){
      this.release();
      this.recorder=null;
      this.capture=null;
      throw error;
    }
  }

  // Measure elapsed wall time independently from picture count and encoder
  // flush latency. A spontaneous encoder stop must not pad the rest of a match.
  async stop():Promise<CaptureOutput>{
    const capture=this.capture;
    if(!capture)throw new Error('没有正在进行的录像');
    const duration=Math.max(.034,(performance.now()-this.started)/1000);
    if(this.recorder&&this.recorder.state!=='inactive')this.recorder.stop();
    const output=await capture;
    this.capture=null;
    this.recorder=null;
    return {...output,duration:Math.min(duration,output.duration)};
  }

  async cancel(){
    this.enabling=null;
    this.discard=true;
    if(this.capture)await this.stop();
  }

  // The WebGL surface is valid only during onRender. A delayed setTimeout or
  // another animation loop could read a cleared frame. Gate the synchronous
  // copy here instead, regardless of display refresh or simulation speed.
  draw(frame:Frame,metadata:Metadata|null){
    const source=this.source;
    if(!this.active||!source||!source.width||!source.height)return;
    if(this.capture){
      const now=performance.now();
      // A room may stop as soon as it receives the final state. Paint the
      // winner even when that update lands just before the next deadline.
      const terminal=frame.status==='finished';
      if(now+0.5<this.nextFrame&&(!terminal||this.finished))return;
      this.finished=terminal;
      // Keep the fractional cadence on e.g. 144 Hz monitors. After a stall,
      // resume from this picture instead of submitting a burst of old frames.
      this.nextFrame=(this.nextFrame&&now-this.nextFrame<RECORD_INTERVAL/2?this.nextFrame:now)+RECORD_INTERVAL;
    }
    this.frames++;
    const c=this.ctx;
    if(this.layers){
      try{
        if(this.layers.draw(source,c,performance.now())){
          this.videoTrack?.requestFrame();
          return;
        }
      }catch{
        this.layers.dispose();this.layers=null;
      }
    }
    const scale=Math.min(VIDEO_WIDTH/source.width,FIELD_HEIGHT/source.height);
    const w=source.width*scale,h=source.height*scale;
    c.fillStyle='#10191f';
    c.fillRect(0,FIELD_TOP,VIDEO_WIDTH,FIELD_HEIGHT);
    c.drawImage(source,(VIDEO_WIDTH-w)/2,FIELD_TOP+(FIELD_HEIGHT-h)/2,w,h);
    let red=0,blue=0;
    c.textBaseline='middle';c.textAlign='left';c.font='13px sans-serif';
    for(const r of frame.robots){
      const away=r.team==='blue';
      const x=away?1800:18,y=138+(away?blue++:red++)*47;
      if(y+37>FIELD_TOP+FIELD_HEIGHT)continue;
      c.fillStyle='#0f181ece';c.fillRect(x,y,102,37);
      c.fillStyle=away?'#83c5e9':'#e78e7e';
      c.fillText(`${away?'B':'R'}${r.slot}  ${r.role==='aerial'?(r.support_active?'AIR':'PAD'):r.alive?Math.ceil(r.hp):'OUT'}`,x+8,y+12);
      c.fillRect(x+8,y+25,86*(r.max_hp>0?r.hp/r.max_hp:r.support_active?1:0),3);
      c.fillStyle='#ddba76';c.fillRect(x+8,y+31,86*(r.max_heat>0?r.heat/r.max_heat:0),2);
    }
    this.drawScoreboard(frame,metadata,red,blue);
    if(this.announcement&&!this.overlay)this.drawAnnouncement(this.announcement,frame);
    const o=this.overlay;if(o){c.save();c.textAlign='center';c.textBaseline='middle';
      if(o.kind==='countdown'){c.fillStyle='rgba(0,0,0,.35)';c.fillRect(0,90,1920,940);c.font='italic 900 360px sans-serif';c.shadowColor='#a77bff';c.shadowBlur=60;c.fillStyle='#fff';c.fillText(o.n>0?String(o.n):'比赛开始',960,540);}
      else if(o.kind==='title'){const g=c.createRadialGradient(960,540,80,960,540,900);g.addColorStop(0,o.color+'aa');g.addColorStop(1,'rgba(0,0,0,.75)');c.fillStyle=g;c.fillRect(0,90,1920,940);c.font='italic 900 150px sans-serif';c.shadowColor=o.color;c.shadowBlur=40;c.fillStyle='#fff';c.fillText(o.title,960,500);c.shadowBlur=0;c.font='bold 44px sans-serif';c.fillText(o.sub,960,640);}
      else if(o.kind==='intro'){
        c.fillStyle='#07111cce';c.fillRect(160,690,1600,300);c.fillStyle='#e9bd78';c.font='bold 48px sans-serif';c.fillText(o.title,960,745);c.fillStyle='#e5edf4';c.font='28px sans-serif';c.fillText(o.sub,960,800);
        c.font='22px sans-serif';o.lines.slice(0,3).forEach((line,i)=>c.fillText(line,960,855+i*38));
      }else if(o.kind==='results'){
        c.fillStyle='#08131bf5';c.fillRect(130,115,1660,890);c.fillStyle='#e9bd78';c.font='bold 46px sans-serif';c.fillText('赛后数据面板',960,170);c.fillStyle='#dbe7f0';c.font='25px sans-serif';c.fillText(o.headline,960,222);
        o.rows.forEach((row,i)=>{const y=285+i*58;c.fillStyle=i%2?'#142330':'#10202b';c.fillRect(200,y-24,1520,50);c.textAlign='center';c.font='23px sans-serif';c.fillStyle='#adbfcd';c.fillText(row.label,960,y);c.fillStyle='#f4a294';c.fillText(row.red,480,y);c.fillStyle='#8ecff2';c.fillText(row.blue,1440,y);});
      }else if(o.kind==='mvp'){
        c.fillStyle='#08131bf2';c.fillRect(160,150,1600,820);c.fillStyle='#e9bd78';c.font='italic bold 90px sans-serif';c.fillText('MVP',960,255);c.fillStyle='#e6eff5';c.font='bold 42px sans-serif';c.fillText(o.name,960,355);c.font='28px sans-serif';c.fillText(o.team,960,415);
        if(o.image){let img=this.overlayImages.get(o.image);if(!img){img=new Image();img.src=o.image;this.overlayImages.set(o.image,img);}if(img.complete&&img.naturalWidth)c.drawImage(img,210,420,560,500);}
        c.font='32px sans-serif';o.lines.forEach((line,i)=>c.fillText(line,o.image?1210:960,540+i*72));
      }
      c.restore();}
    this.videoTrack?.requestFrame();
  }

  // The scoreboard and footer sit outside the moving field. Cache their
  // *displayed* values so dormant scenes need no repeated text shaping.
  private drawScoreboard(frame:Frame,metadata:Metadata|null,redCount:number,blueCount:number){
    const red=metadata?.teams.red,blue=metadata?.teams.blue;
    const rs=Math.floor(frame.teams.red.score),bs=Math.floor(frame.teams.blue.score);
    const rc=Math.floor(frame.teams.red.control??0),bc=Math.floor(frame.teams.blue.control??0);
    const rb=frame.bases.red,bb=frame.bases.blue,ro=frame.outposts?.red,bo=frame.outposts?.blue;
    const season=frame.season||(frame.arena.name==='rmuc2027'?'2027':'2026');
    const key=`${red?.name}|${red?.display_name}|${blue?.name}|${blue?.display_name}|${rs}|${bs}|${rc}|${bc}|${Math.ceil(frame.remaining)}`+
      `|${frame.seed}|${frame.arena.name}|${season}|${frame.status}|${frame.winner}|${redCount}|${blueCount}`+
      `|${rb.hp}|${bb.hp}|${ro?.hp}|${bo?.hp}|${rb.max_hp}|${bb.max_hp}|${ro?.max_hp}|${bo?.max_hp}`;
    if(this.scoreboard===key)return;
    this.scoreboard=key;
    const c=this.ctx;
    c.fillStyle='#10191f';c.fillRect(0,0,1920,90);c.fillRect(0,1030,1920,50);
    c.fillStyle='#0f181ee8';c.fillRect(0,0,1920,90);c.fillRect(0,1030,1920,50);
    c.textBaseline='middle';c.textAlign='left';
    c.fillStyle='#e6b66c';c.font='bold 25px sans-serif';c.fillText('RMUC / STRATEGY LEAGUE',28,44);
    c.fillStyle='#e78e7e';c.font='bold 26px sans-serif';c.fillText(`${strategyDisplayName(red)||'红方'}  ${rs}`,470,44);
    c.textAlign='right';c.fillStyle='#83c5e9';c.fillText(`${bs}  ${strategyDisplayName(blue)||'蓝方'}`,1490,44);
    c.textAlign='center';c.fillStyle='#edf2f5';c.font='32px monospace';c.fillText(clock(frame.remaining),960,44);
    c.font='16px sans-serif';c.fillStyle='#9cabb6';
    const detail=frame.status==='finished'?(frame.winner?.toUpperCase()||'DRAW')+' / MATCH COMPLETE':`${redCount}v${blueCount} / RMUC ${season}`;
    c.fillText(`RUST ENGINE · SEED ${frame.seed} · ${frame.arena.name.toUpperCase()} · ${detail}`,960,1056);
    c.font='15px sans-serif';c.textAlign='left';c.fillStyle='#ca9f96';
    c.fillText(`基地 ${Math.ceil(rb.hp)} / ${rb.max_hp}   前哨 ${Math.ceil(ro?.hp||0)} / ${ro?.max_hp||1500}`,470,74);
    c.textAlign='right';c.fillStyle='#8ebacf';
    c.fillText(`基地 ${Math.ceil(bb.hp)} / ${bb.max_hp}   前哨 ${Math.ceil(bo?.hp||0)} / ${bo?.max_hp||1500}`,1490,74);
    if(season==='2027'){
      c.textAlign='center';c.fillStyle='#9cabb6';c.fillText('控制度',960,74);
      c.font='bold 18px sans-serif';c.textAlign='right';c.fillStyle='#e78e7e';c.fillText(String(rc),922,74);
      c.textAlign='left';c.fillStyle='#83c5e9';c.fillText(String(bc),998,74);
    }
  }
  private drawAnnouncement(h:KillHighlight,frame:Frame){
    const c=this.ctx,cue=KILL_CUES[h.cue],color=h.cue==='aced'?'#ffe2a0':h.team==='red'?'#ff7064':'#69bfff';
    const enter=Math.min(1,h.age/220),leave=Math.min(1,(h.life-h.age)/300),r=frame.robots.find(robot=>robot.id===h.killer);
    if(h.cue!=='aced'){
      c.save();c.globalAlpha=Math.max(0,Math.min(enter,leave));c.translate(1560+5*(1-enter),102);c.fillStyle='#08111ade';c.fillRect(0,0,330,32);c.fillStyle=color;c.fillRect(0,0,3,32);
      c.textAlign='left';c.textBaseline='middle';c.font='700 20px sans-serif';c.fillText(cue.title,12,16);c.textAlign='right';c.fillStyle='#bdcbd8';c.font='16px sans-serif';c.fillText(`${h.team==='red'?'红':'蓝'}方 ${r?.slot??'?'}号`,318,16);c.restore();return;
    }
    c.save();c.globalAlpha=Math.max(0,Math.min(enter,leave));c.translate(960,410);c.scale(.83+.17*(1-Math.pow(1-enter,3)),.83+.17*(1-Math.pow(1-enter,3)));
    const glow=c.createRadialGradient(0,0,30,0,0,380);glow.addColorStop(0,color+'55');glow.addColorStop(1,color+'00');c.fillStyle=glow;c.fillRect(-400,-190,800,380);
    c.fillStyle='#08111aee';c.fillRect(-320,-98,640,196);c.strokeStyle=color;c.lineWidth=2;c.beginPath();c.moveTo(-320,-98);c.lineTo(320,-98);c.moveTo(-320,98);c.lineTo(320,98);c.stroke();
    c.shadowColor=color;c.shadowBlur=24;c.fillStyle=color;c.textAlign='center';c.textBaseline='middle';c.font='800 22px sans-serif';c.fillText(cue.subtitle,0,-62);
    c.fillStyle='#fff';c.font='italic 900 76px sans-serif';c.fillText(cue.title,0,-5);c.shadowBlur=0;c.fillStyle='#cbd8e5';c.font='22px sans-serif';
    c.fillText(h.cue==='aced'?`${h.team==='red'?'蓝':'红'}方地面机器人全部阵亡`:`${h.team==='red'?'红':'蓝'}方 ${r?.slot??'?'}号 · ${r?.design_name||r?.role||''}`,0,62);
    c.fillStyle=color;c.fillRect(-320,98,640*Math.max(0,1-h.age/h.life),3);
    if(h.age<850){c.globalAlpha*=1-h.age/850;for(let i=0;i<12;i++){const angle=i*Math.PI/6,distance=100+h.age*.2;c.save();c.rotate(angle);c.fillRect(-2,-distance,4,16);c.restore();}}
    c.restore();
  }
}
