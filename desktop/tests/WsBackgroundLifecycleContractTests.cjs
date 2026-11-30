'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { runInNewContext } = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const repo = path.resolve(__dirname, '..', '..');
const read = relative => fs.readFileSync(path.join(repo, relative), 'utf8');
const main = read('desktop/src/Zhike.Desktop/MainWindow.xaml.cs');
const host = read('desktop/src/Zhike.Desktop/Views/LegacyUiHostPage.xaml.cs');
const hostXaml = read('desktop/src/Zhike.Desktop/Views/LegacyUiHostPage.xaml');
const api = read('desktop/src/Zhike.Desktop/Services/ApiClient.cs');
const workbench = read('resources/app/modules/ws-workbench.js');
const runtime = read('desktop/src/Zhike.Desktop/Services/WsRuntimeService.cs');
const capability = read('desktop/src/Zhike.Desktop/Services/WsCollectionCapability.cs');

const between = (source, start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));
const route = between(host, 'public async Task NavigateRouteAsync', 'public async Task<bool> TryReloadAsync');

assert.match(route, /!IsWsWorkspaceRoute\(requestedRoute\)[\s\S]*HideWsOverlay\(\)/, 'leaving both WS routes must hide the native surface');
assert.doesNotMatch(route, /CloseWsOverlayAsync\s*\(|ForceDetachWsOverlay\s*\(|Navigate\("about:blank"\)/, 'ordinary route changes must not destroy or blank the WS account instance');
const hideAction = between(host, 'case "hide":', 'case "close":');
assert.match(hideAction, /await ResizeWsOverlayFromDomAsync\(cancellationToken\)/, 'a stale renderer hide must resample the current shell');
assert.doesNotMatch(hideAction, /HideForeground|HideWsOverlay|CloseWsOverlayAsync/, 'untrusted geometry cannot directly hide or retire a current view');
assert.match(host, /case "close":[\s\S]*CloseWsOverlayAsync/, 'explicit Close WS remains a hard stop');
const actionEntry = between(host, 'private async Task<BridgeResponse> HandleWsActionAsync', 'private async Task<BridgeResponse> HandleWsActionCoreAsync');
assert.match(actionEntry, /if \(action == "clear-session"\)\s*return BridgeResponse\.Failure\([^\n]*WS_PROFILE_CLEAR_DISABLED[\s\S]*_wsAccountMutationGate\.WaitAsync/, 'frozen profile clear denies before dispatch or account mutation');
assert.doesNotMatch(host, /CloseWsOverlayAsync\(true/);
assert.doesNotMatch(workbench, /data-ws-action="clear-session"/);
assert.match(actionEntry, /if \(action == "collect-all-read"\)\s*return BridgeResponse\.Failure\([^\n]*WsCollectionCapability\.HistoryUnsupportedCode/);
assert.doesNotMatch(host, /ExecuteWsCaptureAsync\([^\n]*"collect-all-read"/);
assert.match(host, /FlushBeforeCloseAsync[\s\S]*App\.WsService\.ShutdownAsync/, 'desktop shutdown remains a hard stop for every pooled account');

assert.match(main, /_appWindow\.Changed \+= OnAppWindowChanged/, 'window state changes must notify the WS host');
assert.match(main, /OverlappedPresenterState\.Minimized/, 'minimize must be distinguished from a renderable restored window');
assert.match(main, /NotifyHostWindowState\(renderable, refreshBounds: renderable\)/, 'restore, move, resize and presenter changes must refresh overlay bounds');
assert.match(host, /NotifyHostWindowState[\s\S]*HideWsOverlay\(\)[\s\S]*ResizeWsOverlayFromDomAsync/, 'minimize hides drawing while restore refreshes the retained WebView');
assert.match(hostXaml, /x:Name="WsOverlayLayer"[^>]*Visibility="Collapsed"[^>]*IsHitTestVisible="False"/, 'the background WS surface must not intercept clicks while hidden');
assert.match(host, /private void HideWsOverlay\(\)[\s\S]*_wsView\?\.CoreWebView2 is null[\s\S]*Canvas\.SetZIndex\(WsOverlayLayer, -1\)[\s\S]*Visibility\.Visible/, 'an active hidden WS view must retain nonzero layout behind the parent instead of being collapsed');
assert.match(host, /Canvas\.SetZIndex\(WsOverlayLayer, 20\)[\s\S]*IsHitTestVisible = true/, 'returning to WS restores foreground z-order and input only after trusted bounds');

const heartbeat = between(host, 'private async Task HeartbeatPooledWsSessionAsync', 'private JsonElement CollectionCapabilityFor');
assert.match(heartbeat, /if \(driveCollection\)[\s\S]*var collector = session\.CollectorView/, 'collection heartbeat uses the independent control');
assert.match(heartbeat, /ProbeWsLoginStateAsync\(session\.AccountId, collector, session\.Generation, cancellationToken, publishStatus: false\)/, 'collector authentication must not set foreground connection status');
assert.match(heartbeat, /var groupMonitor = session\.Purpose == WsAccountPurpose\.GroupMonitor;[\s\S]*?groupMonitor\s*\? await ProbeWsGroupCollectorReadinessAsync\(session, collector, cancellationToken\)/, 'dedicated heartbeat checks the active collector using the same scoped probe as resume and manual checks');
assert.match(heartbeat, /if \(groupMonitor && readiness == "loading"\) return;[\s\S]*?StopWsCollectorAsync/, 'temporarily unmounted list must not tear down a running dedicated scan');
assert.match(heartbeat, /publishStatus: false\)\)\.status;\s*if \(!session\.CollectorHeartbeatEnabled \|\| !App\.WsSessions\.IsCurrent\(session\.AccountId, session\.Generation, collector\)[\s\S]*?return;[\s\S]*?if \(session\.CollectorState == "login-visible"\)\s*\{\s*await TryCompleteDedicatedLoginAsync\([^;]+;\s*return;/, 'a probe that finishes after stop cannot restart collection, and visible login only attempts the explicit handoff');
const foregroundHeartbeat = heartbeat.slice(heartbeat.indexOf('        var view = session.View;'));
assert.match(foregroundHeartbeat, /App\.WsSessions\.IsCurrent\(session\.AccountId, session\.Generation, view\)/, 'foreground probes remain fenced by account, generation and view');
assert.match(foregroundHeartbeat, /ProbeWsLoginStateAsync\(session\.AccountId, view, session\.Generation, cancellationToken\)/);
assert.match(foregroundHeartbeat, /foregroundStatus\.status != "已连接"[\s\S]{0,260}RetireWsCaptureProducerAsync\(view\)/,
  'a non-ready foreground login retires its precise visible capture producer');
assert.doesNotMatch(foregroundHeartbeat, /CollectorView|__zhikeWsBackgroundTick|__zhikeWsDiscoverAll|__zhikeWsCollectAllRead/, 'foreground probes never fall back to collection');
assert.doesNotMatch(workbench, /autoCaptureTimer|setInterval\(\(\) => \{ if \(state\.active && !document\.hidden\) void autoCaptureCurrentConversation\(\)/,
  'automatic message capture must stay in the hidden collector; the visible WS surface must not poll or read its chat DOM');
assert.match(heartbeat, /_lastForegroundWsHeartbeatAtByAccount[\s\S]*now - lastHeartbeat < TimeSpan\.FromSeconds\(15\)/, 'visible WS heartbeat probes retain their actual per-account throttle while the operator chats');
assert.doesNotMatch(host, /var foregroundScript = "\(\(\) => window\.__zhikeWsBackgroundTick/, 'foreground heartbeat must not execute the collector DOM tick');
assert.doesNotMatch(runtime, /LeaseNextBackgroundAccount|GetOrCreateAsync\(backgroundId|RunHeartbeatAsync\(acquired\.Session, true/, 'RD02 scheduler must not keep attempting background account creation');
assert.match(host, /var isCurrent = App\.WsSessions\.IsCurrent\(accountId, generation, view\);[\s\S]{0,100}if \(publishStatus && isCurrent\)/, 'status persistence retains its actual generation/current-view gate');
assert.match(capability, /State => BackgroundCollection \? "available"[\s\S]*BackgroundCollection => Purpose is "ordinary" or "group-monitor"[\s\S]*AutomaticAi => false[\s\S]*ForegroundFallback => false/, 'independent collection support never enables foreground fallback or automatic AI');
assert.match(host, /fields\["collectionCapability"\] = CollectionCapabilityFor\(accountId\)/, 'status events carry account-scoped collector state separately from foreground login');
assert.doesNotMatch(host, /Publish\("ws\.background-tick"/, 'internal ticks do not cause unsolicited shell redraws');
// The parsing/scheduling algorithms retain their bounded pagination, unread
// handling and durable checkpoint rules when used by the independent collector.
const legacyScript = host.match(/internal static string BuildWsCollectorScript\(string accountId\)\s*\{[\s\S]*?return \$\$"""([\s\S]*?)""";/)?.[1] || '';
assert.match(legacyScript, /window\.__zhikeWsBackgroundTick\s*=\s*pickerRequest\s*=>[\s\S]*if \(automaticHistoryEnabled && backgroundCollectorRole && !groupMonitorOnly\) scheduleIncrementalReadHistory\(80\)/, 'retained legacy incremental scheduling semantics must not silently change');
assert.match(legacyScript, /drainDueCollectorTasks\(\)/, 'retained legacy scheduler must preserve its bounded drain semantics');
assert.match(legacyScript, /scheduleCollectorPaint\(processNext\)/, 'retained legacy pagination must retain its scheduling boundary');
assert.match(host, /PublishWsStatus\([\s\S]*background = fromBackgroundCollector/, 'durable/manual packet status retains its origin metadata through the capability decorator');
assert.match(host, /Publish\("ws\.message"[\s\S]*background = fromBackgroundCollector/, 'isolated collector ingest events are marked so the foreground shell can avoid shared refreshes');
assert.match(host, /new WsIngestBatchRequestDto\(ApiClient\.AuthenticatedWsCaptureProtocol[\s\S]{0,205}"background-collector"/, 'authenticated queue preserves native background origin independently of explicit visible reads');
assert.match(host, /Publish\("sync\.updated"[\s\S]*request\.Scope, "background-collector"/, 'background queue flushes do not request a shared CRM redraw');
assert.match(host, /COLLECTOR_NOT_READY[\s\S]*独立采集/, 'unready collector commands fail explicitly rather than report empty success');
assert.match(legacyScript, /scheduleIncrementalReadHistory\(3500, true\)[\s\S]*highPriorityHistoryRetryPending/, 'retained explicit retry ordering stays covered without enabling runtime collection');
assert.match(legacyScript, /LIST_SCAN_STALL_MS\s*=\s*30 \* 1000[\s\S]*page-list-interrupted/, 'retained non-progress handling still preserves partial checkpoints');


const statusResponse = between(host, 'private async Task<BridgeResponse> WsStatusResponseAsync(', 'private async Task<(string status, string detail)> ProbeWsLoginStateAsync(');
const isolatedStatus = between(statusResponse, '#if STAGE51_ISOLATED_UI', '#else');
assert.ok(isolatedStatus, 'isolated status responses must not use the WhatsApp login probe');
assert.match(isolatedStatus, /App\.WsSessions\.IsCurrent\(accountId, session\.Generation, session\.View\)/, 'only the current account and generation can confirm an isolated preview');
assert.match(isolatedStatus, /status\s*=\s*"未连接"[\s\S]*隔离验收[\s\S]*未连接 WhatsApp[\s\S]*isolatedPreview/, 'a ready preview still reports no authenticated connection');
assert.doesNotMatch(isolatedStatus, /"已连接"|ProbeWsLoginStateAsync|SetWsStatusAsync|PublishWsStatus/, 'a blank preview cannot probe, persist or publish a WhatsApp connection');
assert.match(statusResponse, /#else[\s\S]*ProbeWsLoginStateAsync\(accountId, session\?\.View, session\?\.Generation \?\? 0, cancellationToken\)/, 'normal builds still use the existing login probe');


for (const [action, next] of [['resize', 'hide'], ['hide', 'close']]) {
  const ack = between(host, 'case "' + action + '":', 'case "' + next + '":');
  assert.match(ack, /#if STAGE51_ISOLATED_UI\s+status\s*=\s*"未连接",\s+#else/, action + ' must not report an authenticated connection in the isolated build');
}

const openOverlay = between(host, 'private async Task OpenWsOverlayAsync(', 'private async Task<bool> CloseWsOverlayAsync(');
assert.match(openOverlay, /#if !STAGE51_ISOLATED_UI[\s\S]*if \(acquired\.Created\) await SetWsStatusAsync\(accountId, "连接中", cancellationToken\);[\s\S]*#endif/, 'opening an isolated preview must not persist a connection attempt');
const bridgeEvent = between(host, 'private void OnBridgeEventPublished(', 'private async Task<BridgeResponse?> HandleNativeBridgeAsync(');
const dispatcher = bridgeEvent.indexOf('DispatcherQueue.TryEnqueue');
assert.ok(dispatcher >= 0);
assert.doesNotMatch(bridgeEvent.slice(0, dispatcher), /_webView|CoreWebView2/, 'bridge events may be published from a worker thread');
assert.match(bridgeEvent.slice(dispatcher), /_webView\?\.CoreWebView2\?\.PostWebMessageAsJson/, 'access the shell WebView only in the dispatcher callback');
const probe = between(host, 'private async Task<(string status, string detail)> ProbeWsLoginStateAsync(', 'private async Task SetWsStatusAsync(');
assert.match(probe, /catch \(OperationCanceledException\) when \(cancellationToken\.IsCancellationRequested\)\s*\{\s*throw;\s*\}/, 'cancelled probes keep their bridge timeout semantics');


const boundsObserver = host.match(/BuildWsBoundsObserverScript\(\) => """([\s\S]*?)""";/)?.[1] || '';
assert.match(boundsObserver, /ResizeObserver\(schedule\)[\s\S]*resizeObserver\.observe\(observed\)/, 'the actual WS host size must refresh native overlay bounds');
assert.match(boundsObserver, /document\.querySelector\('#viewContainer'\)[\s\S]*mutationObserver\.observe\(mutationRoot, \{ childList:true \}\)/, 'route replacement is observed only at the owned view root');
assert.match(boundsObserver, /signature === lastSignature[\s\S]*return/, 'unchanged bounds must not cross the WebView2 bridge every frame');
assert.doesNotMatch(boundsObserver, /window\.addEventListener\('scroll'[\s\S]*capture:true/, 'nested business/WS scrolling must not publish redundant native bounds');
assert.doesNotMatch(boundsObserver, /mutationObserver\.observe\(document\.documentElement[\s\S]*subtree:true/, 'bounds observation must not scan the whole application subtree');
assert.match(host, /viewportWidth[\s\S]*viewportHeight/, 'DOM bounds include viewport dimensions for CSS-pixel to XAML-DIP scaling');
assert.match(host, /routeGeneration[\s\S]*wsGeneration[\s\S]*Volatile\.Read/, 'stale async bounds results must be rejected across route/account changes');
assert.match(host, /RasterizationScale[\s\S]*SnapToRaster/, 'overlay edges must remain aligned after DPI changes');
assert.doesNotMatch(boundsObserver, /innerText|textContent|cookie|localStorage/, 'bounds telemetry must never read chat text, cookies or storage');

assert.match(api, /string\s+ConversationType\s*=\s*""[\s\S]*bool\?\s+IsGroup\s*=\s*null[\s\S]*bool\s+VipGroup\s*=\s*false/, 'checkpoint DTO preserves direct/group/VIP metadata compatibly');
assert.match(host, /if \(!groupMonitorOnly && !inventoryOnly && root\.TryGetProperty\("messages"[\s\S]*StringValue\(item, "conversationType"\) != "direct"/, 'native ingress reads message bodies only from a non-inventory ordinary direct source');
assert.match(host, /if \(inventoryOnly && \(GetBool\(root, "historyPacket"\) \|\| !string\.IsNullOrEmpty\(eventName\)\)\) return;/, 'ordinary background ingress drops legacy history packets and progress events');
assert.match(host, /allowedConversationKeys[\s\S]*item\.ConversationType, "direct"[\s\S]*messages\.RemoveAll/, 'native ingress fences direct body packets to direct checkpoints');
assert.doesNotMatch(main, /WsWorkbenchPage/, 'the retired native fallback must not be production-routable');

console.log('WS lifecycle contract: retained foreground Core/route/DPI/queue boundaries; explicit independent collection without foreground fallback');


const connectionActionSource = between(workbench, '  async function connectionAction(action)', '  async function loadConversations()');
const presentationActionsSource = between(workbench, '  const FOREGROUND_PRESENTATION_ACTIONS', '  const COLLECTOR_SESSION_ACTIONS');
const activateSource = between(workbench, '  async function restoreOrdinaryChat()', '  function deactivate(');
const exclusionsVisibilitySource = between(workbench, '  function groupExclusionsVisible()', '  async function groupExclusionAction(');
const isolatedResult = { status: '未连接', isolatedPreview: true, detail: '隔离验收会话容器已打开，未连接 WhatsApp。' };

async function invokeOpen(result) {
  const state = { busy: {}, accounts: [{}], backgroundActive: true, wsWorkspaceView: 'chat' };
  const toasts = [];
  const action = runInNewContext(presentationActionsSource + '(' + connectionActionSource + ')', {
    state,
    startBackgroundRuntime: () => false,
    captureContext: () => ({ accountId: 'default' }),
    contextCurrent: () => true,
    assertContext() {},
    wsBridge: async () => {
      if (result instanceof Error) throw result;
      return result;
    },
    ownsWorkspace: () => true,
    rememberForegroundAccount() {},
    ordinaryPresentationAccount: '',
    setStatus: (status, detail) => Object.assign(state, { status, detail }),
    toast: (message, tone) => toasts.push([message, tone]),
    wsErrorDetail: (error) => error.message,
    classifyWsError: () => 'service',
    refreshCollectionSummary: async () => {},
    render() {},
  });
  await action('open');
  return { status: state.status, toasts };
}

test('opening an isolated Core reports the unauthenticated preview without a login prompt', async () => {
  const result = await invokeOpen(isolatedResult);
  assert.equal(result.status, '未连接');
  assert.deepEqual(result.toasts, [[isolatedResult.detail, undefined]]);
});

test('normal Open still prompts to log in and actual bridge failures still report an error', async () => {
  const normal = await invokeOpen({ status: '等待登录' });
  assert.equal(normal.status, '等待登录');
  assert.deepEqual(normal.toasts, [['WS 页面已打开，请自行扫码或登录', undefined]]);
  const failed = await invokeOpen(new Error('desktop bridge request timed out'));
  assert.equal(failed.status, '连接失败');
  assert.deepEqual(failed.toasts, [['desktop bridge request timed out', 'x']]);
});

test('an isolated factory failure survives the initial account and conversation refresh', async () => {
  const host = { state: {} };
  const state = { backgroundActive: true, activeAccountId: 'default', wsWorkspaceView: 'chat', busy: {} };
  const factoryFailure = new Error('isolated WS factory failed');
  const callbacks = [];
  const bridgeActions = [];
  const doc = { documentElement: { dataset: {} }, body: { classList: { add() {} } } };
  await runInNewContext(exclusionsVisibilitySource + activateSource + '\nactivate(); backgroundStartPromise;', {
    state,
    getHost: () => host,
    ownsWorkspace: () => state.active && doc.documentElement.dataset.view === 'ws-workbench',
    foregroundAccounts: () => [{ id: state.activeAccountId }],
    activeAccount: () => ({ id: state.activeAccountId }),
    collectionCapability: () => ({ collectorState: 'not-started' }),
    monitorWorkspace: false,
    workspaceRoute: 'ws-workbench',
    workspaceTitle: 'WS 工作台',
    rememberForegroundAccount() {},
    ordinaryPresentationAccount: '',
    ordinaryPresentationRequest: null,
    accountListStale: false,
    startBackgroundRuntime: () => true,
    backgroundGeneration: 1,
    backgroundStartGeneration: 0,
    backgroundStartPromise: null,
    document: doc,
    $: () => ({}),
    $$: () => [],
    render() {},
    loadAccounts: async () => {},
    wsBridge: async (action) => {
      bridgeActions.push(action);
      if (action === 'open') throw factoryFailure;
      return { status: '未连接', isolatedPreview: false };
    },
    captureContext: () => ({ accountId: state.activeAccountId }),
    loadConversations: async () => { state.error = ''; },
    updateAccountStatus() {},
    setStatus: (status, detail) => callbacks.push([status, detail]),
    wsErrorDetail: (error) => error.message,
    refreshCollectionSummary: async () => {},
  });
  assert.deepEqual(bridgeActions, ['open']);
  assert.equal(state.error, factoryFailure.message);
  assert.deepEqual(callbacks, [['连接失败', factoryFailure.message]]);
});
