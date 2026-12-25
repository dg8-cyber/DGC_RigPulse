/** Everything a design can change. Each action sends exactly what today's screens send. */
import { apiGet, apiPost } from '../../src/lib/api';
import { closeSlowCheck } from '../../src/lib/useSlowCheck';
import { refreshTelemetrySnapshot } from '../../src/lib/useTelemetry';
import type {
  AppProgram,
  AuditEntry,
  AuditHistory,
  DefenderActionStatus,
  DefenderExclusionItem,
  FirewallAppRuleItem,
  HealthReportExportResponse,
  IntegrityRunResult,
  NetworkProbeResult,
  OptimizerPreset,
  PresetApplyResult,
  RevertAllResult,
  RevertResult,
  RunningApp,
  ScheduledTaskItem,
  StartupItem,
  ThirdPartyServiceItem,
  UpdaterStatus,
} from '../../src/types/rigpulse';
import { profileStore, updaterStore } from './app-state';
import { type CheckKey, load, peek, refresh, runCheckAgain } from './resources';

const HISTORY = '/api/safety/audit';
const SCAN_STATUS = '/api/security/defender/scan-status';
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** An action that can be undone also says which entry of the history undoes it: `act.undo(undoId)`. */
export interface Undoable {
  /** Null if nothing changed, or if it made several changes. Then `undoIds` has all of them. */
  undoId: string | null;
  /** Newest first. `act.undo(undoIds)` takes them back one after another. */
  undoIds: string[];
}

interface After {
  /** Starts of the paths whose answers are old now. */
  paths?: string[];
  checks?: CheckKey[];
  /** The apps, the memory and the free space. */
  readings?: boolean;
}

async function catchUp({ paths = [], checks = [], readings }: After): Promise<void> {
  await Promise.all([
    load(HISTORY),
    refresh(...paths),
    ...checks.map((key) => runCheckAgain(key)),
    readings ? refreshTelemetrySnapshot() : null,
  ]);
}

/** Changes something, and then brings every screen up to date, also if the change failed half way. */
async function change<T>(run: () => Promise<T>, after: After): Promise<T> {
  try {
    const result = await run();
    await catchUp(after);
    return result;
  } catch (err) {
    void catchUp(after);
    throw err;
  }
}

async function undoable<T extends object>(run: () => Promise<T>, after: After, isIt: (entry: AuditEntry) => boolean): Promise<T & Undoable> {
  if (!peek<AuditHistory>(HISTORY)) await load(HISTORY);
  const known = new Set(peek<AuditHistory>(HISTORY)?.entries.map(({ id }) => id));
  const result = await change(run, after);
  const undoIds = (peek<AuditHistory>(HISTORY)?.entries ?? [])
    .filter((entry) => !known.has(entry.id) && entry.reversible && entry.status === 'applied' && isIt(entry))
    .map(({ id }) => id);
  return { ...result, undoId: undoIds.length === 1 ? undoIds[0] : null, undoIds };
}

/** Tells the service which program is meant, so that it never touches one that took over its number. */
const pointAt = ({ pid, name, startTime }: AppProgram) => ({ pid, expectedName: name, ...(startTime && { expectedStartTime: startTime }) });
const mainPrograms = ({ programs }: RunningApp) => programs.filter(({ isMain }) => isMain);

const OPTIMIZER = '/api/optimizer/';
const TWEAKS = [`${OPTIMIZER}tweaks`, `${OPTIMIZER}presets`, `${OPTIMIZER}power-plans`];
const hasBattery = () => Boolean(profileStore.get()?.hasBattery);

/** Starts a job of Windows Defender and waits until it is over. useDefenderJob() follows it meanwhile. */
async function runDefender(action: 'quick-scan' | 'update-definitions'): Promise<DefenderActionStatus> {
  return change(async () => {
    await apiPost('/api/security/defender/action', { action });
    for (;;) {
      await load(SCAN_STATUS);
      const status = peek<DefenderActionStatus>(SCAN_STATUS);
      if (status && !status.running) return status;
      await pause(1500);
    }
  }, { paths: ['/api/security/threats'], checks: ['security'] });
}

const winget = (action: 'upgrade' | 'install' | 'uninstall', packageId: string) =>
  change(() => apiPost<{ packageId: string; output: string }>(`/api/drivers/winget/${action}`, { packageId }), { paths: ['/api/drivers/winget'] });

export const act = {
  // -------------------------------------------------------- running apps
  /** Ends every main program of the app. Unsaved work in it is lost. */
  closeApp: (app: RunningApp) =>
    change(async () => {
      for (const program of mainPrograms(app)) await apiPost('/api/processes/terminate', pointAt(program));
    }, { paths: ['/api/diagnostics/sockets'], readings: true }),
  setPriority: (app: RunningApp, priority: 'Idle' | 'BelowNormal' | 'Normal' | 'AboveNormal' | 'High') =>
    change(async () => {
      for (const program of mainPrograms(app)) await apiPost('/api/processes/priority', { ...pointAt(program), priority });
    }, { readings: true }),

  // -------------------------------------------------------- cleaner
  clean: (targetIds: string[]) =>
    change(
      () =>
        apiPost<{
          totalBytesFreed: number;
          totalFilesDeleted: number;
          totalSkipped: number;
          outcomes: Array<{ id: string; name: string; ok: boolean; bytesFreed: number; filesDeleted: number; skipped: number; error?: string | null }>;
        }>('/api/cleaner/clean', { targetIds }),
      { paths: ['/api/storage/'], checks: ['junk'], readings: true }
    ),
  openFolder: (path: string, selectFile = false) => apiPost<{ openedPath: string }>('/api/storage/open-explorer', { path, selectFile }),

  // -------------------------------------------------------- optimizer
  setTweak: (id: string, on: boolean) =>
    undoable(
      () => apiPost<{ value: number | null; rebootRequired: boolean }>('/api/optimizer/tweaks', { id, mode: on ? 'recommended' : 'default' }),
      { paths: [...TWEAKS, '/api/diagnostics/integrity'] },
      (entry) => entry.category === 'tweak' && entry.target === id
    ),
  setPowerPlan: (guid: string) =>
    undoable(() => apiPost<object>('/api/optimizer/power-plans', { guid }), { paths: TWEAKS }, (entry) => entry.action === 'set-power-plan'),
  /** Adds the hidden "Ultimate Performance" plan to the list, without switching to it. */
  unlockUltimatePlan: () =>
    undoable(
      () => apiPost<{ message: string }>('/api/optimizer/power-plans/unlock-ultimate', { activate: false }),
      { paths: TWEAKS },
      (entry) => entry.action === 'unlock-ultimate-power'
    ),
  applyPreset: (presetId: string) =>
    undoable(
      () => apiPost<PresetApplyResult>('/api/optimizer/presets/apply', { presetId, hasBattery: hasBattery() }),
      { paths: [...TWEAKS, '/api/diagnostics/integrity'] },
      (entry) => entry.category === 'tweak' || entry.category === 'power'
    ),
  saveProfile: (profile: { title: string; description: string; tweakIds: string[]; preferredPlan: 'high' | 'balanced' | null }) =>
    change(() => apiPost<{ profile: OptimizerPreset }>('/api/optimizer/presets/custom', profile), { paths: [`${OPTIMIZER}presets`] }),
  importProfile: (parsedFile: Record<string, unknown>) =>
    change(() => apiPost<{ profile: OptimizerPreset; unknownTweakIds: string[] }>('/api/optimizer/presets/custom/import', parsedFile), { paths: [`${OPTIMIZER}presets`] }),
  deleteProfile: (id: string) => change(() => apiPost<object>('/api/optimizer/presets/custom/delete', { id }), { paths: [`${OPTIMIZER}presets`] }),
  setStartup: ({ scope, runKey, name }: StartupItem, enabled: boolean) =>
    undoable(
      () => apiPost<object>('/api/optimizer/startup/toggle', { scope, runKey, name, enabled }),
      { paths: [`${OPTIMIZER}startup`] },
      (entry) => entry.category === 'startup'
    ),
  setTask: ({ taskPath, taskName }: ScheduledTaskItem, enabled: boolean) =>
    undoable(
      () => apiPost<object>('/api/optimizer/tasks/toggle', { taskPath, taskName, enabled }),
      { paths: [`${OPTIMIZER}tasks`] },
      (entry) => entry.category === 'task'
    ),
  setService: ({ name }: ThirdPartyServiceItem, startType: ThirdPartyServiceItem['startType']) =>
    undoable(
      () => apiPost<object>('/api/optimizer/services/mode', { name, startType }),
      { paths: [`${OPTIMIZER}services`] },
      (entry) => entry.category === 'service'
    ),

  // -------------------------------------------------------- history and safety
  /**
   * Rejects if the same setting was changed again later. `needsConfirm(err)` tells that apart from other
   * errors. Ask, and then call it again with `force`.
   */
  undo: async (id: string | string[], force = false) => {
    const ids = Array.isArray(id) ? id : [id];
    const entries = peek<AuditHistory>(HISTORY)?.entries.filter((entry) => ids.includes(entry.id));
    const isSecurity = !entries || entries.some(({ category }) => category === 'security');
    return change(async () => {
      let last: RevertResult | null = null;
      for (const one of ids) last = await apiPost<RevertResult>('/api/safety/revert', { id: one, force });
      return last;
    }, { paths: [OPTIMIZER, '/api/security/'], checks: isSecurity ? ['security'] : [] });
  },
  /** useHistory() shows how far it has got in `undoAllProgress`. Security changes are left alone. */
  undoAll: () =>
    change(async () => {
      const timer = window.setInterval(() => void load(HISTORY), 800);
      try {
        return await apiPost<RevertAllResult>('/api/safety/revert-all', {});
      } finally {
        window.clearInterval(timer);
      }
    }, { paths: [OPTIMIZER] }),
  restorePoint: (description: string) => change(() => apiPost<object>('/api/safety/restore-point', { description }), {}),
  exportReport: (format: 'markdown' | 'json', hidePersonal: boolean) =>
    apiPost<HealthReportExportResponse>('/api/report/export', { format, redactPrivacy: hidePersonal }),

  // -------------------------------------------------------- diagnostics
  /** One of useIntegrity().data.actions. Answers when it is done, which can take minutes on a real PC. */
  runCheck: async (actionId: string) =>
    (await change(() => {
      // The list says which one is running, for screens that are opened meanwhile
      window.setTimeout(() => void refresh('/api/diagnostics/integrity'), 400);
      return apiPost<{ result: IntegrityRunResult }>('/api/diagnostics/integrity/run', { actionId });
    }, { paths: ['/api/diagnostics/integrity'] })).result,
  testNetwork: () => apiPost<NetworkProbeResult>('/api/diagnostics/network/probe', {}),
  networkAction: (actionId: string) =>
    change(() => apiPost<{ title: string; rebootRequired: boolean; output: string }>('/api/diagnostics/network/action', { actionId }), {
      paths: ['/api/diagnostics/network', '/api/diagnostics/integrity'],
    }),

  // -------------------------------------------------------- security
  quickScan: () => runDefender('quick-scan'),
  updateDefinitions: () => runDefender('update-definitions'),
  removeExclusion: ({ type, value }: DefenderExclusionItem) =>
    undoable(
      () => apiPost<object>('/api/security/exclusions/remove', { type, value }),
      { paths: ['/api/security/exclusions'], checks: ['security'] },
      (entry) => entry.action === 'remove-defender-exclusion'
    ),
  setFirewallRule: ({ name }: FirewallAppRuleItem, enabled: boolean) =>
    undoable(
      () => apiPost<object>('/api/security/firewall-rules/toggle', { name, enabled }),
      { paths: ['/api/security/firewall-rules'], checks: ['security'] },
      (entry) => entry.action === 'toggle-firewall-rule'
    ),
  /** Opens a Windows settings page. The ids are the `settingId` values, and "windows-update" or "startup-apps". */
  openSetting: (settingId: string) => apiPost<{ label: string }>('/api/security/open-setting', { settingId }),

  // -------------------------------------------------------- drivers and apps
  updateApp: (packageId: string) => winget('upgrade', packageId),
  installApp: (packageId: string) => winget('install', packageId),
  uninstallApp: (packageId: string) => winget('uninstall', packageId),
  backupDrivers: () => change(() => apiPost<{ backupDir: string; count: number; output: string }>('/api/drivers/backup'), {}),

  // -------------------------------------------------------- RigPulse itself
  checkForUpdate: async () => {
    const status = await apiPost<UpdaterStatus>('/api/updater/check', {});
    updaterStore.set(status);
    return status;
  },
  setAutoUpdate: async (autoCheckUpdates: boolean) => {
    await apiPost('/api/updater/settings', { autoCheckUpdates });
    updaterStore.set(await apiGet<UpdaterStatus>('/api/updater/status'));
  },
  /** useUpdater().installState follows the download. At the end the window closes and the new version opens. */
  installUpdate: async () => {
    await apiPost('/api/updater/install', {});
    for (;;) {
      const status = await apiGet<UpdaterStatus>('/api/updater/status');
      updaterStore.set(status);
      if (status.installState.phase === 'error') throw new Error(status.installState.error ?? 'The update did not work.');
      if (status.installState.phase === 'idle') return status;
      await pause(500);
    }
  },
  stopJob: (id: string) => apiPost<object>('/api/jobs/stop', { id }),
  closeSlowCheck,
};
