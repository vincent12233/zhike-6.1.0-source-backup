'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { constants, DatabaseSync } = require('node:sqlite');
const { hashMigration, loadManifest, readIntegrity, runMigrations } = require('../../resources/app/migration-runner.cjs');

const migrationPath = 'resources/app/migrations';
const migrationName = /^\d{3}-[A-Za-z0-9-]+\.sql$/;

function git(args) {
  return execFileSync('git', args, { stdio: ['ignore', 'pipe', 'pipe'] });
}

function readRegistry(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    assert(entry.isFile() && (entry.name === 'manifest.json' || migrationName.test(entry.name)),
      `Unexpected migration directory entry: ${entry.name}.`);
  }
  const manifest = loadManifest({ migrationDir: directory });
  assert.equal(manifest.supportedSchemaVersion, manifest.migrations.at(-1).version,
    'The schema ceiling must identify the last registered migration.');
  for (const [index, entry] of manifest.migrations.entries()) {
    assert(migrationName.test(entry.file) && Number(entry.file.slice(0, 3)) === entry.version,
      `Migration ${entry.version} must start with its three-digit version.`);
    if (index > 0) {
      assert.equal(entry.version, manifest.migrations[index - 1].version + 1,
        'Versioned migrations after the original baseline must be consecutive.');
    }
  }
  return manifest;
}

function readRef(ref, directory) {
  const commit = git(['rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`]).toString('utf8').trim();
  const entries = git(['ls-tree', '-z', `${commit}:${migrationPath}`]).toString('utf8').split('\0').filter(Boolean);
  fs.mkdirSync(directory);
  for (const entry of entries) {
    const match = entry.match(/^100(?:644|755) blob ([0-9a-f]+)\t([^\t\n]+)$/);
    assert(match && (match[2] === 'manifest.json' || migrationName.test(match[2])),
      `Unexpected entry in migration tree at ${commit}.`);
    fs.writeFileSync(path.join(directory, match[2]), git(['cat-file', 'blob', match[1]]));
  }
  return { ref, commit, directory, manifest: readRegistry(directory) };
}

function currentCheckout() {
  const repository = git(['rev-parse', '--show-toplevel']).toString('utf8').trim();
  const commit = git(['rev-parse', '--verify', 'HEAD']).toString('utf8').trim();
  const directory = path.join(repository, migrationPath);
  return { ref: 'worktree', commit, directory, manifest: readRegistry(directory) };
}

function assertAppendOnly(base, candidate) {
  const byVersion = new Map(candidate.migrations.map(entry => [entry.version, entry]));
  for (const entry of base.migrations) {
    const inherited = byVersion.get(entry.version);
    assert(inherited && inherited.file === entry.file && inherited.checksum === entry.checksum,
      `Migration ${entry.version} must retain the baseline filename and checksum (${entry.file}).`);
  }
  const inheritedCount = candidate.migrations.filter(entry => entry.version <= base.supportedSchemaVersion).length;
  assert.equal(inheritedCount, base.migrations.length, 'New migrations must follow the baseline schema ceiling.');
}

function withDatabase(filename, callback, readOnly = false) {
  const db = new DatabaseSync(filename, { readOnly, enableForeignKeyConstraints: true, allowExtension: false });
  try {
    db.setAuthorizer(action => action === constants.SQLITE_ATTACH || action === constants.SQLITE_DETACH
      ? constants.SQLITE_DENY : constants.SQLITE_OK);
    return callback(db);
  } finally {
    db.close();
  }
}

function inspectDatabase(db, manifest) {
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, manifest.supportedSchemaVersion);
  assert.equal(readIntegrity(db).ok, true);
  const applied = db.prepare('SELECT version, checksum FROM schema_migrations ORDER BY version').all();
  assert.deepEqual(applied.map(row => [row.version, row.checksum]),
    manifest.migrations.map(entry => [entry.version, entry.checksum]));
  return db.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_schema
    WHERE name NOT GLOB 'sqlite_*' AND name <> 'migration_gate_probe'
    ORDER BY type, name`).all();
}

function verifyMigration(base, candidate, temporary) {
  const freshPath = path.join(temporary, 'fresh.sqlite');
  const upgradePath = path.join(temporary, 'upgrade.sqlite');
  const apply = (db, dbPath, source) => runMigrations({
    db, dbPath, migrationDir: source.directory,
    lockPath: path.join(temporary, '.migration.lock'), backupDir: path.join(temporary, 'backups'),
  });

  const freshSchema = withDatabase(freshPath, db => {
    assert.equal(apply(db, freshPath, candidate).applied.length, candidate.manifest.migrations.length);
    return inspectDatabase(db, candidate.manifest);
  });

  const sentinel = 'synthetic upgrade proof';
  const backup = withDatabase(upgradePath, db => {
    apply(db, upgradePath, base);
    inspectDatabase(db, base.manifest);
    db.exec('CREATE TABLE migration_gate_probe (id INTEGER PRIMARY KEY, note TEXT NOT NULL)');
    db.prepare('INSERT INTO migration_gate_probe VALUES (1, ?)').run(sentinel);
    const upgraded = apply(db, upgradePath, candidate);
    const expectedApplied = candidate.manifest.migrations.length - base.manifest.migrations.length;
    assert.equal(upgraded.applied.length, expectedApplied);
    assert.deepEqual(inspectDatabase(db, candidate.manifest), freshSchema);
    assert.equal(db.prepare('SELECT note FROM migration_gate_probe WHERE id=1').get().note, sentinel);
    const repeated = apply(db, upgradePath, candidate);
    assert.equal(repeated.applied.length, 0);
    assert.equal(repeated.backupPath, null);
    if (expectedApplied > 0) assert(upgraded.backupPath, 'An upgrade must create a preflight backup.');
    return upgraded.backupPath;
  });

  if (backup) {
    const restoredPath = path.join(temporary, 'restore.sqlite');
    fs.copyFileSync(backup, restoredPath);
    withDatabase(restoredPath, db => {
      inspectDatabase(db, base.manifest);
      assert.equal(db.prepare('SELECT note FROM migration_gate_probe WHERE id=1').get().note, sentinel);
    }, true);
    withDatabase(upgradePath, db => {
      const before = fs.readFileSync(upgradePath);
      assert.throws(() => apply(db, upgradePath, base), { code: 'SCHEMA_VERSION_UNSUPPORTED' });
      assert(fs.readFileSync(upgradePath).equals(before), 'A refused downgrade must not alter SQLite bytes.');
      assert.deepEqual(inspectDatabase(db, candidate.manifest), freshSchema);
    });
  }

  withDatabase(freshPath, db => {
    const unsupported = candidate.manifest.supportedSchemaVersion + 1;
    db.exec(`PRAGMA user_version=${unsupported}`);
    assert.throws(() => apply(db, freshPath, candidate), { code: 'SCHEMA_VERSION_UNSUPPORTED' });
    assert.equal(db.prepare('PRAGMA user_version').get().user_version, unsupported);
    db.exec(`PRAGMA user_version=${candidate.manifest.supportedSchemaVersion}`);
    assert.deepEqual(inspectDatabase(db, candidate.manifest), freshSchema);
  });
  return { fresh: 'Passed', upgrade: 'Passed', repeat: 'Passed',
    futureSchemaRefusal: 'Passed', backupRestore: backup ? 'Passed' : 'NotTested',
    actualDowngradeRefusal: backup ? 'Passed' : 'NotTested' };
}

function details(source) {
  const { ref, commit, manifest } = source;
  return {
    ref, commit, schema: manifest.supportedSchemaVersion, manifestSha256: hashMigration(manifest.path),
    migrations: manifest.migrations.map(({ version, file, checksum }) => ({ version, file, checksum })),
  };
}

function auditRefs(refs, temporary) {
  const sources = refs.map((ref, index) => details(readRef(ref, path.join(temporary, `ref-${index}`))));
  const versions = new Map();
  for (const source of sources) {
    for (const entry of source.migrations) {
      const variants = versions.get(entry.version) || new Map();
      versions.set(entry.version, variants);
      const key = entry.file + ',' + entry.checksum;
      if (!variants.has(key)) variants.set(key, { ...entry, refs: [] });
      variants.get(key).refs.push(source.ref);
    }
  }
  const collisions = [...versions.values()].filter(variants => variants.size > 1)
    .flatMap(variants => [...variants.values()]);
  const status = collisions.length ? 'Blocked' : 'Passed';
  console.log(JSON.stringify({ status, sources, collisions }, null, 2));
  if (collisions.length) process.exitCode = 1;
}

function main(args) {
  const usage = 'Usage: node scripts/cloud/check-migrations.cjs --base REF [--candidate REF] | --audit REF [--audit REF ...]';
  let baseRef;
  let candidateRef;
  const audit = [];
  for (let index = 0; index < args.length; index += 2) {
    const [flag, value] = args.slice(index, index + 2);
    assert(value && !value.startsWith('-'), usage);
    if (flag === '--base' && !baseRef) baseRef = value;
    else if (flag === '--candidate' && !candidateRef) candidateRef = value;
    else if (flag === '--audit') audit.push(value);
    else throw new Error(usage);
  }
  assert(audit.length ? !baseRef && !candidateRef : baseRef, usage);

  const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'zhike-migration-gate-'));
  try {
    if (audit.length) {
      auditRefs(audit, temporary);
      return;
    }
    const base = readRef(baseRef, path.join(temporary, 'base'));
    const candidate = candidateRef ? readRef(candidateRef, path.join(temporary, 'candidate')) : currentCheckout();
    assertAppendOnly(base.manifest, candidate.manifest);
    const checks = verifyMigration(base, candidate, temporary);
    console.log(JSON.stringify({
      status: 'Passed',
      base: base.commit,
      baseSchema: base.manifest.supportedSchemaVersion,
      candidate: candidate.commit,
      candidateRef: candidate.ref,
      candidateSchema: candidate.manifest.supportedSchemaVersion,
      candidateManifestSha256: hashMigration(candidate.manifest.path),
      checks,
    }, null, 2));
  } finally {
    fs.rmSync(temporary, { recursive: true, force: true });
  }
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(JSON.stringify({ status: 'Failed', code: error.code || 'MIGRATION_GATE', message: error.message }));
  process.exitCode = 1;
}
