import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { explainNoAnswer, runPowerShellJson, windowsProgram } from './ps.mjs';
import { getPersonalFeaturesBlock } from './account-context.mjs';
import {
  resolveSafeLocalAppData,
  resolveSafeSystemRoot,
  stripWindowsExtendedPrefix,
} from './cleaner.mjs';

const realpathNative = promisify(fsSync.realpath.native);
const FS_CONCURRENCY = 24;
const CONTROL_CHAR_RE = /[\x00-\x1f]/;
const WILDCARD_RE = /[*?<>|"]/;

/**
 * Validates and normalizes a local Windows filesystem path for read-only
 * storage inspection. Strictly rejects UNC paths, Win32 device namespaces,
 * NT object paths, drive-relative paths, control characters, and wildcards.
 */
export function validateLocalStoragePath(rawPath) {
  if (typeof rawPath !== 'string') {
    return { ok: false, error: 'Storage path must be a string.' };
  }
  const trimmed = rawPath.trim();
  if (!trimmed) {
    return { ok: false, error: 'Storage path is required.' };
  }
  if (CONTROL_CHAR_RE.test(trimmed) || WILDCARD_RE.test(trimmed)) {
    return { ok: false, error: 'Storage path contains invalid characters.' };
  }

  // Normalize bare drive letters like "C:" -> "C:\\"
  const driveFixed = /^[a-zA-Z]:$/.test(trimmed) ? `${trimmed}\\` : trimmed;
  const stripped = stripWindowsExtendedPrefix(driveFixed);
  if (!stripped) {
    return { ok: false, error: 'UNC, device, and special Windows paths are not allowed.' };
  }

  if (process.platform === 'win32' && !/^[a-zA-Z]:\\/.test(stripped)) {
    return { ok: false, error: 'Path must be an absolute local Windows drive path (e.g. C:\\).' };
  }

  if (!path.isAbsolute(stripped)) {
    return { ok: false, error: 'Path must be absolute.' };
  }

  const resolved = path.resolve(stripped);
  if (process.platform === 'win32' && !/^[a-zA-Z]:\\/.test(resolved)) {
    return { ok: false, error: 'Resolved path is outside local drives.' };
  }

  // Normalize drive letter to uppercase for consistent breadcrumbs & comparisons
  const normalized =
    process.platform === 'win32' && /^[a-z]:\\/.test(resolved)
      ? resolved[0].toUpperCase() + resolved.slice(1)
      : resolved;

  return { ok: true, path: normalized };
}

export function getParentStoragePath(resolvedPath) {
  const parsed = path.parse(resolvedPath);
  const rootNorm = parsed.root.toLowerCase();
  if (resolvedPath.toLowerCase() === rootNorm) {
    return null;
  }
  const parent = path.dirname(resolvedPath);
  return parent && parent.toLowerCase() !== resolvedPath.toLowerCase() ? parent : null;
}

async function runWithConcurrency(items, limit, worker, shouldStop) {
  if (items.length === 0) return;
  let index = 0;
  const workerCount = Math.min(limit, items.length);
  const runners = Array.from({ length: workerCount }, async () => {
    while (index < items.length) {
      if (shouldStop?.()) return;
      const current = index++;
      await worker(items[current]);
    }
  });
  await Promise.all(runners);
}

function insertLargestFile(list, candidate, maxCount) {
  if (candidate.bytes <= 0) return;
  if (list.length >= maxCount && candidate.bytes <= list[list.length - 1].bytes) {
    return;
  }
  let pos = list.length;
  while (pos > 0 && candidate.bytes > list[pos - 1].bytes) {
    pos -= 1;
  }
  list.splice(pos, 0, candidate);
  if (list.length > maxCount) {
    list.length = maxCount;
  }
}

async function safeLstatRegular(targetPath) {
  try {
    const st = await fs.lstat(targetPath);
    if (st.isSymbolicLink()) return null;
    return st;
  } catch {
    return null;
  }
}

async function detectWslVhdxHogs(localAppData) {
  const hogs = [];
  const fixedCandidates = [
    {
      id: 'docker-wsl-disk',
      label: 'Docker Desktop WSL Disk',
      path: path.join(localAppData, 'Docker', 'wsl', 'disk', 'docker_data.vhdx'),
      note: 'Virtual disk image for Docker Desktop containers & images',
    },
    {
      id: 'docker-wsl-data',
      label: 'Docker Desktop WSL Data',
      path: path.join(localAppData, 'Docker', 'wsl', 'data', 'ext4.vhdx'),
      note: 'Legacy Docker Desktop WSL2 virtual disk image',
    },
  ];

  for (const item of fixedCandidates) {
    const st = await safeLstatRegular(item.path);
    if (st && st.isFile() && st.size > 0) {
      hogs.push({
        id: item.id,
        label: item.label,
        path: item.path,
        bytes: st.size,
        kind: 'file',
        note: item.note,
      });
    }
  }

  // Shallow scan %LOCALAPPDATA%\Packages\*\LocalState\ext4.vhdx for WSL2 distros
  const packagesDir = path.join(localAppData, 'Packages');
  const pkgStat = await safeLstatRegular(packagesDir);
  if (pkgStat && pkgStat.isDirectory()) {
    try {
      const entries = await fs.readdir(packagesDir, { withFileTypes: true });
      const candidates = entries
        .filter((e) => !e.isSymbolicLink() && e.isDirectory())
        .map((e) => ({
          pkgName: e.name,
          vhdxPath: path.join(packagesDir, e.name, 'LocalState', 'ext4.vhdx'),
        }));

      await runWithConcurrency(candidates, 16, async ({ pkgName, vhdxPath }) => {
        const st = await safeLstatRegular(vhdxPath);
        if (st && st.isFile() && st.size >= 64 * 1024 * 1024) {
          const shortName = pkgName.split('_')[0] || pkgName;
          hogs.push({
            id: `wsl-${shortName.toLowerCase()}`,
            label: `WSL2 Disk (${shortName})`,
            path: vhdxPath,
            bytes: st.size,
            kind: 'file',
            note: 'WSL2 Linux virtual disk image (ext4.vhdx)',
          });
        }
      });
    } catch {
      // ignore inaccessible Packages folder
    }
  }

  return hogs;
}

const STORAGE_OVERVIEW_CACHE_TTL_MS = 15_000;
const storageOverviewCache = new Map();
const storageOverviewInFlight = new Map();

export async function getStorageOverview({ forceRefresh = false, fresh = false } = {}) {
  // These folders belong to the account this service runs as, so leave them out if that is someone else
  const personalBlocked = Boolean(await getPersonalFeaturesBlock());
  const bypass = Boolean(forceRefresh || fresh);
  if (!bypass) {
    const cached = storageOverviewCache.get(personalBlocked);
    if (cached && cached.expiresAt > Date.now()) {
      return cached.value;
    }
    const inFlight = storageOverviewInFlight.get(personalBlocked);
    if (inFlight) return inFlight;
  }
  const run = getStorageOverviewImpl(personalBlocked);
  storageOverviewInFlight.set(personalBlocked, run);
  try {
    const result = await run;
    if (result?.ok && result.drivesReadable) {
      storageOverviewCache.set(personalBlocked, {
        expiresAt: Date.now() + STORAGE_OVERVIEW_CACHE_TTL_MS,
        value: result,
      });
    }
    return result;
  } finally {
    if (storageOverviewInFlight.get(personalBlocked) === run) {
      storageOverviewInFlight.delete(personalBlocked);
    }
  }
}

async function getStorageOverviewImpl(personalBlocked) {
  const homeDir = os.homedir();
  const localAppData = resolveSafeLocalAppData();
  const systemRoot = resolveSafeSystemRoot();
  const systemDriveRoot = path.parse(systemRoot).root || 'C:\\';

  const driveScript = `
    $drives = @()
    try {
      foreach ($d in [System.IO.DriveInfo]::GetDrives()) {
        if ($d.DriveType -ne [System.IO.DriveType]::Fixed -or -not $d.IsReady) { continue }
        $total = [int64]$d.TotalSize
        $free = [int64]$d.AvailableFreeSpace
        if ($total -le 0) { continue }
        $volLabel = ''
        $fsFormat = ''
        try { $volLabel = [string]$d.VolumeLabel } catch {}
        try { $fsFormat = [string]$d.DriveFormat } catch {}
        $drives += [PSCustomObject]@{
          drive = $d.Name.TrimEnd('\\')
          label = $volLabel
          fileSystem = $fsFormat
          totalBytes = $total
          freeBytes = $free
        }
      }
    } catch {}
    if ($drives.Count -eq 0) {
      try {
        foreach ($d in @(Get-CimInstance Win32_LogicalDisk -Filter "DriveType=3" -ErrorAction Stop)) {
          $total = if ($null -ne $d.Size) { [int64]$d.Size } else { 0 }
          $free = if ($null -ne $d.FreeSpace) { [int64]$d.FreeSpace } else { 0 }
          if ($total -le 0) { continue }
          $drives += [PSCustomObject]@{
            drive = [string]$d.DeviceID
            label = [string]$d.VolumeName
            fileSystem = [string]$d.FileSystem
            totalBytes = $total
            freeBytes = $free
          }
        }
      } catch {}
    }

    # Read hidden kernel-locked root system file sizes via directory enumeration (lstat throws EBUSY on pagefile.sys/hiberfil.sys)
    $sysFiles = @()
    $sysDrive = [System.IO.Path]::GetPathRoot($env:SystemRoot)
    if ($sysDrive) {
      $wanted = @('hiberfil.sys', 'pagefile.sys', 'swapfile.sys')
      try {
        foreach ($f in @(Get-ChildItem -LiteralPath $sysDrive -Force -File -ErrorAction SilentlyContinue)) {
          if ($wanted -contains $f.Name.ToLowerInvariant() -and $f.Length -gt 0) {
            $sysFiles += [PSCustomObject]@{
              name = $f.Name.ToLowerInvariant()
              path = $f.FullName
              bytes = [int64]$f.Length
            }
          }
        }
      } catch {}
    }

    [PSCustomObject]@{
      drives = @($drives | Sort-Object drive)
      sysFiles = @($sysFiles)
    } | ConvertTo-Json -Depth 4 -Compress
  `;

  const shortcutCandidates = [
    { id: 'user-profile', label: 'User Profile', path: homeDir, category: 'user' },
    { id: 'downloads', label: 'Downloads', path: path.join(homeDir, 'Downloads'), category: 'user' },
    { id: 'appdata-local', label: 'AppData\\Local', path: localAppData, category: 'user' },
    {
      id: 'appdata-roaming',
      label: 'AppData\\Roaming',
      path: path.join(homeDir, 'AppData', 'Roaming'),
      category: 'user',
    },
    { id: 'program-files', label: 'Program Files', path: path.join(systemDriveRoot, 'Program Files'), category: 'apps' },
    {
      id: 'program-files-x86',
      label: 'Program Files (x86)',
      path: path.join(systemDriveRoot, 'Program Files (x86)'),
      category: 'apps',
    },
    { id: 'programdata', label: 'ProgramData', path: path.join(systemDriveRoot, 'ProgramData'), category: 'system' },
    { id: 'windows-old', label: 'Windows.old', path: path.join(systemDriveRoot, 'Windows.old'), category: 'system' },
  ].filter((s) => !personalBlocked || s.category !== 'user');

  const systemFileMeta = {
    'hiberfil.sys': {
      id: 'hiberfil',
      label: 'Hibernation File (hiberfil.sys)',
      note: 'Windows uses it for hibernation and Fast Startup',
    },
    'pagefile.sys': {
      id: 'pagefile',
      label: 'Virtual Memory (pagefile.sys)',
      note: 'Windows uses it when the memory is full',
    },
    'swapfile.sys': {
      id: 'swapfile',
      label: 'Paused Store Apps (swapfile.sys)',
      note: 'Windows uses it for Microsoft Store apps that are paused',
    },
  };

  const [driveRes, shortcutChecks, wslHogs] = await Promise.all([
    runPowerShellJson(driveScript, { timeoutMs: 8000 }),
    Promise.all(
      shortcutCandidates.map(async (item) => {
        const st = await safeLstatRegular(item.path);
        return st && st.isDirectory() ? item : null;
      })
    ),
    personalBlocked ? [] : detectWslVhdxHogs(localAppData),
  ]);

  const rawDrives =
    driveRes.ok && driveRes.data?.drives
      ? Array.isArray(driveRes.data.drives)
        ? driveRes.data.drives
        : [driveRes.data.drives]
      : [];

  const rawSysFiles =
    driveRes.ok && driveRes.data?.sysFiles
      ? Array.isArray(driveRes.data.sysFiles)
        ? driveRes.data.sysFiles
        : [driveRes.data.sysFiles]
      : [];

  const sysFileHogs = rawSysFiles
    .filter((f) => f && typeof f.name === 'string' && systemFileMeta[f.name] && Number(f.bytes) > 0)
    .map((f) => {
      const meta = systemFileMeta[f.name];
      return {
        id: meta.id,
        label: meta.label,
        path: String(f.path || path.join(systemDriveRoot, f.name)),
        bytes: Number(f.bytes),
        kind: 'file',
        note: meta.note,
      };
    });

  const drives = rawDrives
    .filter((d) => d && typeof d.drive === 'string' && d.totalBytes > 0)
    .map((d) => {
      const drive = d.drive.trim().toUpperCase();
      const totalBytes = Number(d.totalBytes) || 0;
      const freeBytes = Math.max(0, Math.min(totalBytes, Number(d.freeBytes) || 0));
      const usedBytes = Math.max(0, totalBytes - freeBytes);
      const usedPct = totalBytes > 0 ? Math.round((usedBytes / totalBytes) * 1000) / 10 : 0;
      const freePct = totalBytes > 0 ? Math.round((freeBytes / totalBytes) * 1000) / 10 : 0;
      return {
        drive,
        rootPath: `${drive}\\`,
        label: String(d.label || '').trim() || 'Local Disk',
        fileSystem: String(d.fileSystem || '').trim() || null,
        totalBytes,
        freeBytes,
        usedBytes,
        usedPct,
        freePct,
      };
    });

  const shortcuts = shortcutChecks.filter(Boolean);
  const systemHogs = [...sysFileHogs, ...wslHogs].sort((a, b) => b.bytes - a.bytes);

  return {
    ok: true,
    scannedAt: new Date().toISOString(),
    drivesReadable: Boolean(driveRes.ok),
    ...(driveRes.ok ? {} : { drivesError: driveRes.error || 'Could not inspect local drives.' }),
    drives,
    shortcuts,
    systemHogs,
  };
}

/**
 * Bounded, fair-share, reparse-safe read-only storage analyzer.
 * Measures immediate subdirectories using round-robin directory slices so huge
 * folders (e.g. C:\Windows) never starve sibling folders under the time cap.
 */
export async function analyzeStoragePath(
  rawPath,
  {
    maxDurationMs = 8000,
    maxEntries = 120_000,
    maxDepth = 16,
    maxChildren = 40,
    maxLargestFiles = 25,
    signal = null,
  } = {}
) {
  const validated = validateLocalStoragePath(rawPath);
  if (!validated.ok) {
    return { ok: false, status: 400, error: validated.error };
  }

  const rootPath = validated.path;
  let rootStat;
  try {
    rootStat = await fs.lstat(rootPath);
  } catch (err) {
    const code = err?.code;
    return {
      ok: false,
      status: code === 'ENOENT' ? 404 : 403,
      error:
        code === 'ENOENT'
          ? `Directory not found: ${rootPath}`
          : `Cannot access directory: ${rootPath}`,
    };
  }

  if (rootStat.isSymbolicLink()) {
    return {
      ok: false,
      status: 400,
      error: 'Symbolic links and Windows directory junctions are skipped for safety.',
    };
  }
  if (!rootStat.isDirectory()) {
    return {
      ok: false,
      status: 400,
      error: 'Target path must be a directory.',
    };
  }

  const t0 = performance.now();
  const deadline = t0 + Math.max(500, Number(maxDurationMs) || 8000);
  let scannedEntries = 0;
  let scannedFiles = 0;
  let scannedDirs = 0;
  let skippedDirs = 0;
  let directFilesBytes = 0;
  let truncatedReason = null;

  const largestFiles = [];
  const directFileItems = [];
  const buckets = [];

  const checkBudgetExceeded = () => {
    if (signal?.aborted) return true;
    if (scannedEntries >= maxEntries) {
      truncatedReason = truncatedReason || 'entry-limit';
      return true;
    }
    if (performance.now() >= deadline) {
      truncatedReason = truncatedReason || 'time-limit';
      return true;
    }
    return false;
  };

  let rootEntries;
  try {
    rootEntries = await fs.readdir(rootPath, { withFileTypes: true });
  } catch {
    return {
      ok: false,
      status: 403,
      error: `Access denied reading directory: ${rootPath}`,
    };
  }

  const immediateFileEntries = [];
  for (const entry of rootEntries) {
    if (entry.isSymbolicLink()) {
      skippedDirs += 1;
      continue;
    }
    const fullPath = path.join(rootPath, entry.name);
    if (entry.isDirectory()) {
      scannedEntries += 1;
      scannedDirs += 1;
      buckets.push({
        name: entry.name,
        path: fullPath,
        bytes: 0,
        fileCount: 0,
        dirCount: 0,
        modifiedAt: null,
        truncated: false,
        accessDenied: false,
        queue: [{ dir: fullPath, depth: 1 }],
        head: 0,
      });
    } else if (entry.isFile()) {
      scannedEntries += 1;
      immediateFileEntries.push({ name: entry.name, fullPath });
    }
  }

  // Stat immediate files and immediate folder mtimes concurrently
  await Promise.all([
    runWithConcurrency(
      immediateFileEntries,
      FS_CONCURRENCY,
      async ({ name, fullPath }) => {
        try {
          const st = await fs.lstat(fullPath);
          if (st.isSymbolicLink() || !st.isFile()) return;
          const size = st.size;
          const modifiedAt = Number.isFinite(st.mtimeMs) ? new Date(st.mtimeMs).toISOString() : null;
          directFilesBytes += size;
          scannedFiles += 1;
          directFileItems.push({
            name,
            path: fullPath,
            kind: 'file',
            bytes: size,
            fileCount: 1,
            dirCount: 0,
            modifiedAt,
            truncated: false,
            accessDenied: false,
          });
          const ext = path.extname(name).toLowerCase();
          insertLargestFile(
            largestFiles,
            {
              name,
              path: fullPath,
              relativePath: name,
              bytes: size,
              extension: ext ? ext.slice(1) : null,
              modifiedAt,
            },
            maxLargestFiles
          );
        } catch {
          // ignore locked/vanished file
        }
      },
      () => Boolean(signal?.aborted)
    ),
    runWithConcurrency(
      buckets,
      FS_CONCURRENCY,
      async (bucket) => {
        try {
          const st = await fs.lstat(bucket.path);
          if (st.isSymbolicLink()) {
            bucket.queue.length = 0;
            bucket.head = 0;
            skippedDirs += 1;
            return;
          }
          if (Number.isFinite(st.mtimeMs)) {
            bucket.modifiedAt = new Date(st.mtimeMs).toISOString();
          }
        } catch {
          bucket.accessDenied = true;
          bucket.queue.length = 0;
          bucket.head = 0;
          skippedDirs += 1;
        }
      },
      () => Boolean(signal?.aborted)
    ),
  ]);

  // Round-robin BFS across top-level buckets for fair coverage under time/entry caps
  let activeBuckets = buckets.filter((b) => b.head < b.queue.length);
  const DIRS_PER_SLICE = 4;
  const BUCKET_CONCURRENCY = 8;

  while (activeBuckets.length > 0 && !checkBudgetExceeded()) {
    const nextActive = [];

    for (let i = 0; i < activeBuckets.length; i += BUCKET_CONCURRENCY) {
      if (checkBudgetExceeded()) {
        for (let j = i; j < activeBuckets.length; j += 1) {
          nextActive.push(activeBuckets[j]);
        }
        break;
      }

      const batch = activeBuckets.slice(i, i + BUCKET_CONCURRENCY);
      const statConcurrency = batch.length > 1 ? 8 : FS_CONCURRENCY;

      await Promise.all(
        batch.map(async (bucket) => {
          let processedInSlice = 0;
          while (bucket.head < bucket.queue.length && processedInSlice < DIRS_PER_SLICE) {
            if (checkBudgetExceeded()) break;
            const { dir, depth } = bucket.queue[bucket.head++];
            if (bucket.head >= 1024 && bucket.head * 2 >= bucket.queue.length) {
              bucket.queue = bucket.queue.slice(bucket.head);
              bucket.head = 0;
            }
            processedInSlice += 1;

            let entries;
            try {
              entries = await fs.readdir(dir, { withFileTypes: true });
            } catch {
              if (depth === 1) bucket.accessDenied = true;
              skippedDirs += 1;
              continue;
            }

            const filePaths = [];
            for (const entry of entries) {
              if (entry.isSymbolicLink()) {
                skippedDirs += 1;
                continue;
              }
              if (scannedEntries >= maxEntries) {
                truncatedReason = truncatedReason || 'entry-limit';
                bucket.truncated = true;
                break;
              }
              const fullPath = path.join(dir, entry.name);
              if (entry.isDirectory()) {
                scannedEntries += 1;
                scannedDirs += 1;
                bucket.dirCount += 1;
                if (depth < maxDepth) {
                  bucket.queue.push({ dir: fullPath, depth: depth + 1 });
                } else {
                  bucket.truncated = true;
                  truncatedReason = truncatedReason || 'depth-limit';
                }
              } else if (entry.isFile()) {
                scannedEntries += 1;
                filePaths.push({ name: entry.name, fullPath });
              }
            }

            if (filePaths.length > 0) {
              await runWithConcurrency(
                filePaths,
                statConcurrency,
                async ({ name, fullPath }) => {
                  try {
                    const st = await fs.lstat(fullPath);
                    if (st.isSymbolicLink() || !st.isFile()) return;
                    const size = st.size;
                    bucket.bytes += size;
                    bucket.fileCount += 1;
                    scannedFiles += 1;
                    if (
                      largestFiles.length < maxLargestFiles ||
                      size > largestFiles[largestFiles.length - 1].bytes
                    ) {
                      const ext = path.extname(name).toLowerCase();
                      const rel = path.relative(rootPath, fullPath);
                      insertLargestFile(
                        largestFiles,
                        {
                          name,
                          path: fullPath,
                          relativePath: rel || name,
                          bytes: size,
                          extension: ext ? ext.slice(1) : null,
                          modifiedAt: Number.isFinite(st.mtimeMs)
                            ? new Date(st.mtimeMs).toISOString()
                            : null,
                        },
                        maxLargestFiles
                      );
                    }
                  } catch {
                    // locked or vanished file
                  }
                },
                () => Boolean(signal?.aborted)
              );
            }
          }
        })
      );

      for (const bucket of batch) {
        if (bucket.head >= bucket.queue.length) {
          bucket.queue.length = 0;
          bucket.head = 0;
        } else {
          nextActive.push(bucket);
        }
      }
    }

    activeBuckets = nextActive;
  }

  // Any bucket with remaining queued dirs was truncated
  if (activeBuckets.length > 0) {
    for (const bucket of activeBuckets) {
      bucket.truncated = true;
    }
  }

  const totalBytes =
    directFilesBytes + buckets.reduce((sum, b) => sum + b.bytes, 0);

  const combinedChildren = [
    ...buckets.map((b) => ({
      name: b.name,
      path: b.path,
      kind: 'directory',
      bytes: b.bytes,
      fileCount: b.fileCount,
      dirCount: b.dirCount,
      sharePct: totalBytes > 0 ? Math.round((b.bytes / totalBytes) * 1000) / 10 : 0,
      modifiedAt: b.modifiedAt,
      truncated: b.truncated,
      accessDenied: b.accessDenied,
    })),
    ...directFileItems.map((f) => ({
      ...f,
      sharePct: totalBytes > 0 ? Math.round((f.bytes / totalBytes) * 1000) / 10 : 0,
    })),
  ]
    .sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name))
    .slice(0, maxChildren);

  const anyBucketTruncated = buckets.some((b) => b.truncated);
  const durationMs = Math.round(performance.now() - t0);
  const driveRoot = path.parse(rootPath).root || rootPath;

  return {
    ok: true,
    scannedAt: new Date().toISOString(),
    rootPath,
    parentPath: getParentStoragePath(rootPath),
    driveRoot,
    durationMs,
    totalBytes,
    directFilesBytes,
    scannedFiles,
    scannedDirs,
    skippedDirs,
    truncated: Boolean(truncatedReason) || anyBucketTruncated,
    truncatedReason,
    children: combinedChildren,
    largestFiles,
  };
}

/**
 * Safely opens an existing local folder (or selects a file) in Windows File Explorer.
 * Strictly read-only — never deletes or modifies files and never invokes a shell.
 */
export async function openPathInExplorer(rawPath, { selectFile = false } = {}) {
  const validated = validateLocalStoragePath(rawPath);
  if (!validated.ok) {
    return { ok: false, status: 400, error: validated.error };
  }

  const resolved = validated.path;
  let stat = null;
  let isLockedSystemFile = false;
  try {
    stat = await fs.lstat(resolved);
  } catch (err) {
    if (err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES') {
      const parentDir = path.dirname(resolved);
      const targetName = path.basename(resolved).toLowerCase();
      try {
        const entries = await fs.readdir(parentDir, { withFileTypes: true });
        const match = entries.find((e) => e.name.toLowerCase() === targetName);
        if (match && !match.isSymbolicLink() && !match.isDirectory()) {
          isLockedSystemFile = true;
        }
      } catch {
        // parent unreadable
      }
    }
    if (!isLockedSystemFile) {
      if (err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES') {
        return { ok: false, status: 403, error: `Access denied: ${resolved}` };
      }
      return { ok: false, status: 404, error: `Path does not exist: ${resolved}` };
    }
  }

  if (stat?.isSymbolicLink()) {
    return { ok: false, status: 400, error: 'Opening symbolic links directly is not permitted.' };
  }

  try {
    const pathToVerify = isLockedSystemFile ? path.dirname(resolved) : resolved;
    const real = await realpathNative(pathToVerify);
    if (process.platform === 'win32' && !/^[a-zA-Z]:\\/.test(real)) {
      return { ok: false, status: 400, error: 'Target path resolves outside local drives.' };
    }
  } catch {
    return { ok: false, status: 400, error: 'Could not verify target path on disk.' };
  }

  const args = selectFile && (isLockedSystemFile || stat.isFile()) ? ['/select,', resolved] : [resolved];

  return await new Promise((resolve) => {
    let settled = false;
    const finish = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };
    try {
      const child = spawn(windowsProgram('explorer.exe'), args, {
        detached: true,
        stdio: 'ignore',
        shell: false,
        windowsHide: false,
      });
      child.once('error', (err) => {
        finish({
          ok: false,
          status: 500,
          error: explainNoAnswer('explorer.exe', err),
        });
      });
      child.once('spawn', () => {
        child.unref();
        finish({ ok: true, openedPath: resolved });
      });
    } catch (err) {
      finish({
        ok: false,
        status: 500,
        error: explainNoAnswer('explorer.exe', err) || 'Could not open File Explorer.',
      });
    }
  });
}
