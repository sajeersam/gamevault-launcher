const { execFile } = require('child_process');
const fs = require('fs');

function getRuleNames(gameId) {
  const safeId = String(gameId || '').replace(/[^a-zA-Z0-9_-]/g, '');
  return {
    outRule: `GameVault Block OUT - ${safeId}`,
    inRule: `GameVault Block IN - ${safeId}`
  };
}

function runExecFile(cmd, args, timeoutMs = 15000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      resolve({ ok: !err, stdout: (stdout || '').trim(), stderr: (stderr || '').trim(), err });
    });
  });
}

/**
 * Checks whether GameVault's Windows Defender Firewall block rule exists for this game.
 * Works without Administrator privileges.
 */
async function isGameFirewallBlocked(gameId) {
  if (process.platform !== 'win32') return false;
  const { outRule } = getRuleNames(gameId);
  const res = await runExecFile('netsh', ['advfirewall', 'firewall', 'show', 'rule', `name=${outRule}`], 5000);
  if (!res.ok) return false;
  return res.stdout.toLowerCase().includes(outRule.toLowerCase());
}

/**
 * Blocks or unblocks a game's .exe in Windows Defender Firewall (Inbound + Outbound).
 * Prompts Windows UAC once via PowerShell Start-Process -Verb RunAs.
 */
async function setGameFirewallBlocked(gameId, exePath, shouldBlock) {
  if (process.platform !== 'win32') {
    return { ok: false, blocked: false, error: 'Windows Defender Firewall is only available on Windows.' };
  }
  if (shouldBlock && (!exePath || !fs.existsSync(exePath))) {
    return { ok: false, blocked: false, error: 'Game executable not found.' };
  }

  const { outRule, inRule } = getRuleNames(gameId);
  const escapedExe = String(exePath || '').replace(/"/g, '""');

  const commands = shouldBlock
    ? [
        `netsh advfirewall firewall delete rule name="${outRule}" >nul 2>&1`,
        `netsh advfirewall firewall delete rule name="${inRule}" >nul 2>&1`,
        `netsh advfirewall firewall add rule name="${outRule}" dir=out action=block program="${escapedExe}" enable=yes profile=any`,
        `netsh advfirewall firewall add rule name="${inRule}" dir=in action=block program="${escapedExe}" enable=yes profile=any`
      ].join(' & ')
    : [
        `netsh advfirewall firewall delete rule name="${outRule}"`,
        `netsh advfirewall firewall delete rule name="${inRule}"`
      ].join(' & ');

  // Single UAC elevation prompt to run both inbound & outbound netsh rules cleanly
  const psCmd = `
$p = Start-Process -FilePath "cmd.exe" -ArgumentList '/c ${commands.replace(/'/g, "''")}' -Verb RunAs -WindowStyle Hidden -Wait -PassThru
exit $p.ExitCode
`;

  const res = await runExecFile(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', psCmd],
    45000
  );

  const nowBlocked = await isGameFirewallBlocked(gameId);
  if (nowBlocked === Boolean(shouldBlock)) {
    return { ok: true, blocked: nowBlocked };
  }

  return {
    ok: false,
    blocked: nowBlocked,
    error: res.stderr || 'Administrator permission (UAC) was cancelled or failed.'
  };
}

function openWindowsFirewallConsole() {
  if (process.platform !== 'win32') return;
  execFile('cmd.exe', ['/c', 'start', '', 'wf.msc'], { windowsHide: true }, () => {});
}

module.exports = {
  isGameFirewallBlocked,
  setGameFirewallBlocked,
  openWindowsFirewallConsole
};
