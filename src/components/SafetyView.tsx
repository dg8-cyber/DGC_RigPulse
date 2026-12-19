import { useEffect, useState } from 'react';
import { History, Lock, RefreshCw, RotateCcw, ShieldCheck } from 'lucide-react';
import { cn } from '../lib/cn';
import { apiGet, apiPost } from '../lib/api';
import { formatRelativeDate } from '../lib/format';
import type { AuditEntry } from '../types/rigpulse';

export function SafetyView({ isAdmin }: { isAdmin: boolean }) {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [restoreDesc, setRestoreDesc] = useState('RigPulse Pre-Optimization Checkpoint');
  const [creatingRestore, setCreatingRestore] = useState(false);
  const [revertingId, setRevertingId] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  async function loadAudit(signal?: AbortSignal) {
    setLoading(true);
    try {
      const res = await apiGet<{ ok: true; entries: AuditEntry[] }>('/api/safety/audit', signal);
      setEntries(res.entries);
    } catch (err) {
      if (signal?.aborted) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to load rollback log.',
      });
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void loadAudit(controller.signal);
    return () => controller.abort();
  }, []);

  async function handleCreateRestorePoint(e: React.FormEvent) {
    e.preventDefault();
    setCreatingRestore(true);
    setBanner(null);
    try {
      await apiPost('/api/safety/restore-point', { description: restoreDesc.trim() });
      setBanner({ kind: 'ok', text: `Created Windows System Restore Point "${restoreDesc.trim()}".` });
      await loadAudit();
    } catch (err) {
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Could not create restore point.',
      });
    } finally {
      setCreatingRestore(false);
    }
  }

  async function handleRevert(entry: AuditEntry) {
    setRevertingId(entry.id);
    setBanner(null);
    try {
      await apiPost('/api/safety/revert', { id: entry.id });
      setBanner({ kind: 'ok', text: `Reverted: ${entry.summary}` });
      await loadAudit();
    } catch (err) {
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Rollback failed.',
      });
    } finally {
      setRevertingId(null);
    }
  }

  return (
    <div className="flex flex-col gap-6">
      <section className="surface-card-crafted rounded-[20px] p-6">
        <h1 className="font-display text-2xl font-bold tracking-tight text-ink">
          Safety & Rollback Center
        </h1>
        <p className="mt-1 text-sm text-ink-secondary">
          Every power plan switch, startup toggle, and registry tweak is logged locally to{' '}
          <code className="rounded bg-elevated px-1.5 py-0.5 font-mono text-xs text-ink">
            data/audit-log.json
          </code>{' '}
          with its exact previous value for one-click rollback.
        </p>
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

      {/* Privilege + Restore Point Split */}
      <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <article className="surface-card-crafted rounded-[20px] p-5">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-base font-bold text-ink">Elevation Status</h2>
            {isAdmin ? (
              <span className="rounded-md bg-emerald-accent px-2.5 py-0.5 text-xs font-semibold text-white dark:text-anchor">
                Administrator
              </span>
            ) : (
              <span className="rounded-md bg-amber-accent px-2.5 py-0.5 text-xs font-semibold text-white dark:text-anchor">
                Standard User
              </span>
            )}
          </div>

          {isAdmin ? (
            <p className="mt-3 text-xs leading-relaxed text-ink-secondary">
              RigPulse is running elevated. Full access to HKLM tweaks, machine-wide startup items,
              Windows Update cache cleanup, driver backup export, and System Restore Points is
              unlocked.
            </p>
          ) : (
            <div className="mt-3 space-y-2.5 text-xs text-ink-secondary">
              <p>
                User-level tweaks, cache cleaning, live telemetry, and Winget upgrades work right
                now. To unlock HKLM tweaks, machine-wide startup items, driver export backups, and
                System Restore Points, launch{' '}
                <code className="rounded bg-elevated px-1.5 py-0.5 font-mono text-ink">
                  RigPulse.exe
                </code>{' '}
                or run from an elevated PowerShell terminal:
              </p>
              <pre className="overflow-x-auto rounded-xl border border-border bg-elevated p-3 font-mono text-[11px] text-ink">
                npm.cmd start
              </pre>
            </div>
          )}
        </article>

        <article className="surface-card-crafted rounded-[20px] p-5">
          <div className="flex items-center gap-2">
            <ShieldCheck size={16} className="text-emerald-accent" />
            <h2 className="font-display text-base font-bold text-ink">
              Windows System Restore Point
            </h2>
          </div>
          <p className="mt-1.5 text-xs text-ink-secondary">
            Creates an OS-level snapshot via <code className="font-mono">Checkpoint-Computer</code>{' '}
            before major driver or system tuning changes.
          </p>

          <form onSubmit={(e) => void handleCreateRestorePoint(e)} className="mt-4 flex gap-2">
            <input
              type="text"
              value={restoreDesc}
              onChange={(e) => setRestoreDesc(e.target.value)}
              maxLength={80}
              aria-label="Restore point description"
              className="min-w-0 flex-1 rounded-xl border border-border bg-elevated px-3 py-2 text-xs text-ink"
            />
            <button
              type="submit"
              disabled={!isAdmin || creatingRestore || !restoreDesc.trim()}
              className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-emerald-accent px-4 py-2 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-40 dark:text-anchor"
            >
              {!isAdmin && <Lock size={13} />}
              {creatingRestore ? 'Creating...' : 'Create Checkpoint'}
            </button>
          </form>
        </article>
      </section>

      {/* Audit & Rollback Log */}
      <section className="surface-card-crafted overflow-hidden rounded-[20px]">
        <div className="flex items-center justify-between border-b border-border px-5 py-4">
          <div className="flex items-center gap-2">
            <History size={16} className="text-ink-muted" />
            <h2 className="font-display text-base font-bold text-ink">
              Action History & Rollback Log
            </h2>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={() => void loadAudit()}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-elevated px-2.5 py-1 text-xs font-medium text-ink-secondary hover:text-ink"
          >
            <RefreshCw size={12} className={cn(loading && 'animate-spin')} />
            Refresh
          </button>
        </div>

        <div className="divide-y divide-border">
          {loading ? (
            <div className="p-8 text-center text-sm text-ink-muted">Loading audit history...</div>
          ) : entries.length === 0 ? (
            <div className="p-10 text-center text-sm text-ink-muted">
              No changes recorded yet. Actions you run across Cleaner, Optimizer, and Drivers will
              appear here.
            </div>
          ) : (
            entries.map((entry) => {
              const canRevert = entry.reversible && entry.status !== 'reverted';
              const isBusy = revertingId === entry.id;
              return (
                <div
                  key={entry.id}
                  className="flex flex-col justify-between gap-3 px-5 py-4 sm:flex-row sm:items-center"
                >
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded-md bg-elevated px-2 py-0.5 font-mono text-[10.5px] font-semibold uppercase text-ink-secondary">
                        {entry.category}
                      </span>
                      <span className="font-display text-sm font-semibold text-ink">
                        {entry.summary}
                      </span>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-3 font-mono text-[11px] text-ink-muted">
                      <span>{formatRelativeDate(entry.timestamp)}</span>
                      <span>Target: {entry.target}</span>
                      {entry.status === 'reverted' && (
                        <span className="text-emerald-accent">Reverted</span>
                      )}
                    </div>
                  </div>

                  <div className="shrink-0">
                    {canRevert ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleRevert(entry)}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-elevated px-3 py-1.5 text-xs font-semibold text-ink transition-colors hover:border-border-strong disabled:opacity-45"
                      >
                        <RotateCcw size={13} />
                        {isBusy ? 'Reverting...' : 'Revert'}
                      </button>
                    ) : entry.status === 'reverted' ? (
                      <span className="rounded-md bg-elevated px-2.5 py-1 text-[11px] font-semibold text-ink-muted">
                        Restored
                      </span>
                    ) : (
                      <span className="text-[11px] text-ink-muted">Logged</span>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      </section>
    </div>
  );
}
