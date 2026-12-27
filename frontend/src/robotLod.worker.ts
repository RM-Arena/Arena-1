import {MeshoptSimplifier} from 'meshoptimizer/meshopt_simplifier.module.js';

// Positions in the shipped rigid batches are in metres. Keep the original
// vertex indices, including splits for hard edges and different finishes.
// Prune allows removing disconnected details such as subpixel fasteners.
MeshoptSimplifier.useExperimentalFeatures=true;
self.onmessage=async ({data}:{data:{positions:Float32Array;indices:Uint16Array|Uint32Array}})=>{
  try{
    await MeshoptSimplifier.ready;
    const {positions,indices}=data;
    const target=3*Math.floor(indices.length/12);
    const input=indices instanceof Uint32Array?indices:new Uint32Array(indices);
    const [reduced]=MeshoptSimplifier.simplify(input,positions,3,target,.005,['ErrorAbsolute','Prune']);
    // Negligible gains do not justify another GPU index buffer.
    if(reduced.length && reduced.length<indices.length*.9){
      const output=indices instanceof Uint16Array?new Uint16Array(reduced):reduced;
      self.postMessage(output,{transfer:[output.buffer]});
    }else self.postMessage(null);
  }catch{
    // The full model remains usable on platforms without WASM.
    self.postMessage(false);
  }
};
