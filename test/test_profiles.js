const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const test = require('node:test');
const { ConfigManager } = require('../src/config_manager');
const { handleConfigRoutes } = require('../src/routes/config');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ky-profiles-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const events = [];
  async function call(body, status = 200, url = '/api/profiles') {
    const req = Readable.from(body ? [JSON.stringify(body)] : []);
    req.method = body ? 'POST' : 'GET';
    let result;
    const res = {
      writeHead(code) { assert.equal(code, status); },
      end(value) { result = JSON.parse(value); },
    };
    const configManager = new ConfigManager(dir, { env: { KY_PONI_CONFIG_HOME: dir } });
    assert.ok(await handleConfigRoutes(req, res, url, { configManager, broadcast: e => events.push(e) }));
    return result;
  }
  return { call, events, edit: body => call(body, 200, '/api/config') };
}

test('profil bertahan setelah restart dan terpisah dari identitas, filter, serta perubahan sementara', async t => {
  const { call, edit, events } = fixture(t);
  const initial = await call();
  assert.equal(initial.dirty, false);
  await call({ action: 'delete' }, 400);
  await edit({ theme: 'classic', layout: 'horizontal', fontSize: 24, scale: 150, profiles: [] });
  assert.equal((await call()).dirty, true);
  const saved = await call({ action: 'create', name: 'Game' });
  assert.equal(saved.active, 'Game');
  assert.equal(saved.dirty, false);
  await call({ action: 'rename', name: 'game 2' });
  await call({ action: 'duplicate', name: 'GAME 2' }, 400);
  await call({ action: 'duplicate', name: 'Talk' });
  const layout = await call({ action: 'resetLayout' });
  assert.equal(layout.config.scale, 100);
  assert.equal(layout.config.fontSize, 24);
  assert.equal((await call({ action: 'resetText' })).config.fontSize, 16);
  await call({ action: 'save' });
  await edit({ target: '@Test', filters: { blockLinks: true }, theme: 'persona5' });
  const restored = await call({ action: 'activate', name: 'game 2' });
  assert.equal(restored.config.theme, 'classic');
  assert.equal(restored.config.layout, 'horizontal');
  assert.equal(restored.config.filters.blockLinks, true);
  assert.equal(restored.config.target, '@Test');
  assert.equal(restored.dirty, false);
  assert.deepEqual((await call({ action: 'delete' })).profiles, [initial.active, 'Talk']);
  for (const event of events) {
    assert.equal(event.config.filters, undefined);
    assert.equal(event.config.profiles, undefined);
    assert.equal(event.config.target, undefined);
  }
});

test('impor tervalidasi, tidak menyentuh kanal dan dapat dibatalkan setelah restart', async t => {
  const { call, edit } = fixture(t);
  await edit({ target: '@Private', channelProfile: { title: 'Private' }, filters: { blockedUsers: ['abc'] } });
  await call({ action: 'create', name: 'Test' });
  const { data } = await call({ action: 'export' });
  assert.doesNotMatch(JSON.stringify(data), /Private|channelProfile|target/);
  const { data: profile } = await call({ action: 'exportProfile' });
  assert.doesNotMatch(JSON.stringify(profile), /Private|filters/);
  await edit({ target: '@New', scale: 134, filters: { blockLinks: true } });
  const before = await call();
  for (const bad of [{}, { ...data, version: 999 }, { ...data, config: { ...data.config, scale: -10 } },
    { ...data, config: { ...data.config, target: '@Fake' } }]) {
    await call({ action: 'import', data: bad }, 400);
    assert.deepEqual(await call(), before);
  }
  const imported = await call({ action: 'import', data });
  assert.deepEqual(imported.config.filters.blockedUsers, ['abc']);
  assert.equal(imported.config.target, '@New');
  assert.ok(imported.canRestore);
  assert.deepEqual((await call({ action: 'restore' })).config, before.config);
  const single = await call({ action: 'import', data: profile });
  assert.equal(single.active, 'Test (2)');
  assert.deepEqual(single.config.filters, before.config.filters);
  assert.deepEqual((await call({ action: 'restore' })).profiles, before.profiles);
});

test('impor terlalu besar tidak mengganti cadangan yang masih dapat dipulihkan', async t => {
  const { call, edit } = fixture(t);
  const { data } = await call({ action: 'export' });
  await edit({ scale: 145 });
  await call({ action: 'import', data });
  const look = data.profiles.items[0].look;
  const items = Array.from({ length: 800 }, (_, i) => ({ name: 'Siaran ' + i, look }));
  data.profiles = { active: items[0].name, items };
  const result = await call({ action: 'import', data }, 400);
  assert.match(result.error, /256 KB/);
  assert.equal((await call()).config.scale, 100);
  assert.equal((await call({ action: 'restore' })).config.scale, 145);
});

test('old Studio cannot delete or replace the profile selected elsewhere', async t => {
  const {call} = fixture(t);
  await call({action:'create', name:'Live'});
  for (const action of ['delete', 'save', 'rename']) {
    await call({action, expectedActive:'Utama', name:'Other'}, 400);
  }
  assert.equal((await call()).active, 'Live');
});

test('import preserves multibyte names across HTTP chunks', async () => {
  const {parseJsonBody} = require('../src/routes/helpers');
  const data = Buffer.from('{"name":"🌙"}');
  const name = await parseJsonBody(Readable.from([data.subarray(0,11), data.subarray(11)]));
  assert.equal(name.name, '🌙');
});
