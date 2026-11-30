'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '../resources/app/modules/business-enhancements.js'), 'utf8');
const tick = () => new Promise(resolve => setImmediate(resolve));
const settle = async () => { for (let i = 0; i < 4; i++) await tick(); };
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
const decode = value => String(value).replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// A small DOM surface for the real module's delegated events. It preserves
// element identity, modal visibility, form state and disabled controls.
class Element {
  constructor(tag = 'div', attrs = {}) {
    this.tagName = tag; this.attrs = attrs; this.children = []; this.parentElement = null; this.listeners = {};
    this.disabled = Object.hasOwn(attrs, 'disabled'); this.hidden = Object.hasOwn(attrs, 'hidden'); this._html = ''; this._value = undefined;
    this.classList = { contains: name => String(this.attrs.class || '').split(/\s+/).includes(name),
      add: name => { if (!this.classList.contains(name)) this.attrs.class = `${this.attrs.class || ''} ${name}`.trim(); },
      remove: name => { this.attrs.class = String(this.attrs.class || '').split(/\s+/).filter(value => value !== name).join(' '); } };
  }
  get id() { return this.attrs.id || ''; }
  get dataset() { return Object.fromEntries(Object.entries(this.attrs).filter(([key]) => key.startsWith('data-')).map(([key, value]) => [key.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase()), value])); }
  get value() { return this._value ?? (this.tagName === 'select' ? this.querySelector('option')?.attrs.value || '' : this.attrs.value || ''); }
  set value(value) { this._value = String(value); }
  get innerHTML() { return this._html; }
  set innerHTML(html) { this.children = []; this._value = undefined; this._html = String(html); this.parse(html); }
  parse(html) {
    const stack = [this];
    for (const token of String(html).match(/<[^>]*>|[^<]+/g) || []) {
      if (token.startsWith('</')) { if (stack.length > 1) stack.pop(); continue; }
      const open = token.match(/^<([a-z][\w-]*)([^>]*)>/i);
      if (!open) continue;
      const attrs = {};
      for (const attr of open[2].matchAll(/([\w-]+)(?:="([^"]*)")?/g)) attrs[attr[1]] = decode(attr[2] || '');
      const child = new Element(open[1], attrs); child.parentElement = stack.at(-1); child.parentElement.children.push(child);
      if (!['input', 'br', 'hr', 'img'].includes(open[1])) stack.push(child);
    }
  }
  insertAdjacentHTML(position, html) { assert.equal(position, 'beforeend'); this._html += html; this.parse(html); }
  matches(selector) {
    if (selector.startsWith('#')) return this.id === selector.slice(1);
    if (selector.startsWith('.')) return this.classList.contains(selector.slice(1));
    const attribute = selector.match(/^\[([\w-]+)(?:="([^"]*)")?\]$/);
    if (attribute) return Object.hasOwn(this.attrs, attribute[1]) && (attribute[2] === undefined || this.attrs[attribute[1]] === attribute[2]);
    return this.tagName === selector;
  }
  querySelectorAll(selector) {
    if (selector.includes(',')) return [...new Set(selector.split(',').flatMap(part => this.querySelectorAll(part)))];
    const parts = selector.split(' '), final = parts.pop();
    const matches = node => node.matches(final) && (!parts.length || node.parentElement?.closest(parts.join(' ')));
    const walk = root => root.children.flatMap(child => [child, ...walk(child)]);
    return walk(this).filter(matches);
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  closest(selector) { return this.matches(selector) ? this : this.parentElement?.closest(selector) || null; }
  addEventListener(type, handler) { (this.listeners[type] ||= []).push(handler); }
}

function harness() {
  const document = new Element('document');
  document.innerHTML = '<main id="viewContainer"><div class="page-heading"><div class="heading-actions"></div></div></main><div id="modalBackdrop" class="hidden"><div id="modal"></div></div>';
  const calls = [], notices = [], pending = new Map();
  let version = '7', flushes = 0, refreshed = 0, closed = 0, flushHook = null, refreshHook = null;
  let catalog = { version: '7', candidates: [{ canonicalPhone: '12345678901', customers: [
    { id: 'active', name: 'Active <customer>', phone: '12345678901', deleted: false, note: 'manual survivor note' },
    { id: 'old', name: 'Historical', phone: '12345678901', deleted: true, note: 'original source note' },
    { id: 'older', name: 'Other historical', phone: '12345678901', deleted: true },
  ] }], merges: [] };
  const state = { view: 'quality', customers: [{ id: 'local-only', phone: '1234567890' }], settings: { lastCustomerMerge: { backup: { customers: [{ id: 'must-never-restore' }] } } } };
  const host = { state, async flushStateWrites() { flushes++; if (flushHook) await flushHook(); }, getStateVersion: () => version,
    async refreshState() { refreshed++; return refreshHook ? refreshHook() : true; },
    openModal(title, subtitle, body, footer) { document.querySelector('#modal').innerHTML = body + footer; document.querySelector('#modalBackdrop').classList.remove('hidden'); },
    closeModal() { closed++; document.querySelector('#modalBackdrop').classList.add('hidden'); },
    toast: (...args) => notices.push(args), render() {},
    persist() { throw new Error('Merge UI must not persist local arrays'); },
    activity() { throw new Error('Merge UI must not create local merge records'); },
    snapshotBeforeWrite() { throw new Error('Merge snapshots are service-owned'); },
  };
  const preview = body => ({ previewToken: `token-${body.mergeId || body.duplicateId}`, version, preview: {
    mergeId: body.mergeId || 'merge-1',
    survivorId: 'active', duplicateId: body.duplicateId || 'old', canonicalPhone: '12345678901', policy: 'keep-survivor',
    counts: { ws_conversations: 2, '业务记录': 4 }, fieldConflicts: [{ field: 'note', survivorValue: '<script>keep</script>', duplicateValue: '<img src=x>' }],
    blockers: [], expiresAt: new Date(Date.now() + 600000).toISOString(),
  } });
  const context = { window: { __zhikeRegistryHost: host }, document, MutationObserver: class { observe() {} },
    requestAnimationFrame: callback => callback(), queueMicrotask, setTimeout, clearTimeout, console,
    fetch: async (url, init = {}) => {
      const body = init.body ? JSON.parse(init.body) : undefined, request = { url, init, body, flushes };
      calls.push(request);
      const queue = pending.get(url);
      if (queue?.length) return queue.shift()(request);
      const data = body === undefined ? catalog : url.endsWith('preview') ? preview(body) : { ok: true, mergeId: 'merge-1', revision: '8' };
      return { ok: true, json: async () => data };
    } };
  vm.runInNewContext(source, context, { filename: 'business-enhancements.js' });
  const node = selector => { const element = document.querySelector(selector); assert.ok(element, `missing ${selector}`); return element; };
  const click = async selector => { const target = node(selector); if (!target.disabled) for (const handler of document.listeners.click || []) handler({ target }); await settle(); };
  const change = (selector, value, event = 'change') => {
    const target = node(selector); target.value = value;
    for (let current = target; current; current = current.parentElement) for (const handler of current.listeners[event] || []) handler({ target });
  };
  const reply = (data, ok = true) => ({ ok, json: async () => data });
  return { document, calls, notices, host, node, click, change, reply, preview, api: context.window.ZhikeBusinessEnhancements,
    enqueue(route, handler) { const url = '/api/crm/customer-merges' + route; const queue = pending.get(url) || []; queue.push(handler); pending.set(url, queue); },
    setCatalog: value => { catalog = value; }, setVersion: value => { version = value; },
    setFlush: callback => { flushHook = callback; }, setRefresh: callback => { refreshHook = callback; },
    get refreshed() { return refreshed; }, get closed() { return closed; },
    async open(undo = false) { await click(`[data-business-enhance="${undo ? 'undo-merge' : 'merge'}"]`); },
    async validPreview() { change('#mergeReason', '人工核实同一客户', 'input'); await click('[data-be-action="merge-preview"]'); },
  };
}

test('service catalog owns pair selection, non-ten-digit identity and separate confirmation', async () => {
  const h = harness(), before = JSON.stringify(h.host.state);
  await h.open();
  assert.equal(h.node('#mergeSurvivor').value, 'active');
  assert.equal(h.node('#mergeDuplicate').value, 'old');
  assert.equal(h.node('#mergeSurvivor').querySelectorAll('option').length, 1);
  assert.equal(h.node('#mergeDuplicate').querySelectorAll('option').length, 2);
  assert.ok(h.node('[data-be-action="merge-confirm"]').disabled);
  await h.validPreview();
  assert.equal(h.calls.filter(call => call.url.endsWith('/commit')).length, 0, 'preview never commits');
  assert.deepEqual(h.calls.at(-1).body, { survivorId: 'active', duplicateId: 'old', reason: '人工核实同一客户' });
  assert.equal(h.calls.at(-1).init.headers['X-State-Version'], '7');
  assert.match(h.node('[data-merge-preview]').innerHTML, /&lt;script&gt;keep&lt;\/script&gt;/);
  assert.doesNotMatch(h.node('[data-merge-preview]').innerHTML, /<script>/);
  assert.match(h.node('[data-merge-preview]').innerHTML, /ws_conversations/);
  assert.equal(h.node('[data-be-action="merge-confirm"]').disabled, false);
  await h.click('[data-be-action="merge-confirm"]');
  assert.equal(h.closed, 1); assert.equal(h.refreshed, 2);
  assert.deepEqual(h.calls.at(-1).body, { previewToken: 'token-old', confirm: true });
  assert.equal(JSON.stringify(h.host.state), before, 'UI never mutates source arrays or legacy backup');
});

test('unknown blockers and unknown policies remain visible and prevent confirmation', async () => {
  for (const mutate of [result => result.preview.blockers.push({ code: 'UNRECOGNIZED_RISK', message: '<b>source evidence collision</b>' }), result => { result.preview.policy = 'replace-fields'; }]) {
    const h = harness(); await h.open();
    h.enqueue('/preview', ({ body }) => { const result = h.preview(body); mutate(result); return h.reply(result); });
    await h.validPreview();
    assert.ok(h.node('[data-be-action="merge-confirm"]').disabled);
    assert.match(h.node('[data-merge-preview]').innerHTML, /UNRECOGNIZED_RISK|UNKNOWN_POLICY/);
    assert.doesNotMatch(h.node('[data-merge-preview]').innerHTML, /<b>source/);
    await h.click('[data-be-action="merge-confirm"]');
    assert.equal(h.calls.filter(call => call.url.endsWith('/commit')).length, 0);
  }
});

test('late preview cannot survive source change, ABA selection, close or a new dialog', async () => {
  const h = harness(); await h.open(); const pending = deferred();
  h.enqueue('/preview', () => pending.promise);
  await h.validPreview();
  h.change('#mergeDuplicate', 'older'); h.change('#mergeDuplicate', 'old');
  pending.resolve(h.reply(h.preview({ duplicateId: 'old' }))); await settle();
  assert.equal(h.node('[data-merge-preview]').innerHTML, '');
  assert.ok(h.node('[data-be-action="merge-confirm"]').disabled);
  const second = deferred(); h.enqueue('/preview', () => second.promise);
  await h.click('[data-be-action="merge-preview"]');
  h.host.closeModal(); await h.open();
  second.resolve(h.reply(h.preview({ duplicateId: 'old' }))); await settle();
  assert.ok(h.node('[data-be-action="merge-confirm"]').disabled);
  assert.equal(h.node('[data-merge-preview]').innerHTML, '');
});

test('version is read after flush and changed preview version blocks any commit request', async () => {
  const h = harness(); await h.open(); h.setFlush(async () => h.setVersion('9'));
  await h.validPreview(); assert.equal(h.calls.at(-1).init.headers['X-State-Version'], '9');
  h.setFlush(async () => h.setVersion('10'));
  await h.click('[data-be-action="merge-confirm"]');
  assert.equal(h.calls.filter(call => call.url.endsWith('/commit')).length, 0);
  assert.equal(h.closed, 0); assert.ok(h.node('[data-be-action="merge-confirm"]').disabled);
  assert.match(h.node('[data-merge-notice]').textContent, /资料已改变/);
});

test('commit is globally single-flight and failure keeps the dialog without local rollback', async () => {
  const h = harness(); await h.open(); await h.validPreview(); const pending = deferred();
  h.enqueue('/commit', () => pending.promise);
  await h.click('[data-be-action="merge-confirm"]');
  await h.click('[data-be-action="merge-confirm"]');
  await h.click('[data-business-enhance="undo-merge"]');
  assert.equal(h.calls.filter(call => call.url.endsWith('/commit')).length, 1);
  pending.resolve(h.reply({ error: 'MERGE_REFERENCE_CHANGED' }, false)); await settle();
  assert.equal(h.closed, 0); assert.equal(h.refreshed, 1);
  assert.match(h.node('[data-merge-notice]').textContent, /MERGE_REFERENCE_CHANGED/);
  assert.ok(h.node('[data-be-action="merge-confirm"]').disabled);
});

test('committed mutation with failed refresh can only retry refresh', async () => {
  for (const failedRefresh of [async () => false, async () => { throw new Error('offline read'); }]) {
    const h = harness(); await h.open(); await h.validPreview(); h.setRefresh(failedRefresh);
    await h.click('[data-be-action="merge-confirm"]');
    assert.equal(h.closed, 0); assert.equal(h.calls.filter(call => call.url.endsWith('/commit')).length, 1);
    assert.equal(h.node('[data-be-action="merge-refresh-state"]').hidden, false);
    assert.ok(h.node('[data-be-action="merge-confirm"]').disabled);
    assert.match(h.node('[data-merge-notice]').textContent, /已合并.*刷新未完成/);
    await h.click('[data-be-action="merge-confirm"]');
    h.setRefresh(async () => true); await h.click('[data-be-action="merge-refresh-state"]');
    assert.equal(h.closed, 1); assert.equal(h.calls.filter(call => call.url.endsWith('/commit')).length, 1);
  }
});

test('undo selects only committed service ledger rows and requires its own preview', async () => {
  const h = harness(); await h.open(true);
  assert.ok(h.node('[data-be-action="merge-preview"]').disabled);
  assert.match(h.node('[data-merge-notice]').textContent, /旧版本整份备份不能用于撤销/);
  h.setCatalog({ candidates: [], version: '7', merges: [
    { id: 'already-undone', survivorId: 'active', duplicateId: 'old', status: 'undone', createdAt: '2026-11-28' },
    { id: 'earlier', survivorId: 'active', duplicateId: 'older', status: 'committed', createdAt: '2026-11-25' },
    { id: 'latest', survivorId: 'active', duplicateId: 'old', status: 'committed', createdAt: '2026-11-27' },
  ] });
  await h.click('[data-be-action="merge-reload"]');
  assert.equal(h.node('#mergeUndoId').value, 'latest');
  assert.equal(h.node('#mergeUndoId').querySelectorAll('option').length, 2);
  await h.validPreview();
  assert.ok(h.calls.at(-1).url.endsWith('/undo-preview'));
  assert.deepEqual(h.calls.at(-1).body, { mergeId: 'latest', reason: '人工核实同一客户' });
  await h.click('[data-be-action="merge-confirm"]');
  assert.ok(h.calls.at(-1).url.endsWith('/undo'));
  assert.equal(h.closed, 1);
  assert.equal(h.host.state.customers[0].id, 'local-only');
});

test('expired and malformed previews fail closed', async () => {
  for (const mutate of [result => { result.preview.expiresAt = '2020-01-01T00:00:00Z'; }, result => { result.preview.blockers = null; }, result => { result.preview.survivorId = 'different'; }]) {
    const h = harness(); await h.open();
    h.enqueue('/preview', ({ body }) => { const result = h.preview(body); mutate(result); return h.reply(result); });
    await h.validPreview(); assert.ok(h.node('[data-be-action="merge-confirm"]').disabled);
    assert.equal(h.calls.filter(call => call.url.endsWith('/commit')).length, 0);
  }
});

test('legacy customer-list entry uses the public server wizard without local deduplication', async () => {
  const h = harness(); h.host.state.view = 'customers';
  await h.api.openMergeWizard(); await settle();
  assert.equal(h.node('#mergeSurvivor').value, 'active');
  await h.validPreview();
  assert.equal(h.node('[data-be-action="merge-confirm"]').disabled, false);
  assert.deepEqual(h.host.state.customers, [{ id: 'local-only', phone: '1234567890' }]);
});

test('catalog reload refreshes external revisions before generating a new preview and fails closed on refresh errors', async () => {
  const h = harness(); await h.open();
  h.setRefresh(async () => { h.setVersion('12'); return true; });
  await h.click('[data-be-action="merge-reload"]');
  await h.validPreview();
  assert.equal(h.calls.at(-1).init.headers['X-State-Version'], '12');
  assert.equal(h.node('[data-be-action="merge-confirm"]').disabled, false);
  const callsBefore = h.calls.length;
  h.setRefresh(async () => false);
  await h.click('[data-be-action="merge-reload"]');
  assert.equal(h.calls.length, callsBefore, 'a failed state refresh cannot enable an independently fetched catalog');
  assert.ok(h.node('[data-be-action="merge-preview"]').disabled);
  assert.ok(h.node('[data-be-action="merge-confirm"]').disabled);
  assert.match(h.node('[data-merge-notice]').textContent, /版本刷新未完成/);
});

test('undo preview must name the selected service merge record', async () => {
  const h = harness();
  h.setCatalog({ version: '7', candidates: [], merges: [{ id: 'selected', survivorId: 'active', duplicateId: 'old', status: 'committed', createdAt: '2026-11-27' }] });
  await h.open(true);
  h.enqueue('/undo-preview', ({ body }) => { const result = h.preview(body); result.preview.mergeId = 'another-merge'; return h.reply(result); });
  await h.validPreview();
  assert.match(h.node('[data-merge-notice]').textContent, /范围或版本不匹配/);
  assert.ok(h.node('[data-be-action="merge-confirm"]').disabled);
  await h.click('[data-be-action="merge-confirm"]');
  assert.equal(h.calls.filter(call => call.url.endsWith('/undo')).length, 0);
});
