import fs from 'node:fs/promises';
import path from 'node:path';
import { checkIsAdmin, runExe, runPowerShellJson } from './ps.mjs';
import { appendAuditEntry, getDataDir } from './audit-store.mjs';

const WINGET_ID_REGEX = /^[A-Za-z0-9][A-Za-z0-9._+-]{1,119}$/;

const RELEVANT_CLASSES = new Set([
  'DISPLAY',
  'NET',
  'MEDIA',
  'AUDIOENDPOINT',
  'BLUETOOTH',
  'USB',
  'DISKDRIVE',
  'SCSIADAPTER',
  'SYSTEM',
  'HIDCLASS',
  'BIOMETRIC',
  'CAMERA',
  'FIRMWARE',
  'PROCESSOR',
]);

function computeAgeDays(isoDate) {
  if (!isoDate) return null;
  const ms = Date.parse(isoDate);
  if (!Number.isFinite(ms)) return null;
  return Math.max(0, Math.floor((Date.now() - ms) / (1000 * 60 * 60 * 24)));
}

export function buildOfficialVendorLinks(drivers, gpus = []) {
  const combinedText = [
    ...drivers.map((d) => `${d.deviceName || ''} ${d.manufacturer || ''} ${d.provider || ''}`),
    ...gpus.map((g) => `${g.name || ''} ${g.vendor || ''}`),
  ]
    .join(' ')
    .toLowerCase();

  const links = [];
  if (combinedText.includes('nvidia')) {
    links.push({
      vendor: 'NVIDIA',
      category: 'GPU',
      label: 'Official NVIDIA GeForce / Studio Drivers',
      url: 'https://www.nvidia.com/en-us/drivers/',
    });
  }
  if (combinedText.includes('amd') || combinedText.includes('radeon')) {
    links.push({
      vendor: 'AMD',
      category: 'GPU / Chipset',
      label: 'Official AMD Radeon & Chipset Support',
      url: 'https://www.amd.com/en/support/download/drivers.html',
    });
  }
  if (combinedText.includes('intel')) {
    links.push({
      vendor: 'Intel',
      category: 'CPU / Wi-Fi / GPU',
      label: 'Intel Driver & Support Assistant (Official)',
      url: 'https://www.intel.com/content/www/us/en/support/detect.html',
    });
  }
  if (combinedText.includes('realtek')) {
    links.push({
      vendor: 'Realtek',
      category: 'Audio / Ethernet',
      label: 'Realtek Official Downloads',
      url: 'https://www.realtek.com/Download/Index?cate_id=193',
    });
  }
  return links;
}

export async function getDriverInventory() {
  const script = `
    $signed = @(Get-CimInstance Win32_PnPSignedDriver -ErrorAction SilentlyContinue |
      Where-Object { $_.DeviceName -and $_.DeviceClass } |
      ForEach-Object {
        $dDate = $null
        if ($_.DriverDate) {
          try { $dDate = $_.DriverDate.ToString('yyyy-MM-dd') } catch {}
        }
        [PSCustomObject]@{
          deviceName = $_.DeviceName
          deviceClass = $_.DeviceClass
          manufacturer = $_.Manufacturer
          provider = $_.DriverProviderName
          version = $_.DriverVersion
          date = $dDate
          infName = $_.InfName
          isSigned = [bool]$_.IsSigned
          deviceId = $_.DeviceID
        }
      })

    $problems = @(Get-CimInstance Win32_PnPEntity -Filter "ConfigManagerErrorCode != 0" -ErrorAction SilentlyContinue |
      ForEach-Object {
        [PSCustomObject]@{
          deviceName = $_.Name
          deviceId = $_.PNPDeviceID
          errorCode = [int]$_.ConfigManagerErrorCode
          status = $_.Status
        }
      })

    [PSCustomObject]@{
      drivers = $signed
      problems = $problems
    } | ConvertTo-Json -Depth 4 -Compress
  `;

  const res = await runPowerShellJson(script, { timeoutMs: 20000 });
  if (!res.ok || !res.data) {
    return { ok: false, error: res.error || 'Failed to query PnP signed drivers.' };
  }

  const rawDrivers = Array.isArray(res.data.drivers)
    ? res.data.drivers
    : res.data.drivers
      ? [res.data.drivers]
      : [];
  const problems = Array.isArray(res.data.problems)
    ? res.data.problems
    : res.data.problems
      ? [res.data.problems]
      : [];
  const problemIds = new Set(problems.map((p) => p.deviceId));

  // Deduplicate by deviceName + version + infName and focus on meaningful hardware classes
  const seen = new Set();
  const enriched = [];

  for (const d of rawDrivers) {
    const upperClass = String(d.deviceClass || '').toUpperCase();
    if (!RELEVANT_CLASSES.has(upperClass)) continue;
    const key = `${upperClass}|${d.deviceName}|${d.version}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const ageDays = computeAgeDays(d.date);
    const hasProblem = problemIds.has(d.deviceId);
    const isMicrosoftInbox =
      String(d.provider || '').toLowerCase() === 'microsoft' &&
      (d.date === '2006-06-21' || String(d.version || '').startsWith('10.0.'));

    // GPU drivers age after 1 year; stable NIC/Audio drivers after 2 years; OS inbox drivers never false-flag
    const isAging =
      !isMicrosoftInbox &&
      ageDays !== null &&
      ((upperClass === 'DISPLAY' && ageDays > 365) ||
        ((upperClass === 'NET' || upperClass === 'MEDIA') && ageDays > 730));

    let health = 'healthy';
    if (hasProblem) health = 'error';
    else if (!d.isSigned) health = 'unsigned';
    else if (isAging) health = 'aging';

    enriched.push({
      ...d,
      ageDays,
      hasProblem,
      isMicrosoftInbox,
      health,
    });
  }

  // Sort: errors first, then unsigned, then Display/Net/MEDIA, then aging
  const healthRank = { error: 0, unsigned: 1, aging: 2, healthy: 3 };
  const classPriority = { DISPLAY: 0, NET: 1, MEDIA: 2, AUDIOENDPOINT: 3, BLUETOOTH: 4, DISKDRIVE: 5 };
  enriched.sort((a, b) => {
    const hr = healthRank[a.health] - healthRank[b.health];
    if (hr !== 0) return hr;
    const cp =
      (classPriority[String(a.deviceClass || '').toUpperCase()] ?? 99) -
      (classPriority[String(b.deviceClass || '').toUpperCase()] ?? 99);
    if (cp !== 0) return cp;
    return String(a.deviceName).localeCompare(String(b.deviceName));
  });

  const summary = {
    total: enriched.length,
    healthy: enriched.filter((d) => d.health === 'healthy').length,
    aging: enriched.filter((d) => d.health === 'aging').length,
    unsigned: enriched.filter((d) => d.health === 'unsigned').length,
    errors: problems.length,
  };

  return {
    ok: true,
    scannedAt: new Date().toISOString(),
    summary,
    problems,
    drivers: enriched,
    vendorLinks: buildOfficialVendorLinks(enriched),
  };
}

export async function backupThirdPartyDrivers() {
  const isAdmin = await checkIsAdmin();
  if (!isAdmin) {
    return {
      ok: false,
      error: 'Exporting installed third-party drivers via pnputil requires Administrator privileges.',
    };
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const backupDir = path.join(getDataDir(), 'driver-backups', `drivers-${stamp}`);
  await fs.mkdir(backupDir, { recursive: true });

  const res = await runExe('pnputil', ['/export-driver', '*', backupDir], { timeoutMs: 120000 });
  if (!res.ok) {
    return { ok: false, error: res.stderr || res.stdout || 'pnputil export failed.' };
  }

  const exportedFolders = await fs.readdir(backupDir).catch(() => []);
  await appendAuditEntry({
    category: 'drivers',
    action: 'backup-drivers',
    target: backupDir,
    summary: `Exported ${exportedFolders.length} third-party driver packages to ${backupDir}`,
    after: { backupDir, count: exportedFolders.length },
    reversible: false,
  });

  return {
    ok: true,
    backupDir,
    count: exportedFolders.length,
    output: res.stdout.trim(),
  };
}

export async function scanWindowsUpdateDrivers() {
  const script = `
    $session = New-Object -ComObject Microsoft.Update.Session
    $searcher = $session.CreateUpdateSearcher()
    $result = $searcher.Search("IsInstalled=0 and Type='Driver' and IsHidden=0")
    $items = @()
    foreach ($u in $result.Updates) {
      $items += [PSCustomObject]@{
        title = $u.Title
        driverClass = $u.DriverClass
        manufacturer = $u.DriverManufacturer
        model = $u.DriverModel
        versionDate = if ($u.DriverVerDate) { $u.DriverVerDate.ToString('yyyy-MM-dd') } else { $null }
        maxDownloadBytes = [int64]$u.MaxDownloadSize
        isOptional = (-not [bool]$u.AutoSelectOnWebSites)
        rebootRequired = [bool]$u.RebootRequired
      }
    }
    [PSCustomObject]@{
      count = $items.Count
      updates = $items
    } | ConvertTo-Json -Depth 4 -Compress
  `;

  const res = await runPowerShellJson(script, { timeoutMs: 45000 });
  if (!res.ok) {
    return {
      ok: false,
      error: res.error || 'Windows Update driver scan failed or timed out.',
      updates: [],
    };
  }

  const updates = Array.isArray(res.data?.updates)
    ? res.data.updates
    : res.data?.updates
      ? [res.data.updates]
      : [];

  return {
    ok: true,
    scannedAt: new Date().toISOString(),
    updates,
  };
}

/**
 * Parses `winget upgrade` fixed-width table output cleanly across Windows locales.
 */
export function parseWingetUpgradeOutput(stdout) {
  const lines = String(stdout || '')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trimEnd())
    .filter((l) => l.trim().length > 0);

  const sepIdx = lines.findIndex((l) => /^-{10,}$/.test(l.trim()));
  if (sepIdx <= 0) return [];

  const header = lines[sepIdx - 1];
  let idPos = header.indexOf('Id');
  let verPos = header.indexOf('Version');
  let availPos = header.indexOf('Available');
  let srcPos = header.indexOf('Source');

  // Fallback for non-English Windows locales (e.g. German/French/Spanish fixed-width headers)
  if (idPos < 0 || verPos < 0 || availPos < 0) {
    const headerCols = [...header.matchAll(/\S+/g)];
    if (headerCols.length >= 4 && headerCols.length <= 5) {
      idPos = headerCols[1].index;
      verPos = headerCols[2].index;
      availPos = headerCols[3].index;
      srcPos = headerCols.length === 5 ? headerCols[4].index : -1;
    }
  }

  if (idPos < 0 || verPos < 0 || availPos < 0) return [];

  const items = [];
  for (let i = sepIdx + 1; i < lines.length; i += 1) {
    const line = lines[i];
    const trimmed = line.trim();
    if (/^\d+\s+upgrades?\s+available/i.test(trimmed)) break;
    if (/^The following packages/i.test(trimmed)) break;
    if (line.length < availPos) continue;

    const name = line.slice(0, idPos).trim();
    const id = line.slice(idPos, verPos).trim();
    const currentVersion = line.slice(verPos, availPos).trim();
    const availableVersion =
      srcPos > availPos ? line.slice(availPos, srcPos).trim() : line.slice(availPos).trim();
    const source = srcPos > availPos ? line.slice(srcPos).trim() : 'winget';

    if (!id || !availableVersion || !WINGET_ID_REGEX.test(id)) continue;

    const lower = `${name} ${id}`.toLowerCase();
    const isRuntimeOrHardware =
      lower.includes('vcredist') ||
      lower.includes('dotnet') ||
      lower.includes('directx') ||
      lower.includes('vulkan') ||
      lower.includes('nvidia') ||
      lower.includes('amd') ||
      lower.includes('intel') ||
      lower.includes('python') ||
      lower.includes('nodejs') ||
      lower.includes('git.') ||
      lower.includes('webview');

    const upgradeStrategy =
      id === 'Microsoft.Edge'
        ? 'self-updated'
        : id === 'KhronosGroup.VulkanSDK'
          ? 'side-by-side'
          : 'upgrade';

    items.push({
      name: name || id,
      id,
      currentVersion,
      availableVersion,
      source: source || 'winget',
      kind: isRuntimeOrHardware ? 'runtime' : 'app',
      upgradeStrategy,
    });
  }

  return items;
}

export async function scanWingetUpgrades() {
  const res = await runExe(
    'winget',
    ['upgrade', '--accept-source-agreements', '--disable-interactivity'],
    { timeoutMs: 45000 }
  );

  const errText = `${res.stderr || ''} ${res.stdout || ''}`.toLowerCase();
  if (
    !res.ok &&
    (errText.includes('enoent') ||
      errText.includes('not recognized') ||
      errText.includes('cannot find the file'))
  ) {
    return {
      ok: true,
      wingetAvailable: false,
      installUrl: 'https://apps.microsoft.com/detail/9NBLGGH4NNS1',
      scannedAt: new Date().toISOString(),
      upgrades: [],
    };
  }

  // winget returns non-zero in some cases even with valid output; parse stdout if present
  const items = parseWingetUpgradeOutput(res.stdout);
  if (!res.ok && items.length === 0 && !res.stdout.includes('No installed package found')) {
    return {
      ok: false,
      wingetAvailable: true,
      error: res.stderr || res.stdout || 'winget upgrade scan failed.',
      upgrades: [],
    };
  }

  return {
    ok: true,
    wingetAvailable: true,
    scannedAt: new Date().toISOString(),
    upgrades: items,
  };
}

function explainWingetFailure(packageId, exitCode, rawOutput) {
  const lower = String(rawOutput || '').toLowerCase();
  if (exitCode === 2316632206 || lower.includes('install technology is different')) {
    if (packageId === 'Microsoft.Edge') {
      return "Microsoft Edge uses Windows' built-in EdgeUpdate rather than Winget's MSI installer. Open edge://settings/help inside Edge to update cleanly.";
    }
    return `Winget cannot upgrade "${packageId}" in-place because the installed copy uses a different installer type (EXE vs MSI). Uninstall it first, then install the latest version.`;
  }
  if (exitCode === 2316632107 || lower.includes('no applicable upgrade found')) {
    return `"${packageId}" cannot be upgraded in-place by Winget (often a side-by-side SDK like Vulkan). Use "Install Latest" to install the new version alongside it, or uninstall the older version first.`;
  }
  const lines = String(rawOutput || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !/^[\\|/\-\s█▒]+$/.test(l));
  const summary = lines.slice(-2).join(' ');
  return summary || `Winget command exited with code ${exitCode}.`;
}

export async function runWingetUpgrade(packageId) {
  const cleanId = String(packageId || '').trim();
  if (!WINGET_ID_REGEX.test(cleanId)) {
    return { ok: false, error: 'Invalid Winget package ID format.' };
  }

  const res = await runExe(
    'winget',
    [
      'upgrade',
      '--id',
      cleanId,
      '--exact',
      '--accept-package-agreements',
      '--accept-source-agreements',
      '--disable-interactivity',
    ],
    { timeoutMs: 180000 }
  );

  const output = (res.stdout || res.stderr || '').trim();
  const error = res.ok ? null : explainWingetFailure(cleanId, res.exitCode, output);

  await appendAuditEntry({
    category: 'drivers',
    action: 'winget-upgrade',
    target: cleanId,
    summary: res.ok
      ? `Upgraded package "${cleanId}" via official Winget repository`
      : `Attempted Winget upgrade for "${cleanId}" (exit ${res.exitCode})`,
    status: res.ok ? 'applied' : 'failed',
    reversible: false,
    details: output.slice(-800),
  });

  return {
    ok: res.ok,
    packageId: cleanId,
    exitCode: res.exitCode,
    error,
    output,
  };
}

export async function runWingetInstall(packageId) {
  const cleanId = String(packageId || '').trim();
  if (!WINGET_ID_REGEX.test(cleanId)) {
    return { ok: false, error: 'Invalid Winget package ID format.' };
  }

  const res = await runExe(
    'winget',
    [
      'install',
      '--id',
      cleanId,
      '--exact',
      '--force',
      '--accept-package-agreements',
      '--accept-source-agreements',
      '--disable-interactivity',
    ],
    { timeoutMs: 240000 }
  );

  const output = (res.stdout || res.stderr || '').trim();
  const error = res.ok ? null : explainWingetFailure(cleanId, res.exitCode, output);

  await appendAuditEntry({
    category: 'drivers',
    action: 'winget-install',
    target: cleanId,
    summary: res.ok
      ? `Installed latest "${cleanId}" via official Winget repository`
      : `Attempted Winget install for "${cleanId}" (exit ${res.exitCode})`,
    status: res.ok ? 'applied' : 'failed',
    reversible: false,
    details: output.slice(-800),
  });

  return {
    ok: res.ok,
    packageId: cleanId,
    exitCode: res.exitCode,
    error,
    output,
  };
}

export async function runWingetUninstall(packageId) {
  const cleanId = String(packageId || '').trim();
  if (!WINGET_ID_REGEX.test(cleanId)) {
    return { ok: false, error: 'Invalid Winget package ID format.' };
  }
  if (cleanId === 'Microsoft.Edge') {
    return {
      ok: false,
      error: 'Refused: Microsoft Edge is an OS-integrated browser and should not be uninstalled via RigPulse.',
    };
  }

  const res = await runExe(
    'winget',
    [
      'uninstall',
      '--id',
      cleanId,
      '--exact',
      '--silent',
      '--accept-source-agreements',
      '--disable-interactivity',
    ],
    { timeoutMs: 180000 }
  );

  const output = (res.stdout || res.stderr || '').trim();
  const error = res.ok ? null : explainWingetFailure(cleanId, res.exitCode, output);

  await appendAuditEntry({
    category: 'drivers',
    action: 'winget-uninstall',
    target: cleanId,
    summary: res.ok
      ? `Uninstalled package "${cleanId}" via Winget`
      : `Attempted Winget uninstall for "${cleanId}" (exit ${res.exitCode})`,
    status: res.ok ? 'applied' : 'failed',
    reversible: false,
    details: output.slice(-800),
  });

  return {
    ok: res.ok,
    packageId: cleanId,
    exitCode: res.exitCode,
    error,
    output,
  };
}
