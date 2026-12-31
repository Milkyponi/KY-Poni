const { isDeepStrictEqual } = require('node:util');
const { profileAction } = require('./profiles');
const { DEFAULT_CONFIG } = require('./config_manager');
const { broadcastConfigUpdate } = require('./routes/config');

class Automation {
  constructor(core, settings, notify, delay = 240) {
    this.core = core;
    this.settings = settings;
    this.notify = notify;
    this.delay = delay;
    this.history = [];
    this.restore = {};
    this.suspended = false;
    this.streaming = null;
    this.scene = null;
  }

  note(message) {
    this.history.unshift(new Date().toLocaleTimeString('id-ID') + ' · ' + message);
    this.history.length = Math.min(this.history.length, 30);
    this.notify();
  }

  // Only undo overrides introduced by this scene. A later manual choice wins.
  overrides(rule) {
    const { live, broadcast } = this.core;
    const before = [live.hidden, live.muted];
    for (const [field, option] of [['hidden','hide'], ['muted','mute']]) {
      if (rule?.[option]) {
        this.restore[field] ??= live[field];
        live[field] = true;
      } else if (Object.hasOwn(this.restore,field)) {
        if (live[field]) live[field] = this.restore[field];
        delete this.restore[field];
      }
    }
    if (before[0] !== live.hidden || before[1] !== live.muted) {
      broadcast({type:'LIVE_STATE', data:live.snapshot()});
      this.note('Overlay ' + (live.hidden ? 'tersembunyi' : 'ditampilkan') + (live.muted ? ', audio dibisukan' : ''));
    }
  }

  async activate(name, reason) {
    const {configManager,themeManager,broadcast,changes} = this.core;
    if (!name) return;
    try {
      const config = configManager.getConfig(true);
      const {items,active} = config.profiles;
      if (active === name) return;
      const next = items.find(p=>p.name===name);
      if (!next) return this.note('Profil tidak ditemukan. Periksa pemetaan.');
      if (!themeManager.getThemePath(next.look.theme)) return this.note('Tema profil belum terpasang.');
      const current = items.find(p=>p.name===active);
      if (this.editing || !current || Object.entries(current.look).some(([k,v])=>!isDeepStrictEqual(config[k],v))) {
        return this.note('Simpan perubahan profil sebelum beralih.');
      }
      const result = await profileAction(configManager, DEFAULT_CONFIG, {action:'activate',name,expectedActive:active});
      broadcastConfigUpdate(result.config,broadcast);
      changes.emit('profile',result.active);
      this.note(reason + ' → ' + result.active);
    } catch { this.note('Gagal mengaktifkan profil. Periksa penyimpanan lokal.'); }
  }

  sceneChange(scene, force = false) {
    if (!force && scene === this.scene) return;
    this.scene = scene;
    clearTimeout(this.timer);
    if (this.suspended) return;
    if (!this.settings().sceneSync) return this.overrides(null);
    if (!scene) return;
    this.timer = setTimeout(() => {
      const {mappings,fallback} = this.settings();
      const rule = mappings.find(m => m.scene === scene);
      this.overrides(rule);
      this.activate(rule ? rule.profile : fallback, 'Scene ' + scene);
    }, this.delay);
  }

  update(status) {
    if (!status.connected) {
      clearTimeout(this.timer);
      this.scene = null;
      this.streaming = null;
      return;
    }
    const prev = this.streaming;
    const { streaming,scene } = status;
    if (typeof streaming === 'boolean') this.streaming = streaming;
    const settings = this.settings();
    const { youtubeIngest: yt, configManager, broadcast } = this.core;
    if (!this.suspended && prev === false && streaming === true) {
      this.activate(settings.startProfile,'Siaran dimulai');
      if (settings.startChat && !['connected','connecting','reconnecting'].includes(yt.status)) {
        const {targetConfirmed,target} = configManager.getConfig();
        if (targetConfirmed && target && yt.parseTarget(target)) {
          this.note('Menghubungkan chat saat siaran dimulai.');
          yt.connect(target).catch(()=>this.note('Gagal menyambungkan chat.'));
        } else this.note('Konfirmasi kanal YouTube sebelum mengaktifkan chat.');
      }
    }
    if (!this.suspended && prev === true && streaming === false) {
      if (settings.stopChat) {
        yt.disconnect();
        this.note('Siaran selesai, chat diputus.');
      }
      if (settings.clearOnStop) {
        broadcast({type:'OVERLAY_CLEAR'});
        this.note('Siaran selesai, overlay dibersihkan.');
      }
    }
    this.sceneChange(scene);
  }

  exit() {
    this.update({connected:false});
    if (!this.suspended && this.settings().standbyOnClose) {
      this.core.youtubeIngest.disconnect();
      this.note('OBS ditutup. Chat masuk mode siaga.');
    }
  }
}
module.exports = {Automation};
