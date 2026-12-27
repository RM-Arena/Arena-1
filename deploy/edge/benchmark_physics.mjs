// Run the shipped match interface on a fixed 2027 trace. This includes JSON
// on both sides of the WASM boundary and excludes policies, network and rendering.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {open} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {openMatch} from './match.mjs';

const {values}=parseArgs({options:{
  trace:{type:'string'},wasm:{type:'string'},baseline:{type:'string'},'native-frames':{type:'string'},
  rounds:{type:'string',default:'3'},
}});
const rounds=Number(values.rounds);
assert(values.trace&&Number.isSafeInteger(rounds)&&rounds>0,
  'Usage: node deploy/edge/benchmark_physics.mjs --trace rmuc2027-600.json [--wasm arena.wasm] [--baseline old.wasm] [--native-frames rmuc2027.jsonl] [--rounds 3]');
const trace=readFileSync(values.trace);
const {seed=42,map='rmuc2027',duration=420,lineups,actions}=JSON.parse(trace.toString('utf8'));
assert(map==='rmuc2027'&&duration===420,'The web match uses rmuc2027 and a 420 s clock');
assert(Array.isArray(actions)&&actions.length&&lineups?.red&&lineups?.blue,'Missing lineup or actions');

// Compare decoded values so the Python JSONL writer's number formatting and key
// order are irrelevant. Walk the first mismatching path instead of dumping two frames.
function compare(native,web,path){
  if(native===web)return;
  if(native&&web&&typeof native==='object'&&typeof web==='object'&&Array.isArray(native)===Array.isArray(web)){
    for(const key of new Set([...Object.keys(native),...Object.keys(web)])){
      compare(native[key],web[key],path+'.'+key);
    }
    return;
  }
  const show=v=>Array.isArray(v)?'array':v&&typeof v==='object'?'object':JSON.stringify(v);
  throw new Error(`${path} differs: native=${show(native)}, WASM=${show(web)}`);
}
const nativeFrames=values['native-frames']
  ?(await open(values['native-frames'])).readLines()[Symbol.asyncIterator]():null;
async function checkNative(frame){
  const {value,done}=await nativeFrames.next();
  assert(!done,`Native trace ended before tick ${frame.tick}`);
  compare(JSON.parse(value),frame,'tick '+frame.tick);
}

function packagedEngine(){
  const root=new URL('dist/client/game/',import.meta.url);
  const {build}=JSON.parse(readFileSync(new URL('models.json',root),'utf8'));
  return new URL(build+'/arena.wasm',root);
}
const hash=text=>createHash('sha256').update(text).digest('hex');
function variant(name,path){
  const bytes=readFileSync(path);
  // Keep only a digest per frame so longer traces do not retain an entire replay.
  return {name,mod:new WebAssembly.Module(bytes),wasmBytes:bytes.length,wasmSha256:hash(bytes),times:[],reference:[]};
}
const engines=[];
if(values.baseline)engines.push(variant('baseline',values.baseline));
engines.push(variant('current',values.wasm??packagedEngine()));
for(let round=0;round<=rounds;round++){
  for(const engine of engines){
    engine.call=openMatch(engine.mod);
    const opening=engine.call(0,{seed,lineups});
    const first=JSON.parse(opening);
    assert.equal(first.tick,0,first.error);
    if(nativeFrames&&!round&&engine.name==='current')await checkNative(first);
    if(!round){engine.initial=first;engine.reference.push(hash(opening));}
    else assert.equal(hash(opening),engine.reference[0],'Opening state mismatch');
  }
  // Alternate which module runs first to spread scheduling noise and warm-up equally.
  const order=[...engines];
  if(round%2)order.reverse();
  for(const [index,action] of actions.entries()){
    for(const engine of order){
      const start=performance.now();
      const raw=engine.call(1,action);
      const frame=JSON.parse(raw);
      const elapsed=performance.now()-start;
      assert.equal(frame.tick,index+1,frame.error);
      if(nativeFrames&&!round&&engine.name==='current')await checkNative(frame);
      if(!round)engine.reference.push(hash(raw));
      else{
        engine.times.push(elapsed);
        assert.equal(hash(raw),engine.reference[index+1],`${engine.name} changed at tick ${index+1} in round ${round}`);
      }
    }
    order.reverse();
  }
  if(nativeFrames&&!round)assert((await nativeFrames.next()).done,'Extra native frames after the last action');
}
function report({name,wasmBytes,wasmSha256,initial,times,reference}){
  times.sort((a,b)=>a-b);
  const rounded=n=>Number(n.toFixed(4));
  const percentile=p=>rounded(times[Math.ceil(times.length*p/100)-1]);
  return {
    name,wasmBytes,wasmSha256,engineHash:initial.engine_hash,rulesHash:initial.rules_hash,
    finalDynamicSha256:reference.at(-1),overBudget:times.filter(t=>t>initial.dt*1000).length,
    stepMs:{mean:rounded(times.reduce((a,b)=>a+b,0)/times.length),p50:percentile(50),p95:percentile(95),p99:percentile(99),max:rounded(times.at(-1))},
  };
}
console.log(JSON.stringify({
  node:process.version,traceSha256:hash(trace),seed,ticks:actions.length,rounds,
  instancesPerBuild:rounds+1,nativeFramesMatched:nativeFrames?actions.length+1:undefined,results:engines.map(report),
},null,2));
