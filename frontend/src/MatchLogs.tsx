import {useEffect,useMemo,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {AlertTriangle,Download,FileText,RotateCw,X} from 'lucide-react';
import type {MatchEvent,MatchLog,Replay} from './types';
import {diagnosticText,isRuntimeDiagnostic,logLevel,matchEventKey,cleanLogEntries,runtimeIssues} from './matchDiagnostics';
import {strategyDisplayName} from './strategyIdentity';
import {clock,download} from './media';
import './matchLogs.css';

export function RuntimeNotice({events,time,onLogs}:{events:MatchEvent[];time:number;onLogs:()=>void}){
  const {active,count}=runtimeIssues(events,time);
  if(!count)return null;
  const failure=active.find(e=>logLevel(e)==='error'),latest=failure??active.at(-1),error=!!failure;
  // Leave the log accessible without covering a stationary camera for the
  // remainder of a match. Persistent policy failures stay expanded.
  const expanded=latest&&(error||time-(latest.time??latest.tick*.05)<7);
  return <div className={`runtime-notice ${error?'has-error':''}`} role={error?'alert':'status'} aria-live="polite">
    <AlertTriangle size={17}/><div><strong>{expanded?(error?'比赛运行异常':'比赛运行提醒'):`运行提醒 · ${count} 条`}</strong>{expanded&&<span>{diagnosticText(latest)}{active.length>1?`（另有 ${active.length-1} 项）`:''}</span>}</div>
    <button onClick={onLogs}><FileText size={14}/>查看日志</button>
  </div>;
}

export function MatchLogDialog({id,replay,onClose,eventText,onLoaded}:{id?:string;replay?:Replay;onClose:()=>void;eventText:(e:MatchEvent)=>string;onLoaded:()=>void}){
  const [data,setData]=useState<MatchLog|null>(null),[error,setError]=useState(''),[loading,setLoading]=useState(false);
  const [filter,setFilter]=useState('runtime'),[query,setQuery]=useState(''),[limit,setLimit]=useState(150),[revision,setRevision]=useState(0);
  const dialog=useRef<HTMLDialogElement>(null);
  useEffect(()=>{const previous=document.activeElement as HTMLElement|null;dialog.current?.showModal();return()=>{if(previous?.isConnected)previous.focus();};},[]);
  useEffect(()=>{
    let cancelled=false;const controller=new AbortController();
    async function load(){
      setLoading(true);setError('');
      try{
        let value:MatchLog;
        if(id){const response=await fetch(`/api/matches/${encodeURIComponent(id)}/logs`,{signal:controller.signal});value=await response.json();if(!response.ok)throw new Error((value as unknown as {detail:string}).detail||'无法读取日志');}
        else if(replay){
          const entries=cleanLogEntries([...replay.frames.flatMap(f=>f.events),...(replay.diagnostics??[])]);
          const diagnostics=entries.filter(isRuntimeDiagnostic);
          value={match_id:replay.metadata.match_id||'本地回放',status:'finished',metadata:replay.metadata,result:replay.result,error:null,
            summary:{policy_errors:diagnostics.filter(e=>e.type==='policy_error').length,policy_lags:diagnostics.filter(e=>e.type==='policy_lag').length,runtime_warnings:diagnostics.filter(e=>e.type==='runtime_warning').length},entries};
        }else throw new Error('尚无比赛日志');
        if(!cancelled){setData(value);if(id)onLoaded();}
      }catch(e){if(!cancelled)setError((e as Error).message);}finally{if(!cancelled)setLoading(false);}
    }
    void load();return()=>{cancelled=true;controller.abort();};
  },[id,replay,revision,onLoaded]);
  const entries=useMemo(()=>[...(data?.entries||[])].reverse().filter(e=>(filter==='all'||filter==='runtime'&&isRuntimeDiagnostic(e)||logLevel(e)===filter)&&(!query||JSON.stringify(e).toLowerCase().includes(query.toLowerCase())||diagnosticText(e).includes(query)||eventText(e).includes(query))),[data,filter,query,eventText]);
  const errorCount=useMemo(()=>data?.entries.filter(e=>logLevel(e)==='error').length||0,[data]);
  function exportLog(){if(data)download(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}),`arena-${data.match_id}-log.json`);}
  return createPortal(<dialog ref={dialog} className="match-log-dialog" aria-labelledby="match-log-title" onCancel={e=>{e.preventDefault();onClose();}} onClick={e=>{if(e.target!==e.currentTarget)return;const box=e.currentTarget.getBoundingClientRect();if(e.clientX<box.left||e.clientX>box.right||e.clientY<box.top||e.clientY>box.bottom)onClose();}}>
    <div className="dialog-heading"><div><span className="eyebrow">MATCH LOG</span><h2 id="match-log-title"><FileText size={20}/>比赛日志 <code>{(id||data?.match_id||'').slice(0,8)}</code></h2></div><button className="icon-button" onClick={onClose} aria-label="关闭比赛日志" autoFocus><X size={20}/></button></div>
    {data&&<div className="match-log-summary"><div><span className="text-red">{strategyDisplayName(data.metadata.teams.red)}</span><span> vs </span><span className="text-blue">{strategyDisplayName(data.metadata.teams.blue)}</span></div><small>{data.metadata.map} · SEED {data.metadata.seed} · 错误 {errorCount} · 决策延迟 {data.summary.policy_lags} · 运行提醒 {data.summary.runtime_warnings}</small>{data.summary.policy_lags>0&&<small>其中 {data.summary.policy_lags} 次决策延迟；延迟提醒不计作策略报错。</small>}{data.error&&<p role="alert">{data.error}</p>}</div>}
    <div className="match-log-tools"><div role="group" aria-label="日志级别">{[['runtime','运行诊断'],['all','全部'],['error','错误'],['warning','提醒'],['info','事件']].map(([key,label])=><button key={key} aria-pressed={filter===key} onClick={()=>{setFilter(key);setLimit(150);}}>{label}</button>)}</div><input aria-label="搜索比赛日志" placeholder="搜索机器人、异常或事件…" value={query} onChange={e=>{setQuery(e.target.value);setLimit(150);}}/><button onClick={()=>setRevision(v=>v+1)} disabled={loading} aria-label="刷新比赛日志"><RotateCw size={14}/></button><button onClick={exportLog} disabled={!data}><Download size={14}/>导出</button></div>
    {loading&&<p className="match-log-state" role="status">正在读取日志，首次打开旧回放时需要扫描比赛记录…</p>}{error&&<p className="match-log-state log-error" role="alert">{error}</p>}
    <div className="match-log-entries" aria-label="比赛日志内容">{entries.slice(0,limit).map((e,i)=><article className={`log-entry log-${logLevel(e)}`} key={matchEventKey(e)+i}><time>{clock(e.time??e.tick*.05)}</time><div><strong>{isRuntimeDiagnostic(e)?diagnosticText(e):eventText(e)||diagnosticText(e)}</strong><small>{e.type}{e.team?` · ${e.team==='red'?'红方':'蓝方'}`:''}{e.robot?` · ${e.robot}`:''} · tick {e.tick}</small>{!!e.logs?.length&&<pre>{e.logs.join('\n')}</pre>}<details><summary>原始记录</summary><pre>{JSON.stringify(e,null,2)}</pre></details></div></article>)}{data&&!loading&&!entries.length&&<p className="match-log-state">{filter==='runtime'&&!query?'暂无运行异常或停滞提醒，可切换「全部」查看比赛事件。':data.entries.length?'没有匹配的日志。':'本场尚无事件或异常记录。'}</p>}{entries.length>limit&&<button className="match-log-more" onClick={()=>setLimit(n=>n+150)}>继续显示（剩余 {entries.length-limit} 条）</button>}</div>
  </dialog>,document.fullscreenElement||document.body);
}
