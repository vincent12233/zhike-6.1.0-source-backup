import makeSocket, { proto } from 'baileys';
import QRCode from 'qrcode';
import { attachGroupReading } from './group-reading.mjs';
import pino from 'pino';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { openSessionVault } from './session-vault.mjs';
import { historyMessages, historyPager, historyReadPeers, mergeHistoryAliases, pendingHistoryTexts, requestPeerHistory } from './ordinary-history.mjs';
import { memberDisplayName, recognizeParticipants, watchDedicatedGroups } from './dedicated-groups.mjs';

async function contactPhoto(sock,id,type = 'preview') {
  const address = await sock.profilePictureUrl(id,type,8000);
  if (!address) return '';
  const url = new URL(address);
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !/\.(?:whatsapp\.net|whatsapp\.com|fbcdn\.net)$/.test(url.hostname)) return '';
  const response = await fetch(url,{redirect:'error',signal:AbortSignal.timeout(8000)});
  if (!response.ok || !response.body) return '';
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > (type === 'image' ? 256 : 32)*1024) return '';
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks);
  return bytes.length >= 4 && bytes.readUIntBE(0,3) === 0xffd8ff && bytes.readUInt16BE(bytes.length-2) === 0xffd9
    ? 'data:image/jpeg;base64,'+bytes.toString('base64') : '';
}

export function connectDirectory({ accountId, phone, path, allowed, save, memberGrant = () => '', fileMembers, tracksRead, recordRead, ordinaryHistory, historyRequested, boundaryAliases, storedHistoryAnchor, savedAliases, matchesWebMessage }) {
  const status = { message: '正在连接', phase:'connecting', active: true, qr: '', count: null, syncedAt: '' };
  const packets = status.packets = { requests: 0, replies: 0 };
  function onPacket(event) {
    if (event.phase === 'requested') packets.requests++;
    if (event.phase === 'received') packets.replies++;
    if (event.phase === 'received') status.receivedAt = new Date().toISOString();
    packets.latest = { ...event, at: new Date().toISOString() };
  }
  const binding = path + '.account';
  let initialVault;
  if (!phone) {
    initialVault = openSessionVault(path);
    phone = String(initialVault.auth.creds.me?.id || '').split('@')[0].split(':')[0];
    if (!initialVault.restored || !/^[1-9]\d{5,14}$/.test(phone) || !existsSync(binding)) throw new Error('请重新连接专用账号');
  }
  const fingerprint = createHash('sha256').update(accountId + ':' + phone).digest('hex');
  if (existsSync(binding) && readFileSync(binding, 'utf8') !== fingerprint) {
    throw new Error('此席位已绑定其他号码，请选择对应的专用 WS 账号');
  }
  let resyncId, resyncAt=0, transport, acceptWebRows;
  let recentOwnMessages=()=>[];
  let socket, verifiedSocket, stopWatching, retry, attempts = 0;
  const snapshots = new Map();
  const failedRosters = new Map();
  const contacts = new Map(), senderNames = new Map();
  const photos = new Map(), nextPhotoAttempt = new Map();
  const photoJobs = new Set();
  async function loadPhotos(sock,jid,grant,ids) {
    if (photoJobs.has(jid) || typeof sock.profilePictureUrl !== 'function') return;
    photoJobs.add(jid);
    try {
      const due = ids.filter(id => (nextPhotoAttempt.get(id) || 0) <= Date.now()).slice(0,3);
      for (const id of due) {
        if (sock !== socket || grant !== memberGrant(jid) || !allowed()) break;
        nextPhotoAttempt.set(id,Date.now()+24*3600000);
        try {
          const image = await contactPhoto(sock,id);
          if (image && sock===socket && grant===memberGrant(jid)) photos.set(id,image);
        } catch { /* A missing or inaccessible picture does not block filing. */ }
      }
    } finally { photoJobs.delete(jid); }
  }
  let refreshing = false;
  async function refreshMembers(rows, sock) {
    if (refreshing) return;
    refreshing = true;
    try {
      const observed = new Set(rows.map(row => row.groupJid));
      for (const jid of failedRosters.keys()) if (!observed.has(jid) || !memberGrant(jid)) failedRosters.delete(jid);
      for (const jid of snapshots.keys()) if (!observed.has(jid) || !memberGrant(jid)) snapshots.delete(jid);
      for (const jid of observed) {
        if (socket !== sock || !allowed()) break;
        const grant = memberGrant(jid);
        if (!grant) continue;
        try {
          const result = await members(jid);
          if (socket !== sock || grant !== memberGrant(jid)) continue;
          const at = new Date().toISOString();
          if (fileMembers) {
            const candidates = result.members.filter(member => member.id.endsWith('@s.whatsapp.net')
              && member.id !== phone + '@s.whatsapp.net');
            result.filing = fileMembers(jid, candidates.map(member=>({...member,avatar:photos.get(member.id)})), at);
            const ids = result.filing.photoCandidates || [];
            delete result.filing.photoCandidates;
            for (const member of candidates) photos.delete(member.id);
            void loadPhotos(sock,jid,grant,ids);
            result.filing.skipped += result.members.length - candidates.length;
          }
          failedRosters.delete(jid);
          snapshots.set(jid,{grant,result,at});
        } catch {
          if (sock !== socket || grant !== memberGrant(jid)) continue;
          failedRosters.set(jid,grant);
          snapshots.delete(jid);
          status.message = '群成员识别或自动建档未完成，将在下次同步重试';
        }
      }
    } finally { refreshing = false; }
  }
  function cached(jid) {
    const entry = snapshots.get(jid);
    if (socket && socket === verifiedSocket && allowed() && entry && entry.grant === memberGrant(jid)) return entry;
  }
  async function memberPhoto(jid,id) {
    const current = socket, grant = memberGrant(jid);
    const eligible = () => Boolean(grant && current === socket && grant === memberGrant(jid)
      && cached(jid)?.result.members.some(member => member.id === id));
    if (!eligible()) return '';
    const image = await contactPhoto(current,id,'image');
    return eligible() ? image : '';
  }
  async function members(groupJid) {
    const current = socket;
    if (!current || current !== verifiedSocket || !allowed()) throw new Error('请先连接专用 WS 群目录');
    const metadata = await current.groupMetadata(groupJid);
    if (current !== socket || current !== verifiedSocket || !allowed()) throw new Error('专用账号连接已变更，请重试');
    return recognizeParticipants(groupJid, metadata, id => {
      const contact = contacts.get(id);
      return contact?.name || contact?.verifiedName || contact?.notify || senderNames.get(groupJid+'|'+id) || '';
    });
  }
  const end = (message = '已暂停') => {
    status.active = false;
    status.phase = message === '已暂停' ? 'paused' : 'stopped';
    snapshots.clear();
    status.qr = '';
    status.message = message;
    clearTimeout(retry);
    stopWatching?.();
    const old = socket;
    socket = null;
    old?.end(undefined);
  };
  function connect() {
    if (!allowed()) return end('专用账号已停用');
    const vault = initialVault || openSessionVault(path);
    initialVault = null;
    if (vault.restored && String(vault.auth.creds.me.id).split('@')[0].split(':')[0] !== phone) {
      throw new Error('该账号已有绑定，请输入原专用账号的号码');
    }
    failedRosters.clear();
    const sock = socket = makeSocket({ auth: vault.auth, logger: pino({level:'silent'}),
      ...(ordinaryHistory && {patchMessageBeforeSending(message) {
        const envelope=message.deviceSentMessage;
        const inner=envelope?.message;
        const own=String(vault.auth.creds.me?.id || '').replace(/:\d+@/,'@');
        if (own && envelope?.destinationJid===own &&
            inner?.protocolMessage?.peerDataOperationRequestMessage?.historySyncOnDemandRequest) return inner;
        return message;
      }}),
      markOnlineOnConnect: false, syncFullHistory: Boolean(ordinaryHistory),
      shouldSyncHistoryMessage(notification) {
        // Baileys also probes this callback with only a syncType at startup.
        if (ordinaryHistory && allowed() && resyncId && notification?.fullHistorySyncOnDemandRequestMetadata?.requestId===resyncId &&
            transport?.report && typeof notification.messageAccessStatus?.completeAccessGranted==='boolean' &&
            Object.hasOwn(notification.messageAccessStatus,'completeAccessGranted')) {
          transport.report.completeAccessGranted=notification.messageAccessStatus.completeAccessGranted;
        }
        if (ordinaryHistory && allowed() && (notification?.directPath || notification?.initialHistBootstrapInlinePayload?.length)) {
          status.historyNotifications=(status.historyNotifications || 0)+1;
        }
        return Boolean(ordinaryHistory);
      },
      defaultQueryTimeoutMs: 30000 });
    contacts.clear();
    senderNames.clear();
    function userId(value) {
      return typeof value === 'string' && /^\d+(?::\d+)?@(lid|s\.whatsapp\.net)$/.test(value)
        ? value.replace(/:\d+@/, '@') : '';
    }
    function rememberContacts(rows) {
      if (sock !== socket || !allowed()) return;
      for (const row of rows) {
        const id = userId(row.id);
        if (!id) continue;
        const fields = contacts.get(id) || {};
        for (const k of ['name','notify','verifiedName']) if (row[k] !== undefined) fields[k] = memberDisplayName(row[k]);
        if (fields.name || fields.notify || fields.verifiedName) contacts.set(id,fields);
        else contacts.delete(id);
      }
    }
    const unreadPeers = new Set();
    const confirmedRead = new Set();
    const ordinaryAliases = mergeHistoryAliases({lidPnMappings:ordinaryHistory ? savedAliases?.() || [] : []});
    const webRows=new Map();
    let webObservedAt=0;
    function webState(peer) {
      const row=webRows.get(peer);
      if (!row) return '';
      if (Date.now()>=row.expires || !row.current()) { webRows.delete(peer); return ''; }
      return row.state;
    }
    acceptWebRows=(rows,observedAt,current)=>{
      if (sock!==verifiedSocket || !ordinaryActive() || !current() || !Number.isFinite(observedAt) ||
          observedAt<webObservedAt || observedAt>Date.now() || Date.now()-observedAt>=15000) return;
      const evidence=rows.map(row=>row.webRow).filter(Boolean);
      const owner=phone+'@s.whatsapp.net';
      if (evidence.some(row=>row.owner && row.owner!==owner)) {webRows.clear();return;}
      webObservedAt=observedAt;
      webRows.clear();
      if (!evidence.some(row=>row.owner===owner || (row.phone && row.outboundKey && matchesWebMessage?.(row.phone,row.outboundKey)))) return;
      const mappings=[], states=new Map();
      for (const row of rows) {
        const w=row.webRow;
        if (!w || !['read','unread','unknown'].includes(w.state)) continue;
        const pn=/^\d+@s\.whatsapp\.net$/.test(w.phone)?w.phone:'';
        const lid=/^\d+@lid$/.test(w.lid)?w.lid:'';
        const peer=String(row.conversationKey).replace(/@c\.us$/,'@s.whatsapp.net');
        if (!peer || (peer!==pn && peer!==lid)) continue;
        if (pn && lid) mappings.push({lid,pn});
        for (const key of [pn,lid].filter(Boolean)) {
          const old=states.get(key);
          states.set(key,old && old!==w.state?'unread':w.state);
        }
      }
      mergeHistoryAliases({lidPnMappings:mappings},ordinaryAliases);
      for (const [id,state] of states) {
        webRows.set(id,{state,expires:observedAt+15000,current});
        if (state==='unread') for(const alias of historyReadPeers(id,ordinaryAliases)) confirmedRead.delete(alias);
      }
      if (webRows.size>4096) webRows.clear();
      flushResolved();
      if (pageHistory && states.size) void pageHistory({chats:[...states].filter(([id,state])=>state==='read' && canReadPeer(id)).map(([id])=>({id,unreadCount:0})),lidPnMappings:mappings});
      return [...states].filter(([peer,state])=>state==='read' && peer.endsWith('@s.whatsapp.net') && canReadPeer(peer)).map(([peer])=>peer);
    };
    const pending = pendingHistoryTexts(accountId);
    const lookingUp = new Set();
    function canReadPeer(peer) {
      const peers = historyReadPeers(peer, ordinaryAliases);
      return peers.length > 0 && peers.some(id => confirmedRead.has(id) || webState(id)==='read') && peers.every(id => !unreadPeers.has(id) && webState(id)!=='unread');
    }
    function collectOrdinaryPacket(packet) {
      const blocked = new Set(unreadPeers);
      for (const id of webRows.keys()) if (webState(id)==='unread') blocked.add(id);
      const lidPnMappings = [...(packet.lidPnMappings || [])];
      for (const [id, aliases] of ordinaryAliases) {
        const peers = historyReadPeers(id, ordinaryAliases);
        if (!peers.length || peers.some(peer => unreadPeers.has(peer))) {
          for (const peer of aliases) blocked.add(peer);
        }
        if (id.endsWith('@lid')) {
          const pn = peers.find(peer => peer.endsWith('@s.whatsapp.net'));
          if (pn) lidPnMappings.push({lid:id,pn});
        }
      }
      status.receivedAt = new Date().toISOString();
      return ordinaryHistory({...packet,lidPnMappings}, blocked, status);
    }
    const ordinaryActive = () => sock === socket && allowed() && String(sock.user?.id || '').split('@')[0].split(':')[0] === phone;
    // Observe only delivery metadata for this account's own history request.
    // A bare account address can identify the account, but not the physical device.
    function ownAddress(address) {
      const bare=userId(address);
      return bare && (bare===phone+'@s.whatsapp.net' || bare===userId(sock.user?.lid));
    }
    function deliveryEvent(id,field,value) {
      if (!id || !transport || transport.socket!==sock || !ordinaryActive()) return;
      if (transport.id===id) transport.report[field]=value;
      else if (!transport.id && transport.early.length<32) transport.early.push([id,field,value]);
    }
    if (ordinaryHistory && sock.ws) {
      sock.ws.on('CB:ack,class:message',({attrs})=>{
        if (attrs.error) deliveryEvent(attrs.id,'serverError',/^\d{1,5}$/.test(attrs.error)?Number(attrs.error):'unknown');
        else deliveryEvent(attrs.id,'serverAck',true);
      });
      sock.ws.on('CB:receipt',({attrs,content})=>{
        const address=attrs.participant || attrs.from;
        if (!ownAddress(address)) return;
        const kind=attrs.type==='peer_msg'?'peerReceipt':attrs.type==='retry'?'retryReceipt':
          attrs.type==='sender'?'senderReceipt':!attrs.type?'deliveryReceipt':'';
        if (!kind) return;
        const device=/:0@/.test(address)?'primary':/:\d+@/.test(address)?'linked':'account';
        deliveryEvent(attrs.id,kind,device);
        for (const list of Array.isArray(content)?content:[]) {
          if (list.tag!=='list' || !Array.isArray(list.content)) continue;
          for (const item of list.content) if (item.tag==='item') deliveryEvent(item.attrs?.id,kind,device);
        }
      });
    }
    const hasPhone = peer => historyReadPeers(peer,ordinaryAliases).some(id=>id.endsWith('@s.whatsapp.net'));
    function flushResolved() {
      if (!ordinaryActive()) return;
      if (boundaryAliases) boundaryAliases(ordinaryAliases);
      const messages = pending.take(canReadPeer,hasPhone);
      if (!messages.length) return;
      const chats = [...new Set(messages.map(m=>m.key.remoteJid))].map(id=>({id,unreadCount:0}));
      try { collectOrdinaryPacket({chats,messages}); }
      catch { status.message='已核实号码的历史保存失败'; }
    }
    function rememberMappings(packet) {
      if (!ordinaryActive()) return;
      mergeHistoryAliases(packet,ordinaryAliases);
      flushResolved();
    }
    function collectWithMappings(packet) {
      mergeHistoryAliases(packet,ordinaryAliases);
      const read = new Set(), denied = new Set();
      for (const chat of packet.chats || []) {
        if (Object.hasOwn(chat,'unreadCount') && chat.unreadCount===0 && chat.markedAsUnread!==true) read.add(chat.id);
        else denied.add(chat.id);
      }
      for (const m of historyMessages(packet)) {
        const peer = m.key.remoteJid;
        if (peer?.endsWith('@lid') && read.has(peer) && !denied.has(peer) && canReadPeer(peer) && !hasPhone(peer)) pending.add(m);
      }
      collectOrdinaryPacket(packet);
      flushResolved();
      const store = sock.signalRepository?.lidMapping;
      const unresolved=pending.peers();
      for (const chat of packet.chats || []) {
        if (/^\d+@lid$/.test(chat.id) && chat.endOfHistoryTransferType===1 && !ordinaryAliases.has(chat.id)) unresolved.add(chat.id);
      }
      const missing = [...unresolved].filter(id=>!lookingUp.has(id));
      if (!missing.length || !store?.getPNsForLIDs) return;
      for (const id of missing) lookingUp.add(id);
      void store.getPNsForLIDs(missing).then(pairs=>rememberMappings({lidPnMappings:pairs || []}))
        .catch(()=>{}).finally(()=>{for (const id of missing) lookingUp.delete(id);});
    }
    if (ordinaryHistory) {
      sock.ev.on('lid-mapping.update',pair=>rememberMappings({lidPnMappings:[pair]}));
      for (const event of ['contacts.upsert','contacts.update']) sock.ev.on(event,contacts=>rememberMappings({contacts}));
    }
    const pageHistory = ordinaryHistory && typeof sock.relayMessage==='function' && historyPager(
      async (count,key,time)=>{
        const peer = historyReadPeers(key.remoteJid,ordinaryAliases).find(id=>id.endsWith('@s.whatsapp.net')) || key.remoteJid;
        try {
          await requestPeerHistory(sock,proto,count,key,time);
          if (ordinaryActive()) historyRequested?.(peer,'requested');
        } catch (error) {
          if (ordinaryActive()) historyRequested?.(peer,'failed');
          throw error;
        }
      }, peer=>ordinaryActive() && canReadPeer(peer),
      ()=>{status.message='更早历史请求失败，等待后续同步';},
      peer=>{
        if (!storedHistoryAnchor || sock!==verifiedSocket || !canReadPeer(peer)) return null;
        const phonePeer=historyReadPeers(peer,ordinaryAliases).find(id=>id.endsWith('@s.whatsapp.net'));
        return phonePeer ? storedHistoryAnchor(phonePeer) : null;
      });
    function updateReadState(chats, live) {
      for (const chat of chats) {
        if (!chat.id || !/^\d+@(lid|s\.whatsapp\.net|c\.us)$/.test(chat.id)) continue;
        if (!chat.markedAsUnread && Object.hasOwn(chat,'unreadCount') && chat.unreadCount==null) {
          for (const alias of historyReadPeers(chat.id,ordinaryAliases)) confirmedRead.delete(alias);
        } else if (chat.markedAsUnread || (Object.hasOwn(chat,'unreadCount') && chat.unreadCount !== 0)) {
          unreadPeers.add(chat.id);
          confirmedRead.delete(chat.id);
        } else if (Object.hasOwn(chat,'unreadCount') && chat.unreadCount === 0) {
          if (live) unreadPeers.delete(chat.id);
          if (!unreadPeers.has(chat.id)) confirmedRead.add(chat.id);
        }
      }
    }
    if (ordinaryHistory) sock.ev.on('messages.upsert', ({type,messages}) => {
      if (!ordinaryActive()) return;
      for (const m of messages) {
        const sender=userId(m.key?.remoteJid);
        if (!resyncId || !sender || m.key?.fromMe!==true ||
            (sender!==phone+'@s.whatsapp.net' && sender!==userId(sock.user?.lid))) continue;
        const response=m.message?.protocolMessage?.peerDataOperationRequestResponseMessage;
        if (!response) continue;
        if (response.stanzaId) deliveryEvent(response.stanzaId,'operationReply',true);
        for (const item of response.peerDataOperationResult || []) {
          const reply=item.fullHistorySyncOnDemandRequestResponse;
          if (!reply || !Object.hasOwn(reply,'responseCode') || !Number.isInteger(reply.responseCode)) continue;
          if (reply.requestMetadata?.requestId===resyncId) status.resyncResponse=reply.responseCode;
          else if (!reply.requestMetadata?.requestId && response.stanzaId) deliveryEvent(response.stanzaId,'operationCode',reply.responseCode);
        }
      }
      for (const {key} of messages) if (type === 'notify' && key && !key.fromMe) {
        for (const id of [key.remoteJid,key.remoteJidAlt].filter(Boolean)) {
          unreadPeers.add(id);
          for (const alias of historyReadPeers(id,ordinaryAliases)) {webRows.delete(alias);confirmedRead.delete(alias);}
        }
      }
      const readIds = [...new Set(messages.map(m=>m.key?.remoteJid).filter(id=>id && canReadPeer(id)))];
      flushResolved();
      if (!readIds.length) return;
      try {
        collectWithMappings({chats:readIds.map(id=>({id,unreadCount:0})),messages});
      } catch { status.message='本次私聊更新保存失败'; }
    });
    if (ordinaryHistory) sock.ev.on('chats.update', chats => {
      if (!ordinaryActive()) return;
      mergeHistoryAliases({chats},ordinaryAliases);
      updateReadState(chats,true);
      flushResolved();
      if (storedHistoryAnchor && pageHistory) {
        const changed=chats.filter(c=>Object.hasOwn(c,'unreadCount') || c.markedAsUnread===true);
        if (changed.length) void pageHistory({chats:changed});
      }
    });
    if (ordinaryHistory) sock.ev.on('messaging-history.set', packet => {
      if (sock !== socket || !allowed() || String(sock.user?.id || '').split('@')[0].split(':')[0] !== phone) return;
      try {
        status.historyBatches=(status.historyBatches || 0)+1;
        // A later snapshot without read evidence cannot authorize a deferred save.
        for (const chat of packet.chats || []) {
          if (!Object.hasOwn(chat,'unreadCount')) {
            for (const id of historyReadPeers(chat.id,ordinaryAliases)) confirmedRead.delete(id);
          }
        }
        updateReadState(packet.chats || [],false);
        mergeHistoryAliases(packet,ordinaryAliases);
        const chats=(packet.chats || []).slice(), listed=new Set(chats.map(c=>c.id));
        const webRead=id=>canReadPeer(id) && historyReadPeers(id,ordinaryAliases).some(peer=>webState(peer)==='read');
        for (let i=0;i<chats.length;i++) {
          const c=chats[i];
          if (c.unreadCount==null && !c.markedAsUnread && webRead(c.id)) chats[i]={...c,unreadCount:0};
        }
        for (const m of historyMessages(packet)) {
          const id=m.key.remoteJid;
          if (!listed.has(id) && webRead(id)) {chats.push({id,unreadCount:0});listed.add(id);}
        }
        const fused={...packet,chats};
        collectWithMappings(fused);
        status.syncedAt = new Date().toISOString();
        status.message = '已处理设备返回的已读私聊';
        if (pageHistory) void pageHistory(fused);
      } catch { status.message = '本次历史保存失败'; }
    });
    if(!ordinaryHistory && recordRead)recentOwnMessages=attachGroupReading(sock,
      jid=>sock===socket && sock===verifiedSocket && allowed() ? memberGrant(jid) : '',
      tracksRead,recordRead,()=>{status.message='一批群消息阅读回执未能保存';});
    if (!ordinaryHistory) sock.ev.on('contacts.upsert',rememberContacts);
    if (!ordinaryHistory) sock.ev.on('contacts.update',rememberContacts);
    if (!ordinaryHistory) sock.ev.on('messages.upsert',({messages}) => {
      if (sock !== verifiedSocket || sock !== socket || !allowed()) return;
      for (const {key,pushName} of messages) {
        const group = key?.remoteJid, id = userId(key?.participant), name = memberDisplayName(pushName);
        if (id && name && !key.fromMe && group?.endsWith('@g.us') && memberGrant(group)) senderNames.set(group+'|'+id,name);
      }
    });
    sock.ev.on('creds.update', update => {
      if (sock !== socket) return;
      try { vault.updateCreds(update); } catch { end('登录状态保存失败，请检查本机存储'); }
    });
    let revision = 0;
    sock.ev.on('connection.update', async update => {
      if (sock !== socket) return;
      try {
        if (update.qr) {
          const rev = ++revision;
          const image = await QRCode.toDataURL(update.qr);
          if (sock !== socket || rev !== revision) return;
          status.qr = image;
          status.phase = 'qr';
          status.message = ordinaryHistory ? '请用对应普通 WS 账号扫码' : '请用对应专用账号扫码';
        }
        if (update.connection === 'open') {
          ++revision;
          status.qr = '';
          const identity = String(sock.user?.id || '').split('@')[0].split(':')[0];
          if (identity !== phone) {
            end('扫码号码与输入的号码不一致，请重新连接');
            rmSync(path, {force:true});
            return;
          }
          if (!existsSync(binding)) writeFileSync(binding, fingerprint, {flag:'wx'});
          verifiedSocket = sock;
          status.phase = 'online';
          attempts = 0;
          if (ordinaryHistory) { status.message = '已连接，等待已读私聊历史'; return; }
          status.message = '已连接，等候群目录回包';
          stopWatching?.();
          stopWatching = watchDedicatedGroups({purpose:'group-monitor', accountId, socket:sock, onPacket}, rows => {
            if (!allowed()) return end('专用账号已停用');
            const observed = rows.filter(row => row.observed);
            status.receivedAt = new Date().toISOString();
            save(observed);
            status.savedAt = new Date().toISOString();
            void refreshMembers(observed, sock).catch(() => snapshots.clear());
            status.count = observed.length;
            status.syncedAt = new Date().toISOString();
            status.message = '自动同步中';
          }, () => { status.message = '群目录刷新失败，将自动重试'; });
        }
        if (update.connection === 'close') {
          ++revision;
          stopWatching?.();
          socket = null;
          snapshots.clear();
          status.qr = '';
          if (update.lastDisconnect?.error?.output?.statusCode === 401) {
            rmSync(path, {force:true});
            return end('设备登录已失效，请重新连接');
          }
          if (++attempts > 6) return end('连接中断，请检查网络后重连');
          status.phase = 'reconnecting';
          status.message = '正在重新连接';
          retry = setTimeout(() => { try { connect(); } catch { end('重连失败，请检查网络及本机存储'); } }, Math.min(attempts * 1500, 10000));
        }
      } catch { end('连接失败，请检查网络及本机存储'); }
    });
  }
  connect();
  function memberIssues() {
    const issues=[];
    if (!socket || socket !== verifiedSocket || !allowed()) return issues;
    for (const [jid,grant] of failedRosters) {
      if (grant === memberGrant(jid)) issues.push({label:'群标识 · '+jid.split('@')[0].slice(-4),detail:'成员识别或建档失败，等待自动重试'});
    }
    return issues;
  }
  async function requestHistorySync() {
    if (!ordinaryHistory || !allowed() || !verifiedSocket || verifiedSocket!==socket || status.phase!=='online') throw Error('普通 WS 后台设备尚未连接');
    if (Date.now()-resyncAt<60000) throw Error('已请求同步，请等待设备回包');
    resyncAt=Date.now();
    resyncId=randomUUID();
    delete status.resyncResponse;
    const report={requestedAt:new Date(resyncAt).toISOString(),localSend:false,serverAck:false};
    const attempt=transport={socket:verifiedSocket,id:'',early:[],report};
    status.historyDelivery=report;
    try {
      attempt.id=await verifiedSocket.sendPeerDataOperationMessage({
        peerDataOperationRequestType:proto.Message.PeerDataOperationRequestType.FULL_HISTORY_SYNC_ON_DEMAND,
        fullHistorySyncOnDemandRequest:{requestMetadata:{requestId:resyncId},historySyncConfig:{supportGroupHistory:false,supportCallLogHistory:false}}
      });
      report.localSend=true;
      for (const [id,field,value] of attempt.early) if (id===attempt.id) report[field]=value;
      return {requested:true};
    } finally {
      attempt.early.length=0;
      if (!attempt.id && transport===attempt) transport=undefined;
    }
  }
  return {status, end, members, cached, recentOwnMessages:jid=>recentOwnMessages(jid), memberPhoto, memberIssues, requestHistorySync,
    observeWebRows:(rows,observedAt,current)=>acceptWebRows?.(rows,observedAt,current)};
}
