const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('gameVault', {
  // Window controls
  minimize: () => ipcRenderer.invoke('window:minimize'),
  maximize: () => ipcRenderer.invoke('window:maximize'),
  close: () => ipcRenderer.invoke('window:close'),

  // Library & folder management
  getState: () => ipcRenderer.invoke('library:get-state'),
  selectFolder: () => ipcRenderer.invoke('library:select-folder'),
  removeFolder: (folderPath) => ipcRenderer.invoke('library:remove-folder', folderPath),
  rescanAll: () => ipcRenderer.invoke('library:rescan'),
  addSingleGame: () => ipcRenderer.invoke('library:add-single-game'),

  // Game actions
  launchGame: (gameId) => ipcRenderer.invoke('game:launch', gameId),
  stopGame: (gameId) => ipcRenderer.invoke('game:stop', gameId),
  toggleFavorite: (gameId) => ipcRenderer.invoke('game:toggle-favorite', gameId),
  toggleHidden: (gameId) => ipcRenderer.invoke('game:toggle-hidden', gameId),
  renameGame: (gameId, newName) => ipcRenderer.invoke('game:rename', { gameId, newName }),
  setCustomCover: (gameId) => ipcRenderer.invoke('game:set-custom-cover', gameId),
  clearCustomCover: (gameId) => ipcRenderer.invoke('game:clear-custom-cover', gameId),
  setCustomIcon: (gameId) => ipcRenderer.invoke('game:set-custom-icon', gameId),
  fetchAllArtwork: (forceRefresh = false) => ipcRenderer.invoke('library:fetch-all-artwork', forceRefresh),
  fetchGameArtwork: (gameId) => ipcRenderer.invoke('game:fetch-artwork', gameId),
  openGameFolder: (gameId) => ipcRenderer.invoke('game:open-folder', gameId),
  removeManualGame: (gameId) => ipcRenderer.invoke('game:remove-manual', gameId),

  // Live events from main process
  onGameStatusChanged: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('game:status-changed', listener);
    return () => ipcRenderer.removeListener('game:status-changed', listener);
  },
  onArtworkUpdated: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('game:artwork-updated', listener);
    return () => ipcRenderer.removeListener('game:artwork-updated', listener);
  },

  // App updates
  getVersion: () => ipcRenderer.invoke('app:get-version'),
  checkUpdates: () => ipcRenderer.invoke('app:check-updates'),
  installUpdate: (payload) => ipcRenderer.invoke('app:install-update', payload),
  openExternal: (url) => ipcRenderer.invoke('app:open-external', url),
  onUpdateProgress: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('update:progress', listener);
    return () => ipcRenderer.removeListener('update:progress', listener);
  }
});
