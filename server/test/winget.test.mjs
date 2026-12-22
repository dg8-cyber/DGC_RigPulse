import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import fs from 'node:fs/promises';
import { registerHooks } from 'node:module';
import path from 'node:path';

const onGitHubWindows = process.platform === 'win32' && process.env.GITHUB_ACTIONS === 'true';
const APPS = 'C:\\Program Files\\WindowsApps';
const LIBRARY = `${APPS}\\Microsoft.VCLibs.140.00.UWPDesktop_14.0_x64__8wekyb3d8bbwe`;
const APP = `${APPS}\\Microsoft.DesktopAppInstaller_1.26_x64__8wekyb3d8bbwe`;

// winget.mjs?fake talks to this stand-in instead of starting programs.
const fake = {
  runExe: async (...call) => {
    fake.started.push(call);
    return fake.result;
  },
  runPowerShellJson: async () => ({ ok: true, data: fake.found }),
  checkIsAdminStrict: async () => fake.isAdmin(),
};
globalThis.fakeWingetHelpers = fake;
registerHooks({
  resolve: (specifier, context, nextResolve) =>
    specifier === './ps.mjs' && context.parentURL.endsWith('/winget.mjs?fake')
      ? {
          url: 'data:text/javascript,export const { runExe, runPowerShellJson, checkIsAdminStrict } = globalThis.fakeWingetHelpers;',
          shortCircuit: true,
        }
      : nextResolve(specifier, context),
});
const { runWinget } = await import('../lib/winget.mjs?fake');

describe('winget and other Windows programs', () => {
  beforeEach(() => {
    fake.started = [];
    fake.result = { ok: true, stdout: 'Done', stderr: '', exitCode: 0 };
    fake.found = { appsFolder: APPS, installed: true, folder: APP, libraryFolders: [LIBRARY] };
    fake.isAdmin = () => true;
  });

  it('uses the normal winget command only without administrator rights', async () => {
    fake.isAdmin = () => false;
    assert.equal(await runWinget(['upgrade'], { timeoutMs: 5 }), fake.result);
    assert.deepEqual(fake.started, [['winget', ['upgrade'], { timeoutMs: 5 }]]);

    for (const isAdmin of [() => true, () => assert.fail('Windows did not say')]) {
      fake.started = [];
      fake.isAdmin = isAdmin;
      assert.equal(await runWinget(['upgrade'], { timeoutMs: 5 }), fake.result);
      const [[exe, args, { timeoutMs, env }]] = fake.started;
      assert.deepEqual([exe, args, timeoutMs], [`${APP}\\winget.exe`, ['upgrade'], 5]);
      assert.ok(env.PATH.startsWith(`${LIBRARY};`));
    }
  });

  it('starts nothing from a folder that Windows does not protect, and says what to do instead', async () => {
    for (const folder of ['C:\\Users\\Sam\\App', `${APPS}\\..\\Fake`, `${APPS}\\Fake\\App`, '']) {
      fake.found.folder = folder;
      assert.match((await runWinget(['upgrade'])).stderr, /could not start winget.* yourself: open PowerShell/);
      assert.deepEqual(fake.started, []);
    }

    fake.found.folder = APP;
    for (const failure of [{ exitCode: 3221225781 }, { exitCode: -1073741515 }, { exitCode: 1, code: 'ENOENT' }]) {
      fake.result = { ok: false, stdout: '', stderr: 'Command failed', ...failure };
      const res = await runWinget(['upgrade']);
      assert.match(res.stderr, /could not start winget/);
      assert.equal(res.code, undefined); // ENOENT would be shown as "not installed"
    }

    // Any other failure is winget's own answer.
    fake.result = { ok: false, stdout: 'No applicable update found.', stderr: '', exitCode: 2316632107 };
    assert.equal(await runWinget(['upgrade']), fake.result);
    fake.found = { appsFolder: APPS, installed: false, folder: '', libraryFolders: [''] };
    assert.equal((await runWinget(['upgrade'])).code, 'ENOENT');
  });

  it('starts the real winget as Administrator', { skip: !onGitHubWindows }, async (t) => {
    const started = [];
    const onStart = ({ process: program }) => started.push(program);
    subscribe('child_process', onStart);
    try {
      const res = await (await import('../lib/winget.mjs')).runWinget(['--info'], { timeoutMs: 60000 });
      t.diagnostic(`${started.at(-1).spawnfile}: ${JSON.stringify(res)}`);
      if (res.code === 'ENOENT') return t.skip('winget is not installed on this machine');
      assert.equal(res.ok, true, res.stderr);
      assert.match(res.stdout, /^Windows Package Manager v\d/);
      assert.match(started.at(-1).spawnfile, /^C:\\Program Files\\WindowsApps\\Microsoft\.DesktopAppInstaller_/);
    } finally {
      unsubscribe('child_process', onStart);
    }
  });

  it('starts every other program by its full path', async () => {
    const lib = path.join(import.meta.dirname, '../lib');
    for (const file of (await fs.readdir(lib)).filter((f) => f.endsWith('.mjs'))) {
      const code = await fs.readFile(path.join(lib, file), 'utf8');
      const bare = [...code.matchAll(/\b(?:runExe|spawn|execFile\w*|runWindowsTool)\(\s*(['"`][^'"`]+)/g)];
      assert.deepEqual(bare.map(([, name]) => name), file === 'winget.mjs' ? ["'winget"] : [], file);
    }
  });
});
