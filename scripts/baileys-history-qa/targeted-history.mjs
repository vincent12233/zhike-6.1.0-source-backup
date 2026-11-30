import { normalizeHistoryText } from './history-records.mjs';

export function createTargetedHistory({ suffix, accountId, requestHistory, onState, onDiagnostic = () => {}, onAnchor = () => {} }) {
  let cutoff = null;
  let request = null;
  let waiting = [];

  async function requestFor(anchor) {
    request = { peer: anchor.peer, jid: anchor.key.remoteJid, at: anchor.at, id: null };
    onState('requesting');
    try {
      request.id = await requestHistory(30, anchor.key, Math.floor(anchor.at / 1000)) || null;
      onState(request.id ? 'requested' : 'request-id-missing');
    } catch {
      onState('request-failed');
    }
    const deferred = waiting;
    waiting = [];
    return deferred;
  }

  return {
    historyComplete(time = Date.now()) {
      cutoff ??= Math.floor(time / 1000) * 1000;
    },
    async observe(type, message) {
      if (!suffix || cutoff === null || request || (type !== 'notify' && type !== 'append')) return;
      const row = normalizeHistoryText(accountId, message);
      if (!row || row.direction !== 'incoming' || Date.parse(row.sentAt) < cutoff
          || !row.conversationKey.endsWith(suffix + '@s.whatsapp.net')) return;
      const { remoteJid, id, fromMe } = message.key;
      const anchor = { peer: row.conversationKey, key: { remoteJid, id, fromMe }, at: Date.parse(row.sentAt) };
      onAnchor(anchor);
      return requestFor(anchor);
    },
    resume(anchor) {
      if (request || !suffix || !anchor?.peer?.endsWith(suffix + '@s.whatsapp.net')
          || !/^\d+@(s\.whatsapp\.net|c\.us|lid)$/.test(anchor.key?.remoteJid ?? '')
          || !anchor.key.id || anchor.key.fromMe !== false || !Number.isSafeInteger(anchor.at)) return;
      return requestFor(anchor);
    },
    accept(sessionId, messages) {
      if (!request) { onDiagnostic('no-request'); return []; }
      if (!request.id) {
        if (waiting.length < 4) waiting.push({ sessionId, messages });
        onDiagnostic('awaiting-request-id');
        return [];
      }
      if (!sessionId) { onDiagnostic('missing-session-id'); return []; }
      if (sessionId !== request.id) { onDiagnostic('different-session-id'); return []; }
      const accepted = (messages ?? []).filter(message => {
        if (message.key?.remoteJid !== request.jid) { onDiagnostic('different-conversation'); return false; }
        const candidate = {
          ...message,
          key: { ...message.key, remoteJidAlt: message.key.remoteJidAlt ?? request.peer },
        };
        const row = normalizeHistoryText(accountId, candidate);
        if (row?.conversationKey !== request.peer) { onDiagnostic('unusable-message'); return false; }
        if (Date.parse(row.sentAt) >= request.at) { onDiagnostic('at-or-after-anchor'); return false; }
        return true;
      }).map(message => ({
        ...message,
        key: { ...message.key, remoteJidAlt: message.key.remoteJidAlt ?? request.peer },
      }));
      onDiagnostic(accepted.length ? 'accepted-batch' : 'empty-matching-batch');
      return accepted;
    },
  };
}
