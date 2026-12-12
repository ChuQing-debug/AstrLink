; AstrLink Inno Setup 脚本（Windows x64，per-user 安装）
;
; 由 scripts/release-win.mjs 调用：
;   ISCC.exe /DAppVersion=0.5.0 /DAppVersionNumeric=0.5.0.0 \
;            /DSourceExe=...\astrlink.exe /DOutputDir=... installer\astrlink.iss
;
; 设计要点：
; - 安装目录 %LOCALAPPDATA%\AstrLink，与旧 Tauri NSIS 默认路径一致，升级不产生第二份副本；
; - WebView2 运行时缺失时静默安装内置 bootstrapper（离线可用）；
; - 首次从 NSIS/MSI 迁移时静默卸载旧版（保留 AppData 用户数据）；
; - 自动更新以 /VERYSILENT /CLOSEAPPLICATIONS 调用，安装完成后 [Run] 自动重启应用。

#ifndef AppVersion
  #define AppVersion "0.0.0"
#endif
#ifndef AppVersionNumeric
  #define AppVersionNumeric "0.0.0.0"
#endif
#ifndef SourceExe
  #define SourceExe "..\src-tauri\target\release\astrlink.exe"
#endif
#ifndef OutputDir
  #define OutputDir "..\dist-installer"
#endif
#ifndef WebView2Bootstrapper
  #define WebView2Bootstrapper "MicrosoftEdgeWebview2Setup.exe"
#endif

[Setup]
AppId={{B7C4E2F6-3A1D-4F0B-9C6E-2D8A5F1B7C93}
AppName=AstrLink
AppVersion={#AppVersion}
AppVerName=AstrLink {#AppVersion}
AppPublisher=ChuQing
AppPublisherURL=https://github.com/ChuQing-debug/AstrLink
AppSupportURL=https://github.com/ChuQing-debug/AstrLink/issues
AppUpdatesURL=https://github.com/ChuQing-debug/AstrLink/releases
LicenseFile=..\LICENSE

DefaultDirName={localappdata}\AstrLink
DefaultGroupName=AstrLink
DisableDirPage=yes
DisableProgramGroupPage=yes
UsePreviousAppDir=yes
AllowNoIcons=yes
PrivilegesRequired=lowest

ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
MinVersion=10.0

OutputDir={#OutputDir}
OutputBaseFilename=AstrLink_{#AppVersion}_x64-setup
SetupIconFile=..\src-tauri\icons\icon.ico
UninstallDisplayIcon={app}\AstrLink.exe
UninstallDisplayName=AstrLink

Compression=lzma2/ultra64
SolidCompression=yes
WizardStyle=modern
CloseApplications=yes
RestartApplications=no
SetupLogging=yes

VersionInfoVersion={#AppVersionNumeric}
VersionInfoProductVersion={#AppVersion}
VersionInfoProductName=AstrLink
VersionInfoCompany=ChuQing
VersionInfoDescription=AstrLink Setup

[Languages]
Name: "chinesesimplified"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"

[Tasks]
Name: "desktopicon"; Description: "创建桌面快捷方式"; GroupDescription: "附加任务："; Flags: unchecked

[Files]
Source: "{#SourceExe}"; DestDir: "{app}"; DestName: "AstrLink.exe"; Flags: ignoreversion
; dontcopy：仅在 WebView2 缺失时由 [Code] 解压到临时目录执行
Source: "{#WebView2Bootstrapper}"; DestDir: "{tmp}"; Flags: dontcopy

[Icons]
Name: "{autoprograms}\AstrLink"; Filename: "{app}\AstrLink.exe"
Name: "{autodesktop}\AstrLink"; Filename: "{app}\AstrLink.exe"; Tasks: desktopicon

[Run]
Filename: "{app}\AstrLink.exe"; Description: "启动 AstrLink"; Flags: nowait postinstall

[Code]
const
  WebView2ClientKey = 'Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';

function WebView2Installed: Boolean;
var
  Version: String;
begin
  Result := False;
  if RegQueryStringValue(HKLM, 'SOFTWARE\WOW6432Node\' + WebView2ClientKey, 'pv', Version)
     and (Version <> '') and (Version <> '0.0.0.0') then
    Result := True
  else if RegQueryStringValue(HKLM, 'SOFTWARE\' + WebView2ClientKey, 'pv', Version)
     and (Version <> '') and (Version <> '0.0.0.0') then
    Result := True
  else if RegQueryStringValue(HKCU, 'Software\' + WebView2ClientKey, 'pv', Version)
     and (Version <> '') and (Version <> '0.0.0.0') then
    Result := True;
end;

procedure InstallWebView2IfNeeded;
var
  ResultCode: Integer;
begin
  if WebView2Installed then
    Exit;
  ExtractTemporaryFile('MicrosoftEdgeWebview2Setup.exe');
  Exec(
    ExpandConstant('{tmp}\MicrosoftEdgeWebview2Setup.exe'),
    '/silent /install',
    '',
    SW_HIDE,
    ewWaitUntilTerminated,
    ResultCode
  );
end;

{ 卸载指定根键下 DisplayName=AstrLink 且 WindowsInstaller=1 的 MSI 产品 }
procedure UninstallMsiEntries(const RootKey: Integer; const UninstallKey: String);
var
  Names: TArrayOfString;
  Index: Integer;
  Key: String;
  DisplayName: String;
  IsMsi: Cardinal;
  ResultCode: Integer;
begin
  if not RegGetSubkeyNames(RootKey, UninstallKey, Names) then
    Exit;
  for Index := 0 to GetArrayLength(Names) - 1 do
  begin
    Key := UninstallKey + '\' + Names[Index];
    DisplayName := '';
    IsMsi := 0;
    if RegQueryStringValue(RootKey, Key, 'DisplayName', DisplayName)
       and (LowerCase(DisplayName) = 'astrlink')
       and RegQueryDWordValue(RootKey, Key, 'WindowsInstaller', IsMsi)
       and (IsMsi = 1) then
    begin
      Exec(
        'msiexec.exe',
        '/x ' + Names[Index] + ' /qn /norestart',
        '',
        SW_HIDE,
        ewWaitUntilTerminated,
        ResultCode
      );
    end;
  end;
end;

{ 迁移旧版：Tauri NSIS 键名固定为 AstrLink；MSI 走 ProductCode 枚举。保留 AppData 用户数据。 }
procedure RemoveOldInstallations;
var
  UninstallString: String;
  InstallLocation: String;
  WaitIndex: Integer;
  ResultCode: Integer;
begin
  { 自动更新时应用已退出；手动安装时先结束仍在运行的旧进程，避免旧卸载器被占用文件阻塞。 }
  Exec('taskkill.exe', '/F /IM AstrLink.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);

  UninstallString := '';
  InstallLocation := '';
  if not RegQueryStringValue(
    HKCU,
    'Software\Microsoft\Windows\CurrentVersion\Uninstall\AstrLink',
    'UninstallString',
    UninstallString
  ) then
  begin
    if not RegQueryStringValue(
      HKLM,
      'Software\Microsoft\Windows\CurrentVersion\Uninstall\AstrLink',
      'UninstallString',
      UninstallString
    ) then
      RegQueryStringValue(
        HKLM,
        'Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\AstrLink',
        'UninstallString',
        UninstallString
      );
  end;

  { 旧 NSIS 会记录安装目录；用于等待卸载真正结束（NSIS 卸载器可能转交临时副本后立即返回）。 }
  if not RegQueryStringValue(
    HKCU,
    'Software\Microsoft\Windows\CurrentVersion\Uninstall\AstrLink',
    'InstallLocation',
    InstallLocation
  ) then
  begin
    if not RegQueryStringValue(
      HKLM,
      'Software\Microsoft\Windows\CurrentVersion\Uninstall\AstrLink',
      'InstallLocation',
      InstallLocation
    ) then
      RegQueryStringValue(
        HKLM,
        'Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\AstrLink',
        'InstallLocation',
        InstallLocation
      );
  end;

  // Inno 自己的卸载键是 {AppId}_is1，不会命中上面的 AstrLink 键；
  // unins000.exe 判断是额外保险，避免升级时误删新版。
  if (UninstallString <> '') and (Pos('unins000.exe', LowerCase(UninstallString)) = 0) then
  begin
    Exec(RemoveQuotes(UninstallString), '/S', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
    InstallLocation := RemoveQuotes(InstallLocation);
    if InstallLocation <> '' then
    begin
      for WaitIndex := 0 to 75 do
      begin
        if not FileExists(InstallLocation + '\uninstall.exe') then
          Break;
        Sleep(200);
      end;
    end;
  end;

  UninstallMsiEntries(HKLM, 'Software\Microsoft\Windows\CurrentVersion\Uninstall');
  UninstallMsiEntries(HKLM, 'Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall');
  UninstallMsiEntries(HKCU, 'Software\Microsoft\Windows\CurrentVersion\Uninstall');
end;

procedure CurStepChanged(CurStep: TSetupStep);
begin
  if CurStep = ssInstall then
  begin
    RemoveOldInstallations;
    InstallWebView2IfNeeded;
  end;
end;
