import { checkIsAdmin, escapePsSingleQuoted, runPowerShell, runPowerShellJson } from './ps.mjs';
import { makeRecordedChange } from './audit-store.mjs';

const VALID_START_TYPES = new Set(['Automatic', 'Manual', 'Disabled']);
const SERVICE_NAME_RE = /^[a-zA-Z0-9._\- ]{1,128}$/;
const TASK_NAME_RE = /^[^\r\n\0*?<>|]{1,180}$/;
const TASK_PATH_RE = /^\\(?:[^\r\n\0*?<>|]+\\)*$/;

const PROTECTED_SERVICE_NAMES = new Set([
  'appinfo',
  'audioendpointbuilder',
  'audiosrv',
  'bfe',
  'bits',
  'brokerinfrastructure',
  'bthserv',
  'coremessagingregistrar',
  'cryptsvc',
  'dcomlaunch',
  'deviceinstall',
  'dhcp',
  'dnscache',
  'dsmsvc',
  'eventlog',
  'gpsvc',
  'keyiso',
  'lanmanserver',
  'lanmanworkstation',
  'lsm',
  'mdcoresvc',
  'mdcorewk',
  'mpssvc',
  'msdtc',
  'netprofm',
  'nlasvc',
  'nsi',
  'plugplay',
  'power',
  'profsvc',
  'rpcss',
  'samss',
  'schedule',
  'securityhealthservice',
  'sense',
  'spooler',
  'staterepository',
  'swprv',
  'sysmain',
  'systemeventsbroker',
  'termservice',
  'trustedinstaller',
  'umrdpservice',
  'usermanager',
  'vaultsvc',
  'vds',
  'vss',
  'w32time',
  'wdnisdrv',
  'wdnissvc',
  'windefend',
  'winmgmt',
  'winrm',
  'wlansvc',
  'wscsvc',
  'wsearch',
  'wuauserv',
]);

const WINDOWS_SYSTEM_PATH_RE =
  /^(?:"?)(?:[a-z]:\\windows\\(?:system32|syswow64|winsxs|servicing|systemapps)|%systemroot%\\(?:system32|syswow64)|\\systemroot\\system32|system32\\)/i;

const SECURITY_SERVICE_RE =
  /anti-?(?:virus|malware|spyware)|(?:internet|total) security|endpoint (?:protection|security)|\b(?:avast|avg\b|avira|bitdefender|crowdstrike|dr\.?web|emsisoft|eset\b|f-secure|hitmanpro|kaspersky|malwarebytes|mcafee|norton|panda security|sentinelone|sophos|symantec|totalav|trend micro|webroot|withsecure|zonealarm)/i;
const ANTI_CHEAT_SERVICE_RE =
  /anti-?cheat|\b(?:battleye|faceit|nprotect|pnkbstr|punkbuster|vgc\b|xigncode)/i;

const inFlightServices = new Set();
const inFlightTasks = new Set();

export function normalizeServiceStartType(rawMode) {
  const s = String(rawMode || '').trim().toLowerCase();
  if (s === 'auto' || s === 'automatic') return 'Automatic';
  if (s === 'manual' || s === 'demand') return 'Manual';
  if (s === 'disabled') return 'Disabled';
  return 'Manual';
}

export function isProtectedWindowsService(service) {
  const name = String(service?.name || '').trim().toLowerCase();
  if (!name || !SERVICE_NAME_RE.test(service?.name || '')) return true;
  if (PROTECTED_SERVICE_NAMES.has(name)) return true;
  // Exclude per-user Windows template services (e.g., CDPUserSvc_12ab3)
  if (/^[a-z0-9]+_[0-9a-f]{4,}$/i.test(name)) return true;

  const pathName = String(service?.pathName || '').trim();
  if (!pathName) return true;
  if (WINDOWS_SYSTEM_PATH_RE.test(pathName)) return true;
  if (/svchost\.exe/i.test(pathName)) return true;

  const company = String(service?.company || '').trim();
  if (/^microsoft\b/i.test(company)) return true;

  return false;
}

/**
 * Recognizes services that are risky to turn off, by their name and maker. It doesn't know them all,
 * so null doesn't mean that turning one off is safe.
 */
export function getServiceKind({ name, displayName, company }) {
  const text = [name, displayName, company].join('\n');
  if (ANTI_CHEAT_SERVICE_RE.test(text)) return 'anti-cheat';
  return SECURITY_SERVICE_RE.test(text) ? 'security' : null;
}

export function isProtectedScheduledTask(taskPath, taskName) {
  const p = String(taskPath || '').trim();
  const n = String(taskName || '').trim();
  if (!p || !n) return true;
  if (!TASK_PATH_RE.test(p) || !TASK_NAME_RE.test(n)) return true;
  if (p.includes('..') || n.includes('..') || n.includes('\\') || n.includes('/')) return true;
  const lowerPath = p.toLowerCase();
  if (lowerPath === '\\microsoft\\' || lowerPath.startsWith('\\microsoft\\')) return true;
  if (lowerPath.startsWith('\\windows\\')) return true;
  if (lowerPath === '\\softlanding\\' || lowerPath.startsWith('\\softlanding\\')) return true;
  const lowerName = n.toLowerCase();
  if (lowerName.startsWith('microsoft') || lowerName.startsWith('windows defender')) return true;
  return false;
}

let thirdPartyServicesInFlight = null;

export async function getThirdPartyServices() {
  if (thirdPartyServicesInFlight) return thirdPartyServicesInFlight;
  const run = getThirdPartyServicesImpl();
  thirdPartyServicesInFlight = run;
  try {
    return await run;
  } finally {
    if (thirdPartyServicesInFlight === run) thirdPartyServicesInFlight = null;
  }
}

async function getThirdPartyServicesImpl() {
  const isAdmin = await checkIsAdmin();
  const res = await runPowerShellJson(
    `
    $metaCache = @{}
    $svcs = @(Get-CimInstance Win32_Service -Property Name,DisplayName,State,StartMode,PathName,Description,ProcessId -ErrorAction SilentlyContinue | ForEach-Object {
      $pn = if ($_.PathName) { ([string]$_.PathName).Trim() } else { '' }
      if (-not $pn) { return }
      if ($pn -match '(?i)(?:svchost\\.exe|^(?:"?)(?:[a-z]:\\\\windows\\\\(?:system32|syswow64|winsxs|servicing|systemapps)|%systemroot%\\\\(?:system32|syswow64)|\\\\systemroot\\\\system32|system32\\\\))') {
        return
      }
      $exePath = $null
      if ($pn -match '^"([^"]+\\.exe)"') { $exePath = $Matches[1] }
      elseif ($pn -match '^([^\\s]+\\.exe)(?=$|\\s)') { $exePath = $Matches[1] }
      elseif ($pn -match '^(.+?\\.exe)(?=$|\\s)') { $exePath = $Matches[1].Trim() }
      $company = $null
      if ($exePath) {
        $metaKey = $exePath.ToLowerInvariant()
        if ($metaCache.ContainsKey($metaKey)) {
          $company = $metaCache[$metaKey]
        } else {
          if (Test-Path -LiteralPath $exePath -PathType Leaf) {
            try {
              $vi = (Get-Item -LiteralPath $exePath -ErrorAction Stop).VersionInfo
              if ($vi -and $vi.CompanyName) { $company = ([string]$vi.CompanyName).Trim() }
            } catch {}
          }
          $metaCache[$metaKey] = $company
        }
      }
      [PSCustomObject]@{
        name = [string]$_.Name
        displayName = if ($_.DisplayName) { [string]$_.DisplayName } else { [string]$_.Name }
        state = if ($_.State) { [string]$_.State } else { 'Unknown' }
        startMode = if ($_.StartMode) { [string]$_.StartMode } else { 'Manual' }
        pathName = $pn
        company = $company
        description = if ($_.Description) { ([string]$_.Description).Trim().Substring(0, [Math]::Min(220, ([string]$_.Description).Trim().Length)) } else { $null }
      }
    })
    @{ items = $svcs } | ConvertTo-Json -Depth 4 -Compress
    `,
    { timeoutMs: 15000 }
  );

  if (!res.ok) {
    return { ok: false, error: res.error || 'Failed to inspect third-party Windows services.' };
  }

  const raw = Array.isArray(res.data?.items)
    ? res.data.items
    : res.data?.items
      ? [res.data.items]
      : [];

  const services = raw
    .filter((s) => s && typeof s === 'object' && !isProtectedWindowsService(s))
    .map((s) => ({
      name: String(s.name).trim(),
      displayName: String(s.displayName || s.name).trim(),
      state: String(s.state || 'Unknown'),
      startType: normalizeServiceStartType(s.startMode),
      pathName: String(s.pathName || ''),
      company: typeof s.company === 'string' && s.company.trim() ? s.company.trim() : null,
      description:
        typeof s.description === 'string' && s.description.trim() ? s.description.trim() : null,
      kind: getServiceKind(s),
      requiresAdmin: true,
    }))
    .sort((a, b) => {
      const rank = (s) => (s.startType === 'Automatic' ? 0 : s.startType === 'Manual' ? 1 : 2);
      const diff = rank(a) - rank(b);
      if (diff !== 0) return diff;
      return a.displayName.localeCompare(b.displayName);
    });

  return {
    ok: true,
    isAdmin,
    scannedAt: new Date().toISOString(),
    services,
  };
}

async function inspectService(name) {
  const wqlName = name.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  return runPowerShellJson(
    `
      $svc = Get-CimInstance Win32_Service -Filter "Name='${escapePsSingleQuoted(wqlName)}'" -ErrorAction SilentlyContinue | Select-Object -First 1
      if (-not $svc) {
        [PSCustomObject]@{ found = $false } | ConvertTo-Json -Compress
        exit 0
      }
      $pn = if ($svc.PathName) { ([string]$svc.PathName).Trim() } else { '' }
      $exePath = $null
      if ($pn -match '^"([^"]+\\.exe)"') { $exePath = $Matches[1] }
      elseif ($pn -match '^([^\\s]+\\.exe)(?=$|\\s)') { $exePath = $Matches[1] }
      elseif ($pn -match '^(.+?\\.exe)(?=$|\\s)') { $exePath = $Matches[1].Trim() }
      $company = $null
      if ($exePath -and (Test-Path -LiteralPath $exePath -PathType Leaf)) {
        try {
          $vi = (Get-Item -LiteralPath $exePath -ErrorAction Stop).VersionInfo
          if ($vi -and $vi.CompanyName) { $company = ([string]$vi.CompanyName).Trim() }
        } catch {}
      }
      $delayedAutostart = $false
      try {
        $svcReg = Get-ItemProperty -LiteralPath "HKLM:\\SYSTEM\\CurrentControlSet\\Services\\$($svc.Name)" -Name 'DelayedAutostart' -ErrorAction Stop
        if ($null -ne $svcReg.DelayedAutostart -and [int]$svcReg.DelayedAutostart -eq 1) {
          $delayedAutostart = $true
        }
      } catch {}
      [PSCustomObject]@{
        found = $true
        name = [string]$svc.Name
        displayName = if ($svc.DisplayName) { [string]$svc.DisplayName } else { [string]$svc.Name }
        startMode = [string]$svc.StartMode
        delayedAutostart = $delayedAutostart
        pathName = $pn
        company = $company
      } | ConvertTo-Json -Compress
      `,
    { timeoutMs: 8000 }
  );
}

export async function setServiceStartupMode(
  serviceName,
  targetStartType,
  { skipAudit = false, expectedStartType = null, delayedAutostart = null } = {}
) {
  const name = typeof serviceName === 'string' ? serviceName.trim() : '';
  const startType = typeof targetStartType === 'string' ? targetStartType.trim() : '';

  if (!name || !SERVICE_NAME_RE.test(name)) {
    return { ok: false, error: 'Invalid Windows service name.' };
  }
  if (!VALID_START_TYPES.has(startType)) {
    return { ok: false, error: 'Start type must be Automatic, Manual, or Disabled.' };
  }

  const lockKey = name.toLowerCase();
  if (inFlightServices.has(lockKey)) {
    return { ok: false, error: `Service "${name}" is already being updated.` };
  }
  inFlightServices.add(lockKey);

  try {
    const isAdmin = await checkIsAdmin();
    if (!isAdmin) {
      return {
        ok: false,
        error: 'Changing Windows service startup modes requires Administrator privileges.',
      };
    }

    const inspectRes = await inspectService(name);
    if (!inspectRes.ok || !inspectRes.data) {
      return { ok: false, error: inspectRes.error || `Could not inspect service "${name}".` };
    }
    if (!inspectRes.data.found) {
      return { ok: false, error: `Windows service "${name}" was not found.` };
    }
    if (isProtectedWindowsService(inspectRes.data)) {
      return {
        ok: false,
        error: `Refused to modify "${name}": core Windows and Microsoft services are protected.`,
      };
    }

    const beforeStartType = normalizeServiceStartType(inspectRes.data.startMode);
    const beforeDelayed = Boolean(inspectRes.data.delayedAutostart);
    const wantDelayed = startType === 'Automatic' && delayedAutostart === true;
    if (
      beforeStartType === startType &&
      (delayedAutostart === null || beforeDelayed === wantDelayed)
    ) {
      return { ok: true, name, startType, unchanged: true };
    }

    const { name: serviceId, displayName } = inspectRes.data;
    const isDelayedRetry = beforeStartType === startType && wantDelayed && !beforeDelayed;
    if (expectedStartType && beforeStartType !== expectedStartType && !isDelayedRetry) {
      return {
        ok: false,
        needsConfirm: true,
        error: `The service "${displayName}" has changed since. Its startup is now ${beforeStartType}. Undoing this sets it to ${startType}.`,
      };
    }

    const change = async () => {
      const escapedName = escapePsSingleQuoted(name);
      const delayedClause = wantDelayed
        ? `; & "$env:SystemRoot\\System32\\sc.exe" config '${escapedName}' start= delayed-auto | Out-Null; if ($LASTEXITCODE -ne 0) { throw 'Failed to restore delayed auto-start.' }`
        : '';
      const setRes = await runPowerShell(
        `Set-Service -Name '${escapedName}' -StartupType '${startType}' -ErrorAction Stop${delayedClause}; 'OK'`,
        { timeoutMs: 10000 }
      );
      if (!setRes.ok) {
        return {
          ok: false,
          error: setRes.stderr || `Failed to update startup type for "${name}".`,
        };
      }
      return { ok: true, name: serviceId, startType, beforeStartType };
    };
    if (skipAudit) return await change();

    return await makeRecordedChange(
      {
        category: 'service',
        action: 'set-service-startup',
        target: serviceId,
        summary: `Changed service "${displayName}" startup: ${beforeStartType} -> ${startType}`,
        before: {
          name: serviceId,
          startType: beforeStartType,
          ...(beforeStartType === 'Automatic' && beforeDelayed ? { delayedAutostart: true } : {}),
        },
        after: { name: serviceId, startType },
        reversible: true,
      },
      {
        change,
        isUnchanged: async () => {
          const now = await inspectService(name);
          return Boolean(
            now.data?.found && normalizeServiceStartType(now.data.startMode) === beforeStartType
          );
        },
      }
    );
  } finally {
    inFlightServices.delete(lockKey);
  }
}

let thirdPartyTasksInFlight = null;

export async function getThirdPartyScheduledTasks() {
  if (thirdPartyTasksInFlight) return thirdPartyTasksInFlight;
  const run = getThirdPartyScheduledTasksImpl();
  thirdPartyTasksInFlight = run;
  try {
    return await run;
  } finally {
    if (thirdPartyTasksInFlight === run) thirdPartyTasksInFlight = null;
  }
}

async function getThirdPartyScheduledTasksImpl() {
  const isAdmin = await checkIsAdmin();
  const res = await runPowerShellJson(
    `
    $tasks = $null
    try {
      $svc = New-Object -ComObject 'Schedule.Service'
      $svc.Connect()
      $stateMap = @{ 1 = 'Disabled'; 2 = 'Queued'; 3 = 'Ready'; 4 = 'Running' }
      $collected = New-Object System.Collections.Generic.List[object]
      $queue = New-Object System.Collections.Generic.Queue[object]
      $queue.Enqueue($svc.GetFolder('\\'))
      while ($queue.Count -gt 0) {
        $folder = $queue.Dequeue()
        $fp = [string]$folder.Path
        $normPath = if ($fp.EndsWith('\\')) { $fp } else { "$fp\\" }
        $lower = $normPath.ToLowerInvariant()
        if ($lower -eq '\\microsoft\\' -or $lower.StartsWith('\\microsoft\\') -or $lower.StartsWith('\\windows\\') -or $lower -eq '\\softlanding\\' -or $lower.StartsWith('\\softlanding\\')) {
          continue
        }
        try {
          foreach ($sub in @($folder.GetFolders(0))) {
            if ($sub) { $queue.Enqueue($sub) }
          }
        } catch {}
        try {
          foreach ($t in @($folder.GetTasks(1))) {
            $actionSummary = ''
            $author = $null
            $desc = $null
            try {
              $def = $t.Definition
              if ($def -and $def.RegistrationInfo) {
                if ($def.RegistrationInfo.Author) { $author = ([string]$def.RegistrationInfo.Author).Trim() }
                if ($def.RegistrationInfo.Description) { $desc = ([string]$def.RegistrationInfo.Description).Trim() }
              }
              if ($def -and $def.Actions) {
                foreach ($act in $def.Actions) {
                  if ($act -and $act.Type -eq 0 -and $act.Path) {
                    $actionSummary = ([string]$act.Path).Trim()
                    if ($act.Arguments) { $actionSummary = "$actionSummary $([string]$act.Arguments)".Trim() }
                    break
                  }
                }
              }
            } catch {}
            $lastRun = $null
            $nextRun = $null
            try {
              $lr = $t.LastRunTime
              if ($lr -and $lr.Year -gt 1999) { $lastRun = ([datetime]$lr).ToUniversalTime().ToString('o') }
            } catch {}
            try {
              $nr = $t.NextRunTime
              if ($nr -and $nr.Year -gt 1999) { $nextRun = ([datetime]$nr).ToUniversalTime().ToString('o') }
            } catch {}
            if ($desc -and $desc.Length -gt 220) { $desc = $desc.Substring(0, 220) }
            $stInt = [int]$t.State
            $stStr = if ($stateMap.ContainsKey($stInt)) { $stateMap[$stInt] } else { 'Unknown' }
            [void]$collected.Add([PSCustomObject]@{
              taskName = [string]$t.Name
              taskPath = $normPath
              state = $stStr
              author = $author
              description = $desc
              action = $actionSummary
              lastRunTime = $lastRun
              nextRunTime = $nextRun
            })
          }
        } catch {}
      }
      $tasks = @($collected)
    } catch {
      $tasks = @(Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object {
        $_.TaskPath -and ($_.TaskPath -notlike '\\Microsoft\\*') -and ($_.TaskPath -notlike '\\Windows\\*') -and ($_.TaskPath -notlike '\\SoftLanding\\*')
      } | ForEach-Object {
        $actionSummary = ''
        try {
          $execAction = @($_.Actions | Where-Object { $_.Execute }) | Select-Object -First 1
          if ($execAction) {
            $actionSummary = ([string]$execAction.Execute).Trim()
            if ($execAction.Arguments) {
              $actionSummary = "$actionSummary $([string]$execAction.Arguments)".Trim()
            }
          }
        } catch {}
        $lastRun = $null
        $nextRun = $null
        try {
          $info = Get-ScheduledTaskInfo -TaskName $_.TaskName -TaskPath $_.TaskPath -ErrorAction Stop
          if ($info.LastRunTime -and $info.LastRunTime.Year -gt 1999) {
            $lastRun = $info.LastRunTime.ToUniversalTime().ToString('o')
          }
          if ($info.NextRunTime -and $info.NextRunTime.Year -gt 1999) {
            $nextRun = $info.NextRunTime.ToUniversalTime().ToString('o')
          }
        } catch {}
        $desc = if ($_.Description) { ([string]$_.Description).Trim() } else { $null }
        if ($desc -and $desc.Length -gt 220) { $desc = $desc.Substring(0, 220) }
        [PSCustomObject]@{
          taskName = [string]$_.TaskName
          taskPath = [string]$_.TaskPath
          state = [string]$_.State
          author = if ($_.Author) { ([string]$_.Author).Trim() } else { $null }
          description = $desc
          action = $actionSummary
          lastRunTime = $lastRun
          nextRunTime = $nextRun
        }
      })
    }
    @{ items = $tasks } | ConvertTo-Json -Depth 4 -Compress
    `,
    { timeoutMs: 15000 }
  );

  if (!res.ok) {
    return { ok: false, error: res.error || 'Failed to inspect scheduled tasks.' };
  }

  const raw = Array.isArray(res.data?.items)
    ? res.data.items
    : res.data?.items
      ? [res.data.items]
      : [];

  const tasks = raw
    .filter(
      (t) =>
        t &&
        typeof t === 'object' &&
        !isProtectedScheduledTask(t.taskPath, t.taskName)
    )
    .map((t) => {
      const state = String(t.state || 'Unknown');
      const enabled = state.toLowerCase() !== 'disabled';
      return {
        id: `${t.taskPath}${t.taskName}`,
        taskName: String(t.taskName),
        taskPath: String(t.taskPath),
        state,
        enabled,
        author: typeof t.author === 'string' && t.author.trim() ? t.author.trim() : null,
        description:
          typeof t.description === 'string' && t.description.trim() ? t.description.trim() : null,
        action: typeof t.action === 'string' ? t.action : '',
        lastRunTime: typeof t.lastRunTime === 'string' ? t.lastRunTime : null,
        nextRunTime: typeof t.nextRunTime === 'string' ? t.nextRunTime : null,
        requiresAdmin: true,
      };
    })
    .sort((a, b) => {
      if (a.enabled !== b.enabled) return a.enabled ? -1 : 1;
      return a.taskName.localeCompare(b.taskName);
    });

  return {
    ok: true,
    isAdmin,
    scannedAt: new Date().toISOString(),
    tasks,
  };
}

async function inspectScheduledTask(taskPath, taskName) {
  return runPowerShellJson(
    `
      $targetPath = '${escapePsSingleQuoted(taskPath)}'
      $targetName = '${escapePsSingleQuoted(taskName)}'
      if (($targetPath -match '[\\*\\?\\[\\]]') -or ($targetName -match '[\\*\\?\\[\\]]')) {
        $t = Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object { $_.TaskPath -eq $targetPath -and $_.TaskName -eq $targetName } | Select-Object -First 1
      } else {
        $t = Get-ScheduledTask -TaskPath $targetPath -TaskName $targetName -ErrorAction SilentlyContinue | Where-Object { $_.TaskPath -eq $targetPath -and $_.TaskName -eq $targetName } | Select-Object -First 1
      }
      if (-not $t) {
        [PSCustomObject]@{ found = $false } | ConvertTo-Json -Compress
        exit 0
      }
      [PSCustomObject]@{
        found = $true
        state = [string]$t.State
      } | ConvertTo-Json -Compress
      `,
    { timeoutMs: 8000 }
  );
}

const isTaskEnabled = (state) => String(state || '').toLowerCase() !== 'disabled';

export async function toggleScheduledTask(
  { taskPath, taskName, enabled },
  { skipAudit = false } = {}
) {
  const cleanPath = typeof taskPath === 'string' ? taskPath.trim() : '';
  const cleanName = typeof taskName === 'string' ? taskName.trim() : '';
  if (typeof enabled !== 'boolean') {
    return { ok: false, error: 'enabled must be a boolean.' };
  }
  if (isProtectedScheduledTask(cleanPath, cleanName)) {
    return {
      ok: false,
      error: 'Refused to modify Microsoft/Windows core scheduled task or invalid task path.',
    };
  }

  const lockKey = `${cleanPath}${cleanName}`.toLowerCase();
  if (inFlightTasks.has(lockKey)) {
    return { ok: false, error: `Scheduled task "${cleanName}" is already being updated.` };
  }
  inFlightTasks.add(lockKey);

  try {
    const isAdmin = await checkIsAdmin();
    if (!isAdmin) {
      return {
        ok: false,
        error: 'Enabling or disabling scheduled tasks requires Administrator privileges.',
      };
    }

    const readRes = await inspectScheduledTask(cleanPath, cleanName);
    if (!readRes.ok || !readRes.data) {
      return { ok: false, error: readRes.error || `Could not inspect scheduled task "${cleanName}".` };
    }
    if (!readRes.data.found) {
      return { ok: false, error: `Scheduled task "${cleanPath}${cleanName}" was not found.` };
    }

    const wasEnabled = isTaskEnabled(readRes.data.state);
    if (wasEnabled === enabled) {
      return { ok: true, taskPath: cleanPath, taskName: cleanName, enabled, unchanged: true };
    }

    const cmdlet = enabled ? 'Enable-ScheduledTask' : 'Disable-ScheduledTask';
    const change = async () => {
      const toggleRes = await runPowerShell(
        `$targetPath = '${escapePsSingleQuoted(cleanPath)}'; $targetName = '${escapePsSingleQuoted(cleanName)}'; $t = if (($targetPath -match '[\\*\\?\\[\\]]') -or ($targetName -match '[\\*\\?\\[\\]]')) { Get-ScheduledTask -ErrorAction SilentlyContinue | Where-Object { $_.TaskPath -eq $targetPath -and $_.TaskName -eq $targetName } | Select-Object -First 1 } else { Get-ScheduledTask -TaskPath $targetPath -TaskName $targetName -ErrorAction SilentlyContinue | Where-Object { $_.TaskPath -eq $targetPath -and $_.TaskName -eq $targetName } | Select-Object -First 1 }; if (-not $t) { throw 'Scheduled task not found.' }; $t | ${cmdlet} -ErrorAction Stop | Out-Null; 'OK'`,
        { timeoutMs: 10000 }
      );
      if (!toggleRes.ok) {
        return {
          ok: false,
          error:
            toggleRes.stderr ||
            `Failed to ${enabled ? 'enable' : 'disable'} scheduled task "${cleanName}".`,
        };
      }
      return { ok: true, taskPath: cleanPath, taskName: cleanName, enabled };
    };
    if (skipAudit) return await change();

    return await makeRecordedChange(
      {
        category: 'task',
        action: 'toggle-scheduled-task',
        target: `${cleanPath}${cleanName}`,
        summary: `${enabled ? 'Enabled' : 'Disabled'} scheduled task "${cleanName}" (${cleanPath})`,
        before: { taskPath: cleanPath, taskName: cleanName, enabled: wasEnabled },
        after: { taskPath: cleanPath, taskName: cleanName, enabled },
        reversible: true,
      },
      {
        change,
        isUnchanged: async () => {
          const now = await inspectScheduledTask(cleanPath, cleanName);
          return Boolean(now.data?.found) && isTaskEnabled(now.data.state) === wasEnabled;
        },
      }
    );
  } finally {
    inFlightTasks.delete(lockKey);
  }
}
