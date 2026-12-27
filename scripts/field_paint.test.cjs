const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const T=require(path.join(path.dirname(require.resolve('three')),'three.module.js'));
const {GLTFLoader}=require('three/examples/jsm/loaders/GLTFLoader.js');
const root=path.join(__dirname,'..');
const arena=JSON.parse(fs.readFileSync(path.join(root,'config/rules.json'))).maps.rmuc2027;
function load(name,imports={}){
  const source=fs.readFileSync(path.join(root,'frontend/src',name+'.ts'),'utf8');
  const scope={exports:{},require:n=>imports[n]??require(n)};
  vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,
  }}).outputText,scope);
  return scope.exports;
}
const terrain=load('terrain');
const {fitFieldPaint}=load('fieldPaint',{three:T,'./terrain':terrain});

test('blue 2772 spawn stripe sits below the tyre contact patch, without changing the cached map',async()=>{
  const data=fs.readFileSync(path.join(root,'frontend/public',arena.asset));
  // Strip the texture references in memory to load real ground geometry
  // without an image decoder. Keep the binary chunk and its offsets intact.
  const end=20+data.readUInt32LE(12),model=JSON.parse(data.subarray(20,end));
  model.materials=model.materials.map(({name})=>({name,doubleSided:true}));
  model.images=[];model.textures=[];
  const json=Buffer.from(JSON.stringify(model));
  assert.ok(json.length<=end-20);
  data.fill(32,20,end);json.copy(data,20);
  const {scene}=await new GLTFLoader().parseAsync(data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength),'');
  const paint=scene.getObjectByName('ArenaChapter4_WhiteFieldPaint');
  const clone=scene.clone(true),target=clone.getObjectByName(paint.name);
  const x=26.45,y=9.10,level=terrain.terrainHeight(arena,x,y);
  const ray=new T.Raycaster(new T.Vector3(x-14,.34,y-7.5),new T.Vector3(0,-1,0));
  const gap=mesh=>ray.intersectObject(mesh,false)[0].point.y-level;
  scene.updateMatrixWorld(true);
  const original=gap(paint);
  assert.ok(original>.008&&original<.010);
  fitFieldPaint(clone,arena);
  assert.ok(gap(target)>.0002&&gap(target)<.001);
  assert.equal(gap(paint),original);
  assert.notEqual(target.material,paint.material);
  assert.equal(target.material.polygonOffset,true);
  assert.equal(target.material.polygonOffsetFactor,0);
  assert.equal(target.material.polygonOffsetUnits,-1);
  const geometry=target.geometry;
  fitFieldPaint(clone,arena);
  assert.equal(target.geometry,geometry);
});

test('vertical decals, raised signs and other seasons retain their original geometry',()=>{
  const material=new T.MeshBasicMaterial();
  material.name='RedFieldPaint';
  const scene=new T.Group(),plane=new T.PlaneGeometry(.1,.1);
  const y=6,level=terrain.terrainHeight(arena,2,y);
  for(const [name,height,angle] of [['mark',.008,-Math.PI/2],['sign',.33,-Math.PI/2],['upright',.058,0]]){
    const mesh=new T.Mesh(plane,material);
    mesh.name=name;mesh.position.set(-12,level+height,y-7.5);mesh.rotation.x=angle;
    scene.add(mesh);
  }
  fitFieldPaint(scene,{...arena,name:'rmuc2026'});
  assert.ok(scene.children.every(m=>m.geometry===plane));
  fitFieldPaint(scene,arena);
  const [mark,sign,upright]=scene.children;
  assert.notEqual(mark.geometry,plane);
  assert.equal(sign.geometry,plane);
  assert.equal(upright.geometry,plane);
  assert.equal(sign.material,material);
  assert.equal(material.polygonOffset,false);
});
