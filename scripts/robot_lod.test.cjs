const {test}=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript');
const THREE=require(path.join(path.dirname(require.resolve('three')),'three.module.js'));
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
const designs=require('../config/rules.json').robot_designs;
const lineup=Object.values(require('../examples/2027/gpt63_astra_persistent/manifest.json').team_lineup);

function frontend(name,globals={},imports={}){
  const source=fs.readFileSync(path.resolve(__dirname,'../frontend/src',name+'.ts'),'utf8')
    .replace('import.meta.url',JSON.stringify('file:///robotLod.ts'));
  const context={exports:{},require:n=>n==='three'?THREE:imports[n]??require(n),URL,Uint16Array,Uint32Array,...globals};
  vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,
  }}).outputText,context);
  return context.exports;
}
const team=frontend('teamMaterials');
const {batchRigidMeshes,batchFlyingBody}=frontend('rigidMeshes',{}, {'./teamMaterials':team});
const {applyArmorNumber}=frontend('robotRig',{document:{createElement:()=>({getContext:()=>({
  measureText:()=>({actualBoundingBoxAscent:210,actualBoundingBoxDescent:20}),fillText(){},
})})}});

// Exercise the actual worker code and its WASM simplifier with both test
// runners. Keep message delivery asynchronous like the browser's module worker.
class TestWorker{
  constructor(){
    this.self={postMessage:(data,options)=>{
      const result=structuredClone(data,options);
      queueMicrotask(()=>this.onmessage({data:result}));
    }};
    frontend('robotLod.worker',{self:this.self});
  }
  postMessage(data){this.self.onmessage({data:structuredClone(data)});}
  terminate(){this.closed=true;}
}
const camera=new THREE.PerspectiveCamera(42,16/9,.1,220);
const origin=new THREE.Vector3();
async function load(url){
  const bytes=fs.readFileSync(path.join(__dirname,'../frontend/public',url));
  return (await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),'')).scene;
}
function count(root){
  let tris=0,casters=0,meshes=0;
  root.traverseVisible(m=>{
    if(!m.isMesh)return;
    const n=m.geometry.index.count/3;
    meshes++;tris+=n;
    if(m.castShadow)casters+=n;
  });
  return {tris,casters,meshes};
}

test('Astra robots preserve their joints, attributes, team lights and exact picking while reducing distant triangles',async()=>{
  const {createRobotLod,robotLodStats:stats}=frontend('robotLod',{Worker:TestWorker});
  const units=[],templates=new Map(),details=new Map();
  for(const side of ['red','blue'])for(const model of lineup){
    const design=designs[model];
    for(let n=0;n<=(design.drone_count||0);n++){
      const url=n?design.asset.replace('/robot-','/drone-'):design.asset;
      if(!templates.has(url))templates.set(url,(n?batchFlyingBody:batchRigidMeshes)(await load(url)));
      const asset=team.cloneForTeam(templates.get(url),side);
      applyArmorNumber(asset,'3');
      // At spawn the heavy carries no energy unit and has no fitted launcher.
      asset.traverse(node=>{if(/^(LauncherModule|CarriedUnit_\d+)$/.test(node.name))node.visible=false;});
      const lod=createRobotLod(asset,url);
      const dispose=lod.mount();
      units.push({asset,lod,dispose});
      asset.traverse(mesh=>{
        if(mesh.isMesh)details.set(mesh,{source:mesh.geometry,material:mesh.material,raycast:mesh.raycast,parent:mesh.parent,visible:mesh.visible});
      });
    }
  }
  function total(){
    const counts=units.map(u=>count(u.asset));
    return counts.reduce((a,b)=>({tris:a.tris+b.tris,meshes:a.meshes+b.meshes,casters:a.casters+b.casters}));
  }
  function view(distance,enabled=true,height=1080,scale=1){
    camera.position.set(0,0,distance);
    for(const {lod} of units)lod.update(camera,origin,enabled,height,scale);
  }
  const full=total();
  view(30,false);
  assert.equal(stats.pending,0);
  view(30);
  assert.ok(stats.pending>0);
  assert.deepEqual(total(),full);
  await require('meshoptimizer/meshopt_simplifier.module.js').MeshoptSimplifier.ready;
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(stats.pending,0);
  assert.equal(stats.failed,0);
  view(30);
  assert.equal(stats.far,units.length);
  const distant=total();
  console.log('Astra stock robots and drones at spawn',full,'->',distant);
  assert.equal(distant.meshes,full.meshes);
  assert.ok(distant.tris<full.tris*.7);
  assert.ok(distant.casters<full.casters*.8);
  const shared=new Map();
  for(const [mesh,{source,material,parent,visible}] of details){
    assert.equal(mesh.parent,parent);
    assert.equal(mesh.material,material);
    assert.equal(mesh.visible,visible);
    const reduced=mesh.geometry;
    if(reduced===source)continue;
    if(shared.has(source)){assert.equal(shared.get(source),reduced);continue;}
    shared.set(source,reduced);
    assert.ok(!material.name.startsWith('Team'));
    for(const name of Object.keys(source.attributes))assert.equal(reduced.attributes[name],source.attributes[name]);
    // Box3.setFromObject includes unreferenced vertices. Measure the actual
    // distant silhouette bounds using only the vertices in the far index.
    const bounds=new THREE.Box3(),v=new THREE.Vector3();
    for(const i of reduced.index.array){
      assert.ok(i<source.attributes.position.count);
      bounds.expandByPoint(v.fromBufferAttribute(source.attributes.position,i));
    }
    assert.ok(bounds.min.distanceTo(source.boundingBox.min)<.005);
    assert.ok(bounds.max.distanceTo(source.boundingBox.max)<.005);
    assert.ok(reduced.index.count<source.index.count);
  }
  assert.ok(shared.size);
  const {asset}=units[0];
  const wheel=asset.getObjectByName('Wheel_0');
  wheel.rotation.z+=.7;
  asset.updateMatrixWorld(true);
  function pick(){
    const centre=new THREE.Box3().setFromObject(wheel,true).getCenter(new THREE.Vector3());
    const ray=new THREE.Raycaster(centre.add(new THREE.Vector3(0,2,0)),new THREE.Vector3(0,-1,0));
    return ray.intersectObject(asset,true).map(hit=>[hit.object.uuid,hit.faceIndex,hit.distance]);
  }
  const hits=pick();
  assert.ok(hits.length);
  assert.deepEqual(total(),distant);
  view(13); // Within hysteresis, retain the previous level.
  assert.deepEqual(total(),distant);
  view(2);
  assert.deepEqual(total(),full);
  assert.deepEqual(pick(),hits);
  for(const [mesh,{source,raycast}] of details){
    assert.equal(mesh.geometry,source);
    assert.equal(mesh.raycast,raycast);
  }
  view(13);
  assert.deepEqual(total(),full);
  view(13,true,1080,1.35);
  assert.deepEqual(total(),distant);
  view(30,false);
  assert.deepEqual(total(),full);
  view(30,true,3240);
  assert.deepEqual(total(),full);
  view(30);
  let released=0;
  for(const reduced of shared.values())reduced.addEventListener('dispose',()=>{
    assert.deepEqual(Object.keys(reduced.attributes),[]);
    released++;
  });
  units[0].dispose();
  assert.equal(released,0);
  for(const u of units.slice(1))u.dispose();
  assert.equal(released,shared.size);
  assert.equal(stats.mounted,0);
  assert.equal(stats.far,0);
  assert.deepEqual(total(),full);
  const remounted=units[0].lod.mount();
  view(30);
  assert.equal(stats.far,1);
  assert.equal(stats.pending,0);
  remounted();
});

test('worker failures, aborted mounts and uploaded skins leave full geometry intact',async()=>{
  const url=designs[305].asset;
  const asset=team.cloneForTeam(batchRigidMeshes(await load(url)),'blue');
  const full=count(asset);
  camera.position.set(0,0,30);
  for(const Worker of [TestWorker,class{constructor(){throw Error('Worker disabled');}}]){
    const {createRobotLod,robotLodStats:stats}=frontend('robotLod',{Worker});
    const skin=createRobotLod(asset,url+'?fit=.5,.6,.4');
    const close=skin.mount();
    skin.update(camera,origin);
    assert.equal(stats.mounted,0);
    close();
    const lod=createRobotLod(asset,url),dispose=lod.mount();
    lod.update(camera,origin);
    if(Worker===TestWorker)assert.ok(stats.pending);
    else assert.equal(stats.failed,1);
    dispose();
    await new Promise(resolve=>setTimeout(resolve,0));
    assert.equal(stats.pending,0);
    assert.equal(stats.far,0);
    assert.deepEqual(count(asset),full);
  }
});
