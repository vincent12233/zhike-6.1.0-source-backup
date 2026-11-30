'use strict';
const assert = require('node:assert/strict');
const { createCustomerMerge } = require('../../resources/app/modules/customer-merge.cjs');
const { normalizePhone } = require('../../resources/app/modules/ws-crm-sync-core.js');

function createFixtureMergeService(db) {
  const time = '2026-11-27T09:00:00.000Z';
  const readStateEnvelope = () => {
    const row = db.prepare('SELECT json,revision FROM app_state WHERE id=1').get();
    return { state: row ? JSON.parse(row.json) : { customers: [], settings: {} }, version: String(row?.revision ?? 0) };
  };
  const writeState = state => {
    const version = Number(readStateEnvelope().version) + 1;
    db.prepare('INSERT INTO app_state(id,json,revision,updated_at) VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json,revision=excluded.revision,updated_at=excluded.updated_at')
      .run(JSON.stringify(state), version, time);
    const upsert = db.prepare(`INSERT INTO customers(id,phone_normalized,name,source,assistant,status,stage,deleted,data_json)
      VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET phone_normalized=excluded.phone_normalized,name=excluded.name,
      source=excluded.source,assistant=excluded.assistant,status=excluded.status,stage=excluded.stage,deleted=excluded.deleted,data_json=excluded.data_json`);
    for (const row of state.customers) upsert.run(row.id, normalizePhone(row.phone || row.rawPhone || ''), row.name || '', row.source || '',
      row.assistant || '', row.status || '', row.phase || '', row.deleted ? 1 : 0, JSON.stringify(row));
  };
  return { readStateEnvelope, writeState, service: createCustomerMerge({ db, readStateEnvelope, writeState, normalizePhone }) };
}

// Uses the production merge transaction to generate real before/after history,
// an AI invalidation row and local preview records in a disposable database.
function seedDeviceMergeLedger(db) {
  const time = '2026-11-27T09:00:00.000Z';
  const { readStateEnvelope, writeState, service } = createFixtureMergeService(db);
  const state = readStateEnvelope().state;
  state.customers.push({ id: 'merge-survivor', phone: '15558889999', name: 'Synthetic survivor', note: 'Handwritten survivor note', deleted: false },
    { id: 'merge-source', phone: '15558889999', name: 'Synthetic historical customer', note: 'Complete original historical note', deleted: true });
  (state.tickets ||= []).push({ id: 'merge-ticket', customerId: 'merge-source', note: 'Separate handwritten trade evidence' });
  state.settings ||= {};
  writeState(state);
  db.prepare(`INSERT INTO ws_conversations(id,account_id,external_id,customer_id,created_at,updated_at)
    VALUES('merge-conversation','default','15558889999@s.whatsapp.net','merge-source',?,?)`).run(time, time);
  db.prepare(`INSERT INTO ai_jobs(id,account_id,conversation_id,idempotency_key,payload_json,customer_id,status,next_attempt_at,
    lease_token,worker_owner_id,fencing_token,created_at,updated_at)
    VALUES('merge-job','default','merge-conversation','merge-job-key',?,'merge-source','running',?,'synthetic-private-merge-lease','synthetic-worker',12,?,?)`)
    .run(JSON.stringify({ customerId: 'merge-source', sourceFingerprint: 'original-private-scope' }), time, time, time);
  const preview = service.preview('merge', { survivorId: 'merge-survivor', duplicateId: 'merge-source', reason: 'Synthetic same-phone correction' }, readStateEnvelope().version);
  assert.deepEqual(preview.preview.blockers, []);
  const committed = service.commit('merge', { previewToken: preview.previewToken, confirm: true }, preview.version);
  const pendingUndo = service.preview('undo', { mergeId: committed.mergeId, reason: 'Synthetic undo preview remains local' }, committed.revision);
  db.prepare("INSERT INTO ws_group_exclusion_audit(id,phone,action,actor,created_at) VALUES('exclusion-add','15557778888','add','synthetic-operator',?),('exclusion-remove','15557778888','remove','synthetic-operator',?)")
    .run(time, time);
  return { mergeId: committed.mergeId, pendingUndoToken: pendingUndo.previewToken, readStateEnvelope, service };
}

module.exports = { seedDeviceMergeLedger, createFixtureMergeService };
