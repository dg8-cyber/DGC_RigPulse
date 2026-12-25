import dns from 'node:dns/promises';
import { performance } from 'node:perf_hooks';
import {
  checkIsAdmin,
  decodeWindowsOemBuffer,
  execFileWithTreeTimeout,
  explainNoAnswer,
  getCachedWindowsOemCodePage,
  getWindowsOemCodePage,
  runExe,
  runPowerShellJson,
  windowsProgram,
} from './ps.mjs';
import { appendAuditEntry } from './audit-store.mjs';
import { startJob } from './jobs.mjs';
import { getWindowsOsInfo } from './optimizer.mjs';

const IPV4_REGEX =
  /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

export const INTEGRITY_ACTIONS = [
  {
    id: 'dism-check',
    title: 'DISM Quick Health Check',
    runningTitle: 'Checking Windows health',
    commandPreview: 'dism /Online /Cleanup-Image /CheckHealth',
    mode: 'read-only',
    estimatedTime: '2–5 sec',
    requiresAdmin: true,
    description:
      'Instantly inspects Windows Component-Based Servicing (CBS) flags to see if corruption has already been recorded.',
    exe: 'dism.exe',
    args: ['/Online', '/Cleanup-Image', '/CheckHealth'],
  },
  {
    id: 'dism-scan',
    title: 'DISM Deep Component Scan',
    runningTitle: 'Checking Windows core files',
    commandPreview: 'dism /Online /Cleanup-Image /ScanHealth',
    mode: 'read-only',
    estimatedTime: '1–3 min',
    requiresAdmin: true,
    description:
      'Performs a full read-only integrity verification of the Windows WinSxS component store without modifying system files.',
    exe: 'dism.exe',
    args: ['/Online', '/Cleanup-Image', '/ScanHealth'],
  },
  {
    id: 'sfc-verify',
    title: 'SFC System File Verify (Read-Only)',
    runningTitle: 'Checking Windows system files',
    commandPreview: 'sfc /verifyonly',
    mode: 'read-only',
    estimatedTime: '1–3 min',
    requiresAdmin: true,
    description:
      'Scans all protected Windows 10/11 system files and reports any integrity violations without altering files on disk.',
    exe: 'sfc.exe',
    args: ['/verifyonly'],
  },
  {
    id: 'dism-restore',
    title: 'DISM Restore Component Store',
    runningTitle: 'Repairing the Windows image',
    commandPreview: 'dism /Online /Cleanup-Image /RestoreHealth',
    mode: 'repair',
    estimatedTime: '2–5 min',
    requiresAdmin: true,
    description:
      'Downloads healthy replacement files via Windows Update to repair a damaged WinSxS component store. Run before SFC Scan & Repair.',
    exe: 'dism.exe',
    args: ['/Online', '/Cleanup-Image', '/RestoreHealth'],
  },
  {
    id: 'sfc-scan',
    title: 'SFC Scan & Repair System Files',
    runningTitle: 'Repairing Windows system files',
    commandPreview: 'sfc /scannow',
    mode: 'repair',
    estimatedTime: '2–4 min',
    requiresAdmin: true,
    description:
      'Scans all protected Windows system files and automatically replaces corrupted versions using the local WinSxS component store.',
    exe: 'sfc.exe',
    args: ['/scannow'],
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
      'Resets the Winsock catalog, the part of Windows that apps use to go online, and removes add-ons that other programs put there. Does not change Wi-Fi, IP, DNS, VPN or proxy settings. Cannot be undone (reboot required).',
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
    // Skip intermediate DISM progress bars like "[===  12.4%  ]" (or locale comma "[===  12,4%  ]") and partial SFC percentage ticks
    if (/^\[[=\s]+\d+(?:[.,]\d+)?%[=\s]*\]$/.test(line)) continue;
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
  } else if (/pending system repair|pending reboot|restart windows/i.test(lower)) {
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

/**
 * Runs DISM or SFC until it is done. A slow PC can need an hour, and cutting a repair off helps nobody,
 * so there is no time limit. The user can end it through `signal`.
 */
async function runWindowsTool(exe, args, { signal }) {
  const oemCodePage = await getWindowsOemCodePage();
  try {
    const { stdout, stderr } = await execFileWithTreeTimeout(exe, args, {
      timeoutMs: null,
      maxBuffer: 16 * 1024 * 1024,
      encoding: 'buffer',
      signal,
    });
    return {
      ok: true,
      stdout: decodeWindowsBuffer(stdout, { oemCodePage }),
      stderr: decodeWindowsBuffer(stderr, { oemCodePage }),
      exitCode: 0,
      stopped: false,
    };
  } catch (err) {
    const exitCode = typeof err?.code === 'number' ? err.code : 1;
    const stopped = Boolean(err?.stopped);
    const ok = !stopped && (exitCode === 0 || exitCode === 3010);
    return {
      ok,
      stdout: decodeWindowsBuffer(err?.stdout, { oemCodePage }),
      stderr:
        decodeWindowsBuffer(err?.stderr, { oemCodePage }) || (stopped ? '' : explainNoAnswer(exe, err)),
      exitCode,
      stopped,
    };
  }
}

/**
 * Keeps "could not check" (null) apart from "no restart needed" (false).
 */
export function normalizePendingReboot(result) {
  const data = result?.ok && result.data ? result.data : {};
  const flag = (value) => (typeof value === 'boolean' ? value : null);
  return {
    rebootPending: flag(data.rebootPending),
    cbsPending: flag(data.cbsPending),
    windowsUpdatePending: flag(data.windowsUpdatePending),
    pendingFileRenames: flag(data.pendingFileRenames),
  };
}

/** PowerShell code that ends with an object for normalizePendingReboot. */
export const PENDING_REBOOT_SCRIPT = `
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
    }
`;

export async function checkPendingReboot({ timeoutMs = 8000 } = {}) {
  const script = `& { ${PENDING_REBOOT_SCRIPT} } | ConvertTo-Json -Compress`;
  return normalizePendingReboot(await runPowerShellJson(script, { timeoutMs }));
}

export async function getIntegrityOverview() {
  const [isAdmin, pendingReboot] = await Promise.all([checkIsAdmin(), checkPendingReboot()]);
  const osInfo = getWindowsOsInfo();
  const actions = INTEGRITY_ACTIONS.map(({ exe: _exe, args: _args, runningTitle: _r, ...meta }) => ({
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

  let stopNote =
    action.mode === 'repair'
      ? 'The repair will be left unfinished. Run it again later to complete it.'
      : 'You will not get a result. A check never changes your files, so nothing is left half done.';
  if (action.exe === 'dism.exe') {
    // DISM only passes the work on to Windows. After a stopped scan, the next one waited 3.5 minutes.
    stopNote +=
      ' Windows may go on with it in the background, so the next check or repair can take a few minutes longer.';
  }
  const job = startJob({ kind: 'integrity', title: action.runningTitle, stopNote });
  if (!job.ok) return job;

  const startedAt = new Date().toISOString();
  const t0 = performance.now();
  activeIntegrityJob = { actionId: action.id, startedAt };

  try {
    const res = await runWindowsTool(windowsProgram('System32', action.exe), action.args, {
      signal: job.signal,
    });
    const durationMs = Math.round(performance.now() - t0);
    const parsed = parseIntegrityResult(action.id, res.stdout, res.stderr, res.exitCode);

    const record = {
      actionId: action.id,
      title: action.title,
      mode: action.mode,
      ranAt: new Date().toISOString(),
      durationMs,
      exitCode: res.exitCode,
      health: res.stopped ? 'stopped' : parsed.health,
      summary: res.stopped ? 'Stopped before it finished.' : parsed.summary,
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
      status: record.health === 'error' || res.stopped ? 'failed' : 'applied',
      reversible: false,
      details: record.output.slice(-600),
    });

    return { ok: true, result: record };
  } finally {
    activeIntegrityJob = null;
    job.finish();
  }
}

export function isValidIpv4(ip) {
  return IPV4_REGEX.test(String(ip || '').trim());
}

const IPV4 = 2;
const IPV6 = 23;

/** Puts together what Windows says about each network adapter. */
function joinNetworkAdapters({ cards, interfaces, addresses, routers, dnsServers }) {
  const adapters = [];
  const seenKeys = new Set();
  const candidates = [];

  const addCandidate = (number, rawName) => {
    const name = typeof rawName === 'string' && rawName.trim() ? rawName.trim() : '';
    const key = `${number}\0${name.toLowerCase()}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    candidates.push({ number, name });
  };

  // The adapter that Windows prefers for the internet comes first.
  for (const r of routers) {
    const fallbackName =
      interfaces.find((i) => i.number === r.number && i.family === IPV4 && i.name)?.name ??
      interfaces.find((i) => i.number === r.number && i.name)?.name ??
      '';
    addCandidate(r.number, r.name || fallbackName);
  }
  for (const iface of interfaces) {
    addCandidate(iface.number, iface.name);
  }

  for (const { number, name } of candidates) {
    const sameNumber = (item) => item.number === number;
    const isThis = (item) =>
      sameNumber(item) && (!item.name || !name || item.name === name);
    // Windows can give two adapters the same number, such as a real one and a virtual one from Docker.
    // Match by (number, alias) whenever alias is known, falling back to number only when unnamed.
    const card = name
      ? cards.find((c) => sameNumber(c) && c.name === name)
      : cards.find(sameNumber);
    if (!card) continue; // Windows hides it, or it is no adapter at all.

    const address = (family) =>
      addresses.find((a) => isThis(a) && a.family === family)?.address ?? null;
    const ipv4 = address(IPV4);
    if (!ipv4 && card.status !== 'Up') continue;
    adapters.push({
      interfaceIndex: number,
      name: card.name,
      description: card.description,
      status: card.status,
      linkSpeed: card.linkSpeed,
      ipv4,
      ipv6: address(IPV6),
      gateway: routers.find(isThis)?.address ?? null,
      dnsServers: dnsServers.find(isThis)?.addresses ?? [],
      dhcpEnabled: interfaces.find((i) => isThis(i) && i.family === IPV4)?.dhcp ?? null,
    });
  }
  return adapters.sort((a, b) => (b.status === 'Up') - (a.status === 'Up'));
}

let networkDiagnosticsInFlight = null;

export async function getNetworkDiagnostics() {
  if (networkDiagnosticsInFlight) return networkDiagnosticsInFlight;
  const run = getNetworkDiagnosticsImpl();
  networkDiagnosticsInFlight = run;
  try {
    return await run;
  } finally {
    if (networkDiagnosticsInFlight === run) networkDiagnosticsInFlight = null;
  }
}

async function getNetworkDiagnosticsImpl() {
  const isAdmin = await checkIsAdmin();
  const script = `
    function Format-NetLinkSpeed($bitsPerSec) {
      if ($null -eq $bitsPerSec) { return 'Unknown' }
      [Decimal]$val = [Decimal]$bitsPerSec
      $postfixes = @('', 'K', 'M', 'G', 'T')
      for ($i = 0; $val -ge 1000 -and $i -lt $postfixes.Length - 1; $i++) {
        $val /= 1000
      }
      return "$([Math]::Round($val, 1)) $($postfixes[$i])bps"
    }

    # Get-NetIPConfiguration would put this together, but it gives up on all adapters if two have the same number.
    $network = $null
    try {
      $network = [PSCustomObject]@{
        cards = @(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetAdapter -ErrorAction Stop | ForEach-Object {
          $nic = $_
          $ifOp = if ($null -ne $nic.InterfaceOperationalStatus) { [int]$nic.InterfaceOperationalStatus } else { 0 }
          $nicStatus = switch ($ifOp) {
            1 { 'Up' }
            3 { 'Testing' }
            4 { 'Unknown' }
            5 { 'Dormant' }
            6 { 'Not Present' }
            7 { 'Lower Layer Down' }
            2 {
              if ([int]$nic.InterfaceAdminStatus -eq 2) { 'Disabled' }
              else {
                $reasons = @()
                if ($nic.OperationalStatusDownDefaultPortNotAuthenticated) { $reasons += 'Not Authenticated' }
                if ($nic.OperationalStatusDownMediaDisconnected) { $reasons += 'Disconnected' }
                if ($nic.OperationalStatusDownLowPowerState) { $reasons += 'Low Power State' }
                if ($reasons.Count -gt 0) { $reasons -join ', ' }
                elseif ([int]$nic.MediaConnectState -eq 2) { 'Disconnected' }
                else { 'Down' }
              }
            }
            default { if ($nic.Status) { [string]$nic.Status } else { 'Unknown' } }
          }
          $rawSpeed = if ($null -ne $nic.TransmitLinkSpeed) { $nic.TransmitLinkSpeed } else { $nic.Speed }
          [PSCustomObject]@{
            number = [int]$nic.InterfaceIndex
            name = [string]$nic.Name
            description = [string]$nic.InterfaceDescription
            status = $nicStatus
            linkSpeed = if ($null -ne $rawSpeed) { Format-NetLinkSpeed $rawSpeed } else { [string]$nic.LinkSpeed }
          }
        })
        # ActiveStore = 1; Dhcp Enabled = 1
        interfaces = @(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetIPInterface -Filter 'Store=1' -ErrorAction Stop | ForEach-Object {
          [PSCustomObject]@{
            number = [int]$_.InterfaceIndex
            name = [string]$_.InterfaceAlias
            family = [int]$_.AddressFamily
            dhcp = ([int]$_.Dhcp -eq 1)
          }
        })
        # Without the IPv6 addresses that only work in the local network (fe80) or that Windows changes every day.
        # PrefixOrigin 4 = RouterAdvertisement; SuffixOrigin 5 = Random
        addresses = @(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetIPAddress -Filter 'Store=1' -ErrorAction Stop | Where-Object {
          $_.IPAddress -notlike 'fe80*' -and -not ([int]$_.PrefixOrigin -eq 4 -and [int]$_.SuffixOrigin -eq 5)
        } | ForEach-Object {
          [PSCustomObject]@{ number = [int]$_.InterfaceIndex; name = [string]$_.InterfaceAlias; family = [int]$_.AddressFamily; address = [string]$_.IPAddress }
        })
        # Having no router counts as an error here. A VPN can say 0.0.0.0, which is no router either.
        routers = @(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetRoute -Filter "DestinationPrefix='0.0.0.0/0' AND Store=1" -ErrorAction SilentlyContinue |
          Where-Object { $_.NextHop -ne '0.0.0.0' } |
          Sort-Object { [int]$_.RouteMetric + [int]$_.InterfaceMetric } |
          ForEach-Object { [PSCustomObject]@{ number = [int]$_.InterfaceIndex; name = [string]$_.InterfaceAlias; address = [string]$_.NextHop } })
        # Without an answer to this one, the rest is still worth showing.
        dnsServers = @(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_DNSClientServerAddress -ErrorAction SilentlyContinue | Where-Object { [int]$_.AddressFamily -eq 2 } | ForEach-Object {
          [PSCustomObject]@{ number = [int]$_.InterfaceIndex; name = [string]$_.InterfaceAlias; addresses = @($_.ServerAddresses | Select-Object -Unique) }
        })
      }
    } catch {}

    $tcp = $null
    try {
      $autoTuningMap = @{ 0 = 'Disabled'; 1 = 'HighlyRestricted'; 2 = 'Restricted'; 3 = 'Normal'; 4 = 'Experimental' }
      $congestionMap = @{ 0 = 'Default'; 1 = 'NewReno'; 2 = 'CTCP'; 3 = 'DCTCP'; 4 = 'LEDBAT'; 5 = 'CUBIC'; 6 = 'BBR2' }
      $ecnMap = @{ 0 = 'Disabled'; 1 = 'Enabled' }
      $timestampsMap = @{ 0 = 'Disabled'; 1 = 'Enabled'; 2 = 'Allowed' }
      $heuristicsMap = @{ 0 = 'Disabled'; 1 = 'Enabled' }
      $setting = Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetTCPSetting -Filter "SettingName='Internet'" -ErrorAction Stop | Select-Object -First 1
      if ($null -ne $setting) {
        $atKey = if ($null -ne $setting.AutoTuningLevelLocal) { [int]$setting.AutoTuningLevelLocal } else { -1 }
        $cpKey = if ($null -ne $setting.CongestionProvider) { [int]$setting.CongestionProvider } else { -1 }
        $ecnKey = if ($null -ne $setting.EcnCapability) { [int]$setting.EcnCapability } else { -1 }
        $tsKey = if ($null -ne $setting.Timestamps) { [int]$setting.Timestamps } else { -1 }
        $shKey = if ($null -ne $setting.ScalingHeuristics) { [int]$setting.ScalingHeuristics } else { -1 }
        $tcp = [PSCustomObject]@{
          autoTuningLevel = if ($autoTuningMap.ContainsKey($atKey)) { $autoTuningMap[$atKey] } else { [string]$setting.AutoTuningLevelLocal }
          congestionProvider = if ($congestionMap.ContainsKey($cpKey)) { $congestionMap[$cpKey] } else { [string]$setting.CongestionProvider }
          ecnCapability = if ($ecnMap.ContainsKey($ecnKey)) { $ecnMap[$ecnKey] } else { [string]$setting.EcnCapability }
          timestamps = if ($timestampsMap.ContainsKey($tsKey)) { $timestampsMap[$tsKey] } else { [string]$setting.Timestamps }
          scalingHeuristics = if ($heuristicsMap.ContainsKey($shKey)) { $heuristicsMap[$shKey] } else { [string]$setting.ScalingHeuristics }
          initialRtoMs = if ($null -ne $setting.InitialRto) { [int]$setting.InitialRto } else { $null }
        }
      }
    } catch {}

    $dnsCacheCount = $null
    try {
      $dnsCacheCount = @(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_DNSClientCache -ErrorAction SilentlyContinue).Count
    } catch {}

    [PSCustomObject]@{
      network = $network
      tcp = $tcp
      dnsCacheCount = $dnsCacheCount
    } | ConvertTo-Json -Depth 5 -Compress
  `;

  // The first answer took up to 17 seconds on a slow PC.
  const res = await runPowerShellJson(script, { timeoutMs: 30_000 });
  if (!res.ok || !res.data) {
    return {
      ok: false,
      error: res.error || 'Failed to read Windows network diagnostics.',
    };
  }

  const { network } = res.data;
  return {
    ok: true,
    scannedAt: new Date().toISOString(),
    isAdmin,
    adaptersReadable: Boolean(network),
    adapters: network ? joinNetworkAdapters(network) : [],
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
  // Resolve the active IPv4 default gateway via direct MSFT_NetRoute CIM query (lowest combined metric),
  // falling back to .NET NetworkInterface only when MSFT_NetRoute returns nothing.
  const pingScript = `
    $gwIp = $null
    $gwName = $null
    try {
      $allNics = [System.Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()
      $nicByIndex = @{}
      foreach ($nic in $allNics) {
        try {
          $v4 = $nic.GetIPProperties().GetIPv4Properties()
          if ($v4) { $nicByIndex[[int]$v4.Index] = [string]$nic.Name }
        } catch {}
      }
      $route = @(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetRoute -Filter "DestinationPrefix='0.0.0.0/0' AND NextHop<>'0.0.0.0' AND Store=1" -ErrorAction SilentlyContinue |
        Where-Object { $_ -and $_.NextHop -and $_.NextHop -ne '0.0.0.0' } |
        Sort-Object { [int]$_.RouteMetric + [int]$_.InterfaceMetric } |
        Select-Object -First 1)
      if ($route.Count -gt 0) {
        $r0 = $route[0]
        $gwIp = [string]$r0.NextHop
        $ifIdx = [int]$r0.InterfaceIndex
        if ($nicByIndex.ContainsKey($ifIdx)) {
          $gwName = $nicByIndex[$ifIdx]
        } elseif ($r0.InterfaceAlias) {
          $gwName = [string]$r0.InterfaceAlias
        }
      }
      if (-not $gwIp) {
        foreach ($nic in $allNics) {
          if ($nic.OperationalStatus -ne [System.Net.NetworkInformation.OperationalStatus]::Up) { continue }
          if ($nic.NetworkInterfaceType -eq [System.Net.NetworkInformation.NetworkInterfaceType]::Loopback) { continue }
          $props = $nic.GetIPProperties()
          if (-not $props) { continue }
          foreach ($gw in $props.GatewayAddresses) {
            if ($gw -and $gw.Address -and $gw.Address.AddressFamily -eq [System.Net.Sockets.AddressFamily]::InterNetwork) {
              $addr = $gw.Address.ToString()
              if ($addr -and $addr -ne '0.0.0.0') {
                $gwIp = $addr
                $gwName = [string]$nic.Name
                break
              }
            }
          }
          if ($gwIp) { break }
        }
      }
    } catch {}

    $hosts = New-Object System.Collections.Generic.List[string]
    if ($gwIp) { [void]$hosts.Add($gwIp) }
    foreach ($sh in @(${STATIC_PING_TARGETS.map((t) => `'${t.host}'`).join(', ')})) {
      if (-not $hosts.Contains($sh)) { [void]$hosts.Add($sh) }
    }
    if ($hosts.Count -eq 0) {
      [PSCustomObject]@{ gatewayIp = $null; gatewayName = $null; results = @() } | ConvertTo-Json -Compress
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
    [PSCustomObject]@{
      gatewayIp = $gwIp
      gatewayName = $gwName
      results = @($results)
    } | ConvertTo-Json -Depth 4 -Compress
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
  const gwIp = pingRes.ok && isValidIpv4(pingRes.data?.gatewayIp) ? String(pingRes.data.gatewayIp).trim() : null;
  const gwName =
    pingRes.ok && typeof pingRes.data?.gatewayName === 'string' && pingRes.data.gatewayName.trim()
      ? pingRes.data.gatewayName.trim()
      : 'Router';
  const targets = [];
  if (gwIp) {
    targets.push({
      id: 'gateway',
      label: `Default Gateway (${gwName})`,
      host: gwIp,
      kind: 'lan',
    });
  }
  targets.push(...STATIC_PING_TARGETS);
  const safeTargets = targets
    .filter((t) => isValidIpv4(t.host))
    .map((t) => ({ ...t, host: String(t.host).trim() }));

  const rawList = pingRes.ok ? pingRes.data?.results : null;
  const rawPings = rawList ? (Array.isArray(rawList) ? rawList : [rawList]) : [];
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

  const res = await runExe(windowsProgram('System32', action.exe), action.args, {
    timeoutMs: action.timeoutMs,
    encoding: 'oem',
  });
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

function timeOf({ timestamp }) {
  const ms = timestamp ? Date.parse(timestamp) : 0;
  return Number.isFinite(ms) ? ms : 0;
}

// Everything that Windows can write about one crash, the entry that says the most first: the error of the blue
// screen, that the PC started without being shut down, and when Windows was last running.
const CRASH_ENTRY_IDS = [1001, 41, 6008];
const MAX_CRASH_ENTRY_GAP_MS = 3_600_000;

/**
 * Turns the entries about blue screens and sudden shutdowns into one per crash, which carries the others along.
 * Windows writes them when it starts again, each at most once per crash, and always 41 first. So a 41, or a second
 * entry of any other kind, belongs to the next crash, no matter how soon it comes. Each kind can be missing, mostly
 * because the PC crashed again right away. Saving a large crash report can delay the 1001 entry by many minutes.
 */
function mergeCrashEntries(entries) {
  const crashes = [];
  for (const entry of entries.toSorted((a, b) => timeOf(a) - timeOf(b))) {
    const crash = crashes.at(-1);
    const isNextCrash =
      !crash ||
      entry.eventId === 41 ||
      crash.some(({ eventId }) => eventId === entry.eventId) ||
      timeOf(entry) - timeOf(crash.at(-1)) > MAX_CRASH_ENTRY_GAP_MS;
    if (isNextCrash) crashes.push([entry]);
    else crash.push(entry);
  }
  return crashes.map((crash) => {
    const [main, ...otherEntries] = crash.sort(
      (a, b) => CRASH_ENTRY_IDS.indexOf(a.eventId) - CRASH_ENTRY_IDS.indexOf(b.eventId)
    );
    return otherEntries.length > 0 ? { ...main, otherEntries } : main;
  });
}

const RELIABILITY_LOG_LABELS = {
  'bsod-power': 'blue screens and sudden shutdowns',
  'app-crash': 'app crashes',
  'driver-hw': 'graphics, drive and hardware errors',
};

/**
 * `unreadable` lists the event categories whose Windows log could not be read. An unreadable log must
 * never be reported as "no crashes".
 */
export function normalizeReliabilitySnapshot(
  rawEvents,
  { days = 7, minidumps = [], minidumpsReadable = true, unreadable: rawUnreadable = [] } = {}
) {
  const safeDays = normalizeReliabilityDays(days);
  const unreadable = Object.keys(RELIABILITY_LOG_LABELS).filter((category) =>
    rawUnreadable.includes(category)
  );
  const entries = [];
  const seenIds = new Set();

  for (const raw of Array.isArray(rawEvents) ? rawEvents : []) {
    const item = classifyReliabilityEvent(raw);
    if (!item || seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    entries.push(item);
  }

  const isAboutCrash = ({ category }) => category === 'bsod-power';
  const events = [
    ...entries.filter((entry) => !isAboutCrash(entry)),
    ...mergeCrashEntries(entries.filter(isAboutCrash)),
  ].sort((a, b) => timeOf(b) - timeOf(a));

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
  const unreadableText =
    unreadable.length === Object.keys(RELIABILITY_LOG_LABELS).length
      ? 'the Windows crash logs'
      : `the log entries for ${unreadable.map((category) => RELIABILITY_LOG_LABELS[category]).join(' or ')}`;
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
  } else if (unreadable.length > 0) {
    status = 'unknown';
    verdict = `RigPulse could not read ${unreadableText}, so it can't say whether this PC had problems in the last ${safeDays} day${safeDays === 1 ? '' : 's'}.`;
  }
  if (unreadable.length > 0 && status !== 'unknown') {
    verdict += ` There may be more, because RigPulse could not read ${unreadableText}.`;
  }

  return {
    days: safeDays,
    unreadable,
    minidumpsReadable: Boolean(minidumpsReadable),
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

const reliabilityInFlight = new Map();

export async function getReliabilityDiagnostics({ days = 7 } = {}) {
  const safeDays = normalizeReliabilityDays(days);
  const existing = reliabilityInFlight.get(safeDays);
  if (existing) return existing;
  const run = getReliabilityDiagnosticsImpl(safeDays);
  reliabilityInFlight.set(safeDays, run);
  try {
    return await run;
  } finally {
    if (reliabilityInFlight.get(safeDays) === run) reliabilityInFlight.delete(safeDays);
  }
}

async function getReliabilityDiagnosticsImpl(safeDays) {
  const windowMs = safeDays * 86_400_000;
  // Filter by BOTH Provider[@Name] and EventID in XPath so noisy unrelated providers
  // sharing IDs 18/19/129/153/1000/1001/1002 never exhaust -MaxEvents and drop real crashes.
  // XPath -FilterXml also gracefully ignores providers not registered on a given machine.
  // Each kind of event is asked for separately, with its own -MaxEvents, so a flood of drive warnings can't
  // hide a blue screen and one failed query is reported on its own. Keep the groups small: Windows rejects
  // a query with more than about 20 names or IDs side by side.
  const script = `
    $since = (Get-Date).AddDays(-${safeDays})
    $events = New-Object System.Collections.Generic.List[object]
    $unreadable = New-Object System.Collections.Generic.List[string]

    function Add-XmlLogEvents([string]$category, [string]$logName, [string]$rules, [int]$maxCount) {
      try {
        $xpath = "*[System[TimeCreated[timediff(@SystemTime) &lt;= ${windowMs}] and ($rules)]]"
        $xml = "<QueryList><Query Id='0' Path='$logName'><Select Path='$logName'>$xpath</Select></Query></QueryList>"
        Get-WinEvent -FilterXml $xml -MaxEvents $maxCount -ErrorAction Stop | ForEach-Object {
          $ev = $_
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
        # Only "no matching events" means the log was read and is empty. Anything else is a failed check.
        if ($_.FullyQualifiedErrorId -notlike 'NoMatchingEventsFound*') { $unreadable.Add($category) }
      }
    }

    $shutdownRules = "(Provider[@Name='Microsoft-Windows-Kernel-Power'] and EventID=41) or " +
      "(Provider[@Name='Microsoft-Windows-WER-SystemErrorReporting' or @Name='BugCheck'] and EventID=1001) or " +
      "(Provider[@Name='EventLog'] and EventID=6008)"
    $hardwareRules = "(Provider[@Name='Display' or @Name='nvlddmkm' or @Name='amdwddmg' or @Name='amdkmdag' or @Name='igfx' or @Name='igdkmdn64'] and EventID=4101) or " +
      "(Provider[@Name='Microsoft-Windows-WHEA-Logger'] and (EventID=18 or EventID=19))"
    $driveRules = "Provider[@Name='disk' or @Name='Disk' or @Name='stornvme' or @Name='storahci' or @Name='nvme' or @Name='Ntfs' or @Name='Microsoft-Windows-Ntfs' or @Name='partmgr' or @Name='volmgr' or @Name='spaceport'] and (EventID=7 or EventID=51 or EventID=129 or EventID=153)"
    $vendorDriveRules = "Provider[@Name='iaStor' or @Name='iaStorA' or @Name='iaStorAC' or @Name='iaStorVD' or @Name='iaStorV' or @Name='amd_sata' or @Name='secnvme'] and (EventID=7 or EventID=51 or EventID=129 or EventID=153)"
    $appRules = "(Provider[@Name='Application Error'] and EventID=1000) or " +
      "(Provider[@Name='Application Hang'] and EventID=1002)"

    # Up to three entries per crash
    Add-XmlLogEvents 'bsod-power' 'System' $shutdownRules 240
    Add-XmlLogEvents 'driver-hw' 'System' $hardwareRules 80
    Add-XmlLogEvents 'driver-hw' 'System' $driveRules 80
    Add-XmlLogEvents 'driver-hw' 'System' $vendorDriveRules 80
    Add-XmlLogEvents 'app-crash' 'Application' $appRules 80

    $dumps = @()
    $dumpsReadable = $true
    $dumpDir = Join-Path $env:SystemRoot 'Minidump'
    try {
      if (Test-Path -LiteralPath $dumpDir -ErrorAction Stop) {
        $dumps = @(Get-ChildItem -LiteralPath $dumpDir -Filter '*.dmp' -File -ErrorAction Stop |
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
      }
    } catch { $dumpsReadable = $false }

    [PSCustomObject]@{
      events = $events
      unreadable = $unreadable
      minidumps = $dumps
      minidumpsReadable = $dumpsReadable
    } | ConvertTo-Json -Depth 5 -Compress
  `;

  // Normally takes about a second, but a busy PC can need more than 15.
  const res = await runPowerShellJson(script, { timeoutMs: 30_000 });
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
    minidumpsReadable: res.data.minidumpsReadable !== false,
    unreadable: [].concat(res.data.unreadable ?? []),
  });
  const { summary, unreadable } = normalized;
  if (summary.status === 'unknown' && unreadable.length === Object.keys(RELIABILITY_LOG_LABELS).length) {
    return { ok: false, error: summary.verdict };
  }

  return {
    ok: true,
    scannedAt: new Date().toISOString(),
    ...normalized,
  };
}

const TCP_STATE_BY_CODE = {
  1: 'Closed',
  2: 'Listen',
  3: 'SynSent',
  4: 'SynReceived',
  5: 'Established',
  6: 'FinWait1',
  7: 'FinWait2',
  8: 'CloseWait',
  9: 'Closing',
  10: 'LastAck',
  11: 'TimeWait',
  12: 'DeleteTCB',
  100: 'Bound',
};

const WELL_KNOWN_PORTS = {
  20: 'FTP Data',
  21: 'FTP',
  22: 'SSH',
  23: 'Telnet',
  25: 'SMTP',
  53: 'DNS',
  67: 'DHCP',
  68: 'DHCP',
  80: 'HTTP',
  123: 'NTP',
  135: 'MS-RPC',
  137: 'NetBIOS',
  138: 'NetBIOS',
  139: 'NetBIOS',
  143: 'IMAP',
  389: 'LDAP',
  443: 'HTTPS',
  445: 'SMB',
  500: 'IKE / VPN',
  587: 'SMTP TLS',
  631: 'IPP Print',
  993: 'IMAPS',
  1433: 'SQL Server',
  1900: 'SSDP / UPnP',
  2375: 'Docker',
  3000: 'Dev HTTP',
  3306: 'MySQL',
  3389: 'RDP',
  4500: 'IPsec NAT-T',
  4780: 'RigPulse',
  5000: 'Dev HTTP',
  5173: 'Vite Dev',
  5353: 'mDNS',
  5355: 'LLMNR',
  5432: 'PostgreSQL',
  5985: 'WinRM HTTP',
  5986: 'WinRM HTTPS',
  6379: 'Redis',
  7680: 'Delivery Opt.',
  8000: 'HTTP Alt',
  8080: 'HTTP Proxy',
  8443: 'HTTPS Alt',
  9222: 'Chrome CDP',
  27017: 'MongoDB',
};

const SYSTEM_SOCKET_PROCESSES = new Set([
  'system',
  'system idle process',
  'svchost',
  'lsass',
  'services',
  'wininit',
  'csrss',
  'spoolsv',
  'dashost',
  'dllhost',
  'wmiprvse',
  'searchhost',
  'sihost',
  'msmpeng',
  'mdcoresvc',
  'memory compression',
  'registry',
]);

const MAX_DISPLAY_SOCKETS = 400;

function stripIpv6Zone(addr) {
  const raw = String(addr || '').trim();
  if (!raw) return '';
  const pct = raw.indexOf('%');
  return pct >= 0 ? raw.slice(0, pct) : raw;
}

function unwrapIpv4Mapped(addr) {
  const clean = stripIpv6Zone(addr).toLowerCase();
  if (clean.startsWith('::ffff:')) {
    return clean.slice(7);
  }
  return clean;
}

export function isWildcardIp(addr) {
  const clean = unwrapIpv4Mapped(addr);
  return clean === '0.0.0.0' || clean === '::' || clean === '*' || clean === '';
}

export function isLoopbackIp(addr) {
  const clean = unwrapIpv4Mapped(addr);
  if (clean === '::1' || clean === 'localhost') return true;
  if (IPV4_REGEX.test(clean)) {
    return clean.startsWith('127.');
  }
  return false;
}

export function isPrivateOrLocalIp(addr) {
  const clean = unwrapIpv4Mapped(addr);
  if (!clean || isWildcardIp(clean) || isLoopbackIp(clean)) return true;
  if (IPV4_REGEX.test(clean)) {
    const parts = clean.split('.').map(Number);
    if (parts[0] === 10) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true; // RFC 6598 CGNAT / Tailscale
    if (parts[0] >= 224) return true; // Multicast / reserved
    return false;
  }
  // IPv6 link-local (fe80::/10), unique local (fc00::/7), multicast (ff00::/8)
  if (/^fe[89ab][0-9a-f]:/i.test(clean)) return true;
  if (/^f[cd][0-9a-f]{2}:/i.test(clean)) return true;
  if (/^ff[0-9a-f]{2}:/i.test(clean)) return true;
  return false;
}

export function normalizeTcpState(rawState) {
  if (typeof rawState === 'number' && Number.isInteger(rawState)) {
    return TCP_STATE_BY_CODE[rawState] || `State(${rawState})`;
  }
  const s = String(rawState ?? '').trim();
  if (!s) return 'Unknown';
  const asNum = Number(s);
  if (Number.isInteger(asNum) && TCP_STATE_BY_CODE[asNum]) {
    return TCP_STATE_BY_CODE[asNum];
  }
  return s;
}

export function classifySocketScope({ protocol, state, localAddress, remoteAddress }) {
  const isListening = protocol === 'UDP' || state === 'Listen' || state === 'Bound';
  if (isListening) {
    if (isLoopbackIp(localAddress)) return 'loopback';
    if (isWildcardIp(localAddress)) return 'wildcard';
    return 'lan';
  }
  if (!remoteAddress || isWildcardIp(remoteAddress) || isLoopbackIp(remoteAddress)) {
    return 'loopback';
  }
  if (isPrivateOrLocalIp(remoteAddress)) {
    return 'lan';
  }
  return 'external';
}

export function getPortServiceHint(localPort, remotePort, state) {
  if (state === 'Listen' || !remotePort) {
    return WELL_KNOWN_PORTS[localPort] || null;
  }
  return WELL_KNOWN_PORTS[remotePort] || WELL_KNOWN_PORTS[localPort] || null;
}

function isSystemSocketProcess(pid, processName, executablePath) {
  if (pid === 0 || pid === 4) return true;
  const lowerName = String(processName || '').trim().toLowerCase().replace(/\.exe$/i, '');
  if (SYSTEM_SOCKET_PROCESSES.has(lowerName)) return true;
  const lowerPath = String(executablePath || '').trim().toLowerCase().replace(/\//g, '\\');
  if (lowerPath && /^[a-z]:\\windows\\(?:system32|syswow64)\\/.test(lowerPath)) {
    return true;
  }
  return false;
}

function socketSortRank(item) {
  if (item.protocol === 'TCP' && item.state === 'Listen') {
    if (item.scope === 'wildcard') return 0;
    if (item.scope === 'lan') return 1;
    return 2;
  }
  if (item.protocol === 'TCP' && item.state === 'Established') {
    if (item.scope === 'external') return 3;
    if (item.scope === 'lan') return 4;
    return 5;
  }
  if (item.protocol === 'UDP') {
    return item.scope === 'wildcard' ? 6 : 7;
  }
  return 8;
}

export function normalizeActiveSocketsSnapshot(rawTcp, rawUdp, rawProcesses = {}) {
  const procLookup = new Map();
  if (rawProcesses && typeof rawProcesses === 'object') {
    if (Array.isArray(rawProcesses)) {
      for (const p of rawProcesses) {
        if (!p || !Number.isInteger(Number(p.pid))) continue;
        procLookup.set(Number(p.pid), {
          name: String(p.name || '').trim() || `PID ${p.pid}`,
          path: typeof p.path === 'string' && p.path.trim() ? p.path.trim() : null,
          company: typeof p.company === 'string' && p.company.trim() ? p.company.trim() : null,
        });
      }
    } else {
      for (const [k, p] of Object.entries(rawProcesses)) {
        const pid = Number(k);
        if (!Number.isInteger(pid) || !p) continue;
        procLookup.set(pid, {
          name: String(p.name || '').trim() || `PID ${pid}`,
          path: typeof p.path === 'string' && p.path.trim() ? p.path.trim() : null,
          company: typeof p.company === 'string' && p.company.trim() ? p.company.trim() : null,
        });
      }
    }
  }

  const resolveProcess = (pid) => {
    if (pid === 0) {
      return { name: 'System Idle Process', path: null, company: 'Microsoft Windows' };
    }
    if (pid === 4) {
      return { name: 'System', path: null, company: 'Microsoft Windows' };
    }
    const found = procLookup.get(pid);
    if (found) return found;
    return { name: `PID ${pid}`, path: null, company: null };
  };

  const items = [];
  const seenKeys = new Set();

  for (const row of Array.isArray(rawTcp) ? rawTcp : []) {
    if (!row || typeof row !== 'object') continue;
    const localAddress = String(row.localAddress ?? '').trim();
    const localPort = Number(row.localPort);
    const pid = Number(row.pid);
    if (!localAddress || !Number.isInteger(localPort) || localPort < 0 || !Number.isInteger(pid) || pid < 0) {
      continue;
    }
    const state = normalizeTcpState(row.state);
    const rawRemoteAddr = String(row.remoteAddress ?? '').trim();
    const rawRemotePort = Number(row.remotePort);
    const hasRemote =
      state !== 'Listen' &&
      state !== 'Bound' &&
      Boolean(rawRemoteAddr) &&
      Number.isInteger(rawRemotePort) &&
      rawRemotePort > 0 &&
      !isWildcardIp(rawRemoteAddr);
    const remoteAddress = hasRemote ? rawRemoteAddr : null;
    const remotePort = hasRemote ? rawRemotePort : null;

    const dedupeKey = `TCP|${localAddress}|${localPort}|${remoteAddress || ''}|${remotePort ?? ''}|${state}|${pid}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const proc = resolveProcess(pid);
    const scope = classifySocketScope({ protocol: 'TCP', state, localAddress, remoteAddress });
    items.push({
      id: dedupeKey,
      protocol: 'TCP',
      state,
      scope,
      localAddress,
      localPort,
      remoteAddress,
      remotePort,
      pid,
      processName: proc.name,
      executablePath: proc.path,
      company: proc.company,
      serviceHint: getPortServiceHint(localPort, remotePort, state),
      isSystemProcess: isSystemSocketProcess(pid, proc.name, proc.path),
    });
  }

  for (const row of Array.isArray(rawUdp) ? rawUdp : []) {
    if (!row || typeof row !== 'object') continue;
    const localAddress = String(row.localAddress ?? '').trim();
    const localPort = Number(row.localPort);
    const pid = Number(row.pid);
    if (!localAddress || !Number.isInteger(localPort) || localPort < 0 || !Number.isInteger(pid) || pid < 0) {
      continue;
    }
    const dedupeKey = `UDP|${localAddress}|${localPort}|${pid}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);

    const proc = resolveProcess(pid);
    const scope = classifySocketScope({
      protocol: 'UDP',
      state: 'Listen',
      localAddress,
      remoteAddress: null,
    });
    items.push({
      id: dedupeKey,
      protocol: 'UDP',
      state: 'Listen',
      scope,
      localAddress,
      localPort,
      remoteAddress: null,
      remotePort: null,
      pid,
      processName: proc.name,
      executablePath: proc.path,
      company: proc.company,
      serviceHint: getPortServiceHint(localPort, null, 'Listen'),
      isSystemProcess: isSystemSocketProcess(pid, proc.name, proc.path),
    });
  }

  // Compute summary over ALL discovered sockets before display capping
  let listeningCount = 0;
  let establishedCount = 0;
  let udpCount = 0;
  let externalCount = 0;
  let wildcardListeningCount = 0;
  let wildcardTcpListeningCount = 0;
  const uniquePids = new Set();

  for (const s of items) {
    uniquePids.add(s.pid);
    if (s.protocol === 'UDP') {
      udpCount += 1;
      if (s.scope === 'wildcard') wildcardListeningCount += 1;
    } else if (s.state === 'Listen') {
      listeningCount += 1;
      if (s.scope === 'wildcard') {
        wildcardListeningCount += 1;
        wildcardTcpListeningCount += 1;
      }
    } else if (s.state === 'Established') {
      establishedCount += 1;
    }
    if (s.scope === 'external') {
      externalCount += 1;
    }
  }

  items.sort((a, b) => {
    const rankDiff = socketSortRank(a) - socketSortRank(b);
    if (rankDiff !== 0) return rankDiff;
    if (a.localPort !== b.localPort) return a.localPort - b.localPort;
    return a.processName.localeCompare(b.processName) || a.pid - b.pid;
  });

  const truncated = items.length > MAX_DISPLAY_SOCKETS;
  return {
    truncated,
    summary: {
      totalSockets: items.length,
      listeningCount,
      establishedCount,
      udpCount,
      externalCount,
      wildcardListeningCount,
      wildcardTcpListeningCount,
      uniqueProcesses: uniquePids.size,
    },
    sockets: truncated ? items.slice(0, MAX_DISPLAY_SOCKETS) : items,
  };
}

let activeSocketsInFlight = null;

export async function getActiveSocketsDiagnostics() {
  if (activeSocketsInFlight) return activeSocketsInFlight;
  const run = getActiveSocketsDiagnosticsImpl();
  activeSocketsInFlight = run;
  try {
    return await run;
  } finally {
    if (activeSocketsInFlight === run) activeSocketsInFlight = null;
  }
}

async function getActiveSocketsDiagnosticsImpl() {
  const isAdmin = await checkIsAdmin();
  const script = `
    $tcp = @()
    $udp = @()
    $tcpOk = $false
    $udpOk = $false
    $pids = New-Object 'System.Collections.Generic.HashSet[int]'

    $tcpStateMap = @{
      1 = 'Closed'; 2 = 'Listen'; 3 = 'SynSent'; 4 = 'SynReceived'; 5 = 'Established'
      6 = 'FinWait1'; 7 = 'FinWait2'; 8 = 'CloseWait'; 9 = 'Closing'; 10 = 'LastAck'
      11 = 'TimeWait'; 12 = 'DeleteTCB'; 100 = 'Bound'
    }

    try {
      foreach ($c in @(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetTCPConnection -ErrorAction Stop)) {
        $pidVal = [int]$c.OwningProcess
        [void]$pids.Add($pidVal)
        $stKey = if ($null -ne $c.State) { [int]$c.State } else { -1 }
        $stStr = if ($tcpStateMap.ContainsKey($stKey)) { $tcpStateMap[$stKey] } else { [string]$c.State }
        $tcp += [PSCustomObject]@{
          localAddress = [string]$c.LocalAddress
          localPort = [int]$c.LocalPort
          remoteAddress = [string]$c.RemoteAddress
          remotePort = [int]$c.RemotePort
          state = $stStr
          pid = $pidVal
        }
      }
      $tcpOk = $true
    } catch {}

    try {
      foreach ($u in @(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetUDPEndpoint -ErrorAction Stop)) {
        $pidVal = [int]$u.OwningProcess
        [void]$pids.Add($pidVal)
        $udp += [PSCustomObject]@{
          localAddress = [string]$u.LocalAddress
          localPort = [int]$u.LocalPort
          pid = $pidVal
        }
      }
      $udpOk = $true
    } catch {}

    $procs = @()
    $companyCache = @{}
    if ($pids.Count -gt 0) {
      foreach ($p in @(Get-CimInstance Win32_Process -Property ProcessId,Name,ExecutablePath -ErrorAction SilentlyContinue)) {
        $pidVal = [int]$p.ProcessId
        if (-not $pids.Contains($pidVal)) { continue }
        $exePath = if ($p.ExecutablePath) { [string]$p.ExecutablePath } else { $null }
        $pName = if ($p.Name) { ([string]$p.Name) -replace '\\.exe$', '' } else { '' }
        $company = $null
        if ($exePath) {
          if ($companyCache.ContainsKey($exePath)) {
            $company = $companyCache[$exePath]
          } else {
            try {
              $ver = [System.Diagnostics.FileVersionInfo]::GetVersionInfo($exePath)
              if ($ver -and $ver.CompanyName) { $company = [string]$ver.CompanyName.Trim() }
            } catch {}
            $companyCache[$exePath] = $company
          }
        }
        $procs += [PSCustomObject]@{
          pid = $pidVal
          name = $pName
          path = $exePath
          company = $company
        }
      }
    }

    [PSCustomObject]@{
      tcp = $tcp
      udp = $udp
      tcpOk = $tcpOk
      udpOk = $udpOk
      processes = $procs
    } | ConvertTo-Json -Depth 4 -Compress
  `;

  const res = await runPowerShellJson(script, { timeoutMs: 12_000 });
  if (!res.ok || !res.data) {
    return {
      ok: false,
      error: res.error || 'Failed to inspect active Windows TCP/UDP ports and sockets.',
    };
  }
  if (res.data.tcpOk === false && res.data.udpOk === false) {
    return {
      ok: false,
      error: 'Windows did not allow reading active TCP or UDP sockets.',
    };
  }

  const rawTcp = Array.isArray(res.data.tcp) ? res.data.tcp : res.data.tcp ? [res.data.tcp] : [];
  const rawUdp = Array.isArray(res.data.udp) ? res.data.udp : res.data.udp ? [res.data.udp] : [];
  const rawProcs = Array.isArray(res.data.processes)
    ? res.data.processes
    : res.data.processes
      ? [res.data.processes]
      : [];

  const normalized = normalizeActiveSocketsSnapshot(rawTcp, rawUdp, rawProcs);
  const unreadable = [
    ...(res.data.tcpOk === false ? ['tcp'] : []),
    ...(res.data.udpOk === false ? ['udp'] : []),
  ];
  return {
    ok: true,
    scannedAt: new Date().toISOString(),
    isAdmin,
    unreadable,
    ...normalized,
  };
}
