const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, spawn } = require('node:child_process');

function eligible(platform, env, args) {
  return platform === 'linux' && !!env.WAYLAND_DISPLAY && !!env.DISPLAY &&
    (!env.XDG_SESSION_TYPE || env.XDG_SESSION_TYPE === 'wayland') &&
    !args.some(arg => /^--(ozone-platform|disable-gpu)(=|$)/.test(arg));
}

function relaunchOptions(argv, appImage) {
  return { execPath: appImage || argv[0], args: [...argv.slice(1), '--ozone-platform=x11'] };
}

// Only observe the first hidden frame. Never restart a running broadcaster.
function watchStartup(app, win, grace = 2000, timeout = 5000) {
  return new Promise(resolve => {
    let crashes = 0;
    let quiet;
    const deadline = setTimeout(() => finish(false), timeout);
    function finish(failed) {
      clearTimeout(deadline);
      clearTimeout(quiet);
      app.off('child-process-gone', onExit);
      win.off('ready-to-show', onFrame);
      resolve(failed);
    }
    function onFrame() {
      // A frame can paint before Chromium reports its first GPU crash.
      // Once a crash is observed, keep listening until the original deadline.
      if (crashes === 0) quiet = setTimeout(() => finish(false), grace);
    }
    function onExit(_, { type, reason }) {
      if (type !== 'GPU' || !['crashed', 'abnormal-exit', 'launch-failed'].includes(reason)) return;
      clearTimeout(quiet);
      if (++crashes >= 2) finish(true);
    }
    app.on('child-process-gone', onExit);
    win.once('ready-to-show', onFrame);
  });
}

// DISPLAY can be stale. Check that Electron can actually open the X display.
function x11Available(app) {
  const args = app.isPackaged ? [] : [app.getAppPath()];
  const result = spawnSync(process.execPath, [...args, '--ozone-platform=x11', '--ky-probe-x11'],
    { timeout: 4000, killSignal: 'SIGKILL', stdio: 'ignore' });
  return result.status === 0;
}

function prepareWayland(app) {
  if (!eligible(process.platform, process.env, process.argv)) return null;
  const marker = path.join(app.getPath('userData'), 'xwayland-' + process.versions.electron);
  // Retry native Wayland after a week or when Electron changes.
  let saved;
  try { saved = fs.statSync(marker, { throwIfNoEntry: false }); } catch { /* read-only profile */ }
  const age = saved ? Date.now() - saved.mtimeMs : Infinity;
  const cached = age >= 0 && age < 7 * 86400000;
  // Start a cached handoff before Electron creates native GPU workers.
  if (cached) {
    const handoff = restart();
    return () => handoff;
  }
  return async createHiddenWindow => {
    const win = createHiddenWindow();
    const failed = watchStartup(app, win);
    win.loadURL('about:blank').catch(() => {});
    return (await failed) && restart();
  };

  async function restart() {
    if (!x11Available(app)) return false;

    // Ozone picks the display before the main script runs. Start a new process
    // with the switch on its original command line, outside the old FUSE mount.
    const { APPDIR, APPIMAGE } = process.env;
    const image = APPDIR && process.execPath.startsWith(APPDIR + '/') ? APPIMAGE : null;
    const { execPath, args } = relaunchOptions(process.argv, image);
    app.releaseSingleInstanceLock();
    try {
      const child = spawn(execPath, args, { detached: true, stdio: 'inherit' });
      await new Promise((resolve, reject) => {
        child.once('error', reject);
        child.once('spawn', resolve);
      });
      child.unref();
    } catch (err) {
      console.warn('[KY-Poni] XWayland restart failed:', err.message);
      if (app.requestSingleInstanceLock()) return false;
      app.exit(0);
      return true;
    }
    if (!cached) {
      try { fs.writeFileSync(marker, ''); } catch (err) { console.warn(err.message); }
    }
    console.warn('[KY-Poni] Starting XWayland after ' + (cached ? 'saved fallback' : 'Wayland GPU crashes'));
    app.exit(0);
    return true;
  }
}

module.exports = { eligible, watchStartup, relaunchOptions, prepareWayland };
