import { type ComponentType, type ReactNode, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Cpu,
  HardDrive,
  type LucideProps,
  MemoryStick,
  Monitor,
  Network,
} from 'lucide-react';
import { formatBitrate, formatBytes, formatLinkSpeed, formatTransferRate } from '../lib/format';
import { useTelemetry } from '../lib/useTelemetry';
import type { SystemProfile } from '../types/rigpulse';
import { Sparkline } from './Sparkline';

type Tone = 'emerald' | 'amber' | 'coral';

interface Reading {
  id: string;
  label: string;
  icon: ComponentType<LucideProps>;
  value: string;
  note: string;
  tone: Tone;
  history: number[];
  /** What the top of the chart stands for. 100 if left out. */
  max?: number;
  details: Array<[label: string, value: ReactNode]>;
}

const toneFor = (value: number, amber: number, coral: number): Tone =>
  value >= coral ? 'coral' : value >= amber ? 'amber' : 'emerald';

/** The top of a chart without a natural limit: a little above the highest value, but never tiny. */
const chartTop = (history: number[], atLeast: number) => Math.max(atLeast, ...history.map((value) => value * 1.15));

/** One bar for each thread of the processor. */
function ThreadBars({ busyPct }: { busyPct: number[] }) {
  const shown = busyPct.slice(0, 32);
  const extra = busyPct.length - shown.length;
  return (
    <span className="flex items-center gap-1.5">
      <span className="flex h-4 flex-1 items-end gap-px">
        {shown.map((pct, index) => {
          const clamped = Math.max(0, Math.min(100, pct));
          const toneClass =
            clamped >= 85
              ? 'bg-coral-accent'
              : clamped >= 60
                ? 'bg-amber-accent'
                : 'bg-emerald-strong dark:bg-emerald-accent';
          return (
            <span
              key={index}
              title={`Thread ${index + 1}: ${Math.round(clamped)}%`}
              className="h-full max-w-2 min-w-0 flex-1 rounded-[1px] bg-sunken"
            >
              <span
                className={`block h-full origin-bottom rounded-[1px] ${toneClass}`}
                style={{ transform: `scaleY(${Math.max(0.08, clamped / 100)})` }}
              />
            </span>
          );
        })}
      </span>
      {extra > 0 && <span className="shrink-0 font-mono text-[10px] text-ink-muted">+{extra}</span>}
    </span>
  );
}

function buildReadings(
  profile: SystemProfile | null,
  state: ReturnType<typeof useTelemetry>
): Reading[] {
  const { telemetry, cpuHistory, ramHistory, diskIoHistory, netIoHistory, gpuHistory, sessionPeaks } =
    state;
  if (!telemetry) return [];
  const { cpu, memory, gpu, diskIo, networkIo } = telemetry;
  const netShare = networkIo?.linkSpeedBps ? networkIo.totalBitsPerSec / networkIo.linkSpeedBps : 0;

  return [
    {
      id: 'cpu',
      label: 'Processor',
      icon: Cpu,
      value: `${cpu.totalPct}%`,
      note: profile?.cpuMaxMhz ? `${(profile.cpuMaxMhz / 1000).toFixed(1)} GHz` : '',
      tone: toneFor(cpu.totalPct, 60, 85),
      history: cpuHistory,
      details: [
        ['Highest so far', `${sessionPeaks.cpuPeakPct}%`],
        ['Average', `${sessionPeaks.cpuAvgPct}%`],
        [`Each of its ${cpu.perCore.length} threads`, <ThreadBars busyPct={cpu.perCore} />],
      ],
    },
    {
      id: 'memory',
      label: 'Memory',
      icon: MemoryStick,
      value: `${memory.usedPct}%`,
      note: `${formatBytes(memory.freeBytes)} free`,
      tone: toneFor(memory.usedPct, 70, 88),
      history: ramHistory,
      details: [
        ['Highest so far', `${sessionPeaks.ramPeakPct}%`],
        ['In use', `${formatBytes(memory.usedBytes)} of ${formatBytes(memory.totalBytes, 0)}`],
        ['Kept ready for apps', formatBytes(memory.cachedBytes)],
      ],
    },
    {
      id: 'gpu',
      label: 'Graphics',
      icon: Monitor,
      value: gpu.utilizationPct === null ? '—' : `${gpu.utilizationPct}%`,
      note: gpu.tempC !== null ? `${gpu.tempC}°C` : '',
      tone: toneFor(gpu.utilizationPct ?? 0, 75, 92),
      history: gpuHistory,
      details: [
        ['Highest so far', sessionPeaks.gpuPeakPct === null ? '—' : `${sessionPeaks.gpuPeakPct}%`],
        [
          'Its own memory',
          gpu.vramUsedMb !== null && gpu.vramTotalMb
            ? `${(gpu.vramUsedMb / 1024).toFixed(1)} of ${Math.round(gpu.vramTotalMb / 1024)} GB`
            : '—',
        ],
        ['Driver', profile?.gpus[0]?.driverVersion ?? '—'],
      ],
    },
    {
      id: 'disk',
      label: 'Drives',
      icon: HardDrive,
      value: formatTransferRate(diskIo?.totalBytesPerSec ?? 0),
      note: diskIo?.activePct == null ? '' : `${diskIo.activePct}% busy`,
      tone: toneFor(diskIo?.activePct ?? 0, 60, 85),
      history: diskIoHistory,
      max: chartTop(diskIoHistory, 10 * 1024 * 1024),
      details: [
        ['Highest so far', formatTransferRate(sessionPeaks.diskPeakBytesPerSec)],
        ['Reading', formatTransferRate(diskIo?.readBytesPerSec ?? 0)],
        ['Writing', formatTransferRate(diskIo?.writeBytesPerSec ?? 0)],
      ],
    },
    {
      id: 'network',
      label: 'Network',
      icon: Network,
      value: formatBitrate(networkIo?.totalBitsPerSec ?? 0),
      note: networkIo?.linkSpeedBps ? formatLinkSpeed(networkIo.linkSpeedBps) : '',
      tone: toneFor(netShare, 0.6, 0.85),
      history: netIoHistory,
      max: chartTop(netIoHistory, 10_000_000),
      details: [
        ['Highest so far', formatBitrate(sessionPeaks.netPeakBitsPerSec)],
        ['Download', formatBitrate(networkIo?.rxBitsPerSec ?? 0)],
        ['Upload', formatBitrate(networkIo?.txBitsPerSec ?? 0)],
      ],
    },
  ];
}

const HEADER_BUTTON =
  'inline-flex items-center gap-1 rounded-lg px-2 py-1 text-[13px] font-medium text-ink-secondary transition-colors hover:bg-elevated hover:text-ink';

/** What the PC is doing right now, small enough to fit into one row. */
export function LiveReadings({ profile }: { profile: SystemProfile | null }) {
  const telemetryState = useTelemetry();
  const readings = buildReadings(profile, telemetryState);
  const { connected, resetSessionPeaks } = telemetryState;
  // Show details by default on standard desktop screens (1080p and up); collapse on compact viewports
  const [showDetails, setShowDetails] = useState(() => window.innerHeight >= 760);
  const Chevron = showDetails ? ChevronUp : ChevronDown;

  return (
    <section className="surface-card-crafted @container rounded-[20px]">
      <div className="flex items-center gap-1 px-5 pt-3.5">
        <h2 className="mr-auto font-display text-base font-bold text-ink">Right now</h2>
        {showDetails && (
          <button
            type="button"
            title="Forget the highest values and the average, and start again from now"
            onClick={resetSessionPeaks}
            className={HEADER_BUTTON}
          >
            Reset Highest
          </button>
        )}
        <button
          type="button"
          aria-expanded={showDetails}
          onClick={() => setShowDetails((shown) => !shown)}
          className={HEADER_BUTTON}
        >
          {showDetails ? 'Hide Details' : 'Show Details'}
          <Chevron size={15} />
        </button>
      </div>
      {readings.length === 0 && (
        <p className="px-5 pt-2 pb-4 text-[13px] text-ink-muted">
          {connected ? 'Reading your PC...' : 'Connection paused — waiting for DGC_RigPulse service...'}
        </p>
      )}
      {/* In a narrow window, all five still fit into one row, but without the notes */}
      <div className="grid grid-cols-2 divide-border pb-1 @2xl:grid-cols-5 @2xl:divide-x @2xl:px-2 @min-[60rem]:px-0">
        {readings.map(({ id, label, icon: Icon, value, note, tone, history, max, details }) => (
          <div key={id} className="min-w-0 px-5 pt-2 pb-3 @2xl:px-3 @min-[60rem]:px-5">
            <div className="flex items-center gap-1.5 whitespace-nowrap text-[13px] font-medium text-ink-secondary">
              <Icon size={15} className="shrink-0 text-ink-muted" />
              {label}
              <span className="ml-auto text-xs font-normal text-ink-muted numeric-table @2xl:hidden @min-[60rem]:inline">
                {note}
              </span>
            </div>
            <div className="mt-1.5 whitespace-nowrap font-display text-[22px] font-bold text-ink numeric-kpi @2xl:text-xl @min-[60rem]:text-[22px]">
              {value}
            </div>
            <Sparkline values={history} max={max} tone={tone} className="mt-1.5 h-7" />
            {showDetails && (
              <dl className="mt-3 flex flex-col gap-1.5 border-t border-border pt-2.5 text-xs">
                {details.map(([name, detail]) => (
                  <div key={name}>
                    <dt className="text-ink-muted">{name}</dt>
                    <dd className="truncate font-semibold text-ink numeric-table">{detail}</dd>
                  </div>
                ))}
              </dl>
            )}
          </div>
        ))}
      </div>
    </section>
  );
}
