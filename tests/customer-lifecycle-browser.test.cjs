'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { createWsCaptureSidecar } = require('./helpers/ws-capture-sidecar-fixture.cjs');
const { seed } = require('./customer-lifecycle-api.test.cjs');
const repo = path.join(__dirname, '..');
const playwrightPath = require.resolve('playwright/package.json', { paths: [path.join(repo, '.tools/browser'), repo] });
const { chromium } = require(path.dirname(playwrightPath));

test('Customer lifecycle real drawer paginates metadata and rejects stale customer, closed drawer and changed snapshot', { timeout: 45000 }, async t => {
  const fixture = await createWsCaptureSidecar();
  let browser, db;
  t.after(async () => { db?.close(); try { await browser?.close(); } finally { await fixture.close(); } });
  ({ db } = await seed(fixture));
  const injected = '<img src=x onerror="window.lifecycleInjection=true">';
  db.prepare('UPDATE customer_governance_actions SET source=? WHERE id=?').run(injected, 'cleanup');
  browser = await chromium.launch({ executablePath: process.env.ZHIKE_TEST_CHROMIUM || (process.platform === 'linux' ? '/usr/bin/chromium' : undefined), headless: true, args: ['--disable-background-networking'] });
  const context = await browser.newContext({ viewport: { width: 1500, height: 1000 }, serviceWorkers: 'block' });
  let holdNext = false, release, signalHeld, heldPromise, finishedPromise, signalFinished;
  const hold = () => { holdNext = true; heldPromise = new Promise(resolve => { signalHeld = resolve; }); finishedPromise = new Promise(resolve => { signalFinished = resolve; }); };
  const reads = [];
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin !== fixture.origin) return route.abort();
    const headers = { ...route.request().headers(), 'x-zhike-api-token': fixture.token };
    if (url.pathname.endsWith('/timeline')) {
      reads.push(url.pathname + url.search);
      if (holdNext) {
        holdNext = false;
        const response = await route.fetch({ headers });
        await new Promise(resolve => { release = resolve; signalHeld(); });
        await route.fulfill({ response }).catch(() => {});
        signalFinished();
        return;
      }
    }
    return url.pathname.startsWith('/api/') ? route.continue({ headers }) : route.continue();
  });
  const page = await context.newPage(); page.setDefaultTimeout(5000);
  await page.goto(fixture.origin);
  await page.locator('#mainNav [data-view="customers"]').click();
  const open = id => page.locator(`#viewContainer [data-customer="${id}"]`).first().click();
  const panel = page.locator('[data-customer-lifecycle]');
  await open('life-a');
  await page.waitForFunction(() => document.querySelectorAll('[data-lifecycle-event]').length === 20);
  const ids = new Set(await panel.locator('[data-lifecycle-event]').evaluateAll(rows => rows.map(row => row.dataset.lifecycleEvent)));
  while (await panel.locator('[data-lifecycle-action="more"]').count()) {
    await panel.locator('[data-lifecycle-action="more"]').click();
    await page.waitForFunction(() => document.querySelector('[data-lifecycle-action="refresh"]')?.disabled === false);
  }
  const all = await panel.locator('[data-lifecycle-event]').evaluateAll(rows => rows.map(row => row.dataset.lifecycleEvent));
  assert.ok(all.length > 20); assert.equal(new Set(all).size, all.length); assert.ok([...ids].every(id => all.includes(id)));
  assert.doesNotMatch(await panel.innerText(), /PRIVATE_|1234/);
  assert.ok((await panel.innerText()).includes(injected));
  assert.equal(await panel.locator('img').count(), 0);
  assert.equal(await page.evaluate(() => window.lifecycleInjection), undefined);
  assert.ok(reads.some(url => url.includes('cursor=')), 'More uses actual server cursor');

  hold();
  await panel.locator('[data-lifecycle-action="refresh"]').click();
  await heldPromise;
  await page.locator('[data-action="close-customer-drawer"]').click();
  await open('life-b');
  await page.waitForFunction(() => document.querySelector('[data-customer-lifecycle]')?.dataset.customerLifecycle === 'life-b' && document.querySelector('[data-lifecycle-action="refresh"]')?.disabled === false);
  release();
  await finishedPromise;
  await page.waitForFunction(() => document.querySelector('[data-customer-lifecycle]')?.dataset.customerLifecycle === 'life-b' && document.querySelector('[data-lifecycle-action="refresh"]')?.disabled === false);
  assert.equal(await panel.getAttribute('data-customer-lifecycle'), 'life-b');
  assert.doesNotMatch(await panel.innerText(), /follow-00|人工清理聊天原文/);

  hold();
  await panel.locator('[data-lifecycle-action="refresh"]').click();
  await heldPromise;
  await page.locator('[data-action="close-customer-drawer"]').click(); release(); await finishedPromise;
  await page.waitForFunction(() => document.querySelector('[data-customer-lifecycle]') === null);
  await open('life-a');
  await panel.locator('[data-lifecycle-action="more"]').waitFor();
  db.prepare("INSERT INTO customer_governance_actions(id,customer_id,action,source,created_at) VALUES('changed-life','life-a','update','synthetic-change','2026-11-27T00:00:00Z')").run();
  await panel.locator('[data-lifecycle-action="more"]').click();
  await page.waitForFunction(() => document.querySelector('[data-lifecycle-status]')?.textContent.includes('变化'));
  assert.equal(await panel.locator('[data-lifecycle-event]').count(), 20, 'Changed snapshot never appends incompatible results');
  assert.equal(await panel.locator('[data-lifecycle-action="more"]').count(), 0);
  await panel.locator('[data-lifecycle-action="refresh"]').click();
  await page.waitForFunction(() => document.querySelector('[data-lifecycle-action="refresh"]')?.disabled === false && !document.querySelector('[data-lifecycle-status]')?.textContent);
  assert.ok((await panel.innerText()).includes('synthetic-change'));
});
