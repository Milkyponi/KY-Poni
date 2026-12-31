const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ConfigManager, DEFAULT_CONFIG } = require('../src/config_manager');
const { profileAction } = require('../src/profiles');
const { LiveSession } = require('../src/live_session');
const { attach } = require('../src/integration');
const tick = () => new Promise(resolve => setTimeout(resolve, 75));

async function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'ky-obs-'));
  const configManager = new ConfigManager(dir,{env:{KY_PONI_CONFIG_HOME:dir}});
  await profileAction(configManager, DEFAULT_CONFIG, {action:'create',name:'Game'});
  await profileAction(configManager, DEFAULT_CONFIG, {action:'activate',name:'Utama'});
  const events = [], calls = [];
  const youtubeIngest = Object.assign(new EventEmitter(), {status:'idle', parseTarget:()=>true,
    connect:async target => calls.push(target),disconnect:()=>calls.push('stop')});
  const core = {configManager,youtubeIngest,live:new LiveSession(),PORT:19840,
    themeManager:{getThemePath:id=>id!=='absent'}, changes:new EventEmitter(), broadcast:x=>{events.push(x);core.changes.emit('update',x.type);}};
  const webContents = Object.assign(new EventEmitter(), {mainFrame:{url:'http://127.0.0.1:19840/'},send(){},isDestroyed:()=>false});
  const win = {webContents,isDestroyed:()=>false};
  let handler, shortcut;
  const desktop = {create(w,h){shortcut=h.action;return {apply(){},update(){},snapshot:()=>({}),close(){},recording(){}}}};
  const obs = Object.assign(new EventEmitter(),{value:{connected:false},snapshot(){return this.value;},
    connect:async info=>calls.push(info), disconnect(){},test:async()=>true});
  const vault = {isEncryptionAvailable:()=>true,getSelectedStorageBackend:()=>'kwallet6',
    encryptString:s=>Buffer.from(s),decryptString:b=>b.toString()};
  const ipcMain = {handle(k,fn){handler=fn;},removeHandler(){}};
  const ctl=attach(win,core,desktop,{safeStorage:vault,ipcMain,obs,validateHost:h=>['localhost','127.0.0.1'].includes(h),delay:10});
  t.after(()=>{ctl.close();fs.rmSync(dir,{recursive:true,force:true});});
  const invoke=(action,data={},senderFrame=webContents.mainFrame)=>handler({sender:webContents,senderFrame},action,data);
  const update=patch=>{Object.assign(obs.value,patch);obs.emit('change',obs.snapshot());};
  return {invoke,obs,vault,dir,core,events,calls,update,shortcut,ctl};
}

test('desktop IPC rejects child frames, secrets never enter state or portable config',async t=>{
  const {invoke,vault,dir,core,calls}=await fixture(t);
  await assert.rejects(invoke('get',{},{}));
  const settings={host:'localhost',port:4455,password:'private-xyz',remember:true};
  const state=await invoke('connect',settings);
  assert.ok(state.hasPassword);
  assert.ok(!JSON.stringify(state).includes('private-xyz'));
  for (const name of fs.readdirSync(dir)) assert.ok(!fs.readFileSync(path.join(dir,name),'utf8').includes('private-xyz'));
  assert.ok(!JSON.stringify(core.configManager.getConfig(true)).includes('private-xyz'));
  await invoke('connect',{...settings,password:'',host:'127.0.0.1'});
  assert.equal(calls.at(-1).password,'');
  vault.getSelectedStorageBackend=()=> 'basic_text';
  await assert.rejects(invoke('connect',settings));
  await assert.rejects(invoke('save',{host:'invalid/host'}));
});

test('scene bursts coalesce, overlays recover previous state, suspension and unsaved edits respected',async t=>{
  const {invoke,core,update,events,obs}=await fixture(t);
  core.live.muted=true;
  await invoke('save',{sceneSync:true,mappings:[{scene:'Game',profile:'Game',hide:true,mute:true}],fallback:'Utama'});
  update({connected:true,scene:'Game',streaming:false});
  update({scene:'Other'});await tick();
  assert.equal(events.filter(e=>e.type==='CONFIG_UPDATED').length,0);
  update({scene:'Game'});await tick();
  assert.equal((await invoke('get')).active,'Game');
  assert.equal(core.live.hidden,true);
  update({scene:'Other'});await tick();
  assert.equal(core.live.hidden,false);
  assert.equal(core.live.muted,true);
  await invoke('suspend');update({scene:'Game'});await tick();
  assert.equal((await invoke('get')).active,'Utama');
  core.configManager.updateConfig({scale:135});
  await invoke('suspend');await tick();
  assert.equal(core.configManager.getConfig().scale,135);
  assert.equal((await invoke('get')).active,'Utama');
  obs.emit('exit');
});

test('stream start and stop require real transitions and confirmed channel; disconnect is not stop',async t=>{
  const {invoke,core,calls,update,events,ctl}=await fixture(t);
  assert.equal(ctl.waitForStream(),false);
  await invoke('save',{startChat:true,stopChat:true,clearOnStop:true,startProfile:'Game'});
  assert.equal(ctl.waitForStream(),true);
  update({connected:true,streaming:false});update({streaming:true});await tick();
  assert.deepEqual(calls,[]);
  assert.equal((await invoke('get')).active,'Game');
  update({connected:false,streaming:null});await tick();
  assert.deepEqual(calls,[]);
  update({connected:true,streaming:true});
  update({streaming:false});await tick();
  assert.ok(events.some(e=>e.type==='OVERLAY_CLEAR'));
  core.configManager.updateConfig({target:'@QA',targetConfirmed:true});
  update({streaming:true});update({recording:true});await tick();
  assert.equal(calls.filter(x=>x==='@QA').length,1);
  update({streaming:false});await tick();
  assert.equal(calls.at(-1),'stop');
});

test('hotkey actions affect live state and lock blocks edits',async t=>{
  const {invoke,shortcut,core}=await fixture(t);
  await shortcut('pause');assert.equal(core.live.paused,true);
  await shortcut('hide');assert.equal(core.live.hidden,true);
  await shortcut('mute');assert.equal(core.live.muted,true);
  await shortcut('profile','Game');assert.equal((await invoke('get')).active,'Game');
  await invoke('lock');
  await assert.rejects(invoke('save',{sceneSync:true}));
  await invoke('lock');
  assert.equal((await invoke('get')).settings.sceneSync,false);
});

test('failed authentication preserves the previous remembered password',async t=>{
  const {invoke,obs,calls}=await fixture(t);
  await invoke('connect',{password:'working',remember:true});
  obs.test=async()=>{throw new Error('auth failed');};
  await assert.rejects(invoke('connect',{password:'typo',remember:true}));
  await invoke('connect',{remember:true});
  assert.equal(calls.at(-1).password,'working');
});
