// Decisions run off the simulation thread. An observation always drives the
// same future tick, independent of which device finishes the computation first.
import {loadPyodide} from './pyodide/pyodide.mjs';

async function boot(){
  const [py,response]=await Promise.all([
    // Keep iteration of hashed collections identical on all clients.
    loadPyodide({indexURL:new URL('./pyodide/',import.meta.url).href,env:{PYTHONHASHSEED:'0'}}),
    fetch(new URL('./cards.json',import.meta.url))
  ]);
  if(!response.ok)throw Error('cards unavailable');
  for(const [name,source] of Object.entries(await response.json()))py.FS.writeFile(name,source);
  py.runPython('from controllers import begin_match, decisions');
  return {begin:py.globals.get('begin_match'),act:py.globals.get('decisions')};
}
const ready=boot();
ready.then(()=>postMessage({type:'loaded'}),e=>postMessage({error:String(e.message).slice(-180)}));
onmessage=async({data:m})=>{
  try{
    const kernel=await ready;
    if(m.type==='start'){
      kernel.begin(JSON.stringify(m.seats),JSON.stringify(m.teamStrategies??{}));
      return;
    }
    const solved=kernel.act(m.red,m.blue,m.manual,m.tick,m.frame);
    postMessage({job:m.job,solved});
  }catch(e){postMessage({job:m.job,error:String(e.message).slice(-180)});}
};
