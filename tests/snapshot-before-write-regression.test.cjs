'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtempSync, rmSync, readFileSync } = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const repo = path.resolve(__dirname, '..');
const app = path.join(repo, 'resources', 'app');
const server = readFileSync(path.join(app, 'server.mjs'), 'utf8');
const renderer = readFileSync(path.join(app, 'app.js'), 'utf8');
const saveSnapshot = server.match(/function saveSnapshot\(reason\) \{[\s\S]*?\n\}/)?.[0] || '';
assert.match(saveSnapshot, /SAVEPOINT zhike_snapshot/, 'snapshot writes must use a savepoint so they are safe inside an active write transaction');
assert.doesNotMatch(saveSnapshot, /BEGIN IMMEDIATE/, 'snapshot writes must not open a nested top-level transaction');
assert.match(renderer, /result\.snapshotCreated!==true/, 'renderer must reject a false snapshot result before mutating data');

const dataDir = mkdtempSync(path.join(os.tmpdir(), 'zhike-snapshot-'));
const port = 4482;
const token = 'snapshot-regression-token';
let child;
const headers = { 'content-type': 'application/json', 'x-zhike-api-token': token, origin: `http://127.0.0.1:${port}` };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
function start() {
  child = spawn(process.env.ZHIKE_TEST_NODE || process.execPath, ['server.mjs'], {
    cwd: app,
    windowsHide: true,
    env: { ...process.env, ZHIKE_DATA_DIR: dataDir, ZHIKE_PORT: String(port), ZHIKE_API_TOKEN: token, ZHIKE_SHUTDOWN_TOKEN: token },
    stdio: 'ignore',
  });
}
async function request(pathname, init = {}) {
  for (let i = 0; i < 1200; i += 1) {
    try { return await fetch(`http://127.0.0.1:${port}${pathname}`, { ...init, headers: { ...headers, ...(init.headers || {}) } }); }
    catch { await wait(50); }
  }
  throw new Error('isolated server did not become available');
}
async function stop() {
  if (!child || child.exitCode !== null) return;
  child.kill('SIGTERM');
  for (let i = 0; i < 80 && child.exitCode === null; i += 1) await wait(25);
  if (child.exitCode === null) child.kill('SIGKILL');
}

(async () => {
  try {
    start();
    const first = await request('/api/snapshot', { method: 'POST', body: JSON.stringify({ reason: '首次写入前自动快照' }) });
    assert.equal(first.status, 200);
    const firstBody = await first.json();
    assert.equal(firstBody.snapshotCreated, true, '首次写入前也必须能创建空工作区快照');
    const listed = await (await request('/api/snapshots')).json();
    assert.equal(listed.snapshots.length, 1);
    assert.equal(listed.snapshots[0].customers, 0);

    const version = await (await request('/api/state/version')).json();
    const state = { schemaVersion: 4, customers: [], savedViews: [], activities: [], tickets: [], deposits: [], followups: [], registrations: [], phoneRegistry: [], batchOperations: [], settings: { snapshotRetention: 20 }, channelAliases: {}, importIssues: [], qualityDecisions: {} };
    const saved = await request('/api/state', { method: 'PUT', headers: { 'x-state-version': version.version }, body: JSON.stringify(state) });
    assert.equal(saved.status, 200);
    const second = await request('/api/snapshot', { method: 'POST', body: JSON.stringify({ reason: '删除渠道前自动快照' }) });
    assert.equal(second.status, 200);
    assert.equal((await second.json()).snapshotCreated, true);
    const finalList = await (await request('/api/snapshots')).json();
    assert.equal(finalList.snapshots.length, 2, 'repeated snapshot creation must retain both pre-write checkpoints');
    const target = finalList.snapshots[0];
    const current = { ...state, customers: [{ id: 'C-recovery-test', name: 'Current workspace' }], settings: { snapshotRetention: 1 } };
    const changed = await request('/api/state', { method: 'PUT', headers: { 'x-state-version': (await saved.json()).version }, body: JSON.stringify(current) });
    assert.equal(changed.status, 200);
    const restoreHeaders = { 'x-state-version': (await changed.json()).version };
    const restore = () => request(`/api/snapshots/${target.id}/restore`, { method: 'POST', headers: restoreHeaders });
    const db = new DatabaseSync(path.join(dataDir, 'workspace.sqlite'));
    try {
      db.exec("CREATE TRIGGER fail_test_restore BEFORE UPDATE ON app_state BEGIN SELECT RAISE(ABORT, 'restore write unavailable'); END");
      const rejected = await restore();
      assert.equal(rejected.ok, false);
      const unchanged = await (await request('/api/state')).json();
      assert.equal(unchanged.version, restoreHeaders['x-state-version']);
      assert.deepEqual(unchanged.customers, current.customers);
      assert.deepEqual((await (await request('/api/snapshots')).json()).snapshots, [target],
        'a failed restore must preserve the selected snapshot when retention is one');
      db.exec('DROP TRIGGER fail_test_restore');
      assert.equal((await restore()).status, 200, 'the same snapshot can be retried after recovery');
      const restored = await (await request('/api/state')).json();
      assert.deepEqual(restored.customers, []);
      const rollback = (await (await request('/api/snapshots')).json()).snapshots[0];
      assert.equal(rollback.customers, 1);
      assert.equal((await request(`/api/snapshots/${rollback.id}/restore`, { method: 'POST', headers: { 'x-state-version': restored.version } })).status, 200);
      assert.deepEqual((await (await request('/api/state')).json()).customers, current.customers);
      const expanded = await (await request('/api/state/version')).json();
      const more = await request('/api/state', { method: 'PUT', headers: { 'x-state-version': expanded.version },
        body: JSON.stringify({ ...current, settings: { snapshotRetention: 2.5 } }) });
      assert.equal(more.status, 200);
      const damaged = db.prepare("INSERT INTO state_snapshots(created_at,reason,json) VALUES(?,?,?)")
        .run(new Date().toISOString(), '合成损坏快照', '{');
      const catalog = (await (await request('/api/snapshots')).json()).snapshots;
      assert.equal(catalog.length, 2);
      assert.equal(catalog[0].unreadable, true);
      assert.equal(catalog[1].customers, 0, 'a damaged row must not hide an intact older snapshot');
      const versionBefore = (await more.json()).version;
      const bad = await request(`/api/snapshots/${damaged.lastInsertRowid}/restore`, { method: 'POST', headers: { 'x-state-version': versionBefore } });
      assert.equal(bad.status, 400);
      assert.deepEqual((await (await request('/api/snapshots')).json()).snapshots, catalog);
      assert.equal((await (await request('/api/state/version')).json()).version, versionBefore);
    } finally { db.close(); }
    console.log('snapshot before-write regression: empty workspace, first write and repeated channel-write snapshots passed');
  } finally {
    await stop();
    rmSync(dataDir, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
