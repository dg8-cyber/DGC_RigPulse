import { useEffect, useState } from 'react';
import {
  Check,
  Lock,
  Power,
  RefreshCw,
  RotateCcw,
  Search,
  Zap,
} from 'lucide-react';
import { cn } from '../lib/cn';
import { apiGet, apiPost } from '../lib/api';
import type { CuratedTweak, PowerPlan, StartupItem } from '../types/rigpulse';

type OptimizerTab = 'tweaks' | 'startup';

export function OptimizerView({
  isAdmin,
  hasBattery = false,
}: {
  isAdmin: boolean;
  hasBattery?: boolean;
}) {
  const [tab, setTab] = useState<OptimizerTab>('tweaks');
  const [plans, setPlans] = useState<PowerPlan[]>([]);
  const [tweaks, setTweaks] = useState<CuratedTweak[]>([]);
  const [startup, setStartup] = useState<StartupItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [startupQuery, setStartupQuery] = useState('');
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  async function loadAll(signal?: AbortSignal) {
    setLoading(true);
    try {
      const [planRes, tweakRes, startRes] = await Promise.all([
        apiGet<{ ok: true; plans: PowerPlan[] }>('/api/optimizer/power-plans', signal),
        apiGet<{ ok: true; tweaks: CuratedTweak[] }>('/api/optimizer/tweaks', signal),
        apiGet<{ ok: true; items: StartupItem[] }>('/api/optimizer/startup', signal),
      ]);
      setPlans(planRes.plans);
      setTweaks(tweakRes.tweaks);
      setStartup(startRes.items);
    } catch (err) {
      if (signal?.aborted) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to load Windows optimizer state.',
      });
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }

  useEffect(() => {
    const controller = new AbortController();
    void loadAll(controller.signal);
    return () => controller.abort();
  }, []);

  async function handleSelectPlan(plan: PowerPlan) {
    if (plan.active) return;
    setBusyKey(`plan:${plan.guid}`);
    setBanner(null);
    try {
      await apiPost('/api/optimizer/power-plans', { guid: plan.guid });
      setBanner({ kind: 'ok', text: `Switched active Windows Power Plan to "${plan.name}".` });
      await loadAll();
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Power plan switch failed.' });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleTweakAction(tweak: CuratedTweak, mode: 'recommended' | 'default') {
    setBusyKey(`tweak:${tweak.id}`);
    setBanner(null);
    try {
      const res = await apiPost<{ ok: true; rebootRequired: boolean }>('/api/optimizer/tweaks', {
        id: tweak.id,
        mode,
      });
      setBanner({
        kind: 'ok',
        text:
          `${mode === 'recommended' ? 'Applied' : 'Reset'} "${tweak.title}" (logged in Safety & Rollback).` +
          (res.rebootRequired ? ' Reboot required to take full effect.' : ''),
      });
      await loadAll();
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Tweak update failed.' });
    } finally {
      setBusyKey(null);
    }
  }

  async function handleStartupToggle(item: StartupItem) {
    setBusyKey(`startup:${item.id}`);
    setBanner(null);
    try {
      await apiPost('/api/optimizer/startup/toggle', {
        scope: item.scope,
        name: item.name,
        enabled: !item.enabled,
      });
      setBanner({
        kind: 'ok',
        text: `${!item.enabled ? 'Enabled' : 'Disabled'} startup item "${item.name}" (${item.scope}).`,
      });
      await loadAll();
    } catch (err) {
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Startup toggle failed.' });
    } finally {
      setBusyKey(null);
    }
  }

  const filteredStartup = startup.filter((s) => {
    if (!startupQuery.trim()) return true;
    const q = startupQuery.toLowerCase();
    return s.name.toLowerCase().includes(q) || s.command.toLowerCase().includes(q);
  });

  const optimizedCount = tweaks.filter((t) => t.isOptimized).length;

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <section className="surface-card-crafted flex flex-col justify-between gap-4 rounded-[20px] p-6 sm:flex-row sm:items-center">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-ink">
            Safe Windows Optimizer
          </h1>
          <p className="mt-1 text-sm text-ink-secondary">
            Every registry tweak, power plan switch, and startup toggle records its exact prior
            state in Safety & Rollback.
          </p>
        </div>

        <button
          type="button"
          disabled={loading}
          onClick={() => void loadAll()}
          className="inline-flex items-center gap-2 self-start rounded-xl border border-border bg-elevated px-3.5 py-2 text-xs font-semibold text-ink transition-colors hover:border-border-strong sm:self-auto"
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

      {/* Power Plan Strip */}
      <section className="surface-card-crafted rounded-[20px] p-5">
        <div className="mb-3.5 flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Zap size={16} className="text-emerald-accent" />
            <h2 className="font-display text-base font-bold text-ink">Windows Power Plans</h2>
          </div>
          <span className="font-mono text-xs text-ink-muted">powercfg /list</span>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {plans.length === 0 ? (
            <div className="text-xs text-ink-muted">Loading power plans...</div>
          ) : (
            plans.map((plan) => {
              const isBusy = busyKey === `plan:${plan.guid}`;
              return (
                <button
                  key={plan.guid}
                  type="button"
                  disabled={isBusy}
                  onClick={() => void handleSelectPlan(plan)}
                  className={cn(
                    'flex items-center justify-between gap-3 rounded-2xl border px-4 py-3.5 text-left transition-colors',
                    plan.active
                      ? 'border-emerald-accent bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
                      : 'border-border bg-elevated text-ink hover:border-border-strong'
                  )}
                >
                  <div className="min-w-0">
                    <div className="truncate font-display text-sm font-bold">{plan.name}</div>
                    <div
                      className={cn(
                        'mt-0.5 truncate font-mono text-[10.5px]',
                        plan.active
                          ? 'text-on-anchor-muted dark:text-anchor/75'
                          : 'text-ink-muted'
                      )}
                    >
                      {plan.guid.slice(0, 18)}…
                    </div>
                  </div>
                  {plan.active ? (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-accent px-2 py-0.5 text-[11px] font-semibold text-white dark:bg-anchor dark:text-emerald-accent">
                      <Check size={12} />
                      Active
                    </span>
                  ) : (
                    <span className="shrink-0 text-xs font-semibold text-ink-muted">
                      {isBusy ? 'Switching...' : 'Activate'}
                    </span>
                  )}
                </button>
              );
            })
          )}
        </div>
      </section>

      {/* Sub-navigation: Tweaks vs Startup */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex gap-1.5">
          <button
            type="button"
            onClick={() => setTab('tweaks')}
            className={cn(
              'rounded-xl px-4 py-2 text-xs font-semibold transition-colors',
              tab === 'tweaks'
                ? 'bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
                : 'border border-border bg-card text-ink-secondary hover:text-ink'
            )}
          >
            Curated Tweaks ({optimizedCount}/{tweaks.length} Optimized)
          </button>
          <button
            type="button"
            onClick={() => setTab('startup')}
            className={cn(
              'rounded-xl px-4 py-2 text-xs font-semibold transition-colors',
              tab === 'startup'
                ? 'bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
                : 'border border-border bg-card text-ink-secondary hover:text-ink'
            )}
          >
            Startup Apps ({startup.filter((s) => s.enabled).length} Enabled)
          </button>
        </div>

        {tab === 'startup' && (
          <div className="relative w-full sm:w-64">
            <Search
              size={14}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-muted"
            />
            <input
              type="search"
              value={startupQuery}
              onChange={(e) => setStartupQuery(e.target.value)}
              placeholder="Filter startup apps..."
              className="w-full rounded-xl border border-border bg-card py-1.5 pr-3 pl-8 text-xs text-ink placeholder:text-ink-muted"
            />
          </div>
        )}
      </div>

      {/* Curated Tweaks Panel */}
      {tab === 'tweaks' ? (
        <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {tweaks.map((tweak) => {
            const isBusy = busyKey === `tweak:${tweak.id}`;
            const locked = tweak.requiresAdmin && !isAdmin;
            return (
              <article
                key={tweak.id}
                className="surface-card-crafted flex flex-col justify-between gap-4 rounded-[20px] p-5"
              >
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-display text-[15px] font-bold text-ink">{tweak.title}</h3>
                    <div className="flex items-center gap-1.5">
                      {tweak.isOptimized ? (
                        <span className="rounded-md bg-emerald-accent px-2 py-0.5 text-[10.5px] font-semibold text-white dark:text-anchor">
                          Optimized
                        </span>
                      ) : (
                        <span className="rounded-md bg-elevated px-2 py-0.5 text-[10.5px] font-semibold text-ink-secondary">
                          Default / Unset
                        </span>
                      )}
                      {tweak.risk === 'moderate' && (
                        <span className="rounded-md bg-amber-accent px-2 py-0.5 text-[10.5px] font-semibold text-white dark:text-anchor">
                          Moderate
                        </span>
                      )}
                      {tweak.desktopOnly && hasBattery && (
                        <span
                          title="Battery detected on this device — skipping this tweak preserves laptop battery life."
                          className="rounded-md bg-amber-accent/15 px-2 py-0.5 text-[10.5px] font-semibold text-amber-accent"
                        >
                          Laptop Detected · Skip
                        </span>
                      )}
                      {tweak.rebootRequired && (
                        <span className="rounded-md border border-border px-2 py-0.5 text-[10.5px] font-medium text-ink-muted">
                          Reboot
                        </span>
                      )}
                    </div>
                  </div>

                  <p className="mt-2 text-xs leading-relaxed text-ink-secondary">
                    {tweak.description}
                  </p>

                  <div className="mt-3 rounded-xl border border-border bg-elevated px-3 py-2 font-mono text-[11px] text-ink-muted">
                    <div className="truncate">
                      {tweak.registryPath}\{tweak.valueName}
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-ink-secondary numeric-table">
                      <span>
                        Current:{' '}
                        <strong className="text-ink">
                          {tweak.exists ? String(tweak.currentValue) : 'Unset'}
                        </strong>
                      </span>
                      <span>
                        Target: <strong className="text-ink">{tweak.recommendedLabel}</strong>
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-border pt-3">
                  {locked ? (
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-accent">
                      <Lock size={13} />
                      Run RigPulse as Administrator to edit HKLM
                    </span>
                  ) : (
                    <span className="text-[11px] text-ink-muted uppercase tracking-wide">
                      {tweak.category}
                    </span>
                  )}

                  <div className="flex items-center gap-2">
                    {tweak.isOptimized ? (
                      <button
                        type="button"
                        disabled={locked || isBusy}
                        onClick={() => void handleTweakAction(tweak, 'default')}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-elevated px-3 py-1.5 text-xs font-semibold text-ink transition-colors hover:border-border-strong disabled:opacity-40"
                      >
                        <RotateCcw size={13} />
                        {isBusy ? 'Working...' : 'Restore Default'}
                      </button>
                    ) : (
                      <button
                        type="button"
                        disabled={locked || isBusy}
                        onClick={() => void handleTweakAction(tweak, 'recommended')}
                        className="rounded-xl bg-emerald-accent px-3.5 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-40 dark:text-anchor"
                      >
                        {isBusy ? 'Applying...' : 'Apply Tweak'}
                      </button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </section>
      ) : (
        /* Startup Apps Table */
        <section className="surface-card-crafted overflow-hidden rounded-[20px]">
          <div className="divide-y divide-border">
            {filteredStartup.length === 0 ? (
              <div className="p-8 text-center text-sm text-ink-muted">
                No matching Windows Run startup entries found.
              </div>
            ) : (
              filteredStartup.map((item) => {
                const isBusy = busyKey === `startup:${item.id}`;
                const locked = item.requiresAdmin && !isAdmin;
                return (
                  <div
                    key={item.id}
                    className="flex flex-col justify-between gap-3 px-5 py-3.5 sm:flex-row sm:items-center"
                  >
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <span className="font-display text-sm font-semibold text-ink">
                          {item.name}
                        </span>
                        <span className="rounded-md bg-elevated px-2 py-0.5 font-mono text-[10.5px] font-semibold text-ink-secondary">
                          {item.scope}
                        </span>
                      </div>
                      <div className="mt-1 truncate font-mono text-[11px] text-ink-muted">
                        {item.command}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-3">
                      {locked && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-accent">
                          <Lock size={12} />
                          Admin
                        </span>
                      )}
                      <button
                        type="button"
                        disabled={locked || isBusy}
                        onClick={() => void handleStartupToggle(item)}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-40',
                          item.enabled
                            ? 'bg-emerald-accent text-white dark:text-anchor'
                            : 'border border-border bg-elevated text-ink-secondary hover:text-ink'
                        )}
                      >
                        <Power size={13} />
                        {isBusy ? 'Saving...' : item.enabled ? 'Enabled' : 'Disabled'}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      )}
    </div>
  );
}
