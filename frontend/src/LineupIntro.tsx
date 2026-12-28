import {strategyName} from './strategyIdentity';
import {useEffect,useMemo,useRef,useState,type CSSProperties} from 'react';
import type {Frame,Metadata,Robot,RobotHardware,Standing,TeamId} from './types';
import {MODE_LABELS,ROLE_NAMES,frameSeason} from './types';
import {TEAM_LABEL,TEAMS,nickname,robotName} from './matchStats';
import {Stage,TeamCrest,teamName} from './broadcast';
import {AgentBadge,AgentLogo} from './agentLogos';
import {PROVIDERS,agentLabel,providerOf,robotAgent,teamAgents,type RobotAgent} from './agents';
import {introAt,introSchedule,introBeat,demoRig,type DemoRig,type IntroCut} from './intro';
import {FOCUS,UNIT_COLORS,clock,fieldPlan,plannedTeams,robotUnit,tacticBeat,teamPlan,type FieldPlan,type PlanUnit} from './tactics';
import './intro.css';

const CHASSIS:Record<string,string>={mecanum:'麦克纳姆轮',swerve:'舵轮',omni:'全向轮',wheel_legged:'双轮足',quadrotor:'多旋翼',hangar:'固定机库',legged:'串联腿'};
const CHECKS=['选手端连接','裁判系统模块','场地道具','机器人满血重置'];
const record=(standings:Standing[],m:Metadata|null,team:TeamId)=>{const t=m?.teams[team];return t?standings.find(s=>s.name===t.name&&s.version===t.version):undefined;};
// The public catalog (with level-one referee stats) when available, else the frame's own hardware table.
const hardware=(f:Frame,r:Robot,models?:Record<string,RobotHardware>)=>models?.[String(r.model_slot??r.slot)]??f.robot_models?.[String(r.model_slot??r.slot)];
const size=(f:Frame)=>`${f.robots.filter(r=>r.team==='red').length}V${f.robots.filter(r=>r.team==='blue').length}`;

function useCount(target:number,ms:number,delay:number){
  const [value,setValue]=useState(0);
  useEffect(()=>{let id=0;const start=performance.now()+delay;const step=(now:number)=>{const u=Math.max(0,Math.min(1,(now-start)/ms));setValue(target*(1-Math.pow(1-u,3)));if(u<1)id=requestAnimationFrame(step);};id=requestAnimationFrame(step);return()=>cancelAnimationFrame(id);},[target,ms,delay]);
  return value;
}
function Stat({label,value,max,unit,digits=0,index,text}:{label:string;value:number;max:number;unit?:string;digits?:number;index:number;text?:string}){
  const shown=useCount(value,700,180+index*90);
  return <div className="li-stat" style={{'--i':index,'--v':Math.max(0,Math.min(1,value/Math.max(1e-6,max)))} as CSSProperties}><dt>{label}</dt><dd className={text&&/[^\d.]/.test(text)?'text':''}>{text??shown.toFixed(digits)}{unit&&<small>{unit}</small>}</dd></div>;
}

// Lower thirds opposite the data column: who wrote the strategy, or what this robot does in the team's plan.
function AgentCard({agent}:{agent:RobotAgent|null}){
  const provider=providerOf(agent),info=PROVIDERS[provider],maker=agent?.model&&info.maker!==info.name?`${info.maker} ${info.name}`:agent?.model?info.name:info.maker;
  return <div className="li-note li-agent"><AgentBadge provider={provider} size={104} ring="rgba(255,255,255,.24)"/>
    <div><span>策略生成</span><strong>{agentLabel(agent)}</strong><p>{maker}{agent?.strategy&&`，${strategyName(agent.strategy)}`}</p></div></div>;
}
// Whole-team strategies share one agent, already named on the team card, so their robot shots carry the
// robot's own job in the plan instead of repeating it.
function DutyCard({unit}:{unit:PlanUnit}){
  return <div className="li-note li-duty"><div><span>战术分工</span><strong>{unit.role}</strong><p>{unit.task}</p></div></div>;
}

// What the two inserts of a robot shot show: the mechanism, then the move.
const ACTIONS:Record<DemoRig,[string,string]>={
  arm:['夹爪旋转','抬升、夹取、收拢'],
  hangar:['旋翼启动','编队起飞，悬停归位'],
  air:['旋翼调速','垂直起降，悬停'],
  jump:['轮腿联动','蓄力起跳，缓冲着陆'],
  sentry:['云台扫描','转向跟踪，锁定'],
  hero:['发射机构','抬炮，远射瞄准'],
  swerve:['独立转向','横移，切换方向'],
  slide:['轮组传动','横移，切换方向'],
};
function Feature({robot,hw,progress,length}:{robot:Robot;hw?:RobotHardware;progress:number;length:number}){
  const {cut,cycle,local}=introBeat(progress,length);
  if(cut!==1&&cut!==2)return null;
  return <div className="li-feature" key={cycle+'-'+cut} aria-hidden>
    <b className="li-slot">{robot.slot}</b>
    <div><strong>{ACTIONS[demoRig(robot,hw)][cut-1]}</strong><span>{cut===1?'机构特写':'能力演示'}，{hw?.name||robot.design_name||robotName(robot)}</span></div>
    <i style={{transform:`scaleX(${local})`}}/>
  </div>;
}

const PLAN_ROWS=10;
// Captions for the plan being drawn on the field (TacticsField): the idea, who does what, then the phases.
function TacticsCard({frame,metadata,team,plan,progress,free}:{frame:Frame;metadata:Metadata|null;team:TeamId;plan:FieldPlan;progress:number;free:boolean}){
  const beat=tacticBeat(progress,plan.units.length,plan.phases.length),rows=plan.units.slice(0,PLAN_ROWS),more=plan.units.length-rows.length;
  return <div className={`li-tactics ${team}`}>
    <div className="li-tac-panel">
      <p>{TEAM_LABEL[team]}整体战术，{teamName(metadata,team)}</p>
      <h2 className={plan.tagline.length>36?'long':''}>{plan.tagline}</h2>
      {rows.length>0&&<ol className={rows.length>6||rows.length>5&&plan.tagline.length>45?'dense':''}>{rows.map((u,i)=>{const matched=frame.robots.filter(r=>u.robots.includes(r.id));
        return <li key={i} className={beat.unit===i?'now':beat.unit>i||beat.phase>=0?'done':''} style={{'--uc':UNIT_COLORS[i%UNIT_COLORS.length],'--i':i} as CSSProperties}>
          <b>{u.badge}</b><div><strong>{u.role}</strong><span>{free&&matched.length?[...new Set(matched.map(robotName))].join('、'):u.name}</span></div></li>;})}
        {more>0&&<li className="more">另有 {more} 组分工</li>}</ol>}
    </div>
    <div className="li-tac-phases">{plan.phases.map((p,i)=><div key={i} className={beat.phase===i?'now':beat.phase>i?'done':''} style={{'--fc':FOCUS[p.focus]?.color??FOCUS.support.color} as CSSProperties}>
      <span><b>{clock(p.from)} – {clock(p.to)}</b><em>{FOCUS[p.focus]?.label}</em></span><strong>{p.title}</strong>
      <i style={{transform:`scaleX(${beat.phase>i?1:beat.phase===i?beat.phaseLocal:0})`}}/></div>)}</div>
  </div>;
}

function RobotShot({frame,metadata,r,index,count,length,ranges,models,progress,unit}:{unit?:PlanUnit|null;progress?:number;frame:Frame;metadata:Metadata|null;r:Robot;index:number;count:number;length:number;ranges:Record<string,number>;models?:Record<string,RobotHardware>}){
  const hw=hardware(frame,r,models),agent=robotAgent(metadata,r.team,r.slot),air=r.role==='aerial',stats=hw?.initial_stats;
  const caps=hw?.capabilities as Record<string,unknown>|undefined,abilities=[hw?CHASSIS[hw.chassis_type]||hw.chassis_type:null,caps?.jump?'跳跃':null,caps?.transformation?'变形':null,caps?.tunnel?'过隧道':null,caps?.self_righting?'自扶正':null,caps?.deployment?'部署':null,Number(caps?.arms)>1?'双臂':Number(caps?.arms)===1?'机械臂':null].filter(Boolean) as string[];
  const lines=[
    {label:'生命值',value:air?0:r.max_hp,max:ranges.hp,text:air?'空中支援':undefined},
    {label:'底盘功率',value:r.power_limit||stats?.power_w||0,max:ranges.power,unit:'W'},
    {label:'热量上限',value:r.max_heat||0,max:ranges.heat,text:r.max_heat?undefined:'无发射'},
    {label:hw?.drone?'撞击伤害':stats?.damage?`单发伤害（${r.role==='hero'||r.role==='heavy'?'42':'17'} mm）`:'单发伤害',value:stats?.damage||0,max:ranges.damage,text:stats?.damage?undefined:'–'},
    {label:hw?.drone?'单机速度':'机动速度',value:hw?.speed_reference_mps||0,max:ranges.speed,unit:'m/s',digits:1},
    {label:'整机质量',value:r.mass_kg||hw?.mass_kg||0,max:ranges.mass,unit:'kg',digits:1},
  ];
  const beat=progress===undefined?null:introBeat(progress,length),focus=hw?.focus||r.design_focus,{code,name}=nickname({...r,design_name:hw?.name||r.design_name});
  return <div className={`li-shot ${r.team} ${beat?'cut-'+beat.cut:''}`}>
    <i className="tube li-pass" aria-hidden/>
    <div className="li-spec">
      <header><b className="li-slot">{r.slot}</b><div><span>{TEAM_LABEL[r.team]}阵容<b>{index+1} / {count}</b></span><h3>{name}</h3><p>{ROLE_NAMES[r.role]}{code&&<b> {code}</b>}，<b>{r.model_slot??r.slot}</b> 型</p></div></header>
      {focus&&<p className="li-focus">{focus}</p>}
      <dl>{lines.map((l,i)=><Stat key={l.label} index={i} {...l}/>)}</dl>
      {abilities.length>0&&<p className="li-abilities">{abilities.map(c=><span key={c}>{c}</span>)}</p>}
    </div>
    {unit?<DutyCard unit={unit}/>:<AgentCard agent={agent}/>}
    {progress!==undefined&&<Feature robot={r} hw={hw} progress={progress} length={length}/>}
  </div>;
}

// Free decks field up to 32 robots a side; the tiles shrink so every one still fits.
const crowd=(robots:Robot[])=>robots.length>12?'crowd':robots.length>6?'many':'';
function RobotTile({r,image,agent,role=false}:{r:Robot;image?:string;agent?:RobotAgent|null;role?:boolean}){
  return <span className="li-tile" title={agent?agentLabel(agent):undefined}>{image&&<img src={image} alt=""/>}<b>{r.slot}</b>{role&&<small>{ROLE_NAMES[r.role]}</small>}{agent!==undefined&&<i><AgentLogo provider={providerOf(agent)} size={24}/></i>}</span>;
}

function TeamCard({frame,metadata,team,images}:{frame:Frame;metadata:Metadata|null;team:TeamId;images:Record<string,string>}){
  const robots=frame.robots.filter(r=>r.team===team).sort((a,b)=>a.slot-b.slot),agents=teamAgents(metadata,team),count=(a:RobotAgent)=>robots.filter(r=>{const x=robotAgent(metadata,team,r.slot);return providerOf(x)===providerOf(a)&&(x?.model||'')===(a.model||'');}).length;
  return <div className={`li-team ${team}`}>
    <i className="tube"/>
    <div className="li-team-body">
      <TeamCrest metadata={metadata} team={team} size={150}/>
      <h2>{teamName(metadata,team)}</h2>
      <p>{TEAM_LABEL[team]}，{metadata&&`${MODE_LABELS[metadata.teams[team].mode]}，`}{robots.length} 台机器人</p>
      <div className="li-team-agents">{agents.length?agents.map((a,i)=><span key={i}><AgentLogo provider={providerOf(a)} size={34}/>{agentLabel(a)}{agents.length>1&&<b>×{count(a)}</b>}</span>):<span>未标注策略来源</span>}</div>
      <div className={`li-team-strip ${crowd(robots)}`}>{robots.map(r=><RobotTile key={r.id} r={r} image={images[`${r.model_asset}|${team}`]}/>)}</div>
    </div>
  </div>;
}

function Opening({frame,metadata,standings,free}:{frame:Frame;metadata:Metadata|null;standings:Standing[];free:boolean}){
  return <div className="li-open">
    <header><h1>{free?'自由对战':'RM 对战'}</h1><p>RMUC <b>{frameSeason(frame)}</b>，<b>{size(frame)}</b>{free&&'，阵容由 Agent 决定'}</p></header>
    {TEAMS.map(team=>{const s=record(standings,metadata,team),agents=teamAgents(metadata,team);return <div key={team} className={`li-open-team ${team}`}>
      <TeamCrest metadata={metadata} team={team} size={148}/>
      <h2>{teamName(metadata,team)}</h2>
      <p>{agents.length===1?agentLabel(agents[0]):agents.length>1?`${agents.length} 个 Agent 联合`:metadata?MODE_LABELS[metadata.teams[team].mode]:''}</p>
      {s&&s.games?<div className="li-open-rate"><b>{Math.round(s.wins/s.games*100)}<small>%</small></b><span>{s.wins} 胜 {s.losses} 负 {s.draws} 平<br/>Elo {Math.round(s.rating)}</span></div>:<div className="li-open-rate"><strong>首次登场</strong></div>}
    </div>;})}
    <Versus/>
  </div>;
}
const Versus=()=><div className="li-vs"><i className="tube red"/><b>VS</b><i className="tube blue"/></div>;

function Faceoff({frame,metadata,images,progress}:{frame:Frame;metadata:Metadata|null;images:Record<string,string>;progress:number}){
  const ready=progress>.82;
  return <div className="li-face">
    {TEAMS.map(team=>{const robots=frame.robots.filter(r=>r.team===team).sort((a,b)=>a.slot-b.slot);return <section key={team} className={team}>
      <header><TeamCrest metadata={metadata} team={team} size={84}/><div><h3>{teamName(metadata,team)}</h3><span>{TEAM_LABEL[team]}</span></div></header>
      <div className={`li-face-grid ${crowd(robots)}`}>{robots.map(r=><RobotTile key={r.id} r={r} image={images[`${r.model_asset}|${team}`]} agent={robotAgent(metadata,team,r.slot)} role/>)}</div>
    </section>;})}
    <Versus/>
    <div className="li-face-check"><strong className={ready?'ready':''}>{ready?'自检完成':'裁判系统自检中'}</strong><ul>{CHECKS.map((c,i)=><li key={c} className={progress>(i+1)/(CHECKS.length+1.5)?'ok':''}>{c}</li>)}</ul></div>
  </div>;
}

// Stat-bar ceilings for a robot shot: the whole lineup and the public catalog, so a bar compares this
// chassis with the rest of the field instead of being scaled to itself.
export function robotShotRanges(frame:Frame,models?:Record<string,RobotHardware>){
  const list=Object.values(models||{}) as RobotHardware[];
  const max=(f:(m:RobotHardware)=>number,floor:number)=>Math.max(floor,...list.map(f),...frame.robots.map(r=>f(hardware(frame,r,models)||({} as RobotHardware))||0));
  return {hp:Math.max(1,...frame.robots.map(r=>r.max_hp||0),...list.map(m=>m.initial_stats?.hp||0)),power:max(m=>m.initial_stats?.power_w||0,1),heat:max(m=>m.initial_stats?.max_heat||0,1),damage:max(m=>m.initial_stats?.damage||0,1),speed:max(m=>m.speed_reference_mps||0,1),mass:max(m=>m.mass_kg||0,1)};
}

// Chassis choice reuses the lineup intro's robot shot verbatim, so hovering a chassis in the picker reads exactly
// like its cut in the pre-match sequence.
export function RobotPickShot({frame,metadata,r,models,index=0,count=1}:{frame:Frame;metadata:Metadata|null;r:Robot;models?:Record<string,RobotHardware>;index?:number;count?:number}){
  const ranges=useMemo(()=>robotShotRanges(frame,models),[frame,models]);
  return <Stage className="cer-lineup pick-shot">
    <div key={r.id} className="li-cut">
      <RobotShot frame={frame} metadata={metadata} r={r} index={index} count={count} length={9} ranges={ranges} models={models}/>
    </div>
  </Stage>;
}

// Rule 6.4 self-check as a broadcast lineup intro: the camera visits every robot while overlays introduce it.
export function LineupIntro({frame,metadata,standings,images,models:catalog,duration,remaining,offset=0,free,paused,replay=false,onCut,onSkip}:{frame:Frame;metadata:Metadata|null;standings:Standing[];images:Record<string,string>;models?:Record<string,RobotHardware>;duration:number;remaining:number;offset?:number;free:boolean;paused:boolean;replay?:boolean;onCut:(cut:IntroCut)=>void;onSkip:()=>void}){
  const planned=plannedTeams(metadata),cuts=useMemo(()=>introSchedule(frame.robots,Math.max(1,duration-offset),planned),[frame.robots.map(r=>r.id).join(),duration,offset,planned.join()]);// eslint-disable-line react-hooks/exhaustive-deps
  // `offset` is the self-check time already spent before the sequence was allowed to start (the
  // pilot picks a chassis first). It shifts this timeline so the cards and the 3D cuts stay in step,
  // and the schedule is scaled to `duration - offset` — the time left for it — so every card and
  // every robot shot still plays before the countdown takes the screen.
  const elapsed=Math.max(0,duration-remaining-offset),at=introAt(cuts,elapsed),models=catalog&&Object.keys(catalog).length?catalog:frame.robot_models;
  const ranges=useMemo(()=>robotShotRanges(frame,models),[models,frame]);
  const last=useRef('');
  useEffect(()=>{if(at&&at.cut.key!==last.current){last.current=at.cut.key;if(!paused)onCut(at.cut);}},[at?.cut.key,paused,onCut]);// eslint-disable-line react-hooks/exhaustive-deps
  if(!at)return null;
  const s=at.cut.segment,robot=s.kind==='robot'?frame.robots.find(r=>r.id===s.id):undefined,rawPlan='team' in s?teamPlan(metadata,s.team):null,plan=rawPlan&&'team' in s?fieldPlan(rawPlan,frame.robots.filter(r=>r.team===s.team),free):null;
  const arenaPass=s.kind==='open'&&at.progress<.31;
  const formation=s.kind==='team'&&at.progress>.5;
  return <Stage className={`cer-lineup ${paused?'paused':''} ${s.kind}`}>
    {'team' in s&&<><div className="li-bar top"/><div className="li-bar bottom"/></>}
    <div key={at.cut.key} className="li-cut">
      {arenaPass&&<div className="li-title"><h1>{free?'自由对战':'RM 对战'}</h1><p>RMUC <b>{frameSeason(frame)}</b>，红方 <b>{frame.robots.filter(r=>r.team==='red').length}</b> 台对蓝方 <b>{frame.robots.filter(r=>r.team==='blue').length}</b> 台</p></div>}
      {s.kind==='open'&&!arenaPass&&<Opening frame={frame} metadata={metadata} standings={standings} free={free}/>}
      {s.kind==='team'&&(formation?<div className={`li-banner ${s.team}`}><strong>{teamName(metadata,s.team)}</strong><span>{TEAM_LABEL[s.team]}阵容</span></div>:<TeamCard frame={frame} metadata={metadata} team={s.team} images={images}/>)}
      {s.kind==='tactics'&&plan&&<TacticsCard frame={frame} metadata={metadata} team={s.team} plan={plan} progress={at.progress} free={free}/>}
      {s.kind==='robot'&&robot&&<RobotShot unit={robotUnit(plan,robot.id)} frame={frame} metadata={metadata} r={robot} index={s.index} count={s.count} length={at.length} progress={at.progress} ranges={ranges} models={models}/>}
      {s.kind==='faceoff'&&<Faceoff frame={frame} metadata={metadata} images={images} progress={at.progress}/>}
    </div>
    <div className="li-bug">{!replay&&<i/>}{replay?'回放':'直播'}<span>赛前自检</span><b>{Math.ceil(remaining)}</b></div>
    <div className="li-progress">{cuts.map(c=><i key={c.key} className={`${'team' in c.segment?c.segment.team:''} ${c.end<=elapsed?'done':c.key===at.cut.key?'now':''}`} style={{flexGrow:c.end-c.start}}/>)}</div>
    <button className="cer-skip" onClick={onSkip}>跳过</button>
  </Stage>;
}
