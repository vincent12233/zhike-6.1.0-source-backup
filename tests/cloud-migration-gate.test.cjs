'use strict';

const assert = require('node:assert/strict');
const { execFileSync, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { hashMigration } = require('../resources/app/migration-runner.cjs');

const gate = path.resolve(__dirname, '../scripts/cloud/check-migrations.cjs');
const original = ['001-baseline.sql', 'CREATE TABLE sample (id INTEGER PRIMARY KEY, value TEXT NOT NULL);'];
const next = ['002-index.sql', 'CREATE INDEX idx_sample_value ON sample(value);'];

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zhike-migration-gate-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const directory = path.join(root, 'resources/app/migrations');
  fs.mkdirSync(directory, { recursive: true });
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const write = entries => {
    const migrations = entries.map(([file, sql]) => {
      fs.writeFileSync(path.join(directory, file), sql);
      return { version: Number(file.slice(0, 3)), file, description: file, checksum: hashMigration(sql) };
    });
    fs.writeFileSync(path.join(directory, 'manifest.json'),
      JSON.stringify({ format: 1, supportedSchemaVersion: migrations.at(-1).version, migrations }));
  };
  const commit = message => {
    git('add', '--', 'resources/app/migrations');
    git('-c', 'user.name=Synthetic Fixture', '-c', 'user.email=fixture@example.invalid',
      '-c', 'commit.gpgsign=false', 'commit', '--no-verify', '-m', message);
    return git('rev-parse', 'HEAD');
  };
  git('init', '--quiet');
  write([original]);
  const base = commit('baseline fixture');
  const run = (...args) => spawnSync(process.execPath, [gate, ...args], { cwd: root, encoding: 'utf8' });
  return { root, directory, base, commit, write, run };
}

test('appended migrations pass fresh, upgrade, repeated startup, backup restore and downgrade checks', t => {
  const f = fixture(t);
  f.write([original, next]);
  const result = f.run('--base', f.base);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).checks, {
    fresh: 'Passed', upgrade: 'Passed', repeat: 'Passed', futureSchemaRefusal: 'Passed',
    backupRestore: 'Passed', actualDowngradeRefusal: 'Passed',
  });
});

test('a new manifest hash cannot replace immutable migration SQL', t => {
  const f = fixture(t);
  f.write([[original[0], original[1] + '\n-- locally edited'], next]);
  const result = f.run('--base', f.base);
  assert.notEqual(result.status, 0);
  assert.match(JSON.parse(result.stderr).message, /retain the baseline filename and checksum/);

  const changed = f.commit('divergent fixture');
  const audit = f.run('--audit', f.base, '--audit', changed);
  assert.notEqual(audit.status, 0);
  const report = JSON.parse(audit.stdout);
  assert.equal(report.status, 'Blocked');
  assert.deepEqual(report.collisions.map(entry => entry.version), [1, 1]);
  assert.notEqual(report.collisions[0].checksum, report.collisions[1].checksum);
});

test('colliding table, column and index definitions fail inside the isolated gate', t => {
  const f = fixture(t);
  for (const sql of [
    'CREATE TABLE sample (id INTEGER PRIMARY KEY);',
    'ALTER TABLE sample ADD COLUMN value TEXT;',
    next[1] + ' CREATE INDEX idx_sample_value ON sample(id);',
  ]) {
    f.write([original, [next[0], sql]]);
    const collision = f.run('--base', f.base);
    assert.notEqual(collision.status, 0);
    assert.equal(JSON.parse(collision.stderr).code, 'MIGRATION_FAILED');
  }
});

test('foreign key violations are rejected before the candidate can be accepted', t => {
  const f = fixture(t);
  f.write([original, [next[0], `
    CREATE TABLE child (id INTEGER REFERENCES sample(id) DEFERRABLE INITIALLY DEFERRED);
    INSERT INTO child VALUES (1);
  `]]);
  const result = f.run('--base', f.base);
  assert.notEqual(result.status, 0);
  assert.equal(JSON.parse(result.stderr).code, 'MIGRATION_INTEGRITY_FAILED');
});

test('migration attempts to open another SQLite file fail inside the isolated gate', t => {
  const f = fixture(t);
  const untouched = path.join(f.root, 'outside.sqlite');
  const location = untouched.replaceAll("'", "''");
  f.write([original, ['002-index.sql', `ATTACH DATABASE '${location}' AS extra;`]]);
  const attached = f.run('--base', f.base);
  assert.notEqual(attached.status, 0);
  assert.equal(JSON.parse(attached.stderr).code, 'MIGRATION_FAILED');
  assert.equal(fs.existsSync(untouched), false);
});
