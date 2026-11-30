'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { enableLegacyCollectorInVm } = require('./legacy-ws-collector-fixture.cjs');

const repo = path.resolve(__dirname, '..', '..');
const host = fs.readFileSync(path.join(repo, 'desktop', 'src', 'Zhike.Desktop', 'Views', 'LegacyUiHostPage.xaml.cs'), 'utf8');
const match = host.match(/internal static string BuildWsCollectorScript\(string accountId\)\s*\{[\s\S]*?return \$\$"""([\s\S]*?)""";/);
assert.ok(match, 'WS collector raw script must remain embedded in the native host');
const script = match[1].replace(/\{\{encodedAccount\}\}/g, JSON.stringify('default'));

// The second virtual window supplies rows unavailable in the first window.
// The final payload must preserve those keys as well as obeying byte limits.
const rows = Array.from({ length: 5000 }, (_, id) => ({
  id,
  getAttribute(name) { return name === 'data-id' ? `chat-${id}` : name === 'data-chat-type' ? 'direct' : ''; },
  querySelector(selector) {
    if (selector.includes('[title]') || selector.includes('span[dir="auto"]')) {
      return { getAttribute: name => name === 'title' ? `客户 ${id}` : '', textContent: `客户 ${id}` };
    }
    return null;
  },
  querySelectorAll() { return []; },
  closest() { return null; },
  get innerText() { return `客户 ${id} 预览消息 ${id} ${'内容'.repeat(20)}`; },
  get textContent() { return this.innerText; },
}));
const firstWindow = rows.slice(0, 1000);
const lowerWindow = rows.slice(firstWindow.length);
const visibleRows = () => container.scrollTop < 400 ? firstWindow : lowerWindow;
const container = {
  scrollTop: 0,
  scrollHeight: 1200,
  clientHeight: 600,
  querySelectorAll(selector) {
    return selector.includes('listitem') || selector.includes('cell-frame-container') || selector.includes('[role="row"]') ? visibleRows() : [];
  },
  dispatchEvent() {},
};
const posted = [];
const frames = [];
const timers = [];
const selectsListRoot = selector => selector.split(',').some(part => part.trim() === '#pane-side');
const document = {
  body: {},
  querySelector(selector) {
    return selectsListRoot(selector) ? container : null;
  },
  querySelectorAll(selector) {
    if (selectsListRoot(selector)) return [container];
    if (selector.includes('msg-container') || selector.includes('data-pre-plain-text')) return [];
    if (selector.includes('listitem') || selector.includes('cell-frame-container') || selector.includes('[role="row"]')) return visibleRows();
    return [];
  },
};
const window = {
  chrome: { webview: { postMessage(raw) { posted.push(JSON.parse(raw)); } } },
  addEventListener() {},
};
class MutationObserver {
  constructor() {}
  observe() {}
  disconnect() {}
}
const sandbox = {
  window,
  document,
  MutationObserver,
  Event: class Event { constructor(type, options) { this.type = type; Object.assign(this, options); } },
  requestAnimationFrame(callback) { frames.push(callback); return frames.length; },
  setTimeout(callback) { timers.push(callback); return timers.length; },
  clearTimeout() {},
  setInterval() { return 1; },
  clearInterval() {},
  Date,
  JSON,
  Math,
  Set,
  Map,
  String,
  Number,
  Object,
  Array,
};
vm.runInNewContext(enableLegacyCollectorInVm(script), sandbox);
// The initial emit schedules a delayed background scan; isolate the explicit
// full-list call for deterministic assertions.
timers.length = 0;
const result = window.__zhikeWsDiscoverAll();
assert.equal(result.scanning, true);
while (frames.length) frames.shift()();

const scanPackets = posted.filter(packet => packet.scanned === true);
assert.ok(scanPackets.length > 1, 'large full-list scans must be split into multiple bridge packets');
const keys = scanPackets.flatMap(packet => packet.conversations.map(row => row.conversationKey));
assert.deepEqual(keys, rows.map(row => `chat-${row.id}`), 'chunks preserve every key in order without omitting or duplicating lower rows');
assert.equal(scanPackets.at(-1).conversations.at(-1).conversationKey, 'chat-4999', 'the final chunk contains the last row from the lower window');
assert.equal(container.scrollTop, 0, 'the complete scan restores the original scroll position');
const firstRow = scanPackets.flatMap(packet => packet.conversations).find(row => row.conversationKey === 'chat-0');
assert.equal(firstRow.displayName, '客户 0', 'chunk compaction must preserve string display names');
assert.match(firstRow.previewText, /客户 0/, 'chunk compaction must preserve list previews');
for (const [index, packet] of scanPackets.entries()) {
  const size = Buffer.byteLength(JSON.stringify(packet), 'utf8');
  assert.ok(size <= 700000, `collector packet exceeds the 700k safety budget: ${size}`);
  assert.equal(packet.chunkIndex, index);
  assert.equal(packet.chunkCount, scanPackets.length);
}
console.log('WS native collector chunk runtime: all 5,000 rows across both windows, including the final lower row, fit bounded UTF-8 payloads');

