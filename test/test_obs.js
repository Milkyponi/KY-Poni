const { test } = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { validateHost } = require('../src/obs');
const { fixture, overlayUrl } = require('./obs_fixture');

test('only local or private address literals and localhost can receive identification', () => {
  for (const host of ['localhost', '::1', '127.0.0.1', '192.168.1.2', '10.0.0.1', '172.31.0.4']) assert.ok(validateHost(host));
  for (const host of ['evil', 'localhost@evil', '172.32.0.1', '8.8.8.8', '10.0.0.1/x', '127.1']) assert.ok(!validateHost(host));
});

test('temporary probes authenticate without changing the dashboard or leaking credentials', async t => {
  const { client, options } = await fixture(t);
  assert.equal(await client.test(options), true);
  await assert.rejects(client.test({ ...options, password: 'private' }), e => !e.message.includes('private'));
  assert.equal(client.snapshot().connected, false);
});

test('setup reuses sources across scenes and leaves existing transforms alone', async t => {
  const { client, options, writes, sources } = await fixture(t);
  await client.connect(options);
  assert.equal(client.snapshot().source, null);
  await client.setup({ scene: 'A', name: 'Chat', position: 'bottom-right' });
  assert.deepEqual(writes.map(w => w[0]), ['CreateInput', 'SetSceneItemTransform']);
  assert.equal(sources.Chat.url, overlayUrl);
  assert.equal(sources.Chat.width, 1000);
  assert.equal(sources.Chat.height, 1000);
  assert.equal(writes[1][1].sceneItemTransform.positionX, 920);
  assert.equal(writes[1][1].sceneItemTransform.positionY, 80);
  await client.setup({ scene: 'A', name: 'Chat', position: 'center' });
  await client.setup({ scene: 'B', name: 'Other' });
  assert.deepEqual(writes.slice(2).map(w => w[0]), ['CreateSceneItem', 'SetSceneItemTransform']);
  assert.equal(writes[2][1].sourceName, 'Chat');
});

test('repair requires explicit consent and preserves hidden state and CSS', async t => {
  const { client, options, writes, sources, scenes } = await fixture(t);
  sources.Chat = { url: 'http://localhost/old', width: 400, css: 'body{}' };
  scenes.A.push({ sourceName: 'Chat', sceneItemEnabled: false, sceneItemId: 9 });
  await client.connect({ ...options, name: 'Chat' });
  assert.equal(client.snapshot().urlOk, false);
  await assert.rejects(client.setup({ scene: 'A', name: 'Chat' }));
  assert.equal(writes.length, 0);
  const state = await client.setup({ scene: 'A', name: 'Chat', repair: true });
  assert.equal(state.visible, false);
  assert.ok(state.urlOk && state.sizeOk);
  assert.deepEqual(writes.map(w => w[0]), ['SetInputSettings']);
  assert.equal(writes[0][1].overlay, true);
  assert.equal(sources.Chat.css, 'body{}');
});

test('changes follow Program, active outputs, source visibility and mute', { timeout: 4000 }, async t => {
  const obs = await fixture(t);
  obs.sources.Custom = { url: overlayUrl, width: 1000, height: 1000 };
  obs.scenes.B.push({ sourceName: 'Custom', sceneItemEnabled: true });
  await obs.client.connect(obs.options);
  obs.program = 'B';
  obs.mute = obs.live = obs.record = true;
  const change = once(obs.client, 'change');
  for (const event of ['CurrentProgramSceneChanged', 'StreamStateChanged', 'RecordStateChanged', 'InputMuteStateChanged']) obs.event(event);
  const [state] = await change;
  assert.equal(state.scene, 'B');
  assert.equal(state.source, 'Custom');
  assert.ok(state.muted && state.visible && state.streaming && state.recording);
  assert.deepEqual(obs.writes, []);
});

test('reconnect restores status after transport loss', { timeout: 5000 }, async t => {
  const obs = await fixture(t);
  await obs.client.connect({ ...obs.options, reconnect: true });
  obs.drop();
  do { await once(obs.client, 'change'); } while (obs.client.snapshot().scene !== 'A');
  obs.client.disconnect();
  assert.equal(obs.client.snapshot().streaming, null);
});

test('only ExitStarted announces a deliberate shutdown', { timeout: 2000 }, async t => {
  const obs = await fixture(t);
  await obs.client.connect(obs.options);
  const exit = once(obs.client, 'exit');
  obs.event('ExitStarted');
  await exit;
});

test('disconnect during debounce cannot disable subsequent events', { timeout: 2500 }, async t => {
  const obs = await fixture(t);
  await obs.client.connect(obs.options);
  obs.event('StreamStateChanged');
  await new Promise(resolve => setTimeout(resolve, 20));
  await obs.client.connect(obs.options);
  const update = once(obs.client, 'change');
  obs.live = true;
  obs.event('StreamStateChanged');
  const [state] = await update;
  assert.equal(state.streaming, true);
});

test('changing reconnect policy cancels pending retries',async t=>{
  const obs=await fixture(t);
  await obs.client.connect({...obs.options,reconnect:true});
  const dropped=once(obs.client,'change');
  obs.drop();
  await dropped;
  obs.client.setReconnect(false);
  await new Promise(resolve=>setTimeout(resolve,1150));
  assert.equal(obs.client.snapshot().connected,false);
});
