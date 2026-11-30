'use strict';
const {validVisibleProof} = require('./ws-visible-analysis-source.cjs');

const { createHash, randomBytes, randomUUID, timingSafeEqual } = require('node:crypto');
const { existsSync, lstatSync, readdirSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const wsCore = require('./ws-workbench-core.js');
const { visibleDirectAliases } = require('./ws-capture-ingress.cjs');
const { isBoundedStateAudit } = require('./customer-state-audit.cjs');

const scope = 'active-database-logical-content';
const confirmationText = '清理当前资料库聊天原文';
const auditReason = '人工清空当前资料库到期聊天正文；外部副本与业务记录保留';
const digest = value => createHash('sha256').update(JSON.stringify(value ?? null)).digest('hex');
const fail = (code, message, status = 409) => { throw Object.assign(new Error(message), { code, status }); };
const parse = value => { try { return JSON.parse(value); } catch { return null; } };
const safeId = value => typeof value === 'string' && value.length > 0 && value.length <= 160 && !/[\p{Cc}\p{Cf}]/u.test(value);
const iso = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
function isRetentionAudit(row) {
  const before = parse(row.before_json), after = parse(row.after_json);
  return row.source === 'chat-retention' && row.action === 'update' && !row.analysis_id && row.reason === auditReason
    && before && Object.keys(before).sort().join(',') === 'accountId,conversationId,messages'
    && safeId(before.accountId) && safeId(before.conversationId) && Number.isSafeInteger(before.messages) && before.messages > 0
    && after && Object.keys(after).sort().join(',') === 'before,clearedAt,scope'
    && after.scope === scope && iso(after.before) && iso(after.clearedAt);
}
function isMetadataOnlyMergePreview(value) {
  return value && Object.keys(value).sort().join(',') === 'createdAt,duplicateId,mergeId,planHash,reason,survivorId'
    && ['duplicateId','mergeId','survivorId'].every(key => safeId(value[key])) && iso(value.createdAt)
    && typeof value.reason === 'string' && value.reason.length > 0 && value.reason.length <= 500
    && typeof value.planHash === 'string' && /^[a-f0-9]{64}$/.test(value.planHash);
}

// This inventory never opens backups or follows links. External copies are
// explicitly retained; an unresolved native queue prevents content cleanup.
function fileInventory(dataDir) {
  const inventory = [], blockers = [];
  for (const directory of ['queue', '.backups', 'backups', 'exports']) {
    const path = join(dataDir, directory);
    if (!existsSync(path)) { inventory.push({ directory, state:'not-found', files:0 }); continue; }
    try {
      if (lstatSync(path).isSymbolicLink() || !lstatSync(path).isDirectory()) throw new Error('unknown');
      const names = readdirSync(path).sort();
      const records = [];
      for (const name of names.slice(0, 1000)) {
        const file = join(path, name), stat = lstatSync(file);
        records.push({ name, bytes:stat.size, modifiedAt:stat.mtimeMs, file:stat.isFile(), linked:stat.isSymbolicLink() });
        if (directory !== 'queue') continue;
        if (!['pending.json','dead-letter.json','quarantine.json'].includes(name) || !stat.isFile() || stat.isSymbolicLink() || stat.size > 64 * 1024 * 1024) {
          blockers.push('本机队列含未核实或恢复文件，无法确认正文副本与在途任务。');
          continue;
        }
        const rows = parse(readFileSync(file, 'utf8'));
        if (!Array.isArray(rows) || rows.length) blockers.push('本机待同步、失败或隔离队列仍有内容，请先安全处理队列。');
      }
      if (names.length > 1000 && directory === 'queue') blockers.push('本机队列文件数量超出核验范围。');
      inventory.push({ directory, state:'retained', files:names.length, listingComplete:names.length <= 1000, records });
    } catch {
      inventory.push({ directory, state:'unavailable', files:null });
      if (directory === 'queue') blockers.push('无法读取本机队列，暂不能安全清理。');
    }
  }
  return { inventory, blockers:[...new Set(blockers)] };
}

const retainedCopies = Object.freeze([
  '仅清空当前 SQLite 中所选会话的消息原文、译文、自由消息元数据和会话预览；消息标识与清理审计保留。',
  'CRM 主档、群关系、业务记录、人工备注和业务快照保留；有关联 AI 或发送证据的会话会被阻止。',
  '已有备份、导出、用户下载、WhatsApp/WebView 缓存和外部保存副本不在本次清理范围。',
  '本次不删除外部文件，也不能阻止后续外部缓存写入、重新授权采集或从备份恢复产生副本。',
  '这是逻辑内容清空，不保证 SQLite WAL、空闲页、磁盘或系统备份中的历史字节被物理擦除。',
]);

function createChatRetention({ db, dataDir, getVersion, bumpVersion, clock = Date.now }) {
  const requests = new Map();
  const count = (sql, ...args) => Number(db.prepare(sql).get(...args).n);
  function input(value) {
    const accountId = value?.accountId, before = value?.before, after = value?.after || '';
    if (!safeId(accountId) || typeof before !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(before)
      || !Number.isFinite(Date.parse(before)) || new Date(before).toISOString() !== before || Date.parse(before) > clock()
      || (after && !safeId(after))) fail('CHAT_RETENTION_SCOPE_INVALID', '请选择明确账号和不晚于现在的截止时间。', 422);
    return { accountId, before, after };
  }
  function dependencies(row) {
    const args = [row.account_id, row.id], customer = row.customer_id || '';
    const dependencies = {};
    const aliases = visibleDirectAliases(row.external_id);
    dependencies.duplicate_peer_conversations = aliases.length ? count(`SELECT count(*) n FROM ws_conversations
      WHERE account_id=? AND id<>? AND lower(external_id) IN (SELECT value FROM json_each(?))`, row.account_id, row.id, JSON.stringify(aliases)) : 0;
    for (const table of ['ws_ai_analyses','ws_replies','ws_send_audit','ws_followup_alerts','ws_collection_items','ws_media_assets']) {
      dependencies[table] = count(`SELECT count(*) n FROM ${table} WHERE account_id=? AND conversation_id=?`, ...args);
    }
    dependencies.ai_jobs = count("SELECT count(*) n FROM ai_jobs WHERE (account_id=? AND conversation_id=?) OR (?<>'' AND customer_id=?)", ...args, customer, customer);
    dependencies.ai_job_evidence = count(`SELECT count(*) n FROM ai_job_evidence WHERE (account_id=? AND conversation_id=?)
      OR job_id IN (SELECT id FROM ai_jobs WHERE (account_id=? AND conversation_id=?) OR (?<>'' AND customer_id=?))
      OR message_id IN (SELECT id FROM ws_messages WHERE account_id=? AND conversation_id=?)`, ...args, ...args, customer, customer, ...args);
    dependencies.message_media = count(`SELECT count(*) n FROM ws_media_assets WHERE message_id IN
      (SELECT id FROM ws_messages WHERE account_id=? AND conversation_id=?)`, ...args);
    dependencies.message_suggestions = count(`SELECT count(*) n FROM ai_crm_suggestions WHERE source_message_id IN
      (SELECT id FROM ws_messages WHERE account_id=? AND conversation_id=?)`, ...args);
    for (const table of ['ai_customer_field_evidence','ai_crm_suggestions','hot_chat_profiles','hot_chat_events']) {
      dependencies[table] = count(`SELECT count(*) n FROM ${table} WHERE conversation_id=? OR (?<>'' AND customer_id=?)`, row.id, customer, customer);
    }
    dependencies.customer_governance_actions = 0;
    if (customer) for (const audit of db.prepare('SELECT * FROM customer_governance_actions WHERE customer_id=?').iterate(customer)) {
      if (!isRetentionAudit(audit) && !isBoundedStateAudit(audit)) dependencies.customer_governance_actions++;
    }
    // A merge keeps undo evidence, including the former conversation metadata.
    // Do not erase that ledger or pretend its original text has been cleared.
    dependencies.customer_merges = count(`SELECT count(*) n FROM customer_merges WHERE (?<>'' AND (survivor_id=? OR duplicate_id=?))
      OR NOT json_valid(changes_json) OR EXISTS (SELECT 1 FROM json_tree(CASE WHEN json_valid(changes_json) THEN changes_json ELSE '{}' END)
        WHERE value=? OR (?<>'' AND value=?))`, customer, customer, customer, row.id, customer, customer);
    dependencies.merge_previews = 0;
    for (const pending of db.prepare(`SELECT plan_json FROM customer_merge_previews WHERE NOT json_valid(plan_json)
      OR EXISTS (SELECT 1 FROM json_tree(CASE WHEN json_valid(plan_json) THEN plan_json ELSE '{}' END)
        WHERE value=? OR (?<>'' AND value=?))`).iterate(row.id, customer, customer)) {
      if (!isMetadataOnlyMergePreview(parse(pending.plan_json))) dependencies.merge_previews++;
    }
    dependencies.active_exports = count("SELECT count(*) n FROM ws_export_jobs WHERE (scope='all' OR account_id=?) AND status IN ('queued','running')", row.account_id);
    dependencies.active_capture = count('SELECT count(*) n FROM ws_capture_authorities WHERE account_id=? AND active=1', row.account_id);
    dependencies.unscoped_collection_metadata = count("SELECT count(*) n FROM ws_collection_runs WHERE account_id=? AND (last_error<>'' OR checkpoint<>'' OR cursor<>'')", row.account_id);
    return dependencies;
  }
  function inspect(row, before, external, account) {
    const stats = db.prepare(`SELECT count(*) AS total, sum(original_text<>'' OR translated_text<>'') AS retained,
      sum(created_at<? AND (original_text<>'' OR translated_text<>'')) AS expired,
      sum(translation_status='pending') AS pending_translation,
      min(created_at) AS oldest, max(created_at) AS newest
      FROM ws_messages WHERE account_id=? AND conversation_id=?`).get(before, row.account_id, row.id);
    const blockers = [...external.blockers], linked = dependencies(row);
    if (account.enabled) blockers.push('请先暂停采集并停用此账号，再申请清理。');
    if (wsCore.conversationType(row) !== 'direct') blockers.push('仅支持普通 WS 已确认的一对一会话。');
    if (!stats.retained) blockers.push('此会话没有待清理的消息正文。');
    if (stats.total > 10000) blockers.push('此会话超过本次安全核验上限 10000 条，尚未清理。');
    if (stats.pending_translation) blockers.push('仍有待保存译文，暂不能清理。');
    if (Object.values(linked).some(Boolean)) blockers.push('仍有关联 AI、发送、采集、媒体或治理证据；本流程不拆除这些依赖。');
    if (linked.duplicate_peer_conversations) blockers.push('同一私聊身份对应多个本机会话，请先核实重复会话范围。');
    const messageDigest = createHash('sha256');
    let outsideCutoff = false;
    // Keep the preview's memory bounded even when a conversation contains many
    // long originals. Blocked dependencies need no plaintext fingerprint.
    if (stats.total <= 10000 && !Object.values(linked).some(Boolean)) {
      for (const message of db.prepare('SELECT * FROM ws_messages WHERE account_id=? AND conversation_id=? ORDER BY id').iterate(row.account_id, row.id)) {
        messageDigest.update(JSON.stringify(message)).update('\n');
        const time = Date.parse(message.created_at);
        if (!Number.isFinite(time) || time >= Date.parse(before)) outsideCutoff = true;
      }
    }
    if (outsideCutoff) {
      blockers.push('会话含较新或时间不明的消息；本轮只清理全部消息均已到期的会话。');
    }
    const meta = parse(row.data_json);
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) blockers.push('会话元数据异常，需先核实来源。');
    const receipts = db.prepare(`SELECT r.receipt_json FROM ws_capture_receipts r JOIN ws_capture_authorities a ON a.id=r.authority_id
      WHERE a.account_id=? AND a.kind='direct-visible' AND a.conversation_key=?`)
      .all(row.account_id, visibleDirectAliases(row.external_id)[0] || row.external_id.toLowerCase());
    const allowedReceipt = new Set(['accountId','modulePurpose','kind','conversationKey','sessionId','authorityEpoch','scanId','scanOrdinal','packetId','chunkIndex','watermark','complete','historical','accepted','deduplicated','completedAt','coverage','acknowledgedEventIds','visibleMessageProofs']);
    if (receipts.some(item => {
      const receipt = parse(item.receipt_json);
      return !receipt || Object.keys(receipt).some(key => !allowedReceipt.has(key))
        || ['accountId','conversationKey','sessionId','scanId','packetId'].some(key => typeof receipt[key] !== 'string' || !receipt[key] || receipt[key].length > 200 || /[\p{Cc}\p{Cf}]/u.test(receipt[key]))
        || receipt.accountId !== row.account_id || receipt.kind !== 'direct-visible' || receipt.modulePurpose !== 'ordinary'
        || receipt.coverage !== 'visible-authorized-content'
        || ['authorityEpoch','scanOrdinal','chunkIndex','accepted','deduplicated'].some(key => !Number.isSafeInteger(receipt[key]) || receipt[key] < 0)
        || !Number.isSafeInteger(receipt.watermark) || receipt.watermark < -1
        || ['complete','historical'].some(key => typeof receipt[key] !== 'boolean')
        || (receipt.completedAt !== undefined && !iso(receipt.completedAt))
        || (receipt.acknowledgedEventIds !== undefined && (!Array.isArray(receipt.acknowledgedEventIds)
          || receipt.acknowledgedEventIds.some(id => typeof id !== 'string' || id.length > 240 || /[\p{Cc}\p{Cf}]/u.test(id))))
        || (receipt.visibleMessageProofs && (!Array.isArray(receipt.visibleMessageProofs) || receipt.visibleMessageProofs.some(proof => !validVisibleProof(proof))));
    })) blockers.push('采集回执含未核实字段，无法确认其中没有正文副本。');
    const result = { conversationId:row.id, customerId:row.customer_id, title:row.title, messageCount:stats.total,
      retainedMessages:Number(stats.retained || 0), expiredMessages:Number(stats.expired || 0), oldestAt:stats.oldest || '', newestAt:stats.newest || '',
      dependencies:linked, retainedReceipts:receipts.length, eligible:blockers.length === 0, blockers:[...new Set(blockers)] };
    result.fingerprint = digest({ account, row, messages:messageDigest.digest('hex'), stats, linked, receipts, blockers:result.blockers });
    return result;
  }
  function preview(value, selectedIds = null) {
    const selected = input(value);
    const account = db.prepare('SELECT id,purpose,enabled,updated_at FROM ws_accounts WHERE id=?').get(selected.accountId);
    if (!account || account.purpose !== 'ordinary') fail('CHAT_RETENTION_ACCOUNT_INVALID', '请选择普通 WS 账号。', 404);
    const external = fileInventory(dataDir);
    const rows = selectedIds
      ? db.prepare('SELECT * FROM ws_conversations WHERE account_id=? AND id IN (SELECT value FROM json_each(?)) ORDER BY id').all(account.id, JSON.stringify(selectedIds))
      : db.prepare(`SELECT c.* FROM ws_conversations c WHERE c.account_id=? AND c.id>?
          AND EXISTS(SELECT 1 FROM ws_messages m WHERE m.account_id=c.account_id AND m.conversation_id=c.id
            AND m.created_at<? AND (m.original_text<>'' OR m.translated_text<>'')) ORDER BY c.id LIMIT 201`).all(account.id, selected.after, selected.before);
    const page = rows.slice(0, 200).map(row => inspect(row, selected.before, external, account));
    const result = { ...selected, scope, defaultPolicy:'retain', automaticDeletion:false, version:getVersion(), rows:page,
      hasMore:rows.length > 200, nextCursor:rows.length > 200 ? rows[199].id : '', retainedCopies,
      externalCopies:external.inventory.map(({ records, ...item }) => item), confirmationText };
    result.fingerprint = digest({ ...result, external:external.inventory });
    return result;
  }
  function verifyVersion(version) {
    if (version === undefined) fail('CHAT_RETENTION_VERSION_REQUIRED', '请刷新资料版本后重试。', 428);
    if (String(version) !== getVersion()) fail('CHAT_RETENTION_STALE', '资料已变化，请重新预览。');
  }
  function request(value, version) {
    verifyVersion(version);
    const current = preview(value);
    if (current.fingerprint !== value.previewFingerprint) fail('CHAT_RETENTION_STALE', '预览范围或内容已变化，请重新预览。');
    const ids = value.conversationIds;
    if (!Array.isArray(ids) || !ids.length || ids.length > 50 || ids.some(id => !safeId(id)) || new Set(ids).size !== ids.length) {
      fail('CHAT_RETENTION_SCOPE_INVALID', '请明确选择 1 到 50 个可清理会话。', 422);
    }
    const selected = current.rows.filter(row => ids.includes(row.conversationId));
    if (selected.length !== ids.length || selected.some(row => !row.eligible)) fail('CHAT_RETENTION_BLOCKED', '所选会话不在当前可安全清理范围。');
    for (const [key, item] of requests) if (item.expiresAt <= clock()) requests.delete(key);
    if (requests.size >= 30) fail('CHAT_RETENTION_REQUEST_LIMIT', '待确认申请过多，请等待旧申请过期。');
    const token = randomBytes(32).toString('hex'), requestId = randomUUID();
    const exact = preview(value, ids);
    requests.set(requestId, { hash:digest(token), input:input(value), ids, fingerprint:exact.fingerprint, version:String(version), expiresAt:clock() + 900000 });
    return { requestId, confirmationToken:token, expiresInSeconds:900, scope, conversationIds:ids,
      messageCount:selected.reduce((sum, row) => sum + row.retainedMessages, 0), retainedCopies, confirmationText };
  }
  function confirm(value, version) {
    const stored = requests.get(value.requestId), supplied = digest(value.confirmationToken);
    if (!stored || !timingSafeEqual(Buffer.from(stored.hash), Buffer.from(supplied))) fail('CHAT_RETENTION_TOKEN_INVALID', '确认令牌无效、已使用或当前服务已重启。');
    if (stored.expiresAt <= clock()) { requests.delete(value.requestId); fail('CHAT_RETENTION_TOKEN_EXPIRED', '确认已过期，请重新预览。'); }
    if (value.confirmationText !== confirmationText || value.acknowledgeExternalCopies !== true
      || digest(value.conversationIds) !== digest(stored.ids)) fail('CHAT_RETENTION_CONFIRMATION_REQUIRED', '请核对精确会话范围并确认外部副本保留说明。', 422);
    db.exec('BEGIN IMMEDIATE');
    try {
      verifyVersion(version);
      if (String(version) !== stored.version) fail('CHAT_RETENTION_STALE', '资料版本已变化，请重新预览。');
      const current = preview(stored.input, stored.ids);
      if (current.fingerprint !== stored.fingerprint || current.rows.some(row => !row.eligible)) fail('CHAT_RETENTION_STALE', '正文、授权、依赖或队列已变化，请重新预览。');
      const now = new Date(clock()).toISOString();
      let cleared = 0;
      for (const item of current.rows) {
        const row = db.prepare('SELECT * FROM ws_conversations WHERE id=? AND account_id=?').get(item.conversationId, stored.input.accountId);
        const previous = parse(row.data_json), metadata = { conversationType:'direct', isGroup:false, vipGroup:false,
          historyLoaded:false, historyStale:true, coverage:'content-cleared', retentionClearedAt:now, retentionBefore:stored.input.before };
        if (['manual','phone'].includes(previous.customerMatch)) metadata.customerMatch = previous.customerMatch;
        if (['manual','verified-identity'].includes(previous.customerBindingSource)) metadata.customerBindingSource = previous.customerBindingSource;
        if (['dedicated-member-capture','private-capture-complete'].includes(previous.customerBindingTrigger)) metadata.customerBindingTrigger = previous.customerBindingTrigger;
        if (iso(previous.customerBindingVerifiedAt)) metadata.customerBindingVerifiedAt = previous.customerBindingVerifiedAt;
        if (typeof previous.customerBindingSourceFingerprint === 'string' && /^[a-f0-9]{64}$/.test(previous.customerBindingSourceFingerprint)) metadata.customerBindingSourceFingerprint = previous.customerBindingSourceFingerprint;
        const clearMessage = db.prepare(`UPDATE ws_messages SET original_text='',translated_text='',source_language='',target_language='',
          data_json=?,translation_status='skipped',translation_error='',translation_attempts=0,last_attempt_at='',updated_at=?
          WHERE account_id=? AND conversation_id=? AND id=?`);
        for (const message of db.prepare('SELECT id,data_json FROM ws_messages WHERE account_id=? AND conversation_id=?').all(row.account_id, row.id)) {
          const oldMetadata = parse(message.data_json), tombstone = { source:'retention-cleared', retentionClearedAt:now };
          // Retain only native message identifiers so a queued old alias cannot
          // create a second row containing content the operator just cleared.
          for (const key of ['legacyExternalMessageId','canonicalExternalMessageId']) {
            const value = oldMetadata?.[key];
            if (typeof value === 'string' && value.length <= 200 && !/[\p{Cc}\p{Cf}]/u.test(value)) tombstone[key] = value;
          }
          clearMessage.run(JSON.stringify(tombstone), now, row.account_id, row.id, message.id);
        }
        db.prepare("UPDATE ws_conversations SET last_message_text='',data_json=?,updated_at=? WHERE account_id=? AND id=?")
          .run(JSON.stringify(metadata), now, row.account_id, row.id);
        db.prepare(`INSERT INTO customer_governance_actions(id,customer_id,action,reason,source,before_json,after_json,created_at)
          VALUES(?,?,'update',?,'chat-retention',?,?,?)`).run(randomUUID(), row.customer_id,
          auditReason, JSON.stringify({ accountId:row.account_id, conversationId:row.id, messages:item.retainedMessages }),
          JSON.stringify({ scope, before:stored.input.before, clearedAt:now }), now);
        cleared += item.retainedMessages;
      }
      bumpVersion();
      db.exec('COMMIT');
      requests.delete(value.requestId);
      return { ok:true, scope, accountId:stored.input.accountId, before:stored.input.before, clearedAt:now,
        clearedMessages:cleared, conversations:stored.ids.length, version:getVersion(), retainedCopies };
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }
  return { preview, request, confirm };
}

module.exports = { createChatRetention, confirmationText };
