'use strict';

const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const path = require('node:path');
const test = require('node:test');

const repo = path.resolve(__dirname, '../..');
const project = path.join(__dirname, 'S5GitHubChannelRuntime/S5GitHubChannelRuntime.csproj');
const playwright = require.resolve('playwright/package.json', { paths:[path.join(repo, '.tools/browser'), repo] });
const { chromium } = require(path.dirname(playwright));
const { manifestUri, signInUri, script } = JSON.parse(execFileSync(process.env.ZHIKE_TEST_DOTNET || 'dotnet', [
  'run', '--project', project, '--configuration', 'Release', '--', '--script',
], { cwd:repo, encoding:'utf8', timeout:90000 }).trim().split(/\r?\n/).at(-1));

const manifest = JSON.stringify({ schemaVersion:1, channel:'s5-qa', sequence:1, syntheticTitle:'独立测试 fixture' }, null, 2);
const source = new URL(manifestUri);
const branch = 'codex/s5-qa-updates';
const fixtureSecrets = 'synthetic-browser-owned-auth-state';
const blob = overrides => ({ payload:{
  codeViewLayoutRoute:{ repo:{ ownerLogin:'vincent12233', name:'zhike-4.2-ws-workbench', private:true },
    path:'channel.json', refInfo:{ name:branch, currentOid:'b'.repeat(40) }, uploadToken:fixtureSecrets, ...overrides },
  codeViewBlobLayoutRoute:{ path:'channel.json', refInfo:{ name:branch, refType:'branch', currentOid:'b'.repeat(40) },
    blob:{ displayName:'channel.json', large:false, truncated:false, viewable:true } },
  'codeViewBlobLayoutRoute.StyledBlob':{ rawLines:manifest.split('\n') },
} });
const app = (body, initialPath = source.pathname) => `<react-app app-name="code-view" initial-path="${initialPath}">${body}</react-app>`;
const embedded = value => `<script type="application/json" data-target="react-app.embeddedData">${JSON.stringify(value)}</script>`;
const htmlText = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
const rendered = (lines, start = 1) => `<div class="react-code-lines">${lines.map((line, offset) => {
  const number = offset + start;
  return `<div id="LC${number}" data-testid="code-cell" data-line-number="${number}"><span>${htmlText(line)}</span></div>`;
}).join('')}</div>`;

let browser;
test.before(async () => {
  browser = await chromium.launch({ executablePath:process.env.ZHIKE_TEST_CHROMIUM || (process.platform === 'linux' ? '/usr/bin/chromium' : undefined),
    headless:true, args:['--disable-background-networking', '--disable-component-update'] });
});
test.after(() => browser?.close());

test('GitHub private channel uses only the exact authenticated code-view file', { timeout:30000 }, async t => {
  const context = await browser.newContext({ serviceWorkers:'block' });
  t.after(() => context.close());
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const requests = [];
  let verified = false;
  let response = null;
  const html = { contentType:'text/html; charset=utf-8' };
  const navigation = destination => ({ ...html, body:`<script>location.replace(${JSON.stringify(destination)})</script>` });
  await context.route('**/*', async route => {
    // Fixtures never contact the real host, and record only the path.
    const url = new URL(route.request().url());
    requests.push({ origin:url.origin, path:url.pathname });
    if (url.origin !== source.origin) return route.fulfill({ ...html, body:app(embedded(blob())) });
    if (url.pathname === source.pathname && response) return route.fulfill(response);
    if (url.pathname === source.pathname) return route.fulfill({ ...html, status:verified ? 200 : 404,
      body:verified ? app(embedded(blob()) + rendered(['{'], 8)) : '<header><a href="/login?return_to=fixture">Sign in</a></header>' });
    if (url.pathname === '/login') return route.fulfill({ ...html,
      body:'<form action="/session" method="post"><input aria-label="Username" name="login"><input aria-label="Password" name="password" type="password"><button>Sign in</button></form>' });
    if (url.pathname === '/session') return route.fulfill(navigation('/sessions/two-factor?synthetic-challenge=opaque'));
    if (url.pathname === '/sessions/two-factor' && route.request().method() === 'POST') {
      verified = true;
      return route.fulfill(navigation(source.pathname));
    }
    if (url.pathname === '/sessions/two-factor') return route.fulfill({ ...html,
      body:'<form action="/sessions/two-factor" method="post"><input aria-label="Code" name="code"><button>Verify</button></form>' });
    return route.abort();
  });

  const read = () => page.evaluate(script);
  assert.equal((await page.goto(manifestUri)).status(), 404);
  assert.deepEqual(await read(), { status:'signin-required' });
  await page.goto(signInUri);
  await page.getByLabel('Username').fill('fixture-user');
  await page.getByLabel('Password').fill('fixture-password');
  assert.deepEqual(await read(), { status:'source-mismatch' });
  await page.getByRole('button', { name:'Sign in' }).click();
  await page.waitForURL('**/sessions/two-factor?synthetic-challenge=opaque');
  assert.deepEqual(await read(), { status:'source-mismatch' });
  await page.getByLabel('Code').fill('123456');
  await page.getByRole('button', { name:'Verify' }).click();
  await page.waitForURL(manifestUri);
  assert.deepEqual(await read(), { status:'manifest', manifest });
  assert.ok(requests.every(item => item.origin === source.origin && !item.path.includes('/raw/')));

  // The rendered fallback also works with the entire exact contiguous file.
  response = { ...html, body:app(rendered(manifest.split('\n'))) };
  await page.goto(manifestUri);
  assert.deepEqual(await read(), { status:'manifest', manifest });

  response = { ...html, body:app(embedded(blob({ refInfo:{ name:'wrong/ref' } })) + rendered(manifest.split('\n'))) };
  await page.goto(manifestUri);
  assert.deepEqual(await read(), { status:'source-mismatch' });
  response = { ...html, body:app(embedded(blob({ repo:{ ownerLogin:'different', name:'zhike-4.2-ws-workbench', private:true } }))) };
  await page.goto(manifestUri);
  assert.deepEqual(await read(), { status:'source-mismatch' });
  response = { ...html, body:app(rendered(manifest.split('\n'), 2)) };
  await page.goto(manifestUri);
  assert.deepEqual(await read(), { status:'unavailable' });

  response = { ...html, body:app(embedded(blob())) };
  await page.goto(`${manifestUri}?synthetic-query=opaque`);
  assert.deepEqual(await read(), { status:'source-mismatch' });
  response = navigation('https://redirect.invalid/update?synthetic-query=opaque');
  await page.goto(manifestUri);
  await page.waitForURL(url => url.hostname === 'redirect.invalid');
  assert.deepEqual(await read(), { status:'source-mismatch' });
  assert.doesNotMatch(JSON.stringify(await read()), /synthetic|opaque|redirect\.invalid/);
});
