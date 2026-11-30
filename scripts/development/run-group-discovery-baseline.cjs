'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');
const { readFileSync, statSync } = require('node:fs');
const { availableParallelism, platform, arch } = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { DatabaseSync } = require('node:sqlite');
const { createWsCaptureSidecar } = require('../../tests/helpers/ws-capture-sidecar-fixture.cjs');

const repo = path.resolve(__dirname, '../..');
const host = readFileSync(path.join(repo, 'desktop/src/Zhike.Desktop/Views/LegacyUiHostPage.xaml.cs'), 'utf8');
const adapter = host.match(/internal static string BuildWsCollectorScript\(string accountId\)[\s\S]*?return \$\$"""([\s\S]*?)""";/)?.[1];
assert.ok(adapter, 'Expected the production adapter in the WinUI host');
const driver = require.resolve('playwright/package.json', { paths: [path.join(repo, '.tools/browser'), repo] });
const { chromium } = require(path.dirname(driver));
assert.equal(require(driver).version, '1.62.1', 'Use the pinned Chromium test driver');
const groupCount = Number(process.argv[2] || 320);
assert.ok(Number.isInteger(groupCount) && groupCount >= 25 && groupCount <= 900, 'Group count must be within 25–900 per account');
const warmRows = 12;
const newToken = () => randomUUID().replaceAll('-', '');
const round = value => +value.toFixed(2);
const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding:'utf8' }).trim();
const fixtureUrl = 'http://zhike-group-baseline.test/';
const children = () => process.platform === 'linux'
  ? execFileSync('ps', ['--ppid', String(process.pid), '-o', 'pid=,comm='], { encoding:'utf8' }).trim().split('\n')
      .map(line => line.trim().split(/\s+/, 2)).filter(([, command]) => command && command !== 'ps').map(([pid]) => Number(pid)) : [];
const ticksPerSecond = process.platform === 'linux' ? Number(execFileSync('getconf', ['CLK_TCK'], { encoding:'utf8' }).trim()) : 0;

function sampleProcess(pid) {
  if (process.platform !== 'linux' || !pid) return null;
  try {
    const status = readFileSync(`/proc/${pid}/status`, 'utf8');
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const io = readFileSync(`/proc/${pid}/io`, 'utf8');
    return {
      rssKib:Number(/^VmRSS:\s+(\d+) kB$/m.exec(status)?.[1]) || 0,
      cpuSeconds:(Number(fields[11]) + Number(fields[12])) / ticksPerSecond,
      processStorageWriteBytes:Number(/^write_bytes:\s+(\d+)$/m.exec(io)?.[1]) || 0,
    };
  } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

function summarize(samples) {
  const sorted = samples.toSorted((left, right) => left - right);
  return sorted.length ? { samples:sorted.length, p50:round(sorted[Math.ceil(sorted.length / 2) - 1]),
    p95:round(sorted[Math.ceil(sorted.length * 0.95) - 1]), max:round(sorted.at(-1)) } : { samples:0 };
}

function localDatabaseSnapshot(fixture) {
  const db = new DatabaseSync(fixture.databasePath, { readOnly:true });
  try {
    return {
      catalogRows:db.prepare('SELECT count(*) AS count FROM ws_group_catalog').get().count,
      receiptRows:db.prepare('SELECT count(*) AS count FROM ws_capture_receipts').get().count,
      customerRows:db.prepare('SELECT count(*) AS count FROM customers').get().count,
      schemaVersion:db.prepare('PRAGMA user_version').get().user_version,
      walBytes:statSync(fixture.databasePath + '-wal', { throwIfNoEntry:false })?.size || 0,
    };
  } finally { db.close(); }
}

async function request(fixture, route, body, expected = 200) {
  const start = performance.now();
  const result = await fixture.request(route, { method:body ? 'POST' : 'GET', native:Boolean(body), body });
  assert.equal(result.status, expected, `Unexpected status for ${route}: ${result.body?.code || result.status}`);
  return { body:result.body, milliseconds:round(performance.now() - start) };
}

function renderFixture({ key, count, visible }) {
  const selector = name => document.querySelector(name);
  const viewport = selector('#pane-side');
  const all = selector('#all-filter'), groups = selector('#group-filter');
  const title = index => `Synthetic ${key} group ${index}`;
  const group = index => ({ jid:`${12035550000 + index}@g.us`, name:title(index) });
  const rowHeight = 28;
  const directory = Array.from({ length:count }, (_, index) => group(index));
  let active = 'all', rendered = [];
  function mount() {
    const root = selector('#virtual-rows');
    const rows = active === 'groups' ? directory : rendered;
    root.style.height = Math.max(viewport.clientHeight, rows.length * rowHeight) + 'px';
    const starting = Math.max(0, Math.floor(viewport.scrollTop / rowHeight) - 2);
    const ending = Math.min(rows.length, starting + Math.ceil(viewport.clientHeight / rowHeight) + 5);
    root.replaceChildren(...rows.slice(starting, ending).map((item, index) => {
      const row = document.createElement('div');
      row.setAttribute('role', 'row');
      row.dataset.chatId = item.jid;
      row.style.cssText = `position:absolute;height:${rowHeight}px;top:${(starting + index) * rowHeight}px`;
      const caption = document.createElement('span');
      caption.dataset.testid = 'cell-frame-title';
      caption.title = caption.textContent = item.name;
      row.append(caption);
      return row;
    }));
  }
  function setFilter(next) {
    active = next;
    all.setAttribute('aria-pressed', String(next === 'all'));
    groups.setAttribute('aria-pressed', String(next === 'groups'));
    selector('input').placeholder = next === 'groups' ? 'Search group chats' : 'Search or start a new chat';
    viewport.scrollTop = 0;
    mount();
  }
  all.addEventListener('click', () => setFilter('all'));
  groups.addEventListener('click', () => setFilter('groups'));
  viewport.addEventListener('scroll', mount);
  function assertScope() { if (active !== 'all') throw Error('The previous filter was not restored'); }
  window.warmVisibleGroups = () => { assertScope(); rendered = directory.slice(0, visible); mount(); };
  window.updateVisibleGroups = () => {
    assertScope();
    rendered[2] = { ...rendered[2], name:`${title(2)} updated` };
    rendered.push(group(count + 1));
    mount();
  };
  window.discoveryFixtureActive = () => active;
  window.packets = [];
  window.chrome.webview = { postMessage:raw => window.packets.push(JSON.parse(raw)) };
  window.frameGaps = [];
  let lastFrame = 0;
  requestAnimationFrame(function record(now) {
    if (lastFrame) window.frameGaps.push(now - lastFrame);
    lastFrame = now;
    requestAnimationFrame(record);
  });
  selector('#responsiveness').addEventListener('click', event => {
    const inputAt = performance.now();
    event.target.setAttribute('aria-pressed', 'true');
    requestAnimationFrame(() => requestAnimationFrame(() => { window.clickToPaintMs = performance.now() - inputAt; }));
  });
  mount();
}

async function createAccountPage(browser, fixture, key) {
  const accountId = `baseline-${key}`, sessionId = newToken();
  await request(fixture, '/api/ws/accounts', { id:accountId, purpose:'group-monitor' }, 201);
  const page = await browser.newPage({ viewport:{ width:1280, height:900 }, serviceWorkers:'block' });
  await page.route('**/*', route => route.request().url() === fixtureUrl ? route.fulfill({
    contentType:'text/html; charset=utf-8', body:`<!doctype html><button id="responsiveness" aria-pressed="false">Synthetic UI input</button>
      <aside id="side"><input placeholder="Search or start a new chat"><div role="tablist">
      <button id="all-filter" aria-pressed="true">All</button><button id="group-filter" aria-pressed="false">Groups</button>
      </div><div id="pane-side" style="height:360px;width:440px;position:relative;overflow-y:auto">
      <div id="virtual-rows"></div></div></aside>`,
  }) : route.abort());
  await page.goto(fixtureUrl);
  await page.evaluate(({ sessionId }) => {
    window.__zhikeWsCollectorRole = 'background';
    window.__zhikeWsCollectorPurpose = 'group-monitor';
    window.__zhikeWsCaptureSession = sessionId;
  }, { sessionId });
  await page.evaluate(renderFixture, { key, count:groupCount, visible:warmRows });
  await page.addScriptTag({ content:adapter.replace('{{encodedAccount}}', JSON.stringify(accountId)) });
  const scope = { accountId, sessionId, modulePurpose:'group-monitor', kind:'group-catalog', conversationKey:'' };
  return { accountId, sessionId, page, scope };
}

async function submitPackets(fixture, account, id, expectedToken) {
  const { page, scope, sessionId, accountId } = account;
  await page.waitForFunction(scanId => {
    const packets = window.packets.filter(packet => packet.scanId === scanId);
    return packets.length && packets.length === packets[0].chunkCount;
  }, id, { timeout:20000 });
  const packetsReady = performance.now();
  const packets = await page.evaluate(scanId => window.packets.filter(packet => packet.scanId === scanId), id);
  const grant = await request(fixture, '/api/ws/ingest/authority', { ...scope, action:'acquire' });
  const lease = await request(fixture, '/api/ws/ingest/scan', { ...grant.body.authority, scanId:id });
  const writes = [], adapters = new Set();
  let receipt;
  for (const packet of packets) {
    assert.equal(packet.accountId, accountId);
    assert.equal(packet.captureSessionId, sessionId);
    assert.equal(packet.groupFilterToken, expectedToken);
    assert.deepEqual(packet.messages, []);
    assert.equal(Boolean(packet.groupEvents?.length), false);
    const payload = {
      ...lease.body.scan, protocol:'zhike.ws.ingest.batch.v2', packetId:newToken(), chunkIndex:packet.chunkIndex,
      chunkCount:packet.chunkCount, final:packet.chunkIndex === packet.chunkCount - 1, connectorId:'desktop-webview2',
      scope:'background-collector', capturedAt:packet.capturedAt, messages:[], groupEvents:[],
      checkpoints:packet.conversations.map(row => {
        if (row.adapterId) adapters.add(row.adapterId);
        const evidence = row.adapterId && row.identityEvidence ? { adapterId:row.adapterId, adapterVersion:1, identityEvidence:row.identityEvidence } : {};
        return { accountId, conversationKey:row.conversationKey, conversationType:'group', displayName:row.displayName,
          coverage:row.coverage || packet.coverage, ...evidence };
      }),
    };
    const committed = await request(fixture, '/api/ws/ingest/batch', payload);
    receipt = committed.body.receipt;
    assert.equal(receipt.packetId, payload.packetId);
    assert.equal(receipt.accountId, accountId);
    assert.equal(receipt.scanId, id);
    writes.push(committed.milliseconds);
  }
  assert.equal(receipt?.complete, true);
  const committedAt = performance.now();
  await page.evaluate(scanId => window.__zhikeWsAcknowledgeCatalog(scanId), id);
  return { packetsReady, committedAt, authorityMs:grant.milliseconds, beginScanMs:lease.milliseconds,
    writes, adapters:[...adapters].sort(), rowsSent:packets.flatMap(packet => packet.conversations).length };
}

async function firstDiscovery(fixture, account) {
  const { page } = account;
  const token = newToken();
  await page.evaluate(() => { window.frameGaps.length = 0; });
  const start = performance.now();
  const input = page.waitForFunction(() => window.discoveryFixtureActive() === 'groups')
    .then(handle => handle.dispose()).then(() => page.locator('#responsiveness').click());
  const handle = await page.waitForFunction(key => {
    const result = window.__zhikeWsDiscoverGroupFilter(key);
    return result.switchPending ? false : result;
  }, token, { polling:120, timeout:8500 });
  const initial = await handle.jsonValue();
  await handle.dispose();
  assert.equal(initial.supported, true);
  const firstResultMs = round(performance.now() - start);
  const scan = await submitPackets(fixture, account, initial.groupDiscovery.scanId, token);
  await input;
  await page.waitForFunction(() => window.discoveryFixtureActive() === 'all' && Number.isFinite(window.clickToPaintMs));
  const responsiveness = await page.evaluate(() => ({ frameGaps:window.frameGaps, clickToPaintMs:window.clickToPaintMs }));
  assert.equal(scan.rowsSent, groupCount);
  return { firstResultMs, batchReadyMs:round(scan.packetsReady - start), receiptMs:round(scan.committedAt - start),
    rowsSent:scan.rowsSent, adapters:scan.adapters, writeRequestMs:summarize(scan.writes), authorityMs:scan.authorityMs,
    registerScanMs:scan.beginScanMs, clickToPaintMs:round(responsiveness.clickToPaintMs), frameGapMs:summarize(responsiveness.frameGaps) };
}

async function waitForRenderedCatalog(page) {
  const ready = await page.waitForFunction(() => window.packets.find(packet => packet.coverage === 'rendered-list-only')?.scanId,
    undefined, { timeout:10000 });
  const scanId = await ready.jsonValue();
  await ready.dispose();
  return scanId;
}

async function warmRenderedCatalog(fixture, account) {
  await account.page.evaluate(() => { window.packets.length = 0; window.warmVisibleGroups(); });
  const warm = await submitPackets(fixture, account, await waitForRenderedCatalog(account.page));
  assert.equal(warm.rowsSent, warmRows);
}

async function incrementalDiscovery(fixture, account) {
  const { page } = account;
  await page.evaluate(() => { window.packets.length = 0; window.frameGaps.length = 0; });
  const start = performance.now();
  await page.evaluate(() => window.updateVisibleGroups());
  const scanId = await waitForRenderedCatalog(page);
  const scan = await submitPackets(fixture, account, scanId);
  const gaps = await page.evaluate(() => window.frameGaps.slice());
  await page.evaluate(() => window.__zhikeWsBackgroundTick());
  await new Promise(resolve => setTimeout(resolve, 700));
  const unchangedPackets = await page.evaluate(id => window.packets.filter(packet => packet.scanId !== id).length, scanId);
  assert.equal(unchangedPackets, 0, 'Acknowledged unchanged catalog must not emit a packet');
  assert.equal(scan.rowsSent, scan.adapters.includes('web-dom-incremental-list') ? 2 : warmRows + 1);
  return { batchReadyMs:round(scan.packetsReady - start), receiptMs:round(scan.committedAt - start), rowsSent:scan.rowsSent,
    adapters:scan.adapters, writeRequestMs:summarize(scan.writes), frameGapMs:summarize(gaps), unchangedPackets };
}

async function phase(cdp, sidecarPid, operation) {
  async function chromiumSample() {
    const { processInfo } = await cdp.send('SystemInfo.getProcessInfo');
    return { cpu:processInfo.reduce((sum, child) => sum + child.cpuTime, 0),
      resident:processInfo.reduce((sum, child) => sum + (sampleProcess(child.id)?.rssKib || 0), 0),
      renderers:processInfo.filter(child => child.type === 'renderer').length };
  }
  const browserBefore = await chromiumSample(), sidecarBefore = sampleProcess(sidecarPid);
  const time = performance.now();
  let peak = browserBefore.resident, peakSidecar = sidecarBefore?.rssKib || 0, samplePending;
  let resourceSamples = 2, missedResourceSamples = 0;
  const sample = async () => {
    const browser = await chromiumSample();
    peak = Math.max(peak, browser.resident);
    peakSidecar = Math.max(peakSidecar, sampleProcess(sidecarPid)?.rssKib || 0);
    resourceSamples += 1;
  };
  const timer = setInterval(() => {
    if (!samplePending) samplePending = sample().catch(() => { missedResourceSamples += 1; }).finally(() => { samplePending = null; });
  }, 150);
  try {
    const accountTimings = await operation();
    const wallMs = round(performance.now() - time);
    const browserAfter = await chromiumSample(), sidecarAfter = sampleProcess(sidecarPid);
    return { wallMs, accountTimings, resourceSamples, missedResourceSamples, chromium:{ cpuSeconds:round(browserAfter.cpu - browserBefore.cpu),
      sampledRssSumPeakKib:process.platform === 'linux' ? Math.max(peak, browserAfter.resident) : null, rendererProcesses:browserAfter.renderers },
    sidecar:sidecarAfter && sidecarBefore ? { cpuSeconds:round(sidecarAfter.cpuSeconds - sidecarBefore.cpuSeconds),
      sampledPeakRssKib:Math.max(peakSidecar, sidecarAfter.rssKib), processStorageWriteBytes:sidecarAfter.processStorageWriteBytes - sidecarBefore.processStorageWriteBytes } : null };
  } finally { clearInterval(timer); await samplePending; }
}

async function main() {
  const previousChildren = children();
  const fixture = await createWsCaptureSidecar({ s5Qa:true });
  let browser;
  try {
    const newChildren = children().filter(pid => !previousChildren.includes(pid));
    if (process.platform === 'linux') assert.equal(newChildren.length, 1, 'Expected one isolated Sidecar process');
    browser = await chromium.launch({ executablePath:process.env.ZHIKE_TEST_CHROMIUM || (process.platform === 'linux' ? '/usr/bin/chromium' : undefined),
      headless:true, args:['--disable-background-networking', '--disable-component-update'] });
    const cdp = await browser.newBrowserCDPSession();
    const accounts = await Promise.all(['a', 'b'].map(key => createAccountPage(browser, fixture, key)));
    const before = localDatabaseSnapshot(fixture);
    const first = await phase(cdp, newChildren[0], () => Promise.all(accounts.map(account => firstDiscovery(fixture, account))));
    const afterFirst = localDatabaseSnapshot(fixture);
    assert.equal(afterFirst.catalogRows - before.catalogRows, groupCount * accounts.length);
    await Promise.all(accounts.map(account => warmRenderedCatalog(fixture, account)));
    const afterWarm = localDatabaseSnapshot(fixture);
    assert.equal(afterWarm.catalogRows, afterFirst.catalogRows);
    const incremental = await phase(cdp, newChildren[0], () => Promise.all(accounts.map(account => incrementalDiscovery(fixture, account))));
    const afterIncremental = localDatabaseSnapshot(fixture);
    assert.equal(afterIncremental.catalogRows - afterFirst.catalogRows, accounts.length);
    assert.equal(afterIncremental.customerRows, 0);
    for (const account of accounts) {
      const { body } = await request(fixture, `/api/ws/accounts/${account.accountId}/groups?limit=1000`);
      assert.equal(body.groups.length, groupCount + 1);
      assert.ok(body.groups.every(row => row.accountId === account.accountId));
      assert.ok(body.groups.some(row => row.groupName === `Synthetic ${account.accountId.at(-1)} group 2 updated`));
    }
    console.log(JSON.stringify({ sourceCommit, adapterSha256:createHash('sha256').update(adapter).digest('hex'),
      sidecarSha256:createHash('sha256').update(readFileSync(path.join(repo, 'resources/app/server.mjs'))).digest('hex'),
      environment:{ platform:platform(), architecture:arch(), logicalCpuAvailable:availableParallelism(), node:process.version,
        chromium:browser.version(), playwright:require(driver).version }, workload:{ groupCount, accounts:accounts.length, independentBrowserContexts:true,
        closedChats:true, sidecar:'temporary SQLite', ingress:'direct test relay reproduces native authority, scan, commit and receipt ack' },
      first, incremental, sqlite:{ before, afterFirst, afterWarm, afterIncremental },
    }, null, 2));
  } finally { try { await browser?.close(); } finally { await fixture.close(); } }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
