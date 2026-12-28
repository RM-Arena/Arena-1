// End-to-end opt-in test. Run node tools/robot-compiler/tests/rig.cjs after catalog --artifacts.
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const T=require(path.join(path.dirname(require.resolve('three')),'three.module.js'));
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
const {execFileSync}=require('node:child_process');
const root=path.resolve(__dirname,'../../..');
const build=path.resolve(process.argv[2]??path.join(root,'build/robot-models'));
const context={exports:{},require:key=>key==='three'?T:require(key)};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(root,'frontend/src/robotRig.ts'),'utf8'),
  {compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);
const rig=context.exports;
const output=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'rmuc-rig-'));
const get=(scene,name)=>{const n=scene.getObjectByName(name);assert.ok(n,name);return n;};
const near=(node,x,y,z)=>{const p=node.getWorldPosition(new T.Vector3());
  assert.ok(p.distanceTo(new T.Vector3(x,y,z))<1e-5, node.name+' '+p.toArray()+' vs '+[x,y,z]);};
async function load(file){
 const data=fs.readFileSync(file);
 const {scene}=await new GLTFLoader().parseAsync(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength),'');
 return scene;
}
(async()=>{
for(const id of [4,305,2712,3,6,2761]){
 const out=path.join(output,'robot-'+id+'.glb');
 const ir=path.join(build,String(id),'ir.json');
 const drone=path.join(output,'drone.glb');
 execFileSync(process.env.BLENDER||'blender', ['--background','--factory-startup','--disable-autoexec',
   '--python-exit-code','1','--python',path.join(root,'assets/blender/pack_robot_ir.py'),'--',
   ir,out,'--mesh-root',path.join(root,'models/robots',String(id)),
   ...(id===2761?['--drone-output',drone]:[])]);
 const scene=await load(out);
 const d=JSON.parse(fs.readFileSync(ir,'utf8')).hardware;
 if(id===2761){
   assert.equal(scene.getObjectByName('Drone'),undefined);
   const craft=rig.dockedCraft(scene,await load(drone));
   assert.equal(craft.length,d.drone_count);
   for(const [i,{craft:c}] of craft.entries()){
     const x=i < 2 ? .075 : -.075, y=i%2 ? -.075 : .075;
     near(get(scene,'DroneBay_'+i),x,d.dock_pad_m,y);
     near(c,x,d.dock_pad_m+d.drone.height_m/2,y);
   }
   console.log('IR rig OK',id);
   continue;
 }
 if(id===6){
   for(let i=0;i<d.rotor_count;i++)get(scene,'Rotor_'+i);
   get(scene,'RopeAnchor');
   console.log('IR rig OK',id);
   continue;
 }
 for(const [i,{center:[x,y,z]}] of d.armor_plates.entries()){
   near(get(scene,'ArmorMount_'+((4-i)%4)),x,z,y);
 }
 const w=rig.wheelRig(scene);
 const yaw=.6,pitch=.55;
 rig.poseGun(rig.gunRig(scene),yaw,pitch,0,0);
 near(get(scene,'OpticalExit'),d.muzzle_reach_m*Math.cos(yaw)*Math.cos(pitch),
   d.muzzle_z_m+d.muzzle_reach_m*Math.sin(pitch),d.muzzle_reach_m*Math.sin(yaw)*Math.cos(pitch));
 if(id===3){
  assert.equal(w.legs?.kind,'five_bar');
  rig.poseLegs(w.legs,[d.leg_min_m,d.leg_max_m],w.wheels);
  for(const [k,len] of [d.leg_min_m,d.leg_max_m].entries()){
    near(w.wheels[1-k],0,d.hip_height_m-len,(k-.5)*d.track_m);
    for(const leg of w.legs.lower.slice(2*(1-k),2*(1-k)+2)){
      const p=leg.localToWorld(new T.Vector3(0,-d.leg_lower_m,0));
      assert.ok(p.distanceTo(w.wheels[1-k].getWorldPosition(new T.Vector3()))<1e-5);
    }
  }
 }else if(id===305){
  const q=[[.7,-1.65],[1.1,-2]];
  assert.equal(w.legs?.kind,'serial');
  rig.poseSerialJoints(w.legs,w.wheels,q,q,1);
  for(const [side,[a,b]] of q.entries()){
   const x=-d.leg_upper_m*Math.sin(a)-d.leg_lower_m*Math.sin(a+b);
   const z=d.hip_height_m-d.leg_upper_m*Math.cos(a)-d.leg_lower_m*Math.cos(a+b);
   near(w.wheels[1-side],x,z,(side-.5)*d.track_m);
   const p=w.legs.shank[1-side].localToWorld(new T.Vector3(0,-d.leg_lower_m,0));
   assert.ok(p.distanceTo(w.wheels[1-side].getWorldPosition(new T.Vector3()))<1e-5, p.toArray().join(','));
  }
 }else{
  assert.equal(w.wheels.length,4);
  for(let i=0;i<4;i++){
   rig.poseWheel(w,i,d.wheel_radius_m,.03,.12);
   near(w.wheels[i],(i<2?-.5:.5)*d.wheelbase_m,d.wheel_radius_m+.03,(i%2?-.5:.5)*d.track_m);
  }
 }
 if(id===2712){
  assert.ok(get(scene,'LauncherModule'));
  for(const [p,a] of [['',d.arm],['Aux_',d.arm2]]){
   const arm=rig.armRig(scene,p); assert.ok(arm);
   for(const q of [a.stowed,[.3,.28,.25,-.42,.51,.78,.5]]){
    rig.poseArm(arm,a,q);
    const [x,y]=a.base_m, yaw=q[0]+q[3], reach=a.tool_length_m*Math.cos(q[4]);
    near(get(scene,p+'GraspDatum'),x+q[2]*Math.cos(q[0])+reach*Math.cos(yaw),
     a.shoulder_rest_z_m+q[1]-a.tool_length_m*Math.sin(q[4]),y+q[2]*Math.sin(q[0])+reach*Math.sin(yaw));
    assert.ok(Math.abs(arm.jaws[0].position.z-.028-q[6]*a.jaw_travel_m)<1e-6);
   }
  }
 }
 console.log('IR rig OK', id);
}
})().finally(()=>fs.rmSync(output,{recursive:true,force:true}));
