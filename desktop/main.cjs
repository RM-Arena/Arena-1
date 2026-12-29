const electron = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const {Backend, runtimeLayout} = require('./backend.cjs');
const {AppUpdates} = require('./updates.cjs');
const {requestAsset} = require('./update-download.cjs');
const {createUpdateWindow} = require('./update-window.cjs');
const {prepareMac, confirmMacUpdate} = require('./update-mac.cjs');
const {preparePlatform} = require('./update-platforms.cjs');

// Under `ELECTRON_RUN_AS_NODE` the module resolves to the binary path, so the app would crash on the
// first `app` call; say what went wrong instead.
if (typeof electron === 'string') {
  console.error('Arena-1 needs the Electron runtime, not Node. Start it with `python scripts/project.py desktop` or `bun run desktop:dev`.');
  process.exit(1);
}
const {app, BrowserWindow, Menu, dialog, shell, session, net, ipcMain} = electron;

app.setName('Arena-1');
if (process.env.RMUC_DESKTOP_DATA) app.setPath('userData', path.resolve(process.env.RMUC_DESKTOP_DATA));
const smoke = process.argv.includes('--smoke-test');
const confirming = process.platform==='darwin' && process.argv.some(arg=>/^--arena-update=[a-f0-9]{32}$/.test(arg));
if (!app.requestSingleInstanceLock()) app.quit();
else {
  let window, backend, quitting = false, stopped = false, restarting = false;
  const dataDir = app.getPath('userData');
  const settingsFile = path.join(dataDir, 'desktop-settings.json');
  let sandbox = 'trusted-local', language = 'zh';
  try {
    const saved = JSON.parse(fs.readFileSync(settingsFile,'utf8'));
    if(saved.sandbox==='docker') sandbox='docker';
    if(saved.language==='en') language='en';
  } catch {}
  const saveSettings = () => fs.writeFileSync(settingsFile, JSON.stringify({sandbox,language},null,2));
  ipcMain.on('arena:language', event => {event.returnValue=language;});
  ipcMain.on('arena:language:set', (event,next) => {
    if(!window || event.sender!==window.webContents || event.senderFrame!==window.webContents.mainFrame ||
      !backend?.url || new URL(event.senderFrame.url).origin!==backend.url || !['zh','en'].includes(next))return;
    language=next;
    try {saveSettings();} catch {console.warn('Unable to save language preference');}
    menu();
  });
  const label = text => language==='en' ? text.split(' / ').at(-1) : text.split(' / ')[0];
  const docs = 'https://rm-arena.github.io/Arena-1/';
  const layout = runtimeLayout({packaged: app.isPackaged, resourcesPath: process.resourcesPath, projectRoot: path.resolve(__dirname, '..')});
  const refreshMenu = () => {if (!quitting && window && !window.isDestroyed()) menu();};
  const prepare = options => (process.platform === 'darwin' ? prepareMac : preparePlatform)({
    ...options, exe:process.execPath, appImagePath:process.env.APPIMAGE,
  });
  const updates = new AppUpdates({version: app.getVersion(), fetch: (...args) => net.fetch(...args),
    showMessageBox: options => dialog.showMessageBox(window, options), openExternal: url => shell.openExternal(url),
    cacheDir:path.join(dataDir,'desktop-updates'), request:(url, signal) => requestAsset(net, url, signal),
    prepare:app.isPackaged ? prepare : null,
    showProgress: options => createUpdateWindow({BrowserWindow, parent:window, ...options}),
    quit:() => app.quit(), onCheckingChange:refreshMenu, onPhaseChange:refreshMenu});

  function menu() {
    const updateLabel = {
      checking:'正在检查更新… / Checking for updates…', downloading:'查看下载进度 / Download progress',
      verifying:'正在校验更新包… / Verifying…', preparing:'正在准备安装… / Preparing…',
      installing:'正在重启… / Restarting…', ready:`重启并更新至 ${updates.ready?.version} / Restart and install`,
    }[updates.phase] || '检查更新 / Check for updates';
    const execution = value => ({label: label(value === 'docker' ? 'Docker 隔离 / Container isolation' : '可信本地策略 / Trusted local policies'), type: 'radio', checked: sandbox === value,
      enabled: !updates.checking,
      click: async () => {
        if (sandbox === value || restarting) return;
        const answer = await dialog.showMessageBox(window, {type:'question', buttons:['切换并重启 / Restart','取消 / Cancel'], defaultId:1, cancelId:1,
          message:'切换执行模式会停止当前比赛。 / Switching mode stops the current match.'});
        if (answer.response !== 0) {menu(); return;}
        sandbox = value; saveSettings();
        restarting = true; await backend.stop(); restarting = false;
        try {await start();} catch (error) {dialog.showErrorBox('Arena-1', error.message); app.quit();}
      }});
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{role:'appMenu'}] : []),
      {label:label('文件 / File'), submenu:[{label:label('打开数据目录 / Open data folder'),click:()=>shell.openPath(dataDir)}, {type:'separator'}, {role:'quit'}]},
      {label:label('执行模式 / Execution'),submenu:[execution('trusted-local'), execution('docker')]},
      {label:label('编辑 / Edit'),submenu:[{role:'undo'},{role:'redo'},{type:'separator'},{role:'cut'},{role:'copy'},{role:'paste'},{role:'selectAll'}]},
      {label:label('视图 / View'),submenu:[{role:'reload'},{role:'togglefullscreen'},{role:'resetZoom'},{role:'zoomIn'},{role:'zoomOut'},...(!app.isPackaged?[{role:'toggleDevTools'}]:[])]},
      {label:label('帮助 / Help'),submenu:[{label:label('项目文档 / Documentation'),click:()=>shell.openExternal(docs)},
        {id:'check-for-updates', label:label(updateLabel), enabled:!updates.checking || updates.phase==='downloading',
          click:()=>void updates.check({manual:true})},
        {type:'separator'},
        {label:label('许可证 / License'),click:()=>shell.openPath(path.join(layout.root,'LICENSE'))},
        {label:label('关于 / About'),click:()=>dialog.showMessageBox(window,{message:`Arena-1 ${app.getVersion()}`,detail:'非商业学习专用 / Non-commercial learning only\nRust simulation · Python policies · React Three Fiber\nDefault local mode executes trusted code on this computer.'})}]},
    ]));
  }
  async function start() {
    backend = new Backend(layout, dataDir, sandbox);
    backend.on('crash', ({logs}) => {
      if (!quitting && !restarting) {dialog.showErrorBox('Arena-1 backend stopped', logs || 'The local backend stopped unexpectedly.'); app.quit();}
    });
    const url = await backend.start();
    if (!window || window.isDestroyed()) {
      window = new BrowserWindow({width:1600,height:1000,minWidth:1000,minHeight:680,show:false,backgroundColor:'#08090b',
        webPreferences:{preload:path.join(__dirname,'language.cjs'),nodeIntegration:false,contextIsolation:true,sandbox:true,webSecurity:true,backgroundThrottling:false}});
      // Only the documentation, this project's repository (release notes) and GitHub profile pages (strategy
      // uploaders) leave the app, in the system browser.
      window.webContents.setWindowOpenHandler(({url:target}) => {
        if (target === 'https://arena-1-match.sergiudm.chatgpt.site/' ||
            target.startsWith(docs) || target.startsWith('https://github.com/RM-Arena/Arena-1/') ||
            /^https:\/\/github\.com\/[A-Za-z0-9-]{1,39}\/?$/.test(target)) shell.openExternal(target);
        return {action:'deny'};
      });
      window.webContents.on('will-navigate', (event, target) => {if (new URL(target).origin !== backend.url) event.preventDefault();});
      window.webContents.on('will-attach-webview', event => event.preventDefault());
      window.on('closed', () => {window = null; app.quit();});
    }
    await window.loadURL(url);
    window.show(); menu();
    if (smoke || confirming) {
      const result = await window.webContents.executeJavaScript(`new Promise((resolve,reject)=>{
        const end=Date.now()+60000;const check=()=>{const d=window.arenaDiagnostics?.();
          if(d?.connected&&d.engine==='rust')resolve({engine:d.engine,robots:d.robots,url:location.origin,webgl:!!document.createElement('canvas').getContext('webgl2')});
          else if(Date.now()>end)reject(new Error('Renderer did not connect'));else setTimeout(check,100);};check();})`);
      const health = await window.webContents.executeJavaScript('fetch("/api/health").then(response=>response.json())');
      result.season = health.season;
      result.version = health.version;
      result.updateMenu = Menu.getApplicationMenu()?.getMenuItemById('check-for-updates')?.enabled === true;
      if (!result.updateMenu) throw new Error('Desktop update menu is missing or disabled');
      if (result.robots !== health.team_size * 2 || !result.webgl) throw new Error('Desktop renderer failed: '+JSON.stringify(result));
      if (confirming) await confirmMacUpdate();
      if (!smoke) return;
      if (process.env.RMUC_SMOKE_SCREENSHOT) {
        await new Promise(resolve=>setTimeout(resolve,2500));
        fs.writeFileSync(process.env.RMUC_SMOKE_SCREENSHOT,(await window.webContents.capturePage()).toPNG());
      }
      console.log('ARENA_SMOKE_RESULT='+JSON.stringify(result)); app.quit();
    }
  }
  app.on('second-instance',()=>{if(window){if(window.isMinimized())window.restore();window.focus();}});
  app.on('before-quit', event => {
    if (stopped) return;
    event.preventDefault();
    if (quitting) return;
    quitting = true;
    Promise.allSettled([updates.stop(), backend?.stop()]).then(()=>{stopped = true; app.quit();});
  });
  app.whenReady().then(async()=>{
    // The cockpit captures the mouse with the Pointer Lock API. Electron routes that through the
    // permission handlers, so denying everything but fullscreen left desktop aiming on the
    // pointer-capture fallback: the cursor stayed visible and could leave the window. Grant
    // `pointerLock` to the app's own page; the OS then hides and confines the cursor while piloting.
    const permitted = (contents, permission) => !!backend?.url &&
      contents?.getURL().startsWith(backend.url + '/') && ['fullscreen','pointerLock','clipboard-sanitized-write'].includes(permission);
    session.defaultSession.setPermissionRequestHandler((contents,permission,callback)=>callback(permitted(contents,permission)));
    session.defaultSession.setPermissionCheckHandler((contents,permission)=>permitted(contents,permission));
    session.defaultSession.on('will-download', (_event,item)=>{
      item.setSaveDialogOptions({defaultPath:path.join(app.getPath('downloads'),path.basename(item.getFilename()))});
    });
    await start();
    if (app.isPackaged && !smoke) updates.start();
  }).catch(async error=>{
    console.error(error);
    // The waiting macOS helper handles failed starts and restores the previous app.
    if (!smoke && !confirming) dialog.showErrorBox('Arena-1 could not start', error.message);
    quitting = true;
    await backend?.stop();
    app.exit(1);
  });
}
