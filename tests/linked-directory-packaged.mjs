import {spawn} from 'node:child_process';
import {mkdtempSync,writeFileSync} from 'node:fs';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {pathToFileURL} from 'node:url';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
const dir=mkdtempSync(join(tmpdir(),'directory-qa-'));
const mock=join(dir,'mock.mjs');
writeFileSync(mock,`import {registerHooks} from 'node:module';
import {EventEmitter} from 'node:events';
import {existsSync} from 'node:fs';
const originalFetch=globalThis.fetch;
globalThis.fetch=(url,...args)=> String(url)==='https://cdn.whatsapp.net/fixture-avatar-full' ? Promise.resolve(new Response(Uint8Array.from([255,216,255,1,255,217]))) : String(url)==='https://cdn.whatsapp.net/fixture-avatar' ? Promise.resolve(new Response(Uint8Array.from([255,216,255,217]))) : originalFetch(url,...args);
const socket = () => {
 const ev=new EventEmitter(),ws=new EventEmitter(); let queries=0;
 const commands=['own','delivered','read','duplicate','blocked'];
 const timer=setInterval(()=>{
  const next=commands[0];
  if(!next){clearInterval(timer);return;}
  if(!existsSync(${JSON.stringify(dir)}+'/fixture-'+next))return;
  commands.shift();
  const group='123450@g.us',id='FIXTURE-OWN',t=Math.floor(Date.now()/1000);
  if(next==='own'){
   ev.emit('messages.upsert',{messages:[{key:{remoteJid:group,id:'FIXTURE-B',fromMe:true},message:{conversation:'fixture'},messageTimestamp:t-10}]});
   for(const fromMe of [true,false])ev.emit('messages.upsert',{messages:[{key:{remoteJid:group,id:fromMe?id:'OTHER',fromMe},message:{conversation:'fixture'},messageTimestamp:t-10}]});
  }else{
   ws.emit('CB:receipt',{tag:'receipt',attrs:{id:next==='blocked'?'FIXTURE-B':id,from:group,participant:'919000000002@s.whatsapp.net',type:next==='delivered'?'delivery':'read',t:String(t)}});
  }
  process.send?.(next);
 },25);
 const reply=(id,subject)=>({tag:'group',attrs:{id,subject}});
 setTimeout(()=>ev.emit('connection.update',{connection:'open'}),40);
 return {user:{id:'15550000001:2@s.whatsapp.net'},ev,ws,end(){},async profilePictureUrl(_id,type){return "https://cdn.whatsapp.net/fixture-avatar"+(type==="image"?"-full":"")},async groupMetadata(id){
  return {id,owner:'911@lid',participants:[
   {id:'911@lid',phoneNumber:'919000000002@s.whatsapp.net',admin:'admin'},
   {id:'919000000002:4@s.whatsapp.net'}, {id:'922@lid'}, {id:'unknown'}
  ]};
 },async query(){
  if (++queries===1) {
   setTimeout(()=>ev.emit('groups.update',[]),100);
   setTimeout(()=>ev.emit('group-participants.update',{}),2200);
   setTimeout(()=>ev.emit('contacts.update',[{id:'911@lid',notify:'测试显示名'}]),3000);
   setTimeout(()=>ev.emit('group-participants.update',{}),3500);
   setTimeout(()=>ev.emit('group-participants.update',{}),5200);
   setTimeout(()=>ev.emit('group-participants.update',{}),6800);
   const named=setInterval(()=>{
    if(!existsSync(${JSON.stringify(join(dir,'emit-name'))}))return;
    clearInterval(named);
    ev.emit('messages.upsert',{messages:[{key:{remoteJid:'123450@g.us',participant:'922@lid'},pushName:'群内显示名'}]});
    ev.emit('group-participants.update',{});
   },100);
  }
  return {tag:'iq',attrs:{type:'result'},content:[{tag:'groups',content:queries===1?[reply('123450','同名群'),reply('123451','同名群')]:[reply('123450','新名称'),reply('123452','新增群')]}]};
 }};
};
globalThis.mockDirectorySocket=socket;
registerHooks({resolve(spec,ctx,next){
 if(spec==='baileys' && ctx.parentURL?.endsWith('/service.mjs'))return {url:'data:text/javascript,export const proto={};export default globalThis.mockDirectorySocket',shortCircuit:true};
 if(spec==='./session-vault.mjs' && ctx.parentURL?.endsWith('/service.mjs'))return {url:'data:text/javascript,export const openSessionVault=()=>({auth:{},updateCreds(){}})',shortCircuit:true};
 return next(spec,ctx);
}});`);
const stage=resolve(process.argv[2], 'resources/app');
const token=randomUUID(), port=Number(process.env.ZHIKE_TEST_PORT || 29174);
const child=spawn(join(stage,'node.exe'),['--import',pathToFileURL(mock).href,join(stage,'server.mjs')],{env:{...process.env,ZHIKE_PORT:String(port),ZHIKE_DATA_DIR:dir,ZHIKE_API_TOKEN:token},stdio:['ignore','ignore','ignore','ipc']});
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function api(path,body,expected=200){const r=await fetch('http://127.0.0.1:'+port+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json','x-zhike-api-token':token},body:body?JSON.stringify(body):undefined});const x=await r.json(); assert.equal(r.status,expected,JSON.stringify(x));return x;}
try {
 for(let i=0;i<60;i++){try{await api('/api/ws/accounts');break}catch(e){if(i===59)throw e;await delay(150)}}
 await api('/api/ws/accounts',{id:'qa-groups',purpose:'group-monitor'},201);
 const path='/api/ws/linked-directory?accountId=qa-groups';
 await api('/api/ws/linked-directory?accountId=default',undefined,403);
 await api(path,{accountId:'qa-groups',action:'start',phone:'15550000001'});
 let groups=[];
 for(let i=0;i<40;i++){await delay(200);groups=(await api('/api/ws/accounts/qa-groups/groups')).groups;if(groups.length===3)break}
 assert.equal(groups.length,3);assert(groups.every(x=>x.identityStatus==='verified'));assert(groups.some(x=>x.verifiedName==='新名称'));assert.equal((await api(path)).count,2);
 const packets=(await api(path)).packets; assert.equal(packets.requests,2); assert.equal(packets.replies,2); assert.equal(packets.latest.phase,'decoded'); assert.equal(packets.latest.groups,2);
 const memberRequest={accountId:'qa-groups',action:'members',groupJid:'123450@g.us'};
 const channelResult=await fetch('http://127.0.0.1:'+port+'/api/ws/accounts/qa-groups/groups/123450%40g.us/channel',{method:'PATCH',headers:{'Content-Type':'application/json','x-zhike-api-token':token},body:JSON.stringify({accountId:'qa-groups',channel:'测试渠道'})});
 assert.equal(channelResult.status,200);
 await api(path,memberRequest,403);
 await api('/api/ws/group-monitors/profiles?accountId=qa-groups',{accountId:'qa-groups',enableVerifiedGroups:[memberRequest.groupJid]});
 let snapshot;
 for(let i=0;i<35;i++){
  snapshot=await api(path,{...memberRequest,action:'memberSnapshot'});
  if(snapshot.at)break;
  await delay(120);
 }
 assert.ok(snapshot.at);
 assert.equal(snapshot.diagnostics.mappedPairs,1);
 assert.equal(snapshot.members[0].role,'superadmin');
 assert.equal(snapshot.filing.created,1);
 assert.notEqual((await api('/api/state')).customers[0].name,'测试显示名');
 let replay;
 for(let i=0;i<40;i++){
  replay=await api(path,{...memberRequest,action:'memberSnapshot'});
  if(replay.at && replay.at!==snapshot.at)break;
  await delay(120);
 }
 const targets=async()=>(await api('/api/ws/group-monitors/profiles?accountId=qa-groups')).profiles.flatMap(p=>p.targets);
 const targetReceipt=async()=>(await targets()).find(t=>t.groupJid===memberRequest.groupJid).memberReceiptAt;
 assert.equal(await targetReceipt(),replay.at);
 assert.equal(replay.filing.created,0);
 assert.equal(replay.filing.known,1);
 const state=await api('/api/state');
 assert.equal(state.customers.length,1);
 assert.equal(state.customers[0].rawPhone,'+919000000002');
 assert.equal(state.customers[0].phone,'9000000002');
 assert.equal(state.customers[0].channel,'测试渠道');
 const groupsAfterRefresh=(await api('/api/ws/accounts/qa-groups/groups')).groups;
 assert.equal(groupsAfterRefresh.find(g=>g.groupJid===memberRequest.groupJid).data.crmChannel,'测试渠道');
 assert.ok(groupsAfterRefresh.filter(g=>g.groupJid!==memberRequest.groupJid).every(g=>!g.data.crmChannel));
 assert.match(state.customers[0].wsAvatar,/^data:image\/jpeg;base64,/);
 const photoPath='/api/customer-avatar?id='+encodeURIComponent(state.customers[0].id);
 assert.equal((await api(photoPath)).image,'data:image/jpeg;base64,'+Buffer.from([255,216,255,1,255,217]).toString('base64'));
 assert.equal((await api('/api/customer-avatar?id=missing')).image,'');
 assert.equal(state.customers[0].name,'测试显示名');
 const cleared=await fetch('http://127.0.0.1:'+port+'/api/state',{method:'PUT',
  headers:{'Content-Type':'application/json','x-zhike-api-token':token,'x-state-version':String(state.version)},
  body:JSON.stringify({...state,customers:[]})});
 assert.equal(cleared.status,200);
 assert.equal((await api(photoPath)).image,'');
 assert.equal((await api('/api/state')).customers.length,0);
 let priorAt=replay.at;
 for(const expectedCreated of [1,0]){
  let current;
  for(let i=0;i<60;i++){
   current=await api(path,{...memberRequest,action:'memberSnapshot'});
   if(current.at && current.at!==priorAt)break;
   await delay(100);
  }
  assert.notEqual(current.at,priorAt);
  assert.equal(current.filing.created,expectedCreated);
  const center=await api('/api/state');
  assert.equal(center.customers.length,1);
  assert.equal(center.customers[0].name,'测试显示名');
  assert.equal(center.customers[0].groupMemberships[0].groupJid,memberRequest.groupJid);
  priorAt=current.at;
 }
 assert.deepEqual(await api(path,memberRequest),{diagnostics:{rawRows:4,mappedPairs:1,collapsedPairs:1,ownerProvided:true,ownerMatches:1,explicitSuperadmins:0},members:[
  {id:'919000000002@s.whatsapp.net',role:'superadmin',name:'测试显示名'}, {id:'922@lid',role:'member'}
 ],unrecognized:1});
 const manual=await api('/api/state');
 manual.customers[0].name='手工姓名';
 const saved=await fetch('http://127.0.0.1:'+port+'/api/state',{method:'PUT',headers:{
  'Content-Type':'application/json','x-zhike-api-token':token,'x-state-version':String(manual.version)},body:JSON.stringify(manual)});
 assert.equal(saved.status,200);
 writeFileSync(join(dir,'emit-name'),'');
 let named;
 for(let i=0;i<60;i++){
  named=await api(path,{...memberRequest,action:'memberSnapshot'});
  if(named.members?.some(row=>row.name==='群内显示名'))break;
  await delay(100);
 }
 assert.ok(named.members.some(row=>row.id==='922@lid' && row.name==='群内显示名'));
 assert.equal((await api('/api/state')).customers[0].name,'手工姓名');
 const signal=async name=>{
   const done=new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('fixture timed out: '+name)),4000);
     child.once('message',value=>{clearTimeout(timer);assert.equal(value,name);resolve();});});
   writeFileSync(join(dir,'fixture-'+name),'');await done;
 };
 const reading=(action,messageId='FIXTURE-OWN')=>api(path,{...memberRequest,action,messageId});
 await signal('own');
 assert.deepEqual((await reading('readingList')).own.map(x=>x.id).sort(),['FIXTURE-B','FIXTURE-OWN']);
 await api(path,{...memberRequest,action:'readingStart',messageId:'OTHER'},409);
 assert.ok((await reading('readingStart')).tasks[0].active);
 const profile='/api/customers/group-reading?customerId='+encodeURIComponent(manual.customers[0].id);
 await signal('delivered');assert.equal((await api(profile)).count,0);
 await signal('read');await signal('duplicate');
 const readers=(await reading('readingReport')).readers;
 assert.deepEqual(readers.map(x=>x.customerId),[manual.customers[0].id]);
 const summary=await api(profile);
 assert.equal(summary.count,1);assert.equal(summary.latest[0].messageId,'FIXTURE-OWN');
 assert.equal(readers[0].phone,'+919000000002');
 const anotherDay='2001-01-02';
 assert.equal((await api(profile+'&day='+anotherDay)).count,0);
 assert.deepEqual((await api(path,{...memberRequest,action:'readingReport',messageId:'FIXTURE-OWN',day:anotherDay})).readers,[]);
 assert.equal((await api(profile+'&day='+summary.day)).count,1);
 await api(path,{...memberRequest,action:'readingReport',day:'2026-02-31'},400);
 assert.ok((await reading('readingGroups')).groups.some(g=>g.id===memberRequest.groupJid));
 assert.equal((await reading('readingStop')).tasks[0].active,0);
 assert.equal((await api(profile)).count,1);
 await reading('readingStart','FIXTURE-B');
 await api('/api/ws/group-exclusions',{entries:[{phone:'919000000002',name:'合成白名单'}]});
 assert.deepEqual((await reading('readingReport')).readers,[]);
 assert.equal((await api(profile)).count,0);
 await signal('blocked');
 const excludedResponse=await fetch('http://127.0.0.1:'+port+'/api/ws/group-exclusions/9000000002',{method:'DELETE',headers:{'x-zhike-api-token':token}});
 assert.equal(excludedResponse.status,200);
 assert.deepEqual((await reading('readingReport','FIXTURE-B')).readers,[]);
 assert.equal((await api(profile)).count,1);
 console.log('PASS dedicated contact exclusions suppress new read storage and hide historical readers, counts and customer summary.');
 const vipPhone='12025550111',vipRoute='/api/vip/group-chat';
 await api(vipRoute,{action:'add',phone:'+'+vipPhone});
 await api(vipRoute+'?phone='+vipPhone,{action:'select',phone:vipPhone,jid:memberRequest.groupJid,selected:true});
 assert.ok(!(await reading('readingGroups')).groups.some(g=>g.id===memberRequest.groupJid));
 await api(path,{...memberRequest,action:'readingReport',messageId:'FIXTURE-OWN'},403);
 assert.equal((await api(profile)).count,0);
 console.log('PASS daily phone list and customer rollup, history preserved across dates, VIP excluded from group selection, direct access and CRM.');
 console.log('PASS selected own group message, delivered stays unknown, confirmed reader linked to CRM, duplicate and pause preserve one read.');
 await api(path,{...memberRequest,groupJid:'123451@g.us'},403);
 assert.equal((await api(path,{accountId:'qa-groups',action:'pause'})).active,false);
 assert.equal(await targetReceipt(),'');
 console.log('PASS packaged sidecar: two dynamic replies, same-name JIDs, rename, missing group retained, verified indexes, ordinary-account isolation and pause');
}finally{child.kill();}
