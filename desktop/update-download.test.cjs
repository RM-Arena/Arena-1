const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {Readable} = require('node:stream');
const {createHash} = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {allowedRedirect, requestAsset, downloadUpdate, pruneDownloads, RELEASES_URL} = require('./update-download.cjs');

const data = Buffer.from('sample release');
const filename = 'Arena-1-0.8.0-beta.2-mac-arm64.zip';
const update = {version:'0.8.0-beta.2', size:data.length, filename,
  downloadUrl:RELEASES_URL + '/download/v0.8.0-beta.2/' + filename,
  sha256:createHash('sha256').update(data).digest('hex')};

async function options(t, bytes) {
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'arena-cache-'));
  t.after(()=>fs.rm(cacheDir,{recursive:true,force:true}));
  return {cacheDir, progress:()=>{}, request:async()=>({stream:Readable.from([bytes])}), signal:new AbortController().signal};
}

test('only HTTPS GitHub release asset redirects are accepted', () => {
  for (const valid of ['https://objects.githubusercontent.com/x','https://release-assets.githubusercontent.com/a?sig=a'])
    assert.equal(allowedRedirect(valid),true);
  for (const invalid of ['file:///tmp/update', 'https://objects.githubusercontent.com.bad.example/file',
    'https://release-assets.githubusercontent.com:3000/x','http://release-assets.githubusercontent.com/x',
    'https://github.com@objects.githubusercontent.com/download','https://example.org/setup','not a URL'])
    assert.equal(allowedRedirect(invalid),false);
});

test('Electron handles both forms of Content-Length, without sending cookies', async () => {
  for(const value of ['274322735',['274322735']]) {
    const request = new EventEmitter();
    request.end=()=>request.emit('response',{statusCode:200,headers:{'content-length':value}});
    const result=await requestAsset({request:options=>{
      assert.equal(options.redirect,'manual');
      assert.equal(options.credentials,'omit');
      return request;
    }},update.downloadUrl,new AbortController().signal);
    assert.equal(result.length,274322735);
    request.emit('close');
  }
});

test('damaged, truncated, oversized and mismatched installers never enter the cache', async t => {
  for (const body of [Buffer.alloc(data.length), data.subarray(1), Buffer.concat([data, data])]) {
    const opts=await options(t,body);
    await assert.rejects(downloadUpdate(update,opts),/校验失败|超出/);
    assert.deepEqual(await fs.readdir(opts.cacheDir),[]);
  }
  const opts=await options(t,data);
  opts.request=async()=>({stream:Readable.from([data]),length:data.length+1});
  await assert.rejects(downloadUpdate(update,opts),/长度/);
  assert.deepEqual(await fs.readdir(opts.cacheDir),[]);
});

test('download rejects unexpected filenames, unbounded sizes and arbitrary hosts before any I/O', async t => {
  const opts=await options(t,data);
  let requests=0;
  opts.request=async()=>{requests++;};
  for(const patch of [{filename:'../setup.exe'}, {size:0}, {size:2**34}, {sha256:'unsupported'},
    {downloadUrl:'https://example.com/installer'},{downloadUrl:update.downloadUrl+'?extra'}]){
    await assert.rejects(downloadUpdate({...update,...patch},opts),/安装包的来源/);
  }
  assert.equal(requests,0);
});

test('a stalled response times out and removes the partial file', async t=>{
  const opts=await options(t,data);
  opts.idleMs=50;
  opts.request=async()=>({stream:new Readable({read(){}})});
  const keepAlive=setTimeout(()=>{},3000);
  try { await assert.rejects(downloadUpdate(update,opts),/超时/); }
  finally { clearTimeout(keepAlive); }
  assert.deepEqual(await fs.readdir(opts.cacheDir),[]);
});

test('cleanup retains unrelated files and downloaded future versions', async t=>{
  const opts=await options(t,data);
  await downloadUpdate(update,opts);
  await fs.writeFile(path.join(opts.cacheDir,'keep.txt'),'not an installer');
  await pruneDownloads(opts.cacheDir,'0.7.2-beta.3');
  assert.equal((await fs.readdir(opts.cacheDir)).length,2);
  await pruneDownloads(opts.cacheDir,update.version);
  assert.deepEqual(await fs.readdir(opts.cacheDir),['keep.txt']);
});
