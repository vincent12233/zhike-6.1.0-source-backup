'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const repo = path.resolve(__dirname, '../..');
// Cross-layer wire contract: the actual visible refresh button dispatches
// "reload"; it must reach the same explicit-boundary path as reconnect.
const frontend = fs.readFileSync(path.join(repo, 'resources/app/modules/ws-workbench.js'), 'utf8');
const native = fs.readFileSync(path.join(repo, 'desktop/src/Zhike.Desktop/Views/LegacyUiHostPage.xaml.cs'), 'utf8');
const refreshButton = frontend.match(/data-ws-action="([^"]+)"[^>]*>刷新页面<\/button>/);
assert.ok(refreshButton, 'Visible refresh command missing');
assert.equal(refreshButton[1], 'reload');
assert.match(frontend, /const FOREGROUND_PRESENTATION_ACTIONS = new Set\(\[[^\]\n]*'reload'[^\]\n]*'reconnect'[^\]\n]*\]\);/);
assert.match(frontend, /const connectionCommand = action === 'login' \? 'open' : action;[\s\S]{0,600}return connectionAction\(connectionCommand\);/);
assert.match(frontend, /async function connectionAction\(action\)[\s\S]{0,1400}await wsBridge\(action, context, null, \{ present: opensForeground \}\);/);
assert.match(native, /if \(action is "open" or "open-collector" or "reload" or "reconnect"\)\s*openScope = BeginWsOpenScope\(payload, accountId, purpose, expectedRoute\);/,
  'Refresh and reconnect must begin an account- and route-scoped request');
assert.match(native, /case "reload":\s*case "reconnect":\s*await OpenWsOverlayAsync\(openScope!, reload: true, cancellationToken: cancellationToken\);/,
  'Refresh and reconnect must use the scoped native reload path');
const openOverlay = native.match(/private async Task OpenWsOverlayAsync[\s\S]*?(?=\n    private async Task<bool> CloseWsOverlayAsync)/)?.[0] || '';
assert.match(openOverlay, /if \(!IsWsOpenCurrent\(scope\)\) throw new WsOpenContextChangedException\(\);[\s\S]*?await App\.WsService\.ShowAccountAsync\(accountId, cancellationToken, request\.Purpose, request,\s*\(\) => IsWsOpenCurrent\(scope\)\);/,
  'Native reload must acquire the current owned session using the scoped publication guard');
assert.match(openOverlay, /if \(reload\)\s*\{\s*if \(_wsNavigation\.TryGetValue\(acquired\.Session\.View, out var visibleNavigation\)\) visibleNavigation\.Request\("explicit-refresh-or-reconnect", explicitBoundary: true\);\s*if \(acquired\.Session\.View\.CoreWebView2 is not null\) acquired\.Session\.View\.CoreWebView2\.Reload\(\);/,
  'Refresh and reconnect must reset the recovery budget before reloading the owned WebView');
const result = spawnSync(path.join(repo, '.tools/dotnet10/dotnet.exe'), ['run', '--project', path.join(__dirname, 'NavigationLifecycleProbe/NavigationLifecycleProbe.csproj'), '-c', 'Release'], { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 120000 });
assert.ifError(result.error); assert.equal(result.status, 0, result.stdout + result.stderr);
const value = JSON.parse(result.stdout.trim().split(/\r?\n/).at(-1));
assert.equal(value.ok, true); assert.equal(value.legacyWrapperRetries, 1000); assert.equal(value.stableSurfaceRetries, 1);
for (const key of ['policyCancellationNeverRetries', 'explicitRefreshAndReconnect', 'cancelledAndDuplicateCompletions', 'staleRecoveryRejected', 'accountAndSurfaceIsolation']) assert.equal(value[key], true, key);
console.log(JSON.stringify(value));
