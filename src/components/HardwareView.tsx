import { useEffect, useRef, useState } from 'react';
import {
  BatteryCharging,
  Check,
  CircuitBoard,
  Copy,
  Cpu,
  Eye,
  EyeOff,
  HardDrive,
  MemoryStick,
  Monitor,
  Network,
  RefreshCw,
  ShieldAlert,
  X,
} from 'lucide-react';
import { cn } from '../lib/cn';
import { apiGet } from '../lib/api';
import { formatBytes } from '../lib/format';
import { getPcChecksSnapshot, recordPcCheckResult } from '../lib/pcChecks';
import type { HardwareInventory } from '../types/rigpulse';

function formatCacheKb(kb: number | null): string {
  if (kb === null || !Number.isFinite(kb) || kb <= 0) return '—';
  if (kb >= 1024) return `${(kb / 1024).toFixed(kb % 1024 === 0 ? 0 : 1)} MB`;
  return `${kb} KB`;
}

function formatPowerOnHours(hours: number | null): { primary: string; sub: string | null } {
  if (hours === null || !Number.isFinite(hours) || hours < 0) return { primary: '—', sub: null };
  const primary = `${hours.toLocaleString()} h`;
  if (hours < 24) return { primary, sub: '< 1 day' };
  const days = Math.round(hours / 24);
  if (days < 365) return { primary, sub: `${days.toLocaleString()} d` };
  return { primary, sub: `${(hours / (24 * 365)).toFixed(1)} yr` };
}

function formatWh(mwh: number | null): string {
  if (mwh === null || !Number.isFinite(mwh) || mwh <= 0) return '—';
  return `${(mwh / 1000).toFixed(1)} Wh`;
}

function formatMinutes(minutes: number | null): string {
  if (minutes === null || !Number.isFinite(minutes) || minutes <= 0) return '—';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}

function buildSpecSheet(hw: HardwareInventory): string {
  const gpuLines = hw.gpus
    .map(
      (g) =>
        `- **GPU:** ${g.name} (${g.vramBytes > 0 ? `${formatBytes(g.vramBytes, 0)} VRAM` : 'Shared VRAM'}${g.resolution ? `, ${g.resolution}${g.refreshRateHz ? ` @ ${g.refreshRateHz} Hz` : ''}` : ''})`
    )
    .join('\n');
  const speed = hw.memory.modules[0]?.speedMhz;
  const memType = hw.memory.modules[0]?.typeLabel || 'RAM';
  const board = [hw.motherboard.manufacturer, hw.motherboard.product].filter(Boolean).join(' ');
  const storageLines = hw.storage
    .map((d) => {
      const smartBits: string[] = [];
      if (d.smart?.status === 'available') {
        if (d.smart.healthRemainingPct !== null) {
          smartBits.push(`${d.smart.healthRemainingPct}% life`);
        }
        if (d.smart.temperatureC !== null) {
          smartBits.push(`${d.smart.temperatureC}°C`);
        }
      }
      const smartSuffix = smartBits.length > 0 ? `, ${smartBits.join(', ')}` : '';
      return `- **Storage:** ${d.model} (${formatBytes(d.sizeBytes, 0)} ${d.busType} ${d.mediaType}${smartSuffix})`;
    })
    .join('\n');

  const dimmSuffix =
    hw.memory.modules.length > 0
      ? ` (${hw.memory.modules.length} stick${hw.memory.modules.length === 1 ? '' : 's'})`
      : '';
  const batteryLines = (hw.batteries ?? [])
    .map((b) => {
      const bits: string[] = [];
      if (b.healthPct !== null) bits.push(`${b.healthPct}% health`);
      if (b.fullChargedCapacityMwh !== null && b.designCapacityMwh !== null) {
        bits.push(`${formatWh(b.fullChargedCapacityMwh)} / ${formatWh(b.designCapacityMwh)}`);
      }
      if (b.cycleCount !== null) bits.push(`${b.cycleCount} cycles`);
      return `- **Battery:** ${b.name}${bits.length > 0 ? ` (${bits.join(', ')})` : ''}`;
    })
    .join('\n');

  return [
    `### PC Specifications`,
    `- **CPU:** ${hw.cpu.name} (${hw.cpu.cores}C / ${hw.cpu.threads}T)`,
    gpuLines,
    `- **Memory:** ${formatBytes(hw.memory.totalInstalledBytes, 0)} ${memType}${speed ? ` @ ${speed} MT/s` : ''}${dimmSuffix}`,
    `- **Motherboard:** ${board || 'Unknown'}${hw.motherboard.biosVersion ? ` (BIOS ${hw.motherboard.biosVersion})` : ''}`,
    storageLines,
    batteryLines,
    `- **OS:** ${hw.os.caption || 'Windows'}${hw.os.build ? ` (Build ${hw.os.build})` : ''}`,
  ]
    .filter(Boolean)
    .join('\n');
}

export function HardwareView() {
  const initialHw = getPcChecksSnapshot().answers.hardware;
  const hasUsableCachedHw = Boolean(initialHw && (!initialHw.error || initialHw.storage.length > 0));
  const [state, setState] = useState<
    | { status: 'loading' }
    | { status: 'error'; error: string }
    | { status: 'ready'; data: HardwareInventory }
  >(() => (hasUsableCachedHw && initialHw ? { status: 'ready', data: initialHw } : { status: 'loading' }));
  const [copied, setCopied] = useState(false);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [showMac, setShowMac] = useState(false);
  const copyTimerRef = useRef<number | null>(null);
  const scanAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);

  async function loadHardware(force = false) {
    scanAbortRef.current?.abort();
    const controller = new AbortController();
    scanAbortRef.current = controller;
    const { signal } = controller;
    setState({ status: 'loading' });
    try {
      const res = await apiGet<{ ok: true; hardware: HardwareInventory }>(
        `/api/hardware${force ? '?refresh=1' : ''}`,
        signal
      );
      if (signal.aborted || !mountedRef.current) return;
      setState({ status: 'ready', data: res.hardware });
      if (!res.hardware.error || res.hardware.storage.length > 0) {
        recordPcCheckResult('hardware', { hardware: res.hardware });
      }
    } catch (err) {
      if (signal.aborted || !mountedRef.current) return;
      setState({
        status: 'error',
        error: err instanceof Error ? err.message : 'Failed to inspect system hardware.',
      });
    }
  }

  useEffect(() => {
    mountedRef.current = true;
    if (!hasUsableCachedHw) {
      void loadHardware(false);
    }
    return () => {
      mountedRef.current = false;
      scanAbortRef.current?.abort();
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  async function handleCopySpecs() {
    if (state.status !== 'ready') return;
    try {
      await navigator.clipboard.writeText(buildSpecSheet(state.data));
      if (!mountedRef.current) return;
      setCopyError(null);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        if (mountedRef.current) setCopied(false);
      }, 2000);
    } catch {
      if (!mountedRef.current) return;
      setCopied(false);
      setCopyError('Could not copy PC specs to the clipboard. Your browser may have blocked clipboard access.');
    }
  }

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <section className="surface-card-crafted flex flex-col justify-between gap-4 rounded-[20px] p-6 sm:flex-row sm:items-center">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-ink">
            Hardware Specifications
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            A complete overview of your PC components, drive health, memory sticks, battery life,
            and network adapters.
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            disabled={state.status !== 'ready'}
            onClick={() => void handleCopySpecs()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-strong px-3.5 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-45 dark:bg-emerald-accent dark:text-anchor"
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
            {copied ? 'Copied Specs' : 'Copy PC Specs'}
          </button>
          <button
            type="button"
            disabled={state.status === 'loading'}
            onClick={() => void loadHardware(true)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-elevated px-3.5 py-2 text-xs font-semibold text-ink transition-colors hover:border-border-strong disabled:opacity-50"
          >
            <RefreshCw size={14} className={cn(state.status === 'loading' && 'animate-spin')} />
            Rescan
          </button>
        </div>
      </section>

      {copyError && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 rounded-xl border border-coral-accent/30 bg-coral-accent/10 px-4 py-2.5 text-sm font-medium text-coral-accent"
        >
          <span>{copyError}</span>
          <button
            type="button"
            aria-label="Dismiss message"
            onClick={() => setCopyError(null)}
            className="shrink-0 rounded-md p-1 opacity-75 transition-opacity hover:opacity-100"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {state.status === 'loading' ? (
        <section className="surface-card-crafted rounded-[20px] p-12 text-center text-sm text-ink-muted">
          Reading processor, graphics, memory, drives, and network details...
        </section>
      ) : state.status === 'error' ? (
        <section className="surface-card-crafted flex flex-col items-center gap-3 rounded-[20px] p-12 text-center">
          <div className="text-sm font-medium text-coral-accent">{state.error}</div>
          <button
            type="button"
            onClick={() => void loadHardware(true)}
            className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-strong px-4 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-90 dark:bg-emerald-accent dark:text-anchor"
          >
            <RefreshCw size={13} />
            Retry
          </button>
        </section>
      ) : (
        <>
          {typeof state.data.error === 'string' && state.data.error.trim().length > 0 && (
            <div
              role="alert"
              className="flex items-center gap-2.5 rounded-xl border border-coral-accent/30 bg-coral-accent/10 px-4 py-3 text-sm font-medium text-coral-accent"
            >
              <ShieldAlert size={16} className="shrink-0" />
              <span>{state.data.error}</span>
            </div>
          )}

          {/* Top Primary Silicon Row: CPU + Motherboard/Firmware */}
          <section className="grid grid-cols-1 gap-5 xl:grid-cols-12">
            {/* Processor */}
            <article className="surface-anchor-crafted flex flex-col justify-between rounded-[22px] p-6 xl:col-span-7">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-on-anchor-muted">
                    <Cpu size={14} />
                    Processor
                  </span>
                  <span className="rounded-md bg-emerald-strong px-2.5 py-0.5 text-[11px] font-semibold text-white dark:bg-emerald-accent dark:text-anchor">
                    {state.data.cpu.socket}
                  </span>
                </div>

                <h2 className="mt-3 font-display text-2xl font-bold tracking-tight text-on-anchor">
                  {state.data.cpu.name}
                </h2>
              </div>

              <div className="mt-6 grid grid-cols-2 gap-2.5 sm:grid-cols-3 2xl:grid-cols-5 2xl:gap-3">
                <div className="rounded-xl bg-anchor-subtle p-2.5 2xl:p-3">
                  <div className="text-[11px] text-on-anchor-muted">Cores / Threads</div>
                  <div className="mt-1 whitespace-nowrap font-mono text-[13px] font-bold text-on-anchor numeric-table 2xl:text-sm">
                    {state.data.cpu.cores}C / {state.data.cpu.threads}T
                  </div>
                </div>
                <div className="rounded-xl bg-anchor-subtle p-2.5 2xl:p-3">
                  <div className="text-[11px] text-on-anchor-muted">Base Clock</div>
                  <div className="mt-1 whitespace-nowrap font-mono text-[13px] font-bold text-on-anchor numeric-table 2xl:text-sm">
                    {state.data.cpu.maxClockMhz
                      ? `${(state.data.cpu.maxClockMhz / 1000).toFixed(2)} GHz`
                      : '—'}
                  </div>
                </div>
                <div className="rounded-xl bg-anchor-subtle p-2.5 2xl:p-3">
                  <div className="text-[11px] text-on-anchor-muted">L2 Cache</div>
                  <div className="mt-1 whitespace-nowrap font-mono text-[13px] font-bold text-on-anchor numeric-table 2xl:text-sm">
                    {formatCacheKb(state.data.cpu.l2CacheKb)}
                  </div>
                </div>
                <div className="rounded-xl bg-anchor-subtle p-2.5 2xl:p-3">
                  <div className="text-[11px] text-on-anchor-muted">L3 Cache</div>
                  <div className="mt-1 whitespace-nowrap font-mono text-[13px] font-bold text-on-anchor numeric-table 2xl:text-sm">
                    {formatCacheKb(state.data.cpu.l3CacheKb)}
                  </div>
                </div>
                <div className="rounded-xl bg-anchor-subtle p-2.5 2xl:p-3">
                  <div className="text-[11px] text-on-anchor-muted">Virtualization</div>
                  <div
                    className={cn(
                      'mt-1 whitespace-nowrap font-mono text-[13px] font-bold 2xl:text-sm',
                      state.data.cpu.virtualizationEnabled === null
                        ? 'text-on-anchor'
                        : state.data.cpu.virtualizationEnabled
                          ? 'text-emerald-400'
                          : 'text-amber-400'
                    )}
                  >
                    {state.data.cpu.virtualizationEnabled === null
                      ? '—'
                      : state.data.cpu.virtualizationEnabled
                        ? 'Enabled'
                        : 'Disabled'}
                  </div>
                </div>
              </div>
            </article>

            {/* Motherboard & Firmware Security */}
            <article className="surface-card-crafted flex flex-col justify-between rounded-[22px] p-6 xl:col-span-5">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-ink-muted">
                    <CircuitBoard size={14} />
                    Motherboard &amp; Firmware
                  </span>
                  <span className="font-mono text-xs text-ink-muted">
                    {state.data.os.architecture}
                  </span>
                </div>

                <h2 className="mt-3 font-display text-xl font-bold text-ink">
                  {state.data.motherboard.product || 'Unknown Board'}
                </h2>
                <p className="mt-0.5 text-xs text-ink-secondary">
                  {state.data.motherboard.manufacturer || '—'}
                  {state.data.motherboard.version ? ` · Rev ${state.data.motherboard.version}` : ''}
                </p>
              </div>

              <div className="mt-5 grid grid-cols-2 gap-3 text-xs">
                <div className="rounded-xl border border-border bg-elevated p-3">
                  <div className="text-ink-muted">BIOS / UEFI</div>
                  <div className="mt-0.5 font-mono font-semibold text-ink numeric-table">
                    {state.data.motherboard.biosVersion || '—'}
                  </div>
                  {state.data.motherboard.biosDate && (
                    <div className="mt-0.5 font-mono text-[10.5px] text-ink-muted numeric-table">
                      {state.data.motherboard.biosDate}
                    </div>
                  )}
                </div>

                <div className="rounded-xl border border-border bg-elevated p-3">
                  <div className="text-ink-muted">Platform Security</div>
                  <div className="mt-1.5 flex flex-wrap gap-1.5">
                    {state.data.motherboard.secureBoot !== null &&
                      state.data.motherboard.secureBoot !== undefined && (
                        <span
                          className={cn(
                            'rounded-md px-2 py-0.5 text-[10.5px] font-semibold',
                            state.data.motherboard.secureBoot
                              ? 'bg-emerald-strong text-white dark:bg-emerald-accent dark:text-anchor'
                              : 'bg-amber-strong text-white dark:bg-amber-accent dark:text-anchor'
                          )}
                        >
                          Secure Boot {state.data.motherboard.secureBoot ? 'On' : 'Off'}
                        </span>
                      )}
                    {state.data.motherboard.tpmPresent === true && (
                      <span
                        className={cn(
                          'rounded-md px-2 py-0.5 text-[10.5px] font-semibold',
                          state.data.motherboard.tpmReady
                            ? 'bg-emerald-strong text-white dark:bg-emerald-accent dark:text-anchor'
                            : 'border border-border bg-card text-ink-secondary'
                        )}
                      >
                        TPM {state.data.motherboard.tpmReady ? 'Ready' : 'Present'}
                      </span>
                    )}
                    {state.data.motherboard.tpmPresent === false && (
                      <span className="rounded-md bg-amber-strong px-2 py-0.5 text-[10.5px] font-semibold text-white dark:bg-amber-accent dark:text-anchor">
                        TPM Not Detected
                      </span>
                    )}
                    {(state.data.motherboard.secureBoot === null ||
                      state.data.motherboard.secureBoot === undefined) &&
                      (state.data.motherboard.tpmPresent === null ||
                        state.data.motherboard.tpmPresent === undefined) && (
                        <span className="text-[11px] text-ink-muted">Unavailable</span>
                      )}
                  </div>
                </div>
              </div>
            </article>
          </section>

          {/* Graphics Adapters */}
          <section className="surface-card-crafted rounded-[20px] p-5">
            <div className="mb-4 flex items-center gap-2">
              <Monitor size={16} className="text-ink-muted" />
              <h2 className="font-display text-base font-bold text-ink">
                Graphics Adapters ({state.data.gpus.length})
              </h2>
            </div>

            {state.data.gpus.length === 0 ? (
              <div className="rounded-xl border border-border bg-elevated px-4 py-6 text-center text-xs text-ink-muted">
                None detected
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 2xl:grid-cols-3">
                {state.data.gpus.map((gpu, idx) => (
                  <div
                    key={`${gpu.name}-${idx}`}
                    className="rounded-2xl border border-border bg-elevated p-4"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="font-display text-sm font-bold text-ink">{gpu.name}</div>
                      <span className="shrink-0 rounded-md bg-emerald-strong px-2 py-0.5 font-mono text-[11px] font-semibold text-white numeric-table dark:bg-emerald-accent dark:text-anchor">
                        {gpu.vramBytes > 0 ? `${formatBytes(gpu.vramBytes, 0)} VRAM` : 'Shared VRAM'}
                      </span>
                    </div>
                    <div className="mt-3 grid grid-cols-2 gap-2.5 text-xs">
                      <div>
                        <div className="text-ink-muted">Driver Version</div>
                        <div className="mt-0.5 font-mono font-medium text-ink numeric-table">
                          {gpu.driverVersion || '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-ink-muted">Driver Date</div>
                        <div className="mt-0.5 font-mono font-medium text-ink numeric-table">
                          {gpu.driverDate || '—'}
                        </div>
                      </div>
                      <div>
                        <div className="text-ink-muted">Active Display</div>
                        <div className="mt-0.5 font-mono font-medium text-ink numeric-table">
                          {gpu.resolution
                            ? `${gpu.resolution}${gpu.refreshRateHz ? ` @ ${gpu.refreshRateHz} Hz` : ''}`
                            : 'No active monitor'}
                        </div>
                      </div>
                      <div>
                        <div className="text-ink-muted">Vendor</div>
                        <div className="mt-0.5 truncate font-medium text-ink">
                          {gpu.vendor || '—'}
                        </div>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </section>

          {/* Physical Storage & SMART Health */}
          <section className="surface-card-crafted rounded-[20px] p-5">
            <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <HardDrive size={16} className="text-ink-muted" />
                <h2 className="font-display text-base font-bold text-ink">
                  Physical Drives &amp; Health ({state.data.storage.length})
                </h2>
              </div>
              <span className="text-xs text-ink-muted">Built-in Windows drive health</span>
            </div>

            {state.data.storage.some((d) => d.smart?.status === 'requires-admin') && (
              <div className="mb-4 flex items-center gap-2.5 rounded-xl border border-amber-accent/30 bg-elevated px-3.5 py-2.5 text-xs text-ink-secondary">
                <ShieldAlert size={15} className="shrink-0 text-amber-strong dark:text-amber-accent" />
                <span>
                  Run{' '}
                  <code className="rounded bg-sunken px-1.5 py-0.5 font-mono text-[11px] text-ink">
                    DGC_RigPulse.exe
                  </code>{' '}
                  as Administrator to unlock live drive temperature, wear, and error counters.
                </span>
              </div>
            )}

            {state.data.storage.length === 0 ? (
              <div className="rounded-xl border border-border bg-elevated px-4 py-6 text-center text-xs text-ink-muted">
                None detected
              </div>
            ) : (
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 2xl:grid-cols-3">
              {state.data.storage.map((d, idx) => {
                const smart = d.smart;
                const poh = formatPowerOnHours(smart?.powerOnHours ?? null);
                const uncorrected = smart?.uncorrectedErrors ?? null;
                const totalErrors =
                  smart && (smart.readErrorsTotal !== null || smart.writeErrorsTotal !== null)
                    ? (smart.readErrorsTotal ?? 0) + (smart.writeErrorsTotal ?? 0)
                    : null;
                const healthBadgeClass =
                  d.healthStatus === 'Healthy'
                    ? 'bg-emerald-strong text-white dark:bg-emerald-accent dark:text-anchor'
                    : d.healthStatus === 'Unhealthy'
                      ? 'bg-coral-strong text-white'
                      : 'bg-amber-strong text-white dark:bg-amber-accent dark:text-anchor';
                const wearBarClass =
                  smart?.wearStatus === 'critical'
                    ? 'bg-coral-accent'
                    : smart?.wearStatus === 'warning'
                      ? 'bg-amber-accent'
                      : 'bg-emerald-accent';
                const tempColorClass =
                  smart?.thermalStatus === 'hot'
                    ? 'text-coral-accent'
                    : smart?.thermalStatus === 'warm'
                      ? 'text-amber-strong dark:text-amber-accent'
                      : 'text-ink';
                const tempSubLabel =
                  smart?.thermalStatus === 'hot'
                    ? 'Hot'
                    : smart?.thermalStatus === 'warm'
                      ? 'Warm'
                      : smart?.temperatureC !== null && smart?.temperatureC !== undefined
                        ? 'Normal'
                        : null;

                return (
                  <div
                    key={`${d.deviceId ?? d.model}-${idx}`}
                    className="flex flex-col justify-between gap-3.5 rounded-2xl border border-border bg-elevated p-4 text-xs"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate font-display text-sm font-bold text-ink">
                            {d.model}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-[11px] text-ink-muted numeric-table">
                            <strong className="text-ink">{formatBytes(d.sizeBytes, 0)}</strong>
                            <span>{d.busType}</span>
                            <span>{d.mediaType}</span>
                            {d.firmwareVersion && <span>FW {d.firmwareVersion}</span>}
                          </div>
                        </div>
                        <span
                          className={cn(
                            'shrink-0 rounded-md px-2 py-0.5 text-[10.5px] font-semibold',
                            healthBadgeClass
                          )}
                        >
                          {d.healthStatus}
                        </span>
                      </div>

                      {smart?.status === 'available' && (
                        <div className="mt-3.5 flex flex-col gap-3">
                          {smart.healthRemainingPct !== null && smart.wearPct !== null && (
                            <div>
                              <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
                                <span className="text-ink-muted">Drive Life Remaining</span>
                                <span className="font-mono font-semibold text-ink numeric-table">
                                  {smart.healthRemainingPct}%{' '}
                                  <span className="font-normal text-ink-muted">
                                    ({smart.wearPct}% wear)
                                  </span>
                                </span>
                              </div>
                              <div className="h-2 w-full overflow-hidden rounded-full bg-sunken">
                                <div
                                  className={cn('h-full rounded-full transition-all', wearBarClass)}
                                  style={{ width: `${smart.healthRemainingPct}%` }}
                                />
                              </div>
                            </div>
                          )}

                          <div className="grid grid-cols-3 gap-2">
                            <div className="rounded-xl border border-border bg-card px-2.5 py-2">
                              <div className="text-[10.5px] text-ink-muted">Temperature</div>
                              <div
                                className={cn(
                                  'mt-0.5 font-mono text-sm font-bold numeric-table',
                                  tempColorClass
                                )}
                              >
                                {smart.temperatureC !== null ? `${smart.temperatureC} °C` : '—'}
                              </div>
                              {tempSubLabel && (
                                <div className="mt-0.5 font-mono text-[10px] text-ink-muted">
                                  {tempSubLabel}
                                </div>
                              )}
                            </div>

                            <div className="rounded-xl border border-border bg-card px-2.5 py-2">
                              <div className="text-[10.5px] text-ink-muted">Power-On</div>
                              <div className="mt-0.5 font-mono text-sm font-bold text-ink numeric-table">
                                {poh.primary}
                              </div>
                              {poh.sub && (
                                <div className="mt-0.5 font-mono text-[10px] text-ink-muted numeric-table">
                                  {poh.sub}
                                </div>
                              )}
                            </div>

                            <div className="rounded-xl border border-border bg-card px-2.5 py-2">
                              <div className="text-[10.5px] text-ink-muted">Media Errors</div>
                              <div
                                className={cn(
                                  'mt-0.5 font-mono text-sm font-bold numeric-table',
                                  uncorrected !== null && uncorrected > 0
                                    ? 'text-coral-accent'
                                    : uncorrected === 0
                                      ? 'text-emerald-strong dark:text-emerald-accent'
                                      : 'text-ink'
                                )}
                              >
                                {uncorrected !== null
                                  ? uncorrected.toLocaleString()
                                  : totalErrors !== null
                                    ? totalErrors.toLocaleString()
                                    : '—'}
                              </div>
                              {(uncorrected !== null || totalErrors !== null) && (
                                <div className="mt-0.5 text-[10px] text-ink-muted">
                                  {uncorrected !== null
                                    ? uncorrected === 0
                                      ? 'Clean'
                                      : 'Unfixable errors'
                                    : 'Read/write errors'}
                                </div>
                              )}
                            </div>
                          </div>

                          {(smart.readLatencyMaxMs !== null || smart.writeLatencyMaxMs !== null) && (
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 font-mono text-[10.5px] text-ink-muted numeric-table">
                              <span>
                                Peak Latency:
                                {smart.readLatencyMaxMs !== null
                                  ? ` Read ${smart.readLatencyMaxMs} ms`
                                  : ''}
                                {smart.readLatencyMaxMs !== null && smart.writeLatencyMaxMs !== null
                                  ? ' ·'
                                  : ''}
                                {smart.writeLatencyMaxMs !== null
                                  ? ` Write ${smart.writeLatencyMaxMs} ms`
                                  : ''}
                              </span>
                            </div>
                          )}
                        </div>
                      )}

                      {smart?.status === 'unavailable' && (
                        <div className="mt-3 rounded-xl border border-border bg-card px-3 py-2 text-[11px] text-ink-muted">
                          Detailed drive health counters are not reported by this drive.
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
              </div>
            )}
          </section>

          {/* Laptop Battery Health (Auto-hidden on desktops without a battery) */}
          {state.data.batteries && state.data.batteries.length > 0 && (
            <section className="surface-card-crafted rounded-[20px] p-5">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <BatteryCharging size={16} className="text-ink-muted" />
                  <h2 className="font-display text-base font-bold text-ink">
                    Battery Health &amp; Power ({state.data.batteries.length})
                  </h2>
                </div>
                <span className="text-xs text-ink-muted">Built-in Windows battery report</span>
              </div>

              <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
                {state.data.batteries.map((bat, idx) => {
                  const healthBarClass =
                    bat.healthStatus === 'degraded'
                      ? 'bg-coral-accent'
                      : bat.healthStatus === 'fair'
                        ? 'bg-amber-accent'
                        : 'bg-emerald-accent';
                  const statusBadgeClass = bat.isCharging
                    ? 'bg-emerald-strong text-white dark:bg-emerald-accent dark:text-anchor'
                    : bat.isPluggedIn
                      ? 'bg-anchor text-on-anchor dark:bg-elevated dark:text-ink'
                      : 'bg-amber-strong text-white dark:bg-amber-accent dark:text-anchor';

                  return (
                    <div
                      key={`${bat.name}-${idx}`}
                      className="flex flex-col gap-3.5 rounded-2xl border border-border bg-elevated p-4 text-xs"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="truncate font-display text-sm font-bold text-ink">
                            {bat.name}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono text-[11px] text-ink-muted">
                            {bat.manufacturer && <span>{bat.manufacturer}</span>}
                            {bat.chemistryLabel && <span>{bat.chemistryLabel}</span>}
                            {bat.voltageMv !== null && (
                              <span className="numeric-table">
                                {(bat.voltageMv / 1000).toFixed(2)} V
                              </span>
                            )}
                          </div>
                        </div>
                        <span
                          className={cn(
                            'shrink-0 rounded-md px-2 py-0.5 text-[10.5px] font-semibold',
                            statusBadgeClass
                          )}
                        >
                          {bat.statusLabel}
                        </span>
                      </div>

                      {bat.healthPct !== null && (
                        <div>
                          <div className="mb-1.5 flex items-center justify-between gap-2 text-[11px]">
                            <span className="text-ink-muted">Battery Health Capacity</span>
                            <span className="font-mono font-semibold text-ink numeric-table">
                              {bat.healthPct}%{' '}
                              {bat.wearPct !== null && (
                                <span className="font-normal text-ink-muted">
                                  ({bat.wearPct}% wear)
                                </span>
                              )}
                            </span>
                          </div>
                          <div className="h-2 w-full overflow-hidden rounded-full bg-sunken">
                            <div
                              className={cn('h-full rounded-full transition-all', healthBarClass)}
                              style={{ width: `${bat.healthPct}%` }}
                            />
                          </div>
                        </div>
                      )}

                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                        <div className="rounded-xl border border-border bg-card px-2.5 py-2">
                          <div className="text-[10.5px] text-ink-muted">Charge</div>
                          <div className="mt-0.5 font-mono text-sm font-bold text-ink numeric-table">
                            {bat.chargePct !== null ? `${bat.chargePct}%` : '—'}
                          </div>
                          {bat.estimatedRunTimeMin !== null && (
                            <div className="mt-0.5 font-mono text-[10px] text-ink-muted numeric-table">
                              ~{formatMinutes(bat.estimatedRunTimeMin)} left
                            </div>
                          )}
                        </div>
                        <div
                          title={
                            bat.fullChargedCapacityMwh !== null
                              ? `${bat.fullChargedCapacityMwh.toLocaleString()} mWh`
                              : undefined
                          }
                          className="rounded-xl border border-border bg-card px-2.5 py-2"
                        >
                          <div className="text-[10.5px] text-ink-muted">Full Charge</div>
                          <div className="mt-0.5 font-mono text-sm font-bold text-ink numeric-table">
                            {formatWh(bat.fullChargedCapacityMwh)}
                          </div>
                        </div>
                        <div
                          title={
                            bat.designCapacityMwh !== null
                              ? `${bat.designCapacityMwh.toLocaleString()} mWh`
                              : undefined
                          }
                          className="rounded-xl border border-border bg-card px-2.5 py-2"
                        >
                          <div className="text-[10.5px] text-ink-muted">Original Capacity</div>
                          <div className="mt-0.5 font-mono text-sm font-bold text-ink numeric-table">
                            {formatWh(bat.designCapacityMwh)}
                          </div>
                        </div>
                        <div className="rounded-xl border border-border bg-card px-2.5 py-2">
                          <div className="text-[10.5px] text-ink-muted">Cycle Count</div>
                          <div className="mt-0.5 font-mono text-sm font-bold text-ink numeric-table">
                            {bat.cycleCount !== null ? bat.cycleCount.toLocaleString() : '—'}
                          </div>
                          <div className="mt-0.5 font-mono text-[10px] text-ink-muted">
                            {bat.cycleCount !== null ? 'Logged cycles' : 'Unavailable'}
                          </div>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          )}

          {/* Memory Modules + Physical Network Adapters */}
          <section className="grid grid-cols-1 gap-5 xl:grid-cols-12">
            {/* RAM DIMMs */}
            <article className="surface-card-crafted rounded-[20px] p-5 xl:col-span-6">
              <div className="mb-4 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <MemoryStick size={16} className="text-ink-muted" />
                  <h2 className="font-display text-base font-bold text-ink">Memory Modules</h2>
                </div>
                <span className="font-mono text-xs font-semibold text-ink numeric-table">
                  {formatBytes(state.data.memory.totalInstalledBytes, 0)} Installed
                </span>
              </div>

              {state.data.memory.modules.length === 0 ? (
                <div className="rounded-xl border border-border bg-elevated px-4 py-6 text-center text-xs text-ink-muted">
                  None detected
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  {state.data.memory.modules.map((m, idx) => (
                    <div
                      key={`${m.slot}-${idx}`}
                      className="rounded-xl border border-border bg-elevated p-3.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-display font-bold text-ink">
                          {m.slot || `Slot ${idx + 1}`}
                        </span>
                        <span className="font-mono font-semibold text-emerald-strong numeric-table dark:text-emerald-accent">
                          {formatBytes(m.capacityBytes, 0)} {m.typeLabel}
                          {m.speedMhz ? ` · ${m.speedMhz} MT/s` : ''}
                        </span>
                      </div>
                      <div className="mt-1.5 flex flex-wrap justify-between gap-2 font-mono text-[11px] text-ink-muted">
                        <span>{m.manufacturer || m.formFactorLabel}</span>
                        {m.partNumber && <span>{m.partNumber}</span>}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </article>

            {/* Physical Network Adapters */}
            <article className="surface-card-crafted rounded-[20px] p-5 xl:col-span-6">
              <div className="mb-4 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Network size={16} className="text-ink-muted" />
                  <h2 className="font-display text-base font-bold text-ink">Network Adapters</h2>
                </div>
                <button
                  type="button"
                  onClick={() => setShowMac((v) => !v)}
                  className="inline-flex items-center gap-1 rounded-lg border border-border bg-elevated px-2 py-1 text-[11px] font-medium text-ink-secondary hover:text-ink"
                >
                  {showMac ? <EyeOff size={12} /> : <Eye size={12} />}
                  {showMac ? 'Hide MAC' : 'Show MAC'}
                </button>
              </div>

              {state.data.network.length === 0 ? (
                <div className="rounded-xl border border-border bg-elevated px-4 py-6 text-center text-xs text-ink-muted">
                  None detected
                </div>
              ) : (
                <div className="flex flex-col gap-3">
                  {state.data.network.map((n, idx) => (
                    <div
                      key={`${n.name}-${idx}`}
                      className="rounded-xl border border-border bg-elevated p-3.5 text-xs"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-display font-bold text-ink">{n.name}</span>
                        <span
                          className={cn(
                            'rounded-md px-2 py-0.5 text-[10.5px] font-semibold',
                            n.status === 'Up'
                              ? 'bg-emerald-strong text-white dark:bg-emerald-accent dark:text-anchor'
                              : 'bg-sunken text-ink-secondary'
                          )}
                        >
                          {n.status}
                        </span>
                      </div>
                      <div className="mt-1 truncate text-ink-secondary">{n.description}</div>
                      <div className="mt-1.5 flex justify-between font-mono text-[11px] text-ink-muted numeric-table">
                        <span>{n.linkSpeed || '—'}</span>
                        <span>{showMac ? n.mac || '—' : 'MAC hidden'}</span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </article>
          </section>
        </>
      )}
    </div>
  );
}
