import os from 'node:os';
import {
  checkIsAdmin,
  escapePsSingleQuoted,
  runExe,
  runPowerShell,
  runPowerShellJson,
} from './ps.mjs';
import {
  appendAuditEntry,
  getAuditEntry,
  markAuditReverted,
  verifyAuditEntryIntegrity,
} from './audit-store.mjs';

const GUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const GUID_SEARCH_REGEX = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
export const ULTIMATE_PERFORMANCE_TEMPLATE_GUID = 'e9a42b02-d5df-448d-aa00-03f14749eb61';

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

export function parsePowerCfgDuplicateGuid(stdout) {
  const match = String(stdout || '').match(GUID_SEARCH_REGEX);
  return match ? match[1].toLowerCase() : null;
}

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
      'Prioritizes foreground graphics/compute workloads and suppresses Windows Update driver restarts during active sessions.',
    registryPath: 'HKCU:\\Software\\Microsoft\\GameBar',
    valueName: 'AutoGameModeEnabled',
    recommendedValue: 1,
    defaultValue: 0,
    recommendedLabel: 'Enabled (1)',
    defaultLabel: 'Disabled (0)',
  },
  {
    id: 'game-dvr',
    title: 'Disable Background Game DVR Capture',
    category: 'responsiveness',
    risk: 'safe',
    requiresAdmin: false,
    rebootRequired: false,
    minBuild: 14393,
    osSupportLabel: 'Win10 / Win11',
    description:
      'Stops Windows from continuously encoding background video frames in GameConfigStore, saving GPU encoder cycles and RAM.',
    registryPath: 'HKCU:\\System\\GameConfigStore',
    valueName: 'GameDVR_Enabled',
    recommendedValue: 0,
    defaultValue: 1,
    recommendedLabel: 'Off (0)',
    defaultLabel: 'On (1)',
  },
  {
    id: 'transparency-fx',
    title: 'Reduce Desktop Transparency Effects',
    category: 'visuals',
    risk: 'safe',
    requiresAdmin: false,
    rebootRequired: false,
    minBuild: 10240,
    osSupportLabel: 'Win10 / Win11',
    description:
      'Disables Mica/Acrylic compositor blur across Taskbar and Windows shell surfaces for lower DWM GPU overhead.',
    registryPath: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize',
    valueName: 'EnableTransparency',
    recommendedValue: 0,
    defaultValue: 1,
    recommendedLabel: 'Off (0)',
    defaultLabel: 'On (1)',
  },
  {
    id: 'bing-start-search',
    title: 'Local-Only Start Menu Search',
    category: 'privacy',
    risk: 'safe',
    requiresAdmin: false,
    rebootRequired: false,
    minBuild: 18362,
    osSupportLabel: 'Win10 1903+ / Win11',
    description:
      'Disables web/Bing search box suggestions in Windows Search so Start Menu queries stay instant and local.',
    registryPath: 'HKCU:\\Software\\Policies\\Microsoft\\Windows\\Explorer',
    valueName: 'DisableSearchBoxSuggestions',
    recommendedValue: 1,
    defaultValue: null,
    recommendedLabel: 'Local Only (1)',
    defaultLabel: 'Windows Default (Policy Removed)',
  },
  {
    id: 'background-apps',
    title: 'Limit Legacy Background UWP Apps',
    category: 'responsiveness',
    risk: 'safe',
    requiresAdmin: false,
    rebootRequired: false,
    minBuild: 10240,
    osSupportLabel: 'Win10 / Win11 (UWP)',
    description:
      'Prevents idle Store/UWP apps from waking up in the background to consume CPU and memory.',
    registryPath: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\BackgroundAccessApplications',
    valueName: 'GlobalUserDisabled',
    recommendedValue: 1,
    defaultValue: 0,
    recommendedLabel: 'Restricted (1)',
    defaultLabel: 'Allowed (0)',
  },
  {
    id: 'hw-gpu-scheduling',
    title: 'Hardware-Accelerated GPU Scheduling (HAGS)',
    category: 'gpu',
    risk: 'moderate',
    requiresAdmin: true,
    rebootRequired: true,
    minBuild: 19041,
    osSupportLabel: 'Win10 2004+ / Win11',
    description:
      'Offloads GPU frame scheduling from the CPU to the GPU hardware scheduler. Can reduce latency on modern WDDM 2.7+ GPUs (reboot required).',
    registryPath: 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers',
    valueName: 'HwSchMode',
    recommendedValue: 2,
    defaultValue: 1,
    recommendedLabel: 'Enabled (2)',
    defaultLabel: 'Standard (1)',
  },
  {
    id: 'delivery-opt',
    title: 'Disable P2P Windows Update Uploads',
    category: 'network',
    risk: 'safe',
    requiresAdmin: true,
    rebootRequired: false,
    minBuild: 10240,
    osSupportLabel: 'Win10 / Win11',
    description:
      'Sets Delivery Optimization to HTTP-only (mode 0) so Windows does not upload update chunks to other PCs over your network.',
    registryPath: 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\DeliveryOptimization',
    valueName: 'DODownloadMode',
    recommendedValue: 0,
    defaultValue: null,
    recommendedLabel: 'HTTP Only (0)',
    defaultLabel: 'Windows Default (Policy Removed)',
  },
  {
    id: 'fast-startup-off',
    title: 'Disable Fast Startup (Clean Kernel Shutdown)',
    category: 'stability',
    risk: 'safe',
    requiresAdmin: true,
    rebootRequired: false,
    minBuild: 10240,
    osSupportLabel: 'Win10 / Win11',
    description:
      'Turns off hybrid-hibernation shutdown so Shutdown performs a fresh kernel and driver initialization on next boot, preventing stale driver state.',
    registryPath: 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Power',
    valueName: 'HiberbootEnabled',
    recommendedValue: 0,
    defaultValue: 1,
    recommendedLabel: 'Clean Shutdown (0)',
    defaultLabel: 'Fast Startup On (1)',
  },
  {
    id: 'power-throttling',
    title: 'Disable Background CPU Power Throttling',
    category: 'power',
    risk: 'moderate',
    requiresAdmin: true,
    rebootRequired: true,
    desktopOnly: true,
    minBuild: 16299,
    osSupportLabel: 'Win10 / Win11',
    description:
      'Ideal for plugged-in desktops: stops Windows from down-clocking background audio/build/render threads. Skip on battery laptops.',
    registryPath: 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Power\\PowerThrottling',
    valueName: 'PowerThrottlingOff',
    recommendedValue: 1,
    defaultValue: 0,
    recommendedLabel: 'No Throttling (1)',
    defaultLabel: 'Windows Default (0)',
  },
  {
    id: 'win11-taskbar-end-task',
    title: 'Taskbar Right-Click "End Task"',
    category: 'responsiveness',
    risk: 'safe',
    requiresAdmin: false,
    rebootRequired: false,
    minBuild: 22621,
    osSupportLabel: 'Windows 11 22H2+',
    description:
      'Enables the native Windows 11 Developer setting to terminate hung apps directly from their taskbar context menu without opening Task Manager.',
    registryPath:
      'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced\\TaskbarDeveloperSettings',
    valueName: 'TaskbarEndTask',
    recommendedValue: 1,
    defaultValue: 0,
    recommendedLabel: 'Enabled (1)',
    defaultLabel: 'Disabled (0)',
  },
  {
    id: 'win11-start-recommendations',
    title: 'Disable Start Menu App Promotions',
    category: 'privacy',
    risk: 'safe',
    requiresAdmin: false,
    rebootRequired: false,
    minBuild: 22000,
    osSupportLabel: 'Windows 11',
    description:
      'Turns off promotional tips, Store app recommendations, and account nudges inside the Windows 11 Start Menu.',
    registryPath: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\Advanced',
    valueName: 'Start_IrisRecommendations',
    recommendedValue: 0,
    defaultValue: 1,
    recommendedLabel: 'Off (0)',
    defaultLabel: 'On (1)',
  },
  {
    id: 'win10-news-interests',
    title: 'Disable Taskbar News & Interests Feed',
    category: 'visuals',
    risk: 'safe',
    requiresAdmin: false,
    rebootRequired: false,
    minBuild: 18362,
    maxBuild: 21999,
    osSupportLabel: 'Windows 10 (1903–22H2)',
    description:
      'Turns off the Windows 10 taskbar News & Interests widget to eliminate background WebView feed polling and taskbar clutter.',
    registryPath: 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Feeds',
    valueName: 'ShellFeedsTaskbarViewMode',
    recommendedValue: 2,
    defaultValue: 0,
    recommendedLabel: 'Hidden (2)',
    defaultLabel: 'Shown (0)',
  },
];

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

export async function getPowerPlans() {
  const res = await runExe('powercfg', ['/list'], { timeoutMs: 8000 });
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
  const hasUltimatePerformance = plans.some(
    (p) =>
      p.guid === ULTIMATE_PERFORMANCE_TEMPLATE_GUID ||
      /ultimate|ultimativ|ultimes|máximo|massime/i.test(p.name)
  );
  return {
    ok: true,
    plans,
    hasUltimatePerformance,
    supportsUltimateUnlock: osInfo.build === null || osInfo.build >= 17134,
    osInfo,
  };
}

export async function unlockUltimatePerformancePlan({ activate = false } = {}) {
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
  const existing = before.plans.find(
    (p) =>
      p.guid === ULTIMATE_PERFORMANCE_TEMPLATE_GUID ||
      /ultimate|ultimativ|ultimes|máximo|massime/i.test(p.name)
  );

  if (existing) {
    if (activate && !existing.active) {
      const switchRes = await setPowerPlan(existing.guid);
      if (!switchRes.ok) return switchRes;
    }
    return {
      ok: true,
      alreadyUnlocked: true,
      activated: Boolean(activate),
      plan: existing,
      message: activate
        ? `Ultimate Performance ("${existing.name}") is already unlocked and now active.`
        : `Ultimate Performance ("${existing.name}") is already available on this machine.`,
    };
  }

  const dupRes = await runExe('powercfg', ['/duplicatescheme', ULTIMATE_PERFORMANCE_TEMPLATE_GUID], {
    timeoutMs: 10000,
  });

  if (!dupRes.ok) {
    return {
      ok: false,
      error:
        (dupRes.stderr || dupRes.stdout || '').trim() ||
        'Windows declined to duplicate the Ultimate Performance template (common on Modern Standby S0 laptops where firmware locks custom power schemes).',
    };
  }

  const createdGuid = parsePowerCfgDuplicateGuid(dupRes.stdout);
  const after = await getPowerPlans();
  const createdPlan =
    after.plans.find((p) => (createdGuid ? p.guid === createdGuid : false)) ||
    after.plans.find((p) => /ultimate|ultimativ|ultimes|máximo|massime/i.test(p.name)) ||
    null;

  if (!createdPlan) {
    if (createdGuid) {
      await runExe('powercfg', ['/delete', createdGuid], { timeoutMs: 8000 }).catch(() => {});
    }
    return {
      ok: false,
      error:
        'powercfg accepted the duplicate command, but Windows Modern Standby (S0 Low Power Idle) hides custom power schemes on this hardware. Balanced + Windows Power Mode slider controls performance on S0 systems.',
    };
  }

  let activated = false;
  if (activate) {
    const switchRes = await runExe('powercfg', ['/setactive', createdPlan.guid], { timeoutMs: 8000 });
    if (!switchRes.ok) {
      await runExe('powercfg', ['/delete', createdPlan.guid], { timeoutMs: 8000 }).catch(() => {});
      return {
        ok: false,
        error:
          (switchRes.stderr || switchRes.stdout || '').trim() ||
          'Unlocked Ultimate Performance scheme, but Windows failed to activate it.',
      };
    }
    activated = true;
  }

  await appendAuditEntry({
    category: 'power',
    action: 'unlock-ultimate-power',
    target: createdPlan.name,
    summary: activated
      ? `Unlocked and activated "${createdPlan.name}" power plan`
      : `Unlocked hidden "${createdPlan.name}" power plan`,
    before: {
      createdGuid: createdPlan.guid,
      prevActiveGuid: prevActive?.guid ?? null,
      prevActiveName: prevActive?.name ?? null,
    },
    after: {
      guid: createdPlan.guid,
      name: createdPlan.name,
      activated,
    },
    reversible: true,
  });

  return {
    ok: true,
    alreadyUnlocked: false,
    activated,
    plan: { ...createdPlan, active: activated || createdPlan.active },
    message: activated
      ? `Unlocked and activated "${createdPlan.name}" (reversible in Safety & Rollback).`
      : `Unlocked "${createdPlan.name}" power plan (reversible in Safety & Rollback).`,
  };
}

export async function setPowerPlan(guid, { skipAudit = false } = {}) {
  const cleanGuid = String(guid || '').trim().toLowerCase();
  if (!GUID_REGEX.test(cleanGuid)) {
    return { ok: false, error: 'Invalid power plan GUID.' };
  }

  const current = await getPowerPlans();
  const prevActive = current.plans.find((p) => p.active);
  const target = current.plans.find((p) => p.guid === cleanGuid);
  if (!target) {
    return { ok: false, error: 'Requested power plan GUID was not found on this machine.' };
  }

  const res = await runExe('powercfg', ['/setactive', cleanGuid], { timeoutMs: 8000 });
  if (!res.ok) {
    return { ok: false, error: res.stderr || 'powercfg failed to switch active plan.' };
  }

  if (!skipAudit) {
    await appendAuditEntry({
      category: 'power',
      action: 'set-power-plan',
      target: target.name,
      summary: `Switched power plan from "${prevActive?.name ?? 'Unknown'}" to "${target.name}"`,
      before: prevActive ? { guid: prevActive.guid, name: prevActive.name } : null,
      after: { guid: target.guid, name: target.name },
      reversible: Boolean(prevActive && prevActive.guid !== target.guid),
    });
  }

  return { ok: true, active: target, previous: prevActive ?? null };
}

export async function getStartupItems() {
  const script = `
    function Read-RunScope($scope, $runKey, $runPath, $approvedPath) {
      $items = @()
      if (-not (Test-Path -LiteralPath $runPath)) { return $items }
      $props = Get-ItemProperty -LiteralPath $runPath -ErrorAction SilentlyContinue
      $approvedItem = $null
      $approvedNames = @()
      if (Test-Path -LiteralPath $approvedPath) {
        $approvedItem = Get-Item -LiteralPath $approvedPath -ErrorAction SilentlyContinue
        if ($null -ne $approvedItem) {
          $approvedNames = @($approvedItem.GetValueNames())
        }
      }
      foreach ($p in $props.PSObject.Properties) {
        if ($p.Name -like 'PS*') { continue }
        $enabled = $true
        if ($approvedItem -and ($approvedNames -contains $p.Name)) {
          $bytes = $approvedItem.GetValue($p.Name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
          if ($bytes -is [byte[]] -and $bytes.Length -ge 1) {
            # Windows StartupApproved: 0x02 / 0x06 means enabled; odd or 0x03 means disabled
            $enabled = (($bytes[0] -band 1) -eq 0)
          }
        }
        $idPrefix = if ($runKey -eq 'Run32') { "$scope::Run32" } else { $scope }
        $items += [PSCustomObject]@{
          id = "$idPrefix::$($p.Name)"
          scope = $scope
          runKey = $runKey
          name = $p.Name
          command = [string]$p.Value
          enabled = $enabled
          requiresAdmin = ($scope -eq 'HKLM')
        }
      }
      return $items
    }

    $all = @()
    $all += Read-RunScope 'HKCU' 'Run' 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run'
    $all += Read-RunScope 'HKLM' 'Run' 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run'
    $all += Read-RunScope 'HKLM' 'Run32' 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run' 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run32'
    $all | ConvertTo-Json -Depth 3 -Compress
  `;

  const res = await runPowerShellJson(script, { timeoutMs: 10000 });
  if (!res.ok) {
    return { ok: false, items: [], error: res.error };
  }
  const list = Array.isArray(res.data) ? res.data : res.data ? [res.data] : [];
  return { ok: true, items: list };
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
  if (requestedRunKey !== undefined && requestedRunKey !== 'Run' && requestedRunKey !== 'Run32') {
    return { ok: false, error: 'Invalid startup runKey (must be Run or Run32).' };
  }
  const cleanName = String(name || '').trim();
  if (!cleanName || cleanName.length > 180) {
    return { ok: false, error: 'Invalid startup entry name.' };
  }

  const isAdmin = await checkIsAdmin();
  if (normalizedScope === 'HKLM' && !isAdmin) {
    return {
      ok: false,
      error: 'Machine-wide (HKLM) startup entries require running DGC_RigPulse as Administrator.',
    };
  }

  const targetEnabled = Boolean(enabled);
  const escapedName = escapePsSingleQuoted(cleanName);

  let writeActionPs;
  if (skipAudit && hadApprovedValue === false) {
    writeActionPs = `
      if (Test-Path -LiteralPath $approvedPath) {
        Remove-ItemProperty -LiteralPath $approvedPath -Name $entryName -ErrorAction SilentlyContinue
      }
    `;
  } else if (skipAudit && Array.isArray(previousBytes) && previousBytes.length > 0) {
    const safeBytes = previousBytes.map((b) => {
      const n = Number(b);
      return Number.isInteger(n) && n >= 0 && n <= 255 ? n : 0;
    });
    writeActionPs = `
      if (-not (Test-Path -LiteralPath $approvedPath)) {
        New-Item -Path $approvedPath -Force | Out-Null
      }
      $bytes = [byte[]](${safeBytes.join(',')})
      Set-ItemProperty -LiteralPath $approvedPath -Name $entryName -Value $bytes -Type Binary -ErrorAction Stop
    `;
  } else {
    // Standard 12-byte Windows StartupApproved payload:
    // Enabled:  02 00 00 00 00 00 00 00 00 00 00 00
    // Disabled: 03 00 00 00 <8-byte timestamp>
    const byteExpr = targetEnabled
      ? '[byte[]](2,0,0,0,0,0,0,0,0,0,0,0)'
      : '$ft = [BitConverter]::GetBytes([DateTime]::UtcNow.ToFileTimeUtc()); [byte[]](3,0,0,0) + $ft';
    writeActionPs = `
      if (-not (Test-Path -LiteralPath $approvedPath)) {
        New-Item -Path $approvedPath -Force | Out-Null
      }
      $bytes = ${byteExpr}
      Set-ItemProperty -LiteralPath $approvedPath -Name $entryName -Value $bytes -Type Binary -ErrorAction Stop
    `;
  }

  let candidateResolverPs;
  if (normalizedScope === 'HKCU') {
    candidateResolverPs = `
      $candidates = @(
        @{ runKey = 'Run'; runPath = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'; approvedPath = 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run' }
      )
    `;
  } else if (requestedRunKey === 'Run32') {
    candidateResolverPs = `
      $candidates = @(
        @{ runKey = 'Run32'; runPath = 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run'; approvedPath = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run32' }
      )
    `;
  } else if (requestedRunKey === 'Run') {
    candidateResolverPs = `
      $candidates = @(
        @{ runKey = 'Run'; runPath = 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'; approvedPath = 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run' }
      )
    `;
  } else {
    candidateResolverPs = `
      $candidates = @(
        @{ runKey = 'Run'; runPath = 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'; approvedPath = 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run' },
        @{ runKey = 'Run32'; runPath = 'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Run'; approvedPath = 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run32' }
      )
    `;
  }

  const script = `
    $entryName = '${escapedName}'
    ${candidateResolverPs}
    $matched = $null
    foreach ($c in $candidates) {
      if (Test-Path -LiteralPath $c.runPath) {
        $runItem = Get-Item -LiteralPath $c.runPath -ErrorAction SilentlyContinue
        if ($null -ne $runItem -and ($runItem.GetValueNames() -contains $entryName)) {
          $matched = $c
          break
        }
      }
    }

    if ($null -eq $matched) {
      [PSCustomObject]@{ found = $false } | ConvertTo-Json -Compress
      return
    }

    $approvedPath = $matched.approvedPath
    $hadApproved = $false
    $prevBytes = $null
    $priorEnabled = $true

    if (Test-Path -LiteralPath $approvedPath) {
      $appItem = Get-Item -LiteralPath $approvedPath -ErrorAction SilentlyContinue
      if ($null -ne $appItem -and ($appItem.GetValueNames() -contains $entryName)) {
        $rawBytes = $appItem.GetValue($entryName, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
        if ($rawBytes -is [byte[]] -and $rawBytes.Length -ge 1) {
          $hadApproved = $true
          $prevBytes = @($rawBytes | ForEach-Object { [int]$_ })
          $priorEnabled = (($rawBytes[0] -band 1) -eq 0)
        }
      }
    }

    ${writeActionPs}

    [PSCustomObject]@{
      found = $true
      runKey = $matched.runKey
      hadApprovedValue = $hadApproved
      previousBytes = $prevBytes
      priorEnabled = $priorEnabled
    } | ConvertTo-Json -Depth 3 -Compress
  `;

  const res = await runPowerShellJson(script, { timeoutMs: 8000 });
  if (!res.ok || !res.data) {
    return { ok: false, error: res.error || 'Failed to update StartupApproved registry flag.' };
  }
  if (!res.data.found) {
    return {
      ok: false,
      error: `Startup entry "${cleanName}" was not found in ${normalizedScope} Run registry key.`,
    };
  }

  const resolvedRunKey = res.data.runKey || 'Run';
  const prevBytesArr = Array.isArray(res.data.previousBytes)
    ? res.data.previousBytes
    : res.data.previousBytes !== null && res.data.previousBytes !== undefined
      ? [res.data.previousBytes]
      : null;

  if (!skipAudit) {
    await appendAuditEntry({
      category: 'startup',
      action: 'toggle-startup',
      target: `${normalizedScope}\\${resolvedRunKey}\\${cleanName}`,
      summary: `${targetEnabled ? 'Enabled' : 'Disabled'} startup item "${cleanName}" (${normalizedScope})`,
      before: {
        scope: normalizedScope,
        runKey: resolvedRunKey,
        name: cleanName,
        enabled: Boolean(res.data.priorEnabled),
        hadApprovedValue: Boolean(res.data.hadApprovedValue),
        previousBytes: prevBytesArr,
      },
      after: {
        scope: normalizedScope,
        runKey: resolvedRunKey,
        name: cleanName,
        enabled: targetEnabled,
      },
      reversible: true,
    });
  }

  return { ok: true, scope: normalizedScope, runKey: resolvedRunKey, name: cleanName, enabled: targetEnabled };
}

export async function getTweaksStatus() {
  const isAdmin = await checkIsAdmin();
  const osInfo = getWindowsOsInfo();
  const specsJson = escapePsSingleQuoted(
    JSON.stringify(
      CURATED_TWEAKS.map((t) => ({
        id: t.id,
        path: t.registryPath,
        name: t.valueName,
      }))
    )
  );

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
          }
        } catch {
          $item = Get-ItemProperty -LiteralPath $s.path -Name $s.name -ErrorAction SilentlyContinue
          if ($null -ne $item) {
            $val = $item.($s.name)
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

  const tweaks = CURATED_TWEAKS.map((t) => {
    const detected = byId.get(t.id);
    const rawValue = detected?.exists ? detected.value : null;
    const parsedNum =
      rawValue !== null && rawValue !== '' && typeof rawValue !== 'object' && Number.isFinite(Number(rawValue))
        ? Number(rawValue)
        : null;
    const currentValue = parsedNum !== null ? parsedNum : rawValue;
    const isOptimized = currentValue === t.recommendedValue;
    const compat = evaluateTweakCompatibility(t, osInfo.build);
    return {
      ...t,
      currentValue,
      exists: Boolean(detected?.exists),
      isOptimized,
      supported: compat.supported,
      unsupportedReason: compat.unsupportedReason,
      canApply: compat.supported && (!t.requiresAdmin || isAdmin),
    };
  });

  return { ok: true, isAdmin, osInfo, tweaks };
}

function buildRegistryWriteExpression(targetValue, explicitKind) {
  const kind = typeof explicitKind === 'string' ? explicitKind : 'DWord';
  if (kind === 'String' || kind === 'ExpandString') {
    const strVal = escapePsSingleQuoted(String(targetValue ?? ''));
    return { ok: true, expr: `New-ItemProperty -LiteralPath $regPath -Name $regName -Value '${strVal}' -PropertyType ${kind} -Force -ErrorAction Stop | Out-Null` };
  }
  if (kind === 'MultiString') {
    const arr = Array.isArray(targetValue) ? targetValue : [String(targetValue ?? '')];
    const items = arr.map((s) => `'${escapePsSingleQuoted(String(s))}'`).join(', ');
    return { ok: true, expr: `New-ItemProperty -LiteralPath $regPath -Name $regName -Value ([string[]]@(${items})) -PropertyType MultiString -Force -ErrorAction Stop | Out-Null` };
  }
  if (kind === 'Binary') {
    if (!Array.isArray(targetValue)) {
      return { ok: false, error: 'Binary registry rollback value must be a byte array.' };
    }
    const bytes = targetValue.map((b) => {
      const n = Number(b);
      return Number.isInteger(n) && n >= 0 && n <= 255 ? n : 0;
    });
    return { ok: true, expr: `New-ItemProperty -LiteralPath $regPath -Name $regName -Value ([byte[]](${bytes.join(',')})) -PropertyType Binary -Force -ErrorAction Stop | Out-Null` };
  }
  if (kind === 'QWord') {
    const numVal = Number(targetValue);
    if (!Number.isInteger(numVal)) {
      return { ok: false, error: 'Target registry QWORD must be an integer.' };
    }
    return { ok: true, expr: `New-ItemProperty -LiteralPath $regPath -Name $regName -Value ${numVal} -PropertyType QWord -Force -ErrorAction Stop | Out-Null` };
  }
  const intVal = Number(targetValue);
  if (!Number.isInteger(intVal)) {
    return { ok: false, error: 'Target registry DWORD must be an integer.' };
  }
  return { ok: true, expr: `New-ItemProperty -LiteralPath $regPath -Name $regName -Value ${intVal} -PropertyType DWord -Force -ErrorAction Stop | Out-Null` };
}

export async function applyTweak(
  tweakId,
  mode = 'recommended',
  { skipAudit = false, explicitValue = undefined, explicitKind = undefined } = {}
) {
  const tweak = CURATED_TWEAKS.find((t) => t.id === tweakId);
  if (!tweak) {
    return { ok: false, error: `Unknown tweak ID "${tweakId}".` };
  }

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

  // Read current state first for exact rollback fidelity (raw value + registry kind)
  const p = escapePsSingleQuoted(tweak.registryPath);
  const v = escapePsSingleQuoted(tweak.valueName);
  const readRes = await runPowerShellJson(
    `
    $exists = $false; $val = $null; $kind = $null
    if (Test-Path -LiteralPath '${p}') {
      try {
        $regItem = Get-Item -LiteralPath '${p}' -ErrorAction Stop
        if ($regItem.GetValueNames() -contains '${v}') {
          $exists = $true
          $val = $regItem.GetValue('${v}', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)
          $kind = $regItem.GetValueKind('${v}').ToString()
        }
      } catch {
        $item = Get-ItemProperty -LiteralPath '${p}' -Name '${v}' -ErrorAction SilentlyContinue
        if ($null -ne $item) { $exists = $true; $val = $item.'${v}' }
      }
    }
    [PSCustomObject]@{ exists = $exists; value = $val; kind = $kind } | ConvertTo-Json -Depth 4 -Compress
    `,
    { timeoutMs: 6000 }
  );

  const beforeState = readRes.ok && readRes.data ? readRes.data : { exists: false, value: null, kind: null };
  const targetValue =
    explicitValue !== undefined
      ? explicitValue
      : mode === 'recommended'
        ? tweak.recommendedValue
        : tweak.defaultValue;

  let writeScript;
  if (targetValue === null) {
    writeScript = `
      if (Test-Path -LiteralPath '${p}') {
        Remove-ItemProperty -LiteralPath '${p}' -Name '${v}' -ErrorAction SilentlyContinue
      }
      'OK'
    `;
  } else {
    const built = buildRegistryWriteExpression(targetValue, explicitKind);
    if (!built.ok) {
      return { ok: false, error: built.error };
    }
    writeScript = `
      $regPath = '${p}'
      $regName = '${v}'
      if (-not (Test-Path -LiteralPath $regPath)) {
        New-Item -Path $regPath -Force -ErrorAction Stop | Out-Null
      }
      ${built.expr}
      'OK'
    `;
  }

  const writeRes = await runPowerShell(writeScript, { timeoutMs: 8000 });
  if (!writeRes.ok) {
    return { ok: false, error: writeRes.stderr || 'Failed to update registry tweak.' };
  }

  if (!skipAudit) {
    await appendAuditEntry({
      category: 'tweak',
      action: mode === 'recommended' ? 'apply-tweak' : 'reset-tweak',
      target: tweak.id,
      summary: `${mode === 'recommended' ? 'Applied' : 'Reset'} "${tweak.title}" (${tweak.valueName}: ${beforeState.exists ? beforeState.value : 'unset'} -> ${targetValue === null ? 'unset' : targetValue})`,
      before: {
        tweakId: tweak.id,
        exists: Boolean(beforeState.exists),
        value: beforeState.exists ? beforeState.value : null,
        kind: beforeState.exists ? (beforeState.kind || null) : null,
      },
      after: { tweakId: tweak.id, value: targetValue },
      reversible: true,
    });
  }

  return { ok: true, tweakId: tweak.id, value: targetValue, rebootRequired: tweak.rebootRequired };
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
    try {
      $latestBefore = Get-ComputerRestorePoint -ErrorAction SilentlyContinue | Sort-Object SequenceNumber -Descending | Select-Object -First 1
      if ($latestBefore) { $beforeSeq = [int64]$latestBefore.SequenceNumber }
    } catch {}

    $warnMessages = @()
    Checkpoint-Computer -Description '${safeDesc}' -RestorePointType 'MODIFY_SETTINGS' -WarningAction SilentlyContinue -WarningVariable warnMessages -ErrorAction Stop

    $afterSeq = 0
    try {
      $latestAfter = Get-ComputerRestorePoint -ErrorAction SilentlyContinue | Sort-Object SequenceNumber -Descending | Select-Object -First 1
      if ($latestAfter) { $afterSeq = [int64]$latestAfter.SequenceNumber }
    } catch {}

    [PSCustomObject]@{
      beforeSeq = $beforeSeq
      afterSeq = $afterSeq
      created = ($afterSeq -gt $beforeSeq)
      warning = ($warnMessages | Out-String).Trim()
    } | ConvertTo-Json -Compress
    `,
    { timeoutMs: 45000 }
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

export async function revertAuditAction(auditId) {
  const entry = await getAuditEntry(auditId);
  if (!entry) {
    return { ok: false, error: 'Audit entry not found.' };
  }
  if (!entry.reversible) {
    return { ok: false, error: 'This action is not automatically reversible.' };
  }
  if (entry.status === 'reverted') {
    return { ok: false, error: 'This action has already been reverted.' };
  }

  // When running elevated, verify cryptographic HMAC integrity of rollback entries so a
  // standard-user process editing user-writable audit-log.json cannot drive Admin rollbacks.
  if (await checkIsAdmin()) {
    const verified = await verifyAuditEntryIntegrity(entry);
    if (!verified.ok) {
      return { ok: false, error: verified.error };
    }
  }

  let result;
  if (entry.action === 'set-power-plan' && entry.before?.guid) {
    result = await setPowerPlan(entry.before.guid, { skipAudit: true });
  } else if (entry.action === 'unlock-ultimate-power' && entry.before?.createdGuid) {
    const createdGuid = String(entry.before.createdGuid).toLowerCase();
    const prevGuid = entry.before.prevActiveGuid ? String(entry.before.prevActiveGuid).toLowerCase() : null;
    if (!GUID_REGEX.test(createdGuid)) {
      return { ok: false, error: 'Invalid saved power plan GUID in audit entry.' };
    }
    const currentPlans = await getPowerPlans();
    const activePlan = currentPlans.plans.find((p) => p.active);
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
    const delRes = await runExe('powercfg', ['/delete', createdGuid], { timeoutMs: 8000 });
    if (delRes.ok || !existsInList) {
      result = { ok: true };
    } else {
      result = {
        ok: false,
        error: delRes.stderr || 'Failed to delete unlocked Ultimate Performance scheme.',
      };
    }
  } else if (entry.action === 'toggle-startup' && entry.before?.name) {
    result = await toggleStartupItem(entry.before, { skipAudit: true });
  } else if (
    (entry.action === 'apply-tweak' || entry.action === 'reset-tweak') &&
    entry.before?.tweakId
  ) {
    if (entry.before.exists && entry.before.value === null && !entry.before.kind) {
      return { ok: false, error: 'Saved rollback state is missing original registry value.' };
    }
    result = await applyTweak(entry.before.tweakId, 'default', {
      skipAudit: true,
      explicitValue: entry.before.exists ? entry.before.value : null,
      explicitKind: entry.before.exists ? (entry.before.kind || 'DWord') : undefined,
    });
  } else {
    return { ok: false, error: 'No rollback handler for this action type.' };
  }

  if (!result.ok) {
    return result;
  }

  await markAuditReverted(auditId, 'Reverted via DGC_RigPulse Rollback Center');
  return { ok: true, revertedId: auditId };
}
