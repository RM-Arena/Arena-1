import {useCallback,useState} from 'react';
import {Scan} from 'lucide-react';
import type {CameraMode} from './types';
import './defaultView.css';

// There is no mode transition when a spectator pans or zooms the free
// camera. Revisions request an explicit lens and orbit reset in that case.
export function useSpectatorCamera(){
  const [camera,setCamera]=useState<CameraMode>('orbit');
  const [homeRevision,reset]=useState(0);
  const [moved,setMoved]=useState(false);
  const onOrbitStart=useCallback(()=>setMoved(true),[]);
  const home=useCallback(()=>{
    setCamera('orbit');
    setMoved(false);
    reset(n=>n+1);
  },[]);
  const change=useCallback((view:CameraMode)=>{
    if(view==='orbit')home();
    else setCamera(view);
  },[home]);
  return {camera,setCamera:change,home,homeRevision,onOrbitStart,away:camera!=='orbit'||moved};
}

export function DefaultViewButton({onReset}:{onReset:()=>void}){
  return <button type="button" className="camera-home" data-no-record="" data-sound="select"
    onClick={onReset} title="返回默认视角 (1)" aria-keyshortcuts="1" aria-label="返回默认视角">
    <Scan size={15} strokeWidth={2}/><span>返回默认视角</span><kbd>1</kbd>
  </button>;
}
