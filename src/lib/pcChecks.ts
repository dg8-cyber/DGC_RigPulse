import { useSyncExternalStore } from 'react';
import { apiGet } from './api';
import { formatBytes, joinWords } from './format';
import type {
  CleanerScanResult,
  DiskItem,
  DriverInventoryResult,
  HardwareInventory,
  LinkedTab,
  NavSection,
  ReliabilitySnapshot,
  SecurityCheckItem,
  SecurityCheckupSnapshot,
} from '../types/rigpulse';

/** Something on this PC that is worth a look, with the one button that leads to it. */
export interface PcFinding {
  id: string;
  level: 'high' | 'medium';
  section: NavSection;
  /** Only when it isn't on the first tab of that screen. */
  tab?: LinkedTab;
  /** How many things it stands for. The sidebar shows it next to the name of the screen. */
  count: number;
  title: string;
  detail: string;
  button: string;
}

interface Answers {
  security?: SecurityCheckupSnapshot;
  junk?: CleanerScanResult;
  drivers?: DriverInventoryResult;
  crashes?: ReliabilitySnapshot;
  hardware?: HardwareInventory;
}

interface PcCheck {
  name: string;
  /** The screen that shows it in detail. */
  section: NavSection;
  ask: (signal: AbortSignal) => Promise<Answers>;
}

const CHECK_TIMEOUT_MS = 35_000;
const AUTO_RECHECK_STALE_MS = 60_000;

const CHECKS: PcCheck[] = [
  {
    name: 'security',
    section: 'security',
    ask: async (signal) => ({
      security: await apiGet<SecurityCheckupSnapshot>('/api/security/checkup', signal),
    }),
  },
  {
    name: 'junk files',
    section: 'cleaner',
    ask: async (signal) => ({ junk: await apiGet<CleanerScanResult>('/api/cleaner/scan', signal) }),
  },
  {
    name: 'drivers',
    section: 'drivers',
    ask: async (signal) => ({
      drivers: await apiGet<DriverInventoryResult>('/api/drivers/inventory', signal),
    }),
  },
  {
    name: 'crashes',
    section: 'diagnostics',
    ask: async (signal) => ({
      crashes: await apiGet<ReliabilitySnapshot>('/api/diagnostics/reliability?days=7', signal),
    }),
  },
  {
    name: 'drive health',
    section: 'hardware',
    ask: async (signal) => {
      const { hardware } = await apiGet<{ hardware: HardwareInventory }>('/api/hardware', signal);
      if (hardware.error && hardware.storage.length === 0) {
        throw new Error(hardware.error);
      }
      return { hardware };
    },
  },
];
export const PC_CHECK_COUNT = CHECKS.length;

export interface PcChecksState {
  answers: Answers;
  /** When each check last ran, and whether it got an answer. */
  runs: Record<string, { at: number; ok: boolean }>;
  running: boolean;
}

let state: PcChecksState = { answers: {}, runs: {}, running: false };
const checkVersions: Record<string, number> = {};
const waiting = new Set<PcCheck>();
const forcedWaiting = new Set<PcCheck>();
const listeners = new Set<() => void>();

function update(next: Partial<PcChecksState>) {
  state = { ...state, ...next };
  listeners.forEach((notify) => notify());
}

/** Shares a fresh result loaded by a dedicated screen back into the Overview status summary. */
export function recordPcCheckResult(section: NavSection, partial: Partial<Answers>): void {
  const check = CHECKS.find((c) => c.section === section);
  if (!check) return;
  checkVersions[check.name] = (checkVersions[check.name] ?? 0) + 1;
  update({
    answers: { ...state.answers, ...partial },
    runs: { ...state.runs, [check.name]: { at: Date.now(), ok: true } },
  });
}

/**
 * Goes through all checks, or only through the one that belongs to a screen. They only read, and they
 * run one after another, so that the PC stays free for other things.
 */
export async function checkPc(
  section?: NavSection,
  { force = false }: { force?: boolean } = {}
): Promise<void> {
  const now = Date.now();
  for (const check of CHECKS) {
    if (section && check.section !== section) continue;
    const prev = state.runs[check.name];
    if (!force && prev?.ok && now - prev.at < AUTO_RECHECK_STALE_MS) continue;
    waiting.add(check);
    if (force) forcedWaiting.add(check);
  }
  if (state.running || waiting.size === 0) return;
  update({ running: true });
  try {
    for (const check of waiting) {
      waiting.delete(check);
      const isForced = forcedWaiting.delete(check) || force;
      if (!isForced) {
        const prev = state.runs[check.name];
        if (prev?.ok && Date.now() - prev.at < AUTO_RECHECK_STALE_MS) continue;
      }
      const version = (checkVersions[check.name] ?? 0) + 1;
      checkVersions[check.name] = version;
      let answer: Answers | null = null;
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), CHECK_TIMEOUT_MS);
      try {
        answer = await check.ask(controller.signal);
      } catch {
        // The older answer stays, and the screen says that this check did not work
      } finally {
        window.clearTimeout(timer);
      }
      if (checkVersions[check.name] !== version) continue;
      update({
        answers: { ...state.answers, ...answer },
        runs: { ...state.runs, [check.name]: { at: Date.now(), ok: answer !== null } },
      });
    }
  } finally {
    update({ running: false });
  }
}

function subscribe(notify: () => void) {
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
  };
}

export function getPcChecksSnapshot(): PcChecksState {
  return state;
}

export function usePcChecks(): PcChecksState {
  return useSyncExternalStore(subscribe, () => state);
}

const NUMBERS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine'];
export const countInWords = (count: number) => NUMBERS[count] ?? String(count);

const PROTECTION_NAMES: Record<string, string> = {
  'security-updates': 'Security updates',
  antivirus: 'Virus protection',
  firewall: 'Firewall',
  encryption: 'Drive encryption',
  uac: 'Admin prompts',
  'remote-access': 'Remote access',
};

/** What to call a protection that isn't fully on, such as "Memory Integrity". */
function nameProtection({ id, title, headline }: SecurityCheckItem): string {
  if (id !== 'hardware-security') return PROTECTION_NAMES[id] ?? title;
  // Such as "Secure Boot is on; Memory Integrity is off" or "Secure Boot and TPM are turned off"
  const [, parts] = /([^;]+?) (?:is|are) (?:turned off|off|not enabled)$/.exec(headline) ?? [];
  return parts?.trim() ?? 'Startup security';
}

const isOff = ({ headline }: SecurityCheckItem) => /\boff\b|not encrypted|not enabled|silenced/i.test(headline);

/** The junk files on a drive that the cleaner may remove without a second thought. */
function countJunkBytes(
  drive: string,
  junk: CleanerScanResult | undefined,
  isAdmin: boolean
): number {
  return (junk?.targets ?? [])
    .filter(
      ({ ok, risk, requiresAdmin, blockedReason, paths }) =>
        ok !== false &&
        risk === 'safe' &&
        (!requiresAdmin || isAdmin) &&
        !blockedReason &&
        paths.every((path) => path.toUpperCase().startsWith(drive.toUpperCase()))
    )
    .reduce((total, { bytes }) => total + bytes, 0);
}

function findLowSpace(
  disks: DiskItem[],
  junk: CleanerScanResult | undefined,
  isAdmin: boolean
): PcFinding[] {
  return disks.flatMap(({ drive, freeBytes, totalBytes }) => {
    const freePct = totalBytes > 0 ? (freeBytes / totalBytes) * 100 : 100;
    if (freePct >= 20) return [];
    const junkBytes = countJunkBytes(drive, junk, isAdmin);
    return [
      {
        id: `space:${drive}`,
        level: freePct < 10 ? 'high' : 'medium',
        section: 'cleaner',
        // Without junk files, only a look at the big folders helps
        tab: junkBytes > 0 ? undefined : 'storage',
        count: 1,
        title: `Drive ${drive} is ${freePct < 10 ? 'almost' : 'getting'} full`,
        detail:
          `${formatBytes(freeBytes, 0)} of ${formatBytes(totalBytes, 0)} left.` +
          (junkBytes > 0 ? ` ${formatBytes(junkBytes)} of junk files can go.` : ''),
        button: 'Free Up Space',
      },
    ];
  });
}

/** They get a line of their own, because no setting makes up for them. */
function findMissingFixes(security: SecurityCheckupSnapshot | undefined): PcFinding[] {
  const check = security?.checks.find(({ id }) => id === 'security-updates');
  if (check?.status !== 'off' && check?.status !== 'attention') return [];
  return [
    {
      id: 'security-updates',
      level: check.status === 'off' ? 'high' : 'medium',
      section: 'security',
      count: 1,
      title: check.headline,
      detail: check.reason ?? check.explanation,
      button: 'Show Me',
    },
  ];
}

function findWeakProtections(security: SecurityCheckupSnapshot | undefined): PcFinding[] {
  const weak = (security?.checks ?? []).filter(
    ({ id, status }) => id !== 'security-updates' && (status === 'off' || status === 'attention')
  );
  if (weak.length === 0) return [];
  const number = countInWords(weak.length);
  const one = weak.length === 1;
  return [
    {
      id: 'security',
      level: weak.some(({ status }) => status === 'off') ? 'high' : 'medium',
      section: 'security',
      count: weak.length,
      title: weak.every(isOff)
        ? `${number} ${one ? 'protection is' : 'protections are'} off`
        : `${number} security ${one ? 'setting' : 'settings'} could be better`,
      detail: `${joinWords(weak.map(nameProtection))}.`,
      button: 'Show Me',
    },
  ];
}

function findFaultyDevices(drivers: DriverInventoryResult | undefined): PcFinding[] {
  const problems = drivers?.problems ?? [];
  if (problems.length === 0) return [];
  const one = problems.length === 1;
  const noDriver = problems.every(({ errorCode }) => errorCode === 28);
  const what = noDriver ? 'no driver' : 'a problem';
  return [
    {
      id: 'devices',
      level: 'medium',
      section: 'drivers',
      count: problems.length,
      title: `${countInWords(problems.length)} ${one ? 'device has' : 'devices have'} ${what}`,
      detail: `${problems[0].deviceName}${one ? '' : ` and ${problems.length - 1} more`}.`,
      button: noDriver ? 'Find a Driver' : 'Show Me',
    },
  ];
}

function findBlueScreens(crashes: ReliabilitySnapshot | undefined): PcFinding[] {
  const count = crashes?.summary.bsodPowerCount ?? 0;
  if (count === 0) return [];
  return [
    {
      id: 'crashes',
      level: 'high',
      section: 'diagnostics',
      tab: 'reliability',
      count,
      title: `Windows crashed ${count === 1 ? 'once' : `${count} times`} this week`,
      detail: 'That was a blue screen or a sudden loss of power. See what caused it.',
      button: 'Show Me',
    },
  ];
}

function findFailingDrives(hardware: HardwareInventory | undefined): PcFinding[] {
  const failing = (hardware?.storage ?? []).filter(({ healthStatus }) => /^(warning|unhealthy)$/i.test(healthStatus));
  return failing.map(({ model }, index) => ({
    id: `drive:${index}`,
    level: 'high',
    section: 'hardware',
    count: 1,
    title: 'A drive may be failing',
    detail: `Windows reports a problem with ${model || 'one of your drives'}. Copy your important files now.`,
    button: 'Show Me',
  }));
}

/** Everything that is worth a look, the most urgent first. */
export function findWhatNeedsALook(
  { answers }: PcChecksState,
  disks: DiskItem[],
  isAdmin = true
): PcFinding[] {
  return [
    ...findFailingDrives(answers.hardware),
    ...findLowSpace(disks, answers.junk, isAdmin),
    ...findMissingFixes(answers.security),
    ...findWeakProtections(answers.security),
    ...findFaultyDevices(answers.drivers),
    ...findBlueScreens(answers.crashes),
  ].sort((a, b) => Number(b.level === 'high') - Number(a.level === 'high'));
}

/** What is fine, in a few words each. Only what a check has really confirmed. */
export function listWhatIsFine({ answers }: PcChecksState): string[] {
  const { security, crashes, hardware, drivers } = answers;
  const isProtected = (id: string) => security?.checks.find((check) => check.id === id)?.status === 'protected';
  const drives = hardware?.storage ?? [];
  const facts: Array<[boolean, string]> = [
    [isProtected('antivirus'), 'Virus protection is on'],
    [isProtected('firewall'), 'Firewall is on'],
    [isProtected('security-updates'), 'Windows gets security fixes'],
    [drives.length > 0 && drives.every((drive) => /^healthy$/i.test(drive.healthStatus)), 'Drives are healthy'],
    [
      crashes?.summary.bsodPowerCount === 0 && !crashes.unreadable.includes('bsod-power'),
      'No blue screens this week',
    ],
    [drivers?.summary.errors === 0, 'Every device works'],
  ];
  return facts.filter(([isFine]) => isFine).map(([, text]) => text);
}

/** What Windows gave no answer about, so that nobody takes it for good news. */
export function listWhatIsUnknown({ answers, runs }: PcChecksState, disks: DiskItem[]): string[] {
  const unknownProtections = (answers.security?.checks ?? []).filter(
    ({ id, status }) => status === 'unknown' && ['security-updates', 'antivirus', 'firewall'].includes(id)
  );
  // The free space comes with the live readings, long before the last check is done
  const isDone = CHECKS.every(({ name }) => runs[name]);
  const failedChecks = CHECKS.filter(({ name }) => runs[name]?.ok === false).map(({ name }) => name);
  const driveHealthUnknown = (answers.hardware?.storage ?? []).some(
    (d) => !/^(healthy|warning|unhealthy)$/i.test(String(d.healthStatus || ''))
  );
  const driveHealthMissing =
    !failedChecks.includes('drive health') &&
    ((Boolean(answers.hardware?.error) && (answers.hardware?.storage?.length ?? 0) === 0) ||
      driveHealthUnknown);
  return [
    ...failedChecks,
    ...(driveHealthMissing ? ['drive health'] : []),
    ...unknownProtections.map((check) => nameProtection(check).toLowerCase()),
    ...(answers.crashes?.unreadable.includes('bsod-power') ? ['blue screens'] : []),
    ...(answers.drivers?.summary.errors === null ? ['devices'] : []),
    ...(isDone && disks.length === 0 ? ['free space'] : []),
  ];
}
