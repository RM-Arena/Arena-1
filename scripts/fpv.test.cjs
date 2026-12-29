const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const React=require('react'),{renderToStaticMarkup}=require('react-dom/server');
const THREE=require(path.join(path.dirname(require.resolve('three')),'three.module.js'));

// Run the actual React components and Three buffers without starting a WebGL context.
const modules=new Map();
function load(name){
  if(name==='three')return THREE;
  if(name.endsWith('.css')||name==='@react-three/fiber')return {};
  if(!name.startsWith('./'))return require(name);
  if(modules.has(name))return modules.get(name);
  const file=path.resolve(__dirname,'../frontend/src',name);
  let source=fs.readFileSync(fs.existsSync(file+'.tsx')?file+'.tsx':file+'.ts','utf8');
  if(name==='./effects')source+='\nexport {FxWorld,LIGHTS};';
  const context={exports:{},require:load,performance};
  const options={module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,jsx:ts.JsxEmit.ReactJSX};
  vm.runInNewContext(ts.transpileModule(source,{compilerOptions:options}).outputText,context);
  modules.set(name,context.exports);
  return context.exports;
}

const {PlayerCockpit}=load('./pilot');
const pilot={id:'red-2',team:'red',slot:2,role:'infantry',hp:80,max_hp:100,alive:true,ammo:35,
  heat:0,max_heat:100,x:2,y:3,z:0,vx:0,vy:0,aim:0,heading:0,pitch:0,last_raw_zones:[]};
const frame={arena:{name:'rmuc2027',zones:[],width:28,height:15},robots:[pilot,{...pilot,id:'blue-2',team:'blue'}],
  teams:{red:{resources:10},blue:{resources:20}},events:[],status:'running',time:10};
function cockpit(overrides){
  const noop=()=>{};
  const props={frame,active:pilot.id,view:{current:null},open:true,onOpen:noop,onEngage:noop,onRelease:noop,
    paused:false,onError:noop,onPause:noop,onFullscreen:noop,camera:'fpv',onCamera:noop,onLink:noop,...overrides};
  return renderToStaticMarkup(React.createElement(PlayerCockpit,props));
}

test('a room pilot can release their seat and use fullscreen but cannot switch robots or pause',()=>{
  const online={sendInput:()=>{},link:true,linkPending:'blue-2'};
  const output=cockpit(online);
  assert.match(output,/红方 2 号/);
  assert.match(output,/交还策略托管/);
  assert.match(output,/pilot-act-fullscreen/);
  assert.doesNotMatch(output,/pilot-act-pause|驾驶一台机器人|选择机体|镜头模式|link-confirm/);
  assert.equal(cockpit({...online,active:null}), '');
  assert.equal(cockpit({...online,active:'unknown'}),'');
  assert.match(cockpit({}),/暂停比赛/);
  assert.match(cockpit({active:null}),/驾驶一台机器人/);
});

const {FxWorld,LIGHTS}=load('./effects');
test('idle effects upload nothing and live projectiles update only their prefix in every GPU buffer',()=>{
  const fx=new FxWorld(), balls=new THREE.InstancedMesh(new THREE.SphereGeometry(),new THREE.MeshBasicMaterial(),320);
  const feed={frame:{...frame,robots:[],projectiles:[],dt:.05},previous:null};
  const attributes=[balls.instanceMatrix,...Object.values(fx.glow.geometry.attributes),
    ...Object.values(fx.sparks.geometry.attributes).filter(a=>a.isInstancedBufferAttribute)];
  const versions=()=>attributes.map(a=>a.version);
  const before=versions();
  fx.step(.016,feed,1,balls);
  assert.deepEqual(versions(),before);
  const ball={id:1,x:2,y:3,z:.4,vx:9,vy:0,vz:0,radius:.017};
  feed.frame.projectiles=[ball,{...ball,id:2}];
  fx.step(.016,feed,1,balls);
  assert.equal(balls.count,2);
  assert.equal(fx.sparks.geometry.instanceCount,2);
  assert.equal(fx.glow.geometry.drawRange.count,2);
  for(const a of attributes)assert.deepEqual(a.updateRanges,[{start:0,count:2*a.itemSize}]);
  feed.frame.projectiles=[ball];
  fx.step(.016,feed,1,balls);
  for(const a of attributes)assert.deepEqual(a.updateRanges,[{start:0,count:a.itemSize}]);
  const active=versions();
  feed.frame.projectiles=[];
  fx.step(.016,feed,1,balls);
  assert.equal(balls.count+fx.sparks.geometry.instanceCount+fx.glow.geometry.drawRange.count,0);
  assert.deepEqual(versions(),active);
  balls.dispose();balls.geometry.dispose();balls.material.dispose();
});

test('simultaneous muzzle glints share the same light pool without displacing a blast',()=>{
  const fx=new FxWorld(),lights=Array.from({length:LIGHTS},()=>new THREE.PointLight());
  const at=new THREE.Vector3(1,2,3),dir=new THREE.Vector3(1,0,0);
  fx.light(at,'#ff5500',20,.5);
  for(let n=0;n<10;n++)fx.muzzle(at,dir,false);
  fx.writeLights(lights,.016);
  assert.equal(lights.length,3);
  assert.equal(fx.glow.items.length,10);
  assert.ok(lights[0].intensity>10 && lights[1].intensity>0);
  fx.writeLights(lights,.1);
  assert.ok(lights[0].intensity>0);
  assert.equal(lights[1].intensity,0);
  fx.writeLights(lights,.5);
  assert.ok(lights.every(l=>l.intensity===0));
});

test('a blast throws tapered sparks and ragged flame while tracers keep their width',()=>{
  const fx=new FxWorld(),at=new THREE.Vector3(1,.4,2);
  const feed={frame:{...frame,robots:[],dt:.05,projectiles:[{id:1,x:2,y:3,z:.4,vx:9,vy:0,vz:0,radius:.017}]},previous:null};
  fx.explode(at,'red');
  assert.ok(fx.glow.items.some(s=>s.seed>1)&&fx.glow.items.some(s=>s.seed<=1));
  assert.equal(fx.rings.length,0);
  assert.ok(fx.debris.length>=12&&fx.debris.every(c=>c.s<.09));
  fx.step(.016,feed,1);
  const width=fx.sparks.geometry.attributes.aWidth;
  assert.ok(Math.abs(width.getX(0)-.022)<1e-6,'tracer');
  assert.ok(fx.sparks.geometry.instanceCount>50);
  for(let i=1;i<fx.sparks.geometry.instanceCount;i++)assert.ok(width.getX(i)<0,'spark');
});

test('buyback badges follow the match clock and clear on expiry, defeat or a new replay',()=>{
  const {buybacks,isBuyback}=load('./buyback');
  const paid={type:'respawn',robot:pilot.id,tick:40,time:2,instant:true,cost:160};
  for(const e of [paid,{...paid,instant:undefined}])assert.equal(isBuyback(e),true);
  for(const e of [{...paid,type:'invalid_action'},{...paid,instant:false},{...paid,instant:undefined,cost:0}])assert.equal(isBuyback(e),false);
  const f={...frame,dt:.05,time:2.1};
  const feed={current:{frame:f,generation:'live:one',events:[paid,{...paid}]}};
  const active=buybacks(feed);
  assert.equal(active.size,1);
  assert.equal(active.get(pilot.id).cost,160);
  feed.current={...feed.current,events:[],paused:true};
  assert.equal(buybacks(feed).size,1);
  feed.current.frame={...f,time:5};
  assert.equal(buybacks(feed).size,0);
  feed.current.frame=f;feed.current.events=[paid];
  assert.equal(buybacks(feed).size,1);
  feed.current.frame={...f,time:2.15,robots:[{...pilot,alive:false}]};
  assert.equal(buybacks(feed).size,0);
  feed.current.frame=f;
  assert.equal(buybacks(feed).size,1);
  feed.current={frame:f,events:[],generation:'replay:two'};
  assert.equal(buybacks(feed).size,0);
  feed.current={frame:{...f,robots:[{...pilot,instant_revives:1,power_boost_until:6}]},events:[],generation:'replay:seek'};
  const restored=buybacks(feed).get(pilot.id);
  assert.equal(restored.start,2);
  assert.equal(restored.cost,undefined);
  feed.current={...feed.current,events:[{...paid,instant:false,cost:0}]};
  assert.equal(buybacks(feed).size,0);
});

test('the golden buyback marker moves with the robot and leaves the pilot sight clear',()=>{
  const fx=new FxWorld();
  const f={...frame,time:2.3,projectiles:[],arena:{...frame.arena,terrain:[]},robots:[pilot]};
  const feed={frame:f,previous:null};
  const eye=new THREE.Vector3(0,7,11);
  const event={type:'respawn',robot:pilot.id,instant:true,tick:40,time:2};
  fx.arena=f.arena;fx.spawn({...event,instant:false},feed,1);
  const free=fx.rings.length;fx.clear();fx.spawn(event,feed,1);
  assert.ok(fx.rings.length>free);
  fx.buyback(feed,1,pilot.id,2,eye);
  assert.ok(fx.sparks.n>20);
  const x=fx.sparks.geometry.attributes.aStart.getX(0);
  fx.sparks.commit();
  f.robots=[{...pilot,x:pilot.x+2}];
  fx.buyback(feed,1,pilot.id,2,eye);
  assert.ok(Math.abs(fx.sparks.geometry.attributes.aStart.getX(0)-x-2)<1e-5);
  fx.sparks.commit();
  fx.buyback(feed,1,pilot.id,2,new THREE.Vector3(pilot.x+2-f.arena.width/2,.45,pilot.y-f.arena.height/2));
  assert.equal(fx.sparks.n,0);
  f.time=5;fx.buyback(feed,1,pilot.id,2,eye);
  assert.equal(fx.sparks.n,0);
});
