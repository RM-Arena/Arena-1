import * as THREE from 'three';

// Three registers disposal listeners on the CPU objects. Drop their stale
// buffers while the old context is lost, before a later season change can
// try to delete them from the restored context. No CPU vertex data or images
// are freed by dispose(), so the next draw re-uploads the same assets.
export function releaseSceneBuffers(scene:THREE.Scene){
  const resources=new Set<THREE.BufferGeometry|THREE.Texture|THREE.Material>();
  scene.traverse(o=>{
    if(!(o instanceof THREE.Mesh||o instanceof THREE.Points||o instanceof THREE.Line))return;
    resources.add(o.geometry);
    for(const m of Array.isArray(o.material)?o.material:[o.material]){
      if(resources.has(m))continue;
      resources.add(m);
      for(const v of Object.values(m))if(v instanceof THREE.Texture)resources.add(v);
      if(m instanceof THREE.ShaderMaterial)for(const u of Object.values(m.uniforms)){
        if(u.value instanceof THREE.Texture)resources.add(u.value);
      }
    }
    if(o instanceof THREE.InstancedMesh)o.dispose();
  });
  resources.forEach(resource=>resource.dispose());
}

// The actual match may first appear mid-replay with wrecks already present.
// Compile the live variants for revival, then exercise the transparent draw
// path. Linking alone leaves some drivers to build their blend pipelines on
// the first kill. A scissored draw uses the same MSAA framebuffer as play.
// Director clears and draws the real frame before capture or presentation.
export function warmScene(gl:THREE.WebGLRenderer,scene:THREE.Scene,camera:THREE.Camera){
  const original=new Map<THREE.Material,boolean>();
  scene.traverse(node=>{
    if(!node.name.startsWith('robot:')&&!node.name.startsWith('drone:'))return;
    // The model is the first child. Exclude selection rings and overlays.
    node.children[0]?.traverse(o=>{
      if(!(o instanceof THREE.Mesh))return;
      for(const m of Array.isArray(o.material)?o.material:[o.material]){
        if(!original.has(m))original.set(m,m.transparent);
      }
    });
  });
  const area=gl.getScissor(new THREE.Vector4()),scissored=gl.getScissorTest();
  try{
    for(const m of original.keys())m.transparent=false;
    gl.compile(scene,camera);
    for(const m of original.keys()){m.transparent=true;m.needsUpdate=true;}
    gl.setScissor(0,0,1,1);
    gl.setScissorTest(true);
    gl.render(scene,camera);
  }finally{
    gl.setScissor(area);
    gl.setScissorTest(scissored);
    for(const [m,transparent] of original){m.transparent=transparent;m.needsUpdate=true;}
  }
}
