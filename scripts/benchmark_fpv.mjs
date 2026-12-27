// Run with bun scripts/benchmark_fpv.mjs. This measures CPU sight geometry only, independent of WebGL.
import assert from 'node:assert/strict';
import {lockTarget,sightBlocked} from '../frontend/src/aiming.ts';
import rules from '../config/rules.json';

const arena=rules.maps.rmuc2027;
const rays=Array.from({length:4000},(_,i)=>[
  [1+i*7.9%24,1+i*2.53%13,.3+(i%20)/10],
  [2+i*3.33%22,2+i*1.49%10,.4+i%6*.25],
]);
const shooter={x:5,y:7.5,z:1.7,team:'red',alive:true,role:'infantry',muzzle_height_m:.5};
const targets=Array.from({length:5},(_,i)=>({
  ...shooter,team:'blue',slot:i+1,x:13+Math.sin(i)*2.5,y:6.5+i*.5,id:'blue-'+(i+1),
  armor_center_z_m:.4,chassis_size_m:[.54,.54],quaternion:[0,0,0,1],
}));
const elapsed=[];
for(let k=0;k<7;k++){
  const start=performance.now();
  let blocked=0;
  for(const [a,b] of rays)blocked+=Number(sightBlocked(arena,a,b));
  const split=performance.now();
  let total=0;
  for(let i=0;i<200;i++){
    const lock=lockTarget(shooter,targets,arena,{yaw:i*.002,pitch:0},{});
    if(lock)total+=lock.distance;
  }
  elapsed.push([split-start,performance.now()-split]);
  // Cross-check the original unculled implementation on this map.
  assert.equal(blocked,488);
  assert.equal(total.toFixed(4),'1353.8362');
}
const median=col=>elapsed.map(t=>t[col]).sort((a,b)=>a-b)[3].toFixed(2);
console.log('Median of seven runs, RMUC 2027');
console.log('4,000 sight lines (ms)',median(0));
console.log('200 locks against five targets (ms)',median(1));
