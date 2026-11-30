const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const src = fs.readFileSync(path.join(__dirname,'../resources/app/app.js'),'utf8');

test('VIP header links directly to collection settings and the sidebar contains only VIP management', () => {
  const index = fs.readFileSync(path.join(__dirname,'../resources/app/index.html'),'utf8');
  assert.match(index,/data-view="vip"/);
  assert.doesNotMatch(index,/data-view="collection-interfaces"|open-vip-collection/);
  const start = src.indexOf('  function renderVip()');
  const root = {};
  vm.runInNewContext(src.slice(start,src.indexOf('\n',start))+'\nrenderVip()', {
    activeCustomers:()=>[], state:{}, $:()=>root, heading:(title,sub,buttons)=>buttons,
    btn:(label,icon,action)=>'<button data-action="'+action+'">'+label+'</button>',simpleCustomerTable:()=>'',
  });
  assert.match(root.innerHTML,/open-vip-collection">VIP 群组采集<.*new-vip">设置 VIP</);
});

test('VIP button selects a CRM subpage with its own login and history endpoint', async () => {
  const action=src.slice(src.indexOf("    if(action==='open-vip-collection')"), src.indexOf('    const id=el.dataset.id;',src.indexOf("    if(action==='open-vip-collection')")));
  const routes=[];
  vm.runInNewContext('(function(action){'+action+'})("open-vip-collection")',{setView:view=>routes.push(view)});
  assert.deepEqual(routes,['vip-collection']);
  assert.match(src,/case'vip-collection':window.ZhikeVipCollection.render/);
  const ui=fs.readFileSync(path.join(__dirname,'../resources/app/modules/vip-group-chat-ui.js'),'utf8');
  assert.match(ui,/扫码登录/);
  assert.match(ui,/VIP 群聊独立设备登录二维码/);
  assert.match(ui,/最近 50 条消息/);
  assert.doesNotMatch(ui,/ws-group-workbench|linked-directory|group-monitors|openVipCollection/);
});

test('VIP management can reach a customer beyond the first hundred', () => {
  const start = src.indexOf('  function simpleCustomerTable(');
  const render = src.slice(start,src.indexOf('\n',start));
  const rows = Array.from({length:101},(_,i)=>({id:String(i+1),name:'Customer '+(i+1)}));
  const sandbox = {rows,state:{page:6,perPage:20},esc:String,icons:()=>'',btn:()=>'',
    customerAvatarHtml:()=>'',customerName:c=>c.name,paginationButtons:()=>'',sourceTag:()=>'',phaseTag:()=>''};
  const html = vm.runInNewContext(render+'\nsimpleCustomerTable(rows,"vip")',sandbox);
  assert.match(html,/Customer 101/);
  assert.doesNotMatch(html,/Customer 100/);
});

test('a broken CRM page gets a retry control and can recover', () => {
  const start = src.indexOf('  function render(){');
  const render = src.slice(start,src.indexOf('  function renderCurrentPage()', start));
  const root = {dataset:{},innerHTML:''};
  let failed = true;
  const sandbox = {state:{view:'vip'},isWsWorkspace:()=>false,renderCurrentPage:()=>{
    if(failed)throw Error('fixture'); root.innerHTML='VIP 管理';
  },console:{error(){}},$:()=>root,navNames:{vip:'VIP 管理'},esc:String,heading:()=>'',btn:(label)=>label};
  vm.runInNewContext(render+'\nrender()',sandbox);
  assert.match(root.innerHTML,/重新加载页面/);
  failed=false;
  sandbox.render();
  assert.equal(root.innerHTML,'VIP 管理');
});
