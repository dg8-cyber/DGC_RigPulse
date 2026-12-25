import { runPowerShellJson } from './ps.mjs';

// "Enabled" and "enabled by policy" in Windows' StartupTaskState
const ENABLED_STATES = new Set([2, 4]);
const STORE_STARTUP_CACHE_TTL_MS = 20_000;

let cachedStoreStartup = null;
let cachedStoreStartupAt = 0;
let cachedStoreStartupGen = 0;
let storeStartupGen = 0;
let storeStartupInFlight = null;

/**
 * Lists the Microsoft Store apps that can start with Windows. Each app names its startup tasks in its
 * manifest, and Windows keeps for each person whether they are on. Only Windows itself may change that,
 * so RigPulse shows it and leaves the switch to Windows Settings. Returns null when it can't be read.
 */
export async function getStoreStartupApps({ fresh = false } = {}) {
  if (
    !fresh &&
    cachedStoreStartup !== null &&
    Date.now() - cachedStoreStartupAt < STORE_STARTUP_CACHE_TTL_MS
  ) {
    return cachedStoreStartup;
  }
  if (!fresh && storeStartupInFlight) return storeStartupInFlight;

  const gen = ++storeStartupGen;
  const run = getStoreStartupAppsImpl();
  storeStartupInFlight = run;
  try {
    const result = await run;
    if (result !== null && gen >= cachedStoreStartupGen) {
      cachedStoreStartup = result;
      cachedStoreStartupAt = Date.now();
      cachedStoreStartupGen = gen;
    }
    return result;
  } finally {
    if (storeStartupInFlight === run) storeStartupInFlight = null;
  }
}

async function getStoreStartupAppsImpl() {
  const res = await runPowerShellJson(
    `
    $ErrorActionPreference = 'Stop'
    $states = 'HKCU:\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\CurrentVersion\\AppModel\\SystemAppData'
    $appsFolder = (New-Object -ComObject Shell.Application).NameSpace('shell:AppsFolder')
    $tasks = @()
    foreach ($app in @(Get-AppxPackage -PackageTypeFilter Main)) {
      $manifest = $null
      try { $manifest = [IO.File]::ReadAllText((Join-Path $app.InstallLocation 'AppxManifest.xml')) } catch {}
      if (-not $manifest -or -not $manifest.Contains('StartupTask')) { continue }
      try {
        $xml = [xml]$manifest
        foreach ($task in @($xml.SelectNodes("//*[local-name()='StartupTask']"))) {
          $appIdNode = $task.SelectSingleNode("ancestor::*[local-name()='Application']/@Id")
          if (-not $appIdNode -or -not $appIdNode.Value) { continue }
          $appId = $appIdNode.Value
          $entry = $appsFolder.ParseName("$($app.PackageFamilyName)!$appId")
          $state = $null
          $key = "$states\\$($app.PackageFamilyName)\\$($task.TaskId)"
          if (Test-Path -LiteralPath $key) { $state = (Get-Item -LiteralPath $key).GetValue('State') }
          $tasks += [PSCustomObject]@{
            family = $app.PackageFamilyName
            taskId = $task.TaskId
            names = @($task.DisplayName, $entry.Name, $app.Name)
            publisher = $xml.Package.Properties.PublisherDisplayName
            state = $state
            onByDefault = ($task.Enabled -eq 'true')
          }
        }
      } catch {}
    }
    ConvertTo-Json $tasks -Depth 3 -Compress
    `,
    { timeoutMs: 20000 }
  );
  if (!res.ok) return null;

  // Texts that start with "ms-resource:" are only names of translations.
  const isText = (text) => typeof text === 'string' && text.trim() && !text.startsWith('ms-resource:');
  return [res.data ?? []].flat().map((task) => ({
    id: `Store::${task.family}::${task.taskId}`,
    scope: 'HKCU',
    runKey: 'StoreApp',
    name: task.taskId,
    displayName: task.names.find(isText),
    command: task.family,
    enabled: typeof task.state === 'number' ? ENABLED_STATES.has(task.state) : task.onByDefault,
    requiresAdmin: false,
    publisher: isText(task.publisher) ? task.publisher : null,
  }));
}
