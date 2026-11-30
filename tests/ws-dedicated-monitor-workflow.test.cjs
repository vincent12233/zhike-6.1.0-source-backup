'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { mkdtempSync, rmSync } = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { observeSidecarStartup, requestWithStartupDiagnostics } = require('./helpers/sidecar-startup-observer.cjs');

const app = path.join(__dirname, '..', 'resources', 'app');
const ordinaryAccount = 'workflow-ordinary';
const monitorAccount = 'workflow-monitor';
const baselinePhone = '9876543220';
const joinedPhone = '9876543221';
const excludedPhone = '9876543222';
const staffPhone = '9876543223';
const day = '2026-11-19';

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const port = server.address().port;
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  return port;
}

async function main() {
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  const token = randomBytes(24).toString('hex');
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'zhike-dedicated-monitor-'));
  const environment = {
    ...process.env,
    TZ: 'UTC',
    ZHIKE_WS_LEGACY_FIXTURE: '1',
    ZHIKE_DATA_DIR: dataDir,
    ZHIKE_PORT: String(port),
    ZHIKE_API_TOKEN: token,
    ZHIKE_SHUTDOWN_TOKEN: token,
    ZHIKE_PARENT_PID: '',
    ZHIKE_GROUP_MANAGER_MODE: '',
    ZHIKE_STAGE3_MOCK: '',
    ZHIKE_AI_PIPELINE_MODE: '',
    ZHIKE_STAGE4_MOCK: '',
    ZHIKE_FENCING_MODE: '',
  };
  let sidecar;

  async function startSidecar() {
    const child = spawn(process.env.ZHIKE_TEST_NODE || process.execPath, ['server.mjs'], {
      cwd: app, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: environment,
    });
    sidecar = { child, closed: new Promise(resolve => child.once('close', resolve)) };
    const observation = observeSidecarStartup(child, { secrets: [token] });
    const health = await requestWithStartupDiagnostics(() => request('/api/health'), observation);
    assert.equal(health.status, 200);
  }

  async function stopSidecar() {
    if (!sidecar) return;
    const { child, closed } = sidecar;
    if (child.exitCode === null && child.signalCode === null) {
      await api('/api/shutdown', { method: 'POST', headers: { 'x-zhike-shutdown-token': token } }).catch(() => {});
      let timeout;
      try { await Promise.race([closed, new Promise(resolve => { timeout = setTimeout(resolve, 5000); })]); }
      finally { clearTimeout(timeout); }
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }
    await closed;
    sidecar = undefined;
  }

  async function request(route, { method = 'GET', body, headers } = {}) {
    const response = await fetch(origin + route, {
      method,
      headers: { origin, 'x-zhike-api-token': token, 'content-type': 'application/json', ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    return { status: response.status, ok: response.ok, body: await response.json() };
  }

  async function api(route, init) {
    const result = await request(route, init);
    assert.ok(result.ok, `${init?.method || 'GET'} ${route} returned ${result.status}: ${JSON.stringify(result.body)}`);
    return result.body;
  }

  const post = (route, body) => api(route, { method: 'POST', body });
  const exclusions = '/api/ws/group-exclusions';
  const monitorProfiles = '/api/ws/group-monitors/profiles';
  const readCustomers = async () => (await api('/api/state')).customers;
  const readSummary = () => api(`/api/ws/group-membership-summary?date=${day}`);

  try {
    await startSidecar();

    for (const [id, purpose] of [[ordinaryAccount, 'ordinary'], [monitorAccount, 'group-monitor']]) {
      const { account } = await post('/api/ws/accounts', { id, displayName: id, purpose });
      assert.equal(account.purpose, purpose);
      assert.equal(account.settings.autoAnalysisEnabled, false, 'analysis starts disabled for every account');
    }
    const ordinaryProfile = await request(monitorProfiles, { method: 'POST', body: { accountId: ordinaryAccount, enabled: true } });
    assert.equal(ordinaryProfile.status, 409, 'ordinary accounts cannot create a monitor seat');

    const version = (await api('/api/state/version')).version;
    await api('/api/state', {
      method: 'PUT',
      headers: { 'x-state-version': version },
      body: {
        schemaVersion: 4,
        customers: [{ id: 'existing-staff', name: '合成员工', phone: staffPhone, status: '未进群', deleted: false }],
        settings: { operatingTasks: [] },
        activities: [], tickets: [], deposits: [], followups: [], registrations: [], phoneRegistry: [],
        batchOperations: [], importIssues: [], savedViews: [], channelAliases: {},
      },
    });

    const entries = [
      { phone: `+91 ${excludedPhone}`, name: '内部成员', note: '导入测试' },
      { phone: staffPhone, name: '已有员工' },
      { phone: excludedPhone, name: '重复格式' },
      { phone: '无法识别', name: '无效号码' },
    ];
    const preview = await post(exclusions, { entries, preview: true });
    assert.deepEqual([preview.added, preview.duplicates, preview.invalid], [2, 1, 1]);
    assert.deepEqual((await api(exclusions)).entries, [], 'preview must leave the saved list unchanged');
    assert.deepEqual((await api(exclusions)).audit, [], 'preview must not invent a rule change');
    await post(exclusions, { entries });
    await post(exclusions, { entries: [{ phone: excludedPhone, name: '内部成员' }] });
    const exclusionState = await api(exclusions);
    const savedExclusions = exclusionState.entries;
    assert.equal(savedExclusions.length, 2, 'alternate formatting must not create a duplicate exclusion');
    assert.deepEqual(exclusionState.audit.map(item => item.phone).sort(), [excludedPhone, staffPhone].sort());
    assert.ok(exclusionState.audit.every(item => item.action === 'add' && item.actor === 'local-user'));
    assert.ok(exclusionState.audit.every(item => !('name' in item) && !('note' in item)), 'history must not retain name or note copies');
    const auditFixture = new DatabaseSync(path.join(dataDir, 'workspace.sqlite'));
    try {
      auditFixture.exec("CREATE TRIGGER fail_exclusion_audit BEFORE INSERT ON ws_group_exclusion_audit BEGIN SELECT RAISE(ABORT, 'synthetic audit failure'); END");
      const refusedAdd = await request(exclusions, { method: 'POST', body: { entries: [{ phone: '9876543288' }] } });
      assert.equal(refusedAdd.status, 400);
      const refusedRemove = await request(`${exclusions}/${excludedPhone}`, { method: 'DELETE' });
      assert.equal(refusedRemove.status, 400);
      assert.deepEqual(await api(exclusions), exclusionState, 'rule mutation and its history must roll back together');
    } finally {
      auditFixture.exec('DROP TRIGGER fail_exclusion_audit');
      auditFixture.close();
    }

    const { profile } = await post(monitorProfiles, { accountId: monitorAccount, enabled: true });
    const accountQuery = `accountId=${monitorAccount}`;
    const monitor = `/api/ws/group-monitors/${profile.id}`;
    const { targets } = await post(`${monitor}/targets/scan?${accountQuery}`, {
      accountId: monitorAccount,
      targets: [
        { groupJid: '12030001@g.us', groupName: '合成甲群', sourceId: 'source-a', channelName: '渠道甲', enabled: true },
        { groupJid: '12030002@g.us', groupName: '合成乙群', sourceId: 'source-b', channelName: '渠道乙', enabled: true },
      ],
    });
    const targetA = targets.find(row => row.groupJid === '12030001@g.us');
    const targetB = targets.find(row => row.groupJid === '12030002@g.us');
    assert.ok(targetA && targetB);

    function event(target, phone, type, sourceEventId, minute) {
      const time = `${day}T12:${String(minute).padStart(2, '0')}:00.000Z`;
      return {
        accountId: monitorAccount, profileId: profile.id, targetId: target.id, groupJid: target.groupJid,
        memberId: `91${phone}@s.whatsapp.net`, memberPhone: phone, memberName: '合成成员',
        type, sourceEventId, eventAt: time, observedAt: time, confidence: 0.99, source: 'ws-native-group-monitor',
      };
    }

    async function ingest(groupEvents, accountId = monitorAccount) {
      const result = await post('/api/ws/ingest/batch', {
        protocol: 'zhike.ws.ingest.batch.v1', accountId, scope: 'background-group-monitor',
        capturedAt: groupEvents[0].observedAt, groupEvents, messages: [], checkpoints: [],
      });
      return result.groupEvents;
    }

    const conversationKey = `91${baselinePhone}@c.us`;
    const receivedText = '我做数据工程师。我的昵称是临时名。请明天联系我。';
    const sentText = '我在东京。';
    const history = await post('/api/ws/ingest/batch', {
      protocol: 'zhike.ws.ingest.batch.v1', accountId: ordinaryAccount, scope: 'read-history',
      capturedAt: `${day}T11:30:00.000Z`,
      checkpoints: [{
        conversationKey, conversationType: 'direct', displayName: '合成私聊',
        coverage: 'read-history-full', historyLoaded: true, historyMessageCount: 2,
        unreadCount: 0, lastMessageFingerprint: 'workflow-history', directionVersion: 4, directionUnresolvedCount: 0,
      }],
      messages: [{
        conversationKey, conversationType: 'direct', externalMessageId: 'workflow-message',
        body: receivedText, direction: 'incoming', directionSource: 'class-message-in', order: 1,
        sentAt: `${day}T11:00:00.000Z`, timestampSource: 'whatsapp-preamble',
      }, {
        conversationKey, conversationType: 'direct', externalMessageId: 'workflow-reply',
        body: sentText, direction: 'outgoing', directionSource: 'class-message-out', order: 2,
        sentAt: `${day}T11:01:00.000Z`, timestampSource: 'whatsapp-preamble',
      }],
    });
    assert.equal(history.accepted, 2);
    const { conversations } = await api(`/api/ws/conversations?accountId=${ordinaryAccount}`);
    const conversation = conversations.find(row => row.externalId === conversationKey);
    assert.ok(conversation?.data.historyLoaded);
    const eligibilityRoute = `/api/ws/analysis-eligibility?accountId=${ordinaryAccount}&conversationId=${conversation.id}`;
    const candidateRoute = `/api/ws/analysis-candidates?accountId=${ordinaryAccount}`;
    const beforeLink = await api(eligibilityRoute);
    assert.equal(beforeLink.eligible, false, 'ordinary history alone does not establish CRM eligibility');
    assert.equal(beforeLink.code, 'WS_CUSTOMER_LINK_PENDING');
    assert.deepEqual((await api(candidateRoute)).candidates, []);

    const firstObservation = event(targetA, baselinePhone, 'observed', 'baseline-a', 0);
    const wrongAccount = await ingest([{ ...firstObservation, accountId: ordinaryAccount }], ordinaryAccount);
    assert.equal(wrongAccount.ignored, 1);
    assert.equal(wrongAccount.events[0].reason, 'group-monitor-account-required');

    const baseline = await ingest([
      firstObservation,
      event(targetB, baselinePhone, 'observed', 'baseline-b', 0),
      event(targetA, excludedPhone, 'observed', 'baseline-excluded', 0),
      event(targetA, staffPhone, 'observed', 'baseline-staff', 0),
    ]);
    assert.equal(baseline.ignored, 2);
    assert.equal(baseline.events.filter(item => item.reason === 'group-member-excluded').length, 2);
    const afterBaseline = await readCustomers();
    assert.equal(afterBaseline.length, 2, 'only one CRM customer is created across both groups');
    const baselineCustomer = afterBaseline.find(row => row.phone === baselinePhone);
    assert.ok(baselineCustomer);
    assert.equal(baselineCustomer.groupMemberships.filter(row => row.status === '在群').length, 2);
    assert.equal(afterBaseline.find(row => row.id === 'existing-staff').deleted, false, 'excluding staff must preserve their customer record');
    const directoryQuery = new URLSearchParams({ accountId: monitorAccount, groupJid: targetA.groupJid });
    const { members } = await api(`/api/ws/group-manager/members?${directoryQuery}`);
    for (const phone of [excludedPhone, staffPhone]) {
      const row = members.find(member => member.memberPhone === phone);
      assert.ok(row, 'excluded observations remain visible in the raw member directory');
      assert.deepEqual([row.isExcluded, row.status, row.customerId], [true, 'excluded', '']);
    }
    const baselineSummary = await readSummary();
    assert.equal(baselineSummary.recentEvents.length, 0, 'initial observations must not create historical join events');
    assert.deepEqual(baselineSummary.groups.map(group => group.eventJoined), [0, 0]);
    assert.equal(baselineSummary.customers.filter(row => row.customerId === baselineCustomer.id).length, 1);

    const eligibility = await api(eligibilityRoute);
    assert.equal(eligibility.eligible, true, JSON.stringify(eligibility));
    assert.equal(eligibility.customerId, baselineCustomer.id, 'ordinary chat links to the same customer as the monitor baseline');
    const profilePhone = '9876543228';
    const phoneEditState = await api('/api/state');
    await api('/api/state', {
      method: 'PUT', headers: { 'x-state-version': phoneEditState.version },
      body: { ...phoneEditState, customers: phoneEditState.customers.map(row => row.id === baselineCustomer.id
        ? { ...row, phone: profilePhone, rawPhone: profilePhone } : row) },
    });
    const editedState = await api('/api/state');
    assert.equal(editedState.customers.find(row => row.id === baselineCustomer.id).phone, profilePhone);
    const createIdentityChat = (externalId, extra = {}) => post('/api/ws/conversations', {
      accountId: ordinaryAccount, externalId, title: '合成身份私聊', conversationType: 'direct', unreadCount: 0,
      data: { historyLoaded: true, historyFingerprint: 'scope-proof-' + externalId,
        lastMessageFingerprint: 'scope-proof-' + externalId, directionVersion: 4 },
      ...extra,
    });
    const requestEligibility = id => api(`/api/ws/analysis-eligibility?accountId=${ordinaryAccount}&conversationId=${id}`);
    const unobserved = await createIdentityChat(`91${profilePhone}@s.whatsapp.net`);
    const unobservedEligibility = await requestEligibility(unobserved.id);
    assert.equal(unobservedEligibility.eligible, false, 'changing a shared CRM phone does not verify an unobserved WhatsApp peer');
    assert.equal(unobservedEligibility.code, 'WS_CUSTOMER_LINK_PENDING');
    const unobservedJob = await request('/api/ws/ai-jobs', { method: 'POST', body: {
      accountId: ordinaryAccount, conversationId: unobserved.id, idempotencyKey: 'unobserved-profile-phone',
    } });
    assert.equal(unobservedJob.status, 422);
    assert.equal(unobservedJob.body.code, 'WS_CUSTOMER_LINK_PENDING');
    assert.deepEqual(await api('/api/state'), editedState);
    const observedAlias = await createIdentityChat(`91${baselinePhone}@s.whatsapp.net`);
    const oldNumber = await requestEligibility(observedAlias.id);
    assert.equal(oldNumber.code, 'WS_CUSTOMER_IDENTITY_CONFLICT',
      'an old roster phone alone cannot prove that the reassigned peer is still the same person');
    assert.equal(oldNumber.eligible, false);
    const explicitBinding = await createIdentityChat(unobserved.externalId, { customerId: baselineCustomer.id, bindingSource: 'manual' });
    assert.equal((await requestEligibility(explicitBinding.id)).customerId, baselineCustomer.id,
      'separately verified manual conversation binding remains possible');
    await api('/api/state', {
      method: 'PUT', headers: { 'x-state-version': editedState.version },
      body: { ...editedState, customers: phoneEditState.customers },
    });
    assert.deepEqual((await api(candidateRoute)).candidates, [], 'CRM eligibility does not enable automatic analysis');
    const optedIn = await request(`/api/ws/accounts/${ordinaryAccount}`, { method: 'PATCH', body: { autoAnalysisEnabled: true } });
    assert.equal(optedIn.status, 409);
    assert.equal(optedIn.body.code, 'AI_AUTOMATION_FROZEN');
    assert.deepEqual((await api(candidateRoute)).candidates, []);
    assert.deepEqual((await api(`/api/ws/analysis-candidates?accountId=${monitorAccount}`)).candidates, []);

    const manualName = '人工确认姓名';
    const state = await api('/api/state');
    await api('/api/state', {
      method: 'PUT', headers: { 'x-state-version': state.version },
      body: { ...state, customers: state.customers.map(row => row.id === baselineCustomer.id ? { ...row, name: manualName } : row) },
    });
    const jobs = '/api/ws/ai-jobs';
    const jobInput = {
      accountId: ordinaryAccount, conversationId: conversation.id, idempotencyKey: 'synthetic-analysis',
      payload: { customerId: baselineCustomer.id, sourceFingerprint: eligibility.sourceFingerprint },
    };
    const stale = await request(jobs, {
      method: 'POST', body: { ...jobInput, payload: { ...jobInput.payload, sourceFingerprint: 'previous-history' } },
    });
    assert.equal(stale.body.code, 'WS_ANALYSIS_SCOPE_STALE');
    const { job } = await post(jobs, jobInput);
    assert.equal((await post(jobs, jobInput)).job.id, job.id, 'same customer and history enqueue once');
    const otherConversation = await post('/api/ws/conversations', {
      accountId: ordinaryAccount, externalId: 'workflow-existing-manual-chat', title: '合成历史私聊',
      conversationType: 'direct', customerId: baselineCustomer.id, bindingSource: 'manual', unreadCount: 0,
      data: { historyLoaded: true, directionVersion: 4, historyFingerprint: eligibility.sourceFingerprint,
        lastMessageFingerprint: eligibility.sourceFingerprint },
    });
    const otherEligibility = await api(`/api/ws/analysis-eligibility?accountId=${ordinaryAccount}&conversationId=${otherConversation.id}`);
    assert.equal(otherEligibility.customerId, baselineCustomer.id);
    assert.equal(otherEligibility.sourceFingerprint, eligibility.sourceFingerprint);
    const differentChat = await request(jobs, {
      method: 'POST', body: { ...jobInput, conversationId: otherConversation.id },
    });
    assert.equal(differentChat.status, 422, 'a matching fingerprint cannot reuse a different conversation job');
    assert.equal(differentChat.body.code, 'WS_ANALYSIS_SCOPE_STALE');
    let claim = await post(jobs, { accountId: ordinaryAccount, action: 'claim', jobId: job.id });
    assert.equal(claim.claimed, true);
    assert.equal((await post(jobs, { accountId: ordinaryAccount, action: 'claim', jobId: job.id })).claimed, false);
    const beforeAuthorityChanges = await api('/api/state');
    const accountRoute = `/api/ws/accounts/${ordinaryAccount}`;
    const analysisRoute = `/api/ws/analyses?accountId=${ordinaryAccount}&conversationId=${conversation.id}`;
    for (const [revoked, restored] of [
      [{ purpose: 'group-monitor' }, { purpose: 'ordinary' }],
      [{ enabled: false }, { enabled: true }],
    ]) {
      const previousLease = claim.job.leaseToken;
      const progress = await post(jobs, { accountId: ordinaryAccount, action: 'checkpoint', jobId: job.id,
        leaseToken: previousLease, completedChunks: 1, chunkCount: 2, result: { summary: '已撤销的分段结果' } });
      assert.equal(progress.job.payload.checkpoint.completedChunks, 1);
      await api(accountRoute, { method: 'PATCH', body: revoked });
      await api(accountRoute, { method: 'PATCH', body: restored });
      const lateCompletion = await request('/api/ws/analyses', { method: 'POST', body: {
        accountId: ordinaryAccount, conversationId: conversation.id, jobId: job.id, leaseToken: previousLease,
        result: { summary: '过期授权下的返回结果', confidence: 0.99,
          transcriptInfo: { sourceFingerprint: eligibility.sourceFingerprint, directionVersion: 4 } },
      } });
      assert.equal(lateCompletion.status, 409, 'a claimed job does not inherit restored account authorization');
      assert.equal(lateCompletion.body.code, 'AI_JOB_LEASE_STALE');
      assert.equal((await api(analysisRoute)).total, 0, 'a stale lease cannot save its result');
      assert.deepEqual(await api('/api/state'), beforeAuthorityChanges, 'a stale lease must leave CRM and reminders unchanged');
      const retry = await post(jobs, jobInput);
      assert.equal(retry.job.id, job.id, 'an explicit retry reuses the durable scoped job');
      assert.equal(retry.job.payload.checkpoint, undefined, 'the old authorization cannot carry partial analysis into the new claim');
      claim = await post(jobs, { accountId: ordinaryAccount, action: 'claim', jobId: job.id });
      assert.equal(claim.claimed, true);
      assert.notEqual(claim.job.leaseToken, previousLease);
    }
    const expiredLease = await request(jobs, {
      method: 'POST', body: { accountId: ordinaryAccount, action: 'checkpoint', jobId: job.id, leaseToken: 'old-worker' },
    });
    assert.equal(expiredLease.body.code, 'AI_JOB_LEASE_STALE');

    const modelFact = (value, evidence) => ({ state: 'known', value, evidence, confidence: 0.99, sourceRole: 'customer' });
    const unboundAnalysis = await request('/api/ws/analyses', {
      method: 'POST', body: {
        accountId: ordinaryAccount, conversationId: conversation.id, jobId: job.id, leaseToken: claim.job.leaseToken,
        result: { confidence: 0.99, summary: '缺少分析依据版本', profileFacts: { occupation: modelFact('数据工程师', '我做数据工程师') } },
      },
    });
    assert.equal(unboundAnalysis.status, 422, 'an analysis with an omitted source fingerprint cannot complete its job');
    assert.equal(unboundAnalysis.body.code, 'WS_ANALYSIS_SCOPE_STALE');
    const failedCompletion = await request('/api/ws/analyses', {
      method: 'POST', body: {
        accountId: ordinaryAccount, conversationId: conversation.id, jobId: job.id, leaseToken: claim.job.leaseToken,
        errorMessage: '合成提供商在分段时失败',
        result: { confidence: 0.99, transcriptInfo: { sourceFingerprint: eligibility.sourceFingerprint, directionVersion: 4 } },
      },
    });
    assert.equal(failedCompletion.status, 422, 'a provider failure cannot complete a job');
    assert.equal(failedCompletion.body.code, 'WS_ANALYSIS_FAILED');
    const analysis = await post('/api/ws/analyses', {
      accountId: ordinaryAccount, conversationId: conversation.id, jobId: job.id, leaseToken: claim.job.leaseToken,
      result: {
        confidence: 0.99,
        transcriptInfo: { sourceFingerprint: eligibility.sourceFingerprint, directionVersion: 4 },
        profileFacts: {
          occupation: modelFact('数据工程师', '我做数据工程师'),
          age: modelFact(72, '请明天联系我'),
          future_plans: modelFact('买房', '我计划买房'),
          name: modelFact('临时名', '我的昵称是临时名'),
          country: modelFact('虚构地点', '消息中没有的国家'),
          origin: modelFact('东京', sentText),
        },
        followupStrategy: { shouldFollowUp: true, reason: '客户希望稍后联系', bestTime: '2099-01-01' },
      },
    });
    assert.equal(analysis.job.status, 'completed');
    assert.equal(analysis.result.crmCustomerId, baselineCustomer.id);
    assert.equal(analysis.result.profileFacts.age.value, 72, 'unproven candidate remains reviewable as analysis evidence');
    const previewDatabase = new DatabaseSync(path.join(dataDir, 'workspace.sqlite'));
    try {
      previewDatabase.prepare(`INSERT INTO ws_messages(id,account_id,conversation_id,external_id,direction,original_text,data_json,created_at,updated_at)
        VALUES(?,?,?,?,'receive',?,?,?,?)`).run('workflow-preview', ordinaryAccount, conversation.id, 'workflow-preview-message',
        '我计划买房。', '{"previewOnly":true}', day, day);
    } finally { previewDatabase.close(); }
    let beforeReview = await api('/api/state');
    for (const approval of [{ analysisId: analysis.id }, { reviewed: true }]) {
      const denied = await request('/api/ws/crm-sync', {
        method: 'POST', headers: { 'x-state-version': beforeReview.version },
        body: { accountId: ordinaryAccount, conversationId: conversation.id, ...approval },
      });
      assert.equal(denied.status, 409);
      assert.equal(denied.body.code, 'AI_REVIEW_REQUIRED');
    }
    assert.deepEqual(await api('/api/state'), beforeReview, 'manual review gate must reject incomplete approval before changing CRM or tasks');
    const syncInput = { accountId: ordinaryAccount, conversationId: conversation.id, analysisId: analysis.id, reviewed: true };
    const conversationQuery = new URLSearchParams({ accountId: ordinaryAccount, conversationId: conversation.id });
    const messagesRoute = `/api/ws/messages?${conversationQuery}`;
    const analysesRoute = `/api/ws/analyses?${conversationQuery}`;
    const savedMessages = await api(messagesRoute);
    const savedAnalyses = await api(analysesRoute);
    const moved = await api('/api/state', { method:'PUT', headers:{ 'x-state-version':beforeReview.version },
      body:{ ...beforeReview, customers:beforeReview.customers.map(customer => customer.id === baselineCustomer.id
        ? { ...customer, phone:profilePhone, rawPhone:profilePhone } : customer) } });
    const stoppedReview = await request('/api/ws/crm-sync', { method:'POST',
      headers:{ 'x-state-version':moved.version }, body:syncInput });
    assert.equal(stoppedReview.status, 422);
    assert.equal(stoppedReview.body.code, 'WS_CUSTOMER_IDENTITY_CONFLICT');
    const afterMove = await api('/api/state');
    assert.equal(afterMove.customers.find(customer => customer.id === baselineCustomer.id).phone, profilePhone);
    assert.equal(afterMove.customers.find(customer => customer.id === baselineCustomer.id).occupation,
      beforeReview.customers.find(customer => customer.id === baselineCustomer.id).occupation);
    assert.deepEqual(await api(messagesRoute), savedMessages);
    assert.deepEqual(await api(analysesRoute), savedAnalyses);
    await api('/api/state', { method:'PUT', headers:{ 'x-state-version':afterMove.version }, body:beforeReview });
    beforeReview = await api('/api/state');
    const conflictDb = new DatabaseSync(path.join(dataDir, 'workspace.sqlite'));
    try {
      const add = conflictDb.prepare(`INSERT INTO crm_identity_conflicts
        (id,canonical_phone,customer_ids_json,created_at,updated_at) VALUES(?,?,?,?,?)`);
      add.run('different-customer', joinedPhone, JSON.stringify(['unrelated-customer']), day, day);
      assert.deepEqual(await api(eligibilityRoute), eligibility, 'unrelated conflicts do not stall a verified chat');
      for (const [id, number, involved] of [
        ['disputed-current-phone', baselinePhone, []],
        ['disputed-master-id', '9876500100', [baselineCustomer.id]],
      ]) {
        add.run(id, number, JSON.stringify(involved), day, day);
        const disputed = await api(eligibilityRoute);
        assert.equal(disputed.eligible, false);
        assert.equal(disputed.code, 'WS_CUSTOMER_IDENTITY_CONFLICT');
        const held = await request('/api/ws/crm-sync', { method:'POST',
          headers:{ 'x-state-version':beforeReview.version }, body:syncInput });
        assert.equal(held.status, 422);
        assert.equal(held.body.code, disputed.code);
        assert.deepEqual(await api('/api/state'), beforeReview);
        assert.deepEqual(await api(messagesRoute), savedMessages);
        assert.deepEqual(await api(analysesRoute), savedAnalyses);
        conflictDb.prepare("UPDATE crm_identity_conflicts SET status='resolved' WHERE id=?").run(id);
        assert.deepEqual(await api(eligibilityRoute), eligibility, 'resolution restores the same verified association');
      }
    } finally { conflictDb.close(); }
    const lateExclusion = await post(exclusions, { entries: [{ phone: `+91 ${baselinePhone}`, name: '后来登记的联系人' }] });
    assert.equal(lateExclusion.added, 1);
    assert.equal(lateExclusion.entries[0].phone, baselinePhone);
    const excludedEligibility = await api(eligibilityRoute);
    assert.equal(excludedEligibility.eligible, false);
    assert.equal(excludedEligibility.code, 'WS_CUSTOMER_EXCLUDED');
    const blockedActions = [
      [jobs, { ...jobInput, idempotencyKey: 'excluded-analysis' }],
      ['/api/ws/analyses', { accountId: ordinaryAccount, conversationId: conversation.id, result: analysis.result }],
      ['/api/ws/crm-sync', syncInput],
    ];
    for (const [route, body] of blockedActions) {
      const result = await request(route, { method: 'POST', headers: { 'x-state-version': beforeReview.version }, body });
      assert.equal(result.status, 422);
      assert.equal(result.body.code, 'WS_CUSTOMER_EXCLUDED');
    }
    assert.deepEqual(await api('/api/state'), beforeReview, 'the whitelist cannot change the existing CRM or follow-up history');
    assert.deepEqual(await api(messagesRoute), savedMessages, 'the whitelist preserves prior chat messages');
    assert.deepEqual(await api(analysesRoute), savedAnalyses, 'the whitelist preserves prior approved or pending analyses');
    await api(`${exclusions}/${encodeURIComponent(lateExclusion.entries[0].id)}`, { method: 'DELETE' });
    assert.deepEqual(await api(eligibilityRoute), eligibility, 'removing the whitelist entry restores the existing trusted association');

    const failedAnalysis = await post('/api/ws/analyses', {
      accountId: ordinaryAccount, conversationId: conversation.id, result: analysis.result, errorMessage: '合成提供商在分段时失败',
    });
    // Simulate a retained pre-upgrade record that never recorded a transcript version.
    const legacyId = 'legacy-unbound-workflow-analysis';
    const database = new DatabaseSync(path.join(dataDir, 'workspace.sqlite'));
    try {
      const oldResult = { ...analysis.result };
      delete oldResult.transcriptInfo;
      database.prepare(`INSERT INTO ws_ai_analyses(id,account_id,conversation_id,result_json,confidence,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?)`).run(legacyId, ordinaryAccount, conversation.id, JSON.stringify(oldResult), 0.99, day, day);
    } finally { database.close(); }
    const retained = await api(analysesRoute);
    assert.ok(retained.analyses.some(row => row.id === legacyId), 'old analysis stays readable as historical evidence');
    const beforeUnsafeApproval = await api('/api/state');
    for (const [analysisId, code] of [[legacyId, 'WS_ANALYSIS_SCOPE_STALE'], [failedAnalysis.id, 'WS_ANALYSIS_FAILED']]) {
      const unsafe = await request('/api/ws/crm-sync', {
        method: 'POST', headers: { 'x-state-version': beforeUnsafeApproval.version }, body: { ...syncInput, analysisId },
      });
      assert.equal(unsafe.status, 409, 'unversioned and failed analyses cannot write a customer or reminder');
      assert.equal(unsafe.body.code, code);
      assert.deepEqual(await api('/api/state'), beforeUnsafeApproval);
    }

    const syncAnalysis = async () => api('/api/ws/crm-sync', {
      method: 'POST', headers: { 'x-state-version': (await api('/api/state/version')).version },
      body: syncInput,
    });
    const synced = await syncAnalysis();
    assert.equal(synced.customer.occupation, '数据工程师', 'a received message grounds a missing CRM fact');
    assert.notEqual(synced.customer.age, 72, 'an exact but unrelated customer quote cannot ground the asserted age');
    assert.notEqual(synced.customer.future_plans, '买房', 'list preview text is not customer-stated transcript evidence');
    assert.equal(synced.customer.name, manualName, 'AI cannot replace an existing manually entered name');
    assert.notEqual(synced.customer.country, '虚构地点', 'a quotation absent from the transcript cannot ground a fact');
    assert.notEqual(synced.customer.origin, '东京', 'operator-side messages cannot ground customer facts');
    assert.ok(synced.task?.id);
    const replaySync = await syncAnalysis();
    assert.equal(replaySync.duplicate, true);
    assert.equal(replaySync.task?.id, synced.task.id, 'analysis retry reuses the same follow-up task');
    await post(jobs, { accountId: ordinaryAccount, action: 'sync-complete', jobId: job.id, analysisId: analysis.id });
    assert.deepEqual((await api(candidateRoute)).candidates, [], 'completed CRM synchronization removes the candidate from the queue');

    const firstJoin = event(targetA, joinedPhone, 'joined', 'live-join', 1);
    assert.equal((await ingest([firstJoin])).applied, 1);
    assert.equal((await ingest([firstJoin])).deduplicated, 1, 'identical source event must not count twice');
    assert.equal((await ingest([{ ...firstJoin, sourceEventId: 'duplicate-live-join' }])).deduplicated, 1, 'active member cannot rejoin until leaving');
    assert.equal((await ingest([event(targetA, excludedPhone, 'joined', 'excluded-live-join', 1)])).ignored, 1);
    assert.equal((await ingest([event(targetA, joinedPhone, 'left', 'live-left', 2)])).applied, 1);
    assert.equal((await ingest([event(targetA, joinedPhone, 'joined', 'live-rejoin', 3)])).applied, 1);
    assert.equal((await ingest([event(targetA, baselinePhone, 'removed', 'live-removed', 4)])).applied, 1);

    const current = await readCustomers();
    assert.equal(current.length, 3);
    const joinedCustomer = current.find(row => row.phone === joinedPhone);
    assert.equal(joinedCustomer.groupMemberships[0].status, '在群');
    const conflictingBinding = await createIdentityChat(`91${joinedPhone}@c.us`, {
      customerId: baselineCustomer.id, bindingSource: 'manual',
    });
    const conflict = await requestEligibility(conflictingBinding.id);
    assert.equal(conflict.eligible, false, 'a manual binding cannot silently override a different observed customer');
    assert.equal(conflict.code, 'WS_CUSTOMER_LINK_AMBIGUOUS');
    assert.equal(current.find(row => row.id === baselineCustomer.id).groupMemberships.filter(row => row.status === '在群').length, 1);
    assert.equal(current.some(row => row.phone === excludedPhone), false);

    const summary = await readSummary();
    const groupA = summary.groups.find(group => group.groupJid === targetA.groupJid);
    const groupB = summary.groups.find(group => group.groupJid === targetB.groupJid);
    assert.deepEqual([groupA.members, groupA.joined, groupA.left], [2, 1, 1], 'group A has one active and one departed customer');
    assert.deepEqual([groupB.members, groupB.joined, groupB.left], [1, 1, 0], 'removal from group A leaves the same customer active in group B');
    assert.deepEqual([groupA.eventJoined, groupA.eventLeft, groupA.eventRemoved], [2, 1, 1]);
    assert.deepEqual([groupB.eventJoined, groupB.eventLeft, groupB.eventRemoved], [0, 0, 0]);
    assert.deepEqual([summary.daily.joined, summary.daily.left, summary.daily.removed], [2, 1, 1]);
    assert.deepEqual(summary.daily.channels, [{ source: '渠道甲', joined: 2, left: 1, removed: 1 }]);
    assert.equal(summary.recentEvents.length, 4);
    assert.deepEqual(summary.customers.filter(row => row.customerId === baselineCustomer.id), [{ customerId: baselineCustomer.id, status: '在群' }]);

    const removable = savedExclusions.find(row => row.name === '内部成员');
    assert.ok(removable);
    await api(`${exclusions}/${encodeURIComponent(removable.id)}`, { method: 'DELETE' });
    assert.deepEqual((await api(exclusions)).entries.map(row => row.name), ['已有员工']);
    const removalAudit = (await api(exclusions)).audit;
    assert.equal(removalAudit.filter(item => item.phone === removable.phone && item.action === 'remove').length, 1);
    await api(`${exclusions}/${encodeURIComponent(removable.id)}`, { method: 'DELETE' });
    assert.deepEqual((await api(exclusions)).audit, removalAudit, 'replaying an absent removal must not invent another change');

    const profileRoute = `${monitor}?${accountQuery}`;
    const readMonitorHealth = async () => (await api(`${monitor}/health?${accountQuery}`)).health;
    const readMonitor = async () => {
      const { profiles: [listed] } = await api(`${monitorProfiles}?${accountQuery}`);
      const { profile: detail, health } = await api(profileRoute);
      const directHealth = await readMonitorHealth();
      assert.equal(listed.id, profile.id);
      assert.equal(listed.status, detail.status);
      assert.equal(health.status, detail.status);
      assert.equal(directHealth.status, detail.status);
      for (const view of [listed, health, directHealth]) assert.equal(view.lastHeartbeatAt, detail.lastHeartbeatAt);
      return detail;
    };
    // Synthetic observations use each Sidecar process's clock for its liveness cutoff.
    const observedBeforeRestart = { ...firstJoin, observedAt: (await readMonitorHealth()).checkedAt };
    assert.equal((await ingest([observedBeforeRestart])).deduplicated, 1);
    const running = await readMonitor();
    assert.equal(running.status, 'running');
    assert.ok(running.lastHeartbeatAt);
    await stopSidecar();
    await startSidecar();
    assert.deepEqual((await api(exclusions)).audit, removalAudit, 'global rule history must survive restart independently of monitor state');

    const awaitingObservation = await readMonitor();
    assert.equal(awaitingObservation.status, 'starting', 'a persisted heartbeat cannot establish liveness after restart');
    assert.equal(awaitingObservation.enabled, true);
    assert.deepEqual(awaitingObservation.targets, running.targets);
    assert.equal(awaitingObservation.lastHeartbeatAt, running.lastHeartbeatAt, 'the previous heartbeat remains available as history');
    assert.equal((await ingest([observedBeforeRestart])).deduplicated, 1);
    const queuedObservation = { ...event(targetB, joinedPhone, 'observed', 'queued-before-restart', 5),
      observedAt: observedBeforeRestart.observedAt };
    assert.equal((await ingest([queuedObservation])).applied, 1, 'the previous process may have left an unprocessed valid membership event');
    const afterOldReplay = await readMonitor();
    assert.equal(afterOldReplay.status, 'starting', 'processing an old queued event cannot resume monitoring');
    assert.equal(afterOldReplay.lastHeartbeatAt, running.lastHeartbeatAt);
    const freshObservation = { ...observedBeforeRestart, observedAt: (await readMonitorHealth()).checkedAt };
    assert.equal((await ingest([freshObservation])).deduplicated, 1);
    const resumed = await readMonitor();
    assert.equal(resumed.status, 'running', 'a fresh native observation resumes monitoring even if the membership was already stored');
    assert.ok(resumed.lastHeartbeatAt > running.lastHeartbeatAt);
    assert.deepEqual((await readSummary()).daily, summary.daily, 'refreshing liveness cannot double count membership events');

    console.log('dedicated monitor workflow: roles, exclusions, baseline, transitions, metrics, ordinary CRM link and restart liveness passed');
  } finally {
    await stopSidecar();
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
