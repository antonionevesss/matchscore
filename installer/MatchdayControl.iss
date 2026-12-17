; Inno Setup Script for Matchday Control
; Compile with: iscc installer\MatchdayControl.iss

#define MyAppName "Matchday Control"
#ifndef MyAppVersion
  #define MyAppVersion "2.0.3"
#endif
#define MyAppPublisher "Matchday Control contributors"
#define MyAppExeName "MatchdayControl.exe"

[Setup]
AppId={{8D6B2A1E-5B7B-4C84-B67F-38D69B9C8812}
AppName={#MyAppName}
AppVersion={#MyAppVersion}
AppPublisher={#MyAppPublisher}
DefaultDirName={localappdata}\MatchdayControl
DefaultGroupName={#MyAppName}
DisableProgramGroupPage=yes
OutputDir=..\dist
OutputBaseFilename=MatchdayControl-Setup
SetupIconFile=..\assets\matchday.ico
Compression=lzma2
SolidCompression=yes
WizardStyle=modern
PrivilegesRequired=lowest
PrivilegesRequiredOverridesAllowed=dialog

[Languages]
Name: "english"; MessagesFile: "compiler:Default.isl"
Name: "portuguese"; MessagesFile: "compiler:Languages\Portuguese.isl"

[Tasks]
Name: "desktopicon"; Description: "{cm:CreateDesktopIcon}"; GroupDescription: "{cm:AdditionalIcons}"
Name: "autostart"; Description: "Start automatically when Windows signs in"; GroupDescription: "Matchday automation:"
Name: "firewall"; Description: "Allow LAN mobile access in Windows Firewall (port 8080, requires admin)"; GroupDescription: "Network:"; Flags: unchecked

[Files]
Source: "..\dist\MatchdayControl.exe"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\dist\CHANGELOG.md"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\dist\install-service.cmd"; DestDir: "{app}"; Flags: ignoreversion
Source: "..\dist\uninstall-service.cmd"; DestDir: "{app}"; Flags: ignoreversion

[Icons]
Name: "{group}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"
Name: "{autodesktop}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Tasks: desktopicon
Name: "{userstartup}\{#MyAppName}"; Filename: "{app}\{#MyAppExeName}"; Tasks: autostart

[Run]
Filename: "netsh"; Parameters: "advfirewall firewall add rule name=""Matchday Control"" dir=in action=allow protocol=TCP localport=8080"; Flags: runhidden; Tasks: firewall
Filename: "{app}\{#MyAppExeName}"; Description: "{cm:LaunchProgram,{#StringChange(MyAppName, '&', '&&')}}"; Flags: nowait postinstall skipifsilent
