import * as THREE from 'three';
import {useEffect,useMemo,useRef} from 'react';
import {useFrame} from '@react-three/fiber';
import type {Frame,Robot} from './types';
import type {IntroShot} from './ArenaScene';
import {demoRig,introBeat,introMotion,introStunt} from './intro';
import {TACTIC_APPROACH} from './tactics';
import {TacticsField} from './TacticsField';

export function shotProgress(shot:IntroShot){
  const sample=shot.clock.current;
  const extra=sample.paused?0:THREE.MathUtils.clamp((performance.now()-sample.at)/1000,0,.22);
  return Math.min(1,sample.progress+extra/shot.length);
}

const ease=(p:number)=>p*p*(3-2*p);
const top=new THREE.Vector3();
const PI=Math.PI;

// Lenses are set explicitly for every edit. The director restores the normal
// projection when the slate is dismissed. Positions are in field metres.
export function introCamera(shot:IntroShot,u:number,frame:Frame,camera:THREE.Camera,look:THREE.Vector3){
  const s=shot.segment,cam=camera as THREE.PerspectiveCamera;
  const e=ease(u);
  let lens=42,roll=0;
  if(s.kind==='open'){
    if(u<.31){
      const p=ease(u/.31);
      camera.position.set(-7.4+p*4.65,1.92+p*2.03,-3.1-p*1.28);
      look.set(.2,2.42,0);lens=37-p*4;
    }else if(u<.58){
      const p=ease((u-.31)/.27);
      camera.position.set(6.6-p*2.25,3.35-p*1.65,3.2+p*.92);
      look.set(.1,2.12,0);lens=39;
    }else{
      const p=ease((u-.58)/.42);
      camera.position.set(5.1*(1-p),7.3+10*p,10+11*p);
      look.set(0,.7,0);lens=45;
    }
  }else if(s.kind==='team'){
    const side=s.team==='red'?1:-1;
    if(u<.5){
      const p=ease(u*2);
      camera.position.set(side*(-4.9-3.4*p),4.2-1.7*p,side*(5.3-3.2*p));
      look.set(side*-10.38,.85,0);lens=42;
    }else{
      const p=ease((u-.5)*2);
      camera.position.set(-7.6*side,.65+1.35*p,side*(3.4-5.45*p));
      look.set(-10.6*side,.66,side*(1-p*2));lens=47;
    }
  }else if(s.kind==='tactics'){
    // Crane up from the pose the team card ends on to a plan view, framed beside the caption panel
    // (left for red, right for blue) and above the phase strip.
    const side=s.team==='red'?1:-1,rise=ease(Math.min(1,u/TACTIC_APPROACH)),drift=Math.max(0,u-TACTIC_APPROACH);
    lens=36;
    const aspect=Math.max(.6,cam.aspect||16/9),stage=1920/aspect;
    const scale=Math.max(24,Math.min(40,(stage-360)/14.2));
    const distance=1920/scale/(2*Math.tan(THREE.MathUtils.degToRad(lens/2))*aspect)*(1-.02*drift);
    const cx=-side*268/scale,cz=1.35,pitch=THREE.MathUtils.degToRad(66);
    camera.position.set(-7.6*side,2,-2.05*side).lerp(top.set(cx,distance*Math.sin(pitch),cz+distance*Math.cos(pitch)),rise);
    look.set(-10.6*side,.66,-side).lerp(top.set(cx,0,cz),Math.min(1,rise*1.25));
    lens=47+(lens-47)*rise;
  }else if(s.kind==='faceoff'){
    camera.position.set(-8*(1-e),19.3-5.4*e,21.5-4.7*e);
    look.set(0,.35,-.65);lens=44;
  }else{
    const r=frame.robots.find(v=>v.id===s.id);
    if(!r)return;
    const hw=frame.robot_models?.[String(r.model_slot??r.slot)],dims=hw?.stowed_m||[.6,.6,.5];
    const kind=demoRig(r,hw),hangar=kind==='hangar',arm=kind==='arm';
    const {cycle,cut,local}=introBeat(u,shot.length);
    const sign=(s.index+cycle)%2?-1:1;
    const p=.35*local+.65*ease(local);
    const movement=introMotion(s,u,shot.length,r)!;
    const stunt=introStunt(u,shot.length,kind);
    const span=Math.max(dims[0],dims[1],dims[2]*.85,.52),tall=dims[2]||.6;
    const x=r.x-frame.arena.width/2,z=r.y-frame.arena.height/2,y=r.z||0;
    let az=0,dist=1,h=0,focus=.45*tall;
    // Long lens reveal, mechanical insert, full-body action and end portrait.
    switch(cut){
      case 0:
        az=sign*(.98-.52*p);
        dist=span*(4.25-1.24*p);h=span*(1.06-.45*p);
        focus=tall*.48;lens=40-p*5;break;
      case 1:
        az=-sign*(.48+.62*p);
        dist=span*(2.44-.34*p);h=span*(.5+.71*p);
        focus=hangar ? .31:arm?tall*.81:kind==='jump'?tall*.32:tall*.73;
        lens=34-4*p;roll=.035*sign*(1-p);break;
      case 2:
        az=sign*(1.08-.81*p);
        dist=span*(3.55-.48*Math.sin(PI*p));h=span*(1.86-1.06*p);
        focus=hangar ? .265:arm?tall*.64:tall*.46;
        lens=42-3*p;break;
      default:
        az=-sign*(.78-.39*p);h=span*(.83+.7*p);
        dist=span*(2.94+.91*p);focus=tall*.47;lens=36;
    }
    if(hangar){
      // Look down into the dock on the centre gantry, above the rail.
      h+=cut===1 ? .22:.34;
      focus=Math.max(focus,.18);
      az*=.68;
    }
    if(kind==='air'){h*=.68;dist*=1.14;}
    const a=r.heading+az;
    const travel=movement.advance-stunt.recoil;
    const px=x+Math.cos(r.heading)*travel-Math.sin(r.heading)*stunt.lateral;
    const pz=z+Math.sin(r.heading)*travel+Math.cos(r.heading)*stunt.lateral;
    const dx=Math.cos(a)*dist,dz=Math.sin(a)*dist;
    // Lift over neighbours instead of filming through a second chassis.
    for(const other of frame.robots){
      if(other===r||Math.abs(other.z-y)>1.25)continue;
      const ox=other.x-r.x,oz=other.y-r.y,t=(ox*dx+oz*dz)/(dist*dist);
      if(t<=.06||t>1.35)continue;
      const edge=Math.hypot(ox-dx*t,oz-dz*t);
      const weight=(1-THREE.MathUtils.smoothstep(edge,.34,.86))*(1-THREE.MathUtils.smoothstep(t,.96,1.35));
      const above=other.z-y+(frame.robot_models?.[String(other.model_slot??other.slot)]?.stowed_m[2]??.6)+.22;
      h+=Math.max(0,focus+(above-focus)/Math.max(.34,t)-h)*weight;
    }
    const rise=stunt.height+stunt.stride+movement.hover;
    const halfX=frame.arena.width*.5-.08,halfZ=frame.arena.height*.5-.08;
    camera.position.set(THREE.MathUtils.clamp(px+dx,-halfX,halfX),y+h+rise*.48,
      THREE.MathUtils.clamp(pz+dz,-halfZ,halfZ));
    look.set(px,y+focus+rise*.84,pz);
  }
  camera.up.set(0,1,0);
  camera.lookAt(look);
  if(roll)camera.rotateZ(roll);
  if(cam.fov!==lens){cam.fov=lens;cam.updateProjectionMatrix();}
}

const vertex=`
 varying vec2 coord;
 void main(){coord=uv*2.-1.;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}
`;
const floorFragment=`
 varying vec2 coord;
 uniform float phase,burst,scan;
 uniform vec3 tint;
 float band(float d,float w){return 1.-smoothstep(w,w+max(.002,fwidth(d)),abs(d));}
 void main(){
  float r=length(coord),a=atan(coord.y,coord.x),angle=a/6.283185+.5;
  float cut=step(.16,fract(angle*3.+phase*.08));
  float fine=step(.62,fract(angle*84.-phase*.4));
  float marks=step(.87,fract(angle*12.+phase*.22));
  float edge=band(r-.706,.006)*cut+.55*band(r-.68,.002);
  float line=.5*band(r-.75,.018)*fine+band(r-.776,.014)*marks;
  float beam=pow(max(0.,cos(a-phase*2.2)),15.)*smoothstep(.21,.7,r)*step(r,.707);
  float glow=.21*exp(-21.*abs(r-.704))+.15*(1.-smoothstep(.08,.7,r));
  float shock=band(r-.31-.62*burst,.011)*(1.-burst);
  float gate=smoothstep(.35,.8,cos(a*2.+phase));
  float value=(edge+line+.18*beam+glow)*scan+shock;
  gl_FragColor=vec4(mix(tint,vec3(1.),gate*.28+marks*.13),value*.92);
 }
`;
const veilFragment=`
 varying vec2 coord;
 uniform vec3 tint;
 uniform float phase,scan;
 void main(){
  float x=coord.x,y=coord.y*.5+.5;
  float ring=1.-smoothstep(.003,.02,abs(y-scan));
  float rim=pow(abs(sin(x*3.14159+phase)),10.);
  float trail=exp(-abs(y-scan)*8.)*step(y,scan);
  float comb=step(.83,fract(y*57.+phase*.18));
  float a=(.3*ring+trail*(.035+.18*rim+.06*comb))*smoothstep(0.,.1,scan)*(1.-smoothstep(.88,1.,scan));
  gl_FragColor=vec4(tint,a);
 }
`;

const MAX_SPARKS=54;
const amber=new THREE.Color('#ffdba3');
const red=new THREE.Color('#ff3626'),blue=new THREE.Color('#168aff');
const dummy=new THREE.Object3D();

// Geometry lives in world space, underneath the HUD. It shares the absolute
// intro time with the gimbal so a skipped or paused cue never has a tail.
export function Showcase({frame,shot}:{frame:Frame;shot:IntroShot}){
  const segment=shot.segment;
  const robot=segment.kind==='robot'?frame.robots.find(r=>r.id===segment.id):undefined;
  if(segment.kind==='tactics'&&shot.plan)return <TacticsField frame={frame} shot={shot} plan={shot.plan} team={segment.team}/>;
  return robot?<Projection robot={robot} frame={frame} shot={shot}/>:null;
}
function Projection({robot:r,frame,shot}:{robot:Robot;frame:Frame;shot:IntroShot}){
  const root=useRef<THREE.Group>(null),particles=useRef<THREE.InstancedMesh>(null);
  const ring=useRef<THREE.Mesh>(null),veil=useRef<THREE.Mesh>(null);
  const fill=useRef<THREE.PointLight>(null);
  const hw=frame.robot_models?.[String(r.model_slot??r.slot)],kind=demoRig(r,hw);
  const dims=hw?.stowed_m??[.6,.6,.6],width=Math.max(.4,dims[0],dims[1]);
  const hangar=kind==='hangar',color=r.team==='red'?red:blue;
  // Whole materials, not a `uniforms` prop: that is copied on mount, so later writes would never reach the GPU.
  const {ground,wall}=useMemo(()=>{
    const shared={vertexShader:vertex,transparent:true,depthWrite:false,toneMapped:false,blending:THREE.AdditiveBlending};
    return {
      ground:new THREE.ShaderMaterial({...shared,fragmentShader:floorFragment,
        uniforms:{tint:{value:color},phase:{value:0},scan:{value:0},burst:{value:1}}}),
      wall:new THREE.ShaderMaterial({...shared,fragmentShader:veilFragment,side:THREE.DoubleSide,
        uniforms:{tint:{value:color},phase:{value:0},scan:{value:0}}}),
    };
  },[color]);
  useEffect(()=>()=>{ground.dispose();wall.dispose();},[ground,wall]);
  const height=hangar ? .72:Math.max(.64,dims[2]+.22);
  useFrame(()=>{
    if(!root.current||!particles.current||!ring.current||!fill.current||!veil.current)return;
    const p=shotProgress(shot),beat=introBeat(p,shot.length);
    const {u}=beat,phase=p*shot.length;
    const strength=Math.min(1,u*19,(1-u)*17);
    const flash=kind==='jump' ? .738:kind==='arm' ? .595:.65;
    const impact=Math.min(1,Math.max(0,(u-flash)*beat.seconds/.59));
    const burst=u>=flash?impact:Math.min(1,u*beat.seconds*1.6);
    const sweep=u<.49?Math.min(1,u/.247):Math.min(1,(u-.49)/.31);
    const slope=THREE.MathUtils.degToRad(frame.arena.floor_slope_deg??0);
    const y=r.z+(hangar ? .009:.005);
    root.current.position.set(r.x-frame.arena.width/2,y,r.y-frame.arena.height/2);
    ring.current.rotation.x=-PI/2+(r.y>frame.arena.height/2?slope:r.y<frame.arena.height/2?-slope:0);
    ground.uniforms.phase.value=phase;ground.uniforms.scan.value=strength;
    ground.uniforms.burst.value=burst;
    wall.uniforms.phase.value=phase;wall.uniforms.scan.value=sweep;
    const power=(1-burst)**2;
    fill.current.position.set(Math.cos(phase)*width*.8,height*.97,Math.sin(phase)*width*.8);
    fill.current.color.copy(color).lerp(amber,power*.67);
    fill.current.intensity=(.62+power*1.24)*strength*width;
    for(let i=0;i<MAX_SPARKS;i++){
      const life=(phase*(.41+(i%13)*.031)+i*.618)%1;
      const a=i*2.39996+.27*phase;
      const radius=width*(.64+.14*Math.sin(i*32)+life*.27);
      const size=(.0016+.0028*((i*37)%11)/10)*strength*Math.sin(life*PI);
      dummy.position.set(Math.sin(a)*radius,height*life*.86,Math.cos(a)*radius);
      dummy.rotation.set(Math.sin(a)*.12,0,Math.cos(a)*.12);
      dummy.scale.set(size,size*(2+power*7),size);
      dummy.updateMatrix();particles.current.setMatrixAt(i,dummy.matrix);
    }
    particles.current.instanceMatrix.needsUpdate=true;
  });
  return <group ref={root}>
    <mesh ref={ring} material={ground} renderOrder={3}>
      <planeGeometry args={[width*2.06,width*2.06]}/>
    </mesh>
    <mesh ref={veil} material={wall} position-y={height/2}>
      <cylinderGeometry args={[width*.78,width*.78,height,48,1,true]}/>
    </mesh>
    <instancedMesh ref={particles} args={[undefined,undefined,MAX_SPARKS]} frustumCulled={false}>
      <boxGeometry args={[1,1,1]}/>
      <meshBasicMaterial color={color} transparent opacity={.9} blending={THREE.AdditiveBlending} toneMapped={false} depthWrite={false}/>
    </instancedMesh>
    <pointLight ref={fill} distance={2.2} decay={2}/>
  </group>;
}

// A sight axis and lock reticle tied to the physical muzzle, or a projected
// test piece tied to the gripper. Local meshes only, never a shot or pickup.
export function ToolProjection({shot,target,reach,grip,team}:{
  shot:IntroShot;target:THREE.Object3D;reach:number;grip:boolean;team:Robot['team'];
}){
  const fixture=useRef<THREE.Group>(null),ring=useRef<THREE.Group>(null);
  const tint=team==='red'?'#ff764e':'#63ddff';
  useFrame(()=>{
    const group=fixture.current;
    if(!group?.parent||!ring.current)return;
    const {cut,local:p}=introBeat(shotProgress(shot),shot.length);
    group.visible=cut===2;
    if(!group.visible)return;
    const amount=Math.min(1,p*5,(1-p)*5);
    target.updateWorldMatrix(true,false);
    group.matrix.copy(group.parent.matrixWorld).invert().multiply(target.matrixWorld);
    group.matrixWorldNeedsUpdate=true;
    ring.current.scale.setScalar(.001+.999*amount);
    ring.current.rotation.x=grip?p*PI*.5:p*PI;
  });
  return <group ref={fixture} matrixAutoUpdate={false}>
    <group position-x={reach}>
      {grip?<group ref={ring} position-x={.025}>
        <mesh>
          <octahedronGeometry args={[.065]}/>
          <meshBasicMaterial color="#ffd987" wireframe transparent opacity={.89} toneMapped={false} depthWrite={false}/>
        </mesh>
        <mesh rotation-y={PI/2}>
          <ringGeometry args={[.072,.074,48]}/>
          <meshBasicMaterial color={tint} transparent opacity={.7} side={THREE.DoubleSide} depthWrite={false}/>
        </mesh>
      </group>:<group ref={ring}>
        <mesh rotation-z={-PI/2} position-x={.247}>
          <cylinderGeometry args={[.0016,.0028,.494,6]}/>
          <meshBasicMaterial color={tint} transparent opacity={.72} blending={THREE.AdditiveBlending} depthWrite={false}/>
        </mesh>
        <group position-x={.49} rotation-y={PI/2}>
          {[0,1,2,3].map(i=><mesh key={i} rotation-z={i*PI/2}>
            <ringGeometry args={[.093,.098,18,1,.12,1.14]}/>
            <meshBasicMaterial color={tint} transparent opacity={.87} side={THREE.DoubleSide} toneMapped={false} depthWrite={false}/>
          </mesh>)}
          <mesh>
            <ringGeometry args={[.029,.032,36]}/>
            <meshBasicMaterial color="#fff8d5" transparent opacity={.86} side={THREE.DoubleSide} toneMapped={false} depthWrite={false}/>
          </mesh>
        </group>
      </group>}
    </group>
  </group>;
}
