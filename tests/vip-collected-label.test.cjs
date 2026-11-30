const test=require('node:test');
const assert=require('node:assert/strict');
const {applyVipRoster,upgradeSavedVipNumber}=require('../resources/app/modules/vip-member-crm.cjs');
const {openVipStore}=require('../resources/app/modules/vip-group-chat-store.cjs');
const account='12025550100', jid='111@g.us', second='222@g.us';
const title='  策略 07 · A&B  ', now='2026-01-01T00:00:00Z';
const members=[{id:'12025550101@s.whatsapp.net'},{id:'12025550102@s.whatsapp.net'}];
function collect(state,jid,title){return applyVipRoster(state,{account,jid,title,members,now},()=>false);}
test('blank titles wait for discovery, shared titles preserve member identity and primary group on replay and rename',()=>{
  const state={customers:[],settings:{}};
  assert.equal(collect(state,jid,'   ').receipt.pending,2);
  assert.equal(state.customers.length,0);
  collect(state,jid,title);
  assert.equal(new Set(state.customers.map(c=>c.id)).size,2);
  assert.deepEqual(state.customers.map(c=>c.vipNumber),[title,title]);
  assert.equal(collect(state,jid,title).changed.length,0);
  collect(state,second,title);
  collect(state,second,'other');
  assert.ok(state.customers.every(c=>c.vipGroupSources.length===2 && c.vipNumber===title));
  collect(state,jid,'renamed');
  assert.deepEqual(state.customers.map(c=>c.vipNumber),['renamed','renamed']);
  delete state.customers[0].vipNumber;
  state.customers[1].vipNumber='custom';
  collect(state,jid,'renamed again');
  assert.deepEqual(state.customers.map(c=>c.vipNumber),[undefined,'custom']);
});
test('legacy changes require recorded membership, preserve locked, manual, removed and deleted values',()=>{
  const original={vipNumber:'VIP-000009',vipGroupSources:[{account,jid,title}]};
  for(const override of [{deleted:true},{manualLockedFields:['vipNumber']},{vipNumberOrigin:'manual'},{vipNumber:''},{vipNumber:'manual'},{vipGroupSources:[]},{vipGroupSources:[{account,jid:'invalid',title}]}]){
    assert.equal(upgradeSavedVipNumber({...original,...override}),false);
  }
  assert.equal(upgradeSavedVipNumber(original),true);
  assert.equal(original.legacyVipNumber,'VIP-000009');
  assert.equal(original.vipNumber,title);
  assert.equal(upgradeSavedVipNumber(original),false);
});
test('blank observations preserve last collected title only for the same selected group and account',()=>{
  const store=openVipStore(':memory:');
  try{
    store.ensure(account);store.select(account,jid,true);store.discover(account,jid,title);store.discover(account,jid,' ');
    assert.equal(store.selectedTitle(account,jid),title);
    assert.equal(store.selectedTitle('12025550103',jid),'');
    assert.equal(store.selectedTitle(account,second),'');
    store.select(account,jid,false);assert.equal(store.selectedTitle(account,jid),'');
  }finally{store.close();}
});
test('customer UI preserves the full group name and treats only duplicate manual codes as conflicts',()=>{
  const fs=require('node:fs'), vm=require('node:vm');
  const code=fs.readFileSync(require.resolve('../resources/app/app.js'),'utf8');
  const longTitle='  '+title.repeat(6)+'  ';
  const rows=[1,2].map(id=>({id,vipNumber:longTitle,vipGroupSources:[{account,jid,title:longTitle}]}));
  rows.push({id:3,vipNumber:'manual'},{id:4,vipNumber:'manual'});
  const context={state:{customers:rows},activeCustomers:()=>rows,qualityScanCache:{},phoneForQuality:()=>''};
  for(const name of ['normalizeVipFields','vipKey','qualityScan']){
    vm.runInNewContext(code.split('\n').find(line=>line.trimStart().startsWith('function '+name+'(')),context);
  }
  context.normalizeVipFields();
  assert.equal(rows[0].vipNumber,longTitle);
  assert.deepEqual(Array.from(context.qualityScan().vipDuplicates,c=>c.id),[3,4]);
});
