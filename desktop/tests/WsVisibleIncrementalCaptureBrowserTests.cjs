'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const repo = path.resolve(__dirname, '../..');
const host = fs.readFileSync(path.join(repo, 'desktop/src/Zhike.Desktop/Views/LegacyUiHostPage.xaml.cs'), 'utf8');
const source = host.match(/internal static string BuildWsVisibleCaptureScript\(string accountId\)[\s\S]*?return \$\$"""([\s\S]*?)""";/)?.[1];
assert.ok(source, 'exercise the actual host capture adapter');
const manifest = require.resolve('playwright/package.json', { paths:[path.join(repo, '.tools/browser'), repo] });
const { chromium } = require(path.dirname(manifest));
const peer = '12025550123@s.whatsapp.net';
const other = '12025550124@s.whatsapp.net';
let browser;
test.before(async () => { browser = await chromium.launch({ executablePath:process.env.ZHIKE_TEST_CHROMIUM || (process.platform === 'linux' ? '/usr/bin/chromium' : undefined), headless:true, args:['--disable-background-networking', '--disable-component-update'] }); });
test.after(() => browser?.close());
async function fixture(t, read = 'data-unread-count="0"') {
  const page = await browser.newPage({serviceWorkers:'block'});
  t.after(() => page.close());
  await page.route('**/*', route => route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><body></body>'}));
  await page.goto('https://web.whatsapp.com/');
  await page.evaluate(({peer,read}) => {
    document.body.innerHTML = `<aside id="pane-side"><div role="row" data-jid="${peer}" ${read}><span id="preview">Preview</span></div></aside>
      <main id="main" data-jid="${peer}"><header><span data-testid="chat-header-title">Current chat</span><span id="online">online</span></header>
      <section id="messages"><div class="message-in"><div data-testid="msg-container" data-id="false_${peer}_m1"><span class="selectable-text">Original text</span></div></div></section></main>`;
    window.events = [];
    window.chrome = {webview:{postMessage: value => window.events.push(JSON.parse(value))}};
    window.mutations = {clicks:0,scrolls:0,focuses:0};
    HTMLElement.prototype.click = () => { window.mutations.clicks++; };
    HTMLElement.prototype.focus = () => { window.mutations.focuses++; };
    Element.prototype.scrollIntoView = () => { window.mutations.scrolls++; };
  }, {peer,read});
  await page.addScriptTag({content:'window.capture = ' + source.replace('{{encodedAccount}}','"ordinary-test"')});
  const capture = (install=false, identityOnly=false, token='watch-1', budget=null) => page.evaluate(({peer,install,identityOnly,token,budget}) =>
    JSON.parse(window.capture(peer, false, identityOnly, true, token, install,budget)), {peer,install,identityOnly,token,budget});
  return {page,capture};
}

test('background inventory and opened panel agree on the peer encoded in a row-owned message key', async t => {
  const {page,capture} = await fixture(t);
  const collector = host.match(/internal static string BuildWsCollectorScript\(string accountId\)[\s\S]*?return \$\$"""([\s\S]*?)""";/)[1];
  await page.evaluate(peer => {
    const row = document.querySelector('[role="row"]');
    row.removeAttribute('data-jid');
    row.dataset.id = 'false_'+peer+'_0123456789ABCDEF';
    row.innerHTML = '<span dir="auto" title="Synthetic customer">Synthetic customer</span>';
    document.querySelector('#pane-side').insertAdjacentHTML('beforeend',
      '<div role="row" data-unread-count="0"><span dir="auto" title="+1 202 555 0111">+1 202 555 0111</span></div>');
    Object.assign(window,{__zhikeWsCollectorRole:'background',__zhikeWsCollectorPurpose:'ordinary',__zhikeWsCaptureSession:'synthetic-session'});
  },peer);
  await page.addScriptTag({content:collector.replace('{{encodedAccount}}','"ordinary-test"')});
  const tick = await page.evaluate(() => window.__zhikeWsBackgroundTick());
  assert.deepEqual(tick.webReadSnapshot.rows.map(row=>[row.conversationKey,row.webRow.state]),[[peer,'read']]);
  assert.equal(tick.titleOnlyCount,1);
  assert.equal((await capture(true)).supported,true);
  await page.evaluate(() => { document.querySelector('[role="row"]').dataset.unreadCount = '1'; });
  const unread = await page.evaluate(() => window.__zhikeWsBackgroundTick().webReadSnapshot.rows);
  assert.equal(unread[0].webRow.state,'unread');
  assert.equal((await capture(true)).supported,false);
  await page.evaluate(() => { document.querySelector('[role="row"]').dataset.unreadCount = '0'; });
  await page.evaluate(() => { document.querySelector('[role="row"]').dataset.jid = '12025550124@s.whatsapp.net'; });
  assert.equal((await capture(true)).supported,false);
});

test('a background visit opens the nested chat cell and reads the verified peer in the rendered pane', async t => {
  const operation = fs.readFileSync(path.join(repo, 'desktop/src/Zhike.Desktop/Views/LegacyUiHostPage.BackgroundRead.cs'), 'utf8')
    .match(/OrdinaryReadRowOperation = """\s*([\s\S]*?)\s*""";/)[1];
  const page = await browser.newPage({serviceWorkers:'block'});
  t.after(() => page.close());
  await page.route('**/*', route => route.fulfill({contentType:'text/html', body:'<body></body>'}));
  await page.goto('https://web.whatsapp.com/');
  await page.addScriptTag({content:'window.visit = '+operation});
  await page.addScriptTag({content:'window.capture = '+source.replace('{{encodedAccount}}','"synthetic-account"')});
  const result = await page.evaluate(peer => {
    Object.assign(window, {__zhikeWsCollectorRole:'background', __zhikeWsCollectorPurpose:'ordinary', __zhikeWsCaptureSession:'test'});
    document.body.innerHTML = '<div id="pane-side"><div role="row" data-unread-count="0"><div data-testid="cell-frame-container">Test chat</div></div></div>';
    const row = document.querySelector('[role="row"]');
    row.dataset.jid = peer;
    row.firstElementChild.onclick = () => {
      document.body.insertAdjacentHTML('beforeend','<main id="main"><header>Test chat</header><div class="message-in"><div data-testid="msg-container"><span class="selectable-text">Synthetic reply</span></div></div></main>');
      document.querySelector('main').dataset.jid = peer;
      document.querySelector('[data-testid="msg-container"]').dataset.id = 'false_'+peer+'_m1';
    };
    const clicked = window.visit(peer,'open','test');
    const packet = JSON.parse(window.capture(peer,false,false,true,'test',true));
    return {clicked, supported:packet.supported, body:packet.messages?.[0]?.body};
  },peer);
  assert.deepEqual(result,{clicked:true,supported:true,body:'Synthetic reply'});
});

test('only an adjacent outgoing bubble can supply question context for a plain inbound answer', async t => {
  const {page,capture} = await fixture(t);
  await page.evaluate(peer => {
    document.querySelector('#messages').innerHTML =
      '<div class="message-out"><div data-testid="msg-container" data-id="true_'+peer+'_q"><span class="selectable-text">投资多久？</span></div></div>'+
      '<div class="message-in"><div data-testid="msg-container" data-id="false_'+peer+'_a"><span class="selectable-text">3年</span></div></div>';
  },peer);
  const first = await capture(true);
  assert.equal(first.messages[1].previousQuestionExternalId,first.messages[0].externalMessageId);
  await page.evaluate(()=>document.querySelector('.message-out').insertAdjacentHTML('afterend','<div>未识别消息</div>'));
  assert.equal((await capture()).messages[1].previousQuestionExternalId,undefined);
});

test('authorized visible snapshots remain active through new messages, preview and typing updates', async t => {
  const {page,capture} = await fixture(t);
  let packet = await capture(true);
  assert.equal(packet.supported,true);
  assert.equal(packet.messages.length,1);
  await page.evaluate(peer => {
    document.querySelector('#messages').insertAdjacentHTML('beforeend', `<div class="message-in"><div data-testid="msg-container" data-id="false_${peer}_m2"><span class="selectable-text">New original</span></div></div>`);
    document.querySelector('#preview').textContent = 'New preview';
    document.querySelector('#online').textContent = 'typing…';
  }, peer);
  packet = await capture();
  assert.equal(packet.supported,true);
  assert.equal(packet.messages.length,2);
  assert.equal((await capture(false,true)).supported,true,'pending receipt identity probe uses the same read/ownership guard');
  assert.deepEqual(await page.evaluate(() => window.events),[]);
  assert.deepEqual(await page.evaluate(() => window.mutations),{clicks:0,scrolls:0,focuses:0});
});

test('read proof requires explicit platform zero or false and never infers it from absent badges', async t => {
  for (const evidence of ['', 'aria-selected="true"', 'data-unread-count=""', 'data-unread-count="1"', 'data-unread="true"', 'data-unread-count="0" data-unread="true"']) {
    const {capture} = await fixture(t,evidence);
    assert.equal((await capture(true)).supported,false,evidence);
  }
  const {page,capture} = await fixture(t,'data-unread="false"');
  assert.equal((await capture(true)).supported,true);
  await page.evaluate(() => document.querySelector('[role="row"]').insertAdjacentHTML('beforeend','<span data-testid="unread-count">1</span>'));
  assert.equal((await capture(false,true)).code,'WS_CAPTURE_UNREAD');
  assert.equal((await page.evaluate(() => window.events)).length,1);
});

test('identity and unread transitions invalidate even when restored within one mutation batch', async t => {
  for (const transition of ['header-peer','read-count','selected','remove-header','remove-row','remove-main','remove-ancestor','replace-title','unread-badge']) {
    const {page,capture} = await fixture(t);
    assert.equal((await capture(true)).supported,true);
    await page.evaluate(({peer,other,transition}) => {
      const main = document.querySelector('#main'), row = document.querySelector('[role="row"]');
      if (transition === 'header-peer') { main.setAttribute('data-jid',other); main.setAttribute('data-jid',peer); }
      if (transition === 'read-count') { row.setAttribute('data-unread-count','1'); row.setAttribute('data-unread-count','0'); }
      if (transition === 'selected') { row.setAttribute('aria-selected','false'); row.setAttribute('aria-selected','true'); }
      if (transition === 'remove-header') { const header=main.querySelector('header'); header.remove(); main.prepend(header); }
      if (transition === 'remove-main') { const parent=main.parentElement; main.remove(); parent.append(main); }
      if (transition === 'remove-ancestor') { const parent=row.parentElement, owner=parent.parentElement; parent.remove(); owner.append(parent); }
      if (transition === 'replace-title') { const title=main.querySelector('[data-testid=chat-header-title]'), parent=title.parentElement; const otherTitle=title.cloneNode(true); otherTitle.dataset.jid=other; title.replaceWith(otherTitle); otherTitle.replaceWith(title); }
      if (transition === 'remove-row') { const parent=row.parentElement; row.remove(); parent.append(row); }
      if (transition === 'unread-badge') { const badge=document.createElement('span'); badge.dataset.testid='unread-count'; row.append(badge); badge.remove(); }
    }, {peer,other,transition});
    assert.equal((await capture(false,true)).supported,false,transition);
    const events = await page.evaluate(() => window.events);
    assert.equal(events.length,1,transition);
    assert.deepEqual(events[0],{type:'zhike.ws.visible-incremental-invalidated',accountId:'ordinary-test',token:'watch-1'});
  }
});

test('scope, visibility, exact row ownership and disposal fail closed', async t => {
  const {page,capture} = await fixture(t);
  assert.equal((await capture(true)).supported,true);
  assert.equal((await capture(false,true,'other-watch')).supported,false);
  await page.evaluate(() => window.__zhikeVisibleIncrementalGuard.dispose());
  assert.equal((await capture(false,true)).supported,false);
  assert.equal((await capture(true,false,'watch-2')).supported,true,'explicit new authorization installs a fresh guard');
  await page.evaluate(() => document.querySelector('#main').setAttribute('hidden',''));
  assert.equal((await capture(false,true,'watch-2')).supported,false);
  for (const mutation of ['duplicate','foreign','missing-row','no-read-proof']) {
    const f = await fixture(t);
    await f.page.evaluate(({other,mutation}) => {
      const row=document.querySelector('[role="row"]');
      if (mutation==='duplicate') row.after(row.cloneNode(true));
      if (mutation==='foreign') row.setAttribute('data-chat-id',other);
      if (mutation==='missing-row') row.remove();
      if (mutation==='no-read-proof') row.removeAttribute('data-unread-count');
    },{other,mutation});
    assert.equal((await f.capture(true)).supported,false,mutation);
  }
});

test('contradictory unread badges and accessible counts override stale zero without reading preview text', async t => {
  for (const content of ['<span data-testid="cell-frame-unread-count">2</span>', '<span data-testid="unread"></span>',
    '<span aria-label="2 unread messages"></span>', '<span aria-label="未读消息：2"></span>',
    '<span aria-label="activity" title="2 unread messages"></span>', '<span aria-label="Mark as unread" title="2 unread messages"></span>',
    '<span aria-label="2 unread messages" title="Mark as unread"></span>']) {
    const {page,capture} = await fixture(t);
    await page.evaluate(content => document.querySelector('[role="row"]').insertAdjacentHTML('beforeend',content),content);
    assert.equal((await capture(true)).code,'WS_CAPTURE_UNREAD',content);
  }
  for (const target of ['row','child']) {
    const {page,capture} = await fixture(t);
    assert.equal((await capture(true)).supported,true);
    await page.evaluate(target => {
      const node=document.querySelector(target==='row'?'[role="row"]':'#preview');
      node.setAttribute('aria-label','2 unread messages');
      node.removeAttribute('aria-label');
    },target);
    assert.equal((await capture(false,true)).code,'WS_CONTEXT_CHANGED',target+' count restored in one batch');
  }
  const {page,capture} = await fixture(t);
  assert.equal((await capture(true)).supported,true);
  await page.evaluate(other => {
    document.querySelector('#preview').textContent='2 unread messages';
    document.querySelector('[role="row"]').insertAdjacentHTML('beforeend','<button data-testid="mark-as-unread" aria-label="Mark as unread">2 unread messages</button>');
    document.querySelector('#pane-side').insertAdjacentHTML('beforeend',`<div role="row" data-jid="${other}"><span data-testid="unread-count">2</span></div>`);
  },other);
  assert.equal((await capture()).supported,true,'preview text, unread action and another peer do not revoke this already-read peer');
  assert.deepEqual(await page.evaluate(() => window.events),[]);
});

test('native observation budgets stop before another new body and retain whole admitted originals', async t => {
  const {page,capture} = await fixture(t);
  await page.evaluate(peer => {
    document.querySelector('#messages').insertAdjacentHTML('beforeend', `<div class="message-in"><div data-testid="msg-container" data-id="false_${peer}_m2"><span id="never-read" class="selectable-text">Not admitted</span></div></div>`);
    Object.defineProperty(document.querySelector('#never-read'),'innerText',{get(){throw new Error('body beyond count budget was read');}});
  },peer);
  const result = await capture(true,false,'watch-1',{remainingMessages:1,remainingBytes:900000,knownMessageIds:[]});
  assert.equal(result.supported,true);
  assert.equal(result.capacityReached,true);
  assert.deepEqual(result.messages.map(row=>row.body),['Original text']);
  assert.equal((await capture(false,true,'watch-1',{remainingMessages:0,remainingBytes:800000,knownMessageIds:[result.messages[0].externalMessageId]})).supported,true,
    'an at-capacity owner can still validate the read/identity guard without reading any original');
});

test('known message identities do not consume new-window capacity and byte budget matches native accounting', async t => {
  const {page,capture} = await fixture(t);
  const first = await capture(true);
  const existing = first.messages[0].externalMessageId;
  await page.evaluate(peer => document.querySelector('#messages').insertAdjacentHTML('beforeend',
    `<div class="message-in"><div data-testid="msg-container" data-id="false_${peer}_m2"><span class="selectable-text">新原文 😀</span></div></div>`),peer);
  const admitted = await capture(false,false,'watch-1',{remainingMessages:1,remainingBytes:900000,knownMessageIds:[existing]});
  assert.equal(admitted.messages.length,2,'repeated already-observed identities do not spend the one remaining new-message slot');
  assert.equal(admitted.capacityReached,true);
  const next = admitted.messages[1];
  const cost = 256+6*[next.externalMessageId,next.direction,next.directionSource,next.body,next.timestampText,next.bodyAttribution||''].reduce((sum,value)=>sum+value.length,0);
  const exact = await capture(false,false,'watch-1',{remainingMessages:10,remainingBytes:cost,knownMessageIds:[existing]});
  assert.equal(exact.messages.length,2);
  assert.equal(exact.capacityReached,true,'the documented UTF-16 serialization bound is shared with native');
  const short = await capture(false,false,'watch-1',{remainingMessages:10,remainingBytes:cost-1,knownMessageIds:[existing]});
  assert.equal(short.messages.length,1,'an original that cannot fit is never truncated or counted as admitted');
  assert.equal(short.capacityReached,true);
  assert.equal(short.messages[0].body,'Original text');
  for(const invalid of [{remainingMessages:-1,remainingBytes:900000,knownMessageIds:[]},
    {remainingMessages:1001,remainingBytes:900000,knownMessageIds:[]},
    {remainingMessages:1,remainingBytes:900001,knownMessageIds:[]}])
    assert.equal((await capture(false,false,'watch-1',invalid)).code,'WS_VISIBLE_CAPTURE_BUDGET');
});

test('one original exceeding the Sidecar character limit is not admitted or truncated', async t => {
  const {page,capture} = await fixture(t);
  await page.evaluate(peer => document.querySelector('#messages').insertAdjacentHTML('beforeend',
    `<div class="message-in"><div data-testid="msg-container" data-id="false_${peer}_too-large"><span class="selectable-text">${'x'.repeat(128001)}</span></div></div>`),peer);
  const result = await capture(true,false,'watch-1',{remainingMessages:1000,remainingBytes:900000,knownMessageIds:[]});
  assert.equal(result.supported,true);
  assert.equal(result.capacityReached,true);
  assert.deepEqual(result.messages.map(row=>row.body),['Original text'],'the prior admitted original survives intact; oversized body never enters a failing 413 queue packet');
  await page.evaluate(() => document.querySelector('#messages .selectable-text').textContent='x'.repeat(128001));
  const conflict = await capture(false,false,'watch-1',{remainingMessages:999,remainingBytes:890000,knownMessageIds:[result.messages[0].externalMessageId]});
  assert.equal(conflict.code,'WS_CAPTURE_MESSAGE_ID_CONFLICT','a known identity changed to oversized content must invalidate old evidence rather than keep its grant at capacity');
});
