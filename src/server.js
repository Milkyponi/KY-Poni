/**
 * KY-Poni - Core Local Broadcaster Server
 * Slim Orchestrator: HTTP Server, WebSocket Broadcaster, and Route Dispatcher.
 */

const http = require('http');
const path = require('path');
const { WebSocketServer } = require('ws');
const changes = new (require('node:events').EventEmitter)();
const { YouTubeChatIngest } = require('./youtube_ingest');
const { ThemeManager } = require('./theme_manager');
const { LiveSession } = require('./live_session');
const { ConfigManager } = require('./config_manager');
const { AppUpdater } = require('./updater');
const { dispatchRequest } = require('./routes');
const { isTrustedLocalOrigin } = require('./routes/helpers');
const pkg = require('../package.json');

const PORT = parseInt(process.env.PORT || '19840', 10);
const PUBLIC_DIR = path.join(__dirname, 'public');
const CATALOG_PATH = path.join(__dirname, 'catalog', 'catalog.json');
const PACKAGES_DIR = path.join(__dirname, 'catalog', 'packages');

// Core Subsystems Initialization
const youtubeIngest = new YouTubeChatIngest();
const themeManager = new ThemeManager(path.join(PUBLIC_DIR, 'themes'), CATALOG_PATH);
const configManager = new ConfigManager(__dirname);
const live = new LiveSession(configManager.getConfig().filters);
const appUpdater = new AppUpdater(pkg.version);

// Create HTTP Server
const server = http.createServer((req, res) => {
  dispatchRequest(req, res, {
    youtubeIngest,
    themeManager,
    configManager,
    appUpdater,
    broadcast,
    streamStatus,
    live,
    PUBLIC_DIR,
    PACKAGES_DIR,
    PORT,
    pkg,
  });
});

// Create WebSocket Server
// verifyClient: koneksi WS dari origin eksternal (website lain di browser) ditolak,
// melengkapi origin guard di dispatcher HTTP. OBS/dashboard/Electron tidak terpengaruh.
const wss = new WebSocketServer({
  server,
  path: '/ws',
  verifyClient: (info) => isTrustedLocalOrigin(
    info.req.headers.origin,
    info.req.headers.host,
    info.req.socket && info.req.socket.localPort
  ),
});
const connectedClients = new Set();

const externalOverlays = new Set();

function streamStatus() {
  return {
    status: youtubeIngest.status,
    target: youtubeIngest.currentTarget,
    liveId: youtubeIngest.activeLiveId,
    channelId: youtubeIngest.activeChannelId,
    profile: youtubeIngest.channelProfile || null,
    messageCount: youtubeIngest.messageCount,
    lastMessageAt: youtubeIngest.lastMessageAt,
    muted: live.muted,
    hidden: live.hidden,
    paused: live.paused,
    overlayCount: externalOverlays.size,
    version: pkg.version,
  };
}

function setExternalOverlay(ws, external) {
  if (externalOverlays.has(ws) === external) return;
  if (external) externalOverlays.add(ws);
  else externalOverlays.delete(ws);
  broadcast({ type: 'OVERLAY_COUNT', count: externalOverlays.size });
}

wss.on('connection', (ws) => {
  connectedClients.add(ws);
  console.log(`[KY-Poni WS] New client connected. Total clients: ${connectedClients.size}`);

  // Send current status immediately upon connection
  ws.send(JSON.stringify({
    type: 'SYSTEM_STATUS',
    data: streamStatus(),
  }));

  ws.on('message', (message) => {
    try {
      const data = JSON.parse(message);
      if (data.type === 'REGISTER_OVERLAY') {
        ws.audio = data.audio === true;
        setExternalOverlay(ws, data.preview === false);
      }
    } catch (e) {
      // ignore
    }
  });

  ws.on('close', () => {
    connectedClients.delete(ws);
    setExternalOverlay(ws, false);
    console.log(`[KY-Poni WS] Client disconnected. Remaining: ${connectedClients.size}`);
  });
});

// Broadcast Helper
function broadcast(payload) {
  if (['LIVE_STATE', 'CONFIG_UPDATED', 'SYSTEM_STATUS'].includes(payload.type)) changes.emit('update', payload.type);
  // Reload only after a configuration write. Never read disk on the chat path.
  if (payload.type === 'CONFIG_UPDATED') live.updateFilters(configManager.getConfig().filters);
  // Elect one audio-capable Browser Source. The next connected source
  // takes over on disconnect. Studio and older clients remain silent.
  const testing = payload.type === 'AUDIO_TEST';
  const chat = payload.type === 'CHAT_MESSAGE' && !String(payload.data.id).startsWith('sim_');
  let sink;
  if ((testing || chat) && !live.paused && !live.hidden && !live.muted) {
    sink = [...externalOverlays].find(ws => ws.audio && ws.readyState === 1);
  }
  const json = JSON.stringify(payload);
  if (testing) {
    if (!sink) return false;
    sink.send(json);
    return true;
  }
  for (const client of connectedClients) {
    if (client.readyState === 1 /* OPEN */) {
      client.send(client === sink ? JSON.stringify({ ...payload, audible: true }) : json);
    }
  }
}

// Hook YouTube Ingest Events to WebSocket Broadcaster
youtubeIngest.on('message', (item) => {
  if (!live.receive(item)) return;
  broadcast({ type: 'CHAT_MESSAGE', data: item, lastMessageAt: youtubeIngest.lastMessageAt });
});

youtubeIngest.on('status_change', (statusData) => {
  live.status(statusData.status, statusData.liveId || youtubeIngest.activeLiveId);
  broadcast({ type: 'SYSTEM_STATUS', data: { ...streamStatus(), ...statusData } });
});

/**
 * Auto-connect saat aplikasi dibuka.
 *
 * Keluhan yang diselesaikan: "setiap live harus copy-paste link live URL". Target kanal
 * sudah lama tersimpan di config.json, tetapi tidak pernah dipakai untuk menyambung —
 * streamer harus menekan tombol Hubungkan setiap kali membuka aplikasi.
 *
 * Perilaku:
 *   - Diam saja bila target kosong/placeholder default yang belum pernah dikonfirmasi.
 *   - Tidak melempar error ke UI bila kanal sedang offline: ingest masuk mode 'waiting'
 *     dan menunggu siaran dimulai.
 *   - Kegagalan jaringan tidak boleh menggagalkan boot server. Aplikasi tetap harus terbuka.
 */
function scheduleAutoConnect(options = {}) {
  const delay = options.delay !== undefined ? options.delay : 1200;

  const timer = setTimeout(async () => {
    let target = '';
    try {
      const cfg = configManager.getConfig();
      target = cfg.targetConfirmed ? cfg.target : '';
    } catch (e) {
      console.warn('[KY-Poni AutoConnect] Gagal membaca konfigurasi:', e.message);
      return;
    }

    if (!target) {
      console.log('[KY-Poni AutoConnect] Menunggu pengguna mengonfirmasi kanal.');
      return;
    }

    if (!youtubeIngest.parseTarget(target)) {
      console.warn(`[KY-Poni AutoConnect] Target tersimpan tidak dikenali: "${target}". Dilewati.`);
      return;
    }

    console.log(`[KY-Poni AutoConnect] Menyambung otomatis ke target tersimpan: ${target}`);
    try {
      await youtubeIngest.connect(target);
    } catch (err) {
      // Bukan kondisi fatal: dashboard tetap menampilkan status dan tombol Hubungkan.
      console.warn(`[KY-Poni AutoConnect] Gagal menyambung otomatis: ${err.message}`);
    }
  }, delay);

  // Jangan menahan proses hidup hanya karena jadwal auto-connect.
  if (timer && typeof timer.unref === 'function') timer.unref();
  return timer;
}

// Start Server if executed directly
if (require.main === module) {
  server.listen(PORT, '127.0.0.1', () => {
    console.log(`====================================================`);
    console.log(`  KY-Poni Chat Overlay Studio running on port ${PORT}`);
    console.log(`  Dashboard: http://localhost:${PORT}/`);
    console.log(`  OBS URL:   http://localhost:${PORT}/overlay  (statis — tidak berubah saat ganti tema)`);
    console.log(`====================================================`);
    scheduleAutoConnect();
  });

  const gracefulShutdown = () => {
    console.log('Shutting down KY-Poni server...');
    youtubeIngest.disconnect();

    // Tutup WebSocket dulu, lalu HTTP. Tanpa ini, server.close() menunggu koneksi
    // WS yang masih terbuka dan proses bisa menggantung sampai dipaksa kill.
    for (const client of connectedClients) {
      try { client.terminate(); } catch (e) {}
    }
    connectedClients.clear();

    const forceExit = setTimeout(() => process.exit(0), 3000);
    forceExit.unref();

    wss.close(() => {
      server.close(() => process.exit(0));
    });
  };

  process.on('SIGTERM', gracefulShutdown);
  process.on('SIGINT', gracefulShutdown);
}

module.exports = {
  changes, live,
  server,
  wss,
  youtubeIngest,
  themeManager,
  configManager,
  appUpdater,
  broadcast,
  scheduleAutoConnect,
  PORT,
};
