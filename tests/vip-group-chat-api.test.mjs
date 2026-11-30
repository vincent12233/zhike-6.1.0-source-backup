import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {once} from 'node:events';
import {pathToFileURL} from 'node:url';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

test('VIP setup uses its own durable accounts and group selections via the authenticated sidecar',async t=>{
  const data=mkdtempSync(join(tmpdir(),'vip-chat-api-')), token=randomUUID();
  const port=24000+(process.pid%18000), url='http://127.0.0.1:'+port;
  const app=resolve(process.env.VIP_TEST_APP || 'resources/app');
  const phone='12025550101', jid='12345@g.us';
  const fixture=join(data,'fixture.mjs');
  const recognition=pathToFileURL(resolve('scripts/baileys-history-qa/dedicated-groups.mjs')).href;
  writeFileSync(fixture,`import {registerHooks} from 'node:module';
    import {EventEmitter} from 'node:events';
    globalThis.vipSocket=()=>{
      const ev=new EventEmitter();
      setTimeout(()=>ev.emit('connection.update',{connection:'open'}),10);
      return {ev,user:{id:'12025550101@s.whatsapp.net'},end(){},groupMetadata:async id=>({
        id,subject:id==='12345@g.us'?'策略 07 · 测试':'第二组 08',participants:[
          {id:'12025550101@s.whatsapp.net'}, {id:'12025550102@s.whatsapp.net',name:'Keep existing name'},
          {id:'12025550103@s.whatsapp.net'}, {id:'10@lid',phoneNumber:'919000000001@s.whatsapp.net',name:'New member'},
          {id:'919000000001@s.whatsapp.net',lid:'10@lid'}, {id:'11@lid'}]})};
    };
    const modules={baileys:'export default globalThis.vipSocket',pino:'export default ()=>({})',
      qrcode:'export default {}','./session-vault.mjs':'export const openSessionVault=()=>({auth:{creds:{}}})'};
    registerHooks({resolve(name,context,next){
      if(context.parentURL?.endsWith('/vip-chat.mjs')){
        if(name==='./dedicated-groups.mjs')return {url:${JSON.stringify(recognition)},shortCircuit:true};
        if(Object.hasOwn(modules,name))return {url:'data:text/javascript,'+encodeURIComponent(modules[name]),shortCircuit:true};
      }
      return next(name,context);
    }});`);
  let child,exit;
  function start(){
    child=spawn(process.execPath,['--import',pathToFileURL(fixture).href,join(app,'server.mjs')],{windowsHide:true,stdio:'ignore',env:{...process.env,
      ZHIKE_API_TOKEN:token,ZHIKE_SHUTDOWN_TOKEN:token,ZHIKE_DATA_DIR:data,ZHIKE_PORT:String(port)}});
    exit=once(child,'exit');
  }
  async function call(path,body,headers={}){
    const r=await fetch(url+path,{headers:{'x-zhike-api-token':token,'content-type':'application/json',...headers},
      method:body?'POST':'GET',body:body?JSON.stringify(body):undefined});
    assert.equal(r.status,200);
    return r.json();
  }
  async function ready(){
    for(let i=0;i<120;i++){try{await call('/api/health');return;}catch(error){if(i===119 || child.exitCode!==null) throw error; await delay(100);}}
  }
  async function stop(){
    await fetch(url+'/api/shutdown',{method:'POST',headers:{'x-zhike-api-token':token,'x-zhike-shutdown-token':token}});
    await exit;child=null;
  }
  t.after(async()=>{if(child && child.exitCode===null){child.kill();await exit;}rmSync(data,{recursive:true,force:true});});
  start();await ready();
  const api='/api/vip/group-chat', scope=api+'?phone='+phone;
  const existing=(await call('/api/ws/accounts')).accounts;
  assert.deepEqual((await call(api)).accounts,[]);
  await call(api,{action:'add',phone:'+'+phone});
  await call(scope,{action:'select',phone,jid,selected:true});
  await stop();start();await ready();
  const restored=await call(scope);
  assert.equal(restored.status.active,false);
  assert.deepEqual(restored.accounts,[phone]);
  assert.deepEqual(restored.groups,[{jid,title:'',selected:1,total:0}]);
  assert.deepEqual((await call('/api/ws/accounts')).accounts.map(a=>a.id),existing.map(a=>a.id));
  const before=await call('/api/state');
  await call('/api/state',{...before,settings:{...before.settings,optionListsVersion:2,
    optionLists:{phases:['初次联系'],statuses:['已加入'],assistants:['待分配']},
    optionRenames:{statuses:{'已进群':'已加入'},assistants:{'未分配':'待分配'}}},customers:[
    {id:'manual',phone:'12025550102',name:'Original',vipNumber:'CUSTOM-VIP'},
    {id:'existing',phone:'12025550103',name:'Matched'},
  ]},{'x-state-version':before.version});
  await call(scope,{action:'start',phone});
  async function waitRoster(group) {
    for(let i=0;i<100;i++){
      const sync=(await call(scope)).status.memberSync?.[group];
      if(sync){assert.ok(!sync.error,sync.error);return sync;}
      await delay(40);
    }
    assert.fail('No VIP roster receipt');
  }
  const first=await waitRoster(jid);
  assert.deepEqual([first.created,first.linked,first.existing,first.pending,first.skipped],[1,1,1,1,1]);
  const customers=(await call('/api/state')).customers;
  assert.equal(customers.length,3);
  assert.equal(customers.find(c=>c.id==='manual').vipNumber,'CUSTOM-VIP');
  assert.equal(customers.find(c=>c.id==='manual').name,'Original');
  assert.equal(customers.find(c=>c.phone==='9000000001').rawPhone,'+919000000001');
  const created=customers.find(c=>c.phone==='9000000001');
  assert.ok(!created.group || created.group==='—','VIP roster must not assign an ordinary CRM group');
  assert.ok((await call('/api/ws/group-membership-summary')).excludedVipGroups.includes(jid));
  assert.deepEqual([created.phase,created.status,created.assistant],['初次联系','已加入','待分配']);
  assert.equal(created.vipNumber,'策略 07 · 测试');
  assert.equal(customers.find(c=>c.id==='existing').vipNumber,created.vipNumber);
  assert.equal((await call(scope)).groups.find(g=>g.jid===jid).title,created.vipNumber);
  const secondGroup='56789@g.us';
  await call(scope,{action:'select',phone,jid:secondGroup,selected:true});
  const second=await waitRoster(secondGroup);
  assert.equal(second.created,0);assert.equal(second.existing,3);
  const replay=(await call('/api/state')).customers;
  assert.deepEqual(replay.map(c=>c.vipNumber),customers.map(c=>c.vipNumber));
  assert.ok(replay.every(c=>c.vipGroupSources.length===2 && c.vipGroupSources[1].title==='第二组 08'));
  const saved=await call('/api/state');
  const legacy=saved.customers.find(c=>c.id==='existing');
  delete legacy.vipNumberSource;legacy.vipNumber='VIP-000099';
  await call('/api/state',saved,{'x-state-version':saved.version});
  await stop();start();await ready();
  const restoredCustomer=(await call('/api/state')).customers.find(c=>c.id==='existing');
  assert.equal(restoredCustomer.vipNumber,created.vipNumber);
  assert.equal(restoredCustomer.legacyVipNumber,'VIP-000099');
  assert.deepEqual((await call('/api/ws/accounts')).accounts.map(a=>a.id),existing.map(a=>a.id));
  const html=await (await fetch(url+'/')).text();
  assert.match(html,/modules\/vip-group-chat-ui\.js/);
  await stop();
});
