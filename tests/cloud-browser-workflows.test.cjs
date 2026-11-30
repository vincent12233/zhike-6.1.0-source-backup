'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { setTimeout: delay } = require('node:timers/promises');
const test = require('node:test');
const { createWsCaptureSidecar } = require('./helpers/ws-capture-sidecar-fixture.cjs');
const { observeSidecarStartup, requestWithStartupDiagnostics } = require('./helpers/sidecar-startup-observer.cjs');

const repo = path.resolve(__dirname, '..');
const app = path.join(repo, 'resources/app');
const playwrightVersion = '1.62.1';

function loadPlaywright() {
  let manifest;
  try {
    manifest = require.resolve('playwright/package.json', { paths: [path.join(repo, '.tools/browser'), repo] });
  } catch (error) {
    throw new Error(`Playwright ${playwrightVersion} is required for this browser test. See docs/testing-strategy.md.`, { cause: error });
  }
  assert.equal(require(manifest).version, playwrightVersion, 'The browser test driver must use the pinned version');
  return require(path.dirname(manifest));
}

async function freePort() {
  const reserving = net.createServer();
  await new Promise((resolve, reject) => {
    reserving.once('error', reject);
    reserving.listen(0, '127.0.0.1', resolve);
  });
  const { port } = reserving.address();
  await new Promise((resolve, reject) => reserving.close(error => error ? reject(error) : resolve()));
  return port;
}

function installSyntheticBridge(origin) {
  if (window.location.origin !== origin) return;
  const options = new URLSearchParams(window.location.search);
  const qaOfflineReported = options.get('synthetic-qa') === 'offline';
  const updateHost = options.get('synthetic-update');
  if (updateHost) {
    window.chrome ??= {};
    window.chrome.webview = { postMessage() {} };
  }
  if (updateHost === 's5') window.__ZHIKE_S5_UPDATE__ = Object.freeze({ supported: true });
  const accountPurpose = new Map();
  const collectorStates = new Map();
  const collectorGenerations = new Map();
  const incrementalStates = new Map();
  const groupLayoutRevisions = new Map();
  const observedCalls = [];
  const eventHandlers = new Map();
  async function request(route, method = 'GET', body) {
    const response = await fetch(route, {
      method,
      headers: { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || 'Synthetic bridge account request failed');
    return result;
  }
  const loggedOutDedicatedSlots = new Set();
  function capability(accountId) {
    const monitor = accountPurpose.get(accountId) === 'group-monitor';
    const collectorState = collectorStates.get(accountId) || 'not-started';
    return {
      state: 'available', code: 'COLLECTION_INDEPENDENT_SESSION',
      provider: 'native-independent-session', protocolVersion: 1,
      purpose: monitor ? 'group-monitor' : 'ordinary',
      backgroundCollection: true, automaticHistory: false, groupMonitoring: monitor,
      discoveryCoverage: monitor ? '' : 'rendered-list-only',
      automaticAi: false, foregroundFallback: false, manualVisibleImport: !monitor,
      collectorState,
      ...(options.get('synthetic-incremental') === 'true' && { visibleIncrementalCapture: incrementalStates.get(accountId) || { supported: !monitor && options.get('synthetic-qa') === 'customer', state: 'idle', revision: 0 } }),
      ...(monitor && {
        reauthenticationBlocked: loggedOutDedicatedSlots.has(accountId),
        groupDiscoveryReady: collectorState === 'running',
        groupDiscoveryGeneration: collectorState === 'running' ? `${collectorGenerations.get(accountId)}:0` : '',
        ...(window.__syntheticLegacyGroupVerification ? {} : { groupIdentityVerification: collectorState === 'running' }),
        groupDirectoryLayoutRevision: collectorState === 'running' ? groupLayoutRevisions.get(accountId) || 1 : undefined,
        adaptiveGroup: { version: 1, dom: collectorState === 'running' ? 'ready' : 'unknown', officialApi: 'unsupported',
          accessibility: 'dom-semantics-only', members: 'visible-authorized-only', receipts: 'unsupported' },
      }),
    };
  }
  function decorate(account) {
    accountPurpose.set(account.id, account.purpose);
    return { ...account, ...(qaOfflineReported && { status: '连接失败' }), collectionCapability: capability(account.id) };
  }
  window.__syntheticGroupGeneration = id => capability(id).groupDiscoveryGeneration;
  window.__syntheticNativeCalls = observedCalls;
  window.__syntheticUpdateCalls = [];
  window.__syntheticClipboard = [];
  window.__syntheticIncrementalPublish = (accountId, patch) => {
    const previous = capability(accountId).visibleIncrementalCapture;
    const value = { ...previous, ...patch, revision: previous.revision + 1 };
    incrementalStates.set(accountId, value);
    window.__syntheticNativeEmit('ws.status', { accountId, visibleIncrementalCapture: value });
    return value;
  };
  window.__syntheticNativeEmit = (event, payload) => {
    for (const handler of eventHandlers.get(event) || []) handler(payload);
  };
  window.__syntheticDedicatedSlotLoggedOut = accountId => {
    loggedOutDedicatedSlots.add(accountId);
    collectorStates.set(accountId, 'paused');
    window.__syntheticNativeEmit('ws.status', { accountId, collectorOnly: true, collectorState: 'paused',
      collectionCapability: { ...capability(accountId), reauthenticationBlocked: true } });
  };
  window.__syntheticReportGroupOcrUnavailable = accountId => {
    const current = capability(accountId);
    window.__syntheticNativeEmit('ws.status', { accountId, eventName: 'background-tick', collectorOnly: true, background: true,
      collectionCapability: { ...current, adaptiveGroup: { ...current.adaptiveGroup, ocr: 'unsupported' } } });
  };
  window.__syntheticGroupLayoutChanged = (accountId, revision) => {
    if (revision > (groupLayoutRevisions.get(accountId) || 0)) groupLayoutRevisions.set(accountId, revision);
    window.__syntheticNativeEmit('ws.status', { accountId, eventName: 'group-directory-layout-changed', collectorOnly: true, background: true,
      collectionCapability: { ...capability(accountId), groupDirectoryLayoutRevision: revision } });
  };
  window.zhikeDesktop = {
    async invoke(method, payload, options) {
      window.__syntheticUpdateCalls.push({ method, payload, options });
      return new Promise((resolve, reject) => {
        window.__syntheticFinishUpdate = errorCode => errorCode
          ? reject(Object.assign(new Error('Synthetic native update error'), { code: errorCode })) : resolve({ data: { opened: true } });
      });
    },
    on(event, handler) {
      const handlers = eventHandlers.get(event) || [];
      handlers.push(handler);
      eventHandlers.set(event, handlers);
    },
    onWsStatus(handler) { this.on('ws.status', handler); },
    onCustomer() {}, onError() {},
    async tools({ action, text }) {
      if (action !== 'copy') throw new Error('Unexpected synthetic tool action: ' + action);
      window.__syntheticClipboard.push(text);
      return { copied: true, length: text.length };
    },
    async wsAccounts({ action, account, accountId, purpose }) {
      if (action === 'list') {
        observedCalls.push({ action: 'list' });
        return {
          accounts: (await request('/api/ws/accounts')).accounts.map(decorate),
          sharedProfilePairing: { supported: false, code: 'WS_SHARED_PROFILE_IDENTITY_UNSUPPORTED' },
          ...(qaOfflineReported && { s5QaOffline: true }),
          ...(options.get('synthetic-qa') === 'customer' && { customerQaWorkspace: (await request('/api/health')).customerWorkspace === true }),
        };
      }
      if (action === 'create') return { account: decorate((await request('/api/ws/accounts', 'POST', account)).account) };
      if (action === 'set-purpose') {
        collectorStates.delete(accountId);
        return { account: decorate((await request('/api/ws/accounts/' + encodeURIComponent(accountId), 'PATCH', { purpose })).account) };
      }
      throw new Error('Unexpected synthetic account operation: ' + action);
    },
    async ws({ action, accountId, workspaceRoute, modulePurpose, presentation, expectedConversationKey }, options) {
      observedCalls.push({ action, accountId, workspaceRoute, modulePurpose, ...(presentation && { presentation }), ...(expectedConversationKey && { expectedConversationKey }), ...(options?.timeoutMs && { timeoutMs: options.timeoutMs }) });
      if ((qaOfflineReported || window.__syntheticBlockLiveQa) && ['open', 'open-collector', 'reload', 'reconnect', 'resume-collector'].includes(action)) {
        throw Object.assign(new Error('S5 QA 当前为离线验收模式。'), { code: 'S5_QA_LIVE_WS_DISABLED' });
      }
      if (action === 'probe' && window.__syntheticProbeFailure) throw new Error('合成 WS 连接检测失败');
      if (action === 'identify-visible-direct') {
        return { supported: true, accountId, conversationKey: window.__syntheticPresentedChatKey };
      }
      if (action === 'start-visible-incremental' || action === 'pause-visible-incremental') {
        const previous = capability(accountId).visibleIncrementalCapture;
        if (!previous?.supported) throw new Error('Visible incremental capture is unavailable');
        const running = action === 'start-visible-incremental';
        if (running && expectedConversationKey !== window.__syntheticPresentedChatKey) throw new Error('Visible identity changed');
        const value = { supported: true, state: running ? 'running' : 'paused', conversationKey: running ? expectedConversationKey : previous.conversationKey,
          revision: previous.revision + 1, queued: running, sessionId: running ? 'synthetic-session-' + (previous.revision + 1) : previous.sessionId, accepted: 0, reason: running ? '' : '已暂停当前私聊采集' };
        incrementalStates.set(accountId, value);
        if (window.__syntheticHoldIncremental === action) await new Promise(resolve => { window.__syntheticReleaseIncremental = resolve; });
        return { accountId, visibleIncrementalCapture: value };
      }
      if (action === 'capture-visible-messages') {
        if (!expectedConversationKey || expectedConversationKey !== window.__syntheticPresentedChatKey)
          throw new Error('前台聊天与本机选择的会话不同，未采集。');
        return { supported: true, queued: true, accountId, conversationKey: expectedConversationKey, packetId: window.__syntheticCapturePacketId || 'synthetic-visible-capture', count: 1 };
      }
      if (action === 'open-collector') collectorStates.set(accountId, 'login-visible');
      if (action === 'hide-collector' && collectorStates.get(accountId) === 'login-visible') collectorStates.set(accountId, 'paused');
      if (action === 'resume-collector') {
        collectorStates.set(accountId, 'running');
        collectorGenerations.set(accountId, (collectorGenerations.get(accountId) || 0) + 1);
      }
      if (action === 'verify-group-identities') {
        if (window.__syntheticGroupVerificationMode === 'legacy-failure') return { accountId, supported: false, reason: 'group-filter-unverified' };
        if (window.__syntheticGroupVerificationMode === 'render-failure') return { accountId, supported: false, reason: 'group-filter-unverified',
          filterFailure: { source: 'adapter', stage: 'switching-filter', code: 'render-not-attested', observation: 'groups-search-unconfirmed', elapsedMs: 7014, rawText: '诊断不得包含的合成群名和原文' } };
        if (window.__syntheticGroupVerificationMode === 'loading-filter-failure') return { accountId, supported: false, reason: 'group-filter-unverified',
          filterFailure: { source: 'adapter', stage: 'switching-filter', code: 'groups-list-still-loading', elapsedMs: 7100 } };
        if (window.__syntheticGroupVerificationMode === 'generic-filter-failure') return { accountId, supported: false, reason: 'group-filter-unverified',
          filterFailure: { source: 'adapter', stage: 'switching-filter', code: 'adapter-rejected', elapsedMs: 320 } };
        if (window.__syntheticGroupVerificationMode === 'search-failure') return { accountId, supported: false, reason: 'group-filter-unverified',
          filterFailure: { source: 'adapter', stage: 'probing-search', code: 'search-no-restored-results', elapsedMs: 1000, rawText: '不得输出的合成字段' } };
        const verified = window.__syntheticGroupVerificationMode === 'verified';
        const attempted = verified || window.__syntheticGroupVerificationMode === 'attempted-unverified';
        const groupConversations = verified ? ['12030101@g.us', '12030102@g.us'].map(groupJid => ({ groupJid, conversationType: 'group' })) : [];
        return { accountId, supported: true, collectionCapability: capability(accountId),
          groupConversations,
          groupDiscovery: { scanId: verified ? 'synthetic-verified-opened-group' : attempted ? 'synthetic-attempted-group' : 'synthetic-no-safe-group-entry',
            state: verified ? 'awaiting-commit' : 'complete', coverage: 'page-list-limit', verifiedGroupCount: groupConversations.length,
            verification: { visitedRows: groupConversations.length + Number(attempted), unconfirmedTypeRows: 2, unverifiedPaneRows: Number(attempted), limited: attempted,
              ...(attempted ? { reasons:{ actionUnconfirmed:0, paneUnconfirmed:0, identityMissing:1, identityConflict:0, evidenceUnstable:0,
                privatePreview:'敏感群名不应出现在复制报告' } } : {}) } } };
      }
      if (action === 'discover-group-filter' && window.__syntheticDiscoveryMode === 'unavailable') return {
        accountId, collectionCapability: capability(accountId), supported: false,
        reason: 'group-filter-unavailable', filterDiagnostic: 'group-control-unavailable',
      };
      if (action === 'discover-group-filter' && window.__syntheticDiscoveryMode === 'visible-only') return {
        accountId, supported: true, collectionCapability: capability(accountId),
        coverage: 'verified-visible-sidebar', filterDiagnostic: 'filter-bar-unverified',
        groupConversations: [{ groupJid: '12030101@g.us', groupName: '可见列表合成群', conversationType: 'group' }],
        groupDiscovery: { scanId: 'synthetic-visible-sidebar-scan', state: 'awaiting-commit',
          coverage: 'verified-visible-sidebar', verifiedGroupCount: 1, listReady: true, observedRows: 14, unidentifiedGroupRows: 2,
          adapter: { id: 'web-dom-visible-list', version: 1, locale: 'zh-hans', edition: 'business-observed',
            layout: 'pane-side', evidence: 'dom-owned-jid', confidence: 'bounded-observation' } },
      };
      if (action === 'discover-group-filter' && window.__syntheticDiscoveryMode === 'pending-recheck') return {
        accountId, supported: true, collectionCapability: capability(accountId), groupConversations: [],
        groupDiscovery: { scanId: 'synthetic-unresolved-recheck', state: 'complete', coverage: 'page-list-scanned', listReady: true,
          verifiedGroupCount: 0, hasUnidentifiedGroups: true, observedRows: 3, unidentifiedGroupRows: 2, zeroReason: 'group-id-unverified', rowIdentityIssue: 'unusable-field' },
        unverifiedGroupNames: ['重读仍待核实 <C>'],
      };
      if (action === 'discover-group-filter' && window.__syntheticDiscoveryMode === 'missing-row-structure') return {
        accountId, supported: true, collectionCapability: capability(accountId), groupConversations: [],
        groupDiscovery: { scanId: 'synthetic-missing-row-structure', state: 'complete', coverage: 'page-list-scanned', listReady: true,
          verifiedGroupCount: 0, hasUnidentifiedGroups: true, observedRows: 8, unidentifiedGroupRows: 8, zeroReason: 'group-id-unverified', rowIdentityIssue: 'missing-field',
          rowStructure: { sampledRows: 6, truncated: true, neutralPeerRows: 0, nestedPeerRows: 0, conflictingPeerRows: 0, outcome: 'no-peer-observed',
            groupName: '不得出现在报告的合成群名', groupJid: '12340000@g.us', accountId, rawText: '合成私聊原文', outerHTML: '<div>合成页面源码</div>' } },
      };
      if (action === 'discover-group-filter' && !window.__syntheticDiscoveryMode) return {
        accountId, ok: true, supported: true, collectionCapability: capability(accountId), groupConversations: [],
        groupDiscovery: { scanId: 'synthetic-official-filter', state: 'complete', coverage: 'page-list-scanned',
          listReady: true, verifiedGroupCount: 0, hasUnidentifiedGroups: true, observedRows: 2,
          unidentifiedGroupRows: 2, listRoot: 'pane-side', zeroReason: 'group-id-unverified', openedPane: 'missing-binding' },
        unverifiedGroupNames: ['可见测试群 <A>', '可见测试群 B'],
      };
      const zeroDiscovery = action === 'discover-group-filter' && window.__syntheticDiscoveryMode === 'zero';
      const groupConversations = action === 'discover-group-filter' && !zeroDiscovery
        ? [{ groupJid: '12030099@g.us', externalId: '12030099@g.us', conversationType: 'group', groupName: '浏览器合成群' }]
        : [];
      const connectionVerified = action === 'probe' && window.__syntheticProbeVerified === true;
      return { accountId, status: connectionVerified ? '已连接' : '未连接', ok: true, supported: true, connectionVerified, collectionCapability: capability(accountId), groupConversations,
        ...(action === 'discover-group-filter' && { groupDiscovery: zeroDiscovery ? {
          scanId: 'synthetic-browser-zero', state: 'complete', coverage: 'page-list-scanned', verifiedGroupCount: 0,
          hasUnidentifiedGroups: true, listReady: true, observedRows: 14, unidentifiedGroupRows: 2,
          listRoot: 'pane-side', zeroReason: 'group-id-unverified', openedPane: 'missing-binding',
        } : {
          scanId: 'synthetic-browser-scan', state: 'scanning', coverage: 'scan-started',
          verifiedGroupCount: groupConversations.length, hasUnidentifiedGroups: false, listReady: true,
        } }) };
    },
  };
  window.zhikeAI = { async status() { return { configured: false }; } };
}

function assertPresentation(call, route, workspacePage, accountId, modulePurpose) {
  assert.ok(call, 'The requested native action must be sent');
  const presentation = call.presentation;
  assert.equal(call.workspaceRoute, route);
  assert.equal(call.modulePurpose, modulePurpose);
  assert.equal(call.accountId, accountId);
  assert.ok(presentation, 'Visible presentation must use the current observer snapshot');
  assert.equal(presentation.type, 'zhike.ws.bounds');
  assert.equal(presentation.route, route);
  assert.equal(presentation.routeActive, true);
  assert.equal(presentation.routeVisible, true);
  assert.equal(presentation.workspacePage, workspacePage);
  assert.equal(presentation.accountId, accountId);
  assert.ok(presentation.documentId);
  assert.ok(Number.isInteger(presentation.sequence) && presentation.sequence > 0);
  assert.equal(presentation.bounds.hidden, false);
  assert.ok(presentation.bounds.width >= 40 && presentation.bounds.height >= 40);
  return presentation;
}

test('Cloud Chromium workflows persist synthetic CRM and dedicated WS settings', { timeout: 60000 }, async t => {
  const { chromium } = loadPlaywright();
  const port = await freePort();
  const origin = 'http://127.0.0.1:' + port;
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'zhike-cloud-browser-'));
  const token = randomBytes(32).toString('hex');
  const captureToken = randomBytes(32).toString('hex');
  const child = spawn(process.env.ZHIKE_TEST_NODE || process.execPath, ['server.mjs'], {
    cwd: app,
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      ...(process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {}),
      TZ: 'UTC',
      ZHIKE_DATA_DIR: path.join(temp, 'data'), ZHIKE_DESKTOP_APP: '1',
      ZHIKE_PORT: String(port), ZHIKE_API_TOKEN: token, ZHIKE_SHUTDOWN_TOKEN: token,
      ZHIKE_WS_CAPTURE_TOKEN: captureToken,
      ZHIKE_PARENT_PID: String(process.pid),
    },
  });
  const observation = observeSidecarStartup(child, { secrets: [token, captureToken] });
  const closed = new Promise(resolve => child.once('close', resolve));
  let browser;
  t.after(async () => {
    try {
      await browser?.close();
    } finally {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill();
        const exited = await Promise.race([closed.then(() => true), delay(3000, false, { ref: false })]);
        if (!exited) child.kill('SIGKILL');
      }
      await closed;
      await fs.rm(temp, { recursive: true, force: true });
    }
  });

  const api = async (route, { method = 'GET', body, native = false } = {}) => {
    const response = await fetch(origin + route, {
      method, body: body === undefined ? undefined : JSON.stringify(body),
      headers: { 'X-Zhike-Api-Token': token, 'Content-Type': 'application/json', ...(native && { 'X-Zhike-Capture-Token': captureToken }) },
      signal: AbortSignal.timeout(2000),
    });
    assert.ok(response.ok, `${method} ${route} returned ${response.status}`);
    return response.json();
  };
  await requestWithStartupDiagnostics(() => api('/api/health'), observation);
  const executablePath = process.env.ZHIKE_TEST_CHROMIUM || (process.platform === 'linux' ? '/usr/bin/chromium' : undefined);
  browser = await chromium.launch({
    executablePath, headless: true, args: ['--disable-background-networking', '--disable-component-update'],
  });
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN', serviceWorkers: 'block' });
  await context.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin !== origin) return route.abort();
    if (!url.pathname.startsWith('/api/')) return route.continue();
    return route.continue({ headers: { ...request.headers(), 'x-zhike-api-token': token } });
  });
  await context.addInitScript(installSyntheticBridge, origin);
  const hostSource = await fs.readFile(path.join(repo, 'desktop/src/Zhike.Desktop/Views/LegacyUiHostPage.xaml.cs'), 'utf8');
  const observerSource = hostSource.match(/BuildWsBoundsObserverScript\(\) => """([\s\S]*?)""";/)?.[1];
  assert.ok(observerSource, 'Run the shipped native bounds observer in Chromium');
  await context.addInitScript({ content: observerSource });
  const page = await context.newPage();
  const pageErrors = [];
  const directoryConfirmations = [];
  let approveDirectoryGrant = false;
  page.on('pageerror', error => pageErrors.push(error.message));
  page.on('dialog', dialog => {
    if (!dialog.message().includes('个已核实群组的监测')) return dialog.accept();
    directoryConfirmations.push(dialog.message());
    return approveDirectoryGrant ? dialog.accept() : dialog.dismiss();
  });
  page.setDefaultTimeout(7000);
  await page.goto(origin + '/');

  const workspace = page.locator('#viewContainer');
  const modal = page.locator('#modal');
  const toastRegion = page.locator('#toastRegion');
  const customers = page.locator('#mainNav').getByRole('button', { name: /^客户中心/ });
  await customers.click();
  await workspace.getByRole('heading', { name: '客户中心', exact: true }).waitFor();
  await workspace.getByRole('button', { name: '新增客户', exact: true }).click();
  await modal.getByPlaceholder('姓名', { exact: true }).fill('浏览器合成客户');
  await modal.getByPlaceholder('原始号码', { exact: true }).fill('9876543401');
  await modal.getByRole('button', { name: '保存客户', exact: true }).click();
  await toastRegion.getByText('客户已保存到本机', { exact: true }).waitFor();
  await workspace.getByRole('row').filter({ hasText: '浏览器合成客户' }).waitFor();

  await workspace.getByRole('button', { name: '新增客户', exact: true }).click();
  await modal.getByPlaceholder('姓名', { exact: true }).fill('重复号码样本');
  await modal.getByPlaceholder('原始号码', { exact: true }).fill('+91 9876543401');
  await modal.getByRole('button', { name: '保存客户', exact: true }).click();
  await toastRegion.getByText(/号码已存在/).waitFor();
  assert.deepEqual((await api('/api/state')).customers.map(row => row.name), ['浏览器合成客户']);

  await page.reload();
  await customers.click();
  await workspace.getByRole('row').filter({ hasText: '浏览器合成客户' }).waitFor();
  assert.equal(await workspace.getByRole('row').filter({ hasText: '浏览器合成客户' }).count(), 1);
  t.diagnostic('CRM form save, alternate-format duplicate rejection, and reload persistence passed');
  await workspace.getByRole('button', { name: '新增客户', exact: true }).click();
  await modal.getByPlaceholder('姓名', { exact: true }).fill('第二位合成客户');
  await modal.getByPlaceholder('原始号码', { exact: true }).fill('9876543402');
  await modal.getByRole('button', { name: '保存客户', exact: true }).click();
  await toastRegion.getByText('客户已保存到本机', { exact: true }).waitFor();
  const crmCustomers = (await api('/api/state')).customers;
  const firstCustomer = crmCustomers.find(customer => customer.name === '浏览器合成客户');
  const secondCustomer = crmCustomers.find(customer => customer.name === '第二位合成客户');
  assert.ok(firstCustomer?.id && secondCustomer?.id);

  const ordinaryEntry = page.locator('#mainNav').getByRole('button', { name: 'WS 工作台', exact: true });
  const monitorEntry = page.locator('#mainNav').getByRole('button', { name: '专用 WS', exact: true });
  const nativeCalls = () => page.evaluate(() => window.__syntheticNativeCalls);
  const wsNav = page.locator('.ws-workspace-nav');
  const root = page.locator('.ws-workbench-page');
  const returnToCrm = () => wsNav.getByRole('button', { name: '返回知客', exact: true }).click();
  assert.deepEqual(await nativeCalls(), [], 'Neither WS workspace starts on a CRM page');
  assert.equal(await page.locator('#mainNav [data-view="groups"]').count(), 1, 'CRM group management keeps its existing entry');
  assert.equal(await page.locator('#mainNav [data-view="ws-workbench"] + [data-view="ws-group-workbench"]').count(), 1);
  await ordinaryEntry.click();
  await wsNav.getByRole('button', { name: /^账号管理/ }).click();
  const accountSettings = workspace.locator('[data-ws-workspace-page=accounts]');
  const pairingStatus = accountSettings.locator('[data-ws-shared-profile-pairing="unsupported"]');
  await pairingStatus.getByText(/同账号登录复用暂不可用/).waitFor();
  await accountSettings.getByText('当前用途：普通', { exact: true }).waitFor();
  assert.equal(await root.getAttribute('data-ws-module'), 'ordinary');
  assert.equal(await root.getAttribute('data-ws-workspace-route'), 'ws-workbench');
  assert.equal(await page.locator('html').getAttribute('data-view'), 'ws-workbench');
  assert.equal(await wsNav.locator('[data-ws-workspace-view="group-monitor"]').count(), 0);
  assert.equal(await wsNav.locator('[data-ws-workspace-view="groups"], [data-ws-workspace-view="members"]').count(), 0);
  assert.equal(await workspace.locator('[data-ws-action^="group-monitor-"]').count(), 0);
  assert.ok(!(await nativeCalls()).some(call => call.workspaceRoute === 'ws-group-workbench'));
  assert.equal(await wsNav.locator('[data-ws-customer-master]').count(), 0);
  const ordinaryAccount = await root.getAttribute('data-ws-account-id');
  await workspace.locator('[data-ws-workspace-page="accounts"][aria-busy="false"]').waitFor();
  const settingsEntry = wsNav.getByRole('button', { name: /^工具与设置/ });
  await settingsEntry.evaluate(button => button.addEventListener('pointerdown', event => {
    if (!event.isTrusted) return;
    document.querySelector('[data-ws-workspace-page="accounts"] [data-ws-action="refresh-workspace-page"]').click();
    window.__settingsPressRetained = button.isConnected;
  }, { once: true }));
  await settingsEntry.click();
  assert.equal(await page.evaluate(() => window.__settingsPressRetained), true,
    'An account refresh during the settings button press must preserve its original input and automation owner');
  await workspace.getByText('WS 工作区设置', { exact: true }).waitFor();
  await wsNav.getByRole('button', { name: /^账号管理/ }).click();


  await returnToCrm();
  await monitorEntry.click();
  await workspace.getByText('尚未添加群组监测账号。', { exact: true }).waitFor();
  assert.equal(await root.getAttribute('data-ws-module'), 'group-monitor');
  assert.equal(await root.getAttribute('data-ws-workspace-route'), 'ws-group-workbench');
  assert.equal(await page.locator('html').getAttribute('data-view'), 'ws-group-workbench');
  assert.equal(await wsNav.locator('[data-ws-workspace-view="chat"]').count(), 0);
  assert.equal(await workspace.locator('#wsAssistPanel, [data-ws-action="capture-visible-messages"]').count(), 0);
  assert.equal(await root.getAttribute('data-ws-account-id'), '');
  await wsNav.getByRole('button', { name: /^账号管理/ }).click();
  await pairingStatus.getByText(/当前桌面无法验证同一 WhatsApp 登录身份/).waitFor();
  assert.equal(await accountSettings.getByRole('button', { name: /配对|复用登录|退出 WhatsApp/ }).count(), 0);
  await wsNav.getByRole('button', { name: /^群进出监测/ }).click();
  await workspace.getByRole('button', { name: '添加监测账号', exact: true }).click();
  const accountDialog = workspace.getByRole('dialog', { name: '添加 WS 账号', exact: true });
  await accountDialog.waitFor();
  const displayName = accountDialog.getByRole('textbox', { name: '本机显示名称', exact: true });
  const purpose = accountDialog.getByRole('combobox', { name: '账号用途', exact: true });
  assert.deepEqual({
    displayIds: await page.locator('#wsAccountDisplayName').count(),
    purposeIds: await page.locator('#wsAccountPurpose').count(),
    displayNames: await displayName.count(),
    purposeNames: await purpose.count(),
  }, { displayIds: 1, purposeIds: 1, displayNames: 1, purposeNames: 1 },
  'The account dialog must have unique field IDs and the visible labels as exact accessible names');
  assert.equal(await purpose.inputValue(), 'group-monitor');
  assert.ok(await purpose.isDisabled());
  await displayName.fill('浏览器合成监测账号');
  await accountDialog.getByRole('button', { name: '创建账号', exact: true }).click();
  await workspace.getByText('群组监测白名单', { exact: true }).waitFor();
  assert.match(await workspace.locator('[data-ws-group-read-receipt-capability="unsupported"]').textContent(),
    /当前无法采集平台已读回执/);
  const account = (await api('/api/ws/accounts')).accounts.find(row => row.displayName === '浏览器合成监测账号');
  assert.equal(account?.purpose, 'group-monitor');
  assert.equal(await root.getAttribute('data-ws-account-id'), account.id);
  assert.ok(!(await nativeCalls()).some(call => call.action === 'open' && call.accountId === account.id));
  const masterEntry = wsNav.getByRole('button', { name: /^客户主档案/ });
  const customerNavTarget = page.locator('#mainNav [data-view="customers"]');
  await customerNavTarget.evaluate(button => button.setAttribute('aria-disabled', 'true'));
  await masterEntry.click();
  await toastRegion.getByText('客户中心入口不可用，请检查导航设置或当前权限。', { exact: true }).waitFor();
  assert.equal(await root.getAttribute('data-ws-account-id'), account.id);
  await customerNavTarget.evaluate(button => button.removeAttribute('aria-disabled'));
  await masterEntry.click();
  await workspace.getByRole('heading', { name: '客户中心', exact: true }).waitFor();
  await workspace.getByRole('row').filter({ hasText: firstCustomer.name }).waitFor();
  await workspace.getByRole('row').filter({ hasText: secondCustomer.name }).waitFor();
  assert.deepEqual((await api('/api/state')).customers.map(row => row.id), crmCustomers.map(row => row.id));
  await monitorEntry.click();
  await workspace.getByText('群组监测白名单', { exact: true }).waitFor();
  assert.equal(await root.getAttribute('data-ws-account-id'), account.id);
  t.diagnostic('Dedicated customer master uses the existing CRM customer center and returns to the same account');


  await returnToCrm();
  await ordinaryEntry.click();
  await accountSettings.getByText('当前用途：普通', { exact: true }).waitFor();
  assert.equal(await root.getAttribute('data-ws-account-id'), ordinaryAccount);
  assert.equal(await accountSettings.getByText('浏览器合成监测账号', { exact: true }).count(), 0);
  await page.evaluate(() => {
    const send = window.zhikeDesktop.ws;
    window.zhikeDesktop.ws = async request => {
      const result = send(request);
      if (request.action !== 'open' || window.__finishOldChatOpen) return result;
      return new Promise(resolve => {
        window.__finishOldChatOpen = () => resolve({
          ok: false, accountId: request.accountId, error: '合成旧聊天打开错误',
        });
      });
    };
  });
  await wsNav.getByRole('button', { name: /^前台聊天/ }).click();
  await page.waitForFunction(accountId => window.__syntheticNativeCalls.some(call => call.action === 'open'
    && call.accountId === accountId && call.workspaceRoute === 'ws-workbench' && call.modulePurpose === 'ordinary'), ordinaryAccount);
  const firstOpen = (await nativeCalls()).find(call => call.action === 'open' && call.accountId === ordinaryAccount);
  const firstPresentation = assertPresentation(firstOpen, 'ws-workbench', 'chat', ordinaryAccount, 'ordinary');
  await wsNav.getByRole('button', { name: /^账号管理/ }).click();
  await wsNav.getByRole('button', { name: /^前台聊天/ }).click();
  try {
    await page.waitForFunction(accountId => window.__syntheticNativeCalls.filter(call => call.action === 'open' && call.accountId === accountId).length === 2, ordinaryAccount);
  } finally {
    await page.evaluate(async () => {
      window.__finishOldChatOpen();
      await new Promise(requestAnimationFrame);
    });
  }
  const restoredOpen = (await nativeCalls()).filter(call => call.action === 'open' && call.accountId === ordinaryAccount).at(-1);
  let lastPresentation = assertPresentation(restoredOpen, 'ws-workbench', 'chat', ordinaryAccount, 'ordinary');
  assert.ok(lastPresentation.sequence > firstPresentation.sequence, 'Returning to chat samples a fresh presentation');
  assert.equal(await workspace.getByText('合成旧聊天打开错误', { exact: true }).count(), 0);
  await wsNav.getByRole('button', { name: /^账号管理/ }).click();
  await wsNav.getByRole('button', { name: /^前台聊天/ }).click();
  assert.equal((await nativeCalls()).filter(call => call.action === 'open' && call.accountId === ordinaryAccount).length, 2,
    'A successful presentation remains available across subpage navigation');
  const toolbar = workspace.locator('.ws-login-toolbar');
  await toolbar.locator('[data-ws-action="open"]').evaluate(button => {
    button.dataset.wsAction = 'login';
    button.click();
  });
  const opens = (await nativeCalls()).filter(call => call.action === 'open' && call.accountId === ordinaryAccount);
  assert.equal(opens.length, 3, 'The legacy renderer login button issues the supported native open command');
  assert.ok(!(await nativeCalls()).some(call => call.action === 'login'));
  for (const action of ['reload', 'reconnect']) {
    await toolbar.locator(`[data-ws-action="${action}"]`).click();
    const call = (await nativeCalls()).find(call => call.action === action);
    const presentation = assertPresentation(call, 'ws-workbench', 'chat', ordinaryAccount, 'ordinary');
    assert.equal(presentation.documentId, lastPresentation.documentId);
    assert.ok(presentation.sequence > lastPresentation.sequence, 'Each display command samples the current document sequence');
    lastPresentation = presentation;
  }
  await toolbar.locator('[data-ws-action="probe"]').click();
  assert.ok((await nativeCalls()).some(call => call.action === 'probe' && !Object.hasOwn(call, 'presentation')));

  const captureKey = '12025550107@c.us';
  const captureChat = await api('/api/ws/conversations', { method: 'POST', body: {
    accountId: ordinaryAccount, externalId: captureKey, title: '合成可见采集会话', customerId: firstCustomer.id,
    bindingSource: 'manual', data: { conversationType: 'direct' },
  } });
  await page.evaluate(() => { window.__syntheticProbeVerified = true; });
  await toolbar.locator('[data-ws-action="probe"]').click();
  await wsNav.getByRole('button', { name: /^工具与设置/ }).click();
  await workspace.getByRole('button', { name: '打开本地工具', exact: true }).click();
  await workspace.getByText('当前会话：合成可见采集会话', { exact: true }).waitFor();
  const captureButton = workspace.getByRole('button', { name: '采集当前消息', exact: true });
  await page.evaluate(() => { window.__syntheticPresentedChatKey = '12025550108@c.us'; });
  await captureButton.click();
  await toastRegion.getByText('前台聊天与本机选择的会话不同，未采集。', { exact: true }).waitFor();
  await page.evaluate(key => { window.__syntheticPresentedChatKey = key; }, captureKey);
  await captureButton.click();
  await toastRegion.getByText(/1 条可见消息加入本机队列，等待写入/).waitFor();
  const captureMessages = `/api/ws/messages?accountId=${encodeURIComponent(ordinaryAccount)}&conversationId=${encodeURIComponent(captureChat.id)}`;
  assert.deepEqual((await api(captureMessages)).messages, [], 'A queue notice leaves SQLite unchanged');
  await api('/api/ws/messages/batch', { method: 'POST', body: { accountId: ordinaryAccount, conversationId: captureChat.id,
    messages: [{ externalId: 'synthetic-capture-row', direction: 'send', originalText: '合成可见原文' }],
  } });
  await page.evaluate(({ accountId, conversationKey }) => window.__syntheticNativeEmit('sync.updated', {
    accountId, conversationKey, packetId: 'synthetic-visible-capture', captureKind: 'direct-visible', accepted: 1, background: false,
  }), { accountId: ordinaryAccount, conversationKey: captureKey });
  await toastRegion.getByText('当前可见消息已写入本机。', { exact: true }).waitFor();
  await workspace.locator('.ws-message-row.send').getByText('合成可见原文', { exact: true }).waitFor();
  t.diagnostic('Ordinary visible-capture UI distinguishes rejected, queued, and persisted content');

  const otherChat = await api('/api/ws/conversations', { method: 'POST', body: {
    accountId: ordinaryAccount, externalId: '12025550109@c.us', title: '第二个合成会话', customerId: secondCustomer.id,
    bindingSource: 'manual', data: { conversationType: 'direct' },
  } });
  const tasksUrl = url => url.pathname === '/api/ws/followup-alerts' && url.searchParams.get('accountId') === ordinaryAccount;
  await page.route(tasksUrl, route => route.request().method() === 'GET'
    ? route.fulfill({ json: { alerts: [captureChat, otherChat].map(chat => ({
      id: `task-${chat.id}`, title: chat.title, customerId: chat.customerId, conversationId: chat.id, status: 'pending',
    })) } }) : route.fallback());
  await toolbar.locator('[data-ws-action="probe"]').click();
  const openFollowupChat = async chat => {
    await wsNav.getByRole('button', { name: /^任务中心/ }).click();
    await workspace.getByRole('row').filter({ hasText: chat.title }).getByRole('button', { name: '查看任务' }).click();
    await workspace.getByRole('button', { name: '查看会话', exact: true }).click();
    await wsNav.getByRole('button', { name: /^前台聊天/ }).click();
    await workspace.getByText(`当前会话：${chat.title}`, { exact: true }).waitFor();
  };

  await workspace.getByRole('tab', { name: '回复建议', exact: true }).click();
  const followupNote = workspace.getByPlaceholder('本次跟进结果', { exact: true });
  const followupButton = workspace.locator('[data-ws-action="save-followup"]');
  const followupRows = async () => (await api('/api/state')).followups.filter(row => row.wsConversationId === captureChat.id || row.wsConversationId === otherChat.id);
  const headersFor = route => ({ ...route.request().headers(), 'x-zhike-api-token': token });
  const snapshotUrl = origin + '/api/snapshot';
  await page.evaluate(() => {
    const host = window.__zhikeRegistryHost;
    const snapshot = host.snapshotBeforeWrite;
    window.__syntheticFollowupSnapshots = 0;
    window.__syntheticCustomerSnapshots = 0;
    host.snapshotBeforeWrite = async reason => {
      const result = await snapshot(reason);
      if (reason === 'WS 跟进保存前自动快照') window.__syntheticFollowupSnapshots += 1;
      if (reason === 'WS 客户保存前自动快照') window.__syntheticCustomerSnapshots += 1;
      return result;
    };
  });
  const holdSnapshot = async ({ fail = false } = {}) => {
    let release, captured;
    const held = new Promise(resolve => { release = resolve; });
    const started = new Promise(resolve => { captured = resolve; });
    await page.route(snapshotUrl, async route => {
      const response = await route.fetch({ headers: headersFor(route) });
      captured();
      await held;
      if (fail) await route.fulfill({ status: 500, json: { error: '合成快照失败' } });
      else await route.fulfill({ response });
    }, { times: 1 });
    return { release, started };
  };
  const oldSnapshot = await holdSnapshot();
  let nextSnapshot;
  try {
    await followupNote.fill('未确认的旧跟进');
    await followupButton.click();
    await oldSnapshot.started;
    await openFollowupChat(otherChat);
    assert.ok(await followupButton.isEnabled(), 'Changing customers cancels only the previous follow-up preparation');
    await openFollowupChat(captureChat);
    await followupNote.fill('新跟进的失败快照');
    nextSnapshot = await holdSnapshot({ fail: true });
    await followupButton.click();
    await nextSnapshot.started;
    oldSnapshot.release();
    await page.waitForFunction(() => window.__syntheticFollowupSnapshots === 1);
    assert.ok(await followupButton.isDisabled(), 'An old snapshot must not unlock the newer save for the same conversation');
    assert.deepEqual(await followupRows(), [], 'Returning to the original conversation must not revive the old write');
  } finally {
    oldSnapshot.release();
    nextSnapshot?.release();
  }
  await toastRegion.getByText(/创建写入前快照/).waitFor();
  assert.equal(await followupNote.inputValue(), '新跟进的失败快照');
  assert.ok(await followupButton.isEnabled());

  const committedNote = '合成跟进已提交';
  let releaseStateWrite, capturedStateWrite;
  const writeHeld = new Promise(resolve => { releaseStateWrite = resolve; });
  const writeStarted = new Promise(resolve => { capturedStateWrite = resolve; });
  const stateUrl = origin + '/api/state';
  const holdCommittedWrite = async route => {
    const request = route.request();
    const data = request.method() === 'PUT' ? request.postDataJSON() : null;
    if (!(data?.fields?.followups || data?.followups || []).some(row => row.note === committedNote)) {
      await route.continue({ headers: headersFor(route) });
      return;
    }
    await page.unroute(stateUrl, holdCommittedWrite);
    const response = await route.fetch({ headers: headersFor(route) });
    capturedStateWrite(response.ok());
    await writeHeld;
    await route.fulfill({ response });
  };
  await page.route(stateUrl, holdCommittedWrite);
  try {
    await followupNote.fill(committedNote);
    await followupButton.click();
    assert.equal(await writeStarted, true);
    assert.deepEqual((await followupRows()).map(row => [row.customerId, row.note]), [[firstCustomer.id, committedNote]]);
    await openFollowupChat(otherChat);
  } finally {
    releaseStateWrite();
  }
  await workspace.getByRole('button', { name: '保存跟进', exact: true }).waitFor();
  await followupNote.fill('另一客户的合成跟进');
  await followupButton.click();
  await toastRegion.getByText('跟进记录已保存', { exact: true }).waitFor();
  assert.deepEqual((await followupRows()).map(row => [row.customerId, row.wsConversationId, row.note]).sort(), [
    [firstCustomer.id, captureChat.id, committedNote], [secondCustomer.id, otherChat.id, '另一客户的合成跟进'],
  ].sort());
  t.diagnostic('Follow-up preparation drops a stale selection, retains a newer save lock, and preserves already committed CRM data after switching chats');

  // Seed previously authoritative group relationships without invoking a platform account or paid analysis.
  const fixtureDatabase = new DatabaseSync(path.join(temp, 'data', 'workspace.sqlite'));
  try {
    const addGroupMember = fixtureDatabase.prepare(`INSERT INTO customer_group_memberships
      (id,account_id,group_jid,customer_id,member_jid,member_phone,status,created_at,updated_at)
      VALUES(?,?,?,?,?,?,'在群',?,?)`);
    const now = new Date().toISOString();
    for (const customer of [firstCustomer, secondCustomer]) {
      addGroupMember.run(`synthetic-${customer.id}`, account.id, '12030999@g.us', customer.id,
        `91${customer.phone}@c.us`, customer.phone, now, now);
    }
  } finally { fixtureDatabase.close(); }
  for (const chat of [captureChat, otherChat]) {
    await api('/api/ws/conversations', { method: 'POST', body: {
      accountId: ordinaryAccount, externalId: chat.externalId,
      data: { historyLoaded: true, historyFingerprint: chat.id, lastMessageFingerprint: chat.id, directionVersion: 4 },
    } });
    assert.deepEqual(await api(`/api/ws/analysis-eligibility?accountId=${ordinaryAccount}&conversationId=${chat.id}`), {
      eligible: true, customerId: chat.customerId, sourceFingerprint: chat.id,
    });
  }
  const profileName = workspace.getByPlaceholder('客户姓名', { exact: true });
  const profileInterest = workspace.getByPlaceholder('产品兴趣', { exact: true });
  const profileSave = workspace.locator('[data-ws-action="save-customer"]');
  const profileDraft = async (customer, interest) => {
    await profileName.fill(customer.name);
    await profileInterest.fill(interest);
  };
  const customerLinks = [];
  let secondaryOrdinaryAccount;
  const conversationUrl = url => url.pathname === '/api/ws/conversations';
  const recordCustomerLinks = route => {
    if (route.request().method() === 'POST') {
      const { id, accountId, customerId } = route.request().postDataJSON();
      customerLinks.push({ id, accountId, customerId });
    }
    return route.fallback();
  };
  await page.route(conversationUrl, recordCustomerLinks);
  await openFollowupChat(captureChat);
  await workspace.getByRole('tab', { name: '客户档案', exact: true }).click();
  const staleCustomerSnapshot = await holdSnapshot();
  let currentCustomerSnapshot;
  try {
    await profileDraft(firstCustomer, '已取消的旧客户草稿');
    await profileSave.click();
    await staleCustomerSnapshot.started;
    await openFollowupChat(otherChat);
    assert.ok(await profileSave.isEnabled(), 'An old customer save awaiting its snapshot must not block another customer');
    await wsNav.getByRole('button', { name: /^账号管理/ }).click();
    await accountSettings.locator('[data-ws-action="create-account"]').click();
    await displayName.fill('合成客户资料切换账号');
    await accountDialog.getByRole('button', { name: '创建账号', exact: true }).click();
    await toastRegion.getByText('已添加普通账号，请在前台聊天扫码。', { exact: true }).waitFor();
    secondaryOrdinaryAccount = (await api('/api/ws/accounts')).accounts.find(row => row.displayName === '合成客户资料切换账号')?.id;
    assert.ok(secondaryOrdinaryAccount);
    assert.equal(await root.getAttribute('data-ws-account-id'), secondaryOrdinaryAccount);
    await wsNav.getByRole('button', { name: /^账号管理/ }).click();
    await accountSettings.locator(`[data-ws-action="switch-account"][data-account-id="${ordinaryAccount}"]`).click();
    await page.waitForFunction(id => document.querySelector('.ws-workbench-page')?.dataset.wsAccountId === id, ordinaryAccount);
    await openFollowupChat(captureChat);
    await profileDraft(firstCustomer, '新客户草稿');
    currentCustomerSnapshot = await holdSnapshot({ fail: true });
    await profileSave.click();
    await currentCustomerSnapshot.started;
    staleCustomerSnapshot.release();
    await page.waitForFunction(() => window.__syntheticCustomerSnapshots === 1);
    assert.ok(await profileSave.isDisabled(), 'A completed old snapshot cannot unlock the newer customer save');
    assert.deepEqual(customerLinks, [], 'The canceled attempt must not rebind the old conversation');
  } finally {
    staleCustomerSnapshot.release();
    currentCustomerSnapshot?.release();
  }
  await toastRegion.getByText(/创建写入前快照/).waitFor();
  assert.equal(await profileInterest.inputValue(), '新客户草稿');
  assert.ok(await profileSave.isEnabled());
  await openFollowupChat(otherChat);
  await profileDraft(secondCustomer, '当前客户已确认的测试兴趣');
  await profileSave.click();
  await toastRegion.getByText('客户档案已更新并关联当前会话', { exact: true }).waitFor();
  const savedCustomers = (await api('/api/state')).customers;
  assert.equal(savedCustomers.find(row => row.id === firstCustomer.id).productInterest || '', '');
  assert.equal(savedCustomers.find(row => row.id === secondCustomer.id).productInterest, '当前客户已确认的测试兴趣');
  assert.deepEqual(customerLinks, [{ id: otherChat.id, accountId: ordinaryAccount, customerId: secondCustomer.id }]);
  await page.unroute(conversationUrl, recordCustomerLinks);
  await api(`/api/ws/accounts/${secondaryOrdinaryAccount}`, { method: 'DELETE' });
  t.diagnostic('Manual customer profile save rejects abandoned snapshots and writes only the eligible selected customer');

  await page.unroute(tasksUrl);
  // Keep the existing offline check anchored to the most recent conversation.
  await api('/api/ws/conversations', { method: 'POST', body: { accountId: ordinaryAccount, externalId: captureKey } });

  await returnToCrm();
  await monitorEntry.click();
  await workspace.getByText('群组监测白名单', { exact: true }).waitFor();
  assert.equal(await root.getAttribute('data-ws-account-id'), account.id);

  const whitelist = workspace.locator('.ws-group-exclusions');
  await page.waitForFunction(() => document.querySelector('[data-ws-action="group-exclusions-pick"]')?.disabled === false);
  const [chooser] = await Promise.all([
    page.waitForEvent('filechooser'),
    whitelist.getByRole('button', { name: '导入 CSV / Excel', exact: true }).click(),
  ]);
  let completeWhitelistRead;
  let notifyWhitelistRead;
  const holdWhitelistRead = new Promise(resolve => { completeWhitelistRead = resolve; });
  const whitelistReadStarted = new Promise(resolve => { notifyWhitelistRead = resolve; });
  const whitelistUrl = url => url.pathname === '/api/ws/group-exclusions';
  const holdRefresh = async route => {
    if (route.request().method() === 'GET') {
      notifyWhitelistRead();
      await holdWhitelistRead;
    }
    await route.fallback();
  };
  await page.route(whitelistUrl, holdRefresh);
  try {
    await whitelist.getByRole('button', { name: '刷新', exact: true }).click();
    await whitelistReadStarted;
    await chooser.setFiles({
      name: 'synthetic-whitelist.csv', mimeType: 'text/csv',
      buffer: Buffer.from('姓名,备注,手机号\r\n浏览器合成联系人,"含逗号,备注",+91 9876543402\r\n重复样本,,9876543402\r\n无效样本,,invalid\r\n'),
    });
  } finally {
    completeWhitelistRead();
  }
  await whitelist.getByText('新增 1 · 重复 1 · 无效 1', { exact: true }).waitFor();
  await page.unroute(whitelistUrl, holdRefresh);
  assert.deepEqual((await api('/api/ws/group-exclusions')).entries, [], 'Preview must not save rows');
  await whitelist.getByRole('button', { name: '确认导入', exact: true }).click();
  const imported = whitelist.getByRole('row').filter({ hasText: '浏览器合成联系人' });
  await imported.getByText('含逗号,备注', { exact: true }).waitFor();
  assert.deepEqual((await api('/api/ws/group-exclusions')).entries.map(row => row.phone), ['9876543402']);

  await page.reload();
  await monitorEntry.click();
  await imported.waitFor();
  assert.equal(await root.getAttribute('data-ws-account-id'), account.id);
  assert.ok(!(await nativeCalls()).some(call => call.workspaceRoute === 'ws-workbench'), 'Dedicated startup leaves ordinary WS dormant');
  await imported.getByRole('button', { name: '移除', exact: true }).click();
  await imported.waitFor({ state: 'detached' });
  assert.deepEqual((await api('/api/ws/group-exclusions')).entries, []);
  t.diagnostic('Monitor role, actual CSV preview and quoted-field parsing, confirmation, reload, and removal passed');

  await workspace.getByRole('button', { name: '扫码登录监测账号', exact: true }).click();
  await workspace.locator('[data-ws-monitor-browser]').waitFor();
  const monitorOpen = (await nativeCalls()).find(call => call.action === 'open-collector');
  const monitorPresentation = assertPresentation(monitorOpen, 'ws-group-workbench', 'group-monitor', account.id, 'group-monitor');
  assert.notEqual(monitorPresentation.documentId, lastPresentation.documentId, 'Reloaded renderer documents carry distinct presentation identities');
  await returnToCrm();
  assert.ok(!(await nativeCalls()).some(call => call.action === 'resume-collector'), 'Leaving a QR page does not start collection');
  await monitorEntry.click();
  await workspace.getByRole('button', { name: '扫码登录监测账号', exact: true }).click();
  await workspace.getByRole('button', { name: '收起登录页', exact: true }).click();
  await workspace.locator('[data-ws-monitor-browser]').waitFor({ state: 'detached' });
  const discover = workspace.locator('[data-ws-action="group-monitor-discover"]');
  assert.ok(await discover.isDisabled(), 'Hiding the QR page keeps the collector paused');
  assert.ok(!(await nativeCalls()).some(call => call.action === 'resume-collector'), 'Hiding and starting the collector are separate actions');
  assert.ok(!(await nativeCalls()).some(call => call.action === 'discover-group-filter'), 'Nothing reads groups before explicit collection authorization');
  await workspace.getByRole('button', { name: '开始／继续采集会话', exact: true }).click();
  const discoveryStatus = workspace.locator('[data-ws-group-discovery]');
  await workspace.getByText('可见测试群 <A>', { exact: true }).waitFor();
  await workspace.getByText('可见测试群 B', { exact: true }).waitFor();
  assert.equal(await workspace.getByRole('combobox', { name: '从当前 WS 群组选择' }).locator('option').filter({ hasText: '可见测试群' }).count(), 0);
  assert.deepEqual((await api('/api/ws/group-monitors/profiles?accountId=' + account.id)).profiles, []);
  const automaticReadCalls = (await nativeCalls()).filter(call => call.action === 'discover-group-filter');
  assert.equal(automaticReadCalls.length, 1);
  assert.equal(automaticReadCalls[0].accountId, account.id);
  assert.equal(automaticReadCalls[0].modulePurpose, 'group-monitor');
  assert.ok(!(await nativeCalls()).some(call => call.action === 'verify-group-identities'), 'Automatic discovery only reads the list');
  assert.equal(await workspace.getByRole('button', { name: '读取 WhatsApp 群组列表', exact: true }).count(), 0);
  const callsBeforeReturn = (await nativeCalls()).length;
  await returnToCrm();
  await monitorEntry.click();
  await page.waitForFunction(({ accountId, start }) => window.__syntheticNativeCalls.slice(start).some(call => call.action === 'status' && call.accountId === accountId), { accountId: account.id, start: callsBeforeReturn });
  await workspace.getByText('可见测试群 <A>', { exact: true }).waitFor();
  assert.equal((await nativeCalls()).slice(callsBeforeReturn).filter(call => ['discover-group-filter', 'open-collector', 'resume-collector'].includes(call.action)).length, 0);

  const openPending = workspace.getByRole('button', { name: '前往群组管理核实', exact: true });
  await wsNav.getByRole('button', { name: /^群组管理/ }).click();
  assert.deepEqual((await api('/api/ws/accounts/' + account.id + '/groups?status=active&limit=1000')).groups, []);
  const priorVisits = (await nativeCalls()).filter(call => call.action === 'verify-group-identities').length;
  await workspace.getByRole('button', { name: '从 WhatsApp 核实群组', exact: true }).click();
  assert.equal((await nativeCalls()).filter(call => call.action === 'verify-group-identities').length, priorVisits,
    'Opening live verification with an empty catalog leaves the explicit visit action to the user');
  const identityFilter = workspace.getByLabel('核验状态');
  assert.equal(await identityFilter.inputValue(), 'unverified');
  const pending = workspace.getByRole('region', { name: '待核实群组', exact: true });
  const pendingNames = pending.getByRole('region', { name: '临时待核实群名', exact: true });
  await pendingNames.getByText('可见测试群 <A>', { exact: true }).waitFor();
  await pendingNames.getByText('可见测试群 B', { exact: true }).waitFor();
  await workspace.getByText('本机暂无已保存的待核实记录。', { exact: true }).waitFor();
  assert.equal(await pending.getByRole('checkbox').count(), 0, 'Names supply no selectable group identities');
  assert.equal(await workspace.getByRole('button', { name: '启用所选已核实群组', exact: true }).count(), 0);
  const recheck = pending.getByRole('button', { name: '批量重新核实', exact: true });
  const beforeRead = (await nativeCalls()).length;
  await page.evaluate(accountId => {
    window.__syntheticDiscoveryMode = 'pending-recheck';
    window.__syntheticGroupLayoutChanged(accountId, 2);
  }, account.id);
  await pending.getByText(/只读列表未取得稳定群组标识.*单屏最多观察到 3 行聊天/).waitFor();
  await pending.getByText(/有群组行带有身份字段，但其内容不足以核实群标识/).waitFor();
  await pendingNames.getByText('重读仍待核实 <C>', { exact: true }).waitFor();
  assert.equal(await pendingNames.getByText('可见测试群 B', { exact: true }).count(), 0);
  const backgroundCalls = (await nativeCalls()).slice(beforeRead);
  assert.deepEqual(backgroundCalls.filter(call => call.action === 'discover-group-filter').map(call => call.accountId), [account.id]);
  assert.ok(!backgroundCalls.some(call => ['verify-group-identities', 'open', 'open-collector', 'resume-collector'].includes(call.action)));
  const structure = workspace.locator('[data-ws-group-row-structure] details');
  assert.equal(await structure.count(), 0, 'An older result without a sample has no report');
  await page.evaluate(accountId => {
    window.__syntheticDiscoveryMode = 'missing-row-structure';
    window.__syntheticGroupLayoutChanged(accountId, 3);
  }, account.id);
  await pending.getByText(/只读列表未取得稳定群组标识.*可见群组行缺少可读取的身份字段.*可点击“批量重新核实”/).waitFor();
  await structure.getByText('群组结构报告', { exact: true }).click();
  await structure.getByText('样本中未发现可读取的身份字段', { exact: true }).waitFor();
  const expectedReport = ['WhatsApp 群组结构报告', '抽样行数 · 6', '行级身份字段 · 0', '嵌套身份字段 · 0', '字段冲突 · 0', '抽样范围 · 达到抽样上限', '结果 · 样本中未发现可读取的身份字段'].join('\n');
  assert.doesNotMatch(await structure.innerText(), /不得出现在报告|12340000@g.us|合成私聊原文|合成页面源码/);
  const beforeCopyCalls = (await nativeCalls()).length;
  await structure.getByRole('button', { name: '复制结构报告', exact: true }).click();
  await toastRegion.getByText('结构报告已复制', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.__syntheticClipboard), [expectedReport]);
  assert.ok((await nativeCalls()).slice(beforeCopyCalls).every(call => ['status', 'resize'].includes(call.action)), 'Copy uses only the local clipboard tool');
  await page.evaluate(accountId => {
    window.__syntheticLegacyGroupVerification = true;
    window.__syntheticGroupLayoutChanged(accountId, 3);
  }, account.id);
  await pending.getByText(/当前桌面或采集会话未提供批量逐群核实/).waitFor();
  assert.ok(await recheck.isDisabled(), 'An older bridge cannot run the active verification command');
  await page.evaluate(accountId => {
    window.__syntheticLegacyGroupVerification = false;
    window.__syntheticGroupLayoutChanged(accountId, 3);
  }, account.id);
  await pending.getByText(/可能改变已读状态。核实不会启用成员监测/).waitFor();
  await pending.getByText(/核实成功后，专用后台可停留在 WhatsApp 群组列表/).waitFor();
  await identityFilter.selectOption('all');
  await wsNav.getByRole('button', { name: /^群进出监测/ }).click();
  await structure.waitFor({ state: 'detached' });
  t.diagnostic('A zero-identity structural report displays and copies only allowlisted counts and reasons, and clears on navigation');
  await openPending.click();
  await page.evaluate(() => { window.__syntheticGroupVerificationMode = 'legacy-failure'; });
  await recheck.click();
  await pending.getByText(/本次未取得能确认 WhatsApp 群组列表或群聊归属的证据/).waitFor();
  const verificationResult = pending.locator('[data-ws-group-verification-result]');
  const resultFor = label => verificationResult.locator('dl > div').filter({ has: page.getByText(label, { exact: true }) }).locator('dd');
  assert.equal(await resultFor('访问候选群聊').textContent(), '未返回访问结果');
  assert.equal(await resultFor('本机目录').textContent(), '未确认本次保存');
  assert.doesNotMatch(await pending.innerText(), /本机没有群组|没有可查看的临时群名/);
  await page.evaluate(() => { window.__syntheticGroupVerificationMode = 'render-failure'; });
  await recheck.click();
  await discoveryStatus.filter({ hasText: '无法确认当前可见内容仍来自同一群组列表。' }).waitFor();
  assert.doesNotMatch(await discoveryStatus.innerText(), /加载稳定后|再点一次/, 'A list ownership failure has no evidence that waiting and retrying would resolve it');
  assert.equal(await resultFor('访问候选群聊').textContent(), '尚未尝试');
  assert.equal(await resultFor('本机目录').textContent(), '本次无新增');
  await structure.getByText('本次核实诊断', { exact: true }).click();
  await structure.getByText('确认 WhatsApp 群组列表', { exact: true }).waitFor();
  assert.doesNotMatch(await structure.innerText(), /render-not-attested|诊断不得包含的合成群名和原文/);
  await structure.getByRole('button', { name: '复制核实诊断', exact: true }).click();
  await toastRegion.getByText('核实诊断已复制', { exact: true }).waitFor();
  const verificationReport = ['WhatsApp 群组核实诊断', '核实阶段 · 确认 WhatsApp 群组列表', '停止原因 · 无法确认当前可见内容仍来自同一群组列表。', '结束时的页面状态 · 群组筛选可见，未读到可确认的群组搜索提示。', '耗时 · 7014 毫秒'].join('\n');
  assert.equal(await page.evaluate(() => window.__syntheticClipboard.at(-1)), verificationReport);
  await page.evaluate(() => { window.__syntheticGroupVerificationMode = 'generic-filter-failure'; });
  await recheck.click();
  await discoveryStatus.filter({ hasText: /本次未取得能确认 WhatsApp 群组列表或群聊归属的证据/ }).waitFor();
  assert.equal(await resultFor('访问候选群聊').textContent(), '未返回访问结果', 'An untyped rejection cannot convert the most recent poll stage into a zero count');
  assert.equal(await resultFor('本机目录').textContent(), '未确认本次保存');
  await page.evaluate(() => { window.__syntheticGroupVerificationMode = 'loading-filter-failure'; });
  await recheck.click();
  await discoveryStatus.filter({ hasText: /已确认 WhatsApp 群组筛选，等待结束时聊天列表仍显示加载中.*加载稳定后.*批量重新核实/ }).waitFor();
  assert.equal(await resultFor('访问候选群聊').textContent(), '尚未尝试');
  assert.equal(await resultFor('本机目录').textContent(), '本次无新增');
  await page.evaluate(() => { window.__syntheticGroupVerificationMode = ''; });
  const beforeVerification = (await nativeCalls()).length;
  await recheck.click();
  await pending.getByText(/本次未找到可安全打开的群聊.*页面未变化时，无需重复核实/).waitFor();
  assert.equal(await structure.getByText('群组结构报告', { exact: true }).count(), 0);
  await structure.getByText('本次核实诊断', { exact: true }).click();
  await structure.getByRole('button', { name: '复制核实诊断', exact: true }).click();
  const emptyVisitReport = () => page.evaluate(() => window.__syntheticClipboard.at(-1));
  assert.equal(await emptyVisitReport(), ['WhatsApp 群组核实诊断', '群组列表 · 已确认', '已尝试核实的候选行 · 0',
    '群类型未确认而跳过的行 · 2', '尝试后仍无可信标识的行 · 0', '已核实群组 · 0', '候选覆盖 · 已检查本次可访问的候选'].join('\n'));
  const verificationCalls = (await nativeCalls()).slice(beforeVerification);
  assert.deepEqual(verificationCalls.filter(call => call.action === 'verify-group-identities'), [{
    action: 'verify-group-identities', accountId: account.id, workspaceRoute: 'ws-group-workbench', modulePurpose: 'group-monitor', timeoutMs: 60000,
  }]);
  assert.equal(await resultFor('访问候选群聊').textContent(), '尚未尝试');
  assert.ok(!verificationCalls.some(call => ['discover-group-filter', 'open', 'open-collector', 'resume-collector'].includes(call.action)));
  await page.evaluate(() => { window.__syntheticGroupVerificationMode = 'attempted-unverified'; });
  await recheck.click();
  await pending.getByText(/本次已尝试核实 1 个候选群聊。本次未取得稳定群组标识/).waitFor();
  await pending.getByText(/本次仅覆盖部分候选.*继续检查后面的候选群聊/).waitFor();
  await discoveryStatus.filter({ hasText: '最常见的情况是已选中候选行且聊天标题相符，缺少可信标识证据（1 行）' }).waitFor();
  assert.match(await discoveryStatus.innerText(), /已检查的行可等页面变化后再核实/);
  assert.doesNotMatch(await pending.innerText(), /无需重复核实/);
  assert.equal(await resultFor('访问候选群聊').textContent(), '已尝试核实 1 个候选群聊');
  assert.equal(await resultFor('群组标识').textContent(), '未取得确认');
  if (!await structure.evaluate(node => node.open)) await structure.getByText('本次核实诊断', { exact: true }).click();
  await structure.getByRole('button', { name: '复制核实诊断', exact: true }).click();
  assert.equal(await emptyVisitReport(), ['WhatsApp 群组核实诊断', '群组列表 · 已确认', '已尝试核实的候选行 · 1',
    '群类型未确认而跳过的行 · 2', '尝试后仍无可信标识的行 · 1', '已核实群组 · 0', '已选中候选行且聊天标题相符，缺少可信标识证据 · 1', '候选覆盖 · 达到本次检查上限'].join('\n'));
  assert.doesNotMatch(await pending.innerText(), /本次打开了|已打开 1 个|个打开的群聊/);
  // A layout notification after explicit visits can queue a new read-only
  // scan. It may refresh the directory but must not replace the visit result.
  await page.evaluate(accountId => {
    const send = window.zhikeDesktop.ws;
    window.zhikeDesktop.ws = async (request, options) => {
      const result = await send(request, options);
      if (request.action !== 'discover-group-filter' || window.__syntheticReleasePostVerificationRead) return result;
      await new Promise(resolve => { window.__syntheticReleasePostVerificationRead = resolve; });
      return { ...result, unverifiedGroupNames: ['合成自动读到的群名和预览'] };
    };
    window.__syntheticGroupLayoutChanged(accountId, 4);
  }, account.id);
  try {
    await page.waitForFunction(() => typeof window.__syntheticReleasePostVerificationRead === 'function');
    assert.equal(await resultFor('访问候选群聊').count(), 1, 'An automatic read in flight must keep the explicit visit result visible');
  } finally {
    await page.evaluate(() => window.__syntheticReleasePostVerificationRead?.());
  }
  await recheck.waitFor();
  assert.equal(await resultFor('访问候选群聊').textContent(), '已尝试核实 1 个候选群聊');
  assert.equal(await structure.getByText('群组结构报告', { exact: true }).count(), 0, 'The automatic read does not supply a structure report for the explicit result');
  assert.equal(await structure.getByText('本次核实诊断', { exact: true }).count(), 1);
  assert.doesNotMatch(await pending.innerText(), /合成自动读到的群名和预览|只读列表未取得稳定群组标识/);
  assert.deepEqual((await api(`/api/ws/accounts/${encodeURIComponent(account.id)}/groups`)).groups, []);
  assert.deepEqual((await api('/api/ws/group-monitors/profiles?accountId=' + account.id)).profiles, []);
  t.diagnostic('Only an explicit pending-directory click requests bounded group visits; no safe entry produces no group or monitor writes');
  await identityFilter.selectOption('all');
  await wsNav.getByRole('button', { name: /^群进出监测/ }).click();

  await page.evaluate(() => { window.__syntheticDiscoveryMode = 'unavailable'; });
  await discover.click();
  await discoveryStatus.getByText(/已找到筛选栏，无法定位可读取的群组入口/).waitFor();
  await workspace.locator('[data-ws-group-catalog-status]').getByText(/^本机目录已读取/).waitFor();
  assert.doesNotMatch(await discoveryStatus.textContent(), /0 个群组|未识别到群组/);
  await wsNav.getByRole('button', { name: /^群组管理/ }).click();
  await workspace.getByText(/本机暂无已保存的群组/).waitFor();
  const directorySync = workspace.getByRole('button', { name: '手动同步群组', exact: true });
  const readCount = async () => (await nativeCalls()).filter(call => call.action === 'discover-group-filter' && call.accountId === account.id).length;
  const beforeDirectorySync = await readCount();
  await directorySync.click();
  await directorySync.waitFor();
  assert.equal(await readCount(), beforeDirectorySync + 1, 'Manual directory sync uses the existing dedicated native command');
  await page.evaluate(accountId => window.__syntheticGroupLayoutChanged(accountId, 5), account.id);
  await page.waitForFunction(({ accountId, count }) => window.__syntheticNativeCalls.filter(call => call.action === 'discover-group-filter' && call.accountId === accountId).length === count,
    { accountId: account.id, count: beforeDirectorySync + 2 });
  await directorySync.waitFor();
  await page.evaluate(accountId => window.__syntheticGroupLayoutChanged(accountId, 5), account.id);
  await page.evaluate(accountId => window.__syntheticGroupLayoutChanged(accountId, 1), account.id);
  assert.equal(await readCount(), beforeDirectorySync + 2, 'Repeated and stale layout signals cannot repeat the full scan');
  await wsNav.getByRole('button', { name: /^群进出监测/ }).click();
  await discoveryStatus.getByText(/已找到筛选栏，无法定位可读取的群组入口/).waitFor();
  t.diagnostic('A filter refusal keeps its scoped diagnostic and remains distinct from the empty local catalog');

  // Hold a silent account-scoped catalog read while the operator clicks.
  // The scan is independent of local reads, and its result must be actionable
  // even if the current WhatsApp view supplies no verified group identity.
  const catalogUrl = url => url.origin === origin && url.pathname === '/api/ws/accounts/' + account.id + '/groups';
  let releaseCatalog, notifyCatalog;
  const heldCatalog = new Promise(resolve => { releaseCatalog = resolve; });
  const catalogStarted = new Promise(resolve => { notifyCatalog = resolve; });
  await page.route(catalogUrl, async route => {
    notifyCatalog();
    await heldCatalog;
    await route.continue({ headers: { ...route.request().headers(), 'x-zhike-api-token': token } });
  }, { times: 1 });
  try {
    await page.evaluate(accountId => {
      window.__syntheticDiscoveryMode = 'zero';
      window.__syntheticNativeEmit('sync.updated', {
        accountId, scanId: 'synthetic-older-catalog', modulePurpose: 'group-monitor', captureKind: 'group-catalog', complete: true,
      });
    }, account.id);
    await catalogStarted;
    await discover.click();
    await discoveryStatus.getByText(/群组标识尚未核实.*单屏最多观察到 14 行聊天.*标识未核实的疑似群聊单屏最多 2 行.*已打开的聊天页面没有提供可核实的群组标识/).waitFor();
    assert.ok(await discover.isEnabled(), 'No verified group still exits discovery, even while local catalog loading is held');
  } finally {
    releaseCatalog();
    await page.evaluate(() => { window.__syntheticDiscoveryMode = 'verified'; });
  }
  const beforePendingScan = (await nativeCalls()).filter(call => call.action === 'discover-group-filter' && call.accountId === account.id).length;
  await discover.click();
  await discoveryStatus.getByText(/正在发现群组/).waitFor();
  const profiles = '/api/ws/group-monitors/profiles?accountId=' + encodeURIComponent(account.id);
  assert.deepEqual((await api(profiles)).profiles, [], 'Discovery must not bind a target');
  const picker = workspace.getByRole('combobox', { name: '从当前 WS 群组选择' });
  await picker.locator('option').filter({ hasText: '浏览器合成群' }).waitFor({ state: 'attached' });
  assert.ok(await discover.isDisabled(), 'An asynchronous scan remains in progress without a second click');

  const scanId = 'synthetic-browser-scan';
  const discoveryScope = { accountId: account.id, modulePurpose: 'group-monitor', kind: 'group-catalog', conversationKey: '', sessionId: 'synthetic-browser-catalog-session' };
  const postNative = (route, body) => api(route, { method: 'POST', native: true, body });
  const { authority } = await postNative('/api/ws/ingest/authority', { ...discoveryScope, action: 'acquire' });
  const beginCatalogScan = async scanId => (await postNative('/api/ws/ingest/scan', { ...authority, scanId })).scan;
  const commitCatalogScan = async (scan, coverage, groups) => {
    const adapterId = { 'page-list-scanned': 'web-dom-controls', 'verified-visible-sidebar': 'web-dom-visible-list',
      'rendered-list-only': 'web-dom-incremental-list', 'page-list-limit': 'web-dom-opened-group' }[coverage];
    const { receipt } = await postNative('/api/ws/ingest/batch', {
      ...scan, protocol: 'zhike.ws.ingest.batch.v2', packetId: `${scan.scanId}-packet`, chunkIndex: 0, chunkCount: 1, final: true,
      capturedAt: new Date().toISOString(), scope: 'background-collector', connectorId: 'desktop-webview2', messages: [], groupEvents: [],
      checkpoints: groups.map(([conversationKey, displayName, identityEvidence = 'owned-row-jid']) => ({ accountId: account.id, conversationKey, conversationType: 'group', displayName,
        coverage, adapterId, adapterVersion: 1, identityEvidence })),
    });
    assert.equal(receipt.scanId, scan.scanId);
    assert.equal(receipt.complete, true);
    await page.evaluate(({ accountId, scanId }) => window.__syntheticNativeEmit('sync.updated', {
      accountId, scanId, modulePurpose: 'group-monitor', captureKind: 'group-catalog', complete: true,
    }), { accountId: account.id, scanId: receipt.scanId });
  };
  const scan = await beginCatalogScan(scanId);
  await page.evaluate(({ accountId, scanId }) => window.__syntheticNativeEmit('ws.status', {
    accountId, eventName: 'group-discovery-progress',
    collectionCapability: { groupDiscoveryGeneration: window.__syntheticGroupGeneration(accountId) },
    liveGroupRows: [{ groupJid: '12030099@g.us', displayName: '浏览器合成群' },
      { groupJid: '12030100@g.us', displayName: '稍后提交的合成群' }],
    groupDiscovery: {
      scanId, state: 'awaiting-commit', coverage: 'page-list-scanned', verifiedGroupCount: 2, listReady: true,
    },
  }), { accountId: account.id, scanId });
  await discoveryStatus.getByText(/正在保存目录/).waitFor();
  assert.equal(await picker.locator('option[value="12030100@g.us"]').count(), 0, 'Later live rows wait for the matching scan receipt');
  await page.evaluate(({ accountId, scanId }) => window.__syntheticNativeEmit('ws.status', {
    accountId, eventName: 'group-discovery-progress', collectionCapability: { groupDiscoveryGeneration: '9999:9' },
    liveGroupRows: [{ groupJid: '12340000@g.us', displayName: '其他会话合成群' }],
    groupDiscovery: { scanId, state: 'awaiting-commit', coverage: 'page-list-scanned', verifiedGroupCount: 2 },
  }), { accountId: account.id, scanId });
  await commitCatalogScan(scan, 'page-list-scanned', [
    ['12030099@g.us', '浏览器合成群'],
    ['12030100@g.us', '稍后提交的合成群'],
  ]);
  await discoveryStatus.getByText(/可选 2 个群组/).waitFor();
  assert.equal((await nativeCalls()).filter(call => call.action === 'discover-group-filter' && call.accountId === account.id).length, beforePendingScan + 1);
  assert.ok(!(await nativeCalls()).some(call => call.action === 'discover-conversations' && call.accountId === account.id));
  assert.deepEqual((await api(profiles)).profiles, []);
  assert.equal(await picker.locator('option[value="12340000@g.us"]').count(), 0, 'Mismatched generation cannot contribute a group');
  await picker.selectOption({ label: '稍后提交的合成群' });
  assert.equal(await picker.inputValue(), '12030100@g.us', 'The catalog receipt exposes the later full-directory row');

  await page.evaluate(() => { window.__syntheticDiscoveryMode = 'visible-only'; });
  await discover.click();
  const partialScope = /本次仅核实当前可见聊天列表中的 1 个群组/;
  await discoveryStatus.getByText(partialScope).waitFor();
  assert.match(await discoveryStatus.textContent(), /无法核实 WhatsApp 的筛选栏.*正在保存到本机目录/);
  assert.deepEqual((await api(profiles)).profiles, []);
  const partialScan = await beginCatalogScan('synthetic-visible-sidebar-scan');
  await commitCatalogScan(partialScan, 'verified-visible-sidebar', [['12030101@g.us', '可见列表合成群']]);
  await discoveryStatus.getByText(/无法核实 WhatsApp 的筛选栏。可选 3 个群组/).waitFor();
  const partialStatus = await discoveryStatus.textContent();
  assert.match(partialStatus, partialScope);
  assert.match(partialStatus, /可选 3 个群组/);
  assert.doesNotMatch(partialStatus, /正在保存|本次仅核实当前可见聊天列表中的 3 个群组/);
  const { groups: savedGroups } = await api(`/api/ws/accounts/${encodeURIComponent(account.id)}/groups?status=active`);
  assert.deepEqual(savedGroups.map(group => group.groupJid).sort(), ['12030099@g.us', '12030100@g.us', '12030101@g.us']);
  assert.deepEqual((await api(profiles)).profiles, [], 'Neither catalog packet binds a monitor profile');
  await picker.selectOption({ label: '可见列表合成群' });
  assert.equal(await picker.inputValue(), '12030101@g.us');
  await wsNav.getByRole('button', { name: /^群组管理/ }).click();
  const evidence = workspace.locator('[data-ws-group-directory-sync]');
  await evidence.getByText('目录覆盖 · 部分覆盖', { exact: true }).waitFor();
  await evidence.getByText(/^最近同步 · \d{4}-\d{2}-\d{2}/).waitFor();
  await evidence.getByText(/单屏最多观察到 14 行聊天.*单屏最多 2 行待核实/).waitFor();
  await evidence.getByText('识别能力与来源', { exact: true }).click();
  await evidence.getByText(/观察到 Business 标记.*仅限本次观测范围/).waitFor();
  await identityFilter.selectOption('unverified');
  await page.evaluate(() => { window.__syntheticGroupVerificationMode = 'verified'; });
  await recheck.click();
  await pending.getByText('正在等待本机目录保存。', { exact: true }).waitFor();
  assert.equal(await resultFor('访问候选群聊').textContent(), '已尝试核实 3 个候选群聊');
  assert.equal(await resultFor('群组标识').textContent(), '已核实 2 个');
  assert.equal(await resultFor('本机目录').textContent(), '等待保存回执');
  assert.deepEqual((await api(profiles)).profiles, []);
  const verifiedScan = await beginCatalogScan('synthetic-verified-opened-group');
  await commitCatalogScan(verifiedScan, 'page-list-limit', [
    ['12030101@g.us', '12030101@g.us', 'opened-pane-message-quorum'],
    ['12030102@g.us', '12030102@g.us', 'opened-pane-message-quorum'],
  ]);
  await verificationResult.getByText('已收到保存回执', { exact: true }).waitFor();
  await pending.getByText(/本次仅覆盖部分候选.*继续检查后面的候选群聊/).waitFor();
  await pending.getByText(/标识已核实，WhatsApp 尚未提供可确认的群名/).waitFor();
  assert.deepEqual((await api(profiles)).profiles, []);
  const confirmed = (await api(`/api/ws/accounts/${encodeURIComponent(account.id)}/groups?status=active`)).groups.find(group => group.groupJid === '12030101@g.us');
  assert.equal(confirmed.identityEvidence, 'opened-pane-message-quorum');
  assert.equal(confirmed.completeness, 'partial');
  await workspace.getByLabel('核验状态').selectOption('verified');
  const namedLaterRow = workspace.getByRole('row').filter({ hasText: '12030102@g.us' });
  await namedLaterRow.getByText('群名待核实', { exact: true }).waitFor();
  await namedLaterRow.getByRole('button', { name: '查看', exact: true }).click();
  const namelessDetail = workspace.getByRole('complementary', { name: '群组详情' });
  await namelessDetail.getByText('WhatsApp 尚未提供可确认的群名', { exact: true }).waitFor();
  await namelessDetail.getByLabel('本机别名').fill('暂无官方群名的合成别名');
  await namelessDetail.getByRole('button', { name: '保存别名', exact: true }).click();
  await namedLaterRow.getByText('暂无官方群名的合成别名', { exact: true }).waitFor();
  const previousAliasInput = await namelessDetail.getByLabel('本机别名').elementHandle();
  assert.deepEqual((await api(profiles)).profiles, []);
  const groupJid = '12030101@g.us';
  const fallbackRow = workspace.getByRole('row').filter({ hasText: groupJid });
  const directoryDetail = workspace.getByRole('complementary', { name: '群组详情' });
  const alias = '回访别名 <测试>';
  const saveAlias = directoryDetail.getByRole('button', { name: '保存别名', exact: true });
  let releaseReading, reportReading;
  const readingHeld = new Promise(resolve => { releaseReading = resolve; });
  const readingCaptured = new Promise(resolve => { reportReading = resolve; });
  let releaseOldCatalog, reportOldCatalog, releaseNewCatalog, reportNewCatalog;
  const oldCatalogHeld = new Promise(resolve => { releaseOldCatalog = resolve; });
  const oldCatalogCaptured = new Promise(resolve => { reportOldCatalog = resolve; });
  const newCatalogHeld = new Promise(resolve => { releaseNewCatalog = resolve; });
  const newCatalogRequested = new Promise(resolve => { reportNewCatalog = resolve; });
  const accountHeaders = route => ({ ...route.request().headers(), 'x-zhike-api-token': token });
  await page.route(url => url.origin === origin && url.pathname === '/api/ws/group-manager/messages'
    && url.searchParams.get('accountId') === account.id && url.searchParams.get('groupJid') === groupJid, async route => {
    const response = await route.fetch({ headers: accountHeaders(route) });
    reportReading();
    await readingHeld;
    await route.fulfill({ response });
  }, { times: 1 });
  try {
    await fallbackRow.getByRole('button', { name: '查看', exact: true }).click();
    await readingCaptured;
    assert.equal(await previousAliasInput.evaluate(input => input.isConnected), false, 'A different group must get a new alias editor');
    const aliasInput = directoryDetail.getByLabel('本机别名');
    await aliasInput.fill('回访别名 ');
    await aliasInput.evaluate(input => input.setSelectionRange(1, 3, 'backward'));
    const focusedAliasInput = await aliasInput.elementHandle();
    await saveAlias.scrollIntoViewIfNeeded();
    const detailScroll = await directoryDetail.evaluate(panel => panel.scrollTop);
    assert.ok(detailScroll > 0, 'Scroll the group detail to the alias editor while the message read is held');
    releaseReading();
    await workspace.locator('[data-ws-group-reading][aria-busy="false"]').waitFor();
    assert.equal(await directoryDetail.evaluate(panel => panel.scrollTop), detailScroll,
      'A same-group background update must keep the alias editor in view');
    assert.deepEqual(await focusedAliasInput.evaluate(input => [input.isConnected, document.activeElement === input,
      input.selectionStart, input.selectionEnd, input.selectionDirection]), [true, true, 1, 3, 'backward']);
    await page.keyboard.press('End');
    await page.keyboard.insertText('<测试>');
    assert.equal(await aliasInput.inputValue(), alias, 'Typing continues in the original alias editor after the reply');

    await page.route(catalogUrl, async route => {
      const response = await route.fetch({ headers: accountHeaders(route) });
      reportOldCatalog();
      await oldCatalogHeld;
      await route.fulfill({ response });
    }, { times: 1 });
    await page.evaluate(accountId => window.__syntheticNativeEmit('sync.updated', {
      accountId, modulePurpose: 'group-monitor', captureKind: 'group-catalog', scanId: 'synthetic-earlier-catalog', complete: true,
    }), account.id);
    await oldCatalogCaptured;
    await page.evaluate(({ accountId, groupJid }) => {
      const listener = new AbortController();
      const presses = [];
      const events = [];
      window.__finishAliasPressProbe = () => { listener.abort(); return { presses, events }; };
      for (const type of ['pointerdown', 'pointerup', 'click']) document.addEventListener(type, event => {
        const detail = document.querySelector('.ws-group-detail-panel');
        const button = detail?.querySelector('button[data-ws-action="group-directory-save-alias"]');
        const bounds = button?.getBoundingClientRect();
        events.push({ type, target: event.target.tagName, saveTarget: event.target.closest('button') === button,
          point: [event.clientX, event.clientY], button: bounds && [bounds.x, bounds.y, bounds.width, bounds.height],
          detailScroll: detail?.scrollTop, pageScroll: detail?.closest('[data-ws-workspace-page]')?.scrollTop });
      }, { capture: true, signal: listener.signal });
      document.addEventListener('pointerdown', event => {
        const button = event.target.closest('button[data-ws-action="group-directory-save-alias"]');
        if (!event.isTrusted || button?.dataset.groupId !== groupJid) return;
        // Bubble after the workbench has recorded the real button press.
        window.__syntheticReportGroupOcrUnavailable(accountId);
        presses.push(button.isConnected);
      }, { signal: listener.signal });
    }, { accountId: account.id, groupJid });
    const aliasUrl = `/api/ws/accounts/${encodeURIComponent(account.id)}/groups/${encodeURIComponent(groupJid)}/alias`;
    const isAliasRequest = request => request.method() === 'PATCH' && new URL(request.url()).pathname.endsWith('/alias');
    const expectedAlias = request => isAliasRequest(request) && new URL(request.url()).pathname === aliasUrl;
    const network = [];
    const onAliasRequest = request => { if (isAliasRequest(request)) network.push({ request: true, expected: expectedAlias(request) }); };
    const onAliasResponse = response => { if (isAliasRequest(response.request())) network.push({ response: response.status(), expected: expectedAlias(response.request()) }); };
    page.on('request', onAliasRequest);
    page.on('response', onAliasResponse);
    let savedAlias;
    try {
      [savedAlias] = await Promise.all([
        page.waitForResponse(response => expectedAlias(response.request())),
        saveAlias.click(),
      ]);
    } finally {
      page.off('request', onAliasRequest);
      page.off('response', onAliasResponse);
      const probe = await page.evaluate(() => window.__finishAliasPressProbe());
      if (!savedAlias?.ok() || probe.presses.length !== 1 || !probe.presses[0]) {
        t.diagnostic(`Alias save trace ${JSON.stringify({ ...probe, network })}`);
      }
      assert.deepEqual(probe.presses, [true],
        'The collector update must occur during one real press and keep the pressed button mounted');
    }
    assert.ok(savedAlias.ok(), 'The click must persist the alias through a collector update and a pending catalog read');
    assert.equal(savedAlias.request().postDataJSON().alias, alias);
    await fallbackRow.getByText(alias, { exact: true }).waitFor();
    assert.match(await evidence.textContent(), /本机文字识别不可用/);
    await page.route(catalogUrl, async route => {
      reportNewCatalog();
      await newCatalogHeld;
      await route.continue({ headers: accountHeaders(route) });
    }, { times: 1 });
    releaseOldCatalog();
    await newCatalogRequested;
    const search = workspace.getByRole('searchbox', { name: '搜索群组' });
    await search.fill('12030101@g.us');
    assert.equal(await fallbackRow.getByText(alias, { exact: true }).count(), 1, 'The older catalog response cannot revert a saved alias');
    await search.fill('');
  } finally {
    releaseReading();
    releaseOldCatalog();
    releaseNewCatalog();
  }
  await fallbackRow.getByText(alias, { exact: true }).waitFor();
  await fallbackRow.getByRole('checkbox').check();
  await commitCatalogScan(await beginCatalogScan('synthetic-background-rename'), 'rendered-list-only', [
    ['12030101@g.us', '合成群新名称'], ['12030099@g.us', '合成群新名称'],
  ]);
  await directoryDetail.getByText('合成群新名称', { exact: true }).waitFor();
  await directoryDetail.getByText('可见列表合成群', { exact: true }).waitFor();
  const searchGroups = workspace.getByRole('searchbox', { name: '搜索群组' });
  await searchGroups.fill('合成群新名称');
  await workspace.getByRole('row').filter({ hasText: '12030099@g.us' }).waitFor();
  await fallbackRow.waitFor();
  assert.equal(await workspace.locator('.ws-group-table tbody tr').count(), 2, 'The same verified name can match two different stable group identifiers');
  await searchGroups.fill('可见列表合成群');
  await fallbackRow.getByText(alias, { exact: true }).waitFor();
  assert.equal(await workspace.locator('.ws-group-table tbody tr').count(), 1);
  await searchGroups.fill(alias);
  assert.equal(await workspace.locator('.ws-group-table tbody tr').count(), 1);
  assert.ok(await fallbackRow.getByRole('checkbox').isChecked(), 'The same JID stays selected after a rename, including when a peer gets the same title');
  const enableSelected = workspace.getByRole('button', { name: '启用所选已核实群组', exact: true });
  await enableSelected.click();
  assert.equal(directoryConfirmations.length, 1);
  assert.deepEqual((await api(profiles)).profiles, [], 'Declining confirmation cannot create a monitor profile');
  approveDirectoryGrant = true;
  const whileCatalogReading = async (scanId, act) => {
    let releaseRead, reportRead;
    const readHeld = new Promise(resolve => { releaseRead = resolve; });
    const readCaptured = new Promise(resolve => { reportRead = resolve; });
    await page.route(catalogUrl, async route => {
      const response = await route.fetch({ headers: accountHeaders(route) });
      reportRead();
      await readHeld;
      await route.fulfill({ response });
    }, { times: 1 });
    try {
      await page.evaluate(({ accountId, scanId }) => window.__syntheticNativeEmit('sync.updated', {
        accountId, modulePurpose: 'group-monitor', captureKind: 'group-catalog', scanId, complete: true,
      }), { accountId: account.id, scanId });
      await readCaptured;
      await act();
    } finally {
      releaseRead();
    }
  };
  const pendingDirectoryAction = workspace.getByText('正在处理群组监测设置…', { exact: true });
  await whileCatalogReading('synthetic-grant-directory-read', async () => {
    await enableSelected.click();
    assert.equal(directoryConfirmations.length, 2, 'An in-flight catalog refresh must not swallow the confirmed group action');
    await pendingDirectoryAction.waitFor();
    assert.deepEqual((await api(profiles)).profiles, [], 'The confirmed grant waits without overlapping the catalog refresh');
  });
  await fallbackRow.getByText('已启用', { exact: true }).waitFor();
  assert.equal(directoryConfirmations.length, 2);
  const [savedMonitor] = (await api(profiles)).profiles;
  assert.deepEqual(savedMonitor.targets.map(target => [target.groupJid, target.enabled]), [['12030101@g.us', true]]);
  await directoryDetail.getByRole('button', { name: '停止群组监测', exact: true }).click();
  await fallbackRow.getByText('已停止', { exact: true }).waitFor();
  await directoryDetail.getByRole('button', { name: '启用群组监测', exact: true }).click();
  await fallbackRow.getByText('已启用', { exact: true }).waitFor();
  assert.equal(directoryConfirmations.length, 3, 'Individual enable uses the same explicit consent');

  await searchGroups.fill('12030102@g.us');
  await namedLaterRow.getByRole('checkbox').check();
  await whileCatalogReading('synthetic-grant-route-change', async () => {
    await enableSelected.click();
    assert.equal(directoryConfirmations.length, 4);
    await pendingDirectoryAction.waitFor();
    await wsNav.getByRole('button', { name: /^群成员管理/ }).click();
    await wsNav.getByRole('button', { name: /^群组管理/ }).click();
    await pendingDirectoryAction.waitFor();
  });
  await pendingDirectoryAction.waitFor({ state: 'detached' });
  const [unchangedMonitor] = (await api(profiles)).profiles;
  assert.deepEqual(unchangedMonitor.targets.map(target => [target.groupJid, target.enabled]), [['12030101@g.us', true]],
    'Returning to a group view before its old refresh finishes cannot authorize the waiting grant');
  const localGroups = `/api/ws/accounts/${encodeURIComponent(account.id)}/groups?status=active`;
  const directoryBeforeFailure = (await api(localGroups)).groups;
  await identityFilter.selectOption('unverified');
  await page.evaluate(() => { window.__syntheticGroupVerificationMode = 'search-failure'; });
  await recheck.click();
  await pending.getByText(/结束核验搜索后，无法确认群组列表已恢复。本机已保存的群组仍可查看/).waitFor();
  assert.equal(await resultFor('访问候选群聊').textContent(), '尚未尝试');
  assert.equal(await resultFor('群组标识').textContent(), '未取得确认');
  assert.equal(await resultFor('本机目录').textContent(), '本次无新增');
  assert.equal(await resultFor('成员监测').textContent(), '本次未启用');
  assert.doesNotMatch(await pending.innerText(), /search-no-restored-results|不得输出的合成字段|没有可查看的临时群名/);
  assert.deepEqual((await api(localGroups)).groups, directoryBeforeFailure, 'A failed recheck preserves saved names and aliases');
  await pending.getByRole('button', { name: '查看已核实群组', exact: true }).click();
  assert.equal(await identityFilter.inputValue(), 'verified');
  await fallbackRow.getByText(alias, { exact: true }).waitFor();
  await fallbackRow.getByText('已启用', { exact: true }).waitFor();
  await wsNav.getByRole('button', { name: /^群成员管理/ }).click();
  await workspace.getByText(/在已核实群组的详情启用成员监测/).waitFor();
  await workspace.getByRole('button', { name: '查看已核实群组', exact: true }).click();
  await fallbackRow.getByText(alias, { exact: true }).waitFor();
  await wsNav.getByRole('button', { name: /^群进出监测/ }).click();
  await workspace.locator('.ws-group-monitor-target').getByText('合成群新名称', { exact: true }).waitFor();
  t.diagnostic('Dedicated directory preserves partial coverage and alias through a committed rename, filters/searches, and grants only the confirmed selection');

  const [activeProfile] = (await api(profiles)).profiles;
  const [activeTarget] = activeProfile.targets;
  const activeLabel = '启用监测后的合成群名';
  const activeRow = workspace.locator('.ws-group-monitor-target').filter({ hasText: activeTarget.groupJid });
  const configurationsBeforeRename = (await nativeCalls()).filter(call => call.action === 'configure-group-monitor' && call.accountId === account.id).length;
  await commitCatalogScan(await beginCatalogScan('synthetic-active-target-rename'), 'rendered-list-only', [
    [activeTarget.groupJid, activeLabel], ['12030099@g.us', activeLabel], ['12035550001@g.us', '仅在旧目录的合成群'],
  ]);
  await activeRow.getByText(activeLabel, { exact: true }).waitFor();
  assert.ok((await api(localGroups)).groups.some(row => row.groupJid === '12035550001@g.us'));
  assert.equal(await picker.locator('option[value="12035550001@g.us"]').count(), 0,
    'An account-scoped saved group absent from live observations cannot become a current WhatsApp choice');
  await activeRow.getByText(alias, { exact: true }).waitFor();
  const memberScope = { ...discoveryScope, kind: 'group-members', conversationKey: activeTarget.groupJid,
    profileId: activeProfile.id, targetId: activeTarget.id, targetGrantEpoch: activeTarget.targetGrantEpoch };
  const { authority: memberAuthority } = await postNative('/api/ws/ingest/authority', { ...memberScope, action: 'acquire' });
  const { scan: memberScan } = await postNative('/api/ws/ingest/scan', { ...memberAuthority, scanId: 'synthetic-members-after-rename' });
  const observationAt = new Date().toISOString();
  const memberPhone = '12025550937';
  const sourceEventId = 'synthetic-member-after-rename';
  const { receipt: memberReceipt } = await postNative('/api/ws/ingest/batch', {
    ...memberScan, protocol: 'zhike.ws.ingest.batch.v2', packetId: 'synthetic-members-after-rename', chunkIndex: 0, chunkCount: 1, final: true,
    capturedAt: observationAt, scope: 'background-collector', connectorId: 'desktop-webview2', messages: [], checkpoints: [],
    groupEvents: [{ accountId: account.id, groupJid: activeTarget.groupJid, profileId: activeProfile.id, targetId: activeTarget.id,
      memberId: `${memberPhone}@c.us`, type: 'observed', eventAt: observationAt, observedAt: observationAt, source: 'ws-native-group-monitor', sourceEventId, confidence: 1 }],
  });
  assert.deepEqual(memberReceipt.acknowledgedEventIds, [sourceEventId]);
  await workspace.locator('[data-ws-page-refresh="group-monitor"]').click();
  await workspace.locator('.ws-group-monitor-event').getByText(`首次发现成员 · ${activeLabel}`, { exact: true }).waitFor();
  assert.equal((await nativeCalls()).filter(call => call.action === 'configure-group-monitor' && call.accountId === account.id).length,
    configurationsBeforeRename, 'A verified rename must not reconfigure the native monitor');
  const [profileAfterRename] = (await api(profiles)).profiles;
  assert.deepEqual(profileAfterRename.targets.map(target => [target.id, target.groupJid, target.targetGrantEpoch, target.enabled]),
    [[activeTarget.id, activeTarget.groupJid, activeTarget.targetGrantEpoch, true]], 'The other group with the same name remains ungranted');
  const [reloadedMembers] = await Promise.all([
    page.waitForResponse(response => {
      const url = new URL(response.url());
      return url.origin === origin && url.pathname === '/api/ws/group-manager/members' && url.searchParams.get('accountId') === account.id;
    }),
    wsNav.getByRole('button', { name: /^群成员管理/ }).click(),
  ]);
  assert.ok(reloadedMembers.ok());
  const loadedMember = (await reloadedMembers.json()).members.find(row => row.memberPhone === memberPhone);
  assert.deepEqual([loadedMember?.groupJid, loadedMember?.alias, loadedMember?.verifiedName], [activeTarget.groupJid, alias, activeLabel]);
  const groupFilter = workspace.locator('[data-ws-member-group]');
  await groupFilter.selectOption({ value: activeTarget.groupJid });
  assert.equal(await groupFilter.locator('option:checked').textContent(), alias);
  const memberRow = workspace.locator('.ws-business-table tbody tr').filter({ hasText: memberPhone });
  assert.ok((await memberRow.innerText()).includes(activeTarget.groupJid));
  await wsNav.getByRole('button', { name: /^群进出监测/ }).click();
  await workspace.locator('.ws-group-monitor-event').getByText(`首次发现成员 · ${activeLabel}`, { exact: true }).waitFor();
  t.diagnostic('A committed rename updates the already-enabled group and reloaded member events without replacing the grant');

  const monitorStatus = workspace.getByText('监测会话', { exact: true }).locator('..');
  await monitorStatus.getByText('采集会话就绪', { exact: true }).waitFor();
  const callsBeforeOffline = (await nativeCalls()).length;
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await workspace.locator('[data-ws-network-status="offline"]').getByText(/网络已断开/).waitFor();
  assert.equal(await monitorStatus.getByText('采集会话就绪', { exact: true }).count(), 0, 'A disconnected monitor cannot claim to be ready');
  await page.evaluate(() => {
    window.__syntheticProbeFailure = true;
    window.dispatchEvent(new Event('online'));
  });
  await workspace.locator('[data-ws-network-status="unverified"]').getByText(/暂时无法确认 WhatsApp 连接/).waitFor();
  await page.evaluate(() => { window.__syntheticProbeFailure = false; });
  await workspace.getByRole('button', { name: '重试检测', exact: true }).click();
  await workspace.locator('[data-ws-network-status="unverified"]').waitFor();
  assert.equal(await monitorStatus.getByText('采集会话就绪', { exact: true }).count(), 0, 'An unverified status response cannot restore readiness');
  await page.evaluate(() => { window.__syntheticProbeVerified = true; });
  await workspace.getByRole('button', { name: '重试检测', exact: true }).click();
  await workspace.locator('[data-ws-network-status]').waitFor({ state: 'detached' });
  await monitorStatus.getByText('采集会话就绪', { exact: true }).waitFor();
  const recoveryCalls = (await nativeCalls()).slice(callsBeforeOffline);
  assert.equal(recoveryCalls.filter(call => call.action === 'probe' && call.accountId === account.id).length, 3);
  assert.ok(!recoveryCalls.some(call => ['open', 'open-collector', 'resume-collector'].includes(call.action)), 'Recovery checks can neither select nor start a session');
  t.diagnostic('Dedicated monitor shows offline, failed/unverified probe, and verified recovery');

  // Mount the destination once before the role action. Returning to it
  // during the pending action reuses its existing controller and roster.
  await returnToCrm();
  await ordinaryEntry.click();
  await wsNav.locator('[data-ws-workspace-view="chat"][aria-current="page"]').waitFor();
  await page.waitForFunction(accountId => window.__syntheticNativeCalls.some(call => call.action === 'open' && call.accountId === accountId), ordinaryAccount);
  await wsNav.getByRole('button', { name: /^账号管理/ }).click();
  await accountSettings.getByText('当前用途：普通', { exact: true }).waitFor();
  const beforeOrdinaryOffline = (await nativeCalls()).length;
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await accountSettings.locator('[data-ws-network-status="offline"]').waitFor();
  assert.equal(await root.getAttribute('data-ws-account-id'), ordinaryAccount);
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await accountSettings.locator('[data-ws-network-status]').waitFor({ state: 'detached' });
  const ordinaryRecovery = (await nativeCalls()).slice(beforeOrdinaryOffline);
  assert.deepEqual(ordinaryRecovery.filter(call => call.action === 'probe').map(call => call.accountId).sort(), [ordinaryAccount, account.id].sort());
  assert.ok(!ordinaryRecovery.some(call => ['open', 'open-collector', 'resume-collector'].includes(call.action)));
  await returnToCrm();
  await monitorEntry.click();
  await wsNav.getByRole('button', { name: /^账号管理/ }).click();
  const accountUrl = url => url.pathname === `/api/ws/accounts/${account.id}`;
  let finishConversion;
  let notifyConversion;
  const holdConversion = new Promise(resolve => { finishConversion = resolve; });
  const conversionStarted = new Promise(resolve => { notifyConversion = resolve; });
  const delayConversion = async route => {
    if (route.request().method() === 'PATCH') {
      notifyConversion();
      await holdConversion;
    }
    await route.fallback();
  };
  await page.route(accountUrl, delayConversion);
  let visibleBeforeConversion;
  try {
    await workspace.getByRole('button', { name: '改为普通账号', exact: true }).click();
    await conversionStarted;
    await returnToCrm();
    await ordinaryEntry.click();
    await accountSettings.getByText('当前用途：普通', { exact: true }).waitFor();
    assert.equal(await accountSettings.getByText('浏览器合成监测账号', { exact: true }).count(), 0);
    assert.equal(await root.getAttribute('data-ws-account-id'), ordinaryAccount);
    visibleBeforeConversion = (await nativeCalls()).length;
  } finally {
    finishConversion();
  }
  await accountSettings.getByText('浏览器合成监测账号', { exact: true }).waitFor();
  await page.unroute(accountUrl, delayConversion);
  assert.equal(await root.getAttribute('data-ws-account-id'), ordinaryAccount);
  const afterOpen = (await nativeCalls()).slice(visibleBeforeConversion);
  assert.ok(!afterOpen.some(call => ['list', 'open', 'open-collector', 'resume-collector'].includes(call.action)),
    'An incoming converted account updates only its visible row, without reopening the directory or starting a session');
  const after = (await api('/api/ws/accounts')).accounts.find(row => row.id === account.id);
  assert.equal(after?.purpose, 'ordinary');
  const [profile] = (await api(profiles)).profiles;
  assert.equal(profile.enabled, false);
  assert.equal(profile.targets.length, 1);
  assert.equal(profile.targets[0].enabled, false);
  await returnToCrm();
  await monitorEntry.click();
  await page.waitForFunction(() => document.querySelector('.ws-workbench-page')?.dataset.wsAccountId === '');
  assert.equal(await accountSettings.locator('.ws-account-row').count(), 0);
  assert.equal(await page.locator('html').getAttribute('data-view'), 'ws-group-workbench');
  assert.ok(!(await nativeCalls()).some(call => call.action === 'open' && call.accountId === account.id));
  assert.ok((await nativeCalls()).every(call => !Object.hasOwn(call, 'presentation')
    || ['open', 'open-collector', 'reload', 'reconnect'].includes(call.action)),
  'Status, hiding, resizing, and collection commands carry no presentation snapshot');

  const qaMonitorId = 'synthetic-qa-monitor';
  await api('/api/ws/accounts', { method: 'POST', body: { id: qaMonitorId, purpose: 'group-monitor', displayName: '合成离线验收账号' } });
  const savedStatuses = async () => Object.fromEntries((await api('/api/ws/accounts')).accounts.map(row => [row.id, row.status]));
  const beforeQaStatuses = await savedStatuses();
  const qaNotice = workspace.locator('[data-ws-qa-offline]');
  const noMisleadingError = async () => {
    await qaNotice.getByText(/从开始菜单打开「知客 S5 扫码验收」，再在确认对话框中点击“是”/).waitFor();
    assert.equal(await workspace.getByText('连接失败', { exact: true }).count(), 0);
    assert.equal(await workspace.getByRole('button', { name: '重试打开 WS', exact: true }).count(), 0);
  };
  await page.goto(origin + '/?synthetic-qa=offline');
  await ordinaryEntry.click();
  await wsNav.getByRole('button', { name: /^账号管理/ }).click();
  await noMisleadingError();
  await wsNav.getByRole('button', { name: /^工具与设置/ }).click();
  await workspace.getByRole('button', { name: '打开本地工具', exact: true }).click();
  await noMisleadingError();
  await page.evaluate(accountId => window.__syntheticNativeEmit('ws.status', { accountId, status: '未连接' }), ordinaryAccount);
  assert.equal(await workspace.locator('#wsStatusBadge').textContent(), '离线验收');
  for (const action of ['open', 'reconnect', 'reload', 'probe']) assert.ok(await toolbar.locator(`[data-ws-action="${action}"]`).isDisabled());
  for (const action of ['capture-selection', 'capture-visible-messages']) assert.ok(await workspace.locator(`[data-ws-action="${action}"]`).isDisabled());
  await workspace.getByText('当前会话：合成可见采集会话', { exact: true }).waitFor();
  await workspace.locator('#wsVisibleChat').fill('我：合成离线粘贴');
  assert.ok(await workspace.getByRole('button', { name: '保存手动原文', exact: true }).isEnabled());
  await returnToCrm();
  await monitorEntry.click();
  await wsNav.getByRole('button', { name: /^群进出监测/ }).click();
  await workspace.getByText('监测会话', { exact: true }).waitFor();
  await noMisleadingError();
  assert.equal(await root.getAttribute('data-ws-account-id'), qaMonitorId);
  assert.equal(await workspace.locator('[data-ws-action="open-collector"]').count(), 0);
  assert.ok(await workspace.locator('[data-ws-action="group-monitor-discover"]').isDisabled());
  assert.ok(!(await nativeCalls()).some(call => ['open', 'open-collector', 'resume-collector', 'probe'].includes(call.action)));

  await page.goto(origin + '/?synthetic-qa=legacy');
  await ordinaryEntry.click();
  await page.waitForFunction(() => window.__syntheticNativeCalls.some(call => call.action === 'open'));
  await page.evaluate(() => { window.__syntheticBlockLiveQa = true; });
  await toolbar.locator('[data-ws-action="open"]').click();
  await noMisleadingError();
  assert.ok(await toolbar.locator('[data-ws-action="open"]').isDisabled());
  await page.goto(origin + '/?synthetic-qa=legacy');
  await monitorEntry.click();
  await page.evaluate(() => { window.__syntheticBlockLiveQa = true; });
  await workspace.getByRole('button', { name: '扫码登录监测账号', exact: true }).click();
  await noMisleadingError();
  assert.equal(await workspace.locator('[data-ws-monitor-browser]').count(), 0);
  assert.deepEqual(await savedStatuses(), beforeQaStatuses, 'Offline launch handling does not persist a connection failure');
  t.diagnostic('Offline QA shows launch instructions from the list flag and typed failures in both WS roles');
  assert.deepEqual(pageErrors, [], 'The app shell and workflow must have no uncaught browser exceptions');

  await page.goto(origin);
  await monitorEntry.click();
  await workspace.locator('[data-ws-action="open-collector"]').click();
  await workspace.locator('[data-ws-monitor-browser]').waitFor();
  const relinkAccount = await workspace.locator('[data-ws-workspace-page="group-monitor"]').getAttribute('data-ws-account-id');
  await page.evaluate(id => window.__syntheticDedicatedSlotLoggedOut(id), relinkAccount);
  await workspace.locator('[data-ws-monitor-browser]').waitFor({ state:'detached' });
  await workspace.getByText(/请点「登录新号码」使用独立账号/).first().waitFor();
  assert.ok(await workspace.locator('[data-ws-action="login-new-number"]').isEnabled());
  assert.ok(await workspace.locator('[data-ws-action="open-collector"]').isDisabled());
  assert.ok(await workspace.locator('[data-ws-action="resume-collector"]').isDisabled());
  assert.ok(await workspace.locator('[data-ws-action="group-monitor-discover"]').isDisabled());

  const updateOrigin = 'https://zhike.local';
  const updatePage = await context.newPage();
  await updatePage.addInitScript(installSyntheticBridge, updateOrigin);
  await updatePage.route(`${updateOrigin}/**`, async route => {
    const url = new URL(route.request().url());
    const headers = { ...route.request().headers(), origin, 'x-zhike-api-token': token };
    delete headers.host;
    const response = await route.fetch({ url: origin + url.pathname + url.search, headers });
    await route.fulfill({ response });
  });
  // Installed UIA uses the fixed button's clickable point. Exercise an actual
  // pointer action without Playwright scrolling the page or retrying elsewhere.
  const clickFixedUpdateControl = async (target, button) => {
    await button.waitFor({ state: 'visible' });
    assert.equal(await button.count(), 1);
    assert.ok(await button.isEnabled());
    const box = await button.boundingBox();
    assert.ok(box?.width > 0 && box.height > 0);
    await target.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  };
  const openUpdateSettings = async (target, name) => {
    if (name === 'WS 工作台') {
      const switcher = target.getByRole('navigation', { name: '工作台切换', exact: true });
      await clickFixedUpdateControl(target, switcher.getByRole('button', { name, exact: true }));
      const navigation = target.getByRole('complementary', { name: 'WS 工作台 功能导航', exact: true });
      const settings = navigation.getByRole('button', { name: /^工具与设置(?:\s*(?:·\s*)?翻译、导入、导出与安全开关)?$/ });
      await settings.waitFor({ state: 'visible' });
      const center = await (await target.waitForFunction(async () => {
        const selector = '[aria-label="WS 工作台 功能导航"] [data-ws-workspace-view="settings"]';
        const sample = () => {
          const button = document.querySelector(selector);
          if (!button) return false;
          const r = button.getBoundingClientRect();
          const x = r.x + r.width / 2, y = r.y + r.height / 2;
          return r.width > 0 && r.height > 0 && button.contains(document.elementFromPoint(x, y)) && { x, y };
        };
        const first = sample();
        if (!first) return false;
        await new Promise(requestAnimationFrame);
        const next = sample();
        return next && next.x === first.x && next.y === first.y && next;
      }, null, { timeout: 4000 })).jsonValue();
      await target.mouse.click(center.x, center.y);
      await target.getByText('WS 工作区设置', { exact: true }).waitFor();
    } else {
      await target.locator('#mainNav').getByRole('button', { name, exact: true }).click();
      await target.locator('.ws-workspace-nav').getByRole('button', { name: /^工具与设置/ }).click();
    }
    return target.locator('[data-ws-workspace-page="settings"][aria-busy="false"]');
  };
  const assertUpdateUnavailable = async (target, settings) => {
    await settings.waitFor();
    assert.equal(await settings.getByRole('button', { name: '检查 S5 更新', exact: true }).count(), 0);
    await settings.evaluate(section => {
      const fake = document.createElement('section');
      fake.setAttribute('data-ws-s5-update', '');
      fake.innerHTML = '<button type="button" data-ws-action="s5-update">合成入口检测</button>';
      section.prepend(fake);
    });
    await settings.getByRole('button', { name: '合成入口检测', exact: true }).click();
    assert.deepEqual(await target.evaluate(() => window.__syntheticUpdateCalls), [], 'Unsupported hosts cannot invoke the updater');
  };
  await page.goto(origin + '/?synthetic-qa=offline&synthetic-update=s5');
  await assertUpdateUnavailable(page, await openUpdateSettings(page, '专用 WS'));
  await updatePage.goto(updateOrigin + '/index.html?synthetic-qa=offline&synthetic-update=production');
  await assertUpdateUnavailable(updatePage, await openUpdateSettings(updatePage, '专用 WS'));

  await updatePage.goto(updateOrigin + '/index.html?synthetic-qa=offline&synthetic-update=s5');
  const monitorUpdateSettings = await openUpdateSettings(updatePage, '专用 WS');
  const updateButton = updatePage.locator('[data-ws-action="s5-update"]');
  const updateStatus = updatePage.locator('[data-ws-s5-update-status]');
  await monitorUpdateSettings.getByRole('button', { name: '检查 S5 更新', exact: true }).waitFor();
  assert.equal(await updateButton.count(), 1);
  await updateButton.evaluate(button => button.click());
  assert.deepEqual(await updatePage.evaluate(() => window.__syntheticUpdateCalls), [], 'A programmatic click does not initiate a native update');
  await updateButton.dblclick();
  assert.deepEqual(await updatePage.evaluate(() => window.__syntheticUpdateCalls), [{ method: 's5-update', payload: {}, options: { timeoutMs: 10000 } }]);
  assert.ok(await updateButton.isDisabled());
  await updatePage.locator('.ws-workspace-nav').getByRole('button', { name: '返回知客', exact: true }).click();
  await updatePage.setViewportSize({ width: 1000, height: 660 });
  await (await openUpdateSettings(updatePage, 'WS 工作台')).waitFor();
  await updatePage.setViewportSize({ width: 1000, height: 500 });
  const rail = updatePage.getByRole('complementary', { name: 'WS 工作台 功能导航', exact: true });
  const footerBefore = await rail.getByRole('button', { name: '返回知客', exact: true }).boundingBox();
  await rail.getByRole('button', { name: /^工具与设置/ }).scrollIntoViewIfNeeded();
  assert.deepEqual(await rail.getByRole('button', { name: '返回知客', exact: true }).boundingBox(), footerBefore,
    'At a shorter height the menu scrolls independently of its footer');
  await updatePage.setViewportSize({ width: 1000, height: 660 });
  assert.ok(await updateButton.isDisabled(), 'Switching S5 workspaces keeps the pending action shared');
  await updatePage.evaluate(() => window.__syntheticFinishUpdate());
  await updateStatus.getByText('S5 更新窗口已打开。', { exact: true }).waitFor();
  assert.ok(await updateButton.isEnabled());
  await clickFixedUpdateControl(updatePage, updateButton);
  await updatePage.waitForFunction(() => window.__syntheticUpdateCalls.length === 2);
  await updatePage.evaluate(() => window.__syntheticFinishUpdate('S5_UPDATE_UNAVAILABLE'));
  await updateStatus.getByText('当前桌面会话暂时无法打开 S5 更新。', { exact: true }).waitFor();
  assert.ok(await updateButton.isEnabled());
  assert.equal(await updatePage.evaluate(() => window.__syntheticUpdateCalls.length), 2);
  t.diagnostic('S5 update uses the visible workspace switcher and named settings landmark, requires a trusted action, and is absent from production and browser settings');
  t.diagnostic(`Browser ${browser.version()} via Playwright ${playwrightVersion}; synthetic bridge discovery, explicit binding, and role conversion passed`);
});


test('Cold ordinary chat in Chromium files reviewed private facts into the correct existing customer', { timeout: 45000 }, async t => {
  const fixture = await createWsCaptureSidecar({ customerQa: true });
  let browser;
  t.after(async () => { try { await browser?.close(); } finally { await fixture.close(); } });
  browser = await loadPlaywright().chromium.launch({
    executablePath: process.env.ZHIKE_TEST_CHROMIUM || (process.platform === 'linux' ? '/usr/bin/chromium' : undefined),
    headless: true, args: ['--disable-background-networking', '--disable-component-update'],
  });
  const api = async (route, body, native = false) => {
    const result = await fixture.request(route, { method: body ? 'POST' : 'GET', native, body });
    assert.ok(result.status >= 200 && result.status < 300, route + ' returned ' + JSON.stringify(result));
    return result.body;
  };
  // Native input is synthetic. The renderer, API grants, SQLite commits and CRM review are real.
  async function commit(scope, packetId, rows) {
    const { authority } = await api('/api/ws/ingest/authority', { ...scope, action: 'acquire' }, true);
    const { scan } = await api('/api/ws/ingest/scan', { ...authority, scanId: 'scan-' + packetId }, true);
    const result = await api('/api/ws/ingest/batch', { ...scan, protocol: 'zhike.ws.ingest.batch.v2', packetId,
      capturedAt: new Date().toISOString(), connectorId: 'desktop-webview2', chunkIndex: 0, chunkCount: 1, final: true,
      scope: scope.modulePurpose === 'ordinary' ? 'visible-authorized-content' : 'background-collector',
      checkpoints: [], messages: [], groupEvents: [], ...rows }, true);
    assert.equal(result.receipt.complete, true);
    return result;
  }
  const peers = [{ key: '12025550171@s.whatsapp.net', occupation: '数据工程师' },
    { key: '12025550172@s.whatsapp.net', occupation: '医生' }];
  const groupJid = '12080019@g.us';
  const group = { accountId: 'browser-customer-monitor', modulePurpose: 'group-monitor', sessionId: 'browser-authorized-monitor' };
  await api('/api/ws/accounts', { id: group.accountId, purpose: group.modulePurpose });
  await commit({ ...group, kind: 'group-catalog', conversationKey: '' }, 'browser-group-catalog', { checkpoints: [{
    conversationKey: groupJid, conversationType: 'group', displayName: '合成授权群', adapterId: 'web-dom-controls',
    adapterVersion: 1, identityEvidence: 'owned-row-jid', coverage: 'page-list-scanned' }] });
  const { profile } = await api('/api/ws/group-monitors/profiles?accountId=' + group.accountId,
    { accountId: group.accountId, enableVerifiedGroups: [groupJid] });
  const [target] = profile.targets;
  const at = new Date().toISOString();
  const registered = await commit({ ...group, kind: 'group-members', conversationKey: groupJid,
    profileId: profile.id, targetId: target.id, targetGrantEpoch: target.targetGrantEpoch }, 'browser-members', {
    groupEvents: peers.map(({ key }, index) => ({ accountId: group.accountId, groupJid, profileId: profile.id, targetId: target.id,
      memberId: key, type: 'joined', source: 'ws-native-group-monitor', observedAt: at, eventAt: at,
      sourceEventId: 'browser-member-' + index, confidence: 1 })) });
  assert.equal(registered.groupEvents.autoRegistered, 2);
  const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, locale: 'zh-CN', serviceWorkers: 'block' });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== fixture.origin) return route.abort();
    return url.pathname.startsWith('/api/')
      ? route.continue({ headers: { ...route.request().headers(), 'x-zhike-api-token': fixture.token } }) : route.continue();
  });
  await context.addInitScript(installSyntheticBridge, fixture.origin);
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const confirmations = [];
  page.on('dialog', async dialog => {
    confirmations.push(dialog.message());
    await dialog.accept();
  });
  const readConversations = async () => (await api('/api/ws/conversations?accountId=default')).conversations;
  const readMasters = async () => (await api('/api/state')).customers;
  const masterFor = (customers, peer) => customers.find(item => item.id === peer.customerId);
  const masters = await readMasters();
  for (const peer of peers) {
    peer.customerId = masters.find(customer => customer.phone === peer.key.split('@')[0])?.id;
    assert.ok(peer.customerId);
  }
  for (const [index, peer] of peers.entries()) {
    // The fresh renderer either has no chats or auto-selects the only old one.
    const prior = await readConversations();
    assert.deepEqual(prior.map(item => item.externalId), index ? [peers[0].key] : []);
    await page.goto(fixture.origin + '/?synthetic-qa=customer');
    await page.locator('#mainNav').getByRole('button', { name: 'WS 工作台', exact: true }).click();
    await page.locator('.ws-workspace-nav').getByRole('button', { name: /^前台聊天/ }).click();
    if (index) await page.locator(`.ws-session-row.active[data-id="${prior[0].id}"]`).waitFor({ state: 'attached' });
    const packetId = 'browser-opened-private-' + index;
    await page.evaluate(({ key, packetId }) => {
      window.__syntheticPresentedChatKey = key;
      window.__syntheticCapturePacketId = packetId;
    }, { key: peer.key, packetId });
    await page.getByRole('button', { name: '采集已打开私聊', exact: true }).click();
    await page.locator('#toastRegion').getByText(/等待写入/).waitFor();
    const calls = await page.evaluate(() => window.__syntheticNativeCalls.filter(call =>
      ['identify-visible-direct', 'capture-visible-messages'].includes(call.action)));
    assert.deepEqual(calls.map(call => [call.action, call.accountId, call.workspaceRoute, call.modulePurpose, call.expectedConversationKey]),
      [['identify-visible-direct', 'default', 'ws-workbench', 'ordinary', undefined],
       ['capture-visible-messages', 'default', 'ws-workbench', 'ordinary', peer.key]]);
    assert.equal((await readConversations()).length, index, 'A queued bridge response cannot create any local chat');
    const original = '我的职业是' + peer.occupation + '。';
    const scope = { accountId: 'default', modulePurpose: 'ordinary', sessionId: 'browser-customer-direct',
      kind: 'direct-visible', conversationKey: peer.key };
    await commit(scope, packetId, { messages: [{ accountId: 'default', conversationType: 'direct', conversationKey: peer.key,
      externalMessageId: 'false_' + peer.key + '_BROWSER' + index, direction: 'incoming', directionSource: 'class-message-in',
      bodyAttribution: 'direct-author', body: original }] });
    await page.evaluate(({ key, packetId }) => window.__syntheticNativeEmit('sync.updated', { accountId: 'default',
      conversationKey: key, captureKind: 'direct-visible', background: false, packetId, accepted: 1 }), { key: peer.key, packetId });
    await page.locator('#toastRegion').getByText(/已写入本机/).waitFor();
    const dialogButton = page.getByRole('button', { name: '展开CRM', exact: true });
    if (await dialogButton.isVisible()) await dialogButton.click();
    await page.locator('[data-assist-drawer-tab="ai"]').click();
    await page.getByRole('button', { name: '提取客户自述', exact: true }).click();
    const result = page.locator('.ws-analysis-result');
    await result.getByText(original, { exact: false }).waitFor();
    assert.ok(!masterFor(await readMasters(), peer).occupation);
    await result.getByRole('button', { name: '审核并补入客户档案', exact: true }).click();
    await page.waitForFunction(async ({ id, occupation }) => (await (await fetch('/api/state')).json())
      .customers.find(item => item.id === id)?.occupation === occupation, { id: peer.customerId, occupation: peer.occupation });
    const customers = await readMasters();
    assert.equal(customers.length, 2);
    assert.equal(masterFor(customers, peers[0]).occupation, peers[0].occupation);
    if (!index) assert.ok(!masterFor(customers, peers[1]).occupation);
    const conversations = await readConversations();
    const match = conversations.find(item => item.externalId === peer.key);
    assert.equal(match.customerId, peer.customerId);
    assert.equal(await page.locator('.ws-session-row.active').getAttribute('data-id'), match.id);
    const messages = await api('/api/ws/messages?accountId=default&conversationId=' + match.id);
    assert.deepEqual(messages.messages.map(row => row.originalText), [original]);
  }
  assert.equal(confirmations.length, 2);
  assert.ok(confirmations.every(prompt => prompt.includes('补入该客户档案的空白字段')));
});

test('Dedicated discovery reads the current rendered chat list before its first scan frame', async t => {
  const { chromium } = loadPlaywright();
  const browser = await chromium.launch({
    executablePath: process.env.ZHIKE_TEST_CHROMIUM || (process.platform === 'linux' ? '/usr/bin/chromium' : undefined),
    headless: true, args: ['--disable-background-networking', '--disable-component-update'],
  });
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  const fixture = `<!doctype html><html><body>
    <section id="pane-side"><div role="grid">
      <div role="row" data-chat-id="12035550123@g.us"><span dir="auto" title="合成测试群">合成测试群</span></div>
      <div role="row" data-chat-id="12035550124@c.us"><span dir="auto" title="合成测试群">合成测试群</span></div>
      <div role="row" data-chat-type="group"><span dir="auto" title="只有名称的群">只有名称的群</span></div>
    </div></section>
    <div role="dialog"><div role="grid" style="height:20px;overflow:auto">
      <div role="row" data-group-id="12035550999" style="height:200px">其他面板</div>
    </div></div></body></html>`;
  await page.route('**/*', route => route.request().url() === 'http://discovery.test/'
    ? route.fulfill({ contentType: 'text/html; charset=utf-8', body: fixture }) : route.abort());
  await page.goto('http://discovery.test/');
  const host = await fs.readFile(path.join(repo, 'desktop/src/Zhike.Desktop/Views/LegacyUiHostPage.xaml.cs'), 'utf8');
  const readiness = host.match(/BuildWsCollectorConnectionProbeScript\(\) => """([\s\S]*?)""";/)?.[1];
  assert.ok(readiness, 'Use the dedicated Windows WebView readiness probe');
  const adapter = host.match(/internal static string BuildWsCollectorScript\(string accountId\)[\s\S]*?return \$\$"""([\s\S]*?)""";/)?.[1];
  assert.ok(adapter, 'The Windows collector script must be present');
  assert.equal(await page.evaluate(readiness), 'available', 'The rendered test list is ready for discovery');
  await page.locator('body').evaluate(body => body.insertAdjacentHTML('afterbegin', '<div data-testid="alert-offline">Offline</div>'));
  assert.equal(await page.evaluate(readiness), 'offline');
  await page.locator('[data-testid="alert-offline"]').evaluate(banner => banner.remove());
  await page.evaluate(() => {
    window.__zhikeWsCollectorRole = 'background';
    window.__zhikeWsCollectorPurpose = 'group-monitor';
    window.__zhikeWsCaptureSession = 'synthetic-discovery';
    window.catalogPackets = [];
    window.syntheticClicks = 0;
    document.addEventListener('click', () => window.syntheticClicks++);
    window.chrome.webview = { postMessage(raw) { window.catalogPackets.push(JSON.parse(raw)); } };
  });
  await page.addScriptTag({ content: adapter.replace('{{encodedAccount}}', JSON.stringify('synthetic-monitor')) });
  const first = await page.evaluate(() => window.__zhikeWsDiscoverAll(true));
  assert.deepEqual(first.groupConversations.map(row => [row.groupJid, row.groupName]), [['12035550123@g.us', '合成测试群']]);
  await page.waitForFunction(() => window.catalogPackets.some(packet => packet.coverage === 'page-list-scanned'), undefined, { timeout: 8000 });
  const { packets, clicks } = await page.evaluate(() => ({ packets: window.catalogPackets, clicks: window.syntheticClicks }));
  const catalog = packets.filter(packet => packet.coverage === 'page-list-scanned');
  assert.deepEqual(catalog.flatMap(packet => packet.conversations || []).map(row => row.conversationKey), ['12035550123@g.us']);
  assert.ok(catalog.every(packet => packet.scanId === first.groupDiscovery.scanId));
  const phases = await page.evaluate(scanId => {
    const snapshot = () => window.__zhikeWsBackgroundTick().groupDiscovery.state;
    window.__zhikeWsAcknowledgeCatalog('stale-synthetic-scan');
    const pending = snapshot();
    window.__zhikeWsAcknowledgeCatalog(scanId);
    return [pending, snapshot()];
  }, first.groupDiscovery.scanId);
  assert.deepEqual(phases, ['awaiting-commit', 'complete']);
  assert.equal(clicks, 0, 'Discovery must not open a chat');
  assert.ok(packets.every(packet => !packet.messages?.length && !packet.groupEvents?.length));

  async function installDiscoveryFixture(markup, purpose = 'group-monitor', role = 'background') {
    await page.evaluate(({ html, collectorPurpose, collectorRole }) => {
      window.__zhikeStopCapture();
      window.catalogPackets.length = 0;
      window.syntheticClicks = 0;
      window.__zhikeWsCollectorPurpose = collectorPurpose;
      window.__zhikeWsCollectorRole = collectorRole;
      document.body.innerHTML = html;
    }, { html: markup, collectorPurpose: purpose, collectorRole: role });
    await page.addScriptTag({ content: adapter.replace('{{encodedAccount}}', JSON.stringify('synthetic-monitor')) });
    return page.evaluate(readiness);
  }
  async function discoverOpenedPane(markup, purpose = 'group-monitor') {
    const ready = await installDiscoveryFixture(markup, purpose);
    const scan = await page.evaluate(() => window.__zhikeWsDiscoverAll(true));
    return { ready, scan };
  }
  const openedList = '<section id="pane-side"><div role="row"><span dir="auto" title="群聊">群聊</span></div></section>';
  const opened = await discoverOpenedPane(openedList + `<section id="main">
    <header hidden data-group-id="12030000400">Previous chat</header>
    <header data-group-id="12035550125"><span dir="auto" title="正在查看的测试群">正在查看的测试群</span></header>
    <div data-testid="conversation-panel-messages"><div class="message-in" data-id="false_12035550125@g.us_M1">Sample</div></div>
    </section>`);
  assert.equal(opened.ready, 'available');
  assert.deepEqual(opened.scan.groupConversations.map(row => row.groupJid), ['12035550125@g.us'],
    'A hidden header left by the previous chat must not mask the active group header');

  const paneOnly = await discoverOpenedPane(`<section id="main"><header data-chat-type="group">Bound elsewhere</header>
    <div data-testid="conversation-panel-messages" data-chat-id="12035550126@g.us" style="height:80px"></div></section>`);
  assert.equal(paneOnly.ready, 'available', 'The same current pane must qualify for both native readiness and manual discovery');
  assert.deepEqual(paneOnly.scan.groupConversations.map(row => [row.groupJid, row.groupName]),
    [['12035550126@g.us', '12035550126@g.us']], 'Keep the verified pane ID even without messages and never attach an unbound header name');

  const unresolved = await discoverOpenedPane(openedList + `<section id="main">
    <header data-chat-type="group"><span dir="auto" title="名称不可用于识别">名称不可用于识别</span></header>
    <div data-testid="conversation-panel-messages"><div class="message-in" data-id="false_12035550125@g.us_M1">
    This message must not appear in diagnostics.</div></div></section>`);
  assert.deepEqual(unresolved.scan.groupConversations, [], 'A message alone must not bind the group to the header');
  await page.waitForFunction(() => window.__zhikeWsBackgroundTick().groupDiscovery.state === 'complete', undefined, { timeout: 8000 });
  const diagnostic = await page.evaluate(() => window.__zhikeWsBackgroundTick().groupDiscovery);
  assert.equal(diagnostic.listReady, true);
  assert.equal(diagnostic.observedRows, 1);
  assert.ok(diagnostic.zeroReason && diagnostic.openedPane && diagnostic.openedPane !== 'verified',
    'The operator needs both the scan outcome and the reason the open group could not be verified');
  assert.doesNotMatch(JSON.stringify(diagnostic), /12035550125|名称不可用于识别|This message/);
  assert.deepEqual(unresolved.scan.unverifiedGroupNames, ['名称不可用于识别'],
    'An explicitly opened group can show its primary title without associating it with an envelope ID');
  assert.deepEqual(await page.evaluate(() => window.catalogPackets), [], 'An unresolved open group never emits a catalog packet');

  const filterButton = (name, selected) => `<button type="button" role="tab" aria-selected="${selected}" aria-controls="pane-side">${name}</button>`;
  const verifiedRow = '<div role="row" data-chat-id="12035550127@g.us"><span dir="auto" title="Verified group">Verified group</span></div>';
  const groupFilterFixture = (groupsSelected, includeVerified = true) => `<aside id="side">
    <div role="tablist" aria-label="Chat filters" data-testid="chat-filters">
      ${filterButton('All', !groupsSelected)}${filterButton('Groups', groupsSelected)}
    </div>
    <section id="pane-side"><div role="grid" aria-label="Chat list">
      ${includeVerified ? verifiedRow : ''}
      <div role="row" data-chat-type="group"><span dir="auto" title="Structural candidate">Structural candidate</span></div>
      <div role="row"><span dir="auto" title="Same candidate">Same candidate</span></div>
      <div role="row"><span dir="auto" title="Same candidate">Same candidate</span></div>
      <div role="row">
        <div hidden><span dir="auto" title="Hidden decoy">Hidden decoy</span></div>
        <div data-testid="quoted-message"><span dir="auto" title="Quoted decoy">Quoted decoy</span></div>
        <div data-testid="last-msg"><span dir="auto" title="Preview decoy">Preview decoy</span></div>
        <span dir="auto" title="Visible primary title">Visible primary title</span>
      </div>
      <div role="row"><div data-testid="quoted-message"><span dir="auto" title="Quote-only decoy">Quote-only decoy</span></div></div>
      <div role="row" data-chat-id="12035550128@s.whatsapp.net"><span dir="auto" title="Direct decoy">Direct decoy</span></div>
      <div role="row" data-contact-id="12035550129"><span dir="auto" title="Contact decoy">Contact decoy</span></div>
      <div role="row" data-is-group="false"><span dir="auto" title="Explicit direct decoy">Explicit direct decoy</span></div>
      <div role="row" data-testid="archived-chats" title="Archived"><span dir="auto" title="Archived">Archived</span></div>
    </div></section>
    </aside>
    <aside><div role="tablist" aria-label="Chat filters" data-testid="chat-filters">${filterButton('Groups', true)}</div></aside>`;

  const filtered = await discoverOpenedPane(groupFilterFixture(true));
  assert.equal(filtered.ready, 'available');
  assert.deepEqual(filtered.scan.groupConversations.map(row => [row.groupJid, row.groupName]), [['12035550127@g.us', 'Verified group']]);
  const expectedNames = ['Same candidate', 'Structural candidate', 'Visible primary title'];
  assert.ok(Array.isArray(filtered.scan.unverifiedGroupNames) && filtered.scan.unverifiedGroupNames.every(name => typeof name === 'string'),
    'Candidates carry a visible name without a binding');
  assert.deepEqual([...filtered.scan.unverifiedGroupNames].sort(), expectedNames,
    'The active Groups filter admits only distinct rendered primary titles and does not derive any JID from a name');
  await page.waitForFunction(() => window.__zhikeWsBackgroundTick().groupDiscovery.state === 'awaiting-commit', undefined, { timeout: 8000 });
  const filteredEvidence = await page.evaluate(() => ({ packets: window.catalogPackets, progress: window.__zhikeWsBackgroundTick().groupDiscovery, clicks: window.syntheticClicks }));
  assert.ok(filteredEvidence.packets.length > 0);
  assert.ok(filteredEvidence.packets.every(packet => !packet.messages?.length && !packet.groupEvents?.length &&
    (packet.conversations || []).every(row => row.conversationKey === '12035550127@g.us')));
  assert.doesNotMatch(JSON.stringify({ initialProgress: filtered.scan.groupDiscovery, ...filteredEvidence }),
    /unverifiedGroupNames|Same candidate|Structural candidate|Visible primary title|decoy|12035550128|12035550129/i,
    'Neither catalog packets nor progress diagnostics carry unverified titles or identity candidates');
  assert.equal(filteredEvidence.clicks, 0, 'Discovery never changes the official filter or opens a chat');

  const namesOnly = await discoverOpenedPane(groupFilterFixture(true, false));
  assert.deepEqual(namesOnly.scan.groupConversations, []);
  assert.deepEqual([...namesOnly.scan.unverifiedGroupNames].sort(), expectedNames,
    'An account with no verified group IDs still receives useful visible names');
  await page.waitForFunction(() => window.__zhikeWsBackgroundTick().groupDiscovery.state === 'complete', undefined, { timeout: 8000 });
  assert.deepEqual(await page.evaluate(() => window.catalogPackets), [], 'Names-only discovery never queues a catalog write');

  const unfiltered = await discoverOpenedPane(groupFilterFixture(false));
  assert.deepEqual(unfiltered.scan.unverifiedGroupNames, ['Structural candidate'],
    'An active Groups button outside the chat list owner cannot classify name-only private rows');

  const ordinary = await discoverOpenedPane(groupFilterFixture(true), 'ordinary');
  await page.evaluate(() => window.__zhikeWsBackgroundTick());
  const ordinaryPackets = await page.evaluate(() => window.catalogPackets);
  assert.doesNotMatch(JSON.stringify({ scan: ordinary.scan, packets: ordinaryPackets }), /unverifiedGroupNames|Same candidate|Structural candidate|Visible primary title/,
    'Ordinary inventory never exposes the dedicated-only group name candidates');

  const invocation = '0123456789abcdef0123456789abcdef';
  const priorRows = '<div role="row"><span dir="auto" title="Prior private row">Prior private row</span></div>';
  const filteredRows = `${verifiedRow}<div role="row"><span dir="auto" title="Filtered name candidate">Filtered name candidate</span></div>`;
  const switchingFilterBar = `<div class="fixture-filter-buttons">
    <div><button type="button" aria-pressed="false">All</button></div>
    <div><button type="button" aria-pressed="true">Unread</button></div>
    <div><button type="button" aria-pressed="false">Groups</button></div>
  </div>`;
  const switchingFixture = `<aside id="side">${switchingFilterBar}
    <section id="pane-side" style="height:120px;overflow-y:auto"><div role="grid" style="min-height:700px">${priorRows}</div></section>
  </aside>`;

  async function installFilterTransitions(changeRows = true) {
    await installDiscoveryFixture(switchingFixture);
    await page.evaluate(({ before, after, changeRows }) => {
      window.syntheticFilterClicks = [];
      window.syntheticFilterRenders = [];
      const controls = document.querySelector('#side .fixture-filter-buttons');
      document.querySelector('#pane-side').scrollTop = 73;
      controls.addEventListener('click', event => {
        const selected = event.target.closest('button[aria-pressed]');
        if (!selected || !controls.contains(selected)) return;
        const label = selected.textContent.trim();
        window.syntheticFilterClicks.push(label);
        for (const chip of controls.querySelectorAll('button[aria-pressed]')) {
          chip.setAttribute('aria-pressed', String(chip === selected));
        }
        if (label === 'Groups' && !changeRows) return;
        // Reproduce a rendering turn where the chip has changed but the old
        // list is still mounted. Both transitions replace the scroll owner.
        setTimeout(() => {
          const previous = document.querySelector('#pane-side');
          const replacement = previous.cloneNode(false);
          replacement.innerHTML = `<div role="grid" style="min-height:700px">${label === 'Groups' ? after : before}</div>`;
          previous.replaceWith(replacement);
          window.syntheticFilterRenders.push(label);
        }, 95);
      });
    }, { before: priorRows, after: filteredRows, changeRows });
  }

  async function waitForExplicitFilterResult() {
    const handle = await page.waitForFunction(token => {
      const result = window.__zhikeWsDiscoverGroupFilter(token);
      return result.switchPending ? false : result;
    }, invocation, { timeout: 10000, polling: 120 });
    const result = await handle.jsonValue();
    await handle.dispose();
    return result;
  }

  async function waitForPriorFilter(expectedRenders) {
    await page.waitForFunction(renderCount => {
      window.__zhikeWsBackgroundTick();
      return document.querySelector('#side button[aria-pressed="true"]')?.textContent.trim() === 'Unread'
        && window.syntheticFilterRenders.length === renderCount
        && window.syntheticFilterRenders.at(-1) === 'Unread'
        && document.querySelector('#pane-side [title="Prior private row"]')
        && document.querySelector('#pane-side')?.scrollTop === 73;
    }, expectedRenders, { timeout: 8000, polling: 120 });
  }

  await installFilterTransitions();
  const { switching, rendering } = await page.evaluate(token => ({
    switching: window.__zhikeWsDiscoverGroupFilter(token), rendering: window.syntheticFilterRenders.length,
  }), invocation);
  assert.equal(switching.supported, true);
  assert.equal(switching.switchPending, true);
  assert.equal(rendering, 0, 'The selected Groups chip can change before its conversation rows render');
  assert.deepEqual(await page.evaluate(() => window.syntheticFilterClicks), ['Groups']);
  const switched = await waitForExplicitFilterResult();
  assert.equal(switched.supported, true);
  assert.deepEqual(switched.groupConversations.map(row => row.groupJid), ['12035550127@g.us']);
  assert.deepEqual(switched.unverifiedGroupNames, ['Filtered name candidate']);
  await page.waitForFunction(scanId => window.catalogPackets.some(packet => packet.scanId === scanId), switched.groupDiscovery.scanId, { timeout: 8000 });
  await waitForPriorFilter(2);
  const restored = await page.evaluate(scanId => ({
    filterClicks: window.syntheticFilterClicks, allClicks: window.syntheticClicks,
    packets: window.catalogPackets.filter(packet => packet.scanId === scanId),
  }), switched.groupDiscovery.scanId);
  assert.deepEqual(restored.filterClicks, ['Groups', 'Unread'], 'Only the official filter and prior selection are clicked');
  assert.equal(restored.allClicks, 2, 'The explicit filter action never clicks a conversation');
  assert.ok(restored.packets.every(packet => packet.groupFilterToken === invocation));
  assert.deepEqual(restored.packets.flatMap(packet => packet.conversations.map(row => row.conversationKey)), ['12035550127@g.us']);
  assert.doesNotMatch(JSON.stringify(restored.packets), /Prior private row|Filtered name candidate|unverifiedGroupNames/);
  const filterPhases = await page.evaluate(scanId => {
    const snapshot = () => window.__zhikeWsBackgroundTick().groupDiscovery.state;
    const awaitingCommit = snapshot();
    window.__zhikeWsAcknowledgeCatalog(scanId);
    return [awaitingCommit, snapshot()];
  }, switched.groupDiscovery.scanId);
  assert.deepEqual(filterPhases, ['awaiting-commit', 'complete']);

  await installFilterTransitions(false);
  assert.equal((await page.evaluate(token => window.__zhikeWsDiscoverGroupFilter(token), invocation)).switchPending, true);
  const stale = await waitForExplicitFilterResult();
  assert.deepEqual(stale, { supported: false, reason: 'group-filter-unverified' },
    'Changing the selected chip without changing the rendered rows does not prove a Groups list');
  await waitForPriorFilter(1);
  const staleEvidence = await page.evaluate(() => ({ clicks: window.syntheticFilterClicks, packets: window.catalogPackets }));
  assert.deepEqual(staleEvidence, { clicks: ['Groups', 'Unread'], packets: [] });

  await installDiscoveryFixture(switchingFixture.replace('<section', `${switchingFilterBar}<section`));
  const ambiguousFilter = await waitForExplicitFilterResult();
  assert.deepEqual(ambiguousFilter, {
    supported: false, reason: 'group-filter-unavailable', filterDiagnostic: 'filter-bar-unverified', filterToolbarDetail: 'controls-conflicting',
  });
  assert.equal(await page.evaluate(() => window.syntheticClicks), 0, 'Ambiguous controls cannot trigger any filter click');

  for (const [purpose, role] of [['ordinary', 'background'], ['group-monitor', 'foreground']]) {
    await installDiscoveryFixture(switchingFixture, purpose, role);
    const unavailable = await page.evaluate(token => window.__zhikeWsDiscoverGroupFilter(token), invocation);
    assert.deepEqual(unavailable, { supported: false, reason: 'group-filter-unavailable' });
    assert.equal(await page.evaluate(() => window.syntheticClicks), 0, 'Only dedicated background collectors may switch the filter');
  }
  await require('./helpers/ws-business-group-list.browser.cjs').verifyBusinessGroupList(page, installDiscoveryFixture);
});

test('Dedicated login discovers real group IDs automatically across two empty accounts', { timeout:60000 }, t =>
  require('./helpers/ws-automatic-group-flow.browser.cjs')(t, {repo,chromium:loadPlaywright().chromium,installSyntheticBridge}));

test('Login a new dedicated number opens one fresh account and drops cancelled login requests', {timeout:45000}, async t => {
  const fixture = await createWsCaptureSidecar({customerQa:true});
  let browser;
  t.after(async () => { try { await browser?.close(); } finally { await fixture.close(); } });
  browser = await loadPlaywright().chromium.launch({
    executablePath:process.env.ZHIKE_TEST_CHROMIUM || (process.platform === 'linux' ? '/usr/bin/chromium' : undefined),
    headless:true, args:['--disable-background-networking','--disable-component-update'],
  });
  const context = await browser.newContext({serviceWorkers:'block'});
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== fixture.origin) return route.abort();
    return url.pathname.startsWith('/api/') ? route.continue({headers:{...route.request().headers(),'x-zhike-api-token':fixture.token}}) : route.continue();
  });
  await context.addInitScript(installSyntheticBridge, fixture.origin);
  const page = await context.newPage();
  page.setDefaultTimeout(7500);
  await page.goto(fixture.origin + '/?synthetic-qa=customer');
  await page.locator('#mainNav').getByRole('button',{name:'专用 WS',exact:true}).click();
  const newNumber = page.getByRole('button',{name:'登录新号码',exact:true});
  await newNumber.waitFor();
  await page.evaluate(() => {
    const host = window.zhikeDesktop;
    const accounts = host.wsAccounts.bind(host);
    window.requestedSlots = [];
    host.wsAccounts = async input => {
      const result = await accounts(input);
      if (input.action !== 'create') return result;
      window.requestedSlots.push(input.account.id);
      await new Promise(resolve => { window.releaseCreated = resolve; });
      window.releaseCreated = null;
      if (window.requestedSlots.length === 1) throw new Error('Simulated lost reply after commit');
      return result;
    };
  });
  await newNumber.evaluate(button => { button.click(); button.click(); });
  await page.waitForFunction(() => typeof window.releaseCreated === 'function');
  const [firstId] = await page.evaluate(() => window.requestedSlots);
  await page.evaluate(() => window.releaseCreated());
  await page.locator('[data-ws-monitor-browser]').waitFor();
  const root = page.locator('.ws-workbench-page[data-ws-module="group-monitor"]');
  assert.equal(await root.getAttribute('data-ws-account-id'),firstId);
  const opened = () => page.evaluate(() => window.__syntheticNativeCalls.filter(call => call.action === 'open-collector').map(call => call.accountId));
  await page.waitForFunction(id => window.__syntheticNativeCalls.some(call => call.action === 'open-collector' && call.accountId === id),firstId);
  const accounts = async () => (await fixture.request('/api/ws/accounts')).body.accounts.filter(row => row.purpose === 'group-monitor');
  assert.deepEqual((await accounts()).map(row => row.id),[firstId]);
  assert.match((await accounts())[0].displayName,/^专用 WS /);
  assert.deepEqual(await opened(),[firstId]);

  await page.getByRole('button',{name:'收起登录页',exact:true}).click();
  await page.locator('.ws-workspace-nav').getByRole('button',{name:/^账号管理/}).click();
  await newNumber.click();
  await page.waitForFunction(() => typeof window.releaseCreated === 'function');
  await page.getByRole('button',{name:'取消登录新号码',exact:true}).click();
  await page.evaluate(() => window.releaseCreated());
  // The account saved before cancellation remains available. Its late response cannot select or open it.
  const secondId = await page.evaluate(() => window.requestedSlots[1]);
  assert.notEqual(secondId,firstId);
  await page.locator(`[data-ws-action="switch-account"][data-account-id="${secondId}"]`).first().waitFor();
  assert.equal(await root.getAttribute('data-ws-account-id'),firstId);
  assert.deepEqual(await opened(),[firstId]);

  await newNumber.click();
  await page.waitForFunction(() => typeof window.releaseCreated === 'function');
  await page.locator(`[data-ws-action="switch-account"][data-account-id="${secondId}"]`).first().click();
  await page.evaluate(() => window.releaseCreated());
  const thirdId = await page.evaluate(() => window.requestedSlots[2]);
  await page.locator(`[data-ws-action="switch-account"][data-account-id="${thirdId}"]`).first().waitFor();
  assert.equal(await root.getAttribute('data-ws-account-id'),secondId);
  assert.deepEqual(await opened(),[firstId]);
  const saved = await accounts();
  assert.equal(new Set(saved.map(account => account.displayName)).size,3);
  assert.deepEqual(saved.map(account => account.id).sort(),[firstId,secondId,thirdId].sort());
  await page.locator('.ws-workspace-nav').getByRole('button',{name:'返回知客',exact:true}).click();
  await page.locator('#mainNav').getByRole('button',{name:'WS 工作台',exact:true}).click();
  await page.locator('.ws-workspace-nav').getByRole('button',{name:/^账号管理/}).click();
  assert.equal(await newNumber.count(),0);
});

test('Current private incremental capture uses production UI events and rejects late ownership updates', { timeout: 45000 }, async t => {
  const fixture = await createWsCaptureSidecar({ customerQa: true });
  let browser;
  t.after(async () => { try { await browser?.close(); } finally { await fixture.close(); } });
  browser = await loadPlaywright().chromium.launch({
    executablePath: process.env.ZHIKE_TEST_CHROMIUM || (process.platform === 'linux' ? '/usr/bin/chromium' : undefined),
    headless: true, args: ['--disable-background-networking', '--disable-component-update'],
  });
  const api = async (route, body, native = false) => {
    const result = await fixture.request(route, { method: body ? 'POST' : 'GET', native, body });
    assert.ok(result.status >= 200 && result.status < 300, route + ' returned ' + JSON.stringify(result));
    return result.body;
  };
  for (const id of ['ordinary-b', 'ordinary-c']) await api('/api/ws/accounts', { id, purpose: 'ordinary', displayName: id });
  await api('/api/ws/accounts', { id: 'incremental-monitor', purpose: 'group-monitor' });
  const context = await browser.newContext({ viewport: { width: 1600, height: 960 }, locale: 'zh-CN', serviceWorkers: 'block' });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== fixture.origin) return route.abort();
    return url.pathname.startsWith('/api/') ? route.continue({ headers: { ...route.request().headers(), 'x-zhike-api-token': fixture.token } }) : route.continue();
  });
  await context.addInitScript(installSyntheticBridge, fixture.origin);
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const openChat = async () => {
    await page.locator('#mainNav').getByRole('button', { name: 'WS 工作台', exact: true }).click();
    await page.locator('.ws-workspace-nav').getByRole('button', { name: /^前台聊天/ }).click();
  };
  const start = () => page.getByRole('button', { name: '开始当前私聊增量采集', exact: true });
  const pause = () => page.getByRole('button', { name: '暂停增量采集', exact: true });
  const status = () => page.locator('[data-ws-visible-incremental] [role="status"]');
  const calls = () => page.evaluate(() => window.__syntheticNativeCalls.filter(call => /visible-incremental$/.test(call.action)));
  const key = '12025550191@s.whatsapp.net';
  await page.goto(fixture.origin + '/?synthetic-incremental=true');
  await openChat();
  assert.equal(await start().count(), 0, 'Production mode stays FROZEN even on the new native bridge');
  await page.goto(fixture.origin + '/?synthetic-qa=customer&synthetic-incremental=true');
  await openChat();
  await page.evaluate(key => { window.__syntheticPresentedChatKey = key; }, key);
  await start().click();
  await pause().waitFor();
  assert.match(await status().innerText(), /当前已读私聊的可见消息/);
  assert.match(await status().innerText(), /等待本机写入确认/);
  assert.doesNotMatch(await status().innerText(), /已写入/);
  assert.ok(await page.getByRole('button', { name: '采集已打开私聊', exact: true }).isDisabled());
  assert.deepEqual((await api('/api/ws/conversations?accountId=default')).conversations, [], 'Starting or queueing cannot invent a committed chat');
  assert.deepEqual((await calls()).map(({ action, accountId, modulePurpose, workspaceRoute, expectedConversationKey }) =>
    ({ action, accountId, modulePurpose, workspaceRoute, expectedConversationKey })), [{ action: 'start-visible-incremental', accountId: 'default', modulePurpose: 'ordinary', workspaceRoute: 'ws-workbench', expectedConversationKey: key }]);

  const scope = { accountId: 'default', modulePurpose: 'ordinary', sessionId: 'synthetic-session-1', kind: 'direct-visible', conversationKey: key };
  const { authority } = await api('/api/ws/ingest/authority', { ...scope, action: 'acquire' }, true);
  const { scan } = await api('/api/ws/ingest/scan', { ...authority, scanId: 'incremental-browser-scan' }, true);
  const packetId = 'incremental-browser-first';
  const saved = await api('/api/ws/ingest/batch', { ...scan, protocol: 'zhike.ws.ingest.batch.v2', packetId,
    capturedAt: new Date().toISOString(), connectorId: 'desktop-webview2', chunkIndex: 0, chunkCount: 1, final: true,
    scope: 'visible-authorized-content', checkpoints: [], groupEvents: [], messages: [{ accountId: 'default', conversationType: 'direct', conversationKey: key,
      externalMessageId: 'false_' + key + '_INCREMENTAL', direction: 'incoming', directionSource: 'class-message-in', bodyAttribution: 'direct-author', body: '增量采集的合成已读内容' }] }, true);
  assert.equal(saved.receipt.complete, true);
  const committed = await page.evaluate(({ key, packetId, accepted }) => {
    const value = window.__syntheticIncrementalPublish('default', { accepted, queued: false, lastCommittedAt: new Date().toISOString() });
    window.__syntheticNativeEmit('sync.updated', { accountId: 'default', conversationKey: key, captureKind: 'direct-visible', background: false,
      packetId, accepted, complete: true, visibleIncrementalCapture: value });
    return value;
  }, { key, packetId, accepted: saved.receipt.accepted });
  await status().getByText(/本次新增写入 1 条/).waitFor();
  const [chat] = (await api('/api/ws/conversations?accountId=default')).conversations;
  await page.locator(`.ws-session-row.active[data-id="${chat.id}"]`).waitFor({ state: 'attached' });
  assert.notEqual(chat.historyLoaded, true, 'A complete visible snapshot is not complete history');

  await pause().click();
  await start().waitFor();
  await page.evaluate(({ key, committed }) => {
    window.__syntheticNativeEmit('ws.status', { accountId: 'default', visibleIncrementalCapture: committed });
    window.__syntheticNativeEmit('sync.updated', { accountId: 'default', conversationKey: key, captureKind: 'direct-visible', background: false,
      packetId: 'late-old-session', complete: true, accepted: 100, visibleIncrementalCapture: committed });
  }, { key, committed });
  assert.equal(await pause().count(), 0, 'An older native revision cannot undo confirmed pause');
  assert.doesNotMatch(await status().innerText(), /100 条/);
  await page.waitForFunction(() => document.querySelector('[data-ws-action="capture-visible-messages"]')?.disabled === false);
  assert.ok(await page.getByRole('button', { name: '采集已打开私聊', exact: true }).isEnabled());

  await page.evaluate(() => { window.__syntheticHoldIncremental = 'start-visible-incremental'; });
  await start().click();
  await page.waitForFunction(() => typeof window.__syntheticReleaseIncremental === 'function');
  await page.locator('#wsTopAccount').selectOption('ordinary-b');
  await page.waitForFunction(() => document.querySelector('#wsTopAccount')?.value === 'ordinary-b' && !!document.querySelector('[data-ws-action="start-visible-incremental"]'));
  await page.evaluate(() => { window.__syntheticHoldIncremental = ''; window.__syntheticReleaseIncremental(); window.__syntheticReleaseIncremental = null; });
  await start().waitFor();
  assert.equal(await pause().count(), 0, 'A pending start result cannot cross the selected account');
  assert.equal(await page.locator('.ws-session-row.active').count(), 0, 'An old receipt must not select a chat for the new account');

  await start().click();
  await pause().waitFor();
  await page.evaluate(() => { window.__syntheticHoldIncremental = 'pause-visible-incremental'; });
  await page.locator('#wsTopAccount').selectOption('default');
  await page.waitForFunction(() => typeof window.__syntheticReleaseIncremental === 'function');
  await page.locator('#wsTopAccount').selectOption('ordinary-c');
  await page.evaluate(() => { window.__syntheticHoldIncremental = ''; window.__syntheticReleaseIncremental(); window.__syntheticReleaseIncremental = null; });
  await page.waitForFunction(() => document.querySelector('#wsTopAccount')?.value === 'ordinary-c' && !!document.querySelector('[data-ws-action="start-visible-incremental"]'));
  assert.equal((await calls()).filter(call => call.action === 'pause-visible-incremental' && call.accountId === 'ordinary-b').length, 1,
    'Overlapping switches share the same pause and the latest account selection wins');

  await start().click();
  await pause().waitFor();
  await page.locator('.ws-workspace-nav').getByRole('button', { name: /^账号管理/ }).click();
  await page.waitForFunction(() => window.__syntheticNativeCalls.some(call => call.action === 'pause-visible-incremental' && call.accountId === 'ordinary-c'));
  assert.equal(await pause().count(), 0, 'Leaving chat pauses native capture and removes its controls');
  await page.locator('.ws-workspace-nav').getByRole('button', { name: /^前台聊天/ }).click();
  await start().click();
  await pause().waitFor();
  const pausedBeforeLeave = (await calls()).filter(call => call.action === 'pause-visible-incremental').length;
  await page.locator('.ws-workspace-nav').getByRole('button', { name: '返回知客', exact: true }).click();
  await page.waitForFunction(before => window.__syntheticNativeCalls.filter(call => call.action === 'pause-visible-incremental').length > before, pausedBeforeLeave);
  await page.locator('#mainNav').getByRole('button', { name: '专用 WS', exact: true }).click();
  assert.equal(await start().count(), 0);
  assert.equal(await pause().count(), 0);
  assert.equal(await page.locator('[data-ws-action="capture-visible-messages"]').count(), 0, 'Dedicated WS owns no private capture controls');
  t.diagnostic('Production handlers verified start/pause, committed cold-chat selection, old status/receipt rejection, two in-flight account switches, subpage/route pause, FROZEN and dedicated isolation');
});

test('Manual private import preserves long source, maps senders and resumes failed batches through real UI', { timeout: 45000 }, async t => {
  const fixture = await createWsCaptureSidecar();
  let browser;
  t.after(async () => { try { await browser?.close(); } finally { await fixture.close(); } });
  const conversationId = 'manual-browser-source';
  const created = await fixture.request('/api/ws/conversations', { method: 'POST', body: { accountId: 'default', id: conversationId, externalId: '12025550199@c.us', title: '合成手动私聊', data: { conversationType: 'direct', isGroup: false } } });
  assert.ok(created.status < 300, JSON.stringify(created));
  browser = await loadPlaywright().chromium.launch({ executablePath: process.env.ZHIKE_TEST_CHROMIUM || '/usr/bin/chromium', headless: true, args: ['--disable-background-networking'] });
  const context = await browser.newContext({ viewport: { width: 1600, height: 1000 }, serviceWorkers: 'block' });
  let batches = 0, rejectBatch = 3, modelCalls = 0;
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== fixture.origin) return route.abort();
    if (url.pathname === '/api/ws/messages/batch' && route.request().method() === 'POST') {
      batches++;
      if (batches === rejectBatch) return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'synthetic interruption' }) });
    }
    if (url.pathname.includes('/ai/') && route.request().method() === 'POST') modelCalls++;
    return url.pathname.startsWith('/api/') ? route.continue({ headers: { ...route.request().headers(), 'x-zhike-api-token': fixture.token } }) : route.continue();
  });
  await context.addInitScript(installSyntheticBridge, fixture.origin);
  const page = await context.newPage(); page.setDefaultTimeout(5000);
  await page.goto(fixture.origin);
  await page.locator('#mainNav').getByRole('button', { name: 'WS 工作台', exact: true }).click();
  await page.locator('.ws-workspace-nav').getByRole('button', { name: /^工具与设置/ }).click();
  await page.getByRole('button', { name: '打开本地工具', exact: true }).click();
  await page.getByText('当前会话：合成手动私聊', { exact: true }).waitFor();
  const editor = page.locator('#wsVisibleChat'), save = page.locator('[data-ws-action="import-visible"]');
  const original = Array.from({ length: 205 }, (_, index) => `[2026/11/27 10:00] ${index % 2 ? 'Bob' : 'Alice'}: record-${index}${index === 204 ? 'x'.repeat(13000) : ''}`).join('\n');
  await editor.fill(original);
  assert.ok(await save.isDisabled(), 'Unknown named senders cannot silently become customer messages');
  await page.locator('[data-ws-import-sender="Alice"]').selectOption('receive');
  await page.locator('[data-ws-import-sender="Bob"]').selectOption('send');
  await save.click();
  await page.waitForFunction(() => document.querySelector('#wsCapturePreview')?.textContent.includes('100/205') && !document.querySelector('[data-ws-action="import-visible"]')?.disabled);
  assert.equal(await editor.inputValue(), original);
  rejectBatch = 0;
  await save.click();
  await page.waitForFunction(() => document.querySelector('#wsCapturePreview')?.textContent.includes('205/205') && !document.querySelector('[data-ws-action="import-visible"]')?.disabled);
  assert.equal(await editor.inputValue(), original);
  const read = await fixture.request('/api/ws/messages?accountId=default&conversationId=' + conversationId + '&limit=500');
  assert.equal(read.body.total, 205);
  assert.equal(read.body.messages.filter(row => row.direction === 'send').length, 102);
  assert.equal(read.body.messages.find(row => row.originalText.startsWith('record-204')).originalText.length, 13010);
  assert.ok(read.body.messages.every(row => row.data.source === 'user-visible-selection'));
  await save.click();
  await page.waitForFunction(() => !document.querySelector('[data-ws-action="import-visible"]')?.disabled);
  assert.equal((await fixture.request('/api/ws/messages?accountId=default&conversationId=' + conversationId)).body.total, 205);
  assert.equal(modelCalls, 0);
});

test('AI review real DOM switches account during detail without leaking stale evidence', { timeout: 20000 }, async t => {
  const browser = await loadPlaywright().chromium.launch({ executablePath: process.env.ZHIKE_TEST_CHROMIUM || '/usr/bin/chromium', headless: true, args: ['--disable-background-networking'] });
  t.after(() => browser.close());
  const page = await browser.newPage(); page.setDefaultTimeout(5000);
  await page.setContent('<main data-ws-workspace-page="ai" data-ws-account-id="A"></main>');
  await page.evaluate(() => {
    window.requests = [];
    window.fetch = async url => {
      window.requests.push(url);
      if (url.includes('/jobs/slow')) return new Promise(resolve => { window.finishDetail = () => resolve({ ok: true, json: async () => ({ evidence: 'A private evidence' }) }); });
      return { ok: true, json: async () => url.includes('suggestions') ? { suggestions: [] } : { jobs: [{ id: 'slow', jobType: 'Synthetic', status: 'completed' }] } };
    };
  });
  await page.addScriptTag({ path: path.join(app, 'modules/ai-review-center-ui.js') });
  await page.locator('[data-stage4-action="detail"]').click();
  await page.waitForFunction(() => typeof window.finishDetail === 'function');
  await page.locator('main').evaluate(element => { element.dataset.wsAccountId = 'B'; });
  await page.getByText('隔离验证 · 账号 B', { exact: true }).waitFor();
  await page.evaluate(() => window.finishDetail());
  await page.waitForFunction(() => window.requests.filter(url => url.includes('accountId=B')).length >= 2);
  assert.doesNotMatch(await page.locator('main').innerText(), /A private evidence/);
  assert.equal(await page.locator('details').count(), 0);
});
