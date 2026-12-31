/**
 * KY-Poni - Persistent Configuration Routes
 */

const { sendJson, sendError, parseJsonBody, sendBodyError } = require('./helpers');

const { SoundStore, validate } = require('../sound_store');
const { profileAction } = require('../profiles');
const { DEFAULT_CONFIG } = require('../config_manager');

async function handleConfigRoutes(req, res, pathname, ctx) {
  const { configManager, broadcast } = ctx;

  if (pathname === '/api/sounds' || pathname.startsWith('/api/sounds/')) {
    const store = new SoundStore(configManager);
    try {
      if (req.method === 'GET' && pathname === '/api/sounds') {
        sendJson(res, 200, { sounds: store.list() });
      } else if (req.method === 'POST' && pathname === '/api/sounds') {
        const upload = await parseJsonBody(req, 7 * 1024 * 1024);
        sendJson(res, 200, store.save(await validate(upload)));
      } else if (req.method === 'POST' && pathname === '/api/sounds/delete') {
        const {id} = await parseJsonBody(req);
        store.remove(id);
        broadcast({type:'SOUND_REMOVED', id});
        sendJson(res, 200, { success: true });
      } else if (req.method === 'GET') {
        const sound = store.read(pathname.slice('/api/sounds/'.length));
        if (!sound) sendError(res, 404, 'Suara tidak ditemukan.');
        else {
          res.writeHead(200, { 'Content-Type': sound.mime, 'Content-Length': sound.bytes.length,
            'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
          res.end(sound.bytes);
        }
      } else sendError(res, 405, 'Metode tidak didukung.');
    } catch (err) {
      sendBodyError(res, err);
    }
    return true;
  }

  if (pathname === '/api/profiles' && ['GET', 'POST'].includes(req.method)) {
    try {
      const body = req.method === 'GET' ? { action: 'list' } : await parseJsonBody(req, 42 * 1024 * 1024);
      const result = await profileAction(configManager, DEFAULT_CONFIG, body);
      if (!result.data && body.action !== 'list') broadcastConfigUpdate(result.config, broadcast);
      sendJson(res, 200, result);
    } catch (err) {
      sendBodyError(res, err);
    }
    return true;
  }

  if (pathname === '/api/config') {
    if (req.method === 'GET') {
      try {
        const config = configManager.getConfig();
        sendJson(res, 200, config);
      } catch (err) {
        sendError(res, 500, err.message);
      }
      return true;
    }

    if (req.method === 'POST') {
      try {
        const body = await parseJsonBody(req);
        const updated = configManager.updateConfig(body);

        // Beri tahu overlay yang sedang berjalan bahwa preferensi berubah.
        //
        // Yang disiarkan adalah hasil SETELAH sanitasi dan setelah ditulis ke disk
        // (`updated`), bukan `body` mentah. Kalau payload mentah yang disiarkan, overlay
        // bisa menerapkan nilai yang sebenarnya ditolak/dibuang oleh ConfigManager —
        // mis. key di luar skema atau angka di luar rentang.
        //
        // `target` (handle YouTube) sengaja dibuang: overlay tidak membutuhkannya, dan
        // membatasi data yang berpindah ke halaman overlay adalah kebiasaan yang benar.
        broadcastConfigUpdate(updated, broadcast);

        sendJson(res, 200, { success: true, config: updated });
      } catch (err) {
        sendBodyError(res, err);
      }
      return true;
    }
  }

  return false;
}

/**
 * Siarkan perubahan konfigurasi ke seluruh klien WebSocket.
 *
 * Dipisah menjadi fungsi supaya bentuk payload punya satu definisi dan bisa diuji
 * tanpa memanggil HTTP handler.
 *
 * @param {object} config konfigurasi hasil sanitasi
 * @param {function} broadcast fungsi broadcaster dari server
 * @returns {object|null} payload yang disiarkan, atau null bila tidak ada yang disiarkan
 */
function broadcastConfigUpdate(config, broadcast) {
  if (typeof broadcast !== 'function' || !config || typeof config !== 'object') return null;

  const safeConfig = { ...config };
  delete safeConfig.target; // tidak relevan bagi overlay
  delete safeConfig.targetConfirmed;
  delete safeConfig.filters;
  delete safeConfig.profiles;
  delete safeConfig.themePreferences;
  delete safeConfig.rememberThemePreferences;
  delete safeConfig.channelProfile; // tidak relevan bagi overlay

  const payload = { type: 'CONFIG_UPDATED', config: safeConfig };
  broadcast(payload);
  return payload;
}

module.exports = { handleConfigRoutes, broadcastConfigUpdate };
