import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { join } from 'node:path';
import makeSocket, { jidNormalizedUser, proto } from 'baileys';
import QRCode from 'qrcode';
import pino from 'pino';
import { openSessionVault } from './session-vault.mjs';

const dir = process.argv[2], desktop = process.argv[3] === '--paired-read-chat', suffix = desktop ? '' : process.argv[3];
if (!dir || (!desktop && !/^\d{4}$/.test(suffix))) throw Error('Specify the isolated data directory and approved peer suffix');
const reverse = desktop || process.argv[4] === '--confirmed-read-reverse';
const status = { phase:'连接中', pages:0, stored:0, duplicates:0, unsupported:0, replayedRecords:0, replayInserted:0 };
const port = 43188;
const ticket = randomBytes(24).toString('hex');
let qr = '', current, reader, retries = 0;
const local = createServer((req,res) => {
  if(desktop){res.writeHead(404).end();return;}
  if (req.headers.host !== '127.0.0.1:'+port || req.method !== 'GET') { res.writeHead(403).end(); return; }
  res.setHeader('Cache-Control','no-store');
  res.setHeader('Referrer-Policy','no-referrer');
  if (req.url === '/status') { res.setHeader('Content-Type','application/json'); res.end(JSON.stringify({...status,stages:globalThis[Symbol.for('zhike.qa.history-diagnostics')]?.counters,qrReady:Boolean(qr)})); return; }
  if (req.url !== '/'+ticket) { res.writeHead(404).end(); return; }
  res.setHeader('Content-Type','text/html; charset=utf-8');
  res.end('<meta charset=utf-8><meta http-equiv=refresh content="3"><title>普通 WS 历史验收</title><h1>普通 WS 测试号 · 历史采集</h1><p>使用普通 WS 测试号扫码。仅处理已读且身份明确的指定私聊。</p>'+(qr?'<img width=280 src="'+qr+'">':'')+'<pre>'+JSON.stringify(status,null,2)+'</pre>');
});
local.on('error',()=>{ process.send?.({phase:'隔离接收器已在运行或端口不可用'}); process.exitCode=1; });
local.listen(port,'127.0.0.1',()=>{
  if(!desktop)console.log('http://127.0.0.1:'+port+'/'+ticket);
  if(desktop){
    process.on('disconnect',()=>process.exit(0));
    if(!process.send)throw Error('Requires desktop host');
    let finishing=false;
    setInterval(()=>{
      if(finishing)return;
      if(status.terminal || status.atHistoryStart || status.phase==='账号或原始消息定位未匹配' || status.phase==='未找到当前设备已核对的私聊定位'){
        finishing=true; process.send({...status},()=>process.exit(0));
      }else process.send?.({...status});
    },800).unref();
  }
  start();
});

function start() {
  const vault=openSessionVault(join(dir,'history-reader.vault'));
  let reverseSeed;
  if(desktop){
    const saved=vault.historyAnchor;
    if(!vault.restored || saved?.self!==jidNormalizedUser(vault.auth.creds.me?.id||'') ||
       !/^\d+@s\.whatsapp\.net$/.test(saved?.peer||'') || !saved.id || !Number.isSafeInteger(saved.at)) {
      status.phase='未找到当前设备已核对的私聊定位';return;
    }
    reverseSeed=saved;
  }else if (reverse) {
    const prior=openSessionVault(join(import.meta.dirname,'session-'+suffix+'.vault'));
    const a=prior.historyAnchor, self=jidNormalizedUser(vault.auth.creds.me?.id||''), other=jidNormalizedUser(prior.auth.creds.me?.id||'');
    if (!vault.restored || !other.endsWith('@s.whatsapp.net') || self===other || !self.endsWith(suffix+'@s.whatsapp.net') ||
        a?.peer!==self || a.key?.fromMe!==false || !a.key.id || !Number.isSafeInteger(a.at)) {
      status.phase='账号或原始消息定位未匹配';return;
    }
    reverseSeed={self,peer:other,at:a.at,id:a.key.id};
    vault.storeHistoryAnchor(reverseSeed);
  }
  if(reverseSeed){status.loginSuffix=jidNormalizedUser(vault.auth.creds.me.id).split('@')[0].slice(-4);status.peerSuffix=reverseSeed.peer.split('@')[0].slice(-4);}
  status.requests=0;status.demandEvents=0;status.mismatchedRequests=0;
  // History fetch is a device-control request to this account's own phone.
  function patchHistoryRequest(message) {
    const envelope=message.deviceSentMessage;
    const own=jidNormalizedUser(vault.auth.creds.me?.id||'');
    const inner=envelope?.message;
    const request=inner?.protocolMessage?.peerDataOperationRequestMessage;
    if (reverseSeed && own && envelope?.destinationJid===own && request?.historySyncOnDemandRequest
        && request.peerDataOperationRequestType===proto.Message.PeerDataOperationRequestType.HISTORY_SYNC_ON_DEMAND) {
      status.controlEnvelopeCorrections=(status.controlEnvelopeCorrections||0)+1;
      return inner;
    }
    return message;
  }
  const socket=current=makeSocket({patchMessageBeforeSending:patchHistoryRequest,auth:vault.auth,logger:pino({level:'silent'}),syncFullHistory:true,shouldSyncHistoryMessage:()=>true,markOnlineOnConnect:false});
  let read=false, target='', peer='', anchor, pending, timer, syncEnded=false, invalidated=false, requestReady=false;
  if(reverseSeed){peer=target=reverseSeed.peer;}
  const delivery = status.delivery = {serverAck:0, serverError:0, primaryReceipt:0, retryReceipt:0, selfEnvelope:0, correlatedPhoneResponse:0};
  const requests=new Set(), early=[];
  function primary(address){
    if (!address || /:[1-9]\d*@/.test(address)) return false;
    const bare=jidNormalizedUser(address);
    return [vault.auth.creds.me?.id,vault.auth.creds.me?.lid].filter(Boolean).some(x=>jidNormalizedUser(x)===bare);
  }
  function correlate(id,kind,value){
    if(!id || current!==socket)return;
    if(requests.has(id)){
      delivery[kind]++;
      if(kind==='serverError'&&/^\d+$/.test(value))delivery.errorCode=Number(value);
    }else if(pending&&!pending.id&&early.length<64)early.push([id,kind,value]);
  }
  socket.ws.on('CB:ack,class:message',n=>correlate(n.attrs.id,n.attrs.error?'serverError':'serverAck',n.attrs.error));
  socket.ws.on('CB:receipt',n=>{
    if(!primary(n.attrs.participant||n.attrs.from))return;
    const kind=n.attrs.type==='retry'?'retryReceipt':'primaryReceipt';
    correlate(n.attrs.id,kind);
    for(const list of Array.isArray(n.content)?n.content:[])if(list.tag==='list'&&Array.isArray(list.content)){
      for(const item of list.content)if(item.tag==='item')correlate(item.attrs.id,kind);
    }
  });
  socket.ws.on('CB:message',n=>{if(primary(n.attrs.participant||n.attrs.from))delivery.selfEnvelope++;});
  socket.ev.on('messages.upsert',({messages})=>{
    for(const m of messages){
      const response=m.message?.protocolMessage?.peerDataOperationRequestResponseMessage;
      if(m.key?.fromMe&&response?.stanzaId)correlate(response.stanzaId,'correlatedPhoneResponse');
    }
  });
  const oldest=new Set(), candidates=new Set(), mapped=new Map();
  function stop(reason){ clearTimeout(timer);pending=null;read=false;invalidated=true;status.phase=reason; }
  function map(lid,pn){
    if(!/^\d+@lid$/.test(lid)||!/^\d+@s\.whatsapp\.net$/.test(pn))return;
    mapped.set(lid,mapped.has(lid)&&mapped.get(lid)!==pn?'':pn);
  }
  function number(jid){return mapped.has(jid)?mapped.get(jid):jid;}
  function matches(jid){return Boolean(peer && (jid===target || number(jid)===peer));}
  async function more(){
    if(current!==socket||!requestReady||!read||invalidated||!anchor||pending||syncEnded)return;
    if(oldest.has(anchor.key.id)){status.phase='分页没有前进，完整性待核实';return;}
    oldest.add(anchor.key.id);
    const page=pending={id:null,early:[]};
    status.phase='等待更早历史';
    timer=setTimeout(()=>{if(pending===page)status.phase='定向请求超时，继续接收迟到回包';},60000);
    try {
      status.requests++;
      const id=await socket.fetchMessageHistory(50,anchor.key,Math.floor(anchor.at/1000));
      if(current!==socket||pending!==page||!read)return;
      if(!id)return stop('缺少分页请求编号');
      page.id=id; requests.add(id); for(const e of early.splice(0))correlate(...e); status.requestIdsReceived=(status.requestIdsReceived||0)+1;
      for(const batch of page.early)receive(batch);
    } catch { if(pending===page)stop('定向历史请求失败'); }
  }
  function receive(batch){
    if(current!==socket||invalidated)return;
    const demand=batch.syncType===proto.HistorySync.HistorySyncType.ON_DEMAND;
    if(demand){
      status.demandEvents++;
      const targetChat=(batch.chats||[]).find(c=>matches(c.id)||peer===c.pnJid);
      status.lastDemand={hasSession:Boolean(batch.peerDataRequestSessionId),sameRequest:Boolean(pending?.id && pending.id===batch.peerDataRequestSessionId),
        targetChat:Boolean(targetChat),targetRows:(batch.messages||[]).filter(m=>matches(m.key?.remoteJid)).length,
        knownRead:targetChat && Object.hasOwn(targetChat,'unreadCount') ? targetChat.unreadCount===0 && targetChat.markedAsUnread!==true : null,
        endType:targetChat && Object.hasOwn(targetChat,'endOfHistoryTransferType') ? targetChat.endOfHistoryTransferType : null};
      if(!pending||!read||!batch.peerDataRequestSessionId){status.unmatchedOrMissingSession=(status.unmatchedOrMissingSession||0)+1;return;}
      if(!pending.id){if(pending.early.length<4)pending.early.push(batch);return;}
      if(batch.peerDataRequestSessionId!==pending.id){status.mismatchedRequests++;return;}
    }
    for(const m of batch.lidPnMappings||[])map(m.lid,m.pn);
    const chats=batch.chats||[];
    for(const c of chats){
      map(c.id,c.pnJid);map(c.lidJid,c.id);
      const pn=number(c.id);
      if(reverseSeed ? pn!==reverseSeed.peer : !pn?.endsWith(suffix+'@s.whatsapp.net'))continue;
      candidates.add(pn);
      if(candidates.size!==1)return stop('测试尾号匹配多个号码，请核实');
      target=c.id;peer=pn;
      if(c.markedAsUnread===true||Number(c.unreadCount)>0)return stop('已跳过未读私聊');
      if(!demand || Object.hasOwn(c,'unreadCount'))read=Object.hasOwn(c,'unreadCount')&&c.unreadCount===0;
    }
    if(!read||!socket.user?.id)return;
    const rows=(batch.messages||[]).filter(m=>matches(m.key?.remoteJid));
    const account=createHash('sha256').update(socket.user.id.split(':')[0]).digest('hex');
    if(reverseSeed && demand && !chats.some(c=>matches(c.id)&&Object.hasOwn(c,'unreadCount')&&c.unreadCount===0&&c.markedAsUnread!==true)){
      status.phase='回包缺少目标私聊的当前已读证据';
      const terminal=chats.some(c=>matches(c.id)&&Object.hasOwn(c,'endOfHistoryTransferType')&&c.endOfHistoryTransferType===1);
      if(terminal && rows.length && rows.every(m=>m.key?.id && typeof m.key.fromMe==='boolean')){
        let cached;
        try {
          cached=new DatabaseSync(join(dir,'history-reader.sqlite'),{readOnly:true});
          const has=cached.prepare('SELECT 1 FROM messages WHERE account=? AND peer=? AND id=? AND outgoing=?');
          status.terminalRows=rows.length;
          status.terminalCached=rows.filter(m=>has.get(account,peer,m.key.id,Number(m.key.fromMe))).length;
          if(status.terminalCached===rows.length){
            clearTimeout(timer);pending=null;syncEnded=true;
            status.atHistoryStart=true;status.phase='手机已到历史起点，末页标识均已在隔离缓存核对';
          }
        } catch {status.phase='历史起点回包已匹配，缓存待核对';}
        finally {cached?.close();}
      }
      return;
    }
    if(!reader){reader=new DatabaseSync(join(dir,'history-reader.sqlite'));reader.exec('CREATE TABLE IF NOT EXISTS messages(account TEXT,peer TEXT,id TEXT,outgoing INTEGER,body BLOB,PRIMARY KEY(account,peer,id,outgoing))');}
    const put=reader.prepare('INSERT OR IGNORE INTO messages VALUES(?,?,?,?,?)');
    let added=0,duplicates=0,unsupported=0,replayInserted=0; const accepted=[];
    reader.exec('BEGIN IMMEDIATE');
    try{
      for(const m of rows){
        const at=Number(m.messageTimestamp)*1000;
        if(!m.key.id||!Number.isSafeInteger(at)||at<=0){unsupported++;continue;}
        const b=proto.WebMessageInfo.encode(m).finish();
        const record=[account,peer,m.key.id,Number(Boolean(m.key.fromMe)),b];
        accepted.push(record); const n=put.run(...record).changes;
        added+=n;duplicates+=1-n;
        if(!anchor||at<anchor.at)anchor={key:m.key,at};
      }
      reader.exec('COMMIT');
    }catch{reader.exec('ROLLBACK');return stop('历史入库失败');}
    reader.exec('BEGIN IMMEDIATE');
    try { for(const record of accepted) replayInserted+=put.run(...record).changes; reader.exec('COMMIT'); }
    catch { reader.exec('ROLLBACK'); return stop('历史重放失败'); }
    status.replayedRecords+=accepted.length; status.replayInserted+=replayInserted;
    status.stored+=added;status.duplicates+=duplicates;status.unsupported+=unsupported;
    if(demand){clearTimeout(timer);pending=null;status.pages++;}
    if(chats.some(c=>matches(c.id)&&Object.hasOwn(c,'endOfHistoryTransferType')&&c.endOfHistoryTransferType===1))syncEnded=true;
    if(syncEnded){status.atHistoryStart=true;status.earliestAt=anchor?.at;status.phase='手机已报告历史起点；待核对实际记录';return;}
    if(batch.isLatest===true||demand)requestReady=true;
    if(requestReady)void more();
  }
  socket.ev.on('creds.update',u=>{if(current===socket)vault.updateCreds(u);});
  socket.ev.on('connection.update',async u=>{
    if(current!==socket)return;
    if(u.qr){const image=await QRCode.toDataURL(u.qr);if(current===socket&&!socket.user?.id){qr=image;status.phase='等待测试号扫码';}}
    if(u.connection==='open'){
      qr='';status.phase='已连接，等待历史与已读证据';
      if(reverseSeed){
        const lid=await socket.signalRepository.lidMapping.getLIDForPN(peer).catch(()=>null);
        if(current!==socket||invalidated)return;
        if(lid)map(lid,peer);
        status.hasPeerLid=Boolean(lid);
        target=process.argv.includes('--phone-jid') ? peer : lid||peer;
        read=true; requestReady=true;
        anchor={key:{remoteJid:target,id:reverseSeed.id,fromMe:true},at:reverseSeed.at};
        await more();
      }
    }
    if(u.connection==='close'){
      current=null;qr='';clearTimeout(timer);
      const code=u.lastDisconnect?.error?.output?.statusCode;
      if(code===515)start();
      else if([408,428,503].includes(code)&&++retries<=3){status.phase='重试连接';setTimeout(start,3000*retries);}
      else {status.closeCode=Number(code||0);status.terminal=true;status.phase='连接已关闭 '+status.closeCode;}
    }
  });
  socket.ev.on('messages.upsert',({type,messages})=>{if(type==='notify'&&messages.some(m=>!m.key?.fromMe&&(matches(m.key?.remoteJid)||(!reverseSeed&&number(m.key?.remoteJid)?.endsWith(suffix+'@s.whatsapp.net'))||(!peer&&m.key?.remoteJid?.endsWith('@lid')))))stop('新入站消息，已暂停本轮');});
  socket.ev.on('chats.update',updates=>{if(updates.some(c=>matches(c.id)&&(c.markedAsUnread===true||Number(c.unreadCount)>0)))stop('未读状态变化，已暂停本轮');});
  socket.ev.on('messaging-history.set',receive);
}
