const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const {createHash} = require('node:crypto');
const {Readable} = require('node:stream');
const bytes = Buffer.alloc(1024, 42);
const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const {AppUpdates, compareVersions, findUpdate, fetchReleases, RELEASES_URL, API_URL, STARTUP_DELAY, CHECK_INTERVAL} = require('./updates.cjs');

function release(version = '0.7.2-beta.10', overrides = {}) {
  const tag = `v${version}`;
  return {tag_name: tag, draft: false, prerelease: true, published_at: '2026-10-24T20:00:00Z',
    assets: ['mac-arm64.zip', 'mac-arm64.dmg', 'win-x64.exe', 'linux-amd64.deb', 'linux-x86_64.AppImage'].map(suffix => {
      const name = `Arena-1-${version}-${suffix}`;
      return {name, state: 'uploaded', size: bytes.length, digest, browser_download_url: `${RELEASES_URL}/download/${tag}/${name}`};
    }), ...overrides};
}

const response = releases => new Response(JSON.stringify(releases), {status: 200});

function harness(options = {}) {
  const dialogs = [], opened = [], transitions = [], requests = [];
  const updater = new AppUpdates({version: '0.7.2-beta.2', platform: 'darwin', arch: 'arm64',
    fetch: async (...args) => { requests.push(args); return response([release()]); },
    showMessageBox: async options => { dialogs.push(options); return {response: options.cancelId ?? 0}; },
    openExternal: async url => { opened.push(url); },
    onCheckingChange: value => transitions.push(value), ...options});
  return {updater, dialogs, opened, transitions, requests};
}

test('a beta can graduate to stable, while stable skips prereleases even if the flag and tag disagree', () => {
  const final = release('0.8.0', {prerelease:false});
  const target = {platform:'darwin', arch:'arm64'};
  assert.equal(findUpdate([final], '0.8.0-beta.2', target).filename, 'Arena-1-0.8.0-mac-arm64.zip');
  const previews = [release('0.9.0-rc.1', {prerelease:false}), release('0.9.0')];
  assert.equal(findUpdate(previews, '0.8.0', target), null);
  assert.equal(findUpdate([...previews, final], '0.7.2', target).version, '0.8.0');
  assert.equal(findUpdate([final], '0.8.0', target), null);
});

test('SemVer orders beta numbers, stable releases, identifiers, and build metadata', () => {
  for (const [a, b] of [['0.7.2-beta.2', '0.7.2-beta.10'], ['0.7.2-beta.10', '0.7.2-rc.1'],
    ['0.7.2-rc.1', '0.7.2'], ['0.7.2', '0.8.0-beta.1'], ['0.7.2-beta.1', '0.7.2-beta.1.1'],
    ['0.7.2-1', '0.7.2-beta'], ['0.7.2-beta', '0.7.2-rc']]) {
    assert.equal(compareVersions(a, b), -1, `${a} < ${b}`);
    assert.equal(compareVersions(b, a), 1, `${b} > ${a}`);
  }
  assert.equal(compareVersions('v0.7.2-beta.2+build.1', '0.7.2-beta.2+build.2'), 0);
  for (const value of [null, 'latest', '0.7', '0.07.2', '0.7.2-beta.02', '0.7.2-', '0.7.2+']) {
    assert.throws(() => compareVersions(value, '0.7.2'));
  }
});

test('finds the greatest published version including Beta, ignoring drafts and malformed tags', () => {
  const update = findUpdate([release('0.7.2-beta.3'), release('0.7.2-beta.100', {draft: true}),
    release('0.7.2-beta.10'), release('nightly'), release('0.9.0', {published_at: null})], '0.7.2-beta.2');
  assert.equal(update.version, '0.7.2-beta.10');
  assert.equal(update.releaseUrl, `${RELEASES_URL}/tag/v0.7.2-beta.10`);
  assert.equal(findUpdate([release('0.7.2-beta.2')], '0.7.2-beta.2'), null);
  assert.equal(findUpdate([release('0.7.2-beta.2')], '0.7.2'), null);
  assert.equal(findUpdate([release('0.7.2')], '0.8.0-beta.1'), null);
  assert.throws(() => findUpdate([], '0.7.2-beta.2'));
});

test('download links select the native macOS, Windows, DEB, or AppImage installer', () => {
  for (const [platform, arch, appImage, suffix] of [['darwin', 'arm64', false, 'mac-arm64.zip'],
    ['win32', 'x64', false, 'win-x64.exe'],
    ['linux', 'x64', false, 'linux-amd64.deb'], ['linux', 'x64', true, 'linux-x86_64.AppImage']]) {
    const update = findUpdate([release()], '0.7.2-beta.2', {platform, arch, appImage});
    assert.equal(update.downloadUrl, `${RELEASES_URL}/download/v0.7.2-beta.10/Arena-1-0.7.2-beta.10-${suffix}`);
  }
});

test('the stable release replaces its beta on every supported package type and is not offered twice', () => {
  const stable = release('0.8.0', {prerelease:false});
  const published = [release('0.8.0-beta.2'), stable, release('0.8.0-beta.1')];
  for (const [platform, arch, appImage, suffix] of [['darwin', 'arm64', false, 'mac-arm64.zip'],
    ['win32', 'x64', false, 'win-x64.exe'],
    ['linux', 'x64', false, 'linux-amd64.deb'], ['linux', 'x64', true, 'linux-x86_64.AppImage']]) {
    const target = {platform, arch, appImage};
    const update = findUpdate(published, '0.8.0-beta.2', target);
    assert.equal(update.downloadUrl, `${RELEASES_URL}/download/v0.8.0/Arena-1-0.8.0-${suffix}`);
    assert.equal(update.sha256, digest.slice(7));
    assert.equal(findUpdate(published, '0.8.0', target), null);
  }
});

test('untrusted installers and assets with missing digests are never offered', () => {
  for (const assets of [[], [{...release().assets[0],digest:null}], [{...release().assets[0],digest:'bad'}], [{...release().assets[0], browser_download_url: 'https://example.com/setup.dmg'}],
    [{...release().assets[0], state: 'new'}], [{...release().assets[0], size: 0}]]) {
    const update = findUpdate([release(undefined, {assets, html_url: 'file:///tmp/setup'})], '0.7.2-beta.2', {platform: 'darwin', arch: 'arm64'});
    assert.equal(update.downloadUrl, null);
    assert.equal(update.releaseUrl, `${RELEASES_URL}/tag/v0.7.2-beta.10`);
  }
  assert.equal(findUpdate([release()], '0.7.2-beta.2', {platform: 'win32', arch: 'arm64'}).downloadUrl, null);
});

test('release request includes prereleases, timeout/cancellation, and requires no GitHub credentials', async () => {
  let request;
  const releases = await fetchReleases(async (...args) => { request = args; return response([release()]); }, '0.7.2-beta.2');
  assert.equal(releases[0].tag_name, 'v0.7.2-beta.10');
  assert.equal(request[0], API_URL);
  assert.equal(request[1].headers['User-Agent'], 'Arena-1/0.7.2-beta.2');
  assert.equal(request[1].headers.Authorization, undefined);
  assert.ok(request[1].signal instanceof AbortSignal);
  await assert.rejects(fetchReleases(async () => new Response('', {status: 403}), '0.7.2-beta.2'), /HTTP 403/);
  await assert.rejects(fetchReleases(async () => response({message: 'error'}), '0.7.2-beta.2'), /Invalid release response/);
});

test('automatic checks notify once per version per session while manual checks can reopen the prompt', async () => {
  const {updater, dialogs, transitions} = harness();
  await updater.check();
  await updater.check();
  assert.equal(dialogs.length, 1);
  assert.match(dialogs[0].message, /0.7.2-beta.10/);
  assert.match(dialogs[0].detail, /0.7.2-beta.2/);
  await updater.check({manual: true});
  assert.equal(dialogs.length, 2);
  assert.deepEqual(transitions, [true, false, true, false, true, false]);
});

test('external browser is used only for an explicit release notes action', async () => {
  for (const button of [0, 1, 2]) {
    const {updater, opened} = harness({showMessageBox: async () => ({response: button})});
    await updater.check({manual: true});
    assert.deepEqual(opened, button === 1 ? [`${RELEASES_URL}/tag/v0.7.2-beta.10`] : []);
  }
});

test('unsupported architectures cannot start an installer or open the browser by default', async () => {
  const {updater, opened} = harness({arch: 'riscv64', showMessageBox: async () => ({response: 0})});
  await updater.check();
  assert.deepEqual(opened, []);
});

test('Intel Macs are told about a release but never offered an installer', async () => {
  const intel = release('0.7.2-beta.10');
  const name = 'Arena-1-0.7.2-beta.10-mac-x64.zip';
  intel.assets.push({...intel.assets[0], name, browser_download_url: `${RELEASES_URL}/download/${intel.tag_name}/${name}`});
  for (const published of [release(), intel]) {
    const update = findUpdate([published], '0.7.2-beta.2', {platform: 'darwin', arch: 'x64'});
    assert.equal(update.downloadUrl, null);
    assert.equal(update.releaseUrl, `${RELEASES_URL}/tag/v0.7.2-beta.10`);
  }
});

test('up-to-date automatic checks are quiet and manual checks show the current version', async () => {
  const {updater, dialogs} = harness({fetch: async () => response([release('0.7.2-beta.2')])});
  await updater.check();
  assert.equal(dialogs.length, 0);
  await updater.check({manual: true});
  assert.equal(dialogs.length, 1);
  assert.match(dialogs[0].message, /当前已是最新版本/);
  assert.match(dialogs[0].detail, /0.7.2-beta.2/);
});

test('offline automatic checks are quiet and manual failures stay in-app', async () => {
  const dialogs = [];
  const {updater, opened} = harness({fetch: async () => { throw new Error('Network offline'); },
    showMessageBox: async options => { dialogs.push(options); return {response: 0}; }});
  await updater.check();
  assert.equal(dialogs.length, 0);
  await updater.check({manual: true});
  assert.equal(dialogs.length, 1);
  assert.equal(dialogs[0].type, 'warning');
  assert.match(dialogs[0].message, /暂时无法检查更新/);
  assert.deepEqual(opened, []);
  assert.equal(updater.checking, false);
});

test('empty release feeds report an error instead of claiming the app is current', async () => {
  const {updater, dialogs} = harness({fetch: async () => response([])});
  await updater.check({manual: true});
  assert.equal(dialogs[0].type, 'warning');
});

test('overlapping checks share one request and preserve manual feedback', async () => {
  let resolveFetch, requests = 0;
  const {updater, dialogs} = harness({fetch: () => { requests++; return new Promise(resolve => { resolveFetch = resolve; }); }});
  const automatic = updater.check();
  const manual = updater.check({manual: true});
  assert.equal(automatic, manual);
  assert.equal(requests, 1);
  assert.equal(updater.checking, true);
  resolveFetch(response([release('0.7.2-beta.2')]));
  await manual;
  assert.equal(dialogs.length, 1);
  assert.equal(updater.checking, false);
});

test('stopping cancels an in-flight request without showing a dialog', async () => {
  let signal;
  const {updater, dialogs} = harness({fetch: (_url, options) => new Promise((_resolve, reject) => {
    signal = options.signal;
    signal.addEventListener('abort', () => reject(new Error('Aborted')), {once: true});
  })});
  const pending = updater.check({manual: true});
  updater.stop();
  await pending;
  await updater.check({manual: true});
  assert.equal(signal.aborted, true);
  assert.deepEqual(dialogs, []);
});

test('startup and periodic checks are scheduled once and stop with the app', t => {
  t.mock.timers.enable({apis: ['setTimeout', 'setInterval']});
  const {updater} = harness();
  let checks = 0;
  updater.check = () => { checks++; return Promise.resolve(); };
  updater.start();
  updater.start();
  t.mock.timers.tick(STARTUP_DELAY - 1);
  assert.equal(checks, 0);
  t.mock.timers.tick(1);
  assert.equal(checks, 1);
  t.mock.timers.tick(CHECK_INTERVAL - STARTUP_DELAY);
  assert.equal(checks, 2);
  updater.stop();
  t.mock.timers.tick(CHECK_INTERVAL);
  assert.equal(checks, 2);
});

test('release note failures leave the release URL in a dialog', async () => {
  const dialogs = [];
  const {updater} = harness({showMessageBox: async options => { dialogs.push(options); return {response: 1}; },
    openExternal: async () => { throw new Error('No browser'); }});
  await updater.check({manual: true});
  assert.equal(dialogs.length, 2);
  assert.match(dialogs[1].message, /无法打开版本说明/);
  assert.match(dialogs[1].detail, /https:\/\/github.com\/RM-Arena\/Arena-1\/releases\/tag\//);
});

async function installHarness(t, buttons, overrides = {}) {
  const cacheDir = await fs.mkdtemp(path.join(os.tmpdir(), 'arena-install-'));
  t.after(() => fs.rm(cacheDir, {recursive:true, force:true}));
  const steps = [], prompts = [];
  let cancel;
  const context = harness({
    cacheDir,
    showMessageBox: async options => {
      prompts.push(options);
      return {response:buttons.shift() ?? options.cancelId};
    },
    showProgress: options => {
      cancel = options.onCancel;
      return {update: item => steps.push(item.phase), close: () => steps.push('close'), focus: () => steps.push('focus')};
    },
    request: async url => {
      assert.match(url,/mac-arm64\.zip$/);
      steps.push('request');
      return {length:bytes.length, stream:Readable.from([bytes])};
    },
    prepare: async options => {
      assert.equal(options.sha256,digest.slice(7));
      assert.deepEqual(await fs.readFile(options.file),bytes);
      steps.push('staged');
      return {launch: async () => steps.push('launch'), dispose: async () => steps.push('dispose')};
    },
    quit: () => steps.push('quit'),
    ...overrides,
  });
  return {...context, cacheDir, prompts, steps, cancel:() => cancel()};
}

test('downloads, verifies and hands off before quitting only with explicit approval', async t => {
  const {updater, opened, prompts, steps} = await installHarness(t, [0,0]);
  await updater.check();
  assert.deepEqual(opened, []);
  assert.match(prompts[0].buttons[0],/下载更新/);
  assert.equal(prompts[1].defaultId, 1);
  assert.match(prompts[1].buttons[0],/重启并更新/);
  assert.ok(steps.indexOf('verifying') > steps.indexOf('request'));
  assert.deepEqual(steps.slice(-5), ['preparing','staged','close','launch','quit']);
});

test('postponing releases staged files and reuses a verified download from the menu', async t => {
  const {updater, steps, requests, prompts} = await installHarness(t, [0,1,0]);
  await updater.check();
  assert.equal(updater.phase,'ready');
  assert.equal(steps.at(-1),'dispose');
  assert.ok(!steps.includes('quit'));
  await updater.check();
  assert.equal(prompts.length,2);
  await updater.check({manual:true});
  assert.equal(requests.length,1);
  assert.equal(steps.filter(s=>s==='request').length,1);
  assert.equal(steps.at(-1),'quit');
});

test('a modified postponed file cannot be installed without a fresh download', async t => {
  const {updater, steps,cacheDir} = await installHarness(t,[0,1,0]);
  await updater.check();
  await fs.writeFile(path.join(cacheDir, updater.ready.filename),Buffer.alloc(bytes.length));
  await updater.check({manual:true});
  assert.equal(steps.filter(s=>s==='request').length,2);
  assert.equal(steps.at(-1),'quit');
});

test('installer helper failure never closes the running game', async t => {
  let disposed = false;
  const {updater,steps,prompts} = await installHarness(t,[0,0,1],{
    prepare: async()=>({launch:async()=>{throw new Error('bad signature');},dispose:async()=>{disposed=true;}}),
  });
  await updater.check();
  assert.equal(disposed,true);
  assert.ok(!steps.includes('quit'));
  assert.match(prompts.at(-1).detail,/bad signature/);
});

test('user cancellation discards partial data, suppresses errors and permits retry', async t => {
  const {promise, resolve} = Promise.withResolvers();
  const stream = new Readable({read(){resolve();}});
  const ctx=await installHarness(t,[0,0,0],{request:async()=>({stream})});
  const first=ctx.updater.check();
  await promise;
  assert.equal(ctx.updater.check({manual:true}),first);
  ctx.cancel();
  await first;
  assert.equal(ctx.prompts.length,1);
  assert.deepEqual(await fs.readdir(ctx.cacheDir),[]);
  assert.ok(!ctx.steps.includes('quit'));
  ctx.updater.request=async()=>({stream:Readable.from([bytes])});
  await ctx.updater.check({manual:true});
  assert.equal(ctx.steps.at(-1),'quit');
});

test('failed download offers an in-app retry, including from the automatic notification', async t => {
  let n=0;
  const ctx=await installHarness(t,[0,0,0],{request:async()=>{
    if(!n++)throw new Error('Network disconnected');
    return {stream:Readable.from([bytes])};
  }});
  await ctx.updater.check();
  assert.equal(n,2);
  assert.equal(ctx.prompts[1].type,'error');
  assert.deepEqual(ctx.opened,[]);
  assert.equal(ctx.steps.at(-1),'quit');
});
