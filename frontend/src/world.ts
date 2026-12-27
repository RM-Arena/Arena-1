import * as THREE from 'three';
import type {Frame,RenderFeed,Robot} from './types';

// The first-person eye sits this many muzzle heights above the barrel line. The lift keeps the
// camera clear of its own barrel while the view stays parallel to it; the 0.85 factor lowers the
// eye 15 % from the previous 1.495 so the cockpit sits closer to the gun it is aiming.
export const FPV_EYE_LIFT=1.27;

// Frame-rate independent easing. A `lerp(target, dt*k)` factor changes its response with the frame
// rate — the same camera is twice as sluggish at 120 Hz as at 60 Hz, and a dropped frame overshoots —
// so every camera follower uses this exponential form instead: the fraction of the gap closed in `dt`
// is the same at any refresh, and the motion stays continuous through a hitch.
export const dampFactor=(rate:number,dt:number)=>1-Math.exp(-Math.max(0,rate)*Math.max(0,dt));

// Common panel rates, slowest first. The frame-time controller snaps its measured refresh to one of
// these — the fastest the measurement is within 8 % of — so a stray fast frame cannot make a 60 Hz
// panel look like an 80 Hz one and shrink the budget the scene aims at. A 120 Hz panel gets 8.3 ms.
export const DISPLAY_RATES=[60,75,90,100,120,144,165,240];
export const displayRate=(hz:number)=>DISPLAY_RATES.reduce((best,rate)=>rate<=Math.max(60,hz)*1.08?rate:best,60);
export const displayBudget=(hz:number)=>1/displayRate(hz);

export const toWorld=(arena:{width:number;height:number},x:number,y:number,z=0,out=new THREE.Vector3())=>out.set(x-arena.width/2,z,y-arena.height/2);

// At a steady cadence the next packet must arrive at phase 1. Stretching every blend leaves
// part of the move unfinished, which then jumps forward whenever the snapshot pair changes.
export function sampleSpan(feed:RenderFeed){
  return feed.pace||((feed.frame?.dt||.05)*1000/Math.max(.5,feed.speed));
}

const MAX_LEAD=.18;
const CLOCK_GAIN=.1;
function liveAlpha(feed:RenderFeed,now:number){
  if(!feed.previous||feed.paused)return 1;
  const start=feed.phaseStart??0;
  // Ease a small lead back towards the measured cadence over several ticks.
  return Math.min(1+MAX_LEAD,start+Math.max(0,now-feed.received)/sampleSpan(feed)*(1-CLOCK_GAIN*start));
}

// Local and online snapshots share one clock. Keep the newest frame directly available to
// the cockpit and events even when the previous pose has been extrapolated a few milliseconds.
type LiveSnapshot=Pick<RenderFeed,'received'|'speed'|'paused'|'generation'|'events'>&{frame:Frame};
export function liveFeed(old:RenderFeed,next:LiveSnapshot):RenderFeed{
  const {frame,received,speed}=next;
  const gap=received-old.received;
  const previous=!old.replay&&old.generation===next.generation&&old.frame&&frame.tick>old.frame.tick
    &&gap>=0&&gap<600&&frame.time-old.frame.time<.6?old.frame:null;
  let pace=(frame.dt||.05)*1000/speed,phaseStart=0;
  if(previous&&!old.paused&&!next.paused&&speed===old.speed){
    pace=sampleSpan(old);
    if(gap>4)pace+=CLOCK_GAIN*(Math.min(gap,pace*3)-pace);
    // The preceding pair may already have passed its endpoint. Carry that distance into
    // the new pair to avoid a backwards step, converting to its actual number of ticks.
    if(old.previous){
      const ticks=previous.tick-old.previous.tick;
      phaseStart=Math.min(MAX_LEAD,Math.max(0,liveAlpha(old,received)-1)*ticks/(frame.tick-previous.tick));
    }
  }
  return {...next,previous,replay:false,pace,phaseStart};
}

// Called once before the scene's frame callbacks so models, effects and camera share a timestamp.
export function sampleFeed(feed:RenderFeed,now=performance.now()){
  if(!feed.replay)feed.alpha=liveAlpha(feed,now);
}
export function feedAlpha(feed:RenderFeed){
  if(!feed.frame||feed.paused)return 1;
  return feed.alpha??(feed.replay?1:liveAlpha(feed,performance.now()));
}

// Cubic Hermite through p0 → p1 with the sample velocities as tangents. A straight line between two
// snapshots is continuous in position but not in velocity: the eye changes speed abruptly at every
// packet boundary, which reads as a series of small ticks even at a steady frame rate. The engine
// publishes the velocity of every body, so the curve can start and end with the simulated velocity.
const hermite=(p0:number,p1:number,m0:number,m1:number,t:number)=>{
  const t2=t*t,t3=t2*t;
  return (2*t3-3*t2+1)*p0+(t3-2*t2+t)*m0+(-2*t3+3*t2)*p1+(t3-t2)*m1;
};

export function robotWorld(feed:RenderFeed,r:Robot,alpha:number,out:THREE.Vector3){
  const f=feed.frame!;
  const old=feed.previous?.robots.find(o=>o.id===r.id)||r;
  const ox=old.x-f.arena.width/2,oy=old.z||0,oz=old.y-f.arena.height/2;
  const nx=r.x-f.arena.width/2,ny=r.z||0,nz=r.y-f.arena.height/2;
  if(old===r){return out.set(nx,ny,nz);}
  // The engine publishes metres per simulation second. The same two poses must trace the
  // same path at every replay speed and even when a packet spans several simulation ticks.
  const dt=(f.time-feed.previous!.time)||f.dt;
  const gap=Math.hypot(nx-ox,nz-oz);
  const speed=Math.max(Math.hypot(old.vx||0,old.vy||0),Math.hypot(r.vx||0,r.vy||0));
  // Do not extrapolate a respawn or a seek past its destination.
  if(dt<=0||dt>.6||gap>2||gap>speed*dt*4+.25){
    const u=Math.min(1,alpha);
    return out.set(ox+(nx-ox)*u,oy+(ny-oy)*u,oz+(nz-oz)*u);
  }
  // Beyond the endpoint a cubic can reverse even after a clean stop. Continue on its tangent.
  if(alpha>1){
    const extra=(alpha-1)*dt;
    return out.set(nx+(r.vx||0)*extra,ny+(r.vz||0)*extra,nz+(r.vy||0)*extra);
  }
  return out.set(
    hermite(ox,nx,(old.vx||0)*dt,(r.vx||0)*dt,alpha),
    hermite(oy,ny,(old.vz||0)*dt,(r.vz||0)*dt,alpha),
    hermite(oz,nz,(old.vy||0)*dt,(r.vy||0)*dt,alpha));
}


const eye=new THREE.Vector3();
// Scale for a camera-facing overlay so `unit` world metres track perspective, softly floored and capped as a share of the viewport's shorter side.
export function screenFit(position:THREE.Vector3,camera:THREE.Camera,viewport:{width:number;height:number},unit:number,min:number,max:number){
  const fov=(camera as THREE.PerspectiveCamera).fov||42,distance=Math.max(.5,camera.getWorldPosition(eye).distanceTo(position));
  const raw=unit*viewport.height/(2*Math.tan(fov*Math.PI/360)*distance),side=Math.min(viewport.width,viewport.height);
  return Math.min(max*side,Math.hypot(min*side,raw))/raw;
}
