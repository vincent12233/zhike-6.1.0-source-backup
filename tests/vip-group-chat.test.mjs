import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { registerHooks } from 'node:module';
import { openVipStore } from '../resources/app/modules/vip-group-chat-store.cjs';

const phone='12025550101', other='12025550102', jid='12345@g.us', skipped='12346@g.us';
const sockets=[];
globalThis.vipTestSocket=options=>{
  assert.equal(options.syncFullHistory,true);
  assert.equal(options.markOnlineOnConnect,false);
  const ev=new EventEmitter(), requests=[];
  const sock={ev,user:{id:phone+':2@s.whatsapp.net'},requests,end(){},async fetchMessageHistory(...args){requests.push(args);}};
  sockets.push(sock);
  return sock;
};
const mocks={baileys:'export default globalThis.vipTestSocket',pino:'export default ()=>({})',
  qrcode:'export default {toDataURL:async()=>"data:image/png;base64,fixture"}',
  './session-vault.mjs':'export const openSessionVault=()=>({auth:{creds:{}},updateCreds(){}})'};
const hook=registerHooks({resolve(name,context,next){
  if(context.parentURL?.endsWith('/vip-chat.mjs') && name==='./dedicated-groups.mjs')
    return {url:new URL('../scripts/baileys-history-qa/dedicated-groups.mjs',import.meta.url).href,shortCircuit:true};
  if(context.parentURL?.endsWith('/vip-chat.mjs') && Object.hasOwn(mocks,name))
    return {url:'data:text/javascript,'+encodeURIComponent(mocks[name]),shortCircuit:true};
  return next(name,context);
}});
const {connectVipChat}=await import('../resources/dedicated-directory/vip-chat.mjs');
hook.deregister();
function msg(peer,id,text,time=1700000000){return {key:{remoteJid:peer,id,fromMe:false,participant:other+'@s.whatsapp.net'},message:{conversation:text},messageTimestamp:time};}

test('an independent VIP device receives selected group history and live text only, fences accounts, and replays idempotently',async t=>{
  const db=openVipStore(':memory:');
  t.after(()=>db.close());
  for(const number of [phone,other]) { db.ensure(number);db.enable(number,true); }
  const device=connectVipChat({phone,path:'fixture',selected:key=>db.selected(phone,key),receive:(chats,msgs)=>db.receive(phone,chats,msgs)});
  const sock=sockets.at(-1);
  sock.ev.emit('connection.update',{qr:'fixture'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(device.status.qr,/fixture/);
  sock.ev.emit('connection.update',{connection:'open'});
  assert.equal(device.status.qr,'');
  const historical=msg(jid,'history','已选群历史');
  const packet={chats:[{id:jid,name:'VIP 群',messages:[{message:historical}]},{id:skipped,name:'其他群'}],
    messages:[historical,msg(skipped,'other','未选群'),msg(phone+'@s.whatsapp.net','private','私聊')]};
  sock.ev.emit('messaging-history.set',packet);
  assert.equal(device.status.phase,'online');
  assert.ok(device.status.receivedAt);
  assert.equal(device.status.savedAt,undefined);
  assert.equal(db.groups(phone).length,2);
  assert.equal(db.recent(phone,jid).length,0);
  db.select(phone,jid,true);
  device.requestEarlier(jid);
  assert.equal(sock.requests.length,1);
  assert.equal(sock.requests[0][1].remoteJid,jid);
  sock.ev.emit('messaging-history.set',packet);
  sock.ev.emit('messaging-history.set',packet);
  sock.ev.emit('messages.upsert',{messages:[msg(jid,'live','所选群新消息',1700000001)]});
  assert.ok(device.status.savedAt);
  assert.deepEqual(db.recent(phone,jid).map(row=>row.body),['所选群新消息','已选群历史']);
  assert.equal(db.recent(phone,skipped).length,0);
  assert.deepEqual(db.groups(other),[]);
  db.select(phone,jid,false);
  sock.ev.emit('messages.upsert',{messages:[msg(jid,'after','取消选择后')]});
  db.select(phone,jid,true);
  sock.user={id:other+'@s.whatsapp.net'};
  sock.ev.emit('messages.upsert',{messages:[msg(jid,'wrong','账号不符')]});
  sock.user={id:phone+'@s.whatsapp.net'};
  device.end();
  sock.ev.emit('messages.upsert',{messages:[msg(jid,'late','迟到回调')]});
  assert.equal(db.recent(phone,jid).length,2);
});

test('a revoked roster response cannot write after deselection and reselection',async ()=>{
  let allowed=true, written=0, resolveFirst;
  const device=connectVipChat({phone,path:'fixture',receive(){},selected:()=>allowed,selectedGroups:()=>[jid],
    saveMembers(){written++;return {pending:0};}});
  const sock=sockets.at(-1);
  let calls=0;
  sock.groupMetadata=async()=>++calls===1?new Promise(resolve=>{resolveFirst=resolve;}):{id:jid,participants:[]};
  sock.ev.emit('connection.update',{connection:'open'});
  allowed=false;device.selectionChanged(jid);
  allowed=true;device.selectionChanged(jid);
  resolveFirst({id:jid,participants:[{id:other+'@s.whatsapp.net'}]});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(calls,2);
  assert.equal(written,1);
  device.end();
});
