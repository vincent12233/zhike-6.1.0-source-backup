const test = require('node:test');
const assert = require('node:assert/strict');
const { createWsCaptureSidecar } = require('./helpers/ws-capture-sidecar-fixture.cjs');
const { renderWsWorkbenchFixture } = require('./helpers/ws-workbench-render-fixture.cjs');

test('each login page has a separately labelled removal button', () => {
  const accounts = [{ id: 'default', displayName: '默认账号' }, { id: 'qa-second', displayName: '普通 WS 2' }];
  const html = renderWsWorkbenchFixture({ view: 'accounts', accounts });
  for (const { id, displayName } of accounts) {
    assert.ok(html.includes('data-ws-action="remove-login-page" data-account-id="' + id
      + '" aria-label="删除 ' + displayName + ' 的登录页"'));
  }
});

test('removing login pages preserves account records and persists across restart', async t => {
  const sidecar = await createWsCaptureSidecar();
  t.after(() => sidecar.close());
  const route = '/api/ws/accounts';
  const create = id => sidecar.request(route, { method: 'POST', body: { id, displayName: id } });
  const remove = id => sidecar.request(route + '/' + id, {
    method: 'PATCH', body: { enabled: false, status: '未连接' },
  });
  async function visibleIds() {
    const result = await sidecar.request(route);
    assert.equal(result.status, 200);
    return result.body.accounts.filter(account => account.enabled).map(account => account.id);
  }
  assert.equal((await create('qa-second')).status, 201);
  assert.equal((await remove('qa-second')).body.account.enabled, false);
  assert.deepEqual(await visibleIds(), ['default']);
  assert.equal((await remove('default')).body.account.enabled, false);
  await sidecar.restart();
  assert.deepEqual(await visibleIds(), []);
  assert.equal((await sidecar.request(route)).body.accounts.length, 2);
  assert.equal((await create('qa-new')).status, 201);
  assert.deepEqual(await visibleIds(), ['qa-new']);
});
