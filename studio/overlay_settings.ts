/**
 * KY-Poni - Overlay Settings Resolver
 *
 * Satu-satunya tempat yang memutuskan "bagaimana overlay harus terlihat".
 *
 * Sebelum v1.2.0, tampilan overlay sepenuhnya ditentukan oleh query string pada URL OBS.
 * Konsekuensinya streamer harus memperbarui URL di OBS setiap kali mengubah preferensi.
 * Sekarang preferensi tinggal di config.json (server lokal), dan modul ini yang
 * menggabungkan tiga sumber menjadi satu objek setelan yang sudah divalidasi:
 *
 *   1. config server (atau cache lokal saat server belum siap)
 *   2. parameter URL  - hanya menang di mode preview (iframe dashboard)
 *   3. default bawaan
 *
 * Aturan prioritas (disengaja, lihat catatan di resolveSettings):
 *   - preview=1  -> parameter URL menang  (slider dashboard harus terasa instan)
 *   - normal     -> config menang         (streamer ganti tema dari aplikasi, bukan dari OBS)
 *
 */

(function () {
  'use strict';

  /**
   * Nilai bawaan. WAJIB sinkron dengan DEFAULT_CONFIG di src/config_manager.js.
   * fontFamily = 'OptimaNova' karena tema default aplikasi adalah Persona 5, dan
   * Optima Nova adalah font resmi tema tersebut. Sebelumnya nilai ini berbeda antara
   * config manager dan dashboard, yang tidak pernah terlihat selama tampilan selalu
   * datang dari URL.
   */
  const DEFAULTS = {
    theme: 'persona5',
    layout: 'vertical',
    pos: 'bottom-left',
    scale: 100,
    fontSize: 16,
    fontFamily: 'OptimaNova',
    textColor: '#FFFFFF',
    fade: 8,
    keep: 1,
    // v1.3.0 - animasi MASUK chat. 'pop' dipilih karena meniru gerak balon tema
    // bawaan (Persona 5), sehingga instalasi lama tidak terasa berubah saat fitur ini
    // masuk. Harus sinkron dengan DEFAULT_ID di overlay_transitions.js.
    transition: 'pop',
    // v1.5.0 - preset warna nama khusus Persona 3 Reload ('cyan' | 'white').
    nameVariant: 'cyan',
  };

  /** `max` tidak pernah menjadi bagian dari config pengguna; ia tetap parameter URL. */
  const DEFAULT_MAX = 8;

  const POS_VALUES = ['top-left', 'top-right', 'bottom-left', 'bottom-right', 'center'];

  /**
   * Daftar tertutup transisi masuk. HARUS sinkron dengan IDS di overlay_transitions.js
   * dan dengan opsi <select id="select-transition"> di dashboard.
   */
  const TRANSITION_IDS = ['pop', 'slide-x', 'slide-y', 'zoom', 'fade'];

  /** Daftar tertutup preset warna nama (khusus Persona 3 Reload). */
  const NAME_VARIANT_IDS = ['cyan', 'white'];

  /** Parameter URL -> key config kanonik. Nama berbeda karena URL lebih ringkas. */
  type Config = typeof DEFAULTS;
  type Settings = Config & { max: number };
  type Snapshot = Partial<Settings> | null | undefined;
  const URL_TO_CONFIG: Record<string, keyof Config> = {
    theme: 'theme',
    layout: 'layout',
    pos: 'pos',
    scale: 'scale',
    fsize: 'fontSize',
    font: 'fontFamily',
    color: 'textColor',
    fade: 'fade',
    keep: 'keep',
    trans: 'transition',
    nvar: 'nameVariant',
  };

  /** Perubahan pada key ini tidak bisa diterapkan tanpa membangun ulang kanvas. */
  const STRUCTURAL_KEYS: (keyof Config)[] = ['theme', 'layout', 'pos'];

  function normLayout(value: unknown) {
    if (typeof value !== 'string') return undefined;
    return value.indexOf('horizontal') === 0 ? 'horizontal' : 'vertical';
  }

  function normPos(value: unknown) {
    return (typeof value === 'string' && POS_VALUES.indexOf(value) !== -1) ? value : undefined;
  }

  function normNum(value: unknown, min: number, max: number) {
    let n;
    if (typeof value === 'number') {
      n = value;
    } else if (typeof value === 'string' && value.trim() !== '') {
      n = Number(value);
    } else {
      return undefined;
    }
    if (!isFinite(n)) return undefined;
    if (n < min || n > max) return undefined;
    return n;
  }

  /**
   * Warna dinormalkan ke '#RRGGBB' (atau '#RRGGBBAA') huruf besar.
   * Dashboard mengirim `FFFFFF` tanpa '#', URL lama juga, sedangkan config menyimpan
   * '#FFFFFF'. Tanpa normalisasi, ketiganya menghasilkan string berbeda untuk warna
   * yang sama dan perbandingan "apakah berubah?" jadi salah.
   */
  function normHex(value: unknown) {
    if (typeof value !== 'string') return undefined;
    let s = value.trim();
    if (!s) return undefined;
    if (s.charAt(0) === '#') s = s.slice(1);
    if (!/^[0-9a-fA-F]{3,8}$/.test(s)) return undefined;
    if (s.length === 3 || s.length === 4) {
      let expanded = '';
      for (let i = 0; i < s.length; i++) expanded += s.charAt(i) + s.charAt(i);
      s = expanded;
    }
    if (s.length !== 6 && s.length !== 8) return undefined;
    return '#' + s.toUpperCase();
  }

  function normTheme(value: unknown) {
    if (typeof value !== 'string') return undefined;
    const s = value.trim();
    return /^[A-Za-z0-9_-]{1,64}$/.test(s) ? s : undefined;
  }

  /**
   * Transisi masuk divalidasi terhadap daftar tertutup, BUKAN diteruskan apa adanya.
   * Nilai ini berakhir sebagai atribut `data-transition` pada elemen kanvas, sehingga
   * string sembarang dari config/URL tidak boleh ikut masuk ke DOM.
   *
   * Daftar harus sinkron dengan IDS di overlay_transitions.js.
   */
  function normTransition(value: unknown) {
    if (typeof value !== 'string') return undefined;
    const s = value.trim().toLowerCase();
    return TRANSITION_IDS.indexOf(s) !== -1 ? s : undefined;
  }

  function normNameVariant(value: unknown) {
    if (typeof value !== 'string') return undefined;
    const s = value.trim().toLowerCase();
    return NAME_VARIANT_IDS.indexOf(s) !== -1 ? s : undefined;
  }

  function normFont(value: unknown) {
    if (typeof value !== 'string') return undefined;
    const s = value.trim().replace(/^['"]+|['"]+$/g, '');
    return (s.length > 0 && s.length <= 64) ? s : undefined;
  }

  const NORMALIZERS: {
    [K in keyof Config]: (input: unknown) => Config[K] | undefined;
  } = {
    theme: normTheme,
    layout: normLayout,
    pos: normPos,
    scale: function (v) { return normNum(v, 10, 400); },
    fontSize: function (v) { return normNum(v, 6, 96); },
    fontFamily: normFont,
    textColor: normHex,
    fade: function (v) { return normNum(v, 0, 600); },
    keep: function (v) { return normNum(v, 0, 200); },
    transition: normTransition,
    nameVariant: normNameVariant,
  };

  const CONFIG_KEYS = Object.keys(DEFAULTS) as (keyof Config)[];

  function assignNormalized<K extends keyof Config>(out: Partial<Config>, key: K, raw: unknown) {
    const value = NORMALIZERS[key](raw);
    if (value !== undefined) out[key] = value;
  }

  /**
   * Saring objek config (dari server, cache, atau berkas) menjadi hanya key berskema
   * dengan nilai yang lolos validasi. Key tak dikenal dibuang, bukan diteruskan.
   */
  function normalizeConfig(config: unknown) {
    const out: Partial<Config> = {};
    if (!config || typeof config !== 'object') return out;
    for (let i = 0; i < CONFIG_KEYS.length; i++) {
      const key = CONFIG_KEYS[i];
      if (!Object.prototype.hasOwnProperty.call(config, key)) continue;
      assignNormalized(out, key, (config as Record<string, unknown>)[key]);
    }
    return out;
  }

  /** Baca query string menjadi key config kanonik, plus `max` yang hanya hidup di URL. */
  function normalizeUrlParams(search: unknown) {
    const out: Partial<Settings> = {};
    let params;
    try {
      params = new URLSearchParams(typeof search === 'string' ? search : '');
    } catch (e) {
      return out;
    }
    for (let urlKey in URL_TO_CONFIG) {
      if (!Object.prototype.hasOwnProperty.call(URL_TO_CONFIG, urlKey)) continue;
      if (!params.has(urlKey)) continue;
      const configKey = URL_TO_CONFIG[urlKey];
      assignNormalized(out, configKey, params.get(urlKey));
    }
    const max = normNum(params.get('max'), 1, 50);
    if (max !== undefined) out.max = max;
    return out;
  }

  /**
   * Gabungkan semua sumber menjadi setelan final.
   *
   * @param {object}  options
   * @param {string}  options.search  Query string mentah (window.location.search)
   * @param {object}  options.config  Config dari server / cache / null
   * @param {boolean} options.preview True bila dipanggil dari iframe dashboard (preview=1)
   * @returns {object} setelan tervalidasi: theme, layout, pos, scale, fontSize,
   *                   fontFamily, textColor, fade, keep, transition, max
   */
  function resolveSettings(options?: { search?: string; config?: unknown; preview?: boolean }): Settings {
    const opts = options || {};
    const fromUrl = normalizeUrlParams(opts.search || '');
    const fromConfig = normalizeConfig(opts.config);
    const preview = opts.preview === true;

    // PENTING - kenapa urutannya begini:
    //
    // Di OBS, URL adalah string mati. Kalau parameter URL SELALU menang, setiap pengguna
    // yang sudah menempel `?theme=persona5&layout=vertical` sejak v1.0 akan terkunci pada
    // tampilan itu selamanya — mereka tidak akan pernah merasakan fitur ini kecuali
    // menyunting URL manual, yaitu persis langkah manual yang ingin dihapus.
    //
    // Karena streamer mengganti tema/preferensi dari aplikasi (bukan dengan menyunting URL
    // OBS), config adalah sumber kebenaran yang sebenarnya.
    //
    //   mode normal  : default -> URL -> config   (config menang; streamer ganti dari aplikasi)
    //   mode preview : default -> config -> URL   (URL menang; slider dashboard harus instan)
    //
    // Parameter URL pada mode normal tetap berguna sebagai lapisan di bawah config,
    // sehingga URL lama yang menyebut sesuatu yang tidak ada di config tidak dibuang.
    const overrides = preview ? { ...fromConfig, ...fromUrl } : { ...fromUrl, ...fromConfig };
    return { ...DEFAULTS, ...overrides, max: fromUrl.max ?? DEFAULT_MAX };
  }

  /**
   * Apakah perbedaan dua setelan hanya menyangkut hal yang bisa diterapkan tanpa
   * membangun ulang kanvas (skala, ukuran font, jenis font, warna, fade, keep)?
   *
   * Dipakai sebagai guard anti reload-loop: overlay hanya reload bila benar-benar
   * ada perubahan struktural, jadi broadcast config yang nilainya sama tidak
   * memicu reload tanpa akhir.
   */
  function structuralChanged(current: Snapshot, next: Snapshot) {
    if (!current || !next) return true;
    for (let i = 0; i < STRUCTURAL_KEYS.length; i++) {
      const key = STRUCTURAL_KEYS[i];
      if (current[key] !== next[key]) return true;
    }
    return false;
  }

  /** Daftar key yang berubah antara dua setelan, untuk log dan pengujian. */
  function changedKeys(current: Snapshot, next: Snapshot) {
    const changed: (keyof Settings)[] = [];
    if (!current || !next) return changed;
    const all: (keyof Settings)[] = [...CONFIG_KEYS, 'max'];
    for (let i = 0; i < all.length; i++) {
      const key = all[i];
      if (current[key] !== next[key]) changed.push(key);
    }
    return changed;
  }

  const api = {
    DEFAULTS: DEFAULTS,
    DEFAULT_MAX: DEFAULT_MAX,
    STRUCTURAL_KEYS: STRUCTURAL_KEYS,
    TRANSITION_IDS: TRANSITION_IDS,
    NAME_VARIANT_IDS: NAME_VARIANT_IDS,
    URL_TO_CONFIG: URL_TO_CONFIG,
    normalizeConfig: normalizeConfig,
    normalizeUrlParams: normalizeUrlParams,
    normalizeColor: normHex,
    resolveSettings: resolveSettings,
    structuralChanged: structuralChanged,
    changedKeys: changedKeys,
  };
  (window as typeof window & { KYPoniSettings: typeof api }).KYPoniSettings = api;
})();
