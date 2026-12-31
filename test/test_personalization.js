const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const test = require('node:test');
const { ConfigManager } = require('../src/config_manager');
const { handleConfigRoutes } = require('../src/routes/config');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ky-personal-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const manager = new ConfigManager(dir, { env: { KY_PONI_CONFIG_HOME: dir } });
  const events = [];
  async function call(endpoint, body, status = 200) {
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    req.method = body ? 'POST' : 'GET';
    let code, result;
    const res = {
      writeHead(value) { code = value; },
      end(value) { result = Buffer.isBuffer(value) ? value : JSON.parse(value); },
    };
    assert.ok(await handleConfigRoutes(req, res, '/api/' + endpoint, {
      configManager: manager, broadcast: event => events.push(event),
    }));
    assert.equal(code, status, result?.error || endpoint);
    return result;
  }
  return { manager, events, call };
}

function wav(seconds = 1) {
  const size = 8000 * seconds;
  const buf = Buffer.alloc(44 + size);
  buf.write('RIFF');
  buf.writeUInt32LE(36 + size, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(8000, 24);
  buf.writeUInt32LE(8000, 28);
  buf.writeUInt16LE(1, 32);
  buf.writeUInt16LE(8, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(size, 40);
  return buf;
}

test('1.7 saved profiles and backups gain safe defaults and restore independently', async t => {
  const { manager, call, events } = fixture(t);
  const { data } = await call('profiles', { action: 'export' });
  data.version = 1;
  for (const value of [data.config, data.profiles.items[0].look]) {
    delete value.audio;
    delete value.appearance;
  }
  fs.writeFileSync(manager.configPath, JSON.stringify({ ...data.config, profiles: data.profiles }));
  const original = await call('profiles');
  assert.equal(original.config.audio?.enabled, false);
  assert.equal(original.dirty, false);
  await call('config', { audio: { enabled: true, events: { chat: { volume: 0 } } },
    appearance: { opacity: 12, colors: { owner: '#ff0055' } } });
  await call('config', { audio: { volume: 999 }, appearance: { colors: { owner: 'url(x)' } } });
  assert.equal(events.at(-1).config.audio.enabled, true);
  assert.equal(events.at(-1).config.appearance.colors.owner, '#ff0055');
  await call('profiles', { action: 'create', name: 'Live' });
  await call('profiles', { action: 'activate', name: 'Utama' });
  assert.equal((await call('config')).appearance.opacity, 100);
  await call('profiles', { action: 'activate', name: 'Live' });
  assert.equal((await call('profiles', { action: 'import', data })).config.audio.enabled, false);
  const restored = await call('profiles', { action: 'restore' });
  assert.equal(restored.config.audio.events.chat.volume, 0);
  assert.equal(restored.config.appearance.opacity, 12);
});

test('rejects malformed nested config without changing current settings', async t => {
  const { call } = fixture(t);
  const initial = await call('profiles');
  const { data } = await call('profiles', { action: 'exportProfile' });
  assert.equal(data.version, 2);
  for (const change of [
    look => { look.audio.events.mod.sound = '../file'; },
    look => { look.appearance.colors.chat = '#ff'; },
    look => { look.appearance.speed = 301; },
    look => { delete look.audio; },
    look => { look.audio.foo = true; },
  ]) {
    const bad = structuredClone(data);
    change(bad.profile.look);
    await call('profiles', { action: 'import', data: bad }, 400);
    assert.deepEqual(await call('profiles'), initial);
  }
});

test('local sound API validates bytes and restores only authenticated assets on opt-in', async t => {
  const { call } = fixture(t);
  const upload = { name: 'tone.wav', base64: wav().toString('base64') };
  for (const bad of [{ name: '../tone.wav' }, { name: 'bad.mp3' }, { base64: 'AAAA' },
    { base64: wav().subarray(0, 100).toString('base64') }, { base64: wav(11).toString('base64') }, { base64: Buffer.alloc(5242881).toString('base64') }]) {
    await call('sounds', { ...upload, ...bad }, 400);
  }
  assert.deepEqual((await call('sounds')).sounds, []);
  const sound = await call('sounds', upload);
  assert.match(sound.id, /^[a-f0-9]{64}$/);
  assert.deepEqual((await call('sounds')).sounds, [sound]);
  await call('config', { audio: { events: { mod: { sound: sound.id } } } });
  await call('profiles', { action: 'save' });
  assert.equal((await call('profiles', { action: 'export' })).data.sounds, undefined);
  const { data } = await call('profiles', { action: 'exportProfile', includeSounds: true });
  assert.deepEqual(data.sounds, [{ ...upload, id: sound.id }]);
  await call('sounds/delete', { id: '../config.json' }, 400);
  await call('sounds/delete', sound);
  await call('sounds/' + sound.id, null, 404);
  const bad = structuredClone(data);
  bad.sounds[0].base64 = wav(2).toString('base64');
  await call('profiles', { action: 'import', data: bad }, 400);
  assert.deepEqual((await call('sounds')).sounds, []);
  await call('profiles', { action: 'import', data });
  assert.deepEqual(await call('sounds/' + sound.id), wav());
});

test('large v1.7 profile collection remains writable after migration', async t => {
  const {manager, call} = fixture(t);
  const config = manager.getConfig(true);
  const look = config.profiles.items[0].look;
  delete look.audio;
  delete look.appearance;
  config.profiles.items = Array.from({length: 160}, (_,i) => ({name:'Live '+i, look}));
  config.profiles.active = 'Live 0';
  manager.writeAtomic(config);
  await call('profiles',{action:'activate',name:'Live 159'});
  assert.equal((await call('profiles')).active, 'Live 159');
});
