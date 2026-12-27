const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {createUpdateWindow} = require('./update-window.cjs');

function setup(version = '0.8.0-beta.3') {
  const events = [], scripts = [], progress = [];
  let win;
  class Window extends EventEmitter {
    constructor(options) {
      super();
      win = this;
      this.options = options;
      this.webContents = Object.assign(new EventEmitter(), {
        setWindowOpenHandler: handler => { this.openHandler = handler; },
        executeJavaScript: async script => { scripts.push(script); },
      });
    }
    removeMenu() {}
    loadFile(file) { this.file = file; return Promise.resolve(); }
    show() { events.push('show'); }
    focus() { events.push('focus'); }
    isMinimized() { return false; }
    isDestroyed() { return this.destroyed; }
    setClosable(closable) { this.closable = closable; }
    destroy() { this.destroyed = true; this.emit('closed'); }
    userClose() {
      let prevented = false;
      this.emit('close', {preventDefault: () => { prevented = true; }});
      if (!prevented) this.destroy();
    }
  }
  const parent = {isDestroyed: () => false, setProgressBar: value => progress.push(value)};
  const handle = createUpdateWindow({BrowserWindow: Window, parent, version, onCancel: () => events.push('cancel')});
  return {handle, win, events, scripts, progress};
}
const loaded = () => new Promise(resolve => setImmediate(resolve));

test('the local progress window receives only a version and numeric progress', async () => {
  const {handle, win, events, scripts, progress} = setup('bad");console.log("payload")');
  assert.equal(win.options.webPreferences.sandbox, true);
  assert.equal(win.options.webPreferences.nodeIntegration, false);
  assert.deepEqual(win.openHandler(), {action: 'deny'});
  assert.match(win.file, /update-window\.html$/);
  handle.update({transferred: 9, total: 30});
  handle.update({transferred: '1);payload()', total: NaN, phase: 'payload()'});
  await loaded();
  assert.ok(!scripts.join('\n').includes('payload'));
  assert.deepEqual(progress, [0.3]);
  handle.focus();
  win.userClose();
  handle.close();
  assert.deepEqual(events, ['show', 'focus', 'cancel']);
  assert.equal(progress.at(-1), -1);
});

test('verification and installation preparation lock cancellation until the updater closes', async () => {
  const {handle, win, events, scripts, progress} = setup();
  await loaded();
  assert.equal(progress.at(-1), 2);
  for (const phase of ['verifying', 'preparing']) {
    handle.update({phase, transferred: 1024, total: 1024});
    assert.match(scripts.at(-1), new RegExp(phase));
    assert.equal(win.closable, false);
    win.userClose();
    assert.ok(!win.isDestroyed());
  }
  handle.close();
  assert.ok(win.isDestroyed());
  assert.equal(progress.at(-1), -1);
  assert.deepEqual(events, ['show']);
});

test('a fast background completion does not open a stale window or cancel a completed download', async () => {
  const {handle, events, scripts} = setup();
  handle.close();
  await loaded();
  assert.deepEqual(events, []);
  assert.deepEqual(scripts, []);
});
