import type {Frame,Robot} from './types';
import {demoRig,introBeat,introMotion,introStunt,type IntroSegment} from './intro';
import {sightBlocked} from './aiming';
import {terrainHeight} from './terrain';

// Where the camera of a robot's walk-on stands. Everything here is a pure function of the starting
// frame and the time in the cut, in field metres (x, y, height).
type Point=[number,number,number];
type RobotCut=Extract<IntroSegment,{kind:'robot'}>;
// How one beat departs from its authored move: played from the other side, turned around the machine
// (radians) or raised (in machine spans).
export interface IntroView{mirror:boolean;turn:number;rise:number}
export interface IntroPose{eye:Point;look:Point;lens:number;roll:number;reach:number}
export const AUTHORED:IntroView={mirror:false,turn:0,rise:0};

const clamp=(v:number,low:number,high:number)=>Math.max(low,Math.min(high,v));
const smooth=(v:number,a:number,b:number)=>{const t=clamp((v-a)/(b-a),0,1);return t*t*(3-2*t);};
const hardware=(f:Frame,r:Robot)=>f.robot_models?.[String(r.model_slot??r.slot)];

export function robotPose(s:RobotCut,u:number,length:number,frame:Frame,view:IntroView=AUTHORED):IntroPose|null{
  const r=frame.robots.find(v=>v.id===s.id);
  if(!r)return null;
  const hw=hardware(frame,r),dims=hw?.stowed_m||[.6,.6,.5];
  const kind=demoRig(r,hw),hangar=kind==='hangar',arm=kind==='arm';
  const {cycle,cut,local}=introBeat(u,length);
  const sign=(s.index+cycle)%2?-1:1;
  const p=.35*local+.65*local*local*(3-2*local);
  // The other side runs its arc backwards, so it still cuts to and from the neighbouring beats at a
  // clearly different angle.
  const q=view.mirror?1-p:p,flip=view.mirror?-1:1;
  const movement=introMotion(s,u,length,r)!;
  const stunt=introStunt(u,length,kind);
  const span=Math.max(dims[0],dims[1],dims[2]*.85,.52),tall=dims[2]||.6;
  const z=r.z||0;
  let az=0,dist=1,h=0,focus=.45*tall,lens=42,roll=0;
  // Long lens reveal, mechanical insert, full-body action and end portrait.
  switch(cut){
    case 0:
      az=sign*(.98-.52*q);
      dist=span*(4.25-1.24*p);h=span*(1.06-.45*p);
      focus=tall*.48;lens=40-p*5;break;
    case 1:
      az=-sign*(.48+.62*q);
      dist=span*(2.44-.34*p);h=span*(.5+.71*p);
      focus=hangar ? .31:arm?tall*.81:kind==='jump'?tall*.32:tall*.73;
      lens=34-4*p;roll=.035*sign*flip*(1-p);break;
    case 2:
      az=sign*(1.08-.81*q);
      dist=span*(3.55-.48*Math.sin(Math.PI*p));h=span*(1.86-1.06*p);
      focus=hangar ? .265:arm?tall*.64:tall*.46;
      lens=42-3*p;break;
    default:
      az=-sign*(.78-.39*q);h=span*(.83+.7*p);
      dist=span*(2.94+.91*p);focus=tall*.47;lens=36;
  }
  if(hangar){
    // Look down into the dock on the centre gantry, above the rail.
    h+=cut===1 ? .22:.34;
    focus=Math.max(focus,.18);
    az*=.68;
  }
  if(kind==='air'){h*=.68;dist*=1.14;}
  h+=view.rise*span;
  const a=r.heading+flip*az+view.turn;
  const travel=movement.advance-stunt.recoil;
  const px=r.x+Math.cos(r.heading)*travel-Math.sin(r.heading)*stunt.lateral;
  const py=r.y+Math.sin(r.heading)*travel+Math.cos(r.heading)*stunt.lateral;
  const dx=Math.cos(a)*dist,dy=Math.sin(a)*dist;
  // Lift over neighbours instead of filming through a second chassis.
  for(const other of frame.robots){
    if(other===r||Math.abs(other.z-z)>1.25)continue;
    const ox=other.x-r.x,oy=other.y-r.y,t=(ox*dx+oy*dy)/(dist*dist);
    if(t<=.06||t>1.35)continue;
    const edge=Math.hypot(ox-dx*t,oy-dy*t);
    const weight=(1-smooth(edge,.34,.86))*(1-smooth(t,.96,1.35));
    const above=other.z-z+(hardware(frame,other)?.stowed_m[2]??.6)+.22;
    h+=Math.max(0,focus+(above-focus)/Math.max(.34,t)-h)*weight;
  }
  const lift=stunt.height+stunt.stride+movement.hover;
  const ex=clamp(px+dx,.08,frame.arena.width-.08),ey=clamp(py+dy,.08,frame.arena.height-.08);
  return {eye:[ex,ey,z+h+lift*.48],look:[px,py,z+focus+lift*.84],lens,roll,
    // The part of the intended distance the perimeter leaves.
    reach:Math.hypot(ex-px,ey-py)/dist};
}

// The base and the outpost are upright round towers: a margin around their collision radius covers
// the skirt and the armour plates, and the height is that of the structure above its own origin.
const TOWER={margin:.12,base:1.3,outpost:1.7};
interface Pillar{x:number;y:number;radius:number;bottom:number;top:number}
function throughPillar(b:Pillar,from:Point,to:Point){
  const dx=to[0]-from[0],dy=to[1]-from[1],dz=to[2]-from[2],ox=from[0]-b.x,oy=from[1]-b.y;
  const a=dx*dx+dy*dy,k=ox*dx+oy*dy,c=ox*ox+oy*oy-b.radius*b.radius;
  let t0=0,t1=1;
  if(a<1e-12){if(c>0)return false;}
  else{
    const root=k*k-a*c;
    if(root<=0)return false;
    const w=Math.sqrt(root);t0=Math.max(0,(-k-w)/a);t1=Math.min(1,(-k+w)/a);
  }
  if(t0>t1)return false;
  const z0=from[2]+dz*t0,z1=from[2]+dz*t1;
  return Math.max(z0,z1)>b.bottom&&Math.min(z0,z1)<b.top;
}

// What can stand between the lens and this robot: only the part of the field within a shot's reach.
function surroundings(frame:Frame,r:Robot,range:number){
  const near=(x:number,y:number,size:number)=>Math.hypot(x-r.x,y-r.y)<range+size;
  const pillars:Pillar[]=[];
  for(const [group,height] of [[frame.bases,TOWER.base],[frame.outposts,TOWER.outpost]] as const)
    for(const b of Object.values(group??{}))if(near(b.x,b.y,b.radius))
      pillars.push({x:b.x,y:b.y,radius:b.radius+TOWER.margin,bottom:0,top:(b.z??0)+height});
  // A neighbour is a box; the round body inside its footprint leaves out the open corners.
  for(const o of frame.robots)if(o!==r&&near(o.x,o.y,o.radius)){
    const [l,w,h]=hardware(frame,o)?.stowed_m??[.6,.6,.6];
    pillars.push({x:o.x,y:o.y,radius:Math.min(o.radius,l/2,w/2),bottom:o.z,top:o.z+h});
  }
  const terrain=frame.arena.terrain.filter(t=>near(t.x+t.w/2,t.y+t.h/2,Math.hypot(t.w,t.h)/2));
  // The walls go to `sightBlocked` without the terrain: the ground has its own, stricter test here.
  const walls={...frame.arena,terrain:[],
    obstacles:frame.arena.obstacles.filter(w=>near(w.x+w.w/2,w.y+w.h/2,Math.hypot(w.w,w.h)/2))};
  return {arena:frame.arena,terrain,walls,pillars};
}
type Surroundings=ReturnType<typeof surroundings>;

// The lens stays clear of the deck it hangs over, and its line to the machine clears every ledge on the
// way. The last stretch forgives the ground the wheels stand on.
const HEADROOM=.22;
function throughGround({arena,terrain}:Surroundings,from:Point,to:Point){
  const steps=Math.ceil(Math.hypot(to[0]-from[0],to[1]-from[1])/.1)||1;
  for(let i=1;i<steps;i++){
    const t=i/steps,z=from[2]+(to[2]-from[2])*t;
    if(terrainHeight(arena,from[0]+(to[0]-from[0])*t,from[1]+(to[1]-from[1])*t,terrain)>z+(t<.8 ? -.02:.12))return true;
  }
  return false;
}

// How much of the machine the lens sees at one instant, from 0 to 1: a grid of nine points across
// its silhouette, each on an unobstructed line to the eye. An insert crops the machine on purpose, so
// only the points inside a 16:9 picture count.
function exposure(pose:IntroPose,r:Robot,dims:readonly number[],around:Surroundings){
  const [ex,ey,ez]=pose.eye,[px,py,pz]=pose.look,flat=Math.hypot(px-ex,py-ey)||1e-6,far=Math.hypot(flat,pz-ez);
  const cx=(px-ex)/flat,cy=(py-ey)/flat,cos=flat/far,sin=(pz-ez)/far;
  const half=.36*Math.max(dims[0],dims[1]),high=Math.tan(pose.lens*Math.PI/360),wide=high*16/9;
  if(terrainHeight(around.arena,ex,ey,around.terrain)+HEADROOM>ez)return 0;
  let seen=0,framed=0;
  for(const side of [-1,0,1]){
    // From the feet up: once a line clears the ground, every higher one over the same path does too.
    let grounded=true;
    for(const level of [.15,.5,.88]){
      const to:Point=[px-cy*side*half,py+cx*side*half,(r.z||0)+dims[2]*level];
      const drop=to[2]-ez,depth=flat*cos+drop*sin;
      if(depth<=0||Math.abs(side*half)>wide*depth||Math.abs(drop*cos-flat*sin)>high*depth)continue;
      framed++;
      if(around.pillars.some(b=>throughPillar(b,pose.eye,to))||sightBlocked(around.walls,pose.eye,to))continue;
      grounded=grounded&&throughGround(around,pose.eye,to);
      if(!grounded)seen++;
    }
  }
  return framed?seen/framed:0;
}

// The least and the average exposure over the beat playing at `u`, and the least room it has.
// Sampling stops once the least drops below `enough`.
const SAMPLES=9;
export function beatExposure(s:RobotCut,u:number,length:number,frame:Frame,view:IntroView,enough=0,around?:Surroundings){
  const r=frame.robots.find(v=>v.id===s.id);
  if(!r)return {least:1,mean:1,reach:1};
  const dims=hardware(frame,r)?.stowed_m||[.6,.6,.5],{from,to}=introBeat(u,length);
  const field=around??surroundings(frame,r,5*Math.max(...dims));
  let least=1,sum=0,reach=1,count=0;
  for(let i=0;i<SAMPLES&&least>=enough;i++,count++){
    const pose=robotPose(s,from+(to-from)*(.002+.996*i/(SAMPLES-1)),length,frame,view)!;
    const seen=exposure(pose,r,dims,field);
    least=Math.min(least,seen);sum+=seen;reach=Math.min(reach,pose.reach);
  }
  return {least,mean:sum/count,reach};
}

// Every departure worth trying, the smallest first. The front of the machine stays on camera until
// nothing else is left.
const VIEWS:IntroView[]=[0,.3,-.3,.6,-.6,.95,-.95,1.35,-1.35,1.8,-1.8,2.4,-2.4]
  .flatMap(turn=>[false,true].flatMap(mirror=>[0,.7,1.5].map(rise=>({mirror,turn,rise}))))
  .map(view=>({view,cost:(view.mirror ? .2:0)+Math.abs(view.turn)+.45*view.rise}))
  .sort((a,b)=>a.cost-b.cost).map(v=>v.view);
const CLEAR=.85,ROOM=.7;

// The view for the whole beat playing at `u`. A beat keeps one view from its first to its last frame,
// so the camera never jumps inside a move. The authored one stays unless a building, a wall or a
// neighbour covers the machine; in a corner where nothing is clear, the most open view wins.
export function introView(s:RobotCut,u:number,length:number,frame:Frame):IntroView{
  const r=frame.robots.find(v=>v.id===s.id);
  if(!r)return AUTHORED;
  const dims=hardware(frame,r)?.stowed_m||[.6,.6,.5],around=surroundings(frame,r,5*Math.max(...dims));
  let best=AUTHORED,score=-1;
  for(const view of VIEWS){
    // Below this a view can no longer overtake the best one so far.
    const {least,mean,reach}=beatExposure(s,u,length,frame,view,Math.min(CLEAR,score-.5-.3*ROOM),around);
    if(least>=CLEAR&&(reach>=ROOM||view===VIEWS[0]))return view;
    const value=least+.5*mean+.3*Math.min(ROOM,reach);
    if(value>score+1e-9){score=value;best=view;}
  }
  return best;
}
