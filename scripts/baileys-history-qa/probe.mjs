import { createServer } from 'node:http';
import { createHash, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import makeSocket, { proto } from 'baileys';
import QRCode from 'qrcode';
import pino from 'pino';
import { normalizeHistoryText } from './history-records.mjs';
import { openHistoryInbox } from './history-inbox.mjs';
import { createTargetedHistory } from './targeted-history.mjs';
import { openSessionVault } from './session-vault.mjs';

const port = 43187;
const state = {
  phase: 'waiting', historyBatches: 0, directChats: 0, directMessages: 0,
  duplicates: 0, newDirectMessages: 0, targetedHistoryNotifications: 0, targetedHistoryEvents: 0,
};
const historyIds = new Set();
const historyPeers = new Set();
const newIds = new Set();
const expectedSuffix = process.argv[2] ?? '';
if (expectedSuffix && !/^\d{4}$/.test(expectedSuffix)) throw new Error('Expected a four-digit peer suffix');
const matchingHistoryPeers = new Set();
const matchingIncomingPeers = new Set();
const phoneByLid = new Map();
const historyByPeer = new Map();
let replayAttempted = false;
let vault;
const targeted = createTargetedHistory({
  suffix: expectedSuffix,
  accountId: 'ordinary-qa',
  requestHistory: (...args) => socket.fetchMessageHistory(...args),
  onAnchor: anchor => vault.storeHistoryAnchor(anchor),
  onState: value => { state.targetedHistory = value; },
  onDiagnostic: reason => {
    state.targetedHistoryDiagnostics ??= {};
    state.targetedHistoryDiagnostics[reason] = (state.targetedHistoryDiagnostics[reason] ?? 0) + 1;
  },
});

function observeMapping({ lid, pn }) {
  if (!/^\d+@lid$/.test(lid ?? '') || !/^\d+@s\.whatsapp\.net$/.test(pn ?? '')) return;
  if (phoneByLid.has(lid) && phoneByLid.get(lid) !== pn) phoneByLid.set(lid, null);
  else if (!phoneByLid.has(lid)) phoneByLid.set(lid, pn);
}

function observeTestPeer(message, peers) {
  if (!expectedSuffix) return;
  const lid = message.key?.remoteJid;
  if (phoneByLid.has(lid) && phoneByLid.get(lid) === null) return;
  const mapped = phoneByLid.get(lid);
  const explicit = message.key?.remoteJidAlt;
  if (mapped && explicit?.endsWith('@s.whatsapp.net') && mapped !== explicit) return;
  const candidate = mapped ? { ...message, key: { ...message.key, remoteJidAlt: mapped } } : message;
  const row = normalizeHistoryText('ordinary-qa', candidate);
  if (!row?.conversationKey.endsWith(expectedSuffix + '@s.whatsapp.net')) return;
  peers.add(row.conversationKey);
  if (peers === matchingHistoryPeers) {
    if (!historyByPeer.has(row.conversationKey)) historyByPeer.set(row.conversationKey, []);
    const records = historyByPeer.get(row.conversationKey);
    if (records.length < 1000) records.push(candidate);
  }
}

function checkReplay() {
  state.matchingHistoryPeers = matchingHistoryPeers.size;
  state.matchingIncomingPeers = matchingIncomingPeers.size;
  state.uniqueTestPeerObserved = matchingHistoryPeers.size === 1 && matchingIncomingPeers.size === 1
    && [...matchingHistoryPeers].every(peer => matchingIncomingPeers.has(peer));
  if (!state.uniqueTestPeerObserved || !(state.historyLatest || (state.sessionRestored && vault.historyAnchor)) || replayAttempted) return;
  replayAttempted = true;
  const [peer] = matchingHistoryPeers;
  const batch = historyByPeer.get(peer);
  const path = fileURLToPath(new URL('history-qa-' + randomUUID() + '.sqlite', import.meta.url));
  let inbox;
  try {
    inbox = openHistoryInbox(path);
    const token = inbox.authorize('ordinary-qa', peer);
    const first = inbox.ingest(token, batch);
    inbox.close();
    inbox = undefined;
    inbox = openHistoryInbox(path);
    const retryToken = inbox.authorize('ordinary-qa', peer);
    const retry = inbox.ingest(retryToken, batch);
    state.historyReplay = { first, retry };
  } catch {
    state.historyReplay = { failed: true };
  } finally {
    inbox?.close();
    historyByPeer.clear();
  }
}
function consumeTargetedHistory(requestId, messages) {
  const selected = targeted.accept(requestId, messages);
  if (!selected.length) return;
  for (const message of selected) observeTestPeer(message, matchingHistoryPeers);
  checkReplay();
  state.targetedHistory = replayAttempted ? 'received' : 'no-matching-text';
}

let pairingCode = null;
let socket;

function directMessageId(message) {
  const { remoteJid, id, fromMe } = message.key ?? {};
  if (!message.message || !id || !/^\d+@(s\.whatsapp\.net|c\.us|lid)$/.test(remoteJid ?? '')) return null;
  const hash = createHash('sha256').update(JSON.stringify([remoteJid, fromMe, id])).digest('hex');
  return { hash, remoteJid };
}

function startSocket() {
  const vaultPath = fileURLToPath(new URL('session-' + (expectedSuffix || 'unscoped') + '.vault', import.meta.url));
  vault = openSessionVault(vaultPath);
  const { creds } = vault.auth;
  state.sessionRestored = vault.restored;
  let restartedAfterPairing = false;
  const socketConfig = {
    auth: vault.auth,
    logger: pino({ level: 'silent' }),
    markOnlineOnConnect: false,
    shouldSyncHistoryMessage: () => true,
  };
  function onState(update) {
    if (update.qr) { pairingCode = update.qr; state.phase = 'scan'; }
    if (update.isNewLogin) { pairingCode = null; state.phase = 'paired'; }
    if (update.connection === 'open') {
      pairingCode = null;
      state.phase = 'connected';
      if (vault.restored && vault.historyAnchor?.peer?.endsWith(expectedSuffix + '@s.whatsapp.net')) {
        matchingIncomingPeers.add(vault.historyAnchor.peer);
        void targeted.resume(vault.historyAnchor)?.then(consumeDeferred);
      }
    }
    if (update.connection !== 'close') return;
    pairingCode = null;
    const code = update.lastDisconnect?.error?.output?.statusCode;
    if (code === 515 && creds.me?.id && !restartedAfterPairing) {
      restartedAfterPairing = true;
      state.phase = 'reconnecting';
      attach(makeSocket(socketConfig));
      return;
    }
    state.phase = 'closed';
    state.connectionCode = Number.isInteger(code) ? code : null;
  }
  function attach(instance) {
    socket = instance;
    instance.ev.on('creds.update', vault.updateCreds);
    instance.ev.on('connection.update', onState);
    instance.ev.on('lid-mapping.update', observeMapping);
    instance.ev.on('messaging-history.set', ({ messages, lidPnMappings, isLatest, syncType, peerDataRequestSessionId }) => {
      for (const mapping of lidPnMappings ?? []) observeMapping(mapping);
      const onDemand = syncType === proto.HistorySync.HistorySyncType.ON_DEMAND;
      if (onDemand) {
        state.targetedHistoryEvents = (state.targetedHistoryEvents ?? 0) + 1;
        consumeTargetedHistory(peerDataRequestSessionId, messages);
        return;
      }
      state.historyBatches += 1;
      for (const message of messages ?? []) {
        observeTestPeer(message, matchingHistoryPeers);
        const record = directMessageId(message);
        if (!record) continue;
        if (historyIds.has(record.hash)) state.duplicates += 1;
        historyIds.add(record.hash);
        historyPeers.add(createHash('sha256').update(record.remoteJid).digest('hex'));
      }
      state.directChats = historyPeers.size;
      state.directMessages = historyIds.size;
      if (isLatest === true) {
        state.historyLatest = true;
        targeted.historyComplete();
      }
      checkReplay();
    });
    instance.ev.on('messages.upsert', ({ type, messages }) => {
      if (type !== 'notify' && type !== 'append') return;
      for (const message of messages ?? []) {
        const record = directMessageId(message);
        if (record && message.key.fromMe === false) {
          if (type === 'notify') newIds.add(record.hash);
          observeTestPeer(message, matchingIncomingPeers);
          if (!replayAttempted && matchingIncomingPeers.size === 1) {
            void targeted.observe(type, message).then(consumeDeferred, () => {
              state.targetedHistory = 'anchor-save-failed';
            });
          }
        }
      }
      state.newDirectMessages = newIds.size;
      checkReplay();
    });
  }
  attach(makeSocket(socketConfig));
}

function consumeDeferred(deferred) {
  for (const event of deferred ?? []) consumeTargetedHistory(event.sessionId, event.messages);
}

const page = `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><title>知客普通 WS 隔离验收</title>
<style>body{font:18px system-ui;margin:3rem;max-width:46rem}img{width:320px;height:320px}pre{background:#eef2f5;padding:1rem}</style>
<h1>普通 WS 历史同步验收</h1><p>仅用专用测试号扫码。本页只显示消息计数。</p><img id="qr" hidden alt="测试号扫码二维码">
<pre id="state">等待连接…</pre>
<script>
async function refresh(){
 const response=await fetch('/status');const data=await response.json();
 document.querySelector('#state').textContent=JSON.stringify(data.state,null,2);
 const img=document.querySelector('#qr');
 if(data.qr) {if(img.src!==data.qr) img.src=data.qr;img.hidden=false;}
 else {img.hidden=true;img.removeAttribute('src');}
}
refresh();setInterval(refresh,1500);
</script></html>`;

const server = createServer(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  if (request.method !== 'GET' || request.headers.host !== '127.0.0.1:' + port) {
    response.writeHead(403).end();
    return;
  }
  if (request.url === '/') {
    response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(page);
  } else if (request.url === '/status' || request.url === '/counts') {
    const qr = request.url === '/status' && pairingCode ? await QRCode.toDataURL(pairingCode) : null;
    const stages = globalThis[Symbol.for('zhike.qa.history-diagnostics')]?.counters;
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      state: stages ? {
        ...state, targetedHistoryNotifications: stages['notification-received'] ?? 0, historyProcessing: stages,
      } : state,
      qr,
    }));
  } else response.writeHead(404).end();
});
server.listen(port, '127.0.0.1', startSocket);
const stop = () => { socket?.end(); server.close(); };
process.once('SIGINT', stop);
process.once('SIGTERM', stop);
