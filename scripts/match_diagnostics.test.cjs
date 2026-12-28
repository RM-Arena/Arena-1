const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
const scope={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync('frontend/src/matchDiagnostics.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,scope);
const {isCleanFinish,matchStatus,matchEventKey,policyErrorText,runtimeIssues,logLevel,cleanLogEntries,decisionTimingText}=scope.exports;

test('decision timing shows the original request and preserves a late worker report',()=>{
 const event={type:'policy_error',tick:43,requested_tick:42,id:'red-42',message:'decision exceeded deadline'};
 const timing={tick:42,total_ms:207,decision_ms:201,limit_ms:200,complete:true,stages_ms:{observation:6,wait:201},deadline_stage:'wait'};
 const reply={...timing,deadline_stage:'act',reply_ms:245,frame:{budget_ms:50,poll_ms:51,wait_ms:45,error_ms:220},worker:{act_ms:230,act_cpu_ms:8,decode_ms:1,encode_ms:2}};
 const original={...event,timing};
 const [entry]=cleanLogEntries([original,{...event,timing:reply}]);
 const text=decisionTimingText(entry).join(' ');
 assert.match(text,/tick 42.*200.00 ms 到期时正在执行策略/);
 assert.match(text,/主循环在 51.00 ms.*帧预算 50.00 ms.*220.00 ms 后记录错误/);
 assert.match(text,/生成观测 6.00 ms.*等待回包 201.00 ms.*245.00 ms/);
 assert.match(text,/策略用时 230.00 ms.*CPU 8.00 ms/);
 assert.equal(original.timing.deadline_stage,'wait');
 assert.equal(decisionTimingText(event).length,0);
 assert.match(decisionTimingText({type:'policy_lag',budget_s:.05,timing:{...timing,deadline_stage:'queue'}})[0],/50.00 ms.*线程排队/);
});

test('rolling snapshots keep separate decisions and new traceback lines without changing the source',()=>{
 const message='decision exceeded deadline';
 const event={type:'policy_error',team:'red',tick:100,requested_tick:96,message,logs:['trace','trace',message]};
 const next={...event,requested_tick:98,logs:[...event.logs,'new line',message]};
 const source=[event,{...event},next,{...event,team:'blue'}];
 const cleaned=cleanLogEntries(source);
 assert.deepEqual(Array.from(cleaned,e=>[e.team,e.requested_tick,e.logs]),[
   ['red',96,['trace','trace']],['red',98,['new line']],['blue',96,['trace','trace']]
 ]);
 assert.deepEqual(cleanLogEntries(cleaned),cleaned);
 assert.deepEqual(event.logs,['trace','trace',message]);
});

test('finished legacy records with policy errors are abnormal and excluded from normal finishes',()=>{
 const bad={status:'finished',result:{policy_errors:2}},good={status:'finished',result:{policy_errors:0}};
 assert.equal(isCleanFinish(bad),false);assert.equal(isCleanFinish(good),true);
 assert.equal(matchStatus(bad).label,'异常完成');assert.equal(matchStatus(bad).className,'error');assert.match(matchStatus(bad).detail,/2 次.*未计入 Elo/);
 assert.equal(matchStatus(good).label,'已完成');assert.equal(matchStatus(good).detail,'');
 assert.equal(isCleanFinish({status:'stopped',result:{policy_errors:0}}),false);
 assert.equal(matchStatus({status:'error',error:'Rust engine exited unexpectedly'}).label,'运行错误');
 assert.equal(matchStatus({status:'error',error:'Rust engine exited unexpectedly'}).detail,'Rust engine exited unexpectedly');
 assert.equal(matchStatus({status:'stopped',result:{policy_errors:1}}).detail,'策略异常 1 次');
});

test('legacy errors on the same tick preserve both teams and every independent policy',()=>{
 const base={type:'policy_error',tick:4824,message:'decision exceeded deadline'},events=[{...base,team:'red',slots:null},{...base,team:'blue',slots:null},{...base,team:'red',slots:[3]},{...base,team:'red',slots:[4]}];
 assert.equal(new Set(events.map(matchEventKey)).size,4);
 assert.equal(matchEventKey(events[0]),matchEventKey(JSON.parse(JSON.stringify(events[0]))));
 assert.equal(matchEventKey({...base,id:'policy:red:team:4824'}),'policy:red:team:4824');
});

test('timeout messages distinguish a skipped decision, repeated failure and legacy shutdown',()=>{
 const base={type:'policy_error',tick:4824,team:'red',message:'decision exceeded deadline'};
 const retry=policyErrorText({...base,disabled:false,consecutive_timeouts:1});
 assert.match(retry,/红方全队策略.*本轮跳过.*继续尝试/);assert.doesNotMatch(retry,/停用/);
 assert.match(policyErrorText({...base,disabled:true,consecutive_timeouts:3}),/已停用.*连续 3 次决策超时/);
 assert.match(policyErrorText({...base,team:'blue'}),/蓝方全队策略已停用.*决策超时/);
 assert.match(policyErrorText({...base,slots:[3],message:'broken',disabled:true}),/红方3 号策略已停用：broken/);
});

test('lag warnings remain a clean finish and are presented separately from errors',()=>{
 const record={status:'finished',result:{policy_errors:0,policy_lags:2,runtime_warnings:1}};
 assert.equal(isCleanFinish(record),true);
 assert.equal(matchStatus(record).label,'完成 · 有提醒');
 assert.match(matchStatus(record).detail,/3 条/);
 assert.equal(logLevel({type:'policy_lag'}),'warning');
 assert.equal(logLevel({type:'policy_error'}),'error');
});

test('replay notices obey playback time, clear recovered symptoms and retain disabled policies',()=>{
 const events=[{type:'runtime_warning',tick:200,time:10,robot:'red-3',kind:'tipped'},
  {type:'runtime_recovered',tick:400,time:20,robot:'red-3',kind:'tipped'},
  {type:'policy_lag',tick:500,time:25,team:'blue'},
  {type:'policy_error',tick:600,time:30,team:'red',disabled:true}];
 assert.equal(runtimeIssues(events,9).count,0);
 assert.equal(runtimeIssues(events,10).active.length,1);
 assert.equal(runtimeIssues(events,20).active.length,0);
 assert.equal(runtimeIssues(events,26).active[0].type,'policy_lag');
 const later=runtimeIssues(events,60);
 assert.equal(later.active.length,1);assert.equal(later.active[0].type,'policy_error');
 assert.equal(later.count,3);
});

test('quiet guards collapse to a log link while disabled policies stay visible',()=>{
 const React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
 const view={exports:{},require:name=>name==='./matchDiagnostics'?scope.exports:name.startsWith('.')?{}:require(name)};
 vm.runInNewContext(ts.transpileModule(fs.readFileSync('frontend/src/MatchLogs.tsx','utf8'),{
   compilerOptions:{jsx:ts.JsxEmit.ReactJSX,module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
 }).outputText,view);
 const warn={type:'runtime_warning',tick:600,time:30,robot:'blue-1',kind:'idle',message:'驻守中'};
 const render=(time,event=warn)=>renderToStaticMarkup(React.createElement(view.exports.RuntimeNotice,{
   time,events:[event],onLogs:()=>{}
 }));
 assert.equal(render(29),'');
 assert.match(render(31),/驻守中/);
 assert.doesNotMatch(render(160),/驻守中/);
 assert.match(render(160),/查看日志/);
 assert.match(render(160,{type:'policy_error',tick:600,team:'blue',disabled:true}),/已停用/);
});
