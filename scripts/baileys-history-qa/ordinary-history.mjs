import { historyTextBody, normalizeHistoryText } from './history-records.mjs';

const pendingEvidence = Symbol('pending message source');
const neutralContext = new Set(['expiration','ephemeralSettingTimestamp','ephemeralSharedSecret','disappearingMode','forwardingScore','isForwarded']);
function present(value) {
  return value != null && (!Array.isArray(value) || value.length > 0);
}
export function textEvidence(message) {
  if (message[pendingEvidence]) return message[pendingEvidence];
  const body = historyTextBody(message);
  const extended = body.extendedTextMessage;
  const type = typeof body.conversation === 'string' ? 'chat' : 'extendedTextMessage';
  const context = extended?.contextInfo;
  const pairs = Object.entries(context || {}).filter(([,v]) => present(v));
  const forwarded = context?.isForwarded === true || Number(context?.forwardingScore || 0) > 0 ||
    pairs.some(([key]) => /^forwarded/i.test(key));
  const quoted = Boolean(context?.quotedMessage || context?.stanzaId || context?.participant || context?.remoteJid);
  const payloadKeys = Object.keys(body).filter(k => k !== 'messageContextInfo' && present(body[k]));
  const neutralEnvelope = Object.entries(body.messageContextInfo || {}).every(([k,v]) => !present(v) ||
    ['deviceListMetadata','deviceListMetadataVersion','messageSecret'].includes(k));
  const direct = !message.key.fromMe && !forwarded && !quoted && neutralEnvelope && payloadKeys.length === 1 &&
    payloadKeys[0] === (type === 'chat' ? 'conversation' : 'extendedTextMessage') &&
    (!context || typeof context === 'object') && pairs.every(([k]) => neutralContext.has(k)) &&
    (context?.forwardingScore == null || context.forwardingScore === 0) &&
    (context?.isForwarded == null || context.isForwarded === false);
  return {is_from_me:message.key.fromMe,is_forwarded:forwarded,has_quoted_msg:quoted,msg_type:type,
    evidence:direct ? 'direct_text_non_forwarded' : 'ineligible'};
}

// Hold only eligible text while the linked device supplies a phone mapping.
// The queue belongs to one socket and never writes unresolved bodies to disk.
export function pendingHistoryTexts(accountId) {
  const rows = new Map();
  let bytes = 0;
  function drop(key, row) {
    rows.delete(key);
    bytes -= row.bytes;
  }
  return {
    add(message) {
      const record = normalizeHistoryText(accountId, message);
      if (!record?.conversationKey.endsWith('@lid')) return;
      const key = JSON.stringify([record.conversationKey,record.direction,record.messageId]);
      const size = Buffer.byteLength(record.body) + Buffer.byteLength(key) + 128;
      if (rows.has(key) || size > 4*1024*1024) return;
      while (rows.size >= 4096 || bytes + size > 4*1024*1024) drop(...rows.entries().next().value);
      const body = message.message?.extendedTextMessage?.contextInfo
        ? {extendedTextMessage:{text:record.body,contextInfo:{}}} : {conversation:record.body};
      rows.set(key,{peer:record.conversationKey,bytes:size,expires:Date.now()+600000,
        message:{[pendingEvidence]:textEvidence(message),key:{remoteJid:record.conversationKey,id:record.messageId,fromMe:record.direction==='outgoing'},
          messageTimestamp:Number(message.messageTimestamp),message:body}});
      bytes += size;
    },
    take(canRead, resolved) {
      const ready = [];
      for (const [key,row] of rows) {
        if (row.expires <= Date.now() || !canRead(row.peer)) drop(key,row);
        else if (resolved(row.peer)) { ready.push(row.message); drop(key,row); }
      }
      return ready;
    },
    peers() { return new Set(Array.from(rows.values(),row=>row.peer)); },
  };
}

// Send history requests to this account's primary device, never to the contact.
// The protocol field is named Ms but expects Unix seconds (as in whatsmeow).
export async function requestPeerHistory(sock, proto, count, key, timestampSeconds) {
  const own = String(sock.user?.id || '').replace(/:\d+@/, '@');
  if (!/^\d+@s\.whatsapp\.net$/.test(own) || typeof sock.relayMessage !== 'function') {
    throw new Error('Authenticated primary-device history transport unavailable');
  }
  if (!/^\d+@(s\.whatsapp\.net|lid)$/.test(key?.remoteJid || '') ||
      typeof key?.id !== 'string' || !key.id || typeof key?.fromMe !== 'boolean' ||
      !Number.isSafeInteger(count) || count <= 0 ||
      !Number.isSafeInteger(timestampSeconds) || timestampSeconds <= 0 || timestampSeconds >= 1e11) {
    throw new Error('A direct-chat message anchor and Unix seconds are required');
  }
  return sock.relayMessage(own, {
    protocolMessage: {
      type: proto.Message.ProtocolMessage.Type.PEER_DATA_OPERATION_REQUEST_MESSAGE,
      peerDataOperationRequestMessage: {
        peerDataOperationRequestType: proto.Message.PeerDataOperationRequestType.HISTORY_SYNC_ON_DEMAND,
        historySyncOnDemandRequest: {
          chatJid: key.remoteJid,
          oldestMsgId: key.id,
          oldestMsgFromMe: key.fromMe,
          onDemandMsgCount: count,
          oldestMsgTimestampMs: timestampSeconds,
        },
      },
    },
  }, {
    additionalAttributes: { category: 'peer', push_priority: 'high_force', privacy_sensitive: '1' },
    additionalNodes: [{ tag: 'meta', attrs: { appdata: 'default' } }],
  });
}

export function mergeHistoryAliases(packet, aliases = new Map()) {
  function link(lid, phone) {
    if (!/^\d+@lid$/.test(lid) || !/^\d+@s\.whatsapp\.net$/.test(phone)) return;
    if (aliases.get(lid)?.has(phone)) return;
    const peers = new Set([lid, phone, ...(aliases.get(lid) || []), ...(aliases.get(phone) || [])]);
    for (const peer of peers) aliases.set(peer, peers);
  }
  for (const mapping of packet.lidPnMappings || []) link(mapping.lid, mapping.pn);
  for (const row of packet.contacts || []) {
    link(row.id, row.phoneNumber);
    link(row.lid, row.id);
  }
  for (const {key} of historyMessages(packet)) {
    link(key.remoteJid, key.remoteJidAlt);
    link(key.remoteJidAlt, key.remoteJid);
  }
  for (const chat of packet.chats || []) {
    link(chat?.id, chat?.pnJid);
    link(chat?.lidJid, chat?.id);
  }
  return aliases;
}

export function historyReadPeers(peer, aliases) {
  const peers = [...(aliases.get(peer) || [peer])];
  return peers.filter(id => id.endsWith('@s.whatsapp.net')).length > 1 ? [] : peers;
}

// Sync batches may contain top-level messages as well as messages nested
// under individual conversations. Keep the original identity on each message.
export function* historyMessages(packet) {
  for (const message of packet.messages || []) if (message?.key) yield message;
  for (const chat of packet.chats || []) {
    for (const item of chat?.messages || []) {
      const message = item?.key ? item : item?.message;
      if (chat.id && message?.key?.remoteJid === chat.id) yield message;
    }
  }
}

// Each linked device owns an independent queue. Only advance a peer from
// its own explicitly read snapshot, using the oldest message in that page.
export function historyPager(request, canRead, onError, storedAnchor) {
  const pending = new Map(), last = new Map();
  const aliases = new Map();
  let running = false;
  async function drain() {
    if (running) return;
    running = true;
    try {
      while (pending.size) {
        const [peer, entry] = pending.entries().next().value;
        pending.delete(peer);
        const peers = historyReadPeers(peer, aliases);
        if (!peers.length || !canRead(peer, peers) || entry.at >= (last.get(peer) ?? Infinity)) continue;
        last.set(peer,entry.at);
        // The peer protocol's oldestMsgTimestampMs field expects Unix seconds.
        // Keep local cursors in milliseconds and convert only at this boundary.
        try { await request(50,entry.key,Math.floor(entry.at/1000)); }
        catch { last.delete(peer); onError(); }
      }
    } finally { running=false; }
  }
  return packet => {
    mergeHistoryAliases(packet, aliases);
    const canonical = peer => {
      const peers = historyReadPeers(peer, aliases);
      return peers.find(id => id.endsWith('@s.whatsapp.net')) || peers[0];
    };
    const earliest = new Map();
    for (const m of historyMessages(packet)) {
      const peer=m.key?.remoteJid, at=Number(m.messageTimestamp)*1000;
      const identity = typeof peer === 'string' ? canonical(peer) : undefined;
      if (!/^\d+@(s\.whatsapp\.net|lid)$/.test(peer) || !m.key.id || typeof m.key.fromMe!=='boolean' ||
          !identity || !Number.isSafeInteger(at) || at<=0 || at >= (earliest.get(identity)?.at ?? Infinity)) continue;
      earliest.set(identity,{at,key:m.key});
    }
    const skipped = new Set();
    for (const c of packet.chats || []) {
      if (!c?.id) continue;
      const identity = canonical(c.id);
      if (!identity || skipped.has(identity)) continue;
      if (!Object.hasOwn(c,'unreadCount') || c.unreadCount!==0 || c.markedAsUnread===true || (c.endOfHistoryTransferType===1 && !storedAnchor)) {
        skipped.add(identity);
        pending.delete(identity);
        continue;
      }
      // For terminal summaries, re-page only if the store still has an uncertified oldest record.
      let entry=c.endOfHistoryTransferType===1 ? null : earliest.get(identity);
      if (!entry && storedAnchor && canRead(identity,historyReadPeers(identity,aliases))) {
        try { entry=storedAnchor(identity); } catch { onError(); }
      }
      if (entry && entry.at < (pending.get(identity)?.at ?? Infinity)) pending.set(identity,entry);
    }
    return drain();
  };
}

// A history packet can include messages for chats with no read-state metadata.
// Only process peers explicitly marked read in this same snapshot.
export function collectReadHistory(accountId, packet, save, blocked = new Set(), report, observe) {
  const states = new Map();
  const phones = new Map();
  const totals = { unreadOrUnknown:0, mappingRejected:0, parseRejected:0, projected:0, saveCallbacks:0, saveErrors:0 };
  function mapPhone(lid,phone) {
    if (!/^\d+@lid$/.test(lid) || !/^\d+@s\.whatsapp\.net$/.test(phone)) return;
    phones.set(lid,phones.has(lid) && phones.get(lid)!==phone ? null : phone);
  }
  for (const mapping of packet.lidPnMappings || []) mapPhone(mapping.lid,mapping.pn);
  for (const chat of packet.chats || []) {
    if (!chat?.id) continue;
    mapPhone(chat.id,chat.pnJid);
    mapPhone(chat.lidJid,chat.id);
    const read = Object.hasOwn(chat,'unreadCount') && chat.unreadCount === 0 && chat.markedAsUnread !== true;
    states.set(chat.id, read && states.get(chat.id) !== false);
  }
  const byPhone = new Map();
  const blockedPhones = new Set();
  for (const [id,read] of states) {
    const phone = phones.get(id) || id;
    byPhone.set(phone,read && byPhone.get(phone)!==false);
  }
  for (const id of blocked) blockedPhones.add(phones.get(id) || id);
  const outcomes = new Map();
  function note(peer, patch) {
    if (!observe || !/^\d+@(lid|s\.whatsapp\.net)$/.test(peer)) return;
    const id = phones.get(peer) || peer;
    outcomes.set(id, {...outcomes.get(id), ...patch});
  }
  for (const [id,read] of byPhone) {
    note(id,{state: !read || blockedPhones.has(id) ? 'skipped' : 'waiting',
      ...(blockedPhones.has(id) && {skipReason:'protected'})});
  }
  const terminalAnchors = new Map();
  if (observe && packet.chats?.some(c=>c.endOfHistoryTransferType===1)) {
    for (const m of historyMessages(packet)) {
      const k=m.key, id=phones.get(k.remoteJid) || k.remoteJid, at=Number(m.messageTimestamp);
      if (!k.id || typeof k.fromMe!=='boolean' || !Number.isSafeInteger(at) || at<=0 || at>253402300799) continue;
      if (!terminalAnchors.has(id) || at<terminalAnchors.get(id).at) terminalAnchors.set(id,{id:k.id,fromMe:k.fromMe,at});
    }
  }
  if (observe) for (const chat of packet.chats || []) {
    const id=phones.get(chat?.id) || chat?.id;
    if (!id) continue;
    const unread=chat.markedAsUnread === true || (Number.isInteger(chat.unreadCount) && chat.unreadCount !== 0);
    if (unread) note(id,{skipReason:'unread'});
    else if (!byPhone.get(id) && outcomes.get(id)?.skipReason !== 'unread') note(id,{skipReason:'unknown'});
    // An explicit per-conversation enum can accompany a metadata-only packet.
    // Recording this receipt does not authorize reading any message in that packet.
    if (Object.hasOwn(chat,'endOfHistoryTransferType') && chat.endOfHistoryTransferType === 1 &&
        !(phones.has(chat.id) && !phones.get(chat.id))) {
      note(id,{deviceEnd:true,boundaryPeer:chat.id,boundaryType:1,boundaryAnchor:terminalAnchors.get(id)});
    }
  }
  const groups = new Map();
  for (const message of historyMessages(packet)) {
    const key=message.key, mapped=phones.get(key.remoteJid);
    if (phones.has(key.remoteJid) && (!mapped || (key.remoteJidAlt && key.remoteJidAlt!==mapped))) {
      note(key.remoteJid,{identityIssue:true}); totals.mappingRejected++; continue;
    }
    const identity=mapped || key.remoteJid;
    if (phones.has(key.remoteJidAlt) && phones.get(key.remoteJidAlt)!==identity) {
      note(key.remoteJid,{identityIssue:true}); totals.mappingRejected++; continue;
    }
    if (!byPhone.get(identity) || blockedPhones.has(identity) || blocked.has(key.remoteJidAlt) ||
        states.get(key.remoteJidAlt)===false) {
      note(key.remoteJid,{state:'skipped'}); totals.unreadOrUnknown++; continue;
    }
    const record = normalizeHistoryText(accountId, mapped ? {...message,key:{...key,remoteJidAlt:mapped}} : message);
    if (!record) { note(key.remoteJid,{unsupported:true}); totals.parseRejected++; continue; }
    if (!record.conversationKey.endsWith('@s.whatsapp.net')) { note(key.remoteJid,{identityIssue:true}); totals.mappingRejected++; continue; }
    if (blockedPhones.has(record.conversationKey) || byPhone.get(record.conversationKey)===false) {
      note(key.remoteJid,{state:'skipped'}); totals.unreadOrUnknown++; continue;
    }
    const rows = groups.get(record.conversationKey) || new Map();
    const keyInChat = record.direction + ':' + record.messageId;
    if (!rows.has(keyInChat)) {
      const provenance = textEvidence(message);
      if (provenance.is_forwarded) { totals.parseRejected++; continue; }
      rows.set(keyInChat,{...record, provenance, plain:provenance.evidence === 'direct_text_non_forwarded'});
      totals.projected++;
    }
    groups.set(record.conversationKey, rows);
  }
  const errors = [];
  for (const [peer, rows] of groups) {
    try {
      const receipt = save(peer, [...rows.values()]);
      if (receipt && observe) note(peer,receipt);
      totals.saveCallbacks++;
    }
    catch (error) { note(peer,{state:'failed'}); errors.push(error); totals.saveErrors++; }
  }
  for (const [peer,result] of outcomes) observe(peer,result);
  report?.(totals);
  if (errors.length) throw new AggregateError(errors,'部分私聊保存失败');
  return groups.size;
}
