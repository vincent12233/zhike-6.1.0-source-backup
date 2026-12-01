// Run against a packaged app directory. All business responses below are synthetic.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const test=require('node:test');
const {chromium}=require(require.resolve('playwright',{paths:[path.resolve('.tools/browser'),...module.paths]}));
const app=path.resolve(process.argv[2] || 'resources/app');
const origin='https://zhike.local';
test('collection controls in the workbench handle clicks once, including during a status poll',{timeout:45000},async t=>{
  const browser=await chromium.launch({channel:'msedge'});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1580,height:990}});
  page.setDefaultTimeout(6000);
  const writes=[];
  let holdPoll,releasePoll,failNext=false,heartbeat=0,repairFails=false,holdRepair,releaseRepair;
  const accounts=['A','B'].map(id=>({id,name:'测试账号 '+id,phase:'后台已连接',bound:true,enabled:true,chats:1,saved:1,filing:{filled:0}}));
  await page.route('**/*',async route=>{
    const u=new URL(route.request().url());
    if(u.origin!==origin)return route.abort();
    if(u.pathname==='/api/ws/account-archive'){
      for(const seat of accounts)seat.heartbeat=++heartbeat;
      let id=u.searchParams.get('accountId');
      if(route.request().method()==='POST'){
        const cmd=route.request().postDataJSON();writes.push([cmd.action,cmd.accountId]);
        id=cmd.accountId;const seat=accounts.find(a=>a.id===id);seat.enabled=cmd.action!=='stop';
        if(cmd.action==='repair' && repairFails)return route.fulfill({status:409,json:{message:'原采集进程仍在退出'}});
        if(cmd.action==='repair' && holdRepair){holdRepair();holdRepair=null;await new Promise(resolve=>{releaseRepair=resolve;});}
        if(cmd.action==='repair'){assert.equal(cmd.consent,true);seat.phase='等待扫码';seat.qr='data:image/png;base64,AA==';}
      }else if(holdPoll && id==='B'){
        holdPoll();holdPoll=null;await new Promise(resolve=>{releasePoll=resolve;});
      }
      if(failNext && id==='A'){failNext=false;return route.fulfill({status:409,json:{error:'隔离接口测试错误'}});}
      return route.fulfill({json:{accounts:accounts.map(a=>a.id===id?{...a,details:[{chat:'测试会话 '+id,saved:1,coverage:'测试'}]}:a),archives:[]}});
    }
    if(u.pathname.startsWith('/api/'))return route.fulfill({json:u.pathname==='/api/state'?{customers:[],settings:{}}:{}});
    const file=path.resolve(app,'.'+u.pathname);
    return file.startsWith(app+path.sep)&&fs.existsSync(file)?route.fulfill({path:file}):route.fulfill({status:404,body:''});
  });
  await page.goto(origin+'/index.html');
  // The desktop host injects the archive component into its trusted workbench.
  if(!await page.evaluate(()=>!!customElements.get('zhike-inline-archive')))await page.addScriptTag({url:origin+'/modules/inline-archive-ui.js'});
  await page.locator('[data-workspace-target=ws]:visible').click();
  await page.locator('[data-ws-workspace-view=collection]').first().click();
  const panel=page.locator('zhike-inline-archive');
  const button=(id,name)=>panel.locator('tbody tr').filter({hasText:'测试账号 '+id}).getByRole('button',{name,exact:true});
  const waitDetail=id=>page.waitForFunction(id=>document.querySelector('zhike-inline-archive [data-detail]')?.textContent.includes('测试会话 '+id),id);
  await button('B','查看').click();await waitDetail('B');
  const toast=page.locator('#toastRegion').getByText('当前操作暂不可用，请刷新页面后重试。',{exact:true});
  assert.equal(await toast.count(),0,'view escaped into the generic CRM action handler');
  assert.deepEqual(writes,[]);
  const polling=new Promise(resolve=>{holdPoll=resolve;});
  await page.evaluate(()=>{void document.querySelector('zhike-inline-archive').update();});
  await polling;
  try{
    await button('A','查看').click();
    await waitDetail('A');
  }finally{releasePoll();}
  await waitDetail('A');
  assert.deepEqual(writes,[]);
  await button('A','停止自动采集').click();
  await button('A','授权自动采集').waitFor();
  page.once('dialog',d=>d.dismiss());await button('A','授权自动采集').click();
  assert.deepEqual(writes,[['stop','A']]);
  page.once('dialog',d=>d.accept());await button('A','授权自动采集').click();
  await button('A','停止自动采集').waitFor();
  assert.deepEqual(writes,[['stop','A'],['enable','A']]);
  const remounted=await page.evaluate(async()=>{
    const el=document.createElement('zhike-inline-archive');
    document.body.append(el);
    try{
      await el.update();
      const detail=()=>el.querySelector('[data-detail]').textContent;
      const before=detail();
      el.remove();document.body.append(el);
      await el.update();
      return [before,detail()];
    }finally{el.remove();}
  });
  assert.match(remounted[0],/测试会话 A/);
  assert.equal(remounted[1],remounted[0],'unchanged status must restore the same detail after remounting');
  const repair=panel.getByRole('button',{name:'重新扫码',exact:true});
  // Reproduce a telemetry refresh between pointer down and pointer up.
  const panelButtons=panel.locator('[data-repair-panel] button:visible');
  assert.deepEqual(await panelButtons.allTextContents(),['重新扫码']);
  await repair.scrollIntoViewIfNeeded();
  await repair.evaluate(b=>b.addEventListener('click',()=>{window.repairClickObserved=true;},{once:true}));
  const box=await repair.boundingBox();
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();
  await panel.evaluate(el=>el.update());
  await page.mouse.up();
  assert.equal(await page.evaluate(()=>Boolean(window.repairClickObserved)),true,'heartbeat refresh swallowed the pointer click');
  const confirm=panel.getByRole('button',{name:'确认重新扫码',exact:true});
  await confirm.waitFor();
  assert.deepEqual(await panelButtons.allTextContents(),['确认重新扫码','取消']);
  await panel.getByRole('button',{name:'取消',exact:true}).click();
  assert.equal(writes.length,2);
  await repair.click();await panel.evaluate(el=>el.update());await confirm.waitFor();
  repairFails=true;await confirm.click();
  await panel.getByText('原采集进程仍在退出',{exact:true}).waitFor();
  await panel.evaluate(el=>el.update());
  await panel.getByText('原采集进程仍在退出',{exact:true}).waitFor();
  repairFails=false;await repair.click();
  const requestStarted=new Promise(resolve=>{holdRepair=resolve;});
  await confirm.click();
  await requestStarted;
  try{await panel.getByText(/正在为.*申请新二维码/).waitFor();}finally{releaseRepair();}

  await panel.getByAltText('使用此账号的 WhatsApp 扫码').waitFor();
  assert.deepEqual(writes.at(-1),['repair','A']);
  await panel.getByText(/后台采集状态：等待扫码/).waitFor();
  failNext=true;await button('A','查看').click();
  await panel.getByText('隔离接口测试错误',{exact:true}).waitFor();
  assert.equal(await toast.count(),0);
});
