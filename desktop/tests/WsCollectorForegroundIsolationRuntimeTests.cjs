'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const repo = path.resolve(__dirname, '..', '..');
const host = fs.readFileSync(path.join(repo, 'desktop', 'src', 'Zhike.Desktop', 'Views', 'LegacyUiHostPage.xaml.cs'), 'utf8');
const match = host.match(/internal static string BuildWsVisibleCaptureScript\(string accountId\)\s*\{[\s\S]*?return \$\$"""([\s\S]*?)""";/);
assert.ok(match, 'visible WS capture must be a dedicated one-shot script');
const script = match[1].replace(/\{\{encodedAccount\}\}/g, JSON.stringify('default'));
const capture = (expected = '919900000001@c.us', selectionOnly = false) =>
  JSON.parse(vm.runInNewContext(`(${script})(${JSON.stringify(expected)}, ${selectionOnly})`, sandbox));

let scrollWrites = 0;
let scrollEvents = 0;
let clicks = 0;
let focuses = 0;
let messageEnumerations = 0;
const row = {
  getAttribute(name) {
    if (name === 'data-id') return 'chat-foreground';
    if (name === 'data-chat-type') return 'direct';
    if (name === 'role') return 'row';
    return '';
  },
  querySelectorAll() { return []; },
  querySelector() { return null; },
  closest() { return null; },
  scrollIntoView() { scrollWrites += 1; },
  focus() { focuses += 1; },
  click() { clicks += 1; },
  innerText: '前台聊天',
  textContent: '前台聊天',
};
let top = 0;
const container = {
  get scrollTop() { return top; },
  set scrollTop(value) { scrollWrites += 1; top = Number(value) || 0; },
  scrollHeight: 1200,
  clientHeight: 600,
  querySelectorAll() { return [row]; },
  dispatchEvent() { scrollEvents += 1; },
};
let peerJid = '919900000001@s.whatsapp.net';
const header = {
  getAttribute(name) { return name === 'data-id' ? peerJid : ''; },
  querySelector() { return null; },
  textContent: '前台聊天',
};
const messageRow = (id, direction, innerText) => ({
  getAttribute: name => ({ 'data-id': id, 'data-pre-plain-text': '[10:00, 13/11/2026] Customer:' })[name] || '',
  matches: selector => selector === `.message-${direction}`,
  innerText,
});
const message = messageRow('visible-message-1', 'in', '当前打开聊天中的可见消息');
const operatorMessage = messageRow('true_919900000001@c.us_visible-2', 'out', '  原文保留空格\n第二行');
let visibleRows = [message, operatorMessage];
const main = {
  getAttribute() { return ''; },
  querySelector() { return header; },
  querySelectorAll() { messageEnumerations++; return visibleRows; },
  contains(node) { return visibleRows.includes(node); },
};
const document = {
  body: {},
  querySelector(selector) {
    if (selector === '#main') return main;
    if (selector.includes('conversation-header')) return header;
    if (selector.includes('#pane-side') || selector.includes('chat-list') || selector === '[role="grid"]') return container;
    return null;
  },
  querySelectorAll(selector) {
    if (selector.includes('#pane-side') || selector.includes('chat-list') || selector === '[role="grid"]') return [container];
    if (selector.includes('#main [data-testid="msg-container"]')) return [message];
    return [];
  },
};
const sandbox = {
  window: { getSelection() { return { anchorNode: message, focusNode: message, toString() { return message.innerText; } }; } },
  document,
  getComputedStyle(node) { return node.style || {}; },
  Date, JSON, Math, Set, Map, String, Number, Object, Array,
};

const result = capture();
assert.equal(result.collectorRole, 'foreground-on-demand', 'manual foreground capture must identify itself as on-demand');
assert.equal(result.supported, true, 'manual foreground capture must remain available');
assert.equal(result.messages.length, 2);
assert.equal(result.messages[0].externalMessageId, 'visible-message-1');
assert.equal(result.messages[0].direction, 'incoming');
assert.equal(result.messages[0].body, message.innerText);
assert.equal(result.messages[1].externalMessageId, operatorMessage.getAttribute('data-id'));
assert.equal(result.messages[1].direction, 'outgoing');
assert.equal(result.messages[1].body, operatorMessage.innerText);
const selection = capture('', true);
assert.equal(selection.accountId, 'default', 'native selection response identifies the requested account');
assert.equal(selection.conversationKey, result.conversationKey, 'selection and rendered read retain the same chat identity');
assert.equal(selection.text, message.innerText);
assert.equal(messageEnumerations, 1);
assert.equal(capture('919900000123@s.whatsapp.net').code, 'WS_CAPTURE_TARGET_MISMATCH');
assert.equal(messageEnumerations, 1, 'the mismatched chat is rejected before reading its message DOM');
const hiddenMessage = { ...messageRow('hidden-message-id', 'in', ''), style: { visibility: 'hidden' } };
Object.defineProperty(hiddenMessage, 'innerText', { get() { throw new Error('Hidden bodies must not be read'); } });
visibleRows = [message, hiddenMessage, message];
assert.equal(capture().messages.length, 1, 'hidden rows are skipped and identical duplicates are deduplicated');
visibleRows = [message, messageRow('visible-message-1', 'in', 'different original')];
assert.equal(capture().code, 'WS_CAPTURE_MESSAGE_ID_CONFLICT', 'conflicting duplicate message IDs cannot silently lose an original');
visibleRows = [messageRow('foreign-message', '', 'unverified direction')];
assert.equal(capture().code, 'WS_CAPTURE_DIRECTION_UNRESOLVED');
visibleRows = [messageRow('true_919900000002@s.whatsapp.net_foreign', 'out', 'wrong peer')];
assert.equal(capture().code, 'WS_CAPTURE_TARGET_MISMATCH');
visibleRows = [messageRow('', 'in', 'no stable message ID')];
assert.equal(capture().code, 'WS_CAPTURE_MESSAGE_ID_UNRESOLVED');
peerJid = '';
header.textContent = '+91 99000 00001';
assert.equal(capture().code, 'WS_DIRECT_CHAT_REQUIRED', 'a phone-shaped display title cannot prove the peer JID');
assert.equal(scrollWrites, 0, 'foreground collector never writes the visible list scroll position');
assert.equal(scrollEvents, 0, 'foreground collector never dispatches list scroll events');
assert.equal(clicks, 0, 'foreground collector never opens a conversation');
assert.equal(focuses, 0, 'foreground collector never focuses a conversation row');
assert.doesNotMatch(script, /setInterval|scrollTop\s*=|\.click\s*\(/,
  'visible capture never schedules a collector or mutates WhatsApp UI');
assert.equal(sandbox.window.__zhikeVisibleIncrementalGuard, undefined, 'one-shot imports do not install the explicitly authorized incremental guard');

const dispatch = host.slice(host.indexOf('if (action == "identify-visible-direct")'), host.indexOf('if (action == "clear-session")'));
assert.match(dispatch, /#if S5_QA_ISOLATED[\s\S]*S5QaRuntime\.CustomerWorkspaceEnabled && S5QaRuntime\.LiveWhatsAppAllowed/);
assert.match(dispatch, /modulePurpose"\) != WsAccountPurpose\.Ordinary/);
assert.match(dispatch, /workspaceRoute"\) != "ws-workbench"/);
assert.match(dispatch, /#endif\s*return BridgeResponse\.Failure[^;]*"UNSUPPORTED"/);
const preflight = host.slice(host.indexOf('private async Task<BridgeResponse> IdentifyVisibleDirectAsync'), host.indexOf('private async Task<BridgeResponse> ExecuteWsCaptureAsync'));
for (const fence of ['App.WsSessions.IsCurrent', '_routeGeneration', '_shellDocumentGeneration', '_wsGeneration',
  'navigation.ReadyNavigationId == document', 'IsWorkbenchDocument', 'IsWsChatPresented', 'IsAllowedWsPopupNavigation', 'uri.IsDefaultPort',
  '_wsPresentationAccountId == accountId', 'ReferenceEquals(_wsView, session.View)']) assert.ok(preflight.includes(fence), fence);
assert.match(preflight, /ConfirmWsAccountPurposeAsync\(accountId, cancellationToken\) != WsAccountPurpose\.Ordinary \|\| !Current\(\)/);
assert.match(preflight, /await core\.ExecuteScriptAsync[\s\S]*?if \(!Current\(\)\) return ContextChanged\(\);/);
assert.match(preflight, /new \{ supported = true, accountId, conversationKey \}/);
assert.doesNotMatch(preflight, /QueueVisible|Enqueue|CollectorView|expectedConversationKey/);
assert.match(host, /identityPreview && !IsWorkbenchDocument\(args.Source\)/);

console.log('WS foreground isolation runtime: no persistent collector is injected; manual capture is read-only and on-demand');
