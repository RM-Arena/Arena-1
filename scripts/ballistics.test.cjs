const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const rules=require('../config/rules.json'),designs=rules.robot_designs;
const load=file=>{
  const context={exports:{}};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname,'../frontend/src',file),'utf8'),{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,
  }}).outputText,context);
  return context.exports;
};
const {BASE_ASSETS,MAX_DISTANCE,STEP,ballRadius,disperse,envelope,fly,gunOf,station}=load('ballistics.ts');
const {coneCoverage}=load('spreadPreview.ts');
const guns={
  '2027/17':gunOf(designs[2732],17),'2027/42':gunOf(designs[2711],42),
  '2026/17':gunOf(designs[4],17),'2026/42':gunOf(designs[1],42),
};
const targets={'2026':designs[3],'2027':designs[2731]};
const near=(actual,expected,tolerance,message)=>
  assert.ok(Math.abs(actual-expected)<=tolerance,`${message??''} ${actual} vs ${expected}`);

test('flight matches projectiles recorded from the Rust engine',()=>{
  // Match.step snapshots with zero spread: position and velocity, then the position 8 and 16 ticks later.
  const shots=[
    [17,[4.4767262858536325,8.858355585928622,0.9968243091580384,22.55467144264944,5.778032399955679e-07,7.747485717822752],
      [12.743847215874062,8.85835579771487,3.0932140682765263],[19.819779132636462,8.858355978985362,3.4245602545869063]],
    [42,[2.519043207209088,6.038320596656887,1.063604565042084,11.21103395754361,5.787705704432592e-06,3.603216202680712],
      [6.9114012516102745,6.03832286421542,1.7007639028250723],[11.131540025541723,6.038325042865609,0.7733870377051708]],
  ];
  for(const [caliber,[x,y,z,...v],...later] of shots){
    const speed=Math.hypot(...v),gun={caliber,speed,interval:1,pivot:z,reach:0,maxPitch:1};
    const far={center:[500,0,0],normal:[-1,0,0],up:[0,0,1],width:0.1,height:0.1};
    const {path:track}=fly(gun,0,v.map(n=>n/speed),far);
    later.forEach((expected,i)=>{
      const p=track[(i+1)*8*6]; // 8 ticks of six 120 Hz steps
      [p[0]+x,p[1]+y,p[2]].forEach((n,k)=>near(n,expected[k],1e-9));
    });
  }
  assert.equal(STEP*6,0.05);
});

test('constants follow the shipped rules',()=>{
  for(const [season,rulebook] of [['2026',rules.rulebook],['2027',rules.rulebook_2027]]){
    for(const caliber of [17,42]) near(ballRadius(caliber)*2,rulebook.projectiles[caliber+'mm'].diameter_m,1e-12);
    assert.equal(BASE_ASSETS[season],rules.maps['rmuc'+season].structure_assets.base);
  }
  assert.equal(guns['2026/17'].speed,rules.specs.infantry.projectile_speed);
  assert.equal(guns['2026/42'].speed,rules.specs.hero.projectile_speed);
  assert.equal(guns['2027/42'].speed,designs[2711].muzzle_speed_mps);
});

test('an undispersed shot strikes the plate centre at every reachable distance',()=>{
  for(const [name,gun] of Object.entries(guns)) for(const target of [targets[name.slice(0,4)],null]) for(let d=1;d<=MAX_DISTANCE;d++){
    const place=station(gun,target,d);
    assert.ok(place.distance<=d);
    const {impact}=fly(gun,place.pitch,disperse(place.pitch,0,0,0),place.plate);
    assert.equal(impact.kind,'plate',`${name} ${d} m`);
    impact.point.forEach((n,k)=>near(n,place.plate.center[k],0.002,`${name} ${d} m`));
  }
});

test('a target beyond the arc is moved to the farthest metre in reach',()=>{
  const reach=Object.fromEntries(Object.entries(guns).map(([name,gun])=>[name,station(gun,null,MAX_DISTANCE).distance]));
  assert.equal(reach['2026/17'],30);
  assert.equal(reach['2027/17'],30);
  assert.ok(reach['2026/42']<reach['2027/42']&&reach['2027/42']<30);
  for(const name of ['2026/42','2027/42']) assert.equal(station(guns[name],null,reach[name]).distance,reach[name]);
});

test('the stated hit rate agrees with thousands of simulated shots',()=>{
  const count=2500,golden=Math.PI*(3-Math.sqrt(5));
  for(const [name,distance,degrees] of [['2027/17',15,0.3],['2027/17',28,0.3],['2027/42',18,0.3],['2026/17',5,1.5],['2026/42',12,0.6]]){
    const gun=guns[name],{pitch,plate,window}=station(gun,targets[name.slice(0,4)],distance);
    let hits=0;
    for(let i=0;i<count;i++)
      if(fly(gun,pitch,disperse(pitch,degrees,(i+0.5)/count,i*golden),plate).impact.kind==='plate')hits++;
    near(coneCoverage(degrees,window),hits/count,0.006,name);
  }
});

test('marks on the plate stay inside the drawn outline',()=>{
  const place=station(guns['2027/42'],null,20),{gun,pitch,plate}=place,count=400;
  const flat=p=>[p[1],[0,1,2].reduce((sum,k)=>sum+(p[k]-plate.center[k])*plate.up[k],0)];
  const rim=envelope(place,0.3,180).map(track=>flat(track.at(-1)));
  for(let i=0;i<count;i++){
    const {impact}=fly(gun,pitch,disperse(pitch,0.3,(i+0.5)/count,i*2.4),plate);
    if(impact.kind!=='plate')continue;
    const [x,y]=flat(impact.point),angle=Math.atan2(y,x);
    const edge=rim.reduce((a,b)=>Math.abs(Math.atan2(b[1],b[0])-angle)<Math.abs(Math.atan2(a[1],a[0])-angle)?b:a);
    assert.ok(Math.hypot(x,y)<=Math.hypot(...edge)*1.03);
  }
});

test('a miss stops at the first solid part of the target, and otherwise at the backstop or floor',()=>{
  const gun=guns['2027/17'],{pitch,plate}=station(gun,targets['2027'],10);
  const wide=disperse(pitch,2,1,0),clear=fly(gun,pitch,wide,plate);
  assert.ok(['wall','floor'].includes(clear.impact.kind));
  const point=[plate.center[0]+0.1,0.3,0.2],normal=[-1,0,0];
  const blocked=fly(gun,pitch,wide,plate,()=>({point,normal}));
  assert.equal(blocked.impact.kind,'body');
  assert.deepEqual(blocked.path.at(-1),point);
  assert.ok(blocked.seconds<=clear.seconds);
  assert.equal(fly(gun,pitch,disperse(pitch,0,0,0),plate,()=>{throw Error('hits need no mesh test');}).impact.kind,'plate');
});
