import os from 'node:os';
import { checkIsAdmin, runExe, runPowerShellJson, runPowerShell } from './ps.mjs';
import { appendAuditEntry } from './audit-store.mjs';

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
let cachedStaticProfile = null;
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
};
let heavyInFlight = false;

function computeCpuUsage() {
  const current = os.cpus();
  const perCore = [];
  let totalIdleDelta = 0;
  let totalTickDelta = 0;

  for (let i = 0; i < current.length; i += 1) {
    const curr = current[i].times;
    const prev = prevCpuTimes[i] ?? curr;
    const idleDelta = curr.idle - prev.idle;
    const currTotal = curr.user + curr.nice + curr.sys + curr.idle + curr.irq;
    const prevTotal = prev.user + prev.nice + prev.sys + prev.idle + prev.irq;
    const totalDelta = Math.max(1, currTotal - prevTotal);
    const pct = Math.max(0, Math.min(100, Math.round(((totalDelta - idleDelta) / totalDelta) * 100)));
    perCore.push(pct);
    totalIdleDelta += idleDelta;
    totalTickDelta += totalDelta;
  }

  prevCpuTimes = current.map((c) => ({ ...c.times }));
  const totalPct =
    totalTickDelta > 0
      ? Math.max(0, Math.min(100, Math.round(((totalTickDelta - totalIdleDelta) / totalTickDelta) * 100)))
      : 0;

  return { totalPct, perCore };
}

function scoreGpuPriority(gpu) {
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

export async function getStaticProfile() {
  if (cachedStaticProfile) return cachedStaticProfile;

  const isAdmin = await checkIsAdmin();
  const cpus = os.cpus();
  const script = `
    $os = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue
    $cpu = Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue | Select-Object -First 1
    $board = Get-CimInstance Win32_BaseBoard -ErrorAction SilentlyContinue | Select-Object -First 1
    $bios = Get-CimInstance Win32_BIOS -ErrorAction SilentlyContinue | Select-Object -First 1
    $regVramMap = @{}
    Get-ChildItem 'HKLM:\\SYSTEM\\ControlSet001\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}' -ErrorAction SilentlyContinue |
      Where-Object { $_.PSChildName -match '^\\d{4}$' } |
      ForEach-Object {
        $p = Get-ItemProperty -Path $_.PSPath -ErrorAction SilentlyContinue
        if ($p -and $p.DriverDesc) {
          $qw = $p.'HardwareInformation.qwMemorySize'
          if ($null -ne $qw -and [int64]$qw -gt 0) {
            $regVramMap[$p.DriverDesc.Trim()] = [int64]$qw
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
      gpus = $gpus
    } | ConvertTo-Json -Depth 4 -Compress
  `;

  const res = await runPowerShellJson(script, { timeoutMs: 15000 });
  const info = res.ok && res.data ? res.data : {};

  cachedStaticProfile = {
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
    gpus: (Array.isArray(info.gpus) ? info.gpus : info.gpus ? [info.gpus] : []).sort(
      (a, b) => scoreGpuPriority(b) - scoreGpuPriority(a)
    ),
  };

  if (cachedStaticProfile.gpus.length > 0) {
    cachedHeavy.gpu.name = cachedStaticProfile.gpus[0].name;
  }

  return cachedStaticProfile;
}

async function tryNvidiaSmi() {
  const res = await runExe(
    'nvidia-smi',
    ['--query-gpu=name,utilization.gpu,memory.used,memory.total,temperature.gpu', '--format=csv,noheader,nounits'],
    { timeoutMs: 2500 }
  );
  if (!res.ok || !res.stdout.trim()) return null;
  const line = res.stdout.trim().split(/\r?\n/)[0];
  const parts = line.split(',').map((p) => p.trim());
  if (parts.length < 5) return null;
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
    const [nvResult, psResult] = await Promise.all([
      tryNvidiaSmi(),
      runPowerShellJson(
        `
        $procs = @(Get-Process -ErrorAction SilentlyContinue |
          Sort-Object WorkingSet64 -Descending |
          Select-Object -First 14 |
          ForEach-Object {
            $prio = 'Normal'
            try { $prio = $_.PriorityClass.ToString() } catch {}
            [PSCustomObject]@{
              pid = $_.Id
              name = $_.ProcessName
              memoryBytes = [int64]$_.WorkingSet64
              cpuSeconds = if ($null -ne $_.CPU) { [math]::Round($_.CPU, 1) } else { 0 }
              threads = $_.Threads.Count
              priority = $prio
            }
          })

        $disks = @(Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" -ErrorAction SilentlyContinue |
          ForEach-Object {
            [PSCustomObject]@{
              drive = $_.DeviceID
              label = $_.VolumeName
              totalBytes = [int64]$_.Size
              freeBytes = [int64]$_.FreeSpace
            }
          })

        $memPerf = Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory -ErrorAction SilentlyContinue | Select-Object -First 1
        $gpuUtil = $null
        try {
          $samples = (Get-Counter '\\GPU Engine(*engtype_3D)\\Utilization Percentage' -ErrorAction Stop).CounterSamples
          if ($samples) {
            $sum = ($samples | Measure-Object -Property CookedValue -Sum).Sum
            $gpuUtil = [math]::Min(100, [math]::Round($sum, 0))
          }
        } catch {}

        $gpuVramMb = $null
        try {
          $memSamples = (Get-Counter '\\GPU Adapter Memory(*)\\Dedicated Usage' -ErrorAction Stop).CounterSamples
          if ($memSamples) {
            $maxBytes = ($memSamples | Measure-Object -Property CookedValue -Maximum).Maximum
            $gpuVramMb = [math]::Round($maxBytes / 1MB, 0)
          }
        } catch {}

        [PSCustomObject]@{
          processes = $procs
          disks = $disks
          memoryDetail = [PSCustomObject]@{
            cachedBytes = if ($memPerf) { [int64]$memPerf.StandbyCacheNormalPriorityBytes + [int64]$memPerf.StandbyCacheCoreBytes } else { $null }
            committedBytes = if ($memPerf) { [int64]$memPerf.CommittedBytes } else { $null }
            commitLimitBytes = if ($memPerf) { [int64]$memPerf.CommitLimit } else { $null }
          }
          gpuFallback = [PSCustomObject]@{
            utilizationPct = $gpuUtil
            vramUsedMb = $gpuVramMb
          }
        } | ConvertTo-Json -Depth 4 -Compress
        `,
        { timeoutMs: 9000 }
      ),
    ]);

    const profile = cachedStaticProfile;
    const primaryGpu = profile?.gpus?.[0];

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
      cachedHeavy = {
        updatedAt: new Date().toISOString(),
        processes,
        disks: Array.isArray(d.disks) ? d.disks : d.disks ? [d.disks] : [],
        memoryDetail: d.memoryDetail ?? cachedHeavy.memoryDetail,
        gpu: nvResult ?? {
          name: primaryGpu?.name ?? 'Integrated / DirectX GPU',
          utilizationPct: d.gpuFallback?.utilizationPct ?? null,
          vramUsedMb,
          vramTotalMb:
            rawVramTotalMb && (vramUsedMb === null || rawVramTotalMb >= vramUsedMb)
              ? rawVramTotalMb
              : null,
          tempC: null,
          source: d.gpuFallback?.utilizationPct !== null ? 'windows-perf-counter' : 'wmi',
        },
      };
    } else if (nvResult) {
      cachedHeavy.gpu = nvResult;
      cachedHeavy.updatedAt = new Date().toISOString();
    }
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
    return { ok: false, error: 'Refused: cannot terminate protected or RigPulse process.' };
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
