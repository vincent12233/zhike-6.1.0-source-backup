'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { dirname, join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { readVisibleAnalysisSource } = require('../resources/app/modules/ws-visible-analysis-source.cjs');
const { createMockProvider } = require('../resources/app/modules/ai-mock-provider.js');
const wsCore = require('../resources/app/modules/ws-workbench-core.js');
const { createWsCaptureSidecar } = require('./helpers/ws-capture-sidecar-fixture.cjs');

const protocol = 'zhike.ws.ingest.batch.v2';
const authorityRoute = '/api/ws/ingest/authority';
const scanRoute = '/api/ws/ingest/scan';
const batchRoute = '/api/ws/ingest/batch';
const online = { accountId: 'default', sessionId: 'synthetic-ordinary-session-0001', modulePurpose: 'ordinary',
  kind: 'direct-visible', conversationKey: '12025550101@c.us' };

function query(fixture, sql, ...params) {
  const db = new DatabaseSync(fixture.databasePath, { readOnly: true });
  try { return db.prepare(sql).all(...params).map(row => ({ ...row })); } finally { db.close(); }
}

async function call(fixture, route, body, { expected = 200, native = true, method = 'POST', headers } = {}) {
  const response = await fixture.request(route, { method, native, headers, body });
  assert.equal(response.status, expected, route + ' ' + JSON.stringify(response.body));
  return response.body;
}

const acquire = async (fixture, scope) => (await call(fixture, authorityRoute, { ...scope, action: 'acquire' })).authority;
const begin = async (fixture, scope, scanId) => (await call(fixture, scanRoute, { ...scope, scanId })).scan;
const batch = (scan, packetId, chunkIndex = 0, chunkCount = 1) => ({
  ...scan, protocol, packetId, chunkIndex, chunkCount, final: chunkIndex === chunkCount - 1,
  capturedAt: '2026-11-20T11:00:00.000Z', scope: 'visible-authorized-content', connectorId: 'desktop-webview2',
  messages: [], checkpoints: [], groupEvents: [],
});

function messagePacket(scan, packetId, chunkIndex, chunkCount) {
  return { ...batch(scan, packetId, chunkIndex, chunkCount),
    messages: [{ accountId: scan.accountId, conversationKey: scan.conversationKey, conversationType: 'direct',
      externalMessageId: packetId, body: `Synthetic ${packetId}`, direction: 'incoming', directionSource: 'class-message-in' }] };
}

test('direct catalog persists explicit read proof only for a stable peer with zero unread', async t => {
  const fixture = await createWsCaptureSidecar();
  t.after(fixture.close);
  const grant = await acquire(fixture, { ...online, kind:'direct-catalog', conversationKey:'' });
  const scan = await begin(fixture, grant, 'read-proof-catalog');
  const checkpoints = [
    [online.conversationKey, 0, true], ['row-local', 0, true],
    ['12025550102@c.us', 1, true], ['12025550103@c.us', 0, false],
  ].map(([conversationKey,unreadCount,explicitDirectoryRead]) => ({
    conversationKey, conversationType:'direct', displayName:'Synthetic contact', unreadCount, explicitDirectoryRead
  }));
  await call(fixture,batchRoute,{...batch(scan,'read-proof-batch'),checkpoints});
  const read = query(fixture,"SELECT external_id FROM ws_conversations WHERE json_extract(data_json,'$.ordinaryReadKnown')=1");
  assert.deepEqual(read.map(row=>row.external_id),[online.conversationKey]);
});

test('S5 accepts an ordinary catalog heartbeat before any batch and keeps device operations isolated', async t => {
  const fixture = await createWsCaptureSidecar({ s5Qa: true });
  t.after(fixture.close);
  const scope = { ...online, kind: 'direct-catalog', conversationKey: '' };
  const authority = await acquire(fixture, scope);
  const route = '/api/ws/ordinary-history?accountId=default&includeStored=1';
  const heartbeat = { ...authority, snapshot: { observedAt: Date.now() - 100, rows: [] } };
  const submit = () => call(fixture, '/api/ws/ordinary-history/web-rows', heartbeat);
  assert.equal((await submit()).accepted, true);
  const { body } = await fixture.request(route);
  assert.equal(body.webSnapshot.observedAt, heartbeat.snapshot.observedAt);
  assert.equal(body.webSnapshot.rowCount, 0);
  assert.equal(body.webSnapshot.catalogOnly, true);
  assert.equal(body.active, false);
  assert.equal(body.stored, undefined);
  await call(fixture, route, { accountId: 'default' }, { expected: 403 });
  await call(fixture, authorityRoute, { ...authority, action: 'revoke' });
  assert.equal((await submit()).accepted, false);
  assert.equal((await fixture.request(route)).body.webSnapshot, undefined);
});

test('S5 relink barrier rejects old authorities, queued scans and new writes across restart without affecting other slots', async t => {
  const fixture = await createWsCaptureSidecar({ s5Qa: true });
  t.after(fixture.close);
  const accountId = 'used-dedicated-slot';
  const other = 'new-dedicated-slot';
  for (const id of [accountId, other]) await call(fixture, '/api/ws/accounts', { id, purpose:'group-monitor' }, { expected:201 });
  const route = '/api/ws/ingest/dedicated-slot-history';
  assert.equal((await call(fixture, route, { accountId }, { native:false, expected:403 })).code, 'WS_CAPTURE_AUTH_REQUIRED');
  await call(fixture, route, { accountId:'default' }, { expected:404 });
  assert.deepEqual(await call(fixture, route, { accountId }), { accountId, used:false });
  const scope = { accountId, modulePurpose:'group-monitor', kind:'group-catalog', conversationKey:'', sessionId:'synthetic-relink-session' };
  const authority = await acquire(fixture, scope);
  assert.deepEqual(await call(fixture, route, { accountId }), { accountId, used:true });
  const scan = await begin(fixture, authority, 'before-observed-qr');
  const packet = { ...batch(scan, 'before-relink'), scope:'background-collector', checkpoints:[{
    accountId, conversationKey:'919123456789-123456@g.us', conversationType:'group', displayName:'Synthetic group',
    coverage:'visible-chat-list', groupIdentitySource:'dom-data-id' }] };
  const key = createHash('sha256').update(accountId).digest('hex');
  writeFileSync(join(dirname(fixture.databasePath), 'dedicated-relink-' + key + '.qr'), '');
  async function denied(route, body) {
    assert.equal((await call(fixture, route, body, { expected:409 })).code, 'WS_CAPTURE_STALE_AUTHORITY');
  }
  await denied(batchRoute, packet);
  await denied(scanRoute, { ...authority, scanId:'after-qr' });
  await denied(authorityRoute, { ...scope, action:'acquire' });
  await fixture.restart();
  await denied(batchRoute, packet);
  await denied(authorityRoute, { ...scope, action:'acquire' });
  assert.deepEqual(query(fixture, 'SELECT packet_id FROM ws_capture_receipts'), []);
  assert.deepEqual(query(fixture, 'SELECT account_id FROM ws_group_index'), []);
  assert.deepEqual(await call(fixture, route, { accountId:other }), { accountId:other, used:false });
  await acquire(fixture, { ...scope, accountId:other });
  await acquire(fixture, online);
  await call(fixture, authorityRoute, { ...authority, action:'revoke' });
});

test('visible analysis proves each original in the current complete native foreground scan', async t => {
  const fixture = await createWsCaptureSidecar();
  t.after(fixture.close);
  // Close readers and writers when the test body exits, before fixture teardown removes the Windows files.
  using reader = new DatabaseSync(fixture.databasePath, { readOnly:true });
  const getSource = () => readVisibleAnalysisSource(reader, reader.prepare('SELECT id,account_id FROM ws_conversations WHERE external_id=?').get(online.conversationKey));
  const grant = await acquire(fixture, online);
  const first = await begin(fixture, grant, 'old-visible');
  const firstPacket = messagePacket(first, 'old-only');
  await call(fixture, batchRoute, firstPacket);
  const old = getSource();
  assert.deepEqual(old.messages.map(message => message.original_text), ['Synthetic old-only']);
  const scan = await begin(fixture, grant, 'new-visible');
  assert.equal(getSource(), null, 'a pending user scan supersedes the previous snapshot');
  const last = messagePacket(scan, 'last', 1, 2);
  await call(fixture, batchRoute, last);
  assert.equal(getSource(), null, 'out-of-order final chunk has no complete evidence');
  const firstOfTwo = messagePacket(scan, 'first', 0, 2);
  const stored = await call(fixture, batchRoute, firstOfTwo);
  const source = getSource();
  assert.deepEqual(source.messages.map(message => message.original_text), ['Synthetic first', 'Synthetic last']);
  assert.notEqual(old.sourceFingerprint, source.sourceFingerprint);
  assert.deepEqual(JSON.parse(source.messages[0].data_json), { source:'ws-webview2',directionSource:'class-message-in',directionVersion:4,previewOnly:false });
  assert.doesNotMatch(JSON.stringify(stored.receipt), /Synthetic first|original_text/);
  assert.equal(Object.hasOwn(stored.receipt, 'visibleMessageProofs'), false, 'internal evidence does not expand the bridge response');
  assert.deepEqual((await call(fixture, batchRoute + '?receiptOnly=1', firstOfTwo)).receipt, stored.receipt);
  const { id:conversationId } = reader.prepare('SELECT id FROM ws_conversations WHERE account_id=? AND external_id=?').get(online.accountId, online.conversationKey);
  assert.equal(readVisibleAnalysisSource(reader, { id:conversationId, account_id:'elsewhere' }), null);
  await fixture.restart();
  assert.deepEqual(getSource(), source);
  using writer = new DatabaseSync(fixture.databasePath);
  writer.prepare('UPDATE ws_messages SET original_text=? WHERE id=?').run('Changed independently', source.messages[0].id);
  assert.equal(getSource(), null, 'a locally altered original invalidates the entire scan');
  writer.prepare('UPDATE ws_messages SET original_text=? WHERE id=?').run('Synthetic first', source.messages[0].id);
  assert.equal(getSource().sourceFingerprint, source.sourceFingerprint);
  writer.prepare('UPDATE ws_conversations SET unread_count=1 WHERE id=?').run(conversationId);
  assert.equal(getSource(), null);
  writer.prepare('UPDATE ws_conversations SET unread_count=0 WHERE id=?').run(conversationId);
  const reacquired = await acquire(fixture, { ...online, sessionId:'replacement-ordinary-session-0002' });
  assert.notEqual(reacquired.authorityEpoch, grant.authorityEpoch);
  assert.equal(getSource(), null);
  const recaptured = await begin(fixture, reacquired, 'same-body-new-grant');
  const recapturedPacket = messagePacket(recaptured, 'new-packet');
  recapturedPacket.messages = firstPacket.messages;
  await call(fixture, batchRoute, recapturedPacket);
  assert.deepEqual(getSource().messages.map(message => message.original_text), ['Synthetic old-only']);
  assert.notEqual(getSource().sourceFingerprint, old.sourceFingerprint);
  await call(fixture, authorityRoute, { ...reacquired, action:'revoke' });
  assert.equal(getSource(), null);
});

test('visible analysis denies conflicting cached text, legacy receipts, unread capture and foreign message envelopes', async t => {
  const fixture = await createWsCaptureSidecar();
  t.after(fixture.close);
  using local = new DatabaseSync(fixture.databasePath);
  const getSource = () => readVisibleAnalysisSource(local, local.prepare('SELECT * FROM ws_conversations WHERE external_id=?').get(online.conversationKey));
  const grant = await acquire(fixture, online);
  const scan = await begin(fixture, grant, 'first-observation');
  const first = messagePacket(scan, 'baseline');
  await call(fixture, batchRoute, first);
  assert.ok(getSource());
  local.prepare("UPDATE ws_capture_receipts SET receipt_json=json_remove(receipt_json,'$.visibleMessageProofs') WHERE scan_ordinal=?").run(scan.scanOrdinal);
  assert.equal(getSource(), null, 'past receipts without message-level evidence require a fresh capture');
  const recapture = messagePacket(await begin(fixture, grant, 'recaptured-original'), 'recapture');
  recapture.messages = [{ ...first.messages[0], body:'Different captured bytes with the same external id' }];
  await call(fixture, batchRoute, recapture);
  assert.equal(getSource(), null, 'deduplication alone cannot attest a conflicting stored body');
  const unread = messagePacket(await begin(fixture, grant, 'unread-capture'), 'received-while-unread');
  unread.checkpoints.push({ conversationKey:online.conversationKey, conversationType:'direct', unreadCount:1 });
  await call(fixture, batchRoute, unread);
  local.prepare('UPDATE ws_conversations SET unread_count=0 WHERE external_id=?').run(online.conversationKey);
  assert.equal(getSource(), null, 'later clearing an unread marker does not certify an earlier unread capture');
  const foreign = messagePacket(await begin(fixture, grant, 'different-peer'), 'foreign-envelope');
  foreign.messages[0].externalMessageId = 'false_12025550102@c.us_FORGED';
  await call(fixture, batchRoute, foreign);
  assert.equal(getSource(), null);
});

test('continuous visible snapshots accumulate originals across moving windows, gaps and restart without widening AI coverage', async t => {
  const fixture = await createWsCaptureSidecar({ customerQa: true });
  t.after(fixture.close);
  using reader = new DatabaseSync(fixture.databasePath, { readOnly:true });
  const conversation = () => reader.prepare('SELECT * FROM ws_conversations WHERE account_id=? AND external_id=?')
    .get(online.accountId, online.conversationKey);
  const source = () => readVisibleAnalysisSource(reader, conversation());
  const originals = () => query(fixture, 'SELECT id,external_id,original_text FROM ws_messages ORDER BY external_id');
  const grant = await acquire(fixture, online);
  const snapshot = (scan, packetId, ids, chunkIndex = 0, chunkCount = 1) => ({ ...batch(scan, packetId, chunkIndex, chunkCount),
    messages: ids.map(id => ({ accountId:online.accountId, conversationKey:online.conversationKey, conversationType:'direct',
      externalMessageId:id, body:'Original ' + id, direction:'incoming', directionSource:'class-message-in', bodyAttribution:'direct-author' })),
    checkpoints:[{ conversationKey:online.conversationKey, conversationType:'direct', unreadCount:0,
      coverage:'visible-authorized-content', historyLoaded:false }] });
  const first = snapshot(await begin(fixture, grant, 'watch-first-window'), 'watch-first', ['a', 'b']);
  assert.equal((await call(fixture, batchRoute, first)).accepted, 2);
  const initialFingerprint = source().sourceFingerprint;
  const params = new URLSearchParams({ accountId:online.accountId, conversationId:conversation().id, coverage:'visible-authorized-content' });
  const eligibility = () => call(fixture, '/api/ws/analysis-eligibility?' + params, undefined, { method:'GET', native:false });
  assert.equal((await eligibility()).code, 'WS_CUSTOMER_LINK_PENDING');

  const next = await begin(fixture, grant, 'watch-second-window');
  assert.equal(source(), null, 'a new pending snapshot fences the previous AI scope');
  const tail = snapshot(next, 'watch-second-tail', ['c'], 1, 2);
  assert.equal((await call(fixture, batchRoute, tail)).receipt.complete, false);
  assert.equal(source(), null);
  const pendingOriginals = originals();
  await fixture.restart();
  assert.equal((await call(fixture, batchRoute, tail)).replay, true);
  assert.deepEqual(originals(), pendingOriginals);
  const head = snapshot(next, 'watch-second-head', ['b'], 0, 2);
  assert.equal((await call(fixture, batchRoute, head, { expected:409 })).code, 'WS_CAPTURE_STALE_AUTHORITY',
    'QA cannot turn an old-runtime incomplete snapshot into a fresh authorization');
  assert.equal(source(), null);
  assert.deepEqual(originals(), pendingOriginals);
  assert.equal((await eligibility()).code, 'WS_VISIBLE_CAPTURE_REQUIRED', 'QA recovery retains data but requires a fresh runtime capture for AI');

  const recovered = snapshot(await begin(fixture, grant, 'watch-fresh-runtime'), 'watch-recovered', ['b', 'c', 'd']);
  const recovery = await call(fixture, batchRoute, recovered);
  assert.equal(recovery.accepted, 1);
  assert.equal(recovery.deduplicated, 2);
  assert.equal((await eligibility()).code, 'WS_CUSTOMER_LINK_PENDING');
  assert.deepEqual(source().messages.map(message => message.external_id), ['b', 'c', 'd']);
  assert.notEqual(source().sourceFingerprint, initialFingerprint);
  const accumulated = originals();
  assert.deepEqual(accumulated.map(message => message.external_id), ['a', 'b', 'c', 'd']);
  const stableSource = source();
  assert.equal((await call(fixture, batchRoute, recovered)).replay, true);
  assert.deepEqual((await call(fixture, batchRoute + '?receiptOnly=1', recovered)).receipt, recovery.receipt);
  assert.deepEqual(originals(), accumulated);
  assert.deepEqual(source(), stableSource);

  const smaller = snapshot(await begin(fixture, grant, 'watch-smaller-window'), 'watch-smaller', ['d']);
  assert.equal((await call(fixture, batchRoute, smaller)).deduplicated, 1);
  assert.deepEqual(source().messages.map(message => message.external_id), ['d'], 'older stored text is outside the current rendered window');
  assert.deepEqual(originals(), accumulated, 'leaving the rendered window never deletes previously captured originals');
  assert.notEqual(JSON.parse(conversation().data_json).historyLoaded, true);
  assert.equal(JSON.parse(conversation().data_json).coverage, 'visible-authorized-content');

  const edited = snapshot(await begin(fixture, grant, 'watch-edited-original'), 'watch-edited', ['d']);
  edited.messages[0].body = 'Changed text under the same message identity';
  assert.equal((await call(fixture, batchRoute, edited)).receipt.complete, true);
  assert.deepEqual(originals(), accumulated, 'conflicting repeated identities do not overwrite stored originals');
  assert.equal(source(), null, 'a receipt cannot attest cached text that differs from this snapshot');
  await call(fixture, authorityRoute, { ...grant, action:'revoke' });
  for (const route of [batchRoute, batchRoute + '?receiptOnly=1']) {
    assert.equal((await call(fixture, route, edited, { expected:409 })).code, 'WS_CAPTURE_STALE_AUTHORITY');
  }
  assert.deepEqual(originals(), accumulated);
  assert.deepEqual(query(fixture, 'SELECT id FROM customers'), []);
  assert.deepEqual(query(fixture, 'SELECT id FROM ai_jobs'), []);
});

test('visible analysis accepts a recaptured numeric alias and commits its proof atomically with the original', async t => {
  const fixture = await createWsCaptureSidecar();
  t.after(fixture.close);
  using local = new DatabaseSync(fixture.databasePath);
  const first = await begin(fixture, await acquire(fixture, online), 'first-alias');
  await call(fixture, batchRoute, messagePacket(first, 'first-on-cus'));
  const conversation = local.prepare('SELECT * FROM ws_conversations WHERE external_id=?').get(online.conversationKey);
  const alias = { ...online, conversationKey:online.conversationKey.replace('@c.us','@s.whatsapp.net') };
  const current = await begin(fixture, await acquire(fixture, alias), 'second-alias');
  const item = messagePacket(current, 'second-on-s');
  item.messages[0].externalMessageId = 'false_12025550101@c.us_OPAQUE1';
  local.exec(`CREATE TRIGGER visible_proof_abort BEFORE UPDATE OF receipt_json ON ws_capture_receipts
    WHEN json_type(NEW.receipt_json,'$.visibleMessageProofs')='array' BEGIN SELECT RAISE(ABORT,'fixture'); END`);
  await call(fixture, batchRoute, item, { expected:503 });
  assert.equal(readVisibleAnalysisSource(local, conversation), null);
  assert.equal(local.prepare('SELECT COUNT(*) n FROM ws_messages WHERE external_id=?').get(item.messages[0].externalMessageId).n, 0);
  assert.equal(local.prepare('SELECT COUNT(*) n FROM ws_capture_receipts WHERE scan_ordinal=?').get(current.scanOrdinal).n, 0);
  local.exec('DROP TRIGGER visible_proof_abort');
  await call(fixture, batchRoute, item);
  assert.deepEqual(readVisibleAnalysisSource(local, conversation).messages.map(row => row.external_id), [item.messages[0].externalMessageId]);
});

test('one authorized watch can retain its observed cumulative window but a new grant cannot inherit that AI scope', async t => {
  const fixture = await createWsCaptureSidecar({ customerQa:true });
  t.after(fixture.close);
  const monitor = await groupObservationFixture(fixture, { verifiedDirectory:true });
  await monitor.capture('cumulative-watch-master', online.conversationKey);
  const grant = await acquire(fixture, online);
  const capture = async (owner, name, ids) => {
    const scan = await begin(fixture, owner, name);
    const packet = batch(scan, name);
    packet.messages = ids.map(id => ({ accountId:owner.accountId, conversationKey:owner.conversationKey, conversationType:'direct',
      externalMessageId:id, body:'Observed ' + id, direction:'incoming', directionSource:'class-message-in', bodyAttribution:'direct-author' }));
    return call(fixture, batchRoute, packet);
  };
  assert.equal((await capture(grant, 'watch-window-ab', ['a','b'])).accepted, 2);
  const accumulated = await capture(grant, 'watch-cumulative-abc', ['a','b','c']);
  assert.equal(accumulated.accepted, 1);
  assert.equal(accumulated.deduplicated, 2);
  const conversationId = query(fixture, 'SELECT id FROM ws_conversations WHERE account_id=? AND external_id=?', online.accountId, online.conversationKey)[0].id;
  const params = new URLSearchParams({ accountId:online.accountId, conversationId, coverage:'visible-authorized-content' });
  const eligible = () => call(fixture, '/api/ws/analysis-eligibility?' + params, undefined, { method:'GET', native:false });
  const source = await eligible();
  assert.equal(source.eligible, true);
  const transcript = await call(fixture, '/api/ws/analysis-transcript?' + params + '&sourceFingerprint=' + source.sourceFingerprint,
    undefined, { method:'GET', native:false });
  assert.deepEqual(transcript.messages.map(row => row.originalText), ['Observed a','Observed b','Observed c']);
  assert.equal(transcript.historyComplete, false);
  // Pausing collection at its capacity retains this same authorized evidence;
  // it does not claim older platform history or start a replacement scan.
  assert.equal((await eligible()).sourceFingerprint, source.sourceFingerprint);
  await call(fixture, authorityRoute, { ...grant, action:'revoke' });
  assert.equal((await eligible()).code, 'WS_VISIBLE_CAPTURE_REQUIRED');
  const renewed = await acquire(fixture, { ...online, sessionId:'synthetic-new-watch-session' });
  await capture(renewed, 'new-watch-only-d', ['d']);
  const fresh = await eligible();
  assert.equal(fresh.eligible, true);
  const freshTranscript = await call(fixture, '/api/ws/analysis-transcript?' + params + '&sourceFingerprint=' + fresh.sourceFingerprint,
    undefined, { method:'GET', native:false });
  assert.deepEqual(freshTranscript.messages.map(row => row.originalText), ['Observed d']);
  assert.equal(freshTranscript.historyComplete, false);
  assert.deepEqual(query(fixture, 'SELECT external_id FROM ws_messages ORDER BY external_id'), ['a','b','c','d'].map(external_id => ({ external_id })));
  assert.deepEqual(query(fixture, 'SELECT id FROM ai_jobs'), []);
});

test('desktop capture credential, exact account role, and legacy rejection are enforced by the real Sidecar', async t => {
  const fixture = await createWsCaptureSidecar({ legacyFixture: true });
  t.after(fixture.close);
  const attempt = { ...online, action: 'acquire' };
  assert.equal((await call(fixture, authorityRoute, attempt, { native: false, expected: 403 })).code, 'WS_CAPTURE_AUTH_REQUIRED');
  assert.equal((await call(fixture, authorityRoute, attempt, { expected: 403, headers: { origin: fixture.origin } })).code, 'WS_CAPTURE_AUTH_REQUIRED');
  assert.equal((await call(fixture, authorityRoute, attempt, { expected: 403, headers: { 'x-zhike-capture-token': 'wrong-key' } })).code, 'WS_CAPTURE_AUTH_REQUIRED');
  assert.equal((await call(fixture, authorityRoute, { ...attempt, kind: 'direct-history' }, { expected: 422 })).code, 'WS_CAPTURE_INVALID');
  assert.equal((await call(fixture, authorityRoute, { ...attempt, conversationKey: 'group-a@g.us' }, { expected: 422 })).code, 'WS_CAPTURE_INVALID');
  assert.equal((await call(fixture, authorityRoute, { ...attempt, conversationKey: 'unverified-display-name' }, { expected: 422 })).code, 'WS_CAPTURE_INVALID');
  assert.equal((await call(fixture, authorityRoute, { ...attempt, accountId: '' }, { expected: 422 })).code, 'WS_CAPTURE_INVALID');
  assert.equal((await call(fixture, authorityRoute, { ...attempt, modulePurpose: 'group-monitor', kind: 'group-catalog', conversationKey: '' }, { expected: 409 })).code, 'WS_CAPTURE_STALE_AUTHORITY');
  const legacy = { protocol: 'zhike.ws.ingest.batch.v1', accountId: 'default', messages: [] };
  assert.equal((await call(fixture, batchRoute, legacy, { expected: 409 })).code, 'WS_CAPTURE_V2_REQUIRED');
  assert.equal((await call(fixture, batchRoute, legacy, { native: false, expected: 409 })).code, 'WS_CAPTURE_V2_REQUIRED');
  assert.deepEqual(query(fixture, 'SELECT id FROM ws_capture_authorities'), []);
  const grant = await acquire(fixture, online);
  const scan = await begin(fixture, grant, 'empty-inventory');
  assert.equal((await call(fixture, scanRoute, { ...grant, scanId: 'renderer' }, { native: false, expected: 403 })).code, 'WS_CAPTURE_AUTH_REQUIRED');
  assert.equal((await call(fixture, batchRoute, batch(scan, 'unprivileged'), { native: false, expected: 403 })).code, 'WS_CAPTURE_AUTH_REQUIRED');
  const foreign = { ...messagePacket(scan, 'wrong-conversation'), messages: [{ ...messagePacket(scan, 'foreign').messages[0], conversationKey: '12025550109@c.us' }] };
  assert.equal((await call(fixture, batchRoute, foreign, { expected: 422 })).code, 'WS_CAPTURE_INVALID');
  const packet = messagePacket(scan, 'foreground-checks');
  assert.equal((await call(fixture, batchRoute, { ...packet, scope: 'background-collector' }, { expected: 422 })).code, 'WS_CAPTURE_INVALID');
  const directionless = { ...packet, messages: [{ ...packet.messages[0], directionSource: '' }] };
  assert.equal((await call(fixture, batchRoute, directionless, { expected: 422 })).code, 'WS_CAPTURE_INVALID');
  assert.deepEqual(query(fixture, 'SELECT packet_id FROM ws_capture_receipts'), []);
  assert.deepEqual(query(fixture, 'SELECT id FROM ws_messages'), []);
  const catalog = await begin(fixture, await acquire(fixture, { ...online, kind: 'direct-catalog', conversationKey: '' }), 'catalog-direct');
  const inventory = { ...batch(catalog, 'ordinary-inventory'), checkpoints: [{ accountId: online.accountId,
    conversationKey: online.conversationKey, conversationType: 'direct', displayName: 'Synthetic direct account' }] };
  assert.equal((await call(fixture, batchRoute, inventory)).receipt.complete, true);
  assert.equal(query(fixture, 'SELECT title FROM ws_conversations')[0].title, 'Synthetic direct account');
  assert.deepEqual(query(fixture, 'SELECT id FROM ws_messages'), []);
});

test('real messages and durable receipts commit once across gaps, restart, and late known scans', async t => {
  const fixture = await createWsCaptureSidecar();
  t.after(fixture.close);
  const grant = await acquire(fixture, online);
  assert.deepEqual(await acquire(fixture, online), grant);
  const old = await begin(fixture, grant, 'opaque-z');
  const current = await begin(fixture, grant, 'opaque-a');
  assert.ok(current.scanOrdinal > old.scanOrdinal);
  assert.deepEqual(await begin(fixture, grant, 'opaque-a'), current);
  const last = messagePacket(current, 'last', 1, 2);
  const receiptRoute = batchRoute + '?receiptOnly=1';
  assert.equal((await call(fixture, receiptRoute, last, { expected: 409 })).code, 'WS_CAPTURE_RECEIPT_MISSING');
  assert.equal(query(fixture, 'SELECT count(*) AS n FROM ws_messages')[0].n, 0);
  const finalFirst = await call(fixture, batchRoute, last);
  assert.equal(finalFirst.receipt.watermark, -1);
  assert.equal(finalFirst.receipt.complete, false);
  assert.equal(finalFirst.accepted, 1);
  assert.deepEqual(query(fixture, 'SELECT completed_ordinal FROM ws_capture_authorities'), [{ completed_ordinal: null }]);
  const first = messagePacket(current, 'first', 0, 2);
  await fixture.restart();
  assert.deepEqual((await call(fixture, receiptRoute, last)).receipt, finalFirst.receipt);
  const completed = await call(fixture, batchRoute, first);
  assert.equal(completed.receipt.watermark, 1);
  assert.equal(completed.receipt.complete, true);
  assert.equal(completed.receipt.coverage, 'visible-authorized-content');
  assert.equal((await call(fixture, batchRoute, { ...last, packetId: 'changed-id' }, { expected: 409 })).code, 'WS_CAPTURE_PACKET_CONFLICT');
  assert.equal((await call(fixture, batchRoute, { ...last, capturedAt: '2026-11-21T10:00:00Z' }, { expected: 409 })).code, 'WS_CAPTURE_PACKET_CONFLICT');

  const before = query(fixture, 'SELECT last_message_text, data_json FROM ws_conversations');
  assert.equal(before[0].last_message_text, 'Synthetic last', 'a late earlier chunk must not replace the newer display projection');
  const oldArrival = await call(fixture, batchRoute, messagePacket(old, 'late'));
  assert.equal(oldArrival.receipt.historical, true);
  assert.deepEqual(query(fixture, 'SELECT external_id FROM ws_messages ORDER BY external_id'),
    [{ external_id: 'first' }, { external_id: 'last' }, { external_id: 'late' }]);
  assert.deepEqual(query(fixture, 'SELECT latest_ordinal, completed_ordinal FROM ws_capture_authorities'),
    [{ latest_ordinal: current.scanOrdinal, completed_ordinal: current.scanOrdinal }]);
  assert.deepEqual(query(fixture, 'SELECT last_message_text, data_json FROM ws_conversations'), before);
  assert.notEqual(JSON.parse(before[0].data_json).historyLoaded, true);

  const rotated = await acquire(fixture, { ...online, sessionId: 'synthetic-next-session-0002' });
  assert.ok(rotated.authorityEpoch > grant.authorityEpoch);
  assert.equal((await call(fixture, receiptRoute, last, { expected: 409 })).code, 'WS_CAPTURE_STALE_AUTHORITY');
  assert.equal((await call(fixture, authorityRoute, { ...online, action: 'acquire' }, { expected: 409 })).code, 'WS_CAPTURE_STALE_AUTHORITY');
  await call(fixture, authorityRoute, { ...rotated, action: 'revoke' });
  const reacquired = await acquire(fixture, { ...online, sessionId: rotated.sessionId });
  assert.ok(reacquired.authorityEpoch > rotated.authorityEpoch);
  await call(fixture, '/api/ws/accounts/default', { enabled: false }, { method: 'PATCH' });
  await call(fixture, '/api/ws/accounts/default', { enabled: true }, { method: 'PATCH' });
  assert.equal((await call(fixture, scanRoute, { ...reacquired, scanId: 'before-disable' }, { expected: 409 })).code, 'WS_CAPTURE_STALE_AUTHORITY');
});

test('foreground machine JID resolves only an existing numeric alias in the same ordinary account', async t => {
  const fixture = await createWsCaptureSidecar();
  t.after(fixture.close);
  const observedKey = '12025550101@s.whatsapp.net';
  await call(fixture, '/api/ws/accounts', { id: 'other-account' }, { expected: 201 });
  const { id: localId } = await call(fixture, '/api/ws/conversations', { accountId: 'default',
    externalId: online.conversationKey, conversationType: 'direct' });
  await call(fixture, '/api/ws/conversations', { accountId: 'other-account', externalId: observedKey, conversationType: 'direct' });

  const firstAuthority = await acquire(fixture, online);
  const earlier = await begin(fixture, firstAuthority, 'same-opaque-scan');
  const observedAuthority = await acquire(fixture, { ...online, conversationKey: observedKey });
  assert.equal(observedAuthority.authorityEpoch, firstAuthority.authorityEpoch);
  const observed = await begin(fixture, observedAuthority, 'same-opaque-scan');
  assert.ok(observed.scanOrdinal > earlier.scanOrdinal);
  assert.equal((await call(fixture, batchRoute, messagePacket({ ...observed, scanOrdinal: earlier.scanOrdinal }, 'retargeted'),
    { expected: 409 })).code, 'WS_CAPTURE_STALE_SCAN');
  const capture = await call(fixture, batchRoute, messagePacket(observed, 'machine-alias-message'));
  assert.equal(capture.receipt.conversationKey, observedKey);
  assert.deepEqual(query(fixture, 'SELECT account_id,conversation_id FROM ws_messages'), [{ account_id: 'default', conversation_id: localId }]);
  assert.deepEqual(query(fixture, "SELECT external_id FROM ws_conversations WHERE account_id='default'"), [{ external_id: online.conversationKey }]);

  const { id: exactId } = await call(fixture, '/api/ws/conversations', { accountId: 'default', externalId: observedKey, conversationType: 'direct' });
  const exact = await begin(fixture, observedAuthority, 'existing-exact-record');
  await call(fixture, batchRoute, messagePacket(exact, 'machine-exact-message'));
  assert.deepEqual(query(fixture, "SELECT conversation_id FROM ws_messages WHERE external_id='machine-exact-message'"), [{ conversation_id: exactId }]);

  const lidKey = '12025550101@lid';
  const lidAuthority = await acquire(fixture, { ...online, conversationKey: lidKey });
  assert.notEqual(lidAuthority.authorityEpoch, observedAuthority.authorityEpoch);
  const lid = await begin(fixture, lidAuthority, 'opaque-lid');
  await call(fixture, batchRoute, messagePacket(lid, 'opaque-lid-message'));
  assert.deepEqual(query(fixture, `SELECT c.external_id FROM ws_messages m JOIN ws_conversations c ON c.id=m.conversation_id
    WHERE m.external_id='opaque-lid-message'`), [{ external_id: lidKey }]);
});

test('customer workspace resolves one committed peer in the requested account and fences conflicting aliases', async t => {
  const fixture = await createWsCaptureSidecar({ customerQa: true });
  t.after(fixture.close);
  const lookup = (accountId, directKey, expected = 200) => call(fixture,
    '/api/ws/conversations?' + new URLSearchParams({ accountId, directKey }), undefined, { method:'GET', native:false, expected });
  const peer = online.conversationKey;
  const alias = peer.replace('@c.us', '@s.whatsapp.net');
  await call(fixture, '/api/ws/accounts', { id:'peer-other' }, { expected:201 });
  await call(fixture, '/api/ws/accounts', { id:'groups-only', purpose:'group-monitor' }, { expected:201 });
  await call(fixture, '/api/ws/conversations', { accountId:'peer-other', externalId:peer, conversationType:'direct' });
  assert.deepEqual((await lookup('default', peer)).conversations, []);
  assert.equal((await lookup('', peer, 422)).code, 'WS_ACCOUNT_REQUIRED');
  assert.equal((await lookup('groups-only', peer, 422)).code, 'WS_ACCOUNT_PURPOSE');
  assert.equal((await lookup('default', '1234567@g.us', 422)).code, 'WS_DIRECT_CHAT_REQUIRED');
  const authority = await acquire(fixture, online);
  const scan = await begin(fixture, authority, 'first-visible-scoped');
  await call(fixture, batchRoute, messagePacket(scan, 'first-scoped'));
  const found = (await lookup('default', alias)).conversations;
  assert.equal(found.length, 1);
  assert.equal(found[0].externalId, peer);
  assert.equal(found[0].accountId, 'default');
  assert.deepEqual((await lookup('default', peer.replace('@c.us', '@lid'))).conversations, []);
  await call(fixture, '/api/ws/conversations', { accountId:'default', externalId:alias, conversationType:'direct' });
  assert.equal((await lookup('default', peer, 409)).code, 'WS_CAPTURE_SCOPE_AMBIGUOUS');
  const ambiguous = await begin(fixture, authority, 'duplicate-private-identity');
  const blocked = await call(fixture, batchRoute, messagePacket(ambiguous, 'ambiguous-private-capture'), { expected:409 });
  assert.equal(blocked.code, 'WS_CAPTURE_SCOPE_AMBIGUOUS');
  assert.deepEqual(query(fixture, 'SELECT external_id FROM ws_messages'), [{ external_id:'first-scoped' }]);
  assert.deepEqual(query(fixture, 'SELECT packet_id FROM ws_capture_receipts WHERE packet_id=?', 'ambiguous-private-capture'), []);
});

test('dedicated catalog discovers the first group without a monitoring target or profile', async t => {
  const fixture = await createWsCaptureSidecar();
  t.after(fixture.close);
  const accountId = 'dedicated-directory-fixture';
  const otherAccount = 'other-dedicated-directory';
  for (const id of [accountId, otherAccount]) {
    await call(fixture, '/api/ws/accounts', { id, purpose: 'group-monitor' }, { expected: 201 });
  }
  const groupJid = '12080000@g.us';
  const list = (id = accountId) => call(fixture, `/api/ws/accounts/${id}/groups?status=active`, undefined,
    { method: 'GET', native: false });
  const profilesPath = '/api/ws/group-monitors/profiles';
  assert.deepEqual((await call(fixture, `${profilesPath}?accountId=${accountId}`, undefined, { method: 'GET', native: false })).profiles, []);
  assert.deepEqual((await list()).groups, []);
  const scope = { accountId, modulePurpose: 'group-monitor', kind: 'group-catalog', conversationKey: '', sessionId: 'synthetic-directory-session' };
  assert.equal((await call(fixture, authorityRoute, { ...scope, action: 'acquire' },
    { native: false, expected: 403 })).code, 'WS_CAPTURE_AUTH_REQUIRED');
  const authority = await acquire(fixture, scope);
  const packet = (scan, packetId, displayName, jid = groupJid) => ({ ...batch(scan, packetId), scope: 'background-collector',
    checkpoints: [{ accountId, conversationKey: jid, conversationType: 'group', displayName }] });

  const first = await begin(fixture, authority, 'first-catalog-scan');
  const firstResult = await call(fixture, batchRoute, packet(first, 'discover-first-group', 'Visible group title'));
  assert.equal(firstResult.receipt.complete, true);
  assert.equal(firstResult.receipt.kind, 'group-catalog');
  const { groups: [discovered] } = await list();
  assert.equal(discovered.groupName, 'Visible group title');
  assert.equal(discovered.monitorTarget, null);
  assert.deepEqual((await list(otherAccount)).groups, []);
  assert.deepEqual((await list('default')).groups, []);
  assert.deepEqual(query(fixture, 'SELECT id FROM customers'), []);
  assert.deepEqual(query(fixture, 'SELECT id FROM ws_group_monitor_targets'), []);
  assert.deepEqual(query(fixture, 'SELECT id FROM ws_conversations'), []);

  const { profile } = await call(fixture, profilesPath, { accountId, enabled: false }, { expected: 201 });
  await call(fixture, `/api/ws/group-monitors/${profile.id}/targets/scan?accountId=${accountId}`, { accountId,
    targets: [{ groupJid, groupName: 'Operator group label', enabled: true, data: { sourceLabel: 'Synthetic source' } }] });
  const older = await begin(fixture, authority, 'older-catalog-scan');
  const fresh = await begin(fixture, authority, 'fresh-catalog-scan');
  assert.equal((await call(fixture, batchRoute, packet(fresh, 'refresh-visible-group', 'Updated platform title'))).receipt.complete, true,
    'an existing paused profile does not block directory refresh');
  assert.equal((await call(fixture, batchRoute, packet(older, 'late-existing-group', 'Older platform title'))).receipt.historical, true);
  const latest = (await list()).groups[0];
  assert.equal(latest.groupName, 'Operator group label');
  assert.deepEqual(latest.data, { sourceLabel: 'Synthetic source' });
  assert.equal(latest.monitorTarget.enabled, true);

  const waiting = await begin(fixture, authority, 'account-disabled-before-commit');
  const accountPath = `/api/ws/accounts/${accountId}`;
  await call(fixture, accountPath, { enabled: false }, { method: 'PATCH' });
  await call(fixture, accountPath, { enabled: true }, { method: 'PATCH' });
  assert.equal((await call(fixture, batchRoute, packet(waiting, 'stale-directory-entry', 'Stale unseen group', '12080004@g.us'),
    { expected: 409 })).code, 'WS_CAPTURE_STALE_AUTHORITY');
  await fixture.restart();
  assert.deepEqual((await list()).groups.map(row => [row.groupJid, row.groupName]), [[groupJid, 'Operator group label']]);
  assert.deepEqual((await list(otherAccount)).groups, []);
});

test('authorized group evidence survives restart and rename, stays scoped and cannot be forged by incomplete or old packets', async t => {
  const fixture = await createWsCaptureSidecar();
  t.after(fixture.close);
  const accountId = 'group-index-directory';
  const other = 'group-index-other';
  for (const id of [accountId, other]) await call(fixture, '/api/ws/accounts', { id, purpose: 'group-monitor' }, { expected: 201 });
  const jid = '12080010@g.us';
  const sameNameJid = '12080011@g.us';
  const importedJid = '12080012@g.us';
  const route = id => `/api/ws/accounts/${id}/groups`;
  const aliasRoute = (id, key) => `${route(id)}/${encodeURIComponent(key)}/alias`;
  const list = id => call(fixture, route(id), undefined, { native: false, method: 'GET' });
  const alias = (id, key, value, options = {}) => call(fixture, aliasRoute(id, key), { accountId: id, alias: value }, { native: false, method: 'PATCH', ...options });
  const scope = id => ({ accountId: id, modulePurpose: 'group-monitor', kind: 'group-catalog', conversationKey: '', sessionId: 'synthetic-group-index-session' });
  const row = (conversationKey, displayName, fields = {}) => ({ conversationKey, displayName, conversationType: 'group',
    adapterId: 'web-dom-controls', adapterVersion: 1, identityEvidence: 'owned-row-jid', coverage: 'page-list-scanned', ...fields });
  const packet = (scan, packetId, checkpoints, index, count) =>
    ({ ...batch(scan, packetId, index, count), scope: 'background-collector', checkpoints });

  // A historical project or imported directory label may contain a valid JID
  // and arbitrary data. Neither is the local native verification ledger.
  const { profile } = await call(fixture, '/api/ws/group-monitors/profiles', { accountId, enabled: false }, { expected: 201 });
  await call(fixture, `/api/ws/group-monitors/${profile.id}/targets/scan?accountId=${accountId}`, { accountId,
    targets: [{ groupJid: importedJid, groupName: 'Imported label', data: { identityStatus: 'verified', evidenceSource: 'local-ocr' } }] });
  assert.equal((await list(accountId)).groups.find(group => group.groupJid === importedJid).identityStatus, 'unverified');
  assert.equal((await alias(accountId, importedJid, 'Spoof rename', { expected: 404 })).code, 'GROUP_INDEX_NOT_VERIFIED');

  const grant = await acquire(fixture, scope(accountId));
  const first = await begin(fixture, grant, 'index-first');
  const invalid = [
    packet(first, 'ocr-mixed', [row(jid, 'Admitted side'), row(sameNameJid, 'OCR guess', { adapterId: 'local-ocr', identityEvidence: 'visual-only' })]),
    packet(first, 'wrong-coverage', [row(jid, 'Bad proof', { coverage: 'member-complete' })]),
    packet(first, 'wrong-binding', [row(jid, 'Bad proof', { identityEvidence: 'opened-pane-jid' })]),
    { ...packet(first, 'wrong-scope', [{ conversationKey: jid, conversationType: 'group', displayName: 'Legacy' }]), scope: 'visible-authorized-content' },
    { ...packet(first, 'wrong-connector', [{ conversationKey: jid, conversationType: 'group', displayName: 'Legacy' }]), connectorId: 'other' },
  ];
  for (const forged of invalid) assert.equal((await call(fixture, batchRoute, forged, { expected: 422 })).code, 'WS_CAPTURE_INVALID');
  assert.deepEqual(query(fixture, 'SELECT group_jid FROM ws_group_index'), []);
  assert.deepEqual(query(fixture, 'SELECT packet_id FROM ws_capture_receipts'), []);
  assert.equal((await list(accountId)).sync.verifiedGroupCount, 0);
  assert.equal((await list(accountId)).sync.lastSyncAt, '');

  const final = packet(first, 'index-final', [row(jid, 'Shared label'), row(jid, 'Shared label')], 1, 2);
  const finalWithGap = (await call(fixture, batchRoute, final)).receipt;
  assert.equal(finalWithGap.complete, false);
  assert.equal(finalWithGap.completedAt, undefined);
  const partialDirectory = await list(accountId);
  assert.equal(partialDirectory.sync.lastSyncAt, '');
  const firstItem = partialDirectory.groups.find(group => group.groupJid === jid);
  assert.equal(firstItem.identityStatus, 'verified');
  assert.equal(firstItem.verifiedName, 'Shared label');
  assert.equal(firstItem.completeness, 'partial');
  assert.equal(firstItem.evidenceSource, 'web-dom-controls');
  assert.equal(firstItem.identityEvidence, 'owned-row-jid');
  assert.equal(firstItem.adapterVersion, 1);
  assert.ok(firstItem.firstVerifiedAt && firstItem.lastVerifiedAt);
  assert.deepEqual(firstItem.aliases.map(item => item.name), ['Shared label']);
  const early = packet(first, 'index-earlier', [
    row(sameNameJid, 'Shared label'),
    row(jid, 'Shared label', { adapterId: 'web-dom-opened-group', identityEvidence: 'opened-pane-jid' }),
  ], 0, 2);
  const firstSuccess = (await call(fixture, batchRoute, { ...early, completedAt: '1900-01-01T00:00:00.000Z' })).receipt;
  assert.equal(firstSuccess.complete, true);
  assert.match(firstSuccess.completedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  assert.notEqual(firstSuccess.completedAt, early.capturedAt);
  assert.notEqual(firstSuccess.completedAt, '1900-01-01T00:00:00.000Z');
  const complete = await list(accountId);
  assert.equal(complete.sync.lastSyncAt, firstSuccess.completedAt);
  assert.deepEqual(complete.groups.filter(group => group.identityStatus === 'verified').map(group => group.groupJid).sort(), [jid, sameNameJid]);
  assert.equal(complete.sync.lastEvidenceCompleteness, 'bounded-scan-complete');
  assert.equal(complete.groups.find(group => group.groupJid === jid).evidenceSource, 'web-dom-controls', 'a late earlier chunk cannot replace newer row provenance');
  assert.equal(complete.sync.verifiedGroupCount, 2);
  assert.equal(complete.sync.unverifiedGroupCount, 1);
  const replayedFinal = await call(fixture, batchRoute, final);
  assert.equal(replayedFinal.replay, true);
  assert.deepEqual(replayedFinal.receipt, finalWithGap);
  const replayedCompletion = await call(fixture, batchRoute + '?receiptOnly=1', { ...early, completedAt: '1900-01-01T00:00:00.000Z' });
  assert.equal(replayedCompletion.replay, true);
  assert.deepEqual(replayedCompletion.receipt, firstSuccess);
  assert.equal((await list(accountId)).sync.lastSyncAt, firstSuccess.completedAt);
  assert.equal((await alias(accountId, jid, 'Operator display alias')).group.alias, 'Operator display alias');
  assert.equal((await alias(other, jid, 'Cross-account label', { expected: 404 })).code, 'GROUP_INDEX_NOT_VERIFIED');

  const old = await begin(fixture, grant, 'index-late');
  const renamed = await begin(fixture, grant, 'index-renamed');
  const visible = { adapterId: 'web-dom-visible-list', coverage: 'verified-visible-sidebar' };
  const visibleSuccess = (await call(fixture, batchRoute, packet(renamed, 'renamed-visible', [row(jid, 'New platform label', visible)]))).receipt;
  const oldReceipt = (await call(fixture, batchRoute, packet(old, 'stale-rename', [row(jid, 'Late old name')]))).receipt;
  assert.equal(oldReceipt.historical, true);
  assert.equal(oldReceipt.completedAt, undefined);
  const afterVisible = await list(accountId);
  assert.equal(afterVisible.sync.lastSyncAt, visibleSuccess.completedAt);
  const after = afterVisible.groups.find(group => group.groupJid === jid);
  assert.equal(after.alias, 'Operator display alias');
  assert.equal(after.verifiedName, 'New platform label');
  assert.equal(after.firstVerifiedAt, firstItem.firstVerifiedAt);
  assert.ok(after.lastVerifiedAt >= firstItem.lastVerifiedAt);
  assert.equal(after.completeness, 'partial', 'a committed visible view does not establish full coverage');
  assert.deepEqual(after.aliases.map(item => item.name), ['New platform label', 'Shared label']);
  assert.equal((await list(accountId)).groups.find(group => group.groupJid === sameNameJid).identityStatus, 'verified');

  const conflict = await begin(fixture, grant, 'index-conflicting-labels');
  await call(fixture, batchRoute, packet(conflict, 'conflicting-labels', [row(jid, 'Conflict A'), row(jid, 'Conflict B')]));
  const conflicting = (await list(accountId)).groups.find(group => group.groupJid === jid);
  assert.equal(conflicting.anomaly, 'title-conflict');
  assert.equal(conflicting.verifiedName, 'New platform label');
  assert.deepEqual(conflicting.aliases, after.aliases);
  assert.equal((await list(accountId)).sync.lastEvidenceCompleteness, 'partial');

  const mixed = await begin(fixture, grant, 'mixed-opened-pane-and-bounded-list');
  const openedJid = '12080013@g.us';
  const mixedResult = await call(fixture, batchRoute, packet(mixed, 'mixed-adapter', [
    row(sameNameJid, 'Confirmed list group', { adapterId: 'web-dom-group-search' }),
    row(openedJid, 'Confirmed open group', { adapterId: 'web-dom-opened-group', identityEvidence: 'opened-pane-jid' }),
  ]));
  assert.equal(mixedResult.receipt.complete, true);
  const mixedDirectory = await list(accountId);
  assert.equal(mixedDirectory.groups.find(group => group.groupJid === sameNameJid).completeness, 'bounded-scan-complete');
  assert.equal(mixedDirectory.groups.find(group => group.groupJid === openedJid).completeness, 'partial');
  assert.equal(mixedDirectory.sync.lastEvidenceCompleteness, 'partial');

  const incremental = await begin(fixture, grant, 'verified-incremental-group');
  await call(fixture, batchRoute, packet(incremental, 'incremental-group', [
    row(openedJid, 'Incremental observed title', { adapterId: 'web-dom-incremental-list', coverage: 'rendered-list-only' }),
  ]));
  const incrementalDirectory = await list(accountId);
  assert.equal(incrementalDirectory.groups.find(group => group.groupJid === openedJid).verifiedName, 'Incremental observed title');
  assert.equal(incrementalDirectory.sync.lastEvidenceCompleteness, 'partial');

  const duringVisit = await begin(fixture, grant, 'index-during-authorized-visit');
  await call(fixture, batchRoute, packet(duringVisit, 'visible-during-visit', [
    row(openedJid, 'Observed during visit', { adapterId: 'web-dom-visible-list', coverage: 'monitor-visit-in-progress' }),
  ]));
  assert.equal((await list(accountId)).groups.find(group => group.groupJid === openedJid).completeness, 'partial');

  const secondAuthority = await acquire(fixture, scope(other));
  const secondCatalog = await begin(fixture, secondAuthority, 'other-independent-jid');
  await call(fixture, batchRoute, packet(secondCatalog, 'legacy-label', [{ conversationKey: jid, conversationType: 'group', displayName: 'Same JID on other account' }]));
  const db = new DatabaseSync(fixture.databasePath);
  try {
    db.prepare("UPDATE ws_capture_receipts SET receipt_json=json_remove(receipt_json,'$.completedAt') WHERE packet_id=?").run('legacy-label');
  } finally { db.close(); }
  const legacyDirectory = await list(other);
  const otherOnly = legacyDirectory.groups[0];
  assert.ok(legacyDirectory.sync.lastVerifiedAt);
  assert.equal(legacyDirectory.sync.lastSyncAt, '', 'a preexisting completed receipt has no known server completion time');
  assert.equal(otherOnly.evidenceSource, 'native-catalog');
  assert.equal(otherOnly.adapterVersion, 0);
  assert.equal(otherOnly.alias, '');

  const priorSyncTime = (await list(accountId)).sync.lastSyncAt;
  const queued = await begin(fixture, grant, 'index-revoked');
  const queuedFinal = packet(queued, 'index-queued-final', [row(openedJid, 'Observed during visit')], 1, 2);
  assert.equal((await call(fixture, batchRoute, queuedFinal)).receipt.completedAt, undefined);
  assert.equal((await list(accountId)).sync.lastSyncAt, priorSyncTime);
  await call(fixture, authorityRoute, { ...grant, action: 'revoke' });
  assert.equal((await call(fixture, batchRoute, packet(queued, 'revoked-index', [row(importedJid, 'Never written')], 0, 2), { expected: 409 })).code, 'WS_CAPTURE_STALE_AUTHORITY');
  const beforeRestart = await list(accountId);
  await fixture.restart();
  assert.deepEqual(await list(accountId), beforeRestart);
  assert.deepEqual(query(fixture, 'SELECT id FROM customers'), []);
  assert.deepEqual(query(fixture, 'SELECT id FROM ws_group_membership_events'), []);
  assert.deepEqual(query(fixture, 'SELECT id FROM ws_messages'), []);
});

test('catalog receipts preserve each scoped DOM proof and incremental scans require a row-owned peer', async t => {
  const fixture = await createWsCaptureSidecar();
  t.after(fixture.close);
  const accountId = 'scoped-dom-proof-fixture';
  await call(fixture, '/api/ws/accounts', { id: accountId, purpose: 'group-monitor' }, { expected: 201 });
  const grant = await acquire(fixture, { accountId, modulePurpose: 'group-monitor', kind: 'group-catalog',
    conversationKey: '', sessionId: 'synthetic-dom-proof-session' });
  const directProof = 'owned-row-jid';
  const envelopeProof = 'owned-row-envelope';
  const previewProof = 'scoped-preview-envelope';
  const row = (index, identityEvidence) => ({ accountId, conversationKey: `1208210${index}@g.us`, conversationType: 'group',
    displayName: 'Same visible group title', adapterId: 'web-dom-controls', adapterVersion: 1, identityEvidence, coverage: 'page-list-scanned' });
  const getGroups = () => call(fixture, `/api/ws/accounts/${accountId}/groups`, undefined, { method: 'GET', native: false });
  const first = await begin(fixture, grant, 'scoped-dom-proofs');
  const captured = { ...batch(first, 'scoped-dom-proofs'), scope: 'background-collector',
    checkpoints: [row(1, directProof), row(2, envelopeProof), row(3, previewProof)] };
  const completed = (await call(fixture, batchRoute, captured)).receipt;
  assert.equal(completed.complete, true);
  assert.deepEqual(query(fixture, 'SELECT group_jid,identity_evidence FROM ws_group_index ORDER BY group_jid'), [
    { group_jid: '12082101@g.us', identity_evidence: directProof },
    { group_jid: '12082102@g.us', identity_evidence: envelopeProof },
    { group_jid: '12082103@g.us', identity_evidence: previewProof },
  ]);
  assert.deepEqual((await getGroups()).groups.map(group => group.verifiedName),
    Array(3).fill('Same visible group title'));
  assert.deepEqual((await call(fixture, batchRoute + '?receiptOnly=1', captured)).receipt, completed);

  const second = await begin(fixture, grant, 'incremental-row-owned-proofs');
  const incremental = (index, proof) => ({ ...row(index, proof), adapterId: 'web-dom-incremental-list', coverage: 'rendered-list-only' });
  const invalid = { ...batch(second, 'incremental-invalid-preview'), scope: 'background-collector',
    checkpoints: [incremental(4, directProof), incremental(5, previewProof)] };
  assert.equal((await call(fixture, batchRoute, invalid, { expected: 422 })).code, 'WS_CAPTURE_INVALID');
  assert.equal((await call(fixture, batchRoute + '?receiptOnly=1', invalid, { expected: 422 })).code, 'WS_CAPTURE_INVALID');
  assert.equal((await getGroups()).sync.verifiedGroupCount, 3);
  assert.deepEqual(query(fixture, 'SELECT packet_id FROM ws_capture_receipts'), [{ packet_id: 'scoped-dom-proofs' }]);
  const valid = { ...invalid, packetId: 'incremental-row-owned', checkpoints: [incremental(4, directProof), incremental(6, envelopeProof)] };
  assert.equal((await call(fixture, batchRoute, valid)).receipt.complete, true);
  assert.equal((await getGroups()).sync.verifiedGroupCount, 5);

  const third = await begin(fixture, grant, 'independently-opened-pane');
  const openedJid = '12082107@g.us';
  const opened = { ...batch(third, 'opened-pane', 0, 1), scope: 'background-collector', checkpoints: [{
    ...row(7, 'opened-pane-jid'), displayName: openedJid, adapterId: 'web-dom-opened-group', coverage: 'opened-group-only',
  }] };
  const openedReceipt = (await call(fixture, batchRoute, opened)).receipt;
  assert.equal(openedReceipt.complete, true);
  const directory = await getGroups();
  const item = directory.groups.find(group => group.groupJid === openedJid);
  assert.equal(item.identityStatus, 'verified');
  assert.equal(item.identityEvidence, 'opened-pane-jid');
  assert.equal(item.verifiedName, '');
  assert.deepEqual(item.aliases, []);
  assert.equal(item.completeness, 'partial');
  assert.equal(directory.sync.lastEvidenceCompleteness, 'partial');
  assert.equal(directory.sync.lastSyncAt, openedReceipt.completedAt);
});

test('bounded opened-pane evidence commits with exact type, names and partial coverage', async t => {
  const fixture = await createWsCaptureSidecar();
  t.after(fixture.close);
  const accountId = 'synthetic-opened-pane-proof';
  await call(fixture, '/api/ws/accounts', { id:accountId, purpose:'group-monitor' }, { expected:201 });
  const scope = { accountId, modulePurpose:'group-monitor', kind:'group-catalog', conversationKey:'', sessionId:'synthetic-opened-pane-proof-session' };
  const authority = await acquire(fixture, scope);
  const first = await begin(fixture, authority, 'one-open-group');
  const jid = '120388501230000001@g.us';
  const peer = '120388504560000002@g.us';
  const evidence = 'opened-pane-message-quorum';
  const titledEvidence = 'opened-pane-message-quorum-titled';
  const headerEvidence = 'opened-pane-owned-header';
  const titledHeaderEvidence = 'opened-pane-owned-header-titled';
  const entry = (key, coverage = 'opened-group-only') => ({ accountId, conversationKey:key, displayName:key,
    conversationType:'group', adapterId:'web-dom-opened-group', identityEvidence:evidence, adapterVersion:1, coverage });
  const packet = (scan, packetId, checkpoints) => ({ ...batch(scan, packetId), scope:'background-collector', checkpoints });
  const titled = (key, displayName, coverage = 'page-list-limit') => ({ ...entry(key, coverage), displayName, identityEvidence:titledEvidence });
  const header = (key, coverage = 'page-list-limit') => ({ ...entry(key, coverage), identityEvidence:headerEvidence });
  const titledHeader = (key, displayName, coverage = 'page-list-limit') => ({ ...header(key, coverage), displayName, identityEvidence:titledHeaderEvidence });
  const denied = [
    [{ ...entry(jid), displayName:'UNBOUND SIDEBAR LABEL' }],
    [{ ...entry(jid), adapterId:'web-dom-visible-list' }],
    [entry('not-canonical@g.us')],
    [entry(jid, 'page-list-scanned')],
    [entry(jid), entry(peer)],
    [entry(jid, 'page-list-limit'), { ...entry(peer, 'page-list-limit'), identityEvidence:'opened-pane-jid' }],
    [titled(jid, 'Book Club', 'opened-group-only')],
    [titled(jid, 'WhatsApp')],
    [titled(jid, 'Group\u202e')],
    [titled(jid, '+12345678901')],
    [titled(jid, 'https://fixture.invalid')],
    [titled(jid, 'Limited Group\n')],
    [titled(jid, 9876)],
    [titled(jid, 'Safe Label'), titled(jid, 'Other Label')],
    [header(jid, 'opened-group-only')],
    [{ ...header(jid), displayName:'Unbound title' }],
    [{ ...header(jid), adapterId:'web-dom-visible-list' }],
    [header('not-canonical@g.us')],
    [header(jid), { ...entry(peer, 'page-list-limit'), identityEvidence:'opened-pane-jid' }],
    [titledHeader(jid, 'Safe group name', 'opened-group-only')],
    [titledHeader(jid, 'Safe group name', 'page-list-scanned')],
    [titledHeader(jid, jid)],
    [titledHeader(jid, 'Unsafe name\u202e')],
    [{ ...titledHeader(jid, 'Safe group name'), adapterId:'web-dom-visible-list' }],
    [titledHeader(jid, 'Safe group name'), titledHeader(jid, 'Different group name')],
  ];
  for (const [index, checkpoints] of denied.entries()) {
    const invalid = packet(first, `rejected-opened-proof-${index}`, checkpoints);
    assert.equal((await call(fixture, batchRoute, invalid, { expected:422 })).code, 'WS_CAPTURE_INVALID');
  }
  assert.deepEqual(query(fixture, 'SELECT packet_id FROM ws_capture_receipts'), []);
  const one = packet(first, 'id-only', [entry(jid)]);
  const written = (await call(fixture, batchRoute, one)).receipt;
  assert.equal(written.complete, true);
  assert.deepEqual((await call(fixture, `${batchRoute}?receiptOnly=1`, one)).receipt, written);
  const second = await begin(fixture, authority, 'two-open-groups');
  const many = packet(second, 'multiple-bounded', [entry(jid, 'page-list-limit'), entry(peer, 'page-list-limit')]);
  assert.equal((await call(fixture, batchRoute, many)).receipt.complete, true);
  const durable = query(fixture, 'SELECT group_jid,verified_name,identity_evidence,coverage,completeness FROM ws_group_index ORDER BY group_jid');
  assert.deepEqual(durable, [jid, peer].map(group_jid => ({ group_jid, verified_name:'', identity_evidence:evidence,
    coverage:'page-list-limit', completeness:'partial' })));
  const third = await begin(fixture, authority, 'named-group-proof');
  const sharedName = '同名群组';
  assert.equal((await call(fixture, batchRoute, packet(third, 'same-display-names', [titled(jid, sharedName), titled(peer, sharedName)]))).receipt.complete, true);
  const fourth = await begin(fixture, authority, 'rename-by-same-group-proof');
  const verifiedName = '已核实的群新名';
  assert.equal((await call(fixture, batchRoute, packet(fourth, 'renamed-and-unnamed', [titled(jid, verifiedName), entry(peer, 'page-list-limit')]))).receipt.complete, true);
  const named = query(fixture, 'SELECT group_jid, verified_name, aliases_json, identity_evidence FROM ws_group_index ORDER BY group_jid');
  assert.equal(named[0].verified_name, verifiedName);
  assert.equal(named[0].identity_evidence, titledEvidence);
  assert.deepEqual(JSON.parse(named[0].aliases_json).map(item => item.name), [verifiedName, sharedName]);
  assert.equal(named[1].group_jid, peer);
  assert.equal(named[1].verified_name, sharedName);
  const fifth = await begin(fixture, authority, 'header-and-message-proof');
  const newHeader = '120388504560000003@g.us';
  assert.equal((await call(fixture, batchRoute, packet(fifth, 'mixed-manual-proof', [header(newHeader), entry(peer, 'page-list-limit')]))).receipt.complete, true);
  assert.deepEqual(query(fixture, 'SELECT verified_name, identity_evidence, completeness FROM ws_group_index WHERE group_jid=?', newHeader),
    [{ verified_name:'', identity_evidence:headerEvidence, completeness:'partial' }]);
  const sixth = await begin(fixture, authority, 'titled-owning-header');
  const titledHeaderPacket = packet(sixth, 'bound-header-title', [titledHeader(newHeader, sharedName), header(peer)]);
  assert.equal((await call(fixture, batchRoute, titledHeaderPacket)).receipt.complete, true);
  await fixture.restart();
  assert.deepEqual(query(fixture, 'SELECT verified_name, identity_evidence, name_scan_ordinal, scan_ordinal FROM ws_group_index WHERE group_jid=?', newHeader),
    [{ verified_name:sharedName, identity_evidence:headerEvidence, name_scan_ordinal:sixth.scanOrdinal,
      scan_ordinal:sixth.scanOrdinal }]);
  assert.deepEqual(query(fixture, 'SELECT id FROM ws_messages'), []);
  assert.deepEqual(query(fixture, 'SELECT id FROM ws_group_membership_events'), []);
});

test('group catalog evidence and the capture receipt roll back together on SQLite failure', async t => {
  const fixture = await createWsCaptureSidecar();
  t.after(fixture.close);
  const accountId = 'group-index-rollback';
  await call(fixture, '/api/ws/accounts', { id: accountId, purpose: 'group-monitor' }, { expected: 201 });
  const scope = { accountId, modulePurpose: 'group-monitor', kind: 'group-catalog', conversationKey: '', sessionId: 'synthetic-index-rollback-session' };
  const authority = await acquire(fixture, scope);
  const initialScan = await begin(fixture, authority, 'sync-empty-index');
  const successful = (await call(fixture, batchRoute, { ...batch(initialScan, 'empty-directory'), scope: 'background-collector' })).receipt;
  const list = () => call(fixture, `/api/ws/accounts/${accountId}/groups`, undefined, { method: 'GET', native: false });
  const initialSync = (await list()).sync;
  assert.ok(successful.completedAt);
  assert.equal(initialSync.lastSyncAt, successful.completedAt);
  assert.equal(initialSync.lastVerifiedAt, '');

  const scan = await begin(fixture, authority, 'index-failed-write');
  const payload = { ...batch(scan, 'index-retry-packet'), scope: 'background-collector', checkpoints: [
    { conversationKey: '12080020@g.us', conversationType: 'group', displayName: 'Written before simulated error' },
    { conversationKey: '12080021@g.us', conversationType: 'group', displayName: 'Triggers simulated error' },
  ] };
  const alter = sql => {
    const db = new DatabaseSync(fixture.databasePath);
    try { db.exec(sql); } finally { db.close(); }
  };
  alter(`CREATE TRIGGER test_index_abort BEFORE INSERT ON ws_group_index
    WHEN NEW.group_jid='12080021@g.us' BEGIN SELECT RAISE(ABORT, 'synthetic write failure'); END`);
  assert.equal((await call(fixture, batchRoute, payload, { expected: 503 })).code, 'WS_CAPTURE_STORAGE_RETRY');
  assert.deepEqual(query(fixture, 'SELECT id FROM ws_group_catalog'), []);
  assert.deepEqual(query(fixture, 'SELECT group_jid FROM ws_group_index'), []);
  assert.deepEqual(query(fixture, 'SELECT packet_id FROM ws_capture_receipts'), [{ packet_id: 'empty-directory' }]);
  assert.equal((await call(fixture, batchRoute + '?receiptOnly=1', payload, { expected: 409 })).code, 'WS_CAPTURE_RECEIPT_MISSING');
  assert.deepEqual((await list()).sync, initialSync);
  alter('DROP TRIGGER test_index_abort');
  assert.equal((await call(fixture, batchRoute, payload)).receipt.complete, true);
  assert.equal(query(fixture, 'SELECT count(*) AS n FROM ws_group_index')[0].n, 2);
});

test('an existing catalog JID upgrades in place and an enabled group keeps observing members after a verified rename', async t => {
  const fixture = await createWsCaptureSidecar();
  t.after(fixture.close);
  const accountId = 'synthetic-renamed-dedicated';
  const otherAccount = 'synthetic-other-dedicated';
  const groupJid = '12080051@g.us';
  const peerJid = '12080052@g.us';
  const sessionId = 'synthetic-rename-session';
  const profiles = '/api/ws/group-monitors/profiles';
  const catalogPath = `/api/ws/accounts/${accountId}/groups`;
  const get = path => call(fixture, path, undefined, { native: false, method: 'GET' });
  const grant = ids => call(fixture, `${profiles}?accountId=${accountId}`, { accountId, enableVerifiedGroups: ids }, { native: false });
  const listGroup = async () => (await get(catalogPath)).groups.find(row => row.groupJid === groupJid);
  for (const id of [accountId, otherAccount]) {
    await call(fixture, '/api/ws/accounts', { id, purpose: 'group-monitor' }, { expected: 201 });
  }
  const initial = (await call(fixture, profiles, { accountId, slotKey: 'fixed-group-seat' }, { expected: 201, native: false })).profile;
  const profilePath = `/api/ws/group-monitors/${initial.id}`;
  const seed = (await call(fixture, `${profilePath}/targets/scan?accountId=${accountId}`, {
    accountId, targets: [{ groupJid, groupName: '人工配置群名', enabled: false }],
  }, { native: false })).targets[0];
  const unverified = await listGroup();
  assert.equal(unverified.identityStatus, 'unverified');
  const catalogAuthority = await acquire(fixture, { accountId, modulePurpose: 'group-monitor', kind: 'group-catalog', conversationKey: '', sessionId });
  async function observeNames(scanId, rows) {
    const scan = await begin(fixture, catalogAuthority, scanId);
    const result = await call(fixture, batchRoute, { ...batch(scan, scanId), scope: 'background-collector',
      checkpoints: rows.map(([conversationKey, displayName]) => ({ conversationKey, displayName, conversationType: 'group',
        adapterId: 'web-dom-incremental-list', adapterVersion: 1, identityEvidence: 'owned-row-jid', coverage: 'rendered-list-only' })),
    });
    assert.equal(result.receipt.complete, true);
  }
  await observeNames('discover-existing-group', [[groupJid, '合成旧群名']]);
  const verified = await listGroup();
  assert.equal(verified.id, unverified.id);
  assert.equal(verified.identityStatus, 'verified');
  assert.equal(verified.verifiedName, '合成旧群名');
  assert.deepEqual(verified.monitorTarget, { id: seed.id, enabled: false });
  await call(fixture, `${catalogPath}/${encodeURIComponent(groupJid)}/alias`, { accountId, alias: '本机备注群名' }, { method: 'PATCH', native: false });
  const { profile, grantedCount } = await grant([groupJid]);
  assert.equal(grantedCount, 1);
  assert.equal(profile.id, initial.id);
  const [target] = profile.targets;
  assert.equal(target.id, seed.id);
  const authority = await acquire(fixture, { accountId, modulePurpose: 'group-monitor', kind: 'group-members', conversationKey: groupJid,
    profileId: profile.id, targetId: target.id, targetGrantEpoch: target.targetGrantEpoch, sessionId });
  async function observeMember(id, memberId) {
    const scan = await begin(fixture, authority, `scan-${id}`);
    const result = await call(fixture, batchRoute, { ...batch(scan, id), scope: 'background-collector',
      groupEvents: [{ accountId, groupJid, profileId: profile.id, targetId: target.id, memberId,
        type: 'observed', eventAt: '2026-11-20T11:00:00.000Z', observedAt: '2026-11-20T11:00:00.000Z',
        source: 'ws-native-group-monitor', sourceEventId: id, confidence: 1 }],
    });
    assert.deepEqual(result.receipt.acknowledgedEventIds, [id]);
    return result.groupEvents.events[0].event;
  }
  const before = await observeMember('member-before-rename', '12025550151@c.us');
  await observeNames('verify-updated-group-name', [[groupJid, '同一个新群名'], [peerJid, '同一个新群名']]);
  await fixture.restart();
  const after = await observeMember('member-after-rename', '12025550152@c.us');
  const reloaded = await listGroup();
  assert.equal(reloaded.id, unverified.id);
  assert.equal(reloaded.verifiedName, '同一个新群名');
  assert.equal(reloaded.alias, '本机备注群名');
  assert.equal(reloaded.groupName, '人工配置群名');
  assert.deepEqual(reloaded.monitorTarget, { id: target.id, enabled: true });
  assert.deepEqual((await get(catalogPath)).groups.find(row => row.groupJid === peerJid).monitorTarget, null);
  assert.deepEqual((await get(`/api/ws/accounts/${otherAccount}/groups`)).groups, []);
  const repeatGrant = await grant([groupJid]);
  assert.equal(repeatGrant.grantedCount, 0);
  assert.deepEqual(repeatGrant.profile.targets.map(row => [row.id, row.groupJid, row.targetGrantEpoch]), [[target.id, groupJid, target.targetGrantEpoch]]);
  const events = (await get(`${profilePath}/events?accountId=${accountId}`)).events;
  assert.equal(events.length, 2);
  assert.deepEqual(events.find(row => row.id === before.id), before, 'Earlier member events preserve the exact prior observation');
  assert.deepEqual(events.find(row => row.id === after.id), after);
  assert.ok(events.every(row => row.targetId === target.id && row.groupJid === groupJid));
  assert.equal(before.data.verifiedGroupName, '合成旧群名');
  assert.equal(after.data.verifiedGroupName, '同一个新群名');
  assert.equal(after.groupName, '人工配置群名');
  const { members } = await get(`/api/ws/group-manager/members?accountId=${accountId}&groupJid=${encodeURIComponent(groupJid)}`);
  assert.equal(members.length, 2);
  assert.ok(members.every(row => row.groupJid === groupJid && row.verifiedName === '同一个新群名' && row.alias === '本机备注群名'));
});

test('dedicated group target and profile transitions fence old membership packets', async t => {
  const fixture = await createWsCaptureSidecar({ groupCrmFixture: true });
  t.after(fixture.close);
  const accountId = 'native-monitor-fixture';
  await call(fixture, '/api/ws/accounts', { id: accountId, purpose: 'group-monitor' }, { expected: 201 });
  const catalogScope = { accountId, modulePurpose: 'group-monitor', kind: 'group-catalog', conversationKey: '', sessionId: 'synthetic-monitor-session-0001' };
  const catalog = await begin(fixture, await acquire(fixture, catalogScope), 'catalog-groups');
  const catalogResult = await call(fixture, batchRoute, { ...batch(catalog, 'group-discovery'), scope: 'background-collector', checkpoints: [{ accountId,
    conversationKey: '12080000@g.us', conversationType: 'group', displayName: 'Synthetic group', lastMessagePreview: 'Discarded group preview', data: { body: 'Untrusted catalog data' } }] });
  assert.equal(catalogResult.receipt.complete, true);
  assert.deepEqual(query(fixture, 'SELECT group_jid,group_name,data_json FROM ws_group_catalog'),
    [{ group_jid: '12080000@g.us', group_name: 'Synthetic group', data_json: '{}' }]);
  const { profile } = await call(fixture, '/api/ws/group-monitors/profiles', { accountId, enabled: true }, { expected: 201 });
  const profilePath = `/api/ws/group-monitors/${profile.id}`;
  const groupJid = '12080001@g.us';
  const { targets: [target] } = await call(fixture, `${profilePath}/targets/scan?accountId=${accountId}`,
    { accountId, targets: [{ groupJid, enabled: true }] });
  const scope = { accountId, modulePurpose: 'group-monitor', kind: 'group-members', conversationKey: groupJid,
    sessionId: 'synthetic-monitor-session-0001', profileId: profile.id, targetId: target.id, targetGrantEpoch: target.targetGrantEpoch };
  assert.equal((await call(fixture, authorityRoute, { ...scope, conversationKey: '12080009@g.us', action: 'acquire' }, { expected: 409 })).code, 'WS_CAPTURE_STALE_AUTHORITY');
  const scan = await begin(fixture, await acquire(fixture, scope), 'initial-group');
  const event = { accountId, profileId: profile.id, targetId: target.id, groupJid, memberId: '12025550123@c.us',
    type: 'observed', observedAt: '2026-11-20T11:00:00.000Z', eventAt: '2026-11-20T11:00:00.000Z',
    source: 'ws-native-group-monitor', sourceEventId: 'synthetic-member-first', confidence: 1 };
  const saved = await call(fixture, batchRoute, { ...batch(scan, 'native-membership-first'), scope: 'background-collector', groupEvents: [event] });
  assert.deepEqual(saved.receipt.acknowledgedEventIds, [event.sourceEventId]);
  assert.equal(query(fixture, 'SELECT count(*) AS n FROM ws_group_membership_events')[0].n, 1);
  const priorMemberships = query(fixture, 'SELECT member_jid,status FROM customer_group_memberships');
  assert.equal(priorMemberships.length, 1);
  const nextObservation = await begin(fixture, await acquire(fixture, scope), 'second-visible-members');
  const newlyVisible = { ...event, memberId: '12025550124@c.us', sourceEventId: 'synthetic-member-second' };
  assert.equal((await call(fixture, batchRoute, {
    ...batch(nextObservation, 'native-membership-second'), scope: 'background-collector', groupEvents: [newlyVisible],
  })).receipt.complete, true);
  assert.deepEqual(query(fixture, 'SELECT member_jid,status FROM customer_group_memberships')
    .filter(row => row.member_jid === priorMemberships[0].member_jid), priorMemberships);
  assert.equal(query(fixture, "SELECT count(*) AS n FROM ws_group_membership_events WHERE event_type IN ('left','removed')")[0].n, 0);
  const targetPath = `${profilePath}/targets/${target.id}`;
  await call(fixture, `${targetPath}/disable?accountId=${accountId}`, { accountId });
  const { target: revived } = await call(fixture, `${targetPath}/enable?accountId=${accountId}`, { accountId });
  assert.ok(revived.targetGrantEpoch > target.targetGrantEpoch);
  const stale = { ...batch(scan, 'native-membership-old'), scope: 'background-collector', groupEvents: [{ ...event, sourceEventId: 'synthetic-stale' }] };
  assert.equal((await call(fixture, batchRoute, stale, { expected: 409 })).code, 'WS_CAPTURE_STALE_AUTHORITY');
  assert.equal((await call(fixture, authorityRoute, { ...scope, action: 'acquire' }, { expected: 409 })).code, 'WS_CAPTURE_STALE_AUTHORITY');
  const newScope = { ...scope, targetGrantEpoch: revived.targetGrantEpoch };
  const next = await acquire(fixture, newScope);
  await call(fixture, `${profilePath}?accountId=${accountId}`, { accountId, enabled: false }, { method: 'PATCH' });
  await call(fixture, `${profilePath}?accountId=${accountId}`, { accountId, enabled: true }, { method: 'PATCH' });
  assert.equal((await call(fixture, scanRoute, { ...next, scanId: 'before-pause' }, { expected: 409 })).code, 'WS_CAPTURE_STALE_AUTHORITY');
  assert.equal(query(fixture, 'SELECT count(*) AS n FROM ws_group_membership_events')[0].n, 2);
  assert.equal(query(fixture, 'SELECT count(*) AS n FROM ws_capture_receipts')[0].n, 3);
});

async function groupObservationFixture(fixture, { verifiedDirectory = false, accountId = 'synthetic-membership-monitor',
  groupJid = '12080007@g.us', existingAccount = false } = {}) {
  if (!existingAccount) await call(fixture, '/api/ws/accounts', { id: accountId, purpose: 'group-monitor' }, { expected: 201 });
  const profileRoute = '/api/ws/group-monitors/profiles';
  let profile;
  if (verifiedDirectory) {
    const suffix = existingAccount ? '-' + groupJid.split('@')[0] : '';
    const catalog = await begin(fixture, await acquire(fixture, { accountId, modulePurpose: 'group-monitor',
      kind: 'group-catalog', conversationKey: '', sessionId: 'synthetic-membership-session' }), 'verify-monitor-group' + suffix);
    const { receipt } = await call(fixture, batchRoute, { ...batch(catalog, 'verified-monitor-group' + suffix), scope: 'background-collector',
      checkpoints: [{ conversationKey: groupJid, conversationType: 'group', displayName: '合成验收群',
        adapterId: 'web-dom-controls', adapterVersion: 1, identityEvidence: 'owned-row-jid', coverage: 'page-list-scanned' }] });
    assert.equal(receipt.complete, true);
    ({ profile } = await call(fixture, `${profileRoute}?accountId=${accountId}`, { accountId, enableVerifiedGroups: [groupJid] }, { native: false }));
  } else {
    ({ profile } = await call(fixture, profileRoute, { accountId, enabled: true }, { expected: 201 }));
  }
  const profilePath = `/api/ws/group-monitors/${profile.id}`;
  let target = profile.targets.find(item => item.groupJid === groupJid) || (await call(fixture, `${profilePath}/targets/scan?accountId=${accountId}`,
    { accountId, targets: [{ groupJid, enabled: true }] })).targets[0];
  const acquireTarget = () => acquire(fixture, { accountId, modulePurpose: 'group-monitor', kind: 'group-members',
    conversationKey: groupJid, sessionId: 'synthetic-membership-session', profileId: profile.id, targetId: target.id,
    targetGrantEpoch: target.targetGrantEpoch });
  let authority = await acquireTarget();
  const targetPath = `${profilePath}/targets/${target.id}`;
  const disableTarget = () => call(fixture, `${targetPath}/disable?accountId=${accountId}`, { accountId }, { native: false });
  return {
    accountId, groupJid, profilePath, disableTarget,
    get authority() { return authority; },
    async renewTargetGrant() {
      await disableTarget();
      const renewed = await call(fixture, `${targetPath}/enable?accountId=${accountId}`, { accountId }, { native: false });
      assert.ok(renewed.target.targetGrantEpoch > target.targetGrantEpoch);
      target = renewed.target;
      authority = await acquireTarget();
    },
    async capture(id, memberId, { memberPhone = '', type = 'observed', expected = 200, at = '2020-01-01T11:00:00.000Z',
      eventAt = at, scope = 'background-collector', connectorId = 'desktop-webview2', memberName, memberRole } = {}) {
      const scan = await begin(fixture, authority, `scan-${id}`);
      const packet = { ...batch(scan, id), scope, connectorId, s5Qa: false,
        groupEvents: [{ accountId, groupJid, profileId: profile.id, targetId: target.id,
          memberId, memberPhone, memberName, memberRole, type, observedAt: at, eventAt, source: 'ws-native-group-monitor',
          sourceEventId: id, confidence: 1 }] };
      const result = await call(fixture, batchRoute, packet, { expected });
      if (expected === 200) assert.deepEqual(result.receipt.acknowledgedEventIds, [id]);
      return result;
    },
    resolve(eventId, customerId, expected = 200, lock = false) {
      return call(fixture, `${profilePath}/events/${eventId}/resolve?accountId=${accountId}`,
        { accountId, customerId, lock }, { native: false, expected });
    },
    async directory() {
      return (await call(fixture, `/api/ws/group-manager/members?accountId=${accountId}&groupJid=${groupJid}`, undefined,
        { method: 'GET', native: false })).members;
    },
  };
}

async function seedGroupCustomer(fixture, ...customers) {
  const { version } = await call(fixture, '/api/state/version', undefined, { method: 'GET', native: false });
  await call(fixture, '/api/state', { schemaVersion: 4, customers, settings: { operatingTasks: [] }, activities: [],
    tickets: [], deposits: [], followups: [], registrations: [], phoneRegistry: [], batchOperations: [], importIssues: [],
    savedViews: [], channelAliases: {} }, { method: 'PUT', native: false, headers: { 'x-state-version': version } });
}

test('manual visible review pins its job, exact authenticated transcript and incoming evidence through revocation', async t => {
  const fixture = await createWsCaptureSidecar({ groupCrmFixture: true });
  t.after(fixture.close);
  const monitor = await groupObservationFixture(fixture, { verifiedDirectory: true });
  await monitor.capture('verified-master', online.conversationKey);
  const seed = await call(fixture,'/api/state',undefined,{method:'GET'});
  Object.assign(seed.customers[0],{manualLockedFields:['workContext'],familyContext:'人工维护'});
  await call(fixture,'/api/state',seed,{method:'PUT',headers:{'x-state-version':seed.version}});
  const grant = await acquire(fixture, online);
  const capture = async (scanId, lines) => {
    const scan = await begin(fixture, grant, scanId);
    const packet = batch(scan, scanId);
    packet.messages = lines.map(([direction, original, previous], index) => ({
      ...(previous !== undefined && {bodyAttribution:'direct-author',previousQuestionExternalId:scanId+'-'+previous}),
      accountId: online.accountId, conversationType: 'direct', conversationKey: online.conversationKey,
      externalMessageId: scanId + '-' + index, body: original, direction,
      directionSource: direction === 'incoming' ? 'class-message-in' : 'class-message-out',
    }));
    await call(fixture, batchRoute, packet);
  };
  await capture('previous-visible', [['incoming', 'My name is Archived']]);
  await capture('current-visible', [['incoming', 'My occupation is pilot'], ['outgoing', 'My gender is male'],
    ['outgoing','忙完了会怎么放松？'],['incoming','沿河骑行',2],['outgoing','下个月有什么安排？'],['incoming','搬去成都',4],
    ['outgoing','谁和你一起住？'],['incoming','和家人合住',6],['outgoing','工作怎么排班？'],['incoming','每周轮班',8]]);
  const conversationId = query(fixture, 'SELECT id FROM ws_conversations WHERE external_id=? AND account_id=?',
    online.conversationKey, online.accountId)[0].id;
  const scope = { accountId: online.accountId, conversationId };
  const coverage = 'visible-authorized-content';
  const q = new URLSearchParams({ ...scope, coverage });
  const get = (route, expected = 200) => call(fixture, route, undefined, { method: 'GET', native: false, expected });
  const post = (route, body, expected = 200) => call(fixture, route, body, { native: false, expected });
  const eligibility = await get('/api/ws/analysis-eligibility?' + q);
  assert.equal(eligibility.eligible, true);
  const { sourceFingerprint, customerId } = eligibility;
  const transcript = await get('/api/ws/analysis-transcript?' + q + '&sourceFingerprint=' + sourceFingerprint);
  assert.equal(transcript.historyComplete, false);
  assert.deepEqual(transcript.messages.map(m => m.originalText), ['My occupation is pilot', 'My gender is male','忙完了会怎么放松？','沿河骑行','下个月有什么安排？','搬去成都','谁和你一起住？','和家人合住','工作怎么排班？','每周轮班']);
  assert.equal((await get('/api/ws/analysis-transcript?' + q + '&sourceFingerprint=old', 409)).code, 'WS_ANALYSIS_SCOPE_STALE');
  const payload = { coverage, sourceFingerprint, customerId };
  const enqueue = (inputs, expected) => post('/api/ws/ai-jobs', { ...scope, idempotencyKey: 'test-visible-only', payload: inputs }, expected);
  assert.equal((await enqueue({ coverage, customerId }, 422)).code, 'WS_ANALYSIS_SCOPE_STALE');
  const job = (await enqueue(payload, 201)).job;
  assert.deepEqual((await get('/api/ws/ai-jobs?accountId=default&status=queued')).jobs, []);
  const { leaseToken } = (await post('/api/ws/ai-jobs', { ...scope, action: 'claim', jobId: job.id })).job;
  const fact = (value, evidence) => ({ state: 'known', confidence: 0.99, sourceRole: 'customer', value, evidence });
  const result = { confidence: 0.99, intent: '高意向', urgency: '高', language: 'Synthetic test', nextStep: '核对报价', profileFacts: {
    preferred_name: fact('Archived', 'My name is Archived'), occupation: fact('pilot', 'My occupation is pilot'),
    gender: fact('male', 'My gender is male'),
    life_interests:{...fact('沿河骑行','沿河骑行'),questionEvidence:'忙完了会怎么放松？'},
    future_plans:{...fact('搬去成都','搬去成都'),questionEvidence:'下个月有什么安排？'},
    family_context:{...fact('和家人合住','和家人合住'),questionEvidence:'谁和你一起住？'},
    work_context:{...fact('每周轮班','每周轮班'),questionEvidence:'工作怎么排班？'},
    investment_habits:{...fact('搬去成都','搬去成都'),questionEvidence:'忙完了会怎么放松？'},

  }, transcriptInfo: { coverage, sourceFingerprint, directionVersion: 4, historyComplete: false } };
  const save = { ...scope, jobId: job.id, leaseToken, result };
  assert.equal((await post('/api/ws/analyses', { ...scope, result }, 422)).code, 'WS_VISIBLE_ANALYSIS_SCOPE_REQUIRED');
  assert.equal((await post('/api/ws/analyses', { ...save, result: { ...result,
    transcriptInfo: { ...result.transcriptInfo, historyComplete: true } } }, 422)).code, 'WS_VISIBLE_ANALYSIS_SCOPE_REQUIRED');
  const saved = await post('/api/ws/analyses', save);
  assert.deepEqual(saved.result.profileFacts, { occupation: result.profileFacts.occupation });
  assert.deepEqual(saved.result.dialogReview.map(r=>[r.field,r.evidence]).sort(),[
    ['family_context','助理：谁和你一起住？\n客户：和家人合住'],
    ['future_plans','助理：下个月有什么安排？\n客户：搬去成都'],
    ['life_interests','助理：忙完了会怎么放松？\n客户：沿河骑行'],['work_context','助理：工作怎么排班？\n客户：每周轮班']]);
  assert.ok(saved.result.dialogReview.every(r=>r.questionId && r.answerId));
  const automatic = (await get('/api/state')).customers.find(c=>c.id===customerId);
  assert.equal(automatic.future_plans,undefined);
  assert.equal(automatic.life_interests,undefined);
  assert.deepEqual(saved.result.autoFiledFields,[]);
  assert.equal(automatic.work_context,undefined);
  assert.equal(automatic.family_context,undefined);
  assert.equal(automatic.familyContext,'人工维护');
  const filing=(await get('/api/ws/ordinary-history?accountId='+online.accountId+'&includeStored=1')).filing;
  assert.ok(!filing.entries.some(item=>item.field==='future_plans' || item.field==='life_interests'));

  assert.equal((await get('/api/ws/analyses?' + q)).analysis.id, saved.id);
  const archive = () => get('/api/data-archive/customer?' + q);
  assert.deepEqual((await archive()).ws.analyses, [], 'a pending proposal is visible to its reviewer, not on the CRM archive');
  const conversation = query(fixture, 'SELECT intent_level,language FROM ws_conversations WHERE id=?', conversationId)[0];
  assert.equal(conversation.intent_level, '');
  assert.notEqual(conversation.language, result.language);
  const { version:initialVersion } = await get('/api/state/version');
  const reviewed = await call(fixture, '/api/ws/crm-sync', { ...scope, analysisId: saved.id, reviewed: true },
    { native: false, headers: { 'x-state-version': initialVersion } });
  assert.equal(reviewed.matched, true);
  assert.ok(reviewed.task.id);
  assert.equal(reviewed.customer.future_plans,'搬去成都');
  assert.equal(reviewed.customer.life_interests,'沿河骑行');
  assert.equal(reviewed.customer.work_context,undefined);
  assert.equal(reviewed.customer.family_context,undefined);
  assert.equal((await archive()).ws.analyses[0].id, saved.id);
  const alertPath = '/api/ws/followup-alerts?accountId=' + scope.accountId;
  const alert = (await get(alertPath)).alerts[0];
  assert.equal(alert.analysisId, saved.id);
  const second = (await post('/api/ws/ai-jobs', { ...scope, idempotencyKey: 'second-visible-proposal', payload }, 201)).job;
  const claim = (await post('/api/ws/ai-jobs', { ...scope, action: 'claim', jobId: second.id })).job;
  const replayed = await post('/api/ws/analyses', { ...save, jobId:second.id, leaseToken:claim.leaseToken,
    result: { ...result, followupStrategy: { shouldFollowUp: false } } });
  assert.deepEqual(replayed.result.autoFiledFields,[]);
  assert.deepEqual((await get(alertPath)).alerts.map(row => row.analysisId), [saved.id]);
  assert.deepEqual((await archive()).ws.analyses.map(row => row.id), [saved.id]);
  const imported = new DatabaseSync(fixture.databasePath);
  try {
    imported.prepare(`INSERT INTO ws_ai_analyses(id,account_id,conversation_id,result_json,confidence,created_at,updated_at)
      SELECT 'unattached-analysis',account_id,conversation_id,result_json,confidence,created_at,updated_at FROM ws_ai_analyses WHERE id=?`).run(saved.id);
  } finally { imported.close(); }
  assert.equal((await get('/api/ws/analyses?' + q)).total, 2, 'a restored result without its owner job stays outside the current review list');
  await capture('newer-analysis-version', [['incoming', 'A later message']]);
  assert.equal((await get('/api/ws/analyses?' + q)).total, 0);
  const { version } = await get('/api/state/version');
  const review = () => fixture.request('/api/ws/crm-sync', { method: 'POST', body: { ...scope, analysisId: saved.id, reviewed: true },
    headers: { 'x-state-version': version } });
  assert.equal((await review()).body.code, 'WS_ANALYSIS_SCOPE_STALE');
  const finishTask = () => fixture.request('/api/ws/followup-action', { method: 'POST', body: { action:'complete', taskId:reviewed.task.id, result:'synthetic complete' },
    headers: { 'x-state-version': version } });
  assert.equal((await finishTask()).body.code, 'WS_ANALYSIS_SCOPE_STALE');
  assert.deepEqual((await get(alertPath)).alerts, []);
  await call(fixture, authorityRoute, { ...grant, action: 'revoke' });
  assert.equal((await get('/api/ws/analysis-eligibility?' + q)).code, 'WS_VISIBLE_CAPTURE_REQUIRED');
  assert.equal((await review()).body.code, 'WS_VISIBLE_CAPTURE_REQUIRED');
  assert.equal((await finishTask()).body.code, 'WS_VISIBLE_CAPTURE_REQUIRED');
  assert.deepEqual((await get('/api/state')).followups, []);
  assert.deepEqual(query(fixture, 'SELECT analysis_id FROM hot_chat_events'), [{ analysis_id: saved.id }]);
});

test('visible roster metadata belongs to its scoped participant and latest observation', async t => {
  const fixture = await createWsCaptureSidecar({ s5Qa: true });
  t.after(fixture.close);
  const monitor = await groupObservationFixture(fixture, { verifiedDirectory: true });
  const member = '12025559085@lid';
  const row = async () => (await monitor.directory()).find(item => item.memberJid === member);
  const meta = { memberName: '合成成员', memberRole: 'admin' };
  await monitor.capture('unidentified-row', '合成成员', { ...meta, expected: 422 });
  assert.deepEqual(await monitor.directory(), []);
  await monitor.capture('visible-admin', member, meta);
  assert.equal((await row()).displayName, meta.memberName);
  assert.equal((await row()).role, 'admin');
  assert.equal((await row()).memberPhone, '');
  assert.equal((await row()).customerId, '');
  await monitor.capture('same-name-other-member', '12025559086@lid', { memberName: meta.memberName, memberRole: 'member' });
  assert.deepEqual((await monitor.directory()).map(item => item.role).sort(), ['admin', 'member']);
  await monitor.capture('no-role-badge', member, { at: '2020-01-01T12:00:00.000Z', memberName: '合成新昵称' });
  assert.equal((await row()).role, 'unknown');
  assert.equal((await row()).displayName, '合成新昵称');
  await monitor.capture('late-role-badge', member, { ...meta, at: '2020-01-01T11:30:00.000Z' });
  assert.equal((await row()).role, 'unknown');
  assert.equal((await row()).displayName, '合成新昵称');
  await monitor.capture('invalid-metadata', member, { memberRole: 'superuser', memberName: 'n'.repeat(121),
    at: '2020-01-01T13:00:00.000Z' });
  assert.equal((await row()).role, 'unknown');
  assert.equal((await row()).displayName, '合成新昵称');
  const other = await groupObservationFixture(fixture, { verifiedDirectory: true,
    accountId: 'synthetic-other-monitor', groupJid: '12080008@g.us' });
  await other.capture('same-id-another-scope', member, { memberName: '另一范围成员', memberRole: 'owner' });
  assert.equal((await other.directory())[0].role, 'owner');
  assert.equal((await row()).role, 'unknown');
  const db = new DatabaseSync(fixture.databasePath);
  try {
    db.prepare('UPDATE ws_group_members SET manual_locked=1 WHERE account_id=? AND group_jid=? AND member_jid=?')
      .run(monitor.accountId, monitor.groupJid, member);
  } finally { db.close(); }
  await monitor.capture('later-locked-row', member, { ...meta, at: '2020-01-01T14:00:00.000Z' });
  assert.equal((await row()).role, 'unknown');
  assert.equal((await row()).displayName, '合成新昵称');
  assert.deepEqual(query(fixture, 'SELECT id FROM customers'), []);
});

test('repeat roster observations update member details without renaming the CRM master or reviving an old role', async t => {
  const fixture = await createWsCaptureSidecar({ groupCrmFixture: true });
  t.after(fixture.close);
  const monitor = await groupObservationFixture(fixture, { verifiedDirectory: true });
  const phone = '12025550186', member = phone + '@c.us';
  const row = async () => (await monitor.directory()).find(item => item.memberJid === phone);
  await seedGroupCustomer(fixture, { id: 'manual-master', name: '人工姓名', phone, status: '待跟进' });
  await monitor.capture('admin-at-first-observation', member, { memberName: '群内名称', memberRole: 'admin' });
  assert.equal((await row()).role, 'admin');
  assert.equal((await row()).customerId, 'manual-master');
  const promotedAt = '2020-01-01T12:00:00.000Z';
  const repeated = await monitor.capture('same-member-new-role', member, { at: promotedAt, memberName: '新群内名称', memberRole: 'owner' });
  assert.equal(repeated.groupEvents.deduplicated, 1);
  assert.equal((await row()).role, 'owner');
  assert.equal((await row()).displayName, '新群内名称');
  assert.equal((await row()).lastSeenAt, promotedAt);
  const late = await monitor.capture('older-departure', member, { at: '2020-01-01T11:30:00.000Z', type: 'left' });
  assert.equal(late.groupEvents.events[0].event.reviewReason, 'out-of-order');
  assert.equal((await monitor.resolve(late.groupEvents.events[0].event.id, 'manual-master', 409)).code, 'GROUP_MEMBERSHIP_STALE');
  assert.equal((await row()).status, 'active');
  assert.equal((await row()).role, 'owner');
  await monitor.capture('confirmed-departure', member, { at: '2020-01-01T13:00:00.000Z', type: 'left', memberName: '伪造事件名', memberRole: 'admin' });
  assert.equal((await row()).status, 'left');
  assert.equal((await row()).role, 'unknown');
  await monitor.capture('returns-without-visible-badge', member, { at: '2020-01-01T14:00:00.000Z', type: 'joined' });
  assert.equal((await row()).status, 'active');
  assert.equal((await row()).role, 'unknown');
  assert.equal((await row()).displayName, '新群内名称');
  assert.deepEqual(query(fixture, 'SELECT id,name FROM customers'), [{ id: 'manual-master', name: '人工姓名' }]);
});

async function verifyCustomerHandoff(t, fixtureOptions) {
  const fixture = await createWsCaptureSidecar(fixtureOptions);
  t.after(fixture.close);
  const get = route => call(fixture, route, undefined, { method: 'GET', native: false });
  const post = (route, body, options) => call(fixture, route, body, { native: false, ...options });
  assert.deepEqual((await get('/api/state')).customers, []);
  assert.deepEqual(query(fixture, 'SELECT group_jid FROM ws_group_index'), []);

  const first = await groupObservationFixture(fixture, { verifiedDirectory: true });
  const memberId = '12025550178@s.whatsapp.net';
  const initial = await first.capture('first-trusted-observation', memberId);
  assert.equal(initial.groupEvents.autoRegistered, 1);
  const [master] = (await get('/api/state')).customers;
  assert.match(master.id, /^WS-/);
  const second = await groupObservationFixture(fixture, { verifiedDirectory: true, accountId: first.accountId,
    groupJid: '12080018@g.us', existingAccount: true });
  const secondEvent = await second.capture('second-group-observation', memberId);
  assert.equal(secondEvent.groupEvents.autoRegistered, 0);
  assert.equal((await second.capture('second-group-observation', memberId)).replay, true);
  assert.deepEqual(query(fixture, 'SELECT group_jid,customer_id FROM customer_group_memberships ORDER BY group_jid'),
    [first, second].map(monitor => ({ group_jid: monitor.groupJid, customer_id: master.id })));
  const state = await get('/api/state');
  assert.equal(state.customers.length, 1);
  const manualName = '人工维护的姓名';
  await post('/api/state', { ...state, customers: [{ ...state.customers[0], name: manualName }] },
    { method: 'PUT', headers: { 'x-state-version': state.version } });

  const accountId = 'ordinary-handoff';
  await call(fixture, '/api/ws/accounts', { id: accountId, purpose: 'ordinary' }, { expected: 201 });
  const ordinary = { accountId, modulePurpose: 'ordinary', kind: 'direct-visible', conversationKey: memberId,
    sessionId: 'native-visible-private-handoff' };
  assert.deepEqual((await get('/api/ws/conversations?accountId=' + accountId)).conversations, []);
  assert.deepEqual(query(fixture, 'SELECT kind FROM ws_capture_authorities WHERE account_id=?', accountId), []);
  const missingPeer = await call(fixture, authorityRoute, { ...ordinary, action: 'acquire', conversationKey: '' },
    { expected: 422 });
  assert.equal(missingPeer.code, 'WS_CAPTURE_INVALID');
  const scan = await begin(fixture, await acquire(fixture, ordinary), 'opened-private-chat');
  const direct = { ...batch(scan, 'visible-private-evidence'), capturedAt: new Date().toISOString(),
    checkpoints: [{ conversationKey: memberId, conversationType: 'direct', unreadCount: 0 }],
    messages: [
      { conversationKey: memberId, conversationType: 'direct', externalMessageId: 'private-received', direction: 'incoming',
        directionSource: 'class-message-in', bodyAttribution: 'direct-author',
        body: fixtureOptions.customerQa ? '我的职业是数据工程师。' : '我叫小岚，我做数据工程师。' },
      { conversationKey: memberId, conversationType: 'direct', externalMessageId: 'operator-message', direction: 'outgoing',
        directionSource: 'class-message-out', body: '我在柏林。' },
    ] };
  const groupQuote = '这句话只在群聊中出现';
  const mixed = { ...direct, packetId: 'foreign-group-message', messages: [{ ...direct.messages[0],
    externalMessageId: 'group-received', conversationKey: first.groupJid, conversationType: 'group', body: groupQuote }] };
  assert.equal((await call(fixture, batchRoute, mixed, { expected: 422 })).code, 'WS_CAPTURE_INVALID');
  assert.deepEqual(query(fixture, 'SELECT id FROM ws_conversations WHERE account_id=?', accountId), []);
  assert.equal((await call(fixture, batchRoute, direct)).receipt.complete, true);
  assert.equal((await call(fixture, batchRoute, direct)).replay, true);
  const { conversations } = await get('/api/ws/conversations?accountId=' + accountId);
  assert.equal(conversations.length, 1);
  const conversation = conversations[0];
  assert.equal(conversation.externalId, memberId);
  assert.notEqual(conversation.data.historyLoaded, true);
  assert.equal(conversation.data.coverage, 'visible-authorized-content');
  const context = { accountId, conversationId: conversation.id };
  const params = new URLSearchParams(context);
  const jobs = '/api/ws/ai-jobs';
  const coverage = 'visible-authorized-content';
  assert.equal((await get('/api/ws/analysis-eligibility?' + params)).eligible, false);
  const eligibility = await get('/api/ws/analysis-eligibility?' + new URLSearchParams({ ...context, coverage }));
  assert.equal(eligibility.eligible, true, JSON.stringify(eligibility));
  assert.equal(eligibility.customerId, master.id);
  assert.equal(eligibility.coverage, coverage);
  const { sourceFingerprint } = eligibility;
  assert.ok(sourceFingerprint);
  const transcript = await get('/api/ws/analysis-transcript?' + new URLSearchParams({ ...context, coverage, sourceFingerprint }));
  assert.equal(transcript.coverage, coverage);
  assert.equal(transcript.sourceFingerprint, sourceFingerprint);
  const { messages } = transcript;
  assert.equal(messages.length, 2);
  assert.ok(messages.every(row => row.originalText !== groupQuote));
  const jobInput = { ...context, action: 'enqueue', idempotencyKey: 'review-this-private-chat',
    payload: { customerId: master.id, sourceFingerprint, coverage,
      ...(fixtureOptions.customerQa && { feature:'ws-visible-local-facts' }) } };
  const { job } = await post(jobs, jobInput, { expected: 201 });
  assert.equal((await post(jobs, jobInput)).job.id, job.id);
  const { job: claimed } = await post(jobs, { accountId, action: 'claim', jobId: job.id });
  const received = messages.find(row => row.externalId === 'private-received');
  assert.equal(received.direction, 'receive');
  let result;
  if (fixtureOptions.customerQa) {
    assert.equal(received.data.bodyAttribution, 'direct-author');
    result = wsCore.explicitDirectProfileAnalysis(messages);
    assert.equal(result.extractionMethod, 'local-explicit-v1');
    assert.equal(result.profileFacts.occupation.sourceMessageId, received.id);
  } else {
    const fact = (value, evidence) => ({ state: 'known', value, evidence, confidence: 0.99, sourceRole: 'customer' });
    const mock = createMockProvider({ fixtures: { [job.id]: { confidence: 0.99, profileFacts: {
      occupation: fact('数据工程师', '我做数据工程师'), name: fact('小岚', '我叫小岚'),
      country: fact('柏林', '我在柏林'), origin: fact('虚构城市', groupQuote),
    } } } });
    result = await mock.analyze({ jobId: job.id, conversationId: conversation.id, messages });
    assert.equal(result.provider, 'isolated-mock');
  }
  const analysis = await post('/api/ws/analyses', { ...context, jobId: job.id, leaseToken: claimed.leaseToken,
    ...(fixtureOptions.customerQa && { providerName: '本机原文提取', model: '' }),
    result: { ...result, ...(fixtureOptions.customerQa && {
      profileFacts: { ...result.profileFacts, occupation: { ...result.profileFacts.occupation, value: '无证据的职业' } },
      followupStrategy: { nextAction: '无证据的跟进安排' },
    }), transcriptInfo: { sourceFingerprint, directionVersion: 4, historyComplete: false, coverage } } });
  assert.equal(analysis.job.status, 'completed');
  assert.equal(analysis.result.crmCustomerId, master.id);
  if (fixtureOptions.customerQa) {
    assert.equal(analysis.result.profileFacts.occupation.value, '数据工程师');
    assert.doesNotMatch(JSON.stringify(analysis.result), /无证据的/);
  }
  const beforeReview = await get('/api/state');
  if (fixtureOptions.customerQa) assert.ok(!beforeReview.customers[0].occupation);
  else {
    assert.equal(beforeReview.customers[0].occupation,'数据工程师');
    assert.deepEqual(analysis.result.autoFiledFields,['occupation']);
  }
  const write = async reviewed => post('/api/ws/crm-sync', { ...context, analysisId: analysis.id, reviewed },
    { expected: reviewed ? 200 : 409, headers: { 'x-state-version': (await get('/api/state/version')).version } });
  assert.equal((await write(false)).code, 'AI_REVIEW_REQUIRED');
  assert.deepEqual((await get('/api/state')).customers, beforeReview.customers);
  assert.equal((await write(true)).customer.id, master.id);
  assert.equal((await write(true)).duplicate, true);
  await fixture.restart();
  const restored = await get('/api/state');
  const { customers } = restored;
  assert.equal(customers.length, 1);
  const [customer] = customers;
  assert.equal(customer.id, master.id);
  assert.equal(customer.occupation, '数据工程师');
  assert.equal(customer.name, manualName);
  assert.notEqual(customer.country, '柏林');
  assert.notEqual(customer.origin, '虚构城市');
  for (const field of ['age', 'intentScore', 'aiQualificationScore']) {
    assert.deepEqual(customer[field], beforeReview.customers[0][field], 'client never stated ' + field);
  }
  if (fixtureOptions.customerQa) {
    assert.deepEqual(restored.settings.operatingTasks || [], beforeReview.settings.operatingTasks || []);
    assert.deepEqual(restored.followups, beforeReview.followups);
  }
  assert.deepEqual(query(fixture, 'SELECT id FROM customers'), [{ id: master.id }]);
  assert.deepEqual(query(fixture, 'SELECT customer_id FROM ws_conversations WHERE account_id=? AND id=?', accountId, conversation.id),
    [{ customer_id: master.id }]);
  assert.equal(query(fixture, 'SELECT count(*) AS n FROM ai_jobs')[0].n, 1);
  assert.deepEqual(query(fixture, 'SELECT DISTINCT account_id,conversation_id FROM ws_ai_analyses'), [
    { account_id: accountId, conversation_id: conversation.id }]);
}

test('one customer master flows from two verified groups through a reviewed native private chat',
  t => verifyCustomerHandoff(t, { groupCrmFixture: true }));

test('the isolated desktop customer workspace files the member and enriches the same master from authorized private chat',
  t => verifyCustomerHandoff(t, { customerQa: true }));

test('an authorized one-to-one chat cannot file a new customer in the desktop customer workspace', async t => {
  const fixture = await createWsCaptureSidecar({ customerQa: true });
  t.after(fixture.close);
  const scan = await begin(fixture, await acquire(fixture, online), 'unmatched-private');
  const packet = messagePacket(scan, 'unmatched-customer-statement');
  Object.assign(packet.messages[0], { body:'我的职业是数据工程师。', bodyAttribution:'direct-author' });
  assert.equal((await call(fixture, batchRoute, packet)).receipt.complete, true);
  const conversation = query(fixture, 'SELECT id FROM ws_conversations WHERE external_id=?', online.conversationKey)[0];
  const params = new URLSearchParams({ accountId:online.accountId, conversationId:conversation.id, coverage:'visible-authorized-content' });
  const eligibility = await call(fixture, '/api/ws/analysis-eligibility?' + params, undefined, { method:'GET', native:false });
  assert.equal(eligibility.eligible, false);
  assert.equal(eligibility.code, 'WS_CUSTOMER_LINK_PENDING');
  assert.deepEqual(query(fixture, 'SELECT id FROM customers'), []);
  assert.deepEqual(query(fixture, 'SELECT id FROM ai_jobs'), []);

  const monitor = await groupObservationFixture(fixture, { verifiedDirectory: true });
  const joined = await monitor.capture('different-member-joins', '12025550179@s.whatsapp.net', { type: 'joined' });
  assert.equal(joined.groupEvents.autoRegistered, 1);
  const afterJoin = (await call(fixture, '/api/state', undefined, { method: 'GET', native: false })).customers;
  assert.equal(afterJoin.length, 1);
  const stillUnmatched = await call(fixture, '/api/ws/analysis-eligibility?' + params, undefined, { method: 'GET', native: false });
  assert.equal(stillUnmatched.eligible, false);
  assert.equal(stillUnmatched.code, 'WS_CUSTOMER_LINK_PENDING');
  assert.equal(query(fixture, 'SELECT customer_id FROM ws_conversations WHERE id=?', conversation.id)[0].customer_id, '');
  assert.deepEqual(query(fixture, 'SELECT id FROM ai_jobs'), []);
  assert.deepEqual((await call(fixture, '/api/state', undefined, { method: 'GET', native: false })).customers, afterJoin);
});

test('the isolated desktop customer workspace excludes contacts and keeps one master through exit and reentry', async t => {
  const fixture = await createWsCaptureSidecar({ customerQa: true, legacyFixture: true, groupCrmFixture: true });
  t.after(fixture.close);
  const monitor = await groupObservationFixture(fixture, { verifiedDirectory: true });
  const member = '12025550180@s.whatsapp.net';
  const excluded = '12025550181@c.us';
  await call(fixture, '/api/ws/group-exclusions', { entries: [{ phone: '+1 (202) 555-0181' }] }, { native: false });
  const joined = await monitor.capture('pilot-join', member, { type: 'joined' });
  assert.equal(joined.groupEvents.autoRegistered, 1);
  const [master] = query(fixture, 'SELECT id FROM customers');
  const left = await monitor.capture('pilot-left', member, { type: 'left', at: '2020-01-02T11:00:00Z' });
  assert.equal(left.groupEvents.applied, 1);
  const relation = () => query(fixture, 'SELECT customer_id,status FROM customer_group_memberships');
  assert.deepEqual(relation(), [{ customer_id: master.id, status: '已退群' }]);
  const again = { type: 'joined', at: '2020-01-03T11:00:00Z' };
  const reentry = await monitor.capture('pilot-reentry', member, again);
  assert.equal(reentry.groupEvents.applied, 1);
  assert.equal(reentry.groupEvents.autoRegistered, 0);
  assert.equal((await monitor.capture('pilot-reentry', member, again)).replay, true);
  assert.equal((await monitor.capture('pilot-excluded', excluded)).groupEvents.ignored, 1);
  assert.equal((await monitor.directory()).find(row => row.memberJid === '12025550181').status, 'excluded');
  assert.deepEqual(relation(), [{ customer_id: master.id, status: '在群' }]);
  assert.deepEqual(query(fixture, 'SELECT id FROM customers'), [master]);
  assert.equal(query(fixture, 'SELECT count(*) AS n FROM ws_group_membership_events WHERE customer_id=?', master.id)[0].n, 3);
  const legacy = await call(fixture, batchRoute, { accountId: monitor.accountId, groupEvents: [] }, { native: false, expected: 409 });
  assert.equal(legacy.code, 'WS_CAPTURE_V2_REQUIRED');
  assert.equal((await call(fixture, authorityRoute, { ...monitor.authority, action: 'acquire' },
    { native: false, expected: 403 })).code, 'WS_CAPTURE_AUTH_REQUIRED');
  await monitor.disableTarget();
  assert.equal((await call(fixture, scanRoute, { ...monitor.authority, scanId: 'after-revocation' },
    { expected: 409 })).code, 'WS_CAPTURE_STALE_AUTHORITY');
  assert.deepEqual(query(fixture, 'SELECT id FROM customers'), [master]);
});

test('the desktop customer workspace aborts invalid native launches before opening a database', async t => {
  const sandbox = mkdtempSync(join(tmpdir(), 'zhike-pilot-startup-'));
  t.after(() => rmSync(sandbox, { recursive:true, force:true, maxRetries:10, retryDelay:100 }));
  const marker = '.v9-customer-qa';
  const expectedMarker = 'zhike-v9-customer-qa-v1';
  const badCases = [
    { name:'production root', dir:'Zhike6' }, { name:'existing S5 root', dir:'Zhike6-S5QA' },
    { name:'incorrect marker', marker:'wrong-owner' }, { name:'no marker', marker:null },
    { name:'non-S5 parent', env:{ ZHIKE_S5_QA:'' } }, { name:'no desktop PID', env:{ ZHIKE_PARENT_PID:'0' } },
    { name:'shared credential', env:{ ZHIKE_WS_CAPTURE_TOKEN:'a'.repeat(48) } },
    { name:'hardlinked marker', linked:'marker' }, { name:'hardlinked database', linked:'database' },
    { name:'linked data folder', linked:'root' },
  ];
  for (const scenario of badCases) {
    await t.test(scenario.name, () => {
      const local = mkdtempSync(join(sandbox, 'profile-'));
      const root = join(local, scenario.dir || 'Zhike6-V9QA');
      const unrelated = join(local, 'elsewhere');
      mkdirSync(unrelated);
      if (scenario.linked === 'root') symlinkSync(unrelated, root, 'junction');
      else mkdirSync(root);
      const markerValue = scenario.marker === undefined ? expectedMarker : scenario.marker;
      const linkedFile = join(unrelated, 'original');
      if (scenario.linked === 'marker') {
        writeFileSync(linkedFile, expectedMarker);
        linkSync(linkedFile, join(root, marker));
      } else if (markerValue !== null) writeFileSync(join(root, marker), markerValue);
      if (scenario.linked === 'database') {
        const seed = new DatabaseSync(linkedFile);
        try { seed.exec('CREATE TABLE untouched(id INTEGER)'); } finally { seed.close(); }
        linkSync(linkedFile, join(root, 'workspace.sqlite'));
      }
      const snapshot = () => readdirSync(root).sort().map(file => [file, readFileSync(join(root, file))]);
      const before = snapshot();
      const result = spawnSync(process.env.ZHIKE_TEST_NODE || process.execPath, ['server.mjs'], {
        cwd: join(__dirname, '../resources/app'), encoding:'utf8', windowsHide:true, timeout:6000,
        env:{ ...process.env, LOCALAPPDATA:local, ZHIKE_DATA_DIR:root, ZHIKE_PORT:'0', ZHIKE_PARENT_PID:String(process.pid),
          ZHIKE_S5_QA:'1', ZHIKE_V9_CUSTOMER_QA:'1', ZHIKE_API_TOKEN:'a'.repeat(48), ZHIKE_WS_CAPTURE_TOKEN:'b'.repeat(48),
          ...scenario.env },
      });
      assert.ifError(result.error);
      assert.ok(Number.isInteger(result.status) && result.status > 0, 'invalid pilot launch must exit before serving');
      assert.deepEqual(snapshot(), before, 'rejected root contents changed');
    });
  }
});

test('desktop customer filing requires current native group proof in the right session and never trusts a typed JID', async t => {
  const fixture = await createWsCaptureSidecar({ customerQa: true });
  t.after(fixture.close);
  const monitor = await groupObservationFixture(fixture, { verifiedDirectory: true });
  const scope = monitor.authority;
  const decline = async body => assert.equal((await call(fixture, authorityRoute, { ...body, action: 'acquire' },
    { expected: 409 })).code, 'WS_CAPTURE_STALE_AUTHORITY');
  await decline({ ...scope, sessionId: 'different-test-session' });
  const unverified = '12080011@g.us';
  const manual = await call(fixture, `${monitor.profilePath}/targets/scan?accountId=${scope.accountId}`,
    { accountId: scope.accountId, targets: [{ groupJid: unverified, enabled: true }] });
  const manualTarget = manual.targets.find(target => target.groupJid === unverified);
  assert.ok(manualTarget.enabled);
  const manualScope = { ...scope, targetId: manualTarget.id, conversationKey: unverified, targetGrantEpoch: manualTarget.targetGrantEpoch };
  await decline(manualScope);
  const catalogScope = { accountId: scope.accountId, modulePurpose: 'group-monitor', kind: 'group-catalog',
    conversationKey: '', sessionId: scope.sessionId };
  const scan = await begin(fixture, await acquire(fixture, catalogScope), 'incomplete-verified-group');
  const packet = { ...batch(scan, 'partial-catalog', 0, 2), scope: 'background-collector',
    checkpoints: [{ conversationKey: unverified, conversationType:'group', displayName: '局部可见测试群',
      adapterId:'web-dom-controls', adapterVersion:1, identityEvidence:'owned-row-jid', coverage:'page-list-scanned' }] };
  assert.equal((await call(fixture, batchRoute, packet)).receipt.complete, false);
  await decline(manualScope);
  assert.equal((await call(fixture, batchRoute, { ...batch(scan, 'finish-catalog', 1, 2), scope:'background-collector' })).receipt.complete, true);
  await acquire(fixture, manualScope);
  await fixture.restart();
  await decline(manualScope);
  assert.equal((await call(fixture, scanRoute, { ...scope, scanId:'stale-restored-grant' }, { expected:409 })).code, 'WS_CAPTURE_STALE_AUTHORITY');
  assert.deepEqual(query(fixture, 'SELECT id FROM customers'), []);
  const fresh = await begin(fixture, await acquire(fixture, catalogScope), 'after-desktop-restart');
  await call(fixture, batchRoute, { ...batch(fresh, 'fresh-catalog'), scope:'background-collector',
    checkpoints: [{ ...packet.checkpoints[0], conversationKey:monitor.groupJid }] });
  await decline(manualScope);
  await monitor.renewTargetGrant();
  assert.equal((await monitor.capture('file-after-live-verification', '12025550189@c.us')).groupEvents.autoRegistered, 1);
  assert.deepEqual(query(fixture, 'SELECT phone_normalized FROM customers'), [{ phone_normalized:'12025550189' }]);
});

test('verified first filing keeps one internal master and its original observation across groups and re-entry', async t => {
  const fixture = await createWsCaptureSidecar({ groupCrmFixture: true });
  t.after(fixture.close);
  const first = await groupObservationFixture(fixture, { verifiedDirectory: true });
  const other = await groupObservationFixture(fixture, { verifiedDirectory: true, accountId: 'second-synthetic-monitor', groupJid: '12080008@g.us' });
  const phone = '12025550189';
  const member = phone + '@c.us';
  const observed = '2020-01-01T12:00:00.000Z';
  const created = await first.capture('first-filing', member, { at: observed });
  assert.equal(created.groupEvents.autoRegistered, 1);
  const firstEvent = query(fixture, 'SELECT id,account_id,group_jid,evidence_hash FROM ws_group_membership_events WHERE source_event_id=?', 'first-filing')[0];
  assert.equal(firstEvent.account_id, first.accountId);
  assert.equal(firstEvent.group_jid, first.groupJid);
  assert.match(firstEvent.evidence_hash, /^[a-f0-9]{64}$/);
  const customer = () => {
    const rows = query(fixture, 'SELECT data_json FROM customers');
    assert.equal(rows.length, 1);
    return JSON.parse(rows[0].data_json);
  };
  const original = customer();
  assert.match(original.id, /^WS-[a-f0-9-]{36}$/);
  assert.equal(original.firstDiscoveredAt, observed);
  assert.equal(original.firstDiscoveryEventId, firstEvent.id);
  const relation = () => query(fixture, 'SELECT customer_id,status,first_joined_at FROM customer_group_memberships WHERE account_id=? AND group_jid=?', first.accountId, first.groupJid)[0];
  assert.equal(relation().first_joined_at, '');
  assert.equal((await other.capture('other-group', member, { at: '2020-01-02T12:00:00.000Z' })).groupEvents.autoRegistered, 0);
  await first.capture('left-first', member, { type: 'left', at: '2020-01-03T12:00:00.000Z' });
  assert.equal(relation().status, '已退群');
  assert.equal(customer().groupMemberships.find(item => item.groupJid === other.groupJid).status, '在群');
  assert.equal((await first.capture('re-enter-first', member, { type: 'joined', at: '2020-01-04T12:00:00.000Z' })).groupEvents.autoRegistered, 0);
  assert.equal((await first.capture('re-enter-first', member, { type: 'joined', at: '2020-01-04T12:00:00.000Z' })).replay, true);
  assert.equal(relation().first_joined_at, '2020-01-04T12:00:00.000Z');
  assert.equal(customer().id, original.id);
  assert.equal(customer().firstDiscoveryEventId, firstEvent.id);
  assert.deepEqual(query(fixture, 'SELECT DISTINCT customer_id FROM customer_group_memberships'), [{ customer_id: original.id }]);
});

test('an active roster observation still admits the first explicit join of each membership period', async t => {
  const fixture = await createWsCaptureSidecar({ groupCrmFixture: true });
  t.after(fixture.close);
  const monitor = await groupObservationFixture(fixture, { verifiedDirectory: true });
  const member = '12025550187@c.us';
  const time = hour => `2020-01-01T${hour}:00:00.000Z`;
  const capture = (id, type, hour) => monitor.capture(id, member, { type, at: time(hour) });
  const row = () => query(fixture, 'SELECT customer_id,status,first_joined_at FROM customer_group_memberships')[0];
  assert.equal((await capture('first-on-roster', 'observed', 10)).groupEvents.autoRegistered, 1);
  const customerId = row().customer_id;
  await capture('still-on-roster', 'observed', 12);
  await monitor.capture('join-without-source-time', member, { type:'joined', at:time(12), eventAt:'', expected:422 });
  assert.equal(row().first_joined_at, '');
  const late = await monitor.capture('late-system-join', member, { type:'joined', at:time(13), eventAt:time(11) });
  assert.equal(late.groupEvents.applied, 0);
  assert.equal(row().first_joined_at, '');

  await fixture.restart();
  const joined = await capture('first-explicit-join', 'joined', 14);
  assert.equal(joined.groupEvents.applied, 1);
  assert.equal(late.groupEvents.events[0].event?.reviewReason, 'out-of-order');
  assert.equal(joined.groupEvents.autoRegistered, 0);
  assert.deepEqual(row(), { customer_id: customerId, status:'在群', first_joined_at:time(14) });
  assert.equal((await capture('same-join-second-source', 'joined', 15)).groupEvents.deduplicated, 1);
  await capture('explicit-left', 'left', 16);
  await capture('returned-to-roster', 'observed', 17);
  assert.equal((await capture('first-explicit-reentry', 'joined', 18)).groupEvents.applied, 1);
  assert.equal((await capture('reentry-second-source', 'joined', 19)).groupEvents.deduplicated, 1);
  assert.deepEqual(row(), { customer_id: customerId, status:'在群', first_joined_at:time(14) });
  const [customer] = query(fixture, 'SELECT data_json FROM customers').map(entry => JSON.parse(entry.data_json));
  assert.deepEqual(customer.statusHistory.filter(event => event.type === 'joined').map(event => event.at), [time(14), time(18)]);
  assert.equal(customer.firstDiscoveredAt, time(10));
  assert.deepEqual(query(fixture, 'SELECT id FROM customers'), [{ id:customerId }]);
});

test('an old group mapping cannot override the current phone on a customer master', async t => {
  const fixture = await createWsCaptureSidecar({ groupCrmFixture: true });
  t.after(fixture.close);
  const monitor = await groupObservationFixture(fixture, { verifiedDirectory: true });
  const member = '12025550184@c.us';
  await monitor.capture('before-phone-change', member);
  const [original] = query(fixture, 'SELECT data_json FROM customers').map(row => JSON.parse(row.data_json));
  await seedGroupCustomer(fixture, { ...original, phone: '12025550185', rawPhone: '12025550185' });
  const changed = await monitor.capture('after-phone-change', member, { type: 'left', at: '2020-01-02T11:00:00.000Z' });
  assert.equal(changed.groupEvents.review, 1);
  assert.equal(changed.groupEvents.autoRegistered, 0);
  assert.deepEqual(query(fixture, 'SELECT customer_id,review_reason FROM ws_group_membership_events WHERE source_event_id=?', 'after-phone-change'),
    [{ customer_id: '', review_reason: 'ambiguous-customer' }]);
  assert.deepEqual(query(fixture, 'SELECT customer_id,status FROM customer_group_memberships'), [{ customer_id: original.id, status: '在群' }]);
});

test('a legacy phone-derived master ID cannot establish current ownership of a reassigned number', async t => {
  const fixture = await createWsCaptureSidecar({ groupCrmFixture: true });
  t.after(fixture.close);
  const monitor = await groupObservationFixture(fixture, { verifiedDirectory: true });
  const previousPhone = '12025550187';
  const legacyId = 'WS-' + createHash('sha256').update('ws-group-customer|phone|' + previousPhone).digest('hex').slice(0, 24);
  await seedGroupCustomer(fixture, { id: legacyId, name: '合成换号客户', phone: '12025550188', deleted: false });
  const result = await monitor.capture('reported-old-number', previousPhone + '@c.us');
  assert.equal(result.groupEvents.review, 1);
  assert.equal(result.groupEvents.autoRegistered, 0);
  assert.deepEqual(query(fixture, 'SELECT customer_id,review_reason FROM ws_group_membership_events'), [{ customer_id: '', review_reason: 'historical-phone-conflict' }]);
  assert.deepEqual(query(fixture, 'SELECT id,phone_normalized FROM customers'), [{ id: legacyId, phone_normalized: '12025550188' }]);
  assert.deepEqual(query(fixture, 'SELECT id FROM customer_group_memberships'), []);
});

test('authenticated group members require collector scope and causally valid event time', async t => {
  const fixture = await createWsCaptureSidecar({ groupCrmFixture: true });
  t.after(fixture.close);
  const monitor = await groupObservationFixture(fixture, { verifiedDirectory: true });
  const member = '12025550157@c.us';
  for (const [id, options] of [
    ['wrong-membership-scope', { scope: 'visible-authorized-content' }],
    ['wrong-membership-connector', { connectorId: 'other' }],
    ['event-newer-than-observation', { type: 'joined', eventAt: '2020-01-01T11:01:00.000Z' }],
    ['implausible-future-capture', { type: 'joined', at: new Date(Date.now() + 60 * 60 * 1000).toISOString() }],
  ]) assert.equal((await monitor.capture(id, member, { ...options, expected: 422 })).code, 'WS_CAPTURE_INVALID');
  assert.deepEqual(query(fixture, 'SELECT packet_id FROM ws_capture_receipts'), [{ packet_id: 'verified-monitor-group' }]);
  assert.deepEqual(query(fixture, 'SELECT id FROM customers'), []);
  const delayed = await monitor.capture('durable-delayed-membership', member,
    { type: 'joined', eventAt: '2020-01-01T10:59:00.000Z' });
  assert.equal(delayed.groupEvents.autoRegistered, 1);
  const currentRosterAt = '2020-01-01T11:02:00.000Z';
  await monitor.capture('roster-observation-time', '12025559008@lid', { at: currentRosterAt, eventAt: '2020-01-01T10:00:00.000Z' });
  assert.deepEqual(query(fixture, 'SELECT event_at,observed_at FROM ws_group_membership_events WHERE member_jid=?', '12025559008@lid'),
    [{ event_at: currentRosterAt, observed_at: currentRosterAt }]);
});

test('member directory separates a verified transition from the time it was observed', async t => {
  const fixture = await createWsCaptureSidecar();
  t.after(fixture.close);
  const monitor = await groupObservationFixture(fixture, { verifiedDirectory: true });
  const member = '12025559023@lid';
  const row = async () => (await monitor.directory()).find(item => item.memberJid === member);
  const joined = '2020-01-01T10:30:00.000Z', seen = '2020-01-01T11:00:00.000Z';
  const customerId = 'synthetic-time-customer';
  await seedGroupCustomer(fixture, { id: customerId, status: '待跟进', name: '合成时间验收' });
  const join = await monitor.capture('delayed-group-join', member, { type: 'joined', at: seen, eventAt: joined });
  assert.equal((await row()).firstConfirmedJoinAt, '');
  await monitor.resolve(join.groupEvents.events[0].event.id, customerId);
  assert.equal((await row()).firstConfirmedJoinAt, joined);
  assert.equal((await row()).firstSeenAt, seen);
  assert.equal((await row()).lastSeenAt, seen);
  const left = '2020-01-01T10:45:00.000Z', seenLater = '2020-01-01T11:05:00.000Z';
  const exit = await monitor.capture('delayed-group-leave', member, { type: 'left', at: seenLater, eventAt: left });
  await monitor.resolve(exit.groupEvents.events[0].event.id, customerId);
  assert.equal((await row()).lastConfirmedExitAt, left);
  assert.equal((await row()).status, 'left', 'a newer transition may precede the previous observation time');
  assert.equal((await row()).firstSeenAt, seen);
  assert.equal((await row()).lastSeenAt, seenLater);
  assert.equal((await row()).evidence.eventAt, left);
});

test('older unlinked membership observations cannot revive a member after a durable exit', async t => {
  const fixture = await createWsCaptureSidecar();
  t.after(fixture.close);
  const monitor = await groupObservationFixture(fixture, { verifiedDirectory: true });
  const member = '12025559009@lid';
  const customerId = 'synthetic-review-customer';
  await seedGroupCustomer(fixture, { id: customerId, name: '合成客户', phone: '12025550159', status: 'VIP', deleted: false });
  const first = (await monitor.capture('before-exit-present', member)).groupEvents.events[0].event;
  const left = (await monitor.capture('later-explicit-exit', member,
    { type: 'left', at: '2020-01-01T11:02:00.000Z' })).groupEvents.events[0].event;
  assert.equal((await monitor.directory()).find(row => row.memberJid === member).status, 'left');
  assert.equal((await monitor.resolve(first.id, customerId, 409)).code, 'GROUP_MEMBERSHIP_STALE');
  const late = await monitor.capture('late-roster-packet', member, { at: '2020-01-01T11:01:00.000Z' });
  assert.equal(late.groupEvents.events[0].event.reviewReason, 'out-of-order');
  assert.deepEqual(query(fixture, 'SELECT status FROM ws_group_membership_events WHERE id=?', first.id), [{ status: 'pending' }]);
  assert.equal((await monitor.directory()).find(row => row.memberJid === member).status, 'left');
  assert.equal((await monitor.resolve(left.id, customerId)).event.status, 'applied');
  const current = (await call(fixture, '/api/state', undefined, { method: 'GET', native: false })).customers[0];
  assert.equal(current.groupStatus, '已退群');
  assert.equal(current.status, 'VIP');
});

test('a current whitelist match on an existing customer phone alias blocks group writes and preserves history', async t => {
  const fixture = await createWsCaptureSidecar();
  t.after(fixture.close);
  const monitor = await groupObservationFixture(fixture, { verifiedDirectory: true });
  const customerId = 'synthetic-whitelist-customer';
  const member = '12025559010@lid';
  await seedGroupCustomer(fixture, { id: customerId, name: '合成白名单客户', phone: '12025550160',
    phoneNumbers: ['+1 (202) 555-0161'], status: 'VIP', deleted: false });
  const { event } = (await monitor.capture('opaque-before-exclusion', member)).groupEvents.events[0];
  assert.equal((await monitor.resolve(event.id, customerId)).event.status, 'applied');
  const before = await call(fixture, '/api/state', undefined, { method: 'GET', native: false });
  await call(fixture, '/api/ws/group-exclusions', { entries: [{ phone: '+1 202 555 0161' }] }, { native: false });
  const later = await monitor.capture('exclude-customer-alias', member, { type: 'left', at: '2020-01-01T11:02:00.000Z' });
  assert.equal(later.groupEvents.events[0].reason, 'group-member-excluded');
  const unmatched = (await monitor.capture('opaque-would-be-manually-linked', '12025559011@lid')).groupEvents.events[0].event;
  assert.equal((await monitor.resolve(unmatched.id, customerId, 409)).code, 'GROUP_MEMBER_EXCLUDED');
  assert.deepEqual(await call(fixture, '/api/state', undefined, { method: 'GET', native: false }), before);
  assert.deepEqual(query(fixture, 'SELECT status FROM customer_group_memberships WHERE customer_id=?', customerId), [{ status: '在群' }]);
});

test('repeated presence retains one durable review action per membership state and grant', async t => {
  const fixture = await createWsCaptureSidecar();
  t.after(fixture.close);
  const monitor = await groupObservationFixture(fixture, { verifiedDirectory: true });
  const member = '12025559012@lid';
  const customerId = 'synthetic-coalescing-customer';
  await seedGroupCustomer(fixture, { id: customerId, name: '合成待确认客户', phone: '12025550162', status: 'VIP', deleted: false });
  const capture = async (id, minute, type) => (await monitor.capture(id, member, { type, at: `2020-01-01T11:${minute}:00.000Z` })).groupEvents.events[0].event;
  const monitorEvents = async status => (await call(fixture, `${monitor.profilePath}/events?accountId=${monitor.accountId}&status=${status}`,
    undefined, { method: 'GET', native: false })).events;
  const first = await capture('first-pending-roster', '00');
  const second = await capture('repeat-pending-roster', '06');
  await fixture.restart();
  const third = await capture('repeat-after-restart', '12');
  assert.deepEqual((await monitorEvents('pending')).map(event => event.id), [first.id]);
  for (const observed of [second, third]) {
    assert.equal(observed.status, 'ignored');
    assert.equal(observed.data.reviewAnchorEventId, first.id);
  }
  assert.deepEqual((await monitorEvents('all')).map(event => event.id), [first.id]);
  let audit = (await call(fixture, `/api/ws/group-membership-events?accountId=${monitor.accountId}`,
    undefined, { method: 'GET', native: false })).events;
  assert.deepEqual(new Set(audit.map(event => event.id)), new Set([first.id, second.id, third.id]));

  assert.equal((await monitor.resolve(first.id, customerId, 200, true)).event.status, 'applied');
  assert.equal((await capture('repeat-after-reviewed', '17')).data.reviewAnchorEventId, first.id);
  const departure = await capture('explicit-departure', '29', 'left');
  assert.equal(departure.type, 'left');
  assert.equal(departure.status, 'review');
  const delayed = await capture('late-before-departure', '25');
  assert.equal(delayed.reviewReason, 'out-of-order');

  const returnEvent = await capture('explicit-return', '36', 'joined');
  assert.equal(returnEvent.type, 'joined');
  assert.equal((await capture('repeat-after-return', '42')).data.reviewAnchorEventId, returnEvent.id);
  await call(fixture, `${monitor.profilePath}/events/${returnEvent.id}/resolve?accountId=${monitor.accountId}`,
    { accountId: monitor.accountId, action: 'ignore' }, { native: false });
  assert.equal((await capture('repeat-after-operator-ignore', '48')).data.reviewAnchorEventId, returnEvent.id);

  await monitor.renewTargetGrant();
  const afterGrant = await capture('same-member-new-grant', '54');
  assert.equal(afterGrant.status, 'review');
  assert.equal(afterGrant.data.reviewAnchorEventId, undefined);
  assert.equal((await capture('repeat-in-new-grant', '59')).data.reviewAnchorEventId, afterGrant.id);
  audit = (await call(fixture, `/api/ws/group-membership-events?accountId=${monitor.accountId}`,
    undefined, { method: 'GET', native: false })).events;
  assert.equal(audit.filter(event => ['left', 'joined'].includes(event.type)).length, 2);
  assert.equal(audit.length, 11);

  await monitor.disableTarget();
  const otherMonitor = await groupObservationFixture(fixture, { verifiedDirectory: true,
    accountId: 'synthetic-other-membership-monitor', groupJid: monitor.groupJid });
  const other = (await otherMonitor.capture('same-opaque-different-account', member)).groupEvents.events[0].event;
  assert.equal(other.status, 'pending');
  assert.equal(other.customerId, '');
  assert.equal(other.data.reviewAnchorEventId, undefined);
});

test('membership, CRM registration snapshot and capture receipt roll back together and retry once', async t => {
  const fixture = await createWsCaptureSidecar({ groupCrmFixture: true });
  t.after(fixture.close);
  const monitor = await groupObservationFixture(fixture, { verifiedDirectory: true });
  const withDb = sql => {
    const db = new DatabaseSync(fixture.databasePath);
    try { db.exec(sql); } finally { db.close(); }
  };
  withDb(`CREATE TRIGGER fixture_membership_receipt_failure BEFORE UPDATE ON ws_capture_receipts
    BEGIN SELECT RAISE(ABORT,'fixture membership SQLite failure'); END`);
  const member = '12025550162@s.whatsapp.net';
  const failed = await monitor.capture('membership-receipt-retry', member, { expected: 503 });
  assert.equal(failed.code, 'WS_CAPTURE_STORAGE_RETRY');
  const counts = tables => tables.map(table => query(fixture, `SELECT count(*) AS n FROM ${table}`)[0].n);
  const tables = ['customers', 'state_snapshots', 'customer_group_memberships', 'ws_group_membership_events'];
  assert.deepEqual(counts(tables), [0, 0, 0, 0]);
  assert.deepEqual(query(fixture, 'SELECT packet_id FROM ws_capture_receipts'), [{ packet_id: 'verified-monitor-group' }]);
  withDb('DROP TRIGGER fixture_membership_receipt_failure');
  const recovered = await monitor.capture('membership-receipt-retry', member);
  assert.equal(recovered.groupEvents.autoRegistered, 1);
  const replayed = await monitor.capture('membership-receipt-retry', member);
  assert.equal(replayed.replay, true);
  assert.deepEqual(replayed.receipt, recovered.receipt);
  assert.deepEqual(counts(tables), [1, 1, 1, 1]);
});

test('real dedicated membership records opaque presence without using an unrelated number as identity', async t => {
  const fixture = await createWsCaptureSidecar({ groupCrmFixture: true });
  t.after(fixture.close);
  const monitor = await groupObservationFixture(fixture);
  const invalid = await monitor.capture('invalid-machine-id', 'contact12025550151@c.us', { expected: 422 });
  assert.equal(invalid.code, 'WS_CAPTURE_INVALID');
  assert.deepEqual(query(fixture, 'SELECT packet_id FROM ws_capture_receipts'), []);
  assert.deepEqual(query(fixture, 'SELECT id FROM customers'), []);

  const opaque = '12025559001@lid';
  await monitor.capture('opaque-present', opaque, { memberPhone: '12025550153' });
  const records = query(fixture, 'SELECT member_jid,member_phone,customer_id FROM ws_group_membership_events');
  assert.deepEqual(records, [{ member_jid: opaque, member_phone: '', customer_id: '' }]);
  assert.deepEqual(query(fixture, 'SELECT id FROM customers'), []);
  assert.deepEqual((await monitor.directory()).map(({ memberJid, memberPhone, status, customerLinkStatus }) =>
    ({ memberJid, memberPhone, status, customerLinkStatus })),
  [{ memberJid: opaque, memberPhone: '', status: 'active', customerLinkStatus: 'unlinked' }]);

  const canonicalPhone = '12025550152';
  await monitor.capture('verified-present', `${canonicalPhone}@c.us`);
  await monitor.capture('verified-alias', `${canonicalPhone}:12@s.whatsapp.net`);
  assert.deepEqual(query(fixture, 'SELECT phone_normalized FROM customers'), [{ phone_normalized: canonicalPhone }]);
  assert.equal((await monitor.directory()).filter(row => row.memberJid === canonicalPhone).length, 1);
  assert.equal((await monitor.directory()).find(row => row.memberJid === opaque).status, 'active',
    'omission from other partial scans has no effect');

  await call(fixture, '/api/ws/group-exclusions', { entries: [{ phone: '+1 (202) 555-0155' }] }, { native: false });
  await monitor.capture('exclude-verified-member', '12025550155@c.us');
  assert.equal((await monitor.directory()).find(row => row.memberJid === '12025550155').status, 'excluded');
  assert.deepEqual(query(fixture, 'SELECT phone_normalized FROM customers'), [{ phone_normalized: canonicalPhone }]);

  assert.equal((await monitor.capture('opaque-untimed-exit', opaque, { type: 'left', eventAt: '', expected: 422 })).code, 'WS_CAPTURE_INVALID');
  await monitor.capture('opaque-explicit-left', opaque, { type: 'left', at: '2020-01-01T11:01:00.000Z' });
  await monitor.capture('opaque-delayed-presence', opaque, { at: '2020-01-01T11:00:30.000Z' });
  await fixture.restart();
  const after = (await monitor.directory()).find(row => row.memberJid === opaque);
  assert.equal(after.status, 'left');
  assert.equal(after.customerLinkStatus, 'unlinked');
  assert.equal(after.memberPhone, '');
});

test('S5 QA captures a verified member and receipt without automatically changing CRM', async t => {
  const fixture = await createWsCaptureSidecar({ s5Qa: true, legacyFixture: true, legacyMocks: true, groupCrmFixture: true });
  t.after(fixture.close);
  const monitor = await groupObservationFixture(fixture);
  const stateQueries = ['SELECT * FROM app_state', 'SELECT * FROM customers', 'SELECT * FROM state_snapshots',
    'SELECT * FROM customer_group_memberships', 'SELECT * FROM ai_jobs', 'SELECT * FROM ai_crm_suggestions'];
  const before = stateQueries.map(sql => query(fixture, sql));
  await call(fixture, '/api/ws/fencing', { action: 'acquire', scopeKey: 'synthetic-qa-scope', ownerId: 'synthetic-qa-worker' }, { expected: 404 });
  assert.equal((await call(fixture, '/api/ws/ai-pipeline/jobs', { action: 'enqueue' }, { expected: 404 })).code, 'AI_PIPELINE_DISABLED');
  assert.equal((await call(fixture, `/api/ws/group-manager/groups?accountId=${monitor.accountId}`,
    { groupJid: monitor.groupJid }, { native: false, expected: 405 })).code, 'GROUP_MANAGER_WRITE_DISABLED');
  assert.equal((await call(fixture, batchRoute, { protocol: 'zhike.ws.ingest.batch.v1', accountId: monitor.accountId },
    { expected: 409 })).code, 'WS_CAPTURE_V2_REQUIRED');
  const result = await monitor.capture('qa-observed', '12025550154@s.whatsapp.net');
  assert.equal(result.receipt.complete, true);
  assert.deepEqual(stateQueries.map(sql => query(fixture, sql)), before);
  assert.equal(query(fixture, 'SELECT count(*) AS n FROM ws_capture_receipts')[0].n, 1);
  const event = query(fixture, 'SELECT id,status,review_reason,customer_id FROM ws_group_membership_events')[0];
  assert.deepEqual(event, { id: event.id, status: 'pending', review_reason: 'qa-crm-disabled', customer_id: '' });
  const eventList = await call(fixture, `${monitor.profilePath}/events?accountId=${monitor.accountId}`, undefined, { method: 'GET', native: false });
  assert.equal(eventList.events.find(row => row.id === event.id)?.crmWriteAllowed, false);
  const resolveEvent = `${monitor.profilePath}/events/${event.id}/resolve?accountId=${monitor.accountId}`;
  assert.equal((await call(fixture, resolveEvent,
    { accountId: monitor.accountId, customerId: 'synthetic-customer' }, { native: false, expected: 409 })).code, 'WS_QA_CRM_WRITE_DISABLED');
  assert.deepEqual((await monitor.directory()).map(({ memberJid, status, customerLinkStatus }) =>
    ({ memberJid, status, customerLinkStatus })), [{ memberJid: '12025550154', status: 'active', customerLinkStatus: 'unlinked' }]);
  await fixture.restart();
  assert.deepEqual(stateQueries.map(sql => query(fixture, sql)), before);
  assert.equal((await monitor.directory())[0].status, 'active');
  const ignored = (await call(fixture, resolveEvent, { accountId: monitor.accountId, action: 'ignore' }, { native: false })).event;
  assert.equal(ignored.status, 'ignored');
  assert.equal(ignored.crmWriteAllowed, false);
  assert.deepEqual(stateQueries.map(sql => query(fixture, sql)), before);
});

for (const [name, options] of [['installed native', { nativeParent: true, groupCrmFixture: true }], ['default standalone', {}]]) {
  test(`${name} membership collects raw facts but requires explicit CRM approval`, async t => {
    const fixture = await createWsCaptureSidecar(options);
    t.after(fixture.close);
    const monitor = await groupObservationFixture(fixture, { verifiedDirectory: true });
    const customerId = 'synthetic-production-customer';
    const phone = '12025550164';
    const unrelated = { id: 'synthetic-unrelated-customer', name: '另一个合成 CRM 客户', phone: '12025550166', status: 'VIP', deleted: false };
    await seedGroupCustomer(fixture, { id: customerId, name: '合成 CRM 客户', phone, status: 'VIP', deleted: false }, unrelated);
    const readState = () => call(fixture, '/api/state', undefined, { method: 'GET', native: false });
    const before = await readState();
    const known = await monitor.capture('known-member-no-auto', `${phone}@c.us`);
    const newPhone = '12025550165';
    const unknown = await monitor.capture('new-member-no-auto', `${newPhone}@s.whatsapp.net`);
    for (const response of [known, unknown]) {
      assert.equal(response.groupEvents.autoRegistered, 0);
      assert.equal(response.groupEvents.applied, 0);
      assert.equal(response.groupEvents.events[0].event.reviewReason, 'crm-manual-review-required');
      assert.equal(response.groupEvents.events[0].event.customerId, '', 'pending review must not appear already linked');
    }
    assert.equal(known.groupEvents.events[0].event.data.candidateCustomerId, customerId);
    if (name === 'default standalone') {
      const db = new DatabaseSync(fixture.databasePath);
      try {
        db.prepare("UPDATE ws_group_membership_events SET customer_id=?,data_json=json_remove(data_json,'$.candidateCustomerId') WHERE id=?")
          .run(customerId, known.groupEvents.events[0].event.id);
      } finally { db.close(); }
    }
    const previous = (await call(fixture, `${monitor.profilePath}/events?accountId=${monitor.accountId}&status=pending`,
      undefined, { method: 'GET', native: false })).events;
    const pending = previous.find(event => event.id === known.groupEvents.events[0].event.id);
    assert.equal(pending.customerId, '');
    assert.equal(pending.data.candidateCustomerId, customerId);
    assert.deepEqual(await readState(), before);
    assert.deepEqual(query(fixture, 'SELECT id FROM state_snapshots'), []);
    assert.deepEqual(query(fixture, 'SELECT id FROM customer_group_memberships'), []);
    assert.deepEqual((await monitor.directory()).map(row => [row.memberJid, row.status]).sort(), [[phone, 'active'], [newPhone, 'active']]);

    const approved = await monitor.resolve(known.groupEvents.events[0].event.id, customerId, 200, true);
    assert.equal(approved.event.status, 'applied');
    assert.equal(approved.event.customerId, customerId);
    const linked = await readState();
    assert.equal(linked.customers[0].groupStatus, '在群');
    assert.equal(linked.customers[0].groupMemberships[0].groupJid, monitor.groupJid);
    assert.equal(linked.customers[0].groupMemberships[0].locked, true);
    if (name === 'default standalone') {
      // Model the legacy CRM JSON projection that omitted the group field,
      // while keeping its existing exact target and the canonical SQL link.
      const legacy = { ...linked, customers: [{ ...linked.customers[0], groupMemberships: [
        { ...linked.customers[0].groupMemberships[0], groupJid: '' },
      ] }, unrelated] };
      await call(fixture, '/api/state', legacy, { method: 'PUT', native: false, headers: { 'x-state-version': linked.version } });
    }
    const otherMember = await monitor.capture('separate-manually-linked-member', `${unrelated.phone}@c.us`, { at: '2020-01-01T11:03:00.000Z' });
    await monitor.resolve(otherMember.groupEvents.events[0].event.id, unrelated.id);
    const manuallyLinked = await readState();
    const departure = await monitor.capture('known-departure-no-auto', `${phone}@c.us`, { type: 'left', at: '2020-01-01T11:04:00.000Z' });
    assert.equal(departure.groupEvents.events[0].event.reviewReason, 'manual-lock');
    assert.deepEqual(query(fixture, 'SELECT status FROM ws_group_members WHERE member_jid=?', phone), [{ status: 'left' }]);
    assert.deepEqual(await readState(), manuallyLinked);
    await monitor.resolve(departure.groupEvents.events[0].event.id, unrelated.id, 409);
    assert.deepEqual(await readState(), manuallyLinked);
    assert.equal((await monitor.resolve(departure.groupEvents.events[0].event.id, customerId)).event.status, 'applied');
    const departed = (await readState()).customers[0];
    assert.equal(departed.groupStatus, '已退群');
    assert.equal(departed.groupMemberships.length, 1);
    assert.equal(departed.groupMemberships[0].groupJid, monitor.groupJid);
    assert.equal(departed.groupMemberships[0].locked, true);
    assert.equal((await monitor.directory()).find(row => row.memberJid === phone).status, 'left');
  });
}

test('Sidecar SQLite receipt failure rolls back message, batch and watermark and preserves retry', async t => {
  const fixture = await createWsCaptureSidecar();
  t.after(fixture.close);
  const scan = await begin(fixture, await acquire(fixture, online), 'sqlite-failure');
  const packet = messagePacket(scan, 'database-retry');
  const withDb = sql => {
    const db = new DatabaseSync(fixture.databasePath);
    try { db.exec(sql); } finally { db.close(); }
  };
  withDb(`CREATE TRIGGER fixture_receipt_failure BEFORE UPDATE ON ws_capture_receipts
    BEGIN SELECT RAISE(ABORT,'fixture SQLite failure'); END`);
  assert.equal((await call(fixture, batchRoute, packet, { expected: 503 })).code, 'WS_CAPTURE_STORAGE_RETRY');
  for (const table of ['ws_messages', 'ws_ingest_batches', 'ws_capture_receipts']) {
    assert.equal(query(fixture, `SELECT count(*) AS n FROM ${table}`)[0].n, 0);
  }
  assert.deepEqual(query(fixture, 'SELECT watermark,complete FROM ws_capture_scans'), [{ watermark: -1, complete: 0 }]);
  withDb('DROP TRIGGER fixture_receipt_failure');
  assert.equal((await call(fixture, batchRoute, packet)).receipt.complete, true);
  assert.equal(query(fixture, 'SELECT count(*) AS n FROM ws_messages')[0].n, 1);
});

test('an explicit account restore fences receipts for the replaced durable facts', async t => {
  const fixture = await createWsCaptureSidecar();
  t.after(fixture.close);
  const scan = await begin(fixture, await acquire(fixture, online), 'before-restore');
  const old = messagePacket(scan, 'replaced-during-restore');
  assert.equal((await call(fixture, batchRoute, old)).receipt.complete, true);
  await call(fixture, '/api/ws/import', { accountId: online.accountId, schemaVersion: 6, conversations: [], messages: [] }, { native: false });
  assert.equal((await call(fixture, batchRoute, old, { expected: 409 })).code, 'WS_CAPTURE_STALE_AUTHORITY');
  assert.deepEqual(query(fixture, 'SELECT id FROM ws_messages'), []);
  assert.deepEqual(query(fixture, 'SELECT active,latest_ordinal,completed_ordinal FROM ws_capture_authorities'),
    [{ active: 0, latest_ordinal: null, completed_ordinal: null }]);
  const grant = await acquire(fixture, online);
  assert.ok(grant.authorityEpoch > scan.authorityEpoch);
});

async function capturePendingPrivateChat(fixture, accountId, { peer = online.conversationKey, complete = true } = {}) {
  if (accountId !== 'default') await call(fixture, '/api/ws/accounts', { id: accountId, purpose: 'ordinary' }, { expected: 201 });
  const grant = await acquire(fixture, { ...online, accountId, conversationKey: peer, sessionId: 'pending-private-' + accountId });
  const scan = await begin(fixture, grant, 'pending-private-scan');
  const packet = messagePacket(scan, 'pending-original-' + accountId, 0, complete ? 1 : 2);
  packet.messages[0].bodyAttribution = 'direct-author';
  await call(fixture, batchRoute, packet);
  const conversation = query(fixture, 'SELECT * FROM ws_conversations WHERE account_id=? AND external_id IN (?,?)', accountId,
    peer, peer.replace('@s.whatsapp.net', '@c.us'))[0];
  assert.equal(conversation.customer_id, '');
  return { grant, conversation };
}

test('V9 verified member filing links previously captured private chats without requiring AI or changing originals', async t => {
  const fixture = await createWsCaptureSidecar({ customerQa: true });
  t.after(fixture.close);
  const first = await capturePendingPrivateChat(fixture, 'default');
  const second = await capturePendingPrivateChat(fixture, 'second-authorized');
  const different = await capturePendingPrivateChat(fixture, 'different-peer', { peer: '12025550199@c.us' });
  const originals = query(fixture, 'SELECT * FROM ws_messages ORDER BY id');
  const monitor = await groupObservationFixture(fixture, { verifiedDirectory: true });
  const filed = await monitor.capture('file-after-private', online.conversationKey);
  assert.equal(filed.groupEvents.autoRegistered, 1);
  const master = query(fixture, 'SELECT id FROM customers')[0];
  for (const { conversation } of [first, second]) {
    const row = query(fixture, 'SELECT * FROM ws_conversations WHERE id=?', conversation.id)[0];
    assert.equal(row.customer_id, master.id);
    assert.equal(row.unread_count, conversation.unread_count);
    const data = JSON.parse(row.data_json);
    assert.equal(data.customerBindingSource, 'verified-identity');
    assert.equal(data.customerBindingTrigger, 'dedicated-member-capture');
    assert.match(data.customerBindingSourceFingerprint, /^[a-f0-9]{64}$/);
  }
  const links = query(fixture, 'SELECT account_id,customer_id,data_json FROM ws_conversations ORDER BY account_id');
  assert.equal(new Set(links.filter(row => row.customer_id).map(row => JSON.parse(row.data_json).customerBindingSourceFingerprint)).size, 2,
    'each account retains its own authenticated transcript provenance');
  assert.equal(query(fixture, 'SELECT customer_id FROM ws_conversations WHERE id=?', different.conversation.id)[0].customer_id, '');
  assert.deepEqual(query(fixture, 'SELECT * FROM ws_messages ORDER BY id'), originals);
  assert.deepEqual(query(fixture, 'SELECT id FROM ai_jobs'), []);
  assert.equal((await monitor.capture('file-after-private', online.conversationKey)).replay, true);
  assert.deepEqual(query(fixture, 'SELECT account_id,customer_id,data_json FROM ws_conversations ORDER BY account_id'), links);
  await fixture.restart();
  assert.deepEqual(query(fixture, 'SELECT account_id,customer_id,data_json FROM ws_conversations ORDER BY account_id'), links);
});

test('V9 pending-chat linking respects each private grant, transcript proof and existing manual associations', async t => {
  const fixture = await createWsCaptureSidecar({ customerQa: true });
  t.after(fixture.close);
  await seedGroupCustomer(fixture, { id: 'existing-manual-master', name: '人工档案', phone: '12025550198' });
  const revoked = await capturePendingPrivateChat(fixture, 'default');
  await call(fixture, authorityRoute, { ...revoked.grant, action: 'revoke' });
  await capturePendingPrivateChat(fixture, 'incomplete', { complete: false });
  const corrupted = await capturePendingPrivateChat(fixture, 'corrupted');
  const assigned = await capturePendingPrivateChat(fixture, 'already-assigned');
  const manualEmpty = await capturePendingPrivateChat(fixture, 'manual-empty');
  const unread = await capturePendingPrivateChat(fixture, 'unread-now');
  const db = new DatabaseSync(fixture.databasePath);
  try {
    db.prepare("UPDATE ws_messages SET original_text='tampered' WHERE conversation_id=?").run(corrupted.conversation.id);
    db.prepare("UPDATE ws_conversations SET customer_id='existing-manual-master',data_json=json_set(data_json,'$.customerBindingSource','manual','$.customerMatch','manual') WHERE id=?").run(assigned.conversation.id);
    db.prepare("UPDATE ws_conversations SET data_json=json_set(data_json,'$.customerBindingSource','manual') WHERE id=?").run(manualEmpty.conversation.id);
    db.prepare('UPDATE ws_conversations SET unread_count=2 WHERE id=?').run(unread.conversation.id);
  } finally { db.close(); }
  const before = query(fixture, 'SELECT * FROM ws_conversations ORDER BY id');
  const monitor = await groupObservationFixture(fixture, { verifiedDirectory: true });
  assert.equal((await monitor.capture('guarded-private-links', online.conversationKey)).groupEvents.autoRegistered, 1);
  assert.deepEqual(query(fixture, 'SELECT * FROM ws_conversations ORDER BY id'), before);
  assert.deepEqual(query(fixture, 'SELECT id FROM ai_jobs'), []);
});

test('V9 current repeated presence retries a private link after exclusion removal without duplicating membership history', async t => {
  const fixture = await createWsCaptureSidecar({ customerQa:true });
  t.after(fixture.close);
  const monitor = await groupObservationFixture(fixture, { verifiedDirectory:true });
  const member = online.conversationKey;
  await monitor.capture('established-before-exclusion', member, { at:'2020-01-01T10:00:00.000Z' });
  const historical = await begin(fixture, monitor.authority, 'old-presence-before-exclusion');
  await monitor.capture('latest-active-before-exclusion', member, { at:'2020-01-01T12:00:00.000Z' });
  await call(fixture, '/api/ws/group-exclusions', { entries:[{ phone:'12025550101' }] }, { native:false });
  const { conversation } = await capturePendingPrivateChat(fixture, 'default');
  const revoked = await capturePendingPrivateChat(fixture, 'revoked-exclusion-recovery');
  await call(fixture, authorityRoute, { ...revoked.grant, action:'revoke' });
  const originals = query(fixture, 'SELECT * FROM ws_messages ORDER BY id');
  const customers = query(fixture, 'SELECT * FROM customers');
  const memberships = query(fixture, 'SELECT * FROM customer_group_memberships');
  const events = query(fixture, 'SELECT * FROM ws_group_membership_events');
  await call(fixture, '/api/ws/group-exclusions/12025550101', undefined, { method:'DELETE', native:false });
  const linked = () => query(fixture, 'SELECT customer_id,data_json FROM ws_conversations WHERE id=?', conversation.id)[0];
  await monitor.capture('late-presence-after-exclusion', member, { at:'2020-01-01T11:00:00.000Z' });
  assert.equal(linked().customer_id, '', 'an older repeated observation cannot recover a current private link');
  const oldPacket = { ...batch(historical, 'historical-presence-after-exclusion'), scope:'background-collector', groupEvents:[{
    accountId:monitor.accountId, groupJid:monitor.groupJid, profileId:monitor.authority.profileId, targetId:monitor.authority.targetId,
    memberId:member, type:'observed', observedAt:'2020-01-01T13:00:00.000Z', source:'ws-native-group-monitor',
    sourceEventId:'historical-presence-after-exclusion', confidence:1 }] };
  assert.equal((await call(fixture, batchRoute, oldPacket)).receipt.historical, true);
  assert.equal(linked().customer_id, '', 'a completed historical scan cannot trigger new private authorization');
  const current = await monitor.capture('current-presence-after-exclusion', member, { at:'2020-01-01T14:00:00.000Z' });
  assert.equal(current.groupEvents.autoRegistered, 0);
  assert.equal(current.groupEvents.applied, 0);
  assert.equal(current.groupEvents.deduplicated, 1);
  assert.equal(linked().customer_id, customers[0].id);
  assert.equal(query(fixture, 'SELECT customer_id FROM ws_conversations WHERE id=?', revoked.conversation.id)[0].customer_id, '');
  assert.equal(JSON.parse(linked().data_json).customerBindingTrigger, 'dedicated-member-capture');
  const association = linked();
  assert.equal((await monitor.capture('current-presence-after-exclusion', member, { at:'2020-01-01T14:00:00.000Z' })).replay, true);
  assert.deepEqual(linked(), association);
  assert.deepEqual(query(fixture, 'SELECT * FROM customers'), customers);
  assert.deepEqual(query(fixture, 'SELECT * FROM customer_group_memberships'), memberships);
  assert.deepEqual(query(fixture, 'SELECT * FROM ws_group_membership_events'), events);
  assert.deepEqual(query(fixture, 'SELECT * FROM ws_messages ORDER BY id'), originals);
  assert.deepEqual(query(fixture, 'SELECT id FROM ai_jobs'), []);
});

test('V9 member compensation waits for the latest continuous private snapshot and keeps its exact provenance', async t => {
  const fixture = await createWsCaptureSidecar({ customerQa:true });
  t.after(fixture.close);
  const { grant, conversation } = await capturePendingPrivateChat(fixture, 'default');
  const scan = await begin(fixture, grant, 'private-watch-new-window');
  const first = messagePacket(scan, 'private-watch-first', 0, 2);
  first.messages[0].bodyAttribution = 'direct-author';
  await call(fixture, batchRoute, first);
  const monitor = await groupObservationFixture(fixture, { verifiedDirectory:true });
  assert.equal((await monitor.capture('member-during-private-gap', online.conversationKey)).groupEvents.autoRegistered, 1);
  assert.equal(query(fixture, 'SELECT customer_id FROM ws_conversations WHERE id=?', conversation.id)[0].customer_id, '',
    'an earlier complete scan cannot substitute for a newer incomplete private snapshot');
  const last = messagePacket(scan, 'private-watch-last', 1, 2);
  last.messages[0].bodyAttribution = 'direct-author';
  assert.equal((await call(fixture, batchRoute, last)).receipt.complete, true);
  const originals = query(fixture, 'SELECT * FROM ws_messages ORDER BY id');
  using reader = new DatabaseSync(fixture.databasePath, { readOnly:true });
  const source = readVisibleAnalysisSource(reader, conversation);
  assert.deepEqual(source.messages.map(message => message.external_id), ['private-watch-first', 'private-watch-last']);
  const linked = query(fixture, 'SELECT customer_id,data_json FROM ws_conversations WHERE id=?', conversation.id)[0];
  assert.equal(linked.customer_id, query(fixture, 'SELECT id FROM customers')[0].id);
  assert.equal(JSON.parse(linked.data_json).customerBindingTrigger, 'private-capture-complete');
  assert.equal(JSON.parse(linked.data_json).customerBindingSourceFingerprint, source.sourceFingerprint);
  assert.equal((await call(fixture, batchRoute, last)).replay, true);
  assert.deepEqual(query(fixture, 'SELECT customer_id,data_json FROM ws_conversations WHERE id=?', conversation.id), [linked]);
  assert.equal((await monitor.capture('member-after-private-complete', online.conversationKey)).groupEvents.autoRegistered, 0);
  assert.deepEqual(query(fixture, 'SELECT * FROM ws_messages ORDER BY id'), originals);
  await call(fixture, authorityRoute, { ...grant, action:'revoke' });
  assert.equal(readVisibleAnalysisSource(reader, conversation), null);
  assert.equal((await monitor.capture('member-after-private-revocation', online.conversationKey)).groupEvents.autoRegistered, 0);
  assert.deepEqual(query(fixture, 'SELECT customer_id,data_json FROM ws_conversations WHERE id=?', conversation.id), [linked],
    'revocation fences transcript reuse without erasing an established customer identity');
  assert.deepEqual(query(fixture, 'SELECT id FROM ai_jobs'), []);
});

test('V9 private snapshot completion links only its own account and protects revoked, unread, altered and manual scopes', async t => {
  const fixture = await createWsCaptureSidecar({ customerQa:true });
  t.after(fixture.close);
  await seedGroupCustomer(fixture, { id:'manual-private-master', name:'Manual customer', phone:'12025550198' });
  const pending = new Map();
  for (const accountId of ['default', 'other-snapshot', 'revoked-snapshot', 'unread-snapshot', 'altered-snapshot', 'manual-empty-snapshot', 'manual-assigned-snapshot']) {
    pending.set(accountId, await capturePendingPrivateChat(fixture, accountId, { complete:false }));
  }
  const monitor = await groupObservationFixture(fixture, { verifiedDirectory:true });
  const member = await monitor.capture('private-snapshot-member', online.conversationKey);
  const customerId = member.groupEvents.events[0].event.customerId;
  using local = new DatabaseSync(fixture.databasePath);
  local.prepare('UPDATE ws_conversations SET unread_count=1 WHERE id=?').run(pending.get('unread-snapshot').conversation.id);
  local.prepare("UPDATE ws_messages SET original_text='altered outside capture' WHERE conversation_id=?").run(pending.get('altered-snapshot').conversation.id);
  local.prepare("UPDATE ws_conversations SET data_json=json_set(data_json,'$.customerBindingSource','manual') WHERE id=?")
    .run(pending.get('manual-empty-snapshot').conversation.id);
  local.prepare("UPDATE ws_conversations SET customer_id='manual-private-master',data_json=json_set(data_json,'$.customerBindingSource','manual','$.customerMatch','manual') WHERE id=?")
    .run(pending.get('manual-assigned-snapshot').conversation.id);
  await call(fixture, authorityRoute, { ...pending.get('revoked-snapshot').grant, action:'revoke' });
  const finish = async (accountId, expected = 200) => {
    const { grant } = pending.get(accountId);
    // Retrieve the same registered scan, preserving its original scope and epoch.
    const registered = query(fixture, 'SELECT latest_ordinal FROM ws_capture_authorities WHERE account_id=?', accountId)[0];
    return call(fixture, batchRoute, messagePacket({ ...grant, scanId:'pending-private-scan', scanOrdinal:registered.latest_ordinal },
      'private-complete-' + accountId, 1, 2), { expected });
  };
  assert.equal((await finish('default')).receipt.complete, true);
  assert.equal(query(fixture, 'SELECT customer_id FROM ws_conversations WHERE id=?', pending.get('default').conversation.id)[0].customer_id, customerId);
  assert.equal(query(fixture, 'SELECT customer_id FROM ws_conversations WHERE id=?', pending.get('other-snapshot').conversation.id)[0].customer_id, '',
    'one account completing a snapshot cannot authorize another account\'s partial originals');
  assert.equal((await finish('revoked-snapshot', 409)).code, 'WS_CAPTURE_STALE_AUTHORITY');
  for (const accountId of ['unread-snapshot', 'altered-snapshot', 'manual-empty-snapshot', 'manual-assigned-snapshot']) {
    assert.equal((await finish(accountId)).receipt.complete, true);
    assert.equal(query(fixture, 'SELECT customer_id FROM ws_conversations WHERE id=?', pending.get(accountId).conversation.id)[0].customer_id,
      accountId === 'manual-assigned-snapshot' ? 'manual-private-master' : '');
  }
  assert.deepEqual(query(fixture, 'SELECT id FROM ai_jobs'), []);
});

test('Private completion skips conflicted and excluded identities and links the unique verified CRM customer', async t => {
  for (const guard of ['identity-conflict', 'excluded', 'production']) {
    await t.test(guard, async t => {
      const fixture = await createWsCaptureSidecar(guard === 'production' ? { groupCrmFixture:true } : { customerQa:true });
      t.after(fixture.close);
      const { grant, conversation } = await capturePendingPrivateChat(fixture, 'default', { complete:false });
      const monitor = await groupObservationFixture(fixture, { verifiedDirectory:true });
      await monitor.capture('private-completion-guarded-master', online.conversationKey);
      const customers = query(fixture, 'SELECT * FROM customers');
      using local = new DatabaseSync(fixture.databasePath);
      if (guard === 'identity-conflict') {
        local.exec("INSERT INTO crm_identity_conflicts(id,canonical_phone,created_at,updated_at) VALUES('private-complete-conflict','12025550101','2026-01-01','2026-01-01')");
      } else if (guard === 'excluded') {
        local.exec("INSERT INTO ws_group_exclusions(phone,created_at) VALUES('12025550101','2026-01-01')");
      }
      const scan = await begin(fixture, grant, 'pending-private-scan');
      const packet = messagePacket(scan, 'private-guarded-finish', 1, 2);
      assert.equal((await call(fixture, batchRoute, packet)).receipt.complete, true);
      assert.equal(query(fixture, 'SELECT customer_id FROM ws_conversations WHERE id=?', conversation.id)[0].customer_id,
        guard === 'production' ? customers[0].id : '');
      assert.deepEqual(query(fixture, 'SELECT * FROM customers'), customers);
      assert.deepEqual(query(fixture, 'SELECT id FROM ai_jobs'), []);
    });
  }
});

test('V9 private completion rolls back its originals, receipt and customer link together and retries once', async t => {
  const fixture = await createWsCaptureSidecar({ customerQa:true });
  t.after(fixture.close);
  const { grant, conversation } = await capturePendingPrivateChat(fixture, 'default', { complete:false });
  const monitor = await groupObservationFixture(fixture, { verifiedDirectory:true });
  await monitor.capture('private-completion-atomic-master', online.conversationKey);
  const scan = await begin(fixture, grant, 'pending-private-scan');
  const packet = messagePacket(scan, 'private-atomic-finish', 1, 2);
  const originals = query(fixture, 'SELECT * FROM ws_messages ORDER BY id');
  using local = new DatabaseSync(fixture.databasePath);
  local.exec(`CREATE TRIGGER private_completion_abort BEFORE UPDATE OF customer_id ON ws_conversations
    WHEN NEW.customer_id<>'' BEGIN SELECT RAISE(ABORT,'synthetic link storage failure'); END`);
  assert.equal((await call(fixture, batchRoute, packet, { expected:503 })).code, 'WS_CAPTURE_STORAGE_RETRY');
  assert.deepEqual(query(fixture, 'SELECT * FROM ws_messages ORDER BY id'), originals);
  assert.deepEqual(query(fixture, 'SELECT packet_id FROM ws_capture_receipts WHERE packet_id=?', packet.packetId), []);
  assert.deepEqual(query(fixture, 'SELECT complete,watermark FROM ws_capture_scans WHERE ordinal=?', scan.scanOrdinal), [{ complete:0, watermark:0 }]);
  assert.equal(query(fixture, 'SELECT customer_id FROM ws_conversations WHERE id=?', conversation.id)[0].customer_id, '');
  local.exec('DROP TRIGGER private_completion_abort');
  assert.equal((await call(fixture, batchRoute, packet)).receipt.complete, true);
  const linked = query(fixture, 'SELECT customer_id,data_json FROM ws_conversations WHERE id=?', conversation.id);
  assert.equal(linked[0].customer_id, query(fixture, 'SELECT id FROM customers')[0].id);
  assert.equal((await call(fixture, batchRoute, packet)).replay, true);
  assert.deepEqual(query(fixture, 'SELECT customer_id,data_json FROM ws_conversations WHERE id=?', conversation.id), linked);
  assert.deepEqual(query(fixture, 'SELECT id FROM ai_jobs'), []);
});

test('V9 private-chat compensation rolls back with member filing and its receipt and retries once', async t => {
  const fixture = await createWsCaptureSidecar({ customerQa: true });
  t.after(fixture.close);
  const { conversation } = await capturePendingPrivateChat(fixture, 'default');
  const monitor = await groupObservationFixture(fixture, { verifiedDirectory: true });
  const alter = sql => { const db = new DatabaseSync(fixture.databasePath); try { db.exec(sql); } finally { db.close(); } };
  alter(`CREATE TRIGGER pending_link_receipt_failure BEFORE UPDATE ON ws_capture_receipts
    BEGIN SELECT RAISE(ABORT,'synthetic receipt rollback'); END`);
  const failed = await monitor.capture('atomic-private-link', online.conversationKey, { expected: 503 });
  assert.equal(failed.code, 'WS_CAPTURE_STORAGE_RETRY');
  assert.deepEqual(query(fixture, 'SELECT id FROM customers'), []);
  assert.deepEqual(query(fixture, 'SELECT * FROM ws_conversations WHERE id=?', conversation.id), [conversation]);
  assert.deepEqual(query(fixture, "SELECT packet_id FROM ws_capture_receipts WHERE packet_id='atomic-private-link'"), []);
  alter('DROP TRIGGER pending_link_receipt_failure');
  assert.equal((await monitor.capture('atomic-private-link', online.conversationKey)).groupEvents.autoRegistered, 1);
  const linked = query(fixture, 'SELECT * FROM ws_conversations WHERE id=?', conversation.id);
  assert.ok(linked[0].customer_id);
  assert.equal((await monitor.capture('atomic-private-link', online.conversationKey)).replay, true);
  assert.deepEqual(query(fixture, 'SELECT * FROM ws_conversations WHERE id=?', conversation.id), linked);
});

test('pending-chat compensation preserves production freeze and excludes conflicted or excluded member identities', async t => {
  for (const mode of ['production', 'conflict', 'excluded']) {
    await t.test(mode, async t => {
      const fixture = await createWsCaptureSidecar({ customerQa: mode !== 'production' });
      t.after(fixture.close);
      const { conversation } = await capturePendingPrivateChat(fixture, 'default');
      if (mode === 'excluded') await call(fixture, '/api/ws/group-exclusions', { entries: [{ phone: '12025550101' }] }, { native: false });
      if (mode === 'conflict') {
        const db = new DatabaseSync(fixture.databasePath);
        try { db.exec("INSERT INTO crm_identity_conflicts(id,canonical_phone,created_at,updated_at) VALUES('pending-conflict','12025550101','2026-01-01','2026-01-01')"); }
        finally { db.close(); }
      }
      const monitor = await groupObservationFixture(fixture, { verifiedDirectory: true });
      assert.equal((await monitor.capture('no-private-link', online.conversationKey)).groupEvents.autoRegistered, 0);
      assert.deepEqual(query(fixture, 'SELECT * FROM ws_conversations WHERE id=?', conversation.id), [conversation]);
      assert.deepEqual(query(fixture, 'SELECT id FROM customers'), []);
      assert.deepEqual(query(fixture, 'SELECT id FROM ai_jobs'), []);
    });
  }
});

test('V9 pending-chat compensation uses indexed peer lookups with a large unrelated conversation backlog', async t => {
  const fixture = await createWsCaptureSidecar({ customerQa: true });
  t.after(fixture.close);
  const { conversation } = await capturePendingPrivateChat(fixture, 'default');
  const db = new DatabaseSync(fixture.databasePath);
  try {
    const insert = db.prepare(`INSERT INTO ws_conversations(id,account_id,external_id,data_json,created_at,updated_at)
      VALUES(?,'default',?,'{"conversationType":"direct"}','2026-01-01','2026-01-01')`);
    db.exec('BEGIN');
    for (let index = 0; index < 10000; index++) insert.run('unrelated-' + index, String(13000000000 + index) + '@c.us');
    db.exec('COMMIT');
    const source = readFileSync(join(__dirname, '../resources/app/server.mjs'), 'utf8');
    const helper = source.slice(source.indexOf('function wsLinkPendingPrivateChats('), source.indexOf('function wsAnalysisEligibility('));
    const candidateSql = /const candidates = db\.prepare\(`([\s\S]+?)`\)/.exec(helper)[1];
    const peers = JSON.stringify([online.conversationKey]);
    const plan = db.prepare('EXPLAIN QUERY PLAN ' + candidateSql).all(peers).map(row => row.detail).join('\n');
    assert.match(plan, /SEARCH c USING INDEX .*\(account_id=\? AND external_id=\?\)/,
      'candidate selection must seek the account/peer index before reading unrelated pending chats');
    assert.deepEqual(db.prepare(candidateSql).all(peers).map(row => row.id), [conversation.id]);
  } finally { db.close(); }
  const monitor = await groupObservationFixture(fixture, { verifiedDirectory: true });
  assert.equal((await monitor.capture('large-pending-backlog', online.conversationKey)).groupEvents.autoRegistered, 1);
  assert.ok(query(fixture, 'SELECT customer_id FROM ws_conversations WHERE id=?', conversation.id)[0].customer_id);
  assert.equal(query(fixture, "SELECT count(*) AS n FROM ws_conversations WHERE id LIKE 'unrelated-%' AND customer_id=''")[0].n, 10000);
});

test('V9 pending-chat compensation preserves supported dial-prefix and WhatsApp domain aliases', async t => {
  const fixture = await createWsCaptureSidecar({ customerQa: true });
  t.after(fixture.close);
  const first = await capturePendingPrivateChat(fixture, 'default', { peer: '911234567890@s.whatsapp.net' });
  const second = await capturePendingPrivateChat(fixture, 'dial-prefix-alias', { peer: '001234567890@c.us' });
  const monitor = await groupObservationFixture(fixture, { verifiedDirectory: true });
  assert.equal((await monitor.capture('dial-prefix-customer', '1234567890@c.us')).groupEvents.autoRegistered, 1);
  const master = query(fixture, 'SELECT id FROM customers')[0];
  for (const { conversation } of [first, second]) {
    assert.equal(query(fixture, 'SELECT customer_id FROM ws_conversations WHERE id=?', conversation.id)[0].customer_id, master.id);
  }
});

test('ordinary capture checks a matched customer’s phone aliases before linking and filing', async t => {
  const fixture=await createWsCaptureSidecar();
  t.after(fixture.close);
  const state=await call(fixture,'/api/state',undefined,{method:'GET'});
  const alias='12025550199';
  state.customers=[{id:'alias-customer',phone:online.conversationKey.split('@')[0],legacyPhones:[alias]}];
  await call(fixture,'/api/state',state,{method:'PUT',headers:{'x-state-version':state.version}});
  await call(fixture,'/api/ws/group-exclusions',{entries:[{phone:alias}]},{native:false});
  const grant=await acquire(fixture,online);
  async function capture(scanId) {
    const packet=messagePacket(await begin(fixture,grant,scanId),scanId);
    Object.assign(packet.messages[0],{body:'我的职业是数据工程师。',bodyAttribution:'direct-author'});
    await call(fixture,batchRoute,packet);
  }
  await capture('excluded-alias');
  assert.equal((await call(fixture,'/api/state',undefined,{method:'GET'})).customers[0].occupation,undefined);
  assert.equal(query(fixture,'SELECT customer_id FROM ws_conversations')[0].customer_id,'');
  assert.deepEqual(query(fixture,'SELECT id FROM ai_customer_field_evidence'),[]);
  await call(fixture,'/api/ws/group-exclusions/'+alias,undefined,{method:'DELETE',native:false});
  await capture('allowed-alias');
  assert.equal((await call(fixture,'/api/state',undefined,{method:'GET'})).customers[0].occupation,'数据工程师');
});

test('ordinary account enriches the existing customer from a proven direct receipt and replay is idempotent', async t => {
  const fixture = await createWsCaptureSidecar();
  t.after(fixture.close);
  const accountId = 'ordinary-test';
  await call(fixture, '/api/ws/accounts', {id:accountId, displayName:'测试助理', purpose:'ordinary'}, {expected:201});
  const state = await call(fixture, '/api/state', undefined, {method:'GET'});
  state.customers = [{id:'existing',phone:online.conversationKey.split('@')[0],age:42}];
  await call(fixture, '/api/state', state, {method:'PUT', headers:{'x-state-version':state.version}});
  const scan = await begin(fixture, await acquire(fixture, {...online,accountId}), 'ordinary-profile');
  const packet = messagePacket(scan, 'ordinary-fact');
  Object.assign(packet.messages[0], {body:'我的职业是数据工程师。',bodyAttribution:'direct-author'});
  const question = {...packet.messages[0],externalMessageId:'stock-question',body:'你是股民吗？',direction:'outgoing',directionSource:'class-message-out',bodyAttribution:''};
  const answer = {...packet.messages[0],externalMessageId:'answer',body:'是',previousQuestionExternalId:question.externalMessageId};
  packet.messages.push(answer,question,
    {...question,externalMessageId:'years',body:'投资多久？'},
    {...answer,externalMessageId:'three',body:'3年',previousQuestionExternalId:'years'});

  await call(fixture, batchRoute, packet);
  const after = await call(fixture, '/api/state', undefined, {method:'GET'});
  assert.equal(after.customers[0].assistant,'测试助理');
  assert.equal(after.customers[0].investor,true);
  assert.equal(after.customers[0].investment_years,3);
  const report = () => call(fixture,'/api/ws/ordinary-history?accountId='+accountId+'&includeStored=1',undefined,{method:'GET'});
  const filing = (await report()).filing;
  assert.deepEqual(filing.entries.filter(r=>r.questionMessageId).map(r=>[r.field,r.questionText,r.excerpt]).sort(),
    [['investment_years','投资多久？','3年'],['investor','你是股民吗？','是']]);

  assert.equal(after.customers[0].occupation,'数据工程师');
  assert.equal(after.customers[0].age,42);
  assert.equal(query(fixture,'SELECT customer_id FROM ws_conversations WHERE account_id=?',accountId)[0].customer_id,'existing');
  await call(fixture,batchRoute,packet);
  assert.equal((await call(fixture,'/api/state',undefined,{method:'GET'})).version,after.version);
  assert.deepEqual((await report()).filing,filing);
  // A different answer in a later authorized scan must not silently replace an existing CRM field.
  const next = await begin(fixture,scan,'later-customer-answer');
  const changed = messagePacket(next,'later-answer');
  changed.messages=[{...question,externalMessageId:'again'},{...answer,externalMessageId:'different',body:'不是',previousQuestionExternalId:'again'}];
  await call(fixture,batchRoute,changed);
  assert.equal((await call(fixture,'/api/state',undefined,{method:'GET'})).customers[0].investor,true);
  const conflicts = () => query(fixture,"SELECT field_name,value_json FROM ai_customer_field_evidence WHERE status='conflict'");
  assert.deepEqual(conflicts().map(r=>[r.field_name,r.value_json]),[['investor','false']]);
  await call(fixture,batchRoute,changed);
  assert.equal(conflicts().length,1);
  assert.deepEqual((await report()).filing.entries,filing.entries);
});
