// Run with node test/test_desktop_smoke.js on a desktop or an isolated X display.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');

if (!process.versions.electron) {
  const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'ky-studio-'));
  try {
    require('node:child_process').execFileSync(require('electron'), [...(process.platform==='linux' && process.env.DISPLAY ? ['--ozone-platform=x11'] : []),'--disable-gpu', __filename], {
      stdio:'inherit', timeout:30000,
      env:{...process.env, KY_PONI_CONFIG_HOME:dir, PORT:'0'}
    });
  } finally {
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});
  }
} else {
  const { app, BrowserWindow } = require('electron');
  assert.equal(process.env.PORT,'0');
  app.setPath('userData',process.env.KY_PONI_CONFIG_HOME);
  app.whenReady().then(async () => {
    let cleanup;
    const obs = await require('./obs_fixture').fixture({after(fn){cleanup=fn;}});
    const core = require('../src/server');
    core.server.listen(0,'127.0.0.1');
    await once(core.server,'listening');
    core.PORT = core.server.address().port;
    const { profileAction } = require('../src/profiles');
    const { DEFAULT_CONFIG } = require('../src/config_manager');
    for (const [action,name] of [['create','Game'],['activate','Utama']]) {
      await profileAction(core.configManager,DEFAULT_CONFIG,{action,name});
    }
    const win = new BrowserWindow({width:1040,height:720,show:false,webPreferences:{
      preload:path.resolve(__dirname,'../src/preload.js'),sandbox:true,contextIsolation:true
    }});
    const bridge = require('../src/integration').attach(win,core,require('../src/desktop'));
    const js = expression => win.webContents.executeJavaScript(expression);
    const cmd = (op,data={}) => js('kyDesktop.invoke('+JSON.stringify(op)+','+JSON.stringify(data)+')');
    async function waitFor(expression) {
      for (let i=0;i<50;i++) {
        if (await js(expression)) return;
        await sleep(100);
      }
      assert.fail(expression);
    }
    await win.loadURL('http://127.0.0.1:'+core.PORT+'/');
    await waitFor('previewFrameReady && !!profileTools');
    assert.equal(await js('obsUrlInput.value'),'http://localhost:'+core.PORT+'/overlay');
    assert.equal(await js('previewFrame.contentDocument'),null);
    await cmd('connect',obs.options);
    await cmd('setup',{name:'Chat',scene:'A',position:'center'});
    await cmd('save',{sceneSync:true,mappings:[{scene:'B',profile:'Game',hide:true,mute:true}],fallback:'Utama'});
    obs.program='B';
    for (let i=0;i<100;i++) obs.event('CurrentProgramSceneChanged');
    await waitFor('document.getElementById("profile-select").value==="Game"');
    const state = await cmd('get');
    assert(state.hidden && state.muted && state.active==='Game');
    assert.equal(state.history.filter(entry=>entry.includes('→ Game')).length,1);
    win.hide();
    await waitFor('previewFrame.src==="about:blank"');
    obs.program='A';
    obs.event('CurrentProgramSceneChanged');
    await waitFor('kyIntegrationState.active==="Utama"');
    win.show();
    await waitFor('previewFrameReady && document.getElementById("profile-select").value==="Utama"');
    const restored = await cmd('get');
    assert(!restored.hidden && !restored.muted);
    bridge.close();
    cleanup();
    console.log('PASS Studio preview isolation, scene burst, profile sync and tray recovery');
    app.exit(0);
  }).catch(error=>{ console.error(error); app.exit(1); });
}
