'use strict';

const {candidatePhones,isStableCaptureMemberIdentity,normalizeMemberIdentity} = require('./ws-group-monitor-core.js');
const registered = new WeakSet();

function registerReportPhones(db) {
  if (registered.has(db)) return;
  db.function('zk_filing_peer_phone',{deterministic:true}, externalId => {
    if (isStableCaptureMemberIdentity(externalId)) return normalizeMemberIdentity(externalId).phone;
    if (/^\+?[\d\s().-]+$/.test(externalId) && /^\d{8,15}$/.test(externalId.replace(/\D/g,''))) return normalizeMemberIdentity(externalId).phone;
    return '';
  });
  db.function('zk_filing_customer_phones',{deterministic:true}, data => JSON.stringify([...candidatePhones(JSON.parse(data))]));
  registered.add(db);
}

// 网页采集只计有已读私聊正文回执的消息；同一消息在多个回执里出现也只计一次。
function readFilingReports(db, accountId, customerId) {
  registerReportPhones(db);
  const all = accountId === null;
  const sources = `WITH excluded_customers AS MATERIALIZED (
    SELECT k.id FROM customers k WHERE EXISTS (SELECT 1 FROM ws_group_exclusions) AND
      (k.phone_normalized IN (SELECT phone FROM ws_group_exclusions) OR EXISTS (
        SELECT 1 FROM json_each(zk_filing_customer_phones(CASE WHEN json_valid(k.data_json) THEN k.data_json END)) p
        JOIN ws_group_exclusions x ON x.phone=p.value
      ))
  ), web_ids AS (
    SELECT a.account_id, json_extract(p.value,'$[0]') id FROM ws_capture_authorities a
    JOIN ws_capture_scans s ON s.authority_id=a.id AND s.complete=1
    JOIN ws_capture_receipts r ON r.scan_ordinal=s.ordinal AND r.authority_id=a.id
    JOIN json_each(r.receipt_json,'$.visibleMessageProofs') p
    WHERE ${all ? '' : 'a.account_id=$account AND'} a.module_purpose='ordinary' AND a.kind='direct-visible'
  )`;
  const origin = "json_extract(CASE WHEN json_valid(m.data_json) THEN m.data_json END,'$.source')";
  const source = `FROM ws_messages m
    JOIN ws_conversations c ON c.id=m.conversation_id AND c.account_id=m.account_id
    ${all ? "JOIN ws_accounts a ON a.id=m.account_id AND a.purpose='ordinary'" : ''}
    WHERE ${all ? '' : 'm.account_id=$account AND'}
      COALESCE(c.customer_id,'') NOT IN (SELECT id FROM excluded_customers)
      AND (NOT EXISTS (SELECT 1 FROM ws_group_exclusions)
        OR zk_filing_peer_phone(c.external_id) NOT IN (SELECT phone FROM ws_group_exclusions))
      AND (${origin} IN ('ordinary-linked-history','ordinary-txt-import')
      OR (${origin}='ws-webview2' AND (m.account_id,m.id) IN (SELECT account_id,id FROM web_ids)))`;
  const params = all ? {} : {account:accountId};
  const evidenceQuery = `${sources}, incoming AS (
    SELECT m.account_id,m.id,m.conversation_id,m.original_text,m.created_at,m.data_json ${source} AND m.direction='receive'
  )
  SELECT m.account_id accountId,k.id customerId,k.name customerName,e.field_name field,e.value_json appliedValue,
    e.created_at appliedAt,m.id messageId,m.created_at sentAt,q.id questionMessageId,
    CASE WHEN m.original_text<>'' AND q.original_text<>'' AND json_extract(m.data_json,'$.retentionClearedAt') IS NULL
      AND json_extract(q.data_json,'$.retentionClearedAt') IS NULL THEN q.original_text ELSE '' END questionText,
    json_extract(m.data_json,'$.importTimestamp') importTimestamp,
    CASE WHEN m.original_text<>'' AND json_extract(m.data_json,'$.retentionClearedAt') IS NULL
      THEN e.source_text ELSE '' END excerpt
  FROM incoming m JOIN ai_customer_field_evidence e ON e.conversation_id=m.conversation_id
    AND e.analysis_id=(CASE WHEN json_extract(m.data_json,'$.source')='ordinary-txt-import' THEN 'ordinary-import:' ELSE 'ordinary:' END)||m.id
    AND (e.source_msg_id=m.id OR COALESCE(e.source_msg_id,'')='')
  LEFT JOIN ws_messages q ON q.id=substr(e.evidence_tag,length('ordinary-question:')+1)
    AND e.evidence_tag LIKE 'ordinary-question:%' AND q.conversation_id=m.conversation_id AND q.account_id=m.account_id AND q.direction='send'
  JOIN customers k ON k.id=e.customer_id AND k.deleted=0
  WHERE ${customerId === undefined ? '' : 'k.id=$customer AND'} k.id NOT IN (SELECT id FROM excluded_customers)
    AND e.status='accepted' AND e.field_name IN ('age','occupation','city','investment_years','investor','preferred_name','gender','work_context','holdings','investment_habits','investment_preferences','family_context','life_interests','future_plans')
  ORDER BY e.created_at DESC,e.id DESC`;
  if (customerId !== undefined) {
    const row = db.prepare(evidenceQuery + ' LIMIT 1').get({...params,customer:customerId});
    if (!row) return null;
    try { row.appliedValue = JSON.parse(row.appliedValue); }
    catch { row.appliedValue = null; }
    return row;
  }
  const counts = db.prepare(`${sources} SELECT m.account_id AS accountId, ${all ? 'a.display_name' : "''"} AS name,
    CASE WHEN EXISTS (SELECT 1 FROM customers k WHERE k.id=c.customer_id AND k.deleted=0) THEN c.customer_id END AS matchedId,
    COUNT(*) messages, COUNT(DISTINCT c.id) conversations,
    COUNT(CASE WHEN ${origin}='ordinary-linked-history' THEN 1 END) deviceMessages,
    COUNT(DISTINCT CASE WHEN ${origin}='ordinary-linked-history' THEN c.id END) deviceConversations
    ${source} GROUP BY m.account_id, matchedId ORDER BY name, m.account_id`).all(params);
  const rows = db.prepare(evidenceQuery).all(params);
  const accounts = new Map();
  const empty = () => ({messages:0,conversations:0,deviceMessages:0,deviceConversations:0,matchedCustomers:0,filledCustomers:0,filledFields:0,entries:[]});
  const totals = empty();
  const matched = new Set();
  const customers = new Set();
  const fields = new Set();
  for (const group of counts) {
    if (!accounts.has(group.accountId)) accounts.set(group.accountId, {
      accountId:group.accountId, name:group.name || group.accountId, report:empty(), customers:new Set(), fields:new Set()
    });
    const {report} = accounts.get(group.accountId);
    for (const key of ['messages','conversations','deviceMessages','deviceConversations']) {
      report[key] += group[key];
      totals[key] += group[key];
    }
    if (group.matchedId != null) { report.matchedCustomers++; matched.add(group.matchedId); }
  }
  for (const {accountId:id,...row} of rows) {
    const account = accounts.get(id);
    const field = JSON.stringify([row.customerId,row.field]);
    customers.add(row.customerId);
    fields.add(field);
    account.customers.add(row.customerId);
    account.fields.add(field);
    try { row.appliedValue = JSON.parse(row.appliedValue); }
    catch { row.appliedValue = null; }
    account.report.entries.push(row);
  }
  totals.matchedCustomers = matched.size;
  totals.filledCustomers = customers.size;
  totals.filledFields = fields.size;
  const results = Array.from(accounts.values(), ({accountId,name,report,customers,fields}) => {
    report.filledCustomers = customers.size;
    report.filledFields = fields.size;
    return {accountId,name,report};
  });
  if (!all) return results[0]?.report || empty();
  delete totals.entries;
  return {totals,accounts:results};
}

function readOrdinaryFilingReport(db, accountId) { return readFilingReports(db,accountId); }
function readAllOrdinaryFilingReports(db) { return readFilingReports(db,null); }

function latestCustomerFiling(db, customerId) { return readFilingReports(db,null,customerId); }

module.exports = {readOrdinaryFilingReport,readAllOrdinaryFilingReports,latestCustomerFiling};
