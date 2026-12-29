import {getLanguage} from './i18n/locale';
import {useRef,useState} from 'react';
import {ArrowRight,Check,Copy,Layers3,Upload} from 'lucide-react';
import {ROLE_NAMES,SEASON_LABELS,SEASON_SLOTS,type RobotHardware,type Season,type TeamLineup} from './types';
import {SEASON_ROLES,legalIn} from './TeamLineup';
import {ReferenceChoice,type References} from './ReferenceChoice';
import './training.css';
export type TrainingMode='team'|'robot'|'distributed'|'adaptive';
export const TRAINING_MODES=[
 {id:'team',name:'全队统筹',output:'一份策略，指挥全队',use:' RM 对战',description:(n:number)=>`一个 Agent 写一份策略，同时控制本队 ${n} 台机器人，共享战术状态。任务按下面的阵容生成。`},
 {id:'robot',name:'单机专精',output:'一份策略，守一个位置',use:' RM 对战',description:()=>'一个 Agent 只负责一个固定位置。和其他作者的单机策略组队上场，用队内消息配合。'},
 {id:'distributed',name:'多机协同',output:'每台一份，各自运行',use:' RM 对战',description:(n:number)=>`一个 Agent 给 ${n} 台机器人各写一份策略。每台独立运行，状态互不可见，只能靠队内消息协作。`},
 {id:'adaptive',name:'自由适配',output:'一份策略，适配一个型号',use:'自由对战',description:()=>'为任意型号写一份单机策略。上场后读取实际队友，要能应付重复型号和人数不对等。'},
] as const;
const NAME=/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/;

// Two steps side by side: how the strategy is developed, then the task that starts the clock.
export function Training({models,lineup,onLineup,onSubmit,onBattle,season='2027',onSeason}:{models:Record<string,RobotHardware>;lineup:TeamLineup;onLineup:()=>void;onSubmit:(mode:TrainingMode)=>void;onBattle:(mode:TrainingMode)=>void;onBack?:()=>void;season?:Season;onSeason?:(season:Season)=>void}){
 const slots=SEASON_SLOTS[season];
 const [mode,setMode]=useState<TrainingMode>('team'),[robot,setRobot]=useState(3),[name,setName]=useState(''),[minutes,setMinutes]=useState(90),[busy,setBusy]=useState(false),[error,setError]=useState(''),[created,setCreated]=useState<{task_file:string;deadline_utc:string;references:References}|null>(null),[references,setReferences]=useState<References>('hidden'),[copied,setCopied]=useState(false),nameField=useRef<HTMLInputElement>(null);
 const spec=TRAINING_MODES.find(m=>m.id===mode)!,badName=!!name&&!NAME.test(name),badTime=!Number.isInteger(minutes)||minutes<1||minutes>1440;
 // Robot mode picks a competition slot of the season; adaptive mode a model legal in it.
 const choices=mode==='adaptive'?Object.values(models).filter(m=>legalIn(m,season)):slots.map(slot=>({slot,name:ROLE_NAMES[SEASON_ROLES[season][slot]]}));
 function reset(){setCreated(null);setCopied(false);setError('');}
 function choose(value:TrainingMode){setMode(value);reset();if(value==='robot'&&!slots.includes(robot))setRobot(3);if(value==='adaptive'&&!legalIn(models[String(robot)],season))setRobot(3);}
 async function create(){setBusy(true);setError('');try{const response=await fetch('/api/training-workspaces',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,mode,minutes,season,references,...(['robot','adaptive'].includes(mode)?{robot}:{}),...(mode==='team'?{team_lineup:lineup}:{})})});const data=await response.json();if(!response.ok)throw new Error(typeof data.detail==='string'?data.detail:'创建任务失败');setCreated(data);}catch(e){setError((e as Error).message);}finally{setBusy(false);}}
 async function copy(){try{await navigator.clipboard.writeText(created!.task_file);setCopied(true);setError('');}catch{setError('复制失败，请手动复制路径。');}}
 return <main className="page training-page">
  <div className="page-head"><div><h1>训练</h1><p>让 Agent 写一份策略。选好开发方式，创建任务，把任务文件交给它。</p></div>
   {onSeason&&<div className="page-actions"><div className="seg" role="group" aria-label="规则赛季">{(['2027','2026'] as Season[]).map(s=><button key={s} className={`bars ${season===s?'active':''}`} aria-pressed={season===s} disabled={busy} onClick={()=>{onSeason(s);reset();setRobot(3);}}>{SEASON_LABELS[s]}</button>)}</div></div>}</div>
  <div className="training-body">
   <div className="training-modes" role="group" aria-label="训练方式">{TRAINING_MODES.map(m=>{const open=m.id===mode;return <section key={m.id} className={open?'open':''}>
    <button className={`bars ${open?'active':''}`} aria-pressed={open} disabled={busy} onClick={()=>choose(m.id)}>{m.name}</button><small>{m.output}</small>
    {open&&<div className="training-about"><p>{m.description(slots.length)}保存后用于{m.use}。</p>
     {mode==='team'&&<><ul className="training-roster">{slots.map(slot=>{const model=models[String(lineup[String(slot)])];return <li key={slot}><b className="num">{slot}</b><span>{model?.name||`${slot} 号`}<small>{ROLE_NAMES[model?.role||SEASON_ROLES[season][slot]]}</small></span></li>;})}</ul>
      <button className="line" onClick={onLineup}><Layers3 size={16}/>调整阵容</button></>}</div>}
   </section>;})}</div>
   <div className="training-side">
    <section className="slab training-task"><p className="sr" role="status">{created?'任务已创建，计时开始':''}</p>{created?<>
      <h2><Check size={20}/>任务已创建</h2><p>计时已经开始，参考策略{created.references==='visible'?'可见':'不可见'}。把这个路径交给 Agent，它会用目录里的 arena.py 练习和提交，截止前最后一次有效提交进入策略库。</p>
      <p>提交时 Agent 要写上自己的模型名，赛前展示用这个名字介绍它的队伍。</p>
      <code>{created.task_file}</code>
      <dl><dt>截止时间</dt><dd className="num">{new Date(created.deadline_utc).toLocaleString(getLanguage(),{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hour12:false})}</dd></dl>
      <button className="solid" autoFocus onClick={copy}>{copied?<Check size={17}/>:<Copy size={17}/>}{copied?'已复制':'复制任务路径'}</button>
      <button className="ghost" onClick={()=>{reset();setName('');requestAnimationFrame(()=>nameField.current?.focus());}}>再建一个任务</button></>
     :<form onSubmit={e=>{e.preventDefault();void create();}}>
      <h2>{spec.name}任务</h2>
      <label className="field">任务名称<input ref={nameField} aria-label="训练任务名称" aria-invalid={badName} aria-describedby="training-name-hint" value={name} placeholder="my-strategy-v1" maxLength={48} autoComplete="off" spellCheck={false} onChange={e=>setName(e.target.value)}/><span id="training-name-hint" className={badName?'bad':''}>字母、数字、- 和 _，以字母或数字开头</span></label>
      {['robot','adaptive'].includes(mode)&&<label className="field">{mode==='robot'?'位置':'型号'}<select aria-label="训练机器人型号" value={robot} onChange={e=>setRobot(Number(e.target.value))}>{choices.map(m=><option key={m.slot} value={m.slot}>{mode==='robot'?`${m.slot} 号，`:''}{m.name}</option>)}</select></label>}
      <label className="field">开发时间，分钟<input aria-label="训练开发时间" type="number" min={1} max={1440} aria-invalid={badTime} value={Number.isFinite(minutes)?minutes:''} onChange={e=>setMinutes(e.target.valueAsNumber)}/><span className={badTime?'bad':''}>{badTime?'填 1 到 1440 之间的整数':'阅读规则、编码、练习和提交都算在内'}</span></label>
      <ReferenceChoice value={references} onChange={setReferences} season={season} mode={mode} robot={['robot','adaptive'].includes(mode)?robot:undefined} disabled={busy}/>
      <button type="submit" className="solid" disabled={busy||!NAME.test(name)||badTime||!Object.keys(models).length}>{busy?'正在创建…':'创建任务，开始计时'}</button></form>}
     {error&&<p className="note bad" role="alert">{error}</p>}</section>
    <div className="training-next"><p>已经写好代码？</p><button className="ghost" onClick={()=>onSubmit(mode)}><Upload size={16}/>保存策略版本</button><button className="ghost" onClick={()=>onBattle(mode)}>去{spec.use}<ArrowRight size={16}/></button></div>
   </div>
  </div>
 </main>;
}
