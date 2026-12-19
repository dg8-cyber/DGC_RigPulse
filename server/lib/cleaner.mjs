import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { runPowerShell, runPowerShellJson } from './ps.mjs';
import { appendAuditEntry } from './audit-store.mjs';

const HOME = os.homedir();
const SYSTEM_ROOT = process.env.SystemRoot || 'C:\\Windows';
const LOCAL_APPDATA = process.env.LOCALAPPDATA || path.join(HOME, 'AppData', 'Local');
const USER_TEMP = process.env.TEMP || path.join(LOCAL_APPDATA, 'Temp');

export const CLEANER_TARGETS = [
  {
    id: 'user-temp',
    name: 'User Temporary Files',
    category: 'system',
    risk: 'safe',
    requiresAdmin: false,
    description: 'App scratch files and installer remnants inside your user Temp directory.',
    paths: [USER_TEMP],
  },
  {
    id: 'win-temp',
    name: 'Windows Temp Directory',
    category: 'system',
    risk: 'safe',
    requiresAdmin: true,
    description: 'System-level temporary files in %SystemRoot%\\Temp.',
    paths: [path.join(SYSTEM_ROOT, 'Temp')],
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

async function measureDirectory(dirPath, maxEntries = 25000) {
  let bytes = 0;
  let files = 0;
  let exists = false;
  let truncated = false;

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

    for (const entry of entries) {
      if (files >= maxEntries) {
        truncated = true;
        return { exists, bytes, files, truncated };
      }
      if (entry.isSymbolicLink()) continue;
      const fullPath = path.join(current, entry.name);
      if (entry.isDirectory()) {
        stack.push(fullPath);
      } else if (entry.isFile()) {
        try {
          const st = await fs.lstat(fullPath);
          bytes += st.size;
          files += 1;
        } catch {
          // locked or disappeared
        }
      }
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
      try { $bytes += [int64]$it.Size } catch {}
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

      let totalBytes = 0;
      let totalFiles = 0;
      let anyExists = false;
      let anyTruncated = false;

      for (const p of target.paths) {
        const st = await measureDirectory(p);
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

async function cleanDirectoryContents(dirPath) {
  let bytesFreed = 0;
  let filesDeleted = 0;
  let skipped = 0;

  try {
    const rootStat = await fs.lstat(dirPath);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
      return { bytesFreed, filesDeleted, skipped };
    }
  } catch {
    return { bytesFreed, filesDeleted, skipped };
  }

  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch {
    return { bytesFreed, filesDeleted, skipped };
  }

  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      const sub = await cleanDirectoryContents(fullPath);
      bytesFreed += sub.bytesFreed;
      filesDeleted += sub.filesDeleted;
      skipped += sub.skipped;
      try {
        await fs.rmdir(fullPath);
      } catch {
        // non-empty or locked
      }
    } else if (entry.isFile()) {
      try {
        const st = await fs.lstat(fullPath);
        await fs.unlink(fullPath);
        bytesFreed += st.size;
        filesDeleted += 1;
      } catch {
        skipped += 1;
      }
    }
  }

  return { bytesFreed, filesDeleted, skipped };
}

export async function cleanSelectedTargets(targetIds) {
  const idSet = new Set(Array.isArray(targetIds) ? targetIds : []);
  const selected = CLEANER_TARGETS.filter((t) => idSet.has(t.id));

  if (selected.length === 0) {
    return { ok: false, error: 'No valid cleaner targets selected.' };
  }

  const outcomes = [];
  let totalBytesFreed = 0;
  let totalFilesDeleted = 0;
  let totalSkipped = 0;

  for (const target of selected) {
    if (target.isRecycleBin) {
      const before = await measureRecycleBin();
      const res = await runPowerShell('Clear-RecycleBin -Force -ErrorAction SilentlyContinue', {
        timeoutMs: 15000,
      });
      const after = await measureRecycleBin();
      const freed = Math.max(0, before.bytes - after.bytes);
      const deleted = Math.max(0, before.files - after.files);
      totalBytesFreed += freed;
      totalFilesDeleted += deleted;
      outcomes.push({
        id: target.id,
        name: target.name,
        ok: res.ok,
        bytesFreed: freed,
        filesDeleted: deleted,
        skipped: after.files,
      });
      continue;
    }

    let bytesFreed = 0;
    let filesDeleted = 0;
    let skipped = 0;

    for (const p of target.paths) {
      const res = await cleanDirectoryContents(p);
      bytesFreed += res.bytesFreed;
      filesDeleted += res.filesDeleted;
      skipped += res.skipped;
    }

    totalBytesFreed += bytesFreed;
    totalFilesDeleted += filesDeleted;
    totalSkipped += skipped;
    outcomes.push({
      id: target.id,
      name: target.name,
      ok: true,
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
    reversible: false,
  });

  return {
    ok: true,
    totalBytesFreed,
    totalFilesDeleted,
    totalSkipped,
    outcomes,
  };
}
