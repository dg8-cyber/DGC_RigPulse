[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$OutputEncoding = [System.Text.UTF8Encoding]::new($false)
$ProgressPreference = 'SilentlyContinue'
$script:SigCache = @{}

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

function Collect-Telemetry([bool]$IncludeGpuFallback) {
  $uncachedSigChecks = 0
  $procs = @(Get-Process -ErrorAction SilentlyContinue |
    Sort-Object WorkingSet64 -Descending |
    Select-Object -First 14 |
    ForEach-Object {
      $prio = 'Normal'
      try {
        if ($null -ne $_.PriorityClass) { $prio = $_.PriorityClass.ToString() }
      } catch {}
      $cpuSec = 0
      try {
        $cpuVal = $_.CPU
        if ($null -ne $cpuVal) {
          $cpuDbl = [double]$cpuVal
          if (-not [double]::IsNaN($cpuDbl) -and -not [double]::IsInfinity($cpuDbl) -and $cpuDbl -ge 0) {
            $cpuSec = [math]::Round($cpuDbl, 1)
          }
        }
      } catch {}
      $threadCount = 0
      try { $threadCount = [int]$_.Threads.Count } catch {}
      $startTimeIso = $null
      try {
        $stVal = $_.StartTime
        if ($null -ne $stVal) {
          $startTimeIso = $stVal.ToUniversalTime().ToString('o', [Globalization.CultureInfo]::InvariantCulture)
        }
      } catch {}
      $sigStatus = $null
      $sigSubject = $null
      try {
        $procPath = $null
        try { $procPath = $_.Path } catch {}
        if ($procPath -and [string]::IsNullOrWhiteSpace($procPath) -eq $false) {
          $sigKey = $procPath.ToLowerInvariant()
          if ($script:SigCache.ContainsKey($sigKey)) {
            $c = $script:SigCache[$sigKey]
            $sigStatus = $c.status
            $sigSubject = $c.subject
          } elseif ($uncachedSigChecks -lt 3) {
            $uncachedSigChecks += 1
            $sig = Get-AuthenticodeSignature -LiteralPath $procPath -ErrorAction SilentlyContinue
            if ($sig) {
              $sigStatus = [string]$sig.Status
              if ($sig.SignerCertificate -and $sig.SignerCertificate.Subject) {
                $sigSubject = [string]$sig.SignerCertificate.Subject
              }
            }
            if ($script:SigCache.Count -ge 200) {
              $script:SigCache.Clear()
            }
            $script:SigCache[$sigKey] = @{ status = $sigStatus; subject = $sigSubject }
          }
        }
      } catch {}
      [PSCustomObject]@{
        pid = $_.Id
        name = $_.ProcessName
        memoryBytes = (ConvertTo-SafeInt64 $_.WorkingSet64)
        cpuSeconds = $cpuSec
        threads = $threadCount
        priority = $prio
        startTime = $startTimeIso
        signatureStatus = $sigStatus
        signerSubject = $sigSubject
      }
    })

  $disks = @(Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" -Property DeviceID,VolumeName,Size,FreeSpace -ErrorAction SilentlyContinue |
    ForEach-Object {
      [PSCustomObject]@{
        drive = $_.DeviceID
        label = $_.VolumeName
        totalBytes = (ConvertTo-SafeInt64 $_.Size)
        freeBytes = (ConvertTo-SafeInt64 $_.FreeSpace)
      }
    })

  $memPerf = Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory -Property StandbyCacheNormalPriorityBytes,StandbyCacheCoreBytes,CommittedBytes,CommitLimit -ErrorAction SilentlyContinue | Select-Object -First 1

  # Idle time shows how busy a drive is. PercentDiskTime counts waiting requests instead, so it can pass 100 on a healthy drive.
  $diskRows = @(Get-CimInstance Win32_PerfRawData_PerfDisk_PhysicalDisk -Property Name,DiskReadBytesPersec,DiskWriteBytesPersec,PercentIdleTime,PercentIdleTime_Base,Timestamp_Sys100NS -ErrorAction SilentlyContinue)
  $diskRaw = $diskRows | Where-Object { $_.Name -eq '_Total' } | Select-Object -First 1
  $diskIdle = @($diskRows | Where-Object { $_.Name -ne '_Total' } | ForEach-Object {
      [PSCustomObject]@{
        name = [string]$_.Name
        idle100ns = (ConvertTo-SafeInt64 $_.PercentIdleTime $true)
        clock100ns = (ConvertTo-SafeInt64 $_.PercentIdleTime_Base $true)
      }
    })
  $netRaw = @(Get-CimInstance Win32_PerfRawData_Tcpip_NetworkInterface -Property Name,BytesReceivedPersec,BytesSentPersec,CurrentBandwidth,Timestamp_Sys100NS -ErrorAction SilentlyContinue |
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
      $memSamples = @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUAdapterMemory -Property Name,DedicatedUsage -ErrorAction Stop)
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

    try {
      $engSamples = @(Get-CimInstance Win32_PerfFormattedData_GPUPerformanceCounters_GPUEngine -Filter "Name LIKE '%engtype_3D%'" -Property Name,UtilizationPercentage -ErrorAction Stop)
      if ($engSamples.Count -gt 0) {
        $byLuid = @{}
        foreach ($s in $engSamples) {
          if ($null -eq $s.UtilizationPercentage) { continue }
          $utilDbl = 0.0
          try {
            $utilDbl = [double]$s.UtilizationPercentage
          } catch {
            continue
          }
          if ([double]::IsNaN($utilDbl) -or [double]::IsInfinity($utilDbl) -or $utilDbl -lt 0) { continue }
          $luidKey = '__default__'
          if (($s.Name -as [string]) -match '(luid_0x[0-9a-f]+_0x[0-9a-f]+)') {
            $luidKey = $Matches[1].ToLowerInvariant()
          }
          if (-not $byLuid.ContainsKey($luidKey)) { $byLuid[$luidKey] = 0.0 }
          $byLuid[$luidKey] += $utilDbl
        }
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
          }
        }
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
    processes = $procs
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
