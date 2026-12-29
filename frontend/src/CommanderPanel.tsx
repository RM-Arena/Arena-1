import {ChevronRight, Compass, Pause, Play, Radio, Square, Timer} from 'lucide-react';
import {actionDetail, actionLabel, dutyName, modeName, objectiveLabel, signalName, taskLabel, taskSource,
  type CommandView, type LayerView} from './commanderTimeline';
import {ROLE_NAMES,type Frame,type TeamId} from './types';
import {clock} from './media';
import {TEAM_LABEL} from './matchStats';

type Props={views:Partial<Record<TeamId,CommandView>>;frame:Frame;player:string|null;
  side:TeamId;onSide:(team:TeamId)=>void;onSelect:(id:string)=>void;onSeek?:(tick:number)=>void};

export function PracticeProgress({views,paused,fullscreen,control}: Pick<Props,'views'>&{
  paused:boolean; fullscreen:boolean; control:(command:'pause'|'stop')=>void;
}){
  const teams=[views.red,views.blue].filter((view):view is CommandView=>!!view?.learning);
  const reviewing=teams.some(view=>view.learning?.phase==='review')&&teams.every(view=>view.learning?.phase!=='practice');
  return <aside className="cmd-practice" aria-label="赛前练习" data-no-record="">
    <div className="cmd-progress">
      <header><Timer size={21}/><h2>{reviewing?'练习复盘':'赛前练习'}</h2>
        {paused&&<strong>已暂停</strong>}</header>
      {teams.map(({team,model,learning})=>{
        if(!learning)return null;
        const {phase,elapsed,practice_seconds:seconds,calls,practice_max_calls:limit,applied,loaded,warning}=learning;
        const pending=phase==='waiting'||phase==='practice'||phase==='review';
        const stage=phase==='review'?'复盘中':phase==='waiting'?'准备中':phase==='practice'?'对练中'
          :phase==='failed'?'练习失败':phase==='stopped'?'已停止':'已就绪';
        return <section key={team} className={team} data-phase={phase}>
          <div><b>{TEAM_LABEL[team]}</b><span title={model}>{model}</span>
            <strong className={pending&&!paused?'cmd-pending':''}>{stage}</strong>
            {seconds>0&&<time className="num">{clock(Math.floor(elapsed))} / {clock(seconds)}</time>}</div>
          {seconds>0&&<progress aria-label={TEAM_LABEL[team]+'练习进度'} max={seconds} value={elapsed}/>}
          <div className="cmd-training-stats">
            {seconds>0&&<><span>练习调用 {calls} / {limit}</span><span>已执行 {applied} 个动作</span></>}
            {learning.persistent_memory&&<span>载入 {loaded} 条经验</span>}
            {learning.review_calls>0&&<span>复盘调用 {learning.review_calls} 次</span>}
          </div>
          {warning&&<small>{warning}</small>}
        </section>;
      })}
      <p>各队独立对练，陪练为 Astra。额度用尽或基地被毁时练习会提前结束。复盘后，正式比赛从零开始计时。</p>
      {fullscreen&&<footer>
        <button onClick={()=>control('pause')}>{paused?<Play size={14}/>:<Pause size={14}/>}{paused?'继续':'暂停'}</button>
        <button onClick={()=>control('stop')}><Square size={14}/>结束比赛</button>
      </footer>}
    </div>
  </aside>;
}

function Lessons({view}:{view:CommandView}){
  const info=view.learning;
  if(!info)return null;
  return <details className="cmd-lessons">
    <summary>赛前经验 · {info.lessons.length} 条
      <span>{info.phase==='saving'?'赛后复盘中':info.persistent_memory?'跨局记忆':'仅本局'}</span>
    </summary>
    {info.practice_seconds>0&&<p>练习 {clock(Math.floor(info.elapsed))} · 调用 {info.calls} 次 · 已执行 {info.applied} 个动作</p>}
    {info.persistent_memory&&<p>载入 {info.loaded} 条经验{info.phase==='done'&&` · 已保存 ${info.saved} 条`}</p>}
    {info.warning&&<small>{info.warning}</small>}
    {!!info.lessons.length&&<ul>{info.lessons.map((note,index)=><li key={index}>{note}</li>)}</ul>}
    {!!info.post_match?.length&&<>
      <p>赛后复盘 · {info.post_match.length} 条</p>
      <ul>{info.post_match.map((note,index)=><li key={index}>{note}</li>)}</ul>
    </>}
  </details>;
}

export function CommanderPanel({views,frame,player,side,onSide,onSelect,onSeek}:Props){
  const stamp=(tick:number)=>clock(Math.floor(tick*frame.dt))+'.'+Math.floor(tick*frame.dt*10)%10;
  const view=views[side]??views.red??views.blue;
  if(!view)return null;
  const {team,mode,strategy}=view;

  const decision=(layer:LayerView,strategic=false)=>{
    const {model,status,summary,pending,trigger,active,notice,revision,interval,maxCalls}=layer;
    const Icon=strategic?Compass:Radio;
    const direct=mode&&!strategic;
    const heading=direct?modeName(mode):!strategy?TEAM_LABEL[team]+'指挥官':strategic?'全局战略':'本轮战术';
    const source=strategic?'':revision===strategy?.revision?'依据':'沿用';
    const label=strategic&&active?objectiveLabel(active):trigger;
    return <>
      <div className="cmd-identity"><Icon size={17}/><strong className={direct?'cmd-mode':undefined}>{heading}</strong>
        {strategy&&<span className="cmd-revision">
          {Number.isSafeInteger(revision)?source+'第 '+revision+' 版':revision===null?'独立研判':''}
        </span>}
        <span className={'cmd-status'+(pending?' cmd-pending':'')}>{status}</span></div>
      <div className="cmd-source"><span className="cmd-model" title={model}>{model}</span>
        {(strategy||direct)&&Number.isFinite(interval)&&<span className="cmd-cadence"
          title={Number.isInteger(maxCalls)?'每局最多调用 '+maxCalls+' 次':undefined}>{mode==='multi'?'单机':''}每 {interval} 秒</span>}
      </div>
      <div className="cmd-plan">
        <div>{direct?<span><span className="cmd-sensor">{view.sensor==='vision'?'战术画面':'紧凑状态'}</span>
          {mode==='hybrid'&&!!view.modelSlots?.length&&<> · 直控 {view.modelSlots.join('、')} 号</>}</span>
          :<span className={strategic?'cmd-objective':undefined}>{label||(strategic?'全局目标':'战术部署')}</span>}
          {active&&<span className="num">{stamp(active.tick)}{Number.isFinite(active.latency_ms)&&<> · {active.latency_ms} ms</>}</span>}</div>
        <p>{summary}</p>
        {notice&&summary!==notice&&<small>{notice}</small>}
      </div>
    </>;
  };
  const history=(layer:LayerView,strategic=false)=>{
    if(!layer.history.length)return null;
    const direct=mode&&!strategic;
    return <div className={'cmd-archive '+(strategic?'cmd-strategy-history':'cmd-history')}>
      <h3><Timer size={15}/>{direct?'最近操作':!strategy?'最近决策':strategic?'战略记录':'战术记录'}{onSeek&&<small>点击跳转</small>}</h3>
      {layer.history.slice(direct?-10:-5).reverse().map(e=>{
        const revision=strategic?e.revision:e.strategy_revision;
        const signal=signalName(e.signal);
        const key=[e.tick,e.slot,e.basis_tick].join('-');
        const content=<><time className="num">{stamp(e.tick)}
          {strategy&&Number.isSafeInteger(revision)&&<small>战略 {revision}</small>}</time>
          {direct&&e.action?<span>{e.slot} 号 · {actionLabel(e.action)}
            {signal&&<span className="cmd-signal">发出{signal}</span>}
            <small>{[actionDetail(e.action),Number.isFinite(e.latency_ms)&&e.latency_ms+' ms'].filter(Boolean).join(' · ')}</small>
          </span>:<span>{e.plan}<small>{strategic?objectiveLabel(e):['3','4','7'].map(k=>k+' '+dutyName(e.orders?.[k])).join(' · ')}</small></span>}</>;
        return onSeek?<button key={key} data-slot={e.slot} onClick={()=>onSeek(e.tick)}>{content}</button>
          :<div key={key} data-slot={e.slot}>{content}</div>;
      })}
    </div>;
  };

  return <>
    {views.red&&views.blue&&<div className="cmd-switch seg" role="group" aria-label="查看指挥官">
      {(['red','blue'] as const).map(t=><button className={`bars ${t}`} key={t}
        aria-pressed={t===team} onClick={()=>onSide(t)}>{TEAM_LABEL[t]}</button>)}
    </div>}
    <section key={team} data-mode={mode} className={`cmd-team ${team}${strategy?' cmd-dual':''}`} aria-label={TEAM_LABEL[team]+'指挥官'}>
      {strategy&&<div className="cmd-strategy">{decision(strategy,true)}</div>}
      {mode?<div className="cmd-runtime">{decision(view)}</div>
        :strategy?<div className="cmd-tactics">{decision(view)}</div>:decision(view)}
      <Lessons view={view}/>
      <div className="cmd-list">{frame.robots.filter(r=>r.team===team).sort((a,b)=>a.slot-b.slot).map(r=>{
        const slot=String(r.slot),source=taskSource(view,r,player),mission=taskLabel(view,r,player);
        const event=source==='模型'?view.operations?.[slot]:undefined;
        const detail=event?.action&&actionDetail(event.action),signal=signalName(event?.signal);
        const issue=source!=='玩家'&&view.issues?.[slot];
        const received=source!=='玩家'&&view.radio?.[slot];
        return <button key={r.id} data-slot={slot} title={'跟随'+TEAM_LABEL[team]+r.slot+'号'} onClick={()=>onSelect(r.id)}>
          <b className="num">{r.slot}</b><span>{ROLE_NAMES[r.role]}</span>
          <strong className="cmd-action">{mission}</strong>
          <small className={'cmd-origin'+(source==='LLM'||source==='模型'?' cmd-directed':'')}>{source}</small><ChevronRight size={14}/>
          {(event||issue||received)&&<span className="cmd-operation">
            {detail&&<span>{detail}</span>}
            {signal&&<span className="cmd-signal">发出{signal}</span>}
            {received&&<span className="cmd-radio">收到 {received}</span>}
            {Number.isFinite(event?.latency_ms)&&<span className="cmd-latency num">{event?.latency_ms} ms</span>}
            {issue&&<span className="cmd-issue">{issue}</span>}
          </span>}
        </button>;
      })}</div>
      {history(view)}
      {strategy&&history(strategy,true)}
    </section>
  </>;
}
