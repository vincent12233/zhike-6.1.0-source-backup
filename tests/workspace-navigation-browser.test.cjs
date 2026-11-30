'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {pathToFileURL} = require('node:url');
const {runIsolatedRenderer,recordVisualAssertions} = require('./helpers/isolated-renderer.cjs');
const app = path.resolve(__dirname,'../resources/app');

async function exercise() {
  const check = (test, label) => { if (!test) throw new Error(label); };
  const result = {viewport:{width:innerWidth,height:innerHeight}};
  try {
    if(new URLSearchParams(location.search).get('night')) window.ZhikeWorkspaceShell.setPalette('horizon-night');
    const rail=document.querySelector('#collapseNav');
    if(rail.getAttribute('aria-expanded')==='false')rail.click();
    const query = document.querySelector('#navQuery');
    check(query.getClientRects().length>0,'page finder visible in expanded navigation');
    const find = text => {query.value=text;query.dispatchEvent(new Event('input',{bubbles:true}));};
    const press = key => query.dispatchEvent(new KeyboardEvent('keydown',{key,bubbles:true}));
    const host=window.__zhikeRegistryHost;
    find('不存在的页面');
    check(document.querySelector('#navMatches').textContent==='没有匹配页面','empty search');
    press('Escape');
    check(query.value==='' && !document.querySelector('#mainNav [data-filtered-out]'),'Escape restores navigation');
    const businessGroup=[...document.querySelectorAll('.nav-group-label button')].find(b=>b.textContent==='业务数据');
    businessGroup.click();
    check(businessGroup.getAttribute('aria-expanded')==='false','fold group');
    check(!document.querySelector('#mainNav [data-view="tickets"]').getClientRects().length,'fold removes links from keyboard order');
    find('业务数据');
    check(document.querySelector('#navMatches').textContent.includes('4'),'search by group');
    find('客户中心');
    press('ArrowDown');
    check(document.activeElement.dataset.view==='customers','keyboard focus');
    query.focus();
    press('Enter');
    check(host.state.view==='customers' && query.value==='','open page and restore list');
    host.state.customers=[{id:'QA',name:'验收客户',phone:'9000000001',source:'单导',deleted:false}];
    host.state.dataRevision++;
    host.state.customerSearch='不存在的客户';
    host.state.search='另一页的搜索';
    host.render();
    const reset=document.querySelector('.customer-list-empty [data-action="clear-filters"]');
    check(reset,'filtered empty state has a recovery action');
    reset.click();
    check(host.state.customerSearch==='' && host.state.search==='另一页的搜索','reset only the active view');
    check(document.querySelector('tr[data-customer="QA"]'),'list recovered');
    const tools=document.querySelector('.customer-maintenance');
    tools.querySelector('summary').click();
    const importButton=tools.querySelector('[data-action="go-data"]');
    const bounds=importButton.getBoundingClientRect();
    check(importButton.contains(document.elementFromPoint(bounds.x+bounds.width/2,bounds.y+bounds.height/2)),'maintenance menu can be clicked');
    tools.querySelector('summary').click();
    check(document.querySelector('[aria-label="上一页"]').disabled && document.querySelector('[aria-label="下一页"]').disabled,'page boundaries');
    check(document.querySelector('#syncStatus').getBoundingClientRect().width>0,'storage feedback is visible');
    const previewTrigger='[data-action="preview-customer-avatar"]';
    check(!document.querySelector(previewTrigger),'initials have no image preview');
    const canvas=document.createElement('canvas');
    canvas.width=600; canvas.height=900;
    canvas.getContext('2d').fillRect(0,0,600,900);
    host.state.customers[0].wsAvatar=canvas.toDataURL('image/png');
    host.render();
    async function checkAvatarPreview(container) {
      const trigger=container.querySelector(previewTrigger);
      const thumbnail=trigger.querySelector('img');
      thumbnail.loading='eager';
      await thumbnail.decode();
      await new Promise(resolve=>requestAnimationFrame(resolve));
      trigger.click();
      const dialog=document.querySelector('dialog.zk-avatar-preview:modal');
      check(dialog,'profile image opens a modal inside the workbench');
      const image=dialog.querySelector('img');
      await image.decode();
      const bounds=image.getBoundingClientRect();
      check(Math.abs(bounds.x+bounds.width/2-innerWidth/2)<2 && Math.abs(bounds.y+bounds.height/2-innerHeight/2)<2,'photo centered in workbench viewport');
      check(bounds.height<=image.naturalHeight && (image.naturalHeight<=90 || bounds.height>90) && bounds.height<innerHeight && Math.abs(bounds.width/bounds.height-2/3)<0.01,'portrait enlarges proportionally');
      image.click();
      check(!dialog.open,'second click on image dismisses preview');
    }
    await checkAvatarPreview(document.querySelector('#customerCenterPreview'));
    canvas.width=60; canvas.height=90;
    host.state.customers[0].wsAvatar=canvas.toDataURL('image/png');
    host.render();
    document.querySelector('tr[data-customer="QA"] td strong').click();
    const drawer=document.querySelector('#customerDrawer.open');
    await checkAvatarPreview(drawer);
    const originalPhotoFetch=window.fetch;
    window.__LOCAL_DB__=true;
    canvas.width=600;canvas.height=900;
    const high=canvas.toDataURL('image/png');
    let photoRequest='';
    window.fetch=async url=>{photoRequest=String(url);return Response.json({image:high});};
    try{
      drawer.querySelector(previewTrigger).click();
      const photo=document.querySelector('dialog.zk-avatar-preview:modal img');
      for(let i=0;i<80 && photo.naturalWidth!==600;i++)await new Promise(resolve=>setTimeout(resolve,20));
      check(photoRequest==='/api/customer-avatar?id=QA' && photo.naturalWidth===600,'verified customer original replaces the legacy thumbnail: '+photoRequest+' width '+photo.naturalWidth+' data '+drawer.querySelector(previewTrigger).dataset.photoId);
      photo.click();
    }finally{window.__LOCAL_DB__=false;window.fetch=originalPhotoFetch;}
    check(drawer.classList.contains('open') && drawer.dataset.customerId==='QA','dismissing photo keeps customer file open');
    drawer.querySelector('[data-action="close-customer-drawer"]').click();
    document.querySelector('#mainNav [data-view="vip"]').click();
    document.querySelector('[data-action="open-vip-collection"]').click();
    const until=async condition=>{
      for(let i=0;i<80;i++){if(condition())return;await new Promise(resolve=>setTimeout(resolve,25));}
      throw new Error('timeout waiting for VIP collection response');
    };
    const retry=document.querySelector('[data-vip-retry]');
    await until(()=>retry && !retry.hidden);
    let method;
    window.fetch=async(_url,options)=>{method=options.method;return Response.json({accounts:[],groups:[],messages:[],phone:'',status:{}});};
    retry.click();
    await until(()=>retry.hidden);
    check(method==='GET','recovery reads status without repeating a write');
    document.querySelector('[data-action="return-vip"]').click();
    check(host.state.view==='vip','return to VIP management');
    const routes=['home','intake','operations','stage-board','customers','segments','hot','groups','vip','tickets','registrations','deposits','analytics','automation','quality','data','activity','recycle','settings','phone-registry'];
    for(const route of routes){
      const button=document.querySelector('#mainNav [data-view="'+route+'"]');
      button.click();
      const view=document.querySelector('#viewContainer');
      check(host.state.view===route && !view.querySelector('.page-recovery') && view.querySelector('h1,h2,.page-heading'), 'route '+route);
    }
    // Changing selection before an evidence request returns must never show the previous customer's file.
    const contacts=host.state.customers;
    contacts[0].due='2020-01-01';
    contacts.push({id:'QA2',name:'验收乙',phone:'9000000002',due:'2020-01-01',deleted:false});
    host.state.dataRevision++;
    let resolveFirst;
    const previousFetch=window.fetch;
    window.fetch=async(url,options)=>{
      if (String(url)==='/api/state') return Response.json({initialized:true,version:'home-qa',customers:contacts});
      if (String(url).includes('customerId=QA2')) return Response.json({entry:null});
      if (String(url).includes('customerId=QA')) return new Promise(resolve=>{resolveFirst=resolve;});
      return previousFetch(url,options);
    };
    window.__LOCAL_DB__=true;
    await window.__refreshSharedState();
    window.__LOCAL_DB__=false;
    document.querySelector('#mainNav [data-view="home"]').click();
    const first=document.querySelector('[data-home-focus="QA"]');
    check(first,'first due customer appears');
    first.click();
    const second=document.querySelector('[data-home-focus="QA2"]');
    check(second,'second due customer appears');
    second.click();
    await until(()=>document.querySelector('.home-filing-entry')?.textContent.includes('暂无'));
    resolveFirst(Response.json({entry:{customerId:'QA',customerName:'验收甲',field:'age',appliedValue:35}}));
    await new Promise(resolve=>setTimeout(resolve,0));
    check(document.querySelector('.home-customer-identity').textContent.includes('验收乙') &&
      !document.querySelector('.home-filing-entry').textContent.includes('验收甲'),'late evidence belongs to the original selection');
    check(document.querySelector('[data-home-focus="QA2"]').getAttribute('aria-pressed')==='true','queue and profile selection agree');
    window.fetch=previousFetch;
    const customer=host.state.customers[0];
    customer.registration='已报名';
    const record=(id,date)=>({id,customerId:customer.id,date,source:'测试渠道',owner:'历史负责人',note:'原备注',status:'已报名',createdAt:date,followupId:'linked-'+id});
    const older=record('older','2026-11-18T09:10:32Z');
    host.state.registrations=[older,record('newer','2026-11-19T10:20:31Z')];
    host.state.perPage=1;
    host.state.registrationPage=1;
    document.querySelector('#mainNav [data-view="registrations"]').click();
    const click=selector=>{const button=document.querySelector(selector);check(button&&!button.disabled,selector);button.click();};
    const modalClosed=()=>document.querySelector('#modalBackdrop').classList.contains('hidden');
    click('[data-registration-page="2"]');
    check(host.state.registrationPage===2,'registration pagination');
    click('[data-action="edit-registration-record"]');
    check(host.state.view==='registrations' && !modalClosed(),'edit stays in the registration ledger');
    check(document.querySelector('#editRegistrationOwner').value==='历史负责人','historic owner retained');
    document.querySelector('#editRegistrationNote').value='修改后的备注';
    click('[data-action="apply-registration-edit"]');
    await until(modalClosed);
    const edited=host.state.registrations.find(r=>r.id==='older');
    check(edited.note==='修改后的备注' && edited.date===older.date && edited.followupId===older.followupId,'only selected record edited with exact original date and links');
    check(host.state.registrations.find(r=>r.id==='newer').note==='原备注','other registration untouched');
    click('[data-action="delete-registration-record"]');
    click('#modal .modal-footer [data-action="close-modal"]');
    check(host.state.registrations.length===2,'cancel preserves registrations');
    click('[data-action="delete-registration-record"]');
    click('[data-action="confirm-registration-delete"]');
    await until(modalClosed);
    check(host.state.view==='registrations' && host.state.registrationPage===1 && host.state.registrations.length===1 && host.state.registrations[0].id==='newer','delete selected record and return to valid page');
    check(customer.registration==='已报名','remaining registration preserves customer status');
    click('[data-action="delete-registration-record"]');
    click('[data-action="confirm-registration-delete"]');
    await until(modalClosed);
    check(host.state.registrations.length===0 && customer.registration==='' && host.state.customers.includes(customer),'deleting final registration keeps customer');
    result.routes=routes.length;
    const customers=Array.from({length:251},(_,i)=>({id:'g'+i,name:'测试客户'+i,phone:String(9000000000+i),occupation:'医生',age:38,
      investor:true,investment_years:3,family_context:'两位成员',life_interests:['绘画']}));
    customers.push({id:'recycled',name:'回收站客户',deleted:true});
    const fixture={customers,tickets:[{customerId:'g250',status:'已确认'},{customerId:'g1',status:'客户自述'}],registrations:[],
      deposits:[{customerId:'g250',amount:45,status:'已确认',currency:'INR'},{customerId:'g1',amount:100,currency:'INR',status:'已取消'}],settings:{}};
    let request,write;
    window.fetch=async(url,options={})=>{
      if(String(url)==='/api/gpt/deposit-groups'){
        const ids=JSON.parse(options.body).ids;check(ids.length===5,'groups requested for confirmed depositors only');
        return Response.json({groups:[{customerId:'g250',groupId:'a',name:'合成甲群'},{customerId:'g250',groupId:'b',name:'合成乙群'}]});
      }
      if(String(url).startsWith('/api/gpt/services'))return Response.json({accounts:[{service:'普通 WS',messages:51}],jobCounts:[]});
      if(String(url)==='/api/state' && options.method==='PUT'){write=JSON.parse(options.body);return Response.json({ok:true});}
      return Response.json(String(url)==='/api/state'?fixture:{ok:true});
    };
    window.zhikeAI={status:async()=>({configured:true,providerName:'测试模型',model:'local'}),request:async payload=>{
      request=payload;return {text:'合成计划',actions:[{type:'open_workspace',customer_id:'',value:'registrations'},{type:'update_customer',customer_id:'g250',field:'work_context',value:'门诊',evidence:'测试客户250在门诊工作'},
        {type:'update_customer',customer_id:'g250',field:'occupation',value:'无效覆盖',evidence:'测试客户250在门诊工作'}]};
    }};
    window.confirm=()=>true;
    click('#gptAssistantNav');await until(()=>document.querySelector('#gptScope'));
    const originalDeposits=fixture.deposits;
    fixture.deposits=[['g250',100000],['g250',10000],['g1',90000],['g1',10000],['g2',40000],['g2',10000],['g3',40000],['g4',30100]].map(([customerId,amount])=>({customerId,amount,status:'已确认',currency:'INR'}));
    fixture.deposits.push({customerId:'g2',amount:86,status:'已取消',currency:'INR'});
    document.querySelector('#gptInput').value='列出入金客户名单、所在群和个人入金金额';
    click('[data-gpt-action="send"]');
    const output=document.querySelector('#gptMessages');
    await until(()=>output.textContent.includes('330,100 INR'));
    check(!request && output.textContent.includes('已确认入金 5 位，8 笔') && output.textContent.includes('有效客户 251 位，回收站 1 位'),'overview roster is local and actual recycle count is used');
    const rowText=[...output.querySelectorAll('tbody tr')].map(tr=>tr.textContent);
    check(rowText.length===5 && rowText.some(t=>t.includes('测试客户250')&&t.includes('合成甲群、合成乙群')&&t.includes('110,000 INR')),'deduplicated per-customer totals and multi-group ownership');
    check(rowText.some(t=>t.includes('测试客户1')&&t.includes('暂无已关联的在群记录')),'missing group kept explicit');
    fixture.deposits=originalDeposits;
    document.querySelector('#gptScope').value='all';document.querySelector('#gptDetailPage').value='3';
    document.querySelector('#gptDetailPage').dispatchEvent(new Event('change',{bubbles:true}));
    await until(()=>document.querySelector('#gptPrivacyPreview')?.textContent.includes('含本页客户档案'));
    document.querySelector('#gptAssistantMode').value='manage';document.querySelector('#gptInput').value='测试客户250在门诊工作。核对全部客户和采集进度';
    click('[data-gpt-action="send"]');await until(()=>request);
    const ctx=request.context;
    check(ctx.population.allRecords===252 && ctx.activeCustomers===251 && ctx.recycledCustomers===1,'model receives separate authoritative populations');
    check(!JSON.stringify(request.history).includes('110,000') && !JSON.stringify(request.history).includes('合成甲群'),'local roster is excluded from later provider history');
    check(ctx.customers.length===51 && ctx.analytics.scopeCustomerCount===251,'full population and third page are independent');
    check(ctx.analytics.records.tickets===1 && ctx.analytics.depositTotalsByCurrency.INR===45 && ctx.analytics.selfReported.tickets===1,'verified financial and self-reported ledgers are separate');
    const last=ctx.customers.find(c=>c.id==='g250');
    check(last.occupation==='医生' && last.age==='38' && last.investor==='是' && last.investment_years==='3' && last.life_interests[0]==='绘画' && last.phone===undefined,'full profile reaches request with phone omitted');
    check(ctx.services.accounts[0].messages===51,'service projection reaches model bridge');
    check(document.querySelector('[data-gpt-route="registrations"]'),'service route returned as in-app action');
    click('[data-gpt-action="apply-plan"]');await until(()=>write);
    check(write.customers[250].occupation==='医生' && write.customers[250].work_context==='门诊','confirmed plan fills empty field and preserves existing values');
    result.ok=true;
  } catch (e) {result.error=String(e.stack||e);}
  document.querySelector('#result').textContent=JSON.stringify([result]);
}

(async()=>{
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'zhike-workspace-ux-'));
  const evidenceDirectory=path.resolve(__dirname,'../.tools/workspace-ux');
  fs.mkdirSync(evidenceDirectory,{recursive:true});
  const original=fs.readFileSync(path.join(app,'index.html'),'utf8');
  const embedded=original.replace('<head>','<head><base href="'+pathToFileURL(app+path.sep).href+'"><script>window.__LOCAL_DB__=false; window.fetch=async()=>new Response("{}",{status:503});</script>');
  fs.writeFileSync(path.join(root,'index.html'),embedded.replace('</body>','<pre hidden id="result"></pre><script>('+exercise.toString()+')()</script></body>'));
  const edge=process.env.ZHIKE_TEST_EDGE||path.join(process.env['ProgramFiles(x86)']||'','Microsoft/Edge/Application/msedge.exe');
  for(const viewport of [{width:1280,height:800},{width:1100,height:700}]){
    const url=pathToFileURL(path.join(root,'index.html'));
    if(viewport.width===1100)url.searchParams.set('night','1');
    const {results,metadata}=await runIsolatedRenderer({edge,root,url:url.href,viewport,expectedViewports:[viewport],evidenceDirectory});
    assert.equal(metadata.cleanupSafe,true);
    assert.equal(results[0].ok,true,results[0].error);
    assert.equal(results[0].routes,20);
    recordVisualAssertions(metadata);
  }
  fs.rmSync(root,{recursive:true});
  console.log('Browser: page and group search, keyboard navigation, list recovery, pagination and save visibility passed');
})().catch(error=>{console.error(error);process.exitCode=1;});
