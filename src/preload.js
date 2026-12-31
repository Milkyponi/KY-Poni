// Only the top-level Studio gets this bridge. Do not expose ipcRenderer or event objects.
const { contextBridge, ipcRenderer } = require('electron');
if (process.isMainFrame && location.hostname === '127.0.0.1' && location.pathname === '/') {
  function listen(channel, callback) {
    const listener = (_, data) => callback(data);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  }
  contextBridge.exposeInMainWorld('kyDesktop', {
    invoke: (action, data) => ipcRenderer.invoke('ky:command', action, data),
    onState: callback => listen('ky:state', callback),
    onVisibility: callback => listen('ky:visibility', callback),
    onProfile: callback => listen('ky:profile', callback),
  });
}
