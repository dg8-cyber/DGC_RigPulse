import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';

// DGC_RigPulse can run as another Windows account than the person at the PC. These tests pretend that it
// does, and check that everything belonging to one person is then left alone. The app's real code runs, but
// PowerShell, powercfg and winget are replaced by `win`, which answers like Windows and changes nothing.
const win = {
  registry: {},
  changes: [],
  winget: [],
  wingetInstalled: true,

  async runExe(exe, args) {
    if (exe.endsWith('winget.exe')) {
      win.winget.push(args);
      return { ok: true, exitCode: 0, stdout: 'No installed package found matching input criteria.', stderr: '' };
    }
    return {
      ok: true,
      stdout: 'Power Scheme GUID: 381b4222-f694-41f0-9685-ff5bb260df2e  (Balanced) *',
      stderr: '',
    };
  },

  async runPowerShell(script) {
    const answer = (data) => ({ ok: true, data, stdout: 'OK', stderr: '' });
    const has = (text) => script.includes(text);

    if (has('ConvertFrom-Json')) {
      const specs = JSON.parse(script.match(/-InputObject '(.+)'/)[1]);
      return answer(
        specs.map((spec) => {
          const value = win.registry[`${spec.path}\\${spec.name}`];
          return { id: spec.id, key: spec.key, exists: value !== undefined, value: value ?? null, kind: 'DWord' };
        })
      );
    }
    if (has('$regPath') || has("Remove-ItemProperty -LiteralPath 'HK")) {
      win.changes.push(script);
      const writes = script
        .split('} catch {')[0]
        .matchAll(
          /\$regPath = '(.+)'\s+\$regName = '(.+)'[^]*?-Value (\S+)|Remove-ItemProperty -LiteralPath '(.+)' -Name '(\S+)'/g
        );
      for (const [, setPath, setName, value, delPath, delName] of writes) {
        if (setPath) win.registry[`${setPath}\\${setName}`] = Number(value);
        else delete win.registry[`${delPath}\\${delName}`];
      }
      return answer(null);
    }
    if (has('Read-RunScope')) {
      const read = ['HKCU', 'HKLM'].filter((scope) => has(`$all += Read-RunScope '${scope}'`));
      return answer(read.map((scope) => ({ scope, runKey: 'Run', name: `${scope} app`, command: 'a.exe', enabled: true })));
    }
    if (has('StartupTask')) {
      return answer([{ family: 'Example_123', taskId: 'Start', names: ['Store app'], state: 2, onByDefault: false }]);
    }
    if (has("$approvedPath = '")) {
      win.changes.push(script);
      return answer(null);
    }
    if (has('StartupApproved')) {
      return answer({ found: true, runKey: 'Run', hadApprovedValue: false, previousBytes: null, priorEnabled: true });
    }
    if (has('Microsoft.DesktopAppInstaller')) {
      const appsFolder = 'C:\\Program Files\\WindowsApps';
      return answer({ appsFolder, installed: win.wingetInstalled, folder: `${appsFolder}\\winget`, libraryFolders: [] });
    }
    if (has('Win32_LogicalDisk')) {
      return answer({ drives: [{ drive: 'C:', label: 'Windows', totalBytes: 100, freeBytes: 50 }], sysFiles: [] });
    }
    return { ok: false, data: null, error: 'Not part of this test.', stdout: '', stderr: 'Not part of this test.' };
  },
};

globalThis.fakeWindows = win;
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('/server/lib/ps.mjs')) return nextLoad(url, context);
    return {
      format: 'module',
      shortCircuit: true,
      source: `
        export * from '${url}?real';
        const win = globalThis.fakeWindows;
        export const runExe = win.runExe;
        export const runPowerShell = win.runPowerShell;
        export const runPowerShellJson = win.runPowerShell;
        export const checkIsAdminStrict = async () => true;
        export const checkIsAdmin = async () => true;
      `,
    };
  },
});

// The home folder of the account that the app runs as. The cleaner deletes files in there, so it is a made-up one.
const home = await fs.mkdtemp(path.join(os.tmpdir(), 'rigpulse-account-'));
const localAppData = path.join(home, 'AppData', 'Local');
const userTemp = path.join(localAppData, 'Temp');
const dataDir = path.join(home, 'data');
await fs.mkdir(userTemp, { recursive: true });
Object.assign(process.env, {
  HOME: home,
  USERPROFILE: home,
  LOCALAPPDATA: localAppData,
  TEMP: userTemp,
  TMP: userTemp,
  DGC_RIGPULSE_DATA_DIR: dataDir,
  DGC_RIGPULSE_ADMIN_DIR: path.join(home, 'admin'),
});
const realRelease = os.release;
os.release = () => '10.0.26100';

const { describeAccountContext, evaluateAccountContext, setAccountContextForTests } = await import(
  '../lib/account-context.mjs'
);
const { readAuditEntries } = await import('../lib/audit-store.mjs');
const { CLEANER_TARGETS, cleanSelectedTargets, scanCleanerTargets } = await import('../lib/cleaner.mjs');
const { runWingetInstall, runWingetUninstall, runWingetUpgrade, scanWingetUpgrades } = await import(
  '../lib/drivers.mjs'
);
const {
  CURATED_TWEAKS,
  applyOptimizerPreset,
  applyTweak,
  evaluateTweakCompatibility,
  getStartupItems,
  getTweaksStatus,
  revertAllAuditActions,
  revertAuditAction,
  toggleStartupItem,
} = await import('../lib/optimizer.mjs');
const { generateSystemHealthReport } = await import('../lib/report.mjs');
const { getPrivacyAccessLog, openSecuritySetting } = await import('../lib/security.mjs');
const { getStorageOverview } = await import('../lib/storage-analyzer.mjs');
const { createRigPulseServer } = await import('../index.mjs');

const SAM = { sid: 'S-1-5-21-1-2-3-1001', name: 'PC\\Sam' };
const DAD = { sid: 'S-1-5-21-1-2-3-1002', name: 'PC\\Dad' };
const SAM_PROTECTED = { sid: 'S-1-5-21-1-2-3-1003', name: 'PC\\ADMIN_Sam' };

// What the check in Windows reports, by default with Sam signed in and running the app
function reported({ service = SAM, desktop = [['sihost.exe', SAM]], signIn = SAM, ...rest } = {}) {
  const named = [...desktop.map(([, account]) => account), signIn].filter(Boolean);
  return {
    sessionId: 1,
    service,
    desktop: desktop.map(([process, { sid }]) => ({ process, sid })),
    signInSid: signIn?.sid ?? null,
    names: Object.fromEntries(named.map(({ sid, name }) => [sid, name])),
    adminApprovalMode: null,
    ...rest,
  };
}

const SAME = evaluateAccountContext(reported());
const DIFFERENT = evaluateAccountContext(reported({ service: DAD }));
const UNKNOWN = evaluateAccountContext(null);

const isPersonal = (tweak) => tweak.registryPath.startsWith('HKCU:');
const PERSONAL_TWEAK = 'game-mode';
const WHOLE_PC_TWEAK = 'delivery-opt';

describe('Which Windows account DGC_RigPulse is running as', () => {
  it('recognizes the person who is signed in', () => {
    assert.equal(SAME.status, 'same');
    assert.equal(describeAccountContext(SAME).personalFeaturesAvailable, true);
  });

  it("notices when another account's password was used to open the app", () => {
    assert.equal(DIFFERENT.status, 'different');
    assert.equal(DIFFERENT.administratorProtection, false);
    const { personalFeaturesAvailable, lines, reason } = describeAccountContext(DIFFERENT);
    assert.equal(personalFeaturesAvailable, false);
    assert.match(lines[0], /signed in to Windows as "Sam", but DGC_RigPulse is running as "Dad"/);
    assert.equal(reason, 'because DGC_RigPulse is running as "Dad" while "Sam" is signed in to Windows');
  });

  it('explains Administrator protection in Windows 11, which uses a hidden second account', () => {
    const context = evaluateAccountContext(reported({ service: SAM_PROTECTED, adminApprovalMode: 2 }));
    assert.equal(context.status, 'different');
    assert.match(describeAccountContext(context).lines[0], /Administrator protection is turned on/);
    // An account that is only named like that is an ordinary second account
    const lookalike = evaluateAccountContext(reported({ service: SAM_PROTECTED, adminApprovalMode: 1 }));
    assert.equal(lookalike.administratorProtection, false);
  });

  it('is not misled by File Explorer windows that the app opened itself', () => {
    const opened = ['explorer.exe', DAD];
    for (const desktop of [
      [opened, ['explorer.exe', SAM], ['sihost.exe', SAM]],
      [opened, ['sihost.exe', SAM]],
      [opened, ['explorer.exe', SAM]],
    ]) {
      for (const signIn of [SAM, null]) {
        const context = evaluateAccountContext(reported({ service: DAD, desktop, signIn }));
        assert.equal(context.signedInAccount.sid, SAM.sid);
        assert.equal(context.status, 'different');
      }
    }
  });

  it("uses Windows' own sign-in record when the desktop can't be read", () => {
    assert.equal(evaluateAccountContext(reported({ service: DAD, desktop: [] })).status, 'different');
    assert.equal(evaluateAccountContext(reported({ desktop: [] })).status, 'same');
  });

  it('never calls it the same account without proof', () => {
    const unproven = [
      null,
      {},
      reported({ desktop: [], signIn: null }),
      reported({ service: { sid: '', name: 'PC\\Sam' } }),
      reported({ desktop: [['sihost.exe', { sid: 'Sam' }]], signIn: null }),
    ];
    for (const raw of unproven) assert.equal(evaluateAccountContext(raw).status, 'unknown');
    // The same name on this PC and in a company network are two different accounts
    const local = { sid: 'S-1-5-21-9-9-9-500', name: 'PC\\Sam' };
    const network = { sid: 'S-1-5-21-8-8-8-1200', name: 'COMPANY\\Sam' };
    const context = evaluateAccountContext(reported({ service: local, desktop: [['sihost.exe', network]] }));
    assert.equal(context.status, 'different');
    assert.match(describeAccountContext(context).reason, /as "PC\\Sam" while "COMPANY\\Sam" is signed in/);
  });

  it('allows everything in a session without a desktop, where nobody else is signed in', () => {
    const context = evaluateAccountContext(reported({ sessionId: 0, desktop: [], signIn: null }));
    assert.equal(context.status, 'same');
  });

  it('still explains the situation when Windows gives no names', () => {
    const context = evaluateAccountContext(reported({ service: { sid: DAD.sid }, names: {} }));
    const { lines, reason } = describeAccountContext(context);
    assert.match(lines[0], /running as a different Windows account than the one you are signed in to/);
    assert.match(reason, /^because /);
    assert.doesNotMatch(JSON.stringify([lines, reason]), /undefined|null|""/);
  });
});

describe('Features that belong to one person', () => {
  beforeEach(async () => {
    Object.assign(win, { registry: {}, changes: [], winget: [], wingetInstalled: true });
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  after(async () => {
    setAccountContextForTests(null);
    os.release = realRelease;
    await fs.rm(home, { recursive: true, force: true });
  });

  // Newer files are never cleaned, so this also moves the clock
  async function makeOldTempFile(t) {
    const file = path.join(userTemp, 'old.tmp');
    await fs.writeFile(file, 'x');
    const now = Date.now;
    t.mock.method(Date, 'now', () => now() + 24 * 60 * 60 * 1000);
    return file;
  }
  const exists = (file) => fs.access(file).then(() => true, () => false);

  for (const [situation, context, refusal] of [
    ['it runs as another account', DIFFERENT, /^This is turned off because DGC_RigPulse is running as "Dad"/],
    ['the account could not be confirmed', UNKNOWN, /^This is turned off until DGC_RigPulse can confirm/],
  ]) {
    describe(`when ${situation}`, () => {
      beforeEach(() => setAccountContextForTests(context));

      const assertRefused = (result) => {
        assert.equal(result.ok, false);
        assert.equal(result.status, 403);
        assert.match(result.error, refusal);
      };

      it('refuses personal settings and startup apps, and still changes the whole PC', async () => {
        for (const tweak of CURATED_TWEAKS.filter(isPersonal)) {
          if (!evaluateTweakCompatibility(tweak).supported) continue;
          assertRefused(await applyTweak(tweak.id));
          assertRefused(await applyTweak(tweak.id, 'default'));
        }
        assertRefused(await toggleStartupItem({ scope: 'HKCU', name: 'HKCU app', enabled: false }));
        assert.deepEqual(win.changes, []);
        assert.deepEqual(await readAuditEntries(), []);

        assert.equal((await applyTweak(WHOLE_PC_TWEAK)).ok, true);
        assert.equal((await toggleStartupItem({ scope: 'HKLM', name: 'HKLM app', enabled: false })).ok, true);
        assert.equal(win.changes.length, 2);
      });

      it('lists only settings and startup apps of the whole PC', async () => {
        const wholePc = CURATED_TWEAKS.filter((t) => !isPersonal(t)).map((t) => t.id);
        assert.deepEqual((await getTweaksStatus()).tweaks.map((t) => t.id), wholePc);
        const { items } = await getStartupItems();
        assert.deepEqual(items.map((i) => i.name), ['HKLM app']);
      });

      it('leaves personal settings out of a profile and says so', async () => {
        const { applied, skipped, failed } = await applyOptimizerPreset('gaming-low-latency');
        const personal = CURATED_TWEAKS.filter(isPersonal).map((t) => t.id);
        assert.ok(applied.length > 0);
        assert.deepEqual(applied.filter((t) => personal.includes(t.id)), []);
        assert.deepEqual(failed, []);
        assert.ok(skipped.some((t) => t.id === PERSONAL_TWEAK && /Belongs to one person/.test(t.reason)));
        assert.doesNotMatch(win.changes.join('\n'), /HKCU:/);
      });

      it('cleans only the Windows folder', async (t) => {
        const { targets } = await scanCleanerTargets();
        assert.deepEqual(targets.map((target) => target.id), ['win-temp', 'wu-cache']);

        const file = await makeOldTempFile(t);
        const personal = CLEANER_TARGETS.map((target) => target.id).filter(
          (id) => !['win-temp', 'wu-cache'].includes(id)
        );
        const { outcomes } = await cleanSelectedTargets(personal);
        assert.equal(outcomes.length, personal.length);
        for (const outcome of outcomes) {
          assert.equal(outcome.ok, false);
          assert.match(outcome.error, refusal);
        }
        assert.equal(await exists(file), true);
      });

      it('does not show camera, microphone and location history', async () => {
        assertRefused(await getPrivacyAccessLog());
        for (const kind of ['camera', 'microphone', 'location']) {
          assertRefused(await openSecuritySetting(`privacy-${kind}`));
        }
      });

      it('leaves personal folders out of the storage shortcuts', async () => {
        const { ok, drives, shortcuts } = await getStorageOverview();
        assert.equal(ok, true);
        assert.equal(drives.length, 1);
        assert.deepEqual(shortcuts.filter((s) => s.category === 'user'), []);
      });

      it('updates only apps that are installed for everyone', async () => {
        await scanWingetUpgrades();
        await runWingetUpgrade('Example.App');
        await runWingetInstall('Example.App');
        await runWingetUninstall('Example.App');
        assert.equal(win.winget.length, 4);
        for (const args of win.winget) assert.match(args.join(' '), / --scope machine /);

        win.wingetInstalled = false;
        const missing = await scanWingetUpgrades();
        assert.equal(missing.ok, false);
        assert.match(missing.error, /missing for the account DGC_RigPulse is running as/);
      });

      it('says in the health report what was left out', async () => {
        const { content } = await generateSystemHealthReport();
        assert.match(content, /\*\*Not Included:\*\* Settings and startup apps/);
        assert.doesNotMatch(content, /Dad|Sam/);
      });

      it('answers the app window with the reason', async () => {
        const { server, sessionToken } = createRigPulseServer({ strictAuth: true });
        await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
        const call = async (route, body) => {
          const res = await fetch(`http://127.0.0.1:${server.address().port}/api/${route}`, {
            method: body ? 'POST' : 'GET',
            body: body && JSON.stringify(body),
            headers: { 'Content-Type': 'application/json', 'X-RigPulse-Token': sessionToken },
          });
          return { ...(await res.json()), status: res.status };
        };
        try {
          assertRefused(await call('optimizer/tweaks', { id: PERSONAL_TWEAK }));
          assertRefused(
            await call('optimizer/startup/toggle', { scope: 'HKCU', name: 'HKCU app', enabled: false })
          );
          assertRefused(await call('security/privacy'));
          assertRefused(await call('security/open-setting', { settingId: 'privacy-camera' }));

          const { account } = await call('profile');
          assert.equal(account.status, context.status);
          assert.equal(account.personalFeaturesAvailable, false);
          assert.ok(account.title && account.lines.length > 0 && account.reason);
          // Anyone on this PC can read the health check, so it must not name accounts
          assert.doesNotMatch(JSON.stringify(await call('health')), /Dad|S-1-5-21/);
        } finally {
          server.closeAllConnections?.();
          await new Promise((resolve) => server.close(resolve));
        }
      });
    });
  }

  it('all work when the app runs as the person who is signed in', async (t) => {
    setAccountContextForTests(SAME);
    assert.equal((await applyTweak(PERSONAL_TWEAK)).ok, true);
    assert.equal((await toggleStartupItem({ scope: 'HKCU', name: 'HKCU app', enabled: false })).ok, true);
    // Both remember whose setting it was, for undo
    assert.deepEqual((await readAuditEntries()).map((e) => e.before.accountSid), [SAM.sid, SAM.sid]);
    assert.equal((await getTweaksStatus()).tweaks.length, CURATED_TWEAKS.length);
    assert.deepEqual(
      (await getStartupItems()).items.map((item) => item.displayName),
      ['HKCU app', 'HKLM app', 'Store app']
    );
    assert.equal((await scanCleanerTargets()).targets.length, CLEANER_TARGETS.length);
    assert.ok((await getStorageOverview()).shortcuts.some((s) => s.category === 'user'));
    await scanWingetUpgrades();
    assert.doesNotMatch(win.winget[0].join(' '), /--scope/);
    assert.doesNotMatch((await generateSystemHealthReport()).content, /Not Included/);

    // Checked first, so that this can never clean a real person's folder
    assert.deepEqual(CLEANER_TARGETS.find((target) => target.id === 'user-temp').paths, [userTemp]);
    const file = await makeOldTempFile(t);
    await cleanSelectedTargets(['user-temp']);
    assert.equal(await exists(file), false);
  });

  it('can be undone only by the account they were changed for', async () => {
    // Sam and Dad share one history when DGC_RigPulse runs from a portable folder
    setAccountContextForTests(SAME);
    await applyTweak(PERSONAL_TWEAK);
    const samsRegistry = { ...win.registry };
    const [samsChange] = await readAuditEntries();
    assert.equal(samsChange.before.accountSid, SAM.sid);

    // On Dad's account the same setting was never changed
    win.registry = {};
    setAccountContextForTests(DIFFERENT);
    const refused = await revertAuditAction(samsChange.id, { force: true });
    assert.equal(refused.ok, false);
    assert.match(refused.error, /made on a different Windows account/);
    const all = await revertAllAuditActions();
    assert.equal(all.revertedCount, 0);
    assert.equal((await readAuditEntries())[0].status, 'applied');
    assert.deepEqual(win.registry, {});

    // What Dad changes on Dad's own account doesn't stand in the way of Sam's undo
    setAccountContextForTests(evaluateAccountContext(reported({ service: DAD, desktop: [['sihost.exe', DAD]] })));
    await applyTweak(PERSONAL_TWEAK, 'default');
    await applyTweak(PERSONAL_TWEAK);
    win.registry = samsRegistry;
    setAccountContextForTests(SAME);
    assert.equal((await revertAuditAction(samsChange.id)).ok, true);
    assert.deepEqual(win.registry, {});
  });

  it('can be undone where an earlier version changed the wrong account', async () => {
    setAccountContextForTests(evaluateAccountContext(reported({ service: DAD, desktop: [['sihost.exe', DAD]] })));
    await applyTweak(PERSONAL_TWEAK);
    setAccountContextForTests(DIFFERENT);
    assert.equal((await revertAuditAction((await readAuditEntries())[0].id)).ok, true);
    assert.deepEqual(win.registry, {});
  });
});
