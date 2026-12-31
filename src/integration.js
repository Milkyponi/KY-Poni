const path = require('node:path');
const { DesktopSettings, bindings } = require('./desktop_settings');
const { Automation } = require('./automation');

function attach(win, core, native, deps = require('electron')) {
  const {ipcMain,safeStorage} = deps;
  const {ObsClient, validateHost} = require('./obs');
  const {configManager,live,broadcast,changes,themeManager,youtubeIngest,PORT} = core;
  const store = new DesktopSettings(path.dirname(configManager.configPath), safeStorage, validateHost);
  const obs = deps.obs || new ObsClient({overlayUrl:'http://localhost:' + PORT + '/overlay'});
  const automation = new Automation(core,()=>store.value,notify,deps.delay);
  const wc = win.webContents;
  const origin = 'http://127.0.0.1:' + PORT + '/';
  let closed = false, locked = false, recording = false, desktop;
  let profiles, active, missingThemes;
  function refreshProfiles() {
    const config = configManager.getConfig(true);
    active = config.profiles.active;
    profiles = config.profiles.items.map(item=>item.name);
    const themes = new Set(config.profiles.items.map(p=>p.look.theme));
    const missing = new Set([...themes].filter(id=>!themeManager.getThemePath(id)));
    missingThemes = config.profiles.items.filter(p=>missing.has(p.look.theme)).map(p=>p.name);
  }
  function state() {
    return {
      settings:store.value, sourceName:store.name, hasPassword:!!store.secret, secure:store.secure(),
      obs:obs.snapshot(), youtube:youtubeIngest.status, desktop:desktop.snapshot(),
      active, profiles, missingThemes, locked, suspended:automation.suspended, history:automation.history,
      hidden:live.hidden, paused:live.paused, muted:live.muted
    };
  }
  function send(channel,payload) {
    if (!closed && !wc.isDestroyed() && wc.mainFrame?.url === origin) wc.send(channel,payload);
  }
  function notify() {
    if (!desktop || closed) return;
    const current = state();
    desktop.update(current);
    send('ky:state',current);
  }
  function update(type) {
    if (type === 'CONFIG_UPDATED') refreshProfiles();
    notify();
  }
  function profile(name) { send('ky:profile',name); }
  function action(name,profileName) {
    if (closed || recording) return;
    if (name === 'studio') return desktop.toggleStudio();
    if (name === 'profile') {
      if (!locked) return automation.activate(profileName,'Pintasan atau tray');
      return;
    }
    const key = {hide:'hidden',pause:'paused',mute:'muted'}[name];
    if (name === 'clear') broadcast({type:'OVERLAY_CLEAR'});
    else if (key) live[key] = !live[key];
    else return;
    broadcast({type:'LIVE_STATE',data:live.snapshot()});
  }
  function onObs(status) {
    automation.update(status);
    notify();
  }
  function onExit() { automation.exit(); }
  function resumeKeys() {
    if (recording && !closed) desktop.recording(false);
    recording = false;
  }
  async function command(event,op,data = {}) {
    if (closed || event.sender !== wc || event.senderFrame !== wc.mainFrame || event.senderFrame?.url !== origin) {
      throw new Error('Hanya Studio lokal dapat mengatur integrasi.');
    }
    if (locked && !['get','lock','shortcut','recording','editing'].includes(op)) throw new Error('Buka kunci Studio dahulu.');
    switch (op) {
      case 'editing': automation.editing = data.pending === true; return;
      case 'get': return state();
      case 'lock': locked = !locked; break;
      case 'recording':
        recording = !!data.enabled;
        desktop.recording(recording);
        break;
      case 'shortcut':
        if (!bindings.includes(data.name) || !desktop.snapshot().failed.includes(data.name)) break;
        if (/^profile/.test(data.name)) await action('profile',profiles[Number(data.name.slice(-1))-1]);
        else await action(data.name);
        break;
      case 'save': {
        const prev = store.value;
        store.save(data);
        const s = store.value;
        if (prev.host !== s.host || prev.port !== s.port) obs.disconnect();
        if (prev.reconnect !== s.reconnect) obs.setReconnect(s.reconnect);
        desktop.apply(s);
        if (prev.sceneSync !== s.sceneSync || prev.fallback !== s.fallback ||
            JSON.stringify(prev.mappings) !== JSON.stringify(s.mappings)) {
          automation.sceneChange(obs.snapshot().scene,true);
        }
        break;
      }
      case 'test': await obs.test(store.credentials(data)); break;
      case 'connect': {
        const options = store.credentials(data);
        if (data.remember && data.password) {
          await obs.test(options);
          if (closed || locked) throw new Error('Studio ditutup atau dikunci.');
        }
        store.save({host:options.host,port:options.port,reconnect:options.reconnect},
          {password:options.password,remember:data.remember === true});
        await obs.connect(options);
        break;
      }
      case 'disconnect': obs.disconnect(); break;
      case 'forget':
        store.save({}, {remember:false});
        obs.disconnect();
        break;
      case 'setup': {
        if (!/^(localhost|127\.0\.0\.1|::1)$/.test(store.value.host)) {
          throw new Error('Tambahkan Browser Source dari PC yang menjalankan KY-Poni.');
        }
        await obs.setup(data);
        store.save({}, {name:obs.name});
        automation.note('Sumber OBS siap.');
        break;
      }
      case 'suspend':
        automation.suspended = !automation.suspended;
        automation.sceneChange(obs.snapshot().scene,true);
        automation.note(automation.suspended ? 'Otomatisasi dijeda.' : 'Otomatisasi dilanjutkan.');
        break;
      default: throw new Error('Perintah Studio tidak dikenal.');
    }
    notify();
    return state();
  }

  refreshProfiles();
  desktop = native.create(win,{action,changed:notify});
  desktop.apply(store.value);
  desktop.update(state());
  ipcMain.handle('ky:command',command);
  obs.on('change',onObs);
  obs.on('exit',onExit);
  changes.on('update',update);
  changes.on('profile',profile);
  wc.on('did-navigate', () => { automation.editing = false; resumeKeys(); });
  wc.on('did-finish-load', () => send('ky:visibility',win.isVisible() && !win.isMinimized()));
  for (const event of ['hide','minimize','restore','show']) {
    win.on?.(event, () => send('ky:visibility',event === 'restore' || event === 'show'));
  }
  if (store.readError) automation.note('Pengaturan desktop gagal dibaca. Periksa pengaturan.');
  if (store.value.autoConnect) {
    Promise.resolve().then(()=>obs.connect(store.credentials({}))).catch(()=>automation.note('Periksa koneksi dan kata sandi OBS.'));
  }
  return {
    waitForStream:()=>store.value.startChat,
    close() {
      closed = true;
      clearTimeout(automation.timer);
      ipcMain.removeHandler('ky:command');
      changes.off('update',update);
      changes.off('profile',profile);
      obs.off('change',onObs);
      obs.off('exit',onExit);
      obs.disconnect();
      desktop.close();
    }
  };
}
module.exports = {attach};
