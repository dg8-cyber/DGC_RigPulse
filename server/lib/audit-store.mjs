import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  checkIsAdminStrict,
  escapePsSingleQuoted,
  runExe,
  runPowerShell,
  windowsProgram,
} from './ps.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../..');
// Looked up once, because "scoop cleanup" takes the link of an older version away, even if that is still open
const SCOOP_DATA_DIR = findScoopDataDir(PROJECT_ROOT);
const LEGACY_DATA_DIR = SCOOP_DATA_DIR ?? path.join(PROJECT_ROOT, 'data');
const ICACLS_EXE = windowsProgram('System32', 'icacls.exe');
const TRUSTED_ADMIN_SIDS = new Set(['S-1-5-32-544', 'S-1-5-18']);
const MAX_CORRUPT_BACKUPS = 5;
const MAX_RECENT_ENTRIES = 500;
const MAX_ENTRIES = 2000;

function getAdminDirOverride() {
  const raw = process.env.DGC_RIGPULSE_ADMIN_DIR;
  return typeof raw === 'string' ? raw.trim() : '';
}

function hasAdminDirOverride() {
  return Boolean(getAdminDirOverride());
}

export function resolveProtectedAdminRoot() {
  const customAdminDir = getAdminDirOverride();
  if (customAdminDir) {
    return path.resolve(customAdminDir);
  }
  if (process.platform === 'win32') {
    const programData = (process.env.ProgramData || '').trim() || 'C:\\ProgramData';
    return path.join(programData, 'DGC_RigPulse', 'secure');
  }
  return path.join(resolveDataDir(), 'secure');
}

/**
 * Scoop keeps an app's data away from its program files, and puts a link in place of the data folder:
 *
 *   <scoop>\apps\<app>\<version>\data  ->  <scoop>\persist\<app>\data
 *
 * RigPulse runs as administrator and refuses links, because they could lead it to write anywhere. It
 * accepts this one if it really leads to that folder, and then works with the folder and not with the link.
 * The launcher has the same rule (FindPortableDataDir).
 */
export function findScoopDataDir(rootDir) {
  try {
    const realRoot = fsSync.realpathSync.native(rootDir);
    const realDataDir = fsSync.realpathSync.native(path.join(rootDir, 'data'));
    const [, scoop, app] = /^(.+)[\\/]apps[\\/]([^\\/]+)[\\/][^\\/]+$/i.exec(realRoot) ?? [];
    if (!scoop) return null;
    return path.relative(path.join(scoop, 'persist', app, 'data'), realDataDir) === '' ? realDataDir : null;
  } catch {
    return null; // Without a data folder there is no link either
  }
}

/**
 * The two folders above Scoop's data folder, if that is the one in question. Windows keeps the folders in
 * place that the app runs from, but these could be swapped for links while it is open. So they are checked
 * whenever the data folder is.
 */
export function foldersAboveScoopData(dir) {
  return dir === SCOOP_DATA_DIR ? [path.dirname(path.dirname(dir)), path.dirname(dir)] : [];
}

export async function assertNotReparsePoint(targetPath, { rejectHardlinks = false } = {}) {
  for (const folder of foldersAboveScoopData(targetPath)) await assertNotReparsePoint(folder);
  try {
    const st = await fs.lstat(targetPath);
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing symbolic link / reparse point at ${targetPath}`);
    }
    if (rejectHardlinks && st.isFile() && st.nlink > 1) {
      throw new Error(`Refusing hardlinked security file at ${targetPath}`);
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
}

/**
 * Refuses files and folders that a standard user may have put in place before RigPulse locked them.
 * One helper program checks the whole list. Items that don't exist yet are fine.
 */
async function assertOwnedByAdmins(paths) {
  const existing = [];
  for (const targetPath of paths) {
    try {
      await fs.lstat(targetPath);
      existing.push(targetPath);
    } catch (err) {
      if (err?.code !== 'ENOENT') throw err;
    }
  }
  if (existing.length === 0) return;
  const list = existing.map((p) => `'${escapePsSingleQuoted(p)}'`).join(', ');
  const res = await runPowerShell(
    `foreach ($p in @(${list})) { ` +
      `(Get-Acl -LiteralPath $p -ErrorAction Stop).GetOwner([System.Security.Principal.SecurityIdentifier]).Value }`,
    { timeoutMs: 8_000 }
  );
  if (!res.ok) {
    throw new Error(`Unable to verify owner SID of ${existing.join(', ')}: ${res.stderr || 'Get-Acl failed'}`);
  }
  // A missing or unexpected line leaves an item without a trusted owner, so that is refused too.
  const owners = res.stdout.split(/\r?\n/).map((line) => line.trim());
  const untrusted = existing.find((_, idx) => !TRUSTED_ADMIN_SIDS.has(owners[idx]));
  if (untrusted) {
    throw new Error(`Refusing untrusted item not owned by Administrators/SYSTEM at ${untrusted}.`);
  }
}

async function lockWindowsAdminDirectory(dirPath) {
  await assertNotReparsePoint(dirPath);
  // Use /L (operate on link itself, never traverse) and omit /T so ownership changes never walk untrusted subtrees
  const ownRes = await runExe(ICACLS_EXE, [dirPath, '/setowner', '*S-1-5-32-544', '/L'], {
    timeoutMs: 10_000,
  });
  if (!ownRes.ok) {
    throw new Error(`Failed to set Administrator ownership on ${dirPath}: ${ownRes.stderr || 'icacls failed'}`);
  }
  // Rebuild DACL cleanly from a fresh DirectorySecurity so no pre-existing explicit non-admin ACEs survive
  const safePath = escapePsSingleQuoted(dirPath);
  const aclRes = await runPowerShell(
    `$p = '${safePath}'; ` +
      `$item = Get-Item -LiteralPath $p -Force; ` +
      `if (($item.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) { throw "Refusing reparse point: $p" }; ` +
      `$sec = New-Object System.Security.AccessControl.DirectorySecurity; ` +
      `$admins = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-32-544'); ` +
      `$system = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-18'); ` +
      `$sec.SetOwner($admins); ` +
      `$sec.SetAccessRuleProtection($true, $false); ` +
      `$inherit = [System.Security.AccessControl.InheritanceFlags]::ContainerInherit -bor [System.Security.AccessControl.InheritanceFlags]::ObjectInherit; ` +
      `$prop = [System.Security.AccessControl.PropagationFlags]::None; ` +
      `$allow = [System.Security.AccessControl.AccessControlType]::Allow; ` +
      `$full = [System.Security.AccessControl.FileSystemRights]::FullControl; ` +
      `$sec.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($admins, $full, $inherit, $prop, $allow))); ` +
      `$sec.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($system, $full, $inherit, $prop, $allow))); ` +
      `[System.IO.Directory]::SetAccessControl($p, $sec)`,
    { timeoutMs: 10_000 }
  );
  if (!aclRes.ok) {
    throw new Error(`Failed to lock Administrator ACL on ${dirPath}: ${aclRes.stderr || 'SetAccessControl failed'}`);
  }
}

/**
 * The folders that this run has already checked and locked, with their identity at that moment.
 * Only administrators can change a locked folder, so the slow part (a new helper program for every
 * step) runs once per folder instead of several times per change. A folder that was replaced since
 * has another identity, and is checked and locked again.
 */
const lockedDirs = new Map();

async function readDirIdentity(dir) {
  try {
    const st = await fs.lstat(dir, { bigint: true });
    return st.isDirectory() ? `${st.dev}:${st.ino}:${st.birthtimeNs}` : null;
  } catch (err) {
    if (err?.code === 'ENOENT') return null;
    throw err;
  }
}

async function isStillLocked(dir) {
  const identity = await readDirIdentity(dir);
  return identity !== null && lockedDirs.get(dir) === identity;
}

/**
 * Ensures an Administrator-only ACL directory exists under %ProgramData%\DGC_RigPulse\secure
 * (or DGC_RIGPULSE_ADMIN_DIR override in tests), rejecting reparse points and failing closed on ACL errors.
 * Afterwards the signing key and the list of undone changes in it can be trusted too.
 */
export async function ensureProtectedAdminDir(subdir = '') {
  const root = resolveProtectedAdminRoot();
  const parent = path.dirname(root);
  const enforceAcl = process.platform === 'win32' && !hasAdminDirOverride();

  const dirs = [parent, root];
  if (subdir) {
    const full = path.resolve(root, subdir);
    const rel = path.relative(root, full);
    const relSegments = rel.split(/[\\/]/).filter(Boolean);
    if (!rel || rel === '.' || relSegments.includes('..') || path.isAbsolute(rel)) {
      throw new Error(`Invalid protected admin subdirectory: ${subdir}`);
    }
    for (const seg of relSegments) {
      dirs.push(path.join(dirs.at(-1), seg));
    }
  }

  const securityFiles = [path.join(root, 'audit-key.bin'), path.join(root, 'reverted-ids.json')];
  const assertNoLinks = async () => {
    for (const dir of dirs) await assertNotReparsePoint(dir);
    for (const file of securityFiles) await assertNotReparsePoint(file, { rejectHardlinks: true });
  };

  // Verify reparse safety and existing owner on parent, root, every cumulative subdir segment,
  // and core security files BEFORE mutating any ACLs or creating directories so pre-planted
  // non-admin items and intermediate junctions are rejected.
  await assertNoLinks();
  const toLock = [];
  if (enforceAcl) {
    for (const dir of dirs) {
      if (!(await isStillLocked(dir))) toLock.push(dir);
    }
  }
  const locksRoot = toLock.includes(root);
  await assertOwnedByAdmins(locksRoot ? [...toLock, ...securityFiles] : toLock);

  for (const dir of dirs) {
    await fs.mkdir(dir, { recursive: true });
    await assertNotReparsePoint(dir);
    if (toLock.includes(dir)) await lockWindowsAdminDirectory(dir);
  }

  if (locksRoot) {
    // Check the files once more now that only administrators can add any, so that one planted
    // between the first check and the lock is refused as well.
    await assertNoLinks();
    await assertOwnedByAdmins(securityFiles);
  }
  for (const dir of toLock) lockedDirs.set(dir, await readDirIdentity(dir));
  return dirs.at(-1);
}

let cachedAuditHmacKey = null;

async function readKeyFingerprint(keyPath) {
  try {
    const st = await fs.lstat(keyPath, { bigint: true });
    if (st.isSymbolicLink() || !st.isFile() || st.nlink > 1n) {
      return null;
    }
    return {
      dev: st.dev,
      ino: st.ino,
      size: st.size,
      mtimeNs: st.mtimeNs,
      ctimeNs: st.ctimeNs,
    };
  } catch {
    return null;
  }
}

function isSameKeyFingerprint(a, b) {
  return (
    Boolean(a && b) &&
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.size === b.size &&
    a.mtimeNs === b.mtimeNs &&
    a.ctimeNs === b.ctimeNs
  );
}

async function cacheAuditHmacKey(keyPath, key) {
  const fingerprint = await readKeyFingerprint(keyPath);
  if (fingerprint) {
    cachedAuditHmacKey = { keyPath, key, fingerprint };
  } else {
    cachedAuditHmacKey = null;
  }
}

async function getAuditHmacKey() {
  const root = resolveProtectedAdminRoot();
  const keyPath = path.join(root, 'audit-key.bin');
  if (cachedAuditHmacKey && cachedAuditHmacKey.keyPath === keyPath) {
    const currentFp = await readKeyFingerprint(keyPath);
    if (isSameKeyFingerprint(cachedAuditHmacKey.fingerprint, currentFp)) {
      return cachedAuditHmacKey.key;
    }
    cachedAuditHmacKey = null;
  } else if (cachedAuditHmacKey) {
    cachedAuditHmacKey = null;
  }

  // Refuses a key that a standard user planted before the first elevated launch.
  await ensureProtectedAdminDir();
  try {
    const existing = await fs.readFile(keyPath);
    if (existing.length >= 32) {
      const key = existing.subarray(0, 32);
      await cacheAuditHmacKey(keyPath, key);
      return key;
    }
    // Cut short, for example by a full disk during the first save. A short key is never used, so
    // replace it. Otherwise no change could be signed, and so none could be made, ever again.
    await fs.unlink(keyPath);
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  const key = crypto.randomBytes(32);
  try {
    await fs.writeFile(keyPath, key, { flag: 'wx', mode: 0o600, flush: true });
    await cacheAuditHmacKey(keyPath, key);
    return key;
  } catch (err) {
    if (err?.code === 'EEXIST') {
      // Another administrator process saved a key at the same moment, so use that one.
      await assertNotReparsePoint(keyPath, { rejectHardlinks: true });
      const existing = await fs.readFile(keyPath);
      if (existing.length < 32) {
        throw new Error(
          `Corrupted or truncated audit-key.bin (${existing.length} bytes) at ${keyPath}; refusing weak HMAC key.`
        );
      }
      const existingKey = existing.subarray(0, 32);
      await cacheAuditHmacKey(keyPath, existingKey);
      return existingKey;
    }
    await fs.unlink(keyPath).catch(() => {});
    throw err;
  }
}

/**
 * Signs what a history entry says as well as what it restores, so neither can be edited unnoticed.
 * Version 1 (RigPulse 1.4.0 and earlier) left out the wording. It is only used to check old entries.
 */
export function computeAuditRecordHmac(record, keyBuffer, { version = 2 } = {}) {
  const canonical = JSON.stringify({
    id: record.id,
    timestamp: record.timestamp,
    category: record.category,
    action: record.action,
    target: record.target,
    before: record.before ?? null,
    after: record.after ?? null,
    reversible: Boolean(record.reversible),
    ...(version === 1
      ? {}
      : { version, summary: record.summary ?? '', details: record.details ?? null }),
  });
  return crypto.createHmac('sha256', keyBuffer).update(canonical, 'utf8').digest('hex');
}

async function readProtectedRevertedIdsWithDir() {
  const secureDir = await ensureProtectedAdminDir();
  const filePath = path.join(secureDir, 'reverted-ids.json');
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      throw new Error('Corrupted reverted-ids.json: expected JSON array.');
    }
    return { secureDir, ids: new Set(parsed.filter((v) => typeof v === 'string')) };
  } catch (err) {
    if (err?.code === 'ENOENT') return { secureDir, ids: new Set() };
    throw err;
  }
}

async function readProtectedRevertedIds() {
  const { ids } = await readProtectedRevertedIdsWithDir();
  return ids;
}

let revertedWriteQueue = Promise.resolve();

export async function renameWithRetry(src, dest) {
  const delays = [25, 50, 100, 200];
  for (let attempt = 0; ; attempt += 1) {
    try {
      await fs.rename(src, dest);
      return;
    } catch (err) {
      const code = err?.code;
      if ((code === 'EBUSY' || code === 'EPERM' || code === 'EACCES') && attempt < delays.length) {
        await new Promise((r) => setTimeout(r, delays[attempt]));
        continue;
      }
      throw err;
    }
  }
}

export function recordProtectedRevertedId(id) {
  if (!id || typeof id !== 'string') return Promise.resolve();
  const next = revertedWriteQueue.then(async () => {
    const { secureDir, ids: existing } = await readProtectedRevertedIdsWithDir();
    const filePath = path.join(secureDir, 'reverted-ids.json');
    existing.add(id);
    const list = Array.from(existing);
    const tmp = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      await fs.writeFile(tmp, JSON.stringify(list) + '\n', { encoding: 'utf8', mode: 0o600 });
      await renameWithRetry(tmp, filePath);
    } catch (err) {
      await fs.unlink(tmp).catch(() => {});
      throw err;
    }
  });
  revertedWriteQueue = next.catch(() => {});
  return next;
}

export function hasAuditIntegritySignature(entry) {
  return typeof entry?.integrity === 'string' && /^[a-f0-9]{64}$/i.test(entry.integrity);
}

export async function verifyAuditEntryIntegrity(entry) {
  if (!entry || typeof entry !== 'object') {
    return { ok: false, error: 'Invalid audit entry.' };
  }
  const sig = typeof entry.integrity === 'string' ? entry.integrity : '';
  if (!hasAuditIntegritySignature(entry)) {
    return {
      ok: false,
      error:
        'Audit entry lacks an Administrator integrity signature and cannot be automatically reverted in Admin mode.',
    };
  }
  try {
    const revertedIds = await readProtectedRevertedIds();
    if (typeof entry.id === 'string' && revertedIds.has(entry.id)) {
      return {
        ok: false,
        alreadyReverted: true,
        error: 'This rollback entry was already reverted and cannot be replayed.',
      };
    }
    const key = await getAuditHmacKey();
    const match = [2, 1].some((version) =>
      crypto.timingSafeEqual(
        Buffer.from(sig.toLowerCase(), 'utf8'),
        Buffer.from(computeAuditRecordHmac(entry, key, { version }), 'utf8')
      )
    );
    if (!match) {
      return {
        ok: false,
        error:
          'This history entry failed its integrity check, so RigPulse will not use it. It was edited outside RigPulse, or the signing key has been replaced since.',
      };
    }
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Unable to verify audit entry integrity.',
    };
  }
}

export function resolveDataDir() {
  const envOverride = process.env.DGC_RIGPULSE_DATA_DIR || process.env.RIGPULSE_DATA_DIR;
  if (envOverride && envOverride.trim()) {
    return path.resolve(envOverride.trim());
  }
  // Portable mode marker beside DGC_RigPulse.exe keeps all state self-contained in ./data
  if (fsSync.existsSync(path.join(PROJECT_ROOT, 'portable.txt'))) {
    return LEGACY_DATA_DIR;
  }
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'DGC_RigPulse');
  }
  return LEGACY_DATA_DIR;
}

const DATA_DIR = resolveDataDir();
const AUDIT_FILE = path.join(DATA_DIR, 'audit-log.json');

let writeQueue = Promise.resolve();
let migratedLegacy = false;

async function pruneCorruptBackups(dir, baseName) {
  try {
    const prefix = `${baseName}.corrupt.`;
    const names = (await fs.readdir(dir)).filter((n) => n.startsWith(prefix)).sort().reverse();
    for (const stale of names.slice(MAX_CORRUPT_BACKUPS)) {
      await fs.unlink(path.join(dir, stale)).catch(() => {});
    }
  } catch {
    // ignore cleanup failures
  }
}

async function ensureStoreUnlocked() {
  await assertNotReparsePoint(DATA_DIR);
  await fs.mkdir(DATA_DIR, { recursive: true });
  await assertNotReparsePoint(AUDIT_FILE);
  try {
    await fs.access(AUDIT_FILE);
    return;
  } catch (accessErr) {
    if (accessErr?.code !== 'ENOENT') {
      throw accessErr;
    }
    // One-time non-destructive migration from legacy RigPulse app data or repo-local data/audit-log.json.
    // Skip legacy migration when an explicit data dir env override is configured or in portable/Scoop mode
    // so portable copies stay strictly self-contained.
    const hasEnvOverride = Boolean(
      (process.env.DGC_RIGPULSE_DATA_DIR || process.env.RIGPULSE_DATA_DIR || '').trim()
    );
    const isPortable = fsSync.existsSync(path.join(PROJECT_ROOT, 'portable.txt'));
    if (!migratedLegacy && !hasEnvOverride && !isPortable) {
      migratedLegacy = true;
      const legacyCandidates = [];
      if (process.platform === 'win32') {
        const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
        legacyCandidates.push(path.join(localAppData, 'RigPulse', 'audit-log.json'));
      }
      if (path.resolve(DATA_DIR) !== path.resolve(LEGACY_DATA_DIR)) {
        legacyCandidates.push(path.join(LEGACY_DATA_DIR, 'audit-log.json'));
      }
      for (const candidate of legacyCandidates) {
        if (path.resolve(candidate) === path.resolve(AUDIT_FILE)) continue;
        try {
          await assertNotReparsePoint(candidate);
          await fs.copyFile(candidate, AUDIT_FILE, fsSync.constants.COPYFILE_EXCL);
          return;
        } catch (copyErr) {
          if (copyErr?.code === 'EEXIST') {
            return;
          }
          // Try next legacy path
        }
      }
    }
    try {
      await fs.writeFile(AUDIT_FILE, '[]\n', { encoding: 'utf8', flag: 'wx' });
    } catch (writeErr) {
      if (writeErr?.code !== 'EEXIST') {
        throw writeErr;
      }
    }
  }
}

async function ensureStore({ insideWriteQueue = false } = {}) {
  await assertNotReparsePoint(DATA_DIR);
  await fs.mkdir(DATA_DIR, { recursive: true });
  await assertNotReparsePoint(AUDIT_FILE);
  try {
    await fs.access(AUDIT_FILE);
    return;
  } catch (accessErr) {
    if (accessErr?.code !== 'ENOENT') {
      throw accessErr;
    }
  }
  if (insideWriteQueue) {
    await ensureStoreUnlocked();
    return;
  }
  const next = writeQueue.then(() => ensureStoreUnlocked());
  writeQueue = next.catch(() => {});
  await next;
}

async function quarantineCorruptAuditFileUnlocked() {
  let raw = '';
  try {
    raw = await fs.readFile(AUDIT_FILE, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return [];
    throw err;
  }
  if (!raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    const backupPath = `${AUDIT_FILE}.corrupt.${Date.now()}.${crypto.randomBytes(4).toString('hex')}`;
    try {
      await renameWithRetry(AUDIT_FILE, backupPath);
    } catch {
      await fs.copyFile(AUDIT_FILE, backupPath).catch(() => {});
    }
    await pruneCorruptBackups(DATA_DIR, path.basename(AUDIT_FILE));
    // Never resurrect stale legacy RigPulse history on the next read after quarantining a corrupt active store.
    migratedLegacy = true;
    await fs.writeFile(AUDIT_FILE, '[]\n', { encoding: 'utf8', flag: 'wx' }).catch(() => {});
    return [];
  }
}

export async function readAuditEntries({ insideWriteQueue = false } = {}) {
  await ensureStore({ insideWriteQueue });
  let raw = '';
  try {
    raw = await fs.readFile(AUDIT_FILE, 'utf8');
  } catch (err) {
    if (err?.code === 'ENOENT') return [];
    throw err;
  }
  if (!raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    if (insideWriteQueue) {
      return quarantineCorruptAuditFileUnlocked();
    }
    const next = writeQueue.then(() => quarantineCorruptAuditFileUnlocked());
    writeQueue = next.catch(() => {});
    return next;
  }
}

async function writeAuditEntries(entries) {
  await ensureStore({ insideWriteQueue: true });
  await assertNotReparsePoint(AUDIT_FILE);
  const tempFile = `${AUDIT_FILE}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    await fs.writeFile(tempFile, JSON.stringify(entries, null, 2) + '\n', {
      encoding: 'utf8',
      flush: true,
    });
    await renameWithRetry(tempFile, AUDIT_FILE);
  } catch (err) {
    await fs.unlink(tempFile).catch(() => {});
    throw err;
  }
}

/** Keeps the newest entries, and older ones for as long as they can still be undone. */
function trimAuditEntries(entries) {
  const older = entries.slice(MAX_RECENT_ENTRIES).filter((e) => e?.reversible && e.status !== 'reverted');
  return [...entries.slice(0, MAX_RECENT_ENTRIES), ...older].slice(0, MAX_ENTRIES);
}

export function appendAuditEntry(entry) {
  const record = {
    id: `aud_${Date.now().toString(36)}_${crypto.randomBytes(3).toString('hex')}`,
    timestamp: new Date().toISOString(),
    category: entry.category ?? 'system',
    action: entry.action ?? 'unknown',
    target: entry.target ?? '',
    summary: entry.summary ?? '',
    before: entry.before ?? null,
    after: entry.after ?? null,
    reversible: Boolean(entry.reversible),
    revertedAt: null,
    status: entry.status ?? 'applied',
    details: entry.details ?? null,
  };

  const next = writeQueue.then(async () => {
    try {
      if (await checkIsAdminStrict()) {
        const key = await getAuditHmacKey();
        record.integrity = computeAuditRecordHmac(record, key);
      }
    } catch (err) {
      // An unsigned undo record would be refused later, so don't save one that looks usable.
      // Log-only entries can't be undone anyway and are kept without a signature.
      if (record.reversible) throw err;
    }
    const entries = await readAuditEntries({ insideWriteQueue: true });
    entries.unshift(record);
    await writeAuditEntries(trimAuditEntries(entries));
    return record;
  });
  writeQueue = next.catch(() => {});
  return next;
}

function rewriteAuditEntries(rewrite) {
  const next = writeQueue.then(async () => {
    const entries = await readAuditEntries({ insideWriteQueue: true });
    await writeAuditEntries(rewrite(entries));
  });
  writeQueue = next.catch(() => {});
  return next;
}

const changesInProgress = new Set();

/** True while RigPulse is still making the change that this history entry describes. */
export function isChangeInProgress(id) {
  return changesInProgress.has(id);
}

/** Says in plain words why the history could not be saved. */
export function describeSaveFailure(err) {
  if (err?.code === 'ENOSPC') {
    return 'The disk is full. Free up some space, then try again.';
  }
  if (['EACCES', 'EPERM', 'EBUSY', 'EROFS'].includes(err?.code)) {
    return `Windows did not let RigPulse write to ${err.path ? path.dirname(err.path) : DATA_DIR}.`;
  }
  return `Reason: ${err instanceof Error ? err.message : 'unknown error'}`;
}

/**
 * Makes a change to Windows, but only after its undo record has been saved (and signed when
 * elevated). If the record can't be saved, `change` never runs. If the change fails and
 * `isUnchanged` confirms that the setting still has its old value, the record is taken out again.
 * In any other case it stays, so that whatever did change can be undone.
 */
export async function makeRecordedChange(entry, { change, isUnchanged }) {
  let record;
  try {
    record = await appendAuditEntry({ ...entry, status: 'pending' });
  } catch (err) {
    return {
      ok: false,
      status: 500,
      error: `Nothing was changed, because RigPulse could not save how to undo it. ${describeSaveFailure(err)}`,
    };
  }

  changesInProgress.add(record.id);
  try {
    let result;
    try {
      result = await change();
    } catch (err) {
      result = { ok: false, status: 500, error: err instanceof Error ? err.message : 'The change failed.' };
    }
    if (result.ok) {
      // If this save fails the entry stays "pending", which can still be undone.
      await rewriteAuditEntries((entries) =>
        entries.map((e) => (e.id === record.id ? { ...e, status: 'applied' } : e))
      ).catch(() => {});
      return result;
    }
    if (await isUnchanged().catch(() => false)) {
      await rewriteAuditEntries((entries) => entries.filter((e) => e.id !== record.id)).catch(() => {});
      return result;
    }
    return {
      ...result,
      error: `${result.error} The setting may have changed anyway.${record.reversible ? ' You can put it back in Safety & Updates.' : ''}`,
    };
  } finally {
    changesInProgress.delete(record.id);
  }
}

export function markAuditReverted(id) {
  const next = writeQueue.then(async () => {
    const isAdmin = await checkIsAdminStrict();
    const entries = await readAuditEntries({ insideWriteQueue: true });
    const target = entries.find((e) => e.id === id);
    const hasIntegritySig = hasAuditIntegritySignature(target);
    if (isAdmin || hasIntegritySig) {
      await recordProtectedRevertedId(id);
    }
    if (target) {
      target.revertedAt = new Date().toISOString();
      target.status = 'reverted';
      await writeAuditEntries(entries);
    }
  });
  writeQueue = next.catch(() => {});
  return next;
}

export function getDataDir() {
  return DATA_DIR;
}
