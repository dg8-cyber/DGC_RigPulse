import type {
  AuditEntry,
  CuratedTweak,
  DefenderActionStatus,
  DefenderExclusionItem,
  FirewallAppRuleItem,
  IntegrityRunResult,
  NetworkPingTarget,
  OptimizerPreset,
  PowerPlan,
  RunningApp,
  RunningJob,
  SlowCheckResult,
  TelemetrySnapshot,
  UpdaterStatus,
} from '../../../src/types/rigpulse';
import type { Scenario } from '../params';
import { type DemoTweak, type PresetBase, fixtureFor, fixtures } from './fixtures';
import { seeded } from './random';
import { createStorage, storageKind } from './storage';
import { type DriveWork, SAMPLE_MS, createTelemetry } from './telemetry';

const MB = 1024 ** 2;
const HISTORY_SAMPLES = 160;
const SLOW_CHECK_MS = 30_000;
/** With ?scenario=checking, each check and the first live reading take this long. */
const SLOW_START_MS = 5000;
const FIRST_READING_MS = 3000;

const ULTIMATE = { guid: 'd2f0a1b4-6c3e-4a57-9b8d-7e5f4c3b2a10', name: 'Ultimate Performance' };
const HIGH_GUID = '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c';
const BALANCED_GUID = '381b4222-f694-41f0-9685-ff5bb260df2e';

/** An answer that is not good news, with the same wording and number as the real service. */
class Refusal extends Error {
  status: number;
  more: object;
  constructor(message: string, status = 400, more: object = {}) {
    super(message);
    this.status = status;
    this.more = more;
  }
}

type Body = Record<string, unknown>;
interface Request {
  query: URLSearchParams;
  body: Body;
  signal?: AbortSignal | null;
}
type Handler = (request: Request) => unknown;

type Listener = (event: 'telemetry' | 'apps' | 'jobs', data: unknown) => void;

const nowIso = () => new Date().toISOString();
const newId = () => `demo-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
const show = (value: number | null) => (value === null ? 'unset' : value);
const text = (value: unknown) => String(value ?? '').trim();

export function createPc(scenario: Scenario) {
  const pc = fixtureFor(scenario);
  const { isAdmin, hasBattery } = pc.profile;
  const random = seeded(pc.seed * 7);
  const startedAt = Date.now();
  const uptime = () => pc.uptimeSeconds + (Date.now() - startedAt) / 1000;
  const storage = createStorage(storageKind(scenario), pc.disks, () => pc.cleaner);
  const nextReading = createTelemetry(scenario, pc);
  const listeners = new Set<Listener>();
  const send: Listener = (event, data) => listeners.forEach((listener) => listener(event, data));

  // ------------------------------------------------------------ waiting, and long jobs

  const wait = (ms: number, signal?: AbortSignal | null) =>
    new Promise<void>((resolve, reject) => {
      const stop = () => {
        clearTimeout(timer);
        reject(signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', stop);
        resolve();
      }, ms);
      if (signal?.aborted) stop();
      else signal?.addEventListener('abort', stop, { once: true });
    });
  const between = (from: number, to: number) => from + random() * (to - from);

  const jobs = new Map<string, RunningJob & { stop(): void }>();
  const listJobs = (): RunningJob[] => [...jobs.values()].map(({ stop: _stop, ...job }) => ({ ...job }));

  /** Runs a job that the "jobs" event tells every screen about. Says false if someone stopped it. */
  function runJob(kind: string, title: string, ms: number, stopNote: string | null = null): Promise<boolean> {
    const id = newId();
    return new Promise((resolve) => {
      const end = (finished: boolean) => {
        jobs.delete(id);
        send('jobs', listJobs());
        resolve(finished);
      };
      const timer = setTimeout(() => end(true), ms);
      jobs.set(id, {
        id, kind, title, startedAt: nowIso(), stopNote, stopping: false,
        stop() {
          clearTimeout(timer);
          this.stopping = true;
          send('jobs', listJobs());
          setTimeout(() => end(false), 700);
        },
      });
      send('jobs', listJobs());
    });
  }

  const isRunning = (kind: string) => [...jobs.values()].some((job) => job.kind === kind);

  // ------------------------------------------------------------ history

  const record = (entry: Pick<AuditEntry, 'category' | 'action' | 'target' | 'summary'> & Partial<AuditEntry>) => {
    const full: AuditEntry = {
      id: newId(), timestamp: nowIso(), before: null, after: null, reversible: false, revertedAt: null, status: 'applied', details: null, ...entry,
    };
    pc.history.unshift(full);
    return full;
  };
  const needAdmin = (what: string) => {
    if (!isAdmin) throw new Refusal(what, 403);
  };
  function need<T>(found: T | undefined, message: string): T {
    if (found === undefined) throw new Refusal(message, 404);
    return found;
  }

  // ------------------------------------------------------------ tweaks, power plans and profiles

  const isTweakOn = (tweak: DemoTweak) =>
    (tweak.exists ? tweak.currentValue === tweak.recommendedValue : Boolean(tweak.onByDefault)) &&
    (tweak.companionValues ?? []).every(
      (c, i) => (c.requiresAdmin && !isAdmin) || tweak.companions[i] === c.recommendedValue
    );

  function describeTweak(tweak: DemoTweak): CuratedTweak {
    const { companionValues = [], companions, onByDefault: _on, ...rest } = tweak;
    return {
      ...rest,
      isOptimized: tweak.supported && isTweakOn(tweak),
      companionStates: companionValues.map((c, i) => ({
        registryPath: c.registryPath,
        valueName: c.valueName,
        requiresAdmin: Boolean(c.requiresAdmin),
        enforced: !c.requiresAdmin || isAdmin,
        exists: companions[i] !== null,
        currentValue: companions[i],
        recommendedValue: c.recommendedValue,
        isOptimized: companions[i] === c.recommendedValue,
      })),
      canApply: tweak.supported && (!tweak.requiresAdmin || isAdmin),
    };
  }

  function setTweak(id: string, on: boolean) {
    const tweak = need(pc.tweaks.find((t) => t.id === id), 'Unknown tweak.');
    if (!tweak.supported) throw new Refusal(tweak.unsupportedReason ?? 'Not available in this version of Windows.');
    if (tweak.requiresAdmin) needAdmin(`"${tweak.title}" requires running DGC_RigPulse as Administrator.`);
    const { companionValues = [], currentValue: from, exists } = tweak;
    const to = on ? tweak.recommendedValue : tweak.defaultValue;
    const before = companionValues.map((c, i) => ({ registryPath: c.registryPath, valueName: c.valueName, exists: tweak.companions[i] !== null, value: tweak.companions[i] }));
    const target = companionValues.map((c) => (on ? c.recommendedValue : (c.defaultValue ?? null)));
    const note = target.length > 0 ? ` + ${companionValues.map((c, i) => `${c.valueName}=${show(target[i])}`).join(', ')}` : '';
    Object.assign(tweak, { currentValue: to, exists: to !== null, companions: target });
    record({
      category: 'tweak', action: on ? 'apply-tweak' : 'reset-tweak', target: id, reversible: true,
      summary: `${on ? 'Applied' : 'Reset'} "${tweak.title}" (${tweak.valueName}: ${show(exists ? from : null)} -> ${show(to)}${note})`,
      before: { tweakId: id, exists, value: from, kind: exists ? 'DWord' : null, companions: before },
      after: { tweakId: id, value: to, companions: before.map(({ registryPath, valueName }, i) => ({ registryPath, valueName, value: target[i] })) },
    });
    return tweak;
  }

  function setPlan(guid: string) {
    const plan = need(pc.plans.find((p) => p.guid === guid), 'That power plan is not on this PC.');
    const from = pc.plans.find((p) => p.active)!;
    pc.plans.forEach((p) => (p.active = p === plan));
    if (from !== plan) {
      record({
        category: 'power', action: 'set-power-plan', target: plan.name, reversible: true,
        summary: `Switched power plan from "${from.name}" to "${plan.name}"`,
        before: { guid: from.guid, name: from.name }, after: { guid: plan.guid, name: plan.name },
      });
    }
    return plan;
  }

  const customPresets: PresetBase[] = [];
  const allPresets = () => [...fixtures.presets, ...customPresets];

  /** The same steps as planPreset and evaluatePresetSummary in server/lib/optimizer.mjs. */
  function planPreset(preset: PresetBase, battery: boolean) {
    const changes: OptimizerPreset['changes'] = [];
    const alreadyOptimized: Array<{ id: string; title: string }> = [];
    const skipped: OptimizerPreset['skipped'] = [];
    for (const id of preset.tweakIds) {
      const found = pc.tweaks.find((t) => t.id === id);
      const tweak = found && describeTweak(found);
      const title = tweak?.title ?? id;
      const leaveOut = (reason: string) => skipped.push({ id, title, reason });
      if (!tweak) leaveOut('Not in this version of RigPulse');
      else if (!tweak.supported) leaveOut('Not available in this version of Windows');
      else if (battery && tweak.desktopOnly) leaveOut('This PC has a battery');
      else if (tweak.isOptimized) alreadyOptimized.push({ id, title });
      else if (!tweak.canApply) leaveOut('Needs Administrator');
      else changes.push({ id, title, effect: tweak.effect, rebootRequired: tweak.rebootRequired });
    }
    const wanted = { high: [ULTIMATE.guid, HIGH_GUID], balanced: [BALANCED_GUID], none: [] }[preset.preferredPlan ?? 'none'];
    let newPlan: PowerPlan | null = wanted.map((guid) => pc.plans.find((p) => p.guid === guid)).find(Boolean) ?? null;
    if (newPlan?.active) newPlan = null;
    if (newPlan && battery && preset.preferredPlan === 'high') {
      skipped.push({ id: 'power-plan', title: `Power plan "${newPlan.name}"`, reason: 'This PC has a battery' });
      newPlan = null;
    }
    return { changes, alreadyOptimized, skipped, newPlan };
  }

  function describePreset(preset: PresetBase, battery: boolean): OptimizerPreset {
    const { changes, alreadyOptimized, skipped, newPlan } = planPreset(preset, battery);
    const leftOut = (reason: string) => skipped.filter((s) => s.reason === reason).length;
    return {
      ...preset,
      isCustom: Boolean(preset.isCustom),
      changes,
      skipped,
      powerPlanChange: newPlan && { from: pc.plans.find((p) => p.active)?.name ?? null, to: newPlan.name },
      applicableCount: changes.length + alreadyOptimized.length + leftOut('Needs Administrator'),
      optimizedCount: alreadyOptimized.length,
      pendingCount: changes.length,
      adminSkippedCount: leftOut('Needs Administrator'),
      batterySkippedCount: leftOut('This PC has a battery'),
      unknownTweakCount: leftOut('Not in this version of RigPulse'),
      requiresReboot: changes.some((c) => c.rebootRequired),
    };
  }

  function saveCustomPreset(body: Body) {
    const title = text(body.title);
    if (!title) throw new Refusal('Give the profile a name.');
    const ids = Array.isArray(body.tweakIds) ? body.tweakIds.map(text) : [];
    if (ids.length === 0) throw new Refusal('Choose at least one tweak.');
    const preset: PresetBase = {
      id: `custom-${newId()}`, title, badge: 'Custom', description: text(body.description), tweakIds: ids,
      preferredPlan: body.preferredPlan === 'high' || body.preferredPlan === 'balanced' ? body.preferredPlan : null,
      recommendedForBattery: false, isCustom: true, createdAt: nowIso(), updatedAt: nowIso(),
    };
    customPresets.push(preset);
    return { ok: true, profile: preset, unknownTweakIds: ids.filter((id) => !pc.tweaks.some((t) => t.id === id)) };
  }

  // ------------------------------------------------------------ startup apps, tasks and services

  const findStartup = (value: Body) =>
    need(pc.startup.find((s) => s.scope === value.scope && s.runKey === value.runKey && s.name === value.name), 'That startup item is no longer there.');
  const findTask = (value: Body) =>
    need(pc.tasks.find((t) => t.taskPath === value.taskPath && t.taskName === value.taskName), 'That scheduled task is no longer there.');
  const findService = (value: Body) => need(pc.services.find((s) => s.name === value.name), 'That service is no longer there.');

  function switchStartup(value: Body, enabled: boolean) {
    const item = findStartup(value);
    if (item.requiresAdmin) needAdmin('Machine-wide (HKLM) startup entries require running DGC_RigPulse as Administrator.');
    item.enabled = enabled;
    return item;
  }
  function switchTask(value: Body, enabled: boolean) {
    needAdmin('Enabling or disabling scheduled tasks requires Administrator privileges.');
    const task = findTask(value);
    Object.assign(task, { enabled, state: enabled ? 'Ready' : 'Disabled' });
    return task;
  }
  function switchService(value: Body, startType: unknown) {
    needAdmin('Changing Windows service startup modes requires Administrator privileges.');
    if (startType !== 'Automatic' && startType !== 'Manual' && startType !== 'Disabled') throw new Refusal('Unknown startup mode.');
    const service = findService(value);
    service.startType = startType;
    return service;
  }

  // ------------------------------------------------------------ security

  const { snapshot: firewall } = pc.firewall;
  function sortFirewall() {
    const order = { high: 0, review: 1, safe: 2 };
    firewall.rules.sort(
      (a, b) =>
        Number(a.isSystemRule) - Number(b.isSystemRule) || Number(b.enabled) - Number(a.enabled) || order[a.risk] - order[b.risk] ||
        a.appName.localeCompare(b.appName) || a.displayName.localeCompare(b.displayName)
    );
    const user = firewall.rules.filter((r) => !r.isSystemRule);
    firewall.summary = {
      ...firewall.summary,
      enabledUserRules: user.filter((r) => r.enabled).length,
      publicUserRules: user.filter((r) => r.enabled && r.allowsPublic).length,
    };
  }
  function switchRule(name: unknown, enabled: boolean): FirewallAppRuleItem {
    needAdmin('Turning firewall rules on or off requires running DGC_RigPulse as Administrator.');
    const rule = need(firewall.rules.find((r) => r.name === name), 'That firewall rule is no longer there.');
    if (rule.isSystemRule) throw new Refusal('Windows needs this rule, so it can’t be changed here.', 403);
    Object.assign(rule, { enabled }, pc.firewall[enabled ? 'on' : 'off'][rule.name]);
    sortFirewall();
    return rule;
  }

  const { exclusions } = pc;
  const removedExclusions = new Map<string, DefenderExclusionItem>();
  function countExclusions() {
    const list = exclusions.exclusions;
    const count = (type: string) => list.filter((e) => e.type === type).length;
    exclusions.summary = {
      totalCount: list.length,
      highRiskCount: list.filter((e) => e.risk === 'high').length,
      reviewCount: list.filter((e) => e.risk === 'review').length,
      pathCount: count('path'), extensionCount: count('extension'), processCount: count('process'), ipCount: count('ip'),
    };
  }

  let defender: DefenderActionStatus = {
    ok: true, running: false, action: null, label: null, startedAt: null, finishedAt: null, outcome: 'idle', summary: null, exitCode: null, outputLines: [],
  };
  async function runDefender(action: 'quick-scan' | 'update-definitions') {
    const isScan = action === 'quick-scan';
    const label = isScan ? 'Windows Defender Quick Scan' : 'Virus Definition Update';
    defender = { ...defender, running: true, action, label, startedAt: nowIso(), finishedAt: null, outcome: 'running', summary: null, exitCode: null, outputLines: [] };
    const finished = await runJob(
      'defender', isScan ? 'Scanning for viruses' : 'Updating the virus list', isScan ? 13_000 : 8000,
      isScan ? 'The scan ends early. Nothing it has found so far is lost.' : 'The virus list stays as it is.'
    );
    const { status, summary } = pc.threats;
    const found = isScan && summary.activeCount > 0;
    if (finished && isScan) Object.assign(status, { quickScanEndTime: nowIso(), quickScanAgeDays: 0 });
    if (finished && !isScan) Object.assign(status, { signatureLastUpdated: nowIso(), signatureAgeDays: 0, signatureVersion: '1.443.538.0' });
    const meta = pc.security.checks.find((c) => c.id === 'antivirus')?.meta;
    if (meta) Object.assign(meta, { quickScanAgeDays: status.quickScanAgeDays, signatureAgeDays: status.signatureAgeDays, signatureLastUpdated: status.signatureLastUpdated });
    defender = {
      ...defender, running: false, finishedAt: nowIso(), exitCode: finished ? (found ? 2 : 0) : null,
      outcome: !finished ? 'stopped' : found ? 'needs-attention' : 'clean',
      summary: !finished
        ? `${label} was stopped before it finished.`
        : found
          ? 'Quick Scan needs your attention. Windows Defender found something it could not fully remove, or the scan ran into a problem. Open Windows Security to see what to do next.'
          : isScan ? 'Quick Scan finished. No threats found.' : 'Virus definitions are up to date.',
      outputLines: finished ? (isScan ? ['Scan starting...', 'Scan finished.', `Scanning the system ${found ? 'found threats' : 'found no threats'}.`] : ['Signature update started . . .', 'Signature update finished.']) : [],
    };
  }

  // ------------------------------------------------------------ undo

  const settingOf = ({ action, target }: AuditEntry) => `${/tweak$/.test(action) ? 'tweak' : action === 'set-power-plan' ? 'plan' : `${action}:`}${action === 'set-power-plan' ? '' : target}`;

  function putBack({ action, before, target }: AuditEntry) {
    const value = (before ?? {}) as Body;
    switch (action) {
      case 'apply-tweak':
      case 'reset-tweak': {
        const tweak = need(pc.tweaks.find((t) => t.id === value.tweakId), 'Unknown tweak.');
        if (tweak.requiresAdmin) needAdmin(`"${tweak.title}" requires running DGC_RigPulse as Administrator.`);
        const companions = (value.companions as Array<{ value: number | null }> | undefined) ?? [];
        Object.assign(tweak, { exists: value.exists, currentValue: value.value, companions: companions.map((c) => c.value) });
        break;
      }
      case 'set-power-plan': {
        const plan = need(pc.plans.find((p) => p.guid === value.guid), 'That power plan is not on this PC.');
        pc.plans.forEach((p) => (p.active = p === plan));
        break;
      }
      case 'unlock-ultimate-power': {
        const plan = pc.plans.find((p) => p.guid === ULTIMATE.guid);
        if (plan?.active) pc.plans.forEach((p) => (p.active = p.guid === BALANCED_GUID));
        pc.plans = pc.plans.filter((p) => p !== plan);
        break;
      }
      case 'toggle-startup':
        switchStartup(value, Boolean(value.enabled));
        break;
      case 'toggle-scheduled-task':
        switchTask(value, Boolean(value.enabled));
        break;
      case 'set-service-startup':
        switchService(value, value.startType);
        break;
      case 'toggle-firewall-rule':
        switchRule(value.name, Boolean(value.enabled));
        break;
      case 'remove-defender-exclusion': {
        needAdmin('Changing Windows Defender exclusions requires running DGC_RigPulse as Administrator.');
        const item = removedExclusions.get(target) ?? {
          id: target, type: value.type as DefenderExclusionItem['type'], value: text(value.value), risk: 'review', riskLabel: 'Review',
          reason: 'Specific folder or file excluded from scanning — keep only if you recognize and trust it.',
        };
        exclusions.exclusions.push(item);
        countExclusions();
        break;
      }
      default:
        throw new Refusal('This action can’t be undone.');
    }
  }

  function revert(id: unknown, force: boolean) {
    const entry = need(pc.history.find((e) => e.id === id), 'That entry is no longer in the history.');
    if (!entry.reversible) throw new Refusal('This action can’t be undone.');
    if (entry.status === 'reverted') throw new Refusal('This action was already undone.', 409);
    const newer = pc.history
      .slice(0, pc.history.indexOf(entry))
      .filter((e) => e.reversible && e.status !== 'reverted' && settingOf(e) === settingOf(entry));
    if (newer.length > 0 && !force) {
      throw new Refusal(
        `This setting was changed again later: ${newer[0].summary}. Undoing this one puts it back to how it was before ${newer.length === 1 ? 'both changes' : 'all of these changes'}.`,
        409,
        { needsConfirm: true, newerCount: newer.length }
      );
    }
    putBack(entry);
    for (const e of [entry, ...newer]) Object.assign(e, { status: 'reverted', revertedAt: nowIso() });
    return { ok: true, revertedId: entry.id, alsoRevertedIds: newer.map((e) => e.id) };
  }

  let undoAllProgress: { done: number; total: number } | null = null;
  async function revertAll() {
    if (undoAllProgress) throw new Refusal('A batch rollback is already in progress.', 409);
    const open = pc.history.filter((e) => e.reversible && e.status !== 'reverted');
    const todo = open.filter((e) => e.category !== 'security');
    undoAllProgress = { done: 0, total: todo.length };
    const revertedIds: string[] = [];
    const failures: Array<{ id: string; summary: string; error: string }> = [];
    const step = todo.length > 0 ? between(8000, 11_000) / todo.length : 0;
    const job = runJob('undo-all', 'Undoing your changes', step * todo.length + 200);
    for (const entry of todo) {
      await wait(step);
      try {
        revert(entry.id, true);
        revertedIds.push(entry.id);
      } catch (err) {
        failures.push({ id: entry.id, summary: entry.summary, error: (err as Error).message });
      }
      undoAllProgress.done += 1;
    }
    await job;
    undoAllProgress = null;
    return {
      ok: true, totalAttempted: todo.length, revertedCount: revertedIds.length, failedCount: failures.length,
      skippedSecurityCount: open.length - todo.length, leftAloneCount: 0, revertedIds, failures,
    };
  }

  // ------------------------------------------------------------ cleaning

  const isLocked = (target: { requiresAdmin: boolean; blockedReason?: string | null }) => Boolean(target.blockedReason) || (target.requiresAdmin && !isAdmin);

  async function clean(ids: string[]) {
    if (ids.length === 0) throw new Refusal('Choose at least one thing to clean.');
    if (isRunning('clean')) throw new Refusal('Cleaning is already running.', 409);
    await runJob('clean', 'Cleaning up files', between(2600, 3800));
    const outcomes = ids.map((id) => {
      const target = need(pc.cleaner.find((t) => t.id === id), `Unknown cleaner target "${id}".`);
      const base = { id, name: target.name, bytesFreed: 0, filesDeleted: 0, skipped: 0, accessDeniedCount: 0 };
      if (isLocked(target)) return { ...base, ok: false, error: target.blockedReason ?? 'Requires Administrator privileges.' };
      const { bytes, files } = target;
      const skipped = id === 'recycle-bin' ? 0 : Math.min(files, Math.floor(random() * 9));
      Object.assign(target, { bytes: 0, files: skipped });
      pc.disks[0].freeBytes += bytes;
      return { ...base, ok: true, bytesFreed: bytes, filesDeleted: files - skipped, skipped };
    });
    const sum = (key: 'bytesFreed' | 'filesDeleted' | 'skipped') => outcomes.reduce((total, o) => total + o[key], 0);
    const freed = sum('bytesFreed');
    record({
      category: 'cleaner', action: 'clean-caches', target: outcomes.map((o) => o.name).join(', '),
      summary: `Cleaned ${outcomes.length} target(s): freed ${(freed / MB).toFixed(1)} MB (${sum('filesDeleted')} files, ${sum('skipped')} locked/skipped)`,
      after: { totalBytesFreed: freed, totalFilesDeleted: sum('filesDeleted'), totalSkipped: sum('skipped'), totalAccessDenied: 0 },
    });
    return { ok: true, totalBytesFreed: freed, totalFilesDeleted: sum('filesDeleted'), totalSkipped: sum('skipped'), totalAccessDenied: 0, outcomes };
  }

  // ------------------------------------------------------------ running apps

  let { apps } = pc;
  function findProgram(body: Body) {
    const app = apps.find((a) => a.programs.some((p) => p.pid === body.pid));
    const program = app?.programs.find((p) => p.pid === body.pid);
    if (!app || !program || (body.expectedName && program.name !== body.expectedName)) {
      throw new Refusal('That program is no longer running.', 404);
    }
    return { app, program };
  }
  function endProgram(body: Body) {
    const { app, program } = findProgram(body);
    if (!app.canClose) throw new Refusal('Windows or RigPulse needs this program, so it can’t be ended here.', 403);
    const left = app.programs.filter((p) => p !== program);
    // The programs that it started end together with it
    const ends = program.isMain && !left.some((p) => p.isMain);
    const memoryBytes = ends ? 0 : app.memoryBytes - program.memoryBytes;
    apps = ends ? apps.filter((a) => a !== app) : apps.map((a) => (a === app ? { ...app, programs: left, memoryBytes, programCount: app.programCount - 1 } : a));
    const gone = new Set(ends ? app.programs.map((p) => p.pid) : [program.pid]);
    const { sockets } = pc;
    sockets.sockets = sockets.sockets.filter((s) => !gone.has(s.pid));
    record({ category: 'process', action: 'terminate', target: `${program.name} (PID ${program.pid})`, summary: `Terminated process ${program.name} (PID ${program.pid})` });
    return { ok: true, pid: program.pid, name: program.name };
  }
  function describeSockets() {
    const list = pc.sockets.sockets;
    const count = (test: (s: (typeof list)[number]) => boolean) => list.filter(test).length;
    return {
      ...pc.sockets,
      scannedAt: nowIso(),
      summary: {
        totalSockets: list.length,
        listeningCount: count((s) => s.state === 'Listen'),
        establishedCount: count((s) => s.state === 'Established'),
        udpCount: count((s) => s.protocol === 'UDP'),
        externalCount: count((s) => s.scope === 'external'),
        wildcardListeningCount: count((s) => s.scope === 'wildcard'),
        wildcardTcpListeningCount: count((s) => s.scope === 'wildcard' && s.protocol === 'TCP'),
        uniqueProcesses: new Set(list.map((s) => s.pid)).size,
      },
    };
  }

  // ------------------------------------------------------------ the slow check

  let skipSlow: (() => void) | null = null;
  async function slowCheck(signal?: AbortSignal | null) {
    const inner = new AbortController();
    const onAbort = () => inner.abort(signal?.reason);
    signal?.addEventListener('abort', onAbort, { once: true });
    let skipped = false;
    try {
      await Promise.race([
        wait(SLOW_CHECK_MS, inner.signal).catch((err) => { if (!skipped) throw err; }),
        new Promise<void>((resolve) => {
          skipSlow = () => { skipped = true; inner.abort(); resolve(); };
        }),
      ]);
    } finally {
      skipSlow = null;
      signal?.removeEventListener('abort', onAbort);
      inner.abort();
    }
    signal?.throwIfAborted();
    const pids = new Set(apps.flatMap((a) => a.programs.map((p) => p.pid)));
    const usedPct = latest?.memory.usedPct ?? 0;
    const result: SlowCheckResult = structuredClone(pc.slowCheck);
    const solved = (finding: SlowCheckResult['findings'][number]) =>
      finding.actions.some((a) => a.kind === 'end-task' && !pids.has(a.pid)) || (finding.area === 'memory' && usedPct < 80);
    for (const { area } of result.findings.filter(solved)) {
      const checked = result.areas.find((a) => a.id === area);
      if (checked) {
        checked.level = 'ok';
        if (area === 'memory' && latest) checked.value = `${(latest.memory.freeBytes / 1024 ** 3).toFixed(1)} GB free`;
        else if (area === 'drives') checked.value = 'Quiet';
        else if (area === 'processor' || area === 'apps') checked.value = 'Quiet';
      }
    }
    result.findings = result.findings.filter((finding) => !solved(finding));
    const space = result.areas.find(({ id }) => id === 'space');
    if (space) space.value = `${Math.round(pc.disks[0].freeBytes / 1024 ** 3)} GB on C:`;
    if (result.findings.every(({ level }) => level === 'low')) {
      const { state, title, detail } = fixtureFine;
      Object.assign(result, { state, title, detail: result.findings.length > 0 ? null : detail });
    }
    return { ok: true, ...result, checkedAt: nowIso() };
  }
  const fixtureFine = fixtures.pcs.healthy.slowCheck;

  /** While the check watches, the live readings show the busy drive that it is going to report. */
  function busyDrive(): DriveWork | null {
    const pids = new Set(apps.flatMap((a) => a.programs.map((p) => p.pid)));
    const isBusy = pc.slowCheck.findings.some(({ area, actions }) => area === 'drives' && actions.some((a) => a.kind === 'end-task' && pids.has(a.pid)));
    return skipSlow && isBusy ? { disk: 54 * 1024 ** 2, diskBusy: 64 } : null;
  }

  // ------------------------------------------------------------ diagnostics

  const lastResults: Record<string, IntegrityRunResult> = {};
  let integrityJob: { actionId: string; startedAt: string } | null = null;
  let { rebootPending } = pc;
  const OUTPUT: Record<string, [IntegrityRunResult['health'], string, string]> = {
    'dism-check': ['healthy', 'Component store is healthy — no corruption detected.', 'Deployment Image Servicing and Management tool\n\nNo component store corruption detected.\nThe operation completed successfully.'],
    'dism-scan': ['healthy', 'Component store is healthy — no corruption detected.', 'Deployment Image Servicing and Management tool\n\n[==========================100.0%==========================]\nNo component store corruption detected.\nThe operation completed successfully.'],
    'sfc-verify': ['healthy', 'Windows Resource Protection found no integrity violations.', 'Beginning verification phase of system scan.\nVerification 100% complete.\n\nWindows Resource Protection did not find any integrity violations.'],
    'dism-restore': ['repaired', 'DISM component store restore completed successfully.', 'Deployment Image Servicing and Management tool\n\n[==========================100.0%==========================]\nThe restore operation completed successfully.\nThe operation completed successfully.'],
    'sfc-scan': ['healthy', 'Windows Resource Protection found no integrity violations.', 'Beginning system scan. This process will take some time.\nVerification 100% complete.\n\nWindows Resource Protection did not find any integrity violations.'],
  };
  if (storageKind(scenario) === 'trouble') {
    OUTPUT['sfc-verify'] = ['repairable', 'SFC detected protected system file integrity violations — run SFC Scan & Repair.', 'Beginning verification phase of system scan.\nVerification 100% complete.\n\nWindows Resource Protection found integrity violations. For online repairs, details are included in the CBS log file.'];
    OUTPUT['sfc-scan'] = ['repaired', 'SFC found and successfully repaired corrupted Windows system files.', 'Beginning system scan. This process will take some time.\nVerification 100% complete.\n\nWindows Resource Protection found corrupt files and successfully repaired them.'];
  }

  async function runIntegrity(actionId: string) {
    const action = need(fixtures.integrityActions.find((a) => a.id === actionId), 'Unknown check.');
    if (action.requiresAdmin) needAdmin(`"${action.title}" requires running DGC_RigPulse as Administrator.`);
    if (integrityJob) throw new Refusal('Another check of the Windows files is still running.', 409);
    integrityJob = { actionId, startedAt: nowIso() };
    const began = Date.now();
    const finished = await runJob(
      'integrity', action.runningTitle, actionId === 'dism-check' ? 8000 : between(11_000, 15_000),
      action.mode === 'repair' ? 'The repair stays unfinished. Run it again later to complete it.' : 'Nothing on your PC was changed.'
    );
    integrityJob = null;
    const [health, summary, output] = finished ? OUTPUT[actionId] : (['stopped', 'Stopped before it finished.', ''] as const);
    const result: IntegrityRunResult = {
      actionId, title: action.title, mode: action.mode, ranAt: nowIso(), durationMs: Date.now() - began, exitCode: finished ? 0 : -1, health, summary, output,
    };
    lastResults[actionId] = result;
    if (actionId === 'sfc-scan' && finished) delete lastResults['sfc-verify'];
    record({
      category: 'diagnostics', action: actionId, target: action.commandPreview, summary: `${action.title}: ${summary}`,
      after: { health, exitCode: result.exitCode, durationMs: result.durationMs }, details: output || null, status: finished ? 'applied' : 'failed',
    });
    return { ok: true, result };
  }

  function probeNetwork() {
    const isBad = storageKind(scenario) === 'trouble';
    const base = isBad ? 38 : scenario === 'healthy' ? 17 : 11;
    const target = (id: string, label: string, host: string, kind: 'lan' | 'internet', ms: number, lost = 0): NetworkPingTarget => {
      const times = Array.from({ length: 6 - lost }, () => Math.max(1, Math.round(ms * (0.85 + random() * (isBad ? 1.1 : 0.35)))));
      const avgMs = Math.round(times.reduce((a, b) => a + b, 0) / times.length);
      const jitterMs = Math.round(times.slice(1).reduce((sum, t, i) => sum + Math.abs(t - times[i]), 0) / Math.max(1, times.length - 1));
      return { id, label, host, kind, sent: 6, received: times.length, lossPct: Math.round((lost / 6) * 100), minMs: Math.min(...times), avgMs, maxMs: Math.max(...times), jitterMs, status: lost > 0 || avgMs > 120 || jitterMs > 30 ? 'degraded' : 'good' };
    };
    const pingTargets = [
      target('gateway', 'Router', pc.network.adapters[0].gateway ?? '192.168.1.1', 'lan', scenario === 'healthy' ? 3 : 1),
      target('cloudflare', 'Cloudflare DNS', '1.1.1.1', 'internet', base),
      target('google', 'Google DNS', '8.8.8.8', 'internet', base + 4, isBad ? 1 : 0),
      target('quad9', 'Quad9 DNS', '9.9.9.9', 'internet', base + 6),
    ];
    const dnsResults = [
      ['www.microsoft.com', '23.59.250.88'], ['www.google.com', '142.250.187.206'], ['github.com', '140.82.121.4'], ['www.cloudflare.com', '104.16.123.96'],
    ].map(([domain, resolvedAddress], i) => ({
      domain, ok: true, latencyMs: Math.round((isBad ? 64 : 13) * (0.6 + random() * 1.2)), resolvedAddress, recordCount: 1 + ((i * 3) % 4), error: null,
    }));
    const internet = pingTargets.slice(1).map((t) => t.avgMs ?? 0);
    const mean = (list: number[]) => Math.round(list.reduce((a, b) => a + b, 0) / list.length);
    return {
      ok: true, pingError: null, probedAt: nowIso(), pingTargets, dnsResults,
      summary: { gatewayMs: pingTargets[0].avgMs, avgInternetMs: mean(internet), avgDnsMs: mean(dnsResults.map((d) => d.latencyMs)), dnsOkCount: dnsResults.length, dnsTotalCount: dnsResults.length },
    };
  }

  // ------------------------------------------------------------ apps and drivers

  let wingetJob: { action: string; packageId: string; startedAt: string } | null = null;
  async function runWinget(action: 'upgrade' | 'install' | 'uninstall', packageId: string) {
    const item = need(pc.winget.find((w) => w.id === packageId), `"${packageId}" is not in the list of updates.`);
    if (wingetJob) throw new Refusal('Another app is still being updated.', 409);
    wingetJob = { action, packageId, startedAt: nowIso() };
    const [title, verb, note] = {
      upgrade: ['Updating', 'upgrade', `Upgraded package "${packageId}" via official Winget repository`],
      install: ['Installing', 'install', `Installed latest "${packageId}" via official Winget repository`],
      uninstall: ['Uninstalling', 'uninstall', `Uninstalled package "${packageId}" via Winget`],
    }[action];
    const finished = await runJob('winget', `${title} ${packageId}`, between(8000, 13_000), 'The app may be left half installed. Run the update again to repair it.');
    wingetJob = null;
    if (!finished) {
      record({ category: 'drivers', action: `winget-${action}`, target: packageId, summary: `Attempted Winget ${verb} for "${packageId}" (stopped before it finished)`, status: 'failed' });
      throw new Refusal(`Stopped before "${packageId}" was finished.`, 409);
    }
    pc.winget = pc.winget.filter((w) => w !== item);
    const output = action === 'uninstall'
      ? `Found ${item.name} [${packageId}]\nStarting package uninstall...\nSuccessfully uninstalled`
      : `Found ${item.name} [${packageId}] Version ${item.availableVersion}\nSuccessfully verified installer hash\nStarting package install...\nSuccessfully installed`;
    record({ category: 'drivers', action: `winget-${action}`, target: packageId, summary: note, details: output });
    return { ok: true, packageId, exitCode: 0, error: null, output };
  }

  async function backupDrivers() {
    needAdmin('Exporting installed third-party drivers via pnputil requires Administrator privileges.');
    if (isRunning('driver-backup')) throw new Refusal('A driver backup is already running.', 409);
    const finished = await runJob('driver-backup', 'Backing up drivers', between(9000, 13_000), 'The unfinished backup will be deleted. Your drivers stay as they are.');
    if (!finished) throw new Refusal('The driver backup was stopped before it finished.', 409);
    const count = pc.drivers.drivers.filter((d) => !d.isMicrosoftInbox).length;
    const backupDir = `C:\\ProgramData\\DGC_RigPulse\\driver-backups\\drivers-${nowIso().slice(0, 19).replace(/:/g, '-')}-7c21e0`;
    record({ category: 'drivers', action: 'backup-drivers', target: backupDir, summary: `Exported ${count} third-party driver packages to ${backupDir}`, after: { backupDir, count, exitCode: 0 } });
    return { ok: true, backupDir, count, output: `Exporting driver packages...\nTotal driver packages: ${count}\nExported driver packages: ${count}` };
  }

  // ------------------------------------------------------------ report and app updates

  function makeReport(format: 'markdown' | 'json', redacted: boolean) {
    const generatedAt = nowIso();
    const { profile } = pc;
    const report = {
      system: { generatedAt, appVersion: __APP_VERSION__, redacted, hostname: redacted ? '[hidden]' : profile.hostname, osCaption: profile.osCaption, osBuild: profile.osBuild, isAdmin },
      hardware: { cpu: pc.hardware.cpu, gpus: pc.hardware.gpus, memory: pc.hardware.memory, storage: pc.hardware.storage },
      drives: pc.disks,
      drivers: { summary: pc.drivers.summary, problems: pc.drivers.problems },
      audit: { totalEntries: pc.history.length, revertibleEntries: pc.history.filter((e) => e.reversible && e.status !== 'reverted').length, recentEntries: pc.history.slice(0, 10).map(({ timestamp, summary }) => ({ timestamp, summary })) },
    };
    const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(0)} GB`;
    const { system: s, hardware: hw } = report;
    const content = format === 'json' ? `${JSON.stringify(report, null, 2)}\n` : [
      '# DGC_RigPulse System Health Report', '',
      `- **Generated:** ${s.generatedAt}`, `- **DGC_RigPulse Version:** v${s.appVersion}`,
      `- **Privacy Redaction:** ${redacted ? 'Enabled (PC name, username, device and folder names, and network addresses hidden)' : 'Off'}`,
      `- **Host:** ${s.hostname}`, `- **OS:** ${s.osCaption} (Build ${s.osBuild})`, `- **Privilege Mode:** ${isAdmin ? 'Administrator' : 'Standard User'}`, '',
      '## Hardware & Firmware', `- **CPU:** ${hw.cpu.name} (${hw.cpu.cores}C / ${hw.cpu.threads}T)`,
      ...hw.gpus.map((g) => `- **GPU:** ${g.name}`), `- **Memory:** ${gb(hw.memory.totalInstalledBytes)}`,
      ...hw.storage.map((d) => `- **Drive:** ${d.model} (${d.healthStatus})`), '',
      '## Free Space', ...pc.disks.map((d) => `- **${d.drive}** ${gb(d.freeBytes)} of ${gb(d.totalBytes)} free`), '',
      '## Drivers', `- ${pc.drivers.summary.total} drivers, ${pc.drivers.problems.length} with a problem`, '',
      '## Recent Changes', ...report.audit.recentEntries.map((e) => `- ${e.timestamp}: ${e.summary}`), '',
    ].join('\n');
    return {
      ok: true, format, redacted, generatedAt, content,
      filename: `DGC_RigPulse-HealthReport-${generatedAt.slice(0, 10)}${redacted ? '-sanitized' : ''}.${format === 'json' ? 'json' : 'md'}`,
      contentType: format === 'json' ? 'application/json; charset=utf-8' : 'text/markdown; charset=utf-8',
    };
  }

  const repo = 'dg8-cyber/DGC_RigPulse';
  const isOutdated = storageKind(scenario) === 'trouble';
  const updater: UpdaterStatus = {
    ok: true, currentVersion: __APP_VERSION__, repo, installMode: 'installed', autoCheckUpdates: true,
    lastCheckedAt: new Date(startedAt - 5 * 3_600_000).toISOString(),
    state: isOutdated ? 'update-available' : 'up-to-date', updateAvailable: isOutdated,
    latestVersion: isOutdated ? '1.7.0' : __APP_VERSION__, releaseName: isOutdated ? 'v1.7.0' : `v${__APP_VERSION__}`,
    releaseUrl: `https://github.com/${repo}/releases`, publishedAt: new Date(startedAt - 3 * 86_400_000).toISOString(),
    releaseNotes: isOutdated ? '- Faster checks\n- Clearer words on the security screen\n- Fixes' : '- Faster scanners\n- Stability fixes',
    canAutoInstall: isOutdated, hasChecksums: true, assetName: `DGC_RigPulse-v${isOutdated ? '1.7.0' : __APP_VERSION__}-win-x64-Setup.exe`, assetSize: 41 * MB,
    installState: { phase: 'idle', targetVersion: null, progressPct: 0, bytesDownloaded: 0, totalBytes: 0, message: null, error: null },
    message: isOutdated ? 'DGC_RigPulse v1.7.0 is available.' : `DGC_RigPulse v${__APP_VERSION__} is up to date.`,
  };
  async function installUpdate() {
    if (!updater.updateAvailable) throw new Refusal('There is no newer version to install.');
    const state = updater.installState;
    const totalBytes = updater.assetSize;
    Object.assign(state, { phase: 'downloading', targetVersion: updater.latestVersion, totalBytes, message: 'Downloading the update...', error: null });
    for (let pct = 0; pct <= 100; pct += 5) {
      Object.assign(state, { progressPct: pct, bytesDownloaded: Math.round((totalBytes * pct) / 100) });
      await wait(300);
    }
    Object.assign(state, { phase: 'verifying', message: 'Checking the download...' });
    await wait(1500);
    // A page can't restart as another version, so the pretend update ends here and says so
    Object.assign(state, { phase: 'error', message: null, error: 'This is a pretend PC, so there is nothing to install. The download and the check went well.' });
  }

  // ------------------------------------------------------------ the requests

  const scanned = <T extends object>(value: T) => ({ ...value, ok: true, scannedAt: nowIso() });
  const route = (min: number, max: number, handle: Handler, isCheck = false) => ({ min, max, handle, isCheck });

  const GET: Record<string, ReturnType<typeof route>> = {
    '/api/session': route(5, 15, () => ({ ok: true, token: 'd0'.repeat(32) })),
    '/api/session/check': route(5, 15, () => ({ ok: true })),
    '/api/profile': route(60, 140, () => ({ ok: true, profile: pc.profile, account: { status: 'same', personalFeaturesAvailable: true, title: null, lines: [], reason: null } })),
    '/api/telemetry/snapshot': route(60, 160, () => ({ ok: true, snapshot: read() })),
    '/api/security/checkup': route(500, 900, () => scanned(pc.security), true),
    '/api/cleaner/scan': route(500, 1000, () => scanned({ targets: pc.cleaner, totalReclaimableBytes: pc.cleaner.filter((t) => !isLocked(t)).reduce((sum, t) => sum + t.bytes, 0) }), true),
    '/api/drivers/inventory': route(600, 1100, () => scanned(pc.drivers), true),
    '/api/diagnostics/reliability': route(400, 800, ({ query }) => scanned(pc.crashes[query.get('days') ?? '7'] ?? pc.crashes['7']), true),
    '/api/hardware': route(350, 700, () => ({ ok: true, hardware: { ...pc.hardware, scannedAt: nowIso() } }), true),
    '/api/storage/overview': route(200, 500, () => storage.overview()),
    '/api/storage/analyze': route(700, 1500, ({ query }) => need(storage.analyze(query.get('path') ?? '') ?? undefined, 'That folder could not be opened. It may have been moved or deleted.')),
    '/api/optimizer/power-plans': route(120, 300, () => {
      const hasUltimatePerformance = pc.plans.some((p) => p.guid === ULTIMATE.guid);
      return { ok: true, plans: pc.plans, hasUltimatePerformance, supportsUltimateUnlock: !hasUltimatePerformance && !hasBattery, osInfo: pc.osInfo };
    }),
    '/api/optimizer/tweaks': route(150, 400, () => ({ ok: true, isAdmin, osInfo: pc.osInfo, tweaks: pc.tweaks.map(describeTweak) })),
    '/api/optimizer/presets': route(150, 400, ({ query }) => ({ ok: true, isAdmin, osInfo: pc.osInfo, presets: allPresets().map((p) => describePreset(p, query.get('hasBattery') === '1')) })),
    '/api/optimizer/startup': route(250, 600, () => ({ ok: true, items: pc.startup, storeAppsRead: true })),
    '/api/optimizer/tasks': route(400, 900, () => scanned({ isAdmin, tasks: pc.tasks })),
    '/api/optimizer/services': route(300, 700, () => scanned({ isAdmin, services: pc.services })),
    '/api/security/threats': route(350, 800, () => scanned(pc.threats)),
    '/api/security/defender/scan-status': route(20, 60, () => defender),
    '/api/security/firewall-rules': route(600, 1200, () => scanned(firewall)),
    '/api/security/exclusions': route(300, 600, () => scanned(exclusions)),
    '/api/security/privacy': route(250, 600, () => scanned(pc.privacy)),
    '/api/diagnostics/integrity': route(200, 450, () => ({
      ok: true, isAdmin, osInfo: pc.osInfo, runningJob: integrityJob,
      pendingReboot: { rebootPending, cbsPending: false, windowsUpdatePending: rebootPending, pendingFileRenames: false },
      actions: fixtures.integrityActions.map(({ runningTitle: _title, ...action }) => ({ ...action, lastResult: lastResults[action.id] ?? null })),
    })),
    '/api/diagnostics/network': route(300, 700, () => scanned(pc.network)),
    '/api/diagnostics/sockets': route(300, 700, describeSockets),
    '/api/diagnostics/slow-check': route(0, 0, ({ signal }) => slowCheck(signal)),
    '/api/drivers/windows-updates': route(2200, 3600, () => scanned({ updates: pc.windowsUpdates })),
    '/api/drivers/winget': route(1400, 2400, () => scanned({ wingetAvailable: true, upgrades: pc.winget, unreadableCount: 0, runningJob: wingetJob })),
    '/api/drivers/winget/status': route(20, 60, () => ({ ok: true, runningJob: wingetJob })),
    '/api/safety/audit': route(60, 160, () => ({ ok: true, entries: pc.history, dataDir: 'C:\\Users\\Alex\\AppData\\Local\\DGC_RigPulse', undoAllProgress })),
    '/api/updater/status': route(40, 100, () => updater),
    '/api/updater/last-result': route(20, 60, () => ({ ok: true, result: null })),
  };

  const POST: Record<string, ReturnType<typeof route>> = {
    '/api/processes/terminate': route(250, 600, ({ body }) => {
      const answer = endProgram(body);
      send('apps', apps);
      return answer;
    }),
    '/api/processes/priority': route(150, 350, ({ body }) => {
      const { app, program } = findProgram(body);
      if (!app.canClose) throw new Refusal('Windows or RigPulse needs this program, so its priority can’t be changed here.', 403);
      const from = program.priority;
      const priority = text(body.priority);
      apps = apps.map((a) => (a === app ? { ...app, programs: app.programs.map((p) => (p === program ? { ...p, priority } : p)) } : a));
      record({ category: 'process', action: 'set-priority', target: `${program.name} (PID ${program.pid})`, summary: `Changed ${program.name} priority from ${from} to ${priority}`, before: { pid: program.pid, priority: from }, after: { pid: program.pid, priority } });
      return { ok: true, pid: program.pid, name: program.name, priority };
    }),
    '/api/cleaner/clean': route(0, 0, ({ body }) => clean(Array.isArray(body.targetIds) ? body.targetIds.map(text) : [])),
    '/api/storage/open-explorer': route(80, 200, ({ body }) => ({ ok: true, openedPath: text(body.path) })),
    '/api/optimizer/power-plans': route(200, 450, ({ body }) => {
      const plan = setPlan(text(body.guid));
      return { ok: true, guid: plan.guid, name: plan.name };
    }),
    '/api/optimizer/power-plans/unlock-ultimate': route(400, 800, () => {
      if (!pc.plans.some((p) => p.guid === ULTIMATE.guid)) {
        pc.plans.push({ ...ULTIMATE, active: false });
        record({ category: 'power', action: 'unlock-ultimate-power', target: ULTIMATE.guid, summary: 'Unlocked hidden "Ultimate Performance" power plan', reversible: true, before: { exists: false }, after: { ...ULTIMATE } });
      }
      return { ok: true, message: 'The "Ultimate Performance" power plan is now in the list.' };
    }),
    '/api/optimizer/tweaks': route(250, 600, ({ body }) => {
      const tweak = setTweak(text(body.id), body.mode !== 'default');
      if (tweak.rebootRequired) rebootPending = true;
      return { ok: true, tweakId: tweak.id, value: tweak.currentValue, rebootRequired: tweak.rebootRequired };
    }),
    '/api/optimizer/presets/apply': route(0, 0, async ({ body }) => {
      const preset = need(allPresets().find((p) => p.id === body.presetId), `Unknown optimizer preset "${text(body.presetId)}".`);
      if (isRunning('preset')) throw new Refusal('An optimizer preset is already being applied.', 409);
      await runJob('preset', 'Applying a profile', between(1800, 3000));
      const { changes, alreadyOptimized, skipped, newPlan } = planPreset(preset, Boolean(body.hasBattery));
      changes.forEach(({ id }) => setTweak(id, true));
      if (newPlan) setPlan(newPlan.guid);
      return {
        ok: true, presetId: preset.id, presetTitle: preset.title, applied: changes.map(({ id, title }) => ({ id, title })), alreadyOptimized, skipped,
        failed: [], powerPlanSwitched: newPlan?.name ?? null, rebootRequired: changes.some((c) => c.rebootRequired),
      };
    }),
    '/api/optimizer/presets/custom': route(120, 300, ({ body }) => saveCustomPreset(body)),
    '/api/optimizer/presets/custom/import': route(120, 300, ({ body }) => saveCustomPreset((body.profile as Body) ?? body)),
    '/api/optimizer/presets/custom/delete': route(100, 250, ({ body }) => {
      const at = customPresets.findIndex((p) => p.id === body.id);
      if (at < 0) throw new Refusal('That profile no longer exists.', 404);
      const [{ id }] = customPresets.splice(at, 1);
      return { ok: true, deletedId: id };
    }),
    '/api/optimizer/startup/toggle': route(200, 450, ({ body }) => {
      const { scope, runKey, name, enabled: was } = findStartup(body);
      const enabled = Boolean(body.enabled);
      const { displayName } = switchStartup(body, enabled);
      record({ category: 'startup', action: 'toggle-startup', target: `${scope}\\${runKey}\\${name}`, summary: `${enabled ? 'Enabled' : 'Disabled'} startup item "${displayName}" (${scope})`, reversible: true, before: { scope, runKey, name, enabled: was }, after: { scope, runKey, name, enabled } });
      return { ok: true, enabled };
    }),
    '/api/optimizer/tasks/toggle': route(300, 650, ({ body }) => {
      needAdmin('Enabling or disabling scheduled tasks requires Administrator privileges.');
      const { taskPath, taskName, enabled: was } = findTask(body);
      const enabled = Boolean(body.enabled);
      switchTask(body, enabled);
      record({ category: 'task', action: 'toggle-scheduled-task', target: `${taskPath}${taskName}`, summary: `${enabled ? 'Enabled' : 'Disabled'} scheduled task "${taskName}" (${taskPath})`, reversible: true, before: { taskPath, taskName, enabled: was }, after: { taskPath, taskName, enabled } });
      return { ok: true, enabled };
    }),
    '/api/optimizer/services/mode': route(300, 650, ({ body }) => {
      const { name, displayName, startType: from } = findService(body);
      const { startType } = switchService(body, body.startType);
      record({ category: 'service', action: 'set-service-startup', target: name, summary: `Changed service "${displayName}" startup: ${from} -> ${startType}`, reversible: true, before: { name, startType: from }, after: { name, startType } });
      return { ok: true, name, startType };
    }),
    '/api/security/defender/action': route(80, 200, ({ body }) => {
      if (defender.running) throw new Refusal(`${defender.label} is still running.`, 409);
      void runDefender(body.action === 'update-definitions' ? 'update-definitions' : 'quick-scan');
      return defender;
    }),
    '/api/security/firewall-rules/toggle': route(350, 700, ({ body }) => {
      const enabled = Boolean(body.enabled);
      const rule = switchRule(body.name, enabled);
      record({ category: 'security', action: 'toggle-firewall-rule', target: rule.name, summary: `${enabled ? 'Enabled' : 'Disabled'} inbound firewall rule: ${rule.displayName}`, reversible: true, before: { name: rule.name, displayName: rule.displayName, enabled: !enabled }, after: { enabled }, details: rule.resolvedPath });
      return { ok: true, name: rule.name, enabled };
    }),
    '/api/security/exclusions/remove': route(350, 700, ({ body }) => {
      needAdmin('Removing Windows Defender exclusions requires running DGC_RigPulse as Administrator.');
      const item = need(exclusions.exclusions.find((e) => e.type === body.type && e.value === body.value), 'That exclusion is no longer there.');
      exclusions.exclusions = exclusions.exclusions.filter((e) => e !== item);
      const { type, value } = item;
      removedExclusions.set(`${type}:${value}`, item);
      countExclusions();
      record({ category: 'security', action: 'remove-defender-exclusion', target: `${type}:${value}`, summary: `Removed Windows Defender ${type} exclusion: ${value}`, reversible: true, before: { type, value }, after: { removed: true }, details: item.reason });
      return { ok: true, removed: { type, value } };
    }),
    '/api/security/open-setting': route(80, 200, ({ body }) => {
      const settingId = text(body.settingId);
      return { ok: true, settingId, label: need(fixtures.settings[settingId], 'Unknown Windows setting.') };
    }),
    '/api/diagnostics/integrity/run': route(0, 0, ({ body }) => runIntegrity(text(body.actionId))),
    '/api/diagnostics/network/probe': route(2600, 4200, probeNetwork),
    '/api/diagnostics/network/action': route(500, 1200, ({ body }) => {
      const action = need(fixtures.networkActions.find((a) => a.id === body.actionId), 'Unknown network action.');
      if (action.requiresAdmin) needAdmin(`"${action.title}" requires running DGC_RigPulse as Administrator.`);
      const isFlush = action.id === 'flush-dns';
      if (isFlush) pc.network.dnsCacheCount = 0;
      if (action.rebootRequired) rebootPending = true;
      const output = isFlush ? 'Windows IP Configuration\n\nSuccessfully flushed the DNS Resolver Cache.' : 'Successfully reset the Winsock Catalog.\nYou must restart the computer in order to complete the reset.';
      record({ category: 'network', action: action.id, target: action.commandPreview, summary: `${action.title} completed successfully`, details: output });
      return { ok: true, actionId: action.id, title: action.title, rebootRequired: action.rebootRequired, output };
    }),
    '/api/drivers/backup': route(0, 0, backupDrivers),
    '/api/drivers/winget/upgrade': route(0, 0, ({ body }) => runWinget('upgrade', text(body.packageId))),
    '/api/drivers/winget/install': route(0, 0, ({ body }) => runWinget('install', text(body.packageId))),
    '/api/drivers/winget/uninstall': route(0, 0, ({ body }) => runWinget('uninstall', text(body.packageId))),
    '/api/safety/restore-point': route(0, 0, async ({ body }) => {
      needAdmin('Creating a System Restore Point requires Administrator privileges.');
      const description = text(body.description) || 'DGC_RigPulse Safety Checkpoint';
      await runJob('restore-point', 'Creating a restore point', between(8000, 11_000));
      const sequenceNumber = 215 + pc.history.filter((e) => e.action === 'create-restore-point').length;
      record({ category: 'safety', action: 'create-restore-point', target: 'Windows System Protection', summary: `Created System Restore Point "${description}" (#${sequenceNumber})`, after: { sequenceNumber } });
      return { ok: true, description, sequenceNumber };
    }),
    '/api/safety/revert': route(250, 550, ({ body }) => revert(body.id, Boolean(body.force))),
    '/api/safety/revert-all': route(0, 0, revertAll),
    '/api/report/export': route(600, 1200, ({ body }) => makeReport(body.format === 'json' ? 'json' : 'markdown', body.redactPrivacy !== false)),
    '/api/updater/check': route(700, 1400, () => {
      updater.lastCheckedAt = nowIso();
      return updater;
    }),
    '/api/updater/settings': route(60, 150, ({ body }) => {
      updater.autoCheckUpdates = Boolean(body.autoCheckUpdates);
      return { ok: true, settings: { autoCheckUpdates: updater.autoCheckUpdates, lastCheckedAt: updater.lastCheckedAt } };
    }),
    '/api/updater/install': route(100, 250, () => {
      if (!updater.updateAvailable) throw new Refusal('There is no newer version to install.');
      void installUpdate();
      return { ok: true, started: true, installState: updater.installState };
    }),
    '/api/jobs/stop': route(30, 90, ({ body }) => {
      const job = need(jobs.get(text(body.id)), 'That job has already finished.');
      if (!job.stopNote) throw new Refusal(`"${job.title}" can't be stopped part way.`);
      if (!job.stopping) job.stop();
      return { ok: true };
    }),
  };

  // ------------------------------------------------------------ the live readings

  let latest: TelemetrySnapshot | null = null;
  const read = () => (latest = nextReading(Date.now(), uptime(), pc.disks, apps, busyDrive()));

  /** Four minutes of readings from before the page was opened, so that charts start full. */
  const past: TelemetrySnapshot[] = [];
  for (let i = HISTORY_SAMPLES; i > 0; i -= 1) {
    past.push(nextReading(startedAt - i * SAMPLE_MS, pc.uptimeSeconds - (i * SAMPLE_MS) / 1000, pc.disks, pc.apps));
  }

  const breathe = (list: RunningApp[]) =>
    list.map((app) => {
      const change = 1 + (random() - 0.5) * 0.03;
      return { ...app, memoryBytes: Math.round(app.memoryBytes * change), programs: app.programs.map((p) => ({ ...p, memoryBytes: Math.round(p.memoryBytes * change) })) };
    });

  let ticks = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  function tick(first: boolean) {
    const { apps: _apps, ...slim } = read();
    send('telemetry', first ? latest : slim);
    ticks += 1;
    if (ticks % 5 === 0) {
      apps = breathe(apps);
      send('apps', apps);
    }
    timer = setTimeout(() => tick(false), SAMPLE_MS);
  }

  return {
    isOffline: scenario === 'offline',
    past,
    firstReadingMs: scenario === 'checking' ? FIRST_READING_MS : 120,

    /** Starts the live readings for a listener. Returns a function that ends them. */
    listen(listener: Listener): () => void {
      listeners.add(listener);
      listener('jobs', listJobs());
      const sinceStart = Date.now() - startedAt;
      timer ??= setTimeout(() => tick(true), Math.max(40, this.firstReadingMs - sinceStart));
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && timer) {
          clearTimeout(timer);
          timer = null;
        }
      };
    },

    skipSlowCheck() {
      skipSlow?.();
    },

    async answer(method: string, path: string, body: Body, signal?: AbortSignal | null): Promise<{ status: number; body: unknown }> {
      const { pathname, searchParams } = new URL(path, 'http://demo');
      const found = (method === 'POST' ? POST : GET)[pathname];
      if (!found) {
        console.warn(`The simulated PC has no answer for ${method} ${pathname}`);
        return { status: 404, body: { ok: false, error: 'Not found.' } };
      }
      await wait(found.isCheck && scenario === 'checking' ? SLOW_START_MS : between(found.min, found.max), signal);
      try {
        // A copy, so that what a screen holds never changes behind its back
        return { status: 200, body: structuredClone(await found.handle({ query: searchParams, body, signal })) };
      } catch (err) {
        if (!(err instanceof Refusal)) throw err;
        return { status: err.status, body: { ok: false, error: err.message, ...err.more } };
      }
    },
  };
}

export type DemoPc = ReturnType<typeof createPc>;
