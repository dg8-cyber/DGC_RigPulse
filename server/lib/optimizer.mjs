import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  checkIsAdmin,
  checkIsAdminStrict,
  escapePsSingleQuoted,
  runExe,
  runPowerShell,
  runPowerShellJson,
  windowsProgram,
} from './ps.mjs';
import {
  getPersonalFeaturesBlock,
  getPersonalUndoBlock,
  getServiceAccountSid,
} from './account-context.mjs';
import {
  appendAuditEntry,
  assertNotReparsePoint,
  describeSaveFailure,
  hasAuditIntegritySignature,
  isChangeInProgress,
  makeRecordedChange,
  markAuditReverted,
  readAuditEntries,
  renameWithRetry,
  resolveDataDir,
  verifyAuditEntryIntegrity,
} from './audit-store.mjs';
import { setServiceStartupMode, toggleScheduledTask } from './background-audit.mjs';
import {
  normalizeAuthenticodeStatus,
  restoreDefenderExclusion,
  setFirewallAppRuleEnabled,
} from './security.mjs';
import { getStoreStartupApps } from './store-startup.mjs';

const POWERCFG_EXE = windowsProgram('System32', 'powercfg.exe');
const GUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ULTIMATE_PLAN_NAME_RE =
  /^(?:ultimate\s+performance|ultimative\s+leistung|performances\s+ultimes|rendimiento\s+máximo|prestazioni\s+eccellenti|desempenho\s+máximo|высшая\s+производительность|卓越性能|究極のパフォーマンス)$/i;
export const ULTIMATE_PERFORMANCE_TEMPLATE_GUID = 'e9a42b02-d5df-448d-aa00-03f14749eb61';

let unlockUltimateInFlight = null;
const unlockActivateInFlight = new Map();
const inFlightReverts = new Set();
const inFlightTweaks = new Set();
const inFlightStartups = new Set();
let presetApplyInFlight = false;
let undoAllProgress = null; // { done, total } while Undo All runs

export const OPTIMIZER_PRESETS = [
  {
    id: 'gaming-low-latency',
    title: 'Gaming & Low-Latency',
    badge: 'Performance',
    description:
      'For gaming PCs. Favors your games, turns off game recording, limits background apps, and picks the fastest power plan.',
    tweakIds: [
      'game-mode',
      'game-dvr',
      'background-apps',
      'delivery-opt',
      'fast-startup-off',
      'hw-gpu-scheduling',
      'power-throttling',
      'win11-taskbar-end-task',
      'win11-start-recommendations',
    ],
    preferredPlan: 'high',
    recommendedForBattery: false,
  },
  {
    id: 'creator-workstation',
    title: 'Workstation & Focus',
    badge: 'Balanced Pro',
    description:
      'For desktop PCs used for work. Keeps web results and promotions out of the Start menu, limits background apps, and picks the fastest power plan.',
    tweakIds: [
      'bing-start-search',
      'background-apps',
      'delivery-opt',
      'fast-startup-off',
      'power-throttling',
      'win11-taskbar-end-task',
      'win11-start-recommendations',
    ],
    preferredPlan: 'high',
    recommendedForBattery: false,
  },
  {
    id: 'laptop-battery',
    title: 'Laptop Quiet & Battery',
    badge: 'Battery Safe',
    description:
      'For laptops. Turns off see-through effects and game recording, limits background apps, and picks the Balanced power plan.',
    tweakIds: [
      'game-dvr',
      'transparency-fx',
      'bing-start-search',
      'background-apps',
      'delivery-opt',
      'win11-start-recommendations',
    ],
    preferredPlan: 'balanced',
    recommendedForBattery: true,
  },
];

const HIGH_PERF_PLAN_GUID = '8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c';
const BALANCED_PLAN_GUID = '381b4222-f694-41f0-9685-ff5bb260df2e';

export function pickPreferredPowerPlan(plans, preferredPlan) {
  if (!Array.isArray(plans) || plans.length === 0) return null;
  if (preferredPlan === 'high') {
    return (
      plans.find((p) => isUltimatePerformancePlan(p)) ||
      plans.find((p) => p.guid === HIGH_PERF_PLAN_GUID || /high\s+performance/i.test(p.name || '')) ||
      null
    );
  }
  if (preferredPlan === 'balanced') {
    return (
      plans.find((p) => p.guid === BALANCED_PLAN_GUID || /balanced/i.test(p.name || '')) || null
    );
  }
  return null;
}

const LEFT_OUT = {
  account: 'Belongs to one person, and DGC_RigPulse may be running as a different Windows account',
  windows: 'Not available in this version of Windows',
  battery: 'This PC has a battery',
  admin: 'Needs Administrator',
  unknown: 'Not in this version of RigPulse',
};

/**
 * Sorts the settings of a profile into what it changes on this PC, what is on already, and what it
 * leaves out. `newPlan` is the power plan it switches to, or null. The question before applying a
 * profile and applying it both use this, so they agree.
 */
function planPreset(preset, tweaks, plans, hasBattery) {
  const changes = [];
  const alreadyOptimized = [];
  const skipped = [];
  for (const id of preset.tweakIds) {
    const known = CURATED_TWEAKS.find((t) => t.id === id);
    const { title, effect, rebootRequired } = known ?? { title: id };
    const leaveOut = (reason) => skipped.push({ id, title, reason });

    // getTweaksStatus leaves personal settings out while they are blocked
    const tweak = tweaks.find((t) => t.id === id);
    if (!known) leaveOut(LEFT_OUT.unknown);
    else if (!tweak) leaveOut(LEFT_OUT.account);
    else if (!tweak.supported) leaveOut(LEFT_OUT.windows);
    else if (hasBattery && tweak.desktopOnly) leaveOut(LEFT_OUT.battery);
    else if (tweak.isOptimized) alreadyOptimized.push({ id, title });
    else if (!tweak.canApply) leaveOut(LEFT_OUT.admin);
    else changes.push({ id, title, effect, rebootRequired });
  }

  let newPlan = pickPreferredPowerPlan(plans, preset.preferredPlan);
  if (newPlan?.active) newPlan = null;
  if (newPlan && hasBattery && preset.preferredPlan === 'high') {
    skipped.push({ id: 'power-plan', title: `Power plan "${newPlan.name}"`, reason: LEFT_OUT.battery });
    newPlan = null;
  }
  return { changes, alreadyOptimized, skipped, newPlan };
}

export function evaluatePresetSummary(preset, tweaks, { hasBattery = false, plans = [] } = {}) {
  const { changes, alreadyOptimized, skipped, newPlan } = planPreset(preset, tweaks, plans, hasBattery);
  const countLeftOut = (reason) => skipped.filter((s) => s.reason === reason).length;
  const adminSkippedCount = countLeftOut(LEFT_OUT.admin);

  return {
    id: preset.id,
    title: preset.title,
    badge: preset.badge,
    description: preset.description,
    tweakIds: preset.tweakIds,
    preferredPlan: preset.preferredPlan,
    recommendedForBattery: preset.recommendedForBattery,
    isCustom: Boolean(preset.isCustom),
    ...(preset.createdAt ? { createdAt: preset.createdAt } : {}),
    ...(preset.updatedAt ? { updatedAt: preset.updatedAt } : {}),
    changes,
    skipped,
    powerPlanChange: newPlan && {
      from: plans.find((p) => p.active)?.name ?? null,
      to: newPlan.name,
    },
    applicableCount: changes.length + alreadyOptimized.length + adminSkippedCount,
    optimizedCount: alreadyOptimized.length,
    pendingCount: changes.length,
    adminSkippedCount,
    batterySkippedCount: countLeftOut(LEFT_OUT.battery),
    unknownTweakCount: countLeftOut(LEFT_OUT.unknown),
    requiresReboot: changes.some((c) => c.rebootRequired),
  };
}

function isUltimatePerformancePlan(plan) {
  return (
    plan?.guid === ULTIMATE_PERFORMANCE_TEMPLATE_GUID ||
    ULTIMATE_PLAN_NAME_RE.test(String(plan?.name || '').trim())
  );
}

export function parseWindowsBuild(releaseStr = os.release()) {
  const parts = String(releaseStr || '')
    .trim()
    .split('.');
  const build = Number.parseInt(parts[2] ?? '', 10);
  return Number.isFinite(build) && build > 0 ? build : null;
}

export function getWindowsOsInfo(releaseStr = os.release()) {
  const build = parseWindowsBuild(releaseStr);
  const family =
    build === null ? 'unknown' : build >= 22000 ? 'win11' : build >= 10240 ? 'win10' : 'legacy';
  const label =
    family === 'win11'
      ? `Windows 11 (Build ${build})`
      : family === 'win10'
        ? `Windows 10 (Build ${build})`
        : build
          ? `Windows (Build ${build})`
          : 'Windows';
  return { release: String(releaseStr || ''), build, family, label };
}

export function evaluateTweakCompatibility(tweak, osBuild = parseWindowsBuild()) {
  if (osBuild === null) {
    return { supported: true, unsupportedReason: null };
  }
  if (typeof tweak.minBuild === 'number' && osBuild < tweak.minBuild) {
    return {
      supported: false,
      unsupportedReason: `Requires ${tweak.osSupportLabel || `Windows build ${tweak.minBuild}+`} (detected build ${osBuild}).`,
    };
  }
  if (typeof tweak.maxBuild === 'number' && osBuild > tweak.maxBuild) {
    return {
      supported: false,
      unsupportedReason: `Applies only to ${tweak.osSupportLabel || `Windows build <= ${tweak.maxBuild}`} (detected build ${osBuild}).`,
    };
  }
  return { supported: true, unsupportedReason: null };
}

/**
 * `defaultValue: null` removes the value, so that Windows decides again. That is used wherever a
 * clean Windows has no value of its own. `onByDefault` marks a tweak that Windows already does then.
 * `effect` says what someone will notice, in plain words. It is shown before anything is changed.
 */
export const CURATED_TWEAKS = [
  {
    id: 'game-mode',
    title: 'Windows Game Mode',
    category: 'responsiveness',
    risk: 'safe',
    requiresAdmin: false,
    rebootRequired: false,
    minBuild: 15063,
    osSupportLabel: 'Win10 / Win11',
    description:
      'Gives your game more of the PC, and holds back driver installs and restart messages while you play. Windows has this on by default.',
    effect: 'Windows favors your game while you play, and holds back restart messages.',
    registryPath: 'HKCU:\\Software\\Microsoft\\GameBar',
    valueName: 'AutoGameModeEnabled',
    recommendedValue: 1,
    defaultValue: null,
    onByDefault: true,
    recommendedLabel: 'On (1)',
    defaultLabel: 'On (no value)',
  },
  {
    id: 'game-dvr',
    title: 'Turn Off Background Game Recording',
    category: 'responsiveness',
    risk: 'safe',
    requiresAdmin: false,
    rebootRequired: false,
    minBuild: 14393,
    osSupportLabel: 'Win10 / Win11',
    description:
      'Stops Windows from recording your games in the background. If RigPulse runs as Administrator, this counts for everyone who uses this PC.',
    effect: 'Recording games with Xbox Game Bar stops working.',
    registryPath: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR',
    valueName: 'AppCaptureEnabled',
    recommendedValue: 0,
    defaultValue: 1,
    recommendedLabel: 'Off (0)',
    defaultLabel: 'On (1)',
    companionValues: [
      {
        registryPath: 'HKCU:\\System\\GameConfigStore',
        valueName: 'GameDVR_Enabled',
        recommendedValue: 0,
        defaultValue: 1,
        requiresAdmin: false,
      },
      {
        registryPath: 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\GameDVR',
        valueName: 'AllowGameDVR',
        recommendedValue: 0,
        defaultValue: null,
        requiresAdmin: true,
      },
    ],
  },
  {
    id: 'transparency-fx',
    title: 'Turn Off Transparency Effects',
    category: 'visuals',
    risk: 'safe',
    requiresAdmin: false,
    rebootRequired: false,
    minBuild: 10240,
    osSupportLabel: 'Win10 / Win11',
    description:
      'Shows the taskbar, Start menu, and windows in solid colors, which is a little less work for the graphics card.',
    effect: 'The taskbar, Start menu, and windows are no longer see-through.',
    registryPath: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize',
    valueName: 'EnableTransparency',
    recommendedValue: 0,
    defaultValue: 1,
    recommendedLabel: 'Off (0)',
    defaultLabel: 'On (1)',
  },
  {
    id: 'bing-start-search',
    title: 'No Web Results in Start Menu Search',
    category: 'privacy',
    risk: 'safe',
    requiresAdmin: false,
    rebootRequired: false,
    minBuild: 18362,
    osSupportLabel: 'Win10 1903+ / Win11',
    description:
      'The Start menu then only searches this PC, not the web (Bing).',
    effect: 'Start menu search shows no web results, and File Explorer no longer suggests earlier searches.',
    registryPath: 'HKCU:\\Software\\Policies\\Microsoft\\Windows\\Explorer',
    valueName: 'DisableSearchBoxSuggestions',
    recommendedValue: 1,
    defaultValue: null,
    recommendedLabel: 'Local Only (1)',
    defaultLabel: 'Web Results On (no policy)',
  },
  {
    id: 'background-apps',
    title: 'Stop Store Apps From Running in the Background',
    category: 'responsiveness',
    risk: 'safe',
    requiresAdmin: false,
    rebootRequired: false,
    minBuild: 10240,
    osSupportLabel: 'Win10 / Win11',
    description:
      'Apps from the Microsoft Store can keep working while they are closed. This stops them, which saves some memory and processor time. Normal desktop programs are not affected.',
    effect: "Store apps can't show notifications or get updates while they are closed.",
    registryPath: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\BackgroundAccessApplications',
    valueName: 'GlobalUserDisabled',
    recommendedValue: 1,
    defaultValue: null,
    recommendedLabel: 'Restricted (1)',
    defaultLabel: 'Allowed (no value)',
  },
  {
    id: 'hw-gpu-scheduling',
    title: 'Hardware-Accelerated GPU Scheduling',
    category: 'gpu',
    risk: 'moderate',
    requiresAdmin: true,
    rebootRequired: true,
    minBuild: 19041,
    osSupportLabel: 'Win10 2004+ / Win11',
    description:
      'Lets a newer graphics card plan its own work instead of the processor. If yours can do that, Windows has the same switch in Settings, under Display and then Graphics.',
    effect: 'The graphics card plans its own work instead of the processor. Most people notice no difference.',
    registryPath: 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers',
    valueName: 'HwSchMode',
    recommendedValue: 2,
    defaultValue: null,
    recommendedLabel: 'On (2)',
    defaultLabel: 'Windows Decides (no value)',
  },
  {
    id: 'delivery-opt',
    title: "Don't Share Windows Updates With Other PCs",
    category: 'network',
    risk: 'safe',
    requiresAdmin: true,
    rebootRequired: false,
    minBuild: 10240,
    osSupportLabel: 'Win10 / Win11',
    description:
      'Windows can pass updates that it has downloaded on to other PCs in your network. This turns that off, so your PC no longer uploads them.',
    effect: 'Windows no longer shares downloaded updates with other PCs.',
    registryPath: 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\DeliveryOptimization',
    valueName: 'DODownloadMode',
    recommendedValue: 0,
    defaultValue: null,
    recommendedLabel: 'HTTP Only (0)',
    defaultLabel: 'Windows Decides (no policy)',
  },
  {
    id: 'fast-startup-off',
    title: 'Turn Off Fast Startup',
    category: 'stability',
    risk: 'safe',
    requiresAdmin: true,
    rebootRequired: false,
    minBuild: 10240,
    osSupportLabel: 'Win10 / Win11',
    description:
      'With Fast Startup, shutting down only puts part of Windows to sleep. Without it, Windows and its drivers start fresh every time, which can help when a device acts up after starting the PC.',
    effect: 'Shut down turns the PC off completely, so starting it can take longer.',
    registryPath: 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Power',
    valueName: 'HiberbootEnabled',
    recommendedValue: 0,
    defaultValue: 1,
    recommendedLabel: 'Clean Shutdown (0)',
    defaultLabel: 'Fast Startup On (1)',
  },
  {
    id: 'power-throttling',
    title: 'Run Background Programs at Full Speed',
    category: 'power',
    risk: 'moderate',
    requiresAdmin: true,
    rebootRequired: true,
    desktopOnly: true,
    minBuild: 16299,
    osSupportLabel: 'Win10 / Win11',
    description:
      'Windows slows down programs in the background to save power. This turns that off, for example for sound or video work on a desktop PC. Leave it alone on a laptop, because it drains the battery.',
    effect: 'Programs in the background run at full speed, which uses more power.',
    registryPath: 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Power\\PowerThrottling',
    valueName: 'PowerThrottlingOff',
    recommendedValue: 1,
    defaultValue: null,
    recommendedLabel: 'No Throttling (1)',
    defaultLabel: 'Throttling On (no value)',
  },
  {
    id: 'win11-taskbar-end-task',
    title: 'Close Stuck Apps From the Taskbar',
    category: 'responsiveness',
    risk: 'safe',
    requiresAdmin: false,
    rebootRequired: false,
    minBuild: 22621,
    osSupportLabel: 'Windows 11 22H2+',
    description:
      'Adds "End task" to the menu that opens when you right-click an app in the taskbar, so you can close an app that hangs without opening Task Manager.',
    effect: 'Right-clicking an app in the taskbar offers "End task".',
    registryPath:
      'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced\\TaskbarDeveloperSettings',
    valueName: 'TaskbarEndTask',
    recommendedValue: 1,
    defaultValue: null,
    recommendedLabel: 'On (1)',
    defaultLabel: 'Off (no value)',
  },
  {
    id: 'win11-start-recommendations',
    title: 'Turn Off Tips and App Suggestions in the Start Menu',
    category: 'privacy',
    risk: 'safe',
    requiresAdmin: false,
    rebootRequired: false,
    minBuild: 22621,
    osSupportLabel: 'Windows 11 22H2+',
    description:
      'Turns off tips, suggestions for new apps, and reminders about your account in the Windows 11 Start menu.',
    effect: 'The Start menu shows fewer tips and suggestions.',
    registryPath: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced',
    valueName: 'Start_IrisRecommendations',
    recommendedValue: 0,
    defaultValue: null,
    recommendedLabel: 'Off (0)',
    defaultLabel: 'On (no value)',
  },
  {
    id: 'win10-news-interests',
    title: 'Turn Off News and Interests in the Taskbar',
    category: 'visuals',
    risk: 'safe',
    requiresAdmin: false,
    rebootRequired: false,
    minBuild: 18362,
    maxBuild: 21999,
    osSupportLabel: 'Windows 10 (1903–22H2)',
    description:
      'Removes the weather and news button from the Windows 10 taskbar, so Windows no longer loads news in the background. Updated versions of Windows 10 may only let you do this yourself.',
    effect: 'News and interests disappears from the taskbar.',
    registryPath: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Feeds',
    valueName: 'ShellFeedsTaskbarViewMode',
    recommendedValue: 2,
    defaultValue: 0,
    recommendedLabel: 'Hidden (2)',
    defaultLabel: 'Shown (0)',
    refusedHelp:
      'Windows protects this setting and did not let RigPulse change it. You can do it yourself: right-click the taskbar, choose "News and interests", then "Turn off". To bring it back, choose "Show icon and text" there.',
  },
];

/** Stored per person, so it belongs to whichever Windows account this service runs as. */
function isPersonalTweak(tweak) {
  return tweak.registryPath.startsWith('HKCU:');
}

export function parsePowerCfgList(stdout) {
  const plans = [];
  const lines = String(stdout || '').split(/\r?\n/);
  for (const line of lines) {
    const match = line.match(
      /:\s*([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\s+\((.+)\)\s*(\*)?\s*$/i
    );
    if (match) {
      plans.push({
        guid: match[1].toLowerCase(),
        name: match[2].trim(),
        active: Boolean(match[3]),
      });
    }
  }
  return plans;
}

let powerPlansInFlight = null;

export async function getPowerPlans({ fresh = false } = {}) {
  if (fresh) return getPowerPlansImpl();
  if (powerPlansInFlight) return powerPlansInFlight;
  const run = getPowerPlansImpl();
  powerPlansInFlight = run;
  try {
    return await run;
  } finally {
    if (powerPlansInFlight === run) powerPlansInFlight = null;
  }
}

async function getPowerPlansImpl() {
  const res = await runExe(POWERCFG_EXE, ['/list'], { timeoutMs: 8000, encoding: 'oem' });
  const osInfo = getWindowsOsInfo();
  if (!res.ok) {
    return {
      ok: false,
      plans: [],
      hasUltimatePerformance: false,
      supportsUltimateUnlock: osInfo.build === null || osInfo.build >= 17134,
      osInfo,
      error: res.stderr || 'Failed to list power plans.',
    };
  }
  const plans = parsePowerCfgList(res.stdout);
  const hasUltimatePerformance = plans.some((p) => isUltimatePerformancePlan(p));
  return {
    ok: true,
    plans,
    hasUltimatePerformance,
    supportsUltimateUnlock: osInfo.build === null || osInfo.build >= 17134,
    osInfo,
  };
}

export async function unlockUltimatePerformancePlan({ activate = false } = {}) {
  const wantsActivate = Boolean(activate);
  if (!unlockUltimateInFlight) {
    unlockUltimateInFlight = unlockUltimatePerformancePlanInternal().finally(() => {
      unlockUltimateInFlight = null;
    });
  }
  const res = await unlockUltimateInFlight;
  if (!res?.ok || !wantsActivate || !res.plan?.guid) {
    return res;
  }
  if (res.plan.active) {
    return {
      ...res,
      activated: true,
      message: res.alreadyUnlocked
        ? `Ultimate Performance ("${res.plan.name}") is already unlocked and active.`
        : `Unlocked and activated "${res.plan.name}" (reversible in Safety & Rollback).`,
    };
  }
  const activateGuid = res.plan.guid;
  let activatePromise = unlockActivateInFlight.get(activateGuid);
  if (!activatePromise) {
    // Avoid a duplicate set-power-plan audit entry when we just recorded unlock-ultimate-power
    // (which already captures prevActiveGuid for rollback).
    activatePromise = setPowerPlan(activateGuid, { skipAudit: !res.alreadyUnlocked }).finally(() => {
      unlockActivateInFlight.delete(activateGuid);
    });
    unlockActivateInFlight.set(activateGuid, activatePromise);
  }
  const switchRes = await activatePromise;
  if (!switchRes.ok) return switchRes;
  return {
    ...res,
    activated: true,
    plan: { ...res.plan, active: true },
    message: res.alreadyUnlocked
      ? `Ultimate Performance ("${res.plan.name}") is already unlocked and now active.`
      : `Unlocked and activated "${res.plan.name}" (reversible in Safety & Rollback).`,
  };
}

async function unlockUltimatePerformancePlanInternal() {
  const osInfo = getWindowsOsInfo();
  if (osInfo.build !== null && osInfo.build < 17134) {
    return {
      ok: false,
      error: `Ultimate Performance requires Windows 10 1803 (build 17134)+ or Windows 11 (detected build ${osInfo.build}).`,
    };
  }

  const before = await getPowerPlans();
  if (!before.ok) {
    return { ok: false, error: before.error || 'Could not inspect current Windows power plans.' };
  }

  const prevActive = before.plans.find((p) => p.active) ?? null;
  const existing = before.plans.find((p) => isUltimatePerformancePlan(p));

  if (existing) {
    return {
      ok: true,
      alreadyUnlocked: true,
      activated: false,
      plan: existing,
      message: `Ultimate Performance ("${existing.name}") is already available on this machine.`,
    };
  }

  // Choose the new plan's GUID here instead of letting Windows pick one, so that the undo record
  // can name the plan before it exists.
  const newGuid = crypto.randomUUID();
  const planName = 'Ultimate Performance';
  return makeRecordedChange(
    {
      category: 'power',
      action: 'unlock-ultimate-power',
      target: planName,
      summary: `Unlocked hidden "${planName}" power plan`,
      before: {
        createdGuid: newGuid,
        prevActiveGuid: prevActive?.guid ?? null,
        prevActiveName: prevActive?.name ?? null,
      },
      after: { guid: newGuid, name: planName, activated: false },
      reversible: true,
    },
    {
      change: async () => {
        const dupRes = await runExe(
          POWERCFG_EXE,
          ['/duplicatescheme', ULTIMATE_PERFORMANCE_TEMPLATE_GUID, newGuid],
          { timeoutMs: 10000, encoding: 'oem' }
        );
        if (!dupRes.ok) {
          return {
            ok: false,
            error:
              (dupRes.stderr || dupRes.stdout || '').trim() ||
              'Windows declined to duplicate the Ultimate Performance template (common on Modern Standby S0 laptops where firmware locks custom power schemes).',
          };
        }

        const after = await getPowerPlans({ fresh: true });
        const createdPlan = after.ok
          ? after.plans.find((p) => p.guid === newGuid)
          : { guid: newGuid, name: planName, active: false };
        if (!createdPlan) {
          await runExe(POWERCFG_EXE, ['/delete', newGuid], { timeoutMs: 8000, encoding: 'oem' });
          return {
            ok: false,
            error:
              'powercfg accepted the duplicate command, but Windows Modern Standby (S0 Low Power Idle) hides custom power schemes on this hardware. Balanced + Windows Power Mode slider controls performance on S0 systems.',
          };
        }

        return {
          ok: true,
          alreadyUnlocked: false,
          activated: false,
          plan: createdPlan,
          message: `Unlocked "${createdPlan.name}" power plan (reversible in Safety & Rollback).`,
        };
      },
      isUnchanged: async () => {
        const now = await getPowerPlans({ fresh: true });
        return now.ok && !now.plans.some((p) => p.guid === newGuid);
      },
    }
  );
}

export async function setPowerPlan(guid, { skipAudit = false, expectedGuid = null } = {}) {
  const cleanGuid = String(guid || '').trim().toLowerCase();
  if (!GUID_REGEX.test(cleanGuid)) {
    return { ok: false, error: 'Invalid power plan GUID.' };
  }

  const current = await getPowerPlans({ fresh: true });
  if (!current.ok) {
    return { ok: false, error: current.error || 'Failed to query Windows power plans.' };
  }
  const prevActive = current.plans.find((p) => p.active);
  const target = current.plans.find((p) => p.guid === cleanGuid);
  if (!target) {
    return {
      ok: false,
      notFound: true,
      error: 'Requested power plan GUID was not found on this machine.',
    };
  }
  if (expectedGuid && prevActive && ![cleanGuid, expectedGuid].includes(prevActive.guid)) {
    return {
      ok: false,
      needsConfirm: true,
      error: `The power plan has changed since. It is now "${prevActive.name}". Undoing this switches it to "${target.name}".`,
    };
  }

  const change = async () => {
    const res = await runExe(POWERCFG_EXE, ['/setactive', cleanGuid], { timeoutMs: 8000, encoding: 'oem' });
    if (!res.ok) {
      return { ok: false, error: res.stderr || 'powercfg failed to switch active plan.' };
    }
    return { ok: true, active: target, previous: prevActive ?? null };
  };
  if (skipAudit) return change();

  return makeRecordedChange(
    {
      category: 'power',
      action: 'set-power-plan',
      target: target.name,
      summary: `Switched power plan from "${prevActive?.name ?? 'Unknown'}" to "${target.name}"`,
      before: prevActive ? { guid: prevActive.guid, name: prevActive.name } : null,
      after: { guid: target.guid, name: target.name },
      reversible: Boolean(prevActive && prevActive.guid !== target.guid),
    },
    {
      change,
      isUnchanged: async () => {
        const now = await getPowerPlans({ fresh: true });
        return now.ok && now.plans.find((p) => p.active)?.guid === prevActive?.guid;
      },
    }
  );
}

const STARTUP_SHELL_HOSTS = new Set([
  'cmd',
  'powershell',
  'pwsh',
  'wscript',
  'cscript',
  'rundll32',
  'mshta',
  'regsvr32',
]);

const HIGH_IMPACT_STARTUP_RE =
  /(?:^|[\\/\s._-])(?:steam|epicgameslauncher|discord|ms-teams|teams|onedrive|creative\s*cloud|adobe.*(?:cc|sync|desktop|ipc)|spotify|battle\.net|riotclient|armourycrate|icue|razer|synapse|logioptionsplus|overwolf|dropbox|slack|zoom|docker\s*desktop|wallpaper64|wallpaper32|blizzard|origin|ea\s*desktop|ubisoft|gog\s*galaxy|curseforge|obs64)(?:$|[\\/\s._-])/i;

const MEDIUM_IMPACT_STARTUP_RE =
  /(?:^|[\\/\s._-])(?:update|updater|helper|tray|agent|sync|cloud|launcher|telemetry|monitor|assistant|companion|companionapp|overlay|hub|center|controlpanel|ghub|nvcontainer|nvidia|radeon|amdsoftware|realtek|nahimic|steelseries|corsair|asus|msi|gigabyte)(?:$|[\\/\s._-])/i;

function expandWindowsEnvVars(input, env = process.env) {
  if (!input || !input.includes('%')) return input;
  const lowerMap = new Map();
  for (const [k, v] of Object.entries(env || {})) {
    if (typeof v === 'string') lowerMap.set(k.toLowerCase(), v);
  }
  return input.replace(/%([^%\r\n]+)%/g, (match, name) => {
    const val = lowerMap.get(String(name).toLowerCase());
    return val !== undefined ? val : match;
  });
}

export function extractStartupExecutablePath(command, env = process.env) {
  const raw = String(command || '').trim();
  if (!raw) {
    return { rawTarget: null, resolvedPath: null, isShellHost: false };
  }

  let candidate = '';
  if (raw.startsWith('"')) {
    const endQuote = raw.indexOf('"', 1);
    candidate = endQuote > 1 ? raw.slice(1, endQuote).trim() : raw.slice(1).trim();
  } else {
    const firstSpaceIdx = raw.search(/\s/);
    const firstToken = (firstSpaceIdx > 0 ? raw.slice(0, firstSpaceIdx) : raw).trim();
    const firstBaseNoExt = path.win32
      .basename(expandWindowsEnvVars(firstToken, env).trim())
      .toLowerCase()
      .replace(/\.exe$/, '');
    if (STARTUP_SHELL_HOSTS.has(firstBaseNoExt)) {
      candidate = firstToken;
    } else {
      // Match an unquoted path up through a standard Windows executable extension (preserving spaces before it)
      const extMatch = raw.match(/^(.+?\.(?:exe|com|bat|cmd|msc|vbs|ps1))(?=$|\s|\/|-)/i);
      candidate = extMatch ? extMatch[1].trim() : firstToken;
    }
  }

  const expanded = expandWindowsEnvVars(candidate, env).trim();
  const baseNameNoExt = path.win32.basename(expanded).toLowerCase().replace(/\.exe$/, '');
  const isShellHost = STARTUP_SHELL_HOSTS.has(baseNameNoExt);
  const isLocalAbsolute = /^[a-zA-Z]:[\\/]/.test(expanded);

  return {
    rawTarget: candidate || null,
    resolvedPath: isLocalAbsolute ? expanded : null,
    isShellHost,
  };
}

export function classifyStartupImpact({
  name = '',
  command = '',
  resolvedPath = null,
  targetExists = null,
  fileSizeBytes = null,
  publisher = null,
  fileDescription = null,
  isShellHost = false,
} = {}) {
  if (resolvedPath && targetExists === false) {
    return {
      impact: 'orphaned',
      impactReason: 'Target executable no longer exists on disk (broken startup entry).',
    };
  }

  const sizeMb =
    typeof fileSizeBytes === 'number' && Number.isFinite(fileSizeBytes) && fileSizeBytes >= 0
      ? fileSizeBytes / (1024 * 1024)
      : null;
  const hay = [name, resolvedPath, command, publisher, fileDescription].filter(Boolean).join(' ');

  // Nothing below is measured, so every reason says what the estimate is based on.
  if (HIGH_IMPACT_STARTUP_RE.test(hay)) {
    return {
      impact: 'high',
      impactReason:
        'Estimated from its name. Game launchers, chat apps, and cloud sync apps often slow down sign-in.',
    };
  }

  if (sizeMb !== null && sizeMb >= 50) {
    return {
      impact: 'high',
      impactReason: `Estimated from its size (${sizeMb.toFixed(1)} MB). Large programs often slow down sign-in.`,
    };
  }

  if (isShellHost) {
    return {
      impact: 'medium',
      impactReason:
        'Estimated. It runs through a Windows script tool, so its name and size say little about what it does.',
    };
  }

  if (MEDIUM_IMPACT_STARTUP_RE.test(hay) || (sizeMb !== null && sizeMb >= 5)) {
    return {
      impact: 'medium',
      impactReason:
        sizeMb !== null && sizeMb >= 5
          ? `Estimated from its size (${sizeMb.toFixed(1)} MB).`
          : 'Estimated from its name. Updaters, tray icons, and helpers usually have some effect.',
    };
  }

  if (sizeMb === null) return { impact: null, impactReason: null };

  return {
    impact: 'low',
    impactReason: 'Estimated from its name and small size.',
  };
}

/** The name people know: a file in the Startup folder is listed by its file name, usually "Steam.lnk". */
function getStartupDisplayName(runKey, name) {
  return runKey === 'StartupFolder' ? String(name).replace(/\.(?:lnk|url)$/i, '') : String(name);
}

export function enrichStartupItem(rawItem, env = process.env) {
  const parsed = extractStartupExecutablePath(rawItem.command, env);
  const resolvedPath =
    typeof rawItem.executablePath === 'string' && rawItem.executablePath.trim()
      ? rawItem.executablePath.trim()
      : parsed.resolvedPath;
  const targetExists =
    typeof rawItem.targetExists === 'boolean' ? rawItem.targetExists : null;
  const fileSizeBytes =
    typeof rawItem.fileSizeBytes === 'number' && Number.isFinite(rawItem.fileSizeBytes) && rawItem.fileSizeBytes >= 0
      ? rawItem.fileSizeBytes
      : null;
  const publisher =
    typeof rawItem.publisher === 'string' && rawItem.publisher.trim() ? rawItem.publisher.trim() : null;
  const fileDescription =
    typeof rawItem.fileDescription === 'string' && rawItem.fileDescription.trim()
      ? rawItem.fileDescription.trim()
      : null;

  const displayName = rawItem.displayName || getStartupDisplayName(rawItem.runKey, rawItem.name);

  const { impact, impactReason } = classifyStartupImpact({
    name: displayName,
    command: rawItem.command,
    resolvedPath,
    targetExists,
    fileSizeBytes,
    publisher,
    fileDescription,
    isShellHost: parsed.isShellHost,
  });

  const sigInfo = normalizeAuthenticodeStatus(rawItem.signatureStatus, rawItem.signerSubject);
  const signerName =
    typeof rawItem.signerName === 'string' && rawItem.signerName.trim()
      ? rawItem.signerName.trim()
      : sigInfo.signerName;

  return {
    id: rawItem.id,
    scope: rawItem.scope,
    runKey: rawItem.runKey || 'Run',
    name: rawItem.name,
    displayName,
    command: rawItem.command,
    enabled: Boolean(rawItem.enabled),
    requiresAdmin: Boolean(rawItem.requiresAdmin),
    executablePath: resolvedPath,
    targetExists,
    fileSizeBytes,
    publisher,
    fileDescription,
    signatureStatus: sigInfo.signatureStatus,
    signerName,
    impact,
    impactReason,
  };
}

// Where Windows finds startup apps: a registry key, or one of its two Startup folders (by .NET name).
// `approvedPath` is where it keeps the on/off flag for each of them.
const STARTUP_LOCATIONS = [
  {
    scope: 'HKCU',
    runKey: 'Run',
    source: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
    approvedPath:
      'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run',
  },
  {
    scope: 'HKCU',
    runKey: 'StartupFolder',
    source: 'Startup',
    approvedPath:
      'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder',
  },
  {
    scope: 'HKLM',
    runKey: 'Run',
    source: 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run',
    approvedPath:
      'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run',
  },
  {
    scope: 'HKLM',
    runKey: 'Run32',
    source: 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run',
    approvedPath:
      'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run32',
  },
  {
    scope: 'HKLM',
    runKey: 'StartupFolder',
    source: 'CommonStartup',
    approvedPath:
      'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\StartupFolder',
  },
];

// Windows opens every file in a Startup folder, except hidden system files such as desktop.ini.
const STARTUP_FILES_PS = `
    function Get-StartupFiles($folderName) {
      $folder = [Environment]::GetFolderPath($folderName)
      if (-not $folder -or -not (Test-Path -LiteralPath $folder)) { return }
      $skipped = [IO.FileAttributes]'Hidden, System'
      Get-ChildItem -LiteralPath $folder -File -Force -ErrorAction Stop |
        Where-Object { ($_.Attributes -band $skipped) -ne $skipped }
    }
`;

const MAX_STARTUP_SIG_CACHE = 500;
const startupSigCache = new Map();
let startupItemsInFlight = null;

export async function getStartupItems() {
  if (startupItemsInFlight) return startupItemsInFlight;
  const run = getStartupItemsImpl();
  startupItemsInFlight = run;
  try {
    return await run;
  } finally {
    if (startupItemsInFlight === run) startupItemsInFlight = null;
  }
}

async function getStartupItemsImpl() {
  const personalBlocked = Boolean(await getPersonalFeaturesBlock());
  const locations = STARTUP_LOCATIONS.filter((l) => !personalBlocked || l.scope !== 'HKCU');
  const seedSigLines = [];
  for (const [k, v] of startupSigCache.entries()) {
    const safeKey = escapePsSingleQuoted(k);
    const safeStatus = v.status ? `'${escapePsSingleQuoted(String(v.status))}'` : '$null';
    const safeSubject = v.subject ? `'${escapePsSingleQuoted(String(v.subject))}'` : '$null';
    const safeMtime = escapePsSingleQuoted(String(v.mtime || ''));
    const safeSize = Number.isFinite(v.size) ? Math.trunc(v.size) : -1;
    seedSigLines.push(
      `$sigCache['${safeKey}'] = @{ status = ${safeStatus}; subject = ${safeSubject}; size = [int64]${safeSize}; mtime = '${safeMtime}' }`
    );
  }
  const script = `
    ${STARTUP_FILES_PS}
    $shellHosts = @('cmd','powershell','pwsh','wscript','cscript','rundll32','mshta','regsvr32','msiexec','explorer')
    function Resolve-StartupPath([string]$cmd) {
      if ([string]::IsNullOrWhiteSpace($cmd)) { return $null }
      $raw = $cmd.Trim()
      $cand = ''
      if ($raw.StartsWith('"')) {
        $end = $raw.IndexOf('"', 1)
        $cand = if ($end -gt 1) { $raw.Substring(1, $end - 1).Trim() } else { $raw.Substring(1).Trim() }
      } else {
        $firstToken = ($raw -split '\\s+', 2)[0].Trim()
        $expandedFirst = [Environment]::ExpandEnvironmentVariables($firstToken).Trim()
        $firstBase = ''
        try { $firstBase = [System.IO.Path]::GetFileName($expandedFirst).ToLowerInvariant() } catch {}
        $firstBaseNoExt = if ($firstBase.EndsWith('.exe')) { $firstBase.Substring(0, $firstBase.Length - 4) } else { $firstBase }
        if ($shellHosts -contains $firstBaseNoExt) {
          $cand = $firstToken
          if ($expandedFirst -match '^[A-Za-z]:[\\\\/]' -and -not $firstBase.EndsWith('.exe') -and [System.IO.File]::Exists($expandedFirst + '.exe')) {
            $cand = $firstToken + '.exe'
          }
        } elseif ($raw -match '^(.+?\\.(?:exe|com|bat|cmd|msc|vbs|ps1))(?=$|\\s|/|\\-)') {
          $cand = $Matches[1].Trim()
        } else {
          $cand = $firstToken
        }
      }
      if ([string]::IsNullOrWhiteSpace($cand)) { return $null }
      $expanded = [Environment]::ExpandEnvironmentVariables($cand).Trim()
      if ($expanded -match '^[A-Za-z]:[\\\\/]') { return $expanded }
      return $null
    }

    $sigCache = @{}
    ${seedSigLines.join('\n    ')}
    $shell = New-Object -ComObject Shell.Application

    # What a shortcut opens. For any other file, and for a shortcut without a file behind it, the file itself.
    function Get-StartupFileCommand($file) {
      try {
        $link = $shell.NameSpace($file.DirectoryName).ParseName($file.Name).GetLink
        if ($link.Path) { return ('"' + $link.Path + '" ' + $link.Arguments).Trim() }
      } catch {}
      return '"' + $file.FullName + '"'
    }

    function Read-RunScope($scope, $runKey, $source, $approvedPath) {
      $items = @()
      $props = if ($runKey -eq 'StartupFolder') {
        try {
          foreach ($file in @(Get-StartupFiles $source)) {
            @{ Name = $file.Name; Value = (Get-StartupFileCommand $file) }
          }
        } catch { @() }
      } elseif (Test-Path -LiteralPath $source) {
        (Get-ItemProperty -LiteralPath $source -ErrorAction SilentlyContinue).PSObject.Properties
      }
      $approvedItem = $null
      $approvedNames = @()
      if (Test-Path -LiteralPath $approvedPath) {
        $approvedItem = Get-Item -LiteralPath $approvedPath -ErrorAction SilentlyContinue
        if ($null -ne $approvedItem) {
          $approvedNames = @($approvedItem.GetValueNames())
        }
      }
      $psProviderProps = @('PSPath','PSParentPath','PSChildName','PSDrive','PSProvider')
      foreach ($p in $props) {
        if ($psProviderProps -contains $p.Name) { continue }
        $enabled = $true
        if ($approvedItem -and ($approvedNames -contains $p.Name)) {
          $bytes = $approvedItem.GetValue($p.Name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
          if ($bytes -is [byte[]] -and $bytes.Length -ge 1) {
            # Windows StartupApproved: 0x02 / 0x06 means enabled; odd or 0x03 means disabled
            $enabled = (($bytes[0] -band 1) -eq 0)
          }
        }
        $cmdStr = [string]$p.Value
        $exePath = Resolve-StartupPath $cmdStr
        $fi = $null
        $targetExists = $null
        $fileSizeBytes = $null
        $publisher = $null
        $fileDescription = $null
        $signatureStatus = $null
        $signerSubject = $null
        if ($exePath) {
          try {
            $existsNow = [System.IO.File]::Exists($exePath)
            $targetExists = [bool]$existsNow
            if ($existsNow) {
              $fi = Get-Item -LiteralPath $exePath -Force -ErrorAction SilentlyContinue
              $isStoreAlias = $false
              if ($fi) {
                $isStoreAlias = (($fi.Attributes -band [System.IO.FileAttributes]::ReparsePoint) -ne 0) -and ($fi.Length -eq 0) -and ($exePath -like '*\\Microsoft\\WindowsApps\\*')
                if (-not $isStoreAlias) {
                  $fileSizeBytes = [int64]$fi.Length
                }
                if ($fi.VersionInfo) {
                  if (-not [string]::IsNullOrWhiteSpace($fi.VersionInfo.CompanyName)) {
                    $publisher = [string]$fi.VersionInfo.CompanyName
                  }
                  if (-not [string]::IsNullOrWhiteSpace($fi.VersionInfo.FileDescription)) {
                    $fileDescription = [string]$fi.VersionInfo.FileDescription
                  }
                }
              }
              $sigKey = $exePath.ToLowerInvariant()
              $curMtime = if ($fi) { [string]$fi.LastWriteTimeUtc.Ticks } else { '' }
              $curSize = if ($fi) { [int64]$fi.Length } else { -1 }
              if ($isStoreAlias) {
                # Store App Execution Aliases are 0-byte reparse points that fail Get-AuthenticodeSignature
              } elseif ($sigCache.ContainsKey($sigKey) -and $sigCache[$sigKey].size -eq $curSize -and $sigCache[$sigKey].mtime -eq $curMtime) {
                $cachedSig = $sigCache[$sigKey]
                $signatureStatus = $cachedSig.status
                $signerSubject = $cachedSig.subject
              } elseif ($exePath -notmatch '\\.(?:bat|cmd|lnk|url)$') {
                # Windows has no signatures for the files left out above, and would call them invalid
                try {
                  $sig = Get-AuthenticodeSignature -LiteralPath $exePath -ErrorAction Stop
                  if ($sig) {
                    $signatureStatus = [string]$sig.Status
                    if ($sig.SignerCertificate -and $sig.SignerCertificate.Subject) {
                      $signerSubject = [string]$sig.SignerCertificate.Subject
                    }
                  }
                } catch {}
                if ($signatureStatus -and $signatureStatus -ne 'UnknownError') {
                  $sigCache[$sigKey] = @{ status = $signatureStatus; subject = $signerSubject; size = $curSize; mtime = $curMtime }
                }
              }
            }
          } catch { }
        }
        $idPrefix = if ($runKey -eq 'Run') { $scope } else { "$scope::$runKey" }
        $items += [PSCustomObject]@{
          id = "$idPrefix::$($p.Name)"
          scope = $scope
          runKey = $runKey
          name = $p.Name
          command = $cmdStr
          enabled = $enabled
          requiresAdmin = ($scope -eq 'HKLM')
          executablePath = $exePath
          targetExists = $targetExists
          fileSizeBytes = $fileSizeBytes
          fileMtimeTicks = if ($fi) { [string]$fi.LastWriteTimeUtc.Ticks } else { $null }
          publisher = $publisher
          fileDescription = $fileDescription
          signatureStatus = $signatureStatus
          signerSubject = $signerSubject
        }
      }
      return $items
    }

    $all = @()
    ${locations
      .map((l) => `$all += Read-RunScope '${l.scope}' '${l.runKey}' '${l.source}' '${l.approvedPath}'`)
      .join('\n    ')}
    $all | ConvertTo-Json -Depth 3 -Compress
  `;

  const [res, storeApps] = await Promise.all([
    runPowerShellJson(script, { timeoutMs: 20000 }),
    personalBlocked ? [] : getStoreStartupApps(),
  ]);
  if (!res.ok) {
    return { ok: false, items: [], error: res.error };
  }
  const rawStartup = [res.data ?? []].flat();
  for (const item of rawStartup) {
    if (
      item &&
      typeof item.executablePath === 'string' &&
      typeof item.fileSizeBytes === 'number' &&
      typeof item.fileMtimeTicks === 'string' &&
      item.fileMtimeTicks &&
      item.signatureStatus &&
      item.signatureStatus !== 'UnknownError'
    ) {
      const key = item.executablePath.toLowerCase();
      if (startupSigCache.size >= MAX_STARTUP_SIG_CACHE && !startupSigCache.has(key)) {
        startupSigCache.clear();
      }
      startupSigCache.set(key, {
        status: item.signatureStatus,
        subject: item.signerSubject ?? null,
        size: item.fileSizeBytes,
        mtime: item.fileMtimeTicks,
      });
    }
  }
  return {
    ok: true,
    items: [...rawStartup, ...(storeApps ?? [])].map((item) => enrichStartupItem(item)),
    storeAppsRead: storeApps !== null,
  };
}

async function readStartupFlag(name, locations) {
  const candidates = locations
    .map((l) => `@{ runKey = '${l.runKey}'; source = '${l.source}'; approvedPath = '${l.approvedPath}' }`)
    .join(', ');
  const res = await runPowerShellJson(
    `
    ${STARTUP_FILES_PS}
    $entryName = '${escapePsSingleQuoted(name)}'
    $matched = $null
    foreach ($c in @(${candidates})) {
      $names = if ($c.runKey -eq 'StartupFolder') {
        Get-StartupFiles $c.source | ForEach-Object { $_.Name }
      } elseif (Test-Path -LiteralPath $c.source) {
        (Get-Item -LiteralPath $c.source -ErrorAction Stop).GetValueNames()
      }
      if ($names -contains $entryName) {
        $matched = $c
        break
      }
    }

    if ($null -eq $matched) {
      [PSCustomObject]@{ found = $false } | ConvertTo-Json -Compress
      return
    }

    $hadApproved = $false
    $prevBytes = $null
    $priorEnabled = $true

    if (Test-Path -LiteralPath $matched.approvedPath) {
      $appItem = Get-Item -LiteralPath $matched.approvedPath -ErrorAction Stop
      if ($appItem.GetValueNames() -contains $entryName) {
        $rawBytes = $appItem.GetValue($entryName)
        if ($rawBytes -isnot [byte[]]) { throw 'The current on/off flag of this startup entry could not be read.' }
        $hadApproved = $true
        $prevBytes = @($rawBytes | ForEach-Object { [int]$_ })
        if ($rawBytes.Length -ge 1) { $priorEnabled = (($rawBytes[0] -band 1) -eq 0) }
      }
    }

    [PSCustomObject]@{
      found = $true
      runKey = $matched.runKey
      hadApprovedValue = $hadApproved
      previousBytes = $prevBytes
      priorEnabled = $priorEnabled
    } | ConvertTo-Json -Depth 3 -Compress
    `,
    { timeoutMs: 8000 }
  );
  if (!res.ok || !res.data) {
    return { ok: false, error: res.error || 'Could not read the startup entry.' };
  }
  const { found, runKey, hadApprovedValue, previousBytes, priorEnabled } = res.data;
  return {
    ok: true,
    found: Boolean(found),
    runKey: runKey || 'Run',
    hadApprovedValue: Boolean(hadApprovedValue),
    previousBytes: hadApprovedValue ? [previousBytes ?? []].flat() : null,
    enabled: Boolean(priorEnabled),
  };
}

export async function toggleStartupItem(
  { scope, name, enabled, runKey = undefined, hadApprovedValue = undefined, previousBytes = undefined },
  { skipAudit = false } = {}
) {
  const normalizedScope = scope === 'HKLM32' ? 'HKLM' : scope;
  const requestedRunKey = scope === 'HKLM32' ? 'Run32' : runKey;
  if (normalizedScope !== 'HKCU' && normalizedScope !== 'HKLM') {
    return { ok: false, error: 'Invalid startup scope (must be HKCU or HKLM).' };
  }
  const locations = STARTUP_LOCATIONS.filter(
    (l) => l.scope === normalizedScope && (!requestedRunKey || l.runKey === requestedRunKey)
  );
  if (locations.length === 0) {
    return { ok: false, error: 'RigPulse cannot turn this kind of startup app on or off.' };
  }
  const cleanName = String(name || '').trim();
  if (!cleanName || cleanName.length > 180) {
    return { ok: false, error: 'Invalid startup entry name.' };
  }

  const startupLockKey = `${normalizedScope}::${cleanName.toLowerCase()}`;
  if (inFlightStartups.has(startupLockKey)) {
    return { ok: false, error: `Startup entry "${cleanName}" is already being updated.` };
  }
  inFlightStartups.add(startupLockKey);
  try {
    const isAdmin = await checkIsAdmin();
    if (normalizedScope === 'HKLM' && !isAdmin) {
      return {
        ok: false,
        error: 'Machine-wide (HKLM) startup entries require running DGC_RigPulse as Administrator.',
      };
    }
    let accountSid = null;
    if (normalizedScope === 'HKCU' && !skipAudit) {
      const blocked = await getPersonalFeaturesBlock();
      if (blocked) return blocked;
      accountSid = await getServiceAccountSid();
    }

    const targetEnabled = Boolean(enabled);

    // An undo puts back exactly what was there: the saved bytes, or no flag at all.
    let writeActionPs;
    if (skipAudit && hadApprovedValue === false) {
      writeActionPs = `
      if (Test-Path -LiteralPath $approvedPath) {
        $item = Get-Item -LiteralPath $approvedPath -ErrorAction Stop
        if ($item.GetValueNames() -contains $entryName) {
          Remove-ItemProperty -LiteralPath $approvedPath -Name $entryName -ErrorAction Stop
        }
      }
    `;
    } else {
      let bytesPs;
      if (skipAudit && Array.isArray(previousBytes)) {
        if (previousBytes.some((b) => !Number.isInteger(b) || b < 0 || b > 255)) {
          return { ok: false, error: 'Invalid saved StartupApproved byte array.' };
        }
        bytesPs =
          previousBytes.length === 0
            ? '$bytes = [byte[]]@()'
            : `$bytes = [byte[]](${previousBytes.join(',')})`;
      } else {
        // Standard 12-byte Windows StartupApproved payload:
        // Enabled:  02 00 00 00 00 00 00 00 00 00 00 00
        // Disabled: 03 00 00 00 <8-byte timestamp>
        bytesPs = targetEnabled
          ? '$bytes = [byte[]](2,0,0,0,0,0,0,0,0,0,0,0)'
          : '$ft = [BitConverter]::GetBytes([DateTime]::UtcNow.ToFileTimeUtc())\n      $bytes = [byte[]]([byte[]](3,0,0,0) + $ft)';
      }
      writeActionPs = `
      if (-not (Test-Path -LiteralPath $approvedPath)) {
        New-Item -Path $approvedPath -Force | Out-Null
      }
      ${bytesPs}
      Set-ItemProperty -LiteralPath $approvedPath -Name $entryName -Value $bytes -Type Binary -ErrorAction Stop
    `;
    }

    const before = await readStartupFlag(cleanName, locations);
    if (!before.ok) return { ok: false, error: before.error };
    if (!before.found) {
      return { ok: false, error: `Windows no longer lists "${cleanName}" as a startup app.` };
    }

    const location = locations.find((l) => l.runKey === before.runKey);
    const done = {
      ok: true,
      scope: normalizedScope,
      runKey: location.runKey,
      name: cleanName,
      enabled: targetEnabled,
    };
    if (!skipAudit && before.enabled === targetEnabled) {
      return { ...done, unchanged: true };
    }

    const change = async () => {
      const res = await runPowerShell(
        `
      $entryName = '${escapePsSingleQuoted(cleanName)}'
      $approvedPath = '${location.approvedPath}'
      ${writeActionPs}
      'OK'
      `,
        { timeoutMs: 8000 }
      );
      if (!res.ok) {
        return { ok: false, error: res.stderr || 'Failed to update StartupApproved registry flag.' };
      }
      return done;
    };
    if (skipAudit) return await change();

    return await makeRecordedChange(
      {
        category: 'startup',
        action: 'toggle-startup',
        target: `${normalizedScope}\\${location.runKey}\\${cleanName}`,
        summary: `${targetEnabled ? 'Enabled' : 'Disabled'} startup item "${getStartupDisplayName(location.runKey, cleanName)}" (${normalizedScope})`,
        before: {
          scope: normalizedScope,
          runKey: location.runKey,
          name: cleanName,
          enabled: before.enabled,
          hadApprovedValue: before.hadApprovedValue,
          previousBytes: before.previousBytes,
          ...(accountSid ? { accountSid } : {}),
        },
        after: {
          scope: normalizedScope,
          runKey: location.runKey,
          name: cleanName,
          enabled: targetEnabled,
        },
        reversible: true,
      },
      {
        change,
        isUnchanged: async () => {
          const now = await readStartupFlag(cleanName, [location]);
          return (
            now.ok && now.found && String(now.previousBytes) === String(before.previousBytes)
          );
        },
      }
    );
  } finally {
    inFlightStartups.delete(startupLockKey);
  }
}

function normalizeDetectedRegistryValue(detected, expectedKind = 'DWord') {
  const exists = Boolean(detected?.exists);
  const rawValue = exists ? detected.value : null;
  const isNumericKind =
    detected?.kind === 'DWord' ||
    detected?.kind === 'QWord' ||
    (detected?.kind == null && typeof rawValue === 'number');
  const parsedNum =
    isNumericKind &&
    rawValue !== null &&
    rawValue !== '' &&
    typeof rawValue !== 'boolean' &&
    typeof rawValue !== 'object' &&
    Number.isSafeInteger(Number(rawValue))
      ? Number(rawValue)
      : null;
  const currentValue = parsedNum !== null ? parsedNum : rawValue;
  const kindMatches = detected?.kind == null ? true : detected.kind === expectedKind;
  return { exists, currentValue, kindMatches };
}

export function evaluateTweakRegistryState(tweak, primaryDetected, companionDetectedMap, { isAdmin = false } = {}) {
  const expectedKind = tweak.registryKind || 'DWord';
  const primary = normalizeDetectedRegistryValue(primaryDetected, expectedKind);
  let isOptimized = primary.exists
    ? primary.kindMatches && primary.currentValue === tweak.recommendedValue
    : Boolean(tweak.onByDefault);

  const companionStates = (tweak.companionValues || []).map((c, idx) => {
    const det = companionDetectedMap?.get(`${tweak.id}::c${idx}`) ?? null;
    const norm = normalizeDetectedRegistryValue(det, c.registryKind || 'DWord');
    const compOptimized =
      c.recommendedValue === null
        ? !norm.exists
        : norm.exists && norm.kindMatches && norm.currentValue === c.recommendedValue;
    const enforced = !c.requiresAdmin || isAdmin;
    if (enforced && !compOptimized) {
      isOptimized = false;
    }
    return {
      registryPath: c.registryPath,
      valueName: c.valueName,
      requiresAdmin: Boolean(c.requiresAdmin),
      enforced,
      exists: norm.exists,
      currentValue: norm.currentValue,
      recommendedValue: c.recommendedValue,
      isOptimized: compOptimized,
    };
  });

  return {
    exists: primary.exists,
    currentValue: primary.currentValue,
    isOptimized,
    companionStates,
  };
}

let tweaksStatusInFlight = null;

export async function getTweaksStatus() {
  if (tweaksStatusInFlight) return tweaksStatusInFlight;
  const run = getTweaksStatusImpl();
  tweaksStatusInFlight = run;
  try {
    return await run;
  } finally {
    if (tweaksStatusInFlight === run) tweaksStatusInFlight = null;
  }
}

async function getTweaksStatusImpl() {
  const [isAdmin, personalBlocked] = await Promise.all([
    checkIsAdmin(),
    getPersonalFeaturesBlock().then(Boolean),
  ]);
  const osInfo = getWindowsOsInfo();
  const visibleTweaks = CURATED_TWEAKS.filter((t) => !personalBlocked || !isPersonalTweak(t));
  const querySpecs = [];
  for (const t of visibleTweaks) {
    querySpecs.push({ id: t.id, path: t.registryPath, name: t.valueName });
    if (Array.isArray(t.companionValues)) {
      t.companionValues.forEach((c, idx) => {
        querySpecs.push({ id: `${t.id}::c${idx}`, path: c.registryPath, name: c.valueName });
      });
    }
  }
  const specsJson = escapePsSingleQuoted(JSON.stringify(querySpecs));

  const script = `
    $specs = ConvertFrom-Json -InputObject '${specsJson}'
    $results = @(foreach ($s in $specs) {
      $val = $null
      $exists = $false
      $kind = $null
      if (Test-Path -LiteralPath $s.path) {
        try {
          $regItem = Get-Item -LiteralPath $s.path -ErrorAction Stop
          if ($regItem.GetValueNames() -contains $s.name) {
            $exists = $true
            $val = $regItem.GetValue($s.name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
            $kind = $regItem.GetValueKind($s.name).ToString()
            if ($kind -eq 'QWord' -and $null -ne $val) { $val = [string]$val }
          }
        } catch {
          $item = Get-ItemProperty -LiteralPath $s.path -Name $s.name -ErrorAction SilentlyContinue
          if ($null -ne $item) {
            $val = $item.($s.name)
            if ($val -is [int64] -or $val -is [uint64]) {
              $kind = 'QWord'
              $val = [string]$val
            }
            $exists = $true
          }
        }
      }
      [PSCustomObject]@{ id = $s.id; exists = $exists; value = $val; kind = $kind }
    })
    $results | ConvertTo-Json -Depth 3 -Compress
  `;
  const res = await runPowerShellJson(script, { timeoutMs: 10000 });
  if (!res.ok) {
    return {
      ok: false,
      isAdmin,
      osInfo,
      tweaks: [],
      error: res.error || 'Failed to read Windows registry tweak states.',
    };
  }
  const rawList = res.data ? (Array.isArray(res.data) ? res.data : [res.data]) : [];
  const byId = new Map(rawList.map((r) => [r.id, r]));

  const tweaks = visibleTweaks.map((t) => {
    const evaluated = evaluateTweakRegistryState(t, byId.get(t.id), byId, { isAdmin });
    const compat = evaluateTweakCompatibility(t, osInfo.build);
    return {
      ...t,
      currentValue: evaluated.currentValue,
      exists: evaluated.exists,
      isOptimized: evaluated.isOptimized,
      ...(evaluated.companionStates.length > 0 ? { companionStates: evaluated.companionStates } : {}),
      supported: compat.supported,
      unsupportedReason: compat.unsupportedReason,
      canApply: compat.supported && (!t.requiresAdmin || isAdmin),
    };
  });

  return { ok: true, isAdmin, osInfo, tweaks };
}

const ALLOWED_REGISTRY_KINDS = new Set([
  'DWord',
  'QWord',
  'String',
  'ExpandString',
  'MultiString',
  'Binary',
]);

function buildRegistryWriteExpression(targetValue, explicitKind) {
  const kind = explicitKind === undefined ? 'DWord' : explicitKind;
  if (typeof kind !== 'string' || !ALLOWED_REGISTRY_KINDS.has(kind)) {
    return { ok: false, error: `Unsupported registry value kind "${String(explicitKind)}".` };
  }
  if (kind === 'String' || kind === 'ExpandString') {
    if (typeof targetValue !== 'string') {
      return { ok: false, error: `Target registry ${kind} value must be a string.` };
    }
    const strVal = escapePsSingleQuoted(targetValue);
    return { ok: true, expr: `New-ItemProperty -LiteralPath $regPath -Name $regName -Value '${strVal}' -PropertyType ${kind} -Force -ErrorAction Stop | Out-Null` };
  }
  if (kind === 'MultiString') {
    const arr = Array.isArray(targetValue)
      ? targetValue
      : typeof targetValue === 'string'
        ? [targetValue]
        : null;
    if (!arr || arr.some((s) => typeof s !== 'string')) {
      return { ok: false, error: 'Target registry MultiString value must be a string or array of strings.' };
    }
    const items = arr.map((s) => `'${escapePsSingleQuoted(s)}'`).join(', ');
    return { ok: true, expr: `New-ItemProperty -LiteralPath $regPath -Name $regName -Value ([string[]]@(${items})) -PropertyType MultiString -Force -ErrorAction Stop | Out-Null` };
  }
  if (kind === 'Binary') {
    if (!Array.isArray(targetValue)) {
      return { ok: false, error: 'Binary registry rollback value must be a byte array.' };
    }
    const bytes = [];
    for (const b of targetValue) {
      if (typeof b !== 'number' || !Number.isInteger(b) || b < 0 || b > 255) {
        return { ok: false, error: 'Binary registry rollback value contains invalid byte entries.' };
      }
      bytes.push(b);
    }
    const byteLiteral = bytes.length === 0 ? '([byte[]]@())' : `([byte[]](${bytes.join(',')}))`;
    return { ok: true, expr: `New-ItemProperty -LiteralPath $regPath -Name $regName -Value ${byteLiteral} -PropertyType Binary -Force -ErrorAction Stop | Out-Null` };
  }
  if (kind === 'QWord') {
    if (typeof targetValue === 'number') {
      if (!Number.isSafeInteger(targetValue)) {
        return { ok: false, error: 'Target registry QWORD must be a safe integer.' };
      }
      return { ok: true, expr: `New-ItemProperty -LiteralPath $regPath -Name $regName -Value ${targetValue} -PropertyType QWord -Force -ErrorAction Stop | Out-Null` };
    }
    if (typeof targetValue === 'string' && /^-?\d+$/.test(targetValue.trim())) {
      const bi = BigInt(targetValue.trim());
      if (bi < -9223372036854775808n || bi > 18446744073709551615n) {
        return { ok: false, error: 'Target registry QWORD is out of 64-bit integer range.' };
      }
      const valueExpr =
        bi > 9223372036854775807n
          ? `([BitConverter]::ToInt64([BitConverter]::GetBytes([uint64]::Parse('${bi.toString()}')), 0))`
          : `([int64]::Parse('${bi.toString()}'))`;
      return { ok: true, expr: `New-ItemProperty -LiteralPath $regPath -Name $regName -Value ${valueExpr} -PropertyType QWord -Force -ErrorAction Stop | Out-Null` };
    }
    return { ok: false, error: 'Target registry QWORD must be an integer.' };
  }
  if (
    typeof targetValue !== 'number' ||
    !Number.isInteger(targetValue) ||
    targetValue < -2147483648 ||
    targetValue > 4294967295
  ) {
    return { ok: false, error: 'Target registry DWORD must be a 32-bit integer.' };
  }
  const valueExpr =
    targetValue > 2147483647
      ? `([BitConverter]::ToInt32([BitConverter]::GetBytes([uint32]${targetValue}), 0))`
      : `${targetValue}`;
  return { ok: true, expr: `New-ItemProperty -LiteralPath $regPath -Name $regName -Value ${valueExpr} -PropertyType DWord -Force -ErrorAction Stop | Out-Null` };
}

function buildSingleRegistryWriteBlock(registryPath, valueName, targetValue, explicitKind) {
  const p = escapePsSingleQuoted(registryPath);
  const v = escapePsSingleQuoted(valueName);
  if (targetValue === null) {
    return {
      ok: true,
      block: `
      if (Test-Path -LiteralPath '${p}') {
        $item = Get-Item -LiteralPath '${p}' -ErrorAction Stop
        if ($item.GetValueNames() -contains '${v}') {
          Remove-ItemProperty -LiteralPath '${p}' -Name '${v}' -ErrorAction Stop
        }
      }`,
    };
  }
  const built = buildRegistryWriteExpression(targetValue, explicitKind);
  if (!built.ok) return built;
  return {
    ok: true,
    block: `
      $regPath = '${p}'
      $regName = '${v}'
      if (-not (Test-Path -LiteralPath $regPath)) {
        New-Item -Path $regPath -Force -ErrorAction Stop | Out-Null
      }
      ${built.expr}`,
  };
}

async function readRegistryValues(specs) {
  const res = await runPowerShellJson(
    `
      $specs = ConvertFrom-Json -InputObject '${escapePsSingleQuoted(JSON.stringify(specs))}'
      $out = @(foreach ($s in $specs) {
        $exists = $false; $val = $null; $kind = $null
        if (Test-Path -LiteralPath $s.path) {
          try {
            $regItem = Get-Item -LiteralPath $s.path -ErrorAction Stop
            if ($regItem.GetValueNames() -contains $s.name) {
              $exists = $true
              $val = $regItem.GetValue($s.name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
              $kind = $regItem.GetValueKind($s.name).ToString()
              if ($kind -eq 'QWord' -and $null -ne $val) { $val = [string]$val }
            }
          } catch {
            $item = Get-ItemProperty -LiteralPath $s.path -Name $s.name -ErrorAction SilentlyContinue
            if ($null -ne $item) {
              $exists = $true
              $val = $item.($s.name)
              if ($val -is [int64] -or $val -is [uint64]) {
                $kind = 'QWord'
                $val = [string]$val
              }
            }
          }
        }
        [PSCustomObject]@{ key = $s.key; exists = $exists; value = $val; kind = $kind }
      })
      $out | ConvertTo-Json -Depth 4 -Compress
      `,
    { timeoutMs: 7000 }
  );
  if (!res.ok || !res.data) {
    return { ok: false, error: res.error };
  }
  const rows = Array.isArray(res.data) ? res.data : [res.data];
  return { ok: true, byKey: new Map(rows.map((r) => [r.key, r])) };
}

/** Whether a registry value that was just read is the saved one (null means "not set"). */
function isRegistryValue(read, saved) {
  if (!read) return false;
  if (saved === null || saved === undefined) return !read.exists;
  return Boolean(read.exists) && JSON.stringify(read.value) === JSON.stringify(saved);
}

export async function applyTweak(
  tweakId,
  mode = 'recommended',
  {
    skipAudit = false,
    explicitValue = undefined,
    explicitKind = undefined,
    explicitCompanions = undefined,
    legacyTargetOverride = undefined,
    expectedAfter = undefined,
  } = {}
) {
  const tweak = CURATED_TWEAKS.find((t) => t.id === tweakId);
  if (!tweak) {
    return { ok: false, error: `Unknown tweak ID "${tweakId}".` };
  }

  if (inFlightTweaks.has(tweak.id)) {
    return { ok: false, error: `Tweak "${tweak.title}" is already being modified.` };
  }
  inFlightTweaks.add(tweak.id);
  try {
  if (!skipAudit) {
    const compat = evaluateTweakCompatibility(tweak);
    if (!compat.supported) {
      return {
        ok: false,
        error: compat.unsupportedReason || `"${tweak.title}" is not supported on this Windows build.`,
      };
    }
  }

  const isAdmin = await checkIsAdmin();
  if (tweak.requiresAdmin && !isAdmin) {
    return {
      ok: false,
      error: `"${tweak.title}" modifies HKLM and requires running DGC_RigPulse as Administrator.`,
    };
  }
  let accountSid = null;
  if (isPersonalTweak(tweak) && !skipAudit) {
    const blocked = await getPersonalFeaturesBlock();
    if (blocked) return blocked;
    accountSid = await getServiceAccountSid();
  }

  // Resolve companion registry operations strictly against this tweak's allowlist
  const allowedCompanions = Array.isArray(tweak.companionValues) ? tweak.companionValues : [];
  let primaryPath = tweak.registryPath;
  let primaryValueName = tweak.valueName;

  if (skipAudit && legacyTargetOverride) {
    const legacyMatch = allowedCompanions.find(
      (c) =>
        c.registryPath === legacyTargetOverride.registryPath &&
        c.valueName === legacyTargetOverride.valueName
    );
    if (!legacyMatch) {
      return { ok: false, error: 'Legacy rollback target is not allowlisted for this tweak.' };
    }
    if (legacyMatch.requiresAdmin && !isAdmin) {
      return { ok: false, error: `Reverting "${tweak.title}" requires Administrator privileges.` };
    }
    primaryPath = legacyMatch.registryPath;
    primaryValueName = legacyMatch.valueName;
  }

  let companionOps = [];
  if (skipAudit && Array.isArray(explicitCompanions)) {
    for (const saved of explicitCompanions) {
      const match = allowedCompanions.find(
        (c) => c.registryPath === saved?.registryPath && c.valueName === saved?.valueName
      );
      if (!match) {
        return {
          ok: false,
          error: `Rollback companion key "${String(saved?.registryPath)}\\${String(saved?.valueName)}" is not allowlisted for "${tweak.id}".`,
        };
      }
      if (match.requiresAdmin && !isAdmin) {
        return {
          ok: false,
          error: `Reverting "${tweak.title}" requires Administrator privileges to restore ${match.valueName}.`,
        };
      }
      if (saved.exists && (saved.value === null || saved.value === undefined)) {
        return {
          ok: false,
          error: `Saved rollback state for companion "${match.valueName}" is missing its original value.`,
        };
      }
      companionOps.push({
        registryPath: match.registryPath,
        valueName: match.valueName,
        targetValue: saved.exists ? saved.value : null,
        explicitKind: saved.exists ? (saved.kind || match.registryKind || 'DWord') : undefined,
      });
    }
  } else if (!(skipAudit && explicitValue !== undefined)) {
    companionOps = allowedCompanions
      .filter((c) => !c.requiresAdmin || isAdmin)
      .map((c) => ({
        registryPath: c.registryPath,
        valueName: c.valueName,
        targetValue: mode === 'recommended' ? c.recommendedValue : c.defaultValue,
        explicitKind: c.registryKind || 'DWord',
      }));
  }

  // Read current state first for exact rollback fidelity (primary + all active companion keys)
  let beforeState = { exists: false, value: null, kind: null };
  let companionsBefore = [];
  const readSpecs = [
    { key: 'primary', path: primaryPath, name: primaryValueName },
    ...companionOps.map((c, idx) => ({ key: `c${idx}`, path: c.registryPath, name: c.valueName })),
  ];
  if (!skipAudit) {
    const read = await readRegistryValues(readSpecs);
    if (!read.ok) {
      return {
        ok: false,
        error:
          read.error ||
          `Could not safely read current registry value for "${tweak.title}" before applying tweak.`,
      };
    }
    const readByKey = read.byKey;
    const primaryRead = readByKey.get('primary');
    if (
      !primaryRead ||
      (primaryRead.exists && (primaryRead.value === null || primaryRead.value === undefined))
    ) {
      return {
        ok: false,
        error: `Existing registry value for "${tweak.title}" could not be read reliably; refused to modify without a revertible backup.`,
      };
    }
    beforeState = primaryRead;

    for (let idx = 0; idx < companionOps.length; idx += 1) {
      const c = companionOps[idx];
      const cRead = readByKey.get(`c${idx}`);
      if (!cRead || (cRead.exists && (cRead.value === null || cRead.value === undefined))) {
        return {
          ok: false,
          error: `Existing companion registry value "${c.valueName}" could not be read reliably; refused to modify without a revertible backup.`,
        };
      }
      companionsBefore.push({
        registryPath: c.registryPath,
        valueName: c.valueName,
        exists: Boolean(cRead.exists),
        value: cRead.exists ? cRead.value : null,
        kind: cRead.exists ? (cRead.kind || null) : null,
      });
    }
  }
  const targetValue =
    explicitValue !== undefined
      ? explicitValue
      : mode === 'recommended'
        ? tweak.recommendedValue
        : tweak.defaultValue;

  // Before an undo: every value should still be what RigPulse left, or already be what it was before.
  if (skipAudit && expectedAfter) {
    const now = await readRegistryValues(readSpecs);
    const left = [
      expectedAfter.value,
      ...companionOps.map(
        (c) =>
          (expectedAfter.companions ?? []).find(
            (a) => a.registryPath === c.registryPath && a.valueName === c.valueName
          )?.value
      ),
    ];
    const restored = [targetValue, ...companionOps.map((c) => c.targetValue)];
    const isKnown =
      now.ok &&
      readSpecs.every(({ key }, idx) => {
        const read = now.byKey.get(key);
        return isRegistryValue(read, left[idx]) || isRegistryValue(read, restored[idx]);
      });
    if (!isKnown) {
      return {
        ok: false,
        needsConfirm: true,
        error: `${now.ok ? `"${tweak.title}" has changed since.` : `RigPulse could not check what "${tweak.title}" is set to now.`} Undoing this puts back the setting from before RigPulse changed it.`,
      };
    }
  }

  const writeSteps = [];
  const primaryWrite = buildSingleRegistryWriteBlock(
    primaryPath,
    primaryValueName,
    targetValue,
    explicitKind
  );
  if (!primaryWrite.ok) return { ok: false, error: primaryWrite.error };
  const primaryRollback = !skipAudit
    ? buildSingleRegistryWriteBlock(
        primaryPath,
        primaryValueName,
        beforeState.exists ? beforeState.value : null,
        beforeState.exists ? (beforeState.kind || tweak.registryKind || 'DWord') : undefined
      )
    : null;
  writeSteps.push({
    write: primaryWrite.block,
    rollback: primaryRollback?.ok ? primaryRollback.block : '',
  });

  for (let idx = 0; idx < companionOps.length; idx += 1) {
    const c = companionOps[idx];
    const compWrite = buildSingleRegistryWriteBlock(
      c.registryPath,
      c.valueName,
      c.targetValue,
      c.explicitKind
    );
    if (!compWrite.ok) return { ok: false, error: compWrite.error };
    const prev = companionsBefore[idx];
    const compRollback =
      !skipAudit && prev
        ? buildSingleRegistryWriteBlock(
            c.registryPath,
            c.valueName,
            prev.exists ? prev.value : null,
            prev.exists ? (prev.kind || c.explicitKind || 'DWord') : undefined
          )
        : null;
    writeSteps.push({
      write: compWrite.block,
      rollback: compRollback?.ok ? compRollback.block : '',
    });
  }

  let writeScript;
  if (writeSteps.length > 1 && !skipAudit) {
    const body = writeSteps
      .map((s, idx) => `${s.write}\n      $__appliedCount = ${idx + 1}`)
      .join('\n');
    const rollbackCases = writeSteps
      .map(
        (s, idx) =>
          s.rollback
            ? `      if ($__appliedCount -ge ${idx + 1}) { try { ${s.rollback}\n      } catch {} }`
            : ''
      )
      .reverse()
      .filter(Boolean)
      .join('\n');
    writeScript = `
      $__appliedCount = 0
      try {
        ${body}
      } catch {
        $__err = $_
        ${rollbackCases}
        throw $__err
      }
      'OK'
    `;
  } else {
    writeScript = `${writeSteps.map((s) => s.write).join('\n')}\n'OK'`;
  }

  const change = async () => {
    const writeRes = await runPowerShell(writeScript, { timeoutMs: 8000 });
    if (!writeRes.ok) {
      const isAccessDenied =
        !writeRes.timedOut &&
        /access\s+(?:is\s+)?denied|unauthorized|not allowed|permission/i.test(writeRes.stderr || '');
      return {
        ok: false,
        error:
          (isAccessDenied && tweak.refusedHelp) ||
          writeRes.stderr ||
          tweak.refusedHelp ||
          'Failed to update registry tweak.',
      };
    }
    return { ok: true, tweakId: tweak.id, value: targetValue, rebootRequired: tweak.rebootRequired };
  };
  if (skipAudit) return await change();

  const compNote =
    companionOps.length > 0
      ? ` + ${companionOps.map((c) => `${c.valueName}=${c.targetValue === null ? 'unset' : c.targetValue}`).join(', ')}`
      : '';
  return await makeRecordedChange(
    {
      category: 'tweak',
      action: mode === 'recommended' ? 'apply-tweak' : 'reset-tweak',
      target: tweak.id,
      summary: `${mode === 'recommended' ? 'Applied' : 'Reset'} "${tweak.title}" (${tweak.valueName}: ${beforeState.exists ? beforeState.value : 'unset'} -> ${targetValue === null ? 'unset' : targetValue}${compNote})`,
      before: {
        tweakId: tweak.id,
        exists: Boolean(beforeState.exists),
        value: beforeState.exists ? beforeState.value : null,
        kind: beforeState.exists ? (beforeState.kind || null) : null,
        ...(companionsBefore.length > 0 ? { companions: companionsBefore } : {}),
        ...(accountSid ? { accountSid } : {}),
      },
      after: {
        tweakId: tweak.id,
        value: targetValue,
        ...(companionOps.length > 0
          ? {
              companions: companionOps.map((c) => ({
                registryPath: c.registryPath,
                valueName: c.valueName,
                value: c.targetValue,
              })),
            }
          : {}),
      },
      reversible: true,
    },
    {
      change,
      isUnchanged: async () => {
        const now = await readRegistryValues(readSpecs);
        const old = [beforeState, ...companionsBefore].map((b) => (b.exists ? b.value : null));
        return now.ok && readSpecs.every(({ key }, idx) => isRegistryValue(now.byKey.get(key), old[idx]));
      },
    }
  );
  } finally {
    inFlightTweaks.delete(tweak.id);
  }
}

export async function createRestorePoint(description = 'DGC_RigPulse Safety Checkpoint') {
  const isAdmin = await checkIsAdmin();
  if (!isAdmin) {
    return {
      ok: false,
      error: 'Creating a Windows System Restore Point requires Administrator privileges.',
    };
  }
  const safeDesc = escapePsSingleQuoted(String(description).slice(0, 100));
  const res = await runPowerShellJson(
    `
    $beforeSeq = 0
    $beforeOk = $false
    try {
      $latestBefore = Get-ComputerRestorePoint -ErrorAction Stop | Sort-Object SequenceNumber -Descending | Select-Object -First 1
      if ($latestBefore) { $beforeSeq = [int64]$latestBefore.SequenceNumber }
      $beforeOk = $true
    } catch {}

    $warnMessages = @()
    Checkpoint-Computer -Description '${safeDesc}' -RestorePointType 'MODIFY_SETTINGS' -WarningAction SilentlyContinue -WarningVariable warnMessages -ErrorAction Stop

    $afterSeq = 0
    $afterOk = $false
    try {
      $latestAfter = Get-ComputerRestorePoint -ErrorAction Stop | Sort-Object SequenceNumber -Descending | Select-Object -First 1
      if ($latestAfter) { $afterSeq = [int64]$latestAfter.SequenceNumber }
      $afterOk = $true
    } catch {}

    [PSCustomObject]@{
      beforeSeq = $beforeSeq
      afterSeq = $afterSeq
      beforeOk = $beforeOk
      afterOk = $afterOk
      created = ($beforeOk -and $afterOk -and $afterSeq -gt $beforeSeq)
      warning = ($warnMessages | Out-String).Trim()
    } | ConvertTo-Json -Compress
    `,
    { timeoutMs: 15 * 60 * 1000 } // It can take minutes on a slow drive
  );

  if (!res.ok || !res.data) {
    return {
      ok: false,
      error:
        res.error ||
        'Could not create Restore Point (Windows limits restore points to once per 24h or System Protection may be turned off).',
    };
  }

  if (!res.data.created) {
    if (res.data.beforeOk === false || res.data.afterOk === false) {
      return {
        ok: false,
        error:
          res.data.warning ||
          'Could not verify Windows System Restore Point creation because Get-ComputerRestorePoint failed.',
      };
    }
    return {
      ok: false,
      error:
        res.data.warning ||
        'Windows skipped creating a new restore point (Windows limits restore points to once every 24 hours unless SystemRestorePointCreationFrequency is configured, or System Protection is disabled).',
    };
  }

  await appendAuditEntry({
    category: 'safety',
    action: 'create-restore-point',
    target: 'Windows System Protection',
    summary: `Created System Restore Point "${description}" (#${res.data.afterSeq})`,
    after: { sequenceNumber: res.data.afterSeq },
    reversible: false,
  });

  return { ok: true, description, sequenceNumber: res.data.afterSeq };
}

/** Names the settings that a history entry touches. */
function getAuditSettingKeys(entry) {
  const before = entry.before ?? {};
  switch (entry.action) {
    case 'set-power-plan':
      // Also tied to both plans, because undoing an unlock deletes the plan that it made.
      return ['power-plan', `plan:${before.guid}`, `plan:${entry.after?.guid}`];
    case 'unlock-ultimate-power':
      return [`plan:${before.createdGuid}`];
    case 'toggle-startup':
      return [`startup:${before.scope}:${before.runKey}:${before.name}`.toLowerCase()];
    case 'apply-tweak':
    case 'reset-tweak':
      return [`tweak:${before.tweakId}`];
    case 'set-service-startup':
      return [`service:${before.name}`.toLowerCase()];
    case 'toggle-scheduled-task':
      return [`task:${before.taskPath}${before.taskName}`.toLowerCase()];
    case 'remove-defender-exclusion':
      return [`exclusion:${before.type}:${before.value}`.toLowerCase()];
    case 'toggle-firewall-rule':
      return [`firewall:${before.name}`.toLowerCase()];
    default:
      return [];
  }
}

/**
 * Finds the changes made to the same setting after `entry` that have not been undone yet, newest
 * first. Each one builds on the one before it, so they have to be undone in that order.
 */
export function findNewerChanges(entries, entry) {
  const keys = new Set(getAuditSettingKeys(entry));
  const newer = [];
  // The history is saved newest first, so this walks from the entry up to the latest change.
  for (let i = entries.findIndex((e) => e?.id === entry.id) - 1; i >= 0; i -= 1) {
    const other = entries[i];
    if (!other?.reversible || other.status === 'reverted') continue;
    // A personal setting on another Windows account is a different setting
    const accounts = [entry, other].map((e) => e.before?.accountSid);
    if (accounts.every(Boolean) && accounts[0] !== accounts[1]) continue;
    const otherKeys = getAuditSettingKeys(other);
    if (!otherKeys.some((k) => keys.has(k))) continue;
    otherKeys.forEach((k) => keys.add(k));
    newer.unshift(other);
  }
  return newer;
}

/** Loads a history entry and checks that it may be undone here and now. */
async function openAuditEntry(id) {
  const entries = await readAuditEntries();
  const entry = entries.find((e) => e.id === id);
  if (!entry) {
    return { ok: false, unusable: true, error: 'Audit entry not found.' };
  }
  if (!entry.reversible) {
    return { ok: false, unusable: true, error: 'This action is not automatically reversible.' };
  }
  if (entry.status === 'reverted') {
    return { ok: false, unusable: true, error: 'This action has already been reverted.' };
  }
  if (isChangeInProgress(id)) {
    return { ok: false, error: 'RigPulse is still making this change. Try again in a moment.' };
  }

  // When running elevated, verify cryptographic HMAC integrity of rollback entries so a
  // standard-user process editing user-writable audit-log.json cannot drive Admin rollbacks.
  let isAdmin = false;
  try {
    isAdmin = await checkIsAdminStrict();
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'Unable to verify Administrator privilege level for rollback.',
    };
  }
  if (isAdmin) {
    const verified = await verifyAuditEntryIntegrity(entry);
    if (!verified.ok) {
      // Undone earlier, but the history could not be saved at that moment. Correct the list now.
      if (verified.alreadyReverted) await markAuditReverted(id).catch(() => {});
      return { ok: false, unusable: true, error: verified.error };
    }
  } else if (hasAuditIntegritySignature(entry)) {
    return {
      ok: false,
      unusable: true,
      error:
        'This rollback entry was created with Administrator privileges. Relaunch DGC_RigPulse as Administrator to revert it safely.',
    };
  }
  const blocked = await getPersonalUndoBlock(entry.before?.accountSid);
  if (blocked) return { ...blocked, unusable: blocked.code === 'different-account' };
  return { ok: true, entry, entries };
}

/** Puts back what `entry` changed. Unless forced, it first checks that nothing else changed it since. */
async function restoreAuditEntry(entry, { force }) {
  let result;
  if (entry.action === 'set-power-plan' && entry.before?.guid) {
    result = await setPowerPlan(entry.before.guid, {
      skipAudit: true,
      expectedGuid: force ? null : entry.after?.guid,
    });
    if (result.notFound) {
      return {
        ok: false,
        unusable: true,
        error: `The power plan "${entry.before.name}" is no longer on this PC, so RigPulse can't switch back to it.`,
      };
    }
  } else if (entry.action === 'unlock-ultimate-power' && entry.before?.createdGuid) {
    const createdGuid = String(entry.before.createdGuid).toLowerCase();
    const prevGuid = entry.before.prevActiveGuid ? String(entry.before.prevActiveGuid).toLowerCase() : null;
    if (!GUID_REGEX.test(createdGuid)) {
      return { ok: false, error: 'Invalid saved power plan GUID in audit entry.' };
    }
    const currentPlans = await getPowerPlans({ fresh: true });
    const activePlan = currentPlans.ok ? currentPlans.plans.find((p) => p.active) : null;
    if (activePlan && activePlan.guid === createdGuid) {
      const fallbackPlan =
        (prevGuid && currentPlans.plans.find((p) => p.guid === prevGuid)) ||
        currentPlans.plans.find((p) => p.guid !== createdGuid);
      if (fallbackPlan) {
        const sw = await setPowerPlan(fallbackPlan.guid, { skipAudit: true });
        if (!sw.ok) return sw;
      }
    }
    const existsInList = currentPlans.ok && currentPlans.plans.some((p) => p.guid === createdGuid);
    const delRes = await runExe(POWERCFG_EXE, ['/delete', createdGuid], { timeoutMs: 8000, encoding: 'oem' });
    if (delRes.ok || (currentPlans.ok && !existsInList)) {
      result = { ok: true };
    } else {
      result = {
        ok: false,
        error: delRes.stderr || currentPlans.error || 'Failed to delete unlocked Ultimate Performance scheme.',
      };
    }
  } else if (entry.action === 'toggle-startup' && entry.before?.name) {
    result = await toggleStartupItem(entry.before, { skipAudit: true });
  } else if (
    (entry.action === 'apply-tweak' || entry.action === 'reset-tweak') &&
    entry.before?.tweakId
  ) {
    if (entry.before.exists && (entry.before.value === null || entry.before.value === undefined)) {
      return { ok: false, error: 'Saved rollback state is missing original registry value.' };
    }
    const isLegacyGameDvr =
      entry.before.tweakId === 'game-dvr' &&
      !Array.isArray(entry.before.companions) &&
      String(entry.summary || '').includes('GameDVR_Enabled:') &&
      !String(entry.summary || '').includes('AppCaptureEnabled:');
    result = await applyTweak(entry.before.tweakId, 'default', {
      skipAudit: true,
      explicitValue: entry.before.exists ? entry.before.value : null,
      explicitKind: entry.before.exists ? (entry.before.kind || 'DWord') : undefined,
      explicitCompanions: Array.isArray(entry.before.companions)
        ? entry.before.companions
        : [],
      legacyTargetOverride: isLegacyGameDvr
        ? { registryPath: 'HKCU:\\System\\GameConfigStore', valueName: 'GameDVR_Enabled' }
        : undefined,
      expectedAfter: force ? undefined : entry.after,
    });
  } else if (entry.action === 'set-service-startup' && entry.before?.name && entry.before?.startType) {
    result = await setServiceStartupMode(entry.before.name, entry.before.startType, {
      skipAudit: true,
      expectedStartType: force ? null : entry.after?.startType,
      delayedAutostart:
        typeof entry.before.delayedAutostart === 'boolean' ? entry.before.delayedAutostart : null,
    });
  } else if (
    entry.action === 'toggle-scheduled-task' &&
    entry.before?.taskPath &&
    entry.before?.taskName &&
    typeof entry.before?.enabled === 'boolean'
  ) {
    result = await toggleScheduledTask(entry.before, { skipAudit: true });
  } else if (
    entry.action === 'remove-defender-exclusion' &&
    entry.before?.type &&
    entry.before?.value
  ) {
    result = await restoreDefenderExclusion(entry.before);
  } else if (
    entry.action === 'toggle-firewall-rule' &&
    entry.before?.name &&
    typeof entry.before?.enabled === 'boolean'
  ) {
    result = await setFirewallAppRuleEnabled(
      { name: entry.before.name, enabled: entry.before.enabled },
      { skipAudit: true }
    );
  } else {
    return { ok: false, error: 'No rollback handler for this action type.' };
  }

  if (!result.ok) {
    return result;
  }

  try {
    await markAuditReverted(entry.id);
  } catch (err) {
    return {
      ok: false,
      error: `The setting is back to how it was, but RigPulse could not mark it as undone in the history. ${describeSaveFailure(err)}`,
    };
  }
  return { ok: true, revertedId: entry.id };
}

async function withRevertLock(id, run) {
  if (inFlightReverts.has(id)) {
    return { ok: false, error: 'This rollback action is already in progress.' };
  }
  inFlightReverts.add(id);
  try {
    return await run();
  } finally {
    inFlightReverts.delete(id);
  }
}

/**
 * Undoes one change. If the same setting was changed again after it, by RigPulse or by anything
 * else, the answer is `needsConfirm` with the reason, and nothing is undone until the call is
 * repeated with `force`. RigPulse's own newer changes to the setting are then undone first.
 */
export async function revertAuditAction(auditId, { force = false } = {}) {
  const cleanId = typeof auditId === 'string' ? auditId.trim() : '';
  if (!cleanId) {
    return { ok: false, error: 'Audit entry ID is required.' };
  }

  return withRevertLock(cleanId, async () => {
    const opened = await openAuditEntry(cleanId);
    if (!opened.ok) return opened;

    const newer = findNewerChanges(opened.entries, opened.entry);
    if (newer.length > 0 && !force) {
      return {
        ok: false,
        needsConfirm: true,
        newerCount: newer.length,
        error:
          newer.length === 1
            ? `This setting was changed again later: ${newer[0].summary}. Undoing this one puts it back to how it was before both changes.`
            : `This setting was changed ${newer.length} more times after this. Undoing this one puts it back to how it was before all of them.`,
      };
    }

    const alsoRevertedIds = [];
    for (const { id, summary } of newer) {
      const step = await withRevertLock(id, async () => {
        const newerOpened = await openAuditEntry(id);
        return newerOpened.ok ? restoreAuditEntry(newerOpened.entry, { force: true }) : newerOpened;
      });
      if (step.ok) {
        alsoRevertedIds.push(id);
      } else if (!step.unusable) {
        // Going on would leave the newer change listed as active, ready to undo this one again.
        return {
          ok: false,
          error: `A newer change to the same setting has to be undone first, and that failed: ${summary}. ${step.error}`,
        };
      }
    }

    const result = await restoreAuditEntry(opened.entry, { force });
    return result.ok ? { ...result, alsoRevertedIds } : result;
  });
}

const MAX_CUSTOM_PROFILES = 20;
const MAX_PROFILE_TWEAKS = 100;
const CUSTOM_PROFILE_ID_RE = /^custom-[a-z0-9][a-z0-9-]{1,48}$/;
const TWEAK_ID_RE = /^[a-z0-9][a-z0-9-]{1,48}$/;
const BUILTIN_PRESET_IDS = new Set(OPTIMIZER_PRESETS.map((p) => p.id));
let customProfilesWriteQueue = Promise.resolve();

function getCustomProfilesPath() {
  return path.join(resolveDataDir(), 'custom-profiles.json');
}

function sanitizeProfileText(value, maxLen) {
  return String(value ?? '')
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * `allowUnknownTweaks` is for profiles from another version of RigPulse, saved here or imported.
 * Tweaks that this version doesn't have stay in the profile and are listed as left out.
 */
export function validateCustomProfileInput(
  input,
  { allowExistingId = true, allowUnknownTweaks = false } = {}
) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, error: 'Profile payload must be a JSON object.' };
  }
  const title = sanitizeProfileText(input.title, 60);
  if (title.length < 2) {
    return { ok: false, error: 'Profile name must be at least 2 characters.' };
  }
  const description = sanitizeProfileText(
    input.description || 'Custom user optimization profile.',
    240
  );

  if (!Array.isArray(input.tweakIds) || input.tweakIds.length === 0) {
    return { ok: false, error: 'Select at least one tweak for the profile.' };
  }
  if (input.tweakIds.length > MAX_PROFILE_TWEAKS) {
    return { ok: false, error: `A profile can have at most ${MAX_PROFILE_TWEAKS} tweaks.` };
  }
  const validTweakMap = new Map(CURATED_TWEAKS.map((t) => [t.id, t]));
  const dedupedTweakIds = [];
  const seen = new Set();
  for (const rawId of input.tweakIds) {
    const id = typeof rawId === 'string' ? rawId.trim() : '';
    if (!validTweakMap.has(id) && !(allowUnknownTweaks && TWEAK_ID_RE.test(id))) {
      return { ok: false, error: `Unknown or unsupported tweak ID "${String(rawId)}".` };
    }
    if (!seen.has(id)) {
      seen.add(id);
      dedupedTweakIds.push(id);
    }
  }

  let preferredPlan = null;
  if (input.preferredPlan === 'high' || input.preferredPlan === 'balanced') {
    preferredPlan = input.preferredPlan;
  } else if (input.preferredPlan !== null && input.preferredPlan !== undefined && input.preferredPlan !== '') {
    return { ok: false, error: 'preferredPlan must be "high", "balanced", or null.' };
  }

  const hasDesktopOnly = dedupedTweakIds.some((id) => Boolean(validTweakMap.get(id)?.desktopOnly));
  const recommendedForBattery =
    typeof input.recommendedForBattery === 'boolean'
      ? input.recommendedForBattery
      : preferredPlan !== 'high' && !hasDesktopOnly;

  let id = null;
  if (allowExistingId && typeof input.id === 'string' && input.id.trim()) {
    const candidateId = input.id.trim();
    if (!CUSTOM_PROFILE_ID_RE.test(candidateId) || BUILTIN_PRESET_IDS.has(candidateId)) {
      return { ok: false, error: `Invalid custom profile ID "${candidateId}".` };
    }
    id = candidateId;
  } else {
    const slug =
      title
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 28) || 'profile';
    id = `custom-${slug}-${crypto.randomBytes(3).toString('hex')}`;
  }

  return {
    ok: true,
    profile: {
      id,
      title,
      badge: 'Custom',
      description,
      tweakIds: dedupedTweakIds,
      preferredPlan,
      recommendedForBattery,
      isCustom: true,
    },
  };
}

export async function readCustomProfiles({ strict = false } = {}) {
  const dir = resolveDataDir();
  const filePath = getCustomProfilesPath();
  try {
    await assertNotReparsePoint(dir);
    await assertNotReparsePoint(filePath);
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    const list = Array.isArray(parsed?.profiles) ? parsed.profiles : Array.isArray(parsed) ? parsed : [];
    const valid = [];
    const seenIds = new Set();
    for (const item of list) {
      const check = validateCustomProfileInput(item, { allowUnknownTweaks: true });
      if (!check.ok) continue;
      if (seenIds.has(check.profile.id)) continue;
      seenIds.add(check.profile.id);
      valid.push({
        ...check.profile,
        createdAt: typeof item.createdAt === 'string' ? item.createdAt : null,
        updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : null,
      });
      if (valid.length >= MAX_CUSTOM_PROFILES) break;
    }
    return valid;
  } catch (err) {
    if (err?.code === 'ENOENT') return [];
    if (err instanceof SyntaxError) {
      const backupName = `custom-profiles.json.corrupt.${Date.now()}.${crypto.randomBytes(2).toString('hex')}`;
      const backupPath = path.join(dir, backupName);
      try {
        await assertNotReparsePoint(dir);
        await assertNotReparsePoint(filePath);
        await renameWithRetry(filePath, backupPath);
      } catch {
        // ignore backup failure if locked
      }
      if (strict) {
        throw new Error(
          `Existing custom-profiles.json was corrupted and backed up to ${backupName}. Retry your action to create a fresh profile store.`
        );
      }
      return [];
    }
    if (strict) throw err;
    return [];
  }
}

async function writeCustomProfilesAtomic(profiles) {
  const dir = resolveDataDir();
  const filePath = getCustomProfilesPath();
  await fs.mkdir(dir, { recursive: true });
  await assertNotReparsePoint(dir);
  await assertNotReparsePoint(filePath);
  const tmpPath = `${filePath}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const payload = JSON.stringify(
    {
      schema: 'dgc-rigpulse-custom-profiles-v1',
      updatedAt: new Date().toISOString(),
      profiles,
    },
    null,
    2
  );
  await fs.writeFile(tmpPath, payload + '\n', { encoding: 'utf8', flag: 'wx' });
  try {
    await renameWithRetry(tmpPath, filePath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
}

function enqueueCustomProfileWrite(fn) {
  const next = customProfilesWriteQueue.then(fn, fn);
  customProfilesWriteQueue = next.catch(() => {});
  return next;
}

export async function saveCustomProfile(input, { allowUnknownTweaks = false } = {}) {
  const check = validateCustomProfileInput(input, { allowUnknownTweaks });
  if (!check.ok) return check;
  return enqueueCustomProfileWrite(async () => {
    let existing;
    try {
      existing = await readCustomProfiles({ strict: true });
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to read existing custom profiles safely.',
      };
    }
    const now = new Date().toISOString();
    const idx = existing.findIndex((p) => p.id === check.profile.id);
    if (idx === -1 && existing.length >= MAX_CUSTOM_PROFILES) {
      return {
        ok: false,
        error: `Maximum of ${MAX_CUSTOM_PROFILES} custom profiles reached. Delete an unused profile first.`,
      };
    }
    const saved = {
      ...check.profile,
      createdAt: idx >= 0 ? existing[idx].createdAt || now : now,
      updatedAt: now,
    };
    const nextList = [...existing];
    if (idx >= 0) nextList[idx] = saved;
    else nextList.push(saved);
    try {
      await writeCustomProfilesAtomic(nextList);
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to persist custom profile.',
      };
    }
    return { ok: true, profile: saved };
  });
}

export async function importCustomProfile(rawPayload) {
  const candidate =
    rawPayload && typeof rawPayload === 'object' && rawPayload.profile && typeof rawPayload.profile === 'object'
      ? rawPayload.profile
      : rawPayload;
  const check = validateCustomProfileInput(candidate, {
    allowExistingId: false,
    allowUnknownTweaks: true,
  });
  if (!check.ok) return check;
  const { tweakIds } = check.profile;
  const unknownTweakIds = tweakIds.filter((id) => !CURATED_TWEAKS.some((t) => t.id === id));
  if (unknownTweakIds.length === tweakIds.length) {
    return { ok: false, error: 'This version of RigPulse has none of the tweaks in this profile.' };
  }
  const result = await saveCustomProfile(check.profile, { allowUnknownTweaks: true });
  return result.ok ? { ...result, unknownTweakIds } : result;
}

export async function deleteCustomProfile(profileId) {
  const cleanId = typeof profileId === 'string' ? profileId.trim() : '';
  if (!CUSTOM_PROFILE_ID_RE.test(cleanId) || BUILTIN_PRESET_IDS.has(cleanId)) {
    return { ok: false, error: 'Only saved custom profiles can be deleted.' };
  }
  return enqueueCustomProfileWrite(async () => {
    let existing;
    try {
      existing = await readCustomProfiles({ strict: true });
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to read existing custom profiles safely.',
      };
    }
    const nextList = existing.filter((p) => p.id !== cleanId);
    if (nextList.length === existing.length) {
      return { ok: false, error: `Custom profile "${cleanId}" was not found.` };
    }
    try {
      await writeCustomProfilesAtomic(nextList);
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : 'Failed to update custom profiles.',
      };
    }
    return { ok: true, deletedId: cleanId };
  });
}

export async function getOptimizerPresets({ hasBattery = false } = {}) {
  const [status, customProfiles, power] = await Promise.all([
    getTweaksStatus(),
    readCustomProfiles(),
    getPowerPlans(),
  ]);
  if (!status.ok) return status;
  const allPresets = [
    ...OPTIMIZER_PRESETS.map((p) => ({ ...p, isCustom: false })),
    ...customProfiles,
  ];
  const presets = allPresets.map((preset) =>
    evaluatePresetSummary(preset, status.tweaks, {
      hasBattery: Boolean(hasBattery),
      plans: power.plans,
    })
  );
  return { ok: true, isAdmin: status.isAdmin, osInfo: status.osInfo, presets };
}

export async function applyOptimizerPreset(presetId, { hasBattery = false } = {}) {
  const cleanId = typeof presetId === 'string' ? presetId.trim() : '';
  let preset = OPTIMIZER_PRESETS.find((p) => p.id === cleanId);
  if (!preset) {
    const customProfiles = await readCustomProfiles();
    preset = customProfiles.find((p) => p.id === cleanId);
  }
  if (!preset) {
    return { ok: false, error: `Unknown optimizer preset "${cleanId}".` };
  }
  if (presetApplyInFlight) {
    return { ok: false, error: 'An optimizer preset is already being applied.' };
  }
  presetApplyInFlight = true;
  try {
    const [status, power] = await Promise.all([getTweaksStatus(), getPowerPlans()]);
    if (!status.ok) {
      return { ok: false, error: status.error || 'Could not inspect tweaks before applying preset.' };
    }
    const { changes, alreadyOptimized, skipped, newPlan } = planPreset(
      preset,
      status.tweaks,
      power.plans,
      hasBattery
    );
    const applied = [];
    const failed = [];
    let rebootRequired = false;

    for (const { id, title } of changes) {
      const res = await applyTweak(id, 'recommended');
      if (res.ok) {
        applied.push({ id, title });
        if (res.rebootRequired) rebootRequired = true;
      } else {
        failed.push({ id, title, error: res.error || 'Failed to apply tweak' });
      }
    }

    let powerPlanSwitched = null;
    if (newPlan) {
      const sw = await setPowerPlan(newPlan.guid);
      if (sw.ok) {
        powerPlanSwitched = newPlan.name;
      } else {
        failed.push({ id: 'power-plan', title: `Power plan "${newPlan.name}"`, error: sw.error });
      }
    }

    const ok = failed.length === 0 || applied.length > 0 || Boolean(powerPlanSwitched);
    return {
      ok,
      ...(ok ? {} : { error: failed[0]?.error || 'Preset could not apply any tweaks.' }),
      presetId: preset.id,
      presetTitle: preset.title,
      applied,
      alreadyOptimized,
      skipped,
      failed,
      powerPlanSwitched,
      rebootRequired,
    };
  } finally {
    presetApplyInFlight = false;
  }
}

const BULK_REVERT_SKIPPED_SECURITY_ACTIONS = new Set([
  'remove-defender-exclusion',
  'toggle-firewall-rule',
]);

export function selectBulkRevertibleAuditEntries(entries) {
  const list = Array.isArray(entries) ? entries : [];
  const skippedSecurityEntries = list.filter(
    (e) => e && e.reversible && e.status !== 'reverted' && BULK_REVERT_SKIPPED_SECURITY_ACTIONS.has(e.action)
  );
  const revertible = list.filter(
    (e) => e && e.reversible && e.status !== 'reverted' && !BULK_REVERT_SKIPPED_SECURITY_ACTIONS.has(e.action)
  );
  return { revertible, skippedSecurityEntries };
}

/** How far Undo All has got, or null when it isn't running. */
export function getUndoAllProgress() {
  return undoAllProgress && { ...undoAllProgress };
}

export async function revertAllAuditActions() {
  if (undoAllProgress) {
    return { ok: false, error: 'A batch rollback is already in progress.' };
  }
  undoAllProgress = { done: 0, total: 0 };
  try {
    const entries = await readAuditEntries();
    const { revertible, skippedSecurityEntries } = selectBulkRevertibleAuditEntries(entries);
    undoAllProgress.total = revertible.length;
    if (revertible.length === 0) {
      return {
        ok: true,
        totalAttempted: 0,
        revertedCount: 0,
        failedCount: 0,
        skippedSecurityCount: skippedSecurityEntries.length,
        leftAloneCount: 0,
        revertedIds: [],
        failures: [],
      };
    }

    const revertedIds = [];
    const failures = [];
    let leftAloneCount = 0;
    for (const entry of revertible) {
      const res = await revertAuditAction(entry.id);
      if (res.ok) {
        revertedIds.push(entry.id);
      } else if (res.needsConfirm) {
        // Something else changed this setting since. Undo All doesn't overwrite that unasked.
        leftAloneCount += 1;
      } else {
        failures.push({
          id: entry.id,
          summary: entry.summary,
          error: res.error || 'Rollback failed.',
        });
      }
      undoAllProgress.done += 1;
    }

    const ok = revertedIds.length > 0 || failures.length === 0;
    return {
      ok,
      ...(ok ? {} : { error: failures[0]?.error || 'Could not revert any logged actions.' }),
      totalAttempted: revertible.length,
      revertedCount: revertedIds.length,
      failedCount: failures.length,
      skippedSecurityCount: skippedSecurityEntries.length,
      leftAloneCount,
      revertedIds,
      failures,
    };
  } finally {
    undoAllProgress = null;
  }
}
