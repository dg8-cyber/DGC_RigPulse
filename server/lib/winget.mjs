import path from 'node:path';
import { checkIsAdminStrict, runExe, runPowerShellJson } from './ps.mjs';

const DLL_NOT_FOUND = 0xc0000135;

/**
 * Finds the real winget program, for use with administrator rights. The usual `winget` command is a
 * link in the signed-in person's own app folder, where any program they run can put something else.
 * The real one is in the folder where Windows keeps installed apps, which it protects.
 */
async function findProtectedWinget() {
  const res = await runPowerShellJson(
    `
    $app = Get-AppxPackage -Name 'Microsoft.DesktopAppInstaller' -ErrorAction Stop |
      Where-Object { $_.PackageFamilyName -eq 'Microsoft.DesktopAppInstaller_8wekyb3d8bbwe' } |
      Sort-Object { [version]$_.Version } -Descending | Select-Object -First 1
    if (-not $app) {
      $app = Get-AppxPackage -AllUsers -Name 'Microsoft.DesktopAppInstaller' -ErrorAction SilentlyContinue |
        Where-Object { $_.PackageFamilyName -eq 'Microsoft.DesktopAppInstaller_8wekyb3d8bbwe' } |
        Sort-Object { [version]$_.Version } -Descending | Select-Object -First 1
    }
    [PSCustomObject]@{
      appsFolder = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'WindowsApps'
      installed = [bool]$app
      folder = [string]$app.InstallLocation
      libraryFolders = @($app.Dependencies | ForEach-Object { [string]$_.InstallLocation })
    } | ConvertTo-Json -Compress
    `,
    { timeoutMs: 15000 }
  );
  if (!res.ok || !res.data) {
    return { installed: true, exe: null, lookupError: res.error || null };
  }

  const { appsFolder, installed, folder, libraryFolders } = res.data;
  const isProtected = (f) => path.win32.dirname(f).toLowerCase() === appsFolder.toLowerCase();
  const libraries = [libraryFolders ?? []].flat().filter(isProtected);
  return {
    installed,
    exe: isProtected(folder) ? path.win32.join(folder, 'winget.exe') : null,
    // Started this way, winget only finds these libraries in System32, where not every PC has them.
    env: { ...process.env, PATH: [...libraries, process.env.PATH].join(';') },
  };
}

/** Runs winget and answers like `runExe`. */
export async function runWinget(args, options) {
  const isAdmin = await checkIsAdminStrict().catch(() => true);
  if (!isAdmin) return runExe('winget', args, options);

  const winget = await findProtectedWinget();
  if (!winget.installed) {
    return { ok: false, stdout: '', stderr: 'winget is not installed.', exitCode: 1, code: 'ENOENT' };
  }
  if (winget.lookupError) {
    return { ok: false, notStarted: true, stdout: '', stderr: winget.lookupError, exitCode: 1 };
  }
  const res = winget.exe ? await runExe(winget.exe, args, { ...options, env: winget.env }) : null;
  const started =
    res &&
    (!res.code || res.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') &&
    Number(res.exitCode) >>> 0 !== DLL_NOT_FOUND;
  if (started) return res;
  return {
    ok: false,
    notStarted: true,
    stdout: '',
    stderr:
      'RigPulse could not start winget, the app installer of Windows, from the folder that Windows protects. You can still update your apps yourself: open PowerShell from the Start menu and type "winget upgrade --all".',
    exitCode: 1,
  };
}
