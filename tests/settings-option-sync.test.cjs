'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '..', 'resources', 'app', 'app.js'), 'utf8');

assert.match(source, /function replaceOptionReferences\(/, 'settings need one shared reference synchronization path');
for (const collection of ['state.customers', 'state.tickets', 'state.deposits', 'state.registrations', 'state.savedViews']) {
  assert.match(source, new RegExp(collection.replace('.', '\\.')), `${collection} must participate in settings synchronization`);
}
assert.match(source, /state\.settings\.intakeDefaults/, 'quick-intake defaults must follow renamed or removed settings');
assert.match(source, /customer\.statusHistory/, 'customer status history must follow channel changes');
assert.match(source, /key==='groupFanSources'/, 'the last group-fan option must be removable');
assert.match(source, /item\.values\.length>1\|\|key==='groupFanSources'/, 'group-fan delete button must remain enabled for its final item');
assert.match(source, /applySharedData\(before\)/, 'failed settings writes must restore the complete previous state');
assert.match(source, /zhike:option-lists-changed/, 'settings changes must notify dependent modules immediately');
const applyOptionLists = source.match(/function applyOptionLists\(\)\{[\s\S]*?\}\n  function notifyOptionListsChanged/)?.[0] || '';
assert.doesNotMatch(applyOptionLists, /if\(source&&!sources\.includes\(source\)\)sources\.push\(source\)/, 'deleted channels must not be silently recreated from historical customers');

// Execute the production propagation and classification paths with an isolated workspace.
const vm = require('node:vm');
const rules = require('../resources/app/modules/business-rule-core.js');
const state = {
  customers:[{source:'群A',channel:'群A',groupFanType:'群A',group:'G1',status:'已进群',phase:'初次',page:'页A',assistant:'甲',
    statusHistory:[{source:'群A',group:'G1',from:'',to:'已进群',type:'joined'}]}],
  tickets:[{channel:'群A',assistant:'甲',group:'G1'}], deposits:[{channel:'群A',assistant:'甲',group:'G1'}],
  registrations:[{source:'群A',owner:'甲',status:'已报名'}],
  parsed:[{group:'G1',assistant:'甲'}],importIssues:[{values:{page:'页A'}}],
  settings:{intakeDraft:{defaults:{assistant:'甲'}},intakeDefaults:{group:'G1'}},
  extraFilters:{phase:'初次'},segment:{status:'已进群'},savedViews:[{filters:{assistant:'甲'}}],
  channelAliases:{'旧群':'群A'},businessAssistant:'甲',registrationSource:'群A'
};
const ctx={state,sources:['群B'],normalizeObjectRows:value=>Array.isArray(value)?value:[]};
const production=source.slice(source.indexOf('  function replaceOptionReferences('),source.indexOf('  function isGroupFanSource('));
vm.runInNewContext(production,ctx);
for(const args of [['groupFanSources','群A','群B'],['sources','群B','渠道C'],['assistants','甲','乙'],['pages','页A','页B'],
  ['groupIds','G1','G2'],['statuses','已进群','已加入'],['phases','初次','接洽']])ctx.replaceOptionReferences(...args);
assert.deepEqual(state.customers[0],{source:'渠道C',channel:'渠道C',groupFanType:'渠道C',group:'G2',status:'已加入',phase:'接洽',page:'页B',assistant:'乙',
  statusHistory:[{source:'渠道C',group:'G2',from:'',to:'已加入',type:'joined'}]});
assert.deepEqual(state.deposits,state.tickets);
assert.deepEqual(state.tickets,[{channel:'渠道C',assistant:'乙',group:'G2'}]);
assert.deepEqual(state.registrations,[{source:'渠道C',owner:'乙',status:'已报名'}]);
assert.equal(state.extraFilters.phase,'接洽');
assert.equal(state.segment.status,'已加入');
assert.equal(state.businessAssistant,'乙');
assert.equal(state.registrationSource,'渠道C');
assert.equal(state.savedViews[0].filters.assistant,'乙');
assert.equal(state.settings.intakeDefaults.group,'G2');
assert.equal(state.settings.intakeDraft.defaults.assistant,'乙');
assert.equal(state.parsed[0].group,'G2');
assert.equal(state.importIssues[0].values.page,'页B');
assert.equal(rules.boundChannel(state,'旧群'),'渠道C');
rules.updateOptionNames(state.settings,'statuses','已进群','已加入');
rules.updateOptionNames(state.settings,'statuses','已加入','已到群');
state.settings.optionListsVersion=2;
state.settings.optionLists={statuses:['待核实','已到群']};
assert.equal(rules.defaultOption(state.settings,'statuses','已进群'),'已到群');
assert.equal(rules.membershipKind(state.settings,'已到群'),'joined');
rules.updateOptionNames(state.settings,'statuses','已到群','已进群');
assert.equal(rules.optionLabel(state.settings,'statuses','已进群'),'已进群');
state.settings.deletedOptionValues={statuses:['自定义旧状态']};
assert.equal(rules.inputOption(state.settings,'statuses','自定义旧状态'),'待核实');

const formSettings={optionListsVersion:2,optionLists:{sources:['自定义群渠'],statuses:['尚未加入','已入群'],phases:['初步接洽'],assistants:['助理甲']},
  optionRenames:{statuses:{'未进群':'尚未加入','在群':'已入群'}}};
const formControls={'#newSource':{value:'自定义群渠',addEventListener(){}},'#newStatus':{}};
let dialog;
const formCtx={state:{settings:formSettings},window:{ZhikeBusinessRules:rules},getHost:()=>({state:{settings:formSettings}}),
  sources:formSettings.optionLists.sources,groupFanSources:['自定义群渠'],groupIds:['G-7'],qualifications:['待评估'],
  assistants:formSettings.optionLists.assistants,phases:formSettings.optionLists.phases,statuses:formSettings.optionLists.statuses,pages:['展示页'],
  esc:value=>String(value),$:id=>formControls[id],isGroupFanSource:value=>value==='自定义群渠',
  openModal:(_name,_description,html)=>{dialog=html;},defaultOption:(key,val)=>rules.defaultOption(formSettings,key,val)};
function functionBody(script, signature, next){
  const start=script.indexOf(signature),end=script.indexOf(next,start+signature.length);
  assert.ok(start>=0&&end>start,signature);
  return script.slice(start,end);
}
vm.runInNewContext(functionBody(source,'  function intakeStatus(', '  let groupLedgerDirty')
  +functionBody(source,'  function newCustomerModal(', '  function renderFollowups(')+'\nnewCustomerModal();',formCtx);
for(const label of ['自定义群渠','助理甲','已入群','初步接洽','展示页','G-7'])assert.ok(dialog.includes(label),label);
assert.equal(formControls['#newStatus'].value,'已入群');
const wsUi=fs.readFileSync(path.join(__dirname,'../resources/app/modules/ws-workbench.js'),'utf8');
vm.runInNewContext(functionBody(wsUi,'  function assistantChoices(', '  function renderOrdinaryHistoryLink('),formCtx);
assert.match(formCtx.assistantChoices('choices'),/value="助理甲"/);

console.log('settings option synchronization: delete, rename, dependent records, refresh and rollback contracts pass');
