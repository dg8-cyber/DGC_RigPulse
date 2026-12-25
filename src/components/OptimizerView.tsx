import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  AlertTriangle,
  CalendarClock,
  Check,
  ChevronDown,
  ChevronUp,
  Cog,
  Download,
  ExternalLink,
  Flame,
  Info,
  Lock,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldAlert,
  ShieldCheck,
  SlidersHorizontal,
  Trash2,
  Upload,
  X,
  Zap,
} from 'lucide-react';
import { usePersonalOffReason } from '../lib/account';
import { cn } from '../lib/cn';
import { apiGet, apiPost } from '../lib/api';
import { formatBytes, formatRelativeDate } from '../lib/format';
import type {
  CuratedTweak,
  OptimizerPreset,
  PowerPlan,
  PowerPlansResponse,
  PresetApplyResult,
  ScheduledTaskItem,
  StartupItem,
  StartupItemsResponse,
  ThirdPartyServiceItem,
  WindowsOsInfo,
} from '../types/rigpulse';
import { PersonalOffNote } from './AccountNotice';

type OptimizerTab = 'tweaks' | 'startup' | 'tasks' | 'services';
type StartupFilter = 'all' | 'enabled' | 'high' | 'orphaned' | 'unsigned' | 'disabled';

function describePowerPlan(name: string): string {
  const lower = name.toLowerCase();
  if (lower.includes('ultimate')) return 'Maximum desktop responsiveness';
  if (lower.includes('high performance')) return 'Faster response with higher power use';
  if (lower.includes('power saver')) return 'Longer battery life with reduced power use';
  if (lower.includes('balanced')) return 'Everyday performance and battery life';
  return 'Custom Windows power plan';
}

function listProfileEffects({ changes, powerPlanChange, preferredPlan }: OptimizerPreset): string[] {
  const effects = changes.map((change) => change.effect);
  if (powerPlanChange) {
    const { from, to } = powerPlanChange;
    effects.push(
      `The power plan changes${from ? ` from "${from}"` : ''} to "${to}", which ` +
        (preferredPlan === 'high'
          ? 'is faster but uses more power.'
          : 'saves power when the PC has little to do.')
    );
  }
  if (changes.some((change) => change.rebootRequired)) {
    effects.push('Some of this only takes effect after you restart the PC.');
  }
  return effects;
}

/** What to know before a service gets this startup mode, or null when there is nothing to ask. */
function getServiceQuestion(svc: ThirdPartyServiceItem, startType: ThirdPartyServiceItem['startType']) {
  if (startType === svc.startType) return null;
  const turnsOff = startType === 'Disabled';
  const startsLess = startType === 'Manual' && svc.startType === 'Automatic';
  if (!turnsOff && !(startsLess && svc.kind === 'security')) return null;

  const effects: string[] = [];
  if (svc.kind === 'security') {
    effects.push('It looks like part of a security program. Your PC may not be protected without it.');
  } else if (svc.kind === 'anti-cheat') {
    effects.push("It looks like part of an anti-cheat program. Games that need it won't start.");
  } else {
    effects.push('Programs that need it may stop working.');
  }
  const later = turnsOff ? "won't start again" : 'only starts when something needs it';
  effects.push(
    svc.state === 'Running'
      ? `It keeps running until you restart the PC. After that it ${later}.`
      : `It ${later}.`
  );
  effects.push('You can change it back here, or undo it in Safety & Updates.');
  return {
    title: turnsOff ? `Disable "${svc.displayName}"?` : `Set "${svc.displayName}" to Manual?`,
    effects,
    confirmLabel: turnsOff ? 'Disable' : 'Set to Manual',
  };
}

/** Says in plain words what a choice will do, and asks before it is made. */
function AskFirst({
  title,
  effects,
  children,
  confirmLabel,
  disabled,
  onConfirm,
  onCancel,
}: {
  title: string;
  effects: string[];
  children?: ReactNode;
  confirmLabel: string;
  disabled: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const id = useId();
  return (
    <div className="rounded-xl border border-amber-accent/40 bg-amber-accent/10 px-3.5 py-3 text-xs leading-relaxed text-ink-secondary">
      <div id={id}>
        <p className="flex items-start gap-2 font-semibold text-ink">
          <AlertTriangle
            size={14}
            className="mt-0.5 shrink-0 text-amber-strong dark:text-amber-accent"
          />
          {title}
        </p>
        <ul className="mt-1.5 list-disc space-y-1 pl-5">
          {effects.map((effect) => (
            <li key={effect}>{effect}</li>
          ))}
        </ul>
        {children}
      </div>
      <div className="mt-3 flex flex-wrap gap-2">
        <button
          type="button"
          autoFocus
          aria-describedby={id}
          disabled={disabled}
          onClick={onCancel}
          className="rounded-xl border border-border bg-card px-3 py-1.5 text-xs font-semibold text-ink-secondary hover:text-ink disabled:opacity-40"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={onConfirm}
          className="rounded-xl bg-amber-strong px-3 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-40 dark:bg-amber-accent dark:text-anchor"
        >
          {confirmLabel}
        </button>
      </div>
    </div>
  );
}

export function OptimizerView({
  isAdmin,
  hasBattery = false,
  initialTab = 'tweaks',
}: {
  isAdmin: boolean;
  hasBattery?: boolean;
  initialTab?: OptimizerTab;
}) {
  const personalOffReason = usePersonalOffReason();
  const [tab, setTab] = useState<OptimizerTab>(initialTab);
  const [plans, setPlans] = useState<PowerPlan[]>([]);
  const [hasUltimate, setHasUltimate] = useState(false);
  const [supportsUltimateUnlock, setSupportsUltimateUnlock] = useState(true);
  const [osInfo, setOsInfo] = useState<WindowsOsInfo | null>(null);
  const [tweaks, setTweaks] = useState<CuratedTweak[]>([]);
  const [presets, setPresets] = useState<OptimizerPreset[]>([]);
  const [startup, setStartup] = useState<StartupItem[]>([]);
  const [storeAppsRead, setStoreAppsRead] = useState(true);
  const [tasks, setTasks] = useState<ScheduledTaskItem[]>([]);
  const [tasksLoaded, setTasksLoaded] = useState(false);
  const [tasksLoading, setTasksLoading] = useState(false);
  const [tasksError, setTasksError] = useState<string | null>(null);
  const [services, setServices] = useState<ThirdPartyServiceItem[]>([]);
  const [servicesLoaded, setServicesLoaded] = useState(false);
  const [servicesLoading, setServicesLoading] = useState(false);
  const [servicesError, setServicesError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [confirmTweakId, setConfirmTweakId] = useState<string | null>(null);
  const [confirmPresetId, setConfirmPresetId] = useState<string | null>(null);
  const [confirmService, setConfirmService] = useState<{
    name: string;
    startType: ThirdPartyServiceItem['startType'];
  } | null>(null);
  const [expandedTechIds, setExpandedTechIds] = useState<Set<string>>(() => new Set());
  const [plansError, setPlansError] = useState<string | null>(null);
  const [tweaksError, setTweaksError] = useState<string | null>(null);
  const [startupQuery, setStartupQuery] = useState('');
  const [startupFilter, setStartupFilter] = useState<StartupFilter>('all');
  const [tasksQuery, setTasksQuery] = useState('');
  const [servicesQuery, setServicesQuery] = useState('');
  const [hideUnsupported, setHideUnsupported] = useState(false);
  const [banner, setBanner] = useState<{
    kind: 'ok' | 'err';
    text: string;
    fromLoading?: boolean;
  } | null>(null);
  const [composerOpen, setComposerOpen] = useState(false);
  const [customTitle, setCustomTitle] = useState('');
  const [customDesc, setCustomDesc] = useState('');
  const [customPlan, setCustomPlan] = useState<'none' | 'balanced' | 'high'>('none');
  const [customTweakIds, setCustomTweakIds] = useState<Set<string>>(() => new Set());
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const loadSeqRef = useRef(0);
  const loadAbortRef = useRef<AbortController | null>(null);
  const tasksAbortRef = useRef<AbortController | null>(null);
  const servicesAbortRef = useRef<AbortController | null>(null);
  const tasksAttemptedRef = useRef(false);
  const servicesAttemptedRef = useRef(false);
  const tasksCompletedRef = useRef(false);
  const servicesCompletedRef = useRef(false);
  const mutatingRef = useRef(false);
  const mountedRef = useRef(true);

  const loadTasks = useCallback(async () => {
    tasksAttemptedRef.current = true;
    tasksCompletedRef.current = false;
    tasksAbortRef.current?.abort();
    const controller = new AbortController();
    tasksAbortRef.current = controller;
    setTasksLoading(true);
    setTasksError(null);
    try {
      const res = await apiGet<{ ok: true; tasks: ScheduledTaskItem[] }>(
        '/api/optimizer/tasks',
        controller.signal
      );
      if (controller.signal.aborted || !mountedRef.current) return;
      tasksCompletedRef.current = true;
      setTasks(res.tasks);
      setTasksLoaded(true);
      setBanner((prev) => (prev?.fromLoading ? null : prev));
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current) return;
      tasksCompletedRef.current = true;
      const msg = err instanceof Error ? err.message : 'Failed to load scheduled tasks.';
      setTasksError(msg);
      setBanner({
        kind: 'err',
        text: msg,
        fromLoading: true,
      });
    } finally {
      if (mountedRef.current && tasksAbortRef.current === controller) {
        setTasksLoading(false);
      }
    }
  }, []);

  const loadServices = useCallback(async () => {
    servicesAttemptedRef.current = true;
    servicesCompletedRef.current = false;
    servicesAbortRef.current?.abort();
    const controller = new AbortController();
    servicesAbortRef.current = controller;
    setServicesLoading(true);
    setServicesError(null);
    try {
      const res = await apiGet<{ ok: true; services: ThirdPartyServiceItem[] }>(
        '/api/optimizer/services',
        controller.signal
      );
      if (controller.signal.aborted || !mountedRef.current) return;
      servicesCompletedRef.current = true;
      setServices(res.services);
      setServicesLoaded(true);
      setBanner((prev) => (prev?.fromLoading ? null : prev));
    } catch (err) {
      if (controller.signal.aborted || !mountedRef.current) return;
      servicesCompletedRef.current = true;
      const msg = err instanceof Error ? err.message : 'Failed to load third-party services.';
      setServicesError(msg);
      setBanner({
        kind: 'err',
        text: msg,
        fromLoading: true,
      });
    } finally {
      if (mountedRef.current && servicesAbortRef.current === controller) {
        setServicesLoading(false);
      }
    }
  }, []);

  const hasBatteryRef = useRef(hasBattery);
  hasBatteryRef.current = hasBattery;
  const initialHasBatteryRef = useRef(hasBattery);
  const presetsSeqRef = useRef(0);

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
      const presetsSeq = ++presetsSeqRef.current;
      setLoading(true);
      setPlansError(null);
      setTweaksError(null);
      try {
        const [planResult, tweakResult, presetResult, startResult] = await Promise.allSettled([
          apiGet<PowerPlansResponse>('/api/optimizer/power-plans', effectiveSignal),
          apiGet<{ ok: true; osInfo?: WindowsOsInfo; tweaks: CuratedTweak[] }>(
            '/api/optimizer/tweaks',
            effectiveSignal
          ),
          apiGet<{ ok: true; presets: OptimizerPreset[] }>(
            `/api/optimizer/presets?hasBattery=${hasBatteryRef.current ? '1' : '0'}`,
            effectiveSignal
          ),
          apiGet<StartupItemsResponse>('/api/optimizer/startup', effectiveSignal),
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
          const msg =
            tweakResult.reason instanceof Error
              ? tweakResult.reason.message
              : 'Failed to load Windows settings.';
          setTweaksError(msg);
          errors.push(msg);
        }

        if (presetResult.status === 'fulfilled') {
          if (presetsSeq === presetsSeqRef.current) {
            setPresets(presetResult.value.presets);
          }
        } else {
          errors.push(
            presetResult.reason instanceof Error
              ? presetResult.reason.message
              : 'Failed to load optimization profiles.'
          );
        }

        if (startResult.status === 'fulfilled') {
          setStartup(startResult.value.items);
          setStoreAppsRead(startResult.value.storeAppsRead);
        } else {
          errors.push(
            startResult.reason instanceof Error
              ? startResult.reason.message
              : 'Failed to load startup entries.'
          );
        }

        if (errors.length > 0) {
          setBanner({ kind: 'err', text: errors.join(' · '), fromLoading: true });
        } else {
          setBanner((prev) => (prev?.fromLoading ? null : prev));
        }
      } finally {
        if (!effectiveSignal.aborted && mountedRef.current && seq === loadSeqRef.current) {
          setLoading(false);
        }
      }
    },
    []
  );

  // Only refetch presets (not all 4 endpoints) if laptop battery detection settles after mount
  useEffect(() => {
    if (hasBattery === initialHasBatteryRef.current) return;
    initialHasBatteryRef.current = hasBattery;
    const presetsSeq = ++presetsSeqRef.current;
    const controller = new AbortController();
    apiGet<{ ok: true; presets: OptimizerPreset[] }>(
      `/api/optimizer/presets?hasBattery=${hasBattery ? '1' : '0'}`,
      controller.signal
    )
      .then((res) => {
        if (!controller.signal.aborted && mountedRef.current && presetsSeq === presetsSeqRef.current) {
          setPresets(res.presets);
        }
      })
      .catch(() => {});
    return () => controller.abort();
  }, [hasBattery]);

  // Track mount/unmount lifecycle separately so hasBattery updates never abort tasks/services fetches
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (!tasksCompletedRef.current) {
        tasksAttemptedRef.current = false;
      }
      if (!servicesCompletedRef.current) {
        servicesAttemptedRef.current = false;
      }
      loadAbortRef.current?.abort();
      tasksAbortRef.current?.abort();
      servicesAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loadAbortRef.current = controller;
    void loadAll(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadAll]);

  // Lazy-load Scheduled Tasks & Third-Party Services once when first opened (never loop on error)
  useEffect(() => {
    if (tab === 'tasks' && !tasksLoaded && !tasksLoading && !tasksAttemptedRef.current) {
      void loadTasks();
    } else if (tab === 'services' && !servicesLoaded && !servicesLoading && !servicesAttemptedRef.current) {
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
          'Unlocked hidden Ultimate Performance power plan (can be undone in Safety & Updates).',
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
          (mode === 'recommended'
            ? `Applied "${tweak.title}" (saved in Safety & Updates).`
            : `"${tweak.title}" is back to the Windows default. If you had set it yourself before, Undo in Safety & Updates brings that back.`) +
          (res.rebootRequired ? ' Restart required to take full effect.' : ''),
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
      const scopeLabel = item.scope === 'HKCU' ? 'Just You' : 'All Users';
      setBanner({
        kind: 'ok',
        text: `${!item.enabled ? 'Turned on' : 'Turned off'} startup app "${item.displayName}" (${scopeLabel}).`,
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

  async function handleOpenStartupSettings() {
    if (busyKey !== null) return;
    setBusyKey('startup-settings');
    setBanner(null);
    try {
      await apiPost('/api/security/open-setting', { settingId: 'startup-apps' });
      if (!mountedRef.current) return;
      setBanner({
        kind: 'ok',
        text: 'Opened Windows Settings. Turn the app on or off there, then choose Refresh State here.',
      });
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Could not open Windows Settings.',
      });
    } finally {
      if (mountedRef.current) setBusyKey(null);
    }
  }

  async function handleApplyPreset(preset: OptimizerPreset) {
    if (busyKey !== null || mutatingRef.current) return;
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
          `Profile "${res.presetTitle}": ${parts.join(', ')}. Every change is saved in Safety & Updates.` +
          (res.rebootRequired ? ' Restart recommended to apply all changes.' : ''),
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
        text: `${!task.enabled ? 'Turned on' : 'Turned off'} scheduled task "${task.taskName}" (saved in Safety & Updates).`,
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
    startType: ThirdPartyServiceItem['startType']
  ) {
    if (svc.startType === startType || busyKey !== null || mutatingRef.current) return;
    setConfirmService(null);
    mutatingRef.current = true;
    setBusyKey(`service:${svc.name}:${startType}`);
    setBanner(null);
    try {
      await apiPost('/api/optimizer/services/mode', {
        name: svc.name,
        startType,
      });
      if (!mountedRef.current) return;
      setBanner({
        kind: 'ok',
        text: `Changed service "${svc.displayName}" startup mode to ${startType === 'Automatic' ? 'Auto' : startType} (saved in Safety & Updates).`,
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

  function openCustomComposer() {
    const activeIds = tweaks.filter((t) => t.supported && t.isOptimized).map((t) => t.id);
    const seedIds =
      activeIds.length > 0
        ? activeIds
        : tweaks
            .filter((t) => t.supported && t.risk === 'safe' && !t.requiresAdmin)
            .slice(0, 4)
            .map((t) => t.id);
    setCustomTitle('');
    setCustomDesc('');
    setCustomPlan('none');
    setCustomTweakIds(new Set(seedIds));
    setComposerOpen(true);
  }

  function toggleTechDetails(id: string) {
    setExpandedTechIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleCustomTweak(id: string) {
    setCustomTweakIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function handleSaveCustomProfile() {
    if (busyKey !== null || mutatingRef.current) return;
    const title = customTitle.trim();
    if (title.length < 2) {
      setBanner({ kind: 'err', text: 'Enter a profile name (at least 2 characters).' });
      return;
    }
    if (customTweakIds.size === 0) {
      setBanner({ kind: 'err', text: 'Choose at least one tweak for your profile.' });
      return;
    }
    mutatingRef.current = true;
    setBusyKey('preset:save-custom');
    setBanner(null);
    try {
      const res = await apiPost<{ ok: true; profile: OptimizerPreset }>(
        '/api/optimizer/presets/custom',
        {
          title,
          description:
            customDesc.trim() ||
            `Your own profile with ${customTweakIds.size} ${customTweakIds.size === 1 ? 'tweak' : 'tweaks'}.`,
          tweakIds: Array.from(customTweakIds),
          preferredPlan: customPlan === 'none' ? null : customPlan,
        }
      );
      if (!mountedRef.current) return;
      setComposerOpen(false);
      setBanner({
        kind: 'ok',
        text: `Saved custom optimization profile "${res.profile.title}".`,
      });
      await loadAll();
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to save custom profile.',
      });
    } finally {
      mutatingRef.current = false;
      if (mountedRef.current) setBusyKey(null);
    }
  }

  function handleExportProfile(preset: OptimizerPreset) {
    const payload = {
      schema: 'dgc-rigpulse-profile-v1',
      exportedAt: new Date().toISOString(),
      profile: {
        title: preset.title,
        description: preset.description,
        tweakIds: preset.tweakIds,
        preferredPlan: preset.preferredPlan,
        recommendedForBattery: preset.recommendedForBattery,
      },
    };
    const slug = preset.title
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'profile';
    const blob = new Blob([JSON.stringify(payload, null, 2) + '\n'], {
      type: 'application/json;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `rigpulse-profile-${slug}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setBanner({ kind: 'ok', text: `Exported "${preset.title}" profile JSON.` });
  }

  async function handleImportProfileFile(file: File | null) {
    if (!file || busyKey !== null || mutatingRef.current) return;
    if (file.size > 256 * 1024) {
      setBanner({ kind: 'err', text: 'Profile JSON file is too large (max 256 KB).' });
      return;
    }
    mutatingRef.current = true;
    setBusyKey('preset:import-custom');
    setBanner(null);
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Imported JSON must be a RigPulse profile object.');
      }
      const res = await apiPost<{
        ok: true;
        profile: OptimizerPreset;
        unknownTweakIds: string[];
      }>('/api/optimizer/presets/custom/import', parsed as Record<string, unknown>);
      if (!mountedRef.current) return;
      const unknown = res.unknownTweakIds.length;
      const usable = res.profile.tweakIds.length - unknown;
      setBanner({
        kind: 'ok',
        text:
          `Imported the profile "${res.profile.title}" with ${usable} tweak${usable === 1 ? '' : 's'}.` +
          (unknown > 0
            ? ` ${unknown} more ${unknown === 1 ? 'is' : 'are'} left out, because this version of RigPulse doesn't have ${unknown === 1 ? 'it' : 'them'}.`
            : ''),
      });
      await loadAll();
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to import profile JSON.',
      });
    } finally {
      mutatingRef.current = false;
      if (mountedRef.current) setBusyKey(null);
    }
  }

  async function handleDeleteCustomProfile(preset: OptimizerPreset) {
    if (busyKey !== null || mutatingRef.current) return;
    mutatingRef.current = true;
    setBusyKey(`preset:delete:${preset.id}`);
    setBanner(null);
    try {
      await apiPost('/api/optimizer/presets/custom/delete', { id: preset.id });
      if (!mountedRef.current) return;
      setConfirmDeleteId(null);
      setBanner({ kind: 'ok', text: `Deleted custom profile "${preset.title}".` });
      await loadAll();
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'err',
        text: err instanceof Error ? err.message : 'Failed to delete custom profile.',
      });
    } finally {
      mutatingRef.current = false;
      if (mountedRef.current) setBusyKey(null);
    }
  }

  const startupCounts = useMemo(() => {
    let enabled = 0;
    let disabled = 0;
    let high = 0;
    let orphaned = 0;
    let unsigned = 0;
    for (const s of startup) {
      if (s.enabled) enabled += 1;
      else disabled += 1;
      if (s.impact === 'high') high += 1;
      if (s.impact === 'orphaned') orphaned += 1;
      if (s.signatureStatus === 'unsigned' || s.signatureStatus === 'invalid') unsigned += 1;
    }
    return { all: startup.length, enabled, disabled, high, orphaned, unsigned };
  }, [startup]);

  const filteredStartup = useMemo(() => {
    const q = startupQuery.trim().toLowerCase();
    return startup.filter((s) => {
      if (startupFilter === 'enabled' && !s.enabled) return false;
      if (startupFilter === 'disabled' && s.enabled) return false;
      if (startupFilter === 'high' && s.impact !== 'high') return false;
      if (startupFilter === 'orphaned' && s.impact !== 'orphaned') return false;
      if (
        startupFilter === 'unsigned' &&
        s.signatureStatus !== 'unsigned' &&
        s.signatureStatus !== 'invalid'
      ) {
        return false;
      }
      if (!q) return true;
      return (
        s.displayName.toLowerCase().includes(q) ||
        s.command.toLowerCase().includes(q) ||
        (s.publisher || '').toLowerCase().includes(q) ||
        (s.signerName || '').toLowerCase().includes(q) ||
        (s.fileDescription || '').toLowerCase().includes(q)
      );
    });
  }, [startup, startupQuery, startupFilter]);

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
  const askedPreset = presets.find(
    (p) => p.id === confirmPresetId && (p.pendingCount > 0 || Boolean(p.powerPlanChange))
  );
  const unsupportedCount = tweaks.length - supportedTweaks.length;
  const optimizedCount = useMemo(
    () => supportedTweaks.filter((t) => t.isOptimized).length,
    [supportedTweaks]
  );
  const enabledStartupCount = useMemo(
    () => startup.filter((s) => s.enabled).length,
    [startup]
  );

  // Windows lets only its own Settings and Task Manager turn apps from the Microsoft Store on or off.
  const openStartupSettingsButton = (
    <button
      type="button"
      disabled={busyKey !== null}
      onClick={() => void handleOpenStartupSettings()}
      className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-elevated px-3 py-1.5 text-xs font-semibold text-ink-secondary transition-colors hover:border-border-strong hover:text-ink disabled:opacity-40"
    >
      <ExternalLink size={13} />
      Open Windows Settings
    </button>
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
            Safe Windows 10 &amp; 11 performance settings. Every change is saved and can be undone
            anytime in Safety &amp; Updates.
          </p>
        </div>

        <button
          type="button"
          disabled={loading || tasksLoading || servicesLoading || busyKey !== null}
          onClick={() => {
            if (tab === 'tasks') void loadTasks();
            else if (tab === 'services') void loadServices();
            else void loadAll();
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

      <PersonalOffNote>
        Settings and startup apps that belong to one person are not shown here, and profiles leave
        them out, {personalOffReason}.
      </PersonalOffNote>

      {banner && (
        <div
          role="status"
          className={cn(
            'flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-sm font-medium',
            banner.kind === 'ok'
              ? 'border-emerald-accent/30 bg-emerald-accent/10 text-emerald-strong dark:text-emerald-accent'
              : 'border-coral-accent/30 bg-coral-accent/10 text-coral-accent'
          )}
        >
          <span>{banner.text}</span>
          <button
            type="button"
            aria-label="Dismiss message"
            onClick={() => setBanner(null)}
            className="shrink-0 rounded-md p-0.5 text-current opacity-70 transition-opacity hover:opacity-100"
          >
            <X size={15} />
          </button>
        </div>
      )}

      {/* Power Plan Strip */}
      <section className="surface-card-crafted rounded-[20px] p-5">
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Zap size={16} className="text-emerald-strong dark:text-emerald-accent" />
            <h2 className="font-display text-base font-bold text-ink">Windows Power Plans</h2>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {hasUltimate ? (
              <span className="inline-flex items-center gap-1.5 rounded-md bg-elevated px-2.5 py-1 text-[11px] font-semibold text-ink-secondary">
                <Flame size={12} className="text-amber-strong dark:text-amber-accent" />
                Ultimate Performance Available
              </span>
            ) : supportsUltimateUnlock ? (
              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() => void handleUnlockUltimate()}
                title="Adds Microsoft's built-in Ultimate Performance power plan without changing your current plan. Can be undone in Safety & Updates."
                className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-elevated px-3 py-1.5 text-xs font-semibold text-ink transition-colors hover:border-border-strong disabled:opacity-45"
              >
                <Flame size={13} className="text-amber-strong dark:text-amber-accent" />
                {busyKey === 'plan:unlock-ultimate'
                  ? 'Unlocking...'
                  : 'Unlock Ultimate Performance'}
              </button>
            ) : null}
          </div>
        </div>

        {hasBattery && !hasUltimate && supportsUltimateUnlock && (
          <p className="mb-3 text-xs text-ink-muted">
            On laptops, Ultimate Performance can drain your battery faster. Balanced is usually best
            on battery.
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
                    'flex items-center justify-between gap-2.5 rounded-2xl border px-3.5 py-3.5 text-left transition-colors',
                    plan.active
                      ? 'border-emerald-accent bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
                      : 'border-border bg-elevated text-ink hover:border-border-strong'
                  )}
                >
                  <div className="min-w-0">
                    <div title={plan.name} className="truncate font-display text-sm font-bold">
                      {plan.name}
                    </div>
                    <div
                      title={describePowerPlan(plan.name)}
                      className={cn(
                        'mt-0.5 truncate text-[11px]',
                        plan.active
                          ? 'text-on-anchor-muted dark:text-anchor/80'
                          : 'text-ink-muted'
                      )}
                    >
                      {describePowerPlan(plan.name)}
                    </div>
                  </div>
                  {plan.active ? (
                    <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-emerald-strong px-2 py-0.5 text-[11px] font-semibold text-white dark:bg-anchor dark:text-emerald-accent">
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

      {/* One-Click Optimization Presets & Custom Profiles */}
      {presets.length > 0 && (
        <section className="surface-card-crafted rounded-[20px] p-5">
          <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="flex items-center gap-2">
                <SlidersHorizontal
                  size={16}
                  className="text-emerald-strong dark:text-emerald-accent"
                />
                <h2 className="font-display text-base font-bold text-ink">Optimization Profiles</h2>
              </div>
              <p className="mt-0.5 text-xs text-ink-muted">
                Built-in and custom profiles. Every change can be undone individually in Safety &amp;
                Updates.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={importInputRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0] ?? null;
                  e.target.value = '';
                  void handleImportProfileFile(f);
                }}
              />
              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() => importInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-elevated px-3 py-1.5 text-xs font-semibold text-ink-secondary transition-colors hover:border-border-strong hover:text-ink disabled:opacity-45"
              >
                <Upload size={13} />
                {busyKey === 'preset:import-custom' ? 'Importing...' : 'Import JSON'}
              </button>
              <button
                type="button"
                disabled={busyKey !== null}
                onClick={() => (composerOpen ? setComposerOpen(false) : openCustomComposer())}
                className="inline-flex items-center gap-1.5 rounded-xl bg-anchor px-3 py-1.5 text-xs font-semibold text-on-anchor transition-opacity hover:opacity-90 disabled:opacity-45 dark:bg-emerald-accent dark:text-anchor"
              >
                {composerOpen ? <X size={13} /> : <Plus size={13} />}
                {composerOpen ? 'Close Builder' : 'New Custom Profile'}
              </button>
            </div>
          </div>

          {composerOpen && (
            <div className="mb-4 rounded-2xl border border-border-strong bg-elevated p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="font-display text-sm font-bold text-ink">
                    Create Custom Optimization Profile
                  </h3>
                  <p className="text-xs text-ink-muted">
                    Choose the tweaks that this profile applies. It is saved on this PC, in your RigPulse data folder.
                  </p>
                </div>
                <span className="rounded-md bg-card px-2 py-0.5 font-mono text-[11px] font-semibold text-ink-secondary numeric-table">
                  {customTweakIds.size} selected
                </span>
              </div>

              <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
                <label className="flex flex-col gap-1 text-xs font-medium text-ink-secondary">
                  Profile Name
                  <input
                    type="text"
                    maxLength={60}
                    value={customTitle}
                    onChange={(e) => setCustomTitle(e.target.value)}
                    placeholder="e.g. Streaming & Low Noise"
                    className="rounded-xl border border-border bg-card px-3 py-2 text-xs text-ink placeholder:text-ink-muted"
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs font-medium text-ink-secondary">
                  Description (Optional)
                  <input
                    type="text"
                    maxLength={240}
                    value={customDesc}
                    onChange={(e) => setCustomDesc(e.target.value)}
                    placeholder="Short note on when to use this profile"
                    className="rounded-xl border border-border bg-card px-3 py-2 text-xs text-ink placeholder:text-ink-muted"
                  />
                </label>
                <label className="flex flex-col gap-1 text-xs font-medium text-ink-secondary">
                  Preferred Power Plan
                  <select
                    value={customPlan}
                    onChange={(e) =>
                      setCustomPlan(e.target.value as 'none' | 'balanced' | 'high')
                    }
                    className="rounded-xl border border-border bg-card px-3 py-2 text-xs text-ink"
                  >
                    <option value="none">Keep current power plan</option>
                    <option value="balanced">Balanced</option>
                    <option value="high">High / Ultimate Performance</option>
                  </select>
                </label>
              </div>

              <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                {supportedTweaks.map((t) => {
                  const checked = customTweakIds.has(t.id);
                  return (
                    <label
                      key={t.id}
                      className={cn(
                        'flex cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-xs transition-colors',
                        checked
                          ? 'border-emerald-accent/50 bg-emerald-accent/10 text-ink'
                          : 'border-border bg-card text-ink-secondary hover:border-border-strong'
                      )}
                    >
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggleCustomTweak(t.id)}
                        className="accent-emerald-600"
                      />
                      <span className="truncate font-medium">{t.title}</span>
                    </label>
                  );
                })}
              </div>

              <div className="mt-3.5 flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setComposerOpen(false)}
                  className="rounded-xl border border-border bg-card px-3 py-1.5 text-xs font-semibold text-ink-secondary hover:text-ink"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busyKey !== null || customTweakIds.size === 0 || customTitle.trim().length < 2}
                  onClick={() => void handleSaveCustomProfile()}
                  className="rounded-xl bg-emerald-strong px-4 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-40 dark:bg-emerald-accent dark:text-anchor"
                >
                  {busyKey === 'preset:save-custom' ? 'Saving...' : 'Save Profile'}
                </button>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 gap-3.5 lg:grid-cols-3">
            {presets.map((preset) => {
              const isBusy = busyKey === `preset:${preset.id}`;
              const confirmingDelete = confirmDeleteId === preset.id;
              const pendingActions = preset.pendingCount + (preset.powerPlanChange ? 1 : 0);
              const fullyApplied =
                preset.applicableCount > 0 &&
                preset.optimizedCount >= preset.applicableCount &&
                !preset.powerPlanChange;
              const isBatteryPick = hasBattery && preset.recommendedForBattery && !preset.isCustom;

              return (
                <article
                  key={preset.id}
                  className={cn(
                    'flex flex-col justify-between gap-3.5 rounded-2xl border bg-elevated p-4',
                    askedPreset === preset ? 'border-amber-accent' : 'border-border'
                  )}
                >
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <h3 className="truncate font-display text-sm font-bold text-ink">
                          {preset.title}
                        </h3>
                        {preset.isCustom && (
                          <span className="shrink-0 rounded-md bg-anchor px-1.5 py-0.5 text-[10px] font-semibold text-on-anchor dark:bg-card dark:text-ink">
                            Custom
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-1.5">
                        {isBatteryPick && (
                          <span className="rounded-md bg-emerald-strong px-2 py-0.5 text-[10px] font-semibold text-white dark:bg-emerald-accent dark:text-anchor">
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
                    {preset.unknownTweakCount > 0 && (
                      <p className="mt-1.5 text-xs leading-relaxed text-ink-muted">
                        {preset.unknownTweakCount} of its tweaks{' '}
                        {preset.unknownTweakCount === 1 ? "isn't" : "aren't"} in this version of
                        RigPulse.
                      </p>
                    )}
                  </div>

                  <div className="flex items-center justify-between gap-2 border-t border-border pt-3">
                    <div className="font-mono text-[10.5px] text-ink-muted">
                      {preset.adminSkippedCount > 0 && !isAdmin
                        ? `${preset.adminSkippedCount} need Admin`
                        : preset.requiresReboot && !fullyApplied
                          ? 'Includes restart setting'
                          : preset.preferredPlan === 'high' && !hasBattery
                            ? 'High Perf plan'
                            : preset.preferredPlan === 'balanced'
                              ? 'Balanced plan'
                              : 'Keep power plan'}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        title={`Export "${preset.title}" as JSON`}
                        aria-label={`Export ${preset.title} as JSON`}
                        onClick={() => handleExportProfile(preset)}
                        className="rounded-lg border border-border bg-card p-1.5 text-ink-muted transition-colors hover:border-border-strong hover:text-ink"
                      >
                        <Download size={13} />
                      </button>

                      {preset.isCustom &&
                        (confirmingDelete ? (
                          <>
                            <button
                              type="button"
                              disabled={busyKey !== null}
                              onClick={() => setConfirmDeleteId(null)}
                              className="rounded-lg border border-border bg-card px-2 py-1 text-[11px] font-semibold text-ink-secondary hover:text-ink"
                            >
                              Keep
                            </button>
                            <button
                              type="button"
                              disabled={busyKey !== null}
                              onClick={() => void handleDeleteCustomProfile(preset)}
                              className="rounded-lg bg-coral-strong px-2 py-1 text-[11px] font-semibold text-white"
                            >
                              Delete
                            </button>
                          </>
                        ) : (
                          <button
                            type="button"
                            title={`Delete "${preset.title}"`}
                            aria-label={`Delete ${preset.title}`}
                            disabled={busyKey !== null}
                            onClick={() => setConfirmDeleteId(preset.id)}
                            className="rounded-lg border border-border bg-card p-1.5 text-ink-muted transition-colors hover:border-coral-accent/40 hover:text-coral-accent disabled:opacity-40"
                          >
                            <Trash2 size={13} />
                          </button>
                        ))}

                      {fullyApplied ? (
                        <span className="inline-flex items-center gap-1 rounded-xl bg-emerald-accent/15 px-3 py-1.5 text-xs font-semibold text-emerald-strong dark:text-emerald-accent">
                          <Check size={13} />
                          Applied
                        </span>
                      ) : (
                        <button
                          type="button"
                          disabled={busyKey !== null || pendingActions === 0}
                          onClick={() => setConfirmPresetId(preset.id)}
                          className="rounded-xl bg-emerald-strong px-3 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-40 dark:bg-emerald-accent dark:text-anchor"
                        >
                          {isBusy
                            ? 'Applying...'
                            : preset.pendingCount > 0
                              ? `Apply (${pendingActions})`
                              : preset.powerPlanChange
                                ? 'Switch Plan'
                                : preset.adminSkippedCount > 0
                                  ? 'Admin Required'
                                  : 'Not Applicable'}
                        </button>
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>

          {askedPreset && (
            <div className="mt-3.5">
              <AskFirst
                key={askedPreset.id}
                title={`Apply "${askedPreset.title}"? This changes on your PC:`}
                effects={listProfileEffects(askedPreset)}
                confirmLabel="Apply Profile"
                disabled={busyKey !== null}
                onConfirm={() => void handleApplyPreset(askedPreset)}
                onCancel={() => setConfirmPresetId(null)}
              >
                {askedPreset.skipped.length > 0 && (
                  <>
                    <p className="mt-2.5 font-semibold text-ink">Left out:</p>
                    <ul className="mt-1.5 list-disc space-y-1 pl-5">
                      {[...new Set(askedPreset.skipped.map((s) => s.reason))].map((reason) => (
                        <li key={reason}>
                          {reason}:{' '}
                          {askedPreset.skipped
                            .filter((s) => s.reason === reason)
                            .map((s) => s.title)
                            .join(', ')}
                        </li>
                      ))}
                    </ul>
                  </>
                )}
                <p className="mt-2.5">You can undo each change in Safety &amp; Updates.</p>
              </AskFirst>
            </div>
          )}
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
            Tweaks ({optimizedCount}/{supportedTweaks.length})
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
              ? `Show ${unsupportedCount} setting${unsupportedCount > 1 ? 's' : ''} not available on this Windows version`
              : `Hide ${unsupportedCount} setting${unsupportedCount > 1 ? 's' : ''} not available on this Windows version`}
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

      {/* Tweaks Panel */}
      {tab === 'tweaks' ? (
        loading && tweaks.length === 0 ? (
          <section className="surface-card-crafted rounded-[20px] p-8 text-center text-sm text-ink-muted">
            Loading Windows performance settings...
          </section>
        ) : tweaksError && tweaks.length === 0 ? (
          <section className="surface-card-crafted flex flex-col items-center justify-center gap-3 rounded-[20px] p-8 text-center">
            <p className="text-sm font-medium text-coral-accent">{tweaksError}</p>
            <button
              type="button"
              onClick={() => void loadAll()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-elevated px-3.5 py-1.5 text-xs font-semibold text-ink transition-colors hover:border-border-strong"
            >
              <RefreshCw size={13} />
              Retry
            </button>
          </section>
        ) : sortedTweaks.length === 0 ? (
          <section className="surface-card-crafted flex flex-col items-center justify-center gap-3 rounded-[20px] p-8 text-center">
            <p className="text-sm text-ink-muted">
              {hideUnsupported && tweaks.length > 0
                ? 'All settings are hidden by your filter.'
                : 'No performance settings available.'}
            </p>
            {hideUnsupported && tweaks.length > 0 && (
              <button
                type="button"
                onClick={() => setHideUnsupported(false)}
                className="rounded-xl border border-border bg-elevated px-3.5 py-1.5 text-xs font-semibold text-ink transition-colors hover:border-border-strong"
              >
                Show All Settings
              </button>
            )}
          </section>
        ) : (
        <section className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {sortedTweaks.map((tweak) => {
            const isBusy = busyKey === `tweak:${tweak.id}`;
            const adminLocked = tweak.requiresAdmin && !isAdmin;
            const osGated = !tweak.supported;
            const disabled = osGated || adminLocked || busyKey !== null;
            const techExpanded = expandedTechIds.has(tweak.id);
            const showOsBadge =
              Boolean(tweak.osSupportLabel) && tweak.osSupportLabel !== 'Win10 / Win11';

            return (
              <article
                key={tweak.id}
                className="surface-card-crafted flex flex-col justify-between gap-4 rounded-[20px] p-5"
              >
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="font-display text-[15px] font-bold text-ink">{tweak.title}</h3>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {osGated ? (
                        <span className="rounded-md bg-elevated px-2 py-0.5 text-[10.5px] font-semibold text-ink-muted">
                          Not for your Windows
                        </span>
                      ) : tweak.isOptimized ? (
                        <span className="rounded-md bg-emerald-strong px-2 py-0.5 text-[10.5px] font-semibold text-white dark:bg-emerald-accent dark:text-anchor">
                          {tweak.exists ? 'Optimized' : 'On by Default'}
                        </span>
                      ) : (
                        <span className="rounded-md bg-elevated px-2 py-0.5 text-[10.5px] font-semibold text-ink-secondary">
                          Not Applied
                        </span>
                      )}
                      {tweak.risk === 'moderate' && (
                        <span className="rounded-md bg-amber-strong px-2 py-0.5 text-[10.5px] font-semibold text-white dark:bg-amber-accent dark:text-anchor">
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
                          className="rounded-md bg-amber-accent/15 px-2 py-0.5 text-[10.5px] font-semibold text-amber-strong dark:text-amber-accent"
                        >
                          Laptop · Skip
                        </span>
                      )}
                      {tweak.rebootRequired && (
                        <span className="rounded-md border border-border px-2 py-0.5 text-[10.5px] font-medium text-ink-muted">
                          Needs Restart
                        </span>
                      )}
                    </div>
                  </div>

                  <p className="mt-2 text-xs leading-relaxed text-ink-secondary">
                    {tweak.description}
                  </p>

                  <div className="mt-3">
                    <button
                      type="button"
                      aria-expanded={techExpanded}
                      onClick={() => toggleTechDetails(tweak.id)}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-ink-muted transition-colors hover:text-ink"
                    >
                      {techExpanded ? <ChevronUp size={13} /> : <ChevronDown size={13} />}
                      Technical details
                    </button>

                    {techExpanded && (
                      <div className="mt-2 rounded-xl border border-border bg-elevated px-3 py-2 font-mono text-[11px] text-ink-muted">
                    <div className="truncate">
                      {tweak.registryPath}\{tweak.valueName}
                    </div>
                    <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-ink-secondary numeric-table">
                      <span>
                        Current:{' '}
                        <strong className="text-ink">
                          {tweak.exists ? String(tweak.currentValue) : 'Not set'}
                        </strong>
                      </span>
                      <span>
                        Target: <strong className="text-ink">{tweak.recommendedLabel}</strong>
                      </span>
                      <span>
                        Windows default: <strong className="text-ink">{tweak.defaultLabel}</strong>
                      </span>
                    </div>
                    {tweak.companionStates && tweak.companionStates.length > 0 && (
                      <div className="mt-1.5 space-y-0.5 border-t border-border/70 pt-1.5 text-[10.5px] text-ink-muted">
                        {tweak.companionStates.map((comp) => (
                          <div
                            key={`${comp.registryPath}\\${comp.valueName}`}
                            className="flex flex-wrap items-center justify-between gap-2"
                          >
                            <span className="truncate">
                              + {comp.registryPath}\{comp.valueName}
                            </span>
                            <span className="shrink-0 text-ink-secondary numeric-table">
                              {comp.exists ? String(comp.currentValue) : 'Not set'}
                              {comp.requiresAdmin && !comp.enforced ? ' (Admin policy)' : ''}
                            </span>
                          </div>
                        ))}
                      </div>
                    )}
                      </div>
                    )}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-2 border-t border-border pt-3">
                  {osGated ? (
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-muted">
                      <Info size={13} className="shrink-0" />
                      {tweak.unsupportedReason || 'Not available on this Windows version.'}
                    </span>
                  ) : adminLocked ? (
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-strong dark:text-amber-accent">
                      <Lock size={13} />
                      Run as Administrator to change this setting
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
                    ) : tweak.isOptimized && !tweak.exists ? (
                      <span className="rounded-xl border border-border bg-elevated px-3 py-1.5 text-xs font-semibold text-ink-muted">
                        Nothing to Change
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
                    ) : (
                      <button
                        type="button"
                        disabled={disabled}
                        onClick={() => {
                          if (tweak.risk === 'moderate' || tweak.rebootRequired) {
                            setConfirmTweakId(tweak.id);
                          } else {
                            void handleTweakAction(tweak, 'recommended');
                          }
                        }}
                        className="rounded-xl bg-emerald-strong px-3.5 py-1.5 text-xs font-semibold text-white transition-opacity hover:opacity-90 disabled:opacity-40 dark:bg-emerald-accent dark:text-anchor"
                      >
                        {isBusy ? 'Applying...' : 'Apply Tweak'}
                      </button>
                    )}
                  </div>
                </div>

                {confirmTweakId === tweak.id && !tweak.isOptimized && (
                  <AskFirst
                    title={`Apply "${tweak.title}"?`}
                    effects={[
                      tweak.effect,
                      ...(tweak.rebootRequired
                        ? ['It only takes effect after you restart the PC.']
                        : []),
                      'You can go back with Restore Default, or undo it in Safety & Updates.',
                    ]}
                    confirmLabel="Apply Tweak"
                    disabled={disabled}
                    onConfirm={() => void handleTweakAction(tweak, 'recommended')}
                    onCancel={() => setConfirmTweakId(null)}
                  />
                )}
              </article>
            );
          })}
        </section>
        )
      ) : tab === 'startup' ? (
        /* Startup Apps & Impact Inspector */
        <section className="surface-card-crafted overflow-hidden rounded-[20px]">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-elevated/50 px-5 py-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {(
                [
                  { id: 'all', label: 'All', count: startupCounts.all },
                  { id: 'enabled', label: 'Enabled', count: startupCounts.enabled },
                  { id: 'high', label: 'Likely High Impact', count: startupCounts.high },
                  { id: 'orphaned', label: 'Missing File', count: startupCounts.orphaned },
                  { id: 'unsigned', label: 'Unsigned', count: startupCounts.unsigned },
                  { id: 'disabled', label: 'Disabled', count: startupCounts.disabled },
                ] as const
              ).map((pill) => {
                const active = startupFilter === pill.id;
                return (
                  <button
                    key={pill.id}
                    type="button"
                    onClick={() => setStartupFilter(pill.id)}
                    className={cn(
                      'inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 text-[11.5px] font-semibold transition-colors numeric-table',
                      active
                        ? 'bg-anchor text-on-anchor dark:bg-emerald-accent dark:text-anchor'
                        : 'border border-border bg-card text-ink-secondary hover:text-ink'
                    )}
                  >
                    {pill.label}
                    <span
                      className={cn(
                        'rounded px-1.5 py-0.5 font-mono text-[10px]',
                        active
                          ? 'bg-white/20 text-inherit dark:bg-black/20'
                          : pill.id === 'orphaned' && pill.count > 0
                            ? 'bg-coral-strong text-white'
                            : (pill.id === 'high' || pill.id === 'unsigned') && pill.count > 0
                              ? 'bg-amber-strong text-white dark:bg-amber-accent dark:text-anchor'
                              : 'bg-elevated text-ink-muted'
                      )}
                    >
                      {pill.count}
                    </span>
                  </button>
                );
              })}
            </div>
            <span className="text-[11px] text-ink-muted">
              Impact is only an estimate, from each app's name and size. Task Manager shows what
              Windows measured.
            </span>
          </div>
          {!storeAppsRead && (
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-5 py-3 text-xs text-ink-secondary">
              <AlertTriangle size={14} className="text-amber-strong dark:text-amber-accent" />
              Apps from the Microsoft Store could not be checked, so they are missing here. Windows
              Settings lists them.
              {openStartupSettingsButton}
            </div>
          )}

          <div className="divide-y divide-border">
            {filteredStartup.length === 0 ? (
              <div className="p-8 text-center text-sm text-ink-muted">
                No matching startup apps found.
              </div>
            ) : (
              filteredStartup.map((item) => {
                const isBusy = busyKey === `startup:${item.id}`;
                const locked = item.requiresAdmin && !isAdmin;
                const isStoreApp = item.runKey === 'StoreApp';
                const { impact } = item;
                const impactBadgeClass =
                  impact === 'orphaned'
                    ? 'bg-coral-strong text-white'
                    : impact === 'high'
                      ? 'bg-amber-strong text-white dark:bg-amber-accent dark:text-anchor'
                      : impact === 'medium'
                        ? 'border border-border bg-card text-ink-secondary'
                        : 'bg-elevated text-ink-muted';
                const impactLabel =
                  impact === 'orphaned'
                    ? 'Missing File'
                    : impact === 'high'
                      ? 'Likely High Impact'
                      : impact === 'medium'
                        ? 'Likely Medium Impact'
                        : 'Likely Low Impact';

                return (
                  <div
                    key={item.id}
                    className="flex flex-col justify-between gap-3 px-5 py-3.5 sm:flex-row sm:items-center"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-display text-sm font-semibold text-ink">
                          {item.displayName}
                        </span>
                        <span
                          className={cn(
                            'rounded-md px-2 py-0.5 text-[10.5px] font-semibold',
                            item.enabled
                              ? 'bg-emerald-accent/15 text-emerald-strong dark:text-emerald-accent'
                              : 'bg-elevated text-ink-muted'
                          )}
                        >
                          {item.enabled ? 'Enabled' : 'Disabled'}
                        </span>
                        <span
                          title={item.runKey === 'Run32' ? `${item.scope} (32-bit)` : item.scope}
                          className="rounded-md bg-elevated px-2 py-0.5 text-[10.5px] font-semibold text-ink-secondary"
                        >
                          {item.scope === 'HKCU' ? 'Just You' : 'All Users'}
                        </span>
                        {(isStoreApp || item.runKey === 'StartupFolder') && (
                          <span className="rounded-md bg-elevated px-2 py-0.5 text-[10.5px] font-semibold text-ink-secondary">
                            {isStoreApp ? 'Store App' : 'Startup Folder'}
                          </span>
                        )}
                        {impact && (
                          <span
                            title={item.impactReason || impactLabel}
                            className={cn(
                              'inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[10.5px] font-semibold',
                              impactBadgeClass
                            )}
                          >
                            {impact === 'orphaned' && <AlertTriangle size={11} />}
                            {impactLabel}
                          </span>
                        )}
                        {item.signatureStatus === 'verified' && (
                          <span
                            title={
                              item.signerName
                                ? `Verified digital signature by ${item.signerName}`
                                : 'Verified Windows digital signature'
                            }
                            className="inline-flex items-center gap-1 rounded-md border border-emerald-accent/30 bg-elevated px-2 py-0.5 text-[10.5px] font-semibold text-emerald-strong dark:text-emerald-accent"
                          >
                            <ShieldCheck size={11} />
                            Verified
                          </span>
                        )}
                        {item.signatureStatus === 'unsigned' && (
                          <span
                            title="No digital signature found — keep only if you recognize this startup app"
                            className="inline-flex items-center gap-1 rounded-md border border-amber-accent/35 bg-elevated px-2 py-0.5 text-[10.5px] font-semibold text-amber-strong dark:text-amber-accent"
                          >
                            <ShieldAlert size={11} />
                            Unsigned
                          </span>
                        )}
                        {item.signatureStatus === 'invalid' && (
                          <span
                            title="Digital signature failed Windows verification"
                            className="inline-flex items-center gap-1 rounded-md bg-coral-strong px-2 py-0.5 text-[10.5px] font-bold text-white"
                          >
                            <ShieldAlert size={11} />
                            Invalid Signature
                          </span>
                        )}
                        {item.fileSizeBytes !== null && item.fileSizeBytes !== undefined && (
                          <span className="font-mono text-[10.5px] text-ink-muted numeric-table">
                            {formatBytes(item.fileSizeBytes, 1)}
                          </span>
                        )}
                      </div>
                      {(item.publisher || item.fileDescription || impact === 'orphaned') && (
                        <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11.5px] text-ink-secondary">
                          {item.publisher && <span className="font-medium">{item.publisher}</span>}
                          {item.publisher && item.fileDescription && (
                            <span className="text-ink-muted">·</span>
                          )}
                          {item.fileDescription && <span>{item.fileDescription}</span>}
                          {impact === 'orphaned' && (
                            <span className="font-medium text-coral-accent">
                              File no longer exists
                            </span>
                          )}
                        </div>
                      )}
                      <div className="mt-1 truncate font-mono text-[11px] text-ink-muted">
                        {item.command}
                      </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-3">
                      {locked && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-strong dark:text-amber-accent">
                          <Lock size={12} />
                          Admin
                        </span>
                      )}
                      {isStoreApp ? (
                        openStartupSettingsButton
                      ) : (
                        <button
                          type="button"
                          disabled={locked || busyKey !== null}
                          onClick={() => void handleStartupToggle(item)}
                          className={cn(
                            'inline-flex items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-40',
                            item.enabled
                              ? 'border border-border bg-elevated text-ink-secondary hover:border-border-strong hover:text-ink'
                              : 'bg-emerald-strong text-white hover:opacity-90 dark:bg-emerald-accent dark:text-anchor'
                          )}
                        >
                          <Power size={13} />
                          {isBusy ? 'Saving...' : item.enabled ? 'Turn Off' : 'Turn On'}
                        </button>
                      )}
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
            <span>Built-in Microsoft tasks are hidden and protected.</span>
            {!isAdmin && (
              <span className="inline-flex items-center gap-1 font-medium text-amber-strong dark:text-amber-accent">
                <Lock size={12} />
                Run as Administrator to change tasks
              </span>
            )}
          </div>
          <div className="divide-y divide-border">
            {tasksLoading ? (
              <div className="p-8 text-center text-sm text-ink-muted">
                Scanning third-party scheduled tasks...
              </div>
            ) : tasksError ? (
              <div className="flex flex-col items-center justify-center gap-3 p-8 text-center">
                <p className="text-sm font-medium text-coral-accent">{tasksError}</p>
                <button
                  type="button"
                  onClick={() => {
                    tasksAttemptedRef.current = false;
                    void loadTasks();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-elevated px-3.5 py-1.5 text-xs font-semibold text-ink transition-colors hover:border-border-strong"
                >
                  <RefreshCw size={13} />
                  Retry
                </button>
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
                        <span
                          className={cn(
                            'rounded-md px-2 py-0.5 text-[10.5px] font-semibold',
                            task.enabled
                              ? 'bg-emerald-accent/15 text-emerald-strong dark:text-emerald-accent'
                              : 'bg-elevated text-ink-muted'
                          )}
                        >
                          {task.enabled ? 'Enabled' : 'Disabled'}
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
                            ? 'border border-border bg-elevated text-ink-secondary hover:border-border-strong hover:text-ink'
                            : 'bg-emerald-strong text-white hover:opacity-90 dark:bg-emerald-accent dark:text-anchor'
                        )}
                      >
                        <Power size={13} />
                        {isBusy ? 'Saving...' : task.enabled ? 'Turn Off' : 'Turn On'}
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
          <div className="flex flex-col gap-1 border-b border-border bg-elevated/50 px-5 py-3 text-xs text-ink-secondary">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span>Core Windows services are hidden and protected.</span>
              {!isAdmin && (
                <span className="inline-flex items-center gap-1 font-medium text-amber-strong dark:text-amber-accent">
                  <Lock size={12} />
                  Run as Administrator to change startup mode
                </span>
              )}
            </div>
            <p className="text-[11px] text-ink-muted">
              <strong className="font-semibold text-ink-secondary">Auto</strong> starts with
              Windows, <strong className="font-semibold text-ink-secondary">Manual</strong> starts
              only when needed, and{' '}
              <strong className="font-semibold text-ink-secondary">Disabled</strong> won&apos;t run.
            </p>
          </div>
          <div className="divide-y divide-border">
            {servicesLoading ? (
              <div className="p-8 text-center text-sm text-ink-muted">
                Inspecting third-party Windows services...
              </div>
            ) : servicesError ? (
              <div className="flex flex-col items-center justify-center gap-3 p-8 text-center">
                <p className="text-sm font-medium text-coral-accent">{servicesError}</p>
                <button
                  type="button"
                  onClick={() => {
                    servicesAttemptedRef.current = false;
                    void loadServices();
                  }}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-elevated px-3.5 py-1.5 text-xs font-semibold text-ink transition-colors hover:border-border-strong"
                >
                  <RefreshCw size={13} />
                  Retry
                </button>
              </div>
            ) : filteredServices.length === 0 ? (
              <div className="p-8 text-center text-sm text-ink-muted">
                No matching third-party services found.
              </div>
            ) : (
              filteredServices.map((svc) => {
                const isServiceBusy = busyKey?.startsWith(`service:${svc.name}:`) ?? false;
                const locked = svc.requiresAdmin && !isAdmin;
                const wanted = confirmService?.name === svc.name ? confirmService.startType : null;
                const question = wanted && getServiceQuestion(svc, wanted);
                return (
                  <div key={svc.name} className="flex flex-col gap-3 px-5 py-3.5">
                    <div className="flex flex-col justify-between gap-3 lg:flex-row lg:items-center">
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
                                ? 'bg-emerald-strong text-white dark:bg-emerald-accent dark:text-anchor'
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
                          const isModeBusy = busyKey === `service:${svc.name}:${mode}`;
                          return (
                            <button
                              key={mode}
                              type="button"
                              disabled={locked || isServiceBusy || busyKey !== null || active}
                              onClick={() => {
                                if (getServiceQuestion(svc, mode)) {
                                  setConfirmService({ name: svc.name, startType: mode });
                                } else {
                                  void handleServiceStartType(svc, mode);
                                }
                              }}
                              className={cn(
                                'rounded-lg px-2.5 py-1 text-[11px] font-semibold transition-colors disabled:opacity-50',
                                active
                                  ? mode === 'Disabled'
                                    ? 'bg-amber-strong text-white opacity-100! dark:bg-amber-accent dark:text-anchor'
                                    : 'bg-anchor text-on-anchor opacity-100! dark:bg-emerald-accent dark:text-anchor'
                                  : 'text-ink-secondary hover:text-ink'
                              )}
                            >
                              {isModeBusy ? '...' : mode === 'Automatic' ? 'Auto' : mode}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    {wanted && question && (
                      <AskFirst
                        key={wanted}
                        {...question}
                        disabled={busyKey !== null}
                        onConfirm={() => void handleServiceStartType(svc, wanted)}
                        onCancel={() => setConfirmService(null)}
                      />
                    )}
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
