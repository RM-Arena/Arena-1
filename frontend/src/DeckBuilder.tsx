import {strategyDisplayName} from './strategyIdentity';
import {useEffect,useMemo,useRef,useState,type DragEvent,type ReactNode} from 'react';
import {ArrowDown,ArrowUp,Copy,Ellipsis,LoaderCircle,Minus,Plus,Search,Trash2,X} from 'lucide-react';
import type {DeckPreset,FreeControllers} from './freeBattle';
import {applyDeckTactic,filterRobotGroups,groupRobotCards,strategyLabel} from './deckCatalog';
import {SEASON_LABELS,type CatalogEntry,type RobotHardware,type Role,type Season,type TeamId} from './types';
import {legalIn,legalityIssues} from './TeamLineup';
import {RobotThumb} from './RobotThumb';
import './deckBuilder.css';
export const MODEL_NAMES:Record<number,string>={1:'重型英雄',2:'搬运工程',3:'双轮足步兵',4:'爆发步兵',6:'空中机器人',7:'稳健步兵'};
type Decks=Record<TeamId,string[]>;
type DragCard={source:string;team?:TeamId;index?:number};
const DRAG_TYPE='application/x-rmuc-robot';
const ALL_ROLES:[Role|'all',string][]=[['all','全部'],['hero','英雄'],['engineer','工程'],['heavy','重型'],['infantry','步兵'],['sentry','哨兵'],['aerial','空中']];
const ROLE_ORDER:Role[]=['hero','heavy','engineer','infantry','sentry','aerial'];
const TEAM_NAME={red:'红方',blue:'蓝方'};
const split=(name:string)=>{const [code,...rest]=name.split(' ');return rest.length?{code,title:rest.join(' ')}:{code:'',title:name};};

// Secondary actions of a deck or of the whole dialog: a disclosure that closes on an outside click or Escape.
function Menu({label,className='',children,trigger}:{label:string;className?:string;children:ReactNode;trigger:ReactNode}){
  const menu=useRef<HTMLDetailsElement>(null);
  const shut=()=>{if(menu.current)menu.current.open=false;};
  useEffect(()=>{const outside=(e:PointerEvent)=>{if(!menu.current?.contains(e.target as Node))shut();};document.addEventListener('pointerdown',outside);return()=>document.removeEventListener('pointerdown',outside);},[]);
  return <details ref={menu} className={`deck-menu ${className}`} onKeyDown={e=>{if(e.key==='Escape'&&menu.current?.open){e.stopPropagation();shut();menu.current.querySelector('summary')?.focus();}}}>
    <summary aria-label={label} title={label}>{trigger}</summary><div className="deck-menu-body">{children}</div></details>;
}

export function DeckBuilder({cards,decks,onChange,onClose,strategies,controllers,onControllers,season='2026',models={}}:{cards:Record<string,CatalogEntry>;strategies:Record<string,CatalogEntry>;controllers:FreeControllers;onControllers:(value:FreeControllers)=>void;decks:Decks;onChange:(decks:Decks)=>void;onClose:()=>void;season?:Season;models?:Record<string,RobotHardware>}){
  const [query,setQuery]=useState(''),[role,setRole]=useState<Role|'all'>('all'),[model,setModel]=useState(0),[sources,setSources]=useState<Record<number,string>>({}),[quantity,setQuantity]=useState(1),[dragOver,setDragOver]=useState<TeamId|null>(null);
  const [presets,setPresets]=useState<DeckPreset[]>([]),[presetName,setPresetName]=useState(''),[selectedPreset,setSelectedPreset]=useState(''),[saving,setSaving]=useState(false),[presetError,setPresetError]=useState(''),[saved,setSaved]=useState(false);
  const dialog=useRef<HTMLElement>(null),search=useRef<HTMLInputElement>(null),close=useRef(onClose);close.current=onClose;
  const groups=useMemo(()=>groupRobotCards(cards),[cards]);
  // Only roles with cards in this season; models failing its construction rules are listed apart and cannot be added.
  const ROLES=ALL_ROLES.filter(([id])=>id==='all'||groups.some(g=>g.role===id));
  const excluded=Object.values(models).filter(m=>!legalIn(m,season)&&m.role!=='scout').sort((a,b)=>a.slot-b.slot);
  const order=(r:Role)=>ROLE_ORDER.indexOf(r),filtered=filterRobotGroups(groups,query,role).sort((a,b)=>order(a.role)-order(b.role)),current=filtered.find(group=>group.model===model)||filtered[0];
  const choice=current&&(current.choices.find(c=>c.id===sources[current.model])||current.choices[0]);
  const teamStrategies=Object.entries(strategies).filter(([,entry])=>entry.mode==='team');
  const missing=[...decks.red,...decks.blue].some(id=>!cards[id]);
  const invalidController=Object.values(controllers).some(c=>c.mode==='team'&&strategies[c.strategy]?.mode!=='team');
  useEffect(()=>{
    const previous=document.activeElement as HTMLElement|null;search.current?.focus();
    const key=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){event.preventDefault();close.current();}
      if(event.key!=='Tab')return;
      const elements=[...(dialog.current?.querySelectorAll<HTMLElement>('button:not([disabled]),input:not([disabled]),select:not([disabled]),summary')||[])].filter(el=>el.getClientRects().length);
      const first=elements[0],last=elements[elements.length-1];
      if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
      else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
    };
    document.addEventListener('keydown',key);
    return()=>{document.removeEventListener('keydown',key);previous?.focus();};
  },[]);
  useEffect(()=>{let active=true;fetch('/api/deck-presets').then(async r=>{if(!r.ok)throw new Error('无法读取已保存的阵容');return r.json();}).then(v=>{if(active)setPresets(v);}).catch(e=>{if(active)setPresetError(e.message);});return()=>{active=false;};},[]);
  useEffect(()=>setSaved(false),[decks,controllers]);
  async function savePreset(){
    setSaving(true);setSaved(false);setPresetError('');
    try{
      const name=presetName.trim();
      const response=await fetch('/api/deck-presets',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,decks,controllers,replace:presets.some(p=>p.name===name)})});
      const value=await response.json();
      if(!response.ok)throw new Error(typeof value.detail==='string'?value.detail:'保存阵容失败');
      setPresets(old=>[...old.filter(p=>p.name!==name),value]);setSelectedPreset(name);setSaved(true);
    }catch(e){setPresetError((e as Error).message);}finally{setSaving(false);}
  }
  function loadPreset(){const preset=presets.find(p=>p.name===selectedPreset);if(!preset)return;onChange({red:[...preset.decks.red],blue:[...preset.decks.blue]});onControllers(structuredClone(preset.controllers));setPresetName(preset.name);setSaved(false);setPresetError([...preset.decks.red,...preset.decks.blue].some(id=>!cards[id])?'这份阵容里有不可用的策略，请更换后再开赛。':'');}
  function insert(target:TeamId,card:DragCard,at=decks[target].length,count=1){
    if(!cards[card.source])return;
    const next=[...decks[target]],moving=card.team===target&&typeof card.index==='number'&&next[card.index]===card.source;
    if(moving){next.splice(card.index!,1);if(card.index!<at)at--;}
    // RMUC 2027: one aerial robot system (hangar) per team.
    const hangar=(id:string)=>cards[id]?.role==='aerial';
    if(season==='2027'&&!moving&&hangar(card.source)&&(count>1||next.some(hangar))){setPresetError(`RMUC 2027 每方最多一套空中机器人系统，${TEAM_NAME[target]}已经有了。`);return;}
    setPresetError('');
    next.splice(at,0,...Array.from({length:count},()=>card.source));onChange({...decks,[target]:next});
  }
  function replace(team:TeamId,index:number,source:string){if(cards[source]?.robot===cards[decks[team][index]]?.robot)onChange({...decks,[team]:decks[team].map((id,i)=>i===index?source:id)});}
  function reorder(team:TeamId,index:number,delta:number){const next=[...decks[team]],to=index+delta;if(to<0||to>=next.length)return;[next[index],next[to]]=[next[to],next[index]];onChange({...decks,[team]:next});}
  function drag(event:DragEvent,card:DragCard){event.dataTransfer.setData(DRAG_TYPE,JSON.stringify(card));event.dataTransfer.effectAllowed=card.team?'copyMove':'copy';}
  function allow(event:DragEvent,team:TeamId){if(Array.from(event.dataTransfer.types).includes(DRAG_TYPE)){event.preventDefault();setDragOver(team);}}
  function drop(event:DragEvent,team:TeamId,at?:number){event.preventDefault();event.stopPropagation();setDragOver(null);try{insert(team,JSON.parse(event.dataTransfer.getData(DRAG_TYPE)),at);}catch{/* Ignore unrelated drags. */}}
  const chosen=split(current?.name??''),customs=current?.choices.filter(c=>!c.card.preset)??[];
  const status=presetError?<span className="text-red" role="alert">{presetError}</span>:<span aria-live="polite">{saved?'阵容已保存，下次可以直接载入。':missing?'有不可用的策略，请移除或载入其他阵容。':invalidController?'选了全队策略的一方，还没有指定是哪一份。':!decks.red.length||!decks.blue.length?'红蓝双方各加入至少一台机器人，就可以开赛。':`${decks.red.length} 对 ${decks.blue.length}，可以开赛`}</span>;
  const side=(team:TeamId)=>{
    const deck=decks[team],other=team==='red'?'blue':'red',control=controllers[team],independent=control.mode==='independent',name=TEAM_NAME[team];
    return <section className={`deck-side ${team} ${dragOver===team?'drag-over':''}`} aria-label={`${name}阵容`} data-deck-team={team} onDragOver={e=>allow(e,team)} onDragLeave={e=>{if(!e.currentTarget.contains(e.relatedTarget as Node))setDragOver(null);}} onDrop={e=>drop(e,team)}>
      <header><b className="num">{deck.length}</b><h3>{name}</h3>
        <Menu label={`${name}阵容工具`} trigger={<Ellipsis size={18}/>}>
          <label className="field">统一切换预置策略<select aria-label={`${name}统一切换预置策略`} value="" disabled={!independent||!deck.length} onChange={e=>onChange({...decks,[team]:applyDeckTactic(deck,cards,e.target.value)})}><option value="">选择一种打法</option><option value="balanced">全部用均衡策略</option><option value="assault">全部用进攻或科技策略</option><option value="guard">全部用防守或救援策略</option></select></label>
          <button className="ghost" disabled={!decks[other].length} title="连同控制方式一起复制" aria-label={`复制${TEAM_NAME[other]}阵容`} onClick={()=>{onChange({...decks,[team]:[...decks[other]]});onControllers({...controllers,[team]:{...controllers[other]}});}}><Copy size={15}/>换成{TEAM_NAME[other]}的阵容</button>
          <button className="ghost" disabled={!deck.length} aria-label={`清空${name}阵容`} onClick={()=>onChange({...decks,[team]:[]})}><Trash2 size={15}/>清空{name}</button>
        </Menu></header>
      <div className="deck-control"><select aria-label={`${name}控制方式`} value={control.mode} onChange={e=>onControllers({...controllers,[team]:{...control,mode:e.target.value as 'team'|'independent'}})}><option value="independent">每台各用自己的策略</option><option value="team">一份全队策略统一指挥</option></select>
        {!independent&&<select aria-label={`${name}全队策略`} className={strategies[control.strategy]?.mode==='team'?'':'missing'} value={control.strategy} onChange={e=>onControllers({...controllers,[team]:{...control,strategy:e.target.value}})}><option value="">选择全队策略</option>{teamStrategies.map(([id,c])=><option key={id} value={id}>{strategyDisplayName(c)}，版本 {c.version.slice(0,8)}</option>)}</select>}</div>
      {deck.length?<ol>{deck.map((source,index)=>{const card=cards[source],options=groups.find(g=>g.model===card?.robot)?.choices||[],label=`${name}第 ${index+1} 台`,named=split(card?.model_name||MODEL_NAMES[card?.robot||0]||'机器人');
        return <li key={`${team}-${index}`} className={card?'':'unavailable'} data-deployed-index={index} onDragOver={e=>allow(e,team)} onDrop={e=>drop(e,team,index)}>
          <span className="deck-handle" draggable onDragStart={e=>drag(e,{source,team,index})} title="拖动调整顺序，拖到另一方会再加一台"><b className="num">{index+1}</b><RobotThumb asset={models[String(card?.robot)]?.asset} team={team}/></span>
          <div className="deck-unit"><strong title={card?.model_name}>{card?<>{named.code&&<b className="num">{named.code}</b>}{named.title}</>:'策略已不可用'}</strong>
            {independent?<select aria-label={`${label}策略`} value={source} disabled={!card} onChange={e=>replace(team,index,e.target.value)}>{!card&&<option value={source}>{source}</option>}{options.map(c=><option key={c.id} value={c.id}>{strategyLabel(c.card)}{c.card.preset?'':'（自定义）'}</option>)}</select>:<small>听全队策略指挥</small>}</div>
          <div className="deck-row-tools"><button className="icon-button" aria-label={`上移${label}`} title="上移" disabled={index===0} onClick={()=>reorder(team,index,-1)}><ArrowUp size={15}/></button><button className="icon-button" aria-label={`下移${label}`} title="下移" disabled={index===deck.length-1} onClick={()=>reorder(team,index,1)}><ArrowDown size={15}/></button><button className="icon-button" aria-label={`复制${label}`} title="再加一台" disabled={!card} onClick={()=>insert(team,{source},index+1)}><Copy size={14}/></button></div>
          <button className="icon-button deck-remove" aria-label={`移除${label}`} title="移除" onClick={()=>onChange({...decks,[team]:deck.filter((_,i)=>i!==index)})}><X size={16}/></button></li>;})}</ol>
        :<p className="deck-empty">{name}还没有机器人。<br/>在中间选好型号和策略，点「加入{name}」。</p>}
    </section>;
  };
  return <div className="modal deck-backdrop"><section ref={dialog} className="sheet deck-builder" role="dialog" aria-modal="true" aria-labelledby="free-builder-title">
    <header className="sheet-head"><div><h2 id="free-builder-title">阵容工坊</h2><p>选一台机器人，配一份策略，加入红方或蓝方。当前按 {SEASON_LABELS[season]} 规则{season==='2027'?'，每方最多一套空中机器人系统':''}。</p></div><button className="icon-button" aria-label="关闭卡组编辑器" onClick={onClose}><X size={20}/></button></header>
    <div className="deck-floor">
      {side('red')}
      <section className="deck-pick" aria-label="选择机器人和策略">
        <div className="deck-filter"><div className="deck-roles" role="group" aria-label="机器人类型">{ROLES.map(([id,label])=><button key={id} className="ghost" aria-pressed={role===id} onClick={()=>setRole(id)}>{label}</button>)}</div>
          <label className="deck-search"><Search size={16}/><input ref={search} aria-label="搜索机器人或策略" placeholder="搜索型号或策略" value={query} onChange={e=>setQuery(e.target.value)}/>{query&&<button aria-label="清空搜索" className="icon-button" onClick={()=>{setQuery('');search.current?.focus();}}><X size={14}/></button>}</label></div>
        <div className="deck-models">
          {filtered.map(group=>{const named=split(group.name),custom=group.choices.filter(c=>!c.card.preset).length,pick=group.choices.find(c=>c.id===sources[group.model])||group.choices[0];return <button key={group.model} className="bars deck-model" aria-pressed={current?.model===group.model} title={`${group.name}，${group.choices.length-custom} 份预置策略${custom?`，${custom} 份自定义`:''}`} draggable onDragStart={e=>drag(e,{source:pick.id})} onClick={()=>setModel(group.model)}><RobotThumb asset={models[String(group.model)]?.asset}/><b className="num">{named.code||group.model}</b><span>{named.title}</span></button>;})}
          {!groups.length?<p className="deck-none" role="status"><LoaderCircle size={18} className="deck-spin"/>正在读取机器人和策略…</p>:!filtered.length&&<p className="deck-none">没有匹配的机器人。<button className="line" onClick={()=>{setQuery('');setRole('all');}}>重置筛选</button></p>}
          {excluded.length>0&&<details className="deck-barred"><summary>{excluded.length} 种型号不符合 {SEASON_LABELS[season]} 制作规范，不能上场</summary><ul>{excluded.map(m=><li key={m.slot}><b>{m.name}</b>{legalityIssues(m,season)||'该赛季没有这个兵种'}</li>)}</ul></details>}
        </div>
        {current&&choice?<div className="deck-chosen">
          <h3>{chosen.code&&<b className="num">{chosen.code}</b>}{chosen.title}{customs.length>0&&<select aria-label={`${current.model} 型自定义策略`} className={choice.card.preset?'':'on'} value={choice.card.preset?'':choice.id} onChange={e=>{if(e.target.value)setSources({...sources,[current.model]:e.target.value});}}><option value="">自定义策略</option>{customs.map(c=><option key={c.id} value={c.id}>{strategyLabel(c.card)}，版本 {c.card.version.slice(0,8)}</option>)}</select>}</h3>
          <div className="deck-tactics" role="group" aria-label={`${current.model} 型预置策略`}>{current.choices.filter(c=>c.card.preset).map(c=><button key={c.id} className="bars" aria-pressed={choice.id===c.id} onClick={()=>setSources({...sources,[current.model]:c.id})}><strong>{c.card.preset!.name}</strong><small>{c.card.preset!.description}</small></button>)}</div>
          <div className="deck-add"><button className="red" onClick={()=>insert('red',{source:choice.id},undefined,quantity)}>加入红方</button>
            <div className="deck-quantity" role="group" aria-label="一次加入几台"><button className="icon-button" disabled={quantity<=1} aria-label="减少添加数量" onClick={()=>setQuantity(quantity-1)}><Minus size={16}/></button><input className="num" type="number" aria-label="添加数量" min={1} max={99} value={quantity} onChange={e=>setQuantity(Math.max(1,Math.min(99,Math.floor(Number(e.target.value))||1)))}/><button className="icon-button" disabled={quantity>=99} aria-label="增加添加数量" onClick={()=>setQuantity(quantity+1)}><Plus size={16}/></button></div>
            <button className="blue" onClick={()=>insert('blue',{source:choice.id},undefined,quantity)}>加入蓝方</button></div>
        </div>:null}
      </section>
      {side('blue')}
    </div>
    <footer className="sheet-foot">{status}
      <Menu label="保存与载入阵容" className="deck-saves" trigger="保存与载入">
        <label className="field">已保存的阵容<select aria-label="已保存卡组" value={selectedPreset} disabled={!presets.length} onChange={e=>setSelectedPreset(e.target.value)}><option value="">{presets.length?`共 ${presets.length} 份，选一份`:'还没有保存过'}</option>{presets.map(p=><option key={p.name} value={p.name}>{p.name}</option>)}</select></label>
        <button disabled={!selectedPreset||saving} onClick={loadPreset}>载入</button>
        <label className="field">把当前阵容存为<input aria-label="卡组名称" value={presetName} maxLength={64} placeholder="例如：轮足突击队" onChange={e=>{setPresetName(e.target.value);setSaved(false);}}/></label>
        <button disabled={saving||!presetName.trim()||!decks.red.length||!decks.blue.length||missing||invalidController} title={decks.red.length&&decks.blue.length?undefined:'双方都有机器人后才能保存'} onClick={savePreset}>{saving?'保存中…':presets.some(p=>p.name===presetName.trim())?'覆盖':'保存'}</button>
      </Menu>
      <button className="solid" onClick={onClose}>完成配置</button></footer>
  </section></div>;
}
