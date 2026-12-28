const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
// Match GLTFLoader's ESM Three instance; mixing CJS/ESM breaks instanceof checks.
const THREE=require(path.join(path.dirname(require.resolve('three')),'three.module.js'));
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
const source=fs.readFileSync(path.join(__dirname,'../frontend/src/rigidMeshes.ts'),'utf8');
const teamContext={exports:{},require:name=>name==='three'?THREE:require(name)};
const teamSource=fs.readFileSync(path.join(__dirname,'../frontend/src/teamMaterials.ts'),'utf8');
vm.runInNewContext(ts.transpileModule(teamSource,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,teamContext);
const context={exports:{},require:name=>name==='./teamMaterials'?teamContext.exports:teamContext.require(name)};
vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,context);
const {batchRigidMeshes}=context.exports;
const group=(name,parent)=>{const g=new THREE.Group();g.name=name;parent?.add(g);return g;};
const material=new THREE.MeshStandardMaterial();
const box=(parent,x=0,m=material)=>{const mesh=new THREE.Mesh(new THREE.BoxGeometry(),m);mesh.position.x=x;parent.add(mesh);return mesh;};
function counts(scene){let meshes=0,triangles=0;scene.traverse(o=>{if(o.isMesh){meshes++;triangles+=(o.geometry.index?.count??o.geometry.attributes.position.count)/3;}});return {meshes,triangles};}
// Compare actual world-space vertices, including duplicates, independently of batching or bounds.
function vertices(scene){scene.updateMatrixWorld(true);const result=[];scene.traverse(o=>{if(!o.isMesh)return;const p=o.geometry.attributes.position;for(let i=0;i<p.count;i++){const v=new THREE.Vector3().fromBufferAttribute(p,i).applyMatrix4(o.matrixWorld);result.push([v.x,v.y,v.z].map(n=>n.toFixed(4)).join(','));}});return result.sort();}

test('rigid decorations merge without changing geometry, source assets or cache identity',()=>{
 const scene=group('Robot'),chassis=group('Chassis',scene),battery=group('Battery',chassis);
 chassis.position.set(2,1,3);chassis.rotation.y=.4;battery.position.z=2;battery.rotation.z=.3;
 box(chassis,1);box(battery,2);const before=vertices(scene),result=batchRigidMeshes(scene);
 assert.equal(counts(result).meshes,1);assert.equal(counts(result).triangles,24);
 assert.deepEqual(vertices(result),before);assert.equal(counts(scene).meshes,2);
 assert.equal(batchRigidMeshes(scene),result);assert.notEqual(result,scene);
});

test('two-stage batching preserves supports on an offset airframe',()=>{
 const scene=group('Robot'),chassis=group('Chassis',scene),deck=group('Airframe',chassis);
 deck.position.set(.03,.132,.01);deck.rotation.y=.42;
 box(deck,-.33);box(deck,.33);
 box(deck,.1,new THREE.MeshStandardMaterial({color:0x778899}));
 const before=vertices(scene);
 assert.deepEqual(vertices(batchRigidMeshes(scene)),before);
});

test('baked contact shading multiplies the surface colour exactly once',()=>{
 const scene=group('Robot'),chassis=group('Chassis',scene);
 for(const [x,factor] of [[-1,.25],[1,.75]]){
  const m=new THREE.MeshStandardMaterial({vertexColors:true});
  m.color.setRGB(.2,.4,.6);
  const mesh=box(chassis,x,m),g=mesh.geometry;
  g.setAttribute('color',new THREE.BufferAttribute(new Float32Array(g.attributes.position.count*3).fill(factor),3));
 }
 const merged=batchRigidMeshes(scene).getObjectByName('Chassis').children.find(o=>o.isMesh);
 const a=merged.geometry.getAttribute('color'),p=merged.geometry.getAttribute('position');
 for(let i=0;i<a.count;i++){
  const factor=p.getX(i)<0?.25:.75;
  assert.ok(Math.abs(a.getX(i)-.2*factor)<1e-6);
  assert.ok(Math.abs(a.getZ(i)-.6*factor)<1e-6);
 }
});

test('posed joints, armour numbers and visibility switches survive the merge',()=>{
 const scene=group('Robot'),chassis=group('Chassis',scene);box(chassis);box(chassis,1);
 // Everything here is posed by the cockpit, so a merged batch may never swallow one of these.
 const joints=['Turret','Wheel_0','LegR_Thigh','ArmLift','Aux_ArmReach','LauncherModule','CarriedUnit_0','ArmorNumber'];
 for(const name of joints){const joint=group(name,chassis);box(joint);box(joint,1);}
 // An unlisted group is a rigid part holder: it folds into its joint, which is why any *new*
 // animated node has to be added to ROBOT_JOINT in rigidMeshes.ts.
 const holder=group('FuturePart',chassis);box(holder);box(holder,1);
 const result=batchRigidMeshes(scene);
 assert.deepEqual(vertices(result),vertices(scene));
 for(const name of joints){const original=scene.getObjectByName(name),batched=result.getObjectByName(name);assert.ok(batched);assert.equal(batched.parent.name,original.parent.name);original.rotation.y=batched.rotation.y=.65;original.position.z=batched.position.z=1.7;}
 assert.deepEqual(vertices(result),vertices(scene));
 assert.equal(result.getObjectByName('FuturePart').children.length,0);
 const carried=result.getObjectByName('CarriedUnit_0');assert.ok(carried.children.length);carried.visible=false;
 const labels=result.getObjectByName('ArmorNumber');assert.ok(labels.children.every(child=>child.isMesh));
});

test('transparent, reflected, hidden and incompatible geometry are not folded into an opaque batch',()=>{
 const scene=group('Robot'),chassis=group('Chassis',scene);box(chassis);box(chassis,1);
 box(chassis,2,new THREE.MeshStandardMaterial({transparent:true,opacity:.5}));
 const reflected=box(chassis,3);reflected.scale.x=-1;
 const hidden=group('Battery',chassis);hidden.visible=false;box(hidden);box(hidden,1);
 const different=box(chassis,4);different.geometry.deleteAttribute('uv');
 const result=batchRigidMeshes(scene);
 // Opaque batch + transparent + mirrored + one colour batch per hidden joint (two boxes -> one).
 assert.equal(counts(result).meshes,4);assert.equal(result.getObjectByName('Battery').visible,false);
 assert.deepEqual(vertices(result),vertices(scene));assert.equal(counts(result).triangles,counts(scene).triangles);
});

test('a solid part that an exporter left in blend mode joins a batch, a real blend does not',()=>{
 const scene=group('Robot'),chassis=group('Chassis',scene);box(chassis);box(chassis,1);
 // An exporter that leaves "blend" on for a solid surface is only paying for the sort: at full
 // opacity, depth writes and normal blending the pixel is order-independent, so it can be batched.
 const solid=()=>new THREE.MeshStandardMaterial({transparent:true,opacity:1,depthWrite:true,blending:THREE.NormalBlending});
 box(chassis,2,solid());box(chassis,3,solid());
 box(chassis,4,new THREE.MeshStandardMaterial({transparent:true,opacity:.5}));
 const result=batchRigidMeshes(scene);
 // Opaque batch + solid-transparent batch + the half-transparent part on its own.
 assert.equal(counts(result).meshes,3);
 assert.deepEqual(vertices(result),vertices(scene));assert.equal(counts(result).triangles,counts(scene).triangles);
});

test('shipped robots keep all triangles, bounds and articulated groups while reducing mesh count',async()=>{
 const designs=require('../config/rules.json').robot_designs;
 const urls=Object.values(designs).flatMap(d=>d.drone?[d.asset,d.asset.replace('/robot-','/drone-')]:[d.asset]);
 // Also exercise a legacy transport rig to guard replay compatibility.
 urls.push('/assets/robot-2732-spec2027.glb');
 for(const url of urls){
  const name=path.basename(url,'.glb');
  const file=path.join(__dirname,'../frontend/public',url);if(!fs.existsSync(file))throw new Error('Missing fixture: '+file);
  const bytes=fs.readFileSync(file),{scene}=await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),'');
  const result=batchRigidMeshes(scene),before=counts(scene),after=counts(result);
  assert.equal(after.triangles,before.triangles,name);assert.ok(after.meshes<=before.meshes,name);
  // Colour + surface baking folds each joint's parts into a batch: robots keep well under half.
  if(name.startsWith('robot-'))assert.ok(after.meshes<=Math.ceil(before.meshes*.5),`${name} only reached ${after.meshes}/${before.meshes}`);
  const original=new THREE.Box3().setFromObject(scene,true),batched=new THREE.Box3().setFromObject(result,true);
  assert.ok(original.min.distanceTo(batched.min)<1e-5&&original.max.distanceTo(batched.max)<1e-5,name);
  scene.traverse(node=>{if(!node.isMesh)assert.ok(result.getObjectByName(node.name),'Missing joint: '+node.name);});
  console.log(`${name}: ${before.meshes} -> ${after.meshes} meshes; ${after.triangles} triangles retained`);
 }
});

test('competition finishes survive batching and cloning without recolouring other assets',async()=>{
 const {cloneForTeam,finishRobot}=teamContext.exports;
 const bytes=fs.readFileSync(path.join(__dirname,'../frontend/public/assets/robot-2732-spec2027.glb'));
 const {scene}=await new GLTFLoader().parseAsync(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength),'');
 const original=scene.getObjectByName('MecanumRoller').material;
 const originalColour=original.color.getHex();
 const prepared=scene.clone(true);
 finishRobot(prepared);
 assert.equal(prepared.getObjectByName('ArmorHitFace').material.color.getHex(),0x13141c);
 assert.equal(prepared.getObjectByName('MecanumRoller').material.color.getHex(),0xbababb);
 assert.equal(prepared.getObjectByName('GunPitch_PolyurethaneRoller').material.color.getHex(),0x26262c);
 const template=batchRigidMeshes(scene),red=cloneForTeam(template,'red'),blue=cloneForTeam(template,'blue');
 assert.equal(original.color.getHex(),originalColour);
 assert.deepEqual(counts(red),counts(template));
 assert.ok(counts(template).meshes<=30,'the folding rig must fit in 30 draws including its moving locator');
 function inspect(model){
  const lights=new Set();let details=0;
  model.traverse(mesh=>{
   if(!mesh.isMesh)return;
   const m=mesh.material;
   if(m.userData.robotLed)lights.add(m);
   const attr=mesh.geometry.getAttribute('aSurface');
   if(!attr)return;
   if(attr.itemSize===3){
    assert.equal(m.customProgramCacheKey(),'robot-batch-surface');
    details++;
   }else assert.equal(m.customProgramCacheKey(),'colour-batch-surface');
   const shader={vertexShader:'#include <begin_vertex>',fragmentShader:'#include <roughnessmap_fragment>\n#include <metalnessmap_fragment>'};
   m.onBeforeCompile(shader);
   assert.match(shader.fragmentShader,/metalnessFactor = vSurface.y/);
   assert.match(shader.fragmentShader,/roughnessFactor = vSurface.x/);
  });
  assert.ok(details>=4);
  assert.equal(lights.size,1);
  return [...lights][0];
 }
 const a=inspect(red),b=inspect(blue);
 assert.ok(a.emissive.r>a.emissive.b&&b.emissive.b>b.emissive.r);
 assert.equal(a.toneMapped,false);
 a.emissiveIntensity=0;
 assert.ok(b.emissiveIntensity>0);
 const base=group('Base');
 box(base,0,new THREE.MeshStandardMaterial({name:'RobotMatteAluminum',color:'#ff8000'}));
 assert.equal(cloneForTeam(base,'red').children[0].material.color.getHex(),0xff8000);
});

test('base finishes merge inside the leaf without baking its hinge or LED strip',async()=>{
 const raw=fs.readFileSync(path.resolve(__dirname,'../frontend/public/assets/base-2027.glb'));
 const {scene}=await new GLTFLoader().parseAsync(raw.buffer.slice(raw.byteOffset,raw.byteOffset+raw.byteLength),'');
 const batched=context.exports.batchStaticStructure(scene.clone(true),{trimShadows:false});
 const leaf=batched.getObjectByName('ShieldLeaf_0_0');
 assert.equal(leaf.parent.name,'BaseShell_0_0');
 // LED, two-UV machined edges and one combined panel.
 assert.equal(counts(leaf).meshes,3);
 assert.ok(leaf.children.some(m=>m.material?.name.startsWith('TeamGlow')));
 const original=scene.getObjectByName('ShieldLeaf_0_0');
 for(const angle of [0,.6,1.15]){
   original.parent.rotation.y=leaf.parent.rotation.y=angle;
   scene.updateMatrixWorld(true);batched.updateMatrixWorld(true);
   assert.deepEqual(vertices(leaf),vertices(original));
 }
});
