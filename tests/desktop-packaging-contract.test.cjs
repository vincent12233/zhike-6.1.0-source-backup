'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repo = path.resolve(__dirname, '..');
const bundle = fs.readFileSync(path.join(repo, 'scripts/build-winui-bundle.ps1'), 'utf8');
const installer = fs.readFileSync(path.join(repo, 'scripts/build-winui-installer.ps1'), 'utf8');
const setup = fs.readFileSync(path.join(repo, 'zhike-desktop-setup.iss'), 'utf8');
const qaSetup = fs.readFileSync(path.join(repo, 'zhike-desktop-s5-qa-setup.iss'), 'utf8');
const attributes = fs.readFileSync(path.join(repo, '.gitattributes'), 'utf8');

const version = require('../resources/app/package.json').version;
const icon = `zhike-chat-blue-orange-v1.ico`;
assert.equal(bundle.match(/Version\s*=\s*'([^']+)'/)?.[1], version);
assert.match(bundle, /resourcesRoot/);
assert.match(bundle, /'index\.html'/);
assert.match(bundle, /'app\.js'/);
assert.match(bundle, /'assets'/, 'formal bundle must include the 6.0 local brand assets');
assert.match(bundle, /Get-ChildItem[\s\S]*resourcesRoot[\s\S]*Copy-Item/);
assert.match(bundle, /resourceAllowList/);
assert.match(bundle, /'vendor\\xlsx\\xlsx\.js'/,
  'the runtime bundle must include the single SheetJS build loaded by index.html');
assert.match(bundle, /'vendor\\xlsx\\LICENSE'/,
  'the runtime bundle must retain the third-party license');
assert.doesNotMatch(bundle, /^\s*'vendor\\xlsx'\s*,?\s*$/m,
  'the installer must not ship unused SheetJS source maps and alternate builds');
assert.match(bundle, /node\.exe/);
assert.match(bundle, /sourceCommit/);
assert.match(bundle, /sourceArchive/);
assert.match(bundle, /WindowsAppSDKSelfContained=true/);
assert.match(bundle, /-p:PlatformTarget=x64/, 'WinUI publish must target x64 for Windows App SDK self-contained bundles');
assert.match(bundle, /-p:Platform=x64/, 'WinUI publish must pass the x64 platform to MSBuild');
assert.match(bundle, /sourceArchiveBytes/);
assert.match(bundle, /iconSource/);
assert.match(bundle, /zhike\.ico/);
assert.match(attributes, /releases\/\*\.exe\s+export-ignore/);
assert.match(installer, /expectedPattern/);
assert.match(installer, /StageDir/);
assert.match(installer, /requiredStageFiles/);
assert.match(installer, /bundle-manifest\.json/);
assert.match(installer, /manifestVersion/);
assert.match(installer, /staged bundle version mismatch/);
assert.match(installer, /staged bundle runtime mismatch/);
assert.match(installer, /resources\\app\\app\.js/);
assert.match(installer, /resources\\app\\assets\\zhike-horizon-logo\.png/);
for (const stylesheet of ['business-6', 'operations-6', 'global-6', 'home-6', 'scroll-system']) {
  assert.match(installer, new RegExp(`resources\\\\app\\\\modules\\\\${stylesheet}\\.css`), `installer must require ${stylesheet}.css`);
}
assert.match(installer, /blockedStageNames/);
assert.match(installer, /'zhike\.ico'/);
assert.match(installer, /DIconFile/);
assert.match(installer, /ComSpec \/d \/s \/c/);
assert.match(setup, /DestDir:\s*\"\{app\}\"/);
assert.match(setup, /LOCALAPPDATA.*Zhike/);
const versionCheck = setup.split('function IsInstalledWebView2Version')[1].split('function WebView2RuntimeRegistered')[0];
const registrationCheck = setup.split('function WebView2RuntimeRegistered')[1].split('function InitializeSetup')[0];
const initialize = setup.split('function InitializeSetup')[1];
assert.match(setup, /WebView2ClientKey = 'Software\\Microsoft\\EdgeUpdate\\Clients\\\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5\}'/);
assert.match(versionCheck, /Result := False;[\s\S]*if not HasDigit then Exit;/, 'empty version components are rejected');
assert.match(versionCheck, /VersionText\[I\] < '0'\) or \(VersionText\[I\] > '9'\) then Exit;/, 'non-numeric versions are rejected');
assert.match(versionCheck, /if \(DotCount <> 3\) or not HasDigit then Exit;\s*if not StrToVersion\(VersionText, Version\) then Exit;\s*Result := Version > 0;/,
  'only a valid nonzero four-part version counts as installed');
assert.match(registrationCheck, /Result := False;\s*if RegQueryStringValue\(RootKey, WebView2ClientKey, 'pv', VersionText\) then\s*Result := IsInstalledWebView2Version\(VersionText\);/);
assert.match(registrationCheck, /Result := WebView2RuntimeRegistered\(HKCU\) or WebView2RuntimeRegistered\(HKLM32\);/,
  'either complete Evergreen registry branch can satisfy the prerequisite');
assert.match(initialize, /Result := HasWebView2Runtime\(\);\s*if Result then\s*Exit;/,
  'installation proceeds only after the prerequisite succeeds');
assert.match(initialize, /Log\('[^']*Setup cancelled before changing files\.'\);\s*if WizardSilent\(\) then\s*Exit;\s*Choice := MsgBox/,
  'silent installation fails before prompting or opening the browser');
assert.doesNotMatch(initialize, /Result := True|RetirePreviousElectronClient|PrepareToInstall/,
  'a missing runtime cannot start setup or retire a prior installation');
assert.match(setup, /developer\.microsoft\.com\/microsoft-edge\/webview2/);
assert.match(setup, /ShellExec\('open'/);
assert.match(installer, /Invoke-CodeSign/);
assert.match(installer, /signtool\.exe/);
assert.match(installer, /verify \/pa \/all/);
assert.match(setup, /SetupIconFile=\{#IconFile\}/);
assert.ok(setup.includes(`DestName: "${icon}"`), 'installer must use a versioned icon path so Windows cannot reuse the old shortcut cache');
assert.ok(setup.includes(`IconFilename: "{app}\\${icon}"`));
assert.ok(setup.includes(`UninstallDisplayIcon={app}\\${icon}`));
assert.match(setup, /^AppName=\{#ProductName\}$/m);
assert.match(setup, /Name: "\{autodesktop\}\\\{#ProductName\}"/);
assert.doesNotMatch(setup, /^\[Tasks\]$/m, 'the always-created desktop shortcut must not expose a no-op optional task');
assert.match(setup, /\[InstallDelete\][\s\S]*知客原生桌面版\.lnk[\s\S]*知客桌面版\.lnk/);
assert.match(setup, /Type: filesandordirs; Name: "\{app\}\\resources"/, 'coverage upgrade must remove retired application resources before copying 6.0');
assert.match(setup, /Type: files; Name: "\{app\}\\\*\.dll"/, 'coverage upgrade must remove retired root runtime assemblies');
assert.match(setup, /orphaned; no executable remains to retire[\s\S]*Result := True/, 'an orphan old uninstall registry value must not block 6.0');
assert.match(setup, /\{userprograms\}\\知客兼容回滚（旧版）\.lnk/, 'formal upgrade must remove the retired rollback shortcut');
assert.match(setup, /\{userprograms\}\\知客原生桌面版\\知客工作台\.lnk/, 'formal upgrade must remove the retired native shortcut');
assert.match(setup, /dirifempty; Name: "\{userprograms\}\\知客原生桌面版"/, 'formal upgrade must remove the retired empty program group');
assert.match(setup, /\[InstallDelete\][\s\S]*release-notes-5\.3\.18\.md/);
assert.match(setup, /\[InstallDelete\][\s\S]*release-notes-5\.4\.0\.md[\s\S]*release-notes-6\.0\.0\.md[\s\S]*release-notes-6\.0\.1\.md/, 'in-place upgrade must remove stale 5.4/6.0.0/6.0.1 release notes');
assert.match(setup, /\[InstallDelete\][\s\S]*phone-registry-seed\.json/);
assert.match(setup, /\[InstallDelete\][\s\S]*operations-core\.test\.cjs/);
const installDelete = setup.split('[InstallDelete]')[1].split('[Icons]')[0];
assert.doesNotMatch(installDelete, /\{localappdata\}\\Zhike/i);
for (const line of installDelete.split(/\r?\n/).filter(value => /^Type:/.test(value))) {
  assert.match(line, /; Check: IsVerifiedUpgradeDirectory$/,
    'only a verified upgrade may delete existing files or shortcuts: ' + line);
}
const appId = setup.match(/^AppId=\{\{([^}]+)\}/m)?.[1];
assert.ok(appId);
assert.ok(setup.includes('\\{' + appId + '}_is1'), 'directory ownership must use the actual application ID');
assert.match(setup, /RegQueryStringValue\(HKCU, CurrentNativeUninstallKey, 'Inno Setup: App Path', RegisteredDirectory\)/);
assert.match(setup, /CompareText\(Directory, NormalizeLocalDirectory\(RegisteredDirectory\)\) = 0/,
  'previous install registration must match the selected absolute directory');
assert.match(setup, /if not VerifiedUpgrade and not DirectoryIsEmpty\(Directory\) then/,
  'a fresh install must refuse existing nonempty directories');
assert.match(setup, /if not IsSafeInstallDirectory\(Directory\) then/);
assert.match(setup, /Length\(Value\) <= 3/, 'a drive root is not an install directory');
for (const protectedRoot of ['{win}', '{localappdata}\\Zhike', '{localappdata}\\Zhike6']) {
  assert.ok(setup.includes("DirectoryAtOrBelow(Directory, ExpandConstant('" + protectedRoot + "'))"),
    'installation must reject the protected directory and its descendants');
}
assert.match(setup, /Attributes := GetPathAttributes\(Parent\);[\s\S]*\(Attributes and PathTypeReparse\) <> 0[\s\S]*Parent := ExtractFileDir\(Parent\)/,
  'the selected path and its existing ancestors must not cross a reparse point');
assert.match(setup, /if not DirectoryTreeHasNoReparsePoints\(Directory\) then[\s\S]*VerifiedUpgradePath := Directory/,
  'verify the existing application subtree before enabling any recursive removal');

const qaFinish = qaSetup.split(/^\[Run\]\s*$/m)[1]?.split(/^\[/m)[0];
assert.ok(qaFinish, 'S5 must offer a runnable action on its finish page');
const runs = qaFinish.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith(';'));
assert.equal(runs.length, 2, 'Only the optional scan launcher and the explicitly requested offline update relaunch are packaged');
assert.match(runs[0], /Filename: "\{app\}\\Zhike\.S5\.Acceptance\.exe"; Parameters: "--enable-live-whatsapp";/);
const slotSuffix = runs[0].match(/Description: "打开知客 S5 扫码验收(\{code:[^}]+\})"/)?.[1];
assert.ok(slotSuffix, 'the finish action identifies the selected installation slot');
assert.deepEqual(runs[0].match(/Flags:\s*([^;]+)/)[1].trim().split(/\s+/).sort(), ['nowait', 'postinstall', 'skipifsilent', 'unchecked']);
assert.equal(runs[1], 'Filename: "{app}\\Zhike.S5.Acceptance.exe"; WorkingDir: "{app}"; Flags: nowait; Check: ReopenAfterInAppUpdate');
assert.match(qaSetup, /Result := WizardSilent\(\) and UpdateParentExited and UpdateReopenRequested;/);
assert.match(qaSetup, /QaOpenProcess\(\$00100000, False, ProcessId\)/, 'only SYNCHRONIZE is necessary to wait for the installed application');
assert.match(qaSetup, /QaWaitForSingleObject\(Handle, 45000\)/);
assert.match(qaSetup, /function PrepareToInstall[\s\S]*?WaitForUpdateParent\(\);[\s\S]*?SlotIssue\(SelectedSlot, Registered\)/);

const qaSettings = Object.fromEntries([...qaSetup.matchAll(/^(\w+)=(.+)$/gm)].map(([, key, value]) => [key, value.trim()]));
assert.match(qaSettings.AppId, /^\{code:[^}]+\}$/);
assert.match(qaSettings.DefaultDirName, /^\{code:[^}]+\}$/);
assert.equal(qaSettings.UninstallDisplayName, `知客 S5 隔离测试${slotSuffix}`);
assert.equal(qaSettings.PrivilegesRequired, 'lowest');
assert.equal(qaSettings.UsePreviousAppDir, 'no');
assert.equal(qaSettings.UsePreviousLanguage, 'no');
assert.equal(qaSettings.DisableDirPage, 'yes');
assert.equal(qaSettings.AllowUNCPath, 'no');
assert.equal(qaSettings.AllowNetworkDrive, 'no');
assert.doesNotMatch(qaSetup, /^\[(?:InstallDelete|UninstallDelete|Registry)\]\s*$/mi,
  'a repair setup preserves existing program files and registrations outside its selected installation');

assert.ok(qaSetup.includes("'{localappdata}\\Programs\\ZhikeS5Qa'"), 'the existing primary path is stable');
assert.match(qaSetup, /'\{localappdata\}\\ZhikeS5QaRecovery'\)\s*\+\s*IntToStr\([^)]+\)/,
  'numbered repairs use a suffix on the fixed local path');
assert.match(qaSetup, /'（修复）'/, 'existing first-repair shortcuts and display name remain recognizable');
assert.match(qaSetup, /'（修复 '\s*\+\s*IntToStr\([^)]+\)\s*\+\s*'）'/, 'numbered repair entry points show their slot');
for (const legacyId of ['{FBB12D6E-1FA9-4C86-96C9-1A2BFE3A9CD0}', '{D34885AB-C1BC-4FD9-8631-083E560F2172}']) {
  assert.ok(qaSetup.includes(`'${legacyId}'`), 'existing S5 slots keep their installed identities');
}
assert.match(qaSetup, /'\{ABD3E3B7-0E11-414A-BB53-53D0120000'\s*\+\s*\w+\s*\+\s*'\}'/,
  'numbered repairs occupy their own stable AppId range');
assert.match(qaSetup, /'\.Recovery'\s*\+\s*IntToStr\([^)]+\)/, 'the shell identity follows the numbered slot');
assert.match(qaSetup, /RegQueryStringValue\(HKCU64,[^\r\n]*'Inno Setup: App Path'/, 'existing registration still establishes per-user directory ownership');
assert.match(qaSetup, /GetFileAttributesW@kernel32\.dll/);
assert.match(qaSetup, /QA-DIR-03[^\r\n]+缺少对应的 S5 安装登记/);
assert.match(qaSetup, /\bQA-DIR-04\b/);
assert.match(qaSetup, /\bQA-DIR-07\b/, 'exhausted recovery slots report a distinct stop reason');
assert.match(qaSetup, /\bQA-DIR-08\b/, 'the chosen installation ownership is rechecked before writing');

const qaIntegerConstants = Object.fromEntries([...qaSetup.matchAll(/^\s*(\w+)\s*=\s*(\d+);\s*$/gm)]
  .map(([, name, value]) => [name, Number(value)]));
const slotPasses = [...qaSetup.matchAll(/\bfor\s+\w+\s*:=\s*(\w+)\s+(to|downto)\s+(\w+)\s+do\b/gi)]
  .map(([, from, direction, to]) => [qaIntegerConstants[from] ?? Number(from), direction.toLowerCase(), qaIntegerConstants[to] ?? Number(to)]);
const upgradePass = slotPasses.findIndex(([from, direction, to]) => from === 32 && direction === 'downto' && to === 1);
const availablePass = slotPasses.findIndex(([from, direction, to]) => from === 0 && direction === 'to' && to === 32);
assert.ok(upgradePass >= 0 && availablePass > upgradePass,
  'setup first searches compatible repair registrations from slot 32 through 1, then searches local destinations from primary through slot 32');

const qaRoutine = name => qaSetup.match(new RegExp(`^function ${name}\\b[\\s\\S]*?^end;`, 'mi'))?.[0] || '';
const qaUninstall = qaRoutine('InitializeUninstall');
const uninstallIssue = qaUninstall.match(/Issue\s*:=\s*(\w+)\(\);\s*Result\s*:=\s*Issue\s*=\s*'';/)?.[1];
assert.ok(uninstallIssue, 'the uninstall event permits entry only when its ownership check reports no issue');
const qaUninstallCheck = qaRoutine(uninstallIssue);
assert.match(qaUninstallCheck, /Directory\s*:=\s*ExpandConstant\('\{app\}'\)/);
assert.match(qaUninstallCheck, /if SameQaDirectory\(Directory, QaDirectory\(Slot\)\) then begin\s*Issue\s*:=\s*SlotIssue\(Slot, Registered\)/,
  'validate registration for the slot matched by the installed directory');
assert.match(qaUninstallCheck, /if \(Issue = ''\) and Registered then begin\s*Uninstaller\s*:=\s*OwnedUninstaller\(HKCU64, RegistrationKey\(Slot\), Directory\)/,
  'the matching slot must supply the verified uninstaller from its per-user registration');
assert.match(qaUninstallCheck, /if \(Uninstaller <> ''\) and SameText\(Uninstaller, ComparablePath\(ExpandConstant\('\{uninstallexe\}'\)\)\) then\s*Result\s*:=\s*'';/,
  'the verified registry path must identify the running uninstaller');
assert.match(qaUninstallCheck, /\bQA-DIR-09\b/, 'refused uninstall emits its stable diagnostic code');

const qaFiles = qaSetup.split(/^\[Files\]\s*$/m)[1]?.split(/^\[/m)[0].match(/^Source:.+$/gm) || [];
assert.ok(qaFiles.length > 0, 'the QA package installs its application files');
for (const line of qaFiles) assert.match(line, /; DestDir: "\{app\}";/, 'QA payloads use only the selected application path');

const qaIcons = qaSetup.split(/^\[Icons\]\s*$/m)[1]?.split(/^\[/m)[0].match(/^Name:.+$/gm) || [];
assert.equal(qaIcons.length, 6, 'each slot supplies the offline, scan and customer workspace entries on the desktop and in Start');
const appIdentity = line => line.match(/AppUserModelID: "([^"]+)"/)?.[1];
for (const location of ['userprograms', 'userdesktop']) {
  const offline = qaIcons.find(line => line.startsWith(`Name: "{${location}}\\知客 S5 隔离测试${slotSuffix}";`));
  const scan = qaIcons.find(line => line.startsWith(`Name: "{${location}}\\知客 S5 扫码验收${slotSuffix}";`));
  assert.match(offline || '', /Filename: "\{app\}\\Zhike\.S5\.Acceptance\.exe";/);
  assert.doesNotMatch(offline, /Parameters:/i, 'the default entry is offline');
  assert.match(scan || '', /Filename: "\{app\}\\Zhike\.S5\.Acceptance\.exe"; Parameters: "--enable-live-whatsapp";/);
  const customers = qaIcons.find(line => line.startsWith(`Name: "{${location}}\\知客 客户档案验收${slotSuffix}";`));
  assert.match(customers || '', /Filename: "\{app\}\\Zhike\.S5\.Acceptance\.exe"; Parameters: "--test-customer-workspace";/);
  assert.equal(appIdentity(customers), '{code:ShortcutAppUserModelId|customers}');
  assert.equal(new Set([appIdentity(offline), appIdentity(scan), appIdentity(customers)]).size, 3);
  assert.ok(appIdentity(offline) && appIdentity(scan));
  assert.notEqual(appIdentity(offline), appIdentity(scan), 'the offline and scan shortcut identities remain distinct');
}

const project = fs.readFileSync(path.join(repo, 'desktop', 'src', 'Zhike.Desktop', 'Zhike.Desktop.csproj'), 'utf8');
assert.match(project, /ApplicationIcon>Assets\\zhike\.ico</);
assert.ok(project.includes(`<Version>${version}</Version>`));
assert.match(bundle, /-p:Version=\$Version/);
assert.match(bundle, /-p:FileVersion=\$Version\.0/);
assert.equal(fs.existsSync(path.join(repo, 'desktop', 'src', 'Zhike.Desktop', 'Assets', 'zhike.ico')), true, 'brand ico must be tracked');

console.log('desktop packaging contract: resources, version, traceability, icon, user-data retention, and isolated repair entry points');
