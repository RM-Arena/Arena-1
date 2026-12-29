import {useEffect,useMemo,useRef,useState,type DragEvent,type ReactNode} from 'react';
import {Check,FileCode2,FileJson,Upload,X} from 'lucide-react';
import {MODE_LABELS,ROLE_NAMES,SEASON_LABELS,SEASON_SLOTS,type ControlMode,type RobotHardware,type Season,type StrategyTag,type Tactic,type TeamLineup} from './types';
import {legalIn} from './TeamLineup';
import {LLM_PROVIDERS,PROVIDERS,detectProvider,type AgentProvider} from './agents';
import {AgentBadge,AgentLogo} from './agentLogos';
import {TACTICS,TAGS} from './showcaseViz';
import {FilePick} from './FilePick';
import {useDialog} from './dialogFocus';
import './uploadWizard.css';

const TEMPLATE=`from sdk import action, nearest_enemy, aim_at, aim_pitch, navigate, intercept, can_fire

def act(obs, state):
    commands = {}
    for robot in obs["robots"]:
        slot = str(robot["slot"])
        if slot not in obs["controlled_ids"] or not robot["alive"]:
            continue
        target = nearest_enemy(robot, obs)
        if target:
            target = intercept(robot, target)
        commands[slot] = action(
            move=navigate(robot, (20, 12), obs["arena"]),
            aim=aim_at(robot, target) if target else None,
            pitch=aim_pitch(robot, target) if target else 0.04,
            fire=target is not None and can_fire(robot),
            buy_ammo={"amount": 1 if robot["role"]=="hero" else 10, "remote": False},
        )
    return commands, {"ticks": (state or {}).get("ticks", 0) + 1}
`;
const MODES:{id:ControlMode;note:string}[]=[
  {id:'team',note:'一个程序指挥全队，2027 五台，2026 六台'},
  {id:'distributed',note:'每台一份程序，一次全部提交，各自独立运行'},
  {id:'squad',note:'每台一份单机策略，组成整队'},
  {id:'robot',note:'只控制一个固定编号，凑齐队友后参赛'},
  {id:'adaptive',note:'一种型号的单机策略，用于自由对战'},
];
const TACTIC_IDS=Object.keys(TACTICS) as Tactic[],TAG_IDS=Object.keys(TAGS) as StrategyTag[];
const size=(n:number)=>n<1024?`${n} B`:`${(n/1024).toFixed(1)} KB`;
const STEPS=['生成者','控制方式','打法','文件','命名'];
const nameOf=(p:AgentProvider)=>p==='unknown'?'不确定':PROVIDERS[p].name;
type Picked={provider:AgentProvider|null;model:string;manual:boolean};
const readText=(file:File)=>file.text();

// Light client-side check; the server validates the full showcase.json schema.
function previewShowcase(text:string):{ok:true;title:string;tagline:string;phases:number;units:number;provider?:string;model?:string}|{ok:false;error:string}|null{
  if(!text.trim())return null;
  try{const v=JSON.parse(text);if(v?.format!=='rmuc-showcase-v1')return {ok:false,error:'format 必须为 "rmuc-showcase-v1"'};if(!v.title||!v.tagline||!v.summary)return {ok:false,error:'缺少 title / tagline / summary'};if(!v.style||!Array.isArray(v.phases)||!v.phases.length)return {ok:false,error:'缺少 style 或 phases'};
    return {ok:true,title:String(v.title),tagline:String(v.tagline),phases:v.phases.length,units:Array.isArray(v.units)?v.units.length:0,provider:v.generated_by?.provider,model:/^<.*>$/.test(v.generated_by?.model||'')?undefined:v.generated_by?.model};}
  catch(e){return {ok:false,error:'不是有效的 JSON：'+(e as Error).message};}
}

export function UploadWizard({onClose,onSave,onGallery,teamLineup,models,initialMode='team',season='2027'}:{onClose:()=>void;onSave:()=>void;onGallery?:()=>void;teamLineup:TeamLineup;models:Record<string,RobotHardware>;initialMode?:ControlMode;season?:Season}){
  // Strategies are written for one rules season: its slots, and for adaptive cards its legal models.
  const slots=SEASON_SLOTS[season];
  const [step,setStep]=useState(0),[agent,setAgent]=useState<Picked>({provider:null,model:'',manual:false});
  const [mode,setMode]=useState<ControlMode>(initialMode),[robot,setRobot]=useState(initialMode==='robot'?'1':'3'),[tactic,setTactic]=useState<Tactic>('balanced'),[tags,setTags]=useState<StrategyTag[]>([]);
  const [codes,setCodes]=useState<Record<string,string>>({}),[fileNames,setFileNames]=useState<Record<string,string>>({}),[pasting,setPasting]=useState<string|null>(null),[showcase,setShowcase]=useState(''),[showcaseName,setShowcaseName]=useState('');
  const [name,setName]=useState(''),[displayName,setDisplayName]=useState(''),[author,setAuthor]=useState(''),[description,setDescription]=useState('');
  // The uploader's GitHub account is remembered for the next upload from this machine.
  const [github,setGithub]=useState(()=>{try{return localStorage.getItem('rmuc-github-v1')||'';}catch{return '';}});
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[done,setDone]=useState<string|null>(null),[dragging,setDragging]=useState('');
  const dialog=useRef<HTMLElement>(null);useDialog(dialog,onClose);
  const keys=mode==='team'?['team']:mode==='robot'||mode==='adaptive'?[robot]:slots.map(String);
  const detected=agent.model.trim()?detectProvider(agent.model):null;
  const preview=useMemo(()=>previewShowcase(showcase),[showcase]);
  const modelList=useMemo(()=>Object.values(models).filter(m=>mode==='adaptive'?legalIn(m,season):slots.includes(m.slot)).sort((a,b)=>a.slot-b.slot),[models,mode,season,slots]);
  useEffect(()=>{dialog.current?.querySelector<HTMLElement>('.sheet-body')?.scrollTo({top:0});},[step]);
  // A typed model name picks its maker unless the user chose a tile by hand.
  function typeModel(value:string){const found=value.trim()?detectProvider(value):null;setAgent(a=>({model:value,manual:a.manual,provider:a.manual?a.provider:found}));}
  function pick(provider:AgentProvider){setAgent(a=>({...a,provider,manual:true}));}
  // The agent's self-report in showcase.json fills an empty first answer.
  useEffect(()=>{if(preview?.ok&&(preview.provider||preview.model)&&!agent.provider){setAgent(a=>({...a,provider:(preview.provider as AgentProvider) in PROVIDERS?preview.provider as AgentProvider:detectProvider(preview.provider||preview.model||'')??a.provider,model:a.model||preview.model||''}));}},[preview]);// eslint-disable-line react-hooks/exhaustive-deps
  async function loadCode(key:string,file?:File|null){if(!file)return;if(file.size>512*1024){setError('单份策略不能超过 512 KiB');return;}setCodes(c=>({...c,[key]:''}));const text=await readText(file);setCodes(c=>({...c,[key]:text}));setFileNames(n=>({...n,[key]:file.name}));setPasting(v=>v===key?null:v);setError('');}
  async function loadShowcase(file?:File|null){if(!file)return;setShowcase(await readText(file));setShowcaseName(file.name);setPasting(v=>v==='showcase'?null:v);}
  async function loadFiles(files:FileList|File[]){
    const list=[...files];const json=list.find(f=>f.name.endsWith('.json'));await loadShowcase(json);
    const py=list.filter(f=>f.name.endsWith('.py'));
    if(keys.length===1&&py[0])await loadCode(keys[0],py.find(f=>f.name==='strategy.py')||py[0]);
    else for(const f of py){const m=f.name.match(/robot_(\d+)\.py$/);if(m&&keys.includes(m[1]))await loadCode(m[1],f);}
  }
  function drop(e:DragEvent,target:string){e.preventDefault();setDragging('');if(target==='showcase')void loadShowcase(e.dataTransfer.files[0]);else if(target==='all')void loadFiles(e.dataTransfer.files);else void loadCode(target,e.dataTransfer.files[0]);}
  const missingCode=keys.filter(k=>!(codes[k]??'').trim());
  const valid=[!!agent.provider,mode!=='robot'&&mode!=='adaptive'||!!models[robot],true,!missingCode.length&&!!preview?.ok,/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,47}$/.test(name)];
  const hint=['选一个生成者，不确定就选「不确定」','选择机器人型号','',missingCode.length?`还缺 ${missingCode.map(k=>k==='team'?'strategy.py':keys.length>1?`robot_${k}.py`:'strategy.py').join('、')}`:!preview?'还缺 showcase.json':preview.ok?'':'showcase.json 有误',name?'版本名只能用字母、数字、- 和 _，以字母或数字开头':'填写版本名后才能提交'][step];
  async function submit(){
    setBusy(true);setError('');
    try{
      const entries=Object.fromEntries(keys.map(k=>[k,codes[k]]));
      const profile={agent:{provider:agent.provider,...(agent.model.trim()?{model:agent.model.trim()}:{})},tactic,tags,...(displayName.trim()?{display_name:displayName.trim()}:{}),...(author.trim()?{author:author.trim()}:{}),...(github.trim()?{github:github.trim()}:{}),...(description.trim()?{description:description.trim()}:{})};
      const response=await fetch('/api/submissions',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({name,mode,entries,showcase,profile,season,...(mode==='robot'||mode==='adaptive'?{robot:Number(robot)}:{}),...(mode==='team'?{team_lineup:teamLineup}:{})})});
      const data=await response.json();if(!response.ok)throw new Error(typeof data.detail==='string'?data.detail:Array.isArray(data.detail)?data.detail.map((d:{msg:string;loc:string[]})=>`${d.loc.at(-1)}: ${d.msg}`).join('；'):'提交失败，请检查名称与文件');
      try{localStorage.setItem('rmuc-github-v1',github.trim());}catch{/* private mode: just not remembered */}
      setDone(name);onSave();
    }catch(e){setError((e as Error).message);}finally{setBusy(false);}
  }
  const chosen=agent.provider,info=chosen?PROVIDERS[chosen]:null;
  const fileName=(k:string)=>keys.length>1?`robot_${k}.py`:'strategy.py',adaptive=mode==='robot'||mode==='adaptive';
  const over=(target:string)=>({onDragOver:(e:DragEvent)=>{e.preventDefault();e.stopPropagation();setDragging(target);},onDragLeave:()=>setDragging(''),onDrop:(e:DragEvent)=>{e.stopPropagation();drop(e,target);}});
  // One line per file the strategy needs: what is loaded, and the ways to fill or replace it.
  const fileRow=(k:string,icon:ReactNode,label:string,state:ReactNode,status:''|'ok'|'bad',actions:ReactNode,editor:ReactNode)=><li key={k} className={dragging===k?'over':''} {...over(k)}>
    <div className="uw-file">{icon}<span><b>{label}</b><small className={status}>{state}</small></span>{actions}</div>{pasting===k&&editor}</li>;
  const paste=(k:string,label:string)=><button className="ghost" aria-expanded={pasting===k} aria-label={`${pasting===k?'收起':'粘贴或编辑'} ${label}`} onClick={()=>setPasting(v=>v===k?null:k)}>{pasting===k?'收起':'粘贴'}</button>;
  return <div className="modal"><section ref={dialog} tabIndex={-1} className="sheet uw" role="dialog" aria-modal="true" aria-labelledby="uw-title">
    <header className="sheet-head"><h2 id="uw-title">上传策略</h2><button className="icon-button" onClick={onClose} aria-label="关闭" title="关闭 (Esc)"><X size={20}/></button></header>
    {done?<><div className="sheet-body uw-done"><AgentBadge provider={chosen||'unknown'} size={88} ring="var(--rule-2)"/><h3>「{displayName||done}」已进入策略库</h3><p>{info?.name}{agent.model?` ${agent.model}`:''}，{MODE_LABELS[mode]}，{TACTICS[tactic].name}</p></div>
      <div className="sheet-foot">{onGallery&&<button className="ghost" onClick={onClose}>完成</button>}<button className="solid" autoFocus onClick={()=>{onGallery?.();onClose();}}>{onGallery?'在策略库查看':'完成'}</button></div></>:<>
    <ol className="uw-steps">{STEPS.map((label,i)=><li key={label}><button className={`bars ${i===step?'on':i<step?'done':''}`} aria-current={i===step?'step':undefined} disabled={i>step&&!valid.slice(0,i).every(Boolean)} onClick={()=>setStep(i)}><b className="num">{i+1}</b>{label}</button></li>)}</ol>
    <div className="sheet-body">
      {step===0&&<><h3>这份策略是谁写的？</h3>
        <label className="field uw-model">模型名称，可以不填<input autoFocus placeholder="例如 Claude Opus 5.5、GPT-5、Gemini 3 Pro、Kimi K2" value={agent.model} maxLength={64} onChange={e=>typeModel(e.target.value)}/>
          <span aria-live="polite">{!agent.model.trim()?'填了会自动认出厂商，也可以直接在下面选。':detected?<><AgentLogo provider={detected} size={15}/>识别为 {PROVIDERS[detected].name}</>:'没有认出厂商，请在下面选。'}</span></label>
        <div className="uw-providers" role="radiogroup" aria-label="生成者">{[...LLM_PROVIDERS,'human' as const,'unknown' as const].map(p=><button key={p} role="radio" aria-checked={chosen===p} className={`bars ${chosen===p?'on':''}`} title={PROVIDERS[p].examples} onClick={()=>pick(p)}><AgentLogo provider={p} size={26}/><span><b>{nameOf(p)}</b><small>{PROVIDERS[p].examples}</small></span></button>)}</div></>}
      {step===1&&<><h3>它控制哪些机器人？</h3>
        <div className="uw-options" role="radiogroup" aria-label="控制方式">{MODES.map(m=><button key={m.id} role="radio" aria-checked={mode===m.id} className={`bars ${mode===m.id?'on':''}`} onClick={()=>{setMode(m.id);if(m.id==='robot'&&!slots.includes(Number(robot)))setRobot('1');}}><b>{MODE_LABELS[m.id]}</b><span>{m.note}</span><small>{m.id==='adaptive'?'自由对战':m.id==='robot'?'组队后参赛':'RM 对战'}</small></button>)}</div>
        {adaptive&&<label className="field uw-select">{mode==='robot'?'控制的编号':'机器人型号'}<select value={robot} onChange={e=>setRobot(e.target.value)}>{mode==='robot'?slots.map(slot=>{const m=models[String(teamLineup[String(slot)])];return <option key={slot} value={slot}>{slot} 号，{m?`${m.name}（${ROLE_NAMES[m.role]}）`:'没有型号'}</option>;}):modelList.map(m=><option key={m.slot} value={m.slot}>{m.slot} {m.name}（{ROLE_NAMES[m.role]}）</option>)}</select></label>}
        {mode==='team'&&<div className="uw-lineup"><p>策略会锁定当前的 {SEASON_LABELS[season]} 阵容。想换阵容，先到「调整阵容」里改。</p><ul>{slots.map(s=><li key={s}><b className="num">{s}</b>{models[String(teamLineup[String(s)])]?.name||teamLineup[String(s)]}</li>)}</ul></div>}</>}
      {step===2&&<><h3>它怎么打？</h3>
        <div className="uw-options" role="radiogroup" aria-label="打法">{TACTIC_IDS.map(t=><button key={t} role="radio" aria-checked={tactic===t} className={`bars ${tactic===t?'on':''}`} onClick={()=>setTactic(t)}><b>{TACTICS[t].name}</b><span>{TACTICS[t].brief}</span></button>)}</div>
        <h4>特色，可多选</h4><div className="uw-tags">{TAG_IDS.map(t=><button key={t} className="bars" aria-pressed={tags.includes(t)} onClick={()=>setTags(v=>v.includes(t)?v.filter(x=>x!==t):[...v,t])}>{TAGS[t]}</button>)}</div></>}
      {step===3&&<><h3>放入策略和展示文件</h3><p className="uw-lead">策略库不公开源代码，打法由 showcase.json 介绍，让写策略的 Agent 按规范一起生成即可。单份程序不超过 512 KiB。<a href="/api/showcase-guide" target="_blank" rel="noreferrer">查看规范</a></p>
        <div className={`uw-drop ${dragging==='all'?'over':''}`} {...over('all')}><Upload size={22}/><span>把 {keys.length>1?'robot_编号.py':'strategy.py'} 和 showcase.json 一起拖进来</span><FilePick accept=".py,.json" multiple onFiles={files=>void loadFiles(files)}>选择文件</FilePick></div>
        <ul className="uw-files rows">{keys.map(k=>{const label=fileName(k),code=codes[k]??'',ready=!!code.trim();return fileRow(k,<FileCode2 size={20}/>,label,ready?`${fileNames[k]?`已载入 ${fileNames[k]}，`:''}${code.split('\n').length} 行，${size(new Blob([code]).size)}`:'还没有内容',ready?'ok':'',
            <>{!ready&&<button className="ghost" aria-label={`${label} 使用模板`} onClick={()=>setCodes(c=>({...c,[k]:TEMPLATE}))}>用模板</button>}{paste(k,label)}<FilePick accept=".py" label={`上传 ${label}`} onFiles={files=>void loadCode(k,files[0])}>{ready?'替换':'上传'}</FilePick></>,
            <textarea className="uw-code" spellCheck={false} autoFocus aria-label={label} placeholder={`在这里粘贴 ${label}`} value={code} onChange={e=>setCodes(c=>({...c,[k]:e.target.value}))}/>);})}
          {fileRow('showcase',<FileJson size={20}/>,'showcase.json',!preview?'还没有内容':preview.ok?`${preview.title}，${preview.phases} 个阶段，${preview.units} 项分工${preview.model?`，自述模型 ${preview.model}`:''}`:preview.error,!preview?'':preview.ok?'ok':'bad',
            <>{preview&&<button className="ghost" aria-label="清空 showcase.json" onClick={()=>{setShowcase('');setShowcaseName('');}}>清空</button>}{paste('showcase','showcase.json')}<FilePick accept=".json,application/json" label="上传 showcase.json" onFiles={files=>void loadShowcase(files[0])}>{preview?'替换':'上传'}</FilePick></>,
            <textarea className="uw-code" spellCheck={false} autoFocus aria-label="showcase.json" placeholder='{"format": "rmuc-showcase-v1", "title": "…"}' value={showcase} onChange={e=>{setShowcase(e.target.value);setShowcaseName('');}}/>)}</ul></>}
      {step===4&&<><h3>命名并确认</h3>
        <div className="uw-form"><label className="field">版本名，提交后不能覆盖<input autoFocus placeholder="claude-siege-v1" value={name} maxLength={48} spellCheck={false} onChange={e=>setName(e.target.value)}/><small>用英文、数字、- 或 _</small></label>
          <label className="field">展示名称，可以不填<input placeholder={preview?.ok?preview.title:'钢铁洪流'} value={displayName} maxLength={40} onChange={e=>setDisplayName(e.target.value)}/><small>显示在策略库和赛前介绍里</small></label>
          <label className="field">作者，可以不填<input placeholder="你的名字或团队" value={author} maxLength={40} onChange={e=>setAuthor(e.target.value)}/></label>
          <label className="field">上传者 GitHub，可以不填<input placeholder="用户名或主页链接" value={github} maxLength={80} spellCheck={false} onChange={e=>setGithub(e.target.value)}/></label>
          <label className="field wide">补充说明，可以不填<textarea rows={3} maxLength={600} placeholder="开发过程、对手、注意事项" value={description} onChange={e=>setDescription(e.target.value)}/></label></div>
        <dl className="uw-summary"><div><dt>生成者</dt><dd><AgentLogo provider={chosen||'unknown'} size={16}/>{info?.name}{agent.model.trim()?` ${agent.model.trim()}`:''}</dd></div><div><dt>控制方式</dt><dd>{MODE_LABELS[mode]}{adaptive?`，${models[robot]?.name||robot}`:''}</dd></div><div><dt>打法</dt><dd>{TACTICS[tactic].name}{tags.length?`，${tags.map(t=>TAGS[t]).join('、')}`:''}</dd></div><div><dt>战术卡</dt><dd>{preview?.ok?preview.title:'没有'}</dd></div></dl></>}
      {error&&<p className="note bad" role="alert">{error}</p>}
    </div>
    <footer className="sheet-foot"><span>{!valid[step]&&hint}</span>{step>0&&<button className="ghost" onClick={()=>setStep(step-1)}>上一步</button>}{step<STEPS.length-1?<button className="solid" disabled={!valid[step]} onClick={()=>setStep(step+1)}>下一步</button>:<button className="solid" disabled={busy||!valid.every(Boolean)} onClick={submit}>{busy?'检查并保存…':'检查并提交'}</button>}</footer></>}
  </section></div>;
}
