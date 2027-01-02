const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, screen, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const https = require('https');
const { spawn } = require('child_process');
const { scanGamesFolder, makeGameId, cleanDisplayName, findLocalCoverImage, findLocalIconFile } = require('./scanner');
const { fetchSteamArtwork, getCachedArtworkPaths } = require('./steamArt');
const {
  slugifyGameName,
  detectSaveFolder,
  discoverModifiedSaveFolder,
  detectLocalCloudFolders,
  isFolderEmpty,
  getLocalSaveStats,
  checkCloudConflict,
  ensureGitHubCloudRepo,
  readCloudManifest,
  backupGameSavesToCloud,
  restoreGameSavesFromCloud
} = require('./cloudSync');
const {
  signInWithGoogleDrive,
  refreshGoogleAccessToken,
  ensureGameVaultDriveFolder
} = require('./googleDrive');
const { collectHardwareMetrics, getBundledLhmPath, isLhmRunning, startBundledLhm } = require('./hardwareMonitor');
const {
  startFpsMonitor,
  startFpsMonitorElevated,
  stopFpsMonitor,
  getLatestFps,
  getFpsStatus,
  setPreferredGameExe
} = require('./fpsMonitor');
const { isGameFirewallBlocked, setGameFirewallBlocked, openWindowsFirewallConsole } = require('./firewall');

const GITHUB_REPO = 'sajeersam/gamevault-launcher';
let mainWindow = null;
let overlayWindow = null;
let overlayTimer = null;
let lhmAutoStartedThisSession = false;
const runningGames = new Map(); // gameId -> { process, startedAt }
const iconCache = new Map(); // filePath -> dataUrl
let genericExeIconDataUrl = undefined; // undefined = not probed yet, string|null = probed result
let isFetchingArtwork = false;

function getConfigPath() {
  return path.join(app.getPath('userData'), 'gamevault-config.json');
}

function getArtworkCacheDir() {
  return path.join(app.getPath('userData'), 'artwork-cache');
}

function getSafetySnapshotDir() {
  return path.join(app.getPath('userData'), 'save-safety-snapshots');
}

function encryptSecret(plain) {
  if (!plain) return '';
  try {
    if (safeStorage && safeStorage.isEncryptionAvailable()) {
      return 'enc:' + safeStorage.encryptString(plain).toString('base64');
    }
  } catch {}
  return 'b64:' + Buffer.from(plain, 'utf8').toString('base64');
}

function decryptSecret(stored) {
  if (!stored) return '';
  try {
    if (stored.startsWith('enc:') && safeStorage && safeStorage.isEncryptionAvailable()) {
      return safeStorage.decryptString(Buffer.from(stored.slice(4), 'base64'));
    }
    if (stored.startsWith('b64:')) {
      return Buffer.from(stored.slice(4), 'base64').toString('utf8');
    }
  } catch {}
  return '';
}

function loadConfig() {
  const defaultConfig = {
    folders: [],
    manualGames: [],
    metadata: {}, // gameId -> { customName, favorite, hidden, playTimeSec, lastPlayed, customCoverPath, customIconPath, saveFolderPath, lastCloudBackup, lastSyncedHash }
    cloudSync: {
      autoSync: true,
      syncFolder: '',
      githubOwner: '',
      githubRepo: 'gamevault-cloud-saves',
      githubTokenStored: '',
      googleClientId: '',
      googleClientSecretStored: '',
      googleAccessTokenStored: '',
      googleRefreshTokenStored: '',
      googleExpiresAt: 0,
      googleEmail: '',
      googleFolderId: ''
    },
    plugins: {
      perfOverlay: {
        enabled: false,
        onlyDuringGame: false,
        position: 'top-center',
        opacity: 0.85
      }
    }
  };
  try {
    const raw = fs.readFileSync(getConfigPath(), 'utf8');
    const parsed = JSON.parse(raw);
    return {
      folders: Array.isArray(parsed.folders) ? parsed.folders : [],
      manualGames: Array.isArray(parsed.manualGames) ? parsed.manualGames : [],
      metadata: parsed.metadata && typeof parsed.metadata === 'object' ? parsed.metadata : {},
      cloudSync: {
        ...defaultConfig.cloudSync,
        ...(parsed.cloudSync && typeof parsed.cloudSync === 'object' ? parsed.cloudSync : {})
      },
      plugins: {
        perfOverlay: {
          ...defaultConfig.plugins.perfOverlay,
          ...(parsed.plugins && parsed.plugins.perfOverlay ? parsed.plugins.perfOverlay : {})
        }
      }
    };
  } catch {
    return defaultConfig;
  }
}

function getResolvedCloudConfig(config = loadConfig()) {
  const cs = config.cloudSync || {};
  const githubToken = decryptSecret(cs.githubTokenStored || '');
  const googleClientSecret = decryptSecret(cs.googleClientSecretStored || '');
  const googleDriveAccessToken = decryptSecret(cs.googleAccessTokenStored || '');
  const googleRefreshToken = decryptSecret(cs.googleRefreshTokenStored || '');
  const hasGoogleDrive = Boolean(googleDriveAccessToken || googleRefreshToken);
  const hasGitHub = Boolean(githubToken && cs.githubOwner && cs.githubRepo);
  const hasFolder = Boolean(cs.syncFolder);

  return {
    autoSync: cs.autoSync !== false,
    syncFolder: cs.syncFolder || '',
    githubOwner: cs.githubOwner || '',
    githubRepo: cs.githubRepo || 'gamevault-cloud-saves',
    githubToken,
    googleClientId: cs.googleClientId || '',
    googleClientSecret,
    googleDriveAccessToken,
    googleRefreshToken,
    googleExpiresAt: cs.googleExpiresAt || 0,
    googleEmail: cs.googleEmail || '',
    googleFolderId: cs.googleFolderId || '',
    hasGoogleDrive,
    hasGitHub,
    hasFolder,
    isConnected: Boolean(hasGoogleDrive || hasGitHub || hasFolder)
  };
}

async function getFreshCloudConfig(config = loadConfig()) {
  const resolved = getResolvedCloudConfig(config);
  if (resolved.hasGoogleDrive && resolved.googleRefreshToken && Date.now() >= (resolved.googleExpiresAt || 0)) {
    try {
      const refreshed = await refreshGoogleAccessToken({
        clientId: resolved.googleClientId,
        clientSecret: resolved.googleClientSecret,
        refreshToken: resolved.googleRefreshToken
      });
      resolved.googleDriveAccessToken = refreshed.accessToken;
      resolved.googleExpiresAt = refreshed.expiresAt;
      const latestCfg = loadConfig();
      latestCfg.cloudSync.googleAccessTokenStored = encryptSecret(refreshed.accessToken);
      latestCfg.cloudSync.googleExpiresAt = refreshed.expiresAt;
      saveConfig(latestCfg);
    } catch (err) {
      console.warn('Google Drive token refresh failed:', err.message);
    }
  }
  return resolved;
}

function getSanitizedCloudConfig(config = loadConfig()) {
  const r = getResolvedCloudConfig(config);
  return {
    autoSync: r.autoSync,
    syncFolder: r.syncFolder,
    githubOwner: r.githubOwner,
    githubRepo: r.githubRepo,
    googleClientId: r.googleClientId,
    googleEmail: r.googleEmail,
    hasGoogleDrive: r.hasGoogleDrive,
    hasGitHub: r.hasGitHub,
    hasFolder: r.hasFolder,
    isConnected: r.isConnected,
    detectedCloudFolders: detectLocalCloudFolders()
  };
}

function notifyCloudSync(type, message, gameId = null) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('cloud:sync-event', { type, message, gameId });
  }
}

function saveConfig(config) {
  try {
    fs.writeFileSync(getConfigPath(), JSON.stringify(config, null, 2), 'utf8');
  } catch (err) {
    console.error('Failed to save config:', err);
  }
}

function resolveWindowsShortcut(lnkPath) {
  if (process.platform !== 'win32') return null;
  try {
    return shell.readShortcutLink(lnkPath);
  } catch {
    return null;
  }
}

async function getGenericExeIconDataUrl() {
  if (genericExeIconDataUrl !== undefined) return genericExeIconDataUrl;
  if (process.platform !== 'win32') {
    genericExeIconDataUrl = null;
    return null;
  }
  const probePath = path.join(os.tmpdir(), `gamevault_icon_probe_${process.pid}.exe`);
  try {
    fs.writeFileSync(probePath, '');
    const img = await app.getFileIcon(probePath, { size: 'large' });
    genericExeIconDataUrl = img && !img.isEmpty() ? img.toDataURL() : null;
  } catch {
    genericExeIconDataUrl = null;
  } finally {
    try { fs.unlinkSync(probePath); } catch {}
  }
  return genericExeIconDataUrl;
}

async function extractIconDataUrl(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  if (iconCache.has(filePath)) return iconCache.get(filePath);

  try {
    const nativeImg = await app.getFileIcon(filePath, { size: 'large' });
    if (nativeImg && !nativeImg.isEmpty()) {
      const dataUrl = nativeImg.toDataURL();
      iconCache.set(filePath, dataUrl);
      return dataUrl;
    }
  } catch (err) {
    console.warn('Icon extraction failed for', filePath, err.message);
  }
  return null;
}

function imageFileToDataUrl(imagePath) {
  if (!imagePath || !fs.existsSync(imagePath)) return null;
  try {
    const ext = path.extname(imagePath).toLowerCase().replace('.', '');
    const mime = ext === 'jpg' ? 'jpeg' : ext === 'ico' ? 'x-icon' : ext;
    const data = fs.readFileSync(imagePath);
    return `data:image/${mime};base64,${data.toString('base64')}`;
  } catch {
    return null;
  }
}

async function resolveBestIcon(game, meta, cachedArt) {
  // 1. User-chosen custom icon
  if (meta.customIconPath) {
    const custom = meta.customIconPath.toLowerCase().endsWith('.ico')
      ? (await extractIconDataUrl(meta.customIconPath)) || imageFileToDataUrl(meta.customIconPath)
      : imageFileToDataUrl(meta.customIconPath);
    if (custom) return { iconDataUrl: custom, isGenericIcon: false };
  }

  // 2. Native .exe / .lnk icon
  const exeIcon =
    (await extractIconDataUrl(game.iconSourcePath)) ||
    (await extractIconDataUrl(game.launchPath));
  const genericIcon = await getGenericExeIconDataUrl();
  const exeIsGeneric = Boolean(exeIcon && genericIcon && exeIcon === genericIcon);

  if (exeIcon && !exeIsGeneric) {
    return { iconDataUrl: exeIcon, isGenericIcon: false };
  }

  // 3. Local .ico or game logo .png inside the game folder (fixes Forza Horizon 5, UWP/Xbox games, etc.)
  if (game.localIconPath) {
    const localIcon = game.localIconPath.toLowerCase().endsWith('.ico')
      ? (await extractIconDataUrl(game.localIconPath)) || imageFileToDataUrl(game.localIconPath)
      : imageFileToDataUrl(game.localIconPath);
    if (localIcon) return { iconDataUrl: localIcon, isGenericIcon: false };
  }

  // 4. Cached Steam artwork icon / cover
  const steamArtImg = imageFileToDataUrl(cachedArt.coverPath || cachedArt.iconPath);
  if (steamArtImg) {
    return { iconDataUrl: steamArtImg, isGenericIcon: false };
  }

  // 5. Return null instead of ugly generic Windows blank .exe icon (renderer shows clean monogram until Steam art arrives)
  return { iconDataUrl: exeIsGeneric ? null : exeIcon, isGenericIcon: exeIsGeneric };
}

async function buildLibraryState() {
  const config = loadConfig();
  const gameMap = new Map();
  const artCacheDir = getArtworkCacheDir();

  for (const folder of config.folders) {
    const found = scanGamesFolder(folder, resolveWindowsShortcut);
    for (const game of found) {
      if (!gameMap.has(game.id)) {
        gameMap.set(game.id, { ...game, isManual: false });
      }
    }
  }

  for (const manual of config.manualGames) {
    if (!gameMap.has(manual.id) && fs.existsSync(manual.launchPath)) {
      gameMap.set(manual.id, {
        ...manual,
        localIconPath: manual.localIconPath || findLocalIconFile(path.dirname(manual.launchPath)),
        isManual: true
      });
    }
  }

  const games = [];
  for (const game of gameMap.values()) {
    const meta = config.metadata[game.id] || {};
    const cachedArt = getCachedArtworkPaths(game.id, artCacheDir);
    const { iconDataUrl, isGenericIcon } = await resolveBestIcon(game, meta, cachedArt);

    const coverPath = meta.customCoverPath || game.localCoverPath || cachedArt.coverPath || null;
    const coverDataUrl = imageFileToDataUrl(coverPath);
    const heroPath = cachedArt.heroPath || meta.customCoverPath || game.localCoverPath || cachedArt.coverPath || null;
    const heroDataUrl = imageFileToDataUrl(heroPath);

    const saveFolderPath = meta.saveFolderPath || detectSaveFolder(meta.customName || game.name, game.workingDir) || null;

    games.push({
      id: game.id,
      name: meta.customName || game.name,
      originalName: game.name,
      launchPath: game.launchPath,
      targetPath: game.targetPath,
      workingDir: game.workingDir,
      sourceFolder: game.sourceFolder,
      type: game.type,
      isManual: game.isManual,
      iconDataUrl,
      isGenericIcon,
      coverDataUrl,
      heroDataUrl,
      hasCustomCover: Boolean(meta.customCoverPath),
      hasSteamArtCache: cachedArt.hasCacheMeta,
      favorite: Boolean(meta.favorite),
      hidden: Boolean(meta.hidden),
      playTimeSec: meta.playTimeSec || 0,
      lastPlayed: meta.lastPlayed || null,
      saveFolderPath,
      lastCloudBackup: meta.lastCloudBackup || null,
      firewallBlocked: Boolean(meta.firewallBlocked),
      isRunning: runningGames.has(game.id)
    });
  }

  games.sort((a, b) => a.name.localeCompare(b.name));

  return {
    folders: config.folders,
    games,
    cloudConfig: getSanitizedCloudConfig(config)
  };
}

async function fetchArtworkForGames(gamesList, forceRefresh = false) {
  if (isFetchingArtwork && !forceRefresh) return 0;
  isFetchingArtwork = true;
  const artCacheDir = getArtworkCacheDir();
  const config = loadConfig();
  let updatedCount = 0;

  try {
    const queue = gamesList.filter((g) => forceRefresh || !g.hasSteamArtCache);
    const concurrency = 3;
    let idx = 0;

    async function worker() {
      while (idx < queue.length) {
        const game = queue[idx++];
        try {
          const art = await fetchSteamArtwork(game.id, game.name, artCacheDir, forceRefresh);
          if (art && (art.coverPath || art.heroPath || art.iconPath)) {
            updatedCount++;
            const meta = config.metadata[game.id] || {};
            const coverDataUrl = imageFileToDataUrl(meta.customCoverPath || art.coverPath);
            const heroDataUrl = imageFileToDataUrl(art.heroPath || meta.customCoverPath || art.coverPath);
            const fallbackIconUrl = game.iconDataUrl || imageFileToDataUrl(art.coverPath || art.iconPath);

            if (mainWindow && !mainWindow.isDestroyed()) {
              mainWindow.webContents.send('game:artwork-updated', {
                gameId: game.id,
                coverDataUrl,
                heroDataUrl,
                iconDataUrl: fallbackIconUrl
              });
            }
          }
        } catch {
          // Ignore individual network failures
        }
      }
    }

    await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, () => worker()));
  } finally {
    isFetchingArtwork = false;
  }
  return updatedCount;
}

function notifyGameStatus(gameId, isRunning, playTimeSec, lastPlayed) {
  syncOverlayState();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('game:status-changed', {
      gameId,
      isRunning,
      playTimeSec,
      lastPlayed
    });
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 960,
    minHeight: 620,
    backgroundColor: '#1b2838',
    icon: path.join(__dirname, 'assets', 'icon.png'),
    frame: false,
    titleBarStyle: 'hidden',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'index.html'));
  mainWindow.on('closed', () => {
    stopOverlayPolling();
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.destroy();
      overlayWindow = null;
    }
    mainWindow = null;
  });
}

// ============================================================
// Performance Overlay Plugin Window (Sleek Horizontal HUD)
// ============================================================
function getOverlayBounds(position) {
  const width = 740;
  const height = 44;
  const margin = 12;
  const workArea = screen.getPrimaryDisplay().workArea;

  let x = workArea.x + Math.round((workArea.width - width) / 2);
  let y = workArea.y + margin;

  if (position === 'top-left') {
    x = workArea.x + margin;
    y = workArea.y + margin;
  } else if (position === 'top-right') {
    x = workArea.x + workArea.width - width - margin;
    y = workArea.y + margin;
  } else if (position === 'bottom-left') {
    x = workArea.x + margin;
    y = workArea.y + workArea.height - height - margin;
  } else if (position === 'bottom-center') {
    x = workArea.x + Math.round((workArea.width - width) / 2);
    y = workArea.y + workArea.height - height - margin;
  } else if (position === 'bottom-right') {
    x = workArea.x + workArea.width - width - margin;
    y = workArea.y + workArea.height - height - margin;
  }

  return { x, y, width, height };
}

function stopOverlayPolling() {
  if (overlayTimer) {
    clearInterval(overlayTimer);
    overlayTimer = null;
  }
  stopFpsMonitor();
}

function startOverlayPolling() {
  if (overlayTimer) return;
  startFpsMonitor();
  let busy = false;
  const tick = async () => {
    if (busy || !overlayWindow || overlayWindow.isDestroyed() || !overlayWindow.isVisible()) return;
    busy = true;
    try {
      const metrics = await collectHardwareMetrics();
      const { fps, low1 } = getLatestFps();
      if (overlayWindow && !overlayWindow.isDestroyed()) {
        overlayWindow.webContents.send('overlay:metrics', {
          ...metrics,
          fps,
          fpsLow1: low1
        });
      }
    } catch {} finally {
      busy = false;
    }
  };
  tick();
  overlayTimer = setInterval(tick, 1500);
}

function ensureOverlayWindow(cfg) {
  const bounds = getOverlayBounds(cfg.position);
  if (!overlayWindow || overlayWindow.isDestroyed()) {
    overlayWindow = new BrowserWindow({
      ...bounds,
      transparent: true,
      frame: false,
      resizable: false,
      movable: false,
      focusable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      show: false,
      webPreferences: {
        preload: path.join(__dirname, 'overlayPreload.js'),
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    overlayWindow.setIgnoreMouseEvents(true, { forward: true });
    overlayWindow.setAlwaysOnTop(true, 'screen-saver');
    overlayWindow.loadFile(path.join(__dirname, 'overlay.html'));
    overlayWindow.webContents.once('did-finish-load', () => {
      if (overlayWindow && !overlayWindow.isDestroyed()) {
        overlayWindow.webContents.send('overlay:style', { opacity: cfg.opacity });
      }
    });
  } else {
    overlayWindow.setBounds(bounds);
    overlayWindow.webContents.send('overlay:style', { opacity: cfg.opacity });
  }
}

function syncOverlayState(config = loadConfig()) {
  const cfg = (config.plugins && config.plugins.perfOverlay) || {
    enabled: false,
    onlyDuringGame: false,
    position: 'top-center',
    opacity: 0.85
  };

  const shouldShow = Boolean(cfg.enabled && (!cfg.onlyDuringGame || runningGames.size > 0));
  if (shouldShow) {
    ensureOverlayWindow(cfg);
    overlayWindow.showInactive();
    overlayWindow.setAlwaysOnTop(true, 'screen-saver');
    startOverlayPolling();
  } else {
    stopOverlayPolling();
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.hide();
    }
  }
}

app.whenReady().then(() => {
  createWindow();
  syncOverlayState();

  // Global hotkey Ctrl+Shift+O to toggle Performance Overlay anytime (even while gaming)
  try {
    globalShortcut.register('CommandOrControl+Shift+O', () => {
      const config = loadConfig();
      config.plugins.perfOverlay.enabled = !config.plugins.perfOverlay.enabled;
      saveConfig(config);
      syncOverlayState(config);
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('plugin:overlay-config-changed', config.plugins.perfOverlay);
      }
    });
  } catch {}

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('will-quit', () => {
  stopOverlayPolling();
  globalShortcut.unregisterAll();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// Plugin: Performance Overlay IPC
ipcMain.handle('plugin:get-overlay-config', () => {
  return loadConfig().plugins.perfOverlay;
});

ipcMain.handle('plugin:update-overlay-config', async (_event, patch) => {
  const config = loadConfig();
  const wasEnabled = Boolean(config.plugins.perfOverlay.enabled);
  config.plugins.perfOverlay = {
    ...config.plugins.perfOverlay,
    ...(patch && typeof patch === 'object' ? patch : {})
  };
  saveConfig(config);
  syncOverlayState(config);

  if (!wasEnabled && config.plugins.perfOverlay.enabled && !lhmAutoStartedThisSession && getBundledLhmPath()) {
    lhmAutoStartedThisSession = true;
    startBundledLhm().catch(() => {});
  }
  return config.plugins.perfOverlay;
});

ipcMain.handle('plugin:get-sensor-status', async () => {
  return {
    bundled: Boolean(getBundledLhmPath()),
    running: await isLhmRunning(),
    fps: getFpsStatus()
  };
});

ipcMain.handle('plugin:start-exact-sensor', async () => {
  lhmAutoStartedThisSession = true;
  return startBundledLhm();
});

ipcMain.handle('plugin:start-fps-elevated', async () => {
  return startFpsMonitorElevated();
});

// Window control IPC
ipcMain.handle('window:minimize', () => mainWindow?.minimize());
ipcMain.handle('window:maximize', () => {
  if (!mainWindow) return;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
});
ipcMain.handle('window:close', () => mainWindow?.close());

// Library IPC
ipcMain.handle('library:get-state', async () => {
  const state = await buildLibraryState();
  fetchArtworkForGames(state.games, false);
  return state;
});

ipcMain.handle('library:rescan', async () => {
  iconCache.clear();
  const state = await buildLibraryState();
  fetchArtworkForGames(state.games, false);
  return state;
});

ipcMain.handle('library:fetch-all-artwork', async (_event, forceRefresh = false) => {
  const state = await buildLibraryState();
  const updatedCount = await fetchArtworkForGames(state.games, Boolean(forceRefresh));
  return { updatedCount, state: await buildLibraryState() };
});

ipcMain.handle('library:select-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Your Games Folder',
    properties: ['openDirectory']
  });

  if (result.canceled || result.filePaths.length === 0) {
    return { canceled: true };
  }

  const folderPath = result.filePaths[0];
  const config = loadConfig();
  if (!config.folders.includes(folderPath)) {
    config.folders.push(folderPath);
    saveConfig(config);
  }

  const state = await buildLibraryState();
  fetchArtworkForGames(state.games, false);
  return { canceled: false, state };
});

ipcMain.handle('library:remove-folder', async (_event, folderPath) => {
  const config = loadConfig();
  config.folders = config.folders.filter((f) => f !== folderPath);
  saveConfig(config);
  return buildLibraryState();
});

ipcMain.handle('library:add-single-game', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Add Game Executable or Shortcut',
    properties: ['openFile'],
    filters: [
      { name: 'Games & Shortcuts', extensions: ['exe', 'lnk', 'bat', 'cmd', 'url'] },
      { name: 'All Files', extensions: ['*'] }
    ]
  });

  if (result.canceled || result.filePaths.length === 0) {
    return { canceled: true };
  }

  const filePath = result.filePaths[0];
  const ext = path.extname(filePath).toLowerCase();
  const dir = path.dirname(filePath);
  let targetPath = filePath;
  let workingDir = dir;
  let iconSourcePath = filePath;

  if (ext === '.lnk') {
    const sc = resolveWindowsShortcut(filePath);
    if (sc && sc.target) {
      targetPath = sc.target;
      workingDir = sc.cwd || path.dirname(sc.target);
      iconSourcePath = sc.icon || sc.target || filePath;
    }
  }

  const config = loadConfig();
  const id = makeGameId(filePath);
  if (!config.manualGames.some((g) => g.id === id)) {
    config.manualGames.push({
      id,
      name: cleanDisplayName(path.basename(filePath)),
      launchPath: filePath,
      targetPath,
      workingDir,
      iconSourcePath,
      sourceFolder: dir,
      type: ext.slice(1) || 'exe',
      localCoverPath: findLocalCoverImage(dir)
    });
    saveConfig(config);
  }

  return { canceled: false, state: await buildLibraryState() };
});

// Game launch & stop
ipcMain.handle('game:launch', async (_event, gameId, options = {}) => {
  const state = await buildLibraryState();
  const game = state.games.find((g) => g.id === gameId);
  if (!game) return { ok: false, error: 'Game not found.' };
  if (runningGames.has(gameId)) return { ok: false, error: 'Game is already running.' };

  const config = loadConfig();
  const cloudCfg = await getFreshCloudConfig(config);
  const meta = config.metadata[gameId] || {};
  const localSavePath = meta.saveFolderPath || game.saveFolderPath;

  // Pre-launch Cloud Save Sync & Conflict Detection
  if (cloudCfg.autoSync && cloudCfg.isConnected) {
    const conflictChoice = options && options.conflictChoice;
    const slug = slugifyGameName(game.name);

    if (conflictChoice === 'use_cloud') {
      try {
        const restored = await restoreGameSavesFromCloud({
          slug,
          targetSaveFolder: localSavePath,
          cloudConfig: cloudCfg,
          safetyBackupDir: getSafetySnapshotDir()
        });
        if (restored.ok) {
          meta.saveFolderPath = restored.restoredTo;
          meta.lastSyncedHash = restored.contentHash || meta.lastSyncedHash;
          notifyCloudSync('success', `Restored Cloud Save for ${game.name} from ${restored.sourceProvider}!`, gameId);
        }
      } catch (err) {
        return { ok: false, error: `Could not restore Cloud Save: ${err.message}` };
      }
    } else if (conflictChoice === 'use_local') {
      if (localSavePath) {
        const stats = getLocalSaveStats(localSavePath);
        if (stats.contentHash) meta.lastSyncedHash = stats.contentHash;
      }
    } else {
      try {
        const check = await checkCloudConflict({
          gameName: game.name,
          saveFolderPath: localSavePath,
          lastSyncedHash: meta.lastSyncedHash || null,
          cloudConfig: cloudCfg
        });

        if (check.status === 'auto_restore') {
          const restored = await restoreGameSavesFromCloud({
            slug,
            targetSaveFolder: check.resolvedPath || localSavePath,
            cloudConfig: cloudCfg,
            safetyBackupDir: getSafetySnapshotDir()
          });
          if (restored.ok) {
            meta.saveFolderPath = restored.restoredTo;
            meta.lastSyncedHash = restored.contentHash || meta.lastSyncedHash;
            notifyCloudSync('success', `Restored Cloud Save for ${game.name} from ${restored.sourceProvider}!`, gameId);
          }
        } else if (check.status === 'conflict') {
          return {
            ok: false,
            needsConflictChoice: true,
            conflict: {
              gameId,
              gameName: game.name,
              reason: check.reason,
              cloud: {
                updatedAt: check.cloudEntry.updatedAt,
                sizeBytes: check.cloudEntry.sizeBytes,
                fileCount: check.cloudEntry.fileCount,
                providers: check.cloudEntry.providers || ['Cloud']
              },
              local: {
                updatedAt: check.localStats.newestMtime,
                sizeBytes: check.localStats.totalBytes,
                fileCount: check.localStats.fileCount,
                path: check.resolvedPath
              }
            }
          };
        }
      } catch {
        // Offline or network hiccup — proceed with local launch
      }
    }
  }

  const now = Date.now();
  meta.lastPlayed = now;
  config.metadata[gameId] = meta;
  saveConfig(config);

  try {
    // If a .lnk shortcut points to a real .exe, spawn that .exe directly so we can track exit & auto-backup saves!
    const canSpawnResolvedLnk =
      game.type === 'lnk' &&
      game.targetPath &&
      /\.exe$/i.test(game.targetPath) &&
      fs.existsSync(game.targetPath);

    // For .url or unresolved .lnk shortcuts, open via Windows Shell
    if ((game.type === 'lnk' && !canSpawnResolvedLnk) || game.type === 'url') {
      const errMsg = await shell.openPath(game.launchPath);
      if (errMsg) return { ok: false, error: errMsg };
      notifyGameStatus(gameId, false, meta.playTimeSec || 0, now);
      return { ok: true, tracked: false };
    }

    const executableToSpawn = canSpawnResolvedLnk ? game.targetPath : game.launchPath;

    // Spawn with proper working directory so game assets load
    const child = spawn(executableToSpawn, [], {
      cwd: game.workingDir,
      detached: true,
      shell: game.type === 'bat' || game.type === 'cmd',
      stdio: 'ignore'
    });

    const startedAt = Date.now();
    runningGames.set(gameId, { process: child, startedAt });
    setPreferredGameExe(executableToSpawn);
    notifyGameStatus(gameId, true, meta.playTimeSec || 0, now);

    child.on('exit', async () => {
      const entry = runningGames.get(gameId);
      runningGames.delete(gameId);
      if (runningGames.size === 0) setPreferredGameExe(null);
      const sessionStart = entry ? entry.startedAt : startedAt;
      const elapsedSec = Math.max(1, Math.round((Date.now() - sessionStart) / 1000));

      const latestCfg = loadConfig();
      const latestMeta = latestCfg.metadata[gameId] || {};
      latestMeta.playTimeSec = (latestMeta.playTimeSec || 0) + elapsedSec;
      latestMeta.lastPlayed = latestMeta.lastPlayed || now;
      latestCfg.metadata[gameId] = latestMeta;
      saveConfig(latestCfg);

      notifyGameStatus(gameId, false, latestMeta.playTimeSec, latestMeta.lastPlayed);

      // Auto-discover save folder (if unknown) & auto-backup saves to Cloud when the game closes
      const latestCloud = await getFreshCloudConfig(latestCfg);
      if (latestCloud.autoSync && latestCloud.isConnected) {
        let savePath = latestMeta.saveFolderPath || detectSaveFolder(game.name, game.workingDir);
        let autoDiscovered = false;

        if (!savePath || isFolderEmpty(savePath)) {
          const discovered = discoverModifiedSaveFolder(sessionStart, game.name, game.workingDir);
          if (discovered && !isFolderEmpty(discovered)) {
            savePath = discovered;
            autoDiscovered = true;
          }
        }

        if (savePath && !isFolderEmpty(savePath)) {
          try {
            // Anti-Overwrite Guard: prevent a fresh Level-1 save from silently wiping a larger existing Cloud backup
            const manifest = await readCloudManifest(latestCloud);
            const existingCloud = manifest.games && manifest.games[slugifyGameName(game.name)];
            const localStats = getLocalSaveStats(savePath);

            const suspiciousShrink =
              existingCloud &&
              existingCloud.sizeBytes > 2048 &&
              localStats.totalBytes < existingCloud.sizeBytes * 0.4 &&
              localStats.fileCount < (existingCloud.fileCount || 1);

            const unsyncedOverwrite =
              existingCloud &&
              !latestMeta.lastSyncedHash &&
              existingCloud.contentHash &&
              existingCloud.contentHash !== localStats.contentHash;

            if (suspiciousShrink || unsyncedOverwrite) {
              notifyCloudSync(
                'error',
                `Protected Cloud Save for ${game.name}: local save looks fresh/smaller than Cloud backup. Open game page to Restore or Backup manually.`,
                gameId
              );
              return;
            }

            const res = await backupGameSavesToCloud({
              game,
              saveFolderPath: savePath,
              cloudConfig: latestCloud
            });
            const cfgAfter = loadConfig();
            const mAfter = cfgAfter.metadata[gameId] || {};
            mAfter.saveFolderPath = savePath;
            mAfter.lastCloudBackup = res.updatedAt;
            mAfter.lastSyncedHash = res.contentHash || localStats.contentHash;
            cfgAfter.metadata[gameId] = mAfter;
            saveConfig(cfgAfter);
            const prefix = autoDiscovered ? 'Auto-detected save folder & synced' : 'Cloud Save synced for';
            notifyCloudSync('success', `${prefix} ${game.name} (${res.syncedProviders.join(' + ')})`, gameId);
          } catch (err) {
            notifyCloudSync('error', `Cloud Save failed for ${game.name}: ${err.message}`, gameId);
          }
        }
      }
    });

    child.on('error', (err) => {
      runningGames.delete(gameId);
      notifyGameStatus(gameId, false, meta.playTimeSec || 0, now);
      console.error('Failed to launch game:', err);
    });

    child.unref();
    return { ok: true, tracked: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('game:stop', async (_event, gameId) => {
  const entry = runningGames.get(gameId);
  if (!entry) return { ok: false };
  try {
    entry.process.kill();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// Metadata actions
ipcMain.handle('game:toggle-favorite', async (_event, gameId) => {
  const config = loadConfig();
  const meta = config.metadata[gameId] || {};
  meta.favorite = !meta.favorite;
  config.metadata[gameId] = meta;
  saveConfig(config);
  return buildLibraryState();
});

ipcMain.handle('game:toggle-hidden', async (_event, gameId) => {
  const config = loadConfig();
  const meta = config.metadata[gameId] || {};
  meta.hidden = !meta.hidden;
  config.metadata[gameId] = meta;
  saveConfig(config);
  return buildLibraryState();
});

ipcMain.handle('game:rename', async (_event, { gameId, newName }) => {
  const config = loadConfig();
  const meta = config.metadata[gameId] || {};
  meta.customName = (newName || '').trim() || undefined;
  config.metadata[gameId] = meta;
  saveConfig(config);
  return buildLibraryState();
});

ipcMain.handle('game:set-custom-cover', async (_event, gameId) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose Custom Cover Image',
    properties: ['openFile'],
    filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp'] }]
  });
  if (result.canceled || result.filePaths.length === 0) {
    return { canceled: true };
  }
  const config = loadConfig();
  const meta = config.metadata[gameId] || {};
  meta.customCoverPath = result.filePaths[0];
  config.metadata[gameId] = meta;
  saveConfig(config);
  return { canceled: false, state: await buildLibraryState() };
});

ipcMain.handle('game:clear-custom-cover', async (_event, gameId) => {
  const config = loadConfig();
  if (config.metadata[gameId]) {
    delete config.metadata[gameId].customCoverPath;
    delete config.metadata[gameId].customIconPath;
    saveConfig(config);
  }
  return buildLibraryState();
});

ipcMain.handle('game:set-custom-icon', async (_event, gameId) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Choose Custom Game Icon',
    properties: ['openFile'],
    filters: [{ name: 'Icons & Images', extensions: ['ico', 'png', 'jpg', 'jpeg', 'webp'] }]
  });
  if (result.canceled || result.filePaths.length === 0) {
    return { canceled: true };
  }
  const config = loadConfig();
  const meta = config.metadata[gameId] || {};
  meta.customIconPath = result.filePaths[0];
  config.metadata[gameId] = meta;
  saveConfig(config);
  return { canceled: false, state: await buildLibraryState() };
});

ipcMain.handle('game:fetch-artwork', async (_event, gameId) => {
  const state = await buildLibraryState();
  const game = state.games.find((g) => g.id === gameId);
  if (!game) return { ok: false };
  const art = await fetchSteamArtwork(game.id, game.name, getArtworkCacheDir(), true);
  const updatedState = await buildLibraryState();
  return { ok: Boolean(art && !art.notFound), state: updatedState };
});

ipcMain.handle('game:open-folder', async (_event, gameId) => {
  const state = await buildLibraryState();
  const game = state.games.find((g) => g.id === gameId);
  if (game && game.launchPath) {
    shell.showItemInFolder(game.launchPath);
    return { ok: true };
  }
  return { ok: false };
});

ipcMain.handle('game:remove-manual', async (_event, gameId) => {
  const config = loadConfig();
  config.manualGames = config.manualGames.filter((g) => g.id !== gameId);
  saveConfig(config);
  return buildLibraryState();
});

// ============================================================
// Built-in GitHub Releases Auto-Updater
// ============================================================
function compareVersions(a, b) {
  const pa = String(a).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

function fetchJson(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { headers: { 'User-Agent': 'GameVault-Launcher', Accept: 'application/vnd.github+json' } },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          return resolve(fetchJson(res.headers.location));
        }
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.on('end', () => {
          if (res.statusCode !== 200) {
            return reject(new Error(`HTTP ${res.statusCode}`));
          }
          try {
            resolve(JSON.parse(body));
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on('error', reject);
    req.setTimeout(12000, () => {
      req.destroy(new Error('Request timed out'));
    });
  });
}

function downloadFile(url, destPath, onProgress) {
  return new Promise((resolve, reject) => {
    const req = https.get(url, { headers: { 'User-Agent': 'GameVault-Launcher' } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return resolve(downloadFile(res.headers.location, destPath, onProgress));
      }
      if (res.statusCode !== 200) {
        return reject(new Error(`Download failed (HTTP ${res.statusCode})`));
      }
      const totalBytes = parseInt(res.headers['content-length'] || '0', 10);
      let downloaded = 0;
      const file = fs.createWriteStream(destPath);
      res.on('data', (chunk) => {
        downloaded += chunk.length;
        if (totalBytes > 0 && typeof onProgress === 'function') {
          onProgress(Math.round((downloaded / totalBytes) * 100));
        }
      });
      res.pipe(file);
      file.on('finish', () => file.close(() => resolve(destPath)));
      file.on('error', (err) => {
        fs.unlink(destPath, () => {});
        reject(err);
      });
    });
    req.on('error', reject);
  });
}

ipcMain.handle('app:get-version', () => app.getVersion());

ipcMain.handle('app:open-external', (_event, url) => {
  if (typeof url === 'string' && /^https?:\/\//i.test(url)) {
    shell.openExternal(url);
  }
});

ipcMain.handle('app:check-updates', async () => {
  const currentVersion = app.getVersion();
  try {
    const release = await fetchJson(`https://api.github.com/repos/${GITHUB_REPO}/releases/latest`);
    const latestVersion = String(release.tag_name || '').replace(/^v/i, '');
    const hasUpdate = latestVersion && compareVersions(latestVersion, currentVersion) > 0;
    const assets = Array.isArray(release.assets) ? release.assets : [];
    const installerAsset =
      assets.find((a) => /setup.*\.exe$/i.test(a.name)) ||
      assets.find((a) => /\.exe$/i.test(a.name)) ||
      null;

    return {
      ok: true,
      currentVersion,
      latestVersion: latestVersion || currentVersion,
      hasUpdate,
      releaseUrl: release.html_url || `https://github.com/${GITHUB_REPO}/releases`,
      downloadUrl: installerAsset ? installerAsset.browser_download_url : null,
      assetName: installerAsset ? installerAsset.name : null,
      notes: release.body || ''
    };
  } catch (err) {
    return {
      ok: false,
      currentVersion,
      error: err.message
    };
  }
});

ipcMain.handle('app:install-update', async (_event, { downloadUrl, assetName, releaseUrl }) => {
  if (!downloadUrl || !assetName) {
    if (releaseUrl) shell.openExternal(releaseUrl);
    return { ok: true, openedBrowser: true };
  }

  try {
    const destPath = path.join(app.getPath('downloads'), assetName);
    await downloadFile(downloadUrl, destPath, (percent) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('update:progress', { percent });
      }
    });
    const openErr = await shell.openPath(destPath);
    if (openErr) {
      return { ok: false, error: openErr };
    }
    return { ok: true, filePath: destPath };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// ============================================================
// Cloud Saves IPC Handlers (GitHub Private Cloud + Sync Folder)
// ============================================================
ipcMain.handle('cloud:get-config', () => {
  return getSanitizedCloudConfig();
});

ipcMain.handle('cloud:set-auto-sync', (_event, enabled) => {
  const config = loadConfig();
  config.cloudSync.autoSync = Boolean(enabled);
  saveConfig(config);
  return getSanitizedCloudConfig(config);
});

ipcMain.handle('cloud:select-sync-folder', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Select OneDrive / Google Drive / Cloud Sync Folder',
    properties: ['openDirectory']
  });
  if (result.canceled || result.filePaths.length === 0) {
    return { canceled: true };
  }
  const config = loadConfig();
  config.cloudSync.syncFolder = result.filePaths[0];
  saveConfig(config);
  return { canceled: false, cloudConfig: getSanitizedCloudConfig(config) };
});

ipcMain.handle('cloud:set-sync-folder', (_event, folderPath) => {
  const config = loadConfig();
  config.cloudSync.syncFolder = folderPath || '';
  saveConfig(config);
  return getSanitizedCloudConfig(config);
});

ipcMain.handle('cloud:clear-sync-folder', () => {
  const config = loadConfig();
  config.cloudSync.syncFolder = '';
  saveConfig(config);
  return getSanitizedCloudConfig(config);
});

ipcMain.handle('cloud:connect-github', async (_event, { token, repoName }) => {
  const cleanToken = String(token || '').trim();
  const cleanRepo = String(repoName || 'gamevault-cloud-saves').trim() || 'gamevault-cloud-saves';
  if (!cleanToken) {
    return { ok: false, error: 'Please enter a GitHub Personal Access Token.' };
  }
  try {
    const { owner, repo } = await ensureGitHubCloudRepo(cleanToken, cleanRepo);
    const config = loadConfig();
    config.cloudSync.githubOwner = owner;
    config.cloudSync.githubRepo = repo;
    config.cloudSync.githubTokenStored = encryptSecret(cleanToken);
    saveConfig(config);
    return { ok: true, owner, repo, cloudConfig: getSanitizedCloudConfig(config) };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('cloud:disconnect-github', () => {
  const config = loadConfig();
  config.cloudSync.githubOwner = '';
  config.cloudSync.githubTokenStored = '';
  saveConfig(config);
  return getSanitizedCloudConfig(config);
});

ipcMain.handle('cloud:import-google-json', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Import Google OAuth credentials.json',
    properties: ['openFile'],
    filters: [{ name: 'JSON Files', extensions: ['json'] }]
  });
  if (result.canceled || result.filePaths.length === 0) {
    return { canceled: true };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(result.filePaths[0], 'utf8'));
    const block = raw.installed || raw.web || raw;
    if (!block.client_id) {
      return { ok: false, error: 'Invalid Google credentials JSON (missing client_id).' };
    }
    const config = loadConfig();
    config.cloudSync.googleClientId = String(block.client_id).trim();
    if (block.client_secret) {
      config.cloudSync.googleClientSecretStored = encryptSecret(String(block.client_secret).trim());
    }
    saveConfig(config);
    return {
      ok: true,
      clientId: config.cloudSync.googleClientId,
      hasSecret: Boolean(block.client_secret),
      cloudConfig: getSanitizedCloudConfig(config)
    };
  } catch (err) {
    return { ok: false, error: 'Could not read JSON: ' + err.message };
  }
});

ipcMain.handle('cloud:connect-google-drive', async (_event, { clientId, clientSecret }) => {
  const config = loadConfig();
  const resolvedId = String(clientId || config.cloudSync.googleClientId || '').trim();
  const resolvedSecret = String(clientSecret || '').trim() || decryptSecret(config.cloudSync.googleClientSecretStored || '');

  if (!resolvedId) {
    return { ok: false, error: 'Please paste your Google OAuth Client ID or click "Import credentials.json" first.' };
  }

  try {
    const tokens = await signInWithGoogleDrive({
      clientId: resolvedId,
      clientSecret: resolvedSecret,
      openUrlFn: (url) => shell.openExternal(url)
    });

    const folderId = await ensureGameVaultDriveFolder(tokens.accessToken);
    const latest = loadConfig();
    latest.cloudSync.googleClientId = resolvedId;
    if (resolvedSecret) {
      latest.cloudSync.googleClientSecretStored = encryptSecret(resolvedSecret);
    }
    latest.cloudSync.googleAccessTokenStored = encryptSecret(tokens.accessToken);
    if (tokens.refreshToken) {
      latest.cloudSync.googleRefreshTokenStored = encryptSecret(tokens.refreshToken);
    }
    latest.cloudSync.googleExpiresAt = tokens.expiresAt;
    latest.cloudSync.googleEmail = tokens.email;
    latest.cloudSync.googleFolderId = folderId;
    saveConfig(latest);

    return {
      ok: true,
      email: tokens.email,
      cloudConfig: getSanitizedCloudConfig(latest)
    };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('cloud:disconnect-google-drive', () => {
  const config = loadConfig();
  config.cloudSync.googleAccessTokenStored = '';
  config.cloudSync.googleRefreshTokenStored = '';
  config.cloudSync.googleExpiresAt = 0;
  config.cloudSync.googleEmail = '';
  config.cloudSync.googleFolderId = '';
  saveConfig(config);
  return getSanitizedCloudConfig(config);
});

ipcMain.handle('cloud:list-backups', async () => {
  const cloudCfg = await getFreshCloudConfig();
  if (!cloudCfg.isConnected) {
    return { ok: true, backups: [] };
  }
  try {
    const manifest = await readCloudManifest(cloudCfg);
    const backups = Object.values(manifest.games || {}).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return { ok: true, backups };
  } catch (err) {
    return { ok: false, error: err.message, backups: [] };
  }
});

ipcMain.handle('cloud:restore-by-slug', async (_event, slug) => {
  const cloudCfg = await getFreshCloudConfig();
  try {
    const res = await restoreGameSavesFromCloud({
      slug,
      targetSaveFolder: null,
      cloudConfig: cloudCfg,
      safetyBackupDir: getSafetySnapshotDir()
    });
    return res;
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('cloud:restore-all', async () => {
  const cloudCfg = await getFreshCloudConfig();
  if (!cloudCfg.isConnected) {
    return { ok: false, error: 'No cloud sync provider is connected.' };
  }
  try {
    const manifest = await readCloudManifest(cloudCfg);
    const entries = Object.values(manifest.games || {});
    let restoredCount = 0;
    const failed = [];
    for (const entry of entries) {
      try {
        await restoreGameSavesFromCloud({
          slug: entry.slug,
          targetSaveFolder: null,
          cloudConfig: cloudCfg,
          safetyBackupDir: getSafetySnapshotDir()
        });
        restoredCount++;
      } catch (err) {
        failed.push(`${entry.name}: ${err.message}`);
      }
    }
    return { ok: true, restoredCount, total: entries.length, failed };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('game:set-save-folder', async (_event, gameId) => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Select Game Save Folder',
    properties: ['openDirectory']
  });
  if (result.canceled || result.filePaths.length === 0) {
    return { canceled: true };
  }
  const config = loadConfig();
  const meta = config.metadata[gameId] || {};
  meta.saveFolderPath = result.filePaths[0];
  config.metadata[gameId] = meta;
  saveConfig(config);
  return { canceled: false, state: await buildLibraryState() };
});

ipcMain.handle('game:auto-detect-save-folder', async (_event, gameId) => {
  const state = await buildLibraryState();
  const game = state.games.find((g) => g.id === gameId);
  if (!game) return { ok: false };
  const detected = detectSaveFolder(game.name, game.workingDir);
  if (!detected) return { ok: false };
  const config = loadConfig();
  const meta = config.metadata[gameId] || {};
  meta.saveFolderPath = detected;
  config.metadata[gameId] = meta;
  saveConfig(config);
  return { ok: true, saveFolderPath: detected, state: await buildLibraryState() };
});

ipcMain.handle('game:backup-saves', async (_event, gameId) => {
  const state = await buildLibraryState();
  const game = state.games.find((g) => g.id === gameId);
  if (!game) return { ok: false, error: 'Game not found.' };

  const saveFolderPath = game.saveFolderPath;
  if (!saveFolderPath) {
    return { ok: false, error: 'Save folder not found. Click "Set Save Folder" first.' };
  }

  const cloudCfg = await getFreshCloudConfig();
  try {
    const res = await backupGameSavesToCloud({ game, saveFolderPath, cloudConfig: cloudCfg });
    const config = loadConfig();
    const meta = config.metadata[gameId] || {};
    meta.saveFolderPath = saveFolderPath;
    meta.lastCloudBackup = res.updatedAt;
    if (res.contentHash) meta.lastSyncedHash = res.contentHash;
    config.metadata[gameId] = meta;
    saveConfig(config);
    return { ...res, state: await buildLibraryState() };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

ipcMain.handle('game:restore-saves', async (_event, gameId) => {
  const state = await buildLibraryState();
  const game = state.games.find((g) => g.id === gameId);
  if (!game) return { ok: false, error: 'Game not found.' };

  const cloudCfg = await getFreshCloudConfig();
  try {
    const res = await restoreGameSavesFromCloud({
      slug: slugifyGameName(game.name),
      targetSaveFolder: game.saveFolderPath,
      cloudConfig: cloudCfg,
      safetyBackupDir: getSafetySnapshotDir()
    });
    const config = loadConfig();
    const meta = config.metadata[gameId] || {};
    meta.saveFolderPath = res.restoredTo;
    if (res.contentHash) meta.lastSyncedHash = res.contentHash;
    config.metadata[gameId] = meta;
    saveConfig(config);
    return { ...res, state: await buildLibraryState() };
  } catch (err) {
    return { ok: false, error: err.message };
  }
});

// ============================================================
// Windows Defender Firewall Per-Game Internet Control
// ============================================================
ipcMain.handle('game:get-firewall-status', async (_event, gameId) => {
  const blocked = await isGameFirewallBlocked(gameId);
  const config = loadConfig();
  const meta = config.metadata[gameId] || {};
  if (Boolean(meta.firewallBlocked) !== blocked) {
    meta.firewallBlocked = blocked;
    config.metadata[gameId] = meta;
    saveConfig(config);
  }
  return { ok: true, blocked };
});

ipcMain.handle('game:toggle-firewall', async (_event, gameId) => {
  const state = await buildLibraryState();
  const game = state.games.find((g) => g.id === gameId);
  if (!game) return { ok: false, error: 'Game not found.' };

  const currentBlocked = await isGameFirewallBlocked(gameId);
  const targetExe = game.targetPath || game.launchPath;
  const res = await setGameFirewallBlocked(gameId, targetExe, !currentBlocked);

  const config = loadConfig();
  const meta = config.metadata[gameId] || {};
  meta.firewallBlocked = Boolean(res.blocked);
  config.metadata[gameId] = meta;
  saveConfig(config);

  return {
    ...res,
    state: await buildLibraryState()
  };
});

ipcMain.handle('game:set-firewall', async (_event, { gameId, shouldBlock }) => {
  const state = await buildLibraryState();
  const game = state.games.find((g) => g.id === gameId);
  if (!game) return { ok: false, error: 'Game not found.' };

  const targetExe = game.targetPath || game.launchPath;
  const res = await setGameFirewallBlocked(gameId, targetExe, Boolean(shouldBlock));

  const config = loadConfig();
  const meta = config.metadata[gameId] || {};
  meta.firewallBlocked = Boolean(res.blocked);
  config.metadata[gameId] = meta;
  saveConfig(config);

  return { ...res, state: await buildLibraryState() };
});

ipcMain.handle('firewall:browse-exe', async () => {
  const result = await dialog.showOpenDialog(mainWindow, {
    title: 'Select .EXE to Add & Cut Internet (Firewall)',
    properties: ['openFile'],
    filters: [{ name: 'Executables', extensions: ['exe'] }]
  });
  if (result.canceled || result.filePaths.length === 0) {
    return { canceled: true };
  }
  const filePath = result.filePaths[0];
  const dir = path.dirname(filePath);
  const id = makeGameId(filePath);
  const config = loadConfig();
  if (!config.manualGames.some((g) => g.id === id)) {
    config.manualGames.push({
      id,
      name: cleanDisplayName(path.basename(filePath)),
      launchPath: filePath,
      targetPath: filePath,
      workingDir: dir,
      iconSourcePath: filePath,
      sourceFolder: dir,
      type: 'exe',
      localCoverPath: findLocalCoverImage(dir),
      localIconPath: findLocalIconFile(dir)
    });
    saveConfig(config);
  }
  const res = await setGameFirewallBlocked(id, filePath, true);
  const latestCfg = loadConfig();
  const meta = latestCfg.metadata[id] || {};
  meta.firewallBlocked = Boolean(res.blocked);
  latestCfg.metadata[id] = meta;
  saveConfig(latestCfg);
  return { canceled: false, ...res, state: await buildLibraryState() };
});

ipcMain.handle('firewall:allow-all', async () => {
  const state = await buildLibraryState();
  const blockedGames = state.games.filter((g) => g.firewallBlocked);
  let unblockedCount = 0;
  const config = loadConfig();
  for (const g of blockedGames) {
    const res = await setGameFirewallBlocked(g.id, g.targetPath || g.launchPath, false);
    if (!res.blocked) {
      unblockedCount++;
      const meta = config.metadata[g.id] || {};
      meta.firewallBlocked = false;
      config.metadata[g.id] = meta;
    }
  }
  saveConfig(config);
  return { ok: true, unblockedCount, state: await buildLibraryState() };
});

ipcMain.handle('system:open-firewall', () => {
  openWindowsFirewallConsole();
  return { ok: true };
});




