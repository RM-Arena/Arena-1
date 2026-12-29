import {getLanguage} from './i18n/locale';
import {strategyDisplayName} from './strategyIdentity';
import {useEffect,useMemo,useState} from 'react';
import {FileText,History,ListChecks,Play,RotateCw,Trash2,Video,X} from 'lucide-react';
import {SEASON_LABELS,seasonOfMap,type MatchRecord,type TeamId} from './types';
import {formatBytes} from './DeleteMatchDialog';
import {canDeleteMatch,reconcileSelection,selectionSummary} from './matchSelection';
import {isCleanFinish,matchStatus} from './matchDiagnostics';

function clock(seconds:number){return `${String(Math.floor(seconds/60)).padStart(2,'0')}:${String(Math.floor(seconds%60)).padStart(2,'0')}`;}
const day=(iso:string)=>new Date(iso).toLocaleDateString(getLanguage(),{month:'long',day:'numeric',weekday:'long'});

// One line per match, grouped by day. Clicking a line opens its log; ticking lines is a mode of its own, so the list
// reads as results first and as files only when someone is cleaning up.
export function MatchHistory({matches,onReplay,onVideo,onDelete,onBattle,onLogs,onRefresh,saving={}}:{onLogs:(id:string)=>void;onRefresh:()=>void;saving?:Record<string,string>;onVideo:(id:string)=>void;matches:MatchRecord[];onReplay:(id:string)=>void;onDelete:(matches:MatchRecord[])=>void;onBattle:()=>void}){
  const [selected,setSelected]=useState<Set<string>>(()=>new Set()),[managing,setManaging]=useState(false);
  const summary=selectionSummary(selected,matches);
  useEffect(()=>setSelected(old=>reconcileSelection(old,matches)),[matches]);
  const days=useMemo(()=>{const groups:[string,MatchRecord[]][]=[];for(const m of matches){const label=day(m.created_at);if(groups.at(-1)?.[0]===label)groups.at(-1)![1].push(m);else groups.push([label,[m]]);}return groups;},[matches,getLanguage()]);
  function toggle(id:string){setSelected(old=>{const next=new Set(old);if(next.has(id))next.delete(id);else next.add(id);return next;});}
  function manage(on:boolean){setManaging(on);if(!on)setSelected(new Set());}
  const used=matches.reduce((sum,m)=>sum+(m.replay_bytes||0)+(m.video_bytes||0),0);
  return <main className="page history-page">
    <div className="page-head"><div><h1>比赛与回放</h1><p>{matches.length?`本机共 ${matches.length} 场，正常完成 ${matches.filter(isCleanFinish).length} 场，${matches.filter(m=>m.has_replay).length} 场可以回放，占用 ${formatBytes(used)}。`:'比赛结果、策略版本和完整回放都保存在本机。'}</p></div>
      <div className="page-actions">{!!matches.length&&<button aria-pressed={managing} onClick={()=>manage(!managing)}>{managing?<X size={16}/>:<ListChecks size={16}/>}{managing?'完成':'批量管理'}</button>}<button onClick={onRefresh}><RotateCw size={16}/>刷新</button></div></div>
    {managing&&<div className="history-bar" role="toolbar" aria-label="批量管理"><span aria-live="polite">{summary.selected.length?`已选 ${summary.selected.length} 场，回放与视频 ${formatBytes(summary.bytes)}`:'勾选要删除的比赛。进行中和正在转码的比赛不能选。'}</span>
      <button disabled={!summary.eligible.length} onClick={()=>setSelected(summary.all?new Set():new Set(summary.eligible.map(m=>m.id)))}>{summary.all?'取消全选':'全选可删除比赛'}</button>
      <button className="danger" disabled={!summary.selected.length} onClick={()=>onDelete(summary.selected)}><Trash2 size={16}/>批量删除{summary.selected.length?`（${summary.selected.length}）`:''}</button></div>}
    {days.map(([label,list])=><section key={label} className="history-day"><h2>{label}</h2><ul className="matches">{list.map(m=>{
      const {red,blue}=m.metadata.teams,winner=m.result?.winner,status=matchStatus(m),clean=isCleanFinish(m)&&!status.detail,custom=!!Object.keys(m.metadata.battle_settings||{}).length,id=m.id.slice(0,8);
      const commander=(team:TeamId)=>{
        const log=m.metadata.commanders?.[team];
        return log&&<small>{log.strategy&&log.strategy.model+' → '}{log.model}</small>;
      };
      const video=m.has_video?null:saving[m.id]??(m.video_status?(m.video_status==='failed'?'MP4 保存未完成':m.video_status==='processing'?'MP4 转码中':'等待 MP4 保存'):null);
      return <li key={m.id} data-match={m.id} className={`match ${winner?`won-${winner}`:''} ${selected.has(m.id)?'picked':''}`} onClick={e=>{if(!(e.target as HTMLElement).closest('button,input,a'))managing?canDeleteMatch(m)&&toggle(m.id):onLogs(m.id);}}>
        {managing?<input type="checkbox" aria-label={`选择比赛 ${id}`} title={canDeleteMatch(m)?'选择这场比赛':'比赛或视频转码进行中，结束后才能删除'} checked={selected.has(m.id)&&canDeleteMatch(m)} disabled={!canDeleteMatch(m)} onChange={()=>toggle(m.id)}/>:<time dateTime={m.created_at}>{new Date(m.created_at).toLocaleTimeString(getLanguage(),{hour:'2-digit',minute:'2-digit',hour12:false})}</time>}
        <div className="match-sides"><strong className="red">{strategyDisplayName(red)}{commander('red')}</strong><span className="match-result"><b className="num">{m.result?clock(m.result.time):'--:--'}</b><small>{winner?(winner==='red'?'红方胜':'蓝方胜'):m.result?'平局':'无结果'}</small></span><strong className="blue">{strategyDisplayName(blue)}{commander('blue')}</strong></div>
        <div className="match-about"><button className="match-log-link" aria-label={`查看比赛 ${id} 日志`} onClick={()=>onLogs(m.id)}><span>{SEASON_LABELS[seasonOfMap(m.metadata.map)]}，种子 {m.metadata.seed}</span></button>{!clean&&<span className={`tag ${status.className==='finished'?'warn':['error','interrupted'].includes(status.className)?'bad':''}`} title={status.detail||undefined}>{status.detail||status.label}</span>}{custom&&<span className="tag" title="这场对局使用非默认战场参数，不计入 Elo">自定义参数</span>}{video&&<span className="tag" title={m.video_error||undefined}>{video}</span>}</div>
        <div className="match-actions"><button className="play" disabled={!m.has_replay} title={m.has_replay?(m.replay_bytes?`回放 ${formatBytes(m.replay_bytes)}`:'播放回放'):'回放已被清理'} onClick={()=>onReplay(m.id)}><Play size={15} fill="currentColor"/>播放</button>{m.has_video&&<button onClick={()=>onVideo(m.id)}><Video size={16}/>MP4</button>}<button className="icon-button" title="比赛日志" aria-label={`日志 ${id}`} onClick={()=>onLogs(m.id)}><FileText size={17}/></button><button className="icon-button delete-match" disabled={!canDeleteMatch(m)} title="删除比赛记录、回放与 MP4" aria-label={`删除比赛 ${id}`} onClick={()=>onDelete([m])}><Trash2 size={17}/></button></div>
      </li>;})}</ul></section>)}
    {!matches.length&&<div className="empty"><History size={34}/><p>打完第一场比赛后，记录和回放会出现在这里。</p><button className="solid" onClick={onBattle}>去打一场</button></div>}
  </main>;
}
