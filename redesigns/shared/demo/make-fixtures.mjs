// Writes fixtures.json: what RigPulse's own wording says about three made-up PCs.
// Run it with: node redesigns/shared/demo/make-fixtures.mjs
// It calls only pure functions of the server. Nothing on this PC is scanned, changed or started, and
// the user folder is a made-up one, so that no real name ends up in the file.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HOME = 'C:\\Users\\Alex';
Object.assign(process.env, {
  USERPROFILE: HOME,
  LOCALAPPDATA: `${HOME}\\AppData\\Local`,
  APPDATA: `${HOME}\\AppData\\Roaming`,
  TEMP: `${HOME}\\AppData\\Local\\Temp`,
  TMP: `${HOME}\\AppData\\Local\\Temp`,
  // Nothing is written there. It only keeps the server modules away from the real data folder.
  DGC_RIGPULSE_DATA_DIR: path.join(os.tmpdir(), 'rigpulse-fixtures-unused'),
});

const lib = (name) => import(new URL(`../../../server/lib/${name}.mjs`, import.meta.url));
const { judgePc } = await lib('slow-check-verdict');
const {
  ALLOWED_SECURITY_SETTINGS, buildSecurityCheckup, normalizeDefenderExclusions,
  normalizeFirewallAppRules, normalizePrivacyLog, normalizeThreatHistory,
} = await lib('security');
const {
  CURATED_TWEAKS, OPTIMIZER_PRESETS, enrichStartupItem, evaluateTweakCompatibility, getWindowsOsInfo,
} = await lib('optimizer');
const { CLEANER_TARGETS } = await lib('cleaner');
const {
  INTEGRITY_ACTIONS, NETWORK_ACTIONS, normalizeActiveSocketsSnapshot, normalizeReliabilitySnapshot,
} = await lib('diagnostics');
const { normalizeBatteryHealth, normalizeStorageSmart } = await lib('hardware');
const { buildOfficialVendorLinks } = await lib('drivers');
const { describeDeviceProblem } = await lib('device-problems');
const { listBiggestApps } = await lib('telemetry');
const { getServiceKind } = await lib('background-audit');

const NOW = Date.now();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const MB = 1024 ** 2;
const GB = 1024 ** 3;
const TB = 1024 ** 4;
const ago = (ms) => new Date(NOW - ms).toISOString();
const dayOf = (iso) => iso.slice(0, 10);
/** The page writes the date itself when it loads, so that it always fits the times next to it. */
const dateMark = (iso) => `{{date:${iso}}}`;

function seeded(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rows = (text) =>
  text.trim().split('\n').map((line) => line.split('|').map((cell) => cell.trim()));

// ---------------------------------------------------------------- the three PCs

const DESKTOP_GPU = {
  name: 'NVIDIA GeForce RTX 3060', driverVersion: '32.0.15.8157', driverDate: dayOf(ago(52 * DAY)),
  vramBytes: 12 * GB, vendor: 'NVIDIA', resolution: '2560x1440', refreshRateHz: 144,
  videoProcessor: 'NVIDIA GeForce RTX 3060', status: 'OK',
};

const PCS = {
  typical: {
    seed: 11, hostname: 'DEMO-PC', isAdmin: true, edition: 'Core',
    osCaption: 'Microsoft Windows 11 Home', build: 26200, revision: 7462, release: '25H2', fixesDays: 9,
    installDate: ago(412 * DAY), uptimeSeconds: 5 * 3600 + 24 * 60,
    cpu: {
      name: 'AMD Ryzen 5 5600X 6-Core Processor', manufacturer: 'AuthenticAMD', socket: 'AM4', cores: 6,
      threads: 12, maxClockMhz: 3700, l2CacheKb: 3072, l3CacheKb: 32768, virtualizationEnabled: true,
    },
    ram: { total: 16 * GB, usable: 15.92 * GB, sticks: 2, type: 'DDR4', speed: 3200, form: 'DIMM', maker: 'Corsair', part: 'CMK16GX4M2B3200C16' },
    board: { manufacturer: 'ASUSTeK COMPUTER INC.', product: 'TUF GAMING B550-PLUS', version: 'X.0x', systemModel: 'System Product Name', biosVendor: 'American Megatrends Inc.', biosVersion: '3607', biosDate: '2024-03-22' },
    secureBoot: true, tpm: true, memoryIntegrity: false, encryptionCode: 2,
    gpu: DESKTOP_GPU,
    disks: [
      // Just under the 20% where RigPulse warns, so that cleaning the junk away clears the finding
      { drive: 'C:', label: 'Windows', total: 465 * GB, free: 88 * GB },
      { drive: 'D:', label: 'Games', total: 1.8 * TB, free: 742 * GB },
    ],
    storage: [
      { model: 'Samsung SSD 980 PRO 500GB', mediaType: 'SSD', busType: 'NVMe', sizeBytes: 500107862016, healthStatus: 'Healthy', firmwareVersion: '5B2QGXA7',
        raw: { temperature: 43, temperatureMax: 81, wear: 6, powerOnHours: 9412, readErrorsTotal: 0, readErrorsUncorrected: 0, writeErrorsTotal: 0, writeErrorsUncorrected: 0, readLatencyMax: 214, writeLatencyMax: 188, flushLatencyMax: 96, startStopCycleCount: 1204 } },
      { model: 'Crucial CT2000MX500SSD1', mediaType: 'SSD', busType: 'SATA', sizeBytes: 2000398934016, healthStatus: 'Healthy', firmwareVersion: 'M3CR046',
        raw: { temperature: 34, temperatureMax: 70, wear: 3, powerOnHours: 6120, readErrorsTotal: 0, readErrorsUncorrected: 0, writeErrorsTotal: 0, writeErrorsUncorrected: 0, readLatencyMax: 402, writeLatencyMax: 377, flushLatencyMax: 120, startStopCycleCount: 988 } },
    ],
    batteries: [],
    network: [
      { name: 'Ethernet', description: 'Realtek PCIe 2.5GbE Family Controller', status: 'Up', linkSpeed: '1 Gbps', mac: '02-00-5E-10-20-30' },
      { name: 'Bluetooth Network Connection', description: 'Bluetooth Device (Personal Area Network)', status: 'Disconnected', linkSpeed: null, mac: '02-00-5E-10-20-31' },
    ],
    adapter: { name: 'Ethernet', description: 'Realtek PCIe 2.5GbE Family Controller', linkSpeed: '1 Gbps', bps: 1e9 },
    defender: { rt: true, tamper: true, sigDays: 0, quickDays: 2, fullDays: 38 },
    plans: ['Balanced*', 'High performance', 'Power saver'],
    rebootPending: true,
    junk: { 'user-temp': 1.62, 'win-temp': 0.41, 'wu-cache': 1.37, 'crash-dumps': 0.28, 'dx-shader': 0.33, 'nv-shader': 0.71, 'edge-cache': 0.19, 'chrome-cache': 1.07, 'npm-cache': 0.31, 'pip-cache': 0.11, 'recycle-bin': 2.14 },
    offTweaks: ['transparency-fx', 'background-apps', 'fast-startup-off', 'power-throttling', 'win11-start-recommendations'],
  },
  healthy: {
    seed: 22, hostname: 'DEMO-LAPTOP', isAdmin: false, edition: 'Core',
    osCaption: 'Microsoft Windows 11 Home', build: 26200, revision: 7462, release: '25H2', fixesDays: 6,
    installDate: ago(188 * DAY), uptimeSeconds: 1 * 86400 + 2 * 3600 + 11 * 60,
    cpu: {
      name: 'AMD Ryzen 7 7840U w/ Radeon 780M Graphics', manufacturer: 'AuthenticAMD', socket: 'FP7r2', cores: 8,
      threads: 16, maxClockMhz: 3301, l2CacheKb: 8192, l3CacheKb: 16384, virtualizationEnabled: true,
    },
    ram: { total: 32 * GB, usable: 27.8 * GB, sticks: 2, type: 'DDR5', speed: 5600, form: 'SODIMM', maker: 'Crucial Technology', part: 'CT16G56C46S5.M8G1' },
    board: { manufacturer: 'Framework', product: 'FRANMDCP07', version: 'A7', systemModel: 'Framework Laptop 14 (AMD Ryzen 7040 Series)', biosVendor: 'INSYDE Corp.', biosVersion: '03.16', biosDate: '2025-07-18' },
    secureBoot: true, tpm: null, memoryIntegrity: true, encryptionCode: 1,
    gpu: { name: 'AMD Radeon 780M Graphics', driverVersion: '32.0.21025.1024', driverDate: dayOf(ago(41 * DAY)), vramBytes: 4 * GB, vendor: 'Advanced Micro Devices, Inc.', resolution: '2256x1504', refreshRateHz: 60, videoProcessor: 'AMD Radeon Graphics Processor (0x15BF)', status: 'OK' },
    disks: [{ drive: 'C:', label: 'Windows', total: 930 * GB, free: 541 * GB }],
    storage: [
      { model: 'WD_BLACK SN850X 1000GB', mediaType: 'SSD', busType: 'NVMe', sizeBytes: 1000204886016, healthStatus: 'Healthy', firmwareVersion: '620361WD', raw: null },
    ],
    batteries: [
      { name: 'FRANGWAT01', manufacturer: 'NVT', chargePct: 84, statusCode: 1, charging: false, powerOnline: false, designCapacityMwh: 61000, fullChargedCapacityMwh: 56730, cycleCount: 112, estimatedRunTimeMin: 412, voltageMv: 15980, chemistryCode: 6 },
    ],
    network: [
      { name: 'Wi-Fi', description: 'AMD RZ616 Wi-Fi 6E 160MHz', status: 'Up', linkSpeed: '1.2 Gbps', mac: '02-00-5E-10-20-40' },
      { name: 'Bluetooth Network Connection', description: 'Bluetooth Device (Personal Area Network)', status: 'Disconnected', linkSpeed: null, mac: '02-00-5E-10-20-41' },
    ],
    adapter: { name: 'Wi-Fi', description: 'AMD RZ616 Wi-Fi 6E 160MHz', linkSpeed: '1.2 Gbps', bps: 1.2e9 },
    defender: { rt: true, tamper: true, sigDays: 0, quickDays: 1, fullDays: 20 },
    plans: ['Balanced*'],
    rebootPending: false,
    junk: { 'user-temp': 0.34, 'win-temp': 0.08, 'wu-cache': 0.22, 'crash-dumps': 0.02, 'dx-shader': 0.12, 'amd-shader': 0.18, 'edge-cache': 0.41, 'firefox-cache': 0.29, 'recycle-bin': 0.16 },
    offTweaks: ['transparency-fx', 'fast-startup-off', 'hw-gpu-scheduling', 'power-throttling', 'win11-taskbar-end-task'],
  },
  trouble: {
    seed: 33, hostname: 'DEMO-OLD-PC', isAdmin: true, edition: 'Professional',
    osCaption: 'Microsoft Windows 10 Pro', build: 19045, revision: 6456, release: '22H2', fixesDays: 96,
    installDate: ago(2231 * DAY), uptimeSeconds: 1 * 86400 + 7 * 3600 + 42 * 60,
    cpu: {
      name: 'Intel(R) Core(TM) i5-8400 CPU @ 2.80GHz', manufacturer: 'GenuineIntel', socket: 'LGA1151', cores: 6,
      threads: 6, maxClockMhz: 2808, l2CacheKb: 1536, l3CacheKb: 9216, virtualizationEnabled: false,
    },
    ram: { total: 8 * GB, usable: 7.94 * GB, sticks: 1, type: 'DDR4', speed: 2400, form: 'DIMM', maker: 'Kingston', part: 'KHX2400C15/8G' },
    board: { manufacturer: 'Gigabyte Technology Co., Ltd.', product: 'B360M D3H-CF', version: 'x.x', systemModel: 'B360M D3H', biosVendor: 'American Megatrends Inc.', biosVersion: 'F4', biosDate: '2018-05-14' },
    secureBoot: true, tpm: true, memoryIntegrity: true, encryptionCode: 1,
    gpu: { name: 'NVIDIA GeForce GTX 1060 3GB', driverVersion: '31.0.15.3179', driverDate: '2023-05-24', vramBytes: 3 * GB, vendor: 'NVIDIA', resolution: '1920x1080', refreshRateHz: 60, videoProcessor: 'NVIDIA GeForce GTX 1060 3GB', status: 'OK' },
    disks: [
      { drive: 'C:', label: 'System', total: 223 * GB, free: 9 * GB },
      { drive: 'D:', label: 'Data', total: 931 * GB, free: 318 * GB },
    ],
    storage: [
      { model: 'KINGSTON SA400S37240G', mediaType: 'SSD', busType: 'SATA', sizeBytes: 240057409536, healthStatus: 'Healthy', firmwareVersion: 'SBFKB1E1',
        raw: { temperature: 41, temperatureMax: 70, wear: 38, powerOnHours: 21840, readErrorsTotal: 0, readErrorsUncorrected: 0, writeErrorsTotal: 0, writeErrorsUncorrected: 0, readLatencyMax: 1840, writeLatencyMax: 2210, flushLatencyMax: 890, startStopCycleCount: 3120 } },
      { model: 'ST1000DM010-2EP102', mediaType: 'HDD', busType: 'SATA', sizeBytes: 1000204886016, healthStatus: 'Warning', operationalStatus: 'Predictive Failure', firmwareVersion: 'CC43',
        raw: { temperature: 47, temperatureMax: 60, powerOnHours: 38412, readErrorsTotal: 214, readErrorsUncorrected: 37, writeErrorsTotal: 6, writeErrorsUncorrected: 2, readLatencyMax: 9120, writeLatencyMax: 4310, flushLatencyMax: 2180, startStopCycleCount: 5218 } },
    ],
    batteries: [],
    network: [
      { name: 'Ethernet', description: 'Intel(R) Ethernet Connection (7) I219-V', status: 'Up', linkSpeed: '100 Mbps', mac: '02-00-5E-10-20-50' },
    ],
    adapter: { name: 'Ethernet', description: 'Intel(R) Ethernet Connection (7) I219-V', linkSpeed: '100 Mbps', bps: 1e8 },
    defender: { rt: false, tamper: false, sigDays: 23, quickDays: 61, fullDays: 400 },
    plans: ['Balanced*', 'High performance', 'Power saver'],
    rebootPending: false,
    junk: { 'user-temp': 1.94, 'win-temp': 0.62, 'wu-cache': 0.88, 'crash-dumps': 0.91, 'dx-shader': 0.14, 'nv-shader': 0.37, 'edge-cache': 0.22, 'chrome-cache': 1.61, 'recycle-bin': 3.42 },
    offTweaks: ['game-dvr', 'transparency-fx', 'bing-start-search', 'background-apps', 'delivery-opt', 'fast-startup-off', 'hw-gpu-scheduling', 'power-throttling', 'win10-news-interests'],
  },
};

// ---------------------------------------------------------------- running apps and the slow check

// file | title | program count | memory of all in MB | kind (a = app, w = Windows, s = service) | maker, or - for unsigned | path
const APPS = {
  typical: `
chrome|Google Chrome|19|2140|a|Google LLC
Discord|Discord|6|612|a|Discord Inc.
steamwebhelper|Steam|7|548|a|Valve Corp.
Spotify|Spotify|5|431|a|Spotify AB
Code|Visual Studio Code|9|886|a|Microsoft Corporation
ms-teams|Microsoft Teams|4|402|a|Microsoft Corporation
MsMpEng||1|286|w|Microsoft Windows Publisher
OneDrive|OneDrive|1|148|a|Microsoft Corporation
explorer|File Explorer|1|231|w|Microsoft Windows
dwm||1|164|w|Microsoft Windows
SearchHost||3|192|w|Microsoft Windows
lghub|Logitech G HUB|3|208|a|Logitech Inc
obs64|OBS Studio|1|176|a|Hugh Bailey
NVDisplay.Container||2|121|s|NVIDIA Corporation
StartMenuExperienceHost||1|88|w|Microsoft Windows
Notepad|Notepad|1|74|a|Microsoft Corporation
PowerToys|PowerToys|4|142|a|Microsoft Corporation
AsusUpdateCheck||1|38|s|ASUSTeK COMPUTER INC.
EpicGamesLauncher|Epic Games Launcher|3|264|a|Epic Games Inc.
7zFM|7-Zip File Manager|1|24|a|-
audiodg||1|31|w|Microsoft Windows
spoolsv||1|19|w|Microsoft Windows
WmiPrvSE||2|42|w|Microsoft Windows
vgtray|Riot Vanguard tray notification|1|18|a|Riot Games, Inc.`,
  healthy: `
msedge|Microsoft Edge|14|1480|a|Microsoft Corporation
firefox|Mozilla Firefox|8|920|a|Mozilla Corporation
olk|Outlook|3|512|a|Microsoft Corporation
ms-teams|Microsoft Teams|5|488|a|Microsoft Corporation
WINWORD|Microsoft Word|1|318|a|Microsoft Corporation
Spotify|Spotify|5|390|a|Spotify AB
MsMpEng||1|241|w|Microsoft Windows Publisher
explorer|File Explorer|1|214|w|Microsoft Windows
dwm||1|172|w|Microsoft Windows
OneDrive|OneDrive|1|131|a|Microsoft Corporation
SearchHost||3|166|w|Microsoft Windows
1Password|1Password|4|236|a|AgileBits Inc.
Signal|Signal|4|302|a|Signal Messenger, LLC
RadeonSoftware|AMD Software|3|148|a|Advanced Micro Devices, Inc.
StartMenuExperienceHost||1|82|w|Microsoft Windows
Notepad|Notepad|1|61|a|Microsoft Corporation
tailscale-ipn|Tailscale|1|58|a|Tailscale Inc.
audiodg||1|28|w|Microsoft Windows
atieclxx||2|34|s|Advanced Micro Devices, Inc.
WmiPrvSE||1|22|w|Microsoft Windows`,
  trouble: `
chrome|Google Chrome|24|3010|a|Google LLC
MsMpEng||1|142|w|Microsoft Windows Publisher
javaw|Minecraft Launcher|2|812|a|Oracle America, Inc.
VideoConverterPro|Video Converter Pro|2|486|a|-
Discord|Discord|5|402|a|Discord Inc.
SearchIndexer||3|168|w|Microsoft Windows
explorer|File Explorer|1|158|w|Microsoft Windows
dwm||1|112|w|Microsoft Windows
CCleaner64|CCleaner|1|94|a|PIRIFORM SOFTWARE LIMITED
AnyDesk|AnyDesk|2|76|a|AnyDesk Software GmbH
Dropbox|Dropbox|3|188|a|Dropbox, Inc
steam|Steam|4|214|a|Valve Corp.
NVDisplay.Container||2|68|s|NVIDIA Corporation
AdobeARM|Adobe Reader and Acrobat Manager|1|34|a|Adobe Inc.
RtkAudUService64||1|22|s|Realtek Semiconductor Corp.
SkypeApp|Skype|2|96|a|Microsoft Corporation
iTunesHelper|iTunesHelper|1|28|a|Apple Inc.
spoolsv||1|16|w|Microsoft Windows
WmiPrvSE||2|36|w|Microsoft Windows
audiodg||1|18|w|Microsoft Windows`,
};

const WATCHED_MS = 30_000;

/** The running programs, in the form that both the app list and the slow check read. */
function makePrograms(id, pc) {
  const random = seeded(pc.seed);
  const bootedAt = pc.uptimeSeconds * 1000;
  const startTime = (delay) => ago(bootedAt - delay).replace('Z', '0000Z');
  let nextPid = 3200;
  const base = { title: null, services: [], open: false, ownWindow: false, frozen: false, cpu100ns: 0, ioBytes: 0, priority: 'Normal' };
  const programs = [
    { ...base, pid: 900, parentPid: 850, name: 'userinit.exe', startTime: startTime(1000), fromWindows: true, memoryBytes: 4 * MB, signatureStatus: 'Valid', signerSubject: 'CN="Microsoft Windows"' },
    { ...base, pid: process.pid, parentPid: 900, name: 'node.exe', startTime: startTime(40 * MIN), fromWindows: false, memoryBytes: 74 * MB, signatureStatus: 'Valid', signerSubject: 'CN="OpenJS Foundation"', cpu100ns: WATCHED_MS * 10_000 * 0.05 },
  ];
  for (const [file, title, countText, mbText, kind, maker] of rows(APPS[id])) {
    const count = Number(countText);
    const total = Number(mbText) * MB;
    const startedAt = startTime((kind === 'a' ? 3 : 1) * MIN + Math.floor(random() * bootedAt * 0.6));
    const parent = nextPid;
    // The first program holds a good share, and the others the rest in falling amounts
    const weights = Array.from({ length: count }, (_, i) => (i === 0 ? 1.4 : 1 / (i + 0.6)) * (0.8 + random() * 0.4));
    const sum = weights.reduce((a, b) => a + b, 0);
    for (let i = 0; i < count; i += 1) {
      programs.push({
        ...base,
        pid: nextPid,
        parentPid: i === 0 ? 900 : parent,
        name: `${file}.exe`,
        title: title && i === 0 ? title : null,
        startTime: startedAt,
        fromWindows: kind === 'w',
        services: kind === 's' ? [{ id: `${file}Svc`, title: file }] : [],
        open: kind === 'a' && i === 0,
        memoryBytes: Math.round((total * weights[i]) / sum),
        signatureStatus: maker === '-' ? 'NotSigned' : 'Valid',
        signerSubject: maker === '-' ? null : `CN="${maker}"`,
        priority: kind === 'w' && /dwm/.test(file) ? 'High' : 'Normal',
      });
      nextPid += 4 + 4 * Math.floor(random() * 22);
    }
  }
  return programs;
}

const OWN_PID = 9120;
const hideOwnPid = (value) => JSON.parse(JSON.stringify(value, (key, v) => (key === 'pid' && v === process.pid ? OWN_PID : v)));

function makeApps(programs) {
  return hideOwnPid(listBiggestApps({ programs: programs.map((p) => ({ ...p, name: p.name.replace(/\.exe$/, '') })),
    programDetails: programs.map(({ pid, fromWindows }) => ({ pid, fromWindows })),
    ownWindows: [],
   }))
    .filter((app) => app.id !== 'userinit');
}

function makeSlowCheck(id, pc, programs) {
  const all = programs.map((p) => ({ ...p }));
  const use = (file, values) => {
    const members = all.filter((p) => p.name.toLowerCase().startsWith(file.toLowerCase()));
    for (const [key, total] of Object.entries(values)) {
      members.forEach((p, i) => (p[key] = i === 0 ? total * 0.85 : (total * 0.15) / Math.max(1, members.length - 1)));
    }
  };
  const drive = (name, busyPct, answerMs, bytes) => ({ name, busyPct, answerMs, bytes });
  const cores = (count) => count * WATCHED_MS * 10_000;
  let drives = [];
  let load = {};
  if (id === 'typical') {
    use('steamwebhelper', { ioBytes: 1320 * MB, cpu100ns: cores(0.5) });
    use('MsMpEng', { ioBytes: 236 * MB, cpu100ns: cores(0.35) });
    use('OneDrive', { ioBytes: 112 * MB, cpu100ns: cores(0.1) });
    use('chrome', { ioBytes: 24 * MB, cpu100ns: cores(0.6) });
    drives = [drive('0 C:', 8, 1, 380 * MB), drive('1 D:', 64, 34, 1310 * MB)];
    load = { busyPct: 17, free: 5.8 };
  } else if (id === 'healthy') {
    use('msedge', { ioBytes: 18 * MB, cpu100ns: cores(0.4) });
    drives = [drive('0 C:', 2, 0.6, 70 * MB)];
    load = { busyPct: 7, free: 17.4 };
  } else {
    use('chrome', { ioBytes: 310 * MB, cpu100ns: cores(1.6) });
    use('VideoConverterPro', { ioBytes: 260 * MB, cpu100ns: cores(1.9) });
    use('SearchIndexer', { ioBytes: 120 * MB, cpu100ns: cores(0.4) });
    drives = [drive('0 C:', 41, 12, 520 * MB), drive('1 D:', 22, 14, 240 * MB)];
    load = { busyPct: 78, free: 0.44 };
  }
  const time = WATCHED_MS * 10_000;
  const before = drives.map(({ name }) => ({ name, idle: 4e12, clock: 1.3e17, waited100ns: 9e11, requests: 1000, bytes: 5e12 }));
  const after = drives.map(({ name, busyPct, answerMs, bytes }) => ({
    name, idle: 4e12 + time * (1 - busyPct / 100), clock: 1.3e17 + time, waited100ns: 9e11 + 5000 * answerMs * 10_000, requests: 6000, bytes: 5e12 + bytes,
  }));
  const [c] = pc.disks;
  return hideOwnPid({
    checkedAt: new Date(NOW).toISOString(),
    ...judgePc({
      seconds: 30,
      load: {
        busyPct: load.busyPct, busyPctPerSecond: Array(30).fill(load.busyPct), freeBytes: load.free * GB,
        totalBytes: pc.ram.usable, threads: pc.cpu.threads, uptimeSeconds: pc.uptimeSeconds,
      },
      windows: {
        elapsedMs: WATCHED_MS,
        programs: all,
        before: { atMs: 200, pagesRead: 1000, speed: 5e9, speedBase: 5e7, deviceTime: 1e9, drives: before },
        after: { atMs: 200 + WATCHED_MS, pagesRead: 1000 + (id === 'trouble' ? 1450 : 20) * 30, speed: 5e9 + 104_000, speedBase: 5e7 + 1000, deviceTime: 1e9 + 0.3 * WATCHED_MS * 100, drives: after },
        graphics: { elapsedMs: WATCHED_MS, engines: [{ name: 'pid_3200_luid_0_eng_3D', used100ns: WATCHED_MS * 100 * 9 }] },
        windowsDrive: { letter: 'C:', totalBytes: c.total, freeBytes: c.free },
        drives: pc.storage.map((d, i) => ({ number: String(i), name: d.model, mediaType: d.mediaType === 'HDD' ? 3 : 4, healthStatus: d.healthStatus === 'Healthy' ? 0 : 1 })),
        powerPlan: '381b4222-f694-41f0-9685-ff5bb260df2e',
        restart: { rebootPending: pc.rebootPending },
      },
    }),
  });
}

// ---------------------------------------------------------------- hardware

function makeProfile(pc) {
  const { gpu } = pc;
  return {
    hostname: pc.hostname, platform: 'win32', arch: 'x64', isAdmin: pc.isAdmin, osCaption: pc.osCaption,
    osVersion: `10.0.${pc.build}`, osBuild: String(pc.build), cpuName: pc.cpu.name, cpuCores: pc.cpu.cores,
    cpuThreads: pc.cpu.threads, cpuMaxMhz: pc.cpu.maxClockMhz, totalRamBytes: pc.ram.total,
    boardManufacturer: pc.board.manufacturer, boardProduct: pc.board.product, biosVersion: pc.board.biosVersion,
    biosDate: pc.board.biosDate, hasBattery: pc.batteries.length > 0,
    gpus: [{ name: gpu.name, driverVersion: gpu.driverVersion, driverDate: gpu.driverDate, vramBytes: gpu.vramBytes, vendor: gpu.vendor }],
  };
}

function makeHardware(pc) {
  const slots = pc.ram.sticks === 2 ? [['DIMM_A2', 'BANK 1'], ['DIMM_B2', 'BANK 3']] : [['ChannelA-DIMM0', 'BANK 0']];
  return {
    scannedAt: new Date(NOW).toISOString(),
    isAdmin: pc.isAdmin,
    error: null,
    cpu: pc.cpu,
    motherboard: {
      ...pc.board, secureBoot: pc.secureBoot, tpmPresent: pc.tpm === null ? null : true, tpmReady: pc.tpm,
    },
    os: { caption: pc.osCaption, version: `10.0.${pc.build}`, build: String(pc.build), architecture: '64-bit', installDate: dayOf(pc.installDate) },
    gpus: [pc.gpu],
    memory: {
      totalInstalledBytes: pc.ram.total,
      usableBytes: pc.ram.usable,
      modules: slots.map(([slot, bank]) => ({
        slot, bank, manufacturer: pc.ram.maker, partNumber: pc.ram.part, capacityBytes: pc.ram.total / pc.ram.sticks,
        speedMhz: pc.ram.speed, typeLabel: pc.ram.type, formFactorLabel: pc.ram.form,
      })),
    },
    storage: pc.storage.map(({ raw, operationalStatus = 'OK', ...drive }, i) => ({
      deviceId: String(i), ...drive, operationalStatus,
      smart: normalizeStorageSmart(raw, { isAdmin: pc.isAdmin, error: raw ? null : 'Access denied' }),
    })),
    batteries: normalizeBatteryHealth(pc.batteries),
    network: pc.network,
  };
}

// ---------------------------------------------------------------- security

function makeSecurity(pc) {
  const { defender: d } = pc;
  const fixesAt = ago(pc.fixesDays * DAY);
  const checkup = buildSecurityCheckup(
    {
      windows: { build: pc.build, revision: pc.revision, edition: pc.edition, release: pc.release, extended: null, lastFixesAt: fixesAt },
      defender: {
        antivirusEnabled: true, realTimeProtectionEnabled: d.rt, isTamperProtected: d.tamper,
        signatureAgeDays: d.sigDays, quickScanAgeDays: d.quickDays, signatureLastUpdated: ago(d.sigDays * DAY + 3 * HOUR),
      },
      avProducts: [{ displayName: 'Windows Defender', productState: d.rt ? 397568 : 393472 }],
      firewall: ['Domain', 'Private', 'Public'].map((name) => ({ name, enabled: true })),
      firewallProducts: [],
      bitlocker: { driveLetter: 'C:', shellCode: pc.encryptionCode },
      hardwareSecurity: { secureBoot: pc.secureBoot, tpmReady: pc.tpm, memoryIntegrity: pc.memoryIntegrity, tpmSpecVersion: pc.tpm ? '2.0, 0, 1.38' : null },
      uac: { enableLua: 1, consentPromptBehaviorAdmin: 5 },
      remoteAccess: { fDenyTSConnections: 1, smb1Enabled: false },
    },
    { isAdmin: pc.isAdmin }
  );
  const written = new Date(fixesAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  return JSON.parse(JSON.stringify(checkup).replaceAll(`installed on ${written}`, `installed on ${dateMark(fixesAt)}`));
}

function makeThreats(id, pc) {
  const { defender: d } = pc;
  // name | severity | status | action | days ago | file | process
  const found = {
    typical: `
PUA:Win32/InstallCore|1|3|2|3.2|file:_C:\\Users\\Alex\\Downloads\\free-pdf-setup.exe|chrome.exe
Trojan:HTML/Phish!pz|5|4|3|11.4|containerfile:_C:\\Users\\Alex\\Downloads\\invoice_8841.zip|OUTLOOK.EXE
HackTool:Win32/Keygen|4|5|6|26.1|file:_D:\\Old Stuff\\keygen.exe|explorer.exe
Adware:Win32/OpenCandy|2|3|2|48.7|file:_C:\\Users\\Alex\\AppData\\Local\\Temp\\oc_setup.exe|Unknown
Trojan:Script/Wacatac.B!ml|5|6|10|63.0|cmdline:_C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe -enc JABzAD0A|powershell.exe`,
    healthy: `
PUA:Win32/Presenoker|1|3|2|74.5|file:_C:\\Users\\Alex\\Downloads\\driver-booster.exe|msedge.exe`,
    trouble: `
Trojan:Win32/Wacatac.H!ml|5|1|2|1.3|file:_C:\\Users\\Alex\\AppData\\Roaming\\VideoConverterPro\\updater.dll|VideoConverterPro.exe
PUA:Win32/Vigua.A|2|1|9|4.8|file:_C:\\Users\\Alex\\Downloads\\VideoConverterPro_setup.exe|chrome.exe
Adware:Win32/BrowserAssistant|2|3|2|19.2|file:_C:\\Users\\Alex\\AppData\\Local\\BrowserAssistant\\ba.exe|Unknown
Trojan:HTML/Phish!pz|5|3|2|33.7|file:_C:\\Users\\Alex\\Downloads\\parcel-tracking.html|chrome.exe
HackTool:Win32/AutoKMS|4|5|6|120.4|file:_C:\\Windows\\KMSAuto\\KMSAuto.exe|Unknown
PUA:Win32/InstallCore|1|106|2|141.0|file:_C:\\Users\\Alex\\Downloads\\codec-pack.exe|chrome.exe
Trojan:Script/Phonzy.A!ml|5|6|10|168.9|file:_C:\\Users\\Alex\\Downloads\\update.js|wscript.exe`,
  }[id];
  const list = rows(found).map(([threatName, severity, statusId, action, days, resource, processName], i) => ({
    detectionId: `{5E0D${i}A41-3C2B-4F6E-9D10-0A1B2C3D4E5F}`, threatId: 2147500000 + i, threatName, severityId: Number(severity),
    statusId: Number(statusId), cleaningActionId: Number(action), actionSuccess: true,
    initialDetectionTime: ago(days * DAY), remediationTime: ago(days * DAY - 2 * MIN), processName, resources: [resource],
  }));
  return normalizeThreatHistory({
    defenderAvailable: true, historyReadable: true,
    status: {
      antivirusEnabled: true, realTimeProtectionEnabled: d.rt, signatureVersion: d.sigDays > 7 ? '1.441.88.0' : '1.443.512.0',
      signatureAgeDays: d.sigDays, signatureLastUpdated: ago(d.sigDays * DAY + 3 * HOUR), quickScanEndTime: ago(d.quickDays * DAY + HOUR),
      quickScanAgeDays: d.quickDays, fullScanEndTime: ago(d.fullDays * DAY), fullScanAgeDays: d.fullDays,
    },
    threats: [], detections: list,
  });
}

// app name | file | maker | installed | public | on | protocols
const FIREWALL_APPS = `
Google Chrome|C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe|Google LLC|y|n|y|UDP
Microsoft Edge|C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe|Microsoft Corporation|y|n|y|UDP
Discord|C:\\Users\\Alex\\AppData\\Local\\Discord\\app-1.0.9218\\Discord.exe|Discord Inc.|y|y|y|TCP UDP
Spotify Music|C:\\Users\\Alex\\AppData\\Roaming\\Spotify\\Spotify.exe|Spotify AB|y|y|y|TCP UDP
Steam|C:\\Program Files (x86)\\Steam\\steam.exe|Valve Corporation|y|n|y|TCP UDP
Steam Web Helper|C:\\Program Files (x86)\\Steam\\bin\\cef\\cef.win7x64\\steamwebhelper.exe|Valve Corporation|y|n|y|TCP UDP
Counter-Strike 2|D:\\SteamLibrary\\steamapps\\common\\Counter-Strike Global Offensive\\game\\bin\\win64\\cs2.exe|Valve Corporation|y|n|y|TCP UDP
Baldur's Gate 3|D:\\SteamLibrary\\steamapps\\common\\Baldurs Gate 3\\bin\\bg3.exe|Larian Studios|y|n|y|TCP UDP
Rocket League|D:\\Epic\\rocketleague\\Binaries\\Win64\\RocketLeague.exe|Psyonix LLC|y|y|y|TCP UDP
Valorant|D:\\Riot Games\\VALORANT\\live\\ShooterGame\\Binaries\\Win64\\VALORANT-Win64-Shipping.exe|Riot Games, Inc.|n|y|y|TCP UDP
Among Us|D:\\SteamLibrary\\steamapps\\common\\Among Us\\Among Us.exe|Innersloth|n|n|y|TCP UDP
Epic Games Launcher|C:\\Program Files (x86)\\Epic Games\\Launcher\\Portal\\Binaries\\Win64\\EpicGamesLauncher.exe|Epic Games, Inc.|y|n|y|TCP UDP
OBS Studio|C:\\Program Files\\obs-studio\\bin\\64bit\\obs64.exe|OBS Project|y|n|n|TCP
VLC media player|C:\\Program Files\\VideoLAN\\VLC\\vlc.exe|VideoLAN|y|n|y|TCP UDP
qBittorrent|C:\\Program Files\\qBittorrent\\qbittorrent.exe|The qBittorrent project|n|y|y|TCP UDP
Node.js JavaScript Runtime|C:\\Program Files\\nodejs\\node.exe|Node.js|y|y|y|TCP UDP
Python|C:\\Users\\Alex\\AppData\\Local\\Programs\\Python\\Python312\\python.exe|Python Software Foundation|y|n|n|TCP UDP
Logitech G HUB Agent|C:\\Program Files\\LGHUB\\lghub_agent.exe|Logitech, Inc.|y|n|y|TCP
Zoom Meetings|C:\\Users\\Alex\\AppData\\Roaming\\Zoom\\bin\\Zoom.exe|Zoom Communications, Inc.|n|y|n|TCP UDP
Plex Media Server|C:\\Program Files\\Plex\\Plex Media Server\\Plex Media Server.exe|Plex, Inc.|y|n|y|TCP UDP
HP Smart Print|C:\\Program Files\\HP\\HP Smart\\HPSmart.exe|HP Inc.|y|n|y|UDP
Sonos|C:\\Program Files (x86)\\Sonos\\Sonos.exe|Sonos, Inc.|n|n|n|TCP UDP`;
const FIREWALL_WINDOWS = `
CoreNet-DHCP-In|Core Networking - Dynamic Host Configuration Protocol (DHCP-In)|svchost.exe|UDP|68
CoreNet-DHCPV6-In|Core Networking - Dynamic Host Configuration Protocol for IPv6 (DHCPV6-In)|svchost.exe|UDP|546
CoreNet-Teredo-In|Core Networking - Teredo (UDP-In)|svchost.exe|UDP|Teredo
CoreNet-IPHTTPS-In|Core Networking - IPHTTPS (TCP-In)|System|TCP|IPHTTPSIn
FPS-SMB-In-TCP|File and Printer Sharing (SMB-In)|System|TCP|445
FPS-SpoolSvc-In-TCP|File and Printer Sharing (Spooler Service - RPC)|spoolsv.exe|TCP|RPC
MDNS-In-UDP-Private|mDNS (UDP-In)|svchost.exe|UDP|5353
DeliveryOptimization-TCP-In|Delivery Optimization (TCP-In)|svchost.exe|TCP|7680
DeliveryOptimization-UDP-In|Delivery Optimization (UDP-In)|svchost.exe|UDP|7680
CastToDevice-SSDP-In|Cast to Device SSDP Discovery (UDP-In)|svchost.exe|UDP|PlayToDiscovery
PlayTo-In-TCP|Cast to Device streaming server (HTTP-Streaming-In)|System|TCP|10246
RemoteDesktop-UserMode-In-TCP|Remote Desktop - User Mode (TCP-In)|svchost.exe|TCP|3389
WFDPRINT-SPOOL-In|Wi-Fi Direct Spooler Use (In)|spoolsv.exe|TCP|Any
RemoteTask-In-TCP|Remote Scheduled Tasks Management (RPC)|svchost.exe|TCP|RPC
WINRM-HTTP-In-TCP|Windows Remote Management (HTTP-In)|System|TCP|5985
NetworkDiscovery-LLMNR-In|Network Discovery (LLMNR-UDP-In)|svchost.exe|UDP|5355
NetworkDiscovery-SSDP-In|Network Discovery (SSDP-In)|svchost.exe|UDP|1900
NetworkDiscovery-WSD-In|Network Discovery (WSD-In)|svchost.exe|UDP|3702
WirelessDisplay-In-TCP|Wireless Display (TCP-In)|WUDFHost.exe|TCP|Any
AllJoyn-Router-In-TCP|AllJoyn Router (TCP-In)|svchost.exe|TCP|9955`;

function makeFirewall(id, pc) {
  const random = seeded(pc.seed + 1);
  const user = rows(FIREWALL_APPS)
    .filter((_, i) => id !== 'healthy' || ![6, 7, 8, 9, 10].includes(i))
    .flatMap(([displayName, program, publisher, installed, isPublic, on, protocols]) =>
      protocols.split(' ').map((protocol) => {
        const guid = Array.from({ length: 12 }, () => Math.floor(random() * 16).toString(16).toUpperCase()).join('');
        return {
          name: `${protocol} Query User{${guid.slice(0, 8)}-4C1E-4B7A-9F02-${guid}}${program.toLowerCase()}`,
          displayName, program, resolvedPath: program, publisher, fileDescription: displayName, enabled: on === 'y',
          profile: isPublic === 'y' ? 'Private, Public' : 'Private', protocol, localPort: 'Any',
          // A healthy PC has no leftovers
          targetExists: installed === 'y' || id === 'healthy',
        };
      })
    );
  if (id === 'trouble') {
    user.push(...['TCP', 'UDP'].map((protocol) => ({
      name: `${protocol} Query User{7B1C22D0-55AE-4C1E-8D0F-1A2B3C4D5E6F}videoconverterpro`, displayName: 'Video Converter Pro',
      program: `${HOME}\\AppData\\Roaming\\VideoConverterPro\\VideoConverterPro.exe`, resolvedPath: `${HOME}\\AppData\\Roaming\\VideoConverterPro\\VideoConverterPro.exe`,
      publisher: null, enabled: true, profile: 'Any', protocol, localPort: 'Any', targetExists: true,
    })));
  }
  const windows = rows(FIREWALL_WINDOWS).map(([name, displayName, file, protocol, localPort]) => ({
    name, displayName, program: file === 'System' ? 'System' : `%SystemRoot%\\System32\\${file}`,
    resolvedPath: file === 'System' ? null : `C:\\Windows\\System32\\${file}`, group: '@FirewallAPI.dll,-25000',
    publisher: 'Microsoft Corporation', enabled: !/WINRM|RemoteDesktop|RemoteTask/.test(name), profile: 'Private', protocol, localPort, targetExists: true,
  }));
  const raw = [...user, ...windows];
  const snapshot = normalizeFirewallAppRules(raw, { isAdmin: pc.isAdmin });
  // What the server says about each rule once it has been turned on or off
  const words = (enabled) =>
    Object.fromEntries(
      normalizeFirewallAppRules(user.map((r) => ({ ...r, enabled }))).rules.map((r) => [
        r.name, { risk: r.risk, riskLabel: r.riskLabel, riskReason: r.riskReason },
      ])
    );
  return { snapshot, on: words(true), off: words(false) };
}

function makeExclusions(id, pc) {
  const lists = {
    typical: {
      paths: ['D:\\SteamLibrary', 'C:\\Users\\Alex\\source\\repos', 'C:\\Users\\Alex\\AppData\\Local\\Temp', 'D:\\Epic'],
      extensions: ['.vhdx'], processes: ['obs64.exe', 'node.exe'], ips: ['192.168.1.40'],
    },
    healthy: {},
    trouble: {
      paths: ['C:\\Users\\Alex\\AppData\\Roaming\\VideoConverterPro', 'C:\\Windows\\KMSAuto', 'D:\\', 'C:\\Users\\Alex\\Downloads'],
      extensions: ['.exe', '.dll', '.iso'], processes: ['powershell.exe', 'VideoConverterPro.exe'], ips: [],
    },
  }[id];
  return normalizeDefenderExclusions(
    { ...lists, accessDenied: !pc.isAdmin, realTimeProtectionEnabled: pc.defender.rt },
    { isAdmin: pc.isAdmin }
  );
}

function makePrivacy(id, pc) {
  const fileTime = (hours) => String((BigInt(Math.round(NOW - hours * HOUR)) + 11644473600000n) * 10000n);
  // sensor | app (Store apps have no path) | hours since the start, or - | minutes used, or "now" | permission
  const log = `
microphone|C:#Users#Alex#AppData#Local#Discord#app-1.0.9218#Discord.exe|1.4|now|
camera|MSTeams_8wekyb3d8bbwe|26|42|Allow
microphone|MSTeams_8wekyb3d8bbwe|26|42|Allow
camera|Microsoft.WindowsCamera_8wekyb3d8bbwe|74|3|Allow
location|Microsoft.BingWeather_8wekyb3d8bbwe|5|0.2|Allow
location|microsoft.windowscommunicationsapps_8wekyb3d8bbwe|210|0.1|Deny
location|Microsoft.WindowsMaps_8wekyb3d8bbwe|460|6|Allow
camera|C:#Program Files#obs-studio#bin#64bit#obs64.exe|51|95|
microphone|C:#Program Files#obs-studio#bin#64bit#obs64.exe|51|95|
camera|C:#Program Files#Google#Chrome#Application#chrome.exe|120|31|
microphone|C:#Program Files#Google#Chrome#Application#chrome.exe|98|31|
location|C:#Program Files#Google#Chrome#Application#chrome.exe|330|0.5|
microphone|C:#Users#Alex#AppData#Roaming#Spotify#Spotify.exe|700|1|
microphone|C:#Program Files (x86)#Steam#steam.exe|172|64|
camera|C:#Users#Alex#AppData#Roaming#Zoom#bin#Zoom.exe|1390|58|
microphone|C:#Users#Alex#AppData#Roaming#Zoom#bin#Zoom.exe|1390|58|
microphone|Microsoft.WindowsSoundRecorder_8wekyb3d8bbwe|812|2|Allow
microphone|Microsoft.XboxGamingOverlay_8wekyb3d8bbwe|-|0|Allow
microphone|Microsoft.549981C3F5F10_8wekyb3d8bbwe|-|0|Deny
camera|Microsoft.Windows.Photos_8wekyb3d8bbwe|-|0|Prompt
camera|5319275A.WhatsAppDesktop_cv1g1gvanyjgm|240|12|Allow
microphone|5319275A.WhatsAppDesktop_cv1g1gvanyjgm|236|4|Allow
location|Microsoft.WindowsStore_8wekyb3d8bbwe|-|0|Deny
location|Microsoft.WindowsAlarms_8wekyb3d8bbwe|64|0.1|Allow
location|C:#Program Files (x86)#Microsoft#Edge#Application#msedge.exe|402|0.4|
microphone|C:#Program Files (x86)#Microsoft#Edge#Application#msedge.exe|655|9|
${id === 'trouble' ? `camera|C:#Users#Alex#AppData#Roaming#VideoConverterPro#VideoConverterPro.exe|9|2|
microphone|C:#Users#Alex#AppData#Roaming#VideoConverterPro#VideoConverterPro.exe|2.5|now|` : ''}`;
  const caps = { webcam: [], microphone: [], location: [] };
  for (const [sensor, rawName, hours, minutes, permission] of rows(log)) {
    const used = hours !== '-';
    caps[sensor === 'camera' ? 'webcam' : sensor].push({
      rawName, isPackaged: !rawName.includes('#'), permission: permission || null,
      lastUsedStart: used ? fileTime(Number(hours)) : '0',
      lastUsedStop: !used || minutes === 'now' ? '0' : fileTime(Number(hours) - Number(minutes) / 60),
    });
  }
  const running = id === 'healthy' ? ['msedge'] : ['discord', 'chrome', 'videoconverterpro'];
  const cap = (apps) => ({ userMaster: 'Allow', systemMaster: 'Allow', desktopMaster: 'Allow', apps });
  return normalizePrivacyLog({
    runningProcesses: running,
    capabilities: { webcam: cap(caps.webcam), microphone: cap(caps.microphone), location: { ...cap(caps.location), desktopMaster: pc.isAdmin ? 'Allow' : 'Deny' } },
  }, { nowMs: NOW });
}

// ---------------------------------------------------------------- diagnostics

function makeCrashes(id) {
  let record = 48210;
  const at = (days) => ago(days * DAY);
  const crash = (days, file, module, code) => ({
    logName: 'Application', eventId: 1000, provider: 'Application Error', timestamp: at(days), recordId: (record -= 37),
    properties: [file, '1.0.0.0', '65a1b2c3', module, '10.0.26100.1', '5f3c1a22', code],
    message: `Faulting application name: ${file}, version: 1.0.0.0\nFaulting module name: ${module}, version: 10.0.26100.1\nException code: ${code}\nFault offset: 0x000000000003ff6c\nFaulting process id: 0x2f1c`,
  });
  const hang = (days, file) => ({
    logName: 'Application', eventId: 1002, provider: 'Application Hang', timestamp: at(days), recordId: (record -= 41), properties: [file],
    message: `The program ${file} version 1.0.0.0 stopped interacting with Windows and was closed. To see if more information about the problem is available, check the problem history in the Security and Maintenance control panel.`,
  });
  const display = (days) => ({
    logName: 'System', eventId: 4101, provider: 'Display', timestamp: at(days), recordId: (record -= 29), properties: ['nvlddmkm'],
    message: 'Display driver nvlddmkm stopped responding and has successfully recovered.',
  });
  const disk = (days, eventId) => ({
    logName: 'System', eventId, provider: eventId === 7 ? 'disk' : 'storahci', timestamp: at(days), recordId: (record -= 23), properties: ['\\Device\\Harddisk1\\DR1'],
    message: eventId === 7 ? 'The device, \\Device\\Harddisk1\\DR1, has a bad block.' : 'The IO operation at logical block address 0x2f81a40 for Disk 1 (PDO name: \\Device\\00000034) was retried.',
  });
  const blueScreen = (days, code, dec, name) => [
    { logName: 'System', eventId: 1001, provider: 'Microsoft-Windows-WER-SystemErrorReporting', timestamp: at(days - 0.0009), recordId: (record -= 3), properties: [`${code} (0x0000000000000000, 0x0000000000000002, 0x0000000000000008, 0xfffff80712ab34cd)`, 'C:\\WINDOWS\\Minidump\\' + name],
      message: `The computer has rebooted from a bugcheck. The bugcheck was: ${code} (0x0000000000000000, 0x0000000000000002, 0x0000000000000008, 0xfffff80712ab34cd). A dump was saved in: C:\\WINDOWS\\Minidump\\${name}.` },
    { logName: 'System', eventId: 41, provider: 'Microsoft-Windows-Kernel-Power', timestamp: at(days), recordId: (record -= 3), properties: [String(dec)],
      message: 'The system has rebooted without cleanly shutting down first. This error could be caused if the system stopped responding, crashed, or lost power unexpectedly.' },
    { logName: 'System', eventId: 6008, provider: 'EventLog', timestamp: at(days - 0.0003), recordId: (record -= 3), properties: [],
      message: `The previous system shutdown on ${dateMark(at(days + 0.001))} was unexpected.` },
  ];
  const events = {
    typical: [
      crash(1.7, 'cs2.exe', 'nvwgf2umx.dll', '0xc0000005'), hang(3.4, 'EpicGamesLauncher.exe'), crash(5.1, 'Discord.exe', 'ntdll.dll', '0xc0000374'),
      crash(9.8, 'cs2.exe', 'nvwgf2umx.dll', '0xc0000005'), display(12.2), hang(16.5, 'explorer.exe'), crash(21.3, 'obs64.exe', 'obs-browser.dll', '0xc0000005'), crash(27.6, 'Code.exe', 'Code.exe', '0xe0000008'),
    ],
    healthy: [crash(19.4, 'olk.exe', 'KERNELBASE.dll', '0xe0434352')],
    trouble: [
      ...blueScreen(1.33, '0x0000009f', 159, '122326-9812-01.dmp'), ...blueScreen(4.6, '0x00000124', 292, '122026-11203-01.dmp'),
      ...blueScreen(13.9, '0x0000009f', 159, '121126-8921-01.dmp'),
      crash(0.6, 'VideoConverterPro.exe', 'VideoConverterPro.exe', '0xc0000005'), crash(1.1, 'VideoConverterPro.exe', 'avcodec-58.dll', '0xc0000005'),
      disk(0.9, 7), disk(1.9, 153), disk(2.2, 153), disk(3.8, 7), hang(2.7, 'chrome.exe'), crash(3.1, 'javaw.exe', 'nvoglv64.dll', '0xc0000005'), display(5.2),
      hang(6.3, 'explorer.exe'), crash(8.4, 'VideoConverterPro.exe', 'ntdll.dll', '0xc0000374'), disk(10.1, 153), disk(11.8, 7), crash(15.2, 'steam.exe', 'steamclient.dll', '0xc0000005'), display(18.3), hang(22.9, 'chrome.exe'), crash(28.0, 'AnyDesk.exe', 'AnyDesk.exe', '0xc0000409'),
    ],
  }[id];
  const dumps = id === 'trouble'
    ? [['122326-9812-01.dmp', 1.33, 1.4], ['122026-11203-01.dmp', 4.6, 2.1], ['121126-8921-01.dmp', 13.9, 1.3]].map(([name, days, mb]) => ({ name, days, modifiedAt: at(days), sizeBytes: Math.round(mb * MB) }))
    : [];
  return Object.fromEntries([1, 7, 14, 30].map((days) => [
    days,
    {
      ok: true, scannedAt: new Date(NOW).toISOString(),
      ...normalizeReliabilitySnapshot(events.filter((e) => Date.parse(e.timestamp) > NOW - days * DAY), {
        days, minidumps: dumps.filter((d) => d.days < days), minidumpsReadable: true,
      }),
    },
  ]));
}

function makeSockets(id, pc, programs) {
  const random = seeded(pc.seed + 2);
  const lan = id === 'healthy' ? '192.168.0.23' : '192.168.1.24';
  const processes = {};
  const add = (pid, name, exe, company) => (processes[pid] = { name, path: exe, company });
  add(1204, 'svchost', 'C:\\Windows\\System32\\svchost.exe', 'Microsoft Corporation');
  add(1532, 'svchost', 'C:\\Windows\\System32\\svchost.exe', 'Microsoft Corporation');
  add(2388, 'spoolsv', 'C:\\Windows\\System32\\spoolsv.exe', 'Microsoft Corporation');
  add(876, 'lsass', 'C:\\Windows\\System32\\lsass.exe', 'Microsoft Corporation');
  add(OWN_PID, 'node', 'C:\\Program Files\\DGC_RigPulse\\runtime\\node.exe', 'Node.js');
  const tcp = [[135, 1204], [445, 4], [139, 4], [5040, 1532], [7680, 1532], [49664, 876], [49665, 2388]].map(([localPort, pid]) => ({ localAddress: localPort === 139 ? lan : '0.0.0.0', localPort, pid, state: 'Listen' }));
  tcp.push({ localAddress: '127.0.0.1', localPort: 4780, pid: OWN_PID, state: 'Listen' });
  const udp = [[1900, 1204], [5353, 1532], [5355, 1532], [3702, 1204], [500, 1532], [4500, 1532]].map(([localPort, pid]) => ({ localAddress: '0.0.0.0', localPort, pid }));
  const hosts = ['142.250.187.206', '162.159.135.234', '104.18.32.47', '35.186.224.25', '52.113.194.132', '20.189.173.12', '23.59.250.88', '151.101.1.140', '140.82.121.6', '155.133.248.39', '2a00:1450:4009:81f::200e', '13.107.42.14'];
  const talkers = programs.filter((p) => p.open && !/Notepad|7zFM|WINWORD|CCleaner|vgtray/.test(p.name));
  const listeners = { Discord: [6463], Spotify: [57621], steamwebhelper: [27036], Code: [5173, 3000], lghub: [9010, 9080], obs64: [4455], AnyDesk: [7070], Dropbox: [17500], javaw: [25565], 'tailscale-ipn': [41112], chrome: [9222] };
  let port = 50112;
  talkers.forEach((p) => {
    const name = p.name.replace(/\.exe$/, '');
    add(p.pid, name, `C:\\Program Files\\${p.title ?? name}\\${p.name}`, /CN="(.+)"/.exec(p.signerSubject ?? '')?.[1] ?? null);
    for (const localPort of listeners[name] ?? []) tcp.push({ localAddress: ['Spotify', 'steamwebhelper', 'AnyDesk', 'Dropbox', 'javaw'].includes(name) ? '0.0.0.0' : '127.0.0.1', localPort, pid: p.pid, state: 'Listen' });
  });
  const wanted = id === 'healthy' ? 64 : 84;
  for (let i = 0; tcp.length + udp.length < wanted; i += 1) {
    const p = talkers[Math.floor(random() ** 1.6 * talkers.length)];
    port += 1 + Math.floor(random() * 9);
    if (i % 7 === 5) udp.push({ localAddress: i % 2 ? '0.0.0.0' : lan, localPort: port, pid: p.pid });
    else if (i % 11 === 4) tcp.push({ localAddress: lan, localPort: port, remoteAddress: '192.168.1.40', remotePort: 8009, pid: p.pid, state: 'Established' });
    else if (i % 9 === 3) tcp.push({ localAddress: '127.0.0.1', localPort: port, remoteAddress: '127.0.0.1', remotePort: port + 1, pid: p.pid, state: 'Established' });
    else tcp.push({ localAddress: lan, localPort: port, remoteAddress: hosts[Math.floor(random() * hosts.length)], remotePort: random() > 0.12 ? 443 : 80, pid: p.pid, state: random() > 0.18 ? 'Established' : random() > 0.5 ? 'TimeWait' : 'CloseWait' });
  }
  return { ok: true, scannedAt: new Date(NOW).toISOString(), isAdmin: pc.isAdmin, unreadable: [], ...normalizeActiveSocketsSnapshot(tcp, udp, processes) };
}

function makeNetwork(id, pc) {
  const lan = id === 'healthy' ? '192.168.0' : '192.168.1';
  return {
    ok: true, scannedAt: new Date(NOW).toISOString(), isAdmin: pc.isAdmin, adaptersReadable: true,
    adapters: [
      { interfaceIndex: 12, name: pc.adapter.name, description: pc.adapter.description, status: 'Up', linkSpeed: pc.adapter.linkSpeed, ipv4: `${lan}.${id === 'healthy' ? 23 : 24}`, ipv6: 'fe80::5c1d:9a2e:41b7:c03f', gateway: `${lan}.1`, dnsServers: id === 'trouble' ? [`${lan}.1`] : ['1.1.1.1', '1.0.0.1'], dhcpEnabled: true },
      ...(id === 'typical' ? [{ interfaceIndex: 31, name: 'vEthernet (WSL)', description: 'Hyper-V Virtual Ethernet Adapter', status: 'Up', linkSpeed: '10 Gbps', ipv4: '172.29.96.1', ipv6: null, gateway: null, dnsServers: [], dhcpEnabled: false }] : []),
    ],
    tcp: { autoTuningLevel: 'Normal', congestionProvider: id === 'trouble' ? 'CUBIC' : 'CUBIC', ecnCapability: 'Disabled', timestamps: 'Allowed', scalingHeuristics: 'Disabled', initialRtoMs: 1000 },
    dnsCacheCount: { typical: 164, healthy: 92, trouble: 311 }[id],
    actions: NETWORK_ACTIONS.map(({ exe: _e, args: _a, timeoutMs: _t, ...meta }) => meta),
  };
}

// ---------------------------------------------------------------- drivers and apps

// class | device | maker | provider | version | days old, or i for one that comes with Windows
const DRIVERS = `
NET|Bluetooth Device (Personal Area Network)|Microsoft|Microsoft|10.0.26100.1|i
MEDIA|Logitech G PRO X Gaming Headset|Logitech|Logitech|2.0.0.12|511
MEDIA|Realtek High Definition Audio|Realtek|Realtek Semiconductor Corp.|6.0.9709.1|602
BLUETOOTH|Microsoft Bluetooth Enumerator|Microsoft|Microsoft|10.0.26100.3624|i
BLUETOOTH|Microsoft Bluetooth LE Enumerator|Microsoft|Microsoft|10.0.26100.3624|i
AUDIOENDPOINT|Speakers (Realtek High Definition Audio)|Microsoft|Microsoft|10.0.26100.1|i
AUDIOENDPOINT|Headset Earphone (G PRO X Gaming Headset)|Microsoft|Microsoft|10.0.26100.1|i
AUDIOENDPOINT|Microphone (G PRO X Gaming Headset)|Microsoft|Microsoft|10.0.26100.1|i
SCSIADAPTER|Microsoft Storage Spaces Controller|Microsoft|Microsoft|10.0.26100.5074|i
SCSIADAPTER|Standard NVM Express Controller|Standard NVM Express Controller|Microsoft|10.0.26100.5074|i
USB|USB Composite Device|(Standard USB Host Controller)|Microsoft|10.0.26100.4202|i
USB|USB Root Hub (USB 3.0)|(Standard USB HUBs)|Microsoft|10.0.26100.4202|i
USB|Generic USB Hub|(Standard USB HUBs)|Microsoft|10.0.26100.4202|i
USB|USB Mass Storage Device|Compatible USB storage device|Microsoft|10.0.26100.4202|i
HIDCLASS|USB Input Device|(Standard system devices)|Microsoft|10.0.26100.1150|i
HIDCLASS|HID-compliant consumer control device|Microsoft|Microsoft|10.0.26100.1150|i
HIDCLASS|HID-compliant system controller|(Standard system devices)|Microsoft|10.0.26100.1150|i
HIDCLASS|HID-compliant vendor-defined device|(Standard system devices)|Microsoft|10.0.26100.1150|i
HIDCLASS|Logitech G HUB Virtual Bus Enumerator|Logitech|Logitech|2025.4.0.1|248
HIDCLASS|Xbox 360 Controller for Windows|Microsoft|Microsoft|10.0.26100.1|i
SYSTEM|High Definition Audio Controller|Microsoft|Microsoft|10.0.26100.1|i
SYSTEM|High precision event timer|(Standard system devices)|Microsoft|10.0.26100.1|i
SYSTEM|System timer|(Standard system devices)|Microsoft|10.0.26100.1|i
SYSTEM|System CMOS/real time clock|(Standard system devices)|Microsoft|10.0.26100.1|i
SYSTEM|Programmable interrupt controller|(Standard system devices)|Microsoft|10.0.26100.1|i
SYSTEM|Microsoft ACPI-Compliant System|Microsoft|Microsoft|10.0.26100.1|i
SYSTEM|Microsoft System Management BIOS Driver|(Standard system devices)|Microsoft|10.0.26100.1|i
SYSTEM|Microsoft UEFI-Compliant System|Microsoft|Microsoft|10.0.26100.1|i
SYSTEM|Microsoft Virtual Drive Enumerator|Microsoft|Microsoft|10.0.26100.1|i
SYSTEM|Microsoft Hyper-V Virtualization Infrastructure Driver|Microsoft|Microsoft|10.0.26100.1|i
SYSTEM|Composite Bus Enumerator|Microsoft|Microsoft|10.0.26100.1|i
SYSTEM|UMBus Root Bus Enumerator|Microsoft|Microsoft|10.0.26100.1|i
SYSTEM|NDIS Virtual Network Adapter Enumerator|Microsoft|Microsoft|10.0.26100.1|i
SYSTEM|Plug and Play Software Device Enumerator|(Standard system devices)|Microsoft|10.0.26100.1|i
SYSTEM|Remote Desktop Device Redirector Bus|Microsoft|Microsoft|10.0.26100.1|i
SYSTEM|Volume Manager|Microsoft|Microsoft|10.0.26100.1|i
SYSTEM|Charge Arbitration Driver|Microsoft|Microsoft|10.0.26100.1|i
SYSTEM|Trusted Platform Module 2.0|(Standard)|Microsoft|10.0.26100.1|i
SYSTEM|PCI Express Root Complex|(Standard system devices)|Microsoft|10.0.26100.3915|i
SYSTEM|PCI standard host CPU bridge|(Standard system devices)|Microsoft|10.0.26100.3915|i
SYSTEM|PCI standard ISA bridge|(Standard system devices)|Microsoft|10.0.26100.3915|i
SYSTEM|PCI-to-PCI Bridge|(Standard system devices)|Microsoft|10.0.26100.3915|i
SYSTEM|Motherboard resources|(Standard system devices)|Microsoft|10.0.26100.1|i
SYSTEM|Direct memory access controller|(Standard system devices)|Microsoft|10.0.26100.1|i
SYSTEM|ACPI Fixed Feature Button|(Standard system devices)|Microsoft|10.0.26100.1|i
SYSTEM|ACPI Power Button|(Standard system devices)|Microsoft|10.0.26100.1|i
SYSTEM|ACPI Processor Aggregator|(Standard system devices)|Microsoft|10.0.26100.1|i
SYSTEM|Microsoft Windows Management Interface for ACPI|Microsoft|Microsoft|10.0.26100.1|i
CAMERA|Logitech BRIO|Microsoft|Microsoft|10.0.26100.1|i
FIRMWARE|System Firmware|Microsoft|Microsoft|10.0.26100.1|i
FIRMWARE|UEFI dbx Update|Microsoft|Microsoft|10.0.26100.1|i`;
const DRIVERS_OF = {
  typical: `
DISPLAY|NVIDIA GeForce RTX 3060|NVIDIA|NVIDIA|32.0.15.8157|52
NET|Realtek PCIe 2.5GbE Family Controller|Realtek|Realtek|10.75.1003.2025|231
NET|Hyper-V Virtual Ethernet Adapter|Microsoft|Microsoft|10.0.26100.1|i
NET|TAP-Windows Adapter V9|TAP-Windows Provider V9|TAP-Windows Provider V9|9.24.7.601|1520
MEDIA|NVIDIA High Definition Audio|NVIDIA|NVIDIA Corporation|1.4.5.6|96
MEDIA|NVIDIA Virtual Audio Device (Wave Extensible) (WDM)|NVIDIA|NVIDIA Corporation|4.65.0.12|402
MEDIA|VB-Audio Virtual Cable|VB-Audio Software|VB-Audio Software|1.0.3.5|3260
AUDIOENDPOINT|27GN800 (NVIDIA High Definition Audio)|Microsoft|Microsoft|10.0.26100.1|i
BLUETOOTH|Intel(R) Wireless Bluetooth(R)|Intel Corporation|Intel Corporation|23.120.0.3|140
DISKDRIVE|Samsung SSD 980 PRO 500GB|(Standard disk drives)|Microsoft|10.0.26100.5074|i
DISKDRIVE|Crucial CT2000MX500SSD1|(Standard disk drives)|Microsoft|10.0.26100.5074|i
SCSIADAPTER|Samsung NVMe Controller|Samsung|Samsung Electronics Co., Ltd|3.3.0.2003|2520
USB|AMD USB 3.10 eXtensible Host Controller - 1.10 (Microsoft)|Generic USB xHCI Host Controller|Microsoft|10.0.26100.4202|i
USB|NVIDIA USB Type-C Port Policy Controller|NVIDIA|NVIDIA|1.50.831.832|720
USB|NVIDIA USB 3.10 eXtensible Host Controller|Generic USB xHCI Host Controller|Microsoft|10.0.26100.4202|i
SYSTEM|AMD PSP 11.0 Device|Advanced Micro Devices Inc.|Advanced Micro Devices Inc.|5.27.0.0|810
SYSTEM|AMD GPIO Controller|Advanced Micro Devices, Inc|Advanced Micro Devices, Inc|2.2.0.134|640
SYSTEM|AMD SMBus|Advanced Micro Devices, Inc|Advanced Micro Devices, Inc|5.12.0.44|905
SYSTEM|AMD PCI|Advanced Micro Devices, Inc|Advanced Micro Devices, Inc|1.0.0.90|905
SYSTEM|ASUS System Control Interface v3|ASUSTeK COMPUTER INC.|ASUSTeK COMPUTER INC.|3.1.41.0|212
PROCESSOR|AMD Ryzen 5 5600X 6-Core Processor|Advanced Micro Devices|Microsoft|10.0.26100.3037|i`,
  healthy: `
DISPLAY|AMD Radeon 780M Graphics|Advanced Micro Devices, Inc.|Advanced Micro Devices, Inc.|32.0.21025.1024|41
NET|AMD RZ616 Wi-Fi 6E 160MHz|MediaTek, Inc.|MediaTek, Inc.|3.5.0.1382|118
MEDIA|AMD High Definition Audio Device|Advanced Micro Devices|Advanced Micro Devices|10.0.1.30|155
MEDIA|AMD Streaming Audio Device|Advanced Micro Devices|Advanced Micro Devices|2.0.0.34|41
BLUETOOTH|RZ616 Bluetooth(R) Adapter|MediaTek, Inc.|MediaTek, Inc.|1.1043.0.505|118
BIOMETRIC|Goodix MOC Fingerprint|Goodix|Goodix|3.12804.0.200|320
CAMERA|Laptop Webcam Module (2nd Gen)|Microsoft|Microsoft|10.0.26100.1|i
DISKDRIVE|WD_BLACK SN850X 1000GB|(Standard disk drives)|Microsoft|10.0.26100.5074|i
FIRMWARE|Framework Laptop BIOS|Framework|Framework|0.0.3.16|160
SYSTEM|AMD PPM Provisioning File Driver|Advanced Micro Devices|Advanced Micro Devices|8.0.0.52|155
SYSTEM|AMD Micro PEP|Advanced Micro Devices, Inc|Advanced Micro Devices, Inc|1.0.44.0|155
SYSTEM|AMD PMF-7040 Series Driver|Advanced Micro Devices|Advanced Micro Devices|24.2.5.0|155
SYSTEM|AMD GPIO Controller|Advanced Micro Devices, Inc|Advanced Micro Devices, Inc|2.2.0.134|155
SYSTEM|Microsoft ACPI-Compliant Control Method Battery|Microsoft|Microsoft|10.0.26100.1|i
SYSTEM|Microsoft AC Adapter|Microsoft|Microsoft|10.0.26100.1|i
PROCESSOR|AMD Ryzen 7 7840U w/ Radeon 780M Graphics|Advanced Micro Devices|Microsoft|10.0.26100.3037|i`,
  trouble: `
DISPLAY|NVIDIA GeForce GTX 1060 3GB|NVIDIA|NVIDIA|31.0.15.3179|946
NET|Intel(R) Ethernet Connection (7) I219-V|Intel|Intel|12.18.9.10|2010
NET|AnchorFree TAP-Windows Adapter V9|TAP-Windows Provider V9|AnchorFree|9.21.1.9|3110
MEDIA|NVIDIA High Definition Audio|NVIDIA|NVIDIA Corporation|1.3.40.14|980
MEDIA|Video Converter Pro Capture|VCP Media|VCP Media|1.0.0.1|1240|unsigned
AUDIOENDPOINT|SAMSUNG (NVIDIA High Definition Audio)|Microsoft|Microsoft|10.0.19041.1|i
DISKDRIVE|KINGSTON SA400S37240G|(Standard disk drives)|Microsoft|10.0.19041.4597|i
DISKDRIVE|ST1000DM010-2EP102|(Standard disk drives)|Microsoft|10.0.19041.4597|i
USB|Intel(R) USB 3.1 eXtensible Host Controller - 1.10 (Microsoft)|Generic USB xHCI Host Controller|Microsoft|10.0.19041.4597|i
SYSTEM|Intel(R) Management Engine Interface #1|Intel|Intel|1914.12.0.1256|2410
SYSTEM|Intel(R) Serial IO GPIO Host Controller - INT3450|Intel Corporation|Intel Corporation|30.100.1816.3|2700
SYSTEM|Intel(R) Thermal Subsystem - A379|INTEL|INTEL|10.1.16.8|2700
SYSTEM|Intel(R) LPC Controller (B360) - A308|INTEL|INTEL|10.1.16.8|2700
PROCESSOR|Intel(R) Core(TM) i5-8400 CPU @ 2.80GHz|Intel|Microsoft|10.0.19041.3636|i`,
};
const PROBLEMS = {
  typical: [['PCI Encryption/Decryption Controller', 'PCI\\VEN_1022&DEV_1486&SUBSYS_14861022&REV_00\\4&1A2B3C4D&0&0144', 28]],
  healthy: [],
  trouble: [
    ['Video Converter Pro Capture', 'ROOT\\MEDIA\\0002', 52],
    ['USB Device Not Recognized', 'USB\\VID_0000&PID_0002\\5&2C3D4E5F&0&7', 43],
  ],
};

function makeDrivers(id, pc) {
  const random = seeded(pc.seed + 3);
  const problems = PROBLEMS[id].map(([deviceName, deviceId, errorCode]) => ({ deviceName, deviceId, errorCode, status: 'Error', ...describeDeviceProblem(errorCode) }));
  // The rest of getDriverInventory needs Windows, so its small judgement is repeated here
  const drivers = rows(DRIVERS_OF[id] + DRIVERS).map(([deviceClass, deviceName, manufacturer, provider, rawVersion, age, flag], i) => {
    const isMicrosoftInbox = age === 'i';
    const version = isMicrosoftInbox && pc.build < 22000 ? rawVersion.replace('26100', '19041') : rawVersion;
    const ageDays = isMicrosoftInbox ? null : Number(age);
    const hasProblem = problems.some((p) => p.deviceName === deviceName);
    const isAging = ageDays !== null && ((deviceClass === 'DISPLAY' && ageDays > 180) || (['NET', 'MEDIA'].includes(deviceClass) && ageDays > 730));
    const date = isMicrosoftInbox ? '2006-06-21' : dayOf(ago(ageDays * DAY));
    return {
      deviceName, deviceClass, manufacturer, provider, version, date,
      infName: isMicrosoftInbox ? `${deviceClass.toLowerCase()}.inf` : `oem${i + 3}.inf`,
      isSigned: flag !== 'unsigned', deviceId: `${deviceClass}\\DEV_${Math.floor(random() * 65535).toString(16).toUpperCase().padStart(4, '0')}\\${i}`,
      ageDays: Math.floor((NOW - Date.parse(date)) / DAY), hasProblem, isMicrosoftInbox,
      health: hasProblem ? 'error' : flag === 'unsigned' ? 'unsigned' : isAging ? 'aging' : 'healthy',
    };
  });
  const rank = { error: 0, unsigned: 1, aging: 2, healthy: 3 };
  const first = { DISPLAY: 0, NET: 1, MEDIA: 2, AUDIOENDPOINT: 3, BLUETOOTH: 4, DISKDRIVE: 5 };
  drivers.sort((a, b) => rank[a.health] - rank[b.health] || (first[a.deviceClass] ?? 99) - (first[b.deviceClass] ?? 99) || a.deviceName.localeCompare(b.deviceName));
  const count = (health) => drivers.filter((d) => d.health === health).length;
  return {
    ok: true, scannedAt: new Date(NOW).toISOString(),
    summary: { total: drivers.length, healthy: count('healthy'), aging: count('aging'), unsigned: count('unsigned'), errors: problems.length },
    problems, drivers, vendorLinks: buildOfficialVendorLinks(drivers),
  };
}

const WINDOWS_UPDATES = {
  typical: [
    ['Advanced Micro Devices Inc. - System - 5.39.0.0', 'System', 'Advanced Micro Devices Inc.', 'AMD PSP 11.0 Device', 71, 4.2, true, false],
    ['Realtek - Net - 1125.21.903.2025', 'Net', 'Realtek', 'Realtek PCIe 2.5GbE Family Controller', 38, 1.1, true, false],
    ['Logitech - HIDClass - 2025.9.0.4', 'HIDClass', 'Logitech', 'Logitech G HUB Virtual Bus Enumerator', 20, 12.6, true, false],
    ['Intel - Bluetooth - 23.180.0.3', 'Bluetooth', 'Intel', 'Intel(R) Wireless Bluetooth(R)', 33, 3.8, false, true],
  ],
  healthy: [],
  trouble: [
    ['NVIDIA - Display - 32.0.15.6094', 'Display', 'NVIDIA', 'NVIDIA GeForce GTX 1060 3GB', 160, 812.4, true, true],
    ['Intel - Net - 12.19.2.65', 'Net', 'Intel', 'Intel(R) Ethernet Connection (7) I219-V', 410, 0.9, true, false],
    ['INTEL - System - 10.1.19444.8378', 'System', 'INTEL', 'Intel(R) LPC Controller (B360) - A308', 640, 0.1, true, false],
    ['Realtek Semiconductor Corp. - MEDIA - 6.0.9549.1', 'MEDIA', 'Realtek Semiconductor Corp.', 'Realtek High Definition Audio', 520, 64.3, true, true],
    ['Intel - System - 2433.6.3.0', 'System', 'Intel', 'Intel(R) Management Engine Interface', 300, 1.4, false, true],
  ],
};

// name | winget id | installed | new | kind | strategy
const WINGET = {
  typical: `
Google Chrome|Google.Chrome|143.0.7499.110|143.0.7499.170|app|
Visual Studio Code|Microsoft.VisualStudioCode|1.106.3|1.107.1|app|
7-Zip 24.09 (x64)|7zip.7zip|24.09|25.01|app|
Git|Git.Git|2.51.0|2.52.0|app|
Node.js LTS|OpenJS.NodeJS.LTS|22.20.0|24.12.0|app|side-by-side
OBS Studio|OBSProject.OBSStudio|32.0.1|32.0.4|app|
VLC media player|VideoLAN.VLC|3.0.21|3.0.23|app|
PowerToys (Preview) x64|Microsoft.PowerToys|0.95.0|0.96.1|app|
Spotify|Spotify.Spotify|1.2.75.510|1.2.79.427|app|self-updated
Discord|Discord.Discord|1.0.9215|1.0.9218|app|self-updated
Microsoft Windows Desktop Runtime - 8.0.20 (x64)|Microsoft.DotNet.DesktopRuntime.8|8.0.20|8.0.22|runtime|
Microsoft Visual C++ 2015-2022 Redistributable (x64)|Microsoft.VCRedist.2015+.x64|14.42.34433.0|14.50.35719.0|runtime|`,
  healthy: `
Mozilla Firefox (x64 en-US)|Mozilla.Firefox|146.0|146.0.1|app|
Tailscale|Tailscale.Tailscale|1.90.6|1.92.3|app|`,
  trouble: `
Google Chrome|Google.Chrome|138.0.7204.101|143.0.7499.170|app|
Adobe Acrobat Reader (64-bit)|Adobe.Acrobat.Reader.64-bit|23.008.20470|25.001.20997|app|
AnyDesk|AnyDeskSoftwareGmbH.AnyDesk|7.1.13|9.6.5|app|
CCleaner|Piriform.CCleaner|6.14|7.1|app|
Dropbox|Dropbox.Dropbox|198.4.7615|238.4.6075|app|self-updated
iTunes|Apple.iTunes|12.12.10.1|12.13.9.1|app|
Java 8 Update 361|Oracle.JavaRuntimeEnvironment|8.0.3610.9|8.0.4710.9|runtime|
WinRAR 6.11 (64-bit)|RARLab.WinRAR|6.11.0|7.13.0|app|
VLC media player|VideoLAN.VLC|3.0.16|3.0.23|app|
Notepad++ (64-bit x64)|Notepad++.Notepad++|8.4.6|8.8.9|app|
TeamViewer|TeamViewer.TeamViewer|15.31.5|15.73.3|app|
Microsoft Windows Desktop Runtime - 6.0.16 (x64)|Microsoft.DotNet.DesktopRuntime.6|6.0.16|6.0.36|runtime|
Microsoft Visual C++ 2015-2022 Redistributable (x64)|Microsoft.VCRedist.2015+.x64|14.32.31332.0|14.50.35719.0|runtime|`,
};

// ---------------------------------------------------------------- optimizer

// scope | key | name | on | size in MB, or - if the file is gone | maker, or - for unsigned | command
const STARTUP = {
  typical: `
HKCU|Run|Steam|y|4.4|Valve Corp.|"C:\\Program Files (x86)\\Steam\\steam.exe" -silent
HKCU|Run|Discord|y|1.5|Discord Inc.|"C:\\Users\\Alex\\AppData\\Local\\Discord\\Update.exe" --processStart Discord.exe
HKCU|Run|OneDrive|y|2.8|Microsoft Corporation|"C:\\Program Files\\Microsoft OneDrive\\OneDrive.exe" /background
HKCU|Run|Spotify|n|38.2|Spotify AB|"C:\\Users\\Alex\\AppData\\Roaming\\Spotify\\Spotify.exe" --autostart --minimized
HKCU|Run|EpicGamesLauncher|y|34.1|Epic Games Inc.|"C:\\Program Files (x86)\\Epic Games\\Launcher\\Portal\\Binaries\\Win64\\EpicGamesLauncher.exe" -silent
HKCU|Run|MicrosoftEdgeAutoLaunch_8C1F2A|n|4.1|Microsoft Corporation|"C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe" --no-startup-window --win-session-start
HKCU|StoreApp|SpotifyAB.SpotifyMusic_zpdnekdrzrea0|n|-1|Spotify AB|shell:AppsFolder\\SpotifyAB.SpotifyMusic
HKCU|StartupFolder|Rainmeter.lnk|y|1.1|-|C:\\Program Files\\Rainmeter\\Rainmeter.exe
HKLM|Run|SecurityHealth|y|0.3|Microsoft Windows|%windir%\\system32\\SecurityHealthSystray.exe
HKLM|Run|RtkAudUService|y|1.6|Realtek Semiconductor Corp.|"C:\\Windows\\System32\\DriverStore\\FileRepository\\realtekservice.inf_amd64\\RtkAudUService64.exe" -background
HKLM|Run|LGHUB|y|142.6|Logitech Inc|"C:\\Program Files\\LGHUB\\system_tray\\lghub_system_tray.exe" --minimized
HKLM|Run|Riot Vanguard|y|3.2|Riot Games, Inc.|"C:\\Program Files\\Riot Vanguard\\vgtray.exe"
HKLM|Run32|ZoomInstallerFull|y|-||"C:\\Users\\Alex\\AppData\\Roaming\\Zoom\\uninstall\\Installer.exe" /cleanup
HKLM|Run32|Adobe CCXProcess|n|0.7|Adobe Inc.|"C:\\Program Files (x86)\\Adobe\\Adobe Creative Cloud Experience\\CCXProcess.exe"`,
  healthy: `
HKCU|Run|OneDrive|y|2.8|Microsoft Corporation|"C:\\Program Files\\Microsoft OneDrive\\OneDrive.exe" /background
HKCU|Run|1Password|y|4.8|AgileBits Inc.|"C:\\Users\\Alex\\AppData\\Local\\1Password\\app\\8\\1Password.exe" --silent
HKCU|Run|Signal|n|172.4|Signal Messenger, LLC|"C:\\Users\\Alex\\AppData\\Local\\Programs\\signal-desktop\\Signal.exe" --start-in-tray
HKCU|Run|Spotify|n|38.2|Spotify AB|"C:\\Users\\Alex\\AppData\\Roaming\\Spotify\\Spotify.exe" --autostart --minimized
HKCU|StoreApp|MSTeams_8wekyb3d8bbwe|n|-1|Microsoft Corporation|shell:AppsFolder\\MSTeams_8wekyb3d8bbwe
HKLM|Run|SecurityHealth|y|0.3|Microsoft Windows|%windir%\\system32\\SecurityHealthSystray.exe
HKLM|Run|AMDNoiseSuppression|y|0.8|Advanced Micro Devices, Inc.|"C:\\Windows\\System32\\AMD\\ANR\\AMDNoiseSuppression.exe"
HKLM|StartupFolder|Tailscale.lnk|y|18.2|Tailscale Inc.|C:\\Program Files\\Tailscale\\tailscale-ipn.exe`,
  trouble: `
HKCU|Run|Steam|y|4.1|Valve Corp.|"C:\\Program Files (x86)\\Steam\\steam.exe" -silent
HKCU|Run|Discord|y|1.5|Discord Inc.|"C:\\Users\\Alex\\AppData\\Local\\Discord\\Update.exe" --processStart Discord.exe
HKCU|Run|Video Converter Pro|y|61.8|-|"C:\\Users\\Alex\\AppData\\Roaming\\VideoConverterPro\\VideoConverterPro.exe" /tray
HKCU|Run|CCleaner Smart Cleaning|y|44.2|PIRIFORM SOFTWARE LIMITED|"C:\\Program Files\\CCleaner\\CCleaner64.exe" /MONITOR
HKCU|Run|Skype|y|0.9|Microsoft Corporation|"C:\\Program Files (x86)\\Microsoft\\Skype for Desktop\\Skype.exe"
HKCU|Run|OneDrive|n|2.8|Microsoft Corporation|"C:\\Users\\Alex\\AppData\\Local\\Microsoft\\OneDrive\\OneDrive.exe" /background
HKCU|Run|BrowserAssistant|y|-||"C:\\Users\\Alex\\AppData\\Local\\BrowserAssistant\\ba.exe"
HKLM|Run|SecurityHealth|y|0.3|Microsoft Windows|%windir%\\system32\\SecurityHealthSystray.exe
HKLM|Run|RtkAudUService|y|1.2|Realtek Semiconductor Corp.|"C:\\Windows\\System32\\RtkAudUService64.exe" -background
HKLM|Run|iTunesHelper|y|0.4|Apple Inc.|"C:\\Program Files\\iTunes\\iTunesHelper.exe"
HKLM|Run32|Dropbox|y|9.6|Dropbox, Inc|"C:\\Program Files (x86)\\Dropbox\\Client\\Dropbox.exe" /systemstartup
HKLM|Run32|SunJavaUpdateSched|y|0.7|Oracle America, Inc.|"C:\\Program Files (x86)\\Common Files\\Java\\Java Update\\jusched.exe"
HKLM|Run32|Adobe Reader and Acrobat Manager|y|1.6|Adobe Inc.|"C:\\Program Files (x86)\\Common Files\\Adobe\\ARM\\1.0\\AdobeARM.exe"
HKLM|StartupFolder|AnyDesk.lnk|y|5.1|AnyDesk Software GmbH|"C:\\Program Files (x86)\\AnyDesk\\AnyDesk.exe" --tray`,
};

function makeStartup(id) {
  const files = { SecurityHealth: 'Windows Security notification icon', Steam: 'Steam', LGHUB: 'Logitech G HUB' };
  return rows(STARTUP[id]).map(([scope, runKey, name, on, size, maker, command]) => {
    const isGone = size === '-';
    const isStore = runKey === 'StoreApp';
    return enrichStartupItem({
      id: `${scope}:${runKey}:${name}`, scope, runKey, name,
      displayName: isStore ? (maker === 'Spotify AB' ? 'Spotify Music' : 'Microsoft Teams') : undefined,
      command, enabled: on === 'y', requiresAdmin: scope === 'HKLM', targetExists: isStore ? null : !isGone,
      fileSizeBytes: isGone || isStore ? null : Math.round(Number(size) * MB), publisher: maker && maker !== '-' ? maker : null,
      fileDescription: files[name] ?? null,
      signatureStatus: isStore ? 'Valid' : isGone ? null : maker === '-' ? 'NotSigned' : 'Valid',
      signerSubject: maker && maker !== '-' ? `CN="${maker}"` : null,
    });
  });
}

// name | path | on | author | what it does | command | hours since it last ran | hours until it runs, or -
const TASKS = `
GoogleUpdaterTaskSystem143.0.7482.0|\\GoogleSystem\\GoogleUpdater\\|y|Google LLC|Keeps your Google software up to date.|"C:\\Program Files (x86)\\Google\\GoogleUpdater\\143.0.7482.0\\updater.exe" --wake --system|3|2
OneDrive Standalone Update Task|\\|y|Microsoft Corporation||%localappdata%\\Microsoft\\OneDrive\\OneDriveStandaloneUpdater.exe|18|6
NvTmRep_CrashReport1|\\|y|NVIDIA Corporation|NVIDIA crash and telemetry reporter|"C:\\Program Files\\NVIDIA Corporation\\NvBackend\\NvTmRep.exe" --crash|9|15
NVIDIA App SelfUpdate|\\|y|NVIDIA Corporation|NVIDIA app update checks|"C:\\Program Files\\NVIDIA Corporation\\NVIDIA App\\CEF\\NVIDIA App.exe" --self-update|30|42
Adobe Acrobat Update Task|\\|n|Adobe Inc.|This task keeps your Adobe Reader and Acrobat applications up to date with the latest enhancements and security fixes|C:\\Program Files (x86)\\Common Files\\Adobe\\ARM\\1.0\\AdobeARM.exe|702|-
MozillaUpdate|\\Mozilla\\|y|Mozilla|Firefox Background Update checks for updates in the background.|"C:\\Program Files\\Mozilla Firefox\\firefox.exe" --backgroundtask backgroundupdate|5|2
ASUS Update Checker 2.0|\\ASUS\\|y|ASUSTeK COMPUTER INC.||"C:\\Program Files\\ASUS\\AsusUpdateCheck\\AsusUpdateCheck.exe"|21|3
CCleanerSkipUAC - Alex|\\|n|Piriform Software Ltd||"C:\\Program Files\\CCleaner\\CCleaner.exe" $(Arg0)|1300|-
EpicOnlineServices Update|\\|y|Epic Games, Inc.||"C:\\Program Files (x86)\\Epic Games\\Epic Online Services\\EOSOverlayRenderer.exe" -update|27|21
Dropbox Update Task Machine|\\Dropbox\\|y|Dropbox, Inc|Keeps your Dropbox software up to date.|C:\\Program Files (x86)\\Dropbox\\Update\\DropboxUpdate.exe /ua|1|1
LGHUB Update|\\Logitech\\|y|Logitech||"C:\\Program Files\\LGHUB\\lghub_updater.exe" --check|13|11
Zoom Scheduled Update|\\|n|Zoom Communications, Inc.||"C:\\Users\\Alex\\AppData\\Roaming\\Zoom\\bin\\Zoom.exe" --update|2100|-
Backup Photos to NAS|\\|y|DEMO\\Alex|Copies new photos every night|robocopy.exe "C:\\Users\\Alex\\Pictures" "Z:\\Photos" /E /XO|14|10
JetBrains Toolbox Refresh|\\JetBrains\\|n|JetBrains s.r.o.||"C:\\Users\\Alex\\AppData\\Local\\JetBrains\\Toolbox\\bin\\jetbrains-toolbox.exe" --update|880|-`;

function makeTasks(id, pc) {
  return rows(TASKS)
    .filter(([name]) => (id === 'healthy' ? !/ASUS|CCleaner|NvTm|NVIDIA|Epic|LGHUB|Dropbox/.test(name) : id === 'typical' ? !/Dropbox/.test(name) : !/ASUS|LGHUB|JetBrains|NAS/.test(name)))
    .map(([taskName, taskPath, on, author, description, action, last, next]) => ({
      id: `${taskPath}${taskName}`, taskName, taskPath, state: on === 'y' ? 'Ready' : 'Disabled', enabled: on === 'y',
      author: author.replace('DEMO', pc.hostname) || null, description: description || null, action,
      lastRunTime: ago(Number(last) * HOUR), nextRunTime: next === '-' ? null : ago(-Number(next) * HOUR), requiresAdmin: true,
    }))
    .sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.taskName.localeCompare(b.taskName));
}

// name | shown name | running | start | maker | path | what it does | on which PCs (t, h, x)
const SERVICES = `
vgc|vgc|n|Manual|Riot Games, Inc.|"C:\\Program Files\\Riot Vanguard\\vgc.exe"|Vanguard anti-cheat client service|t
EasyAntiCheat_EOS|Easy Anti-Cheat (Epic Online Services)|n|Manual|EasyAntiCheat Oy|"C:\\Program Files (x86)\\EasyAntiCheat_EOS\\EasyAntiCheat_EOS.exe"|Provides integrated security and services for online multiplayer games.|tx
NVDisplay.ContainerLocalSystem|NVIDIA Display Container LS|y|Automatic|NVIDIA Corporation|C:\\Program Files\\NVIDIA Corporation\\Display.NvContainer\\NVDisplay.Container.exe|Container service for NVIDIA root features|tx
NvContainerLocalSystem|NVIDIA LocalSystem Container|y|Automatic|NVIDIA Corporation|"C:\\Program Files\\NVIDIA Corporation\\NvContainer\\nvcontainer.exe"|Container service for NVIDIA root features|tx
Steam Client Service|Steam Client Service|n|Manual|Valve Corporation|"C:\\Program Files (x86)\\Common Files\\Steam\\steamservice.exe" /RunAsService|Steam Client Service monitors and updates Steam content|tx
LGHUBUpdaterService|LGHUB Updater Service|y|Automatic|Logitech, Inc.|"C:\\Program Files\\LGHUB\\lghub_updater.exe" --run-as-service|LGHUB updater service|t
AdobeARMservice|Adobe Acrobat Update Service|y|Automatic|Adobe Inc.|"C:\\Program Files (x86)\\Common Files\\Adobe\\ARM\\1.0\\armsvc.exe"|Adobe Acrobat Updater keeps your Adobe software up to date.|tx
AsusUpdateCheck|AsusUpdateCheck|y|Automatic|ASUSTeK COMPUTER INC.|C:\\Windows\\ASUS\\AsusUpdateCheck.exe||t
GoogleUpdaterService143.0.7482.0|Google Updater Service|n|Automatic|Google LLC|"C:\\Program Files (x86)\\Google\\GoogleUpdater\\143.0.7482.0\\updater.exe" --system --windows-service|Keeps your Google software up to date.|tx
MozillaMaintenance|Mozilla Maintenance Service|n|Manual|Mozilla Foundation|"C:\\Program Files (x86)\\Mozilla Maintenance Service\\maintenanceservice.exe"|The Mozilla Maintenance Service ensures that you have the latest and most secure version of Mozilla Firefox.|th
Plex Update Service|Plex Update Service|y|Automatic|Plex, Inc.|"C:\\Program Files\\Plex\\Plex Media Server\\Plex Update Service.exe"|Checks for Plex Media Server updates|t
EpicOnlineServices|Epic Online Services|n|Manual|Epic Games, Inc.|"C:\\Program Files (x86)\\Epic Games\\Epic Online Services\\service\\EpicOnlineServicesHost.exe"||t
Bonjour Service|Bonjour Service|y|Disabled|Apple Inc.|"C:\\Program Files\\Bonjour\\mDNSResponder.exe"|Enables hardware devices and software services to automatically configure themselves on the network.|t
Tailscale|Tailscale|y|Automatic|Tailscale Inc.|"C:\\Program Files\\Tailscale\\tailscaled.exe"|Connects this computer to others on the Tailscale network.|h
AMD External Events Utility|AMD External Events Utility|y|Automatic|Advanced Micro Devices, Inc.|C:\\Windows\\AMD\\atiesrxx.exe||h
AmdPmuService|AMD Provisioning Service|y|Automatic|Advanced Micro Devices, Inc.|"C:\\Program Files\\AMD\\Provisioning\\amdpmu.exe"||h
1PasswordHelper|1Password Helper|n|Manual|AgileBits Inc.|"C:\\Program Files\\1Password\\op-helper.exe"||h
AnyDesk|AnyDesk Service|y|Automatic|AnyDesk Software GmbH|"C:\\Program Files (x86)\\AnyDesk\\AnyDesk.exe" --service|AnyDesk support service|x
TeamViewer|TeamViewer|y|Automatic|TeamViewer Germany GmbH|"C:\\Program Files\\TeamViewer\\TeamViewer_Service.exe"|TeamViewer Remote Software|x
DbxSvc|DbxSvc|y|Automatic|Dropbox, Inc|C:\\Windows\\Dropbox\\DbxSvc.exe|Dropbox Service|x
Apple Mobile Device Service|Apple Mobile Device Service|y|Automatic|Apple Inc.|"C:\\Program Files\\Common Files\\Apple\\Mobile Device Support\\AppleMobileDeviceService.exe"|Provides the interface to Apple mobile devices.|x
MBAMService|Malwarebytes Service|n|Disabled|Malwarebytes Inc.|"C:\\Program Files\\Malwarebytes\\Anti-Malware\\MBAMService.exe"|Malwarebytes Service|x
VCPUpdater|Video Converter Pro Updater|y|Automatic||C:\\Users\\Alex\\AppData\\Roaming\\VideoConverterPro\\vcpsvc.exe||x`;

function makeServices(id) {
  const mark = { typical: 't', healthy: 'h', trouble: 'x' }[id];
  const rank = { Automatic: 0, Manual: 1, Disabled: 2 };
  return rows(SERVICES)
    .filter((row) => row[7].includes(mark))
    .map(([name, displayName, running, startType, company, pathName, description]) => ({
      name, displayName, state: running === 'y' ? 'Running' : 'Stopped', startType, pathName, company: company || null, description: description || null,
      kind: getServiceKind({ name, displayName, company }), requiresAdmin: true,
    }))
    .sort((a, b) => rank[a.startType] - rank[b.startType] || a.displayName.localeCompare(b.displayName));
}

const PLAN_GUIDS = {
  Balanced: '381b4222-f694-41f0-9685-ff5bb260df2e',
  'High performance': '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c',
  'Power saver': 'a1841308-3541-4fab-bc81-f71556f20b4a',
};

function makeTweaks(pc) {
  return CURATED_TWEAKS.map(({ registryKind: _k, refusedHelp: _r, ...tweak }) => {
    const { supported, unsupportedReason } = evaluateTweakCompatibility(tweak, pc.build);
    const on = !pc.offTweaks.includes(tweak.id) && supported;
    const value = on ? (tweak.onByDefault ? null : tweak.recommendedValue) : tweak.defaultValue;
    return {
      ...tweak, supported, unsupportedReason, exists: value !== null, currentValue: value,
      companions: (tweak.companionValues ?? []).map((c) => (on ? c.recommendedValue : (c.defaultValue ?? null))),
    };
  });
}

// ---------------------------------------------------------------- history

function makeHistory(id, pc, { startup, tasks, services, firewall }) {
  const tweak = (tweakId) => CURATED_TWEAKS.find((t) => t.id === tweakId);
  const entry = (category, action, target, summary, more = {}) => ({ category, action, target, summary, before: null, after: null, reversible: false, details: null, status: 'applied', ...more });
  const setTweak = (tweakId, on, more) => {
    const t = tweak(tweakId);
    const [from, to] = on ? [t.defaultValue, t.recommendedValue] : [t.recommendedValue, t.defaultValue];
    const show = (v) => (v === null ? 'unset' : v);
    const comps = (t.companionValues ?? []).map((c) => ({ registryPath: c.registryPath, valueName: c.valueName, from: on ? (c.defaultValue ?? null) : c.recommendedValue, to: on ? c.recommendedValue : (c.defaultValue ?? null) }));
    const note = comps.length ? ` + ${comps.map((c) => `${c.valueName}=${show(c.to)}`).join(', ')}` : '';
    return entry('tweak', on ? 'apply-tweak' : 'reset-tweak', t.id, `${on ? 'Applied' : 'Reset'} "${t.title}" (${t.valueName}: ${show(from)} -> ${show(to)}${note})`, {
      reversible: true,
      before: { tweakId: t.id, exists: from !== null, value: from, kind: from === null ? null : 'DWord', companions: comps.map((c) => ({ registryPath: c.registryPath, valueName: c.valueName, exists: c.from !== null, value: c.from })) },
      after: { tweakId: t.id, value: to, companions: comps.map((c) => ({ registryPath: c.registryPath, valueName: c.valueName, value: c.to })) }, ...more,
    });
  };
  const setStartup = (name, on, more) => {
    const item = startup.find((s) => s.name === name);
    if (!item) return null;
    const { scope, runKey } = item;
    return entry('startup', 'toggle-startup', `${scope}\\${runKey}\\${name}`, `${on ? 'Enabled' : 'Disabled'} startup item "${item.displayName}" (${scope})`, {
      reversible: true, before: { scope, runKey, name, enabled: !on }, after: { scope, runKey, name, enabled: on }, ...more,
    });
  };
  const setTask = (taskName, on, more) => {
    const task = tasks.find((t) => t.taskName === taskName);
    if (!task || !pc.isAdmin) return null;
    const { taskPath } = task;
    return entry('task', 'toggle-scheduled-task', `${taskPath}${taskName}`, `${on ? 'Enabled' : 'Disabled'} scheduled task "${taskName}" (${taskPath})`, {
      reversible: true, before: { taskPath, taskName, enabled: !on }, after: { taskPath, taskName, enabled: on }, ...more,
    });
  };
  const setService = (name, from, to, more) => {
    const service = services.find((s) => s.name === name);
    if (!service || !pc.isAdmin) return null;
    return entry('service', 'set-service-startup', name, `Changed service "${service.displayName}" startup: ${from} -> ${to}`, {
      reversible: true, before: { name, startType: from }, after: { name, startType: to }, ...more,
    });
  };
  const setPlan = (from, to, more) => !pc.plans.some((p) => p.startsWith(to)) || !pc.plans.some((p) => p.startsWith(from)) ? null
    : entry('power', 'set-power-plan', to, `Switched power plan from "${from}" to "${to}"`, { reversible: true, before: { guid: PLAN_GUIDS[from], name: from }, after: { guid: PLAN_GUIDS[to], name: to }, ...more });
  const setRule = (name, on, more) => {
    const rule = firewall.snapshot.rules.find((r) => r.displayName === name && r.enabled === on);
    if (!rule || !pc.isAdmin) return null;
    return entry('security', 'toggle-firewall-rule', rule.name, `${on ? 'Enabled' : 'Disabled'} inbound firewall rule: ${rule.displayName}`, {
      reversible: true, before: { name: rule.name, displayName: rule.displayName, enabled: !on }, after: { enabled: on }, details: rule.resolvedPath, ...more,
    });
  };
  const clean = (names, mb, files, skipped) => entry('cleaner', 'clean-caches', names, `Cleaned ${names.split(',').length} target(s): freed ${mb.toFixed(1)} MB (${files} files, ${skipped} locked/skipped)`, { after: { totalBytesFreed: mb * MB, totalFilesDeleted: files, totalSkipped: skipped, totalAccessDenied: 0 } });
  const admin = (value) => (pc.isAdmin ? value : null);
  const winget = (packageId, output) => entry('drivers', 'winget-upgrade', packageId, `Upgraded package "${packageId}" via official Winget repository`, { details: output ?? `Successfully verified installer hash\nStarting package install...\nSuccessfully installed` });
  const ended = (name, pid) => entry('process', 'terminate', `${name} (PID ${pid})`, `Terminated process ${name} (PID ${pid})`);
  const REVERTED = (days) => ({ status: 'reverted', revertedAt: ago(days * DAY) });
  const updated = (from, to) => entry('updater', 'app_update', `DGC_RigPulse-v${to}-win-x64-Setup.exe`, `DGC_RigPulse was updated from version ${from} to version ${to}.`, { before: { version: from }, after: { version: to }, details: 'SHA-256 verified against GitHub Releases SHA256SUMS.txt.' });
  const backupDir = 'C:\\ProgramData\\DGC_RigPulse\\driver-backups\\drivers-2026-11-02T18-20-11-4f1c9a';

  const list = [
    [0.12, ended('Notepad', 14820)],
    [0.8, setStartup('Spotify', false)],
    [1.1, winget(id === 'healthy' ? 'Mozilla.Firefox' : 'Git.Git')],
    [1.9, updated('1.6.4', '1.6.5')],
    [2.2, clean('User Temporary Files, DirectX Shader Cache, Microsoft Edge Cache', 1284.3, 4182, 11)],
    [2.3, setTweak('bing-start-search', true, id === 'trouble' ? REVERTED(2.1) : {})],
    [3.4, setTweak('win11-start-recommendations', true, REVERTED(3.2))],
    [3.5, setTweak('game-dvr', true, id === 'trouble' ? REVERTED(3.1) : {})],
    [4.6, setPlan('Balanced', 'High performance', REVERTED(4.1))],
    [5.8, admin(entry('diagnostics', 'dism-check', 'dism /Online /Cleanup-Image /CheckHealth', 'DISM Quick Health Check: Component store is healthy — no corruption detected.', { after: { health: 'healthy', exitCode: 0, durationMs: 3120 }, details: 'No component store corruption detected.\nThe operation completed successfully.' }))],
    [6.2, setRule('OBS Studio', false)],
    [6.9, ended('EpicGamesLauncher', 9932)],
    [7.7, setTask('Adobe Acrobat Update Task', false)],
    [8.3, setService('Bonjour Service', 'Automatic', 'Disabled')],
    [8.4, setService('MBAMService', 'Automatic', 'Disabled')],
    [9.0, entry('network', 'flush-dns', 'ipconfig /flushdns', 'Flush DNS Resolver Cache completed successfully', { details: 'Windows IP Configuration\nSuccessfully flushed the DNS Resolver Cache.' })],
    [10.6, winget('VideoLAN.VLC')],
    [12.1, admin(setTweak('hw-gpu-scheduling', true, id === 'trouble' ? REVERTED(11.9) : {}))],
    [12.4, admin(entry('safety', 'create-restore-point', 'Windows System Protection', 'Created System Restore Point "DGC_RigPulse Safety Checkpoint" (#214)', { after: { sequenceNumber: 214 } }))],
    [13.3, setStartup('Adobe CCXProcess', false)],
    [15.0, clean('User Temporary Files, Windows Temp Directory, Windows Update Download Cache, Google Chrome Cache', 3920.8, 11844, 27)],
    [16.5, admin(entry('drivers', 'winget-upgrade', 'Microsoft.Edge', 'Attempted Winget upgrade for "Microsoft.Edge" (exit 2316632206)', { status: 'failed', details: 'The install technology is different from the current version installed. Please uninstall the package and install the newer version.' }))],
    [18.2, setTask('Zoom Scheduled Update', false)],
    [19.9, setStartup('Discord', false, REVERTED(19.7))],
    [21.4, setTweak('win11-taskbar-end-task', true, id === 'typical' ? {} : REVERTED(21))],
    [22.8, admin(setTweak('delivery-opt', true, id === 'trouble' ? REVERTED(22) : {}))],
    [24.6, ended('chrome', 7744)],
    [27.3, entry('process', 'set-priority', 'obs64 (PID 11208)', 'Changed obs64 priority from Normal to AboveNormal', { before: { pid: 11208, priority: 'Normal' }, after: { pid: 11208, priority: 'AboveNormal' } })],
    [29.1, setRule('Zoom Meetings', false)],
    [31.6, admin(entry('drivers', 'backup-drivers', backupDir, `Exported 24 third-party driver packages to ${backupDir}`, { after: { backupDir, count: 24, exitCode: 0 } }))],
    [33.2, winget('7zip.7zip')],
    [35.7, admin(entry('security', 'remove-defender-exclusion', 'path:D:\\Downloads', 'Removed Windows Defender path exclusion: D:\\Downloads', { reversible: true, before: { type: 'path', value: 'D:\\Downloads' }, after: { removed: true }, details: 'Specific folder or file excluded from scanning — keep only if you recognize and trust it.' }))],
    [38.0, setStartup(id === 'healthy' ? 'Signal' : 'MicrosoftEdgeAutoLaunch_8C1F2A', false)],
    [41.5, setTask('JetBrains Toolbox Refresh', false)],
    [44.2, setTweak('transparency-fx', true, REVERTED(44))],
    [47.8, clean('User Temporary Files, Application Crash Dumps', 611.5, 903, 4)],
    [52.0, updated('1.6.2', '1.6.4')],
    [55.3, admin(entry('diagnostics', 'sfc-verify', 'sfc /verifyonly', 'SFC System File Verify (Read-Only): Windows Resource Protection found no integrity violations.', { after: { health: 'healthy', exitCode: 0, durationMs: 104200 }, details: 'Beginning verification phase of system scan.\nVerification 100% complete.\nWindows Resource Protection did not find any integrity violations.' }))],
    [58.9, setService('Steam Client Service', 'Automatic', 'Manual')],
    [63.1, setTweak('background-apps', true, id === 'healthy' ? {} : REVERTED(60))],
    [66.0, winget('Microsoft.PowerToys')],
    [71.4, admin(entry('safety', 'create-restore-point', 'Windows System Protection', 'Created System Restore Point "Before the first changes" (#198)', { after: { sequenceNumber: 198 } }))],
    [74.0, clean('Windows Recycle Bin', 2210.0, 318, 0)],
  ];
  return list
    .filter(([, item]) => item)
    .map(([days, item], i) => ({
      id: `demo-${id}-${String(i).padStart(3, '0')}`, timestamp: ago(days * DAY), ...item,
      revertedAt: item.revertedAt ?? null,
    }));
}

// ---------------------------------------------------------------- write it all down

function makePc(id, pc) {
  const programs = makePrograms(id, pc);
  const startup = makeStartup(id);
  const tasks = makeTasks(id, pc);
  const services = makeServices(id);
  const firewall = makeFirewall(id, pc);
  return {
    seed: pc.seed,
    uptimeSeconds: pc.uptimeSeconds,
    usableRamBytes: pc.ram.usable,
    linkSpeedBps: pc.adapter.bps,
    adapterName: pc.adapter.description,
    osInfo: getWindowsOsInfo(`10.0.${pc.build}`),
    rebootPending: pc.rebootPending,
    profile: makeProfile(pc),
    disks: pc.disks.map(({ drive, label, total, free }) => ({ drive, label, totalBytes: Math.round(total), freeBytes: Math.round(free) })),
    hardware: makeHardware(pc),
    security: makeSecurity(pc),
    threats: makeThreats(id, pc),
    firewall,
    exclusions: makeExclusions(id, pc),
    privacy: makePrivacy(id, pc),
    crashes: makeCrashes(id),
    sockets: makeSockets(id, pc, programs),
    network: makeNetwork(id, pc),
    drivers: makeDrivers(id, pc),
    windowsUpdates: WINDOWS_UPDATES[id].map(([title, driverClass, manufacturer, model, days, mb, isOptional, rebootRequired]) => ({
      title, driverClass, manufacturer, model, versionDate: dayOf(ago(days * DAY)), maxDownloadBytes: Math.round(mb * MB), isOptional, rebootRequired,
    })),
    winget: rows(WINGET[id]).map(([name, wingetId, currentVersion, availableVersion, kind, strategy]) => ({
      name, id: wingetId, currentVersion, availableVersion, source: 'winget', kind, upgradeStrategy: strategy || 'upgrade',
    })),
    startup,
    tasks,
    services,
    plans: pc.plans.map((name) => ({ guid: PLAN_GUIDS[name.replace('*', '')], name: name.replace('*', ''), active: name.endsWith('*') })),
    tweaks: makeTweaks(pc),
    apps: makeApps(programs),
    slowCheck: makeSlowCheck(id, pc, programs),
    cleaner: CLEANER_TARGETS.map(({ browserSpec: _b, minAgeMs: _m, isRecycleBin: _r, ...target }) => {
      const bytes = Math.round((pc.junk[target.id] ?? 0) * GB);
      return { ...target, exists: bytes > 0, ok: true, bytes, files: bytes > 0 ? Math.max(3, Math.round(bytes / (target.id === 'recycle-bin' ? 9 * MB : 0.21 * MB))) : 0, truncated: false, blockedReason: null };
    }),
    history: makeHistory(id, pc, { startup, tasks, services, firewall }),
  };
}

const fixtures = {
  generatedAt: new Date(NOW).toISOString(),
  presets: OPTIMIZER_PRESETS,
  integrityActions: INTEGRITY_ACTIONS.map(({ exe: _e, args: _a, ...meta }) => meta),
  networkActions: NETWORK_ACTIONS.map(({ exe: _e, args: _a, timeoutMs: _t, ...meta }) => meta),
  settings: Object.fromEntries(Object.entries(ALLOWED_SECURITY_SETTINGS).map(([id, { label }]) => [id, label])),
  pcs: Object.fromEntries(Object.entries(PCS).map(([id, pc]) => [id, makePc(id, pc)])),
};

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures.json');
fs.writeFileSync(file, `${JSON.stringify(fixtures)}\n`);
for (const [id, pc] of Object.entries(fixtures.pcs)) {
  console.log(id, {
    drivers: pc.drivers.drivers.length, rules: pc.firewall.snapshot.rules.length, sockets: pc.sockets.sockets.length, startup: pc.startup.length,
    history: pc.history.length, privacy: pc.privacy.entries.length, apps: pc.apps.length, tasks: pc.tasks.length, services: pc.services.length,
    crashes7: pc.crashes[7].summary, slow: [pc.slowCheck.title, ...pc.slowCheck.findings.map((f) => `${f.level} ${f.area}: ${f.title} [${f.apps?.length ?? 0} apps, ${f.actions.map((a) => a.label)}]`)],
    security: pc.security.checks.map((c) => `${c.id}:${c.status} ${c.headline}`), junk: (pc.cleaner.filter((t) => t.risk === 'safe').reduce((s, t) => s + t.bytes, 0) / GB).toFixed(2),
    tweaksOn: pc.tweaks.filter((t) => t.supported).length, apps: pc.apps.map((a) => `${a.name}/${a.kind}/${a.canClose}`).join(', '), appsMem: (pc.apps.reduce((s, a) => s + a.memoryBytes, 0) / GB).toFixed(1),
  });
}
process.exit(0);
