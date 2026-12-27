// Optional offline Playwright check. Exercise the browser's real compositor and
// encoder with deterministic colours instead of matching font-dependent pixels.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const fs=require('node:fs'),path=require('node:path'),ts=require('typescript'),assert=require('node:assert/strict');
const code=ts.transpileModule(fs.readFileSync(path.resolve(__dirname,'../frontend/src/recordingLayers.ts'),'utf8'),{
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022},
}).outputText;

async function test(native){
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE||undefined,
    args:[native?'--enable-blink-features=CanvasDrawElement':'--disable-blink-features=CanvasDrawElement']});
  try{
    const page=await browser.newPage();
    await page.setContent(`<!doctype html><style>
      :root{background:#212337}
      #viewport{position:relative;width:320px;height:180px}
      .stage{width:320px;height:180px;position:absolute;inset:0;transform:scale(1);overflow:hidden}
      .badge{position:absolute;left:0;top:0;width:64px;height:64px;background:#ff0000}
      .stage.moved .badge{transform:translateX(128px);background:#00ff00}
      .skip{position:absolute;bottom:0;right:0;width:60px;height:60px;background:#ffffff}
    </style><div id="viewport" class="viewport"><canvas width="320" height="180"></canvas>
    <div class="stage"><i class="badge"></i><button class="skip">Skip</button></div></div>`);
    await page.addScriptTag({content:'var exports={};'+code});
    const result=await page.evaluate(async()=>{
      const root=document.getElementById('viewport'),source=root.querySelector('canvas');
      const c=source.getContext('2d');c.fillStyle='#0000ff';c.fillRect(0,0,320,180);
      const dest=document.createElement('canvas');dest.width=640;dest.height=360;
      const ctx=dest.getContext('2d',{alpha:false});
      const hostCount=document.body.children.length;
      const layers=new exports.RecordingLayers(root,dest);
      const drawFor=async ms=>{
        const t=performance.now();
        do{await new Promise(requestAnimationFrame);layers.draw(source,ctx,performance.now());}
        while(performance.now()-t<ms);
      };
      const pixel=(x,y)=>Array.from(ctx.getImageData(x,y,1,1).data.slice(0,3));
      // Match capture starts from an already painted title/HUD.
      await drawFor(250);
      const tracks=dest.captureStream(30),recorder=new MediaRecorder(tracks),chunks=[];
      recorder.ondataavailable=e=>chunks.push(e.data);
      const stopped=new Promise(resolve=>recorder.onstop=resolve);
      recorder.start();
      await drawFor(420);
      const initial=[pixel(60,60),pixel(315,60),pixel(590,320)];
      root.querySelector('.stage').classList.add('moved');
      await drawFor(390);
      const moved=[pixel(60,60),pixel(315,60),pixel(590,320)];
      root.querySelector('.stage').remove();
      await drawFor(390);
      const final=pixel(315,60);
      recorder.stop();await stopped;
      const mode=layers.mode;layers.dispose();
      const blob=new Blob(chunks,{type:recorder.mimeType});
      const url=URL.createObjectURL(blob),video=document.createElement('video');
      video.src=url;video.muted=true;
      await video.play();
      await new Promise(r=>setTimeout(r,140));
      video.pause();
      ctx.drawImage(video,0,0);const decoded=pixel(60,60);
      URL.revokeObjectURL(url);tracks.getTracks().forEach(t=>t.stop());
      return {initial,moved,final,decoded,mode,disposed:!dest.isConnected&&hostCount===document.body.children.length};
    });
    const blue=[0,0,255],red=[255,0,0],green=[0,255,0];
    assert.equal(result.mode,native?'native':'svg');
    assert.deepEqual(result.initial,[red,blue,blue]);
    assert.deepEqual(result.moved,[blue,green,blue]);
    assert.deepEqual(result.final,blue);
    assert.ok(result.decoded[0]>200&&result.decoded[1]<40&&result.decoded[2]<40,'missing encoded HUD '+JSON.stringify(result));
    assert.ok(result.disposed);
    console.log(result.mode,'overlay, positioning, hidden controls, disposal and encoded HUD passed');
  }finally{await browser.close();}
}
(async()=>{await test(false);await test(true);})().catch(e=>{console.error(e);process.exitCode=1;});
