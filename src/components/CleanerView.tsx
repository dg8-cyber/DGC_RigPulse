import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckSquare, RefreshCw, ShieldAlert, Square, Trash2 } from 'lucide-react';
import { cn } from '../lib/cn';
import { apiGet, apiPost } from '../lib/api';
import { formatBytes } from '../lib/format';
import type { CleanerScanResult } from '../types/rigpulse';

type CategoryFilter = 'all' | 'system' | 'gpu' | 'dev';

interface CleanOutcome {
  totalBytesFreed: number;
  totalFilesDeleted: number;
  totalSkipped: number;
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
  const scanSeqRef = useRef(0);

  const runScan = useCallback(async (signal?: AbortSignal) => {
    const seq = ++scanSeqRef.current;
    setScanState({ status: 'loading' });
    setConfirming(false);
    setActionError(null);
    try {
      const data = await apiGet<CleanerScanResult & { ok: true }>('/api/cleaner/scan', signal);
      if (signal?.aborted || seq !== scanSeqRef.current) return;
      setScanState({ status: 'ready', data });
      // Auto-select safe, non-zero, non-blocked targets
      const defaults = new Set<string>();
      for (const t of data.targets) {
        if (t.risk === 'safe' && t.bytes > 0 && (!t.requiresAdmin || isAdminRef.current)) {
          defaults.add(t.id);
        }
      }
      setSelectedIds(defaults);
    } catch (err) {
      if (signal?.aborted || seq !== scanSeqRef.current) return;
      setScanState({
        status: 'error',
        error: err instanceof Error ? err.message : 'Cache scan failed.',
      });
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void runScan(controller.signal);
    return () => controller.abort();
  }, [runScan]);

  // Update admin-gated default selections when privilege state settles without re-scanning disk
  useEffect(() => {
    if (scanState.status !== 'ready') return;
    setSelectedIds((prev) => {
      const next = new Set(prev);
      let changed = false;
      for (const t of scanState.data.targets) {
        if (!t.requiresAdmin) continue;
        if (isAdmin && t.risk === 'safe' && t.bytes > 0 && !next.has(t.id)) {
          next.add(t.id);
          changed = true;
        } else if (!isAdmin && next.has(t.id)) {
          next.delete(t.id);
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [isAdmin, scanState]);

  function toggleTarget(id: string) {
    setConfirming(false);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleClean() {
    if (selectedIds.size === 0) return;
    setCleaning(true);
    setActionError(null);
    try {
      const res = await apiPost<CleanOutcome & { ok: true }>('/api/cleaner/clean', {
        targetIds: Array.from(selectedIds),
      });
      setLastOutcome(res);
      setConfirming(false);
      await runScan();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Cleanup failed.');
    } finally {
      setCleaning(false);
    }
  }

  const targets = scanState.status === 'ready' ? scanState.data.targets : [];
  const filtered =
    filter === 'all' ? targets : targets.filter((t) => t.category === filter);

  const selectedBytes = targets
    .filter((t) => selectedIds.has(t.id))
    .reduce((sum, t) => sum + t.bytes, 0);

  return (
    <div className="flex flex-col gap-6">
      {/* Header & Summary Card */}
      <section className="surface-card-crafted flex flex-col justify-between gap-4 rounded-[20px] p-6 sm:flex-row sm:items-center">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-ink">
            Smart Deep Cleaner
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Dry-run first. Only verified system, GPU shader, and developer caches are scanned—never
            personal folders or symlinks.
          </p>
        </div>

        <div className="flex items-center gap-4">
          <div className="text-right">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-ink-muted">
              Reclaimable Found
            </div>
            <div className="font-display text-2xl font-bold text-ink numeric-kpi">
              {scanState.status === 'ready'
                ? formatBytes(scanState.data.totalReclaimableBytes)
                : '—'}
            </div>
          </div>
          <button
            type="button"
            disabled={scanState.status === 'loading' || cleaning}
            onClick={() => void runScan()}
            className="inline-flex items-center gap-2 rounded-xl border border-border bg-elevated px-3.5 py-2 text-xs font-semibold text-ink transition-colors hover:border-border-strong disabled:opacity-50"
          >
            <RefreshCw size={14} className={cn(scanState.status === 'loading' && 'animate-spin')} />
            Rescan
          </button>
        </div>
      </section>

      {lastOutcome && (
        <div
          role="status"
          className="rounded-xl border border-emerald-accent/30 bg-emerald-accent/10 px-4 py-3 text-sm font-medium text-emerald-strong dark:text-emerald-accent"
        >
          Cleanup finished: freed{' '}
          <span className="font-mono font-bold numeric-table">
            {formatBytes(lastOutcome.totalBytesFreed)}
          </span>{' '}
          ({lastOutcome.totalFilesDeleted.toLocaleString()} files removed,{' '}
          {lastOutcome.totalSkipped.toLocaleString()} locked/in-use skipped).
        </div>
      )}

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
            Selected: <strong className="text-ink">{selectedIds.size}</strong> ({formatBytes(selectedBytes)})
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
                      onClick={() => toggleTarget(target.id)}
                      aria-pressed={checked}
                      aria-label={`Select ${target.name}`}
                      className="-ml-1.5 -mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg p-1.5 text-ink-secondary transition-colors hover:bg-elevated hover:text-ink"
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
                      </div>
                      <p className="mt-1 text-xs text-ink-secondary">{target.description}</p>
                      <div className="mt-1 truncate font-mono text-[11px] text-ink-muted">
                        {target.paths.join(' · ')}
                      </div>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center justify-end gap-4 pl-8 sm:pl-0">
                    <div className="text-right">
                      <div className="font-mono text-sm font-bold text-ink numeric-table">
                        {target.exists ? formatBytes(target.bytes) : 'Not present'}
                      </div>
                      <div className="font-mono text-[11px] text-ink-muted numeric-table">
                        {target.files.toLocaleString()}
                        {target.truncated ? '+' : ''} files
                      </div>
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
