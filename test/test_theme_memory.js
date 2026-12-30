const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { ConfigManager } = require('../src/config_manager');
const { broadcastConfigUpdate } = require('../src/routes/config');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ky-memory-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return new ConfigManager(dir, { env: { KY_PONI_CONFIG_HOME: dir } });
}

const look = { fontFamily: 'Agane', fontSize: 20, textColor: '#AFFEEE', nameVariant: 'white' };

test('profil 1.5.2 dipertahankan dengan ID kanonik tanpa menulis saat boot', t => {
  const manager = fixture(t);
  const raw = JSON.stringify({ theme: 'undertale-box', ...look, scale: 145 });
  fs.writeFileSync(manager.configPath, raw);
  const current = manager.getConfig();
  assert.equal(current.rememberThemePreferences, true);
  assert.deepEqual(current.themePreferences, { undertale: look });
  assert.equal(fs.readFileSync(manager.configPath, 'utf8'), raw);
  manager.updateConfig({ theme: 'classic', rememberThemePreferences: false });
  assert.deepEqual(manager.getConfig().themePreferences, { undertale: look });
  assert.equal(manager.getConfig().rememberThemePreferences, false);
  assert.equal(manager.getConfig().scale, 145);
});

test('hanya empat field tampilan valid tersimpan dan memori tidak disiarkan ke OBS', t => {
  const manager = fixture(t);
  const config = manager.updateConfig({ themePreferences: {
    aceattorney: { ...look, target: 'hidden', scale: 200 },
    bogus: { fontSize: -2, fontFamily: 123, textColor: 'red', nameVariant: 'invalid' },
    ['__proto__']: look, '../escape': look,
  } });
  assert.deepEqual(manager.getConfig().themePreferences, { aceattorney: look });
  const { config: overlay } = broadcastConfigUpdate(config, () => {});
  assert.equal(overlay.themePreferences, undefined);
  assert.equal(overlay.rememberThemePreferences, undefined);
  assert.equal(overlay.fontSize, 16);
});

test('dua Studio mengubah tema yang berbeda tanpa saling menimpa', t => {
  const manager = fixture(t);
  manager.updateConfig({ themePreferences: { classic: look } });
  const second = manager.updateConfig({ themePreferences: { persona5: look } });
  assert.deepEqual(second.themePreferences, { classic: look, persona5: look });
  const reset = manager.updateConfig({ themePreferences: { persona5: null } });
  assert.deepEqual(reset.themePreferences, { classic: look });
  assert.deepEqual(manager.updateConfig({ clearThemePreferences: true }).themePreferences, {});
});
