'use strict';
// Compile the actual production native handlers with inert session/API/Core
// adapters. No UI process, profile, WS, database or network is opened.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const repo = path.resolve(__dirname, '../..');
const source = fs.readFileSync(path.join(repo, 'desktop/src/Zhike.Desktop/Views/LegacyUiHostPage.xaml.cs'), 'utf8');
const runtime = fs.readFileSync(path.join(repo, 'desktop/src/Zhike.Desktop/Services/WsRuntimeService.cs'), 'utf8');
const profileService = fs.readFileSync(path.join(repo, 'desktop/src/Zhike.Desktop/Services/WsProfileInitializationService.cs'), 'utf8');
const profileErrors = profileService.match(/internal sealed class WsProfileInitializationException[^]*?\n\}/);
assert.ok(profileErrors, 'Run with the production profile status contract');
function declaration(name) {
  const matches = [...source.matchAll(new RegExp('^    private [^\\r\\n{};=]*\\b' + name + '\\(', 'gm'))];
  assert.equal(matches.length, 1, 'expected one method declaration for ' + name);
  return matches[0].index;
}
function take(first, next) {
  const start = declaration(first), end = declaration(next);
  assert.ok(start < end, first + ' must precede ' + next);
  return source.slice(start, end);
}
const extracted = take('HandleWsActionAsync', 'ConfigureGroupMonitorAsync')
  + take('ParseWebViewJsonResult', 'OnWsWebMessageReceived');
const out = path.join(repo, '.tools/stage55c-native-send'); fs.mkdirSync(out, { recursive: true });
assert.ok(fs.existsSync(path.join(repo, 'desktop/src/Zhike.Desktop/Services/WsSendOperationGuard.cs')),
  'the actual send eligibility guard is mandatory; an empty fallback cannot establish safety');
const host = `#nullable enable
using System.Text.Json;
namespace Zhike.Desktop.Services;
${runtime.slice(runtime.indexOf('public sealed record WsAccountOpenRequest'), runtime.indexOf('/// <summary>'))}
${profileErrors[0]}
public sealed class NativeSendHost {
  private readonly WsSendOperationGuard _wsSendGuard = new();
  private readonly SemaphoreSlim _wsAccountMutationGate = new(1, 1);
  private readonly Dictionary<string, string> _wsAccountPurposes = new() { ["a"] = WsAccountPurpose.Ordinary, ["b"] = WsAccountPurpose.Ordinary };
  private string _wsBoundsDocumentId = "";
  private long _lastWsBoundsSequence, _wsBoundsShellGeneration, _shellDocumentGeneration = 1, _routeGeneration = 1;
  private bool _collectorShown;
  // The send qualification host has no collection board or workbench WebView.
  private bool _collectorBoardPage => false;
  private long _collectorBoardRevision;
  private FakeView? _webView => null;
  private static bool IsWorkbenchDocument(string? source) => false;
  private Task LoadCollectorBoardAsync(long revision) => throw new InvalidOperationException("Unexpected collector board load");
  private Task<BridgeResponse> OpenBoardCollectorAsync(string requestId, string id, CancellationToken token) => throw new InvalidOperationException("Unexpected collector board open");
  private string _wsViewAccountId => App.WsService.SelectedAccountId(WsAccountPurpose.Ordinary);
  private FakeView? _wsView => App.WsService.Sessions.GetValueOrDefault(_wsViewAccountId)?.View;
  private ApiClient? _api = new();
  private bool _hostWindowRenderable = true;
  private bool IsWsChatPresented => App.WsRuntime.ForegroundAccountId == _wsViewAccountId && _hostWindowRenderable && !_collectorShown;
  public void HideForTest() { _hostWindowRenderable = false; _wsSendGuard.Invalidate(); }
  public void ShowCollectorForTest() => _collectorShown = true;
  public void SetGroupMonitorPurposeForTest() => _wsAccountPurposes["a"] = WsAccountPurpose.GroupMonitor;
  public Task<BridgeResponse> SendMedia(JsonElement payload, CancellationToken token) => SendWsMediaAsync("test", "a", payload, token);
  public Task<BridgeResponse> SendText(JsonElement payload, CancellationToken token) => SendWsTextAsync("test", "a", payload, token);
  public Task<BridgeResponse> Action(string action, string accountId) => HandleWsActionAsync("test", JsonSerializer.SerializeToElement(new {action,accountId}), accountId, CancellationToken.None);
  public Task<BridgeResponse> OpenWithPresentation(string accountId, long sequence, string observedAccountId) => HandleWsActionAsync("test",
    JsonSerializer.SerializeToElement(new {
      action = "open", accountId, modulePurpose = "ordinary", workspaceRoute = "ws-workbench",
      presentation = new { type = "zhike.ws.bounds", route = "ws-workbench", routeActive = true,
        workspacePage = "chat", accountId = observedAccountId, documentId = "synthetic-document", sequence },
    }), accountId, CancellationToken.None);
  public async Task<BridgeResponse> OpenAcrossRouteChange()
  {
    await _wsAccountMutationGate.WaitAsync();
    var opening = OpenWithPresentation("b", 1, "b");
    Interlocked.Increment(ref _routeGeneration);
    _wsAccountMutationGate.Release();
    return await opening;
  }
  public Task<BridgeResponse> SendThroughBridge(string action) => HandleWsActionAsync("test",
    JsonSerializer.SerializeToElement(new { action, accountId = "a", confirmed = true, text = "synthetic", mediaId = "synthetic-media", conversationKey = "synthetic-target", recipients = new[] { new { conversationKey = "synthetic-target" } } }),
    "a", CancellationToken.None);
  private static string StringValue(JsonElement element,string name) => element.TryGetProperty(name,out var value) && value.ValueKind==JsonValueKind.String ? value.GetString() ?? "" : "";
  private static bool GetBool(JsonElement element,string name) => element.TryGetProperty(name,out var value) && value.ValueKind==JsonValueKind.True;
  private static long GetLong(JsonElement element,string name) => element.TryGetProperty(name,out var value) && value.TryGetInt64(out var number) ? number : 0;
  private bool ApplyTrustedWsRouteVisibility(JsonElement payload) {
    _wsBoundsDocumentId = StringValue(payload, "documentId");
    _lastWsBoundsSequence = GetLong(payload, "sequence");
    _wsBoundsShellGeneration = _shellDocumentGeneration;
    return true;
  }
  private void ApplyWsBounds(JsonElement payload) {}
  private Task OpenWsOverlayAsync(WsOpenScope scope,bool reload=false,CancellationToken cancellationToken=default) { App.WsService.ActiveAccountId=scope.Request.AccountId; App.WsRuntime.ForegroundAccountId=_wsViewAccountId; return Task.CompletedTask; }
  private Task ResizeWsOverlayFromDomAsync(CancellationToken cancellationToken = default) => Task.CompletedTask;
  private void HideWsOverlay() {}
  private Task<bool> CloseWsOverlayAsync(string id,CancellationToken token) { App.WsService.ActiveAccountId=""; App.WsRuntime.ForegroundAccountId=""; return Task.FromResult(true); }
  private Task SetWsStatusAsync(string id,string status,CancellationToken token) => Task.CompletedTask;
  private Task<BridgeResponse> WsStatusResponseAsync(string requestId,string id,CancellationToken token) => Task.FromResult(BridgeResponse.Success(requestId,"test"));
  private Task<BridgeResponse> ProbeExistingCollectorStatusAsync(string requestId,string id,CancellationToken token) => WsStatusResponseAsync(requestId,id,token);
  private Task<string> ConfirmWsAccountPurposeAsync(string id,CancellationToken token) => Task.FromResult(_wsAccountPurposes.GetValueOrDefault(id, ""));
  private JsonElement CollectionCapabilityFor(string id) => JsonSerializer.SerializeToElement(new WsCollectionCapability(_wsAccountPurposes.GetValueOrDefault(id, "")));
  private Task<BridgeResponse> HandleCollectorActionAsync(string requestId,string id,string action,WsOpenScope? openScope,string loginRequestId,CancellationToken token) => WsStatusResponseAsync(requestId,id,token);
  private Task<BridgeResponse> ConfigureGroupMonitorAsync(string requestId,string id,JsonElement payload,CancellationToken token) => WsStatusResponseAsync(requestId,id,token);
  private Task<BridgeResponse> SetGroupMonitorStateAsync(string requestId,string id,string action,CancellationToken token) => WsStatusResponseAsync(requestId,id,token);
  private Task<BridgeResponse> ExecuteWsCaptureAsync(string requestId,string id,string action,CancellationToken token,string? expectedConversationKey = null) => WsStatusResponseAsync(requestId,id,token);
  private Task<BridgeResponse> ExecuteCollectorCommandAsync(string requestId, string accountId, string script, CancellationToken cancellationToken,
      bool explicitGroupDiscovery = false, bool groupFilterDiscovery = false, bool verifyGroupIdentities = false, string? automaticGeneration = null)
      => Task.FromResult(BridgeResponse.Failure(requestId, "test", "COLLECTOR_UNAVAILABLE", "Group discovery is unavailable in the native send fixture."));
${extracted}
}
`;
const actual = path.join(out, 'ActualNativeSendHost.cs'); fs.writeFileSync(actual, host);
const dotnet = process.env.ZHIKE_TEST_DOTNET || path.join(repo, '.tools/dotnet10/dotnet.exe');
const project = path.join(__dirname, 'NativeSendSafetyRuntime/NativeSendSafetyRuntime.csproj');
const build = spawnSync(dotnet, ['build', project, '-c', 'Release', '--nologo', '-v:q', '-p:ActualNativeSendHost=' + actual], { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 120000 });
assert.ifError(build.error); assert.equal(build.status, 0, build.stdout + build.stderr);
const run = spawnSync(dotnet, [path.join(__dirname, 'NativeSendSafetyRuntime/bin/Release/net10.0/NativeSendSafetyRuntime.dll')], { cwd: repo, encoding: 'utf8', windowsHide: true, timeout: 30000 });
const output = (build.stdout + build.stderr + run.stdout + run.stderr).trim();
fs.writeFileSync(path.join(out, process.argv.includes('--baseline') ? 'baseline.log' : 'final.log'), output + '\n');
process.stdout.write(output + '\n');
assert.ifError(run.error); assert.equal(run.status, 0, 'actual native send safety runtime failed');
