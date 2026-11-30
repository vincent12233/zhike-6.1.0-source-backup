'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {DatabaseSync} = require('node:sqlite');
const {createWsCaptureSidecar} = require('./helpers/ws-capture-sidecar-fixture.cjs');
const now='2026-11-27T10:00:00.000Z';
async function fixture(t) {
  const host=await createWsCaptureSidecar({captureEnabled:false,legacyMocks:true});
  let db;
  t.after(async () => {
    try { db?.close(); } finally { await host.close(); }
  });
  const call=host.request, state={schemaVersion:4,customers:[
    {id:'main',name:'人工主档',phone:'9876543210',note:'主档人工备注',manualLocks:{name:true},manualLockedFields:['name'],deleted:false,tags:['main'],statusHistory:[{id:'h1',status:'在群',source:'A'}]},
    {id:'old',name:'历史姓名',phone:'+91 98765 43210',note:'历史长备注'.repeat(500),deleted:true,deletedAt:now,manualLockedFields:['age'],tags:['old'],statusHistory:[{id:'h2',status:'已退群',source:'B'}]},
  ],tickets:[{id:'ticket',customerId:'old',amount:30,note:'原票据'}],deposits:[],followups:[],registrations:[],phoneRegistry:[],activities:[],batchOperations:[],settings:{operatingTasks:[{id:'manual-task',customerId:'old',aiGenerated:false},{id:'ai-task',customerId:'old',aiGenerated:true,status:'open',done:false}]},savedViews:[],channelAliases:{},importIssues:[],qualityDecisions:{}};
  const init=await call('/api/state',{method:'POST',headers:{'x-state-version':''},body:state}); assert.equal(init.status,200,JSON.stringify(init.body));
  db=new DatabaseSync(host.databasePath);
  function insert(table,row) { const keys=Object.keys(row); db.prepare(`INSERT INTO ${table}(${keys.join(',')}) VALUES(${keys.map(()=>'?').join(',')})`).run(...keys.map(k=>row[k])); }
  insert('ws_accounts',{id:'other',purpose:'group-monitor',created_at:now,updated_at:now});
  for (const [id,account] of [['conv','default'],['conv2','other']]) {
    insert('ws_conversations',{id,account_id:account,external_id:'919876543210@c.us',customer_id:'old',title:'原会话',created_at:now,updated_at:now});
    insert('ws_messages',{id:'msg-'+id,account_id:account,conversation_id:id,external_id:'orig-'+id,direction:'receive',original_text:'原始私聊',created_at:now,updated_at:now});
    insert('customer_group_memberships',{id:'member-'+id,account_id:account,group_jid:'12345@g.us',customer_id:'old',member_jid:'919876543210@c.us',member_phone:'9876543210',status:'在群',source_label:'原来源-'+account,manual_locked:1,created_at:now,updated_at:now});
  }
  insert('ws_group_members',{id:'wm',account_id:'other',group_jid:'12345@g.us',member_jid:'919876543210@c.us',data_json:'{"customerId":"old","source":"original"}',created_at:now,updated_at:now});
  insert('ai_customer_field_evidence',{id:'ev',customer_id:'old',analysis_id:'analysis-old',field_name:'age',value_json:'42',source_text:'本人42岁',created_at:now,updated_at:now});
  insert('hot_chat_profiles',{id:'profile-old',customer_id:'old',account_id:'other',conversation_id:'conv2',manual_locked:1,created_at:now,updated_at:now});
  insert('hot_chat_profile_fields',{id:'field',profile_id:'profile-old',field_key:'age',value_json:'42',manual_locked:1,created_at:now,updated_at:now});
  insert('hot_chat_events',{id:'hot-event',profile_id:'profile-old',customer_id:'old',account_id:'other',conversation_id:'conv2',event_type:'manual_update',payload_json:'{"customerId":"old"}',created_at:now});
  insert('ai_jobs',{id:'job',account_id:'default',conversation_id:'conv',customer_id:'',idempotency_key:'merge-job',payload_json:'{"customerId":"old","sourceFingerprint":"original-proof"}',status:'running',lease_token:'original-lease',next_attempt_at:'',created_at:now,updated_at:now});
  insert('ai_crm_suggestions',{id:'suggestion',account_id:'default',customer_id:'old',job_id:'job',field_name:'age',candidate_value_json:'42',source_evidence:'本人42岁',idempotency_key:'suggestion-key',created_at:now,updated_at:now});
  insert('customer_delete_requests',{id:'purge-request',customer_id:'old',mode:'purge',confirmation_token_hash:'old-token',requested_at:now,created_at:now});
  const version=async()=>String((await call('/api/state/version')).body.version);
  const post=async(action,body,revision)=>call('/api/crm/customer-merges/'+action,{method:'POST',headers:{'x-state-version':revision??await version()},body});
  const preview=async()=>{const result=await post('preview',{survivorId:'main',duplicateId:'old',reason:'核实为同号码历史软删档案'});assert.equal(result.status,200,JSON.stringify(result.body));return result.body;};
  return {host,call,db,state,post,preview,version,insert};
}
test('real reachable historical soft-delete candidates merge atomically, preserving account history and invalidating old AI',async t=>{
  const f=await fixture(t), list=await f.call('/api/crm/customer-merges'); assert.equal(list.body.candidates.length,1);
  const p=await f.preview(); assert.deepEqual(p.preview.blockers,[]); assert.equal(p.preview.counts.ws_conversations,2); assert.ok(p.preview.fieldConflicts.some(c=>c.field==='note'));
  const noConfirm=await f.post('commit',{previewToken:p.previewToken},p.version); assert.equal(noConfirm.status,409);
  const result=await f.post('commit',{previewToken:p.previewToken,confirm:true},p.version); assert.equal(result.status,200,JSON.stringify(result.body));
  const repeat=await f.post('commit',{previewToken:p.previewToken,confirm:true},p.version);assert.equal(repeat.body.idempotent,true);
  const state=(await f.call('/api/state')).body, primary=state.customers.find(c=>c.id==='main'), old=state.customers.find(c=>c.id==='old');
  assert.equal(primary.note,'主档人工备注');assert.equal(old.note,f.state.customers[1].note);assert.equal(old.deleted,true);assert.equal(primary.mergedCustomerSources[0].profile.note,old.note);
  assert.equal(primary.statusHistory.length,2);assert.deepEqual(primary.manualLocks,{name:true});assert.deepEqual(primary.manualLockedFields,['name','age']);assert.equal(state.tickets[0].customerId,'main');
  assert.equal(f.db.prepare("SELECT count(*) n FROM ws_conversations WHERE customer_id='main'").get().n,2);
  assert.equal(f.db.prepare('SELECT count(*) n FROM ws_messages').get().n,2);
  assert.equal(f.db.prepare("SELECT manual_locked FROM hot_chat_profile_fields WHERE id='field'").get().manual_locked,1);
  assert.equal(f.db.prepare("SELECT source_label FROM customer_group_memberships WHERE id='member-conv2'").get().source_label,'原来源-other');
  assert.equal(JSON.parse(f.db.prepare("SELECT data_json FROM ws_group_members WHERE id='wm'").get().data_json).customerId,'main');
  const job=f.db.prepare("SELECT * FROM ai_jobs WHERE id='job'").get();assert.equal(job.status,'cancelled');assert.equal(job.lease_token,'');assert.equal(JSON.parse(job.payload_json).customerId,'old');
  assert.equal(f.db.prepare("SELECT verification_status FROM ai_crm_suggestions WHERE id='suggestion'").get().verification_status,'conflict');
  assert.equal(f.db.prepare("SELECT status FROM customer_delete_requests WHERE id='purge-request'").get().status,'cancelled');
  assert.equal(f.db.prepare('SELECT count(*) n FROM customer_merge_job_invalidations').get().n,1);
  for (const action of ['claim','retry','checkpoint','complete']) {
    const stale=await f.call('/api/ws/ai-pipeline/jobs/job',{method:'POST',body:{action,accountId:'default',leaseToken:'original-lease'}});
    assert.equal(stale.body.code,'CRM_MERGE_AI_STALE',JSON.stringify(stale));
  }
  const oldCandidate=await f.call('/api/ws/ai-pipeline/suggestions',{method:'POST',body:{action:'create',customerId:'main',jobId:'job',accountId:'default',candidates:[{fieldName:'age',candidateValue:42,sourceEvidence:'本人42岁'}]}});
  assert.equal(oldCandidate.body.code,'CRM_MERGE_AI_STALE');
  await f.host.restart(); assert.equal((await f.call('/api/crm/customer-merges')).body.merges[0].status,'committed');
});
test('undo compensates only this merge and retains new customers, followups, messages and unrelated manual edits',async t=>{
  const f=await fixture(t),p=await f.preview(), merged=await f.post('commit',{previewToken:p.previewToken,confirm:true},p.version);assert.equal(merged.status,200,JSON.stringify(merged.body));
  const later=(await f.call('/api/state')).body;later.customers.push({id:'new',phone:'9876543211',name:'后来新增'});later.customers.find(c=>c.id==='main').note='后来人工备注';later.followups.push({id:'later-followup',customerId:'main',note:'后来新增跟进'});
  assert.equal((await f.call('/api/state',{method:'PUT',headers:{'x-state-version':later.version},body:later})).status,200);
  f.insert('ws_messages',{id:'later-msg',account_id:'default',conversation_id:'conv',external_id:'later',direction:'receive',original_text:'后来新增私聊',created_at:now,updated_at:now});
  f.insert('ai_jobs',{id:'later-job',account_id:'default',conversation_id:'conv',customer_id:'main',idempotency_key:'later-ai',payload_json:'{"customerId":"main","sourceFingerprint":"later-proof"}',status:'running',lease_token:'later-lease',next_attempt_at:'',created_at:now,updated_at:now});
  const undo=await f.post('undo-preview',{mergeId:merged.body.mergeId,reason:'人工纠正'});assert.equal(undo.status,200);assert.deepEqual(undo.body.preview.blockers,[]);
  const result=await f.post('undo',{previewToken:undo.body.previewToken,confirm:true},undo.body.version);assert.equal(result.status,200,JSON.stringify(result.body));
  const state=(await f.call('/api/state')).body; assert.ok(state.customers.some(c=>c.id==='new'));assert.equal(state.customers.find(c=>c.id==='main').note,'后来人工备注');assert.equal(state.customers.find(c=>c.id==='old').deleted,true);assert.equal(state.followups[0].id,'later-followup');assert.equal(state.tickets[0].customerId,'old');assert.equal(f.db.prepare('SELECT count(*) n FROM ws_messages').get().n,3);
  assert.equal(state.settings.operatingTasks.find(c=>c.id==='ai-task').done,true,'undo never revives stale AI work');
  assert.equal(f.db.prepare("SELECT status FROM ai_jobs WHERE id='later-job'").get().status,'cancelled');
  assert.equal(f.db.prepare("SELECT job_id FROM customer_merge_job_invalidations WHERE job_id='later-job'").get().job_id,'later-job');
  assert.equal(f.db.prepare("SELECT customer_id FROM ai_crm_suggestions WHERE id='suggestion'").get().customer_id,'old');assert.equal(f.db.prepare("SELECT status FROM ai_jobs WHERE id='job'").get().status,'cancelled');
});
test('uniqueness, exclusion, identity and projection conflicts are explicit blockers',async t=>{
  const f=await fixture(t);
  f.insert('ai_customer_field_evidence',{id:'collision',customer_id:'main',analysis_id:'analysis-old',field_name:'age',source_text:'another source',created_at:now,updated_at:now});
  let p=await f.preview();assert.ok(p.preview.blockers.some(b=>b.code==='CRM_MERGE_UNIQUE_CONFLICT'));assert.equal((await f.post('commit',{previewToken:p.previewToken,confirm:true},p.version)).status,409);
  f.db.prepare("DELETE FROM ai_customer_field_evidence WHERE id='collision'").run();
  f.db.prepare("UPDATE customers SET data_json='{}' WHERE id='old'").run();p=await f.preview();assert.ok(p.preview.blockers.some(b=>b.code==='CRM_PROJECTION_CONFLICT'));
  assert.equal((await f.post('preview',{survivorId:'old',duplicateId:'main',reason:'invalid'})).body.code,'CRM_MERGE_SCOPE');
});
test('preview binds state and SQL references; expired token, changed source and undo conflicts fail closed',async t=>{
  const f=await fixture(t);let p=await f.preview();
  f.db.prepare("UPDATE ws_conversations SET title='新人工名称' WHERE id='conv'").run();assert.equal((await f.post('commit',{previewToken:p.previewToken,confirm:true},p.version)).body.code,'CRM_MERGE_REFERENCES_STALE');
  p=await f.preview();f.db.prepare("UPDATE customer_merge_previews SET expires_at='2000-01-01' WHERE committed_at=''").run();assert.equal((await f.post('commit',{previewToken:p.previewToken,confirm:true},p.version)).body.code,'CRM_MERGE_PREVIEW_EXPIRED');
  p=await f.preview();assert.equal((await f.post('commit',{previewToken:p.previewToken,confirm:true},'stale')).body.code,'CRM_STATE_STALE');
  const merged=await f.post('commit',{previewToken:p.previewToken,confirm:true},p.version);assert.equal(merged.status,200);
  const state=(await f.call('/api/state')).body;state.tickets[0].customerId='manual-elsewhere';assert.equal((await f.call('/api/state',{method:'PUT',headers:{'x-state-version':state.version},body:state})).status,200);
  const undo=await f.post('undo-preview',{mergeId:merged.body.mergeId});assert.ok(undo.body.preview.blockers.some(b=>b.code==='CRM_MERGE_UNDO_CHANGED'));assert.equal((await f.post('undo',{previewToken:undo.body.previewToken,confirm:true},undo.body.version)).status,409);
});
test('mid-transaction failure rolls back every reference, ledger, token and state revision; same token remains retryable',async t=>{
  const f=await fixture(t), p=await f.preview(), before=await f.version();
  f.db.exec("CREATE TRIGGER test_merge_failure BEFORE INSERT ON customer_merges BEGIN SELECT RAISE(ABORT,'synthetic failure after ownership changes'); END");
  assert.notEqual((await f.post('commit',{previewToken:p.previewToken,confirm:true},p.version)).status,200);
  assert.equal(await f.version(),before);assert.equal(f.db.prepare("SELECT customer_id FROM ws_conversations WHERE id='conv'").get().customer_id,'old');assert.equal(f.db.prepare("SELECT status FROM ai_jobs WHERE id='job'").get().status,'running');assert.equal(f.db.prepare('SELECT count(*) n FROM customer_merges').get().n,0);assert.equal(f.db.prepare('SELECT count(*) n FROM customer_merge_job_invalidations').get().n,0);
  f.db.exec('DROP TRIGGER test_merge_failure');assert.equal((await f.post('commit',{previewToken:p.previewToken,confirm:true},p.version)).status,200);
});
test('preview and ledger prevent purge or alias resurrection, including whole-state removal and old purge credentials',async t=>{
  const f=await fixture(t),p=await f.preview();
  for (const action of ['purge-request','purge-confirm']) {
    const r=await f.call('/api/data-governance/customers/old/'+action,{method:'POST',headers:{'x-state-version':await f.version()},body:{confirmationToken:'old-token'}});
    assert.equal(r.status,409);assert.equal(r.body.code,'CRM_MERGE_HISTORY_DEPENDENCY');
  }
  const merged=await f.post('commit',{previewToken:p.previewToken,confirm:true},p.version);assert.equal(merged.status,200);
  const original=(await f.call('/api/state')).body;
  const resurrect=structuredClone(original);resurrect.customers.find(c=>c.id==='old').deleted=false;resurrect.customers.find(c=>c.id==='old').phone='8765432109';
  assert.equal((await f.call('/api/state',{method:'PUT',headers:{'x-state-version':original.version},body:resurrect})).body.code,'CRM_MERGE_ALIAS_PROTECTED');
  const removed=structuredClone(original);removed.customers=removed.customers.filter(c=>c.id!=='old');
  assert.equal((await f.call('/api/state',{method:'PUT',headers:{'x-state-version':original.version},body:removed})).body.code,'CRM_MERGE_HISTORY_DEPENDENCY');
});
test('legacy active duplicates and different phones remain rejected rather than relaxing unique identity gates',async t=>{
  const f=await fixture(t), state=(await f.call('/api/state')).body;
  state.customers.find(c=>c.id==='old').deleted=false;
  assert.equal((await f.call('/api/state',{method:'PUT',headers:{'x-state-version':state.version},body:state})).body.code,'CRM_PHONE_CONFLICT');
  state.customers.find(c=>c.id==='old').deleted=true;state.customers.find(c=>c.id==='old').phone='8765432109';
  assert.equal((await f.call('/api/state',{method:'PUT',headers:{'x-state-version':state.version},body:state})).status,200);
  assert.equal((await f.post('preview',{survivorId:'main',duplicateId:'old',reason:'昵称相同'})).body.code,'CRM_MERGE_IDENTITY');
});
test('undo blocks new delivery work, identity conflict and exclusion instead of ignoring safety blockers',async t=>{
  const f=await fixture(t),p=await f.preview(),merged=await f.post('commit',{previewToken:p.previewToken,confirm:true},p.version);assert.equal(merged.status,200);
  f.insert('hot_chat_sync_outbox',{id:'pending-delivery',profile_id:'profile-old',event_id:'hot-event',account_id:'other',status:'pending',created_at:now,updated_at:now});
  let undo=await f.post('undo-preview',{mergeId:merged.body.mergeId});assert.ok(undo.body.preview.blockers.some(b=>b.code==='CRM_MERGE_OUTBOX_PENDING'));
  assert.equal((await f.post('undo',{previewToken:undo.body.previewToken,confirm:true},undo.body.version)).status,409);
  f.db.prepare("UPDATE hot_chat_sync_outbox SET status='sent' WHERE id='pending-delivery'").run();
  f.insert('crm_identity_conflicts',{id:'new-conflict',canonical_phone:'9876543210',customer_ids_json:'["main","old"]',status:'open',created_at:now,updated_at:now});
  undo=await f.post('undo-preview',{mergeId:merged.body.mergeId});assert.ok(undo.body.preview.blockers.some(b=>b.code==='CRM_MERGE_OPEN_IDENTITY_CONFLICT'));
  f.db.prepare("UPDATE crm_identity_conflicts SET status='resolved' WHERE id='new-conflict'").run();
  f.insert('ws_group_exclusions',{phone:'9876543210',name:'',note:'',created_at:now});
  undo=await f.post('undo-preview',{mergeId:merged.body.mergeId});assert.ok(undo.body.preview.blockers.some(b=>b.code==='CRM_MERGE_EXCLUDED'));
});
test('previews retain only scope and digest; expired uncommitted preview cannot permanently block purge',async t=>{
  const f=await fixture(t);await f.preview();
  const saved=f.db.prepare('SELECT plan_json FROM customer_merge_previews').get().plan_json;
  assert.doesNotMatch(saved,/主档人工备注|历史长备注|原始私聊|lease_token|stateChanges|sqlChanges/);
  assert.deepEqual(Object.keys(JSON.parse(saved)).sort(),['createdAt','duplicateId','mergeId','planHash','reason','survivorId'].sort());
  f.db.prepare("UPDATE customer_merge_previews SET expires_at='2000-01-01'").run();
  const r=await f.call('/api/data-governance/customers/old/purge-request',{method:'POST',headers:{'x-state-version':await f.version()},body:{reason:'测试过期预览不占用治理权限'}});
  assert.equal(r.status,200,JSON.stringify(r));
});
test('primary legacy analysis without job and previously completed followup cannot be revived after merge or undo',async t=>{
  const f=await fixture(t),result={crmCustomerId:'main',confidence:0.99,summary:'原历史分析',contact:{name:'人工主档',phone:'9876543210'},profile:{occupation:'旧建议职业'},transcriptInfo:{sourceFingerprint:'history-proof',directionVersion:4,historyComplete:true}};
  f.db.prepare("UPDATE ws_conversations SET customer_id='main',data_json=? WHERE id='conv'").run(JSON.stringify({conversationType:'direct',historyLoaded:true,historyFingerprint:'history-proof',lastMessageFingerprint:'history-proof',directionVersion:4}));
  f.insert('ws_ai_analyses',{id:'legacy-no-job',account_id:'default',conversation_id:'conv',result_json:JSON.stringify(result),confidence:0.99,created_at:now,updated_at:now});
  const state=(await f.call('/api/state')).body;state.settings.operatingTasks.push({id:'primary-old-task',customerId:'main',aiGenerated:true,wsAccountId:'default',wsConversationId:'conv',wsAnalysisId:'legacy-no-job',done:true,status:'done'});
  assert.equal((await f.call('/api/state',{method:'PUT',headers:{'x-state-version':state.version},body:state})).status,200);
  const p=await f.preview(),merged=await f.post('commit',{previewToken:p.previewToken,confirm:true},p.version);assert.equal(merged.status,200);
  const check=async()=>{
    const raw=f.db.prepare("SELECT * FROM ws_ai_analyses WHERE id='legacy-no-job'").get();assert.match(raw.error_message,/CRM_MERGE_SCOPE_CHANGED/);assert.equal(raw.result_json,JSON.stringify(result));
    const sync=await f.call('/api/ws/crm-sync',{method:'POST',headers:{'x-state-version':await f.version()},body:{reviewed:true,conversationId:'conv',analysisId:'legacy-no-job'}});assert.equal(sync.status,409);assert.equal(sync.body.code,'WS_ANALYSIS_FAILED',JSON.stringify(sync));
    const reopen=await f.call('/api/ws/followup-action',{method:'POST',headers:{'x-state-version':await f.version()},body:{action:'reopen',taskId:'primary-old-task',accountId:'default',conversationId:'conv',customerId:'main'}});assert.equal(reopen.status,409);assert.equal(reopen.body.directionInvalidated,true);
  };
  await check();const u=await f.post('undo-preview',{mergeId:merged.body.mergeId}),undone=await f.post('undo',{previewToken:u.body.previewToken,confirm:true},u.body.version);assert.equal(undone.status,200,JSON.stringify(undone));
  // The original trusted membership moves back to the deleted source. A fresh
  // explicit primary membership keeps the isolated source eligible, proving
  // rejection comes from the permanently invalidated result, not no customer.
  f.db.prepare("UPDATE customer_group_memberships SET customer_id='main' WHERE id='member-conv2'").run();
  await check();
});
