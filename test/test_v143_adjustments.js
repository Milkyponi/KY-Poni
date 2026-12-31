/**
 * KY-Poni - v1.4.3 Adjustments & Bugfix Verification Suite
 *
 * Menguji seluruh perbaikan dan perubahan perilaku v1.4.3 secara nyata:
 *   1. Penghapusan kartu "Koleksi game berikutnya" / "Segera Hadir" dari UI katalog.
 *   2. Ganti tema = otomatis pakai preset visual (font, ukuran, warna), mempertahankan
 *      layout Vertikal/Horizontal streamer, dan langsung flush ke /api/config.
 *   3. Tombol Reset Preset cukup 1 di Studio -> Customization (hilang dari kartu katalog).
 *   4. Guard dropdown font saat preset tema membawa font belum terdaftar.
 *   5. Fix bug deleteTheme() pada tema yang sedang aktif (OBS/config tidak nyangkut).
 *   6. Fix resetAllPreferences() mengembalikan tema ke Persona 5 + layout ke Vertikal.
 *   7. Bypass cache 60 detik katalog via GET /api/catalog?refresh=1 & tombol Muat Ulang.
 *   8. Kode singkat kartu tema aceattorney ('AA') + dukungan shortCode opsional.
 *   9. Tombol Enter di simulator custom message & input handle YouTube.
 *  10. Warna status error di Tab Pengaturan & backgroundColor window Electron (#0A090D).
 *
 * Run: node test/test_v143_adjustments.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

let pass = 0;
let fail = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    pass++;
    console.log(`[PASS] ${name}`);
  } catch (err) {
    fail++;
    failures.push({ name, error: err.message });
    console.log(`[FAIL] ${name}: ${err.message}`);
  }
}

async function checkAsync(name, fn) {
  try {
    await fn();
    pass++;
    console.log(`[PASS] ${name}`);
  } catch (err) {
    fail++;
    failures.push({ name, error: err.message });
    console.log(`[FAIL] ${name}: ${err.message}`);
  }
}

function makeNode(tag = 'DIV', id = '') {
  const node = {
    tagName: String(tag).toUpperCase(),
    id,
    value: '',
    innerHTML: '',
    textContent: '',
    disabled: false,
    src: '',
    options: [],
    children: [],
    dataset: {},
    _attrs: {},
    listeners: {},
    style: {
      _props: {},
      display: '',
      color: '',
      width: '',
      height: '',
      background: '',
      borderColor: '',
      setProperty(k, v) { this._props[k] = v; },
      getPropertyValue(k) { return this._props[k] || ''; },
    },
    classList: {
      _set: new Set(),
      add(c) { this._set.add(c); },
      remove(c) { this._set.delete(c); },
      contains(c) { return this._set.has(c); },
      toggle(c, on) {
        if (on === undefined ? !this._set.has(c) : on) this._set.add(c);
        else this._set.delete(c);
      },
    },
    addEventListener(type, fn) {
      (this.listeners[type] = this.listeners[type] || []).push(fn);
    },
    getAttribute(k) { return k in this._attrs ? this._attrs[k] : null; },
    setAttribute(k, v) { this._attrs[k] = String(v); },
    appendChild(child) {
      this.children.push(child);
      if (child.tagName === 'OPTION') this.options.push(child);
      return child;
    },
    focus() {},
    select() {},
    remove() {},
    getBoundingClientRect() { return { width: 800, height: 800, top: 0, left: 0 }; },
    click() {
      (this.listeners.click || []).forEach((fn) => fn({ target: node }));
    },
    fireKeydown(key) {
      let prevented = false;
      (this.listeners.keydown || []).forEach((fn) => fn({
        key,
        target: node,
        preventDefault() { prevented = true; },
      }));
      return prevented;
    },
  };

  // Saat innerHTML di-set pada <select>, parse <option value="..."> agar Array.from(select.options) bekerja.
  let _innerHTML = '';
  Object.defineProperty(node, 'innerHTML', {
    get() { return _innerHTML; },
    set(v) {
      _innerHTML = String(v);
      if (node.id === 'select-theme' || node.id === 'select-font') {
        node.options = [];
        const re = /<option\s+value="([^"]*)"[^>]*>([\s\S]*?)<\/option>/g;
        let m;
        while ((m = re.exec(_innerHTML)) !== null) {
          const opt = makeNode('OPTION');
          opt.value = m[1];
          opt.textContent = m[2].trim();
          node.options.push(opt);
        }
      }
    },
  });

  return node;
}

function bootDashboard(opts = {}) {
  const source = read('src/public/dashboard.js');
  const elements = new Map();
  const getEl = (id) => {
    if (!elements.has(id)) elements.set(id, makeNode('DIV', id));
    return elements.get(id);
  };

  // Seed default options pada select-layout & select-transition
  const selectLayout = getEl('select-layout');
  selectLayout.value = 'vertical';
  const selectTransition = getEl('select-transition');
  ['pop', 'slide-x', 'slide-y', 'zoom', 'fade'].forEach((val) => {
    const o = makeNode('OPTION');
    o.value = val;
    selectTransition.appendChild(o);
  });
  selectTransition.value = 'pop';

  const fsizeBtns = ['14', '16', '20'].map((val) => {
    const b = makeNode('BUTTON');
    b.setAttribute('data-fsize', val);
    return b;
  });

  let themesState = opts.themes || [
    {
      id: 'persona5',
      name: 'Persona 5 Phantom',
      isBuiltIn: true,
      installed: true,
      presets: { fontFamily: 'OptimaNova', fontSize: 16, textColor: '#FFFFFF', recommendedLayout: 'vertical' },
      fonts: [{ name: 'OptimaNova', label: 'Optima Nova (Official Persona 5)' }],
    },
    {
      id: 'persona3reload',
      name: 'Persona 3 Reload',
      isBuiltIn: true,
      installed: true,
      presets: { fontFamily: 'Agane', fontSize: 16, textColor: '#E0F2FE', recommendedLayout: 'vertical' },
      fonts: [{ name: 'Agane', label: 'Aganè (Official P3R Dialogue)' }],
    },
    {
      id: 'aceattorney',
      name: 'Ace Attorney Courtroom',
      isBuiltIn: false,
      installed: true,
      presets: { fontFamily: 'P052', fontSize: 20, textColor: '#F5F7FA', recommendedLayout: 'vertical' },
      fonts: [{ name: 'P052', label: 'P052 Serif (Ace Attorney HD)' }],
    },
    {
      id: 'customgame',
      name: 'Custom RPG',
      shortCode: 'rpg',
      isBuiltIn: false,
      installed: true,
      presets: { fontFamily: 'UnlistedFont', fontSize: 14, textColor: '#FFDD00', recommendedLayout: 'vertical' },
      fonts: [],
    },
  ];

  let configState = {
    target: '@MilkyPoni',
    channelProfile: null,
    theme: 'persona5',
    layout: 'vertical',
    pos: 'bottom-left',
    scale: 100,
    fontSize: 16,
    fontFamily: 'OptimaNova',
    textColor: '#FFFFFF',
    fade: 8,
    keep: 1,
    transition: 'pop',
    ...(opts.config || {}),
  };

  const fetchLog = [];
  const timeouts = [];

  async function fakeFetch(url, init = {}) {
    const method = (init.method || 'GET').toUpperCase();
    fetchLog.push({ url, method, body: init.body });
    const urlPath = String(url).split('?')[0];
    const json = (obj, ok = true) => ({ ok, status: ok ? 200 : 400, json: async () => obj });

    if (urlPath === '/api/config') {
      if (method === 'POST') {
        const patch = JSON.parse(init.body || '{}');
        if (opts.beforeSave) {
          const failure = await opts.beforeSave(patch);
          if (failure) return failure;
        }
        const { clearThemePreferences, themePreferences, ...fields } = patch;
        const looks = { ...(clearThemePreferences ? {} : configState.themePreferences) };
        for (const [id, look] of Object.entries(themePreferences || {})) {
          if (look === null) delete looks[id];
          else looks[id] = look;
        }
        configState = { ...configState, ...fields, themePreferences: looks };
        return json({ success: true, config: configState });
      }
      return json(configState);
    }
    if (urlPath === '/api/themes') {
      return json({ themes: themesState });
    }
    if (urlPath === '/api/catalog') {
      if (opts.catalogWait) await opts.catalogWait;
      return json({ themes: themesState });
    }
    if (urlPath === '/api/themes/delete' && method === 'POST') {
      const { themeId } = JSON.parse(init.body || '{}');
      themesState = themesState.filter((t) => t.id !== themeId);
      return json({ success: true, themeId, deleted: true });
    }
    if (urlPath === '/api/simulate' && method === 'POST') {
      return json({ success: true });
    }
    if (urlPath === '/api/connect' && method === 'POST') {
      return json({ success: true, profile: { title: 'Test', handle: '@test' } });
    }
    if (urlPath === '/api/status') return json({ status: 'idle' });
    if (urlPath === '/api/version') return json({ version: '1.4.3' });
    if (urlPath === '/api/updater/check') return json({ updateAvailable: false }, false);
    return json({});
  }

  const sandbox = {
    structuredClone,
    console: { log() {}, warn() {}, error() {}, info() {} },
    document: {
      getElementById: (id) => getEl(id),
      querySelector: (sel) => (sel === '.canvas-viewport' ? getEl('__canvas-viewport') : null),
      querySelectorAll: (sel) => {
        const list = sel === '#fsize-selector .btn-fsize' ? fsizeBtns : [];
        list.forEach = Array.prototype.forEach.bind(list);
        return list;
      },
      createElement: (tag) => makeNode(tag),
      execCommand: () => true,
      addEventListener() {},
      body: makeNode('BODY', 'body'),
    },
    window: {
      location: { origin: 'http://127.0.0.1:19840', protocol: 'http:', host: '127.0.0.1:19840', href: 'http://127.0.0.1:19840/' },
      addEventListener() {},
      removeEventListener() {},
      ResizeObserver: class { observe() {} disconnect() {} },
    },
    navigator: { clipboard: { writeText: async () => {} } },
    localStorage: {
      _m: new Map(),
      getItem(k) { return this._m.has(k) ? this._m.get(k) : null; },
      setItem(k, v) { this._m.set(k, String(v)); },
      removeItem(k) { this._m.delete(k); },
    },
    fetch: fakeFetch,
    WebSocket: class { close() {} send() {} },
    ResizeObserver: class { observe() {} unobserve() {} disconnect() {} },
    setInterval: () => 1,
    clearInterval: () => {},
    // Jangan langsung jalankan setTimeout agar tes bisa membuktikan flush langsung (bukan debounce)!
    setTimeout: (fn, ms) => { timeouts.push({ fn, ms }); return timeouts.length; },
    clearTimeout: () => {},
    URLSearchParams,
    Map,
    Promise,
    alert: opts.alert || (() => {}),
    confirm: () => true,
  };
  sandbox.globalThis = sandbox;
  sandbox.window.document = sandbox.document;

  const instrumented = `${source}
;globalThis.__ky = {
  saveUserConfig,
  edit: window.savePersonalization,
  pending: personalization,
  selectThemeFromCatalog,
  installTheme,
  applyThemePresets,
  deleteTheme,
  resetAllPreferences,
  loadCatalog,
  renderCatalogGrid,
  themeShortCode,
  setUIStatus,
  get currentFontSize() { return currentFontSize; },
  get currentPos() { return currentPos; },
};`;

  vm.runInContext(instrumented, vm.createContext(sandbox), { filename: 'dashboard.js' });
  return { getEl, fetchLog, timeouts, ky: sandbox.__ky, getConfig: () => configState };
}

async function flush(n = 10) {
  for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r));
}

(async () => {
  console.log('\n🧪 KY-Poni v1.4.3 Adjustments & Bugfix Suite\n');

  await checkAsync('v1.5.2: skala tersimpan meski katalog jaringan belum menjawab', async () => {
    let finish;
    const h = bootDashboard({ catalogWait: new Promise(resolve => { finish = resolve; }) });
    await flush();
    assert.ok(!h.fetchLog.some(r => r.method === 'POST' && r.url === '/api/config'));
    const slider = h.getEl('input-scale');
    slider.value = '135';
    slider.listeners.input.forEach(fn => fn({ target: slider }));
    const pending = h.timeouts.find(t => t.ms === 500);
    assert.ok(pending, 'perubahan sebelum respons katalog harus dijadwalkan');
    await pending.fn();
    assert.strictEqual(h.getConfig().scale, 135);
    finish();
    await flush();
    assert.strictEqual(h.getEl('save-status').textContent, 'Tersimpan');
  });

  await checkAsync('v1.5.2: reset gagal tidak mengaku sukses dan bisa dicoba lagi', async () => {
    const alerts = [];
    let offline = true;
    const h = bootDashboard({ config: { scale: 110 }, alert: msg => alerts.push(msg),
      beforeSave: () => offline ? { ok: false, status: 500 } : null });
    await flush();
    await h.ky.resetAllPreferences();
    assert.strictEqual(h.getConfig().scale, 110);
    assert.ok(!alerts.some(msg => /berhasil/i.test(msg)));
    assert.strictEqual(h.getEl('retry-save').hidden, false);
    offline = false;
    h.getEl('retry-save').click();
    await flush();
    assert.strictEqual(h.getConfig().scale, 100);
    assert.strictEqual(h.getEl('retry-save').hidden, true);
    assert.strictEqual(h.getEl('save-status').textContent, 'Tersimpan');
  });

  await checkAsync('v1.5.2: perubahan beruntun tidak ditimpa respons simpan lambat', async () => {
    let finish;
    const delayed = new Promise(resolve => { finish = resolve; });
    const h = bootDashboard({ beforeSave: patch => patch.scale === 120 ? delayed : null });
    await flush();
    h.getEl('input-scale').value = '120';
    const first = h.ky.saveUserConfig();
    await flush();
    h.getEl('input-scale').value = '100';
    const second = h.ky.saveUserConfig();
    await flush();
    finish();
    await Promise.all([first, second]);
    assert.strictEqual(h.getConfig().scale, 100);
  });

  await checkAsync('v1.5.2: kirim ulang nilai semula setelah respons server hilang', async () => {
    let serverScale = 100;
    const h = bootDashboard({ beforeSave: patch => {
      serverScale = patch.scale;
      if (serverScale === 120) throw new Error('Respons hilang');
    } });
    await flush();
    h.getEl('input-scale').value = '120';
    assert.strictEqual(await h.ky.saveUserConfig(), false);
    h.getEl('input-scale').value = '100';
    assert.strictEqual(await h.ky.saveUserConfig(), true);
    assert.strictEqual(serverScale, 100);
  });

  // 1. Coming soon / upcoming card dihapus
  check('Tidak ada UI "Koleksi game berikutnya" / "Segera Hadir" / is-upcoming di dashboard', () => {
    const js = read('src/public/dashboard.js');
    const css = read('src/public/dashboard.css');
    const html = read('src/public/index.html');
    assert.ok(!/Koleksi game berikutnya/i.test(js + html), 'teks Koleksi game berikutnya masih ada');
    assert.ok(!/Segera Hadir/i.test(js + html), 'teks Segera Hadir masih ada');
    assert.ok(!/upcomingCatalogCardHtml/.test(js), 'fungsi upcomingCatalogCardHtml masih ada');
    assert.ok(!/is-upcoming|theme-banner-upcoming|btn-theme-upcoming/.test(css), 'CSS upcoming masih ada');
  });

  // 2. Kartu tema aktif di katalog tidak punya tombol Reset Preset; Customization masih punya 1
  await checkAsync('Kartu katalog aktif hanya menampilkan pill "Dipakai" (Reset Preset cukup 1 di Customization)', async () => {
    const html = read('src/public/index.html');
    assert.ok(/id="btn-reset-theme-preset"/.test(html), 'tombol reset di Customization harus tetap ada');

    const h = bootDashboard();
    await flush();
    const gridHtml = h.getEl('catalog-showcase-grid').innerHTML;
    assert.ok(!/Reset Preset/.test(gridHtml), 'kartu katalog aktif tidak boleh lagi menampilkan tombol Reset Preset');
    assert.ok(/Dipakai/.test(gridHtml), 'kartu katalog aktif harus tetap menampilkan badge Dipakai');
    assert.ok(!/Segera Hadir|Persona 4 Golden/.test(gridHtml), 'grid katalog tidak boleh memuat kartu teaser');
  });

  // 3. Ganti tema = otomatis pakai preset visual, pertahankan layout Horizontal, dan flush langsung ke /api/config
  await checkAsync('selectThemeFromCatalog() menerapkan preset visual, mempertahankan layout Horizontal, dan langsung POST /api/config', async () => {
    const h = bootDashboard({
      config: { theme: 'persona5', layout: 'horizontal', fontFamily: 'OptimaNova', fontSize: 16, textColor: '#FFFFFF' },
    });
    await flush();

    const postsBefore = h.fetchLog.filter((f) => f.url === '/api/config' && f.method === 'POST').length;
    assert.strictEqual(postsBefore, 0, 'boot tidak boleh menulis config');
    assert.strictEqual(h.getEl('select-layout').value, 'horizontal', 'precondition: layout horizontal');

    const catalogFetchesBefore = h.fetchLog.filter((f) => f.url.startsWith('/api/catalog')).length;
    await h.ky.selectThemeFromCatalog('persona3reload');

    assert.strictEqual(h.getEl('select-theme').value, 'persona3reload');
    assert.strictEqual(h.getEl('select-font').value, 'Agane', 'font harus berganti ke preset P3R');
    assert.strictEqual(h.getEl('input-color-hex').value, '#E0F2FE', 'warna teks harus berganti ke preset P3R');
    assert.strictEqual(h.getEl('select-layout').value, 'horizontal', 'layout Horizontal streamer harus tetap dipertahankan');

    const postsAfter = h.fetchLog.filter((f) => f.url === '/api/config' && f.method === 'POST');
    assert.strictEqual(postsAfter.length, 1, 'harus langsung POST /api/config tanpa menunggu debounce timer');
    const saved = JSON.parse(postsAfter[0].body);
    assert.strictEqual(saved.theme, 'persona3reload');
    assert.strictEqual(saved.fontFamily, 'Agane');
    assert.strictEqual(saved.textColor, '#E0F2FE');

    const catalogFetchesAfter = h.fetchLog.filter((f) => f.url.startsWith('/api/catalog')).length;
    assert.strictEqual(catalogFetchesAfter, catalogFetchesBefore, 'ganti tema tidak boleh memicu fetch /api/catalog redundan');
  });

  // 4. Guard dropdown font saat preset membawa font yang belum ada di <select>
  await checkAsync('applyThemePresets() menambah opsi <option> bila font preset belum terdaftar di dropdown', async () => {
    const h = bootDashboard();
    await flush();

    await h.ky.selectThemeFromCatalog('customgame');
    assert.strictEqual(h.getEl('select-font').value, 'UnlistedFont', 'font preset belum terdaftar harus tetap terpasang');
    assert.ok(
      h.getEl('select-font').options.some((o) => o.value === 'UnlistedFont'),
      'opsi UnlistedFont harus ditambahkan ke select-font'
    );
    assert.strictEqual(h.ky.currentFontSize, 14);
    assert.strictEqual(h.getEl('input-color-hex').value, '#FFDD00');
  });

  await checkAsync('v1.8.0: reset ke nilai sama tidak terbawa ke profil berikutnya', async () => {
    const h = bootDashboard({ config: { audio: {enabled:false}, appearance: {opacity:100} } });
    await flush();
    await h.ky.saveUserConfig();
    h.ky.edit('audio', {enabled:false});
    h.ky.edit('appearance', {opacity:100});
    await h.ky.saveUserConfig();
    assert.equal(Object.keys(h.ky.pending).length, 0);
  });

  await checkAsync('v1.6.0: ganti cepat, mulai ulang, dan reset satu tema tetap menjaga tema lain', async () => {
    const h = bootDashboard({ config: {
      theme: 'persona3reload', fontFamily: 'Inter', fontSize: 14, textColor: '#AB1234', nameVariant: 'white',
      layout: 'horizontal', pos: 'top-right', scale: 135, transition: 'zoom', fade: 25, keep: 3,
    } });
    await flush();
    await h.ky.selectThemeFromCatalog('aceattorney');
    const font = h.getEl('select-font');
    font.value = 'Agane';
    font.listeners.change[0]();
    await h.ky.selectThemeFromCatalog('persona3reload');
    const cfg = h.getConfig();
    assert.equal(cfg.fontFamily, 'Inter');
    assert.equal(cfg.fontSize, 14);
    assert.equal(cfg.textColor, '#AB1234');
    assert.equal(cfg.nameVariant, 'white');
    assert.deepStrictEqual([cfg.layout, cfg.pos, cfg.scale, cfg.transition, cfg.fade, cfg.keep],
      ['horizontal', 'top-right', 135, 'zoom', 25, 3]);
    const next = bootDashboard({ config: cfg });
    await flush();
    assert.match(next.getEl('theme-style-status').textContent, /Kustom/);
    next.getEl('btn-reset-theme-preset').click();
    await flush();
    assert.equal(next.getConfig().nameVariant, 'cyan');
    assert.match(next.getEl('theme-style-status').textContent, /Preset/);
    await next.ky.selectThemeFromCatalog('aceattorney');
    assert.equal(next.getConfig().fontFamily, 'Agane');
    await next.ky.selectThemeFromCatalog('persona3reload');
    assert.equal(next.getConfig().fontFamily, 'Agane');
    assert.equal(next.getConfig().nameVariant, 'cyan');
  });

  await checkAsync('v1.6.0: mode lama memakai preset dan tidak menghapus memori', async () => {
    const h = bootDashboard({ config: { fontSize: 20 } });
    await flush();
    const toggle = h.getEl('remember-theme-preferences');
    assert.equal(toggle.checked, true);
    toggle.checked = false;
    toggle.listeners.change[0]();
    await h.ky.selectThemeFromCatalog('aceattorney');
    await h.ky.selectThemeFromCatalog('persona5');
    assert.equal(h.getConfig().fontSize, 16);
    assert.equal(h.getConfig().rememberThemePreferences, false);
    toggle.checked = true;
    toggle.listeners.change[0]();
    await h.ky.selectThemeFromCatalog('aceattorney');
    await h.ky.selectThemeFromCatalog('persona5');
    assert.equal(h.getConfig().fontSize, 20);
    await h.ky.resetAllPreferences();
    assert.deepStrictEqual(h.getConfig().themePreferences, {});
  });

  await checkAsync('v1.6.0: tema hilang, pemasangan, dropdown, dan penghapusan memakai memori ID masing-masing', async () => {
    const h = bootDashboard({ config: {
      theme: 'hilang', fontFamily: 'Missing',
      themePreferences: { persona5: { fontSize: 20 }, aceattorney: { fontSize: 14 } },
    } });
    await flush();
    assert.equal(h.getEl('select-font').value, 'OptimaNova');
    assert.equal(h.ky.currentFontSize, 20);
    await h.ky.installTheme('aceattorney', 'fixture');
    assert.equal(h.getConfig().theme, 'aceattorney');
    assert.equal(h.ky.currentFontSize, 14);
    const select = h.getEl('select-theme');
    select.value = 'persona5';
    select.listeners.change[0]();
    assert.equal(h.ky.currentFontSize, 20);
    await h.ky.selectThemeFromCatalog('aceattorney');
    await h.ky.deleteTheme('aceattorney');
    assert.equal(h.getConfig().theme, 'persona5');
    assert.equal(h.ky.currentFontSize, 20);
  });

  await checkAsync('v1.6.0: menghapus tema lain tidak menghilangkan font tersimpan yang tak terdaftar', async () => {
    const h = bootDashboard({ config: { fontFamily: 'FontTersimpan' } });
    await flush();
    await h.ky.deleteTheme('aceattorney');
    assert.equal(h.getEl('select-font').value, 'FontTersimpan');
    assert.ok(h.getEl('select-font').options.some(o => o.value === 'FontTersimpan'));
  });

  // 5. Fix bug deleteTheme() pada tema yang sedang aktif
  await checkAsync('deleteTheme() pada tema aktif jatuh kembali ke persona5 + presetnya dan langsung POST /api/config', async () => {
    const h = bootDashboard({
      config: { theme: 'aceattorney', fontFamily: 'P052', fontSize: 20, textColor: '#F5F7FA' },
    });
    await flush();
    assert.strictEqual(h.getEl('select-theme').value, 'aceattorney', 'precondition: aceattorney aktif');

    await h.ky.deleteTheme('aceattorney');

    assert.strictEqual(h.getEl('select-theme').value, 'persona5', 'harus fallback ke tema tersisa pertama (persona5)');
    assert.strictEqual(h.getEl('select-font').value, 'OptimaNova', 'preset persona5 harus diterapkan');
    assert.strictEqual(h.ky.currentFontSize, 16);
    assert.strictEqual(h.getEl('input-color-hex').value, '#FFFFFF');

    const posts = h.fetchLog.filter((f) => f.url === '/api/config' && f.method === 'POST');
    assert.ok(posts.length >= 1, 'penghapusan tema aktif wajib menyimpan fallback ke /api/config');
    assert.strictEqual(h.getConfig().theme, 'persona5', 'config server tidak boleh lagi menunjuk aceattorney');
  });

  // 6. Fix resetAllPreferences() mengembalikan tema ke Persona 5 + layout ke Vertikal
  await checkAsync('resetAllPreferences() mengembalikan tema ke persona5, layout ke vertical, dan preset default pabrik', async () => {
    const h = bootDashboard({
      config: {
        theme: 'aceattorney',
        layout: 'horizontal',
        pos: 'top-right',
        scale: 130,
        fontSize: 20,
        fontFamily: 'P052',
        textColor: '#FFE600',
        fade: 0,
        keep: 3,
        transition: 'zoom',
      },
    });
    await flush();

    await h.ky.resetAllPreferences();

    assert.strictEqual(h.getEl('select-theme').value, 'persona5');
    assert.strictEqual(h.getEl('select-layout').value, 'vertical');
    assert.strictEqual(h.getEl('select-font').value, 'OptimaNova');
    assert.strictEqual(h.ky.currentFontSize, 16);
    assert.strictEqual(h.getEl('input-color-hex').value, '#FFFFFF');
    assert.strictEqual(h.ky.currentPos, 'bottom-left');
    assert.strictEqual(h.getConfig().theme, 'persona5');
    assert.strictEqual(h.getConfig().layout, 'vertical');
  });

  // 7. Tombol Muat Ulang Katalog memanggil /api/catalog?refresh=1 & ThemeManager bypass cache 60 detik
  await checkAsync('Tombol Muat Ulang memanggil /api/catalog?refresh=1 dan ThemeManager melewati cache 60 detik', async () => {
    const h = bootDashboard();
    await flush();

    const btn = h.getEl('btn-refresh-catalog');
    btn.click();
    await flush();
    assert.ok(
      h.fetchLog.some((f) => f.url === '/api/catalog?refresh=1'),
      'klik btn-refresh-catalog harus memanggil /api/catalog?refresh=1'
    );
    assert.strictEqual(btn.disabled, false, 'tombol harus aktif kembali sesudah selesai muat ulang');

    // Unit test langsung ThemeManager.getCatalog({ forceRefresh: true })
    const { ThemeManager } = require('../src/theme_manager');
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kyp-cat-refresh-'));
    try {
      const tm = new ThemeManager(
        path.join(ROOT, 'src', 'public', 'themes'),
        path.join(ROOT, 'src', 'catalog', 'catalog.json'),
        path.join(tmpDir, 'themes')
      );
      let remoteCalls = 0;
      tm.fetchRemoteCatalog = async () => {
        remoteCalls++;
        return { version: `1.0.${remoteCalls}`, themes: [] };
      };

      const first = await tm.getCatalog();
      const cached = await tm.getCatalog();
      const refreshed = await tm.getCatalog({ forceRefresh: true });

      assert.strictEqual(remoteCalls, 2, `harus 2 fetch remote (awal + forceRefresh), dapat ${remoteCalls}`);
      assert.strictEqual(first.version, '1.0.1');
      assert.strictEqual(cached.version, '1.0.1', 'panggilan biasa dalam 60 dtk memakai cache');
      assert.strictEqual(refreshed.version, '1.0.2', 'forceRefresh harus mengambil versi terbaru');
    } finally {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) {}
    }
  });

  // 8. Kode singkat aceattorney = 'AA' + shortCode opsional
  await checkAsync('themeShortCode() mengembalikan AA untuk aceattorney dan membaca shortCode opsional dari theme.json', async () => {
    const h = bootDashboard();
    await flush();
    assert.strictEqual(h.ky.themeShortCode('aceattorney'), 'AA');
    assert.strictEqual(h.ky.themeShortCode('customgame'), 'RPG');
    assert.strictEqual(h.ky.themeShortCode('persona5'), 'P5');
  });

  // 9. Dukungan Enter di simulator custom message & input target YouTube
  await checkAsync('Tombol Enter di #custom-message mengirim simulasi & di #yt-target memicu Connect', async () => {
    const h = bootDashboard();
    await flush();

    const customInput = h.getEl('custom-message');
    customInput.value = 'Tes tekan Enter!';
    const preventedSim = customInput.fireKeydown('Enter');
    await flush();
    assert.strictEqual(preventedSim, true);
    assert.ok(!h.fetchLog.some(f => f.url === '/api/simulate'), 'Enter tidak boleh menyiarkan chat');
    assert.strictEqual(customInput.value, 'Tes tekan Enter!', 'Preview belum siap, draf tetap utuh');

    const ytInput = h.getEl('yt-target');
    ytInput.value = '@EnterTest';
    const preventedYt = ytInput.fireKeydown('Enter');
    await flush();
    assert.strictEqual(preventedYt, true);
    assert.ok(
      h.fetchLog.some((f) => f.url === '/api/connect' && f.method === 'POST' && f.body.includes('@EnterTest')),
      'Enter di #yt-target harus memicu POST /api/connect'
    );
  });

  // 10. Warna status error di Tab Pengaturan & backgroundColor Electron window
  await checkAsync('Status error berwarna var(--red-text) dan backgroundColor Electron = #0A090D', async () => {
    const h = bootDashboard();
    await flush();
    h.ky.setUIStatus('error', 'Kanal tidak ditemukan');
    assert.strictEqual(h.getEl('settings-status-text').style.color, 'var(--red-text)');

    const electronMain = read('src/electron_main.js');
    assert.ok(/backgroundColor:\s*'#0A090D'/.test(electronMain), 'backgroundColor Electron harus #0A090D');
  });

  console.log(`\n${'='.repeat(56)}`);
  console.log(`  ${pass}/${pass + fail} v1.4.3 adjustment checks passed`);
  if (fail > 0) {
    console.log(`  ❌ ${fail} FAILED`);
    failures.forEach((f) => console.log(`     - ${f.name}: ${f.error}`));
    process.exit(1);
  }
  console.log('  ✅ All v1.4.3 adjustments & bugfixes verified');
  console.log('='.repeat(56));
  process.exit(0);
})();
