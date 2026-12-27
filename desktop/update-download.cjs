const {createHash, randomUUID} = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const {Transform} = require('node:stream');
const {pipeline} = require('node:stream/promises');

const MAX_BYTES = 2 * 1024 ** 3;
const RELEASES_URL = 'https://github.com/RM-Arena/Arena-1/releases';
const ASSET_HOSTS = new Set(['release-assets.githubusercontent.com', 'objects.githubusercontent.com']);
const SAFE_NAME = /^Arena-1-[0-9a-zA-Z.+-]+-(?:mac-(?:x64|arm64)\.zip|win-(?:x64|arm64)\.exe|linux-(?:amd64|arm64)\.deb|linux-(?:x86_64|arm64)\.AppImage)$/;

// Only remove our own completed installers and abandoned partial downloads.
// Never recurse into a user directory, even when cleaning up after a crash.
async function pruneDownloads(directory, installedVersion) {
  if (!directory || !(await fsp.lstat(directory)).isDirectory()) return;
  for (const item of await fsp.readdir(directory, {withFileTypes:true})) {
    if (!item.isFile()) continue;
    const name = item.name.replace(/\.[a-f0-9-]{36}\.part$/, '');
    if (!SAFE_NAME.test(name)) continue;
    const file = path.join(directory, item.name);
    if (name.startsWith('Arena-1-' + installedVersion + '-') ||
        Date.now() - (await fsp.stat(file)).mtimeMs > (name === item.name ? 30 : 1) * 86400000) {
      await fsp.unlink(file);
    }
  }
}

function allowedRedirect(value) {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !u.port && !u.username && !u.password && ASSET_HOSTS.has(u.hostname);
  } catch { return false; }
}

// Use the system proxy through Chromium, but follow only GitHub's asset CDN.
// Neither a renderer nor a release note can supply a download destination.
function requestAsset(net, url, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const request = net.request({url, method:'GET', redirect:'manual', credentials:'omit'});
    const abort = () => { reject(signal.reason); request.abort(); };
    signal.addEventListener('abort', abort, {once:true});
    request.once('close', () => signal.removeEventListener('abort', abort));
    request.on('error', reject);
    let redirects = 0;
    request.on('redirect', (_status, _method, next) => {
      if (++redirects > 4 || !allowedRedirect(next)) {
        reject(new Error('下载地址不属于受信任的发布服务。'));
        request.abort();
        return;
      }
      request.followRedirect();
    });
    request.once('response', response => {
      const header = response.headers['content-length'];
      const size = Array.isArray(header) ? header[0] : header;
      if (response.statusCode !== 200) {
        reject(new Error(`安装包下载失败（HTTP ${response.statusCode}）。`));
        request.abort();
        return;
      }
      resolve({stream:response, length:size == null ? null : Number(size)});
    });
    request.end();
  });
}

function validateAsset({filename, version, downloadUrl, size, sha256}) {
  if (!SAFE_NAME.test(filename) || !filename.startsWith('Arena-1-' + version + '-') ||
      downloadUrl !== RELEASES_URL + '/download/v' + encodeURIComponent(version) + '/' + encodeURIComponent(filename) ||
      !Number.isSafeInteger(size) || size <= 0 || size > MAX_BYTES || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error('安装包的来源、大小或校验值无效。');
  }
}

async function verifyFile(file, asset, signal) {
  const info = await fsp.lstat(file);
  if (!info.isFile() || info.size !== asset.size) return false;
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file, {signal})) hash.update(chunk);
  return hash.digest('hex') === asset.sha256;
}

async function downloadUpdate(asset, {cacheDir, request, signal, progress, idleMs = 60000}) {
  validateAsset(asset);
  signal.throwIfAborted();
  await fsp.mkdir(cacheDir, {recursive:true, mode:0o700});
  if (!(await fsp.lstat(cacheDir)).isDirectory()) throw new Error('更新缓存目录无效。');
  const file = path.join(cacheDir, asset.filename);
  const partial = file + '.' + randomUUID() + '.part';
  const total = asset.size;
  let transferred = 0, timer, last = 0;
  const timeout = new AbortController();
  const canceled = AbortSignal.any([signal, timeout.signal]);
  const resetIdle = () => {
    clearTimeout(timer);
    timer = setTimeout(() => timeout.abort(new Error('下载超时，请检查网络后重试。')), idleMs);
    timer.unref?.();
  };
  try {
    // A postponed download is reusable, but never trust the cache on sight.
    if (await verifyFile(file, asset, signal).catch(error => {
      if (error.code !== 'ENOENT') throw error;
      return false;
    })) {
      progress({phase:'verifying', transferred:total, total});
      return file;
    }
    signal.throwIfAborted();
    resetIdle();
    const {stream, length} = await request(asset.downloadUrl, canceled);
    if (length != null && length !== total) {
      stream.destroy();
      throw new Error('安装包长度与发布信息不一致。');
    }
    const meter = new Transform({
      transform(chunk, _encoding, done) {
        transferred += chunk.length;
        if (transferred > total) return done(new Error('安装包超出发布大小。'));
        resetIdle();
        const now = Date.now();
        if (now - last >= 120 || transferred === total) {
          last = now;
          progress({phase:'downloading', transferred, total});
        }
        done(null, chunk);
      },
    });
    await pipeline(stream, meter, fs.createWriteStream(partial, {flags:'wx', mode:0o600}), {signal:canceled});
    clearTimeout(timer);
    progress({phase:'verifying', transferred, total});
    if (transferred !== total || !await verifyFile(partial, asset, signal)) {
      throw new Error('安装包不完整或 SHA-256 校验失败，已放弃安装。');
    }
    signal.throwIfAborted();
    await fsp.rename(partial, file);
    return file;
  } catch (error) {
    if (timeout.signal.aborted) throw timeout.signal.reason;
    throw error;
  } finally {
    clearTimeout(timer);
    await fsp.rm(partial, {force:true}).catch(() => {});
  }
}

module.exports = {RELEASES_URL, MAX_BYTES, allowedRedirect, requestAsset, downloadUpdate, verifyFile, pruneDownloads};
