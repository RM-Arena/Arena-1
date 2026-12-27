// No network, clock or user code in the simulation. Every participant steps
// the same WASM artifact using the server's match ID, seed and input stream.
export function openMatch(bytes){
  const mod=bytes instanceof WebAssembly.Module?bytes:new WebAssembly.Module(bytes);
  const vm=new WebAssembly.Instance(mod,{}).exports;
  const encoder=new TextEncoder(),decoder=new TextDecoder();
  return (opcode,value)=>{
    if(value!==undefined){
      const b=encoder.encode(typeof value==='string'?value:JSON.stringify(value));
      const address=vm.input(b.length);
      new Uint8Array(vm.memory.buffer,address,b.length).set(b);
    }
    const len=vm.execute(opcode);
    return decoder.decode(new Uint8Array(vm.memory.buffer,vm.output(),len));
  };
}
export function seedMatch(seats,seed){
  return {seed,lineups:Object.fromEntries(['red','blue'].map(team=>[
    team,seats.filter(p=>p.team===team).map(({slot,model})=>({slot,model}))
  ]))};
}
