import { after, afterEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';

// These tests are about work that takes long: it has to finish even when the window closes, nothing may
// cut it off, and the user can stop it. The app's real code runs, but DISM, winget, pnputil and Windows
// Defender are replaced by `slowProgram`, which works until a file tells it that it may end, or until
// the test's folder is gone.
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rigpulse-jobs-'));
const endFile = path.join(tmp, 'end-now');
process.env.RIGPULSE_TEST_END_FILE = endFile;
process.env.DGC_RIGPULSE_DATA_DIR = path.join(tmp, 'data');
process.env.DGC_RIGPULSE_ADMIN_DIR = path.join(tmp, 'admin');

const slowProgram = `
  const fs = require('node:fs');
  const endFile = process.env.RIGPULSE_TEST_END_FILE;
  if (process.argv.includes('-Cancel')) fs.writeFileSync(endFile, '');
  console.log('process', process.pid);
  setInterval(() => {
    if (fs.existsSync(endFile) || !fs.existsSync(require('node:path').dirname(endFile))) process.exit(0);
  }, 20);
`;

const started = []; // [program, options] of everything the app has started
globalThis.fakeWindows = {
  defenderFolder: path.join(tmp, 'Platform', '4.18.2'),
  program(exe, args, options) {
    started.push([exe, options]);
    return [process.execPath, ['-e', slowProgram, '--', ...args], options];
  },
  spawn: (...call) => spawn(...globalThis.fakeWindows.program(...call)),
};
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'node:child_process' && context.parentURL?.endsWith('/server/lib/security.mjs')) {
      const source = 'export const spawn = (...call) => globalThis.fakeWindows.spawn(...call);';
      return { url: `data:text/javascript,${encodeURIComponent(source)}`, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (!url.endsWith('/server/lib/ps.mjs')) return nextLoad(url, context);
    return {
      format: 'module',
      shortCircuit: true,
      source: `
        export * from '${url}?real';
        import * as real from '${url}?real';
        const program = (...call) => globalThis.fakeWindows.program(...call);
        export const runExe = (...call) => real.runExe(...program(...call));
        export const execFileWithTreeTimeout = (...call) => real.execFileWithTreeTimeout(...program(...call));
        export const checkIsAdminStrict = async () => true;
        export const checkIsAdmin = async () => true;
        // The only questions that these tests lead to are where Windows Defender and winget are
        export const runPowerShellJson = async (script) => ({
          ok: true,
          data: script.includes('Windows Defender')
            ? { folder: globalThis.fakeWindows.defenderFolder }
            : { appsFolder: 'C:/Apps', installed: true, folder: 'C:/Apps/winget', libraryFolders: [] },
        });
      `,
    };
  },
});

const { hasUnfinishedWork, listJobs, stopJob } = await import('../lib/jobs.mjs');
const { runIntegrityAction } = await import('../lib/diagnostics.mjs');
const { backupThirdPartyDrivers, runWingetInstall, runWingetUninstall, runWingetUpgrade } = await import(
  '../lib/drivers.mjs'
);
const { getDefenderActionStatus, startDefenderAction } = await import('../lib/security.mjs');
const { setAccountContextForTests } = await import('../lib/account-context.mjs');
const { readAuditEntries } = await import('../lib/audit-store.mjs');
const { execFileWithTreeTimeout, runExe } = await import('../lib/ps.mjs?real');

setAccountContextForTests({ status: 'same' });

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function waitFor(what, check) {
  for (const giveUpAt = Date.now() + 15_000; ; await sleep(20)) {
    const result = await check();
    if (result) return result;
    if (Date.now() > giveUpAt) assert.fail(`Waited too long for: ${what}`);
  }
}
function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

describe('Long jobs', { timeout: 120_000 }, () => {
  afterEach(() => fs.rm(endFile, { force: true }));
  after(() => fs.rm(tmp, { recursive: true, force: true, maxRetries: 5 }));

  it('shows a job while it runs, and stops it only if that is possible', async () => {
    const jobs = await import('../lib/jobs.mjs?fresh=1');
    let changes = 0;
    const unsubscribe = jobs.onJobsChange(() => (changes += 1));

    const change = jobs.startJob();
    assert.equal(jobs.hasUnfinishedWork(), true);
    assert.deepEqual(jobs.listJobs(), []);
    change.finish();
    assert.equal(jobs.hasUnfinishedWork(), false);
    assert.equal(changes, 0);

    const repair = jobs.startJob({ kind: 'integrity', title: 'Repairing', stopNote: 'It stays unfinished.' });
    const clean = jobs.startJob({ kind: 'clean', title: 'Cleaning' });
    const [first, second] = jobs.listJobs();
    assert.equal(first.title, 'Repairing');
    assert.equal(first.stopNote, 'It stays unfinished.');
    assert.equal(first.stopping, false);
    assert.equal(second.stopNote, null);

    assert.equal(jobs.stopJob(second.id).status, 400);
    assert.equal(clean.signal.aborted, false);
    assert.equal(jobs.stopJob(first.id).ok, true);
    assert.equal(repair.signal.aborted, true);
    assert.equal(jobs.listJobs()[0].stopping, true);

    repair.finish();
    repair.finish();
    clean.finish();
    assert.equal(jobs.stopJob(first.id).status, 404);
    assert.equal(jobs.stopJob(undefined).status, 404);
    assert.equal(changes, 5);

    unsubscribe();
    jobs.startJob({ title: 'Unheard' }).finish();
    assert.equal(changes, 5);
  });

  it('never installs an app update next to another job, and starts nothing just before the restart', async () => {
    const jobs = await import('../lib/jobs.mjs?fresh=2');
    const update = () => jobs.startJob({ kind: 'update', title: 'Updating', exclusive: true });

    const repair = jobs.startJob({ title: 'Repairing' });
    assert.equal(update().status, 409);
    assert.match(update().error, /"Repairing" is still running/);
    repair.finish();

    const smallChange = jobs.startJob();
    assert.equal(update().status, 409);
    assert.match(update().error, /Another change is still finishing/);
    smallChange.finish();

    const running = update();
    assert.equal(running.ok, true);
    assert.equal(jobs.startJob({ title: 'Repairing' }).status, 409);
    assert.equal(jobs.startJob().status, 409);
    assert.match(jobs.startJob().error, /updating itself/);

    jobs.refuseNewWork();
    assert.equal(jobs.startJob().status, 503);
    assert.equal(jobs.hasUnfinishedWork(), true);
    running.finish();
    assert.equal(jobs.hasUnfinishedWork(), false);
  });

  it('stops a program together with everything that it started', async () => {
    const parent = `
      const { spawn } = require('node:child_process');
      spawn(process.execPath, ['-e', ${JSON.stringify(slowProgram)}], { stdio: 'inherit' });
      setInterval(() => {}, 1000);
    `;
    const controller = new AbortController();
    const running = runExe(process.execPath, ['-e', parent], { timeoutMs: null, signal: controller.signal });
    setTimeout(() => controller.abort(), 1500);

    const res = await running;
    assert.equal(res.ok, false);
    assert.equal(res.stopped, true);
    assert.equal(res.timedOut, false);
    const [, inner] = res.stdout.match(/process (\d+)/);
    // Only Windows, where the app is used, also ends what the program itself has started
    if (process.platform !== 'win32') await fs.writeFile(endFile, '');
    await waitFor('the inner program to end', () => !isRunning(Number(inner)));

    const neverStarted = await runExe(process.execPath, ['-e', parent], { timeoutMs: null, signal: controller.signal });
    assert.equal(neverStarted.stopped, true);
  });

  it('does not wait for an app that an installer leaves open', async () => {
    const installer = `
      const { spawn } = require('node:child_process');
      const app = spawn(process.execPath, ['-e', ${JSON.stringify(slowProgram)}], { stdio: 'inherit', detached: true });
      app.unref();
      console.log('installed');
      setTimeout(() => process.exit(0), 700);
    `;
    const { stdout } = await execFileWithTreeTimeout(process.execPath, ['-e', installer], { timeoutMs: null });
    const [, app] = stdout.match(/process (\d+)/);
    assert.match(stdout, /installed/);
    assert.equal(isRunning(Number(app)), true, 'the app that was installed must stay open');
    await fs.writeFile(endFile, '');
    await waitFor('the app to close', () => !isRunning(Number(app)));
  });

  const LONG_JOBS = [
    ...['dism-check', 'dism-scan', 'sfc-verify', 'dism-restore', 'sfc-scan'].map((id) => ({
      name: id,
      kind: 'integrity',
      run: async () => {
        const { ok, result } = await runIntegrityAction(id);
        return { ok: ok && result.health !== 'stopped', error: result.summary };
      },
    })),
    { name: 'driver backup', kind: 'driver-backup', run: () => backupThirdPartyDrivers() },
    { name: 'app update', kind: 'winget', run: () => runWingetUpgrade('Example.App') },
    { name: 'app install', kind: 'winget', run: () => runWingetInstall('Example.App') },
    { name: 'app removal', kind: 'winget', run: () => runWingetUninstall('Example.App') },
  ];
  for (const { name, kind, run } of LONG_JOBS) {
    it(`has no time limit for: ${name}, and can stop it`, async () => {
      started.length = 0;
      const finishing = run();
      const [job] = await waitFor(`${name} to start`, () => started.length > 0 && listJobs());
      assert.equal(job.kind, kind);
      assert.ok(job.title && job.stopNote);
      assert.equal(started[0][1].timeoutMs, null);
      if (kind !== 'integrity') assert.equal((await run()).status, 409, 'the same job must not run twice');
      await fs.writeFile(endFile, '');
      assert.equal((await finishing).ok, true);
      assert.equal(hasUnfinishedWork(), false);

      await fs.rm(endFile);
      started.length = 0;
      const stopping = run();
      await waitFor(`${name} to start again`, () => started.length > 0);
      assert.equal(stopJob(listJobs()[0].id).ok, true);
      const result = await stopping;
      assert.equal(result.ok, false);
      assert.match(result.error, /stopped before/i);
      assert.equal(hasUnfinishedWork(), false);
    });
  }

  it('says in the history that a repair was stopped, and deletes half a driver backup', async () => {
    const [entry] = (await readAuditEntries()).filter((e) => e.action === 'sfc-scan');
    assert.equal(entry.status, 'failed');
    assert.match(entry.summary, /stopped before it finished/i);
    const backups = await fs.readdir(path.join(tmp, 'admin', 'driver-backups'));
    assert.equal(backups.length, 1, 'only the finished backup may be left');
  });

  it('keeps a virus scan going without a limit, and asks Windows Defender to cancel it', async (t) => {
    const { ProgramFiles } = process.env;
    t.after(() => (ProgramFiles ? (process.env.ProgramFiles = ProgramFiles) : delete process.env.ProgramFiles));
    process.env.ProgramFiles = tmp;
    const { defenderFolder } = globalThis.fakeWindows;
    const [newest, oldest] = [defenderFolder, path.join(tmp, 'Windows Defender')].map((folder) =>
      path.join(folder, 'MpCmdRun.exe')
    );
    for (const tool of [newest, oldest]) {
      await fs.mkdir(path.dirname(tool), { recursive: true });
      await fs.writeFile(tool, '');
    }

    started.length = 0;
    assert.equal((await startDefenderAction('quick-scan')).ok, true);
    assert.equal(started[0][0], newest, 'the version of Defender that is in use must do the scan');
    const [scan] = listJobs();
    assert.equal(scan.kind, 'defender');
    assert.equal((await startDefenderAction('update-definitions')).status, 409);
    stopJob(scan.id);
    const stopped = await waitFor('the scan to end', () => {
      const status = getDefenderActionStatus();
      return !status.running && status;
    });
    assert.equal(stopped.outcome, 'stopped');
    assert.match(stopped.summary, /was stopped before it finished/);
    assert.equal(hasUnfinishedWork(), false);
    await fs.rm(endFile);

    await fs.rm(newest);
    started.length = 0;
    await startDefenderAction('update-definitions');
    assert.equal(started[0][0], oldest, 'without it, the copy that came with Windows is used');
    stopJob(listJobs()[0].id);
    await waitFor('the update to end', () => !getDefenderActionStatus().running);
    assert.equal(getDefenderActionStatus().outcome, 'stopped');
    assert.equal(existsSync(endFile), false, 'only a scan has a cancel command');
  });
});

const TOKEN = 'ab'.repeat(32);

/** The app's server in its own process, because it ends itself once the last window has closed. */
async function startServer() {
  const script = `
    import { registerHooks } from 'node:module';
    registerHooks({
      load(url, context, nextLoad) {
        if (!url.endsWith('/server/lib/ps.mjs')) return nextLoad(url, context);
        const source = \`
          export * from '\${url}?real';
          let known = null;
          const check = new Promise((resolve) => process.once('message', resolve)).then(() => (known = true));
          export const checkIsAdmin = () => check;
          export const checkIsAdminStrict = () => check;
          export const getKnownAdminStatus = () => known;
        \`;
        return { format: 'module', shortCircuit: true, source };
      },
    });
    const { createRigPulseServer } = await import('./server/index.mjs');
    const { startJob } = await import('./server/lib/jobs.mjs');
    const { server } = createRigPulseServer({ sessionToken: '${TOKEN}', windowClosedGraceMs: 300 });
    server.listen(0, '127.0.0.1', () => process.send(server.address().port));
    let job;
    process.on('message', (message) => {
      if (message === 'start job') {
        job = startJob({ kind: 'integrity', title: 'Repairing', stopNote: 'It stays unfinished.' });
        job.signal.addEventListener('abort', () => job.finish());
      }
      if (message === 'start exclusive') {
        job = startJob({ kind: 'update', title: 'Updating DGC_RigPulse', exclusive: true });
      }
      if (message === 'finish job') job.finish();
    });
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, RIGPULSE_AUTO_EXIT: '1' },
    stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
  });
  const port = await new Promise((resolve) => child.once('message', resolve));
  const base = `http://127.0.0.1:${port}`;
  return {
    child,
    port,
    health: async () => (await fetch(`${base}/api/health`, { headers: { 'X-RigPulse-Token': TOKEN } })).json(),
    post: (route, body, token = TOKEN) =>
      fetch(base + route, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-RigPulse-Token': token },
        body: JSON.stringify(body),
      }),
    /** Opens the live feed, like the app window does. `jobs` is the newest list that it received. */
    async openWindow() {
      const controller = new AbortController();
      const res = await fetch(`${base}/api/telemetry/stream?token=${TOKEN}`, { signal: controller.signal });
      const view = { jobs: null, close: () => controller.abort() };
      (async () => {
        let text = '';
        for await (const chunk of res.body) {
          text += Buffer.from(chunk).toString();
          const newest = [...text.matchAll(/event: jobs\ndata: (.*)\n\n/g)].at(-1);
          if (newest) view.jobs = JSON.parse(newest[1]);
        }
      })().catch(() => {});
      await waitFor('the first list of jobs', () => view.jobs);
      return view;
    },
  };
}

describe('Server with a job in progress', { timeout: 60_000 }, () => {
  let app;
  after(() => app.child.kill());

  it('answers the launcher before the administrator check is done', async () => {
    app = await startServer();
    assert.equal((await app.health()).isAdmin, null);
    app.child.send('the administrator check is done');
    await waitFor('the administrator status', async () => (await app.health()).isAdmin === true);
  });

  it('shows running jobs in the window and stops one when asked', async () => {
    const view = await app.openWindow();
    assert.deepEqual(view.jobs, []);
    app.child.send('start job');
    await waitFor('the job to appear', () => view.jobs.length === 1);
    assert.equal(view.jobs[0].title, 'Repairing');

    const { id } = view.jobs[0];
    assert.equal((await app.post('/api/jobs/stop', { id }, 'wrong')).status, 401);
    assert.equal((await app.post('/api/jobs/stop', { id: 'unknown' })).status, 404);
    assert.equal(view.jobs.length, 1);
    assert.equal((await app.post('/api/jobs/stop', { id })).status, 200);
    await waitFor('the job to disappear', () => view.jobs.length === 0);
    view.close();
  });

  it('stays open for a change that has not been dealt with yet, and blocks concurrent changes during an update', async () => {
    const req = http.request({
      port: app.port,
      host: '127.0.0.1',
      method: 'POST',
      path: '/api/updater/settings',
      headers: { 'X-RigPulse-Token': TOKEN, 'Content-Type': 'application/json' },
    });
    const answered = new Promise((resolve) => req.once('response', (res) => resolve(res.resume())));
    req.write('{"autoCheckUpdates":');
    await waitFor('the server to be busy', async () => (await app.health()).busy);
    await sleep(1000);
    req.end('false}');
    assert.equal((await answered).statusCode, 200);
    const view = await app.openWindow();
    assert.equal((await app.health()).busy, false);

    app.child.send('start exclusive');
    await waitFor('the exclusive update job to appear', () => view.jobs.length === 1);
    const blocked = await app.post('/api/updater/settings', { autoCheckUpdates: false });
    assert.equal(blocked.status, 409);
    // /api/jobs/stop must still bypass the outer job gate (returning 400 "can't be stopped", not 409)
    const stopAttempt = await app.post('/api/jobs/stop', { id: view.jobs[0].id });
    assert.equal(stopAttempt.status, 400);
    app.child.send('finish job');
    await waitFor('the exclusive update job to disappear', () => view.jobs.length === 0);
    view.close();
  });

  it('closes only after the job is done when the window is gone', async () => {
    const view = await app.openWindow();
    app.child.send('start job');
    await waitFor('the job to appear', () => view.jobs.length === 1);
    view.close();
    await sleep(1500);
    assert.equal((await app.health()).busy, true, 'the server must outlive the window');

    const reopened = await app.openWindow();
    assert.equal(reopened.jobs[0].title, 'Repairing');
    reopened.close();
    app.child.send('finish job');
    await waitFor('the app to close', () => app.child.exitCode === 0);
  });
});
