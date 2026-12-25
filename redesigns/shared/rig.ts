/**
 * Everything a redesign needs from RigPulse, without any UI. It is built on the real code in src/lib.
 * README.md lists it as a table.
 */
import { useEffect, useMemo, useState } from 'react';
import { ApiRequestError } from '../../src/lib/api';
import { formatUptime, freeSpaceTone } from '../../src/lib/format';
import {
  PC_CHECK_COUNT,
  type PcFinding,
  checkPc,
  countInWords,
  findWhatNeedsALook,
  listWhatIsFine,
  listWhatIsUnknown,
  usePcChecks,
} from '../../src/lib/pcChecks';
import { SLOW_CHECK_SECONDS, closeSlowCheck, startSlowCheck, useSlowCheck } from '../../src/lib/useSlowCheck';
import { retryTelemetryStream, useDisks, useTelemetryStatus, useUptimeMinutes } from '../../src/lib/useTelemetry';
import type {
  ActiveSocketsSnapshot,
  AuditHistory,
  CuratedTweak,
  DefenderActionStatus,
  DefenderExclusionsSnapshot,
  DefenderThreatHistorySnapshot,
  DiskItem,
  FirewallAppRulesSnapshot,
  HealthReportExportResponse,
  IntegrityOverview,
  LastUpdateResult,
  NavSection,
  NetworkDiagSnapshot,
  OptimizerPreset,
  PowerPlansResponse,
  PrivacyAccessLogSnapshot,
  ReliabilitySnapshot,
  ScheduledTaskItem,
  SlowCheckResult,
  StartupItemsResponse,
  StorageAnalysisResult,
  StorageOverview,
  SystemProfile,
  ThirdPartyServiceItem,
  UpdaterStatus,
  WindowsOsInfo,
  WindowsUpdateDriver,
  WingetUpgradeItem,
} from '../../src/types/rigpulse';
import { type Route, go, lastUpdateStore, loadProfile, profileErrorStore, profileStore, routeStore, setTheme, themeStore, updaterStore } from './app-state';
import type { Theme } from './params';
import { type Resource, load, useCheck, useResource } from './resources';
import { type Tone, historyStore } from './signals';

export { SECTIONS } from './app-state';
export { type Undoable, act } from './actions';
export { type Found, useFinder } from './finder';
export { type Resource, useResource } from './resources';
export { type Signal, type SignalId, type Tone, resetPeaks, useSignals } from './signals';
export { type Scenario, type Theme, isLive, scenario } from './params';
export { checkAccountAgain, useAccount, usePersonalOffReason } from '../../src/lib/account';
export { useJobs } from '../../src/lib/useJobs';
export { useRunningApps, useUpdatingToVersion } from '../../src/lib/useTelemetry';
export { countInWords, type PcFinding } from '../../src/lib/pcChecks';
export * from '../../src/lib/format';
export type * from '../../src/types/rigpulse';

// ------------------------------------------------------------ is the PC fine?

export type Mood = 'checking' | 'clear' | 'look' | 'act' | 'unsure' | 'offline';

export interface Verdict {
  mood: Mood;
  title: string;
  text: string;
  findings: PcFinding[];
  fine: string[];
  unknown: string[];
  progress: { done: number; total: number };
  checkedAt: Date | null;
  checking: boolean;
  checkAgain(): void;
}

/** The same words and order as summarize in src/components/PcStatus.tsx. */
function summarize(done: number, findings: PcFinding[], fine: string[], unknown: string[]): Pick<Verdict, 'mood' | 'title' | 'text'> {
  if (done < PC_CHECK_COUNT) return { mood: 'checking', title: 'Checking your PC...', text: `${done} of ${PC_CHECK_COUNT} checks done.` };
  const text = `${countInWords(findings.length)} ${findings.length === 1 ? 'thing is' : 'things are'} worth a look.`;
  if (findings.some(({ level }) => level === 'high')) return { mood: 'act', title: 'Your PC needs attention.', text };
  if (unknown.length > 0) {
    if (findings.length > 0) return { mood: 'unsure', title: 'Not everything could be checked.', text };
    return fine.length > 0
      ? { mood: 'unsure', title: 'Not everything could be checked.', text: 'What RigPulse could check looks good.' }
      : { mood: 'unsure', title: 'Your PC could not be checked.', text: 'Try it again in a moment.' };
  }
  return findings.length > 0
    ? { mood: 'look', title: 'Your PC is fine.', text }
    : { mood: 'clear', title: 'Your PC is in good shape.', text: 'Nothing needs your attention.' };
}

function useFindings(): PcFinding[] {
  const checks = usePcChecks();
  const disks = useDisks();
  const isAdmin = useAdmin();
  return useMemo(() => findWhatNeedsALook(checks, disks, isAdmin), [checks, disks, isAdmin]);
}

export function useVerdict(): Verdict {
  const checks = usePcChecks();
  const disks = useDisks();
  const findings = useFindings();
  const { connected, error } = useConnection();
  return useMemo(() => {
    const fine = listWhatIsFine(checks);
    const unknown = listWhatIsUnknown(checks, disks);
    const runs = Object.values(checks.runs);
    const isOffline = !connected && error !== null;
    return {
      ...(isOffline ? { mood: 'offline' as const, title: 'RigPulse is not answering.', text: error } : summarize(runs.length, findings, fine, unknown)),
      findings,
      fine,
      unknown,
      progress: { done: runs.length, total: PC_CHECK_COUNT },
      checkedAt: runs.length === PC_CHECK_COUNT ? new Date(Math.min(...runs.map(({ at }) => at))) : null,
      checking: checks.running,
      checkAgain: () => void checkPc(undefined, { force: true }),
    };
  }, [checks, disks, findings, connected, error]);
}

/** What is worth a look on one screen, for a badge next to its name or a note at its top. */
export function useSectionFindings(section: NavSection): PcFinding[] {
  const findings = useFindings();
  return useMemo(() => findings.filter((finding) => finding.section === section), [findings, section]);
}

// ------------------------------------------------------------ the PC right now

const NO_THREADS: number[] = [];
/** How busy each thread of the processor is, 0 to 100. */
export const useThreads = (): number[] => historyStore.use().latest?.cpu.perCore ?? NO_THREADS;

/** Such as "5h 24m", or "—" before the first reading. */
export const useUptime = (): string => formatUptime(useUptimeMinutes());

export type Drive = DiskItem & { usedPct: number; freePct: number; tone: Tone };
const DRIVE_TONES = { emerald: 'ok', amber: 'warn', coral: 'hot' } as const;

export function useDrives(): Drive[] {
  const disks = useDisks();
  return useMemo(
    () =>
      disks.map((disk) => {
        const freePct = disk.totalBytes > 0 ? (disk.freeBytes / disk.totalBytes) * 100 : 100;
        return { ...disk, freePct, usedPct: 100 - freePct, tone: DRIVE_TONES[freeSpaceTone(freePct)] };
      }),
    [disks]
  );
}

export const useProfile = (): SystemProfile | null => profileStore.use();
export const useAdmin = (): boolean => Boolean(profileStore.use()?.isAdmin);
export const useUpdater = (): UpdaterStatus | null => updaterStore.use();
/** How the last update of RigPulse went, once after it. */
export const useLastUpdate = (): { result: LastUpdateResult | null; dismiss(): void } => ({ result: lastUpdateStore.use(), dismiss: () => lastUpdateStore.set(null) });

export function useConnection(): { connected: boolean; error: string | null; retry(): void } {
  const { connected, connectionError } = useTelemetryStatus();
  const profileError = profileErrorStore.use();
  return { connected, error: profileError ?? connectionError, retry };
}
function retry() {
  void loadProfile();
  void retryTelemetryStream();
}

// ------------------------------------------------------------ theme and place

export const useTheme = (): { theme: Theme; toggle(): void; set(theme: Theme): void } => ({
  theme: themeStore.use(),
  toggle: () => setTheme(themeStore.get() === 'dark' ? 'light' : 'dark'),
  set: setTheme,
});

export const useRoute = (): Route & { go: typeof go } => ({ ...routeStore.use(), go });

// ------------------------------------------------------------ why is it slow?

export interface Slow {
  running: boolean;
  /** Whole seconds. */
  elapsed: number;
  left: number;
  /** 0 to 1. */
  progress: number;
  result: SlowCheckResult | null;
  error: string | null;
  start(): void;
  /** Cancels a running check, or puts the result away. */
  close(): void;
}

export function useSlow(): Slow {
  const { startedAt, result, error } = useSlowCheck();
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (startedAt === null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [startedAt]);
  const seconds = startedAt === null ? 0 : Math.max(0, Math.min(SLOW_CHECK_SECONDS, (now - startedAt) / 1000));
  return {
    running: startedAt !== null,
    elapsed: Math.floor(seconds),
    left: startedAt === null ? 0 : Math.ceil(SLOW_CHECK_SECONDS - seconds),
    progress: seconds / SLOW_CHECK_SECONDS,
    result,
    error,
    start: () => void startSlowCheck(),
    close: closeSlowCheck,
  };
}

// ------------------------------------------------------------ what each screen shows

export const useHardware = () => useCheck('hardware');
export const useJunk = () => useCheck('junk');
export const useSecurity = () => useCheck('security');
export const useDrivers = () => useCheck('drivers');

export const useStorage = () => useResource<StorageOverview>('/api/storage/overview');
/** What is in a folder, the biggest first. Pass null to wait. */
export const useFolder = (path: string | null) => useResource<StorageAnalysisResult>(path && `/api/storage/analyze?path=${encodeURIComponent(path)}`);
export const usePowerPlans = () => useResource<PowerPlansResponse>('/api/optimizer/power-plans');
export const useTweaks = () => useResource<{ isAdmin: boolean; osInfo: WindowsOsInfo; tweaks: CuratedTweak[] }>('/api/optimizer/tweaks');
export function usePresets() {
  const profile = useProfile();
  // Which presets fit depends on the battery, so it waits until that is known
  return useResource<{ isAdmin: boolean; osInfo: WindowsOsInfo; presets: OptimizerPreset[] }>(profile && `/api/optimizer/presets?hasBattery=${profile.hasBattery ? 1 : 0}`);
}
export const useStartup = () => useResource<StartupItemsResponse>('/api/optimizer/startup');
export const useTasks = () => useResource<{ isAdmin: boolean; tasks: ScheduledTaskItem[] }>('/api/optimizer/tasks');
export const useServices = () => useResource<{ isAdmin: boolean; services: ThirdPartyServiceItem[] }>('/api/optimizer/services');
export const useThreats = () => useResource<DefenderThreatHistorySnapshot>('/api/security/threats');
export function useDefenderJob(): Resource<DefenderActionStatus> {
  const path = '/api/security/defender/scan-status';
  const job = useResource<DefenderActionStatus>(path);
  const running = job.data?.running;
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => void load(path), 1500);
    return () => window.clearInterval(timer);
  }, [running]);
  return job;
}
export const useFirewall = () => useResource<FirewallAppRulesSnapshot>('/api/security/firewall-rules');
export const useExclusions = () => useResource<DefenderExclusionsSnapshot>('/api/security/exclusions');
export const usePrivacy = () => useResource<PrivacyAccessLogSnapshot>('/api/security/privacy');
export const useIntegrity = () => useResource<IntegrityOverview>('/api/diagnostics/integrity');
export const useNetwork = () => useResource<NetworkDiagSnapshot>('/api/diagnostics/network');
export const useSockets = () => useResource<ActiveSocketsSnapshot>('/api/diagnostics/sockets');
export function useCrashes(days: 1 | 7 | 14 | 30 = 7): Resource<ReliabilitySnapshot> {
  const week = useCheck('crashes');
  const other = useResource<ReliabilitySnapshot>(days === 7 ? null : `/api/diagnostics/reliability?days=${days}`);
  return days === 7 ? week : other;
}
/** Asks Windows Update, which can take a minute on a real PC. So pass false until someone wants it. */
export const useWindowsUpdates = (enabled: boolean) => useResource<{ updates: WindowsUpdateDriver[]; scannedAt: string }>(enabled ? '/api/drivers/windows-updates' : null);
export const useWinget = (enabled: boolean) =>
  useResource<{
    wingetAvailable?: boolean;
    installUrl?: string;
    upgrades: WingetUpgradeItem[];
    unreadableCount: number;
    scannedAt: string;
    runningJob?: { action: string; packageId: string; startedAt: string } | null;
  }>(enabled ? '/api/drivers/winget' : null);
export const useHistory = () => useResource<AuditHistory>('/api/safety/audit');

// ------------------------------------------------------------ helpers

/** The question to ask if an undo was refused because the setting was changed again later. Otherwise null. */
export function needsConfirm(err: unknown): { message: string; newerCount: number } | null {
  if (!(err instanceof ApiRequestError) || !err.payload?.needsConfirm) return null;
  return { message: err.message, newerCount: Number(err.payload.newerCount) || 1 };
}

/** Saves what act.exportReport() gave as a file. */
export function saveReport({ content, contentType, filename }: HealthReportExportResponse): void {
  const url = URL.createObjectURL(new Blob([content], { type: contentType }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
