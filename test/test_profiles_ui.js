const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(require.resolve('../src/public/profiles_ui.js'), 'utf8');

function studio() {
  const nodes = {};
  const el = id => nodes[id] ??= {
    dataset: {}, classList: { add() {} }, replaceChildren(...children) { this.children = children; },
    addEventListener(type, fn) { this[type] = fn; },
  };
  const calls = [];
  const state = { profiles: ['Utama', 'A'], active: 'Utama', dirty: true, config: { theme: 'missing' } };
  const context = {
    document: { getElementById: el, querySelectorAll: () => [], createElement: () => ({}) },
    window: {}, confirm: () => true, AbortSignal,
    fetch: async (url, opts) => {
      assert.equal(url, '/api/profiles');
      if (opts?.body) {
        const { action, name } = JSON.parse(opts.body);
        calls.push([action, name]);
        if (name) state.active = name;
      }
      return { ok: true, json: async () => state };
    },
  };
  vm.runInNewContext(source, context);
  const bridge = {
    flush: async () => { calls.push('flush'); return true; },
    apply: async () => calls.push('apply'),
    hasTheme: () => false,
    canUndo: () => false,
  };
  const ui = context.window.mountProfiles(bridge);
  return { el, calls, ui, bridge };
}

test('aktivasi menunggu autosave, tema hilang dan status perubahan terlihat', async () => {
  const { el, calls, ui } = studio();
  await ui.refresh();
  assert.match(el('profile-warning').textContent, /missing/);
  assert.match(el('profile-status').textContent, /belum/i);
  el('profile-select').value = 'A';
  await el('profile-select').change();
  assert.deepEqual(calls, ['flush', ['activate', 'A'], 'apply']);
});

test('gagal simpan membatalkan aktivasi dan mengembalikan pemilih', async () => {
  const { el, calls, ui, bridge } = studio();
  await ui.refresh();
  bridge.flush = async () => false;
  el('profile-select').value = 'A';
  await el('profile-select').change();
  assert.deepEqual(calls, []);
  assert.equal(el('profile-select').value, 'Utama');
});

test('berkas JSON rusak ditolak sebelum dikirim', async () => {
  const { el, calls, ui } = studio();
  await ui.refresh();
  const picker = el('profile-file');
  for (const text of ['{', 'null', '{}', '{"version":9,"kind":"backup"}']) {
    picker.files = [{ size: text.length, text: async () => text }];
    await picker.change();
    assert.match(el('backup-status').textContent, /JSON|format/i);
  }
  assert.deepEqual(calls, []);
});

test('perubahan tertunda dapat langsung disimpan ke profil', async () => {
  const { el, calls, ui } = studio();
  await ui.refresh();
  ui.pending();
  assert.equal(el('profile-save').disabled, false);
  await el('profile-save').click();
  assert.deepEqual(calls, ['flush', ['save', undefined], 'apply']);
});

test('urungkan hanya memulihkan kolom tampilan yang berubah', () => {
  const dashboard = fs.readFileSync(require.resolve('../src/public/dashboard.js'), 'utf8');
  const context = {};
  vm.runInNewContext(dashboard.slice(dashboard.indexOf('function rememberEdit('),
    dashboard.indexOf('async function applyProfile(')), context);
  context.rememberEdit(
    { target: '@lama', filters: {}, scale: 120, themePreferences: { classic: { fontSize: 17 } } },
    { target: '@baru', filters: { blockLinks: true }, scale: 130, themePreferences: { classic: { fontSize: 17 }, other: { fontSize: 26 } } }
  );
  assert.deepEqual(JSON.parse(JSON.stringify(context.undoPatch)), { scale: 120, themePreferences: { other: null } });
});
