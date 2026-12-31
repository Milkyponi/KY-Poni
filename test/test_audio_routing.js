const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { WebSocket } = require('ws');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

test('only one external overlay may sound, even with previews and reconnects', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ky-audio-'));
  process.env.KY_PONI_CONFIG_HOME = dir;
  const { server, wss, youtubeIngest } = require('../src/server');
  t.after(() => {
    for (const socket of wss.clients) socket.terminate();
    wss.close();
    server.close();
    fs.rmSync(dir, { recursive: true });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = '127.0.0.1:' + server.address().port;
  const post = (action, extra = {}) => fetch('http://' + host + '/api/live', {
    method:'POST', body: JSON.stringify({ action, ...extra })
  });
  const events = [];
  async function connect(name, preview) {
    const ws = new WebSocket('ws://' + host + '/ws');
    ws.on('message', data => events.push({ name, ...JSON.parse(data) }));
    await once(ws, 'open');
    ws.send(JSON.stringify({ type:'REGISTER_OVERLAY', preview, audio:true }));
    ws.ping();
    await once(ws, 'pong');
    return ws;
  }
  const preview = await connect('studio', true);
  const first = await connect('first', false);
  const second = await connect('second', false);
  const chat = id => youtubeIngest.emit('message', { id, rawText:id, author:{} });
  assert.equal((await post('audioTest', { role:'chat' })).status, 400);
  const testing = {role:'chat', confirmed:true};
  assert.equal((await post('audioTest', testing)).status, 200);
  chat('live');
  youtubeIngest.simulateMessage('chat');
  for (const [block, release] of [['mute','unmute'], ['hide','show'], ['pause','resume']]) {
    assert.equal((await post(block)).status, 200);
    chat(block);
    assert.equal((await post('audioTest', testing)).status, 409);
    await post(release);
  }
  first.close();
  await once(first,'close');
  chat('next');
  for (const socket of [preview, second]) {
    socket.ping();
    await once(socket,'pong');
  }
  assert.deepEqual(events.filter(e=>e.type==='AUDIO_TEST').map(e=>e.name), ['first']);
  assert.deepEqual(events.filter(e=>e.audible).map(e=>[e.name,e.data.id]), [['first','live'],['second','next']]);
});
