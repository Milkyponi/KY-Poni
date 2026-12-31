/**
 * KY-Poni - Status, Version & Lifecycle Routes
 */

const { sendJson, sendError, parseJsonBody, sendBodyError } = require('./helpers');

function handleStatusRoutes(req, res, pathname, ctx) {
  const { streamStatus, pkg, live, broadcast } = ctx;

  if (pathname === '/api/live') {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'GET') {
      sendJson(res, 200, live.snapshot());
    } else if (req.method === 'POST') {
      // Dispatcher expects a synchronous handled flag for status routes.
      parseJsonBody(req).then(body => {
        switch (body?.action) {
          case 'test':
            if (typeof body.text !== 'string' || body.text.length > 4000) {
              return sendError(res, 400, 'Teks uji maksimal 4000 karakter.');
            }
            return sendJson(res, 200, live.test(body));
          case 'audioTest': {
            if (body.confirmed !== true || !['chat','mod','member','owner','superchat','membership'].includes(body.role)) {
              return sendError(res, 400, 'Konfirmasi dan jenis suara diperlukan.');
            }
            const { audio, theme } = ctx.configManager.getConfig();
            const sent = broadcast({ type: 'AUDIO_TEST', data: { audio, theme, role: body.role } });
            if (!sent) return sendError(res, 409, 'Hubungkan overlay terbaru dan matikan jeda, sembunyikan, serta bisu.');
            return sendJson(res, 200, { success: true });
          }
          case 'mute':
          case 'unmute':
            live.muted = body.action === 'mute';
            break;
          case 'pause':
          case 'resume':
            live.paused = body.action === 'pause';
            break;
          case 'hide':
          case 'show':
            live.hidden = body.action === 'hide';
            break;
          case 'clear':
            broadcast({ type: 'OVERLAY_CLEAR' });
            break;
          default:
            return sendError(res, 400, 'Aksi live tidak dikenal.');
        }
        const data = live.snapshot();
        broadcast({ type: 'LIVE_STATE', data });
        sendJson(res, 200, data);
      }).catch(err => sendBodyError(res, err));
    } else {
      sendError(res, 405, 'Gunakan GET atau POST.');
    }
    return true;
  }

  if (pathname === '/api/status' && req.method === 'GET') {
    sendJson(res, 200, streamStatus());
    return true;
  }

  if (pathname === '/api/version' && req.method === 'GET') {
    sendJson(res, 200, {
      version: pkg.version,
      appName: 'KY-Poni',
    });
    return true;
  }

  if (pathname === '/api/shutdown' && req.method === 'POST') {
    sendJson(res, 200, { success: true, message: 'Server shutting down' });
    setTimeout(() => {
      process.exit(0);
    }, 200);
    return true;
  }

  return false;
}

module.exports = { handleStatusRoutes };
