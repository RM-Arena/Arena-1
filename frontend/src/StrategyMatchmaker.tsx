import {translate} from './i18n/translate';
import {getLanguage} from './i18n/locale';
import {useEffect,useRef,useState} from 'react';
import {Search,X} from 'lucide-react';
import {MODE_LABELS,SEASON_LABELS,type CatalogEntry,type Season,type StrategySummary,type TeamId,type TeamLineup} from './types';
import {providerOf} from './agents';
import {AgentBadge,AgentLogo} from './agentLogos';
import {strategyDisplayName} from './strategyIdentity';
import {compatibleStrategies,lineupText,registeredLineup,strategySeason} from './strategyMatchup';
import {STYLE_AXES,TACTICS,TAGS} from './showcaseViz';
import {useDialog} from './dialogFocus';
import './matchTools.css';

const SIDE:Record<TeamId,string>={red:'红方',blue:'蓝方'};
const tacticName=(d?:StrategySummary)=>d?.profile?.tactic?TACTICS[d.profile.tactic]?.name??d.profile.tactic:'';

// One job: put a strategy on each side. Red sits at the left end of every line and blue at the right, as they do in the
// line-up at the bottom; ticking strategies opens the comparison and is optional.
export function StrategyMatchmaker({catalog,red,blue,season,onClose,onApply}:{catalog:Record<string,CatalogEntry>;red:string;blue:string;season:Season;onClose:()=>void;onApply:(red:string,blue:string,season:Season,lineup:TeamLineup)=>void}){
  const [query,setQuery]=useState(''),[filter,setFilter]=useState<Season|'all'>(season),[picks,setPicks]=useState({red,blue}),[compare,setCompare]=useState<string[]>([]),[summaries,setSummaries]=useState<Record<string,StrategySummary>>({});
  const panel=useRef<HTMLDivElement>(null);useDialog(panel,onClose);
  useEffect(()=>{let active=true;fetch('/api/strategies').then(r=>r.ok?r.json():[]).then((v:StrategySummary[])=>{if(active)setSummaries(Object.fromEntries(v.map(s=>[s.key,s])));}).catch(()=>{});return()=>{active=false;};},[]);
  const entries=Object.entries(catalog).filter(([,s])=>(filter==='all'||strategySeason(s)===filter)&&`${translate(strategyDisplayName(s),'en')} ${strategyDisplayName(s)} ${s.name} ${s.agent?.model||''} ${lineupText(s)}`.toLowerCase().includes(query.trim().toLowerCase())).sort((a,b)=>strategyDisplayName(a[1]).localeCompare(strategyDisplayName(b[1]),getLanguage()));
  const compatible=compatibleStrategies(catalog[picks.red],catalog[picks.blue]),chosen=!!catalog[picks.red]&&!!catalog[picks.blue];
  function toggle(id:string){setCompare(old=>old.includes(id)?old.filter(v=>v!==id):old.length<3?[...old,id]:old);}
  const pick=(team:TeamId,id:string)=><button className={`mm-pick bars ${team}`} aria-pressed={picks[team]===id} onClick={()=>setPicks(v=>({...v,[team]:id}))}>{SIDE[team]}</button>;
  const side=(team:TeamId)=>{const s=catalog[picks[team]];return <div className={`mm-side ${team}`}><AgentBadge provider={providerOf(s?.agent)} size={40} ring={`var(--${team})`}/><span><small>{SIDE[team]}</small><strong title={strategyDisplayName(s)}>{strategyDisplayName(s)||'还没选'}</strong></span></div>;};
  return <div className="modal" onMouseDown={e=>{if(e.target===e.currentTarget)onClose();}}><div ref={panel} tabIndex={-1} className="sheet matchmaker" role="dialog" aria-modal="true" aria-labelledby="matchmaker-title">
    <header className="sheet-head"><div><h2 id="matchmaker-title">选择双方策略</h2><p>双方要用同一赛季的策略。每份策略带着自己锁定的阵容上场。</p></div><button className="icon-button" aria-label="关闭" title="关闭 (Esc)" onClick={onClose}><X size={20}/></button></header>
    <div className="mm-search"><label><Search size={16}/><input type="search" aria-label="查找对战策略" placeholder="策略名、生成模型或机器人型号" value={query} onChange={e=>setQuery(e.target.value)}/></label><select aria-label="策略赛季" value={filter} onChange={e=>setFilter(e.target.value as Season|'all')}><option value="2027">RMUC 2027</option><option value="2026">RMUC 2026</option><option value="all">全部赛季</option></select><span aria-live="polite">{entries.length} 份</span></div>
    <div className="matchmaker-list">{entries.map(([id,s])=>{const d=summaries[id],name=strategyDisplayName(s),plan=d?.showcase?.tagline||d?.profile?.description;return <article key={id}>
      {pick('red',id)}
      <div className="mm-about"><p><strong title={name}>{name}</strong><small><AgentLogo provider={providerOf(s.agent)} size={14}/>{s.agent?.model||'未标注生成模型'}</small></p><p title={`锁定阵容：${lineupText(s)}`}>{plan||`锁定阵容 ${lineupText(s)}`}</p></div>
      <span className="mm-kind">{tacticName(d)||MODE_LABELS[s.mode]}{(filter==='all'||strategySeason(s)!==filter)&&<small>{SEASON_LABELS[strategySeason(s)]}</small>}</span>
      <span className="mm-elo">{d?.standing&&<><b className="num">{Math.round(d.standing.rating)}</b><small>Elo</small></>}</span>
      <label className="mm-compare"><input type="checkbox" aria-label={`比较 ${name}`} checked={compare.includes(id)} disabled={!compare.includes(id)&&compare.length>=3} onChange={()=>toggle(id)}/>比较</label>
      {pick('blue',id)}
    </article>;})}{!entries.length&&<p className="empty">没有匹配的策略，换个名称或赛季试试。</p>}</div>
    {compare.length>0&&<div className="strategy-comparison"><table className="table" aria-label="策略比较"><thead><tr><th scope="col">比较 {compare.length} 份，最多 3 份</th>{compare.map(id=><th scope="col" key={id}><span>{strategyDisplayName(catalog[id])}</span><button className="icon-button" aria-label={`移除比较 ${strategyDisplayName(catalog[id])}`} onClick={()=>toggle(id)}><X size={14}/></button></th>)}</tr></thead>
      <tbody>{(['赛季与控制方式','锁定阵容','版本','打法与标签','风格','战绩'] as const).map(label=><tr key={label}><th scope="row">{label}</th>{compare.map(id=><td key={id}>{comparison(label,catalog[id],summaries[id])}</td>)}</tr>)}</tbody></table></div>}
    <footer className="sheet-foot mm-foot">{side('red')}<div className="mm-apply"><button className="solid" disabled={!compatible} onClick={()=>onApply(picks.red,picks.blue,strategySeason(catalog[picks.red]),registeredLineup(catalog[picks.red]))}>应用对战组合</button><small role="status" className={compatible?'':'bad'}>{compatible?`${SEASON_LABELS[strategySeason(catalog[picks.red])]}，可以开赛`:chosen?'两份策略不是同一赛季，不能同场':'红蓝双方各选一份策略'}</small></div>{side('blue')}</footer>
  </div></div>;
}

function comparison(label:string,s?:CatalogEntry,d?:StrategySummary){
  if(!s)return '不可用';
  if(label==='赛季与控制方式')return `${SEASON_LABELS[strategySeason(s)]}，${MODE_LABELS[s.mode]}`;
  if(label==='锁定阵容')return <span className="mm-lineup">{Object.entries(registeredLineup(s)).map(([slot,model])=><span key={slot}><b className="num">{slot}</b>{model}</span>)}</span>;
  if(label==='版本')return s.version.slice(0,12);
  if(label==='打法与标签')return [tacticName(d),...(d?.profile?.tags||[]).map(t=>TAGS[t]||t)].filter(Boolean).join('、')||'没有填写';
  if(label==='风格')return d?.showcase?<span className="mm-style">{STYLE_AXES.map(([k,name])=><span key={k}>{name}<b className="num">{d.showcase!.style[k]}</b></span>)}</span>:'没有填写';
  return d?.standing?`Elo ${Math.round(d.standing.rating)}，${d.standing.wins} 胜 ${d.standing.losses} 负 ${d.standing.draws} 平`:'还没有计分比赛';
}
