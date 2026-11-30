'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { renderWsWorkbenchFixture } = require('./helpers/ws-workbench-render-fixture.cjs');
const root = path.resolve(__dirname, '..');
const ws = fs.readFileSync(path.join(root, 'resources/app/modules/ws-workbench.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'resources/app/modules/ws-workbench.css'), 'utf8');
const app = fs.readFileSync(path.join(root, 'resources/app/app.js'), 'utf8');
for (const marker of [
  'groupMonitor:', 'loadGroupMonitor', 'fixed-group-seat',
  '/api/ws/group-monitors/profiles', 'targets/scan',
  'group-monitor-toggle', 'group-monitor-discover', 'group-monitor',
  'group-monitor-resolve', 'group-monitor-add-target',
  'group-monitor-add-selected', 'groupMonitorDiscoveredGroups', 'discoveredGroupConversations',
  'wsGroupMonitorPicker', 'wsGroupMonitorJid', 'wsGroupMonitorName', 'wsGroupMonitorCard',
]) assert.match(ws, new RegExp(marker.replace(/[.*+?^${}()|[\\]\\]/g, '\\\\$&')), `WS group-monitor UI missing ${marker}`);
assert.match(ws, /events\?status=/);
assert.match(ws, /data-ws-action="group-monitor-toggle"/);
assert.match(ws, /data-ws-action="group-monitor-resolve"/);
assert.match(ws, /async function addGroupMonitorTarget/);
assert.match(ws, /isGroupMonitorAccount\(context\.accountId\) \|\| !canDiscoverMonitorGroups\(context\.accountId\)/);
assert.match(ws, /从当前 WS 群组/);
assert.match(ws, /只监测明确添加的 WS 群组/);
assert.match(ws, /自动登记/);
assert.match(ws, /白名单号码不会自动建档或变更进退群状态/);
assert.match(ws, /collectionRefreshTimer\s*=\s*setInterval\([\s\S]*?loadGroupMonitor\(\{\s*background:\s*true/,
  'group monitor must poll from the shared background runtime');
assert.match(ws, /async function loadGroupMonitor[\s\S]*?const background = options\.background === true[\s\S]*?finally \{[\s\S]*?monitor\.loading = false;[\s\S]*?updateGroupMonitorDom\(\);[\s\S]*?if \(!background && !options\.silent\) render\(\)/,
  'background monitor refresh must update a stable local DOM anchor without rendering the WS shell');
assert.match(ws, /if \(background\) await getHost\(\)\?\.refreshState\?\.\(\)/,
  'background group events must refresh the shared customer state');
assert.match(app, /groupMemberships/);
assert.match(app, /群组关系/);
assert.match(css, /ws-group-monitor/);

const eventLabels = [
  ['observed', '首次发现成员'],
  ['joined', '进群'],
  ['left', '退群'],
  ['removed', '被移除'],
  ['other', '未知事件'],
];
const monitorPage = renderWsWorkbenchFixture({
  view: 'group-monitor',
  activeAccountId: 'monitor',
  accounts: [{ id: 'monitor', purpose: 'group-monitor' }],
  groupMonitor: {
    profile: { enabled: true, targets: [] },
    events: eventLabels.map(([eventType]) => ({ id: eventType, eventType, data: { groupName: eventType } })),
  },
});
assert.match(monitorPage, /最近群成员事件/);
assert.match(monitorPage, /已配置 0 个监测目标 · 当前可调度 0 个/);
assert.match(monitorPage, /data-ws-action="group-monitor-discover"/);
for (const [eventType, label] of eventLabels) assert.ok(monitorPage.includes(`<strong>${label} · ${eventType}</strong>`), `missing rendered label for ${eventType}`);

const reviewVariants = renderWsWorkbenchFixture({
  view: 'group-monitor', activeAccountId: 'monitor', accounts: [{ id: 'monitor', purpose: 'group-monitor' }],
  groupMonitor: { profile: { enabled: true, targets: [] }, events: [
    { id: 'qa-observation', eventType: 'observed', status: 'pending', confidence: 0.78, data: { qaOnly: true, groupName: '合成验收群' } },
    { id: 'qa-legacy', eventType: 'joined', status: 'review', crmWriteAllowed: false, data: { groupName: '合成旧群' } },
    { id: 'operator-review', eventType: 'joined', status: 'pending', crmWriteAllowed: true, data: { groupName: '合成人工审核群' } },
  ] },
});
const eventCard = id => reviewVariants.match(new RegExp(`data-event-id="${id}">([\\s\\S]*?)</article>`))?.[1] || '';
for (const id of ['qa-observation', 'qa-legacy']) {
  const event = eventCard(id);
  assert.match(event, /验收观测.*此事件仅供 S5 验收核对。/);
  assert.match(event, /data-ws-action="group-monitor-ignore"/);
  assert.doesNotMatch(event, /data-group-monitor-customer|group-monitor-resolve|待关联客户|待人工确认/);
}
assert.match(eventCard('qa-observation'), /首次发现成员 · 合成验收群.*置信度 78%/);
assert.match(eventCard('operator-review'), /待关联客户.*data-group-monitor-customer=.*group-monitor-resolve.*group-monitor-ignore/);

const directory = catalogLoadedAt => renderWsWorkbenchFixture({
  view: 'groups', activeAccountId: 'monitor', accounts: [{ id: 'monitor', purpose: 'group-monitor' }],
  groupMonitor: { catalogLoadedAt },
});
assert.match(directory(''), /本机目录待读取/);
assert.doesNotMatch(directory(''), /本机目录已读取|匹配 0 条|共 0 条|暂无已保存的群组/);
const emptyLocalDirectory = directory('2026-11-24T09:00:00.000Z');
assert.match(emptyLocalDirectory, /本机目录已读取/);
assert.match(emptyLocalDirectory, /本机暂无已保存的群组/);
assert.doesNotMatch(emptyLocalDirectory, /尚未刷新|登录 WS 后刷新/);

for (const { status, enabled, collectorState, label, running, target = true } of [
  { status: 'starting', enabled: true, collectorState: 'running', label: '已配置，等待调度确认', running: false },
  { status: 'running', enabled: true, collectorState: 'running', label: '监控中', running: true },
  { status: 'running', enabled: true, collectorState: 'running', label: '等待启用监测群组', running: false, target: false },
  { status: 'running', enabled: false, collectorState: 'running', label: '已暂停', running: false },
  { status: 'running', enabled: true, collectorState: 'not-started', label: '群组监测不可用', running: false },
]) {
  const html = renderWsWorkbenchFixture({
    view: 'group-monitor',
    activeAccountId: 'monitor',
    accounts: [{
      id: 'monitor', purpose: 'group-monitor',
      collectionCapability: {
        state: 'available', code: 'COLLECTION_INDEPENDENT_SESSION', provider: 'native-independent-session', protocolVersion: 1,
        backgroundCollection: true, groupMonitoring: true, automaticAi: false, foregroundFallback: false, collectorState,
        groupMonitor: { status: running ? 'running' : 'paused', configuredTargetCount:target ? 1 : 0,
          scheduledTargetCount:running ? 1 : 0, intervalSec:45, recoveryRequired:false },
      },
    }],
    groupMonitor: { profile: { enabled, status, targets: target ? [{ enabled: true, targetGrantEpoch: 1 }] : [] } },
  });
  const badge = html.match(/<span class="ws-group-monitor-status[^"]*"><i><\/i>[^<]+<\/span>/)?.[0];
  assert.ok(badge?.includes(`<i></i>${label}</span>`), `wrong badge for ${collectorState}/${status}/${enabled}`);
  assert.equal(badge.includes('status-running'), running, 'only a ready and enabled running profile looks active');
}
const coveragePage = (runtime, targets, collectorState = 'running') => renderWsWorkbenchFixture({
  view:'group-monitor', activeAccountId:'monitor', accounts:[{ id:'monitor', purpose:'group-monitor', collectionCapability:{
    state:'available', code:'COLLECTION_INDEPENDENT_SESSION', provider:'native-independent-session', protocolVersion:1,
    backgroundCollection:true, groupMonitoring:true, automaticAi:false, foregroundFallback:false, collectorState, groupMonitor:runtime,
  } }], groupMonitor:{ profile:{ accountId:'monitor', status:'running', enabled:true, lastHeartbeatAt:'2026-11-24T09:00:00.000Z', targets } },
});
const coverageTargets = Array.from({ length:100 }, (_, index) => ({ id:`target-${index}`, groupJid:`capacity-${index}@g.us`, enabled:true, targetGrantEpoch:7 }));
const resumed = coveragePage({ status:'running', configuredTargetCount:100, scheduledTargetCount:100, intervalSec:45, recoveryRequired:false,
  targets:coverageTargets.map(target => ({ targetId:target.id, targetGrantEpoch:7, coverage:'not-observed' })) }, coverageTargets);
assert.match(resumed, /已配置 100 个监测目标 · 当前可调度 100 个 · 上限 500 个/);
assert.match(resumed, /每轮至少约 75 分钟/);
assert.match(resumed, /任务占用或离线会更久/);
assert.match(resumed, /已纳入调度 · 尚未观察/);
const cold = coveragePage({ status:'recovery-required', configuredTargetCount:0, scheduledTargetCount:0, intervalSec:45, recoveryRequired:true }, coverageTargets, 'not-started');
assert.match(cold, /待重新启动监测/);
assert.match(cold, /已配置 100 个监测目标 · 当前可调度 0 个/);
assert.match(cold, /需重新打开专用页并启动监测/);
assert.match(cold, /已配置，尚未调度/);
assert.doesNotMatch(cold, /class="ws-group-monitor-status status-running"|已纳入调度|每轮至少约/);
assert.match(cold, /data-ws-action="group-monitor-toggle" data-enabled="false"/);
const liveCapability = { state: 'available', code: 'COLLECTION_INDEPENDENT_SESSION', provider: 'native-independent-session', protocolVersion: 1,
  backgroundCollection: true, groupMonitoring: true, automaticAi: false, foregroundFallback: false, collectorState: 'running',
  groupDiscoveryReady: true, groupDiscoveryGeneration: '1:1', groupIdentityVerification: true };
const liveGroup = (jid, name) => [jid, { groupJid: jid, groupName: name || jid, displayName: name || jid }];
const duplicateNames = renderWsWorkbenchFixture({
  view: 'group-monitor', activeAccountId: 'monitor', accounts: [{ id: 'monitor', purpose: 'group-monitor', collectionCapability: liveCapability }],
  groupCatalog: [{ groupJid: '12035550125@g.us', groupName: '合成同名群' }],
  groupMonitor: { accountId: 'monitor', liveGeneration: '1:1', liveGroups: new Map([
    liveGroup('12035550123@g.us', '合成同名群'), liveGroup('12035550124@g.us', '合成同名群'),
  ]) },
});
assert.doesNotMatch(duplicateNames, /value="12035550125@g.us"/);
assert.match(duplicateNames, /value="12035550123@g.us"\s*>合成同名群 · 12035550123@g.us<\/option>/);
assert.match(duplicateNames, /value="12035550124@g.us"\s*>合成同名群 · 12035550124@g.us<\/option>/);

const catalogWithName = (groupName, unverifiedGroupNames = [], { view = 'group-monitor', owner = 'monitor', groupIdentityFilter } = {}) => renderWsWorkbenchFixture({
  view, groupIdentityFilter, activeAccountId: 'monitor',
  accounts: [{ id: 'monitor', purpose: 'group-monitor', collectionCapability: liveCapability }],
  groupCatalog: [{ accountId: 'monitor', groupJid: '12035550123@g.us', groupName, identityStatus: 'verified' }],
  groupMonitor: { accountId: owner, liveGeneration: '1:1', liveGroups: new Map([liveGroup('12035550123@g.us', groupName)]), catalogLoadedAt: '2026-11-24T09:00:00.000Z', discovery: { state: 'complete', coverage: 'page-list-scanned', verifiedGroupCount: 1, unverifiedGroupNames, unverifiedGroupNamesTruncated: true } },
});
for (const groupName of ['', '12035550123@G.US']) {
  assert.match(catalogWithName(groupName), /可选 1 个群组，请在下方选择并添加。有群组仅显示已核实的群标识，群名尚未核实。/);
}
assert.doesNotMatch(catalogWithName('合成群名称'), /群名尚未核实/);
const observedName = '<img src=x onerror=alert(1)> 合成未核实群';
const monitorWithPreview = catalogWithName('合成群名称', [observedName]);
assert.equal((monitorWithPreview.match(/data-ws-action="group-monitor-discover"[^>]*>发现群组<\/button>/g) || []).length, 1);
assert.doesNotMatch(monitorWithPreview, /data-ws-action="discover-group-filter"/);
assert.match(monitorWithPreview, /此处最多显示 30 个群名/);
assert.match(monitorWithPreview, /暂时看到的群名[\s\S]*?群名仅供本次查看[\s\S]*?<li>&lt;img src=x onerror=alert\(1\)&gt; 合成未核实群<\/li>/);
assert.doesNotMatch(monitorWithPreview, /<img src=x onerror|<option[^>]*>[^<]*合成未核实群/);
assert.match(monitorWithPreview, /data-ws-workspace-view="groups" data-ws-group-directory-pending>前往群组管理核实/);

const pendingDirectory = catalogWithName('合成群名称', [observedName], { view: 'groups', groupIdentityFilter: 'unverified' });
assert.match(pendingDirectory, /aria-label="待核实群组"[\s\S]*?可能改变已读状态。[\s\S]*?data-ws-action="group-directory-verify"[^>]*>批量重新核实<\/button>/);
assert.match(pendingDirectory, /临时待核实群名[\s\S]*?此处最多显示 30 个名称[\s\S]*?<li>&lt;img src=x onerror=alert\(1\)&gt; 合成未核实群<\/li>/);
assert.doesNotMatch(pendingDirectory, /<img src=x onerror|<option[^>]*>[^<]*合成未核实群|data-ws-action="group-directory-enable"/);
const savedRows = pendingDirectory.match(/<tbody>([\s\S]*?)<\/tbody>/)?.[1];
assert.match(savedRows, /本机暂无已保存的待核实记录/);
assert.doesNotMatch(savedRows, /合成未核实群|data-ws-group-select=/);
const verifiedDirectory = catalogWithName('合成群名称', [observedName], { view: 'groups', groupIdentityFilter: 'verified' });
assert.doesNotMatch(verifiedDirectory, /临时待核实群名|合成未核实群/);
for (const view of ['group-monitor', 'groups']) {
  const foreignPreview = catalogWithName('合成群名称', [observedName], { view, owner: 'other-monitor', groupIdentityFilter: 'unverified' });
  assert.doesNotMatch(foreignPreview, /合成未核实群|<img src=x onerror/, `${view} must hide another account's temporary group names`);
}
const ordinary = renderWsWorkbenchFixture({ view: 'overview', groupMonitor: { discovery: { unverifiedGroupNames: [observedName] } } });
assert.doesNotMatch(ordinary, /读取 WhatsApp 群组列表|合成未核实群/);
console.log('ws-group-monitor-ui: pass');
