'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { DesktopSettings } = require('../src/desktop_settings');
const read = file => fs.readFileSync(path.join(__dirname, '../src/public', file), 'utf8');
const html = read('index.html');
const source = read('integration_ui.js');
const settings = new DesktopSettings(path.join(__dirname, 'nonexistent'), null, null).value;

if (!process.versions.electron) {
  // A server-only dashboard must remain usable without Electron or a DOM bridge.
  require('node:vm').runInNewContext(source, { window: {} });
  for (const key of Object.keys(settings).filter(k => typeof settings[k] === 'boolean')) {
    assert.ok(html.includes('data-pref="' + key + '"'), key);
  }
  assert.doesNotMatch(html, /<iframe[^>]*id="preview-frame"[^>]*\ssrc=/);
  const command = require('electron');
  const flags = process.platform === 'linux' ? ['--ozone-platform=headless', '--disable-gpu'] : [];
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'ky-test-ui-'));
  try {
    require('node:child_process').execFileSync(command, [...flags, __filename], {
      stdio: 'inherit', timeout: 30000, env: { ...process.env, KY_TEST_DIR: dir }
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  }
} else {
  const { app, BrowserWindow } = require('electron');
  app.setPath('userData', process.env.KY_TEST_DIR || fs.mkdtempSync(path.join(app.getPath('temp'), 'ky-test-ui-')));
  app.whenReady().then(async () => {
    const win = new BrowserWindow({ show: false, width: 1040, height: 720 });
    const run = script => win.webContents.executeJavaScript(script);
    await win.loadURL('about:blank');
    const body = html.split('<body>')[1].replace(/<script[^>]*><\/script>/g, '').split('</body>')[0];
    const css = read('dashboard.css').replace(/^@import.*$/m, '') + read('integration.css');
    await run(`
      document.body.innerHTML = ${JSON.stringify(body)};
      document.head.appendChild(document.createElement('style')).textContent = ${JSON.stringify(css)};
      const el = id => document.getElementById('obs-' + id);
      const calls = [];
      const state = {
        settings: ${JSON.stringify(settings)}, obs: {connected:false, scenes:[]},
        active:'Utama', profiles:['Utama','Game'], history:['<img src=x>'],
        desktop:{tray:true,registered:[],failed:[]}, locked:false, secure:false
      };
      const key = (target, key) => target.dispatchEvent(new KeyboardEvent('keydown',{key,ctrlKey:true,bubbles:true,cancelable:true}));
      window.switchTab = id => document.querySelectorAll('.tab-content').forEach(tab => {
        tab.inert=false; tab.classList.toggle('active', tab.id === id);
      });
      window.kyDesktop = {
        onState(fn) { window.update = fn; },
        async invoke(action,data) {
          calls.push([action,data]);
          if (action === 'lock') state.locked = !state.locked;
          if (action === 'save') Object.assign(state.settings,data);
          return structuredClone(state);
        }
      };
      switchTab('tab-studio');
    `);
    await run(source);
    assert.equal(await run('el("remember").disabled && !el("strip").hidden && !el("history").querySelector("img")'), true);
    assert.equal(await run('el("readings").textContent.includes("Belum diketahui")'), true);
    await run('el("lock").click()');
    assert.equal(await run('document.querySelector(".controls-panel").inert && !el("lock").closest("[inert]")'), true);
    await run('el("lock").click()');
    await run('el("add").click()');
    assert.equal(await run('el("connection").open'), true);
    await run('el("host").value="localhost"; state.obs={connected:true,scene:"Game",scenes:["Game","Talk"],sizeOk:false}; update(state)');
    assert.equal(await run('el("host").value'), 'localhost');
    assert.equal(await run('el("warnings").textContent.includes("1000")'), true);
    await run('el("new-rule").click()');
    assert.equal(await run('state.settings.mappings[0].scene'), 'Game');
    await run('el("mappings").querySelector("input").click()');
    assert.equal(await run('state.settings.mappings[0].hide'), true);
    await run('window.confirm=()=>false; el("repair").click()');
    assert.equal(await run('calls.some(([action])=>action==="setup")'), false);
    await run('window.confirm=()=>true; el("repair").click()');
    assert.equal(await run('calls.at(-1)[1].repair'), true);
    await run(`
      document.querySelectorAll('#integration details').forEach(d=>d.open=true);
      const hide=el('keys').querySelector('button');
      hide.focus(); hide.click(); key(hide,'g');
    `);
    assert.equal(await run('state.settings.hotkeys.hide'), 'Ctrl+G');
    await run(`
      const pause=el('keys').querySelector('[data-name="pause"] button');
      pause.focus(); pause.click(); key(pause,'g');
    `);
    assert.equal(await run('el("toast").textContent.includes("sudah dipakai")'), true);
    await run(`
      key(pause,'Escape'); state.settings.hotkeysEnabled=true;
      state.desktop.failed=['hide']; update(state); key(document.body,'g'); key(el('host'),'g');
    `);
    assert.equal(await run('calls.filter(([action])=>action==="shortcut").length'), 1);
    win.webContents.enableDeviceEmulation({screenPosition:'desktop', viewSize:{width:1040,height:720},scale:1});
    assert.equal(await run('innerWidth'),1040);
    assert.deepEqual(await run(`(() => {
      const panel=document.getElementById("integration");
      return [...panel.querySelectorAll("*")].filter(item=>item.getBoundingClientRect().right>panel.getBoundingClientRect().right).map(item=>[item.id,item.className,item.tagName]);
    })()`), []);
    console.log('PASS Studio integration UI in Electron');
  }).then(() => app.exit(0), err => { console.error(err); app.exit(1); });
}
