import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { checkIsAdminStrict, runExe, runPowerShellJson, windowsProgram } from './ps.mjs';
import { getPersonalFeaturesBlock } from './account-context.mjs';
import { describeDeviceProblem } from './device-problems.mjs';
import {
  appendAuditEntry,
  assertNotReparsePoint,
  ensureProtectedAdminDir,
} from './audit-store.mjs';
import { listJobs, startJob } from './jobs.mjs';
import { runWinget } from './winget.mjs';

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
  if (/\bnvidia\b/i.test(combinedText)) {
    links.push({
      vendor: 'NVIDIA',
      category: 'GPU',
      label: 'Official NVIDIA GeForce / Studio Drivers',
      url: 'https://www.nvidia.com/en-us/drivers/',
    });
  }
  if (/\b(?:amd|radeon)\b/i.test(combinedText)) {
    links.push({
      vendor: 'AMD',
      category: 'GPU / Chipset',
      label: 'Official AMD Radeon & Chipset Support',
      url: 'https://www.amd.com/en/support/download/drivers.html',
    });
  }
  if (/\bintel\b/i.test(combinedText)) {
    links.push({
      vendor: 'Intel',
      category: 'CPU / Wi-Fi / GPU',
      label: 'Intel Driver & Support Assistant (Official)',
      url: 'https://www.intel.com/content/www/us/en/support/detect.html',
    });
  }
  if (/\brealtek\b/i.test(combinedText)) {
    links.push({
      vendor: 'Realtek',
      category: 'Audio / Ethernet',
      label: 'Realtek Official Downloads',
      url: 'https://www.realtek.com/Download/Index?cate_id=193',
    });
  }
  return links;
}

function driverKey({ infName, version }) {
  return `${infName}|${version}`.toLowerCase();
}

let driverInventoryInFlight = null;

export async function getDriverInventory() {
  if (driverInventoryInFlight) return driverInventoryInFlight;
  const run = getDriverInventoryImpl();
  driverInventoryInFlight = run;
  try {
    return await run;
  } finally {
    if (driverInventoryInFlight === run) driverInventoryInFlight = null;
  }
}

async function getDriverInventoryImpl() {
  // DriverDate can't be trusted: Windows reads "3-9-2026" (9 March) in the PC's own date format, which makes it
  // 3 September with British settings, and it is a day early west of Greenwich. The registry has a number instead.
  const script = `
    $signed = @(Get-CimInstance Win32_PnPSignedDriver -ErrorAction SilentlyContinue |
      Where-Object { $_.DeviceName -and $_.DeviceClass } |
      ForEach-Object {
        [PSCustomObject]@{
          deviceName = $_.DeviceName
          deviceClass = $_.DeviceClass
          manufacturer = $_.Manufacturer
          provider = $_.DriverProviderName
          version = $_.DriverVersion
          infName = $_.InfName
          isSigned = [bool]$_.IsSigned
          deviceId = $_.DeviceID
        }
      })

    $dates = @(Get-ChildItem 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class' -ErrorAction SilentlyContinue |
      Get-ChildItem -ErrorAction SilentlyContinue |
      ForEach-Object {
        try {
          $fileTime = $_.GetValue('DriverDateData')
          if ($fileTime -is [byte[]] -and $fileTime.Length -eq 8) {
            $ticks = [BitConverter]::ToInt64($fileTime, 0)
            if ($ticks -gt 0) {
              [PSCustomObject]@{
                infName = $_.GetValue('InfPath')
                version = $_.GetValue('DriverVersion')
                date = [DateTime]::FromFileTimeUtc($ticks).ToString('yyyy-MM-dd', [Globalization.CultureInfo]::InvariantCulture)
              }
            }
          }
        } catch {}
      })

    $problems = $null
    try {
      $problems = @(Get-CimInstance Win32_PnPEntity -Filter "ConfigManagerErrorCode != 0" -Property Name,PNPDeviceID,ConfigManagerErrorCode,Status -ErrorAction Stop |
        ForEach-Object {
          [PSCustomObject]@{
            deviceName = $_.Name
            deviceId = $_.PNPDeviceID
            errorCode = [int]$_.ConfigManagerErrorCode
            status = $_.Status
          }
        })
    } catch {}

    [PSCustomObject]@{
      drivers = $signed
      dates = $dates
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
  const problems = [].concat(res.data.problems ?? []).map((p) => ({
    ...p,
    deviceName: String(p.deviceName || '').trim() || 'Unknown device',
    ...describeDeviceProblem(p.errorCode),
  }));
  const problemById = new Map(
    problems
      .filter((p) => p?.deviceId)
      .map((p) => [String(p.deviceId).toUpperCase(), p])
  );

  const dates = new Map([].concat(res.data.dates ?? []).map((d) => [driverKey(d), d.date]));

  // Deduplicate by deviceClass + deviceName + version while preserving any instance's problem status
  const seen = new Map();
  const enriched = [];

  for (const d of rawDrivers) {
    const upperClass = String(d.deviceClass || '').toUpperCase();
    if (!RELEVANT_CLASSES.has(upperClass)) continue;
    const key = `${upperClass}|${d.deviceName}|${d.version}`;
    const prob = problemById.get(String(d.deviceId || '').toUpperCase()) || null;
    const hasProblem = Boolean(prob);
    const problemCode = prob ? prob.errorCode : null;

    if (seen.has(key)) {
      const existing = seen.get(key);
      if (hasProblem && !existing.hasProblem) {
        existing.hasProblem = true;
        existing.problemCode = problemCode;
        existing.health = 'error';
      }
      if (!d.isSigned && existing.isSigned) {
        existing.isSigned = false;
        if (!existing.hasProblem) existing.health = 'unsigned';
      }
      continue;
    }

    const date = dates.get(driverKey(d)) ?? null;
    const ageDays = computeAgeDays(date);
    const isMicrosoftInbox =
      String(d.provider || '').toLowerCase() === 'microsoft' &&
      (date === '2006-06-21' || String(d.version || '').startsWith('10.0.'));

    // GPU drivers age after half a year; stable NIC/Audio drivers after 2 years; OS inbox drivers never false-flag
    const isAging =
      !isMicrosoftInbox &&
      ageDays !== null &&
      ((upperClass === 'DISPLAY' && ageDays > 180) ||
        ((upperClass === 'NET' || upperClass === 'MEDIA') && ageDays > 730));

    let health = 'healthy';
    if (hasProblem) health = 'error';
    else if (!d.isSigned) health = 'unsigned';
    else if (isAging) health = 'aging';

    const row = {
      ...d,
      date,
      ageDays,
      hasProblem,
      problemCode,
      isMicrosoftInbox,
      health,
    };
    seen.set(key, row);
    enriched.push(row);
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
    // Null when Windows would not say which devices have errors. That is not the same as none.
    errors: res.data.problems ? problems.length : null,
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
  let isAdmin = false;
  try {
    isAdmin = await checkIsAdminStrict();
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Unable to verify Administrator privileges for driver backup.',
    };
  }
  if (!isAdmin) {
    return {
      ok: false,
      error: 'Exporting installed third-party drivers via pnputil requires Administrator privileges.',
    };
  }
  if (listJobs().some((job) => job.kind === 'driver-backup')) {
    return { ok: false, status: 409, error: 'A driver backup is already running.' };
  }

  const job = startJob({
    kind: 'driver-backup',
    title: 'Backing up drivers',
    stopNote: 'The unfinished backup will be deleted. Your drivers stay as they are.',
  });
  if (!job.ok) return job;
  try {
    return await exportThirdPartyDrivers(job.signal);
  } finally {
    job.finish();
  }
}

async function exportThirdPartyDrivers(signal) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const suffix = crypto.randomBytes(3).toString('hex');
  const backupRoot = await ensureProtectedAdminDir('driver-backups');
  await assertNotReparsePoint(backupRoot);
  const backupDir = path.join(backupRoot, `drivers-${stamp}-${suffix}`);
  await assertNotReparsePoint(backupDir);
  await fs.mkdir(backupDir);

  const res = await runExe(
    windowsProgram('System32', 'pnputil.exe'),
    ['/export-driver', '*', backupDir],
    { timeoutMs: null, signal }
  );
  const exportOk = res.ok || (!res.stopped && res.exitCode === 3010);
  if (!exportOk) {
    const safeToRemove = await assertNotReparsePoint(backupDir).then(
      () => true,
      () => false
    );
    if (safeToRemove) {
      await fs.rm(backupDir, { recursive: true, force: true }).catch(() => {});
    }
    return {
      ok: false,
      error: res.stopped
        ? 'The driver backup was stopped before it finished.'
        : res.stderr || res.stdout || 'pnputil export failed.',
    };
  }

  const exportedFolders = await fs.readdir(backupDir).catch(() => []);
  const rebootSuffix = res.exitCode === 3010 ? ' (Windows reboot pending)' : '';
  await appendAuditEntry({
    category: 'drivers',
    action: 'backup-drivers',
    target: backupDir,
    summary: `Exported ${exportedFolders.length} third-party driver packages to ${backupDir}${rebootSuffix}`,
    after: { backupDir, count: exportedFolders.length, exitCode: res.exitCode },
    reversible: false,
  });

  return {
    ok: true,
    backupDir,
    count: exportedFolders.length,
    output: res.stdout.trim(),
  };
}

function normalizeDateString(val) {
  return typeof val === 'string' && val.trim() ? val.trim() : null;
}

let wuaDriversInFlight = null;

export async function scanWindowsUpdateDrivers() {
  if (wuaDriversInFlight) return wuaDriversInFlight;
  const run = scanWindowsUpdateDriversImpl();
  wuaDriversInFlight = run;
  try {
    return await run;
  } finally {
    if (wuaDriversInFlight === run) wuaDriversInFlight = null;
  }
}

async function scanWindowsUpdateDriversImpl() {
  const script = `
    $ErrorActionPreference = 'Stop'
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
        versionDate = (Format-IsoDate $u.DriverVerDate)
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

  const res = await runPowerShellJson(script, { timeoutMs: 90_000 });
  if (!res.ok) {
    return {
      ok: false,
      error: res.error || 'Windows Update driver scan failed or timed out.',
      updates: [],
    };
  }

  const rawUpdates = Array.isArray(res.data?.updates)
    ? res.data.updates
    : res.data?.updates
      ? [res.data.updates]
      : [];
  const updates = rawUpdates
    .filter((u) => u && typeof u === 'object' && !Array.isArray(u))
    .map((u) => ({
      ...u,
      versionDate: normalizeDateString(u.versionDate),
    }));

  return {
    ok: true,
    scannedAt: new Date().toISOString(),
    updates,
  };
}

const KNOWN_WINGET_SOURCES_RE = /^(?:winget|msstore)$/i;

function charDisplayWidth(codePoint) {
  if (
    (codePoint >= 0x1100 && codePoint <= 0x115f) ||
    codePoint === 0x2329 ||
    codePoint === 0x232a ||
    (codePoint >= 0x2e80 && codePoint <= 0xa4cf && codePoint !== 0x303f) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7a3) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0xfe10 && codePoint <= 0xfe19) ||
    (codePoint >= 0xfe30 && codePoint <= 0xfe6f) ||
    (codePoint >= 0xff00 && codePoint <= 0xff60) ||
    (codePoint >= 0xffe0 && codePoint <= 0xffe6) ||
    (codePoint >= 0x20000 && codePoint <= 0x3fffd)
  ) {
    return 2;
  }
  return 1;
}

function displayWidthOf(str, uptoIndex = str.length) {
  let width = 0;
  for (let i = 0; i < uptoIndex && i < str.length; ) {
    const cp = str.codePointAt(i);
    width += charDisplayWidth(cp);
    i += cp > 0xffff ? 2 : 1;
  }
  return width;
}

function sliceByDisplayWidth(str, startCol, endCol = Infinity) {
  let col = 0;
  let out = '';
  for (let i = 0; i < str.length; ) {
    const cp = str.codePointAt(i);
    const step = cp > 0xffff ? 2 : 1;
    const w = charDisplayWidth(cp);
    if (col >= endCol) break;
    if (col + w > startCol) {
      out += str.slice(i, i + step);
    }
    col += w;
    i += step;
  }
  return out;
}

function findWordBoundaryPos(str, word, startIndex = 0) {
  const safeStart = Math.max(0, startIndex);
  const match = str.slice(safeStart).match(new RegExp(`\\b${word}\\b`));
  return match ? safeStart + match.index : -1;
}

function inferSrcColFromLastCol(header, multiSpaceCols, rawLines, sepIdx, availCol) {
  const lastCol = multiSpaceCols[3][0];
  const splitLast = lastCol.match(/^(.+) (\S+)$/);
  if (!splitLast) return -1;
  const candidateSrcIdx = multiSpaceCols[3].index + splitLast[1].length + 1;
  const candidateSrcCol = displayWidthOf(header, candidateSrcIdx);
  if (candidateSrcCol <= availCol) return -1;
  let matchedRows = 0;
  for (let i = sepIdx + 1; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      if (matchedRows > 0) break;
      continue;
    }
    if (/^-{10,}$/.test(trimmed)) break;
    if (/^\d+\s+upgrades?\s+available/i.test(trimmed) || /^The following packages/i.test(trimmed)) {
      break;
    }
    const lineWidth = displayWidthOf(line);
    if (/^\d+\s+[\p{L}]+\s+/u.test(trimmed) && lineWidth < availCol) break;
    if (lineWidth < availCol && matchedRows > 0) break;
    if (lineWidth <= candidateSrcCol) return -1;
    const availPart = sliceByDisplayWidth(line, availCol, candidateSrcCol);
    const srcPart = sliceByDisplayWidth(line, candidateSrcCol).trim();
    if (
      availPart.trim().length > 0 &&
      /\s$/.test(availPart) &&
      KNOWN_WINGET_SOURCES_RE.test(srcPart)
    ) {
      matchedRows += 1;
      continue;
    }
    return -1;
  }
  return matchedRows > 0 ? candidateSrcCol : -1;
}

/**
 * Parses `winget upgrade` fixed-width table output cleanly across Windows locales.
 */
export function parseWingetUpgradeOutput(stdout) {
  return readWingetUpgradeTable(stdout).items;
}

/**
 * winget only prints a table when there are updates, so a table without readable rows is never "no updates".
 */
function readWingetUpgradeTable(stdout) {
  const rawLines = String(stdout || '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .split('\n')
    .map((l) => l.trimEnd());

  const items = [];
  let unreadableCount = 0;
  const sepIdx = rawLines.findIndex((l) => /^-{10,}$/.test(l.trim()));
  if (sepIdx < 0) return { hasTable: false, items, unreadableCount };

  let headerIdx = sepIdx - 1;
  while (headerIdx >= 0 && !rawLines[headerIdx].trim()) headerIdx -= 1;
  if (headerIdx < 0) return { hasTable: true, items, unreadableCount };
  const header = rawLines[headerIdx];

  const namePos = findWordBoundaryPos(header, 'Name', 0);
  let idPos = namePos >= 0 ? findWordBoundaryPos(header, 'Id', namePos + 4) : findWordBoundaryPos(header, 'Id', 0);
  let verPos = idPos >= 0 ? findWordBoundaryPos(header, 'Version', idPos + 2) : findWordBoundaryPos(header, 'Version', 0);
  let availPos = verPos >= 0 ? findWordBoundaryPos(header, 'Available', verPos + 7) : findWordBoundaryPos(header, 'Available', 0);
  let srcPos = availPos >= 0 ? findWordBoundaryPos(header, 'Source', availPos + 9) : findWordBoundaryPos(header, 'Source', 0);

  const englishOrderOk =
    namePos >= 0 &&
    idPos > namePos &&
    verPos > idPos &&
    availPos > verPos &&
    (srcPos < 0 || srcPos > availPos);

  let idCol = idPos >= 0 ? displayWidthOf(header, idPos) : -1;
  let verCol = verPos >= 0 ? displayWidthOf(header, verPos) : -1;
  let availCol = availPos >= 0 ? displayWidthOf(header, availPos) : -1;
  let srcCol = srcPos >= 0 ? displayWidthOf(header, srcPos) : -1;

  // Fallback for non-English Windows locales: split on 2+ spaces first so multi-word
  // column names (e.g. "Nome do   Id   Versão   Disponível") keep exact column boundaries.
  if (!englishOrderOk) {
    if (
      /\bName\b/.test(header) &&
      /\bId\b/.test(header) &&
      /\bVersion\b/.test(header) &&
      /\bAvailable\b/.test(header)
    ) {
      return { hasTable: true, items, unreadableCount };
    }
    const multiSpaceCols = [...header.matchAll(/\S+(?: \S+)*/g)];
    if (multiSpaceCols.length === 5) {
      idCol = displayWidthOf(header, multiSpaceCols[1].index);
      verCol = displayWidthOf(header, multiSpaceCols[2].index);
      availCol = displayWidthOf(header, multiSpaceCols[3].index);
      srcCol = displayWidthOf(header, multiSpaceCols[4].index);
    } else if (multiSpaceCols.length === 4) {
      idCol = displayWidthOf(header, multiSpaceCols[1].index);
      verCol = displayWidthOf(header, multiSpaceCols[2].index);
      availCol = displayWidthOf(header, multiSpaceCols[3].index);
      srcCol = inferSrcColFromLastCol(header, multiSpaceCols, rawLines, sepIdx, availCol);
      if (srcCol < 0) {
        const splitVer = multiSpaceCols[2][0].match(/^(\S+) (.+)$/);
        if (splitVer) {
          const candAvailCol = displayWidthOf(header, multiSpaceCols[2].index + splitVer[1].length + 1);
          const candSrcCol = displayWidthOf(header, multiSpaceCols[3].index);
          let matched = 0;
          let ok = true;
          for (let j = sepIdx + 1; j < rawLines.length; j += 1) {
            const row = rawLines[j];
            const t = row.trim();
            if (!t) {
              if (matched > 0) break;
              continue;
            }
            if (/^-{10,}$/.test(t)) break;
            if (displayWidthOf(row) <= candSrcCol) {
              if (matched > 0) break;
              ok = false;
              break;
            }
            const aPart = sliceByDisplayWidth(row, candAvailCol, candSrcCol);
            const sPart = sliceByDisplayWidth(row, candSrcCol).trim();
            if (aPart.trim().length > 0 && KNOWN_WINGET_SOURCES_RE.test(sPart)) {
              matched += 1;
              continue;
            }
            ok = false;
            break;
          }
          if (ok && matched > 0) {
            availCol = candAvailCol;
            srcCol = candSrcCol;
          }
        }
      }
    } else if (multiSpaceCols.length < 4) {
      const singleCols = [...header.matchAll(/\S+/g)];
      if (singleCols.length >= 4 && singleCols.length <= 5) {
        idCol = displayWidthOf(header, singleCols[1].index);
        verCol = displayWidthOf(header, singleCols[2].index);
        availCol = displayWidthOf(header, singleCols[3].index);
        srcCol = singleCols.length === 5 ? displayWidthOf(header, singleCols[4].index) : -1;
      }
    }
  }

  if (idCol <= 0 || verCol <= idCol || availCol <= verCol) {
    return { hasTable: true, items, unreadableCount };
  }

  const headerTrimmed = header.trim();
  for (let i = sepIdx + 1; i < rawLines.length; i += 1) {
    const line = rawLines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      if (items.length > 0) break;
      continue;
    }
    if (/^-{10,}$/.test(trimmed)) break;
    if (trimmed === headerTrimmed) break;
    let nextNonEmptyIdx = i + 1;
    while (nextNonEmptyIdx < rawLines.length && !rawLines[nextNonEmptyIdx].trim()) {
      nextNonEmptyIdx += 1;
    }
    if (nextNonEmptyIdx < rawLines.length && /^-{10,}$/.test(rawLines[nextNonEmptyIdx].trim())) {
      break;
    }
    const lineWidth = displayWidthOf(line);
    if (/^\d+\s+[\p{L}]+\s+/u.test(trimmed) && lineWidth < availCol) break;
    if (/^\d+\s+upgrades?\s+available/i.test(trimmed)) break;
    if (/^The following packages/i.test(trimmed)) break;
    if (lineWidth < availCol) {
      if (items.length > 0) break;
      continue;
    }

    const name = sliceByDisplayWidth(line, 0, idCol).trim();
    const id = sliceByDisplayWidth(line, idCol, verCol).trim();
    const currentVersion = sliceByDisplayWidth(line, verCol, availCol).trim();
    const availableVersion =
      srcCol > availCol
        ? sliceByDisplayWidth(line, availCol, srcCol).trim()
        : sliceByDisplayWidth(line, availCol).trim();
    const source = srcCol > availCol ? sliceByDisplayWidth(line, srcCol).trim() : 'winget';

    // winget cuts long IDs short with "…", and those can't be used to update the app.
    if (!id || !availableVersion || !WINGET_ID_REGEX.test(id)) {
      unreadableCount += 1;
      continue;
    }

    const lowerId = id.toLowerCase();
    const lowerName = name.toLowerCase();
    const isRuntimeOrHardware =
      lowerId.includes('vcredist') ||
      lowerId.includes('dotnet') ||
      lowerId.includes('directx') ||
      lowerId.includes('vulkan') ||
      lowerId.includes('webview') ||
      lowerId.startsWith('nvidia.') ||
      lowerId.startsWith('amd.') ||
      lowerId.startsWith('intel.') ||
      lowerId.startsWith('python.') ||
      lowerId.startsWith('openjs.nodejs') ||
      lowerId.startsWith('git.') ||
      /\b(?:visual c\+\+|directx|vulkan|nvidia|radeon|intel|python|node\.js|webview2)(?!\w)/i.test(lowerName);

    const upgradeStrategy =
      lowerId === 'microsoft.edge'
        ? 'self-updated'
        : lowerId === 'khronosgroup.vulkansdk'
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

  return { hasTable: true, items, unreadableCount };
}

// How winget exits when it could check: normally, "nothing installed that it knows", and "nothing newer".
const WINGET_CHECKED_CODES = new Set([0, 0x8a150014, 0x8a15002b]);
const WINGET_PROGRESS_RE =
  /^[\s\\|/\-\u2580-\u259f]*(?:[\d.,]+\s*(?:%|[KMGT]?B)(?:\s*\/\s*[\d.,]+\s*[KMGT]?B)?)?$/i;

/**
 * Turns winget's answer into a list of updates, or into an error when it is not clear what the answer was.
 * Without a connection winget can end with the same code and sentence as when it finds nothing, and only
 * warns about it first. So "no updates" takes exactly one sentence, in any language, and no table.
 */
export function readWingetUpgradeAnswer(res) {
  if (res.notStarted) return { ok: false, error: res.stderr };
  if (res.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
    return { ok: false, error: res.stderr || 'Winget sent more text than RigPulse can read.' };
  }
  const { hasTable, items, unreadableCount } = readWingetUpgradeTable(res.stdout);
  const upgrades = items.filter((item) => !item.source || item.source.toLowerCase() === 'winget');
  if (upgrades.length > 0) {
    return { ok: true, upgrades, unreadableCount: unreadableCount + items.length - upgrades.length };
  }
  if (hasTable) {
    return {
      ok: false,
      error:
        'Winget, the Microsoft app updater, found updates, but RigPulse could not read its list. To see them, open PowerShell from the Start menu and type "winget upgrade".',
    };
  }

  // Ignore winget's skip-count footer (which always names --include-unknown or --include-pinned in every language),
  // while keeping HTTP/WinInet error lines that contain decimal error codes.
  const sentences = String(res.stdout || '')
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => !WINGET_PROGRESS_RE.test(line))
    .filter((line) => !/--include-(?:unknown|pinned)\b/i.test(line));
  if (sentences.length === 1 && WINGET_CHECKED_CODES.has(Number(res.exitCode) >>> 0)) {
    return { ok: true, upgrades: [], unreadableCount: 0 };
  }
  const said = sentences.map((line) => `"${line}"`).join(' ').slice(0, 300);
  return {
    ok: false,
    error: `Winget, the Microsoft app updater, gave no clear answer, so RigPulse can't say whether your apps are up to date. Check your internet connection and try again.${said ? ` Winget said: ${said}` : ''}`,
  };
}

/**
 * Apps can be installed for one person or for everyone on the PC. While personal features are blocked,
 * that one person would be the wrong one, so winget only gets to see apps installed for everyone.
 */
async function getWingetScopeArgs() {
  return (await getPersonalFeaturesBlock()) ? ['--scope', 'machine'] : [];
}

let activeWingetJob = null;

export function getActiveWingetJob() {
  return activeWingetJob ? { ...activeWingetJob } : null;
}

/**
 * Winget handles one package at a time, so a second request is refused. There is no time limit: a big
 * app can take an hour to download and install, and cutting an installer off can leave a broken app.
 */
function startWingetJob(action, packageId, { title, stopNote }) {
  if (activeWingetJob) {
    return {
      ok: false,
      status: 409,
      error: `Another Winget ${activeWingetJob.action} ("${activeWingetJob.packageId}") is already running.`,
    };
  }
  const job = startJob({ kind: 'winget', title, stopNote });
  if (!job.ok) return job;
  activeWingetJob = { action, packageId, startedAt: new Date().toISOString() };
  return {
    ...job,
    finish() {
      activeWingetJob = null;
      job.finish();
    },
  };
}

let wingetScanInFlight = null;

export async function scanWingetUpgrades() {
  if (wingetScanInFlight) return wingetScanInFlight;
  const run = scanWingetUpgradesImpl();
  wingetScanInFlight = run;
  try {
    return await run;
  } finally {
    if (wingetScanInFlight === run) wingetScanInFlight = null;
  }
}

async function scanWingetUpgradesImpl() {
  const scopeArgs = await getWingetScopeArgs();
  const res = await runWinget(
    ['upgrade', '--source', 'winget', ...scopeArgs, '--accept-source-agreements', '--disable-interactivity'],
    { timeoutMs: 45000 }
  );

  const errText = `${res.stderr || ''} ${res.stdout || ''}`.toLowerCase();
  if (
    !res.ok &&
    (res.code === 'ENOENT' ||
      errText.includes('spawn winget enoent') ||
      errText.includes('is not recognized as an internal or external command'))
  ) {
    if (scopeArgs.length > 0) {
      return {
        ok: false,
        status: 403,
        error:
          "App updates can't be checked here. Windows sets up its app installer (winget) separately for each account, and it is missing for the account DGC_RigPulse is running as.",
      };
    }
    return {
      ok: true,
      wingetAvailable: false,
      installUrl: 'https://apps.microsoft.com/detail/9NBLGGH4NNS1',
      scannedAt: new Date().toISOString(),
      upgrades: [],
      runningJob: getActiveWingetJob(),
    };
  }

  return {
    wingetAvailable: true,
    scannedAt: new Date().toISOString(),
    runningJob: getActiveWingetJob(),
    ...readWingetUpgradeAnswer(res),
  };
}

function explainWingetFailure(packageId, { exitCode, stopped }, rawOutput) {
  if (stopped) return `Stopped before "${packageId}" was finished.`;
  const lower = String(rawOutput || '').toLowerCase();
  const unsignedCode = Number.isFinite(Number(exitCode)) ? Number(exitCode) >>> 0 : 0;

  if (
    unsignedCode === 0x8a15008e ||
    exitCode === 2316632206 ||
    exitCode === -1978335090 ||
    lower.includes('0x8a15008e') ||
    lower.includes('install technology is different')
  ) {
    if (String(packageId || '').toLowerCase() === 'microsoft.edge') {
      return "Microsoft Edge uses Windows' built-in EdgeUpdate rather than Winget's MSI installer. Open edge://settings/help inside Edge to update cleanly.";
    }
    return `Winget cannot upgrade "${packageId}" in-place because the installed copy uses a different installer type (EXE vs MSI). Uninstall it first, then install the latest version.`;
  }
  if (
    unsignedCode === 0x8a15002b ||
    exitCode === 2316632107 ||
    exitCode === -1978335189 ||
    lower.includes('0x8a15002b') ||
    lower.includes('no applicable upgrade found')
  ) {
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
  const job = startWingetJob('upgrade', cleanId, {
    title: `Updating ${cleanId}`,
    stopNote: `"${cleanId}" may be left half updated. If it stops working, install it again.`,
  });
  if (!job.ok) return job;
  try {
    const res = await runWinget(
      [
        'upgrade',
        '--id',
        cleanId,
        '--exact',
        '--source',
        'winget',
        ...(await getWingetScopeArgs()),
        '--silent',
        '--accept-package-agreements',
        '--accept-source-agreements',
        '--disable-interactivity',
      ],
      { timeoutMs: null, signal: job.signal }
    );

    const output = [res.stdout, res.stderr].filter((s) => s && s.trim()).join('\n').trim();
    const error = res.ok ? null : explainWingetFailure(cleanId, res, output);

    await appendAuditEntry({
      category: 'drivers',
      action: 'winget-upgrade',
      target: cleanId,
      summary: res.ok
        ? `Upgraded package "${cleanId}" via official Winget repository`
        : `Attempted Winget upgrade for "${cleanId}" (${res.stopped ? 'stopped before it finished' : `exit ${res.exitCode}`})`,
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
  } finally {
    job.finish();
  }
}

export async function runWingetInstall(packageId) {
  const cleanId = String(packageId || '').trim();
  if (!WINGET_ID_REGEX.test(cleanId)) {
    return { ok: false, error: 'Invalid Winget package ID format.' };
  }
  const job = startWingetJob('install', cleanId, {
    title: `Installing ${cleanId}`,
    stopNote: `"${cleanId}" may be left partly installed. If it does not work, install it again.`,
  });
  if (!job.ok) return job;
  try {
    const res = await runWinget(
      [
        'install',
        '--id',
        cleanId,
        '--exact',
        '--source',
        'winget',
        ...(await getWingetScopeArgs()),
        '--force',
        '--silent',
        '--accept-package-agreements',
        '--accept-source-agreements',
        '--disable-interactivity',
      ],
      { timeoutMs: null, signal: job.signal }
    );

    const output = [res.stdout, res.stderr].filter((s) => s && s.trim()).join('\n').trim();
    const error = res.ok ? null : explainWingetFailure(cleanId, res, output);

    await appendAuditEntry({
      category: 'drivers',
      action: 'winget-install',
      target: cleanId,
      summary: res.ok
        ? `Installed latest "${cleanId}" via official Winget repository`
        : `Attempted Winget install for "${cleanId}" (${res.stopped ? 'stopped before it finished' : `exit ${res.exitCode}`})`,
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
  } finally {
    job.finish();
  }
}

const PROTECTED_UNINSTALL_PREFIXES = [
  'microsoft.vcredist.',
  'microsoft.dotnet.',
  'microsoft.windowsdesktop.',
  'microsoft.edgewebview2runtime',
  'microsoft.vclibs.',
  'microsoft.windowsappruntime.',
  'microsoft.desktopappinstaller',
];

export async function runWingetUninstall(packageId) {
  const cleanId = String(packageId || '').trim();
  if (!WINGET_ID_REGEX.test(cleanId)) {
    return { ok: false, error: 'Invalid Winget package ID format.' };
  }
  const lowerId = cleanId.toLowerCase();
  if (lowerId === 'microsoft.edge') {
    return {
      ok: false,
      error: 'Refused: Microsoft Edge is an OS-integrated browser and should not be uninstalled via DGC_RigPulse.',
    };
  }
  if (PROTECTED_UNINSTALL_PREFIXES.some((prefix) => lowerId.startsWith(prefix))) {
    return {
      ok: false,
      error: `Refused: "${cleanId}" is a critical shared Windows runtime required by installed applications and cannot be uninstalled via DGC_RigPulse.`,
    };
  }
  const job = startWingetJob('uninstall', cleanId, {
    title: `Uninstalling ${cleanId}`,
    stopNote: `"${cleanId}" may be left partly removed. You can uninstall it again afterwards.`,
  });
  if (!job.ok) return job;
  try {
    const res = await runWinget(
      [
        'uninstall',
        '--id',
        cleanId,
        '--exact',
        ...(await getWingetScopeArgs()),
        '--silent',
        '--accept-source-agreements',
        '--disable-interactivity',
      ],
      { timeoutMs: null, signal: job.signal }
    );

    const output = [res.stdout, res.stderr].filter((s) => s && s.trim()).join('\n').trim();
    const error = res.ok ? null : explainWingetFailure(cleanId, res, output);

    await appendAuditEntry({
      category: 'drivers',
      action: 'winget-uninstall',
      target: cleanId,
      summary: res.ok
        ? `Uninstalled package "${cleanId}" via Winget`
        : `Attempted Winget uninstall for "${cleanId}" (${res.stopped ? 'stopped before it finished' : `exit ${res.exitCode}`})`,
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
  } finally {
    job.finish();
  }
}
