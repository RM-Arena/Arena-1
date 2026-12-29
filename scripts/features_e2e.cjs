// Real Chromium smoke test for settings, cross-lineup pairing and attached full-broadcast MP4.
const {chromium}=require('playwright'),assert=require('node:assert/strict'),vm=require('node:vm'),ts=require('typescript');
const identity={exports:{}};vm.runInNewContext(ts.transpileModule(require('node:fs').readFileSync(require('node:path').join(__dirname,'../frontend/src/strategyIdentity.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,identity);
const {strategyDisplayName}=identity.exports;
const {spawn}=require('node:child_process'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
(async()=>{
 const root=path.resolve(__dirname,'..'),output=fs.mkdtempSync(path.join(os.tmpdir(),'arena-features-e2e-'));
 const script=`import os,json,socket
from pathlib import Path
import uvicorn
from rmuc_arena.server import create_app
r=Path(os.environ['ARENA_QA_DATA'])
# Test the season boundary without relying on the optional strategy library.
from rmuc_arena.submissions import save_submission
stub=r/'idle.py'
stub.write_text('def act(obs, state): return {}, state')
for season in ('2026','2027'):
 save_submission(r/'submissions'/('qa-'+season),'team',{'team':stub},season=season)
# The fourth card must become disabled at the three-card comparison limit.
save_submission(r/'submissions'/'qa-reserve','team',{'team':stub},season='2027')
app=create_app('trusted-local',r/'submissions',r/'data',test_mode=True)
app.state.arena.prematch_stages=(('self_check',8),('countdown',2))
with socket.socket() as s:
 s.bind(('127.0.0.1',0))
 print(json.dumps({'url':f'http://127.0.0.1:{s.getsockname()[1]}'}),flush=True)
 uvicorn.Server(uvicorn.Config(app,log_level='warning')).run(sockets=[s])
`;
 const backend=spawn(path.join(root,process.platform==='win32'?'.venv/Scripts/python.exe':'.venv/bin/python'),['-c',script],{cwd:root,env:{...process.env,RMUC_STRATEGY_UPDATES:'0',ARENA_QA_DATA:output},stdio:['ignore','pipe','pipe']});
 let browser,logs='';backend.stderr.on('data',s=>logs+=s);
 try{
  const url=await new Promise((resolve,reject)=>{let data='';const t=setTimeout(()=>reject(Error('Backend timed out: '+logs)),30000);backend.once('exit',()=>{clearTimeout(t);reject(Error('Backend exited: '+logs));});backend.stdout.on('data',s=>{data+=s;const line=data.split('\n')[0];try{const v=JSON.parse(line);if(v.url){clearTimeout(t);resolve(v.url);}}catch{}});});
  browser=await chromium.launch({headless:true,...(process.env.CHROME_EXECUTABLE?{executablePath:process.env.CHROME_EXECUTABLE}:{}),args:[...(process.platform==='darwin'?['--use-angle=metal']:['--use-angle=swiftshader','--enable-unsafe-swiftshader']),'--autoplay-policy=no-user-gesture-required']});
  const page=await browser.newPage({viewport:{width:1700,height:1100}}),errors=[];page.on('pageerror',e=>errors.push(e.message));
  console.log('Browser ready: '+url);await require('./qa_frontend.cjs')(page);await page.goto(url);await page.waitForFunction(()=>window.arenaDiagnostics?.().connected);
  await page.getByRole('button',{name:'使用说明',exact:true}).click();
  await page.getByRole('button',{name:'复活与补给',exact:true}).click();
  await page.locator('#ug-content').filter({hasText:'金币买活'}).waitFor();
  await page.getByRole('button',{name:'返回主页',exact:true}).click();
  console.log('Settings');await page.getByRole('button',{name:'战场设置',exact:true}).click();
  const defaultSpread=String(require('../config/rules.json').simulation_assumptions.projectile_spread_half_angle_deg['17mm']);
  const spread=page.getByRole('spinbutton',{name:'17 mm 弹丸散布半角',exact:true});await spread.waitFor();assert.equal(await spread.inputValue(),defaultSpread);
  const settingsButton=name=>page.getByRole('button',{name,exact:true});
  const slider=page.getByRole('slider',{name:'17 mm 弹丸散布半角滑杆'});
  const preview=page.getByRole('region',{name:'实时预览'});
  const reading=label=>preview.locator('.bt-stats span').filter({hasText:label}).locator('b').innerText();
  const landed=async()=>Number((await reading('上靶 / 落点')).split('/')[1]);
  const eventually=async(test,what)=>{for(let i=0;i<150;i++){if(await test())return;await page.waitForTimeout(100);}assert.fail(what);};
  await eventually(async()=>await landed()>5,'the range opens with continuous fire');
  const before=await reading('理论上靶率');
  await slider.press('ArrowRight');
  assert.equal(await slider.inputValue(),await spread.inputValue());
  assert.notEqual(await reading('理论上靶率'),before);
  await settingsButton('停火').click();await page.waitForTimeout(2000);await settingsButton('清空弹痕').click();
  await eventually(async()=>await landed()===0,'clearing resets the tally');
  await settingsButton('单发').click();await eventually(async()=>await landed()===1,'one press fires one shot');
  await page.waitForTimeout(500);assert.equal(await landed(),1);
  for(const view of ['侧面','靶面','射手'])await settingsButton(view).click();
  await settingsButton('大弹丸散布').click();
  assert.equal(await page.getByRole('slider',{name:'靶距'}).inputValue(),'12');
  const heavy=page.getByRole('spinbutton',{name:'42 mm 弹丸散布半角',exact:true}),rounds=await reading('击毁基地约需');
  await eventually(async()=>await landed()>2,'the heavy fires at the base');
  await heavy.fill('1.5');assert.notEqual(await reading('击毁基地约需'),rounds);
  await page.getByRole('slider',{name:'目标上靶率'}).press('End');await settingsButton('应用这个半角').click();
  const heavyTuned=await heavy.inputValue();assert.equal(await reading('理论上靶率'),'100.0%');
  for(const target of ['基地展开后 230 mm','步兵 135 mm','基地顶部 135 mm'])await settingsButton(target).click();
  await page.getByRole('slider',{name:'靶距'}).press('End');
  await preview.filter({hasText:'最远打到'}).waitFor();
  await settingsButton('小弹丸散布').click();
  assert.equal(await page.getByRole('slider',{name:'靶距'}).inputValue(),'15','each range keeps its own distance');
  await settingsButton('恢复17 mm 弹丸散布半角默认值').click();
  assert.equal(await spread.inputValue(),defaultSpread);
  await page.getByRole('slider',{name:'目标上靶率'}).press('End');
  await settingsButton('应用这个半角').click();
  const tuned=await spread.inputValue();
  assert.ok(Number(tuned)>0.2&&Number(tuned)<0.3,tuned);
  assert.equal(await slider.inputValue(),tuned);
  assert.equal(await reading('理论上靶率'),'100.0%');
  const [download]=await Promise.all([page.waitForEvent('download'),settingsButton('导出 CLI 参数').click()]);
  assert.deepEqual(JSON.parse(fs.readFileSync(await download.path(),'utf8')),{
    'projectile_spread_half_angle_deg.17mm':Number(tuned),'projectile_spread_half_angle_deg.42mm':Number(heavyTuned),
  });
  await settingsButton('全部参数').click();
  assert.equal(await page.getByRole('spinbutton').count(),25);
  await spread.fill('16');
  assert.ok(await settingsButton('导出 CLI 参数').isDisabled());
  assert.ok(await settingsButton('保存设置').isDisabled());
  const season=page.getByRole('combobox',{name:'设置赛季'});
  await season.selectOption('2026');
  assert.equal(await spread.inputValue(),defaultSpread);
  assert.equal(await page.getByRole('spinbutton').count(),17);
  await season.selectOption('2027');
  assert.equal(await spread.inputValue(),'16');
  await settingsButton('撤销更改').click();
  for(const [topic,label] of [['相机视野','地面相机水平视场'],['机械臂','机械臂插入速度'],['装配判定','1 级装配末端容差'],
      ['发射机构','发射机构安装距离'],['无人机','无人机撞击最低冲量']]){
    await settingsButton(topic).click();
    const baseline=await preview.innerText();
    await page.getByRole('slider',{name:label+'滑杆'}).press('End');
    assert.notEqual(await preview.innerText(),baseline,topic);
    await settingsButton('撤销更改').click();
  }
  await settingsButton('小弹丸散布').click();
  assert.equal(await spread.inputValue(),defaultSpread);
  await spread.fill('0');await page.getByRole('button',{name:'保存设置',exact:true}).click();await page.getByRole('status').filter({hasText:'已保存'}).waitFor();
  assert.equal((await (await fetch(url+'/api/battle-settings')).json()).overrides['projectile_spread_half_angle_deg.17mm'],0);
  await page.reload();await page.waitForFunction(()=>window.arenaDiagnostics?.().connected);await page.getByRole('button',{name:'战场设置',exact:true}).click();assert.equal(await spread.inputValue(),'0');
  await page.getByRole('button',{name:'恢复默认',exact:true}).click();await page.getByRole('status').filter({hasText:'已恢复'}).waitFor();assert.equal(await spread.inputValue(),defaultSpread);
  await page.screenshot({path:path.join(output,'settings.png'),fullPage:true});
  if(process.argv.includes('--settings-only')){assert.deepEqual(errors,[]);console.log('Settings passed',output);return;}
  console.log('Strategy matchmaker');await page.getByRole('button',{name:'RM 对战',exact:true}).click();await page.locator('#viewport canvas').waitFor();
  await require('./spectator_camera.cjs')(page);
  await page.getByRole('region',{name:'红方策略'}).getByRole('button',{name:'浏览策略',exact:true}).click();
  await page.getByRole('dialog',{name:'选择双方策略',exact:true}).waitFor();await page.getByRole('combobox',{name:'策略赛季',exact:true}).selectOption('all');
  assert.ok(await page.locator('.matchmaker-list article').count()>=4);
  const catalog=await (await fetch(url+'/api/catalog')).json(),keys=Object.keys(catalog),a=keys.find(k=>k==='gpt63_astra_persistent'),different=keys.find(k=>catalog[k].season==='2026');
  assert.ok(a&&different);
  const cards=page.locator('.matchmaker-list article');
  const pick=async(id,team)=>{const names=await cards.locator('strong').allTextContents();const index=names.indexOf(strategyDisplayName(catalog[id]));assert.ok(index>=0,'missing '+id);await cards.nth(index).getByRole('button',{name:team,exact:true}).click();};
  await pick(a,'红方');await pick(different,'蓝方');assert.equal(await page.getByRole('button',{name:'应用对战组合'}).isDisabled(),true);
  const otherLineup=keys.find(k=>catalog[k].season==='2027'&&catalog[k].team_lineup&&JSON.stringify(catalog[k].team_lineup)!==JSON.stringify(catalog[a].team_lineup));assert.ok(otherLineup);
  await pick(otherLineup,'蓝方');assert.equal(await page.getByRole('button',{name:'应用对战组合'}).isEnabled(),true);
  const checked=cards.locator('input[type="checkbox"]:checked');
  for(let n=await checked.count();n<3;n++)await cards.locator('input[type="checkbox"]:not(:checked):not(:disabled)').first().check();
  assert.equal(await checked.count(),3);assert.equal(await cards.locator('input[type="checkbox"]:not(:checked)').first().isDisabled(),true);

  await page.screenshot({path:path.join(output,'strategy-comparison.png'),fullPage:true});await page.getByRole('button',{name:'应用对战组合'}).click();assert.equal(await page.locator('#red-select').inputValue(),a);assert.equal(await page.locator('#blue-select').inputValue(),otherLineup);
  // Only shorten the match duration. Intro/countdown/post-match recording use production code.
  await page.route('**/api/start',route=>{const body=route.request().postDataJSON();return route.continue({postData:JSON.stringify({...body,duration:2})});});
  console.log('Automatic recording');await page.click('#start');await page.click('#record-yes');await page.waitForFunction(()=>window.arenaDiagnostics().recording);
  await page.waitForFunction(()=>window.arenaDiagnostics().prematch==='self_check');
  await page.getByRole('button',{name:'仅观战',exact:true}).click();
  await page.getByRole('button',{name:'跳过',exact:true}).waitFor();
  const toggle=page.getByRole('button',{name:'全屏观战',exact:true});
  assert.match(await toggle.getAttribute('title'),/F/);
  await page.waitForFunction(()=>['native','svg'].includes(window.arenaDiagnostics().recordingLayers));
  await toggle.click();
  await page.waitForFunction(()=>window.arenaDiagnostics().fullscreen);
  await page.keyboard.press('f');
  await page.waitForFunction(()=>!window.arenaDiagnostics().fullscreen);
  const stages=new Set(),sample=async()=>{const d=await page.evaluate(()=>window.arenaDiagnostics());stages.add(d.post||d.prematch||'match');return d;};
  let record;const until=Date.now()+360000;
  while(Date.now()<until){await sample();const matches=await (await fetch(url+'/api/matches')).json();record=matches[0];if(record?.has_video)break;await page.waitForTimeout(1000);}
  console.log('Finished recording stages: '+[...stages]);assert.ok(record?.has_video,JSON.stringify({record,errors,logs,diagnostics:await sample()}));
  assert.ok(stages.has('self_check'));assert.ok(stages.has('results'));assert.ok(stages.has('mvp'));assert.equal(record.video_status,'ready');
  await page.getByRole('button',{name:'回到战场',exact:true}).click();
  await page.waitForFunction(()=>{
    const d=window.arenaDiagnostics();
    return d.tick===0&&!d.post&&d.camera==='orbit'&&!!document.querySelector('.match-dock')&&!document.querySelector('.transport');
  });
  assert.ok(await page.locator('#start').isEnabled());
  const video=await fetch(url+`/api/matches/${record.id}/video`),bytes=Buffer.from(await video.arrayBuffer());assert.equal(bytes.subarray(4,8).toString(),'ftyp');fs.writeFileSync(path.join(output,'full-match.mp4'),bytes);
  await page.waitForFunction(()=>!window.arenaDiagnostics().exportingVideo);await page.getByRole('button',{name:'比赛与回放',exact:true}).click();await page.getByRole('button',{name:'MP4',exact:true}).click();await page.locator('.mp4-player video').waitFor();await page.waitForFunction(()=>{const v=document.querySelector('.mp4-player video');return v&&v.readyState>=2&&v.videoWidth===1920;});
  await page.screenshot({path:path.join(output,'mp4-playback.png'),fullPage:true});assert.deepEqual(errors,[]);
  console.log(JSON.stringify({output,mp4Bytes:bytes.length,recordedStages:[...stages],pageErrors:errors},null,2));
 }catch(error){console.error('Feature E2E failed:',error);throw error;}finally{backend.kill('SIGTERM');await browser?.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
