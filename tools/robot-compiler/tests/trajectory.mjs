// Compare complete frames, not a tolerance on final positions. Optionally pass
// a pre-migration native executable and wasm to verify a source migration.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {openMatch} from '../../../deploy/edge/match.mjs';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const binary = process.env.RMUC_SIM_BINARY || root + 'simulation/target/release/rmuc-sim' +
  (process.platform === 'win32' ? '.exe' : '');
const wasm = readFileSync(process.env.RMUC_TEST_WASM ||
  root + 'deploy/edge/engine/target/wasm32-unknown-unknown/release/arena_web.wasm');
const [oldBinary,oldWasm] = process.argv.slice(2);
const baseline = oldWasm && readFileSync(oldWasm);
if (baseline) assert.ok(wasm.length <= baseline.length, 'web engine grew');
const rules = JSON.parse(readFileSync(root+'config/rules.json'));
const covered = new Set();

function simulate(exe, init, actions) {
  const requests = [{op:'init',...init},...actions.map(commands => ({op:'step',static:false,commands}))];
  const result = spawnSync(exe, [], {encoding:'utf8', maxBuffer:128*1024*1024,
    input:requests.map(r=>JSON.stringify(r)).join('\n')+'\n'});
  assert.equal(result.status,0,result.error?.message || result.stderr);
  const frames = result.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(frames.length,requests.length);
  return frames;
}
function run(season, models, ticks) {
  const roster = models.map((model,i)=>({slot:i+8,model}));
  const init={seed:147,duration:420,map:'rmuc'+season,lineups:{red:roster,blue:roster}};
  const actions=Array.from({length:ticks},(_,i)=>{
    const cmds=Object.fromEntries(roster.map(({slot,model})=>{
      const d=rules.robot_designs[model];
      const order={move:[0.5,i%11/20],heading:0.2,aim:0.5,pitch:0.1,fire:i%3===1,power:100};
      if(d.leg_type) Object.assign(order,{leg_height:0.25,jump:i===15});
      if(d.arm) order.arm={joints:[0.15,0.38,0.275,0.2,-0.04,0.12,0.5]};
      if(d.arm2) order.arm2={joints:[-0.4,0.29,0.25,0,-0.14,0.02,1]};
      if(d.transform_allowed) order.transform=true;
      if(d.drone_count) order.drones={1:{launch:true}};
      return [slot,order];
    }));
    return {red:cmds,blue:cmds};
  });
  const frames=simulate(binary,init,actions);
  const old=oldBinary && simulate(oldBinary,init,actions);
  const vm=season===2027 && openMatch(wasm);
  const previous=season===2027 && baseline && openMatch(baseline);
  for(const [tick,frame] of frames.entries()) {
    const label=season+' '+models+' tick '+tick;
    assert.equal(frame.tick,tick,label+': '+(frame.error||'missing tick'));
    const step=call=>JSON.parse(tick===0?call(0,init):call(1,actions[tick-1]));
    if (vm) assert.deepEqual(step(vm),frame,'native vs web '+label);
    if (previous) assert.deepEqual(step(previous),old[tick],'baseline native vs web '+label);
    // The source hash identifies a different build. All other fields,
    // including rules_hash, payload poses, telemetry and events must agree.
    if (old) assert.deepEqual({...old[tick],engine_hash:frame.engine_hash},frame,'legacy vs new '+label);
  }
  console.log(season,models.join(','),frames.length,'frames OK');
  models.forEach(id=>covered.add(String(id)));
}
run(2027,[4,305,2712],60);
for(const group of [[3,7,301,302,303],[304,2711,2713,2731,2732],[2771,2772,2761],[2762],[2763]])run(2027,group,16);
for(const group of [[1,2,6],[101,102,103,201,601],[202,203,602]])run(2026,group,16);
assert.deepEqual(covered,new Set(Object.keys(rules.robot_designs)));
