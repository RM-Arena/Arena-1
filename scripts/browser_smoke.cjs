// Start the production FastAPI service (`serve --trusted-local`, ideally on scratch data) before this optional end-to-end test.
// It plays one short 2027 match through the redesigned arena, then checks the record, the ranking, a replay file and an upload.
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');

(async()=>{
 const browser=await chromium.launch({headless:true,...(process.env.CHROME_EXECUTABLE?{executablePath:process.env.CHROME_EXECUTABLE}:{}),args:[process.platform==='darwin'?'--use-angle=metal':'--use-angle=swiftshader','--autoplay-policy=no-user-gesture-required']});
 const output=path.resolve(process.env.RMUC_QA_OUTPUT||'replays/spec2027-browser-qa');fs.mkdirSync(output,{recursive:true});
 const page=await browser.newPage({viewport:{width:1600,height:1000},acceptDownloads:true});
 const errors=[],assets=new Set(),stateRequests=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('response',r=>{if(r.url().endsWith('.glb')){assert.equal(r.status(),200);assets.add(r.url().split('/').at(-1));}});
 page.on('request',r=>{if(r.url().includes('/api/state'))stateRequests.push(r.url());});
 const diagnostics=()=>page.evaluate(()=>window.arenaDiagnostics());
 const nav=name=>page.getByRole('navigation',{name:'主导航'}).getByRole('button',{name,exact:true}).click();
 const panel=async id=>{if(await page.locator(`[data-panel=${id}]`).getAttribute('aria-expanded')!=='true')await page.click(`[data-panel=${id}]`);};
 try{
  await page.addInitScript(()=>localStorage.setItem('rmuc-player-join','false'));
  await require('./qa_frontend.cjs')(page);
  await page.goto(process.env.RMUC_QA_URL||'http://127.0.0.1:8765');
  await page.waitForFunction(()=>window.arenaDiagnostics?.().connected);
  await page.locator('.hero-stage canvas').waitFor();await page.screenshot({path:path.join(output,'home.png')});
  // The arena opens on the match-up: both strategies, their robots and one launch button; no scoreboard yet.
  await nav('RM 对战');
  await page.waitForFunction(()=>window.arenaDiagnostics().robots===10&&document.querySelectorAll('#red-select option').length);
  assert.equal((await diagnostics()).engine,'rust');
  assert.equal(await page.locator('.side-squad button').count(),10);assert.equal(await page.locator('.bc-top').count(),0);
  await page.waitForFunction(()=>document.querySelectorAll('.side-squad img').length===10,{},{timeout:60000});
  assert.ok(assets.has('map-rmuc2027.glb')&&assets.has('base-2027.glb')&&assets.has('outpost-2027.glb'),[...assets].join());
  await page.screenshot({path:path.join(output,'initial.png')});
  await panel('setup');assert.equal(await page.locator('#duration').inputValue(),'420');
  await panel('camera');assert.equal(await page.locator('#follow-select optgroup').count(),2);assert.equal(await page.locator('#follow-select option[value="red-5"]').count(),0);
  const guide=await page.request.get(new URL('/api/agent-guide',page.url()).href);assert.equal(guide.status(),200);assert.match(await guide.text(),/只修改 `strategy.py`/);
  if(process.env.RMUC_QA_RED)await page.selectOption('#red-select',process.env.RMUC_QA_RED);
  await page.click('#start');await page.click('#record-no');
  await page.waitForFunction(()=>window.arenaDiagnostics().tick>10,{},{timeout:60000});
  assert.equal((await diagnostics()).audioEnabled,true);
  await page.click('.arena-panel .camera-buttons button[aria-label="俯视视角"]');
  await panel('data');assert.equal(await page.locator('[data-structure]').count(),4);assert.equal(await page.locator('[data-robot-hp]').count(),10);
  await page.click('[data-id="red-3"]');
  assert.match(await page.locator('[data-id="red-3"]').getAttribute('class'),/selected/);assert.equal((await diagnostics()).camera,'follow');
  await page.getByRole('button',{name:'返回默认视角',exact:true}).click();
  await page.selectOption('#speed','4');
  await panel('capture');await page.click('#record');await page.waitForFunction(()=>window.arenaDiagnostics().recording);
  await page.waitForFunction(()=>window.arenaDiagnostics().tick>160,{},{timeout:30000});
  await page.click('#pause');await page.waitForFunction(()=>document.querySelector('#pause').getAttribute('aria-label')==='继续');
  const tick=(await diagnostics()).tick;await page.waitForTimeout(350);assert.equal((await diagnostics()).tick,tick);
  await panel('data');
  const stable=(await (await page.request.get(new URL('/api/state',page.url()).href)).json()).frame;
  for(const team of ['red','blue'])for(const kind of ['base','outpost'])assert.match(await page.locator(`[data-structure-hp="${team}-${kind}"]`).innerText(),new RegExp(String(Math.ceil((kind==='base'?stable.bases:stable.outposts)[team].hp))));
  for(const r of stable.robots)if(r.role!=='aerial')assert.equal((await page.locator(`[data-robot-hp="${r.id}"]`).innerText()).replaceAll(' ',''),`${Math.ceil(r.hp)}/${r.max_hp}`);
  await page.screenshot({path:path.join(output,'battle.png')});
  await page.click('#pause');await page.waitForFunction(()=>window.arenaDiagnostics().tick>200,{},{timeout:30000});
  await panel('capture');
  const videoPromise=page.waitForEvent('download',{timeout:90000});await page.click('#record');const video=await videoPromise;await video.saveAs(path.join(output,'broadcast.mp4'));
  await page.click('#stop');
  await page.waitForFunction(()=>document.querySelector('#match-state')?.textContent==='比赛结束',{},{timeout:30000});
  await page.waitForFunction(()=>window.arenaDiagnostics().post==='results');await page.screenshot({path:path.join(output,'results.png')});
  const replayPromise=page.waitForEvent('download');await page.click('#download');const replay=await replayPromise,replayPath=path.join(output,'match.json');await replay.saveAs(replayPath);
  const data=JSON.parse(fs.readFileSync(replayPath));assert.equal(data.format,'rmuc-replay-v4');assert.equal(data.result.reason,'stopped');assert.equal(data.metadata.engine,'rust');assert.equal(data.metadata.engine_hash.length,64);
  await page.getByRole('button',{name:'回到战场',exact:true}).click();await page.locator('.match-dock').waitFor();await page.waitForFunction(()=>!document.querySelector('#start').disabled);
  await nav('比赛与回放');await page.locator(`.match[data-match="${data.metadata.match_id}"]`).waitFor();await page.screenshot({path:path.join(output,'history.png')});
  await nav('排行榜');await page.locator('.ranks li, .empty').first().waitFor();await page.screenshot({path:path.join(output,'leaderboard.png')});
  await nav('RM 对战');
  await page.setInputFiles('#replay-file',replayPath);await page.waitForFunction(()=>window.arenaDiagnostics().mode==='replay');
  await page.locator('#timeline').evaluate(el=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,'100');el.dispatchEvent(new Event('input',{bubbles:true}));});
  await page.waitForFunction(()=>window.arenaDiagnostics().tick===100);
  await page.click('#pause');await page.waitForFunction(()=>window.arenaDiagnostics().tick>105);
  await page.selectOption('#speed','8');
  await page.click('#live');await page.waitForFunction(()=>window.arenaDiagnostics().mode==='live');
  // Upload a team strategy through all five steps and find it in the match-up.
  await panel('setup');await page.click('#open-submission');const wizard=page.getByRole('dialog',{name:'上传策略',exact:true}),next=()=>wizard.getByRole('button',{name:'下一步',exact:true}).click();
  await wizard.getByRole('radio',{name:/人类作者/}).click();await next();await next();await next();
  const example=path.resolve(__dirname,'../examples/2027/gpt63_astra_persistent');
  await wizard.locator('.uw-drop input[type=file]').setInputFiles([path.join(example,'strategy.py'),path.join(example,'showcase.json')]);await next();
  const version='qa-team-'+Date.now();await wizard.getByLabel(/^版本名/).fill(version);await wizard.getByRole('button',{name:'检查并提交',exact:true}).click();
  await wizard.getByText('已进入策略库').waitFor({timeout:30000});await page.screenshot({path:path.join(output,'upload.png')});
  await page.waitForFunction(name=>[...document.querySelector('#red-select').options].some(o=>o.value===name),version,{timeout:30000});
  await wizard.getByRole('button',{name:'在策略库查看',exact:true}).click();await page.locator('.sg-card').first().waitFor({timeout:30000});
  assert.deepEqual(errors,[]);assert.ok(stateRequests.length<=2,'Realtime must use WebSocket rather than HTTP polling');
  const wsMessages=(await diagnostics()).wsMessages;assert.ok(wsMessages>20);
  console.log(JSON.stringify({browserErrors:errors,gltfAssets:[...assets],httpStateRequests:stateRequests.length,websocketMessages:wsMessages,videoBytes:fs.statSync(path.join(output,'broadcast.mp4')).size,winner:data.result.winner,ticks:data.actions.length,policyErrors:data.result.policy_errors,submission:version,output},null,2));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exit(1);});
