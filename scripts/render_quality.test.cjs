const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const T=require(path.join(path.dirname(require.resolve('three')),'three.module.js'));

function frontend(name){
  const source=fs.readFileSync(path.resolve(__dirname,'../frontend/src',name+'.ts'),'utf8');
  const context={exports:{},require:name=>name==='three'?T:require(name)};
  vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{
    module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,
  }}).outputText,context);
  return context.exports;
}
const {warmScene}=frontend('sceneWarmup');
const {bakeFieldShadows}=frontend('fieldShadows');
const {courtSurface}=frontend('fieldSurfaces');

test('warm both active and disabled vehicles, preserving attachments and translucent overlays',()=>{
  const scene=new T.Scene(),camera=new T.PerspectiveCamera(),models=[];
  for(const name of ['robot:red-4','drone:blue-6-d1']){
    const rig=new T.Group(),body=new T.Group();
    rig.name=name;
    const core=new T.Mesh(new T.BoxGeometry(),new T.MeshStandardMaterial({transparent:name.startsWith('robot:')}));
    models.push(core);
    body.add(core);rig.add(body);scene.add(rig);
    const badge=new T.Mesh(new T.PlaneGeometry(),new T.MeshBasicMaterial({transparent:true}));
    rig.add(badge);
  }
  let pass=0;
  const area=new T.Vector4(5,6,20,30);
  const gl={
    getScissor:v=>v.copy(area),getScissorTest:()=>false,
    setScissor:(...args)=>{gl.area=args.length===1?args[0]:new T.Vector4(...args);},
    setScissorTest:on=>{gl.scissored=on;},
    render(root,c){assert.ok(gl.scissored);assert.equal(gl.area.z,1);this.compile(root,c);},
    compile(root,c){
    assert.equal(c,camera);
    for(const obj of models){
      assert.equal(obj.material.transparent,pass===1);
      assert.ok(obj.parent.parent.children[1].material.transparent);
      assert.equal(obj.parent.parent.parent,scene);
    }
    if(pass++===1)throw Error('simulated compiler failure');
    assert.equal(root,scene);
  }};
  assert.throws(()=>warmScene(gl,scene,camera),/simulated compiler failure/);
  assert.equal(pass,2);
  assert.equal(gl.scissored,false);
  assert.deepEqual(gl.area,area);
  assert.deepEqual(models.map(o=>o.material.transparent),[true,false]);
});

function fixture(){
  const scene=new T.Scene(),sun=new T.DirectionalLight();
  sun.name='field-sun';sun.shadow.mapSize.set(4096,4096);
  const map=new T.Group(),court=new T.Group(),unit=new T.Group();
  map.name='field-map';court.name='ArenaChapter4';unit.name='AvailableUnit_red';
  scene.add(map,sun);map.add(court);court.add(unit);
  const material=new T.MeshStandardMaterial({side:T.DoubleSide});
  const fixed=new T.Mesh(new T.PlaneGeometry(),material),pickup=fixed.clone();
  fixed.receiveShadow=pickup.receiveShadow=fixed.castShadow=pickup.castShadow=true;
  court.add(fixed);unit.add(pickup);
  const old={};
  const gl={capabilities:{maxTextureSize:4096},shadowMap:{type:T.PCFShadowMap},
    getContext:()=>({FRAMEBUFFER_COMPLETE:1,checkFramebufferStatus:()=>1}),
    getRenderTarget:()=>old,setRenderTarget:target=>{gl.active=target;},
    render(field,camera){
      assert.equal(field.children.length,1);
      assert.equal(field.children[0].geometry,fixed.geometry);
      assert.equal(camera,sun.shadow.camera);
    },
  };
  return {gl,scene,sun,material,fixed,pickup,old};
}

test('static shadows retain the stock material hooks and survive a quality change',()=>{
  const {gl,scene,sun,material,fixed,pickup,old}=fixture();
  const prepare=shader=>{shader.uniforms.test=true;};
  material.onBeforeCompile=prepare;
  const first=bakeFieldShadows(gl,scene);
  assert.equal(first.triangles,2);
  assert.equal(gl.active,old);
  assert.equal(fixed.castShadow,false);
  assert.equal(pickup.castShadow,true);
  const shader={fragmentShader:'#include <lights_fragment_begin>',uniforms:{}};
  material.onBeforeCompile(shader,gl);
  assert.match(shader.fragmentShader,/arenaShadow\( directionalLightShadow/);
  assert.ok(shader.uniforms.test);
  const {fieldDepth,vehicleDepth}=shader.uniforms,program=material.customProgramCacheKey();
  assert.equal(fieldDepth.value.image.width,4096);
  assert.equal(vehicleDepth.value,sun.shadow.map.depthTexture);
  first.dispose();
  assert.equal(sun.shadow.map,null);
  assert.equal(material.onBeforeCompile,prepare);
  assert.equal(fixed.castShadow,true);
  sun.shadow.mapSize.set(2048,2048);
  const second=bakeFieldShadows(gl,scene);
  // Three may reuse the previous program without another onBeforeCompile.
  assert.equal(program,material.customProgramCacheKey());
  assert.equal(fieldDepth.value.image.width,2048);
  assert.equal(vehicleDepth.value,sun.shadow.map.depthTexture);
  second.dispose();
  assert.equal(fieldDepth.value,null);
});

test('the standard court shader combines surface reflectance with both PCF depth maps',()=>{
  const {gl,scene,sun,material,fixed}=fixture();
  courtSurface(material,new T.Texture(),'#ffffff',.8,.1);
  gl.shadowMap.type=T.BasicShadowMap;
  assert.equal(bakeFieldShadows(gl,scene),undefined);
  assert.equal(fixed.castShadow,true);
  gl.shadowMap.type=T.PCFShadowMap;
  const cache=bakeFieldShadows(gl,scene);
  const shader={fragmentShader:T.ShaderLib.standard.fragmentShader,uniforms:{}};
  material.onBeforeCompile(shader,gl);
  assert.match(shader.fragmentShader,/diffuseColor\.rgb \*= 2\.0 \* texelRoughness\.b/);
  assert.match(T.ShaderChunk.roughnessmap_fragment,/vec4 texelRoughness/);
  assert.match(shader.fragmentShader,/arenaShadow\( directionalLightShadow/);
  assert.equal(shader.uniforms.vehicleDepth.value,sun.shadow.map.depthTexture);
  assert.notEqual(shader.uniforms.fieldDepth.value,shader.uniforms.vehicleDepth.value);
  for(const key of ['fieldDepth','vehicleDepth']){
    const {value:depth}=shader.uniforms[key];
    assert.equal(depth.compareFunction,T.LessEqualCompare);
    assert.equal(depth.minFilter,T.LinearFilter);
    assert.equal(depth.magFilter,T.LinearFilter);
  }
  cache.dispose();
});

test('unsupported or incomplete framebuffers keep the original shadow pass intact',()=>{
  for(const failAt of [1,2]){
    const {gl,scene,sun,material,fixed,old}=fixture();
    const previous=new T.WebGLRenderTarget(32,32),hook=material.onBeforeCompile;
    sun.shadow.map=previous;
    let checks=0;
    gl.getContext=()=>({FRAMEBUFFER_COMPLETE:1,checkFramebufferStatus:()=>++checks===failAt?0:1});
    assert.equal(bakeFieldShadows(gl,scene),undefined);
    assert.equal(gl.active,old);
    assert.equal(sun.shadow.map,previous);
    assert.equal(material.onBeforeCompile,hook);
    assert.equal(fixed.castShadow,true);
  }
});
