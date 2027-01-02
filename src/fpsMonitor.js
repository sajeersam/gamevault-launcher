const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn, execFile } = require('child_process');

const SESSION_NAME = 'GameVaultFPS';

const IGNORED_APPS = new Set([
  'dwm.exe',
  'explorer.exe',
  'gamevault.exe',
  'electron.exe',
  'chrome.exe',
  'msedge.exe',
  'firefox.exe',
  'brave.exe',
  'opera.exe',
  'discord.exe',
  'applicationframehost.exe',
  'shellexperiencehost.exe',
  'startmenuexperiencehost.exe',
  'searchhost.exe',
  'textinputhost.exe',
  'lockapp.exe',
  'nvidiaoverlay.exe',
  'nvcontainer.exe',
  'librehardwaremonitor.exe',
  'taskmgr.exe',
  'conhost.exe',
  'windowsterminal.exe',
  'code.exe'
]);

let pmProcess = null;
let tailTimer = null;
let tailFilePath = null;
let tailOffset = 0;
let tailRemainder = '';
let preferredExeLower = null;
let needsElevation = false;
let isElevatedRunning = false;

let colAppIdx = 0;
let colFrameMsIdx = -1;
let headerParsed = false;

// Rolling frame samples: { ts, app, ms }
let frameSamples = [];

function getBundledPresentMonPath() {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'presentmon', 'PresentMon.exe') : '',
    path.join(__dirname, '..', 'resources', 'presentmon', 'PresentMon.exe')
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || null;
}

function setPreferredGameExe(exePathOrName) {
  if (!exePathOrName) {
    preferredExeLower = null;
    return;
  }
  preferredExeLower = path.basename(exePathOrName).toLowerCase();
}

function resetParserState() {
  colAppIdx = 0;
  colFrameMsIdx = -1;
  headerParsed = false;
  tailRemainder = '';
  frameSamples = [];
}

function stripBomAndQuotes(val) {
  return String(val || '').replace(/^\uFEFF/, '').trim().replace(/^"(.*)"$/, '$1').trim();
}

function parseCsvLine(line) {
  const trimmed = line.trim();
  if (!trimmed) return;

  const cols = trimmed.split(',');
  if (!headerParsed) {
    const lowerCols = cols.map((c) => stripBomAndQuotes(c).toLowerCase());
    const appI = lowerCols.findIndex((c) => c === 'application' || c === 'processname');
    const msI = lowerCols.findIndex(
      (c) => c === 'msbetweenpresents' || c === 'frametime' || c === 'msbetweendisplaychange'
    );
    if (appI !== -1 && msI !== -1) {
      colAppIdx = appI;
      colFrameMsIdx = msI;
      headerParsed = true;
    }
    return;
  }

  if (colFrameMsIdx < 0 || cols.length <= Math.max(colAppIdx, colFrameMsIdx)) return;
  const app = stripBomAndQuotes(cols[colAppIdx]).toLowerCase();
  if (!app || IGNORED_APPS.has(app)) return;

  const ms = parseFloat(stripBomAndQuotes(cols[colFrameMsIdx]));
  if (Number.isNaN(ms) || ms <= 0.1 || ms > 2000) return;

  frameSamples.push({ ts: Date.now(), app, ms });
  if (frameSamples.length > 600) {
    frameSamples = frameSamples.slice(-400);
  }
}

function processChunk(text) {
  const combined = tailRemainder + text;
  const lines = combined.split(/\r?\n/);
  tailRemainder = lines.pop() || '';
  for (const line of lines) {
    parseCsvLine(line);
  }
}

function getLatestFps() {
  const now = Date.now();
  // Keep samples from last 2.5 seconds to avoid flickering between file-tail and overlay ticks
  frameSamples = frameSamples.filter((s) => now - s.ts <= 2500);
  if (frameSamples.length < 2) {
    return { fps: null, low1: null, app: null };
  }

  // Pick preferred game if present, otherwise app with most frames in window
  let targetApp = null;
  if (preferredExeLower && frameSamples.some((s) => s.app === preferredExeLower)) {
    targetApp = preferredExeLower;
  } else {
    const counts = new Map();
    for (const s of frameSamples) {
      counts.set(s.app, (counts.get(s.app) || 0) + 1);
    }
    let bestCount = 0;
    for (const [app, cnt] of counts.entries()) {
      if (cnt > bestCount) {
        bestCount = cnt;
        targetApp = app;
      }
    }
  }

  const appFrames = frameSamples.filter((s) => s.app === targetApp).map((s) => s.ms);
  if (appFrames.length < 2) return { fps: null, low1: null, app: null };

  const avgMs = appFrames.reduce((a, b) => a + b, 0) / appFrames.length;
  const fps = Math.max(1, Math.min(999, Math.round(1000 / avgMs)));

  // 1% Low FPS (99th percentile slowest frame time)
  const sorted = [...appFrames].sort((a, b) => a - b);
  const p99Idx = Math.min(sorted.length - 1, Math.floor(sorted.length * 0.99));
  const low1 = Math.max(1, Math.min(fps, Math.round(1000 / sorted[p99Idx])));

  return { fps, low1, app: targetApp };
}

function startFpsMonitor() {
  if (process.platform !== 'win32') return false;
  if (pmProcess || isElevatedRunning) return true;

  const pmExe = getBundledPresentMonPath();
  if (!pmExe) return false;

  resetParserState();
  needsElevation = false;

  try {
    const args = [
      '--output_stdout',
      '--no_console_stats',
      '--v1_metrics',
      '--stop_existing_session',
      '--session_name',
      SESSION_NAME,
      '--no_track_input',
      '--no_track_gpu'
    ];

    const child = spawn(pmExe, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    pmProcess = child;
    let stderrBuf = '';

    child.stdout.on('data', (chunk) => {
      processChunk(chunk.toString('utf8'));
    });

    child.stderr.on('data', (chunk) => {
      stderrBuf += chunk.toString('utf8');
    });

    child.on('exit', () => {
      if (pmProcess === child) pmProcess = null;
      if (/access|privilege|admin|permission|denied|etw/i.test(stderrBuf) || !headerParsed) {
        needsElevation = true;
      }
    });

    child.on('error', () => {
      if (pmProcess === child) pmProcess = null;
      needsElevation = true;
    });

    return true;
  } catch {
    needsElevation = true;
    return false;
  }
}

function readNewTailBytes() {
  if (!tailFilePath || !fs.existsSync(tailFilePath)) return;
  try {
    const stat = fs.statSync(tailFilePath);
    if (stat.size <= tailOffset) return;

    const backlog = stat.size - tailOffset;
    const maxChunk = 256 * 1024;
    let skipPartialFirstLine = false;

    // If tail fell far behind (e.g. high FPS or many apps), jump ahead to stay live
    // once the CSV header has already been parsed.
    if (headerParsed && backlog > 512 * 1024) {
      tailOffset = stat.size - maxChunk;
      tailRemainder = '';
      skipPartialFirstLine = true;
    }

    const readLen = Math.min(stat.size - tailOffset, maxChunk);
    const fd = fs.openSync(tailFilePath, 'r');
    const buf = Buffer.alloc(readLen);
    fs.readSync(fd, buf, 0, readLen, tailOffset);
    fs.closeSync(fd);
    tailOffset += readLen;

    let text = buf.toString('utf8');
    if (skipPartialFirstLine) {
      const nl = text.indexOf('\n');
      if (nl === -1) return;
      text = text.slice(nl + 1);
    }

    processChunk(text);
  } catch {}
}

async function startFpsMonitorElevated() {
  if (process.platform !== 'win32') {
    return { ok: false, error: 'Only supported on Windows.' };
  }
  const pmExe = getBundledPresentMonPath();
  if (!pmExe) {
    return { ok: false, error: 'Bundled PresentMon.exe not found.' };
  }

  stopFpsMonitor();
  resetParserState();

  tailFilePath = path.join(os.tmpdir(), `gamevault_fps_${process.pid}.csv`);
  try { fs.unlinkSync(tailFilePath); } catch {}
  tailOffset = 0;

  const args = [
    '--output_file',
    `"${tailFilePath}"`,
    '--no_console_stats',
    '--v1_metrics',
    '--stop_existing_session',
    '--session_name',
    SESSION_NAME,
    '--no_track_input',
    '--no_track_gpu'
  ].join(' ');

  const psCmd = `Start-Process -FilePath '${pmExe.replace(/'/g, "''")}' -ArgumentList '${args.replace(/'/g, "''")}' -Verb RunAs -WindowStyle Hidden`;

  const launched = await new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psCmd],
      { timeout: 15000, windowsHide: true },
      (err) => resolve(!err)
    );
  });

  if (!launched) {
    isElevatedRunning = false;
    needsElevation = true;
    return { ok: false, error: 'UAC prompt was cancelled or PresentMon could not be launched.' };
  }

  // Poll up to 6 seconds for PresentMon to initialize the ETW session and create the CSV
  let exists = false;
  for (let i = 0; i < 12; i++) {
    if (tailFilePath && fs.existsSync(tailFilePath)) {
      exists = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 500));
  }

  if (!exists) {
    isElevatedRunning = false;
    needsElevation = true;
    return { ok: false, error: 'UAC prompt was cancelled or PresentMon did not start.' };
  }

  isElevatedRunning = true;
  needsElevation = false;

  // Read any initial bytes (including header) immediately, then tail every 400ms
  readNewTailBytes();
  tailTimer = setInterval(readNewTailBytes, 400);

  return { ok: true };
}

function stopFpsMonitor() {
  if (pmProcess) {
    try { pmProcess.kill(); } catch {}
    pmProcess = null;
  }
  if (tailTimer) {
    clearInterval(tailTimer);
    tailTimer = null;
  }
  if (isElevatedRunning) {
    isElevatedRunning = false;
    const pmExe = getBundledPresentMonPath();
    if (pmExe && process.platform === 'win32') {
      execFile(pmExe, ['--terminate_existing_session', '--session_name', SESSION_NAME], { windowsHide: true }, () => {});
    }
  }
  if (tailFilePath) {
    try { fs.unlinkSync(tailFilePath); } catch {}
    tailFilePath = null;
  }
  tailOffset = 0;
  resetParserState();
}

function getFpsStatus() {
  const running = Boolean(pmProcess || isElevatedRunning);
  const needsAdmin = Boolean(needsElevation && !running);
  return {
    bundled: Boolean(getBundledPresentMonPath()),
    running,
    elevated: Boolean(isElevatedRunning),
    needsAdmin,
    needsElevation: needsAdmin
  };
}

module.exports = {
  getBundledPresentMonPath,
  setPreferredGameExe,
  startFpsMonitor,
  startFpsMonitorElevated,
  stopFpsMonitor,
  getLatestFps,
  getFpsStatus
};
