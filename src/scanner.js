const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// Executables that are almost never the actual game binary
const IGNORED_EXE_PATTERNS = [
  /^unins/i,
  /uninstall/i,
  /^setup/i,
  /^install/i,
  /vcredist/i,
  /dxsetup/i,
  /directx/i,
  /dotnet/i,
  /redist/i,
  /prereq/i,
  /crashhandler/i,
  /crashreport/i,
  /bugreport/i,
  /updater/i,
  /patcher/i,
  /easyanticheat_setup/i,
  /battleye/i,
  /vc_redist/i,
  /ue4prereq/i,
  /ueprereq/i,
  /unitycrashhandler/i,
  /cefprocess/i,
  /webhelper/i,
  /qtwebengine/i,
  /helper\.exe$/i,
  /config\.exe$/i,
  /settings\.exe$/i,
  /benchmark\.exe$/i,
  /server\.exe$/i,
  /dedicated/i,
  /editor\.exe$/i,
  /modmanager/i,
  /7z\.exe$/i,
  /rar\.exe$/i
];

const IGNORED_DIRS = new Set([
  '_commonredist',
  'redist',
  'redistributables',
  'directx',
  'vcredist',
  '__installer',
  'support',
  'docs',
  'manual',
  'soundtrack',
  'ost',
  'artbook',
  'bonus',
  'node_modules',
  '.git',
  'crashpad',
  'logs',
  'saves'
]);

const COVER_IMAGE_NAMES = [
  'cover.jpg', 'cover.jpeg', 'cover.png', 'cover.webp',
  'poster.jpg', 'poster.jpeg', 'poster.png', 'poster.webp',
  'boxart.jpg', 'boxart.png', 'folder.jpg', 'folder.png',
  'banner.jpg', 'banner.png', 'header.jpg', 'header.png'
];

function makeGameId(filePath) {
  return crypto.createHash('sha1').update(filePath.toLowerCase()).digest('hex').slice(0, 12);
}

function cleanDisplayName(rawName) {
  return rawName
    .replace(/\.(exe|lnk|bat|cmd|url)$/i, '')
    .replace(/[-_]+/g, ' ')
    .replace(/\b(win64|win32|x64|x86|shipping|retail|release|portable|repack|v?\d+\.\d+[\d.]*)\b/gi, '')
    .replace(/\s{2,}/g, ' ')
    .trim() || rawName;
}

function isIgnoredExe(fileName) {
  return IGNORED_EXE_PATTERNS.some((pattern) => pattern.test(fileName));
}

function findLocalCoverImage(dirPath) {
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    const lowerMap = new Map();
    for (const entry of entries) {
      if (entry.isFile()) {
        lowerMap.set(entry.name.toLowerCase(), path.join(dirPath, entry.name));
      }
    }
    for (const candidate of COVER_IMAGE_NAMES) {
      if (lowerMap.has(candidate)) {
        return lowerMap.get(candidate);
      }
    }
  } catch {
    // Ignore unreadable directories
  }
  return null;
}

/**
 * Searches a game directory (and common asset subfolders) for a local .ico or game logo .png.
 * Helps when games like Forza Horizon 5 ship an .exe without an embedded icon resource.
 */
function findLocalIconFile(dirPath) {
  const dirsToCheck = [dirPath];
  try {
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const e of entries) {
      if (e.isDirectory() && /^(assets|media|images|icons|content|resources|appx)$/i.test(e.name)) {
        dirsToCheck.push(path.join(dirPath, e.name));
      }
    }
  } catch {
    return null;
  }

  let fallbackPng = null;
  for (const d of dirsToCheck) {
    let files;
    try {
      files = fs.readdirSync(d, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const f of files) {
      if (!f.isFile()) continue;
      const lower = f.name.toLowerCase();
      if (/unins|uninstall|setup|crash|redist/i.test(lower)) continue;
      const full = path.join(d, f.name);

      if (lower.endsWith('.ico')) {
        return full;
      }
      if (
        !fallbackPng &&
        /\.(png|jpg|jpeg|webp)$/i.test(lower) &&
        /(square150x150logo|storelogo|smalllogo|gameicon|appicon|icon|logo|splash)/i.test(lower)
      ) {
        fallbackPng = full;
      }
    }
  }
  return fallbackPng;
}

function collectExesInSubtree(dirPath, depth = 0, maxDepth = 3, results = []) {
  if (depth > maxDepth) return results;
  let entries;
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return results;
  }

  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      if (!IGNORED_DIRS.has(entry.name.toLowerCase()) && !entry.name.startsWith('.')) {
        collectExesInSubtree(fullPath, depth + 1, maxDepth, results);
      }
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (ext === '.exe' && !isIgnoredExe(entry.name)) {
        try {
          const stat = fs.statSync(fullPath);
          results.push({
            filePath: fullPath,
            fileName: entry.name,
            size: stat.size,
            depth
          });
        } catch {
          // Skip inaccessible file
        }
      }
    }
  }
  return results;
}

function scoreExeCandidate(candidate, folderName) {
  const baseName = path.basename(candidate.fileName, '.exe').toLowerCase();
  const normFolder = folderName.toLowerCase().replace(/[^a-z0-9]/g, '');
  const normExe = baseName.replace(/[^a-z0-9]/g, '');

  let score = 0;

  // Prefer executables directly in the game's root folder
  score += Math.max(0, 30 - candidate.depth * 10);

  // Strong bonus if the executable name matches the folder name
  if (normFolder && normExe) {
    if (normExe === normFolder) score += 80;
    else if (normFolder.includes(normExe) || normExe.includes(normFolder)) score += 45;
  }

  // Prefer launcher/game shipping binaries over tiny stubs
  if (/shipping|game/i.test(baseName)) score += 15;
  if (/launcher/i.test(baseName)) score += 10;

  // Larger executables are usually the main game binary
  const sizeMB = candidate.size / (1024 * 1024);
  score += Math.min(40, Math.log10(Math.max(1, sizeMB + 1)) * 20);

  return score;
}

/**
 * Scans a root games folder and discovers games.
 * Supports:
 * 1. Direct .lnk, .exe, .bat, .url files inside the selected folder
 * 2. Subfolders where each subfolder represents an installed game
 */
function scanGamesFolder(rootFolder, resolveShortcutFn) {
  const discovered = [];
  if (!fs.existsSync(rootFolder)) return discovered;

  let entries;
  try {
    entries = fs.readdirSync(rootFolder, { withFileTypes: true });
  } catch {
    return discovered;
  }

  for (const entry of entries) {
    const fullPath = path.join(rootFolder, entry.name);

    if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (!['.exe', '.lnk', '.bat', '.cmd', '.url'].includes(ext)) continue;
      if (ext === '.exe' && isIgnoredExe(entry.name)) continue;

      let targetPath = fullPath;
      let workingDir = rootFolder;
      let iconSourcePath = fullPath;

      if (ext === '.lnk' && typeof resolveShortcutFn === 'function') {
        const shortcut = resolveShortcutFn(fullPath);
        if (shortcut && shortcut.target) {
          targetPath = shortcut.target;
          workingDir = shortcut.cwd || path.dirname(shortcut.target);
          iconSourcePath = shortcut.icon || shortcut.target || fullPath;
        }
      }

      discovered.push({
        id: makeGameId(fullPath),
        name: cleanDisplayName(entry.name),
        launchPath: fullPath,
        targetPath,
        workingDir,
        iconSourcePath,
        sourceFolder: rootFolder,
        type: ext.slice(1),
        localCoverPath: null,
        localIconPath: null
      });
    } else if (entry.isDirectory()) {
      if (IGNORED_DIRS.has(entry.name.toLowerCase()) || entry.name.startsWith('.')) {
        continue;
      }

      const candidates = collectExesInSubtree(fullPath, 0, 3);
      if (candidates.length === 0) continue;

      candidates.sort((a, b) => scoreExeCandidate(b, entry.name) - scoreExeCandidate(a, entry.name));
      const best = candidates[0];
      const localCoverPath = findLocalCoverImage(fullPath);
      const localIconPath = findLocalIconFile(fullPath) || findLocalIconFile(path.dirname(best.filePath));

      discovered.push({
        id: makeGameId(best.filePath),
        name: cleanDisplayName(entry.name),
        launchPath: best.filePath,
        targetPath: best.filePath,
        workingDir: path.dirname(best.filePath),
        iconSourcePath: best.filePath,
        sourceFolder: rootFolder,
        type: 'exe',
        localCoverPath,
        localIconPath
      });
    }
  }

  return discovered;
}

module.exports = {
  scanGamesFolder,
  makeGameId,
  cleanDisplayName,
  findLocalCoverImage,
  findLocalIconFile
};
