'use strict';
const { createHash, randomBytes, randomUUID } = require('node:crypto');
const clone = value => JSON.parse(JSON.stringify(value));
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const hash = value => createHash('sha256').update(typeof value === 'string' ? value : JSON.stringify(value)).digest('hex');
const parse = value => { try { return JSON.parse(value || '{}'); } catch { return null; } };
const fail = (code, message, details = {}) => Object.assign(new Error(message), { status: 409, code, ...details });
const REF_TABLES = ['ws_conversations','customer_group_memberships','ws_group_membership_events','ai_customer_field_evidence','ai_crm_suggestions','hot_chat_profiles','hot_chat_events','customer_governance_actions'];
const LISTS = ['tickets','deposits','followups','registrations','phoneRegistry','activities'];
function createCustomerMerge({ db, readStateEnvelope, writeState, normalizePhone }) {
  const sqlRow = (table, id) => db.prepare(`SELECT * FROM ${table} WHERE id=?`).get(id);
  const assertJob = job => {
    if (job?.id && db.prepare('SELECT 1 FROM customer_merge_job_invalidations WHERE job_id=?').get(job.id)) throw fail('CRM_MERGE_AI_STALE', '该 AI 任务的客户归属已人工合并或撤销；请重新授权并创建新任务。');
  };
  function assertPurgeable(customerId) {
    if (db.prepare('SELECT 1 FROM customer_merges WHERE survivor_id=? OR duplicate_id=? LIMIT 1').get(customerId,customerId)
      || db.prepare("SELECT 1 FROM customer_merge_previews WHERE committed_at='' AND expires_at>? AND (json_extract(plan_json,'$.survivorId')=? OR json_extract(plan_json,'$.duplicateId')=?) LIMIT 1").get(new Date().toISOString(),customerId,customerId))
      throw fail('CRM_MERGE_HISTORY_DEPENDENCY','该客户仍被合并预览或治理账本引用，永久删除已阻止；需单独处理完整治理历史，不能遗留资料副本或恢复已删除资料。');
  }
  function assertStateChange(next) {
    const previous = readStateEnvelope().state;
    if (!previous) return;
    const nextById = new Map((next.customers || []).map(row => [String(row.id),row]));
    for (const row of db.prepare('SELECT survivor_id,duplicate_id,status FROM customer_merges').all()) for (const id of [row.survivor_id,row.duplicate_id]) {
      const before = previous.customers.find(customer => String(customer.id) === id), after=nextById.get(id);
      if (before && !after) throw fail('CRM_MERGE_HISTORY_DEPENDENCY','不能通过整份保存移除仍被治理账本引用的客户。');
      if (before && row.status === 'committed' && id === row.duplicate_id && ['customerMergeId','duplicateOf','deleted'].some(key => !equal(before[key],after[key])))
        throw fail('CRM_MERGE_ALIAS_PROTECTED','已合并来源档案保持软删与原归属；请使用服务端补偿撤销。');
    }
  }
  function candidates() {
    const { state, version } = readStateEnvelope(), groups = new Map();
    for (const row of state?.customers || []) {
      const phone = normalizePhone(row.phone || row.rawPhone || '');
      if (!/^\d{8,15}$/.test(phone) || row.customerMergeId) continue;
      const rows = groups.get(phone) || []; rows.push(row); groups.set(phone, rows);
    }
    return { version, candidates: [...groups].filter(([, rows]) => rows.filter(row => !row.deleted).length === 1 && rows.some(row => row.deleted === true)).map(([canonicalPhone, customers]) => ({ canonicalPhone, customers })),
      merges: db.prepare('SELECT id,survivor_id AS survivorId,duplicate_id AS duplicateId,status,created_at AS createdAt FROM customer_merges ORDER BY created_at DESC,id DESC LIMIT 100').all(),
      scope: 'active-primary-and-same-phone-deleted-history', legacyBackupUndoSupported: false };
  }
  function planMerge(body, fixed = {}) {
    const { state, version } = readStateEnvelope(), survivorId = String(body.survivorId || ''), duplicateId = String(body.duplicateId || ''), reason = String(body.reason || '').trim();
    if (!reason || reason.length > 500) throw fail('CRM_MERGE_REASON_REQUIRED', '请填写 1–500 字人工核实理由。');
    const survivor = state?.customers.find(row => String(row.id) === survivorId), duplicate = state?.customers.find(row => String(row.id) === duplicateId);
    if (!survivor || !duplicate || survivorId === duplicateId || survivor.deleted || duplicate.deleted !== true) throw fail('CRM_MERGE_SCOPE', '仅支持一个活动主档与同手机号的历史软删档案合并。');
    const canonicalPhone = normalizePhone(survivor.phone || survivor.rawPhone || '');
    if (!/^\d{8,15}$/.test(canonicalPhone) || canonicalPhone !== normalizePhone(duplicate.phone || duplicate.rawPhone || '')) throw fail('CRM_MERGE_IDENTITY', '双方必须有相同可靠规范手机号；昵称或不同手机号不能作为合并依据。');
    const now = fixed.createdAt || new Date().toISOString(), mergeId = fixed.mergeId || 'cm-' + randomUUID();
    const plan = { mergeId, createdAt: now, version, survivorId, duplicateId, canonicalPhone, reason, policy:'keep-survivor', blockers:[], fieldConflicts:[], counts:{}, stateChanges:[], sqlChanges:[], invalidatedJobIds:[], guards:[] };
    const block = (code, message) => plan.blockers.push({ code, message });
    const guard = (table, rows) => plan.guards.push({ table, rows });
    const sqlChange = (table, row, updates, reversible = true) => {
      const before = {}, after = {};
      for (const [key, value] of Object.entries(updates)) if (!equal(row[key], value)) { before[key] = !reversible && key === 'lease_token' ? '' : row[key]; after[key] = value; }
      if (!Object.keys(after).length) return;
      const bindingKeys = ['account_id','conversation_id','external_id','group_jid','member_jid','member_phone','analysis_id','field_name','profile_id'];
      if (table === 'customer_group_memberships') bindingKeys.push('status','last_event_id','last_event_key','manual_locked');
      if (table === 'hot_chat_profiles') bindingKeys.push('version','manual_locked');
      const binding = Object.fromEntries(bindingKeys.filter(key => Object.hasOwn(row,key)).map(key => [key,row[key]]));
      plan.sqlChanges.push({ table, id: row.id, before, after, binding, reversible }); plan.counts[table] = (plan.counts[table] || 0) + 1;
    };
    const stateChange = (list, row, field, value, reversible = true) => {
      if (equal(row[field], value)) return;
      plan.stateChanges.push({ list, id: row.id, field, beforePresent: Object.hasOwn(row,field), before: row[field] ?? null, after:value, reversible });
      plan.counts[list] = (plan.counts[list] || 0) + 1;
    };
    for (const customer of [survivor, duplicate]) {
      const row = sqlRow('customers', customer.id); guard('customers', [row || null]);
      if (!row || !equal(parse(row.data_json), customer) || Boolean(row.deleted) !== Boolean(customer.deleted) || row.phone_normalized !== normalizePhone(customer.phone || customer.rawPhone || '')) block('CRM_PROJECTION_CONFLICT','主档与 SQL 投影不一致，需先完成数据维护。');
      if (customer.customerMergeId || db.prepare("SELECT 1 FROM customer_merges WHERE status='committed' AND duplicate_id=?").get(customer.id)) block('CRM_MERGE_ALREADY_LINKED','档案已属于另一次尚未撤销的合并。');
    }
    const identities = new Set([canonicalPhone, ...[survivor,duplicate].flatMap(row => [row.phone,row.rawPhone,...(row.legacyPhones || [])]).map(normalizePhone).filter(Boolean)]);
    for (const other of state.customers) if (![survivorId,duplicateId].includes(other.id) && !other.deleted && [other.phone,other.rawPhone,...(other.legacyPhones || [])].some(value => identities.has(normalizePhone(value)))) block('CRM_MERGE_OTHER_IDENTITY','其他活动客户拥有相同主号码或历史号码；本次合并已阻止。');
    if ([...identities].some(phone => db.prepare('SELECT 1 FROM ws_group_exclusions WHERE phone=?').get(phone))) block('CRM_MERGE_EXCLUDED','客户号码处于排除规则中，不能通过合并绕过排除。');
    const openConflicts = db.prepare("SELECT * FROM crm_identity_conflicts WHERE status='open' ORDER BY id").all().filter(row => identities.has(row.canonical_phone) || (parse(row.customer_ids_json) || []).some(id => [survivorId,duplicateId].includes(id)));
    guard('crm_identity_conflicts', openConflicts);
    if (openConflicts.length) block('CRM_MERGE_OPEN_IDENTITY_CONFLICT','仍有未解决的身份冲突；本工具不会自动关闭冲突记录。');
    for (const [field, value] of Object.entries(duplicate)) if (!['id','deleted','deletedAt','duplicateOf','customerMergeId'].includes(field) && value != null && value !== '' && !equal(value,survivor[field])) plan.fieldConflicts.push({ field, survivorValue:survivor[field] ?? null, duplicateValue:value });
    // Never overwrite human scalar values. Source row and ledger retain every original field.
    for (const field of ['tags','legacyPhones','statusHistory','qualificationHistory','groupMemberships','wsConversationIds','sourceHistory','manualLockedFields','aiLockedFields']) {
      if (duplicate[field] != null && !Array.isArray(duplicate[field])) { block('CRM_MERGE_HISTORY_FORMAT',`${field} 历史格式不兼容，不能无损归并。`); continue; }
      if (survivor[field] != null && !Array.isArray(survivor[field])) { block('CRM_MERGE_HISTORY_FORMAT',`${field} 主档格式不兼容，不能无损归并。`); continue; }
      if (!duplicate[field]?.length) continue;
      const values = [...(survivor[field] || [])]; for (const item of duplicate[field]) if (!values.some(value => equal(value,item))) values.push(clone(item));
      stateChange('customers',survivor,field,values);
    }
    stateChange('customers',survivor,'mergedCustomerSources',[...(survivor.mergedCustomerSources || []), { mergeId, customerId:duplicateId, profile:clone(duplicate) }]);
    stateChange('customers',duplicate,'customerMergeId',mergeId);
    stateChange('customers',duplicate,'duplicateOf',survivorId);
    for (const list of LISTS) for (const row of state[list] || []) if (String(row.customerId || '') === duplicateId) {
      if (!row.id) block('CRM_MERGE_RECORD_ID',`${list} 存在无稳定编号的关联记录。`); else stateChange(list,row,'customerId',survivorId);
    }
    for (const row of state.settings?.operatingTasks || []) if ([survivorId,duplicateId].includes(String(row.customerId || ''))) {
      if (!row.id) { block('CRM_MERGE_RECORD_ID','任务缺少稳定编号。'); continue; }
      if (String(row.customerId) === duplicateId) stateChange('settings.operatingTasks',row,'customerId',survivorId);
      if (row.aiGenerated) { stateChange('settings.operatingTasks',row,'customerMergeInvalidated',true,false); stateChange('settings.operatingTasks',row,'invalidationReason','客户归属变更，旧建议不可重新开启',false); }
      if (row.aiGenerated && !row.done && !['done','dismissed','completed'].includes(row.status)) {
        stateChange('settings.operatingTasks',row,'done',true,false); stateChange('settings.operatingTasks',row,'status','dismissed',false); stateChange('settings.operatingTasks',row,'dismissedReason','客户合并使旧 AI 任务失效，请重新审核',false);
      }
    }
    for (const table of REF_TABLES) {
      const rows = db.prepare(`SELECT * FROM ${table} WHERE customer_id IN (?,?) ORDER BY id`).all(survivorId,duplicateId); guard(table,rows);
      for (const row of rows) {
        const updates = row.customer_id === duplicateId ? { customer_id:survivorId } : {};
        sqlChange(table,row,updates);
        if (table === 'ai_crm_suggestions' && row.verification_status === 'pending') sqlChange(table,row,{verification_status:'conflict',conflict_reason:'客户合并后需重新生成并审核候选'},false);
      }
    }
    for (const [table, keys] of [['ai_customer_field_evidence',['analysis_id','field_name']],['hot_chat_profiles',['account_id','conversation_id']]]) {
      const rows = plan.guards.find(g => g.table === table).rows, keysSeen = new Set();
      for (const row of rows) { const key = JSON.stringify(keys.map(k => row[k])); if (keysSeen.has(key)) block('CRM_MERGE_UNIQUE_CONFLICT',`${table} 存在重叠来源，无法无损合并；未删除或覆盖任何记录。`); keysSeen.add(key); }
    }
    const profiles = plan.guards.find(g => g.table === 'hot_chat_profiles').rows;
    for (const profile of profiles) {
      const outbox = db.prepare('SELECT * FROM hot_chat_sync_outbox WHERE profile_id=? ORDER BY id').all(profile.id); guard('hot_chat_sync_outbox',outbox);
      if (outbox.some(row => row.status !== 'sent')) block('CRM_MERGE_OUTBOX_PENDING','有关联热聊同步任务尚未完成，无法安全转移其发送归属。');
    }
    const members = db.prepare("SELECT * FROM ws_group_members WHERE json_valid(data_json) AND json_extract(data_json,'$.customerId') IN (?,?) ORDER BY id").all(survivorId,duplicateId); guard('ws_group_members',members);
    for (const row of members) { const data = parse(row.data_json); if (data.customerId === duplicateId) sqlChange('ws_group_members',row,{data_json:JSON.stringify({...data,customerId:survivorId})}); }
    const conversations = plan.guards.find(g => g.table === 'ws_conversations').rows;
    const peerPhone = value => { const text=String(value || ''); const jid=text.match(/^(\d{8,15})(?::\d+)?@(?:c\.us|s\.whatsapp\.net)$/i); return jid ? normalizePhone(jid[1]) : /^\+?[\d\s().-]+$/.test(text) ? normalizePhone(text) : ''; };
    for (const row of conversations.filter(row => row.customer_id === duplicateId)) {
      const peer=peerPhone(row.external_id);
      if (!peer || !identities.has(peer)) block('CRM_MERGE_LINK_IDENTITY_CONFLICT',`会话 ${row.id} 的可靠号码与双方资料不一致，不能自动转移。`);
    }
    for (const row of plan.guards.find(g => g.table === 'customer_group_memberships').rows.filter(row => row.customer_id === duplicateId)) {
      const phone=normalizePhone(row.member_phone || '') || peerPhone(row.member_jid);
      if (!phone || !identities.has(phone)) block('CRM_MERGE_LINK_IDENTITY_CONFLICT',`成员关联 ${row.id} 的可靠号码不一致，需单独人工纠正。`);
    }

    const jobs = db.prepare(`SELECT j.* FROM ai_jobs j WHERE j.customer_id IN (?,?)
      OR (json_valid(j.payload_json) AND json_extract(j.payload_json,'$.customerId') IN (?,?))
      OR EXISTS(SELECT 1 FROM ws_conversations c WHERE c.account_id=j.account_id AND c.id=j.conversation_id AND c.customer_id IN (?,?)) ORDER BY j.id`).all(survivorId,duplicateId,survivorId,duplicateId,survivorId,duplicateId); guard('ai_jobs',jobs);
    for (const row of jobs) { if (row.customer_id === duplicateId) sqlChange('ai_jobs',row,{customer_id:survivorId}); plan.invalidatedJobIds.push(row.id); const updates = {cancel_requested:1,lease_token:'',locked_at:'',next_attempt_at:'',last_error:'客户合并使旧授权失效，请重新创建任务'}; if (!['completed','failed','cancelled'].includes(row.status)) updates.status='cancelled'; sqlChange('ai_jobs',row,updates,false); }
    const analyses = db.prepare(`SELECT a.* FROM ws_ai_analyses a WHERE (json_valid(a.result_json) AND json_extract(a.result_json,'$.crmCustomerId') IN (?,?)) OR EXISTS(SELECT 1 FROM ws_conversations c WHERE c.account_id=a.account_id AND c.id=a.conversation_id AND c.customer_id IN (?,?)) ORDER BY a.id`).all(survivorId,duplicateId,survivorId,duplicateId); guard('ws_ai_analyses',analyses);
    for (const row of analyses) if (!String(row.error_message || '').includes('[CRM_MERGE_SCOPE_CHANGED]')) sqlChange('ws_ai_analyses',row,{error_message:[row.error_message,'[CRM_MERGE_SCOPE_CHANGED] 客户归属变更，原分析只作历史记录，请重新授权分析。'].filter(Boolean).join('\n')},false);
    const alerts = db.prepare(`SELECT a.* FROM ws_followup_alerts a WHERE (json_valid(a.data_json) AND json_extract(a.data_json,'$.customerId') IN (?,?)) OR EXISTS(SELECT 1 FROM ws_conversations c WHERE c.account_id=a.account_id AND c.id=a.conversation_id AND c.customer_id IN (?,?)) ORDER BY a.id`).all(survivorId,duplicateId,survivorId,duplicateId); guard('ws_followup_alerts',alerts);
    for (const row of alerts) if (['open','snoozed'].includes(row.status)) sqlChange('ws_followup_alerts',row,{status:'dismissed',snoozed_until:''},false);
    const requests = db.prepare("SELECT * FROM customer_delete_requests WHERE customer_id IN (?,?) AND status='pending' ORDER BY id").all(survivorId,duplicateId); guard('customer_delete_requests',requests);
    for (const row of requests) sqlChange('customer_delete_requests',row,{status:'cancelled'},false);
    plan.counts = {};
    for (const change of [...plan.stateChanges,...plan.sqlChanges]) { const key=change.table || change.list; (plan.counts[key] ||= new Set()).add(change.id); }
    plan.counts = Object.fromEntries(Object.entries(plan.counts).map(([key,ids]) => [key,ids.size]));
    // Bind the exact reference snapshot without copying raw messages/credentials into previews.
    plan.guards = plan.guards.map(({table,rows}) => ({table,digest:hash(rows)}));
    return plan;
  }
  const stateList = (state, list) => list === 'settings.operatingTasks' ? state.settings?.operatingTasks : state[list];
  function undoPlan(body) {
    const row = db.prepare('SELECT * FROM customer_merges WHERE id=?').get(String(body.mergeId || ''));
    if (!row || row.status !== 'committed') throw fail('CRM_MERGE_UNDO_SCOPE','没有可撤销的服务端合并记录。旧整份备份不支持直接恢复。');
    const original = parse(row.changes_json), {state,version} = readStateEnvelope();
    const plan = { ...original, version, reason:String(body.reason || '人工撤销合并').trim().slice(0,500), blockers:[], originalMergeId:row.id, undoGuards:[] };
    for (const change of original.stateChanges.filter(c => c.reversible !== false)) {
      const current = stateList(state,change.list)?.find(item => item.id === change.id);
      if (!current || !equal(current[change.field],change.after)) plan.blockers.push({code:'CRM_MERGE_UNDO_CHANGED',message:`${change.list}/${change.id}/${change.field} 在合并后已变更，不能覆盖。`});
    }
    for (const change of original.sqlChanges.filter(c => c.reversible)) {
      const current = sqlRow(change.table,change.id);
      plan.undoGuards.push({table:change.table,id:change.id,digest:hash(current || null)});
      if (!current || Object.entries({...change.binding,...change.after}).some(([key,value]) => !equal(current[key],value))) plan.blockers.push({code:'CRM_MERGE_UNDO_CHANGED',message:`${change.table}/${change.id} 归属已变更，不能覆盖。`});
    }
    if (!state.customers.some(c => String(c.id) === original.survivorId && !c.deleted) || !state.customers.some(c => String(c.id) === original.duplicateId && c.deleted === true)) plan.blockers.push({code:'CRM_MERGE_UNDO_IDENTITY',message:'原主档或软删来源状态已变化，不能安全撤销。'});
    // Undo changes identity again. Fresh work created after the merge must also
    // lose its old scope; a compensating transaction never revives authority.
    const currentSafety = planMerge({survivorId:original.survivorId,duplicateId:original.duplicateId,reason:plan.reason}, original);
    plan.blockers.push(...currentSafety.blockers.filter(blocker => blocker.code !== 'CRM_MERGE_ALREADY_LINKED'));
    plan.safetySqlChanges = currentSafety.sqlChanges.filter(c => c.reversible === false);
    plan.safetyStateChanges = currentSafety.stateChanges.filter(c => c.reversible === false);
    plan.invalidatedJobIds = [...new Set([...original.invalidatedJobIds,...currentSafety.invalidatedJobIds])];
    plan.undoGuards.push(...currentSafety.guards.filter(g => ['ai_jobs','ai_crm_suggestions','customer_delete_requests','ws_followup_alerts','ws_ai_analyses'].includes(g.table)));
    return plan;
  }
  function preview(operation, body, expectedVersion) {
    const plan = operation === 'undo' ? undoPlan(body) : planMerge(body);
    if (String(expectedVersion) !== plan.version) throw fail('CRM_STATE_STALE','客户数据版本已变化，请刷新后重新预览。');
    const token = randomBytes(32).toString('hex'), expiresAt = new Date(Date.now()+10*60*1000).toISOString();
    db.prepare('INSERT INTO customer_merge_previews(token_hash,operation,merge_id,state_version,plan_json,expires_at,created_at) VALUES(?,?,?,?,?,?,?)').run(hash(token),operation,plan.mergeId,plan.version,JSON.stringify({mergeId:plan.mergeId,createdAt:plan.createdAt,survivorId:plan.survivorId,duplicateId:plan.duplicateId,reason:plan.reason,planHash:hash(plan)}),expiresAt,new Date().toISOString());
    const {guards,undoGuards,stateChanges,sqlChanges,safetySqlChanges,safetyStateChanges,invalidatedJobIds,...publicPlan} = plan;
    return {previewToken:token,version:plan.version,preview:{...publicPlan,expiresAt,invalidatedAiJobs:invalidatedJobIds.length}};
  }
  function commit(operation, body, expectedVersion) {
    if (body.confirm !== true) throw fail('CRM_MERGE_CONFIRM_REQUIRED','请先阅读预览并明确确认。');
    db.exec('BEGIN IMMEDIATE');
    try {
      const preview = db.prepare('SELECT * FROM customer_merge_previews WHERE token_hash=?').get(hash(String(body.previewToken || '')));
      if (!preview || preview.operation !== operation) throw fail('CRM_MERGE_PREVIEW_REQUIRED','预览凭证无效，请重新预览。');
      if (preview.committed_at) { db.exec('COMMIT'); return {ok:true,mergeId:preview.merge_id,idempotent:true,revision:readStateEnvelope().version}; }
      if (preview.expires_at < new Date().toISOString()) throw fail('CRM_MERGE_PREVIEW_EXPIRED','预览已过期，请重新核对。');
      if (String(expectedVersion) !== preview.state_version || readStateEnvelope().version !== preview.state_version) throw fail('CRM_STATE_STALE','预览后数据已更新，请重新预览。');
      const saved = parse(preview.plan_json), plan = operation === 'undo' ? undoPlan({mergeId:saved.mergeId,reason:saved.reason}) : planMerge(saved,saved);
      if (plan.blockers.length) throw fail('CRM_MERGE_BLOCKED','存在不可无损处理的冲突，未执行。',{blockers:plan.blockers});
      if (saved.planHash !== hash(plan)) throw fail('CRM_MERGE_REFERENCES_STALE','预览后关联记录已变化，请重新预览。');
      const state = readStateEnvelope().state;
      for (const change of plan.stateChanges) {
        if (operation === 'undo' && change.reversible === false) continue;
        const row = stateList(state,change.list).find(item => item.id === change.id);
        if (operation === 'merge') row[change.field]=clone(change.after);
        else if (change.beforePresent) row[change.field]=clone(change.before); else delete row[change.field];
      }
      for (const change of plan.sqlChanges) {
        if (operation === 'undo' && !change.reversible) continue;
        const values = operation === 'merge' ? change.after : change.before, keys=Object.keys(values);
        db.prepare(`UPDATE ${change.table} SET ${keys.map(key => `${key}=?`).join(',')} WHERE id=?`).run(...keys.map(key => values[key]),change.id);
      }
      for (const change of plan.safetyStateChanges || []) stateList(state,change.list).find(row => row.id === change.id)[change.field]=clone(change.after);
      for (const change of plan.safetySqlChanges || []) { const keys=Object.keys(change.after); db.prepare(`UPDATE ${change.table} SET ${keys.map(key => `${key}=?`).join(',')} WHERE id=?`).run(...keys.map(key => change.after[key]),change.id); }
      const now = new Date().toISOString();
      for (const jobId of plan.invalidatedJobIds) db.prepare('INSERT OR IGNORE INTO customer_merge_job_invalidations(job_id,merge_id,created_at) VALUES(?,?,?)').run(jobId,plan.mergeId,now);
      if (operation === 'merge') {
        db.prepare("INSERT INTO customer_merges(id,survivor_id,duplicate_id,canonical_phone,reason,status,changes_json,created_at) VALUES(?,?,?,?,?,'committed',?,?)").run(plan.mergeId,plan.survivorId,plan.duplicateId,plan.canonicalPhone,plan.reason,JSON.stringify({...plan,guards:[]}),now);
      } else { const ledger=parse(db.prepare('SELECT changes_json FROM customer_merges WHERE id=?').get(plan.mergeId).changes_json); db.prepare("UPDATE customer_merges SET status='undone',undone_at=?,changes_json=? WHERE id=?").run(now,JSON.stringify({...ledger,undoReason:plan.reason,undoInvalidatedJobIds:plan.invalidatedJobIds}),plan.mergeId); }
      writeState(state,false,null,{customerMerge:true});
      db.prepare('UPDATE customer_merge_previews SET committed_at=? WHERE token_hash=?').run(now,preview.token_hash);
      db.exec('COMMIT'); return {ok:true,mergeId:plan.mergeId,revision:readStateEnvelope().version};
    } catch(error) { db.exec('ROLLBACK'); throw error; }
  }
  return { candidates,preview,commit,assertJob,assertPurgeable,assertStateChange };
}
module.exports = {createCustomerMerge};
