/**
 * KY-Poni - Persistent User Configuration Manager
 * Handles reading and writing persistent configuration to OS user data paths:
 * - Linux: ~/.config/ky-poni/config.json ($XDG_CONFIG_HOME/ky-poni/config.json)
 * - Windows: %APPDATA%/KY-Poni/config.json
 * - macOS: ~/Library/Application Support/KY-Poni/config.json
 *
 * Ensures streamer preferences survive across app updates, AppImage mounts, and exe replacements.
 *
 * Cross-platform note: the Windows folder name is `KY-Poni` (capitalised) and the Linux one is
 * `ky-poni` (lowercase) on purpose — they match Electron's own userData folder on each OS so a
 * single directory holds both the app profile and the user's saved preferences.
 */

const fs = require('fs');
const path = require('path');
const os = require('os');
const { legacyIdToCanonical, isLegacyThemeId } = require('./theme_ids');

const { sanitizeFilters } = require('./chat_filter');
const { defaultProfiles } = require('./profiles');

const { audio, appearance } = require('./public/personalization');

// Expanded audio and appearance settings are now stored per profile.
const MAX_CONFIG_BYTES = 2 * 1024 * 1024;
const DEFAULT_CONFIG = {
  audio: audio(),
  appearance: appearance(),
  filters: sanitizeFilters({}),
  target: '',
  targetConfirmed: false,
  channelProfile: null,
  theme: 'persona5',
  rememberThemePreferences: true,
  themePreferences: Object.freeze({}),
  layout: 'vertical',
  pos: 'bottom-left',
  scale: 100,
  fontSize: 16,
  fontFamily: 'OptimaNova',
  textColor: '#FFFFFF',
  fade: 8,
  keep: 1,
  // v1.3.0 - animasi MASUK chat. Wajib sinkron dengan DEFAULTS.transition di
  // src/public/overlay_settings.js dan overlay_transitions.js DEFAULT_ID.
  transition: 'pop',
  // v1.5.0 - preset warna nama khusus Persona 3 Reload ('cyan' default | 'white').
  // Wajib sinkron dengan DEFAULTS.nameVariant di src/public/overlay_settings.js.
  nameVariant: 'cyan',
};

/**
 * Daftar tertutup transisi masuk yang dikenali aplikasi.
 * Dipakai sanitizer di bawah; HARUS sama dengan TRANSITION_IDS di overlay_settings.js.
 */
const TRANSITION_IDS = ['pop', 'slide-x', 'slide-y', 'zoom', 'fade'];

/**
 * Daftar tertutup varian warna nama (khusus Persona 3 Reload).
 * HARUS sama dengan NAME_VARIANT_IDS di overlay_settings.js.
 */
const NAME_VARIANT_IDS = ['cyan', 'white'];

function sanitizeThemeLook(value) {
  const look = {};
  if (!value || typeof value !== 'object') return look;
  const { fontFamily, fontSize, textColor, nameVariant } = value;
  if (typeof fontFamily === 'string' && fontFamily.length <= 64) look.fontFamily = fontFamily;
  if (Number.isFinite(fontSize) && fontSize >= 6 && fontSize <= 96) look.fontSize = fontSize;
  if (typeof textColor === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(textColor)) look.textColor = textColor;
  const variant = typeof nameVariant === 'string' && nameVariant.trim().toLowerCase();
  if (NAME_VARIANT_IDS.includes(variant)) look.nameVariant = variant;
  return look;
}

function sanitizeThemePreferences(value) {
  const result = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
  for (const [id, entry] of Object.entries(value)) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id) || Object.hasOwn(Object.prototype, id)) continue;
    const look = sanitizeThemeLook(entry);
    if (Object.keys(look).length) result[legacyIdToCanonical(id)] = look;
  }
  return result;
}

/**
 * Resolves the per-platform configuration directory.
 * Exported so ThemeManager and the cross-platform tests share exactly one implementation.
 *
 * @param {object} [options]
 * @param {string} [options.platform] Override process.platform (tests / cross-platform audit)
 * @param {object} [options.env]      Override process.env
 * @param {string} [options.homeDir]  Override os.homedir()
 * @returns {string} absolute config directory
 */
function resolveConfigDir(options = {}) {
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const homeDir = options.homeDir || os.homedir();

  // Explicit override. The automated test suite sets this so a test run can never
  // read or write the real streamer profile (it used to clobber a live config.json).
  if (env.KY_PONI_CONFIG_HOME) {
    return env.KY_PONI_CONFIG_HOME;
  }

  if (platform === 'win32') {
    const appData = env.APPDATA || path.join(homeDir, 'AppData', 'Roaming');
    return path.join(appData, 'KY-Poni');
  }
  if (platform === 'darwin') {
    return path.join(homeDir, 'Library', 'Application Support', 'KY-Poni');
  }
  const configHome = env.XDG_CONFIG_HOME || path.join(homeDir, '.config');
  return path.join(configHome, 'ky-poni');
}

class ConfigManager {
  constructor(legacyConfigDir = null, options = {}) {
    this.legacyConfigDir = legacyConfigDir || path.join(__dirname);
    this.platform = options.platform || process.platform;
    this.env = options.env || process.env;
    this.homeDir = options.homeDir || os.homedir();
    this.configPath = this.resolveConfigPath();
    this.migrateLegacyIfNeeded();
  }

  resolveConfigPath() {
    const configDir = resolveConfigDir({
      platform: this.platform,
      env: this.env,
      homeDir: this.homeDir,
    });

    try {
      if (!fs.existsSync(configDir)) {
        fs.mkdirSync(configDir, { recursive: true });
      }
    } catch (e) {
      console.warn('[KY-Poni ConfigManager] Failed to create config directory:', e.message);
    }

    return path.join(configDir, 'config.json');
  }

  /**
   * Copies a pre-0.5 config.json that lived next to the source tree into the OS user dir.
   * Runs only when the destination does not exist yet, so it can never clobber live prefs.
   *
   * Deliberately skipped when running from a packaged archive: inside app.asar the legacy
   * path resolves to the developer's own leftover profile, so a fresh install would silently
   * inherit the developer's scale/font/theme instead of starting from DEFAULT_CONFIG.
   */
  migrateLegacyIfNeeded() {
    const legacyPath = path.join(this.legacyConfigDir, 'config.json');
    if (legacyPath.includes('.asar')) return;
    if (!fs.existsSync(this.configPath) && fs.existsSync(legacyPath)) {
      try {
        fs.copyFileSync(legacyPath, this.configPath);
        console.log(`[KY-Poni ConfigManager] Migrated legacy local config to: ${this.configPath}`);
      } catch (e) {
        console.warn('[KY-Poni ConfigManager] Legacy migration failed:', e.message);
      }
    }
  }

  getConfig(includeProfiles = false) {
    const defaults = () => {
      const config = { ...DEFAULT_CONFIG, audio: audio(), appearance: appearance(), filters: sanitizeFilters({}) };
      if (includeProfiles) config.profiles = defaultProfiles(config);
      return config;
    };
    try {
      if (fs.existsSync(this.configPath)) {
        // Tolak berkas yang jelas rusak/terlalu besar (mis. tersisa payload uji)
        // alih-alih memuatnya dan menyebarkan isinya ke seluruh aplikasi.
        const stat = fs.statSync(this.configPath);
        if (stat.size > MAX_CONFIG_BYTES) {
          console.warn(`[KY-Poni ConfigManager] config.json terlalu besar (${stat.size} byte), memakai default.`);
          return defaults();
        }

        const raw = fs.readFileSync(this.configPath, 'utf-8');
        const parsed = JSON.parse(raw);

        // Hanya key berskema yang diteruskan. Berkas lama yang sempat menyimpan
        // key sampah tidak akan mengontaminasi state aplikasi.
        const clean = {};
        for (const key of Object.keys(DEFAULT_CONFIG)) {
          if (parsed[key] !== undefined) clean[key] = parsed[key];
        }

        clean.target = typeof clean.target === 'string' ? clean.target.trim() : '';
        // Versi lama ikut menyimpan contoh saat pengguna hanya mengubah tampilan.
        // Pertahankan kanal lama, kecuali contoh tanpa profil yang cocok.
        if (clean.targetConfirmed === undefined) {
          clean.targetConfirmed = clean.target !== '@MilkyPoni' ||
            String(clean.channelProfile?.handle || '').toLowerCase() === '@milkyponi';
        }
        clean.targetConfirmed = !!clean.target && clean.targetConfirmed === true;
        if (clean.layout) {
          clean.layout = clean.layout.startsWith('horizontal') ? 'horizontal' : 'vertical';
        }
        // Normalize legacy theme ids so callers (and the dashboard select) never see
        // an orphaned identifier that fails to match the catalog list.
        if (clean.theme && isLegacyThemeId(clean.theme)) {
          clean.theme = legacyIdToCanonical(clean.theme);
        }
        const config = { ...DEFAULT_CONFIG, ...clean };
        config.filters = sanitizeFilters(clean.filters);
        config.audio = audio(clean.audio);
        config.appearance = appearance(clean.appearance);
        if (includeProfiles) {
          config.profiles = parsed.profiles ?? defaultProfiles(config);
          // Local v1.7 profiles predate the two per-profile settings groups.
          if (Array.isArray(config.profiles.items)) {
            for (const item of config.profiles.items) {
              if (!item?.look || typeof item.look !== 'object') continue;
              item.look.audio = audio(item.look.audio);
              item.look.appearance = appearance(item.look.appearance);
            }
          }
        }
        config.rememberThemePreferences = clean.rememberThemePreferences !== false;
        // v1.5.2 hanya punya tampilan aktif. Migrasi di memori sampai simpan berikutnya.
        config.themePreferences = sanitizeThemePreferences(clean.themePreferences ?? { [config.theme]: config });
        return config;
      }
    } catch (e) {
      console.warn('[KY-Poni ConfigManager] Error reading config file, using default:', e.message);
    }
    return defaults();
  }

  /**
   * Merge-write the config. Never mutates the caller's object.
   * Uses temp file + rename so a crash mid-write cannot leave a truncated
   * (unparseable) config.json behind on either POSIX or Windows.
   *
   * Hanya key yang ada di dalam skema yang disimpan. Sebelumnya key arbitrer
   * dari body HTTP ikut masuk apa adanya — payload 20 MB berisi satu field
   * bernama `x` berhasil tersimpan dan membuat config.json membengkak 20 MB
   * (terjadi sungguhan saat uji batas body). Nilai juga dipangkas sesuai tipe.
   */
  updateConfig(updates) {
    const current = this.getConfig(true);
    const sanitized = this.sanitizeUpdates(updates, current);
    const updated = { ...current, ...sanitized };
    // A Studio only owns the themes it edited. Null resets one theme.
    if (sanitized.themePreferences || updates?.clearThemePreferences === true) {
      updated.themePreferences = {
        ...(updates.clearThemePreferences === true ? {} : current.themePreferences),
        ...sanitized.themePreferences,
      };
      for (const [id, look] of Object.entries(updates.themePreferences || {})) {
        if (look === null) delete updated.themePreferences[id];
      }
    }
    if (!updated.target) updated.targetConfirmed = false;
    try {
      this.writeAtomic(updated);
      delete updated.profiles;
      return updated;
    } catch (e) {
      throw new Error(`Gagal menyimpan konfigurasi: ${e.message}`);
    }
  }

  /**
   * Saring input dari klien: hanya key yang dikenal, dengan tipe & panjang wajar.
   * Key tak dikenal DIBUANG (bukan dikembalikan sebagai error) supaya klien lama
   * yang mengirim field tambahan tidak tiba-tiba gagal menyimpan preferensi.
   */
  sanitizeUpdates(updates, current = {}) {
    if (!updates || typeof updates !== 'object') return {};
    const out = sanitizeThemeLook(updates);
    if ('audio' in updates) out.audio = audio(updates.audio, current.audio);
    if ('appearance' in updates) out.appearance = appearance(updates.appearance, current.appearance);
    if ('filters' in updates) out.filters = sanitizeFilters(updates.filters);
    if (typeof updates.rememberThemePreferences === 'boolean') {
      out.rememberThemePreferences = updates.rememberThemePreferences;
    }
    if (updates.themePreferences && typeof updates.themePreferences === 'object' && !Array.isArray(updates.themePreferences)) {
      out.themePreferences = sanitizeThemePreferences(updates.themePreferences);
    }

    const str = (v, max) => (typeof v === 'string' && v.length <= max ? v : undefined);
    const num = (v, min, max) => (typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : undefined);
    const oneOf = (v, allowed) => (typeof v === 'string' && allowed.includes(v) ? v : undefined);

    // target: handle/live URL YouTube — dibatasi panjangnya, bukan kontrol karakter.
    if ('target' in updates) {
      const v = str(updates.target, 256);
      if (v !== undefined) out.target = v.replace(/[\x00-\x1f\x7f]/g, '').trim();
    }
    if (typeof updates.targetConfirmed === 'boolean') out.targetConfirmed = updates.targetConfirmed;
    if ('channelProfile' in updates) {
      const p = updates.channelProfile;
      if (p === null) {
        out.channelProfile = null;
      } else if (p && typeof p === 'object') {
        const title = str(p.title, 128);
        const avatar = str(p.avatar, 1024);
        const channelId = str(p.channelId, 64);
        const handle = str(p.handle, 128);
        out.channelProfile = {
          title: title !== undefined ? title.replace(/[\x00-\x1f\x7f]/g, '') : '',
          avatar: avatar && /^https?:\/\//i.test(avatar) ? avatar.replace(/[\x00-\x1f\x7f]/g, '') : '',
          channelId: channelId !== undefined ? channelId.replace(/[\x00-\x1f\x7f]/g, '') : '',
          handle: handle !== undefined ? handle.replace(/[\x00-\x1f\x7f]/g, '') : '',
          updatedAt: typeof p.updatedAt === 'number' && Number.isFinite(p.updatedAt) ? p.updatedAt : Date.now(),
        };
      }
    }
    if ('theme' in updates) {
      const v = str(updates.theme, 64);
      // Simpan dalam bentuk KANONIK, bukan bentuk legacy.
      //
      // Sebelumnya normalisasi hanya terjadi di jalur BACA (getConfig), sehingga
      // `cyberpunk-2077` tertulis apa adanya ke config.json dan baru dipetakan ketika
      // dibaca kembali. Akibatnya ada dua representasi untuk satu tema yang sama:
      // nilai di disk/payload tulis berbeda dari nilai yang dibaca/dibagikan. Sekarang
      // satu bentuk saja, jadi disk, GET, dan broadcast selalu sepakat.
      // Folder tema manual boleh memakai spasi. Tolak pemisah path dan traversal.
      if (v?.trim() && !/[\\/\x00-\x1f\x7f]/.test(v) && !v.includes('..') && !Object.hasOwn(Object.prototype, v)) {
        out.theme = legacyIdToCanonical(v);
      }
    }
    if ('layout' in updates) {
      if (typeof updates.layout === 'string') {
        out.layout = updates.layout.startsWith('horizontal') ? 'horizontal' : 'vertical';
      }
    }
    if ('pos' in updates) {
      const v = oneOf(updates.pos, ['top-left', 'top-right', 'bottom-left', 'bottom-right', 'center']);
      if (v !== undefined) out.pos = v;
    }
    if ('scale' in updates) {
      const v = num(updates.scale, 10, 400);
      if (v !== undefined) out.scale = v;
    }
    if ('fade' in updates) {
      const v = num(updates.fade, 0, 600);
      if (v !== undefined) out.fade = v;
    }
    if ('keep' in updates) {
      const v = num(updates.keep, 0, 200);
      if (v !== undefined) out.keep = v;
    }
    if ('transition' in updates) {
      // Daftar tertutup, bukan string bebas: nilai ini berakhir sebagai atribut
      // `data-transition` di halaman overlay.
      const v = typeof updates.transition === 'string'
        ? updates.transition.trim().toLowerCase()
        : undefined;
      if (v !== undefined && TRANSITION_IDS.includes(v)) out.transition = v;
    }

    return out;
  }

  resetConfig() {
    try {
      this.writeAtomic(DEFAULT_CONFIG);
      return this.getConfig();
    } catch (e) {
      throw new Error(`Gagal mereset konfigurasi: ${e.message}`);
    }
  }

  serializeConfig(payload) {
    const json = JSON.stringify(payload, null, 2);
    if (Buffer.byteLength(json) > MAX_CONFIG_BYTES) throw new Error('Ukuran konfigurasi melebihi 2 MB.');
    return json;
  }

  writeAtomic(payload, destination = this.configPath) {
    const dir = path.dirname(destination);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const tmpPath = `${destination}.tmp-${process.pid}-${Date.now()}`;
    const json = this.serializeConfig(payload);
    fs.writeFileSync(tmpPath, json, 'utf-8');
    try {
      fs.renameSync(tmpPath, destination);
    } catch (e) {
      // Windows can hold a transient lock (antivirus / Explorer preview) on the target.
      // Fall back to a direct overwrite before giving up entirely.
      try { fs.unlinkSync(tmpPath); } catch (cleanupErr) { /* ignore */ }
      fs.writeFileSync(destination, json, 'utf-8');
    }
  }
}

module.exports = { ConfigManager, DEFAULT_CONFIG, TRANSITION_IDS, NAME_VARIANT_IDS, resolveConfigDir };
