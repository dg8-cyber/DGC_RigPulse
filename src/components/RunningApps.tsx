import { memo, type ReactNode, useMemo, useState } from 'react';
import { ArrowDownWideNarrow, ChevronDown, ChevronUp, Lock, RefreshCw, Search, X } from 'lucide-react';
import { apiPost } from '../lib/api';
import { cn } from '../lib/cn';
import { formatBytes } from '../lib/format';
import { useRunningApps, useTelemetryStatus } from '../lib/useTelemetry';
import type { AppProgram, RunningApp } from '../types/rigpulse';
import { AppTile } from './AppTile';

/** How many apps a narrow window shows at first. */
const FEW = 6;
const PRIORITIES = [
  ['Idle', 'Lowest'],
  ['BelowNormal', 'Below normal'],
  ['Normal', 'Normal'],
  ['AboveNormal', 'Above normal'],
  ['High', 'High'],
] as const;

/** Tells the service which program is meant, so that it never touches one that took over its number. */
const pointAt = ({ pid, name, startTime }: AppProgram) => ({
  pid,
  expectedName: name,
  ...(startTime && { expectedStartTime: startTime }),
});

/** Who made the app, and a warning if any member executable is unsigned or invalid. */
function Maker({ programs }: { programs: AppProgram[] }) {
  const invalid = programs.find((p) => p.signatureStatus === 'invalid');
  if (invalid) {
    return (
      <p className="py-1.5 font-medium text-amber-strong dark:text-amber-accent">
        The signature of {invalid.name} is not valid. Someone may have changed it.
      </p>
    );
  }
  const unsigned = programs.find((p) => p.signatureStatus === 'unsigned');
  if (unsigned) {
    return (
      <p className="py-1.5 font-medium text-amber-strong dark:text-amber-accent">
        {unsigned.name} is not signed, so Windows can’t tell who made it.
      </p>
    );
  }
  const signer = programs.find((p) => p.signerName)?.signerName;
  return signer ? <p className="py-1.5">Made by {signer}</p> : null;
}

function Programs({
  app,
  busy,
  onPriority,
}: {
  app: RunningApp;
  busy: boolean;
  onPriority: (program: AppProgram, priority: string) => Promise<void>;
}) {
  const [chosen, setChosen] = useState<{ pid: number; priority: string } | null>(null);
  const more = app.programCount - app.programs.length;

  async function choose(program: AppProgram, priority: string) {
    setChosen({ pid: program.pid, priority }); // Stays in the box until the list shows it, too
    await onPriority(program, priority);
    setChosen(null);
  }

  return (
    <div className="mb-2 ml-11 rounded-xl border border-border bg-elevated px-3 py-1 text-xs text-ink-secondary">
      <Maker programs={app.programs} />
      <ul>
        {app.programs.map((program) => (
          <li key={program.pid} className="flex items-center gap-3 py-1.5 numeric-table">
            <span className="min-w-0 flex-1 truncate">
              {program.name} <span className="text-ink-muted">ID {program.pid}</span>
            </span>
            {(program.signatureStatus === 'unsigned' || program.signatureStatus === 'invalid') && (
              <span className="shrink-0 rounded-md bg-amber-accent/15 px-1.5 py-0.5 text-[10.5px] font-semibold text-amber-strong dark:text-amber-accent">
                {program.signatureStatus === 'invalid' ? 'Invalid sig' : 'Unsigned'}
              </span>
            )}
            <span className="shrink-0">{formatBytes(program.memoryBytes, 0)}</span>
            {program.priority && !program.isProtected && (
              <label className="flex shrink-0 items-center gap-1.5">
                Priority
                <select
                  value={chosen?.pid === program.pid ? chosen.priority : program.priority}
                  disabled={busy}
                  onChange={(event) => void choose(program, event.target.value)}
                  className="rounded-md border border-border bg-card px-1.5 py-0.5 text-xs text-ink disabled:opacity-50"
                >
                  {PRIORITIES.map(([value, label]) => (
                    <option key={value} value={value}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </li>
        ))}
        {more > 0 && (
          <li className="py-1.5 text-ink-muted">
            and {more} smaller {more === 1 ? 'one' : 'ones'}
          </li>
        )}
      </ul>
    </div>
  );
}

function CannotClose({ kind }: { kind: RunningApp['kind'] }) {
  return (
    <span className="inline-flex items-center gap-1.5 py-1.5 text-xs text-ink-muted">
      {kind === 'own' ? (
        'This app'
      ) : (
        <>
          <Lock size={12} />
          {kind === 'windows' ? 'Part of Windows' : 'Protected'}
        </>
      )}
    </span>
  );
}

function AppRow({ app, share, children }: { app: RunningApp; share: number; children: ReactNode }) {
  return (
    <>
      <span className="hidden h-1.5 w-20 shrink-0 overflow-hidden rounded-full bg-sunken @lg:block @4xl:w-14">
        <span
          className="block h-full origin-left rounded-full bg-emerald-accent"
          style={{ transform: `scaleX(${share})` }}
        />
      </span>
      <span className="w-16 shrink-0 text-right text-[13px] font-semibold text-ink numeric-table">
        {formatBytes(app.memoryBytes, app.memoryBytes < 1024 ** 3 ? 0 : 1)}
      </span>
      <span className="flex w-28 shrink-0 justify-end">{children}</span>
    </>
  );
}

/** The apps that use the most memory, one line each. */
export const RunningApps = memo(function RunningApps() {
  const apps = useRunningApps();
  const { connected, refreshing, refreshSnapshot } = useTelemetryStatus();
  const [showAll, setShowAll] = useState(false);
  const [query, setQuery] = useState('');
  const [userAppsOnly, setUserAppsOnly] = useState(false);
  const [sortBy, setSortBy] = useState<'memory' | 'name'>('memory');
  const [openId, setOpenId] = useState<string | null>(null);
  const [askingId, setAskingId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const visibleApps = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = apps.filter((app) => {
      if (userAppsOnly && (app.kind === 'windows' || app.kind === 'service')) return false;
      if (!q) return true;
      return (
        app.name.toLowerCase().includes(q) ||
        app.programs.some((p) => p.name.toLowerCase().includes(q) || String(p.pid) === q)
      );
    });
    if (sortBy === 'name') {
      return [...filtered].sort((a, b) => a.name.localeCompare(b.name));
    }
    return filtered;
  }, [apps, query, userAppsOnly, sortBy]);

  const biggest = visibleApps.reduce((max, app) => Math.max(max, app.memoryBytes), 0) || 1;
  const isFiltering = Boolean(query.trim()) || userAppsOnly;

  async function run(work: () => Promise<unknown>, success: string) {
    setBusy(true);
    setMessage(null);
    let result = { ok: true, text: success };
    try {
      await work();
    } catch (err) {
      result = { ok: false, text: err instanceof Error ? err.message : 'That did not work.' };
    }
    // The message comes together with the list that shows it
    await refreshSnapshot();
    setMessage(result);
    setBusy(false);
    setAskingId(null);
  }

  async function closeApp({ programs }: RunningApp) {
    // When its main programs end, the rest of the app does too
    for (const program of programs.filter(({ isMain }) => isMain)) {
      await apiPost('/api/processes/terminate', pointAt(program));
    }
  }

  const setPriority = (program: AppProgram, priority: string) =>
    apiPost('/api/processes/priority', { ...pointAt(program), priority });

  return (
    <section className="surface-card-crafted @container min-w-0 rounded-[20px] px-5 pt-4 pb-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-display text-base font-bold text-ink">Apps using the most memory</h2>
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="relative">
            <Search
              size={13}
              className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-muted"
            />
            <input
              type="text"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Filter apps or PID..."
              aria-label="Filter running apps"
              className="w-36 rounded-lg border border-border bg-elevated py-1 pr-6 pl-7 text-xs text-ink placeholder:text-ink-muted focus:border-border-strong focus:outline-none sm:w-44"
            />
            {query && (
              <button
                type="button"
                aria-label="Clear filter"
                onClick={() => setQuery('')}
                className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded p-0.5 text-ink-muted hover:text-ink"
              >
                <X size={12} />
              </button>
            )}
          </div>
          <button
            type="button"
            aria-pressed={userAppsOnly}
            onClick={() => setUserAppsOnly((only) => !only)}
            className={cn(
              'rounded-lg border px-2.5 py-1 text-xs font-medium transition-colors',
              userAppsOnly
                ? 'border-emerald-strong bg-emerald-strong text-white dark:border-emerald-accent dark:bg-emerald-accent dark:text-anchor'
                : 'border-border bg-elevated text-ink-secondary hover:text-ink'
            )}
          >
            User Apps
          </button>
          <button
            type="button"
            onClick={() => setSortBy((prev) => (prev === 'memory' ? 'name' : 'memory'))}
            title={sortBy === 'memory' ? 'Sorted by memory (click to sort A–Z)' : 'Sorted A–Z (click to sort by memory)'}
            className="inline-flex items-center gap-1 rounded-lg border border-border bg-elevated px-2.5 py-1 text-xs font-medium text-ink-secondary transition-colors hover:text-ink"
          >
            <ArrowDownWideNarrow size={12} />
            {sortBy === 'memory' ? 'Memory' : 'A–Z'}
          </button>
          <button
            type="button"
            disabled={refreshing}
            onClick={() => void refreshSnapshot()}
            title="Refresh app list"
            className="inline-flex items-center gap-1 rounded-lg border border-border bg-elevated px-2 py-1 text-xs font-medium text-ink-secondary transition-colors hover:text-ink disabled:opacity-50"
          >
            <RefreshCw size={12} className={cn(refreshing && 'animate-spin')} />
          </button>
          {visibleApps.length > FEW && !isFiltering && (
            <button
              type="button"
              onClick={() => setShowAll((all) => !all)}
              className="rounded-lg px-2 py-1 text-xs font-medium text-ink-secondary transition-colors hover:bg-elevated hover:text-ink"
            >
              {showAll ? 'Show Fewer' : `Show All ${visibleApps.length}`}
            </button>
          )}
        </div>
      </div>

      {message && (
        <p
          role={message.ok ? 'status' : 'alert'}
          className={cn(
            'mt-2 flex items-center justify-between gap-3 rounded-xl px-3 py-2 text-[13px] font-medium',
            message.ok
              ? 'bg-emerald-accent/10 text-emerald-strong dark:text-emerald-accent'
              : 'bg-coral-accent/10 text-coral-accent'
          )}
        >
          {message.text}
          <button type="button" aria-label="Dismiss message" onClick={() => setMessage(null)}>
            <X size={14} />
          </button>
        </p>
      )}

      {apps.length === 0 ? (
        <p className="py-4 text-[13px] text-ink-muted">
          {connected ? 'Reading your apps...' : 'Connection paused.'}
        </p>
      ) : visibleApps.length === 0 ? (
        <p className="py-4 text-[13px] text-ink-muted">No running apps match your filter.</p>
      ) : null}
      <ul className="mt-1 grid grid-cols-1 gap-x-10 @4xl:grid-cols-2">
        {visibleApps.map((app, index) => {
          const isOpen = openId === app.id;
          const isAsking = askingId === app.id;
          const Chevron = isOpen ? ChevronUp : ChevronDown;
          return (
            <li
              key={app.id}
              className={cn(
                'min-w-0 border-b border-border last:border-0 @4xl:nth-last-[2]:odd:border-0',
                index >= (showAll || isFiltering ? visibleApps.length : 12) && 'hidden',
                index >= FEW && index < 12 && !showAll && !isFiltering && 'hidden @4xl:block'
              )}
            >
              <div className="flex items-center gap-3 py-1.5">
                <AppTile name={app.name} />
                <div className="min-w-0 flex-1">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setOpenId(isOpen ? null : app.id)}
                    className="group flex w-full items-center gap-1.5 text-left"
                  >
                    <span title={app.name} className="truncate text-sm leading-tight font-medium text-ink">
                      {app.name}
                    </span>
                    <Chevron size={14} className="shrink-0 text-ink-muted group-hover:text-ink" />
                  </button>
                  {isAsking && <p className="text-xs leading-tight text-ink">Unsaved work is lost.</p>}
                </div>
                {isAsking ? (
                  <span className="flex shrink-0 items-center gap-2 text-xs">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void run(() => closeApp(app), `${app.name} was closed.`)}
                      className="rounded-lg bg-coral-strong px-3 py-1.5 font-semibold text-white disabled:opacity-50"
                    >
                      {busy ? 'Closing...' : 'Close App'}
                    </button>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setAskingId(null)}
                      className="rounded-lg border border-border px-3 py-1.5 font-semibold text-ink-secondary disabled:opacity-50"
                    >
                      Cancel
                    </button>
                  </span>
                ) : (
                  <AppRow app={app} share={app.memoryBytes / biggest}>
                    {app.canClose ? (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => setAskingId(app.id)}
                        className="rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-ink-secondary transition-colors hover:border-coral-accent/40 hover:text-coral-accent disabled:opacity-50"
                      >
                        Close App
                      </button>
                    ) : (
                      <CannotClose kind={app.kind} />
                    )}
                  </AppRow>
                )}
              </div>
              {isOpen && (
                <Programs
                  app={app}
                  busy={busy}
                  onPriority={(program, priority) =>
                    run(() => setPriority(program, priority), `The priority of ${program.name} was changed.`)
                  }
                />
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
});
