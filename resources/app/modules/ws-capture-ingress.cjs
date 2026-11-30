'use strict';

const { createHash } = require('node:crypto');
const wsCore = require('./ws-workbench-core.js');
const groupMonitor = require('./ws-group-monitor-core.js');
const { admitGroupEvidence, isBoundOpenedPaneEvidence } = require('./ws-group-index.cjs');

const protocol = 'zhike.ws.ingest.batch.v2';
const roleForKind = Object.freeze({ 'direct-visible': 'ordinary', 'direct-catalog': 'ordinary',
  'group-catalog': 'group-monitor', 'group-members': 'group-monitor' });
const groupJid = /^[a-z0-9._-]{1,195}@g\.us$/;
const directJid = /^[0-9]{5,25}@(c\.us|s\.whatsapp\.net|lid)$/i;
const numericPeerJid = /^([0-9]{5,25})@(?:c\.us|s\.whatsapp\.net)$/i;
const maximumMembershipFutureSkewMs = 60 * 1000;

function captureError(code, message, status = 422) {
  return Object.assign(new Error(message), { code, status });
}

const invalid = () => captureError('WS_CAPTURE_INVALID', '采集数据或会话范围无效。');
const staleAuthority = () => captureError('WS_CAPTURE_STALE_AUTHORITY', '采集授权已变更，请使用当前会话重新采集。', 409);
const staleScan = () => captureError('WS_CAPTURE_STALE_SCAN', '采集扫描已失效，请等待当前会话重新采集。', 409);
const packetConflict = () => captureError('WS_CAPTURE_PACKET_CONFLICT', '同一采集数据键对应不同内容。', 409);

function identifier(value, max, min = 1) {
  return typeof value === 'string' && value.length >= min && value.length <= max && /^[A-Za-z0-9_.:-]+$/.test(value);
}

function conversationKey(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 200 && value === value.trim() && !/[\p{Cc}\p{Cf}]/u.test(value);
}

function visibleDirectAliases(key) {
  const peer = numericPeerJid.exec(key)?.[1];
  return peer ? [`${peer}@c.us`, `${peer}@s.whatsapp.net`] : [];
}

function isVisibleDirectKey(key) {
  return conversationKey(key) && directJid.test(key);
}

function authorityConversationKey(value) {
  return value.kind === 'direct-visible' ? visibleDirectAliases(value.conversationKey)[0] || value.conversationKey : value.conversationKey;
}

function storedScanId(value, scanId) {
  // Equivalent aliases share a watermark, but each scan binds its observed JID.
  return value.kind === 'direct-visible' ? JSON.stringify([value.conversationKey, scanId]) : scanId;
}

function scope(body) {
  const { accountId, modulePurpose, kind, conversationKey: key, sessionId } = body || {};
  const catalog = kind === 'direct-catalog' || kind === 'group-catalog';
  const membership = kind === 'group-members';
  const target = body?.targetId ?? '';
  const profile = body?.profileId ?? '';
  const targetGrantEpoch = body?.targetGrantEpoch ?? 0;
  if (!Object.hasOwn(roleForKind, kind) || roleForKind[kind] !== modulePurpose
      || !identifier(accountId, 120) || !identifier(sessionId, 128, 16)
      || (catalog ? key !== '' : !conversationKey(key))
      || (membership ? !groupJid.test(key) || !identifier(target, 160) || !identifier(profile, 160)
        || !Number.isSafeInteger(targetGrantEpoch) || targetGrantEpoch < 1 : target !== '' || profile !== '' || targetGrantEpoch !== 0)
      || (kind === 'direct-visible' && !isVisibleDirectKey(key))) throw invalid();
  return { accountId, modulePurpose, kind, conversationKey: key, sessionId, profileId: profile, targetId: target, targetGrantEpoch };
}

function requirePositive(value) {
  if (!Number.isSafeInteger(value) || value < 1) throw invalid();
  return value;
}

function packet(body, raw) {
  const bound = scope(body);
  const { scanId, packetId, chunkIndex, chunkCount, final } = body;
  if (!identifier(scanId, 160) || !identifier(packetId, 160) || !Number.isSafeInteger(chunkIndex)
      || !Number.isSafeInteger(chunkCount) || chunkCount < 1 || chunkCount > 4096 || chunkIndex < 0 || chunkIndex >= chunkCount
      || typeof final !== 'boolean' || (final && chunkIndex !== chunkCount - 1)) throw invalid();
  return { ...bound, authorityEpoch: requirePositive(body.authorityEpoch), scanOrdinal: requirePositive(body.scanOrdinal),
    scanId, packetId, chunkIndex, chunkCount, final, digest: createHash('sha256').update(raw).digest('hex') };
}

function admitPayload(body, value) {
  const rows = (key, limit) => {
    const items = body[key] ?? [];
    if (!Array.isArray(items) || items.length > limit || items.some(row => !row || typeof row !== 'object'
        || Array.isArray(row) || (row.accountId != null && row.accountId !== value.accountId))) throw invalid();
    return items;
  };
  const messages = rows('messages', 1000);
  const groupEvents = rows('groupEvents', 1000);
  const checkpoints = rows('checkpoints', 5000);
  if (value.kind === 'group-members') {
    const sourceTime = time => typeof time === 'string' && time.length <= 80 && /^\d{4}-\d{2}-\d{2}T/.test(time) ? Date.parse(time) : NaN;
    // Late delivery is supported. Only future observations and events later
    // than the same collector's observation can put a membership ahead of reality.
    const latestObservation = Date.now() + maximumMembershipFutureSkewMs;
    if (body.scope !== 'background-collector' || body.connectorId !== 'desktop-webview2'
      || messages.length || checkpoints.length || groupEvents.some(event => {
      const observedAt = sourceTime(event.observedAt);
      const eventAt = event.type === 'observed' ? observedAt : sourceTime(event.eventAt);
      return event.accountId !== value.accountId || event.profileId !== value.profileId || event.targetId !== value.targetId
        || event.groupJid !== value.conversationKey || event.source !== 'ws-native-group-monitor'
        || !['joined', 'left', 'removed', 'observed'].includes(event.type)
        || !Number.isFinite(observedAt) || !Number.isFinite(eventAt) || observedAt > latestObservation || eventAt > observedAt
        || typeof event.sourceEventId !== 'string' || !event.sourceEventId.trim() || event.sourceEventId.length > 240
        || !groupMonitor.isStableCaptureMemberIdentity(event.memberId);
    })) throw invalid();
    return { messages, checkpoints, groupEvents: groupEvents.map(event => event.type === 'observed' ? { ...event, eventAt: event.observedAt } : event) };
  }
  if (groupEvents.length || (messages.length && value.kind !== 'direct-visible')) throw invalid();
  if (value.kind === 'group-catalog') {
    if (body.scope !== 'background-collector' || body.connectorId !== 'desktop-webview2'
      || checkpoints.some(item => !groupJid.test(item.conversationKey) || wsCore.conversationType(item) !== 'group')) throw invalid();
    if (checkpoints.some(item => isBoundOpenedPaneEvidence(item.identityEvidence))) {
      const coverage = checkpoints[0]?.coverage;
      if (value.chunkCount !== 1 || !value.final || checkpoints.length > (coverage === 'opened-group-only' ? 1 : 16)
          || checkpoints.some(item => !isBoundOpenedPaneEvidence(item.identityEvidence) || item.coverage !== coverage)
          || new Set(checkpoints.map(item => item.conversationKey)).size !== checkpoints.length) throw invalid();
    }
    return { messages, groupEvents, checkpoints: checkpoints.map(item => {
      const evidence = admitGroupEvidence(item);
      if (!evidence) throw invalid();
      return { conversationKey: item.conversationKey, displayName: item.displayName, conversationType: 'group',
        discoverySource: 'ws-native-group-catalog', ...evidence };
    }) };
  }
  if ((value.kind === 'direct-visible' && (body.scope !== 'visible-authorized-content' || body.connectorId !== 'desktop-webview2'))
      || checkpoints.some(item => !conversationKey(item.conversationKey) || wsCore.conversationType(item) !== 'direct'
      || item.historyLoaded === true || (value.kind === 'direct-visible' && item.conversationKey !== value.conversationKey))
      || messages.some(item => item.conversationKey !== value.conversationKey || wsCore.conversationType(item) !== 'direct'
        || typeof item.externalMessageId !== 'string' || !item.externalMessageId.trim() || item.externalMessageId.length > 200
        || typeof item.body !== 'string' || !item.body.trim() || item.previewOnly === true
        || typeof item.directionSource !== 'string' || !item.directionSource.trim())) throw invalid();
  const directCheckpoints = !checkpoints.length && messages.length ? [{ conversationKey: value.conversationKey }] : checkpoints;
  return { messages, groupEvents, checkpoints: directCheckpoints.map(item => ({ conversationKey: item.conversationKey,
    conversationType: 'direct', displayName: item.displayName, unreadCount: item.unreadCount, lastMessageAt: item.lastMessageAt,
    ...(value.kind === 'direct-catalog' && item.explicitDirectoryRead === true && item.unreadCount === 0
      && /^\d{5,25}@(c\.us|s\.whatsapp\.net|lid)$/.test(item.conversationKey) ? { ordinaryReadKnown:true } : {}),
    lastMessagePreview: item.lastMessagePreview, listFingerprint: item.lastMessageFingerprint,
    coverage: value.kind === 'direct-catalog' ? 'rendered-list-only' : 'visible-authorized-content' })) };
}

function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try { db.exec('ROLLBACK'); } catch { /* A storage failure can already have aborted the transaction. */ }
    throw error;
  }
}

function requireActiveBusinessScope(db, value) {
  const account = db.prepare('SELECT enabled,purpose FROM ws_accounts WHERE id=?').get(value.accountId);
  if (!account?.enabled || account.purpose !== value.modulePurpose) throw staleAuthority();
  if (value.kind !== 'group-members') return;
  const target = db.prepare(`SELECT t.id FROM ws_group_monitor_targets t JOIN ws_group_monitor_profiles p ON p.id=t.profile_id
    WHERE t.id=? AND t.profile_id=? AND t.account_id=? AND p.account_id=? AND t.group_jid=?
      AND t.enabled=1 AND p.enabled=1 AND t.target_grant_epoch=?`).get(value.targetId, value.profileId, value.accountId,
    value.accountId, value.conversationKey, value.targetGrantEpoch);
  if (!target) throw staleAuthority();
}

function scopeRow(db, value) {
  return db.prepare(`SELECT * FROM ws_capture_authorities
    WHERE account_id=? AND module_purpose=? AND kind=? AND conversation_key=?`).get(value.accountId, value.modulePurpose,
    value.kind, authorityConversationKey(value));
}

function sameOwner(row, value) {
  return row?.active === 1 && row.session_id === value.sessionId && row.profile_id === value.profileId
    && row.target_id === value.targetId && row.target_grant_epoch === value.targetGrantEpoch;
}

function requireAuthority(db, value, epoch) {
  requireActiveBusinessScope(db, value);
  const row = scopeRow(db, value);
  if (!sameOwner(row, value) || row.epoch !== epoch) throw staleAuthority();
  return row;
}

function changeAuthority(db, body, verifyScope) {
  const value = scope(body);
  if (!['acquire', 'revoke'].includes(body.action)) throw invalid();
  return transaction(db, () => {
    if (body.action === 'revoke') {
      const row = requireAuthority(db, value, requirePositive(body.authorityEpoch));
      db.prepare('UPDATE ws_capture_authorities SET active=0 WHERE id=?').run(row.id);
      return { revoked: true };
    }
    requireActiveBusinessScope(db, value);
    verifyScope?.(value);
    const prior = scopeRow(db, value);
    if (sameOwner(prior, value)) return { authority: { ...value, authorityEpoch: prior.epoch } };
    if (prior && prior.session_id !== value.sessionId) {
      const retired = db.prepare('SELECT 1 FROM ws_capture_retired_sessions WHERE authority_id=? AND session_id=?').get(prior.id, value.sessionId);
      if (retired) throw staleAuthority();
      db.prepare('INSERT INTO ws_capture_retired_sessions(authority_id,session_id) VALUES(?,?)').run(prior.id, prior.session_id);
    }
    const { epoch } = db.prepare('UPDATE ws_capture_epoch SET epoch=epoch+1 WHERE id=1 RETURNING epoch').get();
    db.prepare(`INSERT INTO ws_capture_authorities(account_id,module_purpose,kind,conversation_key,session_id,profile_id,target_id,target_grant_epoch,epoch,active)
      VALUES(?,?,?,?,?,?,?,?,?,1) ON CONFLICT(account_id,module_purpose,kind,conversation_key) DO UPDATE SET
      session_id=excluded.session_id,profile_id=excluded.profile_id,target_id=excluded.target_id,
      target_grant_epoch=excluded.target_grant_epoch,epoch=excluded.epoch,active=1,latest_ordinal=NULL`)
      .run(value.accountId, value.modulePurpose, value.kind, authorityConversationKey(value), value.sessionId, value.profileId,
        value.targetId, value.targetGrantEpoch, epoch);
    return { authority: { ...value, authorityEpoch: epoch } };
  });
}

function beginScan(db, body, runtimeId, verifyScope) {
  const value = scope(body);
  const authorityEpoch = requirePositive(body.authorityEpoch);
  const scanId = body.scanId;
  if (!identifier(scanId, 160)) throw invalid();
  return transaction(db, () => {
    const owner = requireAuthority(db, value, authorityEpoch);
    verifyScope?.(value);
    const boundScanId = storedScanId(value, scanId);
    let row = db.prepare('SELECT ordinal FROM ws_capture_scans WHERE authority_id=? AND epoch=? AND scan_id=?')
      .get(owner.id, authorityEpoch, boundScanId);
    if (!row) {
      row = db.prepare('INSERT INTO ws_capture_scans(authority_id,epoch,scan_id,runtime_id) VALUES(?,?,?,?) RETURNING ordinal')
        .get(owner.id, authorityEpoch, boundScanId, runtimeId);
      db.prepare('UPDATE ws_capture_authorities SET latest_ordinal=? WHERE id=?').run(row.ordinal, owner.id);
    }
    return { scan: { ...value, authorityEpoch, scanId, scanOrdinal: row.ordinal } };
  });
}

function prepareInTransaction(db, value) {
  const owner = requireAuthority(db, value, value.authorityEpoch);
  const scan = db.prepare('SELECT * FROM ws_capture_scans WHERE ordinal=? AND authority_id=? AND epoch=? AND scan_id=?')
    .get(value.scanOrdinal, owner.id, value.authorityEpoch, storedScanId(value, value.scanId));
  if (!scan) throw staleScan();
  const prior = db.prepare(`SELECT packet_id,digest,receipt_json FROM ws_capture_receipts
    WHERE authority_id=? AND (packet_id=? OR (scan_ordinal=? AND chunk_index=?))`).all(owner.id, value.packetId,
    value.scanOrdinal, value.chunkIndex);
  if (prior.length) {
    if (prior.length !== 1 || prior[0].packet_id !== value.packetId || prior[0].digest !== value.digest) throw packetConflict();
    const receipt = JSON.parse(prior[0].receipt_json);
    delete receipt.visibleMessageProofs;
    return { replay: { receipt, replay: true } };
  }
  if (scan.chunk_count !== null && scan.chunk_count !== value.chunkCount) throw packetConflict();
  const historical = owner.latest_ordinal !== value.scanOrdinal;
  const laterChunk = db.prepare('SELECT 1 FROM ws_capture_receipts WHERE scan_ordinal=? AND chunk_index>? LIMIT 1')
    .get(value.scanOrdinal, value.chunkIndex);
  return { owner, scan, historical, project: !historical && !laterChunk };
}

function finishInTransaction(db, value, prepared, response, acknowledgedEventIds, visibleMessageProofs) {
  const { owner, scan } = prepared;
  db.prepare(`INSERT INTO ws_capture_receipts(scan_ordinal,authority_id,chunk_index,packet_id,digest,final,receipt_json)
    VALUES(?,?,?,?,?,?, '{}')`).run(value.scanOrdinal, owner.id, value.chunkIndex, value.packetId, value.digest, Number(value.final));
  let watermark = scan.watermark;
  let complete = false;
  const chunks = db.prepare(`SELECT chunk_index,final FROM ws_capture_receipts
    WHERE scan_ordinal=? AND chunk_index>? ORDER BY chunk_index`).all(value.scanOrdinal, watermark);
  for (const row of chunks) {
    if (row.chunk_index !== watermark + 1) break;
    watermark = row.chunk_index;
    complete = Boolean(row.final);
  }
  db.prepare('UPDATE ws_capture_scans SET chunk_count=?,watermark=?,complete=? WHERE ordinal=?')
    .run(value.chunkCount, watermark, Number(complete), value.scanOrdinal);
  if (complete && !prepared.historical) db.prepare('UPDATE ws_capture_authorities SET completed_ordinal=? WHERE id=?').run(value.scanOrdinal, owner.id);
  const receipt = { accountId: value.accountId, modulePurpose: value.modulePurpose, kind: value.kind,
    conversationKey: value.conversationKey, sessionId: value.sessionId, authorityEpoch: value.authorityEpoch,
    scanId: value.scanId, scanOrdinal: value.scanOrdinal, packetId: value.packetId, chunkIndex: value.chunkIndex,
    watermark, complete, historical: prepared.historical, accepted: response.accepted, deduplicated: response.deduplicated,
    ...(value.kind === 'group-catalog' && complete && !prepared.historical ? { completedAt: new Date().toISOString() } : {}),
    ...(value.kind === 'direct-visible' ? { coverage: 'visible-authorized-content' } : {}), acknowledgedEventIds };
  db.prepare('UPDATE ws_capture_receipts SET receipt_json=? WHERE scan_ordinal=? AND chunk_index=?')
    .run(JSON.stringify({ ...receipt, visibleMessageProofs }), value.scanOrdinal, value.chunkIndex);
  return { receipt, replay: false };
}

module.exports = { protocol, captureError, invalid, packet, admitPayload, visibleDirectAliases, isVisibleDirectKey, changeAuthority, beginScan,
  prepareInTransaction, finishInTransaction };
