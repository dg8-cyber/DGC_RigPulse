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
AppName=RigPulse
AppVersion={#MyAppVersion}
AppVerName=RigPulse {#MyAppVersion}
AppPublisher=RigPulse Contributors
AppPublisherURL=https://github.com/dg8-cyber/RigPulse
AppSupportURL=https://github.com/dg8-cyber/RigPulse/issues
AppUpdatesURL=https://github.com/dg8-cyber/RigPulse/releases
DefaultDirName={autopf}\RigPulse
DefaultGroupName=RigPulse
DisableProgramGroupPage=yes
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0.17763
LicenseFile=..\LICENSE
SetupIconFile=..\launcher\rigpulse.ico
UninstallDisplayIcon={app}\RigPulse.exe
OutputDir={#OutputDir}
OutputBaseFilename=RigPulse-v{#MyAppVersion}-win-x64-Setup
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

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{group}\RigPulse"; Filename: "{app}\RigPulse.exe"; WorkingDir: "{app}"
Name: "{group}\Uninstall RigPulse"; Filename: "{uninstallexe}"
Name: "{autodesktop}\RigPulse"; Filename: "{app}\RigPulse.exe"; WorkingDir: "{app}"; Tasks: desktopicon

[Run]
Filename: "{app}\RigPulse.exe"; Description: "{cm:LaunchProgram,RigPulse}"; Flags: nowait postinstall skipifsilent
