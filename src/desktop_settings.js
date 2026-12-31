const fs = require('node:fs');
const path = require('node:path');

const bindings = ['hide','pause','mute','clear','studio','profile1','profile2','profile3'];
const defaults = {
  host:'127.0.0.1', port:4455, autoConnect:false, reconnect:true, sceneSync:false,
  mappings:[], fallback:'', startChat:false, startProfile:'', stopChat:false,
  clearOnStop:false, standbyOnClose:false, minimizeToTray:false, closeToTray:false,
  startMinimized:false, login:false, rememberBounds:false, alwaysOnTop:false,
  confirmExit:true, hotkeysEnabled:false, hotkeys:Object.fromEntries(bindings.map(key=>[key,''])),
};

function text(value, max = 256) {
  if (typeof value !== 'string' || /[\x00-\x1f]/.test(value) || value.length > max) {
    throw new Error('Nilai pengaturan tidak valid.');
  }
  return value;
}

function normalize(base, patch, validateHost) {
  const out = {...base};
  for (const key of Object.keys(defaults)) {
    if (!Object.hasOwn(patch,key)) continue;
    const value = patch[key];
    if (typeof defaults[key] === 'boolean') out[key] = value === true;
    else if (key === 'port') {
      const port = Number(value);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Port OBS tidak valid.');
      out.port = port;
    } else if (key === 'host') {
      if (!validateHost(value)) throw new Error('Gunakan localhost atau alamat IP jaringan lokal.');
      out.host = value;
    } else if (key === 'hotkeys') {
      const seen = new Set();
      out.hotkeys = {...base.hotkeys};
      for (const name of bindings) {
        const combo = text(value[name] ?? out.hotkeys[name], 80).trim();
        if (combo && seen.has(combo.toLowerCase())) throw new Error('Kombinasi pintasan sudah dipakai.');
        seen.add(combo.toLowerCase());
        out.hotkeys[name] = combo;
      }
    } else if (key === 'mappings') {
      const scenes = new Set();
      if (!Array.isArray(value) || value.length > 500) throw new Error('Daftar scene tidak valid.');
      out.mappings = value.map(rule => {
        const scene = text(rule.scene);
        if (!scene || scenes.has(scene)) throw new Error('Pilih scene yang berbeda untuk tiap aturan.');
        scenes.add(scene);
        return {scene,profile:text(rule.profile || '',48),hide:rule.hide===true,mute:rule.mute===true};
      });
    } else out[key] = text(value,48);
  }
  return out;
}

// Machine-specific settings never enter the shared config, overlay API or backups.
class DesktopSettings {
  constructor(dir, safeStorage, validateHost) {
    this.file = path.join(dir,'desktop.json');
    this.vault = safeStorage;
    this.validateHost = validateHost;
    this.value = defaults;
    this.name = 'KY-Poni';
    this.secret = '';
    if (fs.existsSync(this.file)) {
      try {
        const saved = JSON.parse(fs.readFileSync(this.file,'utf8'));
        this.value = normalize(defaults,saved.settings,validateHost);
        this.name = text(saved.name || this.name);
        if (typeof saved.secret === 'string') this.secret = saved.secret;
      } catch { this.readError = true; }
    }
  }
  secure() {
    try {
      if (!this.vault.isEncryptionAvailable()) return false;
      return process.platform !== 'linux' ||
        ![undefined,'unknown','basic_text'].includes(this.vault.getSelectedStorageBackend?.());
    } catch { return false; }
  }
  sameEndpoint(value) {
    return this.value.host === value.host && this.value.port === value.port;
  }
  credentials(input) {
    const {host,port,reconnect} = normalize(this.value, input, this.validateHost);
    let password = text(input.password || '', 2048);
    if (!password && this.sameEndpoint({host,port}) && this.secret) {
      try {
        if (!this.secure()) throw new Error();
        password = this.vault.decryptString(Buffer.from(this.secret,'base64'));
      } catch { throw new Error('Kunci sistem tidak tersedia. Masukkan ulang kata sandi OBS.'); }
    }
    return {host,port,password,reconnect,name:this.sameEndpoint({host,port}) ? this.name : 'KY-Poni'};
  }
  save(patch, options = {}) {
    const settings = normalize(this.value,patch,this.validateHost);
    const name = options.name || (this.sameEndpoint(settings) ? this.name : 'KY-Poni');
    let secret = this.sameEndpoint(settings) ? this.secret : '';
    if (options.remember === false) secret = '';
    if (options.remember && options.password) {
      if (!this.secure()) throw new Error('Penyimpanan terenkripsi tidak tersedia. Hubungkan tanpa menyimpan kata sandi.');
      secret = this.vault.encryptString(options.password).toString('base64');
    }
    fs.mkdirSync(path.dirname(this.file),{recursive:true});
    const tmp = this.file + '.tmp-' + process.pid;
    try {
      fs.writeFileSync(tmp, JSON.stringify({settings,name,secret}),{mode:0o600});
      fs.renameSync(tmp,this.file);
    } finally { fs.rmSync(tmp,{force:true}); }
    this.value = settings;
    this.name = name;
    this.secret = secret;
  }
}
module.exports = { DesktopSettings, bindings };
