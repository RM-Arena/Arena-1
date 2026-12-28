import {strategyName} from './strategyIdentity';
import {useEffect,useMemo,useRef,useState,type CSSProperties} from 'react';
import type {Frame,Metadata,Robot,RobotHardware,Standing,TeamId} from './types';
import {MODE_LABELS,ROLE_NAMES,frameSeason} from './types';
import {TEAM_LABEL,TEAMS,robotName} from './matchStats';
import {Stage,TeamCrest,teamName} from './broadcast';
import {AgentBadge,AgentLogo} from './agentLogos';
import {PROVIDERS,agentLabel,providerOf,robotAgent,teamAgents,type RobotAgent} from './agents';
import {introAt,introSchedule,introBeat,demoRig,type DemoRig,type IntroCut} from './intro';
import {FOCUS,UNIT_COLORS,clock,fieldPlan,plannedTeams,robotUnit,tacticBeat,teamPlan,type FieldPlan,type PlanUnit} from './tactics';
import './intro.css';

const CHASSIS:Record<string,string>={mecanum:'麦克纳姆轮',swerve:'舵轮',omni:'全向轮',wheel_legged:'双轮足',quadrotor:'多旋翼',hangar:'固定机库',legged:'串联腿'};
const CHECKS=['选手端连接','裁判系统模块','场地道具','机器人满血重置'];
const record=(standings:Standing[],m:Metadata|null,team:TeamId)=>{const t=m?.teams[team];return t?standings.find(s=>s.name===t.name&&s.version===t.version):undefined;};
const shownName=(m:Metadata|null,team:TeamId)=>teamName(m,team);
// The public catalog (with level-one referee stats) when available, else the frame's own hardware table.
const hardware=(f:Frame,r:Robot,models?:Record<string,RobotHardware>)=>models?.[String(r.model_slot??r.slot)]??f.robot_models?.[String(r.model_slot??r.slot)];


function useCount(target:number,ms:number,delay:number){
  const [value,setValue]=useState(0);
  useEffect(()=>{let id=0;const start=performance.now()+delay;const step=(now:number)=>{const u=Math.max(0,Math.min(1,(now-start)/ms));setValue(target*(1-Math.pow(1-u,3)));if(u<1)id=requestAnimationFrame(step);};id=requestAnimationFrame(step);return()=>cancelAnimationFrame(id);},[target,ms,delay]);
  return value;
}
function Stat({label,value,max,unit,digits=0,index,text}:{label:string;value:number;max:number;unit?:string;digits?:number;index:number;text?:string}){
  const shown=useCount(value,700,180+index*90);
  return <div className="li-stat" style={{'--i':index,'--fill':`${Math.max(4,Math.min(100,value/Math.max(1e-6,max)*100))}%`} as CSSProperties}><span>{label}</span><div><i/></div><b>{text??shown.toFixed(digits)}{unit&&!text&&<small>{unit}</small>}</b></div>;
}

function AgentCard({agent,team,label='策略生成'}:{agent:RobotAgent|null;team:TeamId;label?:string}){
  const provider=providerOf(agent),info=PROVIDERS[provider];
  return <div className={`li-agent ${team}`} style={{'--brand':info.color} as CSSProperties}>
    <div className="li-agent-ring"><AgentBadge provider={provider} size={190} ring={info.color}/><i/><i/></div>
    <span className="li-agent-label">{label} · AGENT</span>
    <strong>{agentLabel(agent)}</strong><small>{agent?.model?(info.maker===info.name?info.name:`${info.maker} · ${info.name}`):info.maker}</small>
    {agent?.strategy&&<em>策略 · {strategyName(agent.strategy)}</em>}
  </div>;
}

const actions:Record<DemoRig,[string,string,string,string]>={
  arm:['ARM','升降机构','夹爪旋转','抬升 · 夹取 · 收拢'],
  hangar:['AIR','飞行平台','旋翼启动','编队起飞 · 悬停归位'],
  air:['AIR','空中支援','旋翼调速','垂直起降 · 悬停'],
  jump:['LEG','轮足底盘','轮腿联动','蓄力起跳 · 缓冲着陆'],
  sentry:['GUARD','阵地防守','云台扫描','转向跟踪 · 锁定'],
  hero:['42 MM','重火力','发射机构','抬炮 · 远射瞄准'],
  swerve:['DRIVE','舵轮底盘','独立转向','横移 · 切换方向'],
  slide:['DRIVE','全向底盘','轮组传动','横移 · 切换方向'],
};

function DirectorGraphics({robot,hw,progress,length}:{robot:Robot;hw?:RobotHardware;progress:number;length:number}){
  const beat=introBeat(progress,length),kind=demoRig(robot,hw);
  const [code,identity,detail,action]=actions[kind];
  const labels=[identity,detail,action,'机体就绪'];
  const {cut,local}=beat;
  const demo=cut===1||cut===2;
  const accent=robot.team==='red'?'RED':'BLUE';
  return <div className="li-film" aria-hidden="true">
    <div className="li-scope" key={beat.cycle+'-'+cut}>
      <div className="li-splice"/>
      {demo&&<div className="li-feature">
        <div className="li-feature-rule"/>
        <span>{accent}　/　{String(robot.slot).padStart(2,'0')}　 ·　{code}</span>
        <strong>{labels[cut]}</strong>
        <small>{hw?.name||robot.design_name||robotName(robot)}</small>
        <div className="li-feature-track"><i style={{transform:'scaleX('+local+')'}}/></div>
      </div>}
      {demo&&<div className="li-index">
        <b>0{cut+1}</b><small>{cut===1?'DETAIL':'MOTION'}</small>
        <span>{cut===1?'机构特写':'能力演示'}</span>
      </div>}
    </div>
    <div className="li-ticks"/>
    <div className="li-ticks right"/>
    <div className="li-cue"><b>{String(robot.model_slot??robot.slot)}</b>　/　{labels[cut]}</div>
  </div>;
}

// Whole-team strategies share one agent, already named on the team card, so their robot shots carry the
// robot's own job in the plan instead of repeating it.
function DutyCard({unit,team}:{unit:PlanUnit;team:TeamId}){
  return <div className={`li-duty ${team}`}><span>战术分工</span><strong>{unit.role}</strong><p>{unit.task}</p></div>;
}

const PLAN_ROWS=10;
// Captions for the plan being drawn on the field (TacticsField): the idea, who does what, then the phases.
function TacticsCard({frame,metadata,team,plan,progress,free}:{frame:Frame;metadata:Metadata|null;team:TeamId;plan:FieldPlan;progress:number;free:boolean}){
  const beat=tacticBeat(progress,plan.units.length,plan.phases.length),rows=plan.units.slice(0,PLAN_ROWS),more=plan.units.length-rows.length;
  return <div className={`li-tactics ${team} ${beat.phase>=0?'phasing':''}`}>
    <div className="li-tac-panel">
      <span className="li-tac-kicker"><b>{TEAM_LABEL[team]}</b>整体战术</span>
      <h2 className={plan.tagline.length>36?'long':''}>{plan.tagline}</h2>
      <small>{shownName(metadata,team)}</small>
      {rows.length>0&&<ol className={rows.length>6||rows.length>5&&plan.tagline.length>45?'dense':''}>{rows.map((u,i)=>{const matched=frame.robots.filter(r=>u.robots.includes(r.id));
        return <li key={i} className={beat.unit===i?'now':beat.unit>i||beat.phase>=0?'done':''} style={{'--uc':UNIT_COLORS[i%UNIT_COLORS.length],'--i':i} as CSSProperties}>
          <b>{u.badge}</b><div><strong>{u.role}</strong><span>{free&&matched.length?[...new Set(matched.map(robotName))].join(' / '):u.name}</span></div></li>;})}
        {more>0&&<li className="more">另有 {more} 组分工</li>}</ol>}
    </div>
    <div className="li-tac-phases">{plan.phases.map((p,i)=><div key={i} className={beat.phase===i?'now':beat.phase>i?'done':''} style={{'--fc':FOCUS[p.focus]?.color??FOCUS.support.color,'--i':i} as CSSProperties}>
      <span><b>{clock(p.from)} – {clock(p.to)}</b><em>{FOCUS[p.focus]?.label}</em></span><strong>{p.title}</strong>
      <i><i style={{transform:`scaleX(${beat.phase>i?1:beat.phase===i?beat.phaseLocal:0})`}}/></i></div>)}</div>
  </div>;
}

function RobotShot({frame,metadata,r,index,count,length,ranges,models,progress,unit}:{unit?:PlanUnit|null;progress?:number;frame:Frame;metadata:Metadata|null;r:Robot;index:number;count:number;length:number;ranges:Record<string,number>;models?:Record<string,RobotHardware>}){
  const hw=hardware(frame,r,models),agent=robotAgent(metadata,r.team,r.slot),air=r.role==='aerial',stats=hw?.initial_stats;
  const caps=hw?.capabilities as Record<string,unknown>|undefined,chips=[hw?CHASSIS[hw.chassis_type]||hw.chassis_type:null,caps?.jump?'跳跃':null,caps?.transformation?'变形':null,caps?.tunnel?'过隧道':null,caps?.self_righting?'自扶正':null,caps?.deployment?'部署':null,Number(caps?.arms)>1?'双臂':Number(caps?.arms)===1?'机械臂':null].filter(Boolean) as string[];
  const lines=[
    {label:'生命值',value:air?0:r.max_hp,max:ranges.hp,text:air?'空中支援':undefined},
    {label:'底盘功率',value:r.power_limit||stats?.power_w||0,max:ranges.power,unit:' W'},
    {label:'热量上限',value:r.max_heat||0,max:ranges.heat,text:r.max_heat?undefined:'无发射'},
    {label:hw?.drone?'撞击伤害':'单发伤害',value:stats?.damage||0,max:ranges.damage,
      text:hw?.drone?String(stats?.damage??'—'):stats?.damage?`${stats.damage} · ${r.role==='hero'||r.role==='heavy'?'42mm':'17mm'}`:'—'},
    {label:hw?.drone?'单机速度':'机动速度',value:hw?.speed_reference_mps||0,max:ranges.speed,unit:' m/s',digits:1},
    {label:'整机质量',value:r.mass_kg||hw?.mass_kg||0,max:ranges.mass,unit:' kg',digits:1},
  ];
  const beat=progress===undefined?null:introBeat(progress,length);
  return <div className={`li-shot ${r.team} ${beat?'li-live-cut cut-'+beat.cut:''}`} style={{'--len':`${length}s`} as CSSProperties}>
    <div className="li-flash"/><div className="li-sweep"/>
    {progress!==undefined&&<DirectorGraphics robot={r} hw={hw} progress={progress} length={length}/>}
    <div className="li-reticle"><i/><i/><i/><i/><b/></div>
    <div className="li-spec">
      <div className="li-number">{String(r.slot).padStart(2,'0')}</div>
      <div className="li-id"><span>{TEAM_LABEL[r.team]} · {ROLE_NAMES[r.role]}</span><h3>{hw?.name||r.design_name||robotName(r)}</h3><small>{r.model_slot??r.slot} 型 · {hw?.focus||r.design_focus||''}</small></div>
      <div className="li-stats">{lines.map((l,i)=><Stat key={l.label} index={i} {...l}/>)}</div>
      <div className="li-chips">{chips.map((c,i)=><span key={c} style={{'--i':i} as CSSProperties}>{c}</span>)}</div>
    </div>
    {unit?<DutyCard unit={unit} team={r.team}/>:<AgentCard agent={agent} team={r.team}/>}
    <div className="li-pips"><span>{TEAM_LABEL[r.team]}阵容</span>{Array.from({length:count},(_,i)=><i key={i} className={i<index?'done':i===index?'now':''}/>)}<b>{index+1}<small>/{count}</small></b></div>
  </div>;
}

function TeamCard({frame,metadata,team,images}:{frame:Frame;metadata:Metadata|null;team:TeamId;images:Record<string,string>}){
  const robots=frame.robots.filter(r=>r.team===team).sort((a,b)=>a.slot-b.slot),agents=teamAgents(metadata,team),count=(a:RobotAgent)=>robots.filter(r=>{const x=robotAgent(metadata,team,r.slot);return providerOf(x)===providerOf(a)&&(x?.model||'')===(a.model||'');}).length;
  return <div className={`li-team ${team}`}>
    <div className="li-slash"/><div className="li-slash two"/>
    <div className="li-team-word">{team==='red'?'RED':'BLUE'}</div>
    <div className="li-team-body">
      <div className="li-team-crest"><TeamCrest metadata={metadata} team={team} size={250}/></div>
      <div><span className="li-kicker">{TEAM_LABEL[team]} · {metadata?MODE_LABELS[metadata.teams[team].mode]:''} · {robots.length} 台机器人</span><h2>{shownName(metadata,team)}</h2>
        <div className="li-team-agents">{agents.length?agents.map((a,i)=><span key={i} style={{'--i':i,'--brand':PROVIDERS[providerOf(a)].color} as CSSProperties}><AgentLogo provider={providerOf(a)} size={34}/><b>{agentLabel(a)}</b>{agents.length>1&&<small>×{count(a)}</small>}</span>):<span><b>未标注策略来源</b></span>}</div></div>
    </div>
    <div className="li-team-strip">{robots.map((r,i)=><span key={r.id} style={{'--i':i} as CSSProperties}>{images[`${r.model_asset}|${team}`]&&<img src={images[`${r.model_asset}|${team}`]} alt=""/>}<b>{r.slot}</b></span>)}</div>
  </div>;
}

function Opening({frame,metadata,standings,free}:{frame:Frame;metadata:Metadata|null;standings:Standing[];free:boolean}){
  const count=(t:TeamId)=>frame.robots.filter(r=>r.team===t).length;
  return <div className="li-open">
    <div className="li-open-bg red"/><div className="li-open-bg blue"/><div className="li-open-grid"/>
    <svg className="li-open-bolt" viewBox="0 0 1920 1080" preserveAspectRatio="none" aria-hidden><polyline points="960,0 900,300 1010,420 930,640 1040,760 960,1080"/></svg>
    <div className="li-open-title"><span>RMUC {frameSeason(frame)} · ROBOT STRATEGY LEAGUE</span><h1>{free?'自由对战':'RM 对战'}</h1><small>{free?`${count('red')} V ${count('blue')} · 阵容由 Agent 决定`:`标准 ${count('red')} V ${count('blue')} · 镜像阵容`}</small></div>
    {TEAMS.map(team=>{const s=record(standings,metadata,team),agents=teamAgents(metadata,team);return <div key={team} className={`li-open-team ${team}`}>
      <TeamCrest metadata={metadata} team={team} size={210}/>
      <h2>{shownName(metadata,team)}</h2>
      <p>{agents.length===1?agentLabel(agents[0]):agents.length>1?`${agents.length} 个 Agent 联合`:metadata?MODE_LABELS[metadata.teams[team].mode]:''}</p>
      <div className="li-open-rate">{s&&s.games?<><b>{Math.round(s.wins/s.games*100)}<i>%</i></b><span>Elo {Math.round(s.rating)} · {s.wins}胜 {s.losses}负 {s.draws}平</span></>:<><b className="new">NEW</b><span>首次登场</span></>}</div>
    </div>;})}
    <div className="li-open-vs">VS</div>
  </div>;
}

function Faceoff({frame,metadata,images,progress}:{frame:Frame;metadata:Metadata|null;images:Record<string,string>;progress:number}){
  return <div className="li-face">
    <div className="li-face-shade"/>
    {TEAMS.map(team=>{const robots=frame.robots.filter(r=>r.team===team).sort((a,b)=>a.slot-b.slot);return <div key={team} className={`li-face-team ${team}`}>
      <div className="li-face-head"><TeamCrest metadata={metadata} team={team} size={96}/><div><span>{TEAM_LABEL[team]}</span><h3>{shownName(metadata,team)}</h3></div></div>
      <div className={`li-face-grid n${Math.min(4,Math.ceil(robots.length/4))}`}>{robots.map((r,i)=>{const a=robotAgent(metadata,team,r.slot);return <div key={r.id} className="li-face-bot" style={{'--i':i} as CSSProperties}>
        <span className="li-face-art">{images[`${r.model_asset}|${team}`]&&<img src={images[`${r.model_asset}|${team}`]} alt=""/>}</span>
        <span className="li-face-agent" title={agentLabel(a)}><AgentLogo provider={providerOf(a)} size={22}/></span><b>{r.slot}</b><small>{ROLE_NAMES[r.role]}</small></div>;})}</div>
    </div>;})}
    <div className="li-face-vs">VS</div>
    <div className="li-face-check"><ul>{CHECKS.map((c,i)=><li key={c} className={progress>(i+1)/(CHECKS.length+1.5)?'ok':''}>{c}</li>)}</ul><strong className={progress>.82?'ready':''}>{progress>.82?'自检完成 · READY':'裁判系统自检中'}</strong></div>
  </div>;
}

// Stat-bar ceilings for a robot shot: the whole lineup and the public catalog, so a bar compares this
// chassis with the rest of the field instead of being scaled to itself.
export function robotShotRanges(frame:Frame,models?:Record<string,RobotHardware>){
  const list=Object.values(models||{}) as RobotHardware[];
  const max=(f:(m:RobotHardware)=>number,floor:number)=>Math.max(floor,...list.map(f),...frame.robots.map(r=>f(hardware(frame,r,models)||({} as RobotHardware))||0));
  return {hp:Math.max(1,...frame.robots.map(r=>r.max_hp||0),...list.map(m=>m.initial_stats?.hp||0)),power:max(m=>m.initial_stats?.power_w||0,1),heat:max(m=>m.initial_stats?.max_heat||0,1),damage:max(m=>m.initial_stats?.damage||0,1),speed:max(m=>m.speed_reference_mps||0,1),mass:max(m=>m.mass_kg||0,1)};
}

// Chassis choice reuses the lineup intro's robot shot verbatim — the flash, the sweep, the reticle,
// the animated stat bars, the chassis chips, the agent card and the lineup pips — so hovering a
// chassis in the picker reads exactly like its cut in the pre-match sequence.
export function RobotPickShot({frame,metadata,r,models,index=0,count=1}:{frame:Frame;metadata:Metadata|null;r:Robot;models?:Record<string,RobotHardware>;index?:number;count?:number}){
  const ranges=useMemo(()=>robotShotRanges(frame,models),[frame,models]);
  return <Stage className="cer-lineup pick-shot">
    <div className="li-bar top"/><div className="li-bar bottom"/>
    <div key={r.id} className="li-cut" style={{'--len':'9s'} as CSSProperties}>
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
  const ranges=useMemo(()=>{const list=Object.values(models||{}) as RobotHardware[];const max=(f:(m:RobotHardware)=>number,floor:number)=>Math.max(floor,...list.map(f),...frame.robots.map(r=>f(hardware(frame,r,models)||({} as RobotHardware))||0));
    return {hp:Math.max(1,...frame.robots.map(r=>r.max_hp||0),...list.map(m=>m.initial_stats?.hp||0)),power:max(m=>m.initial_stats?.power_w||0,1),heat:max(m=>m.initial_stats?.max_heat||0,1),damage:max(m=>m.initial_stats?.damage||0,1),speed:max(m=>m.speed_reference_mps||0,1),mass:max(m=>m.mass_kg||0,1)};},[models,frame]);
  const last=useRef('');
  useEffect(()=>{if(at&&at.cut.key!==last.current){last.current=at.cut.key;if(!paused)onCut(at.cut);}},[at?.cut.key,paused,onCut]);// eslint-disable-line react-hooks/exhaustive-deps
  if(!at)return null;
  const s=at.cut.segment,robot=s.kind==='robot'?frame.robots.find(r=>r.id===s.id):undefined,rawPlan='team' in s?teamPlan(metadata,s.team):null,plan=rawPlan&&'team' in s?fieldPlan(rawPlan,frame.robots.filter(r=>r.team===s.team),free):null;
  const arenaPass=s.kind==='open'&&at.progress<.31;
  const formation=s.kind==='team'&&at.progress>.5;
  return <Stage className={`cer-lineup ${paused?'paused':''} ${s.kind} ${formation?'formation':''}`}>
    {'team' in s&&<><div className="li-bar top"/><div className="li-bar bottom"/></>}
    <div key={at.cut.key} className="li-cut" style={{'--len':`${at.length}s`} as CSSProperties}>
      {s.kind!=='robot'&&s.kind!=='tactics'&&<div className="li-show-burn" aria-hidden/>}
      {arenaPass&&<div className="li-arena-pass">
        <div><small>RMUC {frameSeason(frame)}　/　ARENA-1</small><strong>{free?'自由对战':'机甲对抗赛'}</strong>
          <span>红方 {frame.robots.filter(r=>r.team==='red').length} 台　×　蓝方 {frame.robots.filter(r=>r.team==='blue').length} 台</span></div>
      </div>}
      {s.kind==='open'&&!arenaPass&&<Opening frame={frame} metadata={metadata} standings={standings} free={free}/>}
      {s.kind==='team'&&formation&&<div className={`li-field-banner ${s.team}`}>
        <span>{s.team==='red'?'RED':'BLUE'}　/　{TEAM_LABEL[s.team]}阵容</span><strong>{shownName(metadata,s.team)}</strong>
      </div>}
      {s.kind==='team'&&<TeamCard frame={frame} metadata={metadata} team={s.team} images={images}/>}
      {s.kind==='tactics'&&plan&&<TacticsCard frame={frame} metadata={metadata} team={s.team} plan={plan} progress={at.progress} free={free}/>}
      {s.kind==='robot'&&robot&&<RobotShot unit={robotUnit(plan,robot.id)} frame={frame} metadata={metadata} r={robot} index={s.index} count={s.count} length={at.length} progress={at.progress} ranges={ranges} models={models}/>}
      {s.kind==='faceoff'&&<Faceoff frame={frame} metadata={metadata} images={images} progress={at.progress}/>}
    </div>
    <div className="li-bug"><i/>{replay?'REPLAY':'LIVE'} · 赛前自检<b>{Math.ceil(remaining)}s</b></div>
    <div className="li-progress">{cuts.map(c=><i key={c.key} className={`${c.segment.kind} ${'team' in c.segment?c.segment.team:''} ${c.end<=elapsed?'done':c.key===at.cut.key?'now':''}`} style={{flexGrow:c.end-c.start}}/>)}</div>
    <button className="cer-skip" onClick={onSkip}>跳过</button>
  </Stage>;
}
