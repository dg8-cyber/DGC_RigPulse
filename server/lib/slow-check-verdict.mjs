import { isProtectedProcess } from './telemetry.mjs';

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

const CLOSE_TABS = "Close tabs you don't need.";
const FIND_TAB = `${CLOSE_TABS} To see which one uses the most, open the browser menu, then "More tools", then "Task manager".`;
const PAUSE_SYNC = 'It is syncing files. You can pause that with a click on its icon next to the clock.';

/** Programs that everyone has, but whose own name or purpose hardly anyone knows. */
const KNOWN_APPS = [
  {
    files: ['msmpeng', 'mpdefendercoreservice', 'mpcmdrun', 'mpsigstub', 'nissrv'],
    kind: 'windows',
    name: 'Microsoft Defender',
    advice: 'It is checking your files for threats. Leave your PC on, and it finishes by itself.',
  },
  {
    files: ['tiworker', 'trustedinstaller', 'mousocoreworker', 'usoclient', 'wuauclt'],
    services: ['wuauserv', 'usosvc', 'dosvc', 'waasmedicsvc'],
    kind: 'windows',
    name: 'Windows Update',
    advice: 'It is getting or installing updates. Leave your PC on until it is done, then restart it.',
  },
  {
    services: ['appxsvc', 'clipsvc', 'installservice'],
    kind: 'windows',
    name: 'Microsoft Store',
    advice: 'It is installing or updating apps. Wait until it is done.',
  },
  {
    files: ['searchindexer', 'searchprotocolhost', 'searchfilterhost', 'searchhost'],
    kind: 'windows',
    name: 'Windows Search',
    advice: 'It is updating the list that makes searching fast. Leave your PC on, and it finishes by itself.',
  },
  {
    files: ['compattelrunner'],
    kind: 'windows',
    name: 'Windows compatibility check',
    advice: 'Windows checks if your apps and devices are ready for updates. It finishes by itself.',
  },
  {
    files: ['mscorsvw', 'ngen', 'ngentask'],
    kind: 'windows',
    name: 'Windows app preparation (.NET)',
    advice: 'Windows prepares apps so that they start faster. It finishes by itself.',
  },
  {
    files: ['msiexec'],
    kind: 'windows',
    name: 'Windows Installer',
    advice: 'An app is being installed or removed. Wait until it is done.',
  },
  {
    files: ['werfault'],
    kind: 'windows',
    name: 'Windows error reporting',
    advice: 'An app crashed, and Windows is saving a report about it. It finishes by itself.',
  },
  {
    files: ['system', 'registry', 'secure system'],
    kind: 'windows',
    name: 'Windows itself',
    advice: "This is often a driver or a device. Unplug USB devices you don't need, and check for new drivers.",
    action: GO_TO.drivers,
  },
  {
    files: ['memory compression'],
    kind: 'windows',
    name: 'Windows memory compression',
    advice: "Windows does this when memory runs short. Close apps you don't need.",
  },
  {
    services: ['sysmain'],
    kind: 'windows',
    name: 'Windows app preloading (SysMain)',
    advice: 'It loads the apps you use often into memory ahead of time. It calms down by itself.',
  },
  {
    files: ['wmiprvse'],
    services: ['winmgmt'],
    kind: 'windows',
    name: 'Windows information service',
    advice:
      'An app keeps asking Windows for details about your PC, often a monitoring tool. ' +
      "Close such tools if you don't need them.",
  },
  {
    files: ['dwm'],
    kind: 'windows',
    name: 'Windows desktop',
    advice:
      'It draws your windows and their effects. Close windows with videos or animations, ' +
      'or turn off transparency effects.',
    action: GO_TO.tweaks,
  },
  {
    files: ['explorer'],
    kind: 'windows',
    name: 'File Explorer',
    advice: "Close its open folders. If that doesn't help, restart your PC.",
  },
  {
    files: ['audiodg'],
    kind: 'windows',
    name: 'Windows sound',
    advice: 'Sound effects can cause this. Turn off audio enhancements in the Windows sound settings.',
  },
  {
    files: ['spoolsv'],
    kind: 'windows',
    name: 'Windows printing',
    advice: 'A print job may be stuck. Open the list of waiting print jobs and cancel it.',
  },
  {
    files: ['vmmem', 'vmmemwsl', 'vmwp'],
    kind: 'windows',
    name: 'A virtual machine',
    advice: "It runs another system inside Windows, such as Linux. Shut it down if you don't need it.",
  },
  {
    files: ['cmd', 'powershell', 'pwsh', 'wscript', 'cscript'],
    kind: 'windows',
    name: 'A script',
    advice: 'Someone or something started a script on your PC. If it was you, wait until it is done.',
  },
  {
    files: ['msedgewebview2'],
    kind: 'windows',
    name: 'Microsoft Edge WebView2',
    advice: "Apps such as Teams, Outlook, and Widgets use it to show web pages. Close those you don't need.",
  },
  { files: ['chrome'], kind: 'browser', name: 'Google Chrome', advice: FIND_TAB },
  { files: ['msedge'], kind: 'browser', name: 'Microsoft Edge', advice: FIND_TAB },
  { files: ['firefox'], kind: 'browser', name: 'Firefox', advice: FIND_TAB },
  { files: ['brave'], kind: 'browser', name: 'Brave', advice: FIND_TAB },
  { files: ['opera'], kind: 'browser', name: 'Opera', advice: CLOSE_TABS },
  { files: ['vivaldi'], kind: 'browser', name: 'Vivaldi', advice: CLOSE_TABS },
  { files: ['onedrive'], kind: 'sync', name: 'OneDrive', advice: PAUSE_SYNC },
  { files: ['dropbox'], kind: 'sync', name: 'Dropbox', advice: PAUSE_SYNC },
  { files: ['googledrivefs'], kind: 'sync', name: 'Google Drive', advice: PAUSE_SYNC },
  { files: ['ms-teams'], kind: 'app', name: 'Microsoft Teams' },
  { files: ['olk'], kind: 'app', name: 'Outlook' },
  {
    files: ['java', 'javaw'],
    kind: 'app',
    name: 'Java',
    advice: "An app that needs Java is running, such as Minecraft. Close it if you don't need it right now.",
  },
];

const OWN_APP = {
  kind: 'own',
  name: 'RigPulse',
  advice: 'RigPulse is still working on something you started. Wait until it is done.',
};

// These work for the app that started them, so what they use counts for that app
const HELPERS = new Set(['msedgewebview2', 'conhost']);
// These start everything, so they don't stand for an app
const STARTERS = new Set(['svchost', 'explorer', 'services', 'sihost', 'userinit']);

const sum = (list, key) => list.reduce((total, item) => total + (item[key] || 0), 0);
const percent = (value) => `${Math.round(value)}%`;
const capitalize = (text) => text[0].toUpperCase() + text.slice(1);
const withoutExe = (name) => name.replace(/\.exe$/i, '');

function formatSize(bytes) {
  if (bytes < GB) return `${Math.round(bytes / MB)} MB`;
  const gb = bytes / GB;
  return `${gb < 10 ? gb.toFixed(1) : Math.round(gb)} GB`;
}

function joinWords(words) {
  if (words.length < 3) return words.join(' and ');
  return `${words.slice(0, -1).join(', ')}, and ${words.at(-1)}`;
}

function describeServices(services) {
  if (services.length === 0) return 'Windows service';
  const names = services.slice(0, 2).map((service) => `"${service.title}"`);
  if (services.length > 2) names.push(`${services.length - 2} more`);
  return `Windows ${services.length > 1 ? 'services' : 'service'} ${joinWords(names)}`;
}

function findKnownApp({ id, services }) {
  const onlyService = services.length === 1 ? services[0].id.toLowerCase() : null;
  return KNOWN_APPS.find((app) => app.files?.includes(id) || app.services?.includes(onlyService));
}

function describeApp(owner, programs) {
  const services = programs.flatMap((p) => p.services);
  if (owner.id === 'svchost') return { kind: 'windows', name: describeServices(services) };

  const title = programs.find((p) => p.id === owner.id && p.title?.trim())?.title.trim();
  return {
    kind: owner.fromWindows ? 'windows' : services.length > 0 ? 'service' : 'app',
    name: title && !/^(electron|application)$/i.test(title) ? title : withoutExe(owner.name),
  };
}

/**
 * Puts the programs of one app together, such as the many of a browser. Every svchost.exe stays on its
 * own, because each one runs other services. RigPulse's server, the launcher that started it, and its
 * window count as one app too, with everything that they started.
 */
function groupIntoApps(programs, serverPid) {
  const startedAt = (program) => Date.parse(program.startTime) || 0;
  const byPid = Map.groupBy(programs, (p) => p.pid);
  for (const program of programs) {
    // Windows gives the number of a closed program to a new one, so a parent must also be the older one
    program.parent = byPid
      .get(program.parentPid)
      ?.filter((p) => p !== program && startedAt(p) <= startedAt(program))
      .sort((a, b) => startedAt(b) - startedAt(a))[0];
  }

  const launcher = byPid.get(serverPid)?.[0].parent;
  const isOwn = (program) => {
    if (program === launcher) return true;
    for (let p = program; p; p = p.parent) {
      if (p.pid === serverPid || p.ownWindow) return true;
    }
    return false;
  };
  const ownerOf = (program) =>
    HELPERS.has(program.id) && program.parent && !STARTERS.has(program.parent.id)
      ? ownerOf(program.parent)
      : program;

  // An app that is known by name stands for all of its programs, and any other app is one file name
  const groups = Map.groupBy(programs, (program) => {
    if (isOwn(program)) return OWN_APP;
    const owner = ownerOf(program);
    return findKnownApp(owner) ?? (owner.id === 'svchost' ? owner : owner.id);
  });
  return [...groups].map(([key, members]) => {
    const owners = members.map(ownerOf);
    return {
      ...(key.kind ? key : describeApp(owners[0], members)),
      file: [...new Set(owners.map((owner) => owner.name))].join(', '),
      programs: members,
      cpuPct: sum(members, 'cpuPct'),
      memoryBytes: sum(members, 'memoryBytes'),
      ioBytes: sum(members, 'ioBytes'),
      graphicsPct: sum(members, 'graphicsPct'),
    };
  });
}

/** How busy each drive was, and how long it took to answer. */
function measureDrives({ before, after, drives }) {
  return (after?.drives ?? []).flatMap((now) => {
    const start = before?.drives.find((drive) => drive.name === now.name);
    const time = now.clock - start?.clock;
    if (!(time > 0)) return [];
    // The number of requests is a 32-bit counter, which starts again at zero when it is full
    const requests = (now.requests - start.requests + 2 ** 32) % 2 ** 32;
    const [number, ...letters] = now.name.split(' '); // Such as "0 C: D:"
    return [
      {
        number,
        letters,
        label: letters.length > 0 ? `drive ${joinWords(letters)}` : 'a drive without a letter',
        isHardDisk: drives.some((d) => String(d.number) === number && d.mediaType === HARD_DISK),
        busyPct: Math.max(0, 100 - (100 * (now.idle - start.idle)) / time),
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
  const milliseconds = after?.atMs - before?.atMs;
  const grownBy = (key) => after?.[key] - before?.[key];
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
    apps: groupIntoApps(programs, serverPid),
    drives: measureDrives(windows),
    devices: windows.drives,
    graphics,
    windowsDrive: windows.windowsDrive,
    powerPlan: windows.powerPlan,
    restart: windows.restart,
    // Also a 32-bit counter
    pagesPerSecond: orNull((((grownBy('pagesRead') + 2 ** 32) % 2 ** 32) * 1000) / milliseconds),
    speedPct: orNull(grownBy('speed') / grownBy('speedBase')),
    deviceTimePct: orNull(grownBy('deviceTime') / 100 / milliseconds),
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
  const processName = withoutExe(program.name);
  if (!program.open || !program.startTime || program.fromWindows !== false) return null;
  if (isProtectedProcess(program.pid, processName)) return null;
  const { pid, startTime } = program;
  return { kind: 'end-task', label: 'End Task', pid, processName, startTime, appName: app.name };
}

/**
 * The button that ends an app. RigPulse only ends a single process, so there is no button unless one of
 * them, with those it started, is behind at least 80% of what the app used.
 */
function endTaskOfApp(app, use) {
  const isUnder = (program, root) => program === root || (program.parent && isUnder(program.parent, root));
  const root = app.programs.find(
    (p) =>
      !app.programs.includes(p.parent) &&
      sum(app.programs.filter((program) => isUnder(program, p)), use) >= 0.8 * app[use]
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
      actions: action ? [action] : [],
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
  if (!speedPct || speedPct >= 70 || load.busyPct < 60) return [];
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
    processor: ['Processor', `${percent(load.busyPct)} busy`],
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
