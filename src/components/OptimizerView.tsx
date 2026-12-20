import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CalendarClock,
  Check,
  Cog,
  Flame,
  Info,
  Lock,
  Power,
  RefreshCw,
  RotateCcw,
  Search,
  SlidersHorizontal,
  Zap,
} from 'lucide-react';
import { cn } from '../lib/cn';
import { apiGet, apiPost } from '../lib/api';
import { formatRelativeDate } from '../lib/format';
import type {
  CuratedTweak,
  OptimizerPreset,
  PowerPlan,
  PowerPlansResponse,
  PresetApplyResult,
  ScheduledTaskItem,
  StartupItem,
  ThirdPartyServiceItem,
  WindowsOsInfo,
} from '../types/rigpulse';

type OptimizerTab = 'tweaks' | 'startup' | 'tasks' | 'services';

export function OptimizerView({
  isAdmin,
  hasBattery = false,
}: {
  isAdmin: boolean;
  hasBattery?: boolean;
}) {
  const [tab, setTab] = useState<OptimizerTab>('tweaks');
  const [plans, setPlans] = useState<PowerPlan[]>([]);
  const [hasUltimate, setHasUltimate] = useState(false);
  const [supportsUltimateUnlock, setSupportsUltimateUnlock] = useState(true);
  const [osInfo, setOsInfo] = useState<WindowsOsInfo | null>(null);
  const [tweaks, setTweaks] = useState<CuratedTweak[]>([]);
  const [presets, setPresets] = useState<OptimizerPreset[]>([]);
  const [startup, setStartup] = useState<StartupItem[]>([]);
  const [tasks, setTasks] = useState<ScheduledTaskItem[]>([]);
  const [tasksLoaded, setTasksLoaded] = useState(false);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [services, setServices] = useState<ThirdPartyServiceItem[]>([]);
  const [servicesLoaded, setServicesLoaded] = useState(false);
  const [servicesLoading, setServicesLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [confirmTweakId, setConfirmTweakId] = useState<string | null>(null);
  const [confirmPresetId, setConfirmPresetId] = useState<string | null>(null);
  const [plansError, setPlansError] = useState<string | null>(null);
  const [startupQuery, setStartupQuery] = useState('');
  const [tasksQuery, setTasksQuery] = useState('');
  const [servicesQuery, setServicesQuery] = useState('');
  const [hideUnsupported, setHideUnsupported] = useState(false);
  const [banner, setBanner] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);
  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const tasksAbortRef = useRef<AbortController | null>(null);
  const servicesAbortRef = useRef<AbortController | null>(null);
  const mutatingRef = useRef(false);
  const mountedRef = useRef(true);

  const loadTasks = useCallback(async () => {
    tasksAbortRef.current?.abort();
    const controller = new AbortController();
    tasksAbortRef.current = controller;
    setTasksLoading(true);
    try {
      const res = await apiGet<{ ok: true; tasks: ScheduledTaskItem[] }>(
        '/api/optimizer/tasks',
        controller.signal
      );
      if (controller.signal.aborted || !mountedRef.current) return;
      setTasks(res.tasks);
      setTasksLoaded(true);
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to load scheduled tasks.',
      });
    } finally {
      if (!controller.signal.aborted && mountedRef.current) {
        setTasksLoading(false);
      }
    }
  }, []);

  const loadServices = useCallback(async () => {
    servicesAbortRef.current?.abort();
    const controller = new AbortController();
    servicesAbortRef.current = controller;
    setServicesLoading(true);
    try {
      const res = await apiGet<{ ok: true; services: ThirdPartyServiceItem[] }>(
        '/api/optimizer/services',
        controller.signal
      );
      if (controller.signal.aborted || !mountedRef.current) return;
      setServices(res.services);
      setServicesLoaded(true);
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to load third-party services.',
      });
    } finally {
      if (!controller.signal.aborted && mountedRef.current) {
        setServicesLoading(false);
      }
    }
  }, []);

  const loadAll = useCallback(
    async (signal?: AbortSignal) => {
      let effectiveSignal = signal;
      if (!effectiveSignal) {
        loadAbortRef.current?.abort();
        const controller = new AbortController();
        loadAbortRef.current = controller;
        effectiveSignal = controller.signal;
      }
      const seq = ++loadSeqRef.current;
      setLoading(true);
      setPlansError(null);
      try {
        const [planResult, tweakResult, presetResult, startResult] = await Promise.allSettled([
          apiGet<PowerPlansResponse>('/api/optimizer/power-plans', effectiveSignal),
          apiGet<{ ok: true; osInfo?: WindowsOsInfo; tweaks: CuratedTweak[] }>(
            '/api/optimizer/tweaks',
            effectiveSignal
          ),
          apiGet<{ ok: true; presets: OptimizerPreset[] }>(
            `/api/optimizer/presets?hasBattery=${hasBattery ? '1' : '0'}`,
            effectiveSignal
          ),
          apiGet<{ ok: true; items: StartupItem[] }>('/api/optimizer/startup', effectiveSignal),
        ]);
        if (effectiveSignal.aborted || !mountedRef.current || seq !== loadSeqRef.current) return;

        const errors: string[] = [];

        if (planResult.status === 'fulfilled') {
          const planRes = planResult.value;
          setPlans(planRes.plans);
          setHasUltimate(Boolean(planRes.hasUltimatePerformance));
          setSupportsUltimateUnlock(planRes.supportsUltimateUnlock !== false);
          if (planRes.osInfo) setOsInfo(planRes.osInfo);
        } else {
          const msg =
            planResult.reason instanceof Error
              ? planResult.reason.message
              : 'Failed to load power plans.';
          setPlansError(msg);
          errors.push(msg);
        }

        if (tweakResult.status === 'fulfilled') {
          const tweakRes = tweakResult.value;
          if (tweakRes.osInfo) setOsInfo(tweakRes.osInfo);
          setTweaks(tweakRes.tweaks);
        } else {
          errors.push(
            tweakResult.reason instanceof Error
              ? tweakResult.reason.message
              : 'Failed to load registry tweaks.'
          );
        }

        if (presetResult.status === 'fulfilled') {
          setPresets(presetResult.value.presets);
        }

        if (startResult.status === 'fulfilled') {
          setStartup(startResult.value.items);
        } else {
          errors.push(
            startResult.reason instanceof Error
              ? startResult.reason.message
              : 'Failed to load startup entries.'
          );
        }

        if (errors.length > 0) {
          setBanner({ kind: 'err', text: errors.join(' · ') });
        }
      } finally {
        if (!effectiveSignal.aborted && mountedRef.current && seq === loadSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [hasBattery]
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
      tasksAbortRef.current?.abort();
      servicesAbortRef.current?.abort();
    };
  }, [loadAll]);

  // Lazy-load Scheduled Tasks & Third-Party Services only when opened
  useEffect(() => {
    if (tab === 'tasks' && !tasksLoaded && !tasksLoading) {
      void loadTasks();
    } else if (tab === 'services' && !servicesLoaded && !servicesLoading) {
      void loadServices();
    }
  }, [tab, tasksLoaded, tasksLoading, servicesLoaded, servicesLoading, loadTasks, loadServices]);

  async function handleSelectPlan(plan: PowerPlan) {
    if (plan.active || busyKey !== null || mutatingRef.current) return;
    mutatingRef.current = true;
    setBusyKey(`plan:${plan.guid}`);
    setBanner(null);
    try {
      await apiPost('/api/optimizer/power-plans', { guid: plan.guid });
      if (!mountedRef.current) return;
      setBanner({ kind: 'ok', text: `Switched active Windows Power Plan to "${plan.name}".` });
      await loadAll();
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Power plan switch failed.',
      });
    } finally {
      mutatingRef.current = false;
      if (mountedRef.current) setBusyKey(null);
    }
  }

  async function handleUnlockUltimate() {
    if (busyKey !== null || mutatingRef.current) return;
    mutatingRef.current = true;
    setBusyKey('plan:unlock-ultimate');
    setBanner(null);
    try {
      const res = await apiPost<{ ok: true; message?: string }>(
        '/api/optimizer/power-plans/unlock-ultimate',
        { activate: false }
      );
      if (!mountedRef.current) return;
      setBanner({
        kind: 'ok',
        text:
          res.message ||
          'Unlocked hidden Ultimate Performance power plan (reversible in Safety & Rollback).',
      });
      await loadAll();
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'err',
        text:
          err instanceof Error ? err.message : 'Failed to unlock Ultimate Performance power plan.',
      });
    } finally {
      mutatingRef.current = false;
      if (mountedRef.current) setBusyKey(null);
    }
  }

  async function handleTweakAction(tweak: CuratedTweak, mode: 'recommended' | 'default') {
    if (busyKey !== null || mutatingRef.current) return;
    const needsConfirm =
      mode === 'recommended' && (tweak.risk === 'moderate' || tweak.rebootRequired);
    if (needsConfirm && confirmTweakId !== tweak.id) {
      setConfirmTweakId(tweak.id);
      return;
    }
    setConfirmTweakId(null);
    mutatingRef.current = true;
    setBusyKey(`tweak:${tweak.id}`);
    setBanner(null);
    try {
      const res = await apiPost<{ ok: true; rebootRequired: boolean }>('/api/optimizer/tweaks', {
        id: tweak.id,
        mode,
      });
      if (!mountedRef.current) return;
      setBanner({
        kind: 'ok',
        text:
          `${mode === 'recommended' ? 'Applied' : 'Reset'} "${tweak.title}" (logged in Safety & Rollback).` +
          (res.rebootRequired ? ' Reboot required to take full effect.' : ''),
      });
      await loadAll();
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({ kind: 'err', text: err instanceof Error ? err.message : 'Tweak update failed.' });
    } finally {
      mutatingRef.current = false;
      if (mountedRef.current) setBusyKey(null);
    }
  }

  async function handleStartupToggle(item: StartupItem) {
    if (busyKey !== null || mutatingRef.current) return;
    mutatingRef.current = true;
    setBusyKey(`startup:${item.id}`);
    setBanner(null);
    try {
      await apiPost('/api/optimizer/startup/toggle', {
        scope: item.scope,
        runKey: item.runKey,
        name: item.name,
        enabled: !item.enabled,
      });
      if (!mountedRef.current) return;
      const scopeLabel = item.runKey === 'Run32' ? `${item.scope} (32-bit)` : item.scope;
      setBanner({
        kind: 'ok',
        text: `${!item.enabled ? 'Enabled' : 'Disabled'} startup item "${item.name}" (${scopeLabel}).`,
      });
      await loadAll();
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Startup toggle failed.',
      });
    } finally {
      mutatingRef.current = false;
      if (mountedRef.current) setBusyKey(null);
    }
  }

  async function handleApplyPreset(preset: OptimizerPreset) {
    if (busyKey !== null || mutatingRef.current) return;
    if (confirmPresetId !== preset.id) {
      setConfirmPresetId(preset.id);
      return;
    }
    setConfirmPresetId(null);
    mutatingRef.current = true;
    setBusyKey(`preset:${preset.id}`);
    setBanner(null);
    try {
      const res = await apiPost<PresetApplyResult>('/api/optimizer/presets/apply', {
        presetId: preset.id,
        hasBattery,
      });
      if (!mountedRef.current) return;
      const parts: string[] = [];
      if (res.applied.length > 0) {
        parts.push(`applied ${res.applied.length} tweak${res.applied.length === 1 ? '' : 's'}`);
      }
      if (res.powerPlanSwitched) {
        parts.push(`activated "${res.powerPlanSwitched}" power plan`);
      }
      if (parts.length === 0) {
        parts.push('all eligible tweaks were already optimized');
      }
      if (res.skipped.length > 0) {
        parts.push(`${res.skipped.length} skipped`);
      }
      if (res.failed.length > 0) {
        parts.push(`${res.failed.length} failed`);
      }
      setBanner({
        kind: res.failed.length > 0 && res.applied.length === 0 ? 'err' : 'ok',
        text:
          `Profile "${res.presetTitle}": ${parts.join(', ')}. Every change is logged in Safety & Rollback.` +
          (res.rebootRequired ? ' Reboot recommended to apply kernel/GPU changes.' : ''),
      });
      await loadAll();
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to apply optimizer preset.',
      });
    } finally {
      mutatingRef.current = false;
      if (mountedRef.current) setBusyKey(null);
    }
  }

  async function handleTaskToggle(task: ScheduledTaskItem) {
    if (busyKey !== null || mutatingRef.current) return;
    mutatingRef.current = true;
    setBusyKey(`task:${task.id}`);
    setBanner(null);
    try {
      await apiPost('/api/optimizer/tasks/toggle', {
        taskPath: task.taskPath,
        taskName: task.taskName,
        enabled: !task.enabled,
      });
      if (!mountedRef.current) return;
      setBanner({
        kind: 'ok',
        text: `${!task.enabled ? 'Enabled' : 'Disabled'} scheduled task "${task.taskName}" (logged in Safety & Rollback).`,
      });
      await loadTasks();
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Scheduled task update failed.',
      });
    } finally {
      mutatingRef.current = false;
      if (mountedRef.current) setBusyKey(null);
    }
  }

  async function handleServiceStartType(
    svc: ThirdPartyServiceItem,
    startType: 'Automatic' | 'Manual' | 'Disabled'
  ) {
    if (svc.startType === startType || busyKey !== null || mutatingRef.current) return;
    mutatingRef.current = true;
    setBusyKey(`service:${svc.name}`);
    setBanner(null);
    try {
      await apiPost('/api/optimizer/services/mode', {
        name: svc.name,
        startType,
      });
      if (!mountedRef.current) return;
      setBanner({
        kind: 'ok',
        text: `Changed service "${svc.displayName}" startup mode to ${startType} (logged in Safety & Rollback).`,
      });
      await loadServices();
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Service startup mode update failed.',
      });
    } finally {
      mutatingRef.current = false;
      if (mountedRef.current) setBusyKey(null);
    }
  }

  const filteredStartup = useMemo(() => {
    const q = startupQuery.trim().toLowerCase();
    if (!q) return startup;
    return startup.filter(
      (s) => s.name.toLowerCase().includes(q) || s.command.toLowerCase().includes(q)
    );
  }, [startup, startupQuery]);

  const filteredTasks = useMemo(() => {
    const q = tasksQuery.trim().toLowerCase();
    if (!q) return tasks;
    return tasks.filter(
      (t) =>
        t.taskName.toLowerCase().includes(q) ||
        t.taskPath.toLowerCase().includes(q) ||
        t.action.toLowerCase().includes(q) ||
        (t.author || '').toLowerCase().includes(q)
    );
  }, [tasks, tasksQuery]);

  const filteredServices = useMemo(() => {
    const q = servicesQuery.trim().toLowerCase();
    if (!q) return services;
    return services.filter(
      (s) =>
        s.displayName.toLowerCase().includes(q) ||
        s.name.toLowerCase().includes(q) ||
        (s.company || '').toLowerCase().includes(q) ||
        s.pathName.toLowerCase().includes(q)
    );
  }, [services, servicesQuery]);

  const enabledTasksCount = useMemo(() => tasks.filter((t) => t.enabled).length, [tasks]);
  const activeServicesCount = useMemo(
    () => services.filter((s) => s.startType !== 'Disabled').length,
    [services]
  );

  const sortedTweaks = useMemo(() => {
    const list = hideUnsupported ? tweaks.filter((t) => t.supported) : [...tweaks];
    return list.sort((a, b) => Number(b.supported) - Number(a.supported));
  }, [tweaks, hideUnsupported]);

  const supportedTweaks = useMemo(() => tweaks.filter((t) => t.supported), [tweaks]);
  const unsupportedCount = tweaks.length - supportedTweaks.length;
  const optimizedCount = useMemo(
    () => supportedTweaks.filter((t) => t.isOptimized).length,
    [supportedTweaks]
  );
  const enabledStartupCount = useMemo(
    () => startup.filter((s) => s.enabled).length,
    [startup]
  );

  return (
    <div className="flex flex-col gap-6">
      {/* Header */}
      <section className="surface-card-crafted flex flex-col justify-between gap-4 rounded-[20px] p-6 sm:flex-row sm:items-center">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="font-display text-2xl font-bold tracking-tight text-ink">
              Safe Windows Optimizer
            </h1>
            {osInfo && (
              <span className="rounded-md bg-elevated px-2.5 py-1 font-mono text-[11px] font-semibold text-ink-secondary numeric-table">
                {osInfo.label}
              </span>
            )}
          </div>
          <p className="mt-1 text-sm text-ink-secondary">
            OS-build-gated tweaks for Windows 10 &amp; 11. Every tweak, power plan change, and
            startup toggle records its exact prior state in Safety &amp; Rollback.
          </p>
        </div>

        <button
          type="button"
          disabled={loading || tasksLoading || servicesLoading || busyKey !== null}
          onClick={() => {
            void loadAll();
            if (tab === 'tasks' || tasksLoaded) void loadTasks();
            if (tab === 'services' || servicesLoaded) void loadServices();
          }}
          className="inline-flex shrink-0 items-center gap-2 self-start whitespace-nowrap rounded-xl border border-border bg-elevated px-3.5 py-2 text-xs font-semibold text-ink transition-colors hover:border-border-strong disabled:opacity-50 sm:self-auto"
        >
          <RefreshCw
            size={14}
            className={cn((loading || tasksLoading || servicesLoading) && 'animate-spin')}
          />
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
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Zap size={16} className="text-emerald-accent" />
            <h2 className="font-display text-base font-bold text-ink">Windows Power Plans</h2>
            <span className="hidden font-mono text-xs text-ink-muted sm:inline">powercfg /list</span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {hasUltimate ? (
              <span className="inline-flex items-center gap-1.5 rounded-md bg-elevated px-2.5 py-1 text-[11px] font-semibold text-ink-secondary">
                <Flame size={12} className="text-amber-accent" />
                Ultimate Performance Available
              </span>
            ) : supportsUltimateUnlock ? (
              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() => void handleUnlockUltimate()}
                title="Duplicates Microsoft's built-in Ultimate Performance scheme (e9a42b02-...) without replacing your active plan. Reversible via Rollback Center."
                className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-elevated px-3 py-1.5 text-xs font-semibold text-ink transition-colors hover:border-border-strong disabled:opacity-45"
              >
                <Flame size={13} className="text-amber-accent" />
                {busyKey === 'plan:unlock-ultimate'
                  ? 'Unlocking...'
                  : 'Unlock Ultimate Performance'}
              </button>
            ) : null}
          </div>
        </div>

        {hasBattery && !hasUltimate && supportsUltimateUnlock && (
          <p className="mb-3 text-xs text-ink-muted">
            Battery detected: Ultimate Performance is best suited for plugged-in desktops; on
            Modern Standby (S0) laptops Windows may keep Balanced as the primary firmware scheme.
          </p>
        )}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {plans.length === 0 ? (
            <div className={cn('text-xs', plansError ? 'text-coral-accent' : 'text-ink-muted')}>
              {loading
                ? 'Loading power plans...'
                : plansError || 'No Windows power plans detected.'}
            </div>
          ) : (
            plans.map((plan) => {
              const isBusy = busyKey === `plan:${plan.guid}`;
              return (
                <button
                  key={plan.guid}
                  type="button"
                  aria-pressed={plan.active}
                  disabled={busyKey !== null || plan.active}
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

      {/* One-Click Optimization Presets */}
      {presets.length > 0 && (
        <section className="surface-card-crafted rounded-[20px] p-5">
          <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <SlidersHorizontal size={16} className="text-emerald-accent" />
              <h2 className="font-display text-base font-bold text-ink">Optimization Profiles</h2>
            </div>
            <span className="text-xs text-ink-muted">
              Every tweak applied is individually reversible in Safety &amp; Rollback
            </span>
          </div>

          <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-3">
            {presets.map((preset) => {
              const isBusy = busyKey === `preset:${preset.id}`;
              const confirming = confirmPresetId === preset.id;
              const fullyApplied =
                preset.applicableCount > 0 && preset.optimizedCount >= preset.applicableCount;
              const isBatteryPick = hasBattery && preset.recommendedForBattery;

              return (
                <article
                  key={preset.id}
                  className="flex flex-col justify-between gap-3.5 rounded-2xl border border-border bg-elevated p-4"
                >
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="font-display text-sm font-bold text-ink">{preset.title}</h3>
                      <div className="flex items-center gap-1.5">
                        {isBatteryPick && (
                          <span className="rounded-md bg-emerald-accent px-2 py-0.5 text-[10px] font-semibold text-white dark:text-anchor">
                            Laptop Match
                          </span>
                        )}
                        <span className="rounded-md border border-border bg-card px-2 py-0.5 font-mono text-[10.5px] font-semibold text-ink-secondary numeric-table">
                          {preset.optimizedCount}/{preset.applicableCount} active
                        </span>
                      </div>
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-ink-secondary">
                      {preset.description}
                    </p>
                  </div>

                  <div className="flex items-center justify-between gap-2 border-t border-border pt-3">
                    <div className="font-mono text-[10.5px] text-ink-muted">
                      {preset.adminSkippedCount > 0 && !isAdmin
                        ? `${preset.adminSkippedCount} HKLM need Admin`
                        : preset.requiresReboot && !fullyApplied
                          ? 'Includes reboot tweak'
                          : `${preset.preferredPlan === 'high' ? 'High Perf' : 'Balanced'} plan`}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      {fullyApplied ? (
                        <span className="inline-flex items-center gap-1 rounded-xl bg-emerald-accent/15 px-3 py-1.5 text-xs font-semibold text-emerald-strong dark:text-emerald-accent">
                          <Check size={13} />
                          Applied
                        </span>
                      ) : confirming ? (
                        <>
                          <button
                            type="button"
                            disabled={busyKey !== null}
                            onClick={() => setConfirmPresetId(null)}
                            className="rounded-xl border border-border bg-card px-2.5 py-1.5 text-xs font-semibold text-ink-secondary hover:text-ink disabled:opacity-40"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={busyKey !== null}
                            onClick={() => void handleApplyPreset(preset)}
                            className="rounded-xl bg-amber-accent px-3 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-40 dark:text-anchor"
                          >
                            {isBusy ? 'Applying...' : 'Confirm'}
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          disabled={busyKey !== null || preset.pendingCount === 0}
                          onClick={() => void handleApplyPreset(preset)}
                          className="rounded-xl bg-emerald-accent px-3 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-40 dark:text-anchor"
                        >
                          {isBusy
                            ? 'Applying...'
                            : preset.pendingCount > 0
                              ? `Apply (${preset.pendingCount})`
                              : 'Admin Required'}
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </section>
      )}

      {/* Sub-navigation: Tweaks, Startup, Scheduled Tasks, Third-Party Services */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => setTab('tweaks')}
            className={cn(
              'rounded-xl px-4 py-2 text-xs font-semibold transition-colors numeric-table',
              tab === 'tweaks'
                ? 'bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
                : 'border border-border bg-card text-ink-secondary hover:text-ink'
            )}
          >
            Curated Tweaks ({optimizedCount}/{supportedTweaks.length})
          </button>
          <button
            type="button"
            onClick={() => setTab('startup')}
            className={cn(
              'rounded-xl px-4 py-2 text-xs font-semibold transition-colors numeric-table',
              tab === 'startup'
                ? 'bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
                : 'border border-border bg-card text-ink-secondary hover:text-ink'
            )}
          >
            Startup Apps ({enabledStartupCount})
          </button>
          <button
            type="button"
            onClick={() => setTab('tasks')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition-colors numeric-table',
              tab === 'tasks'
                ? 'bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
                : 'border border-border bg-card text-ink-secondary hover:text-ink'
            )}
          >
            <CalendarClock size={13} />
            Scheduled Tasks{tasksLoaded ? ` (${enabledTasksCount}/${tasks.length})` : ''}
          </button>
          <button
            type="button"
            onClick={() => setTab('services')}
            className={cn(
              'inline-flex items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-semibold transition-colors numeric-table',
              tab === 'services'
                ? 'bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
                : 'border border-border bg-card text-ink-secondary hover:text-ink'
            )}
          >
            <Cog size={13} />
            3rd-Party Services{servicesLoaded ? ` (${activeServicesCount}/${services.length})` : ''}
          </button>
        </div>

        {tab === 'tweaks' && unsupportedCount > 0 && (
          <button
            type="button"
            onClick={() => setHideUnsupported((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-card px-3 py-1.5 text-xs font-medium text-ink-secondary transition-colors hover:border-border-strong hover:text-ink"
          >
            <Info size={13} />
            {hideUnsupported
              ? `Show ${unsupportedCount} OS-gated tweak${unsupportedCount > 1 ? 's' : ''}`
              : `Hide ${unsupportedCount} OS-gated tweak${unsupportedCount > 1 ? 's' : ''}`}
          </button>
        )}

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

        {tab === 'tasks' && (
          <div className="relative w-full sm:w-64">
            <Search
              size={14}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-muted"
            />
            <input
              type="search"
              value={tasksQuery}
              onChange={(e) => setTasksQuery(e.target.value)}
              placeholder="Filter scheduled tasks..."
              className="w-full rounded-xl border border-border bg-card py-1.5 pr-3 pl-8 text-xs text-ink placeholder:text-ink-muted"
            />
          </div>
        )}

        {tab === 'services' && (
          <div className="relative w-full sm:w-64">
            <Search
              size={14}
              className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-ink-muted"
            />
            <input
              type="search"
              value={servicesQuery}
              onChange={(e) => setServicesQuery(e.target.value)}
              placeholder="Filter third-party services..."
              className="w-full rounded-xl border border-border bg-card py-1.5 pr-3 pl-8 text-xs text-ink placeholder:text-ink-muted"
            />
          </div>
        )}
      </div>

      {/* Curated Tweaks Panel */}
      {tab === 'tweaks' ? (
        <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {sortedTweaks.map((tweak) => {
            const isBusy = busyKey === `tweak:${tweak.id}`;
            const adminLocked = tweak.requiresAdmin && !isAdmin;
            const osGated = !tweak.supported;
            const disabled = osGated || adminLocked || busyKey !== null;
            const confirming = confirmTweakId === tweak.id;
            const showOsBadge =
              Boolean(tweak.osSupportLabel) && tweak.osSupportLabel !== 'Win10 / Win11';

            return (
              <article
                key={tweak.id}
                className={cn(
                  'surface-card-crafted flex flex-col justify-between gap-4 rounded-[20px] p-5',
                  osGated && 'opacity-70'
                )}
              >
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-display text-[15px] font-bold text-ink">{tweak.title}</h3>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {osGated ? (
                        <span className="rounded-md bg-elevated px-2 py-0.5 text-[10.5px] font-semibold text-ink-muted">
                          OS Gated
                        </span>
                      ) : tweak.isOptimized ? (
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
                      {showOsBadge && (
                        <span className="rounded-md border border-border px-2 py-0.5 font-mono text-[10px] font-medium text-ink-secondary">
                          {tweak.osSupportLabel}
                        </span>
                      )}
                      {tweak.desktopOnly && hasBattery && (
                        <span
                          title="Battery detected on this device — skipping this tweak preserves laptop battery life."
                          className="rounded-md bg-amber-accent/15 px-2 py-0.5 text-[10.5px] font-semibold text-amber-accent"
                        >
                          Laptop · Skip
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
                  {osGated ? (
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-muted">
                      <Info size={13} className="shrink-0" />
                      {tweak.unsupportedReason}
                    </span>
                  ) : adminLocked ? (
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-accent">
                      <Lock size={13} />
                      Run DGC_RigPulse as Administrator to edit HKLM
                    </span>
                  ) : (
                    <span className="text-[11px] uppercase tracking-wide text-ink-muted">
                      {tweak.category}
                    </span>
                  )}

                  <div className="flex shrink-0 items-center gap-2">
                    {osGated ? (
                      <span className="rounded-xl border border-border bg-elevated px-3 py-1.5 text-xs font-semibold text-ink-muted">
                        Not Applicable
                      </span>
                    ) : tweak.isOptimized ? (
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => void handleTweakAction(tweak, 'default')}
                        className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-elevated px-3 py-1.5 text-xs font-semibold text-ink transition-colors hover:border-border-strong disabled:opacity-40"
                      >
                        <RotateCcw size={13} />
                        {isBusy ? 'Working...' : 'Restore Default'}
                      </button>
                    ) : confirming ? (
                      <>
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() => setConfirmTweakId(null)}
                          className="rounded-xl border border-border bg-elevated px-3 py-1.5 text-xs font-semibold text-ink-secondary hover:text-ink disabled:opacity-40"
                        >
                          Cancel
                        </button>
                        <button
                          type="button"
                          disabled={disabled}
                          onClick={() => void handleTweakAction(tweak, 'recommended')}
                          className="rounded-xl bg-amber-accent px-3.5 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-40 dark:text-anchor"
                        >
                          {isBusy ? 'Applying...' : 'Confirm'}
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        disabled={disabled}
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
      ) : tab === 'startup' ? (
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
                          {item.runKey === 'Run32' ? `${item.scope} (32-bit)` : item.scope}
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
                        disabled={locked || busyKey !== null}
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
      ) : tab === 'tasks' ? (
        /* Third-Party Scheduled Tasks Table */
        <section className="surface-card-crafted overflow-hidden rounded-[20px]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-elevated/50 px-5 py-3 text-xs text-ink-secondary">
            <span>
              Non-Microsoft scheduled tasks only (<code className="font-mono">\Microsoft\*</code>{' '}
              and Windows core tasks are strictly protected).
            </span>
            {!isAdmin && (
              <span className="inline-flex items-center gap-1 font-medium text-amber-accent">
                <Lock size={12} />
                Run as Administrator to toggle tasks
              </span>
            )}
          </div>
          <div className="divide-y divide-border">
            {tasksLoading ? (
              <div className="p-8 text-center text-sm text-ink-muted">
                Scanning third-party scheduled tasks...
              </div>
            ) : filteredTasks.length === 0 ? (
              <div className="p-8 text-center text-sm text-ink-muted">
                No matching third-party scheduled tasks found.
              </div>
            ) : (
              filteredTasks.map((task) => {
                const isBusy = busyKey === `task:${task.id}`;
                const locked = task.requiresAdmin && !isAdmin;
                return (
                  <div
                    key={task.id}
                    className="flex flex-col justify-between gap-3 px-5 py-3.5 sm:flex-row sm:items-center"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-display text-sm font-semibold text-ink">
                          {task.taskName}
                        </span>
                        <span className="rounded-md bg-elevated px-2 py-0.5 font-mono text-[10.5px] font-medium text-ink-secondary">
                          {task.taskPath}
                        </span>
                        {task.author && (
                          <span className="text-[11px] text-ink-muted">{task.author}</span>
                        )}
                      </div>
                      {task.action && (
                        <div className="mt-1 truncate font-mono text-[11px] text-ink-muted">
                          {task.action}
                        </div>
                      )}
                      {(task.lastRunTime || task.nextRunTime) && (
                        <div className="mt-1 flex flex-wrap gap-3 font-mono text-[10.5px] text-ink-muted">
                          {task.lastRunTime && (
                            <span>Last run: {formatRelativeDate(task.lastRunTime)}</span>
                          )}
                          {task.nextRunTime && (
                            <span>Next run: {formatRelativeDate(task.nextRunTime)}</span>
                          )}
                        </div>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-2.5">
                      <button
                        type="button"
                        disabled={locked || busyKey !== null}
                        onClick={() => void handleTaskToggle(task)}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-40',
                          task.enabled
                            ? 'bg-emerald-accent text-white dark:text-anchor'
                            : 'border border-border bg-elevated text-ink-secondary hover:text-ink'
                        )}
                      >
                        <Power size={13} />
                        {isBusy ? 'Saving...' : task.enabled ? 'Enabled' : 'Disabled'}
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </section>
      ) : (
        /* Third-Party Services Table */
        <section className="surface-card-crafted overflow-hidden rounded-[20px]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-elevated/50 px-5 py-3 text-xs text-ink-secondary">
            <span>
              Non-Microsoft third-party services only. Windows core, System32, and{' '}
              <code className="font-mono">svchost.exe</code> services are excluded and protected.
            </span>
            {!isAdmin && (
              <span className="inline-flex items-center gap-1 font-medium text-amber-accent">
                <Lock size={12} />
                Run as Administrator to change startup mode
              </span>
            )}
          </div>
          <div className="divide-y divide-border">
            {servicesLoading ? (
              <div className="p-8 text-center text-sm text-ink-muted">
                Inspecting third-party Windows services...
              </div>
            ) : filteredServices.length === 0 ? (
              <div className="p-8 text-center text-sm text-ink-muted">
                No matching third-party services found.
              </div>
            ) : (
              filteredServices.map((svc) => {
                const isBusy = busyKey === `service:${svc.name}`;
                const locked = svc.requiresAdmin && !isAdmin;
                return (
                  <div
                    key={svc.name}
                    className="flex flex-col justify-between gap-3 px-5 py-3.5 lg:flex-row lg:items-center"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-display text-sm font-semibold text-ink">
                          {svc.displayName}
                        </span>
                        <span className="rounded-md bg-elevated px-2 py-0.5 font-mono text-[10.5px] font-medium text-ink-secondary">
                          {svc.name}
                        </span>
                        <span
                          className={cn(
                            'rounded-md px-2 py-0.5 text-[10.5px] font-semibold',
                            svc.state === 'Running'
                              ? 'bg-emerald-accent text-white dark:text-anchor'
                              : 'bg-elevated text-ink-muted'
                          )}
                        >
                          {svc.state}
                        </span>
                        {svc.company && (
                          <span className="text-[11px] text-ink-muted">{svc.company}</span>
                        )}
                      </div>
                      <div className="mt-1 truncate font-mono text-[11px] text-ink-muted">
                        {svc.pathName}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-1 rounded-xl border border-border bg-elevated p-1">
                      {(['Automatic', 'Manual', 'Disabled'] as const).map((mode) => {
                        const active = svc.startType === mode;
                        return (
                          <button
                            key={mode}
                            type="button"
                            disabled={locked || busyKey !== null || active}
                            onClick={() => void handleServiceStartType(svc, mode)}
                            className={cn(
                              'rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-colors disabled:opacity-50',
                              active
                                ? mode === 'Disabled'
                                  ? 'bg-amber-accent text-white opacity-100! dark:text-anchor'
                                  : 'bg-anchor text-on-anchor opacity-100! dark:bg-emerald-accent dark:text-anchor'
                                : 'text-ink-secondary hover:text-ink'
                            )}
                          >
                            {isBusy && active ? '...' : mode === 'Automatic' ? 'Auto' : mode}
                          </button>
                        );
                      })}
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
