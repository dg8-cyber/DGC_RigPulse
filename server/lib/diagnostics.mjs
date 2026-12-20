import dns from 'node:dns/promises';
import { performance } from 'node:perf_hooks';
import {
  checkIsAdmin,
  decodeWindowsOemBuffer,
  execFileWithTreeTimeout,
  getCachedWindowsOemCodePage,
  getWindowsOemCodePage,
  runExe,
  runPowerShellJson,
} from './ps.mjs';
import { appendAuditEntry } from './audit-store.mjs';
import { getWindowsOsInfo } from './optimizer.mjs';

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

const UTF8_FATAL_DECODER = new TextDecoder('utf-8', { fatal: true });

function isAsciiLetterOrSpaceByte(b) {
  return b === 0x20 || (b >= 0x41 && b <= 0x5a) || (b >= 0x61 && b <= 0x7a);
}

function isSingleBytePrintableByte(b) {
  return (
    b === 0x09 ||
    b === 0x0a ||
    b === 0x0d ||
    (b >= 0x20 && b <= 0x7e) ||
    (b >= 0xa0 && b <= 0xff)
  );
}

function isLikelySingleByteLatinSample(buffer, offsets, windowSize) {
  let sampledPairs = 0;
  let totalBytes = 0;
  let printableSingleByte = 0;
  let rawControlOrDel = 0;
  let evenAsciiLetterOrSpace = 0;
  let oddAsciiLetterOrSpace = 0;
  for (const start of offsets) {
    const end = Math.min(buffer.length, start + windowSize);
    for (let i = start; i + 1 < end; i += 2) {
      sampledPairs += 1;
      const lo = buffer[i];
      const hi = buffer[i + 1];
      totalBytes += 2;
      if (isSingleBytePrintableByte(lo)) printableSingleByte += 1;
      if (isSingleBytePrintableByte(hi)) printableSingleByte += 1;
      if ((lo >= 0x01 && lo <= 0x08) || lo === 0x0b || lo === 0x0c || (lo >= 0x0e && lo <= 0x1f) || lo === 0x7f) {
        rawControlOrDel += 1;
      }
      if ((hi >= 0x01 && hi <= 0x08) || hi === 0x0b || hi === 0x0c || (hi >= 0x0e && hi <= 0x1f) || hi === 0x7f) {
        rawControlOrDel += 1;
      }
      if (isAsciiLetterOrSpaceByte(lo)) evenAsciiLetterOrSpace += 1;
      if (isAsciiLetterOrSpaceByte(hi)) oddAsciiLetterOrSpace += 1;
    }
  }
  return (
    sampledPairs >= 2 &&
    rawControlOrDel === 0 &&
    printableSingleByte / totalBytes >= 0.9 &&
    evenAsciiLetterOrSpace / sampledPairs >= 0.5 &&
    oddAsciiLetterOrSpace / sampledPairs >= 0.5
  );
}

function isPlausibleUtf16LeSample(buffer, offsets, windowSize, { requireStrongCjk = false } = {}) {
  let totalUnits = 0;
  let validUnits = 0;
  let nonAsciiScriptUnits = 0;
  for (const start of offsets) {
    const end = Math.min(buffer.length, start + windowSize);
    for (let i = start; i + 1 < end; i += 2) {
      const code = buffer[i] | (buffer[i + 1] << 8);
      totalUnits += 1;
      if (code >= 0xd800 && code <= 0xdfff) {
        return false;
      }
      if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
        return false;
      }
      if (
        code === 0x09 ||
        code === 0x0a ||
        code === 0x0d ||
        (code >= 0x20 && code <= 0x7e) ||
        (code >= 0x00a0 && code <= 0x024f) ||
        (code >= 0x0370 && code <= 0x06ff) ||
        (code >= 0x2000 && code <= 0x206f) ||
        (code >= 0x3000 && code <= 0x9fff) ||
        (code >= 0xac00 && code <= 0xd7af) ||
        (code >= 0xff00 && code <= 0xffef)
      ) {
        validUnits += 1;
        if (
          (code >= 0x0370 && code <= 0x03ff) || // Greek
          (code >= 0x0400 && code <= 0x052f) || // Cyrillic
          (code >= 0x0590 && code <= 0x05ff) || // Hebrew
          (code >= 0x0600 && code <= 0x06ff) || // Arabic
          (code >= 0x3000 && code <= 0x9fff) || // CJK / Kana
          (code >= 0xac00 && code <= 0xd7af) || // Hangul
          (code >= 0xff00 && code <= 0xffef) // Fullwidth
        ) {
          nonAsciiScriptUnits += 1;
        }
      }
    }
  }
  if (totalUnits < 2) return false;
  if (requireStrongCjk) {
    return validUnits / totalUnits >= 0.95 && nonAsciiScriptUnits / totalUnits >= 0.8;
  }
  return validUnits / totalUnits >= 0.9 && nonAsciiScriptUnits >= 1;
}

/**
 * Decodes stdout/stderr buffers from Windows CLI tools such as sfc.exe (which
 * writes UTF-16LE to redirected pipes) and dism.exe (UTF-8 / ASCII).
 */
export function decodeWindowsBuffer(buf, options = {}) {
  if (!buf) return '';
  if (typeof buf === 'string') return buf.replace(/\u0000/g, '');
  const buffer = Buffer.isBuffer(buf) ? buf : Buffer.from(buf);
  if (buffer.length === 0) return '';

  // UTF-16LE BOM check
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.slice(2).toString('utf16le').replace(/\u0000/g, '');
  }

  // Heuristic for BOM-less UTF-16LE (sfc.exe writes interleaved 0x00 bytes on Windows).
  // Sample start, middle, and end so leading CJK characters don't defeat detection.
  if (buffer.length >= 4 && buffer.length % 2 === 0) {
    const windowSize = Math.min(buffer.length, 400);
    const offsets = Array.from(
      new Set([
        0,
        Math.max(0, Math.floor((buffer.length - windowSize) / 2) & ~1),
        Math.max(0, (buffer.length - windowSize) & ~1),
      ])
    );
    let oddAsciiPairs = 0;
    let maxOddAsciiRun = 0;
    let evenZeros = 0;
    let sampledPairs = 0;
    for (const start of offsets) {
      const end = Math.min(buffer.length, start + windowSize);
      let currentRun = 0;
      for (let i = start; i + 1 < end; i += 2) {
        sampledPairs += 1;
        const lo = buffer[i];
        const hi = buffer[i + 1];
        if (lo === 0) evenZeros += 1;
        const isAsciiPair =
          hi === 0 && (lo === 0x09 || lo === 0x0a || lo === 0x0d || (lo >= 0x20 && lo <= 0x7e));
        if (isAsciiPair) {
          oddAsciiPairs += 1;
          currentRun += 1;
          if (currentRun > maxOddAsciiRun) maxOddAsciiRun = currentRun;
        } else {
          currentRun = 0;
        }
      }
    }

    // Primary check: allow higher even-zero ratio (up to 20%) when odd-position ASCII NULs dominate
    // (real Simplified Chinese sfc.exe output has U+5F00/U+9700/U+4E00 with low byte 0x00).
    if (
      sampledPairs >= 2 &&
      evenZeros / sampledPairs < 0.2 &&
      (oddAsciiPairs / sampledPairs > 0.2 || maxOddAsciiRun >= 4) &&
      oddAsciiPairs > evenZeros * 2
    ) {
      return buffer.toString('utf16le').replace(/\u0000/g, '');
    }

    // Secondary check: CJK/Cyrillic/Greek/Hebrew/Arabic BOM-less UTF-16LE lines (where evenZeros may
    // rival oddAsciiPairs, or oddAsciiPairs === 0) either fail strict UTF-8 decoding or contain raw
    // control bytes (e.g. 0x03/0x04/0x05/0x06 high bytes in Cyrillic/Greek/Arabic UTF-16LE) while
    // decoding cleanly as BMP script code units and NOT resembling single-byte Latin-1/CP1252 text.
    if (sampledPairs >= 2 && evenZeros / sampledPairs < 0.2) {
      let isCleanUtf8Text = true;
      try {
        UTF8_FATAL_DECODER.decode(buffer);
      } catch {
        isCleanUtf8Text = false;
      }
      if (isCleanUtf8Text) {
        for (const start of offsets) {
          const end = Math.min(buffer.length, start + windowSize);
          for (let i = start; i < end; i += 1) {
            const b = buffer[i];
            if (b < 0x20 && b !== 0x09 && b !== 0x0a && b !== 0x0d) {
              isCleanUtf8Text = false;
              break;
            }
          }
          if (!isCleanUtf8Text) break;
        }
      }
      if (
        !isCleanUtf8Text &&
        !isLikelySingleByteLatinSample(buffer, offsets, windowSize) &&
        isPlausibleUtf16LeSample(buffer, offsets, windowSize, {
          requireStrongCjk: oddAsciiPairs === 0,
        })
      ) {
        return buffer.toString('utf16le').replace(/\u0000/g, '');
      }
    }
  }

  // Valid strict UTF-8 decodes directly (ASCII, UTF-8 system locale, and UTF-8 test fixtures).
  // Non-UTF-8 byte sequences (e.g. non-English OEM codepage output from dism.exe) fall back to the
  // Windows OEM codepage decoder so accented/CJK/Cyrillic messages are not corrupted into U+FFFD.
  try {
    return UTF8_FATAL_DECODER.decode(buffer).replace(/^\uFEFF/, '');
  } catch {
    const oemCp = options?.oemCodePage ?? getCachedWindowsOemCodePage();
    return decodeWindowsOemBuffer(buffer, oemCp).replace(/^\uFEFF/, '');
  }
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

  const isSuccessExit = exitCode === 0 || exitCode === 3010;

  if (/component store is not repairable/i.test(lower)) {
    health = 'corrupted';
    summary = 'Component store is corrupted and cannot be repaired automatically — an in-place Windows repair install may be required.';
  } else if (/found corrupt files but was unable to fix some/i.test(lower)) {
    health = 'corrupted';
    summary = 'SFC found corrupted files it could not repair — run DISM RestoreHealth first, then re-run SFC.';
  } else if (/component store is repairable/i.test(lower)) {
    health = 'repairable';
    summary = 'Component store corruption detected and marked repairable — run DISM RestoreHealth.';
  } else if (/found integrity violations/i.test(lower)) {
    health = 'repairable';
    summary = 'SFC detected protected system file integrity violations — run SFC Scan & Repair.';
  } else if (isSuccessExit && /no component store corruption detected/i.test(lower)) {
    health = 'healthy';
    summary = 'Component store is healthy — no corruption detected.';
  } else if (isSuccessExit && /did not find any integrity violations/i.test(lower)) {
    health = 'healthy';
    summary = 'Windows Resource Protection found no integrity violations.';
  } else if (isSuccessExit && /restore operation completed successfully/i.test(lower)) {
    health = 'repaired';
    summary = 'DISM component store restore completed successfully.';
  } else if (isSuccessExit && /found corrupt files and successfully repaired them/i.test(lower)) {
    health = 'repaired';
    summary = 'SFC found and successfully repaired corrupted Windows system files.';
  } else if (isSuccessExit && /pending system repair|pending reboot|restart windows/i.test(lower)) {
    health = 'needs-reboot';
    summary = 'A pending system repair requires restarting Windows before SFC/DISM can run again.';
  } else if (exitCode === 3010) {
    health = 'needs-reboot';
    summary = 'Operation completed — Windows restart required to finish applying system repairs (exit code 3010).';
  } else if (exitCode !== 0) {
    health = 'error';
    summary = `Command exited with code ${exitCode}. Inspect output log below.`;
  } else if (
    actionId === 'dism-restore' &&
    /(?:the operation completed successfully|der vorgang wurde erfolgreich abgeschlossen|der wiederherstellungsvorgang wurde erfolgreich abgeschlossen|l'opération a réussi|l'opération de restauration a réussi|la operación se completó correctamente|la operación de restauración (?:finalizó|se completó) correctamente|operação concluída com êxito|a operação de restauração foi concluída com êxito|operazione completata|operazione di ripristino completata|операция успешно завершена|операция восстановления успешно завершена|操作成功完成|还原操作已成功完成|操作は正常に完了しました|復元操作は正常に完了しました|작업을 완료했습니다|복원 작업을 완료했습니다)/i.test(
      lower
    )
  ) {
    health = 'repaired';
    summary = 'DISM component store restore completed successfully.';
  } else if (actionId === 'dism-restore') {
    health = 'unknown';
    summary = 'DISM restore finished (exit code 0) — inspect the command output below to confirm status.';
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
  const oemCodePage = await getWindowsOemCodePage();
  try {
    const { stdout, stderr } = await execFileWithTreeTimeout(exe, args, {
      timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      encoding: 'buffer',
    });
    return {
      ok: true,
      stdout: decodeWindowsBuffer(stdout, { oemCodePage }),
      stderr: decodeWindowsBuffer(stderr, { oemCodePage }),
      exitCode: 0,
      timedOut: false,
    };
  } catch (err) {
    const exitCode = typeof err?.code === 'number' ? err.code : 1;
    const timedOut = Boolean(err?.timedOut || err?.killed);
    const ok = !timedOut && (exitCode === 0 || exitCode === 3010);
    return {
      ok,
      stdout: decodeWindowsBuffer(err?.stdout, { oemCodePage }),
      stderr:
        decodeWindowsBuffer(err?.stderr, { oemCodePage }) ||
        (ok ? '' : String(err?.message || `${exe} failed`)),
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
  const valid = (Array.isArray(timesMs) ? timesMs : []).filter(
    (n) => typeof n === 'number' && Number.isFinite(n) && n >= 0
  );
  const rawSent = Math.max(0, Math.trunc(Number(sentCount) || 0));
  const received = rawSent > 0 ? Math.min(rawSent, valid.length) : valid.length;
  const safeSent = Math.max(rawSent, received);
  const boundedValid = valid.slice(0, received);
  const lossPct =
    safeSent > 0
      ? Math.max(0, Math.min(100, Math.round(((safeSent - received) / safeSent) * 100)))
      : 100;
  if (received === 0) {
    return {
      sent: safeSent,
      received: 0,
      lossPct,
      minMs: null,
      avgMs: null,
      maxMs: null,
      jitterMs: null,
      status: 'unreachable',
    };
  }
  const minMs = Math.min(...boundedValid);
  const maxMs = Math.max(...boundedValid);
  const avgMs = Math.round((boundedValid.reduce((a, b) => a + b, 0) / received) * 10) / 10;
  const jitterMs =
    received > 1
      ? Math.round(
          (boundedValid.slice(1).reduce((sum, v, idx) => sum + Math.abs(v - boundedValid[idx]), 0) /
            (received - 1)) *
            10
        ) / 10
      : 0;
  const status = lossPct > 0 || avgMs > 120 ? 'degraded' : 'good';
  return {
    sent: safeSent,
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

  // Strict allowlist check: every target host must be a validated trimmed IPv4 literal
  const safeTargets = targets
    .filter((t) => isValidIpv4(t.host))
    .map((t) => ({ ...t, host: String(t.host).trim() }));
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

  const pingFailed = !pingRes.ok;
  const rawPings =
    pingRes.ok && pingRes.data ? (Array.isArray(pingRes.data) ? pingRes.data : [pingRes.data]) : [];
  const pingByHost = new Map(rawPings.map((r) => [r.host, r]));

  const pingTargets = safeTargets.map((target) => {
    if (pingFailed) {
      return {
        ...target,
        sent: 4,
        received: 0,
        lossPct: 100,
        minMs: null,
        avgMs: null,
        maxMs: null,
        jitterMs: null,
        status: 'unreachable',
        error: pingRes.error || 'Ping probe failed',
      };
    }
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
    ok: !pingFailed || okDns.length > 0,
    ...(pingFailed ? { pingError: pingRes.error || 'Ping probe failed.' } : {}),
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

const ALLOWED_RELIABILITY_DAYS = new Set([1, 7, 14, 30]);
const STORAGE_DISK_PROVIDER_RE = /^(?:disk|stornvme|storahci|nvme|ntfs|microsoft-windows-ntfs|partmgr|volmgr|iaStor|amd_sata|secnvme|spaceport)/i;
const BUGCHECK_PROVIDER_RE = /^(?:Microsoft-Windows-WER-SystemErrorReporting|BugCheck)$/i;
const WHEA_PROVIDER_RE = /^Microsoft-Windows-WHEA-Logger$/i;
const KERNEL_POWER_PROVIDER_RE = /^Microsoft-Windows-Kernel-Power$/i;
const EVENTLOG_PROVIDER_RE = /^EventLog$/i;
const DISPLAY_PROVIDER_RE = /^(?:Display|nvlddmkm|amdwddmg|amdkmdag|igfx|igdkmdn64)$/i;
const APP_ERROR_PROVIDER_RE = /^Application Error$/i;
const APP_HANG_PROVIDER_RE = /^Application Hang$/i;

export function normalizeReliabilityDays(rawDays) {
  const num = Number.parseInt(String(rawDays ?? '7'), 10);
  return ALLOWED_RELIABILITY_DAYS.has(num) ? num : 7;
}

function cleanEventText(raw, maxLen = 1800) {
  const text = String(raw ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/\u0000/g, '')
    .trim();
  if (text.length <= maxLen) return text;
  return `${text.slice(0, maxLen).trimEnd()}…`;
}

function normalizeHexCode(val) {
  const s = String(val ?? '').trim();
  if (!s) return null;
  if (/^0x[0-9a-f]{4,16}$/i.test(s)) return s.toLowerCase();
  if (/^[0-9a-f]{8}$/i.test(s)) return `0x${s.toLowerCase()}`;
  return null;
}

function cleanPropString(props, idx) {
  if (!Array.isArray(props) || idx < 0 || idx >= props.length) return null;
  const val = String(props[idx] ?? '').trim();
  return val || null;
}

export function classifyReliabilityEvent(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const logName = String(raw.logName || '').trim();
  const eventId = Number(raw.eventId);
  const provider = String(raw.provider || '').trim();
  const props = Array.isArray(raw.properties) ? raw.properties : [];
  const message = cleanEventText(raw.message || '', 1800);
  const firstLine = message.split('\n').find((l) => l.trim())?.trim() || '';
  const timestamp = typeof raw.timestamp === 'string' && raw.timestamp.trim() ? raw.timestamp.trim() : null;
  const recordId = raw.recordId ?? `${logName}-${eventId}-${timestamp || '0'}`;

  if (!Number.isInteger(eventId) || !provider) return null;

  // 1. BSOD / Kernel-Power / Unexpected Shutdown (System log)
  if (logName === 'System' && eventId === 41 && KERNEL_POWER_PROVIDER_RE.test(provider)) {
    const bugcheckDec = Number(cleanPropString(props, 0));
    const bugcheckHex =
      Number.isInteger(bugcheckDec) && bugcheckDec > 0
        ? `0x${bugcheckDec.toString(16).padStart(8, '0')}`
        : null;
    return {
      id: `${logName}:${recordId}`,
      timestamp,
      logName,
      eventId,
      provider,
      category: 'bsod-power',
      severity: 'critical',
      title: bugcheckHex
        ? `Kernel-Power Unexpected Reboot (BugCheck ${bugcheckHex})`
        : 'Kernel-Power Unexpected Reboot (Power Loss / Freeze)',
      targetApp: null,
      faultingModule: null,
      errorCode: bugcheckHex,
      summary:
        firstLine ||
        'The system rebooted without cleanly shutting down first (power loss, hard reset, or crash).',
      details: message,
    };
  }

  if (logName === 'System' && eventId === 1001 && BUGCHECK_PROVIDER_RE.test(provider)) {
    const p0 = cleanPropString(props, 0);
    const codeMatch = (p0 || message).match(/0x[0-9a-f]{4,16}/i);
    const errorCode = codeMatch ? codeMatch[0].toLowerCase() : null;
    return {
      id: `${logName}:${recordId}`,
      timestamp,
      logName,
      eventId,
      provider,
      category: 'bsod-power',
      severity: 'critical',
      title: errorCode ? `Windows BugCheck / BSOD (${errorCode})` : 'Windows BugCheck / Blue Screen',
      targetApp: null,
      faultingModule: null,
      errorCode,
      summary: firstLine || 'The computer rebooted from a Windows kernel bugcheck.',
      details: message,
    };
  }

  if (logName === 'System' && eventId === 6008 && EVENTLOG_PROVIDER_RE.test(provider)) {
    return {
      id: `${logName}:${recordId}`,
      timestamp,
      logName,
      eventId,
      provider,
      category: 'bsod-power',
      severity: 'critical',
      title: 'Unexpected System Shutdown',
      targetApp: null,
      faultingModule: null,
      errorCode: null,
      summary: firstLine || 'The previous system shutdown was unexpected.',
      details: message,
    };
  }

  // 2. Display Driver Reset (TDR) & Storage / WHEA Hardware Errors (System log)
  if (logName === 'System' && eventId === 4101 && DISPLAY_PROVIDER_RE.test(provider)) {
    const driverName = cleanPropString(props, 0);
    return {
      id: `${logName}:${recordId}`,
      timestamp,
      logName,
      eventId,
      provider,
      category: 'driver-hw',
      severity: 'warning',
      title: driverName
        ? `GPU Display Driver Reset (${driverName})`
        : 'GPU Display Driver Reset (TDR)',
      targetApp: driverName,
      faultingModule: driverName,
      errorCode: 'TDR-4101',
      summary:
        firstLine ||
        'Display driver stopped responding and was successfully recovered by Windows (TDR).',
      details: message,
    };
  }

  if (logName === 'System' && (eventId === 18 || eventId === 19) && WHEA_PROVIDER_RE.test(provider)) {
    return {
      id: `${logName}:${recordId}`,
      timestamp,
      logName,
      eventId,
      provider,
      category: 'driver-hw',
      severity: eventId === 18 ? 'critical' : 'warning',
      title:
        eventId === 18
          ? 'WHEA Fatal Hardware Error (CPU / Bus / PCIe)'
          : 'WHEA Corrected Hardware Error (CPU / Cache / PCIe)',
      targetApp: null,
      faultingModule: null,
      errorCode: `WHEA-${eventId}`,
      summary:
        firstLine ||
        'Windows Hardware Error Architecture logged a CPU, memory, or PCIe hardware error.',
      details: message,
    };
  }

  if (
    logName === 'System' &&
    (eventId === 7 || eventId === 51 || eventId === 129 || eventId === 153) &&
    STORAGE_DISK_PROVIDER_RE.test(provider)
  ) {
    const deviceTarget = cleanPropString(props, 0);
    const titleById = {
      7: 'Disk Bad Block Detected',
      51: 'Storage Paging Error',
      129: 'Storage Controller Reset (NVMe / SATA)',
      153: 'Storage I/O Operation Retried',
    };
    return {
      id: `${logName}:${recordId}`,
      timestamp,
      logName,
      eventId,
      provider,
      category: 'driver-hw',
      severity: eventId === 7 ? 'critical' : 'warning',
      title: titleById[eventId] || `Storage Driver Warning (Event ${eventId})`,
      targetApp: deviceTarget,
      faultingModule: provider,
      errorCode: `DISK-${eventId}`,
      summary:
        firstLine ||
        `Storage subsystem (${provider}) logged event ${eventId} — check NVMe SMART health and cabling.`,
      details: message,
    };
  }

  // 3. Application Crashes & Hangs (Application log — locale-invariant via Properties[])
  if (logName === 'Application' && eventId === 1000 && APP_ERROR_PROVIDER_RE.test(provider)) {
    const targetApp = cleanPropString(props, 0);
    const faultingModule = cleanPropString(props, 3);
    const errorCode = normalizeHexCode(cleanPropString(props, 6));
    return {
      id: `${logName}:${recordId}`,
      timestamp,
      logName,
      eventId,
      provider,
      category: 'app-crash',
      severity: 'error',
      title: targetApp ? `${targetApp} Crashed` : 'Application Crash',
      targetApp,
      faultingModule,
      errorCode,
      summary:
        targetApp && faultingModule
          ? `Faulting module: ${faultingModule}${errorCode ? ` (${errorCode})` : ''}`
          : firstLine || 'An application terminated unexpectedly.',
      details: message,
    };
  }

  if (logName === 'Application' && eventId === 1002 && APP_HANG_PROVIDER_RE.test(provider)) {
    const targetApp = cleanPropString(props, 0);
    return {
      id: `${logName}:${recordId}`,
      timestamp,
      logName,
      eventId,
      provider,
      category: 'app-crash',
      severity: 'warning',
      title: targetApp ? `${targetApp} Stopped Responding` : 'Application Hang',
      targetApp,
      faultingModule: null,
      errorCode: 'HANG-1002',
      summary:
        targetApp
          ? `${targetApp} stopped interacting with Windows and was closed.`
          : firstLine || 'An application stopped responding.',
      details: message,
    };
  }

  return null;
}

export function normalizeReliabilitySnapshot(rawEvents, { days = 7, minidumps = [] } = {}) {
  const safeDays = normalizeReliabilityDays(days);
  const events = [];
  const seenIds = new Set();

  for (const raw of Array.isArray(rawEvents) ? rawEvents : []) {
    const item = classifyReliabilityEvent(raw);
    if (!item || seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    events.push(item);
  }

  events.sort((a, b) => {
    const ta = a.timestamp ? Date.parse(a.timestamp) : 0;
    const tb = b.timestamp ? Date.parse(b.timestamp) : 0;
    return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
  });

  let bsodPowerCount = 0;
  let appCrashCount = 0;
  let driverHardwareCount = 0;
  const appCounts = new Map();

  for (const ev of events) {
    if (ev.category === 'bsod-power') bsodPowerCount += 1;
    else if (ev.category === 'app-crash') {
      appCrashCount += 1;
      if (ev.targetApp) {
        const key = ev.targetApp.toLowerCase();
        const prev = appCounts.get(key);
        appCounts.set(key, { name: prev ? prev.name : ev.targetApp, count: (prev?.count || 0) + 1 });
      }
    } else if (ev.category === 'driver-hw') {
      driverHardwareCount += 1;
    }
  }

  const normalizedDumps = (Array.isArray(minidumps) ? minidumps : [])
    .filter((d) => d && typeof d.name === 'string' && d.name.trim())
    .map((d) => ({
      name: d.name.trim(),
      modifiedAt: typeof d.modifiedAt === 'string' ? d.modifiedAt : null,
      sizeBytes: typeof d.sizeBytes === 'number' && Number.isFinite(d.sizeBytes) ? d.sizeBytes : 0,
    }))
    .slice(0, 20);

  const topCrashingApps = Array.from(appCounts.values())
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, 5);

  const hasCriticalHw = events.some(
    (e) => e.category === 'driver-hw' && e.severity === 'critical'
  );
  const cappedEvents = events.slice(0, 100);
  let status = 'stable';
  let verdict = `No crashes, unexpected shutdowns, or hardware resets in the last ${safeDays} day${safeDays === 1 ? '' : 's'}.`;

  if (bsodPowerCount > 0 || normalizedDumps.length > 0 || hasCriticalHw) {
    status = 'critical';
    const parts = [];
    if (bsodPowerCount > 0) parts.push(`${bsodPowerCount} BSOD/unexpected reboot`);
    if (hasCriticalHw) parts.push('critical hardware/disk error');
    if (normalizedDumps.length > 0) parts.push(`${normalizedDumps.length} minidump(s)`);
    verdict = `Critical stability events detected (${parts.join(', ')}) over the last ${safeDays} day${safeDays === 1 ? '' : 's'}.`;
  } else if (driverHardwareCount > 0 || appCrashCount > 0) {
    status = 'attention';
    const parts = [];
    if (appCrashCount > 0) parts.push(`${appCrashCount} app crash/hang`);
    if (driverHardwareCount > 0) parts.push(`${driverHardwareCount} driver/disk reset`);
    verdict = `${parts.join(' and ')} logged in the last ${safeDays} day${safeDays === 1 ? '' : 's'}.`;
  }

  return {
    days: safeDays,
    summary: {
      totalEvents: events.length,
      bsodPowerCount,
      appCrashCount,
      driverHardwareCount,
      minidumpCount: normalizedDumps.length,
      status,
      verdict,
      topCrashingApps,
    },
    minidumps: normalizedDumps,
    events: cappedEvents,
  };
}

export async function getReliabilityDiagnostics({ days = 7 } = {}) {
  const safeDays = normalizeReliabilityDays(days);
  const windowMs = safeDays * 86_400_000;
  // Filter by BOTH Provider[@Name] and EventID in XPath so noisy unrelated providers
  // sharing IDs 18/19/129/153/1000/1001/1002 never exhaust -MaxEvents and drop real crashes.
  // XPath -FilterXml also gracefully ignores providers not registered on a given machine.
  const script = `
    $since = (Get-Date).AddDays(-${safeDays})
    $events = New-Object System.Collections.Generic.List[object]

    function Add-XmlLogEvents([string]$logName, [string]$xpath, [int]$maxCount) {
      try {
        $xml = "<QueryList><Query Id='0' Path='$logName'><Select Path='$logName'>$xpath</Select></Query></QueryList>"
        $raw = Get-WinEvent -FilterXml $xml -MaxEvents $maxCount -ErrorAction Stop
        foreach ($ev in $raw) {
          $propVals = @()
          if ($ev.Properties) {
            foreach ($p in $ev.Properties) {
              $propVals += if ($null -ne $p.Value) { [string]$p.Value } else { '' }
            }
          }
          $msg = ''
          try { $msg = [string]$ev.Message } catch { $msg = '' }
          $events.Add([PSCustomObject]@{
            recordId = [int64]$ev.RecordId
            logName = $logName
            eventId = [int]$ev.Id
            provider = [string]$ev.ProviderName
            timestamp = if ($ev.TimeCreated) { $ev.TimeCreated.ToUniversalTime().ToString('o') } else { $null }
            properties = $propVals
            message = $msg
          })
        }
      } catch {
        # No matching events or log unavailable — continue cleanly
      }
    }

    $sysXpath = "*[System[TimeCreated[timediff(@SystemTime) &lt;= ${windowMs}] and (" +
      "(Provider[@Name='Microsoft-Windows-Kernel-Power'] and EventID=41) or " +
      "(Provider[@Name='Microsoft-Windows-WER-SystemErrorReporting' or @Name='BugCheck'] and EventID=1001) or " +
      "(Provider[@Name='EventLog'] and EventID=6008) or " +
      "(Provider[@Name='Display' or @Name='nvlddmkm' or @Name='amdwddmg' or @Name='amdkmdag' or @Name='igfx' or @Name='igdkmdn64'] and EventID=4101) or " +
      "(Provider[@Name='Microsoft-Windows-WHEA-Logger'] and (EventID=18 or EventID=19)) or " +
      "(Provider[@Name='disk' or @Name='Disk' or @Name='stornvme' or @Name='storahci' or @Name='nvme' or @Name='Ntfs' or @Name='Microsoft-Windows-Ntfs' or @Name='partmgr' or @Name='volmgr' or @Name='spaceport'] and (EventID=7 or EventID=51 or EventID=129 or EventID=153))" +
      ")]]"
    $appXpath = "*[System[TimeCreated[timediff(@SystemTime) &lt;= ${windowMs}] and (" +
      "(Provider[@Name='Application Error'] and EventID=1000) or " +
      "(Provider[@Name='Application Hang'] and EventID=1002)" +
      ")]]"

    Add-XmlLogEvents 'System' $sysXpath 80
    Add-XmlLogEvents 'Application' $appXpath 80

    $dumps = @()
    $dumpDir = Join-Path $env:SystemRoot 'Minidump'
    if (Test-Path -LiteralPath $dumpDir) {
      try {
        $dumps = @(Get-ChildItem -LiteralPath $dumpDir -Filter '*.dmp' -File -ErrorAction SilentlyContinue |
          Where-Object { $_.LastWriteTime -ge $since } |
          Sort-Object LastWriteTime -Descending |
          Select-Object -First 20 |
          ForEach-Object {
            [PSCustomObject]@{
              name = $_.Name
              modifiedAt = $_.LastWriteTimeUtc.ToString('o')
              sizeBytes = [int64]$_.Length
            }
          })
      } catch {}
    }

    [PSCustomObject]@{
      events = $events
      minidumps = $dumps
    } | ConvertTo-Json -Depth 5 -Compress
  `;

  const res = await runPowerShellJson(script, { timeoutMs: 15_000 });
  if (!res.ok || !res.data) {
    return {
      ok: false,
      error: res.error || 'Failed to inspect Windows Event Log reliability history.',
    };
  }

  const rawEvents = Array.isArray(res.data.events)
    ? res.data.events
    : res.data.events
      ? [res.data.events]
      : [];
  const rawDumps = Array.isArray(res.data.minidumps)
    ? res.data.minidumps
    : res.data.minidumps
      ? [res.data.minidumps]
      : [];

  const normalized = normalizeReliabilitySnapshot(rawEvents, {
    days: safeDays,
    minidumps: rawDumps,
  });

  return {
    ok: true,
    scannedAt: new Date().toISOString(),
    ...normalized,
  };
}
