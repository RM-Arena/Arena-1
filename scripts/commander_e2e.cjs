// Run after bun run build. Offline by default. Explicit --openai uses a
// fresh Electron profile and up to four billable requests per team.
// Add --dual to exercise two separate schedules (up to 8 + 2 calls per team).
const {_electron:electron}=require('playwright');
const assert=require('node:assert/strict'),http=require('node:http'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const root=path.resolve(__dirname,'..');
const output=fs.mkdtempSync(path.join(os.tmpdir(),'arena-cmd-desktop-'));
const openai=process.argv.includes('--openai');
const dual=process.argv.includes('--dual');
const globalModels={red:'gpt-6.2-sol',blue:'gpt-6.3-astra'};
const intervals={red:[2,9],blue:[2.5,11]};
const models=openai?{red:'gpt-6-luna',blue:dual?'gpt-6-luna':'gpt-6.1-terra'}:{red:'qwen-red',blue:'qwen-blue'};
const calls={red:0,blue:0},errors=[],secret=openai?process.env.OPENAI_API_KEY?.trim():'local-qa-token-'+Date.now();
const server=http.createServer(async (req,res)=>{
  try{
    let data='';
    for await (const chunk of req)data+=chunk;
    const body=JSON.parse(data),obs=JSON.parse(body.messages[1].content),team=obs.team;
    assert.equal(req.url,'/v1/chat/completions');
    assert.equal(body.model,'qwen-'+team);
    assert.equal(req.headers.authorization,'Bearer '+secret);
    const n=++calls[team];
    const orders=n%2?{'3':'outpost','4':'home','7':'support'}:{'3':'raid','4':'relief','7':'outpost'};
    const plan=n%2?'抢占前哨，哨兵支援前场':'步兵侧袭，四号回防基地';
    await new Promise(resolve=>setTimeout(resolve,170));
    res.writeHead(200,{'Content-Type':'application/json'});
    res.end(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify({plan,orders})}}]}));
  }catch(e){errors.push(e.message);res.writeHead(400);res.end();}
});
(async()=>{
  let app,page;
  console.log('QA files',output);
  try{
    if(dual&&!openai)throw Error('Dual live test requires --openai --dual');
    if(openai)assert.ok(secret?.trim(),'Set OPENAI_API_KEY in the launching shell');
    else await new Promise(r=>server.listen(0,'127.0.0.1',r));
    const env={...process.env,RMUC_DESKTOP_DATA:output,RMUC_STRATEGY_UPDATES:'0'};
    for(const key of Object.keys(env))if(/api_key|ELECTRON_RUN_AS_NODE/i.test(key))delete env[key];
    if(openai)env.OPENAI_API_KEY=secret;
    app=await electron.launch({args:[root,'--mute-audio'],cwd:root,env,timeout:40000});
    page=await app.firstWindow();
    page.setDefaultTimeout(18000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.waitForFunction(()=>window.arenaDiagnostics?.().connected);
    const url=new URL(page.url()).origin;
    const button=name=>page.getByRole('button',{name,exact:true});
    const shot=name=>page.screenshot({path:path.join(output,name+'.png')});
    await page.locator('#app-nav').getByRole('button',{name:'RM 对战'}).click();
    await page.locator('#viewport canvas').waitFor();
    for(const [team,side] of [['red','红方'],['blue','蓝方']]){
      await button(side+' LLM 指挥官设置').click();
      const form=page.locator('.commander-setup');
      await form.getByRole('button',{name:dual?'双层指挥':openai?'OpenAI':'本地服务',exact:true}).click();
      const endpoint=form.getByLabel('API 根地址',{exact:false}),key=form.getByLabel('API Key',{exact:true});
      if(openai){
        assert.equal(await endpoint.inputValue(),'https://api.openai.com/v1');
        assert.ok(!(await key.inputValue()));
        assert.match(await key.getAttribute('placeholder'),/OPENAI_API_KEY/);
      }else{
        await endpoint.fill('http://127.0.0.1:'+server.address().port+'/v1');
        await key.fill(secret);
      }
      if(dual){
        assert.equal(await form.getByLabel('战术模型 ID').inputValue(),models[team]);
        assert.equal(await form.getByLabel('全局模型 ID').inputValue(),globalModels.red);
        await form.locator('.cs-models button[value="'+globalModels[team]+'"]').click();
        assert.equal(await form.getByLabel('全局模型 ID').inputValue(),globalModels[team]);
        await form.getByLabel('战术间隔').fill(String(intervals[team][0]));
        await form.getByLabel('全局间隔').fill('1');
        assert.ok(await button('保存并启用').isDisabled());
        await form.getByLabel('全局间隔').fill(String(intervals[team][1]));
        await form.getByLabel('战术调用上限').fill('8');
        await form.getByLabel('全局调用上限').fill('2');
      }else if(openai){
        const input=form.getByLabel('模型 ID');
        assert.equal(await input.inputValue(),'gpt-6-luna');
        for(const model of ['gpt-6.2-sol','gpt-6.3-astra',models[team]]){
          await form.locator('.cs-models button[value="'+model+'"]').click();
          assert.equal(await input.inputValue(),model);
        }
      }else await form.getByLabel('模型 ID').fill(models[team]);
      if(!dual){
        await form.getByLabel('规划间隔',{exact:true}).fill(openai?'3':'1.5');
        await form.getByLabel('单局调用上限',{exact:true}).fill(openai?'4':'5');
      }
      if(team==='red')await shot('setup');
      await button('保存并启用').click();
      await form.waitFor({state:'hidden'});
    }
    await shot('match');
    assert.equal(await page.locator('.cmd-setup-button[aria-pressed=true]').count(),2);
    const response=page.waitForResponse(r=>r.url().endsWith('/api/start'));
    await page.click('#start');await page.click('#record-no');
    const start=await response,info=await start.json();
    assert.ok(start.ok(),'Desktop start HTTP '+start.status());
    if(openai)assert.ok(!start.request().postData().includes('api_key'));
    await button('仅观战').click();await button('跳过').click();
    if(openai){
      const state=await (await fetch(url+'/api/state')).json();
      for(const team of ['red','blue']){
        assert.equal(state.metadata.commanders[team].calls,0);
        if(dual)assert.equal(state.metadata.commanders[team].strategy.calls,0);
      }
    }else assert.deepEqual(calls,{red:0,blue:0});
    if(openai){
      // Real models can produce identical text, or miss a window as a position changes hands.
      const deadline=Date.now()+(dual?32000:24000);
      while(Date.now()<deadline){
        const state=await (await fetch(url+'/api/state')).json();
        const reports=Object.values(state.metadata?.commanders||{});
        if(reports.length===2&&reports.every(r=>dual?
          r.events.some(e=>e.type==='applied'&&e.strategy_revision===2):r.applied>=2||r.failed))break;
        await page.waitForTimeout(350);
      }
    }else await page.locator('.bc-command').filter({hasText:'四号回防'}).first().waitFor();
    await page.click('#pause');
    await page.waitForFunction(()=>document.querySelector('#match-state')?.textContent.includes('暂停'));
    assert.equal(await page.locator('.bc-mission').count(),10);
    await shot('hud');
    await page.locator('.bc-cards.blue .bc-command').click();
    await page.locator('.panel-command .cmd-team.blue').waitFor();
    assert.equal(await page.locator('.cmd-list button').count(),5);
    await page.locator('.cmd-switch button.red').click();
    await page.locator('.panel-command .cmd-team.red').waitFor();
    if(dual){
      const red=page.locator('.cmd-team.red');
      assert.equal(await red.locator('.cmd-strategy .cmd-model').innerText(),globalModels.red);
      assert.equal(await red.locator('.cmd-tactics .cmd-model').innerText(),models.red);
      assert.match(await red.locator('.cmd-tactics .cmd-cadence').innerText(),/2 秒/);
    }
    await page.waitForTimeout(450);
    await shot('panel');
    await page.locator('[data-panel=command]').click();
    await page.click('#stop');
    const record=url+'/api/replays/'+info.match_id;
    let replay,raw;
    for(let i=0;i<100;i++){
      const r=await fetch(record);
      if(r.ok){raw=await r.text();replay=JSON.parse(raw);break;}
      await page.waitForTimeout(100);
    }
    assert.ok(replay?.metadata?.commanders);
    assert.ok(!JSON.stringify(replay).includes(secret));
    assert.ok(!JSON.stringify(await page.context().storageState()).includes(secret));
    assert.ok(!JSON.stringify(await (await fetch(url+'/api/state')).json()).includes(secret));
    if(openai){
      assert.equal(replay.result.policy_errors,0);
      for(const team of ['red','blue']){
        const r=replay.metadata.commanders[team];
        assert.equal(r.model,models[team]);
        console.log(team,r.model,{calls:r.calls,applied:r.applied,failed:r.failed,changes:r.changes});
        assert.ok(r.calls>0&&r.calls<=(dual?8:4)&&r.applied>=2&&r.failed===0);
        if(dual){
          const strategy=r.strategy;
          assert.equal(strategy.model,globalModels[team]);
          assert.equal(strategy.plan_interval,intervals[team][1]);
          assert.equal(r.plan_interval,intervals[team][0]);
          assert.equal(strategy.calls,2);
          assert.ok(strategy.applied>=1&&strategy.failed===0);
          const revisions=strategy.events.filter(e=>e.type==='applied');
          assert.ok(r.events.some(e=>e.type==='applied'&&e.strategy_revision>0));
          for(const e of r.events.filter(e=>e.type==='applied'&&e.strategy_revision)){
            assert.ok(revisions.some(s=>s.revision===e.strategy_revision&&s.tick<=e.basis_tick));
          }
        }
        assert.equal(r.events.filter(e=>e.type==='applied').length,r.applied);
        assert.equal(r.events.filter(e=>e.type==='requested').length,r.calls);
        assert.equal(r.events.filter(e=>['applied','failed','stale','cancelled'].includes(e.type)).length,r.calls);
      }
      fs.writeFileSync(path.join(output,'openai-replay.json'),raw);
    }
    const plans=replay.metadata.commanders.red.events.filter(e=>e.type==='applied');
    assert.ok(plans.length>=2);
    const finished={...calls};
    await button('比赛与回放').click();
    await page.locator('.match-actions .play').first().click();
    await page.locator('#live').waitFor();
    const seek=async tick=>{
      const slider=page.locator('#timeline');
      await slider.focus();
      await slider.press('Home');
      await slider.fill(String(tick));
    };
    // A keyboard seek dismisses the pre-roll and pauses at the selected tick.
    await seek(plans[1].tick);
    await page.locator('.bc-cards.red .bc-command').filter({hasText:plans[1].plan}).waitFor();
    if(!await page.locator('.panel-command').count())await page.locator('[data-panel=command]').click();
    await page.locator('.cmd-team.red .cmd-history button').nth(1).click();
    await page.locator('.bc-cards.red .bc-command').filter({hasText:plans[0].plan}).waitFor();
    assert.equal(await page.locator('.cmd-team.red .cmd-history button').count(),1);
    assert.equal(await page.locator('.bc-cards.red .bc-mission').count(),5);
    assert.equal(await page.locator('#timeline').inputValue(),String(plans[0].tick));
    await page.waitForTimeout(450);
    await shot('replay');
    if(dual){
      const strategy=replay.metadata.commanders.red.strategy;
      const globalPlans=strategy.events.filter(e=>e.type==='applied');
      await seek(plans.at(-1).tick);
      await page.locator('.cmd-team.red .cmd-strategy-history button').last().click();
      assert.equal(await page.locator('#timeline').inputValue(),String(globalPlans[0].tick));
      assert.equal(await page.locator('.cmd-strategy-history button').count(),1);
      assert.equal(await page.locator('.cmd-strategy .cmd-plan p').innerText(),globalPlans[0].plan);
      await shot('global-replay');
    }
    if(openai){
      const state=await (await fetch(url+'/api/state')).json();
      assert.equal(state.busy,false);
      assert.equal(state.match_id,info.match_id);
      for(const team of ['red','blue'])assert.equal(state.metadata.commanders[team].calls,replay.metadata.commanders[team].calls);
    }else assert.deepEqual(calls,finished);
    assert.deepEqual(errors,[]);
    console.log('Desktop commander passed',openai?'OpenAI':finished,info.match_id);
  }catch(e){
    if(!openai&&page&&!page.isClosed()){
      await page.screenshot({path:path.join(output,'failure.png')}).catch(()=>{});
      console.log((await page.locator('body').innerText().catch(()=>'' )).slice(-500),errors);
    }
    throw e;
  }finally{
    if(app)await app.close();
    if(server.listening)server.close();
  }
})().catch(e=>{console.error(openai?'OpenAI desktop check failed. Check the model, credentials and request limits.':e);process.exitCode=1;});
