#ifndef MyAppVersion
  #define MyAppVersion "1.0.0"
#endif

#ifndef MyAppWinVersion
  #define MyAppWinVersion "1.0.0.0"
#endif

#ifndef StageDir
  #define StageDir "..\release\stage-install"
#endif

#ifndef OutputDir
  #define OutputDir "..\release"
#endif

[Setup]
AppId={{8D6B2A1E-9C4F-4E3A-B7D1-4F2C8E91A501}
AppName=DGC_RigPulse
AppVersion={#MyAppVersion}
VersionInfoVersion={#MyAppWinVersion}
AppVerName=DGC_RigPulse {#MyAppVersion}
AppPublisher=DGC_RigPulse Contributors
AppPublisherURL=https://github.com/dg8-cyber/DGC_RigPulse
AppSupportURL=https://github.com/dg8-cyber/DGC_RigPulse/issues
AppUpdatesURL=https://github.com/dg8-cyber/DGC_RigPulse/releases
DefaultDirName={autopf}\DGC_RigPulse
DefaultGroupName=DGC_RigPulse
DisableProgramGroupPage=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
LicenseFile=..\LICENSE
SetupIconFile=..\launcher\dgc_rigpulse.ico
UninstallDisplayIcon={app}\DGC_RigPulse.exe
OutputDir={#OutputDir}
OutputBaseFilename=DGC_RigPulse-v{#MyAppVersion}-win-x64-Setup
Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=admin
CloseApplications=force
CloseApplicationsFilter=*.exe,*.dll
RestartApplications=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Messages]
ConfirmUninstall=Do you want to remove %1?%n%nTweaks and other changes that you made with it stay in place. To put them back first, choose No, open %1, and use Undo All in Safety & Updates.

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[InstallDelete]
Type: files; Name: "{app}\RigPulse.exe"
Type: filesandordirs; Name: "{app}\dist"
Type: filesandordirs; Name: "{app}\server"

[UninstallRun]
Filename: "{sys}\WindowsPowerShell\v1.0\powershell.exe"; WorkingDir: "{app}"; Parameters: "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command ""$cwd = [System.Environment]::CurrentDirectory; $targets = @([System.IO.Path]::Combine($cwd, 'DGC_RigPulse.exe'), [System.IO.Path]::Combine($cwd, 'runtime\node.exe')); Get-Process -Name DGC_RigPulse, node -ErrorAction SilentlyContinue | Where-Object {{ $p = $_.Path; $p -and ($targets -contains $p) } | Stop-Process -Force -ErrorAction SilentlyContinue; exit 0"""; Flags: runhidden; RunOnceId: "StopRigPulseRuntime"

[UninstallDelete]
Type: files; Name: "{commonappdata}\DGC_RigPulse\secure\runtime-*.json"
Type: files; Name: "{commonappdata}\DGC_RigPulse\secure\runtime-*.tmp"
Type: files; Name: "{localappdata}\DGC_RigPulse\runtime\runtime-*.json"
Type: files; Name: "{localappdata}\DGC_RigPulse\runtime\runtime-*.tmp"

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\DGC_RigPulse"; Filename: "{app}\DGC_RigPulse.exe"; WorkingDir: "{app}"
Name: "{group}\Uninstall DGC_RigPulse"; Filename: "{uninstallexe}"
Name: "{autodesktop}\DGC_RigPulse"; Filename: "{app}\DGC_RigPulse.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
; runascurrentuser: DGC_RigPulse.exe needs administrator rights, and "postinstall" alone starts it without them (error 740)
Filename: "{app}\DGC_RigPulse.exe"; Description: "{cm:LaunchProgram,DGC_RigPulse}"; Flags: nowait postinstall skipifsilent runascurrentuser

[Code]
function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  PsExe: String;
  AppDir: String;
  Params: String;
  ResultCode: Integer;
begin
  Result := '';
  PsExe := ExpandConstant('{sys}\WindowsPowerShell\v1.0\powershell.exe');
  AppDir := ExpandConstant('{app}');
  if FileExists(PsExe) and DirExists(AppDir) then
  begin
    { Stop running DGC_RigPulse launcher, backend node.exe + child workers, and gracefully close its dedicated Chromium --app window before replacing files }
    Params :=
      '-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -Command "' +
      '$appDir = [System.Environment]::CurrentDirectory; ' +
      '$targets = @([System.IO.Path]::Combine($appDir, ''DGC_RigPulse.exe''), [System.IO.Path]::Combine($appDir, ''runtime\node.exe'')); ' +
      '$stopped = @(); ' +
      'foreach ($p in @(Get-Process -Name DGC_RigPulse, node -ErrorAction SilentlyContinue)) { ' +
      '  $pp = $null; try { $pp = $p.Path } catch {}; ' +
      '  if ($pp -and ($targets -contains $pp)) { ' +
      '    foreach ($c in @(Get-CimInstance Win32_Process -Filter (''ParentProcessId='' + $p.Id) -ErrorAction SilentlyContinue)) { Stop-Process -Id $c.ProcessId -Force -ErrorAction SilentlyContinue; $stopped += [int]$c.ProcessId }; ' +
      '    Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue; $stopped += [int]$p.Id ' +
      '  } ' +
      '}; ' +
      'for ($i = 0; $i -lt 20 -and $stopped.Count -gt 0; $i++) { ' +
      '  $alive = @($stopped | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue }); ' +
      '  if ($alive.Count -eq 0) { break }; ' +
      '  Start-Sleep -Milliseconds 100 ' +
      '}; ' +
      '$closed = @(); ' +
      'foreach ($b in @(Get-CimInstance Win32_Process -Filter \"Name=''chrome.exe'' OR Name=''msedge.exe'' OR Name=''brave.exe''\" -ErrorAction SilentlyContinue)) { ' +
      '  $cmd = [string]$b.CommandLine; ' +
      '  if (-not $cmd -or ($cmd -match ''(?i)(?:^|\s)--type='')) { continue }; ' +
      '  if (($cmd -match ''(?i)--app=\"?http://127\.0\.0\.1:'') -and ($cmd -match ''(?i)\\DGC_RigPulse\\app-profile(?:[\\/\"]|\s|$)'')) { ' +
      '    $gp = Get-Process -Id $b.ProcessId -ErrorAction SilentlyContinue; ' +
      '    if ($gp -and $gp.CloseMainWindow()) { $closed += [int]$b.ProcessId } ' +
      '  } ' +
      '}; ' +
      'for ($i = 0; $i -lt 20 -and $closed.Count -gt 0; $i++) { ' +
      '  $alive = @($closed | Where-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue }); ' +
      '  if ($alive.Count -eq 0) { break }; ' +
      '  Start-Sleep -Milliseconds 150 ' +
      '}; ' +
      'exit 0"';
    Exec(PsExe, Params, AppDir, SW_HIDE, ewWaitUntilTerminated, ResultCode);
  end;
end;
