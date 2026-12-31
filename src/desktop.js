// Native Studio lifecycle. Never install this for a borrowed HTTP server.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

function execArgument(value) {
  if (/[\r\n]/.test(value)) throw Error('Invalid executable path');
  // Desktop Entry: escape the quoted Exec argument, then the string value.
  return '"' + value.replace(/["`$\\]/g, '\\$&').replace(/\\/g, '\\\\').replace(/%/g, '%%') + '"';
}

function configureLogin(app, enabled, platform = process.platform, env = process.env) {
  const args = app.isPackaged ? [] : [app.getAppPath()];
  if (platform === 'win32') {
    const settings = { path: env.PORTABLE_EXECUTABLE_FILE || process.execPath, args, name: 'KY-Poni' };
    app.setLoginItemSettings({ ...settings, openAtLogin: enabled });
    if (app.getLoginItemSettings && app.getLoginItemSettings(settings).openAtLogin !== enabled) {
      throw Error('Windows rejected startup setting');
    }
    return;
  }
  if (platform !== 'linux') throw Error('Unsupported platform');
  const dir = path.join(env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'autostart');
  const file = path.join(dir, 'ky-poni.desktop');
  if (!enabled) return fs.rmSync(file, { force: true });
  const exec = [env.APPIMAGE || process.execPath, ...args].map(execArgument).join(' ');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(file, '[Desktop Entry]\nType=Application\nName=KY-Poni\nExec=' + exec + '\nTerminal=false\n');
}

function restoreBounds(win, screen, file) {
  try {
    const { x, y, width, height } = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (![x, y, width, height].every(Number.isSafeInteger) || width < 1040 || height < 720) return;
    const display = screen.getAllDisplays().find(({ workArea: a }) =>
      y >= a.y && y + 40 <= a.y + a.height && x + width > a.x && x < a.x + a.width);
    if (!display) return;
    const a = display.workArea;
    const w = Math.min(width, a.width);
    const h = Math.min(height, a.height);
    win.setBounds({ width: w, height: h, x: Math.max(a.x, Math.min(x, a.x + a.width - w)),
      y: Math.min(y, a.y + a.height - h) });
  } catch { /* First start or invalid local geometry: keep Electron defaults. */ }
}

function create(win, { action, changed } = {}, electron = require('electron')) {
  const { app, Tray, Menu, globalShortcut, dialog, screen } = electron;
  const file = path.join(app.getPath('userData'), 'studio-bounds.json');
  const registered = new Map();
  let failed = [], keySignature, recording = false;
  let tray, state = {}, settings = {}, started = false, quitting = false, loginError = '';

  function show() {
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  function toggleStudio() {
    if (!win.isVisible() || win.isMinimized()) show();
    else if (tray) win.hide();
    else win.minimize();
  }

  function run(name) {
    if (recording) return;
    if (name === 'studio') return toggleStudio();
    if (name.startsWith('profile')) {
      const profile = state.profiles?.[Number(name.slice(7)) - 1];
      if (profile && !state.locked) action('profile', profile);
    } else action(name);
  }

  function unregister() {
    for (const key of registered.values()) globalShortcut.unregister(key);
    registered.clear();
    failed = [];
  }

  function bind() {
    const keys = settings.hotkeysEnabled && !recording ? settings.hotkeys || {} : {};
    const signature = JSON.stringify(keys);
    if (signature === keySignature) return;
    keySignature = signature;
    unregister();
    for (const name of ['hide', 'pause', 'mute', 'clear', 'studio', 'profile1', 'profile2', 'profile3']) {
      const key = keys[name];
      if (!key) continue;
      try {
        if (globalShortcut.register(key, () => run(name))) {
          registered.set(name, key);
          continue;
        }
      } catch { /* Invalid accelerator or unavailable backend. */ }
      failed.push(name);
    }
  }

  let menuKey;
  function update(next) {
    state = next;
    if (!tray) return;
    const { obs, youtube, active, profiles = [], hidden, paused, muted, locked } = state;
    const status = 'OBS ' + (obs?.streaming ? 'LIVE' : obs?.connected ? 'terhubung' : 'offline') +
      ' · YouTube ' + (youtube || 'idle');
    const key = JSON.stringify([status,active,profiles,hidden,paused,muted,locked]);
    if (menuKey === key) return;
    menuKey = key;
    tray.setToolTip('KY-Poni · ' + (active || 'Studio') + ' · ' + status);
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: 'Buka Studio', click: show },
      { label: status, enabled: false },
      { label: 'Profil · ' + (active || '—'), enabled: !locked && profiles.length > 0,
        submenu: profiles.map(profile => ({
          type: 'radio', label: profile.replace(/&/g, '&&'), checked: profile === active,
          click: () => { if (!state.locked) action('profile', profile); }
        })) },
      { type: 'separator' },
      { label: hidden ? 'Tampilkan overlay' : 'Sembunyikan overlay', click: () => action('hide') },
      { label: paused ? 'Lanjutkan chat' : 'Jeda chat', click: () => action('pause') },
      { label: muted ? 'Aktifkan suara' : 'Bisukan suara', click: () => action('mute') },
      { label: 'Bersihkan chat', click: () => action('clear') },
      { type: 'separator' },
      { label: 'Keluar dari KY-Poni', click: () => app.quit() }
    ]));
  }

  function allowExit() {
    if (settings.confirmExit === false || (!state.obs?.streaming &&
        !['connected', 'reconnecting'].includes(state.youtube))) return true;
    show();
    return dialog.showMessageBoxSync(win, {
      type: 'warning', title: 'KY-Poni', message: 'Siaran aktif. Keluar dari KY-Poni?',
      detail: 'Overlay dan koneksi chat akan berhenti. Siaran OBS tetap berjalan.',
      buttons: ['Batal', 'Keluar'], defaultId: 0, cancelId: 0, noLink: true
    }) === 1;
  }

  function beforeQuit(event) {
    if (!quitting && !allowExit()) return event.preventDefault();
    quitting = true;
  }

  function onClose(event) {
    if (!quitting && tray && settings.closeToTray) {
      event.preventDefault();
      win.hide();
      return;
    }
    if (!quitting && !allowExit()) return event.preventDefault();
    if (settings.rememberBounds) {
      try { fs.writeFileSync(file, JSON.stringify(win.getNormalBounds())); }
      catch (err) { console.warn('[Desktop] Window bounds:', err.message); }
    }
  }

  function apply(next) {
    if (!started && next.rememberBounds) restoreBounds(win, screen, file);
    if (!!settings.alwaysOnTop !== !!next.alwaysOnTop) win.setAlwaysOnTop(!!next.alwaysOnTop);
    if (!!settings.login !== !!next.login || loginError) {
      try {
        configureLogin(app, !!next.login);
        loginError = '';
      } catch { loginError = 'Gagal mengubah pengaturan buka saat login.'; }
    }
    settings = next;
    started = true;
    bind();
  }

  try {
    tray = new Tray(path.join(__dirname, 'public', 'assets', 'icon.png'));
    tray.on('click', show);
    update(state);
  } catch (err) {
    tray?.destroy();
    tray = null;
    console.warn('[Desktop] Tray unavailable:', err.message);
  }
  win.webContents.once('did-finish-load', () => {
    if (settings.startMinimized && settings.minimizeToTray && tray) return;
    win.show();
    if (settings.startMinimized) win.minimize();
  });
  win.on('minimize', () => { if (tray && settings.minimizeToTray) win.hide(); });
  win.on('close', onClose);
  app.on('before-quit', beforeQuit);

  return {
    apply, update, toggleStudio,
    recording(active) {
      recording = !!active;
      bind();
      changed?.();
    },
    snapshot: () => ({ tray: !!tray, registered: [...registered.keys()], failed: [...failed], loginError }),
    close() {
      app.off('before-quit', beforeQuit);
      unregister();
      tray?.destroy();
      tray = null;
    }
  };
}

module.exports = { create, configureLogin };
