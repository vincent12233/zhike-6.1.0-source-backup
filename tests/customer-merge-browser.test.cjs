'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const { createWsCaptureSidecar } = require('./helpers/ws-capture-sidecar-fixture.cjs');
const repo = path.join(__dirname, '..');
const { chromium } = require(path.dirname(require.resolve('playwright/package.json', { paths:[path.join(repo,'.tools/browser'),repo] })));

test('Safe merge real UI binds preview, serializes confirmation and compensates undo without restoring old arrays', { timeout:45000 }, async t => {
  const fixture = await createWsCaptureSidecar({captureEnabled:false,legacyMocks:true}); let browser;
  t.after(async()=>{try{await browser?.close();}finally{await fixture.close();}});
  const state = (await fixture.request('/api/state')).body;
  state.customers = [
    {id:'main',name:'人工主档',phone:'9876543210',note:'人工保留内容',phase:'暂停跟进'},
    {id:'old',name:'历史档案',phone:'+91 98765 43210',deleted:true,deletedAt:'2026-01-01T00:00:00Z',note:'历史源内容'},
    {id:'main2',name:'第二主档',phone:'9876543211'},
    {id:'old2',name:'第二历史档案',phone:'9876543211',deleted:true,deletedAt:'2026-01-01T00:00:00Z'},
  ];
  state.tickets=[{id:'history-ticket',customerId:'old',date:'2026-01-01',product:'SYNTHETIC',status:'待确认'}];
  state.settings.lastCustomerMerge={backup:{customers:[],tickets:[]}};
  assert.equal((await fixture.request('/api/state',{method:'PUT',headers:{'x-state-version':state.version},body:state})).status,200);
  browser=await chromium.launch({executablePath:process.env.ZHIKE_TEST_CHROMIUM||(process.platform==='linux'?'/usr/bin/chromium':undefined),headless:true,args:['--disable-background-networking']});
  const context=await browser.newContext({viewport:{width:1500,height:1000},serviceWorkers:'block'});
  let heldPath='',release,signalHeld,heldPromise,finishedPromise,signalFinished;
  const requests=[];
  const hold = name => {heldPath=name;heldPromise=new Promise(resolve=>{signalHeld=resolve;});finishedPromise=new Promise(resolve=>{signalFinished=resolve;});};
  await context.route('**/*',async route=>{
    const url=new URL(route.request().url());if(url.origin!==fixture.origin)return route.abort();
    const headers={...route.request().headers(),'x-zhike-api-token':fixture.token};
    if(url.pathname.startsWith('/api/crm/customer-merges'))requests.push({path:url.pathname,method:route.request().method(),body:route.request().postDataJSON()});
    if(heldPath&&url.pathname==='/api/crm/customer-merges/'+heldPath){heldPath='';const response=await route.fetch({headers});await new Promise(resolve=>{release=resolve;signalHeld();});await route.fulfill({response}).catch(()=>{});signalFinished();return;}
    return url.pathname.startsWith('/api/')?route.continue({headers}):route.continue();
  });
  const page=await context.newPage();page.setDefaultTimeout(5000);await page.goto(fixture.origin);
  await page.locator('#mainNav [data-view="quality"]').click();
  await page.locator('[data-business-enhance="merge"]').click();
  const dialog=page.locator('#customerMergeDialog'),confirm=()=>dialog.locator('[data-be-action="merge-confirm"]');
  await dialog.locator('#mergeSurvivor').selectOption('main');await dialog.locator('#mergeReason').fill('人工核实同一历史客户');
  hold('preview');await dialog.locator('[data-be-action="merge-preview"]').click();await heldPromise;
  await dialog.locator('#mergeSurvivor').selectOption('main2');
  release();await finishedPromise;
  assert.ok(await confirm().isDisabled());assert.equal(await dialog.locator('[data-merge-preview]').innerText(),'');
  assert.equal((await fixture.request('/api/state')).body.tickets[0].customerId,'old','Preview never writes ownership');
  await dialog.locator('#mergeSurvivor').selectOption('main');await dialog.locator('#mergeReason').fill('核实后保留人工主档字段');
  await dialog.locator('[data-be-action="merge-preview"]').click();await page.waitForFunction(()=>document.querySelector('[data-be-action="merge-confirm"]')?.disabled===false);
  assert.equal(requests.filter(row=>row.path.endsWith('/commit')).length,0,'A separate explicit confirmation is required');
  hold('commit');await confirm().click();await heldPromise;
  assert.ok(await confirm().isDisabled());assert.ok(await dialog.locator('#mergeSurvivor').isDisabled());
  await confirm().evaluate(button=>{button.click();button.dispatchEvent(new MouseEvent('click',{bubbles:true}));});
  assert.equal(requests.filter(row=>row.path.endsWith('/commit')).length,1,'In-flight confirmation cannot issue a second mutation');
  release();await finishedPromise;await dialog.waitFor({state:'hidden'});
  const merged=(await fixture.request('/api/state')).body;
  assert.equal(merged.tickets[0].customerId,'main');assert.equal(merged.customers.find(row=>row.id==='main').phase,'暂停跟进');assert.equal(merged.customers.find(row=>row.id==='main').note,'人工保留内容');
  merged.customers.push({id:'later',name:'合并后新增',phone:'9876543212'});merged.followups.push({id:'later-followup',customerId:'main',date:'2026-11-27',note:'后来记录'});
  assert.equal((await fixture.request('/api/state',{method:'PUT',headers:{'x-state-version':merged.version},body:merged})).status,200);
  assert.equal(await page.evaluate(()=>window.__zhikeRegistryHost.refreshState()),true);
  await page.locator('[data-business-enhance="undo-merge"]').click();
  await dialog.locator('#mergeReason').fill('人工纠正关联并保留后来记录');await dialog.locator('[data-be-action="merge-preview"]').click();
  await page.waitForFunction(()=>document.querySelector('[data-be-action="merge-confirm"]')?.disabled===false);await confirm().click();await dialog.waitFor({state:'hidden'});
  const undone=(await fixture.request('/api/state')).body;
  assert.equal(undone.tickets[0].customerId,'old');assert.ok(undone.customers.some(row=>row.id==='later'));assert.ok(undone.followups.some(row=>row.id==='later-followup'));
  assert.equal(undone.customers.find(row=>row.id==='main').note,'人工保留内容');
  assert.ok(requests.some(row=>row.path.endsWith('/undo')&&row.body.confirm===true));
});
