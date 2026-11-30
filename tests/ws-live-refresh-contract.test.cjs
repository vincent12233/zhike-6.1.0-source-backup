'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const core = require('../resources/app/modules/ws-workbench-core.js');

const repo = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(repo, relative), 'utf8');
const workbench = read('resources/app/modules/ws-workbench.js');
const host = read('resources/app/modules/desktop-host.js');
const app = read('resources/app/app.js');

async function checkWorkbenchRefresh() {
  const requests = [];
  const bridgeCalls = [];
  const listeners = new Map();
  const wsStatusHandlers = [];
  const window = {
    ZhikeWsCore: core,
    __zhikeRegistryHost: { state: { view: 'home', customers: [], settings: {} } },
    location: { origin: 'http://127.0.0.1:1' },
    zhikeDesktop: {
      onWsStatus(handler) { wsStatusHandlers.push(handler); },
      async ws(request) {
        bridgeCalls.push([request.action, request.accountId]);
        return { accountId: request.accountId };
      },
    },
    zhikeAI: { async status() { return { configured: true }; } },
    addEventListener(name, handler) {
      if (!listeners.has(name)) listeners.set(name, []);
      listeners.get(name).push(handler);
    },
  };
  const fixture = {
    window, URL, AbortController, DOMException,
    document: {
      querySelector() { return null; }, querySelectorAll() { return []; },
      addEventListener() {},
      body: { classList: { remove() {} } },
    },
    localStorage: { getItem() { return null; }, setItem() {} },
    MutationObserver: class { observe() {} disconnect() {} },
    setTimeout() { return 1; }, clearTimeout() {},
    setInterval() { return 1; }, clearInterval() {},
    queueMicrotask,
    async fetch(route) {
      const url = new URL(route, window.location.origin);
      requests.push([url.pathname, url.searchParams.get('accountId')]);
      return { ok: true, async json() { return { autoAnalysisEnabled: true, candidates: [] }; } };
    },
  };
  const boot = /  boot\(\);\s*\}\)\(\);\s*$/;
  assert.match(workbench, boot, 'fixture must expose state from the real workbench entry point');
  fixture.workbenchFixtures = new Map();
  vm.runInNewContext(workbench.replace(boot, '  globalThis.workbenchFixtures.set(modulePurpose, { state, deactivate });\n  boot();\n})();'), fixture);
  const { state, deactivate } = fixture.workbenchFixtures.get('ordinary');
  const monitor = fixture.workbenchFixtures.get('group-monitor').state;
  state.accounts = [
    { id: 'alpha', purpose: 'ordinary', status: '等待登录' },
    { id: 'beta', purpose: 'ordinary', status: '未连接', settings: { autoAnalysisEnabled: true } },
  ];
  state.activeAccountId = 'alpha';
  state.wsWorkspaceView = 'chat';
  state.wsStatus = '等待登录';
  state.wsDetail = '前台扫码';
  state.currentConversationId = 'alpha-chat';
  state.backgroundActive = true;
  state.active = true;
  deactivate();
  assert.equal(state.active, false);
  assert.equal(state.backgroundActive, true, 'leaving the route keeps the background runtime alive');
  assert.deepEqual(bridgeCalls, [['hide', 'alpha']], 'deactivation hides just the visible account surface');

  assert.equal(wsStatusHandlers.length, 2, 'both role controllers subscribe to scoped native status');
  const publishStatus = payload => wsStatusHandlers.forEach(handler => handler(payload));
  monitor.backgroundActive = true;
  monitor.accounts = [{ id: 'gamma', purpose: 'group-monitor', status: '未连接' }];
  monitor.activeAccountId = 'gamma';
  publishStatus({ accountId: 'beta', status: '已连接', detail: '后台已连接', background: true });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(state.accounts.find(account => account.id === 'beta').status, '已连接');
  assert.equal(state.activeAccountId, 'alpha', 'background refresh does not rotate the selected account');
  assert.equal(state.wsStatus, '等待登录', 'background connectivity does not replace the foreground status');
  assert.equal(state.wsDetail, '前台扫码');
  assert.equal(state.currentConversationId, 'alpha-chat');
  assert.equal(monitor.accounts[0].status, '未连接', 'an ordinary status event never changes a dedicated account');
  assert.deepEqual(requests, [], 'an account heartbeat and historical opt-in cannot activate the production AI consumer');
  assert.ok(Object.isFrozen(window.__zhikeWsFollowups));
  const refreshResults = await window.__zhikeWsFollowups.refresh('beta');
  assert.equal(refreshResults.filter(result => result?.code === 'AI_AUTOMATION_FROZEN').length, 1, 'the ordinary controller retains the production AI gate');
  assert.deepEqual(requests, [], 'the dedicated controller does not act on an ordinary refresh');
  assert.deepEqual(bridgeCalls, [['hide', 'alpha']], 'background pipeline does not reopen or probe any foreground view');

  assert.ok(listeners.get('beforeunload')?.length >= 2);
  listeners.get('beforeunload').forEach(handler => handler());
  assert.equal(state.backgroundActive, false, 'unloading the window stops the background runtime');
  assert.equal(monitor.backgroundActive, false, 'unloading the window also stops the dedicated runtime');
  publishStatus({ accountId: 'beta', status: '已连接', eventName: 'background-tick' });
  await window.__zhikeWsFollowups.refresh('beta');
  assert.equal(requests.length, 0, 'late native events cannot restart processing after shutdown');
}

(async () => {
  const nativeHandlers = new Map();
  let releaseFirstRefresh;
  const firstRefresh = new Promise(resolve => { releaseFirstRefresh = resolve; });
  let followupRefreshes = 0;
  const refreshedAccounts = [];
  let sharedRefreshes = 0;
  const window = {
    __zhikeWsFollowups: {
      refresh(accountId) {
        followupRefreshes += 1;
        refreshedAccounts.push(accountId || '');
        return followupRefreshes === 1 ? firstRefresh : Promise.resolve();
      },
    },
    __refreshSharedState() { sharedRefreshes += 1; return Promise.resolve(); },
    zhikeDesktop: { on(name, handler) { nativeHandlers.set(name, handler); } },
    addEventListener() {},
    dispatchEvent() {},
  };
  vm.runInNewContext(host, {
    window,
    document: { documentElement: { dataset: {} }, hidden: true },
    CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
    Promise,
    Boolean,
    queueMicrotask,
  });
  const heartbeat = nativeHandlers.get('ws.background-tick');
  assert.equal(typeof heartbeat, 'function', 'native background heartbeat must register a parent refresh handler');
  heartbeat();
  heartbeat();
  heartbeat();
  await Promise.resolve();
  assert.equal(followupRefreshes, 1, 'heartbeat bursts must not start concurrent AI/collection refreshes');
  releaseFirstRefresh();
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(followupRefreshes, 2, 'coalesced heartbeat must schedule exactly one follow-up refresh');
  assert.equal(sharedRefreshes, 0, 'heartbeat must not pull/render the whole CRM when no business version changed');
  nativeHandlers.get('ws.message')({ accountId: 'alpha' });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(followupRefreshes, 3, 'a real native ingestion event still refreshes the WS/AI pipeline');
  assert.equal(sharedRefreshes, 1, 'a real native ingestion event still checks shared business state');
  assert.equal(refreshedAccounts.at(-1), 'alpha', 'native ingestion refresh remains scoped to its WS account');
  await nativeHandlers.get('ws.message')({ accountId: 'beta', background: true });
  assert.equal(sharedRefreshes, 1, 'ordinary background ingestion leaves shared pages alone');
  assert.equal(refreshedAccounts.at(-1), 'beta');
  assert.equal(typeof nativeHandlers.get('sync.updated'), 'function');
  await nativeHandlers.get('sync.updated')({ accountId: 'monitor', background: true, sharedState: true });
  assert.equal(sharedRefreshes, 2, 'an applied background membership projection refreshes shared CRM state');
  assert.equal(refreshedAccounts.at(-1), 'monitor');
  await checkWorkbenchRefresh();

  const refreshStart = app.indexOf('async function refreshSharedState()');
  const refreshEnd = app.indexOf('  async function followupAction', refreshStart);
  assert.ok(refreshStart >= 0 && refreshEnd > refreshStart, 'shared-state refresh implementation must be extractable for runtime verification');
  const metricsStart = app.indexOf('  let metricsReadState=');
  const metricsEnd = app.indexOf('  const cloneStateData=', metricsStart);
  const scheduleStart = app.indexOf('  function scheduleHomeRefresh()');
  const scheduleEnd = app.indexOf('  async function syncFromBackend', scheduleStart);
  assert.ok(metricsStart >= 0 && metricsEnd > metricsStart && scheduleStart >= 0 && scheduleEnd > scheduleStart, 'real read provenance and home-refresh scheduler must be extractable');
  let backendState = { initialized: true, version: 'v1', customers: [] };
  const animationFrames = [];
  const flushAnimationFrames = () => { while (animationFrames.length) animationFrames.shift()(); };
  let fetches = 0, applies = 0, renders = 0;
  const refreshRuntime = {
    window: { __LOCAL_DB__: true },
    syncBusy: false,
    destructiveWriteBusy: false,
    pendingStateData: null,
    writeConflict: null,
    queuedWriteCount: 0,
    localDataRevision: 7,
    stateVersion: 'v1',
    state: { view: 'home' },
    syncReadFailure: null,
    lastCommittedState: null,
    homeRefreshPending: false,
    requestAnimationFrame(callback) { animationFrames.push(callback); return animationFrames.length; },
    $() { return null; },
    fetch: async () => {
      fetches += 1;
      return { ok: true, json: async () => ({ ...backendState }) };
    },
    applySharedData() { applies += 1; },
    cloneStateData(value) { return value; },
    statePayload() { return { customers: [] }; },
    markSyncVersion() {},
    render() { renders += 1; },
    String,
    Error,
  };
  const wsRoutePredicate = app.match(/^  const isWsWorkspace = [^\n]+$/m)?.[0];
  assert.ok(wsRoutePredicate, 'shared state fixture must exercise the real WS route predicate');
  vm.runInNewContext(`${wsRoutePredicate}\n${app.slice(metricsStart, metricsEnd)}\n${app.slice(scheduleStart, scheduleEnd)}\n${app.slice(refreshStart, refreshEnd)}\nthis.metricsFixture={beginMetricsRead,completeMetricsRead,getState:()=>metricsReadState};`, refreshRuntime);
  const refreshSharedState = refreshRuntime.refreshSharedState;
  // This scenario starts with a previously read in-memory v1. Establish that
  // provenance through the production lifecycle, and flush its real scheduler.
  const initialRead = refreshRuntime.metricsFixture.beginMetricsRead();
  refreshRuntime.metricsFixture.completeMetricsRead(initialRead, 'applied');
  assert.equal(refreshRuntime.metricsFixture.getState().status, 'loaded');
  assert.equal(animationFrames.length, 1, 'real provenance transition schedules home status presentation');
  flushAnimationFrames();
  assert.equal(renders, 1, 'real home refresh callback executes once');
  renders = 0;
  assert.equal(await refreshSharedState(), true);
  assert.equal(applies, 0, 'unchanged shared-state version must not replace in-memory records');
  assert.equal(renders, 0, 'unchanged shared-state version must not rebuild the current form/page DOM');
  backendState = { initialized: true, version: 'v2', customers: [{ id: 'remote' }] };
  refreshRuntime.pendingStateData = { customers: [{ id: 'editing' }] };
  assert.equal(await refreshSharedState(), null, 'pending local edits postpone shared-state replacement');
  assert.equal(fetches, 1, 'pending local edits are guarded before a backend read');
  assert.equal(applies, 0, 'pending local edits cannot be overwritten by native ingestion refresh');
  refreshRuntime.pendingStateData = null;
  assert.equal(await refreshSharedState(), true);
  assert.equal(applies, 1, 'a genuinely newer business version remains refreshable after edits are safe');
  assert.equal(renders, 1, 'a genuinely newer business version renders once');
  assert.equal(refreshRuntime.stateVersion, 'v2');
  for (const [route, applied] of [['ws-workbench', 2], ['ws-group-workbench', 3]]) {
    backendState = { initialized: true, version: `v2-${route}`, customers: [{ id: 'remote-ws' }] };
    refreshRuntime.state.view = route;
    assert.equal(await refreshSharedState(), true);
    assert.equal(applies, applied, `${route} adopts newer shared data in memory`);
    assert.equal(renders, 1, `${route} does not rebuild the shell during background shared-state refresh`);
  }
  refreshRuntime.state.view = 'home';
  let releaseOlderRead;
  refreshRuntime.fetch = async () => new Promise(resolve => {
    releaseOlderRead = () => resolve({ ok: true, json: async () => ({ initialized: true, version: 'v3', customers: [{ id: 'stale' }] }) });
  });
  const olderRead = refreshSharedState();
  await Promise.resolve();
  refreshRuntime.stateVersion = 'v4';
  releaseOlderRead();
  assert.equal(await olderRead, null, 'a response started under an older version is discarded after a newer sync wins');
  assert.equal(refreshRuntime.stateVersion, 'v4', 'a late response cannot roll the UI back to an older state version');
  assert.equal(applies, 3, 'a late older response cannot replace current customer data');
  assert.equal(renders, 1, 'a late older response cannot rebuild the current page');
  assert.equal(refreshRuntime.metricsFixture.getState().status, 'loaded', 'discarded response preserves proven read state');
  assert.equal(refreshRuntime.metricsFixture.getState().pending.size, 0, 'discarded read releases lifecycle bookkeeping');
  refreshRuntime.state.view = 'ws-group-workbench';
  refreshRuntime.fetch = async () => { throw new Error('isolated read failure'); };
  await assert.rejects(() => refreshSharedState(), /isolated read failure/, 'reader still propagates errors to its caller');
  assert.equal(refreshRuntime.metricsFixture.getState().status, 'error', 'actual provenance records read failure');
  assert.equal(refreshRuntime.metricsFixture.getState().errorCode, 'STATE_READ_FAILED');
  assert.equal(refreshRuntime.metricsFixture.getState().pending.size, 0);
  assert.equal(renders, 1, 'read failure must not rebuild WS shell');
  assert.equal(animationFrames.length, 0, 'read status feedback never schedules a WS shell refresh');
  refreshRuntime.fetch = async () => ({ ok: true, json: async () => ({ initialized: true, version: 'v5', customers: [] }) });
  assert.equal(await refreshSharedState(), true);
  assert.equal(refreshRuntime.metricsFixture.getState().status, 'loaded', 'real successful apply recovers read provenance');
  assert.equal(refreshRuntime.metricsFixture.getState().errorCode, null);
  assert.equal(applies, 4, 'valid recovery applies the existing business read path once');
  assert.equal(renders, 1, 'recovery must not rebuild WS shell');
  assert.equal(animationFrames.length, 0, 'recovered WS provenance does not schedule page rendering');
  console.log('WS live refresh contract: heartbeat is WS-only; real ingestion/version guards and actual read provenance recover safely without rebuilding WS');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
