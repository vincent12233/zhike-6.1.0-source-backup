'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { renderWsWorkbenchFixture } = require('./helpers/ws-workbench-render-fixture.cjs');

function setup(ids, fetch) {
  const controls = {};
  renderWsWorkbenchFixture({
    view: 'collection', collectionPanel: 'results', activeAccountId: 'front',
    accounts: [...ids.map(id => ({id, displayName:id, purpose:'ordinary'})),
      {id:'dedicated', purpose:'group-monitor'}, {id:'disabled', purpose:'ordinary', enabled:false}],
    controls, fetch
  });
  return controls;
}
const ok = data => ({ok:true, json:async () => data});

test('empty, single and multiple ordinary accounts have explicit operating scopes', () => {
  const empty = setup([]);
  assert.equal(empty.resultContext('tools'), null);
  assert.match(empty.html(), /暂无普通 WS 账号/);
  const single = setup(['only']);
  assert.equal(single.resultContext('tasks').accountId, 'only');
  assert.equal(single.resultContext('tools').accountId, 'only');
  const ui = setup(['first','second']);
  assert.equal(ui.resultContext('tasks'), null);
  assert.equal(ui.resultContext('tools'), null);
  ui.selectResultAccount('tools','second');
  ui.selectResultAccount('tasks','first');
  assert.equal(ui.resultContext('tools').accountId, 'second');
  assert.equal(ui.resultContext('tasks').accountId, 'first');
  assert.match(ui.html(), /data-binding-account="second"/);
  assert.equal(ui.state.activeAccountId, 'front');
  for (const id of ['dedicated','disabled']) {
    ui.selectResultAccount('tasks',id);
    assert.equal(ui.resultContext('tasks').accountId,'first');
  }
});

test('diagnostic requests use the chosen account and discard late replies after switching away and back', async () => {
  const calls = [];
  let release;
  const ui = setup(['first','second'], async path => {
    const url = new URL(path,'http://localhost');
    const id = url.searchParams.get('accountId');
    calls.push([url.pathname,id]);
    if (url.pathname.endsWith('/audit')) return ok({accountId:id, rows:[], page:1, pageCount:1});
    if (url.pathname.endsWith('/collection-runs') && id === 'second') return new Promise(resolve => {release = () => resolve(ok({run:null}));});
    return ok({run:null});
  });
  ui.selectResultAccount('tasks','second');
  const pending = ui.handleAction('result-task-refresh');
  ui.selectResultAccount('tasks','first');
  await ui.handleAction('result-task-refresh');
  assert.ok(ui.wsWorkspacePageState('collection','first').taskData);
  ui.selectResultAccount('tasks','second');
  release();
  await pending;
  assert.equal(ui.wsWorkspacePageState('collection','second').taskData, undefined);
  assert.deepEqual(calls.map(c => c[1]), ['second','second','first','first']);
  assert.equal(ui.state.activeAccountId,'front');
});

test('device status reads belong to the tools account even when diagnostics selects a different account', async () => {
  const paths = [];
  const ui = setup(['first','second'], async path => { paths.push(path); return ok({active:false}); });
  ui.selectResultAccount('tasks','first');
  ui.selectResultAccount('tools','second');
  await ui.handleAction('ordinary-history-status');
  assert.match(paths[0], /ordinary-history.*accountId=second/);
  assert.equal(ui.wsWorkspacePageState('collection','second').ordinaryLink.accountId,'second');
  assert.equal(ui.wsWorkspacePageState('collection','first').ordinaryLink,undefined);
});
