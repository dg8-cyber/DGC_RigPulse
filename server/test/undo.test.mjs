import { after, afterEach, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';

// These tests make every kind of change that RigPulse can undo, and make any step fail, without
// touching the computer they run on. The app's real code runs, but instead of starting PowerShell
// and powercfg it talks to `win` below, a small stand-in for Windows.
const BALANCED = '381b4222-f694-41f0-9685-ff5bb260df2e';
const HIGH = '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c';
const SAVER = 'a1841308-3541-4fab-bc81-f71556f20b4a';
const GAME_MODE = 'HKCU:\\Software\\Microsoft\\GameBar\\AutoGameModeEnabled';

const win = {};
function resetWindows() {
  Object.assign(win, {
    isAdmin: true,
    plans: new Map([
      [BALANCED, 'Balanced'],
      [HIGH, 'High performance'],
      [SAVER, 'Power saver'],
    ]),
    activePlan: BALANCED,
    registry: {},
    startupFlag: null,
    serviceStart: 'Auto',
    taskEnabled: true,
    exclusions: ['C:\\Games'],
    ruleEnabled: true,
    changeCount: 0,
    programCount: 0,
    planted: null, // a file or folder that belongs to a standard user
    onLock: null,
    beforeChange: null,
    failure: null, // 'clean': the change fails. 'after': it goes through but is reported as failed.
  });
}

async function makeChange(apply) {
  await win.beforeChange?.();
  if (win.failure === 'clean') return { ok: false, error: 'Access is denied.', stderr: 'Access is denied.' };
  win.changeCount += 1;
  apply();
  return win.failure === 'after'
    ? { ok: false, error: 'Timed out.', stderr: 'Timed out.' }
    : { ok: true, stdout: 'OK', stderr: '', data: { ok: true, enabled: win.ruleEnabled } };
}

win.runExe = async (exe, [command, guid, newGuid]) => {
  win.programCount += 1;
  if (exe.endsWith('icacls.exe')) {
    await win.onLock?.(command);
    return { ok: true, stdout: '', stderr: '' };
  }
  assert.equal(path.basename(exe), 'powercfg.exe');
  if (command === '/list') {
    const lines = [...win.plans].map(
      ([id, name]) => `Power Scheme GUID: ${id}  (${name})${id === win.activePlan ? ' *' : ''}`
    );
    return { ok: true, stdout: lines.join('\n'), stderr: '' };
  }
  return makeChange(() => {
    if (command === '/setactive') win.activePlan = guid;
    if (command === '/duplicatescheme') win.plans.set(newGuid, 'Ultimate Performance');
    if (command === '/delete') win.plans.delete(guid);
  });
};

win.runPowerShell = async (script) => {
  win.programCount += 1;
  const answer = (data) => ({ ok: true, data, stdout: '', stderr: '' });
  const has = (text) => script.includes(text);

  if (has('Get-Acl')) {
    const items = [...script.matchAll(/'([^']+)'/g)].map(([, item]) => item);
    return { ok: true, stdout: items.map((i) => (i === win.planted ? 'S-1-5-21-1' : 'S-1-5-32-544')).join('\r\n') };
  }
  if (has('SetAccessControl')) return answer(null);
  if (has('Set-Service')) {
    const [, type] = script.match(/-StartupType '(\w+)'/);
    return makeChange(() => (win.serviceStart = type === 'Automatic' ? 'Auto' : type));
  }
  if (has('Enable-ScheduledTask') || has('Disable-ScheduledTask')) {
    return makeChange(() => (win.taskEnabled = has('Enable-ScheduledTask')));
  }
  if (has('Enable-NetFirewallRule') || has('Disable-NetFirewallRule')) {
    return makeChange(() => (win.ruleEnabled = has('Enable-NetFirewallRule')));
  }
  if (has('Remove-MpPreference') || has('Add-MpPreference')) {
    return makeChange(() => (win.exclusions = has('Add-MpPreference') ? ['C:\\Games'] : []));
  }
  if (has("$approvedPath = '")) {
    const bytes = script.match(/\$bytes = \[byte\[\]\]\(([\d,]+)\)/)?.[1];
    const off = has('ToFileTimeUtc') ? [3, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8] : null;
    return makeChange(() => (win.startupFlag = bytes ? bytes.split(',').map(Number) : off));
  }
  if (has('$regPath') || has("Remove-ItemProperty -LiteralPath 'HK")) {
    const writes = script.split('} catch {')[0].matchAll(
      /\$regPath = '(.+)'\s+\$regName = '(.+)'[^]*?-Value (\S+)|Remove-ItemProperty -LiteralPath '(.+)' -Name '(\S+)'/g
    );
    return makeChange(() => {
      for (const [, setPath, setName, value, delPath, delName] of writes) {
        if (setPath) win.registry[`${setPath}\\${setName}`] = Number(value);
        else delete win.registry[`${delPath}\\${delName}`];
      }
    });
  }

  if (has('Win32_Service')) {
    return answer({
      found: true,
      name: 'ExampleSvc',
      displayName: 'Example Service',
      startMode: win.serviceStart,
      pathName: 'C:\\Example\\svc.exe',
      company: 'Example',
    });
  }
  if (has('Get-ScheduledTask')) {
    return answer({ found: true, state: win.taskEnabled ? 'Ready' : 'Disabled' });
  }
  if (has('Get-MpPreference')) return answer({ paths: win.exclusions });
  if (has('Get-NetFirewallRule')) {
    return answer({
      name: 'Example-In',
      displayName: 'Example',
      direction: 'Inbound',
      action: 'Allow',
      enabled: win.ruleEnabled,
      program: 'C:\\Example\\app.exe',
      resolvedPath: 'C:\\Example\\app.exe',
    });
  }
  if (has('StartupApproved')) {
    return answer({
      found: true,
      runKey: script.match(/runKey = '(\w+)'/)[1],
      hadApprovedValue: win.startupFlag !== null,
      previousBytes: win.startupFlag,
      priorEnabled: win.startupFlag === null || win.startupFlag[0] % 2 === 0,
    });
  }
  if (has('ConvertFrom-Json')) {
    const specs = JSON.parse(script.match(/-InputObject '(.+)'/)[1]);
    return answer(
      specs.map(({ id, key, path: regPath, name }) => {
        const value = win.registry[`${regPath}\\${name}`];
        return { id, key, exists: value !== undefined, value: value ?? null, kind: 'DWord' };
      })
    );
  }
  throw new Error(`The stand-in for Windows does not know this script: ${script}`);
};

win.checkIsAdmin = async () => {
  if (win.isAdmin === 'unknown') throw new Error('Unable to determine Administrator status.');
  return win.isAdmin;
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
        export const checkIsAdminStrict = win.checkIsAdmin;
        export const checkIsAdmin = () => win.checkIsAdmin().catch(() => false);
      `,
    };
  },
});

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rigpulse-undo-'));
const dataDir = path.join(tmp, 'data');
const adminDir = path.join(tmp, 'admin');
const auditFile = path.join(dataDir, 'audit-log.json');
const keyFile = path.join(adminDir, 'audit-key.bin');
process.env.DGC_RIGPULSE_DATA_DIR = dataDir;
process.env.DGC_RIGPULSE_ADMIN_DIR = adminDir;
const realRelease = os.release;

const {
  CURATED_TWEAKS,
  OPTIMIZER_PRESETS,
  applyOptimizerPreset,
  applyTweak,
  evaluateTweakCompatibility,
  getOptimizerPresets,
  revertAllAuditActions,
  revertAuditAction,
  setPowerPlan,
  toggleStartupItem,
  unlockUltimatePerformancePlan,
} = await import('../lib/optimizer.mjs');
const { setServiceStartupMode, toggleScheduledTask } = await import('../lib/background-audit.mjs');
const { removeDefenderExclusion, setFirewallAppRuleEnabled } = await import('../lib/security.mjs');
const {
  appendAuditEntry,
  computeAuditRecordHmac,
  markAuditReverted,
  readAuditEntries,
  verifyAuditEntryIntegrity,
} = await import('../lib/audit-store.mjs');
const { setAccountContextForTests } = await import('../lib/account-context.mjs');
const { createRigPulseServer } = await import('../index.mjs');

// Changed by the person who is signed in. account-context.test.mjs covers the other case.
const PERSON = { sid: 'S-1-5-21-1-2-3-1001', name: 'PC\\Sam' };
setAccountContextForTests({ status: 'same', serviceAccount: PERSON, signedInAccount: PERSON });

const KINDS = [
  { kind: 'power plan', make: () => setPowerPlan(HIGH), read: () => win.activePlan },
  {
    kind: 'Ultimate Performance unlock',
    make: () => unlockUltimatePerformancePlan(),
    read: () => [...win.plans.keys()],
  },
  {
    kind: 'startup app',
    make: () => toggleStartupItem({ scope: 'HKCU', name: 'Steam', enabled: false }),
    read: () => win.startupFlag,
  },
  {
    kind: 'app in the Startup folder',
    make: () =>
      toggleStartupItem({ scope: 'HKLM', runKey: 'StartupFolder', name: 'Steam.lnk', enabled: false }),
    read: () => win.startupFlag,
  },
  { kind: 'tweak', make: () => applyTweak('game-mode'), read: () => ({ ...win.registry }) },
  {
    kind: 'tweak with several values',
    make: () => applyTweak('game-dvr'),
    read: () => ({ ...win.registry }),
  },
  {
    kind: 'service',
    make: () => setServiceStartupMode('ExampleSvc', 'Disabled'),
    read: () => win.serviceStart,
  },
  {
    kind: 'scheduled task',
    make: () => toggleScheduledTask({ taskPath: '\\Example\\', taskName: 'Updater', enabled: false }),
    read: () => win.taskEnabled,
  },
  {
    kind: 'antivirus exclusion',
    make: () => removeDefenderExclusion({ type: 'path', value: 'C:\\Games' }),
    read: () => win.exclusions,
  },
  {
    kind: 'firewall rule',
    make: () => setFirewallAppRuleEnabled({ name: 'Example-In', enabled: false }),
    read: () => win.ruleEnabled,
  },
];

const realWriteFile = fs.writeFile;
function failSaves(matches, code = 'ENOSPC') {
  fs.writeFile = async (file, data, options) => {
    if (!String(file).includes(matches)) return realWriteFile(file, data, options);
    // Like on a full disk, the first part still gets written.
    await realWriteFile(file, data.slice(0, 5), options);
    throw Object.assign(new Error(`${code}: write`), { code, path: String(file) });
  };
}

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
const realProgramData = process.env.ProgramData ?? '';
/** Uses the real protected folder rules, which only apply on Windows and without the folder override. */
async function useProgramData() {
  const programData = await fs.mkdtemp(path.join(tmp, 'program-data-'));
  Object.defineProperty(process, 'platform', { ...realPlatform, value: 'win32' });
  process.env.ProgramData = programData;
  delete process.env.DGC_RIGPULSE_ADMIN_DIR;
  return path.join(programData, 'DGC_RigPulse', 'secure');
}

async function startFresh() {
  fs.writeFile = realWriteFile;
  os.release = () => '10.0.26100';
  Object.defineProperty(process, 'platform', realPlatform);
  process.env.ProgramData = realProgramData;
  resetWindows();
  process.env.DGC_RIGPULSE_ADMIN_DIR = adminDir;
  await fs.rm(dataDir, { recursive: true, force: true });
  await fs.rm(adminDir, { recursive: true, force: true });
}

describe('Undo', () => {
  beforeEach(startFresh);
  afterEach(() => {
    fs.writeFile = realWriteFile;
  });
  after(async () => {
    Object.defineProperty(process, 'platform', realPlatform);
    os.release = realRelease;
    await fs.rm(tmp, { recursive: true, force: true });
  });

  for (const { kind, make, read } of KINDS) {
    it(`saves how to undo a change before making it: ${kind}`, async () => {
      const original = read();
      let savedFirst;
      win.beforeChange = async () => {
        savedFirst ??= (await readAuditEntries())[0];
        assert.deepEqual(read(), original);
      };
      assert.equal((await make()).ok, true);
      win.beforeChange = null;

      assert.equal(savedFirst.status, 'pending');
      assert.deepEqual(await verifyAuditEntryIntegrity(savedFirst), { ok: true });
      assert.notDeepEqual(read(), original);
      const [entry, ...others] = await readAuditEntries();
      assert.deepEqual(entry, { ...savedFirst, status: 'applied' });
      assert.deepEqual(others, []);

      assert.equal((await revertAuditAction(entry.id)).ok, true);
      assert.deepEqual(read(), original);
      assert.equal((await readAuditEntries())[0].status, 'reverted');
    });

    it(`changes nothing when the undo record can't be saved: ${kind}`, async () => {
      const original = read();
      failSaves('audit-log.json');
      const full = await make();
      assert.equal(full.ok, false);
      assert.match(full.error, /^Nothing was changed, .*The disk is full\./);

      failSaves('audit-log.json', 'EACCES');
      assert.match((await make()).error, /^Nothing was changed, .*did not let RigPulse write to .*data\./);

      fs.writeFile = realWriteFile;
      assert.equal(win.changeCount, 0);
      assert.deepEqual(read(), original);
      assert.deepEqual(await readAuditEntries(), []);
    });

    it(`keeps the history right when a change fails: ${kind}`, async () => {
      const original = read();
      win.failure = 'clean';
      const failed = await make();
      assert.equal(failed.ok, false);
      assert.doesNotMatch(failed.error, /may have changed/);
      assert.deepEqual(await readAuditEntries(), []);

      // Windows reports a failure, but the setting did change: it must stay possible to undo it.
      win.failure = 'after';
      const unsure = await make();
      win.failure = null;
      assert.equal(unsure.ok, false);
      assert.match(unsure.error, /may have changed anyway/);
      assert.notDeepEqual(read(), original);
      const [entry] = await readAuditEntries();
      assert.equal(entry.status, 'pending');
      assert.equal((await revertAuditAction(entry.id)).ok, true);
      assert.deepEqual(read(), original);
    });
  }

  it('replaces a signing key that was cut short, and changes nothing if it cannot sign', async () => {
    await fs.mkdir(adminDir, { recursive: true });
    await fs.writeFile(keyFile, 'short');
    assert.equal((await setPowerPlan(HIGH)).ok, true);
    assert.equal((await fs.readFile(keyFile)).length, 32);
    assert.equal((await revertAuditAction((await readAuditEntries())[0].id)).ok, true);

    // A key that could not be saved in full must not be left behind for the next launch.
    await startFresh();
    failSaves('audit-key.bin');
    assert.match((await setPowerPlan(HIGH)).error, /^Nothing was changed, .*The disk is full\./);
    await assert.rejects(fs.access(keyFile));

    await startFresh();
    await fs.writeFile(path.join(tmp, 'not-a-folder'), '');
    process.env.DGC_RIGPULSE_ADMIN_DIR = path.join(tmp, 'not-a-folder', 'secure');
    assert.match((await setPowerPlan(HIGH)).error, /^Nothing was changed, /);

    await startFresh();
    win.isAdmin = 'unknown';
    assert.match((await applyTweak('game-mode')).error, /^Nothing was changed, .*Administrator status/);
    assert.equal(win.changeCount, 0);
    assert.deepEqual(await readAuditEntries(), []);
  });

  it('checks and locks its protected folder once, not again for every change', async () => {
    const secureDir = await useProgramData();
    const programsFor = async (run) => {
      win.programCount = 0;
      assert.equal((await run()).ok, true);
      return win.programCount;
    };
    const locked = [];
    win.onLock = (dir) => locked.push(dir);
    const first = await programsFor(() => applyTweak('game-mode'));
    assert.deepEqual(locked, [path.dirname(secureDir), secureDir]);
    // What is left is reading the setting and writing it.
    const undo = async () => revertAuditAction((await readAuditEntries())[0].id);
    assert.equal(await programsFor(undo), 2);
    assert.equal(await programsFor(() => applyTweak('game-mode')), 2);
    assert.ok(first <= 8, `The first change started ${first} programs`);

    // A folder that was replaced is not trusted because its predecessor was.
    await fs.rename(secureDir, `${secureDir}-old`);
    await fs.cp(`${secureDir}-old`, secureDir, { recursive: true });
    win.planted = path.join(secureDir, 'audit-key.bin');
    assert.match((await undo()).error, /Refusing untrusted item .*audit-key\.bin/);
    assert.equal(locked.length, 2);
    win.planted = null;
    assert.equal((await undo()).ok, true);
    assert.deepEqual(locked.slice(2), [secureDir]);

    // Gone completely: made and locked again, instead of left open to everyone.
    await fs.rm(path.dirname(secureDir), { recursive: true });
    assert.equal((await applyTweak('game-mode')).ok, true);
    assert.deepEqual(locked.slice(3), [path.dirname(secureDir), secureDir]);
  });

  it('refuses a signing key planted just before the folder is locked', async () => {
    const secureDir = await useProgramData();
    const keyPath = path.join(secureDir, 'audit-key.bin');
    win.onLock = async (dir) => {
      if (dir !== secureDir) return;
      await fs.writeFile(keyPath, Buffer.alloc(32));
      win.planted = keyPath;
    };
    const refused = /^Nothing was changed, .*Refusing untrusted item .*audit-key\.bin/;
    assert.match((await applyTweak('game-mode')).error, refused);
    win.onLock = null;
    assert.match((await applyTweak('game-mode')).error, refused);
    assert.equal(win.changeCount, 0);
  });

  it('undoes an older change without leaving a newer value behind', async () => {
    await setPowerPlan(HIGH);
    await setPowerPlan(SAVER);
    const [, older] = await readAuditEntries();

    const asked = await revertAuditAction(older.id);
    assert.equal(asked.ok, false);
    assert.equal(asked.needsConfirm, true);
    assert.equal(asked.newerCount, 1);
    assert.match(asked.error, /changed again later: Switched power plan from "High performance" to "Power saver"\./);
    assert.equal(win.activePlan, SAVER);

    const done = await revertAuditAction(older.id, { force: true });
    assert.equal(done.ok, true);
    assert.equal(done.alsoRevertedIds.length, 1);
    assert.equal(win.activePlan, BALANCED);
    assert.deepEqual((await readAuditEntries()).map((e) => e.status), ['reverted', 'reverted']);
  });

  it('undoes newest first, and Undo All, without asking', async () => {
    await setPowerPlan(HIGH);
    await setPowerPlan(SAVER);
    await applyTweak('game-mode', 'recommended');
    await applyTweak('game-mode', 'default');
    assert.equal(win.registry[GAME_MODE], undefined);

    const [newestTweak] = await readAuditEntries();
    assert.equal((await revertAuditAction(newestTweak.id)).ok, true);
    assert.equal(win.registry[GAME_MODE], 1);

    const all = await revertAllAuditActions();
    assert.equal(all.revertedCount, 3);
    assert.equal(all.failedCount + all.leftAloneCount, 0);
    assert.equal(win.activePlan, BALANCED);
    assert.deepEqual(win.registry, {});
  });

  it('never pushes a change that can still be undone out of the history', async () => {
    await applyTweak('game-mode');
    await setPowerPlan(HIGH);
    const [plan, tweak] = await readAuditEntries();
    await markAuditReverted(plan.id);
    const cleanings = Array.from({ length: 600 }, (_, n) => ({ id: `cleaning-${n}`, reversible: false }));
    await fs.writeFile(auditFile, JSON.stringify([...cleanings, ...(await readAuditEntries())]));

    const newest = await appendAuditEntry({ action: 'clean-caches', reversible: false });
    const kept = await readAuditEntries();
    assert.equal(kept[0].id, newest.id);
    assert.deepEqual(kept.slice(500).map((e) => e.id), [tweak.id]);
    assert.equal((await revertAuditAction(tweak.id)).ok, true);
  });

  it('restores the Windows default, and undo brings back what the person had', async () => {
    for (const tweak of CURATED_TWEAKS.filter((t) => evaluateTweakCompatibility(t, 26100).supported)) {
      const valueOf = ({ registryPath, valueName }) => win.registry[`${registryPath}\\${valueName}`];
      const values = [tweak, ...(tweak.companionValues ?? [])];
      for (const { registryPath, valueName } of values) win.registry[`${registryPath}\\${valueName}`] = 7;
      await applyTweak(tweak.id, 'recommended');
      assert.deepEqual(values.map(valueOf), values.map((v) => v.recommendedValue), tweak.id);
      await applyTweak(tweak.id, 'default');
      assert.deepEqual(values.map(valueOf), values.map((v) => v.defaultValue ?? undefined), tweak.id);
      assert.equal((await revertAllAuditActions()).revertedCount, 2);
      assert.ok(values.every((v) => valueOf(v) === 7), tweak.id);
    }
  });

  it('applies a profile without switching on what Windows already does', async () => {
    const applied = await applyOptimizerPreset('gaming-low-latency');
    assert.equal(applied.failed.length, 0);
    assert.deepEqual(applied.alreadyOptimized.map((t) => t.id), ['game-mode']);
    assert.equal(win.registry[GAME_MODE], undefined);
    await revertAllAuditActions();
    assert.deepEqual(win.registry, {});
    assert.equal(win.activePlan, BALANCED);

    // Someone who turned it off gets it turned on.
    win.registry[GAME_MODE] = 0;
    await applyOptimizerPreset('gaming-low-latency');
    assert.equal(win.registry[GAME_MODE], 1);
  });

  it('lists beforehand exactly what a profile will change', async () => {
    for (const { id } of OPTIMIZER_PRESETS) {
      for (const desktop of [true, false]) {
        resetWindows();
        win.isAdmin = desktop;
        win.activePlan = SAVER;
        const hasBattery = !desktop;
        const { presets } = await getOptimizerPresets({ hasBattery });
        const { changes, skipped, powerPlanChange } = presets.find((p) => p.id === id);
        assert.ok(changes.length > 0);
        assert.equal(skipped.length > 0, !desktop);

        const result = await applyOptimizerPreset(id, { hasBattery });
        assert.deepEqual(result.failed, []);
        assert.deepEqual(result.applied, changes.map((c) => ({ id: c.id, title: c.title })));
        assert.deepEqual(result.skipped, skipped);
        assert.equal(result.rebootRequired, changes.some((c) => c.rebootRequired));
        assert.equal(win.plans.get(win.activePlan), powerPlanChange?.to ?? 'Power saver');
        assert.equal(result.powerPlanSwitched, powerPlanChange?.to ?? null);

        const now = (await getOptimizerPresets({ hasBattery })).presets.find((p) => p.id === id);
        assert.deepEqual([now.changes, now.powerPlanChange], [[], null]);
      }
    }
  });

  it('says how to do it yourself when Windows protects a setting', async () => {
    os.release = () => '10.0.19045';
    win.failure = 'clean';
    const refused = await applyTweak('win10-news-interests');
    assert.match(refused.error, /^Windows protects this setting .*right-click the taskbar/);
    assert.deepEqual(await readAuditEntries(), []);

    // Applied before Windows started to protect it.
    win.failure = null;
    assert.equal((await applyTweak('win10-news-interests')).ok, true);
    win.failure = 'clean';
    const [entry] = await readAuditEntries();
    assert.equal((await revertAuditAction(entry.id)).error, refused.error);
    assert.equal((await readAuditEntries())[0].status, 'applied');

    // A profile must not contain a change that is known to be refused.
    const refusable = new Set(CURATED_TWEAKS.filter((t) => t.refusedHelp).map((t) => t.id));
    assert.deepEqual(OPTIMIZER_PRESETS.flatMap((p) => p.tweakIds.filter((id) => refusable.has(id))), []);
  });

  it('stops when a newer change to the same setting cannot be undone first', async () => {
    await setPowerPlan(HIGH);
    await setPowerPlan(SAVER);
    const [, older] = await readAuditEntries();
    win.failure = 'clean';
    const res = await revertAuditAction(older.id, { force: true });
    win.failure = null;
    assert.equal(res.ok, false);
    assert.match(res.error, /has to be undone first, and that failed/);
    assert.equal(win.activePlan, SAVER);
    assert.deepEqual((await readAuditEntries()).map((e) => e.status), ['applied', 'applied']);
  });

  it('is not blocked by a newer change that can never be undone', async () => {
    win.plans.set('11111111-2222-3333-4444-555555555555', 'My plan');
    await setPowerPlan('11111111-2222-3333-4444-555555555555');
    await setPowerPlan(HIGH);
    win.plans.delete('11111111-2222-3333-4444-555555555555');
    const [newer, older] = await readAuditEntries();
    assert.match((await revertAuditAction(newer.id)).error, /"My plan" is no longer on this PC/);
    assert.equal((await revertAuditAction(older.id, { force: true })).ok, true);
    assert.equal(win.activePlan, BALANCED);
  });

  it('undoes everything that used an unlocked plan before deleting it', async () => {
    await unlockUltimatePerformancePlan();
    const ultimate = [...win.plans.keys()].at(-1);
    await setPowerPlan(ultimate);
    await setPowerPlan(HIGH);
    await setPowerPlan(SAVER);
    const unlock = (await readAuditEntries()).at(-1);
    assert.equal((await revertAuditAction(unlock.id)).newerCount, 3);
    assert.equal((await revertAuditAction(unlock.id, { force: true })).ok, true);
    assert.equal(win.activePlan, BALANCED);
    assert.equal(win.plans.has(ultimate), false);
    assert.ok((await readAuditEntries()).every((e) => e.status === 'reverted'));

    // Unlocking a plan without using it says nothing about which plan is active.
    await startFresh();
    await setPowerPlan(HIGH);
    await unlockUltimatePerformancePlan();
    const [, switched] = await readAuditEntries();
    assert.equal((await revertAuditAction(switched.id)).ok, true);
    assert.equal(win.activePlan, BALANCED);
    assert.equal(win.plans.size, 4);
  });

  it('asks before replacing a value that something else has set since', async () => {
    const cases = [
      { kind: 'power plan', outside: () => (win.activePlan = SAVER), says: /is now "Power saver"/ },
      { kind: 'service', outside: () => (win.serviceStart = 'Manual'), says: /startup is now Manual/ },
      { kind: 'tweak', outside: () => (win.registry[GAME_MODE] = 7), says: /has changed since/ },
    ];
    for (const { kind, outside, says } of cases) {
      await startFresh();
      const { make, read } = KINDS.find((k) => k.kind === kind);
      const original = read();
      await make();
      outside();
      const changed = read();
      const [entry] = await readAuditEntries();

      const asked = await revertAuditAction(entry.id);
      assert.equal(asked.needsConfirm, true, kind);
      assert.match(asked.error, says);

      const all = await revertAllAuditActions();
      assert.equal(all.ok, true);
      assert.equal(all.leftAloneCount, 1);
      assert.equal(all.revertedCount + all.failedCount, 0);
      assert.deepEqual(read(), changed);

      assert.equal((await revertAuditAction(entry.id, { force: true })).ok, true);
      assert.deepEqual(read(), original);
    }

    // Already back to the old value: nothing would be lost, so there is nothing to ask.
    await startFresh();
    await setPowerPlan(HIGH);
    win.activePlan = BALANCED;
    assert.equal((await revertAuditAction((await readAuditEntries())[0].id)).ok, true);
  });

  it('refuses an entry whose wording was edited, and still accepts entries from 1.4.0', async () => {
    const edit = async (changes) => {
      const [entry] = await readAuditEntries();
      await fs.writeFile(auditFile, JSON.stringify([{ ...entry, ...changes(entry) }]));
      return revertAuditAction(entry.id);
    };
    for (const changes of [
      () => ({ summary: 'Turned off the firewall' }),
      () => ({ details: 'Safe to undo' }),
      () => ({ before: { guid: SAVER, name: 'Balanced' } }),
    ]) {
      await startFresh();
      await setPowerPlan(HIGH);
      assert.match((await edit(changes)).error, /failed its integrity check/);
      assert.equal(win.activePlan, HIGH);
    }

    const signedBy140 = async (entry) =>
      computeAuditRecordHmac(entry, await fs.readFile(keyFile), { version: 1 });
    await startFresh();
    await setPowerPlan(HIGH);
    const [entry] = await readAuditEntries();
    const integrity = await signedBy140(entry);
    assert.notEqual(integrity, entry.integrity);
    assert.match(
      (await edit(() => ({ integrity, before: { guid: SAVER } }))).error,
      /failed its integrity check/
    );
    assert.equal((await edit(() => ({ integrity, before: entry.before }))).ok, true);
    assert.equal(win.activePlan, BALANCED);
  });

  it('keeps the signed text when an entry is undone, and corrects a list it could not save', async () => {
    await removeDefenderExclusion({ type: 'path', value: 'C:\\Games' });
    const [signed] = await readAuditEntries();
    assert.ok(signed.details);

    failSaves('audit-log.json');
    const undone = await revertAuditAction(signed.id);
    fs.writeFile = realWriteFile;
    assert.equal(undone.ok, false);
    assert.match(undone.error, /is back to how it was, but .*could not mark it as undone/);
    assert.deepEqual(win.exclusions, ['C:\\Games']);
    assert.equal((await readAuditEntries())[0].status, 'applied');

    assert.match((await revertAuditAction(signed.id)).error, /already reverted/);
    const [entry] = await readAuditEntries();
    assert.equal(entry.status, 'reverted');
    assert.equal(entry.details, signed.details);
    assert.equal(computeAuditRecordHmac(entry, await fs.readFile(keyFile)), entry.integrity);
  });

  it('lists changes, asks, and then undoes through the local API', async () => {
    const { server, sessionToken } = createRigPulseServer({ strictAuth: true });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const call = async (route, options = {}) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}/api/safety/${route}`, {
        ...options,
        headers: { 'Content-Type': 'application/json', 'X-RigPulse-Token': sessionToken },
      });
      return { status: res.status, body: await res.json() };
    };
    const undo = (body) => call('revert', { method: 'POST', body: JSON.stringify(body) });
    const listed = async () => (await call('audit')).body.entries.map((e) => e.status);
    try {
      // While a change is still being made, the list doesn't call it unconfirmed.
      win.beforeChange = async () => assert.deepEqual(await listed(), []);
      await setPowerPlan(HIGH);
      win.beforeChange = null;
      assert.deepEqual(await listed(), ['applied']);

      await setPowerPlan(SAVER);
      const [, { id }] = await readAuditEntries();
      const asked = await undo({ id });
      assert.equal(asked.status, 409);
      assert.equal(asked.body.needsConfirm, true);
      assert.equal((await undo({ id, force: 'yes' })).status, 409);
      assert.equal((await undo({ id, force: true })).status, 200);
      assert.equal(win.activePlan, BALANCED);

      // Undo All says how far it is, also to a screen that is opened halfway.
      await setPowerPlan(HIGH);
      await applyTweak('game-mode');
      const progress = [];
      win.beforeChange = async () => progress.push((await call('audit')).body.undoAllProgress);
      assert.equal((await call('revert-all', { method: 'POST' })).body.revertedCount, 2);
      assert.deepEqual(progress, [{ done: 0, total: 2 }, { done: 1, total: 2 }]);
      assert.equal((await call('audit')).body.undoAllProgress, null);
    } finally {
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
