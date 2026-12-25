import { findMainPrograms, groupIntoApps, joinWords, withoutExe } from './apps.mjs';
import { canEndProgram } from './telemetry.mjs';

/**
 * Turns the readings of slow-check.mjs into plain words: what holds the PC back, which app it is, and
 * what to do next. The limits for the processor, the memory, and the drives are Microsoft's own:
 * https://learn.microsoft.com/en-us/troubleshoot/windows-server/performance/troubleshoot-performance-problems-in-windows
 */

const MB = 1024 ** 2;
const GB = 1024 ** 3;
const POWER_SAVER_PLAN = 'a1841308-3541-4fab-bc81-f71556f20b4a';
const HARD_DISK = 3;
const DAY_SECONDS = 86_400;

/** Buttons that lead to another screen of RigPulse. */
const GO_TO = {
  cleaner: { kind: 'open', section: 'cleaner', label: 'Find Junk Files' },
  connection: { kind: 'open', section: 'diagnostics', tab: 'network', label: 'Test Connection' },
  drivers: { kind: 'open', section: 'drivers', label: 'Check Drivers' },
  hardware: { kind: 'open', section: 'hardware', label: 'See Drive Health' },
  powerPlans: { kind: 'open', section: 'optimizer', label: 'See Power Plans' },
  services: { kind: 'open', section: 'optimizer', tab: 'services', label: 'See Services' },
  startupApps: { kind: 'open', section: 'optimizer', tab: 'startup', label: 'See Startup Apps' },
  tweaks: { kind: 'open', section: 'optimizer', tab: 'tweaks', label: 'See Tweaks' },
};

const sum = (list, key) => list.reduce((total, item) => total + (item[key] || 0), 0);
const percent = (value) => `${Math.round(value)}%`;
const capitalize = (text) => text[0].toUpperCase() + text.slice(1);

function formatSize(bytes) {
  if (bytes < GB) return `${Math.round(bytes / MB)} MB`;
  const gb = bytes / GB;
  return `${gb < 10 ? gb.toFixed(1) : Math.round(gb)} GB`;
}

/** How busy each drive was, and how long it took to answer. */
function measureDrives({ before, after, drives }) {
  return (after?.drives ?? []).flatMap((now) => {
    const start = before?.drives.find((drive) => drive.name === now.name);
    const time = now.clock - start?.clock;
    if (!(time > 0) || now.idle < start.idle) return [];
    // The number of requests is a 32-bit counter, which starts again at zero when it is full
    const requests = (now.requests - start.requests + 2 ** 32) % 2 ** 32;
    const [number, ...letters] = now.name.split(' '); // Such as "0 C: D:"
    return [
      {
        number,
        letters,
        label: letters.length > 0 ? `drive ${joinWords(letters)}` : 'a drive without a letter',
        isHardDisk: drives.some((d) => String(d.number) === number && d.mediaType === HARD_DISK),
        busyPct: Math.min(100, Math.max(0, 100 - (100 * (now.idle - start.idle)) / time)),
        answerMs: requests > 0 ? (now.waited100ns - start.waited100ns) / 10_000 / requests : 0,
        bytes: now.bytes - start.bytes,
      },
    ];
  });
}

/** How busy the busiest part of the graphics card was, and with which programs. */
function measureGraphics(graphics) {
  if (!graphics) return null;
  const parts = new Map();
  for (const { name, used100ns } of graphics.engines) {
    const [, pid, part] = /^pid_(\d+)_(.+)$/.exec(name) ?? [];
    if (!pid) continue;
    const users = parts.get(part) ?? parts.set(part, []).get(part);
    users.push({ pid: Number(pid), pct: used100ns / 100 / graphics.elapsedMs });
  }
  const users = [...parts.values()].sort((a, b) => sum(b, 'pct') - sum(a, 'pct'))[0] ?? [];
  return {
    busyPct: Math.min(100, sum(users, 'pct')),
    usedBy: (pid) => sum(users.filter((user) => user.pid === pid), 'pct'),
  };
}

/** Works out what the checks below need. A value that Windows didn't give is null. */
function measure({ load, windows, serverPid }) {
  if (!windows) return { load, apps: [], drives: [], devices: [] };
  const { before, after, elapsedMs } = windows;
  const milliseconds =
    Number.isFinite(before?.atMs) && Number.isFinite(after?.atMs) ? after.atMs - before.atMs : NaN;
  const grownBy = (key) =>
    Number.isFinite(before?.[key]) && Number.isFinite(after?.[key])
      ? after[key] - before[key]
      : NaN;
  const orNull = (value) => (Number.isFinite(value) ? value : null);

  const graphics = measureGraphics(windows.graphics);
  const programs = windows.programs
    .filter((p) => p.pid !== 0) // The time in which the processor had nothing to do
    .map((p) => ({
      ...p,
      id: withoutExe(p.name.toLowerCase()),
      cpuPct: p.cpu100ns / 100 / elapsedMs / load.threads,
      graphicsPct: graphics?.usedBy(p.pid) ?? 0,
    }));
  return {
    load,
    apps: groupIntoApps(programs, serverPid).map((app) => ({
      ...app,
      cpuPct: sum(app.programs, 'cpuPct'),
      memoryBytes: sum(app.programs, 'memoryBytes'),
      ioBytes: sum(app.programs, 'ioBytes'),
      graphicsPct: sum(app.programs, 'graphicsPct'),
    })),
    drives: measureDrives(windows),
    devices: windows.drives,
    graphics,
    windowsDrive: windows.windowsDrive,
    powerPlan: windows.powerPlan,
    restart: windows.restart,
    // Both pagesRead and PercentProcessorPerformance_Base are 32-bit counters that wrap every few hours.
    pagesPerSecond: (() => {
      const pagesRaw = grownBy('pagesRead');
      if (!Number.isFinite(pagesRaw) || !(milliseconds > 0)) return null;
      const pagesDelta = (pagesRaw + 2 ** 32) % 2 ** 32;
      return pagesDelta < 2 ** 31 ? orNull((pagesDelta * 1000) / milliseconds) : null;
    })(),
    speedPct: (() => {
      const speedDelta = grownBy('speed');
      const speedBaseRaw = grownBy('speedBase');
      if (!Number.isFinite(speedDelta) || !Number.isFinite(speedBaseRaw)) return null;
      const speedBaseDelta = (speedBaseRaw + 2 ** 32) % 2 ** 32;
      if (speedDelta < 0 || speedBaseDelta <= 0 || speedBaseDelta >= 2 ** 31) return null;
      const pct = speedDelta / speedBaseDelta;
      return Number.isFinite(pct) && pct >= 1 ? pct : null;
    })(),
    deviceTimePct: milliseconds > 0 ? orNull(grownBy('deviceTime') / 100 / milliseconds) : null,
  };
}

/** The app that used at least half of it, or null when no single app did. */
function findMain(apps, use, total) {
  const [top] = apps.toSorted((a, b) => b[use] - a[use]);
  return top?.[use] > 0 && top[use] >= total / 2 ? top : null;
}

/** The three apps that used the most, without those below 1%. */
function listTop(apps, use, total, show) {
  return apps
    .filter((app) => app[use] > 0 && app[use] >= total / 100)
    .sort((a, b) => b[use] - a[use])
    .slice(0, 3)
    .map((app) => ({
      name: app.name,
      file: app.file,
      amount: show(app[use]),
      sharePct: Math.min(100, (100 * app[use]) / total),
    }));
}

function endTask(app, program) {
  if (!program.open || !canEndProgram(program)) return null;
  const { pid, startTime } = program;
  const processName = withoutExe(program.name);
  return { kind: 'end-task', label: 'End Task', pid, processName, startTime, appName: app.name };
}

/**
 * The button that ends an app. RigPulse only ends a single process, so there is no button unless one of
 * them, with those it started, is behind at least 80% of what the app used.
 */
function endTaskOfApp(app, use) {
  const isUnder = (program, root) => {
    const seen = new Set();
    for (let p = program; p && !seen.has(p); p = p.parent) {
      if (p === root) return true;
      seen.add(p);
    }
    return false;
  };
  const root = findMainPrograms(app).find(
    (p) => sum(app.programs.filter((program) => isUnder(program, p)), use) >= 0.8 * app[use]
  );
  return root ? endTask(app, root) : null;
}

/** What to do about the app that uses the most, or about all of them, and the buttons for it. */
function adviseOn(app, apps, use) {
  if (!app) {
    const top = apps.toSorted((a, b) => b[use] - a[use]).slice(0, 3);
    const isWindows = top.length > 0 && top.every(({ kind }) => kind === 'windows');
    return {
      advice: isWindows
        ? "These are parts of Windows. Give them time to finish. If they don't, restart your PC."
        : "Close apps you don't need, starting with those that use the most.",
      actions: [],
    };
  }
  const { kind, advice, action } = app;
  if (kind === 'service') {
    return {
      advice: "It runs in the background and starts with Windows. If you don't need it, keep it from starting.",
      actions: [GO_TO.services],
    };
  }
  if (kind !== 'app') {
    return {
      advice:
        advice ?? "This is a part of Windows. Give it time to finish. If it doesn't, restart your PC.",
      actions: action ? [GO_TO[action]] : [],
    };
  }
  const button = endTaskOfApp(app, use);
  return {
    advice:
      (advice ?? "If you don't need it right now, save your work in it and close it.") +
      (button ? " If it won't close, use End Task." : ''),
    actions: button ? [button] : [],
  };
}

function checkDriveHealth({ devices, drives, windowsDrive }) {
  return devices
    .filter((device) => device.healthStatus === 1 || device.healthStatus === 2)
    .map((device) => {
      const letters = drives.find((drive) => drive.number === String(device.number))?.letters ?? [];
      const place = letters.length > 0 ? ` (${joinWords(letters)})` : '';
      return {
        area: 'health',
        level: letters.includes(windowsDrive.letter) ? 'high' : 'medium',
        title: 'Windows reports a problem with a drive',
        detail: `${device.name || 'One of your drives'}${place} may be failing. That can slow everything down.`,
        advice: 'Copy your important files to another drive or a cloud now. Then have the drive checked or replaced.',
        actions: [GO_TO.hardware],
      };
    });
}

/** Whether memory is so short that Windows keeps moving data to the drive and back. */
function isMovingMemory({ load, pagesPerSecond }) {
  return isMemoryShort(load) && pagesPerSecond >= 1000;
}

function isMemoryShort({ freeBytes, totalBytes }) {
  return freeBytes < totalBytes * 0.1 && freeBytes < 4 * GB;
}

function checkMemory(pc) {
  const { freeBytes, totalBytes } = pc.load;
  if (!isMemoryShort(pc.load)) return [];
  const main = findMain(pc.apps, 'memoryBytes', totalBytes - freeBytes);
  const { advice, actions } = adviseOn(main, pc.apps, 'memoryBytes');
  return [
    {
      area: 'memory',
      level: isMovingMemory(pc) || freeBytes < 500 * MB || freeBytes < totalBytes * 0.01 ? 'high' : 'medium',
      title: main ? `${main.name} is using most of your memory` : 'Your memory is almost full',
      detail:
        `Only ${formatSize(freeBytes)} of ${formatSize(totalBytes)} were free.` +
        (isMovingMemory(pc) ? ' Windows kept moving data to your drive and back, which is much slower.' : ''),
      advice: `${advice} If this happens often, your PC needs more memory for what you do.`,
      apps: listTop(pc.apps, 'memoryBytes', totalBytes, formatSize),
      actions: [...actions, GO_TO.startupApps],
    },
  ];
}

function rateDrive({ busyPct, answerMs, isHardDisk }) {
  if (busyPct >= 80 && answerMs >= 50) return 'high';
  if ((busyPct >= 50 && answerMs >= 25) || (busyPct >= 90 && isHardDisk)) return 'medium';
  return busyPct >= 85 ? 'low' : null;
}

function checkDrives(pc) {
  const { drives, apps, windowsDrive } = pc;
  const total = sum(apps, 'ioBytes');
  return drives.flatMap((drive) => {
    const level = rateDrive(drive);
    if (!level || (level === 'low' && isMovingMemory(pc))) return [];

    const top = findMain(apps, 'ioBytes', total);
    // Windows writes for other apps too, and an app can also have moved data over the network
    const isSystem = top?.programs.some((p) => p.pid === 4);
    const main = !isSystem && top?.ioBytes >= drive.bytes / 2 ? top : null;
    const { advice, actions } = isMovingMemory(pc)
      ? { advice: 'This comes from the full memory. Once that is solved, the drive calms down too.', actions: [] }
      : adviseOn(main, apps, 'ioBytes');
    const needsSsd = drive.isHardDisk && drive.letters.includes(windowsDrive.letter);
    return [
      {
        area: 'drives',
        level,
        title:
          main && !isMovingMemory(pc)
            ? `${main.name} is keeping ${drive.label} busy`
            : `${capitalize(drive.label)} ${level === 'low' ? 'is busy almost all the time' : "can't keep up"}`,
        detail:
          `The drive was busy ${percent(drive.busyPct)} of the time` +
          (level === 'low'
            ? ', but it still answered quickly.'
            : ` and took ${Math.round(drive.answerMs)} ms to answer. Up to 15 ms is normal.`),
        advice: `${advice}${needsSsd ? ' An SSD instead of this hard disk would help your PC the most.' : ''}`,
        apps: listTop(apps, 'ioBytes', total, formatSize),
        actions,
      },
    ];
  });
}

/** The program whose window does not react. RigPulse itself does not count. */
function findFrozen(app) {
  return app.kind === 'own' ? undefined : app.programs.find((p) => p.frozen);
}

function checkFrozenApps({ apps }) {
  return apps.flatMap((app) => {
    const program = findFrozen(app);
    if (!program) return [];
    const button = endTask(app, program);
    return [
      {
        area: 'apps',
        level: 'high',
        title: `${app.name} stopped responding`,
        detail: 'Its window did not react the whole time RigPulse was watching.',
        advice:
          'If it is still working on something, give it a moment. ' +
          (button
            ? "Otherwise use End Task and open it again. What you didn't save in it is lost."
            : "If it doesn't recover, restart your PC."),
        actions: button ? [button] : [],
      },
    ];
  });
}

function checkProcessor({ load, apps }) {
  const { busyPct, busyPctPerSecond } = load;
  const seconds = busyPctPerSecond.length;
  const fullSeconds = busyPctPerSecond.filter((pct) => pct >= 90).length;
  if (busyPct < 80 && (fullSeconds === 0 || fullSeconds < seconds / 3)) return [];
  const main = findMain(apps, 'cpuPct', busyPct);
  return [
    {
      area: 'processor',
      level: busyPct >= 90 ? 'high' : 'medium',
      title: main ? `${main.name} is using most of your processor` : 'Your processor is working at its limit',
      detail:
        busyPct >= 80
          ? `Your processor was ${percent(busyPct)} busy on average.`
          : `Your processor was at its limit for ${fullSeconds} of ${seconds} seconds.`,
      ...adviseOn(main, apps, 'cpuPct'),
      apps: listTop(apps, 'cpuPct', 100, percent),
    },
  ];
}

function checkProcessorSpeed({ load, speedPct }) {
  if (!speedPct || speedPct < 1 || speedPct >= 70 || load.busyPct < 60) return [];
  return [
    {
      area: 'processor',
      level: 'medium',
      title: 'Your processor is running slower than it should',
      detail: `It had a lot to do, but ran at only ${percent(speedPct)} of its normal speed.`,
      advice:
        'This happens when a PC gets too hot or saves power. Keep the air vents free, plug in the charger ' +
        'if it is a laptop, and check the power plan.',
      actions: [GO_TO.powerPlans],
    },
  ];
}

function checkDeviceTime({ load, deviceTimePct }) {
  // Normally this is close to zero. On a processor with many cores, a single busy one is enough.
  if (!(deviceTimePct >= Math.min(10, 100 / load.threads))) return [];
  return [
    {
      area: 'processor',
      level: 'medium',
      title: 'A device or its driver is slowing your PC down',
      detail: `Windows spent ${percent(deviceTimePct)} of the processor on devices. Normally it is close to 0%.`,
      advice: 'Unplug USB devices one at a time to find the one that causes it, and check for new drivers.',
      actions: [GO_TO.drivers],
    },
  ];
}

function checkGraphics({ graphics, apps }) {
  if (!graphics || graphics.busyPct < 90) return [];
  const main = findMain(apps, 'graphicsPct', graphics.busyPct);
  const { advice, actions } = adviseOn(main, apps, 'graphicsPct');
  return [
    {
      area: 'graphics',
      level: 'medium',
      title: main
        ? `${main.name} is using most of your graphics card`
        : 'Your graphics card is working at its limit',
      detail: `Your graphics card was ${percent(graphics.busyPct)} busy on average.`,
      advice:
        main && main.kind !== 'app'
          ? advice
          : `For a game, that is normal. If it stutters, lower its resolution or graphics settings. ${advice}`,
      apps: listTop(apps, 'graphicsPct', 100, percent),
      actions,
    },
  ];
}

function checkFreeSpace({ windowsDrive }) {
  const { letter, freeBytes, totalBytes } = windowsDrive ?? {};
  if (!totalBytes || freeBytes >= totalBytes * 0.1 || freeBytes >= 20 * GB) return [];
  return [
    {
      area: 'space',
      level: freeBytes < 2 * GB ? 'high' : freeBytes < 5 * GB ? 'medium' : 'low',
      title: 'Your Windows drive is almost full',
      detail:
        `Only ${formatSize(freeBytes)} of ${formatSize(totalBytes)} on drive ${letter} are free. ` +
        'Windows needs free space for updates, and when memory runs short.',
      advice: 'Remove junk files, or move large files to another drive.',
      actions: [GO_TO.cleaner],
    },
  ];
}

function checkPowerPlan({ load, powerPlan }) {
  if (powerPlan?.toLowerCase() !== POWER_SAVER_PLAN) return [];
  return [
    {
      area: 'processor',
      level: load.busyPct >= 60 ? 'medium' : 'low',
      title: 'Windows is set to save power',
      detail: 'The Power saver plan keeps your processor from running at full speed.',
      advice: 'Switch to Balanced if you want more speed.',
      actions: [GO_TO.powerPlans],
    },
  ];
}

function checkRestart({ load, restart }) {
  const days = Math.floor(load.uptimeSeconds / DAY_SECONDS);
  if (!restart?.rebootPending && days < 14) return [];
  return [
    {
      area: 'restart',
      level: 'low',
      title: restart?.rebootPending ? 'Windows is waiting for a restart' : `Windows has been running for ${days} days`,
      detail: restart?.rebootPending
        ? 'An update or an installation can only finish when Windows starts again.'
        : 'Apps and drivers can slow down when they run for a long time.',
      advice:
        'Save your work, then choose Restart in the Start menu. Shut down is often not enough, because ' +
        'Windows keeps a part of itself to start faster.',
      actions: [],
    },
  ];
}

/** One core that is busy all the time is easy to miss, because the processor as a whole looks idle. */
function checkSingleCore({ load, apps }) {
  const oneCorePct = 100 / load.threads;
  const app = apps.find((a) =>
    a.programs.some((p) => !p.frozen && p.cpuPct >= 0.9 * oneCorePct && p.cpuPct <= 1.15 * oneCorePct)
  );
  if (!app || load.busyPct >= 60) return [];
  return [
    {
      area: 'processor',
      level: 'low',
      title: `${app.name} is keeping one processor core busy`,
      detail:
        'Many apps can only use one core. If this is the app that feels slow, it is already as fast as it ' +
        'can be, although your PC has power left.',
      ...adviseOn(app, apps, 'cpuPct'),
    },
  ];
}

// The order also decides which cause comes first when two are equally bad
const CHECKS = [
  checkDriveHealth,
  checkMemory,
  checkDrives,
  checkFrozenApps,
  checkProcessor,
  checkProcessorSpeed,
  checkDeviceTime,
  checkGraphics,
  checkFreeSpace,
  checkPowerPlan,
  checkRestart,
  checkSingleCore,
];
const LEVELS = ['high', 'medium', 'low'];

/** Everything that was looked at, with a value of null where Windows gave no answer. */
function listAreas(pc, findings) {
  const { load, apps, drives, devices, graphics, windowsDrive, restart } = pc;
  const [busiest] = drives.toSorted((a, b) => b.busyPct - a.busyPct);
  const frozen = apps.filter(findFrozen).length;
  const sick = devices.filter((device) => device.healthStatus === 1 || device.healthStatus === 2).length;
  const isHealthKnown = devices.some((device) => device.healthStatus === 0);
  const days = Math.floor(load.uptimeSeconds / DAY_SECONDS);
  const values = {
    processor: ['Processor', load.busyPct === null ? null : `${percent(load.busyPct)} busy`],
    memory: ['Memory', `${formatSize(load.freeBytes)} free`],
    drives: ['Drives', busiest ? `${busiest.letters[0] ?? 'Drive'} ${percent(busiest.busyPct)} busy` : null],
    apps: ['Open apps', apps.length === 0 ? null : frozen > 0 ? `${frozen} not responding` : 'All respond'],
    graphics: ['Graphics card', graphics ? `${percent(graphics.busyPct)} busy` : null],
    space: [
      'Free space',
      windowsDrive?.totalBytes ? `${formatSize(windowsDrive.freeBytes)} on ${windowsDrive.letter}` : null,
    ],
    health: ['Drive health', sick > 0 ? 'Problem found' : isHealthKnown ? 'Good' : null],
    restart: [
      'Restart',
      !restart ? null : restart.rebootPending ? 'Waiting' : days < 14 ? 'Not needed' : `${days} days ago`,
    ],
  };
  return Object.entries(values).map(([id, [label, value]]) => ({
    id,
    label,
    value,
    level: findings.find((finding) => finding.area === id)?.level ?? (value === null ? 'unknown' : 'ok'),
  }));
}

function summarize(findings, areas, seconds, error) {
  const unknown = areas.filter((area) => area.level === 'unknown');
  const noAnswer = `Windows gave no answer about: ${joinWords(unknown.map((area) => area.label.toLowerCase()))}.`;
  if (findings.some((finding) => finding.level !== 'low')) {
    return {
      state: 'slowed',
      title: 'This is holding your PC back',
      detail: null,
      note: unknown.length > 0 ? `${noAnswer}${error ? ` ${error}` : ''}` : null,
      actions: [],
    };
  }
  // Without these two, RigPulse can't say that nothing holds the PC back
  if (unknown.some((area) => area.id === 'drives' || area.id === 'apps')) {
    return {
      state: 'unknown',
      title: 'RigPulse could not check everything',
      detail: error ?? 'It found no problem in the rest. Please try again in a moment.',
      note: noAnswer,
      actions: [],
    };
  }
  return {
    state: 'fine',
    title: `Nothing ${findings.length > 0 ? 'big ' : ''}is holding your PC back right now`,
    detail:
      `RigPulse watched your PC for ${seconds} seconds and found ` +
      `${findings.length > 0 ? 'only small things' : 'no problem'}. If it feels slow at another time, check ` +
      'again right then. If only websites and downloads are slow, test your connection.',
    note: unknown.length > 0 ? noAnswer : null,
    actions: [GO_TO.connection],
  };
}

/**
 * @param {object} readings What watchPc in slow-check.mjs returned. `windows` is null when Windows did not
 *   answer, and `error` says why.
 * @param {number} serverPid RigPulse's server.
 */
export function judgePc({ load, windows, error = null, seconds }, serverPid = process.pid) {
  const pc = measure({ load, windows, serverPid });
  const findings = CHECKS.flatMap((check) => check(pc)).sort(
    (a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level)
  );
  const areas = listAreas(pc, findings);
  const rigPulse = pc.apps.find((app) => app.kind === 'own');
  return {
    ...summarize(findings, areas, seconds, error),
    findings,
    areas,
    ownPct: rigPulse ? rigPulse.cpuPct : null,
  };
}
