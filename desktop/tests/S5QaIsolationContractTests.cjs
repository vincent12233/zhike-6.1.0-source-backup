'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const sourceRoot = path.resolve(__dirname, '../src/Zhike.Desktop');
const read = name => fs.readFileSync(path.join(sourceRoot, name), 'utf8');
const project = read('Zhike.Desktop.csproj');
assert.match(project, /'\$\(ZhikeS5QaIsolated\)' == 'true'[\s\S]*?S5_QA_ISOLATED[\s\S]*?<AssemblyName>Zhike\.S5\.Acceptance<\/AssemblyName>[\s\S]*?app\.s5-qa\.manifest/);
assert.match(project, /'\$\(Stage51IsolatedUi\)' == 'true' and '\$\(ZhikeS5QaIsolated\)' == 'true'/);
assert.match(read('app.s5-qa.manifest'), /name="Zhike\.S5\.Acceptance"/);
const runtime = read('Services/S5QaRuntime.cs');
assert.match(runtime, /var mode = ParseLaunchMode\(arguments\);[\s\S]*var appId = ResolveAppUserModelId\(AppContext\.BaseDirectory, local, mode\);\s*if \(SetCurrentProcessExplicitAppUserModelID\(appId\) < 0\)/);
assert.match(runtime, /RejectWebViewPolicies\(\);[\s\S]*?WEBVIEW2_[\s\S]*?customerWorkspace && MessageBoxW\([\s\S]*?0x134\) != 6\) return false;[\s\S]*?new S5QaDataBoundary\(local, customerWorkspace\);[\s\S]*?data\.Acquire\(\);[\s\S]*?CustomerWorkspaceEnabled = customerWorkspace;[\s\S]*?mode == S5QaLaunchMode\.Scan && MessageBoxW\([\s\S]*?0x134\) == 6/);
const installer = fs.readFileSync(path.resolve(__dirname, '../../zhike-desktop-s5-qa-setup.iss'), 'utf8');
const icons = installer.slice(installer.indexOf('[Icons]'), installer.indexOf('[Run]'));
for (const shellLocation of ['userdesktop', 'userprograms']) {
  const offline = icons.split(/\r?\n/).find(line => line.startsWith(`Name: "{${shellLocation}}\\知客 S5 隔离测试`));
  const scan = icons.split(/\r?\n/).find(line => line.startsWith(`Name: "{${shellLocation}}\\知客 S5 扫码验收`));
  assert.match(offline, /AppUserModelID: "\{code:ShortcutAppUserModelId\|offline\}"/);
  assert.doesNotMatch(offline, /Parameters:/);
  assert.match(scan, /Parameters: "--enable-live-whatsapp"[\s\S]*AppUserModelID: "\{code:ShortcutAppUserModelId\|scan\}"/);
}
assert.match(installer, /FirstNumberedSlot = 2;\s*LastRecoverySlot = 32;/);
assert.match(installer, /function QaDirectory\(Slot: Integer\): String;\s*begin\s*if Slot = PrimarySlot then Result := ExpandConstant\('\{localappdata\}\\Programs\\ZhikeS5Qa'\)\s*else if Slot = LegacyRecoverySlot then Result := ExpandConstant\('\{localappdata\}\\ZhikeS5QaRecovery'\)\s*else Result := ExpandConstant\('\{localappdata\}\\ZhikeS5QaRecovery'\) \+ IntToStr\(Slot\);/);
assert.match(installer, /function ShortcutAppUserModelId\(Mode: String\): String;\s*begin\s*Result := 'Zhike\.S5\.Acceptance';\s*if SelectedSlot = LegacyRecoverySlot then Result := Result \+ '\.Recovery'\s*else if SelectedSlot >= FirstNumberedSlot then Result := Result \+ '\.Recovery' \+ IntToStr\(SelectedSlot\);\s*if Mode = 'scan' then Result := Result \+ '\.Scan';/);
const app = read('App.xaml.cs');
assert.match(app, /S5QaRuntime\.Initialize\([\s\S]*?S5QaRuntime\.MapDataPath\(dataRoot\)[\s\S]*?new LocalServiceManager\(resourceRoot, dataRoot\)[\s\S]*?WorkerFeatureFlagsSnapshot\.Disabled\([\s\S]*?new WorkerSupervisorOptions\(dataRoot, Enabled: false\)/);
for (const name of ['WsAccountStore', 'WindowLayoutService', 'LocalQueue', 'WsCollectorDiagnosticLog', 'AiBridgeService', 'DesktopToolsService']) {
  assert.match(read(`Services/${name}.cs`), /#elif S5_QA_ISOLATED\s+[^\r\n]*S5QaRuntime\.MapDataPath\(/, `${name} must use the separate QA root`);
}
assert.match(read('Services/WebViewProfileService.cs'), /ValidateOwnedTree\(profilePath\)[\s\S]*?CreateWithOptionsAsync\([\s\S]*?RequireOwnedPath\(environment\.UserDataFolder\)/);
const sidecar = read('Services/LocalServiceManager.cs');
assert.match(sidecar, /S5QaRuntime\.ValidateOwnedTree\(_dataRoot\)[\s\S]*?StartsWith\("ZHIKE_"[\s\S]*?Environment\.Remove\(key\)[\s\S]*?\["ZHIKE_DATA_DIR"\] = _dataRoot/);
assert.match(sidecar, /#if S5_QA_ISOLATED\s+\/\/ Node[\s\S]*?Environment\.Remove\("NODE_OPTIONS"\)[\s\S]*?Environment\.Remove\("NODE_PATH"\)[\s\S]*?\["ZHIKE_S5_QA"\] = "1";\s+#endif/);

const host = read('Views/LegacyUiHostPage.xaml.cs');
assert.match(sidecar, /if \(S5QaRuntime\.CustomerWorkspaceEnabled\)[\s\S]*?\["ZHIKE_V9_CUSTOMER_QA"\] = "1";[\s\S]*?\["ZHIKE_S5_QA"\] = "1";/);
assert.match(app, /if \(!S5QaRuntime\.Initialize\([^\n]+\)\)\s*\{\s*Exit\(\);\s*return;/);
assert.match(host, /if \(!S5QaRuntime\.CustomerWorkspaceEnabled\)\s*await core\.AddScriptToExecuteOnDocumentCreatedAsync\([\s\S]*?__ZHIKE_S5_UPDATE__/);
assert.match(read('MainWindow.xaml.cs'), /if \(S5QaRuntime\.CustomerWorkspaceEnabled \|\| [\s\S]*?return false;[\s\S]*?new S5QaUpdateWindow/);
const accountList = host.slice(host.indexOf('private async Task<BridgeResponse> HandleWsAccountsCoreAsync'), host.indexOf('if (action == "pair-profile")'));
assert.match(accountList, /accounts = accounts\.Select\(ToWsAccountDto\)\.ToArray\(\),\s+#if S5_QA_ISOLATED\s+s5QaOffline = !S5QaRuntime\.LiveWhatsAppAllowed,\s+customerQaWorkspace = S5QaRuntime\.CustomerWorkspaceEnabled,\s+#endif/);
assert.equal((host.match(/s5QaOffline\s*=/g) || []).length, 1, 'The offline mode flag is scoped to the account list');
const accountDto = host.slice(host.indexOf('private static object ToWsAccountDto'), host.indexOf('private async Task OpenWsOverlayAsync'));
assert.match(accountDto, /var status = account\.Status;\s+#if S5_QA_ISOLATED\s+if \(!S5QaRuntime\.LiveWhatsAppAllowed\) status = "离线验收";\s+#endif/);
assert.match(accountDto, /runtimeStatus = status, lastSeen = account\.LastSeen, lastKnownStatus = account\.LastKnownStatus/);
const wsAction = host.slice(host.indexOf('private async Task<BridgeResponse> HandleWsActionAsync'), host.indexOf('var accountId = StringValue(payload, "accountId");', host.indexOf('private async Task<BridgeResponse> HandleWsActionAsync')));
assert.match(wsAction, /#if S5_QA_ISOLATED[\s\S]*?S5_QA_SEND_DISABLED[\s\S]*?if \(!S5QaRuntime\.LiveWhatsAppAllowed && action is \("open" or "open-collector" or "reload" or "reconnect" or "resume-collector" or "discover-group-filter"\)\)\s+return BridgeResponse\.Failure\([^\n]*"S5_QA_LIVE_WS_DISABLED"/);
assert.match(read('Services/LegacyBridgeScript.cs'), /code: message\.errorCode/);
assert.match(host, /case "probe":\s+return await ProbeExistingCollectorStatusAsync/);
const probe = host.slice(host.indexOf('private async Task<BridgeResponse> ProbeExistingCollectorStatusAsync'), host.indexOf('private async Task<BridgeResponse> WsStatusResponseAsync'));
assert.match(probe, /Purpose: WsAccountPurpose\.GroupMonitor, CollectorView:[\s\S]*?ProbeWsGroupCollectorReadinessAsync\(session, collector, cancellationToken\)[\s\S]*?WS_CONTEXT_CHANGED/);
assert.match(probe, /_wsCollectorEpoch\.GetValueOrDefault\(collector\)[\s\S]*?ExecuteScriptAsync[\s\S]*?IsCurrent\(session\.AccountId, session\.Generation, collector\)[\s\S]*?epoch == _wsCollectorEpoch\.GetValueOrDefault\(collector\) && source == collector\.CoreWebView2\?\.Source/);
assert.doesNotMatch(probe, /SetWsStatusAsync|PublishWsStatus|Navigate\(|StartWsCollectorAsync|ResumeWsCollectorAsync/);
const script = probe.match(/BuildWsCollectorConnectionProbeScript\(\) => """([\s\S]*?)""";/)?.[1];
assert.ok(script, 'Extract the actual read-only collector connection probe');
assert.match(script, /\[data-testid="alert-computer"\], \[data-testid="alert-phone"\], \[data-testid="alert-offline"\], \[data-testid="connection-lost"\]/, 'Use valid comma-separated selectors for connection alerts');
assert.match(script, /\[data-testid="chatlist"\]/, 'The readiness probe and dedicated catalog recognize both list test IDs');
const pane = { getClientRects: () => [1], visibility: 'visible', closest: () => null };
const banner = (innerText, visibility = 'visible') => ({ ...pane, innerText, visibility });
const identity = (attrs = {}, extra = {}) => ({ ...pane, contains: () => false, getAttribute: attr => attrs[attr] || '', ...extra });
const paneWithOwners = (attrs, headers, owners = []) => identity(attrs, { querySelectorAll: selector => selector.startsWith('header,') ? headers : owners });
const openedPane = (attrs, ...headers) => paneWithOwners(attrs, headers);
function runProbe({ online, visibilityState = 'visible', chat = true, chatNode = pane, qr = false, alerts = [], offlineBanner = [], opened = [] }) {
  return vm.runInNewContext(script, {
    navigator: { onLine: online },
    getComputedStyle: node => ({ visibility: node.visibility, opacity: node.opacity }),
    document: { visibilityState, querySelectorAll: selector => {
      if (selector.includes('alert-computer')) return offlineBanner;
      if (selector.startsWith('[role="alert"]')) return alerts;
      if (selector.includes('qrcode')) return qr ? [pane] : [];
      if (selector.includes('#pane-side')) return chat ? [chatNode] : [];
      if (selector === '#main') return opened;
      throw new Error(`Unexpected selector ${selector}`);
    } },
  }, { timeout: 1000 });
}
assert.equal(runProbe({ online: false }), 'offline');
assert.equal(runProbe({ online: undefined }), 'offline');
assert.equal(runProbe({ online: true, visibilityState: 'hidden' }), 'loading', 'A retained list in a browser-hidden document cannot establish readiness');
assert.equal(runProbe({ online: true, alerts: [banner('Phone not connected')] }), 'offline');
assert.equal(runProbe({ online: true, alerts: [banner('正在重连，请稍候')] }), 'offline');
assert.equal(runProbe({ online: true, offlineBanner: [pane] }), 'offline');
assert.equal(runProbe({ online: true, alerts: [banner('Reconnecting', 'hidden')] }), 'available');
assert.equal(runProbe({ online: true, qr: true }), 'login');
assert.equal(runProbe({ online: true, chat: false }), 'loading');
assert.equal(runProbe({ online: true, chatNode: { ...pane, closest: selector => selector.includes('role="dialog"') ? {} : null } }), 'loading');
assert.equal(runProbe({ online: true }), 'available');
assert.equal(runProbe({ online: true, chat: false, opened: [openedPane({}, identity({ 'data-jid': 'fixture-42@g.us' }))] }), 'available');
assert.equal(runProbe({ online: true, chat: false, opened: [openedPane({ 'data-group-id': '123456789' }, identity())] }), 'available');
assert.equal(runProbe({ online: true, chat: false, opened: [openedPane({ 'data-jid': 'fixture-42@g.us' }, identity({ 'data-jid': 'fixture-43@g.us' }))] }), 'loading');
assert.equal(runProbe({ online: true, chat: false, opened: [openedPane({ 'data-jid': 'fixture-42@g.us' }, identity({ 'data-jid': '14155550123@lid' }))] }), 'loading');
assert.equal(runProbe({ online: true, chat: false, opened: [openedPane({}, identity({ 'data-id': 'false_fixture-42@g.us_bubble' }))] }), 'loading');
assert.equal(runProbe({ online: true, chat: false, opened: [openedPane({}, identity({ 'data-jid': 'fixture-42@g.us' }, { opacity: '0' }))] }), 'loading');
assert.equal(runProbe({ online: true, chat: false, opened: [openedPane({}, identity({ 'data-jid': 'fixture-42@g.us' }, { closest: selector => selector.includes('quoted') ? {} : null }))] }), 'loading');
assert.equal(runProbe({ online: true, chat: false, qr: true, opened: [openedPane({}, identity({ 'data-jid': 'fixture-42@g.us' }))] }), 'login');
assert.match(script, /\[data-testid="conversation-info-header" i\]/);
assert.match(script, /\[data-testid="conversation-panel-body"\]/);
const hiddenHeader = identity({ 'data-jid': 'fixture-old@g.us' }, { opacity: '0' });
assert.equal(runProbe({ online: true, chat: false, opened: [paneWithOwners({}, [hiddenHeader, identity()], [identity({ 'data-chat-id': 'fixture-current@g.us' })])] }), 'available');
assert.equal(runProbe({ online: true, chat: false, opened: [paneWithOwners({}, [identity({ 'data-jid': 'fixture-old@g.us' })], [identity({ 'data-jid': 'fixture-current@g.us' })])] }), 'loading');
assert.equal(runProbe({ online: true, chat: false, opened: [paneWithOwners({}, [identity(), identity()], [identity({ 'data-jid': 'fixture-current@g.us' })])] }), 'loading');
const nestedHeader = identity({ 'data-jid': 'fixture-current@g.us' });
assert.equal(runProbe({ online: true, chat: false, opened: [openedPane({}, identity({}, { contains: node => node === nestedHeader }), nestedHeader)] }), 'available');

execFileSync(process.env.ZHIKE_TEST_DOTNET || 'dotnet', [
  'run', '--project', path.join(__dirname, 'S5QaIsolationRuntime/S5QaIsolationRuntime.csproj'), '--configuration', 'Release',
], { stdio: 'inherit', timeout: 90_000 });
console.log('S5 QA native isolation wiring and fresh dedicated collector probe PASS');
