// Keep the downloaded ZIP separate from the running application. In particular,
// never use the renderer or a file from the new release as the install helper.
const fs = require('node:fs/promises');
// Electron treats app.asar as a virtual directory. For removal the staged
// bundle must be traversed as ordinary files, including its app.asar.
const disk = process.versions.electron ? require('original-fs').promises : fs;
const path = require('node:path');
const {randomBytes} = require('node:crypto');
const {spawn} = require('node:child_process');
const {once} = require('node:events');

function bundle(exe) {
  const app = path.resolve(exe, '../../..');
  if (!path.isAbsolute(exe) || !app.endsWith('.app') ||
      path.join(app, 'Contents/MacOS/Arena-1') !== exe ||
      app.includes('/AppTranslocation/')) {
    throw new Error('请先将 Arena-1 移到可写的应用程序目录，并从那里重新打开。');
  }
  return app;
}

function staging(app, id) {
  return path.join(path.dirname(app), '.arena-1-update-' + id);
}

// The child acknowledges only after checking both bundles. From that point
// on, closing the desktop (including aborting its download) must not kill it.
async function runHelper(python, source, args, signal) {
  const install = args[0] === 'install';
  const child = spawn(python, ['-I', '-B', '-S', '-c', source, ...args], {
    detached: install, stdio: ['ignore', 'pipe', 'pipe'], cwd: '/',
    env: {PATH: '/usr/bin:/bin', HOME: process.env.HOME},
  });
  let output = '', error = '';
  const stop = () => child.kill();
  const timer = setTimeout(stop, install ? 90000 : 300000);
  signal?.addEventListener('abort', stop, {once: true});
  if (signal?.aborted) stop();
  try {
    const ready = new Promise(resolve => child.stdout.on('data', data => {
      output += data;
      if (install && output === 'ready\n') resolve(true);
    }));
    child.stderr.on('data', data => { error = (error + data).slice(-1024); });
    const exit = once(child, 'close').then(([code]) => {
      if (code !== 0 || install) throw new Error(error.trim() || '安装助手未能完成校验。');
      return false;
    });
    if (await Promise.race([exit, ready])) {
      child.unref();
      child.stdout.destroy();
      child.stderr.destroy();
    }
    return output.trim();
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

async function prepareMac({file, version, arch, exe = process.execPath, sha256, signal}) {
  signal?.throwIfAborted();
  const app = bundle(exe);
  const id = randomBytes(16).toString('hex');
  const stage = staging(app, id);
  const python = path.join(app, 'Contents/Resources/runtime/python/bin/python3');
  const source = await fs.readFile(path.join(__dirname, 'update-mac.py'), 'utf8');
  try {
    await fs.mkdir(stage, {mode: 0o700});
  } catch {
    throw new Error('应用所在目录不可写。请将 Arena-1 移到可写的应用程序目录，重新打开后再试。');
  }
  let state = 'prepared';
  const dispose = async () => {
    if (state !== 'prepared') return;
    state = 'disposed';
    await disk.rm(stage, {recursive: true, force: true});
  };
  try {
    const ticket = await runHelper(python, source, [
      'prepare', app, stage, path.resolve(file), version, arch, sha256,
    ], signal);
    signal?.throwIfAborted();
    const launch = async () => {
      if (state !== 'prepared') throw new Error('更新已取消或已启动。');
      signal?.throwIfAborted();
      state = 'launching';
      try {
        const smoke = process.argv.includes('--smoke-test');
        await runHelper(python, source, [
          'install', app, stage, ticket, String(process.pid), id,
          smoke ? 'smoke' : 'normal', smoke ? process.env.RMUC_DESKTOP_DATA || '' : '',
        ], signal);
        state = 'launched';
      } catch (error) {
        state = 'prepared';
        throw error;
      }
    };
    return {launch, dispose};
  } catch (error) {
    await dispose();
    throw error;
  }
}

// A launch argument is never interpreted as a path. Only confirm the swap
// when the private staging directory names the actual running app inode.
async function confirmMacUpdate() {
  const id = process.argv.find(arg => /^--arena-update=[a-f0-9]{32}$/.test(arg))?.split('=')[1];
  if (!id || process.platform !== 'darwin') return;
  const app = bundle(process.execPath);
  const stage = staging(app, id);
  const pending = path.join(stage, 'pending');
  const folder = await fs.lstat(stage).catch(() => null);
  if (!folder?.isDirectory() || folder.uid !== process.getuid() || (folder.mode & 0o077)) return;
  const stat = await fs.lstat(pending).catch(() => null);
  if (!stat?.isFile() || stat.size > 64) return;
  const current = await fs.lstat(app, {bigint: true});
  if (await fs.readFile(pending, 'utf8') === String(current.ino)) {
    await fs.rename(pending, path.join(stage, 'ready'));
  }
}

module.exports = {prepareMac, confirmMacUpdate};
