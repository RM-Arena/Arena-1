const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
const scope={exports:{}};vm.runInNewContext(ts.transpileModule(fs.readFileSync('frontend/src/matchDiagnostics.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,scope);
const {isCleanFinish,matchStatus,matchEventKey,policyErrorText,runtimeIssues,logLevel,cleanLogEntries}=scope.exports;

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
