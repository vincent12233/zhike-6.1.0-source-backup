import test from 'node:test';
import assert from 'node:assert/strict';
import {AccountArchive} from './account-archive.mjs';

const owner='10000@s.whatsapp.net', peer='10001@s.whatsapp.net', other='10002@s.whatsapp.net';
const keys={async get(_,ids){
  const rows={'1_reverse':'10001','10001':'1'};
  return Object.fromEntries(ids.filter(id=>id in rows).map(id=>[id,rows[id]]));
}};
const msg=(id,remoteJid,at)=>({key:{id,remoteJid,fromMe:false},messageTimestamp:at,message:{conversation:'fixture'}});
const archive=()=>new AccountArchive(':memory:',()=>Buffer.from('fixture'),{allPrivate:true});

test('all-private stores unread and unknown read state once, pages message-only chats, and keeps unresolved identities and groups out',async t=>{
  const a=archive(); t.after(()=>a.db.close()); a.bind(owner);
  const batch={chats:[{id:peer,markedAsUnread:true,unreadCount:4}],messages:[
    msg('a',peer,300),msg('b',other,400),msg('c','2@lid',100),msg('d','3@g.us',100)]};
  await a.ingest(batch,keys,false); await a.ingest(batch,keys,false);
  assert.deepEqual(a.report().map(c=>c.saved),[1,1,0]);
  const p=a.next(); assert.equal(p.peer,peer); p.id='request';
  await a.ingest({peerDataRequestSessionId:'wrong',messages:[msg('old',peer,50)]},keys,true);
  assert.equal(a.anchor(peer).sent,300);
  await a.ingest({peerDataRequestSessionId:'request',messages:[msg('old',peer,50),msg('unrelated',other,25)]},keys,true);
  assert.equal(a.anchor(peer).sent,50); assert.equal(a.anchor(other).sent,400);
  assert.equal(a.next().peer,other);
});

test('restores existing wire anchors only for bound account and currently verified aliases',async t=>{
  const a=archive(); t.after(()=>a.db.close()); a.bind(owner);
  await a.ingest({chats:[{id:peer,unreadCount:0}],messages:[msg('first','1@lid',300)]},keys,false);
  assert.throws(()=>a.bind(other));
  a.states.clear(); a.aliases.clear();
  await a.restoreAnchors(keys);
  assert.equal(a.next().key.remoteJid,'1@lid'); a.failPending('timeout');
  a.states.clear(); a.aliases.clear();
  await a.restoreAnchors({async get(){return {};}});
  assert.equal(a.next(),undefined); assert.match(a.report()[0].coverage,/身份/);
});

test('different peers can return out of order; a timeout and an unrelated response cannot consume another request',async t=>{
  const a=new AccountArchive(':memory:',()=>Buffer.from('fixture'),{allPrivate:true,maxPending:2});
  t.after(()=>a.db.close()); a.bind(owner);
  await a.ingest({messages:[msg('a',peer,300),msg('b',other,400)]},keys,false);
  const first=a.next(),second=a.next();
  assert.ok(second); first.id='one';second.id='two';
  assert.equal(a.next(),undefined);
  await a.ingest({peerDataRequestSessionId:'two',messages:[msg('incorrect',peer,11),msg('old',other,20)]},keys,true);
  assert.equal(a.pending,first);
  assert.equal(a.anchor(peer).sent,300);assert.equal(a.anchor(other).sent,20);
  a.failPending('旧页等待超时',first);
  const next=a.next();assert.equal(next.peer,other);assert.equal(next.at,20);
  await a.ingest({peerDataRequestSessionId:'one',messages:[msg('late',peer,10)]},keys,true);
  assert.equal(a.anchor(peer).sent,10);
  assert.equal(a.pending,next);
});

test('another chunk with the original receipt may extend that peer while a different peer waits',async t=>{
  const a=archive();t.after(()=>a.db.close());a.bind(owner);
  await a.ingest({messages:[msg('a',peer,300),msg('b',other,200)]},keys,false);
  const p=a.next();p.id='valid';
  await a.ingest({peerDataRequestSessionId:'valid',messages:[msg('c',peer,250)]},keys,true);
  const current=a.next();assert.equal(current.peer,other);current.id='other';
  await a.ingest({peerDataRequestSessionId:'valid',messages:[msg('older',peer,180),msg('wrong',other,5)]},keys,true);
  assert.equal(a.anchor(peer).sent,180); assert.equal(a.anchor(other).sent,200); assert.equal(a.pending,current);
  await a.ingest({peerDataRequestSessionId:'never-issued',messages:[msg('wrong',peer,1)]},keys,true);
  assert.equal(a.anchor(peer).sent,180);
});

test('continuation skips finished and timed-out anchors, and still schedules partial and unattempted chats',async t=>{
  const a=archive();t.after(()=>a.db.close());a.bind(owner);
  const third='10003@s.whatsapp.net',fourth='10004@s.whatsapp.net';
  await a.ingest({messages:[msg('1',peer,300),msg('2',other,200),msg('3',third,100),msg('4',fourth,60)]},keys,false);
  const rows=a.report();
  Object.assign(rows[0],{coverage:'设备已报告起点，待对账',requests:1});
  Object.assign(rows[1],{coverage:'旧页等待超时',requests:1});
  Object.assign(rows[2],{coverage:'部分历史',requests:1});
  await a.restoreAnchors(keys,rows);
  const next=a.next();assert.equal(next.peer,third);
  a.failPending('旧页等待超时',next);
  assert.equal(a.next().peer,fourth);
  assert.equal(a.report()[0].coverage,rows[0].coverage);
  assert.equal(a.report()[1].coverage,rows[1].coverage);
});

test('a checkpoint interrupted while awaiting a page may finish that peer after untouched peers',async t=>{
  const a=archive();t.after(()=>a.db.close());a.bind(owner);
  await a.ingest({messages:[msg('a',peer,300),msg('b',other,200)]},keys,false);
  const rows=a.report();
  Object.assign(rows[0],{coverage:'操作员结束',requests:1});
  await a.restoreAnchors(keys,rows);
  assert.equal(a.next().peer,other);a.failPending('旧页等待超时');
  assert.equal(a.next()?.peer,peer);
});

test('explicit timeout recovery schedules only unfinished peers and preserves the device end',async t=>{
  const a=archive();t.after(()=>a.db.close());a.bind(owner);
  await a.ingest({messages:[msg('a',peer,300),msg('b',other,200)]},keys,false);
  const rows=a.report();
  Object.assign(rows[0],{coverage:'旧页等待超时',requests:1});
  Object.assign(rows[1],{coverage:'设备已报告起点，待对账',requests:1});
  await a.restoreAnchors(keys,rows,{retryTimeouts:true});
  assert.equal(a.next()?.peer,peer);
  a.failPending('旧页等待超时');assert.equal(a.next(),undefined);
});
