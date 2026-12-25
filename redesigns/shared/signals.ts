/** The five live values, with four minutes of history. */
import { formatBitrate, formatBytes, formatLinkSpeed, formatTransferRate } from '../../src/lib/format';
import type { SystemProfile, TelemetrySnapshot } from '../../src/types/rigpulse';
import { profileStore } from './app-state';
import { createStore } from './store';

export type SignalId = 'cpu' | 'memory' | 'gpu' | 'disk' | 'network';
export type Tone = 'ok' | 'warn' | 'hot';

export interface Signal {
  id: SignalId;
  label: string;
  /** Ready to show, such as "13%" or "10.2 MB/s". */
  value: string;
  /** The same in two parts, such as "10.2" and "MB/s". */
  amount: string;
  unit: string;
  note: string;
  /** 0 to 100 for a gauge. For the drives it is how busy they are, for the network its share of the link speed. */
  load: number | null;
  tone: Tone;
  /** Oldest first, up to 160 samples that are 1.5 s apart. In percent, bytes per second, or bits per second. */
  history: number[];
  /** What the top of a chart stands for. */
  max: number;
  peak: string;
  average: string | null;
  details: Array<[string, string]>;
}

const LIMIT = 160;
const IDS: SignalId[] = ['cpu', 'memory', 'gpu', 'disk', 'network'];
const LABELS: Record<SignalId, string> = { cpu: 'Processor', memory: 'Memory', gpu: 'Graphics', disk: 'Drives', network: 'Network' };

type Values = Record<SignalId, number>;
interface History {
  latest: TelemetrySnapshot | null;
  samples: Values[];
  peaks: Values;
  sum: Values;
  count: number;
}

const zeros = (): Values => ({ cpu: 0, memory: 0, gpu: 0, disk: 0, network: 0 });
const EMPTY: History = { latest: null, samples: [], peaks: zeros(), sum: zeros(), count: 0 };
export const historyStore = createStore<History>(EMPTY);

const measure = ({ cpu, memory, gpu, diskIo, networkIo }: TelemetrySnapshot): Values => ({
  cpu: cpu.totalPct,
  memory: memory.usedPct,
  gpu: gpu.utilizationPct ?? 0,
  disk: diskIo?.totalBytesPerSec ?? 0,
  network: networkIo?.totalBitsPerSec ?? 0,
});

let past: TelemetrySnapshot[] = [];
/** Readings from before the page was opened. They show up together with the first live one. */
export function setPast(readings: TelemetrySnapshot[]): void {
  past = readings;
}

export function addReading(latest: TelemetrySnapshot): void {
  const before = historyStore.get();
  if (before.latest?.timestamp === latest.timestamp) {
    // Only the list of apps is new
    historyStore.set({ ...before, latest });
    return;
  }
  const added = [...past, latest].map(measure);
  past = [];
  const peaks = { ...before.peaks };
  const sum = { ...before.sum };
  for (const values of added) {
    for (const id of IDS) {
      peaks[id] = Math.max(peaks[id], values[id]);
      sum[id] += values[id];
    }
  }
  historyStore.set({ latest, samples: [...before.samples, ...added].slice(-LIMIT), peaks, sum, count: before.count + added.length });
}

/** Forgets the highest values and the average, and starts again from now. */
export function resetPeaks(): void {
  const { latest, samples } = historyStore.get();
  if (!latest) return;
  const now = measure(latest);
  historyStore.set({ latest, samples, peaks: { ...now }, sum: { ...now }, count: 1 });
}

// The limits and words below are those of buildReadings in src/components/LiveReadings.tsx
const toneFor = (value: number, warn: number, hot: number): Tone => (value >= hot ? 'hot' : value >= warn ? 'warn' : 'ok');
const chartTop = (values: number[], atLeast: number) => Math.max(atLeast, ...values.map((value) => value * 1.15));

function split(value: string): { value: string; amount: string; unit: string } {
  const [, amount = value, unit = ''] = /^([\d.,]+)\s*(.*)$/.exec(value) ?? [];
  return { value, amount, unit };
}

function build({ latest, samples, peaks, sum, count }: History, profile: SystemProfile | null): Signal[] {
  if (!latest) {
    return IDS.map((id) => ({
      id, label: LABELS[id], value: '—', amount: '—', unit: '', note: '', load: null, tone: 'ok', history: [],
      max: id === 'disk' ? 10 * 1024 * 1024 : id === 'network' ? 10_000_000 : 100, peak: '—', average: null, details: [],
    }));
  }
  const { cpu, memory, gpu, diskIo, networkIo } = latest;
  const history = (id: SignalId) => samples.map((values) => values[id]);
  const average = (id: SignalId) => sum[id] / Math.max(1, count);
  const percent = (value: number) => `${Math.round(value)}%`;
  const share = networkIo?.linkSpeedBps ? networkIo.totalBitsPerSec / networkIo.linkSpeedBps : 0;
  const hasGpu = gpu.utilizationPct !== null;
  const disk = history('disk');
  const network = history('network');
  const top = (peak: string): [string, string] => ['Highest so far', peak];

  const peak = {
    cpu: percent(peaks.cpu),
    memory: percent(peaks.memory),
    gpu: hasGpu ? percent(peaks.gpu) : '—',
    disk: formatTransferRate(peaks.disk),
    network: formatBitrate(peaks.network),
  };
  return [
    {
      id: 'cpu', label: LABELS.cpu, ...split(percent(cpu.totalPct)), load: cpu.totalPct,
      note: profile?.cpuMaxMhz ? `${(profile.cpuMaxMhz / 1000).toFixed(1)} GHz` : '',
      tone: toneFor(cpu.totalPct, 60, 85), history: history('cpu'), max: 100, peak: peak.cpu, average: percent(average('cpu')),
      details: [top(peak.cpu), ['Average', percent(average('cpu'))], ['Threads', String(cpu.perCore.length)]],
    },
    {
      id: 'memory', label: LABELS.memory, ...split(percent(memory.usedPct)), load: memory.usedPct,
      note: `${formatBytes(memory.freeBytes)} free`,
      tone: toneFor(memory.usedPct, 70, 88), history: history('memory'), max: 100, peak: peak.memory, average: percent(average('memory')),
      details: [
        top(peak.memory),
        ['In use', `${formatBytes(memory.usedBytes)} of ${formatBytes(memory.totalBytes, 0)}`],
        ['Kept ready for apps', formatBytes(memory.cachedBytes)],
      ],
    },
    {
      id: 'gpu', label: LABELS.gpu, ...split(hasGpu ? percent(gpu.utilizationPct ?? 0) : '—'), load: gpu.utilizationPct,
      note: gpu.tempC !== null ? `${gpu.tempC}°C` : '',
      tone: toneFor(gpu.utilizationPct ?? 0, 75, 92), history: history('gpu'), max: 100, peak: peak.gpu, average: hasGpu ? percent(average('gpu')) : null,
      details: [
        top(peak.gpu),
        ['Its own memory', gpu.vramUsedMb !== null && gpu.vramTotalMb ? `${(gpu.vramUsedMb / 1024).toFixed(1)} of ${Math.round(gpu.vramTotalMb / 1024)} GB` : '—'],
        ['Driver', profile?.gpus[0]?.driverVersion ?? '—'],
      ],
    },
    {
      id: 'disk', label: LABELS.disk, ...split(formatTransferRate(diskIo?.totalBytesPerSec ?? 0)), load: diskIo?.activePct ?? null,
      note: diskIo?.activePct == null ? '' : `${diskIo.activePct}% busy`,
      tone: toneFor(diskIo?.activePct ?? 0, 60, 85), history: disk, max: chartTop(disk, 10 * 1024 * 1024), peak: peak.disk, average: formatTransferRate(average('disk')),
      details: [top(peak.disk), ['Reading', formatTransferRate(diskIo?.readBytesPerSec ?? 0)], ['Writing', formatTransferRate(diskIo?.writeBytesPerSec ?? 0)]],
    },
    {
      id: 'network', label: LABELS.network, ...split(formatBitrate(networkIo?.totalBitsPerSec ?? 0)),
      load: networkIo?.linkSpeedBps ? Math.min(100, share * 100) : null,
      note: networkIo?.linkSpeedBps ? formatLinkSpeed(networkIo.linkSpeedBps) : '',
      tone: toneFor(share, 0.6, 0.85), history: network, max: chartTop(network, 10_000_000), peak: peak.network, average: formatBitrate(average('network')),
      details: [top(peak.network), ['Download', formatBitrate(networkIo?.rxBitsPerSec ?? 0)], ['Upload', formatBitrate(networkIo?.txBitsPerSec ?? 0)]],
    },
  ];
}

let cached: { history: History; profile: SystemProfile | null; signals: Signal[] } | null = null;
/** Always five, in this order: processor, memory, graphics, drives, network. */
export function useSignals(): Signal[] {
  const history = historyStore.use();
  const profile = profileStore.use();
  if (cached?.history !== history || cached.profile !== profile) cached = { history, profile, signals: build(history, profile) };
  return cached.signals;
}
