import {useEffect,useRef,useState} from 'react';
import {robotImage} from './thumbnails';
import type {TeamId} from './types';
import './robotThumb.css';

// A studio render of a robot, drawn once it scrolls into view. Without a team it stays colourless: red and blue only mean the two sides.
export function RobotThumb({asset,team}:{asset?:string;team?:TeamId}){
  const box=useRef<HTMLSpanElement>(null),[seen,setSeen]=useState(false),[src,setSrc]=useState('');
  useEffect(()=>{const view=new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting)){setSeen(true);view.disconnect();}});view.observe(box.current!);return()=>view.disconnect();},[]);
  useEffect(()=>{setSrc('');if(!seen||!asset)return;let live=true;robotImage(asset,team??'red','card').then(png=>{if(live)setSrc(png);}).catch(()=>{});return()=>{live=false;};},[seen,asset,team]);
  // The 2027 drone hangars (276x) are wide boxes that already fill their render.
  return <span ref={box} className={`robot-thumb ${team??'plain'}${asset&&/\/robot-276/.test(asset)?' wide':''}`}>{src&&<img src={src} alt="" draggable={false}/>}</span>;
}
