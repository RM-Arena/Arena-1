// Run against a local, built server: node scripts/online_e2e.cjs http://127.0.0.1:8766
// Optionally set ARENA_DESKTOP_URL to also verify the offline menu and custom server path.
// ARENA_TEST_ASTRA=red|blue|both|watch selects the sides or a pilot-free exhibition.
// ARENA_TEST_FULL_MATCH=1 verifies cloud invitation, synchronization and room reset.
// ARENA_TEST_RECORD=1 records the host only and checks the local WebM on stop.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const url=process.argv[2]||'http://127.0.0.1:8766';
const desktop=process.env.ARENA_DESKTOP_URL;
const fullMatch=process.env.ARENA_TEST_FULL_MATCH==='1';
const recordHost=process.env.ARENA_TEST_RECORD==='1';
const teamTest=process.env.ARENA_TEST_ASTRA||'';
const watching=teamTest==='watch';
const astra='gpt63_astra_persistent';
assert.ok(['','red','blue','both','watch'].includes(teamTest));
const redAstra=['red','both','watch'].includes(teamTest);
const blueAstra=['blue','both','watch'].includes(teamTest);
const redSeat=redAstra?3:2,blueSeat=blueAstra?7:2;
const output=fs.mkdtempSync(path.join(os.tmpdir(),'arena-online-'));
const button=(p,name)=>p.getByRole('button',{name,exact:true});

async function confirmRound(page,action,answer){
  await button(page,action).click({timeout:90000});
  await page.locator('dialog.record-choice[open] #record-'+answer).click();
  await page.locator('dialog.record-choice[open]').waitFor({state:'hidden'});
}

// The two cloud clients may emit different ticks while catching up. Compare
// public measurements only where both emitted, and the full result at the end.
function observeCloudMatch(){
  const probe=window.arenaTest={samples:{},final:null};
  Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>{probe.invite=text;}}});
  window.Worker=class extends window.Worker{
    constructor(...args){
      super(...args);
      this.addEventListener('message',({data})=>{
        if(data?.type!=='frame')return;
        const f=data.frame;
        probe.samples[f.tick]=JSON.stringify([f.bases.red.hp,f.bases.blue.hp,f.outposts.red.hp,
          f.outposts.blue.hp,f.teams.red.control,f.teams.blue.control]);
        if(f.status==='finished')probe.final=f;
      });
    }
  };
}

async function finishCloudMatch(pages){
  if(!watching)for(const p of pages){
    await p.keyboard.press('p');
    await button(p,'交还策略托管').click();
    await button(p,'回到驾驶席').waitFor();
  }
  console.log('Both automatic controllers playing through the end of the match');
  await Promise.all(pages.map(p=>p.locator('.oa-final').waitFor({timeout:510000})));
  const [a,b]=await Promise.all(pages.map(p=>p.evaluate(()=>window.arenaTest)));
  assert.ok(a.final?.tick>0&&b.final?.tick>0);
  assert.deepEqual(a.final,b.final);
  const ticks=Object.keys(a.samples).filter(k=>k in b.samples);
  assert.ok(ticks.length>=a.final.tick/12,'Too few common ticks to check synchronization');
  for(const tick of ticks)assert.equal(a.samples[tick],b.samples[tick],'Diverged at tick '+tick);
  console.log('Matching result',a.final.tick,a.final.winner,a.final.reason,'shared samples',ticks.length);
  await button(pages[0],'返回房间').click();
  for(const p of pages){
    await p.locator('.ol-room').waitFor();
    if(!watching)await button(p,'准备').waitFor();
    if(teamTest){
      assert.equal(await p.getByLabel('红方指挥方式').inputValue(),redAstra?astra:'cards');
      assert.equal(await p.getByLabel('蓝方指挥方式').inputValue(),blueAstra?astra:'cards');
    }
  }
  console.log('Both clients back in the lobby');
}

(async()=>{
  const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE||undefined,
    args:[process.platform==='darwin'?'--use-angle=metal':'--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-backgrounding-occluded-windows']});
  const pages=[],errors=[];
  const downloadsByPage=[[],[]];
  const cold=process.env.ARENA_TEST_COLD_START==='1';
  let continueLoad,webEdition=false;
  const downloads=new Promise(resolve=>{continueLoad=resolve;});
  console.log('Screenshots',output);
  try{
    for(const [i,name] of ['红方选手','蓝方选手'].entries()){
      const page=await browser.newPage({viewport:{width:1180,height:720}});
      await require('./qa_frontend.cjs')(page);
      pages.push(page);
      if(fullMatch)await page.addInitScript(observeCloudMatch);
      if(i===1&&cold){
        // Hold just the second pilot's card bundle while both players take
        // seats, simulating a cold cache on a much slower connection.
        await page.context().route('**/cards.json',async route=>{
          await downloads;
          await route.continue();
        });
      }
      page.on('pageerror',e=>{console.log('page error',i,e.message);errors.push(e.message);});
      page.on('download',file=>downloadsByPage[i].push(file));
      page.on('request',request=>{
        const route=new URL(request.url()).pathname;
        if(request.method()==='POST'&&(/\/api\/(?:video-export|matches\/[^/]+\/video)/.test(route)
          ||request.headers()['content-type']?.startsWith('video/')))errors.push('Unexpected recording upload: '+route);
      });
      page.on('websocket',ws=>{
        if(new URL(ws.url()).pathname!=='/api/online/ws')return;
        ws.on('framereceived',({payload})=>{
          const data=JSON.parse(String(payload));
          if(data.type==='error'||data.error)errors.push(data.error||data.message);
        });
      });
      page.on('response',r=>{
        if(new URL(r.url()).pathname==='/game/models.json')webEdition=true;
        if(r.status()>=400&&r.url().endsWith('.glb'))errors.push(r.status()+' '+r.url());
      });
      if(fullMatch&&i===1)continue; // Load this browser from the actual invitation.
      await page.goto(i===0&&desktop?desktop:url,{waitUntil:'domcontentloaded'});
      if(i===0&&desktop){
        await page.locator('.home-menu-item').filter({hasText:'在线对战'}).click();
        await page.getByPlaceholder(/默认本站/).fill(url);
      }
      await page.getByPlaceholder(/输入昵称/).fill(name);
    }
    const [a,b]=pages;
    await button(a,'使用说明').click();
    await a.locator('#ug-topic').filter({hasText:'房间码'}).waitFor();
    await button(a,'返回大厅').click();
    await a.screenshot({path:path.join(output,'entry.png')});
    await button(a,'创建房间').click();
    const code=await a.locator('.ol-code>span').textContent();
    assert.match(code,/^[A-Z0-9]{6}$/);
    const codeInput=b.getByRole('textbox',{name:'房间码'});
    if(fullMatch){
      await button(a,'复制邀请链接').click();
      const invite=new URL(await a.evaluate(()=>window.arenaTest.invite));
      assert.equal(invite.origin,new URL(url).origin);
      assert.equal(invite.search,'');
      assert.equal(invite.hash,'#room='+code);
      await b.goto(invite.href,{waitUntil:'domcontentloaded'});
      await b.getByPlaceholder(/输入昵称/).fill('蓝方选手');
      assert.equal(await codeInput.inputValue(),code);
    }else await codeInput.fill(code);
    await button(b,'加入房间').click();
    await b.locator('.ol-code>span').waitFor();
    if(webEdition){
      for(const page of pages){
        assert.equal(await page.getByLabel('红方指挥方式').inputValue(),astra);
        assert.equal(await page.getByLabel('蓝方指挥方式').inputValue(),'claude_opus56_blitz');
        for(const [team,hangar] of [['red','2763'],['blue','2761']]){
          const models=page.locator('.ol-team.'+team+' .ol-fixed-model b');
          assert.deepEqual(await models.allTextContents(),['2712','305','305',hangar,'2772']);
        }
      }
      await a.screenshot({path:path.join(output,'defaults.png')});
      // Exercise the card controls and seat migration below from the original decks.
      for(const label of ['红方指挥方式','蓝方指挥方式']){
        await a.getByLabel(label).selectOption('cards');
        for(const page of pages)await page.waitForFunction(name=>
          document.querySelector('[aria-label="'+name+'"]')?.value==='cards',label);
      }
      console.log('Default Astra vs Opus rosters and both card decks verified');
    }
    if(!watching){
      await button(b,'加入蓝方2 号').click();
      await button(a,'加入红方2 号').click();
      await button(b,'让出蓝方2 号').waitFor();
      await button(a,'让出红方2 号').waitFor();
    }
    await a.getByLabel('红方3 号预置策略卡').selectOption('assault');
    await b.waitForFunction(()=>document.querySelector('[aria-label="红方3 号预置策略卡"]')?.value==='assault');
    if(teamTest){
      const setSide=async(side,value)=>{
        const label=side+'方指挥方式';
        await a.getByLabel(label).selectOption(value);
        for(const page of pages){
          await page.waitForFunction(([label,value])=>document.querySelector('[aria-label="'+label+'"]')?.value===value,[label,value]);
        }
        const section=a.locator('.ol-team').filter({has:a.getByLabel(label)});
        const active=value===astra;
        assert.equal(await section.locator('.ol-tactic select').count(),active?0:5);
        if(active)assert.deepEqual(await section.locator('.ol-fixed-model b').allTextContents(),['2712','305','305','2763','2772']);
      };
      assert.ok(await b.getByLabel('红方指挥方式').isDisabled());
      await setSide('红',astra);
      if(!watching)await button(a,'让出红方3 号').waitFor();
      await setSide('红','cards');
      assert.equal(await a.getByLabel('红方3 号预置策略卡').inputValue(),'assault');
      if(redAstra)await setSide('红',astra);
      if(blueAstra){
        await setSide('蓝',astra);
        if(!watching){
          await button(b,'换到蓝方7 号').click();
          await button(b,'让出蓝方7 号').waitFor();
          await a.locator('.ol-team.blue .ol-seat[aria-label="蓝方7 号"] .ol-owner').waitFor();
        }
      }
      console.log('Astra roster, pilot migration and restored card selection verified',teamTest);
    }
    await a.screenshot({path:path.join(output,'room.png')});
    const firstAction=watching?'开始比赛':'准备';
    await confirmRound(a,firstAction,'cancel');
    assert.ok(await button(a,firstAction).isVisible(),'cancelling keeps the lobby open without ready/start');
    assert.equal(await button(a,'本局录像').getAttribute('aria-pressed'),'false');
    if(watching){
      continueLoad();
      assert.equal(await button(a,'准备').count(),0);
      await confirmRound(b,'本局录像','no');
      await confirmRound(a,'开始比赛',recordHost?'yes':'no');
      for(const page of pages){
        await page.waitForFunction(()=>Number(document.querySelector('#viewport[data-seat=spectator]')?.dataset.tick)>100);
        await page.locator('.oa-identity strong').filter({hasText:'观战'}).waitFor();
      }
      console.log('Astra exhibition running with no occupied seats');
      await a.keyboard.press('f');
      await a.waitForFunction(()=>!!document.fullscreenElement);
      await require('./spectator_camera.cjs')(a);
      await a.keyboard.press('f');
      await a.waitForFunction(()=>!document.fullscreenElement);
      console.log('Spectator fullscreen verified');
    }else{
      await confirmRound(a,'准备',recordHost?'yes':'no');
      if(cold){
        await b.getByText('加载仿真和策略中…').waitFor();
        assert.ok(await button(b,'准备').isDisabled());
        assert.ok(await button(a,'开始比赛').isDisabled());
        console.log('Slow pilot protected before countdown');
        continueLoad();
      }
      await confirmRound(b,'准备','no');
      await button(a,'开始比赛').click();
      console.log('Room ready, starting match');
      for(const [i,page] of pages.entries()){
        await page.locator(`#viewport[data-seat="${i?'blue':'red'}-${i?blueSeat:redSeat}"][data-phase=playing] canvas`).first().waitFor({timeout:50000});
        await page.locator('.oa-identity strong').filter({hasText:'驾驶中'}).waitFor();
        await page.waitForFunction(()=>Number(document.querySelector('#viewport')?.dataset.tick)>50);
        if(!i)console.log('Render baseline',await page.evaluate(()=>window.arenaRender));
        await page.keyboard.down('w');
        await page.waitForTimeout(300);
        await page.keyboard.up('w');
        if(!i){
          const perf=await page.evaluate(async()=>{
            const times=[];let last=performance.now();
            do{const time=await new Promise(resolve=>requestAnimationFrame(resolve));times.push(time-last);last=time;}
            while(times.length<120&&times.reduce((a,b)=>a+b,0)<4000);
            times.shift();times.sort((a,b)=>a-b);
            return {frames:times.length,median:times[Math.floor(times.length/2)],p95:times[Math.floor(times.length*.95)],calls:window.arenaRender?.calls,dpr:window.arenaRender?.effectiveDpr};
          });
          console.log('Local frame times (ms)',perf);
        }
        await page.screenshot({path:path.join(output,`pilot-${i}.png`)});
      }
      console.log('Both drivers active');
      await a.keyboard.press('p');
      await button(a,'交还策略托管').click();
      await button(a,'回到驾驶席').waitFor();
      await b.locator('.oa-identity small').filter({hasText:`红方 ${redSeat} 号托管`}).waitFor();
      if(redAstra)await a.locator('.oa-identity strong').filter({hasText:'Astra 托管'}).waitFor();
      await button(a,'回到驾驶席').click();
      await a.locator('.oa-identity strong').filter({hasText:'驾驶中'}).waitFor();
      console.log('Manual handoff and retake verified');
      const before=Number(await a.locator('#viewport').getAttribute('data-tick'));
      const offline=process.env.ARENA_TEST_OUTAGE==='1';
      if(offline)await b.context().setOffline(true);
      else await b.goto('about:blank');
      await a.locator('.oa-identity small').filter({hasText:`蓝方 ${blueSeat} 号托管`}).waitFor();
      assert.ok(Number(await a.locator('#viewport').getAttribute('data-tick'))>before);
      if(offline){
        // Remain offline through the first retry. Transient errors must not
        // invalidate a legitimate driver's resume token.
        await a.waitForTimeout(8500);
        await b.context().setOffline(false);
      }else await b.goto(url,{waitUntil:'domcontentloaded'});
      await b.locator(`#viewport[data-seat="blue-${blueSeat}"]`).waitFor();
      await b.locator('.oa-identity strong').filter({hasText:'驾驶中'}).waitFor();
      await a.locator('.oa-identity small').filter({hasText:`蓝方 ${blueSeat} 号托管`}).waitFor({state:'hidden'});
      await b.waitForFunction(tick=>Number(document.querySelector('#viewport')?.dataset.tick)>tick,before);
      console.log('Disconnect timeout and rejoin verified');
    }
    if(recordHost)await a.locator('.oa-recording').waitFor();
    else assert.equal(await a.locator('.oa-recording').count(),0);
    assert.equal(await b.locator('.oa-recording').count(),0);
    const guardsClose=page=>page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})));
    assert.equal(await guardsClose(a),recordHost);
    assert.equal(await guardsClose(b),false);
    if(fullMatch){
      await finishCloudMatch(pages);
      // The previous choice must never carry over into a second match.
      await confirmRound(a,firstAction,'cancel');
    }
    for(const page of pages){
      // Retaking the cockpit can lock the pointer to the canvas. Open the pilot menu to release it.
      if(await page.evaluate(()=>!!document.pointerLockElement)){
        await page.keyboard.press('p');
        await page.waitForFunction(()=>!document.pointerLockElement);
      }
      await button(page,'离开房间').click();
      if(!fullMatch)await button(page,'确认离开').click();
      await button(page,'创建房间').waitFor();
    }
    if(recordHost){
      await a.locator('.oa-files').waitFor({timeout:30000});
      const file=downloadsByPage[0][0]??await a.waitForEvent('download',{timeout:30000});
      const local=await file.path();
      assert.match(file.suggestedFilename(),/\.webm$/);
      assert.ok(fs.statSync(local).size>30000);
      const fd=fs.openSync(local,'r'),header=Buffer.alloc(4);
      try{fs.readSync(fd,header,0,4,0);}finally{fs.closeSync(fd);}
      assert.equal(header.toString('hex'),'1a45dfa3','expected WebM EBML signature');
      await a.locator('.oa-files summary').click();
      await a.getByRole('button',{name:/下载录像/}).first().waitFor();
      console.log('Local WebM saved with retry available',fs.statSync(local).size);
    }
    assert.deepEqual(downloadsByPage.map(files=>files.length),[recordHost?1:0,0]);
    assert.equal(await guardsClose(a),false);
    if(desktop){
      await button(a,'主页').click();
      await a.locator('.home-menu-item').filter({hasText:'自由对战'}).waitFor();
    }
    assert.deepEqual(errors,[]);
    console.log('Online smoke test passed');
  }catch(e){
    for(const [i,p] of pages.entries()){
      console.error('Page',i,(await p.locator('body').innerText({timeout:2000}).catch(()=>'' )).slice(-800));
      await p.screenshot({path:path.join(output,`failure-${i}.png`),timeout:5000}).catch(()=>{});
    }
    throw e;
  }finally{continueLoad();await browser.close();}
})().catch(err=>{console.error(err);process.exitCode=1;});
