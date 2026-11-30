const assert=require('node:assert/strict');
const test=require('node:test');
const profile=require('../resources/app/modules/hot-chat-profile-core.js');
const gov=require('../resources/app/modules/customer-governance-core.js');
test('历史默认否留空，明确否定、人工锁定和别名冲突独立处理',()=>{
  for(const value of [null,undefined,'未知','是否股民',''])assert.equal(profile.optionalInvestor(value),null);
  assert.equal(profile.investorLabel({investor:false}),'');
  assert.equal(profile.investorLabel({investor:false,investorExplicit:true}),'否');
  assert.equal(profile.investorLabel({investor:false},true),'否');
  assert.equal(profile.investorLabel({investor:false,manualLockedFields:['investor']}),'否');
  assert.equal(profile.investorLabel({investor:true,is_investor:false}),'');
});
test('缺证据、待确认和拒答不能由模型顶层猜测补齐',()=>{
  for(const state of ['missing','pending','declined']){
    const fact={state,value:38,confidence:1,evidence:'未提供'};
    const p=gov.normalizeAiProfile({age:38,occupation:'经理',profileFacts:{age:fact,occupation:fact}});
    assert.equal(p.age,'');assert.equal(p.occupation,'');
  }
  assert.equal(profile.normalizeProfileFact('age',{value:'不知道，可能30岁',confidence:1,evidence:'可能'}).value,null);
  assert.equal(profile.normalizeProfileFact('occupation',{value:'未知',confidence:1,evidence:'未知'}).state,'missing');
});