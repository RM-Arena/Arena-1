const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const rules=require('../config/rules.json');
const modules={};
function load(name){
 if(modules[name])return modules[name];
 const source=fs.readFileSync(path.join(__dirname,'../frontend/src/'+name+'.ts'),'utf8'),scope={exports:{},require:n=>load(n.replace('./','')),Math,Set,Map};
 vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,scope);
 return modules[name]=scope.exports;
}
const intro=load('intro'),framing=load('introFraming'),{terrainHeight}=load('terrain');

// The opening frame of a match on the real field: spawn points, buildings, walls and ground come from the rules.
const LINEUPS={2026:{1:1,2:2,3:3,4:4,6:6,7:7},2027:{1:2712,3:305,4:305,6:2763,7:2772}};
function opening(season){
 const arena=rules.maps['rmuc'+season],robots=[];
 for(const team of ['red','blue'])for(const [slot,model] of Object.entries(LINEUPS[season])){
  const [x,y]=arena.spawn_points[team][slot],design=rules.robot_designs[model],hangar=design.role==='aerial'&&arena.hangars?.[team];
  robots.push({id:team+'-'+slot,team,slot:+slot,model_slot:model,role:design.role,x,y,z:hangar?hangar.z:terrainHeight(arena,x,y),
   heading:hangar?hangar.yaw:team==='red'?0:Math.PI,radius:design.role==='aerial'?.22:.39,
   ...(design.capabilities?.drive==='wheel_legged'?{legs:[.24,.24]}:{}),...(hangar?{drones:[{}]}:{})});
 }
 const tower=(points,radius,z)=>Object.fromEntries(Object.entries(points).map(([team,[x,y]])=>[team,{x,y,radius,z}]));
 return {arena,robots,robot_models:rules.robot_designs,bases:tower(arena.bases,.49,.4),outposts:tower(arena.outposts,.3,.4)};
}
// Every robot shot of the walk-on, split into its beats.
function beats(frame,duration=157){
 const list=[];
 for(const cut of intro.introSchedule(frame.robots,duration)){
  if(cut.segment.kind!=='robot')continue;
  const length=cut.end-cut.start;
  for(let u=0;u<1-1e-9;){const at=u+1e-9,beat=intro.introBeat(at,length);list.push({segment:cut.segment,at,length,...beat});u=beat.to;}
 }
 return list;
}
const between=(b,k)=>b.from+(b.to-b.from)*(.001+.998*k);
// Distance from a building's axis to the line of sight, on the ground plan.
function gap(pose,tower){
 const [ax,ay]=pose.eye,dx=pose.look[0]-ax,dy=pose.look[1]-ay,t=Math.max(0,Math.min(1,((tower.x-ax)*dx+(tower.y-ay)*dy)/(dx*dx+dy*dy)));
 return Math.hypot(ax+dx*t-tower.x,ay+dy*t-tower.y);
}
const authored=v=>!v.mirror&&v.turn===0&&v.rise===0;

for(const season of [2026,2027])test(`${season}: no building, wall or neighbour covers a machine in any beat of its walk-on`,()=>{
 const frame=opening(season);
 for(const duration of [157,255])for(const b of beats(frame,duration)){
  const name=`${b.segment.id} beat ${b.cycle}.${b.cut} of ${duration} s`,view=framing.introView(b.segment,b.at,b.length,frame);
  const {least,reach}=framing.beatExposure(b.segment,b.at,b.length,frame,view);
  assert.ok(least>=.85,`${name} sees ${least}`);assert.ok(authored(view)||reach>=.7,`${name} keeps ${reach} of its distance`);
  for(let k=0;k<=20;k++){
   const pose=framing.robotPose(b.segment,between(b,k/20),b.length,frame,view);
   for(const base of Object.values(frame.bases))assert.ok(gap(pose,base)>base.radius,`${name} looks through a base`);
   assert.ok(pose.eye[2]>terrainHeight(frame.arena,pose.eye[0],pose.eye[1])+.2,`${name} scrapes the ground`);
   assert.ok(pose.eye[0]>0&&pose.eye[0]<28&&pose.eye[1]>0&&pose.eye[1]<15);
  }
 }
});
test('only a covered move is replaced: the machines beside the base change sides, the rest keep the authored camera',()=>{
 // The authored reveal and action beats of these machines start behind the base on both seasons' fields.
 for(const [season,beside] of [[2026,['1','2']],[2027,['7']]]){
  const frame=opening(season),changed=new Set();
  for(const b of beats(frame)){
   const before=framing.beatExposure(b.segment,b.at,b.length,frame,framing.AUTHORED).least,view=framing.introView(b.segment,b.at,b.length,frame);
   assert.equal(authored(view),before>=.85,`${season} ${b.segment.id} beat ${b.cut}`);
   if(!authored(view)){changed.add(b.segment.id);assert.equal(before,0);assert.ok(b.cut===0||b.cut===2);}
  }
  assert.deepEqual([...changed].sort(),['blue','red'].flatMap(team=>beside.map(slot=>team+'-'+slot)));
 }
});
test('a beat keeps one view, and the camera glides from its first to its last frame',()=>{
 const frame=opening(2027);
 for(const b of beats(frame)){
  const view=framing.introView(b.segment,b.at,b.length,frame),steps=Math.ceil((b.to-b.from)*b.length*60);let last=null;
  assert.deepEqual({...framing.introView(b.segment,between(b,1),b.length,frame)},{...view});
  for(let i=0;i<=steps;i++){
   const {eye}=framing.robotPose(b.segment,between(b,i/steps),b.length,frame,view);
   if(last)assert.ok(Math.hypot(...eye.map((v,k)=>v-last[k]))<.06,`${b.segment.id} beat ${b.cut} jumps`);
   last=eye;
  }
 }
});
test('the other side mirrors the authored move and plays it backwards',()=>{
 const robot={id:'red-3',team:'red',slot:3,role:'infantry',x:14,y:7.5,z:0,heading:0,radius:.3},shot={kind:'robot',team:'red',id:'red-3',index:0,count:1};
 const frame={arena:{width:28,height:15,obstacles:[],terrain:[]},robots:[robot],robot_models:{}},angle=(u,mirror)=>{
  const {eye,look}=framing.robotPose(shot,u,10,frame,{mirror,turn:0,rise:0});return Math.atan2(eye[1]-look[1],eye[0]-look[0]);};
 assert.ok(Math.abs(angle(0,false)-.98)<1e-6);assert.ok(Math.abs(angle(0,true)+.46)<1e-6);
 assert.ok(Math.abs(angle(.2749999,false)-.46)<1e-3);assert.ok(Math.abs(angle(.2749999,true)+.98)<1e-3);
 assert.ok(authored(framing.introView(shot,0,10,frame)));
 assert.equal(framing.robotPose({...shot,id:'red-9'},0,10,frame),null);
 assert.ok(authored(framing.introView({...shot,id:'red-9'},0,10,frame)));
});
test('a machine boxed in by walls still gets the most open view there is',()=>{
 const robot={id:'red-1',team:'red',slot:1,role:'infantry',x:14,y:7.5,z:0,heading:0,radius:.3},shot={kind:'robot',team:'red',id:'red-1',index:0,count:1};
 const wall=(x,y,w,h,height=3)=>({x,y,w,h,height,bottom:0,kind:'barrier'});
 // Tall walls on every side, the one behind the machine only knee-high.
 const frame={arena:{width:28,height:15,obstacles:[wall(14.7,6.5,.1,2),wall(13.2,6.7,1.6,.1),wall(13.2,8.2,1.6,.1),wall(13.2,6.5,.1,2,.2)],terrain:[]},robots:[robot],robot_models:{}};
 for(const u of [0,.3,.6,.9]){
  const least=v=>framing.beatExposure(shot,u,10,frame,v).least,view=framing.introView(shot,u,10,frame);
  assert.equal(least(framing.AUTHORED),0);assert.ok(least(view)>.4,`${u}: ${least(view)}`);
 }
});
