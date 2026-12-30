/**
 * KY-Poni - Preview-Only "Coba Transisi" & Reduced-Motion Feedback Suite
 *
 * Verifies the approved Preview-only transition test QoL:
 *   1. Accessible native "Coba Transisi" button near #select-transition, Preview-only copy,
 *      no em dashes in new copy, explicit [hidden] CSS & visible focus styles.
 *   2. Dedicated preview-only postMessage guard in overlay.js:
 *      - Plain OBS /overlay ignores preview test messages completely (never registers bridge).
 *      - Top-level /overlay?preview=1 ignores preview test messages (requires parent iframe).
 *      - Embedded preview rejects wrong origin and wrong source.
 *      - Valid same-origin parent request applies transition in-place, injects deterministic
 *        sample message with kyp-entering, sends zero WS/POST traffic, and ACKs exact origin.
 *      - Live prefers-reduced-motion state reported on ready, change, and test result.
 *   3. Dashboard interaction & race safety:
 *      - Clicking "Coba Transisi" when ready uses postMessage without reloading previewFrame.src,
 *        sends zero POST /api/simulate or /api/config, allows repeated clicks.
 *      - Rapid dropdown changes + immediate click queues latest transition, ignores stale
 *        iframe ready events, disables button with clear state while waiting, and plays latest.
 *      - Motion note reflects Preview prefers-reduced-motion live (show/hide on change),
 *        refers explicitly to Preview, and never claims to observe OBS.
 *      - Minimal VM DOM stubs (without new elements/matchMedia/contentWindow) stay null-safe.
 *
 * Run: node test/test_transition_preview.js
 */

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const { DEFAULT_CONFIG } = require(path.join(ROOT, 'src', 'config_manager.js'));
const OverlaySettings = require(path.join(ROOT, 'src', 'public', 'overlay_settings.js'));
const OverlayTransitions = require(path.join(ROOT, 'src', 'public', 'overlay_transitions.js'));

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

function makeEl(id, extra = {}) {
  const listeners = {};
  const attrs = { ...(extra.attrs || {}) };
  const classes = new Set(extra.classes || []);
  const el = {
    id,
    tagName: extra.tagName || 'DIV',
    value: extra.value !== undefined ? extra.value : '',
    textContent: extra.textContent || '',
    innerHTML: extra.innerHTML || '',
    className: extra.className || '',
    hidden: Boolean(extra.hidden),
    disabled: Boolean(extra.disabled),
    src: extra.src || '',
    options: extra.options || [],
    children: [],
    parentNode: null,
    style: {
      _props: {},
      display: '',
      setProperty(k, v) { this._props[k] = String(v); },
      getPropertyValue(k) { return this._props[k] || ''; },
      ...(extra.style || {}),
    },
    dataset: { ...(extra.dataset || {}) },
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
    removeAttribute: (k) => { delete attrs[k]; },
    addEventListener: (ev, fn) => {
      if (!listeners[ev]) listeners[ev] = [];
      listeners[ev].push(fn);
    },
    removeEventListener: (ev, fn) => {
      if (!listeners[ev]) return;
      listeners[ev] = listeners[ev].filter(f => f !== fn);
    },
    dispatch: (ev, payload = {}) => {
      (listeners[ev] || []).forEach(fn => fn({ target: el, ...payload }));
    },
    click: () => {
      if (el.disabled) return;
      (listeners.click || []).forEach(fn => fn({ target: el }));
    },
    appendChild: (child) => {
      child.parentNode = el;
      el.children.push(child);
      if (Array.isArray(el.options) && child.tagName === 'OPTION') el.options.push(child);
      return child;
    },
    prepend: (child) => {
      child.parentNode = el;
      el.children.unshift(child);
      return child;
    },
    removeChild: (child) => {
      el.children = el.children.filter(c => c !== child);
      child.parentNode = null;
    },
    remove: () => {
      if (el.parentNode && el.parentNode.removeChild) el.parentNode.removeChild(el);
    },
    scrollTo: () => {},
    focus: () => {},
    select: () => {},
    getBoundingClientRect: () => ({ width: 800, height: 800, top: 0, left: 0 }),
  };
  return el;
}

function makeMatchMediaStub(initialMatches = false) {
  let matches = Boolean(initialMatches);
  const changeListeners = [];
  const mql = {
    media: '(prefers-reduced-motion: reduce)',
    get matches() { return matches; },
    addEventListener(ev, fn) {
      if (ev === 'change') changeListeners.push(fn);
    },
    removeEventListener(ev, fn) {
      const idx = changeListeners.indexOf(fn);
      if (idx !== -1) changeListeners.splice(idx, 1);
    },
  };
  return {
    matchMedia: (query) => {
      if (String(query).includes('prefers-reduced-motion')) return mql;
      return { media: query, matches: false, addEventListener() {}, removeEventListener() {} };
    },
    setReducedMotion: (next) => {
      matches = Boolean(next);
      changeListeners.slice().forEach(fn => fn({ matches, media: mql.media }));
    },
  };
}

// ---------------------------------------------------------------------------
// Harness A: Overlay VM (real overlay.js + overlay_settings.js + overlay_transitions.js)
// ---------------------------------------------------------------------------

function loadOverlayVM(opts = {}) {
  const search = opts.search !== undefined ? opts.search : '?preview=1&theme=persona5&layout=vertical&pos=bottom-left&trans=pop';
  const origin = opts.origin || 'http://127.0.0.1:19840';
  const href = `${origin}/overlay${search}`;
  const isEmbedded = opts.embedded !== undefined ? opts.embedded : true;
  const reducedMotionCtrl = makeMatchMediaStub(Boolean(opts.reducedMotion));

  const body = makeEl('body');
  const timers = [];
  let socket;
  const canvas = makeEl('chat-canvas');
  const flow = makeEl('chat-flow');
  const head = makeEl('head');
  const themeLink = makeEl('theme-stylesheet');
  const rootEl = makeEl('html');

  const elements = new Map([
    ['chat-canvas', canvas],
    ['chat-flow', flow],
    ['theme-stylesheet', themeLink],
  ]);

  const parentMessages = [];
  const parentWindow = {
    postMessage(data, targetOrigin) {
      parentMessages.push({ data, targetOrigin });
    },
  };

  const windowListeners = {};
  const wsSent = [];
  const fetchCalls = [];
  let createdScript = null;

  const sandboxWindow = {
    location: {
      origin,
      host: '127.0.0.1:19840',
      protocol: 'http:',
      search,
      href,
      reloadCalled: false,
      reload() { this.reloadCalled = true; },
    },
    matchMedia: reducedMotionCtrl.matchMedia,
    localStorage: {
      _map: new Map(),
      getItem(k) { return this._map.has(k) ? this._map.get(k) : null; },
      setItem(k, v) { this._map.set(k, String(v)); },
    },
    KYPoniSettings: OverlaySettings,
    KYPoniTransitions: OverlayTransitions,
    KYPoniTheme: null,
    addEventListener(ev, fn) {
      if (!windowListeners[ev]) windowListeners[ev] = [];
      windowListeners[ev].push(fn);
    },
    removeEventListener(ev, fn) {
      if (!windowListeners[ev]) return;
      windowListeners[ev] = windowListeners[ev].filter(f => f !== fn);
    },
  };
  sandboxWindow.parent = isEmbedded ? parentWindow : sandboxWindow;
  sandboxWindow.self = sandboxWindow;

  const doc = {
    body,
    documentElement: rootEl,
    head: {
      appendChild(script) {
        createdScript = script;
        head.appendChild(script);
        // Simulate theme renderer plugin loading asynchronously on next microtask
        Promise.resolve().then(() => {
          sandboxWindow.KYPoniTheme = {
            renderMessage(item) {
              const entry = makeEl(`msg-${item.id}`, {
                className: 'chat-entry',
                classes: ['chat-entry'],
              });
              entry.textContent = `${item.author.name}: ${item.rawText || item.message}`;
              entry.dataset.sampleId = item.id;
              return entry;
            },
            onLoad() {},
          };
          if (typeof script.onload === 'function') script.onload();
        });
      },
    },
    getElementById: (id) => elements.get(id) || null,
    createElement: (tag) => makeEl('', { tagName: String(tag).toUpperCase() }),
  };

  class FakeWS {
    constructor() {
      socket = this;
      Promise.resolve().then(() => {
        if (typeof this.onopen === 'function') this.onopen();
      });
    }
    send(raw) { wsSent.push(JSON.parse(raw)); }
    close() {}
  }

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    URLSearchParams,
    Date,
    setTimeout: (fn, ms) => timers.push({ fn, ms }),
    clearTimeout: () => {},
    setInterval: () => 1,
    clearInterval: () => {},
    WebSocket: FakeWS,
    fetch: async (url, reqOpts = {}) => {
      fetchCalls.push({ url: String(url), method: reqOpts.method || 'GET' });
      if (String(url).includes('/api/config')) {
        return { ok: true, json: async () => ({ ...DEFAULT_CONFIG, ...(opts.config || {}) }) };
      }
      return { ok: true, json: async () => ({}) };
    },
    window: sandboxWindow,
    document: doc,
  };
  sandbox.globalThis = sandbox;
  sandboxWindow.document = doc;

  const src = read('src/public/overlay.js');
  vm.runInNewContext(src, sandbox, { filename: 'overlay.js' });

  return {
    body,
    timers,
    receive: event => socket.onmessage({ data: JSON.stringify(event) }),
    canvas,
    flow,
    rootEl,
    parentWindow,
    parentMessages,
    windowListeners,
    wsSent,
    fetchCalls,
    createdScript: () => createdScript,
    setReducedMotion: reducedMotionCtrl.setReducedMotion,
    dispatchMessage(event) {
      (windowListeners.message || []).forEach(fn => fn(event));
    },
    flushMicrotasks: async () => {
      for (let i = 0; i < 6; i++) await Promise.resolve();
    },
  };
}

// ---------------------------------------------------------------------------
// Harness B: Dashboard VM (real dashboard.js with controllable iframe & matchMedia)
// ---------------------------------------------------------------------------

function loadDashboardVM(opts = {}) {
  const origin = opts.origin || 'http://127.0.0.1:19840';
  const reducedMotionCtrl = opts.noMatchMedia ? null : makeMatchMediaStub(Boolean(opts.reducedMotion));

  const fetchCalls = [];
  const postedToIframe = [];
  const windowListeners = {};
  const timeouts = [];
  let nextTimeoutId = 1;

  const iframeWindow = opts.noContentWindow ? null : {
    postMessage(data, targetOrigin) {
      postedToIframe.push({ data, targetOrigin });
    },
  };

  const selectTheme = makeEl('select-theme', {
    value: 'persona5',
    options: [
      { value: 'persona5', textContent: 'Persona 5 Phantom' },
      { value: 'persona3reload', textContent: 'Persona 3 Reload' },
      { value: 'classic', textContent: 'Clean Modern Minimal' },
    ],
  });
  const selectLayout = makeEl('select-layout', { value: 'vertical' });
  const selectFont = makeEl('select-font', {
    value: 'OptimaNova',
    options: [{ value: 'OptimaNova', textContent: 'Optima Nova' }],
  });
  const selectKeep = makeEl('select-keep', { value: '1' });
  const selectTransition = makeEl('select-transition', {
    value: 'pop',
    options: [
      { value: 'pop', textContent: 'Pop Up — Muncul dari sudut aktif' },
      { value: 'slide-x', textContent: 'Slide Menyamping' },
      { value: 'slide-y', textContent: 'Slide Vertikal' },
      { value: 'zoom', textContent: 'Zoom In' },
      { value: 'fade', textContent: 'Fade In' },
    ],
  });
  const inputScale = makeEl('input-scale', { value: '100' });
  const inputColor = makeEl('input-color', { value: '#ffffff' });
  const inputColorHex = makeEl('input-color-hex', { value: '#FFFFFF' });
  const inputFade = makeEl('input-fade', { value: '8' });
  const obsUrlInput = makeEl('obs-url', { value: `${origin}/overlay` });
  const previewFrame = makeEl('preview-frame', { src: '/overlay?preview=1&theme=persona5&layout=vertical' });
  previewFrame.contentWindow = iframeWindow;
  const btnCopyUrl = makeEl('btn-copy-url');
  const ytTargetInput = makeEl('yt-target', { value: '@MilkyPoni' });

  const btnTestTransition = makeEl('btn-test-transition', {
    tagName: 'BUTTON',
    textContent: 'Coba Transisi',
  });
  const transitionHelp = makeEl('transition-preview-help', {
    textContent: 'Hanya mengirim contoh ke Preview, tidak tampil di OBS.',
  });
  const transitionStatus = makeEl('transition-preview-status', { hidden: true });
  const transitionMotionNote = makeEl('transition-motion-note', { hidden: true });

  const elements = new Map([
    ['custom-message', makeEl('custom-message')],
    ['clear-preview', makeEl('clear-preview')],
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
    ['custom-message', makeEl('custom-message')],
    ['clear-preview', makeEl('clear-preview')],
  ]);

  if (!opts.minimalDom) {
    elements.set('btn-test-transition', btnTestTransition);
    elements.set('transition-preview-help', transitionHelp);
    elements.set('transition-preview-status', transitionStatus);
    elements.set('transition-motion-note', transitionMotionNote);
  }

  const sandboxWindow = {
    location: { origin, host: '127.0.0.1:19840', protocol: 'http:' },
    addEventListener(ev, fn) {
      if (!windowListeners[ev]) windowListeners[ev] = [];
      windowListeners[ev].push(fn);
    },
    removeEventListener() {},
  };
  if (reducedMotionCtrl) {
    sandboxWindow.matchMedia = reducedMotionCtrl.matchMedia;
  }

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    URL,
    URLSearchParams,
    setTimeout: (fn, ms) => {
      const id = nextTimeoutId++;
      timeouts.push({ id, fn, ms, cleared: false });
      return id;
    },
    clearTimeout: (id) => {
      const entry = timeouts.find(t => t.id === id);
      if (entry) entry.cleared = true;
    },
    setInterval: () => 1,
    clearInterval: () => {},
    confirm: () => true,
    alert: () => {},
    navigator: { clipboard: { writeText: async () => {} } },
    WebSocket: class { constructor() {} close() {} },
    fetch: async (url, reqOpts = {}) => {
      fetchCalls.push({ url: String(url), method: reqOpts.method || 'GET', body: reqOpts.body });
      if (String(url).includes('/api/config') && reqOpts.method === 'POST') {
        const body = JSON.parse(reqOpts.body);
        return { ok: true, json: async () => ({ status: 'ok', config: { ...DEFAULT_CONFIG, ...body } }) };
      }
      if (String(url).includes('/api/config')) {
        return { ok: true, json: async () => ({ ...DEFAULT_CONFIG }) };
      }
      if (String(url).includes('/api/themes')) {
        return {
          ok: true,
          json: async () => ({
            themes: [
              { id: 'persona5', name: 'Persona 5 Phantom', isBuiltIn: true, presets: { fontFamily: 'OptimaNova', fontSize: 16, textColor: '#FFFFFF' } },
              { id: 'persona3reload', name: 'Persona 3 Reload', isBuiltIn: true, presets: { fontFamily: 'Agane', fontSize: 16, textColor: '#FFFFFF', nameVariant: 'cyan' } },
              { id: 'classic', name: 'Clean Modern Minimal', isBuiltIn: true, presets: { fontFamily: 'Inter', fontSize: 16, textColor: '#FFFFFF' } },
            ],
          }),
        };
      }
      return { ok: true, json: async () => ({ themes: [] }) };
    },
    window: sandboxWindow,
    document: {
      getElementById: (id) => elements.get(id) || null,
      querySelectorAll: () => [],
      querySelector: () => null,
      createElement: (tag) => makeEl('', { tagName: String(tag).toUpperCase() }),
      addEventListener: () => {},
      execCommand: () => {},
    },
  };
  sandbox.globalThis = sandbox;
  sandboxWindow.document = sandbox.document;

  const src = read('src/public/dashboard.js');
  const cut = src.indexOf('// Startup Initialization');
  const scriptSrc = cut !== -1 ? src.slice(0, cut) : src;
  vm.runInNewContext(scriptSrc + `
    ;globalThis.__test = {
      updateOverlayParams,
      applyConfigToUI,
      setBootstrapping: (v) => { isBootstrapping = v; },
      setLastKnown: (c) => { lastKnownConfig = c; },
    };
  `, sandbox, { filename: 'dashboard.js' });

  return {
    sandbox,
    origin,
    selectTransition,
    previewFrame,
    iframeWindow,
    btnTestTransition,
    transitionHelp,
    transitionStatus,
    transitionMotionNote,
    postedToIframe,
    fetchCalls,
    timeouts,
    setReducedMotion: reducedMotionCtrl ? reducedMotionCtrl.setReducedMotion : () => {},
    dispatchWindowMessage(event) {
      (windowListeners.message || []).forEach(fn => fn(event));
    },
    runPendingTimeouts() {
      timeouts.filter(t => !t.cleared).forEach(t => {
        t.cleared = true;
        t.fn();
      });
    },
  };
}

// ===========================================================================
// 1. Markup, CSS & Reduced-Motion Contract
// ===========================================================================

console.log('\n🧪 KY-Poni Transition Preview QoL & Reduced-Motion Suite\n');

check('index.html memiliki tombol native "Coba Transisi" dekat #select-transition & teks Preview saja tanpa em dash', () => {
  const html = read('src/public/index.html');
  const selectIdx = html.indexOf('<select id="select-transition">');
  assert.notStrictEqual(selectIdx, -1, '#select-transition harus ada');
  const blockEnd = html.indexOf('<!-- Skala Overlay -->', selectIdx);
  assert.notStrictEqual(blockEnd, -1, 'blok Transisi Chat Masuk tidak ditemukan');
  const block = html.slice(selectIdx, blockEnd);

  assert.ok(/<button\s+type="button"[^>]*id="btn-test-transition"[^>]*>[\s\S]*?Coba Transisi[\s\S]*?<\/button>/.test(block),
    'tombol native <button type="button" id="btn-test-transition"> berlabel "Coba Transisi" harus berada di blok transisi');
  assert.ok(block.includes('id="transition-preview-help"'), 'help text Preview-only (#transition-preview-help) harus ada');
  assert.ok(/Preview/i.test(block) && /OBS/i.test(block), 'help text harus menjelaskan Preview saja dan bukan OBS');
  assert.ok(block.includes('id="transition-preview-status"') && /role="status"/.test(block),
    'status live region (#transition-preview-status) harus ada');
  assert.ok(block.includes('id="transition-motion-note"'), 'elemen catatan reduced-motion (#transition-motion-note) harus ada');

  // New help/status/note elements must not introduce em dashes (Antislop R-02)
  const helpMatch = block.match(/id="transition-preview-help"[^>]*>([\s\S]*?)<\/div>/);
  assert.ok(helpMatch && !helpMatch[1].includes('—') && !helpMatch[1].includes('&mdash;'),
    'help text baru tidak boleh memakai em dash');
});

check('dashboard.css mendefinisikan gaya tombol Coba Transisi, [hidden], dan :focus-visible tanpa override reduced-motion overlay', () => {
  const css = read('src/public/dashboard.css');
  assert.ok(css.includes('.transition-control-row'), 'layout baris kontrol transisi harus ada di dashboard.css');
  assert.ok(css.includes('.btn-test-transition'), 'gaya tombol .btn-test-transition harus ada');
  assert.ok(/\.btn-test-transition:focus-visible/.test(css), 'indikator :focus-visible pada tombol Coba Transisi wajib ada');
  assert.ok(/#transition-motion-note\[hidden\][\s\S]*?display:\s*none\s*!important/.test(css),
    '#transition-motion-note[hidden] harus memakai display: none !important');
  assert.ok(/#transition-preview-status\[hidden\][\s\S]*?display:\s*none\s*!important/.test(css),
    '#transition-preview-status[hidden] harus memakai display: none !important');

  // Verify reduced-motion fade fallback in overlay_transitions.css remains intact
  const transCss = read('src/public/overlay_transitions.css');
  assert.ok(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{[\s\S]*?animation-name:\s*kyp-enter-fade\s*!important/.test(transCss),
    'fallback reduced-motion fade di overlay_transitions.css wajib tetap utuh');
});

// ===========================================================================
// 2. Overlay Preview-Only Guarded Path
// ===========================================================================

(async () => {
  await checkAsync('Batal uji OBS tidak menyiarkan penanda', async () => {
    const h = loadDashboardVM();
    h.sandbox.confirm = () => false;
    h.sandbox.testObs({});
    assert.strictEqual(h.fetchCalls.filter(r => r.url === '/api/test-overlay').length, 0);
  });

  await checkAsync('Simulator: lima preset dan Enter hanya menuju iframe, draf aman sampai diterima', async () => {
    const h = loadDashboardVM();
    const preview = loadOverlayVM();
    await preview.flushMicrotasks();
    const reply = data => h.dispatchWindowMessage({ origin: h.origin, source: h.iframeWindow, data });
    reply({ type: 'KYP_PREVIEW_READY' });
    for (const preset of ['chat_ryuji', 'chat_morgana', 'chat_makoto', 'member_ann', 'superchat_50k']) {
      await h.sandbox.simulateEvent(preset);
    }
    const input = h.sandbox.document.getElementById('custom-message');
    input.value = '<img> & tes';
    input.dispatch('keydown', { key: 'Enter' });
    assert.strictEqual(h.fetchCalls.length, 0);
    assert.strictEqual(input.value, '<img> & tes');
    const samples = h.postedToIframe.filter(m => m.data.type === 'KYP_PREVIEW_SAMPLE');
    assert.strictEqual(samples.length, 6);
    assert.strictEqual(samples[4].data.item.superchat.amount, 'Rp 50.000');
    assert.strictEqual(samples[5].data.item.message, '&lt;img&gt; &amp; tes');
    for (const {data, targetOrigin} of samples) {
      assert.strictEqual(targetOrigin, h.origin);
      preview.dispatchMessage({ origin: h.origin, source: preview.parentWindow, data });
    }
    assert.strictEqual(preview.flow.children.length, 6);
    reply(preview.parentMessages.at(-1).data);
    assert.strictEqual(input.value, '');
    input.value = 'pertama';
    h.sandbox.simulateCustom();
    input.value = 'draf berikut';
    preview.dispatchMessage({ origin: h.origin, source: preview.parentWindow, data: h.postedToIframe.at(-1).data });
    reply(preview.parentMessages.at(-1).data);
    assert.strictEqual(input.value, 'draf berikut');
  });

  await checkAsync('Bersihkan hanya bekerja di iframe Studio dari induk yang sah', async () => {
    for (const embedded of [true, false]) {
      const h = loadOverlayVM({ search: embedded ? '?preview=1' : '', embedded });
      await h.flushMicrotasks();
      h.flow.replaceChildren = () => { h.flow.children.length = 0; };
      const chat = { type: 'CHAT_MESSAGE', data: { id: 'real', author: { name: 'A' }, message: 'Halo' } };
      h.receive(chat);
      const clear = { origin: 'http://127.0.0.1:19840', source: h.parentWindow, data: { type: 'KYP_PREVIEW_CLEAR' } };
      h.dispatchMessage({ ...clear, source: {} });
      assert.strictEqual(h.flow.children.length, 1);
      h.dispatchMessage(clear);
      assert.strictEqual(h.flow.children.length, embedded ? 0 : 1);
      h.receive(chat);
      assert.strictEqual(h.flow.children.length, embedded ? 1 : 2);
    }
  });

  await checkAsync('Uji OBS: TES hilang walau Tahan Chat aktif, pesan asli tetap utuh', async () => {
    const obs = loadOverlayVM({ search: '?keep=1&fade=0', embedded: false });
    const preview = loadOverlayVM();
    await Promise.all([obs.flushMicrotasks(), preview.flushMicrotasks()]);
    obs.receive({ type: 'CHAT_MESSAGE', data: { id: 'real', author: { name: 'A' }, message: 'Halo' } });
    const live = obs.flow.children[0];
    assert.ok(live);
    for (const page of [preview, obs]) page.receive({ type: 'OVERLAY_TEST' });
    assert.strictEqual(preview.body.children.length, 0);
    assert.match(obs.body.children[0]?.textContent || '', /TES/);
    assert.deepStrictEqual(obs.flow.children, [live]);
    obs.timers.filter(timer => timer.ms <= 5000).forEach(timer => timer.fn());
    assert.strictEqual(obs.body.children.length, 0);
    assert.deepStrictEqual(obs.flow.children, [live]);
  });

  await checkAsync('overlay.js: OBS polos (/overlay) TIDAK mendaftarkan bridge preview dan mengabaikan postMessage', async () => {
    const h = loadOverlayVM({ search: '', embedded: false });
    await h.flushMicrotasks();

    assert.strictEqual((h.windowListeners.message || []).length, 0,
      'OBS polos tidak boleh mendaftarkan listener message preview');
    h.dispatchMessage({
      origin: 'http://127.0.0.1:19840',
      source: h.parentWindow,
      data: { type: 'KYP_PREVIEW_TEST_TRANSITION', requestId: 1, transition: 'zoom' },
    });
    assert.strictEqual(h.flow.children.length, 0, 'OBS polos tidak boleh merender pesan contoh dari postMessage');
    assert.strictEqual(h.parentMessages.length, 0, 'OBS polos tidak boleh membalas pesan preview');
  });

  await checkAsync('overlay.js: /overlay?preview=1 top-level (bukan iframe) menolak injeksi preview', async () => {
    const h = loadOverlayVM({ search: '?preview=1&theme=persona5&trans=zoom', embedded: false });
    await h.flushMicrotasks();

    assert.strictEqual((h.windowListeners.message || []).length, 0,
      'preview top-level tanpa parent iframe tidak boleh membuka jalur postMessage');
    assert.strictEqual(h.flow.children.length, 0);
  });

  await checkAsync('overlay.js: embedded preview menolak origin asing & source bukan parent', async () => {
    const h = loadOverlayVM({ search: '?preview=1&theme=persona5&trans=pop', embedded: true });
    await h.flushMicrotasks();
    h.parentMessages.length = 0;

    // Wrong origin
    h.dispatchMessage({
      origin: 'https://evil.example',
      source: h.parentWindow,
      data: { type: 'KYP_PREVIEW_TEST_TRANSITION', requestId: 1, transition: 'slide-x' },
    });
    // Wrong source
    h.dispatchMessage({
      origin: 'http://127.0.0.1:19840',
      source: {},
      data: { type: 'KYP_PREVIEW_TEST_TRANSITION', requestId: 2, transition: 'slide-x' },
    });

    assert.strictEqual(h.flow.children.length, 0, 'pesan dari origin/source tak sah harus ditolak');
    assert.strictEqual(h.parentMessages.length, 0, 'tidak boleh membalas origin/source tak sah');
  });

  await checkAsync('overlay.js: embedded preview menyuntikkan pesan deterministik, tanpa WS/POST, ACK exact origin, bisa berulang', async () => {
    const h = loadOverlayVM({ search: '?preview=1&theme=persona5&pos=bottom-left&trans=slide-x', embedded: true, reducedMotion: false });
    await h.flushMicrotasks();

    const readyMsg = h.parentMessages.find(m => m.data && m.data.type === 'KYP_PREVIEW_READY');
    assert.ok(readyMsg, 'preview iframe harus mengumumkan KYP_PREVIEW_READY setelah plugin tema siap');
    assert.strictEqual(readyMsg.targetOrigin, 'http://127.0.0.1:19840', 'targetOrigin wajib exact origin, bukan *');
    assert.strictEqual(readyMsg.data.reducedMotion, false);

    const wsCountBefore = h.wsSent.length;
    const fetchCountBefore = h.fetchCalls.length;
    h.parentMessages.length = 0;

    // First click
    h.dispatchMessage({
      origin: 'http://127.0.0.1:19840',
      source: h.parentWindow,
      data: { type: 'KYP_PREVIEW_TEST_TRANSITION', requestId: 10, transition: 'zoom' },
    });

    assert.strictEqual(h.canvas.getAttribute('data-transition'), 'zoom', 'kanvas preview harus memakai transisi yang diminta');
    assert.strictEqual(h.flow.children.length, 1, 'satu pesan contoh harus masuk ke #chat-flow');
    assert.strictEqual(h.flow.children[0].classList.contains('kyp-entering'), true, 'pesan contoh harus memicu kelas kyp-entering');
    assert.strictEqual(h.wsSent.length, wsCountBefore, 'tidak boleh mengirim pesan WebSocket apa pun');
    assert.strictEqual(h.fetchCalls.length, fetchCountBefore, 'tidak boleh mengirim POST/fetch jaringan apa pun');

    const ack1 = h.parentMessages.find(m => m.data && m.data.type === 'KYP_PREVIEW_TRANSITION_RESULT');
    assert.ok(ack1, 'harus mengirim ACK KYP_PREVIEW_TRANSITION_RESULT');
    assert.strictEqual(ack1.targetOrigin, 'http://127.0.0.1:19840');
    assert.strictEqual(ack1.data.requestId, 10);
    assert.strictEqual(ack1.data.transition, 'zoom');
    assert.strictEqual(ack1.data.reducedMotion, false);

    // Second repeat click
    h.dispatchMessage({
      origin: 'http://127.0.0.1:19840',
      source: h.parentWindow,
      data: { type: 'KYP_PREVIEW_TEST_TRANSITION', requestId: 11, transition: 'zoom' },
    });
    assert.strictEqual(h.flow.children.length, 2, 'klik berulang harus menambah pesan contoh baru');
    assert.notStrictEqual(h.flow.children[0].id, h.flow.children[1].id, 'setiap contoh harus punya ID unik deterministik');
    assert.strictEqual(h.flow.children[1].classList.contains('kyp-entering'), true);

    // Live prefers-reduced-motion change inside preview iframe
    h.parentMessages.length = 0;
    h.setReducedMotion(true);
    const motionMsg = h.parentMessages.find(m => m.data && m.data.type === 'KYP_PREVIEW_MOTION_STATE');
    assert.ok(motionMsg, 'perubahan prefers-reduced-motion di preview harus melapor ke parent');
    assert.strictEqual(motionMsg.data.reducedMotion, true);
    assert.strictEqual(motionMsg.targetOrigin, 'http://127.0.0.1:19840');
  });

  // ===========================================================================
  // 3. Dashboard Interaction, Rapid Selection Race & Reduced-Motion Note
  // ===========================================================================

  await checkAsync('dashboard.js: klik Coba Transisi saat siap tidak me-reload iframe, 0 POST, dan boleh berulang', async () => {
    const h = loadDashboardVM({ reducedMotion: false });
    h.sandbox.__test.setLastKnown({ ...DEFAULT_CONFIG });
    h.sandbox.__test.setBootstrapping(false);
    h.sandbox.__test.updateOverlayParams();

    const initialSrc = h.previewFrame.src;
    assert.ok(initialSrc.includes('preview=1'), 'previewFrame.src harus terpasang');

    // Simulate iframe ready for current URL
    h.dispatchWindowMessage({
      origin: h.origin,
      source: h.iframeWindow,
      data: {
        type: 'KYP_PREVIEW_READY',
        transition: 'pop',
        pos: 'bottom-left',
        theme: 'persona5',
        reducedMotion: false,
        href: initialSrc,
      },
    });

    h.postedToIframe.length = 0;
    h.fetchCalls.length = 0;

    // Click 1
    h.btnTestTransition.click();
    assert.strictEqual(h.previewFrame.src, initialSrc, 'klik Coba Transisi tidak boleh me-reload seluruh iframe');
    assert.strictEqual(h.fetchCalls.length, 0, 'klik Coba Transisi tidak boleh memicu POST /api/simulate atau /api/config');
    const req1 = h.postedToIframe.find(m => m.data && m.data.type === 'KYP_PREVIEW_TEST_TRANSITION');
    assert.ok(req1, 'harus mengirim KYP_PREVIEW_TEST_TRANSITION ke iframe');
    assert.strictEqual(req1.targetOrigin, h.origin, 'targetOrigin wajib exact origin');
    assert.strictEqual(req1.data.transition, 'pop');

    // ACK 1
    h.dispatchWindowMessage({
      origin: h.origin,
      source: h.iframeWindow,
      data: {
        type: 'KYP_PREVIEW_TRANSITION_RESULT',
        requestId: req1.data.requestId,
        transition: 'pop',
        reducedMotion: false,
      },
    });
    assert.strictEqual(h.transitionStatus.hidden, false);
    assert.ok(/Preview saja/i.test(h.transitionStatus.textContent), 'status hasil harus menegaskan Preview saja');
    assert.ok(/Pop Up/i.test(h.transitionStatus.textContent), 'status hasil harus menyebut nama transisi terpilih');
    assert.ok(!h.transitionStatus.textContent.includes('—'), 'status tidak boleh memakai em dash');

    // Click 2 (repeat)
    h.postedToIframe.length = 0;
    h.btnTestTransition.click();
    const req2 = h.postedToIframe.find(m => m.data && m.data.type === 'KYP_PREVIEW_TEST_TRANSITION');
    assert.ok(req2 && req2.data.requestId !== req1.data.requestId, 'klik berulang harus mengirim request baru');
    assert.strictEqual(h.fetchCalls.length, 0, 'klik berulang tetap 0 request jaringan');
  });

  check('Bersihkan Preview membatalkan transisi yang sedang menunggu iframe', () => {
    const h = loadDashboardVM();
    h.selectTransition.dispatch('change');
    h.btnTestTransition.click();
    assert.ok(h.btnTestTransition.disabled);
    h.sandbox.document.getElementById('clear-preview').click();
    h.dispatchWindowMessage({ origin: h.origin, source: h.iframeWindow,
      data: { type: 'KYP_PREVIEW_READY', href: h.previewFrame.src } });
    assert.equal(h.btnTestTransition.disabled, false);
    assert.ok(!h.postedToIframe.some(m => m.data.type === 'KYP_PREVIEW_TEST_TRANSITION'));
  });

  await checkAsync('dashboard.js: ganti dropdown cepat + klik langsung mengantrekan pilihan terbaru & abaikan ready basi', async () => {
    const h = loadDashboardVM({ reducedMotion: false });
    h.sandbox.__test.setLastKnown({ ...DEFAULT_CONFIG });
    h.sandbox.__test.setBootstrapping(false);

    // Rapid selection 1: slide-x
    h.selectTransition.value = 'slide-x';
    h.selectTransition.dispatch('change');
    const slideXUrl = h.previewFrame.src;
    assert.ok(slideXUrl.includes('trans=slide-x'));

    // Click immediately while iframe is still reloading slide-x
    h.btnTestTransition.click();
    assert.strictEqual(h.btnTestTransition.disabled, true, 'tombol harus disabled saat menunggu Preview siap');
    assert.strictEqual(h.btnTestTransition.getAttribute('aria-busy'), 'true');
    assert.strictEqual(h.transitionStatus.hidden, false);

    // User rapidly changes dropdown again to zoom BEFORE slide-x finishes loading
    h.selectTransition.value = 'zoom';
    h.selectTransition.dispatch('change');
    const zoomUrl = h.previewFrame.src;
    assert.ok(zoomUrl.includes('trans=zoom'));

    h.postedToIframe.length = 0;

    // Stale KYP_PREVIEW_READY arrives for slide-x -> MUST BE IGNORED
    h.dispatchWindowMessage({
      origin: h.origin,
      source: h.iframeWindow,
      data: {
        type: 'KYP_PREVIEW_READY',
        transition: 'slide-x',
        reducedMotion: false,
        href: slideXUrl,
      },
    });
    assert.strictEqual(
      h.postedToIframe.filter(m => m.data && m.data.type === 'KYP_PREVIEW_TEST_TRANSITION').length,
      0,
      'ready basi dari slide-x tidak boleh memicu tes transisi basi'
    );

    // Latest KYP_PREVIEW_READY arrives for zoom -> dispatches zoom!
    h.dispatchWindowMessage({
      origin: h.origin,
      source: h.iframeWindow,
      data: {
        type: 'KYP_PREVIEW_READY',
        transition: 'zoom',
        reducedMotion: false,
        href: zoomUrl,
      },
    });
    const dispatched = h.postedToIframe.find(m => m.data && m.data.type === 'KYP_PREVIEW_TEST_TRANSITION');
    assert.ok(dispatched, 'ready terbaru untuk zoom harus memicu tes yang mengantre');
    assert.strictEqual(dispatched.data.transition, 'zoom', 'harus menguji pilihan terbaru (zoom), bukan slide-x');

    // ACK re-enables button
    h.dispatchWindowMessage({
      origin: h.origin,
      source: h.iframeWindow,
      data: {
        type: 'KYP_PREVIEW_TRANSITION_RESULT',
        requestId: dispatched.data.requestId,
        transition: 'zoom',
        reducedMotion: false,
      },
    });
    assert.strictEqual(h.btnTestTransition.disabled, false, 'tombol harus aktif kembali setelah ACK');
    assert.ok(/Zoom In/i.test(h.transitionStatus.textContent));
  });

  await checkAsync('dashboard.js: catatan reduced-motion merujuk Preview (bukan klaim mengamati OBS) & mendeteksi perubahan langsung', async () => {
    const h = loadDashboardVM({ reducedMotion: false });
    assert.strictEqual(h.transitionMotionNote.hidden, true, 'catatan motion tersembunyi saat no-preference');

    // Live OS/browser change to reduce (via matchMedia change)
    h.setReducedMotion(true);
    assert.strictEqual(h.transitionMotionNote.hidden, false, 'catatan motion harus tampil otomatis saat reduce aktif');
    const noteText = h.transitionMotionNote.textContent;
    assert.ok(/Preview/i.test(noteText), 'catatan harus secara eksplisit menyebut Preview');
    assert.ok(/prefers-reduced-motion/i.test(noteText), 'catatan harus menyebut prefers-reduced-motion');
    assert.ok(/Fade/i.test(noteText), 'catatan harus menjelaskan fallback Fade');
    assert.ok(!/OBS aktif dalam mode|OBS sedang memakai|terdeteksi di OBS/i.test(noteText),
      'catatan tidak boleh mengklaim telah mengamati kondisi OBS');
    assert.ok(!noteText.includes('—'), 'catatan motion tidak boleh memakai em dash');

    // Preview iframe reports reduced-motion false -> hides note
    h.dispatchWindowMessage({
      origin: h.origin,
      source: h.iframeWindow,
      data: { type: 'KYP_PREVIEW_MOTION_STATE', reducedMotion: false },
    });
    assert.strictEqual(h.transitionMotionNote.hidden, true, 'catatan motion harus sembunyi kembali saat Preview kembali normal');

    // Preview iframe reports reduced-motion true again
    h.dispatchWindowMessage({
      origin: h.origin,
      source: h.iframeWindow,
      data: { type: 'KYP_PREVIEW_MOTION_STATE', reducedMotion: true },
    });
    assert.strictEqual(h.transitionMotionNote.hidden, false);
  });

  await checkAsync('dashboard.js: tetap aman (null-safe) pada VM stub minimal tanpa elemen baru / matchMedia / contentWindow', async () => {
    const h = loadDashboardVM({ minimalDom: true, noMatchMedia: true, noContentWindow: true });
    h.sandbox.__test.setLastKnown({ ...DEFAULT_CONFIG });
    h.sandbox.__test.setBootstrapping(false);
    h.sandbox.__test.updateOverlayParams();
    assert.ok(h.previewFrame.src.includes('preview=1'));
  });

  console.log(`\n${'='.repeat(56)}`);
  console.log(`  ${pass}/${pass + fail} transition-preview checks passed`);
  if (fail > 0) {
    console.log(`  ❌ ${fail} FAILED`);
    failures.forEach(f => console.log(`     - ${f.name}: ${f.error}`));
    process.exit(1);
  }
  console.log('  ✅ Preview-only Coba Transisi & reduced-motion verified');
  console.log('='.repeat(56));
  process.exit(0);
})();
