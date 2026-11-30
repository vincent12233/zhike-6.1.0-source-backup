'use strict';

const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { spawn } = require('node:child_process');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createWsCaptureSidecar } = require('./helpers/ws-capture-sidecar-fixture.cjs');

const app = path.join(__dirname, '..', 'resources', 'app');
const dataDir = mkdtempSync(path.join(os.tmpdir(), 'zhike-group-monitor-api-'));
const port = 4588;
const token = 'group-monitor-api-token';
const child = spawn(process.env.ZHIKE_TEST_NODE || process.execPath, ['server.mjs'], {
  cwd: app,
  windowsHide: true,
  env: { ...process.env, ZHIKE_WS_LEGACY_FIXTURE: '1', ZHIKE_DATA_DIR: dataDir, ZHIKE_PORT: String(port), ZHIKE_API_TOKEN: token, ZHIKE_SHUTDOWN_TOKEN: token },
  stdio: 'ignore',
});
const headers = { 'x-zhike-api-token': token, origin: `http://127.0.0.1:${port}`, 'content-type': 'application/json' };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
async function request(pathname, init = {}) {
  for (let attempt = 0; attempt < 300; attempt++) {
    try { return await fetch(`http://127.0.0.1:${port}${pathname}`, { ...init, headers: { ...headers, ...(init.headers || {}) } }); }
    catch { await wait(50); }
  }
  throw new Error('group monitor server did not become available');
}
async function body(response) { const value = await response.json(); assert.ok(response.ok, JSON.stringify(value)); return value; }

async function verifyDirectoryAuthorization(fixture) {
  const account = 'directory-primary', other = 'directory-secondary';
  const [first, second, conflict, foreign, later] = ['24000001@g.us', '24000002@g.us', '24000003@g.us', '24000004@g.us', '24000005@g.us'];
  const profileRoute = '/api/ws/group-monitors/profiles';
  const accept = async response => {
    assert.ok(response.status >= 200 && response.status < 300, JSON.stringify(response.body));
    return response.body;
  };
  const post = (route, value, native = false) => fixture.request(route, { method: 'POST', native, body: value });
  const profiles = async id => (await accept(await fixture.request(`${profileRoute}?accountId=${id}`))).profiles;
  const grant = (id, groupJids, requested = id) => post(`${profileRoute}?accountId=${requested}`, { accountId: id, enableVerifiedGroups: groupJids });
  const expectError = async (response, status, code) => {
    assert.equal(response.status, status);
    assert.equal(response.body.code, code);
  };
  for (const [accountId, groupJids] of [[account, [first, second, conflict, later]], [other, [conflict, foreign]]]) {
    await accept(await post('/api/ws/accounts', { id: accountId, displayName: accountId, purpose: 'group-monitor' }));
    const scope = { accountId, modulePurpose: 'group-monitor', kind: 'group-catalog', conversationKey: '', sessionId: `synthetic-session-${accountId}` };
    const { authority } = await accept(await post('/api/ws/ingest/authority', { ...scope, action: 'acquire' }, true));
    const { scan } = await accept(await post('/api/ws/ingest/scan', { ...authority, scanId: `scan-${accountId}` }, true));
    const { receipt } = await accept(await post('/api/ws/ingest/batch', { ...scan,
      protocol: 'zhike.ws.ingest.batch.v2', packetId: `packet-${accountId}`, chunkIndex: 0, chunkCount: 1, final: true,
      capturedAt: new Date().toISOString(), scope: 'background-collector', connectorId: 'desktop-webview2', messages: [], groupEvents: [],
      checkpoints: groupJids.map(conversationKey => ({ conversationKey, conversationType: 'group', displayName: '合成群组',
        adapterId: 'web-dom-controls', adapterVersion: 1, identityEvidence: 'owned-row-jid', coverage: 'page-list-scanned' })),
    }, true));
    assert.ok(receipt.complete);
  }
  await expectError(await grant(account, [first, foreign]), 409, 'GROUP_TARGET_NOT_VERIFIED');
  await expectError(await grant(account, [first], other), 400, 'GROUP_MONITOR_ACCOUNT_REQUIRED');
  await expectError(await grant(account, [first, first]), 422, 'GROUP_TARGET_SELECTION_INVALID');
  assert.deepEqual(await profiles(account), []);
  await accept(await grant(other, [conflict]));
  await expectError(await grant(account, [first, conflict]), 409, 'GROUP_TARGET_CONFLICT');
  assert.deepEqual(await profiles(account), [], 'A late group conflict must roll back the profile and preceding target writes');

  const granted = await accept(await grant(account, [first, second]));
  assert.equal(granted.grantedCount, 2);
  assert.deepEqual(granted.profile.targets.map(target => target.groupJid).sort(), [first, second]);
  assert.equal((await accept(await grant(account, [first, second]))).grantedCount, 0, 'A repeated grant is idempotent');
  const targetRoute = `/api/ws/group-monitors/${granted.profile.id}`;
  await accept(await post(`${targetRoute}/targets/scan?accountId=${account}`, { accountId: account, targets: [{ groupJid: first, groupName: '本机名称', sourceId: 'existing-source', enabled: false }] }));
  await accept(await fixture.request(`${targetRoute}?accountId=${account}`, { method: 'PATCH', body: { accountId: account, enabled: false } }));
  const paused = await accept(await grant(account, [first, later]));
  assert.equal(paused.profile.enabled, false, 'Granting groups cannot resume an existing paused profile');
  assert.equal(paused.grantedCount, 2);
  const existing = paused.profile.targets.find(target => target.groupJid === first);
  assert.equal(existing.enabled, true);
  assert.equal(existing.groupName, '本机名称');
  assert.equal(existing.sourceId, 'existing-source');
}

async function verifyMonitorCapacity(fixture) {
  const accountId = 'capacity-monitor';
  const accept = response => { assert.ok(response.status >= 200 && response.status < 300, JSON.stringify(response.body)); return response.body; };
  const post = (route, body, native = false) => fixture.request(route, { method:'POST', body, native });
  accept(await post('/api/ws/accounts', { id:accountId, displayName:'synthetic capacity fixture', purpose:'group-monitor' }));
  const { profile } = accept(await post('/api/ws/group-monitors/profiles', { accountId, enabled:true }));
  const route = `/api/ws/group-monitors/${profile.id}`;
  const scan = targets => post(`${route}/targets/scan?accountId=${accountId}`, { accountId, targets });
  const read = async () => accept(await fixture.request(`${route}?accountId=${accountId}`)).profile;
  const targets = Array.from({ length:500 }, (_, index) => ({ groupJid:`capacity-${index}@g.us`, enabled:true }));
  assert.equal(accept(await scan(targets)).targets.filter(target => target.enabled).length, 500, 'all 500 enabled targets must persist');
  let before = await read();
  const reject = response => { assert.equal(response.status, 422); assert.equal(response.body.code, 'GROUP_MONITOR_TARGET_LIMIT'); };
  reject(await scan([...targets, { groupJid:'capacity-extra@g.us', enabled:true }]));
  assert.deepEqual(await read(), before, 'an oversized request cannot partially persist');
  reject(await scan([{ ...targets[0], groupName:'must roll back' }, { groupJid:'capacity-extra@g.us', enabled:true }]));
  assert.deepEqual(await read(), before, 'aggregate overflow rolls back preceding target metadata, grants and catalog writes');
  const withDisabled = accept(await scan([{ groupJid:'capacity-extra@g.us', enabled:false }]));
  const extra = withDisabled.targets.find(target => target.groupJid === 'capacity-extra@g.us');
  before = await read();
  reject(await post(`${route}/targets/${extra.id}/enable?accountId=${accountId}`, { accountId }));
  assert.deepEqual(await read(), before, 'single-target enable uses the same aggregate limit');

  const scope = { accountId, modulePurpose:'group-monitor', kind:'group-catalog', conversationKey:'', sessionId:'synthetic-capacity-session' };
  const { authority } = accept(await post('/api/ws/ingest/authority', { ...scope, action:'acquire' }, true));
  const { scan: catalogScan } = accept(await post('/api/ws/ingest/scan', { ...authority, scanId:'synthetic-capacity-scan' }, true));
  accept(await post('/api/ws/ingest/batch', { ...catalogScan, protocol:'zhike.ws.ingest.batch.v2', packetId:'synthetic-capacity-packet',
    chunkIndex:0, chunkCount:1, final:true, capturedAt:new Date().toISOString(), scope:'background-collector', connectorId:'desktop-webview2',
    messages:[], groupEvents:[], checkpoints:[{ conversationKey:extra.groupJid, conversationType:'group', displayName:'synthetic extra',
      adapterId:'web-dom-controls', adapterVersion:1, identityEvidence:'owned-row-jid', coverage:'page-list-scanned' }] }, true));
  reject(await post(`/api/ws/group-monitors/profiles?accountId=${accountId}`, { accountId, enableVerifiedGroups:[extra.groupJid] }));
  assert.equal((await read()).targets.filter(target => target.enabled).length, 500, 'verified-directory grant cannot bypass capacity');
  const old = before.targets.find(target => target.enabled);
  accept(await post(`${route}/targets/${old.id}/disable?accountId=${accountId}`, { accountId }));
  accept(await post(`${route}/targets/${extra.id}/enable?accountId=${accountId}`, { accountId }));
  const after = await read();
  assert.equal(after.targets.filter(target => target.enabled).length, 500);
  assert.equal(after.targets.find(target => target.id === extra.id).enabled, true, 'freeing one slot allows an explicit replacement');

  // Reproduce a profile saved by the older unlimited service in this fixture's
  // temporary database. It must remain readable and reducible, not silently
  // truncated, deleted, or resumed while above the current scheduling limit.
  const legacy = new DatabaseSync(fixture.databasePath);
  try { legacy.prepare('UPDATE ws_group_monitor_targets SET enabled=1 WHERE id=?').run(old.id); }
  finally { legacy.close(); }
  const patch = enabled => fixture.request(`${route}?accountId=${accountId}`, { method:'PATCH', body:{ accountId, enabled } });
  accept(await patch(false));
  const pausedLegacy = await read();
  assert.equal(pausedLegacy.targets.filter(target => target.enabled).length, 501);
  reject(await patch(true));
  assert.deepEqual(await read(), pausedLegacy, 'over-capacity legacy profile stays paused with all saved target records intact');
  accept(await post(`${route}/targets/${old.id}/disable?accountId=${accountId}`, { accountId }));
  accept(await patch(true));
  assert.equal((await read()).enabled, true, 'explicit capacity reduction permits a later explicit start');
}

(async () => {
  try {
    await body(await request('/api/ws/accounts'));
    const unscopedProfiles = await request('/api/ws/group-monitors/profiles');
    assert.equal(unscopedProfiles.status, 400, 'profile listing must be account-scoped');
    const scopedProfiles = await body(await request('/api/ws/group-monitors/profiles?accountId=default'));
    assert.ok(Array.isArray(scopedProfiles.profiles));
    await body(await request('/api/ws/ingest/batch', { method: 'POST', body: JSON.stringify({
      protocol: 'zhike.ws.ingest.batch.v1',
      accountId: 'default',
      capturedAt: '2026-11-15T05:00:00.000Z',
      scope: 'background-collector',
      messages: [],
      checkpoints: [{ conversationKey: 'ordinary-group@g.us', conversationType: 'group', isGroup: true, displayName: '普通监测群', unreadCount: 0, coverage: 'excluded-group', collectionStatus: 'skipped-group' }],
      groupEvents: [],
    }) }));
    const discoveredGroups = await body(await request('/api/ws/conversations?accountId=default&limit=20'));
    assert.ok(discoveredGroups.groupConversations.some(item => item.externalId === 'ordinary-group@g.us'), 'ordinary group identity must remain available to the monitor picker');
    assert.equal(discoveredGroups.conversations.some(item => item.externalId === 'ordinary-group@g.us'), false, 'ordinary group must remain outside the customer/AI inventory');
    await body(await request('/api/ws/accounts/default', { method: 'PATCH', body: JSON.stringify({ purpose: 'group-monitor' }) }));
    const profile = await body(await request('/api/ws/group-monitors/profiles', { method: 'POST', body: JSON.stringify({ accountId: 'default', slotKey: 'fixed-group-seat', enabled: true }) }));
    assert.equal(profile.profile.accountId, 'default');
    assert.equal(profile.profile.enabled, true);
    const secondAccount = await body(await request('/api/ws/accounts', { method: 'POST', body: JSON.stringify({ id: 'ws-second', displayName: '第二账号', purpose: 'group-monitor' }) }));
    assert.equal(secondAccount.account.id, 'ws-second');
    const secondProfile = await body(await request('/api/ws/group-monitors/profiles', { method: 'POST', body: JSON.stringify({ accountId: 'ws-second', slotKey: 'fixed-group-seat', enabled: true }) }));
    const secondProfileAgain = await body(await request('/api/ws/group-monitors/profiles', { method: 'POST', body: JSON.stringify({ accountId: 'ws-second', slotKey: 'fixed-group-seat', enabled: true }) }));
    assert.equal(secondProfileAgain.profile.id, secondProfile.profile.id, 'same account must reuse its fixed seat');
    assert.notEqual(secondProfile.profile.slotKey, 'fixed-group-seat', 'different WS accounts must receive distinct fixed seat keys');
    const crossAccountRead = await request(`/api/ws/group-monitors/${profile.profile.id}?accountId=ws-second`);
    assert.equal(crossAccountRead.status, 404, 'a monitor profile must not be readable through another WS account');
    const crossAccountWrite = await request(`/api/ws/group-monitors/${profile.profile.id}/targets/scan?accountId=ws-second`, { method: 'POST', body: JSON.stringify({ accountId: 'ws-second', targets: [{ groupJid: '1203-cross-account@g.us', groupName: '越权群' }] }) });
    assert.equal(crossAccountWrite.status, 404, 'a monitor profile must not be writable through another WS account');
    const targets = await body(await request(`/api/ws/group-monitors/${profile.profile.id}/targets/scan?accountId=default`, { method: 'POST', body: JSON.stringify({ accountId: 'default', targets: [{ groupJid: '1203-456@g.us', groupName: 'VIP A', sourceId: 'source-group', enabled: true }] }) }));
    assert.equal(targets.targets.length, 1);
    const target = targets.targets[0];
    assert.equal(target.enabled, true);
    const crossAccountToggle = await request(`/api/ws/group-monitors/${profile.profile.id}/targets/${target.id}/enable?accountId=ws-second`, { method: 'POST', body: JSON.stringify({ accountId: 'ws-second' }) });
    assert.equal(crossAccountToggle.status, 404, 'a monitor target must not be mutable through another WS account');
    const crossAccountEvents = await request(`/api/ws/group-monitors/${profile.profile.id}/events?status=all&accountId=ws-second`);
    assert.equal(crossAccountEvents.status, 404, 'monitor events must not be readable through another WS account');
    const duplicateTarget = await request(`/api/ws/group-monitors/${secondProfile.profile.id}/targets/scan?accountId=ws-second`, { method: 'POST', body: JSON.stringify({ accountId: 'ws-second', targets: [{ groupJid: target.groupJid, enabled: true }] }) });
    assert.equal(duplicateTarget.status, 409, 'a group can have only one active monitoring source across accounts');
    assert.equal((await duplicateTarget.json()).code, 'GROUP_TARGET_CONFLICT');
    const secondTargets = await body(await request(`/api/ws/group-monitors/${secondProfile.profile.id}/targets/scan?accountId=ws-second`, { method: 'POST', body: JSON.stringify({ accountId: 'ws-second', targets: [{ groupJid: '1203-999@g.us', groupName: '第二群', sourceId: 'source-second', sourceName: '渠道甲群粉', enabled: true }] }) }));
    const secondTarget = secondTargets.targets[0];
    const version = await body(await request('/api/state/version'));
    await body(await request('/api/state', { method: 'PUT', headers: { 'x-state-version': version.version }, body: JSON.stringify({ schemaVersion: 4, customers: [{ id: 'C-1', name: '测试客户', rawPhone: '+91 98765 43210', phone: '9876543210', source: '群粉', status: '未进群', phase: '新客户', deleted: false }], settings: { operatingTasks: [] }, activities: [], tickets: [], deposits: [], followups: [], registrations: [], phoneRegistry: [], batchOperations: [], importIssues: [], savedViews: [], channelAliases: {} }) }));
    const event = { accountId: 'default', profileId: profile.profile.id, targetId: target.id, groupJid: target.groupJid, memberId: '919876543210@s.whatsapp.net', type: 'joined', source: 'ws-native-group-monitor', sourceEventId: 'sys-1', eventAt: '2026-11-14T05:00:00.000Z', observedAt: '2026-11-14T05:00:01.000Z', confidence: 0.99 };
    const first = await body(await request('/api/ws/ingest/batch', { method: 'POST', body: JSON.stringify({ protocol: 'zhike.ws.ingest.batch.v1', accountId: 'default', capturedAt: event.observedAt, scope: 'background-group-monitor', messages: [], checkpoints: [], groupEvents: [event] }) }));
    assert.equal(first.groupEvents.applied, 1);
    const second = await body(await request('/api/ws/ingest/batch', { method: 'POST', body: JSON.stringify({ protocol: 'zhike.ws.ingest.batch.v1', accountId: 'default', capturedAt: event.observedAt, scope: 'background-group-monitor', messages: [], checkpoints: [], groupEvents: [event] }) }));
    assert.equal(second.groupEvents.deduplicated, 1);
    const events = await body(await request(`/api/ws/group-monitors/${profile.profile.id}/events?status=all&accountId=default`));
    assert.equal(events.events.length, 1);
    assert.equal(events.events[0].status, 'applied');
    const crossAccountResolve = await request(`/api/ws/group-monitors/${profile.profile.id}/events/${encodeURIComponent(events.events[0].id)}/resolve?accountId=ws-second`, { method: 'POST', body: JSON.stringify({ accountId: 'ws-second', action: 'ignore' }) });
    assert.equal(crossAccountResolve.status, 404, 'monitor events must not be mutable through another WS account');
    const state = await body(await request('/api/state'));
    assert.equal(state.customers[0].groupMemberships[0].status, '在群');
    assert.equal(state.customers[0].groupMemberships[0].groupJid, target.groupJid);
    const unmatched = await body(await request('/api/ws/ingest/batch', { method: 'POST', body: JSON.stringify({ protocol: 'zhike.ws.ingest.batch.v1', accountId: 'default', capturedAt: event.observedAt, scope: 'background-group-monitor', messages: [], checkpoints: [], groupEvents: [{ ...event, sourceEventId: 'sys-2', memberId: '919876543211@s.whatsapp.net', memberPhone: '9876543211' }] }) }));
    assert.equal(unmatched.groupEvents.applied, 1);
    assert.equal(unmatched.groupEvents.autoRegistered, 1);
    const afterAuto = await body(await request('/api/state'));
    const autoCustomer = afterAuto.customers.find(item => item.phone === '9876543211');
    assert.ok(autoCustomer, 'confirmed joined member must be registered in the customer master');
    assert.equal(autoCustomer.status, '已进群');
    assert.equal(autoCustomer.source, '群粉', 'internal source IDs must resolve to the readable group-fan channel');
    assert.equal(autoCustomer.sourceId, 'source-group');
    assert.equal(autoCustomer.groupMemberships[0].status, '在群');
    const replayWithDifferentEventId = await body(await request('/api/ws/ingest/batch', { method: 'POST', body: JSON.stringify({ protocol: 'zhike.ws.ingest.batch.v1', accountId: 'default', capturedAt: event.observedAt, scope: 'background-group-monitor', messages: [], checkpoints: [], groupEvents: [{ ...event, sourceEventId: 'sys-2-replay', memberId: '919876543211@s.whatsapp.net', memberPhone: '9876543211' }] }) }));
    assert.equal(replayWithDifferentEventId.groupEvents.deduplicated, 1, 'an already-active membership must not be counted twice when collectors emit a new DOM event id');
    const secondAccountEvent = await body(await request('/api/ws/ingest/batch', { method: 'POST', body: JSON.stringify({ protocol: 'zhike.ws.ingest.batch.v1', accountId: 'ws-second', capturedAt: event.observedAt, scope: 'background-group-monitor', messages: [], checkpoints: [], groupEvents: [{ ...event, accountId: 'ws-second', profileId: secondProfile.profile.id, targetId: secondTarget.id, groupJid: secondTarget.groupJid, memberId: '919876543211@s.whatsapp.net', memberPhone: '9876543211', sourceEventId: 'sys-second-account' }] }) }));
    assert.equal(secondAccountEvent.groupEvents.applied, 1);
    assert.equal(secondAccountEvent.groupEvents.autoRegistered, 0, 'the same phone across WS accounts must reuse one customer');
    const afterSecondAccount = await body(await request('/api/state'));
    assert.equal(afterSecondAccount.customers.filter(item => item.phone === '9876543211').length, 1);
    const customChannelEvent = await body(await request('/api/ws/ingest/batch', { method: 'POST', body: JSON.stringify({ protocol: 'zhike.ws.ingest.batch.v1', accountId: 'ws-second', capturedAt: event.observedAt, scope: 'background-group-monitor', messages: [], checkpoints: [], groupEvents: [{ ...event, accountId: 'ws-second', profileId: secondProfile.profile.id, targetId: secondTarget.id, groupJid: secondTarget.groupJid, memberId: '919876543214@s.whatsapp.net', memberPhone: '9876543214', sourceEventId: 'sys-custom-channel' }] }) }));
    assert.equal(customChannelEvent.groupEvents.autoRegistered, 1);
    const afterCustomChannel = await body(await request('/api/state'));
    const customChannelCustomer = afterCustomChannel.customers.find(item => item.phone === '9876543214');
    assert.equal(customChannelCustomer.source, '渠道甲群粉');
    assert.equal(customChannelCustomer.groupMonitorSourceId, 'source-second');
    assert.equal(customChannelCustomer.groupFanType, '渠道甲群粉');
    assert.equal(customChannelCustomer.isGroupFan, true);
    const pendingJoin = await body(await request('/api/ws/ingest/batch', { method: 'POST', body: JSON.stringify({ protocol: 'zhike.ws.ingest.batch.v1', accountId: 'default', capturedAt: event.observedAt, scope: 'background-group-monitor', messages: [], checkpoints: [], groupEvents: [{ ...event, sourceEventId: 'sys-pending', memberId: '919876543212@s.whatsapp.net', memberPhone: '9876543212', pending: true }] }) }));
    assert.equal(pendingJoin.groupEvents.ignored, 1, 'approval state must be ignored');
    assert.equal(pendingJoin.groupEvents.autoRegistered, 0);
    const afterPending = await body(await request('/api/state'));
    assert.equal(afterPending.customers.filter(item => item.phone === '9876543212').length, 0, 'approval state must not create a customer');
    const leftBeforeJoin = await body(await request('/api/ws/ingest/batch', { method: 'POST', body: JSON.stringify({ protocol: 'zhike.ws.ingest.batch.v1', accountId: 'default', capturedAt: event.observedAt, scope: 'background-group-monitor', messages: [], checkpoints: [], groupEvents: [{ ...event, sourceEventId: 'sys-left-before-join', memberId: '919876543213@s.whatsapp.net', memberPhone: '9876543213', type: 'left' }] }) }));
    assert.equal(leftBeforeJoin.groupEvents.pending, 1, 'a departure without a prior customer must remain pending');
    assert.equal(leftBeforeJoin.groupEvents.autoRegistered, 0);
    const afterLeft = await body(await request('/api/state'));
    assert.equal(afterLeft.customers.filter(item => item.phone === '9876543213').length, 0);

    async function ingestGroupEvent(item) {
      return body(await request('/api/ws/ingest/batch', {
        method: 'POST',
        body: JSON.stringify({ accountId: item.accountId, groupEvents: [item] }),
      }));
    }
    const lid = '123456789@lid';
    const firstLid = await ingestGroupEvent({ ...event, memberId: lid, sourceEventId: 'lid-first' });
    const secondLid = await ingestGroupEvent({ ...event, accountId: 'ws-second', profileId: secondProfile.profile.id,
      targetId: secondTarget.id, groupJid: secondTarget.groupJid, memberId: lid, sourceEventId: 'lid-second' });
    assert.equal(firstLid.groupEvents.autoRegistered, 0);
    assert.equal(secondLid.groupEvents.autoRegistered, 0, 'an account-scoped LID cannot establish cross-account CRM uniqueness');
    assert.equal(firstLid.groupEvents.pending, 1);
    assert.equal(secondLid.groupEvents.pending, 1);

    await body(await request(`/api/ws/group-monitors/${profile.profile.id}?accountId=default`, {
      method: 'PATCH',
      body: JSON.stringify({ accountId: 'default', enabled: false }),
    }));
    const stale = await ingestGroupEvent({ ...event, sourceEventId: 'paused-source-event' });
    assert.equal(stale.groupEvents.ignored, 1, 'a paused profile must reject previously queued membership evidence');
    const moved = await body(await request(`/api/ws/group-monitors/${secondProfile.profile.id}/targets/scan?accountId=ws-second`, {
      method: 'POST',
      body: JSON.stringify({ accountId: 'ws-second', targets: [{ groupJid: target.groupJid, enabled: true }] }),
    }));
    const movedTarget = moved.targets.find(item => item.groupJid === target.groupJid);
    const exit = await ingestGroupEvent({ ...event, accountId: 'ws-second', profileId: secondProfile.profile.id,
      targetId: movedTarget.id, type: 'left', sourceEventId: 'moved-group-exit', eventAt: '2026-11-15T05:00:00.000Z' });
    assert.equal(exit.groupEvents.applied, 1);
    const afterSourceChange = await body(await request('/api/state'));
    assert.equal(afterSourceChange.customers.find(item => item.id === 'C-1').groupStatus, '已退群',
      'the current group state must follow the latest account when monitoring moves between accounts');
  } finally {
    try { await fetch(`http://127.0.0.1:${port}/api/shutdown`, { method: 'POST', headers: { ...headers, 'x-zhike-shutdown-token': token } }); } catch {}
    if (child.exitCode === null) child.kill();
    try { rmSync(dataDir, { recursive: true, force: true }); } catch {}
  }
  const fixture = await createWsCaptureSidecar();
  try { await verifyDirectoryAuthorization(fixture); await verifyMonitorCapacity(fixture); } finally { await fixture.close(); }
  console.log('ws-group-monitor-api: pass');
})().catch(error => { console.error(error); process.exitCode = 1; });
