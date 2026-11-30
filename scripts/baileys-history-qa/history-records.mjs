import { createHash } from 'node:crypto';

const directJid = /^(\d+)@(s\.whatsapp\.net|c\.us|lid)$/;

function canonicalJid(value) {
  const match = typeof value === 'string' && directJid.exec(value);
  return match ? match[1] + '@' + (match[2] === 'c.us' ? 's.whatsapp.net' : match[2]) : null;
}

// A disappearing text keeps its original author's flags inside the envelope.
export function historyTextBody(message) {
  const body=message?.message;
  if (!body || message.messageStubType) return null;
  if (!body.ephemeralMessage) return body;
  if (Object.keys(body).some(k=>k!=='ephemeralMessage' && body[k]!=null) ||
      Object.keys(body.ephemeralMessage).some(k=>k!=='message' && body.ephemeralMessage[k]!=null)) return null;
  return body.ephemeralMessage.message || null;
}

export function normalizeHistoryText(accountId, message) {
  const { remoteJid, remoteJidAlt, id, fromMe } = message?.key ?? {};
  const peer = canonicalJid(remoteJid);
  const alternate = canonicalJid(remoteJidAlt);
  if (!accountId || !peer || typeof id !== 'string' || !id || typeof fromMe !== 'boolean') return null;
  const primaryIsPhone = peer.endsWith('@s.whatsapp.net');
  const alternateIsPhone = alternate?.endsWith('@s.whatsapp.net');
  if (primaryIsPhone && alternateIsPhone && peer !== alternate) return null;
  const body=historyTextBody(message);
  const extended = body?.extendedTextMessage;
  if (extended?.contextInfo?.isForwarded === true || Number(extended?.contextInfo?.forwardingScore ?? 0) > 0) return null;
  const text = body?.conversation ?? extended?.text;
  if (typeof text !== 'string' || !text.trim()) return null;
  const timestamp = Number(message.messageTimestamp);
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0 || timestamp > 253402300799) return null;
  const conversationKey = primaryIsPhone ? peer : alternateIsPhone ? alternate : peer;
  return {
    accountId,
    conversationKey,
    messageId: id,
    direction: fromMe ? 'outgoing' : 'incoming',
    sentAt: new Date(timestamp * 1000).toISOString(),
    body: text,
  };
}

export function historyRecordKey(record) {
  return createHash('sha256')
    .update(JSON.stringify([record.accountId, record.conversationKey, record.direction, record.messageId]))
    .digest('hex');
}
