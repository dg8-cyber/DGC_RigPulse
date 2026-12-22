import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';

// The cleaner deletes files for real, so it is first pointed at folders in a temporary directory.
// What it asks Windows about updates is answered by `win`, except in the last test.
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const SIZE = 4096;

const win = {};
globalThis.fakeWindows = win;
async function answerForWindows(script) {
  const answer = (value, data) =>
    value === 'unknown' ? { ok: false, error: 'Access is denied.', data: null } : { ok: true, data };
  if (script.includes('IsBusy')) return answer(win.installing, { installing: win.installing });
  if (script.includes('RebootRequired')) {
    return answer(win.restartPending, { rebootPending: win.restartPending });
  }
  return answer('unknown'); // the Recycle Bin
}

registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('/server/lib/ps.mjs')) return nextLoad(url, context);
    return {
      format: 'module',
      shortCircuit: true,
      source: `
        export * from '${url}?real';
        const win = globalThis.fakeWindows;
        export const runPowerShellJson = (...args) => win.runPowerShellJson(...args);
        export const checkIsAdmin = async () => win.isAdmin;
        export const checkIsAdminStrict = checkIsAdmin;
      `,
    };
  },
});

const exists = (file) => fs.access(file).then(() => true, () => false);

// Installers do the same: the files arrive now, with a modified date from years ago.
async function unpack(...segments) {
  const file = path.join(...segments);
  const years = new Date('2019-03-01T00:00:00Z');
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, 'x'.repeat(SIZE));
  await fs.utimes(file, years, years);
  return file;
}

function moveClock(t, ms) {
  const now = Date.now;
  t.mock.method(Date, 'now', () => now() + ms);
}

const skip = process.platform !== 'win32' && 'the cleaner only understands Windows folders';

describe('Cleaner', { skip }, () => {
  let app;
  let tmp;
  let tempDir;
  let updateCache;

  const scan = async (id) => {
    const { targets, totalReclaimableBytes } = await app.scanCleanerTargets();
    const { bytes, blockedReason } = targets.find((target) => target.id === id);
    return { bytes, blockedReason, total: totalReclaimableBytes };
  };

  before(async () => {
    app = { real: await import('../lib/ps.mjs?real') };
    tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rigpulse-cleaner-')));
    const home = path.join(tmp, 'home');
    const localAppData = path.join(home, 'AppData', 'Local');
    const windowsDir = path.join(tmp, 'Windows');
    tempDir = path.join(localAppData, 'Temp');
    updateCache = path.join(windowsDir, 'SoftwareDistribution', 'Download');
    await fs.mkdir(tempDir, { recursive: true });
    await fs.mkdir(updateCache, { recursive: true });

    // The cleaner reads these once, when it loads.
    const realEnv = { ...process.env };
    Object.assign(process.env, {
      USERPROFILE: home,
      LOCALAPPDATA: localAppData,
      TEMP: tempDir,
      SystemRoot: windowsDir,
      DGC_RIGPULSE_DATA_DIR: path.join(tmp, 'data'),
      DGC_RIGPULSE_ADMIN_DIR: path.join(tmp, 'admin'),
    });
    Object.assign(app, await import('../lib/cleaner.mjs'));
    // Cleaning the files of the wrong person has its own tests, in account-context.test.mjs.
    const { setAccountContextForTests } = await import('../lib/account-context.mjs');
    setAccountContextForTests({ status: 'same' });
    Object.assign(process.env, realEnv);

    const pathsOf = (id) => app.CLEANER_TARGETS.find((target) => target.id === id).paths;
    assert.deepEqual(pathsOf('user-temp'), [tempDir], 'would clean the real Temp folder');
    assert.deepEqual(pathsOf('wu-cache'), [updateCache], 'would clean the real update cache');
  });
  after(async () => {
    if (tmp) await fs.rm(tmp, { recursive: true, force: true });
  });
  beforeEach(() => {
    Object.assign(win, {
      isAdmin: true,
      installing: false,
      restartPending: false,
      runPowerShellJson: answerForWindows,
    });
  });

  it('keeps files that were just unpacked, whatever their modified date says', async (t) => {
    const folder = path.join(tempDir, 'is-SETUP.tmp');
    const files = [await unpack(tempDir, 'setup.cab'), await unpack(folder, 'files', 'setup.dll')];
    assert.equal((await scan('user-temp')).bytes, 0);
    assert.equal((await app.cleanSelectedTargets(['user-temp'])).totalFilesDeleted, 0);
    for (const file of files) assert.equal(await exists(file), true);

    moveClock(t, 2 * HOUR);
    assert.equal((await scan('user-temp')).bytes, 2 * SIZE);
    assert.equal((await app.cleanSelectedTargets(['user-temp'])).totalFilesDeleted, 2);
    assert.deepEqual(await fs.readdir(tempDir), []);
  });

  it('keeps Windows Update downloads from the last 7 days', async (t) => {
    const file = await unpack(updateCache, 'a1b2c3', 'update.cab');
    moveClock(t, 6 * DAY);
    assert.equal((await scan('wu-cache')).bytes, 0);
    assert.equal((await app.cleanSelectedTargets(['wu-cache'])).totalFilesDeleted, 0);
    assert.equal(await exists(file), true);

    moveClock(t, 2 * DAY);
    assert.deepEqual(await scan('wu-cache'), { bytes: SIZE, blockedReason: null, total: SIZE });
    assert.equal((await app.cleanSelectedTargets(['wu-cache'])).totalFilesDeleted, 1);
    assert.equal(await exists(file), false);
  });

  const BUSY = [
    { state: 'an update is being installed', installing: true, reason: /^Windows is installing/ },
    { state: 'a restart is pending', restartPending: true, reason: /^Windows needs a restart/ },
    { state: 'the installer cannot be checked', installing: 'unknown', reason: /could not check/ },
    { state: 'the restart cannot be checked', restartPending: 'unknown', reason: /could not check/ },
  ];
  for (const { state, reason, ...answers } of BUSY) {
    it(`leaves the Windows Update cache alone when ${state}`, async (t) => {
      const file = await unpack(updateCache, 'update.cab');
      moveClock(t, 8 * DAY);
      Object.assign(win, answers);

      const { blockedReason, total } = await scan('wu-cache');
      assert.match(blockedReason, reason);
      assert.equal(total, 0);
      const cleaned = await app.cleanSelectedTargets(['wu-cache']);
      assert.equal(cleaned.ok, false);
      assert.match(cleaned.error, reason);
      assert.equal(await exists(file), true);
    });
  }

  it('asks for Administrator before it says anything about updates', async (t) => {
    await unpack(updateCache, 'update.cab');
    moveClock(t, 8 * DAY);
    Object.assign(win, { isAdmin: false, installing: true });
    assert.equal((await scan('wu-cache')).blockedReason, null);
    assert.match((await app.cleanSelectedTargets(['wu-cache'])).error, /Administrator/);
  });

  it('gets a clear answer from the real Windows Update', async (t) => {
    if (!(await app.real.checkIsAdmin())) return t.skip('needs Administrator');
    await unpack(updateCache, 'update.cab');
    moveClock(t, 8 * DAY);
    win.runPowerShellJson = app.real.runPowerShellJson;
    const start = performance.now();
    const { bytes, blockedReason } = await scan('wu-cache');
    t.diagnostic(`Reason to wait: ${blockedReason} (answered in ${Math.round(performance.now() - start)} ms)`);
    assert.equal(bytes, SIZE);
    assert.doesNotMatch(String(blockedReason), /could not check/);
  });
});
