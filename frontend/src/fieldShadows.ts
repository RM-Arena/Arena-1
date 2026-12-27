import * as THREE from 'three';

// The arena has one fixed shadow-casting sun. Our soft PCF filter uses four
// texels per axis with weights [1-f, 1, 1, f]. A linearly filtered WebGL2
// shadow sampler can evaluate each adjacent pair with one comparison fetch.
// Keep this filter footprint for both layers and take the darker coverage
// per tap so overlapping shadows never double-darken the field.
const lookup='getShadow( directionalShadowMap[ i ],';
const lights=THREE.ShaderChunk.lights_fragment_begin;
const sampling=`
  uniform highp sampler2DShadow fieldDepth;
  uniform highp sampler2DShadow vehicleDepth;
  float arenaTap(vec2 uv, float z){
    return min(texture(fieldDepth,vec3(uv,z)),texture(vehicleDepth,vec3(uv,z)));
  }
  float arenaShadow(vec2 size,float intensity,float bias,float radius,vec4 position){
    vec3 p=position.xyz/position.w;
    p.z+=bias;
    if(any(lessThan(p.xy,vec2(0.)))||any(greaterThan(p,vec3(1.))))return 1.;
    vec2 f=fract(p.xy*size+.5);
    vec2 base=p.xy-f/size;
    vec2 a=2.-f;
    vec2 b=1.+f;
    vec2 low=base+(-1.+1./a)/size;
    vec2 high=base+(1.+f/b)/size;
    float lit=a.y*(a.x*arenaTap(low,p.z)+b.x*arenaTap(vec2(high.x,low.y),p.z))
             +b.y*(a.x*arenaTap(vec2(low.x,high.y),p.z)+b.x*arenaTap(high,p.z));
    return mix(1.,lit/9.,intensity);
  }
`;

// The same material and compiled shader may survive a preset or roster
// change. Update the existing uniform objects when replacing either map.
const uniforms=new WeakMap<THREE.Material,{
  fieldDepth:THREE.Uniform<THREE.Texture|null>;
  vehicleDepth:THREE.Uniform<THREE.Texture|null>;
}>();
function addFieldDepth(material:THREE.Material,field:THREE.Texture,moving:THREE.Texture){
  const compile=material.onBeforeCompile,key=material.customProgramCacheKey;
  const program=material.customProgramCacheKey()+'-field-depth';
  const maps=uniforms.get(material)??{fieldDepth:new THREE.Uniform(null),vehicleDepth:new THREE.Uniform(null)};
  uniforms.set(material,maps);
  maps.fieldDepth.value=field;
  maps.vehicleDepth.value=moving;
  material.customProgramCacheKey=()=>program;
  material.onBeforeCompile=function(shader,renderer){
    compile.call(this,shader,renderer);
    Object.assign(shader.uniforms,maps);
    shader.fragmentShader=sampling+shader.fragmentShader.replace('#include <lights_fragment_begin>',lights.replace(lookup,'arenaShadow('));
  };
  material.needsUpdate=true;
  return ()=>{
    maps.fieldDepth.value=maps.vehicleDepth.value=null;
    material.onBeforeCompile=compile;
    material.customProgramCacheKey=key;
    material.needsUpdate=true;
  };
}

function shadowTarget(size:number){
  const depth=new THREE.DepthTexture(size,size,THREE.UnsignedIntType);
  depth.compareFunction=THREE.LessEqualCompare;
  depth.minFilter=depth.magFilter=THREE.LinearFilter;
  return new THREE.WebGLRenderTarget(size,size,{depthTexture:depth,format:THREE.RedFormat});
}

// Only the immovable, double-sided 2027 court joins this pass. Pickup
// switches, base doors, the rune and all vehicle parts stay dynamic.
export function bakeFieldShadows(gl:THREE.WebGLRenderer,scene:THREE.Scene){
  const map=scene.getObjectByName('field-map');
  const sun=scene.getObjectByName('field-sun');
  if(!map||!(sun instanceof THREE.DirectionalLight)||!lights.includes(lookup))return;
  // Let Three handle its own resolution fallback on limited devices.
  const size=sun.shadow.mapSize.x;
  if(size>gl.capabilities.maxTextureSize||gl.shadowMap.type!==THREE.PCFShadowMap)return;
  const casters:THREE.Mesh[]=[],receivers=new Set<THREE.Material>();
  let triangles=0;
  map.traverseVisible(o=>{
    if(!(o instanceof THREE.Mesh)||!o.castShadow||o.parent?.name!=='ArenaChapter4')return;
    const m=o.material;
    if(Array.isArray(m)||m.side!==THREE.DoubleSide||m.alphaTest||m.displacementMap)return;
    casters.push(o);
    triangles+=(o.geometry.index?.count??o.geometry.attributes.position.count)/3;
  });
  if(!casters.length)return;
  scene.traverse(o=>{
    if(!(o instanceof THREE.Mesh)||!o.receiveShadow)return;
    for(const m of Array.isArray(o.material)?o.material:[o.material]){
      if(m instanceof THREE.MeshStandardMaterial)receivers.add(m);
    }
  });
  const target=shadowTarget(size);
  const moving=shadowTarget(size);
  const depth=new THREE.MeshDepthMaterial({side:THREE.DoubleSide,colorWrite:false});
  const field=new THREE.Scene();
  map.updateWorldMatrix(true,true);
  for(const o of casters){
    const mesh=new THREE.Mesh(o.geometry,depth);
    mesh.matrixAutoUpdate=false;
    mesh.matrix.copy(o.matrixWorld);
    mesh.matrixWorldNeedsUpdate=true;
    field.add(mesh);
  }
  sun.updateWorldMatrix(true,false);
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.updateMatrices(sun);
  const previous=gl.getRenderTarget();
  let ready=false;
  try{
    // Validate both allocations before disabling a single stock caster.
    // Drivers can report an incomplete FBO without throwing an exception.
    const ctx=gl.getContext();
    gl.setRenderTarget(moving);
    if(ctx.checkFramebufferStatus(ctx.FRAMEBUFFER)!==ctx.FRAMEBUFFER_COMPLETE)return;
    gl.setRenderTarget(target);
    if(ctx.checkFramebufferStatus(ctx.FRAMEBUFFER)!==ctx.FRAMEBUFFER_COMPLETE)return;
    gl.render(field,sun.shadow.camera);
    ready=true;
  }catch(error){
    console.warn('Using standard shadows after field cache allocation failed',error);
    return;
  }finally{
    gl.setRenderTarget(previous);
    depth.dispose();
    if(!ready){target.dispose();moving.dispose();}
  }
  sun.shadow.map?.dispose();
  sun.shadow.map=moving;
  const undo=Array.from(receivers,m=>addFieldDepth(m,target.depthTexture!,moving.depthTexture!));
  for(const o of casters)o.castShadow=false;
  gl.shadowMap.needsUpdate=true;
  return {triangles,dispose(){
    for(const o of casters)o.castShadow=true;
    for(const restore of undo)restore();
    if(sun.shadow.map===moving)sun.shadow.map=null;
    moving.dispose();
    target.dispose();
    gl.shadowMap.needsUpdate=true;
  }};
}
