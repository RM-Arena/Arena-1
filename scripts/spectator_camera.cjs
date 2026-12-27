// Shared Playwright check for the local and online spectator views.
const assert=require('node:assert/strict');

module.exports=async function checkSpectatorCamera(page){
  const home=page.getByRole('button',{name:'返回默认视角',exact:true});
  await page.waitForFunction(()=>window.arenaMotion?.mode==='orbit'&&window.arenaDebug?.scene.getObjectByName('robot:red-6'));
  const pose=()=>page.evaluate(()=>{
    const c=window.arenaDebug.camera;
    return [...c.position.toArray(),...c.quaternion.toArray(),c.fov];
  });
  const start=await pose();
  const verify=async()=>{
    await home.waitFor({state:'hidden'});
    // A wheel zoom is already in orbit mode. Let the renderer apply the
    // home revision and check again after OrbitControls has updated.
    const frame=await page.evaluate(()=>window.arenaMotion.frameNo);
    await page.waitForFunction(n=>window.arenaMotion.mode==='orbit'&&window.arenaMotion.frameNo>n+2,frame);
    const end=await pose();
    assert.ok(end.every((x,i)=>Math.abs(x-start[i])<1e-5),'restore the opening camera position, orientation and FOV');
  };
  // The hangar stays fixed while the ground robots drive during a live match.
  const canvas=page.locator('#viewport .arena-canvas canvas').first();
  const point=await canvas.evaluate(el=>{
    const {scene,camera}=window.arenaDebug,robot=scene.getObjectByName('robot:red-6');
    const p=robot.position.clone();
    p.y+=.10;
    p.project(camera);
    return {x:(1+p.x)*el.clientWidth/2,y:(1-p.y)*el.clientHeight/2};
  });
  await canvas.click({position:point});
  await page.waitForFunction(()=>window.arenaMotion.mode==='follow');
  await home.click();
  await verify();
  await canvas.hover();
  await page.mouse.wheel(0,-150);
  await home.waitFor();
  await page.keyboard.press('1');
  await verify();
};
