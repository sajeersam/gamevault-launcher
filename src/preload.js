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
  launchGame: (gameId, options = {}) => ipcRenderer.invoke('game:launch', gameId, options),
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
  },

  // Cloud Saves & Sync
  getCloudConfig: () => ipcRenderer.invoke('cloud:get-config'),
  setAutoSync: (enabled) => ipcRenderer.invoke('cloud:set-auto-sync', enabled),
  selectSyncFolder: () => ipcRenderer.invoke('cloud:select-sync-folder'),
  setSyncFolder: (folderPath) => ipcRenderer.invoke('cloud:set-sync-folder', folderPath),
  clearSyncFolder: () => ipcRenderer.invoke('cloud:clear-sync-folder'),
  connectGitHubCloud: (payload) => ipcRenderer.invoke('cloud:connect-github', payload),
  disconnectGitHubCloud: () => ipcRenderer.invoke('cloud:disconnect-github'),
  importGoogleCredentialsJson: () => ipcRenderer.invoke('cloud:import-google-json'),
  connectGoogleDrive: (payload) => ipcRenderer.invoke('cloud:connect-google-drive', payload),
  disconnectGoogleDrive: () => ipcRenderer.invoke('cloud:disconnect-google-drive'),
  listCloudBackups: () => ipcRenderer.invoke('cloud:list-backups'),
  restoreCloudSlug: (slug) => ipcRenderer.invoke('cloud:restore-by-slug', slug),
  restoreAllCloudSaves: () => ipcRenderer.invoke('cloud:restore-all'),
  setGameSaveFolder: (gameId) => ipcRenderer.invoke('game:set-save-folder', gameId),
  autoDetectSaveFolder: (gameId) => ipcRenderer.invoke('game:auto-detect-save-folder', gameId),
  backupGameSaves: (gameId) => ipcRenderer.invoke('game:backup-saves', gameId),
  restoreGameSaves: (gameId) => ipcRenderer.invoke('game:restore-saves', gameId),
  onCloudSyncEvent: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('cloud:sync-event', listener);
    return () => ipcRenderer.removeListener('cloud:sync-event', listener);
  },

  // Plugins: Performance Overlay HUD
  getOverlayConfig: () => ipcRenderer.invoke('plugin:get-overlay-config'),
  updateOverlayConfig: (patch) => ipcRenderer.invoke('plugin:update-overlay-config', patch),
  getSensorStatus: () => ipcRenderer.invoke('plugin:get-sensor-status'),
  startExactCpuSensor: () => ipcRenderer.invoke('plugin:start-exact-sensor'),
  startFpsElevated: () => ipcRenderer.invoke('plugin:start-fps-elevated'),
  onOverlayConfigChanged: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('plugin:overlay-config-changed', listener);
    return () => ipcRenderer.removeListener('plugin:overlay-config-changed', listener);
  },

  // Windows Defender Firewall
  getFirewallStatus: (gameId) => ipcRenderer.invoke('game:get-firewall-status', gameId),
  toggleFirewall: (gameId) => ipcRenderer.invoke('game:toggle-firewall', gameId),
  setFirewallBlocked: (gameId, shouldBlock) => ipcRenderer.invoke('game:set-firewall', { gameId, shouldBlock }),
  browseFirewallExe: () => ipcRenderer.invoke('firewall:browse-exe'),
  allowAllFirewall: () => ipcRenderer.invoke('firewall:allow-all'),
  openWindowsFirewall: () => ipcRenderer.invoke('system:open-firewall')
});
