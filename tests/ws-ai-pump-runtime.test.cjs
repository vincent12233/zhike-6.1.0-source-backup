'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const repo = path.join(__dirname, '..');
const workbenchPath = path.join(repo, 'resources', 'app', 'modules', 'ws-workbench.js');
const core = require(path.join(repo, 'resources', 'app', 'modules', 'ws-workbench-core.js'));
const originalSource = fs.readFileSync(workbenchPath, 'utf8');
const source = originalSource.replace(
  /\r?\n  boot\(\);\r?\n\}\)\(\);\s*$/,
  `\n  Object.assign(window.__test, {\n    state, handleAction, selectResultAccount, wsWorkspacePageState, loadAccounts, renderAnalysis, loadConversations, refreshCollectionSummary, scheduleAiQueuePump, approveAnalysisForCrm, captureVisibleMessages, refreshCommittedVisibleCapture, cancelAllAiWork, switchAccount, activate, deactivate, connectionAction, stopBackgroundRuntime, analyzeConversation, importVisible, currentDraft, collectionRenderSignature, aiJobIdempotencyKey, fullHistorySourceFingerprint, transcriptDirectionVersion, explicitConversationType, isAutomaticDirectConversation, renderMessageRows, loadedMessageDirectionCounts, translateMessage, render, renderPreservingScroll,\n    getAiPumpState: () => ({ running: Boolean(aiPumpPromise), queued: pendingAiAccounts.size > 0, aborted: Boolean(aiPumpController?.signal?.aborted) })\n  });\n})();`,
);
assert.notEqual(source, originalSource, 'runtime harness must replace boot without changing production source');

let phase = 1;
let aiRequestCount = 0;
let claimCount = 0;
let staleAnalysisWrites = 0;
let crmWrites = 0;
let confirmAllowed = true;
let testTaskDeadline = false;
let aiSignalAborted = false;
let queueReads = 0;
let optedIn = true;
let resolveAiImmediately = false;
let visibleTranscriptFixture = null;
let chunkRun;
let visibleJobPayload = null;
let unreadEligibilityRequests;
let modelFailure = '';
let hostRefreshCount = 0;
let messageBatchWrites = 0;
let messageBatchFailureAt = 0;
const messageBatchInputs = [];
const messageBatchStore = new Map();
let collectionCheckpointWrites = 0;
let messageReads = 0;
let visibleCaptureReply;
let visibleIdentityReply;
let committedInventory;
let nativeCaptureCommitted = false;
const deferredMessageReads = [];
let pendingOpenResponse = null;
let closeBridgePromise = null;
let replaceScrollNodes = false;
const claimedJobIds = [];
const completedJobIds = new Set();
const jobFailures = [];
const bridgeCalls = [];
const notices = [];
const scrollNodes = new Map([
  ['.ws-session-list', { scrollTop: 73, scrollLeft: 2 }],
  ['.ws-message-list', { scrollTop: 41, scrollLeft: 0 }],
  ['.ws-assist-panel', { scrollTop: 99, scrollLeft: 0 }],
  ['.ws-center-panel', { scrollTop: 15, scrollLeft: 0 }],
]);
const view = {
  _html: '',
  set innerHTML(value) {
    this._html = String(value);
    if (replaceScrollNodes) {
      for (const selector of scrollNodes.keys()) scrollNodes.set(selector, { scrollTop: 0, scrollLeft: 0 });
    }
  },
  get innerHTML() { return this._html; },
};

const readConversation = () => ({
  id: 'conv-read',
  conversationType: 'direct',
  isGroup: false,
  externalId: '919900000001@c.us',
  title: 'Read customer',
  unread: false,
  unreadCount: 0,
  updatedAt: phase === 1 ? '2026-11-13T04:30:00.000Z' : '2026-11-13T04:31:00.000Z',
  lastMessageAt: '2026-11-12T10:00:00.000Z',
  lastMessageText: phase === 1 ? 'first message' : 'second message',
  data: {
    conversationType: 'direct',
    historyLoaded: true,
    historyStale: false,
    historyMessageCount: phase === 1 ? 1 : 2,
    directionVersion: 4,
    historyFingerprint: 'history-fp-1',
    lastMessageFingerprint: 'history-fp-1',
  },
});
const unreadConversation = () => ({
  id: 'conv-unread',
  conversationType: 'direct',
  isGroup: false,
  externalId: '+919900000002',
  title: 'Unread customer',
  unread: true,
  unreadCount: 2,
  updatedAt: '2026-11-13T04:30:00.000Z',
  lastMessageText: 'must remain unread',
  collectionStatus: 'skipped_unread',
  data: {
    conversationType: 'direct',
    historyLoaded: true,
    historyMessageCount: 1,
    directionVersion: 4,
    historyFingerprint: 'unread-fp',
    lastMessageFingerprint: 'unread-fp',
  },
});
const groupConversation = () => ({
  id: 'conv-group',
  externalId: '120363000000000000@g.us',
  title: 'Explicit group',
  conversationType: 'group',
  isGroup: true,
  unread: false,
  unreadCount: 0,
  updatedAt: '2026-11-13T04:30:00.000Z',
  data: {
    conversationType: 'group',
    isGroup: true,
    historyLoaded: true,
    historyMessageCount: 1,
    directionVersion: 4,
    historyFingerprint: 'group-fp',
    lastMessageFingerprint: 'group-fp',
  },
});
const messages = () => [
  { id: 'm1', conversationId: 'conv-read', externalId: 'm1', direction: 'receive', originalText: 'Hello', order: 1, sentAt: '2026-11-12T09:00:00.000Z', data: { source: 'ws-webview2', sentAt: '2026-11-12T09:00:00.000Z' } },
  ...(phase === 1 ? [] : [{ id: 'm2', conversationId: 'conv-read', externalId: 'm2', direction: 'send', originalText: 'Welcome', order: 2, sentAt: '2026-11-12T10:00:00.000Z', data: { source: 'ws-webview2', sentAt: '2026-11-12T10:00:00.000Z' } }]),
];
const stats = () => ({ queued: aiRequestCount ? 0 : 2, running: aiRequestCount ? 1 : 0, retryable: 0, completed: 0, failed: 0, total: 2 });
const jobs = () => [
  { id: 'job-group', conversationId: 'conv-group', status: 'queued', payload: { sourceFingerprint: 'group-fp' } },
  { id: 'job-unread', conversationId: 'conv-unread', status: 'queued', payload: { sourceFingerprint: 'unread-fp' } },
  { id: 'job-read', conversationId: 'conv-read', status: 'queued', payload: { sourceFingerprint: 'history-fp-1' } },
];
const run = () => ({ id: 'run-1', accountId: 'default', status: 'running', total: 12, discovered: 12, collecting: 0, completed: phase === 1 ? 2 : 11, analyzed: 0, skipped: 1, failed: 0, retryable: 0, updatedAt: phase === 1 ? '2026-11-13T04:30:00.000Z' : '2026-11-13T04:31:00.000Z' });

function response(payload, status = 200) {
  return Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => payload });
}

async function fetchMock(input, init = {}) {
  const url = new URL(String(input), 'http://127.0.0.1');
  const accountId = url.searchParams.get('accountId') || 'default';
  const method = String(init.method || 'GET').toUpperCase();
  if (unreadEligibilityRequests) {
    unreadEligibilityRequests.push({ method, path: url.pathname, accountId: url.searchParams.get('accountId'),
      conversationId: url.searchParams.get('conversationId'), coverage: url.searchParams.get('coverage') });
    if (url.pathname === '/api/ws/analysis-eligibility') {
      return response({ eligible: false, code: 'WS_UNREAD_MESSAGES', reason: '有未读消息，已暂停分析。' });
    }
  }
  let body = {};
  try { body = init.body ? JSON.parse(init.body) : {}; } catch {}
  if (url.pathname === '/api/ws/accounts/default' && method === 'PATCH') {
    optedIn = body.autoAnalysisEnabled === true;
    return response({ account: { id: 'default', settings: { autoAnalysisEnabled: optedIn, aiEnabled: true } } });
  }
  if (url.pathname === '/api/ws/analysis-transcript' && visibleTranscriptFixture) {
    assert.equal(url.searchParams.get('coverage'), 'visible-authorized-content');
    assert.equal(url.searchParams.get('sourceFingerprint'), 'fixture-committed-scope');
    return response(visibleTranscriptFixture);
  }
  if (url.pathname === '/api/ws/analysis-eligibility') {
    if (visibleTranscriptFixture && url.searchParams.get('coverage') === 'visible-authorized-content')
      return response({ eligible: true, customerId: 'verified-customer', coverage: 'visible-authorized-content', sourceFingerprint: 'fixture-committed-scope', directionVersion: 4 });
    const id = url.searchParams.get('conversationId');
    return response(id === 'conv-read'
      ? { eligible: true, customerId: 'verified-customer', sourceFingerprint: 'history-fp-1' }
      : { eligible: false, code:'WS_UNREAD_MESSAGES', reason:'Unread' });
  }
  if (url.pathname === '/api/ws/analysis-candidates') {
    queueReads += 1;
    return response({ candidates: completedJobIds.has('job-read') || accountId !== 'default' ? [] :
      [groupConversation(), unreadConversation(), readConversation()].map(conversation => ({ conversation })) });
  }
  if (accountId === 'secondary') {
    if (url.pathname === '/api/ws/conversations') return response({ conversations: [] });
    if (url.pathname === '/api/ws/collection-runs') return response({ run: null });
    if (url.pathname === '/api/ws/followup-alerts') return response({ alerts: [] });
    if (url.pathname === '/api/ws/ai-jobs') return response({ jobs: [], stats: { queued: 0, running: 0, retryable: 0, completed: 0, failed: 0, total: 0 } });
  }
  if (url.pathname === '/api/ws/conversations' && method === 'GET') {
    if (url.searchParams.has('directKey')) {
      assert.equal(accountId, 'default');
      assert.equal(url.searchParams.get('directKey'), '919900000003@s.whatsapp.net');
      return committedInventory;
    }
    return response({ conversations: [readConversation(), unreadConversation(), groupConversation()] });
  }
  if (url.pathname === '/api/ws/collection-runs' && method === 'GET') return response({ run: run() });
  if (url.pathname === '/api/ws/workspace/audit') return response({ accountId, rows: [], page: 1, pageCount: 1 });
  if (url.pathname === '/api/collection-overview/ordinary-results') return response({ accounts: [], totals: {} });
  if (method === 'PATCH' && ['/api/ws/collection-runs', '/api/ws/collection-items'].includes(url.pathname)) collectionCheckpointWrites += 1;
  if (url.pathname === '/api/ws/followup-alerts') return response({ alerts: [] });
  if (url.pathname === '/api/ws/messages' && method === 'GET') {
    messageReads += 1;
    if (deferredMessageReads.length) return deferredMessageReads.shift();
    if (chunkRun) return response({ messages: chunkRun.messages, total: chunkRun.messages.length, hasMore: false });
    const rows = messages();
    if (nativeCaptureCommitted && accountId === 'default' && url.searchParams.get('conversationId') === 'conv-read') {
      rows.push({ id: 'native-capture-send', direction: 'send', originalText: '我已收到\n谢谢' });
      rows.push({ id: 'native-capture-receive', direction: 'receive', originalText: '这是原文\n请查收' });
    }
    return response({ messages: rows, total: rows.length, hasMore: false });
  }
  if (url.pathname === '/api/ws/messages/batch' && method === 'POST') {
    messageBatchWrites += 1;
    messageBatchInputs.push(body);
    if (messageBatchWrites === messageBatchFailureAt) throw new Error('synthetic batch interruption');
    let inserted = 0;
    const stored = body.messages.map(message => {
      const existed = messageBatchStore.has(message.externalId);
      if (!existed) { inserted++; messageBatchStore.set(message.externalId, { ...message, id: 'local-import-' + message.externalId }); }
      return { ...messageBatchStore.get(message.externalId), existed };
    });
    return response({ messages: stored, inserted, existed: stored.length - inserted });
  }
  if (url.pathname === '/api/ws/analyses' && method === 'GET') return response({ analyses: chunkRun?.saved ? [chunkRun.saved] : [] });
  if (url.pathname === '/api/ws/analyses' && method === 'POST') {
    staleAnalysisWrites += 1;
    if (chunkRun) {
      chunkRun.saved = { id: 'chunk-analysis', conversationId: body.conversationId, accountId: body.accountId, result: body.result };
      return response(chunkRun.saved);
    }
    return response({ id: 'analysis-saved', accountId: body.accountId, conversationId: body.conversationId, job: { id: body.jobId } });
  }
  if (url.pathname === '/api/ws/crm-sync') {
    assert.equal(body.reviewed, true);
    assert.equal(body.analysisId, 'analysis-saved');
    crmWrites += 1;
    return response({ ok: true, customer: { id: 'verified-customer' } });
  }
  if (url.pathname === '/api/ws/ai-jobs' && method === 'GET') {
    if (url.searchParams.has('status')) queueReads += 1;
    return response(url.searchParams.has('status') ? { jobs: jobs().filter(item => !completedJobIds.has(item.id)), stats: stats() } : { jobs: [], stats: stats() });
  }
  if (url.pathname === '/api/ws/ai-jobs' && method === 'POST') {
    const action = String(body.action || '');
    const requested = jobs().find(item => item.id === body.jobId || item.conversationId === body.conversationId) || jobs().find(item => item.id === 'job-read');
    if (!action) {
      if (visibleTranscriptFixture) visibleJobPayload = body.payload;
      if (chunkRun) {
        chunkRun.keys.push(body.idempotencyKey);
        if (chunkRun.saved) return response({ job: { ...requested, status: 'completed', analysisId: chunkRun.saved.id } });
      }
      return response({ job: requested, stats: stats() });
    }
    if (chunkRun && action === 'claim') return response({ claimed: true, job: { ...requested, leaseToken: 'fixture-lease', payload: { checkpoint: chunkRun.checkpoints.at(-1) } } });
    if (chunkRun && action === 'checkpoint') chunkRun.checkpoints.push(body);
    if (action === 'claim') { claimCount += 1; claimedJobIds.push(requested.id); return response({ claimed: true, job: { ...requested, status: 'running', leaseToken:'fixture-lease' }, stats: { ...stats(), queued: 0, running: 1 } }); }
    if (action === 'fail') {
      jobFailures.push(body);
      return response({ job: { ...requested, status: 'retryable' }, stats: { ...stats(), queued: 0, running: 0, retryable: 1 } });
    }
    if (action === 'checkpoint') return response({ job: { ...requested, payload: body }, stats: stats() });
    if (action === 'sync-complete') { completedJobIds.add(requested.id); return response({ job: { ...requested, status: 'completed' }, stats: { ...stats(), running: 0, completed: 1 } }); }
  }
  if (url.pathname === '/api/ws/collection-items' && method === 'GET') return response({ items: [] });
  if (url.pathname === '/api/ws/settings') return response({ enabled: true, receive: true, send: true, showOriginal: true, targetLanguage: '中文', sendLanguage: '自动识别', aiEnabled: true, autoAnalysisEnabled: optedIn });
  if (url.pathname === '/api/ws/replies') return response({ replies: [] });
  if (url.pathname === '/api/ws/hot-chat/profile/diagnostics') return response({ profile: null });
  return response({});
}

const documentStub = {
  documentElement: { dataset: {} },
  hidden: false,
  body: { classList: { add() {}, remove() {}, toggle() {} } },
  addEventListener() {},
  querySelector(selector) {
    if (selector === '#viewContainer') return view;
    if (selector === '#crumbCurrent') return { textContent: '' };
    return scrollNodes.get(selector) || null;
  },
  querySelectorAll() { return []; },
};
const storage = new Map([['zhike.ws.foreground-tabs.v1', JSON.stringify(['default', 'secondary'])]]);
const host = {
  state: { view: 'ws-workbench', customers: [] },
  esc: value => String(value ?? ''),
  toast(message) { notices.push(message); },
  getStateVersion: () => 1,
  flushStateWrites: async () => {},
  refreshState: async () => { hostRefreshCount += 1; },
};
const windowStub = {
  ZhikeWsCore: core,
  ZhikeWsBusinessPages: require('../resources/app/modules/ws-business-pages.js'),
  ZhikeHotChatProfile: {},
  ZhikeWsCrmSync: { shouldAutoSync: () => false },
  __zhikeRegistryHost: host,
  __test: {},
  location: { origin: 'http://127.0.0.1' },
  addEventListener() {},
  dispatchEvent() {},
  confirm: () => confirmAllowed,
  zhikeDesktop: {
    ws: async payload => {
      bridgeCalls.push(payload);
      if (payload.action === 'open' && pendingOpenResponse) {
        const pending = pendingOpenResponse;
        pendingOpenResponse = null;
        return pending;
      }
      if ((payload.action === 'close' || payload.action === 'clear-session') && closeBridgePromise) return closeBridgePromise;
      if (payload.action === 'identify-visible-direct') return visibleIdentityReply;
      if (payload.action === 'capture-visible-messages') return visibleCaptureReply;
      return { accountId: payload.accountId, status: '已连接' };
    },
    wsAccounts: async () => ({ accounts: [] }),
  },
  zhikeAI: {
    status: async () => ({ configured: true, providerName: 'test' }),
    request: async (payload, options = {}) => {
      aiRequestCount += 1;
      assert.equal(payload.context.conversationId, 'conv-read', 'unread job must be skipped without AI analysis');
      if (modelFailure) throw new Error(modelFailure);
      if (resolveAiImmediately) return { text: JSON.stringify({ summary: 'manual analysis success', confidence: 0.91, profileFacts: {}, intent: 'follow-up' }), providerName: 'test', model: 'test-model' };
      return new Promise((resolve, reject) => {
        const signal = options.signal;
        const cancel = () => {
          aiSignalAborted = true;
          const error = new Error('desktop bridge cancelled (ai.request)');
          error.code = 'CANCELLED';
          reject(error);
        };
        if (signal?.aborted) cancel();
        else signal?.addEventListener('abort', cancel, { once: true });
      });
    },
  },
};
let nextIntervalId = 1;
const activeIntervals = new Map();
const sandbox = {
  window: windowStub,
  document: documentStub,
  localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, String(value)) },
  console,
  fetch: fetchMock,
  URL,
  AbortController,
  DOMException,
  CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init?.detail; } },
  Headers,
  setTimeout: (callback, delay) => setTimeout(callback, testTaskDeadline && delay === core.WS_ANALYSIS_LIMITS.taskTimeoutMs ? 25 : delay),
  clearTimeout,
  setInterval: (callback, delay) => { const id = nextIntervalId++; activeIntervals.set(id, { callback, delay }); return id; },
  clearInterval: id => { activeIntervals.delete(id); },
  queueMicrotask,
  requestAnimationFrame: callback => setTimeout(() => callback(Date.now()), 0),
  getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
  ResizeObserver: class { observe() {} disconnect() {} },
  MutationObserver: class { observe() {} disconnect() {} },
  confirm: () => true,
};
windowStub.window = windowStub;
vm.runInNewContext(fs.readFileSync(path.join(repo, 'resources/app/modules/collection-overview.js'), 'utf8'), sandbox);
vm.runInNewContext(source, sandbox, { filename: 'ws-workbench.js' });
const runtime = windowStub.__test;

runtime.state.active = true;
runtime.state.backgroundActive = true;
runtime.state.wsWorkspaceView = 'chat';
runtime.state.activeAccountId = 'default';
runtime.state.accountLoadSequence = 1;
runtime.state.accounts = [{ id: 'default', displayName: 'Default', status: '未连接', settings: { autoAnalysisEnabled: true } }, { id: 'secondary', displayName: 'Secondary', status: '未连接' }];
runtime.state.currentConversationId = 'conv-read';
runtime.state.conversationSelectionManual = true;
runtime.state.conversations = [readConversation(), unreadConversation(), groupConversation()];
runtime.state.messages = messages();
runtime.state.historyCoverage = { loaded: 1, total: 1, complete: true };
runtime.state.collectionRun = run();
runtime.state.wsStatus = '未连接';
runtime.state.loading = false;
runtime.state.aiEnabled = true;

const productionMessages = runtime.state.messages;
runtime.state.messages = [
  { id: 'legacy-native', direction: 'receive', originalText: 'legacy native direction', data: { source: 'ws-webview2', directionVersion: 3, directionSource: 'class-message-in' } },
  { id: 'native-missing-source', direction: 'receive', originalText: 'native direction without evidence', data: { source: 'ws-webview2', directionVersion: 4 } },
  { id: 'verified-send', direction: 'send', originalText: 'verified operator reply', data: { source: 'ws-webview2', directionVersion: 4, directionSource: 'class-message-out' } },
  { id: 'verified-receive', direction: 'receive', originalText: 'verified customer reply', data: { source: 'ws-webview2', directionVersion: 4, directionSource: 'class-message-in' } },
  { id: 'mismatched-tail-source', direction: 'send', originalText: 'direction evidence mismatch', data: { source: 'ws-webview2', directionVersion: 4, directionSource: 'icon-tail-in' } },
  { id: 'manual-send', direction: 'send', originalText: 'manual operator reply', data: { source: 'manual-import' } },
];
const directionHtml = runtime.renderMessageRows();
const renderedMessage = id => {
  const markerAt = directionHtml.indexOf(`data-message-id="${id}"`);
  assert.notEqual(markerAt, -1, `${id} must be rendered`);
  const start = directionHtml.lastIndexOf('<article', markerAt);
  const end = directionHtml.indexOf('</article>', markerAt);
  return directionHtml.slice(start, end + '</article>'.length);
};
assert.match(renderedMessage('legacy-native'), /direction-pending[\s\S]*发言方向待核实/, 'legacy native direction is neutral until v4 recollection');
assert.doesNotMatch(renderedMessage('legacy-native'), /客户发来|我发送/, 'legacy native card must not imply an unverified speaker');
assert.match(renderedMessage('native-missing-source'), /direction-pending[\s\S]*发言方向待核实/, 'native v4 metadata without explicit DOM direction evidence remains unverified');
assert.match(renderedMessage('verified-send'), /ws-message-row send[\s\S]*我发送/, 'v4 outgoing native message renders as operator');
assert.match(renderedMessage('verified-receive'), /ws-message-row receive[\s\S]*客户发来/, 'v4 incoming native message renders as customer');
assert.match(renderedMessage('mismatched-tail-source'), /direction-pending[\s\S]*发言方向待核实/, 'mismatched source and stored direction remain untrusted in the UI');
assert.match(renderedMessage('manual-send'), /ws-message-row send[\s\S]*我发送/, 'manual/file imports retain their explicit direction');
runtime.render();
assert.match(view.innerHTML, /当前已加载：我方 2 · 客户 1 · 待核实 3/, 'message heading reports only the directions in the currently loaded rows');
runtime.state.messages = productionMessages;

const sameHistoryKey = runtime.aiJobIdempotencyKey({ id: 'conv-read' }, { text: 'same transcript', sourceFingerprint: 'source-v1' });
assert.equal(runtime.aiJobIdempotencyKey({ id: 'conv-read' }, { text: 'same transcript', sourceFingerprint: 'source-v1' }), sameHistoryKey, 'same authoritative history remains idempotent');
assert.notEqual(runtime.aiJobIdempotencyKey({ id: 'conv-read' }, { text: 'same transcript', sourceFingerprint: 'source-v2' }), sameHistoryKey, 'same text with a new authoritative source cannot reuse the old completed job');
assert.notEqual(runtime.aiJobIdempotencyKey({ id: 'conv-read' }, { text: 'same transcript', sourceFingerprint: 'source-v1', customerId:'new-customer' }), sameHistoryKey, 'a new customer link cannot reuse a task from the previous owner');
assert.equal(runtime.fullHistorySourceFingerprint({ conversationType: 'direct', data: { conversationType: 'direct', historyLoaded: true, directionVersion: 3, historyFingerprint: 'old-fp', lastMessageFingerprint: 'old-fp' } }), '', 'pre-v4 histories with unverified directions cannot enter automatic AI');
assert.equal(runtime.fullHistorySourceFingerprint({ conversationType: 'direct', data: { conversationType: 'direct', historyLoaded: true, directionVersion: 4, historyFingerprint: 'v4-fp', lastMessageFingerprint: 'v4-fp' } }), 'v4-fp', 'direction-v4 history with matching authoritative fingerprints is eligible');
assert.equal(runtime.fullHistorySourceFingerprint(groupConversation()), '', 'an explicit group conversation never enters automatic AI even with complete v4 history');
assert.equal(runtime.explicitConversationType(groupConversation()), 'group');
assert.equal(runtime.isAutomaticDirectConversation(readConversation()), true);
assert.equal(core.conversationType({ externalId: '919900000001@lid' }), 'direct', 'individual LID metadata is an authoritative direct-chat signal');
assert.equal(core.conversationType({ externalId: '120363000000000000@g.us', conversationType: 'direct' }), 'group', 'group JID wins over conflicting direct metadata');
assert.equal(core.detectChatImportType('[13/11/2026, 10:00] Alice: one\n[13/11/2026, 10:01] Bob: two\n[13/11/2026, 10:02] Carol: three').reason, 'multiple-senders');
assert.equal(core.detectChatImportType('[13/11/2026, 10:00] Alice: one\n[13/11/2026, 10:01] Bob: two').reason, 'insufficient-group-evidence', 'two-party exports remain compatible with manual personal import');
assert.equal(runtime.transcriptDirectionVersion({ data: { directionVersion: 4 } }, 'v4-fp'), 4, 'verified native history records its direction contract in analysis metadata');
assert.equal(runtime.transcriptDirectionVersion({ data: { directionVersion: 4 } }, ''), 0, 'manual imports without an authoritative native fingerprint remain supported without claiming direction-v4 provenance');
assert.equal((originalSource.match(/analysis\.transcriptInfo\s*=\s*\{\s*\.\.\.transcript/g) || []).length, 1, 'saved automatic and manual analyses must both retain the transcript direction metadata');

const timeout = ms => new Promise((_, reject) => setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms));
const waitFor = async (predicate, ms = 500) => {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > ms) throw new Error('condition was not reached in time');
    await new Promise(resolve => setTimeout(resolve, 5));
  }
};

(async () => {
  const priorMessages = runtime.state.messages;
  const priorAi = aiRequestCount;
  runtime.state.messages = [{id:'cleared-body',direction:'receive',originalText:'STALE-CLEARED-ORIGINAL',translatedText:'STALE-CLEARED-TRANSLATION',translationStatus:'failed',data:{source:'retention-cleared',retentionClearedAt:'2026-11-27T10:00:00Z'}}];
  const clearedHtml = runtime.renderMessageRows();
  assert.match(clearedHtml,/正文与译文已由人工清理/);
  assert.doesNotMatch(clearedHtml,/STALE-CLEARED|translate-message/);
  assert.deepEqual(JSON.parse(JSON.stringify(runtime.loadedMessageDirectionCounts())),{send:0,receive:0,pending:0});
  await runtime.translateMessage('cleared-body');
  assert.equal(aiRequestCount,priorAi); assert.equal(runtime.state.translationBusy.size,0);
  runtime.state.messages = priorMessages;
  const blockedRefresh = await Promise.race([runtime.refreshCollectionSummary(), timeout(250)]);
  assert.equal(blockedRefresh.code, 'COLLECTION_CAPABILITY_BLOCKED');
  const blockedPump = await runtime.scheduleAiQueuePump({ accountId: 'default' }, { explicit: true });
  assert.equal(blockedPump.code, 'AI_AUTOMATION_FROZEN', 'old opt-in cannot start the production consumer');
  assert.equal(aiRequestCount, 0);
  assert.equal(queueReads, 0, 'the frozen consumer does not open the automatic candidate queue');
  await runtime.loadConversations();
  assert.equal(claimCount, 0, 'reading saved history must never start a paid model');

  confirmAllowed = false;
  assert.equal((await runtime.analyzeConversation()).cancelled, true, 'manual analysis asks before using the provider');
  assert.equal(aiRequestCount, 0);
  confirmAllowed = true;
  const analysisBeforeDisabling = runtime.analyzeConversation();
  await waitFor(() => aiRequestCount === 1);
  assert.equal(runtime.state.collectionRefreshing, false, 'a manual AI request does not hold the collection refresh lock');
  assert.equal(claimCount, 1, 'only the read conversation is claimed');
  assert.deepEqual(claimedJobIds, ['job-read']);
  assert.equal(runtime.state.conversations.some(item => item.id === 'conv-group'), false, 'explicit groups are omitted from the personal workbench list');

  const previousSignature = runtime.collectionRenderSignature();
  runtime.state.wsWorkspaceView = 'collection';
  await runtime.handleAction('collector-panel', { dataset: { collectorPanel: 'results' } });
  runtime.selectResultAccount('tasks', 'default');
  await waitFor(() => runtime.wsWorkspacePageState('collection').taskData?.run?.completed === 2);
  assert.match(view.innerHTML, /<dt>列表已同步<\/dt><dd>2\/12<\/dd>/);
  runtime.state.wsWorkspaceView = 'chat';
  runtime.render();
  assert.equal(bridgeCalls.some(call => call.action === 'open'), false, 'manual analysis on an open chat never opens a native session');
  runtime.deactivate();
  host.state.view = 'customers';
  view.innerHTML = 'CUSTOMER_PAGE';
  assert.equal(runtime.state.active, false, 'leaving WS hides only the visible route');
  assert.equal(bridgeCalls.at(-1).action, 'hide', 'leaving the route hides the native view');
  assert.equal(runtime.state.backgroundActive, true, 'leaving WS preserves the manual-session lifetime');
  assert.equal(runtime.state.aiBusy, true, 'route leave does not abort a pending manual analysis');
  assert.equal(aiSignalAborted, false);

  phase = 2;
  assert.equal((await Promise.race([runtime.refreshCollectionSummary(), timeout(250)])).code, 'COLLECTION_CAPABILITY_BLOCKED');
  assert.equal(runtime.state.collectionRun.completed, 2, 'blocked refresh preserves saved progress');
  assert.equal(runtime.state.messages.length, 1, 'blocked refresh does not invent collected messages');
  await runtime.loadConversations();
  assert.equal(runtime.state.collectionRun.completed, 11, 'explicit history refresh loads saved progress during manual analysis');
  assert.equal(runtime.state.messages.length, 2, 'saved history refresh remains usable during manual analysis');
  assert.equal(runtime.state.historyCoverage.loaded, 2, 'history metadata refreshes with the saved messages');
  assert.notEqual(runtime.collectionRenderSignature(), previousSignature, 'history and collection progress both affect the render signature');
  assert.equal(view.innerHTML, 'CUSTOMER_PAGE', 'reading saved data never overwrites the non-WS page');

  runtime.state.wsWorkspaceView = 'collection';
  runtime.activate();
  await waitFor(() => view.innerHTML.includes('<dt>列表已同步</dt><dd>11/12</dd>'));
  assert.match(view.innerHTML, /data-ws-workspace-page="collection"/);
  assert.equal(runtime.state.aiBusy, true);
  assert.equal(claimCount, 1);
  assert.equal(aiRequestCount, 1, 'restoring saved progress cannot start another analysis');
  runtime.deactivate();
  runtime.state.wsWorkspaceView = 'chat';

  let releaseOldPresentation;
  pendingOpenResponse = new Promise(resolve => { releaseOldPresentation = resolve; });
  runtime.activate();
  assert.equal(runtime.state.active, true);
  assert.equal(runtime.state.backgroundActive, true);
  assert.equal(activeIntervals.size, 1, 'returning to WS maintains one safety poller');
  await waitFor(() => bridgeCalls.some(call => call.action === 'open'));
  runtime.activate();
  assert.equal(activeIntervals.size, 1, 'repeated route activation cannot duplicate the poller');
  assert.deepEqual(bridgeCalls.filter(call => call.action === 'open').map(call => call.accountId), ['default'],
    'chat re-entry presents the selected account once without reopening from repeated activation');
  assert.equal(bridgeCalls.some(call => call.action === 'reload'), false, 're-entry does not reload the native session');
  assert.doesNotMatch(view.innerHTML, /data-collection-fold="tasks"/, 'collection diagnostics belong to the results page');

  const collectionTimer = [...activeIntervals.values()].find(item => item.delay === 12000);
  assert.equal(typeof collectionTimer?.callback, 'function');
  runtime.deactivate();
  host.state.view = 'tasks';
  documentStub.hidden = true;
  const captureCallsBeforeHiddenTick = bridgeCalls.filter(call => call.action === 'capture-visible-messages').length;
  collectionTimer.callback();
  assert.equal((await runtime.refreshCollectionSummary({ background: true })).code, 'COLLECTION_CAPABILITY_BLOCKED');
  assert.equal(runtime.state.backgroundActive, true, 'a hidden route retains the manual session');
  assert.equal(bridgeCalls.filter(call => call.action === 'capture-visible-messages').length, captureCallsBeforeHiddenTick, 'the hidden poll never captures the current chat');
  assert.equal(queueReads, 0, 'the hidden poll does not start the frozen AI queue');
  documentStub.hidden = false;
  runtime.activate();
  releaseOldPresentation({ accountId: 'default', status: '连接失败', detail: '已离开页面的结果' });
  await waitFor(() => bridgeCalls.filter(call => call.action === 'open').length === 2);
  await waitFor(() => runtime.state.wsStatus === '已连接');
  const previousScrollNode = scrollNodes.get('.ws-session-list');
  replaceScrollNodes = true;
  runtime.renderPreservingScroll();
  replaceScrollNodes = false;
  assert.notEqual(scrollNodes.get('.ws-session-list'), previousScrollNode, 'fixture replaces pane nodes during redraw');
  assert.equal(scrollNodes.get('.ws-session-list').scrollTop, 73, 'conversation list scroll is restored after a redraw');
  assert.equal(scrollNodes.get('.ws-session-list').scrollLeft, 2);
  assert.equal(scrollNodes.get('.ws-message-list').scrollTop, 41, 'message list scroll is restored after a redraw');

  await Promise.race([runtime.refreshCollectionSummary(), timeout(250)]);
  assert.equal((await runtime.analyzeConversation()).disabled, true, 'an in-flight manual analysis prevents a duplicate manual request');
  assert.equal(aiRequestCount, 1, 'refresh and re-entry do not start a duplicate model request');
  assert.equal(claimCount, 1, 'refresh and re-entry do not claim the same job twice');
  assert.equal(runtime.state.collectionRefreshing, false, 'the manual analysis never holds the refresh lock');

  runtime.state.aiEnabled = false;
  await runtime.cancelAllAiWork();
  assert.equal((await analysisBeforeDisabling).cancelled, true);
  assert.equal(aiSignalAborted, true, 'disabling AI aborts the pending model request');
  assert.equal(runtime.state.backgroundActive, true, 'disabling AI preserves the foreground session');
  await Promise.race([runtime.refreshCollectionSummary(), timeout(250)]);
  assert.equal(runtime.state.collectionRefreshing, false, 'refresh remains unlocked while AI is disabled');

  aiSignalAborted = false;
  runtime.state.aiEnabled = true;
  const defaultOpensBeforeSwitch = bridgeCalls.filter(call => call.accountId === 'default' && call.action === 'open').length;
  const analysisBeforeSwitch = runtime.analyzeConversation();
  await waitFor(() => aiRequestCount === 2);
  assert.equal(await Promise.race([runtime.switchAccount('secondary'), timeout(500)]), true, runtime.state.error);
  await analysisBeforeSwitch;
  assert.equal(aiSignalAborted, true, 'switching accounts cancels the manual request');
  assert.equal(staleAnalysisWrites, 0);
  assert.equal(crmWrites, 0);
  assert.equal(runtime.state.activeAccountId, 'secondary');
  assert.equal(runtime.state.collectionRefreshing, false);
  assert.equal(runtime.state.listSyncBusy, false);
  assert.equal(aiRequestCount, 2, 'only explicitly requested eligible chats reach the model');
  assert.deepEqual(claimedJobIds, ['job-read', 'job-read']);
  assert.equal(bridgeCalls.filter(call => call.accountId === 'default' && call.action === 'open').length, defaultOpensBeforeSwitch,
    'analysis and switching away do not reopen the previous account');

  await runtime.switchAccount('default');
  resolveAiImmediately = true;
  const saved = await runtime.analyzeConversation();
  assert.equal(saved.ok, true, saved.reason);
  assert.equal(staleAnalysisWrites, 1);
  assert.equal(crmWrites, 0, 'a saved analysis cannot change CRM prior to review');
  confirmAllowed = false;
  await runtime.approveAnalysisForCrm();
  assert.equal(crmWrites, 0);
  confirmAllowed = true;
  await runtime.approveAnalysisForCrm();
  assert.equal(crmWrites, 1);
  assert.equal(hostRefreshCount, 1, 'explicit review refreshes shared CRM state');
  assert.equal(aiRequestCount, 3, 'returning to the account permits exactly one new explicit request');
  assert.deepEqual(claimedJobIds, ['job-read', 'job-read', 'job-read'], 'only the selected and eligible private chat is claimed');

  runtime.state.conversations = [...runtime.state.conversations, groupConversation()];
  runtime.state.currentConversationId = 'conv-group';
  runtime.state.messages = [{ id: 'gm1', direction: 'receive', originalText: 'group text', data: { source: 'ws-webview2' } }];
  assert.equal((await runtime.analyzeConversation()).pending, true, 'manual analysis explicitly rejects a group conversation');
  assert.equal(aiRequestCount, 3, 'manual group analysis makes no provider request');
  runtime.state.currentConversationId = 'conv-read';
  runtime.state.messages = messages();

  const requestsBeforeImport = aiRequestCount;
  const writesBeforeImport = messageBatchWrites;
  const nativeRequestCount = () => bridgeCalls.filter(call => call.action === 'capture-visible-messages').length;
  const captureRequestsBefore = nativeRequestCount();
  const beforeCheckpointWrites = collectionCheckpointWrites;
  for (const conversationId of ['conv-group', 'conv-unread']) {
    runtime.state.currentConversationId = conversationId;
    await runtime.captureVisibleMessages();
  }
  assert.equal(nativeRequestCount(), captureRequestsBefore, 'Group conversations and displayed phone numbers cannot authorize native capture');
  runtime.state.currentConversationId = 'conv-read';
  runtime.currentDraft().captureText = '人工草稿保留';
  runtime.state.captureDirection = 'send';
  const captureReply = { supported: true, queued: true, accountId: 'default', conversationKey: '919900000001@s.whatsapp.net', packetId: 'capture-a', count: 2 };
  const receipt = { accountId: 'default', packetId: captureReply.packetId, conversationKey: captureReply.conversationKey, captureKind: 'direct-visible', background: false, accepted: 2 };
  const readsBeforeQueue = messageReads;
  visibleCaptureReply = captureReply;
  await runtime.captureVisibleMessages();
  const sentCapture = bridgeCalls.findLast(call => call.action === 'capture-visible-messages');
  assert.equal(sentCapture.expectedConversationKey, '919900000001@c.us');
  assert.equal(Object.hasOwn(sentCapture, 'conversationId'), false);
  assert.match(notices.at(-1), /2 条可见消息加入本机队列，等待写入/);
  assert.equal(messageReads, readsBeforeQueue, 'Durably queued work is not a committed receipt');
  assert.equal(runtime.currentDraft().captureText, '人工草稿保留');
  assert.equal(runtime.state.captureDirection, 'send');

  const queuedNoticeCount = notices.length;
  await runtime.refreshCommittedVisibleCapture({ ...receipt, accountId: 'secondary' });
  await runtime.refreshCommittedVisibleCapture({ ...receipt, packetId: 'foreign-chat', conversationKey: '919900000002@c.us' });
  await runtime.refreshCommittedVisibleCapture({ ...receipt, background: true });
  assert.equal(notices.length, queuedNoticeCount);
  assert.equal(messageReads, readsBeforeQueue);
  nativeCaptureCommitted = true;
  await runtime.refreshCommittedVisibleCapture(receipt);
  assert.match(notices.at(-1), /已写入本机/);
  assert.equal(runtime.state.messages.find(message => message.id === 'native-capture-send')?.originalText, '我已收到\n谢谢');
  assert.equal(runtime.state.messages.find(message => message.id === 'native-capture-send')?.direction, 'send');
  assert.equal(runtime.state.messages.find(message => message.id === 'native-capture-receive')?.originalText, '这是原文\n请查收');
  assert.equal(runtime.state.messages.find(message => message.id === 'native-capture-receive')?.direction, 'receive');
  assert.equal(runtime.state.historyCoverage.complete, false, 'A visible receipt cannot establish complete history');

  const olderRows = Array.from(runtime.state.messages);
  const newerRows = [...olderRows, { id: 'second-capture-row', direction: 'receive', originalText: '后一次采集' }];
  let resolveOlderRead;
  deferredMessageReads.push(new Promise(resolve => { resolveOlderRead = resolve; }));
  const earlierRefresh = runtime.refreshCommittedVisibleCapture({ ...receipt, packetId: 'earlier-receipt' });
  deferredMessageReads.push(response({ messages: newerRows, total: newerRows.length, hasMore: false }));
  await runtime.refreshCommittedVisibleCapture({ ...receipt, packetId: 'later-receipt' });
  assert.equal(runtime.state.messages.some(message => message.id === 'second-capture-row'), true);
  resolveOlderRead(response({ messages: olderRows, total: olderRows.length, hasMore: false }));
  await earlierRefresh;
  assert.equal(runtime.state.messages.some(message => message.id === 'second-capture-row'), true, 'a slow earlier receipt must not replace the newer message snapshot');

  visibleCaptureReply = { ...captureReply, conversationKey: '919900000002@c.us', packetId: 'foreign-result' };
  await runtime.captureVisibleMessages();
  assert.match(notices.at(-1), /尚未确认当前会话/);
  let releaseCapture;
  visibleCaptureReply = new Promise(resolve => { releaseCapture = resolve; });
  const pendingCapture = runtime.captureVisibleMessages();
  await runtime.refreshCommittedVisibleCapture({ ...receipt, packetId: 'capture-before-reply' });
  const committedNoticeCount = notices.length;
  releaseCapture({ ...captureReply, packetId: 'capture-before-reply' });
  await pendingCapture;
  assert.equal(notices.length, committedNoticeCount, 'An early commit is not downgraded to queued');
  visibleCaptureReply = new Promise(resolve => { releaseCapture = resolve; });
  const returningCapture = runtime.captureVisibleMessages();
  runtime.state.currentConversationId = 'conv-unread';
  runtime.currentDraft().captureText = '另一个会话的草稿';
  releaseCapture({ ...captureReply, packetId: 'capture-after-switch' });
  await returningCapture;
  assert.equal(notices.length, committedNoticeCount, 'A queued response cannot report success for a newly selected chat');
  assert.equal(runtime.currentDraft().captureText, '另一个会话的草稿');
  runtime.state.currentConversationId = 'conv-read';
  assert.equal(runtime.currentDraft().captureText, '人工草稿保留');
  assert.equal(messageBatchWrites, writesBeforeImport, 'Native capture never calls the renderer text importer');
  assert.equal(collectionCheckpointWrites, beforeCheckpointWrites, 'Native capture never applies a renderer checkpoint');
  assert.equal(aiRequestCount, requestsBeforeImport, 'Native capture and receipt refresh do not call the AI provider');
  // First contact in the customer pilot has no local conversation id. Only a
  // native commit and a unique, account-scoped server row may select it.
  const previousConversations = runtime.state.conversations;
  const newKey = '919900000003@s.whatsapp.net';
  const newChat = { id: 'conv-new', accountId: 'default', externalId: '919900000003@c.us', unreadCount: 0, data: { conversationType: 'direct' } };
  const newReceipt = packetId => ({ ...receipt, packetId, conversationKey: newKey });
  const newQueue = packetId => ({ ...captureReply, packetId, conversationKey: newKey });
  const pilotInventory = (rows = [newChat]) => { committedInventory = response({ conversations: rows }); };
  runtime.state.customerQaWorkspace = true;
  runtime.state.conversations = [];
  runtime.state.currentConversationId = '';
  runtime.state.conversationSelectionManual = false;
  runtime.render();
  assert.match(view.innerHTML, /class="ws-toolbar-actions">[\s\S]*?采集已打开私聊<\/button>/);
  visibleIdentityReply = { supported: true, accountId: 'default', conversationKey: newKey };
  visibleCaptureReply = newQueue('pilot-late');
  await runtime.captureVisibleMessages();
  assert.equal(bridgeCalls.findLast(call => call.action === 'capture-visible-messages').expectedConversationKey, newKey);
  assert.equal(runtime.state.currentConversationId, '', 'No renderer-created conversation before the durable receipt');
  pilotInventory();
  await runtime.refreshCommittedVisibleCapture({ ...newReceipt('pilot-late'), accountId: 'secondary' });
  await runtime.refreshCommittedVisibleCapture(newReceipt('pilot-unrelated'));
  assert.equal(runtime.state.currentConversationId, '', 'Unrelated receipts cannot bind the visible chat');
  await runtime.refreshCommittedVisibleCapture(newReceipt('pilot-late'));
  assert.equal(runtime.state.currentConversationId, newChat.id);
  assert.equal(runtime.state.conversationSelectionManual, false, 'Native selection keeps future visible captures usable');

  runtime.state.conversations = previousConversations;
  runtime.state.currentConversationId = 'conv-read'; // default list selection is a different peer
  let confirmQueueStarted;
  const queueStarted = new Promise(resolve => { confirmQueueStarted = resolve; });
  let finishEarlyQueue;
  visibleCaptureReply = { then(resolve) { finishEarlyQueue = resolve; confirmQueueStarted(); } };
  const earlyPilot = runtime.captureVisibleMessages();
  await queueStarted;
  await runtime.refreshCommittedVisibleCapture(newReceipt('pilot-early'));
  assert.equal(runtime.state.currentConversationId, 'conv-read', 'Early durable event needs the matching queue token');
  finishEarlyQueue(newQueue('pilot-early'));
  await earlyPilot;
  assert.equal(runtime.state.currentConversationId, 'conv-new', 'A different automatically selected old peer is replaced after commit');

  runtime.state.currentConversationId = 'conv-read';
  runtime.state.conversationSelectionManual = true;
  const beforeManual = bridgeCalls.length;
  visibleCaptureReply = newQueue('pilot-mismatch');
  await runtime.captureVisibleMessages();
  assert.equal(bridgeCalls.slice(beforeManual).some(call => call.action === 'identify-visible-direct'), false);
  assert.equal(bridgeCalls.findLast(call => call.action === 'capture-visible-messages').expectedConversationKey, readConversation().externalId);
  assert.match(notices.at(-1), /尚未确认当前会话/);
  assert.equal(runtime.state.currentConversationId, 'conv-read');

  runtime.state.conversationSelectionManual = false;
  for (const [packetId, rows] of [
    ['pilot-foreign', [{ ...newChat, accountId: 'secondary' }]],
    ['pilot-unread', [{ ...newChat, unreadCount: 1 }]],
    ['pilot-ambiguous', [newChat, { ...newChat, id: 'duplicate' }]],
    ['pilot-group', [{ ...newChat, data: { conversationType: 'group', isGroup: true }, conversationType: 'group', isGroup: true }]],
  ]) {
    visibleCaptureReply = newQueue(packetId);
    await runtime.captureVisibleMessages();
    pilotInventory(rows);
    await runtime.refreshCommittedVisibleCapture(newReceipt(packetId));
    assert.equal(runtime.state.currentConversationId, 'conv-read', packetId);
  }
  visibleCaptureReply = newQueue('pilot-user-switched');
  await runtime.captureVisibleMessages();
  let finishInventory;
  committedInventory = new Promise(resolve => { finishInventory = resolve; });
  const lateInventory = runtime.refreshCommittedVisibleCapture(newReceipt('pilot-user-switched'));
  runtime.state.conversationSelectionManual = true;
  finishInventory(await response({ conversations: [newChat] }));
  await lateInventory;
  assert.equal(runtime.state.currentConversationId, 'conv-read', 'Choosing a local chat during the lookup wins');
  runtime.state.conversationSelectionManual = false;
  pilotInventory();
  visibleCaptureReply = newQueue('pilot-replaced');
  await runtime.captureVisibleMessages();
  visibleCaptureReply = newQueue('pilot-current');
  await runtime.captureVisibleMessages();
  await runtime.refreshCommittedVisibleCapture(newReceipt('pilot-replaced'));
  assert.equal(runtime.state.currentConversationId, 'conv-read', 'An older request cannot bind the current capture');
  const beforeInvalid = nativeRequestCount();
  const accountGeneration = runtime.state.accountLoadSequence;
  let finishIdentity;
  visibleIdentityReply = new Promise(resolve => { finishIdentity = resolve; });
  const oldIdentity = runtime.captureVisibleMessages();
  runtime.state.accountLoadSequence++;
  finishIdentity({ supported: true, accountId: 'default', conversationKey: newKey });
  await oldIdentity;
  assert.equal(nativeRequestCount(), beforeInvalid, 'A returned identity is stale after switching away and back to the same account');
  runtime.state.accountLoadSequence = accountGeneration;
  for (const identity of [
    { supported: false, error: '请先阅读' },
    { supported: true, accountId: 'secondary', conversationKey: newKey },
    { supported: true, accountId: 'default', conversationKey: '12345678@g.us' },
  ]) {
    visibleIdentityReply = identity;
    await runtime.captureVisibleMessages();
  }
  assert.equal(nativeRequestCount(), beforeInvalid, 'Unconfirmed, foreign and group identities never trigger a message capture');
  assert.equal(messageBatchWrites, writesBeforeImport, 'The pilot never submits a renderer transcript');
  assert.equal(aiRequestCount, requestsBeforeImport, 'The first-use button never invokes the model');
  runtime.state.customerQaWorkspace = false;
  runtime.state.conversationSelectionManual = true;
  runtime.state.conversations = previousConversations;
  runtime.state.currentConversationId = 'conv-read';
  runtime.state.messages = messages();
  committedInventory = null;
  runtime.currentDraft().captureText = '[13/11/2026, 10:00] Alice: one\n[13/11/2026, 10:01] Bob: two\n[13/11/2026, 10:02] Carol: three';
  await runtime.importVisible();
  assert.equal(messageBatchWrites, writesBeforeImport, 'group exports are stopped before writing to a private conversation');
  runtime.currentDraft().captureText = '[13/11/2026, 10:00] Alice created this group';
  await runtime.importVisible();
  assert.equal(messageBatchWrites, writesBeforeImport, 'a WhatsApp group system marker blocks the import before writing');
  runtime.currentDraft().captureText = '[13/11/2026, 10:00] Alice: hello\n[13/11/2026, 10:01] Bob: welcome';
  await runtime.importVisible();
  assert.equal(messageBatchWrites, writesBeforeImport, 'Named senders require explicit direction mapping before saving');
  runtime.currentDraft().captureSenderDirections = { Alice: 'receive', Bob: 'send' };
  await runtime.importVisible();
  assert.equal(messageBatchWrites, writesBeforeImport + 1, 'A two-party export is importable after explicit sender confirmation');
  assert.deepEqual(messageBatchInputs.at(-1).messages.map(row => row.direction), ['receive', 'send']);
  assert.match(runtime.currentDraft().captureText, /Alice: hello/, 'Successful import retains original input for inspection');
  const longText = 'x'.repeat(13000);
  const importText = Array.from({ length: 205 }, (_, index) => `[2026/11/13 10:00] 客户: record-${index + 1}${index === 204 ? longText : ''}`).join('\n');
  runtime.currentDraft().captureText = importText;
  const importStart = messageBatchWrites;
  messageBatchFailureAt = importStart + 3;
  await runtime.importVisible();
  assert.equal(runtime.currentDraft().captureText, importText, 'Partial failure retains every original character');
  assert.equal(runtime.currentDraft().captureImport.committed, 100, 'Only acknowledged batches advance progress');
  assert.match(runtime.state.error, /100\/205/);
  const firstChunk = messageBatchInputs[importStart];
  messageBatchFailureAt = 0;
  await runtime.importVisible();
  assert.equal(runtime.currentDraft().captureImport.committed, 205, 'All messages beyond the old 200 limit are saved');
  assert.equal(messageBatchInputs[importStart + 3].fingerprint, firstChunk.fingerprint, 'Retry uses identical batch identity');
  assert.equal(messageBatchStore.size, 207, 'Retry never duplicates acknowledged messages');
  assert.equal([...messageBatchStore.values()].find(row => row.originalText.startsWith('record-205')).originalText, 'record-205' + longText, 'Long messages are saved intact');
  assert.equal(runtime.currentDraft().captureText, importText, 'Success does not destroy the source draft');
  assert.ok(messageBatchInputs.every(batch => batch.messages.length <= 50));
  assert.ok(messageBatchInputs.every(batch => batch.messages.every(row => row.data.source === 'user-visible-selection')), 'Manual imports never claim native authorization');
  runtime.currentDraft().captureText = '[2026/11/13 11:00] 客户: 重复原文\n[2026/11/13 11:00] 客户: 重复原文';
  await runtime.importVisible();
  const repeated = messageBatchInputs.at(-1).messages;
  assert.notEqual(repeated[0].externalId, repeated[1].externalId, 'Two identical messages in the same minute retain distinct occurrences');
  assert.equal(messageBatchStore.size, 209);
  await runtime.importVisible();
  assert.equal(messageBatchStore.size, 209, 'Retry preserves repeated occurrences without duplicating them');
  const beforeOversize = messageBatchWrites;
  runtime.currentDraft().captureText = '客户: ' + 'x'.repeat(128001);
  await runtime.importVisible();
  assert.equal(messageBatchWrites, beforeOversize, 'Oversize input is rejected before any write, never truncated');
  assert.match(notices.at(-1), /未截断/);
  runtime.currentDraft().captureText = '';
  console.log('manual import runtime: explicit sender mapping, 205 records, 13k body, partial interruption/retry/idempotency, retained source, oversize refusal and no AI passed');
  assert.equal(aiRequestCount, requestsBeforeImport);

  modelFailure = 'AI provider temporarily unavailable';
  const failed = await runtime.analyzeConversation();
  assert.equal(failed.ok, false);
  assert.equal(failed.reason, modelFailure);
  assert.equal(notices.at(-1), modelFailure, 'manual model errors are visible');
  assert.equal(jobFailures.at(-1).error, modelFailure, 'model errors retain a retryable job');
  assert.equal(runtime.state.aiBusy, false, 'the manual retry control is available again after failure');
  assert.equal(runtime.state.collectionRefreshing, false, 'a model failure does not lock refresh');
  modelFailure = '';
  resolveAiImmediately = false;
  aiSignalAborted = false;
  testTaskDeadline = true;
  const timedOut = await runtime.analyzeConversation();
  assert.equal(timedOut.cancelled, true, 'a total task deadline terminates the actual renderer analysis');
  assert.equal(aiSignalAborted, true, 'the abort signal reaches the provider');
  assert.equal(staleAnalysisWrites, 1, 'a timed-out analysis is never persisted as success');
  assert.equal(crmWrites, 1);
  testTaskDeadline = false;

  aiSignalAborted = false;
  const requestsBeforeClose = aiRequestCount;
  const analysisBeforeClose = runtime.analyzeConversation();
  await waitFor(() => aiRequestCount === requestsBeforeClose + 1);
  let rejectCloseBridge;
  closeBridgePromise = new Promise((resolve, reject) => { rejectCloseBridge = reject; });
  const closeAction = runtime.connectionAction('close');
  await waitFor(() => !runtime.state.backgroundActive && aiSignalAborted);
  assert.equal(bridgeCalls.at(-1).action, 'close');
  assert.equal(activeIntervals.size, 0, 'Close cancels every timer while the native request remains pending');
  rejectCloseBridge(new Error('native close timeout'));
  await closeAction;
  closeBridgePromise = null;
  assert.equal((await analysisBeforeClose).cancelled, true, 'Close cancels the pending manual analysis even when native Close fails');
  assert.equal(runtime.state.backgroundActive, false, 'a failed native Close cannot revive the background runtime');
  assert.equal(activeIntervals.size, 0, 'failed native Close leaves timers cleared');
  assert.equal(staleAnalysisWrites, 1, 'a close-time result never writes a new analysis');
  assert.equal(crmWrites, 1, 'a close-time result never writes CRM');

  runtime.state.backgroundActive = true;
  runtime.state.loading = true;
  runtime.state.accountsLoading = true;
  runtime.state.accountBusy = true;
  runtime.stopBackgroundRuntime();
  assert.equal(runtime.state.loading, false, 'shutdown clears an interrupted conversation load');
  assert.equal(runtime.state.accountsLoading, false, 'shutdown clears an interrupted account load');
  assert.equal(runtime.state.accountBusy, false, 'shutdown clears an interrupted account switch');

  runtime.state.aiEnabled = false;
  const nativeOpens = bridgeCalls.filter(call => call.action === 'open').length;
  await runtime.connectionAction('open');
  assert.equal(bridgeCalls.filter(call => call.action === 'open').length, nativeOpens + 1, 'explicit Open restores the native session');
  assert.equal(runtime.state.backgroundActive, true, 'explicit Open restores the session lifetime after an interrupted startup');
  assert.equal(activeIntervals.size, 1, 'explicit Open restores one poller');
  assert.equal(runtime.state.collectionRefreshing, false);
  assert.equal(bridgeCalls.some(call => ['discover-conversations', 'collect-all-read', 'start-group-monitor', 'configure-group-monitor', 'configure-ws-groups', 'configure-vip-groups'].includes(call.action)), false,
    'manual session actions cannot invoke a blocked collection command');
  assert.equal(queueReads, 0);
  assert.deepEqual({ ...runtime.getAiPumpState() }, { running: false, queued: false, aborted: false });
  runtime.stopBackgroundRuntime();
  assert.equal(activeIntervals.size, 0);
  assert.equal(runtime.state.backgroundActive, false);

  // The same user action can analyze a committed visible range without claiming full history.
  const partialConversation = readConversation();
  partialConversation.data.historyLoaded = false;
  runtime.state.conversations = [partialConversation];
  runtime.state.currentConversationId = partialConversation.id;
  runtime.state.aiEnabled = true;
  resolveAiImmediately = true;
  const row = { ...messages()[0], accountId: 'default', conversationId: partialConversation.id };
  visibleTranscriptFixture = { total: 1, messages: [row], coverage: 'visible-authorized-content', sourceFingerprint: 'fixture-committed-scope', directionVersion: 4 };
  // The view still shows a read chat, while the authoritative state has received new unread messages.
  const beforeUnread = { aiRequestCount, claimCount, crmWrites, staleAnalysisWrites };
  for (const selected of [readConversation(), partialConversation]) {
    runtime.state.conversations = [selected];
    unreadEligibilityRequests = [];
    const denied = await runtime.analyzeConversation();
    assert.equal(denied.ok, false);
    assert.equal(denied.pending, true);
    assert.equal(notices.at(-1), '有未读消息，已暂停分析。');
    assert.deepEqual(unreadEligibilityRequests, [{
      method: 'GET', path: '/api/ws/analysis-eligibility', accountId: 'default', conversationId: selected.id,
      coverage: selected.data.historyLoaded ? null : 'visible-authorized-content',
    }], 'a fresh unread decision stops transcript reads, queue jobs, analyses and CRM calls');
    assert.deepEqual({ aiRequestCount, claimCount, crmWrites, staleAnalysisWrites }, beforeUnread);
  }
  unreadEligibilityRequests = null;
  const beforeVisible = { aiRequestCount, messageReads, crmWrites };
  const partial = await runtime.analyzeConversation();
  assert.equal(partial.ok, true, partial.reason);
  assert.equal(visibleJobPayload.coverage, visibleTranscriptFixture.coverage);
  assert.equal(visibleJobPayload.customerId, 'verified-customer');
  assert.equal(visibleJobPayload.historyComplete, false);
  assert.equal(partial.analysis.transcriptInfo.sourceFingerprint, visibleTranscriptFixture.sourceFingerprint);
  assert.equal(partial.analysis.transcriptInfo.historyComplete, false);
  assert.equal(aiRequestCount, beforeVisible.aiRequestCount + 1);
  assert.equal(messageReads, beforeVisible.messageReads, 'the provider uses only the committed selection');
  assert.equal(crmWrites, beforeVisible.crmWrites, 'CRM changes require existing review');
  visibleTranscriptFixture.messages = [{ ...row, accountId: 'secondary' }];
  const invalidScope = await runtime.analyzeConversation();
  assert.equal(invalidScope.ok, false);
  assert.equal(aiRequestCount, beforeVisible.aiRequestCount + 1, 'cross-account rows cannot reach the provider');
  windowStub.zhikeDesktop.wsAccounts = async () => ({ accounts:[{ id:'default', purpose:'ordinary' }], customerQaWorkspace:true });
  await runtime.loadAccounts();
  assert.equal(runtime.state.customerQaWorkspace, true, 'pilot capability comes from the native account inventory');
  runtime.state.conversations = [readConversation()];  // an older full import must not supersede the pilot capture
  runtime.state.currentConversationId = partialConversation.id;
  const beforeLocal = { aiRequestCount, messageReads, crmWrites, claimCount };
  windowStub.zhikeAI.status = () => assert.fail('offline pilot must not consult an AI provider');
  const authored = { ...row, id:'customer-evidence', direction:'receive', originalText:'我的职业是数据工程师。',
    data:{ bodyAttribution:'direct-author' } };
  visibleTranscriptFixture.messages = [authored];
  const proposal = await runtime.analyzeConversation();
  assert.equal(proposal.ok, true, proposal.reason);
  assert.equal(visibleJobPayload.feature, 'ws-visible-local-facts');
  assert.equal(visibleJobPayload.coverage, 'visible-authorized-content');
  assert.equal(proposal.analysis.providerName, '本机原文提取');
  assert.equal(proposal.analysis.profileFacts.occupation.value, '数据工程师');
  assert.match(runtime.renderAnalysis(), /原文「我的职业是数据工程师。」/);
  assert.match(runtime.renderAnalysis(), /data-ws-action="approve-analysis-crm"/);
  assert.equal(crmWrites, beforeLocal.crmWrites, 'creating a local proposal leaves the dossier untouched');
  await runtime.approveAnalysisForCrm();
  assert.equal(crmWrites, beforeLocal.crmWrites + 1, 'explicit review uses the existing CRM sync');
  assert.equal(aiRequestCount, beforeLocal.aiRequestCount);
  assert.equal(messageReads, beforeLocal.messageReads);
  assert.equal(claimCount, beforeLocal.claimCount + 1);
  visibleTranscriptFixture.messages = [{ ...authored, data:{} }];
  const noProof = await runtime.analyzeConversation();
  assert.equal(noProof.emptyFacts, true, 'unattributed rows cannot be locally analyzed');
  assert.equal(runtime.state.analysisMeta, null, 'stale review button is cleared');
  assert.equal(claimCount, beforeLocal.claimCount + 1, 'no job for absent evidence');
  visibleTranscriptFixture = null;

  runtime.state.customerQaWorkspace = false;
  runtime.state.conversations = [readConversation()];
  chunkRun = { keys: [], checkpoints: [], messages: Array.from({ length: 4 }, (_, i) => ({
    id: 'chunk-row-' + i, order: i, direction: 'receive',
    originalText: ('record-' + i + ' ').repeat(1000) + (i === 1 ? 'I work as an Engineer.' : ''),
  })) };
  const segmentCalls = [];
  let interruptThird = true;
  windowStub.zhikeAI.status = async () => ({ configured: true });
  windowStub.zhikeAI.request = async ({ input, context }) => {
    const segment = context.chunkNumber || 'synthesis';
    segmentCalls.push(segment);
    if (segment === 3 && interruptThird) throw new Error('synthetic interruption at segment 3');
    const proof = segment === 2 && input.includes('I work as an Engineer.');
    return { text: JSON.stringify({ summary: 'part ' + segment, confidence: 0.9, profileFacts: proof ? {
      occupation: { state: 'known', value: 'Engineer', confidence: 0.95, evidence: 'I work as an Engineer.', sourceRole: 'customer' },
    } : {} }) };
  };
  const interrupted = await runtime.analyzeConversation();
  assert.equal(interrupted.reason, 'synthetic interruption at segment 3');
  assert.equal(chunkRun.saved, undefined);
  assert.deepEqual(chunkRun.checkpoints.map(item => item.completedChunks), [1, 2]);
  const writesBeforeResume = staleAnalysisWrites;
  interruptThird = false;
  const resumed = await runtime.analyzeConversation();
  assert.equal(resumed.ok, true, resumed.reason);
  assert.deepEqual(segmentCalls, [1, 2, 3, 3, 4, 'synthesis']);
  assert.deepEqual(chunkRun.checkpoints.map(item => [item.completedChunks, item.chunkCount]), [[1,4], [2,4], [3,4], [4,4]]);
  assert.equal(chunkRun.saved.result.profileFacts.occupation.value, 'Engineer');
  assert.equal(chunkRun.saved.result.transcriptInfo.historyComplete, true);
  assert.equal(chunkRun.saved.result.transcriptInfo.analyzedChunks, 4);
  assert.equal((await runtime.analyzeConversation()).ok, true);
  assert.deepEqual(segmentCalls, [1, 2, 3, 3, 4, 'synthesis'], 'a completed replay makes no new model calls');
  assert.equal(chunkRun.keys.length, 3);
  assert.equal(new Set(chunkRun.keys).size, 1);
  assert.equal(staleAnalysisWrites, writesBeforeResume + 1);
  assert.equal(queueReads, 0);

  process.stdout.write('WS AI runtime: frozen scheduling, manual analysis and review, remounted progress, four-chunk checkpoint recovery, idempotent completion and native session lifecycle passed.\n');
})().catch(error => {
  runtime.deactivate();
  runtime.stopBackgroundRuntime();
  console.error(error);
  process.exitCode = 1;
});
