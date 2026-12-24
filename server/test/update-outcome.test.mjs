import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';

// An app update closes the app. These tests check that it always comes back afterwards and says how the
// update went. Installing needs Windows, so those tests are skipped on other systems.
const onWindows = process.platform === 'win32';
const execFileAsync = promisify(execFile);
const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rigpulse-update-')));
process.env.DGC_RIGPULSE_DATA_DIR = path.join(tmp, 'data');
process.env.DGC_RIGPULSE_ADMIN_DIR = path.join(tmp, '[admin]');

const { buildUpdateHelperScript, readLastUpdateResult } = await import('../lib/updater.mjs');
const { readAuditEntries } = await import('../lib/audit-store.mjs');
const { buildCleanPowerShellEnv, escapePsSingleQuoted, PS_EXE, runPowerShell } = await import('../lib/ps.mjs');

async function waitFor(what, check) {
  for (const giveUpAt = Date.now() + 30_000; ; ) {
    const result = await check();
    if (result) return result;
    if (Date.now() > giveUpAt) assert.fail(`Waited too long for: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** Opens a file so that nobody else can use, move or replace it. Node itself can't do that. */
async function holdOpen(t, file) {
  const script = `$held = [IO.File]::Open('${escapePsSingleQuoted(file)}', 'OpenOrCreate', 'Read', 'None'); 'held'; Start-Sleep 60`;
  const holder = spawn(PS_EXE, ['-NoProfile', '-Command', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => holder.kill());
  await once(holder.stdout, 'data');
  return { release: () => holder.kill() };
}

const readJson = async (file) => JSON.parse(await fs.readFile(file, 'utf8'));
const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');

// Takes the place of the launcher and of the installer: it notes that it was started, and ends with
// the exit code that a test has put next to it.
const standIn = path.join(tmp, 'stand-in.exe');
before(async () => {
  if (!onWindows) return;
  const res = await runPowerShell(
    `Add-Type -OutputType ConsoleApplication -OutputAssembly '${standIn}' -TypeDefinition @'
using System.IO;
static class StandIn {
  static int Main() {
    string me = System.Reflection.Assembly.GetExecutingAssembly().Location;
    File.AppendAllText(me + ".started", "x");
    return File.Exists(me + ".exit-code") ? int.Parse(File.ReadAllText(me + ".exit-code")) : 0;
  }
}
'@`,
    { timeoutMs: 60_000 }
  );
  assert.ok(res.ok, res.stderr);
});

after(() => fs.rm(tmp, { recursive: true, force: true, maxRetries: 10 }));

describe('The first start after an update', { timeout: 60_000 }, () => {
  const updates = path.join(process.env.DGC_RIGPULSE_ADMIN_DIR, 'updates');
  const pending = path.join(updates, 'pending-update.json');
  const appDir = path.join(tmp, 'app');
  const prepare = async (problem, details = {}) => {
    await fs.mkdir(updates, { recursive: true });
    await fs.writeFile(
      pending,
      JSON.stringify({ appDir, mode: 'installed', from: '1.4.0', to: '1.5.0', asset: 'Setup.exe', note: 'Checked.', ...details })
    );
    if (problem) await fs.writeFile(path.join(updates, 'update-problem.json'), JSON.stringify(problem));
  };

  const CASES = [
    { name: 'an update that worked', version: '1.5.0', says: /^DGC_RigPulse was updated from version 1\.4\.0 to version 1\.5\.0\.$/ },
    { name: 'a download that failed its check', problem: { step: 'check', exitCode: null }, says: /could not be verified/ },
    { name: 'a full drive', problem: { step: 'unpack', exitCode: null }, says: /could not be unpacked/ },
    { name: 'files that could not be replaced', problem: { step: 'copy', exitCode: null }, says: /the old ones were put back/ },
    { name: 'an installer that Windows blocked', problem: { step: 'start', exitCode: null }, says: /did not start the installer/ },
    { name: 'an installer that stopped part way', problem: { step: 'install', exitCode: 5 }, says: /may be mixed\. Download version 1\.5\.0.* again\.$/ },
    { name: 'an installer that needs a restart', problem: { step: 'install', exitCode: 8 }, says: /Restart your PC/ },
    { name: 'an installer that could not start', problem: { step: 'install', exitCode: 7 }, says: /an error \(code 7\)/ },
    { name: 'an installer that failed after it replaced some files', version: '1.5.0', problem: { step: 'install', exitCode: 4 }, says: /did not finish.*may be mixed/ },
    { name: 'an update that never ended', says: /did not finish\. It was cut short.*You are using version 1\.4\.0\.$/ },
  ];
  for (const { name, version = '1.4.0', problem, says } of CASES) {
    it(`reports ${name}, once`, async () => {
      await prepare(problem && { ...problem, detail: 'The technical reason.' });
      const result = await readLastUpdateResult(appDir, version);
      const worked = !problem && version === '1.5.0';
      assert.equal(result.outcome, worked ? 'installed' : 'failed');
      assert.match(result.message, says);

      const [entry] = await readAuditEntries();
      assert.equal(entry.action, 'app_update');
      assert.equal(entry.status, worked ? 'applied' : 'failed');
      assert.equal(entry.summary, result.message);
      if (problem) assert.equal(entry.details, 'The technical reason.');
      assert.deepEqual(await fs.readdir(updates), []);
      assert.equal(await readLastUpdateResult(appDir, version), null);
    });
  }

  it('leaves alone what belongs to another copy of the app, and what it cannot read', async () => {
    await prepare(null, { appDir: path.join(tmp, 'other-app') });
    assert.equal(await readLastUpdateResult(appDir, '1.4.0'), null);
    assert.equal(existsSync(pending), true);
    await prepare(null, { to: '<b>new</b>' });
    assert.equal(await readLastUpdateResult(appDir, '1.4.0'), null);
    await fs.writeFile(pending, '{"appDir":');
    assert.equal(await readLastUpdateResult(appDir, '1.4.0'), null);
    await fs.rm(pending);
  });

  it('waits while the update is still being installed', { skip: !onWindows }, async (t) => {
    await prepare();
    const lock = await holdOpen(t, path.join(updates, 'update-running.lock'));
    assert.equal(await readLastUpdateResult(appDir, '1.4.0'), null);
    assert.equal(existsSync(pending), true);
    lock.release();
    const result = await waitFor('the result', () => readLastUpdateResult(appDir, '1.4.0'));
    assert.equal(result.outcome, 'failed');
  });
});

describe('The installer', { skip: !onWindows, timeout: 90_000 }, () => {
  const CASES = [
    { name: 'works', exitCode: 0, problem: null },
    { name: 'stops part way', exitCode: 5, problem: { step: 'install', exitCode: 5 } },
    { name: 'was changed after the download', tampered: true, problem: { step: 'check', exitCode: null } },
  ];
  for (const { name, exitCode = 0, tampered, problem } of CASES) {
    it(`${name}: the app opens again`, async () => {
      const dir = await fs.mkdtemp(path.join(tmp, "it's an update "));
      const appDir = path.join(dir, 'app [1]');
      for (const file of ['DGC_RigPulse.exe', 'dist/index.html', 'server/index.mjs', 'runtime/node.exe']) {
        await fs.mkdir(path.dirname(path.join(appDir, file)), { recursive: true });
        await fs.copyFile(standIn, path.join(appDir, file));
      }
      const installer = path.join(dir, 'Setup.exe');
      await fs.copyFile(standIn, installer);
      await fs.writeFile(`${installer}.exit-code`, String(exitCode));
      const script = path.join(dir, 'helper.ps1');
      await fs.writeFile(
        script,
        '\uFEFF' +
          buildUpdateHelperScript({
            mode: 'installed',
            artifactPath: installer,
            expectedHash: tampered ? '0'.repeat(64) : sha256(await fs.readFile(installer)),
            stagingRoot: dir,
            appDir,
            serverPid: 0, // no server to wait for
          })
      );
      await execFileAsync(PS_EXE, ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script], {
        env: buildCleanPowerShellEnv(),
        timeout: 30_000, // a message that waits for a click would keep it open for ever
      });

      await waitFor('the app to open again', () => existsSync(path.join(appDir, 'DGC_RigPulse.exe.started')));
      const problemFile = path.join(dir, 'update-problem.json');
      const saved = existsSync(problemFile) ? await readJson(problemFile) : null;
      assert.deepEqual(saved && { step: saved.step, exitCode: saved.exitCode }, problem, saved?.detail);
      assert.equal(existsSync(`${installer}.started`), !tampered);
      for (const file of [installer, script, path.join(dir, 'update-running.lock')]) {
        assert.equal(existsSync(file), false, `${path.basename(file)} must be cleaned up`);
      }
    });
  }
});

const TOKEN = 'cd'.repeat(32);
const VERSION = '99.0.0';
const ZIP = `DGC_RigPulse-v${VERSION}-win-x64-portable.zip`;

/** A portable copy of the app. Returns its updater, because the one of a source checkout installs nothing. */
async function copyApp(name) {
  const app = path.join(tmp, name);
  await fs.cp('server', path.join(app, 'server'), { recursive: true, filter: (file) => !file.endsWith('test') });
  await fs.copyFile('package.json', path.join(app, 'package.json'));
  await fs.writeFile(path.join(app, 'portable.txt'), '');
  return import(pathToFileURL(path.join(app, 'server', 'lib', 'updater.mjs')).href);
}

describe('A new version', () => {
  // GitHub needs a few minutes to build the files of a release that was just published
  it('is offered only once all of its files are there', async (t) => {
    const updater = await copyApp('app that waits');
    const base = `https://github.com/dg8-cyber/DGC_RigPulse/releases/download/v${VERSION}/`;
    const waiting = `DGC_RigPulse v${VERSION} is out, but its files are not on GitHub yet. Check again in a few minutes.`;
    let files;
    t.mock.method(globalThis, 'fetch', async () =>
      Response.json({ tag_name: `v${VERSION}`, assets: files.map((name) => ({ name, browser_download_url: base + name })) })
    );
    const check = async () => {
      const status = await updater.checkForUpdates({ force: true });
      return [status.state, status.updateAvailable, status.canAutoInstall, status.message];
    };

    const setup = ZIP.replace('portable.zip', 'Setup.exe');
    for (const present of [[], [ZIP], ['SHA256SUMS.txt'], [setup, 'SHA256SUMS.txt']]) {
      files = present;
      assert.deepEqual(await check(), ['waiting-for-files', false, false, waiting], `with ${present.join(', ') || 'no file'}`);
    }
    if (onWindows) assert.equal((await updater.downloadAndInstallUpdate()).error, waiting);

    files = [ZIP, 'SHA256SUMS.txt'];
    assert.deepEqual(await check(), ['update-available', true, true, `DGC_RigPulse v${VERSION} is available.`]);
  });
});

describe('A download that goes wrong', { skip: !onWindows, timeout: 90_000 }, () => {
  const CASES = [
    {
      name: 'the connection breaks',
      answer: (res) => res.writeHead(200, { 'Content-Length': 100 }).write('half of it', () => res.destroy()),
      says: 'The download was cut off. Check your internet connection, then try again.',
    },
    {
      name: 'GitHub has a problem',
      answer: (res) => res.writeHead(503).end(),
      says: 'GitHub did not hand over the download (error 503). Try again later.',
    },
    {
      name: 'the file is not the published one',
      answer: (res) => res.end('something else'),
      says: 'The download does not match its published checksum, so it is damaged or was changed. RigPulse deleted it and installed nothing.',
    },
  ];
  let updater;
  let gitHub;
  let answer;

  before(async () => {
    updater = await copyApp('app that downloads');
    gitHub = http.createServer((req, res) => {
      if (req.url.endsWith('/SHA256SUMS.txt')) res.end(`${sha256('the published file')}  ${ZIP}\n`);
      else answer(res);
    });
    await once(gitHub.listen(0, '127.0.0.1'), 'listening');
  });
  after(() => gitHub.close());

  for (const { name, answer: answerDownload, says } of CASES) {
    it(`is explained in plain words when ${name}`, async (t) => {
      answer = answerDownload;
      const realFetch = globalThis.fetch;
      t.mock.method(globalThis, 'fetch', async (url, options) => {
        const base = `https://github.com/dg8-cyber/DGC_RigPulse/releases/download/v${VERSION}/`;
        if (url.startsWith(base)) return realFetch(`http://127.0.0.1:${gitHub.address().port}/${url.slice(base.length)}`, options);
        const assets = [ZIP, 'SHA256SUMS.txt'].map((file) => ({ name: file, browser_download_url: base + file }));
        return Response.json({ tag_name: `v${VERSION}`, assets });
      });

      const result = await updater.downloadAndInstallUpdate();
      assert.deepEqual([result.ok, result.error, result.installState.phase], [false, says, 'error']);
      for (const root of [process.env.DGC_RIGPULSE_DATA_DIR, process.env.DGC_RIGPULSE_ADMIN_DIR]) {
        const updates = path.join(root, 'updates');
        if (existsSync(updates)) assert.deepEqual(await fs.readdir(updates), []);
      }
    });
  }
});

describe('A whole update of the portable app', { skip: !onWindows, timeout: 150_000 }, () => {
  const release = path.join(tmp, 'release');
  const fakeGitHub = path.join(tmp, 'fake-github.mjs');

  before(async () => {
    await makeApp(path.join(release, 'files'), VERSION);
    const files = await fs.readdir(path.join(release, 'files'));
    const tar = path.join(process.env.SystemRoot, 'System32', 'tar.exe');
    await execFileAsync(tar, ['-a', '-cf', path.join('..', ZIP), ...files], { cwd: path.join(release, 'files') });
    const hash = sha256(await fs.readFile(path.join(release, ZIP)));
    await fs.writeFile(path.join(release, 'SHA256SUMS.txt'), `${hash}  ${ZIP}\n`);
    // Runs inside the app's server. It answers for GitHub, and can keep the update from starting.
    await fs.writeFile(
      fakeGitHub,
      `
        import fs from 'node:fs';
        import { registerHooks } from 'node:module';
        const base = 'https://github.com/dg8-cyber/DGC_RigPulse/releases/download/v${VERSION}/';
        globalThis.fetch = async (url) => {
          if (url.startsWith(base)) return new Response(fs.readFileSync(process.env.TEST_RELEASE + '/' + url.slice(base.length)));
          const assets = ['${ZIP}', 'SHA256SUMS.txt'].map((name) => ({ name, browser_download_url: base + name }));
          return Response.json({ tag_name: 'v${VERSION}', assets });
        };
        if (process.env.TEST_BLOCK_UPDATE) registerHooks({
          load(url, context, nextLoad) {
            if (!url.endsWith('/lib/ps.mjs')) return nextLoad(url, context);
            const realUrl = JSON.stringify(url + '?real');
            const source = \`
              export * from \${realUrl};
              import * as real from \${realUrl};
              export const runPowerShell = (script, options) => real.runPowerShell(script.replace('-File "', '-File "blocked '), options);
            \`;
            return { format: 'module', shortCircuit: true, source };
          },
        });
      `
    );
  });

  async function makeApp(dir, version) {
    await fs.cp('server', path.join(dir, 'server'), { recursive: true, filter: (file) => !file.endsWith('test') });
    await fs.writeFile(path.join(dir, 'package.json'), JSON.stringify({ ...(await readJson('package.json')), version }));
    await fs.mkdir(path.join(dir, 'dist'));
    await fs.writeFile(path.join(dir, 'dist', 'index.html'), version);
    await fs.mkdir(path.join(dir, 'runtime'));
    await fs.copyFile(standIn, path.join(dir, 'runtime', 'node.exe'));
    await fs.copyFile(standIn, path.join(dir, 'DGC_RigPulse.exe'));
  }

  async function installApp() {
    const dir = await fs.mkdtemp(path.join(tmp, "it's a [portable] "));
    await makeApp(dir, '1.0.0');
    await fs.writeFile(path.join(dir, 'portable.txt'), '');
    return dir;
  }

  async function startApp(t, dir, env = {}) {
    const port = await new Promise((resolve) => {
      const probe = net.createServer().listen(0, '127.0.0.1', () => {
        const { port: free } = probe.address();
        probe.close(() => resolve(free));
      });
    });
    const child = spawn(
      process.execPath,
      ['--import', pathToFileURL(fakeGitHub).href, path.join(dir, 'server', 'index.mjs')],
      {
        env: {
          ...process.env,
          RIGPULSE_PORT: String(port),
          RIGPULSE_AUTO_EXIT: '1',
          RIGPULSE_SESSION_TOKEN: TOKEN,
          TEST_RELEASE: release,
          ...env,
        },
        stdio: ['ignore', 'ignore', 'inherit'],
      }
    );
    const exited = new Promise((resolve) => child.once('exit', resolve));
    t.after(() => child.kill());
    const call = async (method, route, body) => {
      const res = await fetch(`http://127.0.0.1:${port}${route}`, {
        method,
        headers: { 'X-RigPulse-Token': TOKEN },
        body: body && JSON.stringify(body),
      });
      return { status: res.status, ...(await res.json()) };
    };
    await waitFor('the server', () => call('GET', '/api/health').catch(() => null));
    return { port, call, exited };
  }

  it('stays open when Windows does not let the update start', async (t) => {
    const app = await startApp(t, await installApp(), { TEST_BLOCK_UPDATE: '1' });
    const answer = await app.call('POST', '/api/updater/install');
    assert.equal(answer.status, 400);
    assert.match(answer.error, /Windows did not start the update, so nothing was changed/);

    assert.deepEqual(await fs.readdir(path.join(process.env.DGC_RIGPULSE_ADMIN_DIR, 'updates')), []);
    assert.equal((await app.call('POST', '/api/updater/settings', { autoCheckUpdates: true })).status, 200);
  });

  it('opens the new version, notifies SSE clients, and says that it was installed', async (t) => {
    const dir = await installApp();
    const old = await startApp(t, dir);
    // Connect an SSE client so we verify the server broadcasts `event: updating` before shutting down
    const sseEvents = [];
    const sseController = new AbortController();
    t.after(() => sseController.abort());
    const sseRes = await fetch(`http://127.0.0.1:${old.port}/api/telemetry/stream?token=${TOKEN}`, {
      signal: sseController.signal,
    });
    const sseReader = (async () => {
      let buf = '';
      for await (const chunk of sseRes.body) {
        buf += Buffer.from(chunk).toString('utf8');
        const frames = buf.split('\n\n');
        buf = frames.pop() || '';
        for (const f of frames) {
          const m = f.match(/^event: (\S+)\ndata: (.+)$/s);
          if (m) sseEvents.push({ event: m[1], data: JSON.parse(m[2]) });
        }
      }
    })().catch(() => {});
    await waitFor('initial SSE frame', () => sseEvents.length > 0);

    assert.equal((await old.call('POST', '/api/updater/install')).status, 200);
    await waitFor('updating SSE event', () => sseEvents.some((e) => e.event === 'updating'));
    const updatingEvt = sseEvents.find((e) => e.event === 'updating');
    assert.equal(updatingEvt.data.version, VERSION);
    assert.equal(updatingEvt.data.mode, 'portable');
    assert.equal((await old.call('POST', '/api/updater/settings', { autoCheckUpdates: true })).status, 503);
    assert.equal(await old.exited, 0);
    await sseReader;

    await waitFor('the app to open again', () => existsSync(path.join(dir, 'DGC_RigPulse.exe.started')));
    const updated = await startApp(t, dir);
    const { result } = await updated.call('GET', '/api/updater/last-result');
    assert.equal(result.outcome, 'installed');
    assert.equal(result.message, `DGC_RigPulse was updated from version 1.0.0 to version ${VERSION}.`);
    assert.equal(await fs.readFile(path.join(dir, 'dist', 'index.html'), 'utf8'), VERSION);
  });

  it('opens the old version again and says why it was not updated', async (t) => {
    const dir = await installApp();
    const old = await startApp(t, dir);
    // Windows can't replace the folder of this file now. "dist" and "server" have been replaced by then.
    const inUse = await holdOpen(t, path.join(dir, 'runtime', 'node.exe'));
    assert.equal((await old.call('POST', '/api/updater/install')).status, 200);
    await old.exited;
    await waitFor('the app to open again', () => existsSync(path.join(dir, 'DGC_RigPulse.exe.started')));
    inUse.release();

    const same = await startApp(t, dir);
    const { result } = await same.call('GET', '/api/updater/last-result');
    assert.equal(result.outcome, 'failed');
    assert.match(result.message, /could not be put in place, so the old ones were put back\. You are using version 1\.0\.0\.$/);
    assert.equal(await fs.readFile(path.join(dir, 'dist', 'index.html'), 'utf8'), '1.0.0');
  });
});
