'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { enableLegacyCollectorInVm } = require('./legacy-ws-collector-fixture.cjs');

const repo = path.resolve(__dirname, '..', '..');
const host = fs.readFileSync(path.join(repo, 'desktop', 'src', 'Zhike.Desktop', 'Views', 'LegacyUiHostPage.xaml.cs'), 'utf8');
const match = host.match(/internal static string BuildWsCollectorScript\(string accountId\)\s*\{[\s\S]*?return \$\$"""([\s\S]*?)""";/);
assert.ok(match, 'native WS collector script must remain embedded');
const script = match[1].replace(/\{\{encodedAccount\}\}/g, JSON.stringify('group-test'));

const clicks = [];
let activeId = '';
let activeTitle = '';
let paneGroup = '';
let headerHasJid = true;
let headerChatType = '';
let selectedRowIds = [];
let messageRemotes = [];
let rosterOpen = false;
let clock = Date.now();
class FixtureDate extends Date { static now() { return clock; } }
const leaf = (attributes = {}, value = '') => ({
  innerText:value, textContent:value,
  getAttribute(name) { return attributes[name] || ''; },
  closest() { return null; },
});

function makeRow({ id = '', title, preview = 'preview', chatType = '', nested = [] }) {
  const nameNode = leaf({ title }, title);
  const previewNode = leaf({ title:preview, 'data-testid':'last-msg' }, preview);
  const attributes = { 'data-id':id, 'data-chat-type':chatType, role:'row', 'data-testid':'cell-frame-container' };
  const row = {
    getAttribute(name) { return name === 'aria-selected' && selectedRowIds.includes(id) ? 'true' : attributes[name] || ''; },
    matches() { return false; },
    querySelectorAll(selector) {
      if (selector.includes('[data-id]') || selector.includes('[data-chat-id]') || selector.includes('[data-jid]') || selector.includes('[data-group-id]') || selector.includes('[data-chat-type]') || selector.includes('[data-icon')) return nested;
      if (/cell-frame-title|span\[dir="auto"\]\[title\]/.test(selector)) return [nameNode];
      if (selector.includes('[aria-label]') || selector.includes('[data-testid]') || selector.includes('[title]')) return [nameNode, previewNode, ...nested];
      return [];
    },
    querySelector(selector) {
      if (selector === '[title]' || selector === '[title], span[dir="auto"]' || selector === 'span[dir="auto"]') return nameNode;
      if (selector.includes('last-msg') || selector.includes('preview') || selector.includes('span[title]')) return previewNode;
      return null;
    },
    closest() { return null; }, dispatchEvent() { return true; },
    scrollIntoView() {}, focus() {},
    click() { clicks.push(title); activeId = id || title; activeTitle = title; rosterOpen = false; },
    innerText:`${title} ${preview}`, textContent:`${title} ${preview}`,
  };
  nameNode.closest = selector => /gridcell|cell-frame-container|tabindex/.test(selector) ? row : null;
  return row;
}

const nestedGroupJid = leaf({ 'data-jid':'nested-789@g.us' });
const defaultGroupIcon = leaf({ 'data-icon':'default-group' });
const rows = [
  makeRow({ id:'direct-123@s.whatsapp.net', title:'Direct JID' }),
  makeRow({ id:'group-456@g.us', title:'+91 99999 99999', preview:'+91 99999 99999 joined the group' }),
  makeRow({ id:'opaque-group', title:'Project Team', chatType:'group' }),
  makeRow({ id:'nested-group', title:'Nested Group', nested:[nestedGroupJid] }),
  makeRow({ id:'icon-group', title:'+91 96666 66666', nested:[defaultGroupIcon] }),
  makeRow({ id:'opaque-direct', title:'Saved Contact', chatType:'direct' }),
  makeRow({ title:'+91 98765 43210' }),
  makeRow({ id:'unknown-contact', title:'Unresolved Alias' }),
];
let renderedRows = () => rows;
const container = {
  scrollTop:0, scrollHeight:500, clientHeight:500,
  querySelectorAll(selector) { return /listitem|role="row"|cell-frame-container/.test(selector) ? renderedRows() : []; },
  dispatchEvent() {},
};
const groupInfoButton = { getAttribute:name => name === 'data-testid' ? 'group-info' : name === 'aria-controls' ? 'synthetic-roster' : '',
  click() { rosterOpen = true; } };
const header = {
  getAttribute(name) {
    if (name === 'data-id' && headerHasJid) return activeId;
    return name === 'data-chat-type' ? headerChatType : '';
  },
  querySelector(selector) {
    return selector.includes('group-info') ? { click() { rosterOpen = true; } } : null;
  },
  querySelectorAll(selector) { return selector === 'button, [role="button"]' ? [groupInfoButton] : []; }, matches() { return false; },
  get innerText() { return activeTitle; }, get textContent() { return activeTitle; },
};
const hiddenHeader = { ...header, getAttribute: name => name === 'data-group-id' ? 'stale-group@g.us' : '', getClientRects: () => [] };
const main = {
  getAttribute: name => name === 'data-group-id' ? paneGroup : '',
  querySelectorAll(selector) {
    if (selector.startsWith('header,') && activeId) return [hiddenHeader, header];
    if (['[data-id]', '[data-id], [data-message-id]'].includes(selector) && activeId) return messageRemotes.map((jid, index) => ({
      ...leaf({ 'data-id':`false_${jid}_envelope${index}` }),
      matches: selector => selector.includes('.message-in'),
    }));
    return [];
  },
};
const roster = { querySelectorAll() { return [leaf({ 'data-member-id':'14155550101@s.whatsapp.net' })]; } };
const explicitJoin = leaf({ 'data-member-id':'14155550102@s.whatsapp.net', 'data-event-id':'join-2', 'data-timestamp':'2026-11-19T13:40:00Z' }, 'joined the group');
const oldLeave = leaf({ 'data-member-id':'14155550101@s.whatsapp.net', 'data-event-id':'historic-1', 'data-timestamp':'2026-11-17T13:40:00Z' }, 'left the group');
const pendingJoin = leaf({ 'data-member-id':'14155550103@s.whatsapp.net', 'data-event-id':'pending-3', 'data-timestamp':'2026-11-19T13:41:00Z' }, 'requested to join the group');
const document = {
  body:{}, documentElement:{ clientWidth:1200, clientHeight:800 }, readyState:'complete',
  querySelector(selector) {
    if (selector === '#main') return activeId ? main : null;
    if (selector.includes('group-participants')) return rosterOpen ? roster : null;
    if (selector.includes('conversation-header') || selector.includes('#main header')) return activeId ? header : null;
    if (selector.includes('#pane-side') || selector.includes('chat-list') || selector === '[role="grid"]') return container;
    return null;
  },
  querySelectorAll(selector) {
    if (selector === '#synthetic-roster' || selector.includes('group-participants')) return rosterOpen ? [roster] : [];
    if (selector.includes('#main') && selector.includes('notification')) return activeId === 'group-456@g.us' ? [explicitJoin, pendingJoin, oldLeave] : [];
    if (selector.includes('#pane-side') || selector.includes('chat-list') || selector === '[role="grid"]') return [container];
    if (/listitem|role="row"|cell-frame-container/.test(selector)) return rows;
    return [];
  },
};
const timers = [];
const frames = [];
const posted = [];
const sandbox = {
  window:{ chrome:{ webview:{ postMessage(raw) { posted.push(JSON.parse(raw)); } } }, addEventListener(){}, removeEventListener(){} },
  document,
  navigator:{ onLine:true },
  localStorage:{ getItem(){ return null; }, setItem(){} },
  CSS:{escape:value => value},
  MutationObserver:class { observe(){} disconnect(){} },
  Event:class { constructor(type, options) { this.type=type; Object.assign(this, options); } },
  MouseEvent:class { constructor(type, options) { this.type=type; this.isTrusted=false; Object.assign(this, options); } },
  requestAnimationFrame(callback) { frames.push(callback); return frames.length; },
  setTimeout(callback) { timers.push(callback); return timers.length; }, clearTimeout(){},
  setInterval(){ return 1; }, clearInterval(){},
  Date: FixtureDate, JSON, Math, Set, Map, String, Number, Object, Array,
};

vm.runInNewContext(enableLegacyCollectorInVm(script), sandbox);
sandbox.window.__zhikeStopCapture();
timers.length = 0; frames.length = 0; posted.length = 0;

const discovery = sandbox.window.__zhikeWsDiscover();
assert.deepEqual(Array.from(discovery.conversations, item => item.title).sort(),
  ['+91 98765 43210', 'Direct JID', 'Saved Contact'].sort(),
  'ordinary role accepts only confirmed direct-chat rows');
assert.equal(discovery.excludedGroupCount, 4);
assert.equal(discovery.conversationTypeUnresolvedCount, 1);
assert.equal(sandbox.window.__zhikeWsConfigureVipGroups, undefined, 'VIP customer labels cannot authorize a group chat');
assert.equal(sandbox.window.__zhikeWsConfigureGroupMonitor({}).supported, false, 'ordinary role cannot monitor group membership');

activeId = 'group-456@g.us'; activeTitle = '+91 99999 99999';
const groupCapture = sandbox.window.__zhikeWsCapture();
assert.equal(groupCapture.conversationType, 'group');
assert.equal(groupCapture.blocked, true);
assert.equal(groupCapture.messages.length, 0);

activeId = ''; activeTitle = ''; clicks.length = 0;
const collectionStart = sandbox.window.__zhikeWsCollectAllRead();
assert.equal(collectionStart.started, true, 'ordinary role starts eligible history collection');
let guard = 0;
while (clicks.length < 3 && (timers.length || frames.length) && guard++ < 400) {
  while (frames.length) frames.shift()();
  clock += 1000;
  if (timers.length) timers.shift()();
}
sandbox.window.__zhikeStopCapture();
assert.ok(clicks.length > 0, 'fixture drives the automatic click path');
assert.ok(clicks.every(title => ['+91 98765 43210', 'Direct JID', 'Saved Contact'].includes(title)),
  'ordinary role never opens groups or unknown rows automatically');

activeId = ''; activeTitle = ''; rosterOpen = false; clicks.length = 0;
timers.length = 0; frames.length = 0; posted.length = 0;
sandbox.window.__zhikeWsCollectorPurpose = 'group-monitor';
sandbox.window.__zhikeWsCaptureSession = 'fixture-dedicated-capture-document';
vm.runInNewContext(script, sandbox);
const groupDiscovery = sandbox.window.__zhikeWsDiscoverAll();
assert.equal(groupDiscovery.conversations.length, 0, 'dedicated discovery omits direct chats');
assert.ok(groupDiscovery.groupConversations.every(row => Object.hasOwn(row, 'groupJid') && !Object.hasOwn(row, 'previewText')));
assert.equal(sandbox.window.__zhikeWsCollectAllRead().supported, false, 'dedicated role cannot collect chat history');
for (let index = 0; index < 30 && frames.length; index++) {
  clock += 1000;
  frames.shift()();
}
sandbox.window.__zhikeStopCapture();
timers.length = 0; frames.length = 0; posted.length = 0;
const monitorConfig = sandbox.window.__zhikeWsConfigureGroupMonitor({
  profileId:'monitor-profile', enabled:true, intervalSec:45,
  targets:[
    { targetId:'visible-target', groupJid:'group-456@g.us', targetGrantEpoch: 17, createdAt:'2026-11-19T13:39:00Z', enabled:true },
    { targetId:'missing-target', groupJid:'not-rendered@g.us', targetGrantEpoch: 22, enabled:true },
  ],
});
assert.equal(monitorConfig.configured, 2);
assert.equal(sandbox.window.__zhikeWsGroupMonitorStart().status, 'running');
const runningBeforeLimit = sandbox.window.__zhikeWsBackgroundTick().groupMonitor;
assert.equal(runningBeforeLimit.capacity, 500);
assert.equal(runningBeforeLimit.configuredTargetCount, 2);
assert.equal(runningBeforeLimit.scheduledTargetCount, 2);
assert.equal(runningBeforeLimit.intervalSec, 45);
const rejectedConfig = sandbox.window.__zhikeWsConfigureGroupMonitor({ profileId:'oversized-replacement', enabled:true, intervalSec:15,
  targets:Array.from({ length:501 }, (_, index) => ({ targetId:`capacity-${index}`, groupJid:`capacity-${index}@g.us`, targetGrantEpoch:99, enabled:true })) });
assert.equal(rejectedConfig.supported, false);
assert.equal(rejectedConfig.code, 'GROUP_MONITOR_TARGET_LIMIT');
assert.equal(JSON.stringify(sandbox.window.__zhikeWsBackgroundTick().groupMonitor), JSON.stringify(runningBeforeLimit),
  'an oversized configuration cannot replace or pause the previously running monitor, targets, interval or coverage');
sandbox.window.__zhikeWsGroupMonitorTick();
for (let index = 0; index < 10; index++) {
  clock += 1000;
  sandbox.window.__zhikeWsBackgroundTick();
}
const events = posted.flatMap(packet => packet.groupEvents || []);
assert.equal(events.length, 2, 'directionally explicit join and visible member are distinct observations');
assert.ok(posted.filter(packet => packet.groupEvents?.length).every(packet => packet.captureSessionId === 'fixture-dedicated-capture-document' && packet.targetGrantEpoch === 17),
  'observations carry the original document identity and configured target grant epoch');
assert.ok(events.some(event => event.type === 'joined' && event.memberPhone === '14155550102'));
assert.ok(events.some(event => event.type === 'observed' && event.memberPhone === '14155550101'));
assert.deepEqual(clicks, ['+91 99999 99999'], 'monitor visits only the configured group with the exact identity');
assert.ok(posted.every(packet => !packet.messages?.length), 'monitor never transmits chat messages');
sandbox.window.__zhikeWsAcknowledgeGroupEvents(events.map(event => event.sourceEventId));
sandbox.window.__zhikeWsGroupMonitorTick();
const monitor = sandbox.window.__zhikeWsBackgroundTick().groupMonitor;
assert.equal(monitor.targets.find(target => target.targetId === 'visible-target').coverage, 'rendered-members');
assert.equal(monitor.targets.find(target => target.targetId === 'missing-target').coverage, 'target-not-visible');
assert.ok(!posted.some(packet => packet.groupEvents?.some(event => event.type === 'left' || event.type === 'removed')), 'missing DOM cannot establish a departure');
posted.length = 0;
clock += 5 * 60 * 1000;
sandbox.window.__zhikeWsGroupMonitorTick();
sandbox.window.__zhikeWsGroupMonitorTick();
const refreshed = posted.flatMap(packet => packet.groupEvents || []);
assert.deepEqual(refreshed.map(event => event.type), ['observed'], 'visible presence rechecks periodically while explicit system IDs stay acknowledged');
assert.notEqual(refreshed[0].sourceEventId, events.find(event => event.type === 'observed').sourceEventId);
sandbox.window.__zhikeWsGroupMonitorStop();
assert.equal(sandbox.window.__zhikeWsBackgroundTick().groupMonitor.scheduledTargetCount, 0,
  'configured targets are not scheduled while the monitor is stopped');

posted.length = 0;
clock += 5 * 60 * 1000;
activeId = 'group-456@g.us';
paneGroup = 'other-visible-group@g.us';
assert.equal(sandbox.window.__zhikeWsGroupMonitorStart().status, 'running');
sandbox.window.__zhikeWsGroupMonitorTick();
for (let index = 0; index < 10; index++) {
  clock += 1000;
  sandbox.window.__zhikeWsBackgroundTick();
}
const conflicted = sandbox.window.__zhikeWsBackgroundTick().groupMonitor;
assert.equal(conflicted.targets.find(target => target.targetId === 'visible-target').coverage, 'group-not-verified');
assert.equal(posted.flatMap(packet => packet.groupEvents || []).length, 0, 'a conflicting visible pane must block all member observations even after click');
sandbox.window.__zhikeWsGroupMonitorStop();

// A restored profile can have a stable JID before seeing its first list row.
// Simulate a fresh collector document and an official list with virtual pages.
const target = makeRow({ id:'persisted-target@g.us', title:'Same group name' });
const sameName = makeRow({ id:'other-target@g.us', title:'Same group name' });
let targetOffset = 900;
container.scrollHeight = 1400;
container.scrollTop = 320;
renderedRows = () => container.scrollTop + container.clientHeight >= targetOffset && container.scrollTop <= targetOffset
  ? [target] : [sameName];
activeId = ''; activeTitle = ''; paneGroup = ''; rosterOpen = false; clicks.length = 0;
timers.length = 0; frames.length = 0; posted.length = 0;
sandbox.window.__zhikeWsCaptureSession = 'fixture-restored-dedicated-document';
vm.runInNewContext(script, sandbox);
sandbox.window.__zhikeWsConfigureGroupMonitor({ profileId:'persisted-profile', enabled:true,
  targets:[{ targetId:'persisted-target', groupJid:'persisted-target@g.us', targetGrantEpoch:23, enabled:true }] });
assert.equal(sandbox.window.__zhikeWsGroupMonitorStart().status, 'running');

function advanceMonitor(steps = 14) {
  for (let index = 0; index < steps; index++) {
    clock += 600;
    sandbox.window.__zhikeWsBackgroundTick();
  }
  return sandbox.window.__zhikeWsBackgroundTick().groupMonitor.targets[0];
}

sandbox.window.__zhikeWsGroupMonitorTick();
assert.equal(advanceMonitor().coverage, 'rendered-members', 'saved group reopens from an offscreen row on its first visit');
assert.equal(activeId, 'persisted-target@g.us');
assert.deepEqual(clicks, ['Same group name'], 'the exact JID is the only opened row');
assert.equal(container.scrollTop, 320, 'relocation restores its background list offset');
assert.ok(posted.some(packet => packet.targetGrantEpoch === 23 && packet.groupEvents?.some(event => event.groupJid === activeId)));

targetOffset = 1300; activeId = ''; activeTitle = ''; rosterOpen = false; clicks.length = 0;
sandbox.window.__zhikeWsGroupMonitorTick();
assert.equal(advanceMonitor().coverage, 'rendered-members', 'a stale prior offset falls back to an exact-JID search');
assert.equal(activeId, 'persisted-target@g.us');
assert.deepEqual(clicks, ['Same group name']);

activeId = ''; activeTitle = ''; rosterOpen = false; clicks.length = 0; posted.length = 0;
sandbox.window.__zhikeWsGroupMonitorTick();
sandbox.window.__zhikeWsGroupMonitorPause();
advanceMonitor();
assert.deepEqual(clicks, [], 'pausing invalidates pending visits while virtualized rows are mounting');
assert.equal(posted.flatMap(packet => packet.groupEvents || []).length, 0);

container.scrollHeight = 11500;
container.scrollTop = 320;
targetOffset = 11000;
sandbox.window.__zhikeWsGroupMonitorStart();
sandbox.window.__zhikeWsGroupMonitorTick();
assert.equal(advanceMonitor(20).coverage, 'target-not-visible', 'a relocation visit is bounded even in a long list');
assert.deepEqual(clicks, []);
assert.equal(container.scrollTop, 320);
sandbox.window.__zhikeWsGroupMonitorTick();
assert.equal(advanceMonitor(20).coverage, 'rendered-members', 'a subsequent visit resumes the bounded search within the same list and grant');
assert.deepEqual(clicks, ['Same group name']);
assert.equal(activeId, 'persisted-target@g.us');
sandbox.window.__zhikeWsGroupMonitorStop();

const directRow = makeRow({ id:'12025550103@c.us', title:'Direct selected chat' });
renderedRows = () => [target, sameName, directRow];
container.scrollHeight = 500;
container.scrollTop = 0;
function observeDestination({
  selected = [], pane = '', headerType = 'group', explicitHeader = false,
  remotes = ['persisted-target@g.us'],
} = {}) {
  activeId = ''; activeTitle = ''; rosterOpen = false; posted.length = 0; clicks.length = 0;
  selectedRowIds = selected;
  paneGroup = pane;
  headerChatType = headerType;
  headerHasJid = explicitHeader;
  messageRemotes = remotes;
  clock += 5 * 60 * 1000;
  sandbox.window.__zhikeWsGroupMonitorStart();
  sandbox.window.__zhikeWsGroupMonitorTick();
  const state = advanceMonitor();
  sandbox.window.__zhikeWsGroupMonitorStop();
  assert.deepEqual(clicks, ['Same group name'], 'only the row with the configured JID may be opened');
  return { coverage:state.coverage, events:posted.flatMap(packet => packet.groupEvents || []) };
}

for (const [label, evidence] of [
  ['confirmed selected row', { selected:['persisted-target@g.us'] }],
  ['explicit machine identity on the pane', { pane:'persisted-target@g.us' }],
]) {
  const result = observeDestination(evidence);
  assert.equal(result.coverage, 'rendered-members', `a group header without a JID can use ${label} plus consistent top-level envelopes`);
  assert.ok(result.events.length && result.events.every(event => event.groupJid === 'persisted-target@g.us'));
}

for (const [label, evidence] of [
  ['top-level messages alone', {}],
  ['selected row alone', { selected:['persisted-target@g.us'], remotes:[] }],
  ['missing group type on the header', { selected:['persisted-target@g.us'], headerType:'' }],
  ['a different selected group with the same title', { selected:['other-target@g.us'], pane:'persisted-target@g.us' }],
  ['a selected direct row', { selected:['12025550103@c.us'], pane:'persisted-target@g.us' }],
  ['several selected rows', { selected:['persisted-target@g.us', 'other-target@g.us'] }],
  ['a different pane identity', { selected:['persisted-target@g.us'], pane:'other-target@g.us' }],
  ['stale message envelopes from the prior group', { selected:['persisted-target@g.us'], remotes:['other-target@g.us'] }],
  ['mixed current message remotes', { selected:['persisted-target@g.us'], remotes:['persisted-target@g.us', '12025550103@c.us'] }],
  ['a stale owning header alongside another selected group', { explicitHeader:true, selected:['other-target@g.us'] }],
]) {
  const result = observeDestination(evidence);
  assert.equal(result.coverage, 'group-not-verified', label);
  assert.deepEqual(result.events, [], `${label} must never cause a membership observation`);
}

const envelopeJid = '12036300012345678@g.us';
const envelopeRowId = `false_${envelopeJid}_catalog123`;
const envelopeRow = makeRow({ id:envelopeRowId, title:'Same group name' });
renderedRows = () => [envelopeRow, sameName];
sandbox.window.__zhikeWsConfigureGroupMonitor({ profileId:'envelope-backed-profile', enabled:true,
  targets:[{ targetId:'envelope-target', groupJid:envelopeJid, targetGrantEpoch:24, enabled:true }] });
const envelopeDestination = observeDestination({ selected:[envelopeRowId], remotes:[envelopeJid] });
assert.equal(envelopeDestination.coverage, 'rendered-members');
assert.ok(envelopeDestination.events.length && envelopeDestination.events.every(event => event.groupJid === envelopeJid),
  'an official selected row envelope can independently corroborate the destination without a header JID');

sandbox.window.__zhikeWsGroupMonitorStop();
const boundary = sandbox.window.__zhikeWsConfigureGroupMonitor({ profileId:'capacity-boundary', enabled:true, intervalSec:45,
  targets:Array.from({ length:500 }, (_, index) => ({ targetId:`limit-${index}`, groupJid:`limit-${index}@g.us`, targetGrantEpoch:31, enabled:true })) });
assert.equal(boundary.configured, 500);
assert.equal(sandbox.window.__zhikeWsGroupMonitorStart().status, 'running');
const boundaryStatus = sandbox.window.__zhikeWsBackgroundTick().groupMonitor;
assert.equal(boundaryStatus.scheduledTargetCount, 500);
assert.equal(boundaryStatus.targets[499].targetId, 'limit-499', 'the final allowed target remains schedulable');
sandbox.window.__zhikeWsGroupMonitorStop();

console.log('WS native roles: direct-only history, exact saved group relocation, corroborated destination, timestamped events and visible presence');
