import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Cpu,
  Gauge,
  HardDrive,
  MemoryStick,
  Monitor,
  Network,
  OctagonX,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  X,
} from 'lucide-react';
import { cn } from '../lib/cn';
import { apiPost } from '../lib/api';
import {
  formatBitrate,
  formatBytes,
  formatLinkSpeed,
  formatTransferRate,
  formatUptime,
  freeSpaceTone,
} from '../lib/format';
import { useTelemetry } from '../lib/useTelemetry';
import { startSlowCheck, useSlowCheck } from '../lib/useSlowCheck';
import type { LinkedTab, NavSection, SystemProfile } from '../types/rigpulse';
import { AccountNotice } from './AccountNotice';
import { SlowCheck } from './SlowCheck';
import { RadialGauge, Sparkline } from './Sparkline';

interface OverviewViewProps {
  profile: SystemProfile | null;
  onNavigate: (section: NavSection, tab?: LinkedTab) => void;
  appConnectionError?: string | null;
}

const PRIORITIES = ['Idle', 'BelowNormal', 'Normal', 'AboveNormal', 'High'] as const;

const PRIORITY_LABELS: Record<(typeof PRIORITIES)[number], string> = {
  Idle: 'Idle',
  BelowNormal: 'Below Normal',
  Normal: 'Normal',
  AboveNormal: 'Above Normal',
  High: 'High',
};

function formatPriorityLabel(priority: string): string {
  return PRIORITY_LABELS[priority as (typeof PRIORITIES)[number]] ?? priority;
}

function formatVramUsage(usedMb: number, totalMb: number | null): string {
  if (totalMb && totalMb >= 1024) {
    const usedGb = (usedMb / 1024).toFixed(1);
    const totalGbRaw = totalMb / 1024;
    const totalGb = Number.isInteger(totalGbRaw) ? totalGbRaw.toFixed(0) : totalGbRaw.toFixed(1);
    return `${usedGb} / ${totalGb} GB`;
  }
  return `${usedMb} MB${totalMb ? ` / ${totalMb} MB` : ''}`;
}

export function OverviewView({
  profile,
  onNavigate,
  appConnectionError = null,
}: OverviewViewProps) {
  const {
    telemetry,
    cpuHistory,
    ramHistory,
    diskIoHistory,
    netIoHistory,
    sessionPeaks,
    connected,
    connectionError,
    refreshing,
    refreshSnapshot,
    resetSessionPeaks,
  } = useTelemetry();
  const slowCheckRunning = useSlowCheck().startedAt !== null;
  const [busyPid, setBusyPid] = useState<number | null>(null);
  const [processQuery, setProcessQuery] = useState('');
  const [userAppsOnly, setUserAppsOnly] = useState(false);
  const [sortBy, setSortBy] = useState<'memoryBytes' | 'cpuSeconds' | 'name' | 'pid'>('memoryBytes');
  const [sortDir, setSortDir] = useState<'desc' | 'asc'>('desc');
  const [confirmKillTarget, setConfirmKillTarget] = useState<{
    pid: number;
    name: string;
    startTime?: string | null;
  } | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const procActionRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const isDisconnected = Boolean(connectionError || appConnectionError);
  const cpuPct = telemetry?.cpu.totalPct ?? 0;
  const ramPct = telemetry?.memory.usedPct ?? 0;

  const cpuTone = cpuPct >= 85 ? 'coral' : cpuPct >= 60 ? 'amber' : 'emerald';
  const ramTone = ramPct >= 88 ? 'coral' : ramPct >= 70 ? 'amber' : 'emerald';

  const diskActivePct = telemetry?.diskIo?.activePct ?? null;
  const diskIoPeak = diskIoHistory.reduce((m, v) => (v > m ? v : m), 0);
  const diskSparkMax = Math.max(10 * 1024 * 1024, Math.ceil(diskIoPeak * 1.15));
  const diskTone =
    diskActivePct === null || diskActivePct < 60 ? 'emerald' : diskActivePct < 85 ? 'amber' : 'coral';

  const netTotalBps = telemetry?.networkIo?.totalBitsPerSec ?? 0;
  const netLinkBps = telemetry?.networkIo?.linkSpeedBps ?? 0;
  const netPeakBps = netIoHistory.reduce((m, v) => (v > m ? v : m), 0);
  const netSparkMax = Math.max(10_000_000, Math.ceil(netPeakBps * 1.15));
  const netSatRatio = netLinkBps > 0 ? netTotalBps / netLinkBps : 0;
  const netTone = netSatRatio >= 0.85 ? 'coral' : netSatRatio >= 0.6 ? 'amber' : 'emerald';

  const runningAppCount = telemetry?.processes?.length ?? 0;
  const visibleProcesses = useMemo(() => {
    const raw = telemetry?.processes ?? [];
    const q = processQuery.trim().toLowerCase();
    const filtered = raw.filter((p) => {
      if (userAppsOnly && p.isProtected) return false;
      if (!q) return true;
      return p.name.toLowerCase().includes(q) || String(p.pid).includes(q);
    });
    const dir = sortDir === 'asc' ? 1 : -1;
    return [...filtered].sort((a, b) => {
      if (sortBy === 'name') return a.name.localeCompare(b.name) * dir;
      if (sortBy === 'pid') return (a.pid - b.pid) * dir;
      if (sortBy === 'cpuSeconds') return (a.cpuSeconds - b.cpuSeconds) * dir;
      return (a.memoryBytes - b.memoryBytes) * dir;
    });
  }, [telemetry?.processes, processQuery, userAppsOnly, sortBy, sortDir]);

  function toggleSort(col: 'memoryBytes' | 'cpuSeconds' | 'name' | 'pid') {
    if (sortBy === col) {
      setSortDir((d) => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortBy(col);
      setSortDir(col === 'name' || col === 'pid' ? 'asc' : 'desc');
    }
  }

  async function handleRefreshClick() {
    const res = await refreshSnapshot();
    if (!mountedRef.current) return;
    if (!res.ok) {
      setFeedback({ kind: 'err', text: res.error });
    }
  }

  async function handlePriorityChange(
    pid: number,
    priority: string,
    expectedName?: string,
    expectedStartTime?: string | null
  ) {
    if (busyPid !== null || procActionRef.current) return;
    procActionRef.current = true;
    setBusyPid(pid);
    setFeedback(null);
    try {
      const payload: {
        pid: number;
        priority: string;
        expectedName?: string;
        expectedStartTime?: string;
      } = { pid, priority, expectedName };
      if (expectedStartTime) payload.expectedStartTime = expectedStartTime;
      const res = await apiPost<{ ok: boolean; name: string; priority: string }>(
        '/api/processes/priority',
        payload
      );
      if (!mountedRef.current) return;
      const successMsg = `Set ${res.name} (ID ${pid}) priority to ${formatPriorityLabel(res.priority)}.`;
      const refreshRes = await refreshSnapshot();
      if (!mountedRef.current) return;
      if (!refreshRes.ok) {
        setFeedback({
          kind: 'err',
          text: `${successMsg} Could not refresh app list: ${refreshRes.error}`,
        });
      } else {
        setFeedback({ kind: 'ok', text: successMsg });
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Could not update priority.',
      });
    } finally {
      procActionRef.current = false;
      if (mountedRef.current) setBusyPid(null);
    }
  }

  async function handleTerminate(
    pid: number,
    expectedName?: string,
    expectedStartTime?: string | null
  ) {
    if (busyPid !== null || procActionRef.current) return;
    procActionRef.current = true;
    setBusyPid(pid);
    setFeedback(null);
    try {
      const payload: {
        pid: number;
        expectedName?: string;
        expectedStartTime?: string;
      } = { pid, expectedName };
      if (expectedStartTime) payload.expectedStartTime = expectedStartTime;
      const res = await apiPost<{ ok: boolean; name: string }>('/api/processes/terminate', payload);
      if (!mountedRef.current) return;
      const successMsg = `Closed ${res.name} (ID ${pid}).`;
      setConfirmKillTarget(null);
      const refreshRes = await refreshSnapshot();
      if (!mountedRef.current) return;
      if (!refreshRes.ok) {
        setFeedback({
          kind: 'err',
          text: `${successMsg} Could not refresh app list: ${refreshRes.error}`,
        });
      } else {
        setFeedback({ kind: 'ok', text: successMsg });
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setFeedback({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Could not close app.',
      });
    } finally {
      procActionRef.current = false;
      if (mountedRef.current) setBusyPid(null);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      {connectionError && !appConnectionError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-coral-accent/30 bg-coral-accent/10 px-4 py-3 text-sm font-medium text-coral-accent"
        >
          <span>{connectionError}</span>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void handleRefreshClick()}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-coral-accent/30 bg-card px-3 py-1 text-xs font-semibold text-coral-accent transition-colors hover:bg-coral-accent/10 disabled:opacity-50"
          >
            <RefreshCw size={12} className={cn(refreshing && 'animate-spin')} />
            {refreshing ? 'Retrying...' : 'Retry'}
          </button>
        </div>
      )}

      <AccountNotice />

      {/* Asymmetric Hero Charcoal Anchor */}
      <section className="surface-anchor-crafted rounded-[22px] p-6">
        <div className="flex flex-col justify-between gap-6 lg:flex-row lg:items-center">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2.5">
              <span
                className={cn(
                  'rounded-md px-2.5 py-0.5 text-[11px] font-semibold text-white dark:text-anchor',
                  connected
                    ? 'bg-emerald-strong dark:bg-emerald-accent'
                    : 'bg-amber-strong dark:bg-amber-accent'
                )}
              >
                {connected ? 'Live' : isDisconnected ? 'Paused' : 'Connecting...'}
              </span>
              <span className="font-mono text-xs text-on-anchor-muted">
                {profile?.osCaption || 'Windows Workstation'}
                {profile?.osBuild ? ` · Build ${profile.osBuild}` : ''}
              </span>
            </div>

            <h1 className="mt-3 font-display text-2xl font-bold tracking-tight text-on-anchor sm:text-[28px]">
              {profile?.cpuName || 'Detecting processor...'}
            </h1>

            <div className="mt-3 flex flex-wrap gap-x-6 gap-y-2 text-xs text-on-anchor-muted">
              <span>
                <strong className="font-semibold text-on-anchor">GPU:</strong>{' '}
                {telemetry?.gpu.name || profile?.gpus?.[0]?.name || 'Detecting...'}
              </span>
              <span>
                <strong className="font-semibold text-on-anchor">Board:</strong>{' '}
                {[profile?.boardManufacturer, profile?.boardProduct].filter(Boolean).join(' ') || '—'}
              </span>
              <span className="numeric-table">
                <strong className="font-semibold text-on-anchor">Uptime:</strong>{' '}
                {formatUptime(telemetry?.uptimeSeconds)}
              </span>
              <span className="numeric-table">
                <strong className="font-semibold text-on-anchor">App memory:</strong>{' '}
                {formatBytes(telemetry?.selfRssBytes)}
              </span>
            </div>

            <div className="mt-5 flex flex-wrap gap-2.5">
              <button
                type="button"
                disabled={slowCheckRunning}
                onClick={() => void startSlowCheck()}
                className="inline-flex items-center gap-2 rounded-xl bg-emerald-strong px-3.5 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-60 dark:bg-emerald-accent dark:text-anchor"
              >
                <Gauge size={14} />
                Why Is My PC Slow?
              </button>
              <button
                type="button"
                onClick={() => onNavigate('cleaner')}
                className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/6 px-3.5 py-2 text-xs font-semibold text-on-anchor transition-colors hover:bg-white/12"
              >
                Find Junk Files
              </button>
              <button
                type="button"
                onClick={() => onNavigate('security')}
                className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/6 px-3.5 py-2 text-xs font-semibold text-on-anchor transition-colors hover:bg-white/12"
              >
                <ShieldCheck size={14} />
                Security Checkup
              </button>
              <button
                type="button"
                onClick={() => onNavigate('drivers')}
                className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/6 px-3.5 py-2 text-xs font-semibold text-on-anchor transition-colors hover:bg-white/12"
              >
                Check Drivers &amp; Apps
              </button>
            </div>
          </div>

          {/* Free memory gauge */}
          <div className="flex shrink-0 items-center gap-5 rounded-2xl bg-anchor-subtle px-5 py-4">
            <RadialGauge percent={telemetry ? 100 - ramPct : null} label="RAM free" tone={ramTone} />
            <div className="flex flex-col gap-2 text-xs">
              <div>
                <div className="text-on-anchor-muted">Cores / Threads</div>
                <div className="font-mono text-sm font-semibold text-on-anchor numeric-table">
                  {profile ? `${profile.cpuCores} / ${profile.cpuThreads}` : '—'}
                </div>
              </div>
              <div>
                <div className="text-on-anchor-muted">Usable RAM</div>
                <div className="font-mono text-sm font-semibold text-on-anchor numeric-table">
                  {formatBytes(profile?.totalRamBytes, 0)}
                </div>
              </div>
            </div>
          </div>
        </div>
      </section>

      <SlowCheck onNavigate={onNavigate} />

      {/* Live Metric Strip: CPU / Memory / GPU */}
      <section className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        {/* CPU Card */}
        <article className="surface-card-crafted flex min-w-0 flex-col justify-between rounded-[20px] p-5">
          <div className="flex items-start justify-between gap-2.5">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 whitespace-nowrap text-xs font-semibold uppercase tracking-wide text-ink-muted">
                <Cpu size={14} strokeWidth={1.9} className="shrink-0" />
                Processor Load
              </div>
              <div className="mt-2 font-display text-3xl font-bold text-ink numeric-kpi">
                {cpuPct}%
              </div>
            </div>
            <span className="shrink-0 whitespace-nowrap rounded-lg bg-elevated px-2 py-0.5 font-mono text-[10.5px] font-medium text-ink-secondary numeric-table 2xl:px-2.5 2xl:py-1 2xl:text-[11px]">
              {profile?.cpuMaxMhz ? `${(profile.cpuMaxMhz / 1000).toFixed(2)} GHz` : '—'}
            </span>
          </div>

          <div className="mt-4">
            <Sparkline values={cpuHistory} tone={cpuTone} />
          </div>

          {sessionPeaks.sampleCount > 0 && (
            <div className="mt-2.5 flex items-center justify-between font-mono text-[11px] text-ink-muted numeric-table">
              <span>
                Session peak <strong className="text-ink">{sessionPeaks.cpuPeakPct}%</strong> · avg{' '}
                <strong className="text-ink">{sessionPeaks.cpuAvgPct}%</strong>
              </span>
              <button
                type="button"
                onClick={resetSessionPeaks}
                title="Resets the recorded session peaks for CPU, memory, disk, and network"
                className="inline-flex items-center gap-1 text-[10.5px] font-sans font-medium text-ink-muted transition-colors hover:text-ink"
              >
                <RotateCcw size={10} />
                Reset Peaks
              </button>
            </div>
          )}

          {/* Per-core miniature utilization bars */}
          {telemetry && telemetry.cpu.perCore.length > 0 && (
            <div className="mt-4 flex items-end gap-1" aria-label="Per-core utilization">
              {telemetry.cpu.perCore.slice(0, 24).map((val, idx) => (
                <div
                  key={idx}
                  title={`Thread ${idx}: ${val}%`}
                  className="flex h-7 flex-1 items-end overflow-hidden rounded-xs bg-sunken"
                >
                  <div
                    className={cn(
                      'h-full w-full origin-bottom rounded-xs transition-transform duration-300',
                      val >= 85
                        ? 'bg-coral-accent'
                        : val >= 60
                          ? 'bg-amber-accent'
                          : 'bg-emerald-accent'
                    )}
                    style={{ transform: `scaleY(${Math.max(0.08, Math.min(1, val / 100))})` }}
                  />
                </div>
              ))}
              {telemetry.cpu.perCore.length > 24 && (
                <span className="shrink-0 rounded-md bg-elevated px-1.5 py-0.5 font-mono text-[10px] font-semibold text-ink-muted numeric-table">
                  +{telemetry.cpu.perCore.length - 24} more
                </span>
              )}
            </div>
          )}
        </article>

        {/* Memory Card */}
        <article className="surface-card-crafted flex min-w-0 flex-col justify-between rounded-[20px] p-5">
          <div className="flex items-start justify-between gap-2.5">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 whitespace-nowrap text-xs font-semibold uppercase tracking-wide text-ink-muted">
                <MemoryStick size={14} strokeWidth={1.9} className="shrink-0" />
                Memory Use
              </div>
              <div className="mt-2 font-display text-3xl font-bold text-ink numeric-kpi">
                {ramPct}%
              </div>
            </div>
            <span className="shrink-0 whitespace-nowrap rounded-lg bg-elevated px-2 py-0.5 font-mono text-[10.5px] font-medium text-ink-secondary numeric-table 2xl:px-2.5 2xl:py-1 2xl:text-[11px]">
              {telemetry
                ? `${formatBytes(telemetry.memory.usedBytes)} / ${formatBytes(telemetry.memory.totalBytes, 0)}`
                : '—'}
            </span>
          </div>

          <div className="mt-4">
            <Sparkline values={ramHistory} tone={ramTone} />
          </div>

          <div className="mt-4 grid grid-cols-3 gap-3 border-t border-border pt-3 text-xs">
            <div>
              <div className="text-ink-muted">Free</div>
              <div className="mt-0.5 font-mono font-semibold text-ink numeric-table">
                {formatBytes(telemetry?.memory.freeBytes)}
              </div>
            </div>
            <div>
              <div
                title="Windows standby memory cache kept ready to speed up recently used apps."
                className="text-ink-muted"
              >
                Cached
              </div>
              <div className="mt-0.5 font-mono font-semibold text-ink numeric-table">
                {formatBytes(telemetry?.memory.cachedBytes)}
              </div>
            </div>
            <div>
              <div className="text-ink-muted">Session Peak</div>
              <div className="mt-0.5 font-mono font-semibold text-ink numeric-table">
                {sessionPeaks.sampleCount > 0 ? `${sessionPeaks.ramPeakPct}%` : '—'}
              </div>
            </div>
          </div>
        </article>

        {/* GPU Card */}
        <article className="surface-card-crafted flex min-w-0 flex-col justify-between rounded-[20px] p-5">
          <div className="flex items-start justify-between gap-2.5">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 whitespace-nowrap text-xs font-semibold uppercase tracking-wide text-ink-muted">
                <Monitor size={14} strokeWidth={1.9} className="shrink-0" />
                Graphics Adapter
              </div>
              <div className="mt-2 font-display text-3xl font-bold text-ink numeric-kpi">
                {telemetry?.gpu.utilizationPct !== null && telemetry?.gpu.utilizationPct !== undefined
                  ? `${telemetry.gpu.utilizationPct}%`
                  : 'Ready'}
              </div>
            </div>
            {telemetry?.gpu.tempC !== null && telemetry?.gpu.tempC !== undefined ? (
              <span className="shrink-0 whitespace-nowrap rounded-lg bg-elevated px-2 py-0.5 font-mono text-[10.5px] font-semibold text-ink numeric-table 2xl:px-2.5 2xl:py-1 2xl:text-[11px]">
                {telemetry.gpu.tempC}°C
              </span>
            ) : (
              <span
                title="DGC_RigPulse avoids kernel drivers to stay lightweight and safe with game anti-cheat software."
                className="shrink-0 whitespace-nowrap rounded-lg bg-elevated px-2 py-0.5 text-[10.5px] font-medium text-ink-muted 2xl:px-2.5 2xl:py-1 2xl:text-[11px]"
              >
                No temp sensor
              </span>
            )}
          </div>

          <div className="mt-3 truncate text-sm font-medium text-ink-secondary">
            {telemetry?.gpu.name || profile?.gpus?.[0]?.name || 'Detecting GPU...'}
          </div>

          <div className="mt-4 grid grid-cols-2 gap-3 border-t border-border pt-3 text-xs">
            <div className="min-w-0">
              <div className="text-ink-muted">Dedicated VRAM</div>
              <div className="mt-0.5 truncate font-mono font-semibold text-ink numeric-table">
                {telemetry?.gpu.vramUsedMb !== null && telemetry?.gpu.vramUsedMb !== undefined
                  ? formatVramUsage(telemetry.gpu.vramUsedMb, telemetry.gpu.vramTotalMb)
                  : profile?.gpus?.[0]?.vramBytes
                    ? formatBytes(profile.gpus[0].vramBytes, 0)
                    : 'Shared'}
              </div>
            </div>
            <div className="min-w-0">
              <div className="text-ink-muted">Driver Version</div>
              <div className="mt-0.5 truncate font-mono font-semibold text-ink numeric-table">
                {profile?.gpus?.[0]?.driverVersion || '—'}
              </div>
            </div>
          </div>
        </article>
      </section>

      {/* Live disk and network traffic */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Disk Activity Card */}
        <article className="surface-card-crafted flex min-w-0 flex-col justify-between rounded-[20px] p-5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 whitespace-nowrap text-xs font-semibold uppercase tracking-wider text-ink-muted">
                <ArrowUpDown size={14} strokeWidth={1.9} className="shrink-0" />
                Disk Activity
              </div>
              <div className="mt-2 font-display text-3xl font-bold text-ink numeric-kpi">
                {formatTransferRate(telemetry?.diskIo?.totalBytesPerSec ?? 0)}
              </div>
            </div>
            {diskActivePct !== null && (
              <span
                title="How much of the time your busiest drive was working"
                className="shrink-0 whitespace-nowrap rounded-lg bg-elevated px-2.5 py-1 font-mono text-[11px] font-medium text-ink-secondary numeric-table"
              >
                {diskActivePct}% Busy
              </span>
            )}
          </div>

          <div className="mt-4">
            <Sparkline values={diskIoHistory} max={diskSparkMax} tone={diskTone} />
          </div>

          <div className="mt-4 grid grid-cols-3 gap-3 border-t border-border pt-3 text-xs">
            <div>
              <div className="text-ink-muted">Read Speed</div>
              <div className="mt-0.5 font-mono font-semibold text-ink numeric-table">
                {formatTransferRate(telemetry?.diskIo?.readBytesPerSec ?? 0)}
              </div>
            </div>
            <div>
              <div className="text-ink-muted">Write Speed</div>
              <div className="mt-0.5 font-mono font-semibold text-ink numeric-table">
                {formatTransferRate(telemetry?.diskIo?.writeBytesPerSec ?? 0)}
              </div>
            </div>
            <div>
              <div className="text-ink-muted">Session Peak</div>
              <div className="mt-0.5 font-mono font-semibold text-ink numeric-table">
                {sessionPeaks.sampleCount > 0
                  ? formatTransferRate(sessionPeaks.diskPeakBytesPerSec)
                  : '—'}
              </div>
            </div>
          </div>
        </article>

        {/* Network Activity Card */}
        <article className="surface-card-crafted flex min-w-0 flex-col justify-between rounded-[20px] p-5">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 whitespace-nowrap text-xs font-semibold uppercase tracking-wider text-ink-muted">
                <Network size={14} strokeWidth={1.9} className="shrink-0" />
                Network Activity
              </div>
              <div className="mt-2 font-display text-3xl font-bold text-ink numeric-kpi">
                {formatBitrate(netTotalBps)}
              </div>
            </div>
            <span
              title={telemetry?.networkIo?.activeAdapter || 'Active network interface'}
              className="shrink-0 whitespace-nowrap rounded-lg bg-elevated px-2.5 py-1 font-mono text-[11px] font-medium text-ink-secondary numeric-table"
            >
              {telemetry?.networkIo?.linkSpeedBps
                ? `${formatLinkSpeed(telemetry.networkIo.linkSpeedBps)} Link`
                : 'Idle'}
            </span>
          </div>

          <div className="mt-4">
            <Sparkline values={netIoHistory} max={netSparkMax} tone={netTone} />
          </div>

          <div className="mt-4 grid grid-cols-3 gap-3 border-t border-border pt-3 text-xs">
            <div>
              <div className="text-ink-muted">Download</div>
              <div className="mt-0.5 font-mono font-semibold text-ink numeric-table">
                {formatBitrate(telemetry?.networkIo?.rxBitsPerSec ?? 0)}
              </div>
            </div>
            <div>
              <div className="text-ink-muted">Upload</div>
              <div className="mt-0.5 font-mono font-semibold text-ink numeric-table">
                {formatBitrate(telemetry?.networkIo?.txBitsPerSec ?? 0)}
              </div>
            </div>
            <div>
              <div className="text-ink-muted">Session Peak</div>
              <div className="mt-0.5 font-mono font-semibold text-ink numeric-table">
                {sessionPeaks.sampleCount > 0
                  ? formatBitrate(sessionPeaks.netPeakBitsPerSec)
                  : '—'}
              </div>
            </div>
          </div>
        </article>
      </section>

      {/* Feedback bar */}
      {feedback && (
        <div
          role="status"
          className={cn(
            'flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-sm font-medium',
            feedback.kind === 'ok'
              ? 'border-emerald-accent/30 bg-emerald-accent/10 text-emerald-strong dark:text-emerald-accent'
              : 'border-coral-accent/30 bg-coral-accent/10 text-coral-accent'
          )}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            aria-label="Dismiss message"
            onClick={() => setFeedback(null)}
            className="shrink-0 rounded-md p-1 opacity-75 transition-opacity hover:opacity-100"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Bottom Split: Running Apps (8 cols) + Storage Volumes (4 cols) */}
      <section className="grid grid-cols-1 gap-5 xl:grid-cols-12">
        {/* Running Apps */}
        <div className="surface-card-crafted min-w-0 rounded-[20px] p-5 xl:col-span-8">
          <div className="mb-4 flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
            <div>
              <h2 className="font-display text-base font-bold text-ink">Running Apps</h2>
              <p className="text-xs text-ink-muted">
                Lists the {runningAppCount > 0 && `${runningAppCount} `}apps that use the most memory
                right now. The ones that Windows needs can&apos;t be closed here.
              </p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <div className="relative w-36 sm:w-44">
                <Search
                  size={13}
                  className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-muted"
                />
                <input
                  type="search"
                  aria-label="Filter running apps"
                  value={processQuery}
                  onChange={(e) => setProcessQuery(e.target.value)}
                  placeholder="Filter this list..."
                  className="w-full rounded-lg border border-border bg-elevated py-1.5 pr-2.5 pl-7 text-xs text-ink placeholder:text-ink-muted"
                />
              </div>
              <button
                type="button"
                aria-pressed={userAppsOnly}
                onClick={() => setUserAppsOnly((v) => !v)}
                className={cn(
                  'shrink-0 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors',
                  userAppsOnly
                    ? 'bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
                    : 'border border-border bg-elevated text-ink-secondary hover:text-ink'
                )}
              >
                User Apps
              </button>
              <button
                type="button"
                disabled={refreshing || busyPid !== null}
                onClick={() => void handleRefreshClick()}
                className="inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-border bg-elevated px-2.5 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:border-border-strong hover:text-ink disabled:opacity-50"
              >
                <RefreshCw size={13} className={cn(refreshing && 'animate-spin')} />
                {refreshing ? 'Refreshing...' : 'Refresh'}
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-border text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
                  <th className="py-2 pr-3">
                    <button
                      type="button"
                      onClick={() => toggleSort('name')}
                      className="inline-flex items-center gap-1 uppercase hover:text-ink"
                    >
                      App
                      {sortBy === 'name' &&
                        (sortDir === 'asc' ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
                    </button>
                  </th>
                  <th className="px-2 py-2 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('pid')}
                      className="inline-flex items-center justify-end gap-1 uppercase hover:text-ink"
                    >
                      ID
                      {sortBy === 'pid' &&
                        (sortDir === 'asc' ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
                    </button>
                  </th>
                  <th className="px-2 py-2 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('memoryBytes')}
                      className="inline-flex items-center justify-end gap-1 uppercase hover:text-ink"
                    >
                      Memory
                      {sortBy === 'memoryBytes' &&
                        (sortDir === 'asc' ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
                    </button>
                  </th>
                  <th className="px-2 py-2 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('cpuSeconds')}
                      className="inline-flex items-center justify-end gap-1 uppercase hover:text-ink"
                    >
                      CPU Time
                      {sortBy === 'cpuSeconds' &&
                        (sortDir === 'asc' ? <ArrowUp size={11} /> : <ArrowDown size={11} />)}
                    </button>
                  </th>
                  <th className="px-2 py-2">Priority</th>
                  <th className="py-2 pl-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {(telemetry?.processes ?? []).length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-ink-muted">
                      {isDisconnected ? 'Connection paused' : 'Loading running apps...'}
                    </td>
                  </tr>
                ) : visibleProcesses.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-ink-muted">
                      No app in this list matches. The list only covers the apps that use the most
                      memory.
                    </td>
                  </tr>
                ) : (
                  visibleProcesses.map((proc) => {
                    const anyBusy = busyPid !== null;
                    const isConfirming =
                      confirmKillTarget !== null &&
                      confirmKillTarget.pid === proc.pid &&
                      confirmKillTarget.name === proc.name &&
                      (confirmKillTarget.startTime ?? null) === (proc.startTime ?? null);
                    return (
                      <tr key={proc.pid} className="transition-colors hover:bg-elevated/70">
                        <td className="max-w-[210px] py-2.5 pr-3 font-medium text-ink">
                          <div className="flex items-center gap-1.5 min-w-0">
                            <span className="truncate">{proc.name}</span>
                            {proc.signatureStatus === 'verified' && (
                              <span
                                title={
                                  proc.signerName
                                    ? `Verified publisher: ${proc.signerName}`
                                    : 'Verified digital signature'
                                }
                                className="inline-flex shrink-0 text-emerald-strong dark:text-emerald-accent"
                              >
                                <ShieldCheck size={13} aria-label="Verified publisher" />
                              </span>
                            )}
                            {proc.signatureStatus === 'unsigned' && (
                              <span
                                title="No digital signature found on this app"
                                className="inline-flex shrink-0 items-center gap-0.5 rounded bg-elevated px-1.5 py-0.5 text-[10px] font-semibold text-amber-strong border border-amber-accent/35 dark:text-amber-accent"
                              >
                                <ShieldAlert size={10} />
                                Unsigned
                              </span>
                            )}
                            {proc.signatureStatus === 'invalid' && (
                              <span
                                title="Digital signature failed Windows verification"
                                className="inline-flex shrink-0 items-center gap-0.5 rounded bg-coral-strong px-1.5 py-0.5 text-[10px] font-bold text-white"
                              >
                                <ShieldAlert size={10} />
                                Invalid Sig
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-2 py-2.5 text-right font-mono text-ink-muted numeric-table">
                          {proc.pid}
                        </td>
                        <td className="px-2 py-2.5 text-right font-mono font-semibold text-ink numeric-table">
                          {formatBytes(proc.memoryBytes)}
                        </td>
                        <td className="px-2 py-2.5 text-right font-mono text-ink-secondary numeric-table">
                          {proc.cpuSeconds.toFixed(1)}s
                        </td>
                        <td className="px-2 py-2.5">
                          {(() => {
                            const hasKnownPriority = PRIORITIES.includes(
                              proc.priority as (typeof PRIORITIES)[number]
                            );
                            const currentVal = proc.priority || 'Unknown';
                            return (
                              <select
                                aria-label={`Priority for ${proc.name}`}
                                value={hasKnownPriority ? proc.priority : currentVal}
                                disabled={anyBusy || Boolean(proc.isProtected)}
                                onChange={(e) =>
                                  handlePriorityChange(proc.pid, e.target.value, proc.name, proc.startTime)
                                }
                                className="rounded-md border border-border bg-elevated px-2 py-1 text-[11.5px] font-medium text-ink disabled:opacity-50"
                              >
                                {!hasKnownPriority && (
                                  <option value={currentVal} disabled>
                                    {currentVal}
                                  </option>
                                )}
                                {PRIORITIES.map((p) => (
                                  <option key={p} value={p}>
                                    {PRIORITY_LABELS[p]}
                                  </option>
                                ))}
                              </select>
                            );
                          })()}
                        </td>
                        <td className="py-2.5 pl-2 text-right">
                          {proc.isProtected ? (
                            <span className="inline-block rounded-md bg-elevated px-2 py-1 text-[10.5px] font-semibold text-ink-muted">
                              Protected
                            </span>
                          ) : isConfirming ? (
                            <span className="inline-flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={anyBusy}
                                onClick={() =>
                                  confirmKillTarget &&
                                  handleTerminate(
                                    confirmKillTarget.pid,
                                    confirmKillTarget.name,
                                    confirmKillTarget.startTime
                                  )
                                }
                                className="rounded-md bg-coral-strong px-2 py-1 text-[11px] font-semibold text-white disabled:opacity-50"
                              >
                                Confirm
                              </button>
                              <button
                                type="button"
                                disabled={anyBusy}
                                onClick={() => setConfirmKillTarget(null)}
                                className="rounded-md border border-border px-2 py-1 text-[11px] font-medium text-ink-secondary disabled:opacity-50"
                              >
                                Cancel
                              </button>
                            </span>
                          ) : (
                            <button
                              type="button"
                              disabled={anyBusy}
                              onClick={() =>
                                setConfirmKillTarget({
                                  pid: proc.pid,
                                  name: proc.name,
                                  startTime: proc.startTime ?? null,
                                })
                              }
                              className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-[11px] font-medium text-ink-secondary transition-colors hover:border-coral-accent/40 hover:text-coral-accent disabled:opacity-50"
                            >
                              <OctagonX size={12} />
                              End Task
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Storage Volumes */}
        <div className="surface-card-crafted flex min-w-0 flex-col rounded-[20px] p-5 xl:col-span-4">
          <div className="mb-4 flex items-center gap-2">
            <HardDrive size={16} className="text-ink-muted" />
            <h2 className="font-display text-base font-bold text-ink">Storage Volumes</h2>
          </div>

          <div className="flex flex-1 flex-col gap-4">
            {(telemetry?.disks ?? []).length === 0 ? (
              <div className="py-8 text-center text-xs text-ink-muted">
                {isDisconnected ? 'Connection paused' : 'Reading drives...'}
              </div>
            ) : (
              telemetry!.disks.map((disk) => {
                const used = Math.max(0, disk.totalBytes - disk.freeBytes);
                const freePct =
                  disk.totalBytes > 0 ? Math.round((disk.freeBytes / disk.totalBytes) * 100) : 0;
                const usedPct = 100 - freePct;
                const tone = freeSpaceTone(freePct);

                return (
                  <div key={disk.drive} className="rounded-xl border border-border bg-elevated p-3.5">
                    <div className="flex items-baseline justify-between gap-2">
                      <div className="font-display text-sm font-bold text-ink">
                        {disk.drive}{' '}
                        {disk.label && (
                          <span className="font-sans text-xs font-normal text-ink-muted">
                            {disk.label}
                          </span>
                        )}
                      </div>
                      <span className="font-mono text-xs font-semibold text-ink numeric-table">
                        {freePct}% free
                      </span>
                    </div>
                    <div className="mt-2 h-2 w-full overflow-hidden rounded-full bg-sunken">
                      <div
                        className={cn(
                          'h-full w-full origin-left rounded-full transition-transform duration-300',
                          tone === 'coral'
                            ? 'bg-coral-accent'
                            : tone === 'amber'
                              ? 'bg-amber-accent'
                              : 'bg-emerald-accent'
                        )}
                        style={{ transform: `scaleX(${Math.max(0, Math.min(1, usedPct / 100))})` }}
                      />
                    </div>
                    <div className="mt-2 flex justify-between font-mono text-[11px] text-ink-muted numeric-table">
                      <span>{formatBytes(used, 1)} used</span>
                      <span>{formatBytes(disk.freeBytes, 1)} free</span>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
