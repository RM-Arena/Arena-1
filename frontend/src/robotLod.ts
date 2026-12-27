import * as THREE from 'three';

// A team clone shares the GLTF template's vertex buffers and owns its pose
// and materials. Only the index buffer changes at distance. Keep the compact
// CPU result as long as the source is cached, and release the GPU buffer when
// the last robot using that template leaves the scene.
type Batch={
  source:THREE.BufferGeometry;
  users:number;
  queued:boolean;
  indices?:Uint16Array|Uint32Array|null;
  far?:THREE.BufferGeometry;
};
const batches=new WeakMap<THREE.BufferGeometry,Batch>();
const queue:Batch[]=[];
let worker:Worker|undefined;
export const robotLodStats={mounted:0,far:0,failed:0,get pending(){return queue.length;}};

function stopWorker(){
  worker?.terminate();
  worker=undefined;
  for(const batch of queue)batch.queued=false;
  queue.length=0;
}

// Send just one job at a time so switching lineups never copies all the
// position data in the same frame. Never transfer buffers used by the GLTF.
function dispatch(){
  while(queue.length&&!queue[0].users)queue.shift()!.queued=false;
  if(!queue.length){stopWorker();return;}
  const fail=()=>{robotLodStats.failed++;stopWorker();};
  try{
    if(!worker){
      const running=new Worker(new URL('./robotLod.worker.ts',import.meta.url),{type:'module'});
      worker=running;
      running.onerror=event=>{event.preventDefault();if(worker===running)fail();};
      running.onmessage=({data})=>{
        if(worker!==running)return;
        if(data===false){fail();return;}
        const batch=queue.shift()!;
        batch.indices=data;
        batch.queued=false;
        dispatch();
      };
    }
    const source=queue[0].source;
    worker.postMessage({positions:source.attributes.position.array,indices:source.index!.array});
  }catch{fail();}
}

function farGeometry(batch:Batch){
  if(batch.far)return batch.far;
  const geometry=new THREE.BufferGeometry();
  for(const [key,attribute] of Object.entries(batch.source.attributes))geometry.setAttribute(key,attribute);
  geometry.setIndex(new THREE.BufferAttribute(batch.indices!,1));
  geometry.boundingBox=batch.source.boundingBox;
  geometry.boundingSphere=batch.source.boundingSphere;
  batch.far=geometry;
  return geometry;
}

function release(batch:Batch){
  batch.users--;
  if(batch.users||!batch.far)return;
  // WebGLGeometries.dispose removes every attribute from the GPU, even if
  // another geometry uses it. Only the far index and its VAOs belong to us.
  for(const name of Object.keys(batch.far.attributes))batch.far.deleteAttribute(name);
  batch.far.dispose();
  batch.far=undefined;
}

export function createRobotLod(asset:THREE.Object3D,url:string){
  const parts:{mesh:THREE.Mesh;batch:Batch;raycast:THREE.Mesh['raycast']}[]=[];
  // Only merged rigid parts of stock robots. Leave custom appearances,
  // skins, lamps, digits and independent visibility switches untouched.
  if(/^\/assets\/(?:robot|drone)-\d+-spec(?:2026(?:v\d+)?|2027)\.glb$/.test(url))asset.traverse(mesh=>{
    if(!(mesh instanceof THREE.Mesh)||!mesh.name.startsWith('ColourBatch_'))return;
    const source=mesh.geometry as THREE.BufferGeometry;
    if(!source.index||source.index.count<1800||!source.attributes.aSurface)return;
    let batch=batches.get(source);
    if(!batch){
      batch={source,users:0,queued:false};
      batches.set(source,batch);
    }
    parts.push({mesh,batch,raycast:mesh.raycast});
  });
  let mounted=false,prepared=false,far=false;
  function switchLevel(next:boolean){
    if(far===next)return;
    far=next;
    robotLodStats.far+=far?1:-1;
    for(const {mesh,batch,raycast} of parts){
      if(!batch.indices)continue;
      mesh.geometry=far?farGeometry(batch):batch.source;
      // R3F picks against the same silhouette at both levels.
      mesh.raycast=far?(ray,hits)=>{
        const previous=mesh.geometry;
        mesh.geometry=batch.source;
        try{raycast.call(mesh,ray,hits);}finally{mesh.geometry=previous;}
      }:raycast;
    }
  }
  return {
    mount(){
      if(!parts.length)return ()=>{};
      mounted=true;
      robotLodStats.mounted++;
      for(const {batch} of parts)batch.users++;
      return ()=>{
        mounted=prepared=false;
        switchLevel(false);
        for(const {batch} of parts)release(batch);
        robotLodStats.mounted--;
        if(!robotLodStats.mounted)stopWorker();
      };
    },
    update(camera:THREE.Camera,position:THREE.Vector3,enabled=true,viewportHeight=1080,scale=1){
      if(!mounted)return;
      if(!enabled){switchLevel(false);return;}
      if(!prepared){
        const idle=!queue.length;
        if(!robotLodStats.failed)for(const {batch} of parts){
          if(batch.indices!==undefined||batch.queued)continue;
          batch.queued=true;
          queue.push(batch);
        }
        if(idle&&queue.length)dispatch();
        if(parts.some(({batch})=>batch.queued))return;
        prepared=true;
      }
      // A 5 mm simplification error projects to about half a pixel at
      // 100 px/m. Hysteresis avoids oscillation while following a robot.
      const distance=camera.position.distanceTo(position);
      const pixelsPerMetre=viewportHeight*camera.projectionMatrix.elements[5]/(2*Math.max(distance,.01));
      const distant=distance>5&&pixelsPerMetre<(far?120:100)*scale;
      if(distant!==far)switchLevel(distant&&parts.some(({batch})=>!!batch.indices));
    },
  };
}
