const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source=fs.readFileSync(require.resolve('../resources/app/modules/collection-overview.js'),'utf8');
function load(fetch) {
  const window={};
  vm.runInNewContext(source,{window,fetch,AbortSignal});
  return window.ZhikeCollectionOverview;
}
test('history receipts render zero inserts, partial coverage and escaped identifiers',()=>{
  const ui=load();
  const html=ui.coverage([{label:'<test>',state:'saved',added:0,duplicate:2,match:'matched'}]);
  assert.match(html,/新增 0 条 · 重复 2 条/);
  assert.match(html,/完整历史起点仍待核实/);
  assert.match(html,/&lt;test&gt;/);
  assert.match(ui.statusLine({phase:'reconnecting'}),/重连中/);
  assert.match(ui.coverage([]),/尚无逐会话回执/);
  assert.match(ui.boundaries([{label:'<peer>',oldest:'2026-01-01'}]),/&lt;peer&gt; · 等待会话结束回执/);
  assert.match(ui.boundaries([{historySyncCompleted:true}]),/等待最早消息对齐/);
  assert.match(ui.boundaries([{historyStartConfirmed:true,historyEofReceiptId:'receipt-1'}]),/手机已确认起点 · receipt-1/);
});
test('device summary uses stored totals and shows only actionable matching receipts',()=>{
  const ui=load();
  const html=ui.ordinarySummary({phase:'online',stored:{messages:174,conversations:14},coverage:[
    {state:'saved',match:'unmatched',label:'<测试号码>'},{state:'skipped',skipReason:'unknown',label:'跳过的会话'}]});
  assert.match(html,/174<\/strong> 条消息/);
  assert.match(html,/14<\/strong> 个私聊/);
  assert.match(html,/无需为此再次扫码/);
  assert.match(html,/匹配（1 条回执）/);
  assert.match(html,/&lt;测试号码&gt;/);
  assert.doesNotMatch(html,/跳过的会话/);
  assert.doesNotMatch(ui.ordinarySummary({phase:'reconnecting'}),/无需为此再次扫码|累计保存/);
});
test('filing summary distinguishes unavailable and zero and escapes the incoming evidence',()=>{
  const ui=load();
  assert.match(ui.ordinarySummary({}),/尚未取得当前账号的补档统计/);
  const filing={messages:3,conversations:2,matchedCustomers:1,filledCustomers:0,filledFields:0,entries:[]};
  assert.match(ui.ordinarySummary({filing}),/实际补档客户<\/span><strong>0<\/strong>/);
  assert.match(ui.ordinarySummary({filing}),/当前没有可追溯到客户来信的补档记录/);
  filing.entries.push({customerName:'<甲>',field:'occupation',appliedValue:'<工程师>',excerpt:'<来信>',messageId:'x<1>',sentAt:'2026-11-29'});
  const html=ui.ordinarySummary({filing});
  for (const label of ['&lt;甲&gt;','职业：&lt;工程师&gt;','&lt;来信&gt;','x&lt;1&gt;']) assert.ok(html.includes(label));
});
test('task overview discards stale responses and keeps an intentionally paused account out of exceptions',async()=>{
  const requests=[];
  const ui=load(()=>new Promise(resolve=>requests.push(resolve)));
  const nodes=new Map();
  const panel={isConnected:true,hasAttribute:()=>false,querySelector(id){if(!nodes.has(id)) nodes.set(id,{});return nodes.get(id)}};
  ui.mount(panel);
  const refresh=panel.querySelector('[data-collection-refresh]').onclick();
  requests[1]({ok:true,json:async()=>({accounts:[
    {source:'普通 WS',name:'测试助理',phase:'online',issues:[{label:'号码 · 1234',match:'unmatched'}]},
    {source:'VIP 群组',name:'尾号 5678',phase:'paused',issues:[]}]})});
  await refresh;
  requests[0]({ok:false});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(panel.querySelector('[data-collection-count]').textContent,'2 个账号 · 1 项待核对');
  assert.equal(panel.querySelector('[data-review-customers]').hidden,false);
  assert.match(panel.querySelector('[data-collection-results]').innerHTML,/未找到对应客户/);
  const failed=panel.querySelector('[data-collection-refresh]').onclick();
  requests[2]({ok:false});
  await failed;
  assert.equal(panel.querySelector('[data-collection-count]').textContent,'读取失败，请重试');
  assert.equal(panel.querySelector('[data-review-customers]').hidden,true);
});

test('home account list renders a compact status without a customer review button',async()=>{
  const replies=[{ok:true,json:async()=>({accounts:[{source:'普通 WS',name:'测试甲',phase:'online',issues:[{match:'unmatched'}]}]})},{ok:false}];
  const ui=load(async()=>replies.shift());
  const nodes=new Map();
  const panel={isConnected:true,hasAttribute:key=>key==='data-home-accounts',querySelector(key){
    if(key==='[data-review-customers]') return null;
    if(!nodes.has(key)) nodes.set(key,{});
    return nodes.get(key);
  }};
  ui.mount(panel);
  await new Promise(resolve=>setImmediate(resolve));
  assert.match(nodes.get('[data-collection-results]').innerHTML,/<li>.*测试甲.*已连接/s);
  await nodes.get('[data-collection-refresh]').onclick();
  assert.equal(nodes.get('[data-collection-count]').textContent,'读取失败，请重试');
  assert.equal(nodes.get('[data-collection-results]').textContent,'');
});
