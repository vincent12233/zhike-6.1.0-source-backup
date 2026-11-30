'use strict';
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtempSync, rmSync } = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { DatabaseSync } = require('node:sqlite');

const app = path.join(__dirname, '../resources/app');
const data = mkdtempSync(path.join(os.tmpdir(), 'zhike-vip-member-alerts-'));
const port = 30000 + (process.pid % 18000);
const token = 'isolated-vip-member-alerts';
const headers = { 'content-type':'application/json', 'x-zhike-api-token':token };
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
let child, logs = '';

async function call(route, body, expected = 200) {
  const version = await fetch(`http://127.0.0.1:${port}/api/state/version`, { headers }).then(response => response.json());
  const response = await fetch(`http://127.0.0.1:${port}${route}`, {
    method:body === undefined ? 'GET' : 'POST',
    headers:{ ...headers, 'x-state-version':version.version },
    body:body === undefined ? undefined : JSON.stringify(body),
  });
  const result = await response.json();
  assert.equal(response.status, expected, JSON.stringify(result));
  return result;
}
async function start() {
  child = spawn(process.env.ZHIKE_TEST_NODE || process.execPath, ['server.mjs'], {
    cwd:app,
    env:{ ...process.env, ZHIKE_WS_LEGACY_FIXTURE: '1', ZHIKE_DATA_DIR:data, ZHIKE_PORT:String(port), ZHIKE_API_TOKEN:token, ZHIKE_SHUTDOWN_TOKEN:token },
    windowsHide:true, stdio:['ignore','pipe','pipe'],
  });
  child.stdout.on('data', value => logs += value);
  child.stderr.on('data', value => logs += value);
  for (let attempt = 0; attempt < 1000; attempt++) {
    try { await call('/api/health'); return; }
    catch { if (child.exitCode !== null) break; await wait(30); }
  }
  throw Error(`isolated server did not start: ${logs}`);
}
async function stop() {
  if (!child || child.exitCode !== null) return;
  const exit = new Promise(resolve => child.once('exit', resolve));
  try { await fetch(`http://127.0.0.1:${port}/api/shutdown`, { method:'POST', headers:{ ...headers, 'x-zhike-shutdown-token':token } }); } catch {}
  if (!await Promise.race([exit.then(() => true), wait(3000).then(() => false)])) { child.kill(); await exit; }
}
function inspect(fn) {
  const db = new DatabaseSync(path.join(data, 'workspace.sqlite'), { readOnly:true });
  try { return fn(db); } finally { db.close(); }
}

(async () => { try {
  await start();
  await call('/api/state', {
    customers:[{ id:'C1', name:'Member One', phone:'9876543210' }, { id:'C2', name:'Member Two', phone:'1111111111' }, { id:'C3', name:'Direct Customer', phone:'9876000000' }],
    settings:{ operatingTasks:[] }, tickets:[], deposits:[], followups:[], activities:[],
  });
  const monitorId = 'alerts-monitor', groupJid = 'fixture-members@g.us';
  await call('/api/ws/accounts', { id: monitorId, purpose: 'group-monitor' }, 201);
  const { profile } = await call('/api/ws/group-monitors/profiles', { accountId: monitorId, enabled: true }, 201);
  const { targets: [target] } = await call(`/api/ws/group-monitors/${profile.id}/targets/scan?accountId=${monitorId}`,
    { accountId: monitorId, targets: [{ groupJid, enabled: true }] });
  const observation = await call('/api/ws/ingest/batch', { accountId: monitorId, groupEvents: [{
    profileId: profile.id, targetId: target.id, groupJid, type: 'observed', memberId: '919876000000@c.us',
    source: 'ws-native-group-monitor', sourceEventId: 'alerts-baseline', confidence: 1,
  }] });
  assert.equal(observation.groupEvents.events[0].event.customerId, 'C3');

  const legacyId = 'legacy-vip-conversation';
  const legacyGroup = 'legacy-vip@g.us';
  const now = new Date().toISOString();
  const db = new DatabaseSync(path.join(data, 'workspace.sqlite'));
  try {
    db.prepare('INSERT INTO ws_conversations(id,account_id,external_id,title,data_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?)')
      .run(legacyId, 'default', legacyGroup, 'Historical Group', JSON.stringify({ conversationType: 'vip_group', vipGroup: true }), now, now);
    const analysis = db.prepare('INSERT INTO ws_ai_analyses(id,account_id,conversation_id,result_json,confidence,created_at,updated_at) VALUES(?,?,?,?,?,?,?)');
    const alert = db.prepare('INSERT INTO ws_followup_alerts(id,account_id,conversation_id,analysis_id,alert_key,priority,reason,followup_time,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)');
    for (const [memberId, senderId] of [['C1', '919876543210@c.us'], ['C2', '911111111111@c.us']]) {
      const analysisId = 'legacy-analysis-' + memberId;
      const memberIdentity = { senderId, identitySource: 'sender-jid', trusted: true };
      const result = { summary: 'Historical member analysis', memberIdentity, transcriptInfo: { memberScoped: true, memberIdentity },
        followupStrategy: { shouldFollowUp: true, priorityScore: 90, reason: 'Historical suggestion' } };
      analysis.run(analysisId, 'default', legacyId, JSON.stringify(result), 0.9, now, now);
      alert.run('legacy-alert-' + memberId, 'default', legacyId, analysisId, 'legacy-alert:' + senderId, 'overdue', 'Historical suggestion', '2020-01-01', 'open', now, now);
    }
  } finally { db.close(); }

  const direct = await call('/api/ws/conversations', { externalId: '9876000000', title: 'Direct Customer',
    conversationType: 'direct', unreadCount: 0, data: { conversationType: 'direct', historyLoaded: true,
      historyFingerprint: 'direct-history', lastMessageFingerprint: 'direct-history', directionVersion: 4 } });
  const directAnalysis = await call('/api/ws/analyses', { conversationId: direct.id, result: {
    summary: 'Direct customer asks for a call', confidence: 0.9, transcriptInfo: { sourceFingerprint: 'direct-history', directionVersion: 4 },
    followupStrategy: { shouldFollowUp: true, priorityScore: 75, reason: 'Customer requested a call', bestTime: '2020-01-01' },
  }, confidence: 0.9 });
  const directSync = await call('/api/ws/crm-sync', { reviewed:true, conversationId: direct.id, analysisId: directAnalysis.id });
  assert.equal(directSync.customer.id, 'C3');

  const state = await call('/api/state');
  state.settings.operatingTasks.push(...['C1', 'C2'].map(customerId => ({
    id: 'legacy-task-' + customerId, customerId, aiGenerated: true, wsAccountId: 'default',
    wsConversationId: legacyId, wsAnalysisId: 'legacy-analysis-' + customerId, status: 'open', done: false, due: '2020-01-01',
  })));
  await call('/api/state', state);
  const active = await call('/api/ws/followup-alerts?allAccounts=1&limit=10');
  assert.deepEqual(active.alerts.map(item => item.customerId), ['C3'], 'historical group-member alerts cannot become active ordinary follow-ups');

  const groupAction = await call('/api/ws/followup-action', { taskId: 'legacy-task-C2', action: 'complete', result: 'Synthetic contact' }, 422);
  assert.equal(groupAction.code, 'WS_GROUP_EXCLUDED');
  const groupAlert = await call('/api/ws/followup-alerts', { id: 'legacy-alert-C2', status: 'done' }, 422);
  assert.equal(groupAlert.code, 'WS_GROUP_EXCLUDED');
  const after = await call('/api/state');
  assert.deepEqual(after.settings.operatingTasks.filter(item => item.id.startsWith('legacy-task-')).map(item => [item.customerId, item.status]),
    [['C1', 'open'], ['C2', 'open']], 'rejected old group action cannot mutate either member task');
  assert.equal(after.followups.length, 0, 'group action cannot count as a completed contact');
  const persistedAlerts = inspect(connection => connection.prepare("SELECT id,status FROM ws_followup_alerts WHERE conversation_id=? ORDER BY id").all(legacyId));
  assert.deepEqual(persistedAlerts.map(item => [item.id, item.status]), [['legacy-alert-C1', 'open'], ['legacy-alert-C2', 'open']]);
  const backup = await call('/api/ws/export');
  assert.deepEqual(backup.analyses.filter(item => item.conversationId === legacyId).map(item => item.id).sort(), ['legacy-analysis-C1', 'legacy-analysis-C2'],
    'the ordinary workflow excludes old group automation while preserving both historical analyses in export');
  console.log('WS follow-up boundaries: historical group-member alerts remain inert, direct monitored customer remains eligible');
} finally { await stop(); rmSync(data, { recursive:true, force:true }); } })().catch(error => { console.error(error); process.exitCode = 1; });
