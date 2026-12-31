'use strict';
const WebSocket = require('ws');
const { EventEmitter } = require('node:events');
const { createHash } = require('node:crypto');
const { isIPv4 } = require('node:net');

const SIZE = 1000;
const empty = () => ({
  connected: false, connecting: false, error: '', scene: null, scenes: [],
  streaming: null, recording: null, source: null, visible: null,
  muted: null, urlOk: null, sizeOk: null
});
const hash = value => createHash('sha256').update(value).digest('base64');
function validateHost(host) {
  return host === 'localhost' || host === '::1' ||
    (isIPv4(host) && /^(127|10|192\.168|172\.(1[6-9]|2\d|3[01]))\./.test(host));
}

function open({ host = '127.0.0.1', port = 4455, password = '' }, onEvent, onClose) {
  if (!validateHost(host) || !Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Gunakan alamat OBS lokal/LAN dan port 1–65535.');
  }
  const address = host === '::1' ? '[::1]' : host === 'localhost' ? '127.0.0.1' : host;
  const socket = new WebSocket('ws://' + address + ':' + port, {
    followRedirects: false, handshakeTimeout: 5000, maxPayload: 8 * 1024 * 1024
  });
  let resolveReady, rejectReady, nextId = 0, closed = false;
  const ready = new Promise((resolve, reject) => { resolveReady = resolve; rejectReady = reject; });
  const pending = new Map();
  const timeout = setTimeout(() => close('OBS tidak merespons.'), 7000);
  function close(message = 'Koneksi OBS terputus.', authFailure = false) {
    if (closed) return;
    closed = true;
    clearTimeout(timeout);
    socket.terminate();
    rejectReady(new Error(message));
    for (const request of pending.values()) request.reject(new Error(message));
    pending.clear();
    onClose(message, authFailure);
  }
  socket.on('error', () => close('Tidak dapat terhubung ke OBS. Periksa WebSocket dan port.'));
  socket.on('close', code => code === 4009 ? close('Autentikasi OBS gagal. Periksa kata sandi.', true) : close());
  socket.on('message', raw => {
    if (closed) return;
    try {
      const { op, d } = JSON.parse(raw);
      if (op === 0) {
        // Scenes, Inputs, Outputs, SceneItems and General. No high-volume meters.
        const identify = { rpcVersion: 1, eventSubscriptions: 1 | 4 | 8 | 64 | 128 };
        if (d.authentication) {
          const { salt, challenge } = d.authentication;
          identify.authentication = hash(hash(password + salt) + challenge);
        }
        socket.send(JSON.stringify({ op: 1, d: identify }));
      } else if (op === 2) {
        clearTimeout(timeout);
        resolveReady();
      } else if (op === 5) {
        onEvent(d.eventType);
      } else if (op === 7) {
        const request = pending.get(d.requestId);
        if (!request) return;
        pending.delete(d.requestId);
        if (d.requestStatus?.result) request.resolve(d.responseData || {});
        else request.reject(new Error('Permintaan OBS gagal (' + request.type + ').'));
      }
    } catch {
      close('Respons OBS tidak valid.');
    }
  });
  function request(type, data = {}) {
    if (closed || socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error('OBS belum terhubung.'));
    const requestId = String(++nextId);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => close('OBS tidak merespons.'), 6000);
      pending.set(requestId, {
        type,
        resolve: value => { clearTimeout(timer); resolve(value); },
        reject: error => { clearTimeout(timer); reject(error); }
      });
      socket.send(JSON.stringify({ op: 6, d: { requestId, requestType: type, requestData: data } }));
    });
  }
  return { ready, close, request };
}

async function findSource(request, sceneName, name, url, global) {
  const [{ sceneItems }, { inputs }] = await Promise.all([
    request('GetSceneItemList', { sceneName }), request('GetInputList')
  ]);
  const items = input => sceneItems.filter(item => item.sourceName === input.inputName);
  const browsers = inputs.filter(input => input.inputKind === 'browser_source' && (global || items(input).length));
  // Prefer a URL match over a name collision, and the selected scene over other scenes.
  browsers.sort((a, b) => items(b).length - items(a).length);
  let named;
  for (const input of browsers) {
    const { inputName } = input;
    const { inputSettings: settings = {} } = await request('GetInputSettings', { inputName });
    const found = {
      inputName, items: items(input),
      urlOk: !settings.is_local_file && (settings.url === url || settings.url === url.replace('://localhost:', '://127.0.0.1:')),
      sizeOk: settings.width === SIZE && settings.height === SIZE
    };
    if (found.urlOk) return found;
    if (inputName === name) named = found;
  }
  if (global && !named && inputs.some(input => input.inputName === name)) {
    throw new Error('Nama sudah digunakan sumber lain. Pilih nama baru.');
  }
  return named;
}

class ObsClient extends EventEmitter {
  constructor({ overlayUrl }) {
    super();
    this.overlayUrl = overlayUrl;
    this.name = 'KY-Poni';
    this.state = empty();
    this.retry = 1000;
    this.revision = 0;
  }
  snapshot() { return { ...this.state, scenes: [...this.state.scenes] }; }
  publish(state) {
    this.state = state;
    this.emit('change', this.snapshot());
  }
  async test(options) {
    const probe = open(options, () => {}, () => {});
    try {
      await probe.ready;
      return true;
    } finally { probe.close(); }
  }
  disconnect() {
    clearTimeout(this.reconnectTimer);
    clearTimeout(this.eventTimer);
    this.eventTimer = null;
    const connection = this.connection;
    this.connection = null;
    connection?.close();
    this.retry = 1000;
    this.publish(empty());
  }
  setReconnect(enabled) {
    this.reconnect = enabled;
    if (!enabled) clearTimeout(this.reconnectTimer);
  }
  async connect(options) {
    this.disconnect();
    this.setReconnect(options.reconnect);
    this.name = options.name || this.name;
    return this.start(options);
  }
  async start(options) {
    this.publish({ ...empty(), connecting: true });
    const onClose = (error, authFailure) => {
      if (this.connection !== session) return;
      this.connection = null;
      clearTimeout(this.eventTimer);
      this.eventTimer = null;
      if (this.reconnect && !authFailure) {
        this.reconnectTimer = setTimeout(() => this.start(options).catch(() => {}), this.retry);
        this.retry = Math.min(this.retry * 2, 30000);
      }
      this.publish({ ...empty(), error });
    };
    const onEvent = type => {
      if (type === 'ExitStarted') return this.emit('exit');
      if (!/^(CurrentProgramSceneChanged|Scene(List|Name|Item|Created|Removed)|Input(Created|Removed|Name|Settings|Mute)|StreamStateChanged|RecordStateChanged)/.test(type)) return;
      if (this.eventTimer) return;
      this.eventTimer = setTimeout(() => {
        this.eventTimer = null;
        this.refresh(session).catch(() => session.close('Gagal membaca status OBS.'));
      }, 100);
    };
    let session;
    try {
      session = open(options, onEvent, onClose);
      this.connection = session;
      await session.ready;
      await this.refresh(session);
      this.retry = 1000;
      return this.snapshot();
    } catch (error) {
      if (session) session.close(error.message);
      else this.publish({ ...empty(), error: error.message });
      throw error;
    }
  }
  async refresh(session) {
    const revision = ++this.revision;
    const { request } = session;
    const [list, stream, record] = await Promise.all([
      request('GetSceneList'), request('GetStreamStatus'), request('GetRecordStatus')
    ]);
    const scene = list.currentProgramSceneName;
    const source = scene && await findSource(request, scene, this.name, this.overlayUrl, false);
    const mute = source && await request('GetInputMute', { inputName: source.inputName }).catch(() => null);
    if (this.connection !== session || revision !== this.revision) return;
    this.publish({
      connected: true, connecting: false, error: '', scene, scenes: list.scenes.map(s => s.sceneName),
      streaming: stream.outputActive, recording: record.outputActive,
      source: source?.inputName ?? null, visible: source ? source.items.some(item => item.sceneItemEnabled) : null,
      muted: mute?.inputMuted ?? null, urlOk: source?.urlOk ?? null, sizeOk: source?.sizeOk ?? null
    });
  }
  async setup({ scene, name = this.name, position = 'top-left', repair = false }) {
    const session = this.connection;
    if (!this.state.connected || !session) throw new Error('OBS belum terhubung.');
    if (this.busy) throw new Error('Pemasangan sedang berjalan.');
    if (!this.state.scenes.includes(scene) || !name.trim()) throw new Error('Periksa scene dan nama sumber.');
    this.busy = true;
    try {
      const { request } = session;
      const found = await findSource(request, scene, name, this.overlayUrl, true);
      const inputName = found?.inputName || name;
      const inputSettings = { url: this.overlayUrl, width: SIZE, height: SIZE, is_local_file: false };
      if (found && (!found.urlOk || !found.sizeOk)) {
        if (repair !== true) throw new Error('Konfirmasi perbaikan URL dan ukuran sumber OBS terlebih dahulu.');
        await request('SetInputSettings', { inputName, inputSettings, overlay: true });
      }
      if (!found?.items.length) {
        const { baseWidth, baseHeight } = await request('GetVideoSettings');
        const { sceneItemId } = found
          ? await request('CreateSceneItem', { sceneName: scene, sourceName: inputName, sceneItemEnabled: true })
          : await request('CreateInput', { sceneName: scene, inputName, inputKind: 'browser_source', inputSettings, sceneItemEnabled: true });
        const scale = Math.min(1, baseWidth / SIZE, baseHeight / SIZE);
        const x = baseWidth - SIZE * scale, y = baseHeight - SIZE * scale;
        await request('SetSceneItemTransform', { sceneName: scene, sceneItemId, sceneItemTransform: {
          alignment: 5, scaleX: scale, scaleY: scale,
          positionX: position === 'center' ? x / 2 : position.endsWith('right') ? x : 0,
          positionY: position === 'center' ? y / 2 : position.startsWith('bottom') ? y : 0
        } });
      }
      this.name = inputName;
      await this.refresh(session);
      return this.snapshot();
    } finally { this.busy = false; }
  }
}

module.exports = { ObsClient, validateHost };
