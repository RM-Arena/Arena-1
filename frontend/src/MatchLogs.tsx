import {useEffect,useMemo,useRef,useState} from 'react';
import {createPortal} from 'react-dom';
import {AlertTriangle,ChevronDown,Download,FileText,RotateCw,X} from 'lucide-react';
import {SEASON_LABELS,seasonOfMap,type MatchEvent,type MatchLog,type Replay} from './types';
import {decisionTimingText,diagnosticText,isRuntimeDiagnostic,logLevel,matchEventKey,cleanLogEntries,runtimeIssues} from './matchDiagnostics';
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

const FILTERS=[['runtime','运行诊断'],['all','全部'],['error','错误'],['warning','提醒'],['info','事件']] as const;
const LEVEL:Record<string,[string,string]>={error:['错误','bad'],warning:['提醒','warn']};
function unit(e:MatchEvent){const team=e.team==='red'?'红方':e.team==='blue'?'蓝方':'',slot=/-(\d+)$/.exec(e.robot||'')?.[1];return slot?`${team||(e.robot!.startsWith('red')?'红方':'蓝方')} ${slot} 号`:e.robot||team;}

// One row per entry: when, how serious, what, who. The row opens to its timings, traceback and raw record; errors start open.
function LogEntry({entry:e,text}:{entry:MatchEvent;text:string}){
  const kind=logLevel(e),level=LEVEL[kind];
  return <details className="log-entry" open={kind==='error'}><summary><time className="num">{clock(e.time??e.tick*.05)}</time>
    <strong>{level&&<span className={`tag ${level[1]}`}>{level[0]}</span>}{text}</strong>
    <small>{[unit(e),`tick ${e.tick}`,text!==e.type&&e.type].filter(Boolean).join('，')}</small><ChevronDown size={16}/></summary>
    <div>{decisionTimingText(e).map((line,i)=><p key={i}>{line}</p>)}{!!e.logs?.length&&<pre>{e.logs.join('\n')}</pre>}<pre>{JSON.stringify(e,null,2)}</pre></div></details>;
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
  const counts=useMemo(()=>{const n:Record<string,number>={};for(const e of data?.entries??[]){const level=logLevel(e);n[level]=(n[level]??0)+1;}return n;},[data]);
  function exportLog(){if(data)download(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}),`arena-${data.match_id}-log.json`);}
  return createPortal(<dialog ref={dialog} className="sheet match-log-dialog" aria-labelledby="match-log-title" onCancel={e=>{e.preventDefault();onClose();}} onClick={e=>{if(e.target!==e.currentTarget)return;const box=e.currentTarget.getBoundingClientRect();if(e.clientX<box.left||e.clientX>box.right||e.clientY<box.top||e.clientY>box.bottom)onClose();}}>
    <div className="sheet-head"><div><h2 id="match-log-title">比赛日志</h2>{data?<p><span className="text-red">{strategyDisplayName(data.metadata.teams.red)}</span> 对 <span className="text-blue">{strategyDisplayName(data.metadata.teams.blue)}</span><small>{SEASON_LABELS[seasonOfMap(data.metadata.map)]}，种子 {data.metadata.seed}，编号 {data.match_id.slice(0,8)}</small></p>:<p>{id?`编号 ${id.slice(0,8)}`:'本地回放'}</p>}</div>
      <button className="icon-button" onClick={onClose} aria-label="关闭比赛日志" autoFocus><X size={20}/></button></div>
    <div className="match-log-tools"><div className="seg" role="group" aria-label="日志级别">{FILTERS.map(([key,label])=><button key={key} className="bars" aria-label={label} aria-pressed={filter===key} onClick={()=>{setFilter(key);setLimit(150);}}>{label}{(key==='error'||key==='warning')&&!!counts[key]&&<b className="num">{counts[key]}</b>}</button>)}</div>
      <input type="search" aria-label="搜索比赛日志" placeholder="搜索机器人、异常或事件" value={query} onChange={e=>{setQuery(e.target.value);setLimit(150);}}/>
      <button className="icon-button" onClick={()=>setRevision(v=>v+1)} disabled={loading} aria-label="刷新比赛日志" title="刷新"><RotateCw size={17}/></button><button className="icon-button" onClick={exportLog} disabled={!data} aria-label="导出比赛日志" title="导出为 JSON"><Download size={17}/></button></div>
    <div className="sheet-body match-log-entries" role="region" aria-label="比赛日志内容" aria-busy={loading} tabIndex={0}>
      {data?.error&&<p className="note bad" role="alert">{data.error}</p>}{error&&<p className="note bad" role="alert">{error}</p>}
      {!!data?.summary.policy_lags&&filter!=='info'&&filter!=='error'&&<p className="note">{data.summary.policy_lags} 次决策延迟。延迟只作提醒，不算策略报错。</p>}
      {loading&&!data&&<p className="match-log-state" role="status">正在读取日志。第一次打开旧回放要扫描整场记录，会慢一些。</p>}
      {entries.slice(0,limit).map((e,i)=><LogEntry key={matchEventKey(e)+i} entry={e} text={isRuntimeDiagnostic(e)?diagnosticText(e):eventText(e)||diagnosticText(e)}/>)}
      {data&&!loading&&!entries.length&&<p className="match-log-state">{filter==='runtime'&&!query?'没有运行异常或停滞提醒。切换到「全部」查看比赛事件。':data.entries.length?'没有匹配的日志。':'本场尚无事件或异常记录。'}</p>}
      {entries.length>limit&&<button className="match-log-more" onClick={()=>setLimit(n=>n+150)}>继续显示，还有 {entries.length-limit} 条</button>}</div>
  </dialog>,document.fullscreenElement||document.body);
}
