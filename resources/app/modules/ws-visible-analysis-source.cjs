'use strict';

const { createHash } = require('node:crypto');
const wsCore = require('./ws-workbench-core.js');

const limit = 1000;
const nativeDirections = new Map([['class-message-in','receive'], ['data-id-incoming','receive'],
  ['class-message-out','send'], ['data-id-outgoing','send']]);
const direct = /^[0-9]{5,25}@(c\.us|s\.whatsapp\.net|lid)$/i;
const peer = id => String(id || '').toLowerCase().replace(/@s\.whatsapp\.net$/, '@c.us');
const hash = fields => createHash('sha256').update(JSON.stringify(fields)).digest('hex');
const parse = value => { try { return JSON.parse(value); } catch { return null; } };

const questionKey = externalId => typeof externalId === 'string' && externalId.length > 0 && externalId.length <= 200 &&
  !/\s/u.test(externalId) ? hash([externalId]) : '';

function validVisibleProof(proof) {
  if (!Array.isArray(proof) || typeof proof[0] !== 'string' || typeof proof[1] !== 'string' || !/^[a-f0-9]{64}$/.test(proof[1])) return false;
  if (proof.length === 2) return true;
  return proof[2] === 'direct-author' && (proof.length === 3 || (proof.length === 4 && typeof proof[3] === 'string' && /^[a-f0-9]{64}$/.test(proof[3])));
}

// Construct this digest from the native packet on write and the stored original
// on read. A conflicting duplicate never grants access to the cached text.
function visibleMessageProof(accountId, conversationId, id, externalId, direction, body, directionSource, plainPeerBody = false, previousKey = '') {
  const fields = [accountId, conversationId, id, externalId, direction, body, directionSource];
  if (plainPeerBody && direction === 'receive' && /^[a-f0-9]{64}$/.test(previousKey)) {
    return [id,hash([...fields,'direct-author',previousKey]),'direct-author',previousKey];
  }
  if (plainPeerBody && direction === 'receive') return [id, hash([...fields, 'direct-author']), 'direct-author'];
  return [id, hash(fields)];
}

function readSnapshot(db, conversation, runtimeId) {
  const row = db.prepare(`SELECT c.*, a.enabled, a.purpose FROM ws_conversations c JOIN ws_accounts a ON a.id=c.account_id
    WHERE c.id=? AND c.account_id=?`).get(conversation.id, conversation.account_id);
  if (!row || row.enabled !== 1 || row.purpose !== 'ordinary' || row.unread_count !== 0
      || wsCore.conversationType(row) !== 'direct' || !direct.test(row.external_id)) return null;
  const key = peer(row.external_id);
  const grant = db.prepare(`SELECT a.id,a.session_id,a.epoch,s.ordinal,s.scan_id,s.chunk_count,s.runtime_id FROM ws_capture_authorities a
    JOIN ws_capture_scans s ON s.authority_id=a.id AND s.epoch=a.epoch AND s.ordinal=a.latest_ordinal AND s.ordinal=a.completed_ordinal
    WHERE a.account_id=? AND a.module_purpose='ordinary' AND a.kind='direct-visible' AND a.conversation_key=?
      AND a.active=1 AND s.complete=1 AND s.watermark=s.chunk_count-1`).get(row.account_id, key);
  if (!grant || (runtimeId && grant.runtime_id !== runtimeId) || !Number.isSafeInteger(grant.chunk_count) || grant.chunk_count < 1 || grant.chunk_count > limit) return null;
  const chunkRows = db.prepare(`SELECT chunk_index,packet_id,receipt_json FROM ws_capture_receipts
    WHERE scan_ordinal=? AND authority_id=? ORDER BY chunk_index`).iterate(grant.ordinal, grant.id);
  const lookup = db.prepare(`SELECT id,account_id,conversation_id,external_id,direction,original_text,data_json FROM ws_messages
    WHERE id=? AND account_id=? AND conversation_id=?`);
  const messages = [];
  const byId = new Map();
  const questions = new Map();
  const replies = [];
  let chunks = 0, total = 0;
  for (const chunk of chunkRows) {
    const receipt = parse(chunk.receipt_json);
    if (chunk.chunk_index !== chunks++ || !receipt || receipt.chunkIndex !== chunk.chunk_index || receipt.packetId !== chunk.packet_id
        || receipt.accountId !== row.account_id || receipt.sessionId !== grant.session_id || receipt.authorityEpoch !== grant.epoch
        || receipt.scanOrdinal !== grant.ordinal || grant.scan_id !== JSON.stringify([receipt.conversationKey, receipt.scanId])
        || receipt.kind !== 'direct-visible' || receipt.modulePurpose !== 'ordinary' || peer(receipt.conversationKey) !== key
        || receipt.coverage !== 'visible-authorized-content' || !Array.isArray(receipt.visibleMessageProofs)
        || receipt.visibleMessageProofs.length !== receipt.accepted + receipt.deduplicated) return null;
    total += receipt.visibleMessageProofs.length;
    if (total > limit) return null;
    for (const proof of receipt.visibleMessageProofs) {
      if (!validVisibleProof(proof)) return null;
      if (byId.has(proof[0])) {
        if (byId.get(proof[0]) !== proof[1]) return null;
        continue;
      }
      const message = lookup.get(proof[0], row.account_id, row.id);
      if (!message) return null;
      const meta = parse(message.data_json);
      if (!meta || meta.source !== 'ws-webview2' || meta.previewOnly !== false || meta.directionVersion !== 4
          || meta.canonicalExternalMessageId !== message.external_id || nativeDirections.get(meta.directionSource) !== message.direction
          || !message.external_id || /\s/.test(message.external_id) || direct.test(message.external_id) || !message.original_text.trim()) return null;
      const envelope = /^(true|false)_([^_]+)_/i.exec(message.external_id);
      if (envelope && (peer(envelope[2]) !== key || message.direction !== (envelope[1].toLowerCase() === 'true' ? 'send' : 'receive'))) return null;
      if (!envelope && meta.directionSource.startsWith('data-id-')) return null;
      const plainPeerBody = proof[2] === 'direct-author';
      if (plainPeerBody && message.direction !== 'receive') return null;
      const [,digest] = visibleMessageProof(row.account_id, row.id, message.id, message.external_id, message.direction,
        message.original_text, meta.directionSource, plainPeerBody, proof[3]);
      if (digest !== proof[1]) return null;
      // Exclude mutable translations, sender labels and other unproven metadata.
      message.data_json = JSON.stringify({ source:meta.source, directionSource:meta.directionSource, directionVersion:4, previewOnly:false,
        ...(plainPeerBody && { bodyAttribution:'direct-author' }) });
      if (message.direction === 'send') questions.set(questionKey(message.external_id),message.external_id);
      if (proof.length === 4) replies.push([message,proof[3]]);
      byId.set(message.id, digest);
      messages.push(message);
    }
  }
  if (chunks !== grant.chunk_count || !messages.length) return null;
  for (const [answer,key] of replies) answer.previousQuestionExternalId = questions.get(key);
  return { sourceFingerprint:hash(['direct-visible-v2', row.account_id, row.id, grant.session_id, grant.epoch,
    grant.ordinal, [...byId]]), messages };
}

function readVisibleAnalysisSource(db, conversation, runtimeId = '') {
  if (!conversation?.id || !conversation.account_id) return null;
  if (db.isTransaction) return readSnapshot(db, conversation, runtimeId);
  // Authority, receipts and originals must come from one SQLite snapshot.
  db.exec('BEGIN');
  try {
    const result = readSnapshot(db, conversation, runtimeId);
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

module.exports = { readVisibleAnalysisSource, visibleMessageProof, questionKey, validVisibleProof };
