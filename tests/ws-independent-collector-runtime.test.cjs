'use strict';

// Execute the shipped workbench and renderer. Only native responses, the DOM,
// clocks and local HTTP transport are synthetic; no WhatsApp account is used.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const core = require('../resources/app/modules/ws-workbench-core.js');
const business = require('../resources/app/modules/ws-business-pages.js');
const { renderWsWorkbenchFixture } = require('./helpers/ws-workbench-render-fixture.cjs');
const source = fs.readFileSync(path.join(__dirname, '../resources/app/modules/ws-workbench.js'), 'utf8');
const CAPABILITY = Object.freeze({
  state: 'available', code: 'COLLECTION_INDEPENDENT_SESSION', provider: 'native-independent-session', protocolVersion: 1,
  backgroundCollection: true, automaticHistory: false, discoveryCoverage: 'rendered-list-only', groupMonitoring: false, automaticAi: false,
  foregroundFallback: false, manualVisibleImport: true, collectorState: 'running',
});
const STATES = ['not-started', 'awaiting-login', 'login-visible', 'running', 'paused', 'error'];
const ORDINARY_ACTIONS = ['discover-conversations'];
const MONITOR_ACTIONS = ['discover-conversations', 'discover-group-filter', 'configure-group-monitor', 'start-group-monitor'];
const capability = (collectorState, extra = {}) => ({ ...CAPABILITY, collectorState, ...extra });

function fixture(nativeReply, options = {}) {
  const modulePurpose = options.modulePurpose || 'ordinary';
  const accountRows = () => [
    { id: 'a', displayName: '合成账号 A', status: '已连接', purpose: modulePurpose },
    { id: 'b', displayName: '合成账号 B', status: '未连接', purpose: modulePurpose },
  ];
  const nativeCalls = [], requests = [], microtasks = [], toasts = [], aiCalls = [], events = [];
  const intervals = new Map(), timeouts = new Map();
  let nextTimer = 0;
  const host = { state: { view: options.hostView || 'home', settings: {}, customers: [], activities: [] }, toast(value) { toasts.push(value); }, parseCsvFile: file => file.rows };
  const document = { querySelector: selector => selector === '#wsBrowserHost' ? options.browserHost || null : null, querySelectorAll: () => [], getElementById: () => null, addEventListener() {}, removeEventListener() {}, activeElement: null };
  const sandbox = {
    document, console, confirm: () => true, URL, URLSearchParams, AbortController, DOMException, performance, Date: options.clock || Date,
    testControllers: options.controllers || new Map(),
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    localStorage: { getItem: () => null, setItem() {} },
    setTimeout(callback, wait) { const id = ++nextTimer; timeouts.set(id, { callback, wait }); return id; },
    clearTimeout(id) { timeouts.delete(id); }, requestAnimationFrame: () => 0,
    setInterval(callback) { const id = ++nextTimer; intervals.set(id, callback); return id; },
    clearInterval(id) { intervals.delete(id); },
    queueMicrotask(callback) { microtasks.push(callback); },
    window: {
      crypto: require('node:crypto').webcrypto,
      location: { origin: 'http://127.0.0.1:1' }, innerWidth: 1440, innerHeight: 900,
      ZhikeWsCore: core, ZhikeWsBusinessPages: business, __zhikeRegistryHost: host,
      zhikeDesktop: {
        async ws(request) {
          nativeCalls.push(request);
          events.push('native:' + request.action);
          return nativeReply ? nativeReply(request) : {
            accountId: request.accountId, supported: true, started: true,
            collectionCapability: capability('running'), conversations: [], groupConversations: [],
          };
        },
        async wsAccounts(request) {
          return options.accountReply ? options.accountReply(request) : { accounts: accountRows() };
        },
        async ai(request) { aiCalls.push(request); throw new Error('Automatic paid AI must remain disabled'); },
      },
    },
    async fetch(route, options = {}) {
      requests.push({ route, method: options.method || 'GET', body: options.body || '' });
      events.push('http:' + (options.method || 'GET'));
      return { ok: true, status: 200, headers: { get: () => null }, async json() {
        if (replyToFetch) return replyToFetch(route, options);
        return { run: null, conversations: [], groupConversations: [], profiles: [], alerts: [], jobs: [], items: [], groups: [], stats: {} };
      } };
    },
  };
  const boot = /  if \(!monitorWorkspace\) mountWsWorkbench\(GROUP_MONITOR_PURPOSE, controllers, s5Update\);\s*boot\(\);\s*\}\)\(\);\s*$/;
  assert.match(source, boot);
  const replyToFetch = options.fetchReply;
  const exposed = 'state,createAccount,collectionCapability,collectionReady,rememberCollectionCapability,collectorAction,renderCollectorControls,updateAccountStatus,wsBridge,restartBackgroundPolling,scheduleAiQueuePump,wsBackgroundStatus,renderCollectionCard,renderWsFlowStrip,resetAccountPresentation,loadAccounts,updateCollectionRun,changeSelectedAccountPurpose,previewGroupExclusions,groupExclusionAction,discoverMonitorGroups,onGroupDiscoveryProgress,refreshCommittedGroupCatalog,groupDiscoveryRunning,groupDiscoveryMessage,groupRowStructureReport,refreshGroupDiscoveryReadiness,leaveGroupDiscoveryPage,groupDiscoveryViewNeedsReadiness,syncGroupMonitorNative,captureSelection,captureVisibleMessages,startVisibleIncrementalCapture,pauseVisibleIncrementalCapture,renderVisibleCaptureButton,visibleIncrementalCapture,refreshCommittedVisibleCapture';
  vm.runInNewContext(source.replace(boot, `  globalThis.independentCollector={${exposed}};\n})(${JSON.stringify(modulePurpose)}, testControllers);`), sandbox, { filename: 'ws-independent-collector-real-module.js' });
  const api = sandbox.independentCollector;
  api.state.accounts = accountRows();
  api.state.activeAccountId = 'a';
  api.state.wsStatus = '已连接';
  api.state.backgroundActive = false;
  api.state.active = options.hostView === 'ws-group-workbench';
  api.state.aiEnabled = true;
  const context = () => ({ accountId: 'a', conversationId: '', sequence: Number(api.state.accountLoadSequence || 0) });
  const publish = (collectorState, accountId = 'a', extra = {}) => api.updateAccountStatus({ accountId, collectionCapability: capability(collectorState, extra) });
  return { ...api, host, nativeCalls, requests, microtasks, toasts, aiCalls, intervals, timeouts, context, publish, events };
}

const cases = [];
const test = (name, run) => cases.push({ name, run });

test('saving consecutive ordinary accounts keeps account management open and does not launch a WebView', async () => {
  const saved = [];
  const f = fixture(null, { accountReply(request) {
    assert.equal(request.action, 'create');
    saved.push(request.account.id);
    return { account: request.account };
  } });
  f.state.wsWorkspaceView = 'accounts';
  for (const id of ['fixture-first', 'fixture-second']) {
    Object.assign(f.state, { accountFormOpen: true, accountFormName: id, accountFormId: id });
    await f.createAccount();
    assert.ok(f.state.accounts.some(account => account.id === id));
    assert.equal(f.state.wsWorkspaceView, 'accounts');
    assert.equal(f.state.activeAccountId, 'a');
    assert.equal(f.state.accountFormOpen, false);
    assert.equal(f.state.accountBusy, false);
  }
  assert.deepEqual(saved, ['fixture-first', 'fixture-second']);
  assert.equal(f.nativeCalls.length, 0);
});

test('saving an ordinary account preserves the current account in every workspace', async () => {
  for (const view of ['overview', 'chat', 'collection']) {
    const f = fixture(null, { accountReply: req => ({ account: req.account }) });
    Object.assign(f.state, { wsWorkspaceView: view, accountFormOpen: true, accountFormName: 'fixture', accountFormId: 'fixture' });
    await f.createAccount();
    assert.equal(f.state.activeAccountId, 'a');
    assert.equal(f.state.wsWorkspaceView, view);
    assert.deepEqual(f.nativeCalls.map(call => call.action), view === 'collection' ? ['board-account-added'] : []);
  }
});

test('a running web list cannot mark private history as running or complete', () => {
  const f = fixture();
  f.publish('running');
  const html=f.renderWsFlowStrip();
  assert.ok(html.includes('列表同步</strong><b>0</b><small>运行中 · 自动同步会话列表</small>'));
  assert.ok(html.includes('完整历史</strong><b>0</b><small>暂无已核实的完整历史</small>'));
});

test('exact native protocol exposes support separately from ready collector state', () => {
  for (const collectorState of STATES) {
    const f = fixture();
    f.publish(collectorState);
    const current = f.collectionCapability('a');
    assert.equal(current.state, 'available', collectorState);
    assert.equal(current.collectorState, collectorState);
    assert.equal(current.backgroundCollection, true);
    assert.equal(current.automaticHistory, false);
    assert.equal(current.discoveryCoverage, 'rendered-list-only');
    assert.equal(current.groupMonitoring, false);
    assert.equal(current.automaticAi, false);
    assert.equal(current.foregroundFallback, false);
    assert.equal(f.collectionReady('backgroundCollection', 'a'), collectorState === 'running');
    assert.equal(f.collectionReady('automaticHistory', 'a'), false);
    assert.equal(f.collectionReady('groupMonitoring', 'a'), false);
    assert.equal(f.state.wsStatus, '已连接', 'collector authentication must not replace foreground connectivity');
  }
});

test('unknown provider, version, flags and lifecycle states fail closed', async () => {
  const invalid = [
    { state: 'enabled' }, { code: 'COLLECTION_NATIVE_SESSION' }, { provider: 'native-account-session' },
    { protocolVersion: 2 }, { protocolVersion: '1' }, { backgroundCollection: false },
    { automaticHistory: 'true' }, { automaticHistory: true }, { discoveryCoverage: 'all' }, { discoveryCoverage: undefined }, { automaticAi: true },
    { foregroundFallback: true }, { manualVisibleImport: false }, { collectorState: 'connected' },
  ];
  for (const override of invalid) {
    const f = fixture();
    f.publish('running', 'a', override);
    assert.equal(f.collectionReady('backgroundCollection', 'a'), false, JSON.stringify(override));
    await assert.rejects(f.wsBridge('collect-all-read', f.context()), error => error.code === 'COLLECTION_CAPABILITY_BLOCKED');
    assert.equal(f.nativeCalls.length, 0);
    assert.equal(f.intervals.size, 0);
  }
});

test('capability metadata cannot cross the native request account boundary', async () => {
  const f = fixture(() => ({ accountId: 'b', collectionCapability: capability('running') }));
  await f.wsBridge('status', f.context());
  assert.equal(f.collectionReady('backgroundCollection', 'a'), false);
  f.rememberCollectionCapability({ accountId: 'b', collectionCapability: capability('running') }, 'a');
  assert.equal(f.collectionReady('backgroundCollection', 'a'), false, 'explicit requested account cannot launder mismatched metadata');
  f.publish('running', 'b');
  assert.equal(f.collectionReady('backgroundCollection', 'b'), true);
  assert.equal(f.collectionReady('backgroundCollection', 'a'), false);
  assert.equal(f.state.wsStatus, '已连接');
});

test('identical native heartbeats retain account identity and one polling timer', () => {
  const f = fixture();
  f.state.backgroundActive = true;
  f.publish('running');
  assert.equal(f.intervals.size, 1, 'native readiness must start polling even without a foreground status transition');
  const accounts = f.state.accounts;
  f.publish('running');
  assert.equal(f.state.accounts, accounts);
  assert.equal(f.intervals.size, 1);
  f.publish('paused');
  assert.equal(f.intervals.size, 1, 'a single runtime timer may still serve other enabled ordinary accounts');
  assert.equal(f.collectionReady('backgroundCollection', 'a'), false);
  f.publish('running');
  assert.equal(f.intervals.size, 1);
  f.publish('running', 'a', { protocolVersion: 99 });
  assert.equal(f.collectionReady('backgroundCollection', 'a'), false, 'revoking protocol support stops collection work for the account');
});

test('ordinary and monitor commands are separated across collector roles and lifecycle states', async () => {
  for (const [purpose, allowed, disallowed] of [
    ['ordinary', ORDINARY_ACTIONS, ['discover-group-filter', 'configure-group-monitor', 'start-group-monitor', 'collect-all-read']],
    ['group-monitor', MONITOR_ACTIONS, ['collect-all-read']],
  ]) {
    const flags = purpose === 'group-monitor' ? { purpose, automaticHistory: false, groupMonitoring: true, manualVisibleImport: false } : { purpose };
    for (const collectorState of STATES) {
      const f = fixture(request => ({ accountId: request.accountId, collectionCapability: capability(collectorState, flags) }), { modulePurpose: purpose });
      f.publish(collectorState, 'a', flags);
      for (const action of disallowed) await assert.rejects(f.wsBridge(action, f.context()));
      if (collectorState !== 'running') {
        for (const action of allowed) await assert.rejects(f.wsBridge(action, f.context()));
        assert.equal(f.nativeCalls.length, 0, collectorState);
      } else {
        for (const action of allowed) await f.wsBridge(action, f.context());
        assert.deepEqual(f.nativeCalls.map(request => request.action), allowed);
        assert.ok(f.nativeCalls.every(request => request.accountId === 'a'));
        assert.ok(f.nativeCalls.every(request => request.modulePurpose === purpose && request.workspaceRoute === (purpose === 'ordinary' ? 'ws-workbench' : 'ws-group-workbench')));
      }
      assert.equal(f.requests.length, 0, 'commands do not mutate persisted collection tasks directly');
    }
  }
});

test('independent collector controls preserve the foreground connection and account scope', async () => {
  const resultStates = { 'open-collector': 'login-visible', 'hide-collector': 'awaiting-login', 'pause-collector': 'paused', 'resume-collector': 'running' };
  const f = fixture(request => ({ accountId: request.accountId, collectionCapability: capability(resultStates[request.action] || 'running') }));
  f.publish('not-started');
  for (const action of Object.keys(resultStates)) {
    await f.collectorAction(action);
    assert.ok(f.nativeCalls.some(request => request.action === action && request.accountId === 'a'), action);
    assert.equal(f.collectionCapability('a').collectorState, resultStates[action]);
    assert.equal(f.state.wsStatus, '已连接', action + ' must not claim the foreground account logged out');
  }
  assert.equal(f.aiCalls.length, 0);
});

test('switching accounts during collector login releases busy controls without applying stale UI results', async () => {
  let resolveLogin;
  const f = fixture(request => request.action === 'open-collector'
    ? new Promise(resolve => { resolveLogin = resolve; })
    : { accountId: request.accountId, collectionCapability: capability('paused') });
  f.publish('not-started');
  f.publish('paused', 'b');
  const pending = f.collectorAction('open-collector');
  assert.equal(f.state.busy.collector, true);
  f.state.accountLoadSequence++;
  f.resetAccountPresentation('b');
  f.state.error = 'B-owned status';
  assert.equal(f.state.busy.collector, false, 'a new account must not inherit the old collector command lock');
  resolveLogin({ accountId: 'a', collectionCapability: capability('login-visible') });
  await pending;
  assert.equal(f.state.activeAccountId, 'b');
  assert.equal(f.collectionCapability('b').collectorState, 'paused');
  assert.equal(f.state.error, 'B-owned status');
  assert.equal(f.toasts.length, 0);
  assertEnabled(f.renderCollectorControls(), 'resume-collector');
});

test('same-account list reload cannot strand a pending collector command lock', async () => {
  let resolveLogin;
  const f = fixture(request => request.action === 'open-collector'
    ? new Promise(resolve => { resolveLogin = resolve; })
    : { accountId: request.accountId, collectionCapability: capability('awaiting-login') });
  f.publish('not-started');
  const pending = f.collectorAction('open-collector');
  assert.equal(f.state.busy.collector, true);
  const sequenceBeforeReload = f.state.accountLoadSequence;
  await f.loadAccounts();
  assert.equal(f.state.activeAccountId, 'a');
  assert.ok(f.state.accountLoadSequence > sequenceBeforeReload, 'real account refresh invalidates the old request context');
  f.state.error = 'Latest account refresh owns this status';
  resolveLogin({ accountId: 'a', collectionCapability: capability('login-visible') });
  await pending;
  assert.equal(f.state.busy.collector, false, 'the completed operation still owns and releases its busy flag');
  assert.equal(f.state.error, 'Latest account refresh owns this status');
  assertEnabled(f.renderCollectorControls(), 'hide-collector');
});

test('an older bridge without the native observer still opens the collector', async () => {
  const browserHost = { getBoundingClientRect: () => ({ left: 120, top: 180, width: 900, height: 600 }) };
  const f = fixture(undefined, { browserHost, hostView: 'ws-workbench' });
  f.publish('not-started');
  f.state.active = true;
  f.state.wsWorkspaceView = 'accounts';
  await f.collectorAction('open-collector');
  const request = f.nativeCalls.find(call => call.action === 'open-collector');
  assert.ok(request);
  assert.equal(request.bounds.hidden, false);
  assert.equal(Object.hasOwn(request, 'presentation'), false);
});

test('ordinary collector login arms auto-start only for a fresh or failed session', async () => {
  for (const collectorState of STATES) {
    const f = fixture(undefined, { hostView: 'ws-workbench' });
    f.state.active = true;
    f.publish(collectorState);
    await f.collectorAction('open-collector');
    const request = f.nativeCalls.find(call => call.action === 'open-collector');
    const shouldArm = ['not-started', 'awaiting-login', 'error'].includes(collectorState);
    assert.equal(request.accountId, 'a');
    assert.equal(request.autoResumeAfterLogin, shouldArm, collectorState);
    if (shouldArm) assert.match(request.dedicatedLoginRequestId, /^[0-9a-f]{32}$/);
    else assert.equal(request.dedicatedLoginRequestId, '');
  }
});

test('returning from the collection page supplies visible foreground chat bounds to native', async () => {
  const browserHost = { getBoundingClientRect: () => ({ left: 120, top: 180, width: 900, height: 600 }) };
  const f = fixture(request => ({ accountId: request.accountId, collectionCapability: capability('awaiting-login') }), { browserHost, hostView: 'ws-workbench' });
  f.publish('login-visible');
  f.state.active = true;
  f.state.wsWorkspaceView = 'collection';
  await f.collectorAction('hide-collector');
  const request = f.nativeCalls.find(call => call.action === 'hide-collector');
  assert.ok(request);
  assert.equal(f.state.wsWorkspaceView, 'chat');
  assert.equal(request.bounds.hidden, false, 'restore the chat route before dispatching native bounds');
  assert.deepEqual(JSON.parse(JSON.stringify(request.bounds)), { hidden: false, x: 120, y: 180, width: 900, height: 600 });
  assert.equal(f.state.wsStatus, '已连接');
});

test('failed or unconfirmed native pause never marks the persisted task paused or stopped', async () => {
  for (const status of ['paused', 'stopped']) for (const mode of ['rejected', 'unconfirmed', 'wrong-account']) {
    const f = fixture(request => {
      assert.equal(request.action, 'pause-collector');
      if (mode === 'rejected') throw new Error('Synthetic native pause failure');
      return { accountId: mode === 'wrong-account' ? 'b' : request.accountId,
        collectionCapability: capability(mode === 'unconfirmed' ? 'running' : 'paused') };
    });
    f.publish('running');
    f.state.collectionRun = { id: 'run-synthetic', status: 'running' };
    await f.updateCollectionRun(status);
    assert.equal(f.requests.length, 0, mode + ': persisted task cannot claim an unconfirmed native stop');
    assert.equal(f.state.collectionRun.status, 'running');
    assert.ok(f.state.error, 'the operator receives the pause failure');
  }
});

test('task pause and stop wait for native acknowledgement before the local status PATCH', async () => {
  for (const status of ['paused', 'stopped']) {
    let resolvePause;
    const f = fixture(request => new Promise(resolve => {
      assert.equal(request.action, 'pause-collector');
      resolvePause = resolve;
    }), { fetchReply: (_, init) => ({ run: JSON.parse(init.body) }) });
    f.publish('running');
    f.state.collectionRun = { id: 'run-synthetic', status: 'running' };
    const pending = f.updateCollectionRun(status);
    assert.equal(f.requests.length, 0, 'local status must wait while native is pausing');
    assert.equal(f.state.collectionRun.status, 'running');
    resolvePause({ accountId: 'a', collectionCapability: capability('paused') });
    await pending;
    assert.deepEqual(f.events, ['native:pause-collector', 'http:PATCH']);
    assert.equal(f.requests.length, 1);
    assert.equal(JSON.parse(f.requests[0].body).status, status);
    assert.equal(f.state.collectionRun.status, status);
    assert.equal(f.collectionCapability('a').collectorState, 'paused');
  }
});

test('unsupported history cannot resume a task, while a paused authenticated collector can resume list observation', async () => {
  const f = fixture(request => ({ accountId: request.accountId, supported: true, collectionCapability: capability('running') }));
  f.publish('paused');
  f.state.collectionRun = { id: 'run-synthetic', status: 'paused' };
  await f.updateCollectionRun('running');
  assert.deepEqual(f.events, [], 'legacy history task cannot resume through native or the local API');
  assert.equal(f.state.collectionRun.status, 'paused');
  assert.match(f.state.error, /WS_UNOPENED_HISTORY_UNSUPPORTED/);
  assert.match(f.renderCollectionCard(), /data-ws-action="resume-collection" disabled/);
  await f.collectorAction('resume-collector');
  assert.equal(f.nativeCalls[0].action, 'resume-collector');
  assert.equal(f.nativeCalls.some(call => call.action === 'open-collector'), false);
  assert.equal(f.events[0], 'native:resume-collector');
  assert.equal(f.requests.length, 0);
  assert.equal(f.state.collectionRun.status, 'paused');
  assert.equal(f.collectionReady('automaticHistory', 'a'), false);
  assert.equal(f.collectionReady('backgroundCollection', 'a'), true);
  await assert.rejects(f.wsBridge('collect-all-read', f.context()), error => error.code === 'WS_UNOPENED_HISTORY_UNSUPPORTED');

  for (const collectorState of ['not-started', 'awaiting-login', 'login-visible', 'error']) {
    const waiting = fixture();
    waiting.publish(collectorState);
    waiting.state.collectionRun = { id: 'run-synthetic', status: 'paused' };
    await waiting.updateCollectionRun('running');
    assert.equal(waiting.nativeCalls.length, 0, collectorState + ': no implicit login or native start');
    assert.equal(waiting.requests.length, 0);
    assert.equal(waiting.state.collectionRun.status, 'paused');
    assert.match(waiting.state.error, /WS_UNOPENED_HISTORY_UNSUPPORTED/);
  }
});

test('automatic AI remains disabled even when collection is running and the manual AI toggle is on', async () => {
  const f = fixture();
  f.publish('running');
  f.state.backgroundActive = true;
  f.microtasks.length = 0;
  await f.scheduleAiQueuePump(f.context());
  assert.equal(f.microtasks.length, 0, 'collection capability cannot schedule automatic AI consumption');
  assert.equal(f.requests.length, 0, 'automatic AI must not claim or recover queued jobs');
  assert.equal(f.aiCalls.length, 0);
  assert.equal(f.state.aiEnabled, true, 'the explicit manual AI preference remains available');
});

function buttonTags(html, action) {
  return [...html.matchAll(/<button\b[^>]*>/g)].map(match => match[0]).filter(tag => tag.includes(`data-ws-action="${action}"`));
}
function assertEnabled(html, action) {
  const tags = buttonTags(html, action);
  assert.ok(tags.length, 'missing ' + action + ' control');
  assert.ok(tags.some(tag => !/\sdisabled(?:\s|>|=)/.test(tag)), action + ' must be usable');
}

test('collector lifecycle controls offer login, return, pause and resume at their actual states', () => {
  const f = fixture();
  f.publish('not-started'); assertEnabled(f.renderCollectorControls(), 'open-collector');
  f.publish('login-visible'); assertEnabled(f.renderCollectorControls(), 'hide-collector');
  f.publish('running'); assertEnabled(f.renderCollectorControls(), 'pause-collector');
  f.publish('paused'); assertEnabled(f.renderCollectorControls(), 'resume-collector');
  assert.doesNotMatch(f.renderCollectorControls(), /COLLECTION_CAPABILITY_BLOCKED/);
});

test('accounts and collection show collector controls while chat links to the collection page', () => {
  for (const view of ['accounts', 'collection', 'chat']) {
    const options = { view, wsStatus: '已连接', backgroundActive: true, activeAccountId: 'a', manualToolsVisible: true };
    const running = renderWsWorkbenchFixture({ ...options, accounts: [{ id: 'a', displayName: '测试账号', status: '已连接', collectionCapability: capability('running') }] });
    assert.doesNotMatch(running, /COLLECTION_CAPABILITY_BLOCKED|后台采集依赖复制认证状态|后台采集按安全边界停用|自动采集已停用/, view);
    if (view === 'chat') {
      assert.match(running, /data-ws-workspace-view="collection"/);
      assert.equal(buttonTags(running, 'pause-collector').length, 0);
    } else assertEnabled(running, 'pause-collector');
    const waiting = renderWsWorkbenchFixture({ ...options, accounts: [{ id: 'a', displayName: '测试账号', status: '已连接', collectionCapability: capability('not-started') }] });
    if (view === 'chat') assert.equal(buttonTags(waiting, 'open-collector').length, 0);
    else assertEnabled(waiting, 'open-collector');
    assert.doesNotMatch(waiting, /后台持续运行|后台采集中/, view + ' must not infer ready collection from foreground login');
    const historyButtons = buttonTags(waiting, 'collect-all-read');
    assert.ok(historyButtons.every(tag => /\sdisabled(?:\s|>|=)/.test(tag)), 'full-history operations wait for collector authentication');
  }
});

test('dedicated monitor workspace includes group controls and whitelist without ordinary tools', () => {
  const shared = { wsStatus: '未连接', backgroundActive: true, activeAccountId: 'a' };
  const ordinary = renderWsWorkbenchFixture({ ...shared, view: 'accounts', accounts: [{ id: 'a', displayName: '普通账号测试' }] });
  assertEnabled(ordinary, 'create-account');
  assert.doesNotMatch(ordinary, /data-ws-workspace-view="group-monitor"|data-ws-action="group-monitor-discover"|群组监测白名单<\/strong>/);
  const emptyMonitor = renderWsWorkbenchFixture({ ...shared, modulePurpose: 'group-monitor', view: 'group-monitor', accounts: [] });
  assertEnabled(emptyMonitor, 'create-account');
  assert.match(emptyMonitor, /添加监测账号/);

  const monitor = renderWsWorkbenchFixture({ ...shared, modulePurpose: 'group-monitor', view: 'group-monitor', accounts: [{
    id: 'a', displayName: '监测账号测试', purpose: 'group-monitor',
    collectionCapability: capability('running', { purpose: 'group-monitor', automaticHistory: false, groupMonitoring: true, manualVisibleImport: false }),
  }] });
  assertEnabled(monitor, 'group-monitor-discover');
  assertEnabled(monitor, 'group-monitor-create');
  assertEnabled(monitor, 'group-exclusions-pick');
  assert.match(monitor, /群组监测白名单/);
  assert.doesNotMatch(monitor, /data-ws-workspace-view="chat"|data-ws-action="collect-all-read"|data-ws-action="capture-selection"/);
});

test('converting a selected ordinary account calls native with exact account and purpose', async () => {
  const accountRequests = [];
  const controllers = new Map();
  const monitor = fixture(null, { modulePurpose: 'group-monitor', controllers });
  monitor.state.accounts = [{ id: 'monitor-b', displayName: '合成监测账号 B', purpose: 'group-monitor' }];
  monitor.state.activeAccountId = 'monitor-b';
  monitor.state.wsWorkspaceView = 'members';
  const monitorAccounts = monitor.state.accounts;
  const f = fixture(null, { controllers, accountReply(request) {
    accountRequests.push(request);
    return { account: { id: 'a', purpose: request.purpose, displayName: '合成账号 A', status: '未连接' } };
  } });
  f.state.wsWorkspaceView = 'accounts';
  await f.changeSelectedAccountPurpose();
  assert.equal(accountRequests.length, 1);
  assert.equal(accountRequests[0].action, 'set-purpose');
  assert.equal(accountRequests[0].accountId, 'a');
  assert.equal(accountRequests[0].purpose, 'group-monitor');
  assert.deepEqual(f.state.accounts.map(account => account.id), ['b']);
  assert.equal(f.state.activeAccountId, 'b');
  assert.equal(f.state.wsWorkspaceView, 'accounts');
  assert.equal(f.state.accountPurposeBusy, false);
  assert.equal(monitor.state.accounts, monitorAccounts, 'the other workspace keeps its account projection until explicitly refreshed');
  assert.equal(monitor.state.activeAccountId, 'monitor-b');
  assert.equal(monitor.state.wsWorkspaceView, 'members');
  assert.deepEqual(monitor.nativeCalls, []);
});

test('visible destination receives a converted account through an overlapping roster read', async () => {
  const converted = { id: 'a', displayName: '合成账号 A', purpose: 'group-monitor', status: '未连接' };
  for (const selectedId of ['monitor-b', '']) {
    const controllers = new Map();
    let releaseRoster;
    const roster = new Promise(resolve => { releaseRoster = resolve; });
    const monitor = fixture(null, { modulePurpose: 'group-monitor', hostView: 'ws-group-workbench', controllers, accountReply: () => roster });
    const existing = { id: 'monitor-b', purpose: 'group-monitor' };
    Object.assign(monitor.state, {
      active: true, activeAccountId: selectedId, accounts: selectedId ? [existing] : [],
      wsWorkspaceView: 'accounts', accountPresentationGeneration: 7, collectorActionSequence: 4,
    });
    const ordinary = fixture(null, { controllers, accountReply: () => ({ account: converted }) });
    ordinary.state.wsWorkspaceView = 'accounts';
    const read = monitor.loadAccounts();
    const sequence = monitor.state.accountLoadSequence;
    await ordinary.changeSelectedAccountPurpose();
    assert.ok(monitor.state.accounts.some(account => account.id === converted.id));
    assert.deepEqual(monitor.nativeCalls, [], 'The conversion itself issues no native request to the destination');
    const oldRoster = selectedId ? [existing] : [converted];
    releaseRoster({ accounts: oldRoster });
    await read;
    assert.deepEqual(Array.from(monitor.state.accounts, account => account.id), selectedId ? [selectedId, converted.id] : [converted.id]);
    assert.equal(monitor.state.activeAccountId, selectedId);
    assert.equal(monitor.state.accountLoadSequence, sequence);
    assert.equal(monitor.state.accountPresentationGeneration, 7);
    assert.equal(monitor.state.collectorActionSequence, 4);
    assert.ok(monitor.nativeCalls.every(call => call.action === 'status' && call.accountId === selectedId));
  }
});

test('direct visible capture is unavailable in the dedicated, hidden and non-chat workspace views', async () => {
  for (const [modulePurpose, hostView, wsWorkspaceView] of [
    ['group-monitor', 'ws-group-workbench', 'group-monitor'], ['ordinary', 'home', 'chat'], ['ordinary', 'ws-workbench', 'accounts'],
  ]) {
    const f = fixture(null, { modulePurpose, hostView });
    Object.assign(f.state, {
      active: true, wsWorkspaceView, currentConversationId: 'direct',
      conversations: [{ id: 'direct', conversationType: 'direct', externalId: '12025550107@c.us' }],
    });
    await f.captureVisibleMessages();
    assert.deepEqual(f.nativeCalls, []);
    assert.deepEqual(f.requests, []);
  }
});

const visibleKey = '12025550107@s.whatsapp.net';
function incrementalFixture(reply) {
  const f = fixture(reply, { hostView: 'ws-workbench' });
  Object.assign(f.state, { active: true, customerQaWorkspace: true, wsWorkspaceView: 'chat' });
  f.updateAccountStatus({ accountId: 'a', visibleIncrementalCapture: { revision: 1, supported: true, state: 'idle' } });
  return f;
}

test('visible incremental capture requires QA native capability and an owned ordinary chat', async () => {
  for (const overrides of [{ customerQaWorkspace: false }, { s5QaOffline: true }, { active: false }, { wsWorkspaceView: 'accounts' }]) {
    const f = incrementalFixture();
    Object.assign(f.state, overrides);
    await f.startVisibleIncrementalCapture();
    assert.deepEqual(f.nativeCalls, []);
  }
  const f = incrementalFixture();
  f.updateAccountStatus({ accountId: 'a', visibleIncrementalCapture: { revision: 1, supported: false, state: 'idle' } });
  assert.doesNotMatch(f.renderVisibleCaptureButton(), /data-ws-action="start-visible-incremental"/);
  await f.startVisibleIncrementalCapture();
  assert.deepEqual(f.nativeCalls, []);
});

test('incremental start binds the identified read private chat and never enables complete history', async () => {
  const f = incrementalFixture(request => request.action === 'identify-visible-direct'
    ? { accountId: 'a', supported: true, conversationKey: visibleKey }
    : { accountId: 'a', visibleIncrementalCapture: { revision: 1, supported: true, state: 'running', sessionId: 'watch-fixture', conversationKey: visibleKey } });
  await f.startVisibleIncrementalCapture();
  assert.deepEqual(f.nativeCalls.map(call => call.action), ['identify-visible-direct', 'start-visible-incremental']);
  assert.equal(f.nativeCalls[1].expectedConversationKey, visibleKey);
  assert.equal(f.nativeCalls[1].modulePurpose, 'ordinary');
  assert.equal(f.nativeCalls[1].accountId, 'a');
  assert.equal(f.visibleIncrementalCapture().state, 'running');
  assert.match(f.renderVisibleCaptureButton(), /暂停增量采集/);
  assert.match(f.renderVisibleCaptureButton(), /当前已读私聊的可见消息/);
  assert.equal(f.collectionReady('automaticHistory'), false);
  assert.equal(f.requests.length, 0, 'UI does not write message bodies or invent checkpoints');
  assert.equal(f.intervals.size, 0, 'native owns sampling; UI introduces no polling timer');
});

test('identity failure or selected unread/private mismatch cannot authorize incremental capture', async () => {
  for (const scenario of ['unresolved', 'unread', 'mismatch']) {
    const f = incrementalFixture(() => ({ accountId: 'a', supported: scenario !== 'unresolved', conversationKey: visibleKey }));
    if (scenario !== 'unresolved') Object.assign(f.state, {
      conversationSelectionManual: true, currentConversationId: 'chat',
      conversations: [{ id: 'chat', conversationType: 'direct', externalId: scenario === 'mismatch' ? '12025550108@c.us' : visibleKey, unread: scenario === 'unread' }],
    });
    await f.startVisibleIncrementalCapture();
    assert.deepEqual(f.nativeCalls.map(call => call.action), ['identify-visible-direct']);
    assert.equal(f.visibleIncrementalCapture().state, 'idle');
  }
});

test('pausing a pending start invalidates its late result and remains single flight', async () => {
  let finishStart, signalStart;
  const started = new Promise(resolve => { signalStart = resolve; });
  const f = incrementalFixture(request => {
    if (request.action === 'identify-visible-direct') return { accountId: 'a', supported: true, conversationKey: visibleKey };
    if (request.action === 'start-visible-incremental') return new Promise(resolve => { finishStart = resolve; signalStart(); });
    return { accountId: 'a', visibleIncrementalCapture: { revision: 2, supported: true, state: 'paused', conversationKey: visibleKey, reason: '已暂停' } };
  });
  const pending = f.startVisibleIncrementalCapture();
  await started;
  assert.equal(typeof finishStart, 'function');
  await f.startVisibleIncrementalCapture();
  assert.equal(f.nativeCalls.filter(call => call.action === 'start-visible-incremental').length, 1);
  await f.pauseVisibleIncrementalCapture();
  finishStart({ accountId: 'a', visibleIncrementalCapture: { revision: 1, supported: true, state: 'running', sessionId: 'watch-fixture', conversationKey: visibleKey } });
  await pending;
  assert.equal(f.visibleIncrementalCapture().state, 'paused');
  assert.equal(f.nativeCalls.at(-1).action, 'pause-visible-incremental');
});

test('incremental progress displays only native committed totals for the correct account', () => {
  const f = incrementalFixture();
  f.updateAccountStatus({ accountId: 'b', visibleIncrementalCapture: { revision: 1, supported: true, state: 'running', sessionId: 'watch-fixture', conversationKey: visibleKey, accepted: 99 } });
  assert.equal(f.visibleIncrementalCapture().state, 'idle');
  f.updateAccountStatus({ accountId: 'a', visibleIncrementalCapture: { revision: 1, supported: true, state: 'running', sessionId: 'watch-fixture', conversationKey: visibleKey, accepted: 2, lastCommittedAt: '2026-11-27T10:00:00Z' } });
  assert.match(f.renderVisibleCaptureButton(), /本次新增写入 2 条/);
  f.updateAccountStatus({ accountId: 'a', visibleIncrementalCapture: { revision: 1, supported: true, state: 'running', conversationKey: 'unknown' } });
  assert.equal(f.visibleIncrementalCapture().accepted, 2);
});

test('incremental capacity preserves pause and distinguishes observed, committed and newly inserted', () => {
  const f = incrementalFixture();
  const value = { revision: 10, supported: true, state: 'running', sessionId: 'watch-fixture', conversationKey: visibleKey,
    observedCount: 1000, committedObservedCount: 900, maxMessages: 1000, maxMessageBytes: 900000,
    capacityReached: true, queued: true, accepted: 3, coverage: 'visible-authorized-content', historyComplete: false, lastCommittedAt: '2026-11-27T10:00:00Z' };
  f.updateAccountStatus({ accountId: 'a', visibleIncrementalCapture: value });
  const html = f.renderVisibleCaptureButton();
  for (const content of ['已达采集上限', '本次授权已观察 1000/1000 条', '已确认窗口 900 条', '本次新增写入 3 条', '等待本机写入确认', '不代表完整历史', '继续采集需重新授权', '暂停增量采集']) assert.ok(html.includes(content), content);
  assert.equal(f.visibleIncrementalCapture().state, 'running');
  assert.equal(f.visibleIncrementalCapture().historyComplete, false);
  assert.match(html, /data-ws-action="pause-visible-incremental"/);
});

test('incremental revisions and complete watcher receipts cannot regress or select a stale session', async () => {
  const f = incrementalFixture();
  const current = { revision: 5, supported: true, state: 'running', conversationKey: visibleKey, sessionId: 'watch-current', accepted: 0 };
  f.updateAccountStatus({ accountId: 'a', visibleIncrementalCapture: current });
  f.updateAccountStatus({ accountId: 'a', visibleIncrementalCapture: { ...current, revision: 4, state: 'paused' } });
  assert.equal(f.visibleIncrementalCapture().state, 'running');
  for (const patch of [{ complete: false }, { visibleIncrementalCapture: { ...current, sessionId: 'watch-old' } },
    { visibleIncrementalCapture: { ...current, revision: 4 } }, { accountId: 'b' }]) {
    await f.refreshCommittedVisibleCapture({ accountId: 'a', conversationKey: visibleKey, captureKind: 'direct-visible', background: false,
      packetId: 'invalid-receipt', complete: true, accepted: 50, visibleIncrementalCapture: current, ...patch });
  }
  assert.equal(f.requests.length, 0, 'No stale or incomplete receipt may query or select a local chat');
  assert.equal(f.visibleIncrementalCapture().accepted, 0);
  assert.doesNotMatch(f.renderVisibleCaptureButton(), /已写入/);
  await f.captureVisibleMessages();
  assert.equal(f.nativeCalls.length, 0, 'Manual snapshots cannot compete with a running watcher');
  const monitor = fixture(null, { modulePurpose: 'group-monitor', hostView: 'ws-group-workbench' });
  Object.assign(monitor.state, { customerQaWorkspace: true, wsWorkspaceView: 'chat' });
  monitor.updateAccountStatus({ accountId: 'a', visibleIncrementalCapture: current });
  assert.doesNotMatch(monitor.renderVisibleCaptureButton(), /data-ws-action="(?:start|pause)-visible-incremental"/);
  await monitor.startVisibleIncrementalCapture();
  assert.equal(monitor.nativeCalls.length, 0);
});

test('only the native capability discloses unsupported shared logins', async () => {
  const accounts = [{ id: 'a', purpose: 'ordinary', displayName: '合成 WS 账号', displayPhone: '+1 202 555 0107',
    sharedProfilePairing: { supported: true } }];
  let sharedProfilePairing;
  const f = fixture(null, { accountReply: () => ({ accounts, sharedProfilePairing }) });
  await f.loadAccounts();
  assert.equal(f.state.sharedProfilePairingUnsupported, false);
  sharedProfilePairing = { supported: false, code: 'unrelated-disabled-capability' };
  await f.loadAccounts();
  assert.equal(f.state.sharedProfilePairingUnsupported, false);
  sharedProfilePairing = { supported: false, code: 'WS_SHARED_PROFILE_IDENTITY_UNSUPPORTED' };
  await f.loadAccounts();
  assert.equal(f.state.sharedProfilePairingUnsupported, true);
  assert.ok(f.nativeCalls.every(call => call.action === 'status'));
});

test('whitelist preview is read-only, confirm imports valid rows and renders duplicate/invalid counts', async () => {
  const entry = { id: '919999000001', phone: '919999000001', name: '合成 联系人', note: '保留备注' };
  const f = fixture(null, { modulePurpose: 'group-monitor', fetchReply: (_, init) => {
    const body = JSON.parse(init.body);
    assert.equal(body.entries.length, 3);
    assert.equal(body.entries[0].phone, '+919999000001');
    assert.equal(body.entries[0].name, entry.name);
    return { added: 1, duplicates: 1, invalid: 1, invalidRows: [3], entries: [entry] };
  } });
  const file = { name: '白名单.csv', size: 100, rows: [
    ['姓名', '备注', '手机号'], [entry.name, entry.note, '+919999000001'], ['重复', '', '919999000001'], ['忽略', '', 'bad number'],
  ] };
  const ordinary = fixture();
  ordinary.state.wsWorkspaceView = 'settings';
  await ordinary.previewGroupExclusions(file);
  await ordinary.groupExclusionAction('refresh');
  assert.deepEqual(ordinary.requests, [], 'ordinary settings cannot access the dedicated whitelist');

  f.state.wsWorkspaceView = 'settings';
  await f.previewGroupExclusions(file);
  assert.equal(JSON.parse(f.requests[0].body).preview, true);
  assert.equal(f.state.groupExclusions.entries.length, 0);
  const html = business.renderGroupExclusions(f.state.groupExclusions);
  assert.match(html, /新增 1 · 重复 1 · 无效 1/);
  assert.match(html, /第 3 条/);
  assertEnabled(html, 'group-exclusions-confirm');
  f.state.wsWorkspaceView = 'group-monitor';
  await f.groupExclusionAction('confirm');
  assert.equal(JSON.parse(f.requests[1].body).preview, undefined);
  assert.equal(f.state.groupExclusions.entries[0].id, entry.id);
  assert.equal(f.state.groupExclusions.pending, null);
});

test('monitor configuration relays only the current numeric target grant', async () => {
  const groupFlags = { purpose: 'group-monitor', groupMonitoring: true, manualVisibleImport: false, discoveryCoverage: '', groupMonitor: { recoveryRequired:false } };
  const f = fixture(request => ({ accountId: request.accountId, collectionCapability: capability('running', groupFlags) }), { modulePurpose: 'group-monitor' });
  f.publish('running', 'a', groupFlags);
  const target = { id: 'valid-target', groupJid: '12345@g.us', enabled: true, targetGrantEpoch: 1 };
  const profile = { id: 'monitor', enabled: true, targets: [target,
    { ...target, id: 'legacy-target', targetGrantEpoch: undefined },
    { ...target, id: 'invalid-target', targetGrantEpoch: '1' },
    { ...target, id: 'revoked-target', enabled: false },
  ] };
  const configs = () => f.nativeCalls.filter(call => call.action === 'configure-group-monitor');
  assert.equal((await f.syncGroupMonitorNative(profile, f.context())).configured, true);
  assert.deepEqual(Array.from(configs()[0].targets, row => [row.targetId, row.targetGrantEpoch]), [['valid-target', 1]]);
  assert.equal((await f.syncGroupMonitorNative(profile, f.context())).unchanged, true);
  target.targetGrantEpoch = 2;
  assert.equal((await f.syncGroupMonitorNative(profile, f.context())).configured, true);
  assert.deepEqual(Array.from(configs()[1].targets, row => [row.targetId, row.targetGrantEpoch]), [['valid-target', 2]]);
});

test('monitor capacity rejection leaves the prior native configuration and signature untouched', async () => {
  const flags = { purpose:'group-monitor', groupMonitoring:true, groupMonitor:{ recoveryRequired:false } };
  const f = fixture(request => ({ accountId:request.accountId, collectionCapability:capability('running', flags) }), { modulePurpose:'group-monitor' });
  f.publish('running', 'a', flags);
  const targets = Array.from({ length:500 }, (_, index) => ({ id:`limit-${index}`, groupJid:`limit-${index}@g.us`, enabled:true, targetGrantEpoch:1 }));
  const profile = { id:'monitor', enabled:true, targets };
  assert.equal((await f.syncGroupMonitorNative(profile, f.context())).configured, true);
  const configured = f.nativeCalls.filter(call => call.action === 'configure-group-monitor');
  assert.equal(configured[0].targets.length, 500);
  const before = f.nativeCalls.length;
  await assert.rejects(f.syncGroupMonitorNative({ ...profile, targets:[...targets, { ...targets[0], id:'overflow' }] }, f.context()), error => error.code === 'GROUP_MONITOR_TARGET_LIMIT');
  assert.equal(f.nativeCalls.length, before, 'oversized input must never pause, configure or start the native collector');
  assert.equal((await f.syncGroupMonitorNative(profile, f.context())).unchanged, true);
});

test('cold monitor hydration requires explicit restart and does not manufacture target grants', async () => {
  const flags = { purpose:'group-monitor', groupMonitoring:true, groupMonitor:{ recoveryRequired:true, status:'recovery-required', configuredTargetCount:0, scheduledTargetCount:0 } };
  const f = fixture(request => ({ accountId:request.accountId, collectionCapability:capability('running', flags) }), { modulePurpose:'group-monitor' });
  f.publish('running', 'a', flags);
  const profile = { id:'monitor', enabled:true, status:'running', targets:[{ id:'old-grant', groupJid:'12030000@g.us', enabled:true, targetGrantEpoch:12 }] };
  const before = f.nativeCalls.length;
  assert.equal((await f.syncGroupMonitorNative(profile, f.context())).recoveryRequired, true);
  assert.equal(f.nativeCalls.length, before, 'persisted enabled/status are not process-restart authorization');
  assert.equal((await f.syncGroupMonitorNative(profile, f.context(), { explicitStart:true })).configured, true);
  const config = f.nativeCalls.find(call => call.action === 'configure-group-monitor');
  assert.deepEqual(Array.from(config.targets, row => [row.targetId, row.targetGrantEpoch]), [['old-grant', 12]], 'explicit start relays the existing grant for authoritative server verification');
  assert.deepEqual(f.nativeCalls.slice(before).map(call => call.action), ['configure-group-monitor', 'start-group-monitor']);
});

test('monitor discovery keeps results in the group catalog and writes no collection or monitor target records', async () => {
  const flags = { purpose: 'group-monitor', groupDiscoveryReady: true, groupDiscoveryGeneration: '12:1', automaticHistory: false, groupMonitoring: true, manualVisibleImport: false };
  const f = fixture(request => ({
    accountId: request.accountId, supported: true, collectionCapability: capability('running', flags),
    groupConversations: [{ groupJid: '1203000@g.us', displayName: '合成群', conversationType: 'group' }],
  }), { modulePurpose: 'group-monitor', hostView: 'ws-group-workbench' });
  f.state.wsWorkspaceView = 'group-monitor';
  f.resetAccountPresentation('a');
  f.publish('running', 'a', flags);
  await f.discoverMonitorGroups();
  assert.ok(f.nativeCalls.some(call => call.action === 'discover-group-filter'));
  assert.equal(f.state.groupMonitor.liveGroups.get('1203000@g.us')?.displayName, '合成群');
  f.state.groupMonitor.draftSelectedJid = '1203000@g.us';
  f.publish('running', 'a', { ...flags, groupDiscoveryGeneration: '13:1' });
  assert.equal(f.state.groupMonitor.liveGroups.size, 0, 'A fresh generation on the same account cannot reuse earlier live observations');
  assert.equal(f.state.groupMonitor.draftSelectedJid, '');
  assert.equal(f.state.discoveredConversations.length, 0);
  assert.ok(f.requests.every(call => call.method === 'GET'));
});

test('discovery progresses for its own scan and recovers after missing progress or collector loss', async () => {
  const flags = { purpose: 'group-monitor', groupMonitoring: true, manualVisibleImport: false };
  let currentScan = 'first-scan';
  const snapshot = (scanId, state) => ({ scanId, state, coverage: state === 'complete' ? 'page-list-scanned' : 'scan-started', verifiedGroupCount: 0, listReady: true });
  const f = fixture(request => ({ accountId: request.accountId, supported: true,
    collectionCapability: capability('running', flags), groupDiscovery: snapshot(currentScan, 'scanning'), groupConversations: [],
  }), { modulePurpose: 'group-monitor', hostView: 'ws-group-workbench' });
  f.resetAccountPresentation('a');
  f.state.backgroundActive = true;
  f.publish('running', 'a', flags);
  assert.match(f.groupDiscoveryMessage(), /点击“发现群组”/);
  await f.discoverMonitorGroups();
  assert.equal(f.groupDiscoveryRunning(), true);
  assert.match(f.groupDiscoveryMessage(), /正在发现群组/);
  assert.doesNotMatch(f.groupDiscoveryMessage(), /0 个群组|未识别到群组/);
  const progress = (accountId, scanId, extra = {}) => f.onGroupDiscoveryProgress({ accountId, groupDiscovery: { ...snapshot(scanId, 'complete'), ...extra } });
  progress('b', currentScan);
  progress('a', 'older-scan');
  assert.equal(f.groupDiscoveryRunning(), true);
  const pending = f.timeouts.get(f.state.groupMonitor.discovery.progressTimer);
  assert.equal(pending.wait, 60000);
  pending.callback();
  assert.equal(f.groupDiscoveryRunning(), false);
  assert.match(f.groupDiscoveryMessage(), /进度暂未更新.*重新检查/);

  currentScan = 'second-scan';
  await f.discoverMonitorGroups();
  const receipt = (accountId, scanId, extra) => f.refreshCommittedGroupCatalog({ accountId, scanId, captureKind: 'group-catalog',
    modulePurpose: 'group-monitor', complete: true, ...extra });
  receipt('a', currentScan, { complete: false });
  receipt('b', currentScan);
  receipt('a', 'first-scan');
  assert.equal(f.groupDiscoveryRunning(), true);
  receipt('a', currentScan);
  assert.equal(f.groupDiscoveryRunning(), false, 'A matching committed receipt completes discovery before any collector heartbeat');
  assert.equal(f.state.groupMonitor.discovery.receiptConfirmed, true);
  await new Promise(setImmediate);

  currentScan = 'third-scan';
  await f.discoverMonitorGroups();
  progress('a', currentScan, { hasUnidentifiedGroups: true });
  assert.equal(f.groupDiscoveryRunning(), false);
  assert.match(f.groupDiscoveryMessage(), /标识尚未核实/);
  assert.doesNotMatch(f.groupDiscoveryMessage(), /手动添加|打开已加入的目标群/);
  progress('a', currentScan, { hasUnidentifiedGroups: true, zeroReason: 'group-id-unverified', listRoot: 'semantic',
    observedRows: 9, unidentifiedGroupRows: 3, openedPane: 'conflicting-binding', rawTitle: 'PRIVATE-CHAT-TITLE' });
  assert.match(f.groupDiscoveryMessage(), /已识别到聊天列表区域.*单屏最多观察到 9 行聊天.*疑似群聊单屏最多 3 行.*不一致的身份信息/);
  assert.doesNotMatch(f.groupDiscoveryMessage(), /PRIVATE-CHAT-TITLE|semantic|点击“发现群组”/);
  progress('a', currentScan, { zeroReason: 'no-group-evidence', listRoot: 'pane-side',
    observedRows: 14, openedPane: 'no-visible-pane' });
  assert.match(f.groupDiscoveryMessage(), /WhatsApp 群组列表.*可核实.*14 行聊天/);
  assert.doesNotMatch(f.groupDiscoveryMessage(), /打开.*聊天|手动添加|JID/);
  currentScan = 'fourth-scan';
  await f.discoverMonitorGroups();
  f.publish('awaiting-login', 'a', flags);
  assert.equal(f.state.groupMonitor.discovery, null, 'Losing the current collector clears pending discovery');
  f.publish('running', 'a', flags);
  await f.discoverMonitorGroups();
  f.resetAccountPresentation('b');
  progress('a', currentScan);
  receipt('a', currentScan);
  assert.equal(f.state.groupMonitor.discovery, null, 'A former account cannot complete discovery for the current account');
});

test('the optional structural sample is bounded and expires with its discovery view and collector scope', async () => {
  const flags = { purpose: 'group-monitor', groupMonitoring: true, manualVisibleImport: false };
  const sample = { sampledRows: 6, truncated: true, neutralPeerRows: 0, nestedPeerRows: 1, conflictingPeerRows: 2, outcome: 'conflict' };
  let scanId = 'sample-a';
  let rowStructure;
  const snapshot = () => ({ scanId, state: 'complete', coverage: 'page-list-scanned', verifiedGroupCount: 0, zeroReason: 'group-id-unverified', rowStructure });
  const f = fixture(request => ({ accountId: request.accountId, supported: true, collectionCapability: capability('running', flags), groupDiscovery: snapshot() }), {
    modulePurpose: 'group-monitor', hostView: 'ws-group-workbench',
  });
  f.resetAccountPresentation('a');
  f.state.wsWorkspaceView = 'group-monitor';
  f.publish('running', 'a', flags);
  for (const invalid of [undefined, { ...sample, sampledRows: 7 }, { ...sample, nestedPeerRows: -1 }, { ...sample, outcome: 'no-peer-observed' }]) {
    rowStructure = invalid;
    await f.discoverMonitorGroups();
    assert.equal(f.groupRowStructureReport(), null);
  }
  rowStructure = { ...sample, rawText: 'PRIVATE SAMPLE', groupName: 'PRIVATE NAME' };
  await f.discoverMonitorGroups();
  assert.equal(f.groupRowStructureReport().at(-1)[1], '发现身份字段冲突，无法确认群标识');
  assert.doesNotMatch(JSON.stringify(f.state.groupMonitor.discovery.rowStructure), /PRIVATE|rawText|groupName/);

  f.leaveGroupDiscoveryPage();
  f.state.wsWorkspaceView = 'groups';
  f.onGroupDiscoveryProgress({ accountId: 'a', groupDiscovery: snapshot() });
  assert.equal(f.groupRowStructureReport(), null, 'The previous view cannot regain its report on a late update');
  scanId = 'sample-b';
  await f.discoverMonitorGroups();
  assert.ok(f.groupRowStructureReport());
  f.publish('paused', 'a', flags);
  assert.equal(f.groupRowStructureReport(), null);
  f.publish('running', 'a', flags);
  scanId = 'sample-c';
  await f.discoverMonitorGroups();
  f.resetAccountPresentation('b');
  f.onGroupDiscoveryProgress({ accountId: 'a', groupDiscovery: snapshot() });
  assert.equal(f.groupRowStructureReport(), null);
});

test('temporary names follow the explicit account and scan and never enter saved monitor candidates', async () => {
  const flags = { purpose: 'group-monitor', groupMonitoring: true, manualVisibleImport: false };
  const requests = [];
  const f = fixture(request => new Promise(resolve => requests.push({ request, resolve })), {
    modulePurpose: 'group-monitor', hostView: 'ws-group-workbench',
  });
  f.state.active = true;
  f.resetAccountPresentation('a');
  f.state.wsWorkspaceView = 'group-monitor';
  f.publish('running', 'a', flags);
  const progress = (accountId, scanId, names, state = 'complete') => f.onGroupDiscoveryProgress({
    accountId, groupDiscovery: { scanId, state, coverage: 'page-list-scanned', verifiedGroupCount: 0 }, unverifiedGroupNames: names,
  });
  const answer = (request, scanId, names, state = 'complete') => request.resolve({
    accountId: request.request.accountId, supported: true, collectionCapability: capability('running', flags),
    groupDiscovery: { scanId, state, coverage: 'page-list-scanned', verifiedGroupCount: 0 }, unverifiedGroupNames: names,
  });

  const first = f.discoverMonitorGroups();
  await f.discoverMonitorGroups();
  assert.deepEqual(requests.map(row => row.request.action), ['discover-group-filter'], 'A repeat click does not start a concurrent scan');
  assert.match(f.groupDiscoveryMessage(), /正在发现群组/);
  progress('a', 'scan-a', [' 提前完成的合成群 ', '提前完成的合成群', 17, '合成\u202e群']);
  progress('a', 'old-scan', ['先前群名']);
  progress('b', 'scan-a', ['其他账号群名']);
  answer(requests[0], 'scan-a', ['较早的即时结果'], 'scanning');
  await first;
  assert.equal(f.groupDiscoveryRunning(), false);
  assert.deepEqual(Array.from(f.state.groupMonitor.discovery.unverifiedGroupNames), ['提前完成的合成群']);
  assert.match(f.groupDiscoveryMessage(), /本次未核实群组标识/);
  assert.equal(f.state.discoveredGroupConversations.length, 0);
  assert.equal(f.state.groupCatalog.length, 0);
  assert.ok(f.requests.every(call => call.method === 'GET'));

  progress('a', 'old-scan', ['前一轮群名']);
  assert.deepEqual(Array.from(f.state.groupMonitor.discovery.unverifiedGroupNames), ['提前完成的合成群']);
  progress('a', 'scan-a', ['合成名字', '过长'.repeat(60), ...Array.from({ length: 35 }, (_, i) => `另一个合成名字${i}`)]);
  assert.equal(f.state.groupMonitor.discovery.unverifiedGroupNames.length, 29);
  progress('a', 'scan-a', []);
  assert.equal(f.state.groupMonitor.discovery.unverifiedGroupNames.length, 0);
  progress('a', 'scan-a', ['随后观察到的群名']);
  const second = f.discoverMonitorGroups();
  assert.equal(f.state.groupMonitor.discovery.unverifiedGroupNames, undefined, 'Starting a new scan immediately clears previous names');
  answer(requests[1], 'scan-b', ['即时返回的合成群']);
  await second;
  assert.deepEqual(Array.from(f.state.groupMonitor.discovery.unverifiedGroupNames), ['即时返回的合成群']);
  f.publish('paused', 'a', flags);
  assert.equal(f.state.groupMonitor.discovery, null, 'Collector revocation removes the scan projection');
  progress('a', 'scan-b', ['撤销后的迟到群名']);
  f.resetAccountPresentation('b');
  assert.equal(f.state.groupMonitor.discovery, null);
});

test('WhatsApp group filter refusal reports its reason without claiming an empty scan', async () => {
  const flags = { purpose: 'group-monitor', groupMonitoring: true, manualVisibleImport: false };
  let filterDiagnostic, filterToolbarDetail;
  const f = fixture(request => ({ accountId: request.accountId, supported: false, reason: 'group-filter-unavailable', filterDiagnostic, filterToolbarDetail }), {
    modulePurpose: 'group-monitor', hostView: 'ws-group-workbench',
  });
  f.resetAccountPresentation('a');
  f.publish('running', 'a', flags);
  f.state.groupCatalog = [{ accountId: 'a', groupJid: '12035550123@g.us', groupName: '本机合成群' }];
  const diagnostics = [
    [undefined, /本次未能读取 WhatsApp 群组筛选。本机群组目录仍可查看。/],
    ['list-unavailable', /未找到可读取的聊天列表/],
    ['sidebar-unavailable', /无法核实聊天列表所属区域/],
    ['filter-bar-unverified', /无法核实 WhatsApp 的筛选栏/],
    ['filter-bar-unverified', /未找到筛选栏/, 'toolbar-not-found'],
    ['filter-bar-unverified', /无法核实它们所属的筛选栏/, 'control-family-unverified'],
    ['filter-bar-unverified', /未能确定当前选中项/, 'active-unobserved'],
    ['filter-bar-unverified', /相互冲突的选中状态/, 'active-conflicting'],
    ['filter-bar-unverified', /重复或冲突的筛选按钮/, 'controls-conflicting'],
    ['filter-bar-unverified', /无法核实 WhatsApp 的筛选栏/, '#PRIVATE_TITLE'],
    ['group-control-unavailable', /已找到筛选栏，无法定位可读取的群组入口/],
    ['group-control-unavailable', /无法定位可读取的群组入口/, 'active-unobserved'],
    ['#PRIVATE_TITLE', /本次未能读取 WhatsApp 群组筛选。本机群组目录仍可查看。/],
  ];
  for (const [code, message, toolbarDetail] of diagnostics) {
    filterDiagnostic = code;
    filterToolbarDetail = toolbarDetail;
    await f.discoverMonitorGroups();
    assert.equal(f.groupDiscoveryRunning(), false);
    assert.match(f.groupDiscoveryMessage(), message);
    assert.doesNotMatch(f.groupDiscoveryMessage(), /可选 1 个群组/);
    assert.equal(f.groupDiscoveryMessage().includes('搜索群组对话'),
      code === 'filter-bar-unverified' && ['toolbar-not-found', 'control-family-unverified', 'active-unobserved'].includes(toolbarDetail));
    assert.doesNotMatch(f.groupDiscoveryMessage(), /未识别到群组|扫描完成|PRIVATE_TITLE|手动打开/);
  }
  assert.equal(f.nativeCalls.length, diagnostics.length);
  assert.ok(f.nativeCalls.every(call => call.action === 'discover-group-filter'));
  assert.equal(f.requests.length, 0);
});

test('fallback reports only verified visible rows and keeps current scope separate from saved candidates', async () => {
  const flags = { purpose: 'group-monitor', groupDiscoveryReady: true, groupDiscoveryGeneration: '12:1', groupMonitoring: true, manualVisibleImport: false };
  const coverage = 'verified-visible-sidebar';
  const saved = { accountId: 'a', groupJid: '12035550122@g.us', groupName: '先前已保存的合成群' };
  const visible = { groupJid: '12035550123@g.us', groupName: '可见的合成群', conversationType: 'group' };
  let verifiedGroupCount = 1;
  let groupConversations = [visible];
  const f = fixture(request => request.action === 'discover-group-filter' ? {
    accountId: request.accountId, supported: true, coverage, filterDiagnostic: 'filter-bar-unverified',
    filterToolbarDetail: 'active-unobserved',
    groupConversations, unverifiedGroupNames: ['不可核实的合成标题'],
    groupDiscovery: { scanId: 'visible-scan', state: 'awaiting-commit', coverage, verifiedGroupCount },
  } : { accountId: request.accountId }, {
    modulePurpose: 'group-monitor', hostView: 'ws-group-workbench', fetchReply: () => ({ groups: [saved] }),
  });
  f.resetAccountPresentation('a');
  f.state.backgroundActive = true;
  f.publish('running', 'a', flags);
  await f.discoverMonitorGroups();
  assert.match(f.groupDiscoveryMessage(), /仅核实当前可见聊天列表中的 1 个群组.*无法核实 WhatsApp 的筛选栏.*正在保存到本机目录/);
  assert.match(f.groupDiscoveryMessage(), /可选 1 个群组/);
  assert.doesNotMatch(f.groupDiscoveryMessage(), /选中项|全量|共 2 个群组/);
  assert.equal(f.state.groupMonitor.discovery.unverifiedGroupNames, undefined);
  f.onGroupDiscoveryProgress({ accountId: 'a', groupDiscovery: {
    scanId: 'visible-scan', state: 'complete', coverage: 'page-list-scanned', verifiedGroupCount: 2,
  } });
  assert.equal(f.state.groupMonitor.discovery.coverage, coverage);
  f.refreshCommittedGroupCatalog({ captureKind: 'group-catalog', modulePurpose: 'group-monitor', complete: true, accountId: 'a', scanId: 'visible-scan' });
  await new Promise(setImmediate);
  assert.match(f.groupDiscoveryMessage(), /仅核实当前可见聊天列表中的 1 个群组.*可选 1 个群组/);
  assert.doesNotMatch(f.groupDiscoveryMessage(), /正在保存/);

  groupConversations = [{ groupName: '未返回标识的合成群', conversationType: 'group' }];
  await f.discoverMonitorGroups();
  assert.match(f.groupDiscoveryMessage(), /本次未能读取 WhatsApp 群组筛选/);
  assert.doesNotMatch(f.groupDiscoveryMessage(), /仅核实当前可见聊天列表中|正在保存/);

  verifiedGroupCount = 0;
  groupConversations = [];
  await f.discoverMonitorGroups();
  assert.match(f.groupDiscoveryMessage(), /本次未能读取 WhatsApp 群组筛选/);
  assert.doesNotMatch(f.groupDiscoveryMessage(), /仅核实当前可见聊天列表中的 0 个群组|正在保存/);
  assert.ok(f.requests.every(request => request.method === 'GET'));
});

test('authorized Groups filter auto discovery runs once per native generation and retries an interruption once', async () => {
  const flags = { purpose: 'group-monitor', groupMonitoring: true, manualVisibleImport: false };
  let nativeCapability = capability('running', flags);
  let scans = 0;
  const f = fixture(request => {
    const envelope = { accountId: request.accountId, collectionCapability: nativeCapability };
    if (request.action === 'status') return envelope;
    if (request.action !== 'discover-group-filter') return envelope;
    scans += 1;
    if (scans === 1) return { ...envelope, supported: false, reason: 'group-filter-interrupted' };
    return { ...envelope, supported: true, groupDiscovery: { scanId: `scan-${scans}`, state: 'complete', coverage: 'page-list-scanned' } };
  }, { modulePurpose: 'group-monitor', hostView: 'ws-group-workbench' });
  const settle = async () => {
    for (let iteration = 0; iteration < 3; ++iteration) {
      for (const callback of f.microtasks.splice(0)) callback();
      await new Promise(setImmediate);
    }
  };
  f.resetAccountPresentation('a');
  f.state.backgroundActive = true;
  f.updateAccountStatus({ accountId: 'a', collectionCapability: nativeCapability });
  await settle();
  assert.equal(scans, 0, 'Running alone does not authorize automatic discovery');

  nativeCapability = capability('running', { ...flags, groupDiscoveryReady: true, groupDiscoveryGeneration: '4:1' });
  f.updateAccountStatus({ accountId: 'b', collectionCapability: nativeCapability });
  await settle();
  assert.equal(scans, 0, 'Off-account readiness is not selected');
  f.updateAccountStatus({ accountId: 'a', collectionCapability: nativeCapability });
  await settle();
  assert.equal(scans, 1);
  const retry = [...f.timeouts.values()].find(timer => timer.wait === 250);
  assert.ok(retry);
  await f.discoverMonitorGroups();
  assert.equal(scans, 1, 'The same scan lock covers the bounded retry');
  retry.callback();
  await settle();
  assert.equal(scans, 2);
  assert.equal(f.state.groupMonitor.discovery.state, 'complete');

  f.leaveGroupDiscoveryPage();
  f.host.state.view = 'home';
  f.updateAccountStatus({ accountId: 'a', collectionCapability: nativeCapability });
  await settle();
  f.host.state.view = 'ws-group-workbench';
  await f.refreshGroupDiscoveryReadiness();
  await settle();
  assert.equal(f.nativeCalls.at(-1).action, 'status');
  assert.equal(scans, 2, 'Returning checks native readiness without repeating the same generation');
  await f.discoverMonitorGroups();
  await settle();
  assert.equal(scans, 3, 'The single explicit Discover button can reread the same generation');

  nativeCapability = capability('running', { ...flags, groupDiscoveryReady: true, groupDiscoveryGeneration: '4:2' });
  f.updateAccountStatus({ accountId: 'a', collectionCapability: nativeCapability });
  await settle();
  assert.equal(scans, 4, 'A newly authorized collector generation gets its own initial scan');
  assert.ok(f.nativeCalls.every(call => ['status', 'discover-group-filter'].includes(call.action)));
});

test('dedicated automatic visits start on cold accounts pages, continue bounded cursors and back off transient failures', async () => {
  let now = 100000;
  class Clock extends Date { static now() { return now; } }
  let generation = '17:1';
  let revision = 1;
  let mode = 'limited';
  const flags = () => ({ purpose:'group-monitor', groupMonitoring:true, groupDiscoveryReady:true, groupIdentityVerification:true,
    automaticGroupIdentityVerification:true, groupDiscoveryGeneration:generation, groupDirectoryLayoutRevision:revision });
  const f = fixture(request => {
    const reply = { accountId:request.accountId, collectionCapability:capability('running', flags()) };
    if (request.action !== 'verify-group-identities') return reply;
    if (mode === 'transient') return { ...reply, supported:false, reason:'group-filter-interrupted' };
    if (['progress', 'same'].includes(mode)) {
      const key = mode === 'same' ? '12034000000@g.us' : `12034000${f.nativeCalls.length}@g.us`;
      return { ...reply, supported:true, groupConversations:[{ conversationType:'group', groupJid:key }],
        groupDiscovery:{ scanId:'scan-' + f.nativeCalls.length, state:'awaiting-commit', coverage:'page-list-limit',
          verifiedGroupCount:1, verification:{ visitedRows:1, unconfirmedTypeRows:0, unverifiedPaneRows:0, limited:true } } };
    }
    return { ...reply, supported:true, groupConversations:[], groupDiscovery:{ scanId:'scan-' + f.nativeCalls.length, state:'complete',
      coverage:'page-list-limit', verifiedGroupCount:0, verification:{ visitedRows:2, unconfirmedTypeRows:0, unverifiedPaneRows:2, limited:mode === 'limited' } } };
  }, { modulePurpose:'group-monitor', hostView:'ws-group-workbench', clock:Clock });
  const settle = async () => {
    for (let n = 0; n < 4; ++n) { for (const callback of f.microtasks.splice(0)) callback(); await new Promise(setImmediate); }
  };
  const tick = async delay => {
    const entry = [...f.timeouts].find(([, timer]) => timer.wait === delay);
    assert.ok(entry, 'expected scheduled delay ' + delay);
    f.timeouts.delete(entry[0]); now += delay; entry[1].callback(); await settle();
  };
  const visits = () => f.nativeCalls.filter(call => call.action === 'verify-group-identities');
  f.resetAccountPresentation('a');
  f.state.wsWorkspaceView = 'accounts';
  f.state.backgroundActive = true;
  f.state.groupMonitorLoginVisible = true;
  f.publish('running', 'a', flags());
  await settle();
  assert.equal(visits().length, 0, 'A manual collector surface cannot be taken over');
  f.state.groupMonitorLoginVisible = false;
  await f.refreshGroupDiscoveryReadiness();
  await settle();
  assert.equal(visits().length, 1, 'No prior group, sample, click or monitor profile required');
  assert.equal(visits()[0].automatic, true);
  assert.equal(visits()[0].groupDiscoveryGeneration, generation);
  assert.equal(visits()[0].accountId, 'a');
  await tick(2500);
  await tick(2500);
  assert.equal(visits().length, 3);
  await f.refreshGroupDiscoveryReadiness(); await settle();
  assert.equal(visits().length, 3, 'An unchanged revision cannot cycle endlessly through partial results');
  generation = '17:2'; mode = 'transient';
  f.publish('running', 'a', flags()); await settle();
  await tick(2500); await tick(10000);
  assert.equal(visits().length, 6, 'A new generation can retry a transient failure twice');
  await f.refreshGroupDiscoveryReadiness(); await settle();
  assert.equal(visits().length, 6);
  const accept = async () => {
    const scanId = f.state.groupMonitor.discovery.scanId;
    assert.equal(f.state.groupMonitor.discovery.state, 'awaiting-commit');
    f.refreshCommittedGroupCatalog({ accountId:'a', captureKind:'group-catalog', modulePurpose:'group-monitor', scanId, complete:true });
    await settle();
  };
  generation = '17:3'; mode = 'progress';
  f.publish('running', 'a', flags()); await settle();
  const firstProductive = visits().length;
  f.state.wsWorkspaceView = 'groups';
  for (let batch = 0; batch < 5; ++batch) {
    await f.refreshGroupDiscoveryReadiness(); await settle();
    assert.equal(visits().length, firstProductive + batch, 'Every batch waits for its own commit before continuing');
    await accept();
    assert.match(f.groupDiscoveryMessage(), /将自动继续核实下一批群组/);
    await tick(2500);
  }
  assert.equal(visits().length, firstProductive + 5, 'Every new committed JID keeps the cursor sweep moving beyond three batches');
  await accept();
  await tick(107500);
  assert.equal(visits().length, firstProductive + 6, 'The seventh batch waits for the two-minute rolling limit');
  f.leaveGroupDiscoveryPage(true);
  f.host.state.view = 'home';
  await f.refreshGroupDiscoveryReadiness(); await settle();
  assert.equal(visits().length, firstProductive + 6);
  now += 120000;
  f.host.state.view = 'ws-group-workbench';
  await f.refreshGroupDiscoveryReadiness(); await settle();
  assert.equal(visits().length, firstProductive + 7, 'A suspended partial sweep resumes after returning to the dedicated workspace');
  mode = 'same';
  await accept(); await tick(2500);
  const firstRepeat = visits().length;
  await accept(); await tick(2500); // first occurrence of this JID
  for (let repeat = 0; repeat < 2; ++repeat) {
    await accept();
    revision++;
    f.publish('running', 'a', flags()); await settle();
    await tick(2500);
  }
  await accept();                     // third repeat stops the loop
  await f.refreshGroupDiscoveryReadiness(); await settle();
  assert.equal(visits().length, firstRepeat + 3, 'Repeated receipts for an unchanged verified JID cannot masquerade as progress');
  assert.match(f.groupDiscoveryMessage(), /连续三批没有新增已核实群组/);

  generation = '17:4';
  f.publish('running', 'a', flags()); await settle();
  const missingReceipt = visits().length;
  await tick(60000); await tick(10000);
  await tick(60000); await tick(10000);
  await tick(60000);
  await f.refreshGroupDiscoveryReadiness(); await settle();
  assert.equal(visits().length, missingReceipt + 2, 'A lost transaction acknowledgement has a bounded recovery budget');
  assert.equal(f.state.groupMonitor.discovery.receiptConfirmed, undefined, 'Missing receipts never become synthetic saves');
  assert.ok(!f.nativeCalls.some(call => ['open-collector', 'resume-collector', 'configure-group-monitor', 'start-group-monitor'].includes(call.action)));
  assert.ok(!f.requests.some(call => call.method !== 'GET'), 'Discovery does not grant member monitoring or submit business writes');
});

test('discovery subpage changes re-arm only unfinished scans and preserve a matching early receipt', async () => {
  const nativeCapability = capability('running', { purpose: 'group-monitor', groupMonitoring: true, manualVisibleImport: false,
    groupDiscoveryReady: true, groupDiscoveryGeneration: '4:1' });
  const scans = [];
  let holdCatalog = false, finishCatalog;
  const envelope = { accountId: 'a', collectionCapability: nativeCapability };
  const f = fixture(request => {
    if (request.action === 'discover-group-filter') return new Promise(resolve => scans.push(resolve));
    return envelope;
  }, { modulePurpose: 'group-monitor', hostView: 'ws-group-workbench', fetchReply: route => {
    if (holdCatalog && route.includes('/api/ws/accounts/a/groups?')) return new Promise(resolve => { finishCatalog = resolve; });
    return { accountId: 'a', groups: [] };
  } });
  const settle = async () => {
    for (let pass = 0; pass < 3; pass++) {
      for (const callback of f.microtasks.splice(0)) callback();
      await new Promise(setImmediate);
    }
  };
  const changeView = async nextView => {
    const refresh = f.groupDiscoveryViewNeedsReadiness(f.state.wsWorkspaceView, nextView);
    f.state.wsWorkspaceView = nextView;
    if (refresh) await f.refreshGroupDiscoveryReadiness();
    await settle();
  };
  const snapshot = (scanId, state = 'awaiting-commit') => ({ scanId, state, coverage: 'page-list-scanned', verifiedGroupCount: 1 });
  const receipt = scanId => f.refreshCommittedGroupCatalog({ accountId: 'a', captureKind: 'group-catalog', modulePurpose: 'group-monitor', complete: true, scanId });
  f.resetAccountPresentation('a');
  f.state.wsWorkspaceView = 'group-monitor';
  f.state.backgroundActive = true;
  f.updateAccountStatus(envelope);
  await settle();
  assert.equal(scans.length, 1);
  await changeView('groups');
  assert.equal(f.state.groupMonitor.discovery, null, 'The old route cannot keep its pending result');
  assert.equal(scans.length, 1, 'The old native call releases its lock before another scan begins');
  scans[0]({ ...envelope, supported: true, groupDiscovery: snapshot('old-scan', 'complete'), unverifiedGroupNames: ['前一页旧名称'] });
  await settle();
  assert.equal(scans.length, 2);
  assert.equal(f.state.groupMonitor.discovery.state, 'starting');
  await changeView('groups');
  assert.equal(scans.length, 2, 'Rendering the same subpage cannot re-arm discovery');

  receipt('current-scan');
  receipt('independent-incremental-scan');
  holdCatalog = true;
  scans[1]({ ...envelope, supported: true, groupDiscovery: snapshot('current-scan'), unverifiedGroupNames: ['本次临时群名'] });
  await settle();
  const complete = f.state.groupMonitor.discovery;
  assert.equal(complete.state, 'complete', 'A different early receipt cannot overwrite the matching receipt');
  assert.equal(complete.receiptConfirmed, true);
  assert.deepEqual(Array.from(complete.unverifiedGroupNames), ['本次临时群名']);
  assert.ok(finishCatalog && f.state.groupMonitor.busy);
  await changeView('group-monitor');
  assert.equal(f.state.groupMonitor.discovery, complete);
  holdCatalog = false;
  finishCatalog({ accountId: 'a', groups: [] });
  await settle();
  await changeView('groups');
  assert.equal(f.state.groupMonitor.discovery, complete, 'A finished scan remains available on either dedicated subpage');
  assert.deepEqual(Array.from(complete.unverifiedGroupNames), ['本次临时群名']);
  assert.deepEqual(f.nativeCalls.map(call => call.action), ['discover-group-filter', 'status', 'discover-group-filter']);
});

test('stale readiness from a former account cannot unblock or hold discovery for the selected account', async () => {
  const flags = { purpose: 'group-monitor', groupMonitoring: true, manualVisibleImport: false, groupDiscoveryReady: true };
  let finishStatus;
  const f = fixture(request => {
    if (request.action === 'status') return new Promise(resolve => { finishStatus = resolve; });
    return { accountId: request.accountId, supported: true, groupDiscovery: { scanId: 'selected-b', state: 'complete' } };
  }, { modulePurpose: 'group-monitor', hostView: 'ws-group-workbench' });
  f.resetAccountPresentation('a');
  f.state.backgroundActive = true;
  const oldCheck = f.refreshGroupDiscoveryReadiness();
  f.resetAccountPresentation('b');
  f.publish('running', 'b', { ...flags, groupDiscoveryGeneration: '5:1' });
  for (const callback of f.microtasks.splice(0)) callback();
  await new Promise(setImmediate);
  assert.deepEqual(f.nativeCalls.map(call => [call.action, call.accountId]), [['status', 'a'], ['discover-group-filter', 'b']]);
  finishStatus({ accountId: 'a', collectionCapability: capability('running', { ...flags, groupDiscoveryGeneration: '4:1' }) });
  await oldCheck;
  for (const callback of f.microtasks.splice(0)) callback();
  assert.equal(f.nativeCalls.length, 2);
  assert.equal(f.state.groupMonitor.discovery.scanId, 'selected-b');
});

test('the member directory displays observed roles and leaves missing permissions unknown', () => {
  const html = business.renderMembers([
    { memberJid: 'member-1', role: 'owner', displayName: '合成群主' },
    { memberJid: 'member-2', role: 'unknown', displayName: '合成成员' },
  ], { page: 1 });
  assert.match(html, /<td>群主<\/td>/);
  assert.match(html, /<td>未知<\/td>/);
});

test('whitelisted members never count as CRM linked even when a historical customer ID exists', () => {
  const html = business.renderMembers([
    { memberJid: 'exclusion', status: 'excluded', isExcluded: true, customerId: 'hidden-customer' },
    { memberJid: 'linked', status: 'active', customerId: 'visible-customer' },
  ], { page: 1 });
  assert.match(html, /已关联 1 条 · 白名单排除 1 条/);
  assert.match(html, /visible-customer/);
  assert.doesNotMatch(html, /hidden-customer/);
});

test('foreground text capture rejects another contact and late results after a conversation switch', async () => {
  const contacts = [
    { id: 'first', conversationType: 'direct', externalId: '919999000001@c.us', data: {} },
    { id: 'second', conversationType: 'direct', externalId: '919999000002@c.us', data: {} },
  ];
  const wrong = fixture(request => ({ accountId: request.accountId, supported: true, conversationKey: contacts[1].externalId, text: 'unexpected content' }));
  wrong.state.conversations = contacts;
  wrong.state.currentConversationId = 'first';
  await wrong.captureSelection();
  assert.match(wrong.toasts[0], /前台聊天与所选本机会话不同/);
  assert.equal(wrong.state.drafts.size, 0);
  let resolveCapture;
  const late = fixture(() => new Promise(resolve => { resolveCapture = resolve; }));
  late.state.conversations = contacts;
  late.state.currentConversationId = 'first';
  const pending = late.captureSelection();
  late.state.currentConversationId = 'second';
  resolveCapture({ accountId: 'a', supported: true, conversationKey: contacts[0].externalId, text: 'stale content' });
  await pending;
  assert.equal(late.state.drafts.size, 0);
  assert.equal(late.state.busy.capture, false);
});

test('business task details preserve checkpoint without presenting ready support as completed work', () => {
  const run = { id: 'run-synthetic', status: 'paused', checkpoint: 'checkpoint-retained', updatedAt: '2026-11-19T00:00:00Z' };
  const before = JSON.stringify(run);
  for (const collectorState of ['not-started', 'running', 'reconnecting', 'paused']) {
    const html = business.renderRunDetails(run, [{ id: 'item-synthetic' }], capability(collectorState));
    assert.doesNotMatch(html, /COLLECTION_CAPABILITY_BLOCKED|后台采集依赖复制认证状态/);
    assert.match(html, /checkpoint-retained/);
    assert.match(html, /不支持采集未打开私聊/);
    assert.match(html, /<dt>列表已同步<\/dt><dd>未提供<\/dd>/);
    if (collectorState === 'running') assert.match(html, /仅同步可见列表/);
    if (collectorState === 'reconnecting') assert.match(html, /正在重连/);
  }
  const visits = business.renderRunDetails(run, [], { ...capability('running'), backgroundReadVisits: true });
  assert.match(visits, /已确认已读的私聊/);
  assert.match(visits, /跳过未读和状态不明/);
  assert.doesNotMatch(visits, /仅同步可见列表|不支持采集未打开私聊|完整历史采集中/);
  assert.match(visits, /checkpoint-retained/);
  assert.equal(JSON.stringify(run), before);
});

(async () => {
  let failed = 0;
  for (const { name, run } of cases) {
    try { await run(); console.log('PASS ' + name); }
    catch (error) { failed++; console.error('FAIL ' + name + ': ' + (error.stack || error.message)); }
  }
  console.log(`Independent collector frontend: ${cases.length - failed}/${cases.length}; real modules, synthetic native/DOM/HTTP, no real account or paid AI`);
  if (failed) process.exitCode = 1;
})();
