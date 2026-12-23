import os from 'node:os';
import { PENDING_REBOOT_SCRIPT } from './diagnostics.mjs';
import { runPowerShellJson } from './ps.mjs';
import { judgePc } from './slow-check-verdict.mjs';

/** How long RigPulse watches the PC before it says what holds it back. */
export const SLOW_CHECK_SECONDS = 30;
const SAMPLE_EVERY_SECONDS = 5;
// A PC that is out of memory or busy with its drive can take very long to answer
const EXTRA_TIME_MS = 90_000;

/**
 * Watches the PC from Windows' own counters and lists what every program used in that time. It only
 * reads. The counters are running totals, so it is enough to read them at the start and at the end.
 * Only the programs are read in between as well, because some of them end early.
 */
function buildWatchScript({ seconds, port }) {
  return `
    $ErrorActionPreference = 'SilentlyContinue'
    $clock = [Diagnostics.Stopwatch]::StartNew()
    $session = [Diagnostics.Process]::GetCurrentProcess().SessionId
    $base = @{}; $last = @{}; $open = @{}

    function Read-Programs([bool]$atStart) {
      $before = $clock.Elapsed.TotalMilliseconds
      $rows = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CreationDate,KernelModeTime,UserModeTime,ReadTransferCount,WriteTransferCount,WorkingSetSize,ExecutablePath)
      $after = $clock.Elapsed.TotalMilliseconds
      $open.Clear()
      foreach ($p in $rows) {
        $id = "$($p.ProcessId) $($p.CreationDate.Ticks)"
        if ($atStart) { $base[$id] = $p }
        $last[$id] = $p
        $open[$id] = $true
      }
      ($before + $after) / 2
    }

    function Read-Counters {
      $memory = Get-CimInstance Win32_PerfRawData_PerfOS_Memory -Property PagesInputPersec | Select-Object -First 1
      $cpu = Get-CimInstance Win32_PerfRawData_Counters_ProcessorInformation -Filter "Name='_Total'" -Property PercentProcessorPerformance,PercentProcessorPerformance_Base,PercentDPCTime,PercentInterruptTime | Select-Object -First 1
      [PSCustomObject]@{
        atMs = $clock.Elapsed.TotalMilliseconds
        pagesRead = $memory.PagesInputPersec
        speed = $cpu.PercentProcessorPerformance
        speedBase = $cpu.PercentProcessorPerformance_Base
        deviceTime = if ($cpu) { $cpu.PercentDPCTime + $cpu.PercentInterruptTime } else { $null }
        drives = @(Get-CimInstance Win32_PerfRawData_PerfDisk_PhysicalDisk -Filter "Name<>'_Total'" -Property Name,PercentIdleTime,PercentIdleTime_Base,AvgDiskQueueLength,DiskTransfersPersec,DiskBytesPersec | ForEach-Object {
          [PSCustomObject]@{
            name = $_.Name
            idle = $_.PercentIdleTime
            clock = $_.PercentIdleTime_Base
            waited100ns = $_.AvgDiskQueueLength
            requests = $_.DiskTransfersPersec
            bytes = $_.DiskBytesPersec
          }
        })
      }
    }

    function Read-Graphics {
      $engines = @{}
      foreach ($e in Get-CimInstance Win32_PerfRawData_GPUPerformanceCounters_GPUEngine -Filter "Name LIKE '%engtype_3D%' OR Name LIKE '%engtype_C%'" -Property Name,UtilizationPercentage) {
        $engines[$e.Name] = $e.UtilizationPercentage
      }
      $engines
    }

    # Windows also calls a Store app that is asleep "not responding", so those don't count
    function Find-Frozen {
      Get-Process | Where-Object {
        $_.SessionId -eq $session -and $_.MainWindowHandle -ne 0 -and -not $_.Responding -and
        @($_.Threads | Where-Object { "$($_.WaitReason)" -ne 'Suspended' }).Count -gt 0
      } | ForEach-Object { $_.Id }
    }

    $graphicsBefore = Read-Graphics
    $graphicsFrom = $clock.Elapsed.TotalMilliseconds
    $from = Read-Programs $true
    $before = Read-Counters
    $frozenBefore = @(Find-Frozen)
    for ($next = ${SAMPLE_EVERY_SECONDS}; $next -le ${seconds}; $next += ${SAMPLE_EVERY_SECONDS}) {
      $wait = $next * 1000 - $clock.ElapsedMilliseconds
      if ($wait -gt 0) { Start-Sleep -Milliseconds $wait }
      $to = Read-Programs $false
      if ($clock.Elapsed.TotalSeconds -ge ${seconds}) { break }
    }
    $after = Read-Counters
    $graphicsAfter = Read-Graphics
    $graphicsTo = $clock.Elapsed.TotalMilliseconds
    $frozen = @(Find-Frozen | Where-Object { $frozenBefore -contains $_ })

    $private = @{}
    foreach ($p in Get-CimInstance Win32_PerfRawData_PerfProc_Process -Property IDProcess,WorkingSetPrivate) {
      $private["$($p.IDProcess)"] = $p.WorkingSetPrivate
    }
    $services = @{}
    foreach ($s in Get-CimInstance Win32_Service -Filter 'ProcessId > 0' -Property ProcessId,Name,DisplayName) {
      $services["$($s.ProcessId)"] += @([PSCustomObject]@{ id = $s.Name; title = $s.DisplayName })
    }
    $ownWindow = @(Get-CimInstance Win32_Process -Filter "Name='chrome.exe' OR Name='msedge.exe' OR Name='brave.exe'" -Property ProcessId,CommandLine |
      Where-Object { $_.CommandLine -like '*--app=*//127.0.0.1:${port}*' } | ForEach-Object { $_.ProcessId })

    $programs = @(foreach ($id in $last.Keys) {
      $p = $last[$id]
      $b = $base[$id]
      $memory = 0
      if ($open.ContainsKey($id)) {
        $memory = $private["$($p.ProcessId)"]
        if ($null -eq $memory) { $memory = $p.WorkingSetSize }
      }
      [PSCustomObject]@{
        pid = $p.ProcessId
        parentPid = $p.ParentProcessId
        name = $p.Name
        path = $p.ExecutablePath
        fromWindows = if ($p.ExecutablePath) { $p.ExecutablePath -like "$env:SystemRoot\\*" } else { $null }
        title = $null
        services = @($services["$($p.ProcessId)"] | Where-Object { $_ })
        startTime = if ($p.CreationDate) { $p.CreationDate.ToUniversalTime().ToString('o', [Globalization.CultureInfo]::InvariantCulture) } else { $null }
        open = $open.ContainsKey($id)
        ownWindow = $ownWindow -contains $p.ProcessId
        frozen = $frozen -contains $p.ProcessId
        cpu100ns = $p.KernelModeTime + $p.UserModeTime - $b.KernelModeTime - $b.UserModeTime
        ioBytes = $p.ReadTransferCount + $p.WriteTransferCount - $b.ReadTransferCount - $b.WriteTransferCount
        memoryBytes = $memory
      }
    })

    # The name that an app gives itself, but only for those that matter: each one is a file to open
    $titles = @{}
    foreach ($sorting in 'cpu100ns', 'ioBytes', 'memoryBytes', 'frozen') {
      foreach ($p in $programs | Where-Object { $_.path } | Sort-Object $sorting -Descending | Select-Object -First 12) {
        if (-not $titles.ContainsKey($p.path)) {
          $titles[$p.path] = [Diagnostics.FileVersionInfo]::GetVersionInfo($p.path).FileDescription
        }
      }
    }
    foreach ($p in $programs) {
      if ($p.path) { $p.title = $titles[$p.path] }
    }

    $windowsDrive = [IO.DriveInfo]::new($env:SystemDrive)
    [PSCustomObject]@{
      elapsedMs = $to - $from
      programs = @($programs | Select-Object * -ExcludeProperty path)
      before = $before
      after = $after
      graphics = if ($graphicsAfter.Count) {
        [PSCustomObject]@{
          elapsedMs = $graphicsTo - $graphicsFrom
          engines = @(foreach ($name in $graphicsAfter.Keys) {
            $used = $graphicsAfter[$name] - $graphicsBefore[$name]
            if ($used -gt 0) { [PSCustomObject]@{ name = $name; used100ns = $used } }
          })
        }
      } else { $null }
      windowsDrive = [PSCustomObject]@{
        letter = $env:SystemDrive
        totalBytes = $windowsDrive.TotalSize
        freeBytes = $windowsDrive.TotalFreeSpace
      }
      drives = @(Get-CimInstance MSFT_PhysicalDisk -Namespace root/Microsoft/Windows/Storage -Property DeviceId,FriendlyName,MediaType,HealthStatus | ForEach-Object {
        [PSCustomObject]@{ number = $_.DeviceId; name = $_.FriendlyName; mediaType = $_.MediaType; healthStatus = $_.HealthStatus }
      })
      powerPlan = (Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Power\\User\\PowerSchemes').ActivePowerScheme
      restart = & { ${PENDING_REBOOT_SCRIPT} }
    } | ConvertTo-Json -Depth 5 -Compress
  `;
}

/** The processor load of every second and the memory that is left, straight from Node.js. */
function watchLoad() {
  const read = () => {
    let idle = 0;
    let total = 0;
    for (const { times } of os.cpus()) {
      idle += times.idle;
      total += times.user + times.nice + times.sys + times.idle + times.irq;
    }
    return { idle, total };
  };
  const first = read();
  let previous = first;
  const busyPctPerSecond = [];
  const freeBytes = [os.freemem()];

  const timer = setInterval(() => {
    const now = read();
    const total = now.total - previous.total;
    if (total <= 0) return;
    busyPctPerSecond.push(100 * (1 - (now.idle - previous.idle) / total));
    freeBytes.push(os.freemem());
    previous = now;
  }, 1000);

  return function stop() {
    clearInterval(timer);
    const now = read();
    return {
      // Less than a second says nothing about a PC. It ends that early when Windows refuses at once.
      busyPct:
        busyPctPerSecond.length > 0 ? 100 * (1 - (now.idle - first.idle) / (now.total - first.total)) : null,
      busyPctPerSecond,
      freeBytes: freeBytes.reduce((sum, value) => sum + value, 0) / freeBytes.length,
      totalBytes: os.totalmem(),
      threads: os.cpus().length,
      uptimeSeconds: os.uptime(),
    };
  };
}

/** Collects what judgePc needs. `windows` is null when Windows did not answer, and `error` says why. */
export async function watchPc({ seconds = SLOW_CHECK_SECONDS, port = 0, signal } = {}) {
  const stop = watchLoad();
  try {
    const res = await runPowerShellJson(buildWatchScript({ seconds, port }), {
      timeoutMs: seconds * 1000 + EXTRA_TIME_MS,
      signal,
    });
    return { seconds, load: stop(), windows: res.ok ? res.data : null, error: res.error };
  } finally {
    stop();
  }
}

/** Answers "Why is my PC slow?". RigPulse's own window is found by the port it uses. */
export async function runSlowCheck({ port, signal }) {
  const readings = await watchPc({ port, signal });
  return { ok: true, checkedAt: new Date().toISOString(), ...judgePc(readings) };
}
