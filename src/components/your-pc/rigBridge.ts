/**
 * Production bridge connecting the interactive 3D Overview (`your-pc`) directly
 * to DGC_RigPulse's real local backend (`src/lib/*`) with zero mock/demo code.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { apiGet, apiPost } from '../../lib/api';
import { formatBitrate, formatBytes, formatLinkSpeed, formatTransferRate, freeSpaceTone } from '../../lib/format';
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
import { SLOW_CHECK_SECONDS, closeSlowCheck, startSlowCheck, useSlowCheck } from '../../lib/useSlowCheck';
import {
  refreshTelemetrySnapshot,
  retryTelemetryStream,
  useDisks,
  useRunningApps,
  useTelemetry,
  useTelemetryStatus,
} from '../../lib/useTelemetry';
import type {
  AppProgram,
  CleanerScanResult,
  CleanerTarget,
  DiskItem,
  DriverInventoryResult,
  HardwareInventory,
  LinkedTab,
  NavSection,
  RunningApp,
  SecurityCheckupSnapshot,
  SlowCheckAction,
  SlowCheckFinding,
  SlowCheckResult,
  SystemProfile,
} from '../../types/rigpulse';

export { formatBitrate, formatBytes, formatTransferRate, useRunningApps };
export type {
  CleanerTarget,
  HardwareInventory,
  NavSection,
  PcFinding,
  RunningApp,
  SlowCheckAction,
  SlowCheckFinding,
  SlowCheckResult,
};

export interface YourPcContextValue {
  section: NavSection;
  profile: SystemProfile | null;
  appConnectionError: string | null;
  onRetry: () => void;
  onNavigate: (section: NavSection, tab?: LinkedTab) => void;
}

export const YourPcContext = createContext<YourPcContextValue>({
  section: 'overview',
  profile: null,
  appConnectionError: null,
  onRetry: () => {},
  onNavigate: () => {},
});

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
  const { section, onNavigate } = useContext(YourPcContext);
  return { section, go: onNavigate };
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

// ------------------------------------------------------------ real backend actions

const pointAt = ({ pid, name, startTime }: AppProgram) => ({
  pid,
  expectedName: name,
  ...(startTime && { expectedStartTime: startTime }),
});
const mainPrograms = ({ programs }: RunningApp) => programs.filter(({ isMain }) => isMain);

export const act = {
  closeApp: async (app: RunningApp) => {
    try {
      for (const program of mainPrograms(app)) {
        await apiPost('/api/processes/terminate', pointAt(program));
      }
    } finally {
      await refreshTelemetrySnapshot();
    }
  },
  clean: async (targetIds: string[]) => {
    try {
      const res = await apiPost<{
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
      }>('/api/cleaner/clean', { targetIds });
      await Promise.all([runCheck('junk'), refreshTelemetrySnapshot()]);
      return res;
    } catch (err) {
      void Promise.all([runCheck('junk'), refreshTelemetrySnapshot()]);
      throw err;
    }
  },
  openSetting: (settingId: string) => apiPost<{ label: string }>('/api/security/open-setting', { settingId }),
};
