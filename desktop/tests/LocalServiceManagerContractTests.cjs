'use strict';

const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');

const repo = path.resolve(__dirname, '..', '..');
const manager = fs.readFileSync(path.join(repo, 'desktop', 'src', 'Zhike.Desktop', 'Services', 'LocalServiceManager.cs'), 'utf8');
assert.match(manager, /class LocalServiceManager/);
assert.match(manager, /ZHIKE_DATA_DIR/);
assert.match(manager, /ZHIKE_PORT/);
assert.match(manager, /ZHIKE_API_TOKEN/);
assert.match(manager, /ZHIKE_PARENT_PID/);
assert.match(manager, /127\.0\.0\.1/);
assert.match(manager, /HealthAsync/);
assert.match(manager, /StopAsync/);
assert.match(manager, /WaitAsync/);

const app = fs.readFileSync(path.join(repo, 'desktop', 'src', 'Zhike.Desktop', 'App.xaml.cs'), 'utf8');
assert.match(app, /EnsureLocalServiceAsync/);
assert.match(app, /LocalServiceManager/);

assert.match(manager, /if \(_process is \{ HasExited: true \} child\)[\s\S]*?StartupFailure = new\("early-exit", exitCode\)/);
for (const reason of ['resource-missing', 'health-version', 'health-timeout', 'process-start', 'data-boundary', 'process-initialization']) {
  assert.ok(manager.includes(`new("${reason}")`), `Missing fixed native startup reason ${reason}`);
}
const host = fs.readFileSync(path.join(repo, 'desktop/src/Zhike.Desktop/Views/LegacyUiHostPage.xaml.cs'), 'utf8');
assert.match(host, /#if S5_QA_ISOLATED\s*if \(phase == "local-service" && App\.LocalService\?\.StartupFailure is \{ \} failure\)\s*status = status with \{ SidecarStartupReason = failure\.Reason, SidecarStartupExitCode = failure\.ChildExitCode \};/);
const smoke = fs.readFileSync(path.join(repo, 'scripts/verify-winui-s5-qa-installer.ps1'), 'utf8');
assert.match(smoke, /'lockBeforeLaunch'\] = Get-QaWorkspaceRecordPresence[\s\S]*?\$reason -cin @\('resource-missing'[\s\S]*?'sidecarStartupExitCode'\] = \[int\]\$code[\s\S]*?'lockAtFailure'\] = Get-QaWorkspaceRecordPresence/);
assert.match(smoke, /'qaSidecarExitCode'\] = \$sidecar\.ExitCode\s+\$startup\['lockAfterClose'\] = Get-QaWorkspaceRecordPresence[\s\S]*?'S5 first owned Sidecar close\./);

console.log('local service manager contract: guarded loopback sidecar, health wait, bounded stop and parent lifecycle are wired');
