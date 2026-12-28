const {RELEASES_URL, MAX_BYTES, downloadUpdate, pruneDownloads} = require('./update-download.cjs');
const API_URL = 'https://api.github.com/repos/RM-Arena/Arena-1/releases?per_page=30';
const STARTUP_DELAY = 5000;
const CHECK_INTERVAL = 6 * 60 * 60 * 1000;

function parseVersion(value) {
  if (typeof value !== 'string') return null;
  const match = /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*))?(?:\+[\da-zA-Z-]+(?:\.[\da-zA-Z-]+)*)?$/.exec(value);
  if (!match) return null;
  const core = match.slice(1, 4).map(Number);
  const prerelease = match[4]?.split('.') || [];
  if (!core.every(Number.isSafeInteger) || prerelease.some(part => /^0\d+$/.test(part))) return null;
  return {core, prerelease};
}

function compareVersions(left, right) {
  const a = parseVersion(left), b = parseVersion(right);
  if (!a || !b) throw new Error('Invalid application version');
  for (let index = 0; index < 3; index++) {
    if (a.core[index] !== b.core[index]) return a.core[index] > b.core[index] ? 1 : -1;
  }
  if (!a.prerelease.length || !b.prerelease.length) return Math.sign(b.prerelease.length) - Math.sign(a.prerelease.length);
  for (let index = 0; index < Math.max(a.prerelease.length, b.prerelease.length); index++) {
    const x = a.prerelease[index], y = b.prerelease[index];
    if (x === y) continue;
    if (x === undefined || y === undefined) return x === undefined ? -1 : 1;
    const numericX = /^\d+$/.test(x), numericY = /^\d+$/.test(y);
    if (numericX !== numericY) return numericX ? -1 : 1;
    return (numericX ? BigInt(x) > BigInt(y) : x > y) ? 1 : -1;
  }
  return 0;
}

function installerName(version, platform, arch, appImage) {
  if (!['arm64', 'x64'].includes(arch)) return null;
  const base = `Arena-1-${version}`;
  // v0.8.1 was the last release with an Intel Mac build.
  if (platform === 'darwin') return arch === 'arm64' ? `${base}-mac-arm64.zip` : null;
  if (platform === 'win32') return `${base}-win-${arch}.exe`;
  if (platform !== 'linux') return null;
  return appImage ? `${base}-linux-${arch === 'x64' ? 'x86_64' : arch}.AppImage`
    : `${base}-linux-${arch === 'x64' ? 'amd64' : arch}.deb`;
}

function findUpdate(releases, currentVersion, {platform = process.platform, arch = process.arch, appImage = !!process.env.APPIMAGE} = {}) {
  const published = releases.filter(release => release && !release.draft && release.published_at && parseVersion(release.tag_name));
  if (!published.length) throw new Error('未找到已发布的版本 / No published releases were found.');
  // Stable installations stay on the stable channel. A beta can graduate
  // to a final build of the same version without a separate installer.
  const eligible = parseVersion(currentVersion)?.prerelease.length ? published
    : published.filter(r => !r.prerelease && !parseVersion(r.tag_name).prerelease.length);
  if (!eligible.length) return null;
  const latest = eligible.sort((a, b) => compareVersions(b.tag_name, a.tag_name))[0];
  if (compareVersions(latest.tag_name, currentVersion) <= 0) return null;
  const version = latest.tag_name.replace(/^v/, '');
  const releaseUrl = `${RELEASES_URL}/tag/${encodeURIComponent(latest.tag_name)}`;
  // Require GitHub's digest and an exact asset in the project's own release.
  // Never install a different package format just because it is available.
  const filename = installerName(version, platform, arch, appImage);
  if (filename && latest.tag_name === 'v' + version && Array.isArray(latest.assets)) {
    const downloadUrl = `${RELEASES_URL}/download/${encodeURIComponent(latest.tag_name)}/${encodeURIComponent(filename)}`;
    const asset = latest.assets.find(a => a?.name === filename && a.state === 'uploaded' &&
      Number.isSafeInteger(a.size) && a.size > 0 && a.size <= MAX_BYTES && a.browser_download_url === downloadUrl &&
      /^sha256:[a-f0-9]{64}$/i.test(a.digest));
    if (asset) return {version, releaseUrl, downloadUrl, filename, size: asset.size, sha256: asset.digest.slice(7).toLowerCase()};
  }
  return {version, releaseUrl, downloadUrl: null};
}

async function fetchReleases(fetch, version, signal) {
  const response = await fetch(API_URL, {
    credentials: 'omit', redirect: 'error',
    headers: {'Accept': 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': `Arena-1/${version}`},
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : AbortSignal.timeout(15000),
  });
  if (!response.ok) throw new Error(`发布服务暂不可用 / Release service unavailable (HTTP ${response.status}).`);
  const releases = await response.json();
  if (!Array.isArray(releases)) throw new Error('发布服务返回了无效数据 / Invalid release response.');
  return releases;
}

class AppUpdates {
  constructor({version, fetch, showMessageBox, openExternal, onCheckingChange = () => {}, onPhaseChange = () => {},
    cacheDir, request, prepare, showProgress, quit, platform = process.platform, arch = process.arch, appImage = !!process.env.APPIMAGE}) {
    this.version = version;
    this.fetch = fetch;
    this.showMessageBox = showMessageBox;
    this.openExternal = openExternal;
    this.onCheckingChange = onCheckingChange;
    Object.assign(this, {cacheDir, request, prepare, showProgress, quit, onPhaseChange});
    this.phase = 'idle';
    this.ready = null;
    this.target = {platform, arch, appImage};
    this.checking = false;
    this.stopped = false;
    this.notifiedVersion = null;
  }

  start() {
    if (this.stopped || this.intervalTimer) return;
    void pruneDownloads(this.cacheDir, this.version).catch(() => {});
    this.startupTimer = setTimeout(() => { this.startupTimer = null; void this.check(); }, STARTUP_DELAY);
    this.intervalTimer = setInterval(() => { void this.check(); }, CHECK_INTERVAL);
    this.startupTimer.unref?.();
    this.intervalTimer.unref?.();
  }

  stop() {
    this.stopped = true;
    clearTimeout(this.startupTimer);
    clearInterval(this.intervalTimer);
    const settling = this.progress && this.pending;
    this.controller?.abort();
    this.progress?.close();
    if (this.prepared && this.phase !== 'installing') return this.prepared.dispose().catch(() => {});
    return settling;
  }

  check({manual = false} = {}) {
    if (this.stopped) return Promise.resolve();
    if (this.ready && !manual) return Promise.resolve();
    if (manual && this.progress) this.progress.focus();
    this.manualRequested ||= manual;
    if (this.pending) return this.pending;
    this.checking = true;
    this.phase = this.ready ? 'verifying' : 'checking';
    this.controller = new AbortController();
    this.onCheckingChange(true);
    this.pending = this.run().finally(() => {
      this.pending = null;
      this.manualRequested = false;
      this.checking = false;
      this.phase = this.ready ? 'ready' : 'idle';
      this.onCheckingChange(false);
    });
    return this.pending;
  }

  async run() {
    if (this.ready) return this.install(this.ready);
    try {
      const releases = await fetchReleases(this.fetch, this.version, this.controller.signal);
      if (this.stopped) return;
      const update = findUpdate(releases, this.version, this.target);
      if (!update) {
        if (this.manualRequested) await this.showMessageBox({type:'info', title:'Arena-1',
          message:'当前已是最新版本 / You’re up to date', detail:`Arena-1 ${this.version}`, buttons:['确定 / OK']});
        return;
      }
      if (!this.manualRequested && this.notifiedVersion === update.version) return;
      this.notifiedVersion = update.version;
      const supported = !!(update.downloadUrl && this.prepare);
      const instructions = !this.prepare ? '源码运行模式不替换应用，请在已安装的桌面版中更新。'
        : !update.downloadUrl ? '这个版本暂时没有适用于本机且可校验的安装包，请稍后再试。'
        : `下载大小 ${(update.size / 1e6).toFixed(1)} MB。下载期间可以继续使用，确认重启后才会安装。\nChoose when to restart after the download.`;
      const result = await this.showMessageBox({
        type:'info', title:'Arena-1', message:`发现新版本 / Update available: ${update.version}`,
        detail:`当前版本 / Current: ${this.version}\n\n${instructions}`,
        buttons:supported ? ['下载更新 / Download', '查看版本说明 / Release notes', '稍后 / Later']
          : ['关闭 / Close', '查看版本说明 / Release notes'],
        defaultId:0, cancelId:supported ? 2 : 0, noLink:true,
      });
      if (this.stopped) return;
      if (result.response === 1) return this.openNotes(update.releaseUrl);
      if (supported && result.response === 0) return this.install(update);
    } catch (error) {
      if (this.stopped || !this.manualRequested) return;
      await this.showMessageBox({type:'warning', title:'Arena-1', message:'暂时无法检查更新 / Unable to check for updates',
        detail:`请检查网络后再次选择“检查更新”。\n${error.message}`, buttons:['关闭 / Close']});
    }
  }

  async install(update) {
    while (!this.stopped) {
      const {signal} = this.controller;
      let prepared, handedOff = false, failure;
      const progress = data => {
        if (signal.aborted) return;
        if (this.phase !== data.phase) {
          this.phase = data.phase;
          this.onPhaseChange();
        }
        this.progress?.update(data);
      };
      try {
        this.progress = this.showProgress({version:update.version, onCancel:() => this.controller?.abort()});
        progress({phase:this.ready ? 'verifying' : 'downloading', transferred:this.ready ? update.size : 0, total:update.size});
        const file = await downloadUpdate(update, {cacheDir:this.cacheDir, request:this.request, signal, progress});
        signal.throwIfAborted();
        progress({phase:'preparing', transferred:update.size, total:update.size});
        prepared = await this.prepare({file, version:update.version, sha256:update.sha256, signal, ...this.target});
        this.prepared = prepared;
        signal.throwIfAborted();
        this.progress.close();
        this.progress = null;
        this.ready = update;
        const result = await this.showMessageBox({type:'info', title:'Arena-1',
          message:`更新已就绪 / Update ready · ${update.version}`,
          detail:['重启将结束当前对局和训练，请先保存进度。选择“稍后”可从帮助菜单继续更新。',
            'Restarting stops active matches and training. Save your work first.', prepared.notice].filter(Boolean).join('\n'),
          buttons:['重启并更新 / Restart and install', '稍后 / Later'], defaultId:1, cancelId:1, noLink:true});
        if (signal.aborted || result.response !== 0) return;
        this.phase = 'installing';
        this.onPhaseChange();
        await prepared.launch();
        handedOff = true;
        this.ready = null;
        this.quit();
        return;
      } catch (error) {
        if (signal.aborted || this.stopped) return;
        this.ready = null;
        failure = error;
      } finally {
        this.progress?.close();
        this.progress = null;
        this.prepared = null;
        if (prepared && !handedOff) await prepared.dispose().catch(() => {});
      }
      if (this.stopped) return;
      const result = await this.showMessageBox({type:'error', title:'Arena-1',
        message:'更新未完成 / Update failed',
        detail:`原版本可继续使用。\n${failure.message}`, buttons:['重试 / Retry', '稍后 / Later'],
        defaultId:1, cancelId:1, noLink:true});
      if (result.response !== 0) return;
    }
  }

  async openNotes(url) {
    try { await this.openExternal(url); }
    catch {
      if (!this.stopped) await this.showMessageBox({type:'error', title:'Arena-1', message:'无法打开版本说明 / Cannot open release notes',
        detail:url, buttons:['确定 / OK']});
    }
  }
}

module.exports = {AppUpdates, compareVersions, findUpdate, fetchReleases, RELEASES_URL, API_URL, STARTUP_DELAY, CHECK_INTERVAL};
