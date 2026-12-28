import {FortressWarning} from './FortressWarning';
import {Component,Suspense,memo,useCallback,useEffect,useLayoutEffect,useMemo,useRef,type MutableRefObject,type ReactNode} from 'react';
import {Canvas,useFrame,useThree,type ThreeEvent} from '@react-three/fiber';
import {OrbitControls,useGLTF} from '@react-three/drei';

import {CanvasHtml,CanvasLoading} from './CanvasLoading';
import * as THREE from 'three';
import type {CameraMode,Drone,Frame,RenderFeed,Robot,TeamId} from './types';
import {frameSeason,is42} from './types';
import {introMotion,introRollLimit,introArm,introDrone,introStunt,demoRig,type IntroSegment} from './intro';
import {Showcase,ToolProjection,introCamera,shotProgress} from './Showcase';
import type {FieldPlan} from './tactics';
import {TEAM_COLORS} from './types';
import {terrainHeight} from './terrain';
import {WheelContacts} from './wheelContacts';
import {fitFieldPaint} from './fieldPaint';
import {CoreStrut,type StrutHandle} from './CoreStrut';
import {Effects,pulse} from './effects';
import {CombatText,MechanismHud,PickupHud,RobotHud,RuneBoard,RuneBurst,StructureHud,alignBillboards} from './hud';
import {HalfBrief,type HalfBriefData} from './pilot';
import {cloneForTeam,LED_COLORS,SHELL} from './teamMaterials';
import {Venue} from './venue';
import type {ArenaAudio} from './media';
import {FPV_EYE_LIFT,dampFactor,displayRate,feedAlpha,robotWorld,sampleFeed} from './world';
import {fpvResolutionScale} from './logistics';
import {createShakeState,shakeOf,type ShakeState} from './cockpitMotion';
import {lobScope,pilotAim} from './scope';
import {useSightRenderer,SightRig} from './sight';
import {wheelRig,armRig,poseArm,gunRig,poseGun,applyArmorNumber} from './robotRig';
import {runeActive,runeArmLight,runePanel} from './runeLights';
import {useRobotScene} from './customModels';
import {batchStaticStructure} from './rigidMeshes';
import {createRobotLod,robotLodStats} from './robotLod';
import {qualityPresets,useRenderQuality} from './renderQuality';
import {releaseSceneBuffers,warmScene} from './sceneWarmup';
import {bakeFieldShadows} from './fieldShadows';
import {arenaReflections,courtSurface,courtTexture} from './fieldSurfaces';

type Controls=React.ElementRef<typeof OrbitControls>;
// Pre-match picker framing: a 45-degree oblique view of the whole field to choose a half, then the
// same angle over that team's start area to choose a chassis.
export type PickView={stage:'side'|'robot';team?:TeamId};
// Default framing of the rulebook broadcast: elevated over the long side, field below the scoreboard.
// Every preset eye is 15 % higher than the previous framing: the field reads better from above.
const BROADCAST_EYE:[number,number,number]=[0,20.5,21.3],BROADCAST_TARGET:[number,number,number]=[0,0,-1.2];
// Broadcast uses the 42° lens of the rulebook stream; a pilot gets a 64° field of view
// (80° read as too wide: the field edge pulled the eye off the crosshair).
const BROADCAST_FOV=42,FPV_FOV=64;
// A spectator's eye eases toward the engine turret at up to this rate (rad/s). A pilot's eye takes
// the engine gimbal angle directly, matching the barrel model frame for frame. 9.6 is the old 8 +
// 20 %, so the observer camera keeps a tighter line on the gun without any extra frame cost.
const EYE_RATE=9.6;
// Ceilings are 15 % higher too: the broadcast preset and the first-person eye both look down on
// the field from further up.
const CINEMATIC_EYE=27.6,FOLLOW_EYE=4.4;
// Distance of the 45-degree side-picker eye: it fits the arena on whichever axis is tighter, so no
// window shape crops the field.
const SIDE_PICK_ELEVATION=45;
// Picker camera easing (1/s): the eye and its look target settle at slightly different rates so a big
// move (side overview → start cluster) reads as a swoop with the field staying framed, never a cut.
const PICK_EASE_POS=3.2,PICK_EASE_LOOK=4.2;
// The overhead camera leaves the top of the canvas to the broadcast plates: the field is framed at
// 80 % of the size that would just fit, so its far edge never sits under them.
const TOP_SCAN_SCALE=.8;
function sidePickDistance(halfW:number,halfH:number,fovDeg:number,aspect:number){
  const vFov=THREE.MathUtils.degToRad(fovDeg),hFov=2*Math.atan(Math.tan(vFov/2)*Math.max(.2,aspect));
  return Math.max((halfH*1.26)/Math.tan(vFov/2),(halfW*1.06)/Math.tan(hFov/2));
}
// A 2027 heavy robot rides its arm instead of a barrel until the launcher is fitted. The barrel line
// sits at the top of the hull and put the eye a metre up, which read as far too high for an arm view,
// so the arm view is a low camera just ahead of the arm mast: it looks over the reach with the gripper
// at the edge of the frame instead of staring into the tower it is mounted on.
const ARM_EYE_M=0.5,ARM_EYE_FORWARD=.15;
// The boom the working heavy is watched from: the model publishes the lift's world pivot and its reach
// axis every frame, so the view turns with the big arm and is never steered by the wrist or the jaws.
const ARM_BOOM_LOOK=3.2;
// Work camera: while the heavy's arm is mining or feeding a core, the driver watches the machine from
// behind its shoulder instead of from inside it — the gripper's relation to the core is the thing
// being judged, and that is impossible to read from the arm's own eye.
// The chase camera the 跟随 mode and the heavy's mining/feeding view share: this far behind the
// chassis heading, this high above the point of interest.
const FOLLOW_BACK=4;
// Drones are a fraction of a chassis: the chase eye sits closer and lower so the small body fills
// the frame instead of reading as a dot under a broadcast-wide shot.
const DRONE_FOLLOW_BACK=1.7,DRONE_FOLLOW_EYE=.9;
// Yaw of an engine body quaternion ([i,j,k,w], Z up), used when a drone is slow enough that its
// velocity says nothing about where its nose points.
const droneYaw=(q?:number[])=>{
  if(!q||q.length<4)return 0;
  const [x,y,z,w]=q;
  return Math.atan2(2*(w*z+x*y),1-2*(y*y+z*z));
};
// The drone a hangar's follow camera rides: the one already airborne, else the next best body.
const leadDrone=(r?:Robot|null)=>r?.drones?.find(d=>d.state==='flying')??r?.drones?.find(d=>d.state==='docked')??r?.drones?.find(d=>d.state==='down')??r?.drones?.[0]??null;
const droneHangar=(id:string)=>/-d\d+$/.test(id)?id.slice(0,id.lastIndexOf('-d')):null;
function droneOnField(frame:Frame,id:string){
  for(const robot of frame.robots){
    const drone=robot.drones?.find(d=>d.id===id);
    if(drone)return {robot,drone};
  }
  return null;
}
const workEyeAt=new THREE.Vector3();
// Shared up axis for `setFromUnitVectors`, which only reads its arguments: the rune rigs rebuild
// their beams every frame, so allocating a fresh one there was pure garbage.
const Y_UP=new THREE.Vector3(0,1,0);
// A camera change eases over this long, so switching first person → follow → broadcast reads as one
// move instead of a cut.
const TRANSITION_S=.5;
const armBooms=new Map<string,{at:THREE.Vector3;dir:THREE.Vector3}>();
// A stable initial backing store. Subsequent changes are owned by Director.
const INITIAL_DPR=Math.round(qualityPresets.balanced.dpr*32)/32;
// Adaptive resolution trades pixels for frames only when frames are genuinely too slow: below this
// frame time the field keeps its full device-pixel-ratio cap, and a step down never goes past
// `SLOW_FLOOR` of that cap. The thresholds are absolute wall-clock times so they mean the same on a
// 60 Hz and a 240 Hz panel.
const SLOW_FRAME_S=1/45,FAST_FRAME_S=1/70,SLOW_FLOOR=.75;
// Zone tints are read every frame; parsing the palette strings there would be pure churn.
const ZONE_TINTS={red:new THREE.Color(TEAM_COLORS.red),blue:new THREE.Color(TEAM_COLORS.blue),neutral:new THREE.Color('#d4b57c')};
const point=(r:{x:number;y:number;z?:number},h=0,width=28,height=15)=>new THREE.Vector3(r.x-width/2,(r.z||0)+h,r.y-height/2);
// Shortest signed difference between two wrapped yaw angles.
const yawDelta=(from:number,to:number)=>{const d=(to-from+Math.PI)%(Math.PI*2);return (d<0?d+Math.PI*2:d)-Math.PI;};
// The barrel's world yaw and pitch. The engine reports the gimbal angles in the hull frame, so a
// camera that used them directly would disagree with the barrel whenever the chassis sat on a
// ramp, climbed a step or tipped. Carrying the local angles through the hull attitude keeps the
// first-person lens exactly on the bore line.
// Two results are needed per frame (this sample and the previous one), so the answer is written into
// one of two slots instead of handed back as a fresh object: this runs on every rendered frame.
const barrelSlots=[{yaw:0,pitch:0},{yaw:0,pitch:0}];
const barrelView=(r:Robot,slot=0)=>{
  const out=barrelSlots[slot];
  out.yaw=r.aim??r.heading??0;out.pitch=r.pitch??0;
  const q=r.quaternion;
  if(!q||q.length!==4)return out;
  const localYaw=(r.aim??r.heading??0)-(r.heading??0),pitch=r.pitch??0,cos=Math.cos(pitch);
  const vx=Math.cos(localYaw)*cos,vy=Math.sin(localYaw)*cos,vz=Math.sin(pitch);
  const [qx,qy,qz,qw]=q;
  const tx=2*(qy*vz-qz*vy),ty=2*(qz*vx-qx*vz),tz=2*(qx*vy-qy*vx);
  const x=vx+qw*tx+qy*tz-qz*ty,y=vy+qw*ty+qz*tx-qx*tz,z=vz+qw*tz+qx*ty-qy*tx;
  out.yaw=Math.atan2(y,x);out.pitch=Math.asin(Math.max(-1,Math.min(1,z)));
  return out;
};
const colors={red:new THREE.Color(LED_COLORS.red),blue:new THREE.Color(LED_COLORS.blue)},WHITE=new THREE.Color('#ffffff');
const toHeight=(frame:Frame,x:number,y:number)=>terrainHeight(frame.arena,x,y);
// The diagnostics record republished every frame (see the `arenaMotion` publisher in the director).
const arenaMotion={alpha:1,age:0,pace:null as number|null,aimYaw:0,aimPitch:0,corrYaw:0,cmdYaw:0,mode:'',
  steerRuns:0,steerStep:0,frameNo:0,frame:null as import('./types').Frame|null};

// Structures are static scenery with a few named hinges, so they are merged by material as soon as
// they are cloned: the field and the two bases are most of the draw calls in a broadcast frame.
// The field map is left as loaded: its materials are restyled by name and carry baked contact shadows per material.
// Picked-up energy units are scenery too, and forty tiny parts each; they merge but keep their shadows.
const STRUCTURE_ASSET=/^\/assets\/(?:base-|outpost-|tech-core-|rune-)/,PROP_ASSET=/^\/assets\/energy-unit-/;
function useAsset(url:string,team?:TeamId){
  const scene=useRobotScene(url);
  const asset=useMemo(()=>{const clone=cloneForTeam(scene,team);
    if(STRUCTURE_ASSET.test(url)){
      const base=url.endsWith('/base-2027.glb');
      const batch=batchStaticStructure(clone,{trimShadows:!base});
      if(base)batch.traverse(o=>{
        if(!(o instanceof THREE.Mesh))return;
        // Only the body and leaves cast. The labels, seams and fasteners stay in their batches.
        if((o.geometry.boundingSphere?.radius??0)<.33)o.castShadow=false;
        const m=o.material as THREE.MeshStandardMaterial;
        if(m.name?.startsWith('TeamGlowBase')){
          m.toneMapped=false;
          m.color.set('#080910');m.emissive.set(team==='blue'?'#0c55ff':'#ff0411');
        }else if(m.name?.startsWith('DartGuideGreen')){
          m.toneMapped=false;m.color.set('#051009');m.emissive.set('#11ff42');m.emissiveIntensity=1.25;
        }
      });
      return batch;
    }
    if(PROP_ASSET.test(url))return batchStaticStructure(clone,{trimShadows:false});
    return clone;},[scene,team,url]),gl=useThree(state=>state.gl);
  // A newly loaded caster also invalidates the cached shadow while paused.
  useEffect(()=>{gl.shadowMap.needsUpdate=true;},[gl,asset]);
  return asset;
}

function useVehicleDetail(asset:THREE.Object3D,url:string,group:React.RefObject<THREE.Group|null>){
  const lod=useMemo(()=>createRobotLod(asset,url),[asset,url]);
  const {lodScale}=qualityPresets[useRenderQuality()];
  useEffect(()=>lod.mount(),[lod]);
  // Run after Director has positioned the lens, before the render at priority 1.
  useFrame(({camera,size,gl})=>{
    if(group.current?.visible)lod.update(camera,group.current.position,lodScale>0,size.height*gl.getPixelRatio(),lodScale);
  },.5);
}

function RobotModel({id,role,team,url,feed,selected,onSelect,hidden,hover,pick,onPick,shot}:{shot?:IntroShot|null;id:string;role:string;team:TeamId;url:string;feed:MutableRefObject<RenderFeed>;selected:string;onSelect:(id:string)=>void;hidden?:boolean;hover?:MutableRefObject<string|null>;pick?:boolean;onPick?:(id:string)=>void}){
  const asset=useAsset(url,team),group=useRef<THREE.Group>(null),body=asset.getObjectByName('Chassis');
  useVehicleDetail(asset,url,group);
  const gun=useMemo(()=>gunRig(asset),[asset]),turret=gun.turret;
  const poseNow=useMemo(()=>new THREE.Quaternion(),[]),poseOld=useMemo(()=>new THREE.Quaternion(),[]),posePos=useMemo(()=>new THREE.Vector3(),[]);
  useEffect(()=>applyArmorNumber(asset,id.slice(id.lastIndexOf('-')+1)),[asset,id]);
  useEffect(()=>()=>{armBooms.delete(id);},[id]);
  const shoulder=asset.getObjectByName('ArmShoulder'),forearm=asset.getObjectByName('ArmForearm');
  const arms=useMemo(()=>[armRig(asset),armRig(asset,'Aux_')],[asset]);
  const joints=useMemo(()=>[new Array<number>(7),new Array<number>(7)],[asset]);
  const toolFrame=useMemo(()=>new THREE.Matrix4(),[]);
  // Scratch vectors for the boom the first-person arm view follows.
  const boomAt=useMemo(()=>new THREE.Vector3(),[]),boomDir=useMemo(()=>new THREE.Vector3(),[]),boomQuat=useMemo(()=>new THREE.Quaternion(),[]);
  const suspension=useMemo(()=>wheelRig(asset),[asset]);
  const roll=useRef({key:'',limit:0,previous:0,side:0});
  const rotorAngle=useRef(0);
  const {wheels:wheelNodes}=suspension;
  const contacts=useMemo(()=>wheelNodes.length?new WheelContacts(wheelNodes):null,[wheelNodes]);
  useEffect(()=>()=>{contacts?.dispose();},[contacts]);
  const carried=[asset.getObjectByName('CarriedUnit_0'),asset.getObjectByName('CarriedUnit_1')];
  const heldUnit=useRef<THREE.Group>(null),unitAsset=useAsset('/assets/energy-unit-ch4.glb');
  const rotorNodes=useMemo(()=>{const nodes:THREE.Object3D[]=[];asset.traverse(o=>{if(o.name.startsWith('Rotor_')&&!(o instanceof THREE.Mesh))nodes.push(o);});return nodes;},[asset]);
  const ring=useRef<THREE.Mesh>(null),shield=useRef<THREE.Mesh>(null),pickRing=useRef<THREE.Mesh>(null);const lastPosition=useRef(new THREE.Vector3());
  const deadShade=useRef<boolean|null>(null);
  const materials=useMemo(()=>{const list:THREE.Material[]=[];asset.traverse(o=>{if(o instanceof THREE.Mesh)list.push(...(Array.isArray(o.material)?o.material:[o.material]));});return list;},[asset]);
  const glows=useMemo(()=>materials.filter((m):m is THREE.MeshStandardMaterial=>m instanceof THREE.MeshStandardMaterial&&m.name.startsWith('TeamGlow')).map(m=>({m,emissive:m.emissive.clone(),intensity:m.emissiveIntensity})),[materials]);
  // RMUC 2027 heavy robots: the modular 42 mm launcher appears once it is fitted at the workbench.
  const launcherModule=asset.getObjectByName('LauncherModule');
  useFrame(({clock},dt)=>{
    const f=feed.current.frame;
    if(!group.current)return;
    const r=f?.robots.find(r=>r.id===id);
    // The initial roster includes enemy assets. A filtered snapshot can omit those bodies.
    if(!f||!r){group.current.visible=false;return;}
    const physicalAlive=r.role==='aerial'||r.alive;
    const old=feed.current.previous?.robots.find(r=>r.id===id)||r;
    const alpha=feedAlpha(feed.current);
    // Same velocity-continuous sampler the first-person eye uses, so the hull under a pilot's lens
    // cannot drift away from the camera by the difference between a straight line and the real path.
    robotWorld(feed.current,r,alpha,posePos);group.current.position.copy(posePos);
    if(r.quaternion){const a=r.quaternion,b=old.quaternion||a;poseNow.set(-a[0],-a[2],-a[1],a[3]);poseOld.set(-b[0],-b[2],-b[1],b[3]);group.current.quaternion.copy(poseOld.slerp(poseNow,alpha));}else group.current.rotation.y=-r.heading;
    // Turret and gun are posed with the same interpolation the first-person eye uses, so the view
    // and the barrel hold an identical yaw and pitch on every rendered frame.
    const hardware=f.robot_models?.[String(r.model_slot??r.slot)];
    const progressInShot=shot?shotProgress(shot):0;
    const pose=shot?introMotion(shot.segment,progressInShot,shot.length,r):null;
    const rollState=roll.current;
    const rigKind=pose&&shot?.segment.kind==='robot'?demoRig(r,hardware):null;
    const stunt=rigKind&&shot?introStunt(progressInShot,shot.length,rigKind):null;
    let advance=0,side=0;
    if(pose&&shot){
      if(shot.key!==rollState.key){
        rollState.key=shot.key;
        rollState.limit=shot.segment.kind==='robot'?introRollLimit(f,r):0;
      }
      advance=pose.advance-(stunt?.recoil??0);
      side=stunt?.lateral??0;
      const distance=Math.hypot(advance,side);
      if(distance>rollState.limit){advance*=rollState.limit/distance;side*=rollState.limit/distance;}
      if(advance||side){
        const dx=advance*Math.cos(r.heading)-side*Math.sin(r.heading);
        const dy=advance*Math.sin(r.heading)+side*Math.cos(r.heading);
        const dz=terrainHeight(f.arena,r.x+dx,r.y+dy)-terrainHeight(f.arena,r.x,r.y);
        if(Math.abs(dz)<.012){
          group.current.position.x+=dx;
          group.current.position.z+=dy;
          group.current.position.y+=dz;
        }else advance=side=0;
      }
      group.current.position.y+=pose.hover+(stunt?.height??0)+(stunt?.stride??0);
    }else rollState.key='';
    // Never extrapolate a mechanical stop. The body can still extrapolate using
    // its velocity, independently of the telescoping and constrained joints.
    const u=Math.min(alpha,1),lerp=(a:number,b:number)=>a+(b-a)*u;
    const lastYaw=(old.aim??old.heading??0)-(old.heading??0);
    const yaw=(r.aim??r.heading??0)-(r.heading??0);
    const fold=(unit:Robot)=>unit.transform_allowed?(unit.transform_progress??0):unit.crouched?1:0;
    const progress=lerp(fold(old),fold(r));
    const drop=hardware&&r.muzzle_height_m!==undefined?
      hardware.muzzle_z_m-lerp(old.muzzle_height_m??r.muzzle_height_m,r.muzzle_height_m):progress*.265;
    const pitch=lerp(old.pitch??0,r.pitch??0);
    const room=Math.max(0,(hardware?.pitch_limits_rad?.[1]??.6)-pitch);
    const deploy=rigKind==='hero'?(stunt?.pulse??0)*.28:0;
    poseGun(gun,lastYaw+yawDelta(lastYaw,yaw)*u+(pose?.yaw??0),
      pitch+Math.min(room,(pose?.elevation??0)+deploy),drop,progress);
    if(launcherModule)launcherModule.visible=r.launcher==='fitted'||r.launcher==='installed';
    const twoWheel=wheelNodes.length===2;
    const travel=lastPosition.current.distanceTo(posePos);
    for(const [i,node] of wheelNodes.entries()){
      const k=twoWheel?1-i:i^1,radius=hardware?.wheel_radius_m??.08;
      // Undo the exact presentation offset even on a hard skip or a seek.
      if(advance!==rollState.previous||side!==rollState.side){
        const direction=rigKind==='swerve'?1:((i===0||i===3)?1:-1);
        node.rotation.z-=(advance-rollState.previous+direction*(side-rollState.side))/radius;
      }
      // WheelContacts applies measured wheel angles together with the leg pose.
      if(!shot&&!(twoWheel&&r.wheel_angles)&&travel<1&&!feed.current.paused)node.rotation.z-=r.wheel_angular_velocity?
        r.wheel_angular_velocity[k]*dt:travel/radius;
    }
    rollState.previous=advance;rollState.side=side;
    lastPosition.current.copy(posePos);
    group.current.scale.setScalar(pick&&hover?.current===id?1.035:1);
    contacts?.update(f,r,old,u,suspension,stunt,rigKind==='swerve');
    arms.forEach((arm,i)=>{
      const spec=i?hardware?.arm2:hardware?.arm;
      if(!arm||!spec)return;
      const now=(i?r.arm2_joints:r.arm_joints)??spec.stowed;
      const was=(i?old.arm2_joints:old.arm_joints)??now;
      for(let k=0;k<7;k++)joints[i][k]=lerp(was[k],now[k]);
      if(pose&&(!launcherModule||!launcherModule.visible)){
        const reach=stunt?.lift??0;
        introArm(joints[i],spec,pose.lift+.63*reach,pose.wrist+reach*(i?-.86:1),reach);
      }
      poseArm(arm,spec,joints[i]);
    });
    // Publish the boom once the arm is posed: the lift's world pivot and its reach axis (model +x is
    // the direction the reach extends). Only the chassis a pilot sits in needs it, so the extra world
    // matrix update stays on one robot per frame, and the published copy is eased like the view.
    const boom=arms[0];
    if(boom&&hidden&&role==='heavy'){
      // These queries update the lift and its parent chain. The rest of the
      // chassis is updated by the renderer after all joints have been posed.
      boom.lift.getWorldPosition(boomAt);
      boom.lift.getWorldQuaternion(boomQuat);
      boomDir.set(1,0,0).applyQuaternion(boomQuat).normalize();
      const known=armBooms.get(id);
      if(!known)armBooms.set(id,{at:boomAt.clone(),dir:boomDir.clone()});
      else{
        known.at.lerp(boomAt,dampFactor(14,dt));
        known.dir.lerp(boomDir,dampFactor(10,dt)).normalize();
      }
    }
    if(rotorNodes.length){
      const angle=pose&&shot?2*Math.PI*Math.round(4*shot.length)*progressInShot:0;
      const drive=!shot&&!feed.current.paused&&(r.motor_power_w??(r.z>.5?1000:0))>100?dt*90:0;
      for(const node of rotorNodes)node.rotation.y+=(angle-rotorAngle.current+drive)*(node.userData.spin_sign??1);
      rotorAngle.current=angle;
    }
    if(body&&!r.quaternion){body.rotation.z=physicalAlive?Math.sin(clock.elapsedTime*8+r.slot)*.006:-.08;body.position.y=physicalAlive?Math.min(.025,r.vx*r.vx*.001):-.08;}
    if(shoulder)shoulder.rotation.z=(r.arm_extension||0)*.72;
    if(forearm)forearm.rotation.z=(r.arm_extension||0)*2.47;
    if(heldUnit.current){
      const second=r.unit_pickup?.arm===1,hand=arms[second?1:0]?.roll;
      const spec=second?hardware?.arm2:hardware?.arm;
      heldUnit.current.visible=!!(r.unit_pickup?.held&&r.unit_pickup.stage!=='stowing'&&r.alive&&hand&&spec);
      if(heldUnit.current.visible&&hand&&spec){
        // Pose the carried unit in the same interpolated wrist frame as its
        // fingers. A world-space tip from the next tick would lead the arm.
        hand.updateWorldMatrix(true,false);
        toolFrame.copy(group.current.matrixWorld).invert().multiply(hand.matrixWorld);
        heldUnit.current.position.set(spec.tool_length_m,0,0).applyMatrix4(toolFrame);
        heldUnit.current.quaternion.setFromRotationMatrix(toolFrame);
      }
    }
    // The transfer seats the unit in the bay before the empty gripper folds.
    // It becomes available to the rules only when the stow dwell completes.
    const loaded=r.carried_units+Number(r.unit_pickup?.stage==='stowing'&&!!r.unit_pickup.held);
    carried.forEach((node,i)=>{if(node)node.visible=i<loaded;});
    // Wrecks stay on the field as physical obstacles: dimmed, lamps off. The alpha is written only
    // when the chassis actually dies or revives — assigning it every frame dirties the whole
    // material list for no reason.
    if(deadShade.current!==!physicalAlive){deadShade.current=!physicalAlive;for(const m of materials){if(m.transparent===physicalAlive){m.transparent=!physicalAlive;m.needsUpdate=true;}m.opacity=physicalAlive?1:.62;}}
    // Team light bars breathe slightly and flare on a hit, so they read as running hardware
    // rather than a flat painted stripe.
    const hit=pulse(id,.18),breathe=1+.16*Math.sin(clock.elapsedTime*5.5+id.length);
    for(const g of glows){g.m.emissive.copy(g.emissive).lerp(WHITE,hit*.7);g.m.emissiveIntensity=r.alive||r.role==='aerial'?g.intensity*breathe*(1+hit*3):g.intensity*.08;}
    if(ring.current){ring.current.visible=selected===id&&!hidden;ring.current.rotation.z=clock.elapsedTime*.2;}
    // Pre-match picker: the chassis under the pointer lifts slightly and wears a pulsing team
    // ring, so approaching a robot on the field reads as "this one is selectable".
    if(pickRing.current){
      const lit=pick&&hover?.current===id;
      pickRing.current.visible=!!lit;
      if(lit){const s=1+.06*Math.sin(clock.elapsedTime*6);pickRing.current.scale.setScalar(s);}
    }
    if(shield.current){shield.current.visible=r.alive&&r.shield>0&&!hidden;const material=shield.current.material as THREE.MeshBasicMaterial;material.opacity=.08+Math.sin(clock.elapsedTime*8)*.025;}
    // The first-person eye sits in the gimbal, so the turret and its barrel are dropped while the
    // robot is driven from inside; the hull stays on screen, which is what a pilot expects to see
    // when they look down at their own chassis.
    if(turret)turret.visible=!hidden;
    group.current.visible=true;
  });
  // While the picker is up the click belongs to `PickProbe`: it resolves the chassis nearest the
  // pointer, which is exactly the one highlighted. Raycasting here as well would hand the pick to a
  // different chassis than the one lit up for anything standing in front of another.
  const pick_=(e:ThreeEvent<PointerEvent>)=>{e.stopPropagation();document.body.dataset.lastPick=id;if(!pick)onSelect(id);};
  return <group ref={group} name={'robot:'+id} onPointerDown={pick_}>
    <primitive object={asset}/>
    {contacts&&<primitive object={contacts}/>}
    {shot?.segment.kind==='robot'&&shot.segment.id===id&&<>
      {gun.pitch&&(role==='sentry'||role==='hero')&&<ToolProjection shot={shot} target={gun.pitch}
        team={team} grip={false} reach={feed.current.frame?.robots.find(r=>r.id===id)?.muzzle_reach_m??.22}/>}
      {arms.map((arm,i)=>{
        const bot=feed.current.frame?.robots.find(r=>r.id===id);
        const hw=bot&&feed.current.frame?.robot_models?.[String(bot.model_slot??bot.slot)];
        const spec=i?hw?.arm2:hw?.arm;
        return arm&&spec?<ToolProjection key={i} shot={shot} target={arm.roll} team={team} grip reach={spec.tool_length_m}/>:null;
      })}
    </>}
    {(role==='engineer'||role==='heavy')&&<><group ref={heldUnit} visible={false}>
      <primitive object={unitAsset} rotation={[0,0,-Math.PI/2]}/>
    </group><PickupHud id={id} feed={feed}/></>}
    <mesh ref={ring} rotation={[-Math.PI/2,0,0]} position={[0,.024,0]} visible={selected===id}><ringGeometry args={[.75,.79,48]}/><meshBasicMaterial color="#f4f2ed" transparent opacity={.9} side={THREE.DoubleSide}/></mesh>
    <mesh ref={pickRing} rotation={[-Math.PI/2,0,0]} position={[0,.03,0]} visible={false}><ringGeometry args={[.52,.62,48]}/><meshBasicMaterial color={TEAM_COLORS[team]} transparent opacity={.85} side={THREE.DoubleSide} depthWrite={false}/></mesh>
    <mesh ref={shield} position={[0,.47,0]} visible={false}><sphereGeometry args={[.82,20,12]}/><meshBasicMaterial color={TEAM_COLORS[team]} transparent opacity={.1} depthWrite={false}/></mesh>
  </group>;
}

// RMUC 2027 aerial robots: each hangar's drones fly as separate bodies (robot.drones). A drone is
// its own follow target: clicking it selects `<hangar>-d<index>`, and selecting the hangar lights
// every body it launched so the viewer can pick one of them from the field.
function DroneModel({robot,droneId,team,url,feed,selected,onSelect,shot}:{shot?:IntroShot|null;robot:string;droneId:string;team:TeamId;url:string;feed:MutableRefObject<RenderFeed>;selected:string;onSelect:(id:string)=>void}){
  const asset=useAsset(url,team),group=useRef<THREE.Group>(null),now=useMemo(()=>new THREE.Quaternion(),[]),was=useMemo(()=>new THREE.Quaternion(),[]);
  useVehicleDetail(asset,url,group);
  const id=droneId,ring=useRef<THREE.Mesh>(null),rotorAngle=useRef(0);
  const rotors=useMemo(()=>{const nodes:THREE.Object3D[]=[];asset.traverse(o=>{if(o.name.startsWith('Rotor_')&&!(o instanceof THREE.Mesh))nodes.push(o);});return nodes;},[asset]);
  const materials=useMemo(()=>{const list:THREE.Material[]=[];asset.traverse(o=>{if(o instanceof THREE.Mesh)list.push(...(Array.isArray(o.material)?o.material:[o.material]));});return list;},[asset]);
  const disabled=useRef<boolean|null>(null);
  useFrame(({clock},dt)=>{
    if(!group.current)return;
    const f=feed.current.frame,d=f?.robots.find(r=>r.id===robot)?.drones?.find(body=>body.id===id);
    if(!f||!d){group.current.visible=false;return;}
    const old:Drone=feed.current.previous?.robots.find(o=>o.id===robot)?.drones?.find(body=>body.id===id)||d,alpha=feedAlpha(feed.current);
    group.current.visible=true;
    group.current.position.set(old.x+(d.x-old.x)*alpha-f.arena.width/2,old.z+(d.z-old.z)*alpha,old.y+(d.y-old.y)*alpha-f.arena.height/2);
    const a=d.quaternion,b=old.quaternion||a;now.set(-a[0],-a[2],-a[1],a[3]);was.set(-b[0],-b[2],-b[1],b[3]);group.current.quaternion.copy(was.slerp(now,alpha));
    const check=shot&&d.state==='docked'?introDrone(shotProgress(shot),shot.length,d.index):null;
    if(check){
      const station=f.robots.find(o=>o.id===robot);
      group.current.position.y+=check.height;
      if(station){
        // Fan out from the actual docking positions. Sequential launches
        // never cross one another even when the rack has four aircraft.
        group.current.position.x+=check.spread*(d.x-station.x)*10;
        group.current.position.z+=check.spread*(d.y-station.y)*10;
      }
    }
    const angle=check?.angle??0,drive=!feed.current.paused&&d.state==='flying'?dt*120:0;
    for(const node of rotors)node.rotation.y+=(angle-rotorAngle.current+drive)*(node.userData.spin_sign??1);
    rotorAngle.current=angle;
    if(disabled.current!==(d.state==='disabled')){
      disabled.current=d.state==='disabled';
      for(const m of materials){if(m.transparent!==disabled.current){m.transparent=disabled.current;m.needsUpdate=true;}m.opacity=disabled.current?.45:1;}
    }
    // The hangar paints all of its drones, whether the hangar itself or one of them is followed;
    // the body the camera rides gets a brighter pulsing ring.
    const own=selected===id,family=!own&&(selected===robot||droneHangar(selected)===robot);
    if(ring.current){
      ring.current.visible=own||family;
      const material=ring.current.material as THREE.MeshBasicMaterial;
      material.color.set(own?'#edc27a':TEAM_COLORS[team]);material.opacity=own?.95:family?.55:0;
      ring.current.scale.setScalar(own?1+.1*Math.sin(clock.elapsedTime*8):1);
    }
  });
  return <group ref={group} name={'drone:'+id}>
    <primitive object={asset}/>
    <mesh ref={ring} rotation={[-Math.PI/2,0,0]} position={[0,-.02,0]} visible={false}><ringGeometry args={[.16,.19,32]}/><meshBasicMaterial transparent opacity={.9} depthWrite={false}/></mesh>
    {/* A drone is small enough that the ring alone is hard to hit: this invisible sphere widens the
        click target without drawing anything on top of the model. */}
    <mesh onPointerDown={e=>{e.stopPropagation();onSelect(id);}}><sphereGeometry args={[.16,12,8]}/><meshBasicMaterial visible={false}/></mesh>
  </group>;
}

export function BaseModel({team,feed,url}:{team:TeamId;feed:MutableRefObject<RenderFeed>;url:string}){
  const asset=useAsset(url,team),group=useRef<THREE.Group>(null),opening=useRef(0);
  // Figures 4-10/4-11: six half-shells hinged at the pyramid corners swing outward as the
  // armour opens (same 1.15 rad sweep as the engine's collision shells).
  const hinges=useMemo(()=>{const result:{node:THREE.Object3D;original:THREE.Quaternion;swing:number}[]=[];asset.traverse(node=>{if(/^BaseShell_\d+_\d+$/.test(node.name))result.push({node,original:node.quaternion.clone(),swing:Number(node.userData.swing)||1});});return result;},[asset]);
  // The lamps are resolved once: walking the whole base model every frame just to find a dozen
  // TeamGlow materials is pure overhead on the render thread.
  const glows=useMemo(()=>{const list:THREE.MeshStandardMaterial[]=[];asset.traverse(o=>{if(o instanceof THREE.Mesh)for(const m of Array.isArray(o.material)?o.material:[o.material])if(m instanceof THREE.MeshStandardMaterial&&m.name.startsWith('TeamGlow'))list.push(m);});return list;},[asset]);
  const rotation=useMemo(()=>new THREE.Quaternion(),[]),up=useMemo(()=>new THREE.Vector3(0,1,0),[]);
  useFrame(({clock},dt)=>{const b=feed.current.frame?.bases[team];if(!b||!group.current)return;group.current.position.copy(point(b,0,feed.current.frame!.arena.width,feed.current.frame!.arena.height));
    // The structure's own turn: blue's base faces the field, half a turn from the asset's own axes.
    group.current.rotation.y=-(b.yaw??(team==='blue'?Math.PI:0));
    opening.current=b.armor_open_progress??THREE.MathUtils.damp(opening.current,b.armor_open?1:0,5,dt);for(const h of hinges)h.node.quaternion.copy(h.original).multiply(rotation.setFromAxisAngle(up,h.swing*opening.current*1.15));const glow=(url.endsWith('base-2027.glb')?1.65:1.1)+Math.sin(clock.elapsedTime*2)*.15+pulse('base-'+team,.25)*2.5;for(const m of glows)m.emissiveIntensity=glow;});
  return <group ref={group}><primitive object={asset}/><pointLight color={LED_COLORS[team]} intensity={url.endsWith('base-2027.glb')?.85:2.2} distance={3.2} decay={2} position={[0,.9,0]}/></group>;
}

// A 2027 outpost rebuilt by the other team carries that team's lights and shell tint.
function OutpostModel({team,feed,url}:{team:TeamId;feed:MutableRefObject<RenderFeed>;url:string}){
  const asset=useAsset(url,team),group=useRef<THREE.Group>(null),rotor=asset.getObjectByName('ArmorRotor');
  // Same as the base: the glowing and tinted materials are collected once instead of walking the
  // whole outpost model on every frame.
  const tinted=useMemo(()=>{const glow:THREE.MeshStandardMaterial[]=[],primary:THREE.MeshStandardMaterial[]=[];asset.traverse(o=>{if(!(o instanceof THREE.Mesh))return;for(const m of Array.isArray(o.material)?o.material:[o.material]){if(!(m instanceof THREE.MeshStandardMaterial))continue;if(m.name.startsWith('TeamGlow')){
      if(m.name.startsWith('TeamGlowPost'))m.toneMapped=false;
      glow.push(m);
    }else if(m.name.startsWith('TeamPrimary'))primary.push(m);
    else if(m.name.startsWith('DartGuideGreen')){
      m.toneMapped=false;m.color.set('#031306');m.emissive.set('#00ff25');m.emissiveIntensity=1.2;
    }}});return {glow,primary};},[asset]);
  useFrame(()=>{const f=feed.current.frame,b=f?.outposts?.[team];if(!b||!group.current)return;group.current.position.copy(point(b,0,f!.arena.width,f!.arena.height));// The rotor turns between frames like the interpolated drones that strike it.
    const was=feed.current.previous?.outposts?.[team]?.rotation??b.rotation??0,turn=(b.rotation||0)-was;
    if(rotor)rotor.rotation.y=-(was+Math.atan2(Math.sin(turn),Math.cos(turn))*feedAlpha(feed.current));const held=b.owner??team;
    for(const m of tinted.glow){m.emissiveIntensity=b.hp>0?(m.userData.glow??=m.emissiveIntensity)*(1+pulse('outpost-'+team,.25)*2.5):0;const color=m.name.startsWith('TeamGlowPost')?(held==='blue'?'#1258ff':'#ff0815'):LED_COLORS[held];m.color.set(b.hp>0?color:'#1a1c20');m.emissive.set(color);}
    for(const m of tinted.primary)m.color.set(SHELL[held]);});
  return <group ref={group}><primitive object={asset}/></group>;
}


// A replay contains historical paths. Use the current season's display
// meshes without changing the recorded rules, geometry or engine digest.
const outpostAsset=(f:Frame)=>frameSeason(f)==='2027'?'/assets/outpost-2027.glb':f.arena.structure_assets?.outpost||'/assets/outpost.glb';
const runeAsset=(f:Frame)=>frameSeason(f)==='2027'?'/assets/rune-2027.glb':f.arena.structure_assets?.rune;
const RUNE_OFF=new THREE.Color('#25282d');
const RUNE_HIT=new THREE.Color('#ffc247'),RUNE_IMPACT=new THREE.Color('#ffffff');
function lamp(m:THREE.MeshStandardMaterial,on:boolean,color:THREE.Color,intensity=2){m.color.copy(on?color:RUNE_OFF);m.emissive.copy(color);m.emissiveIntensity=on?intensity:0;}

// One coaxial lamp face per team (5.5.2): red faces the red half, blue the blue half.
function RuneFace({team,feed,url}:{team:TeamId;feed:MutableRefObject<RenderFeed>;url:string}){
  const asset=useAsset(url,team),group=useRef<THREE.Group>(null),rotor=asset.getObjectByName('RuneRotor');
  const detailed=url.endsWith('/rune-2027.glb');
  const arms=useMemo(()=>{
    const list=[0,1,2,3,4].map(()=>({frame:[] as THREE.MeshStandardMaterial[],target:[] as THREE.MeshStandardMaterial[],ring:[] as THREE.MeshStandardMaterial[],confirm:[] as THREE.MeshStandardMaterial[],progress:[] as THREE.MeshStandardMaterial[],arrows:[[],[],[],[]] as THREE.MeshStandardMaterial[][]}));
    const logo:THREE.MeshStandardMaterial[]=[];
    asset.traverse(o=>{if(!(o instanceof THREE.Mesh))return;const m=o.material as THREE.MeshStandardMaterial;
      let node:THREE.Object3D|null=o,arm=-1,arrow=-1;while(node){const a=/^RuneArm_(\d)$/.exec(node.name),b=/^RuneArrow_\d_(\d)$/.exec(node.name);if(a&&arm<0)arm=+a[1];if(b&&arrow<0)arrow=+b[1];node=node.parent;}
      if(m.name.startsWith('TeamRune'))m.toneMapped=false;
      if(m.name.startsWith('TeamRuneLogo'))logo.push(m);
      if(arm<0)return;const slot=list[arm];
      // The asset exporter can batch the chevrons under a single arm.
      const part=Number(m.name.match(/^TeamRuneArrow_\d_(\d)/)?.[1]??arrow);
      if(m.name.startsWith('TeamRuneConfirm'))slot.confirm.push(m);
      else if(m.name.startsWith('TeamRuneProgress'))slot.progress.push(m);
      else if(m.name.startsWith('TeamRuneArrow')&&slot.arrows[part])slot.arrows[part].push(m);else if(m.name.startsWith('TeamRuneTarget'))slot.target.push(m);else if(m.name.startsWith('TeamRuneRing'))slot.ring.push(m);else if(m.name.startsWith('TeamRuneFrame'))slot.frame.push(m);});
    return {list,logo};
  },[asset]);
  const color=useMemo(()=>new THREE.Color(team==='red'?'#ff3424':'#2f86ff'),[team]),local=useMemo(()=>new THREE.Vector3(),[]),inverse=useMemo(()=>new THREE.Matrix4(),[]);
  useFrame(()=>{const f=feed.current.frame,rune=f?.arena.rune,state=f?.runes?.[team];if(!f||!rune||!state||!group.current||!rotor)return;
    const yaw=rune.axis_yaw||0,sign=team==='red'?-1:1,offset=rune.face_offset_m??.35;
    group.current.position.set(rune.x+sign*offset*Math.cos(yaw)-f.arena.width/2,rune.z,rune.y+sign*offset*Math.sin(yaw)-f.arena.height/2);
    group.current.rotation.set(0,Math.atan2(-sign*Math.sin(yaw),sign*Math.cos(yaw)),0);group.current.updateMatrixWorld();
    const targets=(state.targets||[]) as {x:number;y:number;z:number;arm:number}[];
    inverse.copy(group.current.matrixWorld).invert();
    const blend=feedAlpha(feed.current),previous=feed.current.previous?.runes?.[team]?.targets||[];
    const angles=targets.map(t=>{const old=previous.find((o:{arm:number})=>o.arm===t.arm)||t,px=old.x+(t.x-old.x)*blend,py=old.y+(t.y-old.y)*blend,pz=old.z+(t.z-old.z)*blend;
      // Inline of `point(x, y, z, 0)`: this runs for five arms on each of the two faces every frame.
      local.set(px-f.arena.width/2,pz,py-f.arena.height/2).applyMatrix4(inverse);return Math.atan2(local.z,local.y);});
    if(angles.length)rotor.rotation.x=angles[0];
    // Map each modelled arm to the engine arm it covers after the rotation.
    const active=runeActive(state,f.time),activating=state.status==='activating';
    arms.list.forEach((slot,node)=>{
      let engineArm=node;
      if(angles.length){const want=angles[0]+node*Math.PI*2/5;let best=1e9;angles.forEach((a,k)=>{const d=Math.abs(Math.atan2(Math.sin(a-want),Math.cos(a-want)));if(d<best){best=d;engineArm=targets[k].arm??k;}});}
      if(detailed){
        const panel=runePanel(state,engineArm,f.time);
        const solid=panel.active||panel.confirm;
        const flare=panel.flash;
        slot.frame.forEach(m=>lamp(m,solid,color,1.23+flare));
        slot.confirm.forEach(m=>lamp(m,panel.confirm,color,1.7));
        slot.ring.forEach(m=>lamp(m,panel.active,color,1.55));
        slot.progress.forEach(m=>lamp(m,panel.progress,color,1.45));
        slot.target.forEach(m=>lamp(m,panel.lit||flare>0,flare>.4?(panel.valid?RUNE_HIT:RUNE_IMPACT):color,
          panel.lit?1.44+.22*Math.cos(f.time*12):flare*2.6));
        slot.arrows.forEach((row,i)=>{
          const wave=(f.time*7-i+4)%4;
          const intensity=solid?1.12:panel.lit&&wave<1.95?1.85*(1-wave/2):0;
          row.forEach(m=>lamp(m,intensity>0,color,intensity));
        });
        return;
      }
      const light=runeArmLight(state,engineArm,f.time),held=light==='active'||light==='hit'||light==='impact',target=light==='target';
      const tint=light==='hit'?RUNE_HIT:light==='impact'?RUNE_IMPACT:color;
      slot.frame.forEach(m=>lamp(m,held,tint,1.1));slot.ring.forEach(m=>lamp(m,held,tint,1.3));
      slot.target.forEach(m=>lamp(m,held||target,tint,held?1.4:1.4+Math.sin(f.time*14)*.4));
      slot.arrows.forEach((list,k)=>{const on=held||(target&&((f.time*6-k)%4+4)%4<1.6);list.forEach(m=>lamp(m,on,tint,1.4));});
    });
    arms.logo.forEach(m=>lamp(m,!detailed||active||activating,color,active?1.4:activating?1:.5));
  });
  return <group ref={group}><primitive object={asset}/></group>;
}

function RuneModel({team,feed,url}:{team:TeamId;feed:MutableRefObject<RenderFeed>;url?:string}){
  return url?<RuneFace team={team} feed={feed} url={url}/>:<LegacyRuneModel team={team} feed={feed}/>;
}

// Technology core on its 6-axis mount, posed in the 5.3.3 assembly frame.
function TechCore({team,feed,url}:{team:TeamId;feed:MutableRefObject<RenderFeed>;url:string}){
  const asset=useAsset(url,team),group=useRef<THREE.Group>(null);
  const strut=useRef<StrutHandle>(null);
  const nodes=useMemo(()=>({carriage:asset.getObjectByName('CoreCarriage'),lift:asset.getObjectByName('CoreLift'),yaw:asset.getObjectByName('CoreYaw'),pitch:asset.getObjectByName('CorePitch'),roll:asset.getObjectByName('CoreRoll'),unit:asset.getObjectByName('CoreUnit')}),[asset]);
  const lamps=useMemo(()=>{const list:THREE.MeshStandardMaterial[]=[];asset.traverse(o=>{if(o instanceof THREE.Mesh&&(o.material as THREE.Material).name.startsWith('TeamCoreLamp'))list.push(o.material as THREE.MeshStandardMaterial);});return list;},[asset]);
  const color=useMemo(()=>new THREE.Color(LED_COLORS[team]),[team]),rotation=useMemo(()=>new THREE.Euler(0,0,0,'YZX'),[]),offset=useMemo(()=>new THREE.Vector3(),[]);
  const unitRest=useMemo(()=>nodes.unit?.position.clone(),[nodes]);
  useFrame(({clock})=>{const f=feed.current.frame,frame=f?.arena.assembly_frames?.[team],state=f?.assemblies?.[team];if(!f||!frame||!state||!group.current||!nodes.carriage||!nodes.lift||!nodes.yaw||!nodes.pitch||!nodes.roll)return;
    const [ox,oy]=frame.origin,[ax,ay]=frame.x_axis,floor=Math.min(oy,f.arena.height-oy)*Math.tan(1.5*Math.PI/180);
    group.current.position.set(ox-f.arena.width/2,floor+(frame.z0_m||.5),oy-f.arena.height/2);group.current.rotation.set(0,Math.atan2(-ay,ax),0);
    const previous=feed.current.previous?.assemblies?.[team],blend=feedAlpha(feed.current);
    const old=previous?.attempt===state.attempt?previous:state;
    const lerp=(key:string)=>(old[key]||0)+((state[key]||0)-(old[key]||0))*blend;
    const current=(state?.current_pose||state?.pose||frame.initial_pose) as number[],prior=(old.current_pose||current) as number[];
    const pose=current.map((v,i)=>prior[i]+(v-prior[i])*blend),[x,y,z,theta,phi,alpha]=pose,rad=Math.PI/180;
    // E = pivot + R·(0.10, 0, 0), R = Ry(-theta)·Rz(90-phi)·Rx(alpha), local Y up and Z = assembly +Y.
    rotation.set(alpha*rad,-theta*rad,(90-phi)*rad,'YZX');offset.set(.10,0,0).applyEuler(rotation);
    const pivot=[x-offset.x,z-offset.y,y-offset.z];
    nodes.carriage.position.set(pivot[0],.30,pivot[2]);nodes.lift.position.y=pivot[1]-.40;
    strut.current?.pose(nodes.carriage.position,nodes.lift.position.y);
    nodes.yaw.rotation.y=-theta*rad;nodes.pitch.rotation.z=(90-phi)*rad;nodes.roll.rotation.x=alpha*rad;
    const stage=state?.stage||'idle',ready=stage==='inserting'||stage==='buffered',moving=stage==='moving';
    if(nodes.unit&&unitRest){nodes.unit.visible=(ready||stage==='complete')&&(state.inserted||0)>0;nodes.unit.position.set(unitRest.x+.06-lerp('inserted'),unitRest.y,unitRest.z+lerp('translated'));nodes.unit.rotation.x=lerp('rotation')*rad;}
    lamps.forEach(m=>lamp(m,ready||(moving&&Math.sin(clock.elapsedTime*10)>0),color,ready?2.2:1.4));
  });
  return <group ref={group}><primitive object={asset}/>
    {feed.current.frame&&frameSeason(feed.current.frame)==='2027'&&<CoreStrut ref={strut}/>}
  </group>;
}

function LegacyRuneModel({team,feed}:{team:TeamId;feed:MutableRefObject<RenderFeed>}){
  const heads=useRef<Array<THREE.Group|null>>([]),cards=useRef<Array<THREE.Mesh|null>>([]),beams=useRef<Array<THREE.Mesh|null>>([]);
  const direction=useMemo(()=>new THREE.Vector3(),[]),beamCenter=useMemo(()=>new THREE.Vector3(),[]),beamTarget=useMemo(()=>new THREE.Vector3(),[]);
  useFrame(()=>{const f=feed.current.frame,state=f?.runes?.[team],targets=state?.targets;if(!f||!targets?.length)return;
    const center=beamCenter.set(targets.reduce((s:number,t:any)=>s+t.x,0)/5-f.arena.width/2,targets.reduce((s:number,t:any)=>s+t.z,0)/5,targets.reduce((s:number,t:any)=>s+t.y,0)/5-f.arena.height/2);
    const yaw=f.arena.rune?.axis_yaw||0;
    const blend=feedAlpha(feed.current),previous=feed.current.previous?.runes?.[team]?.targets||[];
    targets.forEach((t:any,i:number)=>{const old=previous.find((o:{arm:number})=>o.arm===t.arm)||t;const x=old.x+(t.x-old.x)*blend,y=old.y+(t.y-old.y)*blend,z=old.z+(t.z-old.z)*blend,target=beamTarget.set(x-f.arena.width/2,z,y-f.arena.height/2),head=heads.current[i],card=cards.current[i];
      if(head){head.position.copy(target);head.rotation.y=Math.PI/2-yaw;}
      const light=runeArmLight(state,t.arm??i,f.time),tint=light==='hit'?RUNE_HIT:light==='impact'?RUNE_IMPACT:colors[team];
      if(card)lamp(card.material as THREE.MeshStandardMaterial,light!=='off',tint,1.4);
      const beam=beams.current[i];if(beam){direction.copy(target).sub(center);beam.position.copy(center).add(target).multiplyScalar(.5);beam.scale.y=direction.length();beam.quaternion.setFromUnitVectors(Y_UP,direction.normalize());}
      if(beam)lamp(beam.material as THREE.MeshStandardMaterial,['active','hit','impact'].includes(light),tint,1.1);
    });
  });
  return <group>{[0,1,2,3,4].map(i=><group key={i}><group ref={e=>{heads.current[i]=e;}}><mesh><boxGeometry args={[.35,.35,.045]}/><meshStandardMaterial color="#172027" metalness={.65} roughness={.4}/></mesh><mesh ref={e=>{cards.current[i]=e;}} position={[0,0,.027]}><circleGeometry args={[.15,32]}/><meshStandardMaterial color={TEAM_COLORS[team]} emissive={TEAM_COLORS[team]} side={THREE.DoubleSide} metalness={.35} roughness={.55}/></mesh>{[.05,.10,.146].map(radius=><mesh key={radius} position={[0,0,.029]}><ringGeometry args={[radius-.003,radius,32]}/><meshBasicMaterial color="#283039" side={THREE.DoubleSide}/></mesh>)}</group><mesh ref={e=>{beams.current[i]=e;}}><boxGeometry args={[.065,1,.04]}/><meshStandardMaterial color="#364149" metalness={.7} roughness={.45}/></mesh></group>)}</group>;
}

// Tileable concrete for the field (UV = world metres x 0.4): the highland's grey camouflage patches and the floor's grain.
function concreteTexture(base:string,patches:string[],grain:number,blobs:number,seed:number){
  const size=1024,canvas=document.createElement('canvas');canvas.width=canvas.height=size;const ctx=canvas.getContext('2d')!;let s=seed;const r=()=>{s=(s*16807)%2147483647;return s/2147483647;};
  ctx.fillStyle=base;ctx.fillRect(0,0,size,size);
  for(let i=0;i<blobs;i++){const x=r()*size,y=r()*size,radius=50+r()*190,color=patches[Math.floor(r()*patches.length)],alpha=.12+r()*.22,squash=.45+r()*.55,turn=r()*Math.PI;
    for(const dx of [-size,0,size])for(const dy of [-size,0,size]){ctx.save();ctx.translate(x+dx,y+dy);ctx.rotate(turn);ctx.scale(1,squash);const g=ctx.createRadialGradient(0,0,0,0,0,radius);g.addColorStop(0,color);g.addColorStop(.45,color);g.addColorStop(1,'rgba(128,128,128,0)');ctx.globalAlpha=alpha;ctx.fillStyle=g;ctx.fillRect(-radius,-radius,radius*2,radius*2);ctx.restore();}}
  ctx.globalAlpha=1;const image=ctx.getImageData(0,0,size,size);for(let i=0;i<image.data.length;i+=4){const n=(r()-.5)*grain;image.data[i]+=n;image.data[i+1]+=n;image.data[i+2]+=n;}ctx.putImageData(image,0,0);
  const t=new THREE.CanvasTexture(canvas);t.colorSpace=THREE.SRGBColorSpace;t.wrapS=t.wrapT=THREE.RepeatWrapping;t.repeat.set(.25,.25);t.anisotropy=8;return t;
}

function ArenaMap({frame,feed}:{frame:Frame;feed:MutableRefObject<RenderFeed>}){
  const asset=useAsset(frame.arena.asset||`/assets/map-${frame.arena.name}.glb`),season=frameSeason(frame);
  useMemo(()=>fitFieldPaint(asset,frame.arena),[asset]);
  const concrete=useMemo(()=>season==='2027'?null:{highland:concreteTexture('#86898d',['#6a6d71','#5a5e62','#9a9da0','#77797d'],18,150,2026),floor:concreteTexture('#2c2e32',['#232528','#36383c','#1e2023'],12,110,7)},[season]);
  // Two precomputed packed textures instead of generating six megapixel maps
  // on the main thread during countdown. The field has 0.4 UV units per metre.
  const surfaces=useMemo(()=>season==='2027'?{
    highland:courtTexture('/assets/court-concrete-2027.png',6),
    floor:courtTexture('/assets/court-pvc-2027.png',4),
  }:null,[season]);
  useEffect(()=>()=>{if(concrete){concrete.highland.dispose();concrete.floor.dispose();}
    if(surfaces){surfaces.highland.dispose();surfaces.floor.dispose();}},[concrete,surfaces]);
  useMemo(()=>asset.traverse(o=>{if(!(o instanceof THREE.Mesh))return;for(const m of (Array.isArray(o.material)?o.material:[o.material]) as THREE.MeshStandardMaterial[]){
    if(m.userData.broadcast)continue;m.userData.broadcast=true;
    if(surfaces){
      if(m.name.startsWith('RedFieldPaint')){m.color.set('#96162c');m.emissive.set('#000000');m.roughness=.78;m.metalness=0;}
      else if(m.name.startsWith('BlueFieldPaint')){m.color.set('#1b39a4');m.emissive.set('#000000');m.roughness=.78;m.metalness=0;}
      else if(m.name.startsWith('WhiteFieldPaint')){m.color.set('#b2b6bd');m.emissive.set('#000000');m.roughness=.69;m.metalness=0;}
      else if(m.name.startsWith('HighlandAsphalt'))courtSurface(m,surfaces.highland,'#606068',1,1.25);
      else if(m.name.startsWith('FieldBlack'))courtSurface(m,surfaces.floor,'#22232b',1.09,1);
      else if(m.name.startsWith('ProtectiveMetal'))courtSurface(m,surfaces.highland,'#686970',.98,1.15);
      else if(m.name.startsWith('ConcreteSide'))courtSurface(m,surfaces.highland,'#555761',1,1.25);
      continue;
    }
    if(m.name.startsWith('RedFieldPaint')){m.color.set('#ff3b30');m.emissive.set('#ff2a1c');m.emissiveIntensity=2.6;m.toneMapped=false;}
    else if(m.name.startsWith('BlueFieldPaint')){m.color.set('#1f6dff');m.emissive.set('#1450ff');m.emissiveIntensity=2.3;m.toneMapped=false;}
    else if(m.name.startsWith('WhiteFieldPaint')){m.emissive.set('#ffffff');m.emissiveIntensity=.22;}
    else if(m.name.startsWith('HighlandAsphalt')){m.map=concrete!.highland;m.color.set('#ffffff');m.roughness=.84;m.needsUpdate=true;}
    else if(m.name.startsWith('FieldBlack')){m.map=concrete!.floor;m.color.set('#ffffff');m.roughness=.88;m.needsUpdate=true;}
    else if(m.name.startsWith('ProtectiveMetal')){m.color.multiplyScalar(1.25);}
    else if(m.name.startsWith('ConcreteSide')){m.map=concrete!.highland;m.color.set('#8a8c8e');m.roughness=.9;m.needsUpdate=true;}
  }}),[asset]);
  // Small field props (plate edges, bolts, sign posts) cast shadows nobody can see, and every caster
  // is a full draw in the shadow pass. The terrain and the big masses keep theirs.
  useEffect(()=>{asset.traverse(o=>{if(!(o instanceof THREE.Mesh)||!o.castShadow)return;if(!o.geometry.boundingSphere)o.geometry.computeBoundingSphere();const radius=o.geometry.boundingSphere?.radius??0;if(radius>0&&radius<.45)o.castShadow=false;});},[asset]);
  const units=useMemo(()=>(['red','blue'] as const).map(team=>({team,node:asset.getObjectByName('AvailableUnit_'+team)})),[asset]);
  useFrame(()=>{const f=feed.current.frame;if(!f)return;for(const u of units)if(u.node)u.node.visible=!f.robots.some(r=>r.team===u.team&&r.unit_pickup?.held)&&((f.teams[u.team] as {energy_units_left?:number|null}).energy_units_left??1)>0;});
  return <group name="field-map"><primitive object={asset}/>{frame.arena.zones.filter(z=>!z.id.includes('_road_')&&!z.id.includes('_highland_')&&!z.id.includes('_tunnel_')&&!z.id.includes('_fly_')).map(z=><Zone key={z.id} id={z.id} x={z.x} y={z.y} radius={z.radius} elevation={toHeight(frame,z.x,z.y)} feed={feed} floorOnly={!!frame.arena.layout_revision}/>)}</group>;
}
function Zone({id,x,y,radius,elevation,feed,floorOnly}:{id:string;x:number;y:number;radius:number;elevation:number;feed:MutableRefObject<RenderFeed>;floorOnly:boolean}){
  const ring=useRef<THREE.Mesh>(null),pad=useRef<THREE.Mesh>(null),beacon=useRef<THREE.Mesh>(null),tint=useMemo(()=>new THREE.Color(),[]);
  useFrame(({clock})=>{const zone=feed.current.frame?.zones[id];if(!zone)return;const color=tint.copy(zone.owner?ZONE_TINTS[zone.owner]:ZONE_TINTS.neutral);
    if(ring.current)(ring.current.material as THREE.MeshBasicMaterial).color.copy(color);if(pad.current){const m=pad.current.material as THREE.MeshBasicMaterial;m.color.copy(color);m.opacity=.035+Math.abs(zone.progress)*.07;}
    if(beacon.current){const m=beacon.current.material as THREE.MeshStandardMaterial;m.color.copy(color);m.emissive.copy(color);m.emissiveIntensity=zone.contested?1+Math.sin(clock.elapsedTime*12)*.7:.7;}
  });
  return <group position={[x-14,elevation+.016,y-7.5]}><mesh ref={ring} visible={!floorOnly} rotation={[-Math.PI/2,0,0]}><ringGeometry args={[radius-.06,radius,64]}/><meshBasicMaterial color="#d4b57c" transparent opacity={.7} side={THREE.DoubleSide}/></mesh><mesh ref={pad} rotation={[-Math.PI/2,0,0]}><circleGeometry args={[radius-.1,48]}/><meshBasicMaterial color="#d4b57c" transparent opacity={.05} depthWrite={false}/></mesh>{!floorOnly&&<><mesh position={[0,.19,0]}><cylinderGeometry args={[.19,.25,.38,12]}/><meshStandardMaterial color="#71848b" metalness={.7} roughness={.4}/></mesh><mesh ref={beacon} position={[0,.54,0]}><cylinderGeometry args={[.085,.085,.35,12]}/><meshStandardMaterial color="#d4b57c" emissive="#d4b57c"/></mesh></>}</group>;
}

// A lineup-intro camera cut: the overlay names the segment, the camera frames it for `length` seconds.
export type IntroShot={key:string;segment:IntroSegment;length:number;plan?:FieldPlan|null;clock:MutableRefObject<{progress:number;at:number;paused:boolean}>};
function Director({mode,selected,homeRevision,onOrbitStart,feed,audio,onCanvas,onRender,shot,pilot,hud,lockFpv,pickView,pickHover,linkHover}:{homeRevision:number;onOrbitStart?:()=>void;mode:CameraMode;lockFpv:boolean;selected:string;feed:MutableRefObject<RenderFeed>;audio?:ArenaAudio;onCanvas:(canvas:HTMLCanvasElement)=>void;onRender:()=>void;shot?:IntroShot|null;pilot?:string|null;hud:boolean;pickView?:PickView|null;pickHover?:MutableRefObject<string|null>;linkHover?:MutableRefObject<string|null>}){
  const {camera,gl,size}=useThree(),controls=useRef<Controls>(null),target=useMemo(()=>new THREE.Vector3(),[]);const previousMode=useRef(''),idleView=useRef(false),lastHome=useRef(homeRevision);
  const renderSight=useSightRenderer();
  const quality=useRenderQuality();
  useFrame(()=>sampleFeed(feed.current),-100);
  const shadow=useRef({slot:-1,frame:null as Frame|null,generation:'',paused:false,shown:0});
  const perf=useRef({time:0,frames:0,ratio:1.2,ceiling:1.2,shadow:1,fast:0,cool:0,mode:'',stepFrom:1.2,stepAvg:0,verify:false,hz:60,link:1,applied:1.2,stamp:'',changes:0,miss:0,quiet:0,probeWait:4});
  const look=useMemo(()=>new THREE.Vector3(),[]);
  const ear=useMemo(()=>new THREE.Vector3(),[]),ahead=useMemo(()=>new THREE.Vector3(),[]),up=useMemo(()=>new THREE.Vector3(),[]),origin=useMemo(()=>new THREE.Vector3(),[]);
  const eyePoint=useMemo(()=>new THREE.Vector3(),[]),eyeLook=useMemo(()=>new THREE.Vector3(),[]);
  // Heavy-robot arm camera: latched per robot with the last blended tool position and view point.
  // Latched look target of the heavy's arm view: the eye is positional but the aim eases, so a core
  // that jumps from one socket to the next does not snap the camera.
  const armEye=useRef({id:'',look:null as THREE.Vector3|null});
  // Third-person work camera for the heavy's arm, eased so entering and leaving the work view glides.
  const workEye=useRef({id:'',eye:new THREE.Vector3(),look:null as THREE.Vector3|null});
  // Camera-mode change: the pose the old mode left behind, eased into the new mode's pose.
  const blend=useRef({fromPos:new THREE.Vector3(),fromQuat:new THREE.Quaternion(),t:1});
  const blendTo=useMemo(()=>new THREE.Quaternion(),[]);
  // Chassis choice: eased camera pose plus the last chassis the pointer settled on.
  const pickEye=useMemo(()=>new THREE.Vector3(),[]),pickLook=useMemo(()=>new THREE.Vector3(),[]),pickNow=useMemo(()=>new THREE.Vector3(),[]);
  // Scratch for the follow cameras: the chasing pose is rebuilt every rendered frame, so allocating
  // there handed the collector a small vector per frame for no change in the picture.
  const followFocus=useMemo(()=>new THREE.Vector3(),[]),followFrom=useMemo(()=>new THREE.Vector3(),[]),followWanted=useMemo(()=>new THREE.Vector3(),[]);
  // Audience follow: once the pointer takes the camera, `followOrbit` hands the pose to OrbitControls,
  // which keeps the audience's own offset while the target rides the chassis.
  const followOrbit=useRef(false),followId=useRef('');
  const pickAt=useRef({id:'',ready:false});
  // The picker eases into its first pose from whatever the broadcast left behind, and between the two
  // stages it glides instead of cutting, so side choice → chassis choice is one continuous move.
  const pickInit=useRef(false);
  const pickDir=useMemo(()=>new THREE.Vector3(),[]);
  // Link Start dives the overhead scan onto the chassis under the pointer: eased 0→1 of that dive,
  // and the distance that frames the last hovered machine at ~30 % of the picture.
  const linkDive=useRef({k:0,near:4,spot:[0,0] as [number,number]});
  // True between a pilot's death and their respawn, when the rules hold the camera pose.
  const dead=useRef(false);
  // The rendered turret angles: eased toward the engine's reported ones every frame, so 20 Hz
  // simulation steps do not turn into 20 Hz camera steps. `corrYaw`/`corrPitch` carry the small
  // standing difference between the pilot's own command and the engine's echo of it.
  // `sYaw`/`sPitch` are the angles actually drawn: the commanded ones with sub-degree chatter filtered
  // out (see the first-person block).
  const eye=useRef({id:'',yaw:0,pitch:0,corrYaw:0,corrPitch:0,sYaw:0,sPitch:0});
  // Cockpit vibration state (see `shakeOf` in `cockpitMotion`).
  const shake=useRef<ShakeState>(createShakeState());
  // The pilot's eye height, filtered against chassis chatter: the hull's vertical pose is reported at
  // 20 Hz and a legged or suspended chassis buzzes between samples, so a lens bolted straight onto it
  // inherited the buzz. The horizontal pose stays exact, so the eye cannot drift off the bore line.
  const eyeStable=useRef({id:'',y:0,ready:false});
  // Whether the camera this frame is the cockpit's own lens. Only that feed carries the 5.6.1 picture:
  // the broadcast, follow and picker cameras show the field to spectators, and the heavy's mining and
  // feeding steps are deliberately watched from a third-person chase view, so none of those may be
  // degraded when the team's base takes damage.
  const firstPerson=useRef(false);
  useEffect(()=>onCanvas(gl.domElement),[gl,onCanvas]);
  // Fullscreen resizes the canvas, and three's own `setSize` re-applies the store's pixel ratio.
  // Clearing the bookkeeping makes the next frame hand the resolved feed ratio back to the renderer
  // straight away instead of waiting for the comparison below to notice it. The frame-time window is
  // dropped as well: the transition itself is a long frame, and averaging it in used to buy a step
  // down the resolution ladder for nothing.
  useEffect(()=>{const sync=()=>{perf.current.applied=-1;perf.current.time=0;perf.current.frames=0;};document.addEventListener('fullscreenchange',sync);return()=>document.removeEventListener('fullscreenchange',sync);},[]);
  useEffect(()=>{const restore=()=>{gl.shadowMap.needsUpdate=true;};gl.domElement.addEventListener('webglcontextrestored',restore);return()=>gl.domElement.removeEventListener('webglcontextrestored',restore);},[gl]);
  useFrame(({clock},dt)=>{
    // Reset first: every branch below either leaves the camera on a spectator/third-person pose or
    // marks it as the cockpit lens, so the resolution controller reads the truth for this frame.
    firstPerson.current=false;
    // Pre-match picker: a fixed 45-degree oblique view of the whole field for the side choice, then
    // the same angle over the chosen team's start area for the chassis choice. It outranks the intro
    // because the pilot is actively choosing where to look.
    if(pickView){
      const f=feed.current.frame;
      if(f){
        const halfW=f.arena.width/2,halfH=f.arena.height/2;
        // The very first picker frame starts from the broadcast pose, so the picker never pops in: the
        // look target is seeded along the current view direction and every stage then only eases.
        if(!pickInit.current){
          pickInit.current=true;
          camera.getWorldDirection(pickDir);
          pickNow.copy(camera.position).addScaledVector(pickDir,12);
          pickAt.current.ready=false;
        }
        const easePos=1-Math.exp(-dt*PICK_EASE_POS),easeLook=1-Math.exp(-dt*PICK_EASE_LOOK);
        if(pickView.stage==='side'){
          const cam=camera as THREE.PerspectiveCamera;
          const distance=sidePickDistance(halfW,halfH,cam.fov,cam.aspect||1.6);
          const elevation=THREE.MathUtils.degToRad(SIDE_PICK_ELEVATION);
          pickEye.set(0,Math.sin(elevation)*distance,Math.cos(elevation)*distance);
          pickLook.set(0,0,0);
          camera.position.lerp(pickEye,easePos);
          pickNow.lerp(pickLook,easeLook);
          camera.up.set(0,1,0);
          camera.lookAt(pickNow);
        }else{
          // Chassis choice behaves like the lineup intro's per-robot cut: the camera rests on a low
          // three-quarter view of the start cluster and, as the pointer settles on a chassis, glides
          // in to the same close framing the intro uses for that robot, then pulls back.
          camera.up.set(0,1,0);
          const list=f.robots.filter(r=>r.team===pickView.team&&r.role!=='aerial');
          const hovered=pickHover?.current??null;
          if(hovered)pickAt.current.id=hovered;
          const shot2=list.find(r=>r.id===pickAt.current.id)||null;
          const vFov=THREE.MathUtils.degToRad((camera as THREE.PerspectiveCamera).fov||42);
          let cx=0,cz=0,spread=1.4;
          for(const r of list){const p=point(r,0,f.arena.width,f.arena.height);cx+=p.x;cz+=p.z;}
          if(list.length){cx/=list.length;cz/=list.length;}
          for(const r of list){const p=point(r,0,f.arena.width,f.arena.height);spread=Math.max(spread,Math.hypot(p.x-cx,p.z-cz)*2);}
          if(hovered&&shot2){
            const hw=f.robot_models?.[String(shot2.model_slot??shot2.slot)],dims=hw?.stowed_m||[.6,.6,.5];
            const size=Math.max(dims[0],dims[1]),tall=dims[2]||.5,p=point(shot2,0,f.arena.width,f.arena.height);
            const a=shot2.heading+.8,d=(1.35+size*1.9)*.96,h=Math.max(.6,tall*1.05)+.32;
            pickEye.set(p.x+Math.cos(a)*d,p.y+h,p.z+Math.sin(a)*d);
            pickLook.set(p.x,p.y+tall*.42,p.z);
          }else{
            const side=pickView.team==='red'?1:-1;
            const wide=Math.max((spread*.75+1.5)/Math.tan(vFov/2),4.4);
            pickEye.set(cx+side*wide*.6,1.4+wide*.3,cz+wide*.42);
            pickLook.set(cx,.55,cz);
          }
          const half={x:f.arena.width/2+1.2,z:f.arena.height/2+1.2};
          pickEye.x=THREE.MathUtils.clamp(pickEye.x,-half.x,half.x);pickEye.z=THREE.MathUtils.clamp(pickEye.z,-half.z,half.z);
          // No snap on entry: the same ease carries the eye from the side overview down over the start
          // cluster, and keeps carrying it while the pointer moves from chassis to chassis.
          camera.position.lerp(pickEye,easePos);
          pickNow.lerp(pickLook,easeLook);
          camera.lookAt(pickNow);
        }
        previousMode.current='pick';
        // Published for the tests: the picker's own eye, updated every frame while a stage is running.
        gl.domElement.dataset.pickEye=`${camera.position.x.toFixed(2)},${camera.position.y.toFixed(2)},${camera.position.z.toFixed(2)}`;
        return;
      }
    }
    // Leaving the picker resets it, so the next match starts its own glide from the live pose.
    pickInit.current=false;
    // The intro owns the camera; the chosen broadcast mode resumes from its default framing afterwards.
    if(shot){
      // Smooth the referee samples while keeping pause, capture and overlays in lockstep.
      const f=feed.current.frame;
      if(f)introCamera(shot,shotProgress(shot),f,camera,look);
      previousMode.current='intro';return;
    }
    // The sight line the reticle points along. A pilot who has the lobbed-fire sight up looks where
    // they aim, not down the barrel, so the camera takes the cockpit angles and the launcher
    // elevates on its own underneath. The lens itself keeps the plain first-person fov: only the
    // aperture is magnified, by the sight pass at the end of the frame.
    const scoped=mode==='fpv'&&lobScope.active;
    const fov=mode==='fpv'?FPV_FOV:BROADCAST_FOV;
    const far=mode==='fpv'?160:220;
    {
      // Applied every frame: the scope flips the lens without changing the camera mode.
      const cam=camera as THREE.PerspectiveCamera;
      if(cam.fov!==fov||cam.far!==far){cam.fov=fov;cam.far=far;cam.updateProjectionMatrix();}
    }
    // Every mode below writes its own camera pose; `settle` then eases out of the pose the previous
    // mode left behind, so first person → follow → broadcast is one continuous move, not a cut.
    const blendQ=blend.current;
    const settle=()=>{
      if(blendQ.t>=1)return;
      blendQ.t=Math.min(1,blendQ.t+dt/TRANSITION_S);
      const a=blendQ.t*blendQ.t*(3-2*blendQ.t);
      camera.position.lerp(blendQ.fromPos,1-a);
      blendTo.copy(camera.quaternion);
      camera.quaternion.copy(blendQ.fromQuat).slerp(blendTo,a);
    };
    // Restarting the ease is what makes moves *inside* one mode (the heavy's shoulder camera) glide
    // too: the branch below swaps the pose, and the blend carries the eye across from where it was.
    const restart=()=>{blendQ.fromPos.copy(camera.position);blendQ.fromQuat.copy(camera.quaternion);blendQ.t=0;};
    // A dragged free camera is still in orbit mode when a new preview
    // replaces the final frame. Reset it once, then allow free orbit again.
    const idle=feed.current.generation?.startsWith('idle:')??false;
    const resetView=(idle&&!idleView.current)||lastHome.current!==homeRevision;
    lastHome.current=homeRevision;
    idleView.current=idle;
    if(previousMode.current!==mode||resetView){
      // The camera still holds the old mode's pose here, so that is what the move starts from.
      // A locked cockpit starts in the seat, without a fade from the overhead broadcast camera.
      blendQ.fromPos.copy(camera.position);blendQ.fromQuat.copy(camera.quaternion);blendQ.t=lockFpv||resetView?1:0;
      previousMode.current=mode;
      followOrbit.current=false;
      if(mode==='orbit'){
        // OrbitControls can retain pan and angular velocity after a drag.
        // Flush those deltas before setting the broadcast pose and target.
        const orbit=controls.current;
        if(orbit){
          const damping=orbit.enableDamping;
          orbit.enableDamping=false;orbit.update();orbit.enableDamping=damping;
          orbit.target.set(...BROADCAST_TARGET);
        }
        camera.position.set(...BROADCAST_EYE);
        camera.up.set(0,1,0);
        camera.lookAt(...BROADCAST_TARGET);
        orbit?.update();
        blendQ.t=1;
      }
    }
    // Only the top view leans the world over; every other mode wants the normal world up, and the
    // orbit controls derive their own gimbal from it.
    if(mode!=='top')camera.up.set(0,1,0);
    // The top view is written every frame, not once on the switch: the transition eases from the
    // previous pose back over the new one, so a one-shot pose would be pulled away and the camera
    // would park at the old angle. The distance fits the whole arena on whichever axis is tighter,
    // so the overhead view looks the same in every window shape.
    if(mode==='top'){
      const arena=feed.current.frame?.arena,cam=camera as THREE.PerspectiveCamera;
      const w=arena?.width??28,h=arena?.height??15;
      const tanV=Math.tan(THREE.MathUtils.degToRad(cam.fov)/2),tanH=tanV*Math.max(.2,cam.aspect);
      // The overhead scan frames the field at `TOP_SCAN_SCALE` of the largest size that fits: the
      // broadcast plates sit along the top of the canvas, so a field that just touched the frame edge
      // had its far half behind them.
      const dist=Math.max((h/2+1.6)/tanV,(w/2+1.6)/tanH,6)/TOP_SCAN_SCALE;
      // Link Start: the scan is the chassis picker, so a machine under the pointer is what the viewer
      // is looking at. The eye glides straight down onto it until it fills about 30 % of the picture,
      // and pulls all the way back out when the pointer leaves — the overhead framing never tilts, so
      // the move is a dolly, not a cut, and the robot stays centred while it happens.
      const dive=linkDive.current,hovered=linkHover?.current??null,scan=feed.current.frame;
      const robot=hovered&&scan?scan.robots.find(r=>r.id===hovered)??null:null;
      if(robot){
        const model=scan!.robot_models?.[String(robot.model_slot??robot.slot)],dims=model?.stowed_m||[.6,.6,.5];
        const size=Math.max(dims[0],dims[1],dims[2]||.5),p=point(robot,0,w,h);
        // 30 % of the frame height: the picture is `2 * near * tanV` tall at the eye.
        dive.near=THREE.MathUtils.clamp(size/(.6*tanV),1.6,dist);
        dive.spot=[p.x,p.z];
      }
      const want=robot?1:0;
      dive.k+=(want-dive.k)*dampFactor(3.4,dt);
      const k=dive.k<.001?0:dive.k,spot=dive.spot??[0,0];
      const near=dist+(dive.near-dist)*k;
      camera.position.set(spot[0]*k,near,spot[1]*k);
      camera.up.set(0,0,-1);
      camera.lookAt(spot[0]*k,0,spot[1]*k);
    }
    if(mode==='cinematic'){const a=clock.elapsedTime*.052;camera.position.set(Math.sin(a)*26,CINEMATIC_EYE,Math.cos(a)*24);camera.lookAt(0,0,0);}
    // First person is the gun: the eye sits at the barrel and looks along the same gimbal the model
    // draws, so the crosshair and the barrel can never disagree in yaw or pitch. The angles come
    // from the engine frame (interpolated between 20 Hz samples), and a fast follow keeps the view
    // continuous while a pilot's input is in flight.
    if(mode==='fpv'){const f=feed.current.frame,r=f?.robots.find(r=>r.id===selected);if(f&&r){
      // The rules keep the view pose while the chassis is destroyed; nothing turns until respawn.
      if(!r.alive){dead.current=true;eyeStable.current.ready=false;settle();return;}
      const own=pilot&&pilot===r.id;
      const was=feed.current.previous?.robots.find(o=>o.id===r.id)||r,alpha=feedAlpha(feed.current);
      robotWorld(feed.current,r,alpha,eyePoint);
      // 27 % above the muzzle line: the eye clears the gun without leaving its line of sight. A heavy
      // with no launcher has no gun to ride, so the arm view below places its own low eye instead.
      // Both fitted and installed count: the lens changes over the moment the module is bolted on, so
      // a heavy never keeps the arm camera after its barrel is installed.
      const heavy=r.role==='heavy';
      const hd=(was.heading??r.heading??0)+yawDelta(was.heading??r.heading??0,r.heading??0)*alpha;
      const core=f.assemblies?.[r.team];
      const feeding=heavy&&!!core&&['moving','inserting','buffered'].includes(core.stage)&&(r.last_raw_zones??[]).includes(`${r.team}_assembly`);
      // Mining and feeding a core cannot be read from inside the machine, so those steps are watched
      // in the same third-person chase view as the 跟随 camera. `carrying` is deliberately left out:
      // once the gripper holds its unit and the robot drives off the pad the cockpit takes over again,
      // which is what the third unit riding in the jaws needs.
      const mining=heavy&&!!r.unit_pickup&&r.unit_pickup.stage!=='carrying';
      if(!lockFpv&&(mining||feeding)){
        const view=workEye.current;
        if(view.id!==r.id){restart();view.id=r.id;view.look=null;view.eye.copy(camera.position);}
        const focus=followFocus.copy(eyePoint);
        focus.y+=.40;
        if(!view.look)view.look=focus.clone();
        else view.look.lerp(focus,dampFactor(6,dt));
        workEyeAt.set(view.look.x-Math.cos(hd)*FOLLOW_BACK,view.look.y+FOLLOW_EYE,view.look.z-Math.sin(hd)*FOLLOW_BACK);
        workEyeAt.x=THREE.MathUtils.clamp(workEyeAt.x,-f.arena.width/2+.6,f.arena.width/2+.6);
        workEyeAt.z=THREE.MathUtils.clamp(workEyeAt.z,-f.arena.height/2+.6,f.arena.height/2+.6);
        view.eye.lerp(workEyeAt,dampFactor(3,dt));
        camera.position.copy(view.eye);
        camera.up.set(0,1,0);camera.lookAt(view.look);
        dead.current=false;
        settle();
        return;
      }
      if(workEye.current.id){restart();workEye.current.id='';}
      // Past this point the camera is the cockpit's own lens (arm camera or barrel), which is the
      // feed table 5-19 describes.
      firstPerson.current=true;
      const armView=heavy&&!['fitted','installed'].includes(r.launcher??'');
      if(!armView)eyePoint.y+=(r.muzzle_height_m??.5)*FPV_EYE_LIFT;
      if(armView){
        const arm=armEye.current;
        if(arm.id!==r.id){arm.id=r.id;arm.look=null;}
        // The eye sits on the chassis centreline a little ahead of the arm mast and at the height of
        // the model's own arm camera, taken from the same interpolated pose as the hull so it cannot
        // twitch between 20 Hz samples. The mast then reads as a column at the edge of the lens.
        eyePoint.x+=Math.cos(hd)*ARM_EYE_FORWARD;
        eyePoint.z+=Math.sin(hd)*ARM_EYE_FORWARD;
        eyePoint.y+=ARM_EYE_M;
        const priorYaw=barrelView(was,1).yaw;
        const yaw=priorYaw+yawDelta(priorYaw,barrelView(r,0).yaw)*alpha;
        const working=!!core&&['moving','inserting','buffered','verifying'].includes(core.stage);
        const workbench=working?(f.arena.assembly_frames as Record<string,{origin?:number[];z0_m?:number}>|undefined)?.[r.team]:undefined;
        const boom=armBooms.get(r.id);
        if(boom&&working){
          // Idle arm work that the grip camera cannot cover (verifying a core) still follows the boom's
          // reach axis, which is what a driver watches. The wrist keeps its own pitch and roll, so the
          // lens is never steered by the jaws the way following the gripper would.
          eyeLook.copy(boom.at).addScaledVector(boom.dir,ARM_BOOM_LOOK);
        }else if(workbench?.origin){
          const origin=workbench.origin,plinth=point({x:origin[0],y:origin[1]} as Robot,0,f.arena.width,f.arena.height);
          eyeLook.set(plinth.x,plinth.y+(workbench.z0_m??.4)+.05,plinth.z);
        }else eyeLook.set(eyePoint.x+Math.cos(yaw)*5,eyePoint.y-.35,eyePoint.z+Math.sin(yaw)*5);
        if(!arm.look)arm.look=eyeLook.clone();
        else arm.look.lerp(eyeLook,dampFactor(9,dt));
        // The arm lens is close to the deck, so it inherits the same suspension chatter as the gun
        // lens; the vertical filter keeps the boom steady without moving the eye off the mast.
        const stable=eyeStable.current;
        if(stable.id!==r.id||!stable.ready||Math.abs(eyePoint.y-stable.y)>.75){stable.id=r.id;stable.y=eyePoint.y;stable.ready=true;}
        else stable.y+=(eyePoint.y-stable.y)*dampFactor(33,dt);
        camera.position.copy(eyePoint);camera.position.y=stable.y;
        camera.up.set(0,1,0);camera.lookAt(arm.look);
        dead.current=false;
        settle();
        return;
      }
      // The barrel's own world angles, interpolated between the 20 Hz samples exactly like the
      // model's turret and gun, so the view pitch is the barrel pitch on flat ground, ramps and
      // while the hull is climbing.
      const nowView=barrelView(r,0),wasView=barrelView(was,1);
      const targetYaw=(wasView.yaw+yawDelta(wasView.yaw,nowView.yaw)*alpha+Math.PI*2)%(Math.PI*2);
      const targetPitch=wasView.pitch+(nowView.pitch-wasView.pitch)*alpha;
      const view=eye.current;
      // A respawn teleports the chassis, so the new pose is taken as-is — but the lens still *glides*
      // to it (`restart` re-arms the mode blend) instead of cutting, which is the difference between
      // "the camera was thrown" and "the picture jumped".
      if(view.id!==r.id||dead.current){if(view.id===r.id)restart();view.id=r.id;view.yaw=targetYaw;view.pitch=targetPitch;view.corrYaw=view.corrPitch=0;view.sYaw=targetYaw;view.sPitch=targetPitch;eyeStable.current.ready=false;dead.current=false;}
      if(own){
        // Piloting: the eye follows the angle the pilot is commanding right now, which the cockpit
        // integrates on every rendered frame. Reading the engine's echo here instead — and that echo
        // only lands with a match snapshot, about ten times a second — left the view standing still
        // for a few frames and then jumping, which is what a jerky turn actually was. The echo still
        // has the last word: the standing difference is carried and eased out at 8 s⁻¹, so the lens
        // can never drift away from where the gun really points.
        // With the lobbed-fire scope up the gun is pointed far above the target, so the eye keeps the
        // cockpit's own sight line instead: the reticle stays on the point the shell has to hit.
        if(scoped){view.yaw=lobScope.yaw;view.pitch=lobScope.pitch;view.corrYaw=view.corrPitch=0;}
        else if(pilotAim.live){
          const dy=yawDelta(pilotAim.yaw,targetYaw),dp=targetPitch-pilotAim.pitch;
          // A respawn — or the rules taking the gun away — is a whole turn away: take the new angle,
          // and let the blend carry the lens across so the move is a glide rather than a cut.
          if(Math.abs(dy)>2||Math.abs(dp)>.9){view.yaw=targetYaw;view.pitch=targetPitch;view.corrYaw=view.corrPitch=0;restart();}
          else{
            const k=dampFactor(8,dt);
            view.corrYaw+=(dy-view.corrYaw)*k;view.corrPitch+=(dp-view.corrPitch)*k;
            view.yaw=pilotAim.yaw+view.corrYaw;view.pitch=pilotAim.pitch+view.corrPitch;
          }
        }else{view.yaw=targetYaw;view.pitch=targetPitch;view.corrYaw=view.corrPitch=0;}
      }else if(scoped){
        view.yaw=lobScope.yaw;view.pitch=lobScope.pitch;
      }else{
        const maxStep=EYE_RATE*dt;
        view.yaw=(view.yaw+Math.max(-maxStep,Math.min(maxStep,yawDelta(view.yaw,targetYaw))))%(Math.PI*2);
        view.pitch+=Math.max(-maxStep,Math.min(maxStep,targetPitch-view.pitch));
      }
      view.pitch=Math.max(-1.45,Math.min(1.45,view.pitch));
      // Sub-degree chatter — the hull breathing on its suspension and legs between 20 Hz samples —
      // is filtered off the lens, while any real aim change passes straight through: below 0.6° the
      // drawn angle eases toward the commanded one, above it the new angle is taken on the same
      // frame, so a flick of the mouse is never delayed. This is the layer that removes the residual
      // "micro-shake" a pilot sees while holding the reticle still.
      const gate=.0105,dyDraw=yawDelta(view.sYaw,view.yaw),dpDraw=view.pitch-view.sPitch;
      view.sYaw=Math.abs(dyDraw)<gate?view.sYaw+dyDraw*dampFactor(30,dt):view.yaw;
      view.sPitch=Math.abs(dpDraw)<gate?view.sPitch+dpDraw*dampFactor(30,dt):view.pitch;
      const vib=shakeOf(shake.current,r,Math.min(.05,dt));
      // Suspension chatter is filtered out of the eye's height (about 30 ms), so a kerb is one soft
      // heave instead of a buzz; the horizontal pose is exact, so the sight line stays on the bore.
      const stable=eyeStable.current;
      if(stable.id!==r.id||!stable.ready||Math.abs(eyePoint.y-stable.y)>.75){stable.id=r.id;stable.y=eyePoint.y;stable.ready=true;}
      else stable.y+=(eyePoint.y-stable.y)*dampFactor(33,dt);
      camera.position.copy(eyePoint);
      camera.position.y=stable.y+vib.y;
      eyeLook.set(eyePoint.x+Math.cos(view.sYaw)*Math.cos(view.sPitch),stable.y+Math.sin(view.sPitch),eyePoint.z+Math.sin(view.sYaw)*Math.cos(view.sPitch));
      camera.up.set(0,1,0);camera.lookAt(eyeLook);
      // The vibration rides on the lens, after the sight line is set: the reticle stays on the point
      // the pilot aimed at while the picture around it shakes with the machine.
      if(vib.pitch)camera.rotateX(vib.pitch);
      if(vib.roll)camera.rotateZ(vib.roll);
    }}
    if(mode==='follow'){
      const f=feed.current.frame;
      if(f){
        // Audience grab: from the first drag or wheel the pose belongs to OrbitControls, which keeps
        // the audience's own angle and distance around the chassis instead of the scripted chase.
        if(followId.current!==selected){followId.current=selected;followOrbit.current=false;}
        const orbiting=followOrbit.current&&!pilot;
        // A drone is followed as a body of its own. Selecting the hangar does not park the camera on
        // the hangar either: it rides the lead drone, while every drone of that hangar is ringed.
        const onField=droneOnField(f,selected);
        const hangar=onField?null:f.robots.find(r=>r.id===selected&&r.role==='aerial');
        const drone=onField?.drone??leadDrone(hangar);
        if(drone){
          const owner=onField?.robot??hangar!;
          const previous=feed.current.previous?.robots.find(r=>r.id===owner.id)?.drones?.find(d=>d.id===drone.id)||drone;
          const alpha=feedAlpha(feed.current);
          const focus=followFocus.set(drone.x-f.arena.width/2,drone.z||0,drone.y-f.arena.height/2).lerp(followFrom.set(previous.x-f.arena.width/2,previous.z||0,previous.y-f.arena.height/2),1-alpha);
          target.lerp(focus,dampFactor(8,dt));
          if(orbiting){controls.current?.target.copy(target);}
          else{
            const speed=Math.hypot(drone.vx,drone.vy),angle=speed>.15?Math.atan2(drone.vy,drone.vx):droneYaw(drone.quaternion);
            const desired=followWanted.copy(target);desired.x-=Math.cos(angle)*DRONE_FOLLOW_BACK;desired.y+=DRONE_FOLLOW_EYE;desired.z-=Math.sin(angle)*DRONE_FOLLOW_BACK;
            desired.x=THREE.MathUtils.clamp(desired.x,-f.arena.width/2+.6,f.arena.width/2-.6);
            desired.z=THREE.MathUtils.clamp(desired.z,-f.arena.height/2+.6,f.arena.height/2-.6);
            camera.position.lerp(desired,dampFactor(4,dt));camera.lookAt(target);
          }
        }else{
          const r=f.robots.find(r=>r.id===selected);
          if(r){
            const alpha=feedAlpha(feed.current);
            robotWorld(feed.current,r,alpha,followFocus);
            followFocus.y+=.40;
            target.lerp(followFocus,dampFactor(6,dt));
            if(orbiting){controls.current?.target.copy(target);}
            else{
              // The follow lens rides the gimbal, not the hull. A robot spinning its chassis (小陀螺)
              // keeps its `heading` turning for seconds at a time, and a camera keyed to it would
              // orbit the machine for as long as the spin lasts; `aim` is the absolute turret yaw, so
              // the view only turns when the gun is actually re-aimed.
              const prior=feed.current.previous?.robots.find(o=>o.id===r.id)??r;
              const from=prior.aim??prior.heading;
              const angle=from+yawDelta(from,r.aim??r.heading)*alpha,desired=followWanted.copy(target);
              desired.x-=Math.cos(angle)*FOLLOW_BACK;desired.y+=FOLLOW_EYE;desired.z-=Math.sin(angle)*FOLLOW_BACK;
              desired.x=THREE.MathUtils.clamp(desired.x,-f.arena.width/2+.6,f.arena.width/2-.6);
              desired.z=THREE.MathUtils.clamp(desired.z,-f.arena.height/2+.6,f.arena.height/2-.6);
              camera.position.lerp(desired,dampFactor(3,dt));camera.lookAt(target);
            }
          }
        }
      }
    }
    settle();
  });
  // Adaptive resolution and the 5.6.1 logistics link run in their own frame callback. The first-person
  // arm and mining views return early from the camera director, but they show the same FPV feed, so
  // the resolution trade and the base-damage degradation have to apply to every one of them.
  useFrame(({gl},dt)=>{
    // Sample ~1 s of frames and move the pixel ratio one notch toward the frame-time target.
    const p=perf.current;
    // Table 5-19: a damaged own base lowers the *first-person feed* to λ² of its pixels, so each side
    // of the canvas backing store scales by λ. Only the cockpit lens carries that feed: the broadcast,
    // follow and picker cameras, the intro shots and the heavy's third-person mining/feeding chase view
    // all keep full clarity, and the cockpit HUD is DOM above the canvas so it is never scaled either.
    // `p.ratio` keeps the link-independent adaptive quality and λ multiplies what is actually drawn:
    // capping the ceiling alone made the damage invisible on a client that had already stepped down
    // for frame time.
    const fpvFrame=feed.current.frame,fpvTeam=fpvFrame?.robots.find(r=>r.id===selected)?.team;
    const link=mode==='fpv'&&firstPerson.current&&fpvTeam?fpvResolutionScale(fpvFrame,fpvTeam):1;
    const ceiling=qualityPresets[quality].dpr;
    if(p.ceiling!==ceiling){
      p.ceiling=p.ratio=ceiling;
      p.shadow=1;p.probeWait=4;p.mode='';
    }
    const applied=p.ratio*link;
    // Keep the R3F store's initial DPR constant. Otherwise the Canvas
    // reconfigures the backing store again on every lens transition.
    // The target is quantized to 1/32 of a device pixel: a fraction of a per-cent from the link or
    // the frame-time controller must not rebuild the drawing buffer, because every rebuild is a fresh
    // GPU allocation that lands as a dropped frame.
    const setRatio=(value:number)=>{
      const target=Math.round(value*32)/32;
      if(Math.abs(gl.getPixelRatio()-target)>.005){gl.setPixelRatio(target);p.changes++;}
    };
    setRatio(applied);
    p.applied=applied;p.link=link;
    // Published for diagnostics, and only when it changes: writing canvas attributes every frame
    // dirties the element (and its accessibility node) a hundred times a second for no reason.
    // `fpvFeed` names the lens ('fpv' is the cockpit), while `fpvScale` carries the 5.6.1 factor, so
    // a full-health cockpit reads `fpv` with `1.000` rather than looking like a third-person view.
    const feedKind=mode==='fpv'&&firstPerson.current?'fpv':'other';
    const stamp=`${feedKind}/${link.toFixed(3)}/${applied.toFixed(3)}`;
    if(stamp!==p.stamp){
      p.stamp=stamp;
      gl.domElement.dataset.fpvFeed=feedKind;
      gl.domElement.dataset.fpvScale=link.toFixed(3);
      gl.domElement.dataset.renderDpr=applied.toFixed(3);
    }
    // A camera-mode change (or a hidden window resuming) leaves a window of samples that belong to a
    // different workload; starting fresh keeps the first decision of a mode from being made on the
    // previous mode's frame times. A hitch (fullscreen resize, shader compile, a replay snapshot being
    // decoded) poisons the window it lands in, so that window is thrown away instead of averaged: the
    // only thing a transition used to accomplish here was one step down the resolution ladder.
    if(p.mode!==mode){p.mode=mode;p.time=p.frames=p.fast=p.cool=p.miss=p.quiet=0;p.verify=false;}
    if(dt>.5||document.hidden){p.time=0;p.frames=0;}
    else{
      p.time+=Math.min(.1,dt);p.frames++;
      // Kept for diagnostics only; the resolution decision no longer chases the measured rate.
      if(dt>1/400)p.hz=p.hz*.9+THREE.MathUtils.clamp(1/dt,50,480)*.1;
    }
    if(p.time>=1){
      const avg=p.time/p.frames;p.time=0;p.frames=0;
      // Quality first. The field renders at the preset's full cap unless a frame is genuinely too slow to
      // play: the controller used to aim at the measured refresh rate, but `requestAnimationFrame` is
      // not always vsynced — Electron and some compositors simply report how fast the loop runs (230 Hz
      // was measured here) — so it chased a 4 ms budget, missed every window and stepped the whole
      // field, third person included, down to the floor. A healthy machine now stays at full quality
      // and only a machine that cannot hold 45 fps trades pixels, at most down to `SLOW_FLOOR` of the
      // cap. The 5.6.1 base-damage degradation is applied separately, on top, and only to the cockpit.
      const slow=SLOW_FRAME_S,fast=FAST_FRAME_S;
      if(p.cool>0)p.cool-=1;
      // Pixels are only one of the ways to miss the budget. A frame that is bound by draw submission
      // (or by the browser's own compositing) runs just as slow at half the resolution, so the window
      // after a step down is checked: when it is not measurably faster the sharper ratio comes back
      // and further steps wait out a cool-down instead of blurring the field for nothing.
      if(p.verify){
        p.verify=false;
        if(avg>p.stepAvg*.9){
          p.ratio=Math.min(p.stepFrom,p.ceiling);setRatio(p.ratio*link);p.applied=p.ratio*link;p.cool=20;p.fast=0;
          // The sharper ratio was not faster in practice: wait longer before probing again.
          p.probeWait=Math.min(32,p.probeWait*2);
        }
      }
      const floor=p.ceiling*SLOW_FLOOR;
      let next=p.ratio;
      // A single slow window (a snapshot decode, a shader compile, a hitched transition) is never worth
      // rebuilding the drawing buffer for, in any view: two consecutive windows have to miss.
      p.miss=avg>slow?p.miss+1:0;
      if(p.cool>0)p.fast=0;
      else if(avg>slow&&p.miss>=2){p.fast=0;p.cool=1;next=Math.max(floor,p.ratio-(avg>slow*1.6?.2:.1));}
      else if(avg<fast){if(++p.fast>=2){p.fast=0;next=Math.min(p.ceiling,p.ratio+.08);}}
      else p.fast=0;
      // A ratio between the two thresholds is neither slow nor fast enough to move, so a step down
      // taken during an earlier hitch would keep the picture soft forever. Every few quiet windows one
      // step is tried on its own; a failed attempt doubles the wait, so a machine that really cannot
      // afford the pixels settles instead of stepping up and down in a loop.
      p.quiet=avg>slow?0:p.quiet+1;
      if(next<=p.ratio&&p.ratio<p.ceiling-.01&&p.quiet>=p.probeWait){next=Math.min(p.ceiling,p.ratio+.08);p.quiet=0;}
      if(Math.abs(next-p.ratio)>.01){
        if(next<p.ratio){p.stepFrom=p.ratio;p.stepAvg=avg;p.verify=true;}
        if(next>p.ratio)p.probeWait=4;
        p.ratio=next;setRatio(next*link);p.applied=next*link;
      }
      // The shadow pass is the first cost to give up when frames are already slow, but only down to
      // every fourth frame: a map refreshed a few times a second leaves each robot's shadow trailing a
      // step behind it, which reads as lag rather than as a cheaper picture. The thresholds are
      // absolute milliseconds so they mean the same thing on a 60 Hz and a 240 Hz panel.
      p.shadow=avg>.026?Math.min(4,p.shadow+1):avg<.018?Math.max(1,p.shadow-1):p.shadow;
    }
  });
  // Per-frame publish of the interpolation phase, so a stutter can be read off the live page
  // (`arenaMotion.alpha` / `age`) instead of guessed at from a screen recording. The record is
  // reused: this runs every frame, so it must not hand the collector an object per frame. `frame` is
  // the live snapshot itself (a reference, not a copy) so a cockpit experiment can read the same
  // robots and fixtures the HUD does.
  useFrame(()=>{
    const m=arenaMotion;
    m.alpha=feedAlpha(feed.current);m.age=Math.round(performance.now()-feed.current.received);m.pace=feed.current.pace??null;
    m.aimYaw=eye.current.yaw;m.aimPitch=eye.current.pitch;m.corrYaw=eye.current.corrYaw;m.cmdYaw=pilotAim.yaw;m.mode=mode;
    m.steerRuns=pilotAim.runs;m.steerStep=pilotAim.step;m.frameNo=(m.frameNo??0)+1;
    m.frame=feed.current.frame;
    (window as unknown as {arenaMotion?:unknown}).arenaMotion=m;
  },2);
  useFrame(()=>{
    if(!audio?.enabled)return;
    const focus=mode==='orbit'?controls.current?.target||origin:mode==='follow'?target:origin;
    if(mode==='fpv')ear.copy(camera.position);
    else {ear.copy(camera.position).sub(focus);ear.setLength(Math.min(ear.length(),9)).add(focus);}
    camera.getWorldDirection(ahead);up.set(0,1,0).applyQuaternion(camera.quaternion);
    audio.listen(ear,ahead,up,mode==='fpv'?selected:null);
    audio.field(feed.current.frame,feed.current.generation);
  });
  // A fixed directional light does not need new shadows for camera motion, only for moving casters.
  // While the field moves the map follows every rendered frame, so a shadow stays under its robot
  // instead of jumping after it; the pass is a few dozen merged casters and costs well under a
  // millisecond on the main pass's budget. Only a machine that cannot hold the frame budget refreshes
  // it every second to fourth frame. A changed paused frame always refreshes it once.
  useFrame(({gl,scene,camera})=>{
    const f=feed.current,s=shadow.current;
    const slot=(s.slot+1)%perf.current.shadow;
    if(f.generation!==s.generation||f.paused!==s.paused||(shot&&!shot.clock.current.paused?slot===0:f.paused?f.frame!==s.frame:slot===0)){
      gl.shadowMap.needsUpdate=true;s.frame=f.frame;s.generation=f.generation;s.paused=f.paused;
    }
    s.slot=slot;
    // The plates are billboards, and this is the only point in the frame where the camera pose is
    // final: the director above has just written it, and nothing else touches it until the draw. The
    // size of a plate is fitted against that same pose, so a follow camera never scales a bar with a
    // frame-old distance.
    alignBillboards(camera,size);
    // The frame is drawn either straight to the canvas or, with the lobbed-fire sight on the eye,
    // through the lens pass that magnifies the aperture and keeps the rest of the field plain.
    renderSight(scene as THREE.Scene,camera as THREE.PerspectiveCamera,size.width,size.height,FPV_FOV,mode==='fpv');
    // Draw-call accounting for the diagnostics panel: it is the cheapest way to tell an aliasing
    // bound frame from a geometry bound one without a profiler. The scene census (how many meshes,
    // materials and textures the arena is built from) is what says whether a frame is bound by draw
    // calls rather than by shading, so it rides along with the same sample.
    if((s.shown=(s.shown??0)+1)%30===0){
      const r=gl.info.render;
      let meshes=0,casters=0;
      scene.traverse(o=>{if((o as THREE.Mesh).isMesh){meshes++;if(o.castShadow)casters++;}});
      (window as unknown as {arenaRender?:unknown}).arenaRender={quality,lod:{...robotLodStats},calls:r.calls,triangles:r.triangles,frame:r.frame,dpr:perf.current.ratio,
        feedScale:perf.current.link,effectiveDpr:perf.current.applied,ratioChanges:perf.current.changes,
        refreshHz:Math.round(perf.current.hz),targetHz:displayRate(perf.current.hz),
        // The frame time the resolution controller reacts to, not the panel rate it used to chase.
        budgetMs:Math.round(SLOW_FRAME_S*100000)/100,slowFloor:SLOW_FLOOR,probeWait:perf.current.probeWait,
        meshes,staticShadowTriangles:scene.userData.staticShadowTriangles,shadowCasters:casters,materials:gl.info.memory.geometries,textures:gl.info.memory.textures,shadowEvery:perf.current.shadow,
        eye:[camera.position.x,camera.position.y,camera.position.z].map(v=>Math.round(v*100)/100),up:[camera.up.x,camera.up.y,camera.up.z]};
      // Same census, but the live objects behind it: an ablation in the console (hide the robots,
      // turn the shadow pass off) is the quickest way to tell what a slow frame is actually paying for.
      (window as unknown as {arenaDebug?:unknown}).arenaDebug={gl,scene,camera};
    }
    // Copy the just-rendered frame synchronously, before WebGL releases its buffer.
    onRender();
  },1);
  return <OrbitControls ref={controls} enabled={(mode==='orbit'||(mode==='follow'&&!pilot))&&!shot&&!pickView} enablePan={mode!=='follow'} onStart={()=>{if(mode==='orbit')onOrbitStart?.();if(mode==='follow'&&!pilot){followOrbit.current=true;blend.current.t=1;controls.current?.target.copy(target);}}} enableDamping dampingFactor={.075} maxPolarAngle={Math.PI*.47} minDistance={1.5} maxDistance={72} target={BROADCAST_TARGET}/>;
}

// Shadow resolution follows the user's preset, independent of the lens.
function FieldLights2027(){
  const {gl,scene}=useThree();
  const size=qualityPresets[useRenderQuality()].shadow;
  useLayoutEffect(()=>{
    let env=arenaReflections(gl);
    // Dispose handles belonging to the old context before Three recreates
    // its renderer state. A restored context cannot delete old GL objects.
    const release=()=>{scene.environment=null;env.dispose();};
    const restore=()=>{env=arenaReflections(gl);scene.environment=env.texture;};
    gl.domElement.addEventListener('webglcontextlost',release);
    gl.domElement.addEventListener('webglcontextrestored',restore);
    scene.environment=env.texture;scene.environmentIntensity=.48;
    return()=>{
      gl.domElement.removeEventListener('webglcontextlost',release);
      gl.domElement.removeEventListener('webglcontextrestored',restore);
      release();scene.environmentIntensity=1;
    };
  },[gl,scene]);
  useEffect(()=>{gl.shadowMap.needsUpdate=true;},[gl,size]);
  return <>
    <hemisphereLight args={['#dfe5ff','#262837',1.2]}/>
    <directionalLight key={size} name="field-sun" position={[3,26,8]} intensity={3.05} color="#fafaff" castShadow
      shadow-mapSize={[size,size]} shadow-camera-left={-17} shadow-camera-right={17}
      shadow-camera-top={13} shadow-camera-bottom={-13} shadow-camera-near={6} shadow-camera-far={49}
      shadow-bias={-.00013} shadow-normalBias={.009} shadow-radius={1.35}/>
  </>;
}

class SceneBoundary extends Component<{children:ReactNode;onRetry:()=>void;audio?:ArenaAudio},{failed:boolean}>{
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  componentDidCatch(){this.props.audio?.field(null);}
  render(){return this.state.failed?<div className="scene-recovery"><p>战场模型暂时无法加载</p><button onClick={()=>{this.props.onRetry();this.setState({failed:false});}}>重新加载战场</button></div>:this.props.children;}
}
// Everything the scene tree is built from, as one comparable string: the 20 Hz frame updates only
// move robots inside `feed`, so rebuilding the React tree for each of them is wasted work.
function sceneSignature(frame:Frame){
  let key=`${frame.season??''}|${frame.rules}|${frame.arena.layout_revision??''}|${frame.arena.asset}|${frame.arena.width}x${frame.arena.height}|${frame.arena.structure_assets?.base??''}|${frame.arena.structure_assets?.outpost??''}|${frame.arena.structure_assets?.core??''}|${frame.arena.assembly_frames?'a':''}${frame.runes?'r':''}${frame.outposts?'o':''}`;
  for(const r of frame.robots)key+=`|${r.id},${r.team},${r.role},${r.model_asset??''},${r.drones?.length??0}`;
  return key;
}

function Sun(){
  const size=qualityPresets[useRenderQuality()].legacyShadow;
  const gl=useThree(state=>state.gl);
  useEffect(()=>{gl.shadowMap.needsUpdate=true;},[gl,size]);
  return <directionalLight key={size} position={[4,26,9]} intensity={3.1} color="#f4f6ff" castShadow shadow-mapSize={[size,size]} shadow-camera-left={-28} shadow-camera-right={28} shadow-camera-top={24} shadow-camera-bottom={-24} shadow-bias={-.0004}/>;
}

// The side choice is made on the field itself and it is pure geometry: the half under the pointer
// lights up in its team colour, a scan band sweeps along it, its corner pylons rise and an energy
// wall stands up on the outer edge. Only a click on the field selects a team.
export type HalfBriefs={red:HalfBriefData;blue:HalfBriefData};
function HalfPicker({feed,onPick,onHover,briefs}:{feed:MutableRefObject<RenderFeed>;onPick:(team:TeamId)=>void;onHover?:(zone:TeamId|null)=>void;briefs?:HalfBriefs|null}){
  const {camera,gl}=useThree();
  const arena=feed.current.frame?.arena,halfW=(arena?.width??28)/2,halfH=(arena?.height??15)/2;
  const midX={red:-halfW/2,blue:halfW/2},outerX={red:-halfW,blue:halfW};
  const hovered=useRef<TeamId|null>(null),overCanvas=useRef(false);
  const ray=useMemo(()=>new THREE.Raycaster(),[]),plane=useMemo(()=>new THREE.Plane(new THREE.Vector3(0,1,0),0),[]);
  const ndc=useMemo(()=>new THREE.Vector2(),[]),hit=useMemo(()=>new THREE.Vector3(),[]);
  // The reticle and click use the same ray against the field, including during the initial glide.
  const pointedSide=useCallback(():TeamId|null=>{
    if(!overCanvas.current)return null;
    ray.setFromCamera(ndc,camera);
    if(!ray.ray.intersectPlane(plane,hit)||Math.abs(hit.x)>halfW||Math.abs(hit.z)>halfH)return null;
    return hit.x<=0?'red':'blue';
  },[ray,ndc,camera,plane,hit,halfW,halfH]);
  const floor=useRef<Partial<Record<TeamId,THREE.MeshBasicMaterial>>>({}),wall=useRef<Partial<Record<TeamId,THREE.MeshBasicMaterial>>>({});
  const scan=useRef<Partial<Record<TeamId,THREE.Mesh|null>>>({}),scanMat=useRef<Partial<Record<TeamId,THREE.MeshBasicMaterial>>>({});
  const pylons=useRef<Record<TeamId,THREE.Mesh[]>>({red:[],blue:[]}),pylonMat=useRef<Record<TeamId,THREE.MeshBasicMaterial[]>>({red:[],blue:[]});
  const edge=useRef<Partial<Record<TeamId,THREE.MeshBasicMaterial>>>({});
  const cursor=useRef<THREE.Mesh>(null),cursorMat=useRef<THREE.MeshBasicMaterial>(null);
  // Corner pylons are the only tall elements, so hovering a side reads from any camera angle.
  const corners=useMemo(()=>[[-1,-1],[-1,1],[1,-1],[1,1]].map(([sx,sz])=>({sx,sz})),[]);
  // Grounded counts are read from the feed at paint time: the side briefs are chrome around a snapshot
  // the scene already renders, so they never need the frame passed in as a prop.
  const robotsFor=(team:TeamId)=>(feed.current.frame?.robots??[]).filter(r=>r.team===team&&r.role!=='aerial').length;
  useEffect(()=>{
    const canvas=gl.domElement;
    const move=(event:PointerEvent)=>{
      const rect=canvas.getBoundingClientRect();
      overCanvas.current=rect.width>0&&rect.height>0;
      if(overCanvas.current)ndc.set((event.clientX-rect.left)/rect.width*2-1,1-(event.clientY-rect.top)/rect.height*2);
    };
    const leave=()=>{overCanvas.current=false;};
    const down=(event:PointerEvent)=>{
      if(event.button!==0)return;
      move(event);
      const team=pointedSide();
      if(team)onPick(team);
    };
    canvas.addEventListener('pointermove',move,{passive:true});
    canvas.addEventListener('pointerleave',leave);
    canvas.addEventListener('pointerdown',down);
    return()=>{
      canvas.removeEventListener('pointermove',move);
      canvas.removeEventListener('pointerleave',leave);
      canvas.removeEventListener('pointerdown',down);
      delete canvas.dataset.pickHalf;delete canvas.dataset.pickHit;
    };
  },[gl,ndc,pointedSide,onPick]);
  useFrame(({clock})=>{
    const team=pointedSide();
    gl.domElement.dataset.pickHalf=team??'';
    gl.domElement.dataset.pickHit=team?`${hit.x.toFixed(1)},${hit.z.toFixed(1)}`:'';
    // Only notify on a change: the caption above the field follows the hovered half without a
    // React pass on every frame.
    if(team!==hovered.current){hovered.current=team;onHover?.(team);}
    const t=clock.elapsedTime;
    for(const id of ['red','blue'] as const){
      const on=team===id,phase=id==='red'?0:1.7;
      const glow=floor.current[id];
      if(glow)glow.opacity=on?.3+.08*Math.sin(t*3.6):.07+.03*Math.sin(t*1.1+phase);
      const slab=wall.current[id];
      if(slab)slab.opacity=on?.48+.12*Math.sin(t*4.2):.06;
      const band=scan.current[id];
      if(band){band.visible=on;band.position.z=-halfH+((t*3)%(halfH*2));}
      const bandMat=scanMat.current[id];
      if(bandMat)bandMat.opacity=.3+.15*Math.sin(t*6);
      const line=edge.current[id];
      if(line)line.opacity=on?.85:.18;
      pylonMat.current[id].forEach(mat=>{mat.opacity=on?.9:.22;});
      pylons.current[id].forEach((mesh,i)=>{mesh.position.y=on?.95+.22*Math.sin(t*2.6+i*1.3):.42;mesh.scale.y=on?1+.18*Math.sin(t*3.4+i):.62;});
    }
    if(cursor.current)cursor.current.visible=!!team;
    if(team&&cursor.current){
      const mat=cursorMat.current;
      if(mat)mat.color.set(TEAM_COLORS[team]);
      cursor.current.position.set(hit.x,.18,hit.z);
      const pulse=1+.1*Math.sin(t*9);
      cursor.current.scale.set(pulse,pulse,pulse);
    }
  });
  return <group>
    {(['red','blue'] as const).map(id=><group key={id}>
      <mesh position={[midX[id],.09,0]} rotation={[-Math.PI/2,0,0]} renderOrder={11}>
        <planeGeometry args={[halfW,halfH*2]}/>
        <meshBasicMaterial ref={mat=>{if(mat)floor.current[id]=mat;}} color={TEAM_COLORS[id]} transparent opacity={.07} depthWrite={false} depthTest={false} blending={THREE.AdditiveBlending}/>
      </mesh>
      <mesh position={[midX[id],.11,0]} rotation={[-Math.PI/2,0,0]} renderOrder={12}>
        <ringGeometry args={[Math.min(halfW,halfH)*.42,Math.min(halfW,halfH)*.47,64]}/>
        <meshBasicMaterial color={TEAM_COLORS[id]} transparent opacity={.16} depthWrite={false} depthTest={false} side={THREE.DoubleSide}/>
      </mesh>
      {/* Scanning band: a lit strip travelling along the half, only while the side is hovered. */}
      <mesh ref={el=>{scan.current[id]=el;}} position={[midX[id],.13,0]} rotation={[-Math.PI/2,0,0]} visible={false} renderOrder={13}>
        <planeGeometry args={[halfW,.6]}/>
        <meshBasicMaterial ref={mat=>{if(mat)scanMat.current[id]=mat;}} color={TEAM_COLORS[id]} transparent opacity={.3} depthWrite={false} depthTest={false} blending={THREE.AdditiveBlending}/>
      </mesh>
      {/* Energy wall on the outer edge of the half. */}
      <mesh position={[outerX[id],1.1,0]} rotation={[0,Math.PI/2,0]} renderOrder={12}>
        <planeGeometry args={[halfH*2,2.2]}/>
        <meshBasicMaterial ref={mat=>{if(mat)wall.current[id]=mat;}} color={TEAM_COLORS[id]} transparent opacity={.06} depthWrite={false} side={THREE.DoubleSide} blending={THREE.AdditiveBlending}/>
      </mesh>
      <mesh position={[outerX[id],.12,0]} rotation={[-Math.PI/2,0,0]} renderOrder={13}>
        <planeGeometry args={[.16,halfH*2]}/>
        <meshBasicMaterial ref={mat=>{if(mat)edge.current[id]=mat;}} color={TEAM_COLORS[id]} transparent opacity={.18} depthWrite={false} depthTest={false} blending={THREE.AdditiveBlending}/>
      </mesh>
      {corners.map(({sx,sz})=><mesh key={`${sx}:${sz}`} ref={el=>{if(el&&!pylons.current[id].includes(el))pylons.current[id].push(el);}} position={[midX[id]+sx*(halfW/2-.8),.42,sz*(halfH-.8)]}>
        <boxGeometry args={[.5,2,.5]}/>
        <meshBasicMaterial ref={mat=>{if(mat&&!pylonMat.current[id].includes(mat))pylonMat.current[id].push(mat);}} color={TEAM_COLORS[id]} transparent opacity={.22} depthWrite={false} blending={THREE.AdditiveBlending}/>
      </mesh>)}
    </group>)}
    {/* Ground reticle pinned to the pointer, so the half about to be taken is obvious. */}
    <mesh ref={cursor} rotation={[-Math.PI/2,0,0]} position={[0,.18,0]} visible={false} renderOrder={14}>
      <ringGeometry args={[.95,1.12,48]}/>
      <meshBasicMaterial ref={cursorMat} color="#ffffff" transparent opacity={.75} side={THREE.DoubleSide} depthWrite={false} depthTest={false} blending={THREE.AdditiveBlending}/>
    </mesh>
    {briefs&&<>
      <CanvasHtml center position={[midX.red,2.8,0]} zIndexRange={[13,11]} style={{pointerEvents:'none'}}><HalfBrief side="red" robots={robotsFor('red')} {...briefs.red}/></CanvasHtml>
      <CanvasHtml center position={[midX.blue,2.8,0]} zIndexRange={[13,11]} style={{pointerEvents:'none'}}><HalfBrief side="blue" robots={robotsFor('blue')} {...briefs.blue}/></CanvasHtml>
    </>}
  </group>;
}


// Pre-match picker: no dialog and no list — the robot nearest the pointer on the field lights up
// and a click takes it over. Screen-space proximity keeps this independent of the model colliders,
// so a spinning turret or a folded mast can never make a chassis unclickable.
// The same probe serves the in-match Link Start scan: `canvasOnly` drops the pointer whenever it
// sits on cockpit chrome, so a panel docked over the field can never steal a chassis, and `radius`
// widens the catch circle for the overhead view where every chassis is small.
function PickProbe({pick,feed,hover,onPick,onHover,team,radius=82,hysteresis=1.7,canvasOnly=false,dataKey='pickHover'}:{pick:boolean;feed:MutableRefObject<RenderFeed>;hover:MutableRefObject<string|null>;onPick?:(id:string)=>void;onHover?:(id:string|null)=>void;team?:TeamId;radius?:number;hysteresis?:number;canvasOnly?:boolean;dataKey?:string}){
  const {camera,gl,size}=useThree();
  const pointer=useRef({x:-9999,y:-9999});
  useEffect(()=>{
    // A cockpit receives high-rate pointer-lock motion. Only an active picker needs layout reads.
    if(!pick){pointer.current={x:-9999,y:-9999};return;}
    const el=gl.domElement;
    const move=(event:PointerEvent)=>{
      if(canvasOnly&&event.target!==el){pointer.current={x:-9999,y:-9999};return;}
      const rect=el.getBoundingClientRect();pointer.current={x:event.clientX-rect.left,y:event.clientY-rect.top};
    };
    window.addEventListener('pointermove',move,{passive:true});
    return()=>window.removeEventListener('pointermove',move);
  },[pick,gl,canvasOnly]);
  // The click is taken from the canvas itself instead of a three.js raycast: the same proximity that
  // drives the highlight decides the target, so a chassis is clickable exactly where it lights up.
  useEffect(()=>{
    if(!pick)return;
    const down=(event:PointerEvent)=>{if(event.button===0&&hover.current)onPick?.(hover.current);};
    gl.domElement.addEventListener('pointerdown',down);
    return()=>gl.domElement.removeEventListener('pointerdown',down);
  },[pick,gl,onPick,hover]);
  const v=useMemo(()=>new THREE.Vector3(),[]),reported=useRef<string|null>(null),scores=useRef(new Map<string,number>());
  // The settled chassis is latched together with the pointer position that picked it: while the
  // pointer rests there the camera may glide in without the projection shifting the choice around.
  const latch=useRef({id:null as string|null,x:0,y:0});
  useFrame(()=>{
    if(!pick){hover.current=null;latch.current.id=null;return;}
    const f=feed.current.frame;if(!f)return;
    const {width:w,height:h}=size,{x,y}=pointer.current;
    if(latch.current.id&&Math.hypot(x-latch.current.x,y-latch.current.y)<=16){
      // Pointer is resting: keep the latched chassis while the camera glides in to inspect it.
    }else{
      // Only chassis that are actually on screen can be taken: with the camera pushed in on one robot
      // the others must not steal the pointer through an off-screen projection.
      let best:string|null=null,bestScore=1;
      scores.current.clear();
      for(const r of f.robots){
        if(r.role==='aerial')continue;
        if(team&&r.team!==team)continue;
        const wx=r.x-f.arena.width/2,wz=r.y-f.arena.height/2;
        v.set(wx,(r.z??0)+0.35,wz).project(camera);
        if(v.z>1)continue;
        const sx=(v.x*.5+.5)*w,sy=(-v.y*.5+.5)*h;
        if(sx<-30||sx>w+30||sy<-30||sy>h+30)continue;
        const near=THREE.MathUtils.clamp(1.5-Math.hypot(wx-camera.position.x,wz-camera.position.z)/22,.6,1.5);
        const score=Math.hypot(sx-x,sy-y)/(radius*near);
        scores.current.set(r.id,score);
        if(score<bestScore){bestScore=score;best=r.id;}
      }
      // Hysteresis: a settled chassis keeps the highlight until the pointer is clearly nearer to
      // another one or leaves it, so neighbours never trade the choice back and forth. The overhead
      // scan turns it off (`hysteresis` 1) because there the pointer must simply follow the nearest
      // chassis instead of holding on to the first one it crossed.
      const settled=latch.current.id,settledScore=settled?scores.current.get(settled):undefined;
      if(settled&&settledScore!==undefined){
        if(settledScore<=1)best=settled;
        else if(hysteresis>1&&bestScore>=settledScore*.62)best=settledScore<=hysteresis?settled:null;
      }
      hover.current=best;
      latch.current={id:best,x,y};
    }
    const settledId=hover.current;
    // Also published on the canvas so the picker is testable without reading three.js state.
    gl.domElement.dataset[dataKey]=settledId??'';
    // The hovered chassis also drives a DOM card, so the report is pushed only when it changes.
    if(settledId!==reported.current){reported.current=settledId;onHover?.(settledId);}
  });  return null;
}

// Seeking or starting a match with the same assets does not change the
// shader set. Warm only on asset changes or after a lost WebGL context.
function Prewarm({signature}:{signature:string}){
  const {gl,scene,camera}=useThree(),done=useRef('');
  const field=useRef<ReturnType<typeof bakeFieldShadows>>(undefined);
  const shadowSize=qualityPresets[useRenderQuality()].shadow;
  useLayoutEffect(()=>{
    const reset=()=>{
      field.current?.dispose();field.current=undefined;
      delete scene.userData.staticShadowTriangles;
      done.current='';
    };
    const lost=()=>{reset();releaseSceneBuffers(scene);};
    gl.domElement.addEventListener('webglcontextlost',lost);
    return ()=>{gl.domElement.removeEventListener('webglcontextlost',lost);reset();};
  },[gl,scene,shadowSize,signature]);
  useFrame(()=>{
    if(done.current===signature||gl.getContext().isContextLost())return;
    done.current=signature;
    field.current=bakeFieldShadows(gl,scene);
    scene.userData.staticShadowTriangles=field.current?.triangles??0;
    try{warmScene(gl,scene,camera);}
    catch(error){console.warn('Falling back to on-demand shader compilation',error);}
  },.75);
  return null;
}

function ArenaSceneView({frame,feed,mode,selected,homeRevision=0,onOrbitStart,lockFpv=false,audio,onSelect,onCanvas,onRender,shot,pilot,pick,onPick,onPickHalf,onPickHalfHover,onPickHover,pickView,linkPick,onLinkPick,onLinkHover,briefs,quiet=false}:{quiet?:boolean;homeRevision?:number;onOrbitStart?:()=>void;frame:Frame;lockFpv?:boolean;feed:MutableRefObject<RenderFeed>;mode:CameraMode;selected:string;audio?:ArenaAudio;onSelect:(id:string)=>void;onCanvas:(canvas:HTMLCanvasElement)=>void;onRender:()=>void;shot?:IntroShot|null;pilot?:string|null;pick?:boolean;onPick?:(id:string)=>void;onPickHalf?:(team:TeamId)=>void;onPickHalfHover?:(zone:TeamId|null)=>void;onPickHover?:(id:string|null)=>void;pickView?:PickView|null;linkPick?:boolean;onLinkPick?:(id:string)=>void;onLinkHover?:(id:string|null)=>void;briefs?:HalfBriefs|null}){
  // A pilot sees the field through a first-person HUD, so the broadcast plates — enemy health bars,
  // structure bars, mechanism prompts — are switched off with the same flag. `quiet` does it for the
  // empty field before a match, where every plate would read full or zero.
  if(lockFpv){
    mode='fpv';
    if(pilot)selected=pilot;
    shot=null;
    pickView=null;
    pick=linkPick=false;
  }
  const hud=!pilot&&!lockFpv&&!quiet;
  function retry(){for(const url of new Set([frame.arena.asset,outpostAsset(frame),runeAsset(frame)??'/assets/rune-ch4v2.glb',...Object.values(frame.arena.structure_assets||{}),...frame.robots.map(r=>r.model_asset||`/assets/robot-${r.role}.glb`),...frame.robots.filter(r=>r.drones?.length&&r.model_asset).map(r=>r.model_asset!.replace('/robot-','/drone-'))]))useGLTF.clear(url);}
  // Hover state lives in a ref: the picker must not re-render the whole scene tree as the pointer
  // travels from chassis to chassis. Link Start keeps its own ref so the two probes never share one.
  const hoverPick=useRef<string|null>(null),hoverLink=useRef<string|null>(null);
  return   <SceneBoundary onRetry={retry} audio={audio}><Canvas className="arena-canvas" shadows="percentage" dpr={INITIAL_DPR} camera={{position:BROADCAST_EYE,fov:42,near:.1,far:220}} gl={{antialias:true,powerPreference:'high-performance',stencil:false}} onCreated={({gl,scene})=>{gl.shadowMap.autoUpdate=false;gl.toneMapping=THREE.ACESFilmicToneMapping;gl.toneMappingExposure=1.18;scene.background=new THREE.Color('#05070b');scene.fog=new THREE.Fog('#05070b',55,150);
    // Where the draw calls come from, on demand: the render tree is deeply nested, so a flat mesh
    // count says nothing about which subtree to attack. Bucketing by the nearest named ancestor (or the
    // top-level child) is what turns "1175 calls" into "the venue is 400 of them", and the name-stem
    // histogram breaks the leftover "(unnamed)" bucket down by the mesh names the assets actually use.
    (window as unknown as {arenaScene?:THREE.Scene}).arenaScene=scene;
    (window as unknown as {arenaCensus?:()=>unknown}).arenaCensus=()=>{      const buckets=new Map<string,{meshes:number;casters:number;tris:number}>();
      const stems=new Map<string,number>();
      const add=(map:Map<string,{meshes:number;casters:number;tris:number}>,key:string,mesh:THREE.Mesh,tris:number)=>{
        const b=map.get(key)??{meshes:0,casters:0,tris:0};
        b.meshes++;if(mesh.castShadow)b.casters++;b.tris+=tris;map.set(key,b);
      };
      scene.traverse(o=>{
        const mesh=o as THREE.Mesh;if(!mesh.isMesh)return;
        const tris=mesh.geometry.index?mesh.geometry.index.count/3:(mesh.geometry.attributes.position?.count??0)/3;
        let named:THREE.Object3D|null=null;
        for(let p:THREE.Object3D|null=mesh;p;p=p.parent)if(p.name){named=p;break;}
        add(buckets,named?.name??'(unnamed)',mesh,tris);
        stems.set(mesh.name.replace(/\d+$/,'#')||'(empty)',(stems.get(mesh.name.replace(/\d+$/,'#')||'(empty)')??0)+1);
      });
      return {
        ancestors:[...buckets].map(([name,b])=>({name,meshes:b.meshes,casters:b.casters,tris:Math.round(b.tris)})).sort((a,b)=>b.meshes-a.meshes).slice(0,20),
        names:[...stems].sort((a,b)=>b[1]-a[1]).slice(0,20),
      };
    };}}>
    <PickProbe pick={!!pick&&pickView?.stage==='robot'} feed={feed} hover={hoverPick} onPick={onPick} onHover={onPickHover} team={pickView?.stage==='robot'?pickView.team:undefined}/>
    {/* Link Start scans the overhead field: every chassis of both teams in reach, and the pointer
        resting on the cockpit rail or its panel counts as no pointer at all. */}
    <PickProbe pick={!!linkPick} feed={feed} hover={hoverLink} onPick={onLinkPick} onHover={onLinkHover} radius={46} hysteresis={1} canvasOnly dataKey="linkHover"/>
    {pickView?.stage==='side'&&onPickHalf&&<HalfPicker feed={feed} onPick={onPickHalf} onHover={onPickHalfHover} briefs={briefs}/>}
    {frameSeason(frame)==='2027'?<FieldLights2027/>:<><hemisphereLight args={['#e4eefb','#1c2128',1.9]}/><ambientLight intensity={.22}/><Sun/></>}<directionalLight position={[-18,12,-14]} color="#9fb9ff" intensity={1.1}/><directionalLight position={[18,9,14]} color="#c9b8ff" intensity={.45}/>
    <Venue season={frameSeason(frame)}/>
    <Suspense fallback={<CanvasLoading><div className="scene-loading">载入战场…</div></CanvasLoading>}><Prewarm signature={sceneSignature(frame)}/><ArenaMap frame={frame} feed={feed}/><BaseModel team="red" feed={feed} url={frame.arena.structure_assets?.base||'/assets/base.glb'}/><BaseModel team="blue" feed={feed} url={frame.arena.structure_assets?.base||'/assets/base.glb'}/>{frame.outposts&&<><OutpostModel team="red" feed={feed} url={outpostAsset(frame)}/><OutpostModel team="blue" feed={feed} url={outpostAsset(frame)}/></>}{frame.runes&&<><RuneModel team="red" feed={feed} url={runeAsset(frame)}/><RuneModel team="blue" feed={feed} url={runeAsset(frame)}/></>}{frame.arena.structure_assets?.core&&frame.arena.assembly_frames&&<><TechCore team="red" feed={feed} url={frame.arena.structure_assets.core}/><TechCore team="blue" feed={feed} url={frame.arena.structure_assets.core}/></>}{frame.robots.map(r=><RobotModel key={r.id} id={r.id} role={r.role} team={r.team} shot={shot} url={r.model_asset||`/assets/robot-${r.role}.glb`} feed={feed} selected={selected} onSelect={onSelect} hidden={mode==='fpv'&&r.id===selected} hover={hoverPick} pick={pick} onPick={onPick}/>)}{frame.robots.filter(r=>r.drones?.length&&r.model_asset).flatMap(r=>r.drones!.map(d=><DroneModel key={d.id} shot={shot?.segment.kind==='robot'&&shot.segment.id===r.id?shot:null} robot={r.id} droneId={d.id} team={r.team} url={r.model_asset!.replace('/robot-','/drone-')} feed={feed} selected={selected} onSelect={onSelect}/>))}</Suspense>
    {/* The world-space plates are DOM overlays (drei `Html`): a pilot has none of them, so they
        are unmounted rather than hidden, which saves both the per-frame DOM updates and the
        broadcast readouts a pilot must not see. */}
    {hud&&<group visible={!shot}>{frame.robots.map(r=><RobotHud key={r.id} id={r.id} team={r.team} feed={feed} focus={selected===r.id} onSelect={onSelect}/>)}
    {(['red','blue'] as const).map(team=><group key={team}><StructureHud team={team} kind="base" feed={feed}/>{frame.outposts&&<StructureHud team={team} kind="outpost" feed={feed}/>}</group>)}</group>}
    {hud&&<CombatText feed={feed}/>}{hud&&frame.runes&&<><RuneBoard feed={feed}/><RuneBurst feed={feed}/></>}
    {hud&&(['red','blue'] as const).map(team=><MechanismHud key={team} team={team} kind="outpost" feed={feed}/>)}
    {/* The capture plate belongs to the world rather than the broadcast furniture: a pilot in a
        third-person view still sees the base-armour countdown on the enemy plateau, and the first
        person lens (or an intro shot) hides it. */}
    {(['red','blue'] as const).map(team=><FortressWarning key={team} defender={team} feed={feed} hidden={mode==='fpv'||!!shot}/>)}
    {shot&&<Showcase frame={frame} shot={shot}/>}
    <SightRig/><Effects feed={feed}/><Director homeRevision={homeRevision} onOrbitStart={onOrbitStart} lockFpv={lockFpv} mode={mode} selected={selected} feed={feed} audio={audio} onCanvas={onCanvas} onRender={onRender} shot={shot} pilot={pilot} hud={hud} pickView={pickView} pickHover={hoverPick} linkHover={linkPick?hoverLink:undefined}/>
  </Canvas></SceneBoundary>;
}
// The scene only needs a new React pass when its structure changes (match, lineup, camera mode);
// per-tick robot motion is read from `feed` inside the render loop.
export const ArenaScene=memo(ArenaSceneView,(a,b)=>
  a.homeRevision===b.homeRevision&&a.onOrbitStart===b.onOrbitStart&&a.quiet===b.quiet
  &&a.feed===b.feed&&a.lockFpv===b.lockFpv&&a.mode===b.mode&&a.selected===b.selected&&a.pilot===b.pilot&&a.shot===b.shot
  &&a.pick===b.pick&&a.onPick===b.onPick&&a.onPickHalf===b.onPickHalf&&a.onPickHalfHover===b.onPickHalfHover&&a.onPickHover===b.onPickHover&&a.pickView===b.pickView&&a.briefs===b.briefs
  &&a.linkPick===b.linkPick&&a.onLinkPick===b.onLinkPick&&a.onLinkHover===b.onLinkHover
  &&a.audio===b.audio&&a.onSelect===b.onSelect&&a.onCanvas===b.onCanvas&&a.onRender===b.onRender
  &&sceneSignature(a.frame)===sceneSignature(b.frame));
