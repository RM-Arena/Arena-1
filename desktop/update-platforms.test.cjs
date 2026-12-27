const test = require('node:test');
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs/promises');
const path = require('node:path');
const {PassThrough} = require('node:stream');
const {EventEmitter} = require('node:events');
const {createHash} = require('node:crypto');
const {preparePlatform} = require('./update-platforms.cjs');

const version = '0.9.0-beta.2';
const magic = Buffer.from('7f454c4600000000414902', 'hex');
const old = Buffer.concat([magic, Buffer.from('old')]), next = Buffer.concat([magic, Buffer.from('new')]);
const sha256 = createHash('sha256').update(next).digest('hex');

async function fixture(t, suffix) {
  const base = path.resolve('build/update-platforms');
  await fs.mkdir(base, {recursive: true});
  const root = await fs.mkdtemp(path.join(base, "Arena [user's] $data & "));
  t.after(() => fs.rm(root, {force: true, recursive: true}));
  const file = path.join(root, `Arena-1-${version}-${suffix}`);
  const platform = suffix.startsWith('win') ? 'win32' : 'linux';
  const exe = path.join(root, platform === 'win32' ? 'Arena-1.exe' : 'arena-1');
  await fs.writeFile(file, next);
  await fs.writeFile(exe, old);
  let appImagePath;
  if (suffix.endsWith('AppImage')) {
    appImagePath = path.join(root, "Current App [1].AppImage");
    await fs.writeFile(appImagePath, old, {mode: 0o755});
  }
  return {file, exe, version, platform, appImagePath, arch: 'x64', sha256};
}

function mockHelper(t, ack = true) {
  const record = {};
  t.mock.method(cp, 'spawn', (program, args, options) => {
    const child = Object.assign(new EventEmitter(), {stdout: new PassThrough(),
      unref: () => { record.unref = true; }, kill: () => {}});
    Object.assign(record, {program, args, options});
    process.nextTick(() => ack ? child.stdout.write('READY\r\n') : child.emit('exit', 1));
    return child;
  });
  return record;
}

test('Windows NSIS uses the registered installation and requests launch after setup', async t => {
  const opts = await fixture(t, 'win-x64.exe');
  await fs.writeFile(path.join(path.dirname(opts.exe), 'Uninstall Arena-1.exe'), '');
  const cmd = mockHelper(t);
  const prepared = await preparePlatform(opts);
  assert.equal(cmd.program, undefined);
  await prepared.launch();
  assert.match(cmd.program, /powershell\.exe$/);
  assert.equal(cmd.options.detached, true);
  assert.equal(cmd.options.env.ARENA_UPDATE_NSIS, '1');
  assert.equal(cmd.options.env.ARENA_UPDATE_FILE, opts.file);
  assert.equal(cmd.options.env.ARENA_UPDATE_DIGEST, sha256);
  const code = cmd.args.at(-1);
  assert(!code.includes(opts.file));
  assert.match(code, /'\/S','--updated','--force-run'/);
  assert(code.indexOf('WaitForExit(120000)') < code.indexOf('Start-Process'));
  assert(cmd.unref);
});

test('Windows portable copies get an explicit first-time setup wizard', async t => {
  const opts = await fixture(t, 'win-x64.exe');
  const cmd = mockHelper(t);
  const prepared = await preparePlatform(opts);
  assert.match(prepared.notice, /安装向导/);
  await prepared.launch();
  assert.equal(cmd.options.env.ARENA_UPDATE_NSIS, '0');
});

test('reject an unacknowledged helper, wrong package, digest, and aborted download', async t => {
  const opts = await fixture(t, 'win-x64.exe');
  mockHelper(t, false);
  const prepared = await preparePlatform(opts);
  await assert.rejects(prepared.launch(), /installer/);
  await assert.rejects(preparePlatform({...opts, arch: 'arm64'}), /Incompatible/);
  await assert.rejects(preparePlatform({...opts, sha256: 'bad'}), /Invalid/);
  await assert.rejects(preparePlatform({...opts, signal: AbortSignal.abort()}), {name: 'AbortError'});
});

test('DEB verifies installed ownership and requests OS authorization only for dpkg', async t => {
  const opts = await fixture(t, 'linux-amd64.deb');
  const cmd = mockHelper(t);
  let owner = 'other-package';
  // Do not inherit execFile[util.promisify.custom] from the original Node
  // method, which would invoke the live package manager despite the mock.
  const execFile = cp.execFile;
  t.after(() => { cp.execFile = execFile; });
  cp.execFile = (name, args, options, callback) => {
    if (name === '/usr/bin/dpkg-query') callback(null, {stdout: owner + ': ' + args[1]});
    else {
      assert.equal(name, '/usr/bin/dpkg-deb');
      assert.deepEqual(args, ['-f', opts.file, 'Package']);
      callback(null, {stdout: 'arena-1\n'});
    }
  };
  t.mock.method(fs, 'access', async name => assert.equal(name, '/usr/bin/pkexec'));
  await assert.rejects(preparePlatform(opts), /identity/);
  owner = 'arena-1';
  const prepared = await preparePlatform(opts);
  assert.match(prepared.notice, /管理员/);
  await prepared.launch();
  assert.equal(cmd.program, '/bin/sh');
  assert(!cmd.args[1].includes(opts.file));
  assert.match(cmd.args[1], /pkexec --disable-internal-agent \/usr\/bin\/dpkg -i "\$file"/);
  assert.equal(cmd.args.at(-2), await fs.realpath(opts.exe));
});

test('AppImage stages next to the original, cancels cleanly and rejects unrelated targets', async t => {
  const opts = await fixture(t, 'linux-x86_64.AppImage');
  const prepared = await preparePlatform(opts);
  assert.deepEqual(await fs.readFile(opts.appImagePath), old);
  await prepared.dispose();
  await assert.rejects(prepared.launch(), /取消/);
  assert.deepEqual(await fs.readFile(opts.appImagePath), old);
  assert(!((await fs.readdir(path.dirname(opts.file))).some(p => p.startsWith('.arena-update-'))));
  await fs.writeFile(opts.appImagePath, 'something else');
  await assert.rejects(preparePlatform(opts), /Invalid AppImage/);
});

for (const result of ['success', 'failed startup', 'changed binary']) {
  test('AppImage handoff: ' + result, {skip: process.platform === 'win32'}, async t => {
    const opts = await fixture(t, 'linux-x86_64.AppImage');
    const cmd = mockHelper(t);
    const prepared = await preparePlatform(opts);
    await prepared.launch();
    await assert.rejects(prepared.launch(), /启动/);
    await prepared.dispose(); // after handoff, only the helper owns the stage
    assert(!cmd.args[1].includes(opts.file));
    const work = cmd.args.at(-1);
    assert.deepEqual(await fs.readFile(path.join(work, 'next')), next);
    if (result === 'changed binary') await fs.writeFile(path.join(work, 'next'), 'changed');
    // Exercise the shell's verification, swap, rollback and cleanup on fixtures
    // only. Stub the actual application, parent process and desktop notifier.
    const args = [...cmd.args];
    args[1] = args[1].replace('while kill -0 "$owner"', 'while false')
      .replace('"$target" --updated &', result === 'failed startup' ? 'false &' : 'true &')
      .replaceAll('exec "$target"', 'exit 0').replace('/usr/bin/notify-send', 'true')
      .replace('/bin/sleep 5', '/bin/sleep 0.15');
    if (process.platform === 'darwin') args[1] = args[1]
      .replace('/usr/bin/sha256sum', '/usr/bin/shasum -a 256')
      .replaceAll('/bin/mv -fT --', '/bin/mv -f');
    const run = cp.spawnSync(cmd.program, args, {encoding: 'utf8', timeout: 5000});
    assert.equal(run.status, result === 'changed binary' ? 1 : 0, run.stderr);
    assert.deepEqual(await fs.readFile(opts.appImagePath), result === 'success' ? next : old);
  });
}
