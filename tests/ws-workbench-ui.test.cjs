'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const repo = path.resolve(__dirname, '..');
const read = relative => fs.readFileSync(path.join(repo, relative), 'utf8');
const ui = read('resources/app/modules/ws-workbench.js');
const css = read('resources/app/modules/ws-workbench.css');
const host = read('desktop/src/Zhike.Desktop/Views/LegacyUiHostPage.xaml.cs');
for (const marker of ['accounts:', 'activeAccountId', 'create-account', 'switch-account', 'leftCollapsed', 'rightCollapsed', 'ResizeObserver', 'refreshCollectionSummary', 'analyzeStoredConversation', 'syncAnalysisToCrm']) assert.match(ui, new RegExp(marker.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
assert.match(ui, /async function createWsAccountRecord\(account\)/,
  'adding a WS account must have a dedicated resilient creation path');
assert.match(ui, /wsAccounts\(\{ action: 'create'/,
  'desktop bridge remains the preferred WS account creation path');
assert.match(ui, /api\('\/api\/ws\/accounts'/,
  'adding a WS account must fall back to the local account API when the bridge is unavailable');
assert.match(ui, /WS 账号创建超时/,
  'a hung desktop bridge must become an actionable account creation error');
assert.match(ui, /messageCollapsed: readPanelCollapsed\('messages'\)/,
  'local messages must keep a persisted collapsed state');
assert.match(ui, /localPanelsCollapsed: readPanelCollapsed\('local-panels'\)/,
  'the whole local import/transcript band must keep a persisted collapsed state');
assert.match(ui, /data-ws-action="toggle-messages"/,
  'local messages must expose a collapse control');
assert.match(ui, /data-ws-action="toggle-local-panels"/,
  'the WS toolbar must expose a master local-panel collapse control');
assert.match(ui, /id="wsMessagePanel" class="ws-message-panel/,
  'local messages must have an isolated collapsible panel');
assert.match(ui, /if \(action === 'toggle-messages'\)/,
  'local message collapse must use the existing WS action dispatcher');
assert.doesNotMatch(ui, /\bprompt\s*\(/);
assert.match(ui, /window\.__zhikeWsFollowups/);
assert.match(ui, /function requestAccountPipelineRefresh\(accountId/,
  'native events must route background collection and AI refresh by account');
assert.match(ui, /payloadAccountId !== String\(state\.activeAccountId/,
  'a background account status must not overwrite the visible account status');
assert.match(ui, /function loadAllConversationPages\(context/);
assert.match(ui, /conversations\?limit=1000/);
assert.match(ui, /nextCursor/);
assert.match(ui, /\/api\/ws\/crm-sync/);
assert.match(ui, /后台采集使用独立扫码会话/,
  'background collection must disclose its independent login requirement');
assert.match(ui, /COLLECTION_CAPABILITY_BLOCKED/);
assert.match(ui, /class="ws-login-summary"/);
assert.match(ui, /id="wsStatusDetail" class="ws-login-status" title=/);
assert.match(ui, /detail\.title = statusDetail/);
assert.match(ui, /ws-toolbar-open[^"\n]*" data-ws-action="open"/);
assert.match(ui, /ws-toolbar-collect[^"\n]*" data-ws-action="collect-all-read"/);
assert.match(ui, /item\.status === 'skipped_unread' \|\| item\.unread === true \|\| Number\(item\.unreadCount \|\| 0\) > 0/,
  'history queue must continue to identify unread conversations');
assert.match(ui, /const eligibility = await analysisEligibility\(conversation, context, coverage\);\s*if \(!eligibility\.eligible\) return/,
  'analysis checks authoritative eligibility for its requested coverage before reading private messages');
assert.match(ui, /当前桌面未提供独立采集会话；前台聊天和手动导入可用/,
  'missing native capability must preserve the explicit unavailable state');
assert.doesNotMatch(ui, /isConfiguredVipGroupIdentifier|configure-vip-groups|wsVipGroupAllowlist/,
  'legacy VIP group settings cannot enable runtime collection or analysis');
assert.match(ui, /importType\.type === 'group'/, 'manual transcript import rejects group transcripts');
assert.match(ui, /function renderMonitorWorkspace\(\)/, 'group monitoring has a dedicated view');
assert.match(ui, /class="ws-runtime-strip"/,
  'the workbench must expose the live background collection and AI pipeline state without opening a conversation');
for (const marker of ['后台采集不可用', '完整历史', '待分析', '跳过未读']) assert.match(ui, new RegExp(marker));
for (const action of ['open-home', 'open-tasks']) assert.match(ui, new RegExp(`data-ws-action="${action}"`),
  `WS runtime overview must provide the ${action} cross-workspace entry`);
assert.match(ui, /置信度较低.*等待人工确认/);
assert.match(ui, /冲突保留原值并记录证据/);
assert.match(ui, /core\.messageSentAt\?\.\(message\)/, 'message cards must use the authoritative WhatsApp sent time helper');
assert.match(ui, /发送时间未识别/, 'unknown collected timestamps must not be shown as today');
assert.match(ui, /采集于/, 'unknown sent time may expose observation time only as explanatory title text');
assert.match(ui, /WS_CUSTOMER_LINK_PENDING/, 'uncertain customer association is presented without writing analysis');
assert.doesNotMatch(ui, /低置信度或缺少分析编号，等待人工确认/);
assert.match(css, /left-collapsed/);
assert.match(css, /ws-sidebar-collapse/);
assert.match(css, /\.workspace-chat \.ws-login-toolbar\{[^}]*display:flex[^}]*min-height:54px[^}]*padding:4px 12px/,
  'foreground chat reserves the S1 54px command band around the unchanged 44px controls');
assert.match(css, /\.workspace-chat \.ws-login-summary\{display:none\}/,
  'foreground chat avoids duplicate account headings');
assert.match(css, /\.workspace-chat \.ws-toolbar-actions\{[^}]*flex-wrap:nowrap[^}]*overflow-x:auto/,
  'chat actions remain reachable through horizontal scrolling without adding rows');
assert.match(css, /\.ws-toolbar-open\{min-width:\d+px\}/);
assert.match(css, /\.ws-toolbar-collect\{min-width:\d+px\}/);
assert.match(css, /\.workspace-chat \.ws-toolbar-actions>\.btn\{[^}]*min-height:44px[^}]*height:44px[^}]*font-size:var\(--ds-font-body,14px\)/,
  'WS toolbar actions retain a stable readable height');
assert.match(css, /\.ws-capture-panel\.is-collapsed \.ws-capture-heading>div:first-child>span,[^}]*\{display:none\}/,
  'collapsed manual import must hide its descriptive line and keep only title/action chrome');
assert.match(css, /\.workspace-chat\.ws-local-tools-open \.ws-local-workspace \.btn\{[^}]*min-height:44px[^}]*font-size:var\(--ds-font-body,14px\)/,
  'explicit local tools override the old compact import control size');
assert.match(css, /\.ws-message-list\{[^}]*max-height:clamp\(88px,12vh,120px\)[^}]*overflow:auto/,
  'desktop local messages must remain independently scrollable without shrinking the WS browser');
assert.match(css, /\.ws-message-panel\.is-collapsed\{[^}]*max-height:30px[^}]*overflow:hidden/,
  'collapsed local messages must release vertical space for the WS browser');
assert.match(css, /\.workspace-chat \.ws-local-workspace\{display:none\}/,
  'foreground chat must give the official login/chat surface the local tools space by default');
assert.match(css, /\.workspace-chat\.ws-local-tools-open \.ws-local-workspace\{[^}]*display:flex[^}]*max-height:32%[^}]*overflow:auto!important/,
  'explicit local tools must remain reachable in a bounded scroll area');
assert.match(css, /@media \(max-width:900px\)[\s\S]*?\.ws-message-list\{max-height:min\(120px,22vh\);min-height:72px;overflow:auto/,
  '820px/mobile layout must keep the local message pane reachable through its own scroll area');
assert.match(css, /body\.ws-mode \.ws-runtime-strip\{[^}]*display:grid/,
  'the 6.0 WS cockpit must give its runtime overview a stable responsive layout');
assert.match(ui, /class="ws-cockpit-bar"/, 'WS reference layout needs a dedicated account and collector cockpit');
assert.match(ui, /内嵌 WhatsApp Web/, 'WS heading preserves the official foreground chat surface');
assert.match(ui, /后台采集使用独立扫码会话/, 'WS controls disclose separate collector authentication');
assert.match(ui, /title="登录资料由各自的 WebView2 会话保存，不复制账号认证数据"/, 'WS privacy disclosure describes actual profile persistence');
assert.match(ui, /class="ws-assist-tabs"/, 'WS reference layout needs the right-side assistant tab strip');
for (const label of ['AI 分析', '客户档案', '回复建议', '翻译设置']) assert.match(ui, new RegExp(`title="${label}"`), `WS assistant tab ${label} needs an accessible title`);
assert.match(ui, /class="ws-assist-drawer(?:\s|\")/, 'WS assistant content must be hosted in a floating drawer');
assert.match(ui, /class="ws-assist-drawer-body(?:\s|\")/, 'WS assistant drawer needs an isolated scroll body');
assert.match(ui, /class="ws-assist-launcher(?:\s|\")/, 'closed assistant drawer must leave a reachable launcher');
assert.match(ui, /data-ws-action="close-assist-drawer"/, 'assistant drawer needs an explicit close action');
assert.match(ui, /data-ws-action="assist-backdrop"/, 'assistant drawer needs a click-outside close target');
assert.match(ui, /data-assist-drawer-drag="true"/, 'assistant drawer header needs a stable drag surface');
assert.match(ui, /state\.mobilePanel = 'right'/, 'narrow windows must reveal the assistant drawer from the mobile tab');
assert.match(ui, /const targetTop = relativeTop - 8/, 'assistant tab jumps must account for the drawer body viewport');
assert.match(ui, /assistDrawerOpen:\s*readAssistDrawerState\('open'\)/, 'assistant drawer open state must persist locally');
assert.match(ui, /assistDrawerTab:\s*readAssistDrawerState\('tab'\)/, 'assistant drawer tab must persist locally');
assert.match(ui, /assistDrawerWidth:\s*readAssistDrawerState\('width'\)/, 'assistant drawer width must persist locally');
assert.match(ui, /data-assist-drawer-tab=/, 'assistant tabs must expose the active drawer tab');
assert.match(ui, /function clampAssistDrawerWidth\(value\)[\s\S]{0,200}Math\.min\(620/, 'assistant drawer width must have a 620px upper bound');
assert.match(ui, /focus-assist[\s\S]{0,500}assistDrawerOpen = true/, 'focus-assist must open the drawer without changing business context');
assert.doesNotMatch(ui, /focus-assist[\s\S]{0,700}ws\(\{ action: 'resize'/, 'assistant tab changes must not resize the native WS WebView');
assert.match(ui, /class="ws-flow-strip"/, 'WS reference layout needs a bottom collection flow strip');
assert.match(ui, /function patchWorkbenchCenter\(current, next, preservedBrowserHost\)[\s\S]{0,450}reconcileWorkbenchChildren\(current, next, new Set\(\['wsBrowserHost'\]\)\)/,
  'WS redraws must exclude the native browser host from child replacement to prevent visible WebView jitter');
assert.match(ui, /const currentHost = currentCenter\?\.querySelector\('#wsBrowserHost'\);[\s\S]{0,100}patchWorkbenchCenter\(currentCenter, nextCenter, currentHost\)/,
  'the incremental shell must pass through the current native host when patching the center panel');
assert.match(ui, /function mountWsWorkbenchShell\(target, markup\)/,
  'WS redraws must patch the shell in place instead of replacing the native host');
assert.doesNotMatch(ui, /preservedBrowserHost\?\.remove\?\.\(\)/,
  'WS redraws must not detach the native browser host');
assert.match(ui, /const preservedAssistPanel = previousModule === modulePurpose \? \$\('#wsAssistPanel'\) : null/,
  'WS redraws must keep the right assist scroll container node alive');
assert.match(ui, /patchWorkbenchAssist\(currentAssist, nextAssist\)/,
  'WS redraws must update assistant cards without replacing the scrolling element');
assert.match(ui, /function restoreWorkbenchScroll\(positions\)/,
  'WS redraws must have a synchronous scroll restoration helper');
assert.match(ui, /render\(\);\s*restoreWorkbenchScroll\(positions\);/,
  'WS scroll positions must be restored in the same task as the redraw');
assert.match(ui, /id="wsAiBackgroundError"/,
  'background AI errors must have a stable DOM anchor');
assert.match(ui, /function updateAiBackgroundErrorDom\(\)/,
  'background AI status must update in place without redrawing the WS shell');
assert.match(ui, /state\.aiBackgroundError = '后台 AI 分析待重试：[\s\S]{0,700}updateAiBackgroundErrorDom\(\);/,
  'AI retry errors must update the stable status node instead of rebuilding the WS shell');
assert.doesNotMatch(ui, /requestAnimationFrame\(\(\) => \{\s*for \(const position of positions\)/,
  'WS scroll restoration must not wait a frame after replacing the shell');
assert.match(ui, /Math\.abs\(bounds\.width - lastResizeGeometry\.width\) < 2/,
  'native resize must ignore sub-pixel scrollbar jitter');
assert.match(ui, /const isBackgroundTick = payload\?\.eventName === 'background-tick' \|\| payload\?\.background === true/,
  'background WS heartbeats must be identified as telemetry');
assert.match(ui, /const isTelemetryTick = payload\.eventName === 'background-tick' && !text\(payload\.detail\);[\s\S]{0,260}if \(isTelemetryTick && payload\.status === state\.wsStatus\) updateStatusDom\(\);/,
  'heartbeat telemetry must not replace the stable foreground status text');
assert.match(ui, /const isTelemetryTick = payload\?\.eventName === 'background-tick' && !text\(payload\?\.detail\);/,
  'account status handling must classify empty-detail background telemetry');
assert.match(ui, /!\(isTelemetryTick && payload\.status === state\.wsStatus\)\) setStatus\(/,
  'unchanged telemetry must not clear or rewrite the foreground status state');
assert.match(ui, /const status = workspaceConnectionLabel\(\) \|\| state\.wsStatus;\s*if \(badge\.textContent !== status\) badge\.textContent = status;/,
  'status DOM updates must be value guarded to avoid needless layout measurement');
assert.match(ui, /if \(\(capabilityChanged \|\| \(!isBackgroundTick && statusChanged\)\) && id === String\(state\.activeAccountId\) && state\.active && host\?\.state\?\.view === workspaceRoute\) render\(\{ skipNativeResize: true \}\)/,
  'unchanged background heartbeats must not rebuild the shell; collector state changes update controls without resizing native chat');
assert.match(ui, /async function refreshCollectionSummary\(options = \{\}\)/,
  'collection refreshes must distinguish background telemetry from explicit foreground refreshes');
assert.match(ui, /if \(\(!backgroundRefresh \|\| !state\.active\) && collectionRenderSignature\(\) !== beforeRenderSignature\) renderPreservingScroll\(\)/,
  'background collection refreshes must not rebuild the visible WS shell while the operator is chatting');
assert.match(ui, /if \(!backgroundRefresh \|\| !state\.active\) renderPreservingScroll\(\);\s*else updateStatusDom\(\);/,
  'background collection errors must not rebuild the visible WS shell while the operator is chatting');
assert.match(ui, /ws-center-panel \$\{state\.messageCollapsed \? 'messages-collapsed' : ''\}/,
  'center layout must expose the message collapsed state for responsive geometry');
assert.match(ui, /state\.localPanelsCollapsed \? 'local-panels-collapsed' : ''/,
  'center layout must expose the master local-panel collapsed state');
assert.match(css, /body\.ws-workspace-active \.ws-workbench-shell \.workspace-chat \.ws-browser-host\{[^}]*flex:1 1 0[^}]*min-height:0/,
  'the embedded WhatsApp surface must fill the remaining chat region without a competing fixed minimum');
assert.match(css, /\.ws-assist-panel\{[^}]*overflow-anchor:none/,
  'right assistant scrolling must disable browser scroll anchoring during AI card updates');
assert.match(css, /\.workspace-chat \.ws-center-panel\{[^}]*display:flex[^}]*flex-direction:column[^}]*min-height:0/,
  'the chat region must reserve its stable toolbar and release every remaining pixel to the native surface');
assert.match(css, /\.workspace-chat \.ws-layout\{[^}]*grid-template-columns:minmax\(0,1fr\) clamp\(340px,27vw,380px\)/,
  'foreground chat must have two regions: native WhatsApp and a readable CRM pane');
assert.match(css, /--ws-control-height:var\(--ds-control-height,44px\)/,
  'chat controls consume the shared accessible scale with an explicit 44px fallback');
assert.match(read('resources/app/modules/design-system.css'), /--ds-control-height:44px/,
  'the shared design-system control target must remain 44px across Windows display scales');
assert.match(css, /\.workspace-chat \.ws-runtime-strip\{display:none\}/,
  'periodic background status must not add competing rows to the foreground chat');
assert.match(css, /body\.ws-workspace-active #sidebar\{display:none!important\}/,
  'the original Zhike sidebar must be hidden only while the independent WS route is active');
assert.match(host, /discover-conversations/);
assert.match(host, /__zhikeWsDiscoverAll/);
assert.match(host, /capture-visible-messages/);
assert.match(host, /ValueKind\.String/);
assert.match(host, /JsonSerializer\.Deserialize<string>\(json\)/,
  'WebView2 JSON-string results must be unwrapped before WS capture payload parsing');
const { renderWsWorkbenchFixture } = require('./helpers/ws-workbench-render-fixture.cjs');
const liveBackgroundPill = { textContent: '', dataset: {} };
const liveForegroundBadge = { textContent: '', dataset: {} };
const liveState = { backgroundActive: true, wsStatus: '已连接', wsDetail: '', activeAccountId: 'default', accounts: [{ id: 'default' }] };
const liveStatusStart = ui.indexOf('  function wsBackgroundStatus('), liveStatusEnd = ui.indexOf('  function updateAiBackgroundErrorDom(', liveStatusStart);
assert.ok(liveStatusStart > 0 && liveStatusEnd > liveStatusStart);
const capabilityStart = ui.indexOf('  const accountPurpose ='), capabilityEnd = ui.indexOf('  function createGroupMonitorState(', capabilityStart);
assert.ok(capabilityStart > 0 && capabilityEnd > capabilityStart, 'status fixture uses the actual fail-closed capability implementation');
const labelStart = ui.indexOf('  function workspaceConnectionLabel('), labelEnd = ui.indexOf('  function renderWorkspaceConnectionNotice(', labelStart);
assert.ok(labelStart > 0 && labelEnd > labelStart);
const liveStatus = { state: liveState, GROUP_MONITOR_PURPOSE: 'group-monitor', S5_QA_OFFLINE_LABEL: '离线验收', ownsWorkspace: () => true, text: value => String(value ?? '').trim(), $: selector => ({ '.ws-chat-background-status': liveBackgroundPill, '#wsStatusBadge': liveForegroundBadge })[selector] || null };
vm.runInNewContext(ui.slice(capabilityStart, capabilityEnd) + ui.slice(labelStart, labelEnd) + ui.slice(liveStatusStart, liveStatusEnd) + '\nglobalThis.update=updateStatusDom;', liveStatus);
liveStatus.update(); assert.equal(liveBackgroundPill.textContent, '后台采集不可用');
assert.equal(liveBackgroundPill.dataset.tone, 'blocked');
assert.equal(liveState.wsStatus, '已连接', 'blocked collection does not rewrite a usable foreground connection');
liveState.wsStatus = '连接失败'; liveStatus.update();
assert.equal(liveBackgroundPill.textContent, '后台采集不可用'); assert.equal(liveBackgroundPill.dataset.tone, 'blocked');
liveState.backgroundActive = false; liveStatus.update();
assert.equal(liveBackgroundPill.textContent, '后台采集不可用'); assert.equal(liveBackgroundPill.dataset.tone, 'blocked');
liveState.wsStatus = '已连接'; liveState.networkStatus = 'offline'; liveStatus.update();
assert.equal(liveForegroundBadge.textContent, '网络已断开');
assert.equal(liveBackgroundPill.textContent, '网络已断开');
assert.equal(liveState.wsStatus, '已连接', 'Browser network status does not replace cached native telemetry');
liveState.s5QaOffline = true; liveStatus.update();
assert.equal(liveForegroundBadge.textContent, '离线验收');
assert.equal(liveBackgroundPill.textContent, '离线验收');
assert.equal(liveBackgroundPill.dataset.tone, 'idle');
for (const wsStatus of ['未连接', '等待登录', '已连接']) {
  const chat = renderWsWorkbenchFixture({ view: 'chat', wsStatus });
  assert.equal((chat.match(/id="wsBrowserHost"/g) || []).length, 1);
  assert.match(chat, /id="wsStatusBadge"/);
  assert.doesNotMatch(chat, /class="ws-chat-background-status"|data-ordinary-collector-windows|data-ws-mode="background"|class="ws-process-rail"/);
}
const collectionPage = renderWsWorkbenchFixture({ view: 'collection' });
assert.match(collectionPage, /id="wsWorkspacePageTitle">后台自动采集<\/h2>/);
assert.match(collectionPage, /data-ws-mode="background"/);
assert.match(collectionPage, /data-collector-panel="login" aria-pressed="true"/);
assert.doesNotMatch(collectionPage, /id="wsBrowserHost"|data-collection-fold="tasks"/);
const results = renderWsWorkbenchFixture({ view: 'collection', collectionPanel: 'results' });
assert.match(results, /data-collector-panel="results" aria-pressed="true"/);
assert.match(results, /data-collection-fold="tasks"/);
const fixtureTotals={messages:5,conversations:2,matchedCustomers:1,filledCustomers:0,filledFields:0};
function renderReports(names) {
  return renderWsWorkbenchFixture({view:'collection',collectionPanel:'results',allResults:{
    totals:fixtureTotals,accounts:names.map((name,i)=>({name,accountId:'account-'+i,report:{...fixtureTotals,entries:[]}}))
  }});
}
assert.match(renderReports(['助理甲']), /class="ws-workspace-scope">助理甲<\/span>/);
const multipleReports=renderReports(['助理甲','助理乙']);
assert.match(multipleReports, /class="ws-workspace-scope">全部采集账号<\/span>/);
assert.match(multipleReports, /助理甲 · 5 条消息/);
assert.match(multipleReports, /助理乙 · 5 条消息/);
assert.match(renderReports([]), /暂无已入库的普通 WS 私聊消息/);

assert.doesNotMatch(results, /data-ordinary-collector-windows|id="wsBrowserHost"/);
const accountOptions = [
  { id: 'ordinary-a', purpose: 'ordinary', displayName: '普通测试 A', lastKnownStatus: '已连接' },
  { id: 'ordinary-b', purpose: 'ordinary', displayName: '普通测试 B', lastKnownStatus: '已连接' },
  { id: 'backend-only', purpose: 'ordinary', displayName: '仅后台采集' },
  { id: 'dedicated', purpose: 'group-monitor', displayName: '专用测试' },
];
const unreadConversations = [
  { id: 'a1', accountId: 'ordinary-a', unreadCount: 3 },
  { id: 'a2', accountId: 'ordinary-a', unreadCount: 4 },
  { id: 'a3', accountId: 'ordinary-a', unreadCount: -1 },
  { id: 'b1', accountId: 'ordinary-b', unreadCount: 105 },
];
function frontAccount(accountId, conversations = unreadConversations) {
  const html = renderWsWorkbenchFixture({ view: 'chat', activeAccountId: accountId, accounts: accountOptions, conversations });
  return html.match(/<div class="ws-front-account"[^>]*>[\s\S]*?<\/div>/)?.[0] || '';
}
const accountA = frontAccount('ordinary-a');
assert.match(accountA, /data-account-id="ordinary-a" aria-pressed="true"/);
assert.match(accountA, /data-account-id="ordinary-b" aria-pressed="false"/);
assert.match(accountA, /data-unread-account="ordinary-a" aria-label="7 条已同步未读消息"[^>]*><b aria-hidden="true"\s*>7<\/b>/);
assert.doesNotMatch(accountA, /专用测试/);
assert.doesNotMatch(accountA, /data-account-id="backend-only"|data-unread-account="backend-only"/);
assert.match(frontAccount('ordinary-b'), /105 条已同步未读消息[\s\S]*>99\+<\/b>/);
assert.match(frontAccount('ordinary-a', []), /当前无已同步未读消息/);
console.log('ws-workbench-ui: accounts, collapsible panels, list capture and AI sync contracts pass');
