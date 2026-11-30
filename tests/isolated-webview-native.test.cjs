'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { createHash, randomUUID } = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { runIsolatedWebView, recordNativeVisualAssertions, assertNativeLifecycle } = require('./helpers/isolated-webview-runner.cjs');

const repo = path.resolve(__dirname, '..');
const evidenceDirectory = path.join(repo, '.tools/native-renderer/controlled-fixture');
const viewport = { width: 640, height: 480 };
const tempParent = path.resolve(os.tmpdir());
const rootPrefix = 'zhike-native-fixture-';

function readOptions() {
  const [option, count, ...extra] = process.argv.slice(2);
  if (option === undefined) return { repeat: 1, network: true, groups: true };
  if (option === '--groups-only' && count === undefined) return { repeat: 0, groups: true };
  if (option === '--network-only' && count === undefined) return { repeat: 0, network: true };
  assert.ok(option === '--repeat-normal' && /^[1-5]$/.test(count ?? '') && !extra.length,
    'Use --repeat-normal 1..5, --network-only or --groups-only');
  return { repeat: Number(count), network: false };
}

function fixtureHtml(id, networkUrl) {
  const probe = networkUrl ? `
      const external = document.createElement('script');
      external.src = ${JSON.stringify(networkUrl)};
      external.onload = () => collect('loaded');
      external.onerror = () => collect('blocked');
      document.head.append(external);
  ` : 'collect(null);';
  return `<!doctype html>
<meta charset="utf-8">
<style>#sample { width: 137px; height: 29px; background: rgb(12, 34, 56); }</style>
<div id="sample"></div><pre id="result" hidden></pre>
<script>
  function collect(network) {
    const sample = document.getElementById('sample');
    const bounds = sample.getBoundingClientRect();
    document.getElementById('result').textContent = JSON.stringify([{
      viewport: { width: innerWidth, height: innerHeight },
      fixtureId: ${JSON.stringify(id)},
      queryId: new URLSearchParams(location.search).get('case'),
      box: { width: bounds.width, height: bounds.height, background: getComputedStyle(sample).backgroundColor },
      network,
      remoteScriptExecuted: window.__syntheticWireScript === true
    }]);
  }
  ${probe}
</script>`;
}

// Exercise the shipping adapter on the actual WebView2 DOM. The bridge below
// records packets in page memory. The real test controller blocks network,
// downloads and native messages; neither credentials nor a product host exist.
const groupPeers = ['120300001@g.us', '120300002@g.us', '120300003@g.us'];
function groupFixtureHtml() {
  const host = fs.readFileSync(path.join(repo, 'desktop/src/Zhike.Desktop/Views/LegacyUiHostPage.xaml.cs'), 'utf8');
  const script = host.match(/internal static string BuildWsCollectorScript\(string accountId\)[\s\S]*?return \$\$"""([\s\S]*?)""";/);
  assert.ok(script, 'Load the actual dedicated WS adapter');
  const readinessProbe = host.match(/BuildWsCollectorConnectionProbeScript\(\) => """([\s\S]*?)""";/)?.[1];
  assert.ok(readinessProbe, 'Load the native dedicated collector readiness probe');
  const adapter = script[1].replace('{{encodedAccount}}', JSON.stringify('synthetic-webview-monitor'));
  assert.doesNotMatch(adapter + readinessProbe, /<\/script/i);
  return `<!doctype html><meta charset="utf-8">
<style>[role=row]{height:36px}</style>
<aside id="side"><input type="text" placeholder="搜索群组对话">
<div role="toolbar" aria-label="聊天筛选">
<button id="all-filter" data-tab="3" aria-selected="false">所有</button>
<button id="pill-label-filter-2" data-tab="3" aria-selected="true">群组 22</button>
<button data-tab="3" aria-selected="false">未读 22</button></div>
<div id="pane-side" role="grid"></div></aside><pre id="result" hidden></pre>
<script>
const peers = ${JSON.stringify(groupPeers)};
const panel = document.querySelector('#pane-side'), search = document.querySelector('input');
const all = document.querySelector('#all-filter'), groups = document.querySelector('#pill-label-filter-2');
const visits = [], catalog = [];
let initialSurface = null, reusedChatSurface = false, replacedTitleAndMessages = false;
let privateVisits = 0, searched = false, cleared = false;
for (const [chip, selected] of [[all, false], [groups, true]]) {
  chip.onclick = () => {
    all.setAttribute('aria-selected', String(!selected));
    groups.setAttribute('aria-selected', String(selected));
    search.placeholder = selected ? '搜索群组对话' : '搜索或开始新聊天';
  };
}
search.oninput = () => {
  if (search.value) searched = true;
  else if (searched) cleared = true;
  for (const row of panel.children) row.hidden = Boolean(search.value);
};
for (const peer of [...peers, null]) {
  const row = document.createElement('div');
  row.setAttribute('role', 'row');
  if (!peer) row.setAttribute('data-chat-type', 'direct');
  row.innerHTML = '<div role="gridcell"><span data-testid="cell-frame-title">同名合成聊天</span></div>';
  row.firstChild.onclick = () => {
    if (!peer) { privateVisits++; return; }
    visits.push(peer);
    for (const previous of panel.children) previous.removeAttribute('aria-selected');
    row.setAttribute('aria-selected', 'true');
    // Preserve the classic full-remount path with an unlabelled header in
    // the same verification run as the retained, named transcript.
    const classicRemount = peer === peers[2];
    if (classicRemount) document.querySelector('#main')?.remove();
    let pane = document.querySelector('#main');
    if (!pane) {
      pane = document.createElement('main');
      pane.id = 'main';
      pane.innerHTML = '<header data-chat-type="group"></header><div data-testid="conversation-panel-messages"></div>';
      document.body.append(pane);
    }
    const header = pane.firstElementChild, transcript = pane.lastElementChild;
    if (peer === peers[0]) initialSurface = { pane, header, transcript };
    const oldTitle = header.firstElementChild;
    const oldEnvelopes = [...transcript.querySelectorAll('[data-id], [data-message-id]')];
    const visibleName = document.createElement('span');
    visibleName.dataset.testid = 'conversation-info-header-chat-title';
    visibleName.textContent = row.firstElementChild.textContent;
    if (classicRemount) header.textContent = visibleName.textContent;
    else header.replaceChildren(visibleName);
    const incoming = '<div data-testid="msg-container" data-id="false_' + peer + '_A' + visits.length + 'FIRST_15555550119@lid">A</div>';
    const outgoing = '<div class="message-out"><div data-testid="msg-container" data-message-id="true_' + peer + '_A' + visits.length + 'SECOND">B</div></div>';
    if (oldTitle) {
      // Same native viewport and same title text. Only the owned title node
      // and message envelopes change. No classic transcript marker remains.
      transcript.removeAttribute('data-testid');
      transcript.setAttribute('role', 'application');
      transcript.setAttribute('aria-label', '消息列表');
      transcript.innerHTML = '<div class="message-in"><div><span role="presentation" style="display:block">' +
        incoming + '</span></div></div>' + outgoing;
      reusedChatSurface = initialSurface?.pane === pane && initialSurface.header === header &&
        initialSurface.transcript === transcript && transcript.isConnected;
      replacedTitleAndMessages = !oldTitle.isConnected && oldTitle.textContent === visibleName.textContent &&
        oldEnvelopes.length === 2 && oldEnvelopes.every(node => !node.isConnected);
    } else {
      transcript.innerHTML = '<div class="message-in">' + incoming + '</div>' + outgoing;
    }
  };
  panel.append(row);
}
const token = '20261127000000000000000000000001';
const fixtureWindow = {
  __zhikeWsCollectorRole:'background', __zhikeWsCollectorPurpose:'group-monitor', __zhikeWsCaptureSession:'synthetic-offline-session',
  get innerWidth() { return window.innerWidth; }, get innerHeight() { return window.innerHeight; },
  addEventListener:window.addEventListener.bind(window), removeEventListener:window.removeEventListener.bind(window),
  chrome:{ webview:{ postMessage(raw) {
    const packet = JSON.parse(raw);
    if (packet.groupFilterToken === token) catalog.push(...(packet.conversations || []).map(row => row.conversationKey));
  } } }
};
(async () => {
  const data = { viewport:{width:innerWidth,height:innerHeight} };
  try {
    const readiness = () => ${readinessProbe};
    const qr = document.createElement('canvas');
    qr.setAttribute('aria-label', 'Synthetic QR');
    document.body.append(qr);
    data.readiness = [readiness()];
    qr.remove();
    data.readiness.push(readiness());
    const disconnected = document.createElement('div');
    disconnected.dataset.testid = 'alert-offline';
    disconnected.textContent = 'Offline';
    document.body.append(disconnected);
    data.readiness.push(readiness());
    disconnected.remove();
    panel.hidden = true;
    data.readiness.push(readiness());
    panel.hidden = false;
    data.readiness.push(readiness());
    (function(window) { ${adapter} })(fixtureWindow);
    for (let poll = 0; poll < 100; poll++) {
      const reply = fixtureWindow.__zhikeWsDiscoverGroupFilter(token, true);
      if (!reply.switchPending) {
        data.peers = (reply.groupConversations || []).map(row => row.conversationKey);
        data.names = (reply.groupConversations || []).map(row => row.displayName);
        data.evidence = (reply.groupConversations || []).map(row => row.identityEvidence);
        data.stopped = reply.filterFailure?.code || '';
        break;
      }
      await new Promise(resolve => setTimeout(resolve, 120));
    }
    Object.assign(data, { visits, catalog, privateVisits, searched, cleared, reusedChatSurface, replacedTitleAndMessages });
  } catch (error) { data.error = error.name; }
  document.querySelector('#result').textContent = JSON.stringify([data]);
})();
</script>`;
}

function verifyLifecycle(metadata, host) {
  assert.equal(metadata.mode, 'real-webview2-synthetic-layout');
  assert.equal(metadata.status, 'Passed');
  assert.equal(metadata.timeoutMs, 30000);
  assert.equal(metadata.navigation.succeeded, true);
  assert.ok(metadata.navigation.id);
  assert.equal(metadata.resultCases, 1);
  assert.deepEqual(metadata.exit, { code: 0, signal: null });
  assert.equal(metadata.streamsClosed, true);
  assert.equal(metadata.cleanupSafe, true);
  assert.equal(metadata.forceTerminated, false);
  assert.ok(metadata.identities.some(row => row.pid === metadata.browserPid && row.startedTicks));
  assert.ok(metadata.identities.some(row => row.pid === metadata.pid && row.startedTicks));
  assertNativeLifecycle(metadata);
  for (const [key, file] of [
    ['exeSha256', host],
    ['dllSha256', path.join(path.dirname(host), 'IsolatedWebViewHost.dll')],
    ['runtimeConfigSha256', path.join(path.dirname(host), 'IsolatedWebViewHost.runtimeconfig.json')],
  ]) {
    const expected = fs.statSync(file, { throwIfNoEntry: false })?.isFile()
      ? createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null;
    assert.equal(metadata.hostBuild[key], expected, 'Record only the fingerprint of the actual renderer binary: ' + key);
  }
}

async function runFixture(host, kind, network) {
  const fixtureId = randomUUID();
  const root = fs.mkdtempSync(path.join(tempParent, rootPrefix));
  let cleanupSafe = true;
  try {
    const fixture = path.join(root, 'matrix.html');
    const groups = kind === 'dedicated-offline-groups';
    fs.writeFileSync(fixture, groups ? groupFixtureHtml() : fixtureHtml(fixtureId, network?.url), { flag: 'wx' });
    const url = pathToFileURL(fixture);
    url.searchParams.set('case', fixtureId);

    cleanupSafe = false;
    const { results, metadata } = await runIsolatedWebView({
      host, root, url: url.href, viewport, expectedViewports: [viewport], evidenceDirectory,
    });
    cleanupSafe = metadata.cleanupSafe;
    verifyLifecycle(metadata, host);
    if (groups) {
      assert.deepEqual(results, [{ viewport, readiness: ['login', 'available', 'offline', 'loading', 'available'], peers: groupPeers, names: ['同名合成聊天', '同名合成聊天', groupPeers[2]],
        evidence: ['opened-pane-message-quorum-titled', 'opened-pane-message-quorum-titled', 'opened-pane-message-quorum'], stopped: '',
        visits: groupPeers, catalog: groupPeers, privateVisits: 0, searched: true, cleared: true,
        reusedChatSurface: true, replacedTitleAndMessages: true }]);
    } else assert.deepEqual(results, [{
      viewport, fixtureId, queryId: fixtureId,
      box: { width: 137, height: 29, background: 'rgb(12, 34, 56)' },
      network: network ? 'blocked' : null, remoteScriptExecuted: false,
    }]);
    if (network) assert.deepEqual(network.observed, { connections: 0, requests: 0 });
    recordNativeVisualAssertions(metadata);
    console.log(JSON.stringify({
      kind, status: metadata.status, invocation: metadata.invocation, renderer: metadata.mode,
      elapsedMs: metadata.elapsedMs, browserPid: metadata.browserPid, cleanupSafe: metadata.cleanupSafe,
      networkConnections: network?.observed.connections,
    }));
  } catch (error) {
    if (error.cleanupSafe === true) cleanupSafe = true;
    throw error;
  } finally {
    if (cleanupSafe) {
      const resolved = path.resolve(root);
      assert.equal(path.dirname(resolved), tempParent);
      assert.ok(path.basename(resolved).startsWith(rootPrefix) && !fs.lstatSync(resolved).isSymbolicLink());
      fs.rmSync(resolved, { recursive: true, maxRetries: 5, retryDelay: 100 });
    } else {
      console.error('Retained unverified test fixture: ' + path.basename(root));
    }
  }
}

async function runNetworkFixture(host) {
  // Loopback represents a forbidden network URL and detects even a TCP connection.
  const observed = { connections: 0, requests: 0 };
  const server = http.createServer((_, response) => {
    observed.requests++;
    response.writeHead(200, { 'Content-Type': 'application/javascript' });
    response.end('window.__syntheticWireScript = true;');
  });
  server.on('connection', () => { observed.connections++; });
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  try {
    const url = 'http://127.0.0.1:' + server.address().port + '/forbidden-' + randomUUID() + '.js';
    await runFixture(host, 'blocked-network-resource', { url, observed });
  } finally {
    const closed = once(server, 'close');
    server.close();
    server.closeAllConnections();
    await closed;
  }
}

async function main() {
  assert.equal(process.platform, 'win32', 'Windows and the current real WebView2 host are required');
  const host = process.env.ZHIKE_TEST_WEBVIEW_HOST;
  assert.ok(host && path.isAbsolute(host) && fs.statSync(host).isFile(),
    'Pass the fresh host executable explicitly in ZHIKE_TEST_WEBVIEW_HOST');
  const { repeat, network, groups } = readOptions();
  for (let index = 0; index < repeat; index++) {
    await runFixture(host, 'normal-' + (index + 1));
  }
  if (network) await runNetworkFixture(host);
  if (groups) await runFixture(host, 'dedicated-offline-groups');
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
