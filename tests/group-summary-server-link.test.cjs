'use strict';

const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { DatabaseSync } = require('node:sqlite');
const { spawn } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');

const app = path.join(__dirname, '..', 'resources', 'app');
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'zhike-group-summary-link-'));
const port = 4598;
const token = 'group-summary-link-token';
const child = spawn(process.env.ZHIKE_TEST_NODE || process.execPath, ['server.mjs'], {
  cwd: app,
  windowsHide: true,
  env: { ...process.env, ZHIKE_WS_LEGACY_FIXTURE: '1', ZHIKE_DATA_DIR: dataDir, ZHIKE_PORT: String(port), ZHIKE_API_TOKEN: token, ZHIKE_SHUTDOWN_TOKEN: token },
  stdio: 'ignore',
});
const headers = { 'content-type': 'application/json', 'x-zhike-api-token': token, origin: `http://127.0.0.1:${port}` };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function request(pathname, init = {}) {
  for (let attempt = 0; attempt < 300; attempt++) {
    try { return await fetch(`http://127.0.0.1:${port}${pathname}`, { ...init, headers: { ...headers, ...(init.headers || {}) } }); }
    catch { await wait(40); }
  }
  throw new Error('group summary server did not become available');
}
async function body(response) {
  const value = await response.json();
  assert.ok(response.ok, JSON.stringify(value));
  return value;
}

(async () => {
  try {
    await body(await request('/api/ws/accounts/default', { method: 'PATCH', body: JSON.stringify({ purpose: 'group-monitor' }) }));
    const profile = (await body(await request('/api/ws/group-monitors/profiles', { method: 'POST', body: JSON.stringify({ accountId: 'default', slotKey: 'summary-seat', enabled: true }) }))).profile;
    const firstTargets = await body(await request(`/api/ws/group-monitors/${profile.id}/targets/scan?accountId=default`, {
      method: 'POST',
      body: JSON.stringify({ accountId: 'default', targets: [{ groupJid: '1203-summary@g.us', groupName: '统计群', sourceId: 'channel-fb', channelId: 'channel-fb', channelName: 'FB 群粉', enabled: true }] }),
    }));
    const target = firstTargets.targets[0];
    assert.equal(target.channelId, 'channel-fb');

    const departures = '/api/ws/customer-departures';
    const start = await body(await request(departures));
    assert.deepEqual(start, { cursor: 0, events: [] });
    const event = { accountId: 'default', profileId: profile.id, targetId: target.id, groupJid: target.groupJid, memberId: '919876543210@s.whatsapp.net', type: 'joined', source: 'ws-native-group-monitor', sourceEventId: 'summary-1', eventAt: '2026-11-15T05:00:00.000Z', observedAt: '2026-11-15T05:00:01.000Z', confidence: 0.99 };
    await body(await request('/api/ws/ingest/batch', { method: 'POST', body: JSON.stringify({ protocol: 'zhike.ws.ingest.batch.v1', accountId: 'default', capturedAt: event.observedAt, scope: 'background-group-monitor', messages: [], checkpoints: [], groupEvents: [event] }) }));

    const linked = await body(await request('/api/ws/group-membership-events?accountId=default&limit=20'));
    assert.equal(linked.events.length, 1, 'server-backed group event must be visible to group summary');
    assert.equal(linked.events[0].type, 'joined');
    assert.equal(linked.events[0].subgroup, '统计群');
    assert.equal(linked.events[0].source, 'FB 群粉');
    assert.equal(linked.events[0].channelId, 'channel-fb');
    const totals = await body(await request('/api/ws/group-membership-summary?date=2026-11-15'));
    assert.equal(totals.groups[0].joined, 1);
    assert.equal(totals.daily.joined, 1);

    const fixtureDb = new DatabaseSync(path.join(dataDir, 'workspace.sqlite'));
    try {
      const ledger = fixtureDb.prepare('SELECT customer_id FROM customer_group_memberships WHERE group_jid=?').get(target.groupJid);
      const extra = fixtureDb.prepare(`INSERT INTO customer_group_memberships
        (id,account_id,group_jid,member_jid,customer_id,status,created_at,updated_at)
        VALUES(?, 'default', ?, 'test-member@lid', ?, ?, ?, ?)`);
      // Set both orderings around the confirmed group to exercise the summary reducer.
      for (const jid of ['aaa@g.us', 'zzz@g.us']) extra.run(jid, jid, ledger.customer_id, '状态未知', event.observedAt, event.observedAt);
      const current = async () => (await body(await request('/api/ws/group-membership-summary'))).customers.find(row => row.customerId === ledger.customer_id).status;
      assert.equal(await current(), '在群');
      fixtureDb.prepare("UPDATE customer_group_memberships SET status='已退群' WHERE group_jid=?").run(target.groupJid);
      assert.equal(await current(), '状态未知', 'departing a group does not settle another unknown relationship');
      fixtureDb.prepare("UPDATE customer_group_memberships SET status='被移除' WHERE status='状态未知'").run();
      assert.equal(await current(), '已退群');
    } finally { fixtureDb.close(); }

    // A list refresh that omits channelId must not erase the configured channel.
    const refreshed = await body(await request(`/api/ws/group-monitors/${profile.id}/targets/scan?accountId=default`, {
      method: 'POST',
      body: JSON.stringify({ accountId: 'default', targets: [{ groupJid: '1203-summary@g.us', groupName: '统计群', sourceId: 'manual-ws-monitor', enabled: true }] }),
    }));
    assert.equal(refreshed.targets[0].channelId, 'channel-fb', 'target channel id must remain stable when a refresh omits it');
    const afterRefresh = await body(await request('/api/ws/group-membership-events?accountId=default&limit=20'));
    assert.equal(afterRefresh.events[0].source, 'FB 群粉', 'target channel label must remain stable when a refresh omits metadata');

    // A customer and group may be observed by multiple independent accounts.
    // Account rows retain their own observation, while the customer projection
    // uses the latest group observation to support a monitor handoff.
    const otherAccount = 'summary-other';
    await body(await request(`/api/ws/group-monitors/${profile.id}/targets/${target.id}/disable?accountId=default`, {
      method: 'POST', body: JSON.stringify({ accountId: 'default' }),
    }));
    await body(await request('/api/ws/accounts', { method: 'POST', body: JSON.stringify({ id: otherAccount, purpose: 'group-monitor' }) }));
    const otherProfile = (await body(await request('/api/ws/group-monitors/profiles', {
      method: 'POST', body: JSON.stringify({ accountId: otherAccount, slotKey: 'summary-other-seat', enabled: true }),
    }))).profile;
    const otherTarget = (await body(await request(`/api/ws/group-monitors/${otherProfile.id}/targets/scan?accountId=${otherAccount}`, {
      method: 'POST', body: JSON.stringify({ accountId: otherAccount, targets: [{ groupJid: target.groupJid, groupName: '另一账号的统计群', sourceId: 'other-channel', channelName: '另一渠道', enabled: true }] }),
    }))).targets[0];
    for (const [type, hour] of [['joined', '06'], ['left', '07']]) {
      const nextEvent = { ...event, accountId: otherAccount, profileId: otherProfile.id, targetId: otherTarget.id,
        type, sourceEventId: `summary-other-${type}`, eventAt: `2026-11-15T${hour}:00:00.000Z`, observedAt: `2026-11-15T${hour}:00:01.000Z` };
      const result = await body(await request('/api/ws/ingest/batch', { method: 'POST', body: JSON.stringify({
        protocol: 'zhike.ws.ingest.batch.v1', accountId: otherAccount, capturedAt: nextEvent.observedAt,
        scope: 'background-group-monitor', messages: [], checkpoints: [], groupEvents: [nextEvent],
      }) }));
      assert.equal(result.groupEvents.applied, 1);
    }
    const notice = await body(await request(departures + '?after=' + start.cursor));
    assert.equal(notice.events.length, 1);
    assert.equal(notice.events[0].type, 'left');
    assert.ok(notice.events[0].customerName);
    assert.ok(notice.events[0].groupName);
    assert.deepEqual((await body(await request(departures + '?after=' + notice.cursor))).events, []);
    assert.deepEqual(await body(await request(departures)), { cursor: notice.cursor, events: [] });
    const summaryDb = new DatabaseSync(path.join(dataDir, 'workspace.sqlite'));
    try {
      const relation = summaryDb.prepare('SELECT * FROM customer_group_memberships WHERE account_id=? AND group_jid=?')
        .get('default', target.groupJid);
      summaryDb.prepare("UPDATE customer_group_memberships SET status='在群' WHERE id=?").run(relation.id);
      const addAlias = summaryDb.prepare(`INSERT INTO customer_group_memberships
        (id,account_id,group_jid,group_name,member_jid,member_phone,customer_id,source_id,source_label,status,last_event_at,created_at,updated_at)
        VALUES(?, 'default', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
      addAlias.run('summary-old-alias', target.groupJid, target.groupName, 'old-summary-alias@lid', relation.member_phone,
        relation.customer_id, 'old-source', '旧来源', '已退群', '2026-11-15T04:00:00.000Z', relation.created_at, relation.updated_at);
      const readSummary = () => request('/api/ws/group-membership-summary?date=2026-11-15').then(body);
      let summary = await readSummary();
      const group = (accountId, sourceId) => summary.groups.find(row => row.accountId === accountId && row.groupJid === target.groupJid && row.sourceId === sourceId);
      assert.deepEqual([group('default', relation.source_id).members, group('default', relation.source_id).joined], [1, 1],
        'a newer observation from another account must not remove this account\'s member');
      assert.equal(group('default', 'old-source'), undefined, 'older aliases and source labels must not double-count a customer in one account/group');
      assert.deepEqual([group(otherAccount, 'other-channel').members, group(otherAccount, 'other-channel').left], [1, 1]);
      assert.deepEqual([group('default', relation.source_id).eventJoined, group('default', relation.source_id).eventLeft], [1, 0]);
      assert.deepEqual([group(otherAccount, 'other-channel').eventJoined, group(otherAccount, 'other-channel').eventLeft], [1, 1]);
      assert.deepEqual(summary.customers.filter(row => row.customerId === relation.customer_id), [{ customerId: relation.customer_id, status: '已退群' }],
        'global status follows the latest same-group observation and does not count the same customer twice');
      assert.deepEqual(summary.trackedCustomerIds, [relation.customer_id]);
      assert.deepEqual([summary.daily.joined, summary.daily.left], [2, 1], 'events remain independent per account');

      addAlias.run('summary-new-alias', target.groupJid, target.groupName, 'new-summary-alias@lid', relation.member_phone,
        relation.customer_id, 'new-source', '新来源', '在群', '2026-11-15T08:00:00.000Z', relation.created_at, relation.updated_at);
      summary = await readSummary();
      assert.equal(group('default', 'new-source').members, 1, 'the latest same-account alias owns the current source projection');
      assert.equal(group('default', relation.source_id).members, 0, 'historical event source remains visible without retaining a duplicate current member');
      assert.equal(summary.groups.filter(row => row.accountId === 'default' && row.groupJid === target.groupJid).reduce((count, row) => count + row.members, 0), 1);
      assert.deepEqual(summary.customers, [{ customerId: relation.customer_id, status: '在群' }], 'a later verified return becomes the global current observation');

      await body(await request('/api/ws/group-exclusions', { method: 'POST', body: JSON.stringify({ entries: [{ phone: relation.member_phone, name: '合成排除联系人' }] }) }));
      summary = await readSummary();
      assert.deepEqual((await body(await request(departures + '?after=0'))).events, []);
      assert.deepEqual(summary.groups, [], 'excluded customers contribute neither account members nor events');
      assert.deepEqual(summary.customers, []);
      assert.deepEqual([summary.daily.joined, summary.daily.left, summary.recentEvents.length], [0, 0, 0]);
      assert.deepEqual(summary.trackedCustomerIds, [relation.customer_id], 'excluded tracked customers remain marked to prevent legacy fallback counting');
      await body(await request(`/api/ws/group-exclusions/${relation.member_phone}`, { method: 'DELETE' }));
      summaryDb.prepare('UPDATE customers SET deleted=1 WHERE id=?').run(relation.customer_id);
      summary = await readSummary();
      assert.deepEqual([summary.groups, summary.customers, summary.trackedCustomerIds, summary.recentEvents], [[], [], [], []], 'deleted customers contribute no relationship or event statistics');
    } finally { summaryDb.close(); }

    console.log('group-summary-server-link: pass');
  } finally {
    try { await fetch(`http://127.0.0.1:${port}/api/shutdown`, { method: 'POST', headers: { ...headers, 'x-zhike-shutdown-token': token } }); } catch {}
    if (child.exitCode === null) child.kill();
    try { rmSync(dataDir, { recursive: true, force: true }); } catch {}
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
