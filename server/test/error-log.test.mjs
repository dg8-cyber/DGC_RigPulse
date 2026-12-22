import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rigpulse-errors-'));
const logFile = path.join(dataDir, 'error-log.txt');
process.env.DGC_RIGPULSE_DATA_DIR = dataDir;
const { logUnexpectedError } = await import('../lib/error-log.mjs');
const { createRigPulseServer } = await import('../index.mjs');

describe('The error log', () => {
  after(() => fs.rm(dataDir, { recursive: true, force: true }));

  it('keeps the details of an unexpected error, and the screen says where', async () => {
    const { server, sessionToken } = createRigPulseServer({ strictAuth: true });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      await fs.mkdir(path.join(dataDir, 'audit-log.json')); // A folder can't be read as a file
      const url = `http://127.0.0.1:${server.address().port}/api/safety/audit?secret=1`;
      const res = await fetch(url, { headers: { 'X-RigPulse-Token': sessionToken } });
      assert.equal(res.status, 500);
      const { error } = await res.json();
      assert.equal(error, `Something went wrong inside RigPulse. The details are in ${logFile}.`);
      const log = await fs.readFile(logFile, 'utf8');
      assert.match(log, /RigPulse \d+\.\d+\.\d+ {2}GET \/api\/safety\/audit\nError: (EISDIR|EPERM|EACCES)/);
      assert.doesNotMatch(log, /secret/);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  it('keeps the reason when RigPulse stops because of an error', async () => {
    const taken = net.createServer();
    await new Promise((resolve) => taken.listen(0, '127.0.0.1', resolve));
    try {
      const env = { ...process.env, RIGPULSE_PORT: String(taken.address().port) };
      const app = path.join(import.meta.dirname, '../index.mjs');
      const code = await new Promise((resolve) => {
        execFile(process.execPath, [app], { env }, (err) => resolve(err?.code));
      });
      assert.equal(code, 1);
      assert.match(await fs.readFile(logFile, 'utf8'), /RigPulse stopped\nError: listen EADDRINUSE/);
    } finally {
      await new Promise((resolve) => taken.close(resolve));
    }
  });

  it('drops the oldest errors, and never stops RigPulse itself', async () => {
    for (let n = 1; n <= 3; n += 1) logUnexpectedError(new Error(`error ${n} ${'x'.repeat(80_000)}`), 'test');
    const log = await fs.readFile(logFile, 'utf8');
    assert.equal(log.length, 200_000);
    assert.match(log, /error 3/);
    assert.deepEqual((await fs.readdir(dataDir)).sort(), ['audit-log.json', 'error-log.txt']);

    await fs.rm(logFile);
    await fs.mkdir(logFile);
    assert.equal(logUnexpectedError(new Error('nowhere to go'), 'test'), null);
  });
});
