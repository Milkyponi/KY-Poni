const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const main = fs.readFileSync(path.resolve(__dirname, '../src/electron_main.js'), 'utf8');
const vm = require('node:vm');
const { create, configureLogin } = require('../src/desktop');

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ky-desktop-'));
const bounds = { x: 20, y: 45, width: 1100, height: 740 };
const app = Object.assign(new EventEmitter(), { getPath: () => folder, isPackaged: true });
const keys = new Map();
let tray, confirm = 0;
const electron = {
  app,
  screen: { getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }] },
  Tray: class extends EventEmitter {
    constructor() { super(); tray = this; }
    setToolTip(text) { this.tip = text; }
    setContextMenu(menu) { this.menu = menu; }
    destroy() { tray = null; }
  },
  Menu: { buildFromTemplate: items => items },
  dialog: { showMessageBoxSync: () => confirm },
  globalShortcut: {
    register(key, fn) {
      if (key === 'F15') throw Error('unsupported');
      if (keys.has(key) || key === 'F14') return false;
      keys.set(key, fn);
      return true;
    },
    unregister: key => keys.delete(key)
  }
};
function windowStub() {
  return Object.assign(new EventEmitter(), {
    webContents: new EventEmitter(), visible: false, minimized: false,
    show() { this.visible = true; }, hide() { this.visible = false; },
    isVisible() { return this.visible; }, focus() {}, restore() { this.minimized = false; },
    minimize() { this.minimized = true; this.emit('minimize'); },
    isMinimized() { return this.minimized; },
    setAlwaysOnTop(value) { this.top = value; },
    getNormalBounds: () => bounds, setBounds(value) { this.bounds = value; }
  });
}
function prevented(emitter, event) {
  let cancel = false;
  emitter.emit(event, { preventDefault() { cancel = true; } });
  return cancel;
}

try {
  const actions = [];
  const win = windowStub();
  const controller = create(win, { action: (...args) => actions.push(args) }, electron);
  const prefs = { closeToTray: true, minimizeToTray: true, startMinimized: true, alwaysOnTop: true,
    rememberBounds: true, hotkeysEnabled: true, hotkeys: { hide: 'Ctrl+F13', mute: 'F14', pause: 'F15', profile1: 'F24' } };
  controller.apply(prefs);
  controller.update({ obs: { streaming: true }, active: 'A', profiles: ['A', 'B'] });
  win.webContents.emit('did-finish-load');
  assert(!win.visible && win.top);
  assert.match(tray.tip, /OBS/);
  tray.emit('click');
  assert(win.visible);
  assert(prevented(win, 'close') && !win.visible);
  tray.emit('click');
  win.minimize();
  assert(!win.visible);
  assert.deepEqual(controller.snapshot().failed.sort(), ['mute', 'pause']);
  assert.deepEqual(controller.snapshot().registered.sort(), ['hide', 'profile1']);
  controller.recording(true);
  assert.equal(keys.size, 0);
  controller.recording(false);
  keys.get('Ctrl+F13')();
  keys.get('F24')();
  assert.deepEqual(actions, [['hide'], ['profile', 'A']]);
  assert(prevented(app, 'before-quit'));
  controller.apply({ rememberBounds: true });
  assert(!keys.size && !win.top);
  assert(prevented(win, 'close'));
  controller.update({ youtube: 'reconnecting' });
  assert(prevented(win, 'close'));
  confirm = 1;
  assert(!prevented(app, 'before-quit'));
  assert(!prevented(win, 'close'));
  controller.close();
  assert(!tray && !app.listenerCount('before-quit'));
  const next = windowStub();
  const fallback = create(next, {}, { ...electron, Tray: class { constructor() { throw Error(); } } });
  fallback.apply(prefs);
  next.webContents.emit('did-finish-load');
  assert.deepEqual(next.bounds, bounds);
  assert(next.visible && next.minimized);
  assert(!prevented(next, 'close'));
  fallback.close();
  console.log('[PASS] Tray, live exit, shortcuts, window restore and tray failure');

  const env = { XDG_CONFIG_HOME: folder, APPIMAGE: '/path with spaces/test%file.AppImage' };
  configureLogin(app, true, 'linux', env);
  const file = path.join(folder, 'autostart', 'ky-poni.desktop');
  assert.match(fs.readFileSync(file, 'utf8'), /Exec="\/path with spaces\/test%%file.AppImage"/);
  configureLogin(app, false, 'linux', env);
  assert(!fs.existsSync(file));
  let login;
  app.setLoginItemSettings = value => { login = value; };
  configureLogin(app, true, 'win32', { PORTABLE_EXECUTABLE_FILE: 'D:\\KY Poni.exe' });
  assert.equal(login.path, 'D:\\KY Poni.exe');
  assert(login.openAtLogin);
  console.log('[PASS] Login uses persistent portable paths');
} finally {
  fs.rmSync(folder, { recursive: true, force: true });
}

// Exercise the actual main process with a Wayland probe and either port owner.
async function boot(ownsServer) {
  const windows = [];
  let createWindow, attached = 0, scheduled = 0;
  const app = Object.assign(new EventEmitter(), {
    requestSingleInstanceLock: () => true,
    whenReady: () => ({ then(fn) { createWindow = fn; } }),
    getVersion: () => '1.9.0'
  });
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {} });
      windows.push(this);
    }
    async loadURL(url) { this.url = url; }
    destroy() { this.emit('closed'); }
  }
  const server = Object.assign(new EventEmitter(), { listen(port, host, cb) { cb(); return this; } });
  const modules = {
    electron: { app, BrowserWindow }, path,
    './server': { PORT: 19840, server, scheduleAutoConnect() { scheduled++; } },
    './wayland': { prepareWayland: () => async makeWindow => { await makeWindow().loadURL('about:blank'); return false; } },
    './integration': { attach(win) { assert.equal(win.url, 'about:blank'); attached++; return { waitForStream: () => true }; } },
    http: { get(url, options, cb) {
      const req = new EventEmitter();
      if (ownsServer) queueMicrotask(() => req.emit('error'));
      else {
        const res = new EventEmitter();
        cb(res);
        res.emit('data', '{}');
        res.emit('end');
      }
      return req;
    } }
  };
  const proc = Object.assign(new EventEmitter(), { platform:'linux', argv: [], env: {} });
  vm.runInNewContext('(function(){' + main + '})()', {
    process: proc, require: key => modules[key], console, __dirname: path.resolve(__dirname, '../src')
  });
  await createWindow();
  const win = windows.at(-1);
  assert.equal(win.url, 'http://127.0.0.1:19840/');
  assert.equal(attached, Number(ownsServer));
  assert.equal(scheduled, 0);
  const prefs = win.options.webPreferences;
  assert.equal(!!prefs.preload, ownsServer, 'never preload the bridge for borrowed servers');
  assert(prefs.sandbox && prefs.contextIsolation && !prefs.nodeIntegration);
  for (const event of ['will-navigate', 'will-redirect']) {
    let blocked = false;
    win.webContents.emit(event, {url: 'https://example.org/', preventDefault() { blocked = true; }});
    assert(blocked);
  }
}
boot(true).then(() => boot(false)).then(() => console.log('[PASS] Wayland, port ownership and navigation guards'));
