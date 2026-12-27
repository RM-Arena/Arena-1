import assert from 'node:assert/strict';
import {readFileSync, existsSync} from 'node:fs';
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
