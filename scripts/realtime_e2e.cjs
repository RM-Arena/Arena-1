// After building: --openai runs a paid vision vs. five-agent match (6 + 15
// requests). Add --hybrid to run a mixed team instead (6 direct + 1 global).
const {_electron}=require('playwright');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..'),hybrid=process.argv.includes('--hybrid');
const folder=fs.mkdtempSync(path.join(os.tmpdir(),'arena-live-'));
const secret=process.env.OPENAI_API_KEY?.trim();
const modes=hybrid?{red:'hybrid'}:{red:'realtime',blue:'multi'};
let stage='launch';
async function run(){
  if(!process.argv.includes('--openai')||!secret)throw Error('Explicit --openai with OPENAI_API_KEY required');
  console.log('QA files',folder);
  const env={...process.env,RMUC_DESKTOP_DATA:folder,RMUC_STRATEGY_UPDATES:'0'};
  for(const k of Object.keys(env))if(/api_key|ELECTRON_RUN_AS_NODE/i.test(k))delete env[k];
  env.OPENAI_API_KEY=secret;
  const app=await _electron.launch({args:[root,'--mute-audio'],env,cwd:root,timeout:40000});
  try{
    const page=await app.firstWindow(),errors=[];
    page.setDefaultTimeout(17000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.waitForFunction(()=>window.arenaDiagnostics?.().connected);
    const url=new URL(page.url()).origin;
    const button=name=>page.getByRole('button',{name,exact:true});
    const shot=async name=>{await page.waitForTimeout(320);await page.screenshot({path:path.join(folder,name+'.png')});};
    const state=async()=>await (await fetch(url+'/api/state')).json();
    await page.locator('#app-nav').getByRole('button',{name:'RM 对战'}).click();
    await page.locator('#viewport canvas').waitFor();
    if(hybrid)await page.locator('#blue-select').selectOption('gemini4_neon');
    for(const [team,mode] of Object.entries(modes)){
      stage='configure '+mode;
      await button((team==='red'?'红方':'蓝方')+' LLM 指挥官设置').click();
      const form=page.locator('.commander-setup');
      await form.locator('.cs-mode button[value="'+mode+'"]').click();
      assert.equal(await form.getByLabel('实时模型 ID').inputValue(),'gpt-6-luna');
      assert.equal(await form.getByLabel('API 根地址',{exact:false}).inputValue(),'https://api.openai.com/v1');
      assert.ok(!(await form.getByLabel('API Key',{exact:true}).inputValue()));
      if(mode==='hybrid'){
        await form.locator('.cs-slots button[value="4"]').click();
        await form.getByLabel('全局调用上限').fill('1');
        assert.equal(await form.getByLabel('全局模型 ID').inputValue(),'gpt-6.2-sol');
      }
      if(mode==='realtime')await button('战术画面').click();
      await form.getByLabel('实时间隔').fill(mode==='multi'?'2':mode==='hybrid'?'0.9':'0.7');
      await form.getByLabel('实时调用上限').fill(mode==='multi'?'15':'6');
      await shot('setup-'+mode);
      await button('保存并启用').click();
      await form.waitFor({state:'hidden'});
    }
    stage='start';
    await shot('match');
    const response=page.waitForResponse(r=>r.url().endsWith('/api/start'));
    await page.click('#start');await page.click('#record-no');
    const res=await response,info=await res.json();
    assert.ok(res.ok()&&!res.request().postData().includes('api_key'));
    await button('仅观战').click();await button('跳过').click();
    stage='receiving control';
    const deadline=Date.now()+24000;
    while(Date.now()<deadline){
      const data=await state();
      if(!data.busy||data.frame.time>=5.35)break;
      await page.waitForTimeout(180);
    }
    await page.click('#pause');
    await page.waitForFunction(()=>document.querySelector('#match-state')?.textContent.includes('暂停'));
    await page.locator('[data-panel=command]').click();
    for(const [t,mode] of Object.entries(modes)){
      stage='inspect '+mode;
      if(!hybrid)await page.locator('.cmd-switch button.'+t).click();
      const side=page.locator('.cmd-team[data-mode="'+mode+'"]');
      await side.locator('.cmd-runtime .cmd-model').waitFor();
      assert.equal(await side.locator('.cmd-list button').count(),5);
      assert.ok((await side.locator('.cmd-runtime .cmd-sensor').innerText()).includes(mode==='realtime'?'战术画面':'紧凑状态'));
      await shot(mode);
    }
    await page.locator('[data-panel=command]').click();
    await page.click('#pause');
    await page.waitForFunction(()=>window.arenaDiagnostics().tick>175);
    await page.click('#stop');
    stage='export';
    let replay,raw;
    for(let n=0;n<100;n++){
      const r=await fetch(url+'/api/replays/'+info.match_id);
      if(r.ok){raw=await r.text();replay=JSON.parse(raw);break;}
      await page.waitForTimeout(150);
    }
    assert.ok(replay&&!JSON.stringify(replay).includes(secret));
    assert.ok(!JSON.stringify(await page.context().storageState()).includes(secret));
    fs.writeFileSync(path.join(folder,'replay.json'),raw);
    assert.equal(replay.result.policy_errors,0);
    for(const [t,mode] of Object.entries(modes)){
      stage='check '+mode;
      const report=replay.metadata.commanders[t],events=report.events,commands=events.filter(e=>e.type==='applied');
      const slots=[...new Set(commands.map(e=>e.slot))].sort();
      console.log(mode,report.calls,report.completed,report.applied,report.failed,slots);
      assert.equal(report.mode,mode);
      assert.deepEqual(slots,mode==='hybrid'?['3','7']:['1','3','4','6','7']);
      assert.equal(report.calls,mode==='multi'?15:6);
      assert.equal(report.calls,report.completed+report.failed+report.cancelled);
      if(mode==='multi'){
        assert.ok(commands.some(e=>e.signal));
        assert.ok(events.some(e=>e.radio?.length));
        assert.ok(replay.actions.some(a=>a.communication?.length));
      }else if(mode==='hybrid'){
        assert.ok(commands.some(e=>e.strategy_revision===1));
        assert.equal(report.strategy.applied,1);
        assert.ok(events.some(e=>e.type==='expired'));
      }else{
        assert.ok(events.some(e=>e.type==='completed'&&e.first_ms<e.latency_ms));
        assert.ok(events.some(e=>e.type==='expired'));
      }
    }
    stage='replay';
    await button('比赛与回放').click();
    await page.locator('.match-actions .play').first().click();
    await page.locator('#live').waitFor();
    const first=replay.metadata.commanders.red.events.find(e=>e.type==='applied');
    const slider=page.locator('#timeline');
    await slider.press('Home');
    await slider.fill(String(first.tick));
    if(!await page.locator('.panel-command').count())await page.locator('[data-panel=command]').click();
    if(!hybrid)await page.locator('.cmd-switch button.red').click();
    await page.locator('.cmd-team.red .cmd-history button').first().waitFor();
    await shot('replay');
    await slider.fill('1');
    assert.equal(await page.locator('.cmd-team.red .cmd-history button').count(),0);
    assert.ok(!errors.length);
    console.log('Realtime desktop passed',replay.frames.length-1);
  }finally{await app.close();}
}
run().catch(()=>{console.error('Realtime desktop check failed at',stage);process.exitCode=1;});
