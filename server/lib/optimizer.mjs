import {
  checkIsAdmin,
  escapePsSingleQuoted,
  runExe,
  runPowerShell,
  runPowerShellJson,
} from './ps.mjs';
import { appendAuditEntry, getAuditEntry, markAuditReverted } from './audit-store.mjs';

const GUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const CURATED_TWEAKS = [
  {
    id: 'game-mode',
    title: 'Windows Game Mode',
    category: 'responsiveness',
    risk: 'safe',
    requiresAdmin: false,
    rebootRequired: false,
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
    description:
      'Disables web/Bing search box suggestions in Windows Search so Start Menu queries stay instant and local.',
    registryPath: 'HKCU:\\Software\\Policies\\Microsoft\\Windows\\Explorer',
    valueName: 'DisableSearchBoxSuggestions',
    recommendedValue: 1,
    defaultValue: 0,
    recommendedLabel: 'Local Only (1)',
    defaultLabel: 'Web Suggestions On (0)',
  },
  {
    id: 'background-apps',
    title: 'Limit Legacy Background UWP Apps',
    category: 'responsiveness',
    risk: 'safe',
    requiresAdmin: false,
    rebootRequired: false,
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
    description:
      'Offloads GPU frame scheduling from the CPU to the GPU hardware scheduler. Can reduce latency on modern GPUs (reboot required).',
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
    description:
      'Sets Delivery Optimization to HTTP-only (mode 0) so Windows does not upload update chunks to other PCs over your network.',
    registryPath: 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\DeliveryOptimization',
    valueName: 'DODownloadMode',
    recommendedValue: 0,
    defaultValue: 1,
    recommendedLabel: 'HTTP Only (0)',
    defaultLabel: 'LAN P2P (1)',
  },
  {
    id: 'power-throttling',
    title: 'Disable Background CPU Power Throttling',
    category: 'power',
    risk: 'moderate',
    requiresAdmin: true,
    rebootRequired: true,
    desktopOnly: true,
    description:
      'Ideal for plugged-in desktops: stops Windows from down-clocking background audio/build/render threads. Skip on battery laptops.',
    registryPath: 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Power\\PowerThrottling',
    valueName: 'PowerThrottlingOff',
    recommendedValue: 1,
    defaultValue: 0,
    recommendedLabel: 'No Throttling (1)',
    defaultLabel: 'Windows Default (0)',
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
  if (!res.ok) {
    return { ok: false, plans: [], error: res.stderr || 'Failed to list power plans.' };
  }
  return { ok: true, plans: parsePowerCfgList(res.stdout) };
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
    function Read-RunScope($scope, $runPath, $approvedPath) {
      $items = @()
      if (-not (Test-Path $runPath)) { return $items }
      $props = Get-ItemProperty -Path $runPath -ErrorAction SilentlyContinue
      $approvedProps = $null
      if (Test-Path $approvedPath) {
        $approvedProps = Get-ItemProperty -Path $approvedPath -ErrorAction SilentlyContinue
      }
      foreach ($p in $props.PSObject.Properties) {
        if ($p.Name -like 'PS*') { continue }
        $enabled = $true
        if ($approvedProps -and ($approvedProps.PSObject.Properties.Name -contains $p.Name)) {
          $bytes = $approvedProps.($p.Name)
          if ($bytes -is [byte[]] -and $bytes.Length -ge 1) {
            # Windows StartupApproved: 0x02 / 0x06 means enabled; odd or 0x03 means disabled
            $enabled = (($bytes[0] -band 1) -eq 0)
          }
        }
        $items += [PSCustomObject]@{
          id = "$scope::$($p.Name)"
          scope = $scope
          name = $p.Name
          command = [string]$p.Value
          enabled = $enabled
          requiresAdmin = ($scope -eq 'HKLM')
        }
      }
      return $items
    }

    $all = @()
    $all += Read-RunScope 'HKCU' 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run'
    $all += Read-RunScope 'HKLM' 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run'
    $all | ConvertTo-Json -Depth 3 -Compress
  `;

  const res = await runPowerShellJson(script, { timeoutMs: 10000 });
  if (!res.ok) {
    return { ok: false, items: [], error: res.error };
  }
  const list = Array.isArray(res.data) ? res.data : res.data ? [res.data] : [];
  return { ok: true, items: list };
}

export async function toggleStartupItem({ scope, name, enabled }, { skipAudit = false } = {}) {
  if (scope !== 'HKCU' && scope !== 'HKLM') {
    return { ok: false, error: 'Invalid startup scope (must be HKCU or HKLM).' };
  }
  const cleanName = String(name || '').trim();
  if (!cleanName || cleanName.length > 180) {
    return { ok: false, error: 'Invalid startup entry name.' };
  }

  const isAdmin = await checkIsAdmin();
  if (scope === 'HKLM' && !isAdmin) {
    return {
      ok: false,
      error: 'Machine-wide (HKLM) startup entries require running RigPulse as Administrator.',
    };
  }

  const targetEnabled = Boolean(enabled);
  const approvedPath =
    scope === 'HKCU'
      ? 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run'
      : 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run';
  const escapedName = escapePsSingleQuoted(cleanName);

  // Standard 12-byte Windows StartupApproved payload:
  // Enabled:  02 00 00 00 00 00 00 00 00 00 00 00
  // Disabled: 03 00 00 00 <8-byte timestamp>
  const byteExpr = targetEnabled
    ? '[byte[]](2,0,0,0,0,0,0,0,0,0,0,0)'
    : '$ft = [BitConverter]::GetBytes([DateTime]::UtcNow.ToFileTimeUtc()); [byte[]](3,0,0,0) + $ft';

  const script = `
    if (-not (Test-Path '${approvedPath}')) {
      New-Item -Path '${approvedPath}' -Force | Out-Null
    }
    $bytes = ${byteExpr}
    Set-ItemProperty -Path '${approvedPath}' -Name '${escapedName}' -Value $bytes -Type Binary -ErrorAction Stop
    'OK'
  `;

  const res = await runPowerShell(script, { timeoutMs: 8000 });
  if (!res.ok) {
    return { ok: false, error: res.stderr || 'Failed to update StartupApproved registry flag.' };
  }

  if (!skipAudit) {
    await appendAuditEntry({
      category: 'startup',
      action: 'toggle-startup',
      target: `${scope}\\${cleanName}`,
      summary: `${targetEnabled ? 'Enabled' : 'Disabled'} startup item "${cleanName}" (${scope})`,
      before: { scope, name: cleanName, enabled: !targetEnabled },
      after: { scope, name: cleanName, enabled: targetEnabled },
      reversible: true,
    });
  }

  return { ok: true, scope, name: cleanName, enabled: targetEnabled };
}

export async function getTweaksStatus() {
  const isAdmin = await checkIsAdmin();
  const checks = CURATED_TWEAKS.map((t) => {
    const p = escapePsSingleQuoted(t.registryPath);
    const v = escapePsSingleQuoted(t.valueName);
    const id = escapePsSingleQuoted(t.id);
    return `
      $val = $null
      $exists = $false
      if (Test-Path '${p}') {
        $item = Get-ItemProperty -Path '${p}' -Name '${v}' -ErrorAction SilentlyContinue
        if ($null -ne $item) {
          $val = $item.'${v}'
          $exists = $true
        }
      }
      [PSCustomObject]@{ id = '${id}'; exists = $exists; value = $val }
    `;
  }).join('\n');

  const script = `@(\n${checks}\n) | ConvertTo-Json -Depth 3 -Compress`;
  const res = await runPowerShellJson(script, { timeoutMs: 10000 });
  const rawList = res.ok && res.data ? (Array.isArray(res.data) ? res.data : [res.data]) : [];
  const byId = new Map(rawList.map((r) => [r.id, r]));

  const tweaks = CURATED_TWEAKS.map((t) => {
    const detected = byId.get(t.id);
    const currentValue = detected?.exists ? Number(detected.value) : null;
    const isOptimized = currentValue === t.recommendedValue;
    return {
      ...t,
      currentValue,
      exists: Boolean(detected?.exists),
      isOptimized,
      canApply: !t.requiresAdmin || isAdmin,
    };
  });

  return { ok: true, isAdmin, tweaks };
}

export async function applyTweak(tweakId, mode = 'recommended', { skipAudit = false, explicitValue = undefined } = {}) {
  const tweak = CURATED_TWEAKS.find((t) => t.id === tweakId);
  if (!tweak) {
    return { ok: false, error: `Unknown tweak ID "${tweakId}".` };
  }

  const isAdmin = await checkIsAdmin();
  if (tweak.requiresAdmin && !isAdmin) {
    return {
      ok: false,
      error: `"${tweak.title}" modifies HKLM and requires running RigPulse as Administrator.`,
    };
  }

  // Read current state first for exact rollback fidelity
  const p = escapePsSingleQuoted(tweak.registryPath);
  const v = escapePsSingleQuoted(tweak.valueName);
  const readRes = await runPowerShellJson(
    `
    $exists = $false; $val = $null
    if (Test-Path '${p}') {
      $item = Get-ItemProperty -Path '${p}' -Name '${v}' -ErrorAction SilentlyContinue
      if ($null -ne $item) { $exists = $true; $val = $item.'${v}' }
    }
    [PSCustomObject]@{ exists = $exists; value = $val } | ConvertTo-Json -Compress
    `,
    { timeoutMs: 6000 }
  );

  const beforeState = readRes.ok && readRes.data ? readRes.data : { exists: false, value: null };
  const targetValue =
    explicitValue !== undefined
      ? explicitValue
      : mode === 'recommended'
        ? tweak.recommendedValue
        : tweak.defaultValue;

  let writeScript;
  if (targetValue === null) {
    writeScript = `
      if (Test-Path '${p}') {
        Remove-ItemProperty -Path '${p}' -Name '${v}' -ErrorAction SilentlyContinue
      }
      'OK'
    `;
  } else {
    const intVal = Number(targetValue);
    if (!Number.isInteger(intVal)) {
      return { ok: false, error: 'Target registry DWORD must be an integer.' };
    }
    writeScript = `
      if (-not (Test-Path '${p}')) {
        New-Item -Path '${p}' -Force -ErrorAction Stop | Out-Null
      }
      New-ItemProperty -Path '${p}' -Name '${v}' -Value ${intVal} -PropertyType DWord -Force -ErrorAction Stop | Out-Null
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
        exists: beforeState.exists,
        value: beforeState.exists ? Number(beforeState.value) : null,
      },
      after: { tweakId: tweak.id, value: targetValue },
      reversible: true,
    });
  }

  return { ok: true, tweakId: tweak.id, value: targetValue, rebootRequired: tweak.rebootRequired };
}

export async function createRestorePoint(description = 'RigPulse Safety Checkpoint') {
  const isAdmin = await checkIsAdmin();
  if (!isAdmin) {
    return {
      ok: false,
      error: 'Creating a Windows System Restore Point requires Administrator privileges.',
    };
  }
  const safeDesc = escapePsSingleQuoted(String(description).slice(0, 100));
  const res = await runPowerShell(
    `Checkpoint-Computer -Description '${safeDesc}' -RestorePointType 'MODIFY_SETTINGS' -ErrorAction Stop; 'OK'`,
    { timeoutMs: 45000 }
  );
  if (!res.ok) {
    return {
      ok: false,
      error:
        res.stderr ||
        'Could not create Restore Point (Windows limits restore points to once per 24h or System Protection may be turned off).',
    };
  }

  await appendAuditEntry({
    category: 'safety',
    action: 'create-restore-point',
    target: 'Windows System Protection',
    summary: `Created System Restore Point "${description}"`,
    reversible: false,
  });

  return { ok: true, description };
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

  let result;
  if (entry.action === 'set-power-plan' && entry.before?.guid) {
    result = await setPowerPlan(entry.before.guid, { skipAudit: true });
  } else if (entry.action === 'toggle-startup' && entry.before?.name) {
    result = await toggleStartupItem(entry.before, { skipAudit: true });
  } else if (
    (entry.action === 'apply-tweak' || entry.action === 'reset-tweak') &&
    entry.before?.tweakId
  ) {
    result = await applyTweak(entry.before.tweakId, 'default', {
      skipAudit: true,
      explicitValue: entry.before.exists ? entry.before.value : null,
    });
  } else {
    return { ok: false, error: 'No rollback handler for this action type.' };
  }

  if (!result.ok) {
    return result;
  }

  await markAuditReverted(auditId, 'Reverted via RigPulse Rollback Center');
  return { ok: true, revertedId: auditId };
}
