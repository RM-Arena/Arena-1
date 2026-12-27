import {forwardRef,useImperativeHandle,useMemo,useRef} from 'react';
import * as THREE from 'three';

// Both assembly frames have the same local coordinates. The field slopes
// towards their origins, 300 mm from the centre of the deck on a diagonal.
const pin=new THREE.Vector3(-.21,.27+.3*Math.SQRT1_2*Math.tan(Math.PI/120),.77);
const up=new THREE.Vector3(0,1,0);
const sleeveProfile=[
  [.019,.014],[.019,.052],[.031,.061],[.031,.081],[.027,.084],
  [.027,.284],[.032,.288],[.032,.302],[.026,.305],[.026,.311],[.017,.311],
].map(([r,h])=>new THREE.Vector2(r,h));

export type StrutHandle={pose:(carriage:THREE.Vector3,lift:number)=>void};

// Follow the interpolated column, including in paused replays. The upper
// joint slides down to the outer column when the inner column retracts.
export const CoreStrut=forwardRef<StrutHandle>(function CoreStrut(_,ref){
  const body=useRef<THREE.Group>(null),sleeve=useRef<THREE.Mesh>(null);
  const rod=useRef<THREE.Mesh>(null),end=useRef<THREE.Mesh>(null);
  const direction=useMemo(()=>new THREE.Vector3(),[]);
  useImperativeHandle(ref,()=>({
    pose(carriage,lift){
      direction.set(carriage.x,carriage.y+Math.max(.14,lift-.036),carriage.z+.052).sub(pin);
      const length=direction.length();
      body.current!.quaternion.setFromUnitVectors(up,direction.normalize());
      sleeve.current!.scale.y=Math.min(1,(length-.05)/.311);
      rod.current!.scale.y=length;
      rod.current!.position.y=length/2;
      end.current!.position.y=length;
    },
  }),[direction]);
  return <group ref={body} name="CoreStrut" position={pin}>
    <mesh ref={sleeve}><latheGeometry args={[sleeveProfile,16]}/>
      <meshStandardMaterial color="#343b47" metalness={.63} roughness={.36}/></mesh>
    <mesh ref={rod}><cylinderGeometry args={[.017,.017,1,12]}/>
      <meshStandardMaterial color="#b2bfcd" metalness={.7} roughness={.29}/></mesh>
    <mesh ref={end}><sphereGeometry args={[.034,12,8]}/>
      <meshStandardMaterial color="#444f60" metalness={.6} roughness={.39}/></mesh>
  </group>;
});
