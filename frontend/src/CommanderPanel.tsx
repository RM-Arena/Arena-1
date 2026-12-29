import {ChevronRight, Compass, Radio, Timer} from 'lucide-react';
import {actionDetail, actionLabel, dutyName, modeName, objectiveLabel, signalName, taskLabel, taskSource,
  type CommandView, type LayerView} from './commanderTimeline';
import {ROLE_NAMES,type Frame,type TeamId} from './types';
import {clock} from './media';
import {TEAM_LABEL} from './matchStats';

type Props={views:Partial<Record<TeamId,CommandView>>;frame:Frame;player:string|null;
  side:TeamId;onSide:(team:TeamId)=>void;onSelect:(id:string)=>void;onSeek?:(tick:number)=>void};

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
