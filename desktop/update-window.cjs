const path = require('node:path');

// Executed only in the local, sandboxed progress window. No preload, Node
// access, URL parameters or IPC are needed, even for the cancel button.
function mountProgress(version) {
  const element = id => document.getElementById(id);
  const cancel = element('cancel');
  const meter = element('meter');
  element('version').textContent = version ? 'v' + version : '';
  cancel.addEventListener('click', () => window.close());
  window.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !cancel.disabled) window.close();
  });
  const size = bytes => bytes >= 1e6 ? (bytes / 1e6).toFixed(1) + ' MB'
    : bytes >= 1e3 ? (bytes / 1e3).toFixed(1) + ' KB' : bytes + ' B';
  window.paintProgress = (phase, transferred, total) => {
    const downloading = phase === 'downloading';
    const label = {downloading: '正在下载更新', verifying: '正在校验更新包', preparing: '正在准备安装'}[phase];
    if (element('phase').textContent !== label) element('phase').textContent = label;
    document.body.dataset.phase = phase;
    cancel.disabled = cancel.hidden = !downloading;
    const fraction = total ? Math.min(1, transferred / total) : 0;
    if (downloading && total) meter.value = fraction;
    else meter.removeAttribute('value');
    element('percent').textContent = !downloading ? '100%' : total ? Math.floor(fraction * 100) + '%' : '';
    element('size').textContent = downloading
      ? size(transferred) + (total ? ' / ' + size(total) : '')
      : '已下载 ' + size(total || transferred);
  };
}

function createUpdateWindow({BrowserWindow, parent, version, onCancel}) {
  const win = new BrowserWindow({
    parent, title: 'Arena-1 更新', show: false, width: 454, height: 222, useContentSize: true,
    resizable: false, maximizable: false, fullscreenable: false, autoHideMenuBar: true,
    skipTaskbar: true, backgroundColor: '#101c27',
    webPreferences: {nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true},
  });
  if (process.platform !== 'darwin') win.removeMenu();
  const contents = win.webContents;
  contents.setWindowOpenHandler(() => ({action: 'deny'}));
  contents.on('will-navigate', event => event.preventDefault());
  contents.on('will-attach-webview', event => event.preventDefault());

  let loaded = false, ended = false, timer;
  let phase = 'downloading', transferred = 0, total = 0;
  const progress = value => {
    if (parent && !parent.isDestroyed()) parent.setProgressBar(value);
  };
  const finish = cancelled => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    progress(-1);
    if (cancelled) onCancel();
  };
  function close() {
    finish(false);
    if (!win.isDestroyed()) win.destroy();
  }
  function fail() {
    if (!ended) finish(phase === 'downloading');
    close();
  }
  win.on('close', event => {
    if (ended) return;
    if (phase !== 'downloading') event.preventDefault();
    else finish(true);
  });
  win.on('closed', () => finish(phase === 'downloading'));
  contents.on('render-process-gone', fail);

  function paint() {
    timer = undefined;
    if (!loaded || ended) return;
    progress(phase === 'downloading' && total ? Math.min(1, transferred / total) : 2);
    contents.executeJavaScript(`window.paintProgress("${phase}",${transferred},${total})`).catch(fail);
  }

  const label = typeof version === 'string' && /^[a-zA-Z0-9.+-]+$/.test(version) ? version : '';
  win.loadFile(path.join(__dirname, 'update-window.html')).then(async () => {
    if (ended) return;
    await contents.executeJavaScript(`(${mountProgress.toString()})(${JSON.stringify(label)})`);
    if (ended) return;
    loaded = true;
    paint();
    win.show();
  }).catch(fail);

  return {
    close,
    focus() {
      if (!loaded || ended) return;
      if (win.isMinimized()) win.restore();
      win.focus();
    },
    update(next) {
      if (ended) return;
      if (Number.isSafeInteger(next.total) && next.total >= 0) total = next.total;
      if (Number.isSafeInteger(next.transferred) && next.transferred >= 0) transferred = next.transferred;
      if (['downloading', 'verifying', 'preparing'].includes(next.phase) && phase !== next.phase) {
        phase = next.phase;
        win.setClosable(phase === 'downloading');
        clearTimeout(timer);
        paint();
      } else if (loaded && !timer) {
        // Only repaint the newest sample, regardless of network chunk size.
        timer = setTimeout(paint, 80);
      }
    },
  };
}

module.exports = {createUpdateWindow};
