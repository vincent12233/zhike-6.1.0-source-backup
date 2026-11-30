'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { DatabaseSync } = require('node:sqlite');
const { dirname, join } = require('node:path');
const { mkdirSync, writeFileSync, readFileSync, rmSync } = require('node:fs');
const { createWsCaptureSidecar } = require('./helpers/ws-capture-sidecar-fixture.cjs');
const { createChatRetention, confirmationText } = require('../resources/app/modules/ws-chat-retention.cjs');
const { readVisibleAnalysisSource } = require('../resources/app/modules/ws-visible-analysis-source.cjs');

const before = '2024-01-01T00:00:00.000Z', old = '2020-01-01T00:00:00.000Z';
const scope = { accountId:'default', before };
const secret = 'SYNTHETIC-RETENTION-ORIGINAL';
const translation = 'SYNTHETIC-RETENTION-TRANSLATION';
async function call(fixture, route, body, { status = 200, version, native = false, method = body === undefined ? 'GET' : 'POST' } = {}) {
  const result = await fixture.request(route, { method, body, native, headers:version === undefined ? {} : { 'x-state-version':String(version) } });
  assert.equal(result.status, status, JSON.stringify(result.body));
  return result.body;
}
function sql(fixture, text, ...args) {
  using db = new DatabaseSync(fixture.databasePath);
  return db.prepare(text).all(...args).map(row => ({ ...row }));
}
async function fixture(t, options) {
  const instance = await createWsCaptureSidecar(options);
  t.after(instance.close);
  const state = { schemaVersion:4, customers:[{ id:'keep-customer',name:'Keep business customer',phone:'12025550101',note:'Keep manual business note' }],
    settings:{ operatingTasks:[] }, activities:[], tickets:[{ id:'keep-ticket',customerId:'keep-customer',note:'Keep verified business history' }],
    deposits:[], followups:[], registrations:[], phoneRegistry:[], batchOperations:[], importIssues:[], savedViews:[], channelAliases:{} };
  await call(instance, '/api/state', state, { method:'PUT', version:'' });
  using db = new DatabaseSync(instance.databasePath);
  db.prepare('UPDATE ws_accounts SET enabled=0 WHERE id=?').run('default');
  db.prepare(`INSERT INTO ws_conversations(id,account_id,external_id,title,customer_id,last_message_text,data_json,created_at,updated_at)
    VALUES('old-chat','default','12025550101@c.us','Synthetic old chat','keep-customer',?,?,?,?)`)
    .run(secret, JSON.stringify({ conversationType:'direct',lastMessagePreview:secret, nested:{ copy:secret },customerBindingSource:'manual',customerMatch:'manual' }), old, old);
  db.prepare(`INSERT INTO ws_messages(id,account_id,conversation_id,external_id,direction,original_text,translated_text,data_json,created_at,updated_at)
    VALUES('old-message','default','old-chat','old-external','receive',?,?,?,?,?)`)
    .run(secret, translation, JSON.stringify({ source:'ws-webview2', nested:{ copiedOriginal:secret }, translationError:translation }), old, old);
  db.prepare('INSERT INTO state_snapshots(created_at,reason,json) VALUES(?,?,?)').run(old,'business history',JSON.stringify(state));
  return instance;
}
const preview = (instance, selected = scope) => call(instance, '/api/ws/chat-retention/preview?' + new URLSearchParams(selected));
async function request(instance, current = null) {
  current ||= await preview(instance);
  const issued = await call(instance, '/api/ws/chat-retention/request', { ...scope, previewFingerprint:current.fingerprint, conversationIds:['old-chat'] }, { version:current.version });
  return { ...issued, version:current.version };
}
const confirmBody = issued => ({ requestId:issued.requestId,confirmationToken:issued.confirmationToken,
  conversationIds:issued.conversationIds, confirmationText, acknowledgeExternalCopies:true });
const rawRows = instance => sql(instance, 'SELECT * FROM ws_messages ORDER BY id');

test('retention preview is read-only, defaults to keeping content and reports exact blocked scope without exposing originals', async t => {
  const instance = await fixture(t), original = rawRows(instance);
  using db = new DatabaseSync(instance.databasePath);
  db.prepare("INSERT INTO ws_messages(id,account_id,conversation_id,external_id,direction,original_text,created_at,updated_at) VALUES('new','default','old-chat','new-external','receive',?,?,?)")
    .run('Newer message', '2025-01-01T00:00:00.000Z', old);
  const allBefore = rawRows(instance), current = await preview(instance);
  assert.equal(current.defaultPolicy, 'retain');
  assert.equal(current.automaticDeletion, false);
  assert.equal(current.rows[0].expiredMessages, 1);
  assert.equal(current.rows[0].retainedMessages, 2);
  assert.equal(current.rows[0].eligible, false);
  assert.match(current.rows[0].blockers.join(' '), /较新/);
  assert.doesNotMatch(JSON.stringify(current), /SYNTHETIC-RETENTION/);
  assert.deepEqual(rawRows(instance), allBefore);
  assert.equal(original[0].original_text, secret);
  await call(instance, '/api/ws/chat-retention/request', { ...scope,previewFingerprint:current.fingerprint,conversationIds:['old-chat'] }, { status:428 });
  await call(instance, '/api/ws/chat-retention/request', { ...scope,previewFingerprint:current.fingerprint,conversationIds:['old-chat'] }, { version:current.version,status:409 });
  await call(instance, '/api/ws/chat-retention/preview?' + new URLSearchParams({ accountId:'missing',before }), undefined, { status:404 });
});

test('confirmed cleanup clears active originals, translations and summaries atomically while retaining CRM, business history and identity tombstones', async t => {
  const instance = await fixture(t);
  const business = await call(instance, '/api/state');
  const customers = sql(instance,'SELECT * FROM customers'), snapshots = sql(instance,'SELECT * FROM state_snapshots');
  const issued = await request(instance);
  assert.equal(rawRows(instance)[0].original_text, secret, 'request alone must never clear text');
  for (const change of [{ confirmationText:'not confirmed' },{ acknowledgeExternalCopies:false },{ conversationIds:['another-chat'] }]) {
    await call(instance, '/api/ws/chat-retention/confirm', { ...confirmBody(issued),...change }, { version:issued.version,status:422 });
  }
  const result = await call(instance, '/api/ws/chat-retention/confirm', confirmBody(issued), { version:issued.version });
  assert.equal(result.clearedMessages, 1);
  assert.equal(result.scope, 'active-database-logical-content');
  const row = rawRows(instance)[0];
  assert.equal(row.id, 'old-message');
  assert.equal(row.external_id, 'old-external');
  assert.equal(row.original_text, '');
  assert.equal(row.translated_text, '');
  assert.equal(row.translation_status, 'skipped');
  assert.doesNotMatch(JSON.stringify(row), /SYNTHETIC-RETENTION/);
  const conversation = sql(instance,'SELECT * FROM ws_conversations WHERE id=?','old-chat')[0];
  assert.equal(conversation.customer_id, 'keep-customer');
  assert.equal(conversation.last_message_text, '');
  assert.doesNotMatch(conversation.data_json, /SYNTHETIC-RETENTION/);
  assert.equal(JSON.parse(conversation.data_json).customerBindingSource, 'manual');
  assert.deepEqual(sql(instance,'SELECT * FROM customers'), customers);
  assert.deepEqual(sql(instance,'SELECT * FROM state_snapshots'), snapshots);
  assert.deepEqual((await call(instance,'/api/state')).tickets, business.tickets);
  const audit = sql(instance,"SELECT * FROM customer_governance_actions WHERE source='chat-retention'");
  assert.equal(audit.length, 1);
  assert.doesNotMatch(JSON.stringify(audit), /SYNTHETIC-RETENTION/);
  await call(instance, '/api/ws/chat-retention/confirm', confirmBody(issued), { version:result.version,status:409 });
  assert.deepEqual((await preview(instance)).rows, []);
  await call(instance, '/api/ws/accounts/default', { enabled:true }, { method:'PATCH' });
  await call(instance, '/api/ws/messages/translate', { accountId:'default',messageId:'old-message',translatedText:translation }, { status:409 });
  await call(instance, '/api/ws/messages', { accountId:'default',conversationId:'old-chat',externalId:'old-external',direction:'receive',originalText:secret,translatedText:translation }, { status:409 });
  await call(instance, '/api/ws/messages/batch', { accountId:'default',conversationId:'old-chat',messages:[{ externalId:'old-external',direction:'receive',originalText:secret }] }, { status:409 });
  assert.equal(rawRows(instance)[0].original_text, '');
});

test('content or dependency changes invalidate confirmation and a failed cleanup rolls back every write', async t => {
  const instance = await fixture(t);
  const issued = await request(instance);
  sql(instance,"UPDATE ws_messages SET original_text='Changed original' WHERE id='old-message' RETURNING id");
  await call(instance,'/api/ws/chat-retention/confirm',confirmBody(issued),{version:issued.version,status:409});
  assert.equal(rawRows(instance)[0].original_text,'Changed original');
  const current = await request(instance);
  using db = new DatabaseSync(instance.databasePath);
  db.exec("CREATE TRIGGER retention_audit_failure BEFORE INSERT ON customer_governance_actions WHEN NEW.source='chat-retention' BEGIN SELECT RAISE(ABORT,'synthetic failure'); END");
  const beforeRows = rawRows(instance), conversation = sql(instance,'SELECT * FROM ws_conversations');
  await call(instance,'/api/ws/chat-retention/confirm',confirmBody(current),{version:current.version,status:400});
  assert.deepEqual(rawRows(instance),beforeRows);
  assert.deepEqual(sql(instance,'SELECT * FROM ws_conversations'),conversation);
  db.exec('DROP TRIGGER retention_audit_failure');
  assert.equal((await call(instance,'/api/ws/chat-retention/confirm',confirmBody(current),{version:current.version})).clearedMessages,1);
});

test('AI evidence, live authority, pending translations and native recovery files block cleanup while external backups are explicitly retained', async t => {
  const instance = await fixture(t), dataDir = dirname(instance.databasePath);
  using db = new DatabaseSync(instance.databasePath);
  db.prepare("INSERT INTO ai_jobs(id,account_id,conversation_id,idempotency_key,payload_json,next_attempt_at,created_at,updated_at) VALUES('job','default','old-chat','job',?,?,?,?)")
    .run(JSON.stringify({ transcript:secret }), old, old, old);
  let current = await preview(instance);
  assert.equal(current.rows[0].eligible,false);
  assert.equal(current.rows[0].dependencies.ai_jobs,1);
  assert.doesNotMatch(JSON.stringify(current),/SYNTHETIC-RETENTION/);
  db.exec("DELETE FROM ai_jobs WHERE id='job'");
  db.exec("UPDATE ws_messages SET translation_status='pending' WHERE id='old-message'");
  assert.match((await preview(instance)).rows[0].blockers.join(' '),/译文/);
  db.exec("UPDATE ws_messages SET translation_status='none' WHERE id='old-message'");
  db.exec("UPDATE ws_accounts SET enabled=1 WHERE id='default'");
  assert.match((await preview(instance)).rows[0].blockers.join(' '),/停用/);
  db.exec("UPDATE ws_accounts SET enabled=0 WHERE id='default'");
  mkdirSync(join(dataDir,'queue'));
  writeFileSync(join(dataDir,'queue','quarantine.json'),JSON.stringify([{payloadJson:secret}]));
  assert.match((await preview(instance)).rows[0].blockers.join(' '),/队列/);
  writeFileSync(join(dataDir,'queue','quarantine.json'),'[]');
  writeFileSync(join(dataDir,'queue','pending.json.corrupt-fixture.json'),secret);
  assert.match((await preview(instance)).rows[0].blockers.join(' '),/恢复文件/);
  rmSync(join(dataDir,'queue','pending.json.corrupt-fixture.json'));
  mkdirSync(join(dataDir,'backups'),{recursive:true});
  writeFileSync(join(dataDir,'backups','synthetic-copy.json'),secret);
  current = await preview(instance);
  assert.equal(current.rows[0].eligible,true);
  assert.equal(current.externalCopies.find(row=>row.directory==='backups').files,1);
  const issued = await request(instance,current);
  writeFileSync(join(dataDir,'queue','pending.json'),'[{"payloadJson":"new pending capture"}]');
  await call(instance,'/api/ws/chat-retention/confirm',confirmBody(issued),{version:issued.version,status:409});
  writeFileSync(join(dataDir,'queue','pending.json'),'[]');
  const fresh = await request(instance);
  await call(instance,'/api/ws/chat-retention/confirm',confirmBody(fresh),{version:fresh.version});
  assert.equal(readFileSync(join(dataDir,'backups','synthetic-copy.json'),'utf8'),secret);
});

test('confirmation expires, exact account scope is required, and service restart cannot reuse a pending token', async t => {
  const instance = await fixture(t);
  using db = new DatabaseSync(instance.databasePath);
  let time = Date.now();
  const retention = createChatRetention({ db,dataDir:dirname(instance.databasePath),getVersion:()=>'fixture-version',bumpVersion:()=>{},clock:()=>time });
  const current = retention.preview(scope);
  const issued = retention.request({...scope,previewFingerprint:current.fingerprint,conversationIds:['old-chat']},'fixture-version');
  time += 900001;
  assert.throws(()=>retention.confirm(confirmBody(issued),'fixture-version'),{code:'CHAT_RETENTION_TOKEN_EXPIRED'});
  const apiCurrent = await preview(instance);
  await call(instance,'/api/ws/chat-retention/request',{...scope,previewFingerprint:apiCurrent.fingerprint,conversationIds:['foreign-account-chat']},{version:apiCurrent.version,status:409});
  const pending = await request(instance);
  await instance.restart();
  await call(instance,'/api/ws/chat-retention/confirm',confirmBody(pending),{version:pending.version,status:409});
  assert.equal(rawRows(instance)[0].original_text,secret);
});

test('native receipts remain audit-only after cleanup, old canonical and alias packets cannot revive previews, and newly observed messages still save', async t => {
  const instance = await fixture(t);
  const authorityScope = { accountId:'default', modulePurpose:'ordinary', kind:'direct-visible', conversationKey:'12025550101@c.us', sessionId:'synthetic-retention-before' };
  const acquire = async value => (await call(instance,'/api/ws/ingest/authority',{...value,action:'acquire'},{native:true})).authority;
  const begin = async (authority, scanId) => (await call(instance,'/api/ws/ingest/scan',{...authority,scanId},{native:true})).scan;
  const packet = (scan, packetId, externalMessageId, body, time = old) => ({...scan,protocol:'zhike.ws.ingest.batch.v2',packetId,
    chunkIndex:0,chunkCount:1,final:true,capturedAt:time,scope:'visible-authorized-content',connectorId:'desktop-webview2',
    checkpoints:[],groupEvents:[],messages:[{accountId:'default',conversationKey:authorityScope.conversationKey,conversationType:'direct',
      externalMessageId,body,direction:'incoming',directionSource:'class-message-in',sentAt:time}] });
  await call(instance,'/api/ws/accounts/default',{enabled:true},{method:'PATCH'});
  const originalGrant = await acquire(authorityScope);
  const originalScan = await begin(originalGrant,'before-cleanup');
  await call(instance,'/api/ws/ingest/batch',packet(originalScan,'before-cleanup','old-external',secret),{native:true});
  await call(instance,'/api/ws/accounts/default',{enabled:false},{method:'PATCH'});
  using db = new DatabaseSync(instance.databasePath);
  db.exec("UPDATE ws_messages SET data_json=json_set(data_json,'$.legacyExternalMessageId','wa-row-legacy','$.canonicalExternalMessageId','old-external') WHERE id='old-message'");
  const receiptBefore = sql(instance,'SELECT * FROM ws_capture_receipts');
  assert.equal(receiptBefore.length,1);
  db.exec("UPDATE ws_capture_authorities SET active=1 WHERE account_id='default'");
  assert.equal((await preview(instance)).rows[0].dependencies.active_capture,1);
  db.exec("UPDATE ws_capture_authorities SET active=0 WHERE account_id='default'");
  db.exec("UPDATE ws_capture_receipts SET receipt_json=json_set(receipt_json,'$.unexpectedOriginal','SYNTHETIC-RETENTION-ORIGINAL')");
  assert.match((await preview(instance)).rows[0].blockers.join(' '),/回执/);
  db.prepare('UPDATE ws_capture_receipts SET receipt_json=?').run(receiptBefore[0].receipt_json);
  const current = await preview(instance);
  assert.equal(current.rows[0].retainedReceipts,1);
  assert.equal(current.rows[0].eligible,true,JSON.stringify(current.rows[0].blockers));
  const issued = await request(instance,current);
  await call(instance,'/api/ws/chat-retention/confirm',confirmBody(issued),{version:issued.version});
  assert.deepEqual(sql(instance,'SELECT * FROM ws_capture_receipts'),receiptBefore);
  assert.equal(readVisibleAnalysisSource(db,db.prepare("SELECT * FROM ws_conversations WHERE id='old-chat'").get()),null);
  const tombstone = JSON.parse(rawRows(instance)[0].data_json);
  assert.equal(tombstone.legacyExternalMessageId,'wa-row-legacy');
  await call(instance,'/api/ws/accounts/default',{enabled:true},{method:'PATCH'});
  for (const externalId of ['old-external','wa-row-legacy']) {
    await call(instance,'/api/ws/messages',{accountId:'default',conversationId:'old-chat',externalId,originalText:secret,direction:'receive'},{status:409});
    await call(instance,'/api/ws/messages/batch',{accountId:'default',conversationId:'old-chat',messages:[{externalId,originalText:secret,direction:'receive'}]},{status:409});
  }
  await call(instance,'/api/ws/conversations',{accountId:'default',externalId:authorityScope.conversationKey,lastMessageText:secret},{status:409});
  await call(instance,'/api/ws/conversations',{accountId:'default',externalId:authorityScope.conversationKey,data:{lastMessagePreview:secret}},{status:409});
  await call(instance,'/api/ws/conversations',{accountId:'default',externalId:'12025550101@s.whatsapp.net',lastMessageText:secret},{status:409});
  const nextGrant = await acquire({...authorityScope,sessionId:'synthetic-retention-after'});
  for (const externalId of ['old-external','wa-row-legacy']) {
    const scan = await begin(nextGrant,'replay-'+externalId);
    await call(instance,'/api/ws/ingest/batch',packet(scan,'replay-'+externalId,externalId,secret),{native:true,status:409});
  }
  assert.equal(sql(instance,"SELECT last_message_text FROM ws_conversations WHERE id='old-chat'")[0].last_message_text,'');
  assert.equal(sql(instance,'SELECT * FROM ws_capture_receipts').length,1,'refused packet and preview must roll back together');
  const freshScan = await begin(nextGrant,'fresh-scan');
  await call(instance,'/api/ws/ingest/batch',packet(freshScan,'fresh-packet','fresh-external','Freshly observed content',new Date().toISOString()),{native:true});
  assert.deepEqual(readVisibleAnalysisSource(db,db.prepare("SELECT * FROM ws_conversations WHERE id='old-chat'").get()).messages.map(row=>row.original_text),['Freshly observed content']);
  assert.equal(rawRows(instance).find(row=>row.id==='old-message').original_text,'');
});

test('list-only checkpoints cannot recreate cleared previews and ledger plus message-only media evidence block accurately', async t => {
  const instance = await fixture(t);
  using db = new DatabaseSync(instance.databasePath);
  db.prepare(`INSERT INTO ws_conversations(id,account_id,external_id,title,data_json,created_at,updated_at)
    VALUES('duplicate-alias','default','12025550101@s.whatsapp.net','Alias','{"conversationType":"direct"}',?,?)`).run(old,old);
  assert.equal((await preview(instance)).rows[0].dependencies.duplicate_peer_conversations,1);
  assert.equal((await preview(instance)).rows[0].eligible,false);
  db.exec("DELETE FROM ws_conversations WHERE id='duplicate-alias'");
  db.prepare(`INSERT INTO customer_merges(id,survivor_id,duplicate_id,canonical_phone,reason,status,changes_json,created_at)
    VALUES('merge','keep-customer','other-customer','12025550101','synthetic','undone',?,?)`).run(JSON.stringify({original:secret}),old);
  assert.equal((await preview(instance)).rows[0].dependencies.customer_merges,1);
  db.exec("DELETE FROM customer_merges WHERE id='merge'");
  db.prepare(`INSERT INTO customer_merge_previews(token_hash,operation,merge_id,state_version,plan_json,expires_at,created_at)
    VALUES('preview','merge','merge','version',?,?,?)`).run(JSON.stringify({rows:[{id:'old-chat',data:{copied:secret}}]}),old,old);
  assert.equal((await preview(instance)).rows[0].dependencies.merge_previews,1);
  db.prepare("UPDATE customer_merge_previews SET plan_json=? WHERE token_hash='preview'").run(JSON.stringify({mergeId:'merge',createdAt:old,
    survivorId:'keep-customer',duplicateId:'other-customer',reason:'人工确认重复客户',planHash:'a'.repeat(64)}));
  assert.equal((await preview(instance)).rows[0].dependencies.merge_previews,0,'metadata-only plans retain the operator reason without copying a transcript');
  db.exec("DELETE FROM customer_merge_previews WHERE token_hash='preview'");
  db.prepare(`INSERT INTO ws_media_assets(id,account_id,message_id,data_json,created_at,updated_at)
    VALUES('media','default','old-message',?,?,?)`).run(JSON.stringify({copied:secret}),old,old);
  assert.equal((await preview(instance)).rows[0].dependencies.message_media,1);
  db.exec("DELETE FROM ws_media_assets WHERE id='media'");
  const issued = await request(instance);
  await call(instance,'/api/ws/chat-retention/confirm',confirmBody(issued),{version:issued.version});
  await call(instance,'/api/ws/accounts/default',{enabled:true},{method:'PATCH'});
  const grant = (await call(instance,'/api/ws/ingest/authority',{action:'acquire',accountId:'default',modulePurpose:'ordinary',kind:'direct-catalog',conversationKey:'',sessionId:'synthetic-retention-catalog'},{native:true})).authority;
  const scan = (await call(instance,'/api/ws/ingest/scan',{...grant,scanId:'catalog-after-clear'},{native:true})).scan;
  await call(instance,'/api/ws/ingest/batch',{...scan,protocol:'zhike.ws.ingest.batch.v2',packetId:'catalog-packet',chunkIndex:0,chunkCount:1,final:true,
    scope:'background-collector',connectorId:'desktop-webview2',capturedAt:new Date().toISOString(),messages:[],groupEvents:[],
    checkpoints:[{conversationKey:'12025550101@c.us',conversationType:'direct',lastMessagePreview:secret,coverage:'visible-chat-list'}]},{native:true});
  const conversation = sql(instance,"SELECT * FROM ws_conversations WHERE id='old-chat'")[0];
  assert.equal(conversation.last_message_text,'');
  assert.doesNotMatch(conversation.data_json,/SYNTHETIC-RETENTION/);
  const aliasScan = (await call(instance,'/api/ws/ingest/scan',{...grant,scanId:'catalog-alias-after-clear'},{native:true})).scan;
  await call(instance,'/api/ws/ingest/batch',{...aliasScan,protocol:'zhike.ws.ingest.batch.v2',packetId:'catalog-alias-packet',chunkIndex:0,chunkCount:1,final:true,
    scope:'background-collector',connectorId:'desktop-webview2',capturedAt:new Date().toISOString(),messages:[],groupEvents:[],
    checkpoints:[{conversationKey:'12025550101@s.whatsapp.net',conversationType:'direct',lastMessagePreview:secret,coverage:'visible-chat-list'}]},{native:true});
  const aliases = sql(instance,"SELECT * FROM ws_conversations WHERE account_id='default'");
  assert.equal(aliases.length,1,'an alternate WhatsApp domain must reuse the existing cleared identity');
  assert.doesNotMatch(JSON.stringify(aliases),/SYNTHETIC-RETENTION/);
});

test('bounded business changes remain while forged audit copies, active metadata and changed state version prevent cleanup', async t => {
  const instance = await fixture(t);
  const state = await call(instance,'/api/state'), original = await preview(instance);
  state.customers[0].phase = '核验中';
  await call(instance,'/api/state',state,{method:'PUT',version:original.version});
  const current = await preview(instance);
  assert.equal(current.rows[0].eligible,true,'a bounded business field audit is retained without becoming a transcript dependency');
  const audits = sql(instance,"SELECT * FROM customer_governance_actions WHERE source='local-state-save'");
  assert.equal(audits.length,1);
  const issued = await request(instance,current);
  state.customers[0].phase = '已登记';
  await call(instance,'/api/state',state,{method:'PUT',version:current.version});
  await call(instance,'/api/ws/chat-retention/confirm',confirmBody(issued),{version:issued.version,status:409});
  using db = new DatabaseSync(instance.databasePath);
  db.prepare(`INSERT INTO customer_governance_actions(id,customer_id,action,reason,source,before_json,after_json,created_at)
    VALUES('forged','keep-customer','update',?,'local-state-save','{"phase":"old"}','{"phase":"new"}',?)`).run(secret,old);
  assert.equal((await preview(instance)).rows[0].dependencies.customer_governance_actions,1,'a source label cannot exempt raw text stored in another audit field');
  db.exec("DELETE FROM customer_governance_actions WHERE id='forged'");
  db.prepare(`INSERT INTO ws_collection_runs(id,account_id,status,last_error,created_at,updated_at)
    VALUES('run','default','failed',?,?,?)`).run(secret,old,old);
  assert.equal((await preview(instance)).rows[0].dependencies.unscoped_collection_metadata,1);
  db.exec("DELETE FROM ws_collection_runs WHERE id='run'");
  const fresh = await request(instance);
  await call(instance,'/api/ws/chat-retention/confirm',confirmBody(fresh),{version:fresh.version});
  assert.equal((await call(instance,'/api/state')).customers[0].phase,'已登记');
  assert.equal(sql(instance,"SELECT * FROM customer_governance_actions WHERE source='local-state-save'").length,2);
});
