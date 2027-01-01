const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const https = require('https');
const AdmZip = require('adm-zip');
const {
  ensureGameVaultDriveFolder,
  driveUploadOrUpdateFile,
  driveDownloadFileByName
} = require('./googleDrive');

// ============================================================
// Portable Path Placeholders (survives PC reset / new username)
// ============================================================
function getWindowsEnvMap() {
  const home = os.homedir();
  const appData = process.env.APPDATA || path.join(home, 'AppData', 'Roaming');
  const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local');
  const localLow = path.join(home, 'AppData', 'LocalLow');
  const documents = path.join(home, 'Documents');
  const savedGames = path.join(home, 'Saved Games');
  const publicDocs = process.env.PUBLIC ? path.join(process.env.PUBLIC, 'Documents') : 'C:\\Users\\Public\\Documents';

  return [
    { token: '%LOCALAPPDATA%', value: localAppData },
    { token: '%APPDATA%', value: appData },
    { token: '%LOCALLOW%', value: localLow },
    { token: '%SAVEDGAMES%', value: savedGames },
    { token: '%DOCUMENTS%', value: documents },
    { token: '%PUBLICDOCS%', value: publicDocs },
    { token: '%USERPROFILE%', value: home }
  ];
}

function toPortablePath(absPath) {
  if (!absPath) return '';
  const norm = path.normalize(absPath);
  const normLower = norm.toLowerCase();
  for (const { token, value } of getWindowsEnvMap()) {
    const valNorm = path.normalize(value);
    if (normLower.startsWith(valNorm.toLowerCase())) {
      return token + norm.slice(valNorm.length);
    }
  }
  return norm;
}

function fromPortablePath(portablePath) {
  if (!portablePath) return '';
  let resolved = portablePath;
  for (const { token, value } of getWindowsEnvMap()) {
    if (resolved.toUpperCase().startsWith(token)) {
      resolved = value + resolved.slice(token.length);
      break;
    }
  }
  return path.normalize(resolved);
}

function slugifyGameName(name) {
  return (
    String(name || 'game')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'game'
  );
}

// ============================================================
// Smart Save Folder Auto-Detector (Windows)
// ============================================================
const KNOWN_GAME_SAVE_PATHS = [
  { match: /gta\s*v|grand\s*theft\s*auto\s*v/i, paths: ['%DOCUMENTS%\\Rockstar Games\\GTA V\\Profiles', '%APPDATA%\\Goldberg SocialClub Emu Saves\\GTA V'] },
  { match: /red\s*dead\s*redemption\s*2|rdr\s*2/i, paths: ['%DOCUMENTS%\\Rockstar Games\\Red Dead Redemption 2\\Profiles', '%APPDATA%\\Goldberg SocialClub Emu Saves\\RDR2'] },
  { match: /cyberpunk\s*2077/i, paths: ['%SAVEDGAMES%\\CD Projekt Red\\Cyberpunk 2077'] },
  { match: /witcher\s*3/i, paths: ['%DOCUMENTS%\\The Witcher 3\\gamesaves'] },
  { match: /elden\s*ring/i, paths: ['%APPDATA%\\EldenRing'] },
  { match: /forza\s*horizon\s*5/i, paths: ['%PUBLICDOCS%\\OnlineFix\\1551360\\Saves', '%APPDATA%\\Goldberg SteamEmu Saves\\1551360\\remote', '%LOCALAPPDATA%\\Packages\\Microsoft.624F8B84B80_8wekyb3d8bbwe\\SystemAppData\\wgs'] },
  { match: /forza\s*horizon\s*4/i, paths: ['%PUBLICDOCS%\\OnlineFix\\1293830\\Saves', '%APPDATA%\\Goldberg SteamEmu Saves\\1293830\\remote'] },
  { match: /god\s*of\s*war/i, paths: ['%SAVEDGAMES%\\God of War', '%SAVEDGAMES%\\God of War Ragnarök'] },
  { match: /spider[\s-]*man/i, paths: ['%DOCUMENTS%\\Marvel\'s Spider-Man Remastered', '%DOCUMENTS%\\Marvel\'s Spider-Man Miles Morales', '%DOCUMENTS%\\Marvel\'s Spider-Man 2'] },
  { match: /hogwarts\s*legacy/i, paths: ['%LOCALAPPDATA%\\Hogwarts Legacy\\Saved\\SaveGames'] },
  { match: /sekiro/i, paths: ['%APPDATA%\\Sekiro'] },
  { match: /dark\s*souls\s*3|dark\s*souls\s*iii/i, paths: ['%APPDATA%\\DarkSoulsIII'] },
  { match: /resident\s*evil/i, paths: ['%PUBLICDOCS%\\Steam\\CODEX'] },
  { match: /fifa\s*23|fc\s*24|fc\s*25/i, paths: ['%DOCUMENTS%\\FIFA 23', '%DOCUMENTS%\\FC 24', '%DOCUMENTS%\\FC 25'] },
  { match: /hollow\s*knight/i, paths: ['%LOCALLOW%\\Team Cherry\\Hollow Knight'] },
  { match: /minecraft/i, paths: ['%APPDATA%\\.minecraft\\saves'] },
  { match: /stardew\s*valley/i, paths: ['%APPDATA%\\StardewValley\\Saves'] },
  { match: /ghost\s*of\s*tsushima/i, paths: ['%DOCUMENTS%\\Ghost of Tsushima DIRECTOR\'S CUT'] },
  { match: /last\s*of\s*us/i, paths: ['%SAVEDGAMES%\\The Last of Us Part I\\users'] },
  { match: /uncharted/i, paths: ['%SAVEDGAMES%\\Uncharted Legacy of Thieves Collection\\users'] },
  { match: /days\s*gone/i, paths: ['%LOCALAPPDATA%\\BendGame\\Saved'] },
  { match: /horizon\s*zero\s*dawn/i, paths: ['%DOCUMENTS%\\Horizon Zero Dawn\\Saved Game'] },
  { match: /horizon\s*forbidden\s*west/i, paths: ['%DOCUMENTS%\\Horizon Forbidden West Complete Edition'] },
  { match: /skyrim/i, paths: ['%DOCUMENTS%\\My Games\\Skyrim Special Edition\\Saves', '%DOCUMENTS%\\My Games\\Skyrim\\Saves'] },
  { match: /fallout\s*4/i, paths: ['%DOCUMENTS%\\My Games\\Fallout4\\Saves'] },
  { match: /starfield/i, paths: ['%DOCUMENTS%\\My Games\\Starfield\\Saves'] },
  { match: /baldur.?s\s*gate\s*3/i, paths: ['%LOCALAPPDATA%\\Larian Studios\\Baldur\'s Gate 3\\PlayerProfiles'] },
  { match: /assassin.?s\s*creed/i, paths: ['%DOCUMENTS%\\Assassin\'s Creed Valhalla', '%DOCUMENTS%\\Assassin\'s Creed Odyssey', '%DOCUMENTS%\\Assassin\'s Creed Mirage'] },
  { match: /need\s*for\s*speed|nfs/i, paths: ['%DOCUMENTS%\\Need For Speed Heat\\SaveGame', '%DOCUMENTS%\\Need For Speed(TM) Unbound\\SaveGame'] },
  { match: /tekken\s*8/i, paths: ['%LOCALAPPDATA%\\TEKKEN 8\\Saved\\SaveGames'] }
];

const IGNORED_SYSTEM_DIRS = new Set([
  'microsoft', 'windows', 'google', 'chrome', 'edge', 'mozilla', 'firefox', 'brave', 'opera',
  'discord', 'slack', 'telegram', 'whatsapp', 'spotify', 'vlc', 'obs-studio', 'adobe',
  'nvidia', 'nvidia corporation', 'amd', 'intel', 'temp', 'tmp', 'cache', 'crashdumps',
  'd3dscache', 'packages', 'programs', 'npm', 'npm-cache', 'yarn', 'pnpm', 'pip', 'git',
  'vscode', 'code', 'cursor', 'antigravity', 'gamevault-launcher', 'gamevault', 'gamevaultsaves',
  'electron', 'squirreltemp', 'onedrive', 'dropbox', 'icloud', 'zoom', 'teams', 'skype',
  'my music', 'my pictures', 'my videos', 'downloads', 'desktop', 'favorites', 'links'
]);

const SAVE_FILE_EXT_RE = /\.(sav|save|dat|bin|slot|profile|sl2|fos|ess|srm|mcr|sg|gam|bak|json|xml|ini|cfg|vdf|progress)$/i;
const SAVE_DIR_HINT_RE = /(save|saves|savegame|savegames|saved|profile|profiles|slot|userdata|remote|my games)/i;
const JUNK_DIR_HINT_RE = /(shader|shadercache|webcache|gpucache|code cache|logs?|crash|dump|temp|tmp|telemetry|analytics)/i;

function getWindowsSaveSearchRoots() {
  const home = os.homedir();
  return [
    path.join(home, 'Saved Games'),
    path.join(home, 'Documents', 'My Games'),
    path.join(home, 'Documents'),
    process.env.APPDATA || path.join(home, 'AppData', 'Roaming'),
    process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'),
    path.join(home, 'AppData', 'LocalLow'),
    process.env.PUBLIC ? path.join(process.env.PUBLIC, 'Documents') : ''
  ].filter((d) => d && fs.existsSync(d));
}

function detectSaveFolder(gameName, gameWorkingDir) {
  // 1. Check known game paths first
  for (const entry of KNOWN_GAME_SAVE_PATHS) {
    if (entry.match.test(gameName)) {
      for (const p of entry.paths) {
        const resolved = fromPortablePath(p);
        if (fs.existsSync(resolved)) return resolved;
      }
    }
  }

  // 2. Fuzzy search common Windows save root directories
  const normGame = String(gameName || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (!normGame || normGame.length < 3) return null;

  const searchRoots = getWindowsSaveSearchRoots();
  for (const root of searchRoots) {
    try {
      const entries = fs.readdirSync(root, { withFileTypes: true });
      for (const e of entries) {
        if (!e.isDirectory()) continue;
        if (IGNORED_SYSTEM_DIRS.has(e.name.toLowerCase())) continue;
        const normDir = e.name.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (normDir.length >= 3 && (normDir === normGame || normDir.includes(normGame) || normGame.includes(normDir))) {
          return path.join(root, e.name);
        }
      }
    } catch {
      // Ignore permission errors
    }
  }

  // 3. Check inside game's own directory for a Saves folder
  if (gameWorkingDir && fs.existsSync(gameWorkingDir)) {
    for (const candidate of ['Saves', 'Save', 'SaveGames', 'savegame', 'Profile', 'UserData']) {
      const full = path.join(gameWorkingDir, candidate);
      if (fs.existsSync(full) && fs.statSync(full).isDirectory()) {
        return full;
      }
    }
  }

  return null;
}

/**
 * Automatically discovers where a game wrote its save files during a play session.
 * Scans standard Windows save roots + game directory for folders modified after `sinceTimestamp`.
 */
function discoverModifiedSaveFolder(sinceTimestamp, gameName, gameWorkingDir, customRoots = null) {
  const cutoffMs = Math.max(0, (sinceTimestamp || Date.now()) - 5000);
  const roots = Array.isArray(customRoots)
    ? customRoots.filter((d) => d && fs.existsSync(d))
    : [...getWindowsSaveSearchRoots(), ...(gameWorkingDir && fs.existsSync(gameWorkingDir) ? [gameWorkingDir] : [])];

  const gameTokens = String(gameName || '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !['the', 'and', 'edition', 'game', 'part'].includes(t));

  const folderScores = new Map(); // folderPath -> { score, recentFiles, newestMtime }

  function walk(dir, depth, maxDepth, isGameRoot) {
    if (depth > maxDepth) return;
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }

    let recentFileCount = 0;
    let saveExtCount = 0;
    let newestMtime = 0;

    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      const lower = entry.name.toLowerCase();

      if (entry.isDirectory()) {
        if (lower.startsWith('.')) continue;
        if (!isGameRoot && depth === 0 && IGNORED_SYSTEM_DIRS.has(lower)) continue;
        if (JUNK_DIR_HINT_RE.test(lower)) continue;
        walk(full, depth + 1, maxDepth, isGameRoot);
      } else if (entry.isFile() && depth >= 1) {
        try {
          const stat = fs.statSync(full);
          if (stat.mtimeMs >= cutoffMs && stat.size > 0 && stat.size < 45 * 1024 * 1024) {
            if (!/\.(log|tmp|lock|dmp|exe|dll|pak)$/i.test(lower)) {
              recentFileCount++;
              if (SAVE_FILE_EXT_RE.test(lower)) saveExtCount++;
              if (stat.mtimeMs > newestMtime) newestMtime = stat.mtimeMs;
            }
          }
        } catch {}
      }
    }

    if (recentFileCount > 0 && depth >= 1) {
      const lowerPath = dir.toLowerCase();

      let score = recentFileCount * 10 + saveExtCount * 20;
      if (SAVE_DIR_HINT_RE.test(lowerPath)) score += 40;
      for (const tok of gameTokens) {
        if (lowerPath.includes(tok)) score += 50;
      }
      if (isGameRoot && SAVE_DIR_HINT_RE.test(lowerPath)) score += 25;

      folderScores.set(dir, { score, recentFiles: recentFileCount, newestMtime });
    }
  }

  for (const r of roots) {
    const isGameRoot = Boolean(gameWorkingDir && path.resolve(r) === path.resolve(gameWorkingDir));
    walk(r, 0, 4, isGameRoot);
  }

  if (folderScores.size === 0) return null;

  const ranked = Array.from(folderScores.entries()).sort(
    (a, b) => b[1].score - a[1].score || b[1].newestMtime - a[1].newestMtime
  );
  return ranked[0][0];
}

function detectLocalCloudFolders() {
  const home = os.homedir();
  const candidates = [
    { label: 'OneDrive', path: process.env.OneDrive || path.join(home, 'OneDrive') },
    { label: 'OneDrive Personal', path: process.env.OneDriveConsumer || '' },
    { label: 'Google Drive', path: path.join(home, 'Google Drive') },
    { label: 'Google Drive (G:)', path: 'G:\\My Drive' },
    { label: 'Dropbox', path: path.join(home, 'Dropbox') }
  ];
  return candidates.filter((c) => c.path && fs.existsSync(c.path));
}

// ============================================================
// Zip & Safe Restore Helpers
// ============================================================
function packSaveFolderToBuffer(saveFolderPath) {
  if (!saveFolderPath || !fs.existsSync(saveFolderPath)) {
    throw new Error('Save folder does not exist.');
  }
  const zip = new AdmZip();
  let fileCount = 0;

  function addDirRecursive(currentDir, zipPrefix) {
    const entries = fs.readdirSync(currentDir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(currentDir, entry.name);
      const relPath = zipPrefix ? `${zipPrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        addDirRecursive(fullPath, relPath);
      } else if (entry.isFile()) {
        try {
          const stat = fs.statSync(fullPath);
          // Skip huge crash dumps / temp files (> 45 MB)
          if (stat.size > 45 * 1024 * 1024) continue;
          const data = fs.readFileSync(fullPath);
          zip.addFile(relPath, data);
          fileCount++;
        } catch {
          // Skip locked files
        }
      }
    }
  }

  addDirRecursive(saveFolderPath, '');
  if (fileCount === 0) {
    throw new Error('Save folder is empty (no files to back up).');
  }

  const buffer = zip.toBuffer();
  const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
  return { buffer, fileCount, sizeBytes: buffer.length, sha256 };
}

function restoreSaveBufferToFolder(zipBuffer, targetFolderPath, safetyBackupDir, gameSlug) {
  if (!targetFolderPath) {
    throw new Error('Target save folder path is not set.');
  }

  // Create safety snapshot if target folder already has files
  if (fs.existsSync(targetFolderPath)) {
    try {
      const existing = fs.readdirSync(targetFolderPath);
      if (existing.length > 0 && safetyBackupDir) {
        fs.mkdirSync(safetyBackupDir, { recursive: true });
        const snap = new AdmZip();
        snap.addLocalFolder(targetFolderPath);
        const snapName = `${gameSlug || 'save'}-pre-restore-${Date.now()}.zip`;
        snap.writeZip(path.join(safetyBackupDir, snapName));
      }
    } catch {
      // Best-effort safety snapshot
    }
  }

  fs.mkdirSync(targetFolderPath, { recursive: true });
  const zip = new AdmZip(zipBuffer);
  zip.extractAllTo(targetFolderPath, true);
  return { restoredTo: targetFolderPath, entryCount: zip.getEntries().length };
}

function isFolderEmpty(dirPath) {
  if (!dirPath || !fs.existsSync(dirPath)) return true;
  try {
    return fs.readdirSync(dirPath).length === 0;
  } catch {
    return true;
  }
}

/**
 * Computes deterministic content hash, file count, total bytes, and newest mtime for a save folder.
 */
function getLocalSaveStats(saveFolderPath) {
  if (!saveFolderPath || !fs.existsSync(saveFolderPath)) {
    return { exists: false, empty: true, fileCount: 0, totalBytes: 0, newestMtime: 0, contentHash: null };
  }

  const files = [];
  function walk(dir, prefix) {
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) {
        walk(full, rel);
      } else if (e.isFile()) {
        try {
          const stat = fs.statSync(full);
          if (stat.size <= 45 * 1024 * 1024) {
            files.push({ full, rel, size: stat.size, mtimeMs: stat.mtimeMs });
          }
        } catch {}
      }
    }
  }

  walk(saveFolderPath, '');
  if (files.length === 0) {
    return { exists: true, empty: true, fileCount: 0, totalBytes: 0, newestMtime: 0, contentHash: null };
  }

  files.sort((a, b) => a.rel.localeCompare(b.rel));
  const hash = crypto.createHash('sha256');
  let totalBytes = 0;
  let newestMtime = 0;
  for (const f of files) {
    totalBytes += f.size;
    if (f.mtimeMs > newestMtime) newestMtime = f.mtimeMs;
    hash.update(f.rel + '\0');
    try { hash.update(fs.readFileSync(f.full)); } catch {}
  }

  return {
    exists: true,
    empty: false,
    fileCount: files.length,
    totalBytes,
    newestMtime,
    contentHash: hash.digest('hex')
  };
}

/**
 * Compares local save state against Cloud Manifest before launching a game.
 * Returns status: 'no_cloud' | 'auto_restore' | 'in_sync' | 'local_newer' | 'conflict'
 */
async function checkCloudConflict({ gameName, saveFolderPath, lastSyncedHash, cloudConfig }) {
  const manifest = await readCloudManifest(cloudConfig);
  const slug = slugifyGameName(gameName);
  const cloudEntry = manifest.games && manifest.games[slug];
  if (!cloudEntry) {
    return { status: 'no_cloud', slug };
  }

  const resolvedPath = saveFolderPath || (cloudEntry.portableSavePath ? fromPortablePath(cloudEntry.portableSavePath) : null);
  const localStats = getLocalSaveStats(resolvedPath);

  if (!localStats.exists || localStats.empty) {
    return { status: 'auto_restore', slug, cloudEntry, localStats, resolvedPath };
  }

  if (cloudEntry.contentHash && localStats.contentHash === cloudEntry.contentHash) {
    return { status: 'in_sync', slug, cloudEntry, localStats, resolvedPath };
  }

  // Conflict cases:
  // 1. Fresh PC / never synced from this GameVault install, yet both Cloud and Local have saves
  // 2. Cloud backup is newer than local files
  // 3. Cloud backup changed since this PC last synced (e.g., played on another PC)
  const freshInstallWithLocalSave = !lastSyncedHash;
  const cloudIsNewer = (cloudEntry.updatedAt || 0) > (localStats.newestMtime || 0) + 5000;
  const cloudChangedElsewhere = Boolean(lastSyncedHash && cloudEntry.contentHash && lastSyncedHash !== cloudEntry.contentHash);

  if (freshInstallWithLocalSave || cloudIsNewer || cloudChangedElsewhere) {
    const reason = freshInstallWithLocalSave
      ? 'This PC has a local save that has not been synced with your Cloud save yet (possible fresh install or reset).'
      : cloudIsNewer
      ? 'Your Cloud save is newer than the local save on this PC.'
      : 'Your Cloud save was updated on another PC or session.';
    return { status: 'conflict', slug, cloudEntry, localStats, resolvedPath, reason };
  }

  return { status: 'local_newer', slug, cloudEntry, localStats, resolvedPath };
}

// ============================================================
// GitHub Private Repository Cloud API
// ============================================================
function githubApiRequest(method, apiPath, token, bodyObj = null) {
  return new Promise((resolve, reject) => {
    const payload = bodyObj ? JSON.stringify(bodyObj) : null;
    const headers = {
      'User-Agent': 'GameVault-CloudSaves/1.3',
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${token}`
    };
    if (payload) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }

    const req = https.request(
      { hostname: 'api.github.com', path: apiPath, method, headers },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = text ? JSON.parse(text) : null; } catch {}
          if (res.statusCode >= 200 && res.statusCode < 300) {
            resolve({ status: res.statusCode, data: json });
          } else {
            const msg = (json && json.message) || `GitHub API HTTP ${res.statusCode}`;
            const err = new Error(msg);
            err.status = res.statusCode;
            reject(err);
          }
        });
      }
    );
    req.on('error', reject);
    req.setTimeout(25000, () => req.destroy(new Error('GitHub request timed out')));
    if (payload) req.write(payload);
    req.end();
  });
}

async function ensureGitHubCloudRepo(token, repoName = 'gamevault-cloud-saves') {
  const { data: user } = await githubApiRequest('GET', '/user', token);
  const owner = user.login;
  try {
    await githubApiRequest('GET', `/repos/${owner}/${repoName}`, token);
  } catch (err) {
    if (err.status === 404) {
      await githubApiRequest('POST', '/user/repos', token, {
        name: repoName,
        description: 'Private cloud save backups managed by GameVault Launcher',
        private: true,
        auto_init: true
      });
    } else {
      throw err;
    }
  }
  return { owner, repo: repoName };
}

async function githubGetFile(token, owner, repo, filePath) {
  try {
    const { data } = await githubApiRequest('GET', `/repos/${owner}/${repo}/contents/${encodeURI(filePath)}`, token);
    const content = data.content ? Buffer.from(data.content.replace(/\n/g, ''), 'base64') : null;
    return { exists: true, sha: data.sha, buffer: content, downloadUrl: data.download_url };
  } catch (err) {
    if (err.status === 404) return { exists: false, sha: null, buffer: null };
    throw err;
  }
}

async function githubPutFile(token, owner, repo, filePath, buffer, message) {
  const existing = await githubGetFile(token, owner, repo, filePath);
  const body = {
    message,
    content: buffer.toString('base64')
  };
  if (existing.exists && existing.sha) {
    body.sha = existing.sha;
  }
  await githubApiRequest('PUT', `/repos/${owner}/${repo}/contents/${encodeURI(filePath)}`, token, body);
}

// ============================================================
// Unified Cloud Sync Operations (Google Drive + Folder + GitHub)
// ============================================================
async function readCloudManifest(cloudConfig) {
  const merged = { version: 1, games: {} };

  function mergeGames(gamesObj, providerName) {
    if (!gamesObj || typeof gamesObj !== 'object') return;
    for (const [slug, info] of Object.entries(gamesObj)) {
      const existing = merged.games[slug];
      if (!existing || (info.updatedAt || 0) >= (existing.updatedAt || 0)) {
        const providers = existing ? Array.from(new Set([...existing.providers, providerName])) : [providerName];
        merged.games[slug] = { ...info, providers };
      } else {
        existing.providers = Array.from(new Set([...existing.providers, providerName]));
      }
    }
  }

  // 1. Read from Local/OneDrive/Google Drive sync folder
  if (cloudConfig.syncFolder && fs.existsSync(cloudConfig.syncFolder)) {
    const mPath = path.join(cloudConfig.syncFolder, 'GameVaultSaves', 'manifest.json');
    if (fs.existsSync(mPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(mPath, 'utf8'));
        mergeGames(parsed && parsed.games, 'Cloud Folder');
      } catch {}
    }
  }

  // 2. Read from Direct Google Drive API
  if (cloudConfig.googleDriveAccessToken) {
    try {
      const folderId = cloudConfig.googleFolderId || (await ensureGameVaultDriveFolder(cloudConfig.googleDriveAccessToken));
      const file = await driveDownloadFileByName(cloudConfig.googleDriveAccessToken, folderId, 'manifest.json');
      if (file.exists && file.buffer) {
        const parsed = JSON.parse(file.buffer.toString('utf8'));
        mergeGames(parsed && parsed.games, 'Google Drive');
      }
    } catch {
      // Offline or token issue
    }
  }

  // 3. Read from GitHub Private Cloud
  if (cloudConfig.githubToken && cloudConfig.githubOwner && cloudConfig.githubRepo) {
    try {
      const file = await githubGetFile(cloudConfig.githubToken, cloudConfig.githubOwner, cloudConfig.githubRepo, 'manifest.json');
      if (file.exists && file.buffer) {
        const parsed = JSON.parse(file.buffer.toString('utf8'));
        mergeGames(parsed && parsed.games, 'GitHub Cloud');
      }
    } catch {
      // Offline or token issue
    }
  }

  return merged;
}

async function backupGameSavesToCloud({ game, saveFolderPath, cloudConfig }) {
  const hasFolder = Boolean(cloudConfig.syncFolder);
  const hasGoogleDrive = Boolean(cloudConfig.googleDriveAccessToken);
  const hasGitHub = Boolean(cloudConfig.githubToken && cloudConfig.githubOwner && cloudConfig.githubRepo);
  if (!hasFolder && !hasGoogleDrive && !hasGitHub) {
    throw new Error('No Cloud Sync provider configured. Open Cloud Saves settings to connect Google Drive, OneDrive, or GitHub.');
  }

  const slug = slugifyGameName(game.name);
  const localStats = getLocalSaveStats(saveFolderPath);
  const packed = packSaveFolderToBuffer(saveFolderPath);
  const now = Date.now();
  const entryMeta = {
    slug,
    gameId: game.id,
    name: game.name,
    portableSavePath: toPortablePath(saveFolderPath),
    fileCount: packed.fileCount,
    sizeBytes: packed.sizeBytes,
    sha256: packed.sha256,
    contentHash: localStats.contentHash,
    updatedAt: now,
    zipFile: `saves/${slug}.zip`
  };

  const syncedProviders = [];
  const errors = [];

  // 1. Sync to Direct Google Drive (keep rolling _prev.zip backup copy before overwriting)
  if (hasGoogleDrive) {
    try {
      const folderId = cloudConfig.googleFolderId || (await ensureGameVaultDriveFolder(cloudConfig.googleDriveAccessToken));
      try {
        const prevFile = await driveDownloadFileByName(cloudConfig.googleDriveAccessToken, folderId, `${slug}.zip`);
        if (prevFile.exists && prevFile.buffer && prevFile.buffer.length > 0) {
          await driveUploadOrUpdateFile(
            cloudConfig.googleDriveAccessToken,
            folderId,
            `${slug}_prev.zip`,
            prevFile.buffer,
            'application/zip'
          );
        }
      } catch {}

      await driveUploadOrUpdateFile(
        cloudConfig.googleDriveAccessToken,
        folderId,
        `${slug}.zip`,
        packed.buffer,
        'application/zip'
      );

      let manifest = { version: 1, games: {} };
      const existingManifest = await driveDownloadFileByName(cloudConfig.googleDriveAccessToken, folderId, 'manifest.json');
      if (existingManifest.exists && existingManifest.buffer) {
        try { manifest = JSON.parse(existingManifest.buffer.toString('utf8')); } catch {}
      }
      manifest.games = manifest.games || {};
      manifest.games[slug] = entryMeta;
      await driveUploadOrUpdateFile(
        cloudConfig.googleDriveAccessToken,
        folderId,
        'manifest.json',
        Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'),
        'application/json'
      );
      syncedProviders.push('Google Drive');
    } catch (err) {
      errors.push(`Google Drive: ${err.message}`);
    }
  }

  // 2. Sync to OneDrive / Google Drive / Local Sync Folder (keep _prev.zip backup)
  if (hasFolder) {
    try {
      const rootDir = path.join(cloudConfig.syncFolder, 'GameVaultSaves');
      const savesDir = path.join(rootDir, 'saves');
      fs.mkdirSync(savesDir, { recursive: true });
      const targetZip = path.join(savesDir, `${slug}.zip`);
      if (fs.existsSync(targetZip)) {
        try { fs.copyFileSync(targetZip, path.join(savesDir, `${slug}_prev.zip`)); } catch {}
      }
      fs.writeFileSync(targetZip, packed.buffer);

      const mPath = path.join(rootDir, 'manifest.json');
      let manifest = { version: 1, games: {} };
      if (fs.existsSync(mPath)) {
        try { manifest = JSON.parse(fs.readFileSync(mPath, 'utf8')); } catch {}
      }
      manifest.games = manifest.games || {};
      manifest.games[slug] = entryMeta;
      fs.writeFileSync(mPath, JSON.stringify(manifest, null, 2), 'utf8');
      syncedProviders.push('Cloud Folder');
    } catch (err) {
      errors.push(`Cloud Folder: ${err.message}`);
    }
  }

  // 3. Sync to GitHub Private Cloud
  if (hasGitHub) {
    try {
      if (packed.sizeBytes > 45 * 1024 * 1024) {
        throw new Error('Save archive exceeds 45 MB GitHub API limit (use Google Drive or OneDrive for huge saves).');
      }
      await githubPutFile(
        cloudConfig.githubToken,
        cloudConfig.githubOwner,
        cloudConfig.githubRepo,
        `saves/${slug}.zip`,
        packed.buffer,
        `Backup saves for ${game.name}`
      );

      let manifest = { version: 1, games: {} };
      const existingManifest = await githubGetFile(
        cloudConfig.githubToken,
        cloudConfig.githubOwner,
        cloudConfig.githubRepo,
        'manifest.json'
      );
      if (existingManifest.exists && existingManifest.buffer) {
        try { manifest = JSON.parse(existingManifest.buffer.toString('utf8')); } catch {}
      }
      manifest.games = manifest.games || {};
      manifest.games[slug] = entryMeta;
      await githubPutFile(
        cloudConfig.githubToken,
        cloudConfig.githubOwner,
        cloudConfig.githubRepo,
        'manifest.json',
        Buffer.from(JSON.stringify(manifest, null, 2), 'utf8'),
        `Update cloud save manifest for ${game.name}`
      );
      syncedProviders.push('GitHub Cloud');
    } catch (err) {
      errors.push(`GitHub Cloud: ${err.message}`);
    }
  }

  if (syncedProviders.length === 0) {
    throw new Error(errors.join('; ') || 'Cloud backup failed.');
  }

  return {
    ok: true,
    slug,
    updatedAt: now,
    fileCount: packed.fileCount,
    sizeBytes: packed.sizeBytes,
    contentHash: localStats.contentHash,
    syncedProviders,
    warnings: errors
  };
}

async function restoreGameSavesFromCloud({ slug, targetSaveFolder, cloudConfig, safetyBackupDir }) {
  const manifest = await readCloudManifest(cloudConfig);
  const entry = manifest.games[slug];
  const resolvedTarget = targetSaveFolder || (entry && entry.portableSavePath ? fromPortablePath(entry.portableSavePath) : null);

  if (!resolvedTarget) {
    throw new Error('Save folder path is unknown. Please set the game save folder first.');
  }

  let zipBuffer = null;
  let sourceProvider = null;

  // 1. Try Direct Google Drive first if connected
  if (cloudConfig.googleDriveAccessToken) {
    try {
      const folderId = cloudConfig.googleFolderId || (await ensureGameVaultDriveFolder(cloudConfig.googleDriveAccessToken));
      const gFile = await driveDownloadFileByName(cloudConfig.googleDriveAccessToken, folderId, `${slug}.zip`);
      if (gFile.exists && gFile.buffer) {
        zipBuffer = gFile.buffer;
        sourceProvider = 'Google Drive';
      }
    } catch {}
  }

  // 2. Fallback to Local / OneDrive / Google Drive Sync Folder
  if (!zipBuffer && cloudConfig.syncFolder) {
    const localZip = path.join(cloudConfig.syncFolder, 'GameVaultSaves', 'saves', `${slug}.zip`);
    if (fs.existsSync(localZip)) {
      zipBuffer = fs.readFileSync(localZip);
      sourceProvider = 'Cloud Folder';
    }
  }

  // 3. Fallback to GitHub Private Cloud
  if (!zipBuffer && cloudConfig.githubToken && cloudConfig.githubOwner && cloudConfig.githubRepo) {
    try {
      const ghFile = await githubGetFile(
        cloudConfig.githubToken,
        cloudConfig.githubOwner,
        cloudConfig.githubRepo,
        `saves/${slug}.zip`
      );
      if (ghFile.exists && ghFile.buffer) {
        zipBuffer = ghFile.buffer;
        sourceProvider = 'GitHub Cloud';
      }
    } catch {}
  }

  if (!zipBuffer) {
    throw new Error('No cloud backup found for this game yet.');
  }

  const result = restoreSaveBufferToFolder(zipBuffer, resolvedTarget, safetyBackupDir, slug);
  const restoredStats = getLocalSaveStats(result.restoredTo);
  return {
    ok: true,
    sourceProvider,
    restoredTo: result.restoredTo,
    entryCount: result.entryCount,
    contentHash: restoredStats.contentHash
  };
}

module.exports = {
  toPortablePath,
  fromPortablePath,
  slugifyGameName,
  detectSaveFolder,
  discoverModifiedSaveFolder,
  detectLocalCloudFolders,
  packSaveFolderToBuffer,
  restoreSaveBufferToFolder,
  isFolderEmpty,
  getLocalSaveStats,
  checkCloudConflict,
  ensureGitHubCloudRepo,
  readCloudManifest,
  backupGameSavesToCloud,
  restoreGameSavesFromCloud
};
