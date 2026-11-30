'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const repo = path.resolve(__dirname, '..');
const server = fs.readFileSync(path.join(repo, 'resources/app/server.mjs'), 'utf8');
const start = server.indexOf('function deriveWsCustomerGroupStatus(');
const end = server.indexOf('function wsPersistCustomerGroupMembershipLedger(', start);
assert.ok(start >= 0 && end > start, 'membership projection must remain independently testable');
const applyGroupStatus = vm.runInNewContext(server.slice(start, end) + '\napplyWsCustomerGroupStatus;', {
  optionLabel: require('../resources/app/modules/business-rule-core.js').optionLabel,
});
const customer = { status: '待跟进', vipNumber: 'VIP-1', groupMemberships: [
  { groupJid: 'first@g.us', accountId: 'old-monitor', status: '在群', lastEventAt: '2026-01-01' },
  { groupJid: 'second@g.us', accountId: 'old-monitor', status: '在群', lastEventAt: '2026-01-01' },
  { groupJid: 'first@g.us', accountId: 'new-monitor', status: '已退群', lastEventAt: '2026-01-02' },
] };
assert.equal(applyGroupStatus(customer, 'left'), '在群', 'leaving one group must not change another active membership');
customer.groupMemberships.push({ groupJid: 'second@g.us', accountId: 'new-monitor', status: '被移除', lastEventAt: '2026-01-02' });
assert.equal(applyGroupStatus(customer, 'removed'), '已退群', 'a new monitoring account can confirm the departure from the final group');
customer.groupMemberships.push({ groupJid: 'third@g.us', status: '状态未知' });
assert.equal(applyGroupStatus(customer, 'removed'), '状态未知', 'an explicit exit only settles the observed group');
customer.groupMemberships.reverse();
assert.equal(applyGroupStatus(customer, 'left'), '状态未知', 'the aggregate must not depend on relationship order');
assert.equal(customer.status, '待跟进', 'group movement must preserve the manually maintained CRM status');
assert.equal(customer.vipNumber, 'VIP-1', 'group movement must preserve the CRM VIP label');
console.log('customer group membership: current relation, account handoff and CRM fields verified');
