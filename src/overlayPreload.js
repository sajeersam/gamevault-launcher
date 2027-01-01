const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('overlayBridge', {
  onMetrics: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('overlay:metrics', listener);
    return () => ipcRenderer.removeListener('overlay:metrics', listener);
  },
  onStyle: (cb) => {
    const listener = (_e, data) => cb(data);
    ipcRenderer.on('overlay:style', listener);
    return () => ipcRenderer.removeListener('overlay:style', listener);
  }
});
