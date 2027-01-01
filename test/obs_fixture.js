const assert = require('node:assert/strict');
const { once } = require('node:events');
const { WebSocketServer } = require('ws');
const { ObsClient } = require('../src/obs');

const overlayUrl = 'http://127.0.0.1:3000/overlay';
async function fixture(t, authenticate = true) {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(server, 'listening');
  const client = new ObsClient({ overlayUrl });
  t.after(() => {
    client.disconnect();
    for (const socket of server.clients) socket.terminate();
    server.close();
  });
  const options = { host: '127.0.0.1', port: server.address().port, password: 'test', reconnect: false };
  const obs = { client, options, program: 'A', scenes: { A: [], B: [] }, sources: {}, writes: [] };
  server.on('connection', socket => {
    const send = (op, d) => socket.send(JSON.stringify({ op, d }));
    send(0, { rpcVersion: 1, authentication: authenticate ? { salt: 'salt', challenge: 'challenge' } : undefined });
    socket.on('message', raw => {
      const { op, d } = JSON.parse(raw);
      if (op === 1) {
        if (authenticate && d.authentication !== 'e8+6Scly80/OsQGEYK6+RY6JrukPbvA3qve+QIjpdno=') return socket.close(4009, 'private');
        obs.drop = () => socket.terminate();
        obs.event = eventType => send(5, { eventType, eventData: {} });
        return send(2, { negotiatedRpcVersion: 1 });
      }
      assert.equal(op, 6);
      const { requestId, requestType, requestData: data } = d;
      const { sceneName, inputName, sourceName, inputSettings } = data;
      let responseData;
      if (!requestType.startsWith('Get')) obs.writes.push([requestType, data]);
      switch (requestType) {
        case 'GetSceneList': responseData = { currentProgramSceneName: obs.program, scenes: [{ sceneName: 'A' }, { sceneName: 'B' }] }; break;
        case 'GetSceneItemList': responseData = { sceneItems: obs.scenes[sceneName] }; break;
        case 'GetInputList': responseData = { inputs: Object.keys(obs.sources).map(inputName => ({ inputName, inputKind: 'browser_source' })) }; break;
        case 'GetInputSettings': responseData = { inputSettings: obs.sources[inputName], inputKind: 'browser_source' }; break;
        case 'GetInputMute': responseData = { inputMuted: !!obs.mute }; break;
        case 'GetStreamStatus': responseData = { outputActive: !!obs.live }; break;
        case 'GetRecordStatus': responseData = { outputActive: !!obs.record }; break;
        case 'GetVideoSettings': responseData = { baseWidth: 1920, baseHeight: 1080 }; break;
        case 'CreateInput':
          obs.sources[inputName] = inputSettings;
          // fall through
        case 'CreateSceneItem':
          obs.scenes[sceneName].push({ sourceName: sourceName || inputName, sceneItemId: 42, sceneItemEnabled: true });
          responseData = { sceneItemId: 42 };
          break;
        case 'SetInputSettings': Object.assign(obs.sources[inputName], inputSettings); break;
        case 'SetSceneItemTransform': break;
        default: assert.fail(requestType);
      }
      send(7, { requestId, requestType, requestStatus: { result: true, code: 100 }, responseData });
    });
  });
  return obs;
}

module.exports = { fixture, overlayUrl };
