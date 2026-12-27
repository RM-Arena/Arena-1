const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const source=fs.readFileSync(path.join(__dirname,'../frontend/src/world.ts'),'utf8');
const compiled=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}});
// `world.ts` only needs a vector for its screen-space helpers; the camera easing is pure maths.
class Vector3{set(x,y,z){this.x=x;this.y=y;this.z=z;return this;}copy(v){return this.set(v.x,v.y,v.z);}clone(){const v=new Vector3();return v.copy(this);}}
const context={exports:{},require:(id)=>{
  if(id==='three')return {Vector3};
  if(id==='./types')return {};
  throw new Error(`unexpected import ${id}`);
}};
vm.runInNewContext(compiled.outputText,context);
const {dampFactor,displayRate,displayBudget,liveFeed,sampleFeed,feedAlpha,robotWorld}=context.exports;

const apply=(rate,dt,steps,from=0,to=1)=>{
  let value=from;
  for(let i=0;i<steps;i++)value+=(to-value)*dampFactor(rate,dt);
  return value;
};

test('the same wall-clock time closes the same gap at any frame rate',()=>{
  for(const hz of [60,90,120,144,240]){
    const value=apply(6,1/hz,hz);
    // One second at any refresh leaves the camera within a hair of the target.
    assert.ok(Math.abs(value-1+Math.exp(-6))<1e-9,`${hz} Hz reached ${value}`);
  }
});

test('two half steps equal one full step',()=>{
  for(const rate of [3,6,9,14,30,33]){
    const full=apply(rate,1/60,1),halves=apply(rate,1/120,2);
    assert.ok(Math.abs(full-halves)<1e-12,`rate ${rate}: ${full} vs ${halves}`);
  }
});

test('a 120 Hz panel gets an 8.3 ms budget and a 60 Hz panel keeps 16.7 ms',()=>{
  assert.equal(displayRate(60),60);
  assert.equal(displayRate(59.4),60);
  assert.equal(displayRate(119.4),120);
  assert.equal(displayRate(143),144);
  assert.equal(displayRate(164),165);
  assert.ok(Math.abs(displayBudget(120)*1000-8.33)<.01);
  assert.ok(Math.abs(displayBudget(60)*1000-16.67)<.01);
});

test('a noisy refresh measurement snaps to a real panel rate, never a faster one',()=>{
  // A 60 Hz panel with stray fast frames averages ~78 Hz: it must snap to 75 Hz, not to 90+, so the
  // budget cannot be shrunk below what the display can actually present.
  assert.equal(displayRate(78),75);
  assert.equal(displayRate(62),60);
  assert.equal(displayRate(119.4),120);
  assert.equal(displayRate(100),100);
});

test('a dropped frame does not overshoot the target',()=>{
  // A 50 ms hitch must still land short of the target, never past it: the follow is a decay, not a spring.
  for(const rate of [3,9,33]){
    const value=apply(rate,.05,1);
    assert.ok(value>0&&value<1,`rate ${rate} overshot to ${value}`);
    assert.ok(value>apply(rate,1/60,1),`rate ${rate} a hitch must move further than a normal frame`);
  }
});

const packet=(tick,received=tick*50,options={})=>({
  frame:{tick,time:tick*.05,dt:.05,arena:{width:28,height:15},
    robots:[{id:'red-1',x:14+tick*.2,y:7.5,z:0,vx:4,vy:0,vz:0}]},
  received,speed:1,paused:false,events:[],generation:'live:a',...options,
});
const opening={...packet(0),previous:null,replay:false};
const pose=feed=>robotWorld(feed,feed.frame.robots[0],feedAlpha(feed),new Vector3()).x;
const close=(actual,expected)=>assert.ok(Math.abs(actual-expected)<1e-9,`${actual} vs ${expected}`);

test('20 Hz snapshots have uniform per-render displacement across every tick boundary',()=>{
  for(const hz of [60,120,240]){
    let feed=opening;
    for(let tick=1;tick<=20;tick++){
      feed=liveFeed(feed,packet(tick));
      for(let i=0;i<hz/20;i++){
        sampleFeed(feed,feed.received+i*1000/hz);
        close(pose(feed),(tick-1)*.2+i*4/hz);
      }
    }
  }
});

test('one render shares one phase and a late packet preserves the extrapolated position',()=>{
  const first=liveFeed(opening,packet(1));
  sampleFeed(first,75);
  close(feedAlpha(first),.5);
  close(pose(first),.1);
  // The packet arrives between renders. Its handover uses the arrival time, not the last paint.
  const next=packet(2,107);
  const second=liveFeed(first,next);
  assert.equal(second.frame,next.frame);
  assert.equal(second.events,next.events);
  sampleFeed(second,107);
  close(pose(second),.228);
  sampleFeed(second,110);
  assert.ok(pose(second)>.228);
  sampleFeed(second,9000);
  close(feedAlpha(second),1.18);
  const reconnect=liveFeed(second,packet(12,9010));
  assert.equal(reconnect.previous,null);
  sampleFeed(reconnect,9012);
  close(pose(reconnect),2.4);
});

test('alternating packet jitter stays smooth and a stopped robot cannot coast backwards',()=>{
  let feed=opening,prior=0;
  for(let i=0;i<120;i++){
    const t=50+i*1000/120;
    const tick=feed.frame.tick+1;
    const arrival=50*tick+(tick%2===0?5:0);
    if(t>=arrival)feed=liveFeed(feed,packet(tick,arrival));
    sampleFeed(feed,t);
    const x=pose(feed);
    if(i)assert.ok(Math.abs(x-prior-4/120)<.004,`step ${i}: ${x-prior} m`);
    prior=x;
  }
  const braking=packet(1);
  braking.frame.robots[0].vx=0;
  const stopped=liveFeed(opening,braking);
  sampleFeed(stopped,120);
  close(pose(stopped),.2);
});

test('snapshot spacing in simulation seconds defines tangents at every playback speed',()=>{
  for(const speed of [.5,1,2,4,8]){
    const dt=50/speed;
    const live=liveFeed(opening,packet(1,dt,{speed}));
    sampleFeed(live,dt*1.25);
    close(feedAlpha(live),.25);
    close(pose(live),.05);
    const replay={...packet(3,200,{speed}),previous:opening.frame,replay:true,alpha:.25};
    sampleFeed(replay,2000);
    close(pose(replay),.15);
    replay.paused=true;
    close(pose(replay),.6);
  }
});

test('paused, duplicate and replaced streams never inherit the previous interpolation clock',()=>{
  const first=liveFeed(opening,packet(1));
  const paused=liveFeed(first,packet(2,110,{paused:true}));
  sampleFeed(paused,500);
  close(pose(paused),.4);
  const resumed=liveFeed(paused,packet(2,510));
  sampleFeed(resumed,520);
  close(pose(resumed),.4);
  const faster=liveFeed(resumed,packet(3,535,{speed:2}));
  sampleFeed(faster,547.5);
  close(pose(faster),.5);
  const changed=liveFeed(faster,packet(4,560,{generation:'live:b'}));
  assert.equal(changed.previous,null);
  sampleFeed(changed,560);
  close(pose(changed),.8);
});
