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
  if (process.env.RIGPULSE_DATA_DIR && process.env.RIGPULSE_DATA_DIR.trim()) {
    return path.resolve(process.env.RIGPULSE_DATA_DIR.trim());
  }
  // Portable mode marker beside RigPulse.exe keeps all state self-contained in ./data
  if (fsSync.existsSync(path.join(PROJECT_ROOT, 'portable.txt'))) {
    return LEGACY_DATA_DIR;
  }
  if (process.platform === 'win32') {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(localAppData, 'RigPulse');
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
    // One-time non-destructive migration from legacy repo-local data/audit-log.json
    if (!migratedLegacy && path.resolve(DATA_DIR) !== path.resolve(LEGACY_DATA_DIR)) {
      migratedLegacy = true;
      const legacyAudit = path.join(LEGACY_DATA_DIR, 'audit-log.json');
      try {
        await fs.copyFile(legacyAudit, AUDIT_FILE);
        return;
      } catch {
        // No legacy file to migrate
      }
    }
    await fs.writeFile(AUDIT_FILE, '[]\n', 'utf8');
  }
}

export async function readAuditEntries() {
  await ensureStore();
  try {
    const raw = await fs.readFile(AUDIT_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function writeAuditEntries(entries) {
  await ensureStore();
  const tempFile = `${AUDIT_FILE}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  await fs.writeFile(tempFile, JSON.stringify(entries, null, 2) + '\n', 'utf8');
  await fs.rename(tempFile, AUDIT_FILE);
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

  writeQueue = writeQueue.then(async () => {
    const entries = await readAuditEntries();
    entries.unshift(record);
    // Keep up to 500 most recent entries
    await writeAuditEntries(entries.slice(0, 500));
  });

  return writeQueue.then(() => record);
}

export async function getAuditEntry(id) {
  const entries = await readAuditEntries();
  return entries.find((e) => e.id === id) ?? null;
}

export function markAuditReverted(id, details = null) {
  writeQueue = writeQueue.then(async () => {
    const entries = await readAuditEntries();
    const target = entries.find((e) => e.id === id);
    if (target) {
      target.revertedAt = new Date().toISOString();
      target.status = 'reverted';
      if (details) target.details = details;
      await writeAuditEntries(entries);
    }
  });
  return writeQueue;
}

export function getDataDir() {
  return DATA_DIR;
}
