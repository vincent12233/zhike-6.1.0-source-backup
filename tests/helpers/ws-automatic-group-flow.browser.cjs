'use strict';

const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { createWsCaptureSidecar } = require('./ws-capture-sidecar-fixture.cjs');

async function collectorFor(browser, adapter, accountId, peer, name) {
  const page = await browser.newPage({ serviceWorkers:'block' });
  await page.route('**/*', route => route.abort());
  await page.setContent(`<aside id="side" style="width:420px"><input type="search" role="searchbox" placeholder="Search or start a new chat">
    <div><button id="all-filter" data-tab="3" aria-selected="true">All</button><button data-tab="3" aria-selected="false">Unread</button>
    <button id="pill-label-filter-2" data-tab="3" aria-selected="false">Groups</button></div>
    <div id="pane-side"><div role="row" data-chat-type="direct">Private row</div></div></aside>`);
  await page.evaluate(({ accountId, peer, name }) => {
    window.__zhikeWsCollectorPurpose = 'group-monitor';
    window.__zhikeWsCollectorRole = 'background';
    window.__zhikeWsCaptureSession = 'authenticated-session-' + accountId;
    window.packets = [];
    window.chrome.webview = { postMessage:raw => window.packets.push(JSON.parse(raw)) };
    const list = document.getElementById('pane-side');
    const all = document.getElementById('all-filter');
    const groups = document.getElementById('pill-label-filter-2');
    groups.onclick = () => {
      all.setAttribute('aria-selected', 'false');
      groups.setAttribute('aria-selected', 'true');
      document.querySelector('input').placeholder = 'Search group chats';
      list.innerHTML = '<div role="row"><div role="gridcell"><span data-testid="cell-frame-title"></span></div></div>';
      const row = list.firstElementChild;
      row.querySelector('span').textContent = name;
      row.firstElementChild.onclick = () => {
        row.setAttribute('aria-selected','true');
        document.getElementById('main')?.remove();
        const main = document.createElement('main');
        main.id = 'main';
        main.innerHTML = `<header><span data-testid="conversation-title"></span></header><div role="application" aria-label="消息列表">
          <div class="message-in" data-id="false_${peer}_FIRST_15555550011@lid">合成消息</div>
          <div class="message-out" data-id="true_${peer}_SECOND">合成消息</div></div>`;
        main.querySelector('span').textContent = name;
        document.body.append(main);
      };
    };
    all.onclick = () => {
      all.setAttribute('aria-selected','true');
      groups.setAttribute('aria-selected','false');
      document.querySelector('input').placeholder = 'Search or start a new chat';
      list.innerHTML = '<div role="row" data-chat-type="direct">Private row</div>';
    };
  }, { accountId, peer, name });
  await page.addScriptTag({ content:adapter.replace('{{encodedAccount}}', JSON.stringify(accountId)) });
  return page;
}

// The fixture substitutes the WinUI transport and authenticated login signal.
// Discovery, scoped DOM proofs, capture packets and the SQLite commit use production code.
module.exports = async function automaticGroupFlow(t, { repo, chromium, installSyntheticBridge }) {
  const service = await createWsCaptureSidecar({ customerQa:true });
  let browser;
  const releaseA = Promise.withResolvers();
  t.after(async () => { releaseA.resolve(); try { await browser?.close(); } finally { await service.close(); } });
  const api = async (route, body, native = false) => {
    const reply = await service.request(route, { method:body ? 'POST' : 'GET', body, native });
    assert.ok(reply.status >= 200 && reply.status < 300, route + ' ' + JSON.stringify(reply.body));
    return reply.body;
  };
  const ids = ['auto-test-a', 'auto-test-b'];
  const peers = ['1203555017021@g.us', '1203555017022@g.us'];
  const title = '同名合成测试群';
  const committed = ids.map(() => Promise.withResolvers());
  const directory = async id => (await api('/api/ws/accounts/' + id + '/groups')).groups;
  const host = await readFile(join(repo,'desktop/src/Zhike.Desktop/Views/LegacyUiHostPage.xaml.cs'), 'utf8');
  const adapter = host.match(/internal static string BuildWsCollectorScript\(string accountId\)[\s\S]*?return \$\$"""([\s\S]*?)""";/)[1];
  browser = await chromium.launch({ executablePath:process.env.ZHIKE_TEST_CHROMIUM || (process.platform === 'linux' ? '/usr/bin/chromium' : undefined),
    headless:true, args:['--disable-background-networking','--disable-component-update'] });
  const collectors = new Map();
  for (const [i,id] of ids.entries()) {
    await api('/api/ws/accounts',{id,displayName:id,purpose:'group-monitor'});
    assert.deepEqual(await directory(id), []);
    collectors.set(id, await collectorFor(browser,adapter,id,peers[i],title));
  }
  const context = await browser.newContext({ serviceWorkers:'block' });
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== service.origin) return route.abort();
    return url.pathname.startsWith('/api/') ? route.continue({ headers:{ ...route.request().headers(),'x-zhike-api-token':service.token } }) : route.continue();
  });
  await context.addInitScript(installSyntheticBridge, service.origin);
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const requests = [];
  const receipts = [];
  let heldAccount;
  await page.exposeFunction('runCollectorVerification', async input => {
    const {accountId, automatic, groupDiscoveryGeneration} = input;
    const i = ids.indexOf(accountId);
    try {
      assert.ok(i >= 0);
      assert.equal(automatic,true);
      assert.match(groupDiscoveryGeneration,/^\d+:\d+$/);
      assert.equal(input.modulePurpose,'group-monitor');
      requests.push(accountId);
      const collector = collectors.get(accountId);
      const token = randomUUID().replaceAll('-','');
      const handle = await collector.waitForFunction(token => {
        const response = window.__zhikeWsDiscoverGroupFilter(token,true);
        return response.switchPending ? false : response;
      }, token, { timeout:16000,polling:120 });
      const summary = await handle.jsonValue();
      await handle.dispose();
      const {scanId} = summary.groupDiscovery;
      assert.deepEqual(summary.groupConversations.map(row => row.groupJid),[peers[i]]);
      await collector.waitForFunction(id => window.packets.some(packet => packet.scanId === id && packet.chunkCount === 1),scanId);
      const packet = await collector.evaluate(id => window.packets.find(packet => packet.scanId === id),scanId);
      assert.equal(packet.accountId,accountId);
      assert.equal(packet.groupFilterToken,token);
      assert.deepEqual(packet.messages,[]);
      assert.equal(packet.groupEvents?.length || 0,0);
      const {authority} = await api('/api/ws/ingest/authority',{action:'acquire', accountId:packet.accountId, sessionId:packet.captureSessionId,
        kind:'group-catalog',modulePurpose:'group-monitor',conversationKey:''},true);
      const {scan} = await api('/api/ws/ingest/scan',{...authority,scanId},true);
      const body = {...scan,protocol:'zhike.ws.ingest.batch.v2',packetId:randomUUID(),chunkCount:packet.chunkCount,chunkIndex:packet.chunkIndex,
        final:true,connectorId:'desktop-webview2',scope:'background-collector',capturedAt:packet.capturedAt,messages:[],groupEvents:[],
        checkpoints:packet.conversations.map(row => ({accountId,conversationKey:row.conversationKey,conversationType:row.conversationType,
          displayName:row.displayName,adapterVersion:1,adapterId:row.adapterId,identityEvidence:row.identityEvidence,coverage:row.coverage || packet.coverage}))};
      const {receipt} = await api('/api/ws/ingest/batch',body,true);
      assert.equal(receipt.complete,true);
      await collector.evaluate(id => window.__zhikeWsAcknowledgeCatalog(id),scanId);
      receipts[i] = { authority, scanId:receipt.scanId };
      committed[i].resolve();
      if (accountId === heldAccount) await releaseA.promise;
      return {accountId,...summary};
    } catch (error) {
      committed[i]?.reject(error);
      throw error;
    }
  });
  await page.goto(service.origin + '/?synthetic-qa=customer');
  await page.evaluate(() => {
    const host = window.zhikeDesktop;
    const ws = host.ws.bind(host);
    const list = host.wsAccounts.bind(host);
    const withAuto = capability => ({...capability,automaticGroupIdentityVerification:capability.groupIdentityVerification === true});
    host.wsAccounts = async (...args) => {
      const result = await list(...args);
      return result.accounts ? {...result,accounts:result.accounts.map(account => ({...account,collectionCapability:withAuto(account.collectionCapability)}))} : result;
    };
    window.deliveredScans = [];
    host.ws = async (input, opts) => {
      if (input.action === 'verify-group-identities' && input.automatic) {
        const result = await window.runCollectorVerification(input);
        window.__syntheticNativeEmit('sync.updated', {accountId:result.accountId, modulePurpose:'group-monitor',
          captureKind:'group-catalog', complete:true, scanId:result.groupDiscovery.scanId});
        const status = await ws({...input,action:'status'});
        window.deliveredScans.push(result.accountId);
        return {...result,collectionCapability:withAuto(status.collectionCapability)};
      }
      const result = await ws(input,opts);
      return result.collectionCapability ? {...result,collectionCapability:withAuto(result.collectionCapability)} : result;
    };
    window.reportAuthenticatedCollector = async id => {
      const status = await ws({accountId:id,action:'resume-collector',modulePurpose:'group-monitor'});
      window.__syntheticNativeEmit('ws.status',{...status,accountId:id,background:true,collectorOnly:true,eventName:'background-tick',
        collectionCapability:withAuto(status.collectionCapability)});
    };
    window.userActions = [];
    document.addEventListener('click',event => {
      const button = event.target.closest('[data-ws-action]');
      if (button) window.userActions.push(button.dataset.wsAction);
    },true);
  });
  await page.locator('#mainNav').getByRole('button',{name:'专用 WS',exact:true}).click();
  const root = page.locator('.ws-workbench-page[data-ws-module="group-monitor"]');
  await page.waitForFunction(ids => ids.includes(document.querySelector('.ws-workbench-page[data-ws-module="group-monitor"]')?.dataset.wsAccountId),ids);
  heldAccount = await root.getAttribute('data-ws-account-id');
  const other = ids.find(id => id !== heldAccount);
  async function authenticate(id) {
    await page.evaluate(id => window.reportAuthenticatedCollector(id),id);
    const timeout = AbortSignal.timeout(18000);
    await Promise.race([committed[ids.indexOf(id)].promise,new Promise((_, reject) => timeout.addEventListener('abort',() => reject(new Error('No automatic group receipt for ' + id))))]);
  }
  await authenticate(heldAccount);
  await page.locator('.ws-workspace-nav').getByRole('button',{name:/^账号管理/}).click();
  await page.locator('[data-ws-action="switch-account"][data-account-id="'+other+'"]').first().click();
  await page.waitForFunction(id => document.querySelector('.ws-workbench-page[data-ws-module="group-monitor"]')?.dataset.wsAccountId === id,other);
  await page.locator('[data-ws-workspace-page="accounts"]').waitFor();
  await authenticate(other);
  await page.waitForFunction(id => window.deliveredScans.includes(id), other);
  releaseA.resolve();
  await page.waitForFunction(id => window.deliveredScans.includes(id), heldAccount);
  await page.locator('.ws-workspace-nav').getByRole('button',{name:/^群组管理/}).click();
  const currentJid = peers[ids.indexOf(other)];
  await page.locator(`[data-ws-group-select="${currentJid}"]`).waitFor();
  assert.deepEqual(await page.locator('[data-ws-group-select]').evaluateAll(rows => rows.map(row => row.dataset.wsGroupSelect)), [currentJid]);
  for (const [i,id] of ids.entries()) {
    assert.deepEqual((await directory(id)).map(row => [row.groupJid,row.verifiedName,row.identityStatus]),[[peers[i],title,'verified']]);
    assert.deepEqual((await api('/api/ws/group-monitors/profiles?accountId='+id)).profiles,[]);
  }
  const old = receipts[ids.indexOf(heldAccount)];
  await api('/api/ws/ingest/authority',{...old.authority,action:'acquire',sessionId:'replacement-test-session'},true);
  const late = await service.request('/api/ws/ingest/scan',{method:'POST',native:true,body:{...old.authority,scanId:'late-retired-producer'}});
  assert.equal(late.status,409);
  assert.equal(late.body.code,'WS_CAPTURE_STALE_AUTHORITY');
  assert.deepEqual(requests,[heldAccount,other]);
  assert.equal(await root.getAttribute('data-ws-account-id'),other);
  assert.deepEqual(await page.evaluate(() => window.userActions.filter(action => /discover|verify|enable|bind|save/.test(action))),[]);
  assert.deepEqual((await api('/api/state')).customers,[]);
};
