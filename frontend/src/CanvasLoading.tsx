import {useMemo,type ComponentProps,type ReactNode} from 'react';
import {useThree} from '@react-three/fiber';
import {Html} from '@react-three/drei';

// DOM pinned to the canvas's own parent. Left to itself, Drei falls back to that parent until Fiber connects its event
// target, then switches: it recreates a React root on the same DOM node while React is still unmounting the previous
// one, and leaving the page throws "removeChild … not a child of this node".
export function CanvasHtml(props:Omit<ComponentProps<typeof Html>,'portal'>){
  const host=useThree(state=>state.gl.domElement.parentElement),portal=useMemo(()=>host&&{current:host},[host]);
  return portal?<Html {...props} portal={portal}/>:null;
}
// Suspense can mount before Fiber connects its event target.
export function CanvasLoading({children}:{children:ReactNode}){return <CanvasHtml center>{children}</CanvasHtml>;}
