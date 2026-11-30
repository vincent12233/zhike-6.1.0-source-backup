'use strict';
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { createWsCaptureSidecar } = require('./helpers/ws-capture-sidecar-fixture.cjs');

async function seed(fixture) {
  const state = (await fixture.request('/api/state')).body;
  state.customers = [
    { id: 'life-a', name: '生命周期甲', phone: '9876543210', source: 'WhatsApp', phase: '新客户', qualification: '待评估', registered: '2026-01-02', firstDiscoveredAt: '2026-01-01T01:00:00Z', firstDiscoveryEventId: 'event-a', statusHistory: [{ id: 'event-a', date: '2026-01-03', to: '在群' }] },
    { id: 'life-b', name: '生命周期乙', phone: '9876543211', registered: '2026-01-02' },
  ];
  state.followups = Array.from({ length: 24 }, (_, i) => ({ id: `follow-${String(i).padStart(2, '0')}`, customerId: 'life-a', date: '2026-06-01', status: '已完成', note: 'PRIVATE_FOLLOWUP_BODY' }));
  state.followups.push({ id: 'phone-only', phone: '+91 98765 43210', date: '2026-06-02', note: 'PRIVATE_LEGACY_BODY' });
  state.followups.push({ id: 'explicit-b', customerId: 'life-b', phone: '9876543210', date: '2026-06-02' });
  state.tickets = [{ id: 'ticket-intent', customerId: 'life-a', date: '2026-06-03', status: '有意向', product: 'PRIVATE_PRODUCT' }];
  state.deposits = [{ id: 'deposit-confirmed', customerId: 'life-a', date: '2026-06-04', status: '已确认', amount: 1234 }];
  state.registrations = [{ id: 'registration-unknown', customerId: 'life-a', date: 'not-a-date', status: '待确认' }];
  state.settings ||= {}; state.settings.operatingTasks = [{ id: 'task', customerId: 'life-a', createdAt: '2026-06-05T00:00:00Z', dueDate: '2026-12-01', status: 'pending' }];
  const version = (await fixture.request('/api/state/version')).body.version;
  const saved = await fixture.request('/api/state', { method: 'POST', body: state, headers: { 'x-state-version': version } });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  const db = new DatabaseSync(fixture.databasePath);
  db.exec('PRAGMA foreign_keys=OFF'); // only this synthetic fixture's imported historical rows
  const now = '2026-01-03T00:00:00Z';
  db.prepare(`INSERT INTO ws_group_membership_events(id,account_id,profile_id,target_id,group_jid,member_jid,customer_id,event_type,event_at,observed_at,idempotency_key,status,created_at,updated_at)
    VALUES('event-a','default','profile','target','1203987@g.us','919876543210@c.us','life-a','joined','',?,'life-event','applied',?,?)`).run(now, now, now);
  for (const [id, external, data, customer] of [['direct', '919876543210@c.us', '{}', 'life-a'], ['group', '1203987@g.us', '{"conversationType":"direct"}', 'life-a'], ['broadcast', 'status@broadcast', '{"conversationType":"direct"}', 'life-a'], ['other', '919876543211@c.us', '{}', 'life-b']]) {
    db.prepare('INSERT INTO ws_conversations(id,account_id,external_id,customer_id,data_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?)').run(id, 'default', external, customer, data, now, now);
    db.prepare("INSERT INTO ws_messages(id,account_id,conversation_id,external_id,direction,original_text,created_at,updated_at) VALUES(?,?,?,?,'receive',?,?,?)").run('message-' + id, 'default', id, 'm-' + id, 'PRIVATE_MESSAGE_BODY', '2026-02-01T00:00:00Z', now);
  }
  db.prepare("INSERT INTO ws_messages(id,account_id,conversation_id,external_id,direction,original_text,data_json,created_at,updated_at) VALUES(?,?,?,?,'receive',?,?,?,?)")
    .run('preview', 'default', 'direct', 'preview', 'PRIVATE_LIST_PREVIEW', '{"source":"ws-list-preview","previewOnly":true}', '2020-01-01T00:00:00Z', now);
  db.prepare(`INSERT INTO ai_crm_suggestions(id,customer_id,field_name,candidate_value_json,source_evidence,verification_status,reviewed_at,applied_at,idempotency_key,created_at,updated_at)
    VALUES('suggestion','life-a','age','"PRIVATE_VALUE"','PRIVATE_AI_QUOTE','applied',?,?,'life-suggestion',?,?)`).run('2026-03-02T00:00:00Z', '2026-03-03T00:00:00Z', '2026-03-01T00:00:00Z', now);
  db.prepare(`INSERT INTO customer_governance_actions(id,customer_id,action,source,before_json,after_json,created_at) VALUES('cleanup','life-a','update','chat-retention','{"note":"PRIVATE_BEFORE"}','{}',?)`).run('2026-04-01T00:00:00Z');
  db.prepare(`INSERT INTO hot_chat_events(id,profile_id,customer_id,event_type,payload_json,created_at) VALUES('hot','profile','life-a','fact_confirmed','{"body":"PRIVATE_HOT_BODY"}',?)`).run('2026-03-04T00:00:00Z');
  db.prepare(`INSERT INTO ai_customer_field_evidence(id,customer_id,field_name,value_json,source_text,created_at,updated_at) VALUES('evidence','life-a','age','"PRIVATE_VALUE"','PRIVATE_EVIDENCE',?,?)`).run(now, now);
  return { state, db };
}

async function run() {
  const fixture = await createWsCaptureSidecar(); let db;
  try {
    ({ db } = await seed(fixture));
    const path = '/api/data-governance/customers/life-a/timeline';
    const versionBefore = (await fixture.request('/api/state/version')).body.version;
    const dataVersionBefore = db.prepare('PRAGMA data_version').get().data_version;
    const first = await fixture.request(path + '?limit=7');
    assert.equal(first.status, 200); assert.equal(first.body.events.length, 7); assert.ok(first.body.nextCursor);
    const events = [...first.body.events]; let cursor = first.body.nextCursor;
    while (cursor) { const page = await fixture.request(path + '?limit=7&cursor=' + cursor); assert.equal(page.status, 200); events.push(...page.body.events); cursor = page.body.nextCursor; }
    assert.equal(events.length, first.body.total); assert.equal(new Set(events.map(row => row.id)).size, events.length);
    assert.equal((await fixture.request('/api/state/version')).body.version, versionBefore, 'timeline does not mutate CRM state');
    assert.equal(db.prepare('PRAGMA data_version').get().data_version, dataVersionBefore, 'readonly pages make no SQLite writes');
    assert.equal(events.filter(row => row.kind === 'membership').length, 1); assert.equal(events.filter(row => row.kind === 'legacy-membership').length, 0);
    const retained = events.filter(row => row.kind === 'first-private-record');
    assert.equal(retained.length, 1); assert.equal(retained[0].related.recordId, 'message-direct'); assert.equal(retained[0].at, '2026-02-01T00:00:00.000Z');
    assert.equal(events.find(row => row.related.recordId === 'event-a').timeBasis, 'observed-at');
    assert.equal(events.find(row => row.related.recordId === 'phone-only').identity, 'unique-legacy-phone');
    assert.ok(!events.some(row => row.related.recordId === 'explicit-b'));
    assert.equal(events.find(row => row.related.recordId === 'registration-unknown').precision, 'unknown');
    assert.equal(events.find(row => row.related.recordId === 'ticket-intent').status, '有意向');
    assert.equal(events.find(row => row.related.recordId === 'task').at, '2026-06-05T00:00:00.000Z');
    assert.ok(events.some(row => row.title === '人工清理聊天原文'));
    for (const kind of ['discovered', 'registered', 'ai-candidate', 'ai-review', 'ai-applied', 'profile', 'field-evidence']) assert.ok(events.some(row => row.kind === kind), kind);
    assert.ok(!JSON.stringify(events).includes('PRIVATE_')); assert.ok(!JSON.stringify(events).includes('1234'));
    assert.equal((await fixture.request('/api/data-governance/customers/life-b/timeline?cursor=' + first.body.nextCursor)).status, 400);
    for (const query of ['?limit=0', '?limit=101', '?limit=1.5', '?cursor=oops']) assert.equal((await fixture.request(path + query)).status, 400);
    assert.equal((await fixture.request('/api/data-governance/customers/missing/timeline')).status, 404);
    assert.equal((await fetch(fixture.origin + path)).status, 401);
    db.prepare("INSERT INTO crm_identity_conflicts(id,canonical_phone,customer_ids_json,created_at,updated_at) VALUES('conflict','','[\"life-a\"]','2026-01-01','2026-01-01')").run();
    const conflict = await fixture.request(path + '?limit=100');
    assert.equal(conflict.body.unresolvedLegacyRecords, 1); assert.ok(!conflict.body.events.some(row => row.related.recordId === 'phone-only'));
    assert.equal((await fixture.request(path + '?cursor=' + first.body.nextCursor)).status, 409);
    assert.ok(conflict.body.events.some(row => row.related.recordId === 'follow-00'), 'explicit binding is retained during phone conflict');
    db.prepare("UPDATE crm_identity_conflicts SET status='resolved' WHERE id='conflict'").run();
    assert.equal((await fixture.request(path + '?limit=100')).body.unresolvedLegacyRecords, 0);
    const state = (await fixture.request('/api/state')).body;
    state.customers.push({ id: 'recycled', phone: '9876543210', deleted: true });
    const version = (await fixture.request('/api/state/version')).body.version;
    assert.equal((await fixture.request('/api/state', { method: 'POST', body: state, headers: { 'x-state-version': version } })).status, 200);
    assert.equal((await fixture.request(path + '?limit=100')).body.unresolvedLegacyRecords, 1, 'recycled identity prevents ambiguous legacy attachment');
    db.prepare(`INSERT INTO customer_merges(id,survivor_id,duplicate_id,canonical_phone,reason,status,changes_json,created_at,undone_at)
      VALUES('lifecycle-merge','life-a','recycled','9876543210','PRIVATE_MERGE_REASON','undone','{"profile":"PRIVATE_MERGE_BODY"}','2026-06-06T00:00:00Z','2026-06-07T00:00:00Z')`).run();
    const merged = (await fixture.request(path + '?limit=100')).body.events.filter(row => row.related.recordId === 'lifecycle-merge');
    assert.deepEqual(merged.map(row => row.kind), ['merge-undo', 'merge']);
    assert.ok(merged.every(row => row.related.duplicateId === 'recycled'));
    assert.ok(!JSON.stringify(merged).includes('PRIVATE_MERGE_'));
    db.prepare("UPDATE ws_messages SET original_text='',translated_text='',data_json=? WHERE id='message-direct'").run('{"source":"retention-cleared","retentionClearedAt":"2026-07-01T00:00:00.000Z"}');
    const cleared = (await fixture.request(path + '?limit=100')).body.events.find(row => row.related.recordId === 'message-direct');
    assert.equal(cleared.title, '私聊消息索引（正文已清理）');
    assert.equal(cleared.status, 'content-cleared');
    assert.notEqual(cleared.status, 'retained', 'identity tombstone must not imply original content is retained');
    console.log('customer lifecycle API: real SQLite sources, metadata-only output, strict identity, honest time and stable pagination passed');
  } finally { db?.close(); await fixture.close(); }
}
module.exports = { seed };
if (require.main === module) run().catch(error => { console.error(error); process.exitCode = 1; });
