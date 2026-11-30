const test = require('node:test');
const assert = require('node:assert/strict');
const { ordinaryDialogAnalysis } = require('../resources/app/modules/ordinary-dialog-filing.cjs');

function row(id, direction, original_text, seconds, extras={}) {
  return {id,account_id:'account',conversation_id:'chat',external_id:'raw-'+id,direction,original_text,
    created_at:new Date(1700000000000+seconds*1000).toISOString(),
    data_json:JSON.stringify({source:'ordinary-linked-history',bodyAttribution:direction==='receive'?'direct-author':undefined,
      provenance:{is_from_me:direction==='send',is_forwarded:false,has_quoted_msg:false,msg_type:'chat'}}),...extras};
}
const q=row('q','send','你是股民吗？',0), a=row('a','receive','是',1);
const years=row('years','send','投资多久？',20), three=row('three','receive','3年',27);
test('跟票和报名自述核验本账号、客户本人、标的、完成语气和问答归属',()=>{
  const {ordinaryBusinessEvents}=require('../resources/app/modules/ordinary-dialog-filing.cjs');
  const message=(id,direction,body,time)=>{
    const m=row(id,direction,body,time),meta=JSON.parse(m.data_json);
    meta.provenance.evidence=direction==='receive'?'direct_text_non_forwarded':'ineligible';
    return {...m,data_json:JSON.stringify(meta)};
  };
  const run=(messages,c)=>ordinaryBusinessEvents(messages,'account','chat',{businessEvents:[c]});
  const buy={kind:'ticket',subject:'AAPL',direction:'买入',evidence:'我跟票买入了AAPL。'};
  const m=message('buy','receive',buy.evidence,10);
  assert.equal(run([m],buy)[0].direction,'买入');
  for(const text of ['我准备跟票买入AAPL。','他说我跟票买入了AAPL。','我跟票买入了AAPL吗？'])
    assert.equal(run([message('x','receive',text,10)],{...buy,evidence:text}).length,0);
  assert.equal(run([{...m,account_id:'other'}],buy).length,0);
  assert.equal(run([m],{...buy,direction:'卖出'}).length,0);
  const reg={kind:'registration',subject:'读书会',evidence:'是',questionEvidence:'你报名读书会了吗？'};
  const q=message('q','send',reg.questionEvidence,5),a=message('a','receive','是',6);
  assert.equal(run([q,a],reg)[0].questionId,'q');
  assert.equal(run([a],reg).length,0);
  assert.equal(run([q,a],{...reg,subject:'讲座'}).length,0);
  assert.equal(run([q,{...a,data_json:a.data_json.replace('direct_text_non_forwarded','ineligible')}],reg).length,0);
});
const analyze=messages=>ordinaryDialogAnalysis(messages,'account','chat');
test('所在城市只用本人居住自述或有明确城市问题的回答，并跳过冲突和旅行',()=>{
  const ask=row('q','send','你住在哪个城市？',10),reply=row('a','receive','上海',13);
  assert.equal(analyze([ask,reply]).city?.value,'上海');
  assert.equal(analyze([ask,reply]).city.questionMessageId,'q');
  assert.equal(analyze([row('c','receive','I live in Mumbai.',1)]).city?.value,'Mumbai');
  for(const msg of ['我在上海旅游。','我以前住在上海。','我父母住在上海。','我住在上海出差一周。','我住在印度。'])
    assert.equal(analyze([row('m','receive',msg,2)]).city,undefined);
  assert.equal(analyze([row('c','receive','我住在上海。',1),row('d','receive','我住在北京。',2)]).city,undefined);
});
test('模型城市必须对应当前居住原话或可核对的问题与本人答复',()=>{
  const {ordinaryAiFacts}=require('../resources/app/modules/ordinary-dialog-filing.cjs');
  const run=(msgs,value,evidence,questionEvidence)=>ordinaryAiFacts(msgs,'account','chat',{profileFacts:{city:{state:'known',sourceRole:'customer',confidence:0.96,value,evidence,...(questionEvidence?{questionEvidence}:{})}}});
  const q='Which city do you live in?',a='Reykjavík';
  assert.equal(run([row('q','send',q,2),row('a','receive',a,4)],a,a,q).city?.questionMessageId,'q');
  for(const text of ['I am visiting Reykjavík.','I used to live in Reykjavík.','I live in Reykjavík for a week.']){
    assert.equal(run([row('t','receive',text,4)],a,text).city,undefined);
  }
  assert.equal(run([row('t','receive','I live in India.',2)],'India','I live in India.').city,undefined);
  assert.equal(run([row('q','send','Which city will you visit?',2),row('a','receive',a,4)],a,a,'Which city will you visit?').city,undefined);
});
test('投资者问答保留两条消息，换话题、否定更正和不同账号不产生肯定结论',()=>{
  const question={...q,original_text:'你是投资者吗？'};
  assert.equal(analyze([question,a]).investor.value,true);
  assert.equal(analyze([question,a]).investor.questionMessageId,q.id);
  assert.equal(analyze([question,{...a,original_text:'不是'}]).investor.value,false);
  for(const rows of [[a],[question,{...a,account_id:'other'}],
    [question,row('other','send','你今天方便吗？',1),row('yes','receive','是',2)],
    [question,a,row('correction','receive','我不是投资者。',12)]]){
    assert.equal(analyze(rows).investor,undefined);
  }
});
test('提问和简短回答一起归因，乱序及重复输入给出同一对证据',()=>{
  const facts=analyze([three,a,q,years,a]);
  assert.equal(facts.investor.value,true);
  assert.deepEqual([facts.investor.questionMessageId,facts.investor.sourceMessageId],['q','a']);
  assert.equal(facts.investment_years.value,3);
  assert.deepEqual([facts.investment_years.questionMessageId,facts.investment_years.sourceMessageId],['years','three']);
  assert.equal(analyze([q,{...a,original_text:'不是'}]).investor.value,false);
  assert.equal(analyze([years,{...three,original_text:'三年了'}]).investment_years.value,3);
});
test('身份、作者、同秒顺序、话题或回答不确定时留空',()=>{
  for (const messages of [[a],[q,{...a,conversation_id:'other'}],[q,{...a,account_id:'other'}],
    [q,{...a,data_json:'{}'}],[q,{...a,created_at:q.created_at}],[q,{...a,original_text:'我爸爸是'}],
    [years,row('other','send','你工作多久了？',21),three],[years,row('later','receive','3年',90000)],
    [q,a,row('correction','receive','我不是股民。',10)],[q,a,row('again','send','你是股民吗？',15),row('no','receive','不是',17)]]) {
    assert.deepEqual(analyze(messages),{});
  }
});
test('网页翻页顺序不能用作问答证据，使用同屏相邻提问的原始标识',()=>{
  const question={...years,data_json:'{"source":"ws-webview2"}'};
  const answer={...three,data_json:'{"source":"ws-webview2","bodyAttribution":"direct-author"}'};
  assert.deepEqual(analyze([answer,question]),{});
  assert.equal(analyze([{...answer,previousQuestionExternalId:question.external_id},question]).investment_years.value,3);
});
test('自由表述经模型解析、分段汇总后保留问答凭据；冲突和拒答不能晋升为待写字段',()=>{
  const core=require('../resources/app/modules/ws-workbench-core.js');
  const analyze=(answer,question='工作之外怎样缓解压力？',state='known')=>{
    const fact={state,confidence:0.95,sourceRole:'customer',value:answer,evidence:answer,questionEvidence:question};
    const raw=JSON.stringify({summary:'合成验收',confidence:1,profileFacts:{life_interests:fact}});
    assert.ok(core.validateWsAnalysisOutput(raw));
    return core.parseAiResult(raw);
  };
  const first=analyze('跑山');
  const merged=core.mergeAiAnalyses([first,first]);
  assert.equal(merged.profileFacts.life_interests.questionEvidence,'工作之外怎样缓解压力？');
  assert.equal(merged.profileFactsAutoFill.life_interests,undefined);
  for(const later of [analyze('实际上是游泳'),analyze('不想谈','平时喜欢什么？','declined')]){
    assert.equal(core.mergeAiAnalyses([first,later]).profileFacts.life_interests.state,'pending');
  }
});
test('AI 自动补档只接受本账号有来源的高置信客户原话',()=>{
  const {ordinaryAiFacts}=require('../resources/app/modules/ordinary-dialog-filing.cjs');
  const incoming=row('direct','receive','I work as an engineer',10);
  const fact={value:'engineer',evidence:incoming.original_text,confidence:0.95,sourceRole:'customer',state:'known'};
  const run=(messages,patch={})=>ordinaryAiFacts(messages,'account','chat',{profileFacts:{occupation:{...fact,...patch}}});
  assert.equal(run([incoming]).occupation.sourceMessageId,'direct');
  const later=row('correction','receive','I work as a teacher',20);
  assert.deepEqual(run([incoming,later]),{});
  assert.deepEqual(run([later,incoming]),{});
  const trade=row('trade','receive','I work as a jeweler',10);
  assert.equal(run([trade],{value:'jeweler',evidence:trade.original_text}).occupation?.value,'jeweler');
  for (const [messages,patch] of [[[incoming],{confidence:0.7}],[[incoming],{value:'lawyer'}],
    [[{...incoming,account_id:'other'}],{}],[[{...incoming,data_json:'{}'}],{}],[[incoming],{sourceRole:'operator'}]]) {
    assert.deepEqual(run(messages,patch),{});
  }
});

test('原文问答匹配仅证明说过这句话，模型选择的字段须等人工核对',()=>{
  const {dialogReviewCandidates,ordinaryAiFacts}=require('../resources/app/modules/ordinary-dialog-filing.cjs');
  const question=row('dessert','send','Which dessert did you order?',0);
  const answer=row('reply','receive','Apple pie',1);
  const messages=[question,answer];
  const fact={state:'known',sourceRole:'customer',confidence:0.99,value:'Apple pie',
    questionEvidence:question.original_text,evidence:answer.original_text};
  const dialogReview=dialogReviewCandidates(messages,'account','chat',{occupation:fact});
  assert.deepEqual(dialogReview.map(item=>[item.field,item.questionId,item.answerId]),[['occupation','dessert','reply']]);
  assert.deepEqual(ordinaryAiFacts(messages,'account','chat',{profileFacts:{},dialogReview}),{});
});

test('长对话分段时保持相邻问答，提问和回答都只出现一次',()=>{
  const core=require('../resources/app/modules/ws-workbench-core.js');
  const messages=[
    ['receive','甲'.repeat(450)],['receive','乙'.repeat(420)],['send','周末怎样放松？'],
    ['receive','沿河骑行'.repeat(30)]
  ].map(([direction,originalText],i)=>({id:'m'+i,order:i+1,direction,originalText}));
  const chunks=core.splitHistoryTranscript(messages,{maxChars:1000});
  assert.equal(chunks.length,2);
  assert.ok(!chunks[0].text.includes('周末怎样放松'));
  assert.ok(chunks[1].text.includes('周末怎样放松') && chunks[1].text.includes('沿河骑行'));
});
