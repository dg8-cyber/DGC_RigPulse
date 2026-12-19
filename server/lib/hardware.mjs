import os from 'node:os';
import { runPowerShellJson } from './ps.mjs';

let cachedHardware = null;

function scoreGpuPriority(gpu) {
  const name = String(gpu?.name || '').toLowerCase();
  let score = 0;
  if (
    name.includes('rtx') ||
    name.includes('gtx') ||
    name.includes('radeon rx') ||
    name.includes('arc ')
  ) {
    score += 100;
  }
  if (name.includes('nvidia')) score += 50;
  if (
    name === 'amd radeon(tm) graphics' ||
    name.includes('uhd graphics') ||
    name.includes('iris')
  ) {
    score -= 40;
  }
  if (gpu?.vramBytes) score += Math.min(40, gpu.vramBytes / (1024 * 1024 * 512));
  return score;
}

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

export async function getHardwareInventory(forceRefresh = false) {
  if (cachedHardware && !forceRefresh) return cachedHardware;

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
          $qw = $p.'HardwareInformation.qwMemorySize'
          if ($null -ne $qw -and [int64]$qw -gt 0) {
            $regVramMap[$p.DriverDesc.Trim()] = [int64]$qw
          }
        }
      }

    $gpus = @(Get-CimInstance Win32_VideoController -ErrorAction SilentlyContinue | ForEach-Object {
      $name = ($_.Name -as [string]).Trim()
      $vram = if ($regVramMap.ContainsKey($name)) { [int64]$regVramMap[$name] } elseif ($_.AdapterRAM) { [int64]$_.AdapterRAM } else { 0 }
      [PSCustomObject]@{
        name = $name
        vendor = $_.AdapterCompatibility
        driverVersion = $_.DriverVersion
        driverDate = if ($_.DriverDate) { $_.DriverDate.ToString('yyyy-MM-dd') } else { $null }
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
        partNumber = if ($_.PartNumber) { $_.PartNumber.Trim() } else { $null }
        capacityBytes = [int64]$_.Capacity
        speedMhz = if ($_.ConfiguredClockSpeed) { [int]$_.ConfiguredClockSpeed } elseif ($_.Speed) { [int]$_.Speed } else { $null }
        smbiosType = [int]$_.SMBIOSMemoryType
        formFactor = [int]$_.FormFactor
      }
    })

    $disks = @(Get-PhysicalDisk -ErrorAction SilentlyContinue | ForEach-Object {
      [PSCustomObject]@{
        model = $_.FriendlyName
        mediaType = [string]$_.MediaType
        busType = [string]$_.BusType
        sizeBytes = [int64]$_.Size
        healthStatus = [string]$_.HealthStatus
        operationalStatus = [string]$_.OperationalStatus
        firmwareVersion = $_.FirmwareVersion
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

    $tpmPresent = $null
    $tpmReady = $null
    try {
      $tpm = Get-Tpm -ErrorAction Stop
      $tpmPresent = [bool]$tpm.TpmPresent
      $tpmReady = [bool]$tpm.TpmReady
    } catch {}

    [PSCustomObject]@{
      cpu = [PSCustomObject]@{
        name = if ($cpu.Name) { $cpu.Name.Trim() } else { $null }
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
        biosDate = if ($bios.ReleaseDate) { $bios.ReleaseDate.ToString('yyyy-MM-dd') } else { $null }
        secureBoot = $secureBoot
        tpmPresent = $tpmPresent
        tpmReady = $tpmReady
      }
      os = [PSCustomObject]@{
        caption = $os.Caption
        version = $os.Version
        build = $os.BuildNumber
        architecture = $os.OSArchitecture
        installDate = if ($os.InstallDate) { $os.InstallDate.ToString('yyyy-MM-dd') } else { $null }
      }
      gpus = $gpus
      memory = $dimms
      storage = $disks
      network = $nics
    } | ConvertTo-Json -Depth 5 -Compress
  `;

  const res = await runPowerShellJson(script, { timeoutMs: 18000 });
  const data = res.ok && res.data ? res.data : {};

  const gpus = (Array.isArray(data.gpus) ? data.gpus : data.gpus ? [data.gpus] : []).sort(
    (a, b) => scoreGpuPriority(b) - scoreGpuPriority(a)
  );

  const dimmsRaw = Array.isArray(data.memory) ? data.memory : data.memory ? [data.memory] : [];
  const memoryModules = dimmsRaw.map((m) => ({
    ...m,
    typeLabel: SMBIOS_MEM_TYPES[m.smbiosType] || 'RAM',
    formFactorLabel: FORM_FACTORS[m.formFactor] || 'DIMM',
  }));

  const totalInstalledRamBytes =
    memoryModules.reduce((sum, m) => sum + (Number(m.capacityBytes) || 0), 0) || os.totalmem();

  cachedHardware = {
    scannedAt: new Date().toISOString(),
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
    motherboard: data.motherboard || {},
    os: data.os || {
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
    storage: Array.isArray(data.storage) ? data.storage : data.storage ? [data.storage] : [],
    network: Array.isArray(data.network) ? data.network : data.network ? [data.network] : [],
  };

  return cachedHardware;
}
