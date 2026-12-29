import {useEffect,useMemo,useRef,useState,type CSSProperties,type MutableRefObject} from 'react';
import {ArrowLeft,LogOut,X,Maximize2,Minimize2,Swords,Shield,Move} from 'lucide-react';
import {ROLE_NAMES,type Arena,type CameraMode,type Frame,type MatchEvent,type PilotView,type RenderFeed,type Robot,type RobotHardware,type Structure,type TeamId} from './types';
import {CameraControls} from './CameraControls';
import {RespawnPanel} from './RespawnPanel';
import {terrainHeight} from './terrain';
import {FPV_EYE_LIFT} from './world';
import {lobScope,pilotAim} from './scope';
import {robotBuffs,type BuffChip} from './buffs';
import {BuffChips} from './BuffChips';
import {assemblyFailText,assemblyRefusedText} from './assemblyNotes';
import {lobPoint as lobPointAt,lockTarget as lockTargetAt,shortest} from './aiming';
import './pilot.css';

// Sent at the simulation's own 20 Hz cadence; the server holds the last command for a
// little longer, so a dropped or late request never stalls the robot.
const SEND_MS=50;
// Input is also pushed on the leading edge of a change (see `nudge`) as long as a request is not
// already in flight, which takes the worst-case input latency from 50 ms down to one round trip.
const NUDGE_MS=12;
// The first-person lens is 64°, so one mouse pixel has to turn the gimbal further than it did on
// the old 80° view for the same hand movement; keeping the ratio keeps the aim familiar.
// The lobbed-fire sight magnifies only its aperture (2.5×), so the mouse is slowed by the same
// factor while it is on the eye; the field around it stays at the plain first-person scale.
const LOB_SCALE=2.5;
// The 42 mm shell on its flat arc carries about 21 m; past that the crosshair cannot be the impact
// point any more, so the cockpit says so instead of firing a round that falls short.
const LOB_MAX_RANGE=20.5;
const FOV_SCALE=64/80;
const YAW_SENSITIVITY=.0042*FOV_SCALE,PITCH_SENSITIVITY=.0032*FOV_SCALE;
const PITCH_MIN=-.26,PITCH_MAX=.78;
// Radians the gimbal may turn per send. The 2027 turrets slew at 4.5-8 rad/s and the engine clamps
// every command to the design's own rate, so this only paces the *commanded* angle: 7.8 rad/s is the
// old 6.5 + 20 %, which lets a fast turret chase the mouse a fifth sooner while a slow one is still
// held by its own hardware. The cap keeps the cockpit from widening the gap on a dropped request.
const STEP_RATE=7.8;
// Key aim follows at the same +20 % cadence as the mouse (was 3.4 / 1.9 rad/s).
const KEY_YAW_RATE=4.1,KEY_PITCH_RATE=2.3;
// Holding a turn key for this long ramps the keyboard rate up to double, so tap-aim stays precise
// while a long slewing turn does not feel sticky.
const KEY_RAMP=0.7;
// How fast the eye borrows the gun's angle while the aim assist is locked (rad/s of blend). 16.8 is
// the old 14 + 20 %, so the view settles onto a lock as promptly as the gun arrives on it.
const LOCK_FOLLOW=16.8;
// The assist's own geometry and limits live in `aiming.ts`; nothing here needs to repeat them.
// 小陀螺: the chassis spins under a gimbal that keeps the world aim, like the reference simulator's
// standard mecanum spin. The engine caps a chassis yaw command at ±12 rad/s. A pilot spins with the
// yaw motors' burst authority (`yaw_boost`), which is what makes the hull twice as fast as the
// rated motors allow: measured 10.3 rad/s against 5.0 rad/s for the same chassis without it.
const SPIN_MAX=12,SPIN_MARGIN=.9,SPIN_LUNGE=1.9;
// Supercapacitor dump: the engine's chassis budget is capped at 200 W and anything above the
// robot's own limit is drawn from the supercap (1800 J), so holding C asks for the full budget.
const SUPERCAP_POWER=200;
// Wheel-legged jump, tuned to the engine's leg thrust: crouch, push, then absorb. The latest
// spec halves the jump authority to keep the leap manageable while the chassis remains stable in air.
const JUMP_STRENGTH=.5,JUMP_CROUCH_MS=200,JUMP_LAND_MS=500,JUMP_TIMEOUT_MS=1800;
const HELD_KEYS=['Space','KeyF','KeyI','KeyJ','KeyW','KeyA','KeyS','KeyD','KeyX','KeyC','ShiftLeft','ShiftRight','ArrowLeft','ArrowRight','ArrowUp','ArrowDown'];
const INPUT_REPEAT_BLOCK=new Set(['Space','KeyB','KeyC','KeyI','KeyJ','ShiftLeft','ShiftRight','ArrowLeft','ArrowRight','ArrowUp','ArrowDown']);

type PilotAction={move:[number,number];aim:number;pitch:number;fire:boolean;brake?:boolean;power?:number;yaw_rate?:number;yaw_boost?:number;heading?:number;leg_height?:number;jump?:number;climb?:number;buy_ammo?:{remote:boolean;amount?:number};remote_heal?:boolean;revive?:boolean;install_launcher?:boolean;pick_unit?:boolean;assembly?:number;assembly_insert?:boolean;assembly_lift?:boolean;assembly_flip?:boolean;assembly_rotate?:number;assembly_confirm?:boolean;assembly_extract?:boolean;assembly_cancel?:boolean;aim_point?:[number,number,number];posture?:Posture};
// The 2027 sentry fights from one of three stances; the engine switches them through the same
// per-robot action channel the rest of the pilot's commands use.
export type Posture='attack'|'defense'|'move';
export const POSTURE_NAMES:Record<Posture,string>={attack:'进攻',defense:'防御',move:'移动'};
const POSTURE_OPTIONS=[
  {id:'attack' as const,name:'进攻',desc:'火力优先',Icon:Swords},
  {id:'defense' as const,name:'防御',desc:'减伤优先',Icon:Shield},
  {id:'move' as const,name:'移动',desc:'机动优先',Icon:Move},
];

const wrap=(a:number)=>((a%(Math.PI*2))+Math.PI*2)%(Math.PI*2);

function command(yaw:number,pitch:number,keys:Set<string>,spin=0,options:{fire:boolean;boost:boolean;limit:number;legHeight?:number|null;jump?:number|null;climb?:boolean}):PilotAction{
  const forward=(keys.has('KeyW')?1:0)-(keys.has('KeyS')?1:0);
  // While spinning, A/D choose the rotation direction instead of strafing.
  const strafe=spin?0:(keys.has('KeyD')?1:0)-(keys.has('KeyA')?1:0);
  const brake=keys.has('KeyX');
  let mx=0,my=0;
  if(!brake&&(forward||strafe)){
    // Engine axes: forward is (cos yaw, sin yaw), screen right is (-sin yaw, cos yaw).
    const dx=Math.cos(yaw)*forward-Math.sin(yaw)*strafe;
    const dy=Math.sin(yaw)*forward+Math.cos(yaw)*strafe;
    const length=Math.hypot(dx,dy);
    mx=dx/length;my=dy/length;
  }
  // Releasing the throttle sends a zero move on purpose: powered motors then hold the chassis and
  // brake at the model's brake force, which stops it in a fraction of the time that driving
  // backwards against the motion would (that route is limited by motor power and even overshoots
  // into reverse), and it cannot creep backwards once the robot has stopped.
  const driving=!brake&&(!!forward||!!strafe||!!mx||!!my);
  const action:PilotAction={move:[mx,my],aim:wrap(yaw),pitch:Math.min(PITCH_MAX,Math.max(PITCH_MIN,pitch)),fire:options.fire};
  if(brake)action.brake=true;
  if(spin)action.yaw_rate=spin;
  // Chassis and gimbal each carry their own forward axis; by default the hull follows the gimbal's
  // forward, so the robot drives where the pilot looks while the gimbal keeps the world aim.
  if(!spin)action.heading=wrap(yaw);
  // The pilot uses the robot's current power budget while driving and spinning. A dedicated
  // supercap dump is only used when C is held; otherwise the engine runs on the chassis' own limit.
  if(options.boost)action.power=SUPERCAP_POWER;
  else if(driving)action.power=Math.min(SUPERCAP_POWER,Math.max(1,Math.round(options.limit)));
  // Small-spin burst authority is only unlocked by the capacitor dump; otherwise the hull follows the
  // chassis' rated yaw power and stays predictable.
  if(spin&&options.boost)action.yaw_boost=1;
  if(options.legHeight!==null&&options.legHeight!==undefined)action.leg_height=options.legHeight;
  if(options.jump)action.jump=options.jump;
  // Step-climbing mode: the legs mount a kerb or stair the chassis is touching.
  if(options.climb)action.climb=1;
  return action;
}

// The assist itself lives in `aiming.ts` (pure geometry, tested without a browser); this only pins
// the cockpit's own eye height to it.
export const lockTarget=(robot:Robot,robots:Robot[],arena:Arena,view:{yaw:number;pitch:number},frame:Frame,keep?:string|null)=>
  lockTargetAt(robot,robots,arena,view,frame,keep,FPV_EYE_LIFT);

// Lock readout: a structure has no slot number, and its colour follows the actual owner (an
// outpost rebuilt by the other team is labelled with the team that holds it).
function lockLabel(id:string,side?:TeamId){
  const [key,...rest]=id.split('_');
  const labelSide=(side??key)==='red'?'红方':'蓝方';
  const kind=rest.join('_');
  if(kind==='base')return `${labelSide} 基地装甲`;
  if(kind==='outpost')return `${labelSide} 前哨站装甲`;
  return `${labelSide} ${id.split('-')[1]} 号`;
}

// The impact point under the crosshair for a lobbed shell, at the cockpit's own eye height.
const lobPoint=(robot:Robot,frame:Frame,yaw:number,pitch:number)=>lobPointAt(robot,frame,yaw,pitch,FPV_EYE_LIFT);


// The heavy robot's third energy unit rides in the gripper once both storage bays are full, so the
// cockpit counts it as carried: the model shows it clamped in the jaws.
const unitsOnBoard=(robot:Robot|null|undefined)=>
  !robot?0:(robot.carried_units??0)+(robot.unit_pickup?.stage==='carrying'?1:0);

// The team's resource dispenser: the pickup point the arm has to reach, so the cockpit can tell a
// pilot where to park and refuse a grab that the arm could never reach. The wrist only arrives
// from one arm-length out, on the dispenser's own side; that is the same park point the SDK's
// `resource_pickup_point` uses, and a two-arm mast is shorter so it stands closer to the hub.
type ResourceSpot={x:number;y:number;dir:[number,number];reach:number};
const resourceSpot=(robot:Robot|null,frame?:Frame):ResourceSpot|null=>{
  if(!robot||!frame)return null;
  const fixtures=(frame.arena as {field_geometry?:{fixtures?:{kind?:string;team?:TeamId;pick_point?:number[];pick_dir?:number[]}[]}}|undefined)?.field_geometry?.fixtures;
  const found=fixtures?.find(f=>f.kind==='resource'&&f.team===robot.team);
  if(!found?.pick_point)return null;
  return {x:found.pick_point[0],y:found.pick_point[1],dir:[found.pick_dir?.[0]??0,found.pick_dir?.[1]??0],reach:(robot.arm_count??1)>=2?.48:.60};
};

// Leaving the resource zone cancels a grab, but standing anywhere inside it is not enough: the
// extension joint clamps at 0.7 m, so a unit more than a hand's width past the park point never
// arrives and the grab used to sit at "approaching 0%" forever. The cockpit only starts a grab
// inside the zone, within arm's reach of the unit and roughly facing the dispenser, and the
// guidance uses the same numbers.
const PICK_REACH_SLACK=.22,PICK_FACING=Math.PI/3;

// Local purchasing needs the robot on its own supply pad, high point, or a fully controlled
// outpost — the same zones the rulebook accepts. Anything else is a remote order.
const inSupply=(robot:Robot|null,frame?:Frame)=>{
  if(!robot)return false;
  const zones=robot.last_raw_zones??[];
  const team=robot.team,other:TeamId=team==='red'?'blue':'red';
  if(zones.includes(`${team}_base`)||zones.includes(`${team}_supply`)||zones.includes(`${team}_high_point`))return true;
  if(frame?.season!=='2027'){
    // 2026 also accepts a live own outpost, or the enemy one while it is down (first 5 minutes).
    const own=frame?.outposts?.[team],foe=frame?.outposts?.[other];
    if(own&&own.hp>0&&zones.includes(`${team}_outpost`))return true;
    if(foe&&foe.hp<=0&&(frame?.time??0)<300&&zones.includes(`${other}_outpost`))return true;
    return false;
  }
  if(!frame?.positions)return false;
  return (['red','blue'] as const).some(owner=>{
    const position=frame.positions?.[`${owner}_outpost`];
    return zones.includes(`${owner}_outpost`)&&position?.controller===team&&position.control==='full';
  });
};

// Ammunition economy per season: the batch and price the rulebook charges for a click.
type AmmoRule={batch:number;cost:number;cap:number};
type AmmoEconomy={season:string;ammo:Record<'17mm'|'42mm',{local:AmmoRule;remote:AmmoRule}>};
const ammoKind=(robot:Robot|null)=>robot?.role==='heavy'?'42mm':robot?.role==='infantry'||robot?.role==='sentry'?'17mm':null;
type AmmoPrices={local:AmmoRule;remote:AmmoRule};
const AMMO_FALLBACK:Record<'17mm'|'42mm',AmmoPrices>={
  '17mm':{local:{batch:10,cost:10,cap:1000},remote:{batch:100,cost:150,cap:1000}},
  '42mm':{local:{batch:1,cost:10,cap:100},remote:{batch:10,cost:150,cap:100}},
};
const ammoPrices=(economy:Record<string,AmmoEconomy>|null,season:string,kind:'17mm'|'42mm'):AmmoPrices=>economy?.[season]?.ammo?.[kind]??AMMO_FALLBACK[kind];
// Heat a round adds, straight from the rulebook (`/api/health`). `null` means the value is not
// known yet; a sentry in enhanced attack posture and a heavy's launcher-install shot add none.
type HeatRules=Record<string,Record<string,number>>;
const shotHeatFor=(robot:Robot|null,rules:HeatRules|null,season:string):number|null=>{
  if(!robot)return null;
  if((robot.posture==='attack'&&robot.posture_enhanced)||(robot.role==='heavy'&&robot.launcher==='fitted'))return 0;
  const kind=ammoKind(robot);
  if(!kind)return null;
  const value=rules?.[season]?.[kind];
  return typeof value==='number'&&Number.isFinite(value)?value:null;
};
// The trigger keeps at least one full round plus a little headroom free. Using the measured jump
// when it is higher adapts to a modified weapon; before the rules arrive, half the barrel is a
// deliberately conservative stand-in so the first burst cannot cross the limit.
export const shotBudgetFor=(robot:Robot|null,rules:HeatRules|null,season:string,measured:number):number=>{
  const rule=shotHeatFor(robot,rules,season);
  if(rule===0)return 0;
  return Math.max(measured,rule??0)||Math.max(1,(robot?.max_heat||0)/2);
};
export const heatReserveFor=(budget:number,maxHeat:number):number=>budget>0?Math.max(budget*1.15,maxHeat*.05):0;
// Seconds of match already played, and the gold each purchase costs, straight from the rulebook.
const elapsedFor=(frame:Frame)=>Math.max(0,(frame.duration||420)-(frame.remaining||0));
const reviveCostFor=(frame:Frame,robot:Robot|null)=>{
  const level=robot?.role==='sentry'?1:Math.max(1,robot?.level||1);
  return Math.ceil(elapsedFor(frame)/60)*80+level*20;
};
const remoteHealCostFor=(frame:Frame)=>50+Math.ceil(elapsedFor(frame)/60*20);
// Remote orders need six seconds clear of both firing and taking damage.
const disengageWait=(frame:Frame,robot:Robot|null)=>{
  if(!robot)return 6;
  const clock=elapsedFor(frame);
  return Math.max(0,6-Math.min(clock-(robot.last_shot_time??-1e9),clock-(robot.last_damage_time??-1e9)));
};

// 小陀螺 rate for this model: the engine's chassis yaw cap, scaled from the model's own gimbal slew
// so a slow turret does not out-turn its hull. The supercap behind C asks for the whole 12 rad/s.
function spinRateFor(frame:Frame,robot:Robot|null,boost=false){
  if(boost)return SPIN_MAX;
  const slot=String(robot?.model_slot??robot?.slot??'');
  const design=(frame.robot_models as Record<string,{turret_yaw_rate_rad_s?:number}>|undefined)?.[slot];
  const turret=design?.turret_yaw_rate_rad_s??5.5;
  return Math.min(SPIN_MAX,turret*SPIN_MARGIN*SPIN_LUNGE);
}

// The gimbal's own slew for this model. The cockpit commands the gun at this rate rather than at the
// hand's faster cap: a command that outruns the hardware never stops pulling away from the barrel,
// and the view would then have to be dragged back to the gun it is supposed to be mounted on.
function aimRateFor(frame:Frame,robot:Robot|null){
  const slot=String(robot?.model_slot??robot?.slot??'');
  const design=(frame.robot_models as Record<string,{turret_yaw_rate_rad_s?:number}>|undefined)?.[slot];
  return Math.min(STEP_RATE,Math.max(1.6,(design?.turret_yaw_rate_rad_s??5.5)*.94));
}

type LegRange={min:number;nominal:number;max:number};
// The leg travel of a wheel-legged chassis, or null for everything else: `capabilities.jump` is
// what the engine checks before it accepts `jump`/`leg_height` at all.
function legRangeFor(frame:Frame,robot:Robot|null):LegRange|null{
  if(!robot)return null;
  const slot=String(robot.model_slot??robot.slot??'');
  const design=(frame.robot_models as Record<string,{capabilities?:{jump?:boolean};leg_min_m?:number;leg_nominal_m?:number;leg_max_m?:number}>|undefined)?.[slot];
  if(!design?.capabilities?.jump)return null;
  const min=design.leg_min_m??.12,nominal=design.leg_nominal_m??.245,max=design.leg_max_m??.39;
  return {min,nominal,max};
}

// How tall a step this chassis can mount with its legs; 0 means it has no step-climb mode.
function stepClimbFor(frame:Frame,robot:Robot|null){
  const slot=String(robot?.model_slot??robot?.slot??'');
  const design=(frame.robot_models as Record<string,{step_climb_m?:number}>|undefined)?.[slot];
  return design?.step_climb_m??0;
}

// Supercapacitor capacity comes from the hardware table, so the arc shows real joules.
function supercapNominalFor(frame:Frame,robot:Robot|null){
  const slot=String(robot?.model_slot??robot?.slot??'');
  const design=(frame.robot_models as Record<string,{supercap_nominal_j?:number}>|undefined)?.[slot];
  const nominal=design?.supercap_nominal_j;
  return nominal&&nominal>0?nominal:1800;
}

const NO_LOCK='这里不能锁定鼠标：在画面内移动鼠标或按方向键即可转向';
// Pointer lock is not available in every host (embedded previews reject it outright), so aiming
// also works with a plain mouse over the viewport, the arrow keys, and a hidden cursor. The lock is
// requested on the viewport because the canvas carries `pointer-events:none` while piloting.
function requestLock(onDenied:(message:string)=>void){
  if(document.pointerLockElement)return;
  // Chrome grants the lock only from a user gesture and only for an element of the active
  // document, so the canvas is asked first, then the viewport, then the page itself.
  const targets=[
    document.querySelector('#viewport canvas') as HTMLElement|null,
    document.querySelector('#viewport') as HTMLElement|null,
    document.body,
  ].filter((element):element is HTMLElement=>!!element);
  const denied=()=>onDenied(NO_LOCK);
  for(const target of targets){
    let result:unknown;
    try{result=target.requestPointerLock?.();}catch{continue;}
    if(result&&typeof (result as Promise<void>).then==='function'){
      (result as Promise<void>).then(()=>undefined).catch(denied);
    }
    return;
  }
  denied();
}

// Centre of the view: a crosshair, the barrel heat as two arcs that rise on its sides, the hull's heading as a short
// arc outside them, and one light bar on each side while the aim assist holds a target. Everything else is read at
// the lower left, so the target itself stays clear.
const RET=132,MID=RET/2,HEAT_R=34,HEAT_SPAN=70,CHASSIS_R=45,CHASSIS_SPAN=34;
// `value` in 0..1 picks how much of the span is drawn from the arc's start.
function arcPart(cx:number,cy:number,r:number,fromDeg:number,spanDeg:number,value:number){
  const v=Math.max(0,Math.min(1,value));
  if(v<=.001)return '';
  const a=(d:number)=>d*Math.PI/180,from=a(fromDeg),to=a(fromDeg+spanDeg*v);
  return `M${(cx+r*Math.cos(from)).toFixed(2)} ${(cy+r*Math.sin(from)).toFixed(2)} A${r} ${r} 0 0 1 ${(cx+r*Math.cos(to)).toFixed(2)} ${(cy+r*Math.sin(to)).toFixed(2)}`;
}
// Bone at rest, warning through the guard zone, bad at the limit.
function heatTone(share:number,locked:boolean){
  if(locked)return 'var(--bad)';
  const t=Math.max(0,Math.min(1,share));
  const cold=[244,242,237],warm=[246,161,60],hot=[255,96,80];
  // The first leg is eased so ordinary bursts keep the arcs neutral and they only warm near the guard.
  const leg=t<.75?[cold,warm,(t/.75)**2] as const:[warm,hot,(t-.75)/.25] as const;
  const [from,to,k]=leg;
  const mix=(a:number,b:number)=>Math.round(a+(b-a)*k);
  return `rgb(${mix(from[0],to[0])},${mix(from[1],to[1])},${mix(from[2],to[2])})`;
}

function AimRing({robot,heatBlocked,viewYaw,lock}:{robot:Robot;heatBlocked:boolean;viewYaw:number;lock:TeamId|null}){
  const heat=robot.max_heat>0?Math.max(0,Math.min(1,robot.heat/robot.max_heat)):0;
  // Chassis front in view space: the turret is the eye, so the cockpit's own yaw is the forward.
  const headingDeg=((robot.heading??0)-viewYaw)*180/Math.PI;
  const tone=heatTone(heat,robot.overheated),span=HEAT_SPAN*heat;
  return <div className={`pilot-reticle ${lock?`locked ${lock}`:''}`}>
    <svg viewBox={`0 0 ${RET} ${RET}`} fill="none" aria-hidden="true">
      <path className="ret-hull" d={arcPart(MID,MID,CHASSIS_R,-90+headingDeg-CHASSIS_SPAN/2,CHASSIS_SPAN,1)}/>
      {heat>.01&&<g className={`ret-heat ${robot.overheated?'locked':heatBlocked?'guard':''}`}>
        <path className="ret-track" d={arcPart(MID,MID,HEAT_R,-HEAT_SPAN/2,HEAT_SPAN,1)}/>
        <path className="ret-track" d={arcPart(MID,MID,HEAT_R,180-HEAT_SPAN/2,HEAT_SPAN,1)}/>
        <path d={arcPart(MID,MID,HEAT_R,HEAT_SPAN/2-span,span,1)} style={{stroke:tone}}/>
        <path d={arcPart(MID,MID,HEAT_R,180-HEAT_SPAN/2,span,1)} style={{stroke:tone}}/>
      </g>}
      {/* The same strokes twice: a dark one underneath keeps the cross readable over a bright floor. */}
      {['ret-shadow','ret-cross'].map(name=><path key={name} className={name} d={`M${MID} ${MID-16}v9M${MID} ${MID+7}v9M${MID-16} ${MID}h9M${MID+7} ${MID}h9M${MID-.75} ${MID}h1.5`}/>)}
    </svg>
    <span className="sr">{`枪管热量 ${Math.round(heat*100)}%`}</span>
  </div>;
}

// The six supplies of a machine. Only a lost one is shown while driving; the cockpit panel lists all of them.
// The 42 mm module only draws power once the rules unlock it and it is bolted on; an empty magazine, an overheated
// barrel or a locked gun cuts the same bus. Everything re-arms by itself as soon as the engine clears the fault, so
// the states follow the frame instead of a local latch.
function moduleStates(robot:Robot,launcherUnlocked:boolean):[string,boolean][]{
  const launcherReady=robot.role!=='heavy'||robot.launcher==='installed'||(robot.launcher==='fitted'&&launcherUnlocked);
  const launcherLive=robot.alive&&launcherReady&&robot.ammo>0&&!robot.overheated&&!robot.heat_permanent_lock&&!robot.launcher_fault&&!robot.overspeed_locked&&!robot.overspeed_permanent_lock;
  // An over-power penalty or a flat battery cuts the drive only: the gimbal and the gun keep their own supply.
  return [
    ['供电',robot.alive],
    ['底盘',robot.alive&&robot.powered!==false],
    ['云台',robot.alive],
    ['发射机构',launcherLive],
    ['装甲',robot.alive&&!robot.red_card],
    ['超电',robot.alive],
  ];
}

const Gauge=({label,value,unit,share}:{label:string;value:number;unit:string;share:number})=>
  <span className="vitals-gauge" aria-label={`${label} ${value} ${unit}`}>{label}<b className="num">{value}</b><small>{unit}</small><i className="meter" style={{'--v':share} as CSSProperties}/></span>;

function Vitals({robot,thresholds,capNominal,launcherUnlocked,disengage,chips}:{robot:Robot;thresholds:number[];capNominal:number;launcherUnlocked:boolean;disengage:number;chips?:BuffChip[]}){
  const level=Math.max(1,robot.level||1);
  // Rules thresholds define each level's span; without them fall back to the even 550 curve.
  const floor=thresholds[level-1]??(level-1)*550,ceiling=thresholds[level]??level*550;
  const share=(value:number,max:number)=>max>0?Math.max(0,Math.min(1,value/max)):0;
  const xp=ceiling>floor?share((robot.experience??0)-floor,ceiling-floor):1;
  const hp=Math.max(0,Math.ceil(robot.hp)),maxHp=Math.max(1,Math.ceil(robot.max_hp)),hpShare=share(robot.hp,robot.max_hp);
  const heat=share(robot.heat,robot.max_heat),ground=robot.role!=='aerial',gun=ground&&robot.role!=='engineer';
  // An aerial system has no hull to shoot at: its strength is the drones it can still fly.
  const fleet=robot.drones??[],flyable=fleet.filter(d=>d.state!=='disabled').length;
  const posture=robot.role==='sentry'&&robot.posture?POSTURE_NAMES[robot.posture]:'';
  // Over-power cut: the drive is offline for the penalty window while the battery still holds charge.
  const chassisOverload=robot.alive&&robot.powered===false&&(robot.battery_remaining_wh??0)>.5;
  const unfitted=robot.role==='heavy'&&!['fitted','installed'].includes(robot.launcher??'');
  // An empty magazine and a hot barrel already say so in the gun column, so they are not repeated as a fault.
  const gunSays=!gun||robot.ammo<=0||robot.overheated||unfitted;
  const faults=ground&&robot.alive?moduleStates(robot,launcherUnlocked).filter(([name,on])=>!on&&!(name==='发射机构'&&gunSays)).map(([name])=>name==='底盘'&&chassisOverload?'底盘超限':`${name}离线`):[];
  const gunNote=robot.heat_permanent_lock?'枪管锁死':robot.overheated?'冷却中':unfitted?'未装发射机构':robot.max_heat>0?'热量':'无热限';
  return <div className={`pilot-vitals team-${robot.team} ${robot.alive?'':'is-dead'}`} aria-label="机体状态">
    <b className="vitals-slot num" aria-label={`${robot.slot} 号机器人`}>{robot.slot}</b>
    <div className="vitals-main">
      <div className="vitals-tags">
        <span>{ROLE_NAMES[robot.role]}</span>
        <span className="vitals-level num" aria-label={`等级 ${level}，经验 ${Math.round(xp*100)}%`} title={`经验 ${Math.round(xp*100)}%`}>LV {level}<i className="meter" style={{'--v':xp} as CSSProperties}/></span>
        {posture&&<span className="vitals-posture">{posture}姿态{robot.posture_enhanced?'，强化':''}</span>}
        {!!chips?.length&&<BuffChips chips={chips} size={12}/>}
        {robot.alive&&disengage>0&&<span className="vitals-disengage" title="仍在交战：脱战后才能远程补给">交战中 <b className="num">{Math.ceil(disengage)}</b> s</span>}
        {ground&&!robot.alive&&<span className="vitals-fault">已阵亡</span>}
        {faults.map(name=><span key={name} className="vitals-fault" role="status" title={name==='底盘超限'?'底盘缓冲能量耗尽，超功率保护断电 5 秒':undefined}>{name}</span>)}
      </div>
      {!ground&&(fleet.length?<div className="vitals-hp" aria-label={`可用无人机 ${flyable} 架，共 ${fleet.length} 架`}>
        <strong className="num">{flyable}</strong><small>/{fleet.length} 架可用</small>
        <i style={{'--v':share(flyable,fleet.length)} as CSSProperties}/>
      </div>:<div className="vitals-air">{robot.support_active?'空中支援中':'停机待命'}</div>)}
      {ground&&<><div className={`vitals-hp ${hpShare<.3?'low':''}`} role="meter" aria-label="生命值" aria-valuemin={0} aria-valuemax={maxHp} aria-valuenow={hp}>
        <strong className="num">{hp}</strong><small className="num">/{maxHp}</small>
        <i style={{'--v':hpShare} as CSSProperties}/>
      </div>
      {gun&&<div className={`vitals-gun ${robot.overheated||robot.heat_permanent_lock?'hot':heat>.75?'warm':''}`} aria-label={`弹药 ${robot.ammo} 发，热量 ${Math.round(robot.heat)}`}>
        <strong className={`num ${robot.ammo<=0&&!unfitted?'out':''}`}>{robot.ammo}</strong><small>发</small>
        <i style={{'--v':heat} as CSSProperties}/>
      </div>}
      <div className="vitals-energy">
        <Gauge label="缓冲" value={Math.round(robot.buffer_energy_j??0)} unit="J" share={share(robot.buffer_energy_j??0,60)}/>
        <Gauge label="电容" value={Math.round(robot.supercap_energy_j??0)} unit="J" share={share(robot.supercap_energy_j??0,capNominal)}/>
      </div>
      {gun&&<div className="vitals-heat">{gunNote}{robot.max_heat>0&&!robot.heat_permanent_lock&&!unfitted&&<b className="num">{Math.round(robot.heat)}/{Math.round(robot.max_heat)}</b>}</div>}</>}
    </div>
  </div>;
}

// Rules' 42 mm unlock: difficulty 3 completed, or the clock past the published unlock second.
const launcherUnlockedFor=(frame:Frame,robot:Robot|null)=>
  !!robot&&((frame.teams[robot.team]?.completed_difficulties??[]).includes(3)
    || (frame.time??0)+1e-8>=(frame.teams[robot.team]?.launcher_unlock_s??0));

// The two long jobs a heavy robot does with its hands — grabbing an energy unit and bolting the 42 mm
// launcher on — both take a second or two of standing still. Neither published anything on screen
// beyond a one-line hint, so a pilot could not tell a job that was running from one that had been
// refused. Both draw the same thing: a named bar with the percentage and what to keep doing.
const PICK_STAGE:{[stage:string]:string}={approaching:'机械臂正在对准，保持停稳并按住 I',gripping:'夹爪正在闭合，继续按住 I',lifting:'正在抬升，继续按住 I',stowing:'正在收入弹仓，继续按住 I',carrying:'夹爪带着单元，送往装配台'};
function WorkProgress({robot}:{robot:Robot}){
  const grab=robot.unit_pickup,installing=robot.launcher==='installing';
  if(robot.role!=='heavy'||(!grab&&!installing))return null;
  const share=grab?Math.max(0,Math.min(1,grab.progress??0)):Math.max(0,Math.min(1,robot.launcher_progress??0));
  const title=grab?'取矿':'安装 42 mm 发射机构';
  const detail=grab?(PICK_STAGE[grab.stage]??grab.stage):'留在工位内，按住 J 直到装好';
  return <div className={`pilot-work ${grab?'pick':'install'}`} role="progressbar" aria-label={title} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(share*100)}>
    <div className="pilot-work-head"><b>{title}</b><em className="num">{Math.round(share*100)}%</em></div>
    <i className="meter" style={{'--v':share} as CSSProperties}/>
    <small>{detail}</small>
  </div>;
}

// Audience first-person view: the same bottom-left strip the pilot reads, driven by the chassis the
// camera is riding. No cockpit controls hang off it, so spectating keeps the plain field.
export function SpectatorVitals({frame,robot}:{frame:Frame;robot:Robot;portrait?:string}){
  const [thresholds,setThresholds]=useState<number[]>([]);
  useEffect(()=>{let live=true;fetch('/api/health').then(r=>r.json()).then(v=>{if(live&&Array.isArray(v?.experience?.thresholds))setThresholds(v.experience.thresholds);}).catch(()=>undefined);return()=>{live=false;};},[]);
  return <Vitals robot={robot} thresholds={thresholds} capNominal={supercapNominalFor(frame,robot)} launcherUnlocked={launcherUnlockedFor(frame,robot)} disengage={disengageWait(frame,robot)} chips={robotBuffs(robot,frame)}/>;
}

// Hover card of the pre-match chassis picker: the same numbers the lineup inspection shows, so a
// pilot can size a chassis up under the pointer instead of guessing from the model alone.
const CHASSIS_NAMES:Record<string,string>={mecanum:'麦克纳姆轮',swerve:'舵轮',omni:'全向轮',wheel_legged:'双轮足',quadrotor:'多旋翼',legged:'串联腿'};
export function PickRobotCard({robot,hardware,image,hint=''}:{robot:Robot;hardware?:RobotHardware;image?:string;hint?:string}){
  const caps=hardware?.capabilities as Record<string,unknown>|undefined,air=robot.role==='aerial';
  const stats=hardware?.initial_stats;
  const chips=[hardware?(CHASSIS_NAMES[hardware.chassis_type]||hardware.chassis_type):null,caps?.jump?'跳跃':null,caps?.transformation?'变形':null,caps?.tunnel?'过隧道':null,caps?.self_righting?'自扶正':null,caps?.deployment?'部署':null].filter(Boolean) as string[];
  const rows:[string,string,string][]=[
    ['生命值',air?'空中支援':String(Math.round(robot.max_hp)),''],
    ['底盘功率',String(Math.round(robot.power_limit||stats?.power_w||0)),'W'],
    ['热量上限',robot.max_heat?String(Math.round(robot.max_heat)):'无',''],
    stats?.damage?['单发伤害',String(stats.damage),stats.damage>=100?'42 mm':'17 mm']:['弹丸',ammoKind(robot)?.replace('mm','')??'—',ammoKind(robot)?'mm':''],
    ['速度',(hardware?.speed_reference_mps||0).toFixed(1),'m/s'],
    ['质量',(robot.mass_kg||hardware?.mass_kg||0).toFixed(1),'kg'],
  ];
  return <div className={`pilot-pick-card ${robot.team}`}>
    <div className="ppc-head">
      <b className="num">{robot.slot}</b>
      <div><h3>{hardware?.name||robot.design_name||ROLE_NAMES[robot.role]}</h3><small>{robot.team==='red'?'红方':'蓝方'}{ROLE_NAMES[robot.role]}，{robot.model_slot??robot.slot} 型</small></div>
      {image&&<img className="ppc-art" src={image} alt=""/>}
    </div>
    {(hardware?.focus||robot.design_focus)&&<p className="ppc-focus">{hardware?.focus||robot.design_focus}</p>}
    <dl className="ppc-stats">{rows.map(([label,value,unit])=><div key={label}><dt>{label}</dt><dd><b className="num">{value}</b>{unit&&<small>{unit}</small>}</dd></div>)}</dl>
    {chips.length>0&&<p className="ppc-chips">{chips.join('、')}</p>}
    {hint&&<div className="ppc-hint">{hint}</div>}
  </div>;
}

// The pointer is tracked once for the cockpit: a card that mounts because a chassis just came under
// the pointer has to land there immediately instead of at the corner or the middle of the screen.
const pointerNow={x:0,y:0,seen:false};
if(typeof window!=='undefined')window.addEventListener('pointermove',(event)=>{pointerNow.x=event.clientX;pointerNow.y=event.clientY;pointerNow.seen=true;},{passive:true});

// The pointer stays free while the pilot looks for a robot on the field: the card names the chassis underneath, so
// the numbers are read before committing to it.
export function LinkHoverCard({robot,hardware,image}:{robot:Robot;hardware?:RobotHardware;image?:string}){
  const host=useRef<HTMLDivElement|null>(null);
  useEffect(()=>{
    // The card is docked to the bottom-left of the field rather than following the pointer: while a
    // chassis is under the pointer the camera dives onto it, so a card pinned to the pointer would sit
    // exactly on the machine it is describing.
    const place=()=>{
      const el=host.current;if(!el)return;
      const w=el.offsetWidth||330,h=el.offsetHeight||250;
      const field=document.getElementById('viewport')?.getBoundingClientRect();
      const left=(field?field.left:0)+12,top=(field?field.bottom:window.innerHeight)-h-12;
      el.style.transform=`translate3d(${Math.round(left)}px,${Math.round(top)}px,0)`;
    };
    place();
    window.addEventListener('resize',place,{passive:true});
    return()=>window.removeEventListener('resize',place);
  },[]);
  return <div ref={host} className="pilot-link-hover" aria-live="polite">
    <PickRobotCard robot={robot} hardware={hardware} image={image} hint="点击驾驶这台机器人"/>
  </div>;
}

// The commitment screen: one chassis, its numbers, and the two ways out. Enter accepts so a pilot
// can confirm with the keyboard after scanning with the pointer.
export function LinkConfirm({robot,hardware,image,onConfirm,onCancel}:{robot:Robot;hardware?:RobotHardware;image?:string;onConfirm:()=>void;onCancel:()=>void}){
  const accept=useRef<HTMLButtonElement|null>(null),host=useRef<HTMLDivElement|null>(null);
  useEffect(()=>{
    accept.current?.focus();
    const key=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){event.preventDefault();onCancel();}
      else if(event.key==='Enter'){event.preventDefault();onConfirm();}
    };
    window.addEventListener('keydown',key);
    return()=>window.removeEventListener('keydown',key);
  },[onConfirm,onCancel]);
  return <div className="link-confirm" ref={host} role="dialog" aria-modal="true" aria-label="确认驾驶">
    <div className={`link-confirm-panel sheet ${robot.team}`}>
      <div className="sheet-head"><div><h2>驾驶{robot.team==='red'?'红方':'蓝方'} {robot.slot} 号？</h2><p>确认后进入第一视角，由你操控。其余机器人继续执行策略。</p></div></div>
      <div className="sheet-body"><PickRobotCard robot={robot} hardware={hardware} image={image}/></div>
      <div className="sheet-foot link-confirm-actions">
        <button className="link-back" onClick={onCancel}>取消</button>
        <button className="link-go solid" ref={accept} onClick={onConfirm}>开始驾驶</button>
      </div>
    </div>
  </div>;
}

// The side brief of the pre-match half picker: a floating label anchored over the half it describes.
// It is deliberately frameless — the arena is the background — and the scene keeps it squared to the
// picker's overview, so nothing has to be squeezed into a row along the top of the frame.
export type HalfBriefData={team:string;strategy:string;mode:string;standing?:{rating:number;games:number;wins:number;losses:number;draws:number}};
export function HalfBrief({side,team,strategy,mode,standing,robots}:HalfBriefData&{side:TeamId;robots:number}){
  const rate=standing&&standing.games>0?Math.round(standing.wins/standing.games*100):null;
  return <div className={`half-brief ${side}`} data-half={side}>
    <span className="hb-side">{team}，{mode}，{robots} 台可驾驶</span>
    <b>{strategy}</b>
    {standing&&rate!==null
      ?<div className="hb-rows"><span>胜率<em className="num">{rate}%</em></span><span>Elo<em className="num">{Math.round(standing.rating)}</em></span><span><em className="num">{standing.wins}</em>胜<em className="num">{standing.losses}</em>负<em className="num">{standing.draws}</em>平</span></div>
      :<div className="hb-rows"><span>首次登场</span></div>}
  </div>;
}

const Head=({title,note,close,onClose}:{title:string;note?:string;close:string;onClose:()=>void})=>
  <div className="sheet-head"><div><h2>{title}</h2>{note&&<p>{note}</p>}</div><button className="icon-button" onClick={onClose} aria-label={close} title="关闭"><X size={18}/></button></div>;

export function PlayerCockpit({frame,active,onEngage,onRelease,view,open,onOpen,paused,onError,camera,onCamera,onPause,fullscreen=false,onFullscreen,link=false,onLink,linkPending=null,onLinkPick,linkImage,portrait,sendInput,liveFeed}:{
  frame:Frame;
  /** Room input is already bound to a seat by the server. Never send a client-selected team/slot. */
  sendInput?:(action:object|null,assist?:string)=>void;
  /** The scene can receive snapshots more frequently than React paints its HUD. */
  liveFeed?:{current:RenderFeed};
  active:string|null;
  onEngage:(id:string)=>void;
  onRelease:()=>void;
  view:MutableRefObject<PilotView|null>;
  open:boolean;
  onOpen:(open:boolean)=>void;
  paused:boolean;
  onError:(message:string)=>void;
  camera?:CameraMode;
  onCamera?:(mode:CameraMode)=>void;
  onPause?:()=>void;
  /** The viewport is fullscreen: the panel offers the way back out as well as in. */
  fullscreen?:boolean;
  onFullscreen?:()=>void;
  /** The pilot is picking a robot: the panel is docked to the right and the field becomes the picker. */
  link?:boolean;
  onLink?:(on:boolean)=>void;
  /** Chassis waiting for the pilot's confirmation, or null while the field is still being scanned. */
  linkPending?:string|null;
  onLinkPick?:(id:string|null)=>void;
  /** Studio render of the pending chassis, shown on the confirmation plate. */
  linkImage?:string;
  /** Studio render of the piloted chassis, the same art the broadcast top bar uses. */
  portrait?:string;
}){
  const online=!!sendInput;
  const inputSender=useRef(sendInput),feedRef=useRef(liveFeed),errorRef=useRef(onError);
  inputSender.current=sendInput;
  feedRef.current=liveFeed;
  errorRef.current=onError;
  const [team,setTeam]=useState<TeamId>('red'),[locked,setLocked]=useState(false);
  const [notice,setNotice]=useState(''),[lockInfo,setLockInfo]=useState<{id:string;distance:number;side?:TeamId}|null>(null);
  // Y opens the sentry's stance switcher; the chosen stance rides the normal action channel.
  const [posturePanel,setPosturePanel]=useState(false);
  // Read by the pointer handlers, which live in an effect that must not re-subscribe on every stance.
  const posturePanelRef=useRef(false);
  posturePanelRef.current=posturePanel;
  const postureWanted=useRef<Posture|null>(null);
  const [thresholds,setThresholds]=useState<number[]>([]);
  // Ammunition economy from the server, so the order the cockpit places always matches the
  // price, batch and purchase cap the rulebook will apply.
  const [economy,setEconomy]=useState<Record<string,AmmoEconomy>|null>(null);
  const economyRef=useRef<Record<string,AmmoEconomy>|null>(null);
  economyRef.current=economy;
  // Per-round heat from the server, so the trigger guard uses the rulebook value instead of
  // guessing from the first burst.
  const [heatRules,setHeatRules]=useState<HeatRules|null>(null);
  const heatRulesRef=useRef<HeatRules|null>(null);
  heatRulesRef.current=heatRules;
  // Every notice fades on its own so the view never keeps a stale message.
  useEffect(()=>{if(!notice)return;window.clearTimeout(noticeTimer.current);noticeTimer.current=window.setTimeout(()=>setNotice(''),3500);return()=>window.clearTimeout(noticeTimer.current);},[notice]);
  const keys=useRef(new Set<string>()),inFlight=useRef(false),lastSend=useRef(0),dirty=useRef(false);
  // Ordered so a release can never be overtaken by an older command still in flight.
  const pending=useRef<Promise<unknown>|null>(null),releasing=useRef(false),sent=useRef<number|null>(null);
  // The raw aim target the hand has built up; `view` (shared with the camera) carries only the
  // gimbal angle that was actually commanded, so the crosshair rides the gun instead of leading it.
  const input=useRef<PilotView|null>(null),nudge=useRef<((now:number)=>void)|null>(null),held=useRef(0);
  // Wheel-legged jump phases: idle → crouch (0.2 s) → air → land (0.5 s cushion).
  const jump=useRef<{stage:'idle'|'crouch'|'air'|'land';at:number;seen:boolean}>({stage:'idle',at:0,seen:false});
  // One-shot ammo order: true = remote delivery, false = local purchase in the supply zone.
  // `buyPending` is the order stamp, cleared by the engine's own purchase event or by a timeout.
  const buy=useRef<{remote:boolean;amount:number}|null>(null),buyPending=useRef(0),noticeTimer=useRef(0),openRef=useRef(false);
  const lastCoreStage=useRef('');
  // The plate the aim assist currently holds, so an established lock is not traded away every tick.
  const lockId=useRef<string|null>(null);
  // One-shot immediate respawn / remote heal requests, consumed by the next manual command.
  const revive=useRef(false),heal=useRef(false);
  // Local (O) and remote (H) purchase dialogs. While one is open the pointer is released and the
  // pilot's keys are ignored, so the quantity can be picked with the mouse.
  const [store,setStore]=useState<{mode:'local'|'remote';tab:'ammo'|'heal';amount:number}|null>(null);
  const storeRef=useRef(store);
  storeRef.current=store;
  // Heavy-robot choreography: I picks up a core at the resource station, opens the assembly order at
  // the plinth and holds the launcher installation at the workbench; O is the ammunition purchase and
  // H the remote delivery, for every robot.
  const [assembly,setAssembly]=useState(false);
  const assemblyRef=useRef(false);
  assemblyRef.current=assembly;
  // A level order is retried until the engine answers. The rulebook only reads orders on the ticks it
  // runs (`tick % 2 == 0`), so a single fire-and-forget action had roughly a 50 % chance of landing on
  // a tick the engine ignores — which is why clicking a level used to do nothing at all. `until` is
  // the retry window; an `assembly_start` clears it, an `assembly_refused` reports why and clears it.
  const assemblyOrder=useRef<{level:number;until:number}|null>(null);
  // Rule 89's two one-shot commands, sent on the next tick: pull the unit out, or acknowledge a
  // failure so the core can salvage it.
  const coreAction=useRef<'assembly_extract'|'assembly_cancel'|null>(null);
  const heavyHold=useRef({pick:false,install:false});
  const pickNotice=useRef('');
  // R flips the mechanical sight up on a heavy that has its 42 mm on: a 2.5× lens in the aperture,
  // and the crosshair becomes the impact point the server drops the shell onto.
  const [lob,setLob]=useState(false);
  const lobRef=useRef(false);
  // A tap on the trigger in lob mode keeps asking for that round until it has left the barrel: the
  // launcher first has to climb to the solved elevation.
  const lobShot=useRef<{ammo:number;at:number}|null>(null);
  const lobActive=(robot:Robot|null)=>!!robot&&robot.role==='heavy'&&['fitted','installed'].includes(robot.launcher??'');
  function setLobMode(next:boolean){
    lobRef.current=next;setLob(next);
    lobScope.active=next;
    if(!next)lobScope.sight=0;
    // Seed the shared sight line so the first frame of the sight is already where the pilot looks.
    if(next){lobScope.yaw=sent.current??0;lobScope.pitch=view.current?.pitch??0;}
    setNotice('');
  }  const modal=open||store!==null||assembly||posturePanel;
  openRef.current=modal;
  // The match only accepts input once the prep phase ends; before that the pointer stays free so
  // the setup panel can be used, and a destroyed chassis hands the pointer back until it revives.
  const running=frame.status==='running';
  const runningRef=useRef(false);
  runningRef.current=running;
  // True once the pilot asked for the mouse in this engagement, so a respawn can take it back.
  const armed=useRef(false),wasDead=useRef(false),quietLock=useRef(false);
  // The pointer the field currently holds, so the panel can take it back before it is clickable.
  const captured=useRef<number|null>(null),lockRefused=useRef(false);
  // The aerial system flies itself, so only chassis robots can be piloted.
  const roster=useMemo(()=>online?[]:frame.robots.filter(r=>r.team===team&&r.role!=='aerial'),[online,frame.robots,team]);
  // A pilot keeps the robot they engaged even if the lineup changes under them.
  const piloted=active?frame.robots.find(r=>r.id===active&&r.role!=='aerial')??null:null;
  const target=piloted??roster[0]??null;
  // The chassis the field scan (or the docked roster) put forward for confirmation.
  const linkRobot=!online&&linkPending?frame.robots.find(r=>r.id===linkPending)??null:null;
  const robotRef=useRef<Robot|null>(piloted);
  robotRef.current=piloted;
  // A destroyed chassis keeps the camera and the keys until the rules bring it back, exactly like
  // the referee HUD: the view is frozen, greyed, and shows the respawn countdown.
  const dead=!!piloted&&!piloted.alive;
  const deadRef=useRef(dead);
  deadRef.current=dead;
  // A destroyed chassis closes the stance board so the respawn countdown is not covered.
  useEffect(()=>{if(dead)setPosturePanel(false);},[dead]);
  const respawnLeft=Math.max(0,Math.round((piloted?.respawn_required||0)-(piloted?.respawn_progress||0)));
  const respawnShare=piloted?.respawn_required?Math.min(1,Math.max(0,(piloted.respawn_progress||0)/piloted.respawn_required)):0;
  // The free-revive card is a chosen path, so it is remembered until this death ends.
  const [freePicked,setFreePicked]=useState(false);
  useEffect(()=>{if(!dead)setFreePicked(false);},[dead]);
  const respawnNow=useRef(0);
  respawnNow.current=respawnLeft;
  // Heat control, measured from the robot itself as a fallback for the rulebook value. The heat a
  // single shot adds is the jump seen between two frames; the id guard stops a takeover switch
  // from reading the previous chassis' heat as a shot.
  const shotHeat=useRef(0),lastShot=useRef({id:'',heat:0,ammo:0});
  if(piloted){
    const seen=lastShot.current;
    if(seen.id===piloted.id){
      const spent=seen.ammo-piloted.ammo,rise=piloted.heat-seen.heat;
      // Two shells can land inside one 50 ms window, so the rise is split over the shells spent.
      if(spent>0&&rise>0)shotHeat.current=Math.max(shotHeat.current,rise/spent);
    }else shotHeat.current=0;
    lastShot.current={id:piloted.id,heat:piloted.heat,ammo:piloted.ammo};
  }
  // A shell that would push the barrel past its limit is not fired: the engine locks the gun when
  // heat crosses the limit instead of refusing the shot, so this guard is what keeps the barrel
  // usable. The rulebook value is authoritative, the measured jump covers a modified weapon and
  // half the barrel is the conservative stand-in until `/api/health` answers.
  const heatSeason=String(frame.season??'2027');
  const shotBudget=shotBudgetFor(piloted,heatRules,heatSeason,shotHeat.current);
  const heatReserve=heatReserveFor(shotBudget,piloted?.max_heat||0);
  const heatBlocked=!!piloted&&!!piloted.alive&&!piloted.overheated&&(piloted.max_heat||0)>0&&piloted.heat+heatReserve>piloted.max_heat;
  const heatLocked=!!piloted&&(piloted.overheated||!!piloted.heat_permanent_lock);
  const fireBlocked=heatBlocked||heatLocked;
  const supercapNominal=supercapNominalFor(frame,piloted);
  // A hit flickers a red vignette, the reference client's damage feedback.
  const [hitTick,setHitTick]=useState(0);
  // Step-climb feedback: the key state drives the mode badge immediately, and the engine's own
  // step_climb event holds the "climbing" state so a brief input gap cannot make it blink.
  const [climbHeld,setClimbHeld]=useState(false),[climbPulse,setClimbPulse]=useState(0);
  const lastHp=useRef(piloted?.hp??0);
  useEffect(()=>{
    const hp=piloted?.hp??0;
    if(piloted&&hp<lastHp.current-1)setHitTick(t=>t+1);
    lastHp.current=hp;
  },[piloted?.hp,piloted]);
  // The rulebook ends an attempt on its own (card lost, heavy destroyed, unit pulled, window spent),
  // so a failure has to announce itself even with the assembly panel closed. Only transitions speak:
  // the panel keeps the reason and the core's salvage countdown on screen afterwards.
  useEffect(()=>{
    const core=frame.assemblies?.[piloted?.team??'red'] as {stage?:string;fail_reason?:string;core_units?:number;recover_in_s?:number}|undefined;
    const stage=core?.stage??'';
    if(stage!==lastCoreStage.current){
      lastCoreStage.current=stage;
      if(stage==='failed'){
        const held=Number(core?.core_units??0);
        const salvage=Number(core?.recover_in_s??0);
        setNotice(`${piloted?.role==='heavy'?'装配失败':'科技核心装配失败'}：${assemblyFailText(core?.fail_reason)}${held>0?`，${salvage.toFixed(0)} 秒后核心回收能量单元`:''}`);
      }
    }
  },[frame.assemblies,piloted?.team,piloted?.role]);
  // The spin rate depends on the hardware table, which is static for a match.
  const frameRef=useRef(frame);
  frameRef.current=frame;
  // A respawn teleports the chassis, so the aim target is resynced to the new turret pose instead
  // of sweeping the view back to where the robot died.
  useEffect(()=>{
    const r=robotRef.current;
    if(!r||!r.alive)return;
    const aim={yaw:r.aim??r.heading??0,pitch:Math.min(PITCH_MAX,Math.max(PITCH_MIN,r.pitch??0))};
    input.current={...aim};
    view.current={...aim};
    sent.current=wrap(aim.yaw);
    held.current=0;
    jump.current={stage:'idle',at:0,seen:false};
  },[piloted?.alive]);
  useEffect(()=>{if(paused)keys.current.clear();},[paused]);
  // Level thresholds and ammunition prices are rules data; the HUD reads them once instead of
  // hardcoding the curve.
  useEffect(()=>{let live=true;fetch('/api/health').then(r=>r.json()).then(v=>{if(!live)return;if(Array.isArray(v?.experience?.thresholds))setThresholds(v.experience.thresholds);if(v?.economy)setEconomy(v.economy);if(v?.heat&&typeof v.heat==='object')setHeatRules(v.heat as HeatRules);}).catch(()=>undefined);return()=>{live=false;};},[]);
  // Purchase feedback comes from the engine's own ammo_purchase event, so the cash and count are the rules'.
  useEffect(()=>{
    const purchase=frame.events.find(event=>event.type==='ammo_purchase'&&event.robot===piloted?.id) as (MatchEvent&{amount?:number;cost?:number;remote?:boolean})|undefined;
    if(purchase){
      buyPending.current=0;
      setNotice(`+${purchase.amount??0} 发，花费 ${purchase.cost??0} 金币${purchase.remote?'（远程，6 秒送达）':'（补给区）'}`);
    }
  },[frame.events,piloted]);
  // A refused order says why, instead of looking like a lost click.
  useEffect(()=>{
    const refusal=frame.events.find(event=>event.type==='ammo_refused'&&event.robot===piloted?.id) as (MatchEvent&{reason?:string})|undefined;
    if(refusal){
      buyPending.current=0;
      setNotice(`购买未生效：${refusal.reason??'当前条件不满足'}`);
    }
  },[frame.events,piloted]);
  // A grab the arm cannot finish is cancelled by the engine; say how to line up instead of
  // leaving the pilot holding a key that does nothing.
  useEffect(()=>{
    if(frame.events.some(event=>event.type==='unit_pickup_cancelled'&&event.robot===piloted?.id&&event.reason==='unreachable'))
      setNotice('机械臂够不到能量单元：开到取矿位、让车头正对取矿口');
  },[frame.events,piloted]);
  // The engine's step event is the ground truth for the badge, including the carry after the key
  // is released.
  useEffect(()=>{
    if(frame.events.some(event=>event.type==='step_climb'&&event.robot===piloted?.id))setClimbPulse(performance.now());
  },[frame.events,piloted]);
  // The engine's answer to a level order: `assembly_start` means the arm took the job, and
  // `assembly_refused` says why it did not. Without this the order simply vanished whenever the
  // engine declined it, which read as a dead button.
  useEffect(()=>{
    const team=piloted?.team;if(!team)return;
    const started=frame.events.find(event=>event.type==='assembly_start'&&event.team===team) as
      (MatchEvent&{difficulty?:number})|undefined;
    if(started){
      assemblyOrder.current=null;
      setNotice(`${started.difficulty??''} 级装配已开始：机械臂自动执行，第一人称跟随机械臂视角`);
      return;
    }
    const refused=frame.events.find(event=>event.type==='assembly_refused'&&event.team===team) as
      (MatchEvent&{difficulty?:number;reason?:string})|undefined;
    if(refused){
      assemblyOrder.current=null;
      setNotice(`装配未执行：${assemblyRefusedText(refused.reason)}`);
    }
  },[frame.events,piloted]);

  const post=async(body:{team:TeamId;slot:number;action:object|null;assist?:string})=>{
    if(online)return inputSender.current?.(body.action,body.assist);
    const response=await fetch('/api/player',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    const value=await response.json().catch(()=>({}));
    if(!response.ok){
      // A stale backend rejects the pilot body outright; say so instead of looking like the AI took over.
      if(response.status===422)throw new Error('服务端版本过旧，无法接管：请重启 python scripts/project.py run');
      // The match may still be booting on its own thread; that refusal is temporary.
      const failure=Object.assign(new Error(typeof value.detail==='string'?value.detail:'无法交接第一视角操控'),{status:response.status});
      throw failure;
    }
    return value;
  };

  const activeId=piloted?.id??null;
  // The basic keys are spelled out until they were on screen for a while once, or the pilot opened the full list.
  const [keysRead,setKeysRead]=useState(()=>{try{return localStorage.getItem('rmuc-pilot-keys')==='1';}catch{return false;}});
  useEffect(()=>{
    if(keysRead||!activeId||!running)return;
    const read=()=>{setKeysRead(true);try{localStorage.setItem('rmuc-pilot-keys','1');}catch{/* private mode */}};
    if(open){read();return;}
    const timer=window.setTimeout(read,20000);
    return()=>window.clearTimeout(timer);
  },[keysRead,activeId,running,open]);
  // Taking a chassis marks this engagement as one that wants the mouse, even when the takeover came
  // from the pre-match picker instead of the cockpit's own engage button.
  useEffect(()=>{if(activeId)armed.current=true;},[activeId]);
  useEffect(()=>{
    if(!activeId)return;
    releasing.current=false;
    dirty.current=false;
    sent.current=null;
    // Match the renderer's exact snapshot even when the HUD is throttled. If the seat disappears,
    // stop submitting inputs until it is present again, never switch to a different robot.
    const syncFrame=()=>{
      const latest=feedRef.current?.current.frame;
      if(!latest||frameRef.current===latest)return;
      frameRef.current=latest;
      robotRef.current=latest.robots.find(r=>r.id===activeId&&r.role!=='aerial')??null;
      deadRef.current=!robotRef.current?.alive;
      runningRef.current=latest.status==='running';
    };
    syncFrame();
    const startAim=()=>{const robot=robotRef.current;return {yaw:robot?.aim??robot?.heading??0,pitch:Math.min(PITCH_MAX,Math.max(PITCH_MIN,robot?.pitch??0))};};
    if(!input.current)input.current=startAim();
    if(!view.current)view.current={...input.current};
    const canvas=document.querySelector('#viewport canvas') as HTMLCanvasElement|null;
    // The canvas itself ignores pointer events while piloting, so the lock request listens on the
    // viewport instead of the canvas.
    const surface=document.querySelector('#viewport') as HTMLElement|null;
    // A mouse down/up pair can fit entirely between two 50 ms sends. Remember
    // the press until sampled, independently of the held trigger for bursts.
    let triggerPressed=false;
    const pressTrigger=(space=false)=>{
      triggerPressed=true;
      const r=robotRef.current;
      if(!r)return;
      if(space)setNotice('当前机型不支持跳跃，空格用于射击');
      else if(r.role==='heavy'&&!lobActive(r))setNotice('需先到工位按住 J 安装 42 mm 发射机构');
      else if(r.role==='heavy'&&!launcherUnlockedFor(frameRef.current,r))setNotice('42 mm 发射机构尚未解锁');
      else if(!r.ammo&&ammoKind(r)){
        if(r.pending_ammo?.length)setNotice('弹药正在配送，请等待送达');
        else setNotice(inSupply(r,frameRef.current)?'弹药不足，按 O 购买弹药':'弹药不足，按 H 远程补给或返回己方补给区');
      }
    };
    const send=async()=>{
      syncFrame();
      const robot=robotRef.current,current=input.current;
      const now=performance.now();
      // A request already in flight is not a send attempt: leaving `lastSend` where it is keeps the
      // held-key rotation for that window instead of dropping it, and lets the trailing edge fire as
      // soon as the response lands. A missing robot or input still stamps the clock so the first real
      // command does not integrate a long gap.
      if(!robot||robot.id!==activeId||!current){lastSend.current=now;return;}
      if(inFlight.current||releasing.current)return;
      // A destroyed chassis stays on the pilot's lease but takes no input: the camera keeps its
      // pose and the only thing that moves is the respawn countdown.
      if(deadRef.current){
        triggerPressed=false;
        const heldAim=view.current??current;
        // A destroyed chassis cannot jump, so the phase machine is parked until it respawns.
        jump.current={stage:'idle',at:0,seen:false};
        inFlight.current=true;
        const leaseAction:{move:[number,number];aim:number;pitch:number;fire:boolean;brake:boolean;revive?:boolean}={move:[0,0],aim:wrap(heldAim.yaw),pitch:heldAim.pitch,fire:false,brake:true};
        // Immediate respawn: one paid order, then the engine revives at the next rules tick.
        if(revive.current){revive.current=false;leaseAction.revive=true;}
        const lease=post({team:robot.team,slot:robot.slot,action:leaseAction});
        pending.current=lease;
        try{await lease;}catch{/* the respawn lease is best-effort */}
        finally{inFlight.current=false;}
        return;
      }
      const elapsed=lastSend.current?Math.min(.2,(now-lastSend.current)/1000):SEND_MS/1000;
      lastSend.current=now;
      // This request carries every input change made up to here; anything newer is pushed as soon as
      // the request lands (see the trailing edge below) instead of waiting for the next 50 ms tick.
      dirty.current=false;
      // The aim itself is integrated by the cockpit's own animation frame (`steerAim` below), which
      // runs on every rendered frame instead of on this tick: the view must not wait for a send.
      const pitch=Math.min(PITCH_MAX,Math.max(PITCH_MIN,view.current?.pitch??current.pitch));
      // The frame loop owns the commanded angle; a send that beats it starts from the raw input so
      // the first command of an engagement is never a stale one.
      const aimNow=sent.current??wrap(current.yaw);
      // Lock against the gun/camera pose the pilot is actually looking through, not the raw mouse
      // target: while the turret slews the input can point at a plate that is still off screen.
      const lockView={yaw:robot.aim??robot.heading??current.yaw,pitch:Math.min(PITCH_MAX,Math.max(PITCH_MIN,robot.pitch??current.pitch))};
      const assisted=keys.current.has('MouseRight')
        ?lockTarget(robot,frameRef.current.robots,frameRef.current.arena,lockView,frameRef.current,lockId.current)
        :null;
      const next=assisted?{id:assisted.id,distance:assisted.distance,side:assisted.side}:null;
      lockId.current=next?.id??null;
      setLockInfo(prev=>prev?.id===next?.id&&prev?.distance===next?.distance?prev:next);
      // While assisted the engine owns the angles; the input eases onto the gun instead of
      // snapping, so releasing the button never jumps the camera.
      if(assisted){
        const blend=Math.min(1,LOCK_FOLLOW*elapsed);
        current.yaw=wrap(current.yaw+shortest(current.yaw,robot.aim)*blend);
        current.pitch+=(Math.min(PITCH_MAX,Math.max(PITCH_MIN,robot.pitch??0))-current.pitch)*blend;
        sent.current=wrap(current.yaw);
      }
      const aim=sent.current??aimNow;
      // 小陀螺: Shift spins the chassis; A/D pick the direction, W/S keep driving. The gimbal keeps
      // the commanded world aim, so the crosshair stays on the target while the hull turns. The
      // supercap behind C lets the hull outrun the gimbal a little, which speeds the spin up.
      const spinning=keys.current.has('ShiftLeft')||keys.current.has('ShiftRight');
      // C dumps the supercapacitor into the chassis: a 200 W budget lets the drive and the yaw
      // motors pull the 1800 J buffer instead of the battery.
      const boost=keys.current.has('KeyC')&&(robot.supercap_energy_j??0)>0;
      const spin=spinning?spinRateFor(frameRef.current,robot,boost)*(keys.current.has('KeyA')?1:keys.current.has('KeyD')?-1:1):0;
      // Wheel-legged jump: crouch, let the engine's legs push, then absorb the landing. The phases
      // run on the 20 Hz send tick, which is also the engine's own step.
      const legs=legRangeFor(frameRef.current,robot);
      let legHeight:number|null=null,leap:number|null=null;
      if(legs){
        const phase=jump.current;
        if(phase.stage==='crouch'){
          if(now-phase.at<JUMP_CROUCH_MS)legHeight=legs.min;
          else{jump.current={stage:'air',at:now,seen:false};leap=JUMP_STRENGTH;}
        }else if(phase.stage==='air'){
          // Keep the body at a stable leg extension while airborne so the jump lands level instead of
          // wobbling the hull as the legs cycle through the airtime. The new 50% strength keeps the
          // leap from overpowering the arena while still clearing steps.
          legHeight=legs.nominal;
          if(!robot.grounded)jump.current.seen=true;
          else if(jump.current.seen)jump.current={stage:'land',at:now,seen:false};
          else if(now-phase.at>(online?800:JUMP_TIMEOUT_MS)){
            jump.current={stage:'idle',at:now,seen:false};
            if(online)setNotice('未能起跳，请等双轮着地、底盘恢复供电后再按空格');
          }
        }else if(phase.stage==='land'){
          if(now-phase.at<JUMP_LAND_MS)legHeight=legs.min+.03;
          else jump.current={stage:'idle',at:now,seen:false};
        }
      }
      // Trigger discipline: fire only while the next shell still fits. The reserve is one full
      // round plus 15 % headroom, so a shot arriving between two frames cannot tip the barrel over
      // its limit; the server repeats the check against live engine state. A wheel-legged chassis
      // spends Space on its legs instead, so the trigger stays on the mouse.
      // A lobbed shot is also queued: the launcher climbs to the solved elevation over half a
      // second and the server holds the round until it is there, so a tap has to keep asking for
      // that round until it has actually left the barrel.
      const queued=lobShot.current;
      const queuedDone=queued?(robot.ammo<queued.ammo||performance.now()-queued.at>2500):false;
      if(queuedDone)lobShot.current=null;
      const wantsFire=(queued!==null&&!queuedDone)||(triggerPressed&&!openRef.current)||keys.current.has('MouseLeft')||(!legs&&keys.current.has('Space'));
      triggerPressed=false;
      const perShot=shotBudgetFor(robot,heatRulesRef.current,String(frameRef.current.season??'2027'),shotHeat.current);
      const reserve=heatReserveFor(perShot,robot.max_heat||0);
      const heatFits=robot.overheated||robot.heat_permanent_lock
        ? false
        : (robot.max_heat||0)<=0||robot.heat+reserve<=robot.max_heat;
      // F: step-climbing mode, held so the legs take each stair of a flight in turn.
      const steer=stepClimbFor(frameRef.current,robot)>0&&keys.current.has('KeyF');
      const action=command(aim,pitch,keys.current,spin,{fire:wantsFire&&heatFits,boost,limit:robot.power_limit||100,
        legHeight,jump:leap,climb:steer});
      // A 2027 heavy works with its arm: the pilot picks the ore level and the tool follows the
      // engine's own step sequence, so a human never has to micro-manage five arm axes. Every flag
      // is only read by the branch the attempt is actually on.
      if(robot.role==='heavy'){
        const core=frameRef.current.assemblies?.[robot.team];
        if(core&&['moving','inserting','buffered'].includes(core.stage)){
          action.assembly_insert=true;action.assembly_lift=true;action.assembly_flip=true;
          const first=core.cores?.[0];
          if(first&&Number.isFinite(first.target_rotation))action.assembly_rotate=first.target_rotation;
          if(!core.blocked_reason)action.assembly_confirm=true;
        }
        const order=assemblyOrder.current;
        if(order){
          if(performance.now()>order.until)assemblyOrder.current=null;
          else action.assembly=order.level;
        }
        // One-shot rule actions: pull the unit back out of the socket, or acknowledge a failure so
        // the core salvages its unit.
        if(coreAction.current){action[coreAction.current]=true;coreAction.current=null;}
        if(heavyHold.current.install&&(robot.launcher==='locked'||robot.launcher==='unlocked'||robot.launcher==='installing'))action.install_launcher=true;
        // Taking an ore is a real stop-and-grab: the chassis has to stand on the dispenser's own
        // side, one arm-length out and facing it, and be still. Starting the grab from anywhere in
        // the (much wider) resource zone only parks the wrist against its travel limit.
        const spot=resourceSpot(robot,frameRef.current);
        const park=spot?[spot.x-spot.dir[0]*spot.reach,spot.y-spot.dir[1]*spot.reach] as const:null;
        const place=park?Math.hypot(robot.x-park[0],robot.y-park[1]):Infinity;
        const gap=spot?Math.hypot(robot.x-spot.x,robot.y-spot.y):Infinity;
        const facing=spot?Math.abs(shortest(Math.atan2(spot.dir[1],spot.dir[0]),robot.heading??0)):0;
        const inZone=(robot.last_raw_zones??[]).includes(`${robot.team}_resource`);
        const inPlace=!!spot&&inZone&&gap<=spot.reach+PICK_REACH_SLACK&&facing<=PICK_FACING;
        const parked=Math.hypot(robot.vx||0,robot.vy||0)<.6;
        // Hold-to-grab: once the key is held and the machine is in place, the request has to be sent
        // on *every* tick until the grab ends. The rulebook treats a missing `pick_unit` as "let go"
        // and cancels the sequence, so re-qualifying the request per tick made the grab restart from
        // 0 % whenever the chassis crept a few centimetres — a prompt that never became an animation.
        // The engine still decides: it refuses outside the zone and ends an unreachable grab itself.
        const grabbing=robot.unit_pickup?.stage==='carrying'||!!robot.unit_pickup;
        if(heavyHold.current.pick&&!robot.weak&&(grabbing||inPlace)&&Math.hypot(robot.vx||0,robot.vy||0)<1.4)action.pick_unit=true;
        const grab=robot.unit_pickup;
        if(grab&&grab.stage==='carrying'){
          const label='弹仓已满，夹爪还带着 1 个能量单元：开到装配台按 I 直接插入';
          if(label!==pickNotice.current){pickNotice.current=label;setNotice(label);}
        }else if(grab&&grab.stage==='approaching'&&(grab.elapsed??0)>2){
          const label='机械臂够不到能量单元：开到取矿位、让车头正对取矿口';
          if(label!==pickNotice.current){pickNotice.current=label;setNotice(label);}
        }else if(grab){
          const stage=grab.stage==='approaching'?'对准取矿台':grab.stage==='gripping'?'夹住能量单元':grab.stage==='lifting'?'抬升':grab.stage==='stowing'?'收入弹仓':'取矿';
          const label=`取矿：${stage} ${Math.round((grab.progress??0)*100)}%，保持停稳并按住 I`;
          if(label!==pickNotice.current){pickNotice.current=label;setNotice(label);}
        }else if(heavyHold.current.pick&&!robot.weak){
          // Holding I while still lining up: keep the park vector on screen instead of dropping
          // the key and starting over.
          const label=!spot?'这里不是己方取矿台：开到己方矿区再按住 I'
            :!inZone?'开到己方矿区的取矿台边再按住 I'
            :gap>spot.reach+PICK_REACH_SLACK?`离取矿位还有 ${place.toFixed(1)} m：再向取矿台开近一点`
            :facing>PICK_FACING?'车头没有正对取矿口：先把车头转向取矿台'
            :parked?'机械臂正在对准取矿口，继续按住 I':'先把机体停稳，再按住 I 取矿';
          if(label!==pickNotice.current){pickNotice.current=label;setNotice(label);}
        }else if(pickNotice.current){pickNotice.current='';setNotice('');}
      }
      // The sentry's stance rides the same channel; the engine only emits a switch when the value
      // actually changes, so holding it on every tick is a no-op.
      if(postureWanted.current&&robot.role==='sentry')action.posture=postureWanted.current;
      // Hand the commanded angle to the camera; it is the single source both the eye and the gun use.
      if(!view.current)view.current={yaw:aim,pitch};
      else{view.current.yaw=aim;view.current.pitch=pitch;}
      // Remote health delivery is also a one-shot order.
      if(heal.current){action.remote_heal=true;heal.current=false;}
      // Keep the ammunition order until the request lands: a refused or dropped POST must not
      // silently swallow the click.
      const order=buy.current;
      if(order){action.buy_ammo={remote:order.remote,amount:order.amount};}
      // Flat-arc gunnery: hand the server the world point under the reticle; it solves the shell's
      // drop and overrides aim/pitch, so the round comes down on that point (the crosshair *is* the
      // impact point). The camera reads the same sight line, because in this mode the lens no longer
      // follows the gun.
      if(lobRef.current&&lobActive(robot)){
        lobScope.yaw=aim;lobScope.pitch=pitch;
        const point=lobPoint(robot,frameRef.current,aim,pitch);
        const inRange=!!point&&Math.hypot(point[0]-robot.x,point[1]-robot.y)<=LOB_MAX_RANGE;
        if(point&&inRange)action.aim_point=point;
        // Nothing to drop the shell onto (the reticle is on the sky or outside the field) or the
        // point is past the flat arc's reach: a round fired anyway would just fly off and fall
        // short, so the trigger is refused until the crosshair sits on a reachable point.
        else{lobShot.current=null;action.fire=false;}
      }
      inFlight.current=true;
      const body:{team:TeamId;slot:number;action:PilotAction;assist?:string}={team:robot.team,slot:robot.slot,action};
      if(assisted)body.assist=assisted.id;
      const request=post(body);
      pending.current=request;
      try{await request;if(order&&buy.current===order)buy.current=null;}
      catch(error){
        const failure=error as Error&{status?:number};
        // Waiting for the match to boot is not a failure: keep the keys and try again next tick.
        if(failure.status===409&&/准备中/.test(failure.message))setNotice(failure.message);
        // A refused command (an older server rejecting a new field, a rules refusal) must not wipe
        // what the pilot is holding: clearing the keys made the F badge and the throttle flicker.
        else if(failure.status===409||failure.status===422)setNotice(failure.message);
        else errorRef.current(failure.message);
      }
      finally{inFlight.current=false;
        // Trailing edge: input that arrived while this request was in flight is already up to a tick
        // old, so push it the moment the previous response lands instead of waiting for the timer.
        if(dirty.current&&!releasing.current&&performance.now()-lastSend.current>=NUDGE_MS)void send();
      }
    };
    const interactive=(target:EventTarget|null)=>!!(target as HTMLElement|null)?.closest?.('button,select,input,textarea,a,[role="button"]');
    // The aim is integrated on every rendered frame, not on the 50 ms send tick. The view reads this
    // angle, and the engine's echo of it can only arrive with a snapshot (about 10 Hz), so integrating
    // on the tick left the eye standing still for a few frames and then jumping — which is exactly
    // what a jerky turn felt like. Held turn keys ramp here too, so a tap and a long slew both track
    // the frame.
    let lastSteer=0;
    const steerAim=(now:number)=>{
      syncFrame();
      const dt=Math.min(.05,lastSteer?(now-lastSteer)/1000:SEND_MS/1000);
      lastSteer=now;
      const aim=input.current,looking=view.current;
      // `view` and `input` are plain refs read by the camera, not React state, so writing them on every
      // frame costs nothing.
      if(!aim||!looking)return;
      if(!runningRef.current||openRef.current||deadRef.current)return;
      const turning=keys.current.has('ArrowLeft')||keys.current.has('ArrowRight')||keys.current.has('ArrowUp')||keys.current.has('ArrowDown');
      held.current=turning?held.current+dt:0;
      const ramp=1+Math.min(1,held.current/KEY_RAMP);
      if(keys.current.has('ArrowLeft'))aim.yaw-=KEY_YAW_RATE*ramp*dt;
      if(keys.current.has('ArrowRight'))aim.yaw+=KEY_YAW_RATE*ramp*dt;
      if(keys.current.has('ArrowUp'))aim.pitch+=KEY_PITCH_RATE*ramp*dt;
      if(keys.current.has('ArrowDown'))aim.pitch-=KEY_PITCH_RATE*ramp*dt;
      aim.pitch=Math.min(PITCH_MAX,Math.max(PITCH_MIN,aim.pitch));
      // Command the gimbal at the gun's own slew, and hand that command to the camera: it is the
      // single angle the eye, the crosshair and the gun share.
      const wanted=wrap(aim.yaw),budget=Math.min(.9,aimRateFor(frameRef.current,robotRef.current)*dt);
      const step=sent.current===null?0:Math.max(-budget,Math.min(budget,shortest(sent.current,wanted)));
      sent.current=sent.current===null?wanted:wrap(sent.current+step);
      looking.yaw=sent.current;looking.pitch=aim.pitch;
      pilotAim.live=true;pilotAim.yaw=sent.current;pilotAim.pitch=aim.pitch;
      pilotAim.runs++;pilotAim.step=dt;
      dirty.current=true;
    };
    let steerFrame=0;
    const onSteerFrame=(now:number)=>{steerAim(now);steerFrame=requestAnimationFrame(onSteerFrame);};
    steerFrame=requestAnimationFrame(onSteerFrame);
    // A change of aim is pushed immediately when nothing is in flight, so the robot starts turning
    // on the same frame instead of waiting for the next 50 ms tick.
    const nudgeNow=(stamp:number)=>{dirty.current=true;if(releasing.current||inFlight.current||stamp-lastSend.current<NUDGE_MS)return;void send();};
    nudge.current=nudgeNow;
    const onKeyDown=(event:KeyboardEvent)=>{
      syncFrame();
      if(online&&openRef.current&&!posturePanelRef.current)return;
      // Dead: the only thing the keyboard does is take the free revive (Y), the same card the
      // respawn panel offers next to the coin purchase.
      if(deadRef.current){
        if(event.code==='KeyY'&&!event.repeat){
          setFreePicked(true);
          const left=respawnNow.current;
          setNotice(left>0?`已选免费复活，${left} 秒后返场`:'正在返场');
        }
        return;
      }
      if((event.target as HTMLElement|null)?.closest?.('input,textarea,select,[contenteditable="true"]'))return;
      // A purchase dialog owns the keyboard (Escape closes it, buttons take the mouse).
      if(storeRef.current)return;
      // The stance board owns the keyboard too: Escape closes it, Y toggles it, everything else waits.
      if(posturePanelRef.current&&event.code==='Escape'){setPosturePanel(false);return;}
      if(posturePanelRef.current&&event.code!=='KeyY')return;
      if(INPUT_REPEAT_BLOCK.has(event.code) && event.repeat){return;}
      if(HELD_KEYS.includes(event.code))event.preventDefault();
      // I on a 2027 heavy robot is the arm work key: hold it at your own resource station to grab a
      // core, press it at the assembly plinth to choose the ore level. The 42 mm launcher is fitted
      // with J, and O is the ammunition purchase for every robot, heavy included.
      if(event.code==='KeyI'&&!event.repeat&&robotRef.current){
        const robot=robotRef.current;
        if(robot.role==='heavy'){
          if(!robot.alive)return;
          const spot=resourceSpot(robot,frameRef.current);
          const park=spot?[spot.x-spot.dir[0]*spot.reach,spot.y-spot.dir[1]*spot.reach] as const:null;
          const place=park?Math.hypot(robot.x-park[0],robot.y-park[1]):Infinity;
          const gap=spot?Math.hypot(robot.x-spot.x,robot.y-spot.y):Infinity;
          if(spot&&gap<spot.reach+1.2&&unitsOnBoard(robot)<3){
            // Hold I while driving the last metre in: the send loop starts the grab on the first
            // tick the arm can actually reach, so parking slightly off no longer needs another press.
            heavyHold.current.pick=true;
            const facing=Math.abs(shortest(Math.atan2(spot.dir[1],spot.dir[0]),robot.heading));
            const inZone=(robot.last_raw_zones??[]).includes(`${robot.team}_resource`);
            if(!inZone)setNotice('开到己方矿区的取矿台边再按住 I');
            else if(gap>spot.reach+PICK_REACH_SLACK)setNotice(`离取矿位还有 ${place.toFixed(1)} m：再向取矿台开近一点`);
            else if(facing>PICK_FACING)setNotice('车头没有正对取矿口：先把车头转向取矿台再按住 I');
            else if(Math.hypot(robot.vx||0,robot.vy||0)>=.6)setNotice('先把机体停稳，再按住 I 取矿');
            else setNotice('按住 I 取矿：机械臂对准能量单元后会自动夹取');
            nudgeNow(performance.now());
            return;
          }
          // J holds the launcher installation at the workbench; I keeps the arm work (mining, ore board).
          // The board is where the launcher note lives, so I never tries to install from a distance.
          // The order board opens anywhere so the levels and their rewards can be read; the engine
          // only accepts the order inside the assembly zone, which the board refuses up front.
          document.exitPointerLock?.();
          keys.current.clear();
          setAssembly(true);
          return;
        }
      }
      // J: a 2027 heavy fits its 42 mm launcher at the team workbench — hold it while the installer
      // runs. Once the module is on, J does nothing and H is the remote delivery for everyone.
      if(event.code==='KeyJ'&&!event.repeat&&robotRef.current){
        const robot=robotRef.current;
        if(robot.role!=='heavy'||!robot.alive)return;
        // The module can be bolted on at any point in the match; the rules' unlock only decides when it
        // may actually shoot.
        if(robot.launcher==='fitted'||robot.launcher==='installed'){
          setNotice('42 mm 发射机构已经装好');
          return;
        }
        heavyHold.current.install=true;
        setNotice((robot.last_raw_zones??[]).includes(`${robot.team}_workbench`)
          ?'安装 42 mm 发射机构：留在工位内按住 J'
          :'需停在己方工位（workbench）内按住 J 才能安装发射机构');
        nudgeNow(performance.now());
        return;
      }
      // R: lobbed fire. A heavy with its 42 mm on flips up a 3× sight; the crosshair then marks the
      // impact point and the server solves the high arc for it.
      if(event.code==='KeyR'&&!event.repeat&&robotRef.current){
        const robot=robotRef.current;
        if(!lobActive(robot)){
          setNotice(robot.role==='heavy'?'吊射模式需要先装好 42 mm 发射机构':'吊射模式只在重装机器人上可用');
          return;
        }
        document.exitPointerLock?.();
        setLobMode(!lobRef.current);
        requestAnimationFrame(()=>requestLock(setNotice));
        return;
      }
      // O: local purchase dialog, only on a supply pad, high point or fully controlled outpost.
      if(event.code==='KeyO'&&!event.repeat&&robotRef.current){
        const robot=robotRef.current;
        if(!robot.alive)return;
        if(!ammoKind(robot)){setNotice('该型号不通过补给购买弹药');return;}
        if(robot.weak){setNotice('虚弱状态不能购买：先到己方补给区、基地或完全控制的前哨站增益卡解除虚弱');return;}
        if(!inSupply(robot,frameRef.current)){
          setNotice('需在己方补给区、制高点或完全控制的前哨站内购买；远程购买请按 H');
          return;
        }
        document.exitPointerLock?.();
        keys.current.clear();
        const kind=ammoKind(robot) as '17mm'|'42mm';
        const price=ammoPrices(economyRef.current,String(frameRef.current.season??'2027'),kind);
        setStore({mode:'local',tab:'ammo',amount:0});
        return;
      }
      // H: remote store — ammunition or a health delivery, both six seconds after disengaging.
      if(event.code==='KeyH'&&!event.repeat&&robotRef.current){
        const robot=robotRef.current;
        if(!robot.alive){setNotice('阵亡状态不能远程购买');return;}
        document.exitPointerLock?.();
        keys.current.clear();
        const kind=ammoKind(robot) as '17mm'|'42mm'|null;
        const price=kind?ammoPrices(economyRef.current,String(frameRef.current.season??'2027'),kind):null;
        setStore({mode:'remote',tab:price?'ammo':'heal',amount:0});
        return;
      }
      // Y: the 2027 sentry picks its stance from a small board, so the three options are readable
      // instead of a hidden hotkey pair the pilot has to memorise.
      if(event.code==='KeyY'&&!event.repeat){
        const robot=robotRef.current;
        if(!robot||robot.role!=='sentry'||!robot.alive)return;
        document.exitPointerLock?.();
        keys.current.clear();
        setPosturePanel(v=>!v);
        return;
      }
      // Space is the jump of a wheel-legged chassis; everywhere else it stays the trigger.
      if(event.code==='Space'&&legRangeFor(frameRef.current,robotRef.current)){
        if(!event.repeat&&jump.current.stage==='idle')jump.current={stage:'crouch',at:performance.now(),seen:false};
        nudgeNow(performance.now());
        return;
      }
      if(event.code==='Space'&&!event.repeat)pressTrigger(true);
      // Ignore synthetic repeat presses for movement and aim keys; they are already represented by the
      // current Set state. This prevents stray keydown bursts from injecting random steering input.
      if(event.repeat && /^(KeyW|KeyA|KeyS|KeyD|ArrowLeft|ArrowRight|ArrowUp|ArrowDown|ShiftLeft|ShiftRight|KeyC|KeyX|MouseLeft|MouseRight)$/.test(event.code))return;
      keys.current.add(event.code);
      if(event.code==='KeyF')setClimbHeld(true);
      nudgeNow(performance.now());
    };
    const onKeyUp=(event:KeyboardEvent)=>{
      keys.current.delete(event.code);
      if(event.code==='KeyF')setClimbHeld(false);
      if(event.code==='KeyI')heavyHold.current.pick=false;
      if(event.code==='KeyJ')heavyHold.current.install=false;
      if(event.code==='ArrowLeft'||event.code==='ArrowRight'||event.code==='ArrowUp'||event.code==='ArrowDown')held.current=0;
      // Release is pushed at once too: waiting for the next tick would keep the wheels pushing
      // (or the brake off) for another 50 ms, which is exactly what made stopping feel long.
      nudgeNow(performance.now());
    };
    const onMove=(event:PointerEvent)=>{
      const current=input.current;
      // Nothing steers before the countdown ends or while the chassis is destroyed: the pointer is
      // the browser's in both cases.
      if(!current||!runningRef.current||deadRef.current||openRef.current||posturePanelRef.current||(!event.movementX&&!event.movementY))return;
      // With pointer lock the events target the locked canvas. Without it the pointer may sit
      // over the HUD or the cockpit panel, so only interactive controls stop the aiming.
      if(!document.pointerLockElement&&interactive(event.target))return;
      // Pointer lock reports raw deltas that some mice scale up on fast flicks; clamping keeps a
      // single event from throwing the turret across the field.
      const dx=Math.max(-220,Math.min(220,event.movementX)),dy=Math.max(-220,Math.min(220,event.movementY));
      // A magnified sight turns slower by the same factor the lens is narrowed, so the reticle keeps
      // tracking the target instead of overshooting it.
      const zoom=lobRef.current?1/LOB_SCALE:1;
      current.yaw+=dx*YAW_SENSITIVITY*zoom;
      current.pitch=Math.min(PITCH_MAX,Math.max(PITCH_MIN,current.pitch-dy*PITCH_SENSITIVITY*zoom));
      nudgeNow(performance.now());
    };
    const onDown=(event:MouseEvent)=>{
      if(online&&openRef.current)return;
      // The right button is the aim assist and the middle one would start autoscroll, so neither
      // may reach the browser — even when the pointer happens to sit over a HUD chip.
      if(event.button===1||event.button===2)event.preventDefault();
      if(deadRef.current||posturePanelRef.current||interactive(event.target))return;
      if(event.button===0){pressTrigger();keys.current.add('MouseLeft');if(lobRef.current)lobShot.current={ammo:robotRef.current?.ammo??0,at:performance.now()};nudgeNow(performance.now());}
      if(event.button===2){keys.current.add('MouseRight');nudgeNow(performance.now());}
    };
    const onUp=(event:MouseEvent)=>{
      if(event.button===0){keys.current.delete('MouseLeft');nudgeNow(performance.now());}
      if(event.button===2){keys.current.delete('MouseRight');nudgeNow(performance.now());}
    };
    const onContext=(event:MouseEvent)=>event.preventDefault();
    const onBlur=()=>{triggerPressed=false;keys.current.clear();setClimbHeld(false);};
    // The lock may sit on the canvas rather than the viewport, so any locked element counts.
    const onLockChange=()=>{quietLock.current=false;setLocked(!!document.pointerLockElement);};
    // The panel needs a free cursor, so nothing grabs the pointer back while it is open, and the
    // prep phase and a dead chassis keep it free as well.
    const relock=()=>{if(!openRef.current&&!posturePanelRef.current&&runningRef.current&&!deadRef.current)requestLock(setNotice);};
    // Automatic grabs (after the countdown, after a respawn) cannot carry a user gesture, so their
    // refusal stays quiet: the "click to lock" hint is guidance enough.
    const onLockError=()=>{if(quietLock.current){quietLock.current=false;return;}setNotice(NO_LOCK);};
    window.addEventListener('keydown',onKeyDown);
    window.addEventListener('keyup',onKeyUp);
    window.addEventListener('blur',onBlur);
    document.addEventListener('pointerlockchange',onLockChange);
    document.addEventListener('pointerlockerror',onLockError);
    // The aim reads the coalesced `pointermove` stream. `pointerrawupdate` was tried for its lower
    // latency, but under pointer lock it does not report usable movement, which left the gimbal
    // unable to turn at all; it is deliberately not used here.
    document.addEventListener('pointermove',onMove);
    document.addEventListener('mousedown',onDown);
    document.addEventListener('mouseup',onUp);
    document.addEventListener('contextmenu',onContext);
    // A press anywhere in the field takes the pointer back; the panel's own controls never do.
    // Where the host refuses pointer lock, capturing the pointer keeps the drag feeding the
    // view even when the cursor leaves the field.
    const onPress=(event:PointerEvent)=>{
      if(openRef.current||posturePanelRef.current||!runningRef.current||deadRef.current||interactive(event.target))return;
      if(!document.pointerLockElement){
        captured.current=event.pointerId;
        try{surface?.setPointerCapture(event.pointerId);}catch{/* capture is a bonus, not a need */}
      }
      relock();
    };
    const onReleaseCapture=(event:PointerEvent)=>{
      captured.current=null;
      try{surface?.releasePointerCapture(event.pointerId);}catch{}
    };
    surface?.addEventListener('click',relock);
    surface?.addEventListener('pointerdown',onPress);
    surface?.addEventListener('pointerup',onReleaseCapture);
    surface?.addEventListener('pointercancel',onReleaseCapture);
    void send();
    const timer=window.setInterval(()=>void send(),SEND_MS);
    return()=>{
      window.clearInterval(timer);
      cancelAnimationFrame(steerFrame);
      pilotAim.live=false;
      window.removeEventListener('keydown',onKeyDown);
      window.removeEventListener('keyup',onKeyUp);
      window.removeEventListener('blur',onBlur);
      document.removeEventListener('pointerlockchange',onLockChange);
      document.removeEventListener('pointerlockerror',onLockError);
      document.removeEventListener('pointermove',onMove);
      document.removeEventListener('mousedown',onDown);
      document.removeEventListener('mouseup',onUp);
      document.removeEventListener('contextmenu',onContext);
      surface?.removeEventListener('click',relock);
      surface?.removeEventListener('pointerdown',onPress);
      surface?.removeEventListener('pointerup',onReleaseCapture);
      surface?.removeEventListener('pointercancel',onReleaseCapture);
      if(document.pointerLockElement)document.exitPointerLock();
      keys.current.clear();
      setLocked(false);
      setClimbHeld(false);
      heavyHold.current={pick:false,install:false};
      assemblyOrder.current=null;
      postureWanted.current=null;
      setPosturePanel(false);
      // Leaving the cockpit drops the magnified sight; the next pilot starts on the plain lens.
      lobRef.current=false;
      lobScope.active=false;lobScope.sight=0;
      pilotAim.live=false;
      nudge.current=null;
      held.current=0;
      jump.current={stage:'idle',at:0,seen:false};
      input.current=null;
      view.current=null;
    };
  },[activeId,view,online]);

  // P opens the cockpit anywhere in the arena, so a pilot can be engaged without hunting for a button.
  // The panel needs a usable cursor, so opening it hands the mouse back to the browser.
  useEffect(()=>{
    const onKey=(event:KeyboardEvent)=>{
      if(online&&!activeId)return;
      if((event.target as HTMLElement|null)?.closest?.('input,textarea,select,[contenteditable="true"]'))return;
      if(event.code==='KeyP'&&!event.repeat){
        if(storeRef.current)return;
        event.preventDefault();
        const opening=!openRef.current;
        if(opening&&online){
          keys.current.clear();
          setClimbHeld(false);
          heavyHold.current={pick:false,install:false};
          lobShot.current=null;
          nudge.current?.(performance.now());
        }
        // The panel needs a usable cursor: hand the pointer back to the browser (no-op if free).
        if(opening)document.exitPointerLock?.();
        onOpen(opening);
        // Closing the panel hands the mouse back to the cockpit, so the pilot can aim again
        // without clicking the view first (a key press is a user gesture, so the lock is allowed).
        if(!opening&&robotRef.current)requestLock(setNotice);
      }
      else if(event.code==='Escape'){
        if(storeRef.current){
          event.preventDefault();
          setStore(null);
          if(robotRef.current)requestLock(setNotice);
        }else if(assemblyRef.current){
          event.preventDefault();
          setAssembly(false);
          if(robotRef.current)requestLock(setNotice);
        }else if(openRef.current)onOpen(false);
      }
    };
    window.addEventListener('keydown',onKey);
    return()=>window.removeEventListener('keydown',onKey);
  },[onOpen,activeId,online]);

  // The cockpit owns the cursor only while it is actually driving: opening a dialog hands the
  // pointer (and any capture) back to the browser so its controls can be clicked, and closing it
  // hides the cursor again for aiming.
  useEffect(()=>{
    const surface=document.querySelector('#viewport') as HTMLElement|null;
    // Only a live, running engagement owns the cursor: the prep phase and a destroyed chassis
    // keep it free so the pointer can be used for clicks.
    const driving=!!activeId&&!modal&&running&&!dead;
    if(!driving){
      if(captured.current!==null){
        try{surface?.releasePointerCapture(captured.current);}catch{/* already released */}
        captured.current=null;
      }
      if(document.pointerLockElement)document.exitPointerLock?.();
    }
    document.body.classList.toggle('pilot-cursor-hidden',driving);
  },[activeId,modal,running,dead]);
  useEffect(()=>()=>{document.body.classList.remove('pilot-cursor-hidden');},[]);

  // The pointer is taken only once the prep phase is over, and handed back while destroyed. Both
  // transitions try without a user gesture: if the browser refuses, the "click to lock" hint stays.
  useEffect(()=>{
    if(!activeId||!running||modal||dead)return;
    if(!document.pointerLockElement&&armed.current){
      quietLock.current=true;
      requestLock(()=>{quietLock.current=false;});
    }
  },[activeId,running,modal,dead]);
  useEffect(()=>{
    if(!activeId)return;
    if(dead){
      if(document.pointerLockElement){
        armed.current=true;
        document.exitPointerLock?.();
        setLocked(false);
      }
      wasDead.current=true;
    }else if(wasDead.current){
      wasDead.current=false;
      if(armed.current){
        quietLock.current=true;
        requestLock(()=>{quietLock.current=false;});
      }
    }
  },[dead,activeId]);

  function engage(id?:string){
    if(online)return;
    const chosen=id?frame.robots.find(r=>r.id===id)??null:target;
    if(!chosen||piloted||frame.status==='finished')return;
    const aim={yaw:chosen.aim??chosen.heading,pitch:Math.min(PITCH_MAX,Math.max(PITCH_MIN,chosen.pitch??0))};
    input.current={...aim};
    view.current={...aim};
    onEngage(chosen.id);
    onOpen(false);
    setStore(null);
    armed.current=true;
    // During the prep phase the pointer stays free; the effect above grabs it when play starts.
    if(running)requestLock(setNotice);
    else setNotice('准备阶段结束后自动锁定鼠标，可先用鼠标或方向键转云台');
  }

  async function release(){
    if(!piloted||releasing.current)return;
    releasing.current=true;
    setStore(null);
    keys.current.clear();
    // Stop the stream immediately, then let the last command land before handing the robot back,
    // so a held trigger cannot outlive the exit.
    input.current=null;
    view.current=null;
    lobRef.current=false;
    lobScope.active=false;
    lobScope.sight=0;
    await pending.current?.catch(()=>undefined);
    try{await post({team:piloted.team,slot:piloted.slot,action:null});}catch{/* the match may already be over */}
    onRelease();
  }

  // Read straight off the key set: the HUD already re-renders with every frame, so the badge
  // appears within one tick of the key being pressed.
  const spinKeys=keys.current;
  const spinning=!!piloted&&!dead&&(spinKeys.has('ShiftLeft')||spinKeys.has('ShiftRight'));
  const spinDir=spinKeys.has('KeyA')?'逆时针':spinKeys.has('KeyD')?'顺时针':'逆时针';
  const boostActive=!!piloted&&!dead&&spinKeys.has('KeyC')&&(piloted.supercap_energy_j??0)>0;
  const jumping=!!piloted&&!dead&&jump.current.stage!=='idle';
  const legsFor=legRangeFor(frame,piloted);
  // F holds the step-climbing mode of a stair-climbing wheel-legged chassis. The engine's step
  // event keeps the badge lit for a moment, so releasing or re-pressing the key never blinks it.
  const climbMode=!!piloted&&!dead&&stepClimbFor(frame,piloted)>0;
  const stepActive=performance.now()-climbPulse<900;
  const climbing=climbMode&&(climbHeld||stepActive);
  // The trigger, read live so the heat warning only shows while a shot is actually being held back.
  const triggerHeld=spinKeys.has('MouseLeft')||(!legsFor&&spinKeys.has('Space'));
  // Team gold funds ammunition orders; a team starts a match with none.
  const teamState=frame.teams?.[piloted?.team??'red'] as {resources?:number;purchased_42?:number;purchased_17?:number}|undefined;
  const gold=Number(teamState?.resources??0);
  const storeKind=ammoKind(piloted);
  const storeSeason=String(frame.season??'2027');
  const storePrices=storeKind?ammoPrices(economy,storeSeason,storeKind):null;
  const purchased=Number((storeKind==='42mm'?teamState?.purchased_42:teamState?.purchased_17)??0);
  const storeRule=storePrices?(store?.mode==='remote'?storePrices.remote:storePrices.local):null;
  // Both channels now trade in rounds: the rulebook's batch only sets the price ratio, so a partial
  // quantity is charged proportionally instead of being rounded to a batch.
  const storeUnit=storeRule&&storeRule.batch>0?storeRule.cost/storeRule.batch:0;
  const storeLeft=storeRule?Math.max(0,storeRule.cap-purchased):0;
  const storeMax=storeRule?Math.max(0,Math.min(storeLeft,storeUnit>0?Math.floor(gold/storeUnit):0)):0;
  const storeAmount=store?.amount??0;
  const storeCost=storeRule?Math.round(storeAmount/storeRule.batch*storeRule.cost):0;
  const ammoSteps:number[]=storeKind==='42mm'?[1,2,5,10]:[1,5,10,50];
  const healCost=remoteHealCostFor(frame);
  const disengage=disengageWait(frame,piloted);
  const reviveCost=reviveCostFor(frame,piloted);
  // 2027 assembly orders: the rulebook unlocks one more level per minute of match time, each level
  // needs the previous one finished, level 4 only ever completes once, and the arm must carry a
  // core (two for the borrowed-core level).
  const heavy=!!piloted&&piloted.role==='heavy';
  const sentry=!!piloted&&piloted.role==='sentry';
  const atAssembly=!!piloted&&(piloted.last_raw_zones??[]).includes(`${piloted.team}_assembly`);
  const coreState=piloted?frame.assemblies?.[piloted.team]:null;
  // After a finished assembly the core re-initialises before it takes the next unit.
  const reinit=Math.max(0,Number(coreState?.repeat_cooldown_s??0));
  const completed:number[]=((frame.teams?.[piloted?.team??'red'] as {completed_difficulties?:number[]}|undefined)?.completed_difficulties)??[];
  const assemblyLevels=[1,2,3,4].map(level=>{
    const unlockAt=(level-1)*60,carry=level===4?2:1;
    const waiting=Math.max(0,Math.ceil(unlockAt-(frame.time??0)));
    const busy=!!coreState&&!['idle','complete','failed'].includes(coreState.stage);
    const reason=!atAssembly?'需停在己方装配区（兑矿台）内下达装配'
      :level===4&&completed.includes(4)?'四级装配本场只能完成一次'
      :waiting>0?`比赛开始 ${unlockAt/60} 分钟后解锁（还差 ${waiting} 秒）`
      :!completed.includes(level)&&level>1&&!completed.includes(level-1)?`需先完成 ${level-1} 级装配`
      :unitsOnBoard(piloted)<carry?`需要携带 ${carry} 个能量单元（当前 ${unitsOnBoard(piloted)}；夹爪可夹 1 个）`
      :coreState?.difficulty_locked?'核心内已有能量单元：装配完成或核心回收后才能换难度'
      :busy?`${coreState?.difficulty??1} 级装配进行中`
      :reinit>0?`核心重新初始化，还剩 ${Math.ceil(reinit)} 秒`
      :completed.includes(level)?'已完成，可再次装配':'可装配';
    const ready=reason==='可装配'||reason.startsWith('已完成');
    return {level,ready,reason,first:!completed.includes(level)};
  });
  // A failed attempt has to be visible even with the panel closed: the state machine keeps the
  // reason and the core's salvage countdown, so both read straight off the frame.
  const coreFailed=coreState?.stage==='failed';
  const coreHeld=Number(coreState?.core_units??0);
  const salvageIn=Number(coreState?.recover_in_s??0);
  const failText=coreFailed?`装配失败：${assemblyFailText(coreState?.fail_reason)}${coreHeld>0?`。科技核心 ${salvageIn.toFixed(1)} 秒后回收能量单元`:''}`:'';
  // First completion, then what every later one adds.
  const rewards:Record<number,[string,string]>={
    1:['重装升至 5 级，此后每 10 秒 +40 金币','每 10 秒额外 +4 金币'],
    2:['升至 7 级，等级上限 5 → 7，每 10 秒额外 +20 金币','每 10 秒额外 +8 金币'],
    3:['升至 10 级，全队地面机器人、前哨站和基地 +25% 防御，解锁 42 mm 发射机构，等级上限 → 10，每 10 秒额外 +20 金币','每 10 秒额外 +12 金币'],
    4:['全队 +50% 防御，每 10 秒额外 +40 金币','本场只有一次'],
  };
  // The rules' unlock decides when the 42 mm may shoot; bolting the module on is allowed at any time.
  const teamLauncherUnlocked=launcherUnlockedFor(frame,piloted);
  const launcherNote=piloted&&piloted.role==='heavy'
    ?(piloted.launcher==='installed'?'42 mm 发射机构已安装'
      :piloted.launcher==='fitted'?(teamLauncherUnlocked?'42 mm 已装上，开一枪即确认':'42 mm 已装好，解锁后才能发射')
      :piloted.launcher==='installing'?'正在安装 42 mm 发射机构：留在工位内按住 J'
      :piloted.launcher==='unlocked'?'42 mm 已解锁：开到己方工位按住 J 安装'
      :'42 mm 可以提前安装，解锁后才能发射')
    :'';

  function closeAssembly(){
    setAssembly(false);
    if(robotRef.current)requestLock(setNotice);
  }

  function orderAssembly(level:number){
    // Keep asking for a few seconds: the engine samples the order on its own rules ticks, and it
    // answers with `assembly_start` or `assembly_refused`. Only a real answer ends the retry.
    assemblyOrder.current={level,until:performance.now()+4000};
    setAssembly(false);
    setNotice(`正在下达 ${level} 级装配指令…`);
    nudge.current?.(performance.now());
    if(robotRef.current)requestLock(setNotice);
  }

  // Rule 89: pulling the unit out ends the attempt on the spot; it lands back in the robot (or the
  // team's stock when the bays are full).
  function orderExtract(){
    coreAction.current='assembly_extract';
    setAssembly(false);
    setNotice('取回能量单元：装配立即判负');
    nudge.current?.(performance.now());
    if(robotRef.current)requestLock(setNotice);
  }

  function confirmCancel(){
    coreAction.current='assembly_cancel';
    setAssembly(false);
    setNotice('已取消本次装配：科技核心立刻回收能量单元');
    nudge.current?.(performance.now());
    if(robotRef.current)requestLock(setNotice);
  }

  function closeStore(){
    setStore(null);
    if(robotRef.current)requestLock(setNotice);
  }

  // A heavy robot buys 42 mm ammunition at the supply pad like everyone else: O opens the ordinary
  // purchase dialog; the ore board only appears behind I, at the assembly plinth.
  function openLocalStore(){
    if(!piloted)return;
    const kind=ammoKind(piloted);
    if(!kind||!inSupply(piloted,frame))return;
    const price=ammoPrices(economyRef.current,String(frame.season??'2027'),kind);
    setAssembly(false);
    setStore({mode:'local',tab:'ammo',amount:0});
  }

  function adjustStore(delta:number){
    setStore(s=>{
      if(!s||s.tab!=='ammo')return s;
      return {...s,amount:Math.max(0,Math.min(storeMax,s.amount+delta))};
    });
  }

  function placeAmmo(remote:boolean,amount:number){
    if(!piloted||!storePrices)return;
    buy.current={remote,amount};
    const rule=remote?storePrices.remote:storePrices.local;
    const cost=Math.round(amount/rule.batch*rule.cost);
    const stamp=performance.now();
    buyPending.current=stamp;
    setNotice(remote?`已下单 ${amount} 发，${cost} 金币，6 秒后送达`:`已下单 ${amount} 发，${cost} 金币`);
    window.setTimeout(()=>{
      if(buyPending.current!==stamp)return;
      buyPending.current=0;
      const team=frameRef.current.teams?.[piloted.team] as {resources?:number;purchased_42?:number;purchased_17?:number}|undefined;
      const kind=ammoKind(piloted);
      const bought=Number((kind==='42mm'?team?.purchased_42:team?.purchased_17)??0)-purchased;
      if(bought>0)setNotice(`+${bought} 发，花费 ${Math.round(gold-Number(team?.resources??gold))} 金币${remote?'（远程，6 秒送达）':'（补给区）'}`);
      else setNotice('下单未生效：请查看服务端返回的原因');
    },1600);
  }

  function confirmStore(){
    if(!store||!piloted)return;
    if(store.tab==='ammo'){
      if(!storePrices||store.amount<=0||store.amount>storeMax)return;
      if(store.mode==='local'&&!inSupply(piloted,frame))return;
      if(store.mode==='remote'&&disengage>0)return;
      placeAmmo(store.mode==='remote',store.amount);
    }else{
      if(disengage>0||gold<healCost)return;
      heal.current=true;
      setNotice(`已兑换血量，${healCost} 金币，6 秒后送达。这期间阵亡则失效且不退款`);
    }
    closeStore();
  }

  function buyRevive(){
    if(!piloted)return;
    if(gold<reviveCost){setNotice(`金币不足：立即复活需 ${reviveCost} 金币（现有 ${Math.round(gold)}）`);return;}
    revive.current=true;
    setNotice(`立即复活，花费 ${reviveCost} 金币`);
  }
  // Choosing the free card is a real answer to the panel's question: it marks the countdown as the
  // path taken (and can be pressed with Y), so a pilot never spends gold by reflex.
  function pickFreeRevive(){
    if(!piloted||piloted.alive)return;
    setFreePicked(true);
    setNotice(respawnLeft>0?`已选免费复活，${respawnLeft} 秒后返场`:'正在返场');
  }

  // The board closes on a choice and hands the pointer back, so a stance switch is one keypress and
  // one click instead of a trip through the mouse look.
  function choosePosture(value:Posture){
    if(!piloted||piloted.role!=='sentry')return;
    postureWanted.current=value;
    setPosturePanel(false);
    setNotice(`已切换到${POSTURE_NAMES[value]}姿态`);
    requestAnimationFrame(()=>requestLock(setNotice));
  }

  // Range to the point under the reticle, shown next to the scope: the pilot aims by distance, and
  // the flat arc only reaches about 21 m, so the scope has to say when the crosshair is too far.
  const lobRange=lob&&piloted&&lobActive(piloted)
    ?(()=>{const p=lobPoint(piloted,frame,view.current?.yaw??piloted.aim??0,view.current?.pitch??0);
        return p?Math.hypot(p[0]-piloted.x,p[1]-piloted.y):null;})()
    :null;
  const lobReach=lobRange===null?'准星没有压在地面或装甲板上'
    :lobRange>LOB_MAX_RANGE?'超出射程，42 mm 约 21 m'
    :lobShot.current?'正在抬炮，到位自动发射':'准星就是落点';

  // Every key of this machine, for the P panel.
  const keyRows=([
    [true,'W A S D','移动，松开即刹车'],
    [true,'鼠标','转动云台，方向键也可以'],
    [true,'左键',`开火${legsFor?'':'，空格也可以'}，接近热量上限时自动停火`],
    [true,'右键','按住，瞄准离准星最近的装甲板'],
    [legsFor,'空格','跳跃'],
    [climbMode,'F','按住，抵住台阶自动抬腿'],
    [true,'SHIFT','按住，小陀螺自旋，A / D 换方向'],
    [true,'C','按住，超级电容输出 200 W'],
    [true,'X','刹车'],
    [true,'O','在补给区购买弹药'],
    [true,'H','远程补给弹药或血量，需脱战 6 秒'],
    [heavy,'I','矿区按住取矿，装配区选择难度'],
    [heavy,'J','在工位内按住，安装 42 mm 发射机构'],
    [heavy,'R','吊射瞄具，装好 42 mm 后可用'],
    [sentry,'Y','切换哨兵姿态'],
    [true,'P','关闭菜单，回到驾驶'],
  ] as [unknown,string,string][]).filter(([on])=>on);
  // What this spot offers right now, so the key list can stay behind P.
  const zones=piloted?.last_raw_zones??[],own=(zone:string)=>!!piloted&&zones.includes(`${piloted.team}_${zone}`);
  const armed42=!heavy||['fitted','installed'].includes(piloted?.launcher??''),shopHere=inSupply(piloted,frame);
  const prompts:[string,string][]=!piloted||dead?[]:([
    [heavy&&own('resource')&&!piloted.unit_pickup&&unitsOnBoard(piloted)<3,'I','按住取矿'],
    [heavy&&atAssembly,'I','装配能量单元'],
    [heavy&&own('workbench')&&(piloted.launcher==='locked'||piloted.launcher==='unlocked'),'J','按住安装 42 mm 发射机构'],
    [!!storeKind&&shopHere&&!piloted.weak&&armed42,'O','购买弹药'],
    [!!storeKind&&!shopHere&&armed42&&disengage<=0&&(piloted.ammo<=(heavy?0:10)||piloted.hp<piloted.max_hp*.35),'H','远程补给'],
    [lob,'R','收起瞄具'],
  ] as [boolean,string,string][]).filter(([on])=>on).map(([,key,label])=>[key,label]);
  const doing=[
    spinning&&`小陀螺，${spinDir} ${spinRateFor(frame,piloted,boostActive).toFixed(1)} rad/s`,
    boostActive&&'超电输出 200 W',
    jumping&&(jump.current.stage==='crouch'?'下蹲蓄力':jump.current.stage==='air'?(piloted?.grounded?'等待起跳':'腾空'):'落地缓冲'),
    climbing&&!jumping&&'登阶，抵住台阶自动抬腿',
  ].filter(Boolean);
  // A host that refuses the lock says so once; asking for a click again and again would not change it.
  if(locked)lockRefused.current=false;else if(notice===NO_LOCK)lockRefused.current=true;
  // The pick-up progress has its own bar, so the message that repeats it is not drawn twice.
  const message=piloted?.unit_pickup&&notice.startsWith('取矿：')?'':notice;

  return <>
    {piloted&&<>
      {lob&&!dead&&<div className="pilot-scope" aria-label="吊射机械瞄具">
        {/* The tube is modelled in 3D and the lens pass in `sight.tsx` magnifies its bore; the cross
            itself is UI, so it stays a one-pixel hairline at any resolution and any magnification. */}
        <div className="pilot-lob-cross">
          <svg viewBox="0 0 200 200" aria-hidden="true">
            <g className="lob-shadow">
              <line x1="100" y1="6" x2="100" y2="88" vectorEffect="non-scaling-stroke"/>
              <line x1="100" y1="112" x2="100" y2="194" vectorEffect="non-scaling-stroke"/>
              <line x1="6" y1="100" x2="88" y2="100" vectorEffect="non-scaling-stroke"/>
              <line x1="112" y1="100" x2="194" y2="100" vectorEffect="non-scaling-stroke"/>
            </g>
            <g className="lob-line">
              <line x1="100" y1="6" x2="100" y2="88" vectorEffect="non-scaling-stroke"/>
              <line x1="100" y1="112" x2="100" y2="194" vectorEffect="non-scaling-stroke"/>
              <line x1="6" y1="100" x2="88" y2="100" vectorEffect="non-scaling-stroke"/>
              <line x1="112" y1="100" x2="194" y2="100" vectorEffect="non-scaling-stroke"/>
            </g>
            <circle className="lob-dot" cx="100" cy="100" r="1.3"/>
          </svg>
          <div className={`pilot-scope-label ${lobRange===null||lobRange>LOB_MAX_RANGE?'out':''}`}>{lobRange!==null&&<><b className="num">{lobRange.toFixed(0)}</b> m</>}<small>{lobReach}</small></div>
        </div>
      </div>}
      <AimRing robot={piloted} heatBlocked={heatBlocked} lock={lockInfo&&!dead?lockInfo.side??(lockInfo.id.startsWith('red')?'red':'blue'):null} viewYaw={view.current?.yaw??piloted.aim??piloted.heading??0}/>
      {/* Barrel lock: the first-person view goes black until the heatsink clears, while every HUD
          element keeps drawing on top so the pilot can still read the machine and the rules. */}
      {heatLocked&&!dead&&<>
        <div className="pilot-overheat-veil" aria-hidden="true"/>
        <div className="pilot-overheat-note" role="status" aria-live="polite">
          <b>枪管过热</b>
          {piloted.heat_permanent_lock?<small>永久锁死，本局不能再开火</small>:<><i className="meter" style={{'--v':piloted.max_heat>0?Math.min(1,piloted.heat/piloted.max_heat):0} as CSSProperties}/><small>正在冷却，降到 0 后恢复射击</small></>}
        </div>
      </>}
      <Vitals robot={piloted} thresholds={thresholds} capNominal={supercapNominal} launcherUnlocked={teamLauncherUnlocked} disengage={disengage} chips={robotBuffs(piloted,frame)}/>
      {hitTick>0&&<div key={hitTick} className="pilot-hit" aria-hidden="true"/>}
      {!dead&&<div className="pilot-status">
        {lockInfo&&<div className="pilot-lock">{lockLabel(lockInfo.id,lockInfo.side)}<b className="num">{lockInfo.distance.toFixed(1)} m</b></div>}
        {piloted.launcher_interlock&&<div className="pilot-heatlock">机体挡住枪口，暂停射击</div>}
        {heatBlocked&&!heatLocked&&triggerHeld&&<div className="pilot-heatlock">热量接近上限，暂停射击</div>}
      </div>}
      <div className="pilot-feed">
        {doing.length>0&&<div className="pilot-doing">{doing.join('，')}</div>}
        {!dead&&<WorkProgress robot={piloted}/>}
        {message&&<div className="pilot-notice" role="status">{message}</div>}
        {!dead&&!open&&prompts.length>0&&<div className="pilot-prompts" data-no-record>{prompts.map(([key,label])=><span key={key}><kbd>{key}</kbd>{label}</span>)}</div>}
        {!locked&&!lockRefused.current&&!dead&&!open&&running&&<div className="pilot-grab">点击画面锁定鼠标</div>}
      </div>
      {!dead&&!open&&<div className="pilot-keys" data-no-record>
        {!keysRead&&<><span><kbd>W A S D</kbd>移动</span><span><kbd>左键</kbd>开火</span><span><kbd>右键</kbd>自动瞄准</span>{legsFor&&<span><kbd>空格</kbd>跳跃</span>}{sentry&&<span><kbd>Y</kbd>姿态</span>}</>}
        <span><kbd>P</kbd>{keysRead?'菜单':'全部按键'}</span>
      </div>}
      {dead&&<RespawnPanel robot={piloted} respawnLeft={respawnLeft} respawnShare={respawnShare} gold={gold} reviveCost={reviveCost} freePicked={freePicked} onBuy={buyRevive} onFree={pickFreeRevive}/>}
    </>}
    {open&&(!online||piloted)&&<>
      {/* While the pilot picks a robot the panel is docked to the right and the field itself is the
          picker, so the backdrop that would swallow every canvas click is left out. */}
      {(!link||online)&&<div className="pilot-backdrop" onClick={()=>onOpen(false)}/>}
      {!piloted&&link?<div className="pilot-panel sheet pilot-link" role="dialog" aria-label="选择机体">
        <Head title="选一台机器人" note="点战场上的机器人，或在这里选。" close="关闭面板" onClose={()=>onOpen(false)}/>
        <div className="sheet-body">
          <div className="pilot-team-switch seg" role="group" aria-label="阵营">
            {(['red','blue'] as const).map(side=><button key={side} className={`bars ${side} ${team===side?'active':''}`} aria-pressed={team===side} onClick={()=>setTeam(side)}>{side==='red'?'红方':'蓝方'}</button>)}
          </div>
          <div className={`pilot-roster rows ${team}`} role="group" aria-label="选择机体">
            {roster.map(r=><button key={r.id} className={`pilot-roster-row ${r.alive?'':'dead'}`} onClick={()=>onLinkPick?.(r.id)} aria-label={`${r.team==='red'?'红':'蓝'}方${r.slot}号${ROLE_NAMES[r.role]}${r.alive?'':'，已阵亡'}`}>
              <b className="num">{r.slot}</b>
              <span>{ROLE_NAMES[r.role]}</span>
              <em className="num">{r.alive?Math.ceil(Math.max(0,r.hp)):'阵亡'}</em>
              <i className="meter" style={{'--v':r.max_hp>0?Math.max(0,Math.min(1,r.hp/r.max_hp)):0} as CSSProperties}/>
            </button>)}
          </div>
          <button className="link-back" onClick={()=>onLink?.(false)}><ArrowLeft size={15}/>返回</button>
        </div>
      </div>
      :!piloted?<div className="pilot-panel sheet" role="dialog" aria-label="第一视角驾驶">
        <Head title="驾驶菜单" note="亲自操控一台机器人，其余的继续执行策略。" close="关闭面板" onClose={()=>onOpen(false)}/>
        <div className="sheet-body pilot-setup">
          <button className="pilot-link-start go" onClick={()=>onLink?.(true)}>驾驶一台机器人</button>
          <p className="pilot-hints">画面会切到俯视，点一台机器人并确认后进入第一视角。空中机器人自动飞行，不能驾驶。</p>
          {camera&&onCamera&&<section><h3>只换视角</h3><CameraControls compact mode={camera} onChange={onCamera}/></section>}
          {onFullscreen&&<button className="pilot-setup-act" onClick={onFullscreen} title={fullscreen?'退出全屏 (F / Esc)':'全屏观战 (F)'}>{fullscreen?<Minimize2 size={15}/>:<Maximize2 size={15}/>}{fullscreen?'退出全屏':'全屏观战'}<kbd>F</kbd></button>}
        </div>
      </div>
      :<div className={`pilot-panel sheet pilot-menu ${piloted.team}`} role="dialog" aria-label="第一视角驾驶">
        <div className="sheet-head">
          <b className="pilot-plate num">{piloted.slot}</b>
          <div><h2>{piloted.team==='red'?'红方':'蓝方'} {piloted.slot} 号</h2><p>{ROLE_NAMES[piloted.role]}{piloted.design_name?`，${piloted.design_name}`:''}，{paused?'比赛已暂停':'正在由你驾驶'}</p></div>
          {portrait&&<img className="pilot-portrait" src={portrait} alt="" draggable={false}/>}
          <button className="icon-button" onClick={()=>onOpen(false)} aria-label="关闭面板" title="关闭 (P)"><X size={18}/></button>
        </div>
        <div className="sheet-body">
          <div className="pilot-actions">
            <button className="pilot-act-resume solid" onClick={()=>{onOpen(false);requestLock(setNotice);}}>继续操控</button>
            {onFullscreen&&<button className="pilot-act-fullscreen" onClick={onFullscreen} title={fullscreen?'退出全屏 (F / Esc)':'全屏观战 (F)'}>{fullscreen?<Minimize2 size={15}/>:<Maximize2 size={15}/>}{fullscreen?'退出全屏':'全屏'}</button>}
            {!online&&onPause&&<button className="pilot-act-pause" onClick={onPause}>{paused?'继续比赛':'暂停比赛'}</button>}
            <button className="pilot-act-exit" onClick={()=>void release()}><LogOut size={15}/>{online?'交还策略托管':'退出驾驶'}</button>
          </div>
          <dl className="pilot-readouts">
            <div><dt>速度</dt><dd><b className="num">{Math.hypot(piloted.vx,piloted.vy).toFixed(1)}</b> m/s</dd></div>
            <div><dt>驱动功率</dt><dd><b className="num">{Math.round(piloted.power_w??0)}</b> / {Math.round(piloted.power_limit||0)} W</dd></div>
            {legsFor&&<div><dt>腿长</dt><dd><b className="num">{(piloted.legs?.[0]??0).toFixed(2)}</b> m</dd></div>}
            <div><dt>金币</dt><dd className="coin"><b className="num">{Math.round(gold)}</b></dd></div>
            <div><dt>位置</dt><dd>{shopHere?'补给区':'野外'}</dd></div>
            <div className="pilot-modules" aria-label="机器人系统状态"><dt>系统</dt><dd>{moduleStates(piloted,teamLauncherUnlocked).map(([name,on])=><span key={name} className={on?'is-on':'is-off'} title={on?'正常':'离线'}>{name}<span className="sr">{on?'正常':'离线'}</span></span>)}</dd></div>
          </dl>
          <h3>按键</h3>
          <dl className="pilot-keylist">{keyRows.map(([,key,label])=><div key={key}><dt><kbd>{key}</kbd></dt><dd>{label}</dd></div>)}</dl>
        </div>
      </div>}
    </>}
    {posturePanel&&<>
      <div className="pilot-backdrop" onClick={()=>setPosturePanel(false)}/>
      <div className={`pilot-panel sheet pilot-posture ${piloted?.team??''}`} role="dialog" aria-label="更换哨兵姿态">
        <Head title="哨兵姿态" note="切换后冷却 5 秒，每种姿态可强化 15 秒。" close="关闭姿态面板" onClose={()=>setPosturePanel(false)}/>
        <div className="sheet-body">{!sentry
          ?<p className="pilot-hints">只有全自动哨兵可以切换姿态。</p>
          :<div className="pilot-posture-options">
            {POSTURE_OPTIONS.map(({id,name,desc,Icon})=><button key={id} className="bars" aria-pressed={piloted?.posture===id} onClick={()=>choosePosture(id)}>
              <Icon size={20} aria-hidden="true"/>
              <b>{name}</b>
              <small>{piloted?.posture===id?(piloted.posture_enhanced?'当前，强化中':'当前'):desc}</small>
            </button>)}
          </div>}</div>
      </div>
    </>}
    {assembly&&<>
      <div className="pilot-backdrop" onClick={closeAssembly}/>
      <div className="pilot-panel sheet pilot-assembly" role="dialog" aria-label="选择装配难度">
        <Head title="装配能量单元" note={piloted?`携带 ${unitsOnBoard(piloted)} 个能量单元${piloted.unit_pickup?.stage==='carrying'?'，其中 1 个在夹爪上':''}`:'还没有接管机器人'} close="关闭装配" onClose={closeAssembly}/>
        {!piloted||piloted.role!=='heavy'
          ?<div className="sheet-body"><p className="pilot-hints">只有重装机器人执行兑矿装配。</p></div>
          :<><div className="sheet-body">
            {coreFailed&&<p className="note bad">{failText}</p>}
            {unitsOnBoard(piloted)<1?<p className="note warn">没有携带能量单元：先开到己方矿区，按住 I 夹取。</p>
              :!atAssembly&&<p className="note warn">不在己方装配区：开到场地中央的兑矿台再下达装配。</p>}
            {coreState&&['moving','inserting','buffered'].includes(coreState.stage)&&<p className="note ok">{coreState.difficulty} 级装配进行中：{coreState.operation??'操作中'}。机械臂会自动完成余下步骤。</p>}
            {coreState?.stage==='complete'&&reinit>0&&<p className="note">装配已完成，核心还需 {reinit.toFixed(1)} 秒重新初始化。</p>}
            {coreState?.difficulty_locked&&coreHeld>0&&<p className="note">核心内已有 {coreHeld} 个能量单元，难度暂时不能更改。</p>}
            <div className="pilot-assembly-levels rows" role="group" aria-label="装配难度">
              {assemblyLevels.map(({level,ready,reason,first})=><button key={level} className={ready?'ready':''} disabled={!ready} onClick={()=>orderAssembly(level)} title={`首次：${rewards[level][0]}。再次：${rewards[level][1]}`}>
                <b className="num">{level}</b><span><span className="sr">{level} 级，</span>{atAssembly&&<strong>{reason}</strong>}<small>{first?'首次':'再次'}：{rewards[level][first?0:1]}</small></span>
              </button>)}
            </div>
            <details className="pilot-rules"><summary>装配规则</summary>
              <p>每一级都要先完成上一级。1 到 3 级用 1 个能量单元，4 级用 2 个，本场只能完成一次。装配区内的重装机器人处于无敌状态。</p>
              <p>{launcherNote}。</p></details>
          </div>
          <div className="sheet-foot">
            {!coreFailed&&['moving','inserting','buffered'].includes(coreState?.stage??'')&&coreHeld>0&&<button onClick={orderExtract} title="装配立即判负">取回能量单元，放弃装配</button>}
            {coreFailed&&coreHeld>0&&<button onClick={confirmCancel}>立刻回收能量单元</button>}
            {storePrices&&inSupply(piloted,frame)&&<button onClick={openLocalStore}>购买 {storeKind} 弹药</button>}
            <button onClick={closeAssembly}>关闭</button>
          </div></>}
      </div>
    </>}
    {store&&<>
      <div className="pilot-backdrop" onClick={closeStore}/>
      <div className="pilot-panel sheet pilot-store" role="dialog" aria-label={store.tab==='ammo'?`${storeKind??''} 弹丸补给面板`:'远程补给'}>
        <Head title={store.mode==='local'?`购买 ${storeKind??''} 弹药`:'远程补给'} note={store.mode==='local'?'补给区价格，立即到账。':'下单 6 秒后送达。'} close="关闭购买" onClose={closeStore}/>
        {!piloted?<div className="sheet-body"><p className="pilot-hints">请先接管一台机器人。</p></div>:<>
          <div className="sheet-body">
          {store.mode==='remote'&&<div className="seg" role="group" aria-label="远程项目">
            <button className={`bars ${piloted.team} ${store.tab==='ammo'?'active':''}`} aria-pressed={store.tab==='ammo'} disabled={!storePrices} onClick={()=>setStore(s=>s?{...s,tab:'ammo',amount:0}:s)}>{storeKind??''} 弹药</button>
            <button className={`bars ${piloted.team} ${store.tab==='heal'?'active':''}`} aria-pressed={store.tab==='heal'} onClick={()=>setStore(s=>s?{...s,tab:'heal'}:s)}>血量</button>
          </div>}
          {store.tab==='ammo'
            ?(storePrices?<>
              <div className="pilot-ammo-stepper" role="group" aria-label="兑换数量">
                {[...ammoSteps].reverse().map(step=><button key={'m'+step} className="num" disabled={storeAmount-step<0} onClick={()=>adjustStore(-step)}>-{step}</button>)}
                <output className="num" aria-live="polite">{storeAmount}</output>
                {ammoSteps.map(step=><button key={'p'+step} className="num" disabled={storeAmount+step>storeMax} onClick={()=>adjustStore(step)}>+{step}</button>)}
              </div>
              <dl className="pilot-bill">
                <div><dt>弹量</dt><dd><b className="num">{Math.floor(piloted.ammo)}</b>{storeAmount>0&&<> → <b className="num">{Math.floor(piloted.ammo)+storeAmount}</b></>} 发</dd></div>
                <div><dt>费用</dt><dd><b className="num coin">{storeCost}</b> 金币，现有 <b className="num">{Math.round(gold)}</b></dd></div>
                <div><dt>单价</dt><dd><b className="num">{storeRule?.batch}</b> 发 <b className="num">{storeRule?.cost}</b> 金币</dd></div>
                <div><dt>本局额度</dt><dd>还剩 <b className="num">{storeLeft}</b> / {storeRule?.cap} 发</dd></div>
              </dl>
              {store.mode==='local'&&!inSupply(piloted,frame)&&<p className="note warn">已离开补给点，回到补给区或完全控制的前哨站再下单。</p>}
              {storeCost>gold&&<p className="note warn">金币不足。</p>}
              {store.mode==='remote'&&disengage>0&&<p className="note warn">脱离交战满 6 秒才能下单，还要 {Math.ceil(disengage)} 秒。</p>}
            </>:<p className="pilot-hints">正在读取规则价格…</p>)
            :<>
              <dl className="pilot-bill">
                <div><dt>恢复</dt><dd>血量上限的 <b className="num">60%</b></dd></div>
                <div><dt>费用</dt><dd><b className="num coin">{healCost}</b> 金币，现有 <b className="num">{Math.round(gold)}</b></dd></div>
              </dl>
              <p className="pilot-hints" title="50 + ROUNDUP(已进行秒数 ÷ 60 × 20)">次数不限，费用随比赛时间上涨。送达前阵亡则兑换失效，金币不退。</p>
              {disengage>0&&<p className="note warn">脱离交战满 6 秒才能兑换，还要 {Math.ceil(disengage)} 秒。</p>}
            </>}
          </div>
          <div className="sheet-foot"><button onClick={closeStore}>取消</button><button className="pilot-ammo-confirm solid" onClick={confirmStore} disabled={store.tab==='ammo'
            ?(storeAmount<=0||storeAmount>storeMax||storeCost>gold||(store.mode==='local'?!inSupply(piloted,frame):disengage>0))
            :(disengage>0||gold<healCost||dead)}>{store.tab==='ammo'?(storeAmount>0?`购买 ${storeAmount} 发`:'购买'):'兑换血量'}</button></div>
        </>}
      </div>
    </>}
    {/* The robot the pilot just clicked, with its numbers, before the camera moves into the cockpit. */}
    {linkRobot&&<LinkConfirm robot={linkRobot} hardware={frame.robot_models?.[String(linkRobot.model_slot??linkRobot.slot)]} image={linkImage} onConfirm={()=>engage(linkRobot.id)} onCancel={()=>onLinkPick?.(null)}/>}
  </>;
}
