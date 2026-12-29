// After bun run build, run with node scripts/language_e2e.cjs.
// Isolated data, offline strategies, no paid inference.
const {_electron}=require('playwright');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'..');
const data=fs.mkdtempSync(path.join(os.tmpdir(),'arena-language-'));
const env={...process.env,RMUC_DESKTOP_DATA:data,RMUC_STRATEGY_UPDATES:'0'};
for(const k of Object.keys(env))if(/api_key|ELECTRON_RUN_AS_NODE/i.test(k))delete env[k];
const errors=[];
async function session(run){
  const app=await _electron.launch({cwd:root,env,args:[root,'--mute-audio'],timeout:40000});
  try{
    const page=await app.firstWindow();
    page.setDefaultTimeout(15000);
    page.on('pageerror',e=>errors.push(e.message));
    await page.waitForFunction(()=>window.arenaDiagnostics?.().connected);
    const button=name=>page.getByRole('button',{name,exact:true});
    const locale=async lang=>page.waitForFunction(value=>document.documentElement.lang===value,lang);
    await run(page,button,locale,app);
    assert.deepEqual(errors,[]);
  } catch(error){console.error(error.stack);console.error((await (await app.firstWindow()).locator("body").innerText()).slice(-320));throw error;} finally {await app.close();}
}
async function run(){
  // Simulate upgrading from a release with no saved locale.
  fs.mkdirSync(path.join(data,'.arena_data'));
  fs.writeFileSync(path.join(data,'desktop-settings.json'),JSON.stringify({sandbox:'trusted-local'}));
  await session(async(page,btn,locale,app)=>{
    await locale('zh-CN');
    const notes=page.locator('.whats-new');
    await notes.locator('.language-switch').click();
    await locale('en');
    assert.match(await notes.innerText(),/LLM Commander/);
    await notes.locator('.sheet-foot button').click();
    await btn('Set up match').waitFor();
    assert.equal(await app.evaluate(({Menu})=>Menu.getApplicationMenu().getMenuItemById('check-for-updates').label),'Check for updates');
    await btn('Training').click();
    const field=page.locator('.training-page input').first();
    await field.fill('alpha7');
    await btn('切换为中文').click();await locale('zh-CN');
    assert.equal(await field.inputValue(),'alpha7');
    await btn('Switch to English').click();await locale('en');
    await page.locator('#app-nav').getByText('RM Battle').click();
    await page.locator('.cmd-setup-button').first().click();
    const setup=page.locator('.commander-setup');
    await setup.locator('button[value="realtime"]').click();
    assert.match(await setup.innerText(),/Practice/);
    await page.keyboard.press('Escape');
    await page.locator('#start').click();await page.locator('#record-no').click();
    await btn('Spectate').click();await btn('Skip').click();
    await page.waitForFunction(()=>window.arenaDiagnostics().tick>20);
    await page.click('#pause');
    const state=async()=>{const r=await page.request.get(new URL('/api/state',page.url()).href);return r.json();};
    await page.waitForFunction(()=>document.querySelector('#match-state')?.innerText.includes('paused'));
    const before=await state();
    await btn('切换为中文').click();await locale('zh-CN');
    await btn('Switch to English').click();await locale('en');
    const after=await state();
    assert.equal(after.match_id,before.match_id); assert.equal(after.frame.tick,before.frame.tick);
    assert.equal(after.paused,true);
    await page.click('#stop');
    await page.waitForFunction(async()=>!(await (await fetch('/api/state')).json()).busy);
  });
  const settings=JSON.parse(fs.readFileSync(path.join(data,'desktop-settings.json'),'utf8'));
  assert.equal(settings.language,'en');assert.equal(settings.sandbox,'trusted-local');
  await session(async(page,btn,locale)=>{
    await locale('en');
    await btn('Replays').click();
    await page.locator('.match-actions .play').first().click();
    await page.locator('#timeline').fill('10');
    await btn('切换为中文').click();await locale('zh-CN');
    await page.locator('#app-nav').getByText('比赛与回放').waitFor();
  });
  console.log('Language switch, live match, native menu, restart and replay passed.');
}
run().catch(e=>{console.error(e.message.slice(0,460));process.exitCode=1;})
  .finally(()=>fs.rmSync(data,{recursive:true,force:true}));
