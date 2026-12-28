const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
function compile(name,imports={}){
 const source=fs.readFileSync(path.join(__dirname,'../frontend/src/'+name+'.ts'),'utf8');
 const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
 const scope={exports:{},require:n=>{if(!(n in imports))throw new Error('Unexpected import '+n);return imports[n];},Math,Set,Map};vm.runInNewContext(code,scope);return scope.exports;
}
const intro=compile('intro'),agents=compile('agents'),tactics=compile('tactics');
const robots=(red,blue)=>[...Array.from({length:red},(_,i)=>({id:'red-'+(i+1),team:'red',slot:i+1})),...Array.from({length:blue},(_,i)=>({id:'blue-'+(i+1),team:'blue',slot:i+1}))];

test('walk-on gestures are reversible, role-specific and never change a match snapshot',()=>{
 const robot=Object.freeze({id:'red-3',team:'red',slot:3,role:'infantry',x:3,y:6,radius:.34});
 const shot={kind:'robot',id:robot.id,team:'red',index:1,count:5};
 const pose=(progress,role=robot.role)=>intro.introMotion(shot,progress,11,{...robot,role});
 for(const role of ['heavy','engineer','infantry','hero','sentry','aerial']){
  for(const progress of [0,1])assert.ok(Object.values(pose(progress,role)).every(x=>x===0));
  assert.ok(pose(.22,role).yaw*pose(.72,role).yaw<0);
 }
 assert.ok(pose(.4).advance>.12);
 assert.ok(pose(.4,'hero').elevation>pose(.4).elevation);
 assert.equal(pose(.4,'aerial').advance,0);
 assert.ok(pose(.4,'aerial').hover>0);
 assert.ok(Math.abs(pose(.25,'sentry').yaw)>Math.abs(pose(.25).yaw));
 assert.equal(intro.introMotion({...shot,id:'red-4'},.4,11,robot),null);
 assert.equal(intro.introMotion({kind:'team',team:'blue'},.4,11,robot),null);
 const field={arena:{width:28,height:15,obstacles:[]},robots:[robot]};
 assert.ok(intro.introRollLimit(field,robot)>.17);
 field.robots.push({...robot,x:3.78,id:'red-4'});
 assert.equal(intro.introRollLimit(field,robot),0);
});

test('arm self-check obeys joint limits, and the drones lift in sequence and return to their docks',()=>{
 const q=[1.57,.09,.22,0,0,0,0],limits=q.map(()=>[-2,2]);
 limits[1]=[0,.18];limits[6]=[0,.6];
 intro.introArm(q,{limits},1,1);
 assert.deepEqual(q,[1.57,.18,.22,0,0,.65,.6]);
 assert.ok(intro.introDrone(.21,10,1).height>intro.introDrone(.21,10,3).height);
 for(const t of [0,.5,1])assert.equal(intro.introDrone(t,20,2).height,0);
});

test('walk-ons last a full performance including for tiny decks and custom tracks',()=>{
 assert.equal(intro.introSeconds(10),157);
 assert.equal(intro.introSeconds(12),157);
 assert.equal(intro.introSeconds(2,true),255);
 assert.ok(intro.introSeconds(10,false,197.46)>197.46);
 assert.ok(intro.introSeconds(10,false,12)>156.36);
});
test('each machine gets a distinct readable cut before the faceoff, even on uneven decks',()=>{
 for(const [red,blue,free] of [[5,5,false],[6,6,false],[1,1,true],[4,1,true],[5,5,true],[20,20,true],[32,32,true]]){
  const span=intro.introSeconds(red+blue,free);
  const cuts=intro.introSchedule(robots(red,blue).reverse(),span);
  assert.deepEqual(Array.from(cuts,c=>c.segment.kind),['open','team',...Array(red).fill('robot'),'team',...Array(blue).fill('robot'),'faceoff']);
  const bots=cuts.filter(c=>c.segment.kind==='robot');
  assert.deepEqual(Array.from(bots,c=>c.segment.id),robots(red,blue).map(r=>r.id));
  for(const c of cuts)assert.ok(c.end-c.start>=5-1e-9);
  if(red+blue===10)assert.ok(bots.every(c=>c.end-c.start>=(free?20:10)));
  assert.ok(Math.abs(cuts.at(-1).end-span)<1e-8);
  assert.ok(cuts.every((c,i)=>!i||Math.abs(c.start-cuts[i-1].end)<1e-9));
 }
});
test('a whole-team plan is paid for by the robot shots and never lengthens the intro',()=>{
 const plain=(red,blue,span)=>intro.introSchedule(robots(red,blue),span),kinds=cuts=>Array.from(cuts,c=>c.segment.kind);
 for(const [red,blue,free] of [[5,5,false],[6,6,false],[1,1,true],[4,1,true],[5,5,true],[20,20,true],[32,32,true]]){
  const span=intro.introSeconds(red+blue,free);
  for(const planned of [['red'],['blue'],['red','blue']]){
   const cuts=intro.introSchedule(robots(red,blue),span,planned),shots=cuts.filter(c=>c.segment.kind==='robot');
   assert.ok(Math.abs(cuts.at(-1).end-span)<1e-8,'the walk-on still ends with the music');
   assert.ok(cuts.every((c,i)=>!i||Math.abs(c.start-cuts[i-1].end)<1e-9));
   for(const c of cuts)assert.ok(c.end-c.start>=5-1e-9,`${c.key} ${c.end-c.start}`);
   assert.deepEqual(Array.from(shots,c=>c.segment.id),robots(red,blue).map(r=>r.id));
   for(const team of ['red','blue']){
    const at=cuts.findIndex(c=>c.key==='tactics-'+team);
    if(!planned.includes(team)){assert.equal(at,-1);continue;}
    assert.equal(cuts[at-1].key,'team-'+team);assert.equal(cuts[at+1].segment.id,team+'-1');
    assert.ok(cuts[at].end-cuts[at].start>=7-1e-9);
   }
   // Up to a standard lineup every machine still gets its detail and motion inserts.
   if(red+blue<=12)for(const c of shots){
    const inserts=new Set(Array.from({length:201},(_,k)=>intro.introBeat(k/200,c.end-c.start).cut%4));
    assert.ok(inserts.has(1)&&inserts.has(2),`${c.key} ${c.end-c.start}`);
   }
  }
 }
 assert.deepEqual(kinds(intro.introSchedule(robots(5,5),157,[])),kinds(plain(5,5,157)));
 assert.deepEqual(kinds(intro.introSchedule(robots(3,0),157,['blue'])),kinds(plain(3,0,157)));
});
test('a short window can never compress a lineup below its readability floor',()=>{
 for(const n of [2,10,12,40,64]){
  const floor=intro.introMinimumSeconds(n);
  const cuts=intro.introSchedule(robots(n/2,n/2),6);
  assert.equal(floor,36+n*5);assert.equal(cuts.at(-1).end,floor);
  assert.equal(intro.introAt(cuts,floor).cut.segment.kind,'faceoff');
 }
});
test('the cut at a moment, before the start and after the end',()=>{
 const cuts=intro.introSchedule(robots(6,6),157);
 assert.equal(intro.introAt(cuts,0).cut.segment.kind,'open');
 const shot=intro.introAt(cuts,(cuts[3].start+cuts[3].end)/2);
 assert.equal(shot.cut.segment.id,'red-2');assert.ok(Math.abs(shot.progress-.5)<1e-9);
 assert.equal(intro.introAt(cuts,170).cut.segment.kind,'faceoff');assert.equal(intro.introAt(cuts,170).progress,1);
 assert.equal(intro.introAt([],1),null);
});
test('model names map to the twelve LLM makers',()=>{
 for(const [model,provider] of [['Claude Opus 5.5','anthropic'],['GPT-5','openai'],['o3-mini','openai'],['Gemini 3 Pro','google'],['Llama 4 Maverick','meta'],['Grok 4','spacexai'],['Kimi K2','moonshot'],['GLM-4.6','zai'],['MiMo-V2-Flash','xiaomi'],['DeepSeek-R2','deepseek'],['Qwen3-Coder','qwen'],['混元 T1','tencent-hy'],['Doubao Seed 1.6','bytedance-seed'],['handwritten',null]])assert.equal(agents.detectProvider(model),provider,model);
 assert.equal(agents.LLM_PROVIDERS.length,12);for(const p of agents.LLM_PROVIDERS)assert.ok(agents.PROVIDERS[p].color);
});
test('a team shows its one maker, the mixed emblem for several, and old replays none',()=>{
 const meta=(red)=>({teams:{red:{name:'r',version:'v',mode:'adaptive'},blue:{name:'b',version:'v',mode:'team',agent:{provider:'openai',model:'GPT-5'}}},agents:{red}});
 const mixed=meta({1:{provider:'anthropic',model:'Claude Opus 5.5'},2:{provider:'qwen'},3:{provider:'anthropic',model:'Claude Opus 5.5'}});
 assert.equal(agents.teamEmblem(mixed,'red'),'mixed');assert.equal(agents.teamAgents(mixed,'red').length,2);
 assert.equal(agents.robotAgent(mixed,'red',2).provider,'qwen');
 assert.equal(agents.teamEmblem(meta({1:{provider:'anthropic',model:'Claude Opus 5.5'},2:{provider:'anthropic',model:'Claude Sonnet 5.5'}}),'red'),'anthropic');
 assert.equal(agents.teamEmblem(mixed,'blue'),'openai');assert.equal(agents.robotAgent(mixed,'blue',4).model,'GPT-5');
 assert.equal(agents.teamEmblem({teams:{red:{name:'old',version:'v',mode:'team'}}},'red'),null);
});

test('presentation cuts always occupy the existing slot and preserve the walk-on length',()=>{
  const phases=length=>new Set(Array.from({length:1000},(_,k)=>intro.introBeat(k/1000,length).cut));
  assert.deepEqual([...phases(5)],[0,2]);
  assert.deepEqual([...phases(11.39)],[0,1,2,3]);
  for(const length of [5,7,11.39,20.3,106]){
    for(let i=0;i<=100;i++){
      const b=intro.introBeat(i/100,length);
      assert.ok(b.local>=0&&b.local<=1);
      assert.equal(b.cycle+b.u,i/100*Math.max(1,Math.round(length/10)));
    }
    for(const rig of ['arm','hangar','jump','sentry','hero','swerve','air','slide']){
      for(const time of [0,1]){
        assert.ok(Object.values(intro.introStunt(time,length,rig)).every(v=>v===0));
      }
    }
  }
});
test('only capable chassis perform a jump, with preload, ballistic flight and landing recovery',()=>{
  const robot=Object.freeze({role:'infantry',legs:[.24,.24]});
  const kind=intro.demoRig(robot,{capabilities:{jump:true}});
  assert.equal(kind,'jump');
  assert.notEqual(intro.demoRig(robot,{capabilities:{jump:false}}),'jump');
  const at=t=>intro.introStunt(t,11,kind);
  assert.ok(at(.55).stride<0&&at(.55).height===0);
  assert.ok(at(.669).height>.26&&at(.669).height<.27);
  assert.ok(Math.abs(at(.635).height-at(.703).height)<1e-6);
  assert.ok(at(.77).stride<0&&at(.77).height===0);
  assert.equal(at(.92).stride,0);
  assert.equal(intro.introStunt(.669,11,'arm').height,0);
  assert.ok(intro.introStunt(.64,11,'arm').lift>0);
  assert.equal(intro.introDrone(.9,11,1).height,0);
  assert.equal(intro.introDrone(.9,11,1).spread,0);
});

const unit=(name,route=[],anchor)=>({name,role:name,task:name,route,...(anchor?{anchor}:{})});
const plan=units=>({title:'t',tagline:'g',phases:[{from:0,to:60,title:'a',goal:'a',focus:'attack'},{from:60,to:420,title:'b',goal:'b',focus:'defense'}],units});
const fielded=list=>list.map(([slot,role,model])=>({id:'red-'+slot,team:'red',slot,role,model_slot:model??slot}));
test('only a whole-team strategy presents a plan, and an old replay borrows the version that played',async()=>{
 const p=plan([]),meta={teams:{red:{name:'a',version:'1',mode:'team',plan:p},blue:{name:'b',version:'1',mode:'squad',plan:p}}};
 assert.deepEqual([...tactics.plannedTeams(meta)],['red']);assert.equal(tactics.teamPlan(meta,'blue'),null);assert.equal(tactics.teamPlan(null,'red'),null);
 const old=()=>({teams:{red:{name:'a',version:'1',mode:'team'},blue:{name:'gone',version:'1',mode:'team'}}});
 const library=version=>async name=>{if(name!=='a')throw new Error('404');return {version,showcase:{...p,summary:'s'}};};
 const same=old(),other=old();
 await tactics.restorePlans(same,library('1'));await tactics.restorePlans(other,library('2'));
 assert.equal(same.teams.red.plan.tagline,'g');assert.ok(!('summary' in same.teams.red.plan));
 assert.deepEqual([...tactics.plannedTeams(same)],['red']);assert.deepEqual([...tactics.plannedTeams(other)],[]);
});
test('plan entries find their robots by slot in a match and by model or role in a free deck',()=>{
 const badges=(units,robots,free)=>Array.from(tactics.fieldPlan(plan(units.map(n=>unit(n))),robots,free).units,u=>u.name+'='+u.badge);
 const standard=fielded([[1,'heavy',2712],[3,'infantry',305],[4,'infantry',305],[6,'aerial',2763],[7,'sentry',2772]]);
 assert.deepEqual(badges(['1 号 · 2712','步兵组（3、4号）','6号空中机器人系统','7 号哨兵','出战阵容'],standard),['1 号 · 2712=1','步兵组（3、4号）=3·4','6号空中机器人系统=6','7 号哨兵=7','出战阵容=全']);
 // A 2026 team may field infantry in the seventh slot.
 assert.deepEqual(badges(['7号隧道步兵','步兵组'],fielded([[3,'infantry'],[7,'sentry']])),['7号隧道步兵=7','步兵组=3']);
 const deck=fielded([[1,'heavy',2712],[2,'infantry',305],[3,'infantry',305],[4,'sentry',2772]]);
 const free=tactics.fieldPlan(plan(['3 号 · 305','4 号 · 305','7 号哨兵','6 号机库'].map(n=>unit(n))),deck,true);
 assert.deepEqual(Array.from(free.units,u=>u.badge),['2','3','4'],'one robot each, and nobody flies the hangar');
 assert.equal(tactics.robotUnit(free,'red-3').name,'4 号 · 305');assert.equal(tactics.robotUnit(free,'red-1'),null);
});
test('the plan is read out one route at a time, then phase by phase',()=>{
 const seen=[],phases=[];
 for(let i=0;i<=1000;i++){
  const b=tactics.tacticBeat(i/1000,5,4);
  if(b.unit>=0&&seen.at(-1)!==b.unit)seen.push(b.unit);
  if(b.phase>=0&&phases.at(-1)!==b.phase)phases.push(b.phase);
  if(b.unit>=0){assert.equal(b.phase,-1);for(let k=0;k<5;k++)assert.ok(k<b.unit?b.drawn(k)===1:k>b.unit?b.drawn(k)===0:true);}
  if(b.phase>=0)for(let k=0;k<5;k++)assert.equal(b.drawn(k),1);
 }
 assert.deepEqual(seen,[0,1,2,3,4]);assert.deepEqual(phases,[0,1,2,3]);
 const bare=tactics.tacticBeat(.5,0,2);assert.equal(bare.unit,-1);assert.ok(bare.phase>=0);
});
test('routes keep to the authored line, mirror for blue, and part where they share a road',()=>{
 const {points,length}=tactics.routePath([[1,1],[9,1],[9,6]]);
 assert.deepEqual([...points[0]],[1,1]);assert.deepEqual([...points.at(-1)],[9,6]);assert.ok(length>12.4&&length<13);
 for(const [x,y] of points)assert.ok(Math.min(Math.abs(y-1),Math.abs(x-9))<.3);
 assert.equal(tactics.routePath([]).points.length,0);assert.equal(tactics.routePath([[2,2],[2,2]]).length,0);
 assert.deepEqual([...tactics.toSide([2.4,6],'red')],[2.4,6]);assert.deepEqual([...tactics.toSide([11,11.4],'blue')].map(v=>+v.toFixed(6)),[17,3.6]);
 const road=tactics.routePath([[1,1],[9,1]]).points,apart=tactics.routePath([[1,8],[9,8]]).points;
 const lanes=tactics.separateLanes([road,road,apart,road],.36);
 assert.equal(lanes[0],road);assert.equal(lanes[2],apart);
 assert.ok(Math.abs(lanes[1][20][1]-1.36)<1e-6);assert.ok(Math.abs(lanes[3][20][1]-.64)<1e-6);
 const spread=tactics.spreadBadges([[17.12,6.62],[17.2,6.5],[17.2,6.5],[3,3]],1.45);
 for(let i=0;i<4;i++)for(let j=0;j<i;j++)assert.ok(Math.hypot(spread[i][0]-spread[j][0],spread[i][1]-spread[j][1])>1.4);
 assert.deepEqual([...spread[3]],[3,3]);
});
