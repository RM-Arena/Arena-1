import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {createPortal} from 'react-dom';
import type {BroadcastDirector} from './broadcast';
import {KILL_CUES,type KillHighlight} from './killAnnouncements';
import type {Frame} from './types';
import {ROLE_NAMES} from './types';
import './killAnnouncement.css';

export function KillAnnouncement({director,frame,images,paused}:{director:BroadcastDirector;frame:Frame;images:Record<string,string>;paused:boolean}){
  const [highlight,setHighlight]=useState<KillHighlight|null>(null),pausedRef=useRef(paused);pausedRef.current=paused;
  useEffect(()=>{
    let id:number,last=performance.now();
    const animate=(now:number)=>{director.advanceHighlight(Math.min(100,now-last),pausedRef.current);last=now;
      const current=director.highlight;setHighlight(previous=>previous?.key===current?.key?previous:current);id=requestAnimationFrame(animate);};
    id=requestAnimationFrame(animate);return()=>cancelAnimationFrame(id);
  },[director]);
  if(!highlight)return null;
  const cue=KILL_CUES[highlight.cue],killer=frame.robots.find(r=>r.id===highlight.killer),image=killer?images[`${killer.model_asset}|${killer.team}`]:undefined;
  const side=highlight.team==='red'?'红方':'蓝方',name=killer?`${side} ${killer.slot} 号${ROLE_NAMES[killer.role]}`:side;
  const style={'--kill-life':`${highlight.life}ms`} as CSSProperties,shared={style,'data-kill-announcement':highlight.cue,role:'status','aria-live':'polite','aria-label':`${cue.title}，${name}`} as const;
  // Streaks join the kill feed; only a wiped team takes the middle of the picture.
  if(highlight.cue!=='aced'){
    const host=document.querySelector('#viewport .bc-killfeed');if(!host)return null;
    return createPortal(<div className={`kill-streak ${highlight.team} ${paused?'paused':''}`} {...shared}>
      {killer&&<span className={`bc-kill-bot ${killer.team}`}>{image&&<img src={image} alt=""/>}<em>{killer.slot}</em></span>}<strong>{cue.title}</strong>
    </div>,host,highlight.key);
  }
  return <div key={highlight.key} className={`kill-ace ${highlight.team} ${paused?'paused':''}`} {...shared}>
    <i/><i/><div><strong>{cue.title}</strong><span>{highlight.team==='red'?'蓝方':'红方'}地面机器人全部阵亡</span></div>
  </div>;
}
