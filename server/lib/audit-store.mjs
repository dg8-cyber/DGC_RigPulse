import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { checkIsAdminStrict, escapePsSingleQuoted, runExe, runPowerShell } from './ps.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../..');
const LEGACY_DATA_DIR = path.join(PROJECT_ROOT, 'data');
const SYSTEM_ROOT = process.env.SystemRoot || 'C:\\Windows';
const ICACLS_EXE =
  process.platform === 'win32' ? path.join(SYSTEM_ROOT, 'System32', 'icacls.exe') : 'icacls.exe';
const TRUSTED_ADMIN_SIDS = new Set(['S-1-5-32-544', 'S-1-5-18']);
const MAX_CORRUPT_BACKUPS = 5;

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

export async function assertNotReparsePoint(targetPath, { rejectHardlinks = false } = {}) {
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

async function verifyWindowsAdminOwner(targetPath) {
  if (process.platform !== 'win32' || hasAdminDirOverride()) return true;
  try {
    await fs.lstat(targetPath);
  } catch (err) {
    if (err?.code === 'ENOENT') return true;
    throw err;
  }
  const safePath = escapePsSingleQuoted(targetPath);
  const res = await runPowerShell(
    `$acl = Get-Acl -LiteralPath '${safePath}'; ` +
      `$sid = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value; ` +
      `Write-Output $sid`,
    { timeoutMs: 8_000 }
  );
  if (!res.ok) {
    throw new Error(`Unable to verify owner SID of ${targetPath}: ${res.stderr || 'Get-Acl failed'}`);
  }
  return TRUSTED_ADMIN_SIDS.has(res.stdout.trim());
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
 * Ensures an Administrator-only ACL directory exists under %ProgramData%\DGC_RigPulse\secure
 * (or DGC_RIGPULSE_ADMIN_DIR override in tests), rejecting reparse points and failing closed on ACL errors.
 */
export async function ensureProtectedAdminDir(subdir = '') {
  const root = resolveProtectedAdminRoot();
  const parent = path.dirname(root);
  const enforceAcl = process.platform === 'win32' && !hasAdminDirOverride();

  let full = null;
  const subdirChain = [];
  if (subdir) {
    full = path.resolve(root, subdir);
    const rel = path.relative(root, full);
    const relSegments = rel.split(/[\\/]/).filter(Boolean);
    if (!rel || rel === '.' || relSegments.includes('..') || path.isAbsolute(rel)) {
      throw new Error(`Invalid protected admin subdirectory: ${subdir}`);
    }
    let current = root;
    for (const seg of relSegments) {
      current = path.join(current, seg);
      subdirChain.push(current);
    }
  }

  // Verify reparse safety and existing owner on parent, root, every cumulative subdir segment,
  // and core security files BEFORE mutating any ACLs or creating directories so pre-planted
  // non-admin items and intermediate junctions are rejected.
  const dirsToVerify = [parent, root, ...subdirChain];
  for (const dir of dirsToVerify) {
    await assertNotReparsePoint(dir);
    if (enforceAcl && !(await verifyWindowsAdminOwner(dir))) {
      throw new Error(
        `Refusing untrusted protected directory not owned by Administrators/SYSTEM at ${dir}.`
      );
    }
  }
  for (const secFile of [path.join(root, 'audit-key.bin'), path.join(root, 'reverted-ids.json')]) {
    await assertNotReparsePoint(secFile, { rejectHardlinks: true });
    if (enforceAcl && !(await verifyWindowsAdminOwner(secFile))) {
      throw new Error(
        `Refusing untrusted security file not owned by Administrators/SYSTEM at ${secFile}.`
      );
    }
  }

  await fs.mkdir(parent, { recursive: true });
  await assertNotReparsePoint(parent);
  if (enforceAcl) {
    await lockWindowsAdminDirectory(parent);
  }

  await fs.mkdir(root, { recursive: true });
  await assertNotReparsePoint(root);
  if (enforceAcl) {
    await lockWindowsAdminDirectory(root);
  }

  if (!full) return root;
  for (const dir of subdirChain) {
    await fs.mkdir(dir, { recursive: true });
    await assertNotReparsePoint(dir);
    if (enforceAcl) {
      await lockWindowsAdminDirectory(dir);
    }
  }
  return full;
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

  // Verify pre-existing key owner BEFORE taking ownership via icacls so a standard user
  // cannot pre-plant a known key in %ProgramData% prior to first elevated launch.
  await assertNotReparsePoint(keyPath, { rejectHardlinks: true });
  if (!(await verifyWindowsAdminOwner(keyPath))) {
    throw new Error(
      `Refusing untrusted audit-key.bin not owned by Administrators/SYSTEM at ${keyPath}.`
    );
  }

  const secureDir = await ensureProtectedAdminDir();
  const lockedKeyPath = path.join(secureDir, 'audit-key.bin');
  // Re-verify reparse/hardlink safety and owner AFTER directory locking to close the pre-lock TOCTOU window
  await assertNotReparsePoint(lockedKeyPath, { rejectHardlinks: true });
  if (!(await verifyWindowsAdminOwner(lockedKeyPath))) {
    throw new Error(
      `Refusing untrusted audit-key.bin not owned by Administrators/SYSTEM at ${lockedKeyPath}.`
    );
  }
  try {
    const existing = await fs.readFile(lockedKeyPath);
    if (existing.length >= 32) {
      const key = existing.subarray(0, 32);
      await cacheAuditHmacKey(lockedKeyPath, key);
      return key;
    }
    // Cut short, for example by a full disk during the first save. A short key is never used, so
    // replace it. Otherwise no change could be signed, and so none could be made, ever again.
    await fs.unlink(lockedKeyPath);
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  const key = crypto.randomBytes(32);
  try {
    await fs.writeFile(lockedKeyPath, key, { flag: 'wx', mode: 0o600, flush: true });
    await cacheAuditHmacKey(lockedKeyPath, key);
    return key;
  } catch (err) {
    if (err?.code === 'EEXIST') {
      await assertNotReparsePoint(lockedKeyPath, { rejectHardlinks: true });
      if (!(await verifyWindowsAdminOwner(lockedKeyPath))) {
        throw new Error(
          `Refusing untrusted audit-key.bin not owned by Administrators/SYSTEM at ${lockedKeyPath}.`
        );
      }
      const existing = await fs.readFile(lockedKeyPath);
      if (existing.length < 32) {
        throw new Error(
          `Corrupted or truncated audit-key.bin (${existing.length} bytes) at ${lockedKeyPath}; refusing weak HMAC key.`
        );
      }
      const existingKey = existing.subarray(0, 32);
      await cacheAuditHmacKey(lockedKeyPath, existingKey);
      return existingKey;
    }
    await fs.unlink(lockedKeyPath).catch(() => {});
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
  const enforceAcl = process.platform === 'win32' && !hasAdminDirOverride();
  const root = resolveProtectedAdminRoot();
  const prePath = path.join(root, 'reverted-ids.json');
  await assertNotReparsePoint(prePath, { rejectHardlinks: true });
  if (enforceAcl && !(await verifyWindowsAdminOwner(prePath))) {
    throw new Error(
      `Refusing untrusted reverted-ids.json not owned by Administrators/SYSTEM at ${prePath}.`
    );
  }
  const secureDir = await ensureProtectedAdminDir();
  const filePath = path.join(secureDir, 'reverted-ids.json');
  await assertNotReparsePoint(filePath, { rejectHardlinks: true });
  if (enforceAcl && !(await verifyWindowsAdminOwner(filePath))) {
    throw new Error(
      `Refusing untrusted reverted-ids.json not owned by Administrators/SYSTEM at ${filePath}.`
    );
  }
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
    // Verify pre-existing reverted-ids.json owner & reparse safety BEFORE locking directories
    const { secureDir, ids: existing } = await readProtectedRevertedIdsWithDir();
    const filePath = path.join(secureDir, 'reverted-ids.json');
    await assertNotReparsePoint(filePath, { rejectHardlinks: true });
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
    // One-time non-destructive migration from legacy RigPulse app data or repo-local data/audit-log.json
    // Skip legacy migration when an explicit data dir env override is configured (e.g., tests/custom paths).
    const hasEnvOverride = Boolean(
      (process.env.DGC_RIGPULSE_DATA_DIR || process.env.RIGPULSE_DATA_DIR || '').trim()
    );
    if (!migratedLegacy && !hasEnvOverride) {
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
    // Keep up to 500 most recent entries
    await writeAuditEntries(entries.slice(0, 500));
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
