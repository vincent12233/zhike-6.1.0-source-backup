'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../resources/app/modules/ai-review-center-ui.js'), 'utf8');
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };
(async () => {
  const handlers = {}, calls = [], panel = { innerHTML: '' }, pending = new Map();
  let accountId = 'account-a', mounted = null;
  const target = { dataset: {}, appendChild(value) { mounted = value; }, addEventListener(kind, handler) { handlers[kind] = handler; }, removeEventListener() {} };
  Object.defineProperty(target.dataset, 'wsAccountId', { get: () => accountId });
  const context = { document: { body: {}, querySelector: selector => selector === '#stage4AiReviewCenter' ? mounted : target, createElement: () => panel },
    AbortController, setTimeout, clearTimeout, addEventListener() {}, MutationObserver: class { observe() {} },
    __stage4AiLease: { scopeKey: 'synthetic-only' }, __zhikeRegistryHost: { getStateVersion: () => '1' },
    fetch: async (url, init = {}) => {
      calls.push({ url, init }); const parsed = new URL(url, 'http://localhost');
      const key = `${init.method || 'GET'} ${parsed.pathname}`;
      if (pending.has(key)) { const wait = pending.get(key); pending.delete(key); return wait.promise; }
      return { ok: true, json: async () => parsed.pathname.includes('/jobs/detail') ? { privateEvidence: 'A-private-evidence' }
        : parsed.pathname.includes('suggestions') ? { suggestions: [{ id: 'suggestion', fieldName: 'occupation', candidateValue: 'Engineer', customerId: 'C', verificationStatus: 'pending', sourceEvidence: 'Synthetic statement', sourceMessageId: 'source-private-1', sourceAt: '2026-11-27T01:02:03Z', conflictReason: '人工锁定：occupation', reviewedBy: 'operator', reviewedAt: '2026-11-27T01:03:00Z' }] }
        : { jobs: [{ id: 'detail', jobType: 'customer_chat_analysis', status: 'completed' }] } };
    },
  };
  vm.runInNewContext(source, context); await tick();
  const click = (action, id = 'detail') => handlers.click({ target: { closest: () => ({ dataset: { stage4Action: action, jobId: id, suggestionId: id }, disabled: false }) } });
  const switchTo = id => { accountId = id; context.ZhikeAiReviewCenter.mount(); };
  const respond = (wait, data) => wait.resolve({ ok: true, json: async () => data });
  for (const value of ['source-private-1', '2026-11-27T01:02:03Z', '人工锁定：occupation', '2026-11-27T01:03:00Z']) assert.ok(panel.innerHTML.includes(value), value);
  await click('detail'); assert.match(panel.innerHTML, /A-private-evidence/);
  const detail = deferred(); pending.set('GET /api/ws/ai-pipeline/jobs/slow-detail', detail);
  const reading = click('detail', 'slow-detail');
  switchTo('account-b');
  assert.doesNotMatch(panel.innerHTML, /A-private-evidence/, 'A evidence disappears synchronously');
  await tick(); assert.ok(calls.filter(call => call.url.includes('accountId=account-b')).length >= 2, 'B loads without waiting for A');
  respond(detail, { privateEvidence: 'A-late-private-evidence' }); await reading;
  assert.doesNotMatch(panel.innerHTML, /A-late-private-evidence/);

  switchTo('account-a'); await tick();
  const old = deferred(); pending.set('GET /api/ws/ai-pipeline/jobs/aba-detail', old);
  const aba = click('detail', 'aba-detail'); switchTo('account-b'); switchTo('account-a'); await tick();
  respond(old, { privateEvidence: 'A-stale-after-return' }); await aba;
  assert.doesNotMatch(panel.innerHTML, /A-stale-after-return/, 'Same-account return does not accept an old generation');

  const mutation = deferred(); pending.set('POST /api/ws/ai-pipeline/suggestions/suggestion/approve', mutation);
  const approving = click('approve', 'suggestion');
  const posts = () => calls.filter(call => call.init.method === 'POST').length;
  const before = posts(); switchTo('account-b'); await tick();
  assert.doesNotMatch(panel.innerHTML, /data-stage4-action="approve"[^>]*disabled/, 'A mutation cannot lock B');
  switchTo('account-a'); await tick();
  assert.match(panel.innerHTML, /data-stage4-action="approve"[^>]*disabled/, 'Returning to A retains its in-flight write lock');
  await click('approve', 'suggestion'); assert.equal(posts(), before, 'No duplicate write while old mutation remains in flight');
  switchTo('account-b'); await tick();
  respond(mutation, { ok: true }); await approving;
  assert.match(panel.innerHTML, /账号 account-b/);
  assert.equal(posts(), before, 'Late mutation never replays against another account');

  const read = deferred(); pending.set('GET /api/ws/ai-pipeline/jobs', read);
  const oldRefresh = context.ZhikeAiReviewCenter.refresh();
  switchTo('account-c'); await tick(); const bSuggestionReads = calls.filter(call => call.url.includes('suggestions') && call.url.includes('accountId=account-b')).length;
  respond(read, { jobs: [{ id: 'late-b-job' }] }); await oldRefresh;
  assert.equal(calls.filter(call => call.url.includes('suggestions') && call.url.includes('accountId=account-b')).length, bSuggestionReads, 'Stale multi-step refresh cannot issue a follow-up request');
  assert.doesNotMatch(panel.innerHTML, /late-b-job/);
  assert.match(panel.innerHTML, /账号 account-c/);
  console.log('AI review ownership: 6 scenarios passed (evidence provenance, synchronous switch, late detail, ABA, per-account write ownership, stale multi-read)');
})().catch(error => { console.error(error); process.exitCode = 1; });
