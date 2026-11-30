'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const source = fs.readFileSync(path.join(__dirname,'../resources/app/app.js'),'utf8');
const section = (start,end) => source.slice(source.indexOf(start),source.indexOf(end,source.indexOf(start)));

test('group refresh coalesces requests, retains the last good snapshot and retries',async()=>{
  const previous={groups:[],customers:[],trackedCustomerIds:[],recentEvents:[]};
  const status={}, button={};
  let resolve,requests=0;
  const ctx={state:{view:'groups',wsGroupMembershipSummary:previous},today:'2026-01-01',
    window:{__LOCAL_DB__:true},URLSearchParams,AbortSignal,console:{warn(){}},render(){},
    document:{querySelector:sel=>sel.includes('status')?status:button},
    fetch:()=>{requests++;return new Promise(r=>{resolve=r;});}};
  vm.runInNewContext(section('  let groupMembershipEventSyncAt','  function groupMembershipEventRows'),ctx);
  const one=ctx.refreshGroupMembershipEvents(true),two=ctx.refreshGroupMembershipEvents(true);
  assert.equal(requests,1);assert.equal(button.disabled,true);
  resolve({ok:true,json:async()=>({groups:[]})});
  await Promise.all([one,two]);
  assert.equal(ctx.state.wsGroupMembershipSummary,previous);
  assert.equal(button.disabled,false);assert.match(status.textContent,/刷新失败/);
  const retry=ctx.refreshGroupMembershipEvents(true);
  resolve({ok:true,json:async()=>previous});await retry;
  assert.equal(requests,2);assert.match(status.textContent,/更新于/);
});
