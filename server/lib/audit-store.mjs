import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '../..');
const LEGACY_DATA_DIR = path.join(PROJECT_ROOT, 'data');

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
