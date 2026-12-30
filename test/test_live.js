const assert = require('node:assert/strict');
const { once } = require('node:events');
const { WebSocket } = require('ws');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { ChatFilter, sanitizeFilters } = require('../src/chat_filter');
const { LiveSession } = require('../src/live_session');

const item = (rawText, name = '@Rin', badges = []) =>
  ({ rawText, author: { name, badges: badges.map(type => ({ type })) } });

const filters = {
  blockedWords: [' spam ', 'SPAM'], blockedUsers: ['Bot'], blockLinks: true,
  emojiLimit: 1, duplicateSeconds: 5,
};
assert.deepEqual(sanitizeFilters(filters).blockedWords, ['spam']);
assert.equal(sanitizeFilters({ duplicateSeconds: 400 }).duplicateSeconds, 300);
assert.equal(sanitizeFilters(null).emojiLimit, 0);
const f = new ChatFilter(filters);
assert.equal(f.check(item('SPAM!')), 'word');
assert.equal(f.check(item('hi', '@bot')), 'user');
assert.equal(f.check(item('hi', 'robot')), null);
assert.equal(f.check(item('lihat contoh.com/abc')), 'link');
assert.equal(f.check(item('👨‍👩‍👧‍👦')), null);
assert.equal(f.check(item('😂😂')), 'emoji');
assert.equal(f.check({ ...item(':a::b:'), message: '<img class="chat-emote"><img class="chat-emote">' }), 'emoji');
for (const role of ['owner', 'mod']) assert.equal(f.check(item('spam', 'X', [role])), null);
assert.equal(f.check(item('spam', 'X', ['member'])), 'word');
assert.equal(new ChatFilter({ ...filters, exemptMember: true }).check(item('spam', 'X', ['member'])), null);
assert.equal(f.check(item('hello'), 1000), null);
assert.equal(f.check(item(' HELLO '), 2000), 'duplicate');
assert.equal(f.check(item('hello', 'other'), 2000), null);
assert.equal(f.check(item('hello'), 6000), null);

const session = new LiveSession(filters);
session.status('connected', 'a', 1000);
session.receive(item('spam'));
session.status('reconnecting', 'a', 2000);
assert.equal(session.snapshot().reconnects, 0);
session.status('connecting', null, 2100);
session.status('error', null, 2400);
session.status('reconnecting', null, 2500);
session.status('connecting', null, 2800);
session.status('connected', 'a', 3000);
assert.equal(session.snapshot(4000).elapsed, 3);
assert.equal(session.snapshot().reconnects, 1);
assert.equal(session.snapshot().filtered, 1);
session.status('idle', null, 5000);
assert.equal(session.snapshot(10000).elapsed, 4);
session.status('connected', 'b', 12000);
assert.equal(session.snapshot().received, 0);

process.env.KY_PONI_CONFIG_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'kyp-live-'));
const { server, wss, youtubeIngest } = require('../src/server');
async function run() {
  const member = youtubeIngest.standardizeChatItem({
    author: { name: 'Rin' }, isMembership: true, message: [{ text: 'spam' }],
  });
  assert.equal(member.type, 'chat');
  assert.equal(new ChatFilter({ ...filters, exemptMember: true }).check(member), null);
  const emote = { url: 'https://example.org/emoji', emojiText: '😊' };
  const asChat = message => youtubeIngest.standardizeChatItem({ author: { name: 'Rin' }, message });
  assert.equal(f.check(asChat([emote])), null);
  assert.equal(f.check(asChat([emote, { text: '😅' }])), 'emoji');
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const host = '127.0.0.1:' + server.address().port;
  async function api(body, route = 'live', expected = 200) {
    const res = await fetch('http://' + host + '/api/' + route, body && {
      method: 'POST', body: JSON.stringify(body),
    });
    assert.equal(res.status, expected);
    return res.json();
  }
  await api({ action: 'unknown' }, 'live', 400);
  await api({ filters }, 'config');
  await api({ action: 'hide' });
  const client = new WebSocket('ws://' + host + '/ws');
  assert.equal(JSON.parse((await once(client, 'message'))[0]).data.hidden, true);
  const events = [];
  client.on('message', data => events.push(JSON.parse(data)));
  client.send(JSON.stringify({ type: 'REGISTER_OVERLAY', preview: false }));
  assert.equal((await api({ action: 'show' })).hidden, false);
  const test = { action: 'test', text: 'ok', author: 'Rin' };
  assert.deepEqual(await api({ ...test, text: 'spam' }), { filtered: true, reason: 'word' });
  assert.equal((await api(test)).filtered, false);
  assert.equal((await api()).received, 0);
  youtubeIngest.emit('message', { ...item('ok'), author: { name: 'Rin', channelId: 'UC123' }, type: 'superchat' });
  assert.equal((await api(test)).reason, 'duplicate');
  youtubeIngest.emit('message', item('spam'));
  await api({ action: 'pause' });
  youtubeIngest.emit('message', item('skip'));
  await api({ action: 'resume' });
  youtubeIngest.emit('message', { ...item('welcome'), type: 'membership' });
  const stats = await api({ action: 'clear' });
  assert.equal(stats.received, 4);
  assert.equal(stats.displayed, 2);
  assert.equal(stats.filtered, 1);
  assert.equal(stats.superChats, 1);
  assert.equal(stats.memberships, 1);
  client.ping();
  await once(client, 'pong');
  assert.deepEqual(events.filter(e => e.type === 'CHAT_MESSAGE').map(e => e.data.rawText), ['ok', 'welcome']);
  assert.ok(events.some(e => e.type === 'OVERLAY_CLEAR'));
  console.log('[PASS] Local filters, live controls, stats and external overlay events');
}
run().finally(() => {
  for (const client of wss.clients) client.terminate();
  wss.close();
  server.close();
  fs.rmSync(process.env.KY_PONI_CONFIG_HOME, { recursive: true });
});
