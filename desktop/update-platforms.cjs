const fs = require('node:fs/promises');
const path = require('node:path');
const cp = require('node:child_process');
const {promisify} = require('node:util');
const {createInterface} = require('node:readline');

// Fixed programs only. Never put download names, install paths or release
// metadata into shell source. The helper acknowledges startup before quitting
// the application and waits for the backend and Electron to release file locks.
const windows = String.raw`
$ErrorActionPreference = 'Stop'
$parent = Get-Process -Id ([int]$env:ARENA_UPDATE_PID)
$setup = $env:ARENA_UPDATE_FILE
function Verify-Setup {
  if ((Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash -ne $env:ARENA_UPDATE_DIGEST) {
    throw 'Update checksum mismatch'
  }
}
Verify-Setup
[Console]::WriteLine('READY')
if (-not $parent.WaitForExit(120000)) { exit 1 }
try {
  Verify-Setup
  $options = @{ FilePath = $setup; PassThru = $true }
  if ($env:ARENA_UPDATE_NSIS -eq '1') {
    $options.ArgumentList = @('/S','--updated','--force-run')
  }
  $installer = Start-Process @options
  $installer.WaitForExit()
  if ($installer.ExitCode -ne 0) { throw 'Installation was cancelled or failed' }
  Remove-Item -LiteralPath $setup -Force -ErrorAction SilentlyContinue
} catch {
  if (Test-Path -LiteralPath $env:ARENA_UPDATE_EXE -PathType Leaf) {
    Start-Process -FilePath $env:ARENA_UPDATE_EXE
  }
  exit 1
}
`;

const linux = String.raw`
set -eu
owner=$1
file=$2
digest=$3
target=$4
work=$5
verify() {
  checksum=$(/usr/bin/sha256sum < "$1") || return 1
  [ "$checksum" = "$digest  -" ]
}
notify() {
  /usr/bin/notify-send 'Arena-1' '更新未完成，请重新检查更新。' >/dev/null 2>&1 || :
}
if [ -n "$work" ]; then verify "$work/next"; else verify "$file"; fi
echo READY
exec >/dev/null 2>&1
cleanup() {
  [ -n "$work" ] || return 0
  /bin/rm -f -- "$work/next" "$work/previous" "$work/candidate"
  /bin/rmdir -- "$work" || :
}
remaining=120
while kill -0 "$owner" 2>/dev/null; do
  [ "$remaining" -gt 0 ] || { cleanup; exit 1; }
  remaining=$((remaining-1))
  /bin/sleep 1
done
if [ -z "$work" ]; then
  if verify "$file" && /usr/bin/pkexec --disable-internal-agent /usr/bin/dpkg -i "$file"; then
    /bin/rm -f -- "$file" || :
  else
    notify
  fi
  exec "$target"
fi
# Both links are on the installation filesystem. Keep the old image executable
# until the new image has started. Never overwrite a concurrent replacement.
if [ ! "$target" -ef "$work/previous" ]; then
  cleanup
  notify
  exit 1
fi
if ! verify "$work/next" || ! /bin/mv -fT -- "$work/next" "$target"; then
  cleanup
  notify
  exec "$target"
fi
"$target" --updated &
newpid=$!
/bin/sleep 5
if ! kill -0 "$newpid" 2>/dev/null && ! wait "$newpid"; then
  notify
  [ "$target" -ef "$work/candidate" ] || exit 1
  /bin/mv -fT -- "$work/previous" "$target"
  cleanup
  exec "$target"
fi
cleanup
/bin/rm -f -- "$file"
`;

// A PowerShell policy, missing executable or bad checksum should leave the
// application running. Don't pass the app's AbortSignal to the detached child:
// a successful handoff is immediately followed by app.quit().
function handoff(program, args, env, signal) {
  signal?.throwIfAborted();
  return new Promise((resolve, reject) => {
    const child = cp.spawn(program, args, {
      env, cwd: path.dirname(program), detached: true, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    });
    const output = createInterface({input: child.stdout});
    const timer = setTimeout(fail, 30000);
    let settled = false;
    function finish() {
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', fail);
      child.removeListener('exit', fail);
      output.close();
      child.stdout.destroy();
      child.unref();
    }
    function fail() {
      if (settled) return;
      finish();
      if (child.pid && child.exitCode == null) child.kill();
      reject(new Error('更新程序未能启动，请检查文件完整性和安装权限。 / Cannot start the installer.'));
    }
    child.once('error', fail);
    child.once('exit', fail);
    signal?.addEventListener('abort', fail, {once: true});
    output.once('line', line => {
      if (settled) return;
      if (line !== 'READY') return fail();
      finish();
      resolve();
    });
  });
}

function prepared(start, notice = '', clean = async () => {}) {
  let state = 'prepared';
  return {
    notice,
    async launch() {
      if (state !== 'prepared') throw new Error('更新已取消或已启动。');
      state = 'launching';
      try { await start(); state = 'launched'; }
      catch (error) { state = 'prepared'; throw error; }
    },
    async dispose() {
      if (state !== 'prepared') return;
      state = 'disposed';
      await clean();
    },
  };
}

async function preparePlatform({file, version, arch, exe = process.execPath, platform,
  appImagePath = process.env.APPIMAGE, sha256, signal}) {
  signal?.throwIfAborted();
  if (!/^[0-9a-f]{64}$/.test(sha256) || !path.isAbsolute(file) || !path.isAbsolute(exe) ||
      !(await fs.lstat(file)).isFile()) throw new Error('无效的安装包 / Invalid update file');
  const name = path.basename(file);
  const env = {...process.env};
  delete env.ELECTRON_RUN_AS_NODE;
  if (platform === 'win32' && name === `Arena-1-${version}-win-${arch}.exe`) {
    const powershell = path.join(env.SystemRoot || env.SYSTEMROOT || 'C:\\Windows', 'System32',
      'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const uninstall = path.join(path.dirname(exe), 'Uninstall Arena-1.exe');
    const nsis = await fs.lstat(uninstall).then(s => s.isFile(), err => {
      if (err.code === 'ENOENT') return false;
      throw err;
    });
    Object.assign(env, {
      ARENA_UPDATE_PID: String(process.pid), ARENA_UPDATE_FILE: file, ARENA_UPDATE_EXE: exe,
      ARENA_UPDATE_DIGEST: sha256, ARENA_UPDATE_NSIS: nsis ? '1' : '0',
    });
    return prepared(
      () => handoff(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', windows], env, signal),
      nsis ? '' : '当前为免安装版。重启时请在安装向导中选择独立目录，原目录会保留。 / Choose a separate folder in Setup for this portable copy.',
    );
  }
  const image = `Arena-1-${version}-linux-${arch === 'x64' ? 'x86_64' : arch}.AppImage`;
  const deb = `Arena-1-${version}-linux-${arch === 'x64' ? 'amd64' : arch}.deb`;
  if (platform !== 'linux' || name !== (appImagePath ? image : deb)) {
    throw new Error('安装包与当前应用不匹配 / Incompatible update package');
  }

  const launch = (target, work) => handoff('/bin/sh',
    ['-c', linux, 'arena-update', String(process.pid), file, sha256, target, work], env, signal);
  if (!appImagePath) {
    const run = promisify(cp.execFile);
    const executable = await fs.realpath(exe);
    const query = {signal, timeout: 10000};
    const owner = await run('/usr/bin/dpkg-query', ['-S', executable], query);
    const packageInfo = await run('/usr/bin/dpkg-deb', ['-f', file, 'Package'], query);
    if (owner.stdout.trim() !== 'arena-1: ' + executable || packageInfo.stdout.trim() !== 'arena-1') {
      throw new Error('当前安装不属于 Arena-1 DEB 软件包 / Package identity mismatch');
    }
    await fs.access('/usr/bin/pkexec', fs.constants.X_OK);
    return prepared(() => launch(executable, ''),
      '安装时系统将请求管理员授权。 / System authorization is required for installation.');
  }
  // AppImage is mounted at a temporary path. Replace its backing file instead.
  if (!path.isAbsolute(appImagePath) || !(await fs.lstat(appImagePath)).isFile() ||
      await fs.realpath(appImagePath) === await fs.realpath(file)) {
    throw new Error('无法确定 AppImage 安装路径 / Invalid AppImage location');
  }
  // A stale APPIMAGE environment variable must not cause an unrelated file
  // to be replaced. Type 2 AppImages carry the AI 02 mark at offset 8.
  for (const imagePath of [appImagePath, file]) {
    const imageFile = await fs.open(imagePath, 'r');
    try {
      const header = Buffer.alloc(11);
      await imageFile.read(header);
      if (header.readUInt32BE(0) !== 0x7f454c46 || header.readUIntBE(8, 3) !== 0x414902)
        throw new Error('AppImage 文件格式不正确 / Invalid AppImage');
    } finally { await imageFile.close(); }
  }
  for (const key of ['APPDIR', 'APPIMAGE', 'ARGV0', 'OWD', 'LD_LIBRARY_PATH', 'LD_PRELOAD']) delete env[key];
  const dir = await fs.mkdtemp(path.join(path.dirname(appImagePath), '.arena-update-'));
  const dispose = () => fs.rm(dir, {recursive: true, force: true});
  try {
    const next = path.join(dir, 'next');
    await fs.link(appImagePath, path.join(dir, 'previous'));
    await fs.copyFile(file, next, fs.constants.COPYFILE_EXCL);
    await fs.chmod(next, 0o700 | ((await fs.stat(appImagePath)).mode & 0o055));
    await fs.link(next, path.join(dir, 'candidate'));
    signal?.throwIfAborted();
    return prepared(() => launch(appImagePath, dir), '', dispose);
  } catch (error) {
    await dispose();
    throw error;
  }
}

module.exports = {preparePlatform};
