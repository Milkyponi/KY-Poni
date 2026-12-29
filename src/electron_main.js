/**
 * KY-Poni - Native Desktop Application (Electron Main Process)
 * Boots the local broadcaster server and displays the native Studio Window.
 * Features Single-Instance Locking and EADDRINUSE Port Recovery.
 */

const { app, BrowserWindow, shell, dialog } = require('electron');
if (process.platform === 'linux' && process.argv.includes('--ky-probe-x11')) {
  app.whenReady().then(() => app.exit(0));
  return;
}
const path = require('path');
const http = require('http');
const { server, youtubeIngest, themeManager, PORT, scheduleAutoConnect } = require('./server');

// Enforce single instance lock
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  console.log('[KY-Poni Desktop] Another instance is already running. Focusing existing window and exiting.');
  app.quit();
  return;
}

const checkWayland = require('./wayland').prepareWayland(app);

let mainWindow = null;
let serverInstance = null;

function checkPortInUse(port) {
  return new Promise((resolve) => {
    const req = http.get(`http://127.0.0.1:${port}/api/status`, { timeout: 1000 }, (res) => {
      let body = '';
      res.on('data', c => { body += c; });
      res.on('end', () => {
        try {
          const info = JSON.parse(body);
          resolve({ inUse: true, version: info.version || null });
        } catch (e) {
          resolve({ inUse: true, version: null });
        }
      });
    });
    req.on('error', () => resolve({ inUse: false }));
    req.on('timeout', () => { req.destroy(); resolve({ inUse: false }); });
  });
}

function shutdownOldServer(port) {
  return new Promise((resolve) => {
    const req = http.request(`http://127.0.0.1:${port}/api/shutdown`, { method: 'POST', timeout: 1500 }, () => {
      setTimeout(resolve, 500);
    });
    req.on('error', () => resolve());
    req.on('timeout', () => { req.destroy(); resolve(); });
    req.end();
  });
}

async function startLocalServer() {
  const status = await checkPortInUse(PORT);
  if (status.inUse) {
    const currentAppVer = app.getVersion();
    if (status.version && status.version !== currentAppVer) {
      console.log(`[KY-Poni Desktop] Outdated server v${status.version} detected on port ${PORT}. Upgrading to v${currentAppVer}...`);
      await shutdownOldServer(PORT);
    } else {
      // Server lain (atau instance lama) sudah melayani port ini. Instance ITU pemilik
      // auto-connect; menjadwalkan auto-connect di sini akan membuat dua klien chat
      // berebut siaran yang sama.
      console.log(`[KY-Poni Desktop] Existing server detected on port ${PORT}. Reusing active instance.`);
      return false;
    }
  }

  return new Promise((resolve) => {
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        console.warn(`[KY-Poni Desktop] Port ${PORT} was claimed during startup. Proceeding with existing server.`);
        resolve(false);
      } else {
        console.error('[KY-Poni Desktop] Server error:', err);
        resolve(false);
      }
    });

    serverInstance = server.listen(PORT, '127.0.0.1', () => {
      console.log(`[KY-Poni Desktop] Local broadcaster active on port ${PORT}`);
      resolve(true);
    });
  });
}

function createHiddenWindow() {
  return new BrowserWindow({
    width: 1320,
    height: 880,
    minWidth: 1040,
    minHeight: 720,
    title: 'KY-Poni - Livestream Chat Overlay Studio',
    icon: path.join(__dirname, 'public', 'assets', 'icon.png'),
    backgroundColor: '#0A090D',
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
    show: false,
  });
}

async function createWindow() {
  if (checkWayland && await checkWayland(() => {
    mainWindow = createHiddenWindow();
    return mainWindow;
  })) return;

  const ownsServer = await startLocalServer();

  // Hanya instance yang benar-benar memiliki server lokal yang menjalankan auto-connect.
  // Ini yang membuat "buka aplikasi langsung tersambung" bekerja tanpa menduplikasi klien.
  if (ownsServer) {
    scheduleAutoConnect({ delay: 1500 });
  }

  if (mainWindow) {
    // The native GPU check already used the first ready-to-show event.
    mainWindow.webContents.once('did-finish-load', () => mainWindow.show());
  } else {
    mainWindow = createHiddenWindow();
    mainWindow.once('ready-to-show', () => mainWindow.show());
  }

  // Open external web links in user's default browser
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('http://') || url.startsWith('https://')) {
      shell.openExternal(url);
      return { action: 'deny' };
    }
    return { action: 'allow' };
  });

  mainWindow.loadURL(`http://localhost:${PORT}/`);

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// App lifecycle
app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

app.whenReady().then(createWindow);

app.on('window-all-closed', () => {
  if (youtubeIngest) {
    try { youtubeIngest.disconnect(); } catch (e) {}
  }
  if (serverInstance) {
    try { serverInstance.close(); } catch (e) {}
  }
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0) {
    createWindow();
  }
});

// Suppress unhandled crash popups in production
process.on('uncaughtException', (err) => {
  console.error('[KY-Poni Desktop] Uncaught exception:', err);
});
