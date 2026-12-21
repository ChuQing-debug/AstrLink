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
; - 自动更新以 /VERYSILENT /CLOSEAPPLICATIONS 调用，安装完成后 [Run] 自动重启应用；
; - 卸载开始时弹窗询问是否删除用户数据（默认保留）：清理应用数据目录，
;   含用户自定义数据根目录（读 datadir.rs 写入的 data-root.json 指针，支持中文路径）；
;   静默卸载不弹窗、默认保留，隐藏参数 /DELETEDATA=1 可强制删除（自动化验收用）。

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
DisableDirPage=no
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
; 左侧竖版品牌图（164x314，PNG 带透明通道，由 docs/assets/logo-vertical.png 派生）
WizardImageFile=wizard-image.png
WizardImageStretch=no
CloseApplications=yes
RestartApplications=no
SetupLogging=yes

VersionInfoVersion={#AppVersionNumeric}
; Windows 版本资源只接受数字串：预发布标识（-beta 等）保留在 AppVersion/AppVerName
VersionInfoProductVersion={#AppVersionNumeric}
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
Name: "{autoprograms}\AstrLink"; Filename: "{app}\AstrLink.exe"; AppUserModelID: "com.astrlink.desktop"
Name: "{autodesktop}\AstrLink"; Filename: "{app}\AstrLink.exe"; Tasks: desktopicon; AppUserModelID: "com.astrlink.desktop"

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

// 严格校验 MSI ProductCode 为 {XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX} 格式，避免命令参数注入
// 注意：不能用 { } 注释包裹含花括号的文本，Inno 会把它当注释结束符
function IsValidGuid(const Value: String): Boolean;
var
  I: Integer;
  Ch: Char;
begin
  Result := False;
  if Length(Value) <> 38 then
    Exit;
  if (Value[1] <> '{') or (Value[38] <> '}') then
    Exit;
  for I := 2 to 37 do
  begin
    Ch := Value[I];
    if (I = 10) or (I = 15) or (I = 20) or (I = 25) then
    begin
      if Ch <> '-' then
        Exit;
    end
    else
    begin
      if not (((Ch >= '0') and (Ch <= '9')) or
              ((Ch >= 'a') and (Ch <= 'f')) or
              ((Ch >= 'A') and (Ch <= 'F'))) then
        Exit;
    end;
  end;
  Result := True;
end;

{ 从 UninstallString 提取可执行文件路径（支持双引号包裹或无引号纯路径），剔除尾部参数 }
function ExtractExecutablePath(const Raw: String): String;
var
  S: String;
  EndQuote: Integer;
begin
  S := Trim(Raw);
  if S = '' then
  begin
    Result := '';
    Exit;
  end;
  if S[1] = '"' then
  begin
    Delete(S, 1, 1);
    EndQuote := Pos('"', S);
    if EndQuote > 1 then
      Result := Copy(S, 1, EndQuote - 1)
    else
      Result := '';
    Exit;
  end;
  Result := S;
end;

{ 仅允许执行预期安装目录下的旧版 NSIS uninstall.exe }
function IsTrustedOldUninstaller(const ExePath, InstallLocation: String): Boolean;
var
  NormExe, NormDefaultDir, NormInstallDir: String;
begin
  Result := False;
  if (ExePath = '') or (not FileExists(ExePath)) then
    Exit;
  if LowerCase(ExtractFileName(ExePath)) <> 'uninstall.exe' then
    Exit;
  NormExe := LowerCase(RemoveBackslashUnlessRoot(ExtractFileDir(ExePath)));
  NormDefaultDir := LowerCase(RemoveBackslashUnlessRoot(ExpandConstant('{localappdata}\AstrLink')));
  if NormExe = NormDefaultDir then
  begin
    Result := True;
    Exit;
  end;
  if InstallLocation <> '' then
  begin
    NormInstallDir := LowerCase(RemoveBackslashUnlessRoot(InstallLocation));
    if (NormInstallDir <> '') and (NormExe = NormInstallDir) then
      Result := True;
  end;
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
    if IsValidGuid(Names[Index])
       and RegQueryStringValue(RootKey, Key, 'DisplayName', DisplayName)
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
  UninstallExe: String;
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
  // 仅当解析出的路径位于受控安装目录且文件名为 uninstall.exe 时才静默调用。
  // 每次跳过都写日志（安装器带 /LOG 时可见），避免旧版残留无从排查。
  InstallLocation := RemoveQuotes(Trim(InstallLocation));
  UninstallExe := ExtractExecutablePath(UninstallString);
  if UninstallString = '' then
    Log('迁移：未发现旧版 AstrLink 卸载键，跳过静默卸载')
  else if Pos('unins000.exe', LowerCase(UninstallString)) > 0 then
    Log('迁移：卸载键指向 Inno 卸载器，跳过静默卸载：' + UninstallString)
  else if not IsTrustedOldUninstaller(UninstallExe, InstallLocation) then
    Log('迁移：旧卸载器不在受控安装目录或文件名非 uninstall.exe，已跳过静默卸载：' + UninstallString)
  else
  begin
    Log('迁移：静默卸载旧版：' + UninstallExe);
    Exec(UninstallExe, '/S', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
    Log('迁移：旧版卸载器返回码 ' + IntToStr(ResultCode));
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

// ===== 卸载时弹窗询问是否清除用户数据（方案二） =====
//
// 数据落盘位置（与 src-tauri/src/datadir.rs 对应）：
// - {userappdata}\com.astrlink.desktop：数据库三件套 + 设置 + data-root.json 指针文件；
// - {localappdata}\com.astrlink.desktop：更新包缓存（updater.rs）与 WebView2 用户数据；
// - 用户自定义数据根：绝对路径记录在指针文件 {"version":1,"path":"..."}，库文件随迁过去。
//
// 行为：卸载开始（usUninstall，删除文件之前）弹窗询问，「否」仅卸载程序保留数据。
// 静默卸载（/SILENT /VERYSILENT）用 UninstallSilent 检测并跳过弹窗、默认保留
// （实测 /SUPPRESSMSGBOXES 不会自动应答 [Code] 里的 MsgBox，静默下会卡死卸载）；
// 隐藏参数 /DELETEDATA=1 强制删除（自动化验收用）。
// 自定义目录仅在「指针可解析 + 绝对路径 + 非磁盘根 + 非应用自身目录 + 其中确有
// astrlink.db」时才删除，指针损坏或指向异常位置时宁可残留也不误删。
//
// Inno 实现要点（7.1.1 实测）：
// - 指针文件是无 BOM UTF-8：LoadStringFromFile 按 ANSI 读会毁中文路径，
//   必须用 LoadStringsFromFile（6.3 起支持无 BOM UTF-8）；
// - 注释不能用花括号包裹含花括号的文本（如 param 常量），内部 } 会提前闭合注释；
// - 卸载器「应用运行中」提示不受 /SUPPRESSMSGBOXES 压制，自动化测试前需确认进程已退出。

const
  AppDataDirName = 'com.astrlink.desktop';
  DbFileName = 'astrlink.db';
  PointerFileName = 'data-root.json';

function GetDataDirPointerPath: String;
begin
  Result := ExpandConstant('{userappdata}\') + AppDataDirName + '\' + PointerFileName;
end;

{ 读取指针文件全文。LoadStringsFromFile 自 6.3 起支持无 BOM UTF-8，中文路径不乱码；
  指针文件由 serde_json 单行写入，逐行拼接只为兜底手改过的多行文件。 }
function ReadPointerFile: String;
var
  Lines: TArrayOfString;
  I: Integer;
begin
  Result := '';
  if not FileExists(GetDataDirPointerPath) then
    Exit;
  if not LoadStringsFromFile(GetDataDirPointerPath, Lines) then
    Exit;
  for I := 0 to GetArrayLength(Lines) - 1 do
    Result := Result + Lines[I];
end;

{ 从指针 JSON 提取 path 字段值并反转义（serde_json 只会转义 \" \\ \/ 与控制符）。
  数据根路径不含控制符，\uXXXX 一律视为异常放弃解析。 }
function ExtractPointerPath(const Raw: String): String;
var
  KeyPos, I: Integer;
  Escaped: Boolean;
  Ch: Char;
  Value: String;
begin
  Result := '';
  KeyPos := Pos('"path"', Raw);
  if KeyPos = 0 then
    Exit;
  I := KeyPos + Length('"path"');
  while (I <= Length(Raw)) and (Raw[I] <= ' ') do
    Inc(I);
  if (I > Length(Raw)) or (Raw[I] <> ':') then
    Exit;
  Inc(I);
  while (I <= Length(Raw)) and (Raw[I] <= ' ') do
    Inc(I);
  if (I > Length(Raw)) or (Raw[I] <> '"') then
    Exit;
  Inc(I);
  Value := '';
  Escaped := False;
  while I <= Length(Raw) do
  begin
    Ch := Raw[I];
    if Escaped then
    begin
      case Ch of
        '\': Value := Value + '\';
        '/': Value := Value + '/';
        '"': Value := Value + '"';
        'n': Value := Value + #10;
        'r': Value := Value + #13;
        't': Value := Value + #9;
      else
        Exit;
      end;
      Escaped := False;
    end
    else if Ch = '\' then
      Escaped := True
    else if Ch = '"' then
    begin
      Result := Value;
      Exit;
    end
    else
      Value := Value + Ch;
    Inc(I);
  end;
end;

{ 自定义数据根是否可以安全删除：绝对路径、非磁盘根、非应用自身目录、
  目录存在且其中确有 astrlink.db（防指针损坏后误删无关目录）。 }
function IsSafeCustomDataRoot(const Root: String): Boolean;
var
  NormRoot, NormDefaultRoaming, NormDefaultLocal: String;
begin
  Result := False;
  if Length(Root) < 4 then
    Exit;
  if (Root[2] <> ':') or (Root[3] <> '\') then
    Exit;
  if ExtractFileDir(Root) = '' then
    Exit;  { 磁盘根目录（如 D:\） }
  if not DirExists(Root) then
    Exit;
  if not FileExists(AddBackslash(Root) + DbFileName) then
    Exit;
  NormRoot := LowerCase(RemoveBackslashUnlessRoot(Root));
  NormDefaultRoaming :=
    LowerCase(RemoveBackslashUnlessRoot(ExpandConstant('{userappdata}\' + AppDataDirName)));
  NormDefaultLocal :=
    LowerCase(RemoveBackslashUnlessRoot(ExpandConstant('{localappdata}\' + AppDataDirName)));
  if (NormRoot = NormDefaultRoaming) or (NormRoot = NormDefaultLocal) then
    Exit;
  Result := True;
end;

procedure DeleteUserDataIfRequested;
var
  Raw, CustomRoot: String;
  ForceDeleteData: Boolean;
  ResultCode: Integer;
begin
  { /DELETEDATA=1 强制删除（自动化验收/静默卸载用）；param 常量不可用时忽略该参数 }
  ForceDeleteData := False;
  try
    ForceDeleteData := ExpandConstant('{param:deletedata|0}') = '1';
  except
  end;

  if not ForceDeleteData then
  begin
    if UninstallSilent then
    begin
      Log('卸载：静默模式不弹窗，保留用户数据');
      Exit;
    end;
    if MsgBox(
      '是否同时删除用户数据？' #13#13 +
      '将删除聊天记录、缓存与配置（含自定义数据根目录），删除后不可恢复。' #13#10 +
      '选择「否」仅卸载程序，保留所有数据。',
      mbConfirmation, MB_YESNO) <> IDYES then
    begin
      Log('卸载：用户选择保留用户数据');
      Exit;
    end;
    Log('卸载：用户选择删除用户数据');
  end
  else
    Log('卸载：/DELETEDATA 指定删除用户数据');

  { 结束应用与其 WebView 子进程持有的文件句柄（webview 子进程随宿主退出，稍候片刻再删） }
  Exec('taskkill.exe', '/F /IM AstrLink.exe', '', SW_HIDE, ewWaitUntilTerminated, ResultCode);
  Sleep(1000);

  CustomRoot := '';
  Raw := ReadPointerFile;
  if Raw <> '' then
    CustomRoot := Trim(ExtractPointerPath(Raw));
  if CustomRoot <> '' then
  begin
    if IsSafeCustomDataRoot(CustomRoot) then
    begin
      Log('卸载：删除自定义数据根目录 ' + CustomRoot);
      DelTree(CustomRoot, True, True, True);
    end
    else
      Log('卸载：自定义数据根不可安全删除（指针缺失/损坏或目录中无数据库），已跳过：' + CustomRoot);
  end
  else
    Log('卸载：未发现自定义数据根指针，跳过自定义目录清理');

  Log('卸载：删除应用数据目录（Roaming/Local）');
  DelTree(ExpandConstant('{userappdata}\') + AppDataDirName, True, True, True);
  DelTree(ExpandConstant('{localappdata}\') + AppDataDirName, True, True, True);
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
begin
  if CurUninstallStep = usUninstall then
    DeleteUserDataIfRequested;
end;
