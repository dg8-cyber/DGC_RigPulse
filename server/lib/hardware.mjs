import os from 'node:os';
import { runPowerShellJson } from './ps.mjs';
import { cleanSmbiosValue } from './smbios.mjs';
import { scoreGpuPriority } from './telemetry.mjs';

let cachedHardware = null;
let cachedHardwareAt = 0;
let cachedHardwareGen = 0;
let hardwareGen = 0;
let hardwareInFlight = null;
const HARDWARE_CACHE_TTL_MS = 120_000;

const SMBIOS_MEM_TYPES = {
  20: 'DDR',
  21: 'DDR2',
  24: 'DDR3',
  26: 'DDR4',
  30: 'LPDDR4',
  34: 'DDR5',
  35: 'LPDDR5',
};

const FORM_FACTORS = {
  8: 'DIMM',
  9: 'RIMM',
  11: 'Soldered',
  12: 'SODIMM',
  13: 'SRIMM',
};

const BATTERY_CHEMISTRY_LABELS = {
  1: 'Other',
  2: 'Unknown',
  3: 'Lead Acid',
  4: 'Nickel Cadmium',
  5: 'Nickel Metal Hydride',
  6: 'Lithium-ion',
  7: 'Zinc Air',
  8: 'Lithium Polymer',
};

const BATTERY_STATUS_LABELS = {
  1: 'Discharging',
  2: 'Plugged In (AC)',
  3: 'Fully Charged',
  4: 'Low',
  5: 'Critical',
  6: 'Charging',
  7: 'Charging & High',
  8: 'Charging & Low',
  9: 'Charging & Critical',
  10: 'Undefined',
  11: 'Partially Charged',
};

function toNonNegativeInt(value) {
  if (
    value === null ||
    value === undefined ||
    typeof value === 'boolean' ||
    typeof value === 'object'
  ) {
    return null;
  }
  if (typeof value === 'string' && value.trim() === '') return null;
  const num = Number(value);
  if (!Number.isFinite(num) || num < 0) return null;
  const truncated = Math.trunc(num);
  return truncated === 0 ? 0 : truncated;
}

function toValidTempC(value) {
  const num = toNonNegativeInt(value);
  if (num === null || num < 1 || num > 130) return null;
  return num;
}

function toValidWearPct(value) {
  const num = toNonNegativeInt(value);
  if (num === null || num > 255) return null;
  return num;
}

export function normalizeStorageSmart(raw, { isAdmin = true, error = null } = {}) {
  const temperatureC = toValidTempC(raw?.temperature);
  const rawMaxTemp = toValidTempC(raw?.temperatureMax);
  const temperatureMaxC =
    rawMaxTemp !== null && (temperatureC === null || rawMaxTemp >= temperatureC)
      ? rawMaxTemp
      : null;
  const wearPct = toValidWearPct(raw?.wear);
  const healthRemainingPct =
    wearPct !== null ? Math.max(0, Math.min(100, 100 - wearPct)) : null;
  const powerOnHours = toNonNegativeInt(raw?.powerOnHours);
  const readErrorsTotal = toNonNegativeInt(raw?.readErrorsTotal);
  const readErrorsUncorrected = toNonNegativeInt(raw?.readErrorsUncorrected);
  const writeErrorsTotal = toNonNegativeInt(raw?.writeErrorsTotal);
  const writeErrorsUncorrected = toNonNegativeInt(raw?.writeErrorsUncorrected);
  const readLatencyMaxMs = toNonNegativeInt(raw?.readLatencyMax);
  const writeLatencyMaxMs = toNonNegativeInt(raw?.writeLatencyMax);
  const flushLatencyMaxMs = toNonNegativeInt(raw?.flushLatencyMax);
  const startStopCycleCount = toNonNegativeInt(raw?.startStopCycleCount);

  const uncorrectedErrors =
    readErrorsUncorrected !== null || writeErrorsUncorrected !== null
      ? (readErrorsUncorrected ?? 0) + (writeErrorsUncorrected ?? 0)
      : null;

  const hasMetrics =
    temperatureC !== null ||
    temperatureMaxC !== null ||
    wearPct !== null ||
    powerOnHours !== null ||
    uncorrectedErrors !== null ||
    readErrorsTotal !== null ||
    writeErrorsTotal !== null ||
    readLatencyMaxMs !== null ||
    writeLatencyMaxMs !== null ||
    flushLatencyMaxMs !== null ||
    startStopCycleCount !== null;

  const isAccessError =
    /access\s+(?:is\s+)?denied|access to a cim resource was not available/i.test(
      String(error || '')
    );

  const status = hasMetrics
    ? 'available'
    : !isAdmin || isAccessError
      ? 'requires-admin'
      : 'unavailable';

  const thermalStatus =
    temperatureC === null
      ? null
      : temperatureC >= 70
        ? 'hot'
        : temperatureC >= 55
          ? 'warm'
          : 'normal';

  const wearStatus =
    healthRemainingPct === null
      ? null
      : healthRemainingPct < 20
        ? 'critical'
        : healthRemainingPct < 50
          ? 'warning'
          : 'healthy';

  return {
    status,
    temperatureC,
    temperatureMaxC,
    thermalStatus,
    wearPct,
    healthRemainingPct,
    wearStatus,
    powerOnHours,
    readErrorsTotal,
    readErrorsUncorrected,
    writeErrorsTotal,
    writeErrorsUncorrected,
    uncorrectedErrors,
    readLatencyMaxMs,
    writeLatencyMaxMs,
    flushLatencyMaxMs,
    startStopCycleCount,
  };
}

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function toPositiveInt(value) {
  const num = toNonNegativeInt(value);
  return num !== null && num > 0 ? num : null;
}

export function normalizeBatteryHealth(rawList) {
  const list = (Array.isArray(rawList) ? rawList : rawList ? [rawList] : []).filter(isPlainObject);
  return list.map((b, idx) => {
    const name = cleanSmbiosValue(b.name) || cleanSmbiosValue(b.deviceId) || `Battery ${idx + 1}`;
    const manufacturer = cleanSmbiosValue(b.manufacturer);
    const chargeRaw = toNonNegativeInt(b.chargePct);
    const chargePct = chargeRaw !== null ? Math.min(100, chargeRaw) : null;
    const designCapacityMwh = toPositiveInt(b.designCapacityMwh);
    const fullChargedCapacityMwh = toPositiveInt(b.fullChargedCapacityMwh);
    const healthPct =
      designCapacityMwh !== null && fullChargedCapacityMwh !== null
        ? Math.max(0, Math.min(100, Math.round((fullChargedCapacityMwh / designCapacityMwh) * 100)))
        : null;
    const wearPct = healthPct !== null ? Math.max(0, 100 - healthPct) : null;
    const healthStatus =
      healthPct === null
        ? 'unknown'
        : healthPct >= 80
          ? 'healthy'
          : healthPct >= 60
            ? 'fair'
            : 'degraded';
    const cycleCount = toNonNegativeInt(b.cycleCount);
    const statusCode = toPositiveInt(b.statusCode);
    const isCharging =
      typeof b.charging === 'boolean'
        ? b.charging
        : statusCode !== null && [6, 7, 8, 9].includes(statusCode);
    const isPluggedIn =
      typeof b.powerOnline === 'boolean'
        ? b.powerOnline
        : statusCode !== null && [2, 3, 6, 7, 8, 9].includes(statusCode);
    const statusLabel = isCharging
      ? 'Charging'
      : statusCode !== null && BATTERY_STATUS_LABELS[statusCode]
        ? BATTERY_STATUS_LABELS[statusCode]
        : isPluggedIn
          ? 'Plugged In (AC)'
          : 'On Battery';
    // Windows reports 71582788 (0x04444444) when plugged in / runtime unknown
    const rawRunMin = toPositiveInt(b.estimatedRunTimeMin);
    const estimatedRunTimeMin =
      rawRunMin !== null && rawRunMin < 100000 && !isPluggedIn ? rawRunMin : null;
    const voltageMv = toPositiveInt(b.voltageMv);
    const chemistryCode = toPositiveInt(b.chemistryCode);
    const chemistryLabel =
      (chemistryCode !== null && BATTERY_CHEMISTRY_LABELS[chemistryCode]) ||
      cleanSmbiosValue(b.chemistryLabel) ||
      null;

    return {
      name,
      manufacturer,
      chargePct,
      statusLabel,
      isCharging,
      isPluggedIn,
      designCapacityMwh,
      fullChargedCapacityMwh,
      healthPct,
      wearPct,
      healthStatus,
      cycleCount,
      estimatedRunTimeMin,
      voltageMv,
      chemistryLabel,
    };
  });
}

export function hasUsefulHardwareData(data) {
  if (!isPlainObject(data)) return false;
  const cpuName = cleanSmbiosValue(data.cpu?.name);
  const cpuManufacturer = cleanSmbiosValue(data.cpu?.manufacturer);
  const boardProduct = cleanSmbiosValue(data.motherboard?.product);
  const boardManufacturer = cleanSmbiosValue(data.motherboard?.manufacturer);
  const osCaption = typeof data.os?.caption === 'string' && data.os.caption.trim().length > 0;
  const gpuList = Array.isArray(data.gpus) ? data.gpus : data.gpus ? [data.gpus] : [];
  const memList = Array.isArray(data.memory) ? data.memory : data.memory ? [data.memory] : [];
  const storageList = Array.isArray(data.storage) ? data.storage : data.storage ? [data.storage] : [];
  const netList = Array.isArray(data.network) ? data.network : data.network ? [data.network] : [];
  const hasGpus = gpuList.some((g) => isPlainObject(g) && Boolean(cleanSmbiosValue(g.name)));
  const hasMemory = memList.some(
    (m) =>
      isPlainObject(m) &&
      (Number(m.capacityBytes) > 0 ||
        Boolean(cleanSmbiosValue(m.partNumber)) ||
        Boolean(cleanSmbiosValue(m.manufacturer)))
  );
  const hasStorage = storageList.some(
    (s) => isPlainObject(s) && (Boolean(cleanSmbiosValue(s.model)) || Number(s.sizeBytes) > 0)
  );
  const hasNetwork = netList.some(
    (n) =>
      isPlainObject(n) &&
      (Boolean(cleanSmbiosValue(n.name)) || Boolean(cleanSmbiosValue(n.description)))
  );
  return Boolean(
    cpuName ||
      cpuManufacturer ||
      boardProduct ||
      boardManufacturer ||
      osCaption ||
      hasGpus ||
      hasMemory ||
      hasStorage ||
      hasNetwork
  );
}

/**
 * While Windows uses virtualization itself, for example for Memory Integrity, the processor reports it as
 * off. A running hypervisor means it is on. Null when Windows did not give both answers.
 */
export function isVirtualizationEnabled({ virtualizationFirmwareEnabled, hypervisorPresent }) {
  if (virtualizationFirmwareEnabled || hypervisorPresent) return true;
  return virtualizationFirmwareEnabled === false && hypervisorPresent === false ? false : null;
}

export async function getHardwareInventory(forceRefresh = false) {
  if (cachedHardware && !forceRefresh && Date.now() - cachedHardwareAt < HARDWARE_CACHE_TTL_MS) {
    return cachedHardware;
  }
  if (hardwareInFlight && !forceRefresh) return hardwareInFlight;

  const gen = ++hardwareGen;
  const run = (async () => {
    const script = `
    $cpu = Get-CimInstance Win32_Processor -Property Name,Manufacturer,SocketDesignation,NumberOfCores,NumberOfLogicalProcessors,MaxClockSpeed,L2CacheSize,L3CacheSize,VirtualizationFirmwareEnabled -ErrorAction SilentlyContinue | Select-Object -First 1
    $board = Get-CimInstance Win32_BaseBoard -ErrorAction SilentlyContinue | Select-Object -First 1
    $bios = Get-CimInstance Win32_BIOS -ErrorAction SilentlyContinue | Select-Object -First 1
    $cs = Get-CimInstance Win32_ComputerSystem -ErrorAction SilentlyContinue | Select-Object -First 1
    $os = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue | Select-Object -First 1

    # Read 64-bit VRAM sizes from Display class registry (bypasses 32-bit 4GB Win32_VideoController.AdapterRAM cap)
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

    function Format-IsoDate($v, [bool]$asUtc = $false) {
      if ($v -is [datetime]) {
        $dt = if ($asUtc) { $v.ToUniversalTime() } else { $v }
        return $dt.ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
      }
      if ($null -ne $v) {
        try {
          $dt = [datetime]$v
          if ($asUtc) { $dt = $dt.ToUniversalTime() }
          return $dt.ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
        } catch {}
      }
      return $null
    }

    $gpus = @(Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue | ForEach-Object {
      $name = if ($null -ne $_.Name) { ([string]$_.Name).Trim() } else { '' }
      $vram = if ($name -and $regVramMap.ContainsKey($name)) { [int64]$regVramMap[$name] } elseif ($_.AdapterRAM) { [int64]$_.AdapterRAM } else { 0 }
      [PSCustomObject]@{
        name = $name
        vendor = $_.AdapterCompatibility
        driverVersion = $_.DriverVersion
        driverDate = (Format-IsoDate $_.DriverDate $true)
        vramBytes = $vram
        resolution = if ($_.CurrentHorizontalResolution -and $_.CurrentVerticalResolution) { "$($_.CurrentHorizontalResolution)x$($_.CurrentVerticalResolution)" } else { $null }
        refreshRateHz = if ($_.CurrentRefreshRate) { [int]$_.CurrentRefreshRate } else { $null }
        videoProcessor = $_.VideoProcessor
        status = $_.Status
      }
    })

    $dimms = @(Get-CimInstance Win32_PhysicalMemory -ErrorAction SilentlyContinue | ForEach-Object {
      [PSCustomObject]@{
        slot = $_.DeviceLocator
        bank = $_.BankLabel
        manufacturer = ($_.Manufacturer -as [string])
        partNumber = if ($null -ne $_.PartNumber) { ([string]$_.PartNumber).Trim() } else { $null }
        capacityBytes = [int64]$_.Capacity
        speedMhz = if ($_.ConfiguredClockSpeed) { [int]$_.ConfiguredClockSpeed } elseif ($_.Speed) { [int]$_.Speed } else { $null }
        smbiosType = [int]$_.SMBIOSMemoryType
        formFactor = [int]$_.FormFactor
      }
    })

    $isAdmin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)

    function Get-RawCimProp($obj, [string]$prop) {
      try {
        $cimProp = $obj.PSBase.CimInstanceProperties[$prop]
        if ($null -ne $cimProp) { return $cimProp.Value }
      } catch {}
      return $obj.$prop
    }

    $diskMediaMap = @{ 0 = 'Unspecified'; 3 = 'HDD'; 4 = 'SSD'; 5 = 'SCM' }
    $diskBusMap = @{
      0 = 'Unknown'; 1 = 'SCSI'; 2 = 'ATAPI'; 3 = 'ATA'; 4 = '1394'; 5 = 'SSA'
      6 = 'Fibre Channel'; 7 = 'USB'; 8 = 'RAID'; 9 = 'iSCSI'; 10 = 'SAS'; 11 = 'SATA'
      12 = 'SD'; 13 = 'MMC'; 14 = 'Virtual'; 15 = 'File Backed Virtual'; 16 = 'Spaces'
      17 = 'NVMe'; 18 = 'SCM'; 19 = 'UFS'
    }
    $diskHealthMap = @{ 0 = 'Healthy'; 1 = 'Warning'; 2 = 'Unhealthy'; 5 = 'Unknown' }
    $diskOpMap = @{
      1 = 'Other'; 2 = 'OK'; 3 = 'Degraded'; 4 = 'Stressed'; 5 = 'Predictive Failure'
      6 = 'Error'; 7 = 'Non-Recoverable Error'; 8 = 'Starting'; 9 = 'Stopping'; 10 = 'Stopped'
      11 = 'In Service'; 12 = 'No Contact'; 13 = 'Lost Communication'; 14 = 'Aborted'; 15 = 'Dormant'
      16 = 'Supporting Entity in Error'; 17 = 'Completed'; 18 = 'Power Mode'; 19 = 'Relocating'
      53252 = 'Failed Media'; 53253 = 'Split'; 53254 = 'Stale Metadata'; 53255 = 'IO Error'
      53256 = 'Unrecognized Metadata'; 53269 = 'Removing From Pool'; 53270 = 'In Maintenance Mode'
      53271 = 'Updating Firmware'; 53272 = 'Device Hardware Error'; 53273 = 'Not Usable'
      53274 = 'Transient Error'; 53276 = 'Starting Maintenance Mode'; 53277 = 'Stopping Maintenance Mode'
      53285 = 'Threshold Exceeded'; 53286 = 'Abnormal Latency'
    }

    $diskLettersByNumber = @{}
    $partitionMapAvailable = $false
    Get-CimInstance -Namespace root/Microsoft/Windows/Storage -ClassName MSFT_Partition -ErrorAction SilentlyContinue | ForEach-Object {
      $partitionMapAvailable = $true
      $dl = $_.DriveLetter
      if ($null -ne $dl) {
        $ch = [string]$dl
        if ($ch.Length -eq 1 -and $ch -match '^[A-Za-z]$') {
          $dn = [string]$_.DiskNumber
          if (-not $diskLettersByNumber.ContainsKey($dn)) { $diskLettersByNumber[$dn] = @() }
          $letter = "$($ch.ToUpperInvariant()):"
          if ($diskLettersByNumber[$dn] -notcontains $letter) { $diskLettersByNumber[$dn] += $letter }
        }
      }
    }
    $diskByNum = @{}
    $diskNumByUniqueId = @{}
    Get-CimInstance -Namespace root/Microsoft/Windows/Storage -ClassName MSFT_Disk -ErrorAction SilentlyContinue | ForEach-Object {
      $dn = [string]$_.Number
      $uid = if ($_.UniqueId) { ([string]$_.UniqueId).Trim() } else { '' }
      $diskByNum[$dn] = $uid
      if ($uid) { $diskNumByUniqueId[$uid] = $dn }
    }

    $disks = @(Get-CimInstance -Namespace root/Microsoft/Windows/Storage -ClassName MSFT_PhysicalDisk -ErrorAction SilentlyContinue | ForEach-Object {
      $rc = $null
      $smartErr = $null
      if ($isAdmin) {
        try {
          $rc = $_ | Get-StorageReliabilityCounter -ErrorAction Stop
        } catch {
          $smartErr = $_.Exception.Message
        }
      }
      $smartRaw = if ($null -ne $rc) {
        [PSCustomObject]@{
          temperature = $rc.Temperature
          temperatureMax = $rc.TemperatureMax
          wear = $rc.Wear
          powerOnHours = $rc.PowerOnHours
          readErrorsTotal = $rc.ReadErrorsTotal
          readErrorsUncorrected = $rc.ReadErrorsUncorrected
          writeErrorsTotal = $rc.WriteErrorsTotal
          writeErrorsUncorrected = $rc.WriteErrorsUncorrected
          readLatencyMax = $rc.ReadLatencyMax
          writeLatencyMax = $rc.WriteLatencyMax
          flushLatencyMax = $rc.FlushLatencyMax
          startStopCycleCount = $rc.StartStopCycleCount
        }
      } else { $null }
      $rawMt = Get-RawCimProp $_ 'MediaType'
      $rawBt = Get-RawCimProp $_ 'BusType'
      $rawHs = Get-RawCimProp $_ 'HealthStatus'
      $rawOps = Get-RawCimProp $_ 'OperationalStatus'
      $mtKey = if ($null -ne $rawMt) { [int]$rawMt } else { -1 }
      $btKey = if ($null -ne $rawBt) { [int]$rawBt } else { -1 }
      $hsKey = if ($null -ne $rawHs) { [int]$rawHs } else { -1 }
      $ops = @($rawOps | Where-Object { $null -ne $_ } | ForEach-Object {
        $ok = [int]$_
        if ($diskOpMap.ContainsKey($ok)) { $diskOpMap[$ok] } else { 'Unknown' }
      })
      $modelVal = if ($_.FriendlyName) { [string]$_.FriendlyName } elseif ($_.Model) { [string]$_.Model } else { $null }
      $pdUnique = if ($_.UniqueId) { ([string]$_.UniqueId).Trim() } else { '' }
      $devIdStr = if ($null -ne $_.DeviceId) { [string]$_.DeviceId } else { '' }
      $mappedDiskNum = $null
      if ($pdUnique -and $diskNumByUniqueId.ContainsKey($pdUnique)) {
        $mappedDiskNum = $diskNumByUniqueId[$pdUnique]
      } elseif ($devIdStr -and $diskByNum.ContainsKey($devIdStr) -and $diskLettersByNumber.ContainsKey($devIdStr)) {
        if (-not $diskByNum[$devIdStr] -or -not $pdUnique -or $diskByNum[$devIdStr] -eq $pdUnique) {
          $mappedDiskNum = $devIdStr
        }
      }
      $driveLetters = if ($partitionMapAvailable -and $diskByNum.Count -gt 0) {
        if ($null -ne $mappedDiskNum -and $diskLettersByNumber.ContainsKey($mappedDiskNum)) {
          @($diskLettersByNumber[$mappedDiskNum] | Sort-Object)
        } else { @() }
      } else { $null }
      [PSCustomObject]@{
        deviceId = [string]$_.DeviceId
        model = $modelVal
        mediaType = if ($diskMediaMap.ContainsKey($mtKey)) { $diskMediaMap[$mtKey] } else { 'Unspecified' }
        busType = if ($diskBusMap.ContainsKey($btKey)) { $diskBusMap[$btKey] } else { 'Unknown' }
        sizeBytes = [int64]$_.Size
        healthStatus = if ($diskHealthMap.ContainsKey($hsKey)) { $diskHealthMap[$hsKey] } else { 'Unknown' }
        operationalStatus = if ($ops.Count -gt 0) { $ops -join ' ' } else { 'Unknown' }
        firmwareVersion = if ($_.FirmwareVersion) { ($_.FirmwareVersion -as [string]).Trim() } else { $null }
        driveLetters = $driveLetters
        smartRaw = $smartRaw
        smartError = $smartErr
      }
    })

    function Format-AdapterLinkSpeed($bitsPerSec) {
      if ($null -eq $bitsPerSec) { return 'Unknown' }
      [Decimal]$val = [Decimal]$bitsPerSec
      $postfixes = @('', 'K', 'M', 'G', 'T')
      for ($i = 0; $val -ge 1000 -and $i -lt $postfixes.Length - 1; $i++) {
        $val /= 1000
      }
      return "$([Math]::Round($val, 1)) $($postfixes[$i])bps"
    }

    function Format-AdapterMac($rawMac) {
      if ([string]::IsNullOrEmpty($rawMac)) { return '' }
      $clean = ($rawMac -replace '[:-]', '').ToUpperInvariant()
      if ($clean.Length -lt 2) { return $clean }
      return (($clean -split '(..)' | Where-Object { $_ }) -join '-')
    }

    $nics = @(Get-CimInstance -Namespace root/StandardCimv2 -ClassName MSFT_NetAdapter -Filter 'HardwareInterface=True' -ErrorAction SilentlyContinue | ForEach-Object {
      $nic = $_
      $ifOp = [int]$nic.InterfaceOperationalStatus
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
        default { 'Unknown' }
      }
      $rawSpeed = if ($null -ne $nic.TransmitLinkSpeed) { $nic.TransmitLinkSpeed } else { $nic.Speed }
      $rawAddr = if ($nic.NetworkAddresses -and $nic.NetworkAddresses.Count -ge 1 -and $nic.NetworkAddresses[0]) {
        [string]$nic.NetworkAddresses[0]
      } elseif ($nic.PermanentAddress) {
        [string]$nic.PermanentAddress
      } else { '' }
      [PSCustomObject]@{
        name = $nic.Name
        description = $nic.InterfaceDescription
        status = $nicStatus
        linkSpeed = (Format-AdapterLinkSpeed $rawSpeed)
        mac = (Format-AdapterMac $rawAddr)
      }
    })

    $winBatteries = @(Get-CimInstance Win32_Battery -ErrorAction SilentlyContinue)
    $wmiStatic = @()
    $wmiFull = @()
    $wmiCycle = @()
    $wmiStatus = @()
    if ($winBatteries.Count -gt 0) {
      try { $wmiStatic = @(Get-CimInstance -Namespace root\\wmi -ClassName BatteryStaticData -ErrorAction Stop) } catch {}
      try { $wmiFull = @(Get-CimInstance -Namespace root\\wmi -ClassName BatteryFullChargedCapacity -ErrorAction Stop) } catch {}
      try { $wmiCycle = @(Get-CimInstance -Namespace root\\wmi -ClassName BatteryCycleCount -ErrorAction Stop) } catch {}
      try { $wmiStatus = @(Get-CimInstance -Namespace root\\wmi -ClassName BatteryStatus -ErrorAction Stop) } catch {}
    }
    $fullByInst = @{}
    foreach ($item in $wmiFull) { if ($item -and $item.InstanceName) { $fullByInst[[string]$item.InstanceName] = $item } }
    $cycleByInst = @{}
    foreach ($item in $wmiCycle) { if ($item -and $item.InstanceName) { $cycleByInst[[string]$item.InstanceName] = $item } }
    $statusByInst = @{}
    foreach ($item in $wmiStatus) { if ($item -and $item.InstanceName) { $statusByInst[[string]$item.InstanceName] = $item } }
    $batteries = @()
    for ($bi = 0; $bi -lt $winBatteries.Count; $bi++) {
      $wb = $winBatteries[$bi]
      $st = $null
      if ($winBatteries.Count -gt 1 -and $wb.PNPDeviceID) {
        $pnpPrefix = ([string]$wb.PNPDeviceID).ToLowerInvariant()
        $st = $wmiStatic | Where-Object { $_.InstanceName -and ([string]$_.InstanceName).ToLowerInvariant().StartsWith($pnpPrefix) } | Select-Object -First 1
      }
      if (-not $st -and $bi -lt $wmiStatic.Count) { $st = $wmiStatic[$bi] }
      $instKey = if ($st -and $st.InstanceName) { [string]$st.InstanceName } else { $null }
      $fc = if ($instKey -and $fullByInst.ContainsKey($instKey)) { $fullByInst[$instKey] } elseif ($bi -lt $wmiFull.Count) { $wmiFull[$bi] } else { $null }
      $cc = if ($instKey -and $cycleByInst.ContainsKey($instKey)) { $cycleByInst[$instKey] } elseif ($bi -lt $wmiCycle.Count) { $wmiCycle[$bi] } else { $null }
      $bs = if ($instKey -and $statusByInst.ContainsKey($instKey)) { $statusByInst[$instKey] } elseif ($bi -lt $wmiStatus.Count) { $wmiStatus[$bi] } else { $null }
      $designCap = if ($st -and $st.DesignedCapacity) { [int64]$st.DesignedCapacity } elseif ($wb.DesignCapacity) { [int64]$wb.DesignCapacity } else { $null }
      $fullCap = if ($fc -and $fc.FullChargedCapacity) { [int64]$fc.FullChargedCapacity } elseif ($wb.FullChargeCapacity) { [int64]$wb.FullChargeCapacity } else { $null }
      $cycles = if ($cc -and $null -ne $cc.CycleCount) { [int]$cc.CycleCount } else { $null }
      $voltage = if ($bs -and $bs.Voltage) { [int]$bs.Voltage } elseif ($wb.DesignVoltage) { [int]$wb.DesignVoltage } else { $null }
      $batteries += [PSCustomObject]@{
        name = if ($st -and $st.DeviceName) { [string]$st.DeviceName } elseif ($wb.Name) { [string]$wb.Name } else { $null }
        deviceId = if ($wb.DeviceID) { [string]$wb.DeviceID } else { $null }
        manufacturer = if ($st -and $st.ManufactureName) { [string]$st.ManufactureName } else { $null }
        chargePct = if ($null -ne $wb.EstimatedChargeRemaining) { [int]$wb.EstimatedChargeRemaining } else { $null }
        statusCode = if ($null -ne $wb.BatteryStatus) { [int]$wb.BatteryStatus } else { $null }
        charging = if ($bs -and $null -ne $bs.Charging) { [bool]$bs.Charging } else { $null }
        powerOnline = if ($bs -and $null -ne $bs.PowerOnline) { [bool]$bs.PowerOnline } else { $null }
        designCapacityMwh = $designCap
        fullChargedCapacityMwh = $fullCap
        cycleCount = $cycles
        estimatedRunTimeMin = if ($null -ne $wb.EstimatedRunTime) { [int64]$wb.EstimatedRunTime } else { $null }
        voltageMv = $voltage
        chemistryCode = if ($null -ne $wb.Chemistry) { [int]$wb.Chemistry } else { $null }
      }
    }

    $secureBoot = $null
    try { $secureBoot = [bool](Confirm-SecureBootUEFI -ErrorAction Stop) } catch {}
    if ($null -eq $secureBoot) {
      try {
        $sbReg = Get-ItemProperty -Path 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\SecureBoot\\State' -Name 'UEFISecureBootEnabled' -ErrorAction Stop
        if ($null -ne $sbReg.UEFISecureBootEnabled) {
          $secureBoot = ([int]$sbReg.UEFISecureBootEnabled -eq 1)
        }
      } catch {}
    }

    $tpmPresent = $null
    $tpmReady = $null
    try {
      $tpm = Get-Tpm -ErrorAction Stop
      if ($null -ne $tpm -and $null -ne $tpm.TpmPresent) {
        $tpmPresent = [bool]$tpm.TpmPresent
        if ($null -ne $tpm.TpmReady) {
          $tpmReady = [bool]$tpm.TpmReady
        }
      }
    } catch {}
    if ($null -eq $tpmReady) {
      try {
        $tpmReg = Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\TPM\\WMI' -ErrorAction Stop
        if ($tpmReg) {
          if ($tpmReg.TaskReadyForAttestation -eq 1 -or $tpmReg.TaskReadyForStorage -eq 1 -or $tpmReg.TpmBackedDeviceID -eq 1) {
            $tpmReady = $true
            if ($null -eq $tpmPresent) { $tpmPresent = $true }
          }
        }
      } catch {}
    }
    if ($null -eq $tpmPresent) {
      try {
        $tpmDev = Get-CimInstance -ClassName Win32_PnPEntity -Filter "Name LIKE '%Trusted Platform Module%'" -ErrorAction Stop | Select-Object -First 1
        if ($tpmDev) {
          $tpmPresent = $true
        }
      } catch {}
    }

    [PSCustomObject]@{
      isAdmin = $isAdmin
      cpu = [PSCustomObject]@{
        name = if ($cpu -and $cpu.Name) { ([string]$cpu.Name).Trim() } else { $null }
        manufacturer = $cpu.Manufacturer
        socket = $cpu.SocketDesignation
        cores = $cpu.NumberOfCores
        threads = $cpu.NumberOfLogicalProcessors
        maxClockMhz = $cpu.MaxClockSpeed
        l2CacheKb = $cpu.L2CacheSize
        l3CacheKb = $cpu.L3CacheSize
        virtualizationFirmwareEnabled = $cpu.VirtualizationFirmwareEnabled
        hypervisorPresent = $cs.HypervisorPresent
      }
      motherboard = [PSCustomObject]@{
        manufacturer = $board.Manufacturer
        product = $board.Product
        version = $board.Version
        systemModel = $cs.Model
        biosVendor = $bios.Manufacturer
        biosVersion = $bios.SMBIOSBIOSVersion
        biosDate = (Format-IsoDate $bios.ReleaseDate $true)
        secureBoot = $secureBoot
        tpmPresent = $tpmPresent
        tpmReady = $tpmReady
      }
      os = [PSCustomObject]@{
        caption = $os.Caption
        version = $os.Version
        build = $os.BuildNumber
        architecture = $os.OSArchitecture
        installDate = (Format-IsoDate $os.InstallDate)
      }
      gpus = $gpus
      memory = $dimms
      storage = $disks
      network = $nics
      batteries = $batteries
    } | ConvertTo-Json -Depth 5 -Compress
  `;

    const res = await runPowerShellJson(script, { timeoutMs: 18000 });
    const hasUseful = res.ok && hasUsefulHardwareData(res.data);
    const data = res.ok && res.data ? res.data : {};
    const errorMessage = !res.ok
      ? res.error || 'Hardware inventory query failed.'
      : !res.data
        ? 'Hardware inventory query returned empty data.'
        : !hasUseful
          ? 'Hardware inventory query returned no hardware details.'
          : null;

    const normalizeDateString = (val) => (typeof val === 'string' && val.trim() ? val.trim() : null);

    const gpus = (Array.isArray(data.gpus) ? data.gpus : data.gpus ? [data.gpus] : [])
      .filter(isPlainObject)
      .map((g) => ({ ...g, driverDate: normalizeDateString(g.driverDate) }))
      .sort((a, b) => scoreGpuPriority(b) - scoreGpuPriority(a));

    const dimmsRaw = (Array.isArray(data.memory) ? data.memory : data.memory ? [data.memory] : []).filter(
      isPlainObject
    );
    const memoryModules = dimmsRaw.map((m) => ({
      ...m,
      manufacturer: cleanSmbiosValue(m.manufacturer),
      partNumber: cleanSmbiosValue(m.partNumber),
      typeLabel: SMBIOS_MEM_TYPES[m.smbiosType] || 'RAM',
      formFactorLabel: FORM_FACTORS[m.formFactor] || 'RAM',
    }));

    const totalInstalledRamBytes =
      memoryModules.reduce((sum, m) => sum + (Number(m.capacityBytes) || 0), 0) || os.totalmem();

    const isAdmin = Boolean(data.isAdmin);
    const storageRaw = (
      Array.isArray(data.storage) ? data.storage : data.storage ? [data.storage] : []
    ).filter(isPlainObject);
    const storage = storageRaw.map((d) => {
      const rawLetters =
        d.driveLetters === null || d.driveLetters === undefined
          ? undefined
          : (Array.isArray(d.driveLetters) ? d.driveLetters : [d.driveLetters])
              .map((l) => String(l ?? '').trim().toUpperCase())
              .map((l) => (/^[A-Z]$/.test(l) ? `${l}:` : l))
              .filter((l) => /^[A-Z]:$/.test(l));
      const driveLetters = rawLetters ? [...new Set(rawLetters)].sort() : undefined;
      return {
        deviceId: d.deviceId ?? null,
        model: d.model || 'Unknown Drive',
        mediaType: d.mediaType || 'Unspecified',
        busType: d.busType || 'Unknown',
        sizeBytes: Number(d.sizeBytes) || 0,
        healthStatus: d.healthStatus || 'Unknown',
        operationalStatus: d.operationalStatus || 'Unknown',
        firmwareVersion: cleanSmbiosValue(d.firmwareVersion),
        ...(driveLetters !== undefined ? { driveLetters } : {}),
        smart: normalizeStorageSmart(d.smartRaw, {
          isAdmin,
          error: d.smartError ?? null,
        }),
      };
    });

    const inventory = {
      scannedAt: new Date().toISOString(),
      isAdmin,
      error: errorMessage,
      cpu: {
        name: data.cpu?.name || os.cpus()[0]?.model || 'Unknown Processor',
        manufacturer: data.cpu?.manufacturer || '',
        socket: data.cpu?.socket || '—',
        cores: data.cpu?.cores || os.cpus().length,
        threads: data.cpu?.threads || os.cpus().length,
        maxClockMhz: data.cpu?.maxClockMhz || os.cpus()[0]?.speed || 0,
        l2CacheKb: data.cpu?.l2CacheKb ?? null,
        l3CacheKb: data.cpu?.l3CacheKb ?? null,
        virtualizationEnabled: isVirtualizationEnabled(data.cpu ?? {}),
      },
      motherboard: isPlainObject(data.motherboard)
        ? { ...data.motherboard, biosDate: normalizeDateString(data.motherboard.biosDate) }
        : {},
      os: isPlainObject(data.os)
        ? { ...data.os, installDate: normalizeDateString(data.os.installDate) }
        : {
            caption: `Windows (${os.release()})`,
            version: os.release(),
            build: '',
            architecture: os.arch(),
            installDate: null,
          },
      gpus,
      memory: {
        totalInstalledBytes: totalInstalledRamBytes,
        usableBytes: os.totalmem(),
        modules: memoryModules,
      },
      storage,
      batteries: normalizeBatteryHealth(data.batteries),
      network: (
        Array.isArray(data.network) ? data.network : data.network ? [data.network] : []
      ).filter(isPlainObject),
    };

    if (hasUseful && gen >= cachedHardwareGen) {
      cachedHardware = inventory;
      cachedHardwareAt = Date.now();
      cachedHardwareGen = gen;
      return inventory;
    }

    if (hasUseful && cachedHardware) {
      return cachedHardware;
    }

    if (cachedHardware) {
      return {
        ...cachedHardware,
        error: errorMessage || 'Hardware inventory refresh failed; showing cached data.',
      };
    }

    return inventory;
  })();

  hardwareInFlight = run;
  try {
    return await run;
  } finally {
    if (hardwareInFlight === run) {
      hardwareInFlight = null;
    }
  }
}
