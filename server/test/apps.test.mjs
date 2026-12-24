import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { listBiggestApps } from '../lib/telemetry.mjs';

// The Overview shows apps, but Windows only knows programs. This is what telemetry-worker.ps1 says about a
// made-up PC: `programs` are all that run, and `details` only tell more about those of the biggest apps.
const MB = 1024 ** 2;

function makePc() {
  const pc = { programs: [], programDetails: [], ownWindows: [] };
  let nextPid = 5000;
  /** Starts a program and returns its number. `details: null` is one that Windows says nothing about. */
  function start(name, mb, { pid = nextPid++, parentPid = 900, startTime = '2026-12-23T09:00:00Z', details = {} } = {}) {
    pc.programs.push({ pid, parentPid, name, memoryBytes: mb * MB, startTime });
    if (details) {
      pc.programDetails.push({
        pid,
        title: null,
        fromWindows: false,
        priority: 'Normal',
        signatureStatus: 'Valid',
        signerSubject: 'CN="Example, Inc.", O="Example, Inc.", C=US',
        ...details,
      });
    }
    return pid;
  }
  start('explorer', 120, { pid: 900, parentPid: 1, details: { fromWindows: true } });
  return { pc, start };
}

const nameAndSize = (app) => [app.name, app.memoryBytes / MB];

describe('The apps on the Overview', () => {
  it('add up everything that belongs to them, and have the names people know', () => {
    const { pc, start } = makePc();
    const chrome = start('chrome', 200);
    start('chrome', 400, { parentPid: chrome });
    start('chrome', 300, { parentPid: chrome });
    start('steamwebhelper', 250, { parentPid: start('steam', 90) });
    // The web pages inside an app are its own
    start('msedgewebview2', 350, { parentPid: start('ms-teams', 60) });
    start('notes', 130, { details: { title: 'Little Notes' } });

    assert.deepEqual(listBiggestApps(pc).map(nameAndSize), [
      ['Google Chrome', 900],
      ['Microsoft Teams', 410],
      ['Steam', 340],
      ['Little Notes', 130],
      ['File Explorer', 120],
    ]);
  });

  it('can be closed through their main program', () => {
    const { pc, start } = makePc();
    const main = start('editor', 80);
    for (let i = 0; i < 20; i += 1) start('editor', 100 + i, { parentPid: main });
    const [app] = listBiggestApps(pc);
    assert.equal(app.canClose, true);
    assert.deepEqual(app.programs[0], {
      pid: main,
      name: 'editor',
      memoryBytes: 80 * MB,
      priority: 'Normal',
      startTime: '2026-12-23T09:00:00Z',
      isMain: true,
      isProtected: false,
      signatureStatus: 'verified',
      signerName: 'Example, Inc.',
    });
    assert.deepEqual(app.programs.slice(1).map((program) => program.isMain), Array(11).fill(false));
    assert.equal(app.programs[1].memoryBytes, 119 * MB, 'the biggest come first');
    assert.equal(app.programCount, 21);

    // It is only closed when all windows are that were opened separately
    for (let i = 0; i < 15; i += 1) start('editor', 10);
    assert.equal(listBiggestApps(pc)[0].programs.filter((program) => program.isMain).length, 16);
  });

  it('keep what Windows needs, and what nobody can tell for sure', () => {
    const { pc, start } = makePc();
    start('SearchHost', 90, { details: { fromWindows: true } });
    start('MsMpEng', 240, { details: { fromWindows: null, signatureStatus: null } });
    start('guard', 230, { details: { fromWindows: null } });
    start('unknown', 220, { details: null });
    start('late', 210, { startTime: null });
    start('orphan', 200, { parentPid: null });
    start('lsass', 70, { details: { fromWindows: null } });
    for (let i = 0; i < 60; i += 1) start('svchost', 5, { details: null });

    assert.deepEqual(
      listBiggestApps(pc).map((app) => [app.name, app.kind, app.canClose]),
      [
        ['Windows services', 'windows', false],
        ['Microsoft Defender', 'windows', false],
        ['guard', 'app', false],
        ['unknown', 'app', false],
        ['late', 'app', false],
        ['orphan', 'app', false],
        ['File Explorer', 'windows', false],
        ['Windows Search', 'windows', false],
        ['lsass', 'windows', false],
      ]
    );
  });

  it('show RigPulse as one app, apart from the browser that it uses for its window', () => {
    const { pc, start } = makePc();
    const launcher = start('DGC_RigPulse', 20, { pid: process.ppid, startTime: '2026-12-23T08:59:00Z' });
    start('node', 80, { pid: process.pid, parentPid: launcher });
    start('powershell', 90, { parentPid: process.pid, details: { fromWindows: true } });
    const window = start('msedge', 100);
    start('msedge', 60, { parentPid: window });
    start('msedge', 500);
    pc.ownWindows = window; // PowerShell turns a list with one entry into the entry itself

    const [edge, own] = listBiggestApps(pc);
    assert.deepEqual(nameAndSize(edge), ['Microsoft Edge', 500]);
    assert.deepEqual([...nameAndSize(own), own.kind, own.canClose], ['RigPulse', 350, 'own', false]);
  });

  it('does not swallow a shell or Explorer parent into RigPulse when started from source/CLI', () => {
    const { pc, start } = makePc();
    const shell = start('powershell', 45, { pid: process.ppid, startTime: '2026-12-23T08:59:00Z' });
    start('node', 80, { pid: process.pid, parentPid: shell });

    const apps = listBiggestApps(pc);
    const own = apps.find((app) => app.kind === 'own');
    assert.equal(own?.memoryBytes, 80 * MB);
    assert.ok(apps.some((app) => app.id === 'A script' && app.memoryBytes === 45 * MB));
  });

  it('are the biggest ones only, and none when Windows gave no answer', () => {
    const { pc, start } = makePc();
    for (let i = 1; i <= 30; i += 1) start(`tool${i}`, i, { details: null });
    const apps = listBiggestApps(pc);
    assert.equal(apps.length, 24);
    assert.deepEqual(apps.slice(0, 2).map(nameAndSize), [['File Explorer', 120], ['tool30', 30]]);
    assert.equal(new Set(apps.map((app) => app.id)).size, 24);
    assert.deepEqual(listBiggestApps({}), []);
  });
});
