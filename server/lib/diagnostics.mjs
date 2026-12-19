import { execFile } from 'node:child_process';
import dns from 'node:dns/promises';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { checkIsAdmin, runExe, runPowerShellJson } from './ps.mjs';
import { appendAuditEntry } from './audit-store.mjs';
import { getWindowsOsInfo } from './optimizer.mjs';

const execFileAsync = promisify(execFile);

const IPV4_REGEX =
  /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

export const INTEGRITY_ACTIONS = [
  {
    id: 'dism-check',
    title: 'DISM Quick Health Check',
    commandPreview: 'dism /Online /Cleanup-Image /CheckHealth',
    mode: 'read-only',
    estimatedTime: '2–5 sec',
    requiresAdmin: true,
    description:
      'Instantly inspects Windows Component-Based Servicing (CBS) flags to see if corruption has already been recorded.',
    exe: 'dism.exe',
    args: ['/Online', '/Cleanup-Image', '/CheckHealth'],
    timeoutMs: 45_000,
  },
  {
    id: 'dism-scan',
    title: 'DISM Deep Component Scan',
    commandPreview: 'dism /Online /Cleanup-Image /ScanHealth',
    mode: 'read-only',
    estimatedTime: '1–3 min',
    requiresAdmin: true,
    description:
      'Performs a full read-only integrity verification of the Windows WinSxS component store without modifying system files.',
    exe: 'dism.exe',
    args: ['/Online', '/Cleanup-Image', '/ScanHealth'],
    timeoutMs: 300_000,
  },
  {
    id: 'sfc-verify',
    title: 'SFC System File Verify (Read-Only)',
    commandPreview: 'sfc /verifyonly',
    mode: 'read-only',
    estimatedTime: '1–3 min',
    requiresAdmin: true,
    description:
      'Scans all protected Windows 10/11 system files and reports any integrity violations without altering files on disk.',
    exe: 'sfc.exe',
    args: ['/verifyonly'],
    timeoutMs: 300_000,
  },
  {
    id: 'dism-restore',
    title: 'DISM Restore Component Store',
    commandPreview: 'dism /Online /Cleanup-Image /RestoreHealth',
    mode: 'repair',
    estimatedTime: '2–5 min',
    requiresAdmin: true,
    description:
      'Downloads healthy replacement files via Windows Update to repair a damaged WinSxS component store. Run before SFC Scan & Repair.',
    exe: 'dism.exe',
    args: ['/Online', '/Cleanup-Image', '/RestoreHealth'],
    timeoutMs: 900_000,
  },
  {
    id: 'sfc-scan',
    title: 'SFC Scan & Repair System Files',
    commandPreview: 'sfc /scannow',
    mode: 'repair',
    estimatedTime: '2–4 min',
    requiresAdmin: true,
    description:
      'Scans all protected Windows system files and automatically replaces corrupted versions using the local WinSxS component store.',
    exe: 'sfc.exe',
    args: ['/scannow'],
    timeoutMs: 900_000,
  },
];

export const NETWORK_ACTIONS = [
  {
    id: 'flush-dns',
    title: 'Flush DNS Resolver Cache',
    commandPreview: 'ipconfig /flushdns',
    requiresAdmin: false,
    rebootRequired: false,
    description:
      'Clears stale or poisoned local DNS records immediately so Windows queries fresh records from your configured DNS resolver.',
    exe: 'ipconfig.exe',
    args: ['/flushdns'],
    timeoutMs: 12_000,
  },
  {
    id: 'reset-winsock',
    title: 'Reset Winsock Catalog',
    commandPreview: 'netsh winsock reset',
    requiresAdmin: true,
    rebootRequired: true,
    description:
      'Restores the Windows Sockets LSP catalog to a clean default state to resolve broken VPN/proxy hooks or socket errors (reboot required).',
    exe: 'netsh.exe',
    args: ['winsock', 'reset'],
    timeoutMs: 15_000,
  },
];

const STATIC_PING_TARGETS = [
  { id: 'cloudflare', label: 'Cloudflare DNS', host: '1.1.1.1', kind: 'internet' },
  { id: 'google', label: 'Google DNS', host: '8.8.8.8', kind: 'internet' },
  { id: 'quad9', label: 'Quad9 DNS', host: '9.9.9.9', kind: 'internet' },
];

const DNS_BENCHMARK_DOMAINS = ['www.microsoft.com', 'github.com', 'cloudflare.com'];

let activeIntegrityJob = null;
const lastIntegrityResults = new Map();

/**
 * Decodes stdout/stderr buffers from Windows CLI tools such as sfc.exe (which
 * writes UTF-16LE to redirected pipes) and dism.exe (UTF-8 / ASCII).
 */
export function decodeWindowsBuffer(buf) {
  if (!buf) return '';
  if (typeof buf === 'string') return buf.replace(/\u0000/g, '');
  const buffer = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (buffer.length === 0) return '';

  // UTF-16LE BOM check
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.slice(2).toString('utf16le');
  }

  // Heuristic for BOM-less UTF-16LE (sfc.exe writes interleaved 0x00 bytes on Windows)
  const sampleLen = Math.min(buffer.length, 400);
  let zeroCount = 0;
  for (let i = 0; i < sampleLen; i++) {
    if (buffer[i] === 0) zeroCount++;
  }
  if (sampleLen >= 4 && zeroCount / sampleLen > 0.2) {
    return buffer.toString('utf16le').replace(/\u0000/g, '');
  }

  return buffer.toString('utf8').replace(/^\uFEFF/, '');
}

/**
 * Normalizes DISM/SFC console output by stripping null bytes, collapsing
 * carriage-return progress bar spam, and keeping actionable diagnostic lines.
 */
export function cleanIntegrityOutput(rawText) {
  const text = String(rawText || '')
    .replace(/\u0000/g, '')
    .replace(/\r\n/g, '\n');

  const lines = [];
  for (const rawLine of text.split('\n')) {
    // Handle carriage-return progress overwrites by keeping the last non-empty frame on that line
    const nonEmpty = rawLine
      .split('\r')
      .map((seg) => seg.trim())
      .filter(Boolean);
    const line = nonEmpty.length > 0 ? nonEmpty[nonEmpty.length - 1] : '';
    if (!line) continue;
    // Skip intermediate DISM progress bars like "[===  12.4%  ]" and partial SFC percentage ticks
    if (/^\[[=\s]+\d+(?:\.\d+)?%[=\s]*\]$/.test(line)) continue;
    if (/^Verification\s+\d+%\s+complete\.?$/i.test(line) && !/^Verification\s+100%/i.test(line)) {
      continue;
    }
    lines.push(line);
  }
  return lines.join('\n').trim();
}

export function parseIntegrityResult(actionId, stdout, stderr, exitCode) {
  const combined = cleanIntegrityOutput([stdout, stderr].filter(Boolean).join('\n'));
  const lower = combined.toLowerCase();

  let health = 'unknown';
  let summary = 'Completed system integrity command.';

  if (/no component store corruption detected/i.test(lower)) {
    health = 'healthy';
    summary = 'Component store is healthy — no corruption detected.';
  } else if (/did not find any integrity violations/i.test(lower)) {
    health = 'healthy';
    summary = 'Windows Resource Protection found no integrity violations.';
  } else if (/restore operation completed successfully/i.test(lower)) {
    health = 'repaired';
    summary = 'DISM component store restore completed successfully.';
  } else if (/found corrupt files and successfully repaired them/i.test(lower)) {
    health = 'repaired';
    summary = 'SFC found and successfully repaired corrupted Windows system files.';
  } else if (/found corrupt files but was unable to fix some/i.test(lower)) {
    health = 'corrupted';
    summary = 'SFC found corrupted files it could not repair — run DISM RestoreHealth first, then re-run SFC.';
  } else if (/component store is repairable/i.test(lower)) {
    health = 'repairable';
    summary = 'Component store corruption detected and marked repairable — run DISM RestoreHealth.';
  } else if (/found integrity violations/i.test(lower)) {
    health = 'repairable';
    summary = 'SFC detected protected system file integrity violations — run SFC Scan & Repair.';
  } else if (/pending system repair|pending reboot|restart windows/i.test(lower)) {
    health = 'needs-reboot';
    summary = 'A pending system repair requires restarting Windows before SFC/DISM can run again.';
  } else if (exitCode === 3010) {
    health = 'needs-reboot';
    summary = 'Operation completed — Windows restart required to finish applying system repairs (exit code 3010).';
  } else if (exitCode !== 0) {
    health = 'error';
    summary = `Command exited with code ${exitCode}. Inspect output log below.`;
  } else if (actionId === 'dism-restore') {
    health = 'repaired';
    summary = 'DISM component store restore completed successfully.';
  } else if (actionId === 'dism-check' || actionId === 'dism-scan') {
    // DISM /ScanHealth exits 0 even when repairable corruption is detected; avoid falsely reporting healthy on non-English output
    health = 'unknown';
    summary = 'DISM check finished (exit code 0) — inspect the command output below to confirm status.';
  } else if (actionId === 'sfc-verify' || actionId === 'sfc-scan') {
    health = 'unknown';
    summary = 'SFC scan finished (exit code 0) — inspect the command output below to confirm status.';
  }

  if (exitCode === 3010 && health === 'repaired' && !/reboot|restart/i.test(summary)) {
    summary = `${summary} Reboot required to finalize repairs.`;
  }

  return {
    health,
    summary,
    output: combined.slice(-6000),
  };
}

async function runWindowsTool(exe, args, { timeoutMs = 120_000 } = {}) {
  try {
    const { stdout, stderr } = await execFileAsync(exe, args, {
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      windowsHide: true,
      encoding: 'buffer',
    });
    return {
      ok: true,
      stdout: decodeWindowsBuffer(stdout),
      stderr: decodeWindowsBuffer(stderr),
      exitCode: 0,
      timedOut: false,
    };
  } catch (err) {
    const exitCode = typeof err?.code === 'number' ? err.code : 1;
    const timedOut = Boolean(err?.killed);
    const ok = !timedOut && (exitCode === 0 || exitCode === 3010);
    return {
      ok,
      stdout: decodeWindowsBuffer(err?.stdout),
      stderr: decodeWindowsBuffer(err?.stderr) || (ok ? '' : String(err?.message || `${exe} failed`)),
      exitCode,
      timedOut,
    };
  }
}

export async function checkPendingReboot() {
  const script = `
    $cbs = Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Component Based Servicing\\RebootPending'
    $wu = Test-Path 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WindowsUpdate\\Auto Update\\RebootRequired'
    $pfr = $false
    try {
      $val = (Get-ItemProperty -Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager' -Name 'PendingFileRenameOperations' -ErrorAction SilentlyContinue).PendingFileRenameOperations
      $pfr = ($null -ne $val -and @($val).Count -gt 0)
    } catch {}
    [PSCustomObject]@{
      rebootPending = [bool]($cbs -or $wu)
      cbsPending = [bool]$cbs
      windowsUpdatePending = [bool]$wu
      pendingFileRenames = [bool]$pfr
    } | ConvertTo-Json -Compress
  `;
  const res = await runPowerShellJson(script, { timeoutMs: 8000 });
  if (!res.ok || !res.data) {
    return {
      rebootPending: false,
      cbsPending: false,
      windowsUpdatePending: false,
      pendingFileRenames: false,
    };
  }
  return res.data;
}

export async function getIntegrityOverview() {
  const [isAdmin, pendingReboot] = await Promise.all([checkIsAdmin(), checkPendingReboot()]);
  const osInfo = getWindowsOsInfo();
  const actions = INTEGRITY_ACTIONS.map(({ exe: _exe, args: _args, timeoutMs: _t, ...meta }) => ({
    ...meta,
    lastResult: lastIntegrityResults.get(meta.id) ?? null,
  }));

  return {
    ok: true,
    isAdmin,
    osInfo,
    pendingReboot,
    runningJob: activeIntegrityJob
      ? { actionId: activeIntegrityJob.actionId, startedAt: activeIntegrityJob.startedAt }
      : null,
    actions,
  };
}

export async function runIntegrityAction(actionId) {
  const cleanId = String(actionId || '').trim();
  const action = INTEGRITY_ACTIONS.find((a) => a.id === cleanId);
  if (!action) {
    return { ok: false, status: 400, error: `Unknown integrity action "${cleanId}".` };
  }

  const isAdmin = await checkIsAdmin();
  if (action.requiresAdmin && !isAdmin) {
    return {
      ok: false,
      status: 403,
      error: `"${action.title}" requires running DGC_RigPulse as Administrator.`,
    };
  }

  if (activeIntegrityJob) {
    return {
      ok: false,
      status: 409,
      error: `Another integrity operation ("${activeIntegrityJob.actionId}") is already running.`,
    };
  }

  const startedAt = new Date().toISOString();
  const t0 = performance.now();
  activeIntegrityJob = { actionId: action.id, startedAt };

  try {
    const res = await runWindowsTool(action.exe, action.args, { timeoutMs: action.timeoutMs });
    const durationMs = Math.round(performance.now() - t0);
    const parsed = parseIntegrityResult(action.id, res.stdout, res.stderr, res.exitCode);

    const record = {
      actionId: action.id,
      title: action.title,
      mode: action.mode,
      ranAt: new Date().toISOString(),
      durationMs,
      exitCode: res.exitCode,
      timedOut: res.timedOut,
      health: res.timedOut ? 'error' : parsed.health,
      summary: res.timedOut
        ? `${action.title} timed out after ${Math.round(action.timeoutMs / 1000)}s.`
        : parsed.summary,
      output: parsed.output,
    };

    lastIntegrityResults.set(action.id, record);

    await appendAuditEntry({
      category: 'diagnostics',
      action: action.id,
      target: action.commandPreview,
      summary: `${action.title}: ${record.summary}`,
      after: {
        health: record.health,
        exitCode: record.exitCode,
        durationMs: record.durationMs,
      },
      status: record.health === 'error' ? 'failed' : 'applied',
      reversible: false,
      details: record.output.slice(-600),
    });

    return { ok: true, result: record };
  } finally {
    activeIntegrityJob = null;
  }
}

export function isValidIpv4(ip) {
  return IPV4_REGEX.test(String(ip || '').trim());
}

export async function getNetworkDiagnostics() {
  const isAdmin = await checkIsAdmin();
  const script = `
    $adapters = @()
    try {
      $configs = @(Get-NetIPConfiguration -ErrorAction SilentlyContinue)
      $netAdapters = @{}
      Get-NetAdapter -ErrorAction SilentlyContinue | ForEach-Object { $netAdapters[[int]$_.InterfaceIndex] = $_ }
      $dhcpMap = @{}
      Get-NetIPInterface -AddressFamily IPv4 -ErrorAction SilentlyContinue | ForEach-Object { $dhcpMap[[int]$_.InterfaceIndex] = ($_.Dhcp -eq 'Enabled') }

      foreach ($cfg in $configs) {
        $ifIdx = [int]$cfg.InterfaceIndex
        $ad = $netAdapters[$ifIdx]
        if (-not $ad -and $cfg.NetAdapter) { $ad = $cfg.NetAdapter }
        if (-not $ad) { continue }
        $ipv4 = @($cfg.IPv4Address | ForEach-Object { $_.IPAddress }) | Select-Object -First 1
        $ipv6 = @($cfg.IPv6Address | Where-Object { $_.IPAddress -notlike 'fe80*' } | ForEach-Object { $_.IPAddress }) | Select-Object -First 1
        $gw = if ($cfg.IPv4DefaultGateway) { [string](@($cfg.IPv4DefaultGateway)[0].NextHop) } else { $null }
        $dns = @($cfg.DNSServer | Where-Object { $_.AddressFamily -eq 2 } | ForEach-Object { $_.ServerAddresses }) | Select-Object -Unique
        if (-not $ipv4 -and $ad.Status -ne 'Up') { continue }
        $adapters += [PSCustomObject]@{
          interfaceIndex = $ifIdx
          name = [string]$cfg.InterfaceAlias
          description = [string]$ad.InterfaceDescription
          status = [string]$ad.Status
          linkSpeed = [string]$ad.LinkSpeed
          ipv4 = $ipv4
          ipv6 = $ipv6
          gateway = $gw
          dnsServers = @($dns)
          dhcpEnabled = if ($dhcpMap.ContainsKey($ifIdx)) { [bool]$dhcpMap[$ifIdx] } else { $null }
        }
      }
    } catch {}

    $tcp = $null
    try {
      $setting = Get-NetTCPSetting -SettingName Internet -ErrorAction Stop | Select-Object -First 1
      $tcp = [PSCustomObject]@{
        autoTuningLevel = [string]$setting.AutoTuningLevelLocal
        congestionProvider = [string]$setting.CongestionProvider
        ecnCapability = [string]$setting.EcnCapability
        timestamps = [string]$setting.Timestamps
        scalingHeuristics = [string]$setting.ScalingHeuristics
        initialRtoMs = if ($null -ne $setting.InitialRto) { [int]$setting.InitialRto } else { $null }
      }
    } catch {}

    $dnsCacheCount = $null
    try {
      $dnsCacheCount = @(Get-DnsClientCache -ErrorAction SilentlyContinue).Count
    } catch {}

    [PSCustomObject]@{
      adapters = @($adapters | Sort-Object @{ Expression = { if ($_.gateway) { 0 } else { 1 } } }, @{ Expression = { if ($_.status -eq 'Up') { 0 } else { 1 } } })
      tcp = $tcp
      dnsCacheCount = $dnsCacheCount
    } | ConvertTo-Json -Depth 5 -Compress
  `;

  const res = await runPowerShellJson(script, { timeoutMs: 12_000 });
  if (!res.ok || !res.data) {
    return {
      ok: false,
      error: res.error || 'Failed to read Windows network diagnostics.',
    };
  }

  const adapters = Array.isArray(res.data.adapters)
    ? res.data.adapters
    : res.data.adapters
      ? [res.data.adapters]
      : [];

  return {
    ok: true,
    scannedAt: new Date().toISOString(),
    isAdmin,
    adapters: adapters.map((a) => ({
      ...a,
      dnsServers: Array.isArray(a.dnsServers) ? a.dnsServers : a.dnsServers ? [a.dnsServers] : [],
    })),
    tcp: res.data.tcp || null,
    dnsCacheCount: typeof res.data.dnsCacheCount === 'number' ? res.data.dnsCacheCount : null,
    actions: NETWORK_ACTIONS.map(({ exe: _exe, args: _args, timeoutMs: _t, ...meta }) => meta),
  };
}

export function summarizePingSamples(timesMs, sentCount) {
  const valid = timesMs.filter((n) => typeof n === 'number' && Number.isFinite(n) && n >= 0);
  const received = valid.length;
  const lossPct = sentCount > 0 ? Math.round(((sentCount - received) / sentCount) * 100) : 100;
  if (received === 0) {
    return {
      sent: sentCount,
      received: 0,
      lossPct,
      minMs: null,
      avgMs: null,
      maxMs: null,
      jitterMs: null,
      status: 'unreachable',
    };
  }
  const minMs = Math.min(...valid);
  const maxMs = Math.max(...valid);
  const avgMs = Math.round((valid.reduce((a, b) => a + b, 0) / received) * 10) / 10;
  const jitterMs =
    received > 1
      ? Math.round(
          (valid.slice(1).reduce((sum, v, idx) => sum + Math.abs(v - valid[idx]), 0) /
            (received - 1)) *
            10
        ) / 10
      : 0;
  const status = lossPct >= 50 ? 'unreachable' : lossPct > 0 || avgMs > 120 ? 'degraded' : 'good';
  return {
    sent: sentCount,
    received,
    lossPct,
    minMs,
    avgMs,
    maxMs,
    jitterMs,
    status,
  };
}

export async function runNetworkProbe() {
  const snapshot = await getNetworkDiagnostics();
  const primaryAdapter = snapshot.ok
    ? snapshot.adapters.find((a) => a.status === 'Up' && a.gateway && isValidIpv4(a.gateway))
    : null;

  const targets = [];
  if (primaryAdapter?.gateway && isValidIpv4(primaryAdapter.gateway)) {
    targets.push({
      id: 'gateway',
      label: `Default Gateway (${primaryAdapter.name})`,
      host: primaryAdapter.gateway,
      kind: 'lan',
    });
  }
  targets.push(...STATIC_PING_TARGETS);

  // Strict allowlist check: every target host must be a validated IPv4 literal
  const safeTargets = targets.filter((t) => isValidIpv4(t.host));
  const targetListPs = safeTargets.map((t) => `'${t.host}'`).join(', ');

  const pingScript = `
    $hosts = @(${targetListPs})
    if ($hosts.Count -eq 0) {
      '[]'
      return
    }
    $timesByHost = @{}
    foreach ($h in $hosts) {
      $timesByHost[$h] = New-Object System.Collections.Generic.List[int]
    }
    for ($round = 0; $round -lt 4; $round++) {
      $inFlight = @()
      foreach ($h in $hosts) {
        $p = New-Object System.Net.NetworkInformation.Ping
        try {
          $task = $p.SendPingAsync($h, 1200)
          $inFlight += [PSCustomObject]@{ Host = $h; Ping = $p; Task = $task }
        } catch {
          $p.Dispose()
        }
      }
      if ($inFlight.Count -gt 0) {
        $tasks = [System.Threading.Tasks.Task[]]@($inFlight | ForEach-Object { $_.Task })
        try { [void][System.Threading.Tasks.Task]::WaitAll($tasks, 2000) } catch {}
        foreach ($item in $inFlight) {
          try {
            if ($item.Task.Status -eq [System.Threading.Tasks.TaskStatus]::RanToCompletion) {
              $reply = $item.Task.Result
              if ($reply -and $reply.Status -eq [System.Net.NetworkInformation.IPStatus]::Success) {
                $timesByHost[$item.Host].Add([int]$reply.RoundtripTime)
              }
            }
          } catch {} finally {
            $item.Ping.Dispose()
          }
        }
      }
      if ($round -lt 3) { Start-Sleep -Milliseconds 70 }
    }
    $results = foreach ($h in $hosts) {
      [PSCustomObject]@{ host = $h; times = @($timesByHost[$h]); sent = 4 }
    }
    @($results) | ConvertTo-Json -Depth 4 -Compress
  `;

  const dnsResolver = new dns.Resolver({ timeout: 2500, tries: 1 });

  async function resolveUncachedWithFallback(domain) {
    const t0 = performance.now();
    try {
      const addresses = await dnsResolver.resolve4(domain);
      const ms = Math.round((performance.now() - t0) * 10) / 10;
      return {
        domain,
        ok: true,
        latencyMs: ms,
        resolvedAddress: addresses[0] ?? null,
        recordCount: addresses.length,
        error: null,
      };
    } catch (resolveErr) {
      const t1 = performance.now();
      let lookupTimer = null;
      try {
        const timeoutPromise = new Promise((_, reject) => {
          lookupTimer = setTimeout(() => reject(new Error('DNS lookup timed out')), 2500);
        });
        const addresses = await Promise.race([dns.lookup(domain, { all: true }), timeoutPromise]);
        const ms = Math.round((performance.now() - t1) * 10) / 10;
        return {
          domain,
          ok: true,
          latencyMs: ms,
          resolvedAddress: addresses[0]?.address ?? null,
          recordCount: addresses.length,
          error: null,
        };
      } catch (err) {
        const ms = Math.round((performance.now() - t0) * 10) / 10;
        const msg = err instanceof Error ? err.message : resolveErr instanceof Error ? resolveErr.message : 'DNS lookup failed';
        return {
          domain,
          ok: false,
          latencyMs: ms,
          resolvedAddress: null,
          recordCount: 0,
          error: msg,
        };
      } finally {
        if (lookupTimer) clearTimeout(lookupTimer);
      }
    }
  }

  const [pingRes, dnsResults] = await Promise.all([
    runPowerShellJson(pingScript, { timeoutMs: 25_000 }),
    Promise.all(DNS_BENCHMARK_DOMAINS.map((domain) => resolveUncachedWithFallback(domain))),
  ]);

  const rawPings =
    pingRes.ok && pingRes.data ? (Array.isArray(pingRes.data) ? pingRes.data : [pingRes.data]) : [];
  const pingByHost = new Map(rawPings.map((r) => [r.host, r]));

  const pingTargets = safeTargets.map((target) => {
    const raw = pingByHost.get(target.host);
    const times = Array.isArray(raw?.times) ? raw.times : raw?.times !== undefined ? [raw.times] : [];
    const stats = summarizePingSamples(times, Number(raw?.sent) || 4);
    return {
      ...target,
      ...stats,
    };
  });

  const internetPings = pingTargets.filter((p) => p.kind === 'internet' && p.avgMs !== null);
  const avgInternetMs =
    internetPings.length > 0
      ? Math.round(
          (internetPings.reduce((sum, p) => sum + p.avgMs, 0) / internetPings.length) * 10
        ) / 10
      : null;

  const gatewayPing = pingTargets.find((p) => p.kind === 'lan') ?? null;
  const okDns = dnsResults.filter((d) => d.ok);
  const avgDnsMs =
    okDns.length > 0
      ? Math.round((okDns.reduce((sum, d) => sum + d.latencyMs, 0) / okDns.length) * 10) / 10
      : null;

  return {
    ok: true,
    probedAt: new Date().toISOString(),
    summary: {
      gatewayMs: gatewayPing?.avgMs ?? null,
      avgInternetMs,
      avgDnsMs,
      dnsOkCount: okDns.length,
      dnsTotalCount: dnsResults.length,
    },
    pingTargets,
    dnsResults,
  };
}

export async function runNetworkAction(actionId) {
  const cleanId = String(actionId || '').trim();
  const action = NETWORK_ACTIONS.find((a) => a.id === cleanId);
  if (!action) {
    return { ok: false, status: 400, error: `Unknown network diagnostic action "${cleanId}".` };
  }

  const isAdmin = await checkIsAdmin();
  if (action.requiresAdmin && !isAdmin) {
    return {
      ok: false,
      status: 403,
      error: `"${action.title}" requires running DGC_RigPulse as Administrator.`,
    };
  }

  const res = await runExe(action.exe, action.args, { timeoutMs: action.timeoutMs });
  const output = cleanIntegrityOutput([res.stdout, res.stderr].filter(Boolean).join('\n'));

  await appendAuditEntry({
    category: 'network',
    action: action.id,
    target: action.commandPreview,
    summary: res.ok
      ? `${action.title} completed successfully`
      : `${action.title} failed (exit ${res.exitCode})`,
    status: res.ok ? 'applied' : 'failed',
    reversible: false,
    details: output.slice(-600),
  });

  if (!res.ok) {
    return {
      ok: false,
      status: 400,
      error: output || `${action.title} failed (exit ${res.exitCode}).`,
      output,
    };
  }

  return {
    ok: true,
    actionId: action.id,
    title: action.title,
    rebootRequired: action.rebootRequired,
    output,
  };
}
