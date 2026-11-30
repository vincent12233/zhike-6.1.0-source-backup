'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { createWsCaptureSidecar } = require('../../tests/helpers/ws-capture-sidecar-fixture.cjs');

const repo = path.resolve(__dirname, '../..');
const host = fs.readFileSync(path.join(repo, 'desktop/src/Zhike.Desktop/Views/LegacyUiHostPage.xaml.cs'), 'utf8');
const adapter = host.match(/internal static string BuildWsCollectorScript\(string accountId\)[\s\S]*?return \$\$"""([\s\S]*?)""";/)?.[1];
assert.ok(adapter, 'Exercise the production collector extracted from the Windows host');
const playwrightManifest = require.resolve('playwright/package.json', { paths: [path.join(repo, '.tools/browser'), repo] });
assert.equal(require(playwrightManifest).version, '1.62.1');
const { chromium } = require(path.dirname(playwrightManifest));

const groupControls = selected => `<div class="filters">
  <button id="all-filter" data-tab="3" aria-selected="${selected === 'all'}">All</button>
  <button data-tab="3" aria-selected="false">Unread 2</button>
  <button id="pill-label-filter-2" data-tab="3" aria-selected="${selected === 'groups'}"><span> Groups </span></button>
  <button data-testid="chat_list_filter_button_pill_label_item_4" data-tab="3" aria-selected="false">Groups</button>
  <button id="additional-filters" data-tab="3" aria-pressed="false" aria-label="More chat filters">⌄</button>
</div>`;
const titleRow = title => `<div role="row"><div role="gridcell">
  <div role="button"><span data-testid="cell-frame-title">${title}</span></div>
  <button data-testid="row-action"><span title="Private action decoy">⋮</span></button>
</div></div>`;

const groupTimeout = { timeout:40000 };
let browser;
test.before(async () => {
  browser = await chromium.launch({
    executablePath: process.env.ZHIKE_TEST_CHROMIUM || (process.platform === 'linux' ? '/usr/bin/chromium' : undefined),
    headless: true, args: ['--disable-background-networking', '--disable-component-update'],
  });
}, groupTimeout);
test.after(() => browser?.close(), groupTimeout);

test('dedicated slot relink only observes a visible platform login QR with no active chat or modal', async t => {
  const script = host.match(/internal static string BuildDedicatedRelinkQrProbeScript\(\) => """([\s\S]*?)""";/)[1];
  const page = await browser.newPage({ serviceWorkers:'block' });
  t.after(() => page.close());
  await page.route('**/*', route => route.fulfill({ status:200, contentType:'text/html', body:'<!doctype html><body></body>' }));
  await page.goto('https://web.whatsapp.com/');
  const qr = '<div data-testid="qrcode"><canvas width="12" height="12"></canvas></div>';
  async function probe(markup) {
    await page.locator('body').evaluate((body, content) => { body.innerHTML = content; }, markup);
    return page.evaluate(script);
  }
  assert.equal(await probe(qr), true);
  assert.equal(await probe('<div data-ref="synthetic"><canvas></canvas></div>'), true);
  for (const markup of ['<div>Loading</div>', '<div data-testid="qrcode">Loading</div>', '<div role="dialog">' + qr + '</div>',
    '<section id="main">' + qr + '</section>', '<div role="row">' + qr + '</div>', '<section id="pane-side">Chats</section>' + qr,
    '<div hidden>' + qr + '</div>', '<div aria-hidden="true">' + qr + '</div>', '<div style="opacity:0">' + qr + '</div>']) {
    assert.equal(await probe(markup), false, markup);
  }
  await page.context().setOffline(true);
  assert.equal(await probe(qr), false);
  await page.context().setOffline(false);
  await page.goto('https://unrelated.invalid/');
  assert.equal(await probe(qr), false);
});

test('foreground plain-text attribution excludes quoted, forwarded and operator content from customer facts', async t => {
  const script = host.match(/internal static string BuildWsVisibleCaptureScript\(string accountId\)[\s\S]*?return \$\$"""([\s\S]*?)""";/)[1];
  const page = await browser.newPage({serviceWorkers:'block'});
  t.after(() => page.close());
  const body = '<span class="selectable-text">我的职业是数据工程师</span>';
  const bubble = (id, content, direction = 'in', label = '') =>
    `<div class="message-${direction}">${label}<div data-testid="msg-container" data-id="${id}">${content}</div></div>`;
  await page.setContent('<main id="main" data-jid="12025550123@c.us"><header>测试私聊</header>' +
    bubble('plain', body + '<time>10:38</time>') +
    bubble('quoted', '<blockquote>' + body + '</blockquote>') +
    bubble('forward', body, 'in', '<span data-icon="forwarded"></span>') +
    bubble('unclassified-label', body, 'in', '<span>消息已转发</span>') +
    bubble('hidden-text', '<div aria-hidden="true">' + body + '</div>') +
    bubble('composite', body + '<span class="selectable-text">转述</span>') +
    bubble('operator', body, 'out') + '</main>');
  await page.addScriptTag({content:'window.captureOnce = ' + script.replace('{{encodedAccount}}', '"qa"')});
  const packet = await page.evaluate(() => JSON.parse(window.captureOnce('12025550123@c.us', false)));
  assert.equal(packet.supported, true);
  assert.deepEqual(packet.messages.filter(row => row.bodyAttribution === 'direct-author').map(row => row.externalMessageId), ['plain']);
  assert.equal(packet.messages.length, 7, 'the original chat transcript remains available to the operator');
});

test('foreground direct identity preflight exposes only one owned peer on a visible authorized surface', async t => {
  const page = await browser.newPage({ serviceWorkers:'block' });
  t.after(() => page.close());
  const origin = 'https://web.whatsapp.com/';
  await page.route('**/*', route => route.request().url() === origin
    ? route.fulfill({ status:200, contentType:'text/html', body:'<!doctype html><body></body>' })
    : route.abort());
  await page.goto(origin);
  const script = host.match(/internal static string BuildWsVisibleCaptureScript\(string accountId\)[\s\S]*?return \$\$"""([\s\S]*?)""";/)[1];
  await page.addScriptTag({content:'window.captureOnce = ' + script.replace('{{encodedAccount}}', '"ordinary-test"')});
  const jid = '12025550122@s.whatsapp.net';
  const another = '12025550123@lid';
  const pane = (attrs, title) => '<main id="main" ' + attrs + '>' + title + '<article>private sample body</article></main>';
  const header = (attrs, contents = 'Current chat') => '<header ' + attrs + '>' + contents + '</header>';
  const peer = 'data-chat-id="' + jid + '"';
  const title = '<span data-testid="chat-header-title" ' + peer + '>Current chat</span>';
  async function identify(markup) {
    return page.evaluate(markup => {
      document.body.innerHTML = markup;
      window.getSelection = () => { throw new Error('Identity probe read selection'); };
      const selectAll = Element.prototype.querySelectorAll;
      Element.prototype.querySelectorAll = function(selector) {
        if (selector.includes('msg-container') || selector.includes('data-pre-plain-text'))
          throw new Error('Identity probe enumerated messages');
        return selectAll.call(this, selector);
      };
      try { return JSON.parse(window.captureOnce('', false, true)); }
      finally { Element.prototype.querySelectorAll = selectAll; }
    }, markup);
  }
  for (const markup of [pane(peer, header('')), pane('', header(peer)), pane('', header('', title)),
    pane(peer, header('data-jid="12025550122@c.us"'))]) {
    assert.deepEqual(await identify(markup), {supported:true, accountId:'ordinary-test', conversationKey:jid});
  }
  for (const markup of [
    pane('', header('', jid)), pane('', header('', '<span ' + peer + '>participant</span>')),
    ...['data-testid="quoted-message"', 'data-testid="contact-card"', 'data-testid="chat-preview"',
      'data-testid="group-member"', 'role="dialog"', 'hidden'].map(attr => pane('', header('', '<div ' + attr + '>' + title + '</div>'))),
    pane(peer, header('data-jid="' + another + '"')), pane(peer, header('data-id="123456@g.us"')),
    pane('data-chat-type="group"', header(peer)), pane('data-group-jid="123456@g.us"', header(peer)),
    pane('', header(peer) + header(peer)), pane('hidden ' + peer, header('')), pane(peer, header('hidden')),
    pane(peer, header('')) + pane('hidden', header('')), pane(peer, header('')) + pane(peer, header('')),
    pane('', header('', '<span data-testid="chat-header-title" style="opacity:0" ' + peer + '>old</span>')),
    pane(peer, header('style="position:fixed;left:-2000px"')), pane(peer, header('')) + '<div style="position:fixed;inset:0"></div>'
  ]) assert.deepEqual(await identify(markup), {supported:false, code:'WS_DIRECT_CHAT_REQUIRED'}, markup);
  const legacy = pane('', header('', '<span ' + peer + '>Legacy title</span>'));
  assert.equal((await identify(legacy)).supported, false);
  assert.equal(await page.evaluate(jid => JSON.parse(window.captureOnce(jid, false)).supported, jid), true,
    'Older S5 and production retain their existing visible chat title layout');
  assert.equal(await page.evaluate(jid => JSON.parse(window.captureOnce(jid, false, false, true)).supported, jid), false,
    'The customer workspace also requires owned identity at the actual message read');
  await page.evaluate(() => Object.defineProperty(Element.prototype, 'checkVisibility', { configurable:true, value:undefined }));
  assert.equal((await identify(pane(peer, header('')))).supported, true);
  assert.equal((await identify(pane(peer, header('style="opacity:0"')))).supported, false);
  const first = await identify(pane(peer, header('')));
  const switched = await page.evaluate(({key, markup}) => {
    document.body.innerHTML = markup;
    return JSON.parse(window.captureOnce(key, false, false, true));
  }, {key:first.conversationKey, markup:pane('data-jid="' + another + '"', header(''))});
  assert.equal(switched.code, 'WS_CAPTURE_TARGET_MISMATCH');
  await page.goto('about:blank');
  await page.addScriptTag({content:'window.captureOnce = ' + script.replace('{{encodedAccount}}', '"ordinary-test"')});
  assert.equal((await identify(pane(peer, header('')))).supported, false, 'A foreign document cannot supply identity');
});

test('dedicated login handoff requires a visible list and controls from the same sidebar', async t => {
  const probe = host.match(/BuildDedicatedLoginSurfaceProbeScript\(\) => """([\s\S]*?)""";/)?.[1];
  assert.ok(probe, 'Exercise the production automatic login surface probe');
  const page = await browser.newPage({serviceWorkers:'block'});
  t.after(() => page.close());
  const url = 'https://web.whatsapp.com/';
  await page.route('**/*', route => route.request().url() === url
    ? route.fulfill({status:200, contentType:'text/html', body:'<!doctype html><html><body></body></html>'})
    : route.abort());
  await page.goto(url);
  const search = '<input type="search" role="searchbox" placeholder="搜索或开始新聊天">';
  const list = '<div id="pane-side" role="grid"><div role="row">Synthetic chat</div></div>';
  const sidebar = (controls, rows = list) => '<aside id="side">' + controls + rows + '</aside>';
  const ready = async markup => { await page.setContent(markup); return page.evaluate(probe); };
  assert.equal(await ready(sidebar(search)), true, 'A visible search control and its list qualify');
  assert.equal(await ready(sidebar('')), false, 'A chat list by itself cannot dismiss login');
  assert.equal(await ready(sidebar(search, '')), false, 'Search alone cannot complete login');
  assert.equal(await ready(sidebar('<div hidden>' + search + '</div>')), false, 'A retained hidden search cannot corroborate the list');
  assert.equal(await ready(sidebar(search, '<div hidden>' + list + '</div>')), false, 'A retained hidden list cannot establish readiness');
  assert.equal(await ready(sidebar('') + '<main>' + search + '</main>'), false, 'A search elsewhere on the page must not corroborate the list');
  assert.equal(await ready('<div role="dialog">' + sidebar(search) + '</div>'), false, 'A dialog cannot supply the active chat sidebar');
  assert.equal(await ready(sidebar(search) + '<canvas aria-label="QR"></canvas>'), false, 'Visible QR must take precedence over the old list');
  assert.equal(await ready(sidebar(search, list + list)), false, 'Two distinct lists cannot establish one authenticated sidebar');
  assert.equal(await ready(sidebar('<div role="tablist"><button role="tab">群组</button></div>')), true, 'Compact filter controls also attest the list');
  await page.context().setOffline(true);
  assert.equal(await page.evaluate(probe), false, 'The retained page is ineligible while disconnected');
  await page.context().setOffline(false);
  await page.goto('about:blank');
  assert.equal(await ready(sidebar(search)), false, 'An identical page on another origin cannot dismiss login');
});

async function fixture(t, markup, { accountId = 'synthetic-dedicated', sessionId = 'synthetic-dedicated-capture', clock = false } = {}) {
  const page = await browser.newPage({ serviceWorkers:'block' });
  t.after(() => page.close());
  await page.route('**/*', route => route.abort());
  await page.setContent(markup);
  if (clock) await page.clock.install();
  await page.evaluate(session => {
    window.__zhikeWsCollectorRole = 'background';
    window.__zhikeWsCollectorPurpose = 'group-monitor';
    window.__zhikeWsCaptureSession = session;
    window.packets = [];
    window.clicks = [];
    window.chrome.webview = { postMessage:raw => window.packets.push(JSON.parse(raw)) };
    document.addEventListener('click', event => window.clicks.push(event.target.closest('button, [tabindex]')?.id || 'other'));
  }, sessionId);
  await page.addScriptTag({ content:adapter.replace('{{encodedAccount}}', JSON.stringify(accountId)) });
  return page;
}

async function result(page, token = randomUUID().replaceAll('-', '')) {
  const handle = await page.waitForFunction(key => {
    const value = window.__zhikeWsDiscoverGroupFilter(key);
    return value.switchPending ? false : value;
  }, token, { polling:120, timeout:8500 });
  const value = await handle.jsonValue();
  await handle.dispose();
  return value;
}

async function assertManualGroupsPersisted(t, packets, expectedJids, { s5Qa = false, customerQa = false, rediscover, beforeEnable } = {}) {
  assert.ok(packets.length > 0);
  const { accountId, captureSessionId } = packets[0];
  const service = await createWsCaptureSidecar({ s5Qa, customerQa });
  t.after(() => service.close());
  async function request(route, body, native = false) {
    const response = await service.request(route, { method:body ? 'POST' : 'GET', native, body });
    assert.ok(response.status >= 200 && response.status < 300, `${route}: ${JSON.stringify(response.body)}`);
    return response.body;
  }
  await request('/api/ws/accounts', { id:accountId, purpose:'group-monitor' });
  const profilesUrl = `/api/ws/group-monitors/profiles?accountId=${encodeURIComponent(accountId)}`;
  const selection = { accountId, enableVerifiedGroups:[expectedJids[0]] };
  const premature = await service.request(profilesUrl, { method:'POST', body:selection });
  assert.equal(premature.status, 409);
  assert.equal(premature.body.code, 'GROUP_TARGET_NOT_VERIFIED');
  assert.deepEqual((await request(profilesUrl)).profiles, []);
  async function storeCatalog(currentPackets) {
    const { scanId, groupFilterToken } = currentPackets[0];
    assert.match(groupFilterToken, /^[\da-f]{32}$/);
    const { authority } = await request('/api/ws/ingest/authority', { action:'acquire', accountId,
      sessionId:captureSessionId, modulePurpose:'group-monitor', kind:'group-catalog', conversationKey:'' }, true);
    const { scan } = await request('/api/ws/ingest/scan', { ...authority, scanId }, true);
    let receipt;
    for (const packet of currentPackets) {
      assert.equal(packet.accountId, accountId);
      assert.equal(packet.captureSessionId, captureSessionId);
      assert.equal(packet.scanId, scanId);
      assert.equal(packet.groupFilterToken, groupFilterToken);
      assert.deepEqual(packet.messages, []);
      assert.equal(packet.groupEvents?.length || 0, 0);
      const result = await request('/api/ws/ingest/batch', { ...scan, packetId:randomUUID(),
        protocol:'zhike.ws.ingest.batch.v2', connectorId:'desktop-webview2', scope:'background-collector',
        capturedAt:packet.capturedAt, chunkCount:packet.chunkCount, chunkIndex:packet.chunkIndex,
        final:packet.chunkIndex + 1 === packet.chunkCount, messages:[], groupEvents:[],
        checkpoints:packet.conversations.map(row => ({ accountId, conversationKey:row.conversationKey,
          conversationType:row.conversationType, displayName:row.displayName, adapterVersion:1,
          adapterId:row.adapterId, identityEvidence:row.identityEvidence, coverage:row.coverage || packet.coverage })),
      }, true);
      receipt = result.receipt;
    }
    assert.equal(receipt.scanId, scanId);
    assert.equal(receipt.complete, true);
    return receipt;
  }
  let receipt = await storeCatalog(packets);
  const groupsUrl = `/api/ws/accounts/${encodeURIComponent(accountId)}/groups`;
  await service.restart();
  const { groups } = await request(groupsUrl);
  assert.deepEqual(groups.filter(group => group.identityStatus === 'verified').map(group => group.groupJid).sort(), [...expectedJids].sort());
  const persisted = new Map(groups.map(group => [group.groupJid, group]));
  for (const row of packets.flatMap(packet => packet.conversations)) {
    if (['opened-pane-message-quorum-titled', 'opened-pane-owned-header-titled'].includes(row.identityEvidence)) {
      assert.equal(persisted.get(row.conversationKey)?.verifiedName, row.displayName);
    }
  }
  assert.deepEqual((await request(profilesUrl)).profiles, []);
  if (rediscover) {
    const refreshed = await rediscover(receipt.scanId);
    assert.notEqual(refreshed[0].scanId, receipt.scanId);
    receipt = await storeCatalog(refreshed);
  }
  if (beforeEnable) {
    await beforeEnable(service, accountId);
    assert.deepEqual((await request(profilesUrl)).profiles, [], 'setting an alias cannot enable monitoring');
  }
  const { profile } = await request(profilesUrl, selection);
  assert.deepEqual(profile.targets.filter(target => target.enabled).map(target => target.groupJid), [expectedJids[0]]);
  return { service, request, accountId, captureSessionId, profile, receipt };
}

test('A granted visible roster reports member mutations between polls without navigating', groupTimeout, async t => {
  const group = '120355501785@g.us';
  const page = await fixture(t, `<main id="main"><header data-group-id="${group}">Synthetic group</header></main>
    <aside data-testid="group-participants" data-group-id="${group}">
    <div data-member-id="15555551001@c.us">First synthetic member</div></aside>`, { clock:true });
  await page.evaluate(jid => {
    window.__zhikeWsConfigureGroupMonitor({ profileId:'live-panel', intervalSec:600,
      targets:[{ targetId:'member-target', groupJid:jid, enabled:true, targetGrantEpoch:7, createdAt:'2026-10-01T00:00:00Z' }] });
    window.__zhikeWsGroupMonitorStart();
    window.addMember = id => {
      const row = document.createElement('div');
      row.dataset.memberId = id + '@c.us';
      row.textContent = 'Visible synthetic member';
      document.querySelector('[data-testid="group-participants"]').append(row);
      return row;
    };
  }, group);
  const packets = () => page.evaluate(() => window.packets.filter(packet => packet.groupEvents?.length)
    .map(packet => [packet.targetGrantEpoch, packet.groupEvents.map(event => [event.groupJid, event.memberId, event.type])]));
  const observed = id => [group, id, 'observed'];
  const baseline = [[7, [observed('15555551001')]]];
  await page.clock.runFor(550);
  assert.deepEqual(await packets(), baseline);
  await page.evaluate(() => {
    document.querySelector('[data-member-id]').remove();
    const row = window.addMember('15555551002');
    row.setAttribute('data-member-id', '15555551003@c.us');
    window.addMember('15555551004');
    document.querySelector('#main').insertAdjacentHTML('beforeend',
      '<div data-testid="system-message" data-event-id="system-decoy" data-member-id="15555551999@c.us" data-timestamp="2026-11-15T08:00:00Z">joined the group</div>');
  });
  await page.clock.runFor(1200);
  const afterChange = [...baseline, [7, [observed('15555551003'), observed('15555551004')]]];
  assert.deepEqual(await packets(), afterChange, 'a partial redraw reports current visible presence, with one coalesced packet and no leave');
  await page.evaluate(() => document.querySelector('aside [data-member-id]').setAttribute('data-member-id', '15555551005@c.us'));
  await page.clock.runFor(1200);
  const afterAttribute = [...afterChange, [7, [observed('15555551005')]]];
  assert.deepEqual(await packets(), afterAttribute, 'a virtual row can change its explicit identity without replacement');
  await page.evaluate(() => {
    window.addMember('15555551006');
    document.querySelector('#main header').setAttribute('data-group-id', '120355501786@g.us');
  });
  await page.clock.runFor(1200);
  assert.deepEqual(await packets(), afterAttribute, 'a changed group pane cannot authorize the old roster');
  assert.deepEqual(await page.evaluate(() => window.clicks), []);
});

test('A disconnected monitor cannot refresh membership from a still-rendered group', groupTimeout, async t => {
  for (const mode of ['offline before opening', 'login expired before reading']) {
    await t.test(mode, async t => {
      const jid = '12035552399@g.us';
      const page = await fixture(t, `<main id="main"><header data-group-id="${jid}">
        <button id="details" data-testid="group-info" aria-controls="roster">Group info</button></header></main>`, {clock:true});
      await page.evaluate(({jid, mode}) => {
        const showRoster = () => document.body.insertAdjacentHTML('beforeend',
          '<section id="roster" data-testid="group-members-list" data-group-id="' + jid + '"><div data-jid="15555550844@c.us">M</div></section>');
        document.getElementById('details').addEventListener('click', showRoster);
        if (mode === 'offline before opening') {
          Object.defineProperty(navigator, 'onLine', {configurable:true, value:false});
          showRoster();
        }
        window.__zhikeWsConfigureGroupMonitor({profileId:'p', enabled:true, targets:[
          {targetId:'t', groupJid:jid, enabled:true, targetGrantEpoch:1}]});
        window.__zhikeWsGroupMonitorStart();
        if (mode === 'login expired before reading') document.body.insertAdjacentHTML('beforeend', '<div data-testid="qrcode">Sign in</div>');
      }, {jid,mode});
      await page.clock.runFor(1200);
      assert.deepEqual(await page.evaluate(() => window.packets.flatMap(p => p.groupEvents || [])), []);
      assert.equal(await page.evaluate(() => window.__zhikeWsBackgroundTick().groupMonitor.targets[0].coverage), 'group-not-verified');
      await page.evaluate(() => {
        delete navigator.onLine;
        document.querySelector('[data-testid="qrcode"]')?.remove();
        window.__zhikeWsGroupMonitorTick();
      });
      await page.clock.runFor(1200);
      assert.equal(await page.evaluate(() => window.packets.flatMap(p => p.groupEvents || []).length), 1);
    });
  }
});

test('A target status retains observations only within the same enabled group grant', groupTimeout, async t => {
  const a = '120355502101@g.us', b = '120355502102@g.us', c = '120355502103@g.us';
  const markup = `<main id="main"><header data-group-id="${a}">Synthetic group</header></main>
    <aside data-testid="group-participants" data-group-id="${a}"><div data-member-id="15555550161@c.us">Visible member</div></aside>`;
  const target = (id, jid, epoch, enabled = true) => ({ targetId:id, groupJid:jid, targetGrantEpoch:epoch, enabled });
  const first = target('stable', a, 2), second = target('changing', b, 3);
  const page = await fixture(t, markup, { clock:true });
  const configure = (targets, enabled = true) => page.evaluate(({ targets, enabled }) =>
    window.__zhikeWsConfigureGroupMonitor({ profileId:'scoped-status', enabled, intervalSec:600, targets }), { targets, enabled });
  const status = () => page.evaluate(() => window.__zhikeWsBackgroundTick().groupMonitor.targets);
  const openAndObserve = jid => page.evaluate(jid => {
    document.querySelector('header').dataset.groupId = jid;
    document.querySelector('aside').dataset.groupId = jid;
    window.__zhikeWsGroupMonitorTick();
  }, jid);
  await configure([first, second]);
  await page.evaluate(() => window.__zhikeWsGroupMonitorStart());
  await page.clock.runFor(500);
  await openAndObserve(b);
  const [initial, previous] = await status();
  let stable = initial;
  assert.equal(previous.coverage, 'rendered-members');
  assert.ok(previous.lastObservedAt);
  assert.equal(stable.coverage, 'rendered-members');
  const assertFresh = async grant => {
    const [same, fresh] = await status();
    assert.deepEqual(same, stable, 'an unaffected grant keeps its timestamps');
    assert.equal(fresh.coverage, 'not-observed');
    assert.equal(fresh.groupJid, grant.groupJid);
    assert.equal(fresh.targetGrantEpoch, grant.targetGrantEpoch);
    assert.ok(!fresh.lastObservedAt && !fresh.lastMemberObservedAt);
  };
  const changed = target('changing', b, 4);
  await configure([first, changed]);
  await assertFresh(changed);
  const reobserveSecond = async jid => {
    await openAndObserve(a);
    await openAndObserve(jid);
    const observations = await status();
    stable = observations[0];
    assert.equal(observations[1].coverage, 'rendered-members');
  };
  await reobserveSecond(b);
  const rebound = target('changing', c, 4);
  await configure([first, rebound]);
  await assertFresh(rebound);
  await reobserveSecond(c);
  await configure([first, { ...rebound, enabled:false }]);
  await configure([first, rebound]);
  await assertFresh(rebound);
  await reobserveSecond(c);
  await configure([first]);
  await configure([first, rebound]);
  await assertFresh(rebound);
  await configure([first, rebound], false);
  await configure([first, rebound]);
  assert.equal((await status())[0].coverage, 'not-observed');
});

test('Reading a group event alone never advances the last member observation time', groupTimeout, async t => {
  const jid = '120355502104@g.us';
  const page = await fixture(t, `<main id="main"><header data-group-id="${jid}">Group</header>
    <div data-testid="system-message" data-event-id="user-joined" data-member-id="15555550161@c.us" data-timestamp="2026-10-03T00:00:00Z">joined the group</div></main>
    <aside data-testid="group-participants" data-group-id="${jid}"></aside>`, { clock:true });
  await page.evaluate(jid => {
    window.__zhikeWsConfigureGroupMonitor({ profileId:'two-read-times', enabled:true, intervalSec:600,
      targets:[{ targetId:'first', groupJid:jid, targetGrantEpoch:8, createdAt:'2026-10-01T00:00:00Z', enabled:true }] });
    window.__zhikeWsGroupMonitorStart();
  }, jid);
  await page.clock.runFor(500);
  const current = () => page.evaluate(() => window.__zhikeWsBackgroundTick().groupMonitor.targets[0]);
  let observation = await current();
  assert.equal(observation.coverage, 'rendered-events-only');
  assert.ok(observation.lastObservedAt && !observation.lastMemberObservedAt);
  await page.evaluate(() => {
    document.querySelector('aside').insertAdjacentHTML('beforeend', '<div data-member-id="15555550161@c.us">Visible member</div>');
    window.__zhikeWsGroupMonitorTick();
  });
  await page.clock.runFor(800);
  observation = await current();
  assert.equal(observation.coverage, 'rendered-members');
  assert.ok(observation.lastMemberObservedAt);
  assert.equal(observation.lastMemberObservedAt, observation.lastObservedAt);
  await page.evaluate(() => { document.querySelector('aside').replaceChildren(); window.__zhikeWsGroupMonitorTick(); });
  const afterEvent = await current();
  assert.equal(afterEvent.coverage, 'rendered-events-only');
  assert.equal(afterEvent.lastMemberObservedAt, observation.lastMemberObservedAt);
  assert.ok(afterEvent.lastObservedAt > observation.lastObservedAt);
});

test('A pending visible roster observation stays within its grant and original page', groupTimeout, async t => {
  const group = '120355501787@g.us';
  for (const interruption of ['revoked', 'new grant', 'new session', 'hidden document', 'other roster', 'offline']) {
    await t.test(interruption, async t => {
      const page = await fixture(t, `<main id="main"><header data-group-id="${group}">Synthetic group</header></main>
        <aside data-testid="group-participants" data-group-id="${group}">
        <div data-member-id="15555551007@c.us">Synthetic member</div></aside>`, { clock:true });
      await page.evaluate(jid => {
        window.configure = grant => window.__zhikeWsConfigureGroupMonitor({ profileId:'live-panel', intervalSec:600,
          targets:grant ? [{ targetId:'member-target', groupJid:jid, enabled:true, targetGrantEpoch:grant }] : [] });
        window.configure(11);
        window.__zhikeWsGroupMonitorStart();
      }, group);
      await page.clock.runFor(550);
      const count = () => page.evaluate(() => window.packets.filter(p => p.groupEvents?.length).length);
      assert.equal(await count(), 1);
      await page.evaluate(async mode => {
        const roster = document.querySelector('aside');
        roster.insertAdjacentHTML('beforeend', '<div data-member-id="15555551008@c.us">New member</div>');
        await Promise.resolve();
        if (mode === 'revoked') window.configure(0);
        if (mode === 'new grant') window.configure(12);
        if (mode === 'new session') window.__zhikeWsCaptureSession = 'new-account-session';
        if (mode === 'other roster') roster.setAttribute('data-group-id', '120355501788@g.us');
        if (mode === 'hidden document') {
          Object.defineProperty(document, 'visibilityState', { configurable:true, get:() => 'hidden' });
          document.dispatchEvent(new Event('visibilitychange'));
        }
        if (mode === 'offline') Object.defineProperty(navigator, 'onLine', { configurable:true, get:() => false });
      }, interruption);
      await page.clock.runFor(1200);
      assert.equal(await count(), 1, 'queued work must not write after losing its original authority');
      assert.deepEqual(await page.evaluate(() => window.clicks), []);
    });
  }
});

test('A browser-hidden dedicated document suspends group work until visible', groupTimeout, async t => {
  const jid = '120300000123@g.us';
  const page = await fixture(t, `<section id="side">${groupControls('all')}<div id="pane-side">
    <div role="row" data-jid="${jid}"><div role="gridcell"><span dir="auto" title="Test group">Test group</span></div></div>
    </div></section>`);
  const token = randomUUID().replaceAll('-', '');
  const before = await page.evaluate(({ jid, token }) => {
    window.__zhikeWsConfigureGroupMonitor({ profileId:'test-profile', intervalSec:15,
      targets:[{ targetId:'test-target', groupJid:jid, enabled:true, targetGrantEpoch:1 }] });
    window.__zhikeWsGroupMonitorStart();
    let state = 'visible';
    Object.defineProperty(document, 'visibilityState', { configurable:true, get:() => state });
    window.setTestVisibility = next => { state = next; document.dispatchEvent(new Event('visibilitychange')); };
    const first = window.__zhikeWsDiscoverGroupFilter(token, true);
    window.setTestVisibility('hidden');
    return { first, clicks:window.clicks.length, packets:window.packets.length };
  }, { jid, token });
  assert.equal(before.first.switchPending, true);
  await page.waitForTimeout(450);
  const paused = await page.evaluate(key => ({
    filter:window.__zhikeWsDiscoverGroupFilter(key, true), batch:window.__zhikeWsDiscoverAll(),
    monitor:window.__zhikeWsGroupMonitorTick(), live:window.__zhikeWsDiscover(), tick:window.__zhikeWsBackgroundTick(),
    clicks:window.clicks.length, packets:window.packets.length
  }), token);
  assert.deepEqual(paused.filter.filterFailure, { stage:'scope', code:'document-hidden' });
  for (const action of [paused.batch, paused.monitor, paused.live, paused.tick]) assert.equal(action.supported, false);
  assert.deepEqual([paused.clicks, paused.packets], [before.clicks, before.packets]);
  const resumed = await page.evaluate(key => {
    window.setTestVisibility('visible');
    return { groups:window.__zhikeWsDiscover().groupConversations, previous:window.__zhikeWsDiscoverGroupFilter(key, true) };
  }, token);
  assert.deepEqual(resumed.groups.map(row => row.conversationKey), [jid]);
  assert.equal(resumed.previous.reason, 'group-filter-interrupted', 'The old verification cannot resume after losing its page');
});

function chineseBarWithoutSelection(active) {
  return `<div role="toolbar" aria-label="聊天筛选">
    <div><button${active === 'all' ? ' class="selected"' : ''}>所有</button></div>
    <div><button${active === 'groups' ? ' class="selected"' : ''}>群组 14</button></div>
    <div><button>未读 14</button></div><div><button>特别关注</button></div><button aria-label="添加列表">+</button>
  </div>`;
}

test('A dedicated Groups search probe uses the owned Chinese editor and preserves operator input', groupTimeout, async t => {
  const nonce = `zhike-group-probe-${'a'.repeat(32)}`;
  const install = async (t, editor, { controls = true } = {}) => {
    const page = await fixture(t, `<button id="outside">无关控件</button><section id="side">
      <div id="search-wrap">${editor}</div>
      ${controls ? `<div role="tablist"><button role="tab" aria-selected="false">所有</button>
        <button id="groups-chip" role="tab" aria-selected="true">群组 14</button>
        <button role="tab" aria-selected="false">未读 14</button></div>` : ''}
      <div id="pane-side">${titleRow('合成群')}</div></section>
      <section id="main"><div id="compose" contenteditable="true" role="textbox">合成正文</div></section>`);
    const seam = 'window.__zhikeWsDiscoverGroupFilter = discoverGroupFilter;';
    assert.ok(adapter.includes(seam));
    await page.addScriptTag({ content:adapter.replace('{{encodedAccount}}', JSON.stringify('synthetic-dedicated')).replace(seam, `${seam}
      window.groupProbeFixture = { render:() => listContainer(), prepare:prepareGroupSearchProbe, focus:focusGroupSearchProbe,
        current:groupSearchProbeCurrent, write:writeGroupSearchProbe, restore:restoreGroupSearchProbe };`) });
    await page.evaluate(() => {
      window.editEvents = [];
      for (const type of ['input', 'beforeinput', 'submit', 'keydown']) document.addEventListener(type, event => {
        window.editEvents.push([event.type, event.target.id, event.inputType || '', event.key || '']);
      });
      const search = document.querySelector('#group-search');
      if (search.matches('input')) {
        const value = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
        window.frameworkSetterCalls = 0;
        Object.defineProperty(search, 'value', { get() { return value.get.call(this); }, set(next) {
          window.frameworkSetterCalls += 1;
          value.set.call(this, next);
        } });
      }
      window.heldGroupProbe = window.groupProbeFixture.prepare(window.groupProbeFixture.render(), document.querySelector('#side'));
    });
    return page;
  };
  const input = '<input id="group-search" placeholder="搜索群组对话" type="search">';
  const expectedEvents = [['beforeinput', 'group-search', 'insertText', ''], ['input', 'group-search', 'insertText', ''],
    ['beforeinput', 'group-search', 'deleteContentBackward', ''], ['input', 'group-search', 'deleteContentBackward', '']];
  await t.test('native input uses the prototype setter and leaves other focus and inputs intact', async t => {
    const page = await install(t, input);
    const observed = await page.evaluate(text => {
      const probe = window.groupProbeFixture, held = window.heldGroupProbe;
      const wrote = probe.write(held, text);
      const editor = document.querySelector('#group-search');
      document.querySelector('#groups-chip').textContent = '群组 27';
      const live = probe.current(held, text);
      const originalValue = editor.value;
      document.querySelector('#outside').focus();
      const blurred = probe.current(held, text);
      const restored = probe.restore(held);
      return { wrote, live, originalValue, blurred, restored, blank:probe.current(held, ''), active:document.activeElement.id,
        events:window.editEvents, setterCalls:window.frameworkSetterCalls, text:document.querySelector('#compose').textContent, clicks:window.clicks };
    }, nonce);
    assert.deepEqual(observed, { wrote:true, live:true, originalValue:nonce, blurred:false, restored:true, blank:true,
      active:'outside', events:expectedEvents, setterCalls:0, text:'合成正文', clicks:[] });
  });
  await t.test('controlled contenteditable with an owned painted placeholder and opaque controls', async t => {
    const editable = `<div id="group-search" contenteditable="true" role="textbox" style="min-height:30px"><p><br></p></div>
      <div id="painted" aria-hidden="true">搜索群组对话</div>`;
    const page = await install(t, editable, { controls:false });
    const observed = await page.evaluate(text => {
      const probe = window.groupProbeFixture, held = window.heldGroupProbe;
      const editor = document.querySelector('#group-search'), painted = document.querySelector('#painted');
      editor.addEventListener('input', () => {
        painted.hidden = Boolean(editor.textContent);
        if (!editor.textContent) return;
        const wrapped = document.createElement('p');
        wrapped.textContent = editor.textContent;
        editor.replaceChildren(wrapped);
      });
      const focused = probe.focus(held) && document.activeElement === editor;
      const focusDidNotWrite = !editor.textContent && window.editEvents.length === 0;
      const wrote = probe.write(held, text);
      const live = probe.current(held, text);
      const restored = probe.restore(held, true);
      const stayedFocused = document.activeElement === editor;
      const blank = probe.current(held, '');
      probe.restore(held);
      return { focused, focusDidNotWrite, wrote, live, restored, stayedFocused, blank, released:document.activeElement !== editor,
        html:editor.innerHTML, painted:!painted.hidden, events:window.editEvents };
    }, nonce);
    assert.deepEqual(observed, { focused:true, focusDidNotWrite:true, wrote:true, live:true, restored:true, stayedFocused:true,
      blank:true, released:true, html:'<p></p>', painted:true, events:expectedEvents });
  });
  await t.test('rejects a prefilled editor and leaves later operator edits intact', async t => {
    const prefilled = await install(t, input.replace('type="search"', 'type="search" value="  "'));
    assert.equal(await prefilled.evaluate(() => window.heldGroupProbe), null);
    const page = await install(t, input);
    assert.equal(await page.evaluate(text => window.groupProbeFixture.write(window.heldGroupProbe, text), nonce), true);
    await page.locator('#group-search').press('Control+a');
    await page.keyboard.type('operator edit');
    assert.deepEqual(await page.evaluate(() => [window.groupProbeFixture.restore(window.heldGroupProbe), document.querySelector('#group-search').value]),
      [false, 'operator edit']);
  });
  await t.test('honors a cancelled beforeinput without forcing a write', async t => {
    const page = await install(t, input);
    const refused = await page.evaluate(text => {
      const search = document.querySelector('#group-search');
      search.addEventListener('beforeinput', event => event.preventDefault());
      return [window.groupProbeFixture.write(window.heldGroupProbe, text), search.value,
        document.activeElement === search, window.editEvents];
    }, nonce);
    assert.deepEqual(refused, [false, '', false, [['beforeinput', 'group-search', 'insertText', '']]]);
  });
  await t.test('never writes again once the capture session or actual editor has changed', async t => {
    const page = await install(t, input);
    assert.equal(await page.evaluate(text => window.groupProbeFixture.write(window.heldGroupProbe, text), nonce), true);
    assert.deepEqual(await page.evaluate(() => {
      const held = window.heldGroupProbe;
      window.__zhikeWsCaptureSession = 'different-synthetic-account-session';
      const replacement = document.createElement('input');
      replacement.id = 'group-search';
      replacement.value = 'different session text';
      held.editor.replaceWith(replacement);
      return [window.groupProbeFixture.restore(held), replacement.value];
    }), [false, 'different session text']);
  });
});

test('Chinese unread decoration does not disguise group names or prevent opened group verification', groupTimeout, async t => {
  const groups = [
    { jid:'12035552101@g.us', name:'A-560 -Blue-Chip-Equities', source:'label' },
    { jid:'12035552102@g.us', name:'560', source:'badge' },
    { jid:'12035552103@g.us', name:'22条未读消息讨论组', source:'literal' },
    { jid:'12035552104@g.us', name:'A-561 -Changed-Row', source:'recycled' },
  ];
  const page = await fixture(t, `<style>
    #side {width:420px} #pane-side {min-height:110px} [role="row"] {height:26px}
    [role="gridcell"] {height:26px} #main {min-height:100px}
    </style><section id="side"><input role="searchbox" placeholder="搜索群组对话"><div role="toolbar" aria-label="Chat filters">
      <button id="all-filter" data-tab="3" aria-selected="false">所有</button>
      <button id="pill-label-filter-2" data-tab="3" aria-selected="true">群组 14</button>
    </div><div id="pane-side"></div></section>`);
  await page.evaluate(groupRows => {
    window.visits = [];
    const all = document.querySelector('#all-filter');
    const groups = document.querySelector('#pill-label-filter-2');
    const list = document.querySelector('#pane-side');
    const change = selected => {
      all.setAttribute('aria-selected', String(!selected));
      groups.setAttribute('aria-selected', String(selected));
      document.querySelector('[role="searchbox"]').placeholder = selected ? '搜索群组对话' : '搜索或开始新聊天';
      if (!selected) { list.innerHTML = '<div role="row"><div role="gridcell">All list</div></div>'; return; }
      list.replaceChildren();
      groupRows.forEach(({ jid, name, source }, index) => {
        const row = document.createElement('div');
        row.setAttribute('role', 'row');
        row.setAttribute('aria-rowindex', String(index + 1));
        const title = source === 'label' ? '' : source === 'badge'
          ? `<span data-testid="cell-frame-title"><span aria-label="21条未读消息">21条未读消息</span>${name}</span>`
          : `<span data-testid="cell-frame-title"><span dir="auto" title="${name}">${name}</span></span>`;
        row.innerHTML = `<div role="gridcell"><div role="button" tabindex="0" id="group-${index}"
          aria-label="${22 - index}条未读消息${name}">${title || '<span data-testid="chat-avatar" aria-hidden="true">●</span>'}</div>
          <button data-testid="row-action" aria-label="菜单">⋮</button></div>`;
        if (source === 'label') row.setAttribute('aria-label', `22条未读消息${name}`);
        row.querySelector('[data-testid="row-action"]').addEventListener('click', () => window.visits.push('menu'));
        row.querySelector('[tabindex="0"]').addEventListener('click', event => {
          const control = event.currentTarget;
          window.visits.push(source);
          list.querySelector('[aria-selected="true"]')?.removeAttribute('aria-selected');
          row.setAttribute('aria-selected', 'true');
          control.setAttribute('aria-label', `17条未读消息${name}`);
          if (source === 'label') {
            row.setAttribute('aria-label', `17条未读消息${name}`);
            setTimeout(() => { control.setAttribute('aria-label', name); row.setAttribute('aria-label', name); }, 100);
            document.querySelector('#group-2').setAttribute('aria-label', `18条未读消息${groupRows[2].name}`);
          }
          if (source === 'badge') {
            control.querySelector('[data-testid="cell-frame-title"] > span').remove();
          }
          if (source === 'recycled') {
            control.querySelector('[dir="auto"]').setAttribute('title', 'A-562 -Different-Row');
            control.querySelector('[dir="auto"]').textContent = 'A-562 -Different-Row';
          }
          const main = document.createElement('section');
          main.id = 'main';
          main.innerHTML = `<header data-is-group="true" data-group-id="${jid}"><span data-testid="conversation-info-header-chat-title">${name}</span></header>
            <div data-testid="conversation-panel-messages">${source !== 'label' ? `
              <div class="message-in" data-id="false_${jid}_FIRST${index}_12020000001@lid"></div>
              <div class="message-out" data-id="true_${jid}_SECOND${index}"></div>` : ''}</div>`;
          document.querySelector('#main')?.remove();
          document.body.appendChild(main);
        });
        list.appendChild(row);
      });
    };
    all.addEventListener('click', () => change(false));
    groups.addEventListener('click', () => change(true));
    change(true);
  }, groups);
  const initial = await result(page);
  assert.deepEqual(initial.unverifiedGroupNames, groups.map(group => group.name));
  assert.deepEqual(await page.evaluate(() => [window.visits, window.packets]), [[], []]);
  await page.waitForFunction(() => window.__zhikeWsBackgroundTick().groupDiscovery?.state === 'complete');
  const token = randomUUID().replaceAll('-', '');
  const handle = await page.waitForFunction(key => {
    const value = window.__zhikeWsDiscoverGroupFilter(key, true);
    return value.switchPending ? false : value;
  }, token, { polling:120, timeout:24000 });
  const verified = await handle.jsonValue();
  await handle.dispose();
  assert.deepEqual(await page.evaluate(() => window.visits), ['label', 'badge', 'literal', 'recycled']);
  const packets = await page.evaluate(key => window.packets.filter(packet => packet.groupFilterToken === key), token);
  assert.deepEqual(verified.groupConversations.map(row => [row.groupJid, row.displayName]), [
    [groups[0].jid, groups[0].name], [groups[1].jid, groups[1].name], [groups[2].jid, groups[2].name],
  ]);
  assert.equal(verified.groupDiscovery.verifiedGroupCount, 3);
  assert.equal(verified.groupDiscovery.verification.unverifiedPaneRows, 1);
  assert.deepEqual(verified.groupDiscovery.verification.reasons,
    { actionUnconfirmed:1, paneUnconfirmed:0, identityMissing:0, identityConflict:0, evidenceUnstable:0 });
  await assertManualGroupsPersisted(t, packets, groups.slice(0, 3).map(group => group.jid));
});

test('Explicit dedicated verification reselects Groups and verifies fourteen unnamed peers across list windows', groupTimeout, async t => {
  const jids = Array.from({ length:14 }, (_, index) => `12035552${String(index + 1).padStart(3, '0')}@g.us`);
  const page = await fixture(t, `<style>
    #side {width:420px} #pane-side {max-height:195px;overflow-y:auto} [role="row"] {height:26px}
    [role="gridcell"] {display:flex;justify-content:space-between} #main {min-height:100px}
    </style><section id="side"><div role="toolbar" aria-label="Chat filters">
      <button id="all-filter" data-tab="3" aria-selected="false">所有</button>
      <button id="pill-label-filter-2" data-tab="3" aria-selected="true">群组 14</button>
    </div><div id="group-results"><div id="pane-side">
      <div role="row"><div role="gridcell"><span data-testid="cell-frame-title">Synthetic All list decoy</span></div></div>
    </div></div></section>`);
  await page.evaluate(keys => {
    window.visits = [];
    window.nestedClicks = 0;
    const all = document.querySelector('#all-filter');
    const groups = document.querySelector('#pill-label-filter-2');
    const list = document.querySelector('#pane-side');
    const groupInput = document.createElement('input');
    groupInput.setAttribute('role', 'searchbox');
    const change = key => {
      const readingGroups = key === 'groups';
      all.setAttribute('aria-selected', String(!readingGroups));
      groups.setAttribute('aria-selected', String(readingGroups));
      list.replaceChildren();
      groupInput.setAttribute('placeholder', readingGroups ? '搜索群组对话' : '搜索或开始新聊天');
      document.querySelector('#side').prepend(groupInput);
      const signedRows = [...keys.slice(0, 2), null, ...keys.slice(2)];
      signedRows.forEach((jid, index) => {
        const row = document.createElement('div');
        row.setAttribute('role', 'row');
        row.setAttribute('aria-rowindex', String(index + 1));
        if (!jid) row.setAttribute('data-chat-type', 'direct');
        const title = `<span data-testid="cell-frame-title">${jid ? 'Synthetic identical title' : 'Synthetic private title'}</span>`;
        row.innerHTML = `<div role="gridcell">${index === 8 ? `<div role="button" tabindex="0">${title}</div>` : title}
          <button data-testid="row-action" aria-label="menu">⋮</button>${index % 2 ? '<span data-testid="unread-count" aria-label="2 unread messages">2</span>' : ''}</div>`;
        list.appendChild(row);
        row.querySelector('[data-testid="row-action"]').addEventListener('click', event => { event.stopPropagation(); window.nestedClicks++; });
        (row.querySelector('[role="button"][tabindex]') || row.querySelector('[role="gridcell"]')).addEventListener('click', () => {
          window.visits.push(jid ? index : 'private');
          if (!jid) return;
          list.querySelector('[aria-selected="true"]')?.removeAttribute('aria-selected');
          row.setAttribute('aria-selected', 'true');
          const hydratePane = () => {
            const main = document.createElement('section');
            main.id = 'main';
            const title = index === 3 ? 'Synthetic conflicting title' : index === 7 ? 'WhatsApp' : 'Synthetic identical title';
            main.innerHTML = `<header data-is-group="true"><span data-testid="conversation-info-header-chat-title">${title}</span></header><div data-testid="conversation-panel-messages">
              <div class="message-in" data-id="false_${jid}_M${index}first_12020000001@lid">Synthetic sensitive body</div>
              <div class="message-out" data-id="true_${jid}_M${index}second">Synthetic sensitive body</div></div>`;
            document.querySelector('#main')?.remove();
            document.body.appendChild(main);
          };
          if (index === 4) setTimeout(hydratePane, 1550);
          else hydratePane();
        });
      });
    };
    all.addEventListener('click', () => change('all'));
    groups.addEventListener('click', () => change('groups'));
    change('groups');
  }, jids);
  const token = randomUUID().replaceAll('-', '');
  const resultHandle = await page.waitForFunction(key => {
    const value = window.__zhikeWsDiscoverGroupFilter(key, true);
    return value.switchPending ? false : value;
  }, token, { polling:120, timeout:24000 });
  const scan = await resultHandle.jsonValue();
  await resultHandle.dispose();
  assert.equal(scan.coverage, 'page-list-limit');
  assert.equal(scan.groupDiscovery.state, 'awaiting-commit');
  assert.deepEqual(scan.groupDiscovery.verification, { visitedRows:14, unconfirmedTypeRows:1, unverifiedPaneRows:0, limited:false });
  assert.deepEqual(scan.groupConversations.map(row => row.groupJid), jids);
  const noTitle = new Set([jids[2], jids[6]]);
  for (const row of scan.groupConversations) {
    assert.equal(row.displayName, noTitle.has(row.groupJid) ? row.groupJid : 'Synthetic identical title');
    assert.equal(row.identityEvidence, noTitle.has(row.groupJid) ? 'opened-pane-message-quorum' : 'opened-pane-message-quorum-titled');
  }
  const outcome = await page.evaluate(key => ({ visits:window.visits, nestedClicks:window.nestedClicks,
    filters:window.clicks.filter(id => id === 'all-filter' || id === 'pill-label-filter-2'),
    packets:window.packets.filter(packet => packet.groupFilterToken === key), restore:document.querySelector('#pill-label-filter-2').getAttribute('aria-selected'),
    scroll:document.querySelector('#pane-side').scrollTop }), token);
  assert.deepEqual(outcome.visits, Array.from({ length:15 }, (_, index) => index).filter(index => index !== 2));
  assert.equal(outcome.nestedClicks, 0);
  assert.deepEqual(outcome.filters, ['all-filter', 'pill-label-filter-2']);
  assert.equal(outcome.restore, 'true');
  assert.equal(outcome.scroll, 0);
  assert.ok(outcome.packets.length > 0);
  assert.doesNotMatch(JSON.stringify({ scan, packets:outcome.packets }), /Synthetic (?:private title|conflicting title|sensitive body)|12020000001/);
  await assertManualGroupsPersisted(t, outcome.packets, jids);
});

test('Repeated explicit verification advances past the first batch of recycled rows with no sidebar identities', groupTimeout, async t => {
  const jids = Array.from({ length:25 }, (_, index) => `12035553${String(index + 1).padStart(3, '0')}@g.us`);
  const page = await fixture(t, `<style>
    #side { width:400px } #pane-side { height:140px; overflow-y:auto; overflow-anchor:none }
    #extent { position:relative } [role="row"] { position:absolute; width:100%; height:28px }
    [role="gridcell"] { height:100% } #main { min-height:100px }
    </style><section id="side"><div role="tablist">
    <button role="tab" aria-selected="false" id="all-filter">All</button>
    <button role="tab" aria-selected="true" aria-controls="pane-side" id="pill-label-filter-2">Groups</button>
    <button role="tab" aria-selected="false">Unread</button></div>
    <div id="pane-side" role="tabpanel" aria-labelledby="pill-label-filter-2"><div id="extent"></div></div></section>`);
  await page.evaluate(keys => {
    const list = document.querySelector('#pane-side');
    const extent = document.querySelector('#extent');
    const positions = new WeakMap();
    const slots = Array.from({ length:6 }, () => {
      const row = document.createElement('div');
      row.setAttribute('role', 'row');
      row.innerHTML = `<div role="gridcell"><span data-testid="cell-frame-title">Synthetic same title</span></div>`;
      extent.append(row);
      return row;
    });
    extent.style.height = keys.length * 28 + 'px';
    window.visits = [];
    let selected = -1;
    const render = () => {
      const start = Math.floor(list.scrollTop / 28);
      slots.forEach((row, slot) => {
        const index = start + slot;
        positions.set(row, index);
        row.hidden = index >= keys.length;
        row.style.top = index * 28 + 'px';
        if (index === selected) row.setAttribute('aria-selected', 'true');
        else row.removeAttribute('aria-selected');
      });
    };
    for (const row of slots) row.firstElementChild.addEventListener('click', () => {
      selected = positions.get(row);
      const jid = keys[selected];
      window.visits.push(jid);
      render();
      document.querySelector('#main')?.remove();
      const pane = document.createElement('section');
      pane.id = 'main';
      pane.innerHTML = `<header data-is-group="true"><span data-testid="conversation-info-header-chat-title">Synthetic same title</span></header>
        <div data-testid="conversation-panel-messages"><div class="message-in" data-id="false_${jid}_First${selected}">Synthetic body</div>
        <div class="message-out" data-id="true_${jid}_Second${selected}">Synthetic body</div></div>`;
      document.body.append(pane);
    });
    list.addEventListener('scroll', render);
    render();
  }, jids);

  const found = new Set();
  for (let batch = 0; batch < 3 && found.size < jids.length; batch++) {
    const token = randomUUID().replaceAll('-', '');
    const scrollBefore = await page.locator('#pane-side').evaluate(list => list.scrollTop);
    const handle = await page.waitForFunction(key => {
      const output = window.__zhikeWsDiscoverGroupFilter(key, true);
      return output.switchPending ? false : output;
    }, token, { polling:120, timeout:18000 });
    const scan = await handle.jsonValue();
    await handle.dispose();
    assert.equal(scan.coverage, 'page-list-limit');
    assert.ok(scan.groupDiscovery.verification.visitedRows <= 16);
    const previousCount = found.size;
    for (const row of scan.groupConversations) found.add(row.groupJid);
    assert.ok(found.size > previousCount, 'each additional explicit batch must reach a new peer');
    if (found.size < jids.length) assert.equal(scan.groupDiscovery.verification.limited, true);
    const packets = await page.evaluate(key => window.packets.filter(packet => packet.groupFilterToken === key), token);
    assert.deepEqual(packets.flatMap(packet => packet.conversations?.map(row => row.conversationKey) || []),
      scan.groupConversations.map(row => row.groupJid));
    assert.ok(packets.every(packet => packet.scanId === scan.groupDiscovery.scanId && !packet.messages.length));
    assert.equal(await page.locator('#pane-side').evaluate(list => list.scrollTop), scrollBefore);
    assert.equal(await page.locator('#pane-side [data-chat-id], #pane-side [data-jid], #pane-side [aria-rowindex]').count(), 0);
    await page.evaluate(key => window.__zhikeWsCancelGroupFilter(key), token);
  }
  assert.deepEqual([...found].sort(), [...jids].sort());
  const visits = await page.evaluate(() => window.visits);
  assert.ok(visits.every(jid => jids.includes(jid)));
  await page.evaluate(() => window.__zhikeWsBackgroundTick());
  assert.deepEqual(await page.evaluate(() => window.visits), visits);
  assert.deepEqual(await page.evaluate(key => {
    window.__zhikeWsCaptureSession = 'retired-collector-session';
    return window.__zhikeWsDiscoverGroupFilter(key, true);
  }, randomUUID().replaceAll('-', '')), { supported:false, reason:'group-filter-unavailable' });
  assert.deepEqual(await page.evaluate(() => window.visits), visits);
});

test('Explicit group visits reusing a pane require a selection transfer and fresh title and message owners', groupTimeout, async t => {
  const peers = Array.from({ length:6 }, (_, i) => `1203557290${i}@g.us`);
  const title = 'Same synthetic group title';
  const page = await fixture(t, `<aside id="side"><input id="field" placeholder="Search group chats">
    ${groupControls('groups')}<div id="pane-side"></div></aside>`);
  await page.evaluate(({ rows, peers, title }) => {
    const list = document.querySelector('#pane-side');
    const all = document.querySelector('#all-filter');
    const groups = document.querySelector('#pill-label-filter-2');
    const show = inGroups => {
      all.setAttribute('aria-selected', String(!inGroups));
      groups.setAttribute('aria-selected', String(inGroups));
      document.querySelector('#field').placeholder = inGroups ? 'Search group chats' : 'Search or start a new chat';
      list.innerHTML = inGroups ? rows : '<div role="row" data-chat-type="direct"><div role="gridcell">Direct decoy</div></div>';
      if (!inGroups) return;
      Array.from(list.children).forEach((row, index) => row.querySelector('[role="gridcell"]').addEventListener('click', () => {
        list.querySelector('[aria-selected="true"]')?.removeAttribute('aria-selected');
        row.setAttribute('aria-selected', 'true');
        if (!document.querySelector('#main')) document.body.insertAdjacentHTML('beforeend',
          '<section id="main"><header></header><div data-testid="conversation-panel-messages"></div></section>');
        const header = document.querySelector('#main header');
        const messages = document.querySelector('#main [data-testid="conversation-panel-messages"]');
        // A retained same-name header alone cannot attest a switch. Recycling
        // a message element or a message ID also makes the transition ambiguous.
        if (index !== 2) header.innerHTML = `<span data-testid="conversation-info-header-chat-title">${title}</span>`;
        const firstId = index === 4 ? 'MSG3A' : `MSG${index}A`;
        if (index === 3) {
          messages.firstElementChild.dataset.id = `false_${peers[index]}_${firstId}`;
          messages.lastElementChild.dataset.id = `true_${peers[index]}_MSG${index}B`;
        } else {
          messages.innerHTML = `<div class="message-in" data-id="false_${peers[index]}_${firstId}">Fixture</div>
            <div class="message-out" data-id="true_${peers[index]}_MSG${index}B">Fixture</div>`;
        }
      }));
    };
    all.onclick = () => show(false);
    groups.onclick = () => show(true);
    show(true);
  }, { peers, title, rows:peers.map(() => titleRow(title)).join('') });
  const token = randomUUID().replaceAll('-', '');
  const handle = await page.waitForFunction(key => {
    const value = window.__zhikeWsDiscoverGroupFilter(key, true);
    return value.switchPending ? false : value;
  }, token, { polling:120, timeout:25000 });
  const scan = await handle.jsonValue();
  await handle.dispose();
  assert.equal(scan.groupDiscovery.verification.visitedRows, peers.length);
  assert.equal(scan.groupDiscovery.verification.unverifiedPaneRows, 3);
  assert.deepEqual(scan.groupConversations.map(group => [group.groupJid, group.displayName]),
    [peers[0], peers[1], peers[5]].map(peer => [peer, title]));
});

test('Explicit group verification can proceed past a pane with fewer than two message witnesses', groupTimeout, async t => {
  const peers = ['12035552601@g.us', '12035552602@g.us', '12035552603@g.us'];
  const pane = (index, peer, count) => `<section id="main"><header data-is-group="true">
    <span data-testid="conversation-info-header-chat-title">Synthetic group ${index}</span></header>
    <div data-testid="conversation-panel-messages">${Array.from({ length:count }, (_, witness) =>
      `<div class="message-in" data-id="false_${peer}_M${index}W${witness}">Synthetic message body</div>`).join('')}</div></section>`;
  const page = await fixture(t, `<aside id="side"><input id="fixture-search" placeholder="Search group chats">
    ${groupControls('groups')}<div id="pane-side"></div></aside>${pane(0, '12035552609@g.us', 1)}`);
  await page.evaluate(({ rows, panes, stale }) => {
    window.visits = [];
    const input = document.querySelector('#fixture-search');
    const all = document.querySelector('#all-filter');
    const groups = document.querySelector('#pill-label-filter-2');
    const list = document.querySelector('#pane-side');
    const change = mode => {
      all.setAttribute('aria-selected', String(mode === 'all'));
      groups.setAttribute('aria-selected', String(mode === 'groups'));
      input.placeholder = mode === 'groups' ? 'Search group chats' : 'Search or start a new chat';
      list.innerHTML = mode === 'groups' ? rows : '<div role="row" data-chat-type="direct"><div role="gridcell">Private decoy</div></div>';
      const select = (row, index) => {
        window.visits.push(index);
        list.querySelector('[aria-selected="true"]')?.removeAttribute('aria-selected');
        row.setAttribute('aria-selected', 'true');
        const prior = document.querySelector('#main');
        if (index === 4) {
          // A weak predecessor must not make an in-place, unattributed recast
          // of its own header and message lane sufficient evidence.
          prior.querySelector('header span').textContent = 'Synthetic group 5';
          prior.querySelector('[data-testid="conversation-panel-messages"]').innerHTML = stale;
        } else {
          prior.insertAdjacentHTML('afterend', panes[index]);
          prior.remove();
        }
      };
      Array.from(list.querySelectorAll('[role="row"]')).forEach((row, index) =>
        row.querySelector('[role="gridcell"]').addEventListener('click', () => select(row, index)));
    };
    all.addEventListener('click', () => change('all'));
    groups.addEventListener('click', () => change('groups'));
    change('groups');
  }, { rows:Array.from({length:5}, (_, index) => titleRow(`Synthetic group ${index + 1}`)).join(''),
    panes:[pane(1, peers[0], 2), pane(2, '', 0), pane(3, peers[1], 2), pane(4, '', 0)], stale:
      `<div class="message-in" data-id="true_${peers[2]}_STALL1"></div><div class="message-out" data-id="false_${peers[2]}_STALL2"></div>` });
  const token = randomUUID().replaceAll('-', '');
  const handle = await page.waitForFunction(key => {
    const value = window.__zhikeWsDiscoverGroupFilter(key, true);
    return value.switchPending ? false : value;
  }, token, { polling:120, timeout:20000 });
  const scan = await handle.jsonValue();
  await handle.dispose();
  assert.equal(scan.coverage, 'page-list-limit');
  assert.deepEqual(scan.groupDiscovery.verification, { visitedRows:5, unconfirmedTypeRows:0, unverifiedPaneRows:3, limited:false,
    reasons:{ actionUnconfirmed:0, paneUnconfirmed:1, identityMissing:2, identityConflict:0, evidenceUnstable:0 } });
  assert.deepEqual(scan.groupConversations.map(row => [row.groupJid, row.displayName, row.identityEvidence]), [
    [peers[0], 'Synthetic group 1', 'opened-pane-message-quorum-titled'],
    [peers[1], 'Synthetic group 3', 'opened-pane-message-quorum-titled'],
  ]);
  const actual = await page.evaluate(key => ({ visits:window.visits, packets:window.packets.filter(packet => packet.groupFilterToken === key) }), token);
  assert.deepEqual(actual.visits, [0, 1, 2, 3, 4]);
  assert.doesNotMatch(JSON.stringify(actual.packets), /12035552603|12035552609|Synthetic message body|STALL[12]/);
  await assertManualGroupsPersisted(t, actual.packets, peers.slice(0, 2));
});

test('Explicit group verification follows only the proven nested chat action selection', { timeout:55000 }, async t => {
  const peers = ['12035552621@g.us', '12035552622@g.us'];
  const title = '同名合成群组';
  for (const mode of ['selected', 'focus-only', 'conflicting-selection', 'private-competing-selection', 'replaced-action', 'recycled-position']) {
    await t.test(mode, async t => {
      const row = index => `<div role="row" aria-rowindex="${index + 1}"${mode === 'private-competing-selection' && index === 1 ? ' data-chat-type="direct"' : ''}><div role="gridcell">
        <div role="button" tabindex="0" data-fixture-action="${index}" aria-label="5 条未读消息，${title}">
          <span data-testid="cell-frame-title">${title}</span><span data-testid="unread-count">5</span></div></div></div>`;
      const page = await fixture(t, `<aside id="side" style="width:420px"><input placeholder="搜索群组对话">
        <div role="tablist"><button role="tab" aria-selected="false">所有</button>
          <button role="tab" aria-selected="false">未读</button>
          <button id="groups-tab" role="tab" aria-selected="true" aria-controls="groups-panel">群组</button></div>
        <div id="groups-panel" role="tabpanel" aria-labelledby="groups-tab"><div id="pane-side">${peers.map((_, index) => row(index)).join('')}</div></div>
        </aside><section id="main" hidden></section>`);
      await page.evaluate(({ mode, peers, title }) => {
        const list = document.querySelector('#pane-side');
        const conflicting = mode === 'conflicting-selection' || mode === 'private-competing-selection';
        window.visited = [];
        list.addEventListener('click', event => {
          const action = event.target.closest('[data-fixture-action]');
          if (!action) return;
          const index = Number(action.dataset.fixtureAction);
          const peer = peers[index];
          window.visited.push(peer);
          action.focus();
          if (action.getAttribute('aria-label') !== title) action.setAttribute('aria-label', title);
          action.querySelector('[data-testid="unread-count"]')?.remove();
          for (const control of list.querySelectorAll('[data-fixture-action]')) {
            if (conflicting || (mode !== 'focus-only' && control === action)) control.setAttribute('aria-selected', 'true');
            else control.removeAttribute('aria-selected');
          }
          if (mode === 'replaced-action') action.replaceWith(action.cloneNode(true));
          if (mode === 'recycled-position') action.closest('[role="row"]').setAttribute('aria-rowindex', String(index + 101));
          const before = document.querySelector('#main');
          const visit = window.visited.length;
          before.insertAdjacentHTML('afterend', `<section id="main"><header>
            <span data-testid="conversation-info-header-chat-title">${title}</span></header>
            <div data-testid="conversation-panel-messages">
              <div class="message-in" data-id="false_${peer}_AAAA${visit}">Synthetic non-exportable body</div>
              <div class="message-out" data-id="true_${peer}_BBBB${visit}">Synthetic non-exportable body</div></div>
            <div data-testid="group-participants" data-group-id="${peer}"><div data-member-id="1555555097${index}@c.us">Roster member</div></div></section>`);
          before.remove();
        });
      }, { mode, peers, title });
      const token = randomUUID().replaceAll('-', '');
      const handle = await page.waitForFunction(key => {
        const value = window.__zhikeWsDiscoverGroupFilter(key, true);
        return value.switchPending ? false : value;
      }, token, { polling:120, timeout:18000 });
      const scan = await handle.jsonValue();
      await handle.dispose();
      const packets = await page.evaluate(key => window.packets.filter(packet => packet.groupFilterToken === key), token);
      const visits = await page.evaluate(() => window.visited);
      assert.ok(visits.length > 0, 'The explicit action must actually visit the row');
      if (mode === 'private-competing-selection') assert.deepEqual(visits, peers.slice(0, 1), 'The private result must not be clicked');
      if (mode !== 'selected') {
        assert.deepEqual(scan.groupConversations ?? [], []);
        assert.deepEqual(packets.flatMap(packet => packet.conversations || []), []);
        return;
      }
      assert.deepEqual(scan.groupConversations.map(({ groupJid, identityEvidence }) => [groupJid, identityEvidence]),
        peers.map(peer => [peer, 'opened-pane-message-quorum-titled']));
      assert.doesNotMatch(JSON.stringify(packets), /non-exportable|AAAA|BBBB|1555555097/);
      const { accountId, captureSessionId, profile, request } = await assertManualGroupsPersisted(t, packets, peers, { s5Qa:true });
      const chosen = profile.targets.find(target => target.groupJid === peers[0]);
      await page.evaluate(({ profile, chosen }) => {
        window.__zhikeWsConfigureGroupMonitor({ profileId:profile.id, enabled:profile.enabled,
          intervalSec:profile.pollIntervalSec, targets:[{ ...chosen, targetId:chosen.id }] });
        window.__zhikeWsGroupMonitorStart();
        window.__zhikeWsGroupMonitorTick();
      }, { profile, chosen });
      await page.waitForFunction(() => window.packets.some(packet => packet.groupEvents?.length), null, { timeout:6000 });
      const monitored = await page.evaluate(() => window.packets.filter(packet => packet.groupEvents?.length));
      assert.deepEqual(monitored.flatMap(packet => packet.groupEvents.map(event => [event.groupJid, event.memberId, event.type])),
        [[peers[0], '15555550970', 'observed']]);
      const [packet] = monitored;
      assert.equal(packet.accountId, accountId);
      assert.equal(packet.captureSessionId, captureSessionId);
      assert.equal(packet.targetGrantEpoch, chosen.targetGrantEpoch);
      const { authority } = await request('/api/ws/ingest/authority', { action:'acquire', accountId, sessionId:captureSessionId,
        modulePurpose:'group-monitor', kind:'group-members', conversationKey:chosen.groupJid, profileId:profile.id,
        targetId:chosen.id, targetGrantEpoch:chosen.targetGrantEpoch }, true);
      const { scan:membershipScan } = await request('/api/ws/ingest/scan', { ...authority, scanId:'nested-action-member-observation' }, true);
      const { receipt } = await request('/api/ws/ingest/batch', { ...membershipScan, packetId:randomUUID(),
        protocol:'zhike.ws.ingest.batch.v2', connectorId:'desktop-webview2', scope:'background-collector', capturedAt:packet.capturedAt,
        chunkCount:1, chunkIndex:0, final:true, messages:[], checkpoints:[], groupEvents:packet.groupEvents.map(event => ({ ...event, accountId })) }, true);
      assert.deepEqual(receipt.acknowledgedEventIds, packet.groupEvents.map(event => event.sourceEventId));
      const url = `/api/ws/group-manager/members?accountId=${accountId}&groupJid=`;
      assert.deepEqual((await request(url + peers[0])).members.map(row => [row.memberJid, row.status, row.customerLinkStatus]),
        [['15555550970', 'active', 'unlinked']]);
      assert.deepEqual((await request(url + peers[1])).members, []);
      assert.deepEqual((await request('/api/state')).customers, []);
    });
  }
});

test('Explicit dedicated verification admits only a fresh owning header JID when messages are sparse', groupTimeout, async t => {
  const peers = Array.from({ length:5 }, (_, index) => `1203555261${index}@g.us`);
  const title = 'Synthetic identical title';
  const page = await fixture(t, `<aside id="side"><input id="fixture-search" placeholder="Search group chats">
    ${groupControls('groups')}<div id="pane-side"></div></aside>`);
  await page.evaluate(({ keys, rows, title }) => {
    const input = document.querySelector('#fixture-search');
    const all = document.querySelector('#all-filter');
    const groups = document.querySelector('#pill-label-filter-2');
    const list = document.querySelector('#pane-side');
    window.visits = [];
    const change = mode => {
      all.setAttribute('aria-selected', String(mode === 'all'));
      groups.setAttribute('aria-selected', String(mode === 'groups'));
      input.placeholder = mode === 'groups' ? 'Search group chats' : 'Search or start a new chat';
      list.innerHTML = mode === 'groups' ? rows : '<div role="row" data-chat-type="direct"><div role="gridcell">Synthetic private</div></div>';
      Array.from(list.querySelectorAll('[role="row"]')).forEach((row, index) => {
        row.querySelector('[role="gridcell"]').addEventListener('click', () => {
          window.visits.push(index);
          list.querySelector('[aria-selected="true"]')?.removeAttribute('aria-selected');
          row.setAttribute('aria-selected', 'true');
          const identity = index === 2 ? keys[1] : keys[index];
          const headerIdentity = index === 4 ? '' : ` data-group-id="${identity}"`;
          const nestedIdentity = index === 4 ? ` data-chat-id="${identity}" data-testid="conversation-info-header"` : '';
          const messagePeer = index === 3 ? '15555552699@lid' : identity;
          const message = index === 1 || index === 3
            ? `<div class="message-in" data-id="false_${messagePeer}_SYNTHETIC${index}">Synthetic unpublished body</div>` : '';
          document.querySelector('#main')?.remove();
          document.body.insertAdjacentHTML('beforeend', `<section id="main"><header${headerIdentity}>
            <div${nestedIdentity}><span data-testid="conversation-info-header-chat-title">${title}</span></div></header>
            <div data-testid="conversation-panel-messages">${message}</div>
            <div data-testid="group-participants" data-group-id="${identity}"><div data-member-id="15555552655@c.us">Synthetic member</div></div>
            </section>`);
        });
      });
    };
    all.addEventListener('click', () => change('all'));
    groups.addEventListener('click', () => change('groups'));
    change('groups');
  }, { keys:peers, rows:peers.map(() => titleRow(title)).join(''), title });
  const token = randomUUID().replaceAll('-', '');
  const handle = await page.waitForFunction(key => {
    const value = window.__zhikeWsDiscoverGroupFilter(key, true);
    return value.switchPending ? false : value;
  }, token, { polling:120, timeout:22000 });
  const scan = await handle.jsonValue();
  await handle.dispose();
  assert.deepEqual(scan.groupDiscovery.verification, { visitedRows:5, unconfirmedTypeRows:0, unverifiedPaneRows:3, limited:false,
    reasons:{ actionUnconfirmed:0, paneUnconfirmed:2, identityMissing:0, identityConflict:1, evidenceUnstable:0 } });
  assert.deepEqual(scan.groupConversations.map(row => [row.groupJid, row.displayName, row.identityEvidence]),
    peers.slice(0, 2).map(jid => [jid, title, 'opened-pane-owned-header-titled']));
  const outcome = await page.evaluate(key => ({ visits:window.visits, packets:window.packets.filter(packet => packet.groupFilterToken === key) }), token);
  assert.deepEqual(outcome.visits, [0, 1, 2, 3, 4]);
  assert.doesNotMatch(JSON.stringify(outcome.packets), /Synthetic unpublished body|Synthetic member|15555552699|1203555261[234]/);
  const { request, accountId, captureSessionId, profile, receipt } = await assertManualGroupsPersisted(t, outcome.packets, peers.slice(0, 2), { s5Qa:true });
  const { groups } = await request(`/api/ws/accounts/${accountId}/groups`);
  assert.deepEqual(groups.map(group => [group.groupJid, group.verifiedName, group.identityEvidence, group.completeness]).sort(),
    peers.slice(0, 2).map(jid => [jid, title, 'opened-pane-owned-header', 'partial']));
  const [target] = profile.targets;
  await page.evaluate(({ profile, receipt }) => {
    window.__zhikeWsAcknowledgeCatalog(receipt.scanId);
    document.querySelectorAll('#pane-side [role="gridcell"]')[1].click();
    window.__zhikeWsConfigureGroupMonitor({ profileId:profile.id, enabled:profile.enabled,
      targets:profile.targets.map(row => ({ ...row, targetId:row.id })) });
    window.__zhikeWsGroupMonitorStart();
    window.__zhikeWsGroupMonitorTick();
  }, { profile, receipt });
  const member = await page.waitForFunction(() => window.packets.find(packet => packet.groupEvents?.length), undefined, { timeout:8000 });
  const observation = await member.jsonValue();
  await member.dispose();
  assert.deepEqual(await page.evaluate(() => window.visits), [0, 1, 2, 3, 4, 1, 0]);
  assert.equal(observation.monitorBindingToken, token);
  assert.equal(observation.targetGrantEpoch, target.targetGrantEpoch);
  assert.deepEqual(observation.groupEvents.map(event => [event.groupJid, event.memberId, event.type]), [[peers[0], '15555552655', 'observed']]);
  const { authority } = await request('/api/ws/ingest/authority', { action:'acquire', accountId, sessionId:captureSessionId, modulePurpose:'group-monitor',
    kind:'group-members', conversationKey:peers[0], profileId:profile.id, targetId:target.id, targetGrantEpoch:target.targetGrantEpoch }, true);
  const { scan:memberScan } = await request('/api/ws/ingest/scan', { ...authority, scanId:randomUUID() }, true);
  const committed = await request('/api/ws/ingest/batch', { ...memberScan, protocol:'zhike.ws.ingest.batch.v2', packetId:randomUUID(),
    connectorId:'desktop-webview2', scope:'background-collector', capturedAt:observation.capturedAt, chunkCount:1, chunkIndex:0, final:true,
    messages:[], checkpoints:[], groupEvents:observation.groupEvents.map(event => ({ ...event, accountId, eventAt:event.eventAt || null })) }, true);
  assert.deepEqual(committed.receipt.acknowledgedEventIds, observation.groupEvents.map(event => event.sourceEventId));
});

test('Fresh header verification keeps JIDs when two titles conflict or a title belongs to a header action', groupTimeout, async t => {
  const jids = ['12035552701@g.us', '12035552702@g.us', '12035552703@g.us'];
  const rows = [
    { jid:jids[0], title:'First witnessed title' }, { jid:jids[1], title:'Corroborated title' },
    { jid:jids[0], title:'Conflicting title' }, { jid:jids[2], title:'Unbound action title', action:true },
  ];
  const page = await fixture(t, `<aside id="side"><input placeholder="Search group chats">
    ${groupControls('groups')}<div id="pane-side"></div></aside>`);
  await page.evaluate(groupRows => {
    const all = document.querySelector('#all-filter');
    const groups = document.querySelector('#pill-label-filter-2');
    const input = document.querySelector('#side > input');
    const list = document.querySelector('#pane-side');
    const setFilter = showGroups => {
      all.setAttribute('aria-selected', String(!showGroups));
      groups.setAttribute('aria-selected', String(showGroups));
      input.placeholder = showGroups ? 'Search group chats' : 'Search or start a new chat';
      list.innerHTML = !showGroups ? '<div role="row"><div role="gridcell">Other chat</div></div>'
        : groupRows.map(({ jid, title, action }) => `<div role="row"${action ? ` data-group-id="${jid}"` : ''}>
          <div role="gridcell"><span data-testid="cell-frame-title">${title}</span></div></div>`).join('');
      if (!showGroups) return;
      Array.from(list.querySelectorAll('[role="row"]')).forEach((row, index) => row.querySelector('[role="gridcell"]').addEventListener('click', () => {
        const { jid, title, action } = groupRows[index];
        list.querySelector('[aria-selected="true"]')?.removeAttribute('aria-selected');
        row.setAttribute('aria-selected', 'true');
        const shownTitle = `<span data-testid="conversation-info-header-chat-title">${title}</span>`;
        document.querySelector('#main')?.remove();
        document.body.insertAdjacentHTML('beforeend', `<section id="main"><header data-group-id="${jid}">
          ${action ? `<button data-testid="header-action" aria-haspopup="menu">${shownTitle}</button>` : shownTitle}</header>
          <div data-testid="conversation-panel-messages"></div></section>`);
      }));
    };
    all.addEventListener('click', () => setFilter(false));
    groups.addEventListener('click', () => setFilter(true));
    setFilter(true);
  }, rows);
  const token = randomUUID().replaceAll('-', '');
  const handle = await page.waitForFunction(key => {
    const value = window.__zhikeWsDiscoverGroupFilter(key, true);
    return value.switchPending ? false : value;
  }, token, { polling:120, timeout:22000 });
  const scan = await handle.jsonValue();
  await handle.dispose();
  assert.deepEqual(scan.groupConversations.map(row => [row.groupJid, row.displayName, row.identityEvidence]), [
    [jids[0], jids[0], 'opened-pane-owned-header'], [jids[1], rows[1].title, 'opened-pane-owned-header-titled'],
    [jids[2], jids[2], 'opened-pane-owned-header'],
  ]);
  const packets = await page.evaluate(key => window.packets.filter(packet => packet.groupFilterToken === key), token);
  assert.doesNotMatch(JSON.stringify(packets), /First witnessed title|Conflicting title|Unbound action title/);
  await assertManualGroupsPersisted(t, packets, jids);
});

test('Explicit group verification rejects a dormant same-name pane unless its row already owns the JID', groupTimeout, async t => {
  const stalePeer = '12035552720@g.us';
  const newPeer = '12035552721@g.us';
  const title = 'Identical visible group name';
  for (const mode of ['hidden-header', 'hidden-message-quorum', 'independently-bound', 'new-owners']) {
    await t.test(mode, async t => {
      const hasOldQuorum = mode === 'hidden-message-quorum';
      const page = await fixture(t, `<aside id="side"><input placeholder="Search group chats">
        ${groupControls('groups')}<div id="pane-side"></div></aside>
        ${hasOldQuorum ? '<section id="main">Previous placeholder</section>' : ''}
        <section id="main" data-fixture-dormant hidden><header data-group-id="${stalePeer}">
          <span data-testid="conversation-info-header-chat-title">${title}</span></header>
          <div data-testid="conversation-panel-messages">${hasOldQuorum ? `
            <div class="message-in" data-id="false_${stalePeer}_STALE1">Synthetic private body</div>
            <div class="message-out" data-id="true_${stalePeer}_STALE2">Synthetic private body</div>` : ''}</div></section>`);
      await page.evaluate(({ mode, stalePeer, newPeer, title }) => {
        window.visits = 0;
        const all = document.querySelector('#all-filter');
        const groups = document.querySelector('#pill-label-filter-2');
        const input = document.querySelector('#side > input');
        const list = document.querySelector('#pane-side');
        const setFilter = showGroups => {
          all.setAttribute('aria-selected', String(!showGroups));
          groups.setAttribute('aria-selected', String(showGroups));
          input.placeholder = showGroups ? 'Search group chats' : 'Search or start a new chat';
          list.innerHTML = !showGroups ? '<div role="row"><div role="gridcell">Other chat</div></div>'
            : `<div role="row"${mode === 'independently-bound' ? ` data-group-id="${stalePeer}"` : ''}>
                <div role="gridcell"><span data-testid="cell-frame-title">${title}</span></div></div>`;
          if (!showGroups) return;
          list.querySelector('[role="gridcell"]').addEventListener('click', event => {
            window.visits++;
            event.currentTarget.closest('[role="row"]').setAttribute('aria-selected', 'true');
            document.querySelectorAll('#main:not([data-fixture-dormant])').forEach(node => node.remove());
            const old = document.querySelector('[data-fixture-dormant]');
            if (mode === 'new-owners') {
              old.outerHTML = `<section id="main"><header data-group-id="${newPeer}"><span data-testid="conversation-info-header-chat-title">${title}</span></header>
                <div data-testid="conversation-panel-messages"></div></section>`;
            } else old.hidden = false;
          });
        };
        all.addEventListener('click', () => setFilter(false));
        groups.addEventListener('click', () => setFilter(true));
        setFilter(true);
      }, { mode, stalePeer, newPeer, title });
      const token = randomUUID().replaceAll('-', '');
      const handle = await page.waitForFunction(key => {
        const value = window.__zhikeWsDiscoverGroupFilter(key, true);
        return value.switchPending ? false : value;
      }, token, { polling:120, timeout:17000 });
      const scan = await handle.jsonValue();
      await handle.dispose();
      const expected = mode === 'independently-bound' ? [[stalePeer, stalePeer]] : mode === 'new-owners' ? [[newPeer, title]] : [];
      assert.equal(await page.evaluate(() => window.visits), 1);
      assert.deepEqual((scan.groupConversations || []).map(group => [group.groupJid, group.displayName]), expected);
      const emitted = await page.evaluate(key => window.packets.filter(packet => packet.groupFilterToken === key), token);
      assert.deepEqual(emitted.flatMap(packet => packet.conversations.map(row => [row.conversationKey, row.displayName])), expected);
      assert.doesNotMatch(JSON.stringify(emitted), /STALE[12]|Synthetic private body/);
    });
  }
});

async function verifyReusedGroupsSearch(t, searchOnly, allTransition = 'recognized') {
  const peers = ['12035553001@g.us', '12035553002@g.us'];
  const controls = searchOnly ? `<div><span id="all-filter">所有</span><span id="pill-label-filter-2">群组 <span>14</span></span><span>未读 14</span></div>`
    : `<div role="toolbar" aria-label="聊天筛选">
      <button id="all-filter" data-tab="3" aria-selected="false">所有</button>
      <button id="pill-label-filter-2" data-tab="3" aria-selected="true">群组 <span data-testid="unread-count">14</span></button>
      <button data-tab="3" aria-selected="false">未读 14</button>
    </div>`;
  const painted = allTransition === 'painted' || allTransition === 'live-region';
  const searchMarkup = painted ? `<div><div id="official-search" role="textbox" contenteditable="true" style="min-height:22px"></div>
    <div ${allTransition === 'live-region' ? 'role="status"' : 'aria-hidden="true"'} id="search-hint">搜索群组对话</div></div>`
    : '<input id="official-search" type="search" role="searchbox" placeholder="搜索群组对话">';
  const page = await fixture(t, `<style>#results-scroll [role="row"]{height:38px}</style><section id="side" style="width:420px">
    ${searchMarkup}
    ${controls}<div id="pane-side" style="min-height:30px"><div id="results-scroll" role="grid" style="height:95px;overflow:auto">
      ${titleRow('Synthetic same-name group')}${titleRow('Synthetic same-name group')}
      <div role="row" data-chat-type="direct"><div role="gridcell">Synthetic private decoy</div></div>
    </div></div>
  </section>`);
  await page.evaluate(({ jids, allTransition }) => {
    window.visits = [];
    window.searchInput = [];
    const editor = document.querySelector('#official-search');
    const hint = document.querySelector('#search-hint');
    const showHint = text => {
      if (hint) { hint.hidden = !text; hint.textContent = text; }
      else editor.placeholder = text;
    };
    const list = document.querySelector('#pane-side');
    window.originalRows = [...list.querySelectorAll('[role="row"]')];
    document.querySelector('#side').addEventListener('click', event => {
      const button = event.target.closest('#all-filter, #pill-label-filter-2');
      if (!button) return;
      const mode = button.id === 'all-filter' ? 'all' : 'groups';
      const bar = button.parentElement, all = bar.querySelector('#all-filter'), groups = bar.querySelector('#pill-label-filter-2');
      if ((mode === 'all' && allTransition === 'no-selection') || allTransition === 'no-selection-throughout') {
        all.parentElement.querySelectorAll('[aria-selected]').forEach(chip => chip.removeAttribute('aria-selected'));
      } else {
        all.setAttribute('aria-selected', String(mode === 'all'));
        groups.setAttribute('aria-selected', String(mode === 'groups'));
      }
      groups.querySelector('span').textContent = mode === 'all' ? '15' : '14';
      showHint(mode === 'all' ? (allTransition.startsWith('generic') ? '搜索' : '搜索或开始新聊天') : '搜索群组对话');
      if (mode === 'groups' && allTransition === 'generic-inert') list.querySelector('[data-testid="cell-frame-title"]').textContent = 'Unattested replacement title';
      if (allTransition.startsWith('remount')) {
        const next = bar.cloneNode(true);
        bar.replaceWith(next);
        if (allTransition === 'remount-editor') editor.replaceWith(editor.cloneNode(true));
        if (allTransition === 'remount-session') window.__zhikeWsCaptureSession = 'synthetic-replacement-account-session';
        if (allTransition === 'remount-foreign') {
          const wrapper = document.createElement('section');
          next.replaceWith(wrapper);
          wrapper.append(next);
        }
      }
    });
    editor.addEventListener('input', () => {
      const query = editor.isContentEditable ? editor.textContent : editor.value;
      window.searchInput.push(query);
      if (['generic-inert', 'remount-inert'].includes(allTransition)) return;
      showHint('');
      setTimeout(() => {
        window.originalRows.forEach(row => { row.hidden = Boolean(query); });
        if (!query) showHint('搜索群组对话');
        if (!query && allTransition === 'reordered') window.originalRows.forEach(row => row.parentElement.append(row));
      }, 100);
    });
    window.originalRows.forEach((row, index) => {
      row.querySelector('[role="gridcell"]').addEventListener('click', () => {
        window.visits.push(index);
        const jid = jids[index];
        if (!jid) return;
        list.querySelector('[aria-selected="true"]')?.removeAttribute('aria-selected');
        row.setAttribute('aria-selected', 'true');
        document.querySelector('#main')?.remove();
        document.body.insertAdjacentHTML('beforeend', `<section id="main"><header data-is-group="true">
          <span data-testid="conversation-info-header-chat-title">Synthetic same-name group</span></header>
          <div data-testid="conversation-panel-messages"><div class="message-in" data-id="false_${jid}_Q${index}one">Synthetic private body</div>
            <div class="message-out" data-id="true_${jid}_Q${index}two">Synthetic private body</div></div></section>`);
      });
    });
  }, { jids:peers, allTransition });
  const token = randomUUID().replaceAll('-', '');
  if (allTransition === 'hide-while-searching') {
    await page.waitForFunction(key => {
      window.__zhikeWsDiscoverGroupFilter(key, true);
      return document.querySelector('#official-search').value.startsWith('zhike-group-probe-');
    }, token, { polling:120 });
    const hidden = await page.evaluate(key => {
      Object.defineProperty(document, 'visibilityState', { configurable:true, value:'hidden' });
      document.dispatchEvent(new Event('visibilitychange'));
      return { value:document.querySelector('#official-search').value, visits:window.visits,
        reply:window.__zhikeWsDiscoverGroupFilter(key, true), packets:window.packets.filter(packet => packet.groupFilterToken === key) };
    }, token);
    assert.equal(hidden.value, '', 'The interrupted probe must remove only its own query');
    assert.deepEqual(hidden.visits, []);
    assert.deepEqual(hidden.packets, []);
    assert.equal(hidden.reply.filterFailure?.code, 'document-hidden');
    return;
  }
  const handle = await page.waitForFunction(({ key, reordered }) => {
    if (reordered && !window.searchInput.length) {
      const owner = window.originalRows[0].parentElement;
      owner.insertBefore(owner.children[1], owner.children[0]);
    }
    const value = window.__zhikeWsDiscoverGroupFilter(key, true);
    return value.switchPending ? false : value;
  }, { key:token, reordered:allTransition === 'reordered' }, { polling:120, timeout:19000 });
  const result = await handle.jsonValue();
  await handle.dispose();
  if (['live-region', 'remount-foreign', 'remount-editor', 'remount-session'].includes(allTransition)) {
    assert.equal(result.supported, false);
    assert.deepEqual(await page.evaluate(key => [window.visits, window.searchInput,
      window.packets.filter(packet => packet.groupFilterToken === key)], token), [[], [], []]);
    return;
  }
  if (['generic-inert', 'remount-inert'].includes(allTransition)) {
    assert.deepEqual(result.filterFailure, { stage:'probing-search', code:'search-no-empty-results' });
    assert.deepEqual(await page.evaluate(key => [window.visits,
      window.packets.filter(packet => packet.groupFilterToken === key), document.querySelector('#official-search').value], token), [[], [], '']);
    return;
  }
  assert.equal(result.coverage, 'page-list-limit', JSON.stringify(result));
  assert.equal(result.groupDiscovery.state, 'awaiting-commit');
  assert.deepEqual(result.groupConversations.map(row => row.groupJid), peers);
  assert.deepEqual(result.groupDiscovery.verification, { visitedRows:2, unconfirmedTypeRows:1, unverifiedPaneRows:0, limited:false });
  const actual = await page.evaluate(key => ({ visits:window.visits, input:window.searchInput,
    blank:document.querySelector('#official-search').value ?? document.querySelector('#official-search').textContent, active:document.querySelector('#pill-label-filter-2').getAttribute('aria-selected'),
    reused:[...document.querySelectorAll('#pane-side [role="row"]')].every((row, index) => row === window.originalRows[index]),
    packets:window.packets.filter(packet => packet.groupFilterToken === key) }), token);
  assert.deepEqual(actual.visits, [0, 1]);
  assert.equal(actual.blank, '');
  assert.equal(actual.active, searchOnly || allTransition === 'no-selection-throughout' ? null : 'true');
  assert.equal(actual.reused, true);
  assert.equal(actual.input.length, 2);
  assert.match(actual.input[0], /^zhike-group-probe-[0-9a-f]{32}$/);
  assert.equal(actual.input[1], '');
  assert.doesNotMatch(JSON.stringify({ result, packets:actual.packets }), /zhike-group-probe|Synthetic private/);
  await assertManualGroupsPersisted(t, actual.packets, peers);
}

test('An ordinary search text field requires an explicitly selected Groups control and its own hint', groupTimeout, async t => {
  const jid = '120355577761@g.us';
  for (const mode of ['owned', 'default', 'textbox', 'generic', 'label elsewhere', 'no selected control', 'readonly', 'prefilled',
    'multiple editors', 'editor added on beforeinput', 'external form', 'private pane', 'user edits', 'inert results',
    'remount plain', 'remount default', 'remount textbox', 'remount generic All', 'remount unselected All', 'remount other role',
    'remount new editor', 'remount changed role', 'remount inert results']) await t.test(mode, async t => {
    const inputType = mode.endsWith('default') ? '' : 'type="text"';
    const role = mode.endsWith('textbox') ? ' role="textbox"' : mode === 'remount other role' ? ' role="button"' : '';
    const field = `<input id="field" ${inputType}${role} placeholder="搜索群组对话"${mode === 'readonly' ? ' readonly' : ''}
      ${mode === 'prefilled' ? ' value="operator query"' : ''}${mode === 'external form' ? ' form="elsewhere"' : ''}>`;
    const page = await fixture(t, `<section id="side" style="width:400px">
      ${mode === 'private pane' ? '' : field}${mode === 'multiple editors' ? '<input type="text">' : ''}
      ${mode === 'label elsewhere' ? '<span aria-hidden="true">搜索群组对话</span>' : ''}
      ${groupControls('all')}<div id="pane-side" style="min-height:40px">${titleRow('Synthetic group candidate')}</div></section>
      <form id="elsewhere"></form>${mode === 'private pane' ? '<section id="main">' + field + '</section>' : ''}`, { clock:true });
    await page.evaluate(({ mode, jid }) => {
      const field = document.querySelector('#field'), side = document.querySelector('#side'), list = document.querySelector('#pane-side');
      const remount = mode.startsWith('remount');
      window.visits = 0; window.queries = []; window.writesOutsideGroups = 0; window.remounts = 0;
      const flip = selected => {
        for (const [id, on] of [['#all-filter', !selected], ['#pill-label-filter-2', selected]]) {
          const control = side.querySelector(id);
          if (mode === 'no selected control' || (mode === 'remount unselected All' && !selected)) control.removeAttribute('aria-selected');
          else control.setAttribute('aria-selected', String(on));
        }
        field.placeholder = selected && !['generic','label elsewhere'].includes(mode) ? '搜索群组对话'
          : remount && mode !== 'remount generic All' ? '搜索或开始新聊天' : '搜索';
      };
      flip(remount);
      side.addEventListener('click', event => {
        const chip = event.target.closest('#all-filter, #pill-label-filter-2');
        if (!chip) return;
        flip(chip.id === 'pill-label-filter-2');
        if (remount) {
          window.remounts++;
          const bar = chip.parentElement;
          bar.replaceWith(bar.cloneNode(true));
          if (mode === 'remount new editor') field.replaceWith(field.cloneNode());
          if (mode === 'remount changed role') field.setAttribute('role', 'searchbox');
        }
      });
      const row = list.querySelector('[role="row"]');
      if (mode === 'editor added on beforeinput') field.addEventListener('beforeinput', () => field.after(field.cloneNode()), { once:true });
      field.addEventListener('input', () => {
        window.queries.push(field.value);
        if (side.querySelector('#pill-label-filter-2').getAttribute('aria-selected') !== 'true') window.writesOutsideGroups++;
        if (!mode.endsWith('inert results')) row.hidden = !!field.value;
      });
      row.addEventListener('click', () => {
        window.visits++; row.setAttribute('aria-selected','true');
        document.body.insertAdjacentHTML('beforeend', `<section id="main"><header data-is-group="true">Synthetic group candidate</header>
          <div data-testid="conversation-panel-messages"><div class="message-in" data-id="false_${jid}_one"></div>
          <div class="message-out" data-id="true_${jid}_two"></div></div></section>`);
      });
    }, { mode, jid });
    const token = randomUUID().replaceAll('-', '');
    let reply, tookOver = false;
    for (let i = 0; i < 100; i++) {
      reply = await page.evaluate(key => window.__zhikeWsDiscoverGroupFilter(key,true), token);
      if (!reply.switchPending) break;
      if (mode === 'user edits' && !tookOver && /^zhike-group-probe-/.test(await page.locator('#field').inputValue())) {
        await page.locator('#field').fill('operator takeover'); tookOver = true;
      }
      await page.clock.runFor(140);
    }
    const { visits, queries, value, packets, remounts, writesOutsideGroups } = await page.evaluate(key => ({ visits:window.visits, queries:window.queries,
      remounts:window.remounts, writesOutsideGroups:window.writesOutsideGroups, value:document.querySelector('#field').value,
      packets:window.packets.filter(p => p.groupFilterToken === key) }), token);
    assert.equal(writesOutsideGroups, 0);
    if (['owned','default','textbox','remount plain','remount default','remount textbox'].includes(mode)) {
      if (mode.startsWith('remount')) assert.equal(remounts, 2, JSON.stringify(reply));
      assert.deepEqual(reply.groupConversations?.map(g => g.groupJid), [jid], JSON.stringify(reply));
      assert.equal(visits, 1);
      assert.match(queries[0], /^zhike-group-probe-[0-9a-f]{32}$/);
      assert.deepEqual(queries.slice(1), ['']);
      await assertManualGroupsPersisted(t, packets, [jid]);
    } else {
      assert.equal(reply.supported, false);
      assert.equal(visits, 0);
      assert.deepEqual(packets, []);
      if (mode === 'user edits') { assert.equal(tookOver, true); assert.equal(value, 'operator takeover'); }
      else if (mode.endsWith('inert results')) assert.equal(reply.filterFailure?.code, 'search-no-empty-results');
      else { assert.deepEqual(queries, []); assert.equal(value, mode === 'prefilled' ? 'operator query' : ''); }
      if (mode === 'readonly') assert.equal(reply.filterFailure?.observation, 'groups-search-field-unavailable');
    }
  });
});

test('Explicit batch corroborates a reused Groups list using its owned search editor', groupTimeout, async t => {
  await t.test('native selected Groups control with dynamic counter', t => verifyReusedGroupsSearch(t, false));
  await t.test('opaque controls without selection fields and scoped Groups search', t => verifyReusedGroupsSearch(t, true));
});

test('Explicit batch revalidates Groups when official All temporarily exposes only a generic search editor', groupTimeout,
  t => verifyReusedGroupsSearch(t, false, 'generic'));
test('Explicit batch revalidates Groups when official All temporarily removes the filter selection attributes', groupTimeout,
  t => verifyReusedGroupsSearch(t, false, 'no-selection'));
test('Explicit batch revalidates Groups while selection attributes stay absent through both filter views', groupTimeout,
  t => verifyReusedGroupsSearch(t, false, 'no-selection-throughout'));
test('The same exact row owners may reorder before the owned Groups search clears them', groupTimeout,
  t => verifyReusedGroupsSearch(t, false, 'reordered'));
test('Repeated verification re-attests a remounted filter bar at its owned position', groupTimeout, async t => {
  for (const mode of ['remount', 'remount-inert', 'remount-foreign', 'remount-editor', 'remount-session'])
    await t.test(mode, t => verifyReusedGroupsSearch(t, false, mode));
});
test('A generic All fallback does not click changed rows without a working Groups search', groupTimeout,
  t => verifyReusedGroupsSearch(t, false, 'generic-inert'));

test('Dedicated search releases its own temporary query when the browser hides the page', groupTimeout,
  t => verifyReusedGroupsSearch(t, true, 'hide-while-searching'));
test('A Groups toolbar can verify identical rows with the editor’s Chinese painted DIV hint', groupTimeout,
  t => verifyReusedGroupsSearch(t, false, 'painted'));
test('The same Chinese text in a status DIV beside the editor cannot attest a Groups list', groupTimeout,
  t => verifyReusedGroupsSearch(t, false, 'live-region'));

test('Explicit group verification re-attests a detached sidebar after clicking the owned Groups control', groupTimeout, async t => {
  const jid = '12035550631@g.us';
  const controls = ({ selected, linked }) => `<div role="toolbar" aria-label="聊天筛选">
    <button id="all-filter" data-tab="3" aria-selected="${!selected}">所有</button>
    <button id="pill-label-filter-2" data-tab="3" aria-selected="${selected}" ${linked ? 'aria-controls="groups-panel"' : ''}>群组 14</button>
    <button data-tab="3" aria-selected="false">未读 14</button></div>`;
  const sidebar = ({ selected = false, linked = false, search = true, adjacent = false } = {}) => {
    const list = `<div id="pane-side" style="min-height:40px">${titleRow('Synthetic same visible title')}
      <div role="row" data-chat-type="direct"><div role="gridcell">Synthetic private decoy</div></div></div>`;
    const hint = !selected ? '搜索或开始新聊天' : search ? '搜索群组对话' : '搜索';
    return `<section id="side" style="width:420px"><input type="search" placeholder="${hint}">${controls({ selected, linked })}
      ${linked ? `<div id="groups-panel" role="tabpanel" aria-labelledby="pill-label-filter-2">${list}</div>` : adjacent ? '' : list}</section>${adjacent ? list : ''}`;
  };
  for (const mode of ['linked panel', 'responsive search', 'same title but no search response', 'duplicate sidebar',
    'duplicate panel id', 'moved list', 'second replacement', 'operator takes over', 'capture session changes']) await t.test(mode, async t => {
    const linked = !['responsive search', 'same title but no search response'].includes(mode);
    const page = await fixture(t, `<div id="app">${sidebar()}</div>`, { clock:true });
    await page.evaluate(({ replacement, mode, jid }) => {
      const oldSide = document.querySelector('#side');
      const oldList = oldSide.querySelector('#pane-side');
      window.audit = { oldVisits:0, ownVisits:0, privateVisits:0, input:[] };
      oldList.addEventListener('click', () => { window.audit.oldVisits++; });
      oldSide.querySelector('#pill-label-filter-2').addEventListener('click', () => {
        oldSide.outerHTML = replacement;
        const side = document.querySelector('#side');
        if (mode === 'duplicate sidebar') side.after(side.cloneNode(true));
        if (mode === 'duplicate panel id') side.after(Object.assign(document.createElement('div'), { id:'groups-panel' }));
        if (mode === 'moved list') side.querySelector('#pane-side').replaceWith(oldList);
        const rows = [...document.querySelectorAll('#pane-side [role="row"]')];
        rows[0].querySelector('[role="gridcell"]').addEventListener('click', () => {
          window.audit.ownVisits++;
          rows[0].setAttribute('aria-selected', 'true');
          document.body.insertAdjacentHTML('beforeend', `<section id="main"><header data-is-group="true">Synthetic same visible title</header>
            <div data-testid="conversation-panel-messages"><div class="message-in" data-id="false_${jid}_one"></div>
            <div class="message-out" data-id="true_${jid}_two"></div></div></section>`);
        });
        rows[1].querySelector('[role="gridcell"]').addEventListener('click', () => { window.audit.privateVisits++; });
        side.querySelector('input').addEventListener('input', event => {
          window.audit.input.push(event.target.value);
          if (mode === 'responsive search') rows.forEach(row => { row.hidden = Boolean(event.target.value); });
        });
      });
    }, { replacement:sidebar({ selected:true, linked, search:mode !== 'duplicate panel id', adjacent:mode === 'responsive search' }), mode, jid });
    const token = randomUUID().replaceAll('-', '');
    let result;
    for (let poll = 0; poll < 125; poll++) {
      result = await page.evaluate(key => window.__zhikeWsDiscoverGroupFilter(key, true), token);
      if (!result.switchPending) break;
      if (result.filterPhase === 'verifying-rows') {
        if (mode === 'second replacement') await page.evaluate(() => {
          const side = document.querySelector('#side');
          side.replaceWith(side.cloneNode(true));
        });
        if (mode === 'operator takes over') await page.locator('#side input').click();
        if (mode === 'capture session changes') await page.evaluate(() => { window.__zhikeWsCaptureSession = 'different-synthetic-session'; });
      }
      await page.clock.runFor(120);
    }
    const actual = await page.evaluate(key => ({ ...window.audit, clicks:window.clicks,
      packets:window.packets.filter(packet => packet.groupFilterToken === key) }), token);
    assert.equal(actual.oldVisits, 0);
    assert.equal(actual.privateVisits, 0);
    assert.equal(actual.clicks.filter(id => id === 'pill-label-filter-2').length, 1, 'Only the original owned filter is clicked');
    assert.equal(actual.clicks.includes('all-filter'), false, 'The detached filter is never restored on the replacement');
    if (mode === 'linked panel' || mode === 'responsive search') {
      assert.equal(result.coverage, 'page-list-limit', JSON.stringify(result));
      assert.deepEqual(result.groupConversations.map(row => row.groupJid), [jid]);
      assert.equal(actual.ownVisits, 1);
      assert.deepEqual(actual.packets.flatMap(packet => packet.conversations.map(row => row.conversationKey)), [jid]);
      if (mode === 'linked panel') assert.deepEqual(actual.input, []);
      else assert.match(actual.input[0], /^zhike-group-probe-[0-9a-f]{32}$/);
      if (mode === 'responsive search') assert.deepEqual(actual.input.slice(1), ['']);
    } else {
      assert.equal(result.supported, false, JSON.stringify(result));
      assert.equal(actual.ownVisits, 0);
      assert.deepEqual(actual.packets, []);
      if (mode === 'same title but no search response') assert.equal(result.filterFailure?.code, 'search-no-empty-results');
      else if (mode === 'operator takes over') assert.equal(result.reason, 'group-filter-interrupted');
      else if (mode === 'capture session changes') assert.equal(result.reason, 'group-filter-unavailable');
      else assert.ok(['list-scope-changed', 'render-not-attested'].includes(result.filterFailure?.code), JSON.stringify(result));
    }
  });
});

test('Manual verification opens the official Groups filter once from an unknown initial selection', groupTimeout, async t => {
  const groupJid = '12035560021@g.us';
  const setup = async (t, condition) => {
    const editor = `<input id="owned-search" type="search" placeholder="${condition === 'generic' ? '搜索' : '搜索或开始新聊天'}" ${condition === 'prefilled' ? 'value="已输入"' : ''}>`;
    const page = await fixture(t, `<section id="side" style="width:440px">
      ${condition === 'foreign' ? '' : editor}
      <div role="toolbar" aria-label="聊天筛选"><button id="all">所有</button>
        <button id="groups-filter">群组 <span>14</span></button><button>未读 14</button>
        ${condition === 'custom' ? '<button data-testid="chat_list_filter_button_pill_label_item_3">群组 14</button>' : ''}</div>
      <div id="pane-side">${titleRow('只有列表可见名的合成群')}
        <div role="row" data-chat-type="direct"><div role="gridcell" id="sentinel">不应打开的私聊</div></div></div></section>
      ${condition === 'foreign' ? `<section id="main">${editor}</section>` : ''}`, { clock:true });
    await page.evaluate(({ authorized, jid }) => {
      const groups = document.querySelector('#groups-filter');
      const all = document.querySelector('#all');
      const list = document.querySelector('#pane-side');
      const row = list.querySelector('[role="row"]');
      groups.addEventListener('click', () => {
        all.setAttribute('aria-pressed', 'false');
        groups.setAttribute('aria-pressed', 'true');
        groups.querySelector('span').textContent = '27';
        if (authorized) {
          document.querySelector('#owned-search').placeholder = '搜索群组对话';
          document.querySelector('#sentinel').parentElement.hidden = true;
        }
      });
      row.querySelector('[role="gridcell"]').addEventListener('click', () => {
        row.setAttribute('aria-selected', 'true');
        document.body.insertAdjacentHTML('beforeend', `<section id="main"><header>只有列表可见名的合成群</header>
          <div class="copyable-area"><div class="message-in" data-id="false_${jid}_ONE"></div>
          <div class="message-out" data-id="true_${jid}_TWO"></div></div></section>`);
      });
    }, { authorized:condition === 'generic', jid:groupJid });
    return page;
  };
  const poll = async (page, manual) => {
    const token = randomUUID().replaceAll('-', '');
    const step = () => page.evaluate(({ token, manual }) => window.__zhikeWsDiscoverGroupFilter(token, manual), { token, manual });
    let reply = await step();
    for (let attempt = 0; reply.switchPending && attempt < 62; attempt += 1) {
      await page.clock.runFor(120);
      reply = await step();
    }
    return { reply, token };
  };
  await t.test('passive refresh leaves controls alone and explicit action proves then visits the rendered group', async t => {
    const page = await setup(t, 'generic');
    const passive = await poll(page, false);
    assert.equal(passive.reply.supported, false);
    assert.deepEqual(await page.evaluate(() => window.clicks), []);
    const { reply, token } = await poll(page, true);
    assert.equal(reply.coverage, 'page-list-limit', JSON.stringify(reply));
    assert.equal(reply.groupConversations[0].groupJid, groupJid);
    const actual = await page.evaluate(key => ({ clicks:window.clicks, groups:document.querySelector('#groups-filter').getAttribute('aria-pressed'),
      ids:window.packets.filter(packet => packet.groupFilterToken === key).flatMap(packet => packet.conversations.map(row => row.conversationKey)) }), token);
    assert.deepEqual(actual, { clicks:['groups-filter', 'other'], groups:'true', ids:[groupJid] });
  });
  for (const condition of ['prefilled', 'foreign', 'custom', 'unchanged after click']) await t.test(condition, async t => {
    const page = await setup(t, condition);
    const { reply, token } = await poll(page, true);
    assert.equal(reply.supported, false);
    const actual = await page.evaluate(key => ({ clicks:window.clicks, packets:window.packets.filter(packet => packet.groupFilterToken === key) }), token);
    assert.deepEqual(actual, { clicks:condition === 'unchanged after click' ? ['groups-filter'] : [], packets:[] });
  });
});

test('Explicit batch never clicks when the Groups search response, ownership, or initial value cannot be verified', groupTimeout, async t => {
  const scenarios = [
    ['ignored input', 'search-no-empty-results'],
    ['focus merely hides rows', 'search-editor-unavailable'],
    ['unrestored results', 'search-no-restored-results'],
    ['operator replaces the probe', 'search-ownership-lost'],
    ['prefilled user query', null],
    ['foreign hint in an open private pane', null],
    ['contradictory filter selection', null],
  ];
  for (const [scenario, code] of scenarios) await t.test(scenario, async t => {
    const foreign = scenario === 'foreign hint in an open private pane';
    const conflicting = scenario === 'contradictory filter selection';
    const prefilled = scenario === 'prefilled user query';
    const takeover = scenario === 'operator replaces the probe';
    const page = await fixture(t, `<section id="side" style="width:420px">
      <input id="side-editor" type="search" role="searchbox" placeholder="${foreign ? '搜索或开始新聊天' : '搜索群组对话'}" ${prefilled ? 'value="合成用户搜索"' : ''}>
      ${conflicting ? `<div role="toolbar" aria-label="聊天筛选"><button id="all-filter" data-tab="3" aria-selected="true">所有</button>
        <button id="pill-label-filter-2" data-tab="3" aria-selected="true">群组 14</button></div>` : '<div>所有 <span>群组 14</span></div>'}
      <div id="pane-side" style="min-height:30px">${titleRow('Synthetic candidate')}</div></section>
      ${foreign ? '<section id="main"><header data-chat-type="direct">Synthetic private pane</header><input id="main-editor" type="search" role="searchbox" placeholder="搜索群组对话"></section>' : ''}`, { clock:true });
    await page.evaluate(testCase => {
      const editor = document.querySelector('#side-editor');
      const row = document.querySelector('[role="row"]');
      window.probeInputs = 0;
      window.rowVisits = 0;
      document.addEventListener('input', () => { window.probeInputs++; });
      row.querySelector('[role="gridcell"]').addEventListener('click', () => { window.rowVisits++; });
      if (testCase === 'focus merely hides rows') {
        editor.addEventListener('focus', () => { row.hidden = true; });
        editor.addEventListener('blur', () => { row.hidden = false; });
      } else if (testCase === 'unrestored results') {
        editor.addEventListener('input', () => { if (editor.value) row.hidden = true; });
      }
    }, scenario);
    const token = randomUUID().replaceAll('-', '');
    let terminal;
    let operatorEdited = false;
    for (let poll = 0; poll < 50; poll++) {
      terminal = await page.evaluate(key => window.__zhikeWsDiscoverGroupFilter(key, true), token);
      if (!terminal.switchPending) break;
      if (takeover && !operatorEdited && /^zhike-group-probe-/.test(await page.locator('#side-editor').inputValue())) {
        await page.locator('#side-editor').fill('合成接管搜索');
        operatorEdited = true;
      }
      await page.clock.fastForward(150);
    }
    assert.equal(terminal.supported, false, JSON.stringify(terminal));
    if (code) assert.deepEqual(terminal.filterFailure, { stage:'probing-search', code });
    const outcome = await page.evaluate(key => ({ rowVisits:window.rowVisits, probeInputs:window.probeInputs,
      editor:document.querySelector('#side-editor').value,
      foreignEditor:document.querySelector('#main-editor')?.value || '',
      packets:window.packets.filter(packet => packet.groupFilterToken === key) }), token);
    assert.deepEqual(outcome, { rowVisits:0, probeInputs:code && scenario !== 'focus merely hides rows' ? 2 : 0,
      editor:takeover ? '合成接管搜索' : prefilled ? '合成用户搜索' : '', foreignEditor:'', packets:[] });
  });
});

test('Manual verification can attest the newly painted group list after waiting for an earlier dedicated scan', groupTimeout, async t => {
  const page = await fixture(t, `<section id="side"><input role="searchbox" placeholder="搜索或开始新聊天">${groupControls('all')}
    <div id="pane-side" style="min-height:40px">${titleRow('All chats')}</div></section>`, { clock:true });
  const jid = '12035550980@g.us';
  await page.evaluate(({ markup, jid }) => {
    const groups = document.querySelector('#pill-label-filter-2'), all = document.querySelector('#all-filter');
    const list = document.querySelector('#pane-side');
    groups.addEventListener('click', () => {
      groups.setAttribute('aria-selected', 'true');
      all.setAttribute('aria-selected', 'false');
      document.querySelector('input').placeholder = '搜索群组对话';
      list.setAttribute('aria-busy', 'true');
      setTimeout(() => {
        list.innerHTML = markup;
        list.removeAttribute('aria-busy');
        const row = list.querySelector('[role="row"]');
        row.querySelector('[role="gridcell"]').onclick = () => {
          row.setAttribute('aria-selected', 'true');
          const main = document.createElement('section');
          main.id = 'main';
          main.innerHTML = `<header data-is-group="true" data-group-id="${jid}"><span data-testid="conversation-info-header-chat-title">Budget group</span></header>
            <div data-testid="conversation-panel-messages" style="min-height:30px"></div>`;
          document.body.append(main);
        };
      }, 950);
    });
  }, { markup:titleRow('Budget group'), jid });
  const token = randomUUID().replaceAll('-', '');
  const verify = () => page.evaluate(key => window.__zhikeWsDiscoverGroupFilter(key, true), token);
  const start = await page.evaluate(key => {
    const scan = window.__zhikeWsDiscoverAll(false);
    return [scan.scanning, window.__zhikeWsDiscoverGroupFilter(key, true).filterPhase];
  }, token);
  assert.deepEqual(start, [true, 'waiting-monitor']);
  await page.clock.fastForward(6150);
  await page.clock.runFor(500);
  let answer;
  for (let poll = 0; poll < 48; poll++) {
    answer = await verify();
    if (!answer.switchPending) break;
    await page.clock.runFor(120);
  }
  assert.equal(answer.supported, true, JSON.stringify(answer));
  assert.deepEqual(answer.groupConversations.map(row => row.groupJid), [jid], JSON.stringify(answer));
  assert.equal(answer.groupDiscovery.verification.visitedRows, 1);
});

test('Explicit batch leaves unchanged unbound chat rows untouched when only the filter label and hint change', groupTimeout, async t => {
  const page = await fixture(t, `<section id="side"><input role="searchbox" placeholder="搜索群组对话">
    <div role="toolbar" aria-label="聊天筛选">
      <button id="all-filter" data-tab="3" aria-selected="false">所有</button>
      <button id="pill-label-filter-2" data-tab="3" aria-selected="true">群组</button>
    </div><div id="pane-side">${titleRow('Synthetic unchanged row')}</div>
  </section>`, { clock:true });
  await page.evaluate(() => {
    const all = document.querySelector('#all-filter'), groups = document.querySelector('#pill-label-filter-2');
    for (const [button, mode] of [[all, 'all'], [groups, 'groups']]) {
      button.addEventListener('click', () => {
        all.setAttribute('aria-selected', String(mode === 'all'));
        groups.setAttribute('aria-selected', String(mode === 'groups'));
        document.querySelector('[role="searchbox"]').setAttribute('placeholder', mode === 'all' ? '搜索或开始新聊天' : '搜索群组对话');
      });
    }
    window.rowVisits = 0;
    document.querySelector('[role="gridcell"]').addEventListener('click', () => { window.rowVisits++; });
  });
  const token = randomUUID().replaceAll('-', '');
  assert.equal((await page.evaluate(key => window.__zhikeWsDiscoverGroupFilter(key, true), token)).switchPending, true);
  await page.clock.fastForward(7200);
  const output = await page.evaluate(key => ({ result:window.__zhikeWsDiscoverGroupFilter(key, true),
    rowVisits:window.rowVisits, packets:window.packets.filter(packet => packet.groupFilterToken === key),
    restored:document.querySelector('#pill-label-filter-2').getAttribute('aria-selected') }), token);
  assert.deepEqual(output, { result:{ supported:false, reason:'group-filter-unverified', filterFailure:{ stage:'switching-filter', code:'render-not-attested', observation:'awaiting-all-view' } }, rowVisits:0, packets:[], restored:'true' });
});

test('Manual verification identifies repeated loading on the same Groups list and distinguishes an unchanged list without a Groups search', groupTimeout, async t => {
  for (const scenario of ['list', 'last-poll', 'sidebar', 'unchanged']) {
    const page = await fixture(t, `<section id="side">${groupControls('all')}
      <div id="pane-side" style="min-height:40px">${titleRow('Synthetic unchanged row')}</div></section>`, { clock:true });
    await page.evaluate(busyScope => {
      const list = document.querySelector('#pane-side');
      const all = document.querySelector('#all-filter');
      const groups = document.querySelector('#pill-label-filter-2');
      const busy = busyScope === 'list' ? list : busyScope === 'sidebar' ? list.closest('#side') : null;
      groups.addEventListener('click', () => {
        all.setAttribute('aria-selected', 'false');
        groups.setAttribute('aria-selected', 'true');
        busy?.setAttribute('aria-busy', 'true');
      });
      all.addEventListener('click', () => {
        all.setAttribute('aria-selected', 'true');
        groups.setAttribute('aria-selected', 'false');
        busy?.removeAttribute('aria-busy');
      });
      window.rowVisits = 0;
      list.querySelector('[role="gridcell"]').addEventListener('click', () => { window.rowVisits++; });
    }, scenario);
    const token = randomUUID().replaceAll('-', '');
    const verify = () => page.evaluate(key => window.__zhikeWsDiscoverGroupFilter(key, true), token);
    assert.equal((await verify()).switchPending, true);
    for (let poll = 0; poll < 4; poll++) {
      await page.clock.fastForward(1400);
      assert.equal((await verify()).switchPending, true);
    }
    await page.clock.fastForward(1600);
    if (scenario === 'last-poll') await page.locator('#pane-side').evaluate(list => list.setAttribute('aria-busy', 'true'));
    const code = scenario === 'list' ? 'groups-list-still-loading' : 'render-not-attested';
    const detail = { stage:'switching-filter', code };
    if (scenario !== 'list') detail.observation = scenario === 'unchanged' ? 'groups-search-unconfirmed' : 'groups-render-unsettled';
    assert.deepEqual(await verify(), { supported:false, reason:'group-filter-unverified', filterFailure:detail });
    const result = await page.evaluate(key => ({ rowVisits:window.rowVisits, clicks:window.clicks,
      packets:window.packets.filter(packet => packet.groupFilterToken === key),
      restored:document.querySelector('#all-filter').getAttribute('aria-selected') }), token);
    assert.deepEqual(result, { rowVisits:0, clicks:['pill-label-filter-2', 'all-filter'], packets:[], restored:'true' });
  }
});

test('Dedicated discovery can verify one independently bound open group when the filter is unavailable', groupTimeout, async t => {
  const jid = '12035550720@g.us';
  const plainSidebar = `<section id="side"><div id="pane-side">${titleRow('Synthetic private sidebar title')}</div></section>`;
  const groupPane = `<section id="main"><header data-chat-id="${jid}">
    <span data-testid="conversation-info-header-chat-title">Synthetic open group title</span>
  </header><aside role="complementary"><header data-chat-id="12035550729@g.us">Prior drawer</header>
    <div class="message-in" data-id="false_12035550729@g.us_QUOTED">Drawer item</div></aside></section>`;
  for (const [sidebar, expectedDiagnostic] of [[plainSidebar, 'filter-bar-unverified'], ['', 'list-unavailable']]) {
    const page = await fixture(t, sidebar + groupPane);
    const token = randomUUID().replaceAll('-', '');
    const scan = await result(page, token);
    assert.equal(scan.coverage, 'opened-group-only');
    assert.equal(scan.filterDiagnostic, expectedDiagnostic);
    assert.equal(scan.groupDiscovery.state, 'awaiting-commit');
    assert.equal(scan.groupDiscovery.openedPane, 'verified');
    assert.equal(scan.groupDiscovery.verifiedGroupCount, 1);
    assert.equal(scan.scanned, false);
    assert.equal(scan.scanning, false);
    assert.deepEqual(scan.groupConversations.map(row => [row.groupJid, row.displayName, row.adapterId, row.identityEvidence]),
      [[jid, jid, 'web-dom-opened-group', 'opened-pane-jid']]);
    assert.equal(scan.unverifiedGroupNames, undefined);
    const observed = await page.evaluate(key => ({ clicks:window.clicks,
      scopedPackets:window.packets.filter(packet => packet.groupFilterToken === key) }), token);
    assert.deepEqual(observed.clicks, []);
    assert.equal(observed.scopedPackets.length, 1);
    const [packet] = observed.scopedPackets;
    assert.equal(packet.scanId, scan.groupDiscovery.scanId);
    assert.equal(packet.accountId, 'synthetic-dedicated');
    assert.equal(packet.captureSessionId, 'synthetic-dedicated-capture');
    assert.equal(packet.coverage, 'opened-group-only');
    assert.equal(packet.scanned, false);
    assert.deepEqual(packet.messages, []);
    assert.equal(packet.groupEvents, undefined);
    assert.deepEqual(packet.conversations.map(row => [row.conversationKey, row.displayName, row.coverage]), [[jid, jid, 'opened-group-only']]);
    assert.doesNotMatch(JSON.stringify({ scan, packet }), /Synthetic (?:private|open group) title/);
    const pending = await page.evaluate(id => {
      window.__zhikeWsAcknowledgeCatalog(id + '-unrelated');
      return window.__zhikeWsBackgroundTick().groupDiscovery;
    }, packet.scanId);
    assert.equal(pending.state, 'awaiting-commit');
    await page.evaluate(id => window.__zhikeWsAcknowledgeCatalog(id), packet.scanId);
    const complete = await page.evaluate(() => window.__zhikeWsBackgroundTick().groupDiscovery);
    assert.equal(complete.state, 'complete');
    assert.equal(complete.coverage, 'opened-group-only');
  }
  const selectedRow = `<div role="row" aria-selected="true" data-chat-id="15555550918@c.us"><div role="gridcell"><span data-testid="cell-frame-title">Different chat</span></div></div>`;
  const unsafePanes = [
    `<section id="main"><header data-chat-id="${jid}">Stale group header</header>
      <div data-message-id="false_15555550918@c.us_OTHER"><div class="message-in">Different conversation</div></div></section>`,
    `<section id="main"><header data-chat-id="${jid}">Stale group header</header>
      <div class="message-in" data-id="false_12035550729@g.us_OTHER">Other group</div></section>`,
    `<section id="main"><aside role="complementary" aria-label="Group info"><header data-chat-id="${jid}">Prior group info</header></aside></section>`,
    groupPane + `<section id="main"><header data-chat-id="12035550729@g.us">Incoming conversation</header></section>`,
    `<section id="main"><header data-chat-type="group">New synthetic group</header>
      <div class="message-in" data-id="false_${jid}_OLD">Stale message body</div></section>`,
    `<section id="main" data-chat-id="${jid}"><header data-chat-id="12035550729@g.us">Another synthetic group</header></section>`,
    `<section id="main" data-chat-id="${jid}"><header>Synthetic group</header><div data-message-id="false_15555550918@c.us_OTHER">
      <div><div class="message-in">Different conversation</div></div></div></section>`,
    `<section id="main"><header data-chat-type="private"><span title="Synthetic private header">Name</span></header>
      <blockquote data-chat-id="${jid}" data-testid="quoted-reply-preview">Quoted decoy</blockquote></section>`,
  ];
  for (const pane of unsafePanes) {
    const page = await fixture(t, plainSidebar + pane);
    const token = randomUUID().replaceAll('-', '');
    const scan = await result(page, token);
    assert.deepEqual(scan, { supported:false, reason:'group-filter-unavailable', filterDiagnostic:'filter-bar-unverified', filterToolbarDetail:'toolbar-not-found' });
    assert.deepEqual(await page.evaluate(key => window.packets.filter(packet => packet.groupFilterToken === key), token), []);
  }
  const conflictingSelection = await fixture(t, `<section id="side"><div id="pane-side">${selectedRow}</div></section>` + groupPane);
  const selectionToken = randomUUID().replaceAll('-', '');
  assert.equal((await result(conflictingSelection, selectionToken)).supported, false);
  assert.deepEqual(await conflictingSelection.evaluate(key => window.packets.filter(packet => packet.groupFilterToken === key), selectionToken), []);
  const page = await fixture(t, plainSidebar + groupPane);
  const token = randomUUID().replaceAll('-', '');
  const retired = await page.evaluate(key => {
    const started = window.__zhikeWsDiscoverGroupFilter(key);
    window.__zhikeWsCaptureSession = 'synthetic-replacement-capture';
    return { started, result:window.__zhikeWsDiscoverGroupFilter(key), packets:window.packets };
  }, token);
  assert.equal(retired.started.switchPending, true);
  assert.equal(retired.result.supported, false);
  assert.deepEqual(retired.packets.filter(packet => packet.groupFilterToken === token), []);
});

test('After a group row opens, only the primary transcript and independent message owners establish its peer', groupTimeout, async t => {
  const jid = '12035557913@g.us';
  const inner = (peer, id) => `<div data-testid="msg-container" data-id="false_${peer}_${id}_15555550911@lid">Synthetic bubble</div>`;
  const wrapped = child => `<div class="message-in"><div class="layout"><span role="presentation" style="display:block">${child}</span></div></div>`;
  const separate = wrapped(inner(jid, 'ONE')) + wrapped(inner(jid, 'TWO'));
  const semantic = (body, attrs = 'role="application" aria-label="消息列表"') => `<div ${attrs}>${body}</div>`;
  const standard = body => `<div data-testid="conversation-panel-messages">${body}</div>`;
  const simple = ['ONE','TWO'].map(id => `<div class="message-out" data-id="true_${jid}_${id}">Synthetic message</div>`).join('');
  for (const [label, transcript, expected] of [
    ['labeled application message list', semantic(simple), true],
    ['semantic log and neutral bubble wrappers', semantic(separate, 'role="log" aria-label="Message list"'), true],
    ['neutral wrappers in the platform message list', standard(separate), true],
    ['competing tagged transcript', semantic(simple) + standard(wrapped(inner('15555550911@lid', 'OTHER'))), false],
    ['private primary message outside the named transcript', semantic(simple) + wrapped(inner('15555550911@lid', 'DIRECT')), false],
    ['different group inside wrapped message', semantic(separate + wrapped(inner('12035557914@g.us', 'OTHER'))), false],
    ['direct message inside wrapped message', semantic(separate + wrapped(inner('15555550911@lid', 'OTHER'))), false],
    ['two semantic transcript regions', semantic(simple) + semantic(simple), false],
    ['secondary application in a drawer', '<aside>' + semantic(simple) + '</aside>', false],
    ['secondary application embeds a labeled transcript', '<div role="application" aria-label="Media viewer">' + semantic(simple) + '</div>', false],
    ['marking a footer application as messages does not make it the transcript', '<footer>' + semantic(simple) + '</footer>', false],
    ['generic named application widget', semantic(simple, 'role="application" aria-label="Media viewer"'), false],
    ['unknown application widget', semantic(simple, 'role="application" tabindex="-1"'), false],
    ['one primary witness plus a quote', semantic(wrapped(inner(jid, 'ONE')) + '<blockquote>' + wrapped(inner(jid, 'TWO')) + '</blockquote>'), false],
    ['second wrapper has competing owners', standard(wrapped(inner(jid, 'ONE')) + wrapped(inner(jid, 'TWO') + '<button>Open reply</button>')), false],
    ['a quote wrapper cannot own the second peer', standard(wrapped(inner(jid, 'ONE')) + '<div class="message-in"><div class="quoted-message">' + inner(jid, 'TWO') + '</div></div>'), false],
    ['semantic action wrapper cannot own a nested envelope', standard(wrapped(inner(jid, 'ONE')) + '<div class="message-in"><div role="button">' + inner(jid, 'TWO') + '</div></div>'), false],
    ['nested directed message cannot attest', standard(wrapped(inner(jid, 'ONE')) + wrapped(wrapped(inner(jid, 'TWO')))), false],
  ]) await t.test(label, async t => {
    const page = await fixture(t, `<section id="side" style="width:360px">
      <div role="tablist" aria-label="聊天筛选"><button role="tab" aria-selected="false">所有</button>
      <button id="groups-tab" role="tab" aria-selected="true" aria-controls="groups-panel">群组</button></div>
      <div id="groups-panel" role="tabpanel" aria-labelledby="groups-tab"><div id="pane-side">${titleRow('Synthetic group')}</div></div></section>`, {clock:true});
    await page.evaluate(transcript => {
      window.attempts = 0;
      const row = document.querySelector('#pane-side [role="row"]');
      row.addEventListener('click', () => {
        window.attempts++; row.setAttribute('aria-selected','true');
        document.body.insertAdjacentHTML('beforeend', `<section id="main"><header><span data-testid="conversation-info-header-chat-title">Synthetic group</span></header>${transcript}</section>`);
      });
    }, transcript);
    const token = randomUUID().replaceAll('-', '');
    let reply;
    for (let tick = 0; tick < 75; tick++) {
      reply = await page.evaluate(key => window.__zhikeWsDiscoverGroupFilter(key, true), token);
      if (!reply.switchPending) break;
      await page.clock.runFor(140);
    }
    assert.equal(await page.evaluate(() => window.attempts), 1, JSON.stringify(reply));
    const packets = await page.evaluate(key => window.packets.filter(p => p.groupFilterToken === key), token);
    if (expected) {
      assert.deepEqual(reply.groupConversations?.map(g => g.groupJid), [jid], JSON.stringify(reply));
      assert.deepEqual(packets.flatMap(p => p.conversations.map(g => g.conversationKey)), [jid]);
      assert.deepEqual(packets.flatMap(p => p.messages), []);
    } else {
      assert.deepEqual(reply.groupConversations || [], [], JSON.stringify(reply));
      assert.deepEqual(packets, []);
    }
  });
});

test('Dedicated discovery verifies a normally opened current group from distinct rendered message owners', groupTimeout, async t => {
  const a = '12038850123@g.us';
  const b = '12038850456@g.us';
  const row = (id, title) => `<div role="row" id="${id}" aria-selected="false"><div role="gridcell">
    <span data-testid="cell-frame-title">${title}</span><span data-testid="unread-count">14</span>
  </div></div>`;
  const sidebar = `<section id="side"><div role="tablist"><button role="tab" aria-selected="false">所有</button>
    <button role="tab" aria-selected="true">群组</button><button role="tab" aria-selected="false">未读 14</button></div>
    <div id="pane-side" style="max-height:300px;overflow:auto">${row('first-chat', 'Unrelated selected display label A')}${row('second-chat', 'Unrelated selected display label B')}</div></section>`;
  const message = (jid, id, extra = '') => `<div data-id="false_${jid}_${id}"><div class="message-in">Synthetic witness body ${extra}</div></div>`;
  const pane = (messages, kind = '') => `<section id="main"><header ${kind}><span data-testid="conversation-title">Unbound synthetic heading</span></header>
    <div data-testid="conversation-panel-messages">${messages}</div></section>`;
  const normal = jid => message(jid, 'ONE') + message(jid, 'TWO');
  const wrapped = (jid, id, body = '<div role="presentation"><div class="message-in">Synthetic private body</div></div>') =>
    `<div data-id="false_${jid}_${id}"><div>${body}</div></div>`;
  const navigate = (page, rowId, markup) => page.evaluate(({ rowId, markup }) => {
    const rows = Array.from(document.querySelectorAll('#pane-side [role="row"]'));
    for (const row of rows) row.setAttribute('aria-selected', String(row.id === rowId));
    if (markup) { document.querySelector('#main')?.remove(); document.body.insertAdjacentHTML('beforeend', markup); }
  }, { rowId, markup });
  const scoped = (page, token) => page.evaluate(key => window.packets.filter(packet => packet.groupFilterToken === key), token);
  const scan = async page => {
    const token = randomUUID().replaceAll('-', '');
    return { reply:await result(page, token), token };
  };
  await t.test('only exports the JID after a witnessed transition and never opens or marks anything', async t => {
    const page = await fixture(t, sidebar);
    await page.evaluate(() => window.__zhikeWsBackgroundTick());
    await navigate(page, 'first-chat', pane(normal(a)));
    const { reply, token } = await scan(page);
    assert.equal(reply.coverage, 'opened-group-only');
    assert.equal(reply.groupDiscovery.state, 'awaiting-commit');
    assert.deepEqual(reply.groupConversations.map(row => [row.groupJid, row.displayName, row.identityEvidence]),
      [[a, a, 'opened-pane-message-quorum']]);
    const packets = await scoped(page, token);
    assert.equal(packets.length, 1);
    assert.deepEqual(packets[0].conversations.map(row => [row.conversationKey, row.displayName, row.identityEvidence]),
      [[a, a, 'opened-pane-message-quorum']]);
    assert.deepEqual(packets[0].messages, []);
    assert.equal(packets[0].groupEvents, undefined);
    assert.doesNotMatch(JSON.stringify([reply, packets]), /Unbound synthetic heading|Synthetic witness body|Unrelated selected display label|_(?:ONE|TWO)/);
    assert.deepEqual(await page.evaluate(() => [window.clicks, Array.from(document.querySelectorAll('[data-testid="unread-count"]'), node => node.textContent)]),
      [[], ['14', '14']]);

    // Changing only selection and heading may leave the previous virtualized
    // messages on screen. The old group cannot be emitted again for this run.
    await navigate(page, 'second-chat');
    await page.evaluate(() => { document.querySelector('#main header').innerHTML = '<span data-testid="conversation-title">Different heading</span>'; });
    const stale = await scan(page);
    assert.equal(stale.reply.groupConversations?.length || 0, 0);
    assert.deepEqual((await scoped(page, stale.token)).flatMap(packet => packet.conversations), []);
    await page.waitForFunction(() => { const tick = window.__zhikeWsBackgroundTick(); return !tick.allScanning; });
    await navigate(page, 'second-chat', pane(message(b, 'THREE') + message(b, 'FOUR')).replace('data-testid="conversation-panel-messages"', 'class="copyable-area" data-scroll-capture'));
    const fresh = await scan(page);
    assert.deepEqual(fresh.reply.groupConversations.map(row => row.groupJid), [b]);
  });

  await t.test('two separate envelope owners remain verifiable through neutral layout wrappers', async t => {
    const page = await fixture(t, sidebar);
    await page.evaluate(() => window.__zhikeWsBackgroundTick());
    await navigate(page, 'first-chat', pane(wrapped(a, 'FIRST') + wrapped(a, 'SECOND')));
    const { reply, token } = await scan(page);
    assert.deepEqual(reply.groupConversations.map(row => row.groupJid), [a]);
    const packets = await scoped(page, token);
    assert.equal(packets.length, 1);
    assert.doesNotMatch(JSON.stringify(packets), /Synthetic private body|FIRST|SECOND/);
  });
  await t.test('revealing dormant message owners cannot attest an unbound newly selected row', async t => {
    const page = await fixture(t, sidebar + pane(normal(a)).replace('id="main"', 'id="main" hidden'));
    await page.evaluate(() => window.__zhikeWsBackgroundTick());
    await navigate(page, 'second-chat');
    await page.evaluate(() => { document.querySelector('#main').hidden = false; });
    const attempt = await scan(page);
    assert.deepEqual(attempt.reply.groupConversations || [], []);
    assert.deepEqual(await scoped(page, attempt.token), []);
    assert.deepEqual(await page.evaluate(() => window.clicks), []);
  });
  for (const [label, markup, cold] of [
    ['cold selected heading with unbound old rail', pane(normal(a)), true],
    ['explicit direct heading', pane(normal(a), 'data-chat-type="direct"')],
    ['mixed conversation peers', pane(message(a, 'ONE') + message('123456789@c.us', 'TWO'))],
    ['different group peers', pane(message(a, 'ONE') + message(b, 'TWO'))],
    ['quoted or duplicated markup', pane(message(a, 'ONE') + message(a, 'ONE') + `<blockquote>${message(a, 'TWO')}</blockquote>`)],
    ['only one real top-level message and one quote', pane(message(a, 'ONE', `<span data-testid="quoted-reply-preview">${message(a, 'TWO')}</span>`))],
    ['second envelope only owns a quote', pane(message(a, 'ONE') + wrapped(a, 'TWO', '<div data-testid="quoted-reply"><div class="message-in">Quoted</div></div>'))],
    ['two bubbles under one wrapper are ambiguous', pane(message(a, 'ONE') + wrapped(a, 'TWO', '<div class="message-in">A</div><div class="message-in">B</div>'))],
    ['nested mixed direct conversation blocks a group quorum', pane(normal(a) + wrapped('15555550918@c.us', 'DIRECT'))],
    ['current group header conflicts with a private bubble inside a direction shell', pane(
      normal(a) + '<div class="message-in"><div data-testid="msg-container" data-id="false_15555550918@c.us_THIRD">Private</div></div>',
      `data-chat-type="group" data-group-id="${a}"`)],
    ['sibling message containers cannot both testify for one inbound bubble', pane(
      `<div class="message-in"><div data-testid="msg-container" data-id="false_${a}_ONE">First</div><div data-testid="msg-container" data-id="false_${a}_TWO">Second</div></div>`)],
    ['a direction shell inside another message cannot testify for its nested quoted identity', pane(
      message(a, 'ONE', `<div class="message-in"><div data-testid="msg-container" data-id="false_${a}_SECOND">Nested</div></div>`))],
  ]) {
    await t.test(label, async t => {
      const page = await fixture(t, sidebar + (cold ? markup : ''));
      if (!cold) await page.evaluate(() => window.__zhikeWsBackgroundTick());
      await navigate(page, 'second-chat', cold ? '' : markup);
      const attempt = await scan(page);
      assert.equal(attempt.reply.groupConversations?.length || 0, 0);
      assert.deepEqual((await scoped(page, attempt.token)).flatMap(packet => packet.conversations), []);
      assert.deepEqual(await page.evaluate(() => window.clicks), []);
    });
  }
});

test('Dedicated WhatsApp catalog mutations stay scoped to the current collector', groupTimeout, async t => {
  const peer = '12035550721@g.us';
  const secondPeer = '12035550722@g.us';
  const row = (jid, name) => `<div role="row" data-chat-id="${jid}">
    <span data-testid="cell-frame-title">${name}</span><span data-testid="unread-count">7</span>
    <div data-testid="last-msg"><span>未采集的合成消息</span></div>
    <span data-testid="group-avatar"><img width="16" height="16" alt="" src="https://fixture.invalid/initial-avatar"></span>
  </div>`;
  const markup = name => `<section id="side"><div id="pane-side">${row(peer, name)}</div></section><section id="main">独立聊天区域</section>`;
  const packets = page => page.evaluate(() => window.packets.filter(packet => packet.coverage === 'rendered-list-only'));
  const acknowledge = (page, packet) => page.evaluate(scanId => window.__zhikeWsAcknowledgeCatalog(scanId), packet.scanId);

  await t.test('catalog changes for a background account continue while another account is shown', async t => {
    const alpha = await fixture(t, markup('甲账号合成群'), { accountId:'account-alpha', sessionId:'capture-alpha', clock:true });
    const beta = await fixture(t, markup('乙账号合成群'), { accountId:'account-beta', sessionId:'capture-beta', clock:true });
    await alpha.bringToFront();
    await Promise.all([alpha.clock.runFor(600), beta.clock.runFor(600)]);
    const [alphaInitial, betaInitial] = await Promise.all([packets(alpha), packets(beta)]);
    assert.deepEqual(alphaInitial.flatMap(packet => packet.conversations.map(item => item.displayName)), ['甲账号合成群']);
    assert.deepEqual(betaInitial.flatMap(packet => packet.conversations.map(item => item.displayName)), ['乙账号合成群']);
    await Promise.all([acknowledge(alpha, alphaInitial[0]), acknowledge(beta, betaInitial[0])]);

    await beta.evaluate(() => {
      const pane = document.querySelector('#pane-side');
      const query = pane.querySelectorAll.bind(pane);
      window.directoryQueries = 0;
      pane.querySelectorAll = selector => { window.directoryQueries += 1; return query(selector); };
      const row = pane.querySelector('[role="row"]');
      row.querySelector('[data-testid="unread-count"]').textContent = '58';
      row.querySelector('[data-testid="last-msg"] span').textContent = '变更的合成消息预览';
      document.querySelector('#main').textContent = '其他区域的合成名称';
    });
    await beta.clock.runFor(700);
    assert.equal(await beta.evaluate(() => {
      for (let tick = 0; tick < 5; tick++) window.__zhikeWsBackgroundTick();
      return window.directoryQueries;
    }), 0, 'Steady heartbeat and unread mutations do not re-query the directory');
    assert.equal((await packets(beta)).length, 1, 'Unread, preview and unrelated page text do not schedule a catalog write');

    await beta.evaluate(newRow => {
      const pane = document.querySelector('#pane-side');
      pane.querySelector('[data-testid="cell-frame-title"]').textContent = '乙账号第一次改名';
      pane.querySelector('[data-testid="cell-frame-title"]').textContent = '乙账号最终改名';
      pane.insertAdjacentHTML('beforeend', newRow);
    }, row(secondPeer, '新出现的乙账号合成群'));
    await beta.clock.runFor(250);
    assert.equal((await packets(beta)).length, 1, 'A burst waits for the debounce window');
    await beta.clock.runFor(450);
    const betaAfterRows = await packets(beta);
    assert.equal(betaAfterRows.length, 2);
    assert.deepEqual(betaAfterRows[1].conversations.map(item => [item.conversationKey, item.displayName]),
      [[peer, '乙账号最终改名'], [secondPeer, '新出现的乙账号合成群']]);
    assert.equal((await packets(alpha)).length, 1);

    await beta.evaluate(() => document.querySelector('[data-testid="group-avatar"] img').setAttribute('src', 'https://fixture.invalid/updated-avatar'));
    await beta.clock.runFor(900);
    assert.equal((await packets(beta)).length, 2, 'A pending receipt holds the next observation batch');
    await acknowledge(beta, betaAfterRows[1]);
    await beta.clock.runFor(700);
    const betaAfterAvatar = await packets(beta);
    assert.equal(betaAfterAvatar.length, 3);
    assert.deepEqual(betaAfterAvatar[2].conversations.map(item => item.conversationKey), [peer]);
    assert.ok(betaAfterAvatar.every(packet => packet.accountId === 'account-beta' && packet.captureSessionId === 'capture-beta'
      && !packet.messages?.length && !packet.groupEvents?.length && packet.conversations.every(item =>
        item.adapterId === 'web-dom-incremental-list' && item.identityEvidence === 'owned-row-jid')));
    assert.doesNotMatch(JSON.stringify(betaAfterAvatar), /fixture\.invalid|合成消息|其他区域|甲账号|第一次改名/);

    await acknowledge(beta, betaAfterAvatar[2]);
    await beta.evaluate(() => { document.querySelector('[data-testid="cell-frame-title"]').textContent = '停止前排队的合成变更'; });
    await alpha.evaluate(() => { document.querySelector('[data-testid="cell-frame-title"]').textContent = '换代前排队的合成变更'; });
    await Promise.all([alpha.clock.runFor(100), beta.clock.runFor(100)]);
    await beta.evaluate(() => window.__zhikeStopCapture());
    await alpha.evaluate(() => { window.__zhikeWsCaptureSession = 'new-capture-alpha'; });
    await Promise.all([alpha.clock.runFor(2000), beta.clock.runFor(2000)]);
    assert.equal((await packets(beta)).length, 3, 'Stopped collector callbacks cannot publish a delta');
    assert.equal((await packets(alpha)).length, 1, 'Replaced capture session callbacks cannot publish a delta');
    assert.deepEqual(await beta.evaluate(() => window.clicks), []);
    assert.deepEqual(await alpha.evaluate(() => window.clicks), []);

    await alpha.evaluate(() => { document.querySelector('[data-testid="cell-frame-title"]').textContent = '重新连接后的合成群'; });
    await alpha.addScriptTag({ content:adapter.replace('{{encodedAccount}}', JSON.stringify('account-alpha')) });
    await alpha.clock.runFor(650);
    const reconnected = await packets(alpha);
    assert.equal(reconnected.length, 2);
    assert.equal(reconnected[1].captureSessionId, 'new-capture-alpha');
    assert.deepEqual(reconnected[1].conversations.map(item => item.displayName), ['重新连接后的合成群']);
  });

  await t.test('new unresolved group rows re-arm once without treating names as identities', async t => {
    const page = await fixture(t, markup('已保存的群'), { clock:true });
    await page.clock.runFor(600);
    const [initial] = await packets(page);
    await acknowledge(page, initial);
    const revision = () => page.evaluate(() => window.__zhikeWsBackgroundTick().groupDirectoryLayoutRevision);
    assert.equal(await revision(), 1);
    await page.evaluate(() => {
      document.querySelector('#pane-side').insertAdjacentHTML('beforeend',
        '<div role="row" id="pending-group"><span data-testid="cell-frame-title">待核实群</span><span data-icon="default-group"></span><span data-testid="unread-count">1</span><div data-testid="last-msg">预览</div></div>');
    });
    await page.clock.runFor(16000);
    assert.equal(await revision(), 2, 'A finished sweep can discover a newly appearing unresolved group');
    assert.equal((await packets(page)).length, 1, 'An unresolved name cannot be persisted as a group identity');
    await page.evaluate(() => {
      const row = document.querySelector('#pending-group');
      row.querySelector('[data-testid="cell-frame-title"]').textContent = '待核实群';
      row.querySelector('[data-testid="unread-count"]').textContent = '9';
      row.querySelector('[data-testid="last-msg"]').textContent = '新预览';
      row.remove();
      document.querySelector('#pane-side').append(row);
      row.replaceWith(row.cloneNode(true));
      document.querySelector('#pane-side').insertAdjacentHTML('beforeend',
        '<div role="row" data-chat-id="12025550123@c.us"><span data-testid="cell-frame-title">私聊客户</span><span data-icon="default-group"></span></div>');
    });
    await page.clock.runFor(16000);
    assert.equal(await revision(), 2, 'Repeated markup, unread badges, previews and direct peers cannot restart the loop');
    await page.evaluate(() => {
      const row = document.querySelector('#pending-group').cloneNode(true);
      row.id = 'second-pending-group';
      document.querySelector('#pane-side').append(row);
    });
    await page.clock.runFor(16000);
    assert.equal(await revision(), 3, 'A distinct same-name candidate still requires identity verification');
    assert.deepEqual(await page.evaluate(() => window.clicks), [], 'The observer never opens a chat itself');
    await page.evaluate(() => { window.__zhikeWsCaptureSession = 'revoked'; });
    await page.evaluate(() => {
      document.querySelector('#pending-group span').textContent = '撤销之后';
    });
    await page.clock.runFor(16000);
    assert.equal(await revision(), undefined, 'Revoked capture sessions expose no discovery revision');
  });

  await t.test('scan-owned row mutations do not re-arm the sweep that produced them', async t => {
    const page = await fixture(t, markup('已保存群'), { clock:true });
    await page.clock.runFor(600);
    const [initial] = await packets(page);
    await acknowledge(page, initial);
    const token = randomUUID().replaceAll('-', '');
    const pending = await page.evaluate(token => {
      const pending = window.__zhikeWsDiscoverGroupFilter(token, true);
      document.querySelector('#pane-side').insertAdjacentHTML('beforeend',
        '<div role="row"><span data-testid="cell-frame-title">扫描期间挂载</span><span data-icon="default-group"></span></div>');
      return pending;
    }, token);
    assert.equal(pending.switchPending, true);
    await page.clock.runFor(1);
    await page.evaluate(token => window.__zhikeWsCancelGroupFilter(token, false), token);
    await page.clock.runFor(16000);
    assert.equal(await page.evaluate(() => window.__zhikeWsBackgroundTick().groupDirectoryLayoutRevision), 1);
    await page.evaluate(() => {
      document.querySelector('#pane-side').insertAdjacentHTML('beforeend',
        '<div role="row"><span data-testid="cell-frame-title">扫描结束后新增</span><span data-icon="default-group"></span></div>');
    });
    await page.clock.runFor(16000);
    assert.equal(await page.evaluate(() => window.__zhikeWsBackgroundTick().groupDirectoryLayoutRevision), 2);
  });

  await t.test('list reparenting and locale changes rebind once and keep existing identities', async t => {
    const page = await fixture(t, markup('原有合成群'), { clock:true });
    await page.clock.runFor(600);
    const [initial] = await packets(page);
    await acknowledge(page, initial);
    await page.evaluate(newRow => {
      const side = document.querySelector('#side');
      const pane = document.querySelector('#pane-side');
      const wrapper = document.createElement('section');
      side.append(wrapper);
      wrapper.append(pane);
      pane.insertAdjacentHTML('beforeend', newRow);
      document.documentElement.lang = 'zh-CN';
      document.documentElement.lang = 'zh-Hans';
    }, row(secondPeer, '布局调整后的新群'));
    await page.clock.runFor(1200);
    const updated = await packets(page);
    assert.equal(updated.length, 2);
    assert.deepEqual(updated[1].conversations.map(item => item.conversationKey), [secondPeer]);
    await acknowledge(page, updated[1]);
    await page.clock.runFor(16000);
    const revision = await page.evaluate(() => window.__zhikeWsBackgroundTick().groupDirectoryLayoutRevision);
    assert.equal(revision, 2);
    await page.clock.runFor(20000);
    assert.equal(await page.evaluate(() => window.__zhikeWsBackgroundTick().groupDirectoryLayoutRevision), revision);
    assert.equal((await packets(page)).length, 2, 'Reparenting does not delete or regularly re-emit a known group');
    assert.deepEqual(await page.evaluate(() => window.clicks), []);
  });

  await t.test('conflicting duplicate rows preserve the saved group until the list agrees', async t => {
    const page = await fixture(t, markup('已保存的合成群名'), { clock:true });
    await page.clock.runFor(600);
    const [initial] = await packets(page);
    await acknowledge(page, initial);
    await page.evaluate(({ duplicate, independent }) => {
      const pane = document.querySelector('#pane-side');
      pane.querySelector('[data-testid="cell-frame-title"]').textContent = '当前可核验的合成群名';
      pane.insertAdjacentHTML('beforeend', duplicate + independent);
    }, { duplicate:row(peer, '暂时冲突的合成名称'), independent:row(secondPeer, '当前可核验的合成群名') });
    await page.clock.runFor(700);
    const afterConflict = await packets(page);
    assert.equal(afterConflict.length, 2);
    assert.deepEqual(afterConflict[1].conversations.map(item => item.conversationKey), [secondPeer]);
    assert.equal(await page.evaluate(() => window.__zhikeWsBackgroundTick().groupDirectoryDisputedGroups), 1);
    await acknowledge(page, afterConflict[1]);
    await page.evaluate(() => document.querySelectorAll('#pane-side [role="row"]')[1].remove());
    await page.clock.runFor(700);
    const resolved = await packets(page);
    assert.equal(resolved.length, 3);
    assert.deepEqual(resolved[2].conversations.map(item => [item.conversationKey, item.displayName]), [[peer, '当前可核验的合成群名']]);
    assert.equal(await page.evaluate(() => window.__zhikeWsBackgroundTick().groupDirectoryDisputedGroups), 0);
    await acknowledge(page, resolved[2]);
    await page.evaluate(duplicate => document.querySelector('#pane-side').insertAdjacentHTML('beforeend', duplicate), row(peer, '再次出现的冲突名称'));
    await page.clock.runFor(700);
    assert.equal((await packets(page)).length, 3, 'An unchanged mounted copy still prevents a conflicting rename');
    assert.doesNotMatch(JSON.stringify(await packets(page)), /暂时冲突|再次出现/);
  });

  await t.test('a missing catalog receipt retries the current group and ignores an old acknowledgement', async t => {
    const page = await fixture(t, markup('尚未确认收据的合成群'), { clock:true });
    await page.clock.runFor(600);
    const [initial] = await packets(page);
    await page.evaluate(() => { document.querySelector('[data-testid="cell-frame-title"]').textContent = '重试时的最新合成群'; });
    await page.clock.runFor(30500);
    const retried = await packets(page);
    assert.equal(retried.length, 2);
    assert.deepEqual(retried[1].conversations.map(item => item.displayName), ['重试时的最新合成群']);
    await acknowledge(page, initial);
    await page.evaluate(() => { document.querySelector('[data-testid="cell-frame-title"]').textContent = '等待当前收据的合成群'; });
    await page.clock.runFor(700);
    assert.equal((await packets(page)).length, 2);
    await acknowledge(page, retried[1]);
    await page.clock.runFor(700);
    const received = await packets(page);
    assert.equal(received.length, 3);
    assert.deepEqual(received[2].conversations.map(item => item.displayName), ['等待当前收据的合成群']);
  });
});

test('Dedicated WhatsApp discovery with counted Chinese filters', groupTimeout, async t => {
  function chineseGroupBar(groupsCaption, groupsAriaLabel = '') {
    const barRole = groupsAriaLabel ? ' role="tablist" aria-label="聊天筛选"' : '';
    const tabRole = groupsAriaLabel ? ' role="tab"' : '';
    return `<div class="filters"${barRole}>
      <button id="all-filter" data-tab="3"${tabRole} aria-selected="true">所有</button>
      ${groupsCaption ? `<button id="pill-label-filter-2" data-tab="3"${tabRole} aria-selected="false" ${groupsAriaLabel}>${groupsCaption}</button>` : ''}
      <button id="unread-pill" data-tab="3"${tabRole} aria-selected="false">未读 <span aria-hidden="true">14</span></button>
      <button id="favorites-pill" data-tab="3"${tabRole} aria-selected="false">特别关注</button>
      <button id="custom-groups-pill" data-tab="3" data-testid="chat_list_filter_button_pill_label_item_4"${tabRole} aria-selected="false">群组 14</button>
      <button id="${groupsCaption ? 'additional-filters' : 'unrelated-add'}" data-tab="3" aria-pressed="false" aria-label="更多筛选">+</button>
    </div>`;
  }

  for (const [label, groupsCaption, groupsAriaLabel, knownPeer, allSearch, groupsSearch] of [
    ['visible numeric badge', '群组 14', '', '', '搜索', '搜索'],
    ['nested accessible badge', '<span>群组</span><span aria-hidden="true">14</span>', 'aria-label="群组（14）"', '12035550881@g.us', '搜索或开始新聊天', '搜索群组聊天'],
  ]) {
    await t.test(`Simplified Chinese Groups with a ${label} scans with the chat closed`, async t => {
      const names = Array.from({ length:17 }, (_, index) => `合成目录群 ${index + 1}`);
      const allRows = Array.from({ length:20 }, (_, index) => titleRow(`原列表会话 ${index + 1}`)).join('') +
        '<div role="row" data-chat-id="15555550101@c.us"><span dir="auto" title="私聊保留未读">私聊保留未读</span> <span id="private-unread" aria-label="14 条未读消息">14</span></div>';
      const groupsRows = names.map((name, index) => {
        const identity = index === 0 && knownPeer ? `data-chat-id="${knownPeer}"` : '';
        const quoted = index === 1 ? '<blockquote><span data-testid="last-msg" data-id="false_12035550882@g.us_MSG1" title="合成引用干扰">合成引用干扰</span></blockquote>' : '';
        return `<div role="row" ${identity}><div role="gridcell"><span data-testid="cell-frame-title">${name}</span>${quoted}</div></div>`;
      }).join('') + '<div role="row" data-chat-id="15555550101@c.us"><span dir="auto" title="私聊假候选">私聊假候选</span></div>';
      const page = await fixture(t, `<section><aside id="side"><input placeholder="${allSearch}">${chineseGroupBar(groupsCaption, groupsAriaLabel)}
        <div id="pane-side" style="overflow-y:auto;height:140px;width:380px">${allRows}</div></aside><section id="main" hidden></section></section>`);
      await page.evaluate(({ groupsRows, allRows, allSearch, groupsSearch }) => {
        const controls = document.querySelector('.filters');
        const viewport = document.querySelector('#pane-side');
        const search = document.querySelector('#side input');
        let unread = true;
        viewport.scrollTop = 67;
        viewport.addEventListener('click', () => { unread = false; });
        controls.addEventListener('click', event => {
          const selected = event.target.closest('button');
          if (selected?.id !== 'all-filter' && selected?.id !== 'pill-label-filter-2') return;
          for (const chip of controls.querySelectorAll('[aria-selected]')) chip.setAttribute('aria-selected', String(chip === selected));
          const groups = selected.id === 'pill-label-filter-2';
          setTimeout(() => {
            viewport.innerHTML = groups ? groupsRows : allRows;
            if (!unread) viewport.querySelector('#private-unread')?.remove();
            search.placeholder = groups ? groupsSearch : allSearch;
          }, 350);
        });
      }, { groupsRows, allRows, allSearch, groupsSearch });
      const scan = await result(page);
      assert.equal(scan.supported, true, `${label} must identify the official Groups filter (${scan.reason ?? 'no error'})`);
      assert.equal(scan.groupDiscovery.openedPane, 'no-visible-pane');
      assert.deepEqual(scan.groupConversations.map(row => row.groupJid), knownPeer ? [knownPeer] : []);
      assert.deepEqual(scan.unverifiedGroupNames, knownPeer ? names.slice(1) : names);
      await page.waitForFunction(() => document.querySelector('#all-filter').getAttribute('aria-selected') === 'true'
        && document.querySelector('#pane-side').scrollTop === 67
        && document.querySelector('#pane-side [role="row"] [data-testid="cell-frame-title"]').textContent === '原列表会话 1');
      const retained = await page.evaluate(() => ({
        clicks:window.clicks,
        packets:window.packets,
        unread:document.querySelector('#private-unread')?.getAttribute('aria-label'),
        filterBadge:document.querySelector('#unread-pill')?.textContent.trim(),
        search:document.querySelector('#side input').placeholder,
      }));
      assert.deepEqual(retained.clicks, ['pill-label-filter-2', 'all-filter']);
      assert.equal(retained.unread, '14 条未读消息');
      assert.equal(retained.filterBadge, '未读 14');
      assert.equal(retained.search, allSearch);
      assert.deepEqual(retained.packets.flatMap(packet => packet.conversations.map(row => row.conversationKey)), knownPeer ? [knownPeer] : []);
      assert.ok(retained.packets.every(packet => !packet.messages?.length && !packet.groupEvents?.length));
      assert.doesNotMatch(JSON.stringify(retained.packets), /12035550882|15555550101|合成目录群 2|合成引用干扰|私聊假候选/);
    });
  }

  await t.test('a custom Groups label and a foreign numeric Groups filter cannot attest the Chinese directory', async t => {
    const page = await fixture(t, `<aside id="side"><input placeholder="搜索">${chineseGroupBar('')}
      <div id="pane-side">${titleRow('仅私聊的可见名称')}</div></aside>
      <div role="tablist" aria-label="其他视图"><button role="tab" aria-selected="true">所有</button>
      <button role="tab" aria-selected="false">群组 14</button></div>`);
    const scan = await result(page);
    assert.deepEqual(scan, { supported:false, reason:'group-filter-unavailable', filterDiagnostic:'group-control-unavailable' });
    assert.deepEqual(await page.evaluate(() => ({ clicks:window.clicks, packets:window.packets })), { clicks:[], packets:[] });
  });

  async function changeChineseChipOnly(page) {
    await page.evaluate(() => {
      const controls = document.querySelector('.filters');
      controls.addEventListener('click', event => {
        const selected = event.target.closest('button');
        if (selected?.id !== 'all-filter' && selected?.id !== 'pill-label-filter-2') return;
        for (const chip of controls.querySelectorAll('[aria-selected]')) chip.setAttribute('aria-selected', String(chip === selected));
      });
    });
  }

  for (const search of ['搜索', '搜索或开始新聊天']) {
    await t.test(`unchanged Chinese rows with the ${search} placeholder yield only verified group identities`, async t => {
      const peer = '12035550883@g.us';
      const page = await fixture(t, `<aside id="side"><input placeholder="${search}">${chineseGroupBar('群组 14')}
        <div id="pane-side"><div role="row" data-chat-id="${peer}"><span dir="auto" title="已核验的合成群">已核验的合成群</span></div>
        <div role="row"><span data-testid="cell-frame-title">未核验的聊天名称</span>
        <span data-testid="last-msg" data-id="false_12035550884@g.us_MSG1">未核验的预览</span></div>
        <div role="row" data-contact-id="15555550101"><span dir="auto" title="合成联系人">合成联系人</span></div></div></aside>`);
      await changeChineseChipOnly(page);
      const scan = await result(page);
      assert.equal(scan.supported, true, scan.reason);
      assert.deepEqual(scan.groupConversations.map(row => row.groupJid), [peer]);
      assert.deepEqual(scan.unverifiedGroupNames ?? [], []);
      await page.waitForFunction(() => document.querySelector('#all-filter').getAttribute('aria-selected') === 'true');
      const retained = await page.evaluate(() => ({ clicks:window.clicks, packets:window.packets }));
      assert.deepEqual(retained.clicks, ['pill-label-filter-2', 'all-filter']);
      const explicitPackets = retained.packets.filter(packet => packet.scanId === scan.groupDiscovery.scanId);
      assert.deepEqual(explicitPackets.flatMap(packet => packet.conversations.map(row => row.conversationKey)), [peer]);
      assert.doesNotMatch(JSON.stringify(retained.packets), /未核验的聊天名称|未核验的预览|合成联系人|12035550884|15555550101/);
    });
  }

  await t.test('unchanged Chinese rows with the All search placeholder and no verified peer remain unresolved', async t => {
    const page = await fixture(t, `<aside id="side"><input placeholder="搜索或开始新聊天">${chineseGroupBar('群组 14')}
      <div id="pane-side">${titleRow('保留私聊')}<div role="row" data-contact-id="15555550101">合成联系人</div></div></aside>`);
    await page.clock.install();
    await changeChineseChipOnly(page);
    const token = randomUUID().replaceAll('-', '');
    for (let poll = 0; poll < 3; poll++) {
      assert.equal((await page.evaluate(key => window.__zhikeWsDiscoverGroupFilter(key), token)).switchPending, true);
    }
    await page.clock.fastForward(7200);
    assert.deepEqual(await page.evaluate(key => window.__zhikeWsDiscoverGroupFilter(key), token),
      { supported:false, reason:'group-filter-unverified' });
    assert.deepEqual(await page.evaluate(() => ({ clicks:window.clicks, packets:window.packets })),
      { clicks:['pill-label-filter-2', 'all-filter'], packets:[] });
  });
});

test('Group discovery returns the same read and unread groups as the unread badge changes or disappears', groupTimeout, async t => {
  const peers = Array.from({ length:17 }, (_, index) => `${12035552000 + index}@g.us`);
  const rows = peers.map((peer, index) => `<div role="row" data-chat-id="${peer}">
    <span data-testid="cell-frame-title">合成群 ${index + 1}</span>${index === 0 ? '<span aria-label="未读">1</span>' : ''}</div>`).join('');
  const page = await fixture(t, `<aside id="side"><input placeholder="搜索群组对话">
    <div role="tablist"><button role="tab" aria-selected="false">所有</button>
      <button role="tab" aria-selected="true">群组<span id="group-unread"></span></button>
      <button role="tab" aria-selected="false">未读</button></div><div id="pane-side">${rows}</div></aside>`);
  for (const badge of ['', '0', '2', '14', '99+', '（１，２３４）', '100000']) {
    await page.locator('#group-unread').evaluate((node, value) => { node.textContent = value; }, badge);
    const scan = await result(page);
    assert.equal(scan.supported, true);
    assert.equal(scan.groupDiscovery.verifiedGroupCount, peers.length);
    const scanId = scan.groupDiscovery.scanId;
    await page.waitForFunction(id => window.packets.some(packet => packet.scanId === id && packet.coverage === 'page-list-scanned'), scanId);
    const storedPeers = await page.evaluate(id => window.packets.filter(packet => packet.scanId === id)
      .flatMap(packet => packet.conversations.map(row => row.conversationKey)), scanId);
    assert.deepEqual(storedPeers, peers);
  }
  assert.deepEqual(await page.evaluate(() => window.clicks), []);
});

test('Dedicated WhatsApp discovery with wrapped Chinese filters', groupTimeout, async t => {
  for (const [wrapped, empty] of [[false, false], [true, false], [true, true]]) {
    await t.test(`Chinese toolbar uses ${wrapped ? 'one state wrapper per button' : 'focusable div controls with data-state'}${empty ? ' and an empty Groups view' : ''}`, async t => {
      const chips = [
        ['all', '所有', 'active'], ['groups', '<span>群组</span> <span aria-hidden="true">14</span>', 'inactive'],
        ['unread', '未读 14', 'inactive'], ['favorites', '特别关注', 'inactive'],
      ].map(([key, caption, state]) => wrapped
        ? `<div data-state="${state}"><button id="state-${key}">${caption}</button></div>`
        : `<div id="state-${key}" tabindex="${state === 'active' ? 0 : -1}" data-state="${state}">${caption}</div>`).join('');
      const allRows = titleRow('原列表的合成私聊') + (wrapped ? '<div role="row"><button id="row-fake-filter" aria-pressed="true">群组 14</button></div>' : '');
      const groupsRows = empty ? '' : titleRow('确认筛选后出现的合成群');
      const header = `<input placeholder="搜索或开始新聊天"><div role="toolbar" aria-label="聊天筛选">${chips}
          <button id="custom-wrapped" data-testid="chat_list_filter_button_pill_label_item_4">群组 14</button>
          <button id="add-filter" aria-label="添加列表">+</button>
        </div>`;
      const trailingDecoy = empty ? '' : `<div role="toolbar" aria-label="聊天筛选"><button id="post-list-all" aria-pressed="true">所有</button>
        <button id="post-list-fake" aria-pressed="false">群组 14</button><button aria-pressed="false">未读 14</button></div>`;
      const listing = wrapped
        ? `<section aria-label="聊天列表">${header}<div class="row-viewport">${allRows}</div>${trailingDecoy}</section>`
        : `${header}<div id="pane-side" class="row-viewport">${allRows}</div>`;
      const page = await fixture(t, `<aside id="side">${listing}</aside><section id="main" hidden></section>`);
      await page.evaluate(({ allRows, groupsRows }) => {
        const bar = document.querySelector('[role="toolbar"]');
        const pane = document.querySelector('.row-viewport');
        const search = document.querySelector('#side input');
        bar.addEventListener('click', event => {
          const selected = event.target.closest('#state-all, #state-groups');
          if (!selected) return;
          for (const chip of bar.querySelectorAll('[data-state]')) chip.dataset.state = chip === selected || chip.contains(selected) ? 'active' : 'inactive';
          const groups = selected.id === 'state-groups';
          search.placeholder = groups ? '搜索群组聊天' : '搜索或开始新聊天';
          pane.innerHTML = groups ? groupsRows : allRows;
        });
      }, { allRows, groupsRows });
      const scan = await result(page);
      assert.equal(scan.supported, true, `The sidebar toolbar should be identifiable (${scan.filterDiagnostic ?? 'no diagnostic'})`);
      assert.deepEqual(scan.groupConversations, []);
      assert.deepEqual(scan.unverifiedGroupNames, empty ? [] : ['确认筛选后出现的合成群']);
      if (empty) assert.equal(scan.groupDiscovery.observedRows, 0);
      await page.waitForFunction(() => document.querySelector('#side input').placeholder === '搜索或开始新聊天');
      assert.deepEqual(await page.evaluate(() => ({ clicks:window.clicks, packets:window.packets })),
        { clicks:['state-groups', 'state-all'], packets:[] });
    });
  }

  await t.test('a definite scoped Groups search can identify an already filtered toolbar without selection attributes', async t => {
    const page = await fixture(t, `<aside id="side"><input placeholder="搜索群聊">${chineseBarWithoutSelection('groups')}
      <div id="pane-side">${titleRow('已有官方群组筛选的合成群')}</div></aside><section id="main" hidden></section>`);
    const scan = await result(page);
    assert.equal(scan.supported, true, scan.filterDiagnostic);
    assert.deepEqual(scan.groupConversations, []);
    assert.deepEqual(scan.unverifiedGroupNames, ['已有官方群组筛选的合成群']);
    assert.deepEqual(await page.evaluate(() => ({ clicks:window.clicks, packets:window.packets })), { clicks:[], packets:[] });
  });
});

test('Accessible filter labels stay bound to their controls across locales, themes and widths', groupTimeout, async t => {
  for (const [locale, labels, searchHint, width, theme] of [
    ['fr', ['Toutes', 'Non lues', 'Groupes'], 'Rechercher des discussions de groupe', 520, 'dark'],
    ['de', ['Alle', 'Ungelesen', 'Gruppen'], 'Gruppenchats durchsuchen', 1280, 'light'],
  ]) {
    await t.test(locale, async t => {
      const buttons = labels.map((label, i) => `<div>
        <button role="tab" aria-selected="${i === 0}" aria-labelledby="n${i}" id="b${i}">•</button><span id="n${i}">${label}</span>
      </div>`).join('');
      const page = await fixture(t, `<html lang="${locale}"><style>:root {color-scheme:light dark}</style>
        <aside id="side"><input><div role="tablist">${buttons}</div>
        <div id="pane-side"><div role="row" data-chat-type="private">Direct</div></div></aside></html>`);
      await page.setViewportSize({ width, height:680 });
      await page.emulateMedia({ colorScheme:theme });
      await page.evaluate(hint => {
        document.querySelector('[role="tablist"]').addEventListener('click', ({ target }) => {
          const groups = target.id === 'b2';
          document.querySelectorAll('[role="tab"]').forEach(chip => chip.setAttribute('aria-selected', String(target === chip)));
          document.querySelector('input').placeholder = groups ? hint : '';
          document.querySelector('#pane-side').innerHTML = groups
            ? '<div role="row" data-chat-id="12035558881@g.us"><span data-testid="cell-frame-title">Fixture</span></div>'
            : '<div role="row" data-chat-type="private">Direct</div>';
        });
      }, searchHint);
      const scan = await result(page);
      assert.equal(scan.supported, true);
      assert.deepEqual(scan.groupConversations.map(row => row.groupJid), ['12035558881@g.us']);
      await page.waitForFunction(() => document.querySelector('#b0').getAttribute('aria-selected') === 'true');
      assert.deepEqual(await page.evaluate(() => window.clicks), ['b2', 'b0']);
    });
  }
  await t.test('a reference to a chat row cannot name a filter', async t => {
    const page = await fixture(t, `<aside id="side"><div role="tablist">
      <button role="tab" aria-selected="true">Alle</button><button role="tab">Ungelesen</button>
      <button role="tab" aria-labelledby="outside">•</button></div>
      <div id="pane-side"><div role="row" data-chat-type="private"><span id="outside">Gruppen</span></div></div></aside>`);
    const scan = await result(page);
    assert.equal(scan.supported, false);
    assert.deepEqual(await page.evaluate(() => [window.clicks, window.packets]), [[], []]);
  });
});

test('Dedicated WhatsApp discovery from an owned Groups search', groupTimeout, async t => {
  function paintedChineseSearch(hint, accessible = false) {
    return `<div role="search"><div role="searchbox" contenteditable="true" style="min-height:24px"${accessible ? ` aria-placeholder="${hint}"` : ''}></div>
      <div aria-hidden="true">${hint}</div></div>`;
  }

  function opaqueChinesePills(focusable = false) {
    const currentTabStop = focusable ? ' tabindex="0"' : '';
    const otherTabStops = focusable ? ' tabindex="-1"' : '';
    return `<div class="filter-strip"><div${otherTabStops}><span>所有</span></div><div${currentTabStop}><span>群组</span><span>14</span></div>
      <div${otherTabStops}><span>未读</span><span>14</span></div><div${otherTabStops}><span>特别关注</span></div><div${otherTabStops}>＋</div></div>`;
  }
  const groupSearchHint = '搜索群组对话';
  const privateSearchRows = '<div role="row" data-chat-id="15555550161@c.us"><span dir="auto" title="合成私聊名称">合成私聊名称</span>' +
    '<span data-testid="last-msg" data-id="false_12035550893@g.us_MSG1">合成私聊内容</span></div>';
  const searchVerifiedPeer = '12035550892@g.us';
  const verifiedSearchRows = `<div role="row" data-chat-id="${searchVerifiedPeer}"><span dir="auto" title="核验合成群">核验合成群</span></div>` +
    titleRow('仅有名称的合成群组') + privateSearchRows;
  const toolbarlessGroups = (focusable = false) => `<aside id="side">${paintedChineseSearch(groupSearchHint)}${opaqueChinesePills(focusable)}
    <div id="pane-side" style="height:140px;overflow-y:auto"><div style="height:38px"></div>${verifiedSearchRows}
      <div style="height:180px"></div></div></aside><section id="main" hidden></section>`;

  for (const focusable of [false, true]) {
    await t.test(`the screenshot Groups search hint attests the owned list with ${focusable ? 'focusable' : 'noninteractive'} opaque chips`, async t => {
      const page = await fixture(t, toolbarlessGroups(focusable));
      await page.evaluate(focusable => {
        if (focusable) document.querySelector('.filter-strip [tabindex="0"]').focus();
        document.querySelector('#pane-side').scrollTop = 27;
      }, focusable);
      const token = randomUUID().replaceAll('-', '');
      const scan = await result(page, token);
      assert.equal(scan.supported, true, scan.filterDiagnostic);
      assert.equal(scan.coverage, 'scan-started', 'The scoped group search permits discovery beyond the passive single viewport');
      assert.deepEqual(scan.groupConversations.map(row => row.groupJid), [searchVerifiedPeer]);
      assert.equal(scan.groupDiscovery.verifiedGroupCount, 1, 'The visible badge does not establish group identities');
      assert.deepEqual(scan.unverifiedGroupNames ?? [], []);
      await page.waitForFunction(id => window.packets.some(packet => packet.scanId === id), scan.groupDiscovery.scanId, { timeout:5000 });
      const captured = await page.evaluate(id => window.packets.filter(packet => packet.scanId === id), scan.groupDiscovery.scanId);
      assert.deepEqual(captured.flatMap(packet => packet.conversations.map(row => row.conversationKey)), [searchVerifiedPeer]);
      assert.ok(captured.every(packet => !packet.messages?.length && !packet.groupEvents?.length && packet.groupFilterToken === token));
      assert.doesNotMatch(JSON.stringify({ scan, captured }), /仅有名称|合成私聊|15555550161|12035550893/);
      assert.deepEqual(await page.evaluate(() => ({ clicks:window.clicks, scrollTop:document.querySelector('#pane-side').scrollTop })),
        { clicks:[], scrollTop:27 });
    });
  }

  await t.test('toolbar-less discovery loses its scope if the search becomes active before the first scan frame', async t => {
    const latePeer = '12035550894@g.us';
    const page = await fixture(t, toolbarlessGroups());
    const token = randomUUID().replaceAll('-', '');
    const started = await page.waitForFunction(({ token, latePeer }) => {
      const scan = window.__zhikeWsDiscoverGroupFilter(token);
      if (scan.switchPending) return false;
      if (scan.scanning) {
        document.querySelector('[role="searchbox"]').textContent = '输入的合成查询';
        const lateRow = document.createElement('div');
        lateRow.setAttribute('role', 'row');
        lateRow.setAttribute('data-chat-id', latePeer);
        lateRow.textContent = '输入检索后才出现的合成群';
        document.querySelector('#pane-side').prepend(lateRow);
      }
      return scan;
    }, { token, latePeer }, { polling:120, timeout:8500 });
    const scan = await started.jsonValue();
    await started.dispose();
    assert.equal(scan.coverage, 'scan-started');
    await page.waitForFunction(id => {
      const observed = window.__zhikeWsBackgroundTick().groupDiscovery;
      return observed?.scanId === id && observed.coverage === 'page-list-interrupted';
    }, scan.groupDiscovery.scanId, { timeout:5000 });
    assert.deepEqual(await page.evaluate(key => ({ clicks:window.clicks,
      scopedPackets:window.packets.filter(packet => packet.groupFilterToken === key) }), token), { clicks:[], scopedPackets:[] });
  });

  for (const scenario of ['generic search', 'unrelated search decoys', 'contradictory toolbar selection']) {
    await t.test(`opaque Chinese chips cannot attest Groups with ${scenario}`, async t => {
      const conflicting = scenario === 'contradictory toolbar selection';
      const spoofed = scenario === 'unrelated search decoys';
      const controls = conflicting ? `<div role="toolbar" aria-label="聊天筛选"><button aria-pressed="true">所有</button>
        <button aria-pressed="false">群组 14</button><button aria-pressed="false">未读 14</button></div>` : opaqueChinesePills();
      const ownHint = conflicting ? groupSearchHint : '搜索或开始新聊天';
      const rowDecoy = spoofed ? `<div role="row" data-chat-type="direct">${paintedChineseSearch(groupSearchHint)}</div>` : '';
      const foreignDecoy = spoofed ? `<section id="main">${paintedChineseSearch(groupSearchHint)}</section>` : '<section id="main" hidden></section>';
      const page = await fixture(t, `<aside id="side">${paintedChineseSearch(ownHint, conflicting)}${controls}
        <div id="pane-side">${titleRow('不应返回的会话名称')}${privateSearchRows}${rowDecoy}</div></aside>${foreignDecoy}`);
      const scan = await result(page);
      assert.deepEqual(scan, { supported:false, reason:'group-filter-unavailable', filterDiagnostic:'filter-bar-unverified',
        filterToolbarDetail:conflicting ? 'active-conflicting' : 'toolbar-not-found' });
      assert.deepEqual(await page.evaluate(() => ({ clicks:window.clicks, packets:window.packets })), { clicks:[], packets:[] });
    });
  }
});

test('Dedicated WhatsApp discovery with unverified Chinese filters', groupTimeout, async t => {
  await t.test('two distinct eligible Chinese toolbar families still require unambiguous ownership', async t => {
    const duplicateBars = ['all', 'groups'].map(selected => `<div role="toolbar" aria-label="聊天筛选">
      <button aria-pressed="${selected === 'all'}">所有</button><button aria-pressed="${selected === 'groups'}">群组 14</button>
      <button aria-pressed="false">未读 14</button></div>`).join('');
    const page = await fixture(t, `<aside id="side"><input placeholder="搜索或开始新聊天">${duplicateBars}
      <div id="pane-side">${titleRow('存在两个筛选栏的合成私聊')}</div></aside>`);
    assert.deepEqual(await result(page), { supported:false, reason:'group-filter-unavailable', filterDiagnostic:'filter-bar-unverified',
      filterToolbarDetail:'controls-conflicting' });
    assert.deepEqual(await page.evaluate(() => ({ clicks:window.clicks, packets:window.packets })), { clicks:[], packets:[] });
  });

  for (const peer of ['12035550885@g.us', '']) {
    await t.test(`an unverified Chinese toolbar ${peer ? 'returns only visible owned group IDs' : 'retains its diagnostic with no verified IDs'}`, async t => {
      const page = await fixture(t, `<aside id="side" style="width:430px"><input placeholder="搜索或开始新聊天">${chineseBarWithoutSelection('all')}
        <div id="pane-side" style="height:210px;overflow-y:auto">
          <div style="height:28px"></div>
          <div role="row" style="min-height:22px" ${peer ? `data-chat-id="${peer}"` : 'data-chat-type="group"'}>
            <span dir="auto" title="独立核验合成群">独立核验合成群</span></div>
          <div role="row" style="min-height:22px" data-chat-type="group"><span dir="auto" title="只读名称干扰">只读名称干扰</span></div>
          <div role="row" style="min-height:22px" data-contact-id="15555550109"><span dir="auto" title="只读私聊干扰">只读私聊干扰</span>
            <span data-testid="last-msg" data-id="false_12035550886@g.us_MSG1">只读私聊预览</span></div>
          <div role="row" style="min-height:22px" data-chat-id="12035550887@g.us" data-contact-id="15555550110">互相冲突的身份</div>
          <div role="row" style="min-height:22px"><span dir="auto" title="只有预览信号">只有预览信号</span>
            <span data-testid="last-msg" data-id="false_12035550891@g.us_MSG3">独立证据缺失</span></div>
          <div role="row" style="min-height:22px"><span dir="auto" title="只在引用中的群">只在引用中的群</span>
            <blockquote><span data-testid="last-msg" data-id="false_12035550888@g.us_MSG2">引用干扰</span></blockquote></div>
          <div role="row" hidden data-chat-id="12035550889@g.us">隐藏的合成群</div>
          <div style="height:420px"></div>
          <div role="row" data-chat-id="12035550890@g.us">未进入当前视口的合成群</div>
        </div></aside><section id="main" hidden></section>`);
      await page.evaluate(() => { document.querySelector('#pane-side').scrollTop = 17; });
      const token = randomUUID().replaceAll('-', '');
      const scan = await result(page, token);
      if (peer) {
        assert.equal(scan.supported, true);
        assert.equal(scan.coverage, 'verified-visible-sidebar');
        assert.equal(scan.filterDiagnostic, 'filter-bar-unverified');
        assert.equal(scan.filterToolbarDetail, undefined);
        assert.equal(scan.groupDiscovery.verifiedGroupCount, 1, 'The Groups badge is not an identity or membership count');
        assert.equal(scan.groupDiscovery.state, 'awaiting-commit');
        assert.deepEqual(scan.groupConversations.map(row => row.groupJid), [peer]);
        assert.deepEqual(scan.unverifiedGroupNames ?? [], []);
        const captured = await page.evaluate(id => window.packets.filter(packet => packet.scanId === id), scan.groupDiscovery.scanId);
        assert.deepEqual(captured.flatMap(packet => packet.conversations.map(row => row.conversationKey)), [peer]);
        assert.ok(captured.every(packet => !packet.messages?.length && !packet.groupEvents?.length && packet.groupFilterToken === token));
        assert.doesNotMatch(JSON.stringify({ scan, captured }), /只读名称干扰|只读私聊|引用干扰|只有预览信号|独立证据缺失|15555550109|15555550110|1203555088[6-9]|1203555089[01]/);
      } else {
        assert.deepEqual(scan, { supported:false, reason:'group-filter-unavailable', filterDiagnostic:'filter-bar-unverified',
          filterToolbarDetail:'active-unobserved' });
        assert.equal(await page.evaluate(() => window.packets.filter(packet => packet.groupFilterToken).length), 0);
      }
      assert.deepEqual(await page.evaluate(() => ({ clicks:window.clicks, scrollTop:document.querySelector('#pane-side').scrollTop })),
        { clicks:[], scrollTop:17 });
    });
  }
});

test('Dedicated WhatsApp Groups directory works without an opened conversation', groupTimeout, async t => {
  await t.test('reused Business row and native pills without role=tab', async t => {
    const page = await fixture(t, `<div id="side"><input placeholder="Search">${groupControls('all')}
      <div id="pane-side">${titleRow('Prior private title')}</div></div>`);
    await page.evaluate(() => {
      const controls = document.querySelector('.filters');
      const original = document.querySelector('[data-testid="cell-frame-title"]');
      controls.addEventListener('click', event => {
        const selected = event.target.closest('button');
        if (selected?.id !== 'all-filter' && selected?.id !== 'pill-label-filter-2') return;
        for (const chip of controls.querySelectorAll('[aria-selected]')) chip.setAttribute('aria-selected', String(chip === selected));
        setTimeout(() => {
          original.textContent = selected.id === 'all-filter' ? 'Prior private title' : 'Reused group row';
        }, 470);
      });
    });
    const scan = await result(page);
    assert.deepEqual(scan.groupConversations, []);
    assert.deepEqual(scan.unverifiedGroupNames, ['Reused group row']);
    assert.equal(scan.groupDiscovery.openedPane, 'no-visible-pane');
    await page.waitForFunction(() => document.querySelector('[data-testid="cell-frame-title"]').textContent === 'Prior private title');
    assert.deepEqual(await page.evaluate(() => window.clicks), ['pill-label-filter-2', 'all-filter']);
    assert.deepEqual(await page.evaluate(() => window.packets), []);
  });

  for (const [mode, search] of [
    ['input placeholder', '<input placeholder="Search or start a new chat">'],
    ['painted search hint', '<div><div role="textbox" contenteditable="true"></div><span aria-hidden="true" class="hint">Search or start a new chat</span></div>'],
  ]) {
    await t.test(`scoped Business ${mode} attests an unchanged rendered list`, async t => {
      const page = await fixture(t, `<section><aside id="side">${search}${groupControls('all')}</aside>
        <div id="pane-side">${titleRow('Same group row')}</div></section>`);
      await page.evaluate(() => {
        const controls = document.querySelector('.filters');
        controls.addEventListener('click', event => {
          const selected = event.target.closest('button');
          if (selected?.id !== 'all-filter' && selected?.id !== 'pill-label-filter-2') return;
          for (const chip of controls.querySelectorAll('[aria-selected]')) chip.setAttribute('aria-selected', String(chip === selected));
          const label = selected.id === 'all-filter' ? 'Search or start a new chat' : 'Search group chats';
          const input = document.querySelector('input');
          if (input) input.placeholder = label;
          else document.querySelector('.hint').textContent = label;
        });
      });
      const scan = await result(page);
      assert.deepEqual(scan.unverifiedGroupNames, ['Same group row']);
      assert.deepEqual(scan.groupConversations, []);
      await page.waitForFunction(() => window.clicks.length === 2);
      assert.deepEqual(await page.evaluate(() => window.clicks), ['pill-label-filter-2', 'all-filter']);
      assert.deepEqual(await page.evaluate(() => window.packets), []);
    });
  }

  await t.test('replacing the viewport with identical private rows does not verify Groups', async t => {
    const page = await fixture(t, `<div id="side"><input placeholder="Search">${groupControls('all')}
      <div id="pane-side">${titleRow('Unchanged private title')}</div></div>`);
    await page.clock.install();
    await page.evaluate(() => {
      const controls = document.querySelector('.filters');
      controls.addEventListener('click', event => {
        const selected = event.target.closest('button');
        if (selected?.id !== 'all-filter' && selected?.id !== 'pill-label-filter-2') return;
        for (const chip of controls.querySelectorAll('[aria-selected]')) chip.setAttribute('aria-selected', String(chip === selected));
        const prior = document.querySelector('#pane-side');
        prior.replaceWith(prior.cloneNode(true));
      });
    });
    const token = randomUUID().replaceAll('-', '');
    for (let poll = 0; poll < 3; poll++)
      assert.equal((await page.evaluate(key => window.__zhikeWsDiscoverGroupFilter(key), token)).switchPending, true);
    await page.clock.fastForward(7200);
    assert.deepEqual(await page.evaluate(key => window.__zhikeWsDiscoverGroupFilter(key), token),
      { supported:false, reason:'group-filter-unverified' });
    assert.deepEqual(await page.evaluate(() => ({ clicks:window.clicks, packets:window.packets })),
      { clicks:['pill-label-filter-2', 'all-filter'], packets:[] });
  });

  await t.test('preselected Groups waits for list hydration and limits the temporary name preview', async t => {
    const page = await fixture(t, `<section><aside id="side"><input placeholder="Search group chats">${groupControls('groups')}</aside>
      <div id="pane-side" aria-busy="true" style="min-height:30px"></div></section>`);
    const token = randomUUID().replaceAll('-', '');
    assert.equal((await page.evaluate(key => window.__zhikeWsDiscoverGroupFilter(key), token)).switchPending, true);
    const rows = Array.from({ length:31 }, (_, index) => titleRow(`Directory group ${index + 1}`)).join('');
    await page.evaluate(html => {
      setTimeout(() => {
        const viewport = document.querySelector('#pane-side');
        viewport.innerHTML = html;
        viewport.removeAttribute('aria-busy');
      }, 580);
    }, rows);
    const scan = await result(page, token);
    assert.equal(scan.unverifiedGroupNames.length, 30);
    assert.equal(scan.unverifiedGroupNamesTruncated, true);
    assert.equal(scan.groupDiscovery.unidentifiedGroupRows, 31);
    assert.equal(scan.groupDiscovery.rowIdentityIssue, 'missing-field');
    assert.deepEqual(scan.groupConversations, []);
    assert.deepEqual(await page.evaluate(() => ({ clicks:window.clicks, packets:window.packets })), { clicks:[], packets:[] });
  });

  await t.test('identity diagnostics distinguish an unusable field from conflicting group peers', async t => {
    for (const [attributes, issue] of [
      ['data-chat-id="unresolved"', 'unusable-field'],
      ['data-chat-id="12035550115@g.us" data-jid="12035550116@g.us"', 'conflicting'],
    ]) {
      const row = titleRow('Synthetic candidate').replace('role="row"', `role="row" ${attributes}`);
      const page = await fixture(t, `<div id="side"><input placeholder="Search group chats">${groupControls('groups')}
        <div id="pane-side">${titleRow('Name only')}${row}</div></div>`);
      const scan = await result(page);
      assert.equal(scan.groupDiscovery.rowIdentityIssue, issue);
      assert.deepEqual(scan.groupConversations, []);
      assert.deepEqual(await page.evaluate(() => ({ clicks:window.clicks, packets:window.packets })), { clicks:[], packets:[] });
    }
  });

  await t.test('a pending dedicated scan yields before the explicit filter reads the list', async t => {
    const page = await fixture(t, `<div id="side"><input placeholder="Search group chats">${groupControls('groups')}
      <div id="pane-side">${titleRow('Authorized rendered group')}</div></div>`);
    const token = randomUUID().replaceAll('-', '');
    const { scan, waiting } = await page.evaluate(key => ({
      scan:window.__zhikeWsDiscoverAll(false), waiting:window.__zhikeWsDiscoverGroupFilter(key),
    }), token);
    assert.equal(scan.scanning, true);
    assert.deepEqual(waiting, { supported:true, switchPending:true, waitingForMonitorVisit:true });
    const explicit = await result(page, token);
    assert.notEqual(explicit.groupDiscovery.scanId, scan.groupDiscovery.scanId);
    assert.deepEqual(explicit.unverifiedGroupNames, ['Authorized rendered group']);
    assert.deepEqual(await page.evaluate(() => window.clicks), []);
  });

  await t.test('short viewport scans all virtualized Groups rows', async t => {
    const page = await fixture(t, `<div id="side"><input placeholder="Search group chats">${groupControls('groups')}
      <div id="pane-side" style="height:90px;overflow-y:auto;position:relative">
        <div style="height:720px"><div role="row" style="position:absolute;top:0;height:70px" data-chat-id="12035550130@g.us"><span title="Virtual group 0" dir="auto">Virtual group 0</span></div></div>
      </div></div>`);
    await page.evaluate(() => {
      const viewport = document.querySelector('#pane-side');
      const row = viewport.querySelector('[role="row"]');
      viewport.addEventListener('scroll', () => {
        const index = Math.min(7, Math.floor(viewport.scrollTop / 90));
        row.style.top = `${index * 90}px`;
        row.setAttribute('data-chat-id', `${12035550130 + index}@g.us`);
        const title = row.querySelector('span');
        title.title = title.textContent = `Virtual group ${index}`;
      });
    });
    const token = randomUUID().replaceAll('-', '');
    const scan = await result(page, token);
    await page.waitForFunction(id => window.packets.some(packet => packet.scanId === id), scan.groupDiscovery.scanId);
    const captured = await page.evaluate(id => window.packets.filter(packet => packet.scanId === id)
      .flatMap(packet => packet.conversations.map(row => row.conversationKey)), scan.groupDiscovery.scanId);
    assert.deepEqual(captured, Array.from({ length:8 }, (_, index) => `${12035550130 + index}@g.us`));
    const handoff = await page.evaluate(({ scanId, token }) => {
      const take = (id, key) => window.__zhikeWsBackgroundTick({ scanId:id, token:key }).groupConversations;
      return [take(scanId, 'unrelated'), take(scanId + '-other', token), take(scanId, token), take(scanId, token)];
    }, { scanId:scan.groupDiscovery.scanId, token });
    assert.deepEqual(handoff[2].map(row => row.groupJid), captured);
    assert.ok(handoff[2].every(row => row.identityEvidence && row.displayName.startsWith('Virtual group')));
    assert.deepEqual([handoff[0], handoff[1], handoff[3]], [undefined, undefined, undefined]);
    assert.deepEqual(await page.evaluate(() => window.clicks), []);
  });
});

test('Dedicated group discovery derives literal peers only from the owning rendered row or primary cell', groupTimeout, async t => {
  const rows = `<div role="row" data-id="false_12035550761@g.us_3EB0ABCA_15555550901@lid"><span dir="auto" title="Shared title">Shared title</span></div>
    <div role="row"><div role="gridcell" data-id="true_12035550762@g.us_3EB0ABCB_15555550902@c.us"><span dir="auto" title="Shared title">Shared title</span></div></div>
    <div role="row" id="12035550763@g.us"><span dir="auto" title="Exact row identifier">Exact row identifier</span></div>
    <div role="row"><div role="gridcell" data-conversation-jid="12035550764@g.us"><span dir="auto" title="Owned cell identifier">Owned cell identifier</span></div></div>
    <div role="row"><div role="gridcell"><div><div tabindex="-1" data-chat-id="12035550765@g.us"><span data-testid="cell-frame-title">Owned row action</span></div></div></div></div>
    <div role="row"><span dir="auto" title="Owned preview frame">Owned preview frame</span><div data-testid="last-msg" data-message-id="false_12035550766@g.us_3EB0ABCC_15555550903@lid">Omit preview text</div></div>
    <div role="row" id="12035550771@g.us"><div role="gridcell" data-id="true_12035550772@g.us_3EB0ABCD_15555550904@c.us">Conflicting group peers</div></div>
    <div role="row" data-chat-id="15555550905@lid"><div role="gridcell" data-message-id="true_12035550773@g.us_3EB0ABCE_15555550905@lid">Conflicting direct peer</div></div>
    <div role="row" data-id="false_12035550774@g.us"><span dir="auto" title="Incomplete envelope">Incomplete envelope</span></div>
    <div role="row"><blockquote><div role="gridcell" data-jid="12035550775@g.us">Quoted group</div></blockquote></div>
    <div role="row"><div role="gridcell"><span data-testid="cell-frame-title">Actual primary cell</span></div>
      <div role="gridcell" id="12035550776@g.us">Secondary cell</div></div>
    <div role="row"><a><div data-testid="last-msg" data-id="false_12035550777@g.us_3EB0ABCF">Unowned anchor frame</div></a></div>
    <div role="row" id="react-position-14" data-row-id="12035550778"><a href="https://chat.whatsapp.com/FIXTUREINVITATION">Invitation only</a></div>
    <div role="row"><a href="https://web.whatsapp.com/send?phone=12035550779%40g.us">Unproven conversation link</a></div>
    <div role="row"><div><div tabindex="-1" data-chat-id="12035550780@g.us"><span title="Foreign action">Foreign action</span></div></div></div>`;
  const page = await fixture(t, `<section id="side"><input placeholder="Search group chats">${groupControls('groups')}
    <div id="pane-side">${rows}</div></section>`);
  const token = randomUUID().replaceAll('-', '');
  const scan = await result(page, token);
  const expected = [
    ['12035550761@g.us', 'owned-row-envelope'], ['12035550762@g.us', 'owned-row-envelope'],
    ['12035550763@g.us', 'owned-row-jid'], ['12035550764@g.us', 'owned-row-jid'],
    ['12035550765@g.us', 'owned-row-jid'], ['12035550766@g.us', 'scoped-preview-envelope'],
  ];
  assert.deepEqual(scan.groupConversations.map(row => [row.groupJid, row.identityEvidence]).sort(), expected);
  assert.equal(scan.groupConversations.find(row => row.groupJid === '12035550765@g.us').displayName, 'Owned row action');
  assert.deepEqual(scan.groupConversations.filter(row => row.displayName === 'Shared title').map(row => row.groupJid).sort(),
    ['12035550761@g.us', '12035550762@g.us']);
  await page.waitForFunction(key => window.packets.some(packet => packet.groupFilterToken === key), token);
  const observed = await page.evaluate(key => ({ clicks:window.clicks,
    packets:window.packets.filter(packet => packet.groupFilterToken === key) }), token);
  assert.deepEqual(observed.clicks, []);
  assert.deepEqual(observed.packets.flatMap(packet => packet.conversations.map(row => [row.conversationKey, row.identityEvidence])).sort(), expected);
  assert.equal(observed.packets.flatMap(packet => packet.conversations).find(row => row.conversationKey === '12035550765@g.us').displayName,
    'Owned row action');
  assert.doesNotMatch(JSON.stringify(observed.packets), /1555555090|3EB0ABC|Omit preview text|FIXTUREINVITATION|1203555077[1-9]|12035550780/);
});

test('A changed identity on an owned last-message frame resumes only the affected dedicated catalog row', groupTimeout, async t => {
  const peer = '12035550781@g.us';
  const page = await fixture(t, `<aside id="side"><div id="pane-side"><div role="row" data-chat-id="${peer}">
    <span dir="auto" title="Synthetic closed group">Synthetic closed group</span>
    <div data-testid="last-msg" data-id="false_15555550906@lid_3EB0ABE1"><span>Original synthetic preview</span>
      <blockquote><div data-testid="last-msg" data-message-id="false_12035550782@g.us_3EB0ABE2">Synthetic quote</div></blockquote>
    </div></div></div></aside>`, { clock:true });
  await page.clock.runFor(650);
  assert.deepEqual(await page.evaluate(() => window.packets), [], 'Contradictory owner evidence cannot be committed by the initial seed');
  await page.evaluate(() => {
    document.querySelector('[data-testid="last-msg"] span').textContent = 'Uncollected synthetic preview';
    document.querySelector('blockquote [data-testid="last-msg"]').setAttribute('data-message-id', 'true_12035550783@g.us_3EB0ABE3');
  });
  await page.clock.runFor(1000);
  assert.deepEqual(await page.evaluate(() => window.packets), []);
  await page.evaluate(jid => document.querySelector('[data-testid="last-msg"]').setAttribute('data-id', `false_${jid}_3EB0ABE4_15555550906@lid`), peer);
  await page.clock.runFor(1000);
  const observed = await page.evaluate(() => ({ clicks:window.clicks, packets:window.packets }));
  assert.deepEqual(observed.clicks, []);
  assert.deepEqual(observed.packets.flatMap(packet => packet.conversations.map(row => [row.conversationKey, row.adapterId, row.identityEvidence])),
    [[peer, 'web-dom-incremental-list', 'owned-row-jid']]);
  assert.doesNotMatch(JSON.stringify(observed.packets), /15555550906|3EB0ABE|(?:Original|Uncollected) synthetic preview|12035550782|12035550783/i);
});

test('Owned Groups scans report one bounded structure sample without exposing identities or private names', groupTimeout, async t => {
  const neutral = `<div role="row"><div role="gridcell"><span data-testid="cell-frame-title">Neutral pending group</span>
    <div><span data-chat-jid="12035550601@g.us">Synthetic neutral child</span></div></div></div>`;
  const nested = `<div role="row"><span data-testid="cell-frame-title">Nested pending group</span>
    <blockquote><span data-chat-jid="12035550602@g.us"><a href="https://fixture.invalid/opaque">Synthetic quoted message</a></span></blockquote></div>`;
  const conflict = `<div role="row" data-chat-id="12035550603@g.us" data-contact-id="15555550601@lid">
    <span data-testid="cell-frame-title">Mixed private name</span></div>`;
  const limited = `<div role="row"><span data-testid="cell-frame-title">Bounded sample row</span>
    ${'<span>Non-diagnostic synthetic text</span>'.repeat(42)}<div><span data-chat-jid="12035550604@g.us">Beyond node limit</span></div></div>`;
  const markup = `<section id="side"><input placeholder="Search group chats">${groupControls('groups')}
    <div id="pane-side">${neutral}${nested}${conflict}${limited}${titleRow('Pending five')}${titleRow('Pending six')}${titleRow('Pending seven')}</div></section>`;
  const page = await fixture(t, markup);
  const unfilteredRead = await page.evaluate(() => window.__zhikeWsDiscoverAll(true));
  assert.equal(unfilteredRead.groupDiscovery.rowStructure, undefined, 'A scan without an explicit filter operation cannot sample structure');
  await page.waitForFunction(() => window.__zhikeWsBackgroundTick().groupDiscovery.state === 'complete');
  assert.equal(await page.evaluate(() => window.__zhikeWsBackgroundTick().groupDiscovery.rowStructure), undefined);
  const scan = await result(page);
  const sample = { sampledRows:6, truncated:true, neutralPeerRows:1, nestedPeerRows:1, conflictingPeerRows:1 };
  assert.deepEqual(scan.groupDiscovery.rowStructure, sample);
  assert.equal(scan.groupDiscovery.rowIdentityIssue, 'conflicting');
  assert.deepEqual(scan.groupConversations, []);
  assert.ok(!scan.unverifiedGroupNames?.includes('Mixed private name'));
  await page.evaluate(() => document.querySelector('[data-chat-jid="12035550601@g.us"]').removeAttribute('data-chat-jid'));
  await page.waitForFunction(() => window.__zhikeWsBackgroundTick().groupDiscovery.state === 'complete');
  const report = await page.evaluate(() => ({ clicks:window.clicks, packets:window.packets,
    structure:window.__zhikeWsBackgroundTick().groupDiscovery.rowStructure }));
  assert.deepEqual(report, { clicks:[], packets:[], structure:sample });
  assert.doesNotMatch(JSON.stringify(report.structure), /1203555060|15555550601|data-chat-jid|fixture\.invalid|Synthetic|Pending|private name/);
});

test('A restored monitoring grant opens the actual chat button of its exact visible group row', groupTimeout, async t => {
  const jid = '12035550881@g.us';
  for (const mode of ['one primary action', 'competing titled actions', 'inactive chat without an explicit role']) {
    await t.test(mode, async t => {
      const ambiguous = mode === 'competing titled actions';
      const role = mode === 'inactive chat without an explicit role' ? '' : 'role="button"';
      const action = `<div ${role} tabindex="-1" data-fixture-chat><span data-testid="cell-frame-title">Synthetic shared title</span></div>`;
      const row = (peer, buttons) => `<div role="row" data-chat-id="${peer}"><div role="gridcell">${buttons}</div></div>`;
      const page = await fixture(t, `<aside id="side"><div id="pane-side">
        ${row('12035550882@g.us', action)}${row(jid, ambiguous ? action + action : action)}
        </div></aside>`, { clock:true });
      await page.evaluate(jid => {
        window.attempted = [];
        document.querySelector('#pane-side').addEventListener('click', event => {
          const row = event.target.closest('[role="row"]');
          if (!row) return;
          const peer = row.dataset.chatId;
          const ownsChat = event.target.hasAttribute('data-fixture-chat');
          window.attempted.push([peer, ownsChat]);
          if (!ownsChat) return;
          row.setAttribute('aria-selected', 'true');
          document.body.insertAdjacentHTML('beforeend', `<section id="main"><header data-group-id="${peer}">Synthetic shared title</header>
            <div data-testid="group-participants" data-group-id="${peer}"><div data-member-id="15555550881@c.us">Synthetic visible member</div></div></section>`);
        });
        window.__zhikeWsConfigureGroupMonitor({ profileId:'synthetic-monitor', enabled:true,
          targets:[{ targetId:'restored-monitor-target', groupJid:jid, targetGrantEpoch:12, enabled:true }] });
        window.__zhikeWsGroupMonitorStart();
        window.__zhikeWsGroupMonitorTick();
      }, jid);
      await page.clock.runFor(2400);
      const result = await page.evaluate(() => ({
        attempted:window.attempted,
        members:window.packets.flatMap(packet => (packet.groupEvents || []).map(event => [event.groupJid, event.memberId, event.type])),
        coverage:window.__zhikeWsBackgroundTick().groupMonitor.targets[0].coverage,
      }));
      assert.deepEqual(result.attempted, ambiguous ? [] : [[jid, true]]);
      assert.deepEqual(result.members, ambiguous ? [] : [[jid, '15555550881', 'observed']]);
      assert.equal(result.coverage, ambiguous ? 'target-not-visible' : 'rendered-members');
    });
  }
});

test('A dedicated authorized group reads visible member rows from its group info pane', groupTimeout, async t => {
  const jid = '12035551321@g.us';
  const base = `<aside id="side"><div id="pane-side"><div role="row" aria-selected="true" data-chat-id="${jid}">Synthetic group</div></div></aside>
    <main id="main"><header data-group-id="${jid}"><button id="group-info" aria-label="群组信息" aria-controls="info">群组信息</button></header></main>`;
  const panel = (rows, attrs = '') => `<aside role="dialog" aria-labelledby="info-title" id="info" ${attrs}>
    <h2 id="info-title">群组信息</h2><h3 id="members-title">3 位成员</h3>
    <div role="list" aria-labelledby="members-title">${rows}</div></aside>`;
  const configure = page => page.evaluate(jid => {
    window.__zhikeWsConfigureGroupMonitor({profileId:'test-profile', enabled:true,
      targets:[{targetId:'authorized-target', groupJid:jid, enabled:true, targetGrantEpoch:11}]});
    window.__zhikeWsGroupMonitorStart();
  }, jid);
  const read = page => page.evaluate(() => ({
    coverage:window.__zhikeWsBackgroundTick().groupMonitor.targets[0].coverage,
    members:window.packets.flatMap(packet => packet.groupEvents || []).map(event =>
      [event.memberId, event.memberPhone, event.type, event.memberName || '', event.memberRole || '']),
  }));

  await t.test('corroborates a labelled list and keeps display fields independent of member identity', async t => {
    const rows = `<div role="listitem"><span data-participant="15555550101@c.us" data-testid="participant-name">同一昵称</span>
        <span data-testid="participant-role">群组管理员</span><a href="#" data-jid="15555550999@c.us">Contact link</a>
        <ul><li data-jid="15555550998@c.us">Nested contact list</li></ul></div>
      <div role="listitem" data-participant="853991234@lid"><span data-testid="participant-name">同一昵称</span></div>
      <div role="listitem"><span data-jid="15555550102@c.us">One identity</span><span data-jid="15555550103@c.us">Another identity</span></div>
      <div role="listitem" hidden data-member-id="15555550104@c.us">Hidden row</div>
      <div style="height:5px;overflow:hidden"><div style="height:20px"></div><div role="listitem" data-member-id="15555550108@c.us">Clipped</div></div>
      <div role="listitem"><span data-testid="participant-name">同一昵称</span><span>+15555550105</span></div>`;
    const page = await fixture(t, base + panel(rows, `data-group-id="${jid}"`), {clock:true});
    await configure(page);
    await page.clock.runFor(1000);
    assert.deepEqual(await read(page), {coverage:'rendered-members',members:[
      ['15555550101','15555550101','observed','同一昵称','admin'],['853991234@lid','','observed','同一昵称',''],
    ]});
  });
  await t.test('only follows the confirmed header control to its labelled drawer', async t => {
    const page = await fixture(t, base, {clock:true});
    await page.evaluate(html => document.querySelector('#group-info').addEventListener('click', () =>
      document.body.insertAdjacentHTML('beforeend', html), {once:true}), panel('<div role="listitem" data-member-id="15555550107@c.us">Participant</div>'));
    await configure(page);
    await page.clock.runFor(1800);
    assert.deepEqual((await read(page)).members, [['15555550107','15555550107','observed','','']]);
  });
  await t.test('an owned header without aria-controls can mount a fresh roster inside the same verified conversation', async t => {
    const page = await fixture(t, base, {clock:true});
    await page.evaluate(() => {
      const control = document.querySelector('#group-info');
      control.removeAttribute('aria-controls');
      control.addEventListener('click', () => document.querySelector('#main').insertAdjacentHTML('beforeend',
        '<section data-testid="group-members-list"><div data-member-id="15555550107@c.us">Participant</div></section>'));
    });
    await configure(page);
    await page.clock.runFor(1800);
    assert.deepEqual((await read(page)).members, [['15555550107','15555550107','observed','','']]);
  });
  for (const variant of ['different panel owner', 'conflicting outer owner', 'unrelated drawer after click', 'other dialog']) {
    await t.test(variant + ' cannot supply members', async t => {
      const page = await fixture(t, base, {clock:true});
      await page.evaluate(({variant, html}) => {
        if (variant === 'different panel owner') document.body.insertAdjacentHTML('beforeend', html.replace('id="info"', 'id="info" data-group-id="12035551999@g.us"'));
        if (variant === 'conflicting outer owner') document.body.insertAdjacentHTML('beforeend',
          '<aside data-group-id="12035551999@g.us"><div data-testid="group-members-list" data-group-id="12035551321@g.us"><span data-jid="15555550107@c.us">M</span></div></aside>');
        if (variant === 'unrelated drawer after click') document.querySelector('#group-info').addEventListener('click', () =>
          document.body.insertAdjacentHTML('beforeend', html.replace('id="info"', 'id="another-drawer"')));
        if (variant === 'other dialog') document.body.insertAdjacentHTML('beforeend', html.replace('>群组信息<','>邀请联系人<'));
      }, {variant,html:panel('<div role="listitem" data-member-id="15555550107@c.us">Participant</div>')});
      await configure(page);
      await page.clock.runFor(1800);
      assert.deepEqual((await read(page)).members, []);
    });
  }
});

test('A dedicated monitor reads the verified already-open authorized group without its sidebar JID', groupTimeout, async t => {
  const jid = '12035550791@g.us';
  const otherJid = '12035550792@g.us';
  const sidebar = `<aside id="side"><input placeholder="Search group chats">${groupControls('groups')}
    <div id="pane-side"><div id="group-selection" role="row" aria-selected="false">
    <span data-testid="cell-frame-title">同名合成群</span></div></div></aside>`;
  const pane = remote => `<section id="main"><header data-chat-type="group"><span>同名合成群</span></header>
    <div data-testid="conversation-panel-messages"><div class="message-in" data-id="false_${remote}_WITNESS1">Synthetic first message</div>
    <div class="message-out" data-message-id="true_${remote}_WITNESS2">Synthetic second message</div></div></section>
    <section data-testid="group-participants" data-group-id="${remote}">
    <div data-member-id="15555550911@c.us">Synthetic visible member</div>
    <div hidden data-member-id="15555550912@c.us">Synthetic hidden member</div></section>`;
  const read = page => page.evaluate(() => ({
    visits:window.__zhikeWsBackgroundTick().groupMonitor.targets,
    packets:window.packets.filter(packet => packet.groupEvents?.length),
    clicks:window.clicks,
  }));
  const start = (page, enabled = true) => page.evaluate(({ jid, enabled }) => {
    window.__zhikeWsConfigureGroupMonitor({ profileId:'synthetic-enabled-monitor', enabled:true,
      targets:[{ targetId:'synthetic-saved-target', groupJid:jid, targetGrantEpoch:41, createdAt:'2026-11-01T00:00:00Z', enabled }] });
    window.__zhikeWsGroupMonitorStart();
    window.__zhikeWsGroupMonitorTick();
  }, { jid, enabled });
  const showOpened = (page, remote, selected = '') => page.evaluate(({ opened, selected }) => {
    const row = document.querySelector('#group-selection');
    row.setAttribute('aria-selected', 'true');
    if (selected) row.setAttribute('data-chat-id', selected);
    document.body.insertAdjacentHTML('beforeend', opened);
  }, { opened:pane(remote), selected });
  const tick = page => page.evaluate(() => window.__zhikeWsGroupMonitorTick());

  await t.test('reads and reports only visible presence, without clicking the matching title', async t => {
    const page = await fixture(t, sidebar, { clock:true });
    await start(page);
    await showOpened(page, jid);
    await tick(page);
    await page.clock.runFor(2400);
    const observed = await read(page);
    assert.equal(observed.visits[0].coverage, 'rendered-members');
    assert.ok(observed.visits[0].lastObservedAt);
    assert.deepEqual(observed.clicks, []);
    assert.equal(observed.packets.length, 1);
    assert.equal(observed.packets[0].captureSessionId, 'synthetic-dedicated-capture');
    assert.equal(observed.packets[0].targetGrantEpoch, 41);
    assert.deepEqual(observed.packets.flatMap(packet => packet.groupEvents.map(event => [event.groupJid, event.memberId, event.type])),
      [[jid, '15555550911', 'observed']]);
    assert.doesNotMatch(JSON.stringify(observed.packets), /Synthetic first message|Synthetic second message|15555550912|WITNESS[12]/);

    await page.evaluate(() => document.querySelector('[data-member-id="15555550911@c.us"]').remove());
    await tick(page);
    await page.clock.runFor(1800);
    const empty = await read(page);
    assert.equal(empty.visits[0].coverage, 'no-readable-members');
    assert.equal(empty.visits[0].lastObservedAt, observed.visits[0].lastObservedAt);
    assert.deepEqual(empty.packets, observed.packets, 'absence cannot create a departure, including on partial renders');

    await page.evaluate(() => {
      const roster = document.querySelector('[data-testid="group-participants"]');
      roster.removeAttribute('data-group-id');
      roster.hidden = true;
      roster.innerHTML = '<div data-member-id="15555550913@c.us">Unbound old roster</div>';
      const info = document.createElement('button');
      info.id = 'synthetic-group-info';
      info.dataset.testid = 'group-info';
      info.textContent = 'Group info';
      info.addEventListener('click', () => { roster.hidden = false; });
      document.querySelector('#main header').append(info);
    });
    await tick(page);
    await page.clock.runFor(1800);
    const staleRoster = await read(page);
    assert.deepEqual(staleRoster.clicks, ['synthetic-group-info']);
    assert.equal(staleRoster.visits[0].coverage, 'no-readable-members');
    assert.deepEqual(staleRoster.packets, observed.packets, 'revealing an already-mounted unbound roster cannot certify its ownership');
  });

  await t.test('disabling a previously observed target clears coverage and retires its passive roster watcher', async t => {
    const page = await fixture(t, sidebar, { clock:true });
    await start(page);
    await showOpened(page, jid);
    await tick(page);
    await page.clock.runFor(2400);
    const before = await read(page);
    assert.equal(before.packets.length, 1);
    assert.equal(before.visits[0].coverage, 'rendered-members');
    await start(page, false);
    await page.evaluate(() => document.querySelector('[data-testid="group-participants"]').insertAdjacentHTML('beforeend',
      '<div data-member-id="15555550999@c.us">Synthetic member after target disable</div>'));
    await page.clock.runFor(46000);
    const after = await read(page);
    assert.equal(after.visits.length, 1, 'disabled configuration remains visible in diagnostics');
    assert.equal(after.visits[0].coverage, 'not-observed');
    assert.equal(after.visits[0].lastObservedAt, '');
    assert.deepEqual(after.packets, before.packets, 'neither an old watcher nor a later poll may emit members after disable');
    assert.deepEqual(after.clicks, before.clicks);
    assert.equal(await page.evaluate(() => window.__zhikeWsBackgroundTick().groupMonitor.scheduledTargetCount), 0);
  });

  for (const scenario of ['a different peer with the same name', 'a conflicting selected identity', 'a cold unbound pane',
    'a disabled target', 'a stopped monitor', 'a retired capture document']) {
    await t.test(`${scenario} emits no membership evidence`, async t => {
      const page = await fixture(t, sidebar, { clock:true });
      if (scenario === 'a cold unbound pane') await showOpened(page, jid);
      await start(page, scenario !== 'a disabled target');
      if (scenario !== 'a cold unbound pane') {
        await showOpened(page, scenario === 'a different peer with the same name' ? otherJid : jid,
          scenario === 'a conflicting selected identity' ? otherJid : '');
        await tick(page);
      }
      if (scenario === 'a stopped monitor') {
        await page.evaluate(() => window.__zhikeWsGroupMonitorStop());
      }
      if (scenario === 'a retired capture document') {
        await page.evaluate(() => { window.__zhikeWsCaptureSession = 'synthetic-new-capture-document'; });
      }
      await page.clock.runFor(2400);
      const observed = await read(page);
      assert.deepEqual(observed.packets, []);
      assert.deepEqual(observed.clicks, []);
      assert.ok(!observed.visits[0].lastObservedAt);
    });
  }
});

async function checkReopenedGroup(t, scenarios) {
  const [first, last, foreign] = ['12035550793@g.us', '12035550794@g.us', '12035550795@g.us'];
  const title = 'Identical synthetic visible title';
  for (const scenario of scenarios) {
    const semanticRail = scenario === 'semantic message rail';
    const expectedJids = semanticRail ? [first, ...Array.from({ length:7 }, (_, i) => `1203555080${i}@g.us`), last] : [first, last];
    const customerQa = semanticRail || scenario === 'customer workspace';
    const failure = customerQa ? '' : scenario;
    await t.test(semanticRail ? 'a named group with its own alias remains the only authorized member source' :
      customerQa ? 'verified DOM members file customers in the isolated desktop workspace' :
      failure || 'reopens the Sidecar-authorized non-current group and durably observes only its members', async t => {
      async function openTestPage() {
        const page = await fixture(t, `<aside id="side" style="width:420px"><input type="search" role="searchbox" placeholder="Search or start a new chat">
          ${groupControls('all')}<div id="pane-side"><div role="row" data-chat-type="direct">An All-list row</div></div></aside>`);
        await page.evaluate(({ first, last, foreign, title, reuseRenderedList, customerQa, semanticRail, expectedJids }) => {
          const list = document.querySelector('#pane-side');
          const search = document.querySelector('#side input');
          const all = document.querySelector('#all-filter');
          const groups = document.querySelector('#pill-label-filter-2');
          window.monitorVisitPeers = [];
          window.monitorWrongPane = false;
          const renderGroups = () => {
            list.replaceChildren();
            for (const [index, jid] of expectedJids.entries()) {
              const name = jid === first || jid === last ? title : `Synthetic group ${index}`;
              const row = document.createElement('div');
              row.setAttribute('role', 'row');
              if (semanticRail) row.setAttribute('aria-rowindex', String(index + 1));
              row.innerHTML = `<div role="gridcell"><span data-testid="cell-frame-title">${name}</span></div>`;
              row.querySelector('[role="gridcell"]').addEventListener('click', () => {
                const peer = jid === first && window.monitorWrongPane ? foreign : jid;
                window.monitorVisitPeers.push(peer);
                row.parentElement.querySelector('[aria-selected="true"]')?.removeAttribute('aria-selected');
                row.setAttribute('aria-selected', 'true');
                const main = document.createElement('section');
                main.id = 'main';
                const id = window.monitorVisitPeers.length;
                const bubble = (direction, attribute, envelope) => customerQa
                  ? `<div class="message-${direction}"><div data-testid="msg-container" ${attribute}="${envelope}">Unread synthetic content</div></div>`
                  : `<div class="message-${direction}" ${attribute}="${envelope}">Unread synthetic content</div>`;
                const rail = semanticRail ? 'role="application" aria-label="消息列表"' : 'data-testid="conversation-panel-messages"';
                const headerTitle = semanticRail ? `<span data-testid="conversation-title">${name}</span>` : name;
                main.innerHTML = `<header data-chat-type="group">${headerTitle}</header><div ${rail}>
                  ${bubble('in', 'data-id', `false_${peer}_B${id}FIRST_15555550001@lid`)}
                  ${bubble('out', 'data-message-id', `true_${peer}_B${id}SECOND`)}</div>
                  <div data-testid="group-participants" data-group-id="${peer}">
                  <div role="listitem" data-member-id="${peer === first ? '15555550914' : '15555550915'}@c.us">
                    <span data-testid="participant-name">Synthetic roster member</span><span data-testid="participant-role">群组管理员</span></div></div>`;
                const retained = document.getElementById('main');
                if (semanticRail && retained) {
                  for (const selector of ['header', '[role="application"]', '[data-testid="group-participants"]']) {
                    const current = retained.querySelector(selector);
                    const next = main.querySelector(selector);
                    current.replaceChildren(...next.childNodes);
                    if (selector.includes('participants')) current.dataset.groupId = peer;
                  }
                } else {
                  retained?.remove();
                  document.body.appendChild(main);
                }
              });
              list.appendChild(row);
            }
          };
          const showGroups = () => {
            all.setAttribute('aria-selected', 'false');
            groups.setAttribute('aria-selected', 'true');
            search.placeholder = 'Search group chats';
            if (!reuseRenderedList) renderGroups();
          };
          if (reuseRenderedList) {
            renderGroups();
            window.originalMonitorRows = [...list.children];
            window.monitorSearchInputs = [];
            search.addEventListener('input', () => {
              const query = search.value;
              window.monitorSearchInputs.push(query);
              setTimeout(() => window.originalMonitorRows.forEach(row => { row.hidden = Boolean(query); }), 100);
            });
          }
          groups.addEventListener('click', showGroups);
          all.addEventListener('click', () => {
            groups.setAttribute('aria-selected', 'false');
            all.setAttribute('aria-selected', 'true');
            search.placeholder = 'Search or start a new chat';
            list.innerHTML = '<div role="row" data-chat-type="direct">An All-list row</div>';
          });
        }, { first, last, foreign, title, reuseRenderedList:!failure, customerQa, semanticRail, expectedJids });
        return page;
      }
      let page = await openTestPage();
      if (semanticRail) {
        const rows = page.locator('#pane-side [role="row"]');
        assert.equal(await rows.count(), 9);
        assert.equal(await page.locator('#pane-side :is([data-id], [data-chat-id], [data-jid], [data-group-id])').count(), 0);
        assert.equal(await page.locator('#pane-side').getByText(title, { exact:true }).count(), 2);
        assert.deepEqual(await page.evaluate(() => window.monitorVisitPeers), []);
      }
      let token = randomUUID().replaceAll('-', '');
      const handle = await page.waitForFunction(key => {
        const answer = window.__zhikeWsDiscoverGroupFilter(key, true);
        return answer.switchPending ? false : answer;
      }, token, { polling:120, timeout:semanticRail ? 35000 : 24000 });
      const scan = await handle.jsonValue();
      await handle.dispose();
      assert.deepEqual((scan.groupConversations || []).map(row => row.groupJid), expectedJids, JSON.stringify(scan.groupDiscovery?.verification));
      assert.deepEqual(await page.evaluate(() => window.monitorVisitPeers), expectedJids);
      assert.equal(await page.locator('#pill-label-filter-2').getAttribute('aria-selected'), 'true');
      let persisted;
      let verifiedVisits = expectedJids;
      if (!failure) {
        const searched = await page.evaluate(() => ({
          values:window.monitorSearchInputs,
          restored:document.querySelector('#side input').value === '',
          sameRows:[...document.querySelector('#pane-side').children].every((row, index) => row === window.originalMonitorRows[index]),
        }));
        assert.equal(searched.restored, true);
        assert.equal(searched.sameRows, true);
        assert.equal(searched.values.length, 2);
        assert.match(searched.values[0], /^zhike-group-probe-[0-9a-f]{32}$/);
        assert.equal(searched.values[1], '');
        const scanId = scan.groupDiscovery.scanId;
        await page.waitForFunction(id => {
          const packets = window.packets.filter(packet => packet.scanId === id);
          return packets.length && packets.length === packets[0].chunkCount;
        }, scanId);
        const packets = await page.evaluate(id => window.packets.filter(packet => packet.scanId === id), scanId);
        assert.doesNotMatch(JSON.stringify(packets), /zhike-group-probe|Unread synthetic content/);
        async function rediscover(previousId) {
          await page.evaluate(id => window.__zhikeWsAcknowledgeCatalog(id), previousId);
          await page.close();
          page = await openTestPage();
          token = randomUUID().replaceAll('-', '');
          const refreshed = await page.waitForFunction(key => {
            const answer = window.__zhikeWsDiscoverGroupFilter(key, true);
            return answer.switchPending ? false : answer;
          }, token, { polling:120, timeout:24000 });
          const current = await refreshed.jsonValue();
          await refreshed.dispose();
          assert.ok(current.groupConversations, JSON.stringify(current));
          assert.deepEqual(current.groupConversations.map(row => row.groupJid), expectedJids);
          const id = current.groupDiscovery.scanId;
          await page.waitForFunction(id => {
            const chunks = window.packets.filter(packet => packet.scanId === id);
            return chunks.length && chunks.length === chunks[0].chunkCount;
          }, id);
          verifiedVisits = await page.evaluate(() => window.monitorVisitPeers);
          assert.equal(verifiedVisits.at(-1), last, 'the selected monitor target is not the foreground group');
          return page.evaluate(id => window.packets.filter(packet => packet.scanId === id), id);
        }
        async function setSelectedAlias(service, accountId) {
          const alias = await service.request(`/api/ws/accounts/${accountId}/groups/${first}/alias`, {
            method:'PATCH', body:{ accountId, alias:'重点验收群' },
          });
          assert.equal(alias.status, 200);
          assert.equal(alias.body.group.groupJid, first);
          assert.equal(alias.body.group.verifiedName, title);
          assert.equal(alias.body.group.alias, '重点验收群');
        }
        persisted = await assertManualGroupsPersisted(t, packets, expectedJids,
          { s5Qa:true, customerQa, rediscover:customerQa ? rediscover : undefined, beforeEnable:semanticRail ? setSelectedAlias : undefined });
        await page.evaluate(id => window.__zhikeWsAcknowledgeCatalog(id), persisted.receipt.scanId);
      }
      const profile = persisted?.profile || { id:'verified-session-profile', enabled:true,
        targets:[{ id:'authorized-first-group', groupJid:first, enabled:true, targetGrantEpoch:57 }] };
      const [target] = profile.targets;
      await page.evaluate(({ failure, profile, token, semanticRail }) => {
        if (!failure && !semanticRail) document.querySelector('#main .message-out').remove();
        if (failure) window.monitorWrongPane = true;
        if (failure === 'recycled') {
          const title = document.querySelector('#pane-side [data-testid="cell-frame-title"]');
          title.replaceWith(title.cloneNode(true));
        }
        if (failure === 'reordered') {
          const list = document.querySelector('#pane-side');
          list.prepend(list.lastElementChild);
        }
        if (failure === 'scope-cancelled') window.__zhikeWsCancelGroupFilter(token, false);
        if (failure === 'result-reclassified')
          document.querySelector('#pane-side [role="row"]').setAttribute('data-search-result-type', 'message');
        window.__zhikeWsConfigureGroupMonitor({ profileId:profile.id, enabled:profile.enabled, intervalSec:profile.pollIntervalSec,
          targets:profile.targets.map(target => ({ ...target, targetId:target.id })) });
        window.__zhikeWsGroupMonitorStart();
        window.__zhikeWsGroupMonitorTick();
      }, { failure, profile, token, semanticRail });
      const expectsClick = !failure || failure === 'different-pane';
      const expected = !expectsClick ? 'target-not-visible' : failure ? 'group-not-verified' : 'rendered-members';
      const coverage = await page.waitForFunction(value => window.__zhikeWsBackgroundTick().groupMonitor.targets[0]?.coverage === value,
        expected, { timeout:6500 });
      await coverage.dispose();
      const outcome = await page.evaluate(() => ({
        visits:window.monitorVisitPeers, events:window.packets.filter(packet => packet.groupEvents?.length),
      }));
      assert.deepEqual(outcome.visits, expectsClick ? [...verifiedVisits, failure ? foreign : first] : verifiedVisits);
      if (failure) assert.deepEqual(outcome.events, []);
      else {
        assert.equal(outcome.events.length, 1);
        assert.equal(outcome.events[0].monitorBindingToken, token);
        assert.equal(outcome.events[0].targetGrantEpoch, target.targetGrantEpoch);
        assert.deepEqual(outcome.events[0].groupEvents.map(event => [event.groupJid, event.memberId, event.type]), [[first, '15555550914', 'observed']]);
        assert.doesNotMatch(JSON.stringify(outcome.events), /Unread synthetic content|15555550915|B\d+FIRST/);
        const { service, request, accountId, captureSessionId } = persisted;
        const scope = { accountId, sessionId:captureSessionId, modulePurpose:'group-monitor', kind:'group-members',
          conversationKey:first, profileId:profile.id, targetId:target.id, targetGrantEpoch:target.targetGrantEpoch };
        const authorityUrl = '/api/ws/ingest/authority';
        const otherAccount = 'synthetic-other-monitor';
        await request('/api/ws/accounts', { id:otherAccount, purpose:'group-monitor' });
        for (const foreignScope of [{ ...scope, conversationKey:last }, { ...scope, accountId:otherAccount }]) {
          const denied = await service.request(authorityUrl, { method:'POST', native:true,
            body:{ ...foreignScope, action:'acquire' } });
          assert.equal(denied.status, 409);
          assert.equal(denied.body.code, 'WS_CAPTURE_STALE_AUTHORITY');
        }
        const { authority } = await request(authorityUrl, { ...scope, action:'acquire' }, true);
        async function persistObserved(packet) {
          assert.equal(packet.accountId, accountId);
          assert.equal(packet.captureSessionId, captureSessionId);
          assert.equal(packet.targetGrantEpoch, target.targetGrantEpoch);
          assert.ok(packet.groupEvents.every(event => event.profileId === profile.id && event.targetId === target.id && event.groupJid === first));
          const { scan } = await request('/api/ws/ingest/scan', { ...authority, scanId:randomUUID() }, true);
          const saved = await request('/api/ws/ingest/batch', { ...scan, protocol:'zhike.ws.ingest.batch.v2', packetId:randomUUID(),
            connectorId:'desktop-webview2', scope:'background-collector', capturedAt:packet.capturedAt,
            chunkCount:1, chunkIndex:0, final:true, messages:[], checkpoints:[],
            groupEvents:packet.groupEvents.map(event => ({ ...event, accountId, eventAt:event.eventAt || null })),
          }, true);
          assert.equal(saved.receipt.complete, true);
          assert.deepEqual(saved.receipt.acknowledgedEventIds, packet.groupEvents.map(event => event.sourceEventId));
          if (customerQa) assert.equal(saved.groupEvents.autoRegistered, 1);
          await page.evaluate(ids => window.__zhikeWsAcknowledgeGroupEvents(ids), saved.receipt.acknowledgedEventIds);
        }
        await persistObserved(outcome.events[0]);
        await page.evaluate(() => {
          const roster = document.querySelector('[data-testid="group-participants"]');
          roster.replaceChildren();
          roster.insertAdjacentHTML('beforeend',
            '<div data-member-id="15555550919@c.us">Another synthetic member</div>');
          window.__zhikeWsGroupMonitorTick();
        });
        await page.waitForFunction(() => window.packets.filter(packet => packet.groupEvents?.length).length === 2);
        assert.deepEqual(await page.evaluate(() => window.monitorVisitPeers), [...verifiedVisits, first]);
        const second = await page.evaluate(() => window.packets.filter(packet => packet.groupEvents?.length).at(-1));
        assert.deepEqual(second.groupEvents.map(event => [event.groupJid, event.memberId, event.type]), [[first, '15555550919', 'observed']]);
        await persistObserved(second);
        await service.restart();
        const query = `accountId=${encodeURIComponent(accountId)}`;
        if (semanticRail) {
          const directory = (await request(`/api/ws/accounts/${accountId}/groups`)).groups;
          assert.deepEqual(directory.filter(row => row.alias).map(row => [row.groupJid, row.alias]), [[first, '重点验收群']]);
          assert.deepEqual(directory.filter(row => row.verifiedName === title).map(row => row.groupJid).sort(), [first, last]);
        }
        const { events } = await request(`/api/ws/group-monitors/${profile.id}/events?${query}`);
        assert.deepEqual(events.map(event => [event.groupJid, event.memberJid, event.type, event.status]).sort(), [
          [first, '15555550914', 'observed', customerQa ? 'applied' : 'pending'],
          [first, '15555550919', 'observed', customerQa ? 'applied' : 'pending'],
        ]);
        const { members } = await request(`/api/ws/group-manager/members?${query}&groupJid=${first}`);
        assert.deepEqual(members.map(member => [member.memberJid, member.status, member.customerLinkStatus]).sort(), [
          ['15555550914', 'active', customerQa ? 'linked' : 'unlinked'], ['15555550919', 'active', customerQa ? 'linked' : 'unlinked'],
        ]);
        const observedAdmin = members.find(member => member.memberJid === '15555550914');
        assert.equal(observedAdmin.displayName, 'Synthetic roster member');
        assert.equal(observedAdmin.role, 'admin');
        assert.equal(members.find(member => member.memberJid === '15555550919').role, 'unknown');
        assert.deepEqual((await request(`/api/ws/group-manager/members?${query}&groupJid=${last}`)).members, []);
        const db = new DatabaseSync(service.databasePath, { readOnly:true });
        try {
          const rows = db.prepare("SELECT group_jid,member_jid,json_extract(data_json,'$.baseline') AS baseline FROM ws_group_membership_events ORDER BY member_jid").all();
          assert.deepEqual(rows.map(row => [row.group_jid, row.member_jid, row.baseline]), [
            [first, '15555550914', 1], [first, '15555550919', 1],
          ]);
          assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customers').get().n, customerQa ? 2 : 0);
          assert.equal(db.prepare('SELECT COUNT(*) AS n FROM customer_group_memberships').get().n, customerQa ? 2 : 0);
          if (customerQa) {
            const filed = db.prepare(`SELECT c.phone_normalized,m.group_jid,m.status FROM customers c
              JOIN customer_group_memberships m ON m.customer_id=c.id ORDER BY c.phone_normalized`).all();
            assert.deepEqual(filed.map(row => [row.phone_normalized, row.group_jid, row.status]),
              [['15555550914', first, '在群'], ['15555550919', first, '在群']]);
          }
        } finally { db.close(); }
      }
    });
  }
}
test('A dedicated monitor reopens the non-current verified row after an explicit batch starting in All', groupTimeout,
  t => checkReopenedGroup(t, ['', 'recycled', 'reordered', 'scope-cancelled', 'result-reclassified', 'different-pane']));

test('The isolated customer workspace files only members from its verified Chromium target', groupTimeout,
  t => checkReopenedGroup(t, ['customer workspace']));

test('Nine unbound Groups rows resolve through a semantic message rail before a member is filed', groupTimeout,
  t => checkReopenedGroup(t, ['semantic message rail']));

test('An attested group search without readable filter controls can locate a granted member target', groupTimeout, async t => {
  const peers = ['12035550921@g.us', '12035550922@g.us'];
  for (const replaceEditor of [false, true]) {
    await t.test(replaceEditor ? 'a new search editor invalidates the saved locator' : 'reopens the granted group and observes its member', async t => {
      const page = await fixture(t, `<section id="side" style="width:420px">
        <input type="search" placeholder="搜索群组对话">
        <div id="pane-side" style="min-height:40px">${titleRow('同名测试群')}${titleRow('同名测试群')}</div>
      </section>`);
      await page.evaluate(peers => {
        const editor = document.querySelector('#side input');
        const list = document.querySelector('#pane-side');
        const rows = [...list.children];
        window.visited = [];
        window.searchWrites = [];
        editor.addEventListener('input', () => {
          window.searchWrites.push(editor.value);
          rows.forEach(row => { row.hidden = Boolean(editor.value); });
        });
        list.addEventListener('click', event => {
          const row = event.target.closest('[role="row"]');
          if (!rows.includes(row)) return;
          const jid = peers[rows.indexOf(row)];
          window.visited.push(jid);
          rows.forEach(other => other.setAttribute('aria-selected', String(row === other)));
          document.querySelector('#main')?.remove();
          const id = window.visited.length;
          document.body.insertAdjacentHTML('beforeend', `<section id="main"><header data-chat-type="group">
            <span data-testid="conversation-info-header-chat-title">同名测试群</span></header>
            <div data-testid="conversation-panel-messages">
              <div class="message-in" data-id="false_${jid}_AA${id}FIRST">synthetic</div>
              <div class="message-out" data-id="true_${jid}_BB${id}SECOND">synthetic</div></div>
            <div data-testid="group-participants" data-group-id="${jid}"><div data-member-id="15555550941@c.us">M</div></div></section>`);
        });
      }, peers);
      const token = randomUUID().replaceAll('-', '');
      const handle = await page.waitForFunction(key => {
        const answer = window.__zhikeWsDiscoverGroupFilter(key, true);
        return !answer.switchPending && answer;
      }, token, { polling:120, timeout:24000 });
      const scan = await handle.jsonValue();
      await handle.dispose();
      assert.deepEqual(scan.groupConversations?.map(row => row.groupJid), peers, JSON.stringify(scan));
      const writes = await page.evaluate(() => window.searchWrites);
      assert.match(writes[0], /^zhike-group-probe-[0-9a-f]{32}$/);
      assert.deepEqual(writes.slice(1), ['']);
      const packets = await page.evaluate(key => window.packets.filter(packet => packet.groupFilterToken === key), token);
      const { profile } = await assertManualGroupsPersisted(t, packets, peers, { s5Qa:true });
      await page.evaluate(({ replaceEditor, profile }) => {
        if (replaceEditor) {
          const editor = document.querySelector('#side input');
          editor.replaceWith(editor.cloneNode());
        }
        window.__zhikeWsConfigureGroupMonitor({ profileId:profile.id, enabled:profile.enabled,
          intervalSec:profile.pollIntervalSec, targets:profile.targets.map(target => ({ ...target, targetId:target.id })) });
        window.__zhikeWsGroupMonitorStart();
        window.__zhikeWsGroupMonitorTick();
      }, { replaceEditor, profile });
      const expected = replaceEditor ? 'target-not-visible' : 'rendered-members';
      const finished = await page.waitForFunction(state => window.__zhikeWsBackgroundTick().groupMonitor.targets[0]?.coverage === state,
        expected, { polling:180, timeout:6500 });
      await finished.dispose();
      const actual = await page.evaluate(() => ({ visits:window.visited, events:window.packets.flatMap(packet => packet.groupEvents || []) }));
      assert.deepEqual(actual.visits, replaceEditor ? peers : [...peers, peers[0]]);
      assert.deepEqual(actual.events.map(event => [event.type, event.groupJid, event.memberId]),
        replaceEditor ? [] : [['observed', peers[0], '15555550941']]);
    });
  }
});

test('An attested group search skips Contacts, Messages and unknown results before opening rows', groupTimeout, async t => {
  const peers = { group:'12035550961@g.us', next:'12035550962@g.us' };
  const row = (key, attributes = '', title = 'Synthetic result ' + key) => `<div role="row" data-fixture-key="${key}" ${attributes}><div role="gridcell">
    <span data-testid="cell-frame-title">${title}</span><span data-testid="last-msg">Messages</span></div></div>`;
  for (const [name, sections, expectedKeys = ['group']] of [
    ['semantic and machine-labelled sections', `<section role="group" aria-labelledby="contacts-label" data-testid="search-results-contacts">
      <h2 id="contacts-label">Contactos</h2>${row('contact')}</section>
      <section role="group" aria-label="Mensagens">${row('message')}</section>
      <section role="group">${row('unlabelled')}</section>
      <div data-testid="search-results-mixed">${row('mixed')}</div>
      <div data-testid="search-results"><section role="group" aria-label="Gruppen">${row('group')}
        ${row('direct', 'data-chat-id="15555550961@c.us"')}</section></div>`],
    ['flat localized headings', `<div><span>联系人</span></div>${row('contact')}
      <div role="listitem" data-testid="search-section-header">消息</div>${row('message')}
      <h2>Nachrichten</h2>${row('message-localized')}
      <h2>Unclassified section</h2>${row('unknown')}
      <div><span>群組</span></div>${row('group')}${row('direct', 'data-chat-type="private"')}
      ${row('channel', 'data-chat-id="15555550962@newsletter"')}${row('broadcast', 'data-chat-jid="status@broadcast"')}`],
    ['neutral layout, sidebar tools and a chat called 联系人', `<section><div role="toolbar"><span>消息</span></div>
      ${row('group', '', '联系人')}${row('next')}</section>`, ['group', 'next']],
  ]) {
    await t.test(name, async t => {
      const page = await fixture(t, `<aside id="side" style="width:440px"><input type="search" placeholder="搜索群组对话">
        <div id="pane-side" style="min-height:80px">${sections}</div></aside>`);
      await page.evaluate(peers => {
        const list = document.querySelector('#pane-side');
        const input = document.querySelector('#side input');
        window.partitionVisits = [];
        window.partitionSearches = [];
        input.addEventListener('input', () => {
          window.partitionSearches.push(input.value);
          for (const child of list.children) child.hidden = Boolean(input.value);
        });
        list.addEventListener('click', event => {
          const row = event.target.closest('[data-fixture-key]');
          if (!row) return;
          const key = row.dataset.fixtureKey;
          const jid = peers[key];
          window.partitionVisits.push(key);
          list.querySelector('[aria-selected="true"]')?.removeAttribute('aria-selected');
          row.setAttribute('aria-selected', 'true');
          document.querySelector('#main')?.remove();
          document.body.insertAdjacentHTML('beforeend', jid
            ? `<section id="main"><header data-chat-type="group">Synthetic correct group</header>
            <div data-testid="conversation-panel-messages"><div class="message-in" data-id="false_${jid}_${key}ONE">A</div>
            <div class="message-out" data-id="true_${jid}_${key}TWO">B</div></div></section>`
            : '<section id="main"><header data-chat-type="direct">Synthetic private chat</header></section>');
        });
      }, peers);
      const token = randomUUID().replaceAll('-', '');
      const handle = await page.waitForFunction(key => {
        const result = window.__zhikeWsDiscoverGroupFilter(key, true);
        return result.switchPending ? false : result;
      }, token, { polling:120, timeout:18000 });
      const scan = await handle.jsonValue();
      await handle.dispose();
      const expectedJids = expectedKeys.map(key => peers[key]);
      assert.deepEqual(scan.groupConversations?.map(group => group.groupJid), expectedJids, JSON.stringify(scan));
      const observed = await page.evaluate(key => ({ visits:window.partitionVisits, writes:window.partitionSearches,
        ids:window.packets.filter(packet => packet.groupFilterToken === key).flatMap(packet => packet.conversations.map(row => row.conversationKey)) }), token);
      assert.deepEqual(observed.visits, expectedKeys, 'The non-group results must stay unopened even if their rows lack a machine peer');
      assert.match(observed.writes[0], /^zhike-group-probe-[a-f0-9]{32}$/);
      assert.deepEqual(observed.writes.slice(1), ['']);
      assert.deepEqual(observed.ids, expectedJids);
    });
  }
});

test('Dedicated verification opens the owned semantic chat button independently of its tab stop', groupTimeout, async t => {
  const peers = {
    normal:'12035552871@g.us', roving:'12035552872@g.us', nested:'12035552875@g.us',
    inactiveA:'12035552873@g.us', inactiveB:'12035552874@g.us',
  };
  const action = (id, attrs = '', role = 'role="button"') => `<div ${role} id="${id}" ${attrs}>
    <span data-testid="cell-frame-title">${id.startsWith('inactive') ? 'Same fixture group' : 'Fixture ' + id}</span></div>`;
  const row = contents => `<div role="row"><div role="gridcell">${contents}</div></div>`;
  const page = await fixture(t, `<aside id="side"><input placeholder="搜索群组对话">
    <div role="tablist"><button role="tab" aria-selected="false">所有</button>
      <button role="tab" aria-selected="false">未读</button>
      <button id="groups-tab" role="tab" aria-selected="true" aria-controls="groups-panel">群组</button></div>
    <div id="groups-panel" role="tabpanel" aria-labelledby="groups-tab"><div id="pane-side">
      ${row(action('normal') + action('menu', 'data-testid="row-action"'))}
      ${row(action('roving', 'tabindex="-1"') + '<div data-testid="message-preview">' + action('preview') + '</div>')}
      ${row('<div role="button" id="nested"><div tabindex="-1"><span data-testid="cell-frame-title">Fixture nested</span></div></div>')}
      ${row(action('inactiveA', 'tabindex="-1"', ''))}
      ${row(action('inactiveB', 'tabindex="-1"', ''))}
      ${row(action('rolelessPopup', 'tabindex="-1" aria-haspopup="menu"', ''))}
      ${row(action('rolelessPrivate', 'tabindex="-1" data-chat-id="15555550000@c.us"', ''))}
      ${row(action('popup', 'aria-haspopup="menu"'))}
      ${row(action('one') + action('two'))}
      ${row(action('private', 'data-chat-id="15555550000@c.us"'))}
    </div></div></aside>`, { clock:true });
  await page.evaluate(ids => {
    const list = document.querySelector('#pane-side');
    window.chatVisits = [];
    list.addEventListener('click', event => {
      window.chatVisits.push(event.target.id || 'wrong-owner');
      const peer = ids[event.target.id];
      if (!peer) return;
      list.querySelector('[aria-selected="true"]')?.removeAttribute('aria-selected');
      event.target.setAttribute('aria-selected', 'true');
      document.querySelector('#main')?.remove();
      const title = event.target.querySelector('[data-testid="cell-frame-title"]').textContent;
      document.body.insertAdjacentHTML('beforeend', `<section id="main"><header data-chat-type="group">${title}</header>
        <div data-testid="conversation-panel-messages"><div class="message-in" data-id="false_${peer}_${event.target.id}FIRST">A</div>
        <div class="message-out" data-id="true_${peer}_${event.target.id}SECOND">B</div></div></section>`);
    });
  }, peers);
  const token = randomUUID().replaceAll('-', '');
  let scan;
  for (let poll = 0; poll < 170; poll++) {
    scan = await page.evaluate(key => window.__zhikeWsDiscoverGroupFilter(key, true), token);
    if (!scan.switchPending) break;
    await page.clock.fastForward(180);
  }
  assert.deepEqual(await page.evaluate(() => window.chatVisits), Object.keys(peers));
  assert.deepEqual(scan.groupConversations.map(group => group.groupJid), Object.values(peers));
  const packets = await page.evaluate(key => window.packets.filter(packet => packet.groupFilterToken === key), token);
  assert.deepEqual(packets.flatMap(packet => packet.conversations.map(group => group.conversationKey)), Object.values(peers));
});

test('Batch verification can use the owned Groups search while another visible row remounts', groupTimeout, async t => {
  const jid = '120355509971@g.us';
  for (const mode of ['clear and restore', 'residual private result', 'no persistent result owner']) await t.test(mode, async t => {
    const page = await fixture(t, `<aside id="side" style="width:420px"><input type="search" placeholder="搜索或开始新聊天">
      ${groupControls('all')}<div id="pane-side" style="min-height:60px">
        ${titleRow('Synthetic stable group')}<div role="row" data-chat-type="direct"><div role="gridcell">Synthetic private row</div></div>
      </div></aside>`, { clock:true });
    await page.evaluate(({ mode, jid }) => {
      const editor = document.querySelector('input');
      const list = document.querySelector('#pane-side');
      const all = document.querySelector('#all-filter');
      const groups = document.querySelector('#pill-label-filter-2');
      window.searchWrites = [];
      window.groupVisits = 0;
      window.privateVisits = 0;
      const setGroupMode = selected => {
        groups.setAttribute('aria-selected', String(selected));
        all.setAttribute('aria-selected', String(!selected));
        editor.placeholder = selected ? '搜索群组对话' : '搜索或开始新聊天';
      };
      groups.addEventListener('click', () => setGroupMode(true));
      all.addEventListener('click', () => setGroupMode(false));
      editor.addEventListener('input', () => {
        window.searchWrites.push(editor.value);
        for (const row of list.children)
          row.hidden = Boolean(editor.value) && (mode !== 'residual private result' || !row.hasAttribute('data-chat-type'));
      });
      list.addEventListener('click', event => {
        const row = event.target.closest('[role="row"]');
        if (!row) return;
        if (row.hasAttribute('data-chat-type')) { window.privateVisits++; return; }
        window.groupVisits++;
        row.setAttribute('aria-selected', 'true');
        document.body.insertAdjacentHTML('beforeend', `<section id="main"><header data-is-group="true">Synthetic stable group</header>
          <div data-testid="conversation-panel-messages"><div class="message-in" data-id="false_${jid}_one"></div>
          <div class="message-out" data-id="true_${jid}_two"></div></div></section>`);
      });
      window.repaintRow = () => {
        if (groups.getAttribute('aria-selected') !== 'true') return;
        const row = list.lastElementChild;
        row.replaceWith(row.cloneNode(true));
        if (mode === 'no persistent result owner') list.firstElementChild.replaceWith(list.firstElementChild.cloneNode(true));
      };
    }, { mode, jid });
    const token = randomUUID().replaceAll('-', '');
    let reply;
    for (let poll = 0; poll < 80; poll++) {
      reply = await page.evaluate(key => {
        window.repaintRow();
        return window.__zhikeWsDiscoverGroupFilter(key, true);
      }, token);
      if (!reply.switchPending) break;
      await page.clock.fastForward(140);
    }
    const actual = await page.evaluate(key => ({ writes:window.searchWrites, groupVisits:window.groupVisits,
      privateVisits:window.privateVisits, packets:window.packets.filter(packet => packet.groupFilterToken === key) }), token);
    assert.equal(actual.privateVisits, 0);
    if (mode === 'clear and restore') {
      assert.deepEqual(reply.groupConversations?.map(group => group.groupJid), [jid], JSON.stringify(reply));
      assert.equal(actual.groupVisits, 1);
      assert.match(actual.writes[0], /^zhike-group-probe-[0-9a-f]{32}$/);
      assert.deepEqual(actual.writes.slice(1), ['']);
      await assertManualGroupsPersisted(t, actual.packets, [jid]);
    } else {
      assert.equal(reply.supported, false);
      assert.equal(actual.groupVisits, 0);
      assert.deepEqual(actual.packets, []);
      if (mode === 'residual private result') assert.equal(reply.filterFailure?.code, 'search-no-empty-results');
    }
  });
});
