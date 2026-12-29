import {useEffect,useRef,useState,type CSSProperties} from 'react';
import {ArrowRight,Check,Copy,Download,X} from 'lucide-react';
import {ROLE_NAMES,SEASON_LABELS,SEASON_SLOTS,type Role,type RobotHardware,type Season,type TeamLineup} from './types';
import {getLanguage} from './i18n/locale';
import {RobotPreview} from './RobotPreview';
import {RobotThumb} from './RobotThumb';
import {ReferenceChoice,type References} from './ReferenceChoice';
import {useRobotEnvelope,millimetres} from './useRobotEnvelope';
import './teamLineup.css';

export const DEFAULT_LINEUP:TeamLineup={1:1,2:2,3:3,4:4,6:6,7:7};
// RMUC 2027: 1 heavy, 3/4 infantry, 6 aerial robot system (hangar), 7 automatic sentry.
export const DEFAULT_LINEUPS:Record<Season,TeamLineup>={'2026':DEFAULT_LINEUP,'2027':{1:2711,3:2731,4:2732,6:2761,7:2771}};
export const SEASON_ROLES:Record<Season,Record<number,Role>>={'2026':{1:'hero',2:'engineer',3:'infantry',4:'infantry',6:'aerial',7:'infantry'},'2027':{1:'heavy',3:'infantry',4:'infantry',6:'aerial',7:'sentry'}};
/** Whether a model passes a season's construction rules (config robot_designs[*].seasons). */
export const legalIn=(model:RobotHardware|undefined,season:Season)=>!!model&&(model.seasons?.[season]?.legal??season==='2026');
export const legalityIssues=(model:RobotHardware,season:Season)=>(model.seasons?.[season]?.issues||[]).map(i=>i[getLanguage()]).join('；');
export const validLineup=(lineup:TeamLineup,models:Record<string,RobotHardware>,season:Season)=>SEASON_SLOTS[season].every(slot=>{const m=models[String(lineup[String(slot)])];return m?.role===SEASON_ROLES[season][slot]&&legalIn(m,season);})&&Object.keys(lineup).length===SEASON_SLOTS[season].length;
const drives:Record<string,string>={mecanum:'麦克纳姆轮',swerve:'舵轮',omni:'全向轮',wheel_legged:'双轮足',quadrotor:'旋翼',hangar:'固定机库'};
const code=(model?:RobotHardware)=>model?.name.split(' ')[0]||'—';
const title=(model:RobotHardware)=>model.name.replace(/^\S+\s+/, '');
export const sameLineup=(a:TeamLineup,b:TeamLineup)=>{const keys=new Set([...Object.keys(a),...Object.keys(b)]);return [...keys].every(slot=>a[slot]===b[slot]);};
export function modelAbilities(model:RobotHardware){return [model.transform_allowed?'折叠穿隧道':null,model.arm_count===2?'双机械臂':null,model.chassis_type==='wheel_legged'?(model.step_climb_m?'可跳跃 / 登阶':'可跳跃 / 飞坡'):null,model.leg_type==='serial'?'翻倒自救':null,model.role==='hero'?(model.deploy_allowed?'部署机构':'不可部署'):null,model.role==='heavy'?'模块化42mm':null,model.role==='sentry'?'全自动':null,model.role==='aerial'?(model.drone_count?`${model.drone_count}架空中机器人`:`${model.rotor_count}旋翼`):null].filter(Boolean).join(' · ')||model.focus;}

function features(model:RobotHardware){
  const result:{name:string;detail:string}[]=[];
  const mm=(v:number)=>Math.round(v*1000);
  if(model.wheelbase_m&&model.track_m&&model.suspension_sag_m&&model.role!=='aerial'){
    result.push({name:`轴距 ${mm(model.wheelbase_m)} mm，轮距 ${mm(model.track_m)} mm`,
      detail:`轮径 ${mm(model.wheel_radius_m*2)} mm，静态下沉量 ${mm(model.suspension_sag_m)} mm。`});
  }
  if(model.transform_allowed)result.push({name:'低姿态穿越',detail:`炮塔与导轨折叠后高 ${Math.round((model.folded_height_m??.235)*1000)}mm，可通过两侧低矮隧道；洞内展开受屋顶限制。`});
  if(model.arm_count)result.push({name:model.arm_count===2?'双臂独立协作':'升降伸缩机械臂',detail:model.arm_count===2?'两只手可分别控制，支持一手扶正队友、另一手夹取能量单元。':'支持夹取、抬升、装配与扶正。取物需要真实的闭爪和入仓过程。'});
  if(model.chassis_type==='wheel_legged')result.push({name:'主动平衡与跳跃',detail:`腿长 ${mm(model.leg_min_m??.12)}–${mm(model.leg_max_m??.34)} mm。${model.step_climb_m?`可主动攀爬 ${mm(model.step_climb_m)} mm 台阶。`:"支持跳跃越障。"}`});
  if(model.leg_type==='serial')result.push({name:'串联腿，髋关节整周旋转',detail:'髋关节没有限位。翻倒、侧躺或车身倒扣后，腿先转到地面，再把车身绕轮轴翻回来，约 1–2 秒，无需工程救援。'});
  if(model.chassis_type==='swerve')result.push({name:'四轮独立转向',detail:`舵轮以 ${Math.round((model.steer_rate_rad_s??0)*180/Math.PI)}°/s 转向，适合高抓地机动；换向需要转动轮组。`});
  if(model.chassis_type==='omni'||model.chassis_type==='mecanum')result.push({name:'全向移动',detail: `${drives[model.chassis_type]}支持前后与横向移动。不同构型的抓地、效率与重量分别配置。`});
  if(model.role==='hero')result.push({name:model.deploy_allowed?'固定炮台机构':'机动英雄，无部署机构',detail:model.deploy_allowed?'准备阶段选远程性能后，可在己方半场部署；使用42mm大弹丸。':'使用42mm大弹丸。部署动作不可用，保留双轮足机动能力。'});
  if(model.role==='aerial'&&model.drone)result.push({name:`机库，${model.drone_count} 架全自动空中机器人`,detail:`每架 ${Math.round(model.drone.size_m*1000)}mm / ${Math.round(model.drone.mass_kg*1000)}g，护罩可承受 ${model.drone.impact_integrity} 次有效撞击；只能撞击基地与前哨站中层装甲，机库内不充电。`});
  else if(model.role==='aerial')result.push({name:`${model.rotor_count}旋翼空中支援`,detail:'完整桨叶护罩与绳长约束；使用17mm弹丸，飞行会消耗电池和支援时间。'});
  if(model.role==='heavy')result.push({name:'模块化 42mm 发射机构',detail:`在工作台停稳 ${model.launcher_install_s??6} 秒安装 ${model.launcher_module_kg?.toFixed(1)??'5'} kg 模块。完成三级装配或达到规定时间后，首次发射确认安装。`});
  if(model.role==='sentry')result.push({name:'全自动哨兵，三种姿态',detail:'进攻、防御、移动姿态各有增益与代价，切换间隔 5 秒；每分钟可在补给区领取 100 发。'});
  return result;
}

interface Briefing {team_lineup:TeamLineup;task:{zh:string;en:string};references:{hidden:{zh:string;en:string};visible?:{zh:string;en:string}};guides:{zh:string;en:string}}
interface Workspace {workspace:string;task_file:string;deadline_utc:string;team_lineup:TeamLineup}

function useWide(){
  const [wide,setWide]=useState(()=>window.matchMedia('(min-width:981px)').matches);
  useEffect(()=>{const media=window.matchMedia('(min-width:981px)'),update=()=>setWide(media.matches);media.addEventListener('change',update);return()=>media.removeEventListener('change',update);},[]);
  return wide;
}

type Fact={label:string;value?:number;digits?:number;unit?:string};
const statsOf=(model:RobotHardware,season:Season)=>model.initial_stats_by_season?.[season]??model.initial_stats;
// The handful of figures that tell the candidates for one position apart; the rest is behind 全部参数.
function facts(model:RobotHardware,season:Season):Fact[]{
  const stats=statsOf(model,season),{drone}=model;
  if(drone)return [{label:'空中机器人',value:model.drone_count,unit:'架'},{label:'单机速度',value:model.speed_reference_mps,digits:1,unit:'m/s'},{label:'护罩耐撞',value:drone.impact_integrity,unit:'次'},{label:'机库电池',value:model.battery_wh,unit:'Wh'},{label:'整机',value:model.mass_kg,digits:1,unit:'kg'}];
  return [model.role==='aerial'?{label:'峰值功率',value:model.flight_power_max_w,unit:'W'}:{label:'生命值',value:stats?.hp},{label:'速度',value:model.speed_reference_mps,digits:1,unit:'m/s'},
    model.arm_count?{label:'机械臂',value:model.arm_count,unit:'只'}:{label:'热量上限',value:stats?.max_heat},{label:'电池',value:model.battery_wh,unit:'Wh'},{label:'整机',value:model.mass_kg,digits:1,unit:'kg'}];
}

function ModelCaption({model,peers,season}:{model:RobotHardware;peers:RobotHardware[];season:Season}){
  const rows=peers.map(m=>facts(m,season));
  return <div className="hangar-caption">
    <div aria-live="polite"><h3><b className="num">{code(model)}</b>{title(model)}</h3><p>{model.focus}</p></div>
    <dl>{facts(model,season).map((f,i)=>{
      // The line places this model between the lowest and the highest of its role; equal figures need no line.
      const all=rows.map(r=>r[i]?.value??0),low=Math.min(...all),high=Math.max(...all),show=(v:number)=>v.toFixed(f.digits??0);
      return <div key={f.label} title={high>low?`同兵种 ${show(low)} 到 ${show(high)}${f.unit?` ${f.unit}`:''}`:undefined}><dt>{f.label}</dt>
        <dd className="num">{f.value===undefined?'—':show(f.value)}{f.unit&&<small>{f.unit}</small>}<i className={high>low?'meter':'meter flat'} style={{'--v':high>low?.06+.94*Math.min(1,Math.max(0,((f.value??0)-low)/(high-low))):0} as CSSProperties}/></dd></div>;})}</dl>
  </div>;
}

function ModelSheet({model,season}:{model:RobotHardware;season:Season}){
  const report=useRobotEnvelope(model),stats=statsOf(model,season),aerial=model.role==='aerial';
  const rows:[string,string][]=[['底盘',drives[model.chassis_type]||model.chassis_type],
    ['武器',model.role==='hero'?'42mm':model.role==='heavy'?'模块化 42mm':model.role==='engineer'?'无，专做作业':model.drone?'撞击':'17mm'],
    ...(aerial||!stats?[]:[['初始生命',`${stats.hp} HP`],['底盘功率',`${stats.power_w} W`],['热量与冷却',`${stats.max_heat}，每秒 ${stats.cooling}`]] as [string,string][]),
    ...(aerial&&!model.drone?[['飞行峰值功率',`${model.flight_power_max_w} W`]] as [string,string][]:[]),
    ...(model.drone?[['单机重量',`${Math.round(model.drone.mass_kg*1000)} g`]] as [string,string][]:[]),
    ['整机质量',`${model.mass_kg.toFixed(2)} kg`],['裸机质量',`${model.bare_mass_kg.toFixed(2)} kg`],
    [report?'实测收纳尺寸':'设计收纳尺寸',`${millimetres(report?.stowed_mesh_m??model.stowed_m)} mm`]];
  return <div className="hangar-sheet">
    <dl>{rows.map(([k,v])=><div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}
      {model.seasons&&(['2027','2026'] as Season[]).map(s=><div key={s}><dt>{SEASON_LABELS[s]} 制作规范</dt><dd className={legalIn(model,s)?'legal':'illegal'} title={legalIn(model,s)?undefined:legalityIssues(model,s)}>{legalIn(model,s)?'符合':'不符合'}</dd></div>)}</dl>
    {features(model).map(f=><div className="hangar-feature" key={f.name}><strong>{f.name}</strong><p>{f.detail}</p></div>)}
    <p className="hangar-note">速度为控制参考值。初始性能可在规则允许的准备阶段改选。</p>
  </div>;
}

export function TeamLineupDialog({models,value,onChange,onClose,season='2026'}:{models:Record<string,RobotHardware>;value:TeamLineup;onChange:(v:TeamLineup)=>void;onClose:()=>void;season?:Season}){
  const roles=SEASON_ROLES[season],slots=SEASON_SLOTS[season];
  const [activeSlot,setActiveSlot]=useState<number>(1),[step,setStep]=useState<'selection'|'briefing'>('selection');
  const [name,setName]=useState(''),[minutes,setMinutes]=useState(90),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [briefing,setBriefing]=useState<Briefing|null>(null),[created,setCreated]=useState<Workspace|null>(null),[language,setLanguage]=useState<'zh'|'en'>(getLanguage),[copied,setCopied]=useState(false),[references,setReferences]=useState<References>('hidden');
  const dialog=useRef<HTMLElement>(null),onCloseRef=useRef(onClose),busyRef=useRef(busy),locked=!!briefing||!!created;
  onCloseRef.current=onClose;busyRef.current=busy;
  const model=models[String(value[String(activeSlot)])];
  // Every model of the slot's role is listed; those failing this season's construction rules cannot be picked.
  const peers=Object.values(models).filter(m=>m.role===roles[activeSlot]).sort((a,b)=>Number(legalIn(b,season))-Number(legalIn(a,season))||a.slot-b.slot);
  const roster=slots.map(slot=>({slot,model:models[String(value[String(slot)])]}));
  const valid=validLineup(value,models,season),wide=useWide();
  useEffect(()=>{
    const previous=document.activeElement as HTMLElement,overflow=document.body.style.overflow;document.body.style.overflow='hidden';dialog.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const key=(e:KeyboardEvent)=>{if(e.key==='Escape'&&!busyRef.current){e.preventDefault();onCloseRef.current();}if(e.key==='Tab'){
      const targets=[...(dialog.current?.querySelectorAll<HTMLElement>('button:not(:disabled),input:not(:disabled),a[href],summary,[tabindex="0"]')??[])].filter(el=>el.getClientRects().length);
      const first=targets[0],last=targets.at(-1);if(!first)return;
      if(!dialog.current?.contains(document.activeElement)){e.preventDefault();first.focus();}
      else if(e.shiftKey&&document.activeElement===first){e.preventDefault();last?.focus();}else if(!e.shiftKey&&document.activeElement===last){e.preventDefault();first.focus();}
    }};
    document.addEventListener('keydown',key);return()=>{document.removeEventListener('keydown',key);document.body.style.overflow=overflow;if(previous?.isConnected)previous.focus();};
  },[]);
  // The current choice may sit below the fold of a long list.
  const listed=Object.keys(models).length>0,showChoice=()=>dialog.current?.querySelector('.hangar-model[aria-pressed=true]')?.scrollIntoView({block:'nearest'});
  useEffect(()=>{showChoice();},[activeSlot,listed]);
  async function confirm(){setBusy(true);setError('');try{
    const response=await fetch('/api/team-briefing',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({team_lineup:value,season})}),data=await response.json();
    if(!response.ok)throw new Error(typeof data.detail==='string'?data.detail:'阵容任务生成失败');setBriefing(data);setStep('briefing');
  }catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  async function create(){if(!briefing)return;setBusy(true);setError('');try{
    const response=await fetch('/api/team-workspaces',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,minutes,team_lineup:briefing.team_lineup,season,references})}),data=await response.json();
    if(!response.ok)throw new Error(typeof data.detail==='string'?data.detail:'创建失败');setCreated(data);
  }catch(e){setError((e as Error).message);}finally{setBusy(false);}}
  function download(lang:'zh'|'en'){
    if(!briefing)return;const url=URL.createObjectURL(new Blob([briefing.guides[lang]],{type:'text/markdown;charset=utf-8'})),a=document.createElement('a');a.href=url;a.download=`team-${lang}-selected.md`;a.click();URL.revokeObjectURL(url);
  }
  const fleetMass=roster.reduce((total,r)=>total+(r.model?.mass_kg??0),0),fleetBattery=roster.reduce((total,r)=>total+(r.model?.battery_wh??0),0);
  const open=peers.filter(m=>legalIn(m,season)),barred=peers.filter(m=>!legalIn(m,season)),roleName=(slot:number)=>ROLE_NAMES[roles[slot] as Role];
  return <div className="modal hangar-backdrop"><section ref={dialog} className="sheet team-lineup-dialog hangar" role="dialog" aria-modal="true" aria-label="出战机库">
    <header className="hangar-head"><h2>出战机库</h2><span className="hangar-season num">{SEASON_LABELS[season]}</span>
      <div className="tabs" role="group" aria-label="步骤"><button className={`bars ${step==='selection'?'active':''}`} aria-pressed={step==='selection'} onClick={()=>setStep('selection')}>配置阵容{briefing&&<Check size={15}/>}</button><button className={`bars ${step==='briefing'?'active':''}`} aria-pressed={step==='briefing'} disabled={!briefing} title={briefing?undefined:'先在下方生成开发任务'} onClick={()=>setStep('briefing')}>开发任务</button></div>
      <button className="icon-button" aria-label="关闭阵容选择" disabled={busy} onClick={onClose}><X size={20}/></button></header>
    {step==='selection'?<>
      <div className="hangar-floor">
        <nav className="hangar-slots" aria-label="出战位置">{roster.map(({slot,model:m})=><button key={slot} className="bars" aria-label={`${slot}号${roleName(slot)}位置`} aria-pressed={activeSlot===slot} title={m?.name} onClick={()=>setActiveSlot(slot)}><b className="num">{slot}</b><span>{roleName(slot)}<small className="num">{code(m)}</small></span></button>)}</nav>
        {model?<RobotPreview model={model} slot={activeSlot} framing={wide?1.2:1} shift={wide?[.05,-.07]:[0,-.17]}><ModelCaption model={model} peers={open} season={season}/></RobotPreview>:<div className="hangar-empty">正在读取机器人型号…</div>}
        <aside className="hangar-choice">
          <div className="hangar-candidates" role="group" aria-label={`${activeSlot} 号${roleName(activeSlot)}可选机体`}>
            <h3>{activeSlot} 号位机体{open.length>0&&<span>{open.length} 款可选{locked?'，阵容已确认':''}</span>}</h3>
            {open.map(m=><button key={m.slot} className="bars hangar-model" disabled={locked||busy} aria-label={`选择${m.name}`} aria-pressed={model?.slot===m.slot} onClick={()=>onChange({...value,[activeSlot]:m.slot})}><RobotThumb asset={m.asset}/><span><b className="num">{code(m)}</b>{title(m)}<small>{drives[m.chassis_type]||m.chassis_type}，{m.mass_kg.toFixed(1)} kg</small></span></button>)}
            {barred.length>0&&<details className="hangar-barred"><summary>{barred.length} 款不符合 {SEASON_LABELS[season]}，不能上场</summary>{barred.map(m=><div key={m.slot} className={model?.slot===m.slot?'current':''}><b className="num">{code(m)}</b><span>{title(m)}<small>{legalityIssues(m,season)||'不符合制作规范'}</small></span></div>)}</details>}
          </div>
          {model&&<details className="hangar-more" onToggle={showChoice}><summary>全部参数<span>{code(model)}</span></summary><ModelSheet model={model} season={season}/></details>}
        </aside>
      </div>
      <footer className="sheet-foot"><span className={valid?'':'text-red'}>{valid?`整队 ${fleetMass.toFixed(1)} kg，电池共 ${fleetBattery} Wh`:`有位置的型号不符合 ${SEASON_LABELS[season]} 制作规范，请重新选择`}</span>
        <button className="ghost" disabled={locked||busy} onClick={()=>onChange({...DEFAULT_LINEUPS[season]})}>恢复默认阵容</button>
        <button className="line" disabled={!valid||busy} onClick={briefing?()=>setStep('briefing'):confirm}>{busy?'正在生成任务…':briefing?'查看开发任务':'生成开发任务'}<ArrowRight size={16}/></button>
        <button className="solid" disabled={busy} onClick={onClose}>完成</button></footer>
    </>:<>
      <div className="hangar-briefing">
        <ol className="hangar-roster">{roster.map(({slot,model:m})=>m&&<li key={slot} title={modelAbilities(m)}><b className="num">{slot}</b><span><strong className="num">{code(m)}</strong>{title(m)}</span></li>)}</ol>
        <section className="hangar-task"><header><h3>交给 Agent 的任务</h3><div className="seg" role="group" aria-label="任务语言"><button aria-pressed={language==='zh'} onClick={()=>setLanguage('zh')}>中文</button><button aria-pressed={language==='en'} onClick={()=>setLanguage('en')}>English</button></div></header>
          <pre tabIndex={0} aria-label="任务内容">{briefing&&`${briefing.task[language]}\n${(briefing.references[references]??briefing.references.hidden)[language]}`}</pre>
          <div className="hangar-guides">完整规则<button className="ghost" onClick={()=>download('zh')}><Download size={15}/>中文</button><button className="ghost" onClick={()=>download('en')}><Download size={15}/>English</button></div></section>
        <section className="hangar-start">{created?<>
          <h3>开发计时已开始</h3><p>阵容已锁定。把任务文件的路径发给 Agent，里面有所选阵容的规则、硬件和练习接口。</p>
          <code>{created.task_file}</code>
          <button className="solid" onClick={async()=>{try{await navigator.clipboard.writeText(created.task_file);setCopied(true);}catch{setError('复制失败，请手动复制任务路径。');}}}>{copied?<Check size={16}/>:<Copy size={16}/>}{copied?'已复制路径':'复制任务路径'}</button>
          <small>截止 {new Date(created.deadline_utc).toLocaleString(getLanguage(),{hour12:false})}</small></>:<>
          <h3>开始开发</h3><p>开始后创建工作区并计时。阅读、编码、练习和提交共用这段时间。</p>
          <label className="field">任务名称<input value={name} onChange={e=>setName(e.target.value)} placeholder="team-tunnel-v1" maxLength={48}/></label>
          <label className="field">开发时长（分钟）<input type="number" min={1} max={1440} value={minutes} onChange={e=>setMinutes(Number(e.target.value))}/></label>
          <ReferenceChoice value={references} onChange={setReferences} season={season} disabled={busy}/>
          <button className="solid" disabled={busy||!name||!Number.isInteger(minutes)||minutes<1||minutes>1440} onClick={create}>{busy?'正在创建工作区…':`锁定阵容，开始 ${minutes} 分钟开发`}</button></>}</section>
      </div>
      <footer className="sheet-foot"><span>{created?'':'阵容已写入任务，还没有开始计时'}</span><button className="ghost" disabled={!!created||busy} onClick={()=>{setBriefing(null);setStep('selection');setError('');}}>重新调整阵容</button><button disabled={busy} onClick={onClose}>{created?'完成':'保存阵容，稍后开始'}</button></footer></>}
    {error&&<p className="note bad hangar-error" role="alert">{error}</p>}
  </section></div>;
}
