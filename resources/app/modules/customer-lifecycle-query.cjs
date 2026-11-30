'use strict';

const { createHash } = require('node:crypto');
const { normalizePhone } = require('./ws-crm-sync-core.js');
const { conversationType } = require('./ws-workbench-core.js');
const { isBoundedStateAudit } = require('./customer-state-audit.cjs');

const text = value => String(value ?? '').trim();
const array = value => Array.isArray(value) ? value : [];
const parse = value => { try { return JSON.parse(value); } catch { return {}; } };
function failure(status, code, message) { return Object.assign(new Error(message), { status, code }); }
function timestamp(value) {
  const raw = text(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    const ms = Date.parse(raw + 'T00:00:00Z');
    if (Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === raw) return { at: raw, precision: 'day' };
  }
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(raw)) {
    const ms = Date.parse(raw);
    const day = raw.slice(0, 10), dayMs = Date.parse(day + 'T00:00:00Z');
    if (Number.isFinite(ms) && Number.isFinite(dayMs) && new Date(dayMs).toISOString().slice(0, 10) === day) return { at: new Date(ms).toISOString(), precision: 'instant' };
  }
  return { at: '', precision: 'unknown' };
}

// A readonly projection, not a second event store. Cursor hashes cover projected
// metadata, so a changed history is rejected instead of skipping/duplicating rows.
function customerLifecycle({ db, state, customerId, limit = '20', cursor = '' }) {
  const id = text(customerId);
  const customer = array(state.customers).find(row => text(row.id) === id);
  if (!customer) throw failure(404, 'CUSTOMER_NOT_FOUND', '客户不存在。');
  if (!/^\d{1,3}$/.test(String(limit)) || Number(limit) < 1 || Number(limit) > 100)
    throw failure(400, 'INVALID_TIMELINE_LIMIT', '每页记录数须为 1 至 100。');
  const events = [];
  const push = (table, recordId, kind, title, when, timeBasis, status, source, refs = {}, identity = 'customer-id') => {
    events.push({ id: `${table}:${recordId}:${kind}`, kind, title, ...timestamp(when), timeBasis,
      status: text(status) || 'unknown', source: text(source) || table, identity,
      related: { table, recordId: text(recordId), ...refs } });
  };
  if (customer.firstDiscoveredAt) push('customers', id, 'discovered', '首次发现（观测记录）', customer.firstDiscoveredAt, 'observed-at', 'recorded', customer.autoRegistrationSource || 'customer-master', { eventId: text(customer.firstDiscoveryEventId), accountId: text(customer.wsAccountId) });
  push('customers', id, 'registered', '客户建档', customer.createdAt || customer.registeredAt || customer.registered, 'recorded-at', 'recorded', customer.source || 'customer-master');

  const membershipIds = new Set();
  for (const row of db.prepare(`SELECT id,account_id,group_jid,event_type,event_at,observed_at,source,source_event_id,status
    FROM ws_group_membership_events WHERE customer_id=?`).all(id)) {
    membershipIds.add(row.id);
    const eventTime = timestamp(row.event_at).at;
    push('ws_group_membership_events', row.id, 'membership', ({ joined: '入群事件', left: '退群事件', removed: '移出群事件', observed: '在群观测' })[row.event_type] || '成员事件',
      eventTime || row.observed_at, eventTime ? 'event-at' : 'observed-at', row.status, row.source,
      { accountId: row.account_id, groupJid: row.group_jid, sourceEventId: row.source_event_id, eventType: row.event_type });
  }
  array(customer.statusHistory).forEach((row, index) => {
    if (!row || membershipIds.has(text(row.eventId || row.id))) return;
    push('customers.statusHistory', row.id || `${id}/${index}`, 'legacy-membership', row.initial ? '历史群状态基线' : '历史群状态记录', row.at || row.date, 'legacy-recorded-at', row.to || row.status, row.source || 'legacy', { customerId: id, eventId: text(row.eventId) });
  });

  // First retained message per explicitly bound private conversation. created_at
  // mixes platform, observation and import times and may be repaired afterwards;
  // it proves neither first communication nor first save. Never select bodies.
  const ordinaryPrivateChats = [];
  for (const row of db.prepare(`WITH retained AS (
    SELECT c.id,c.account_id,c.external_id,c.data_json,a.display_name,a.purpose,
      m.id AS message_id,m.created_at AS message_recorded_at,
      json_extract(CASE WHEN json_valid(m.data_json) THEN m.data_json ELSE '{}' END,'$.retentionClearedAt') IS NOT NULL AS content_cleared,
      COUNT(*) OVER (PARTITION BY c.id) AS message_count,
      ROW_NUMBER() OVER (PARTITION BY c.id ORDER BY (julianday(m.created_at) IS NULL),julianday(m.created_at),m.id) AS sequence
    FROM ws_conversations c JOIN ws_messages m ON m.account_id=c.account_id AND m.conversation_id=c.id
    LEFT JOIN ws_accounts a ON a.id=c.account_id
    WHERE c.customer_id=?
      AND COALESCE(json_extract(CASE WHEN json_valid(m.data_json) THEN m.data_json ELSE '{}' END,'$.previewOnly'),0)<>1
      AND COALESCE(json_extract(CASE WHEN json_valid(m.data_json) THEN m.data_json ELSE '{}' END,'$.source'),'')<>'ws-list-preview')
    SELECT * FROM retained WHERE sequence=1 ORDER BY account_id,id`).all(id)) {
    const data = parse(row.data_json);
    const type = conversationType({ externalId: row.external_id, data });
    const legacyPhone = /^\+?[\d ().-]+$/.test(row.external_id) && /^\d{8,15}$/.test(row.external_id.replace(/\D/g, ''));
    if (type !== 'direct' && !(type === 'unknown' && legacyPhone)) continue;
    if (row.purpose === 'ordinary') ordinaryPrivateChats.push({
      accountId: row.account_id, accountName: row.display_name || row.account_id,
      conversationId: row.id, messageCount: row.message_count, earliestStoredAt: timestamp(row.message_recorded_at).at
    });
    push('ws_messages', row.message_id, 'first-private-record', row.content_cleared ? '私聊消息索引（正文已清理）'
      : timestamp(row.message_recorded_at).at ? '最早有记录时间的已保留私聊' : '已保留私聊记录（时间未知）',
    row.message_recorded_at, 'stored-message-at', row.content_cleared ? 'content-cleared' : 'retained', 'ordinary-ws', { accountId: row.account_id, conversationId: row.id });
  }

  for (const row of db.prepare(`SELECT id,account_id,conversation_id,analysis_id,job_id,field_name,verification_status,created_at,reviewed_at,applied_at
    FROM ai_crm_suggestions WHERE customer_id=?`).all(id)) {
    const refs = { accountId: row.account_id, conversationId: row.conversation_id, analysisId: row.analysis_id, jobId: row.job_id, field: row.field_name };
    push('ai_crm_suggestions', row.id, 'ai-candidate', 'AI 资料候选生成', row.created_at, 'recorded-at', row.verification_status, 'ai-review', refs);
    if (row.reviewed_at) push('ai_crm_suggestions', row.id, 'ai-review', 'AI 资料审核', row.reviewed_at, 'reviewed-at', row.verification_status, 'ai-review', refs);
    if (row.applied_at) push('ai_crm_suggestions', row.id, 'ai-applied', 'AI 资料应用记录', row.applied_at, 'applied-at', 'applied', 'ai-review', refs);
  }
  for (const row of db.prepare(`SELECT id,customer_id,action,source,analysis_id,created_at,reason,confidence,
    CASE WHEN source='local-state-save' THEN before_json ELSE '{}' END AS before_json,
    CASE WHEN source='local-state-save' THEN after_json ELSE '{}' END AS after_json
    FROM customer_governance_actions WHERE customer_id=?`).all(id)) {
    const local = isBoundedStateAudit(row);
    push('customer_governance_actions', row.id, 'governance', local ? '主档字段变更' : row.source === 'chat-retention' ? '人工清理聊天原文' : '客户资料治理', row.created_at, 'recorded-at', row.action, row.source,
      { analysisId: row.analysis_id, ...(local ? { fields: Object.keys(JSON.parse(row.after_json)).join(', ') } : {}) });
  }
  for (const row of db.prepare('SELECT id,survivor_id,duplicate_id,status,created_at,undone_at FROM customer_merges WHERE survivor_id=? OR duplicate_id=?').all(id, id)) {
    const refs = { survivorId: row.survivor_id, duplicateId: row.duplicate_id };
    push('customer_merges', row.id, 'merge', '客户归并记录', row.created_at, 'recorded-at', row.status, 'customer-merge', refs);
    if (row.undone_at) push('customer_merges', row.id, 'merge-undo', '客户归并补偿撤销', row.undone_at, 'recorded-at', 'undone', 'customer-merge', refs);
  }
  for (const row of db.prepare(`SELECT id,account_id,conversation_id,event_type,source,analysis_id,created_at FROM hot_chat_events WHERE customer_id=?`).all(id))
    push('hot_chat_events', row.id, 'profile', '客户资料事件', row.created_at, 'recorded-at', row.event_type, row.source, { accountId: row.account_id, conversationId: row.conversation_id, analysisId: row.analysis_id });
  for (const row of db.prepare(`SELECT id,conversation_id,analysis_id,field_name,status,created_at FROM ai_customer_field_evidence WHERE customer_id=?`).all(id))
    push('ai_customer_field_evidence', row.id, 'field-evidence', '客户字段证据记录', row.created_at, 'recorded-at', row.status, 'ai-field-evidence', { conversationId: row.conversation_id, analysisId: row.analysis_id, field: row.field_name });

  const phoneOwners = new Map();
  for (const item of array(state.customers)) {
    for (const raw of [item.phone, item.rawPhone, ...array(item.legacyPhones)]) {
      const phone = normalizePhone(raw);
      if (!/^\d{8,15}$/.test(phone)) continue;
      if (!phoneOwners.has(phone)) phoneOwners.set(phone, new Set());
      phoneOwners.get(phone).add(text(item.id));
    }
  }
  const conflicts = db.prepare("SELECT canonical_phone,customer_ids_json FROM crm_identity_conflicts WHERE status='open'").all();
  const conflicted = phone => conflicts.some(row => normalizePhone(row.canonical_phone) === phone || array(parse(row.customer_ids_json)).includes(id));
  let unresolvedLegacyRecords = 0;
  const businessSources = [['followups', state.followups, '跟进记录'], ['tickets', state.tickets, '跟票记录'], ['deposits', state.deposits, '入金记录'], ['registrations', state.registrations, '报名记录'], ['operatingTasks', state.settings?.operatingTasks, '跟进任务记录']];
  for (const [table, rows, title] of businessSources) array(rows).forEach((row, index) => {
    if (!row || typeof row !== 'object') return;
    const explicit = text(row.customerId);
    let identity = 'customer-id';
    if (explicit) { if (explicit !== id) return; }
    else {
      const owners = phoneOwners.get(normalizePhone(row.phone));
      if (!owners?.has(id)) return;
      if (owners.size !== 1 || conflicted(normalizePhone(row.phone))) { unresolvedLegacyRecords++; return; }
      identity = 'unique-legacy-phone';
    }
    const when = table === 'operatingTasks' ? row.createdAt : row.date || row.createdAt;
    push(`app_state.${table}`, row.id || `legacy-index-${index}`, 'business', title, when,
      row.date && table !== 'operatingTasks' ? 'business-date' : 'recorded-at', row.status || (row.done === true ? 'completed' : ''), row.source || 'crm', {}, identity);
  });
  const sortTime = value => value ? Date.parse(value) : -Infinity;
  events.sort((a, b) => sortTime(b.at) - sortTime(a.at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const snapshot = createHash('sha256').update(JSON.stringify({ events, unresolvedLegacyRecords, ordinaryPrivateChats })).digest('hex');
  let offset = 0;
  if (cursor) {
    let decoded;
    try { if (cursor.length > 1024 || !/^[\w-]+$/.test(cursor)) throw new Error(); decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString()); } catch { throw failure(400, 'INVALID_TIMELINE_CURSOR', '时间线分页标记无效。'); }
    if (decoded.version !== 1 || decoded.customerId !== id || !Number.isSafeInteger(decoded.offset) || decoded.offset < 0)
      throw failure(400, 'INVALID_TIMELINE_CURSOR', '时间线分页标记不属于当前客户。');
    if (decoded.snapshot !== snapshot) throw failure(409, 'CUSTOMER_TIMELINE_CHANGED', '记录已变化，请重新读取时间线。');
    offset = decoded.offset;
    if (offset > events.length) throw failure(400, 'INVALID_TIMELINE_CURSOR', '时间线分页位置无效。');
  }
  const nextOffset = offset + Number(limit);
  return { customerId: id, ordinaryPrivateChats, events: events.slice(offset, nextOffset), total: events.length, snapshot,
    nextCursor: nextOffset < events.length ? Buffer.from(JSON.stringify({ version: 1, customerId: id, snapshot, offset: nextOffset })).toString('base64url') : '',
    unresolvedLegacyRecords,
    notice: '仅汇总已保存记录；历史缺失不代表未发生。私聊记录时间可能为平台消息、观测、导入或保存时刻，不代表真实首次沟通或首次保存；不包含聊天正文。' };
}

module.exports = { customerLifecycle };
