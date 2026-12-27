import * as THREE from 'three';

// Pre-baked material channels, generated with scripts/build_field_surfaces.mjs.
// A single sampler per surface supplies grain height (R), roughness (G) and
// reflectance (B). The second UV layer on the GLB still supplies baked occlusion.
export function courtSurface(material:THREE.MeshStandardMaterial,texture:THREE.Texture,
                             tint:string,roughness:number,relief:number){
  material.color.set(tint);
  material.map=null;
  material.bumpMap=material.roughnessMap=texture;
  material.bumpScale=relief;
  material.roughness=roughness;
  material.metalness=0;
  material.onBeforeCompile=shader=>{
    shader.fragmentShader=shader.fragmentShader.replace('#include <roughnessmap_fragment>',`
      #include <roughnessmap_fragment>
      diffuseColor.rgb *= 2.0 * texelRoughness.b;
    `);
  };
  material.customProgramCacheKey=()=>'court-pvc-and-concrete';
  material.needsUpdate=true;
}

export function courtTexture(path:string,metres:number){
  const texture=new THREE.TextureLoader().load(path);
  texture.colorSpace=THREE.NoColorSpace;
  texture.wrapS=texture.wrapT=THREE.RepeatWrapping;
  texture.repeat.set(2.5/metres,2.5/metres);
  texture.anisotropy=4;
  return texture;
}

// Specular response of an indoor arena. Long banks of overhead fixtures reflect
// in machined edges and lacquer. The dark stands and cool floor fill the lower half.
// A prefiltered panorama avoids extra per-pixel lights or a cube-camera render.
export function arenaReflections(renderer:THREE.WebGLRenderer){
  const width=512,height=256,data=new Uint16Array(width*height*4);
  const half=THREE.DataUtils.toHalfFloat;
  for(let y=0;y<height;y++){
    const elevation=((y+.5)/height-.5)*Math.PI;
    const up=Math.sin(elevation),flat=Math.cos(elevation);
    for(let x=0;x<width;x++){
      const azimuth=((x+.5)/width-.5)*2*Math.PI;
      const u=Math.cos(azimuth)*flat,v=Math.sin(azimuth)*flat;
      const ground=.085*Math.max(-up,0);
      const fill=.021+ground+.065*Math.max(0,up);
      let power=0;
      if(up>.32){
        const dx=Math.abs(u/up),dz=Math.abs(v/up);
        if(dx<1.62&&Math.abs(dz-.68)<.067&&(dx+.07)%.34<.27)power=13;
        if(dz<.61&&Math.abs(dx-1.4)<.08&&(dz+.06)%.3<.23)power=9;
        if(dx<.87&&dz<.12&&dx%.29<.20)power=6;
      }
      const ribbon=up>.09&&up<.134&&Math.abs(Math.cos(18*azimuth))<.92?.6:0;
      const i=(y*width+x)*4;
      data[i]=half(fill*.81+power*.90+ribbon*(u<0?1:.12));
      data[i+1]=half(fill*.92+power*.94+ribbon*.28);
      data[i+2]=half(fill*1.22+power*1.15+ribbon*(u<0?.24:1));
      data[i+3]=half(1);
    }
  }
  const environment=new THREE.DataTexture(data,width,height,THREE.RGBAFormat,THREE.HalfFloatType);
  environment.mapping=THREE.EquirectangularReflectionMapping;
  environment.needsUpdate=true;
  const generator=new THREE.PMREMGenerator(renderer);
  const result=generator.fromEquirectangular(environment);
  environment.dispose();
  generator.dispose();
  return result;
}
