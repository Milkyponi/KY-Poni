const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const source = file => fs.readFileSync(path.join(__dirname, '../src/public', file), 'utf8');
const themes = ['classic','persona5','persona3reload','persona4golden','cyberpunk2077','amongus','aceattorney','undertale','hades'];
const roles = ['chat','member','mod','owner','membership','superchat'];
function config() {
  return { enabled: true, volume: 40, cooldown: 1000,
    events: Object.fromEntries(roles.map(role => [role, { enabled: true, volume: 50, sound: 'theme' }])) };
}

function setup() {
  const played = [];
  let now = 0;
  class AudioContext {
    state = 'running';
    sampleRate = 44100;
    createBuffer(channels, length) {
      const data = new Float32Array(length);
      return { getChannelData: () => data };
    }
    createGain() { return { gain: {}, connect() {} }; }
    createBufferSource() {
      return {
        playbackRate: {},
        connect(node) { this.level = node.gain.value; },
        start() { played.push(this); },
        stop() { this.stopped = true; }
      };
    }
    async decodeAudioData(bytes) { return { bytes }; }
  }
  const env = { AudioContext, performance: { now: () => now }, URLSearchParams, setTimeout() {}, setInterval() {}, clearTimeout() {} };
  env.window = env;
  const scripts = source('overlay.html').matchAll(/<script src="\/(.*?)"/g);
  for (const [, script] of scripts) {
    if (script === 'overlay.js') break;
    if (['sounds.js', 'appearance.js', 'personalization.js'].includes(script)) vm.runInNewContext(source(script), env);
  }
  assert.ok(env.KYSounds, 'overlay must load sound engine before boot');
  return { env, player: env.KYSounds.create(), played, advance(ms) { now += ms; } };
}

test('nine different, bounded, non-silent effects and explicit preview with disabled settings', async () => {
  const {player, played} = setup();
  const audio = config();
  audio.enabled = audio.events.chat.enabled = false;
  assert.equal(await player.play({id:'off'}, 'classic', audio), false);
  const distinct = new Set();
  for (const theme of themes) {
    assert.equal(await player.preview('chat', theme, audio), true);
    const out = played.at(-1);
    assert.equal(out.level, .2);
    const data = out.buffer.getChannelData(0);
    assert.ok(data.length < 22050 && data.some(x => Math.abs(x) > .1) && data.every(x => Math.abs(x) <= 1));
    distinct.add(Buffer.from(data.buffer).toString('base64'));
  }
  assert.equal(distinct.size, 9);
  player.stop();
  assert.ok(played.every(x => x.stopped));
});

test('priority, duplicate suppression and burst control across messages', async () => {
  const {player, played, advance} = setup();
  const audio = config();
  const play = (id, type='chat', badges=[]) => player.play({ id, type, author: { badges } }, 'classic', audio);
  assert.equal(await play('sim_123'), false);
  assert.equal(await play('1'), true);
  assert.equal(await play('2'), false);
  audio.events.owner.volume = 25;
  const badges = [{type:'member'}, {type:'mod'}, {type:'owner'}];
  assert.equal(await play('3', 'chat', badges), true);
  assert.equal(played.at(-1).level, .1);
  assert.ok(played[0].stopped);
  assert.equal(await play('4','superchat',badges), true);
  assert.equal(await play('5','membership'), false);
  advance(1000);
  assert.equal(await play('1'), false);
  audio.events.chat.enabled = false;
  assert.equal(await play('6'), false);
  audio.cooldown = 0;
  assert.equal(await play('7','membership'), true);
  assert.equal(await play('8','membership'), false);
});

test('custom clip from local hash only, canceled loads stay silent', async () => {
  const {env, player, played} = setup();
  const audio = config();
  const hash = 'c'.repeat(64);
  let url;
  env.fetch = async path => { url = path; return { ok:true, arrayBuffer: async () => new ArrayBuffer(4) }; };
  audio.events.chat.sound = hash;
  const pending = player.preview('chat','classic',audio);
  player.stop();
  assert.equal(await pending, false);
  assert.equal(played.length, 0);
  assert.equal(await player.preview('chat','classic',audio), true);
  assert.equal(url, '/api/sounds/' + hash);
  player.forget(hash);
  env.fetch = async () => ({ok:false});
  assert.equal(await player.preview('chat','classic',audio),false);
  audio.events.chat.sound = '../unsafe';
  assert.equal(await player.preview('chat','classic',audio), false);
  assert.equal(played.length, 1);
});

test('only registered external overlay plays live audible messages and explicit tests', async () => {
  for (const preview of [false,true]) {
    const {env,played} = setup();
    const audio = config();
    const entries = [];
    const animation = {animationName:'kyp-enter-pop'};
    const node = () => ({
      dataset:{}, getAnimations(){return [animation];},
      style: {setProperty(){}, removeProperty(){}}, classList:{toggle(){},add(){}, remove(){}, contains(){return false;}},
      setAttribute(){}, appendChild(){}, addEventListener(){}, scrollTo(){}
    });
    let ws, registration;
    env.WebSocket = class { constructor(){ ws=this; } send(raw){ registration=JSON.parse(raw); } };
    env.location = { search: preview ? '?preview=1' : '' };
    const flow = { ...node(), appendChild(entry){entries.push(entry);} };
    env.document = { getElementById: id => id === 'chat-flow' ? flow : id.startsWith('chat-') ? node() : null, documentElement:node(),
      createElement:node, head:{appendChild(script){script.onload();}} };
    env.KYPoniSettings = require('../src/public/overlay_settings');
    env.fetch = async () => ({ok:true, json:async () => ({audio,appearance:{speed:200,maxMessages:1}})});
    vm.runInNewContext(source('overlay.js'),env);
    ws.onopen();
    assert.equal(registration.audio,!preview);
    const tick = () => new Promise(resolve => setImmediate(resolve));
    await tick();
    async function send(type,data,extra) {
      ws.onmessage({data:JSON.stringify({type,data,...extra})});
      await tick();
    }
    await send('CHAT_MESSAGE',{id:'silent',author:{badges:[{type:'mod'}]}});
    assert.equal(entries[0].dataset.kyRole,'mod');
    assert.equal(animation.playbackRate,2);
    assert.equal(played.length,0);
    await send('CHAT_MESSAGE',{id:'real'},{audible:true});
    assert.equal(played.length,preview ? 0 : 1);
    await send('LIVE_STATE',{paused:true});
    if (!preview) assert.ok(played[0].stopped);
    await send('CHAT_MESSAGE',{id:'paused',type:'superchat'},{audible:true});
    await send('SYSTEM_STATUS',{paused:false,hidden:true});
    await send('CHAT_MESSAGE',{id:'hidden',type:'superchat'},{audible:true});
    await send('LIVE_STATE',{hidden:false});
    await send('CONFIG_UPDATED',null,{config:{audio:{...audio,enabled:false}}});
    await send('CHAT_MESSAGE',{id:'off',type:'superchat'},{audible:true});
    assert.equal(played.length,preview ? 0 : 1);
    await send('AUDIO_TEST',{role:'chat',theme:'classic',audio});
    assert.equal(played.length,preview ? 0 : 2);
  }
});

test('blocked autoplay resolves as a failed preview and never plays after late unlock', async () => {
  const {env,player,played} = setup();
  let unlock;
  env.AudioContext = class extends env.AudioContext {
    state = 'suspended';
    resume() { return new Promise(resolve => { unlock = resolve; }); }
  };
  env.setTimeout = callback => queueMicrotask(callback);
  const result = await Promise.race([
    player.preview('chat','classic',config()),
    new Promise(resolve => setImmediate(() => resolve('pending')))
  ]);
  assert.equal(result,false);
  unlock();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(played.length,0);
});
