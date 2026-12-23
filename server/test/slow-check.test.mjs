import { after, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { registerHooks } from 'node:module';
import os from 'node:os';
import path from 'node:path';

// "Why is my PC slow?" watches the PC and then has to name the right cause. Here a made-up PC takes the
// place of the readings, and `win` answers in place of PowerShell. The last test uses the real one.
const win = { powerShell: null };
globalThis.fakeWindows = win;
registerHooks({
  load(url, context, nextLoad) {
    if (!url.endsWith('/server/lib/ps.mjs')) return nextLoad(url, context);
    return {
      format: 'module',
      shortCircuit: true,
      source: `
        import { runPowerShellJson as realPowerShellJson } from '${url}?real';
        export * from '${url}?real';
        const win = globalThis.fakeWindows;
        export const runPowerShellJson = (...call) => (win.powerShell ?? realPowerShellJson)(...call);
      `,
    };
  },
});

const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rigpulse-slow-check-'));
process.env.DGC_RIGPULSE_DATA_DIR = path.join(tmp, 'data');
after(() => fs.rm(tmp, { recursive: true, force: true }));

const { judgePc } = await import('../lib/slow-check-verdict.mjs');
const { SLOW_CHECK_SECONDS, watchPc } = await import('../lib/slow-check.mjs');
const { endProcessSafely } = await import('../lib/telemetry.mjs');
const { createRigPulseServer } = await import('../index.mjs');

const MB = 1024 ** 2;
const GB = 1024 ** 3;
const WATCHED_MS = 30_000;
const SERVER_PID = 70;
const cores = (count) => count * WATCHED_MS * 10_000;

let nextPid = 1000;
function program(name, values = {}) {
  return {
    pid: nextPid++,
    parentPid: 900,
    name: `${name}.exe`,
    title: null,
    fromWindows: false,
    services: [],
    startTime: '2026-12-23T09:00:00.0000000Z',
    open: true,
    ownWindow: false,
    frozen: false,
    cpu100ns: 0,
    ioBytes: 0,
    memoryBytes: 40 * MB,
    ...values,
  };
}

/** An app with one main program and others that it started. */
function family(name, count, values) {
  const main = program(name, values);
  return [main, ...Array.from({ length: count }, () => program(name, { ...values, parentPid: main.pid }))];
}

/** What the drive's counters say at the start and at the end. The number of requests runs over. */
function driveReadings({ name = '0 C:', busyPct = 3, answerMs = 1, requests = 5000, bytes = 100 * MB }) {
  const start = { name, idle: 4e12, clock: 1.3e17, waited100ns: 9e11, requests: 2 ** 32 - 100, bytes: 5e12 };
  const time = WATCHED_MS * 10_000;
  return [
    start,
    {
      name,
      idle: start.idle + time * (1 - busyPct / 100),
      clock: start.clock + time,
      waited100ns: start.waited100ns + requests * answerMs * 10_000,
      requests: requests - 100,
      bytes: start.bytes + bytes,
    },
  ];
}

/** A healthy PC with 8 threads and 16 GB of memory, unless something else is asked for. */
function judge(pc = {}) {
  const { busyPct = 5, perSecond, freeGb = 8, totalGb = 16, days = 1, programs = [] } = pc;
  const { drive = {}, pagesPerSecond = 20, speedPct = 110, deviceTimePct = 0.2, error = null, ...rest } = pc;
  const system = { pid: 4, parentPid: 0, name: 'System', startTime: null, fromWindows: null, ...pc.system };
  const [driveBefore, driveAfter] = driveReadings(drive);
  const windows = {
    elapsedMs: WATCHED_MS,
    programs: [
      program('System Idle Process', { pid: 0, name: 'System Idle Process', cpu100ns: cores(8) }),
      program('System', system),
      program('explorer', { pid: 900, fromWindows: true, startTime: '2026-12-23T08:00:00.0000000Z' }),
      ...programs,
    ],
    before: { atMs: 200, pagesRead: 2 ** 32 - 50, speed: 5e9, speedBase: 5e7, deviceTime: 1e9, drives: [driveBefore] },
    after: {
      atMs: 200 + WATCHED_MS,
      pagesRead: pagesPerSecond * 30 - 50,
      speed: 5e9 + speedPct * 1000,
      speedBase: 5e7 + 1000,
      deviceTime: 1e9 + deviceTimePct * WATCHED_MS * 100,
      drives: [driveAfter],
    },
    graphics: { elapsedMs: WATCHED_MS, engines: [] },
    windowsDrive: { letter: 'C:', totalBytes: 237 * GB, freeBytes: 80 * GB },
    drives: [{ number: '0', name: 'Some SSD', mediaType: 4, healthStatus: 0 }],
    powerPlan: '381b4222-f694-41f0-9685-ff5bb260df2e',
    restart: { rebootPending: false },
  };
  for (const key of Object.keys(windows)) if (key !== 'programs' && key in rest) windows[key] = rest[key];
  return judgePc(
    {
      seconds: 30,
      load: {
        busyPct,
        busyPctPerSecond: perSecond ?? Array(30).fill(busyPct),
        freeBytes: freeGb * GB,
        totalBytes: totalGb * GB,
        threads: 8,
        uptimeSeconds: days * 86_400,
      },
      windows: pc.windows === null ? null : windows,
      error,
    },
    SERVER_PID
  );
}

const titles = (result) => result.findings.map((finding) => finding.title);
const levels = (result) => result.findings.map((finding) => finding.level);
const endTaskButton = (result) => result.findings[0]?.actions.find((action) => action.kind === 'end-task');

describe('What holds the PC back', () => {
  it('says so when nothing does', () => {
    const result = judge();
    assert.equal(result.state, 'fine');
    assert.equal(result.title, 'Nothing is holding your PC back right now');
    assert.deepEqual(result.findings, []);
    assert.equal(result.note, null);
    assert.deepEqual(new Set(result.areas.map((area) => area.level)), new Set(['ok']));
  });

  it('names the app that uses the processor', () => {
    const busy = judge({ busyPct: 95, programs: [program('render', { title: 'Video Maker', cpu100ns: cores(6) })] });
    assert.equal(busy.state, 'slowed');
    assert.deepEqual(titles(busy), ['Video Maker is using most of your processor']);
    assert.deepEqual(levels(busy), ['high']);
    assert.deepEqual(busy.findings[0].apps, [
      { name: 'Video Maker', file: 'render.exe', amount: '75%', sharePct: 75 },
    ]);

    // Nobody is blamed when no single app is behind at least half of it
    const many = ['a', 'b', 'c', 'd'].map((name) => program(name, { cpu100ns: cores(1.8) }));
    assert.deepEqual(titles(judge({ busyPct: 92, programs: many })), ['Your processor is working at its limit']);

    assert.deepEqual(levels(judge({ busyPct: 80 })), ['medium']);
    assert.deepEqual(levels(judge({ busyPct: 79 })), []);
    const tenOfThirty = [...Array(10).fill(97), ...Array(20).fill(12)];
    assert.match(judge({ busyPct: 40, perSecond: tenOfThirty }).findings[0].detail, /10 of 30 seconds/);
    assert.deepEqual(levels(judge({ busyPct: 40, perSecond: [...tenOfThirty, 12] })), []);
    assert.deepEqual(levels(judge({ busyPct: 5, perSecond: [] })), []);
  });

  it('names the app that uses the memory, and tells when Windows has to move it to the drive', () => {
    const programs = family('chrome', 20, { title: 'Google Chrome', memoryBytes: 230 * MB });
    const result = judge({ freeGb: 0.6, totalGb: 8, pagesPerSecond: 1500, programs });
    assert.deepEqual(titles(result), ['Google Chrome is using most of your memory']);
    assert.deepEqual(levels(result), ['high']);
    assert.match(result.findings[0].detail, /^Only 614 MB of 8\.0 GB were free\. Windows kept moving data/);
    assert.equal(result.findings[0].apps[0].amount, '4.7 GB');

    assert.deepEqual(levels(judge({ freeGb: 0.6, totalGb: 8 })), ['medium']);
    assert.deepEqual(levels(judge({ freeGb: 0.4, totalGb: 8 })), ['high']);
    assert.deepEqual(levels(judge({ freeGb: 0.9, totalGb: 8 })), []);
    assert.deepEqual(levels(judge({ freeGb: 5, totalGb: 64 })), []); // More than 4 GB is always enough
    // An app that starts also reads a lot from the drive, but that says nothing about the memory
    assert.deepEqual(levels(judge({ pagesPerSecond: 4000 })), []);
  });

  it('names the app that keeps a drive busy', () => {
    const drive = { name: '0 C: D:', busyPct: 98, answerMs: 120, bytes: 700 * MB };
    const programs = [program('backup', { title: 'My Backup', ioBytes: 900 * MB })];
    const result = judge({ drive, programs });
    assert.deepEqual(titles(result), ['My Backup is keeping drive C: and D: busy']);
    assert.deepEqual(levels(result), ['high']);
    assert.match(result.findings[0].detail, /98% of the time and took 120 ms/);

    // An app that only moved data over the network did not do this
    const network = [program('download', { ioBytes: 30 * MB })];
    assert.deepEqual(titles(judge({ drive, programs: network })), ["Drive C: and D: can't keep up"]);
    // Windows writes for other apps, so it says nothing when "System" wrote the most
    const system = { ioBytes: 900 * MB };
    assert.deepEqual(titles(judge({ drive, system })), ["Drive C: and D: can't keep up"]);

    assert.deepEqual(levels(judge({ drive: { busyPct: 55, answerMs: 30 } })), ['medium']);
    assert.deepEqual(levels(judge({ drive: { busyPct: 97, answerMs: 2 } })), ['low']);
    assert.deepEqual(levels(judge({ drive: { busyPct: 60, answerMs: 2 } })), []);
    assert.deepEqual(levels(judge({ drive: { busyPct: 5, answerMs: 80 } })), []);

    const hardDisk = judge({
      drive: { busyPct: 95, answerMs: 12 },
      drives: [{ number: '0', name: 'Old disk', mediaType: 3, healthStatus: 0 }],
    });
    assert.deepEqual(levels(hardDisk), ['medium']);
    assert.match(hardDisk.findings[0].advice, /An SSD instead of this hard disk/);
  });

  it('puts a busy drive down to the full memory when that is the reason', () => {
    const programs = [program('game', { memoryBytes: 14 * GB, ioBytes: 500 * MB })];
    const short = { freeGb: 0.7, pagesPerSecond: 3000, programs };
    const slow = judge({ ...short, drive: { busyPct: 99, answerMs: 60 } });
    assert.deepEqual(titles(slow), ['game is using most of your memory', "Drive C: can't keep up"]);
    assert.match(slow.findings[1].advice, /comes from the full memory/);
    assert.equal(judge({ ...short, drive: { busyPct: 99, answerMs: 2 } }).findings.length, 1);
  });

  it('finds an app that stopped responding', () => {
    const editor = program('editor', { title: 'Photo Editor', frozen: true, cpu100ns: cores(1) });
    const result = judge({ programs: [editor] });
    assert.deepEqual(titles(result), ['Photo Editor stopped responding']);
    assert.deepEqual(levels(result), ['high']);
    assert.equal(endTaskButton(result).pid, editor.pid);
  });

  it('finds what slows down the processor itself', () => {
    const hot = judge({ busyPct: 70, speedPct: 45 });
    assert.deepEqual(titles(hot), ['Your processor is running slower than it should']);
    assert.deepEqual(levels(judge({ busyPct: 10, speedPct: 45 })), []); // It rests, so it may be slow
    assert.deepEqual(levels(judge({ busyPct: 70, speedPct: 0 })), []); // Virtual machines don't know it

    assert.deepEqual(titles(judge({ deviceTimePct: 14 })), ['A device or its driver is slowing your PC down']);
    assert.deepEqual(levels(judge({ deviceTimePct: 4 })), []);
  });

  it('adds up what an app uses of the graphics card', () => {
    const game = program('game', { title: 'Space Game' });
    const used = (pid, engine, pct) => ({
      name: `pid_${pid}_luid_0x00000000_0x0000ABCD_phys_0_eng_${engine}`,
      used100ns: (pct / 100) * WATCHED_MS * 10_000,
    });
    const graphics = (...engines) => ({ elapsedMs: WATCHED_MS, engines });
    const busy = judge({
      programs: [game],
      graphics: graphics(used(game.pid, '0_engtype_3D', 91), used(4, '0_engtype_3D', 4), used(4, '5_engtype_Copy', 40)),
    });
    assert.deepEqual(titles(busy), ['Space Game is using most of your graphics card']);
    assert.deepEqual(busy.findings[0].apps.map((app) => app.amount), ['91%', '4%']);
    // Two parts that are half busy don't make one that is fully busy
    const calm = judge({
      programs: [game],
      graphics: graphics(used(game.pid, '0_engtype_3D', 60), used(game.pid, '1_engtype_Compute_0', 50)),
    });
    assert.deepEqual(titles(calm), []);
    assert.equal(calm.areas.find((area) => area.id === 'graphics').value, '60% busy');
  });

  it('warns about a failing drive before anything else', () => {
    const programs = [program('render', { cpu100ns: cores(7) })];
    const failing = (number) => [{ number, name: 'Old disk', mediaType: 4, healthStatus: 1 }];
    const windowsDrive = judge({ busyPct: 95, programs, drives: failing('0') });
    assert.deepEqual(titles(windowsDrive), [
      'Windows reports a problem with a drive',
      'render is using most of your processor',
    ]);
    assert.match(windowsDrive.findings[0].detail, /^Old disk \(C:\)/);
    // Another drive is worth a warning as well, but it is not the main cause
    assert.match(titles(judge({ busyPct: 95, programs, drives: failing('3') }))[0], /processor/);
  });

  it('lists small things without blaming them', () => {
    const powerSaver = 'a1841308-3541-4fab-bc81-f71556f20b4a';
    const result = judge({
      days: 20,
      powerPlan: powerSaver,
      windowsDrive: { letter: 'C:', totalBytes: 118 * GB, freeBytes: 8 * GB },
      programs: [program('script', { cpu100ns: cores(1) })],
    });
    assert.equal(result.state, 'fine');
    assert.equal(result.title, 'Nothing big is holding your PC back right now');
    assert.deepEqual(titles(result), [
      'Your Windows drive is almost full',
      'Windows is set to save power',
      'Windows has been running for 20 days',
      'script is keeping one processor core busy',
    ]);
    assert.deepEqual(new Set(levels(result)), new Set(['low']));

    assert.deepEqual(titles(judge({ restart: { rebootPending: true } })), ['Windows is waiting for a restart']);
    assert.equal(judge({ busyPct: 70, powerPlan: powerSaver }).state, 'slowed');
    const almostNothing = { letter: 'C:', totalBytes: 118 * GB, freeBytes: 1.5 * GB };
    assert.deepEqual(levels(judge({ windowsDrive: almostNothing })), ['high']);
  });
});

describe('Which app it is', () => {
  const nameOf = (programs) => judge({ busyPct: 95, programs }).findings[0].title.split(' is using')[0];

  it('calls programs by a name that people know', () => {
    const used = { cpu100ns: cores(7) };
    const windows = { ...used, fromWindows: true };
    const service = (id, title) => program('svchost', { ...windows, services: [{ id, title }] });
    assert.equal(nameOf([program('MsMpEng', { ...used, fromWindows: null })]), 'Microsoft Defender');
    assert.equal(nameOf([program('TiWorker', windows)]), 'Windows Update');
    assert.equal(nameOf([service('wuauserv', 'Windows Update, in any language')]), 'Windows Update');
    assert.equal(nameOf([service('Fax', 'Faxdienst')]), 'Windows service "Faxdienst"');
    assert.equal(nameOf([program('tool', { ...used, title: '  My Tool ' })]), 'My Tool');
    assert.equal(nameOf([program('chat', { ...used, title: 'Electron' })]), 'chat');
    assert.equal(nameOf([program('Tool', used)]), 'Tool');
  });

  it('keeps the services of Windows apart, because they share one program', () => {
    const service = (title) =>
      program('svchost', { cpu100ns: cores(3.6), fromWindows: true, services: [{ id: title, title }] });
    const [finding] = judge({ busyPct: 95, programs: [service('Audio'), service('Fax')] }).findings;
    assert.deepEqual(
      finding.apps.map((app) => [app.name, app.amount]),
      [
        ['Windows service "Audio"', '45%'],
        ['Windows service "Fax"', '45%'],
      ]
    );
  });

  it('adds up the programs that belong to one app', () => {
    const { findings } = judge({
      drive: { busyPct: 96, answerMs: 2, bytes: 1400 * MB },
      programs: [
        program('MsMpEng', { ioBytes: 600 * MB, fromWindows: null }),
        program('copy', { ioBytes: 500 * MB }),
        program('MpSigStub', { ioBytes: 300 * MB, fromWindows: true }),
      ],
    });
    assert.equal(findings[0].title, 'Microsoft Defender is keeping drive C: busy');
    assert.deepEqual(
      findings[0].apps.map((app) => [app.name, app.file, app.amount]),
      [
        ['Microsoft Defender', 'MsMpEng.exe, MpSigStub.exe', '900 MB'],
        ['copy', 'copy.exe', '500 MB'],
      ]
    );
  });

  it('asks nobody to close a part of Windows', () => {
    const parts = ['MsMpEng', 'TiWorker', 'SearchIndexer'];
    const windows = parts.map((name) => program(name, { cpu100ns: cores(2.4), fromWindows: true }));
    const adviceFor = (...programs) => judge({ busyPct: 92, programs }).findings[0].advice;
    assert.match(adviceFor(...windows), /^These are parts of Windows\. Give them time/);
    const browser = program('chrome', { cpu100ns: cores(2.4) });
    assert.match(adviceFor(windows[0], browser, windows[1]), /^Close apps you don't need/);
    assert.match(judge({ busyPct: 92, windows: null }).findings[0].advice, /^Close apps you don't need/);
  });

  it('counts the web pages inside an app for that app', () => {
    const teams = program('ms-teams', { cpu100ns: cores(0.1), startTime: '2026-12-23T08:30:00Z' });
    const web = program('msedgewebview2', { parentPid: teams.pid, startTime: '2026-12-23T08:31:00Z' });
    const page = program('msedgewebview2', { parentPid: web.pid, cpu100ns: cores(6) });
    assert.equal(nameOf([page, web, teams]), 'Microsoft Teams');
    // File Explorer starts everything, so it is not the app behind it
    assert.equal(nameOf([page, { ...web, parentPid: 900 }]), 'Microsoft Edge WebView2');
  });

  it('is not confused when Windows gives the number of a closed program to a new one', () => {
    const child = program('msedgewebview2', { cpu100ns: cores(7), parentPid: 5000 });
    const later = program('innocent', { pid: 5000, startTime: '2026-12-23T10:00:00Z' });
    assert.equal(nameOf([child, later]), 'Microsoft Edge WebView2');
  });

  it('keeps RigPulse apart, with its launcher and its window in the browser', () => {
    const used = { cpu100ns: cores(0.08) };
    const launcher = program('DGC_RigPulse', { ...used, startTime: '2026-12-23T08:59:00Z' });
    const server = program('node', { ...used, pid: SERVER_PID, parentPid: launcher.pid });
    const helper = program('powershell', { ...used, parentPid: SERVER_PID, fromWindows: true });
    const window = program('chrome', { ownWindow: true, frozen: true, memoryBytes: 9 * GB });
    const page = program('chrome', { ...used, parentPid: window.pid });
    const result = judge({ freeGb: 1, programs: [page, window, helper, server, launcher] });
    assert.equal(result.ownPct.toFixed(1), '4.0');
    assert.deepEqual(titles(result), ['RigPulse is using most of your memory']);
    assert.equal(endTaskButton(result), undefined);
    assert.equal(result.areas.find((area) => area.id === 'apps').value, 'All respond');

    // The launcher has closed, and Windows gave its number to another program
    const later = { ...launcher, name: 'innocent.exe', startTime: '2026-12-23T10:00:00Z' };
    assert.equal(judge({ programs: [server, later] }).ownPct.toFixed(1), '1.0');
  });

  it('offers End Task only when that ends the right app and Windows does not need it', () => {
    const used = { cpu100ns: cores(7) };
    const button = (...programs) => endTaskButton(judge({ busyPct: 95, programs }));

    const app = program('render', { ...used, title: 'Video Maker' });
    assert.deepEqual(button(app), {
      kind: 'end-task',
      label: 'End Task',
      appName: 'Video Maker',
      processName: 'render',
      pid: app.pid,
      startTime: app.startTime,
    });
    const [main, ...helpers] = family('chat', 4, { cpu100ns: cores(1.4) });
    assert.equal(button(...helpers, main).pid, main.pid);
    const [quietMain, busyHelper] = family('chat', 1);
    busyHelper.cpu100ns = cores(7);
    assert.equal(button(busyHelper, quietMain).pid, quietMain.pid, 'the main program ends the others');

    assert.equal(button(program('render', used), program('render', used)), undefined, 'two separate ones');
    assert.equal(button(program('tool', { ...used, fromWindows: true })), undefined, 'a part of Windows');
    assert.equal(button(program('tool', { ...used, fromWindows: null })), undefined, 'maybe a part of Windows');
    assert.equal(button(program('services', used)), undefined, 'a name on the list of protected programs');
    assert.equal(button(program('tool', { ...used, open: false })), undefined, 'already closed');
    assert.equal(button(program('firefox', used)), undefined, 'a browser, where closing a tab is enough');
    assert.equal(button(program('OneDrive', used)), undefined, 'an app that can be paused');
    const service = judge({ busyPct: 95, programs: [program('agent', { ...used, services: [{ id: 'a', title: 'A' }] })] });
    assert.deepEqual(service.findings[0].actions.map((action) => action.tab), ['services']);
  });
});

describe('A check that fails', () => {
  it('is never good news', () => {
    const noAnswer = judge({ windows: null, error: 'Windows took too long to answer.' });
    assert.equal(noAnswer.state, 'unknown');
    assert.equal(noAnswer.detail, 'Windows took too long to answer.');
    assert.match(noAnswer.note, /drives, open apps, graphics card, free space, drive health, and restart/);

    // Node.js still knows how busy the processor is, but not which app it is
    const busy = judge({ windows: null, error: 'Windows took too long to answer.', busyPct: 97 });
    assert.equal(busy.state, 'slowed');
    assert.deepEqual(titles(busy), ['Your processor is working at its limit']);
    assert.match(busy.note, /Windows took too long to answer/);

    const noCounters = { atMs: 1, pagesRead: null, speed: null, speedBase: null, deviceTime: null, drives: [] };
    const broken = judge({ before: noCounters, after: { ...noCounters, atMs: 30_001 } });
    assert.equal(broken.state, 'unknown');
    assert.match(broken.note, /no answer about: drives\.$/);

    const withoutGraphics = judge({ graphics: null, drives: [], restart: null });
    assert.equal(withoutGraphics.state, 'fine');
    assert.match(withoutGraphics.note, /graphics card, drive health, and restart/);
  });

  it('does not count a drive that was plugged in or removed in the meantime', () => {
    const [before] = driveReadings({ name: '1 E:' });
    const [, after_] = driveReadings({ name: '2 F:', busyPct: 100, answerMs: 500 });
    const reading = (atMs, drives) => ({ atMs, pagesRead: 0, speed: 0, speedBase: 0, deviceTime: 0, drives });
    assert.deepEqual(titles(judge({ before: reading(0, [before]), after: reading(30_000, [after_]) })), []);
  });
});

describe('The buttons and the screen', async () => {
  const read = (file) => fs.readFile(new URL(`../../src/${file}`, import.meta.url), 'utf8');

  it('lead to screens and tabs that exist', async () => {
    const source = await fs.readFile(new URL('../lib/slow-check-verdict.mjs', import.meta.url), 'utf8');
    const targets = [...source.matchAll(/kind: 'open', section: '(\w+)'(?:, tab: '(\w+)')?/g)];
    assert.ok(targets.length >= 8);
    const [app, types] = await Promise.all([read('App.tsx'), read('types/rigpulse.ts')]);
    const linkedTabs = /type LinkedTab = ([^;]+);/.exec(types)[1];
    for (const [, section, tab] of targets) {
      assert.match(app, new RegExp(`section === '${section}'`));
      if (!tab) continue;
      assert.ok(linkedTabs.includes(`'${tab}'`), tab);
      const view = await read(`components/${section[0].toUpperCase()}${section.slice(1)}View.tsx`);
      assert.match(view, new RegExp(`tab === '${tab}'`));
    }
  });

  it('count down for as long as the check takes', async () => {
    const store = await read('lib/useSlowCheck.ts');
    assert.match(store, new RegExp(`SLOW_CHECK_SECONDS = ${SLOW_CHECK_SECONDS};`));
  });
});

describe('Asking for the check', async () => {
  const { server, sessionToken } = createRigPulseServer({ sessionToken: 'slow-check-token' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${server.address().port}`;
  const ask = (options) => fetch(`${url}/api/diagnostics/slow-check`, options);
  const headers = { 'X-RigPulse-Token': sessionToken };
  after(() => {
    win.powerShell = null;
    server.close();
    server.closeAllConnections();
  });

  it('needs the session token', async () => {
    assert.equal((await ask()).status, 401);
  });

  it('says why when Windows does not answer', async () => {
    win.powerShell = async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
      return { ok: false, data: null, error: 'Windows took too long to answer.' };
    };
    const res = await ask({ headers });
    const result = await res.json();
    assert.equal(res.status, 200);
    assert.equal(result.state, 'unknown');
    assert.equal(result.detail, 'Windows took too long to answer.');
    // It was over at once, and a busy moment says nothing about the PC
    assert.equal(result.areas.find((area) => area.id === 'processor').value, null);
    assert.ok(Date.parse(result.checkedAt) > 0);
  });

  it('survives an error that nobody expected', async () => {
    win.powerShell = async () => {
      throw new Error('a surprise');
    };
    const res = await ask({ headers });
    assert.equal(res.status, 500);
    assert.match((await res.json()).error, /error-log\.txt/);
    assert.equal((await ask()).status, 401, 'RigPulse is still there');
  });

  it('stops when it is cancelled or the window closes', { timeout: 5000 }, async () => {
    const cancel = new AbortController();
    const stopped = new Promise((resolve) => {
      win.powerShell = (script, { signal }) => {
        setTimeout(() => cancel.abort(), 50);
        return new Promise((finish) => {
          signal.addEventListener('abort', () => {
            finish({ ok: false, data: null, error: '' });
            resolve(true);
          });
        });
      };
    });
    await assert.rejects(ask({ headers, signal: cancel.signal }), { name: 'AbortError' });
    assert.equal(await stopped, true);
  });
});

describe('End Task', () => {
  after(() => {
    win.powerShell = null;
  });

  it('gives Windows time, because people use it when the PC hardly reacts', async () => {
    let allowedMs = 0;
    win.powerShell = async (script, { timeoutMs }) => {
      allowedMs = timeoutMs;
      return { ok: true, data: { ok: false, error: 'Access is denied' } };
    };
    const result = await endProcessSafely(4321, { expectedName: 'game' });
    assert.equal(result.error, 'Access is denied');
    assert.ok(allowedMs >= 30_000);
  });

  it('has nothing left to do when the program is already gone', async () => {
    win.powerShell = async () => ({ ok: true, data: { ok: false, gone: true, error: 'No longer running.' } });
    assert.equal((await endProcessSafely(4321, { expectedName: 'game' })).ok, true);
  });
});

describe('The real Windows', { skip: process.platform !== 'win32', timeout: 100_000 }, () => {
  it('answers every question', async () => {
    win.powerShell = null;
    // This program has to use the processor a little, or there is nothing to find
    const work = setInterval(() => {
      const until = Date.now() + 50;
      while (Date.now() < until);
    }, 250);
    const readings = await watchPc({ seconds: 5 }).finally(() => clearInterval(work));
    assert.equal(readings.error, null);
    const { windows } = readings;
    const self = windows.programs.find((p) => p.pid === process.pid);
    assert.match(self.name, /^node/i);
    assert.equal(self.fromWindows, false);
    assert.ok(self.cpu100ns > 0 && self.memoryBytes > MB);
    assert.ok(Math.abs(Date.parse(self.startTime) - (Date.now() - process.uptime() * 1000)) < 60_000);
    assert.ok(windows.programs.some((p) => p.services.some((service) => service.id && service.title)));
    assert.ok(windows.windowsDrive.freeBytes > 0);
    assert.match(windows.powerPlan, /^[0-9a-f-]{36}$/i);

    const result = judgePc(readings);
    const unanswered = result.areas.filter((area) => area.value === null).map((area) => area.id);
    assert.deepEqual(unanswered.filter((id) => id !== 'graphics' && id !== 'health'), []);
    assert.ok(result.ownPct >= 0);
  });

  it('stops watching when it is cancelled', async () => {
    win.powerShell = null;
    const cancel = new AbortController();
    setTimeout(() => cancel.abort(), 1000);
    const began = Date.now();
    const readings = await watchPc({ seconds: 60, signal: cancel.signal });
    assert.equal(readings.windows, null);
    assert.ok(Date.now() - began < 30_000);
  });
});
