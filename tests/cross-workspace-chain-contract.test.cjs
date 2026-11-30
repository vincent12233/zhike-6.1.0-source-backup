'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { test } = require('node:test');
const { createWsCaptureSidecar } = require('./helpers/ws-capture-sidecar-fixture.cjs');

const repo = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(repo, relative), 'utf8');
const app = read('resources/app/app.js');
const server = read('resources/app/server.mjs');
const operations = read('resources/app/modules/operations-ui.js');
const smartImport = read('resources/app/modules/smart-import.js');
const businessRules = require('../resources/app/modules/business-rule-core.js');

// One customer master owns every downstream business record.  The records
// remain separate and link back by customerId instead of copying customers.
assert.match(app, /customerTimeline\(customer\)[\s\S]*state\.followups\.filter\(related\)[\s\S]*state\.tickets\.filter\(related\)[\s\S]*state\.deposits\.filter\(related\)[\s\S]*state\.registrations\.filter\(related\)/);
assert.match(app, /state\.registrations\.unshift\(record\);c\.registration='已报名'/);
// The common record contains template-literal expressions before customerId,
// so do not stop the contract scan on the first interpolation brace.
assert.match(app, /common=\{[\s\S]{0,900}?customerId:c\.id/);
assert.match(app, /normalizeTicketRecord\(\{\.\.\.common/);
assert.match(app, /state\.deposits\.unshift\(record\)/);
assert.equal(businessRules.BUSINESS_RULES.customerMaster.aiMayCreate, false);
assert.equal(businessRules.BUSINESS_RULES.import.phoneRegistryUsesAi, false);

// Runtime projection: the settings taxonomy must stamp the same stable source
// identity through the customer master and every independent business ledger.
const definitions = businessRules.reconcileSourceDefinitions(
  [],
  ['单导', 'Facebook广告'],
  ['WhatsApp群粉'],
  {},
);
const linkedWorkspace = {
  customers: [{
    id: 'C-chain', source: 'WhatsApp群粉', channel: 'WhatsApp群粉',
    statusHistory: [
      { id: 'joined', type: 'joined', to: '已进群', source: 'WhatsApp群粉', date: '2026-11-12', at: '2026-11-12T08:00:00.000Z' },
      { id: 'left', type: 'left', to: '已退群', source: 'WhatsApp群粉', date: '2026-11-13', at: '2026-11-13T08:00:00.000Z' },
    ],
  }],
  tickets: [{ id: 'T-chain', customerId: 'C-chain', channel: 'WhatsApp群粉' }],
  deposits: [{ id: 'D-chain', customerId: 'C-chain', channel: 'WhatsApp群粉' }],
  registrations: [{ id: 'R-chain', customerId: 'C-chain', source: 'WhatsApp群粉' }],
};
assert.ok(businessRules.stampSourceReferences(linkedWorkspace, definitions, {}) > 0);
const linkedSourceId = linkedWorkspace.customers[0].sourceId;
assert.ok(linkedSourceId);
assert.equal(linkedWorkspace.customers[0].channelId, linkedSourceId);
assert.equal(linkedWorkspace.tickets[0].channelId, linkedSourceId);
assert.equal(linkedWorkspace.deposits[0].channelId, linkedSourceId);
assert.equal(linkedWorkspace.registrations[0].sourceId, linkedSourceId);
const membershipLedger = businessRules.buildGroupMembershipLedger(linkedWorkspace.customers, [], definitions, {});
assert.deepEqual(membershipLedger.map(event => event.type), ['joined', 'left']);
assert.ok(membershipLedger.every(event => event.customerId === 'C-chain' && event.sourceId === linkedSourceId));

const taskProjection = [
  { id: 'old', customerId: 'C-chain', aiGenerated: true, status: 'open', updatedAt: '2026-11-12T08:00:00.000Z' },
  { id: 'new', customerId: 'C-chain', aiGenerated: true, status: 'open', updatedAt: '2026-11-13T08:00:00.000Z' },
];
const dedupedTasks = businessRules.dedupeActiveFollowupTasks(taskProjection);
assert.equal(dedupedTasks.kept.length, 1);
assert.equal(dedupedTasks.kept[0].id, 'new');
assert.equal(taskProjection[0].status, 'dismissed');

// Settings are the authoritative taxonomy for import, group ledgers and all
// linked records.  A settings change must invalidate caches and notify every
// dependent importer rather than leaving page-local copies behind.
assert.match(app, /stampSourceReferences\(\{customers:state\.customers,tickets:state\.tickets,deposits:state\.deposits,registrations:state\.registrations\}/);
assert.match(app, /buildGroupMembershipLedger\(state\.customers/);
assert.match(app, /new CustomEvent\('zhike:option-lists-changed'/);
assert.match(app, /window\.addEventListener\('zhike:option-lists-changed',exposeImportSourceCatalog\)/);
assert.match(smartImport, /classifyImportRow/);

// WS intelligence may only enrich an independently matched existing customer.
// It then writes the shared task collection consumed by Home and Operations.
assert.match(server, /const tasks = state\.settings\.operatingTasks/);
assert.match(server, /writeState\(state, false\)/);
assert.match(app, /\/api\/ws\/followup-alerts\?allAccounts=1&limit=5/);
assert.match(operations, /\/api\/ws\/followup-action/);
assert.match(app, /new CustomEvent\('zhike:followups-changed'\)/);
assert.match(app, /state\.view==='home'\)scheduleHomeWsFollowups\(\);else if\(state\.view==='operations'\)/);

// Completing the task is the only point at which an actual follow-up record is
// written and the same customer master gets lastFollow / due for every view.
assert.match(server, /action === 'complete' && !result/);
assert.match(server, /state\.followups\.unshift\(followup\)/);
assert.match(server, /customer\.lastFollow = now\.slice\(0, 10\)/);
assert.match(server, /if \(followup\.nextDate\) customer\.due = followup\.nextDate/);

// Mutations must return through the single renderer so navigation counts,
// 6.0 workspace shells, lists and statistics refresh together.  Directly
// repainting only the registration table caused stale counts and removed the
// linked 6.0 control deck.
assert.match(app, /save-registration[\s\S]{0,1600}state\.view='registrations';render\(\)/);
assert.match(app, /deleteRegistrationRecord[\s\S]{0,1600}render\(\);toast\('报名记录已删除'\)/);
assert.match(app, /registration-page'\)\{state\.registrationPage[^}]*render\(\)/);
assert.equal((app.match(/renderRegistrations\(\)/g) || []).length, 2,
  'registration renderer may only be declared and called by the shared render switch');

// Backup restore must not be able to create orphaned downstream records or
// AI tasks.  A present customerId is valid only when its customer master is
// part of the same backup (deleted masters are still valid restore targets).
assert.match(app, /\['tickets','deposits','followups','registrations'\][\s\S]{0,500}!ids\.has\(customerId\)/);
assert.match(app, /const operatingTasks=backup\.settings\?\.operatingTasks[\s\S]{0,500}!ids\.has\(String\(task\.customerId\)\)/);

// Explicit registration/follow-up file rows must not disappear after the
// classifier: both are independent ledgers linked to the same customer ID.
assert.match(app, /newRegistrations=\[\],newFollowups=\[\]/);
assert.match(app, /type==='registration'[\s\S]{0,800}newRegistrations\.push\(record\)/);
assert.match(app, /type==='followup'[\s\S]{0,900}newFollowups\.push\(record\)/);
assert.match(app, /state\.registrations=\[\.\.\.newRegistrations,\.\.\.state\.registrations\]/);
assert.match(app, /state\.followups=\[\.\.\.newFollowups,\.\.\.state\.followups\]/);
assert.match(app, /registrationCount:newRegistrations\.length,followupCount:newFollowups\.length/);
assert.match(app, /currentStatus=inputOption\('statuses',normalizedStatus\),normalizedCustomerStatus=statuses\.includes\(currentStatus\)\?currentStatus:''/, 'business-row status must not leak into the customer group-status field');
assert.match(app, /shouldReviewSource\?\.\(sourceReview,\{existingCustomer:Boolean\(existingCustomer\),recordType:classification\.type\}\)/, 'a uniquely matched business row may inherit its existing customer source instead of being rejected');
assert.match(app, /inheritedBusinessSource=existingCustomer&&classification\.type!=='customer'/);
assert.match(app, /for\(const customer of \[\.\.\.state\.customers,\.\.\.newCustomers\]\)[\s\S]{0,220}customerPhoneKeys\(customer\)/, 'the business pass must link phone, rawPhone and legacyPhones through one canonical index');
assert.match(app, /kind==='registration'[\s\S]{0,500}record\?\.externalRef\|\|record\?\.tradeRef[\s\S]{0,260}clean\(record\?\.note\)/, 'registration dedupe must preserve distinct same-day activities while still rejecting exact replays');
assert.match(app, /type==='registration'[\s\S]{0,800}externalRef,tradeRef,createdAt/, 'stable registration references must survive import');
test('importing newer and older follow-ups preserves the manual phase and projects the latest dates', () => {
  const vm = require('node:vm');
  const customer = { phase:'暂停跟进', lastFollow:'2026-10-01', due:'2026-10-04' };
  const runtime = { window:{}, customer, followupKeys:new Set(), newFollowups:[],
    rememberCustomer:()=>{}, businessRecordSignature:record=>record.id };
  vm.createContext(runtime);
  vm.runInContext(smartImport,runtime);
  const line = app.split(/\r?\n/).find(line=>line.includes("if(!followupKeys.has(businessRecordSignature(record,'followup')))"));
  assert.ok(line,'run the import projection including its replay guard');
  for(const [id,date,nextDate] of [['new','2026-11-07','2026-11-12'],['old','2026-10-06','2026-10-09'],['new','2026-11-07','2026-11-12']]){
    Object.assign(runtime,{date,nextDate,record:{id,date,nextDate}});
    vm.runInContext(line,runtime);
    assert.deepEqual(customer,{phase:'暂停跟进',lastFollow:'2026-11-07',due:'2026-11-12'});
  }
  assert.deepEqual(runtime.newFollowups.map(r=>r.id),['new','old']);
});

// A soft-deleted customer retains all downstream records for restoration.
// Diagnostics must distinguish that valid hidden master from a genuinely
// missing customer instead of reporting false orphan anomalies.
assert.match(server, /const customerIds\s*=\s*new Set\(\(state\?\.customers \|\| \[\]\)\.filter\(Boolean\)\.map\(customer => String\(customer\.id\)\)\)/);
assert.match(server, /!customerIds\.has\(String\(row\.customerId\)\)/);
assert.doesNotMatch(server, /const activeIds\s*=.*?[\r\n]+\s*const orphaned/s);

test('The Sidecar carries approved dedicated membership through ordinary analysis, CRM, and the shared follow-up task', async t => {
  const fixture = await createWsCaptureSidecar({ nativeParent: true });
  t.after(fixture.close);
  async function request(route, body, { status = 200, native = false, method = body === undefined ? 'GET' : 'POST', version } = {}) {
    const result = await fixture.request(route, { body, method, native,
      headers: version === undefined ? undefined : { 'x-state-version': version } });
    assert.equal(result.status, status, `${route}: ${JSON.stringify(result.body)}`);
    return result.body;
  }
  const state = () => request('/api/state');
  const alerts = async () => (await request('/api/ws/followup-alerts?allAccounts=1&limit=5')).alerts;
  const accountId = 'synthetic-chain-ordinary';
  const monitorId = 'synthetic-chain-monitor';
  const customerId = 'C-synthetic-chain';
  const phone = '9876543291';
  const peer = `91${phone}@c.us`;
  const groupJid = '12035550091@g.us';
  const observedAt = '2026-11-14T11:00:00.000Z';
  const occupationStatement = 'I work as an engineer.';
  const manualCustomer = { id: customerId, name: 'Operator-maintained name', phone, occupation: '',
    source: 'Operator-maintained source', lastFollow: '2026-11-01', due: '2099-02-01' };
  await request('/api/state', { customers: [manualCustomer], settings: { operatingTasks: [] }, followups: [] },
    { method: 'PUT', version: (await state()).version });
  await request('/api/ws/accounts', { id: accountId, purpose: 'ordinary' }, { status: 201 });
  await request('/api/ws/accounts', { id: monitorId, purpose: 'group-monitor' }, { status: 201 });
  const ordinary = { accountId, modulePurpose: 'ordinary', sessionId: 'synthetic-chain-ordinary-session' };
  const monitor = { accountId: monitorId, modulePurpose: 'group-monitor', sessionId: 'synthetic-chain-monitor-session' };
  async function capture(scope, packetId, captureScope, content) {
    const { authority } = await request('/api/ws/ingest/authority', { ...scope, action: 'acquire' }, { native: true });
    const { scan } = await request('/api/ws/ingest/scan', { ...authority, scanId: packetId }, { native: true });
    const result = await request('/api/ws/ingest/batch', {
      ...scan, packetId, protocol: 'zhike.ws.ingest.batch.v2', connectorId: 'desktop-webview2', scope: captureScope,
      capturedAt: observedAt, chunkCount: 1, chunkIndex: 0, final: true, messages: [], checkpoints: [], groupEvents: [], ...content,
    }, { native: true });
    assert.equal(result.receipt.complete, true);
    return result;
  }
  await request('/api/ws/conversations', { accountId, externalId: peer, conversationType: 'direct' });
  await capture({ ...ordinary, kind: 'direct-visible', conversationKey: peer }, 'chain-visible', 'visible-authorized-content',
    { messages: [{ conversationKey: peer, conversationType: 'direct', externalMessageId: 'synthetic-chain-received',
      body: `${occupationStatement} Please follow up about my preferences.`, direction: 'incoming', directionSource: 'class-message-in' }] });
  const { conversations: [conversation] } = await request(`/api/ws/conversations?accountId=${accountId}`);
  const scope = { accountId, conversationId: conversation.id };
  const eligibilityRoute = `/api/ws/analysis-eligibility?${new URLSearchParams(scope)}`;
  assert.equal((await request(eligibilityRoute)).code, 'WS_HISTORY_INCOMPLETE', 'a visible message does not attest complete history');

  // Model an existing, independently verified history from a supported prior
  // capture. The normal V2 visible adapter cannot promote itself to this state.
  const sourceFingerprint = 'a'.repeat(64);
  const db = new DatabaseSync(fixture.databasePath);
  try {
    db.prepare(`UPDATE ws_conversations SET unread_count=0, data_json=json_set(data_json, '$.historyLoaded', json('true'),
      '$.historyFingerprint', ?, '$.lastMessageFingerprint', ?, '$.directionVersion', 4) WHERE id=? AND account_id=?`)
      .run(sourceFingerprint, sourceFingerprint, conversation.id, accountId);
  } finally { db.close(); }

  await capture({ ...monitor, kind: 'group-catalog', conversationKey: '' }, 'chain-group', 'background-collector',
    { checkpoints: [{ conversationKey: groupJid, conversationType: 'group', displayName: 'Synthetic group',
      adapterId: 'web-dom-controls', adapterVersion: 1, identityEvidence: 'owned-row-jid', coverage: 'page-list-scanned' }] });
  const { profile } = await request(`/api/ws/group-monitors/profiles?accountId=${monitorId}`, { accountId: monitorId, enableVerifiedGroups: [groupJid] });
  const [target] = profile.targets;
  const beforeObservation = await state();
  const observed = await capture({ ...monitor, kind: 'group-members', conversationKey: groupJid, profileId: profile.id,
    targetId: target.id, targetGrantEpoch: target.targetGrantEpoch }, 'chain-verified-presence', 'background-collector',
    { groupEvents: [{ accountId: monitorId, groupJid, profileId: profile.id, targetId: target.id, memberId: peer,
      type: 'observed', observedAt, source: 'ws-native-group-monitor', sourceEventId: 'chain-observed', confidence: 1 }] });
  const { event } = observed.groupEvents.events[0];
  assert.deepEqual([event.status, event.customerId, event.data.candidateCustomerId], ['pending', '', customerId]);
  assert.deepEqual(await state(), beforeObservation, 'raw group observation must not change CRM, tasks, or contacts');
  assert.equal((await request(eligibilityRoute)).code, 'WS_CUSTOMER_LINK_PENDING');
  const result = { summary: 'Synthetic manual analysis', confidence: 0.98, nextStep: 'Confirm preferences', followupTime: '2099-02-02',
    followupStrategy: { shouldFollowUp: true, priorityScore: 80, reason: 'Customer requested follow-up' },
    transcriptInfo: { sourceFingerprint, directionVersion: 4 }, profileFacts: { occupation: {
      value: 'engineer', state: 'known', confidence: 0.98, evidence: occupationStatement, sourceRole: 'customer',
    } } };
  assert.equal((await request('/api/ws/analyses', { ...scope, result }, { status: 422 })).code, 'WS_CUSTOMER_LINK_PENDING');
  const approved = await request(`/api/ws/group-monitors/${profile.id}/events/${event.id}/resolve?accountId=${monitorId}`,
    { accountId: monitorId, customerId, lock: true });
  assert.deepEqual([approved.event.status, approved.event.customerId], ['applied', customerId]);
  assert.equal((await request(eligibilityRoute)).customerId, customerId);
  const approvedState = await state();
  const analysis = await request('/api/ws/analyses', { ...scope, result });
  assert.equal(analysis.result.crmCustomerId, customerId);
  const beforeReview = await state();
  assert.deepEqual(beforeReview, approvedState, 'saving the analysis alone cannot change CRM or generate a follow-up');
  assert.deepEqual(await alerts(), []);
  const sync = { ...scope, analysisId: analysis.id };
  assert.equal((await request('/api/ws/crm-sync', sync, { status: 409, version: beforeReview.version })).code, 'AI_REVIEW_REQUIRED');
  assert.deepEqual(await state(), beforeReview);

  const reviewed = await request('/api/ws/crm-sync', { ...sync, reviewed: true }, { version: beforeReview.version });
  assert.equal(reviewed.created, false);
  assert.ok(reviewed.task?.id);
  assert.equal(reviewed.followup?.status, 'planned');
  const planned = await state();
  assert.deepEqual(planned.customers.map(({ id, name, phone, occupation, source, lastFollow, due }) =>
    ({ id, name, phone, occupation, source, lastFollow, due })), [{ ...manualCustomer, occupation: 'engineer' }]);
  assert.deepEqual(planned.followups, []);
  assert.deepEqual(planned.settings.operatingTasks.map(task => [task.id, task.customerId, task.wsAccountId, task.wsConversationId]),
    [[reviewed.task.id, customerId, accountId, conversation.id]]);
  assert.deepEqual((await alerts()).map(alert => [alert.customerId, alert.accountId, alert.conversationId]), [[customerId, accountId, conversation.id]]);
  const complete = { ...scope, customerId, taskId: reviewed.task.id, action: 'complete' };
  await request('/api/ws/followup-action', complete, { status: 400, version: planned.version });
  assert.deepEqual(await state(), planned);
  await request('/api/ws/followup-action', { ...complete, result: 'Actual synthetic contact', nextDate: '2099-02-03' }, { version: planned.version });
  const completed = await state();
  assert.deepEqual(completed.followups.map(row => [row.customerId, row.taskId, row.result, row.aiGenerated]),
    [[customerId, reviewed.task.id, 'Actual synthetic contact', false]]);
  assert.equal(completed.customers[0].lastFollow, completed.followups[0].date.slice(0, 10));
  assert.equal(completed.customers[0].due, '2099-02-03');
  assert.deepEqual(await alerts(), []);
});

console.log('Cross-workspace static contracts and shared ledger projections passed');
