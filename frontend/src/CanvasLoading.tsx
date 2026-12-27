import type {ReactNode} from 'react';
import {useThree} from '@react-three/fiber';
import {Html} from '@react-three/drei';

// Suspense can mount before Fiber connects its event target. Keep the loading
// overlay on one host, so Drei doesn't recreate a React root on the same DOM
// node while React is still unmounting the previous one.
export function CanvasLoading({children}:{children:ReactNode}){
  const host=useThree(state=>state.gl.domElement.parentElement);
  return host?<Html center portal={{current:host}}>{children}</Html>:null;
}
