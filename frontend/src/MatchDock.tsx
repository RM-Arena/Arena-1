import type {ReactNode} from 'react';
import {ChevronDown,Layers,Radio} from 'lucide-react';
import {AgentBadge} from './agentLogos';
import {detectProvider,providerOf} from './agents';
import {strategyDisplayName} from './strategyIdentity';
import {MODE_LABELS,ROLE_NAMES,type CatalogEntry,type Frame,type Robot,type TeamId} from './types';

const SIDE:Record<TeamId,string>={red:'红方',blue:'蓝方'};
export type SideRecord={games:number;wins:number;losses:number;draws:number;rating:number}|undefined;

// The robots a side brings, as numbered plates cut from the studio renders.
function Squad({team,robots,image,onSelect}:{team:TeamId;robots:Robot[];image:(r:Robot)=>string|undefined;onSelect:(id:string)=>void}){
  return <div className="side-squad">{robots.slice(0,8).map(r=><button key={r.id} onClick={()=>onSelect(r.id)} title={`${r.slot} 号 ${r.design_name||ROLE_NAMES[r.role]}，点击镜头跟随`} aria-label={`${SIDE[team]}${r.slot}号${ROLE_NAMES[r.role]}`}>
    {image(r)&&<img src={image(r)} alt=""/>}<b className="num">{r.slot}</b></button>)}{robots.length>8&&<span className="num">+{robots.length-8}</span>}</div>;
}

export function StrategySide({team,commander,strategist,agentLabel,onCommander,entry,value,choices,record,frame,image,disabled,onChange,onBrowse,onSelect}:{team:TeamId;commander?:string;strategist?:string;agentLabel?:string;onCommander?:()=>void;entry?:CatalogEntry;value:string;choices:[string,CatalogEntry][];record:SideRecord;frame:Frame|null|undefined;image:(r:Robot)=>string|undefined;disabled:boolean;onChange:(key:string)=>void;onBrowse:()=>void;onSelect:(id:string)=>void}){
  const models=strategist?`${strategist} → ${commander}`:commander;
  return <section className={`side ${team}`} aria-label={`${SIDE[team]}策略`}>
    <div className="side-head"><AgentBadge provider={commander?detectProvider(commander)??'unknown':providerOf(entry?.agent)} size={46} ring={`var(--${team})`}/>
      <div className="side-pick"><small>{SIDE[team]}{agentLabel?' · LLM 作战':strategist?' · 双层指挥':commander?' · LLM 指挥官':entry&&<> · {MODE_LABELS[entry.mode]}</>}</small><strong><span>{commander?agentLabel||'Astra Commander':strategyDisplayName(entry)||(choices.length?'选择策略':'读取策略…')}</span><ChevronDown size={18}/></strong>
        <select id={`${team}-select`} aria-label={`${SIDE[team]}策略`} value={commander?'@commander':value} disabled={disabled} onChange={e=>e.target.value==='@commander'?onCommander?.():onChange(e.target.value)}>{onCommander&&<option value="@commander">{agentLabel||'Astra Commander'} · LLM 指挥官</option>}{choices.map(([id,c])=><option key={id} value={id}>{strategyDisplayName(c)} · {MODE_LABELS[c.mode]}</option>)}</select></div></div>
    <Squad team={team} robots={(frame?.robots??[]).filter(r=>r.team===team)} image={image} onSelect={onSelect}/>
    <div className="side-foot"><button className="ghost" disabled={disabled} onClick={onBrowse}>浏览策略</button>
      {onCommander&&<button type="button" aria-label={SIDE[team]+' LLM 指挥官设置'} className="cmd-setup-button" aria-pressed={!!commander} disabled={disabled} onClick={onCommander}><Radio size={15}/>{commander?'指挥配置':'LLM 指挥官'}</button>}
      <span className="cmd-side-detail" title={models}>{models|| (record?.games?<>Elo <b className="num">{Math.round(record.rating)}</b>{record.wins} 胜 {record.losses} 负{record.draws?` ${record.draws} 平`:''}</>:'首次登场')}</span></div>
  </section>;
}

export function DeckSide({team,control,chips,count,robots,image,disabled,onEdit,onSelect}:{team:TeamId;control:string;chips:{id:string;label:string;count:number}[];count:number;robots:Robot[];image:(r:Robot)=>string|undefined;disabled:boolean;onEdit:()=>void;onSelect:(id:string)=>void}){
  return <section className={`side ${team}`} aria-label={`${SIDE[team]}阵容`}>
    <div className="side-head"><span className="side-count num">{count}</span><div className="side-pick"><small>{SIDE[team]} · {control}</small><strong><span>{count?`${count} 台机器人`:'还没有机器人'}</span></strong></div></div>
    {count?<div className="side-chips">{chips.slice(0,6).map(c=><span key={c.id}>{c.label}{c.count>1&&<b className="num">×{c.count}</b>}</span>)}{chips.length>6&&<span>另有 {chips.length-6} 种</span>}</div>:<p className="side-empty">点「编辑阵容」挑型号、配策略。</p>}
    <div className="side-foot"><button className="ghost" disabled={disabled} onClick={onEdit}><Layers size={15}/>编辑阵容</button></div>
  </section>;
}

export function MatchDock({red,blue,children}:{red:ReactNode;blue:ReactNode;children:ReactNode}){
  return <div className="match-dock">{red}<div className="dock-go">{children}</div>{blue}</div>;
}
