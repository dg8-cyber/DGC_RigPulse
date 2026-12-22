import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { subscribe, unsubscribe } from 'node:diagnostics_channel';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

// Makes real changes to Windows and undoes them. That is only safe on a machine nobody uses, so
// these tests run on GitHub's Windows machine and are skipped everywhere else, also on a developer's PC.
const onGitHubWindows = process.platform === 'win32' && process.env.GITHUB_ACTIONS === 'true';
const NAME = 'RigPulseUndoTest';
const STARTUP_NAME = `${NAME} [x64]`; // brackets are wildcards in PowerShell
const EXAMPLE_DIR = `C:\\${NAME}`;
const RUN_KEY = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run';
const APPROVED_KEY =
  'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run';
const SHORTCUT_NAME = `${NAME} Łódź [x64].lnk`;
const SERVICE_KEY = `HKLM:\\SYSTEM\\CurrentControlSet\\Services\\${NAME}`;

describe('Undo on a real Windows machine', { skip: !onGitHubWindows }, () => {
  let app;
  let tmp;

  const ps = async (script) => {
    const res = await app.runPowerShell(`$ErrorActionPreference = 'Stop'; ${script}`, { timeoutMs: 60000 });
    assert.equal(res.ok, true, `${script}\n${res.stderr}`);
    return res.stdout.trim();
  };
  const registryValue = (key, name) =>
    ps(
      `if (Test-Path -LiteralPath '${key}') { $v = (Get-Item -LiteralPath '${key}').GetValue('${name}'); if ($null -ne $v) { $v -join ',' } }`
    );
  // A new Windows account has no startup apps yet, and then these keys don't exist either.
  const addRegistryValue = (key, name, type, value) =>
    ps(
      `if (-not (Test-Path -LiteralPath '${key}')) { New-Item -Path '${key}' -Force | Out-Null }; New-ItemProperty -LiteralPath '${key}' -Name '${name}' -PropertyType ${type} -Value ${value} -Force | Out-Null`
    );

  before(async () => {
    tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rigpulse-undo-windows-'));
    process.env.DGC_RIGPULSE_DATA_DIR = path.join(tmp, 'data');
    process.env.DGC_RIGPULSE_ADMIN_DIR = path.join(tmp, 'admin');
    app = {
      ...(await import('../lib/ps.mjs')),
      ...(await import('../lib/audit-store.mjs')),
      ...(await import('../lib/background-audit.mjs')),
      ...(await import('../lib/security.mjs')),
      ...(await import('../lib/optimizer.mjs')),
    };
    assert.equal(await app.checkIsAdmin(), true);
  });
  after(async () => {
    if (tmp) await fs.rm(tmp, { recursive: true, force: true });
  });

  const KINDS = [
    {
      kind: 'tweak',
      make: () => app.applyTweak('game-mode'),
      read: () => registryValue('HKCU:\\Software\\Microsoft\\GameBar', 'AutoGameModeEnabled'),
    },
    {
      kind: 'tweak with several values',
      make: () => app.applyTweak('game-dvr'),
      read: async () => [
        await registryValue('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR', 'AppCaptureEnabled'),
        await registryValue('HKCU:\\System\\GameConfigStore', 'GameDVR_Enabled'),
        await registryValue('HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\GameDVR', 'AllowGameDVR'),
      ],
    },
    {
      kind: 'startup app without a saved flag',
      setUp: () => addRegistryValue(RUN_KEY, STARTUP_NAME, 'String', `'${EXAMPLE_DIR}\\app.exe'`),
      make: () => app.toggleStartupItem({ scope: 'HKCU', name: STARTUP_NAME, enabled: false }),
      read: () => registryValue(APPROVED_KEY, STARTUP_NAME),
    },
    {
      kind: 'startup app with a saved flag',
      setUp: () =>
        addRegistryValue(APPROVED_KEY, STARTUP_NAME, 'Binary', '([byte[]](6,0,0,0,9,8,7,6,5,4,3,2))'),
      make: () => app.toggleStartupItem({ scope: 'HKCU', name: STARTUP_NAME, enabled: false }),
      read: () => registryValue(APPROVED_KEY, STARTUP_NAME),
      cleanUp: () =>
        ps(`Remove-ItemProperty -LiteralPath '${RUN_KEY}', '${APPROVED_KEY}' -Name '${STARTUP_NAME}'`),
    },
    {
      kind: 'app in the Startup folder',
      setUp: () =>
        ps(
          `$folder = [Environment]::GetFolderPath('Startup')
          $link = (New-Object -ComObject WScript.Shell).CreateShortcut("$folder\\${NAME}.lnk")
          $link.TargetPath = '${EXAMPLE_DIR}\\app.exe'
          $link.Arguments = '--hidden'
          $link.Save()
          Rename-Item -LiteralPath "$folder\\${NAME}.lnk" -NewName '${SHORTCUT_NAME}'`
        ),
      make: () =>
        app.toggleStartupItem({ scope: 'HKCU', runKey: 'StartupFolder', name: SHORTCUT_NAME, enabled: false }),
      read: async () => {
        const { items } = await app.getStartupItems();
        const { command, enabled, impact } = items.find((item) => item.name === SHORTCUT_NAME);
        assert.deepEqual([command, impact], [`"${EXAMPLE_DIR}\\app.exe" --hidden`, 'orphaned']);
        return [enabled, await registryValue(`${APPROVED_KEY}StartupFolder`, SHORTCUT_NAME)];
      },
      cleanUp: () =>
        ps(`Remove-Item -LiteralPath (Join-Path ([Environment]::GetFolderPath('Startup')) '${SHORTCUT_NAME}')`),
    },
    {
      kind: 'service that starts delayed',
      setUp: () =>
        ps(
          `New-Service -Name '${NAME}' -BinaryPathName '"${EXAMPLE_DIR}\\service.exe"' -StartupType Automatic | Out-Null; sc.exe config '${NAME}' start= delayed-auto | Out-Null`
        ),
      make: () => app.setServiceStartupMode(NAME, 'Disabled'),
      read: async () => [
        await registryValue(SERVICE_KEY, 'Start'),
        await registryValue(SERVICE_KEY, 'DelayedAutostart'),
      ],
      cleanUp: () => ps(`sc.exe delete '${NAME}' | Out-Null`),
    },
    {
      kind: 'scheduled task',
      setUp: () =>
        ps(
          `Register-ScheduledTask -TaskName '${NAME}' -Action (New-ScheduledTaskAction -Execute '${EXAMPLE_DIR}\\app.exe') | Out-Null`
        ),
      make: () => app.toggleScheduledTask({ taskPath: '\\', taskName: NAME, enabled: false }),
      read: () => ps(`[string](Get-ScheduledTask -TaskPath '\\' -TaskName '${NAME}').State`),
      cleanUp: () => ps(`Unregister-ScheduledTask -TaskName '${NAME}' -Confirm:$false`),
    },
    {
      kind: 'antivirus exclusion',
      optional: 'Windows Defender',
      setUp: () => ps(`Add-MpPreference -ExclusionPath '${EXAMPLE_DIR}'`),
      make: () => app.removeDefenderExclusion({ type: 'path', value: EXAMPLE_DIR }),
      read: () => ps(`@((Get-MpPreference).ExclusionPath) -contains '${EXAMPLE_DIR}'`),
      cleanUp: () => ps(`Remove-MpPreference -ExclusionPath '${EXAMPLE_DIR}'`),
    },
    {
      kind: 'firewall rule',
      setUp: () =>
        ps(
          `New-NetFirewallRule -Name '${NAME}' -DisplayName '${NAME}' -Direction Inbound -Action Allow -Program '${EXAMPLE_DIR}\\app.exe' | Out-Null`
        ),
      make: () => app.setFirewallAppRuleEnabled({ name: NAME, enabled: false }),
      read: () => ps(`[string](Get-NetFirewallRule -Name '${NAME}').Enabled`),
      cleanUp: () => ps(`Remove-NetFirewallRule -Name '${NAME}'`),
    },
  ];

  for (const { kind, optional, setUp, make, read, cleanUp } of KINDS) {
    it(`changes and puts back: ${kind}`, async (t) => {
      if (optional) {
        try {
          await setUp();
        } catch (err) {
          t.skip(`${optional} is not available on this machine: ${err.message}`);
          return;
        }
      }
      try {
        if (!optional) await setUp?.();
        const original = await read();
        const made = await make();
        assert.equal(made.ok, true, made.error);
        assert.notDeepEqual(await read(), original);
        const [entry] = await app.readAuditEntries();
        assert.equal(entry.status, 'applied');

        const undone = await app.revertAuditAction(entry.id);
        assert.equal(undone.ok, true, undone.error);
        assert.deepEqual(await read(), original);
      } finally {
        await cleanUp?.().catch((err) => t.diagnostic(`Could not clean up: ${err.message}`));
      }
    });
  }

  it('locks its folder once per launch, for administrators only', async (t) => {
    const { DGC_RIGPULSE_ADMIN_DIR, ProgramData } = process.env;
    const started = [];
    const onStart = ({ process: program }) => started.push(program);
    const names = () => started.map((program) => path.basename(program.spawnfile)).join(', ');
    const readAccess = (target) =>
      ps(
        `$acl = Get-Acl -LiteralPath '${target}'; @($acl.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier]).IdentityReference.Value | Sort-Object) -join ' '`
      );
    const onlyAdmins = 'S-1-5-18 S-1-5-32-544';
    delete process.env.DGC_RIGPULSE_ADMIN_DIR;
    process.env.ProgramData = path.join(tmp, 'program-data');
    subscribe('child_process', onStart);
    try {
      const made = await app.applyTweak('game-mode');
      assert.equal(made.ok, true, made.error);
      t.diagnostic(`First change: ${names()}`);
      const secureDir = app.resolveProtectedAdminRoot();
      const keyPath = path.join(secureDir, 'audit-key.bin');
      for (const target of [path.dirname(secureDir), secureDir, keyPath]) {
        assert.equal(await readAccess(target), onlyAdmins, target);
      }

      started.length = 0;
      const undone = await app.revertAuditAction((await app.readAuditEntries())[0].id);
      assert.equal(undone.ok, true, undone.error);
      assert.equal(started.length, 2, names()); // reads the setting, and writes it

      // The next launch checks what it finds there before trusting it.
      const nextLaunch = await import('../lib/audit-store.mjs?next-launch');
      assert.equal(await nextLaunch.ensureProtectedAdminDir(), secureDir);
      await ps(`icacls.exe '${keyPath}' /setowner '*S-1-5-32-545' | Out-Null`);
      const planted = await import('../lib/audit-store.mjs?planted-key');
      await assert.rejects(planted.ensureProtectedAdminDir(), /Refusing untrusted item .*audit-key\.bin/);
    } finally {
      unsubscribe('child_process', onStart);
      Object.assign(process.env, { DGC_RIGPULSE_ADMIN_DIR, ProgramData });
    }
  });

  it('returns to the original power plan when the oldest change is undone first', async () => {
    const powercfg = (...args) => app.runExe('powercfg', args);
    const { plans } = await app.getPowerPlans();
    const original = plans.find((p) => p.active);
    const copies = [crypto.randomUUID(), crypto.randomUUID()];
    try {
      for (const copy of copies) {
        const made = await powercfg('/duplicatescheme', original.guid, copy);
        assert.equal(made.ok, true, made.stderr);
      }
      for (const copy of copies) {
        const switched = await app.setPowerPlan(copy);
        assert.equal(switched.ok, true, switched.error);
      }
      const [, older] = await app.readAuditEntries();
      const activePlan = async () => (await app.getPowerPlans()).plans.find((p) => p.active).guid;

      assert.equal((await app.revertAuditAction(older.id)).needsConfirm, true);
      assert.equal(await activePlan(), copies[1]);
      assert.equal((await app.revertAuditAction(older.id, { force: true })).ok, true);
      assert.equal(await activePlan(), original.guid);
    } finally {
      await powercfg('/setactive', original.guid);
      for (const copy of copies) await powercfg('/delete', copy);
    }
  });

  it('unlocks Ultimate Performance under the GUID in the undo record, or leaves no trace', async (t) => {
    const historyLength = (await app.readAuditEntries()).length;
    const guids = async () => (await app.getPowerPlans()).plans.map((p) => p.guid).sort();
    const original = await guids();
    const unlocked = await app.unlockUltimatePerformancePlan();
    const history = await app.readAuditEntries();
    if (!unlocked.ok || unlocked.alreadyUnlocked) {
      t.diagnostic(unlocked.error ?? unlocked.message);
      assert.equal(history.length, historyLength);
      return;
    }
    assert.deepEqual(await guids(), [...original, history[0].before.createdGuid].sort());
    assert.equal((await app.revertAuditAction(history[0].id)).ok, true);
    assert.deepEqual(await guids(), original);
  });
});

// Someone who is not an administrator opens RigPulse with the password of another account.
describe('A second account on a real Windows machine', { skip: !onGitHubWindows }, () => {
  const OTHER = 'RigPulseOther';
  const DIR = `C:\\${OTHER}`;
  let ps;

  before(async () => {
    ps = await import('../lib/ps.mjs');
    await fs.mkdir(DIR);
  });
  after(async () => {
    if (!ps) return;
    await ps.runPowerShell(`Remove-LocalUser -Name '${OTHER}'`);
    await fs.rm(DIR, { recursive: true, force: true });
  });

  it('is noticed, and nothing personal is changed for it', async () => {
    const lib = (name) => JSON.stringify(new URL(`../lib/${name}.mjs`, import.meta.url).href);
    const answerFile = path.join(DIR, 'answer.json');
    await fs.writeFile(
      path.join(DIR, 'open-app.mjs'),
      `import fs from 'node:fs';
      process.env.DGC_RIGPULSE_DATA_DIR = import.meta.dirname;
      const { getAccountContext } = await import(${lib('account-context')});
      const { applyTweak } = await import(${lib('optimizer')});
      const answer = { account: await getAccountContext(), tweak: await applyTweak('game-mode') };
      fs.writeFileSync(${JSON.stringify(answerFile)}, JSON.stringify(answer));`
    );
    const started = await ps.runPowerShell(
      `$ErrorActionPreference = 'Stop'
      icacls.exe '${DIR}' /grant '*S-1-5-32-545:(OI)(CI)M' | Out-Null
      $password = ConvertTo-SecureString '${crypto.randomBytes(24).toString('base64')}' -AsPlainText -Force
      New-LocalUser -Name '${OTHER}' -Password $password | Out-Null
      $login = New-Object System.Management.Automation.PSCredential("$env:COMPUTERNAME\\${OTHER}", $password)
      Start-Process '${process.execPath}' 'open-app.mjs' -WorkingDirectory '${DIR}' -Credential $login -WindowStyle Hidden -Wait
      [Environment]::UserName`,
      { timeoutMs: 60000 }
    );
    assert.equal(started.ok, true, started.stderr);

    const { account, tweak } = JSON.parse(await fs.readFile(answerFile, 'utf8'));
    assert.equal(account.status, 'different');
    assert.equal(tweak.ok, false);
    assert.equal(
      tweak.error,
      `This is turned off because DGC_RigPulse is running as "${OTHER}" while "${started.stdout}" is signed in to Windows.`
    );
  });
});
