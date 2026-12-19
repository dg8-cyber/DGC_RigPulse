import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkIsAdmin, runExe, runPowerShellJson, runPowerShell } from './ps.mjs';
import { appendAuditEntry } from './audit-store.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TELEMETRY_WORKER_SCRIPT = path.join(__dirname, 'telemetry-worker.ps1');
const JSON_PREFIX = '@@RIGPULSE_JSON@@';
const ERR_PREFIX = '@@RIGPULSE_ERR@@';

const PROTECTED_PROCESS_NAMES = new Set([
  'system',
  'registry',
  'idle',
  'smss',
  'csrss',
  'wininit',
  'services',
  'lsass',
  'winlogon',
  'svchost',
  'dwm',
  'explorer',
  'fontdrvhost',
  'memory compression',
  'ntoskrnl',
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
let cachedHeavy = {
  updatedAt: null,
  processes: [],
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
    activePct: 0,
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
let heavyInFlight = false;
let workerProc = null;
let workerStdoutBuf = '';
let workerPending = null;

export function stopTelemetryWorker() {
  if (workerPending) {
    clearTimeout(workerPending.timer);
    const pending = workerPending;
    workerPending = null;
    pending.resolve({ ok: false, data: null, error: 'Telemetry worker stopped.' });
  }
  if (workerProc) {
    try {
      workerProc.stdin.write('EXIT\n');
      workerProc.stdin.end();
    } catch {
      // ignore
    }
    const procToKill = workerProc;
    workerProc = null;
    workerStdoutBuf = '';
    setTimeout(() => {
      try {
        if (!procToKill.killed) procToKill.kill();
      } catch {
        // ignore
      }
    }, 300).unref();
  }
}

function ensureTelemetryWorker() {
  if (workerProc && !workerProc.killed && workerProc.exitCode === null) {
    return workerProc;
  }

  workerStdoutBuf = '';
  const child = spawn(
    'powershell.exe',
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
      stdio: ['pipe', 'pipe', 'ignore'],
    }
  );

  child.stdin.on('error', () => {});
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk) => {
    workerStdoutBuf += chunk;
    let nlIdx;
    while ((nlIdx = workerStdoutBuf.indexOf('\n')) !== -1) {
      const line = workerStdoutBuf.slice(0, nlIdx).replace(/\r$/, '');
      workerStdoutBuf = workerStdoutBuf.slice(nlIdx + 1);
      if (!workerPending) continue;

      if (line.startsWith(JSON_PREFIX)) {
        const pending = workerPending;
        workerPending = null;
        clearTimeout(pending.timer);
        try {
          pending.resolve({ ok: true, data: JSON.parse(line.slice(JSON_PREFIX.length)), error: null });
        } catch (err) {
          pending.resolve({ ok: false, data: null, error: `Telemetry JSON parse error: ${err.message}` });
        }
      } else if (line.startsWith(ERR_PREFIX)) {
        const pending = workerPending;
        workerPending = null;
        clearTimeout(pending.timer);
        pending.resolve({ ok: false, data: null, error: line.slice(ERR_PREFIX.length) });
      }
    }
  });

  child.on('exit', () => {
    if (workerProc === child) {
      workerProc = null;
      workerStdoutBuf = '';
    }
    if (workerPending) {
      const pending = workerPending;
      workerPending = null;
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, data: null, error: 'Telemetry worker exited unexpectedly.' });
    }
  });

  child.on('error', (err) => {
    if (workerProc === child) {
      workerProc = null;
      workerStdoutBuf = '';
    }
    if (workerPending) {
      const pending = workerPending;
      workerPending = null;
      clearTimeout(pending.timer);
      pending.resolve({ ok: false, data: null, error: err.message });
    }
  });

  workerProc = child;
  return child;
}

function queryTelemetryWorker(includeGpuFallback, timeoutMs = 12000) {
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
      stopTelemetryWorker();
      pending.resolve({ ok: false, data: null, error: 'Telemetry worker timed out.' });
    }
  }, timeoutMs);
  timer.unref();

  workerPending = { promise, resolve: resolvePending, timer };
  try {
    child.stdin.write(includeGpuFallback ? 'SAMPLE_FULL\n' : 'SAMPLE_NO_GPU\n');
  } catch (err) {
    clearTimeout(timer);
    workerPending = null;
    stopTelemetryWorker();
    resolvePending({ ok: false, data: null, error: err?.message || 'Failed to write to telemetry worker.' });
  }

  return promise;
}

function computeCpuUsage() {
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
  if (name.includes('rtx') || name.includes('gtx') || name.includes('radeon rx') || name.includes('arc ')) {
    score += 100;
  }
  if (name.includes('nvidia')) score += 50;
  if (name === 'amd radeon(tm) graphics' || name.includes('uhd graphics') || name.includes('iris')) {
    score -= 40;
  }
  if (gpu?.vramBytes) score += Math.min(30, gpu.vramBytes / (1024 * 1024 * 256));
  return score;
}

const TICKS_PER_SECOND = 10_000_000; // Windows PerfRawData Timestamp_Sys100NS (100ns units)

export function computeDiskIoRate(prevRaw, currRaw, sampledAt = new Date().toISOString()) {
  if (!currRaw) {
    return {
      readBytesPerSec: 0,
      writeBytesPerSec: 0,
      totalBytesPerSec: 0,
      activePct: 0,
      sampledAt,
    };
  }
  if (!prevRaw) {
    return {
      readBytesPerSec: 0,
      writeBytesPerSec: 0,
      totalBytesPerSec: 0,
      activePct: 0,
      sampledAt,
    };
  }

  const deltaTicks = Number(currRaw.timestamp100ns) - Number(prevRaw.timestamp100ns);
  const deltaSec = deltaTicks / TICKS_PER_SECOND;
  if (!Number.isFinite(deltaSec) || deltaSec <= 0.05) {
    return {
      readBytesPerSec: 0,
      writeBytesPerSec: 0,
      totalBytesPerSec: 0,
      activePct: 0,
      sampledAt,
    };
  }

  const readDelta = Math.max(0, Number(currRaw.readBytes || 0) - Number(prevRaw.readBytes || 0));
  const writeDelta = Math.max(0, Number(currRaw.writeBytes || 0) - Number(prevRaw.writeBytes || 0));
  const activeDelta = Math.max(
    0,
    Number(currRaw.activeTime100ns || 0) - Number(prevRaw.activeTime100ns || 0)
  );

  const readBytesPerSec = Math.round(readDelta / deltaSec);
  const writeBytesPerSec = Math.round(writeDelta / deltaSec);
  const activePct = Math.max(0, Math.min(100, Math.round((activeDelta / deltaTicks) * 100)));

  return {
    readBytesPerSec,
    writeBytesPerSec,
    totalBytesPerSec: readBytesPerSec + writeBytesPerSec,
    activePct,
    sampledAt,
  };
}

const VIRTUAL_NIC_RE =
  /\b(?:vethernet|hyper-v|loopback|pseudo|teredo|isatap|wsl|dockernat|npcap|vmware virtual ethernet|virtualbox host-only)\b/i;

export function isVirtualNetworkAdapter(name) {
  return VIRTUAL_NIC_RE.test(String(name || ''));
}

export function computeNetworkIoRate(prevList, currList, sampledAt = new Date().toISOString()) {
  const allCurrItems = Array.isArray(currList) ? currList : currList ? [currList] : [];
  const prevItems = Array.isArray(prevList) ? prevList : prevList ? [prevList] : [];

  // Exclude Hyper-V / vEthernet / WSL / loopback virtual switches when physical NICs exist
  // so bridged virtual switch traffic is never double-counted.
  const physicalCurrItems = allCurrItems.filter((item) => !isVirtualNetworkAdapter(item?.name));
  const currItems = physicalCurrItems.length > 0 ? physicalCurrItems : allCurrItems;

  const prevByName = new Map();
  for (const item of prevItems) {
    if (item?.name) prevByName.set(String(item.name), item);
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
    const linkBps = Number(curr.linkSpeedBps) > 0 ? Number(curr.linkSpeedBps) : 0;
    if (linkBps > fastestLink) {
      fastestLink = linkBps;
      fastestAdapter = { name, linkSpeedBps: linkBps };
    }

    const prev = prevByName.get(name);
    if (!prev) continue;

    const deltaTicks = Number(curr.timestamp100ns) - Number(prev.timestamp100ns);
    const deltaSec = deltaTicks / TICKS_PER_SECOND;
    if (!Number.isFinite(deltaSec) || deltaSec <= 0.05) continue;

    const rxDelta = Math.max(0, Number(curr.rxBytes || 0) - Number(prev.rxBytes || 0));
    const txDelta = Math.max(0, Number(curr.txBytes || 0) - Number(prev.txBytes || 0));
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
    const isAdmin = await checkIsAdmin();
    const cpus = os.cpus();
    const script = `
      $os = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue
      $cpu = Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue | Select-Object -First 1
      $board = Get-CimInstance Win32_BaseBoard -ErrorAction SilentlyContinue | Select-Object -First 1
      $bios = Get-CimInstance Win32_BIOS -ErrorAction SilentlyContinue | Select-Object -First 1
      $batteries = @(Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue)
      $regVramMap = @{}
      Get-ChildItem 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}' -ErrorAction SilentlyContinue |
        Where-Object { $_.PSChildName -match '^\\d{4}$' } |
        ForEach-Object {
          $p = Get-ItemProperty -Path $_.PSPath -ErrorAction SilentlyContinue
          if ($p -and $p.DriverDesc) {
            $qw = $p.'HardwareInformation.qwMemorySize'
            if ($null -ne $qw) {
              try {
                $bytesVal = if ($qw -is [byte[]] -and $qw.Length -ge 8) {
                  [BitConverter]::ToInt64($qw, 0)
                } else {
                  [int64]$qw
                }
                if ($bytesVal -gt 0) {
                  $regVramMap[$p.DriverDesc.Trim()] = $bytesVal
                }
              } catch {}
            }
          }
        }
      $gpus = @(Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue | ForEach-Object {
        $gName = ($_.Name -as [string]).Trim()
        $vram = if ($regVramMap.ContainsKey($gName)) { [int64]$regVramMap[$gName] } elseif ($_.AdapterRAM) { [int64]$_.AdapterRAM } else { 0 }
        [PSCustomObject]@{
          name = $gName
          driverVersion = $_.DriverVersion
          driverDate = if ($_.DriverDate) { $_.DriverDate.ToString('yyyy-MM-dd') } else { $null }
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
        boardManufacturer = $board.Manufacturer
        boardProduct = $board.Product
        biosVersion = $bios.SMBIOSBIOSVersion
        biosDate = if ($bios.ReleaseDate) { $bios.ReleaseDate.ToString('yyyy-MM-dd') } else { $null }
        hasBattery = ($batteries.Count -gt 0)
        gpus = $gpus
      } | ConvertTo-Json -Depth 4 -Compress
    `;

    const res = await runPowerShellJson(script, { timeoutMs: 15000 });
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
      totalRamBytes: os.totalmem(),
      boardManufacturer: info.boardManufacturer || 'Unknown',
      boardProduct: info.boardProduct || '',
      biosVersion: info.biosVersion || '',
      biosDate: info.biosDate || null,
      hasBattery: Boolean(info.hasBattery),
      gpus: (Array.isArray(info.gpus) ? info.gpus : info.gpus ? [info.gpus] : []).sort(
        (a, b) => scoreGpuPriority(b) - scoreGpuPriority(a)
      ),
    };

    if (profile.gpus.length > 0) {
      cachedHeavy.gpu.name = profile.gpus[0].name;
      const hasNvidia = profile.gpus.some((g) => /nvidia/i.test(`${g.name || ''} ${g.vendor || ''}`));
      if (!hasNvidia) nvidiaSmiAvailable = false;
    }

    if (res.ok && res.data) {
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

async function tryNvidiaSmi() {
  if (nvidiaSmiAvailable === false) return null;
  const res = await runExe(
    'nvidia-smi',
    ['--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu', '--format=csv,noheader,nounits'],
    { timeoutMs: 2500 }
  );
  if (!res.ok) {
    if (res.code === 'ENOENT' || /\bENOENT\b/i.test(res.stderr || '')) {
      nvidiaSmiAvailable = false;
    }
    return null;
  }
  if (!res.stdout.trim()) return null;
  const line = res.stdout.trim().split(/\r?\n/)[0];
  const parts = line.split(',').map((p) => p.trim());
  if (parts.length < 5) return null;
  nvidiaSmiAvailable = true;
  return {
    name: parts[0],
    utilizationPct: Number.isFinite(Number(parts[1])) ? Number(parts[1]) : null,
    vramUsedMb: Number.isFinite(Number(parts[2])) ? Number(parts[2]) : null,
    vramTotalMb: Number.isFinite(Number(parts[3])) ? Number(parts[3]) : null,
    tempC: Number.isFinite(Number(parts[4])) ? Number(parts[4]) : null,
    source: 'nvidia-smi',
  };
}

export async function refreshHeavyMetrics() {
  if (heavyInFlight) return cachedHeavy;
  heavyInFlight = true;

  try {
    const profile = cachedStaticProfile ?? (await getStaticProfile());
    const primaryGpu = profile?.gpus?.[0];
    if (profile?.gpus?.length > 0) {
      const hasNvidia = profile.gpus.some((g) => /nvidia/i.test(`${g.name || ''} ${g.vendor || ''}`));
      if (!hasNvidia) nvidiaSmiAvailable = false;
    }

    let nvResult = null;
    let psResult;
    if (nvidiaSmiAvailable === false) {
      psResult = await queryTelemetryWorker(true, 12000);
    } else if (nvidiaSmiAvailable === true) {
      [nvResult, psResult] = await Promise.all([
        tryNvidiaSmi(),
        queryTelemetryWorker(false, 12000),
      ]);
    } else {
      nvResult = await tryNvidiaSmi();
      psResult = await queryTelemetryWorker(!nvResult, 12000);
    }

    if (psResult.ok && psResult.data) {
      const d = psResult.data;
      const rawProcs = Array.isArray(d.processes) ? d.processes : d.processes ? [d.processes] : [];
      const processes = rawProcs.map((p) => ({
        ...p,
        isProtected:
          Number(p.pid) <= 4 ||
          Number(p.pid) === process.pid ||
          PROTECTED_PROCESS_NAMES.has(String(p.name || '').toLowerCase()),
      }));
      const rawVramTotalMb =
        primaryGpu?.vramBytes && primaryGpu.vramBytes > 0
          ? Math.round(primaryGpu.vramBytes / (1024 * 1024))
          : null;
      const vramUsedMb = d.gpuFallback?.vramUsedMb ?? null;
      const nowIso = new Date().toISOString();
      const diskIo = d.diskIoRaw
        ? computeDiskIoRate(prevDiskIoRaw, d.diskIoRaw, nowIso)
        : cachedHeavy.diskIo;
      if (d.diskIoRaw) {
        prevDiskIoRaw = d.diskIoRaw;
      }
      const rawNetList = Array.isArray(d.networkIoRaw)
        ? d.networkIoRaw
        : d.networkIoRaw
          ? [d.networkIoRaw]
          : null;
      const networkIo = rawNetList
        ? computeNetworkIoRate(prevNetworkIoRaw, rawNetList, nowIso)
        : cachedHeavy.networkIo;
      if (rawNetList) {
        prevNetworkIoRaw = rawNetList;
      }

      cachedHeavy = {
        updatedAt: nowIso,
        processes,
        disks: Array.isArray(d.disks) ? d.disks : d.disks ? [d.disks] : [],
        memoryDetail: d.memoryDetail ?? cachedHeavy.memoryDetail,
        diskIo,
        networkIo,
        gpu: nvResult ?? {
          name: primaryGpu?.name ?? 'Integrated / DirectX GPU',
          utilizationPct: d.gpuFallback?.utilizationPct ?? null,
          vramUsedMb,
          vramTotalMb:
            rawVramTotalMb && (vramUsedMb === null || rawVramTotalMb >= vramUsedMb)
              ? rawVramTotalMb
              : null,
          tempC: null,
          source: d.gpuFallback?.utilizationPct != null ? 'cim-gpu-counters' : 'wmi',
        },
      };
    } else if (nvResult) {
      cachedHeavy.gpu = nvResult;
      cachedHeavy.updatedAt = new Date().toISOString();
    }
  } catch {
    // Preserve last known heavy telemetry on transient error
  } finally {
    heavyInFlight = false;
  }

  return cachedHeavy;
}

export function buildLiveTelemetrySnapshot() {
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
    diskIo: cachedHeavy.diskIo,
    networkIo: cachedHeavy.networkIo,
    disks: cachedHeavy.disks,
    processes: cachedHeavy.processes,
    selfRssBytes: process.memoryUsage().rss,
  };
}

export async function setProcessPriority(pid, priority) {
  const numPid = Number(pid);
  if (!Number.isInteger(numPid) || numPid <= 4 || numPid === process.pid) {
    return { ok: false, error: 'Refused: invalid or protected process ID.' };
  }
  if (!ALLOWED_PRIORITIES.has(priority)) {
    return { ok: false, error: `Invalid priority "${priority}".` };
  }

  const infoRes = await runPowerShellJson(
    `$p = Get-Process -Id ${numPid} -ErrorAction Stop; [PSCustomObject]@{ name = $p.ProcessName; priority = $p.PriorityClass.ToString() } | ConvertTo-Json -Compress`,
    { timeoutMs: 6000 }
  );
  if (!infoRes.ok || !infoRes.data) {
    return { ok: false, error: infoRes.error || 'Process not found.' };
  }

  const procName = String(infoRes.data.name || '');
  if (PROTECTED_PROCESS_NAMES.has(procName.toLowerCase())) {
    return { ok: false, error: `Refused: "${procName}" is a protected Windows system process.` };
  }

  const prevPriority = infoRes.data.priority;
  const setRes = await runPowerShell(
    `$p = Get-Process -Id ${numPid} -ErrorAction Stop; $p.PriorityClass = [System.Diagnostics.ProcessPriorityClass]::${priority}`,
    { timeoutMs: 6000 }
  );
  if (!setRes.ok) {
    return {
      ok: false,
      error: setRes.stderr || 'Unable to change process priority (may require Administrator rights).',
    };
  }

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

export async function endProcessSafely(pid) {
  const numPid = Number(pid);
  if (!Number.isInteger(numPid) || numPid <= 4 || numPid === process.pid) {
    return { ok: false, error: 'Refused: cannot terminate protected or DGC_RigPulse process.' };
  }

  const infoRes = await runPowerShellJson(
    `$p = Get-Process -Id ${numPid} -ErrorAction Stop; [PSCustomObject]@{ name = $p.ProcessName } | ConvertTo-Json -Compress`,
    { timeoutMs: 6000 }
  );
  if (!infoRes.ok || !infoRes.data) {
    return { ok: false, error: infoRes.error || 'Process not found.' };
  }

  const procName = String(infoRes.data.name || '');
  if (PROTECTED_PROCESS_NAMES.has(procName.toLowerCase())) {
    return { ok: false, error: `Refused: "${procName}" is a critical Windows system process.` };
  }

  const stopRes = await runPowerShell(`Stop-Process -Id ${numPid} -Force -ErrorAction Stop`, {
    timeoutMs: 6000,
  });
  if (!stopRes.ok) {
    return { ok: false, error: stopRes.stderr || 'Failed to stop process (elevation may be required).' };
  }

  await appendAuditEntry({
    category: 'process',
    action: 'terminate',
    target: `${procName} (PID ${numPid})`,
    summary: `Terminated process ${procName} (PID ${numPid})`,
    reversible: false,
  });

  return { ok: true, pid: numPid, name: procName };
}
