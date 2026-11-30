'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const app = fs.readFileSync(path.join(__dirname, '../resources/app/app.js'), 'utf8');
const writer = app.slice(app.indexOf('  async function enqueueStateWrite('), app.indexOf('  async function flushStateWrites('));
const status = app.slice(app.indexOf('  function markSyncVersion('), app.indexOf('  function mergeListByIdentity('));
assert.ok(writer.trimEnd().endsWith('}') && status.includes('function markSyncVersion'));
const ok = version => ({ok:true,status:200,json:async()=>({version})});
function fixture(fetch) {
  const badge = {}, retry = {setAttribute(){}};
  const ctx = {
    fetch, window:{__LOCAL_DB__:true}, $:id=>id==='#syncStatus'?badge:retry,
    initialBackendReadPending:false, writeConflict:null, dbWriteFailure:null, pendingStateData:null,
    queuedWriteCount:0, localDataRevision:0, syncReadFailure:null, stateVersion:'1', lastCommittedState:null,
    dbWritePromise:Promise.resolve(), dbWriteWarned:false, toast(){},
    cloneStateData:structuredClone, stateWriteBody:data=>({headers:{},body:JSON.stringify(data)})
  };
  vm.runInNewContext(status+writer, ctx);
  return {ctx,badge,retry};
}
(async()=>{
  let finish;
  let count = 0;
  const {ctx,badge,retry} = fixture(async()=>{
    if (++count===1) return new Promise(resolve=>{finish=resolve;});
    return ok('3');
  });
  const first=ctx.enqueueStateWrite({value:'first'});
  assert.equal(badge.textContent,'正在保存…');
  await new Promise(setImmediate);
  ctx.localDataRevision++;
  const second=ctx.enqueueStateWrite({value:'latest'});
  finish(ok(null)); // First request has no usable acknowledgement.
  await Promise.all([first,second]);
  assert.equal(ctx.pendingStateData,null,'an older failed write cannot be retried over a newer success');
  assert.equal(ctx.stateVersion,'3');
  assert.equal(ctx.lastCommittedState.value,'latest');
  assert.equal(badge.textContent,'已保存到本机');
  assert.equal(retry.disabled,true);
  ctx.fetch=async()=>ok(null);
  const draft={value:'unsaved'};
  await ctx.enqueueStateWrite(draft);
  assert.equal(ctx.lastCommittedState.value,'latest');
  assert.equal(ctx.pendingStateData,draft);
  assert.equal(badge.textContent,'保存异常');
  assert.equal(retry.disabled,false);
  ctx.pendingStateData=null;
  ctx.fetch=async()=>ok('4');
  await ctx.enqueueStateWrite(draft);
  assert.equal(ctx.lastCommittedState.value,'unsaved');
  assert.equal(badge.textContent,'已保存到本机');
  let reply;
  const conflict=fixture(async(_url,opts)=>{
    if(opts.method==='PUT') return {status:409};
    return new Promise(resolve=>{reply=resolve;});
  });
  conflict.ctx.mergeConcurrentState=()=>({merged:{},conflicts:[]});
  const original=conflict.ctx.enqueueStateWrite({value:'a'});
  await new Promise(setImmediate);
  conflict.ctx.localDataRevision++;
  const newer=conflict.ctx.enqueueStateWrite({value:'b'});
  reply(ok('shared'));
  await Promise.all([original,newer]);
  assert.ok(conflict.ctx.writeConflict,'keep the conflict for explicit recovery while newer edits exist');
  assert.equal(conflict.ctx.lastCommittedState,null);
  assert.equal(conflict.badge.textContent,'数据冲突');
  console.log('Save queue: pending, rejected acknowledgement, superseded retry and recovery passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
