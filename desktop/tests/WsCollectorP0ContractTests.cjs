'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { assertDurableWsCaptureHandoff } = require('./ws-capture-handoff-contract.cjs');

const repo = path.resolve(__dirname, '..', '..');
const host = fs.readFileSync(path.join(repo, 'desktop', 'src', 'Zhike.Desktop', 'Views', 'LegacyUiHostPage.xaml.cs'), 'utf8');
const api = fs.readFileSync(path.join(repo, 'desktop', 'src', 'Zhike.Desktop', 'Services', 'ApiClient.cs'), 'utf8');
const queue = fs.readFileSync(path.join(repo, 'desktop', 'src', 'Zhike.Desktop', 'Services', 'LocalQueue.cs'), 'utf8');
const match = host.match(/internal static string BuildWsCollectorScript\(string accountId\)\s*\{[\s\S]*?return \$\$"""([\s\S]*?)""";/);
assert.ok(match, 'WS collector raw script must remain embedded in the native host');
const script = match[1].replace(/\{\{encodedAccount\}\}/g, JSON.stringify('default'));
assert.doesNotThrow(() => new Function(script), 'embedded collector must remain valid JavaScript');

assert.match(script, /container\.scrollTop\s*=\s*0/, 'all-list and history scans must begin at the physical top');
assert.match(script, /matchesCurrentConversation|waitForConversationIdentity/, 'collector must verify the opened chat before assigning messages');
assert.match(script, /HISTORY_TOP_QUIET_MS\s*=\s*4000/, 'history completion must require the four-second top quiet window');
assert.match(script, /isHistoryTopBusy/, 'an explicit history loader must block a full-history acknowledgement');
assert.match(script, /lastHistoryGrowthAt/, 'message or scroll-height growth must restart the top quiet window');
assert.doesNotMatch(script, /topStableRounds/, 'the former three-poll heuristic must not acknowledge slow-loading history');
assert.match(script, /before\s*>=\s*max\s*-\s*1/, 'the final virtualized list window must be rendered before completion');
assert.match(script, /historyLoaded:\s*isFinal/, 'only the final message packet may claim complete history');
assert.match(script, /unreadCount:\s*Number\(row\.unreadCount\s*\|\|\s*0\)/, 'every history packet must preserve authoritative unread state');
assert.match(script, /order:\s*Number\(item\.order/, 'collector transport must preserve a monotonic message order');
assert.match(script, /parseMessageTimestamp/, 'collector must parse the original WhatsApp message timestamp');
assert.match(script, /HISTORY_BODY_LIMIT\s*=\s*128000/, 'full message bodies must support the 128,000-character boundary');
assert.match(script, /rawText/, 'history capture must preserve multiline message text');
assert.doesNotMatch(script, /body:\s*clean\(item\.body\)\.slice\(0,\s*6000\)/, 'full-history transport must not collapse or truncate message bodies');
assert.match(script, /read-history-body-too-large/, 'oversized bodies must leave a retryable checkpoint instead of claiming completion');
assert.match(script, /checkpointMatches/, 'completed unchanged conversations must be skipped after restart');
assert.match(script, /scheduleIncrementalReadHistory/, 'list changes must schedule incremental history collection');
assert.match(script, /uncertainUnread/, 'unknown unread state must be skipped conservatively');
assert.match(script, /resolveMessageDirection/, 'incoming/outgoing roles must come from explicit DOM evidence');
assert.match(script, /current\s*=\s*current\.parentElement/, 'direction lookup must walk through inner wrappers to the outer WhatsApp bubble');
assert.match(script, /depth\s*<\s*12/, 'direction ancestor traversal must remain bounded');
assert.match(script, /\^\(\?:true\|false\)_/, 'direction lookup must inspect explicit WhatsApp data-id prefixes at every ancestor');
assert.match(script, /read-history-direction-unresolved/, 'unknown direction must keep the conversation retryable instead of defaulting to customer');
const groupIdentityCode = script.slice(script.indexOf('const groupMonitorCurrentIdentity ='), script.indexOf('const groupMonitorEventType ='));
const groupCatalogCode = script.slice(script.indexOf('const groupCatalogJid ='), script.indexOf('const isDiscoverableGroup ='));
const visibilityCode = script.slice(script.indexOf('const discoveryNodeVisible ='), script.indexOf('const listContainer ='));
const paneProofCode = script.slice(script.indexOf('const groupDiscoveryHeaderSelector ='), script.indexOf('const openedPaneMessagesSelector ='));
const memberIdentityCode = script.slice(script.indexOf('const groupMonitorMemberIdentity ='), script.indexOf('const groupMonitorHash ='));
const identityProbes = new Function('document', 'clean', 'rowNodes', 'groupMonitorTarget', 'groupMonitorState', 'window', 'captureSessionId',
  'verifiedCurrentOpenedGroupMessageQuorum', 'verifiedMonitorRow',
  groupCatalogCode + visibilityCode + paneProofCode + groupIdentityCode
  + memberIdentityCode + 'return { groupMonitorCurrentIdentity, groupMonitorMemberIdentity };');
const node = (attributes, children = [], innerText = '') => ({
  getAttribute: key => attributes[key] || '', querySelectorAll: () => children, contains: other => children.includes(other), innerText,
});
let header = node({ title: '12080007@g.us', 'aria-label': '12080007@g.us' }, [], '12080007@g.us');
let headerOwners = [];
const main = { ...node({}), querySelectorAll: selector => selector.startsWith('header,') ? [header, ...headerOwners] : [] };
const target = { groupJid:'12080007@g.us', targetGrantEpoch:1 };
const { groupMonitorCurrentIdentity, groupMonitorMemberIdentity } = identityProbes({ querySelector: () => main, querySelectorAll: selector => selector === '#main' ? [main] : [] },
  value => String(value ?? '').trim(), () => [], jid => jid === target.groupJid ? target : null, { visit:{ target } },
  { __zhikeWsCaptureSession:'fixture-group-document' }, 'fixture-group-document', () => null, () => null);
assert.equal(groupMonitorCurrentIdentity().jid, '', 'editable group labels carry no group authority');
headerOwners = [node({ 'data-testid':'conversation-info-header', 'data-jid': '12080008@g.us' })];
header = node({ 'data-group-id': '12080007@g.us' }, headerOwners);
assert.equal(groupMonitorCurrentIdentity().jid, '', 'conflicting group IDs must fail closed');
headerOwners = [{ ...node({ 'data-jid':'12080008@g.us' }), closest: selector => selector.includes('participant') ? {} : null }];
header = node({ title:'Unverified header' }, headerOwners);
assert.equal(groupMonitorCurrentIdentity().jid, '', 'participant descendants cannot authorize a monitor visit');
header = node({ 'data-group-id': '12080007@g.us' });
assert.equal(groupMonitorCurrentIdentity().jid, '12080007@g.us');
assert.match(host, /monitorBindingToken\.Length == 0 \|\| \(groupMonitorOnly\s*&& producer\.GroupFilterScope is \{ VerifyGroupIdentities: true \} bindingScope && bindingScope\.Token == monitorBindingToken\s*&& OwnsGroupFilterScope\(sourceSession, sourceView, producer, bindingScope\)/,
  'a cached-row membership packet requires the exact current native verification scope');
assert.match(host, /if \(monitorBindingToken\.Length != 0 && kind != "group-members"\) return;/,
  'the cached-row token cannot authorize a separate capture kind');
assert.deepEqual(groupMonitorMemberIdentity(node({ 'data-member-id': 'contact12025550151@c.us', 'data-phone': '12025550151' })),
  { value: '', phone: '' }, 'a malformed phone JID cannot use a supplemental number as machine identity');
assert.deepEqual(groupMonitorMemberIdentity(node({ 'data-member-id': '12025559001@lid', 'data-phone': '12025550153' })),
  { value: '12025559001@lid', phone: '' }, 'opaque member evidence must stay unlinked');
assert.deepEqual(groupMonitorMemberIdentity(node({ 'data-member-id': '12025550152:12@s.whatsapp.net' },
  [node({ 'data-jid': '12025550152@c.us' })])),
  { value: '12025550152', phone: '12025550152' }, 'verified same-number JID aliases are one identity');
assert.deepEqual(groupMonitorMemberIdentity(node({ 'data-member-id': '12025550152@c.us', 'data-phone': '12025550153' })),
  { value: '', phone: '' }, 'conflicting phone evidence must fail closed');
assert.match(script, /senderIdentitySource:'direct-peer', senderIdentityTrusted:false/, 'display names cannot become trusted direct-chat identities');
assert.match(script, /zhike\.ws\.history\.v7/, 'keep the checkpoint version that invalidated older sender and direction inferences');
assert.match(script, /collectibleConversationType = value => !groupMonitorOnly && value === 'direct'/, 'only ordinary direct chat reuses history checkpoints');
assert.match(script, /legacyExternalMessageId/, 'v4 capture must carry the exact v3 synthetic alias for in-place repair');

assert.match(host, /eventName[\s\S]*collection-complete/, 'native host must forward collector completion events');
assert.doesNotMatch(host, /ExecuteCollectorScriptAsync\([^\n]*__zhikeWsAcknowledgeHistory/, 'native host cannot acknowledge frozen ordinary history');
assertDurableWsCaptureHandoff(host);
assert.match(host, /_wsMessageGate\.WaitAsync\(\)/, 'history packets and completion events must be processed in source order');
assert.match(host, /ConcurrentQueue<DeferredWsMessage>/, 'a busy message gate must retain raw WS packets in a deferred queue');
assert.match(host, /MaxDeferredWsMessages/, 'deferred WS packets must have a bounded in-process backlog');
assert.match(host, /gateAlreadyHeld\s*=\s*false/, 'deferred replay must re-enter the handler without reacquiring the held gate');
assert.match(host, /DrainDeferredWsMessagesAsync/, 'deferred WS packets must be replayed by a background drain');
assert.match(host, /deferred\.RawMessage/, 'deferred replay must use the retained raw WebView payload');
assert.match(host, /_wsStatusSequence\.AddOrUpdate/, 'WS status probes must receive a monotonic per-account sequence');
assert.match(host, /currentSequence\s*!=\s*sequence/, 'stale WS status probes must be fenced before persistence');
assert.match(api, /long\s+Order\s*=\s*0/, 'native DTO must carry stable order across message chunks');
assert.match(api, /string\s+LegacyExternalMessageId\s*=\s*""/, 'native DTO must preserve the exact legacy synthetic id');
assert.match(api, /string\s+DirectionSource\s*=\s*""/, 'native DTO must preserve explicit direction evidence');
assert.match(api, /int\s+DirectionVersion\s*=\s*0/, 'checkpoint DTO must carry the v4 direction version');
assert.match(queue, /MarkFailureAsync/, 'failed native packets must have a bounded durable retry path');
assert.match(queue, /dead-letter\.json/, 'permanently failing packets must be preserved for recovery instead of blocking the queue forever');
assert.match(queue, /SharedGates/, 'all native pages sharing pending.json must serialize queue writes');
assert.doesNotMatch(queue, /\bTrim\s*\(/, 'queue reads must never silently age out or truncate pending WS packets');
assert.match(queue, /QueueSizeBytes\(items\)\s*\+\s*itemBytes\s*>\s*MaxQueueBytes/, 'a full queue must reject the new packet while preserving existing packets');
assert.match(queue, /原有待同步数据已完整保留/, 'queue-capacity failure must be explicit and recoverable');

console.log('WS collector P0 contract: top-first scan, identity guard, durable checkpoints, final-packet semantics and incremental recapture are wired');
