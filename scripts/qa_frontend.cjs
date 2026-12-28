// Point a browser test at a build that is not published yet: ARENA_QA_DIST=<vite outDir> serves every page request
// from that folder and leaves /api to the server, so frontend/dist (which a running arena serves) stays untouched.
const fs=require('node:fs'),path=require('node:path');
module.exports=async function qaFrontend(target){
  const dir=process.env.ARENA_QA_DIST&&path.resolve(process.env.ARENA_QA_DIST);
  if(!dir)return;
  // A fulfilled page has no address of its own, so Chrome asks before it may open the local WebSocket.
  await (target.context?.()??target).grantPermissions(['local-network-access']);
  await target.route(url=>/^(127\.0\.0\.1|localhost)$/.test(url.hostname)&&!url.pathname.startsWith('/api'),route=>{
    const name=decodeURIComponent(new URL(route.request().url()).pathname),file=path.join(dir,path.extname(name)?name:'index.html');
    return file.startsWith(dir)&&fs.existsSync(file)?route.fulfill({path:file}):route.fulfill({status:404,body:''});
  });
};
