import type {MatchEvent,MatchRecord} from './types';

const STATUS:Record<string,string>={finished:'已完成',running:'运行中',initializing:'初始化',stopped:'手动结束',error:'运行错误',interrupted:'中断'};

export function isCleanFinish(match:MatchRecord){
  return match.status==='finished'&&!(match.result?.policy_errors);
}

export function matchStatus(match:MatchRecord){
  const errors=match.result?.policy_errors||0;
  if(match.status==='finished'&&errors>0)return {label:'异常完成',className:'error',detail:`策略异常 ${errors} 次 · 未计入 Elo`};
  const warnings=(match.result?.policy_lags||0)+(match.result?.runtime_warnings||0);
  if(match.status==='finished'&&warnings>0)return {label:'完成 · 有提醒',className:'warning',detail:`运行提醒 ${warnings} 条 · 可查看日志`};
  return {label:STATUS[match.status]||match.status,className:match.status,detail:errors>0?`策略异常 ${errors} 次`:match.error||''};
}

// Older replay diagnostics have no id. Include team and controlled slots so two
// policies failing on the same tick remain separate events when replayed.
export function matchEventKey(event:MatchEvent){
  return event.id||JSON.stringify([event.tick,event.type,event.team,event.slots,event.robot,event.target,event.x,event.y,event.z,event.message,event.reason,event.kind,event.requested_tick]);
}

// Legacy local replays can include a rolling copy of the last eight errors in
// each event. Preserve genuine traceback lines, including repetitions within
// their first occurrence, without touching the original replay.
export function cleanLogEntries(source:MatchEvent[]){
  const seen=new Set<string>(), clean:MatchEvent[]=[];
  // The journal follows the immutable frame events and can include late reply timings.
  const timings=new Map(source.filter(e=>e.timing).map(e=>[matchEventKey(e),e.timing]));
  const histories=new Map<string,{messages:Set<string>;counts:Map<string,number>}>();
  for(const entry of source){
    const key=matchEventKey(entry);
    if(seen.has(key))continue;
    seen.add(key);
    const event=timings.has(key)?{...entry,timing:timings.get(key)}:entry;
    if(event.type!=='policy_error'){clean.push(event);continue;}
    const scope=JSON.stringify([event.team,event.slots??null]);
    if(!histories.has(scope))histories.set(scope,{messages:new Set(),counts:new Map()});
    const {messages,counts}=histories.get(scope)!;
    if(event.message)messages.add(event.message);
    if(!event.logs?.includes(event.message??'')){clean.push(event);continue;}
    const occurrences=new Map<string,number>();
    const logs=event.logs.filter(line=>{
      if(messages.has(line))return false;
      const count=(occurrences.get(line)??0)+1;
      occurrences.set(line,count);
      if(count<=(counts.get(line)??0))return false;
      counts.set(line,count);
      return true;
    });
    clean.push({...event,logs:logs.length?logs:undefined});
  }
  return clean;
}

const phases:Record<string,string>={
  observation:'生成观测',dispatch:'分发',queue:'线程排队',prepare:'准备请求',drain:'清理上轮回复',
  write:'写入管道',wait:'等待回包',wake:'唤醒处理线程',validate:'解析和校验',
  input:'传入观测',decode:'解析观测',act:'执行策略',encode:'编码结果',return:'回传结果',
};

export function decisionTimingText(event:MatchEvent){
  const t=event.timing;
  if(!t||!Number.isFinite(t.total_ms))return [];
  const ms=(n:number)=>n.toFixed(2)+' ms';
  const summary=[`请求 tick ${t.tick}`,`含观测共 ${ms(t.total_ms)}${t.complete?'':'（计时中）'}`];
  if(typeof t.decision_ms==='number')summary.push('决策 '+ms(t.decision_ms));
  if(t.deadline_stage&&Object.hasOwn(phases,t.deadline_stage)){
    const limit=event.budget_s!=null?event.budget_s*1000:t.limit_ms;
    summary.push(`${typeof limit==='number'?ms(limit):'时限'} 到期时正在${phases[t.deadline_stage]}`);
  }
  if(t.draining_tick!=null)summary.push(`上轮请求 tick ${t.draining_tick}`);
  const host=Object.entries(t.stages_ms??{}).filter(([k,v])=>Object.hasOwn(phases,k)&&Number.isFinite(v))
    .map(([k,v])=>phases[k]+' '+ms(v));
  if(typeof t.reply_ms==='number')host.push('回包到达于决策开始后 '+ms(t.reply_ms));
  const rows=[summary.join(' · ')];
  if(t.frame&&Number.isFinite(t.frame.poll_ms)&&Number.isFinite(t.frame.budget_ms)){
    const f=t.frame;
    rows.push(`主循环在 ${ms(f.poll_ms)} 后检查结果（帧预算 ${ms(f.budget_ms)}）`
      +(typeof f.error_ms==='number'?` · 在 ${ms(f.error_ms)} 后记录错误`:''));
  }
  rows.push(host.join(' · '));
  if(t.worker){
    const w=t.worker;
    const detail=[['传入观测',w.input_ms],['解析观测',w.decode_ms,w.decode_cpu_ms],
      ['策略用时',w.act_ms,w.act_cpu_ms],['编码结果',w.encode_ms,w.encode_cpu_ms],['回传结果',w.return_ms]] as const;
    rows.push(detail.flatMap(([k,v,cpu])=>typeof v==='number'&&Number.isFinite(v)
      ?[k+' '+ms(v)+(typeof cpu==='number'&&Number.isFinite(cpu)?`（CPU ${ms(cpu)}）`:'')]:[]).join(' · '));
  }
  return rows.filter(Boolean);
}
export function policyErrorText(event:MatchEvent){
  const team=event.team==='red'?'红方':event.team==='blue'?'蓝方':'',scope=event.slots?.length?`${event.slots.join('、')} 号策略`:'全队策略';
  const timeout=event.message==='decision exceeded deadline';
  if(event.disabled===false)return `${team}${scope}：${timeout?'决策超时':event.message||'决策异常'}，本轮跳过，后续继续尝试`;
  // Missing disabled means a legacy diagnostic, recorded when errors always
  // disabled the policy immediately.
  const reason=timeout?(event.consecutive_timeouts?`连续 ${event.consecutive_timeouts} 次决策超时`:'决策超时'):event.message||'运行异常';
  return `${team}${scope}已停用：${reason}`;
}

export function isRuntimeDiagnostic(event:MatchEvent){return ['policy_error','policy_lag','runtime_warning','runtime_recovered','match_error'].includes(event.type);}

export function diagnosticText(event:MatchEvent){
  if(event.type==='policy_error')return policyErrorText(event);
  const team=event.team==='red'?'红方':event.team==='blue'?'蓝方':'';
  if(event.type==='policy_lag')return `${team}${event.slots?.length?event.slots.join('、')+' 号':'全队'}策略本次决策未赶上仿真帧，暂停开火并短暂沿用移动指令`;
  if(event.type==='runtime_warning'||event.type==='runtime_recovered')return `${event.robot?.replace('red-','红方 ').replace('blue-','蓝方 ')} 号：${event.message}`;
  return event.message||event.reason||event.type;
}

export function logLevel(event:MatchEvent):'error'|'warning'|'info'{
  if(event.type==='policy_error'||event.type==='match_error')return 'error';
  if(['policy_lag','runtime_warning','invalid_action','ammo_refused','assembly_failed','core_overload','launcher_speed_rejected'].includes(event.type))return 'warning';
  return 'info';
}

export function runtimeIssues(events:MatchEvent[],time:number){
  const active=new Map<string,MatchEvent>();
  const history=events.filter(e=>(e.time??e.tick*.05)<=time);
  for(const event of history){
    const key=`${event.robot}:${event.kind}`;
    if(event.type==='runtime_warning')active.set(key,event);
    if(event.type==='runtime_recovered')active.delete(key);
    if(event.type==='policy_error'&&event.disabled!==false)active.set(`policy:${event.team}:${event.slots}`,event);
    if((event.type==='policy_lag'||event.type==='policy_error'&&event.disabled===false)&&time-(event.time??event.tick*.05)<8)active.set(matchEventKey(event),event);
  }
  return {active:[...active.values()],count:history.filter(e=>e.type!=='runtime_recovered').length};
}
