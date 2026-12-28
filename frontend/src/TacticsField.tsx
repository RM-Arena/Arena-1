import * as THREE from 'three';
import {useEffect,useMemo,useRef} from 'react';
import {useFrame} from '@react-three/fiber';
import type {Frame,TeamId} from './types';
import type {IntroShot} from './ArenaScene';
import {shotProgress} from './Showcase';
import {PLATE_FONT,usePlateFont} from './plateFont';
import {terrainHeight} from './terrain';
import {UNIT_COLORS,routePath,separateLanes,spreadBadges,tacticBeat,toSide,type FieldPlan} from './tactics';

// The whole-team plan drawn on the real field during the lineup intro's tactics cut: every unit's route
// from showcase.json, laid over the terrain the match is about to be played on.
const HALF=.3,LANE=.36,AIR=1.35;

const routeVertex=`
 attribute float along;
 varying float s,side;
 void main(){s=along;side=uv.y*2.-1.;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}
`;
// A coloured core in a dark casing, so the line reads on both the bright floor and the dark ramps.
const routeFragment=`
 varying float s,side;
 uniform vec3 tint;
 uniform float head,time,level,dashed;
 void main(){
  if(s>head)discard;
  float d=abs(side),w=fwidth(side);
  float core=1.-smoothstep(.34-w,.34+w,d),casing=1.-smoothstep(.58-w,.58+w,d);
  float gap=dashed>.5?step(.38,fract(s*1.15-time*.55)):1.;
  float flow=smoothstep(.82,1.,fract(s*.42-time*.62));
  float tip=exp(-(head-s)*3.2);
  vec3 color=mix(vec3(.008,.009,.012),mix(tint,vec3(1.),.62*flow+.55*tip),core);
  float alpha=max(core*gap,casing*.72*mix(.45,1.,gap));
  gl_FragColor=vec4(color,alpha*level);
  #include <colorspace_fragment>
 }
`;

function ribbon(points:[number,number][],heights:number[],length:number,width:number,height:number){
  const n=points.length,position=new Float32Array(n*6),uv=new Float32Array(n*4),along=new Float32Array(n*2),index:number[]=[];
  for(let i=0;i<n;i++){
    const a=points[Math.max(0,i-1)],b=points[Math.min(n-1,i+1)],l=Math.hypot(b[0]-a[0],b[1]-a[1])||1;
    const nx=-(b[1]-a[1])/l*HALF,ny=(b[0]-a[0])/l*HALF;
    for(const k of [0,1]){
      const v=i*2+k,sign=k?1:-1;
      position.set([points[i][0]+nx*sign-width/2,heights[i],points[i][1]+ny*sign-height/2],v*3);
      uv.set([i/(n-1),k],v*2);along[v]=length*i/(n-1);
    }
    if(i)index.push(i*2-2,i*2-1,i*2,i*2,i*2-1,i*2+1);
  }
  const g=new THREE.BufferGeometry();
  g.setAttribute('position',new THREE.BufferAttribute(position,3));g.setAttribute('uv',new THREE.BufferAttribute(uv,2));
  g.setAttribute('along',new THREE.BufferAttribute(along,1));g.setIndex(index);return g;
}
// The same plate as in the caption list: the unit's number on ink between two bars of its route's colour.
function badge(text:string,color:string){
  const canvas=document.createElement('canvas');canvas.width=canvas.height=128;const c=canvas.getContext('2d')!;
  c.fillStyle='#08090b';c.fillRect(4,16,120,96);
  c.fillStyle=color;c.fillRect(4,16,13,96);c.fillRect(111,16,13,96);
  c.fillStyle='#f4f2ed';c.textAlign='center';let px=88;const font=()=>`700 ${px}px ${PLATE_FONT}`;
  c.font=font();px=Math.min(px,px*84/c.measureText(text).width);c.font=font();
  const box=c.measureText(text);c.fillText(text,64,64+(box.actualBoundingBoxAscent-box.actualBoundingBoxDescent)/2);
  const t=new THREE.CanvasTexture(canvas);t.colorSpace=THREE.SRGBColorSpace;t.anisotropy=4;return t;
}

export function TacticsField({frame,shot,plan,team}:{frame:Frame;shot:IntroShot;plan:FieldPlan;team:TeamId}){
  const font=usePlateFont(),groups=useRef<(THREE.Group|null)[]>([]),pins=useRef<(THREE.Sprite|null)[]>([]),rings=useRef<(THREE.Mesh|null)[]>([]);
  // The routes are laid out once per cut; only uniforms, scales and positions change per frame.
  const units=useMemo(()=>{
    const {width,height}=frame.arena;
    const routes=plan.units.map(unit=>routePath((unit.route||[]).map(p=>toSide(p,team,width,height)))),lanes=separateLanes(routes.map(r=>r.points),LANE);
    const list=plan.units.map((unit,index)=>{
      const matched=frame.robots.filter(r=>unit.robots.includes(r.id)),air=matched.length?matched.every(r=>r.role==='aerial'):/空中|机库|无人机/.test(unit.name);
      const points=lanes[index],length=routes[index].length;
      const lift=(p:number[])=>air?AIR:terrainHeight(frame.arena,p[0],p[1])+.05;
      const raw=points.map(lift);
      // Ease the line over kerbs and platform edges, never below the surface it crosses.
      const heights=raw.map((h,i)=>Math.max(h,raw.slice(Math.max(0,i-2),i+3).reduce((a,b)=>a+b,0)/Math.min(5,raw.length)*.98));
      const anchor=unit.anchor?toSide(unit.anchor,team,width,height):points[points.length-1]??(matched[0]?[matched[0].x,matched[0].y] as [number,number]:null);
      const color=UNIT_COLORS[index%UNIT_COLORS.length];
      return {index,points,heights,length,anchor,air,y:anchor?lift(anchor):0,color,
        texture:badge(unit.badge,color),
        geometry:points.length>1?ribbon(points,heights,length,width,height):null,
        // Built here because a `uniforms` prop is copied on mount: later writes to it would never reach the GPU.
        material:new THREE.ShaderMaterial({vertexShader:routeVertex,fragmentShader:routeFragment,transparent:true,depthTest:false,depthWrite:false,side:THREE.DoubleSide,toneMapped:false,
          uniforms:{tint:{value:new THREE.Color(color)},head:{value:0},time:{value:0},level:{value:0},dashed:{value:air?1:0}}})};
    });
    const placed=list.filter(u=>u.anchor),spots=spreadBadges(placed.map(u=>u.anchor!),1.45);
    return placed.map((u,i)=>({...u,spot:spots[i]}));
  },[frame.arena.name,plan,team,font]);// eslint-disable-line react-hooks/exhaustive-deps
  useEffect(()=>()=>{for(const u of units){u.geometry?.dispose();u.material.dispose();u.texture.dispose();}},[units]);
  const {width,height}=frame.arena;
  useFrame(()=>{
    const p=shotProgress(shot),beat=tacticBeat(p,plan.units.length,plan.phases.length),time=p*shot.length;
    const out=Math.min(1,(1-p)*shot.length/.45);
    units.forEach((u,i)=>{
      const group=groups.current[i],pin=pins.current[i],ring=rings.current[i];if(!group||!pin||!ring)return;
      const drawn=beat.drawn(u.index);group.visible=drawn>0;if(!group.visible)return;
      const focus=beat.unit<0||beat.unit===u.index?1:.5;
      const route=u.material.uniforms;route.head.value=u.length*drawn;route.time.value=time;route.level.value=focus*out;
      // The number plate leads the line out and settles beside the unit's main position.
      const at=u.points.length>1?u.points[Math.min(u.points.length-1,Math.round((u.points.length-1)*drawn))]:u.anchor!;
      const h=u.points.length>1?u.heights[Math.min(u.points.length-1,Math.round((u.points.length-1)*drawn))]:u.y;
      const settle=THREE.MathUtils.smoothstep(drawn,.86,1),pop=Math.min(1,drawn*7);
      pin.position.set(THREE.MathUtils.lerp(at[0],u.spot[0],settle)-width/2,THREE.MathUtils.lerp(h,u.y,settle)+.12,THREE.MathUtils.lerp(at[1],u.spot[1],settle)-height/2);
      const active=beat.unit===u.index?1.18:1;
      pin.scale.setScalar(Math.max(.001,1.32*pop*active));pin.material.opacity=out*(focus<1?.72:1);
      const pulse=(time*.7+u.index*.23)%1;
      ring.scale.setScalar(Math.max(.001,settle*(.62+.95*pulse)));
      (ring.material as THREE.MeshBasicMaterial).opacity=settle*(1-pulse)*.9*out;
    });
  });
  return <group>{units.map((u,i)=><group key={u.index} ref={g=>{groups.current[i]=g;}} visible={false}>
    {u.geometry&&<mesh geometry={u.geometry} material={u.material} renderOrder={30+u.index} frustumCulled={false}/>}
    <mesh ref={m=>{rings.current[i]=m;}} position={[u.anchor![0]-width/2,u.y+.02,u.anchor![1]-height/2]} rotation-x={-Math.PI/2} renderOrder={50}>
      <ringGeometry args={[.82,.95,48]}/><meshBasicMaterial color={u.color} transparent depthTest={false} depthWrite={false} toneMapped={false} side={THREE.DoubleSide}/>
    </mesh>
    <sprite ref={s=>{pins.current[i]=s;}} renderOrder={60+u.index}><spriteMaterial map={u.texture} transparent depthTest={false} depthWrite={false} toneMapped={false} fog={false}/></sprite>
  </group>)}</group>;
}
