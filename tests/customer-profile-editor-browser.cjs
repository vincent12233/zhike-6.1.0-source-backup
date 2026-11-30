const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const test=require('node:test');
const {chromium}=require(require.resolve('playwright',{paths:[path.resolve('.tools/browser'),...module.paths]}));
const app=path.resolve(process.argv[2]||'resources/app'),origin='https://zhike.local';
test('客户中心退群筛选与新退群提醒',async t=>{
  const browser=await chromium.launch({channel:'msedge'});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  let cursor=12,noticeReads=0;
  const customers=[
    {id:'left',name:'离群客户',status:'已退群'},
    {id:'present',name:'在群客户',status:'已退群',groupStatus:'在群'},
    {id:'deleted',name:'回收客户',status:'已退群',deleted:true}
  ];
  await page.addInitScript(()=>{window.__LOCAL_DB__=true;});
  await page.route('**/*',async route=>{
    const u=new URL(route.request().url());
    if(u.origin!==origin)return route.abort();
    if(u.pathname==='/api/ws/customer-departures'){
      noticeReads++;
      const after=u.searchParams.get('after');
      const events=after!==null&&Number(after)<cursor?[{seq:cursor,type:'left',customerName:'离群客户',groupName:'合成群'}]:[];
      return route.fulfill({json:{cursor,events}});
    }
    if(u.pathname.startsWith('/api/'))return route.fulfill({json:u.pathname==='/api/state'?{initialized:true,version:'1',customers,settings:{}}:{version:'1'}});
    const file=path.resolve(app,'.'+u.pathname);
    return file.startsWith(app+path.sep)&&fs.existsSync(file)?route.fulfill({path:file}):route.fulfill({status:404,body:''});
  });
  await page.goto(origin+'/index.html');
  await page.locator('[data-view="customers"]:visible').first().click();
  await page.locator('[data-saved-view="builtin-customer-left"]').click();
  const rows=page.locator('#viewContainer table tbody');
  await rows.getByText('离群客户',{exact:true}).first().waitFor();
  assert.equal(await rows.getByText('在群客户',{exact:true}).count(),0);
  assert.equal(await rows.getByText('回收客户',{exact:true}).count(),0);
  const notice=page.locator('#toastRegion .toast').filter({hasText:'客户退群提醒'});
  assert.equal(await notice.count(),0);
  assert.ok(noticeReads>=1);
  cursor++;
  async function poll(){
    const finished=page.waitForResponse(res=>new URL(res.url()).pathname==='/api/ws/customer-departures');
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await finished;
  }
  await poll();
  await notice.getByText(/离群客户 退出了「合成群」/).waitFor();
  await poll();
  assert.equal(await notice.count(),1);
});

test('专用群消息按日期展示号码，客户档案只显示今日',async t=>{
  const browser=await chromium.launch({channel:'msedge'});t.after(()=>browser.close());
  const page=await browser.newPage();page.setDefaultTimeout(5500);
  await page.clock.install({time:new Date(2026,3,21,23,59,30)});
  let initialDay='';
  const account={id:'monitor',purpose:'group-monitor',name:'合成监测号',enabled:true};
  const group={id:'123450@g.us',name:'合成普通群'},key='OWN-GROUP-01';
  const customer={id:'c',name:'合成读者',phone:'9000100000'};
  await page.addInitScript(a=>{window.__LOCAL_DB__=true;window.zhikeDesktop={wsAccounts:async()=>({accounts:[a]})};},account);
  await page.route('**/*',async route=>{
    const u=new URL(route.request().url());if(u.origin!==origin)return route.abort();
    const day=u.searchParams.get('day');
    if(u.pathname==='/api/customers/group-reading'){
      initialDay ||= day;
      return route.fulfill({json:{day,count:day===initialDay?1:0,latest:day===initialDay?[{group:group.name,messageId:key,readAt:day+'T10:00:00Z'}]:[]}});
    }
    if(u.pathname==='/api/ws/linked-directory'&&route.request().method()==='POST'){
      const b=route.request().postDataJSON();
      if(b.action==='readingGroups')return route.fulfill({json:{accountId:account.id,groups:[group]}});
      const msg={id:key,sentAt:'2026-01-01T10:00:00Z',active:1};
      return route.fulfill({json:{accountId:account.id,groupJid:group.id,day:b.day,own:[],tasks:[msg],messageId:b.messageId,readers:b.messageId===key&&b.day==='2026-02-03'?[{name:customer.name,phone:'+919000100000',readAt:b.day+'T10:00:00Z'}]:[]}});
    }
    if(u.pathname.startsWith('/api/'))return route.fulfill({json:u.pathname==='/api/state'?{initialized:true,version:'1',customers:[customer],settings:{}}:{version:'1',accounts:[account],groups:[],profiles:[]}});
    const file=path.resolve(app,'.'+u.pathname);
    return file.startsWith(app+path.sep)&&fs.existsSync(file)?route.fulfill({path:file}):route.fulfill({status:404,body:''});
  });
  await page.goto(origin+'/index.html');
  await page.locator('[data-view="customers"]:visible').first().click();
  await page.getByText('今日已确认读过 1 条指定群消息').first().waitFor();
  await page.clock.fastForward(65000);
  await page.getByText('今日暂无可核实的指定群消息阅读回执').first().waitFor();
  await page.locator('#wsGroupWorkbenchNav').evaluate(button=>button.click());
  await page.locator('[data-ws-workspace-view="group-reading"]:visible').first().click();
  const groups=page.locator('[data-reading-group]');
  await groups.locator('option[value="123450@g.us"]').waitFor({state:'attached'});
  await groups.selectOption(group.id);
  await page.locator('[data-designated-message]').selectOption(key);
  await page.locator('[data-reading-day]').fill('2026-02-03');
  await page.getByRole('cell',{name:'+919000100000'}).waitFor();
  await page.locator('[data-reading-day]').fill('2026-02-04');
  await page.getByText('正在统计 · 已确认 0 位客户').waitFor();
  assert.equal(await page.getByRole('cell',{name:'+919000100000'}).count(),0);
});

test('customer center edits optional profile fields, explicitly clears a city and preserves other manual data',async t=>{
  const browser=await chromium.launch({channel:'msedge'});t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1560,height:960}});
  page.setDefaultTimeout(7500);
  const state={customers:[{id:'sample',phone:'9000100000',rawPhone:'+919000100000',name:'资料测试',note:'保留备注',investor:false}],settings:{}};
  await page.route('**/*',route=>{
    const u=new URL(route.request().url());
    if(u.origin!==origin)return route.abort();
    if(u.pathname.startsWith('/api/'))return route.fulfill({json:u.pathname==='/api/state'?state:{}});
    const file=path.resolve(app,'.'+u.pathname);
    return file.startsWith(app+path.sep)&&fs.existsSync(file)?route.fulfill({path:file}):route.fulfill({status:404,body:''});
  });
  await page.goto(origin+'/index.html');
  await page.evaluate(c=>{const state=window.__zhikeRegistryHost.state;state.customers=[c];state.dataRevision++;},state.customers[0]);
  const open=async()=>{
    await page.evaluate(()=>window.__zhikeRegistryHost.showCustomer(window.__zhikeRegistryHost.state.customers.find(c=>c.id==='sample')));
    await page.locator('#customerDrawer [data-action="edit-customer"]').first().click();
  };
  const modal=page.locator('#modal');
  await open();
  assert.equal(await modal.getByLabel('是否股民',{exact:true}).inputValue(),'');
  for(const [label,value] of [['所在城市','Pune'],['年龄','42'],['职业','医生'],['投资年限（年）','8'],['家庭情况','两个孩子'],['兴趣爱好','绘画、音乐']])await modal.getByLabel(label,{exact:true}).fill(value);
  await modal.getByLabel('是否股民',{exact:true}).selectOption('是');
  await modal.getByRole('button',{name:'保存修改'}).click();
  await page.waitForFunction(()=>window.__zhikeRegistryHost.state.customers.find(c=>c.id==='sample')?.city==='Pune');
  await open();
  assert.equal(await modal.getByLabel('投资年限（年）',{exact:true}).inputValue(),'8');
  await modal.getByLabel('所在城市',{exact:true}).fill('');
  await modal.getByLabel('是否股民',{exact:true}).selectOption('否');
  await modal.getByRole('button',{name:'保存修改'}).click();
  await page.waitForFunction(()=>window.__zhikeRegistryHost.state.customers.find(c=>c.id==='sample')?.investor===false);
  const c=await page.evaluate(()=>window.__zhikeRegistryHost.state.customers.find(c=>c.id==='sample'));
  assert.equal(c.city,undefined);assert.equal(c.age,42);assert.equal(c.occupation,'医生');assert.equal(c.note,'保留备注');
  assert.equal(c.investorExplicit,true);assert.equal(c.family_context,'两个孩子');assert.deepEqual(c.life_interests,['绘画','音乐']);
  for(const key of ['city','age','occupation','investment_years','investor','family_context','life_interests'])assert.ok(c.manualLockedFields.includes(key),key);
});
