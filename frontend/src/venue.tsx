import {useEffect,useMemo,useRef,type JSX} from 'react';
import {t as localized,useLanguage} from './i18n/locale';
import {useFrame} from '@react-three/fiber';
import * as THREE from 'three';

// Arena surroundings seen behind the field on the broadcast: tiered stands, LED ribbon boards and end screens.
const W=28,H=15,GAP=5,TIERS=7,DEPTH=1.25,RISE=.55;
// One seamless cycle of the scrolling ribbon; RIBBON_M is its length in metres on the boards.
const RIBBON_FONT='italic 800 50px "SF Pro Display","PingFang SC",system-ui,sans-serif',ribbonParts=(year:string)=>[[`ROBOMASTER ${year}`,'#e9edf7'],['THE FINALS','#ff3b6b'],['RMUC ARENA','#7fb4ff'],['STRATEGY LEAGUE','#e9edf7']] as const;
let RIBBON_M=16;
function ribbonTexture(year:string){
  const RIBBON_PARTS=ribbonParts(year);
  const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d')!;ctx.font=RIBBON_FONT;
  const width=Math.ceil(RIBBON_PARTS.reduce((w,[text])=>w+ctx.measureText(text).width+60,0));canvas.width=width;canvas.height=96;RIBBON_M=width/96*.5;
  const g=ctx.createLinearGradient(0,0,width,0);g.addColorStop(0,'#1a0b33');g.addColorStop(.5,'#0b1a3d');g.addColorStop(1,'#1a0b33');ctx.fillStyle=g;ctx.fillRect(0,0,width,96);
  ctx.font=RIBBON_FONT;ctx.textBaseline='middle';let x=18;
  for(const [text,color] of RIBBON_PARTS){ctx.fillStyle=color;ctx.fillText(text,x,50);x+=ctx.measureText(text).width+60;ctx.fillStyle='#ffcf4a';ctx.fillRect(x-38,43,12,12);}
  ctx.fillStyle='rgba(255,255,255,.07)';for(let y=0;y<96;y+=4)ctx.fillRect(0,y,width,1);
  const t=new THREE.CanvasTexture(canvas);t.colorSpace=THREE.SRGBColorSpace;t.wrapS=THREE.RepeatWrapping;t.anisotropy=4;return t;
}
function screenTexture(team:'red'|'blue'){
  const canvas=document.createElement('canvas');canvas.width=1024;canvas.height=512;const ctx=canvas.getContext('2d')!;
  const g=ctx.createLinearGradient(0,0,1024,512);g.addColorStop(0,team==='red'?'#3a0610':'#041a3c');g.addColorStop(1,'#07080f');ctx.fillStyle=g;ctx.fillRect(0,0,1024,512);
  ctx.strokeStyle=team==='red'?'#ff3b30':'#2f8cff';ctx.lineWidth=10;ctx.strokeRect(24,24,976,464);
  ctx.textAlign='center';ctx.fillStyle='#f4f6fb';ctx.font='italic 900 120px "SF Pro Display",system-ui,sans-serif';ctx.fillText('RMUC',512,250);
  ctx.font='700 54px "PingFang SC",system-ui,sans-serif';ctx.fillStyle=team==='red'?'#ff8a80':'#8cc4ff';ctx.fillText(localized(team==='red'?'红方 · RED SIDE':'蓝方 · BLUE SIDE'),512,350);
  const t=new THREE.CanvasTexture(canvas);t.colorSpace=THREE.SRGBColorSpace;return t;
}

function Ribbon({length,height,repeat,texture,...props}:{length:number;height:number;repeat:number;texture:THREE.Texture}&JSX.IntrinsicElements['mesh']){
  const geometry=useMemo(()=>{const g=new THREE.PlaneGeometry(length,height),uv=g.attributes.uv as THREE.BufferAttribute;for(let i=0;i<uv.count;i++)uv.setX(i,uv.getX(i)*repeat);return g;},[length,height,repeat]);
  useEffect(()=>()=>geometry.dispose(),[geometry]);
  return <mesh geometry={geometry} {...props}><meshBasicMaterial map={texture} toneMapped={false} fog={false} side={THREE.DoubleSide}/></mesh>;
}

// Real courts have a dark lighting grid above the end screens. Keep it out of
// elevated broadcast shots, where the camera is outside the bowl.
function LightingRig(){
  const grid=useRef<THREE.InstancedMesh>(null);
  const parts=useMemo(()=>{
    const list:{matrix:THREE.Matrix4;color:THREE.Color}[]=[],item=new THREE.Object3D();
    const bar=(x:number,y:number,z:number,w:number,h:number,d:number,c:string,angle=0)=>{
      item.position.set(x,y,z);item.rotation.set(0,0,angle);
      item.scale.set(w,h,d);item.updateMatrix();
      list.push({matrix:item.matrix.clone(),color:new THREE.Color(c)});
    };
    for(const z of [-11.5,11.5]){
      for(const y of [7.9,8.36])bar(0,y,z,37,.048,.075,'#222536');
      for(let i=-18;i<18;i++){
        bar(i+.5,8.13,z,1.09,.036,.04,'#282c3f',i%2?.43:-.43);
        if(i%3)continue;
        for(const dx of [-.21,.21]){
          bar(i+dx,7.68,z,.36,.34,.36,'#191b29');
          bar(i+dx,7.67,z*.982,.256,.185,.04,'#cfdefc');
        }
      }
    }
    for(const x of [-18.5,18.5]){
      for(const y of [7.9,8.36])bar(x,y,0,.07,.05,23,'#232737');
      for(let z=-11;z<=11;z++){
        bar(x,8.13,z,.045,.46,.042,'#292c3d');
        if(!(z%3)){
          bar(x,7.67,z,.41,.37,.7,'#181b24');
          bar(x*.987,7.62,z,.045,.17,.54,'#dfe6ff');
        }
      }
    }
    return list;
  },[]);
  useEffect(()=>{
    const m=grid.current;if(!m)return;
    parts.forEach(({matrix,color},i)=>{m.setMatrixAt(i,matrix);m.setColorAt(i,color);});
    m.instanceMatrix.needsUpdate=true;m.instanceColor!.needsUpdate=true;
  },[parts]);
  useFrame(({camera})=>{if(grid.current)grid.current.visible=camera.position.y<7.3;});
  return <instancedMesh ref={grid} args={[undefined,undefined,parts.length]} frustumCulled={false}>
    <boxGeometry/><meshBasicMaterial toneMapped={false}/>
  </instancedMesh>;
}

export function Venue({season='2027'}:{season?:string}){
  const language=useLanguage();
  const tiers=useRef<THREE.InstancedMesh>(null),ribbon=useMemo(()=>ribbonTexture(season),[season,language]),screens=useMemo(()=>({red:screenTexture('red'),blue:screenTexture('blue')}),[language]);
  const sides=useMemo(()=>[
    {pos:[0,0,H/2+GAP] as const,rot:0,len:W+2*GAP+4},{pos:[0,0,-H/2-GAP] as const,rot:Math.PI,len:W+2*GAP+4},
    {pos:[W/2+GAP,0,0] as const,rot:Math.PI/2,len:H+2*GAP},{pos:[-W/2-GAP,0,0] as const,rot:-Math.PI/2,len:H+2*GAP}],[]);
  // Batch the tier boxes, stair treads and edge markings in one pass. They sit
  // outside the play area, beneath the fence, just as in the wide broadcast view.
  const seating=useMemo(()=>{
    const parts:{matrix:THREE.Matrix4;color:THREE.Color}[]=[];
    const o=new THREE.Object3D(),up=new THREE.Vector3(0,1,0);
    for(const side of sides){
      const origin=new THREE.Vector3(...side.pos);
      const bar=(x:number,y:number,z:number,w:number,h:number,d:number,color:string)=>{
        o.position.set(x,y,z).applyAxisAngle(up,side.rot).add(origin);
        o.rotation.set(0,side.rot,0);o.scale.set(w,h,d);o.updateMatrix();
        parts.push({matrix:o.matrix.clone(),color:new THREE.Color(color)});
      };
      for(let row=0;row<TIERS;row++){
        const high=RISE*(row+1);
        bar(0,-.85+high/2,DEPTH*(row+.5),side.len,high,DEPTH,'#080912');
        for(let aisle=0;aisle<=side.len/2-1;aisle+=7.2){
          for(const x of aisle===0?[0]:[-aisle,aisle]){
            bar(x,-.85+high+RISE*.25,DEPTH*(row+.76),1.16,RISE/2,DEPTH*.48,'#181921');
            bar(x,-.85+high+RISE*.5,DEPTH*(row+.53),1.08,.022,.048,'#635948');
          }
        }
      }
      // Black stage apron, flush with the field edge. Narrow amber tape on the stairs.
      const span=side.rot===0||side.rot===Math.PI?W:H;
      bar(0,-.5,-GAP+.44,span+.16,.86,.88,'#080b13');
      for(const x of [-span*.36,span*.36]){
        for(let i=0;i<4;i++){
          const z=-GAP+1.02+i*.32,h=.64-i*.16;
          bar(x,-.86+h/2,z,1.64,h,.325,'#0f111b');
          bar(x,-.86+h,z+.14,1.60,.015,.026,'#947830');
        }
      }
    }
    return parts;
  },[sides]);
  useEffect(()=>{
    const m=tiers.current;if(!m)return;
    seating.forEach(({matrix,color},i)=>{m.setMatrixAt(i,matrix);m.setColorAt(i,color);});
    m.instanceMatrix.needsUpdate=true;m.instanceColor!.needsUpdate=true;
  },[seating]);
  useEffect(()=>()=>{ribbon.dispose();screens.red.dispose();screens.blue.dispose();},[ribbon,screens]);
  useFrame((_,dt)=>{
    ribbon.offset.x=(ribbon.offset.x+dt*.025)%1;
  });
  return <group>
    {season==='2027'&&<LightingRig/>}
    <instancedMesh ref={tiers} args={[undefined,undefined,seating.length]} frustumCulled={false}>
      <boxGeometry/><meshStandardMaterial roughness={.95} metalness={.65}/>
    </instancedMesh>
    {sides.map((s,i)=><group key={i} position={s.pos} rotation={[0,s.rot,0]}>
      <Ribbon position={[0,.15,-.02]} rotation={[0,Math.PI,0]} length={s.len} height={.5} repeat={s.len/RIBBON_M} texture={ribbon}/>
      <mesh position={[0,-.85+RISE*TIERS+2.2,DEPTH*TIERS+.4]} rotation={[0,Math.PI,0]}><planeGeometry args={[s.len,4.4]}/><meshStandardMaterial color="#090b10" roughness={1} side={THREE.DoubleSide}/></mesh>
      <Ribbon position={[0,-.85+RISE*TIERS+3.4,DEPTH*TIERS+.3]} rotation={[0,Math.PI,0]} length={s.len} height={.7} repeat={s.len/(RIBBON_M*1.4)} texture={ribbon}/>
    </group>)}
    {(['red','blue'] as const).map(team=>{const x=(team==='red'?-1:1)*(W/2+GAP+DEPTH*TIERS+.2);return <mesh key={team} position={[x,7.6,0]} rotation={[0,team==='red'?Math.PI/2:-Math.PI/2,0]}><planeGeometry args={[9,4.5]}/><meshBasicMaterial map={screens[team]} toneMapped={false}/></mesh>;})}
    <mesh rotation={[-Math.PI/2,0,0]} position={[0,-.86,0]}><planeGeometry args={[240,240]}/><meshStandardMaterial color="#06080c" roughness={1} metalness={.83}/></mesh>
  </group>;
}
