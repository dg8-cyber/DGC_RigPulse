import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { performance } from 'node:perf_hooks';
import { promisify } from 'node:util';
import { checkIsAdmin, runPowerShell, runPowerShellJson } from './ps.mjs';
import { getPersonalFeaturesBlock } from './account-context.mjs';
import { appendAuditEntry } from './audit-store.mjs';
import { checkPendingReboot } from './diagnostics.mjs';

const realpathNative = promisify(fsSync.realpath.native);

const HOME = os.homedir();
const HOUR_MS = 60 * 60 * 1000;
const TEMP_MIN_AGE_MS = HOUR_MS;
// Downloads and installs can take days, and Windows still needs the files until then.
const UPDATE_CACHE_MIN_AGE_MS = 7 * 24 * HOUR_MS;
// A busy PC can need many seconds for this, and without an answer the files can't be cleaned.
const UPDATE_CHECK_TIMEOUT_MS = 30_000;
const FS_CONCURRENCY = 32;

export function stripWindowsExtendedPrefix(p) {
  const raw = String(p || '').trim();
  if (!raw) return null;
  // Normalize forward slashes first so //./, //?/, //?/UNC/, and /??/ cannot bypass checks
  const s = raw.replace(/\//g, '\\');
  if (/^\\\\\?\\UNC\\/i.test(s)) return null; // reject UNC device paths
  if (/^\\\\\.\\/i.test(s)) return null; // reject Win32 device namespace
  if (/^(?:\\\\|\\)?\?\?(?:\\|$)/.test(s)) return null; // reject NT object manager paths (\??\, \\??\, ??\)
  if (/^\\\\\?\\[a-zA-Z]:\\/.test(s)) return s.slice(4); // unwrap \\?\X:\... only with drive root backslash
  if (/^\\\\\?\\/.test(s)) return null; // reject Volume GUID or drive-relative \\?\X:foo paths
  if (/^\\\\/.test(s)) return null; // reject plain UNC paths (\\server\share)
  return s;
}

function isStrictAbsolutePath(p) {
  if (!p || !path.isAbsolute(p)) return false;
  if (process.platform === 'win32') {
    return /^[a-zA-Z]:\\/.test(p);
  }
  return true;
}

function normalizePathForCompare(p) {
  const stripped = stripWindowsExtendedPrefix(p) ?? String(p || '');
  return path.resolve(stripped).replace(/[\\/]+$/, '').toLowerCase();
}

function isDriveRoot(resolvedPath) {
  const parsed = path.parse(resolvedPath);
  return normalizePathForCompare(resolvedPath) === normalizePathForCompare(parsed.root);
}

function isSameOrAncestorPath(candidate, protectedPath) {
  if (!protectedPath) return false;
  const candNorm = normalizePathForCompare(candidate);
  const protNorm = normalizePathForCompare(protectedPath);
  if (candNorm === protNorm) return true;
  return protNorm.startsWith(candNorm + path.sep.toLowerCase()) || protNorm.startsWith(candNorm + '/');
}

function isSameOrDescendantPath(candidate, baseDir) {
  if (!baseDir) return false;
  return isSameOrAncestorPath(baseDir, candidate);
}

const SHORT_NAME_SEGMENT_RE = /~[0-9]+(?:\.[^.\\/]*)?$/i;

function hasWin32TrailingDotOrSpaceSegment(resolvedPath) {
  if (process.platform !== 'win32') return false;
  const parsedRoot = path.parse(resolvedPath).root;
  const remainder = resolvedPath.slice(parsedRoot.length);
  if (!remainder) return false;
  return remainder
    .split(/[\\/]+/)
    .filter(Boolean)
    .some((seg) => /[. ]$/.test(seg));
}

function canonicalizePathForCheck(resolvedPath) {
  if (hasWin32TrailingDotOrSpaceSegment(resolvedPath)) {
    return null;
  }
  let cur = resolvedPath;
  const tail = [];
  let resolvedBase = null;
  while (true) {
    try {
      resolvedBase = fsSync.realpathSync.native(cur);
      break;
    } catch (err) {
      const code = err?.code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        if (process.platform === 'win32') {
          const remaining = [...cur.split(/[\\/]+/).filter(Boolean), ...tail];
          if (remaining.some((seg) => SHORT_NAME_SEGMENT_RE.test(seg))) {
            return null;
          }
        }
        return resolvedPath;
      }
      const parent = path.dirname(cur);
      if (!parent || parent === cur) {
        break;
      }
      tail.unshift(path.basename(cur));
      cur = parent;
    }
  }
  if (process.platform === 'win32') {
    const unresolvedSegments =
      resolvedBase === null ? [...cur.split(/[\\/]+/).filter(Boolean), ...tail] : tail;
    if (unresolvedSegments.some((seg) => SHORT_NAME_SEGMENT_RE.test(seg))) {
      return null;
    }
  }
  if (resolvedBase === null) {
    return resolvedPath;
  }
  return tail.length > 0 ? path.join(resolvedBase, ...tail) : resolvedBase;
}

function getCandidateForms(resolvedPath) {
  const canonical = canonicalizePathForCheck(resolvedPath);
  if (!canonical) return null;
  if (normalizePathForCompare(canonical) === normalizePathForCompare(resolvedPath)) {
    return [resolvedPath];
  }
  return [resolvedPath, canonical];
}

function getSharedBlockedSubtrees(env = process.env, homeDir = HOME) {
  const candidates = [
    'C:\\Program Files',
    'C:\\Program Files (x86)',
    'C:\\ProgramData',
    env?.ProgramFiles,
    env?.['ProgramFiles(x86)'],
    env?.ProgramData,
    path.join(homeDir, 'Documents'),
    path.join(homeDir, 'Desktop'),
    path.join(homeDir, 'Downloads'),
    path.join(homeDir, 'Pictures'),
    path.join(homeDir, 'OneDrive'),
    path.join(homeDir, '.ssh'),
    path.join(homeDir, 'AppData', 'Roaming'),
  ];
  const result = [];
  for (const raw of candidates) {
    const stripped = stripWindowsExtendedPrefix(raw);
    if (!stripped || !isStrictAbsolutePath(stripped)) continue;
    try {
      const resolved = path.resolve(stripped);
      if (!isDriveRoot(resolved)) {
        result.push(resolved);
        const canonical = canonicalizePathForCheck(resolved);
        if (
          canonical &&
          !isDriveRoot(canonical) &&
          normalizePathForCompare(canonical) !== normalizePathForCompare(resolved)
        ) {
          result.push(canonical);
        }
      }
    } catch {
      // ignore invalid env candidates
    }
  }
  return result;
}

function isInBlockedSubtree(resolvedPath, blockedSubtrees, allowExactPaths = []) {
  const targetNorm = normalizePathForCompare(resolvedPath);
  for (const allowed of allowExactPaths) {
    if (allowed && targetNorm === normalizePathForCompare(allowed)) {
      return false;
    }
  }
  for (const blocked of blockedSubtrees) {
    if (isSameOrDescendantPath(resolvedPath, blocked)) {
      return true;
    }
  }
  return false;
}

function expandProtectedPaths(paths) {
  const out = [];
  for (const p of paths) {
    if (!p) continue;
    out.push(p);
    const canonical = canonicalizePathForCheck(p);
    if (canonical && normalizePathForCompare(canonical) !== normalizePathForCompare(p)) {
      out.push(canonical);
    }
  }
  return out;
}

export function resolveSafeSystemRoot(env = process.env, homeDir = HOME) {
  const fallback = 'C:\\Windows';
  const stripped = stripWindowsExtendedPrefix(env?.SystemRoot);
  if (!stripped || !isStrictAbsolutePath(stripped)) return fallback;
  try {
    const resolved = path.resolve(stripped);
    const forms = getCandidateForms(resolved);
    if (!forms) return fallback;
    const homeForms = expandProtectedPaths([homeDir]);
    const blockedSubtrees = getSharedBlockedSubtrees(env, homeDir);
    if (
      forms.some(
        (cand) =>
          isDriveRoot(cand) ||
          homeForms.some((h) => isSameOrAncestorPath(cand, h) || isSameOrDescendantPath(cand, h)) ||
          isInBlockedSubtree(cand, blockedSubtrees)
      )
    ) {
      return fallback;
    }
    return resolved;
  } catch {
    return fallback;
  }
}

const SYSTEM_ROOT = resolveSafeSystemRoot();
const WIN_TEMP = path.join(SYSTEM_ROOT, 'Temp');

export function resolveSafeLocalAppData(env = process.env, systemRoot = SYSTEM_ROOT, homeDir = HOME) {
  const fallback = path.join(homeDir, 'AppData', 'Local');
  const stripped = stripWindowsExtendedPrefix(env?.LOCALAPPDATA);
  if (!stripped || !isStrictAbsolutePath(stripped)) return fallback;
  try {
    const resolved = path.resolve(stripped);
    const forms = getCandidateForms(resolved);
    if (!forms) return fallback;
    const homeForms = expandProtectedPaths([homeDir]);
    const appDataForms = expandProtectedPaths([path.join(homeDir, 'AppData')]);
    const systemRootForms = expandProtectedPaths(['C:\\Windows', systemRoot]);
    const blockedSubtrees = getSharedBlockedSubtrees(env, homeDir);
    if (
      forms.some(
        (cand) =>
          isDriveRoot(cand) ||
          homeForms.some((h) => isSameOrAncestorPath(cand, h)) ||
          appDataForms.some((a) => isSameOrAncestorPath(cand, a)) ||
          systemRootForms.some(
            (sr) => isSameOrAncestorPath(cand, sr) || isSameOrDescendantPath(cand, sr)
          ) ||
          isInBlockedSubtree(cand, blockedSubtrees)
      )
    ) {
      return fallback;
    }
    return resolved;
  } catch {
    return fallback;
  }
}

const LOCAL_APPDATA = resolveSafeLocalAppData();

export function resolveSafeUserTemp(
  env = process.env,
  { systemRoot = SYSTEM_ROOT, localAppData = LOCAL_APPDATA, homeDir = HOME } = {}
) {
  const fallback = path.join(localAppData, 'Temp');
  const stripped = stripWindowsExtendedPrefix(env?.TEMP);
  if (!stripped || !isStrictAbsolutePath(stripped)) return fallback;
  let resolved;
  try {
    resolved = path.resolve(stripped);
  } catch {
    return fallback;
  }
  const forms = getCandidateForms(resolved);
  if (!forms) return fallback;
  if (forms.some((cand) => isDriveRoot(cand))) {
    return fallback;
  }
  const guarded = expandProtectedPaths([
    homeDir,
    'C:\\Windows',
    systemRoot,
    localAppData,
    path.join(homeDir, 'AppData'),
    path.join(homeDir, 'AppData', 'Local'),
  ]);
  for (const cand of forms) {
    for (const g of guarded) {
      if (isSameOrAncestorPath(cand, g)) {
        return fallback;
      }
    }
  }
  const winTemp = path.join(systemRoot, 'Temp');
  const systemRootCanonical = canonicalizePathForCheck(systemRoot);
  const allowWinTemp = [winTemp];
  if (
    systemRootCanonical &&
    normalizePathForCompare(systemRootCanonical) !== normalizePathForCompare(systemRoot)
  ) {
    allowWinTemp.push(path.join(systemRootCanonical, 'Temp'));
  }
  const blockedSubtrees = [
    ...expandProtectedPaths(['C:\\Windows', systemRoot]),
    ...getSharedBlockedSubtrees(env, homeDir),
  ];
  if (forms.some((cand) => isInBlockedSubtree(cand, blockedSubtrees, allowWinTemp))) {
    return fallback;
  }
  return resolved;
}

const USER_TEMP = resolveSafeUserTemp();
const USER_TEMP_PATHS =
  normalizePathForCompare(USER_TEMP) === normalizePathForCompare(WIN_TEMP) ? [] : [USER_TEMP];

function captureBaseRootRealPath(baseRoot) {
  try {
    const st = fsSync.lstatSync(baseRoot);
    if (st.isSymbolicLink() || !st.isDirectory()) return null;
    return fsSync.realpathSync.native(baseRoot);
  } catch {
    return null;
  }
}

const BASE_ROOT_ENTRIES = {
  userTemp: {
    rootDir: USER_TEMP,
    startupRealPath: captureBaseRootRealPath(USER_TEMP),
    validateLivePath: (livePath) =>
      normalizePathForCompare(resolveSafeUserTemp({ TEMP: livePath, TMP: livePath })) ===
      normalizePathForCompare(livePath),
  },
  systemRoot: {
    rootDir: SYSTEM_ROOT,
    startupRealPath: captureBaseRootRealPath(SYSTEM_ROOT),
    validateLivePath: (livePath) =>
      normalizePathForCompare(resolveSafeSystemRoot({ SystemRoot: livePath })) ===
      normalizePathForCompare(livePath),
  },
  localAppData: {
    rootDir: LOCAL_APPDATA,
    startupRealPath: captureBaseRootRealPath(LOCAL_APPDATA),
    validateLivePath: (livePath) =>
      normalizePathForCompare(resolveSafeLocalAppData({ LOCALAPPDATA: livePath })) ===
      normalizePathForCompare(livePath),
  },
};

const CLEANER_TARGET_BASE_ROOTS = new Map([
  ['user-temp', BASE_ROOT_ENTRIES.userTemp],
  ['win-temp', BASE_ROOT_ENTRIES.systemRoot],
  ['wu-cache', BASE_ROOT_ENTRIES.systemRoot],
  ['crash-dumps', BASE_ROOT_ENTRIES.localAppData],
  ['dx-shader', BASE_ROOT_ENTRIES.localAppData],
  ['nv-shader', BASE_ROOT_ENTRIES.localAppData],
  ['amd-shader', BASE_ROOT_ENTRIES.localAppData],
  ['edge-cache', BASE_ROOT_ENTRIES.localAppData],
  ['chrome-cache', BASE_ROOT_ENTRIES.localAppData],
  ['brave-cache', BASE_ROOT_ENTRIES.localAppData],
  ['firefox-cache', BASE_ROOT_ENTRIES.localAppData],
  ['npm-cache', BASE_ROOT_ENTRIES.localAppData],
  ['pnpm-cache', BASE_ROOT_ENTRIES.localAppData],
  ['pip-cache', BASE_ROOT_ENTRIES.localAppData],
  ['uv-cache', BASE_ROOT_ENTRIES.localAppData],
  ['nuget-cache', BASE_ROOT_ENTRIES.localAppData],
]);

const CHROMIUM_PROFILE_DIR_RE = /^(?:Default|Profile \d+|Guest Profile)$/i;
const CHROMIUM_PROFILE_CACHE_SUBDIRS = [['Cache', 'Cache_Data'], ['Code Cache'], ['GPUCache']];
const CHROMIUM_ROOT_CACHE_SUBDIRS = [['GrShaderCache'], ['GraphiteDawnCache'], ['ShaderCache']];
const FIREFOX_PROFILE_CACHE_SUBDIRS = [['cache2'], ['startupCache'], ['shader-cache'], ['thumbnails']];

export const CLEANER_TARGETS = [
  {
    id: 'user-temp',
    name: 'User Temporary Files',
    category: 'system',
    risk: 'safe',
    requiresAdmin: false,
    description: 'App scratch files and installer remnants inside your user Temp directory.',
    paths: USER_TEMP_PATHS,
    minAgeMs: TEMP_MIN_AGE_MS,
  },
  {
    id: 'win-temp',
    name: 'Windows Temp Directory',
    category: 'system',
    risk: 'safe',
    requiresAdmin: true,
    description: 'System-level temporary files in %SystemRoot%\\Temp.',
    paths: [WIN_TEMP],
    minAgeMs: TEMP_MIN_AGE_MS,
  },
  {
    id: 'wu-cache',
    name: 'Windows Update Download Cache',
    category: 'system',
    risk: 'safe',
    requiresAdmin: true,
    description:
      'Old Windows Update downloads. Files from the last 7 days are kept in case Windows still needs them.',
    paths: [path.join(SYSTEM_ROOT, 'SoftwareDistribution', 'Download')],
    minAgeMs: UPDATE_CACHE_MIN_AGE_MS,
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
    id: 'edge-cache',
    name: 'Microsoft Edge Cache',
    category: 'browser',
    risk: 'safe',
    requiresAdmin: false,
    description:
      'Edge HTTP, Code, and GPU shader caches across profiles (never touches cookies, logins, history, or bookmarks).',
    paths: [path.join(LOCAL_APPDATA, 'Microsoft', 'Edge', 'User Data')],
    browserSpec: {
      kind: 'chromium',
      rootDir: path.join(LOCAL_APPDATA, 'Microsoft', 'Edge', 'User Data'),
    },
  },
  {
    id: 'chrome-cache',
    name: 'Google Chrome Cache',
    category: 'browser',
    risk: 'safe',
    requiresAdmin: false,
    description:
      'Chrome HTTP, Code, and GPU shader caches across profiles (never touches cookies, logins, history, or bookmarks).',
    paths: [path.join(LOCAL_APPDATA, 'Google', 'Chrome', 'User Data')],
    browserSpec: {
      kind: 'chromium',
      rootDir: path.join(LOCAL_APPDATA, 'Google', 'Chrome', 'User Data'),
    },
  },
  {
    id: 'brave-cache',
    name: 'Brave Browser Cache',
    category: 'browser',
    risk: 'safe',
    requiresAdmin: false,
    description:
      'Brave HTTP, Code, and GPU shader caches across profiles (never touches cookies, logins, history, or bookmarks).',
    paths: [path.join(LOCAL_APPDATA, 'BraveSoftware', 'Brave-Browser', 'User Data')],
    browserSpec: {
      kind: 'chromium',
      rootDir: path.join(LOCAL_APPDATA, 'BraveSoftware', 'Brave-Browser', 'User Data'),
    },
  },
  {
    id: 'firefox-cache',
    name: 'Mozilla Firefox Cache',
    category: 'browser',
    risk: 'safe',
    requiresAdmin: false,
    description:
      'Firefox cache2, startup, and shader caches under AppData\\Local (never touches profiles in Roaming, cookies, or bookmarks).',
    paths: [path.join(LOCAL_APPDATA, 'Mozilla', 'Firefox', 'Profiles')],
    browserSpec: {
      kind: 'firefox',
      rootDir: path.join(LOCAL_APPDATA, 'Mozilla', 'Firefox', 'Profiles'),
    },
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

/** Only the Windows folder is shared. All other targets, the Recycle Bin too, belong to one account. */
function isPersonalTarget(target) {
  return CLEANER_TARGET_BASE_ROOTS.get(target.id) !== BASE_ROOT_ENTRIES.systemRoot;
}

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

/**
 * Unpacked and downloaded files often keep a "modified" date from years ago. The created and
 * changed dates show when they reached this PC, so the newest of the three decides their age.
 */
function newestDateMs(stats) {
  return Math.max(stats.mtimeMs, stats.birthtimeMs, stats.ctimeMs);
}

async function measureDirectory(dirPath, { maxEntries = 25000, minAgeMs = 0, deadlineMs = 0 } = {}) {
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

  const DIR_CONCURRENCY = 16;
  const queue = [dirPath];
  let head = 0;
  let active = 0;
  const waiters = [];
  let stop = false;

  const deadline = deadlineMs > 0 ? performance.now() + deadlineMs : Infinity;
  const wakeWaiters = (count = waiters.length) => {
    while (count > 0 && waiters.length > 0) {
      count -= 1;
      const wake = waiters.shift();
      wake();
    }
  };
  const isTimedOut = () => {
    if (performance.now() >= deadline) {
      truncated = true;
      stop = true;
      wakeWaiters();
      return true;
    }
    return false;
  };

  const worker = async () => {
    while (true) {
      if (stop || isTimedOut()) {
        wakeWaiters();
        return;
      }
      if (head >= queue.length) {
        if (active === 0) {
          stop = true;
          wakeWaiters();
          return;
        }
        await new Promise((resolve) => waiters.push(resolve));
        continue;
      }
      const current = queue[head++];
      active += 1;
      try {
        let entries;
        try {
          entries = await fs.readdir(current, { withFileTypes: true });
        } catch {
          continue;
        }

        const filePaths = [];
        for (const entry of entries) {
          if (stop || isTimedOut()) break;
          if (entry.isSymbolicLink()) continue;
          const fullPath = path.join(current, entry.name);
          if (entry.isDirectory()) {
            if (inspected >= maxEntries) {
              truncated = true;
              stop = true;
              break;
            }
            inspected += 1;
            queue.push(fullPath);
            wakeWaiters(1);
          } else if (entry.isFile()) {
            if (inspected >= maxEntries) {
              truncated = true;
              stop = true;
              break;
            }
            inspected += 1;
            filePaths.push(fullPath);
          }
        }

        if (filePaths.length > 0) {
          await runWithConcurrency(filePaths, FS_CONCURRENCY, async (fullPath) => {
            if (isTimedOut()) return;
            try {
              const st = await fs.lstat(fullPath);
              if (st.isSymbolicLink() || !st.isFile()) return;
              if (minAgeMs > 0 && now - newestDateMs(st) < minAgeMs) return;
              bytes += st.size;
              files += 1;
            } catch {
              // locked or disappeared
            }
          });
        }
      } finally {
        active -= 1;
        if (stop || (head >= queue.length && active === 0)) {
          wakeWaiters();
        } else if (head < queue.length) {
          wakeWaiters(1);
        }
      }
    }
  };

  await Promise.all(Array.from({ length: DIR_CONCURRENCY }, () => worker()));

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
    return {
      ok: true,
      exists: true,
      bytes: Number(res.data.bytes) || 0,
      files: Number(res.data.files) || 0,
      truncated: false,
    };
  }
  return { ok: false, exists: true, bytes: 0, files: 0, truncated: false };
}

/**
 * Says why Windows still needs its update downloads, or returns null when it is done with them.
 * Both answers must be a clear "no": a check that failed counts as "still needed".
 */
function describeUpdateCacheBlock({ installing, restartPending }) {
  if (installing === true) {
    return 'Windows is installing an update and needs these files. Try again when it has finished.';
  }
  if (restartPending === true) {
    return 'Windows needs a restart to finish an update or another change. Restart your PC, then try again.';
  }
  if (installing === false && restartPending === false) return null;
  return 'RigPulse could not check whether Windows is updating, so these files stay for now. Try again later.';
}

async function getBlockedReason(target) {
  if (target.id !== 'wu-cache') return null;
  const [pendingReboot, installer] = await Promise.all([
    checkPendingReboot({ timeoutMs: UPDATE_CHECK_TIMEOUT_MS }),
    runPowerShellJson(
      `
      $ErrorActionPreference = 'Stop'
      $installing = $false
      # Windows cannot be installing an update while its update service is stopped or missing
      $service = Get-Service -Name 'wuauserv' -ErrorAction SilentlyContinue
      if ($service -and $service.Status -ne 'Stopped') {
        $installing = [bool](New-Object -ComObject Microsoft.Update.Session).CreateUpdateInstaller().IsBusy
      }
      [PSCustomObject]@{ installing = $installing } | ConvertTo-Json -Compress
      `,
      { timeoutMs: UPDATE_CHECK_TIMEOUT_MS }
    ),
  ]);
  return describeUpdateCacheBlock({
    installing: installer.data?.installing,
    restartPending: pendingReboot.rebootPending,
  });
}

export async function discoverBrowserCachePaths(browserSpec, baseRootDir, baseRealPath = null) {
  if (!browserSpec?.rootDir) return [];
  try {
    const safeRoot = await verifyNoReparseAncestors(browserSpec.rootDir, baseRootDir, baseRealPath);
    if (!safeRoot) return [];
    const rootStat = await fs.lstat(browserSpec.rootDir);
    if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return [];
  } catch {
    return [];
  }

  const discovered = [];
  const tryPushDir = async (candidate) => {
    try {
      const safe = await verifyNoReparseAncestors(candidate, baseRootDir, baseRealPath);
      if (!safe) return;
      const st = await fs.lstat(candidate);
      if (!st.isSymbolicLink() && st.isDirectory()) {
        discovered.push(candidate);
      }
    } catch {
      // missing or inaccessible cache subdir
    }
  };

  let entries;
  try {
    entries = await fs.readdir(browserSpec.rootDir, { withFileTypes: true });
  } catch {
    return [];
  }

  if (browserSpec.kind === 'chromium') {
    for (const segments of CHROMIUM_ROOT_CACHE_SUBDIRS) {
      await tryPushDir(path.join(browserSpec.rootDir, ...segments));
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      if (!CHROMIUM_PROFILE_DIR_RE.test(entry.name)) continue;
      const profileDir = path.join(browserSpec.rootDir, entry.name);
      for (const segments of CHROMIUM_PROFILE_CACHE_SUBDIRS) {
        await tryPushDir(path.join(profileDir, ...segments));
      }
    }
  } else if (browserSpec.kind === 'firefox') {
    for (const entry of entries) {
      if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
      const profileDir = path.join(browserSpec.rootDir, entry.name);
      for (const segments of FIREFOX_PROFILE_CACHE_SUBDIRS) {
        await tryPushDir(path.join(profileDir, ...segments));
      }
    }
  }

  return discovered;
}

async function resolveVerifiedBaseReal(baseEntry) {
  if (!baseEntry) return null;
  try {
    const baseStat = await fs.lstat(baseEntry.rootDir);
    if (baseStat.isSymbolicLink() || !baseStat.isDirectory()) return null;
    const baseReal = await realpathNative(baseEntry.rootDir);
    if (baseEntry.startupRealPath) {
      if (normalizePathForCompare(baseReal) !== normalizePathForCompare(baseEntry.startupRealPath)) {
        return null;
      }
    } else if (typeof baseEntry.validateLivePath === 'function' && !baseEntry.validateLivePath(baseReal)) {
      return null;
    }
    return baseReal;
  } catch {
    return null;
  }
}

let cleanerScanInFlight = null;

export async function scanCleanerTargets() {
  if (cleanerScanInFlight) return cleanerScanInFlight;
  const run = scanCleanerTargetsImpl();
  cleanerScanInFlight = run;
  try {
    return await run;
  } finally {
    if (cleanerScanInFlight === run) cleanerScanInFlight = null;
  }
}

async function scanCleanerTargetsImpl() {
  const [personalBlocked, isAdmin] = await Promise.all([
    getPersonalFeaturesBlock().then(Boolean),
    checkIsAdmin(),
  ]);
  const results = await Promise.all(
    CLEANER_TARGETS.filter((t) => !personalBlocked || !isPersonalTarget(t)).map(async (target) => {
      const { browserSpec, minAgeMs = 0, ...publicTarget } = target;
      if (target.isRecycleBin) {
        const stats = await measureRecycleBin();
        return {
          ...publicTarget,
          ...stats,
        };
      }

      let totalBytes = 0;
      let totalFiles = 0;
      let anyExists = false;
      let anyTruncated = false;

      const baseEntry = CLEANER_TARGET_BASE_ROOTS.get(target.id);
      const baseReal = await resolveVerifiedBaseReal(baseEntry);
      const candidatePaths =
        browserSpec && baseEntry && baseReal
          ? await discoverBrowserCachePaths(browserSpec, baseEntry.rootDir, baseReal)
          : target.paths;

      for (const p of candidatePaths) {
        if (!baseEntry || !baseReal) continue;
        try {
          const safe = await verifyNoReparseAncestors(p, baseEntry.rootDir, baseReal);
          if (!safe) continue;
        } catch {
          continue;
        }
        const st = await measureDirectory(p, { minAgeMs });
        if (st.exists) anyExists = true;
        totalBytes += st.bytes;
        totalFiles += st.files;
        if (st.truncated) anyTruncated = true;
      }

      const canBeCleaned = totalBytes > 0 && (!target.requiresAdmin || isAdmin);

      return {
        ...publicTarget,
        paths: browserSpec && candidatePaths.length > 0 ? candidatePaths : publicTarget.paths,
        exists: anyExists,
        bytes: totalBytes,
        files: totalFiles,
        truncated: anyTruncated,
        blockedReason: canBeCleaned ? await getBlockedReason(target) : null,
      };
    })
  );

  const totalReclaimableBytes = results.reduce(
    (sum, r) => sum + (r.blockedReason || (r.requiresAdmin && !isAdmin) ? 0 : r.bytes),
    0
  );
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

  // Walk every ancestor above resolvedRoot up to the drive/filesystem root so a junction
  // planted above rootDir cannot redirect reads or deletions.
  const fsRoot = path.parse(resolvedRoot).root;
  const rootRemainder = resolvedRoot.slice(fsRoot.length);
  const rootAncestors = rootRemainder ? rootRemainder.split(path.sep).filter(Boolean) : [];
  let ancestorPath = fsRoot;
  for (let i = 0; i < rootAncestors.length - 1; i += 1) {
    ancestorPath = path.join(ancestorPath, rootAncestors[i]);
    const ancStat = await fs.lstat(ancestorPath);
    if (ancStat.isSymbolicLink() || !ancStat.isDirectory()) return false;
  }

  let current = resolvedRoot;
  const rootStat = await fs.lstat(current);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) return false;

  let lastStat = rootStat;
  const segments = rel ? rel.split(path.sep).filter(Boolean) : [];
  for (const seg of segments) {
    current = path.join(current, seg);
    const st = await fs.lstat(current);
    if (st.isSymbolicLink()) return false;
    lastStat = st;
  }

  if (rootRealPath) {
    const checkDir =
      rel === '' || lastStat.isDirectory() ? resolvedTarget : path.dirname(resolvedTarget);
    const dirReal = await realpathNative(checkDir);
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
    startupRootRealPath = null,
    validateLivePath = null,
    strictReparseCheck = true,
  } = {}
) {
  let bytesFreed = 0;
  let filesDeleted = 0;
  let skipped = 0;
  let accessDeniedCount = 0;
  let effectiveRootReal = rootRealPath;

  if (isRoot && strictReparseCheck) {
    try {
      const baseStat = await fs.lstat(rootDir);
      if (baseStat.isSymbolicLink() || !baseStat.isDirectory()) {
        return {
          bytesFreed,
          filesDeleted,
          skipped: skipped + 1,
          accessDenied: false,
          accessDeniedCount,
          error: `Refused to clean path with invalid or symlink/junction base root: ${rootDir}`,
        };
      }
      if (!effectiveRootReal) {
        effectiveRootReal = await realpathNative(rootDir);
      }
      if (startupRootRealPath) {
        if (normalizePathForCompare(effectiveRootReal) !== normalizePathForCompare(startupRootRealPath)) {
          return {
            bytesFreed,
            filesDeleted,
            skipped: skipped + 1,
            accessDenied: false,
            accessDeniedCount,
            error: `Refused to clean path because base root canonical target changed: ${rootDir}`,
          };
        }
      } else if (typeof validateLivePath === 'function' && !validateLivePath(effectiveRootReal)) {
        return {
          bytesFreed,
          filesDeleted,
          skipped: skipped + 1,
          accessDenied: false,
          accessDeniedCount,
          error: `Refused to clean path because base root failed safety policy: ${rootDir}`,
        };
      }
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return { bytesFreed, filesDeleted, skipped, accessDenied: false, accessDeniedCount, error: null };
      }
      const accessDenied = isAccessError(err);
      return {
        bytesFreed,
        filesDeleted,
        skipped,
        accessDenied,
        accessDeniedCount: accessDenied ? 1 : 0,
        error: accessDenied
          ? `Access denied: ${rootDir}`
          : err?.message || `Failed to inspect base root ${rootDir}`,
      };
    }

    try {
      const safeTargetChain = await verifyNoReparseAncestors(dirPath, rootDir, effectiveRootReal);
      if (!safeTargetChain) {
        return {
          bytesFreed,
          filesDeleted,
          skipped: skipped + 1,
          accessDenied: false,
          accessDeniedCount,
          error: `Refused to clean path with symlink/junction ancestor: ${dirPath}`,
        };
      }
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return { bytesFreed, filesDeleted, skipped, accessDenied: false, accessDeniedCount, error: null };
      }
      const accessDenied = isAccessError(err);
      if (accessDenied) accessDeniedCount += 1;
      return {
        bytesFreed,
        filesDeleted,
        skipped: skipped + 1,
        accessDenied,
        accessDeniedCount,
        error: accessDenied
          ? `Access denied verifying reparse safety for ${dirPath}`
          : `Failed to verify reparse safety for ${dirPath}`,
      };
    }
  }

  try {
    const rootStat = await fs.lstat(dirPath);
    if (rootStat.isSymbolicLink()) {
      return {
        bytesFreed,
        filesDeleted,
        skipped: skipped + 1,
        accessDenied: false,
        accessDeniedCount,
        error: isRoot ? `Refused to clean symbolic link / junction: ${dirPath}` : null,
      };
    }
    if (!rootStat.isDirectory()) {
      return { bytesFreed, filesDeleted, skipped, accessDenied: false, accessDeniedCount, error: null };
    }
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { bytesFreed, filesDeleted, skipped, accessDenied: false, accessDeniedCount, error: null };
    }
    const accessDenied = isAccessError(err);
    if (isRoot) {
      return {
        bytesFreed,
        filesDeleted,
        skipped,
        accessDenied,
        accessDeniedCount: accessDenied ? 1 : 0,
        error: accessDenied ? `Access denied: ${dirPath}` : err?.message || `Failed to inspect ${dirPath}`,
      };
    }
    return {
      bytesFreed,
      filesDeleted,
      skipped: skipped + 1,
      accessDenied: false,
      accessDeniedCount: accessDenied ? 1 : 0,
      error: null,
    };
  }

  if (strictReparseCheck && !isRoot) {
    try {
      const safeDir = await verifyNoReparseAncestors(dirPath, rootDir, effectiveRootReal);
      if (!safeDir) {
        return {
          bytesFreed,
          filesDeleted,
          skipped: skipped + 1,
          accessDenied: false,
          accessDeniedCount,
          error: isRoot ? `Refused to clean path with symlink/junction ancestor: ${dirPath}` : null,
        };
      }
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return { bytesFreed, filesDeleted, skipped, accessDenied: false, accessDeniedCount, error: null };
      }
      const accessDenied = isAccessError(err);
      if (accessDenied) accessDeniedCount += 1;
      return {
        bytesFreed,
        filesDeleted,
        skipped: skipped + 1,
        accessDenied: isRoot ? accessDenied : false,
        accessDeniedCount,
        error: isRoot
          ? accessDenied
            ? `Access denied verifying reparse safety for ${dirPath}`
            : `Failed to verify reparse safety for ${dirPath}`
          : null,
      };
    }
  }

  let entries;
  try {
    entries = await fs.readdir(dirPath, { withFileTypes: true });
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return { bytesFreed, filesDeleted, skipped, accessDenied: false, accessDeniedCount, error: null };
    }
    const accessDenied = isAccessError(err);
    if (isRoot) {
      return {
        bytesFreed,
        filesDeleted,
        skipped,
        accessDenied,
        accessDeniedCount: accessDenied ? 1 : 0,
        error: accessDenied ? `Access denied: ${dirPath}` : err?.message || `Failed to read ${dirPath}`,
      };
    }
    return {
      bytesFreed,
      filesDeleted,
      skipped: skipped + 1,
      accessDenied: false,
      accessDeniedCount: accessDenied ? 1 : 0,
      error: null,
    };
  }

  const filePaths = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue;
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      let preDirOldEnough = true;
      if (minAgeMs > 0) {
        try {
          const preDirStat = await fs.lstat(fullPath);
          if (preDirStat.isSymbolicLink()) continue;
          preDirOldEnough = now - newestDateMs(preDirStat) >= minAgeMs;
        } catch (err) {
          if (err?.code === 'ENOENT') continue;
          preDirOldEnough = false;
        }
      }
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
      accessDeniedCount += sub.accessDeniedCount || 0;
      try {
        if (strictReparseCheck) {
          const safeRm = await verifyNoReparseAncestors(fullPath, rootDir, effectiveRootReal);
          if (!safeRm) continue;
        }
        if (minAgeMs > 0 && !preDirOldEnough) {
          continue;
        }
        const dirStat = await fs.lstat(fullPath);
        if (dirStat.isSymbolicLink()) {
          continue;
        }
        await fs.rmdir(fullPath);
      } catch (err) {
        if (isAccessError(err)) accessDeniedCount += 1;
        // non-empty or locked
      }
    } else if (entry.isFile()) {
      filePaths.push(fullPath);
    }
  }

  if (filePaths.length > 0 && strictReparseCheck) {
    try {
      const safeBatchDir = await verifyNoReparseAncestors(dirPath, rootDir, effectiveRootReal);
      if (!safeBatchDir) {
        return {
          bytesFreed,
          filesDeleted,
          skipped: skipped + filePaths.length,
          accessDenied: false,
          accessDeniedCount,
          error: isRoot ? `Refused to clean path with symlink/junction ancestor: ${dirPath}` : null,
        };
      }
    } catch (err) {
      if (err?.code === 'ENOENT') {
        return { bytesFreed, filesDeleted, skipped, accessDenied: false, accessDeniedCount, error: null };
      }
      const accessDenied = isAccessError(err);
      if (accessDenied) accessDeniedCount += 1;
      return {
        bytesFreed,
        filesDeleted,
        skipped: skipped + filePaths.length,
        accessDenied: isRoot ? accessDenied : false,
        accessDeniedCount,
        error: isRoot
          ? accessDenied
            ? `Access denied verifying reparse safety for ${dirPath}`
            : `Failed to verify reparse safety for ${dirPath}`
          : null,
      };
    }
  }

  const concurrency = strictReparseCheck ? Math.min(8, FS_CONCURRENCY) : FS_CONCURRENCY;
  await runWithConcurrency(filePaths, concurrency, async (fullPath) => {
    try {
      const st = await fs.lstat(fullPath);
      if (st.isSymbolicLink() || !st.isFile()) {
        skipped += 1;
        return;
      }
      if (minAgeMs > 0 && now - newestDateMs(st) < minAgeMs) {
        skipped += 1;
        return;
      }
      if (strictReparseCheck) {
        const safeFile = await verifyNoReparseAncestors(fullPath, rootDir, effectiveRootReal);
        if (!safeFile) {
          skipped += 1;
          return;
        }
      }
      await fs.unlink(fullPath);
      bytesFreed += st.size;
      filesDeleted += 1;
    } catch (err) {
      if (isAccessError(err)) accessDeniedCount += 1;
      skipped += 1;
    }
  });

  return { bytesFreed, filesDeleted, skipped, accessDenied: false, accessDeniedCount, error: null };
}

let cleanInFlight = false;

export async function cleanSelectedTargets(targetIds) {
  const idSet = new Set(Array.isArray(targetIds) ? targetIds : []);
  const selected = CLEANER_TARGETS.filter((t) => idSet.has(t.id));

  if (selected.length === 0) {
    return { ok: false, error: 'No valid cleaner targets selected.' };
  }
  if (cleanInFlight) {
    return { ok: false, error: 'A cleanup operation is already in progress.' };
  }
  cleanInFlight = true;
  try {

  const isAdmin = await checkIsAdmin();
  const personalBlock = await getPersonalFeaturesBlock();
  const visitedPaths = new Set();
  const outcomes = [];
  let totalBytesFreed = 0;
  let totalFilesDeleted = 0;
  let totalSkipped = 0;
  let totalAccessDenied = 0;

  for (const target of selected) {
    let blockedReason;
    if (personalBlock && isPersonalTarget(target)) {
      blockedReason = personalBlock.error;
    } else if (target.requiresAdmin && !isAdmin) {
      blockedReason = 'Requires Administrator privileges.';
    } else {
      blockedReason = await getBlockedReason(target);
    }
    if (blockedReason) {
      outcomes.push({
        id: target.id,
        name: target.name,
        ok: false,
        error: blockedReason,
        bytesFreed: 0,
        filesDeleted: 0,
        skipped: 0,
        accessDeniedCount: 0,
      });
      continue;
    }

    if (target.isRecycleBin) {
      // Combine pre-measure, Clear-RecycleBin, and post-measure into one PS process (~2 fewer PS startups)
      const rbRes = await runPowerShellJson(
        `
        function Measure-Bin {
          try {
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
            return [PSCustomObject]@{ ok = $true; files = $items.Count; bytes = $bytes }
          } catch {
            return [PSCustomObject]@{ ok = $false; files = 0; bytes = 0 }
          }
        }
        $before = Measure-Bin
        $status = 'OK'
        $clearErr = $null
        try {
          Clear-RecycleBin -Force -ErrorAction Stop
        } catch {
          $msg = [string]$_.Exception.Message
          $clearErr = $msg
          $isItemNotFound = $_.Exception -is [System.Management.Automation.ItemNotFoundException]
          $isWin32Empty = ($_.Exception -is [System.ComponentModel.Win32Exception]) -and ($_.Exception.NativeErrorCode -in @(2, 3, 18, 203))
          if ($isItemNotFound -or $isWin32Empty -or (($msg -notmatch 'not\\s+empty|access\\s+is\\s+denied') -and ($msg -match 'cannot find the path|is empty|no items|0x80070002'))) {
            $status = 'EMPTY'
          } else {
            $status = 'ERROR'
          }
        }
        $after = Measure-Bin
        [PSCustomObject]@{
          status = $status
          error = $clearErr
          before = $before
          after = $after
        } | ConvertTo-Json -Depth 3 -Compress
        `,
        { timeoutMs: 25000 }
      );
      const before = rbRes.ok && rbRes.data?.before
        ? {
            ok: Boolean(rbRes.data.before.ok),
            bytes: Number(rbRes.data.before.bytes) || 0,
            files: Number(rbRes.data.before.files) || 0,
          }
        : { ok: false, bytes: 0, files: 0 };
      const after = rbRes.ok && rbRes.data?.after
        ? {
            ok: Boolean(rbRes.data.after.ok),
            bytes: Number(rbRes.data.after.bytes) || 0,
            files: Number(rbRes.data.after.files) || 0,
          }
        : { ok: false, bytes: 0, files: 0 };
      const status = rbRes.ok ? rbRes.data?.status : 'ERROR';
      const res = {
        ok: rbRes.ok && status !== 'ERROR',
        stdout: status || '',
        stderr: (rbRes.ok ? rbRes.data?.error : rbRes.error) || '',
      };
      // PowerShell 5.1 Clear-RecycleBin can throw Win32Exception (PS #6743) even after emptying
      // all items; accept 'EMPTY' when either the bin was already empty or is verified empty after.
      const binOk =
        (res.ok && res.stdout === 'OK') ||
        (res.ok &&
          res.stdout === 'EMPTY' &&
          ((before.ok && before.files === 0) || (after.ok && after.files === 0)));
      const canMeasureDelta = binOk && before.ok && after.ok;
      const freed = canMeasureDelta ? Math.max(0, before.bytes - after.bytes) : 0;
      const deleted = canMeasureDelta ? Math.max(0, before.files - after.files) : 0;
      const remaining = after.ok ? after.files : null;
      const reportedRemaining = after.ok ? after.files : 0;
      const recycleWarning =
        rbRes.ok && !after.ok
          ? 'Post-cleanup Recycle Bin verification query failed; remaining item count is unknown.'
          : null;
      totalBytesFreed += freed;
      totalFilesDeleted += deleted;
      totalSkipped += reportedRemaining;
      outcomes.push({
        id: target.id,
        name: target.name,
        ok: binOk,
        error: binOk ? null : res.stderr || 'Failed to clear Windows Recycle Bin.',
        ...(recycleWarning ? { warning: recycleWarning } : {}),
        remaining,
        bytesFreed: freed,
        filesDeleted: deleted,
        skipped: reportedRemaining,
        accessDeniedCount: 0,
      });
      continue;
    }

    const minAgeMs = target.minAgeMs ?? 0;
    let bytesFreed = 0;
    let filesDeleted = 0;
    let skipped = 0;
    let accessDenied = false;
    let accessDeniedCount = 0;
    let firstError = null;

    const baseEntry = CLEANER_TARGET_BASE_ROOTS.get(target.id);
    if (!baseEntry) {
      firstError = `Missing trusted base root for cleaner target: ${target.id}`;
    } else {
      let targetPaths = target.paths;
      if (target.browserSpec) {
        const baseReal = await resolveVerifiedBaseReal(baseEntry);
        if (!baseReal) {
          firstError = `Refused to clean browser cache because base root failed safety policy: ${baseEntry.rootDir}`;
          targetPaths = [];
        } else {
          targetPaths = await discoverBrowserCachePaths(
            target.browserSpec,
            baseEntry.rootDir,
            baseReal
          );
        }
      }
      for (const p of targetPaths) {
        const norm = normalizePathForCompare(p);
        if (visitedPaths.has(norm)) continue;
        visitedPaths.add(norm);

        const res = await cleanDirectoryContents(p, {
          minAgeMs,
          isRoot: true,
          rootDir: baseEntry.rootDir,
          startupRootRealPath: baseEntry.startupRealPath,
          validateLivePath: baseEntry.validateLivePath,
          strictReparseCheck: true,
        });
        bytesFreed += res.bytesFreed;
        filesDeleted += res.filesDeleted;
        skipped += res.skipped;
        accessDeniedCount += res.accessDeniedCount || 0;
        if (res.accessDenied) accessDenied = true;
        if (res.error && !firstError) firstError = res.error;
      }
    }

    totalBytesFreed += bytesFreed;
    totalFilesDeleted += filesDeleted;
    totalSkipped += skipped;
    totalAccessDenied += accessDeniedCount;
    const targetOk = !accessDenied && !firstError;
    outcomes.push({
      id: target.id,
      name: target.name,
      ok: targetOk,
      ...(targetOk ? {} : { accessDenied, error: firstError || 'Cleanup failed.' }),
      bytesFreed,
      filesDeleted,
      skipped,
      accessDeniedCount,
    });
  }

  await appendAuditEntry({
    category: 'cleaner',
    action: 'clean-caches',
    target: selected.map((s) => s.name).join(', '),
    summary: `Cleaned ${selected.length} target(s): freed ${(totalBytesFreed / (1024 * 1024)).toFixed(1)} MB (${totalFilesDeleted} files, ${totalSkipped} locked/skipped)`,
    after: {
      totalBytesFreed,
      totalFilesDeleted,
      totalSkipped,
      totalAccessDenied,
      targets: selected.map((s) => s.id),
    },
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
    totalAccessDenied,
    outcomes,
  };
  } finally {
    cleanInFlight = false;
  }
}
