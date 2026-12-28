import {Suspense,useEffect,useMemo,useRef,useState,type MutableRefObject,type ReactNode} from 'react';
import {Canvas,useFrame,useThree} from '@react-three/fiber';
import {MeshReflectorMaterial,useGLTF} from '@react-three/drei';
import * as THREE from 'three';
import {ChevronLeft,ChevronRight,RotateCw,Ruler,Wrench} from 'lucide-react';
import {PreviewBoundary,PreviewModel,useReducedMotion} from './RobotPreview';
import {CanvasLoading} from './CanvasLoading';
import {useRobotEnvelope,millimetres} from './useRobotEnvelope';
import {LED_COLORS} from './teamMaterials';
import {useRenderQuality} from './renderQuality';
import {modelNumber} from './robotRig';
import type {RobotHardware,TeamId} from './types';

// The home scene is one armour plate at room size: two light bars, the robot's number between them, and the robot
// standing in front on a wet floor. The camera never orbits, so the plate stays a composed picture; dragging turns
// the robot instead.
const FOV=26,VISIBLE=2*Math.tan(FOV/2*Math.PI/180);
type Turn={yaw:number;zoom:number;drag:number|null};

function Frame({turn}:{turn:MutableRefObject<Turn>}){
  const {camera,size}=useThree(),zoom=useRef(1);
  useFrame((_,dt)=>{
    const cam=camera as THREE.PerspectiveCamera,{width:w,height:h}=size,wide=w>980;
    zoom.current=THREE.MathUtils.damp(zoom.current,turn.current.zoom,6,dt);
    const distance=Math.max(wide?7.1:6.7,(wide?2.6:2.5)/(VISIBLE*w/h))/zoom.current;
    cam.position.set(0,1.18,distance);cam.lookAt(0,wide?.98:1,0);
    cam.setViewOffset(w,h,wide?-w*.165:0,wide?h*.045:h*.13,w,h);
  });
  return null;
}

function glowTexture(){
  const canvas=document.createElement('canvas');canvas.width=128;canvas.height=512;
  const g=canvas.getContext('2d')!,image=g.createImageData(128,512);
  for(let y=0;y<512;y++)for(let x=0;x<128;x++){
    const dx=(x-63.5)/64,dy=Math.max(0,Math.abs(y-255.5)/256-.62)/.38,a=Math.exp(-dx*dx*9)*(1-dy*dy*(3-2*dy))*(1-Math.abs(dx));
    image.data.set([255,255,255,Math.max(0,a)*255],(y*128+x)*4);
  }
  g.putImageData(image,0,0);return new THREE.CanvasTexture(canvas);
}
function numberTexture(text:string){
  const canvas=document.createElement('canvas');canvas.width=canvas.height=1024;
  const g=canvas.getContext('2d')!;g.fillStyle='#fff';g.textAlign='center';g.textBaseline='alphabetic';
  let px=1300;g.font=`700 ${px}px "Arena Plate"`;px*=Math.min(1,960/g.measureText(text).width);g.font=`700 ${px}px "Arena Plate"`;
  g.fillText(text,512,512+px*.36);
  const texture=new THREE.CanvasTexture(canvas);texture.colorSpace=THREE.SRGBColorSpace;texture.anisotropy=8;return texture;
}
function Plate({team,text,reduced}:{team:TeamId;text:string;reduced:boolean}){
  const glow=useMemo(glowTexture,[]),[font,setFont]=useState(false);
  useEffect(()=>{let live=true;document.fonts.load('700 100px "Arena Plate"',text).finally(()=>{if(live)setFont(true);});return()=>{live=false;};},[text]);
  const digits=useMemo(()=>font?numberTexture(text):null,[font,text]);
  useEffect(()=>()=>digits?.dispose(),[digits]);useEffect(()=>()=>glow.dispose(),[glow]);
  const colour=useMemo(()=>new THREE.Color(LED_COLORS[team]),[team]),bars=useRef<THREE.Group>(null),face=useRef<THREE.MeshBasicMaterial>(null),age=useRef(0);
  useEffect(()=>{age.current=0;},[team,text]);
  // The bars strike like a cold tube: two short flickers, then steady.
  useFrame((_,dt)=>{
    const t=age.current=Math.min(2,age.current+dt),lit=reduced||t>.34?1:t<.06?.9:t<.12?.1:t<.2?.7:t<.26?.2:.85;
    bars.current?.traverse(node=>{if(node instanceof THREE.Mesh)(node.material as THREE.MeshBasicMaterial).opacity=(node.userData.peak??1)*lit;else if(node instanceof THREE.PointLight)node.intensity=node.userData.peak*lit;});
    if(face.current)face.current.opacity=.17*(reduced?1:Math.min(1,Math.max(0,t-.2)/.5));
  });
  const core=useMemo(()=>colour.clone().lerp(new THREE.Color('#fff'),.24),[colour]);
  return <group position={[0,0,-1.9]}>
    {/* The wall takes the light of the bars, so the number reads as painted on a surface instead of floating. */}
    <mesh position={[0,6,-.08]} receiveShadow><planeGeometry args={[40,12]}/><meshStandardMaterial color="#0e0f12" roughness={.92} metalness={.15}/></mesh>
    <group ref={bars}>{[-1,1].map(side=><group key={side} position={[side*1.7,1.3,0]}>
      <mesh><planeGeometry args={[.05,2.5]}/><meshBasicMaterial color={core} transparent toneMapped={false} fog={false}/></mesh>
      <mesh position={[0,0,-.02]} userData={{peak:.5}}><planeGeometry args={[1.25,3.7]}/><meshBasicMaterial map={glow} color={colour} transparent depthWrite={false} blending={THREE.AdditiveBlending} toneMapped={false} fog={false}/></mesh>
      {[.35,-.75].map(y=><pointLight key={y} position={[0,y,.55]} color={colour} userData={{peak:8}} distance={6} decay={1.9}/>)}
    </group>)}</group>
    {digits&&<mesh position={[0,1.3,-.06]}><planeGeometry args={[2.75,2.75]}/><meshBasicMaterial ref={face} map={digits} color="#f4f2ed" transparent opacity={0} depthWrite={false} toneMapped={false} fog={false}/></mesh>}
  </group>;
}

function Turntable({turn,rotate,children}:{turn:MutableRefObject<Turn>;rotate:boolean;children:ReactNode}){
  const group=useRef<THREE.Group>(null);
  useFrame((_,dt)=>{
    if(rotate&&turn.current.drag===null)turn.current.yaw+=Math.min(dt,.05)*.16;
    if(group.current)group.current.rotation.y=THREE.MathUtils.damp(group.current.rotation.y,turn.current.yaw,9,dt);
  });
  return <group ref={group} rotation={[0,turn.current.yaw,0]}>{children}</group>;
}

function Floor({mirror}:{mirror:boolean}){
  return <mesh rotation={[-Math.PI/2,0,0]} position={[0,0,0]} receiveShadow><planeGeometry args={[40,24]}/>
    {mirror?<MeshReflectorMaterial resolution={768} blur={[260,60]} mixBlur={1.1} mixStrength={9} mirror={.6} roughness={.8} metalness={.4} depthScale={.7} minDepthThreshold={.3} maxDepthThreshold={1.3} color="#0c0d10"/>:<meshStandardMaterial color="#0c0d10" roughness={.8} metalness={.3}/>}
  </mesh>;
}

const START_YAW=-Math.PI*.29;
export function HeroStage({model,count,index,onCycle}:{model:RobotHardware;count:number;index:number;onCycle:(step:number)=>void}){
  const [team,setTeam]=useState<TeamId>('red'),[rotate,setRotate]=useState(true),[demo,setDemo]=useState(false),[inspect,setInspect]=useState(false),[attempt,setAttempt]=useState(0);
  const reduced=useReducedMotion(),quality=useRenderQuality(),report=useRobotEnvelope(model),inspection=inspect&&!!report;
  const number=modelNumber(model.slot);
  const turn=useRef<Turn>({yaw:START_YAW,zoom:1,drag:null}),animated=model.role!=='engineer'||model.arm_count>0;
  const surface=useRef<HTMLDivElement>(null);
  useEffect(()=>{turn.current.yaw=START_YAW;turn.current.zoom=1;},[model.slot]);
  // React registers wheel listeners as passive; zooming must not scroll the page behind it.
  useEffect(()=>{const el=surface.current;if(!el)return;const wheel=(e:WheelEvent)=>{e.preventDefault();turn.current.zoom=THREE.MathUtils.clamp(turn.current.zoom*Math.exp(-e.deltaY*.0012),.75,1.9);};el.addEventListener('wheel',wheel,{passive:false});return()=>el.removeEventListener('wheel',wheel);},[]);
  return <section className={`hero-stage ${team}`} aria-label={`${model.name} 3D 展示`}>
    <div className="hero-canvas" ref={surface}
      onPointerDown={e=>{turn.current.drag=e.clientX;e.currentTarget.setPointerCapture(e.pointerId);}}
      onPointerMove={e=>{if(turn.current.drag===null)return;turn.current.yaw+=(e.clientX-turn.current.drag)*.009;turn.current.drag=e.clientX;}}
      onPointerUp={()=>{turn.current.drag=null;}} onPointerCancel={()=>{turn.current.drag=null;}} onDoubleClick={()=>{turn.current.yaw=START_YAW;turn.current.zoom=1;}}>
      <PreviewBoundary key={model.asset+attempt} onRetry={()=>{useGLTF.clear(model.asset);if(model.drone)useGLTF.clear(model.asset.replace('/robot-','/drone-'));setAttempt(n=>n+1);}}>
        <Canvas shadows="percentage" dpr={quality==='performance'?1:[1,1.75]} camera={{fov:FOV,near:.1,far:60,position:[0,1.18,6.7]}} gl={{antialias:true}}>
          <color attach="background" args={['#08090b']}/><fog attach="fog" args={['#08090b',9,17]}/>
          <hemisphereLight args={['#e6eaf2','#15151a',.9]}/>
          {/* A warm key from the front left, a cool fill, and two rims that cut the dark body out of the dark room. */}
          <directionalLight position={[-3.2,4.6,5.4]} intensity={3.6} color="#fff4e6" castShadow shadow-mapSize={[1024,1024]} shadow-bias={-.0004}/>
          <directionalLight position={[4.5,2.2,3.2]} intensity={1.5} color="#d3deff"/>
          <directionalLight position={[3,3.4,-1.6]} intensity={4.2}/><directionalLight position={[-3.4,2.6,-1.6]} intensity={3}/>
          <Plate team={team} text={String(number)} reduced={reduced}/>
          <Turntable turn={turn} rotate={rotate&&!reduced&&!inspection}>
            <Suspense fallback={<CanvasLoading><div className="hero-loading">载入机体</div></CanvasLoading>}>
              <PreviewModel key={model.asset+team+inspection} model={model} slot={number} team={team} demo={demo&&!reduced&&!inspection} inspection={inspection}/>
            </Suspense>
          </Turntable>
          <Floor mirror={quality!=='performance'}/>
          <Frame turn={turn}/>
        </Canvas>
      </PreviewBoundary>
    </div>
    <div className="hero-tools">
      <div className="hero-cycle"><button aria-label="上一台机器人" title="上一台 (←)" onClick={()=>onCycle(-1)}><ChevronLeft size={20}/></button><span className="num" aria-live="polite">{index+1}<i>/</i>{count}</span><button aria-label="下一台机器人" title="下一台 (→)" onClick={()=>onCycle(1)}><ChevronRight size={20}/></button></div>
      <div className="hero-team" role="group" aria-label="机体配色">{(['red','blue'] as const).map(t=><button key={t} className={`${t} ${team===t?'active':''}`} aria-label={`${t==='red'?'红':'蓝'}方配色`} title={`${t==='red'?'红':'蓝'}方配色`} aria-pressed={team===t} onClick={()=>setTeam(t)}><i/></button>)}</div>
      {report&&<button className={`icon-button ${inspection?'active':''}`} aria-label="检录姿态" title="检录收纳姿态与尺寸" aria-pressed={inspection} onClick={()=>{setInspect(!inspection);setDemo(false);}}><Ruler size={17}/></button>}
      <button className={`icon-button ${demo?'active':''}`} aria-label="机构演示" title="机构演示" aria-pressed={demo} disabled={!animated||reduced} onClick={()=>{setDemo(!demo);setInspect(false);}}><Wrench size={17}/></button>
      <button className={`icon-button ${rotate?'active':''}`} aria-label="自动旋转" title="自动旋转" aria-pressed={rotate} disabled={reduced} onClick={()=>setRotate(!rotate)}><RotateCw size={17}/></button>
    </div>
    {inspection&&report&&<p className="hero-measure" aria-live="polite">收纳 <b className="num">{millimetres(report.stowed_mesh_m)}</b> mm，上限 <b className="num">{millimetres(report.stowed_limit_m)}</b> mm{report.launcher_module_excluded?'，不含快拆发射模块':''}{report.mast_excluded?'，不计安全杆和吊环':''}{report.folded_top_m!==undefined?`。隧道姿态最高 ${Math.round(report.folded_top_m*1000)} mm`:''}</p>}
  </section>;
}
