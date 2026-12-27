import * as THREE from 'three';
import type {ArmHardware,Robot} from './types';

// Without an assigned seat, a 2732 uses the infantry number 3 and a 305 does too.
export function modelNumber(model:number){
  return model>=2700&&model<2800?Math.floor(model/10)%10:model>=100?Math.floor(model/100):model;
}

// The matrix pattern is an approximation pending the final 2027 glyph sheet.
// Sample the digit at cell centres up close. Integrate back to a continuous
// glyph as the cells go sub-pixel, so distant numbers never sparkle.
export function applyArmorNumber(asset:THREE.Object3D,slot:string){
  const mounts:THREE.Object3D[]=[],lights:THREE.MeshStandardMaterial[]=[];
  asset.traverse(node=>{
    if(node.name.startsWith('ArmorNumber')&&!(node instanceof THREE.Mesh))mounts.push(node);
    if(node instanceof THREE.Mesh&&node.material.userData?.robotLed)lights.push(node.material);
  });
  if(!mounts.length)return ()=>{};
  const glow=lights[0],canvas=document.createElement('canvas');
  canvas.width=384;canvas.height=256;
  const ctx=canvas.getContext('2d')!;
  ctx.fillStyle='#ffffff';
  ctx.font='bold 248px Arial, sans-serif';
  ctx.textAlign='center';
  const metrics=ctx.measureText(slot);
  ctx.fillText(slot,192,128+(metrics.actualBoundingBoxAscent-metrics.actualBoundingBoxDescent)/2,192);
  const texture=new THREE.CanvasTexture(canvas);
  texture.anisotropy=4;
  const matrix=mounts[0].userData.display==='matrix';
  const spacing=1000*(mounts[0].userData.lamp_spacing_m??.157);
  const geometry=new THREE.PlaneGeometry((spacing+35)/1000,.128).rotateX(-Math.PI/2);
  const material=new THREE.ShaderMaterial({
    transparent:true,depthWrite:false,toneMapped:false,
    uniforms:{
      digits:{value:texture},halfGap:{value:spacing*.5},matrixPanel:{value:matrix},
      led:{value:glow?.emissive??new THREE.Color(0)},
      power:{get value(){return glow?.emissiveIntensity??0;}},
    },
    vertexShader:`varying vec2 film;
      void main(){film=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,
    fragmentShader:`varying vec2 film;
      uniform sampler2D digits;
      uniform vec3 led;
      uniform float power,halfGap;
      uniform bool matrixPanel;
      void main(){
        vec2 p=(film-.5)*vec2(halfGap*2.+35.,128.);
        vec2 mm=abs(p);
        float digit=texture2D(digits,p/vec2(129.,96.)+.5).a;
        float intensity=clamp((power-.14)*.78,0.,1.);
        if(matrixPanel){
          vec2 cell=p/3.6+.5;
          float footprint=max(length(dFdx(cell)),length(dFdy(cell)));
          vec2 uv=floor(cell)*3.6/vec2(129.,96.)+.5;
          float sampleMask=texture2D(digits,uv).a;
          float f=max(.035,footprint*.45);
          float dotMask=1.-smoothstep(.367-f,.367+f,length(fract(cell)-.5));
          float lit=mix(sampleMask*dotMask,digit, smoothstep(.22,.87,footprint));
          digit=lit*(.04+.96*intensity);
        }
        float d=length(vec2(mm.x-halfGap,max(0.,mm.y-31.)));
        float aa=max(.5,fwidth(d)*.5);
        float core=1.-smoothstep(1.-aa,1.+aa,d);
        float spread=.56*exp2(-.018*d*d)+.18*exp2(-.0038*d*d);
        float alpha=max(digit,(core+spread)*intensity);
        vec3 lamp=led+core*vec3(.93,.82,.68);
        gl_FragColor=vec4(mix(lamp,vec3(.86,.89,.96),digit),clamp(alpha,0.,1.));
        #include <colorspace_fragment>
      }`,
  });
  const labels=mounts.map(node=>{
    const original=node.children.map(child=>[child,child.visible] as const);
    for(const [child] of original)child.visible=false;
    const label=new THREE.Mesh(geometry,material);
    label.position.y=.0015;
    node.add(label);
    return {label,original};
  });
  return()=>{
    for(const {label,original} of labels){
      label.removeFromParent();
      for(const [child,visible] of original)child.visible=visible;
    }
    texture.dispose();geometry.dispose();material.dispose();
  };
}

type FiveBarRig={kind:'five_bar';upper:THREE.Object3D[];lower:THREE.Object3D[];geometry:{hip_height_m:number;upper_m:number;lower_m:number;pivot_x_m:number;pivot_above_hip_m:number}};
type SerialRig={kind:'serial';thigh:THREE.Object3D[];shank:THREE.Object3D[];geometry:{hip_height_m:number;upper_m:number;lower_m:number}};
export type LegRig=(FiveBarRig|SerialRig)&{reader?:THREE.Object3D;rail?:THREE.Object3D};
export function legRig(asset:THREE.Object3D):LegRig|null{
  const raw=asset.userData?.leg_geometry??asset.getObjectByName('Robot')?.userData?.leg_geometry;if(!raw)return null;
  const geometry=typeof raw==='string'?JSON.parse(raw):raw;
  const reader=asset.getObjectByName('FieldInteractionModule'),rail=asset.getObjectByName('ReaderLift');
  // Model side 0 = R (Wheel_0), 1 = L (Wheel_1).
  if(geometry.type==='serial'){
    const thigh=['R','L'].map(n=>asset.getObjectByName(`Leg${n}_Thigh`)),shank=['R','L'].map(n=>asset.getObjectByName(`Leg${n}_Shank`));
    if(thigh.some(o=>!o)||shank.some(o=>!o))return null;
    return {kind:'serial',thigh:thigh as THREE.Object3D[],shank:shank as THREE.Object3D[],geometry,reader,rail};
  }
  const names=['RF','RB','LF','LB'];const upper=names.map(n=>asset.getObjectByName(`Leg${n}_Upper`)),lower=names.map(n=>asset.getObjectByName(`Leg${n}_Lower`));
  if(upper.some(o=>!o)||lower.some(o=>!o))return null;
  return {kind:'five_bar',upper:upper as THREE.Object3D[],lower:lower as THREE.Object3D[],geometry,reader,rail};
}
const angle=(p:number[],q:number[])=>Math.atan2(-(q[0]-p[0]),-(q[1]-p[1]));
function poseReader(rig:LegRig,drop:number){
  const {reader,rail}=rig;
  if(rail&&reader?.userData.ground_height_m){
    const {ground_height_m:height,wheel_radius_m:r,min_length_m:min}=reader.userData;
    reader.position.y=rig.geometry.hip_height_m-Math.max(min??.12,drop)-r+height;
    rail.scale.y=(rail.position.y-reader.position.y-.009)/rail.userData.rest_height_m;
  }
}

type MeasuredLegs=NonNullable<Robot['serial_leg_joints']>;
const blendJoint=(was:number,now:number,u:number)=>{
  const turn=now-was;
  return now-(1-u)*(turn-Math.round(turn/(2*Math.PI))*2*Math.PI);
};

// The shank is parented to the thigh in the GLB. Each wheel is a separate
// chassis child, so reconstruct its centre from those same two blended links.
export function poseSerialJoints(rig:Extract<LegRig,{kind:'serial'}>,wheels:THREE.Object3D[],
                                 previous:MeasuredLegs,now:MeasuredLegs,u:number){
  const {hip_height_m:z,upper_m:a,lower_m:b}=rig.geometry;
  let drop=0;
  for(let k=0;k<2;k++){
    const side=1-k;
    const hip=blendJoint(previous[k][0],now[k][0],u);
    const knee=blendJoint(previous[k][1],now[k][1],u);
    rig.thigh[side].rotation.z=-hip;
    rig.shank[side].rotation.z=-knee;
    const height=a*Math.cos(hip)+b*Math.cos(hip+knee);
    drop+=height;
    wheels[side].position.x=-a*Math.sin(hip)-b*Math.sin(hip+knee);
    wheels[side].position.y=z-height;
  }
  poseReader(rig,drop*.5);
}

// The catalogue, pre-match animation and older replays still describe the
// axle distance and common swing, so solve those poses by inverse kinematics.
export function poseLegs(rig:LegRig,legs:number[],wheels:THREE.Object3D[],hip=0){
  if(legs.length)poseReader(rig,(legs[0]+(legs[1]??legs[0]))*.5*Math.cos(hip));
  if(rig.kind==='serial'){
    const {hip_height_m:z,upper_m:a,lower_m:b}=rig.geometry;
    legs.forEach((raw,engineSide)=>{
      const side=1-engineSide,length=Math.max(Math.abs(a-b)+.002,Math.min(a+b-.002,raw));
      const bend=Math.acos(Math.max(-1,Math.min(1,(a*a+length*length-b*b)/(2*a*length))));
      const pivot=[0,z],knee=[-a*Math.sin(hip+bend),z-a*Math.cos(hip+bend)],axle=[-length*Math.sin(hip),z-length*Math.cos(hip)];
      const au=angle(pivot,knee),al=angle(knee,axle);
      rig.thigh[side].rotation.z=-au;rig.shank[side].rotation.z=-(al-au);
      if(wheels[side]){wheels[side].position.x=axle[0];wheels[side].position.y=axle[1];}
    });
    return;
  }
  const g=rig.geometry,pivotZ=g.hip_height_m+g.pivot_above_hip_m;
  // Engine leg 0 is the right (-y) leg; the mirrored model draws it as the 'L' side, Wheel_1.
  legs.forEach((length,engineSide)=>{
    const side=1-engineSide,axle=[0,g.hip_height_m-length];
    [[g.pivot_x_m,1],[-g.pivot_x_m,-1]].forEach(([px,out],k)=>{
      const pivot=[px,pivotZ],dx=axle[0]-pivot[0],dz=axle[1]-pivot[1],d=Math.max(1e-6,Math.hypot(dx,dz));
      const cos=Math.max(-1,Math.min(1,(g.upper_m**2+d*d-g.lower_m**2)/(2*g.upper_m*d))),a=Math.atan2(dz,dx)+out*Math.acos(cos);
      const knee=[pivot[0]+g.upper_m*Math.cos(a),pivot[1]+g.upper_m*Math.sin(a)],au=angle(pivot,knee),al=angle(knee,axle);
      rig.upper[side*2+k].rotation.z=-au;rig.lower[side*2+k].rotation.z=-(al-au);
    });
    if(wheels[side])wheels[side].position.y=axle[1];
  });
}


// The model's bind pose is already stowed. In particular, the lift translation
// is not its zero point and can differ between two arms on the same robot.
export function armRig(asset:THREE.Object3D,prefix=''){
  const get=(key:string)=>asset.getObjectByName(prefix+key);
  const slew=get('ArmSlew'),lift=get('ArmLift'),reach=get('ArmReach');
  const yaw=get('ArmWristYaw'),pitch=get('ArmWristPitch'),roll=get('ArmWristRoll');
  if(!slew||!lift||!reach||!yaw||!pitch||!roll)return null;
  return {slew,lift,reach,yaw,pitch,roll,stages:['','2','3'].map(i=>get('ArmMastStage'+i)),
    slides:[1,2,3,4].map(i=>get('ArmSlide_'+i)),jaws:[0,1].map(i=>get('GripperJaw_'+i))};
}
type ArmRig=NonNullable<ReturnType<typeof armRig>>;
export function poseArm(rig:ArmRig,spec:ArmHardware,q:number[]){
  // Rust X,Y,Z -> Three X,Z,Y. Yaw and roll reverse under this reflection.
  const [x,y,z]=spec.base_m;
  rig.slew.position.set(x,z,y);
  rig.slew.rotation.y=-q[0];
  const height=spec.shoulder_rest_z_m-z+q[1];
  rig.lift.position.y=height;
  rig.reach.position.x=q[2];
  const span=Math.max(.024,height-.185)/3;
  rig.stages.forEach((node,i)=>{
    if(!node)return;
    const rest=node.userData.guide_height_m;
    if(!rest){node.position.y=q[1]/2;return;}
    node.position.y=.185+i*span;
    node.scale.y=span/rest;
  });
  rig.slides.forEach((node,i)=>{if(node)node.position.x=.122+(q[2]-.154)*(i+1)/4;});
  rig.yaw.rotation.y=-q[3];rig.pitch.rotation.z=-q[4];rig.roll.rotation.x=-q[5];
  const spacing=(rig.slides[0] ? .028 : .018)+q[6]*spec.jaw_travel_m;
  rig.jaws.forEach((jaw,k)=>{if(jaw)jaw.position.z=(k?-1:1)*spacing;});
}

export function gunRig(asset:THREE.Object3D){
  const masts:THREE.Object3D[]=[];
  asset.traverse(o=>{if(o.name==='LocatorMast'||/^FoldMast_(?:\d+|Screw)$/.test(o.name))masts.push(o);});
  return {masts,locator:asset.getObjectByName('PositioningModule'),elevator:asset.getObjectByName('GunElevator'),turret:asset.getObjectByName('Turret'),
    pitch:asset.getObjectByName('GunPitch')};
}
type GunRig=ReturnType<typeof gunRig>;
export function poseGun(rig:GunRig,yaw:number,elevation:number,drop:number,progress:number){
  if(rig.turret)rig.turret.rotation.y=-yaw;
  if(rig.pitch)rig.pitch.rotation.z=elevation;
  if(rig.elevator)rig.elevator.position.y=-drop;
  const t=Math.min(1,Math.max(0,progress));
  if(rig.locator?.userData.folded_top_m){
    const {rest_top_m:rest,folded_top_m:folded}=rig.locator.userData;
    rig.locator.position.y=rest+(folded-rest)*t;
  }
  for(const node of rig.masts){
    const {rest_height_m:rest,folded_height_m:folded,base_z_m:z}=node.userData;
    if(!rest)continue;
    const height=rest+(folded-rest)*t;
    node.scale.y=height/rest;node.position.y=z+height/2;
  }
}

export function wheelRig(asset:THREE.Object3D){
  const wheels:THREE.Object3D[]=[];
  asset.traverse(o=>{if(/^Wheel_\d+$/.test(o.name)&&!(o instanceof THREE.Mesh))wheels.push(o);});
  wheels.sort((a,b)=>Number(a.name.slice(6))-Number(b.name.slice(6)));
  const modules=wheels.map((_,i)=>({
    carrier:asset.getObjectByName('Suspension_'+i),steering:asset.getObjectByName('SteerModule_'+i),
    pin:asset.getObjectByName('Kingpin_'+i),
  }));
  return {wheels,modules,legs:legRig(asset)};
}
type Wheels=ReturnType<typeof wheelRig>;
export function poseWheel(rig:Wheels,i:number,radius:number,stroke:number,steer:number){
  const {carrier,steering,pin}=rig.modules[i];
  if(steering)steering.rotation.y=-steer;
  if(!carrier){
    // Historical GLBs keep the hub directly below the steering or chassis joint.
    rig.wheels[i].position.y=(steering?0:radius)+stroke;
    return;
  }
  carrier.position.y=radius+stroke;
  if(pin){
    const {seat_z_m:top,hub_z_m:cap}=pin.userData;
    const height=Math.max(.001,top-cap-carrier.position.y);
    pin.position.y=top-height*.5;
    pin.scale.y=height/(top-cap-radius);
  }
}

// Catalogue cameras show a loaded hangar. Live flight uses the simulation
// poses instead, so the preview copies must never be added to a shared GLB.
export function dockedCraft(hangar:THREE.Object3D,template:THREE.Object3D){
  const bays:THREE.Object3D[]=[];
  hangar.traverse(node=>{if(/^DroneBay_\d+$/.test(node.name))bays.push(node);});
  return bays.sort((a,b)=>a.name.localeCompare(b.name)).map((bay,index)=>{
    const craft=index?template.clone(true):template;
    const height=bay.userData.centre_z_m??bay.position.y;
    craft.position.copy(bay.position);craft.position.y=height;
    const rotors:THREE.Object3D[]=[];
    craft.traverse(node=>{if(/^Rotor_\d+$/.test(node.name))rotors.push(node);});
    return {craft,rotors,height};
  });
}

// Inspection is an unpowered setup, separate from the live rig. Always start
// with a raw GLB clone: rigid batching in a match intentionally welds the
// latched carriers to the chassis. No inspection flag enters a control packet.
export function transportPose(source:THREE.Object3D){
  const model=source.clone(true);
  const root=model.getObjectByName('Robot');
  const get=(name:string)=>model.getObjectByName(name);
  get('LauncherModule')?.removeFromParent();
  for(const k of [0,1])get('CarriedUnit_'+k)?.removeFromParent();
  const wheels=wheelRig(model);
  const length=root?.userData.transport_leg_m;
  if(wheels.legs&&length){
    poseLegs(wheels.legs,[length,length],wheels.wheels,wheels.legs.kind==='serial'?Math.PI:0);
    for(const face of [1,3]){
      const mount=get('ArmorMount_'+face),rail=get('InspectionRail_'+face);
      if(!mount||!rail)continue;
      mount.position.z=(face===1?-1:1)*mount.userData.transport_radius_m;
      mount.position.y=mount.userData.transport_height_m;
      rail.rotation.z=-rail.userData.transport_pitch_rad;
      rail.scale.x=rail.userData.packed_length_m/rail.userData.locked_length_m;
    }
  }
  const sensor=get('MuzzleSpeedModule');
  if(!wheels.legs&&sensor?.userData.calibre_mm===17&&sensor.position.x+sensor.userData.length_m>.25){
    wheels.modules.forEach(({carrier},i)=>{if(carrier)poseWheel(wheels,i,carrier.position.y,.034,0);});
  }
  const receiver=get('PositioningModule'),first=get('ReceiverSection_1');
  if(receiver?.userData.packed_m&&first){
    receiver.position.y=receiver.userData.packed_m;
    const stroke=(receiver.position.y-.016-first.userData.out_m)/2;
    first.position.y=stroke;
    const last=get('ReceiverSection_2');
    if(last)last.position.y=2*stroke;
  }
  model.updateMatrixWorld(true);
  return model;
}
