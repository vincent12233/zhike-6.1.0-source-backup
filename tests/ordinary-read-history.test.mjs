import test from 'node:test';
import assert from 'node:assert/strict';
import {collectReadHistory,pendingHistoryTexts,requestPeerHistory} from '../scripts/baileys-history-qa/ordinary-history.mjs';
import {createTargetedHistory} from '../scripts/baileys-history-qa/targeted-history.mjs';

test('targeted history converts persisted millisecond anchors only at the protocol boundary', async () => {
  const calls=[];
  const peer='12025555542@s.whatsapp.net';
  const state=createTargetedHistory({
    suffix:'5542',accountId:'qa',requestHistory:async (...args)=>{calls.push(args);return 'request-one';},onState(){},
  });
  await state.resume({peer,key:{remoteJid:peer,id:'anchor',fromMe:false},at:1700000000000});
  assert.equal(calls[0][2],1700000000);
  const earlier={key:{remoteJid:peer,id:'older',fromMe:false},messageTimestamp:1699999999,message:{conversation:'Synthetic'}};
  const same={key:{remoteJid:peer,id:'same',fromMe:false},messageTimestamp:1700000000,message:{conversation:'Synthetic'}};
  assert.deepEqual(state.accept('request-one',[earlier,same]).map(message=>message.key.id),['older']);
});
import {historyPager,historyReadPeers,mergeHistoryAliases} from '../scripts/baileys-history-qa/ordinary-history.mjs';

test('peer history rejects millisecond timestamps, non-private anchors and unauthenticated senders',async()=>{
  const sock={user:{id:'12025550999:7@s.whatsapp.net'},relayMessage:()=>assert.fail('Invalid request must not be sent')};
  const key={remoteJid:'101@lid',id:'anchor',fromMe:false};
  await assert.rejects(requestPeerHistory(sock,{},50,key,1700000000000),/Unix seconds/);
  await assert.rejects(requestPeerHistory(sock,{},50,{...key,remoteJid:'12345@g.us'},1700000000),/direct-chat/);
  await assert.rejects(requestPeerHistory({...sock,user:{}},{},50,key,1700000000),/Authenticated/);
});

test('background packet only projects read direct peers with explicit current read evidence', () => {
  const peers = ['12025550100@s.whatsapp.net','12025550101@s.whatsapp.net','12025550102@s.whatsapp.net','12025550103@s.whatsapp.net','12345@g.us'];
  const chats = peers.map((id,i)=>i===2 ? {id} : {id,unreadCount:i===1 ? 1 : 0});
  const messages = peers.map(remoteJid=>({key:{remoteJid,id:'test',fromMe:false},messageTimestamp:1700000000,message:{conversation:'Synthetic'}}));
  const saved = [];
  assert.equal(collectReadHistory('test',{chats,messages},(peer,rows)=>saved.push([peer,rows]),new Set([peers[3]])),1);
  assert.equal(saved[0][0],peers[0]);
  assert.equal(saved[0][1][0].plain,true);
});

test('page every explicitly read direct chat with protocol timestamps in seconds and stop on terminal or repeated pages', async () => {
  const {historyPager}=await import('../scripts/baileys-history-qa/ordinary-history.mjs');
  const peers=['101@lid','102@s.whatsapp.net','103@lid','104@lid','105@g.us'];
  const calls=[];
  const page=historyPager(async(count,key,at)=>calls.push([key.remoteJid,at]),()=>true,()=>assert.fail());
  const packet={chats:peers.map((id,i)=>({id,unreadCount:i===2?1:0,endOfHistoryTransferType:i===3?1:0})),
    messages:peers.map(remoteJid=>({key:{id:'first',remoteJid,fromMe:true},messageTimestamp:1700000000}))};
  await page(packet);await page(packet);
  assert.deepEqual(calls,peers.slice(0,2).map(peer=>[peer,1700000000]));
});

test('mixed multi-chat batch keeps each eligible conversation separate across packet formats', async () => {
  const {historyPager}=await import('../scripts/baileys-history-qa/ordinary-history.mjs');
  const peers = Array.from({length:6},(_,i)=>(12025550100+i)+'@s.whatsapp.net');
  const message = remoteJid => ({key:{id:'same-local-id',remoteJid,fromMe:false},messageTimestamp:1700000000,
    message:{conversation:'Synthetic text'}});
  const chats = peers.map((id,i)=>({id,...(i!==4 && {unreadCount:i===3?1:0}),messages:[{message:message(id)}]}));
  chats[1].messages.push({message:message(peers[5])});
  const packet = {chats:chats.slice(0,5),messages:[message(peers[0])]};
  const saved = new Map();
  assert.equal(collectReadHistory('test',packet,(peer,rows)=>saved.set(peer,rows)),3);
  assert.deepEqual([...saved.keys()],peers.slice(0,3));
  for(const [peer,rows] of saved) {
    assert.equal(rows.length,1);
    assert.equal(rows[0].conversationKey,peer);
  }
  const requested=[];
  const page=historyPager(async (_,key)=>requested.push(key.remoteJid),()=>true,()=>assert.fail());
  await page(packet);await page(packet);
  assert.deepEqual(requested,peers.slice(0,3));
  const attempted=[];
  assert.throws(()=>collectReadHistory('test',packet,peer=>{
    attempted.push(peer);
    if(peer===peers[0])throw Error('synthetic failure');
  }),AggregateError);
  assert.deepEqual(attempted,peers.slice(0,3));
});

test('matches split read metadata and message identities only through a verified mapping',()=>{
  const lid='101@lid',phone='12025550101@s.whatsapp.net';
  const message={key:{id:'one',fromMe:false,remoteJid:lid},messageTimestamp:1700000000,message:{conversation:'Synthetic'}};
  const packet={chats:[{id:phone,lidJid:lid,unreadCount:0}],messages:[message]};
  let totals,peer;
  assert.equal(collectReadHistory('qa',packet,id=>peer=id,new Set(),t=>totals=t),1);
  assert.equal(peer,phone);
  assert.equal(totals.projected,1);
  for(const blocked of [lid,phone]){
    assert.equal(collectReadHistory('qa',packet,()=>assert.fail(),new Set([blocked])),0);
  }
  packet.chats.push({id:lid,unreadCount:2});
  assert.equal(collectReadHistory('qa',packet,()=>assert.fail()),0);
  packet.chats.pop();
  packet.lidPnMappings=[{lid,pn:'12025550109@s.whatsapp.net'}];
  assert.equal(collectReadHistory('qa',packet,()=>assert.fail(),new Set(),t=>totals=t),0);
  assert.equal(totals.mappingRejected,1);
});

test('pages all mapped peers using original message anchors and blocks an unread alias', async () => {
  const lid='101@lid',phone='12025550101@s.whatsapp.net',other='12025550102@s.whatsapp.net';
  const calls=[];
  const aliases=new Map();
  const blocked=new Set();
  const canRead=peer=>historyReadPeers(peer,aliases).every(id=>!blocked.has(id));
  const page=historyPager(async(_,key,at)=>calls.push([key.remoteJid,key.id,at]),canRead,()=>assert.fail());
  const packet={
    chats:[{id:phone,lidJid:lid,unreadCount:0},{id:other,unreadCount:0}],
    messages:[lid,other].map(remoteJid=>({key:{remoteJid,id:'first',fromMe:false},messageTimestamp:1700000000})),
  };
  mergeHistoryAliases(packet,aliases);
  await page(packet);
  assert.deepEqual(calls,[[lid,'first',1700000000],[other,'first',1700000000]]);
  await page(packet);
  assert.equal(calls.length,2);
  blocked.add(lid);
  const older={...packet,messages:packet.messages.map(m=>({...m,messageTimestamp:1699999990}))};
  await page(older);
  assert.deepEqual(calls.at(-1),[other,'first',1699999990]);
  assert.equal(calls.length,3);
});

test('conflicting mapped states and cross-packet mapping collisions cannot request history',async()=>{
  const lid='101@lid',phone='12025550101@s.whatsapp.net';
  const page=historyPager(async()=>assert.fail(),()=>true,()=>assert.fail());
  const base={chats:[{id:phone,lidJid:lid,unreadCount:0},{id:lid,unreadCount:1}],
    messages:[{key:{remoteJid:lid,id:'first',fromMe:false},messageTimestamp:1700000000}]};
  await page(base);
  await page({...base,chats:[{id:phone,unreadCount:0}],lidPnMappings:[{lid,pn:'12025550109@s.whatsapp.net'}]});
});

test('per-chat receipts distinguish unread, unknown and device end without retaining message text',()=>{
  const [read,unread,unknown]=['101','102','103'].map(n=>n+'@s.whatsapp.net');
  const seen=new Map();
  const chats=[{id:read,unreadCount:0,endOfHistoryTransferType:1},{id:unread,unreadCount:1},{id:unknown}];
  const messages=[read,unread,unknown].map(remoteJid=>({key:{remoteJid,id:'fixture',fromMe:false},messageTimestamp:1700000000,message:{conversation:'Private test body'}}));
  const saved=[];
  collectReadHistory('qa',{chats,messages},peer=>{
    saved.push(peer);
    return {state:'saved',added:1,duplicate:0};
  },new Set(),undefined,(id,row)=>seen.set(id,row));
  assert.deepEqual(saved,[read]);
  assert.equal(seen.get(read).deviceEnd,true);
  assert.equal(seen.get(read).added,1);
  assert.equal(seen.get(unread).skipReason,'unread');
  assert.equal(seen.get(unknown).skipReason,'unknown');
  assert.ok(!JSON.stringify([...seen.values()]).includes('Private test body'));
});

test('only direct incoming text carries self-report provenance, including after LID resolution',()=>{
  const id='12025550101@s.whatsapp.net',lid='101@lid';
  const msg=(peer,key,contextInfo,fromMe=false)=>({key:{remoteJid:peer,id:key,fromMe},messageTimestamp:1700000000,
    message:{extendedTextMessage:{text:'fixture',contextInfo}}});
  const queue=pendingHistoryTexts('qa');
  queue.add(msg(lid,'pending-quote',{stanzaId:'q',quotedMessage:{conversation:'private quote'}}));
  const pending=queue.take(()=>true,()=>true);
  assert.equal(JSON.stringify(pending).includes('private quote'),false);
  const messages=[...pending,msg(id,'neutral',{expiration:3600,forwardingScore:0}),msg(id,'forward',{isForwarded:true}),
    msg(id,'score',{forwardingScore:1}),msg(id,'news',{forwardedNewsletterMessageInfo:{}}),
    msg(id,'unknown',{externalAdReply:{}}),msg(id,'sent',{},true),
    {...msg(id,'template',{}),message:{templateMessage:{}}}];
  const saved=new Map();
  collectReadHistory('qa',{chats:[{id,unreadCount:0,lidJid:lid}],messages},(_,rows)=>{
    for(const r of rows)saved.set(r.messageId,r.provenance);
  });
  assert.deepEqual([...saved.keys()].sort(),['neutral','pending-quote','sent','unknown']);
  assert.equal(saved.get('pending-quote').has_quoted_msg,true);
  assert.equal(saved.get('unknown').evidence,'ineligible');
  assert.equal(saved.get('sent').is_from_me,true);
  assert.deepEqual(saved.get('neutral'),{is_from_me:false,is_forwarded:false,has_quoted_msg:false,
    msg_type:'extendedTextMessage',evidence:'direct_text_non_forwarded'});
});

test('batch completion, empty pages and other enum values cannot certify a peer',()=>{
  const id='12025550101@s.whatsapp.net';
  const outcome=chat=>{
    let receipt;
    collectReadHistory('qa',{isLatest:true,progress:100,chats:[{id,progress:100,...chat}],messages:[]},
      ()=>assert.fail(),new Set(),undefined,(_,row)=>{receipt=row});
    return receipt;
  };
  for(const value of [undefined,0,2]) assert.equal(outcome({endOfHistoryTransferType:value}).deviceEnd,undefined);
  const empty=outcome({endOfHistoryTransferType:1});
  assert.equal(empty.deviceEnd,true);
  assert.equal(empty.skipReason,'unknown');
  assert.equal(empty.boundaryAnchor,undefined);
});
