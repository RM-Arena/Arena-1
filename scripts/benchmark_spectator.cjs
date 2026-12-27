// Run "bun run build" then "node scripts/benchmark_spectator.cjs".
// Each run gets an empty Electron profile and its own local server. No
// downloads, video encoding, user strategies or changes to match history.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {spawn}=require('node:child_process');
const {once}=require('node:events');
const root=path.resolve(__dirname,'..');

async function benchmark(){
  // React can report an uncaught overlay error even if the WebGL scene
  // keeps drawing. Include the first transition from the lobby in this check.
  const errors=[];
  window.addEventListener('error',e=>errors.push(e.error?.stack||e.message));
  window.addEventListener('unhandledrejection',e=>errors.push(String(e.reason)));
  const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
  const until=async ready=>{
    const deadline=performance.now()+30000;
    while(!ready()){
      if(performance.now()>deadline)throw Error('Timed out waiting for '+ready);
      await wait(25);
    }
  };
  // Use the in-page fullscreen layout without opening a native window.
  Element.prototype.requestFullscreen=undefined;
  await until(()=>window.arenaDiagnostics?.().connected);
  const click=label=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()===label).click();
  click('RM 对战');
  await until(()=>window.arenaDebug?.scene.getObjectByName('robot:red-6')&&window.arenaRender.triangles>100000);
  const {gl,scene}=window.arenaDebug;
  document.querySelector('.fullscreen-toggle').click();
  await until(()=>window.arenaDiagnostics().fullscreen&&!window.arenaRender.lod?.pending);
  const api=async(name,body)=>{
    const response=await fetch('/api/'+name,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    if(!response.ok)throw Error(await response.text());
  };
  const astra='gpt63_astra_persistent';
  await api('start',{red:astra,blue:astra,seed:42,map:'rmuc2027',duration:40,save_mp4:false});
  await until(()=>[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='仅观战'));
  click('仅观战');
  await wait(200);
  await api('control',{command:'skip_prematch'});
  await until(()=>window.arenaMotion.frame.tick>=24);
  const frames=[],cuts=[];
  const render=gl.render;
  gl.render=function(s,c){
    if(s===scene)frames.push(performance.now());
    return render.call(this,s,c);
  };
  // Remain on the wide shot through the opening exchange. Every entry
  // includes the first 250 ms after the click and 600 ms to settle.
  await wait(8200);
  const opening=window.arenaRender;
  for(const mode of ['top','follow','fpv','orbit','follow','orbit','fpv','follow','fpv','top',
                       'orbit','fpv','orbit','fpv','follow','fpv','orbit','top','orbit']){
    cuts.push({at:performance.now(),fpv:mode==='fpv'||window.arenaMotion.mode==='fpv'});
    document.querySelector('[data-cam="'+mode+'"]').click();
    await wait(850);
    if(window.arenaMotion.mode!==mode)throw Error('Camera switch failed: '+mode);
  }
  gl.render=render;
  await api('control',{command:'stop'});
  if(errors.length)throw Error(errors.join('\n'));
  const samples=frames.slice(1).map((t,i)=>({t,ms:t-frames[i]}));
  const round=v=>Math.round(v*100)/100;
  const distribution=values=>{
    if(!values.length)throw Error('No frames measured');
    values.sort((a,b)=>a-b);
    const q=f=>round(values[Math.ceil(f*values.length)-1]);
    return {n:values.length,p50:q(.5),p95:q(.95),p99:q(.99),max:q(1)};
  };
  const peaks=fpv=>distribution(cuts.filter(c=>c.fpv===fpv).map(({at})=>{
    const segment=samples.filter(s=>s.t>=at&&s.t<at+250);
    if(!segment.length)throw Error('No frame in the first 250 ms of a camera switch');
    return Math.max(...segment.map(s=>s.ms));
  }));
  return {
    canvas:[gl.domElement.width,gl.domElement.height],quality:opening.quality,
    openingCalls:opening.calls,openingTriangles:opening.triangles,
    staticShadowTriangles:opening.staticShadowTriangles,lod:opening.lod,
    fps:round(samples.length*1000/(frames.at(-1)-frames[0])),
    over33ms:samples.filter(s=>s.ms>1000/30).length,
    openingFrameMs:distribution(samples.filter(s=>s.t<cuts[0].at).map(s=>s.ms)),
    firstPersonSwitchPeakMs:peaks(true),otherSwitchPeakMs:peaks(false),
  };
}

async function run(){
  const {app,BrowserWindow}=require('electron');
  const tmp=process.env.ARENA_BENCH_DIR;
  app.setPath('userData',tmp);
  await app.whenReady();
  if(process.platform==='darwin')app.setActivationPolicy('prohibited');
  const python=path.join(root,'.venv',process.platform==='win32'?'Scripts/python.exe':'bin/python');
  const backend=spawn(python,['-c',`
import os,socket,uvicorn
from pathlib import Path
from rmuc_arena.server import create_app
r=Path(os.environ['ARENA_BENCH_DIR'])
app=create_app('trusted-local',r/'submissions',r/'data',test_mode=True)
app.state.arena.prematch_stages=(('self_check',3),('countdown',1))
with socket.socket() as sock:
 sock.bind(('127.0.0.1',0))
 print(sock.getsockname()[1],flush=True)
 uvicorn.Server(uvicorn.Config(app,log_level='warning')).run(sockets=[sock])
`],{cwd:root,env:{...process.env,RMUC_USER_DATA:tmp,RMUC_STRATEGY_UPDATES:'0'},stdio:['ignore','pipe','inherit']});
  const closed=once(backend,'close');
  try{
    const [port]=await Promise.race([once(backend.stdout,'data'),closed.then(()=>{throw Error('Backend exited');})]);
    if(!/^\d+$/.test(port.toString().trim()))throw Error('Invalid backend port');
    const win=new BrowserWindow({width:1600,height:1000,useContentSize:true,show:false,focusable:false,
      webPreferences:{backgroundThrottling:false,contextIsolation:true,sandbox:true,nodeIntegration:false}});
    await win.loadURL('http://127.0.0.1:'+Number(port));
    const result=await win.webContents.executeJavaScript('('+benchmark.toString()+')()');
    console.log(JSON.stringify(result,null,2));
  }finally{
    backend.kill();
    await closed;
  }
}

if(process.versions.electron){
  run().then(()=>require('electron').app.quit(),error=>{console.error(error);require('electron').app.exit(1);});
}else{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'arena-bench-'));
  const child=spawn(require('electron'),['--user-data-dir='+dir,__filename],{
    cwd:root,env:{...process.env,ARENA_BENCH_DIR:dir},stdio:'inherit',
  });
  child.on('close',code=>{
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});
    process.exitCode=code??1;
  });
}
