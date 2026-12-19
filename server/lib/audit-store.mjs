import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { checkIsAdmin, runExe } from './ps.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../..');
const LEGACY_DATA_DIR = path.join(PROJECT_ROOT, 'data');

export function resolveProtectedAdminRoot() {
  const envOverride = process.env.DGC_RIGPULSE_ADMIN_DIR;
  if (envOverride && envOverride.trim()) {
    return path.resolve(envOverride.trim());
  }
  if (process.platform === 'win32') {
    const programData = process.env.ProgramData || 'C:\\ProgramData';
    return path.join(programData, 'DGC_RigPulse', 'secure');
  }
  return path.join(resolveDataDir(), 'secure');
}

async function assertNotReparsePoint(targetPath) {
  try {
    const st = await fs.lstat(targetPath);
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing symbolic link / reparse point at ${targetPath}`);
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
}

async function lockWindowsAdminDirectory(dirPath) {
  const ownRes = await runExe('icacls.exe', [dirPath, '/setowner', '*S-1-5-32-544'], {
    timeoutMs: 10_000,
  });
  if (!ownRes.ok) {
    throw new Error(`Failed to set Administrator ownership on ${dirPath}: ${ownRes.stderr || 'icacls failed'}`);
  }
  const aclRes = await runExe(
    'icacls.exe',
    [dirPath, '/inheritance:r', '/grant:r', '*S-1-5-32-544:(OI)(CI)F', '*S-1-5-18:(OI)(CI)F'],
    { timeoutMs: 10_000 }
  );
  if (!aclRes.ok) {
    throw new Error(`Failed to lock Administrator ACL on ${dirPath}: ${aclRes.stderr || 'icacls failed'}`);
  }
}

/**
 * Ensures an Administrator-only ACL directory exists under %ProgramData%\DGC_RigPulse\secure
 * (or DGC_RIGPULSE_ADMIN_DIR override in tests), rejecting reparse points and failing closed on ACL errors.
 */
export async function ensureProtectedAdminDir(subdir = '') {
  const root = resolveProtectedAdminRoot();
  const parent = path.dirname(root);
  await assertNotReparsePoint(parent);
  await fs.mkdir(parent, { recursive: true });
  await assertNotReparsePoint(root);
  await fs.mkdir(root, { recursive: true });

  if (process.platform === 'win32' && !process.env.DGC_RIGPULSE_ADMIN_DIR) {
    await lockWindowsAdminDirectory(parent);
    await lockWindowsAdminDirectory(root);
  }

  if (!subdir) return root;
  const full = path.join(root, subdir);
  await assertNotReparsePoint(full);
  await fs.mkdir(full, { recursive: true });
  return full;
}

let cachedAuditHmacKey = null;

async function getAuditHmacKey() {
  if (cachedAuditHmacKey) return cachedAuditHmacKey;
  const secureDir = await ensureProtectedAdminDir();
  const keyPath = path.join(secureDir, 'audit-key.bin');
  await assertNotReparsePoint(keyPath);
  try {
    const existing = await fs.readFile(keyPath);
    if (existing.length >= 32) {
      cachedAuditHmacKey = existing.subarray(0, 32);
      return cachedAuditHmacKey;
    }
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  const key = crypto.randomBytes(32);
  try {
    await fs.writeFile(keyPath, key, { flag: 'wx', mode: 0o600 });
    cachedAuditHmacKey = key;
    return cachedAuditHmacKey;
  } catch (err) {
    if (err?.code === 'EEXIST') {
      const existing = await fs.readFile(keyPath);
      cachedAuditHmacKey = existing.subarray(0, 32);
      return cachedAuditHmacKey;
    }
    throw err;
  }
}

export function computeAuditRecordHmac(record, keyBuffer) {
  const canonical = JSON.stringify({
    id: record.id,
    timestamp: record.timestamp,
    category: record.category,
    action: record.action,
    target: record.target,
    before: record.before ?? null,
    after: record.after ?? null,
    reversible: Boolean(record.reversible),
  });
  return crypto.createHmac('sha256', keyBuffer).update(canonical, 'utf8').digest('hex');
}

async function readProtectedRevertedIds() {
  const secureDir = await ensureProtectedAdminDir();
  const filePath = path.join(secureDir, 'reverted-ids.json');
  await assertNotReparsePoint(filePath);
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.filter((v) => typeof v === 'string') : []);
  } catch (err) {
    if (err?.code === 'ENOENT') return new Set();
    throw err;
  }
}

export async function recordProtectedRevertedId(id) {
  if (!id || typeof id !== 'string') return;
  const secureDir = await ensureProtectedAdminDir();
  const filePath = path.join(secureDir, 'reverted-ids.json');
  await assertNotReparsePoint(filePath);
  const existing = await readProtectedRevertedIds();
  existing.add(id);
  // Retain up to 2000 most recent reverted entry IDs
  const list = Array.from(existing).slice(-2000);
  const tmp = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    await fs.writeFile(tmp, JSON.stringify(list) + '\n', { encoding: 'utf8', mode: 0o600 });
    await fs.rename(tmp, filePath);
  } catch (err) {
    await fs.unlink(tmp).catch(() => {});
    throw err;
  }
}

export async function verifyAuditEntryIntegrity(entry) {
  if (!entry || typeof entry !== 'object') {
    return { ok: false, error: 'Invalid audit entry.' };
  }
  const sig = typeof entry.integrity === 'string' ? entry.integrity : '';
  if (!/^[a-f0-9]{64}$/i.test(sig)) {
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
        error: 'This rollback entry was already reverted and cannot be replayed.',
      };
    }
    const key = await getAuditHmacKey();
    const expected = computeAuditRecordHmac(entry, key);
    const match = crypto.timingSafeEqual(
      Buffer.from(sig.toLowerCase(), 'utf8'),
      Buffer.from(expected, 'utf8')
    );
    if (!match) {
      return {
        ok: false,
        error: 'Audit entry integrity check failed — refusing to revert modified rollback record.',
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

async function ensureStore() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  try {
    await fs.access(AUDIT_FILE);
  } catch {
    // One-time non-destructive migration from legacy RigPulse app data or repo-local data/audit-log.json
    if (!migratedLegacy) {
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
          await fs.copyFile(candidate, AUDIT_FILE);
          return;
        } catch {
          // Try next legacy path
        }
      }
    }
    await fs.writeFile(AUDIT_FILE, '[]\n', 'utf8');
  }
}

export async function readAuditEntries() {
  await ensureStore();
  let raw = '';
  try {
    raw = await fs.readFile(AUDIT_FILE, 'utf8');
  } catch {
    return [];
  }
  if (!raw.trim()) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    const backupPath = `${AUDIT_FILE}.corrupt.${Date.now()}`;
    try {
      await fs.rename(AUDIT_FILE, backupPath);
    } catch {
      await fs.copyFile(AUDIT_FILE, backupPath).catch(() => {});
    }
    return [];
  }
}

async function writeAuditEntries(entries) {
  await ensureStore();
  const tempFile = `${AUDIT_FILE}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  try {
    await fs.writeFile(tempFile, JSON.stringify(entries, null, 2) + '\n', 'utf8');
    await fs.rename(tempFile, AUDIT_FILE);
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
      if (await checkIsAdmin()) {
        const key = await getAuditHmacKey();
        record.integrity = computeAuditRecordHmac(record, key);
      }
    } catch {
      // Non-admin or inaccessible ProgramData — leave unsigned for standard-user log
    }
    const entries = await readAuditEntries();
    entries.unshift(record);
    // Keep up to 500 most recent entries
    await writeAuditEntries(entries.slice(0, 500));
    return record;
  });
  writeQueue = next.catch(() => {});
  return next;
}

export async function getAuditEntry(id) {
  const entries = await readAuditEntries();
  return entries.find((e) => e.id === id) ?? null;
}

export function markAuditReverted(id, details = null) {
  const next = writeQueue.then(async () => {
    try {
      if (await checkIsAdmin()) {
        await recordProtectedRevertedId(id);
      }
    } catch {
      // Non-admin or inaccessible ProgramData
    }
    const entries = await readAuditEntries();
    const target = entries.find((e) => e.id === id);
    if (target) {
      target.revertedAt = new Date().toISOString();
      target.status = 'reverted';
      if (details) target.details = details;
      await writeAuditEntries(entries);
    }
  });
  writeQueue = next.catch(() => {});
  return next;
}

export function getDataDir() {
  return DATA_DIR;
}
