import type {ArmHardware,Frame,Robot,RobotHardware,TeamId} from './types';

// The built-in RM and free-battle themes last 156.36 s and 253.91 s. Leave
// a short tail for decode/clock jitter. See intro_seconds in server.py.
export const INTRO={open:10,team:8,faceoff:10,shot:5,standard:157,free:255};
export const MIN_CUT=5;
// The whole-team tactics cut: a share of the robots' time within these bounds. `robot` is the shortest
// shot that still gets all four camera beats (see introBeat).
const TACTICS={share:.15,max:24,floor:10,min:7,robot:7.1};
export const introMinimumSeconds=(robots:number)=>INTRO.open+2*INTRO.team+INTRO.faceoff+robots*MIN_CUT;
export const introSeconds=(robots:number,free=false,decoded=0)=>Math.max(
  introMinimumSeconds(robots),free?INTRO.free:INTRO.standard,
  Number.isFinite(decoded)?Math.ceil(decoded+.45):0
);
export type IntroSegment={kind:'open'}|{kind:'team';team:TeamId}|{kind:'tactics';team:TeamId}|{kind:'robot';team:TeamId;id:string;index:number;count:number}|{kind:'faceoff'};
export interface IntroCut{segment:IntroSegment;start:number;end:number;key:string}
// `planned` names the sides run by a whole-team strategy with a plan to show. Their tactics cut is paid
// for by the robot shots, never by a longer intro: the end of the walk-on is pinned to the music.
export function introSchedule(robots:{id:string;team:TeamId;slot:number}[],duration:number,planned:readonly TeamId[]=[]):IntroCut[]{
  const layout:{segment:IntroSegment;seconds:number;key:string}[]=[{segment:{kind:'open'},seconds:INTRO.open,key:'open'}];
  let plans=0;
  for(const team of ['red','blue'] as const){
    const list=robots.filter(r=>r.team===team).sort((a,b)=>a.slot-b.slot);
    layout.push({segment:{kind:'team',team},seconds:INTRO.team,key:'team-'+team});
    if(planned.includes(team)&&list.length){plans++;layout.push({segment:{kind:'tactics',team},seconds:0,key:'tactics-'+team});}
    list.forEach((r,index)=>layout.push({segment:{kind:'robot',team,id:r.id,index,count:list.length},seconds:INTRO.shot,key:'robot-'+r.id}));
  }
  layout.push({segment:{kind:'faceoff'},seconds:INTRO.faceoff,key:'faceoff'});
  // Keep the cards legible and give most of the extra time to the
  // machines. The first and last shots stay short even in a 1v1.
  const count=robots.length,span=Math.max(introMinimumSeconds(count),duration);
  const extra=span-introMinimumSeconds(count);
  const cardExtra=count?Math.min(4,extra*.025):extra/4;
  const pool=count*MIN_CUT+extra-4*cardExtra;
  const spare=(seconds:number)=>(pool-seconds*count)/Math.max(1,plans);
  const tactic=plans?Math.min(Math.max(TACTICS.min,Math.min(TACTICS.max,pool*TACTICS.share)),
    Math.max(TACTICS.min,spare(TACTICS.robot),Math.min(TACTICS.floor,spare(MIN_CUT)))):0;
  // A deck so large that every robot is already at its five-second floor borrows from the cards.
  const debt=Math.max(0,(tactic-spare(MIN_CUT))*plans);
  const cards=layout.filter(l=>l.segment.kind!=='robot'&&l.segment.kind!=='tactics');
  const slack=cards.reduce((sum,l)=>sum+l.seconds+cardExtra-MIN_CUT,0);
  const robotSeconds=(pool+debt-tactic*plans)/Math.max(1,count);
  const cuts:IntroCut[]=[];let at=0;
  for(const item of layout){
    const kind=item.segment.kind,card=item.seconds+cardExtra;
    const seconds=kind==='robot'?robotSeconds:kind==='tactics'?tactic:card-(card-MIN_CUT)*(slack>0?debt/slack:0);
    cuts.push({segment:item.segment,start:at,end:at+seconds,key:item.key});
    at+=seconds;
  }
  return cuts;
}
// The cut playing `elapsed` seconds into the intro, with its progress from 0 to 1.
export function introAt(cuts:IntroCut[],elapsed:number){
  if(!cuts.length)return null;
  const found=cuts.findIndex(c=>elapsed<c.end),i=found<0?cuts.length-1:found,cut=cuts[i];
  return {cut,index:i,progress:Math.max(0,Math.min(1,(elapsed-cut.start)/Math.max(.001,cut.end-cut.start))),length:cut.end-cut.start};
}

const ramp=(p:number,a:number,b:number)=>{
  const t=Math.max(0,Math.min(1,(p-a)/(b-a)));
  return t*t*(3-2*t);
};

// Cut points are fractions of an existing slot. A long free-battle solo
// alternates camera sides, while a five-second slot gets two reads, not four.
export function introBeat(progress:number,length:number){
  const count=Math.max(1,Math.round(length/10));
  const phase=Math.max(0,Math.min(1,progress))*count;
  const cycle=Math.min(count-1,Math.floor(phase));
  const u=phase-cycle,short=length/count<7;
  const start=short?(u<.51?0:.51):u<.275?0:u<.51 ? .275:u<.815 ? .51:.815;
  const end=short?(u<.51 ? .51:1):u<.275 ? .275:u<.51 ? .51:u<.815 ? .815:1;
  const cut=start===0?0:start===.275?1:start===.51?2:3;
  // `from` and `to` bound the beat in the progress of the whole slot.
  return {u,cycle,cut,local:(u-start)/(end-start),seconds:length/count,from:(cycle+start)/count,to:(cycle+end)/count};
}

export type DemoRig='arm'|'hangar'|'air'|'jump'|'sentry'|'hero'|'swerve'|'slide';
export function demoRig(r:Robot,hw?:RobotHardware):DemoRig{
  if(r.role==='heavy'||r.role==='engineer')return 'arm';
  if(r.role==='aerial')return hw?.drone||r.drones?.length?'hangar':'air';
  if(r.role==='hero')return 'hero';
  if(r.role==='sentry')return 'sentry';
  if(r.legs?.length&&hw?.capabilities?.jump)return 'jump';
  return hw?.chassis_type==='swerve'?'swerve':'slide';
}

export function introStunt(progress:number,length:number,kind:DemoRig){
  const {u}=introBeat(progress,length);
  // Show a short jump in slow motion. Before liftoff and after contact
  // the legs shorten with the chassis so neither tyre leaves the floor.
  const jump=kind==='jump';
  const compress=ramp(u,.474,.555)-ramp(u,.555,.605);
  const landing=ramp(u,.733,.77)-ramp(u,.77,.84);
  const air=Math.min(1,Math.max(0,(u-.605)/.128));
  const height=jump?4*.265*air*(1-air):0;
  const stride=jump?-.047*compress-.038*landing+.041*(ramp(u,.56,.62)-ramp(u,.622,.684))*(4*air*(1-air)):0;
  const lateral=(kind==='slide'||kind==='swerve') ? .145*(ramp(u,.51,.59)-2*ramp(u,.61,.726)+ramp(u,.746,.846)):0;
  const lift=kind==='arm'?ramp(u,.51,.59)-ramp(u,.731,.84):0;
  const pulse=ramp(u,.52,.59)-ramp(u,.74,.81);
  const recoil=(kind==='hero'||kind==='sentry') ? .036*(ramp(u,.638,.651)-ramp(u,.651,.726)):0;
  return {height,stride,lateral,lift,pulse,recoil};
}
// All presentation joints use absolute cut time. Pausing, seeking, skipping or
// rendering the same instant at a different FPS cannot advance the simulation.
export function introMotion(segment:IntroSegment,progress:number,length:number,r:Robot){
  const solo=segment.kind==='robot';
  if(solo?segment.id!==r.id:'team' in segment&&segment.team!==r.team)return null;
  const {cycle,u:p}=introBeat(progress,length);
  const delay=solo?0:((r.slot*3+(r.team==='blue'?2:0))%7)*.037;
  const t=Math.max(0,(p-delay)/(1-delay));
  const sign=(r.slot+cycle)%2?1:-1;
  const amplitude=solo?1:.44;
  const flying=r.role==='aerial',service=r.role==='heavy'||r.role==='engineer';
  const lift=ramp(t,.08,.33)-ramp(t,.65,.91);
  const track=ramp(t,0,.25)-2*ramp(t,.29,.69)+ramp(t,.74,1);
  const approach=ramp(t,.01,.3)-ramp(t,.66,.99);
  const sweep=r.role==='sentry'?1.08:service ? .22:r.role==='hero' ? .46:.69;
  return {
    advance:solo&&!flying?approach*(service ? .09:r.role==='sentry' ? .08:.17):0,
    yaw:amplitude*sign*track*sweep,
    elevation:amplitude*(r.role==='hero' ? .34:.19)*(ramp(t,.14,.43)-ramp(t,.5,.82)),
    lift:amplitude*lift,
    wrist:solo?ramp(t,.34,.48)-ramp(t,.51,.64):0,
    hover:flying&&!r.drones?.length&&!r.grounded ? .11*lift*amplitude:0,
  };
}

// A roll is optional, particularly on tightly packed custom lineups. Keep a
// conservative margin at both the perimeter and the next robot.
export function introRollLimit(f:Frame,r:Robot){
  const radius=Math.max(.38,r.radius);
  let room=Math.min(r.x,r.y,f.arena.width-r.x,f.arena.height-r.y)-radius;
  for(const other of f.robots)if(other!==r)
    room=Math.min(room,Math.hypot(r.x-other.x,r.y-other.y)-radius-Math.max(.38,other.radius));
  for(const b of f.arena.obstacles){
    const x=r.x-b.x-b.w/2,y=r.y-b.y-b.h/2,c=Math.cos(b.rotation||0),s=Math.sin(b.rotation||0);
    const dx=Math.max(0,Math.abs(x*c+y*s)-b.w/2),dy=Math.max(0,Math.abs(y*c-x*s)-b.h/2);
    room=Math.min(room,Math.hypot(dx,dy)-radius);
  }
  return Math.max(0,room-.04);
}

export function introArm(q:number[],spec:ArmHardware,lift:number,wrist:number,extension=0){
  // Lift the stowed boom vertically, then exercise the wrist and gripper.
  // No lateral swing through the gimbal or the neighbouring machine.
  for(const [i,delta] of [[1,.145*lift],[2,.042*extension],[5,.65*wrist],[6,.78*wrist]]){
    const [low,high]=spec.limits[i];
    q[i]=Math.min(high,Math.max(low,q[i]+delta));
  }
}

export function introDrone(progress:number,length:number,index:number){
  const cycles=Math.max(1,Math.round(length/10));
  const t=progress*cycles,beat=t-Math.floor(t),delay=((index-1)%5)*.073;
  const p=Math.max(0,(beat-delay)/(1-delay));
  const height=(.21+.042*((index-1)%3))*(ramp(p,.13,.39)-ramp(p,.72,.9));
  const spread=.16*(ramp(p,.397,.55)-ramp(p,.63,.72));
  // Integral turns at either end, so the blades stop at their parked pose.
  const angle=2*Math.PI*Math.max(1,Math.round(length/cycles*3.5))*ramp(p,0,1);
  return {height,angle,spread};
}
