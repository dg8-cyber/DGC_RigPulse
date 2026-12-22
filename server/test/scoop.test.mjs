import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { escapePsSingleQuoted, runPowerShellJson } from '../lib/ps.mjs';

// Scoop keeps the data of an app in another folder and puts a link to it in the app's own. RigPulse refuses
// links, because it runs as administrator and they could lead it anywhere. These tests check that it accepts
// this one link, and no other.
const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rigpulse-scoop-')));
process.env.DGC_RIGPULSE_ADMIN_DIR = path.join(tmp, 'admin');
delete process.env.DGC_RIGPULSE_DATA_DIR;
delete process.env.RIGPULSE_DATA_DIR;
after(() => fs.rm(tmp, { recursive: true, force: true, maxRetries: 10 }));

const link = (target, from) => fs.symlink(target, from, 'junction');
const load = (dir, file) => import(pathToFileURL(path.join(dir, 'server', 'lib', file)).href);

/** Puts RigPulse into a folder, with a link to `dataDir` in place of its data folder. */
async function install(dir, dataDir) {
  await fs.cp('server', path.join(dir, 'server'), { recursive: true, filter: (file) => !file.endsWith('test') });
  await fs.copyFile('package.json', path.join(dir, 'package.json'));
  await fs.writeFile(path.join(dir, 'portable.txt'), '');
  await fs.mkdir(dataDir, { recursive: true });
  await link(dataDir, path.join(dir, 'data'));
  return dir;
}

/** The folders that Scoop uses for RigPulse, in a Scoop folder with this name. */
function scoopFolders(name) {
  const scoop = path.join(tmp, name);
  const app = path.join(scoop, 'apps', 'dgc-rigpulse');
  const persist = path.join(scoop, 'persist', 'dgc-rigpulse');
  return { scoop, app, persist, dataDir: path.join(persist, 'data') };
}

// What a link in place of the data folder could lead to instead
const OTHER_LINKS = [
  { name: 'to any other folder', leadsTo: ({ scoop }) => path.join(scoop, 'outside') },
  { name: 'to the data of another app', leadsTo: ({ scoop }) => path.join(scoop, 'persist', 'other-app', 'data') },
  { name: 'to the folder above', leadsTo: ({ persist }) => persist },
  { name: 'to a folder inside', leadsTo: ({ dataDir }) => path.join(dataDir, 'inside') },
  {
    name: 'to the right place, where a second link leads on',
    leadsTo: ({ dataDir }) => dataDir,
    async prepare({ scoop, persist, dataDir }) {
      const outside = path.join(scoop, 'outside');
      await fs.mkdir(outside, { recursive: true });
      await fs.mkdir(persist, { recursive: true });
      await link(outside, dataDir);
    },
  },
  {
    name: 'from a folder that is not one of Scoop',
    leadsTo: ({ dataDir }) => dataDir,
    from: ({ scoop }) => path.join(scoop, 'my apps', 'dgc-rigpulse', '1.5.0'),
  },
];

describe('RigPulse installed through Scoop', { timeout: 60_000 }, () => {
  it('keeps its data where Scoop keeps it, and finds it again after an update', async () => {
    const { app, dataDir } = scoopFolders('scoop');
    const oldDir = await install(path.join(app, '1.5.0'), dataDir);
    const old = await load(oldDir, 'audit-store.mjs');
    assert.equal(old.getDataDir(), dataDir);
    const first = await old.appendAuditEntry({ action: 'first' });
    await (await load(oldDir, 'updater.mjs')).updateUpdaterSettings({ autoCheckUpdates: false });

    // Scoop puts the next version into a folder of its own. "scoop cleanup" then takes the link of the old one
    // away, even if that is still open.
    const newDir = await install(path.join(app, '1.6.0'), dataDir);
    await fs.unlink(path.join(oldDir, 'data'));
    const second = await old.appendAuditEntry({ action: 'second' });
    const profile = await (await load(oldDir, 'optimizer.mjs')).saveCustomProfile({ title: 'Mine', tweakIds: ['game-mode'] });
    assert.equal(profile.ok, true, profile.error);
    const { logUnexpectedError } = await load(oldDir, 'error-log.mjs');
    assert.equal(logUnexpectedError(new Error('test'), 'test'), path.join(dataDir, 'error-log.txt'));
    assert.equal(existsSync(path.join(oldDir, 'data')), false);

    const entries = await (await load(newDir, 'audit-store.mjs')).readAuditEntries();
    assert.deepEqual(entries.map((e) => e.id), [second.id, first.id]);
    assert.equal((await (await load(newDir, 'updater.mjs')).readUpdaterSettings()).autoCheckUpdates, false);
    const profiles = await (await load(newDir, 'optimizer.mjs')).readCustomProfiles();
    assert.deepEqual(profiles.map((p) => p.title), ['Mine']);
  });

  for (const [idx, { name, leadsTo, prepare, from }] of OTHER_LINKS.entries()) {
    it(`saves nothing through a link ${name}`, async () => {
      const place = scoopFolders(`other ${idx}`);
      await prepare?.(place);
      const target = leadsTo(place);
      const dir = await install(from?.(place) ?? path.join(place.app, '1.5.0'), target);
      const store = await load(dir, 'audit-store.mjs');
      assert.equal(store.findScoopDataDir(dir), null);
      await assert.rejects(store.appendAuditEntry({ action: 'test' }), /Refusing symbolic link/);
      assert.equal((await load(dir, 'error-log.mjs')).logUnexpectedError(new Error('test'), 'test'), null);
      assert.deepEqual(await fs.readdir(target), []);
    });
  }

  it('notices when a folder above its data is swapped for a link while it is open', async () => {
    const { app, persist, dataDir } = scoopFolders('swapped');
    const dir = await install(path.join(app, '1.5.0'), dataDir);
    const store = await load(dir, 'audit-store.mjs');
    const { logUnexpectedError } = await load(dir, 'error-log.mjs');
    await store.appendAuditEntry({ action: 'test' });

    for (const folder of [persist, path.dirname(persist)]) {
      const outside = path.join(tmp, `swapped ${path.basename(folder)}`);
      await fs.mkdir(outside);
      await fs.rename(folder, `${folder} before`);
      await link(outside, folder);
      await assert.rejects(store.appendAuditEntry({ action: 'test' }), /Refusing symbolic link/);
      assert.equal(logUnexpectedError(new Error('test'), 'test'), null);
      assert.deepEqual(await fs.readdir(outside), []);
      await fs.unlink(folder);
      await fs.rename(`${folder} before`, folder);
    }
    assert.equal((await store.readAuditEntries()).length, 1);
  });
});

describe('The launcher in a copy from Scoop', { skip: process.platform !== 'win32', timeout: 60_000 }, () => {
  it('works from the real folder, and accepts the same link as the server', async () => {
    const { app, dataDir } = scoopFolders('launcher');
    const dir = await install(path.join(app, '1.5.0'), dataDir);
    await link(dir, path.join(app, 'current'));
    const others = [];
    for (const [idx, { leadsTo, prepare, from }] of OTHER_LINKS.entries()) {
      const place = scoopFolders(`launcher ${idx}`);
      await prepare?.(place);
      others.push(await install(from?.(place) ?? path.join(place.app, '1.5.0'), leadsTo(place)));
    }

    const quote = (value) => `'${escapePsSingleQuoted(value)}'`;
    const dll = path.join(tmp, 'launcher.dll');
    const res = await runPowerShellJson(
      `
      $ErrorActionPreference = 'Stop'
      Add-Type -Path ${quote(path.resolve('launcher', 'DGC_RigPulseLauncher.cs'))} -ReferencedAssemblies System.Windows.Forms -OutputAssembly ${quote(dll)}
      $program = [Reflection.Assembly]::LoadFile(${quote(dll)}).GetType('DGC_RigPulseLauncher.Program')
      function Ask([string]$method, [object[]]$values) {
        $program.GetMethod($method, [Reflection.BindingFlags]'NonPublic, Static').Invoke($null, $values)
      }
      [PSCustomObject]@{
        root = Ask 'ResolveLinks' @(${quote(path.join(app, 'current') + path.sep)})
        rootWithoutLink = Ask 'ResolveLinks' @(${quote(dir)})
        profile = Ask 'ResolveAppProfileDir' @(${quote(dir)}, $true)
        otherProfiles = @(${others.map((other) => `(Ask 'ResolveAppProfileDir' @(${quote(other)}, $true))`).join(', ')})
      } | ConvertTo-Json -Compress
      `,
      { timeoutMs: 45_000 }
    );
    assert.ok(res.ok, res.error);
    assert.equal(res.data.root, dir);
    assert.equal(res.data.rootWithoutLink, dir);
    assert.equal(res.data.profile, path.join(dataDir, 'app-profile'));
    assert.equal(res.data.otherProfiles.length, OTHER_LINKS.length);
    for (const profile of res.data.otherProfiles) assert.match(profile, /\\AppData\\Local\\DGC_RigPulse\\app-profile$/i);
  });
});
