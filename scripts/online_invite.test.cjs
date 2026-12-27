const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),ts=require('typescript');
const source=fs.readFileSync(path.resolve(__dirname,'../frontend/src/onlineConnection.ts'),'utf8');
const context={exports:{},require:id=>id==='./world'?{}:require(id),URL,URLSearchParams};
vm.runInNewContext(ts.transpileModule(source,{compilerOptions:{
  target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText,context);
const {invitationURL,invitationCode,socketAddress,CLOUD_LOBBY}=context.exports;

test('both cloud and local invitations carry only a valid room code',()=>{
  const link=new URL(invitationURL('','T89YKA',CLOUD_LOBBY));
  assert.equal(link.origin,new URL(CLOUD_LOBBY).origin);
  assert.equal(link.pathname,'/online');
  assert.equal(link.search,'');
  assert.equal(link.hash,'#room=T89YKA');
  assert.equal(invitationCode(link.hash),'T89YKA');
  assert.equal(invitationCode('#room=t89yka'),'T89YKA');
  assert.equal(invitationURL('192.168.1.3:8766','T89YKA','http://localhost:8765'),
    'http://192.168.1.3:8766/online#room=T89YKA');
  assert.equal(invitationCode('#token=secret'),'');
  assert.equal(invitationCode('#room=I0O110'),'');
  assert.equal(invitationCode('#room=ABC'),'');
});

test('the desktop WebSocket address rejects other protocols, secrets and the managed lobby',()=>{
  const base='http://localhost:8765';
  assert.equal(socketAddress('https://room.example/online',base),'wss://room.example/api/online/ws');
  assert.throws(()=>socketAddress(CLOUD_LOBBY,base),/云端大厅/);
  for(const value of ['https://room.example/?token=test','https://someone@room.example/','file:///','https://room.example/api/admin'])
    assert.throws(()=>socketAddress(value,base));
});
