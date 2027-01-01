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
 * Queries Windows WMI/LibreHardwareMonitor/OpenHardwareMonitor for CPU temp, RAM temp, and fallback GPU usage.
 */
async function queryWindowsSensors(needGpuUsage) {
  if (process.platform !== 'win32') {
    return { cpuTempC: null, ramTempC: null, gpuUsage: null, gpuTempC: null };
  }

  const psScript = `
$res = @{ cpuTemp = $null; ramTemp = $null; gpuTemp = $null; gpuUsage = $null }
try {
  foreach ($ns in @('root\\LibreHardwareMonitor', 'root\\OpenHardwareMonitor')) {
    $sensors = Get-CimInstance -Namespace $ns -ClassName Sensor -ErrorAction SilentlyContinue
    if ($sensors) {
      $c = $sensors | Where-Object { $_.SensorType -eq 'Temperature' -and $_.Name -match 'CPU Package|Core Average|Tctl|Tdie|CPU' } | Select-Object -First 1
      if ($c) { $res.cpuTemp = [math]::Round($c.Value) }
      $r = $sensors | Where-Object { $_.SensorType -eq 'Temperature' -and $_.Name -match 'Memory|DIMM|RAM' } | Select-Object -First 1
      if ($r) { $res.ramTemp = [math]::Round($r.Value) }
      $g = $sensors | Where-Object { $_.SensorType -eq 'Temperature' -and $_.Name -match 'GPU Core|GPU' } | Select-Object -First 1
      if ($g) { $res.gpuTemp = [math]::Round($g.Value) }
      break
    }
  }
} catch {}
if ($null -eq $res.cpuTemp) {
  try {
    $t = Get-CimInstance -Namespace root\\wmi -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($t -and $t.CurrentTemperature) {
      $cVal = [math]::Round(($t.CurrentTemperature / 10) - 273.15)
      if ($cVal -gt 15 -and $cVal -lt 120) { $res.cpuTemp = $cVal }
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
    2200
  );
  if (!out) return { cpuTempC: null, ramTempC: null, gpuUsage: null, gpuTempC: null };
  try {
    const parsed = JSON.parse(out);
    return {
      cpuTempC: typeof parsed.cpuTemp === 'number' ? parsed.cpuTemp : null,
      ramTempC: typeof parsed.ramTemp === 'number' ? parsed.ramTemp : null,
      gpuTempC: typeof parsed.gpuTemp === 'number' ? parsed.gpuTemp : null,
      gpuUsage: typeof parsed.gpuUsage === 'number' ? parsed.gpuUsage : null
    };
  } catch {
    return { cpuTempC: null, ramTempC: null, gpuUsage: null, gpuTempC: null };
  }
}

let cachedSensors = { cpuTempC: null, ramTempC: null, gpuTempC: null, gpuUsage: null };
let sensorTickCounter = 0;

async function collectHardwareMetrics() {
  const cpuUsage = getCpuUsagePercent();
  const ram = getRamStats();

  const nv = await queryNvidiaGpu();

  // Query slower WMI/PowerShell sensors every 2nd tick (~4s) to keep overhead near 0%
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

module.exports = {
  collectHardwareMetrics
};
