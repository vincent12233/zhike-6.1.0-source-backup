'use strict';

const { createHash, randomUUID } = require('node:crypto');
const fields = Object.freeze(['name', 'phone', 'rawPhone', 'source', 'sourceId', 'channel', 'channelId', 'assistant', 'phase', 'qualification', 'vipNumber', 'status', 'group', 'deleted']);
const allowed = new Set(fields);
const object = value => value && typeof value === 'object' && !Array.isArray(value);
function scalar(value) {
  if (value == null) return null;
  if (typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return value;
  if (typeof value === 'string' && value.length <= 512 && !/[\p{Cc}\p{Cf}]/u.test(value)) return value;
  // Do not duplicate a pasted transcript or unexpected object in the ledger.
  return { omitted: typeof value === 'string' ? (value.length > 512 ? 'oversized' : 'control-text') : 'non-scalar', sha256: createHash('sha256').update(JSON.stringify(value)).digest('hex') };
}
function safeValue(value) {
  return value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))
    || (typeof value === 'string' && value.length <= 512 && !/[\p{Cc}\p{Cf}]/u.test(value))
    || (object(value) && Object.keys(value).length === 2 && ['oversized', 'control-text', 'non-scalar'].includes(value.omitted) && /^[a-f0-9]{64}$/.test(value.sha256));
}
// Retention may preserve this strictly shaped business audit without treating it
// as a transcript copy. Never exempt arbitrary actions solely by their source.
function isBoundedStateAudit(row) {
  if (row?.source !== 'local-state-save' || row.action !== 'update' || row.analysis_id
    || row.reason !== '客户主档标量字段变更（本机状态保存）') return false;
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(row.id)
    || !/^[\p{L}\p{N}_-]{1,128}$/u.test(row.customer_id) || row.confidence !== 0
    || typeof row.created_at !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(row.created_at)
    || !Number.isFinite(Date.parse(row.created_at)) || new Date(row.created_at).toISOString() !== row.created_at) return false;
  try {
    const before = JSON.parse(row.before_json), after = JSON.parse(row.after_json);
    if (!object(before) || !object(after)) return false;
    const keys = Object.keys(before).sort(), next = Object.keys(after).sort();
    return keys.length > 0 && JSON.stringify(keys) === JSON.stringify(next)
      && keys.every(key => allowed.has(key) && safeValue(before[key]) && safeValue(after[key]));
  } catch { return false; }
}
function recordLocalStateChanges(db, beforeState, afterState, candidates = afterState.customers) {
  const previous = new Map((beforeState?.customers || []).map(row => [String(row.id).trim(), row]));
  const insert = db.prepare(`INSERT INTO customer_governance_actions(id,customer_id,action,reason,source,before_json,after_json,created_at)
    VALUES(?,?,'update','客户主档标量字段变更（本机状态保存）','local-state-save',?,?,?)`);
  const now = new Date().toISOString();
  for (const row of candidates) {
    const old = previous.get(String(row.id).trim());
    if (!old) continue;
    const before = {}, after = {};
    for (const field of fields) {
      const prior = scalar(old[field]), next = scalar(row[field]);
      if (JSON.stringify(prior) === JSON.stringify(next)) continue;
      before[field] = prior; after[field] = next;
    }
    if (Object.keys(before).length) insert.run(randomUUID(), String(row.id).trim(), JSON.stringify(before), JSON.stringify(after), now);
  }
}

module.exports = { recordLocalStateChanges, isBoundedStateAudit };
