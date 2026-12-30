/**
 * Production bridge connecting the interactive 3D screens (`your-pc`: Overview, Hardware, Clean & Tune, Safety)
 * directly to DGC_RigPulse's real local backend (`src/lib/*`) with zero mock/demo code.
 */
import {
  type Dispatch,
  type SetStateAction,
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { checkAccountAgain, useAccount, usePersonalOffReason } from '../../lib/account';
import { ApiRequestError, apiGet, apiPost } from '../../lib/api';
import {
  formatBitrate,
  formatBytes,
  formatLinkSpeed,
  formatTransferRate,
  freeSpaceTone,
  joinWords,
  safeHttpsUrl,
} from '../../lib/format';
import {
  PC_CHECK_COUNT,
  type PcFinding,
  checkPc,
  countInWords,
  findWhatNeedsALook,
  getPcChecksSnapshot,
  listWhatIsFine,
  listWhatIsUnknown,
  recordPcCheckResult,
  usePcChecks,
} from '../../lib/pcChecks';
import { useJobs } from '../../lib/useJobs';
import { SLOW_CHECK_SECONDS, closeSlowCheck, startSlowCheck, useSlowCheck } from '../../lib/useSlowCheck';
import {
  beginUpdateRestart,
  refreshTelemetrySnapshot,
  retryTelemetryStream,
  useDisks,
  useRunningApps,
  useTelemetry,
  useTelemetryStatus,
  useUpdatingToVersion,
} from '../../lib/useTelemetry';
import type {
  AppProgram,
  AuditEntry,
  AuditHistory,
  CleanerScanResult,
  CleanerTarget,
  CuratedTweak,
  DefenderActionStatus,
  DefenderExclusionItem,
  DefenderExclusionsSnapshot,
  DefenderThreatDetectionItem,
  DefenderThreatHistorySnapshot,
  DiskItem,
  DriverInventoryResult,
  FirewallAppRuleItem,
  FirewallAppRulesSnapshot,
  HardwareInventory,
  HealthReportExportResponse,
  LinkedTab,
  NavSection,
  OptimizerPreset,
  PowerPlansResponse,
  PresetApplyResult,
  PrivacyAccessEntry,
  PrivacyAccessLogSnapshot,
  PrivacyCapabilityId,
  RevertAllResult,
  RevertResult,
  RunningApp,
  ScheduledTaskItem,
  SecurityCheckItem,
  SecurityCheckupSnapshot,
  SlowCheckAction,
  SlowCheckFinding,
  SlowCheckResult,
  StartupItem,
  StartupItemsResponse,
  StorageAnalysisResult,
  StorageOverview,
  SystemProfile,
  ThirdPartyServiceItem,
  UpdaterInstallState,
  UpdaterStatus,
  WindowsOsInfo,
} from '../../types/rigpulse';

export {
  checkAccountAgain,
  countInWords,
  formatBitrate,
  formatBytes,
  formatTransferRate,
  joinWords,
  safeHttpsUrl,
  useAccount,
  useJobs,
  usePersonalOffReason,
  useRunningApps,
  useUpdatingToVersion,
};
export type {
  AuditEntry,
  AuditHistory,
  CleanerTarget,
  DefenderActionStatus,
  DefenderExclusionItem,
  DefenderExclusionsSnapshot,
  DefenderThreatDetectionItem,
  DefenderThreatHistorySnapshot,
  FirewallAppRuleItem,
  FirewallAppRulesSnapshot,
  HardwareInventory,
  HealthReportExportResponse,
  LinkedTab,
  NavSection,
  OptimizerPreset,
  PcFinding,
  PrivacyAccessEntry,
  PrivacyAccessLogSnapshot,
  PrivacyCapabilityId,
  RevertAllResult,
  RunningApp,
  ScheduledTaskItem,
  SecurityCheckItem,
  SecurityCheckupSnapshot,
  SlowCheckAction,
  SlowCheckFinding,
  SlowCheckResult,
  StartupItem,
  ThirdPartyServiceItem,
  UpdaterStatus,
};

export interface YourPcContextValue {
  section: NavSection;
  tab?: LinkedTab;
  profile: SystemProfile | null;
  appConnectionError: string | null;
  onRetry: () => void;
  onNavigate: (section: NavSection, tab?: LinkedTab) => void;
  updater: UpdaterStatus | null;
  onUpdaterChange: Dispatch<SetStateAction<UpdaterStatus | null>>;
}

export const YourPcContext = createContext<YourPcContextValue>({
  section: 'overview',
  tab: undefined,
  profile: null,
  appConnectionError: null,
  onRetry: () => {},
  onNavigate: () => {},
  updater: null,
  onUpdaterChange: () => {},
});

let latestProfile: SystemProfile | null = null;
/** Keeps the module-level profile mirror in sync so `act.applyPreset` matches `usePresets`'s battery flag. */
export function syncBridgeProfile(profile: SystemProfile | null): void {
  latestProfile = profile;
}

// ------------------------------------------------------------ updater sync & polling

let latestUpdater: UpdaterStatus | null = null;
let updaterSetter: Dispatch<SetStateAction<UpdaterStatus | null>> | null = null;
let updaterSubscribers = 0;
let updaterSeq = 0;
let autoCheckSeq = 0;
let installToken = 0;
let installPending = false;
let mountUpdaterAbort: AbortController | null = null;
let updaterPollActive = false;
let updaterPollSession = 0;
let updaterPollTimer: number | null = null;
let updaterPollAbort: AbortController | null = null;

/** Keeps the module-level updater mirror and setter in sync with `App.tsx`'s updater state. */
export function syncBridgeUpdater(
  updater: UpdaterStatus | null,
  onUpdaterChange: Dispatch<SetStateAction<UpdaterStatus | null>>
): void {
  latestUpdater = updater;
  updaterSetter = onUpdaterChange;
}

function applyUpdaterTransform(fn: (prev: UpdaterStatus | null) => UpdaterStatus | null): void {
  updaterSetter?.((prev) => {
    const next = fn(prev);
    latestUpdater = next;
    return next;
  });
}

function applyUpdaterSnapshot(res: UpdaterStatus, reqAutoSeq: number): void {
  applyUpdaterTransform((prev) => {
    if (prev && reqAutoSeq < autoCheckSeq) {
      return { ...res, autoCheckUpdates: prev.autoCheckUpdates };
    }
    return res;
  });
}

function stopUpdaterPolling(): void {
  updaterPollActive = false;
  updaterPollSession += 1;
  if (updaterPollTimer !== null) {
    window.clearTimeout(updaterPollTimer);
    updaterPollTimer = null;
  }
  if (updaterPollAbort) {
    updaterPollAbort.abort();
    updaterPollAbort = null;
  }
}

function startUpdaterPolling(): void {
  if (updaterPollActive) return;
  updaterPollActive = true;
  const session = ++updaterPollSession;

  const scheduleNext = () => {
    if (!updaterPollActive || updaterPollSession !== session) return;
    updaterPollTimer = window.setTimeout(() => {
      updaterPollTimer = null;
      void runPoll();
    }, 500);
  };

  const runPoll = async () => {
    if (!updaterPollActive || updaterPollSession !== session) return;
    const controller = new AbortController();
    updaterPollAbort = controller;
    const reqAutoSeq = autoCheckSeq;
    const statusSeq = updaterSeq;
    try {
      const res = await apiGet<UpdaterStatus>('/api/updater/status', controller.signal);
      if (
        !controller.signal.aborted &&
        updaterPollActive &&
        updaterPollSession === session &&
        statusSeq === updaterSeq
      ) {
        applyUpdaterSnapshot(res, reqAutoSeq);
      }
    } catch {
      // Expected briefly when server hands off to installer/restarts
    } finally {
      if (updaterPollAbort === controller) updaterPollAbort = null;
      scheduleNext();
    }
  };

  scheduleNext();
}

/**
 * Reads `App.tsx`'s updater status, asks `/api/updater/status` again when Safety opens (so checks older
 * than 15 minutes refresh as promised in `docs/CODE_SIGNING.md`), and polls every 500 ms while a download
 * or verification is running.
 */
export function useUpdater(): UpdaterStatus | null {
  const { updater, onUpdaterChange } = useContext(YourPcContext);
  const updatingToVersion = useUpdatingToVersion();

  useEffect(() => {
    syncBridgeUpdater(updater, onUpdaterChange);
    updaterSubscribers += 1;
    if (updaterSubscribers === 1 && !installPending) {
      mountUpdaterAbort?.abort();
      const controller = new AbortController();
      mountUpdaterAbort = controller;
      const reqAutoSeq = autoCheckSeq;
      const statusSeq = ++updaterSeq;
      apiGet<UpdaterStatus>('/api/updater/status', controller.signal)
        .then((res) => {
          if (!controller.signal.aborted && updaterSubscribers > 0 && statusSeq === updaterSeq) {
            applyUpdaterSnapshot(res, reqAutoSeq);
          }
        })
        .catch(() => {
          // Offline or disabled — keep existing state
        });
    }
    return () => {
      updaterSubscribers = Math.max(0, updaterSubscribers - 1);
      if (updaterSubscribers === 0) {
        mountUpdaterAbort?.abort();
        mountUpdaterAbort = null;
        if (!installPending) stopUpdaterPolling();
      }
    };
    // Mount/unmount lifecycle only; updater updates flow via context
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onUpdaterChange]);

  const installPhase = updater?.installState.phase ?? 'idle';
  useEffect(() => {
    if (updatingToVersion) {
      stopUpdaterPolling();
      return;
    }
    if (installPhase === 'downloading' || installPhase === 'verifying') {
      startUpdaterPolling();
    } else if (!installPending) {
      stopUpdaterPolling();
    }
  }, [installPhase, updatingToVersion]);

  return updater;
}

export type Mood = 'checking' | 'clear' | 'look' | 'act' | 'unsure' | 'offline';
export type SignalId = 'cpu' | 'memory' | 'gpu' | 'disk' | 'network';
export type Tone = 'ok' | 'warn' | 'hot';

export interface Signal {
  id: SignalId;
  label: string;
  value: string;
  amount: string;
  unit: string;
  note: string;
  load: number | null;
  tone: Tone;
  history: number[];
  max: number;
  peak: string;
  average: string | null;
  details: Array<[string, string]>;
}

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

export interface Slow {
  running: boolean;
  elapsed: number;
  left: number;
  progress: number;
  result: SlowCheckResult | null;
  error: string | null;
  start(): void;
  close(): void;
}

export type Drive = DiskItem & { usedPct: number; freePct: number; tone: Tone };

export interface Resource<T> {
  data?: T;
  error?: string;
  loading: boolean;
  reload(): void;
}

/** An action that can be undone also says which entry of the history undoes it: `act.undo(undoIds)`. */
export interface Undoable {
  /** Null if nothing changed, or if it made several changes. Then `undoIds` has all of them. */
  undoId: string | null;
  /** Newest first. `act.undo(undoIds)` takes them back one after another. */
  undoIds: string[];
}

// ------------------------------------------------------------ verdict & findings

function summarize(done: number, findings: PcFinding[], fine: string[], unknown: string[]): Pick<Verdict, 'mood' | 'title' | 'text'> {
  if (done < PC_CHECK_COUNT) {
    return { mood: 'checking', title: 'Checking your PC...', text: `${done} of ${PC_CHECK_COUNT} checks done.` };
  }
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

export function useProfile(): SystemProfile | null {
  return useContext(YourPcContext).profile;
}

export function useAdmin(): boolean {
  return Boolean(useProfile()?.isAdmin);
}

export function useRoute() {
  const { section, tab, onNavigate } = useContext(YourPcContext);
  return { section, tab, go: onNavigate };
}

export function useConnection(): { connected: boolean; error: string | null; retry(): void } {
  const { appConnectionError, onRetry } = useContext(YourPcContext);
  const { connected, connectionError, updatingToVersion } = useTelemetryStatus();
  const retry = useCallback(() => {
    onRetry();
    void retryTelemetryStream();
  }, [onRetry]);
  if (updatingToVersion) return { connected: true, error: null, retry };
  return { connected, error: appConnectionError ?? connectionError, retry };
}

function useFindings(): PcFinding[] {
  const checks = usePcChecks();
  const disks = useDisks();
  const isAdmin = useAdmin();
  return useMemo(() => findWhatNeedsALook(checks, disks, isAdmin), [checks, disks, isAdmin]);
}

export function useSectionFindings(section: NavSection): PcFinding[] {
  const findings = useFindings();
  return useMemo(() => findings.filter((f) => f.section === section), [findings, section]);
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

// ------------------------------------------------------------ live telemetry & drives

const DRIVE_TONES = { emerald: 'ok', amber: 'warn', coral: 'hot' } as const;
const NO_THREADS: number[] = [];

export function useThreads(): number[] {
  const { telemetry } = useTelemetry();
  return telemetry?.cpu.perCore ?? NO_THREADS;
}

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

const LABELS: Record<SignalId, string> = { cpu: 'Processor', memory: 'Memory', gpu: 'Graphics', disk: 'Drives', network: 'Network' };
const toneFor = (value: number, warn: number, hot: number): Tone => (value >= hot ? 'hot' : value >= warn ? 'warn' : 'ok');
const chartTop = (values: number[], atLeast: number) => Math.max(atLeast, ...values.map((value) => value * 1.15));
function split(value: string): { value: string; amount: string; unit: string } {
  const [, amount = value, unit = ''] = /^([\d.,]+)\s*(.*)$/.exec(value) ?? [];
  return { value, amount, unit };
}
const avgOf = (arr: number[]) => (arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);

export function useSignals(): Signal[] {
  const { telemetry, cpuHistory, ramHistory, gpuHistory, diskIoHistory, netIoHistory, sessionPeaks } = useTelemetry();
  const profile = useProfile();
  return useMemo(() => {
    if (!telemetry) {
      return (['cpu', 'memory', 'gpu', 'disk', 'network'] as SignalId[]).map((id) => ({
        id,
        label: LABELS[id],
        value: '—',
        amount: '—',
        unit: '',
        note: '',
        load: null,
        tone: 'ok',
        history: [],
        max: id === 'disk' ? 10 * 1024 * 1024 : id === 'network' ? 10_000_000 : 100,
        peak: '—',
        average: null,
        details: [],
      }));
    }
    const { cpu, memory, gpu, diskIo, networkIo } = telemetry;
    const percent = (v: number) => `${Math.round(v)}%`;
    const share = networkIo?.linkSpeedBps ? networkIo.totalBitsPerSec / networkIo.linkSpeedBps : 0;
    const hasGpu = gpu.utilizationPct !== null;
    const top = (p: string): [string, string] => ['Highest so far', p];
    const peak = {
      cpu: percent(sessionPeaks.cpuPeakPct),
      memory: percent(sessionPeaks.ramPeakPct),
      gpu: hasGpu && sessionPeaks.gpuPeakPct !== null ? percent(sessionPeaks.gpuPeakPct) : '—',
      disk: formatTransferRate(sessionPeaks.diskPeakBytesPerSec),
      network: formatBitrate(sessionPeaks.netPeakBitsPerSec),
    };
    return [
      {
        id: 'cpu',
        label: LABELS.cpu,
        ...split(percent(cpu.totalPct)),
        load: cpu.totalPct,
        note: profile?.cpuMaxMhz ? `${(profile.cpuMaxMhz / 1000).toFixed(1)} GHz` : '',
        tone: toneFor(cpu.totalPct, 60, 85),
        history: cpuHistory,
        max: 100,
        peak: peak.cpu,
        average: percent(avgOf(cpuHistory)),
        details: [top(peak.cpu), ['Average', percent(avgOf(cpuHistory))], ['Threads', String(cpu.perCore.length)]],
      },
      {
        id: 'memory',
        label: LABELS.memory,
        ...split(percent(memory.usedPct)),
        load: memory.usedPct,
        note: `${formatBytes(memory.freeBytes)} free`,
        tone: toneFor(memory.usedPct, 70, 88),
        history: ramHistory,
        max: 100,
        peak: peak.memory,
        average: percent(avgOf(ramHistory)),
        details: [
          top(peak.memory),
          ['In use', `${formatBytes(memory.usedBytes)} of ${formatBytes(memory.totalBytes, 0)}`],
          ['Kept ready for apps', formatBytes(memory.cachedBytes)],
        ],
      },
      {
        id: 'gpu',
        label: LABELS.gpu,
        ...split(hasGpu ? percent(gpu.utilizationPct ?? 0) : '—'),
        load: gpu.utilizationPct,
        note: gpu.tempC !== null ? `${gpu.tempC}°C` : '',
        tone: toneFor(gpu.utilizationPct ?? 0, 75, 92),
        history: gpuHistory,
        max: 100,
        peak: peak.gpu,
        average: hasGpu ? percent(avgOf(gpuHistory)) : null,
        details: [
          top(peak.gpu),
          ['Its own memory', gpu.vramUsedMb !== null && gpu.vramTotalMb ? `${(gpu.vramUsedMb / 1024).toFixed(1)} of ${Math.round(gpu.vramTotalMb / 1024)} GB` : '—'],
          ['Driver', profile?.gpus[0]?.driverVersion ?? '—'],
        ],
      },
      {
        id: 'disk',
        label: LABELS.disk,
        ...split(formatTransferRate(diskIo?.totalBytesPerSec ?? 0)),
        load: diskIo?.activePct ?? null,
        note: diskIo?.activePct == null ? '' : `${diskIo.activePct}% busy`,
        tone: toneFor(diskIo?.activePct ?? 0, 60, 85),
        history: diskIoHistory,
        max: chartTop(diskIoHistory, 10 * 1024 * 1024),
        peak: peak.disk,
        average: formatTransferRate(avgOf(diskIoHistory)),
        details: [top(peak.disk), ['Reading', formatTransferRate(diskIo?.readBytesPerSec ?? 0)], ['Writing', formatTransferRate(diskIo?.writeBytesPerSec ?? 0)]],
      },
      {
        id: 'network',
        label: LABELS.network,
        ...split(formatBitrate(networkIo?.totalBitsPerSec ?? 0)),
        load: networkIo?.linkSpeedBps ? Math.min(100, share * 100) : null,
        note: networkIo?.linkSpeedBps ? formatLinkSpeed(networkIo.linkSpeedBps) : '',
        tone: toneFor(share, 0.6, 0.85),
        history: netIoHistory,
        max: chartTop(netIoHistory, 10_000_000),
        peak: peak.network,
        average: formatBitrate(avgOf(netIoHistory)),
        details: [top(peak.network), ['Download', formatBitrate(networkIo?.rxBitsPerSec ?? 0)], ['Upload', formatBitrate(networkIo?.txBitsPerSec ?? 0)]],
      },
    ];
  }, [telemetry, cpuHistory, ramHistory, gpuHistory, diskIoHistory, netIoHistory, sessionPeaks, profile]);
}

// ------------------------------------------------------------ slow check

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

// ------------------------------------------------------------ shared GET resource cache

interface ResourceEntry {
  data?: unknown;
  error?: string;
  loading: boolean;
}

interface ResourceSlot {
  entry: ResourceEntry;
  listeners: Set<() => void>;
  users: number;
  isOld: boolean;
  asked: number;
  running: Promise<boolean> | null;
}

const resourceSlots = new Map<string, ResourceSlot>();
const EMPTY_ENTRY: ResourceEntry = { loading: false };
const NOOP_SUB = () => () => {};

function getOrCreateSlot(path: string): ResourceSlot {
  let slot = resourceSlots.get(path);
  if (!slot) {
    slot = {
      entry: { loading: false },
      listeners: new Set(),
      users: 0,
      isOld: true,
      asked: 0,
      running: null,
    };
    resourceSlots.set(path, slot);
  }
  return slot;
}

function setSlotEntry(slot: ResourceSlot, next: ResourceEntry): void {
  slot.entry = next;
  slot.listeners.forEach((notify) => notify());
}

function peekResource<T>(path: string): T | undefined {
  return resourceSlots.get(path)?.entry.data as T | undefined;
}

function loadResource(path: string): Promise<boolean> {
  const slot = getOrCreateSlot(path);
  const mine = ++slot.asked;
  slot.isOld = false;
  setSlotEntry(slot, { data: slot.entry.data, loading: true });
  let ok = false;
  const run = apiGet<unknown>(path)
    .then(
      (data): ResourceEntry => {
        ok = true;
        return { data, loading: false };
      },
      (err): ResourceEntry => ({
        data: slot.entry.data,
        error: err instanceof Error ? err.message : 'That did not work.',
        loading: false,
      })
    )
    .then((next) => {
      if (mine !== slot.asked) return false;
      slot.running = null;
      if (next.error && next.data === undefined && slot.users === 0) {
        slot.isOld = true;
      }
      setSlotEntry(slot, next);
      return ok;
    });
  slot.running = run;
  return run;
}

/** Refreshes mounted resources matching any prefix and marks unmounted ones stale for next visit. */
export async function refreshResources(...prefixes: string[]): Promise<void> {
  const waiting: Array<Promise<boolean>> = [];
  for (const [path, slot] of resourceSlots) {
    if (!prefixes.some((prefix) => path.startsWith(prefix))) continue;
    slot.isOld = true;
    if (slot.users > 0) waiting.push(loadResource(path));
  }
  await Promise.all(waiting);
}

/** Marks matching cached resources stale so the next screen visit fetches fresh Windows state. */
export function markResourcesStale(...prefixes: string[]): void {
  for (const [path, slot] of resourceSlots) {
    if (prefixes.length === 0 || prefixes.some((prefix) => path.startsWith(prefix))) {
      slot.isOld = true;
    }
  }
}

export function useResource<T>(path: string | null): Resource<T> {
  const slot = path === null ? null : getOrCreateSlot(path);
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!slot) return NOOP_SUB();
      slot.listeners.add(notify);
      return () => {
        slot.listeners.delete(notify);
      };
    },
    [slot]
  );
  const entry = useSyncExternalStore(subscribe, () => (slot ? slot.entry : EMPTY_ENTRY));

  useEffect(() => {
    if (!slot || path === null) return;
    slot.users += 1;
    if (slot.isOld && !slot.running) void loadResource(path);
    return () => {
      slot.users = Math.max(0, slot.users - 1);
      if (slot.users === 0 && slot.entry.error && slot.entry.data === undefined) {
        slot.isOld = true;
      }
    };
  }, [slot, path]);

  const reload = useCallback(() => {
    if (path !== null) void loadResource(path);
  }, [path]);

  const loading = entry.loading || (slot !== null && entry.data === undefined && entry.error === undefined);
  return { data: entry.data as T | undefined, error: entry.error, loading, reload };
}

// ------------------------------------------------------------ shared check resources (hydrated by pcChecks)

type CheckKey = 'security' | 'junk' | 'drivers' | 'hardware';
interface CheckAnswers {
  security: SecurityCheckupSnapshot;
  junk: CleanerScanResult;
  drivers: DriverInventoryResult;
  hardware: HardwareInventory;
}
const CHECK_META: Record<CheckKey, { section: NavSection; name: string; path: string }> = {
  security: { section: 'security', name: 'security', path: '/api/security/checkup' },
  junk: { section: 'cleaner', name: 'junk files', path: '/api/cleaner/scan' },
  drivers: { section: 'drivers', name: 'drivers', path: '/api/drivers/inventory' },
  hardware: { section: 'hardware', name: 'drive health', path: '/api/hardware' },
};
const STALE_MS = 60_000;

interface LoadState { loading: boolean; error?: string; errorAt?: number }
const checkMetaState: Record<CheckKey, LoadState> = {
  security: { loading: false },
  junk: { loading: false },
  drivers: { loading: false },
  hardware: { loading: false },
};
const checkAsked: Record<CheckKey, number> = { security: 0, junk: 0, drivers: 0, hardware: 0 };
const metaListeners = new Set<() => void>();
const notifyMeta = () => metaListeners.forEach((l) => l());
const subMeta = (l: () => void) => { metaListeners.add(l); return () => { metaListeners.delete(l); }; };

async function runCheck(key: CheckKey, fresh = false): Promise<void> {
  const { section, path } = CHECK_META[key];
  const mine = ++checkAsked[key];
  checkMetaState[key] = { loading: true };
  notifyMeta();
  try {
    const answer = await apiGet<unknown>(key === 'hardware' && fresh ? `${path}?refresh=1` : path);
    if (mine !== checkAsked[key]) return;
    const data = key === 'hardware' ? (answer as { hardware: HardwareInventory }).hardware : answer;
    if (key === 'hardware') {
      const hw = data as HardwareInventory;
      if (hw.error && hw.storage.length === 0) throw new Error(hw.error);
    }
    recordPcCheckResult(section, { [key]: data });
    checkMetaState[key] = { loading: false };
    notifyMeta();
  } catch (err) {
    if (mine !== checkAsked[key]) return;
    checkMetaState[key] = {
      loading: false,
      error: err instanceof Error ? err.message : 'That did not work.',
      errorAt: Date.now(),
    };
    notifyMeta();
  }
}

function useCheckResource<K extends CheckKey>(key: K): Resource<CheckAnswers[K]> {
  const { answers, runs, running } = usePcChecks();
  const { loading, error, errorAt } = useSyncExternalStore(subMeta, () => checkMetaState[key]);
  const run = runs[CHECK_META[key].name];
  useEffect(() => {
    const snap = getPcChecksSnapshot();
    const curRun = snap.runs[CHECK_META[key].name];
    const isFresh = curRun?.ok && Date.now() - curRun.at < STALE_MS;
    if (snap.running) return;
    if (curRun?.ok === false) return;
    if (!isFresh && !checkMetaState[key].loading) void runCheck(key);
  }, [key, running]);
  const reload = useCallback(() => void runCheck(key, true), [key]);
  const data = answers[key] as CheckAnswers[K] | undefined;
  const freshError =
    error && !(run?.ok && errorAt !== undefined && run.at >= errorAt)
      ? error
      : undefined;
  const hwPartialError =
    key === 'hardware' &&
    data !== undefined &&
    typeof (data as HardwareInventory).error === 'string' &&
    (data as HardwareInventory).error!.trim().length > 0
      ? (data as HardwareInventory).error!.trim()
      : undefined;
  const effectiveError =
    freshError ??
    hwPartialError ??
    (run?.ok === false && data === undefined && !loading
      ? `RigPulse could not read ${CHECK_META[key].name}. Try again.`
      : undefined);
  return {
    data,
    error: effectiveError,
    loading: loading || (data === undefined && effectiveError === undefined),
    reload,
  };
}

export const useHardware = () => useCheckResource('hardware');
export const useJunk = () => useCheckResource('junk');
export const useSecurity = () => useCheckResource('security');
export const useDrivers = () => useCheckResource('drivers');

export const useStorage = () => useResource<StorageOverview>('/api/storage/overview');
export const useFolder = (path: string | null) =>
  useResource<StorageAnalysisResult>(path ? `/api/storage/analyze?path=${encodeURIComponent(path)}` : null);
export const usePowerPlans = () => useResource<PowerPlansResponse>('/api/optimizer/power-plans');
export const useTweaks = () =>
  useResource<{ isAdmin: boolean; osInfo: WindowsOsInfo; tweaks: CuratedTweak[] }>('/api/optimizer/tweaks');
export function usePresets() {
  const profile = useProfile();
  return useResource<{ isAdmin: boolean; osInfo: WindowsOsInfo; presets: OptimizerPreset[] }>(
    profile ? `/api/optimizer/presets?hasBattery=${profile.hasBattery ? 1 : 0}` : null
  );
}
export const useStartup = () => useResource<StartupItemsResponse>('/api/optimizer/startup');
export const useTasks = () => useResource<{ isAdmin: boolean; tasks: ScheduledTaskItem[] }>('/api/optimizer/tasks');
export const useServices = () =>
  useResource<{ isAdmin: boolean; services: ThirdPartyServiceItem[] }>('/api/optimizer/services');

const SCAN_STATUS = '/api/security/defender/scan-status';
let defenderActionActive = false;
let defenderPollUsers = 0;
let defenderPollTimer: number | null = null;

function stopDefenderPolling(): void {
  if (defenderPollTimer !== null) {
    window.clearInterval(defenderPollTimer);
    defenderPollTimer = null;
  }
}

export const useThreats = () => useResource<DefenderThreatHistorySnapshot>('/api/security/threats');
export function useDefenderJob(): Resource<DefenderActionStatus> {
  const job = useResource<DefenderActionStatus>(SCAN_STATUS);
  const running = Boolean(job.data?.running);
  const wasRunning = useRef(false);

  useEffect(() => {
    if (wasRunning.current && !running && !defenderActionActive) {
      void Promise.all([refreshResources('/api/security/threats'), runCheck('security')]);
    }
    wasRunning.current = running;
  }, [running]);

  useEffect(() => {
    if (!running) return;
    defenderPollUsers += 1;
    if (defenderPollUsers === 1 && defenderPollTimer === null) {
      defenderPollTimer = window.setInterval(() => {
        if (!defenderActionActive) void loadResource(SCAN_STATUS);
      }, 1500);
    }
    return () => {
      defenderPollUsers = Math.max(0, defenderPollUsers - 1);
      if (defenderPollUsers === 0) stopDefenderPolling();
    };
  }, [running]);

  return job;
}
export const useFirewall = () => useResource<FirewallAppRulesSnapshot>('/api/security/firewall-rules');
export const useExclusions = () => useResource<DefenderExclusionsSnapshot>('/api/security/exclusions');
export const useHistory = () => useResource<AuditHistory>('/api/safety/audit');

// ------------------------------------------------------------ helpers

/** The question to ask if an undo was refused because the setting was changed again later. Otherwise null. */
export function needsConfirm(err: unknown): { message: string; newerCount: number } | null {
  if (!(err instanceof ApiRequestError) || !err.payload?.needsConfirm) return null;
  return { message: err.message, newerCount: Number(err.payload.newerCount) || 1 };
}

/** Saves what `act.exportReport()` gave as a local file. */
export function saveReport({ content, contentType, filename }: HealthReportExportResponse): void {
  const url = URL.createObjectURL(new Blob([content], { type: contentType }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// ------------------------------------------------------------ real backend actions

const HISTORY = '/api/safety/audit';
const OPTIMIZER = '/api/optimizer/';
const TWEAKS = [`${OPTIMIZER}tweaks`, `${OPTIMIZER}presets`, `${OPTIMIZER}power-plans`];

interface After {
  paths?: string[];
  checks?: CheckKey[];
  readings?: boolean;
}

async function catchUp({ paths = [], checks = [], readings }: After): Promise<void> {
  await Promise.all([
    loadResource(HISTORY),
    refreshResources(...paths),
    ...checks.map((key) => runCheck(key)),
    readings ? refreshTelemetrySnapshot() : null,
  ]);
}

async function change<T>(run: () => Promise<T>, after: After): Promise<T> {
  try {
    const result = await run();
    await catchUp(after);
    return result;
  } catch (err) {
    void catchUp(after);
    throw err;
  }
}

async function undoable<T extends object>(
  run: () => Promise<T>,
  after: After,
  isIt: (entry: AuditEntry) => boolean
): Promise<T & Undoable> {
  // Always read the latest audit log before the change so pre-existing entries from Safety & Updates are never misattributed.
  // If that pre-read fails, skip in-place undoIds rather than sweeping unrelated historical entries (Safety & Updates still has Undo).
  const preReadOk = await loadResource(HISTORY);
  const known = preReadOk ? new Set(peekResource<AuditHistory>(HISTORY)?.entries.map(({ id }) => id)) : null;
  const result = await change(run, after);
  if (!known) {
    return { ...result, undoId: null, undoIds: [] };
  }
  const undoIds = (peekResource<AuditHistory>(HISTORY)?.entries ?? [])
    .filter((entry) => !known.has(entry.id) && entry.reversible && entry.status === 'applied' && isIt(entry))
    .map(({ id }) => id);
  return { ...result, undoId: undoIds.length === 1 ? undoIds[0] : null, undoIds };
}

const pointAt = ({ pid, name, startTime }: AppProgram) => ({
  pid,
  expectedName: name,
  ...(startTime && { expectedStartTime: startTime }),
});
const mainPrograms = ({ programs }: RunningApp) => programs.filter(({ isMain }) => isMain);
const pause = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

/** Starts a job of Windows Defender and waits until it finishes. `useDefenderJob()` follows it meanwhile. */
async function runDefender(action: 'quick-scan' | 'update-definitions'): Promise<DefenderActionStatus> {
  defenderActionActive = true;
  try {
    return await change(
      async () => {
        await apiPost('/api/security/defender/action', { action });
        let consecutiveFailures = 0;
        for (;;) {
          const ok = await loadResource(SCAN_STATUS);
          if (ok) {
            consecutiveFailures = 0;
            const status = peekResource<DefenderActionStatus>(SCAN_STATUS);
            if (status && !status.running) return status;
          } else {
            consecutiveFailures += 1;
            if (consecutiveFailures >= 5) {
              throw new Error('Lost connection while checking Windows Defender progress.');
            }
          }
          await pause(1500);
        }
      },
      { paths: ['/api/security/threats'], checks: ['security'] }
    );
  } finally {
    defenderActionActive = false;
  }
}

export const act = {
  closeApp: (app: RunningApp) =>
    change(
      async () => {
        for (const program of mainPrograms(app)) {
          await apiPost('/api/processes/terminate', pointAt(program));
        }
      },
      { paths: ['/api/diagnostics/sockets'], readings: true }
    ),

  clean: (targetIds: string[]) =>
    change(
      () =>
        apiPost<{
          totalBytesFreed: number;
          totalFilesDeleted: number;
          totalSkipped: number;
          outcomes: Array<{
            id: string;
            name: string;
            ok: boolean;
            bytesFreed: number;
            filesDeleted: number;
            skipped: number;
            error?: string | null;
          }>;
        }>('/api/cleaner/clean', { targetIds }),
      { paths: ['/api/storage/'], checks: ['junk'], readings: true }
    ),

  openFolder: (path: string, selectFile = false) =>
    apiPost<{ openedPath: string }>('/api/storage/open-explorer', { path, selectFile }),

  setTweak: (id: string, on: boolean) =>
    undoable(
      () =>
        apiPost<{ value: number | null; rebootRequired: boolean }>('/api/optimizer/tweaks', {
          id,
          mode: on ? 'recommended' : 'default',
        }),
      { paths: [...TWEAKS, '/api/diagnostics/integrity'] },
      (entry) => entry.category === 'tweak' && entry.target === id
    ),

  setPowerPlan: (guid: string) =>
    undoable(
      () => apiPost<object>('/api/optimizer/power-plans', { guid }),
      { paths: TWEAKS },
      (entry) => entry.action === 'set-power-plan'
    ),

  unlockUltimatePlan: () =>
    undoable(
      () => apiPost<{ message: string }>('/api/optimizer/power-plans/unlock-ultimate', { activate: false }),
      { paths: TWEAKS },
      (entry) => entry.action === 'unlock-ultimate-power'
    ),

  applyPreset: (presetId: string) =>
    undoable(
      () =>
        apiPost<PresetApplyResult>('/api/optimizer/presets/apply', {
          presetId,
          hasBattery: Boolean(latestProfile?.hasBattery),
        }),
      { paths: [...TWEAKS, '/api/diagnostics/integrity'] },
      (entry) => entry.category === 'tweak' || entry.category === 'power'
    ),

  saveProfile: (profile: {
    title: string;
    description: string;
    tweakIds: string[];
    preferredPlan: 'high' | 'balanced' | null;
  }) =>
    change(
      () => apiPost<{ profile: OptimizerPreset }>('/api/optimizer/presets/custom', profile),
      { paths: [`${OPTIMIZER}presets`] }
    ),

  importProfile: (parsedFile: Record<string, unknown>) =>
    change(
      () => apiPost<{ profile: OptimizerPreset; unknownTweakIds: string[] }>('/api/optimizer/presets/custom/import', parsedFile),
      { paths: [`${OPTIMIZER}presets`] }
    ),

  deleteProfile: (id: string) =>
    change(
      () => apiPost<object>('/api/optimizer/presets/custom/delete', { id }),
      { paths: [`${OPTIMIZER}presets`] }
    ),

  setStartup: ({ scope, runKey, name }: StartupItem, enabled: boolean) =>
    undoable(
      () => apiPost<object>('/api/optimizer/startup/toggle', { scope, runKey, name, enabled }),
      { paths: [`${OPTIMIZER}startup`] },
      (entry) => entry.category === 'startup'
    ),

  setTask: ({ taskPath, taskName }: ScheduledTaskItem, enabled: boolean) =>
    undoable(
      () => apiPost<object>('/api/optimizer/tasks/toggle', { taskPath, taskName, enabled }),
      { paths: [`${OPTIMIZER}tasks`] },
      (entry) => entry.category === 'task'
    ),

  setService: ({ name }: ThirdPartyServiceItem, startType: ThirdPartyServiceItem['startType']) =>
    undoable(
      () => apiPost<object>('/api/optimizer/services/mode', { name, startType }),
      { paths: [`${OPTIMIZER}services`] },
      (entry) => entry.category === 'service'
    ),

  undo: async (id: string | string[], force = false, onReverted?: (revertedIds: string[]) => void) => {
    const ids = Array.isArray(id) ? id : [id];
    const entries = peekResource<AuditHistory>(HISTORY)?.entries.filter((entry) => ids.includes(entry.id));
    const isSecurity = !entries || entries.some(({ category }) => category === 'security');
    const alreadyReverted = new Set<string>();
    return change(
      async () => {
        let last: RevertResult | null = null;
        for (const one of ids) {
          if (alreadyReverted.has(one)) continue;
          last = await apiPost<RevertResult>('/api/safety/revert', { id: one, force });
          alreadyReverted.add(last.revertedId);
          for (const extra of last.alsoRevertedIds ?? []) alreadyReverted.add(extra);
          onReverted?.([...alreadyReverted]);
        }
        return last;
      },
      { paths: [OPTIMIZER, '/api/security/'], checks: isSecurity ? ['security'] : [] }
    );
  },

  undoAll: () =>
    change(
      async () => {
        const timer = window.setInterval(() => void loadResource(HISTORY), 800);
        try {
          return await apiPost<RevertAllResult>('/api/safety/revert-all', {});
        } finally {
          window.clearInterval(timer);
        }
      },
      { paths: [OPTIMIZER, '/api/diagnostics/integrity'] }
    ),

  restorePoint: (description: string) =>
    change(() => apiPost<object>('/api/safety/restore-point', { description }), {}),

  exportReport: (format: 'markdown' | 'json', hidePersonal: boolean) =>
    apiPost<HealthReportExportResponse>('/api/report/export', { format, redactPrivacy: hidePersonal }),

  quickScan: () => runDefender('quick-scan'),
  updateDefinitions: () => runDefender('update-definitions'),

  removeExclusion: ({ type, value }: DefenderExclusionItem) =>
    undoable(
      () => apiPost<object>('/api/security/exclusions/remove', { type, value }),
      { paths: ['/api/security/exclusions'], checks: ['security'] },
      (entry) => entry.action === 'remove-defender-exclusion'
    ),

  setFirewallRule: ({ name }: FirewallAppRuleItem, enabled: boolean) =>
    undoable(
      () => apiPost<object>('/api/security/firewall-rules/toggle', { name, enabled }),
      { paths: ['/api/security/firewall-rules'], checks: ['security'] },
      (entry) => entry.action === 'toggle-firewall-rule'
    ),

  openSetting: (settingId: string) =>
    apiPost<{ label: string }>('/api/security/open-setting', { settingId }),

  checkForUpdate: async () => {
    mountUpdaterAbort?.abort();
    mountUpdaterAbort = null;
    const reqAutoSeq = autoCheckSeq;
    const statusSeq = ++updaterSeq;
    const status = await apiPost<UpdaterStatus>('/api/updater/check', {});
    if (statusSeq === updaterSeq) applyUpdaterSnapshot(status, reqAutoSeq);
    return status;
  },

  setAutoUpdate: async (autoCheckUpdates: boolean) => {
    autoCheckSeq += 1;
    await apiPost('/api/updater/settings', { autoCheckUpdates });
    applyUpdaterTransform((prev) => (prev ? { ...prev, autoCheckUpdates } : prev));
  },

  installUpdate: async () => {
    mountUpdaterAbort?.abort();
    mountUpdaterAbort = null;
    updaterSeq += 1;
    const token = ++installToken;
    installPending = true;
    stopUpdaterPolling();
    startUpdaterPolling();
    try {
      const res = await apiPost<{
        ok: true;
        version?: string;
        installState?: UpdaterInstallState;
        message?: string;
      }>('/api/updater/install', {});
      const targetVer = res.version || latestUpdater?.latestVersion || null;
      const finalInstallState: UpdaterInstallState = res.installState ?? {
        phase: 'installing',
        targetVersion: targetVer,
        progressPct: 100,
        bytesDownloaded: latestUpdater?.assetSize ?? 0,
        totalBytes: latestUpdater?.assetSize ?? 0,
        message:
          res.message ||
          'Downloaded and checked. Closing DGC_RigPulse to install and reopen the updated app...',
        error: null,
      };
      applyUpdaterTransform((prev) =>
        prev ? { ...prev, installState: finalInstallState } : prev
      );
      beginUpdateRestart(targetVer);
      return res;
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : 'Update installation failed.';
      const reqAutoSeq = autoCheckSeq;
      const statusSeq = ++updaterSeq;
      try {
        const uRes = await apiGet<UpdaterStatus>('/api/updater/status');
        if (installToken === token && statusSeq === updaterSeq) {
          const nextRes: UpdaterStatus =
            uRes.installState.phase === 'error' && uRes.installState.error
              ? uRes
              : {
                  ...uRes,
                  installState: {
                    ...uRes.installState,
                    phase: 'error',
                    error: errMsg,
                  },
                };
          applyUpdaterSnapshot(nextRes, reqAutoSeq);
        }
      } catch {
        if (installToken === token && statusSeq === updaterSeq) {
          applyUpdaterTransform((prev) =>
            prev
              ? {
                  ...prev,
                  installState: {
                    ...prev.installState,
                    phase: 'error',
                    error: errMsg,
                  },
                }
              : prev
          );
        }
      }
      throw err;
    } finally {
      if (installToken === token) {
        installPending = false;
        stopUpdaterPolling();
      }
    }
  },

  stopJob: (id: string) => apiPost<object>('/api/jobs/stop', { id }),
};
