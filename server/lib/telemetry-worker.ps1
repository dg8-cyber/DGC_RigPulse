[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$ProgressPreference = 'SilentlyContinue'

function Collect-Telemetry([bool]$IncludeGpuFallback) {
  $procs = @(Get-Process -ErrorAction SilentlyContinue |
    Sort-Object WorkingSet64 -Descending |
    Select-Object -First 14 |
    ForEach-Object {
      $prio = 'Normal'
      try { $prio = $_.PriorityClass.ToString() } catch {}
      $cpuSec = 0
      try {
        $cpuVal = $_.CPU
        if ($null -ne $cpuVal) { $cpuSec = [math]::Round($cpuVal, 1) }
      } catch {}
      $threadCount = 0
      try { $threadCount = [int]$_.Threads.Count } catch {}
      [PSCustomObject]@{
        pid = $_.Id
        name = $_.ProcessName
        memoryBytes = [int64]$_.WorkingSet64
        cpuSeconds = $cpuSec
        threads = $threadCount
        priority = $prio
      }
    })

  $disks = @(Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" -Property DeviceID,VolumeName,Size,FreeSpace -ErrorAction SilentlyContinue |
    ForEach-Object {
      [PSCustomObject]@{
        drive = $_.DeviceID
        label = $_.VolumeName
        totalBytes = [int64]$_.Size
        freeBytes = [int64]$_.FreeSpace
      }
    })

  $memPerf = Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory -Property StandbyCacheNormalPriorityBytes,StandbyCacheCoreBytes,CommittedBytes,CommitLimit -ErrorAction SilentlyContinue | Select-Object -First 1

  $gpuUtil = $null
  $gpuVramMb = $null
  if ($IncludeGpuFallback) {
    try {
      $engSamples = @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -Filter "Name LIKE '%engtype_3D%'" -Property UtilizationPercentage -ErrorAction Stop)
      if ($engSamples.Count -gt 0) {
        $sum = ($engSamples | Measure-Object -Property UtilizationPercentage -Sum).Sum
        $gpuUtil = [math]::Min(100, [math]::Round([double]$sum, 0))
      }
    } catch {}

    try {
      $memSamples = @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory -Property DedicatedUsage -ErrorAction Stop)
      if ($memSamples.Count -gt 0) {
        $maxBytes = ($memSamples | Measure-Object -Property DedicatedUsage -Maximum).Maximum
        $gpuVramMb = [math]::Round([double]$maxBytes / 1MB, 0)
      }
    } catch {}
  }

  return [PSCustomObject]@{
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
  }
}

while ($null -ne ($cmd = [Console]::In.ReadLine())) {
  $trimmed = $cmd.Trim()
  if ($trimmed -eq 'EXIT') {
    break
  }
  if ($trimmed -eq 'SAMPLE_FULL' -or $trimmed -eq 'SAMPLE_NO_GPU') {
    try {
      $payload = Collect-Telemetry ($trimmed -eq 'SAMPLE_FULL')
      $json = $payload | ConvertTo-Json -Depth 4 -Compress
      [Console]::Out.WriteLine("@@RIGPULSE_JSON@@$json")
      [Console]::Out.Flush()
    } catch {
      $errObj = [PSCustomObject]@{ error = $_.Exception.Message } | ConvertTo-Json -Compress
      [Console]::Out.WriteLine("@@RIGPULSE_ERR@@$errObj")
      [Console]::Out.Flush()
    }
  }
}
