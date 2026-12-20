import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckSquare, RefreshCw, ShieldAlert, Square, Trash2 } from 'lucide-react';
import { cn } from '../lib/cn';
import { ApiRequestError, apiGet, apiPost } from '../lib/api';
import { formatBytes } from '../lib/format';
import type { CleanerScanResult, CleanerTarget } from '../types/rigpulse';

type CategoryFilter = 'all' | 'system' | 'gpu' | 'browser' | 'dev';

interface TargetCleanOutcome {
  id: string;
  name: string;
  ok: boolean;
  error?: string | null;
  warning?: string | null;
  remaining?: number | null;
  accessDeniedCount?: number;
  bytesFreed: number;
  filesDeleted: number;
  skipped: number;
}

interface CleanOutcome {
  totalBytesFreed: number;
  totalFilesDeleted: number;
  totalSkipped: number;
  outcomes?: TargetCleanOutcome[];
}

function reconcileAdminSelection(
  prev: Set<string>,
  targets: CleanerTarget[],
  isAdmin: boolean
): Set<string> | null {
  let changed = false;
  const next = new Set(prev);
  for (const t of targets) {
    if (!t.requiresAdmin) continue;
    if (isAdmin && t.ok !== false && t.risk === 'safe' && t.bytes > 0 && !next.has(t.id)) {
      next.add(t.id);
      changed = true;
    } else if (!isAdmin && next.has(t.id)) {
      next.delete(t.id);
      changed = true;
    }
  }
  return changed ? next : null;
}

export function CleanerView({ isAdmin }: { isAdmin: boolean }) {
  const [scanState, setScanState] = useState<
    | { status: 'loading' }
    | { status: 'error'; error: string }
    | { status: 'ready'; data: CleanerScanResult }
  >({ status: 'loading' });

  const [filter, setFilter] = useState<CategoryFilter>('all');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [confirming, setConfirming] = useState(false);
  const [cleaning, setCleaning] = useState(false);
  const [lastOutcome, setLastOutcome] = useState<CleanOutcome | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const isAdminRef = useRef(isAdmin);
  isAdminRef.current = isAdmin;
  const selectedIdsRef = useRef(selectedIds);
  selectedIdsRef.current = selectedIds;
  const scanSeqRef = useRef(0);
  const scanAbortRef = useRef<AbortController | null>(null);
  const cleaningRef = useRef(false);
  const mountedRef = useRef(true);

  const runScan = useCallback(async (signal?: AbortSignal) => {
    let effectiveSignal = signal;
    if (!effectiveSignal) {
      scanAbortRef.current?.abort();
      const controller = new AbortController();
      scanAbortRef.current = controller;
      effectiveSignal = controller.signal;
    }
    const seq = ++scanSeqRef.current;
    setScanState({ status: 'loading' });
    setConfirming(false);
    setActionError(null);
    try {
      const data = await apiGet<CleanerScanResult & { ok: true }>('/api/cleaner/scan', effectiveSignal);
      if (effectiveSignal.aborted || !mountedRef.current || seq !== scanSeqRef.current) return;
      setScanState({ status: 'ready', data });
      // Auto-select safe, non-zero, non-blocked targets
      const defaults = new Set<string>();
      for (const t of data.targets) {
        if (t.ok !== false && t.risk === 'safe' && t.bytes > 0 && (!t.requiresAdmin || isAdminRef.current)) {
          defaults.add(t.id);
        }
      }
      setSelectedIds(defaults);
    } catch (err) {
      if (effectiveSignal.aborted || !mountedRef.current || seq !== scanSeqRef.current) return;
      setScanState({
        status: 'error',
        error: err instanceof Error ? err.message : 'Cache scan failed.',
      });
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const controller = new AbortController();
    scanAbortRef.current = controller;
    void runScan(controller.signal);
    return () => {
      mountedRef.current = false;
      controller.abort();
      scanAbortRef.current?.abort();
    };
  }, [runScan]);

  // Update admin-gated default selections when privilege state settles without re-scanning disk
  useEffect(() => {
    if (scanState.status !== 'ready') return;
    const next = reconcileAdminSelection(selectedIdsRef.current, scanState.data.targets, isAdmin);
    if (!next) return;
    setSelectedIds(next);
    setConfirming(false);
  }, [isAdmin, scanState]);

  function toggleTarget(id: string) {
    if (cleaning || cleaningRef.current) return;
    setConfirming(false);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleClean() {
    if (selectedIds.size === 0 || cleaning || cleaningRef.current) return;
    cleaningRef.current = true;
    setCleaning(true);
    setActionError(null);
    setLastOutcome(null);
    try {
      const res = await apiPost<CleanOutcome & { ok: true }>('/api/cleaner/clean', {
        targetIds: Array.from(selectedIds),
      });
      if (!mountedRef.current) return;
      setLastOutcome(res);
      setConfirming(false);
      await runScan();
    } catch (err) {
      if (!mountedRef.current) return;
      if (
        err instanceof ApiRequestError &&
        err.payload &&
        Array.isArray(err.payload.outcomes)
      ) {
        const payload = err.payload;
        setLastOutcome({
          totalBytesFreed: Number(payload.totalBytesFreed) || 0,
          totalFilesDeleted: Number(payload.totalFilesDeleted) || 0,
          totalSkipped: Number(payload.totalSkipped) || 0,
          outcomes: payload.outcomes as TargetCleanOutcome[],
        });
        setConfirming(false);
        await runScan();
      } else {
        setActionError(err instanceof Error ? err.message : 'Cleanup failed.');
      }
    } finally {
      cleaningRef.current = false;
      if (mountedRef.current) setCleaning(false);
    }
  }

  const targets = scanState.status === 'ready' ? scanState.data.targets : [];
  const filtered =
    filter === 'all' ? targets : targets.filter((t) => t.category === filter);

  const selectedBytes = targets
    .filter((t) => selectedIds.has(t.id))
    .reduce((sum, t) => sum + t.bytes, 0);
  const visibleSelectedCount = filtered.filter((t) => selectedIds.has(t.id)).length;
  const hiddenSelectedCount = Math.max(0, selectedIds.size - visibleSelectedCount);

  return (
    <div className="flex flex-col gap-6">
      {/* Header & Summary Card */}
      <section className="surface-card-crafted flex flex-col justify-between gap-4 rounded-[20px] p-6 sm:flex-row sm:items-center">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-ink">
            Smart Deep Cleaner
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Dry-run first. Only verified system, GPU shader, browser cache, and developer caches
            are scanned—never cookies, logins, personal folders, or symlinks.
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-4">
          <div className="shrink-0 text-right">
            <div className="whitespace-nowrap text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
              Reclaimable Found
            </div>
            <div className="whitespace-nowrap font-display text-2xl font-bold text-ink numeric-kpi">
              {scanState.status === 'ready'
                ? formatBytes(scanState.data.totalReclaimableBytes)
                : '—'}
            </div>
          </div>
          <button
            type="button"
            disabled={scanState.status === 'loading' || cleaning}
            onClick={() => {
              setLastOutcome(null);
              void runScan();
            }}
            className="inline-flex shrink-0 items-center gap-2 whitespace-nowrap rounded-xl border border-border bg-elevated px-3.5 py-2 text-xs font-semibold text-ink transition-colors hover:border-border-strong disabled:opacity-50"
          >
            <RefreshCw size={14} className={cn(scanState.status === 'loading' && 'animate-spin')} />
            Rescan
          </button>
        </div>
      </section>

      {lastOutcome && (() => {
        const outcomes = lastOutcome.outcomes ?? [];
        const failedOutcomes = outcomes.filter((o) => !o.ok);
        const warningOutcomes = outcomes.filter((o) => o.ok && Boolean(o.warning));
        const hasIssues = failedOutcomes.length > 0 || warningOutcomes.length > 0;
        return (
          <div
            role="status"
            className={cn(
              'rounded-xl border px-4 py-3 text-sm font-medium',
              hasIssues
                ? 'border-amber-accent/40 bg-amber-accent/10 text-ink'
                : 'border-emerald-accent/30 bg-emerald-accent/10 text-emerald-strong dark:text-emerald-accent'
            )}
          >
            <div>
              {hasIssues ? 'Cleanup finished with warnings: freed ' : 'Cleanup finished: freed '}
              <span className="font-mono font-bold numeric-table">
                {formatBytes(lastOutcome.totalBytesFreed)}
              </span>{' '}
              ({lastOutcome.totalFilesDeleted.toLocaleString()} files removed,{' '}
              {lastOutcome.totalSkipped.toLocaleString()} locked/in-use skipped).
            </div>
            {failedOutcomes.length > 0 && (
              <ul className="mt-2 space-y-1 text-xs text-coral-accent">
                {failedOutcomes.map((o) => (
                  <li key={o.id}>
                    <strong>{o.name}:</strong>{' '}
                    {o.error
                      ? o.warning
                        ? `${o.error} (${o.warning})`
                        : o.error
                      : o.warning || 'Target could not be cleaned.'}
                  </li>
                ))}
              </ul>
            )}
            {warningOutcomes.length > 0 && (
              <ul className="mt-2 space-y-1 text-xs text-amber-accent">
                {warningOutcomes.map((o) => (
                  <li key={o.id}>
                    <strong>{o.name}:</strong> {o.warning}
                  </li>
                ))}
              </ul>
            )}
          </div>
        );
      })()}

      {actionError && (
        <div
          role="alert"
          className="rounded-xl border border-coral-accent/30 bg-coral-accent/10 px-4 py-3 text-sm font-medium text-coral-accent"
        >
          {actionError}
        </div>
      )}

      {/* Filter pills + Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          {(
            [
              { id: 'all', label: 'All Targets' },
              { id: 'system', label: 'Windows System' },
              { id: 'gpu', label: 'GPU Shaders' },
              { id: 'browser', label: 'Browsers' },
              { id: 'dev', label: 'Dev Caches' },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setFilter(tab.id)}
              className={cn(
                'rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-colors',
                filter === tab.id
                  ? 'bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
                  : 'border border-border bg-card text-ink-secondary hover:text-ink'
              )}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2.5">
          <span className="font-mono text-xs text-ink-secondary numeric-table">
            Selected: <strong className="text-ink">{selectedIds.size}</strong> ({formatBytes(selectedBytes)}
            {hiddenSelectedCount > 0 ? `, ${hiddenSelectedCount} in other tabs` : ''})
          </span>

          {!confirming ? (
            <button
              type="button"
              disabled={selectedIds.size === 0 || cleaning || scanState.status !== 'ready'}
              onClick={() => setConfirming(true)}
              className="inline-flex items-center gap-2 rounded-xl bg-emerald-accent px-4 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-40 dark:text-anchor"
            >
              <Trash2 size={14} />
              Clean Selected
            </button>
          ) : (
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={cleaning}
                onClick={() => void handleClean()}
                className="inline-flex items-center gap-1.5 rounded-xl bg-coral-accent px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
              >
                <ShieldAlert size={14} />
                {cleaning ? 'Cleaning...' : 'Confirm Delete'}
              </button>
              <button
                type="button"
                disabled={cleaning}
                onClick={() => setConfirming(false)}
                className="rounded-xl border border-border bg-card px-3 py-2 text-xs font-semibold text-ink-secondary"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      </div>

      {/* Targets Table */}
      <section className="surface-card-crafted overflow-hidden rounded-[20px]">
        {scanState.status === 'loading' ? (
          <div className="p-10 text-center text-sm text-ink-muted">
            Measuring cache directories safely...
          </div>
        ) : scanState.status === 'error' ? (
          <div className="p-10 text-center text-sm text-coral-accent">{scanState.error}</div>
        ) : (
          <div className="divide-y divide-border">
            {filtered.map((target) => {
              const checked = selectedIds.has(target.id);
              const needsElevation = target.requiresAdmin && !isAdmin;
              return (
                <div
                  key={target.id}
                  className={cn(
                    'flex flex-col justify-between gap-3 px-5 py-4 transition-colors sm:flex-row sm:items-center',
                    checked ? 'bg-emerald-accent/[0.04]' : 'hover:bg-elevated/60'
                  )}
                >
                  <div className="flex min-w-0 items-start gap-3.5">
                    <button
                      type="button"
                      disabled={cleaning}
                      onClick={() => toggleTarget(target.id)}
                      aria-pressed={checked}
                      aria-label={`Select ${target.name}`}
                      className="-ml-1.5 -mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg p-1.5 text-ink-secondary transition-colors hover:bg-elevated hover:text-ink disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {checked ? (
                        <CheckSquare size={18} className="text-emerald-accent" />
                      ) : (
                        <Square size={18} />
                      )}
                    </button>

                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-display text-sm font-semibold text-ink">
                          {target.name}
                        </span>
                        <span className="rounded-md bg-elevated px-2 py-0.5 text-[10.5px] font-semibold uppercase tracking-wide text-ink-secondary">
                          {target.category}
                        </span>
                        {target.risk === 'moderate' && (
                          <span className="rounded-md bg-amber-accent px-2 py-0.5 text-[10.5px] font-semibold text-white dark:text-anchor">
                            Permanent
                          </span>
                        )}
                        {needsElevation && (
                          <span className="rounded-md border border-amber-accent/40 px-2 py-0.5 text-[10.5px] font-medium text-amber-accent">
                            Admin recommended
                          </span>
                        )}
                        {target.ok === false && (
                          <span className="rounded-md border border-amber-accent/40 bg-amber-accent/10 px-2 py-0.5 text-[10.5px] font-semibold text-amber-accent">
                            Scan unavailable
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-ink-secondary">{target.description}</p>
                      <div className="mt-1 truncate font-mono text-[11px] text-ink-muted">
                        {target.paths.join(' · ')}
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center justify-end gap-4 pl-8 sm:pl-0">
                    <div className="text-right">
                      {target.ok === false ? (
                        <>
                          <div className="font-mono text-sm font-bold text-amber-accent">
                            Unavailable
                          </div>
                          <div className="font-mono text-[11px] text-ink-muted">
                            Could not inspect
                          </div>
                        </>
                      ) : (
                        <>
                          <div className="font-mono text-sm font-bold text-ink numeric-table">
                            {target.exists ? formatBytes(target.bytes) : 'Not present'}
                          </div>
                          <div className="font-mono text-[11px] text-ink-muted numeric-table">
                            {target.files.toLocaleString()}
                            {target.truncated ? '+' : ''} files
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
