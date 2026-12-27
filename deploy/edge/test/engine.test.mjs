import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {readFileSync, existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {openMatch,seedMatch} from '../match.mjs';

const root=new URL('../dist/client/game/',import.meta.url);
const metadata=new URL('models.json',root);
const skip=existsSync(metadata)?false:'Build the web edition to run its WebAssembly physics tests';
function build(){
  const {build,initial}=JSON.parse(readFileSync(metadata,'utf8'));
  const bytes=readFileSync(new URL(build+'/arena.wasm',root));
  return {bytes,initial};
}

// A comparison between two WASM instances alone cannot detect platform
// differences in the principal axes of a compound mass. Use non-default
// spawns on both sides, including independently moving single and twin arms.
const native=process.env.RMUC_SIM_BINARY??fileURLToPath(new URL(
  '../../../simulation/target/release/rmuc-sim'+(process.platform==='win32'?'.exe':''),import.meta.url));
test('articulated and serial drives match desktop at mirrored free-battle spawns',{
  skip:skip||(!existsSync(native)&&'Build the desktop simulator to check cross-platform determinism'),
},()=>{
  const models=[2711,2712,2713,305,2772];
  const roster=models.map((model,i)=>({slot:i+8,model}));
  const seed=147,lineups={red:roster,blue:roster};
  const arm={joints:[.15,.38,.275,.2,-.04,.12,.5]};
  const arm2={joints:[-.4,.29,.25,0,-.14,.02,1]};
  const walk={move:[.55,0],leg_height:.25};
  const commands={8:{arm},9:{arm,arm2},10:{arm},11:walk,12:walk};
  const actions=[{},...Array(12).fill({red:commands,blue:commands})];
  const requests=[{op:'init',map:'rmuc2027',seed,duration:420,lineups},
    ...actions.map(commands=>({op:'step',static:false,commands}))];
  const result=spawnSync(native,[],{encoding:'utf8',maxBuffer:8*1024*1024,
    input:requests.map(r=>JSON.stringify(r)).join('\n')+'\n'});
  assert.equal(result.status,0,result.error?.message||result.stderr);
  const frames=result.stdout.trim().split('\n').map(JSON.parse);
  assert.equal(frames.length,requests.length);
  const call=openMatch(build().bytes);
  for(const [i,desktop] of frames.entries()){
    const web=JSON.parse(i===0?call(0,{seed,lineups}):call(1,actions[i-1]));
    assert.equal(web.tick,i);
    assert.deepEqual(web,desktop,'native/WASM divergence at tick '+i);
  }
});
test('every aircraft can clear the hangar in the web engine',{skip},()=>{
  const {bytes,initial}=build();
  for(const model of [2761,2762,2763]){
    const call=openMatch(bytes);
    const initialFrame=JSON.parse(call(0,seedMatch(initial.map(s=>s.slot===4?{...s,model}:s),31)));
    const order={red:{},blue:{}};
    for(const bot of initialFrame.robots.filter(r=>r.role==='aerial')){
      order[bot.team][bot.slot]={drones:Object.fromEntries(bot.drones.map(d=>[d.index,{launch:true}]))};
    }
    for(let i=0;i<25;i++)call(2,order);
    const frame=JSON.parse(call(3));
    const pilots=frame.robots.filter(r=>r.role==='aerial');
    assert.equal(pilots.length,2);
    for(const drone of pilots.flatMap(r=>r.drones)){
      assert(drone.z>drone.dock[2]+.20,model+' '+drone.id+' failed to lift clear');
    }
  }
});
test('physics and visibility repeat exactly in two independent engines',{skip},()=>{
  const {bytes,initial}=build(),a=openMatch(bytes),b=openMatch(bytes);
  const start=seedMatch(initial,7335);
  assert.equal(a(0,start),b(0,start));
  for(let tick=0;tick<200;tick++){
    const commands={red:{2:{move:[-1,0],aim:0,fire:true,power:180}},
                    blue:{2:{move:[1,0],aim:Math.PI,fire:true,power:180}}};
    const full=a(1,commands);
    b(2,commands);
    if(tick%20===19){
      assert.equal(full,b(3));
      assert.equal(a(4),b(4));
      assert.equal(a(5),b(5));
      const f=JSON.parse(full);
      for(const r of f.robots)assert(r.x>0&&r.x<28&&r.y>0&&r.y<15&&r.z>-.3);
    }
  }
  assert.notEqual(a(4),a(5));
});
