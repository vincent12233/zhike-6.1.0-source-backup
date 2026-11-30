'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const server = fs.readFileSync(path.join(root, 'resources/app/server.mjs'), 'utf8');
const workbench = fs.readFileSync(path.join(root, 'resources/app/modules/ws-workbench.js'), 'utf8');

// Group discovery populates a separate directory and doesn't bind all scanned groups.
assert.match(server, /groupConversations:\s*excludedRows\.filter\(wsIsExcludedGroup\)\.map\(wsConversationPayload\)/,
  'legacy group rows stay separate from active personal-workbench conversations');
assert.match(workbench, /function discoveryGroupRows[\s\S]*groupConversations/,
  'WS workbench must read groupConversations as a separate discovery stream');
const discover = workbench.match(/async function discoverMonitorGroups\([^\n]*\) \{([\s\S]*?)\n  \}/)?.[1] || '';
assert.match(discover, /!isGroupMonitorAccount\(context\.accountId\)/);
assert.match(discover, /wsBridge\('discover-group-filter', context,/);
assert.match(discover, /verify && \(\(!automaticVisit && !showingPendingGroupDirectory\(\)\) \|\| capability\.groupIdentityVerification !== true\)/);
assert.match(discover, /automaticVisit \? canAutomaticallyVerifyGroups\(/);
assert.match(discover, /automaticVisit \? \{ automatic: true, groupDiscoveryGeneration: generation \}/);
assert.match(discover, /verify \? await wsBridge\('verify-group-identities', context,/);
assert.doesNotMatch(discover, /'discover-conversations'/);
assert.match(discover, /if \(!verify\) rememberLiveGroupRows\(discovery, liveRows\)/);
assert.doesNotMatch(discover, /enqueueDiscoveredConversations|targets\/scan|vipGroup/,
  'discovery must not register customer collection jobs or bind groups by itself');
const candidates = workbench.match(/function groupMonitorDiscoveredGroups\(\) \{([\s\S]*?)\n  \}/)?.[1] || '';
assert.match(candidates, /monitor\.liveGroups\.values/);
assert.match(candidates, /monitor\.liveGeneration !== collectionCapability\(\)\.groupDiscoveryGeneration/);
assert.doesNotMatch(candidates, /vipGroup|configuredVipGroups|state\.(?:groupCatalog|conversations|discoveredGroupConversations)/,
  'saved records and ordinary workspace data cannot populate live monitoring choices');
assert.match(workbench, /async function addGroupMonitorTarget[\s\S]*?targets\/scan/,
  'monitor target creation follows explicit selection');

console.log('ws-group-discovery-contract: pass');
