import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { foldersAboveScoopData, resolveDataDir } from './audit-store.mjs';
import { getAppVersion } from './updater.mjs';

const MAX_LOG_CHARS = 200_000;

function isLink(target) {
  return fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;
}

/**
 * Saves the details of an error that RigPulse didn't expect in error-log.txt, next to the change
 * history. It stays on this PC, and the oldest errors make room for new ones. Returns the path of
 * the file, or null if it could not be written. It doesn't wait for anything, because RigPulse may
 * be about to stop.
 */
export function logUnexpectedError(err, doing) {
  const dir = resolveDataDir();
  const file = path.join(dir, 'error-log.txt');
  try {
    // RigPulse may run as administrator, so it must not be led to another place
    if (foldersAboveScoopData(dir).some(isLink)) return null;
    fs.mkdirSync(dir, { recursive: true });
    if (isLink(dir) || isLink(file)) return null;
    const earlier = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '';
    const details = err instanceof Error ? err.stack || err.message : String(err);
    const entry = `${new Date().toISOString()}  RigPulse ${getAppVersion()}  ${doing}\n${details}\n\n`;
    const temp = `${file}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(temp, (earlier + entry).slice(-MAX_LOG_CHARS), { flag: 'wx' });
    fs.renameSync(temp, file);
    return file;
  } catch {
    return null;
  }
}
