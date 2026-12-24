/**
 * Puts running programs together into the apps that people know, and gives them a name. The Overview and
 * the check "Why is my PC slow?" both use it, so an app has the same name everywhere.
 */

const CLOSE_TABS = "Close tabs you don't need.";
const FIND_TAB = `${CLOSE_TABS} To see which one uses the most, open the browser menu, then "More tools", then "Task manager".`;
const PAUSE_SYNC = 'It is syncing files. You can pause that with a click on its icon next to the clock.';

/**
 * Programs that many people have, but whose own name or purpose hardly anyone knows, and apps that
 * consist of several programs. `advice` and `action` are for the check "Why is my PC slow?".
 */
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
    action: 'drivers',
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
    action: 'tweaks',
  },
  { files: ['startmenuexperiencehost'], kind: 'windows', name: 'Start menu' },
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
  { files: ['steam', 'steamwebhelper'], kind: 'app', name: 'Steam' },
  { files: ['epicgameslauncher', 'epicwebhelper'], kind: 'app', name: 'Epic Games Launcher' },
  { files: ['eadesktop', 'eacefsubprocess'], kind: 'app', name: 'EA app' },
  { files: ['upc', 'ubisoftconnect', 'uplaywebcore'], kind: 'app', name: 'Ubisoft Connect' },
  { files: ['galaxyclient', 'galaxyclient helper'], kind: 'app', name: 'GOG Galaxy' },
  { files: ['lghub', 'lghub_agent', 'lghub_system_tray'], kind: 'app', name: 'Logitech G HUB' },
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

export const withoutExe = (name) => name.replace(/\.exe$/i, '');

/** "a", "a and b", or "a, b, and c". */
export function joinWords(words) {
  if (words.length < 3) return words.join(' and ');
  return `${words.slice(0, -1).join(', ')}, and ${words.at(-1)}`;
}

function describeServices(services) {
  if (services.length === 0) return 'Windows services';
  const names = services.slice(0, 2).map((service) => `"${service.title}"`);
  if (services.length > 2) names.push(`${services.length - 2} more`);
  return `Windows ${services.length > 1 ? 'services' : 'service'} ${joinWords(names)}`;
}

function findKnownApp({ id, services = [] }) {
  const onlyService = services.length === 1 ? services[0].id.toLowerCase() : null;
  return KNOWN_APPS.find((app) => app.files?.includes(id) || app.services?.includes(onlyService));
}

function describeApp(owner, programs) {
  const services = programs.flatMap((p) => p.services ?? []);
  if (owner.id === 'svchost') return { kind: 'windows', name: describeServices(services) };

  const title = programs.find((p) => p.id === owner.id && p.title?.trim())?.title.trim();
  return {
    kind: owner.fromWindows ? 'windows' : services.length > 0 ? 'service' : 'app',
    name: title && !/^(electron|application)$/i.test(title) ? title : withoutExe(owner.name),
  };
}

/**
 * Puts the programs of one app together, such as the many of a browser. Every svchost.exe stays on its
 * own when its services are known, because each one runs other services. RigPulse's server, the launcher
 * that started it, and its window count as one app too, with everything that they started.
 */
export function groupIntoApps(programs, serverPid) {
  const startedAt = (program) => Date.parse(program.startTime) || 0;
  const byPid = Map.groupBy(programs, (p) => p.pid);
  for (const program of programs) {
    // Windows gives the number of a closed program to a new one, so a parent must also be the older one
    program.parent = byPid
      .get(program.parentPid)
      ?.filter((p) => p !== program && startedAt(p) <= startedAt(program))
      .sort((a, b) => startedAt(b) - startedAt(a))[0];
  }

  const launcherParent = byPid.get(serverPid)?.[0]?.parent;
  const launcher =
    launcherParent && /^(dgc_)?rigpulse$/i.test(launcherParent.id) ? launcherParent : null;
  const isOwn = (program) => {
    if (program === launcher) return true;
    const seen = new Set();
    for (let p = program; p && !seen.has(p); p = p.parent) {
      seen.add(p);
      if (p.pid === serverPid || p.ownWindow) return true;
    }
    return false;
  };
  const ownerOf = (program) => {
    const seen = new Set();
    let cur = program;
    while (
      HELPERS.has(cur.id) &&
      cur.parent &&
      !STARTERS.has(cur.parent.id) &&
      !seen.has(cur.parent)
    ) {
      seen.add(cur);
      cur = cur.parent;
    }
    return cur;
  };

  // An app that is known by name stands for all of its programs, and any other app is one file name
  const groups = Map.groupBy(programs, (program) => {
    if (isOwn(program)) return OWN_APP;
    const owner = ownerOf(program);
    return findKnownApp(owner) ?? (owner.id === 'svchost' && owner.services?.length ? owner : owner.id);
  });
  return [...groups].map(([key, members]) => {
    const owners = members.map(ownerOf);
    return {
      id: key.name ?? (typeof key === 'object' && key.pid != null ? `${key.id}:${key.pid}` : key),
      ...(key.kind ? key : describeApp(owners[0], members)),
      file: [...new Set(owners.map((owner) => owner.name))].join(', '),
      programs: members,
    };
  });
}

/** The programs of an app that no other one of it has started. When they end, the rest of the app does too. */
export function findMainPrograms(app) {
  const mains = app.programs.filter((program) => !app.programs.includes(program.parent));
  // If every member sits inside a parent-PID cycle, treat the group as its own roots instead of returning empty
  return mains.length > 0 ? mains : app.programs;
}
