import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  buildCleanPowerShellEnv,
  checkIsAdmin,
  PS_EXE,
  runExe,
  runPowerShellJson,
  windowsProgram,
} from './ps.mjs';
import { findMainPrograms, groupIntoApps, withoutExe } from './apps.mjs';
import { appendAuditEntry } from './audit-store.mjs';
import { normalizeAuthenticodeStatus } from './security.mjs';
import { cleanSmbiosValue } from './smbios.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TELEMETRY_WORKER_SCRIPT = path.join(__dirname, 'telemetry-worker.ps1');
const JSON_PREFIX = '@@RIGPULSE_JSON@@';
const ERR_PREFIX = '@@RIGPULSE_ERR@@';
const MAX_WORKER_STDOUT_BYTES = 4 * 1024 * 1024;
const MAX_WORKER_STDERR_CHARS = 2048;
// How many apps the Overview lists, and how many programs of each
const MAX_APPS = 24;
const MAX_PROGRAMS_PER_APP = 12;
// Asking Windows about every running program is the most work, so not every reading does it
const READ_APPS_EVERY_MS = 8000;

const PROTECTED_PROCESS_NAMES = new Set([
  'system',
  'secure system',
  'registry',
  'idle',
  'smss',
  'csrss',
  'wininit',
  'services',
  'lsass',
  'lsm',
  'winlogon',
  'logonui',
  'svchost',
  'dwm',
  'explorer',
  'fontdrvhost',
  'memory compression',
  'ntoskrnl',
  'audiodg',
  'sihost',
  'taskhostw',
]);

const ALLOWED_PRIORITIES = new Set([
  'Idle',
  'BelowNormal',
  'Normal',
  'AboveNormal',
  'High',
]);

let prevCpuTimes = os.cpus().map((c) => ({ ...c.times }));
let lastCpuUsage = {
  totalPct: 0,
  perCore: new Array(prevCpuTimes.length).fill(0),
};
let cachedStaticProfile = null;
let staticProfileInFlight = null;
let nvidiaSmiAvailable = null;
let nvidiaSmiCooldownUntil = 0;
let cachedHeavy = {
  updatedAt: null,
  gpuUpdatedAt: null,
  apps: [],
  disks: [],
  gpu: {
    name: 'Detecting...',
    utilizationPct: null,
    vramUsedMb: null,
    vramTotalMb: null,
    tempC: null,
    source: 'none',
  },
  memoryDetail: {
    cachedBytes: null,
    committedBytes: null,
    commitLimitBytes: null,
  },
  diskIo: {
    readBytesPerSec: 0,
    writeBytesPerSec: 0,
    totalBytesPerSec: 0,
    activePct: null,
    sampledAt: null,
  },
  networkIo: {
    rxBytesPerSec: 0,
    txBytesPerSec: 0,
    totalBytesPerSec: 0,
    rxBitsPerSec: 0,
    txBitsPerSec: 0,
    totalBitsPerSec: 0,
    activeAdapter: null,
    linkSpeedBps: null,
    sampledAt: null,
  },
};
let prevDiskIoRaw = null;
let prevNetworkIoRaw = null;
let appsReadAt = -Infinity;
let appsRevision = 0;
let lastCpuSampleAt = 0;
let heavyInFlightPromise = null;
let pendingFreshHeavyPromise = null;
let workerProc = null;
let workerPending = null;
let workerGeneration = 0;
let workerConsecutiveFailures = 0;
let workerNextAllowedSpawnAt = 0;

const MAX_APP_SIGNATURE_CACHE = 500;
const SIGNATURE_CHECK_BATCH_SIZE = 3;
const appSignatureCache = new Map();
let latestProgramPaths = new Map();
let sigCheckInFlight = null;
let sigCheckController = null;

function parseWorkerErrorPayload(rawPayload) {
  const trimmed = String(rawPayload || '').trim();
  if (!trimmed) return 'Telemetry worker reported an unknown error.';
  try {
    const parsed = JSON.parse(trimmed);
    if (parsed && typeof parsed.error === 'string' && parsed.error.trim()) {
      return parsed.error.trim();
    }
  } catch {
    // not JSON, return raw string
  }
  return trimmed;
}

export function stopTelemetryWorker({ resetBackoff = true } = {}) {
  workerGeneration += 1;
  if (sigCheckController) {
    sigCheckController.abort();
    sigCheckController = null;
  }
  sigCheckInFlight = null;
  if (resetBackoff) {
    workerConsecutiveFailures = 0;
    workerNextAllowedSpawnAt = 0;
  }
  if (workerPending) {
    clearTimeout(workerPending.timer);
    const pending = workerPending;
    workerPending = null;
    pending.resolve({ ok: false, data: null, error: 'Telemetry worker stopped.' });
  }
  if (workerProc) {
    const procToKill = workerProc;
    workerProc = null;
    if (typeof procToKill._dispose === 'function') {
      procToKill._dispose();
    }
    try {
      procToKill.stdin.write('EXIT\n');
      procToKill.stdin.end();
    } catch {
      // ignore
    }
    setTimeout(() => {
      try {
        if (!procToKill.killed && procToKill.exitCode === null) procToKill.kill();
      } catch {
        // ignore
      }
    }, 300).unref();
  }
}

function recordWorkerFailure() {
  workerConsecutiveFailures = Math.min(10, workerConsecutiveFailures + 1);
  const delayMs = Math.min(30_000, 1000 * 2 ** (workerConsecutiveFailures - 1));
  workerNextAllowedSpawnAt = Date.now() + delayMs;
}

function ensureTelemetryWorker() {
  if (workerProc && !workerProc.killed && workerProc.exitCode === null) {
    return workerProc;
  }
  const now = Date.now();
  if (workerNextAllowedSpawnAt > now) {
    throw new Error(
      `Telemetry worker restarting after backoff (${Math.ceil((workerNextAllowedSpawnAt - now) / 1000)}s remaining).`
    );
  }

  let stdoutBuf = '';
  let stderrTail = '';
  let disposed = false;
  let settled = false;
  let failureRecorded = false;

  const markFailureOnce = () => {
    if (failureRecorded) return;
    failureRecorded = true;
    recordWorkerFailure();
  };

  const child = spawn(
    PS_EXE,
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      TELEMETRY_WORKER_SCRIPT,
    ],
    {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: buildCleanPowerShellEnv(),
    }
  );

  child._dispose = () => {
    disposed = true;
    stdoutBuf = '';
  };

  child.stdin.on('error', () => {});
  child.stderr?.setEncoding('utf8');
  child.stderr?.on('data', (chunk) => {
    if (disposed || settled) return;
    stderrTail = (stderrTail + chunk).slice(-MAX_WORKER_STDERR_CHARS);
  });

  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    if (disposed || settled) return;
    if (Buffer.byteLength(stdoutBuf, 'utf8') + Buffer.byteLength(chunk, 'utf8') > MAX_WORKER_STDOUT_BYTES) {
      stdoutBuf = '';
      settled = true;
      markFailureOnce();
      if (workerPending && workerPending.child === child) {
        const pending = workerPending;
        workerPending = null;
        clearTimeout(pending.timer);
        pending.resolve({ ok: false, data: null, error: 'Telemetry worker stdout buffer limit exceeded.' });
      }
      stopTelemetryWorker({ resetBackoff: false });
      return;
    }

    stdoutBuf += chunk;
    let nlIdx;
    while ((nlIdx = stdoutBuf.indexOf('\n')) !== -1) {
      const line = stdoutBuf.slice(0, nlIdx).replace(/\r$/, '');
      stdoutBuf = stdoutBuf.slice(nlIdx + 1);
      if (!workerPending || workerPending.child !== child) continue;

      if (line.startsWith(JSON_PREFIX)) {
        const pending = workerPending;
        workerPending = null;
        clearTimeout(pending.timer);
        try {
          const parsed = JSON.parse(line.slice(JSON_PREFIX.length));
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
            pending.resolve({
              ok: false,
              data: null,
              error: 'Telemetry JSON payload must be an object.',
            });
          } else {
            workerConsecutiveFailures = 0;
            workerNextAllowedSpawnAt = 0;
            pending.resolve({ ok: true, data: parsed, error: null });
          }
        } catch (err) {
          pending.resolve({ ok: false, data: null, error: `Telemetry JSON parse error: ${err.message}` });
        }
      } else if (line.startsWith(ERR_PREFIX)) {
        const pending = workerPending;
        workerPending = null;
        clearTimeout(pending.timer);
        pending.resolve({
          ok: false,
          data: null,
          error: parseWorkerErrorPayload(line.slice(ERR_PREFIX.length)),
        });
      }
    }
  });

  child.on('exit', () => {
    if (workerProc === child) {
      workerProc = null;
    }
    if (!disposed && !settled) {
      markFailureOnce();
    }
  });

  child.on('close', (code) => {
    if (disposed || settled) return;
    settled = true;
    if (workerProc === child) {
      workerProc = null;
    }
    stdoutBuf = '';
    markFailureOnce();
    const detail = stderrTail.trim() ? ` (${stderrTail.trim()})` : '';
    if (workerPending && workerPending.child === child) {
      const pending = workerPending;
      workerPending = null;
      clearTimeout(pending.timer);
      pending.resolve({
        ok: false,
        data: null,
        error: `Telemetry worker exited unexpectedly (code ${code ?? 'unknown'})${detail}`,
      });
    }
  });

  child.on('error', (err) => {
    if (disposed || settled) return;
    settled = true;
    if (workerProc === child) {
      workerProc = null;
    }
    stdoutBuf = '';
    markFailureOnce();
    if (workerPending && workerPending.child === child) {
      const pending = workerPending;
      workerPending = null;
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, data: null, error: err.message });
    }
  });

  workerProc = child;
  return child;
}

function queryTelemetryWorker({ gpu = false, apps = false }, timeoutMs = apps ? 20000 : 12000) {
  if (workerPending) {
    return workerPending.promise;
  }

  let resolvePending;
  const promise = new Promise((resolve) => {
    resolvePending = resolve;
  });

  let child;
  try {
    child = ensureTelemetryWorker();
  } catch (err) {
    resolvePending({ ok: false, data: null, error: err?.message || 'Failed to launch telemetry worker.' });
    return promise;
  }

  const timer = setTimeout(() => {
    if (workerPending && workerPending.timer === timer) {
      const pending = workerPending;
      workerPending = null;
      recordWorkerFailure();
      stopTelemetryWorker({ resetBackoff: false });
      pending.resolve({ ok: false, data: null, error: 'Telemetry worker timed out.' });
    }
  }, timeoutMs);
  timer.unref();

  workerPending = { promise, resolve: resolvePending, timer, child };
  try {
    child.stdin.write(`SAMPLE${gpu ? ' GPU' : ''}${apps ? ' APPS' : ''}\n`);
  } catch (err) {
    clearTimeout(timer);
    workerPending = null;
    recordWorkerFailure();
    stopTelemetryWorker({ resetBackoff: false });
    resolvePending({ ok: false, data: null, error: err?.message || 'Failed to write to telemetry worker.' });
  }

  return promise;
}

function computeCpuUsage() {
  const now = performance.now();
  if (lastCpuSampleAt > 0 && now - lastCpuSampleAt < 500) {
    return lastCpuUsage;
  }
  const current = os.cpus();
  const perCore = [];
  let totalIdleDelta = 0;
  let totalTickDelta = 0;

  for (let i = 0; i < current.length; i += 1) {
    const curr = current[i].times;
    const prev = prevCpuTimes[i];
    if (!prev) {
      perCore.push(lastCpuUsage.perCore[i] ?? 0);
      continue;
    }
    const currTotal = curr.user + curr.nice + curr.sys + curr.idle + curr.irq;
    const prevTotal = prev.user + prev.nice + prev.sys + prev.idle + prev.irq;
    const totalDelta = currTotal - prevTotal;
    if (totalDelta <= 0) {
      perCore.push(lastCpuUsage.perCore[i] ?? 0);
      continue;
    }
    const idleDelta = Math.max(0, curr.idle - prev.idle);
    const pct = Math.max(0, Math.min(100, Math.round(((totalDelta - idleDelta) / totalDelta) * 100)));
    perCore.push(pct);
    totalIdleDelta += idleDelta;
    totalTickDelta += totalDelta;
  }

  prevCpuTimes = current.map((c) => ({ ...c.times }));
  lastCpuSampleAt = now;
  const totalPct =
    totalTickDelta > 0
      ? Math.max(0, Math.min(100, Math.round(((totalTickDelta - totalIdleDelta) / totalTickDelta) * 100)))
      : lastCpuUsage.totalPct;

  lastCpuUsage = { totalPct, perCore };
  return { totalPct, perCore };
}

export function scoreGpuPriority(gpu) {
  const name = String(gpu?.name || '').toLowerCase();
  let score = 0;
  if (
    name.includes('basic display') ||
    name.includes('virtual') ||
    name.includes('remote display') ||
    name.includes('citrix') ||
    name.includes('parsec') ||
    name.includes('rdp')
  ) {
    score -= 100;
  }
  const isIntegratedVega =
    /\bvega\s+(?:[3-9]|1[01])\b/.test(name) ||
    /\bradeon(?:\s*\(tm\)|\s*™)?\s+vega\s+(?!56\b|64\b)\d+\b/.test(name);
  const isIntegratedArc = /\barc(?:\s*(?:\(tm\)|™))?\s+(?:graphics|1\d{2}v)\b/.test(name);
  const isDiscreteArc =
    /\barc(?:\s*(?:\(tm\)|™))?\s+(?:[ab]\d{2,3}[a-z]?|pro)\b/.test(name) && !isIntegratedArc;
  const isRadeonRx = /\bradeon(?:\s*\(tm\)|\s*™)?\s+rx\b/.test(name) && !isIntegratedVega;
  if (name.includes('rtx') || name.includes('gtx') || isRadeonRx || isDiscreteArc) {
    score += 100;
  }
  if (name.includes('nvidia')) score += 50;
  if (
    /\bradeon(?:\s*\(tm\)|\s*™)?\s+\d{3}m\b/.test(name) ||
    /\bradeon(?:\s*\(tm\)|\s*™)?\s+graphics\b/.test(name) ||
    isIntegratedVega ||
    isIntegratedArc ||
    /\bu?hd\s+graphics\b/.test(name) ||
    /\biris\b/.test(name)
  ) {
    score -= 40;
  }
  if (Number.isFinite(gpu?.vramBytes) && gpu.vramBytes > 0) {
    score += Math.min(30, gpu.vramBytes / (1024 * 1024 * 256));
  }
  return score;
}

const TICKS_PER_SECOND = 10_000_000; // Windows PerfRawData Timestamp_Sys100NS (100ns units)

function toFiniteCounter(value) {
  if (value === null || value === undefined || value === '' || typeof value === 'boolean' || typeof value === 'object') {
    return 0;
  }
  const num = Number(value);
  return Number.isFinite(num) && num >= 0 ? (num === 0 ? 0 : num) : 0;
}

function toValidTimestamp100ns(value) {
  if (
    value === null ||
    value === undefined ||
    value === '' ||
    typeof value === 'boolean' ||
    typeof value === 'object'
  ) {
    return null;
  }
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return null;
  return num === 0 ? 0 : num;
}

/** How much of the time the busiest drive was working, or null when Windows didn't report it. */
function computeBusiestDrivePct(prevDrives, currDrives) {
  const before = new Map((prevDrives ?? []).map((drive) => [drive.name, drive]));
  let busiest = null;
  for (const drive of currDrives ?? []) {
    const prev = before.get(drive.name);
    if (![drive.idle100ns, drive.clock100ns, prev?.idle100ns, prev?.clock100ns].every(Number.isFinite)) {
      continue;
    }
    const idleTicks = drive.idle100ns - prev.idle100ns;
    const clockTicks = drive.clock100ns - prev.clock100ns;
    if (idleTicks < 0 || clockTicks <= 0) continue;
    const busyPct = Math.max(0, Math.round(100 - (idleTicks / clockTicks) * 100));
    busiest = Math.max(busiest ?? 0, busyPct);
  }
  return busiest;
}

export function computeDiskIoRate(prevRaw, currRaw, sampledAt = new Date().toISOString()) {
  if (!currRaw || !prevRaw) {
    return {
      readBytesPerSec: 0,
      writeBytesPerSec: 0,
      totalBytesPerSec: 0,
      activePct: null,
      sampledAt,
    };
  }

  const prevTs = toValidTimestamp100ns(prevRaw.timestamp100ns);
  const currTs = toValidTimestamp100ns(currRaw.timestamp100ns);
  if (prevTs === null || currTs === null || currTs <= prevTs) {
    return {
      readBytesPerSec: 0,
      writeBytesPerSec: 0,
      totalBytesPerSec: 0,
      activePct: null,
      sampledAt,
    };
  }
  const deltaTicks = currTs - prevTs;
  const deltaSec = deltaTicks / TICKS_PER_SECOND;
  if (!Number.isFinite(deltaSec) || deltaSec <= 0.05) {
    return {
      readBytesPerSec: 0,
      writeBytesPerSec: 0,
      totalBytesPerSec: 0,
      activePct: null,
      sampledAt,
    };
  }

  const readDelta = Math.max(0, toFiniteCounter(currRaw.readBytes) - toFiniteCounter(prevRaw.readBytes));
  const writeDelta = Math.max(0, toFiniteCounter(currRaw.writeBytes) - toFiniteCounter(prevRaw.writeBytes));

  const readBytesPerSec = Math.round(readDelta / deltaSec);
  const writeBytesPerSec = Math.round(writeDelta / deltaSec);

  return {
    readBytesPerSec,
    writeBytesPerSec,
    totalBytesPerSec: readBytesPerSec + writeBytesPerSec,
    activePct: computeBusiestDrivePct(prevRaw.drives, currRaw.drives),
    sampledAt,
  };
}

const VIRTUAL_NIC_RE =
  /(?:(?<![a-z0-9])(?:vethernet|hyper[-_]?v|loopback|pseudo|teredo|isatap|wsl|npcap|vmware[_ ]virtual[_ ]ethernet|virtualbox[_ ]host[-_ ]only|tap[-_ ]?(?:windows|[a-z]*vpn)|u?tun\d*|wireguard|tailscale|wan[_ ]miniport|(?:l2tp|sstp)[_ ]miniport|ppp[_ ]adapter|wi[- ]?fi[_ ]direct|kernel[_ ]debug|zerotier|anyconnect|ssl[_ ]?vpn|openvpn|wintun|proton[_ ]?vpn|nordlynx|mullvad[_ ]tunnel|expressvpn[_ ]tun|cloudflare[_ ]warp|global[_ ]?protect|hamachi|docker[_ ]?nat)(?![a-z0-9])|fortinet.*virtual)/i;

export function isVirtualNetworkAdapter(name) {
  return VIRTUAL_NIC_RE.test(String(name || ''));
}

function normalizeAdapterName(name) {
  return String(name || '').trim().toLowerCase();
}

function selectPreferredNetworkAdapters(items) {
  // Exclude Hyper-V / vEthernet / WSL / VPN / loopback virtual switches when physical NICs exist
  // so bridged or tunnelled traffic is never double-counted.
  const physical = items.filter((item) => !isVirtualNetworkAdapter(item?.name));
  if (physical.length > 0) return physical;
  const nonLoopback = items.filter(
    (item) => !/(?<![a-z0-9])loopback(?![a-z0-9])/i.test(String(item?.name || ''))
  );
  if (nonLoopback.length > 0) return nonLoopback;
  return items;
}

export function isShortDuplicateNetworkPoll(prevList, currList) {
  const prevItems = Array.isArray(prevList) ? prevList : prevList ? [prevList] : [];
  const currItems = Array.isArray(currList) ? currList : currList ? [currList] : [];
  if (prevItems.length === 0 || currItems.length === 0) return false;

  const prevByName = new Map();
  for (const item of prevItems) {
    const key = normalizeAdapterName(item?.name);
    if (key && !prevByName.has(key)) prevByName.set(key, item);
  }
  if (prevByName.size === 0) return false;

  const candidates = selectPreferredNetworkAdapters(currItems);
  let matchedCount = 0;

  for (const curr of candidates) {
    const key = normalizeAdapterName(curr?.name);
    if (!key) continue;
    const prev = prevByName.get(key);
    if (!prev) return false;
    matchedCount += 1;

    const prevTs = toValidTimestamp100ns(prev.timestamp100ns);
    const currTs = toValidTimestamp100ns(curr.timestamp100ns);
    if (prevTs === null || currTs === null || currTs < prevTs) return false;
    const deltaTicks = currTs - prevTs;
    const deltaSec = deltaTicks / TICKS_PER_SECOND;
    const rxChanged = toFiniteCounter(curr.rxBytes) !== toFiniteCounter(prev.rxBytes);
    const txChanged = toFiniteCounter(curr.txBytes) !== toFiniteCounter(prev.txBytes);

    if (!Number.isFinite(deltaSec) || deltaSec < 0 || deltaSec > 0.05 || rxChanged || txChanged) {
      return false;
    }
  }

  return matchedCount > 0;
}

export function computeNetworkIoRate(prevList, currList, sampledAt = new Date().toISOString()) {
  const allCurrItems = Array.isArray(currList) ? currList : currList ? [currList] : [];
  const prevItems = Array.isArray(prevList) ? prevList : prevList ? [prevList] : [];

  const currItems = selectPreferredNetworkAdapters(allCurrItems);

  const prevByName = new Map();
  for (const item of prevItems) {
    const key = normalizeAdapterName(item?.name);
    if (key && !prevByName.has(key)) prevByName.set(key, item);
  }

  let totalRxBytesPerSec = 0;
  let totalTxBytesPerSec = 0;
  let busiestAdapter = null;
  let busiestTraffic = -1;
  let fastestAdapter = null;
  let fastestLink = 0;

  for (const curr of currItems) {
    const name = String(curr?.name || '').trim();
    if (!name) continue;
    const linkBps = toFiniteCounter(curr.linkSpeedBps);
    if (linkBps > fastestLink) {
      fastestLink = linkBps;
      fastestAdapter = { name, linkSpeedBps: linkBps };
    }

    const prev = prevByName.get(normalizeAdapterName(name));
    if (!prev) continue;

    const prevTs = toValidTimestamp100ns(prev.timestamp100ns);
    const currTs = toValidTimestamp100ns(curr.timestamp100ns);
    if (prevTs === null || currTs === null || currTs <= prevTs) continue;
    const deltaTicks = currTs - prevTs;
    const deltaSec = deltaTicks / TICKS_PER_SECOND;
    if (!Number.isFinite(deltaSec) || deltaSec <= 0.05) continue;

    const rxDelta = Math.max(0, toFiniteCounter(curr.rxBytes) - toFiniteCounter(prev.rxBytes));
    const txDelta = Math.max(0, toFiniteCounter(curr.txBytes) - toFiniteCounter(prev.txBytes));
    const rxRate = rxDelta / deltaSec;
    const txRate = txDelta / deltaSec;

    totalRxBytesPerSec += rxRate;
    totalTxBytesPerSec += txRate;

    const adapterTraffic = rxRate + txRate;
    if (adapterTraffic > busiestTraffic && (adapterTraffic > 0 || linkBps > 0)) {
      busiestTraffic = adapterTraffic;
      busiestAdapter = { name, linkSpeedBps: linkBps || null };
    }
  }

  const chosen = busiestTraffic > 0 ? busiestAdapter : fastestAdapter ?? busiestAdapter;
  const rxBytesPerSec = Math.round(totalRxBytesPerSec);
  const txBytesPerSec = Math.round(totalTxBytesPerSec);
  const totalBytesPerSec = rxBytesPerSec + txBytesPerSec;

  return {
    rxBytesPerSec,
    txBytesPerSec,
    totalBytesPerSec,
    rxBitsPerSec: rxBytesPerSec * 8,
    txBitsPerSec: txBytesPerSec * 8,
    totalBitsPerSec: totalBytesPerSec * 8,
    activeAdapter: chosen?.name ?? null,
    linkSpeedBps: chosen?.linkSpeedBps ?? null,
    sampledAt,
  };
}

export async function getStaticProfile() {
  if (cachedStaticProfile) return cachedStaticProfile;
  if (staticProfileInFlight) return staticProfileInFlight;

  staticProfileInFlight = (async () => {
    const cpus = os.cpus();
    const script = `
      $os = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue
      $cpu = Get-CimInstance Win32_Processor -Property Name,NumberOfCores,NumberOfLogicalProcessors,MaxClockSpeed -ErrorAction SilentlyContinue | Select-Object -First 1
      $board = Get-CimInstance Win32_BaseBoard -ErrorAction SilentlyContinue | Select-Object -First 1
      $bios = Get-CimInstance Win32_BIOS -ErrorAction SilentlyContinue | Select-Object -First 1
      $batteries = @(Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue)
      $memory = Get-CimInstance Win32_PhysicalMemory -Property Capacity -ErrorAction SilentlyContinue | Measure-Object Capacity -Sum
      $regVramMap = @{}
      Get-ChildItem 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}' -ErrorAction SilentlyContinue |
        Where-Object { $_.PSChildName -match '^\\d{4}$' } |
        ForEach-Object {
          $p = Get-ItemProperty -Path $_.PSPath -ErrorAction SilentlyContinue
          if ($p -and $p.DriverDesc) {
            $descKey = ([string]$p.DriverDesc).Trim()
            if ($descKey) {
              $qw = $p.'HardwareInformation.qwMemorySize'
              if ($null -ne $qw) {
                try {
                  $bytesVal = if ($qw -is [byte[]] -and $qw.Length -ge 8) {
                    [BitConverter]::ToInt64($qw, 0)
                  } else {
                    [int64]$qw
                  }
                  if ($bytesVal -gt 0) {
                    $regVramMap[$descKey] = $bytesVal
                  }
                } catch {}
              }
            }
          }
        }
      $gpus = @(Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue | ForEach-Object {
        $gName = if ($null -ne $_.Name) { ([string]$_.Name).Trim() } else { '' }
        $vram = if ($gName -and $regVramMap.ContainsKey($gName)) { [int64]$regVramMap[$gName] } elseif ($_.AdapterRAM) { [int64]$_.AdapterRAM } else { 0 }
        [PSCustomObject]@{
          name = $gName
          driverVersion = $_.DriverVersion
          driverDate = if ($_.DriverDate) { $_.DriverDate.ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture) } else { $null }
          vramBytes = $vram
          vendor = $_.AdapterCompatibility
        }
      })
      [PSCustomObject]@{
        osCaption = $os.Caption
        osVersion = $os.Version
        osBuild = $os.BuildNumber
        cpuName = $cpu.Name
        cpuCores = $cpu.NumberOfCores
        cpuThreads = $cpu.NumberOfLogicalProcessors
        cpuMaxMhz = $cpu.MaxClockSpeed
        installedRamBytes = $memory.Sum
        boardManufacturer = $board.Manufacturer
        boardProduct = $board.Product
        biosVersion = $bios.SMBIOSBIOSVersion
        biosDate = if ($bios.ReleaseDate) { $bios.ReleaseDate.ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture) } else { $null }
        hasBattery = ($batteries.Count -gt 0)
        gpus = $gpus
      } | ConvertTo-Json -Depth 4 -Compress
    `;

    const [isAdmin, res] = await Promise.all([
      checkIsAdmin(),
      runPowerShellJson(script, { timeoutMs: 15000 }),
    ]);
    const info = res.ok && res.data ? res.data : {};

    const profile = {
      hostname: os.hostname(),
      platform: os.platform(),
      arch: os.arch(),
      isAdmin,
      osCaption: info.osCaption || `Windows (${os.release()})`,
      osVersion: info.osVersion || os.release(),
      osBuild: info.osBuild || '',
      cpuName: (info.cpuName || cpus[0]?.model || 'Unknown CPU').trim(),
      cpuCores: info.cpuCores || cpus.length,
      cpuThreads: info.cpuThreads || cpus.length,
      cpuMaxMhz: info.cpuMaxMhz || cpus[0]?.speed || 0,
      // Windows keeps a little for itself, so what it can use would be "31 GB" on a PC with 32 GB
      totalRamBytes: info.installedRamBytes || os.totalmem(),
      boardManufacturer: cleanSmbiosValue(info.boardManufacturer) ?? 'Unknown',
      boardProduct: cleanSmbiosValue(info.boardProduct) ?? '',
      biosVersion: info.biosVersion || '',
      biosDate: info.biosDate || null,
      hasBattery: Boolean(info.hasBattery),
      gpus: (Array.isArray(info.gpus) ? info.gpus : info.gpus ? [info.gpus] : [])
        .filter((g) => g && typeof g === 'object' && !Array.isArray(g))
        .sort((a, b) => scoreGpuPriority(b) - scoreGpuPriority(a)),
    };

    if (profile.gpus.length > 0) {
      const primaryGpuName =
        typeof profile.gpus[0]?.name === 'string' ? profile.gpus[0].name.trim() : '';
      if (primaryGpuName) {
        cachedHeavy.gpu.name = primaryGpuName;
      }
      const hasNvidia = profile.gpus.some((g) => /nvidia/i.test(`${g.name || ''} ${g.vendor || ''}`));
      if (!hasNvidia) {
        nvidiaSmiAvailable = false;
        nvidiaSmiCooldownUntil = Infinity;
      }
    }

    const hasUsefulData =
      res.ok &&
      res.data &&
      Boolean(info.osCaption || info.cpuName || (Array.isArray(info.gpus) && info.gpus.length > 0));
    if (hasUsefulData) {
      cachedStaticProfile = profile;
    }

    return profile;
  })();

  try {
    return await staticProfileInFlight;
  } finally {
    staticProfileInFlight = null;
  }
}

function parseNullableMetric(raw) {
  const trimmed = String(raw ?? '').trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num) || num < 0) return null;
  return num === 0 ? 0 : num;
}

const NVIDIA_SMI_COOLDOWN_MS = 15_000;

function markNvidiaSmiFailure(permanent = false) {
  nvidiaSmiAvailable = false;
  nvidiaSmiCooldownUntil = permanent ? Infinity : Date.now() + NVIDIA_SMI_COOLDOWN_MS;
}

async function tryNvidiaSmi(preferredGpuName = '') {
  const now = Date.now();
  if (
    nvidiaSmiAvailable === false &&
    (nvidiaSmiCooldownUntil === Infinity || now < nvidiaSmiCooldownUntil)
  ) {
    return null;
  }
  const res = await runExe(
    windowsProgram('System32', 'nvidia-smi.exe'),
    ['--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu', '--format=csv,noheader,nounits'],
    { timeoutMs: 2500 }
  );
  if (!res.ok) {
    const isMissingBinary = res.code === 'ENOENT' || /\bENOENT\b/i.test(res.stderr || '');
    markNvidiaSmiFailure(isMissingBinary);
    return null;
  }
  const lines = String(res.stdout || '').trim().split(/\r?\n/).filter(Boolean);
  if (lines.length === 0) {
    markNvidiaSmiFailure(false);
    return null;
  }
  const parsedRows = [];
  for (const line of lines) {
    const parts = line.split(',').map((p) => p.trim());
    if (parts.length < 5) continue;
    const name = parts.slice(0, parts.length - 4).join(', ').trim();
    if (!name || /^nvidia-smi\b/i.test(name) || /\b(?:failed|error)\b/i.test(name)) continue;
    const rawUtil = parseNullableMetric(parts[parts.length - 4]);
    const utilizationPct = rawUtil === null ? null : Math.min(100, rawUtil);
    const vramUsedMb = parseNullableMetric(parts[parts.length - 3]);
    const vramTotalMb = parseNullableMetric(parts[parts.length - 2]);
    const tempC = parseNullableMetric(parts[parts.length - 1]);
    if (!((vramTotalMb !== null && vramTotalMb > 0) || utilizationPct !== null)) {
      continue;
    }
    parsedRows.push({
      name,
      utilizationPct,
      vramUsedMb,
      vramTotalMb,
      tempC,
      source: 'nvidia-smi',
    });
  }
  if (parsedRows.length === 0) {
    markNvidiaSmiFailure(false);
    return null;
  }
  const preferred = String(preferredGpuName || '').trim().toLowerCase();
  const chosen =
    (preferred && parsedRows.find((r) => r.name.toLowerCase().includes(preferred))) || parsedRows[0];
  nvidiaSmiAvailable = true;
  nvidiaSmiCooldownUntil = 0;
  return chosen;
}

function hasMemoryDetailValues(detail) {
  if (!detail || typeof detail !== 'object') return false;
  return (
    detail.cachedBytes !== null ||
    detail.committedBytes !== null ||
    detail.commitLimitBytes !== null
  );
}

const toList = (value) => (value == null ? [] : [value].flat());

function setCachedAppSignature(pathLower, entry) {
  if (appSignatureCache.has(pathLower)) {
    appSignatureCache.delete(pathLower);
  } else if (appSignatureCache.size >= MAX_APP_SIGNATURE_CACHE) {
    const oldestKey = appSignatureCache.keys().next().value;
    if (oldestKey !== undefined) appSignatureCache.delete(oldestKey);
  }
  appSignatureCache.set(pathLower, entry);
}

function mergeCachedSignaturesIntoLatestApps() {
  if (!Array.isArray(cachedHeavy.apps) || cachedHeavy.apps.length === 0) return false;
  let changed = false;
  const nextApps = cachedHeavy.apps.map((app) => {
    if (!Array.isArray(app.programs) || app.programs.length === 0) return app;
    let appChanged = false;
    const nextPrograms = app.programs.map((program) => {
      const pathLower = latestProgramPaths.get(program.pid);
      if (!pathLower) return program;
      const cached = appSignatureCache.get(pathLower);
      if (!cached) return program;
      if (
        program.signatureStatus === cached.signatureStatus &&
        program.signerName === cached.signerName
      ) {
        return program;
      }
      appChanged = true;
      return {
        ...program,
        signatureStatus: cached.signatureStatus,
        signerName: cached.signerName,
      };
    });
    if (!appChanged) return app;
    changed = true;
    return { ...app, programs: nextPrograms };
  });
  if (changed) {
    cachedHeavy = { ...cachedHeavy, apps: nextApps };
    appsRevision += 1;
  }
  return changed;
}

function isWindowsSystemPath(filePath) {
  const sysRoot = (process.env.SystemRoot || 'C:\\Windows').toLowerCase();
  const lower = filePath.toLowerCase();
  return lower === sysRoot || lower.startsWith(`${sysRoot}\\`);
}

/**
 * Resolves Authenticode signatures for uncached non-Windows app executables in the background
 * (at most 3 per PowerShell call, single non-overlapping runner) so telemetry-worker.ps1 never stalls.
 */
export function scheduleAppSignatureChecks(paths) {
  if (sigCheckInFlight) return sigCheckInFlight;
  const uniquePaths = [];
  const seen = new Set();
  for (const rawPath of toList(paths)) {
    if (typeof rawPath !== 'string') continue;
    const trimmed = rawPath.trim();
    if (!trimmed) continue;
    const pathLower = trimmed.toLowerCase();
    if (seen.has(pathLower) || isWindowsSystemPath(trimmed)) continue;
    seen.add(pathLower);
    uniquePaths.push({ path: trimmed, pathLower });
  }
  if (uniquePaths.length === 0) return Promise.resolve();

  const gen = workerGeneration;
  const controller = new AbortController();
  sigCheckController = controller;

  const runPromise = (async () => {
    try {
      const uncached = [];
      for (const item of uniquePaths) {
        if (gen !== workerGeneration || controller.signal.aborted) return;
        try {
          const st = await fs.stat(item.path);
          if (!st.isFile()) continue;
          const cached = appSignatureCache.get(item.pathLower);
          if (cached && cached.size === st.size && cached.mtimeMs === st.mtimeMs) {
            continue;
          }
          uncached.push({ ...item, size: st.size, mtimeMs: st.mtimeMs });
        } catch {
          // File disappeared or unreadable
        }
      }

      for (let i = 0; i < uncached.length; i += SIGNATURE_CHECK_BATCH_SIZE) {
        if (gen !== workerGeneration || controller.signal.aborted) return;
        const batch = uncached.slice(i, i + SIGNATURE_CHECK_BATCH_SIZE);
        const pathsB64 = Buffer.from(JSON.stringify(batch.map((b) => b.path)), 'utf8').toString('base64');
        const script = `
          $ErrorActionPreference = 'SilentlyContinue'
          $pathsJson = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${pathsB64}'))
          $paths = $pathsJson | ConvertFrom-Json
          $results = @(foreach ($rawPath in $paths) {
            $p = [string]$rawPath
            if ([string]::IsNullOrWhiteSpace($p) -or -not (Test-Path -LiteralPath $p -PathType Leaf)) { continue }
            $sig = Get-AuthenticodeSignature -LiteralPath $p -ErrorAction SilentlyContinue
            [PSCustomObject]@{
              path = $p
              signatureStatus = if ($sig) { [string]$sig.Status } else { $null }
              signerSubject = if ($sig -and $sig.SignerCertificate) { [string]$sig.SignerCertificate.Subject } else { $null }
            }
          })
          ConvertTo-Json -InputObject $results -Depth 3 -Compress
        `;
        const res = await runPowerShellJson(script, { timeoutMs: 15000, signal: controller.signal });
        if (gen !== workerGeneration || controller.signal.aborted) return;
        if (!res.ok) continue;

        const rows = toList(res.data).filter((r) => r && typeof r.path === 'string');
        const byPath = new Map(rows.map((r) => [r.path.trim().toLowerCase(), r]));
        for (const item of batch) {
          const row = byPath.get(item.pathLower);
          const normalized = normalizeAuthenticodeStatus(row?.signatureStatus, row?.signerSubject);
          setCachedAppSignature(item.pathLower, {
            signatureStatus: normalized.signatureStatus,
            signerName: normalized.signerName,
            size: item.size,
            mtimeMs: item.mtimeMs,
          });
        }
        mergeCachedSignaturesIntoLatestApps();
      }
    } finally {
      if (sigCheckInFlight === runPromise) {
        sigCheckInFlight = null;
      }
      if (sigCheckController === controller) {
        sigCheckController = null;
      }
    }
  })();

  sigCheckInFlight = runPromise;
  return runPromise;
}

/** The apps that use the most memory, from what telemetry-worker.ps1 says about the running programs. */
export function listBiggestApps({ programs, programDetails, ownWindows }) {
  const detailsByPid = new Map(toList(programDetails).map((details) => [details.pid, details]));
  const running = toList(programs).map((program) => {
    const details = detailsByPid.get(program.pid);
    return {
      ...program,
      ...details,
      id: program.name.toLowerCase(),
      // Windows does not say where its most protected programs are, so their names have to do
      fromWindows: details?.fromWindows ?? (isProtectedProcess(program.pid, program.name) || null),
      ownWindow: toList(ownWindows).includes(program.pid),
    };
  });
  return groupIntoApps(running, process.pid)
    .map((app) => ({ ...app, memoryBytes: app.programs.reduce((total, p) => total + p.memoryBytes, 0) }))
    .sort((a, b) => b.memoryBytes - a.memoryBytes)
    .slice(0, MAX_APPS)
    .map((app) => {
      const main = findMainPrograms(app);
      const isMain = (program) => main.includes(program);
      const canClose =
        app.kind !== 'windows' &&
        app.kind !== 'own' &&
        // Without its parent, a program could also be a part of RigPulse's own window
        main.every((program) => program.parentPid != null && canEndProgram(program));
      return {
        id: app.id,
        name: app.name,
        kind: app.kind,
        memoryBytes: app.memoryBytes,
        canClose,
        programCount: app.programs.length,
        programs: app.programs
          .sort((a, b) => isMain(b) - isMain(a) || b.memoryBytes - a.memoryBytes)
          // Closing an app means ending all of its main programs, so none of them may be missing
          .slice(0, canClose ? Math.max(MAX_PROGRAMS_PER_APP, main.length) : MAX_PROGRAMS_PER_APP)
          .map((program) => {
            const pathLower =
              typeof program.path === 'string' && program.path.trim()
                ? program.path.trim().toLowerCase()
                : null;
            const cachedSig = pathLower ? appSignatureCache.get(pathLower) : null;
            const sigInfo = cachedSig
              ? { signatureStatus: cachedSig.signatureStatus, signerName: cachedSig.signerName }
              : normalizeAuthenticodeStatus(program.signatureStatus, program.signerSubject);
            return {
              pid: program.pid,
              name: program.name,
              memoryBytes: program.memoryBytes,
              priority: program.priority || null,
              startTime: program.startTime ?? null,
              isMain: isMain(program),
              isProtected: isProtectedProcess(program.pid, program.name),
              ...sigInfo,
            };
          }),
      };
    });
}

async function runSingleHeavyRefresh() {
  const gen = workerGeneration;
  const startedAt = performance.now();
  const includeApps = startedAt - appsReadAt >= READ_APPS_EVERY_MS;

  try {
    const profile = cachedStaticProfile ?? (await getStaticProfile());
    if (gen !== workerGeneration) return cachedHeavy;
    const primaryGpu = profile?.gpus?.[0];
    if (profile?.gpus?.length > 0) {
      const hasNvidia = profile.gpus.some((g) => /nvidia/i.test(`${g.name || ''} ${g.vendor || ''}`));
      if (!hasNvidia) {
        nvidiaSmiAvailable = false;
        nvidiaSmiCooldownUntil = Infinity;
      }
    }

    const inNvidiaCooldown =
      nvidiaSmiAvailable === false &&
      (nvidiaSmiCooldownUntil === Infinity || Date.now() < nvidiaSmiCooldownUntil);
    let nvResult = null;
    let psResult;
    let includeGpuFallback = true;
    if (inNvidiaCooldown) {
      includeGpuFallback = true;
      psResult = await queryTelemetryWorker({ gpu: true, apps: includeApps });
    } else if (nvidiaSmiAvailable === true) {
      includeGpuFallback = false;
      [nvResult, psResult] = await Promise.all([
        tryNvidiaSmi(primaryGpu?.name),
        queryTelemetryWorker({ apps: includeApps }),
      ]);
    } else {
      nvResult = await tryNvidiaSmi(primaryGpu?.name);
      if (gen !== workerGeneration) return cachedHeavy;
      includeGpuFallback = !nvResult;
      psResult = await queryTelemetryWorker({ gpu: includeGpuFallback, apps: includeApps });
    }

    if (gen !== workerGeneration) return cachedHeavy;

    if (psResult.ok && psResult.data) {
      const d = psResult.data;
      let effectiveGpuFallback = d.gpuFallback ?? null;
      let clearedStaleGpu = false;
      if (!nvResult && !includeGpuFallback) {
        // Avoid a duplicate full worker poll on transient nvidia-smi failure; next 3s tick will query CIM GPU counters.
        clearedStaleGpu = true;
      }
      const rawVramTotalMb =
        primaryGpu?.vramBytes && primaryGpu.vramBytes > 0
          ? Math.round(primaryGpu.vramBytes / (1024 * 1024))
          : null;
      const vramUsedMb = effectiveGpuFallback?.vramUsedMb ?? null;
      const nowIso = new Date().toISOString();

      let diskIo = cachedHeavy.diskIo;
      if (d.diskIoRaw) {
        const prevDiskTs = prevDiskIoRaw ? toValidTimestamp100ns(prevDiskIoRaw.timestamp100ns) : null;
        const currDiskTs = toValidTimestamp100ns(d.diskIoRaw.timestamp100ns);
        const diskDeltaSec =
          prevDiskTs !== null && currDiskTs !== null
            ? (currDiskTs - prevDiskTs) / TICKS_PER_SECOND
            : null;
        if (diskDeltaSec === null || !Number.isFinite(diskDeltaSec) || diskDeltaSec < 0 || diskDeltaSec > 0.05) {
          diskIo = computeDiskIoRate(prevDiskIoRaw, d.diskIoRaw, nowIso);
          prevDiskIoRaw = d.diskIoRaw;
        }
      }

      const rawNetList = Array.isArray(d.networkIoRaw)
        ? d.networkIoRaw
        : d.networkIoRaw
          ? [d.networkIoRaw]
          : null;
      let networkIo = cachedHeavy.networkIo;
      if (rawNetList) {
        if (!isShortDuplicateNetworkPoll(prevNetworkIoRaw, rawNetList)) {
          networkIo = computeNetworkIoRate(prevNetworkIoRaw, rawNetList, nowIso);
          prevNetworkIoRaw = rawNetList;
        }
      }

      const primaryGpuName = typeof primaryGpu?.name === 'string' ? primaryGpu.name.trim() : '';
      const hasFreshGpu = Boolean(nvResult) || includeGpuFallback;
      const nextGpu = nvResult
        ? nvResult
        : includeGpuFallback
          ? {
              name: primaryGpuName || 'Integrated / DirectX GPU',
              utilizationPct: effectiveGpuFallback?.utilizationPct ?? null,
              vramUsedMb,
              vramTotalMb:
                rawVramTotalMb && (vramUsedMb === null || rawVramTotalMb >= vramUsedMb)
                  ? rawVramTotalMb
                  : null,
              tempC: null,
              source: effectiveGpuFallback?.utilizationPct != null ? 'cim-gpu-counters' : 'wmi',
            }
          : clearedStaleGpu
            ? {
                name: primaryGpuName || cachedHeavy.gpu.name || 'Integrated / DirectX GPU',
                utilizationPct: null,
                vramUsedMb: null,
                vramTotalMb: rawVramTotalMb,
                tempC: null,
                source: 'none',
              }
            : cachedHeavy.gpu;

      cachedHeavy = {
        updatedAt: nowIso,
        gpuUpdatedAt: hasFreshGpu ? nowIso : clearedStaleGpu ? null : cachedHeavy.gpuUpdatedAt,
        apps: d.running ? listBiggestApps(d.running) : cachedHeavy.apps,
        disks: Array.isArray(d.disks) ? d.disks : d.disks ? [d.disks] : [],
        memoryDetail: hasMemoryDetailValues(d.memoryDetail)
          ? d.memoryDetail
          : cachedHeavy.memoryDetail,
        diskIo,
        networkIo,
        gpu: nextGpu,
      };
      if (d.running) {
        const nextProgramPaths = new Map();
        const uncachedCandidates = [];
        for (const detail of toList(d.running.programDetails)) {
          if (!detail || typeof detail.path !== 'string') continue;
          const trimmedPath = detail.path.trim();
          if (!trimmedPath) continue;
          if (detail.pid != null) {
            nextProgramPaths.set(detail.pid, trimmedPath.toLowerCase());
          }
          if (detail.fromWindows === false) {
            uncachedCandidates.push(trimmedPath);
          }
        }
        latestProgramPaths = nextProgramPaths;
        appsRevision += 1;
        appsReadAt = startedAt;
        void scheduleAppSignatureChecks(uncachedCandidates);
      }
    } else if (nvResult) {
      cachedHeavy.gpu = nvResult;
      cachedHeavy.gpuUpdatedAt = new Date().toISOString();
    }
  } catch {
    // Preserve last known heavy telemetry on transient error
  }

  return cachedHeavy;
}

export async function refreshHeavyMetrics({ forceFresh = false } = {}) {
  if (heavyInFlightPromise) {
    if (!forceFresh) return cachedHeavy;
    if (!pendingFreshHeavyPromise) {
      const waitGen = workerGeneration;
      pendingFreshHeavyPromise = (async () => {
        try {
          await heavyInFlightPromise;
          if (waitGen !== workerGeneration) return cachedHeavy;
          appsReadAt = -Infinity;
          return await refreshHeavyMetrics({ forceFresh: false });
        } finally {
          pendingFreshHeavyPromise = null;
        }
      })();
    }
    return pendingFreshHeavyPromise;
  }
  if (forceFresh) appsReadAt = -Infinity;
  const runPromise = runSingleHeavyRefresh().finally(() => {
    if (heavyInFlightPromise === runPromise) {
      heavyInFlightPromise = null;
    }
  });
  heavyInFlightPromise = runPromise;
  return runPromise;
}

export function getAppsRevision() {
  return appsRevision;
}

export function getLatestApps() {
  return cachedHeavy.apps;
}

export function buildLiveTelemetrySnapshot({ includeApps = true } = {}) {
  const cpu = computeCpuUsage();
  const totalRam = os.totalmem();
  const freeRam = os.freemem();
  const usedRam = Math.max(0, totalRam - freeRam);
  const ramPct = totalRam > 0 ? Math.round((usedRam / totalRam) * 100) : 0;

  return {
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.round(os.uptime()),
    cpu,
    memory: {
      totalBytes: totalRam,
      usedBytes: usedRam,
      freeBytes: freeRam,
      usedPct: ramPct,
      cachedBytes: cachedHeavy.memoryDetail?.cachedBytes ?? null,
      committedBytes: cachedHeavy.memoryDetail?.committedBytes ?? null,
    },
    gpu: cachedHeavy.gpu,
    gpuUpdatedAt: cachedHeavy.gpuUpdatedAt,
    diskIo: cachedHeavy.diskIo,
    networkIo: cachedHeavy.networkIo,
    disks: cachedHeavy.disks,
    ...(includeApps ? { apps: cachedHeavy.apps } : {}),
  };
}

function isProtectedProcessId(pid) {
  const numPid = Number(pid);
  if (!Number.isInteger(numPid) || numPid <= 4) return true;
  if (numPid === process.pid) return true;
  if (Number.isInteger(process.ppid) && process.ppid > 0 && numPid === process.ppid) return true;
  return false;
}

/** Whether RigPulse refuses to end a process, because Windows needs it or because it is RigPulse itself. */
export function isProtectedProcess(pid, name) {
  return isProtectedProcessId(pid) || PROTECTED_PROCESS_NAMES.has(String(name || '').toLowerCase());
}

/**
 * Whether RigPulse offers to end a program. Without its start time, its number could stand for another
 * program by now.
 */
export function canEndProgram({ pid, name, startTime, fromWindows }) {
  return Boolean(startTime) && fromWindows === false && !isProtectedProcess(pid, withoutExe(name));
}

const PROTECTED_PS_LITERAL = Array.from(PROTECTED_PROCESS_NAMES)
  .map((n) => `'${n}'`)
  .join(',');

const DOTNET_UNIX_EPOCH_TICKS = 621355968000000000n;
const MAX_INT64 = 9223372036854775807n;

function parseExpectedStartTimeTicks(value) {
  if (value === undefined || value === null || value === '') return { provided: false, ticks: null };
  if (typeof value === 'bigint') {
    if (value <= 0n || value > MAX_INT64) return { provided: true, error: 'Invalid expectedStartTime.' };
    return { provided: true, ticks: value.toString() };
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed) return { provided: false, ticks: null };
    if (/^\d{17,19}$/.test(trimmed)) {
      const ticks = BigInt(trimmed);
      if (ticks <= 0n || ticks > MAX_INT64) return { provided: true, error: 'Invalid expectedStartTime.' };
      return { provided: true, ticks: ticks.toString() };
    }
    const ms = Date.parse(trimmed);
    if (!Number.isFinite(ms) || ms < 0) return { provided: true, error: 'Invalid expectedStartTime.' };
    const ticks = BigInt(Math.trunc(ms)) * 10000n + DOTNET_UNIX_EPOCH_TICKS;
    if (ticks <= 0n || ticks > MAX_INT64) return { provided: true, error: 'Invalid expectedStartTime.' };
    return { provided: true, ticks: ticks.toString() };
  }
  if (value instanceof Date) {
    const ms = value.getTime();
    if (!Number.isFinite(ms) || ms < 0) return { provided: true, error: 'Invalid expectedStartTime.' };
    const ticks = BigInt(Math.trunc(ms)) * 10000n + DOTNET_UNIX_EPOCH_TICKS;
    return { provided: true, ticks: ticks.toString() };
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value) || value < 0) return { provided: true, error: 'Invalid expectedStartTime.' };
    const ticks = BigInt(Math.trunc(value)) * 10000n + DOTNET_UNIX_EPOCH_TICKS;
    if (ticks <= 0n || ticks > MAX_INT64) return { provided: true, error: 'Invalid expectedStartTime.' };
    return { provided: true, ticks: ticks.toString() };
  }
  return { provided: true, error: 'Invalid expectedStartTime.' };
}

/**
 * Atomically lookup process, pin kernel handle + verify expected name/StartTime against PID reuse,
 * enforce protected process list, and execute the supplied PowerShell action block.
 */
async function runProtectedProcessMutation(
  numPid,
  { protectedMessageVerb, actionScript, expectedName, expectedStartTime }
) {
  let normalizedExpectedName = null;
  if (expectedName !== undefined && expectedName !== null) {
    if (typeof expectedName !== 'string') {
      return { ok: false, data: null, error: 'Invalid expectedName.' };
    }
    const trimmed = expectedName.replace(/\0/g, '').trim();
    if (trimmed) normalizedExpectedName = trimmed;
  }

  const parsedStart = parseExpectedStartTimeTicks(expectedStartTime);
  if (parsedStart.error) {
    return { ok: false, data: null, error: parsedStart.error };
  }

  const expectedNamePs = normalizedExpectedName
    ? `[System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String('${Buffer.from(normalizedExpectedName, 'utf8').toString('base64')}'))`
    : '$null';
  const expectedTicksPs =
    parsedStart.provided && parsedStart.ticks ? `[int64]${parsedStart.ticks}` : '$null';

  const script = `
    $protected = @(${PROTECTED_PS_LITERAL})
    $expectedName = ${expectedNamePs}
    $expectedStartTimeTicks = ${expectedTicksPs}
    $p = $null
    try {
      try {
        $p = Get-Process -Id ${numPid} -ErrorAction Stop
      } catch {
        [PSCustomObject]@{ ok = $false; gone = $true; error = 'This program is no longer running.' } | ConvertTo-Json -Compress
        exit 0
      }
      $initialName = [string]$p.ProcessName
      if ($protected -contains $initialName.ToLowerInvariant()) {
        [PSCustomObject]@{ ok = $false; protected = $true; name = $initialName; error = "Refused: \`"$initialName\`" is a ${protectedMessageVerb} Windows system process." } | ConvertTo-Json -Compress
        exit 0
      }
      try {
        # Pin the kernel process handle before verifying identity or mutating so intra-script PID reuse cannot target a new process.
        $null = $p.Handle
        $p.Refresh()
        if ($p.HasExited -or $p.Id -ne ${numPid}) {
          [PSCustomObject]@{ ok = $false; gone = $true; name = $initialName; error = 'This program is no longer running.' } | ConvertTo-Json -Compress
          exit 0
        }
        $procName = [string]$p.ProcessName
        if (-not [string]::Equals($procName, $initialName, [System.StringComparison]::OrdinalIgnoreCase)) {
          [PSCustomObject]@{ ok = $false; name = $procName; error = 'Process ID was reassigned before action.' } | ConvertTo-Json -Compress
          exit 0
        }
        if ($null -ne $expectedName -and -not [string]::Equals($procName, $expectedName, [System.StringComparison]::OrdinalIgnoreCase)) {
          [PSCustomObject]@{ ok = $false; name = $procName; error = 'Process name did not match expected process.' } | ConvertTo-Json -Compress
          exit 0
        }
        if ($null -ne $expectedStartTimeTicks) {
          $actualTicks = $p.StartTime.ToUniversalTime().Ticks
          if ([math]::Abs([decimal]$actualTicks - [decimal]$expectedStartTimeTicks) -gt 10000000) {
            [PSCustomObject]@{ ok = $false; name = $procName; error = 'Process start time did not match expected process.' } | ConvertTo-Json -Compress
            exit 0
          }
        }
        if ($protected -contains $procName.ToLowerInvariant()) {
          [PSCustomObject]@{ ok = $false; protected = $true; name = $procName; error = "Refused: \`"$procName\`" is a ${protectedMessageVerb} Windows system process." } | ConvertTo-Json -Compress
          exit 0
        }
      } catch {
        [PSCustomObject]@{ ok = $false; name = $initialName; error = $_.Exception.Message } | ConvertTo-Json -Compress
        exit 0
      }
      ${actionScript}
    } finally {
      if ($null -ne $p) { $p.Dispose() }
    }
  `;
  // People end apps when the PC is out of memory, and then PowerShell alone needs many seconds to start
  return runPowerShellJson(script, { timeoutMs: 60_000 });
}

export async function setProcessPriority(pid, priority, opts = {}) {
  const numPid = Number(pid);
  if (isProtectedProcessId(numPid)) {
    return { ok: false, error: 'Refused: invalid or protected process ID.' };
  }
  if (typeof priority !== 'string' || !ALLOWED_PRIORITIES.has(priority)) {
    const label = typeof priority === 'string' ? priority : typeof priority;
    return { ok: false, error: `Invalid priority "${label}".` };
  }
  const { expectedName, expectedStartTime } = opts && typeof opts === 'object' ? opts : {};

  const res = await runProtectedProcessMutation(numPid, {
    protectedMessageVerb: 'protected',
    expectedName,
    expectedStartTime,
    actionScript: `
      $prevPrio = if ($null -ne $p.PriorityClass) { $p.PriorityClass.ToString() } else { 'Unknown' }
      try {
        $p.PriorityClass = [System.Diagnostics.ProcessPriorityClass]::${priority}
        [PSCustomObject]@{ ok = $true; name = $procName; previous = $prevPrio } | ConvertTo-Json -Compress
      } catch {
        [PSCustomObject]@{ ok = $false; name = $procName; error = $_.Exception.Message } | ConvertTo-Json -Compress
      }
    `,
  });
  if (!res.ok || !res.data) {
    return { ok: false, error: res.error || 'Unable to change process priority.' };
  }
  if (!res.data.ok) {
    return {
      ok: false,
      error: res.data.error || 'Unable to change process priority (may require Administrator rights).',
    };
  }

  const procName = String(res.data.name || '');
  const prevPriority = String(res.data.previous || 'Unknown');

  await appendAuditEntry({
    category: 'process',
    action: 'set-priority',
    target: `${procName} (PID ${numPid})`,
    summary: `Changed ${procName} priority from ${prevPriority} to ${priority}`,
    before: { pid: numPid, priority: prevPriority },
    after: { pid: numPid, priority },
    reversible: false,
  });

  return { ok: true, pid: numPid, name: procName, previous: prevPriority, priority };
}

export async function endProcessSafely(pid, opts = {}) {
  const numPid = Number(pid);
  if (isProtectedProcessId(numPid)) {
    return { ok: false, error: 'Refused: cannot terminate protected or DGC_RigPulse process.' };
  }
  const { expectedName, expectedStartTime } = opts && typeof opts === 'object' ? opts : {};

  const res = await runProtectedProcessMutation(numPid, {
    protectedMessageVerb: 'critical',
    expectedName,
    expectedStartTime,
    actionScript: `
      try {
        $p.Kill()
        [PSCustomObject]@{ ok = $true; name = $procName } | ConvertTo-Json -Compress
      } catch {
        [PSCustomObject]@{ ok = $false; gone = $p.HasExited; name = $procName; error = $_.Exception.Message } | ConvertTo-Json -Compress
      }
    `,
  });
  if (!res.ok || !res.data) {
    return { ok: false, error: res.error || 'Failed to stop process.' };
  }
  // Someone else has closed it, or it ended together with another program of the same app
  if (res.data.gone) return { ok: true, pid: numPid, alreadyEnded: true };
  if (!res.data.ok) {
    return {
      ok: false,
      error: res.data.error || 'Failed to stop process (elevation may be required).',
    };
  }

  const procName = String(res.data.name || '');

  await appendAuditEntry({
    category: 'process',
    action: 'terminate',
    target: `${procName} (PID ${numPid})`,
    summary: `Terminated process ${procName} (PID ${numPid})`,
    reversible: false,
  });

  return { ok: true, pid: numPid, name: procName };
}
