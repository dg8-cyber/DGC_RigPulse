import os from 'node:os';
import { runPowerShellJson } from './ps.mjs';
import { scoreGpuPriority } from './telemetry.mjs';

let cachedHardware = null;
let cachedHardwareGen = 0;
let hardwareGen = 0;
let hardwareInFlight = null;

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
  12: 'SODIMM',
  13: 'SRIMM',
};

const SMBIOS_PLACEHOLDER_RE =
  /^(?:unknown|undefined|not\s+specified|none|n\/a|default\s+string|to\s+be\s+filled\s+by\s+o\.?e\.?m\.?|system\s+manufacturer|0+)$/i;

export function cleanSmbiosValue(value) {
  const cleaned = typeof value === 'string' ? value.trim() : '';
  if (!cleaned || SMBIOS_PLACEHOLDER_RE.test(cleaned)) {
    return null;
  }
  return cleaned;
}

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

export async function getHardwareInventory(forceRefresh = false) {
  if (cachedHardware && !forceRefresh) return cachedHardware;
  if (hardwareInFlight && !forceRefresh) return hardwareInFlight;

  const gen = ++hardwareGen;
  const run = (async () => {
    const script = `
    $cpu = Get-CimInstance Win32_Processor -ErrorAction SilentlyContinue | Select-Object -First 1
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

    function Format-IsoDate($v) {
      if ($v -is [datetime]) {
        return $v.ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
      }
      if ($null -ne $v) {
        try {
          return ([datetime]$v).ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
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
        driverDate = (Format-IsoDate $_.DriverDate)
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

    $disks = @(Get-PhysicalDisk -ErrorAction SilentlyContinue | ForEach-Object {
      $rc = $null
      $smartErr = $null
      try {
        $rc = $_ | Get-StorageReliabilityCounter -ErrorAction Stop
      } catch {
        $smartErr = $_.Exception.Message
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
      [PSCustomObject]@{
        deviceId = [string]$_.DeviceId
        model = $_.FriendlyName
        mediaType = [string]$_.MediaType
        busType = [string]$_.BusType
        sizeBytes = [int64]$_.Size
        healthStatus = [string]$_.HealthStatus
        operationalStatus = [string]$_.OperationalStatus
        firmwareVersion = if ($_.FirmwareVersion) { ($_.FirmwareVersion -as [string]).Trim() } else { $null }
        smartRaw = $smartRaw
        smartError = $smartErr
      }
    })

    $nics = @(Get-NetAdapter -Physical -ErrorAction SilentlyContinue | ForEach-Object {
      [PSCustomObject]@{
        name = $_.Name
        description = $_.InterfaceDescription
        status = [string]$_.Status
        linkSpeed = $_.LinkSpeed
        mac = $_.MacAddress
      }
    })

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
        virtualizationEnabled = [bool]$cpu.VirtualizationFirmwareEnabled
      }
      motherboard = [PSCustomObject]@{
        manufacturer = $board.Manufacturer
        product = $board.Product
        version = $board.Version
        systemModel = $cs.Model
        biosVendor = $bios.Manufacturer
        biosVersion = $bios.SMBIOSBIOSVersion
        biosDate = (Format-IsoDate $bios.ReleaseDate)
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
      formFactorLabel: FORM_FACTORS[m.formFactor] || 'DIMM',
    }));

    const totalInstalledRamBytes =
      memoryModules.reduce((sum, m) => sum + (Number(m.capacityBytes) || 0), 0) || os.totalmem();

    const isAdmin = Boolean(data.isAdmin);
    const storageRaw = (
      Array.isArray(data.storage) ? data.storage : data.storage ? [data.storage] : []
    ).filter(isPlainObject);
    const storage = storageRaw.map((d) => ({
      deviceId: d.deviceId ?? null,
      model: d.model || 'Unknown Drive',
      mediaType: d.mediaType || 'Unspecified',
      busType: d.busType || 'Unknown',
      sizeBytes: Number(d.sizeBytes) || 0,
      healthStatus: d.healthStatus || 'Unknown',
      operationalStatus: d.operationalStatus || 'Unknown',
      firmwareVersion: cleanSmbiosValue(d.firmwareVersion),
      smart: normalizeStorageSmart(d.smartRaw, {
        isAdmin,
        error: d.smartError ?? null,
      }),
    }));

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
        virtualizationEnabled: Boolean(data.cpu?.virtualizationEnabled),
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
      network: (
        Array.isArray(data.network) ? data.network : data.network ? [data.network] : []
      ).filter(isPlainObject),
    };

    if (hasUseful && gen >= cachedHardwareGen) {
      cachedHardware = inventory;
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
