const os = require('os');
const { execFile } = require('child_process');

let prevCpuTimes = null;

function getCpuUsagePercent() {
  const cpus = os.cpus();
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    for (const key of Object.keys(cpu.times)) {
      total += cpu.times[key];
    }
    idle += cpu.times.idle;
  }

  if (!prevCpuTimes) {
    prevCpuTimes = { idle, total };
    return 0;
  }

  const idleDiff = idle - prevCpuTimes.idle;
  const totalDiff = total - prevCpuTimes.total;
  prevCpuTimes = { idle, total };

  if (totalDiff <= 0) return 0;
  return Math.max(0, Math.min(100, Math.round((1 - idleDiff / totalDiff) * 100)));
}

function getRamStats() {
  const totalBytes = os.totalmem();
  const freeBytes = os.freemem();
  const usedBytes = Math.max(0, totalBytes - freeBytes);
  const totalGB = +(totalBytes / (1024 ** 3)).toFixed(1);
  const usedGB = +(usedBytes / (1024 ** 3)).toFixed(1);
  const percent = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 100) : 0;
  return { usedGB, totalGB, percent };
}

function runExecFile(cmd, args, timeoutMs = 1800) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout) => {
      if (err || !stdout) return resolve(null);
      resolve(stdout.trim());
    });
  });
}

async function queryNvidiaGpu() {
  const out = await runExecFile(
    'nvidia-smi',
    ['--query-gpu=utilization.gpu,temperature.gpu,memory.used,memory.total,clocks.gr', '--format=csv,noheader,nounits'],
    1500
  );
  if (!out) return null;
  const firstLine = out.split(/\r?\n/)[0] || '';
  const parts = firstLine.split(',').map((s) => parseFloat(s.trim()));
  if (parts.length < 4 || Number.isNaN(parts[0])) return null;

  return {
    usage: Math.round(parts[0]),
    tempC: Number.isNaN(parts[1]) ? null : Math.round(parts[1]),
    vramUsedGB: Number.isNaN(parts[2]) ? null : +(parts[2] / 1024).toFixed(1),
    vramTotalGB: Number.isNaN(parts[3]) ? null : +(parts[3] / 1024).toFixed(1),
    clockMHz: Number.isNaN(parts[4]) ? null : Math.round(parts[4])
  };
}

/**
 * Queries Windows WMI/CIM/LibreHardwareMonitor/OpenHardwareMonitor for CPU temp, RAM temp, and fallback GPU usage.
 */
async function queryWindowsSensors(needGpuUsage) {
  if (process.platform !== 'win32') {
    return { cpuTempC: null, ramTempC: null, gpuUsage: null, gpuTempC: null };
  }

  const psScript = `
$res = @{ cpuTemp = $null; cpuTempSource = $null; ramTemp = $null; gpuTemp = $null; gpuUsage = $null }
try {
  foreach ($ns in @('root\\LibreHardwareMonitor', 'root\\OpenHardwareMonitor')) {
    $sensors = Get-CimInstance -Namespace $ns -ClassName Sensor -ErrorAction SilentlyContinue
    if ($sensors) {
      $temps = $sensors | Where-Object { $_.SensorType -eq 'Temperature' -and $_.Value -gt 5 -and $_.Value -lt 120 }
      $c = $temps | Where-Object { $_.Name -match '^CPU Package$|Core \\(Tctl/Tdie\\)|Tctl/Tdie|CPU \\(Tctl/Tdie\\)' } | Select-Object -First 1
      if (-not $c) { $c = $temps | Where-Object { $_.Name -match 'Core Average|Core Max|CPU Core|CPU Die|Package' } | Select-Object -First 1 }
      if (-not $c) { $c = $temps | Where-Object { $_.Name -match 'CPU' -and $_.Name -notmatch 'Distance' } | Select-Object -First 1 }
      if ($c) {
        $res.cpuTemp = [math]::Round($c.Value)
        $res.cpuTempSource = 'exact'
      }
      $r = $temps | Where-Object { $_.Name -match 'Memory|DIMM|RAM' } | Select-Object -First 1
      if ($r) { $res.ramTemp = [math]::Round($r.Value) }
      $g = $temps | Where-Object { $_.Name -match '^GPU Core$|GPU Hot Spot|GPU' } | Select-Object -First 1
      if ($g) { $res.gpuTemp = [math]::Round($g.Value) }
      break
    }
  }
} catch {}

if ($null -eq $res.cpuTemp) {
  try {
    # Fallback: Windows ACPI Thermal Zone (may report motherboard/chipset temp on some desktops)
    $zones = Get-CimInstance -Namespace root\\cimv2 -ClassName Win32_PerfFormattedData_Counters_ThermalZoneInformation -ErrorAction SilentlyContinue
    $vals = @()
    foreach ($z in $zones) {
      if ($z.HighPrecisionTemperature -and $z.HighPrecisionTemperature -gt 2000 -and $z.HighPrecisionTemperature -ne 3010 -and $z.HighPrecisionTemperature -ne 3000) {
        $c = [math]::Round(($z.HighPrecisionTemperature / 10.0) - 273.15)
        if ($c -ge 25 -and $c -le 115) { $vals += $c }
      } elseif ($z.Temperature -and $z.Temperature -gt 200 -and $z.Temperature -ne 301 -and $z.Temperature -ne 300) {
        $c = [math]::Round($z.Temperature - 273.15)
        if ($c -ge 25 -and $c -le 115) { $vals += $c }
      }
    }
    if ($vals.Count -gt 0) {
      $res.cpuTemp = ($vals | Measure-Object -Maximum).Maximum
      $res.cpuTempSource = 'acpi'
    }
  } catch {}
}

${needGpuUsage ? `
try {
  $gpuSamples = (Get-Counter '\\GPU Engine(*engtype_3D)\\Utilization Percentage' -ErrorAction SilentlyContinue).CounterSamples
  if ($gpuSamples) {
    $sum = ($gpuSamples | Measure-Object -Property CookedValue -Sum).Sum
    $res.gpuUsage = [math]::Min(100, [math]::Round($sum))
  }
} catch {}
` : ''}
$res | ConvertTo-Json -Compress
`;

  const out = await runExecFile(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psScript],
    6000
  );
  if (!out) return { cpuTempC: null, cpuTempSource: null, ramTempC: null, gpuUsage: null, gpuTempC: null };
  try {
    const parsed = JSON.parse(out);
    return {
      cpuTempC: typeof parsed.cpuTemp === 'number' ? parsed.cpuTemp : null,
      cpuTempSource: parsed.cpuTempSource || null,
      ramTempC: typeof parsed.ramTemp === 'number' ? parsed.ramTemp : null,
      gpuTempC: typeof parsed.gpuTemp === 'number' ? parsed.gpuTemp : null,
      gpuUsage: typeof parsed.gpuUsage === 'number' ? parsed.gpuUsage : null
    };
  } catch {
    return { cpuTempC: null, cpuTempSource: null, ramTempC: null, gpuUsage: null, gpuTempC: null };
  }
}

const http = require('http');

function parseTempString(valStr) {
  if (!valStr) return null;
  const m = String(valStr).match(/(\d+(?:[.,]\d+)?)\s*°?\s*C/i);
  if (!m) return null;
  const n = Math.round(parseFloat(m[1].replace(',', '.')));
  return n >= 5 && n <= 120 ? n : null;
}

function queryLhmHttpJson() {
  return new Promise((resolve) => {
    const req = http.get('http://127.0.0.1:8085/data.json', (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return resolve(null);
      }
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        try {
          const root = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          let cpuTemp = null;
          let cpuFallback = null;
          let gpuTemp = null;
          let ramTemp = null;

          function walk(node, pathNames) {
            if (!node) return;
            const text = String(node.Text || '');
            const nextPath = [...pathNames, text];
            const val = parseTempString(node.Value);

            if (val !== null && pathNames.some((p) => /temperatures/i.test(p))) {
              if (/^cpu package$|core \(tctl\/tdie\)|tctl\/tdie|cpu \(tctl\/tdie\)/i.test(text)) {
                cpuTemp = val;
              } else if (cpuFallback === null && /core average|core max|cpu core|cpu die|package/i.test(text) && !/distance/i.test(text)) {
                cpuFallback = val;
              } else if (gpuTemp === null && /^gpu core$|gpu hot spot/i.test(text)) {
                gpuTemp = val;
              } else if (ramTemp === null && /memory|dimm|ram/i.test(text)) {
                ramTemp = val;
              }
            }

            if (Array.isArray(node.Children)) {
              for (const child of node.Children) walk(child, nextPath);
            }
          }

          walk(root, []);
          resolve({
            cpuTempC: cpuTemp !== null ? cpuTemp : cpuFallback,
            gpuTempC: gpuTemp,
            ramTempC: ramTemp
          });
        } catch {
          resolve(null);
        }
      });
    });
    req.on('error', () => resolve(null));
    req.setTimeout(900, () => {
      req.destroy();
      resolve(null);
    });
  });
}

let cachedSensors = { cpuTempC: null, ramTempC: null, gpuTempC: null, gpuUsage: null };
let sensorTickCounter = 0;

async function collectHardwareMetrics() {
  const cpuUsage = getCpuUsagePercent();
  const ram = getRamStats();
  const nv = await queryNvidiaGpu();

  // 1. Try fast 3ms LibreHardwareMonitor local HTTP JSON first
  const lhmHttp = await queryLhmHttpJson();
  if (lhmHttp && (lhmHttp.cpuTempC !== null || lhmHttp.gpuTempC !== null || lhmHttp.ramTempC !== null)) {
    return {
      cpuUsage,
      cpuTempC: lhmHttp.cpuTempC,
      gpuUsage: nv ? nv.usage : cachedSensors.gpuUsage,
      gpuTempC: nv && nv.tempC !== null ? nv.tempC : lhmHttp.gpuTempC,
      vramUsedGB: nv ? nv.vramUsedGB : null,
      vramTotalGB: nv ? nv.vramTotalGB : null,
      ramUsedGB: ram.usedGB,
      ramTotalGB: ram.totalGB,
      ramPercent: ram.percent,
      ramTempC: lhmHttp.ramTempC
    };
  }

  // 2. Fallback to WMI / PowerShell every 2nd tick (~4s)
  if (sensorTickCounter % 2 === 0) {
    cachedSensors = await queryWindowsSensors(!nv);
  }
  sensorTickCounter++;

  return {
    cpuUsage,
    cpuTempC: cachedSensors.cpuTempC,
    gpuUsage: nv ? nv.usage : cachedSensors.gpuUsage,
    gpuTempC: nv && nv.tempC !== null ? nv.tempC : cachedSensors.gpuTempC,
    vramUsedGB: nv ? nv.vramUsedGB : null,
    vramTotalGB: nv ? nv.vramTotalGB : null,
    ramUsedGB: ram.usedGB,
    ramTotalGB: ram.totalGB,
    ramPercent: ram.percent,
    ramTempC: cachedSensors.ramTempC
  };
}

const fs = require('fs');
const path = require('path');

function getBundledLhmPath() {
  const candidates = [
    process.resourcesPath ? path.join(process.resourcesPath, 'lhm', 'LibreHardwareMonitor.exe') : '',
    path.join(__dirname, '..', 'resources', 'lhm', 'LibreHardwareMonitor.exe')
  ];
  return candidates.find((p) => p && fs.existsSync(p)) || null;
}

async function isLhmRunning() {
  if (process.platform !== 'win32') return false;
  const out = await runExecFile('tasklist', ['/FI', 'IMAGENAME eq LibreHardwareMonitor.exe', '/NH'], 2500);
  return Boolean(out && out.toLowerCase().includes('librehardwaremonitor.exe'));
}

async function startBundledLhm() {
  if (process.platform !== 'win32') {
    return { ok: false, error: 'Only supported on Windows.' };
  }
  if (await isLhmRunning()) {
    return { ok: true, alreadyRunning: true };
  }
  const lhmExe = getBundledLhmPath();
  if (!lhmExe) {
    return { ok: false, error: 'Bundled LibreHardwareMonitor not found.' };
  }

  const lhmDir = path.dirname(lhmExe);
  const psCmd = `Start-Process -FilePath '${lhmExe.replace(/'/g, "''")}' -WorkingDirectory '${lhmDir.replace(/'/g, "''")}' -Verb RunAs -WindowStyle Minimized`;
  await runExecFile(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psCmd],
    15000
  );

  // Give LibreHardwareMonitor ~2s to initialize its WMI sensor namespace
  await new Promise((r) => setTimeout(r, 2000));
  sensorTickCounter = 0; // Force immediate sensor refresh on next tick
  const running = await isLhmRunning();
  return { ok: running, running, error: running ? null : 'UAC prompt was cancelled or LibreHardwareMonitor failed to start.' };
}

module.exports = {
  collectHardwareMetrics,
  getBundledLhmPath,
  isLhmRunning,
  startBundledLhm
};
