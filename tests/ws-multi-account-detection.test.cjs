const fs = require('fs');
const path = require('path');
const root = path.resolve(__dirname, '..');
const coordinator = fs.readFileSync(path.join(root, 'desktop/src/Zhike.Desktop/Services/WsRuntimeCoordinator.cs'), 'utf8');
const host = fs.readFileSync(path.join(root, 'desktop/src/Zhike.Desktop/Views/LegacyUiHostPage.xaml.cs'), 'utf8');
const workbench = fs.readFileSync(path.join(root, 'resources/app/modules/ws-workbench.js'), 'utf8');
const runtime = fs.readFileSync(path.join(root, 'desktop/src/Zhike.Desktop/Services/WsRuntimeService.cs'), 'utf8');

if (!/account\.State\s+is\s+[\s\S]{0,180}WsAccountRuntimeState\.WaitingLogin/.test(coordinator)) {
  throw new Error('the coordinator must preserve WaitingLogin account state for explicit account selection');
}
if (!/if \(publishStatus && isCurrent\)[\s\S]{0,180}SetWsStatusAsync\(accountId,\s*status/.test(host)) {
  throw new Error('manual foreground account probes must still persist the detected status');
}
const statusHandler = workbench.slice(workbench.indexOf('window.zhikeDesktop?.onWsStatus?.'), workbench.indexOf("window.addEventListener('resize'"));
if (!/updateAccountStatus\(payload\)[\s\S]{0,700}updateAccountStatusDom\(payloadAccountId, payload\.status\)[\s\S]{0,160}payloadAccountId !== String\(state\.activeAccountId/.test(statusHandler)) {
  throw new Error('account status events must update the owning account rail before special handling of the selected account');
}
if (!statusHandler.includes('!state.accounts.some(account => String(account.id) === payloadAccountId)')) {
  throw new Error('an unrelated root or unknown account must not receive status updates');
}
const tick = runtime.slice(runtime.indexOf('    public async Task TickAsync('), runtime.indexOf('    public async Task ShutdownAsync('));
if (!/foreach \(var session in _pool\.Sessions\(\)\)[\s\S]*?if \(!enabled\.Contains\(session\.AccountId\)\) continue;[\s\S]*?session\.View\.Source is not null && session\.IsReady\)\s*tasks\.Add\(RunHeartbeatAsync\(session, false/.test(tick)
    || /LeaseNextBackgroundAccount\(|GetOrCreateAsync\(|ShowAccountAsync\(|SetForegroundAccount\(|\.Source\s*=/.test(tick)) {
  throw new Error('Foreground probing must remain and timer ticks must not create unopened account sessions');
}
if (!/rememberCollectionCapability\(payload, id\)/.test(workbench) || !/collectionCapability.*CollectionCapabilityFor|fields\["collectionCapability"\].*CollectionCapabilityFor/.test(host)) {
  throw new Error('account-scoped native status must disclose collection capability separately from login status');
}
console.log('ws-multi-account-detection: manual account status, per-account rail/capability and independent collector capability and no automatic account creation pass');
