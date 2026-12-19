#ifndef MyAppVersion
  #define MyAppVersion "1.0.0"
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
VersionInfoVersion={#MyAppVersion}.0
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
CloseApplications=yes
CloseApplicationsFilter=*.exe,*.dll
RestartApplications=no

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"; Flags: unchecked

[InstallDelete]
Type: files; Name: "{app}\RigPulse.exe"

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\DGC_RigPulse"; Filename: "{app}\DGC_RigPulse.exe"; WorkingDir: "{app}"
Name: "{group}\Uninstall DGC_RigPulse"; Filename: "{uninstallexe}"
Name: "{autodesktop}\DGC_RigPulse"; Filename: "{app}\DGC_RigPulse.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{app}\DGC_RigPulse.exe"; Description: "{cm:LaunchProgram,DGC_RigPulse}"; Flags: nowait postinstall skipifsilent
