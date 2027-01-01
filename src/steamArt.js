const fs = require('fs');
const path = require('path');
const https = require('https');

function httpsGetBuffer(url, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      { headers: { 'User-Agent': 'GameVault-Launcher/1.1' } },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          return resolve(httpsGetBuffer(res.headers.location, timeoutMs));
        }
        if (res.statusCode !== 200) {
          res.resume();
          return reject(new Error(`HTTP ${res.statusCode}`));
        }
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => resolve(Buffer.concat(chunks)));
      }
    );
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error('Timeout')));
  });
}

async function searchSteamApp(gameName) {
  const cleaned = gameName
    .replace(/\(.*?\)|\[.*?\]/g, ' ')
    .replace(/\b(goty|definitive|ultimate|complete|deluxe|remastered|edition|repack|fitgirl|dodi|codex|elamigos|crack|v\d+[\d.]*)\b/gi, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  const query = cleaned || gameName;
  const url = `https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(query)}&l=english&cc=US`;

  const buf = await httpsGetBuffer(url, 10000);
  const data = JSON.parse(buf.toString('utf8'));
  const items = Array.isArray(data.items) ? data.items : [];
  if (items.length === 0) return null;

  // Pick closest match by normalized name, defaulting to first result
  const normQuery = query.toLowerCase().replace(/[^a-z0-9]/g, '');
  const exact = items.find((item) => {
    const normItem = String(item.name || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    return normItem === normQuery;
  });

  return exact || items[0];
}

async function tryDownloadFirst(urls, destPath) {
  for (const url of urls) {
    if (!url) continue;
    try {
      const buf = await httpsGetBuffer(url, 12000);
      if (buf && buf.length > 1024) {
        fs.writeFileSync(destPath, buf);
        return destPath;
      }
    } catch {
      // Try next fallback URL
    }
  }
  return null;
}

/**
 * Fetches and caches Steam cover (600x900), hero banner, and small icon/capsule for a game.
 * Returns { coverPath, heroPath, iconPath, steamAppId } or null if not found.
 */
async function fetchSteamArtwork(gameId, gameName, cacheRootDir, forceRefresh = false) {
  const gameCacheDir = path.join(cacheRootDir, gameId);
  const coverPath = path.join(gameCacheDir, 'cover.jpg');
  const heroPath = path.join(gameCacheDir, 'hero.jpg');
  const iconPath = path.join(gameCacheDir, 'icon.jpg');
  const metaPath = path.join(gameCacheDir, 'meta.json');

  if (!forceRefresh && fs.existsSync(metaPath)) {
    try {
      const cached = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      return {
        coverPath: fs.existsSync(coverPath) ? coverPath : null,
        heroPath: fs.existsSync(heroPath) ? heroPath : null,
        iconPath: fs.existsSync(iconPath) ? iconPath : null,
        steamAppId: cached.steamAppId || null,
        notFound: Boolean(cached.notFound)
      };
    } catch {
      // Re-fetch if cache metadata is corrupt
    }
  }

  fs.mkdirSync(gameCacheDir, { recursive: true });

  const match = await searchSteamApp(gameName);
  if (!match || !match.id) {
    fs.writeFileSync(metaPath, JSON.stringify({ notFound: true, checkedAt: Date.now() }), 'utf8');
    return { coverPath: null, heroPath: null, iconPath: null, steamAppId: null, notFound: true };
  }

  const appId = match.id;
  const cdnBase = `https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${appId}`;
  const cdnFallback = `https://cdn.cloudflare.steamstatic.com/steam/apps/${appId}`;

  const [savedCover, savedHero, savedIcon] = await Promise.all([
    tryDownloadFirst(
      [
        `${cdnBase}/library_600x900_2x.jpg`,
        `${cdnBase}/library_600x900.jpg`,
        `${cdnFallback}/library_600x900.jpg`,
        `${cdnBase}/header.jpg`
      ],
      coverPath
    ),
    tryDownloadFirst(
      [
        `${cdnBase}/library_hero.jpg`,
        `${cdnFallback}/library_hero.jpg`,
        `${cdnBase}/header.jpg`
      ],
      heroPath
    ),
    tryDownloadFirst(
      [
        match.tiny_image,
        `${cdnBase}/capsule_231x87.jpg`,
        `${cdnBase}/header.jpg`
      ],
      iconPath
    )
  ]);

  fs.writeFileSync(
    metaPath,
    JSON.stringify({ steamAppId: appId, steamName: match.name, checkedAt: Date.now() }, null, 2),
    'utf8'
  );

  return {
    coverPath: savedCover,
    heroPath: savedHero,
    iconPath: savedIcon,
    steamAppId: appId,
    notFound: false
  };
}

function getCachedArtworkPaths(gameId, cacheRootDir) {
  const gameCacheDir = path.join(cacheRootDir, gameId);
  const coverPath = path.join(gameCacheDir, 'cover.jpg');
  const heroPath = path.join(gameCacheDir, 'hero.jpg');
  const iconPath = path.join(gameCacheDir, 'icon.jpg');
  const metaPath = path.join(gameCacheDir, 'meta.json');

  return {
    hasCacheMeta: fs.existsSync(metaPath),
    coverPath: fs.existsSync(coverPath) ? coverPath : null,
    heroPath: fs.existsSync(heroPath) ? heroPath : null,
    iconPath: fs.existsSync(iconPath) ? iconPath : null
  };
}

module.exports = {
  fetchSteamArtwork,
  getCachedArtworkPaths
};
