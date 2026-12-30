const assert = require('node:assert/strict');
const { once, EventEmitter } = require('node:events');
const { WebSocket } = require('ws');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

process.env.KY_PONI_CONFIG_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'ky-check-'));
const { server, wss, youtubeIngest: yt } = require('../src/server');

async function run() {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = '127.0.0.1:' + server.address().port;
  const status = async () => (await fetch('http://' + host + '/api/status')).json();
  async function connect() {
    const client = new WebSocket('ws://' + host + '/ws');
    const [msg] = await once(client, 'message');
    const initial = JSON.parse(msg);
    assert.equal(initial.data.overlayCount, (await status()).overlayCount);
    return client;
  }
  async function register(client, preview) {
    client.send(JSON.stringify({ type: 'REGISTER_OVERLAY', preview }));
    client.ping();
    await once(client, 'pong');
  }
  await connect();
  await register(await connect(), true);
  assert.equal((await status()).overlayCount, 0);
  const a = await connect();
  await register(a, false);
  await register(a, false);
  const b = await connect();
  await register(b, false);
  assert.equal((await status()).overlayCount, 2);
  await register(a, true);
  assert.equal((await status()).overlayCount, 1);
  b.close();
  await once(b, 'close');
  assert.equal((await status()).overlayCount, 0);
  console.log('[PASS] Status counts only external overlays, including re-registration and close');

  const chat = new EventEmitter();
  yt.setupListeners(chat);
  chat.emit('start', 'live-one');
  yt.simulateMessage();
  assert.equal((await status()).lastMessageAt, null);
  yt.standardizeChatItem = item => item;
  chat.emit('chat', { id: 'abc' });
  const stamp = (await status()).lastMessageAt;
  assert.ok(stamp > 0 && stamp <= Date.now());
  chat.emit('start', 'live-one');
  chat.emit('chat', { id: 'abc' });
  assert.equal((await status()).lastMessageAt, stamp);
  chat.emit('start', 'live-two');
  assert.equal((await status()).lastMessageAt, null);
  chat.emit('chat', { id: 'def' });
  yt.enterWaitingForLive('@demo', { kind: 'handle' });
  assert.equal((await status()).lastMessageAt, null);
  assert.equal((await status()).liveId, null);
  await yt.disconnect();
  assert.equal((await status()).lastMessageAt, null);
  console.log('[PASS] Last chat ignores samples and duplicates, resets on new stream or disconnect');
}
run().finally(() => {
  for (const client of wss.clients) client.terminate();
  wss.close();
  server.close();
  fs.rmSync(process.env.KY_PONI_CONFIG_HOME, { recursive: true });
});
