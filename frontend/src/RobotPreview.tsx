import {Component,Suspense,useEffect,useLayoutEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {Canvas,useFrame,useThree} from '@react-three/fiber';
import {MeshReflectorMaterial,OrbitControls,useGLTF} from '@react-three/drei';
import {CanvasLoading} from './CanvasLoading';
import type {OrbitControls as Controls} from 'three-stdlib';
import * as THREE from 'three';
import {Focus,RotateCw,ScanLine,Wrench,Ruler} from 'lucide-react';
import {cloneForTeam,LED_COLORS} from './teamMaterials';
import {useRobotScene} from './customModels';
import {batchRigidMeshes} from './rigidMeshes';
import {useRobotEnvelope,millimetres} from './useRobotEnvelope';
import {useRenderQuality} from './renderQuality';
import {transportPose,dockedCraft,applyArmorNumber,wheelRig,gunRig,armRig,poseArm,poseGun,modelNumber,poseLegs} from './robotRig';
import type {RobotHardware,TeamId} from './types';
import './robotPreview.css';

export function useReducedMotion(){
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
export function PreviewModel({model,slot,team,demo,inspection}:{model:RobotHardware;slot:number;team:TeamId;demo:boolean;inspection:boolean}){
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

// The same room as the home stage: a dark floor, a wall lit by two bars in the team colour, a warm key, a cool fill and
// two rims. The room turns with the camera, so the picture stays composed from every angle.
const BAR_X=1.62;
function glowTexture(){
  const canvas=document.createElement('canvas');canvas.width=64;canvas.height=256;
  const g=canvas.getContext('2d')!,image=g.createImageData(64,256);
  for(let y=0;y<256;y++)for(let x=0;x<64;x++){
    const dx=(x-31.5)/32,dy=Math.max(0,Math.abs(y-127.5)/128-.62)/.38;
    image.data.set([255,255,255,Math.max(0,Math.exp(-dx*dx*9)*(1-dy*dy*(3-2*dy))*(1-Math.abs(dx)))*255],(y*64+x)*4);
  }
  g.putImageData(image,0,0);return new THREE.CanvasTexture(canvas);
}
function Studio({team,mirror}:{team:TeamId;mirror:boolean}){
  const room=useRef<THREE.Group>(null),glow=useMemo(glowTexture,[]);
  const colour=useMemo(()=>new THREE.Color(LED_COLORS[team]),[team]),core=useMemo(()=>colour.clone().lerp(new THREE.Color('#fff'),.24),[colour]);
  useEffect(()=>()=>glow.dispose(),[glow]);
  useFrame(({camera})=>{if(room.current)room.current.rotation.y=Math.atan2(camera.position.x,camera.position.z);});
  return <><color attach="background" args={['#08090b']}/><fog attach="fog" args={['#08090b',7,15]}/><hemisphereLight args={['#e6eaf2','#15151a',1]}/>
    <group ref={room}>
      <directionalLight position={[-3.2,4.6,5.4]} intensity={3.6} color="#fff4e6" castShadow shadow-mapSize={[1024,1024]} shadow-bias={-.0004}/>
      <directionalLight position={[4.5,2.2,3.2]} intensity={1.6} color="#d3deff"/>
      <directionalLight position={[3,3.4,-1.6]} intensity={3.8}/><directionalLight position={[-3.4,2.6,-1.6]} intensity={2.8}/>
      <group position={[0,1.3,-2]}>
        <mesh position={[0,4.7,-.08]}><planeGeometry args={[40,12]}/><meshStandardMaterial color="#0e0f12" roughness={.92} metalness={.15}/></mesh>
        {[-1,1].map(side=><group key={side} position={[side*BAR_X,0,0]}>
          <mesh><planeGeometry args={[.045,2.3]}/><meshBasicMaterial color={core} toneMapped={false} fog={false}/></mesh>
          <mesh position={[0,0,-.02]}><planeGeometry args={[1.1,3.4]}/><meshBasicMaterial map={glow} color={colour} transparent opacity={.36} depthWrite={false} blending={THREE.AdditiveBlending} toneMapped={false} fog={false}/></mesh>
          {[.35,-.75].map(y=><pointLight key={y} position={[0,y,.55]} color={colour} intensity={4.6} distance={6} decay={1.9}/>)}
        </group>)}
      </group>
      <mesh rotation={[-Math.PI/2,0,0]} receiveShadow><planeGeometry args={[40,30]}/>
        {mirror?<MeshReflectorMaterial resolution={512} blur={[240,60]} mixBlur={1.1} mixStrength={8} mirror={.55} roughness={.82} metalness={.4} depthScale={.7} minDepthThreshold={.3} maxDepthThreshold={1.3} color="#0c0d10"/>:<meshStandardMaterial color="#0c0d10" roughness={.8} metalness={.3}/>}</mesh>
    </group></>;
}

// `shift` moves the picture by a fraction of the canvas, for hosts that lay text over part of it.
function CameraRig({rotate,reset,framing=1,shift=[0,0]}:{rotate:boolean;reset:number;framing?:number;shift?:[number,number]}){
  const controls=useRef<Controls>(null),{camera,size}=useThree(),[dx,dy]=shift;
  useLayoutEffect(()=>{const aspect=size.width*(1-2*Math.abs(dx))/size.height,distance=framing*Math.max(4.15,3.75/Math.max(aspect,.5))/(1-2*Math.abs(dy)*.8);camera.position.set(distance*.655,.8+distance*.2,distance*.73);camera.lookAt(0,.8,0);controls.current?.target.set(0,.8,0);controls.current?.update();},[camera,size.width,size.height,reset,framing,dx,dy]);
  useLayoutEffect(()=>{const cam=camera as THREE.PerspectiveCamera;if(dx||dy)cam.setViewOffset(size.width,size.height,-dx*size.width,-dy*size.height,size.width,size.height);else cam.clearViewOffset();},[camera,size.width,size.height,dx,dy]);
  return <OrbitControls ref={controls} makeDefault target={[0,.8,0]} autoRotate={rotate} autoRotateSpeed={.75} enablePan={false} minDistance={.92} maxDistance={8} minPolarAngle={.3} maxPolarAngle={Math.PI*.48}/>;
}

export function RobotPreview({model,slot,framing=1,shift,children}:{model:RobotHardware;slot:number;framing?:number;shift?:[number,number];children?:ReactNode}){
  const [team,setTeam]=useState<TeamId>('red'),[rotate,setRotate]=useState(true),[demo,setDemo]=useState(false),[reset,setReset]=useState(0),[attempt,setAttempt]=useState(0),reduced=useReducedMotion();
  const report=useRobotEnvelope(model),mirror=useRenderQuality()!=='performance';
  const [inspect,setInspect]=useState(false);
  const inspection=inspect&&!!report;
  const animated=model.role!=='engineer'||model.arm_count>0;
  return <section className="hangar-preview" aria-label={`${model.name}动态3D展示`}>
    <PreviewBoundary key={model.asset+attempt} onRetry={()=>{useGLTF.clear(model.asset);if(model.drone)useGLTF.clear(model.asset.replace('/robot-','/drone-'));setAttempt(n=>n+1);}}><Canvas shadows="percentage" dpr={[1,1.5]} camera={{fov:28,near:.05,far:60}} gl={{antialias:true}}>
      <Studio team={team} mirror={mirror}/>
      <Suspense fallback={<CanvasLoading><div className="hangar-model-loading">载入机体</div></CanvasLoading>}><PreviewModel key={model.asset+team+inspection} model={model} slot={slot} team={team} demo={demo&&!reduced&&!inspection} inspection={inspection}/></Suspense>
      <CameraRig rotate={rotate&&!reduced} reset={reset+model.slot} framing={inspection?framing*1.1:framing} shift={shift}/>
    </Canvas></PreviewBoundary>
    {inspection&&report&&<p className="preview-measure" aria-live="polite">收纳 <b className="num">{millimetres(report.stowed_mesh_m)}</b> mm，上限 <b className="num">{millimetres(report.stowed_limit_m)}</b> mm{report.launcher_module_excluded?'，不含快拆发射模块':''}{report.mast_excluded?'，不计安全杆和吊环':''}{report.folded_top_m!==undefined?`。隧道姿态最高 ${Math.round(report.folded_top_m*1000)} mm`:''}</p>}
    <div className="preview-foot">{children}<div className="preview-tools">
      <div className="preview-team" role="group" aria-label="机体配色">{(['red','blue'] as const).map(t=><button key={t} className={`${t} ${team===t?'active':''}`} aria-label={`${t==='red'?'红':'蓝'}方模型配色`} title={`${t==='red'?'红':'蓝'}方配色`} aria-pressed={team===t} onClick={()=>setTeam(t)}><i/></button>)}</div>
      <span className="preview-hint">{demo?'机构演示中':'拖动旋转，滚轮缩放'}</span>
      {report&&<button className={`icon-button ${inspection?'active':''}`} title="检录收纳姿态与尺寸" aria-label="检录姿态" aria-pressed={inspection} onClick={()=>{setInspect(!inspection);setDemo(false);}}><Ruler size={17}/></button>}
      <button className={`icon-button ${demo?'active':''}`} title="机构演示" aria-label="机构演示" aria-pressed={demo} disabled={!animated||reduced} onClick={()=>{setDemo(!demo);setInspect(false);}}><Wrench size={17}/></button>
      <button className={`icon-button ${rotate?'active':''}`} title="自动旋转" aria-label="自动旋转" aria-pressed={rotate} disabled={reduced} onClick={()=>setRotate(!rotate)}><RotateCw size={17}/></button>
      <button className="icon-button" title="重置视角" aria-label="重置3D视角" onClick={()=>setReset(n=>n+1)}><Focus size={17}/></button>
    </div></div>
  </section>;
}
