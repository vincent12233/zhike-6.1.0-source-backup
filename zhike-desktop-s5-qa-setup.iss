#ifndef AppVersion
#define AppVersion "6.1.0"
#endif
#ifndef StageDir
#define StageDir "work\\s5-qa\\bundle\\zhike-winui-s5-qa-6.1.0-win-x64"
#endif
#ifndef BuildOutputDir
#define BuildOutputDir "work\\s5-qa\\installer"
#endif
#ifndef IconFile
#define IconFile "desktop\\src\\Zhike.Desktop\\Assets\\zhike.ico"
#endif

[Setup]
AppId={code:InstallAppId}
AppName=知客 S5 隔离测试
AppVersion={#AppVersion}
UninstallDisplayName=知客 S5 隔离测试{code:InstallSuffix}
VersionInfoVersion={#AppVersion}.0
DefaultDirName={code:InstallDirectory}
DefaultGroupName=知客 S5 隔离测试
PrivilegesRequired=lowest
UsePreviousAppDir=no
UsePreviousLanguage=no
DisableDirPage=yes
DisableProgramGroupPage=yes
DisableFinishedPage=no
AllowUNCPath=no
AllowNetworkDrive=no
OutputDir={#BuildOutputDir}
OutputBaseFilename=zhike-{#AppVersion}-s5-qa-win-x64-setup
Compression=lzma2/fast
SolidCompression=yes
WizardStyle=modern
MinVersion=10.0.22621
ArchitecturesAllowed=x64compatible
ArchitecturesInstallIn64BitMode=x64compatible
SetupIconFile={#IconFile}
SetupMutex=Local\ZhikeS5QaSetup
CloseApplications=no
RestartApplications=no
SetupLogging=yes
UninstallDisplayIcon={app}\zhike.ico

[Languages]
Name: "chinesesimp"; MessagesFile: "compiler:Languages\ChineseSimplified.isl"

[Files]
Source: "{#StageDir}\*"; DestDir: "{app}"; Flags: ignoreversion recursesubdirs createallsubdirs

[Icons]
Name: "{userprograms}\知客 S5 隔离测试{code:InstallSuffix}"; Filename: "{app}\Zhike.S5.Acceptance.exe"; IconFilename: "{app}\zhike.ico"; WorkingDir: "{app}"; AppUserModelID: "{code:ShortcutAppUserModelId|offline}"
Name: "{userdesktop}\知客 S5 隔离测试{code:InstallSuffix}"; Filename: "{app}\Zhike.S5.Acceptance.exe"; IconFilename: "{app}\zhike.ico"; WorkingDir: "{app}"; AppUserModelID: "{code:ShortcutAppUserModelId|offline}"
Name: "{userprograms}\知客 S5 扫码验收{code:InstallSuffix}"; Filename: "{app}\Zhike.S5.Acceptance.exe"; Parameters: "--enable-live-whatsapp"; IconFilename: "{app}\zhike.ico"; WorkingDir: "{app}"; AppUserModelID: "{code:ShortcutAppUserModelId|scan}"
Name: "{userdesktop}\知客 S5 扫码验收{code:InstallSuffix}"; Filename: "{app}\Zhike.S5.Acceptance.exe"; Parameters: "--enable-live-whatsapp"; IconFilename: "{app}\zhike.ico"; WorkingDir: "{app}"; AppUserModelID: "{code:ShortcutAppUserModelId|scan}"
Name: "{userprograms}\知客 客户档案验收{code:InstallSuffix}"; Filename: "{app}\Zhike.S5.Acceptance.exe"; Parameters: "--test-customer-workspace"; IconFilename: "{app}\zhike.ico"; WorkingDir: "{app}"; AppUserModelID: "{code:ShortcutAppUserModelId|customers}"
Name: "{userdesktop}\知客 客户档案验收{code:InstallSuffix}"; Filename: "{app}\Zhike.S5.Acceptance.exe"; Parameters: "--test-customer-workspace"; IconFilename: "{app}\zhike.ico"; WorkingDir: "{app}"; AppUserModelID: "{code:ShortcutAppUserModelId|customers}"

[Run]
Filename: "{app}\Zhike.S5.Acceptance.exe"; Parameters: "--enable-live-whatsapp"; Description: "打开知客 S5 扫码验收{code:InstallSuffix}"; WorkingDir: "{app}"; Flags: postinstall nowait skipifsilent unchecked
Filename: "{app}\Zhike.S5.Acceptance.exe"; WorkingDir: "{app}"; Flags: nowait; Check: ReopenAfterInAppUpdate

[Code]
const
  PrimaryId = '{FBB12D6E-1FA9-4C86-96C9-1A2BFE3A9CD0}';
  RecoveryId = '{D34885AB-C1BC-4FD9-8631-083E560F2172}';
  PrimarySlot = 0;
  LegacyRecoverySlot = 1;
  FirstNumberedSlot = 2;
  LastRecoverySlot = 32;
  UninstallKey = 'Software\Microsoft\Windows\CurrentVersion\Uninstall\';
  WebView2ClientKey = 'Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}';
  ShellLinkClass = '{00021401-0000-0000-C000-000000000046}';
  ShellLinkRawPath = 4;
  ShellPathCapacity = 4097;
  ShellArgumentsCapacity = 32768;
  DirectoryAttribute = $10;
  ReparseAttribute = $400;
  InvalidAttributes = $FFFFFFFF;

type
  { IUnknown-based automation follows Inno's CodeAutomation2 example.
    Preserve the unused vtable entries before GetArguments. }
  IQaShellLinkW = interface(IUnknown)
    '{000214F9-0000-0000-C000-000000000046}'
    function GetPath(Buffer: String; Capacity: Integer; FindData: NativeUInt; Flags: DWORD): HResult;
    function GetIdList(var IdList: NativeUInt): HResult;
    procedure UnusedSetIdList;
    procedure UnusedGetDescription;
    procedure UnusedSetDescription;
    procedure UnusedGetWorkingDirectory;
    procedure UnusedSetWorkingDirectory;
    procedure GetArguments(Buffer: String; Capacity: Integer); safecall;
  end;

  IQaPersist = interface(IUnknown)
    '{0000010C-0000-0000-C000-000000000046}'
    procedure GetClassID(var ClassID: TGUID); safecall;
  end;

  IQaPersistFile = interface(IQaPersist)
    '{0000010B-0000-0000-C000-000000000046}'
    procedure IsDirty; safecall;
    procedure Load(Filename: String; Mode: Longint); safecall;
  end;

var
  SlotChosen, SelectedSlotWasRegistered: Boolean;
  UpdateParentExited, UpdateReopenRequested: Boolean;
  SelectedSlot: Integer;

function GetPathAttributes(const Filename: String): DWORD;
  external 'GetFileAttributesW@kernel32.dll stdcall';

function QaLongPathName(const Filename, Buffer: String; Size: DWORD): DWORD;
  external 'GetLongPathNameW@kernel32.dll stdcall';

function QaExpandEnvironmentStrings(const Value, Buffer: String; Size: DWORD): DWORD;
  external 'ExpandEnvironmentStringsW@kernel32.dll stdcall';

function QaPathFromIdList(IdList: NativeUInt; const Buffer: String; Size, Flags: DWORD): BOOL;
  external 'SHGetPathFromIDListEx@shell32.dll stdcall';

procedure QaFreeIdList(IdList: NativeUInt);
  external 'CoTaskMemFree@ole32.dll stdcall';

function QaOpenProcess(Access: DWORD; Inherit: BOOL; ProcessId: DWORD): NativeUInt;
  external 'OpenProcess@kernel32.dll stdcall';
function QaWaitForSingleObject(Handle: NativeUInt; Milliseconds: DWORD): DWORD;
  external 'WaitForSingleObject@kernel32.dll stdcall';
function QaCloseHandle(Handle: NativeUInt): BOOL;
  external 'CloseHandle@kernel32.dll stdcall';

function QaDirectory(Slot: Integer): String;
begin
  if Slot = PrimarySlot then Result := ExpandConstant('{localappdata}\Programs\ZhikeS5Qa')
  else if Slot = LegacyRecoverySlot then Result := ExpandConstant('{localappdata}\ZhikeS5QaRecovery')
  else Result := ExpandConstant('{localappdata}\ZhikeS5QaRecovery') + IntToStr(Slot);
end;

function SlotAppId(Slot: Integer): String;
var
  Number: String;
begin
  if Slot = PrimarySlot then Result := PrimaryId
  else if Slot = LegacyRecoverySlot then Result := RecoveryId
  else begin
    Number := IntToStr(Slot);
    if Slot < 10 then Number := '0' + Number;
    Result := '{ABD3E3B7-0E11-414A-BB53-53D0120000' + Number + '}';
  end;
end;

function RegistrationKey(Slot: Integer): String;
begin
  Result := UninstallKey + SlotAppId(Slot) + '_is1';
end;

function InstallAppId(Param: String): String;
begin
  Result := '';
  if SlotChosen then Result := SlotAppId(SelectedSlot);
end;

function InstallDirectory(Param: String): String;
begin
  Result := QaDirectory(SelectedSlot);
end;

function SlotSuffix(Slot: Integer): String;
begin
  if Slot = PrimarySlot then Result := ''
  else if Slot = LegacyRecoverySlot then Result := '（修复）'
  else Result := '（修复 ' + IntToStr(Slot) + '）';
end;

function InstallSuffix(Param: String): String;
begin
  Result := SlotSuffix(SelectedSlot);
end;

function ShortcutAppUserModelId(Mode: String): String;
begin
  Result := 'Zhike.S5.Acceptance';
  if SelectedSlot = LegacyRecoverySlot then Result := Result + '.Recovery'
  else if SelectedSlot >= FirstNumberedSlot then Result := Result + '.Recovery' + IntToStr(SelectedSlot);
  if Mode = 'scan' then Result := Result + '.Scan';
  if Mode = 'customers' then Result := Result + '.Customers';
end;

function ComparablePath(Value: String): String;
var
  Buffer: String;
  Count: DWORD;
begin
  Result := '';
  if Copy(Value, 1, 4) = '\\?\' then Delete(Value, 1, 4);
  if Length(Value) < 3 then Exit;
  if (Pos(Uppercase(Copy(Value, 1, 1)), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') = 0) or
     (Copy(Value, 2, 2) <> ':\') or (Pos(':', Copy(Value, 3, Length(Value))) <> 0) or
     (Pos('/', Value) <> 0) or (Pos('\\', Value) <> 0) or
     (Pos('.\', Value + '\') <> 0) or (Pos(' \', Value + '\') <> 0) then Exit;
  Value := RemoveBackslashUnlessRoot(Value);
  if Pos('~', Value) <> 0 then begin
    SetLength(Buffer, 32768);
    Count := QaLongPathName(Value, Buffer, Length(Buffer));
    if (Count = 0) or (Count >= 32768) then Exit;
    SetLength(Buffer, Count);
    Value := Buffer;
  end;
  Result := Value;
end;

function SameQaDirectory(const Directory, FixedPath: String): Boolean;
var
  Expected: String;
begin
  Expected := ComparablePath(FixedPath);
  Result := (Expected <> '') and SameText(ComparablePath(Directory), Expected);
end;

function SafeDirectoryAncestors(const Directory: String): Boolean;
var
  Parent: String;
  Attributes: DWORD;
  ErrorCode: Integer;
begin
  Result := False;
  Parent := Directory;
  repeat
    Attributes := GetPathAttributes(Parent);
    if Attributes = InvalidAttributes then begin
      ErrorCode := DLLGetLastError();
      if (ErrorCode <> 2) and (ErrorCode <> 3) then Exit;
    end else if ((Attributes and DirectoryAttribute) = 0) or ((Attributes and ReparseAttribute) <> 0) then
      Exit;
    if Length(Parent) <= 3 then Break;
    Parent := ExtractFileDir(Parent);
  until Parent = '';
  Result := True;
end;

function TreeIssue(const Directory: String; const Registered: Boolean): String;
var
  Entry: TFindRec;
begin
  Result := '';
  if not DirExists(Directory) then Exit;
  if not FindFirst(AddBackslash(Directory) + '*', Entry) then begin
    Result := 'QA-DIR-05 无法读取程序目录。';
    Exit;
  end;
  try
    repeat
      if (Entry.Name <> '.') and (Entry.Name <> '..') then begin
        if (Entry.Attributes and ReparseAttribute) <> 0 then begin
          Result := 'QA-DIR-04 程序目录内含有链接或重解析点。';
          Exit;
        end;
        if not Registered then begin
          Result := 'QA-DIR-03 程序目录已有文件，缺少对应的 S5 安装登记。';
          Exit;
        end;
        if (Entry.Attributes and DirectoryAttribute) <> 0 then begin
          Result := TreeIssue(AddBackslash(Directory) + Entry.Name, True);
          if Result <> '' then Exit;
        end;
      end;
    until not FindNext(Entry);
  finally
    FindClose(Entry);
  end;
end;

function ExistingPlainFile(const Filename: String): Boolean;
var
  Attributes: DWORD;
begin
  Attributes := GetPathAttributes(Filename);
  Result := (Attributes <> InvalidAttributes) and
    ((Attributes and (DirectoryAttribute or ReparseAttribute)) = 0);
end;

function OwnedUninstaller(Root: Integer; const Key, Directory: String): String;
var
  Command, Filename, Name: String;
  I: Integer;
begin
  Result := '';
  if not RegQueryStringValue(Root, Key, 'UninstallString', Command) then Exit;
  if (Length(Command) < 3) or (Copy(Command, 1, 1) <> '"') or
     (Copy(Command, Length(Command), 1) <> '"') then Exit;
  Filename := ComparablePath(Copy(Command, 2, Length(Command) - 2));
  if (Filename = '') or not SameQaDirectory(ExtractFileDir(Filename), Directory) then Exit;
  Name := Lowercase(ExtractFileName(Filename));
  if (Length(Name) <> 12) or (Copy(Name, 1, 5) <> 'unins') or (Copy(Name, 9, 4) <> '.exe') then Exit;
  for I := 6 to 8 do
    if Pos(Copy(Name, I, 1), '0123456789') = 0 then Exit;
  if ExistingPlainFile(Filename) then Result := Filename;
end;

function SlotRegistrationIssue(Slot: Integer; var Registered: Boolean): String;
var
  Directory, Key, RegisteredPath, Uninstaller: String;
begin
  Directory := QaDirectory(Slot);
  Key := RegistrationKey(Slot);
  Registered := RegKeyExists(HKCU64, Key);
  Result := 'QA-DIR-02 安装登记不属于此程序目录，或缺少对应的安装文件。';
  if Registered then begin
    if not RegQueryStringValue(HKCU64, Key, 'Inno Setup: App Path', RegisteredPath) then Exit;
    if not SameQaDirectory(RegisteredPath, Directory) then Exit;
    if Slot >= LegacyRecoverySlot then begin
      Uninstaller := OwnedUninstaller(HKCU64, Key, Directory);
      if (Uninstaller = '') or not ExistingPlainFile(AddBackslash(Directory) + 'Zhike.S5.Acceptance.exe') then Exit;
    end;
  end;
  if Slot >= FirstNumberedSlot then begin
    if RegKeyExists(HKLM32, Key) or RegKeyExists(HKLM64, Key) then Exit;
    { HKCU views normally share this key. Both views must agree when present. }
    if RegKeyExists(HKCU32, Key) then begin
      if not Registered or not RegQueryStringValue(HKCU32, Key, 'Inno Setup: App Path', RegisteredPath) then Exit;
      if not SameQaDirectory(RegisteredPath, Directory) or
         not SameText(OwnedUninstaller(HKCU32, Key, Directory), Uninstaller) then Exit;
    end;
  end;
  Result := '';
end;

function ShortcutPathFromBuffer(const Buffer: String): String;
var
  EndOfPath: Integer;
  Value, Expanded: String;
  Written: DWORD;
begin
  Result := '';
  EndOfPath := Pos(#0, Buffer);
  if EndOfPath < 2 then Exit;
  Value := Copy(Buffer, 1, EndOfPath - 1);
  if Pos('%', Value) <> 0 then begin
    SetLength(Expanded, ShellPathCapacity);
    Written := QaExpandEnvironmentStrings(Value, Expanded, Length(Expanded));
    if (Written = 0) or (Written > ShellPathCapacity) then Exit;
    SetLength(Expanded, Written - 1);
    Value := Expanded;
  end;
  Result := ComparablePath(Value);
end;

function ShortcutPath(Link: IQaShellLinkW; Flags: DWORD): String;
var
  Buffer: String;
begin
  Result := '';
  SetLength(Buffer, ShellPathCapacity);
  Buffer[1] := #0;
  try
    if Link.GetPath(Buffer, Length(Buffer), 0, Flags) = 0 then Result := ShortcutPathFromBuffer(Buffer);
  except
    Result := '';
  end;
end;

function ShortcutIdPath(Link: IQaShellLinkW): String;
var
  IdList: NativeUInt;
  Buffer: String;
begin
  Result := '';
  IdList := 0;
  try
    if (Link.GetIdList(IdList) <> 0) or (IdList = 0) then Exit;
    SetLength(Buffer, ShellPathCapacity);
    Buffer[1] := #0;
    if QaPathFromIdList(IdList, Buffer, Length(Buffer), 0) then Result := ShortcutPathFromBuffer(Buffer);
  finally
    if IdList <> 0 then QaFreeIdList(IdList);
  end;
end;

function IsOwnedShortcut(const Filename, Executable, Arguments: String): Boolean;
var
  ShellObject: IUnknown;
  Link: IQaShellLinkW;
  Persist: IQaPersistFile;
  RawPath, FilePath, IdPath, Parameters, Expected, Issue: String;
  EndOfParameters: Integer;
begin
  Result := False;
  Issue := 'load';
  try
    try
      ShellObject := CreateComObject(StringToGUID(ShellLinkClass));
      Persist := IQaPersistFile(ShellObject);
      Persist.Load(Filename, 0);
      Link := IQaShellLinkW(ShellObject);
      Issue := 'target-unavailable';
      RawPath := ShortcutPath(Link, ShellLinkRawPath);
      FilePath := ShortcutPath(Link, 0);
      IdPath := ShortcutIdPath(Link);
      Expected := ComparablePath(Executable);
      if (Expected = '') or ((RawPath = '') and (FilePath = '') and (IdPath = '')) then Exit;
      Issue := 'target-mismatch';
      if ((RawPath <> '') and not SameText(RawPath, Expected)) or
         ((FilePath <> '') and not SameText(FilePath, Expected)) or
         ((IdPath <> '') and not SameText(IdPath, Expected)) then Exit;
      Issue := 'arguments';
      SetLength(Parameters, ShellArgumentsCapacity);
      Parameters[1] := #0;
      Link.GetArguments(Parameters, Length(Parameters));
      EndOfParameters := Pos(#0, Parameters);
      Result := (EndOfParameters > 0) and (Copy(Parameters, 1, EndOfParameters - 1) = Arguments);
    except
      Result := False;
    end;
  finally
    if not Result then Log('S5 QA: shortcut ownership rejected (' + Issue + ').');
  end;
end;

function ShortcutDestinationSafe(const Folder, Name, Executable, Arguments: String;
  Registered, VerifyOwnership: Boolean): Boolean;
var
  Filename: String;
  Attributes: DWORD;
  ErrorCode: Integer;
begin
  Result := False;
  if not SafeDirectoryAncestors(Folder) then Exit;
  Filename := AddBackslash(Folder) + Name + '.lnk';
  Attributes := GetPathAttributes(Filename);
  if Attributes = InvalidAttributes then begin
    ErrorCode := DLLGetLastError();
    Result := (ErrorCode = 2) or (ErrorCode = 3);
    Exit;
  end;
  if not Registered or ((Attributes and (DirectoryAttribute or ReparseAttribute)) <> 0) then Exit;
  if VerifyOwnership then Result := IsOwnedShortcut(Filename, Executable, Arguments)
  else Result := True;
end;

function SlotShortcutsSafe(Slot: Integer; Registered: Boolean): Boolean;
var
  Desktop, ProgramsDirectory, Offline, Scan, Customers, Executable: String;
  VerifyOwnership: Boolean;
begin
  Desktop := ExpandConstant('{userdesktop}');
  ProgramsDirectory := ExpandConstant('{userprograms}');
  Offline := '知客 S5 隔离测试' + SlotSuffix(Slot);
  Scan := '知客 S5 扫码验收' + SlotSuffix(Slot);
  Customers := '知客 客户档案验收' + SlotSuffix(Slot);
  Executable := AddBackslash(QaDirectory(Slot)) + 'Zhike.S5.Acceptance.exe';
  VerifyOwnership := Slot >= FirstNumberedSlot;
  Result := ShortcutDestinationSafe(Desktop, Offline, Executable, '', Registered, VerifyOwnership) and
    ShortcutDestinationSafe(Desktop, Scan, Executable, '--enable-live-whatsapp', Registered, VerifyOwnership) and
    ShortcutDestinationSafe(ProgramsDirectory, Offline, Executable, '', Registered, VerifyOwnership) and
    ShortcutDestinationSafe(ProgramsDirectory, Scan, Executable, '--enable-live-whatsapp', Registered, VerifyOwnership) and
    ShortcutDestinationSafe(Desktop, Customers, Executable, '--test-customer-workspace', Registered, True) and
    ShortcutDestinationSafe(ProgramsDirectory, Customers, Executable, '--test-customer-workspace', Registered, True);
end;

function SlotIssue(Slot: Integer; var Registered: Boolean): String;
var
  Directory: String;
begin
  Directory := QaDirectory(Slot);
  Registered := False;
  Result := 'QA-DIR-01 程序路径经过链接、包含非目录项或无法访问。';
  if not SafeDirectoryAncestors(Directory) then Exit;
  Result := SlotRegistrationIssue(Slot, Registered);
  if Result <> '' then Exit;
  Result := TreeIssue(Directory, Registered);
  if (Result = '') and not SlotShortcutsSafe(Slot, Registered) then
    Result := 'QA-DIR-06 此安装位置的快捷方式已被占用，或无法核对其目标。';
end;

function HasDirectoryOverride(): Boolean;
var
  I: Integer;
  Arg: String;
begin
  Result := True;
  for I := 1 to ParamCount do begin
    Arg := Uppercase(ParamStr(I));
    if (Pos('/DIR=', Arg) = 1) or (Pos('/LOADINF=', Arg) = 1) then Exit;
  end;
  Result := False;
end;

procedure SetInstallSlot(Slot: Integer; Registered: Boolean);
begin
  SelectedSlot := Slot;
  SelectedSlotWasRegistered := Registered;
  SlotChosen := True;
  if Slot >= LegacyRecoverySlot then
    Log('S5 QA: selected independent recovery installation slot ' + IntToStr(Slot) + '.')
  else Log('S5 QA: selected installation slot 0.');
end;

function ChooseInstallSlot(): Boolean;
var
  Slot: Integer;
  Registered: Boolean;
  Issue: String;
begin
  Result := True;
  if HasDirectoryOverride() then begin
    SetInstallSlot(PrimarySlot, RegKeyExists(HKCU64, RegistrationKey(PrimarySlot)));
    Exit;
  end;
  { Keep normal updates on the highest still-owned repair slot before allocating one. }
  for Slot := LastRecoverySlot downto LegacyRecoverySlot do begin
    if RegKeyExists(HKCU64, RegistrationKey(Slot)) then begin
      Issue := SlotIssue(Slot, Registered);
      if (Issue = '') and Registered then begin
        SetInstallSlot(Slot, True);
        Exit;
      end;
      if Issue <> '' then Log('S5 QA: skipped registered repair slot ' + IntToStr(Slot) + '. ' + Issue);
    end;
  end;
  for Slot := PrimarySlot to LastRecoverySlot do begin
    Issue := SlotIssue(Slot, Registered);
    if Issue = '' then begin
      SetInstallSlot(Slot, Registered);
      Exit;
    end;
    Log('S5 QA: skipped installation slot ' + IntToStr(Slot) + '. ' + Issue);
  end;
  Result := False;
end;

function WaitForUpdateParent(): String;
var
  I, ProcessId: Integer;
  Arg, Digits, Prefix: String;
  Handle: NativeUInt;
  WaitResult: DWORD;
begin
  Result := '';
  Prefix := '/S5UPDATEPARENT=';
  ProcessId := 0;
  for I := 1 to ParamCount do begin
    Arg := Uppercase(ParamStr(I));
    if Arg = '/S5REOPEN' then UpdateReopenRequested := True;
    if Pos('/S5UPDATEPARENT', Arg) = 1 then begin
      Digits := Copy(Arg, Length(Prefix) + 1, Length(Arg));
      if (ProcessId <> 0) or (Pos(Prefix, Arg) <> 1) then Digits := '';
      ProcessId := StrToIntDef(Digits, 0);
      if (ProcessId <= 0) or (IntToStr(ProcessId) <> Digits) then begin
        Result := 'QA-UPD-01 无法核对更新来源进程，请从 S5 重新检查更新。';
        Exit;
      end;
    end;
  end;
  if (ProcessId = 0) or UpdateParentExited then Exit;
  { Only wait for termination. The installer never closes or kills the app. }
  Handle := QaOpenProcess($00100000, False, ProcessId);
  if Handle = 0 then begin
    { ERROR_INVALID_PARAMETER for a valid, positive PID means it already exited. }
    if DLLGetLastError() = 87 then UpdateParentExited := True
    else Result := 'QA-UPD-02 无法确认 S5 已退出，安装已停止。';
    Exit;
  end;
  try
    Log('S5 QA: waiting for update parent.');
    WaitResult := QaWaitForSingleObject(Handle, 45000);
    if WaitResult = 0 then UpdateParentExited := True
    else Result := 'QA-UPD-03 S5 尚未完成退出，安装已停止。';
  finally
    QaCloseHandle(Handle);
  end;
end;

function ReopenAfterInAppUpdate(): Boolean;
begin
  Result := WizardSilent() and UpdateParentExited and UpdateReopenRequested;
end;

function PrepareToInstall(var NeedsRestart: Boolean): String;
var
  Registered: Boolean;
begin
  Result := WaitForUpdateParent();
  if Result <> '' then begin Log(Result); Exit; end;
  Result := 'QA-DIR-00 目标必须为 S5 固定程序目录。请直接双击安装包。';
  if not SlotChosen or not SameQaDirectory(WizardDirValue(), QaDirectory(SelectedSlot)) then Exit;
  Result := SlotIssue(SelectedSlot, Registered);
  if (Result = '') and (Registered <> SelectedSlotWasRegistered) then
    Result := 'QA-DIR-08 准备安装期间安装登记发生变化。请关闭安装向导后重试。';
  if Result <> '' then Log(Result);
end;

function UninstallIssue(): String;
var
  Directory, Uninstaller, Issue: String;
  Slot: Integer;
  Registered: Boolean;
begin
  Directory := ExpandConstant('{app}');
  Result := 'QA-DIR-09 当前卸载程序无法核对所属的 S5 安装位置与登记。';
  for Slot := PrimarySlot to LastRecoverySlot do
    if SameQaDirectory(Directory, QaDirectory(Slot)) then begin
      Issue := SlotIssue(Slot, Registered);
      if Issue <> '' then Result := Result + ' ' + Issue;
      if (Issue = '') and Registered then begin
        Uninstaller := OwnedUninstaller(HKCU64, RegistrationKey(Slot), Directory);
        if (Uninstaller <> '') and SameText(Uninstaller, ComparablePath(ExpandConstant('{uninstallexe}'))) then
          Result := '';
      end;
      Exit;
    end;
end;

function InitializeUninstall(): Boolean;
var
  Issue: String;
begin
  Issue := UninstallIssue();
  Result := Issue = '';
  if not Result then begin
    Log(Issue);
    if not UninstallSilent() then
      MsgBox('无法核对当前卸载程序所属的 S5 安装。程序文件和快捷方式均已保留，请联系支持检查。（QA-DIR-09）', mbError, MB_OK);
  end;
end;

procedure CurUninstallStepChanged(CurUninstallStep: TUninstallStep);
var
  Issue: String;
begin
  if CurUninstallStep <> usUninstall then Exit;
  { The interactive confirmation can remain open while these paths change. }
  Issue := UninstallIssue();
  if Issue <> '' then begin
    Log(Issue);
    RaiseException(Issue);
  end;
end;

function WebView2At(Root: Integer; const ProgramsDirectory: String): Boolean;
var
  RuntimeText: String;
  RuntimeVersion: Int64;
begin
  Result := False;
  if not RegQueryStringValue(Root, WebView2ClientKey, 'pv', RuntimeText) then Exit;
  if not StrToVersion(RuntimeText, RuntimeVersion) or (RuntimeVersion <= 0) then Exit;
  Result := FileExists(ProgramsDirectory + '\Microsoft\EdgeWebView\Application\' + RuntimeText + '\msedgewebview2.exe');
end;

function InitializeSetup(): Boolean;
begin
  Result := WebView2At(HKCU, ExpandConstant('{localappdata}')) or WebView2At(HKLM32, ExpandConstant('{pf32}'));
  if not Result then begin
    Log('Microsoft Edge WebView2 Evergreen Runtime is required before S5 QA installation.');
    if not WizardSilent() then MsgBox('请先安装 Microsoft Edge WebView2 Evergreen Runtime，再运行 S5 隔离测试安装程序。', mbError, MB_OK);
    Exit;
  end;
  Result := ChooseInstallSlot();
  if not Result then begin
    Log('QA-DIR-07 所有 S5 修复位置都已被占用，无法安全安装。');
    if not WizardSilent() then
      MsgBox('所有 S5 修复位置都已被占用，无法安全安装。请使用已有的知客 S5 入口，或联系支持检查这些安装位置。（QA-DIR-07）', mbError, MB_OK);
  end;
end;
