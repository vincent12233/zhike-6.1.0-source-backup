'use strict';

const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { copyFileSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { runMigrations } = require('../resources/app/migration-runner.cjs');
const { unpackDevicePackage } = require('../resources/app/device-migration-package.cjs');
const {
  exportDeviceMigrationSnapshot, validateDeviceMigrationSnapshot,
  projectDeviceMigrationPackageV1, writeDeviceMigrationPackageV1,
  upgradeDeviceMigrationSnapshot,
} = require('../resources/app/device-migration-snapshot.cjs');
const { seedDeviceMergeLedger } = require('./helpers/device-merge-ledger-fixture.cjs');

const migrations = join(__dirname, '../resources/app/migrations');
const manifest = require('../resources/app/migrations/manifest.json');
const time = '2026-11-18T00:00:00.000Z';
const mediaId = 'wsm-fixture-123456789a';
const evidence = Buffer.from('synthetic attachment');
const digest = createHash('sha256').update(evidence).digest('hex');

function fixture(t, schemaVersion = manifest.supportedSchemaVersion) {
  const root = mkdtempSync(join(tmpdir(), 'zhike-device-snapshot-'));
  const databasePath = join(root, 'workspace.sqlite');
  const db = new DatabaseSync(databasePath);
  t.after(() => {
    db.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  });
  let migrationDir = migrations;
  if (schemaVersion !== manifest.supportedSchemaVersion) {
    migrationDir = join(root, 'migrations');
    mkdirSync(migrationDir);
    const entries = manifest.migrations.filter(entry => entry.version <= schemaVersion);
    for (const entry of entries) copyFileSync(join(migrations, entry.file), join(migrationDir, entry.file));
    writeFileSync(join(migrationDir, 'manifest.json'),
      JSON.stringify({ ...manifest, supportedSchemaVersion: schemaVersion, migrations: entries }));
  }
  runMigrations({ db, dbPath: databasePath, migrationDir, backupDir: join(root, 'backups'),
    lockPath: join(root, 'migration.lock') });
  return { root, databasePath, db };
}

function insert(db, table, fields) {
  const columns = Object.keys(fields);
  db.prepare('INSERT INTO ' + table + '(' + columns.join(',') + ') VALUES(' +
    columns.map(() => '?').join(',') + ')').run(...Object.values(fields));
}

function populate({ root, db }) {
  const dates = { created_at: time, updated_at: time };
  const customer = { id: 'customer-1', name: 'Fixture Customer', phone: '15550001001', phase: '跟进', deleted: false };
  const crm = {
    schemaVersion: 4, customers: [customer], tickets: [{ id: 'ticket-1', customerId: customer.id }],
    channelAliases: { old: 'new' }, qualityDecisions: { 'decision-1': 'approved' },
    settings: { workspaceName: 'Synthetic migration fixture', profileAvatar: 'excluded-avatar' },
  };
  insert(db, 'app_state', { id: 1, json: JSON.stringify(crm), updated_at: time, revision: 8 });
  insert(db, 'state_snapshots', { id: 1, created_at: time, reason: 'synthetic baseline', json: JSON.stringify(crm) });
  insert(db, 'customers', { id: customer.id, phone_normalized: customer.phone, name: customer.name,
    stage: customer.phase, data_json: JSON.stringify(customer) });
  insert(db, 'crm_identity_conflicts', { id: 'conflict-1', canonical_phone: customer.phone,
    customer_ids_json: JSON.stringify([customer.id]), ...dates });
  insert(db, 'ws_accounts', { id: 'native-b', display_name: 'Fixture B', origin: 'file:///C:/private',
    partition_key: 'private-partition', ...dates });
  insert(db, 'ws_account_settings', { account_id: 'native-b', settings_json: JSON.stringify({
    retention: 7, arbitrary: { 'aＰＩ-key': 'remove-key', cookie: 'remove-cookie', maxTokens: 300 },
    nested: JSON.stringify({ refreshToken: 'remove-token', setting: 'portable' }),
  }), ...dates });
  insert(db, 'ws_conversations', { id: 'conversation-1', account_id: 'native-b', external_id: 'fixture-chat',
    title: 'Fixture B chat', customer_id: customer.id, ...dates });
  insert(db, 'ws_conversations', { id: 'old-chat', account_id: 'default', external_id: 'fixture-chat',
    title: 'Fixture A chat', ...dates });
  insert(db, 'ws_messages', { id: 'message-1', account_id: 'native-b', conversation_id: 'conversation-1',
    external_id: 'fixture-message', direction: 'receive', original_text: 'synthetic business message', ...dates });
  insert(db, 'ws_media_assets', { id: mediaId, account_id: 'native-b', conversation_id: 'conversation-1',
    message_id: 'message-1', file_name: 'fixture.txt', size_bytes: evidence.length, sha256: digest,
    storage_path: 'ws-media\\native-b\\' + mediaId, ...dates });
  insert(db, 'ws_media_assets', { id: 'missing-media', account_id: 'native-b', conversation_id: 'conversation-1',
    status: 'unavailable', unavailable_reason: 'not captured', ...dates });
  mkdirSync(join(root, 'ws-media', 'native-b'), { recursive: true });
  writeFileSync(join(root, 'ws-media', 'native-b', mediaId), evidence);
  insert(db, 'ws_send_audit', { id: 'audit-1', account_id: 'native-b', conversation_id: 'conversation-1',
    idempotency_key: 'save-idempotency', status: 'sending', payload_kind: 'media', attachment_ids_json: JSON.stringify([mediaId]),
    native_result_json: JSON.stringify({ sendAttempt: { id: 'attempt-unknown', phase: 'prepared',
      deliveryState: 'unknown', safeToRetry: false, observedUnknown: false, createdAt: time, updatedAt: time } }), ...dates });
  insert(db, 'ws_send_attachments', { id: 'attachment-audit-1', account_id: 'native-b', send_audit_id: 'audit-1',
    media_id: mediaId, data_json: JSON.stringify({ sendAttempt: { id: 'attempt-unknown',
      deliveryState: 'unknown', phase: 'prepared' } }), ...dates });
  insert(db, 'hot_chat_profiles', { id: 'hot-1', customer_id: customer.id, account_id: 'native-b',
    conversation_id: 'conversation-1', manual_locked: 1, ...dates });
  insert(db, 'hot_chat_profile_fields', { id: 'field-1', profile_id: 'hot-1', field_key: 'topic',
    value_json: '"fixture topic"', manual_locked: 1, ...dates });
  insert(db, 'hot_chat_events', { id: 'hot-event-1', profile_id: 'hot-1', account_id: 'native-b',
    event_type: 'update', source: 'fixture', idempotency_key: 'event-key', created_at: time });
  insert(db, 'hot_chat_sync_outbox', { id: 'outbox-1', profile_id: 'hot-1', account_id: 'native-b',
    event_id: 'hot-event-1', operation: 'sync', ...dates });
  insert(db, 'ws_group_monitor_profiles', { id: 'monitor-1', account_id: 'native-b', slot_key: 'fixture', ...dates });
  insert(db, 'ws_group_monitor_targets', { id: 'target-1', profile_id: 'monitor-1', account_id: 'native-b',
    group_jid: 'fixture-group@g.us', ...dates });
  insert(db, 'ws_group_membership_events', { id: 'join-1', profile_id: 'monitor-1', account_id: 'native-b',
    target_id: 'target-1', group_jid: 'fixture-group@g.us', member_jid: '15550001001@s.whatsapp.net',
    customer_id: customer.id, event_type: 'joined', observed_at: time, idempotency_key: 'join-key',
    correlation_id: 'fixture-correlation', ...dates });
  insert(db, 'customer_group_memberships', { id: 'membership-1', account_id: 'native-b',
    group_jid: 'fixture-group@g.us', member_jid: '15550001001@s.whatsapp.net', customer_id: customer.id,
    last_event_id: 'join-1', manual_locked: 1, ...dates });
  insert(db, 'ws_group_members', { id: 'group-member-1', account_id: 'native-b', group_jid: 'fixture-group@g.us',
    member_jid: '15550001001@s.whatsapp.net', manual_locked: 1, ...dates });
  insert(db, 'ws_group_messages', { id: 'group-message-1', account_id: 'native-b', group_jid: 'fixture-group@g.us',
    message_id: 'group-platform-message', ...dates });
  insert(db, 'ws_group_read_evidence', { id: 'read-1', account_id: 'native-b', group_jid: 'fixture-group@g.us',
    message_id: 'group-platform-message', status: 'unknown', observed_at: time, ...dates });
  insert(db, 'ws_group_audit', { id: 'group-audit-1', account_id: 'native-b', group_jid: 'fixture-group@g.us',
    action: 'inspect', created_at: time });
  insert(db, 'ai_jobs', { id: 'job-1', account_id: 'native-b', conversation_id: 'conversation-1',
    idempotency_key: 'job-key', status: 'running', next_attempt_at: time, lease_token: 'lease-secret',
    fencing_token: 4, worker_owner_id: 'machine-worker', correlation_id: 'fixture-correlation', ...dates });
  insert(db, 'ai_job_evidence', { id: 'job-evidence-1', account_id: 'native-b', job_id: 'job-1',
    quote: 'portable fixture evidence', correlation_id: 'fixture-correlation', created_at: time });
  insert(db, 'ai_crm_suggestions', { id: 'suggestion-1', account_id: 'native-b', job_id: 'job-1',
    idempotency_key: 'suggestion-key', customer_id: customer.id, field_name: 'note',
    verification_status: 'rejected', correlation_id: 'fixture-correlation', ...dates });
  insert(db, 'ai_task_audit', { id: 'job-audit-1', account_id: 'native-b', job_id: 'job-1',
    action: 'claim', correlation_id: 'fixture-correlation', created_at: time });
}

test('projects all reviewed tables from the current schema without machine columns or modifying the source', t => {
  const fx = fixture(t);
  populate(fx);
  fx.db.prepare("UPDATE ws_accounts SET purpose='group-monitor' WHERE id='native-b'").run();
  insert(fx.db, 'ws_group_exclusions', { phone: '9555000102', name: 'Synthetic admin', note: 'Team phone', created_at: time });
  const before = readFileSync(fx.databasePath);
  const snapshot = exportDeviceMigrationSnapshot(fx.databasePath);
  const originalTables = fx.db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'").all()
    .map(row => row.name).filter(name => name !== 'schema_migrations').sort();
  const omittedRuntime = ['customer_merge_previews', 'ws_capture_authorities', 'ws_capture_epoch', 'ws_capture_receipts', 'ws_capture_retired_sessions', 'ws_capture_scans', 'ws_group_index'];
  assert.deepEqual(originalTables.filter(name => !Object.hasOwn(snapshot.tables, name)), omittedRuntime);
  const businessTables = originalTables.filter(name => !omittedRuntime.includes(name));
  assert.deepEqual(Object.keys(snapshot.tables).sort(), businessTables);
  assert.equal(snapshot.schemaVersion, 31);
  assert.equal(businessTables.length, 46);
  assert.equal(snapshot.coverage.status, 'partial');
  assert.equal(snapshot.coverage.nestedFieldsWithheld, 5);
  assert.equal(snapshot.coverage.mediaBytes, 'not-in-snapshot');
  const { tables } = snapshot;
  assert.equal(tables.ws_accounts.find(row => row.id === 'native-b').purpose, 'group-monitor');
  assert.deepEqual(tables.ws_group_exclusions, [{ phone: '9555000102', name: 'Synthetic admin', note: 'Team phone', created_at: time }]);
  assert.throws(() => projectDeviceMigrationPackageV1(snapshot), { code: 'SNAPSHOT_FORMAT' });
  assert.equal(tables.app_state[0].revision, 8);
  assert.equal(tables.app_state[0].json.channelAliases.old, 'new');
  assert.equal(tables.app_state[0].json.qualityDecisions['decision-1'], 'approved');
  assert.equal(tables.crm_identity_conflicts[0].canonical_phone, '15550001001');
  assert.equal(tables.hot_chat_profile_fields[0].manual_locked, 1);
  assert.equal(tables.hot_chat_sync_outbox[0].event_id, 'hot-event-1');
  assert.equal(tables.customer_group_memberships[0].last_event_id, 'join-1');
  assert.equal(tables.ws_group_membership_events[0].correlation_id, 'fixture-correlation');
  assert.equal(tables.ws_group_members[0].manual_locked, 1);
  assert.equal(tables.ws_group_read_evidence[0].status, 'unknown');
  assert.equal(tables.ws_group_audit[0].action, 'inspect');
  assert.equal(tables.ai_jobs[0].status, 'running');
  for (const table of ['ai_job_evidence', 'ai_crm_suggestions', 'ai_task_audit']) {
    assert.equal(tables[table][0].correlation_id, 'fixture-correlation');
  }
  assert.equal(tables.ai_crm_suggestions[0].verification_status, 'rejected');
  assert.equal(tables.ws_send_audit[0].native_result_json.sendAttempt.safeToRetry, false);
  assert.equal(tables.ws_send_attachments[0].data_json.sendAttempt.deliveryState, 'unknown');
  const encoded = JSON.stringify(snapshot);
  assert.doesNotMatch(encoded, /private-partition|file:\/\/\/C:|lease-secret|machine-worker|excluded-avatar|remove-(?:key|cookie|token)|ws-media/);
  assert.equal(tables.ws_account_settings.find(row => row.account_id === 'native-b').settings_json.arbitrary.maxTokens, 300);
  assert.doesNotThrow(() => validateDeviceMigrationSnapshot(JSON.parse(encoded)));
  assert.deepEqual(readFileSync(fx.databasePath), before);
});

test('a concurrent WAL write cannot mix workspace and WS generations', t => {
  const fx = fixture(t);
  populate(fx);
  fx.db.exec('PRAGMA journal_mode=WAL');
  const original = DatabaseSync.prototype.prepare;
  let wrote = false;
  DatabaseSync.prototype.prepare = function (sql) {
    if (this !== fx.db && sql.includes(' FROM "ws_accounts" ') && !wrote) {
      wrote = true;
      fx.db.exec(`BEGIN IMMEDIATE;
        UPDATE app_state SET revision=9 WHERE id=1;
        UPDATE ws_accounts SET display_name='Fixture generation 9' WHERE id='native-b';
        COMMIT;`);
    }
    return original.call(this, sql);
  };
  let old;
  try {
    old = exportDeviceMigrationSnapshot(fx.databasePath);
  } finally {
    DatabaseSync.prototype.prepare = original;
  }
  assert.equal(wrote, true);
  assert.equal(old.tables.app_state[0].revision, 8);
  assert.equal(old.tables.ws_accounts.find(row => row.id === 'native-b').display_name, 'Fixture B');
  const next = exportDeviceMigrationSnapshot(fx.databasePath);
  assert.equal(next.tables.app_state[0].revision, 9);
  assert.equal(next.tables.ws_accounts.find(row => row.id === 'native-b').display_name, 'Fixture generation 9');
});

test('validator rejects forged coverage, unexpected fields, broken scope and unsafe send state', t => {
  const fx = fixture(t);
  populate(fx);
  const baseline = exportDeviceMigrationSnapshot(fx.databasePath);
  for (const [code, mutate] of [
    ['SNAPSHOT_COVERAGE', s => { s.coverage.status = 'complete'; }],
    ['SNAPSHOT_COVERAGE', s => { s.coverage.tableRows.ws_send_audit = 0; }],
    ['SNAPSHOT_FORMAT', s => { delete s.tables.ws_group_members; }],
    ['SNAPSHOT_FORMAT', s => { s.tables.ai_jobs[0].lease_token = 'injected'; }],
    ['SNAPSHOT_FORMAT', s => { s.tables.ws_group_members.push(s.tables.ws_group_members[0]); }],
    ['SNAPSHOT_SCOPE', s => { s.tables.ws_group_members[0].account_id = 'missing'; }],
    ['SNAPSHOT_RELATION', s => { s.tables.ws_send_attachments[0].account_id = 'default'; }],
    ['SNAPSHOT_RELATION', s => { s.tables.ws_send_attachments[0].media_id = 'missing-asset'; }],
    ['SNAPSHOT_RELATION', s => { s.tables.ws_messages[0].conversation_id = 'old-chat'; }],
    ['SNAPSHOT_RELATION', s => { s.tables.app_state[0].json.customers[0].name = 'mixed revision'; }],
    ['SNAPSHOT_SEND', s => { s.tables.ws_send_audit[0].native_result_json.sendAttempt.safeToRetry = true; }],
    ['SNAPSHOT_SEND', s => { delete s.tables.ws_send_audit[0].native_result_json.sendAttempt; }],
    ['SNAPSHOT_SEND', s => { s.tables.ws_send_audit[0].attachment_ids_json = ['attachment-audit-1']; }],
    ['SNAPSHOT_PRIVATE', s => { s.tables.ai_jobs[0].payload_json.cookie = 'opaque'; }],
    ['SNAPSHOT_PRIVATE', s => { s.tables.ws_messages[0].original_text = 'C:\\Users\\private\\fixture'; }],
    ['SNAPSHOT_PRIVATE', s => { s.tables.ws_messages[0].original_text = '/home/用户名/文件'; }],
    ['SNAPSHOT_PRIVATE', s => { s.tables.ws_messages[0].original_text = 'Authorization: Bearer opaque-key-string'; }],
    ['SNAPSHOT_PRIVATE', s => { s.tables.ws_messages[0].data_json.nested = '{"apiKey":"hidden"}'; }],
  ]) {
    const candidate = JSON.parse(JSON.stringify(baseline));
    mutate(candidate);
    assert.throws(() => validateDeviceMigrationSnapshot(candidate), { code });
  }
});

test('unknown schema, malformed JSON, real SQLite orphans and non-canonical media fail closed', t => {
  const fx = fixture(t);
  populate(fx);
  for (const version of [24, manifest.supportedSchemaVersion + 1]) {
    fx.db.exec('PRAGMA user_version=' + version);
    assert.throws(() => exportDeviceMigrationSnapshot(fx.databasePath), { code: 'SNAPSHOT_SCHEMA' });
  }
  fx.db.exec('PRAGMA user_version=' + manifest.supportedSchemaVersion + '; ALTER TABLE ws_accounts ADD COLUMN unknown_machine_field TEXT');
  assert.throws(() => exportDeviceMigrationSnapshot(fx.databasePath), { code: 'SNAPSHOT_SCHEMA' });
  fx.db.exec("ALTER TABLE ws_accounts DROP COLUMN unknown_machine_field; UPDATE ws_messages SET data_json='broken JSON'");
  assert.throws(() => exportDeviceMigrationSnapshot(fx.databasePath), { code: 'SNAPSHOT_FORMAT' });
  fx.db.exec("UPDATE ws_messages SET data_json='{}'");
  fx.db.prepare("UPDATE ws_media_assets SET storage_path=? WHERE status='ready'").run('C:\\private\\some-file');
  assert.throws(() => exportDeviceMigrationSnapshot(fx.databasePath), { code: 'SNAPSHOT_MEDIA' });
  fx.db.prepare("UPDATE ws_media_assets SET storage_path=? WHERE status='ready'").run('ws-media/native-b/' + mediaId);
  fx.db.exec("PRAGMA foreign_keys=OFF; UPDATE ws_messages SET conversation_id='missing'");
  assert.throws(() => exportDeviceMigrationSnapshot(fx.databasePath), { code: 'SNAPSHOT_RELATION' });
});

for (const schemaVersion of [28, 29, 30]) {
  test(`schema ${schemaVersion} requires verified local migration checksums before portable business export`, t => {
    const fx = fixture(t, schemaVersion);
    assert.equal(fx.db.prepare('PRAGMA user_version').get().user_version, schemaVersion);
    assert.equal(exportDeviceMigrationSnapshot(fx.databasePath).schemaVersion, 26);
    const update = fx.db.prepare('UPDATE schema_migrations SET checksum=? WHERE version=?');
    for (const entry of manifest.migrations.filter(entry => entry.version >= 27 && entry.version <= schemaVersion)) {
      assert.equal(update.run('0'.repeat(64), entry.version).changes, 1);
      assert.throws(() => exportDeviceMigrationSnapshot(fx.databasePath), { code: 'SNAPSHOT_SCHEMA' });
      update.run(entry.checksum, entry.version);
    }
    assert.equal(exportDeviceMigrationSnapshot(fx.databasePath).schemaVersion, 26);
  });
}

test('schema 031 carries real merge and exclusion history but omits local approval tokens', t => {
  const fx = fixture(t, 31);
  const seeded = seedDeviceMergeLedger(fx.db);
  const snapshot = exportDeviceMigrationSnapshot(fx.databasePath);
  assert.equal(snapshot.schemaVersion, 31);
  assert.equal(snapshot.tables.customer_merges[0].id, seeded.mergeId);
  assert.equal(snapshot.tables.customer_merge_job_invalidations[0].job_id, 'merge-job');
  assert.deepEqual(snapshot.tables.ws_group_exclusion_audit.map(row => row.action).sort(), ['add', 'remove']);
  assert.equal(snapshot.tables.customer_merges[0].changes_json.sqlChanges.some(row => row.table === 'ai_jobs' && row.reversible === false), true);
  assert.equal(snapshot.tables.app_state[0].json.tickets[0].customerId, 'merge-survivor');
  assert.match(JSON.stringify(snapshot), /Complete original historical note/);
  assert.doesNotMatch(JSON.stringify(snapshot.tables), /synthetic-private-merge-lease|token_hash|lease_token|fencing_token/);
  assert.equal(Object.hasOwn(snapshot.tables, 'customer_merge_previews'), false);
  assert.ok(snapshot.coverage.omittedDomains.includes('customer-merge-preview-tokens-and-local-approvals'));
  assert.ok(snapshot.coverage.nestedFieldsWithheld > 0);
  assert.throws(() => projectDeviceMigrationPackageV1(snapshot), { code: 'SNAPSHOT_FORMAT' }, 'v1 must not silently drop durable merge history');
  const broken = structuredClone(snapshot);
  broken.tables.customer_merge_job_invalidations[0].merge_id = 'missing-ledger';
  assert.throws(() => validateDeviceMigrationSnapshot(broken), { code: 'SNAPSHOT_RELATION' });
  const entry = manifest.migrations.find(row => row.version === 31);
  fx.db.prepare('UPDATE schema_migrations SET checksum=? WHERE version=31').run('0'.repeat(64));
  assert.throws(() => exportDeviceMigrationSnapshot(fx.databasePath), { code: 'SNAPSHOT_SCHEMA' });
  fx.db.prepare('UPDATE schema_migrations SET checksum=? WHERE version=31').run(entry.checksum);
  fx.db.exec('ALTER TABLE customer_merge_previews ADD COLUMN unexpected_authority TEXT');
  assert.throws(() => exportDeviceMigrationSnapshot(fx.databasePath), { code: 'SNAPSHOT_SCHEMA' }, 'omitted local token table still has a reviewed schema');
});

for (const schemaVersion of [25, 26]) {
  test(`portable ${schemaVersion} upgrades to 031 with empty new ledgers and preserved existing business rows`, t => {
    const fx = fixture(t, schemaVersion), original = exportDeviceMigrationSnapshot(fx.databasePath);
    assert.equal(original.schemaVersion, schemaVersion);
    const upgraded = upgradeDeviceMigrationSnapshot(original);
    assert.equal(upgraded.schemaVersion, 31);
    for (const table of ['customer_merges', 'customer_merge_job_invalidations', 'ws_group_exclusion_audit']) assert.deepEqual(upgraded.tables[table], []);
    assert.equal(upgraded.tables.ws_accounts[0].purpose, 'ordinary');
    assert.deepEqual(upgraded.tables.app_state, original.tables.app_state);
    assert.deepEqual(upgradeDeviceMigrationSnapshot(upgraded), upgraded);
  });
}

test('schema 030 preserves populated schema 029 group proof and accepts only the new exact enum', t => {
  const fx = fixture(t, 29);
  const { db, databasePath, root } = fx;
  const checksum029 = '283b16dd62bf9f80c84087c261ff4612cdea0fee4806b5e09a0c6eeb6974c7d4';
  assert.equal(createHash('sha256').update(readFileSync(join(migrations, '029-ws-opened-group-evidence.sql'))).digest('hex'), checksum029);
  const ledger = () => db.prepare('SELECT version, checksum FROM schema_migrations ORDER BY version').all();
  const priorLedger = ledger();
  assert.equal(priorLedger.at(-1).checksum, checksum029);
  const oldJid = '12035552801@g.us', newJid = '12035552802@g.us';
  for (const [index, jid] of [oldJid, newJid].entries()) {
    insert(db, 'ws_group_catalog', { id:'fixture-group-' + index, account_id:'default', group_jid:jid,
      group_name:'Synthetic catalog', first_seen_at:time, last_seen_at:time, created_at:time, updated_at:time });
  }
  const row = { account_id:'default', group_jid:oldJid, verified_name:'Preserved group', operator_alias:'Preserved alias',
    aliases_json:'["Former name"]', first_verified_at:time, last_verified_at:time, scan_ordinal:7, name_scan_ordinal:6,
    evidence_source:'web-dom-opened-group', identity_evidence:'opened-pane-message-quorum-titled', adapter_version:1,
    coverage:'page-list-limit', completeness:'partial', anomaly:'title-conflict' };
  insert(db, 'ws_group_index', row);
  const current = { ...row, group_jid:newJid, verified_name:'', operator_alias:'', aliases_json:'[]', name_scan_ordinal:0,
    identity_evidence:'opened-pane-owned-header', anomaly:'' };
  assert.throws(() => insert(db, 'ws_group_index', current), /CHECK constraint failed/);
  const migrationDir030 = join(root, 'migrations-030');
  mkdirSync(migrationDir030);
  const entries030 = manifest.migrations.filter(entry => entry.version <= 30);
  for (const entry of entries030) copyFileSync(join(migrations, entry.file), join(migrationDir030, entry.file));
  writeFileSync(join(migrationDir030, 'manifest.json'), JSON.stringify({ ...manifest, supportedSchemaVersion:30, migrations:entries030 }));
  const migrate = () => runMigrations({ db, dbPath:databasePath, migrationDir:migrationDir030, backup:false, lockPath:join(root, 'migration.lock') });
  assert.deepEqual(migrate().applied.map(item => item.version), [30]);
  assert.deepEqual(ledger().slice(0, -1), priorLedger);
  assert.throws(() => insert(db, 'ws_group_index', { ...current, identity_evidence:'unreviewed' }), /CHECK constraint failed/);
  insert(db, 'ws_group_index', current);
  assert.deepEqual(migrate().applied, []);
  const reopened = new DatabaseSync(databasePath, { readOnly:true });
  try {
    assert.deepEqual(reopened.prepare('SELECT * FROM ws_group_index ORDER BY group_jid').all().map(item => ({ ...item })), [row, current]);
    assert.deepEqual(reopened.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { reopened.close(); }
  assert.equal(exportDeviceMigrationSnapshot(databasePath).schemaVersion, 26);
});

test('compatibility projection uses the authenticated v1 engine and preserves honest partial coverage', async t => {
  const fx = fixture(t);
  populate(fx);
  const snapshot = exportDeviceMigrationSnapshot(fx.databasePath);
  const projected = projectDeviceMigrationPackageV1(snapshot);
  assert.equal(projected.snapshot.crm.channelAliases, undefined);
  assert.equal(projected.snapshot.crm.qualityDecisions, undefined);
  assert.equal(projected.snapshot.wsAccounts.default.messages.length, 0);
  assert.equal(projected.snapshot.wsAccounts['native-b'].messages[0].originalText, 'synthetic business message');
  assert.equal(projected.snapshot.wsAccounts['native-b'].sendAudit[0].nativeResult.sendAttempt.deliveryState, 'unknown');
  const destination = join(fx.root, 'test.zkdevice');
  const password = 'temporary fixture package password';
  await writeDeviceMigrationPackageV1({ databasePath: fx.databasePath, destination, password });
  const unpacked = await unpackDevicePackage({ source: destination, password, stagingParent: fx.root });
  const decoded = JSON.parse(readFileSync(unpacked.snapshotPath, 'utf8'));
  assert.deepEqual(readFileSync(unpacked.media[0].path), evidence);
  assert.equal(unpacked.manifest.coverage.status, 'partial');
  assert.deepEqual(unpacked.manifest.coverage.media, { included: 1, missingReady: 0, otherIndexed: 1 });
  assert.equal(decoded.wsAccounts['native-b'].mediaAssets.some(row => row.status === 'unavailable'), true);
  assert.equal(decoded.wsAccounts['native-b'].sendAudit[0].nativeResult.sendAttempt.safeToRetry, false);

  writeFileSync(join(fx.root, 'ws-media', 'native-b', mediaId), Buffer.from('synthetic alter-file'));
  const failed = join(fx.root, 'invalid.zkdevice');
  await assert.rejects(() => writeDeviceMigrationPackageV1({ databasePath: fx.databasePath, destination: failed, password }),
    { code: 'DIGEST' });
  assert.throws(() => readFileSync(failed), { code: 'ENOENT' });
});

test('recognized legacy media-only audit references survive as scoped records', t => {
  const fx = fixture(t);
  populate(fx);
  insert(fx.db, 'ws_send_audit', { id: 'legacy-audit-1', account_id: 'native-b', conversation_id: 'conversation-1',
    status: 'sent', attachment_ids_json: JSON.stringify([mediaId]), created_at: time, updated_at: time });
  const snapshot = exportDeviceMigrationSnapshot(fx.databasePath);
  assert.deepEqual(snapshot.tables.ws_send_audit.find(row => row.id === 'legacy-audit-1').attachment_ids_json, [mediaId]);
  const candidate = structuredClone(snapshot);
  candidate.tables.ws_send_audit.find(row => row.id === 'legacy-audit-1').attachment_ids_json = ['absent-media'];
  assert.throws(() => validateDeviceMigrationSnapshot(candidate), { code: 'SNAPSHOT_SEND' });
});

test('disposable current-schema constraint probe can stage the reviewed rows and rolls back on a late natural-key conflict', t => {
  const source = fixture(t);
  populate(source);
  const snapshot = exportDeviceMigrationSnapshot(source.databasePath);
  const target = fixture(t);

  function probe(candidate) {
    validateDeviceMigrationSnapshot(candidate);
    target.db.exec('BEGIN IMMEDIATE; PRAGMA defer_foreign_keys=ON; DELETE FROM ws_accounts');
    try {
      for (const [table, rows] of Object.entries(candidate.tables)) {
        for (const row of rows) {
          const fields = Object.fromEntries(Object.entries(row).map(([key, value]) =>
            [key, key === 'json' || key.endsWith('_json') ? JSON.stringify(value) : value]));
          // This probe uses the target's own layout. It does not copy native
          // credentials, activate a queue or publish any staged files.
          if (table === 'ws_media_assets' && row.status === 'ready') fields.storage_path = 'ws-media/native-b/' + row.id;
          insert(target.db, table, fields);
        }
      }
      assert.deepEqual(target.db.prepare('PRAGMA foreign_key_check').all(), []);
      target.db.exec('COMMIT');
    } catch (error) {
      target.db.exec('ROLLBACK');
      throw error;
    }
  }

  const tampered = structuredClone(snapshot);
  tampered.tables.ws_send_audit.push({ ...tampered.tables.ws_send_audit[0], id: 'collision', attachment_ids_json: [] });
  tampered.coverage.tableRows.ws_send_audit++;
  assert.throws(() => probe(tampered), /UNIQUE constraint failed: ws_send_audit.account_id, ws_send_audit.idempotency_key/);
  assert.equal(target.db.prepare('SELECT COUNT(*) AS count FROM app_state').get().count, 0);
  assert.equal(target.db.prepare('SELECT COUNT(*) AS count FROM ws_accounts').get().count, 1);
  assert.equal(target.db.prepare('SELECT COUNT(*) AS count FROM ws_send_audit').get().count, 0);

  probe(snapshot);
  assert.deepEqual(target.db.prepare('PRAGMA integrity_check').all().map(row => row.integrity_check), ['ok']);
  const restored = exportDeviceMigrationSnapshot(target.databasePath);
  assert.deepEqual(restored.tables, snapshot.tables);
  assert.equal(target.db.prepare('SELECT lease_token,worker_owner_id,fencing_token FROM ai_jobs').get().lease_token, '');
  assert.equal(target.db.prepare('SELECT COUNT(*) AS count FROM schema_migrations').get().count, manifest.migrations.length);
});
