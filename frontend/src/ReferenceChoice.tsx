import {useEffect,useState} from 'react';
import {strategyName} from './strategyIdentity';
import type {Season} from './types';
import './referenceChoice.css';

export type References='hidden'|'visible';
interface ReferenceStrategy{key:string;title:string;model:string|null}

// The two kinds of task: design alone, or start from the strategies that already exist.
export function ReferenceChoice({value,onChange,season,mode='team',robot,disabled=false}:{value:References;onChange:(v:References)=>void;season:Season;mode?:string;robot?:number;disabled?:boolean}){
  const [found,setFound]=useState<ReferenceStrategy[]|null>(null);
  useEffect(()=>{
    const abort=new AbortController(),query=new URLSearchParams({season,mode,...(robot===undefined?{}:{robot:String(robot)})});
    setFound(null);
    void fetch(`/api/reference-strategies?${query}`,{signal:abort.signal}).then(r=>r.ok?r.json():[]).then((list:ReferenceStrategy[])=>{setFound(list);if(!list.length)onChange('hidden');}).catch(()=>{});
    return()=>abort.abort();
  },[season,mode,robot]);// eslint-disable-line react-hooks/exhaustive-deps
  const none=found?.length===0,names=(found||[]).slice(0,3).map(s=>strategyName(s.title)).join('、'),more=(found?.length??0)>3?` 等 ${found!.length} 份策略`:'';
  return <div className="field reference-choice"><span id="reference-choice-label">参考策略</span>
    <div className="seg" role="group" aria-labelledby="reference-choice-label">
      <button type="button" aria-pressed={value==='hidden'} disabled={disabled} onClick={()=>onChange('hidden')}>不可见</button>
      <button type="button" aria-pressed={value==='visible'} disabled={disabled||!found||none} onClick={()=>onChange('visible')}>可见</button></div>
    <span aria-live="polite">{none?'这个赛季还没有可用的参考策略，先在策略库检查更新'
      :value==='visible'?`任务里附上 ${names}${more} 的源码，Agent 可以借鉴，也可以拿来练习`
      :'任务要求 Agent 独立设计，不看已有策略'}</span></div>;
}
