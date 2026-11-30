'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const repo = path.resolve(__dirname, '..', '..');
const host = fs.readFileSync(path.join(repo, 'desktop', 'src', 'Zhike.Desktop', 'Views', 'LegacyUiHostPage.xaml.cs'), 'utf8');
const match = host.match(/internal static string BuildWsCollectorScript\(string accountId\)\s*\{[\s\S]*?return \$\$"""([\s\S]*?)""";/);
assert.ok(match, 'native WS collector script must remain embedded');
const script = match[1].replace(/\{\{encodedAccount\}\}/g, JSON.stringify('jid-test'));
assert.match(script, /const conversationIdentityFromRow\s*=\s*\(row, dedicatedBinding\)\s*=>/, 'collector must centralize row identity extraction');
assert.match(script, /data-group-id.*data-jid.*data-chat-id/s, 'collector identity extraction must inspect native group/chat attributes');
assert.match(script, /const identity = conversationIdentityFromRow\(row, binding\)/, 'readRows must use the native identity helper');
assert.match(script, /\[data-jid\]\[tabindex\].*\[data-chat-id\]\[tabindex\].*\[data-group-id\]\[tabindex\]/s, 'row selectors must include attribute-driven WhatsApp list rows');

const leaf = (attributes = {}, value = '') => ({
  innerText:value,
  textContent:value,
  getAttribute(name) { return attributes[name] || ''; },
  closest() { return null; },
});

function makeRow(attributes, title, preview = 'preview', nested = []) {
  const nameNode = leaf({ title }, title);
  const previewNode = leaf({ title:preview, 'data-testid':'last-msg' }, preview);
  const row = {
    getAttribute(name) { return attributes[name] || ''; },
    matches() { return false; },
    querySelectorAll(selector) {
      if (selector.includes('[data-id]') || selector.includes('[data-chat-id]') || selector.includes('[data-jid]') || selector.includes('[data-group-id]') || selector.includes('[data-chat-type]')) return nested;
      if (/cell-frame-title|span\[dir="auto"\]\[title\]/.test(selector)) return [nameNode];
      if (selector.includes('[aria-label]') || selector.includes('[data-testid]') || selector.includes('[title]')) return [nameNode, previewNode, ...nested];
      return [];
    },
    querySelector(selector) {
      if (selector === '[title]' || selector === '[title], span[dir="auto"]' || selector === 'span[dir="auto"]') return nameNode;
      if (selector.includes('last-msg') || selector.includes('preview') || selector.includes('span[title]')) return previewNode;
      return null;
    },
    closest() { return null; },
    dispatchEvent() { return true; },
    scrollIntoView() {},
    focus() {},
    click() {},
    innerText:`${title} ${preview}`,
    textContent:`${title} ${preview}`,
  };
  nameNode.closest = selector => /gridcell|cell-frame-container|tabindex/.test(selector) ? row : null;
  return row;
}

const rows = [
  makeRow({ 'data-jid':'120363001234567890@g.us', 'data-chat-type':'group', role:'row', 'data-testid':'cell-frame-container' }, 'JID group'),
  makeRow({ 'data-group-id':'120363009876543210', 'data-chat-type':'group', role:'row', 'data-testid':'cell-frame-container' }, 'Numeric group'),
  makeRow({ 'data-chat-id':'919876543210@s.whatsapp.net', 'data-chat-type':'direct', role:'row', 'data-testid':'cell-frame-container' }, 'Direct contact'),
];
const container = {
  scrollTop:0,
  scrollHeight:500,
  clientHeight:500,
  querySelectorAll(selector) { return /listitem|role="row"|cell-frame-container/.test(selector) ? rows : []; },
  dispatchEvent() {},
};
const document = {
  body:{},
  documentElement:{ clientWidth:1200, clientHeight:800 },
  readyState:'complete',
  querySelector(selector) {
    if (selector.includes('#pane-side') || selector.includes('chat-list') || selector === '[role="grid"]') return container;
    return null;
  },
  querySelectorAll(selector) {
    if (selector.includes('#pane-side') || selector.includes('chat-list') || selector === '[role="grid"]') return [container];
    if (/listitem|role="row"|cell-frame-container/.test(selector)) return rows;
    return [];
  },
};
const timers = [];
const frames = [];
const sandbox = {
  navigator:{ onLine:true },
  window:{ chrome:{ webview:{ postMessage() {} } }, addEventListener(){}, removeEventListener(){} },
  document,
  getComputedStyle() { return { display:'block', visibility:'visible', opacity:'1' }; },
  localStorage:{ getItem(){ return null; }, setItem(){} },
  MutationObserver:class { observe(){} disconnect(){} },
  Event:class { constructor(type, options) { this.type=type; Object.assign(this, options); } },
  MouseEvent:class { constructor(type, options) { this.type=type; this.isTrusted=false; Object.assign(this, options); } },
  requestAnimationFrame(callback) { frames.push(callback); return frames.length; },
  setTimeout(callback) { timers.push(callback); return timers.length; },
  clearTimeout() {},
  setInterval() { return 1; },
  clearInterval() {},
  Date, JSON, Math, Set, Map, String, Number, Object, Array,
};

vm.runInNewContext(script, sandbox);
const discovery = sandbox.window.__zhikeWsDiscover();
const groupRows = discovery.groupConversations || discovery.excludedConversations.filter(row => row.isGroup === true);
assert.equal(groupRows.length, 2, 'both native group rows must be discoverable for group monitoring');
assert.ok(groupRows.some(row => row.conversationKey === '120363001234567890@g.us'), 'data-jid group identity must be preserved');
assert.ok(groupRows.some(row => row.conversationKey === '120363009876543210@g.us'), 'numeric data-group-id must be normalized to @g.us');
const direct = discovery.conversations.find(row => row.displayName === 'Direct contact');
assert.equal(direct?.conversationKey, '919876543210@s.whatsapp.net', 'data-chat-id direct identity must be preserved');
assert.equal(direct?.conversationType, 'direct');

const dedicatedPackets = [];
let dedicatedListPresent = true;
let globalRowQueries = 0;
const wrongNestedGroup = leaf({ 'data-group-id':'120363000777@g.us' });
const directWithNestedGroup = makeRow({ 'data-jid':'919876543210@lid', 'data-chat-type':'direct' }, 'Unrelated private row', '', [wrongNestedGroup]);
wrongNestedGroup.parentElement = directWithNestedGroup;
const conflictingGroup = makeRow({ 'data-jid':'120363000001@g.us', 'data-chat-id':'120363000002@g.us' }, 'Conflicting group IDs');
const nameOnlyGroup = makeRow({ 'data-chat-type':'group' }, 'Same display name is not a JID');
const rolelessGroup = makeRow({ 'data-testid':'chat-list-item', 'data-id':'120363000010@g.us' }, 'Rendered chat item');
const gridCellGroup = makeRow({ role:'gridcell', 'data-chat-id':'120363000011@g.us' }, 'Rendered grid cell');
const falseGroup = makeRow({ 'data-is-group':'false', 'data-chat-id':'120363000012@g.us' }, 'Explicitly private row');
const contactCell = leaf({ 'data-contact-id':'14155550102' });
const nestedContactGroup = makeRow({ 'data-chat-id':'120363000013@g.us' }, 'A conflicting contact cell', '', [contactCell]);
contactCell.parentElement = nestedContactGroup;
const selectedDirect = makeRow({ 'aria-selected':'true', 'data-jid':'14155550102@c.us' }, 'Selected direct chat');
const dedicatedRows = [nameOnlyGroup, directWithNestedGroup, conflictingGroup, ...rows, rolelessGroup, gridCellGroup, falseGroup, nestedContactGroup];
const unrelatedGrid = { ...container, scrollHeight:1800, querySelectorAll() { return []; } };
const dedicatedList = { ...container, id:'pane-side', querySelectorAll(selector) {
  if (selector === '[role="grid"]') return [unrelatedGrid];
  if (selector === '[role="gridcell"]') return [gridCellGroup];
  if (/listitem|role="row"|cell-frame-container/.test(selector)) return dedicatedRows.filter(row => (row !== rolelessGroup || selector.includes('chat-list-item')) && (row !== gridCellGroup || selector.includes('gridcell')));
  return selector === '[data-testid="chat-list-item"]' ? dedicatedRows.filter(row => row === rolelessGroup) : [];
} };
const headerAttributes = { 'data-chat-type':'group', title:'Opened authorized fixture group' };
const groupHeader = {
  getAttribute(name) { return headerAttributes[name] || ''; },
  querySelectorAll() { return []; },
};
const hiddenHeader = { ...groupHeader, getAttribute: name => name === 'data-group-id' ? '120363000077' : '', getClientRects: () => [] };
let renderedHeaders = [hiddenHeader, groupHeader];
Object.defineProperty(groupHeader, 'innerText', { get() { throw new Error('Header body text is not identity evidence'); } });
const envelope = (value, quoted = false) => {
  const node = {
    getAttribute: name => name === 'data-id' ? value : '',
    matches: () => true,
    closest: selector => quoted && selector.includes('quoted') ? node : null,
  };
  Object.defineProperty(node, 'innerText', { get() { throw new Error('Group message content must not be read for discovery'); } });
  return node;
};
const initiallyOpened = envelope('false_120363000003@g.us_MSG-3_14155550102@lid');
const participantAlias = envelope('false_120363000003@g.us_MSG-4_14155550102:3@s.whatsapp.net');
const quotedForeignGroup = envelope('false_120363000004@g.us_QUOTED', true);
let envelopes = [initiallyOpened, participantAlias, quotedForeignGroup];
const paneAttributes = { 'data-group-id':'120363000003' };
const main = {
  contains(node) { return renderedHeaders.includes(node) || envelopes.includes(node); },
  getAttribute(name) { return paneAttributes[name] || ''; },
  querySelectorAll: selector => ['[data-id]', '[data-id], [data-message-id]'].includes(selector) ? envelopes : selector.startsWith('header,') ? renderedHeaders : [],
};
const dedicatedSandbox = {
  ...sandbox,
  window: { ...sandbox.window, __zhikeWsCollectorPurpose:'group-monitor',
    chrome:{ webview:{ postMessage(value) { dedicatedPackets.push(JSON.parse(value)); } } } },
  document: {
    body:{},
    querySelector(selector) {
      if (selector === '#main') return main;
      if (selector.includes('#main header')) return groupHeader;
      if (selector.includes('#pane-side') && dedicatedListPresent) return dedicatedList;
      return null;
    },
    querySelectorAll(selector) {
      if (selector.includes('#pane-side') && dedicatedListPresent) return [dedicatedList];
      if (selector.includes('listitem') || selector.includes('[role="grid"]')) globalRowQueries++;
      return [];
    },
  },
};
vm.runInNewContext(script, dedicatedSandbox);
const dedicated = dedicatedSandbox.window;
const starting = dedicated.__zhikeWsDiscoverAll(false);
assert.equal(starting.groupDiscovery.state, 'scanning');
assert.equal(starting.groupDiscovery.hasUnidentifiedGroups, true);
assert.equal(starting.groupDiscovery.listRoot, 'pane-side');
assert.equal(starting.groupDiscovery.observedRows, dedicatedRows.length);
assert.equal(starting.groupDiscovery.unidentifiedGroupRows, 5, 'Mixed group/direct claims count as unresolved conflicts without becoming catalog rows');
assert.equal(starting.groupDiscovery.openedPane, 'not-checked');
assert.equal(starting.groupDiscovery.zeroReason, '');
assert.deepEqual(Array.from(starting.groupConversations, item => item.groupJid), [
  '120363001234567890@g.us', '120363009876543210@g.us', '120363000010@g.us', '120363000011@g.us',
], 'the first response keeps the actual list and its roleless rows despite an unrelated scrollable grid');
dedicated.__zhikeStopCapture();
dedicatedListPresent = false;
const withoutOperator = dedicated.__zhikeWsDiscoverAll(false);
assert.equal(withoutOperator.groupDiscovery.state, 'complete');
assert.equal(withoutOperator.groupConversations.length, 0, 'an opened group is never inspected by non-explicit discovery');
assert.equal(withoutOperator.groupDiscovery.listRoot, 'none');
assert.equal(withoutOperator.groupDiscovery.zeroReason, 'list-unavailable');
assert.equal(withoutOperator.groupDiscovery.openedPane, 'not-checked');
const manuallyOpened = dedicated.__zhikeWsDiscoverAll(true);
assert.equal(manuallyOpened.groupDiscovery.state, 'awaiting-commit');
assert.equal(manuallyOpened.groupDiscovery.coverage, 'opened-group-only');
assert.equal(manuallyOpened.groupDiscovery.openedPane, 'verified');
assert.deepEqual(Array.from(manuallyOpened.groupConversations, item => item.groupJid), ['120363000003@g.us']);
const captured = dedicatedPackets.find(packet => packet.scanId === manuallyOpened.groupDiscovery.scanId);
assert.equal(captured.messages.length, 0);
assert.equal(captured.conversations.length, 1);
assert.equal(captured.conversations[0].displayName, '120363000003@g.us', 'a pane-only binding uses the exact machine ID as its label');
assert.ok(!JSON.stringify(captured).includes('14155550102'), 'participant envelope identities are not persisted to the group catalog');
dedicated.__zhikeWsAcknowledgeCatalog(withoutOperator.groupDiscovery.scanId);
assert.equal(dedicated.__zhikeWsBackgroundTick().groupDiscovery.state, 'awaiting-commit');
dedicated.__zhikeWsAcknowledgeCatalog(manuallyOpened.groupDiscovery.scanId);
assert.equal(dedicated.__zhikeWsBackgroundTick().groupDiscovery.state, 'complete');
envelopes = [initiallyOpened, envelope('false_14155550102@c.us_PRIVATE')];
assert.equal(dedicated.__zhikeWsDiscoverAll(true).groupDiscovery.openedPane, 'conflicting-binding', 'mixed group and private envelopes are inconclusive');
envelopes = [quotedForeignGroup];
delete paneAttributes['data-group-id'];
assert.equal(dedicated.__zhikeWsDiscoverAll(true).groupDiscovery.openedPane, 'missing-binding', 'a quoted group message alone cannot prove the active group');
envelopes = [initiallyOpened, participantAlias];
headerAttributes.title = 'Newly opened group B';
paneAttributes['data-group-id'] = '120363000099';
assert.equal(dedicated.__zhikeWsDiscoverAll(true).groupConversations.length, 0, 'new B header and old A envelopes must not create an A alias for B');
delete paneAttributes['data-group-id'];
assert.equal(dedicated.__zhikeWsDiscoverAll(true).groupDiscovery.openedPane, 'missing-binding', 'group semantics and envelopes alone do not establish the current chat identity');
headerAttributes['data-group-id'] = '120363000099';
assert.equal(dedicated.__zhikeWsDiscoverAll(true).groupDiscovery.openedPane, 'conflicting-binding',
  'the owning header and visible primary message envelopes must agree during a switch');
envelopes = [];
assert.deepEqual(Array.from(dedicated.__zhikeWsDiscoverAll(true).groupConversations, item => item.groupJid), ['120363000099@g.us'],
  'the exact owning header can still verify a group with no rendered messages');
headerAttributes['data-group-id'] = '120363000003@g.us';
headerAttributes['data-chat-id'] = '14155550102@lid';
assert.equal(dedicated.__zhikeWsDiscoverAll(true).groupDiscovery.openedPane, 'conflicting-binding', 'a direct header identity prevents discovery despite a contradictory group attribute');
delete headerAttributes['data-chat-id'];
headerAttributes['data-contact-id'] = '14155550102';
assert.equal(dedicated.__zhikeWsDiscoverAll(true).groupDiscovery.openedPane, 'conflicting-binding', 'a machine contact marking on the current header is contrary proof');
renderedHeaders = [hiddenHeader];
assert.equal(dedicated.__zhikeWsDiscoverAll(true).groupDiscovery.openedPane, 'missing-header', 'only the rendered current header can prove ownership');
renderedHeaders = [groupHeader];
delete headerAttributes['data-group-id'];
delete headerAttributes['data-contact-id'];
paneAttributes['data-group-id'] = '120363000003';
dedicatedListPresent = true;
dedicatedRows.push(selectedDirect);
const selectionConflict = dedicated.__zhikeWsDiscoverAll(true);
assert.equal(selectionConflict.groupDiscovery.openedPane, 'conflicting-binding');
assert.ok(!selectionConflict.groupConversations.some(row => row.groupJid === '120363000003@g.us'), 'the selected direct chat contradicts the stale pane and envelopes');
dedicated.__zhikeStopCapture();
assert.equal(globalRowQueries, 0, 'a missing dedicated list does not search other visible page rows');

let filterKey = 'all';
let now = 1_000;
const filterClicks = [];
const filterChips = ['all', 'groups'].map(key => ({
  id:`${key}-filter`,
  getAttribute(name) { return name === 'aria-selected' ? String(filterKey === key) : ''; },
  hasAttribute(name) { return name === 'aria-selected'; },
  click() { filterClicks.push(key); filterKey = key; },
  closest() { return null; },
  contains(node) { return node === this; },
  matches(selector) { return selector.split(/,\s*/).includes('button'); },
}));
const filterBar = {
  closest:() => null,
  getAttribute:name => name === 'role' ? 'tablist' : '',
  matches:selector => selector.split(/,\s*/).includes('[role="tablist"]'),
  contains(node) { return node === this || filterChips.includes(node); },
  querySelectorAll:selector => selector.startsWith('button,') ? filterChips : [],
};
for (const chip of filterChips) chip.parentElement = filterBar;
const filterSide = {
  contains:node => filterBar.contains(node) || node === staleAllList || node === selectedDirect,
  querySelectorAll:selector => selector.includes('[role="tablist"]') ? [filterBar]
    : selector.startsWith('button,') ? filterChips : [],
};
const staleAllList = {
  ...container, id:'pane-side', closest: selector => selector === '#side' ? filterSide : null, contains:node => node === selectedDirect,
  querySelectorAll: selector => selector.includes('[role="row"]') ? [selectedDirect] : [],
};
const filterPackets = [];
const filterSandbox = {
  ...dedicatedSandbox,
  Date: class extends Date { static now() { return now; } },
  window: { ...sandbox.window, __zhikeWsCollectorPurpose:'group-monitor', __zhikeWsCaptureSession:'fixture-filter-document',
    chrome:{ webview:{ postMessage:value => filterPackets.push(JSON.parse(value)) } } },
  document: { ...dedicatedSandbox.document, querySelector:()=>null,
    querySelectorAll: selector => selector.includes('#pane-side') ? [staleAllList] : [] },
};
vm.runInNewContext(script, filterSandbox);
const typedFilterToken = require('node:crypto').randomUUID().replaceAll('-', '');
for (let attempt = 0; attempt < 3; attempt++) {
  const switching = filterSandbox.window.__zhikeWsDiscoverGroupFilter(typedFilterToken);
  assert.equal(switching.switchPending, true, 'a pressed Groups chip cannot authorize stale All rows');
  assert.equal(switching.unverifiedGroupNames, undefined);
}
assert.deepEqual(filterClicks, ['groups'], 'polls do not repeatedly click the Groups filter');
assert.equal(filterSandbox.window.__zhikeWsDiscoverGroupFilter('0'.repeat(32)).reason, 'group-filter-interrupted');
filterSandbox.window.__zhikeWsCancelGroupFilter('fedcba9876543210fedcba9876543210');
assert.deepEqual(filterClicks, ['groups'], 'a stale command token cannot disturb the owned transition');
now += 7000;
const timedOutFilter = filterSandbox.window.__zhikeWsDiscoverGroupFilter(typedFilterToken);
assert.equal(timedOutFilter.supported, false);
assert.equal(timedOutFilter.reason, 'group-filter-unverified');
assert.deepEqual(filterClicks, ['groups', 'all'], 'failed verification restores the original official filter');
assert.equal(filterPackets.length, 0, 'no catalog commits for stale or unverified Groups filters');
filterSandbox.window.__zhikeStopCapture();

console.log('WS conversation identity runtime: structural rows, ambiguous identities, opened group envelopes and exact catalog acknowledgements passed');
