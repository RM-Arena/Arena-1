// Sandboxed preload. The random local server port changes on restart, so
// keep the desktop preference in the application profile, not the origin.
const {contextBridge,ipcRenderer}=require('electron');
if(process.isMainFrame){
  contextBridge.exposeInMainWorld('arenaLanguage',{
    initial:ipcRenderer.sendSync('arena:language'),
    save:language=>{
      if(language==='zh'||language==='en')ipcRenderer.send('arena:language:set',language);
    },
  });
}
