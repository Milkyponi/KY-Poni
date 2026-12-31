const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const nodes = {};
function node(id) {
  return nodes[id] ||= { textContent: '', addEventListener(event, fn) { this[event] = fn; } };
}
const window = {};
let report;
const context = {
  document: { getElementById: node }, window,
  navigator: { clipboard: { async writeText(text) { report = text; } } },
  setTimeout() {}, clearTimeout() {},
};
node('header-version-badge').textContent = 'v1.6.0';
node('save-status').textContent = 'Tersimpan';
vm.runInNewContext(fs.readFileSync(require.resolve('../src/public/stream_check.js'), 'utf8'), context);
const check = window.streamCheck;
async function test() {
  check.update({ status: 'waiting', overlayCount: 0 });
  assert.match(node('check-youtube').textContent, /Menunggu/);
  assert.match(node('check-overlays').textContent, /Belum/);
  check.update({ status: 'connected', target: 'RAHASIA', liveId: 'idRAHASIA', error: 'RAHASIA',
    overlayCount: 2, lastMessageAt: Date.now() });
  assert.equal(node('connection-notice').textContent, '');
  assert.match(node('check-overlays').textContent, /2/);
  assert.match(node('check-last').textContent, /\d\d[:.]\d\d/);
  window.kyIntegrationState = {obs:{connected:true,scene:'RAHASIA'},desktop:{failed:['hide']},settings:{sceneSync:true}};
  await node('copy-diagnostics').click();
  assert.match(report,/OBS: terhubung/);
  assert.ok(report.includes('1.6.0') && !report.includes('RAHASIA'));
  console.log('[PASS] Checks show stream activity and copy only non-identifying diagnostics');
  check.update({ status: 'reconnecting' });
  check.update({ status: 'connecting' });
  check.update({ status: 'connected' });
  assert.match(node('connection-notice').textContent, /kembali/);
  check.offline();
  assert.match(node('check-server').textContent, /terputus/i);
  assert.doesNotMatch(node('check-overlays').textContent, /2/);
  check.update({ status: 'idle', lastMessageAt: null, overlayCount: 0 });
  assert.match(node('check-server').textContent, /Aktif/);
  assert.doesNotMatch(node('check-last').textContent, /\d/);
  console.log('[PASS] Recovery notice, stale data removal and local service recovery');
}
test();
