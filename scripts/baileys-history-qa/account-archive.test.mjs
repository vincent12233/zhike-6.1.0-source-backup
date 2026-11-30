import test from 'node:test';
import assert from 'node:assert/strict';
import {AccountArchive} from './account-archive.mjs';

test('discovers all delivered private peers, protects unread and unknown, saves attributed history and pages once per earlier anchor',async t=>{
  const archive=new AccountArchive(':memory:',m=>Buffer.from(m.message.conversation));
  t.after(()=>archive.db.close());
  const pn='12025550101', lid='101@lid', direct=pn+'@s.whatsapp.net', unread='102@s.whatsapp.net', unknown='103@lid';
  archive.bind('10000000000@s.whatsapp.net');
  assert.throws(()=>archive.bind('10000000001@s.whatsapp.net'));
  const keys={async get(_,ids){const map={'101_reverse':pn,[pn]:'101'};return Object.fromEntries(ids.filter(id=>id in map).map(id=>[id,map[id]]));}};
  function msg(peer,id,at){return {key:{remoteJid:peer,id,fromMe:false},messageTimestamp:at,message:{conversation:'fixture'}};}
  const batch={chats:[{id:lid,unreadCount:0},{id:unread,unreadCount:1}],messages:[msg(lid,'a',100),msg(unread,'b',200),msg(unknown,'c',150),msg('99@g.us','g',200)]};
  await archive.ingest(batch,keys,false);
  await archive.ingest(batch,keys,false);
  assert.equal(archive.report().length,3);
  assert.deepEqual(archive.report().map(r=>r.saved).sort(),[0,0,1]);
  const page=archive.next();assert.equal(page.peer,direct);page.id='ticket';
  const old={messages:[msg(lid,'old',50),msg(unread,'bad',40)],chats:[{id:lid,unreadCount:0,endOfHistoryTransferType:1}],peerDataRequestSessionId:'other'};
  await archive.ingest(old,keys,true);assert.equal(archive.report()[0].saved,1);
  await archive.ingest({...old,peerDataRequestSessionId:'ticket'},keys,true);
  assert.equal(archive.report()[0].saved,2);assert.equal(archive.report()[0].oldestUTC,new Date(50000).toISOString());
  assert.match(archive.report()[0].coverage,/待对账/);assert.equal(archive.next(),undefined);
});

test('unread during async mapping wins over a read history row',async t=>{
  const archive=new AccountArchive(':memory:',()=>Buffer.from('x'));t.after(()=>archive.db.close());
  archive.bind('10000000000@s.whatsapp.net');const peer='123456789@s.whatsapp.net';
  let resume;const held=new Promise(resolve=>{resume=resolve;});
  const p=archive.ingest({chats:[{id:'1@lid',unreadCount:0}],messages:[{key:{remoteJid:'1@lid',id:'x',fromMe:true},messageTimestamp:3,message:{conversation:'fixture'}}]},
    {async get(_,ids){await held;return {[ids[0]]:ids[0].endsWith('_reverse')?'123456789':'1'};}},false);
  archive.protect(peer);resume();await p;
  assert.equal(archive.report()[0].saved,0);assert.equal(archive.next(),undefined);
});

test('sparse history does not erase an explicit read observation, while a new unread blocks a pending page', async t=>{
  const a=new AccountArchive(':memory:',()=>Buffer.from('test'));
  t.after(()=>a.db.close());
  const peer='123456789@s.whatsapp.net';
  const keys={get:async()=>({})};
  a.bind('10000000000@s.whatsapp.net');
  await a.ingest({chats:[{id:peer}]},keys,false);
  assert.equal(a.readable(peer),false);
  await a.ingest({chats:[{id:peer,unreadCount:0}]},keys,false);
  await a.ingest({chats:[{id:peer}],messages:[{key:{remoteJid:peer,id:'a',fromMe:false},messageTimestamp:123,message:{conversation:'test'}}]},keys,false);
  const page=a.next();assert.equal(page.at,123);page.id='ticket';
  a.protect(peer);
  await a.ingest({chats:[{id:peer,unreadCount:0}],peerDataRequestSessionId:'ticket',messages:[{key:{remoteJid:peer,id:'b',fromMe:true},messageTimestamp:100,message:{conversation:'test'}}]},keys,true);
  assert.equal(a.report()[0].saved,1);
  assert.equal(a.readable(peer),false);
});

test('reopen uses retained oldest wire anchor only after new read evidence in this session',async t=>{
  const {mkdtempSync,rmSync}=await import('node:fs');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const dir=mkdtempSync(join(tmpdir(),'zhike-archive-resume-')), path=join(dir,'archive.sqlite');
  let a=new AccountArchive(path,()=>Buffer.from('test'));
  t.after(()=>{a.db.close();rmSync(dir,{recursive:true,force:true});});
  const account='10000000000@s.whatsapp.net',peer='123456789@s.whatsapp.net',keys={get:async()=>({})};
  a.bind(account);
  await a.ingest({chats:[{id:peer,unreadCount:0}],messages:[{key:{remoteJid:peer,id:'stored',fromMe:true},messageTimestamp:321,message:{conversation:'test'}}]},keys,false);
  a.db.close();
  a=new AccountArchive(path,()=>Buffer.from('test'));a.bind(account);
  assert.equal(a.next(),undefined);
  await a.ingest({chats:[{id:peer}]},keys,false);
  assert.equal(a.next(),undefined);
  await a.ingest({chats:[{id:peer,unreadCount:0}]},keys,false);
  const page=a.next();
  assert.equal(page.at,321);assert.equal(page.key.id,'stored');
  page.id='receipt';
  await a.ingest({peerDataRequestSessionId:'receipt',messages:[{key:{remoteJid:peer,id:'older',fromMe:false},messageTimestamp:100,message:{conversation:'test'}}]},keys,true);
  assert.equal(a.report()[0].saved,2);assert.equal(a.anchor(peer).sent,100);
});
