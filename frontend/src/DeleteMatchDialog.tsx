import {getLanguage} from './i18n/locale';
import {strategyDisplayName} from './strategyIdentity';
import {useEffect,useRef,useState} from 'react';
import {X} from 'lucide-react';
import type {MatchRecord} from './types';
import './archive.css';

export function formatBytes(bytes:number){if(bytes>=1e9)return `${(bytes/1e9).toFixed(1)} GB`;if(bytes>=1e6)return `${Math.round(bytes/1e6)} MB`;if(bytes>=1e3)return `${Math.round(bytes/1e3)} KB`;return `${bytes} B`;}

// Deleting removes the journal row and its replay file from this machine; Elo standings keep the games already rated.
export function DeleteMatchDialog({matches,onCancel,onConfirm}:{matches:MatchRecord[];onCancel:()=>void;onConfirm:(onProgress:(done:number)=>void)=>Promise<void>}){
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[progress,setProgress]=useState(0);
  const dialog=useRef<HTMLElement>(null);
  useEffect(()=>{const onKey=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!busy)onCancel();};window.addEventListener('keydown',onKey);return()=>window.removeEventListener('keydown',onKey);},[busy,onCancel]);
  useEffect(()=>{
    const previous=document.activeElement as HTMLElement|null;
    const trap=(event:KeyboardEvent)=>{if(event.key!=='Tab')return;const buttons=[...(dialog.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')||[])];const first=buttons[0],last=buttons[buttons.length-1];if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}else if(!first)event.preventDefault();};
    document.addEventListener('keydown',trap);return()=>{document.removeEventListener('keydown',trap);if(previous?.isConnected)previous.focus();};
  },[]);
  async function confirm(){setBusy(true);setError('');setProgress(0);try{await onConfirm(setProgress);}catch(e){setError((e as Error).message);setBusy(false);}}
  const count=matches.length,replays=matches.filter(m=>m.has_replay).length,videos=matches.filter(m=>m.has_video).length,bytes=matches.reduce((sum,m)=>sum+(m.replay_bytes||0)+(m.video_bytes||0),0),match=matches[0];
  const {map,seed}=match.metadata;
  return <div className="modal" onClick={e=>{if(e.target===e.currentTarget&&!busy)onCancel();}}><section ref={dialog} className="sheet delete-match-dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-match-title" aria-describedby="delete-match-note">
    <div className="sheet-head"><h2 id="delete-match-title">{count===1?'删除这场比赛？':`删除选中的 ${count} 场比赛？`}</h2><button className="icon-button" onClick={onCancel} disabled={busy} aria-label="关闭"><X size={20}/></button></div>
    <div className="sheet-body">
      <ul className="delete-list">{matches.slice(0,5).map(m=><li key={m.id}><span className="text-red">{strategyDisplayName(m.metadata.teams.red)}</span> 对 <span className="text-blue">{strategyDisplayName(m.metadata.teams.blue)}</span>{count===1&&<small>{new Date(match.created_at).toLocaleString(getLanguage(),{hour12:false})}，{map}，种子 {seed}</small>}</li>)}{count>5&&<li>另有 {count-5} 场</li>}</ul>
      <p id="delete-match-note">{count===1?'比赛记录':`这 ${count} 场比赛的记录`}{replays>0?`、${count===1?'':`${replays} 份`}回放`:''}{videos>0?`、${count===1?'':`${videos} 份`}MP4`:''}会从本机永久删除{bytes?`，腾出 ${formatBytes(bytes)}`:''}，无法恢复。排行榜积分不变。</p>
      {error&&<p className="note bad" role="alert">{error}</p>}</div>
    <div className="sheet-foot"><button onClick={onCancel} disabled={busy} autoFocus>取消</button><button className="danger" onClick={confirm} disabled={busy}>{busy?`正在删除 ${progress} / ${count}…`:count===1?'永久删除':`永久删除 ${count} 场`}</button></div>
  </section></div>;
}
