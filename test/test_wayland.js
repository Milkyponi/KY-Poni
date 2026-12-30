const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { eligible, watchStartup, relaunchOptions } = require('../src/wayland');

const env = { XDG_SESSION_TYPE: 'wayland', WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' };
assert(eligible('linux', env, []));
for (const platform of ['darwin', 'win32']) assert(!eligible(platform, env, []));
for (const key of ['DISPLAY', 'WAYLAND_DISPLAY']) assert(!eligible('linux', { ...env, [key]: '' }, []));
for (const flag of ['--ozone-platform=x11', '--ozone-platform=wayland', '--disable-gpu']) {
  assert(!eligible('linux', env, [flag]));
}
assert(!eligible('linux', { ...env, XDG_SESSION_TYPE: 'x11' }, []));
console.log('[PASS] Automatic detection respects platform, display availability and user flags');

const options = relaunchOptions(['/mounted/app', '--lang=id'], '/home/demo/KY Poni.AppImage');
assert.equal(options.execPath, '/home/demo/KY Poni.AppImage');
assert.deepEqual(options.args, ['--lang=id', '--ozone-platform=x11']);
assert(!eligible('linux', env, options.args));
console.log('[PASS] Relaunch keeps AppImage and arguments, cannot loop');

(async () => {
  for (const count of [0, 1, 2, 3]) {
    const app = new EventEmitter();
    const win = new EventEmitter();
    const ready = watchStartup(app, win, 10, 60);
    const gone = (type, reason) => app.emit('child-process-gone', {}, { type, reason });
    gone('Utility', 'crashed');
    gone('GPU', 'clean-exit');
    for (let i = 0; i < count; i++) gone('GPU', 'crashed');
    if (count) win.emit('ready-to-show');
    assert.equal(await ready, count >= 2);
    assert.equal(app.listenerCount('child-process-gone'), 0);
    assert.equal(win.listenerCount('ready-to-show'), 0);
    assert.equal(gone('GPU', 'crashed'), false);
  }
  for (const beforeFrame of [true, false]) {
    const app = new EventEmitter();
    const win = new EventEmitter();
    const crash = () => app.emit('child-process-gone', {}, { type: 'GPU', reason: 'crashed' });
    const ready = watchStartup(app, win, 10, 100);
    if (beforeFrame) crash();
    win.emit('ready-to-show');
    if (!beforeFrame) crash();
    setTimeout(crash, 30);
    assert.equal(await ready, true, 'first crash must cancel the short healthy path');
  }
  console.log('[PASS] A single crash on either side of the first frame extends observation');
  console.log('[PASS] Two startup crashes required, no restart after startup or timeout');
})();

// Reproduce the delayed GPU exits seen on Wayland. A ready frame alone
// doesn't mean the GPU process has survived initialization.
async function delayedCrashes() {
  const app = new EventEmitter();
  const win = new EventEmitter();
  const crash = () => app.emit('child-process-gone', {}, { type: 'GPU', reason: 'crashed' });
  const ready = watchStartup(app, win);
  win.emit('ready-to-show');
  const first = setTimeout(crash, 802);
  const second = setTimeout(crash, 2038);
  try {
    assert.equal(await ready, true, 'missed delayed GPU failures after the first frame');
    assert.equal(crash(), false, 'no crash monitor may outlive startup');
    console.log('[PASS] Delayed Wayland GPU exits after ready-to-show activate fallback');
  } finally {
    clearTimeout(first);
    clearTimeout(second);
  }
}
delayedCrashes();
