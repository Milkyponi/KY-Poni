/**
 * KY-Poni - Persona 3 Reload Name Color Preset (Cyan / Putih) Verification Suite
 *
 * Menguji seluruh kontrak fitur preset warna nama khusus Persona 3 Reload:
 *   1. ConfigManager: DEFAULT_CONFIG.nameVariant = 'cyan', daftar tertutup ['cyan', 'white'],
 *      menolak nilai ilegal/injeksi, persistensi lintas reload.
 *   2. overlay_settings.js: parameter URL ?nvar=, aturan prioritas config vs URL
 *      (OBS config menang, preview URL menang), bukan structural key (zero reload).
 *   3. overlay.js: menerapkan data-name-variant pada #chat-canvas dan mengecualikan
 *      nameVariant dari rebuildDom() agar ganti Cyan <-> Putih tidak memutar ulang animasi.
 *   4. Persona 3 Reload CSS & theme.json: default cyan #03EAEE, varian white #FFFFFF tanpa stroke,
 *      presets.nameVariant = 'cyan' + metadata variants lengkap.
 *   5. Dashboard HTML & JS: kontrol #p3r-name-variant-group hanya muncul saat tema = persona3reload,
 *      tersembunyi pada persona5/classic/katalog, klik Putih memperbarui preview URL (?nvar=white)
 *      dan menyimpan diff { nameVariant: 'white' }, Reset Preset & Reset Preferensi kembali ke 'cyan'.
 *
 * Run: KY_PONI_CONFIG_HOME=$(mktemp -d) node test/test_p3r_name_variant.js
 */

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf-8');

const { ConfigManager, DEFAULT_CONFIG, NAME_VARIANT_IDS } = require(path.join(ROOT, 'src/config_manager'));
const OverlaySettings = require(path.join(ROOT, 'src/public/overlay_settings'));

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

// ---------------------------------------------------------------------------
// 1. ConfigManager & OverlaySettings contract
// ---------------------------------------------------------------------------

check('DEFAULT_CONFIG dan OverlaySettings.DEFAULTS sepakat nameVariant = "cyan" & daftar tertutup', () => {
  assert.strictEqual(DEFAULT_CONFIG.nameVariant, 'cyan');
  assert.strictEqual(OverlaySettings.DEFAULTS.nameVariant, 'cyan');
  assert.deepStrictEqual(NAME_VARIANT_IDS, ['cyan', 'white']);
  assert.deepStrictEqual(OverlaySettings.NAME_VARIANT_IDS, ['cyan', 'white']);
});

check('ConfigManager.updateConfig menerima cyan/white dan menolak nilai ilegal', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kyp-nvar-cfg-'));
  try {
    const cm = new ConfigManager(null, { env: { KY_PONI_CONFIG_HOME: tmpDir } });
    assert.strictEqual(cm.getConfig().nameVariant, 'cyan');

    cm.updateConfig({ nameVariant: 'WHITE' });
    assert.strictEqual(cm.getConfig().nameVariant, 'white');

    // Nilai liar / injeksi atribut harus ditolak (nilai sebelumnya tetap aman)
    cm.updateConfig({ nameVariant: 'red" onclick="alert(1)' });
    assert.strictEqual(cm.getConfig().nameVariant, 'white');

    cm.updateConfig({ nameVariant: 'cyan' });
    assert.strictEqual(cm.getConfig().nameVariant, 'cyan');
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

check('OverlaySettings: ?nvar=white menang di preview, config menang di OBS, dan tidak memicu reload struktural', () => {
  const obsResolved = OverlaySettings.resolveSettings({
    search: '?theme=persona3reload&nvar=cyan',
    config: { theme: 'persona3reload', nameVariant: 'white' },
    preview: false,
  });
  assert.strictEqual(obsResolved.nameVariant, 'white', 'di OBS config harus menang atas URL');

  const previewResolved = OverlaySettings.resolveSettings({
    search: '?preview=1&theme=persona3reload&nvar=white',
    config: { theme: 'persona3reload', nameVariant: 'cyan' },
    preview: true,
  });
  assert.strictEqual(previewResolved.nameVariant, 'white', 'di preview URL harus menang agar klik tombol instan');

  const invalidUrl = OverlaySettings.resolveSettings({
    search: '?preview=1&theme=persona3reload&nvar=neon-pink',
    config: null,
    preview: true,
  });
  assert.strictEqual(invalidUrl.nameVariant, 'cyan', 'nilai URL tidak sah harus jatuh ke default cyan');

  const base = OverlaySettings.resolveSettings({ search: '', config: { theme: 'persona3reload', nameVariant: 'cyan' }, preview: false });
  const next = OverlaySettings.resolveSettings({ search: '', config: { theme: 'persona3reload', nameVariant: 'white' }, preview: false });
  assert.strictEqual(OverlaySettings.structuralChanged(base, next), false, 'ganti nameVariant tidak boleh dianggap perubahan struktural');
  assert.deepStrictEqual(OverlaySettings.changedKeys(base, next), ['nameVariant']);
});

// ---------------------------------------------------------------------------
// 2. Overlay Core & P3R Theme CSS/JSON contract
// ---------------------------------------------------------------------------

check('overlay.js memasang data-name-variant dan mengecualikan nameVariant dari rebuildDom()', () => {
  const js = read('src/public/overlay.js');
  assert.ok(js.includes("canvas.setAttribute('data-name-variant'"), 'overlay.js harus menyetel atribut data-name-variant');
  assert.ok(/key\s*!==\s*'transition'\s*&&\s*key\s*!==\s*'nameVariant'/.test(js),
    'nameVariant harus dikecualikan dari pemicu rebuildDom agar tidak memutar ulang animasi masuk');
});

check('persona3reload/style.css & theme.json mendefinisikan preset Cyan (#03EAEE) dan Putih (#FFFFFF tanpa stroke)', () => {
  const css = read('src/public/themes/persona3reload/style.css');
  const whiteRuleIdx = css.indexOf('#chat-canvas[data-name-variant="white"] .p3r-username');
  assert.notStrictEqual(whiteRuleIdx, -1, 'selector varian white untuk .p3r-username harus ada');
  const whiteBlock = css.slice(whiteRuleIdx, css.indexOf('}', whiteRuleIdx) + 1);
  assert.ok(/color:\s*#FFFFFF/i.test(whiteBlock), 'varian white harus mengatur warna #FFFFFF');
  assert.ok(!/text-stroke/i.test(whiteBlock), 'varian white harus polos tanpa text-stroke sesuai keputusan Bos');

  const meta = JSON.parse(read('src/public/themes/persona3reload/theme.json'));
  assert.strictEqual(meta.presets.nameVariant, 'cyan');
  assert.ok(Array.isArray(meta.variants) && meta.variants.length === 2);
  assert.deepStrictEqual(meta.variants.map(v => v.id), ['cyan', 'white']);
});

check('index.html memiliki kontrol #p3r-name-variant-group (hidden default) dengan tombol cyan & white', () => {
  const html = read('src/public/index.html');
  assert.ok(/id="p3r-name-variant-group"[^>]*hidden/.test(html), '#p3r-name-variant-group wajib hidden secara default');
  assert.ok(html.includes('id="name-variant-selector"'), '#name-variant-selector harus ada');
  assert.ok(html.includes('data-nvar="cyan"'), 'tombol preset cyan harus ada');
  assert.ok(html.includes('data-nvar="white"'), 'tombol preset white harus ada');
});

// ---------------------------------------------------------------------------
// 3. Dashboard UI VM Behavior (Visibility, Click, Save Diff, Reset)
// ---------------------------------------------------------------------------

function makeEl(id, extra = {}) {
  const listeners = {};
  const attrs = { ...(extra.attrs || {}) };
  const classes = new Set(extra.classes || []);
  const el = {
    id,
    value: extra.value || '',
    textContent: extra.textContent || '',
    innerHTML: '',
    hidden: Boolean(extra.hidden),
    disabled: false,
    options: extra.options || [],
    style: { setProperty() {}, ...(extra.style || {}) },
    dataset: extra.dataset || {},
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, force) => {
        if (force === undefined) {
          if (classes.has(c)) classes.delete(c); else classes.add(c);
        } else if (force) classes.add(c);
        else classes.delete(c);
      },
      contains: (c) => classes.has(c),
    },
    getAttribute: (k) => (k in attrs ? attrs[k] : null),
    setAttribute: (k, v) => { attrs[k] = String(v); },
    addEventListener: (ev, fn) => {
      if (!listeners[ev]) listeners[ev] = [];
      listeners[ev].push(fn);
    },
    click: () => (listeners.click || []).forEach(fn => fn()),
    appendChild: (child) => {
      if (Array.isArray(el.options)) el.options.push(child);
    },
    focus() {},
  };
  return el;
}

function loadDashboardVM() {
  const savedPayloads = [];
  const p3rGroup = makeEl('p3r-name-variant-group', { hidden: true });
  const labelNvarVal = makeEl('label-nvar-val', { textContent: 'Cyan' });
  const btnCyan = makeEl('btn-nvar-cyan', { attrs: { 'data-nvar': 'cyan' }, classes: ['btn-nvar', 'active'] });
  const btnWhite = makeEl('btn-nvar-white', { attrs: { 'data-nvar': 'white' }, classes: ['btn-nvar'] });

  const selectTheme = makeEl('select-theme', {
    value: 'persona5',
    options: [
      { value: 'persona5', textContent: 'Persona 5' },
      { value: 'persona3reload', textContent: 'Persona 3 Reload' },
      { value: 'classic', textContent: 'Classic Clean' },
    ],
  });
  const selectLayout = makeEl('select-layout', { value: 'vertical' });
  const selectFont = makeEl('select-font', {
    value: 'OptimaNova',
    options: [
      { value: 'OptimaNova', textContent: 'Optima Nova' },
      { value: 'Agane', textContent: 'Agane' },
    ],
  });
  const selectKeep = makeEl('select-keep', { value: '1' });
  const selectTransition = makeEl('select-transition', {
    value: 'pop',
    options: [{ value: 'pop' }, { value: 'fade' }],
  });
  const inputScale = makeEl('input-scale', { value: '100' });
  const inputColor = makeEl('input-color', { value: '#ffffff' });
  const inputColorHex = makeEl('input-color-hex', { value: '#FFFFFF' });
  const inputFade = makeEl('input-fade', { value: '8' });
  const obsUrlInput = makeEl('obs-url', { value: '' });
  const previewFrame = makeEl('preview-frame', { value: '' });
  previewFrame.src = '';
  const btnCopyUrl = makeEl('btn-copy-url');
  const ytTargetInput = makeEl('yt-target', { value: '@MilkyPoni' });

  const elements = new Map([
    ['p3r-name-variant-group', p3rGroup],
    ['label-nvar-val', labelNvarVal],
    ['select-theme', selectTheme],
    ['select-layout', selectLayout],
    ['select-font', selectFont],
    ['select-keep', selectKeep],
    ['select-transition', selectTransition],
    ['input-scale', inputScale],
    ['input-color', inputColor],
    ['input-color-hex', inputColorHex],
    ['input-fade', inputFade],
    ['obs-url', obsUrlInput],
    ['preview-frame', previewFrame],
    ['btn-copy-url', btnCopyUrl],
    ['yt-target', ytTargetInput],
    ['btn-connect', makeEl('btn-connect')],
    ['btn-disconnect', makeEl('btn-disconnect')],
    ['btn-send-custom', makeEl('btn-send-custom')],
    ['custom-message', makeEl('custom-message')],
  ]);

  const queryAllMap = {
    '#name-variant-selector .btn-nvar': [btnCyan, btnWhite],
  };

  const sandbox = {
    console,
    URLSearchParams,
    setTimeout: (fn) => { fn(); return 1; },
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    confirm: () => true,
    alert: () => {},
    navigator: { clipboard: { writeText: async () => {} } },
    WebSocket: class { constructor() {} close() {} },
    fetch: async (url, opts = {}) => {
      if (String(url).includes('/api/config') && opts.method === 'POST') {
        const body = JSON.parse(opts.body);
        savedPayloads.push(body);
        return { ok: true, json: async () => ({ success: true, config: { ...DEFAULT_CONFIG, ...body } }) };
      }
      if (String(url).includes('/api/config')) {
        return { ok: true, json: async () => ({ ...DEFAULT_CONFIG }) };
      }
      if (String(url).includes('/api/themes')) {
        return {
          ok: true,
          json: async () => ({
            themes: [
              { id: 'persona5', name: 'Persona 5', isBuiltIn: true, presets: { fontFamily: 'OptimaNova', fontSize: 16, textColor: '#FFFFFF' } },
              { id: 'persona3reload', name: 'Persona 3 Reload', isBuiltIn: true, presets: { fontFamily: 'Agane', fontSize: 16, textColor: '#FFFFFF', nameVariant: 'cyan' } },
              { id: 'classic', name: 'Classic Clean', isBuiltIn: true, presets: { fontFamily: 'Inter', fontSize: 16, textColor: '#FFFFFF' } },
            ],
          }),
        };
      }
      return { ok: true, json: async () => ({}) };
    },
    window: {
      location: { origin: 'http://127.0.0.1:19840', host: '127.0.0.1:19840', protocol: 'http:' },
      addEventListener: () => {},
    },
    document: {
      getElementById: (id) => elements.get(id) || null,
      querySelectorAll: (sel) => queryAllMap[sel] || [],
      querySelector: () => null,
      createElement: (tag) => makeEl(tag),
      addEventListener: () => {},
      execCommand: () => {},
    },
  };
  sandbox.globalThis = sandbox;
  sandbox.window.document = sandbox.document;

  const src = read('src/public/dashboard.js');
  // Prevent auto-boot side effects at EOF so we can drive state cleanly
  const cut = src.indexOf('// Startup Initialization');
  assert.notStrictEqual(cut, -1, 'isolasi startup dashboard');
  const scriptSrc = cut !== -1 ? src.slice(0, cut) : src;
  vm.runInNewContext(scriptSrc + `
    ;globalThis.__test = {
      applyConfigToUI,
      selectThemeFromCatalog,
      resetThemePresets,
      resetAllPreferences,
      syncStudioVisualControls,
      setBootstrapping: (v) => { isBootstrapping = v; },
      setLastKnown: (c) => { lastKnownConfig = c; },
      setInstalledTheme: (id, meta) => { installedThemesMap.set(id, meta); },
      getCurrentNameVariant: () => currentNameVariant,
      waitForSave: () => saveQueue,
    };
  `, sandbox);

  return { sandbox, p3rGroup, labelNvarVal, btnCyan, btnWhite, selectTheme, previewFrame, savedPayloads };
}

(async () => {
  await checkAsync('Dashboard UI: kontrol Warna Nama hanya tampil pada persona3reload dan tersembunyi di tema lain', async () => {
    const h = loadDashboardVM();
    h.sandbox.__test.setInstalledTheme('persona5', { id: 'persona5', name: 'Persona 5', presets: { fontFamily: 'OptimaNova', fontSize: 16, textColor: '#FFFFFF' } });
    h.sandbox.__test.setInstalledTheme('persona3reload', { id: 'persona3reload', name: 'Persona 3 Reload', presets: { fontFamily: 'Agane', fontSize: 16, textColor: '#FFFFFF', nameVariant: 'cyan' } });
    h.sandbox.__test.setInstalledTheme('classic', { id: 'classic', name: 'Classic', presets: { fontFamily: 'Inter', fontSize: 16, textColor: '#FFFFFF' } });

    await h.sandbox.__test.applyConfigToUI({ ...DEFAULT_CONFIG, theme: 'persona5', nameVariant: 'cyan' });
    assert.strictEqual(h.p3rGroup.hidden, true, 'harus tersembunyi saat tema Persona 5');

    await h.sandbox.__test.applyConfigToUI({ ...DEFAULT_CONFIG, theme: 'persona3reload', nameVariant: 'white' });
    assert.strictEqual(h.p3rGroup.hidden, false, 'harus tampil saat tema Persona 3 Reload');
    assert.strictEqual(h.sandbox.__test.getCurrentNameVariant(), 'white');
    assert.strictEqual(h.labelNvarVal.textContent, 'Putih');
    assert.strictEqual(h.btnWhite.classList.contains('active'), true);
    assert.strictEqual(h.btnCyan.classList.contains('active'), false);
    assert.ok(h.previewFrame.src.includes('nvar=white'), 'iframe preview harus membawa nvar=white');

    await h.sandbox.__test.applyConfigToUI({ ...DEFAULT_CONFIG, theme: 'classic', nameVariant: 'white' });
    assert.strictEqual(h.p3rGroup.hidden, true, 'harus kembali tersembunyi saat tema Classic');
  });

  await checkAsync('Dashboard UI: klik tombol Putih mengirim diff { nameVariant: "white" } dan Reset mengembalikan ke "cyan"', async () => {
    const h = loadDashboardVM();
    h.sandbox.__test.setInstalledTheme('persona3reload', { id: 'persona3reload', name: 'Persona 3 Reload', presets: { fontFamily: 'Agane', fontSize: 16, textColor: '#FFFFFF', nameVariant: 'cyan' } });
    const baseCfg = { ...DEFAULT_CONFIG, theme: 'persona3reload', fontFamily: 'Agane', nameVariant: 'cyan' };
    h.sandbox.__test.setLastKnown({ ...baseCfg });
    await h.sandbox.__test.applyConfigToUI(baseCfg);
    h.sandbox.__test.setBootstrapping(false);
    h.savedPayloads.length = 0;

    h.btnWhite.click();
    assert.strictEqual(h.sandbox.__test.getCurrentNameVariant(), 'white');
    assert.ok(h.previewFrame.src.includes('nvar=white'), 'preview URL harus langsung berganti ke nvar=white');
    await h.sandbox.__test.waitForSave();
    assert.ok(h.savedPayloads.some(p => p.nameVariant === 'white'), 'harus menyimpan diff nameVariant: white ke /api/config');

    // Reset ke Preset Tema mengembalikan ke Cyan
    h.savedPayloads.length = 0;
    h.sandbox.__test.resetThemePresets('persona3reload');
    await h.sandbox.__test.waitForSave();
    assert.ok(h.savedPayloads.some(p => p.nameVariant === 'cyan'), 'reset menyimpan varian cyan');
    assert.strictEqual(h.sandbox.__test.getCurrentNameVariant(), 'cyan');
    assert.strictEqual(h.labelNvarVal.textContent, 'Cyan');
    assert.ok(h.previewFrame.src.includes('nvar=cyan'), 'setelah reset preset, preview URL harus kembali ke nvar=cyan');

    // Klik Putih lagi lalu Reset Semua Preferensi -> kembali ke Persona 5 + cyan + tersembunyi
    h.btnWhite.click();
    assert.strictEqual(h.sandbox.__test.getCurrentNameVariant(), 'white');
    await h.sandbox.__test.resetAllPreferences();
    assert.strictEqual(h.sandbox.__test.getCurrentNameVariant(), 'cyan');
    assert.strictEqual(h.selectTheme.value, 'persona5');
    assert.strictEqual(h.p3rGroup.hidden, true);
  });

  console.log(`\n${'='.repeat(56)}`);
  console.log(`  ${pass}/${pass + fail} P3R name-variant checks passed`);
  if (fail > 0) {
    console.log(`  ❌ ${fail} FAILED`);
    failures.forEach(f => console.log(`     - ${f.name}: ${f.error}`));
    process.exit(1);
  }
  console.log('  ✅ Persona 3 Reload Cyan / Putih preset verified');
  console.log('='.repeat(56));
  process.exit(0);
})();
