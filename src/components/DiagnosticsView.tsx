import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  Check,
  Copy,
  Globe,
  Lock,
  Network,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Wrench,
} from 'lucide-react';
import { cn } from '../lib/cn';
import { apiGet, apiPost } from '../lib/api';
import type {
  IntegrityActionItem,
  IntegrityOverview,
  IntegrityRunResult,
  NetworkActionMeta,
  NetworkDiagSnapshot,
  NetworkProbeResult,
} from '../types/rigpulse';

type DiagnosticsTab = 'integrity' | 'network';

function formatDuration(ms: number): string {
  if (!Number.isFinite(ms) || ms < 0) return '—';
  if (Math.round(ms) < 1000) return `${Math.round(ms)} ms`;
  if (ms < 59_950) return `${(ms / 1000).toFixed(1)}s`;
  const totalSec = Math.round(ms / 1000);
  const mins = Math.floor(totalSec / 60);
  const rem = totalSec % 60;
  return `${mins}m ${rem}s`;
}

function healthPillClass(health: IntegrityRunResult['health']): string {
  switch (health) {
    case 'healthy':
    case 'repaired':
      return 'bg-emerald-accent text-white dark:text-anchor';
    case 'repairable':
    case 'needs-reboot':
      return 'bg-amber-accent text-white dark:text-anchor';
    case 'corrupted':
    case 'error':
      return 'bg-coral-accent text-white';
    default:
      return 'bg-elevated text-ink-secondary';
  }
}

function healthLabel(health: IntegrityRunResult['health']): string {
  switch (health) {
    case 'healthy':
      return 'Healthy';
    case 'repaired':
      return 'Repaired';
    case 'repairable':
      return 'Repairable';
    case 'needs-reboot':
      return 'Reboot Required';
    case 'corrupted':
      return 'Corruption Found';
    case 'error':
      return 'Error';
    default:
      return 'Completed';
  }
}

export function DiagnosticsView({ isAdmin }: { isAdmin: boolean }) {
  const [tab, setTab] = useState<DiagnosticsTab>('integrity');
  const [integrity, setIntegrity] = useState<IntegrityOverview | null>(null);
  const [network, setNetwork] = useState<NetworkDiagSnapshot | null>(null);
  const [probe, setProbe] = useState<NetworkProbeResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [runningIntegrityId, setRunningIntegrityId] = useState<string | null>(null);
  const [confirmRepairId, setConfirmRepairId] = useState<string | null>(null);
  const [selectedLog, setSelectedLog] = useState<IntegrityRunResult | null>(null);
  const [probingNetwork, setProbingNetwork] = useState(false);
  const [runningNetActionId, setRunningNetActionId] = useState<string | null>(null);
  const [confirmNetActionId, setConfirmNetActionId] = useState<string | null>(null);
  const [copiedLog, setCopiedLog] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const mountedRef = useRef(true);
  const localIntegrityPostActiveRef = useRef(false);
  const integrityPostTokenRef = useRef(0);
  const probingNetworkRef = useRef(false);
  const netActionActiveRef = useRef(false);

  const loadAll = useCallback(
    async (signal?: AbortSignal, syncIntegrity = false): Promise<boolean> => {
      let effectiveSignal = signal;
      if (!effectiveSignal) {
        loadAbortRef.current?.abort();
        const controller = new AbortController();
        loadAbortRef.current = controller;
        effectiveSignal = controller.signal;
      }
      const seq = ++loadSeqRef.current;
      setLoading(true);
      let integritySynced = false;
      try {
        const [intResult, netResult] = await Promise.allSettled([
          apiGet<IntegrityOverview>('/api/diagnostics/integrity', effectiveSignal),
          apiGet<NetworkDiagSnapshot>('/api/diagnostics/network', effectiveSignal),
        ]);
        if (effectiveSignal.aborted || !mountedRef.current || seq !== loadSeqRef.current) return false;

        const errors: string[] = [];

        if (intResult.status === 'fulfilled') {
          const intRes = intResult.value;
          setIntegrity(intRes);
          if (!localIntegrityPostActiveRef.current || syncIntegrity) {
            setRunningIntegrityId(intRes.runningJob?.actionId ?? null);
            integritySynced = true;
          }

          // Select most recent completed log if none is open yet
          const latest = intRes.actions
            .map((a) => a.lastResult)
            .filter((r): r is IntegrityRunResult => Boolean(r))
            .sort((a, b) => Date.parse(b.ranAt) - Date.parse(a.ranAt))[0];
          if (latest) {
            setSelectedLog((prev) => prev ?? latest);
          }
        } else {
          errors.push(
            intResult.reason instanceof Error
              ? intResult.reason.message
              : 'Failed to load OS integrity state.'
          );
        }

        if (netResult.status === 'fulfilled') {
          setNetwork(netResult.value);
        } else {
          errors.push(
            netResult.reason instanceof Error
              ? netResult.reason.message
              : 'Failed to load network diagnostics.'
          );
        }

        if (errors.length > 0) {
          setBanner({ kind: 'err', text: errors.join(' · ') });
        }
        return integritySynced;
      } finally {
        if (!effectiveSignal.aborted && mountedRef.current && seq === loadSeqRef.current) {
          setLoading(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    mountedRef.current = true;
    const controller = new AbortController();
    loadAbortRef.current = controller;
    void loadAll(controller.signal);
    return () => {
      mountedRef.current = false;
      controller.abort();
      loadAbortRef.current?.abort();
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, [loadAll]);

  // Poll integrity status every 2.5s after each completed poll while a DISM/SFC job is running
  useEffect(() => {
    if (!runningIntegrityId) return;
    let active = true;
    let timer: number | null = null;
    const pollController = new AbortController();

    const scheduleNext = () => {
      if (!active || pollController.signal.aborted || !mountedRef.current) return;
      timer = window.setTimeout(() => {
        timer = null;
        void poll();
      }, 2500);
    };

    const poll = async () => {
      if (!active || pollController.signal.aborted || !mountedRef.current) return;
      let keepPolling = true;
      try {
        const intRes = await apiGet<IntegrityOverview>(
          '/api/diagnostics/integrity',
          pollController.signal
        );
        if (!active || pollController.signal.aborted || !mountedRef.current) return;
        setIntegrity(intRes);

        const nextRunning = intRes.runningJob?.actionId ?? null;
        if (!nextRunning && !localIntegrityPostActiveRef.current) {
          keepPolling = false;
          setRunningIntegrityId(null);
          const latest = intRes.actions
            .map((a) => a.lastResult)
            .filter((r): r is IntegrityRunResult => Boolean(r))
            .sort((a, b) => Date.parse(b.ranAt) - Date.parse(a.ranAt))[0];
          if (latest) {
            setSelectedLog((prev) => prev ?? latest);
          }
        }
      } catch {
        // ignore transient poll errors while background tool runs
      } finally {
        if (keepPolling) {
          scheduleNext();
        }
      }
    };

    scheduleNext();

    return () => {
      active = false;
      if (timer !== null) {
        window.clearTimeout(timer);
      }
      pollController.abort();
    };
  }, [runningIntegrityId]);

  async function handleRunIntegrity(action: IntegrityActionItem) {
    if (runningIntegrityId !== null || localIntegrityPostActiveRef.current) return;
    if (action.mode === 'repair' && confirmRepairId !== action.id) {
      setConfirmRepairId(action.id);
      return;
    }
    setConfirmRepairId(null);
    const token = ++integrityPostTokenRef.current;
    localIntegrityPostActiveRef.current = true;
    setRunningIntegrityId(action.id);
    setBanner(null);
    let integritySynced = false;
    try {
      const res = await apiPost<{ ok: true; result: IntegrityRunResult }>(
        '/api/diagnostics/integrity/run',
        { actionId: action.id }
      );
      if (!mountedRef.current) return;
      setSelectedLog(res.result);
      setBanner({
        kind: res.result.health === 'error' || res.result.health === 'corrupted' ? 'err' : 'ok',
        text: `${res.result.title}: ${res.result.summary}`,
      });
      integritySynced = await loadAll(undefined, true);
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : `${action.title} failed.`,
      });
    } finally {
      if (integrityPostTokenRef.current === token) {
        localIntegrityPostActiveRef.current = false;
        if (mountedRef.current && !integritySynced) {
          setRunningIntegrityId((prev) => (prev === action.id ? null : prev));
        }
      }
    }
  }

  async function handleRunNetworkProbe() {
    if (probingNetwork || probingNetworkRef.current) return;
    probingNetworkRef.current = true;
    setProbingNetwork(true);
    setBanner(null);
    try {
      const res = await apiPost<NetworkProbeResult>('/api/diagnostics/network/probe', {});
      if (!mountedRef.current) return;
      setProbe(res);
      if (res.pingError) {
        setBanner({ kind: 'err', text: `Ping probe failed: ${res.pingError}` });
      }
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Network latency & DNS probe failed.',
      });
    } finally {
      probingNetworkRef.current = false;
      if (mountedRef.current) setProbingNetwork(false);
    }
  }

  async function handleRunNetworkAction(action: NetworkActionMeta) {
    if (runningNetActionId !== null || netActionActiveRef.current) return;
    if (action.rebootRequired && confirmNetActionId !== action.id) {
      setConfirmNetActionId(action.id);
      return;
    }
    setConfirmNetActionId(null);
    netActionActiveRef.current = true;
    setRunningNetActionId(action.id);
    setBanner(null);
    try {
      const res = await apiPost<{
        ok: true;
        title: string;
        rebootRequired: boolean;
        output: string;
      }>('/api/diagnostics/network/action', { actionId: action.id });
      if (!mountedRef.current) return;
      setBanner({
        kind: 'ok',
        text:
          `${res.title} completed.` +
          (res.rebootRequired ? ' Restart Windows to finalize the Winsock catalog reset.' : ''),
      });
      await loadAll();
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : `${action.title} failed.`,
      });
    } finally {
      netActionActiveRef.current = false;
      if (mountedRef.current) setRunningNetActionId(null);
    }
  }

  async function handleCopyLog() {
    if (!selectedLog?.output) return;
    try {
      await navigator.clipboard.writeText(selectedLog.output);
      if (!mountedRef.current) return;
      setCopiedLog(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        copyTimerRef.current = null;
        if (mountedRef.current) setCopiedLog(false);
      }, 1800);
    } catch {
      // ignore clipboard restriction
    }
  }

  const readOnlyActions = (integrity?.actions ?? []).filter((a) => a.mode === 'read-only');
  const repairActions = (integrity?.actions ?? []).filter((a) => a.mode === 'repair');
  const primaryAdapter =
    network?.adapters.find((a) => a.status === 'Up' && a.gateway) ??
    network?.adapters.find((a) => a.status === 'Up') ??
    network?.adapters[0] ??
    null;

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <section className="surface-card-crafted flex flex-col justify-between gap-4 rounded-[20px] p-6 sm:flex-row sm:items-center">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-display text-2xl font-bold tracking-tight text-ink">
              System &amp; Network Diagnostics
            </h1>
            {integrity?.osInfo && (
              <span className="rounded-md bg-elevated px-2.5 py-1 font-mono text-[11px] font-semibold text-ink-secondary numeric-table">
                {integrity.osInfo.label}
              </span>
            )}
            {integrity?.pendingReboot.rebootPending && (
              <span className="rounded-md bg-amber-accent px-2.5 py-1 text-[11px] font-semibold text-white dark:text-anchor">
                Pending Reboot Detected
              </span>
            )}
          </div>
          <p className="mt-1 text-sm text-ink-secondary">
            Official Windows component store &amp; system file verification (DISM / SFC) plus live
            gateway latency, DNS benchmark, and TCP stack diagnostics.
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void loadAll()}
          className="inline-flex shrink-0 items-center gap-2 self-start whitespace-nowrap rounded-xl border border-border bg-elevated px-3.5 py-2 text-xs font-semibold text-ink transition-colors hover:border-border-strong disabled:opacity-50 sm:self-auto"
        >
          <RefreshCw size={14} className={cn(loading && 'animate-spin')} />
          Refresh State
        </button>
      </section>

      {banner && (
        <div
          role="status"
          className={cn(
            'rounded-xl border px-4 py-3 text-sm font-medium',
            banner.kind === 'ok'
              ? 'border-emerald-accent/30 bg-emerald-accent/10 text-emerald-strong dark:text-emerald-accent'
              : 'border-coral-accent/30 bg-coral-accent/10 text-coral-accent'
          )}
        >
          {banner.text}
        </div>
      )}

      {/* Sub-navigation */}
      <div className="flex flex-wrap gap-1.5">
        <button
          type="button"
          onClick={() => setTab('integrity')}
          className={cn(
            'inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition-colors',
            tab === 'integrity'
              ? 'bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
              : 'border border-border bg-card text-ink-secondary hover:text-ink'
          )}
        >
          <ShieldCheck size={14} />
          OS Integrity (DISM &amp; SFC)
        </button>
        <button
          type="button"
          onClick={() => setTab('network')}
          className={cn(
            'inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-semibold transition-colors',
            tab === 'network'
              ? 'bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
              : 'border border-border bg-card text-ink-secondary hover:text-ink'
          )}
        >
          <Network size={14} />
          Network, DNS &amp; TCP
        </button>
      </div>

      {tab === 'integrity' ? (
        <div className="flex flex-col gap-6">
          {/* Reboot & Servicing Status Strip */}
          {integrity && (
            <section className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <div className="surface-card-crafted rounded-[20px] p-4">
                <div className="text-xs font-medium text-ink-muted">CBS Component Servicing</div>
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  <span className="font-display text-base font-bold text-ink">
                    {integrity.pendingReboot.cbsPending ? 'Reboot Pending' : 'Clear'}
                  </span>
                  <span
                    className={cn(
                      'rounded-md px-2 py-0.5 text-[11px] font-semibold',
                      integrity.pendingReboot.cbsPending
                        ? 'bg-amber-accent text-white dark:text-anchor'
                        : 'bg-elevated text-ink-secondary'
                    )}
                  >
                    {integrity.pendingReboot.cbsPending ? 'Action Needed' : 'Ready'}
                  </span>
                </div>
              </div>

              <div className="surface-card-crafted rounded-[20px] p-4">
                <div className="text-xs font-medium text-ink-muted">Windows Update State</div>
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  <span className="font-display text-base font-bold text-ink">
                    {integrity.pendingReboot.windowsUpdatePending ? 'Restart Pending' : 'Up to Date'}
                  </span>
                  <span
                    className={cn(
                      'rounded-md px-2 py-0.5 text-[11px] font-semibold',
                      integrity.pendingReboot.windowsUpdatePending
                        ? 'bg-amber-accent text-white dark:text-anchor'
                        : 'bg-elevated text-ink-secondary'
                    )}
                  >
                    {integrity.pendingReboot.windowsUpdatePending ? 'Pending' : 'Idle'}
                  </span>
                </div>
              </div>

              <div className="surface-card-crafted rounded-[20px] p-4">
                <div className="text-xs font-medium text-ink-muted">Execution Privilege</div>
                <div className="mt-1.5 flex items-center justify-between gap-2">
                  <span className="font-display text-base font-bold text-ink">
                    {isAdmin ? 'Elevated Admin' : 'Standard User'}
                  </span>
                  <span
                    className={cn(
                      'rounded-md px-2 py-0.5 text-[11px] font-semibold',
                      isAdmin
                        ? 'bg-emerald-accent text-white dark:text-anchor'
                        : 'bg-amber-accent text-white dark:text-anchor'
                    )}
                  >
                    {isAdmin ? 'DISM / SFC Ready' : 'Admin Required'}
                  </span>
                </div>
              </div>
            </section>
          )}

          {/* Read-Only Verification */}
          <section className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck size={16} className="text-emerald-accent" />
                <h2 className="font-display text-base font-bold text-ink">
                  Read-Only Integrity Checks
                </h2>
              </div>
              <span className="text-xs text-ink-muted">
                Inspects Windows health without altering system files
              </span>
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
              {readOnlyActions.map((action) => {
                const isRunning = runningIntegrityId === action.id;
                const anotherRunning = Boolean(runningIntegrityId) && !isRunning;
                const locked = action.requiresAdmin && !isAdmin;
                return (
                  <article
                    key={action.id}
                    className="surface-card-crafted flex flex-col justify-between gap-4 rounded-[20px] p-5"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="font-display text-[15px] font-bold text-ink">
                          {action.title}
                        </h3>
                        <span className="shrink-0 rounded-md bg-elevated px-2 py-0.5 font-mono text-[10.5px] font-medium text-ink-secondary numeric-table">
                          {action.estimatedTime}
                        </span>
                      </div>

                      <p className="mt-2 text-xs leading-relaxed text-ink-secondary">
                        {action.description}
                      </p>

                      <div className="mt-3 truncate rounded-xl border border-border bg-elevated px-3 py-2 font-mono text-[11px] text-ink-muted">
                        {action.commandPreview}
                      </div>

                      {action.lastResult && (
                        <button
                          type="button"
                          onClick={() => setSelectedLog(action.lastResult)}
                          className="mt-3 flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-elevated/70 px-3 py-2 text-left transition-colors hover:border-border-strong"
                        >
                          <span className="truncate text-[11.5px] font-medium text-ink-secondary">
                            {action.lastResult.summary}
                          </span>
                          <span
                            className={cn(
                              'shrink-0 rounded-md px-2 py-0.5 text-[10.5px] font-semibold',
                              healthPillClass(action.lastResult.health)
                            )}
                          >
                            {healthLabel(action.lastResult.health)}
                          </span>
                        </button>
                      )}
                    </div>

                    <div className="flex items-center justify-between gap-2 border-t border-border pt-3">
                      {locked ? (
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-accent">
                          <Lock size={13} />
                          Administrator required
                        </span>
                      ) : (
                        <span className="text-[11px] font-medium text-ink-muted">Read-Only</span>
                      )}

                      <button
                        type="button"
                        disabled={locked || isRunning || anotherRunning}
                        onClick={() => void handleRunIntegrity(action)}
                        className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-accent px-3.5 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-40 dark:text-anchor"
                      >
                        <Play size={12} />
                        {isRunning ? 'Running...' : 'Run Check'}
                      </button>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>

          {/* Guided System Repair */}
          <section className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Wrench size={16} className="text-amber-accent" />
                <h2 className="font-display text-base font-bold text-ink">
                  Guided Component &amp; System File Repair
                </h2>
              </div>
              <span className="text-xs text-ink-muted">
                Recommended order: DISM RestoreHealth first, then SFC Scan &amp; Repair
              </span>
            </div>

            <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
              {repairActions.map((action) => {
                const isRunning = runningIntegrityId === action.id;
                const anotherRunning = Boolean(runningIntegrityId) && !isRunning;
                const locked = action.requiresAdmin && !isAdmin;
                const confirming = confirmRepairId === action.id;
                return (
                  <article
                    key={action.id}
                    className="surface-card-crafted flex flex-col justify-between gap-4 rounded-[20px] p-5"
                  >
                    <div>
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="font-display text-[15px] font-bold text-ink">
                          {action.title}
                        </h3>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <span className="rounded-md bg-amber-accent px-2 py-0.5 text-[10.5px] font-semibold text-white dark:text-anchor">
                            Repair
                          </span>
                          <span className="rounded-md bg-elevated px-2 py-0.5 font-mono text-[10.5px] font-medium text-ink-secondary numeric-table">
                            {action.estimatedTime}
                          </span>
                        </div>
                      </div>

                      <p className="mt-2 text-xs leading-relaxed text-ink-secondary">
                        {action.description}
                      </p>

                      <div className="mt-3 truncate rounded-xl border border-border bg-elevated px-3 py-2 font-mono text-[11px] text-ink-muted">
                        {action.commandPreview}
                      </div>

                      {action.lastResult && (
                        <button
                          type="button"
                          onClick={() => setSelectedLog(action.lastResult)}
                          className="mt-3 flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-elevated/70 px-3 py-2 text-left transition-colors hover:border-border-strong"
                        >
                          <span className="truncate text-[11.5px] font-medium text-ink-secondary">
                            {action.lastResult.summary}
                          </span>
                          <span
                            className={cn(
                              'shrink-0 rounded-md px-2 py-0.5 text-[10.5px] font-semibold',
                              healthPillClass(action.lastResult.health)
                            )}
                          >
                            {healthLabel(action.lastResult.health)}
                          </span>
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
                      {locked ? (
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-accent">
                          <Lock size={13} />
                          Administrator required
                        </span>
                      ) : confirming ? (
                        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-accent">
                          <ShieldAlert size={13} />
                          May take several minutes — confirm to start
                        </span>
                      ) : (
                        <span className="text-[11px] font-medium text-ink-muted">
                          Logged in Safety &amp; Updates
                        </span>
                      )}

                      <div className="flex items-center gap-2">
                        {confirming && (
                          <button
                            type="button"
                            onClick={() => setConfirmRepairId(null)}
                            className="rounded-xl border border-border bg-elevated px-3 py-1.5 text-xs font-semibold text-ink-secondary hover:text-ink"
                          >
                            Cancel
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={locked || isRunning || anotherRunning}
                          onClick={() => void handleRunIntegrity(action)}
                          className={cn(
                            'inline-flex items-center gap-1.5 rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-opacity hover:opacity-90 disabled:opacity-40',
                            confirming
                              ? 'bg-amber-accent text-white dark:text-anchor'
                              : 'border border-border bg-elevated text-ink hover:border-border-strong'
                          )}
                        >
                          <Wrench size={12} />
                          {isRunning
                            ? 'Repairing...'
                            : confirming
                              ? 'Confirm Repair'
                              : 'Run Repair'}
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          </section>

          {/* Diagnostic Output Console */}
          {selectedLog && (
            <section className="surface-card-crafted rounded-[20px] p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <Terminal size={16} className="text-emerald-accent" />
                  <h2 className="font-display text-base font-bold text-ink">
                    {selectedLog.title} Output
                  </h2>
                  <span
                    className={cn(
                      'rounded-md px-2 py-0.5 text-[11px] font-semibold',
                      healthPillClass(selectedLog.health)
                    )}
                  >
                    {healthLabel(selectedLog.health)}
                  </span>
                </div>

                <div className="flex items-center gap-3">
                  <span className="font-mono text-xs text-ink-muted numeric-table">
                    {formatDuration(selectedLog.durationMs)} · Exit {selectedLog.exitCode}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCopyLog()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-elevated px-3 py-1.5 text-xs font-semibold text-ink transition-colors hover:border-border-strong"
                  >
                    {copiedLog ? <Check size={13} /> : <Copy size={13} />}
                    {copiedLog ? 'Copied' : 'Copy Log'}
                  </button>
                </div>
              </div>

              <pre className="max-h-72 overflow-auto rounded-xl border border-border bg-sunken p-4 font-mono text-[11.5px] leading-relaxed text-ink whitespace-pre-wrap">
                {selectedLog.output || '(No output emitted by Windows tool.)'}
              </pre>
            </section>
          )}
        </div>
      ) : (
        /* Network, DNS & TCP Diagnostics Tab */
        <div className="flex flex-col gap-6">
          {/* Asymmetric Hero Anchor + 3 Live Probe KPI Cards */}
          <section className="grid grid-cols-1 gap-4 lg:grid-cols-12">
            <div className="surface-anchor-crafted flex flex-col justify-between gap-4 rounded-[20px] p-5 lg:col-span-5">
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-medium text-on-anchor-muted">
                    Primary Active Interface
                  </span>
                  {primaryAdapter?.linkSpeed && (
                    <span className="rounded-md bg-anchor-subtle px-2 py-0.5 font-mono text-[11px] font-semibold text-on-anchor numeric-table">
                      {primaryAdapter.linkSpeed}
                    </span>
                  )}
                </div>
                <div className="mt-2 truncate font-display text-xl font-bold text-on-anchor">
                  {primaryAdapter?.name ?? 'No Active Adapter'}
                </div>
                <div className="mt-1 truncate font-mono text-xs text-on-anchor-muted numeric-table">
                  {primaryAdapter?.ipv4
                    ? `IPv4 ${primaryAdapter.ipv4}${primaryAdapter.gateway ? ` · GW ${primaryAdapter.gateway}` : ''}`
                    : 'Waiting for IPv4 link'}
                </div>
              </div>

              <button
                type="button"
                disabled={probingNetwork}
                onClick={() => void handleRunNetworkProbe()}
                className="inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-accent px-4 py-2.5 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-50 dark:text-anchor"
              >
                <Activity size={14} className={cn(probingNetwork && 'animate-pulse')} />
                {probingNetwork ? 'Running Latency & DNS Probe...' : 'Run Latency & DNS Probe'}
              </button>
            </div>

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3 lg:col-span-7">
              <div className="surface-card-crafted flex flex-col justify-between rounded-[20px] p-5">
                <div className="text-xs font-medium text-ink-muted">LAN Gateway Ping</div>
                <div className="mt-3 font-display text-3xl font-bold text-ink numeric-kpi">
                  {probe?.summary.gatewayMs !== null && probe?.summary.gatewayMs !== undefined
                    ? `${probe.summary.gatewayMs}`
                    : '—'}
                  <span className="ml-1 font-sans text-sm font-medium text-ink-muted">ms</span>
                </div>
                <div className="mt-2 text-xs text-ink-secondary">
                  {probe ? 'Local router hop avg' : 'Run probe to measure'}
                </div>
              </div>

              <div className="surface-card-crafted flex flex-col justify-between rounded-[20px] p-5">
                <div className="text-xs font-medium text-ink-muted">Internet Latency Avg</div>
                <div className="mt-3 font-display text-3xl font-bold text-ink numeric-kpi">
                  {probe?.summary.avgInternetMs !== null && probe?.summary.avgInternetMs !== undefined
                    ? `${probe.summary.avgInternetMs}`
                    : '—'}
                  <span className="ml-1 font-sans text-sm font-medium text-ink-muted">ms</span>
                </div>
                <div className="mt-2 text-xs text-ink-secondary">
                  Cloudflare · Google · Quad9
                </div>
              </div>

              <div className="surface-card-crafted flex flex-col justify-between rounded-[20px] p-5">
                <div className="text-xs font-medium text-ink-muted">DNS Resolver Speed</div>
                <div className="mt-3 font-display text-3xl font-bold text-ink numeric-kpi">
                  {probe?.summary.avgDnsMs !== null && probe?.summary.avgDnsMs !== undefined
                    ? `${probe.summary.avgDnsMs}`
                    : '—'}
                  <span className="ml-1 font-sans text-sm font-medium text-ink-muted">ms</span>
                </div>
                <div className="mt-2 font-mono text-xs text-ink-secondary numeric-table">
                  {network?.dnsCacheCount !== null && network?.dnsCacheCount !== undefined
                    ? `${network.dnsCacheCount} cached DNS records`
                    : 'System DNS resolver'}
                </div>
              </div>
            </div>
          </section>

          {/* Probe Results Split */}
          {probe && (
            <section className="grid grid-cols-1 gap-4 lg:grid-cols-12">
              <div className="surface-card-crafted overflow-hidden rounded-[20px] p-5 lg:col-span-7">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Activity size={16} className="text-emerald-accent" />
                    <h2 className="font-display text-base font-bold text-ink">
                      ICMP Latency, Jitter &amp; Packet Loss
                    </h2>
                  </div>
                  <span className="font-mono text-[11px] text-ink-muted">4 samples / target</span>
                </div>

                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead>
                      <tr className="border-b border-border text-[11px] font-semibold uppercase tracking-wide text-ink-muted">
                        <th className="py-2 pr-3">Target</th>
                        <th className="py-2 pr-3">Avg</th>
                        <th className="py-2 pr-3">Min / Max</th>
                        <th className="py-2 pr-3">Jitter</th>
                        <th className="py-2 pr-3">Loss</th>
                        <th className="py-2 text-right">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border numeric-table">
                      {probe.pingTargets.map((row) => (
                        <tr key={row.id}>
                          <td className="py-2.5 pr-3">
                            <div className="font-semibold text-ink">{row.label}</div>
                            <div className="font-mono text-[11px] text-ink-muted">{row.host}</div>
                          </td>
                          <td className="py-2.5 pr-3 font-mono font-semibold text-ink">
                            {row.avgMs !== null ? `${row.avgMs} ms` : '—'}
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-ink-secondary">
                            {row.minMs !== null && row.maxMs !== null
                              ? `${row.minMs} / ${row.maxMs} ms`
                              : '—'}
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-ink-secondary">
                            {row.jitterMs !== null ? `${row.jitterMs} ms` : '—'}
                          </td>
                          <td className="py-2.5 pr-3 font-mono text-ink-secondary">
                            {row.lossPct}%
                          </td>
                          <td className="py-2.5 text-right">
                            <span
                              className={cn(
                                'inline-block rounded-md px-2 py-0.5 text-[10.5px] font-semibold',
                                row.status === 'good'
                                  ? 'bg-emerald-accent text-white dark:text-anchor'
                                  : row.status === 'degraded'
                                    ? 'bg-amber-accent text-white dark:text-anchor'
                                    : 'bg-coral-accent text-white'
                              )}
                            >
                              {row.status === 'good'
                                ? 'Good'
                                : row.status === 'degraded'
                                  ? 'Degraded'
                                  : 'Unreachable'}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="surface-card-crafted rounded-[20px] p-5 lg:col-span-5">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Globe size={16} className="text-emerald-accent" />
                    <h2 className="font-display text-base font-bold text-ink">
                      DNS Resolution Benchmark
                    </h2>
                  </div>
                  <span className="font-mono text-[11px] text-ink-muted numeric-table">
                    {probe.summary.dnsOkCount}/{probe.summary.dnsTotalCount} OK
                  </span>
                </div>

                <div className="divide-y divide-border">
                  {probe.dnsResults.map((item) => (
                    <div
                      key={item.domain}
                      className="flex items-center justify-between gap-3 py-3 first:pt-1 last:pb-0"
                    >
                      <div className="min-w-0">
                        <div className="truncate font-mono text-xs font-semibold text-ink">
                          {item.domain}
                        </div>
                        <div className="mt-0.5 truncate font-mono text-[11px] text-ink-muted">
                          {item.ok
                            ? `${item.resolvedAddress ?? 'Resolved'} (${item.recordCount} record${item.recordCount === 1 ? '' : 's'})`
                            : item.error || 'Resolution failed'}
                        </div>
                      </div>
                      <span
                        className={cn(
                          'shrink-0 rounded-md px-2 py-0.5 font-mono text-[11px] font-semibold numeric-table',
                          item.ok
                            ? 'bg-emerald-accent text-white dark:text-anchor'
                            : 'bg-coral-accent text-white'
                        )}
                      >
                        {item.ok ? `${item.latencyMs} ms` : 'Failed'}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </section>
          )}

          {/* Active Adapters + TCP Stack & Actions */}
          <section className="grid grid-cols-1 items-start gap-4 lg:grid-cols-12">
            {/* Active Adapters */}
            <div className="surface-card-crafted rounded-[20px] p-5 lg:col-span-7">
              <div className="mb-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Network size={16} className="text-emerald-accent" />
                  <h2 className="font-display text-base font-bold text-ink">
                    Active Network Adapters
                  </h2>
                </div>
                <span className="font-mono text-[11px] text-ink-muted numeric-table">
                  {network?.adapters.length ?? 0} detected
                </span>
              </div>

              <div className="divide-y divide-border">
                {!network || network.adapters.length === 0 ? (
                  <div className="py-6 text-center text-xs text-ink-muted">
                    {loading ? 'Inspecting Windows network adapters...' : 'No active adapters found.'}
                  </div>
                ) : (
                  network.adapters.map((ad) => (
                    <div key={ad.interfaceIndex} className="py-3.5 first:pt-1 last:pb-0">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <div className="font-display text-sm font-bold text-ink">{ad.name}</div>
                          <div className="truncate text-xs text-ink-muted">{ad.description}</div>
                        </div>
                        <div className="flex items-center gap-1.5">
                          {ad.linkSpeed && (
                            <span className="rounded-md bg-elevated px-2 py-0.5 font-mono text-[10.5px] font-semibold text-ink-secondary numeric-table">
                              {ad.linkSpeed}
                            </span>
                          )}
                          <span
                            className={cn(
                              'rounded-md px-2 py-0.5 text-[10.5px] font-semibold',
                              ad.status === 'Up'
                                ? 'bg-emerald-accent text-white dark:text-anchor'
                                : 'bg-elevated text-ink-muted'
                            )}
                          >
                            {ad.status}
                          </span>
                        </div>
                      </div>

                      <div className="mt-2.5 grid grid-cols-1 gap-x-4 gap-y-1.5 rounded-xl border border-border bg-elevated px-3 py-2.5 font-mono text-[11px] text-ink-secondary sm:grid-cols-2 numeric-table">
                        <div>
                          IPv4: <strong className="text-ink">{ad.ipv4 ?? '—'}</strong>
                        </div>
                        <div>
                          Gateway: <strong className="text-ink">{ad.gateway ?? '—'}</strong>
                        </div>
                        <div className="sm:col-span-2">
                          DNS:{' '}
                          <strong className="text-ink">
                            {ad.dnsServers.length > 0 ? ad.dnsServers.join(', ') : 'Automatic / None'}
                          </strong>
                          {ad.dhcpEnabled !== null && (
                            <span className="ml-2 text-ink-muted">
                              ({ad.dhcpEnabled ? 'DHCP' : 'Static'})
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* TCP Global Stack + Maintenance Actions */}
            <div className="flex flex-col gap-4 lg:col-span-5">
              <div className="surface-card-crafted rounded-[20px] p-5">
                <div className="mb-3 flex items-center justify-between gap-2">
                  <h2 className="font-display text-base font-bold text-ink">
                    Windows TCP/IP Stack
                  </h2>
                  <span className="font-mono text-[11px] text-ink-muted">Internet profile</span>
                </div>

                {network?.tcp ? (
                  <dl className="divide-y divide-border text-xs">
                    {[
                      ['Receive Auto-Tuning', network.tcp.autoTuningLevel],
                      ['Congestion Provider', network.tcp.congestionProvider],
                      ['ECN Capability', network.tcp.ecnCapability],
                      ['RFC 1323 Timestamps', network.tcp.timestamps],
                      ['Scaling Heuristics', network.tcp.scalingHeuristics],
                      [
                        'Initial RTO',
                        network.tcp.initialRtoMs !== null ? `${network.tcp.initialRtoMs} ms` : '—',
                      ],
                    ].map(([label, value]) => (
                      <div key={label} className="flex items-center justify-between gap-3 py-2">
                        <dt className="text-ink-secondary">{label}</dt>
                        <dd className="font-mono font-semibold text-ink numeric-table">
                          {value || '—'}
                        </dd>
                      </div>
                    ))}
                  </dl>
                ) : (
                  <div className="text-xs text-ink-muted">
                    {loading ? 'Loading TCP parameters...' : 'TCP stack metrics unavailable.'}
                  </div>
                )}
              </div>

              <div className="surface-card-crafted rounded-[20px] p-5">
                <h2 className="font-display text-base font-bold text-ink">
                  Safe Network Maintenance
                </h2>
                <p className="mt-1 text-xs text-ink-secondary">
                  Allowlisted built-in Windows network tools. All runs are recorded in Safety &amp;
                  Updates.
                </p>

                <div className="mt-4 flex flex-col gap-3">
                  {(network?.actions ?? []).map((action) => {
                    const locked = action.requiresAdmin && !isAdmin;
                    const isRunning = runningNetActionId === action.id;
                    const confirming = confirmNetActionId === action.id;
                    return (
                      <div
                        key={action.id}
                        className="rounded-xl border border-border bg-elevated p-3.5"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="font-display text-xs font-bold text-ink">
                            {action.title}
                          </div>
                          <span className="font-mono text-[10.5px] text-ink-muted">
                            {action.commandPreview}
                          </span>
                        </div>
                        <p className="mt-1 text-[11.5px] leading-relaxed text-ink-secondary">
                          {action.description}
                        </p>
                        <div className="mt-3 flex items-center justify-between gap-2">
                          {locked ? (
                            <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-accent">
                              <Lock size={12} />
                              Admin required
                            </span>
                          ) : action.rebootRequired ? (
                            <span className="text-[11px] text-ink-muted">Reboot required</span>
                          ) : (
                            <span className="text-[11px] text-ink-muted">Instant · Safe</span>
                          )}

                          <div className="flex items-center gap-1.5">
                            {confirming && (
                              <button
                                type="button"
                                onClick={() => setConfirmNetActionId(null)}
                                className="rounded-lg border border-border bg-card px-2.5 py-1 text-[11.5px] font-semibold text-ink-secondary hover:text-ink"
                              >
                                Cancel
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={locked || runningNetActionId !== null}
                              onClick={() => void handleRunNetworkAction(action)}
                              className={cn(
                                'rounded-lg px-3 py-1 text-[11.5px] font-semibold transition-opacity hover:opacity-90 disabled:opacity-40',
                                confirming
                                  ? 'bg-amber-accent text-white dark:text-anchor'
                                  : action.rebootRequired
                                    ? 'border border-border bg-card text-ink hover:border-border-strong'
                                    : 'bg-emerald-accent text-white dark:text-anchor'
                              )}
                            >
                              {isRunning
                                ? 'Running...'
                                : confirming
                                  ? 'Confirm Action'
                                  : action.title}
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          </section>
        </div>
      )}
    </div>
  );
}
