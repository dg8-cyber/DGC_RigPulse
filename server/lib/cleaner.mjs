import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { checkIsAdmin, runPowerShell, runPowerShellJson } from './ps.mjs';
import { appendAuditEntry } from './audit-store.mjs';

const HOME = os.homedir();
const SYSTEM_ROOT = process.env.SystemRoot || 'C:\\Windows';
const LOCAL_APPDATA = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
const WIN_TEMP = path.join(SYSTEM_ROOT, 'Temp');
const TEMP_MIN_AGE_MS = 60 * 60 * 1000;
const FS_CONCURRENCY = 32;

function normalizePathForCompare(p) {
  return path.resolve(p).replace(/[\\/]+$/, '').toLowerCase();
}

function isSameOrAncestorPath(candidate, protectedPath) {
  if (!protectedPath) return false;
  const candNorm = normalizePathForCompare(candidate);
  const protNorm = normalizePathForCompare(protectedPath);
  if (candNorm === protNorm) return true;
  return protNorm.startsWith(candNorm + path.sep.toLowerCase()) || protNorm.startsWith(candNorm + '/');
}

function resolveSafeUserTemp() {
  const fallback = path.join(LOCAL_APPDATA, 'Temp');
  const raw = process.env.TEMP;
  if (!raw || !raw.trim()) return fallback;
  let resolved;
  try {
    resolved = path.resolve(raw.trim());
  } catch {
    return fallback;
  }
  const parsed = path.parse(resolved);
  if (normalizePathForCompare(resolved) === normalizePathForCompare(parsed.root)) {
    return fallback;
  }
  for (const guarded of [HOME, SYSTEM_ROOT, LOCAL_APPDATA]) {
    if (isSameOrAncestorPath(resolved, guarded)) {
      return fallback;
    }
  }
  return resolved;
}

const USER_TEMP = resolveSafeUserTemp();
const USER_TEMP_PATHS =
  normalizePathForCompare(USER_TEMP) === normalizePathForCompare(WIN_TEMP) ? [] : [USER_TEMP];

export const CLEANER_TARGETS = [
  {
    id: 'user-temp',
    name: 'User Temporary Files',
    category: 'system',
    risk: 'safe',
    requiresAdmin: false,
    description: 'App scratch files and installer remnants inside your user Temp directory.',
    paths: USER_TEMP_PATHS,
  },
  {
    id: 'win-temp',
    name: 'Windows Temp Directory',
    category: 'system',
    risk: 'safe',
    requiresAdmin: true,
    description: 'System-level temporary files in %SystemRoot%\\Temp.',
    paths: [WIN_TEMP],
  },
  {
    id: 'wu-cache',
    name: 'Windows Update Download Cache',
    category: 'system',
    risk: 'safe',
    requiresAdmin: true,
    description: 'Cached Windows Update installer payloads in SoftwareDistribution\\Download.',
    paths: [path.join(SYSTEM_ROOT, 'SoftwareDistribution', 'Download')],
  },
  {
    id: 'crash-dumps',
    name: 'Application Crash Dumps',
    category: 'system',
    risk: 'safe',
    requiresAdmin: false,
    description: 'Local .dmp memory crash files created when apps unexpectedly exit.',
    paths: [path.join(LOCAL_APPDATA, 'CrashDumps')],
  },
  {
    id: 'dx-shader',
    name: 'DirectX Shader Cache',
    category: 'gpu',
    risk: 'safe',
    requiresAdmin: false,
    description: 'Compiled Direct3D shader cache; safely regenerated automatically when needed.',
    paths: [path.join(LOCAL_APPDATA, 'D3DSCache')],
  },
  {
    id: 'nv-shader',
    name: 'NVIDIA Shader Cache',
    category: 'gpu',
    risk: 'safe',
    requiresAdmin: false,
    description: 'NVIDIA DXCache and GLCache shader binaries; safe to clear after GPU driver updates.',
    paths: [
      path.join(LOCAL_APPDATA, 'NVIDIA', 'DXCache'),
      path.join(LOCAL_APPDATA, 'NVIDIA', 'GLCache'),
    ],
  },
  {
    id: 'amd-shader',
    name: 'AMD Shader Cache',
    category: 'gpu',
    risk: 'safe',
    requiresAdmin: false,
    description: 'AMD Radeon DirectX and OpenGL compiled shader caches.',
    paths: [
      path.join(LOCAL_APPDATA, 'AMD', 'DxCache'),
      path.join(LOCAL_APPDATA, 'AMD', 'GLCache'),
    ],
  },
  {
    id: 'npm-cache',
    name: 'npm Package Cache',
    category: 'dev',
    risk: 'safe',
    requiresAdmin: false,
    description: 'Downloaded npm tarballs cached locally; packages re-download on demand.',
    paths: [path.join(LOCAL_APPDATA, 'npm-cache')],
  },
  {
    id: 'pnpm-cache',
    name: 'pnpm Metadata & Cache',
    category: 'dev',
    risk: 'safe',
    requiresAdmin: false,
    description: 'pnpm cache directory under AppData\\Local.',
    paths: [path.join(LOCAL_APPDATA, 'pnpm-cache')],
  },
  {
    id: 'pip-cache',
    name: 'Python pip Cache',
    category: 'dev',
    risk: 'safe',
    requiresAdmin: false,
    description: 'Cached Python wheels and HTTP downloads from pip.',
    paths: [path.join(LOCAL_APPDATA, 'pip', 'Cache')],
  },
  {
    id: 'uv-cache',
    name: 'uv Python Cache',
    category: 'dev',
    risk: 'safe',
    requiresAdmin: false,
    description: 'Cached Python packages and virtual environment wheels managed by uv.',
    paths: [path.join(LOCAL_APPDATA, 'uv', 'cache')],
  },
  {
    id: 'nuget-cache',
    name: 'NuGet HTTP Cache',
    category: 'dev',
    risk: 'safe',
    requiresAdmin: false,
    description: '.NET NuGet v3 HTTP response cache (preserves installed global packages).',
    paths: [path.join(LOCAL_APPDATA, 'NuGet', 'v3-cache')],
  },
  {
    id: 'recycle-bin',
    name: 'Windows Recycle Bin',
    category: 'system',
    risk: 'moderate',
    requiresAdmin: false,
    description: 'Permanently empties items currently sitting in the Recycle Bin.',
    paths: ['Shell:RecycleBin'],
    isRecycleBin: true,
  },
];

async function runWithConcurrency(items, limit, worker) {
  if (items.length === 0) return;
  let index = 0;
  const workerCount = Math.min(limit, items.length);
  const runners = Array.from({ length: workerCount }, async () => {
    while (index < items.length) {
      const current = index++;
      await worker(items[current]);
    }
  });
  await Promise.all(runners);
}

async function measureDirectory(dirPath, { maxEntries = 25000, minAgeMs = 0 } = {}) {
  let bytes = 0;
  let files = 0;
  let exists = false;
  let truncated = false;
  let inspected = 0;
  const now = Date.now();

  try {
    const rootStat = await fs.lstat(dirPath);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
      return { exists: false, bytes: 0, files: 0, truncated: false };
    }
    exists = true;
  } catch {
    return { exists: false, bytes: 0, files: 0, truncated: false };
  }

  const stack = [dirPath];
  while (stack.length > 0) {
    const current = stack.pop();
    let entries;
    try {
      entries = await fs.readdir(current, { withFileTypes: true });
    } catch {
      continue;
    }

    const filePaths = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        if (inspected >= maxEntries) {
          truncated = true;
          break;
        }
        inspected += 1;
        filePaths.push(fullPath);
      }
    }

    await runWithConcurrency(filePaths, FS_CONCURRENCY, async (fullPath) => {
      try {
        const st = await fs.lstat(fullPath);
        if (minAgeMs > 0 && now - st.mtimeMs < minAgeMs) {
          return;
        }
        bytes += st.size;
        files += 1;
      } catch {
        // locked or disappeared
      }
    });

    if (truncated) {
      return { exists, bytes, files, truncated };
    }
  }

  return { exists, bytes, files, truncated };
}

async function measureRecycleBin() {
  const res = await runPowerShellJson(
    `
    $shell = New-Object -ComObject Shell.Application
    $bin = $shell.NameSpace(10)
    $items = @($bin.Items())
    $bytes = 0
    foreach ($it in $items) {
      try {
        $size = $it.ExtendedProperty('System.Size')
        if ($null -eq $size) { $size = $it.Size }
        if ($null -ne $size) { $bytes += [int64]$size }
      } catch {}
    }
    [PSCustomObject]@{ files = $items.Count; bytes = $bytes } | ConvertTo-Json -Compress
    `,
    { timeoutMs: 8000 }
  );
  if (res.ok && res.data) {
    return { exists: true, bytes: Number(res.data.bytes) || 0, files: Number(res.data.files) || 0, truncated: false };
  }
  return { exists: true, bytes: 0, files: 0, truncated: false };
}

export async function scanCleanerTargets() {
  const results = await Promise.all(
    CLEANER_TARGETS.map(async (target) => {
      if (target.isRecycleBin) {
        const stats = await measureRecycleBin();
        return {
          ...target,
          ...stats,
        };
      }

      const minAgeMs = target.id === 'user-temp' || target.id === 'win-temp' ? TEMP_MIN_AGE_MS : 0;
      let totalBytes = 0;
      let totalFiles = 0;
      let anyExists = false;
      let anyTruncated = false;

      for (const p of target.paths) {
        const st = await measureDirectory(p, { minAgeMs });
        if (st.exists) anyExists = true;
        totalBytes += st.bytes;
        totalFiles += st.files;
        if (st.truncated) anyTruncated = true;
      }

      return {
        ...target,
        exists: anyExists,
        bytes: totalBytes,
        files: totalFiles,
        truncated: anyTruncated,
      };
    })
  );

  const totalReclaimableBytes = results.reduce((sum, r) => sum + r.bytes, 0);
  return {
    scannedAt: new Date().toISOString(),
    totalReclaimableBytes,
    targets: results,
  };
}

function isAccessError(err) {
  return err?.code === 'EPERM' || err?.code === 'EACCES';
}

export async function verifyNoReparseAncestors(targetPath, rootDir, rootRealPath = null) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(targetPath);
  const rel = path.relative(resolvedRoot, resolvedTarget);
  if (rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
    return false;
  }

  let current = resolvedRoot;
  const rootStat = await fs.lstat(current);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return false;

  const segments = rel ? rel.split(path.sep).filter(Boolean) : [];
  for (const seg of segments) {
    current = path.join(current, seg);
    const st = await fs.lstat(current);
    if (st.isSymbolicLink()) return false;
  }

  if (rootRealPath) {
    const checkDir = rel === '' ? resolvedTarget : path.dirname(resolvedTarget);
    const dirReal = await fs.realpath(checkDir);
    if (!isSameOrAncestorPath(rootRealPath, dirReal)) {
      return false;
    }
  }
  return true;
}

async function cleanDirectoryContents(
  dirPath,
  {
    minAgeMs = 0,
    isRoot = true,
    now = Date.now(),
    rootDir = dirPath,
    rootRealPath = null,
    strictReparseCheck = false,
  } = {}
) {
  let bytesFreed = 0;
  let filesDeleted = 0;
  let skipped = 0;
  let effectiveRootReal = rootRealPath;

  try {
    const rootStat = await fs.lstat(dirPath);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
      return { bytesFreed, filesDeleted, skipped, accessDenied: false, error: null };
    }
    if (isRoot && strictReparseCheck && !effectiveRootReal) {
      effectiveRootReal = await fs.realpath(dirPath);
    }
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { bytesFreed, filesDeleted, skipped, accessDenied: false, error: null };
    }
    if (isRoot) {
      const accessDenied = isAccessError(err);
      return {
        bytesFreed,
        filesDeleted,
        skipped,
        accessDenied,
        error: accessDenied ? `Access denied: ${dirPath}` : err?.message || `Failed to inspect ${dirPath}`,
      };
    }
    return { bytesFreed, filesDeleted, skipped: skipped + 1, accessDenied: false, error: null };
  }

  if (strictReparseCheck) {
    try {
      const safeDir = await verifyNoReparseAncestors(dirPath, rootDir, effectiveRootReal);
      if (!safeDir) {
        return { bytesFreed, filesDeleted, skipped: skipped + 1, accessDenied: false, error: null };
      }
    } catch {
      return { bytesFreed, filesDeleted, skipped: skipped + 1, accessDenied: false, error: null };
    }
  }

  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { bytesFreed, filesDeleted, skipped, accessDenied: false, error: null };
    }
    if (isRoot) {
      const accessDenied = isAccessError(err);
      return {
        bytesFreed,
        filesDeleted,
        skipped,
        accessDenied,
        error: accessDenied ? `Access denied: ${dirPath}` : err?.message || `Failed to read ${dirPath}`,
      };
    }
    return { bytesFreed, filesDeleted, skipped: skipped + 1, accessDenied: false, error: null };
  }

  const filePaths = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      const sub = await cleanDirectoryContents(fullPath, {
        minAgeMs,
        isRoot: false,
        now,
        rootDir,
        rootRealPath: effectiveRootReal,
        strictReparseCheck,
      });
      bytesFreed += sub.bytesFreed;
      filesDeleted += sub.filesDeleted;
      skipped += sub.skipped;
      try {
        if (strictReparseCheck) {
          const safeRm = await verifyNoReparseAncestors(fullPath, rootDir, effectiveRootReal);
          if (!safeRm) continue;
        }
        await fs.rmdir(fullPath);
      } catch {
        // non-empty or locked
      }
    } else if (entry.isFile()) {
      filePaths.push(fullPath);
    }
  }

  const concurrency = strictReparseCheck ? 1 : FS_CONCURRENCY;
  await runWithConcurrency(filePaths, concurrency, async (fullPath) => {
    try {
      if (strictReparseCheck) {
        const safeFile = await verifyNoReparseAncestors(fullPath, rootDir, effectiveRootReal);
        if (!safeFile) {
          skipped += 1;
          return;
        }
      }
      const st = await fs.lstat(fullPath);
      if (st.isSymbolicLink() || !st.isFile()) {
        skipped += 1;
        return;
      }
      if (minAgeMs > 0 && now - st.mtimeMs < minAgeMs) {
        skipped += 1;
        return;
      }
      await fs.unlink(fullPath);
      bytesFreed += st.size;
      filesDeleted += 1;
    } catch {
      skipped += 1;
    }
  });

  return { bytesFreed, filesDeleted, skipped, accessDenied: false, error: null };
}

export async function cleanSelectedTargets(targetIds) {
  const idSet = new Set(Array.isArray(targetIds) ? targetIds : []);
  const selected = CLEANER_TARGETS.filter((t) => idSet.has(t.id));

  if (selected.length === 0) {
    return { ok: false, error: 'No valid cleaner targets selected.' };
  }

  const isAdmin = await checkIsAdmin();
  const visitedPaths = new Set();
  const outcomes = [];
  let totalBytesFreed = 0;
  let totalFilesDeleted = 0;
  let totalSkipped = 0;

  for (const target of selected) {
    if (target.requiresAdmin && !isAdmin) {
      outcomes.push({
        id: target.id,
        name: target.name,
        ok: false,
        error: 'Requires Administrator privileges.',
        bytesFreed: 0,
        filesDeleted: 0,
        skipped: 0,
      });
      continue;
    }

    if (target.isRecycleBin) {
      const before = await measureRecycleBin();
      const res = await runPowerShell(
        `
        try {
          Clear-RecycleBin -Force -ErrorAction Stop
          'OK'
        } catch {
          $msg = $_.Exception.Message
          if ($msg -match 'cannot find the path|empty|no items') {
            'EMPTY'
          } else {
            throw
          }
        }
        `,
        { timeoutMs: 15000 }
      );
      const after = await measureRecycleBin();
      const freed = Math.max(0, before.bytes - after.bytes);
      const deleted = Math.max(0, before.files - after.files);
      const binOk = res.ok || (before.files === 0 && res.stdout === 'EMPTY');
      totalBytesFreed += freed;
      totalFilesDeleted += deleted;
      totalSkipped += after.files;
      outcomes.push({
        id: target.id,
        name: target.name,
        ok: binOk,
        error: binOk ? null : res.stderr || 'Failed to clear Windows Recycle Bin.',
        bytesFreed: freed,
        filesDeleted: deleted,
        skipped: after.files,
      });
      continue;
    }

    const minAgeMs = target.id === 'user-temp' || target.id === 'win-temp' ? TEMP_MIN_AGE_MS : 0;
    let bytesFreed = 0;
    let filesDeleted = 0;
    let skipped = 0;
    let accessDenied = false;
    let firstError = null;

    for (const p of target.paths) {
      const norm = normalizePathForCompare(p);
      if (visitedPaths.has(norm)) continue;
      visitedPaths.add(norm);

      const res = await cleanDirectoryContents(p, {
        minAgeMs,
        isRoot: true,
        rootDir: p,
        strictReparseCheck: Boolean(target.requiresAdmin),
      });
      bytesFreed += res.bytesFreed;
      filesDeleted += res.filesDeleted;
      skipped += res.skipped;
      if (res.accessDenied) accessDenied = true;
      if (res.error && !firstError) firstError = res.error;
    }

    totalBytesFreed += bytesFreed;
    totalFilesDeleted += filesDeleted;
    totalSkipped += skipped;
    const targetOk = !accessDenied && !firstError;
    outcomes.push({
      id: target.id,
      name: target.name,
      ok: targetOk,
      ...(targetOk ? {} : { accessDenied, error: firstError || 'Cleanup failed.' }),
      bytesFreed,
      filesDeleted,
      skipped,
    });
  }

  await appendAuditEntry({
    category: 'cleaner',
    action: 'clean-caches',
    target: selected.map((s) => s.name).join(', '),
    summary: `Cleaned ${selected.length} target(s): freed ${(totalBytesFreed / (1024 * 1024)).toFixed(1)} MB (${totalFilesDeleted} files, ${totalSkipped} locked/skipped)`,
    after: { totalBytesFreed, totalFilesDeleted, totalSkipped, targets: selected.map((s) => s.id) },
    status: outcomes.some((o) => o.ok) ? 'applied' : 'failed',
    reversible: false,
  });

  const anySucceeded = outcomes.some((o) => o.ok);
  const firstOutcomeError = outcomes.find((o) => !o.ok && o.error)?.error || null;

  return {
    ok: anySucceeded,
    ...(anySucceeded ? {} : { error: firstOutcomeError || 'Selected cleaner targets failed.' }),
    totalBytesFreed,
    totalFilesDeleted,
    totalSkipped,
    outcomes,
  };
}
