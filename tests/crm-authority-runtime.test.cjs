'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../resources/app/app.js'), 'utf8');
function between(start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from + start.length);
  assert.ok(from >= 0 && to > from);
  return source.slice(from, to);
}
const state = { customers: [], tickets: [], deposits: [], followups: [] };
const businessRules = require('../resources/app/modules/business-rule-core.js');
const sandbox = { state, optionLabel:(key,value)=>businessRules.optionLabel(state.settings,key,value), today: '2026-11-27', normalizeObjectRows: rows => Array.isArray(rows) ? rows : [],
  linkedPhone: value => String(value || '').replace(/\D/g, ''), isValidDateKey: value => /^\d{4}-\d{2}-\d{2}$/.test(String(value || '')) };
vm.createContext(sandbox);
vm.runInContext(between('  function customerPhoneKeys(', '  function customersByPriority(')
  + between('  function normalizeQualificationValues()', '  function '), sandbox);
const customer = { id: 'customer', name: 'Synthetic', phone: '12025550111', phase: '意向客户', qualification: 'A级｜优质', status: '在群',
  due: '2026-11-28', lastFollow: '2026-11-26', registered: '2026-11-01', assistant: 'Synthetic owner' };
state.customers = [customer];
const before = JSON.stringify(customer);
for (const status of ['在群', '已退群', '临时退群', '未进群']) {
  const row = { ...customer, status, lastFollow: '2000-01-01' };
  const profile = sandbox.computeCrmProfile(row);
  assert.equal(profile.grade, 'A');
  assert.equal(profile.stage, '意向客户');
  assert.equal(profile.groupStatus, status);
  assert.doesNotMatch(profile.nextAction, /流失|唤醒/);
}
assert.equal(JSON.stringify(customer), before, 'Derived display never mutates manual customer fields');
let profile = sandbox.crmProfile(customer);
assert.equal(profile.grade, 'A');
customer.qualification = 'E级｜极差';
assert.equal(sandbox.crmProfile(customer).grade, 'E', 'Qualification edits invalidate the profile cache');
customer.qualification = '待评估';
sandbox.normalizeQualificationValues();
assert.equal(customer.qualification, '待评估', 'Unassessed customers must not be normalized into an assessed C grade');
assert.equal(sandbox.crmProfile(customer).grade, '未评级');
assert.equal(sandbox.computeCrmProfile({ id: 'unknown' }).stage, '未设置');

for (const status of ['客户自述', '入金意向', '报名意向', '已取消', '已撤销', '待确认', 'unknown']) {
  state.deposits = [{ id: 'deposit', customerId: customer.id, amount: 100, status }];
  state.tickets = [{ id: 'ticket', customerId: customer.id, status }];
  const summary = sandbox.customerBusinessSummary({ ...customer, deposit: true, ticket: true, amount: 999 }, sandbox.buildBusinessSummaryIndex());
  assert.equal(summary.deposit, false, status);
  assert.equal(summary.ticket, false, status);
  assert.equal(summary.amount, 0, status);
}
for (const status of [undefined, '', '已确认', '已核实', '已入金', '已完成']) {
  state.deposits = [{ id: 'deposit', customerId: customer.id, amount: 100, ...(status === undefined ? {} : { status }) }];
  const summary = sandbox.customerBusinessSummary(customer, sandbox.buildBusinessSummaryIndex());
  assert.equal(summary.deposit, true, String(status));
  assert.equal(summary.amount, 100, String(status));
}
state.deposits = [];
const legacy = sandbox.customerBusinessSummary({ ...customer, deposit: true, amount: 50 }, sandbox.buildBusinessSummaryIndex());
assert.equal(legacy.deposit, true);
assert.equal(legacy.amount, 50, 'Legacy customer business markers retain their existing fallback when no event record exists');
console.log('CRM authority: manual phase/qualification, independent group state, pending assessment and confirmed-vs-intention business statistics passed');

(async () => {
  const fields = { '#businessCustomer':'customer', '#businessDate':'2026-11-27', '#businessAmount':'100', '#businessCurrency':'INR', '#businessNote':'Synthetic', '#businessProduct':'AAA', '#businessDirection':'买入' };
  const notices = [];
  Object.assign(sandbox, { window:{ ZhikeTicketRecords: require('../resources/app/modules/ticket-record-core.js') }, phases:['新客户','意向客户','成交客户','暂停跟进'], structuredClone,
    $: key => Object.hasOwn(fields,key) ? { value:fields[key] } : null, sameId:(a,b)=>String(a)===String(b), cloneStateData:structuredClone,
    activity: value => state.activities.push(value), snapshotBeforeWrite:async()=>true, flushStateWrites:async()=>{}, closeModal(){}, render(){}, persist(){}, toast:value=>notices.push(value) });
  state.activities = []; state.batchOperations = []; state.tickets = []; state.deposits = []; Object.assign(customer,{phase:'暂停跟进',amount:0,ticket:false,deposit:false});
  vm.runInContext(between('  const ticketRecords=', '  function renderBusiness(')
    + between('  function restoreCustomerFields(', '  let customerEditPending')
    + between('  async function saveBusinessEdit(', '  let registrationSelection;')
    + between('  async function handleAction(', "  $('#mainNav').addEventListener("),sandbox);
  const save = type => sandbox.handleAction('save-business',{dataset:{type}});
  await save('deposit');
  assert.equal(state.deposits[0].status,'待确认'); assert.equal(state.deposits[0].source,'manual-entry');
  assert.equal(customer.deposit,false); assert.equal(customer.amount,0); assert.equal(customer.phase,'暂停跟进');
  fields['#businessStatus']='已确认'; fields['#businessAmount']='200';
  await save('deposit'); assert.equal(customer.amount,200); assert.equal(customer.phase,'暂停跟进','Even a verified deposit preserves a paused manual phase by default');
  assert.equal(state.deposits[0].verificationSource,'operator-confirmed');
  fields['#businessPhase']='成交客户'; fields['#businessAmount']='300'; await save('deposit');
  assert.equal(customer.phase,'成交客户','An explicit phase selection with confirmed business is the only business-path phase write');
  fields['#businessStatus']='客户自述'; fields['#businessAmount']='400'; await save('deposit');
  assert.equal(state.deposits.length,3,'An unverified business cannot trigger a requested phase change');
  fields['#businessPhase']=''; await save('ticket'); assert.equal(state.tickets[0].status,'客户自述'); assert.equal(customer.ticket,false);
  fields['#businessStatus']='已确认'; fields['#businessProduct']='BBB';
  const before=structuredClone(customer), records=state.tickets.length;
  sandbox.flushStateWrites=async()=>{throw new Error('synthetic write failure');};
  await save('ticket'); assert.equal(state.tickets.length,records); assert.deepEqual(customer,before,'Failed business write restores manual fields and flags exactly');
  sandbox.flushStateWrites=async()=>{};
  const pending = state.deposits.find(row=>row.status==='待确认');
  Object.assign(fields, {'#editBusinessDate':pending.date,'#editBusinessAmount':String(pending.amount),'#editBusinessCurrency':'INR','#editBusinessNote':'reviewed','#editBusinessStatus':'已确认'});
  await sandbox.saveBusinessEdit('deposit',pending.id);
  assert.equal(pending.status,'已确认'); assert.equal(pending.verificationSource,'operator-confirmed'); assert.ok(pending.reviewedAt);
  assert.equal(customer.phase,'成交客户','Reviewing an imported or pending record never changes phase');
  const reviewed=structuredClone(pending), beforeCustomer=structuredClone(customer);
  fields['#editBusinessStatus']='待确认'; sandbox.flushStateWrites=async()=>{throw new Error('synthetic review failure');};
  await sandbox.saveBusinessEdit('deposit',pending.id);
  assert.deepEqual(structuredClone(pending),reviewed); assert.deepEqual(customer,beforeCustomer);
  sandbox.flushStateWrites=async()=>{};
  customer.phone=customer.rawPhone='9876543210'; customer.phase='暂停跟进'; customer.ticket=false;
  Object.assign(sandbox,{ activeCustomers:()=>[customer], phoneForQuality:row=>row.phone, confirm:()=>true,
    decodeCsvFile:async()=>'', detectCsvDelimiter:()=>',', parseCsv:()=>[['客户号码','产品','方向','买入日期','状态'],['9876543210','IMPORTED','买入','2026-11-27','已确认']], normalizeImportedDate:value=>value||'' });
  vm.runInContext(between('  function ticketImportColumnMap(', '  async function deleteBusinessRecord('),sandbox);
  await sandbox.importTicketFile({name:'source-business.csv',size:200});
  const imported=state.tickets.find(row=>row.product==='IMPORTED');
  assert.ok(imported,notices.at(-1)); assert.equal(imported.status,'待确认'); assert.equal(imported.sourceStatus,'已确认','File claims are retained separately from operator verification');
  assert.equal(imported.sourceFile,'source-business.csv'); assert.equal(imported.sourceRow,2);
  assert.equal(customer.phase,'暂停跟进'); assert.equal(customer.ticket,false,'The dedicated ticket importer cannot assert a verified deal');
  console.log('CRM business handlers: pending-by-default, provenance, explicit verification/phase, review and exact write rollback passed');
})().catch(error => { console.error(error); process.exitCode=1; });
