// Actual browser input. Observe the public simulation worker and sealed inputs,
// never synthesize game commands or mutate a frame. Use a fresh room per run.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const base=process.argv[2]||'http://127.0.0.1:18767/';
const out=fs.mkdtempSync(path.join(os.tmpdir(),'arena-controls-'));
const button=(page,name)=>page.getByRole('button',{name,exact:true});
function observe(seat){
  const log=window.trace={frames:[],actions:[],errors:[]};
  window.Worker=class extends window.Worker{
    constructor(...args){
      super(...args);
      this.addEventListener('message',({data})=>{
        if(data?.type!=='frame')return;
        const {tick,robots,events}=data.frame;
        const {x,y,z,grounded,ammo,heat,aim,pitch,heading,posture,supercap_energy_j:cap}=robots.find(r=>r.id===seat);
        log.frames.push({tick,x,y,z,grounded,ammo,heat,aim,pitch,heading,posture,cap,
          events:events.filter(e=>e.robot===seat).map(e=>e.type)});
      });
    }
  };
  window.WebSocket=class extends window.WebSocket{
    constructor(...args){
      super(...args);
      this.addEventListener('message',({data})=>{
        const msg=JSON.parse(data);
        if(msg.error)log.errors.push(msg.error);
        for(const e of msg.inputs||[])if(e.seat===seat)log.actions.push({tick:e.tick,...JSON.parse(e.payload)});
      });
    }
  };
}
(async()=>{
  const browser=await chromium.launch({executablePath:process.env.CHROME_EXECUTABLE||undefined,headless:true,
    args:[process.platform==='darwin'?'--use-angle=metal':'--use-angle=swiftshader','--enable-unsafe-swiftshader','--disable-backgrounding-occluded-windows']});
  console.log('Evidence',out);
  const pages=[],errors=[];
  const last=p=>p.evaluate(()=>trace.frames.at(-1));
  const shotCount=p=>p.evaluate(()=>trace.frames.filter(f=>f.events.includes('shot')).length);
  const wait=(p,check)=>p.waitForFunction(check,undefined,{timeout:8000});
  try{
    for(const [id,name] of [['red-3','步兵测试'],['blue-7','哨兵测试']]){
      const p=await browser.newPage({viewport:{width:1360,height:800}});
      pages.push(p);
      p.on('pageerror',e=>errors.push(e.message));
      await p.addInitScript(observe,id);
      await p.goto(base,{waitUntil:'domcontentloaded'});
      await p.getByPlaceholder(/输入昵称/).fill(name);
    }
    const [a,b]=pages;
    await button(a,'创建房间').click();
    await b.getByRole('textbox',{name:'房间码'}).fill(await a.locator('.ol-code>span').textContent());
    await button(b,'加入房间').click();
    await button(a,'加入红方3 号').click();
    await button(b,'加入蓝方7 号').click();
    await Promise.all(pages.map(async p=>{
      await button(p,'准备').click({timeout:90000});
      await p.locator('dialog.record-choice[open] #record-no').click();
      await p.mouse.move(680,400);
    }));
    await button(a,'开始比赛').click();
    await wait(a,()=>trace.frames.at(-1)?.tick>=23);
    const start=await last(a);
    assert.equal(start.ammo,50,'opening local purchase');
    await a.keyboard.press('Space');
    for(let i=0;i<4;i++){await a.mouse.click(680,400);await a.waitForTimeout(215);}
    await a.waitForTimeout(180);
    const shot=await last(a);
    const jump=await a.evaluate(()=>{
      const f=trace.frames,at=f.findIndex(v=>v.events.includes('jump'));
      return {tick:f[at]?.tick,air:at>=0&&f.slice(at).some(v=>!v.grounded),
        height:at<0?0:Math.max(...f.slice(at).map(v=>v.z))-f[at].z};
    });
    console.log('Infantry',start.ammo,'after taps',shot.ammo,'shot events',await shotCount(a),'jump',jump);
    assert.ok(jump.air&&jump.height>.04,'jump must lift the chassis');
    assert.ok(start.ammo-shot.ammo>=4&&shot.heat>0&&await shotCount(a)>=4,'all four clicks should fire');
    await a.mouse.down();await a.waitForTimeout(390);await a.mouse.up();
    await a.waitForTimeout(260);
    const burst=await last(a);
    assert.ok(burst.ammo<shot.ammo-1,'held trigger should fire repeatedly');
    await a.screenshot({path:path.join(out,'pilot.png')});
    await a.keyboard.down('ArrowLeft');await a.keyboard.down('ArrowDown');
    await a.waitForTimeout(260);await a.keyboard.up('ArrowLeft');await a.keyboard.up('ArrowDown');
    await a.waitForTimeout(220);
    const aimed=await last(a);
    assert.ok(Math.abs(aimed.aim-burst.aim)>.02&&Math.abs(aimed.pitch-burst.pitch)>.01,'aim and pitch');
    for(const key of ['w','c','Shift'])await a.keyboard.down(key);
    await a.waitForTimeout(550);
    for(const key of ['Shift','c','w'])await a.keyboard.up(key);
    await a.keyboard.down('x');await a.waitForTimeout(250);await a.keyboard.up('x');
    await a.keyboard.down('f');await a.waitForTimeout(250);await a.keyboard.up('f');
    const moved=await last(a);
    assert.ok(Math.hypot(moved.x-aimed.x,moved.y-aimed.y)>.04&&moved.cap<aimed.cap,'chassis and supercap');
    const cmds=await a.evaluate(()=>trace.actions.map(p=>p.action).filter(Boolean));
    assert.ok(cmds.some(c=>c.power===200&&c.yaw_rate&&c.move.some(Boolean))&&cmds.some(c=>c.brake)&&cmds.some(c=>c.climb),'spin, boost, move, brake and climb inputs');
    console.log('Burst ammo',burst.ammo,'movement',Math.hypot(moved.x-aimed.x,moved.y-aimed.y),'cap',moved.cap);
    await a.keyboard.press('h');await a.locator('.pilot-store').waitFor();
    await button(a,'关闭购买').click();
    await b.keyboard.press('y');
    const old=(await last(b)).posture;
    const choice=old==='defense'?'进攻':'防御';
    await b.locator('.pilot-posture-options button').filter({hasText:choice}).first().click();
    await b.waitForFunction(prev=>trace.frames.at(-1).posture!==prev,old,{timeout:8000});
    console.log('Sentry posture',old,'->',(await last(b)).posture);
    const beforeJump=(await last(b)).tick;
    await b.keyboard.press('Space');
    await b.waitForFunction(tick=>trace.frames.some(f=>f.tick>tick&&f.events.includes('jump')),beforeJump,{timeout:4000});
    await b.waitForFunction(tick=>trace.frames.some(f=>!f.grounded&&f.tick>=trace.frames.find(t=>t.tick>tick&&t.events.includes('jump')).tick),beforeJump,{timeout:4000});
    const beforeShot=(await last(b)).tick;
    await b.mouse.click(680,400);
    await b.waitForFunction(tick=>trace.frames.some(f=>f.tick>tick&&f.events.includes('shot')),beforeShot,{timeout:4000});
    await b.keyboard.press('p');await button(b,'交还策略托管').click();
    await button(b,'回到驾驶席').click();
    await b.locator('.oa-identity strong').filter({hasText:'驾驶中'}).waitFor();
    for(const p of pages)assert.deepEqual(await p.evaluate(()=>trace.errors),[]);
    assert.deepEqual(errors,[]);
    console.log('Sentry jump, shot, handoff and retake passed');
  }finally{
    for(const [i,p] of pages.entries()){
      const trace=await p.evaluate(()=>window.trace).catch(()=>null);
      if(trace)fs.writeFileSync(path.join(out,i+'.json'),JSON.stringify(trace));
      if(await p.evaluate(()=>!!document.pointerLockElement).catch(()=>false))await p.keyboard.press('p');
      if(await button(p,'离开房间').isVisible()){
        await button(p,'离开房间').click({timeout:2500}).catch(()=>{});
        if(await button(p,'确认离开').isVisible())await button(p,'确认离开').click({timeout:2500}).catch(()=>{});
      }
    }
    await browser.close();
  }
})().catch(e=>{console.error(e);process.exitCode=1});
