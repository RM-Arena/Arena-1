const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
function compile(name,imports={},extras={}){
  const source=fs.readFileSync(path.join(__dirname,'../frontend/src/'+name+'.ts'),'utf8');
  const code=ts.transpileModule(source,{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
  const scope={exports:{},require:n=>{if(!(n in imports))throw new Error('Unexpected import '+n);return imports[n];},Blob,Promise,Error,Date,performance,Map,Set,JSON,Math,...extras};
  vm.runInNewContext(code,scope);return scope.exports;
}
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
const tick=()=>new Promise(resolve=>setTimeout(resolve,2));
async function until(check,limit=400){for(let i=0;i<limit&&!check();i++)await tick();assert.ok(check(),'condition never became true');}

// The capture engine: a fake MediaRecorder that emits one chunk on start and one on stop.
function captureHarness(startFails=false,manual=false,recordingLayers={}){
  const stopped=[],rates=[],draws=[],labels=[],requests=[],time={now:0},audioTrack={clone:()=>({stop:()=>stopped.push('cloned-audio')})};
  class Track{stop(){stopped.push('video');}requestFrame(){requests.push(time.now);}}
  const canvas={
    getContext:()=>({fillRect(){},drawImage(){draws.push(time.now);},fillText(text){labels.push(text);}}),
    captureStream:fps=>{
      rates.push(fps);
      const track=new Track(),tracks=[track];
      return {getTracks:()=>tracks,getVideoTracks:()=>[track],addTrack:t=>tracks.push(t)};
    },
  };
  class Recorder{
    static isTypeSupported(mime){return mime==='video/webm;codecs=vp8,opus'||mime==='video/webm;codecs=vp8';}
    constructor(_stream,options){this.mimeType=options.mimeType;this.state='inactive';}
    start(){if(startFails)throw new Error('encoder start failed');this.state='recording';this.ondataavailable({data:new Blob(['first-'])});}
    stop(){this.state='inactive';this.ondataavailable({data:new Blob(['last'])});this.onstop();}
  }
  const media=compile('media',{'./i18n/locale':{t:text=>text},'./recordingLayers':recordingLayers,'./arenaFoley':compile('arenaFoley',{'./foleyCues':compile('foleyCues'),'./buyback':compile('buyback')}),'./strategyIdentity':compile('strategyIdentity'),'./audioPlaylist':compile('audioPlaylist'),'./killAnnouncements':compile('killAnnouncements')},{
    document:{createElement:()=>canvas},MediaRecorder:Recorder,window:{MediaRecorder:Recorder},
    CanvasCaptureMediaStreamTrack:manual?Track:undefined,performance:{now:()=>time.now},
  });
  const recorder=new media.BroadcastRecorder({enable:async()=>{},destination:{stream:{getAudioTracks:()=>[audioTrack]}}});recorder.source={width:1920,height:1080};
  return {media,recorder,stopped,rates,draws,labels,requests,time};
}
// A session over that capture, with the server replaced by `server(url)` and `transport`.
function sessionHarness({mp4=true,respond,progress=[.25,.5,.75]}={}){
  const {media,recorder,stopped}=captureHarness();
  const saved=[],downloads=[],uploads=[],polls=[];let gate=null;
  const fetch=async url=>{
    if(url==='/api/video-export')return json({mp4});
    if(url.startsWith('/api/video-export/jobs/')){polls.push(url);const value=progress[Math.min(polls.length-1,progress.length-1)];return json({stage:'transcoding',progress:value,encoded:value*10});}
    throw new Error('unexpected '+url);
  };
  const transport=(url,blob,type,onUpload,onSent)=>{uploads.push({url,blob,type});onUpload(.4);onUpload(1);onSent();
    return new Promise(resolve=>{gate=()=>resolve(respond?respond(url):type==='blob'?{status:200,body:new Blob(['mp4'],{type:'video/mp4'})}:{status:200,body:{url:'/api/matches/m/video'}});});};
  const {RecordingSession}=compile('recording',{'./media':media},{setTimeout,clearTimeout,fetch});
  const session=new RecordingSession(recorder,{fetch,transport,poll:1,save:(blob,name)=>downloads.push({blob,name}),onSaved:job=>saved.push(job),
    later:(run,ms)=>{if(ms<1000)setTimeout(run,ms);}});
  return {session,recorder,stopped,saved,downloads,uploads,polls,release:()=>gate?.()};
}

test('the capture flushes its last chunk, reports wall-clock duration and releases its tracks',async()=>{
  const h=captureHarness();await h.recorder.start();assert.equal(h.recorder.active,true);
  await assert.rejects(h.recorder.start(),/已经开始/);
  const {blob,duration,error}=await h.recorder.stop();
  assert.equal(await blob.text(),'first-last');assert.ok(duration>0);assert.equal(error,null);
  assert.equal(h.recorder.active,false);assert.deepEqual(h.stopped.sort(),['cloned-audio','video']);
  const failed=captureHarness(true);await assert.rejects(failed.recorder.start(),/encoder start failed/);
  assert.deepEqual(failed.stopped.sort(),['cloned-audio','video']);assert.equal(failed.recorder.active,false);
});

const sampleFrame=()=>({season:'2027',remaining:420,seed:42,status:'running',arena:{name:'rmuc2027'},robots:[],
  teams:{red:{score:0},blue:{score:0}},bases:{red:{hp:10000,max_hp:10000},blue:{hp:10000,max_hp:10000}}});

test('the live viewport replaces the simplified HUD once per video frame and closes on stop and cancel',async()=>{
  const viewport={},paint=[],stopped=[];
  class RecordingLayers {
    mode='native';
    constructor(root,canvas){assert.equal(root,viewport);assert.equal(canvas.width,1920);}
    draw(source,context,now){paint.push(now);return true;}
    dispose(){stopped.push('disposed');}
  }
  const {recorder,time,labels,requests}=captureHarness(false,true,{RecordingLayers});
  recorder.source.closest=selector=>selector==='#viewport'?viewport:null;
  const frame=sampleFrame();
  assert.equal(recorder.layerMode,'idle');
  recorder.draw(frame,null);assert.deepEqual(paint,[]);
  await recorder.start(false);assert.equal(recorder.layerMode,'native');
  for(let i=0;i<60;i++){time.now=i*1000/60;recorder.draw(frame,null);}
  assert.equal(paint.length,30);
  assert.equal(requests.length,31);assert.deepEqual(labels,[]);
  await recorder.stop();assert.equal(recorder.layerMode,'idle');
  await recorder.start(false);await recorder.cancel();
  assert.deepEqual(stopped,['disposed','disposed']);
});

test('a failing element renderer is released without losing the video or its legacy HUD',async()=>{
  let releases=0;
  class RecordingLayers {draw(){throw Error('unsupported')}dispose(){releases++;}}
  const {recorder,time,labels,draws}=captureHarness(false,true,{RecordingLayers});
  recorder.source.closest=()=>({});
  await recorder.start(false);
  recorder.draw(sampleFrame(),null);time.now+=50;recorder.draw(sampleFrame(),null);
  assert.equal(recorder.layerMode,'legacy');
  assert.ok(labels.includes('控制度'));assert.equal(draws.length,2);
  assert.ok((await recorder.stop()).blob.size);
  assert.equal(releases,1);
});

test('1080p composition follows the 30 fps recording clock, not the renderer or the match clock',async()=>{
  for(const hz of [60,120,144]){
    const {recorder,rates,time,draws,requests,labels}=captureHarness(false,true);
    const frame=sampleFrame();
    await recorder.start();
    assert.equal(recorder.canvas.width,1920);assert.equal(recorder.canvas.height,1080);
    assert.deepEqual(rates,[0]);
    for(let i=0;i<hz*2;i++){time.now=i*1000/hz;recorder.draw(frame,null);}
    assert.equal(draws.length,60);
    assert.equal(requests.length,61,'one seed plus one request per completed picture');
    assert.equal(labels.filter(t=>t==='控制度').length,1,'unchanged header reused');
    time.now=11000;frame.teams.red.control=18;
    for(let i=0;i<100;i++)recorder.draw(frame,null);
    assert.equal(draws.length,61,'no burst after a stall');
    assert.ok(labels.includes('18'));
    assert.equal((await recorder.stop()).duration,11);
    assert.equal(recorder.canvas.width,0);
    assert.equal(recorder.stream,null);
    await recorder.start();
    recorder.draw(frame,null);
    assert.equal(recorder.frames,1,'next recording starts immediately');
    assert.equal(labels.filter(t=>t==='控制度').length,3,'new capture paints its own scoreboard');
    await recorder.cancel();
  }
});

test('video-only capture respects mute and capped captureStream works without requestFrame',async()=>{
  const {recorder,rates,time,draws,requests,stopped}=captureHarness();
  recorder.audio.enable=()=>{throw Error('must not unmute a video-only recording');};
  await recorder.start(false);
  const frame=sampleFrame();
  for(let i=0;i<120;i++){time.now=i*1000/120;recorder.draw(frame,null);}
  assert.deepEqual(rates,[30]);
  assert.equal(draws.length,30);
  assert.equal(requests.length,0);
  assert.equal((await recorder.stop()).blob.type,'video/webm;codecs=vp8');
  assert.deepEqual(stopped,['video']);
});

test('a terminal snapshot gets a last frame even if the recorder is about to stop',async()=>{
  const {recorder,time,draws,labels}=captureHarness(false,true);
  await recorder.start();
  const frame=sampleFrame();
  recorder.draw(frame,null);
  time.now=4;
  frame.status='finished';frame.winner='blue';
  recorder.draw(frame,null);
  recorder.draw(frame,null);
  assert.equal(draws.length,2);
  assert.ok(labels.some(text=>text.includes('BLUE / MATCH COMPLETE')));
  await recorder.stop();
});

test('an early encoder failure retains the last bytes and never pads the rest of the match',async()=>{
  const {recorder,time,stopped}=captureHarness(false,true);
  await recorder.start();time.now=2700;
  recorder.recorder.onerror();
  recorder.recorder.stop();
  assert.deepEqual(stopped,['video','cloned-audio']);
  time.now=60000;
  const result=await recorder.stop();
  assert.equal(result.duration,2.7);
  assert.equal(await result.blob.text(),'first-last');
  assert.match(result.error,/编码失败/);
});

test('cancelling pending audio initialization prevents a late capture and permits a new one',async()=>{
  const {recorder,rates}=captureHarness();
  let resume;
  recorder.audio.enable=()=>new Promise(resolve=>{resume=resolve;});
  const starting=recorder.start();
  await assert.rejects(recorder.start(),/已经开始/);
  await recorder.cancel();
  await recorder.start(false);
  resume();
  await assert.rejects(starting,/已取消/);
  assert.deepEqual(rates,[30]);
  assert.equal(recorder.active,true);
  await recorder.cancel();
  assert.equal(recorder.active,false);
});

test('an abandoned converter check cannot begin recording over a newer capture',async()=>{
  const {session,recorder}=sessionHarness();
  const original=session.options.fetch;
  let permit;
  session.options.fetch=()=>new Promise(resolve=>{permit=resolve;});
  const abandoned=session.start('match');
  await session.cancel();
  session.options.fetch=original;
  await session.start('clip');
  permit(json({mp4:true}));
  await assert.rejects(abandoned,/已取消/);
  assert.equal(session.getSnapshot().capture.kind,'clip');
  assert.equal(recorder.active,true);
  await session.cancel();
});

test('a clip uploads, shows transcode progress, downloads the MP4 and frees the capture at once',async()=>{
  const h=sessionHarness();
  await h.session.start('clip');assert.equal(h.session.getSnapshot().capture.kind,'clip');assert.equal(h.session.busy,true);
  const job=await h.session.stop();
  // The capture is over the moment the recorder flushed: a new one could start while this one saves.
  assert.equal(h.session.getSnapshot().capture,null);
  await until(()=>h.polls.length>=2);
  const saving=h.session.getSnapshot().jobs[0];
  assert.equal(saving.stage,'transcoding');assert.ok(saving.progress>0&&saving.progress<1);
  assert.match(h.uploads[0].url,/^\/api\/video-export\?duration=\d+\.\d{3}&job=rec-/);assert.equal(await h.uploads[0].blob.text(),'first-last');
  h.release();await until(()=>h.session.getSnapshot().jobs[0].stage==='done');
  assert.equal(h.downloads.length,1);assert.match(h.downloads[0].name,/^rmuc-arena-.*\.mp4$/);assert.equal(h.downloads[0].blob.type,'video/mp4');
  assert.equal(h.saved[0].id,job.id);assert.equal(h.session.hasOriginal(h.session.getSnapshot().jobs[0]),false);assert.equal(h.session.busy,false);
});

test('without the converter a clip downloads as WebM, and a whole-match recording refuses to start',async()=>{
  const h=sessionHarness({mp4:false});
  await assert.rejects(h.session.start('match'),/MP4 转码组件不可用/);assert.equal(h.session.getSnapshot().starting,false);assert.equal(h.recorder.active,false);
  await h.session.start('clip');await h.session.stop();
  await until(()=>h.session.getSnapshot().jobs[0]?.stage==='done');
  assert.equal(h.uploads.length,0);assert.match(h.downloads[0].name,/\.webm$/);assert.equal(await h.downloads[0].blob.text(),'first-last');
});

test('a match recording is filed under its match without a download',async()=>{
  const h=sessionHarness();
  await h.session.start('match');h.session.attach('match0000000001');
  await h.session.stop();h.release();
  await until(()=>h.session.getSnapshot().jobs[0]?.stage==='done');
  assert.match(h.uploads[0].url,/^\/api\/matches\/match0000000001\/video\?duration=/);assert.equal(h.uploads[0].type,'json');
  assert.equal(h.downloads.length,0);assert.equal(h.saved.length,1);assert.equal(h.saved[0].matchId,'match0000000001');
});

test('a failed save keeps the original for a retry or an explicit download',async()=>{
  let fail=true;
  const h=sessionHarness({respond:()=>fail?{status:500,body:{detail:'MP4 转码失败'}}:{status:200,body:{url:'/x'}}});
  await h.session.start('match');h.session.attach('match0000000002');await h.session.stop();h.release();
  await until(()=>h.session.getSnapshot().jobs[0]?.stage==='failed');
  const failed=h.session.getSnapshot().jobs[0];
  assert.equal(failed.error,'MP4 转码失败');assert.equal(h.session.canRetry(failed),true);assert.equal(h.session.hasOriginal(failed),true);
  fail=false;h.session.retry(failed.id);await until(()=>h.uploads.length===2);h.release();
  await until(()=>h.session.getSnapshot().jobs[0]?.stage==='done');assert.equal(h.saved.length,1);
  fail=true;await h.session.start('clip');await h.session.stop();await until(()=>h.uploads.length===3);h.release();
  await until(()=>h.session.getSnapshot().jobs.at(-1).stage==='failed');
  h.session.saveOriginal(h.session.getSnapshot().jobs.at(-1).id);
  assert.match(h.downloads.at(-1).name,/\.webm$/);assert.equal(await h.downloads.at(-1).blob.text(),'first-last');
  assert.equal(h.session.getSnapshot().jobs.some(j=>j.stage==='failed'),false);
});

test('saves run one at a time and a cancelled capture leaves nothing behind',async()=>{
  const h=sessionHarness();
  await h.session.start('clip');await h.session.stop();
  await h.session.start('clip');await h.session.stop();
  await until(()=>h.uploads.length===1);
  assert.deepEqual([...h.session.getSnapshot().jobs.map(j=>j.stage)],['transcoding','queued']);
  h.release();await until(()=>h.uploads.length===2);h.release();
  await until(()=>h.session.getSnapshot().jobs.every(j=>j.stage==='done'));assert.equal(h.downloads.length,2);
  await h.session.start('match');await h.session.cancel();
  assert.equal(h.session.getSnapshot().capture,null);assert.equal(h.recorder.active,false);assert.equal(h.session.getSnapshot().jobs.length,2);
});

test('practice reserves the match recording but captures only its own walk-on and game',async()=>{
  const {session,recorder,uploads}=sessionHarness();
  await session.start('match',null,true);
  session.attach('match-training');
  assert.equal(session.busy,true);
  assert.equal(recorder.active,false);
  await assert.rejects(session.start('clip'),/已经开始/);
  await session.walkOn('another-match');
  assert.equal(recorder.active,false);
  await Promise.all([session.walkOn('match-training'),session.walkOn('match-training')]);
  assert.equal(recorder.active,true);
  assert.equal(session.getSnapshot().capture.matchId,'match-training');
  await session.cancel();
  await session.start('match',null,true);
  session.attach('stopped');
  await session.cancel();
  await session.walkOn('stopped');
  assert.equal(recorder.active,false);
  assert.equal(session.busy,false);
  assert.equal(uploads.length,0);
  const missing=sessionHarness({mp4:false});
  await assert.rejects(missing.session.start('match',null,true),/MP4 转码组件不可用/);
  assert.equal(missing.session.busy,false);
});
