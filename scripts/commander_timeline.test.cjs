const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
const scope={exports:{}};
vm.runInNewContext(ts.transpileModule(fs.readFileSync('frontend/src/commanderTimeline.ts','utf8'),
  {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,scope);
const {commanderAt,commandViews,taskLabel,dutyName}=scope.exports;
const applied=(tick,plan,duty)=>({tick,type:'applied',basis_tick:tick-2,plan,orders:{3:duty,4:'auto',7:'auto'},assignments:{3:duty,4:'home',7:'attack'}});
const tasks=(tick,duty)=>({tick,type:'tasks',assignments:{1:'assembly',3:duty,4:'home',6:'ram_outpost',7:'attack'}});
const record={model:'model-a',events:[
  tasks(0,'outpost'),{tick:0,type:'requested',trigger:'opening'},applied(2,'守住高地','outpost'),
  {tick:20,type:'requested',trigger:'base_incursion'},tasks(22,'relief'),applied(22,'回防基地','relief'),
  {tick:26,type:'expired',reason:'base_protection_changed'},tasks(26,'support'),
  {tick:30,type:'requested',trigger:'periodic'},{tick:32,type:'failed',error:'http_401'},
]};
test('commander follows the replay cursor without reading future orders',()=>{
  const at=tick=>commanderAt(record,'red',tick);
  assert.equal(at(22).history.length,2);
  assert.equal(at(22).summary,'回防基地');
  assert.equal(at(22).tasks[3],'relief');
  assert.equal(at(0).history.length,0);
  assert.equal(at(0).pending,true);
  assert.equal(at(2).history.length,1);
  assert.equal(at(2).tasks[6],'ram_outpost');
  assert.equal(at(20).pending,true);
  assert.equal(at(20).summary,'守住高地');
  assert.equal(at(20).trigger,'敌方突入基地');
  assert.equal(at(26).active,undefined);
  assert.equal(at(26).tasks[3],'support');
  assert.equal(at(32).status,'脚本接管');
  assert.equal(at(32).summary,'密钥无效');
});
test('legacy CLI assignments, expired requests and missing commander records',()=>{
  const old={model:'model-b',events:[applied(10,'旧回放','home'),{tick:20,type:'stale',reason:'age'},{tick:22,type:'expired'}]};
  assert.equal(commanderAt(old,'blue',15).tasks[3],'home');
  assert.equal(commanderAt(old,'blue',20).summary,'旧回放');
  assert.equal(commanderAt(old,'blue',22).tasks[3],undefined);
  assert.equal(commanderAt(undefined,'red',100),undefined);
  assert.equal(commanderAt({model:'unknown',events:null},'red',100),undefined);
  assert.equal(dutyName('constructor'),'脚本控制');
});
test('human pilots only see their own commander, and override the underlying task',()=>{
  const both={commanders:{red:record,blue:record}};
  const frame={tick:22},r={id:'red-3',slot:3,role:'infantry',alive:true};
  assert.equal(Object.keys(commandViews(both,frame,'')).length,2);
  const {red,blue}=commandViews(both,frame,'red');
  assert.equal(blue,undefined);
  assert.equal(taskLabel(red,r),'回防基地');
  assert.equal(taskLabel(red,r,'red-3'),'玩家接管');
  assert.equal(taskLabel(red,{...r,alive:false}),'等待复活');
  assert.equal(taskLabel(red,{...r,tipped:true}),'恢复姿态');
});
test('a replay restores the pilot at the handoff tick, then resumes the current script task',()=>{
  const events=[tasks(0,'home'),{tick:1,type:'pilots',slots:['3']},tasks(2,'raid'),{tick:3,type:'pilots',slots:[]}];
  const robot={id:'red-3',slot:3,role:'infantry',alive:true};
  const label=tick=>taskLabel(commanderAt({model:'model',events},'red',tick),robot);
  assert.equal(label(3),'侧袭基地');
  assert.equal(label(2),'玩家接管');
  assert.equal(label(0),'驻守高地');
});

const requested=(tick,trigger,strategy_revision)=>({type:'requested',tick,basis_tick:tick,trigger,strategy_revision});
const brief=(tick,revision,plan,objective,risk)=>({type:'applied',layer:'strategy',tick,basis_tick:tick-2,revision,plan,objective,risk});
const dual={
  model:'fast',plan_interval:3,max_calls:50,calls:4,applied:3,failed:0,
  events:[
    tasks(0,'home'),requested(0,'opening',null),{...applied(2,'先守住高地','home'),strategy_revision:null},
    requested(8,'strategy_updated',1),{...applied(10,'三号夺前哨','outpost'),strategy_revision:1},tasks(10,'outpost'),
    requested(30,'periodic',1),{tick:32,type:'stale',reason:'strategy_updated'},requested(32,'strategy_updated',2),
    {...applied(34,'侧翼突袭','raid'),strategy_revision:2},tasks(34,'raid'),
    {tick:60,type:'pilots',slots:['3']},{tick:80,type:'expired',reason:'lifetime'},tasks(80,'home'),
  ],
  strategy:{model:'global',plan_interval:12,max_calls:15,calls:5,applied:2,failed:1,events:[
    requested(0,'opening'),brief(6,1,'先争控制度','control','balanced'),
    requested(20,'periodic'),{tick:28,type:'stale',reason:'age'},
    requested(30,'periodic'),brief(32,2,'转攻敌方基地','siege','aggressive'),
    requested(50,'periodic'),{tick:54,type:'failed',error:'timeout'},
    requested(60,'periodic'),{tick:70,type:'cancelled'},
  ]},
};
test('dual layers seek independently without leaking future plans or final counters',()=>{
  const at=tick=>commanderAt(dual,'red',tick);
  const late=at(34);
  assert.equal(late.model,'fast');
  assert.equal(late.interval,3);
  assert.equal(late.maxCalls,50);
  assert.equal(late.strategy.model,'global');
  assert.equal(late.strategy.interval,12);
  assert.equal(late.strategy.maxCalls,15);
  assert.equal(late.strategy.history.length,2);
  assert.equal(late.history.length,3);
  assert.equal(late.revision,2);
  assert.equal(scope.exports.objectiveLabel(late.strategy.active),'攻打基地 · 激进');
  const early=at(2);
  assert.equal(early.strategy.history.length,0);
  assert.equal(early.strategy.pending,true);
  assert.equal(early.strategy.revision,undefined);
  assert.equal(early.revision,null);
  assert.equal(early.summary,'先守住高地');
  assert.equal(early.strategy.calls,undefined);
  assert.equal(early.strategy.failed,undefined);
  assert.equal(early.applied,undefined);
  assert.equal(JSON.stringify(early).includes('转攻敌方基地'),false);
  assert.equal(at(6).strategy.revision,1);
  assert.equal(at(6).strategy.history.length,1);
  assert.equal(at(10).revision,1);
});
test('strategic change and tactical replanning preserve the previous decision and its source',()=>{
  const at=tick=>commanderAt(dual,'blue',tick);
  assert.equal(at(20).strategy.pending,true);
  assert.equal(at(20).pending,false);
  assert.equal(at(28).strategy.summary,'先争控制度');
  assert.equal(at(28).strategy.pending,false);
  assert.match(at(28).strategy.notice,/回复超时/);
  const replanning=at(32);
  assert.equal(replanning.strategy.revision,2);
  assert.equal(replanning.revision,1);
  assert.equal(replanning.tasks[3],'outpost');
  assert.equal(replanning.pending,true);
  assert.equal(replanning.trigger,'战略更新');
  assert.match(replanning.notice,/已忽略/);
  const failure=at(54);
  assert.equal(failure.strategy.active,undefined);
  assert.equal(failure.strategy.notice,'模型超时');
  assert.equal(failure.strategy.status,'未生效');
  assert.equal(failure.summary,'侧翼突袭');
  assert.equal(failure.revision,2);
  assert.equal(at(70).strategy.pending,false);
  assert.equal(at(80).status,'脚本接管');
  assert.equal(at(80).tasks[3],'home');
  const views=commandViews({commanders:{red:dual,blue:dual}},{tick:60},'blue');
  assert.equal(views.red,undefined);
  assert.equal(taskLabel(views.blue,{id:'blue-3',slot:3,alive:true}),'玩家接管');
});
test('expired or malformed strategy leaves tactics usable, and old single-layer records stay single',()=>{
  const only={...dual,strategy:{...dual.strategy,events:[
    brief(2,5,'回收前哨','recover','cautious'),{tick:6,type:'expired',reason:'lifetime'},
    brief(8,6,'错误的目标','constructor','aggressive'),
  ]}};
  const view=commanderAt(only,'red',10);
  assert.equal(view.strategy.status,'已过期');
  assert.equal(view.strategy.active,undefined);
  assert.equal(view.strategy.history.length,1);
  assert.equal(scope.exports.objectiveLabel(view.strategy.history[0]),'夺回前哨 · 谨慎');
  assert.equal(view.summary,'三号夺前哨');
  assert.equal(commanderAt({...record,strategy:{model:'broken',events:null}},'red',2).strategy,undefined);
  assert.equal(commanderAt(record,'red',2).strategy,undefined);
});

const {actionDetail,actionLabel,taskSource,signalName}=scope.exports;
const robot=slot=>({id:'red-'+slot,slot,role:'infantry',alive:true});
const direct=(tick,slot,action,extra={})=>({tick,type:'applied',slot,action,basis_tick:tick-2,latency_ms:385,...extra});
const assigned=(tick,assignments)=>({tick,type:'tasks',assignments});
const done=(tick,slot,commands=1,basis_tick=0)=>({tick,type:'completed',slot,commands,basis_tick});
test('direct control can stream several operations before completion and only repeats continuous controls',()=>{
  const rec={mode:'realtime',sensor:'vision',model:'vision-model',model_slots:[1,3,4,6,7],events:[
    assigned(0,{3:'safe_stop',4:'safe_stop'}),requested(0,'opening'),
    direct(2,'3',{move:[.25,-.5],aim:Math.PI/2,pitch:-Math.PI/6,fire:true}),
    direct(2,'4',{move:[0,0],fire:true}),assigned(2,{3:'manual_model',4:'manual_model'}),
    done(6,undefined,2),{tick:8,type:'expired',slot:'3'},assigned(8,{3:'safe_stop'}),
    requested(10,'periodic'),{tick:12,basis_tick:10,type:'failed',error:'http_429'},
    {tick:14,type:'expired',slot:'4'},assigned(14,{4:'safe_stop'}),
  ]};
  const at=tick=>commanderAt(rec,'red',tick);
  assert.equal(at(2).mode,'realtime');
  assert.equal(at(2).sensor,'vision');
  assert.equal(at(2).pending,true);
  assert.equal(at(2).history.length,2);
  assert.equal(at(6).pending,false);
  assert.equal(taskLabel(at(2),robot(3)),'移动射击');
  assert.equal(taskLabel(at(3),robot(3)),'移动瞄准');
  assert.equal(taskLabel(at(3),robot(4)),'原地待命');
  assert.equal(taskSource(at(2),robot(3)),'模型');
  assert.equal(actionDetail(at(2).operations[3].action),'移动 (0.25, -0.5) · 方位 90° · 俯仰 -30°');
  assert.equal(at(8).operations[3],undefined);
  assert.equal(taskLabel(at(8),robot(3)),'安全制动');
  assert.equal(taskSource(at(8),robot(3)),'系统');
  assert.equal(at(8).operations[4].latency_ms,385);
  assert.equal(taskSource(at(12),robot(4)),'模型');
  assert.equal(at(12).notice,'服务限流');
  assert.equal(at(12).pending,false);
  assert.equal(at(14).active,undefined);
  assert.equal(at(14).status,'安全制动');
  assert.equal(at(0).history.length,0);
  assert.equal(JSON.stringify(at(0)).includes('385'),false);
});
test('the hangar shows actual drone waypoints and returns to dock',()=>{
  const route={drones:{drone1:{goto:[17,3.6,1.6]},drone2:{goto:[17,3.6,1.6]}}};
  const station={mode:'realtime',model:'air',events:[
    direct(2,'6',route),direct(8,'6',{drones:{drone1:{dock:true}}}),
  ]};
  const hangar={...robot(6),role:'aerial'};
  const label=tick=>taskLabel(commanderAt(station,'red',tick),hangar);
  assert.equal(label(4),'飞向航点');
  assert.equal(actionDetail(route),'航点 (17, 3.6, 1.6) m');
  assert.equal(label(8),'无人机返航');
  assert.equal(label(9),'无人机返航');
});
test('pending requests are matched by their observation ticks even when completions arrive out of order',()=>{
  const rec={mode:'realtime',model:'stream',events:[
    requested(0,'opening'),requested(2,'periodic'),direct(4,'3',{fire:true}),done(4,undefined,1,2),
    {tick:6,basis_tick:0,type:'failed',error:'stream_error'},
    direct(6,'7',{aim:0},{basis_tick:0}),
  ]};
  assert.equal(commanderAt(rec,'red',4).pending,true);
  const final=commanderAt(rec,'red',6);
  assert.equal(final.pending,false);
  assert.equal(final.notice,'动作流中断');
  assert.equal(final.operations[7].tick,6);
});
test('independent agents retain their own control deadline, signals, failure and pilot handoff',()=>{
  const rec={mode:'multi',model:'squad',sensor:'state',events:[
    assigned(0,{3:'safe_stop'}),assigned(0,{4:'safe_stop'}),
    {tick:0,basis_tick:0,type:'requested',slot:'3'},{tick:0,basis_tick:0,type:'requested',slot:'4'},
    direct(2,'3',{move:[1,0]},{signal:'push'}),assigned(2,{3:'manual_model'}),done(2,'3'),
    direct(4,'4',{brake:true},{signal:'help'}),assigned(4,{4:'manual_model'}),done(4,'4'),
    {tick:5,type:'pilots',slots:['4']},{tick:6,basis_tick:6,type:'requested',slot:'3',radio:[['4','help',100]]},
    {tick:6,type:'stale',slot:'3'},{tick:7,basis_tick:6,type:'failed',slot:'3',error:'timeout'},
    {tick:8,type:'pilots',slots:[]},{tick:9,type:'expired',slot:'4'},assigned(9,{4:'safe_stop'}),
    {tick:10,basis_tick:10,type:'requested',slot:'4'},{tick:12,basis_tick:10,type:'cancelled',slot:'4'},
  ]};
  const at=tick=>commanderAt(rec,'red',tick);
  assert.equal(at(2).pending,true);
  assert.equal(at(4).pending,false);
  assert.equal(at(4).tasks[3],'manual_model');
  assert.equal(at(4).tasks[4],'manual_model');
  assert.equal(signalName(at(4).operations[3].signal),'推进');
  assert.match(at(4).summary,/求援/);
  assert.equal(taskSource(at(5),robot(4)),'玩家');
  assert.equal(taskLabel(at(5),robot(4)),'玩家接管');
  assert.equal(at(5).active.slot,'3');
  assert.equal(at(6).pending,true);
  assert.equal(at(6).radio[3],'4 号求援');
  assert.equal(at(4).radio[3],undefined);
  assert.equal(at(7).issues[3],'模型超时');
  assert.equal(at(7).operations[3].tick,2);
  assert.equal(at(7).pending,false);
  assert.equal(taskSource(at(8),robot(4)),'模型');
  assert.equal(at(9).operations[4],undefined);
  assert.equal(at(9).tasks[3],'manual_model');
  assert.equal(at(10).pending,true);
  assert.equal(at(12).pending,false);
  assert.equal(at(2).operations[4],undefined);
  assert.equal(at(2).issues[3],undefined);
  assert.equal(signalName('constructor'),undefined);
  assert.equal(signalName('retreat'),'撤退');
  assert.equal(signalName('hold'),'坚守');
});
test('hybrid operations retain strategic lineage, script assignments and team privacy when seeking',()=>{
  const rec={mode:'hybrid',model:'pilot',model_slots:[3],strategy:dual.strategy,events:[
    tasks(0,'outpost'),direct(8,'3',{aim:0},{strategy_revision:1}),assigned(8,{3:'manual_model'}),
    direct(10,'4',{fire:true}),{tick:40,type:'expired',slot:'3'},assigned(40,{3:'home'}),
  ]};
  const at=tick=>commanderAt(rec,'red',tick);
  assert.equal(at(32).strategy.revision,2);
  assert.equal(at(32).revision,1);
  assert.equal(at(32).history.length,1);
  assert.equal(taskSource(at(32),robot(3)),'模型');
  assert.equal(taskSource(at(32),robot(4)),'脚本');
  assert.equal(taskLabel(at(32),robot(4)),'驻守高地');
  assert.equal(taskLabel(at(32),robot(3),'red-3'),'玩家接管');
  assert.equal(taskSource(at(40),robot(3)),'脚本');
  assert.equal(taskLabel(at(40),robot(3)),'驻守高地');
  assert.equal(at(40).strategy.active.revision,2);
  assert.equal(at(6).operations[3],undefined);
  assert.equal(at(6).strategy.history.length,1);
  assert.equal(at(6).tasks[3],'outpost');
  assert.equal(commandViews({commanders:{red:rec}},{tick:32},'blue').red,undefined);
  assert.equal(actionLabel({move:[null,0],aim:NaN,fire:false}),'原地待命');
});

test('practice is per side, replay exposes only the experience carried into battle before the finish',()=>{
  const learning={phase:'practice',practice_seconds:30,practice_max_calls:20,persistent_memory:true,
    elapsed:15,calls:8,applied:16,review_calls:0,loaded:1,saved:0,lessons:['保护前哨']};
  const red={mode:'realtime',model:'fast',events:[],learning};
  const blue={mode:'multi',model:'fast',events:[],learning:{...learning,phase:'ready'}};
  const metadata={commanders:{red,blue}};
  const active=commandViews(metadata,{tick:0,status:'ready'},'');
  assert.equal(scope.exports.practicing(active),true);
  assert.equal(active.red.learning.elapsed,15);
  assert.equal(active.red.history.length,0);
  assert.equal(scope.exports.practicing(commandViews(metadata,{tick:0},'blue')),false);
  learning.phase='review';
  assert.equal(scope.exports.practicing(commandViews(metadata,{tick:0},'')),true);
  Object.assign(learning,{phase:'done',saved:4,review_calls:2,post_match:['注意弹量'],warning:'赛后复盘失败'});
  const early=commandViews(metadata,{tick:1,status:'running'},'');
  assert.equal(scope.exports.practicing(early),false);
  assert.equal(early.red.learning.lessons[0],'保护前哨');
  assert.equal(early.red.learning.phase,'ready');
  assert.equal(early.red.learning.saved,0);
  assert.equal(early.red.learning.review_calls,0);
  assert.equal(early.red.learning.warning,undefined);
  assert.equal(early.red.learning.post_match,undefined);
  const end=commandViews(metadata,{tick:100,status:'finished'},'');
  assert.equal(end.red.learning.saved,4);
  assert.equal(end.red.learning.post_match[0],'注意弹量');
  assert.equal(end.red.learning.warning,'赛后复盘失败');
  assert.equal(commanderAt({...red,learning:{}},'red',10).learning,undefined);
  assert.equal(commanderAt({...red,learning:undefined},'red',10).learning,undefined);
});
