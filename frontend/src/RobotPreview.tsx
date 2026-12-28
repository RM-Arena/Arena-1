import {Component,Suspense,useEffect,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {Canvas,useFrame,useThree} from '@react-three/fiber';
import {OrbitControls,useGLTF} from '@react-three/drei';
import {CanvasLoading} from './CanvasLoading';
import type {OrbitControls as Controls} from 'three-stdlib';
import * as THREE from 'three';
import {RotateCw,ScanLine,Wrench,Ruler} from 'lucide-react';
import {cloneForTeam,LED_COLORS} from './teamMaterials';
import {useRobotScene} from './customModels';
import {batchRigidMeshes} from './rigidMeshes';
import {useRobotEnvelope,millimetres} from './useRobotEnvelope';
import {transportPose,dockedCraft,applyArmorNumber,wheelRig,gunRig,armRig,poseArm,poseGun,modelNumber,poseLegs} from './robotRig';
import type {RobotHardware,TeamId} from './types';

function useReducedMotion(){
  const [reduced,setReduced]=useState(()=>window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(()=>{const media=window.matchMedia('(prefers-reduced-motion: reduce)'),update=()=>setReduced(media.matches);media.addEventListener('change',update);return()=>media.removeEventListener('change',update);},[]);
  return reduced;
}

export class PreviewBoundary extends Component<{children:ReactNode;onRetry:()=>void},{failed:boolean}>{
  state={failed:false};
  static getDerivedStateFromError(){return {failed:true};}
  render(){return this.state.failed?<div className="hangar-preview-failure"><ScanLine size={32}/><p>3D 模型暂时无法加载</p><button onClick={this.props.onRetry}>重新加载</button></div>:this.props.children;}
}

function PreviewFlight({asset,url,team,demo}:{asset:THREE.Object3D;url:string;team:TeamId;demo:boolean}){
  const template=useRobotScene(url);
  const fleet=useMemo(()=>dockedCraft(asset,cloneForTeam(template,team)),[asset,template,team]);
  const elapsed=useRef(0);
  useEffect(()=>()=>fleet[0]?.craft.traverse(node=>{
    if(node instanceof THREE.Mesh)(Array.isArray(node.material)?node.material:[node.material]).forEach(m=>m.dispose());
  }),[fleet]);
  useFrame((_,dt)=>{
    elapsed.current=demo?elapsed.current+Math.min(dt,.05):0;
    fleet.forEach(({craft,rotors,height},i)=>{
      const t=Math.max(0,elapsed.current-i*.42)%7;
      const lift=THREE.MathUtils.smootherstep(t,.2,1.8)-THREE.MathUtils.smootherstep(t,4.7,6.3);
      craft.position.y=height+lift*(.128+.015*Math.sin(t*3.1+i));
      for(const rotor of rotors)if(t>.05&&t<6.5)rotor.rotation.y+=dt*43*(rotor.userData.spin_sign??1);
    });
  });
  return <>{fleet.map(({craft})=><primitive key={craft.uuid} object={craft}/>)}</>;
}

const inspectionCache=new WeakMap<THREE.Object3D,THREE.Object3D>();
function inspectionTemplate(raw:THREE.Object3D){
  let template=inspectionCache.get(raw);
  if(!template){
    template=batchRigidMeshes(transportPose(raw));
    inspectionCache.set(raw,template);
  }
  return template;
}
function PreviewModel({model,slot,team,demo,inspection}:{model:RobotHardware;slot:number;team:TeamId;demo:boolean;inspection:boolean}){
  const scene=useRobotScene(model.asset),body=useRef<THREE.Group>(null);
  const raw=useGLTF(model.asset).scene;
  const asset=useMemo(()=>cloneForTeam(inspection?inspectionTemplate(raw):scene,team),[scene,raw,team,inspection]);
  const baseBounds=useMemo(()=>{const box=new THREE.Box3().setFromObject(asset,true);return {center:box.getCenter(new THREE.Vector3()),size:box.getSize(new THREE.Vector3()),floor:box.min.y};},[asset]);
  const sizing=useMemo(()=>{
    const {center,size,floor}=baseBounds;
    const legTravel=demo?(model.leg_max_m??0)-(model.leg_nominal_m??0):0;
    const extent=Math.max(size.x,size.z,size.y+Math.max(0,legTravel),...(demo&&model.arm_count?model.extended_m:demo&&model.drone?[.399]:[]));
    return {scale:1.8/extent,center,floor};
  },[baseBounds,model,demo]);
  const initialScale=useRef(sizing.scale);
  const rig=useMemo(()=>{
    const arms=[armRig(asset),armRig(asset,'Aux_')],rotors:THREE.Object3D[]=[];
    asset.traverse(node=>{
      if(node.name.startsWith('Rotor_')&&!(node instanceof THREE.Mesh))rotors.push(node);
      if(node.name.startsWith('CarriedUnit_'))node.visible=false;
    });
    return {arms,rotors,gun:gunRig(asset),...wheelRig(asset)};
  },[asset]);
  // The home and workshop previews pass the year prefix for 2027 hardware.
  const number=slot===27?modelNumber(model.slot):slot;
  useEffect(()=>applyArmorNumber(asset,String(number)),[asset,number]);
  useEffect(()=>()=>{asset.traverse(node=>{if(node instanceof THREE.Mesh)(Array.isArray(node.material)?node.material:[node.material]).forEach(m=>m.dispose());});},[asset]);
  const elapsed=useRef(0);
  useFrame((_,dt)=>{
    if(inspection)return;
    elapsed.current=demo?elapsed.current+Math.min(dt,.05):0;const t=elapsed.current;
    const folded=model.transform_allowed&&demo?(1-Math.cos(t*.9))/2:0;
    const cycle=(t%12)/12;
    const ease=(a:number,b:number)=>{
      const v=THREE.MathUtils.clamp((cycle-a)/(b-a),0,1);
      return v*v*(3-2*v);
    };
    // Unfold clear of the front plate before lifting. On a heavy, the
    // launcher turns away first and returns after both carriages are down.
    const park=ease(0,.17)-ease(.83,1),swing=ease(.12,.31)-ease(.69,.88);
    const extend=ease(.30,.48)-ease(.52,.70);
    const yaw=demo?(model.role==='heavy'?Math.PI*park:Math.sin(t*.65)*.5):0;
    poseGun(rig.gun,yaw,demo&&!model.transform_allowed?Math.sin(t*.8)*.13:0,
      (model.muzzle_z_m-(model.folded_muzzle_z_m??model.muzzle_z_m))*folded,folded);
    rig.arms.forEach((arm,i)=>{
      const d=i===0?model.arm:model.arm2;
      if(!arm||!d)return;
      const q=[...d.stowed];
      if(demo){
        const side=i?1:-1;
        q[0]+=((model.arm_count===2?side*.24:-.12)-q[0])*swing;
        q[1]+=(Math.min(.43,d.limits[1][1])-q[1])*extend;
        q[3]=side*.20*extend;
        q[4]+=(-.23-q[4])*extend;
        q[6]=extend*(.55+.45*Math.cos(3*t));
        const half=d.workspace_half_m??.75;
        const limit=(half-d.base_m[0]-Math.cos(q[0]+q[3])*Math.cos(q[4])*d.tool_length_m)/Math.max(.1,Math.cos(q[0]));
        q[2]=Math.max(d.limits[2][0],Math.min(limit,d.limits[2][1],q[2]+.36*extend));
      }
      poseArm(arm,d,q);
    });
    rig.modules.forEach(({steering})=>{if(steering)steering.rotation.y=demo?Math.sin(t*.9)*.65:0;});
    const nominal=model.leg_nominal_m??.2;let length=demo&&rig.legs?nominal+(model.leg_max_m!-nominal)*(1-Math.cos(t*1.2))*.5:nominal,hip=0,lift=length-nominal;
    if(demo&&rig.legs?.kind==='serial'){
      // Serial legs, 8 s cycle: the legs pump for 5 s, then tuck while the hips make one full turn.
      const cycle=t%8;length=cycle<5?nominal+(model.leg_max_m!-nominal)*(1-Math.cos(cycle*Math.PI*.8))*.5:nominal;lift=length-nominal;
      if(cycle>=5){const s=(cycle-5)/3,tuck=Math.min(1,s/.15,(1-s)/.15);length=nominal+((model.leg_min_m??.12)-nominal)*tuck;
        const p=Math.max(0,Math.min(1,(s-.12)/.76));hip=-Math.PI*2*p*p*(3-2*p);lift=0;}
    }
    if(rig.legs)poseLegs(rig.legs,[length,length],rig.wheels,hip);
    for(const rotor of rig.rotors)if(demo)rotor.rotation.y+=dt*24*(rotor.userData.spin_sign??1);
    if(body.current){const scale=THREE.MathUtils.damp(body.current.scale.x,sizing.scale,5,dt);body.current.scale.setScalar(scale);body.current.position.set(-sizing.center.x*scale,(-sizing.floor+(rig.legs?lift:0))*scale+(model.role==='aerial'&&!model.drone&&demo?.08+.035*Math.sin(t):0),-sizing.center.z*scale);}
  });
  return <group ref={body} scale={initialScale.current} position={[-sizing.center.x*sizing.scale,-sizing.floor*sizing.scale,-sizing.center.z*sizing.scale]}><primitive object={asset}/>
    {model.drone&&asset.getObjectByName('DroneBay_0')&&<PreviewFlight asset={asset} url={model.asset.replace('/robot-','/drone-')} team={team} demo={demo}/>}
  </group>;
}

function CameraRig({rotate,reset,framing=1}:{rotate:boolean;reset:number;framing?:number}){
  const controls=useRef<Controls>(null),{camera,size}=useThree();
  useLayoutEffect(()=>{const distance=framing*Math.max(2.9,2.65/Math.max(size.width/size.height,.6));camera.position.set(distance*.8,distance*.52,distance*.9);camera.lookAt(0,.8,0);controls.current?.target.set(0,.8,0);controls.current?.update();},[camera,size.width,size.height,reset,framing]);
  return <OrbitControls ref={controls} makeDefault target={[0,.8,0]} autoRotate={rotate} autoRotateSpeed={.75} enablePan={false} minDistance={.92} maxDistance={7} minPolarAngle={.3} maxPolarAngle={Math.PI*.48}/>;
}

export function RobotPreview({model,slot,framing=1}:{model:RobotHardware;slot:number;framing?:number}){
  const [team,setTeam]=useState<TeamId>('red'),[rotate,setRotate]=useState(true),[demo,setDemo]=useState(false),[reset,setReset]=useState(0),[attempt,setAttempt]=useState(0),reduced=useReducedMotion();
  const report=useRobotEnvelope(model);
  const [inspect,setInspect]=useState(false);
  const inspection=inspect&&!!report;
  const animated=model.role!=='engineer'||model.arm_count>0;
  return <section className="hangar-preview" aria-label={`${model.name}动态3D展示`}>
    <div className="hangar-preview-top"><span><i/>{inspection?'收纳检录':'LIVE MODEL'} <b>{String(model.slot).padStart(3,'0')}</b></span><div className="hangar-team-switch">{(['red','blue'] as const).map(t=><button key={t} className={team===t?'active':''} aria-label={`${t==='red'?'红':'蓝'}方模型配色`} aria-pressed={team===t} onClick={()=>setTeam(t)} style={{'--team-led':LED_COLORS[t]} as React.CSSProperties}>{t==='red'?'RED':'BLUE'}</button>)}</div></div>
    <PreviewBoundary key={model.asset+attempt} onRetry={()=>{useGLTF.clear(model.asset);if(model.drone)useGLTF.clear(model.asset.replace('/robot-','/drone-'));setAttempt(n=>n+1);}}><Canvas className={inspection?'inspection-canvas':undefined} shadows="percentage" dpr={[1,1.5]} camera={{fov:33,near:.01,far:40}} gl={{antialias:true,alpha:true}}>
      <ambientLight intensity={.55}/><hemisphereLight args={['#e3e9ff','#272634',1.7]}/>
      <directionalLight position={[3,5,4]} intensity={3.5} castShadow shadow-mapSize={[1024,1024]}/><directionalLight position={[-3,2,-2]} intensity={3.2} color="#a9c5ff"/>
      <directionalLight position={[3,1,-3]} intensity={1.25} color="#fff3ed"/>
      <pointLight position={[0,.35,-1]} color={LED_COLORS[team]} intensity={1.8}/>
      <mesh position={[0,-.065,0]} receiveShadow><cylinderGeometry args={[1.12,1.18,.12,64]}/><meshStandardMaterial color="#162735" metalness={.6} roughness={.42}/></mesh>
      <mesh rotation={[-Math.PI/2,0,0]} position={[0,.001,0]}><ringGeometry args={[1.01,1.018,96]}/><meshBasicMaterial color="#80dced" transparent opacity={.55}/></mesh>
      <mesh rotation={[-Math.PI/2,0,0]} position={[0,-.002,0]} receiveShadow><circleGeometry args={[1.11,64]}/><meshStandardMaterial color="#13222e" metalness={.45} roughness={.65}/></mesh>
      <gridHelper args={[6,40,'#213f50','#152a37']} position={[0,-.13,0]}/>
      <Suspense fallback={<CanvasLoading><div className="hangar-model-loading"><ScanLine size={24}/><span>装载构型…</span></div></CanvasLoading>}><PreviewModel key={model.asset+team+inspection} model={model} slot={slot} team={team} demo={demo&&!reduced&&!inspection} inspection={inspection}/></Suspense>
      <CameraRig rotate={rotate&&!reduced} reset={reset+model.slot} framing={inspection?framing*1.14:framing}/>
    </Canvas></PreviewBoundary>
    {inspection&&report&&<div className="inspection-measures" aria-live="polite">
      <span>模型收纳 <b>{millimetres(report.stowed_mesh_m)} mm</b></span>
      <span>尺寸上限 <b>{millimetres(report.stowed_limit_m)} mm</b></span>
      {report.launcher_module_excluded&&<small>检录不含快拆发射模块</small>}
      {report.mast_excluded&&<small>检录不计安全杆和吊环</small>}
      {report.folded_top_m!==undefined&&<small>隧道姿态最高 {Math.round(report.folded_top_m*1000)} mm</small>}
    </div>}
    <div className="hangar-preview-bottom"><span>拖动旋转 · 滚轮缩放{demo?' · 机构演示':''}</span><div>
      {report&&<button className={'inspect-button'+(inspection?' active':'')} title="切换检录收纳姿态" aria-label="检录姿态" aria-pressed={inspection}
        onClick={()=>{setInspect(!inspection);setDemo(false);}}><Ruler size={14}/>检录</button>}
      <button aria-label="自动旋转" aria-pressed={rotate} className={rotate?'active':''} onClick={()=>setRotate(!rotate)}><RotateCw size={15}/></button>
      <button aria-label="机构演示" aria-pressed={demo} disabled={!animated||reduced} className={demo?'active':''} onClick={()=>{setDemo(!demo);setInspect(false);}}><Wrench size={15}/></button>
      <button aria-label="重置3D视角" onClick={()=>setReset(n=>n+1)}><ScanLine size={15}/></button>
    </div></div>
  </section>;
}
