import type {Frame, Metadata, Robot, TeamId} from './types';

type RuntimeMode='realtime'|'multi'|'hybrid';
type Signal='push'|'hold'|'help'|'retreat';
type ModelAction={
  move?:number[]; aim?:number; pitch?:number; fire?:boolean; brake?:boolean;
  jump?:number; drones?:Record<string,{goto?:number[];dock?:boolean}>; [field:string]:unknown;
};
export type CommandEvent = {
  type:'requested'|'applied'|'completed'|'tasks'|'pilots'|'failed'|'expired'|'stale'|'cancelled';
  slots?:string[];
  slot?:string; action?:ModelAction; signal?:Signal|null; radio?:[string,Signal,number][]; commands?:number;
  tick:number; basis_tick:number; trigger?:string; reason?:string; error?:string;
  plan?:string; orders?:Record<string,string>; assignments?:Record<string,string>; latency_ms?:number;
  revision?:number; strategy_revision?:number|null;
  objective?:'balanced'|'control'|'siege'|'recover'|'defend';
  risk?:'cautious'|'balanced'|'aggressive';
};
type LayerRecord = {
  model:string; events:CommandEvent[]; plan_interval?:number; max_calls?:number;
  calls?:number; applied?:number; failed?:number;
};
export type LearningRecord = {
  phase:'waiting'|'practice'|'review'|'ready'|'saving'|'done'|'failed'|'stopped';
  practice_seconds:number; practice_max_calls:number; persistent_memory:boolean;
  elapsed:number; calls:number; applied:number; review_calls:number; loaded:number; saved:number;
  lessons:string[]; post_match?:string[]; warning?:string;
};
export type CommanderRecord = LayerRecord & {
  strategy?:LayerRecord; mode?:RuntimeMode; sensor?:'state'|'vision'; model_slots?:number[];
  learning?:LearningRecord;
};
export type LayerView = {
  model:string; status:string; summary:string; interval?:number; maxCalls?:number;
  pending:boolean; active?:CommandEvent; notice?:string; trigger?:string;
  history:CommandEvent[]; revision?:number|null;
};
export type CommandView = LayerView & {
  team:TeamId; tasks:Record<string,string>; pilots:string[]; strategy?:LayerView;
  mode?:RuntimeMode; sensor?:'state'|'vision'; modelSlots?:string[];
  learning?:LearningRecord;
  tick?:number; operations?:Record<string,CommandEvent>; issues?:Record<string,string>; radio?:Record<string,string>;
};
export function practicing(views:Partial<Record<TeamId,CommandView>>){
  return Object.values(views).some(view=>view?.learning&&['waiting','practice','review'].includes(view.learning.phase));
}

// A replay can be imported. Keep malformed or future post-match counters out of the live view.
function learningAt(record:LearningRecord|undefined,finished:boolean):LearningRecord|undefined{
  if(!record||typeof record.phase!=='string'||!Array.isArray(record.lessons))return;
  const {practice_seconds,practice_max_calls,persistent_memory,elapsed,calls,applied,review_calls,loaded,saved}=record;
  if(![practice_seconds,practice_max_calls,elapsed,calls,applied,review_calls,loaded,saved].every(Number.isFinite))return;
  const hideResult=!finished&&['done','saving','stopped'].includes(record.phase);
  return {phase:hideResult?'ready':record.phase,practice_seconds,practice_max_calls,persistent_memory,
    elapsed,calls,applied,loaded,saved:hideResult?0:saved,review_calls:hideResult?0:review_calls,
    lessons:record.lessons.filter(note=>typeof note==='string'),
    post_match:finished&&Array.isArray(record.post_match)?record.post_match.filter(note=>typeof note==='string'):undefined,
    warning:!hideResult&&typeof record.warning==='string'?record.warning:undefined};
}

const duties:Record<string,string>={
  auto:'自主决策', relief:'回防基地', retake:'收复前哨', outpost:'争夺前哨', raid:'侧袭基地',
  support:'前场支援', home:'驻守高地', attack:'前场进攻', reinforce:'增援高地',
  standby:'待命', assembly:'科技装配', service:'补给维护', artillery:'火力支援', refit:'安装发射器',
  stage_gun:'火力就位', sortie:'重型出击', guard:'驻防基地', ram_base:'突袭基地', ram_outpost:'突袭前哨', dock:'无人机返航',
  manual_model:'模型直控', safe_stop:'安全制动',
};
const modes={realtime:'端到端实时控制',multi:'多智能体协同',hybrid:'混合控制'};
const signals={push:'推进',hold:'坚守',help:'求援',retreat:'撤退'};
const triggers:Record<string,string>={
  opening:'开局部署', periodic:'定期研判', base_incursion:'敌方突入基地', base_protection_changed:'基地保护变化',
  fighter_status_changed:'战斗成员变化', control_changed:'控制点易手', base_damage:'基地受损', lifetime:'计划到期', age:'回复超时',
  strategy_updated:'战略更新', strategy_expired:'战略到期',
};
const objectives={balanced:'攻守兼顾',control:'争夺控制点',siege:'攻打基地',recover:'夺回前哨',defend:'守卫基地'};
const risks={cautious:'谨慎',balanced:'均衡',aggressive:'激进'};
const errors:Record<string,string>={
  http_401:'密钥无效',http_403:'请求遭拒',http_429:'服务限流',http_402:'额度不足',http_404:'请检查模型与地址',
  network:'服务连接失败',timeout:'模型超时',invalid_response:'回复格式异常',invalid_plan:'计划格式异常',
  invalid_orders:'指令无效', invalid_strategy:'战略无效', sensitive_response:'回复含敏感信息',
  invalid_action:'操作无效',invalid_signal:'信号无效',duplicate_slot:'机位重复',
  empty_stream:'未收到操作',stream_error:'动作流中断',
};
function lookup(names:Record<string,string>, key:unknown){
  return typeof key==='string'&&Object.hasOwn(names,key)?names[key]:undefined;
}
export const dutyName=(duty:unknown)=>lookup(duties,duty)??'脚本控制';
export const triggerName=(reason:unknown)=>lookup(triggers,reason)??'局势变化';
export const modeName=(mode:unknown)=>lookup(modes,mode);
export const signalName=(signal:unknown)=>lookup(signals,signal);

function vector(v?:number[]){
  return Array.isArray(v)&&v.length>=2&&v.length<=3&&v.every(Number.isFinite)?v:undefined;
}
function droneOrder(action:ModelAction){
  // The direct controller sends the same waypoint to all hangar drones.
  return Object.values(action.drones??{})[0];
}
// Only report the submitted controls. A trigger pull does not prove a hit.
export function actionLabel(action:ModelAction){
  const moving=!action.brake&&vector(action.move)?.some(v=>Math.abs(v)>.001);
  if(action.fire===true)return moving?'移动射击':'定点射击';
  if(action.revive)return '请求复活';
  if(action.buy_ammo)return '购买弹药';
  if(action.remote_heal)return '远程回血';
  if(action.install_launcher)return '安装发射器';
  if(action.pick_unit)return '拾取部件';
  if(action.assembly||action.assembly_core||action.arm)return '机械臂作业';
  if(droneOrder(action)?.dock)return '无人机返航';
  if(vector(droneOrder(action)?.goto))return '飞向航点';
  if(action.jump)return '跳跃';
  if(action.brake)return '制动';
  if(Number.isFinite(action.aim)||Number.isFinite(action.pitch))return moving?'移动瞄准':'调整瞄准';
  return moving?'移动':'原地待命';
}
export function actionDetail(action:ModelAction){
  const move=vector(action.move),waypoint=vector(droneOrder(action)?.goto);
  const coords=(v:number[])=>'('+v.map(n=>Number(n.toFixed(2))).join(', ')+')';
  const angle=(v:number)=>Math.round(v*180/Math.PI)+'°';
  return [
    waypoint&&'航点 '+coords(waypoint)+' m',
    move&&'移动 '+coords(move),
    typeof action.aim==='number'&&Number.isFinite(action.aim)&&'方位 '+angle(action.aim),
    typeof action.pitch==='number'&&Number.isFinite(action.pitch)&&'俯仰 '+angle(action.pitch),
  ].filter(Boolean).join(' · ');
}
export function objectiveLabel(e:CommandEvent){
  return [lookup(objectives,e.objective),lookup(risks,e.risk)].filter(Boolean).join(' · ');
}
function validBrief(e:CommandEvent){
  return Number.isSafeInteger(e.revision)&&(e.revision??0)>0&&lookup(objectives,e.objective)&&lookup(risks,e.risk);
}
export function taskLabel(view:CommandView,r:Robot,player?:string|null){
  if(player===r.id||view.pilots.includes(String(r.slot)))return '玩家接管';
  if(r.red_card)return '已罚下';
  if(!r.alive&&r.role!=='aerial')return '等待复活';
  if(r.tipped)return '恢复姿态';
  const operation=view.operations?.[String(r.slot)];
  if(operation?.action){
    const a=operation.action;
    if(operation.tick===view.tick)return actionLabel(a);
    // Mirror realtime._CONTINUOUS; a historical trigger pull never repeats.
    return actionLabel({move:a.move,aim:a.aim,pitch:a.pitch,brake:a.brake,drones:a.drones,pick_unit:a.pick_unit,install_launcher:a.install_launcher});
  }
  return dutyName(view.tasks[String(r.slot)]);
}
export function taskSource(view:CommandView,r:Robot,player?:string|null){
  const slot=String(r.slot);
  if(player===r.id||view.pilots.includes(slot))return '玩家';
  if(r.red_card||r.tipped||(!r.alive&&r.role!=='aerial'))return view.mode?'系统':'脚本';
  if(view.mode){
    if(view.operations?.[slot]||view.tasks[slot]==='manual_model')return '模型';
    return view.mode==='hybrid'?'脚本':'系统';
  }
  const order=view.active?.orders?.[slot];
  return r.alive&&order&&order!=='auto'?'LLM':'脚本';
}

// Resolve each layer independently. Aggregate counters in a replay include
// future decisions, so derive the entire visible state from events at the cursor.
function layerAt(record:LayerRecord|undefined,tick:number,strategic:boolean){
  if(typeof record?.model!=='string'||!Array.isArray(record.events))return;
  let active:CommandEvent|undefined, pending=false, notice:string|undefined, trigger:string|undefined;
  let requestedRevision:number|null|undefined, expired=false;
  let tasks:Record<string,string>|undefined;
  let pilots:string[]=[];
  const history:CommandEvent[]=[];
  for(const e of record.events){
    if(!e||!Number.isInteger(e.tick)||e.tick<0||e.tick>tick)continue;
    switch(e.type){
      case 'pilots':
        if(Array.isArray(e.slots))pilots=e.slots;
        break;
      case 'tasks':
        if(e.assignments)tasks=e.assignments;
        break;
      case 'requested':
        pending=true;trigger=triggerName(e.trigger);
        requestedRevision=e.strategy_revision;
        break;
      case 'applied':
        if(typeof e.plan!=='string')break;
        if(strategic?!validBrief(e):!e.orders)break;
        active=e;pending=false;notice=undefined;expired=false;history.push(e);
        break;
      case 'expired':
        active=undefined;notice=triggerName(e.reason);expired=true;
        break;
      case 'failed':
        active=undefined;pending=false;expired=false;notice=lookup(errors,e.error)??'规划失败';
        break;
      case 'stale':
        pending=false;notice=triggerName(e.reason)+'，已忽略过时计划';
        break;
      case 'cancelled':
        pending=false;
        break;
    }
  }
  const idle=strategic?(expired?'已过期':notice?'未生效':'待命'):'脚本接管';
  const status=pending?'研判中':active?'执行中':idle;
  const fallback=strategic?(pending?'正在制定全局目标':'战术层独立部署')
    :(pending?'Astra 正在执行原有分工':notice||'Astra 自主分配任务');
  // A new strategic objective never retroactively changes an accepted tactic.
  const revision=strategic?active?.revision:active?active.strategy_revision:pending?requestedRevision:undefined;
  return {model:record.model,interval:record.plan_interval,maxCalls:record.max_calls,
    status,summary:active?.plan||fallback,pending,active,notice,trigger,history,revision,
    // Old CLI replays carry assignments only on applied events.
    tasks:tasks??active?.assignments??active?.orders??{},pilots};
}

function runtimeAt(record:CommanderRecord,team:TeamId,tick:number):CommandView{
  const validSlot=(value:unknown):value is string=>typeof value==='string'&&/^[1-9]\d*$/.test(value);
  const modelSlots=Array.isArray(record.model_slots)?record.model_slots.map(String).filter(validSlot):[];
  const tasks:Record<string,string>={},issues:Record<string,string>={},radio:Record<string,string>={};
  const activeSlots=new Map<string,CommandEvent>(),pending=new Set<string>();
  const history:CommandEvent[]=[];
  let pilots:string[]=[],notice:string|undefined;
  for(const e of record.events){
    if(!e||!Number.isInteger(e.tick)||e.tick<0||e.tick>tick)continue;
    if(e.type==='pilots'){
      if(Array.isArray(e.slots))pilots=e.slots.map(String);
      continue;
    }
    if(e.type==='tasks'){
      // Distributed controllers may update just one slot at a time.
      for(const [id,duty] of Object.entries(e.assignments??{})){
        if(validSlot(id)&&typeof duty==='string')tasks[id]=duty;
      }
      continue;
    }
    const slot=e.slot;
    if(slot!=null&&!validSlot(slot))continue;
    // A team can have two simultaneous streams returning out of order.
    const request=(slot??'team')+':'+e.basis_tick;
    switch(e.type){
      case 'requested': {
        pending.add(request);
        if(slot&&record.mode==='multi'&&Array.isArray(e.radio)){
          const last=e.radio.at(-1);
          if(last&&Array.isArray(last)&&validSlot(last[0])&&signalName(last[1]))radio[slot]=last[0]+' 号'+signalName(last[1]);
          else delete radio[slot];
        }
        break;
      }
      case 'applied':
        if(!slot||!e.action||typeof e.action!=='object'||Array.isArray(e.action))break;
        if(modelSlots.length&&!modelSlots.includes(slot))break;
        // Map order is the latest operation per robot in chronological order.
        activeSlots.delete(slot);
        activeSlots.set(slot,e);
        history.push(e);
        delete issues[slot];
        break;
      case 'expired':
        if(slot){
          activeSlots.delete(slot);
          if(tasks[slot]==='manual_model')delete tasks[slot];
          issues[slot]='操作已过期';
        }
        break;
      case 'failed':
      case 'stale': {
        // A missed request doesn't invalidate an earlier lease. Only an
        // explicit expiration ends it, independently for each slot.
        if(e.type==='failed')pending.delete(request);
        const message=e.type==='failed'?lookup(errors,e.error)??'模型请求失败':'已忽略过时操作';
        if(slot)issues[slot]=message;
        else notice=message;
        break;
      }
      case 'completed':
        if(slot)delete issues[slot];
        else notice=undefined;
        pending.delete(request);
        break;
      case 'cancelled':
        pending.delete(request);
        break;
    }
  }
  const active=Array.from(activeSlots.values()).reverse().find(e=>e.slot&&!pilots.includes(e.slot));
  const signal=signalName(active?.signal);
  const fallback=record.mode==='hybrid'?'脚本接管':'安全制动';
  const status=pending.size?'推理中':active?'直控中':fallback;
  const summary=active?.action?['最近操作',active.slot+' 号'+actionLabel(active.action),signal].filter(Boolean).join(' · ')
    :notice||(pending.size?'等待模型操作':record.mode==='hybrid'?'Astra 自主分配任务':'暂无有效操作');
  return {team,tick,model:record.model,mode:record.mode,sensor:record.sensor,modelSlots,
    interval:record.plan_interval,maxCalls:record.max_calls,status,summary,active,pending:pending.size>0,
    revision:active?.strategy_revision,notice,issues,radio,operations:Object.fromEntries(activeSlots),history,tasks,pilots};
}
export function commanderAt(record:CommanderRecord|undefined,team:TeamId,tick:number,finished=false):CommandView|undefined{
  if(record&&modeName(record.mode)&&typeof record.model==='string'&&Array.isArray(record.events)){
    const view=runtimeAt(record,team,tick);
    view.learning=learningAt(record.learning,finished);
    view.strategy=layerAt(record.strategy,tick,true);
    return view;
  }
  const tactics=layerAt(record,tick,false);
  if(!tactics)return;
  return {...tactics,team,strategy:layerAt(record?.strategy,tick,true)};
}
export function commandViews(metadata:Metadata|null, frame:Frame|null|undefined,pilot:TeamId|''){
  const result:Partial<Record<TeamId,CommandView>>={};
  if(metadata?.commanders&&frame){
    for(const team of ['red','blue'] as const){
      if(pilot&&pilot!==team)continue;
      const view=commanderAt(metadata.commanders[team],team,frame.tick,frame.status==='finished');
      if(view)result[team]=view;
    }
  }
  return result;
}
