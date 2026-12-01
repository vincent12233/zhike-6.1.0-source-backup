import {existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync, renameSync} from 'node:fs';
import {join, dirname, basename} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import makeSocket, {jidNormalizedUser,proto} from 'baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import {openSessionVault} from './session-vault.mjs';
import {AccountArchive} from './account-archive.mjs';

const dir=realpathSync(process.argv[2]);
const desktop=process.argv.includes('--desktop-qa') && typeof process.send==='function' && process.env.ZHIKE_S5_PRIVATE_ARCHIVE==='1';
const inline=desktop && process.argv.includes('--inline-seat');
const desktopRoot=desktop && join(process.env.LOCALAPPDATA,'Zhike6-S5QA','private-archives');
const ownedDesktopDir=desktopRoot && dirname(dir).toLowerCase()===desktopRoot.toLowerCase();
if((!ownedDesktopDir && dirname(dir).toLowerCase()!==realpathSync(tmpdir()).toLowerCase()) ||
   !/^zhike-live-(?:r4|account)-[a-f0-9]{32}$/.test(basename(dir))) throw Error('Requires separate QA session directory');
const result=join(dir,'account-archive');
mkdirSync(result,{recursive:true});
// The writer owns this lease, including the interval after its sidecar exits.
const workerLease=new DatabaseSync(join(result,'collector-lock.sqlite'));
workerLease.exec('BEGIN IMMEDIATE');
const parentPid=process.ppid;
const allPrivate=process.argv.includes('--all-private');
const continuing=process.argv.includes('--continue-checkpoint');
const retryTimeouts=process.argv.includes('--recover-timeouts');
if(retryTimeouts && !continuing)throw Error('Timeout recovery requires a completed checkpoint');
let checkpoint=[];
let recoveryUsed=false;
if(continuing) {
  const previous=JSON.parse(readFileSync(join(result,'report.json'),'utf8'));
  if(!allPrivate || !previous.ended || previous.scope!=='全部私聊' || !Array.isArray(previous.chats))throw Error('Finished all-private QA checkpoint required');
  if(retryTimeouts && (previous.timeoutRecoveryUsed || !previous.demandBatches))throw Error('One timeout recovery requires observed device pages');
  recoveryUsed=retryTimeouts || !!previous.timeoutRecoveryUsed;
  checkpoint=previous.chats;
}
const archive=new AccountArchive(join(result,'archive.sqlite'),m=>proto.WebMessageInfo.encode(m).finish(),{allPrivate,maxPending:6});
// WhatsApp Web revision verified with rc14 through the QR event on 2026-12-01.
let webVersion=[2,3000,1056643362];
const status={webRevision:webVersion[2],connection:'等待连接',initialBatches:0,demandBatches:0,fullSyncRequested:0,devicePageRequests:0};
const freshPairing=inline && process.argv.includes('--pair-again');
const vault=openSessionVault(join(dir,'history-reader.vault'),{freshPairing});
const resumeOnly = process.argv.includes('--resume');
if(allPrivate && !resumeOnly && !freshPairing && !(ownedDesktopDir && !vault.restored))throw Error('All-private run requires an isolated account');
if(allPrivate)status.scope='全部私聊';
if(continuing)status.continuedFromCheckpoint=true;
if(recoveryUsed)status.timeoutRecoveryUsed=true;
if (resumeOnly && !vault.restored) throw Error('Restorable QA session required');
let started=Date.now();
const types=proto.HistorySync.HistorySyncType;
let socket, queue=Promise.resolve(), delivery=Promise.resolve(), queued=0, lastHistory=0, ready=false, closed=false;
let qrImage='', pairingExpired=false, qrGeneration=0;
let lastTimeout=0, reportBlockedSince=0;
function report() {
  const rows=archive.report();
  const data=JSON.stringify({...status,pageEvents:archive.pageEvents,observedAt:new Date().toISOString(),
    observedChats:rows.length,savedMessages:rows.reduce((n,c)=>n+c.saved,0),chats:rows},null,2);
  const temporary=join(result,'report.tmp'), destination=join(result,'report.json');
  const deadline=Date.now()+1000;
  for(;;){
    try{
      writeFileSync(temporary,data);
      renameSync(temporary,destination);
      reportBlockedSince=0;
      return;
    }catch(error){
      if(process.platform!=='win32' || !['EBUSY','EPERM','EACCES'].includes(error.code))throw error;
      // The next heartbeat republishes live counters. Flush the final checkpoint before exiting.
      if(!closed){
        reportBlockedSince ||= Date.now();
        if(Date.now()-reportBlockedSince<15000)return;
        throw error;
      }
      if(Date.now()>=deadline)throw error;
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,50);
    }
  }
}
function finish(reason) {
  if(closed)return;
  closed=true;status.ended=reason;
  if(inline && process.connected)process.send({verified:false,qr:''});
  for(const page of archive.activePages.values())archive.failPending(reason,page);
  report();socket?.end();process.exit(0);
}
function bindAccount(id){
  const account=jidNormalizedUser(id);
  if(inline && process.env.ZHIKE_ARCHIVE_EXPECTED){
    const number=account.split('@')[0];
    const digest=createHash('sha256').update(process.env.ZHIKE_ARCHIVE_SEAT_ID+':'+number).digest('hex');
    if(digest!==process.env.ZHIKE_ARCHIVE_EXPECTED)throw Error('已配对设备与普通 WS 席位不匹配');
  }
  archive.bind(account);
}
function connect() {
  const syncRequestId = randomUUID();
  const ids = new Map(), earlyReceipts = new Map();
  function receipt(id,kind) {
    if (!id) return;
    if (ids.has(id)) {
      status[kind]=(status[kind]||0)+1;
      const field=ids.get(id)+kind[0].toUpperCase()+kind.slice(1);
      status[field]=(status[field]||0)+1;
    }
    else if (earlyReceipts.size<128 && (sending || status.fullSyncRequested && !status.fullSyncLocalSend)) {
      const events=earlyReceipts.get(id)||new Set();events.add(kind);earlyReceipts.set(id,events);
    }
  }
  function track(id,operation) {
    if(!id)return;
    ids.set(id,operation);
    for(const kind of earlyReceipts.get(id)||[])receipt(id,kind);
    earlyReceipts.delete(id);
  }
  const s=socket=makeSocket({version:webVersion,auth:vault.auth,logger:pino({level:'silent'}),markOnlineOnConnect:false,
    syncFullHistory:true,shouldSyncHistoryMessage:()=>true});
  s.ws.on('CB:ack,class:message',n=>receipt(n.attrs.id,n.attrs.error?'serverErrors':'serverAcks'));
  s.ws.on('CB:receipt',n=>{
    const sender=n.attrs.participant||n.attrs.from;
    if(!sender || /:[1-9]\d*@/.test(sender) || ![s.user?.id,s.user?.lid].filter(Boolean).some(id=>jidNormalizedUser(id)===jidNormalizedUser(sender)))return;
    receipt(n.attrs.id,'primaryReceipts');
  });
  s.ev.on('creds.update',u=>{if(s===socket)vault.updateCreds(u);});
  s.ev.on('connection.update',async u=>{
    if(closed || s!==socket)return;
    if(u.qr) {
      if(resumeOnly)return finish('原隔离设备要求重新配对，续采已停止');
      const generation=++qrGeneration;
      const qr=await QRCode.toDataURL(u.qr,{width:384,margin:4});
      if(s===socket && generation===qrGeneration && !ready && !pairingExpired)qrImage=qr;
      if(desktop && qrImage===qr){status.qrIssued=true;process.send({qr});}
    }
    if(u.connection==='open') {
      if(desktop)process.send({qr:''});
      qrImage='';qrGeneration++;
      try {
        bindAccount(s.user.id);
        if(allPrivate)await archive.restoreAnchors(vault.auth.keys,checkpoint,{retryTimeouts});
      } catch {return finish('账号或原库锚点核验失败');}
      if(closed || s!==socket)return;
      if(inline && !archive.analyze){
        try{
          const {attachArchiveAnalysis}=await import('./archive-analysis.mjs');
          attachArchiveAnalysis(archive,bytes=>proto.WebMessageInfo.decode(bytes));
        }catch{return finish('本机私聊分析初始化失败');}
      }
      if(closed || socket!==s)return;
      if(freshPairing){
        try{vault.confirmPairing();}catch{return finish('本机新配对凭据保存失败');}
      }
      if(inline)process.send({verified:true});
      ready=true;status.closeCode=null;status.connection='已连接';status.openedAt=Date.now();report();
      if(vault.restored && !continuing && !status.fullSyncRequested) {
        status.fullSyncRequested++;
        try {track(await s.sendPeerDataOperationMessage({peerDataOperationRequestType:proto.Message.PeerDataOperationRequestType.FULL_HISTORY_SYNC_ON_DEMAND,
          fullHistorySyncOnDemandRequest:{requestMetadata:{requestId:syncRequestId},historySyncConfig:{supportGroupHistory:false,supportCallLogHistory:false}}}),'sync');status.fullSyncLocalSend=true;}
        catch {status.fullSyncLocalSend=false;} report();
      }
    }
    if(u.connection==='close' && !closed) {
      ready=false;qrImage='';qrGeneration++;
      if(inline && process.connected)process.send({verified:false,qr:''});
      const code=u.lastDisconnect?.error?.output?.statusCode;
      status.connection='已关闭';status.closeCode=Number(code)||null;
      if(code===515 && !ready && !status.openedAt && !status.initialBatches && !status.pairRestart){status.pairRestart=true;connect();return;}
      if(inline && code===405 && !status.openedAt && !status.qrIssued && !status.versionChecked){
        status.versionChecked=true;
        let revision=0;
        try{
          const response=await fetch('https://web.whatsapp.com/sw.js',{redirect:'error',signal:AbortSignal.timeout(5000)});
          if(response.ok)revision=Number((await response.text()).match(/\\?"client_revision\\?"\s*:\s*(\d{9,12})\b/)?.[1]);
        }catch{ /* The original rejection remains the cause when the version lookup fails. */ }
        if(closed || s!==socket)return;
        if(Number.isSafeInteger(revision) && revision>webVersion[2]){
          webVersion=[2,3000,revision];status.webRevision=revision;connect();return;
        }
      }
      if(desktop){
        if(code===405)return finish('WhatsApp 拒绝了客户端握手（405），请检查采集器版本');
        if(code===401)return finish('设备授权已失效（401），请重新扫码');
        return finish('设备连接已关闭'+(Number.isInteger(code)?'（'+code+'）':''));
      }
      if(!status.openedAt && !vault.restored){
        pairingExpired=true;socket=null;status.connection='二维码已失效';report();return;
      }
      finish('设备连接已关闭');
    }
  });
  s.ev.on('messages.upsert',({type,messages})=>{
    if(allPrivate){
      if(s!==socket || closed || !s.user?.id || !['notify','append'].includes(type))return;
      const content=messages.filter(m=>m.message && !m.message.protocolMessage && !m.message.senderKeyDistributionMessage);
      if(!content.length)return;
      queued++;
      queue=queue.then(async()=>{
        if(s!==socket || closed)return;
        bindAccount(s.user.id);
        await archive.ingest({messages:content},vault.auth.keys,false);
        status.lastMessageAt=new Date().toISOString();
      }).catch(()=>finish('私聊增量处理失败')).finally(()=>{queued--;});
      return;
    }
    if(s!==socket || type!=='notify')return;
    for(const m of messages)if(m.key?.fromMe!==true)archive.protect(m.key?.remoteJid);
  });
  s.ev.on('chats.update',rows=>{
    if(allPrivate || s!==socket)return;
    for(const c of rows)if(c.markedAsUnread===true || Number(c.unreadCount)>0)archive.protect(c.id);
  });
  function observeChatRows(rows){
    if(s!==socket || closed || !s.user?.id)return;
    const evidence=allPrivate ? rows : rows.filter(c=>Object.hasOwn(c,'unreadCount') || c.markedAsUnread===true);
    if(!evidence.length)return;
    if(!allPrivate)for(const c of evidence)if(c.markedAsUnread===true || Number(c.unreadCount)>0)archive.protect(c.id);
    queued++;
    queue=queue.then(async()=>{
      if(s!==socket || closed)return;
      bindAccount(s.user.id);
      await archive.ingest({chats:evidence},vault.auth.keys,false);
      status.chatEvidenceRows=(status.chatEvidenceRows||0)+evidence.length;
      lastHistory=Date.now();
    }).catch(()=>finish('会话状态核验失败')).finally(()=>{queued--;});
  }
  s.ev.on('chats.update',observeChatRows);
  s.ev.on('chats.upsert',observeChatRows);
  s.ev.on('messages.upsert',({messages})=>{
    for(const m of messages){
      const response=m.message?.protocolMessage?.peerDataOperationRequestResponseMessage;
      if(m.key?.fromMe!==true || !response || ![s.user?.id,s.user?.lid].filter(Boolean).some(id=>jidNormalizedUser(id)===jidNormalizedUser(m.key.remoteJid))) continue;
      receipt(response.stanzaId,'primaryResponses');
      for(const item of response.peerDataOperationResult||[]){
        const reply=item.fullHistorySyncOnDemandRequestResponse;
        if(reply?.requestMetadata?.requestId===syncRequestId && Object.hasOwn(reply,'responseCode'))status.fullSyncResponseCode=reply.responseCode;
      }
    }
  });
  s.trackHistoryId=track;
  s.ev.on('messaging-history.set',batch=>{
    if(s!==socket || closed)return;
    const demand=batch.syncType===types.ON_DEMAND;
    if(demand)status.demandBatches++;else status.initialBatches++;
    lastHistory=Date.now();status.lastBatchAt=new Date(lastHistory).toISOString();queued++;
    queue=queue.then(async()=>{
      if(s!==socket || closed)return;
      if(demand)await delivery;
      if(s!==socket || closed)return;
      bindAccount(s.user.id);
      await archive.ingest(batch,vault.auth.keys,demand);
      report();
    }).catch(()=>finish('历史批次处理失败')).finally(()=>{queued--;});
  });
}
let sending=false;
setInterval(async()=>{
  if(closed)return;
  if(inline && process.connected)process.send({heartbeat:true,verified:ready && socket?.ws?.isOpen!==false});
  if(desktop){try{process.kill(parentPid,0);}catch{return finish('桌面会话已关闭');}}
  if(!inline && existsSync(join(result,'stop.local')))return finish('操作员结束');
  if(!allPrivate && ready && !queued && !lastHistory && Date.now()-status.openedAt>90000)return finish('连接后90秒未收到历史批次');
  if(!queued)for(const page of archive.activePages.values()){
    if(Date.now()-page.started<60000)continue;
    archive.failPending('旧页等待超时',page);
    lastTimeout=Date.now();
    if(!inline && allPrivate && !continuing && !status.demandBatches)return finish('定向旧页等待60秒无回包，按验收条件结束');
  }
  const activity=lastHistory || (allPrivate && status.openedAt);
  if(ready && !queued && !sending && activity && Date.now()-activity>3000){
    const page=archive.next();
    if(page){
      sending=true;status.devicePageRequests++;
      try {
        delivery=socket.fetchMessageHistory(50,page.key,page.at).then(id=>{
          socket.trackHistoryId(id,'page');
          if(id)status.pageLocalSends=(status.pageLocalSends||0)+1;
          if(archive.activePages.get(page.peer)===page){if(id)page.id=id;else archive.failPending('缺请求标识',page);}
        }).catch(()=>archive.failPending('旧页请求失败',page));
        await delivery;
      }catch{archive.failPending('旧页请求失败',page);}
      finally{sending=false;}
    }else if(!inline && !archive.pending && Date.now()-Math.max(activity,allPrivate?lastTimeout:0)>(allPrivate?90000:60000)) return finish('当前可调度会话已处理');
  }
  if((!inline || !ready) && (socket || ready) && Date.now()-started>30*60*1000)return finish('本次观察窗口结束');
  report();
},2000);
report();
if(desktop){
  process.once('disconnect',()=>finish('隔离桌面已关闭'));
  process.on('message',m=>{if(m==='stop')finish('操作员结束');});
}
if(vault.restored || desktop) connect();
else {
  const ticket='/'+randomUUID();
  const server=createServer((req,res)=>{
    const port=server.address().port;
    if(req.headers.host!=='127.0.0.1:'+port || req.url!==ticket ||
       !['GET','POST'].includes(req.method) ||
       (req.method==='POST' && req.headers.origin!=='http://127.0.0.1:'+port)){
      res.writeHead(403).end();return;
    }
    if(!socket && (!pairingExpired || req.method==='POST')){
      pairingExpired=false;started=Date.now();status.connection='正在生成二维码';connect();
    }
    if(req.method==='POST'){res.writeHead(303,{Location:ticket}).end();return;}
    res.writeHead(200,{'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','Referrer-Policy':'no-referrer','X-Frame-Options':'DENY'});
    const refresh=ready || pairingExpired ? '' : '<meta http-equiv="refresh" content="3">';
    const content=ready?'测试账号已连接，可以关闭此页。':pairingExpired?
      '<p>二维码已失效。</p><form method="post"><button>生成新二维码</button></form>':
      qrImage?'<p>请在手机 WhatsApp 的「已关联设备」中选择「关联设备」。</p><img width="384" height="384" src="'+qrImage+'">':'正在生成二维码…';
    res.end('<meta charset=utf-8>'+refresh+'<title>知客测试号配对</title><h1>知客测试号配对</h1>'+content);
  });
  server.listen(0,'127.0.0.1',()=>{
    const url='http://127.0.0.1:'+server.address().port+ticket;
    writeFileSync(join(result,'pair.local.html'),'<meta charset=utf-8><meta http-equiv="refresh" content="0; url='+url+'"><a href="'+url+'">打开实时扫码页</a>');
    writeFileSync(join(result,'launch.local.txt'),url+'\n');
  });
}
