// Inspect the exported glTFs with the same clone and batching path as ArenaScene.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const THREE=require(path.join(path.dirname(require.resolve('three')),'three.module.js'));
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
const rules=require('../config/rules.json');
const assets=path.join(__dirname,'../frontend/public/assets');
const registry=require('../frontend/public/assets/manifest.json').assets;
function moduleFor(name,imports={}){
  const source=fs.readFileSync(path.join(__dirname,'../frontend/src',name+'.ts'),'utf8');
  const scope={exports:{},require:n=>n==='three'?THREE:imports[n]??require(n)};
  vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,
  }}).outputText,scope);
  return scope.exports;
}
const team=moduleFor('teamMaterials');
const {batchStaticStructure}=moduleFor('rigidMeshes',{'./teamMaterials':team});

async function load(name){
  const file=name+'-2027.glb';
  assert.ok(registry.includes(file));
  assert.notEqual(rules.maps.rmuc2026.structure_assets[name],'/assets/'+file);
  const bytes=fs.readFileSync(path.join(assets,file));
  const data=bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength);
  return (await new GLTFLoader().parseAsync(data,'')).scene;
}
function find(root,name){
  const node=root.getObjectByName(name);
  assert.ok(node,'missing '+name);
  return node;
}
const vec=()=>new THREE.Vector3();
const at=node=>node.getWorldPosition(vec());
const bounds=node=>new THREE.Box3().setFromObject(node,true);
const near=(v,w)=>assert.ok(Math.abs(v-w)<1e-5,v+' != '+w);
function lamps(scene){
  const result=new Map();
  scene.traverse(m=>{
    if(m.isMesh&&m.material.name.startsWith('TeamRune'))result.set(m.material.name,m.material);
  });
  return result;
}

test('outpost rotating armour, fixed optical detector and existing shot planes stay registered',async()=>{
  const raw=await load('outpost'),geometry=rules.simulation_assumptions.structure_geometry;
  const size=bounds(find(raw,'OutpostArmor_0')).getSize(vec());
  near(size.z,.17);
  near(size.y,geometry.armor_height_m);
  const model=batchStaticStructure(team.cloneForTeam(raw,'red'));
  const rotor=find(model,'ArmorRotor'),detector=find(model,'DartDetector');
  const initial=at(detector);
  near(bounds(model).max.y,1.578);
  near(rotor.userData.mount_pcd_m,.55);
  for(const yaw of [0,.7,-1.9,4.8]){
    rotor.rotation.y=-yaw;model.updateMatrixWorld(true);
    near(at(detector).distanceTo(initial),0);
    geometry.outpost_middle_center_m.forEach((z,i)=>{
      const p=at(find(rotor,'OutpostArmor_'+i)),angle=yaw+i*2*Math.PI/3;
      near(p.x,.2965*Math.cos(angle));
      near(p.z,.2965*Math.sin(angle));
      near(p.y,z);
      const q=at(find(model,'OutpostTopArmor_'+i));
      near(q.y,geometry.outpost_top_center_m);
      near(Math.hypot(q.x,q.z),.095);
    });
  }
});

test('rune open truss and five targets match the 700 mm orbit, 308 mm housing and 300 mm scoring aperture',async()=>{
  const model=batchStaticStructure(team.cloneForTeam(await load('rune'),'blue'));
  const rotor=find(model,'RuneRotor'),badge=find(model,'RuneBadge');
  const probe=new THREE.Raycaster(new THREE.Vector3(.32,.411,.097),new THREE.Vector3(-1,0,0));
  model.updateMatrixWorld(true);
  assert.equal(probe.intersectObject(model,true).length,0,'filled window in top arm');
  const p=at(find(model,'RuneTarget_0'));
  probe.ray.origin.set(.32,p.y+.125,p.z);
  const hits=probe.intersectObject(model,true);
  assert.ok(hits.some(h=>h.object.material.name==='TeamRuneTarget_0'),'ring must face the shooter');
  const orientation=badge.getWorldQuaternion(new THREE.Quaternion());
  for(const angle of [0,.6,-.3,2.7]){
    rotor.rotation.x=angle;model.updateMatrixWorld(true);
    near(badge.getWorldQuaternion(new THREE.Quaternion()).angleTo(orientation),0);
    for(let i=0;i<5;i++){
      const target=find(find(rotor,'RuneArm_'+i),'RuneTarget_'+i),c=at(target);
      const a=angle+i*2*Math.PI/5;
      near(c.x,0);near(c.y,.7*Math.cos(a));near(c.z,.7*Math.sin(a));
      near(target.userData.scoring_diameter_m,.30);
      const disc=find(target,'RuneTarget_'+i+'_RunePolymer');
      disc.geometry.computeBoundingSphere();
      near(disc.geometry.boundingSphere.radius,Math.hypot(.154,.005));
    }
  }
});

test('every rune lamp group remains independently addressable after batching and team tinting',async()=>{
  const raw=await load('rune');
  const red=lamps(batchStaticStructure(team.cloneForTeam(raw,'red')));
  const blue=lamps(batchStaticStructure(team.cloneForTeam(raw,'blue')));
  const expected=['TeamRuneLogo'];
  for(let i=0;i<5;i++){
    for(const name of ['Frame','Progress','Confirm','Ring','Target'])expected.push('TeamRune'+name+'_'+i);
    for(let j=0;j<4;j++)expected.push('TeamRuneArrow_'+i+'_'+j);
  }
  assert.deepEqual([...red.keys()].sort(),expected.sort());
  assert.deepEqual([...blue.keys()].sort(),expected);
  assert.equal(new Set([...red.values(),...blue.values()]).size,expected.length*2);
});
