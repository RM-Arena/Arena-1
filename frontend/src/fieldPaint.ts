import * as THREE from 'three';
import type {Arena} from './types';
import {terrainHeight} from './terrain';

// Blender raised the court markings by 8 mm to avoid depth flicker. At tyre
// height this clips the tread and covers the contact shadow (+2.3 mm).
// Each colour is batched with unrelated signs and details, so fit only the
// horizontal paint vertices close to the ground. Mirrored strips can face down.
export function fitFieldPaint(asset:THREE.Object3D,arena:Arena){
  if(arena.name!=='rmuc2027')return;
  const point=new THREE.Vector3(),normal=new THREE.Vector3();
  asset.updateWorldMatrix(true,true);
  asset.traverse(mesh=>{
    if(!(mesh instanceof THREE.Mesh)||!(/^(Red|Blue|White)FieldPaint/.test(mesh.material.name)))return;
    const source=mesh.geometry as THREE.BufferGeometry;
    const vertices=source.getAttribute('position'),normals=source.getAttribute('normal');
    if(!vertices||!normals)return;
    const normalMatrix=new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
    const inverse=mesh.matrixWorld.clone().invert();
    // Scene clones still share geometry with the GLTFLoader cache. Make a
    // private copy only when there is work to do, also making a repeat a no-op.
    let fitted:THREE.BufferGeometry|undefined;
    for(let i=0;i<vertices.count;i++){
      normal.fromBufferAttribute(normals,i).applyNormalMatrix(normalMatrix);
      if(Math.abs(normal.y)<.75)continue;
      point.fromBufferAttribute(vertices,i).applyMatrix4(mesh.matrixWorld);
      const height=terrainHeight(arena,point.x+arena.width/2,point.z+arena.height/2);
      const gap=point.y-height;
      if(gap<.007||gap>.011)continue;
      point.y=height+.0006;
      point.applyMatrix4(inverse);
      fitted??=source.clone();
      fitted.getAttribute('position').setXYZ(i,point.x,point.y,point.z);
    }
    if(!fitted)return;
    fitted.computeBoundingBox();
    fitted.computeBoundingSphere();
    mesh.geometry=fitted;
    // One depth unit for distant views. A slope bias can pull the markings
    // through tyres at shallow angles, especially in the low walk-on shots.
    mesh.material=mesh.material.clone();
    mesh.material.polygonOffset=true;
    mesh.material.polygonOffsetFactor=0;
    mesh.material.polygonOffsetUnits=-1;
  });
}
