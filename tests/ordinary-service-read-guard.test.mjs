import test from 'node:test';
import assert from 'node:assert/strict';
import {registerHooks} from 'node:module';
import {EventEmitter} from 'node:events';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {collectReadHistory} from '../scripts/baileys-history-qa/ordinary-history.mjs';

let socket, socketOptions;
globalThis.__ordinaryGuardSocket=options=>{socketOptions=options;return socket};
const modules={
  baileys:`export default options=>globalThis.__ordinaryGuardSocket(options);
    export const proto={Message:{ProtocolMessage:{Type:{PEER_DATA_OPERATION_REQUEST_MESSAGE:16}},
      PeerDataOperationRequestType:{HISTORY_SYNC_ON_DEMAND:3,FULL_HISTORY_SYNC_ON_DEMAND:6}}};`,
  pino:'export default ()=>({})',
  qrcode:'export default {}',
  './session-vault.mjs':"export const openSessionVault=()=>({auth:{creds:{me:{id:'12025550999:7@s.whatsapp.net'}}},updateCreds(){}})",
  './dedicated-groups.mjs':'export const memberDisplayName=v=>v,recognizeParticipants=()=>[],watchDedicatedGroups=()=>()=>{}',
};
const hooks=registerHooks({resolve(specifier,context,next){
  if(context.parentURL?.endsWith('/resources/dedicated-directory/service.mjs')){
    if(specifier==='./ordinary-history.mjs')return {
      url:new URL('../scripts/baileys-history-qa/ordinary-history.mjs',import.meta.url).href,shortCircuit:true,
    };
    if(Object.hasOwn(modules,specifier))return {url:'data:text/javascript,'+encodeURIComponent(modules[specifier]),shortCircuit:true};
  }
  return next(specifier,context);
}});
const {connectDirectory}=await import('../resources/dedicated-directory/service.mjs');
hooks.deregister();
const phone='12025550101@s.whatsapp.net',lid='101@lid',other='12025550102@s.whatsapp.net';
const message=(peer,id='first')=>({key:{remoteJid:peer,id,fromMe:false},messageTimestamp:1700000000,message:{conversation:'Synthetic text'}});

function fixture(t,storedHistoryAnchor){
  const directory=mkdtempSync(join(tmpdir(),'ordinary-read-guard-'));
  const saved=[],requests=[];
  socket={ws:new EventEmitter(),ev:new EventEmitter(),user:{id:'12025550999:7@s.whatsapp.net'},end(){},
    relayMessage:async(...args)=>{requests.push(args);return 'history-request'},
    fetchMessageHistory:()=>assert.fail('History must use the primary-device transport attributes')};
  const events=socket.ev;
  const connection=connectDirectory({accountId:'qa',phone:'12025550999',path:join(directory,'fixture.vault'),
    allowed:()=>true,storedHistoryAnchor,ordinaryHistory:(packet,blocked)=>collectReadHistory('qa',packet,(peer,rows)=>saved.push({peer,rows}),blocked)});
  t.after(()=>{connection.end();rmSync(directory,{recursive:true,force:true})});
  return {connection,events,saved,requests,options:socketOptions};
}

test('same-account current web rows admit missing read evidence, while unread notifications revoke it',t=>{
  const {events,connection,saved}=fixture(t);
  events.emit('connection.update',{connection:'open'});
  const now=Date.now(),owner='12025550999@s.whatsapp.net';
  const row=(account=owner)=>({conversationKey:lid,webRow:{state:'read',owner:account,lid,phone}});
  const deliver=id=>events.emit('messaging-history.set',{chats:[{id:lid}],messages:[message(lid,id)]});
  connection.observeWebRows([row(other)],now,()=>true);
  deliver('wrong-owner');
  connection.observeWebRows([row()],now-16000,()=>true);
  deliver('expired');
  let active=true;
  connection.observeWebRows([row()],now,()=>active);
  deliver('eligible');
  assert.deepEqual(saved.map(s=>[s.peer,s.rows[0].messageId]),[[phone,'eligible']]);
  active=false;deliver('revoked-authority');
  connection.observeWebRows([row()],Date.now(),()=>true);
  events.emit('messages.upsert',{type:'notify',messages:[message(phone,'unread')]});
  deliver('arrived-after-new-message');
  assert.equal(saved.length,1);
});

test('disappearing direct statements carry authorship, while forwarded and quoted content cannot fill profiles',t=>{
  const {events,saved}=fixture(t);
  const wrap=(id,contextInfo)=>({...message(phone,id),message:{ephemeralMessage:{message:{extendedTextMessage:{text:'I am 32 years old',contextInfo}}}}});
  events.emit('messaging-history.set',{chats:[{id:phone,unreadCount:0}],messages:[
    wrap('direct',{expiration:60}),wrap('quote',{stanzaId:'quoted'}),wrap('forward',{isForwarded:true})]});
  assert.deepEqual(saved[0].rows.map(row=>[row.messageId,row.provenance.evidence]),[['direct','direct_text_non_forwarded'],['quote','ineligible']]);
});

test('a live read update can page a retained anchor, while unknown, unread and unmapped peers are skipped',async t=>{
  const lookedUp=[];
  const {events,requests,saved}=fixture(t,peer=>{
    lookedUp.push(peer);
    return {key:{remoteJid:peer,id:'retained-key',fromMe:false},at:1700000000000};
  });
  events.emit('connection.update',{connection:'open'});
  events.emit('chats.update',[{id:other,unreadCount:null},{id:phone,unreadCount:1},{id:lid,unreadCount:0}]);
  assert.deepEqual(lookedUp,[]);
  events.emit('chats.update',[{id:phone,unreadCount:0}]);
  await new Promise(resolve=>setImmediate(resolve));
  events.emit('chats.update',[{id:phone,unreadCount:0}]);
  assert.equal(requests.length,1);
  const request=requests[0][1].protocolMessage.peerDataOperationRequestMessage.historySyncOnDemandRequest;
  assert.deepEqual(request,{chatJid:phone,oldestMsgId:'retained-key',oldestMsgFromMe:false,onDemandMsgCount:50,oldestMsgTimestampMs:1700000000});
  events.emit('messages.upsert',{type:'notify',messages:[message(phone,'new-unread')]});
  events.emit('messaging-history.set',{chats:[{id:phone,unreadCount:0}],messages:[message(phone,'older')]});
  assert.equal(requests.length,1);
  assert.equal(saved.length,0);
});

test('read history uses a private peer request with seconds and leaves unread chats untouched',async t=>{
  const {events,requests,options}=fixture(t);
  events.emit('messaging-history.set',{chats:[{id:phone,unreadCount:0},{id:other,unreadCount:1}],
    messages:[message(phone),message(other)]});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(requests.length,1);
  const [recipient,payload,transport]=requests[0];
  assert.equal(recipient,'12025550999@s.whatsapp.net');
  assert.deepEqual(payload,{protocolMessage:{type:16,peerDataOperationRequestMessage:{
    peerDataOperationRequestType:3,historySyncOnDemandRequest:{chatJid:phone,oldestMsgId:'first',
      oldestMsgFromMe:false,onDemandMsgCount:50,oldestMsgTimestampMs:1700000000}}}});
  assert.deepEqual(transport,{additionalAttributes:{category:'peer',push_priority:'high_force',privacy_sensitive:'1'},
    additionalNodes:[{tag:'meta',attrs:{appdata:'default'}}]});
  assert.equal(options.patchMessageBeforeSending({deviceSentMessage:{destinationJid:recipient,message:payload}}),payload);
  const otherEnvelope={deviceSentMessage:{destinationJid:phone,message:payload}};
  assert.equal(options.patchMessageBeforeSending(otherEnvelope),otherEnvelope);
  assert.equal(options.markOnlineOnConnect,false);
  events.emit('messages.upsert',{type:'notify',messages:[message(phone,'new-incoming')]});
  events.emit('messaging-history.set',{chats:[{id:phone,unreadCount:0}],
    messages:[{...message(phone,'older'),messageTimestamp:1699999999}]});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(requests.length,1);
});

test('manual unread -1 and explicit unknown revoke earlier read evidence',t=>{
  const {events,saved}=fixture(t);
  events.emit('messaging-history.set',{chats:[{id:phone,unreadCount:0}],messages:[message(phone)]});
  assert.equal(saved.length,1);
  events.emit('chats.update',[{id:phone,unreadCount:-1}]);
  events.emit('messages.upsert',{type:'append',messages:[message(phone,'second')]});
  assert.equal(saved.length,1);
  events.emit('chats.update',[{id:phone,unreadCount:0}]);
  events.emit('messages.upsert',{type:'append',messages:[message(phone,'third')]});
  assert.equal(saved.length,2);
  events.emit('chats.update',[{id:phone,unreadCount:null}]);
  events.emit('messages.upsert',{type:'append',messages:[message(phone,'fourth')]});
  assert.equal(saved.length,2);
});

test('an unread alias blocks later phone-only history and valid peers still save',t=>{
  const {events,saved}=fixture(t);
  events.emit('messaging-history.set',{chats:[{id:phone,lidJid:lid,unreadCount:0}],messages:[message(lid)]});
  assert.equal(saved.length,1);
  events.emit('messages.upsert',{type:'notify',messages:[message(lid,'new-incoming')]});
  events.emit('messaging-history.set',{chats:[{id:phone,unreadCount:0},{id:other,unreadCount:0}],
    messages:[message(phone,'older'),message(other,'independent')]});
  assert.deepEqual(saved.map(row=>row.peer),[phone,other]);
});

test('cross-packet LID conflicts stop both aliases from entering storage',t=>{
  const {events,saved}=fixture(t);
  events.emit('messaging-history.set',{chats:[{id:phone,lidJid:lid,unreadCount:0}],messages:[]});
  events.emit('messaging-history.set',{chats:[{id:other,lidJid:lid,unreadCount:0}],messages:[message(other)]});
  events.emit('messaging-history.set',{chats:[{id:phone,unreadCount:0}],messages:[message(phone)]});
  assert.equal(saved.length,0);
});

test('read LID history uses the device mapping store and cancels deferred saves on unread',async t=>{
  const {events,saved}=fixture(t);
  let resolve;
  const second='202@lid';
  socket.signalRepository={lidMapping:{getPNsForLIDs(ids){
    assert.deepEqual(ids,[lid,second]); return new Promise(done=>{resolve=done;});
  }}};
  events.emit('messaging-history.set',{chats:[lid,second].map(id=>({id,unreadCount:0})),
    messages:[message(lid),message(second)]});
  assert.equal(saved.length,0);
  events.emit('messages.upsert',{type:'notify',messages:[message(second,'new')]});
  events.emit('chats.update',[{id:second,unreadCount:0}]);
  resolve([{lid,pn:phone},{lid:second,pn:other}]);
  await new Promise(done=>setImmediate(done));
  assert.deepEqual(saved.map(r=>[r.peer,r.rows.length]),[[phone,1]]);
});

test('later contact and mapping events resolve separate read peers without guessing their numbers',t=>{
  const {events,saved}=fixture(t);
  const second='202@lid';
  events.emit('messaging-history.set',{chats:[lid,second].map(id=>({id,unreadCount:0})),
    messages:[message(lid),message(second)]});
  events.emit('contacts.update',[{id:lid,phoneNumber:phone}]);
  events.emit('lid-mapping.update',{lid:second,pn:other});
  events.emit('contacts.update',[{id:lid,phoneNumber:phone}]);
  assert.deepEqual(saved.map(r=>r.peer),[phone,other]);
});

test('a resync reply belongs to the verified device and request, and does not certify any conversation',async t=>{
  const {connection,events,saved,options}=fixture(t);
  options.shouldSyncHistoryMessage({syncType:3});
  assert.equal(connection.status.historyNotifications,undefined);
  options.shouldSyncHistoryMessage({syncType:3,directPath:'/fixture'});
  assert.equal(connection.status.historyNotifications,1);
  const ownLid='321@lid';
  socket.user.lid=ownLid;
  let request;
  socket.sendPeerDataOperationMessage=async msg=>{
    request=msg;
    socket.ws.emit('CB:ack,class:message',{attrs:{id:'other-id',error:'479'}});
    socket.ws.emit('CB:ack,class:message',{attrs:{id:'control-id'}});
    return 'control-id';
  };
  await assert.rejects(connection.requestHistorySync(),/尚未连接/);
  events.emit('connection.update',{connection:'open'});
  assert.deepEqual(await connection.requestHistorySync(),{requested:true});
  const delivery=connection.status.historyDelivery;
  assert.equal(delivery.localSend,true);
  assert.equal(delivery.serverAck,true);
  assert.equal(delivery.serverError,undefined);
  const receipt=(from,id,type)=>socket.ws.emit('CB:receipt',{attrs:{from,id,type}});
  receipt(other,'control-id',undefined);
  receipt(ownLid,'wrong-id',undefined);
  assert.equal(delivery.deliveryReceipt,undefined);
  receipt(ownLid,'control-id','peer_msg');
  assert.equal(delivery.peerReceipt,'account');
  assert.equal(delivery.deliveryReceipt,undefined);
  receipt(ownLid,'control-id','retry');
  assert.equal(delivery.retryReceipt,'account');
  receipt('321:4@lid','control-id',undefined);
  assert.equal(delivery.deliveryReceipt,'linked');
  receipt('321:0@lid','control-id',undefined);
  assert.equal(delivery.deliveryReceipt,'primary');
  assert.equal(request.peerDataOperationRequestType,6);
  const requestId=request.fullHistorySyncOnDemandRequest.requestMetadata.requestId;
  options.shouldSyncHistoryMessage({fullHistorySyncOnDemandRequestMetadata:{requestId},
    messageAccessStatus:{completeAccessGranted:false}});
  assert.equal(delivery.completeAccessGranted,false);
  function reply(sender,id,code,stanzaId){
    const result={requestMetadata:{requestId:id},...code};
    events.emit('messages.upsert',{type:'append',messages:[{key:{remoteJid:sender,fromMe:true},
      message:{protocolMessage:{peerDataOperationRequestResponseMessage:{stanzaId,peerDataOperationResult:[
        {fullHistorySyncOnDemandRequestResponse:result}
      ]}}}}]});
  }
  reply(other,requestId,{responseCode:0});
  reply(ownLid,'another-request',{responseCode:0});
  reply(ownLid,requestId,{});
  assert.equal(connection.status.resyncResponse,undefined);
  reply(ownLid,undefined,{responseCode:4},'wrong-id');
  assert.equal(delivery.operationCode,undefined);
  reply(ownLid,undefined,{responseCode:4},'control-id');
  assert.equal(delivery.operationReply,true);
  assert.equal(delivery.operationCode,4);
  reply(ownLid,requestId,{responseCode:0});
  assert.equal(connection.status.resyncResponse,0);
  assert.equal(saved.length,0);
  await assert.rejects(connection.requestHistorySync(),/已请求同步/);
});
