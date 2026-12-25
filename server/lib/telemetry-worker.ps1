[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$ProgressPreference = 'SilentlyContinue'
$script:Paths = @{}      # Which file a running program comes from
$script:Files = @{}      # The title of a program file
$script:OwnWindows = @{} # Whether a running browser is the window of RigPulse
$script:PrevGpuEngines = @{}
$script:LastGpuUtil = $null
$script:CimSession = $null
$BROWSERS = 'chrome', 'msedge', 'brave'

function Get-WorkerCimSession {
  if ($null -eq $script:CimSession) {
    try {
      $script:CimSession = New-CimSession -ErrorAction Stop
    } catch {
      $script:CimSession = $null
    }
  }
  return $script:CimSession
}

function Invoke-WorkerCim([string]$ClassName, [string[]]$Property = $null, [string]$Filter = $null, [bool]$StopOnError = $false) {
  $params = @{ ClassName = $ClassName; ErrorAction = $(if ($StopOnError) { 'Stop' } else { 'SilentlyContinue' }) }
  if ($Property) { $params['Property'] = $Property }
  if ($Filter) { $params['Filter'] = $Filter }
  $session = Get-WorkerCimSession
  if ($session) {
    $params['CimSession'] = $session
    try {
      return Get-CimInstance @params
    } catch {
      try { Remove-CimSession -CimSession $script:CimSession -ErrorAction SilentlyContinue } catch {}
      $script:CimSession = $null
      $params.Remove('CimSession')
      if ($StopOnError) { return Get-CimInstance @params }
      try { return Get-CimInstance @params } catch { return $null }
    }
  }
  return Get-CimInstance @params
}

function ConvertTo-SafeInt64($Value, [bool]$Nullable = $false) {
  $fallback = if ($Nullable) { $null } else { [int64]0 }
  if ($null -eq $Value -or $Value -is [DBNull] -or $Value -is [bool]) {
    return $fallback
  }
  if ($Value -is [int64] -or $Value -is [int32] -or $Value -is [int16] -or $Value -is [sbyte]) {
    $v = [int64]$Value
    if ($v -lt 0) { return $fallback }
    return $v
  }
  if ($Value -is [uint64] -or $Value -is [uint32] -or $Value -is [uint16] -or $Value -is [byte]) {
    $u = [uint64]$Value
    if ($u -gt [uint64][int64]::MaxValue) { return $fallback }
    return [int64]$u
  }
  if ($Value -is [decimal]) {
    if ($Value -lt 0 -or $Value -gt [decimal][int64]::MaxValue) { return $fallback }
    return [int64][math]::Truncate($Value)
  }
  if ($Value -is [string]) {
    $trimmed = $Value.Trim()
    if ([string]::IsNullOrEmpty($trimmed)) { return $fallback }
    [int64]$parsed64 = 0
    if ([int64]::TryParse($trimmed, [Globalization.NumberStyles]::Integer, [Globalization.CultureInfo]::InvariantCulture, [ref]$parsed64)) {
      if ($parsed64 -lt 0) { return $fallback }
      return $parsed64
    }
    $Value = $trimmed
  }
  try {
    $dbl = [double]$Value
    if ([double]::IsNaN($dbl) -or [double]::IsInfinity($dbl) -or $dbl -lt 0 -or $dbl -ge 9223372036854774784) {
      return $fallback
    }
    return [int64]$dbl
  } catch {
    return $fallback
  }
}

# Everything that runs. This happens every few seconds, so it only reads what Windows has at hand.
function Get-Programs($Processes) {
  $counters = @{}
  foreach ($row in Invoke-WorkerCim 'Win32_PerfRawData_PerfProc_Process' @('IDProcess','CreatingProcessID','ElapsedTime','WorkingSetPrivate')) {
    $counters["$($row.IDProcess)"] = $row
  }
  # These counters are broken on some PCs. Then it takes a slower way to see which program started which.
  $parents = @{}
  if ($counters.Count -eq 0) {
    foreach ($row in Invoke-WorkerCim 'Win32_Process' @('ProcessId','ParentProcessId')) {
      $parents["$($row.ProcessId)"] = $row.ParentProcessId
    }
  }
  foreach ($process in $Processes) {
    $row = $counters["$($process.Id)"]
    $started = $null
    try {
      # This counter holds the moment at which the program was started
      $started = if ($row) { [DateTime]::FromFileTimeUtc([int64]$row.ElapsedTime) } else { $process.StartTime.ToUniversalTime() }
    } catch {}
    [PSCustomObject]@{
      pid = $process.Id
      parentPid = if ($row) { $row.CreatingProcessID } else { $parents["$($process.Id)"] }
      name = $process.ProcessName
      # Without the memory it shares with other programs, like Task Manager
      memoryBytes = ConvertTo-SafeInt64 $(if ($row) { $row.WorkingSetPrivate } else { $process.WorkingSet64 })
      startTime = if ($started) { $started.ToString('o', [Globalization.CultureInfo]::InvariantCulture) } else { $null }
    }
  }
}

# RigPulse's own window is a browser too. Only the command that opened it tells them apart.
function Find-OwnWindows($Programs, $ById) {
  foreach ($p in $Programs) {
    if ($BROWSERS -notcontains $p.name -or $ById["$($p.parentPid)"].name -eq $p.name) { continue }
    $key = "$($p.pid) $($p.startTime)"
    if (-not $script:OwnWindows.ContainsKey($key)) {
      if ($script:OwnWindows.Count -ge 500) { $script:OwnWindows.Clear() }
      $command = (Invoke-WorkerCim 'Win32_Process' @('CommandLine') "ProcessId=$($p.pid)").CommandLine
      $script:OwnWindows[$key] = $command -like '*--app=*//127.0.0.1:*' -and $command -like '*\app-profile*'
    }
    if ($script:OwnWindows[$key]) { $p.pid }
  }
}

# More about the programs of the biggest apps. This opens each of them, so the rest is left out.
function Get-ProgramDetails($Programs, $ById, $Processes) {
  $sizes = @{}
  foreach ($p in $Programs) { $sizes[$p.name] += $p.memoryBytes }
  $names = @($sizes.Keys | Sort-Object { $sizes[$_] } -Descending | Select-Object -First 24)
  # The program that started them may belong to the same app, so it has to be known as well
  $names += foreach ($p in $Programs) {
    if ($names -contains $p.name) { $ById["$($p.parentPid)"].name }
  }
  $processById = @{}
  foreach ($process in $Processes) { $processById["$($process.Id)"] = $process }

  $selected = @()
  $count = @{}
  foreach ($p in $Programs | Sort-Object memoryBytes -Descending) {
    if ($p.name -eq 'svchost' -or $names -notcontains $p.name) { continue }
    # An app can only be closed when all programs that started its others are known
    $isMain = $ById["$($p.parentPid)"].name -ne $p.name
    $count[$p.name] += 1
    if (-not $isMain -and $count[$p.name] -gt 12) { continue }
    $selected += $p
  }

  if ($script:Paths.Count -ge 500) { $script:Paths.Clear() }
  $needsPathLookup = $false
  foreach ($p in $selected) {
    $key = "$($p.pid) $($p.startTime)"
    if (-not $script:Paths.ContainsKey($key)) {
      $needsPathLookup = $true
      break
    }
  }
  $cimPaths = @{}
  if ($needsPathLookup) {
    foreach ($row in Invoke-WorkerCim 'Win32_Process' @('ProcessId','ExecutablePath')) {
      if ($null -ne $row.ProcessId -and -not [string]::IsNullOrWhiteSpace([string]$row.ExecutablePath)) {
        $cimPaths["$($row.ProcessId)"] = [string]$row.ExecutablePath
      }
    }
  }

  foreach ($p in $selected) {
    $process = $processById["$($p.pid)"]
    $key = "$($p.pid) $($p.startTime)"
    if (-not $script:Paths.ContainsKey($key)) {
      if ($script:Paths.Count -ge 500) { $script:Paths.Clear() }
      $resolvedPath = $cimPaths["$($p.pid)"]
      if ([string]::IsNullOrWhiteSpace([string]$resolvedPath)) {
        $resolvedPath = $null
        try {
          if ($process -and -not [string]::IsNullOrWhiteSpace([string]$process.Path)) {
            $resolvedPath = [string]$process.Path
          }
        } catch {}
      }
      $script:Paths[$key] = $resolvedPath
    }
    $path = $script:Paths[$key]
    $fromWindows = if ($path) { $path -like "$env:SystemRoot\*" } else { $null }

    $title = $null
    if ($path) {
      if (-not $script:Files.ContainsKey($path)) {
        if ($script:Files.Count -ge 500) { $script:Files.Clear() }
        $script:Files[$path] = $null
        try {
          $fvi = [Diagnostics.FileVersionInfo]::GetVersionInfo($path)
          $t = if (-not [string]::IsNullOrWhiteSpace($fvi.FileDescription)) { $fvi.FileDescription } else { $fvi.ProductName }
          if (-not [string]::IsNullOrWhiteSpace($t)) { $script:Files[$path] = $t }
        } catch {}
      }
      $title = $script:Files[$path]
    }
    $priority = $null
    try {
      $pc = $process.PriorityClass
      if ($null -ne $pc) { $priority = [string]$pc }
    } catch {}
    [PSCustomObject]@{
      pid = $p.pid
      path = $path
      title = $title
      fromWindows = $fromWindows
      priority = $priority
      signatureStatus = $null
      signerName = $null
    }
  }
}

# What the list of apps on the Overview is made of
function Get-RunningPrograms {
  $processes = @(Get-Process -ErrorAction SilentlyContinue | Where-Object { $_.Id -ne 0 })
  $programs = @(Get-Programs $processes)
  $programById = @{}
  foreach ($p in $programs) { $programById["$($p.pid)"] = $p }
  $programDetails = @(Get-ProgramDetails $programs $programById $processes)
  foreach ($process in $processes) { $process.Dispose() }
  [PSCustomObject]@{
    programs = $programs
    programDetails = $programDetails
    ownWindows = @(Find-OwnWindows $programs $programById)
    hasUncheckedFiles = $false
  }
}

function Collect-Telemetry([bool]$IncludeGpuFallback, [bool]$IncludePrograms) {
  $disks = @()
  try {
    foreach ($d in [System.IO.DriveInfo]::GetDrives()) {
      if ($d.DriveType -ne [System.IO.DriveType]::Fixed -or -not $d.IsReady) { continue }
      $driveId = $d.Name.TrimEnd('\')
      $volLabel = ''
      try { $volLabel = [string]$d.VolumeLabel } catch {}
      $disks += [PSCustomObject]@{
        drive = $driveId
        label = $volLabel
        totalBytes = (ConvertTo-SafeInt64 $d.TotalSize)
        freeBytes = (ConvertTo-SafeInt64 $d.AvailableFreeSpace)
      }
    }
  } catch {
    $disks = @(Invoke-WorkerCim 'Win32_LogicalDisk' @('DeviceID','VolumeName','Size','FreeSpace') 'DriveType=3' |
      ForEach-Object {
        [PSCustomObject]@{
          drive = $_.DeviceID
          label = $_.VolumeName
          totalBytes = (ConvertTo-SafeInt64 $_.Size)
          freeBytes = (ConvertTo-SafeInt64 $_.FreeSpace)
        }
      })
  }

  # PerfRaw exposes the exact same instantaneous byte gauges without PerfFormatted's ~250ms cooking stall.
  $memPerf = Invoke-WorkerCim 'Win32_PerfRawData_PerfOS_Memory' @('StandbyCacheNormalPriorityBytes','StandbyCacheCoreBytes','CommittedBytes','CommitLimit') | Select-Object -First 1

  # Idle time shows how busy a drive is. PercentDiskTime counts waiting requests instead, so it can pass 100 on a healthy drive.
  $diskRows = @(Invoke-WorkerCim 'Win32_PerfRawData_PerfDisk_PhysicalDisk' @('Name','DiskReadBytesPersec','DiskWriteBytesPersec','PercentIdleTime','PercentIdleTime_Base','Timestamp_Sys100NS'))
  $diskRaw = $diskRows | Where-Object { $_.Name -eq '_Total' } | Select-Object -First 1
  $diskIdle = @($diskRows | Where-Object { $_.Name -ne '_Total' } | ForEach-Object {
      [PSCustomObject]@{
        name = [string]$_.Name
        idle100ns = (ConvertTo-SafeInt64 $_.PercentIdleTime $true)
        clock100ns = (ConvertTo-SafeInt64 $_.PercentIdleTime_Base $true)
      }
    })
  $netRaw = @(Invoke-WorkerCim 'Win32_PerfRawData_Tcpip_NetworkInterface' @('Name','BytesReceivedPersec','BytesSentPersec','CurrentBandwidth','Timestamp_Sys100NS') |
    ForEach-Object {
      [PSCustomObject]@{
        name = if ($null -ne $_.Name) { ([string]$_.Name).Trim() } else { '' }
        rxBytes = (ConvertTo-SafeInt64 $_.BytesReceivedPersec)
        txBytes = (ConvertTo-SafeInt64 $_.BytesSentPersec)
        linkSpeedBps = (ConvertTo-SafeInt64 $_.CurrentBandwidth)
        timestamp100ns = (ConvertTo-SafeInt64 $_.Timestamp_Sys100NS)
      }
    })

  $gpuUtil = $null
  $gpuVramMb = $null
  if ($IncludeGpuFallback) {
    $primaryLuid = $null
    try {
      $memSamples = @(Invoke-WorkerCim 'Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory' @('Name','DedicatedUsage') $null $true)
      if ($memSamples.Count -gt 0) {
        $bestMem = $memSamples | Sort-Object -Property DedicatedUsage -Descending | Select-Object -First 1
        if ($null -ne $bestMem) {
          if ($null -ne $bestMem.DedicatedUsage) {
            $maxBytes = [double]$bestMem.DedicatedUsage
            if (-not [double]::IsNaN($maxBytes) -and -not [double]::IsInfinity($maxBytes) -and $maxBytes -ge 0) {
              $gpuVramMb = [math]::Round($maxBytes / 1MB, 0)
            }
          }
          if (($bestMem.Name -as [string]) -match '(luid_0x[0-9a-f]+_0x[0-9a-f]+)') {
            $primaryLuid = $Matches[1].ToLowerInvariant()
          }
        }
      }
    } catch {}

    # PerfRaw avoids PerfFormatted's ~250ms per-tick cooking delay; compute delta % across consecutive ticks.
    try {
      $engSamples = @(Invoke-WorkerCim 'Win32_PerfRawData_GPUPerformanceCounters_GPUEngine' @('Name','UtilizationPercentage','Timestamp_Sys100NS') "Name LIKE '%engtype_3D%'" $true)
      $nextEngines = @{}
      $byLuid = @{}
      $hasDelta = $false
      $hadTooShort = $false
      foreach ($s in $engSamples) {
        $engName = $s.Name -as [string]
        if ([string]::IsNullOrEmpty($engName)) { continue }
        $currUtil = ConvertTo-SafeInt64 $s.UtilizationPercentage $true
        $currTs = ConvertTo-SafeInt64 $s.Timestamp_Sys100NS $true
        if ($null -eq $currUtil -or $null -eq $currTs) { continue }
        $nextEngines[$engName] = @{ util = $currUtil; ts = $currTs }
        $prev = $script:PrevGpuEngines[$engName]
        if ($null -ne $prev) {
          $dt = $currTs - $prev.ts
          $du = $currUtil - $prev.util
          if ($dt -ge 500000 -and $du -ge 0) {
            $hasDelta = $true
            $pct = [math]::Min(100.0, ($du / [double]$dt) * 100.0)
            $luidKey = '__default__'
            if ($engName -match '(luid_0x[0-9a-f]+_0x[0-9a-f]+)') {
              $luidKey = $Matches[1].ToLowerInvariant()
            }
            if (-not $byLuid.ContainsKey($luidKey)) { $byLuid[$luidKey] = 0.0 }
            $byLuid[$luidKey] += $pct
          } elseif ($dt -ge 0 -and $dt -lt 500000) {
            $hadTooShort = $true
          }
        }
      }
      if ($hasDelta -or -not $hadTooShort -or $script:PrevGpuEngines.Count -eq 0) {
        $script:PrevGpuEngines = $nextEngines
      }
      if ($hasDelta) {
        $chosenSum = $null
        if ($primaryLuid) {
          if ($byLuid.ContainsKey($primaryLuid)) {
            $chosenSum = $byLuid[$primaryLuid]
          } else {
            $chosenSum = 0.0
          }
        } elseif ($byLuid.Count -gt 0) {
          $chosenSum = ($byLuid.Values | Measure-Object -Maximum).Maximum
        }
        if ($null -ne $chosenSum) {
          $sumDbl = [double]$chosenSum
          if (-not [double]::IsNaN($sumDbl) -and -not [double]::IsInfinity($sumDbl) -and $sumDbl -ge 0) {
            $gpuUtil = [math]::Min(100, [math]::Round($sumDbl, 0))
            $script:LastGpuUtil = $gpuUtil
          }
        }
      } elseif ($hadTooShort -and $null -ne $script:LastGpuUtil) {
        $gpuUtil = $script:LastGpuUtil
      }
    } catch {}
  }

  $cachedMemBytes = $null
  if ($memPerf) {
    $standbyNorm = ConvertTo-SafeInt64 $memPerf.StandbyCacheNormalPriorityBytes $true
    $standbyCore = ConvertTo-SafeInt64 $memPerf.StandbyCacheCoreBytes $true
    if ($null -ne $standbyNorm -or $null -ne $standbyCore) {
      $normDec = if ($null -ne $standbyNorm) { [decimal]$standbyNorm } else { [decimal]0 }
      $coreDec = if ($null -ne $standbyCore) { [decimal]$standbyCore } else { [decimal]0 }
      $cachedMemBytes = ConvertTo-SafeInt64 ($normDec + $coreDec) $true
    }
  }

  return [PSCustomObject]@{
    running = if ($IncludePrograms) { Get-RunningPrograms } else { $null }
    disks = $disks
    memoryDetail = [PSCustomObject]@{
      cachedBytes = $cachedMemBytes
      committedBytes = if ($memPerf) { ConvertTo-SafeInt64 $memPerf.CommittedBytes $true } else { $null }
      commitLimitBytes = if ($memPerf) { ConvertTo-SafeInt64 $memPerf.CommitLimit $true } else { $null }
    }
    gpuFallback = [PSCustomObject]@{
      utilizationPct = $gpuUtil
      vramUsedMb = $gpuVramMb
    }
    diskIoRaw = if ($diskRaw) {
      [PSCustomObject]@{
        readBytes = (ConvertTo-SafeInt64 $diskRaw.DiskReadBytesPersec)
        writeBytes = (ConvertTo-SafeInt64 $diskRaw.DiskWriteBytesPersec)
        timestamp100ns = (ConvertTo-SafeInt64 $diskRaw.Timestamp_Sys100NS)
        drives = $diskIdle
      }
    } else { $null }
    networkIoRaw = $netRaw
  }
}

while ($null -ne ($cmd = [Console]::In.ReadLine())) {
  # Such as "SAMPLE" or "SAMPLE GPU APPS"
  $words = $cmd.Trim() -split ' '
  if ($words[0] -eq 'EXIT') {
    break
  }
  if ($words[0] -eq 'SAMPLE') {
    try {
      $payload = Collect-Telemetry ($words -contains 'GPU') ($words -contains 'APPS')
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
