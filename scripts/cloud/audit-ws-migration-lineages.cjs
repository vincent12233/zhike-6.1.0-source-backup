'use strict';

// Isolated audit fixture. This command has no source database/path argument and
// only opens databases that it creates underneath its temporary directory.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { constants, DatabaseSync } = require('node:sqlite');
const { hashMigration, loadManifest, readIntegrity, runMigrations } = require('../../resources/app/migration-runner.cjs');
const { exportDeviceMigrationSnapshot } = require('../../resources/app/device-migration-snapshot.cjs');

const root = path.resolve(__dirname, '../..');
const migrationPath = 'resources/app/migrations';
const refs = {
  s4: '3ca491dbe16b2b698b5b24384b5ef308802f3c03',
  c: 'a0a3d6b4ab732971671ebc0c97a99162b260ea69',
  d: '10dcc20790bcfe55bcaddbca7e3eb52753236ec8',
};
const now = '2026-01-01T00:00:00.000Z';
const scope = 'audit-ordinary';
const otherOrdinary = 'audit-ordinary-other';
const monitor = 'audit-monitor';
const customer = { id: 'audit-customer', phone: '12025550101', name: 'Synthetic manual name' };

function git(...args) {
  return execFileSync('git', args, { cwd: root });
}

function extract(ref, destination) {
  fs.mkdirSync(destination);
  const names = git('ls-tree', '--name-only', `${ref}:${migrationPath}`).toString().trim().split('\n');
  for (const name of names) {
    assert.match(name, /^(?:\d{3}-[\w-]+\.sql|manifest\.json)$/);
    fs.writeFileSync(path.join(destination, name), git('show', `${ref}:${migrationPath}/${name}`));
  }
  return destination;
}

function database(dbPath, action, readOnly = false) {
  const db = new DatabaseSync(dbPath, { readOnly, enableForeignKeyConstraints: true, allowExtension: false });
  db.setAuthorizer(action => action === constants.SQLITE_ATTACH || action === constants.SQLITE_DETACH
    ? constants.SQLITE_DENY : constants.SQLITE_OK);
  try { return action(db); } finally { db.close(); }
}

function migration(db, dbPath, migrationDir) {
  return runMigrations({ db, dbPath, migrationDir, backup: false });
}

function put(db, table, row) {
  const keys = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`).run(...Object.values(row));
}

function seed(db, lineage) {
  for (const id of [scope, otherOrdinary, monitor]) put(db, 'ws_accounts', { id, display_name: id, created_at: now, updated_at: now });
  put(db, 'app_state', { id: 1, json: JSON.stringify({ customers: [customer] }), updated_at: now, revision: 3 });
  put(db, 'customers', { id: customer.id, phone_normalized: customer.phone, name: customer.name, data_json: JSON.stringify(customer) });
  for (const account of [scope, otherOrdinary]) {
    const id = `${account}-conversation`;
    put(db, 'ws_conversations', { id, account_id: account, external_id: '12025550101@s.whatsapp.net', customer_id: customer.id, created_at: now, updated_at: now });
    put(db, 'ws_messages', { id: `${account}-message`, account_id: account, conversation_id: id, external_id: 'provider-fixture', direction: 'receive', created_at: now, updated_at: now });
  }
  put(db, 'ws_collection_runs', { id: 'audit-run', account_id: scope, status: 'paused', checkpoint: 'audit-source-checkpoint', cursor: 'audit-original-cursor', created_at: now, updated_at: now });
  put(db, 'ws_group_monitor_profiles', { id: 'audit-monitor-profile', account_id: monitor, slot_key: 'audit-slot', created_at: now, updated_at: now });
  put(db, 'ws_group_monitor_targets', { id: 'audit-monitor-target', account_id: monitor, profile_id: 'audit-monitor-profile', group_jid: '123456789@g.us', created_at: now, updated_at: now });
  put(db, 'ws_group_monitor_checkpoints', { id: 'audit-group-checkpoint', profile_id: 'audit-monitor-profile', target_id: 'audit-monitor-target', cursor: 'audit-group-cursor', status: 'paused', updated_at: now });
  if (lineage === 'c') {
    put(db, 'ws_private_analysis_checkpoints', { account_id: scope, conversation_id: `${scope}-conversation`, last_message_id: `${scope}-message`, processed_count: 2, created_at: now, updated_at: now });
  } else {
    db.prepare("UPDATE ws_accounts SET workspace_mode='dedicated' WHERE id=?").run(monitor);
    put(db, 'ws_contact_exclusions', { id: 'audit-rule-phone', identity_value: customer.phone, identity_phone: customer.phone, identity_kind: 'phone', created_at: now, updated_at: now });
    put(db, 'ws_contact_exclusions', { id: 'audit-rule-opaque', identity_value: 'fixture@lid', identity_kind: 'opaque', enabled: 0, created_at: now, updated_at: now });
    put(db, 'ws_managed_groups', { id: 'audit-alias', channel: 'fixture', group_name: 'Synthetic group', group_alias: 'audit', alias_key: 'audit', created_at: now, updated_at: now });
  }
}

// Projection of the synthetic, confirmed mappings only. The fixture deliberately
// keeps definitions and permission state outside its selective fact transfer.
function collect(source, lineage) {
  const accounts = source.prepare('SELECT id, display_name, created_at, updated_at FROM ws_accounts WHERE id IN (?,?,?) ORDER BY id').all(scope, otherOrdinary, monitor);
  const common = Object.fromEntries(['app_state', 'customers', 'ws_conversations', 'ws_messages', 'ws_collection_runs',
    'ws_group_monitor_profiles', 'ws_group_monitor_targets', 'ws_group_monitor_checkpoints'].map(table => [table, source.prepare(`SELECT * FROM ${table}`).all()]));
  assert.deepEqual(JSON.parse(common.app_state[0].json).customers, [customer]);
  assert.equal(common.customers[0].id, customer.id);
  const plan = { ws_accounts: accounts.map(row => ({ ...row, purpose: row.id === monitor ? 'group-monitor' : 'ordinary', enabled: 0 })), ...common };

  if (lineage === 'c') {
    const checkpoint = source.prepare('SELECT * FROM ws_private_analysis_checkpoints').get();
    assert.equal(source.prepare(`SELECT id FROM ws_messages WHERE account_id=? AND conversation_id=? AND id=?`)
      .get(checkpoint.account_id, checkpoint.conversation_id, checkpoint.last_message_id)?.id, `${scope}-message`);
    return { plan, review: { privateAnalysis: checkpoint } };
  }

  const rules = source.prepare('SELECT * FROM ws_contact_exclusions ORDER BY id').all();
  plan.ws_group_exclusions = rules.filter(row => row.enabled === 1 && row.identity_kind === 'phone' && row.identity_value === row.identity_phone && /^\d{8,15}$/.test(row.identity_phone))
    .map(row => ({ phone: row.identity_phone, name: row.display_name, note: row.note, created_at: row.created_at }));
  assert.equal(plan.ws_group_exclusions.length, 1);
  return { plan, review: { rules, managedAlias: source.prepare('SELECT * FROM ws_managed_groups').get() } };
}

function replayPlan(db, plan) {
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const [table, rows] of Object.entries(plan)) for (const row of rows) {
      const key = table === 'ws_group_exclusions' ? 'phone' : 'id';
      const prior = db.prepare(`SELECT ${Object.keys(row).join(',')} FROM ${table} WHERE ${key}=?`).get(row[key]);
      if (prior) assert.deepEqual({ ...prior }, { ...row }, `Conflicting fixture row in ${table}`);
      else put(db, table, row);
    }
    assert.equal(readIntegrity(db).ok, true);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

function ledger(db) { return db.prepare('SELECT version, description, checksum FROM schema_migrations ORDER BY version').all(); }

function main() {
  assert.equal(process.argv.length, 2, 'The synthetic audit does not accept workspace or database paths.');
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'zhike-s5-lineage-audit-'));
  try {
    const directories = Object.fromEntries(Object.entries(refs).map(([name, ref]) => [name, extract(ref, path.join(temp, name))]));
    const widened = extract(refs.s4, path.join(temp, 'synthetic-expanded-s4'));
    const manifestPath = path.join(widened, 'manifest.json');
    const manifest = JSON.parse(fs.readFileSync(manifestPath));
    // Temporary no-op slots to prove that raising the ceiling cannot repair a
    // conflicting historical ledger. These files are never used by a release.
    for (let version = 28; version <= 35; version++) {
      const file = `0${version}-synthetic-audit.sql`;
      const sql = 'SELECT 1;\n';
      fs.writeFileSync(path.join(widened, file), sql);
      manifest.migrations.push({ version, file, checksum: hashMigration(sql), description: 'Synthetic audit probe' });
    }
    fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, supportedSchemaVersion: 35 }));
    const current = path.join(root, migrationPath);
    const currentVersion = loadManifest({ migrationDir: current }).supportedSchemaVersion;
    const checks = [];
    for (const lineage of ['c', 'd']) {
      const sourcePath = path.join(temp, `${lineage}-source.sqlite`);
      const targetPath = path.join(temp, `${lineage}-target.sqlite`);
      const version = loadManifest({ migrationDir: directories[lineage] }).supportedSchemaVersion;
      database(sourcePath, db => { migration(db, sourcePath, directories[lineage]); seed(db, lineage); });
      const before = fs.readFileSync(sourcePath);
      const currentRejection = version > currentVersion
        ? { code: 'SCHEMA_VERSION_UNSUPPORTED', currentVersion: version, supportedVersion: currentVersion }
        : { code: 'MIGRATION_CHECKSUM_MISMATCH', version: 26 };
      database(sourcePath, db => {
        assert.throws(() => migration(db, sourcePath, directories.s4), { code: 'SCHEMA_VERSION_UNSUPPORTED', currentVersion: version });
        assert.throws(() => migration(db, sourcePath, widened), { code: 'MIGRATION_CHECKSUM_MISMATCH', version: 26 });
        assert.throws(() => migration(db, sourcePath, current), currentRejection);
      });
      assert.throws(() => exportDeviceMigrationSnapshot(sourcePath), { code: 'SNAPSHOT_SCHEMA' });
      const staged = database(sourcePath, db => collect(db, lineage), true);
      const reviewPath = path.join(temp, `${lineage}-review.json`);
      fs.writeFileSync(reviewPath, JSON.stringify(staged.review));
      assert.deepEqual(JSON.parse(fs.readFileSync(reviewPath)), JSON.parse(JSON.stringify(staged.review)));
      database(targetPath, db => {
        migration(db, targetPath, directories.s4);
        const originalLedger = ledger(db);
        replayPlan(db, staged.plan);
        replayPlan(db, staged.plan);
        assert.deepEqual(ledger(db), originalLedger);
        assert.deepEqual(db.prepare('SELECT account_id, conversation_id, id FROM ws_messages ORDER BY account_id').all().map(row => [row.account_id, row.conversation_id, row.id]),
          [scope, otherOrdinary].map(account => [account, `${account}-conversation`, `${account}-message`]));
        assert.deepEqual(JSON.parse(db.prepare('SELECT json FROM app_state').get().json).customers, [customer]);
        assert.equal(db.prepare('SELECT COUNT(*) AS count FROM customers').get().count, 1);
        assert.equal(db.prepare('SELECT cursor FROM ws_collection_runs').get().cursor, 'audit-original-cursor');
        assert.equal(db.prepare('SELECT cursor FROM ws_group_monitor_checkpoints').get().cursor, 'audit-group-cursor');
        assert.equal(db.prepare('SELECT enabled FROM ws_group_monitor_targets').get().enabled, 0);
        assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ws_capture_authorities').get().count, 0);
        assert.equal(db.prepare('SELECT COUNT(*) AS count FROM ws_capture_receipts').get().count, 0);
        assert.throws(() => replayPlan(db, {
          ws_collection_runs: [{ ...staged.plan.ws_collection_runs[0], id: 'audit-rollback' }],
          customers: [{ id: customer.id, name: 'Conflicting edit' }],
        }), /Conflicting fixture row/);
        assert.equal(db.prepare("SELECT 1 FROM ws_collection_runs WHERE id='audit-rollback'").get(), undefined);
        assert.equal(db.prepare('SELECT name FROM customers WHERE id=?').get(customer.id).name, customer.name);
      });
      assert.deepEqual(fs.readFileSync(sourcePath), before);
      checks.push({ lineage, version, source: refs[lineage], s4Runner: 'SCHEMA_VERSION_UNSUPPORTED', currentRejection,
        widenedRunner: 'MIGRATION_CHECKSUM_MISMATCH:026', deviceExport: 'SNAPSHOT_SCHEMA',
        dryRun: { sourceUnchanged: true, targetLedgerUnchanged: true, preservedIdsAndCursors: true, replayed: true, copiedLiveAuthority: false } });
    }
    console.log(JSON.stringify({ baseline: refs.s4, currentVersion, syntheticOnly: true, checks }, null, 2));
  } finally { fs.rmSync(temp, { recursive: true, force: true }); }
}

main();
