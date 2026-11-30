using System.Text.Json;
using Microsoft.UI.Xaml.Controls;
using Zhike.Desktop.Services;

namespace Microsoft.UI.Xaml.Controls
{
    public sealed class WebView2
    {
        public FakeCoreWebView2 CoreWebView2 { get; set; } = new();
    }

    public sealed class FakeCoreWebView2
    {
        public string Source { get; set; } = "https://web.whatsapp.com/";
        public Func<string, Task<string>>? Execute { get; set; }
        public List<string> Scripts { get; } = [];

        public Task<string> ExecuteScriptAsync(string script)
        {
            Scripts.Add(script);
            return Execute?.Invoke(script) ?? Task.FromResult("null");
        }
    }
}

namespace Zhike.Desktop.Services
{
    public static class S5QaRuntime
    {
        public static bool CustomerWorkspaceEnabled { get; set; } = true;
        public static bool LiveWhatsAppAllowed { get; set; } = true;
    }

    public static class WsAccountPurpose
    {
        public const string Ordinary = "ordinary";
        public const string Dedicated = "dedicated";
    }

    public sealed record BridgeResponse(bool Ok, string ErrorCode, JsonElement Payload)
    {
        public static BridgeResponse Failure(string requestId, string version, string errorCode, string message)
            => new(false, errorCode, JsonSerializer.SerializeToElement(new { requestId, version, message }));
        public static BridgeResponse Success(string requestId, string version, JsonElement payload)
            => new(true, string.Empty, payload);
    }

    public static class DesktopBridgeService { public const string CurrentVersion = "test"; }

    public sealed class WsWebViewSession(string accountId, long generation, WebView2 view, string purpose)
    {
        public string AccountId { get; } = accountId;
        public long Generation { get; } = generation;
        public WebView2 View { get; } = view;
        public string Purpose { get; } = purpose;
    }

    public sealed class FakeWsService
    {
        public Dictionary<string, WsWebViewSession> Sessions { get; } = new(StringComparer.Ordinal);
        public bool TryGetSession(string accountId, out WsWebViewSession? session) => Sessions.TryGetValue(accountId, out session);
    }

    public sealed class FakeWsSessions(FakeWsService service)
    {
        public bool IsCurrent(string accountId, long generation, WebView2 view)
            => service.TryGetSession(accountId, out var session) && session is not null
                && session.Generation == generation && ReferenceEquals(session.View, view);
    }

    public sealed record WsMessageEnvelopeDto;
    public sealed record WsCheckpointDto;
    public sealed record WsGroupMembershipEventDto;

    public sealed record WsIngestBatchRequestDto(
        string Protocol, string ConnectorId, string AccountId, DateTimeOffset CapturedAt, string Scope,
        IReadOnlyList<WsMessageEnvelopeDto> Messages, IReadOnlyList<WsCheckpointDto> Checkpoints,
        IReadOnlyList<WsGroupMembershipEventDto>? GroupEvents = null, string? ModulePurpose = null,
        string? Kind = null, string? ConversationKey = null, string? SessionId = null, long AuthorityEpoch = 0,
        string? ScanId = null, long ScanOrdinal = 0, string? PacketId = null, int ChunkIndex = 0,
        int ChunkCount = 1, bool Final = true, string? ProfileId = null, string? TargetId = null, long TargetGrantEpoch = 0);

    public sealed record WsCaptureScopeDto(string AccountId, string ModulePurpose, string Kind, string ConversationKey,
        string SessionId, string? ProfileId = null, string? TargetId = null, long TargetGrantEpoch = 0);
    public sealed record WsCaptureAuthorityDto(string AccountId, string ModulePurpose, string Kind, string ConversationKey,
        string SessionId, long AuthorityEpoch, string? ProfileId = null, string? TargetId = null, long TargetGrantEpoch = 0);
    public sealed record WsCaptureReceiptDto(string AccountId, string ModulePurpose, string Kind, string ConversationKey,
        string SessionId, long AuthorityEpoch, string ScanId, long ScanOrdinal, string PacketId, int ChunkIndex,
        int Watermark, bool Complete, int Accepted, int Deduplicated, IReadOnlyList<string> AcknowledgedEventIds, bool Historical = false);
}

namespace Zhike.Desktop
{
    public static class App
    {
        public static FakeWsService WsService { get; set; } = new();
        public static FakeWsSessions WsSessions { get; set; } = new(WsService);
    }
}

namespace Zhike.Desktop.Views
{
    public sealed partial class LegacyUiHostPage
    {
        private sealed class WsNavigationLifecycle { public ulong ReadyNavigationId { get; set; } = 1; }
        private sealed class WsCaptureProducer(long generation, long epoch)
        {
            public string SessionId { get; } = Guid.NewGuid().ToString("N");
            public long Generation { get; } = generation;
            public long Epoch { get; } = epoch;
            public Dictionary<WsCaptureScopeDto, WsCaptureAuthorityDto> Authorities { get; } = [];
        }

        private readonly Dictionary<string, string> _wsAccountPurposes = new(StringComparer.Ordinal);
        private readonly Dictionary<WebView2, WsCaptureProducer> _wsCaptureProducers = [];
        private readonly Dictionary<WebView2, WsNavigationLifecycle> _wsNavigation = [];
        private readonly WebView2 _webView = new() { CoreWebView2 = new() { Source = "https://workbench.test/ws-workbench" } };
        private WebView2 _wsView;
        private string _wsPresentationAccountId;
        private long _shellDocumentGeneration = 1;
        private long _routeGeneration = 1;
        private long _wsGeneration = 1;
        private bool IsWsChatPresented { get; set; } = true;

        public LegacyUiHostPage(string accountId = "account-a")
        {
            S5QaRuntime.CustomerWorkspaceEnabled = true;
            S5QaRuntime.LiveWhatsAppAllowed = true;
            View = new WebView2();
            _wsView = View;
            _wsPresentationAccountId = accountId;
            Session = new WsWebViewSession(accountId, 1, View, WsAccountPurpose.Ordinary);
            App.WsService = new FakeWsService();
            App.WsService.Sessions[accountId] = Session;
            App.WsSessions = new FakeWsSessions(App.WsService);
            _wsAccountPurposes[accountId] = WsAccountPurpose.Ordinary;
            _wsNavigation[View] = new WsNavigationLifecycle();
            _wsCaptureProducers[View] = new WsCaptureProducer(1, 0);
            ReadResult = JsonSerializer.SerializeToElement(new
            {
                supported = true,
                messages = new[] { new { externalMessageId = "message-a", direction = "incoming", directionSource = "class-message-in", body = "synthetic message", bodyAttribution = "direct-author", timestampText = "10:00" } },
            });
            View.CoreWebView2.Execute = script => Task.FromResult(script.Contains(".dispose()", StringComparison.Ordinal) ? "null" : ReadResult.GetRawText());
        }

        public WebView2 View { get; }
        public WsWebViewSession Session { get; }
        public FakeCoreWebView2 Core => View.CoreWebView2;
        public JsonElement ReadResult { get; set; }
        public Func<Task>? PurposeAwait { get; set; }
        public Func<Task>? RevokeAwait { get; set; }
        public Func<Task>? QueueAwait { get; set; }
        public Func<Task>? PendingScopeAwait { get; set; }
        public bool HasPendingScope { get; set; }
        public string ConfirmedPurpose { get; set; } = WsAccountPurpose.Ordinary;
        public bool ImmediateAck { get; set; }
        public int ImmediateAckAccepted { get; set; } = 1;
        public List<WsIngestBatchRequestDto> QueuedRequests { get; } = [];
        public List<JsonElement> QueuedPayloads { get; } = [];
        public List<WsCaptureScopeDto> RevokedScopes { get; } = [];
        public List<JsonElement> PublishedStatuses { get; } = [];
        public bool Active => _visibleIncrementalCapture is not null;
        public string? ActiveToken => _visibleIncrementalCapture?.Token;
        public string? ActiveSessionId => _visibleIncrementalCapture?.Producer.SessionId;
        public string PendingPacketId => _visibleIncrementalCapture?.State.PendingPacketId ?? string.Empty;
        public int Accepted => _visibleIncrementalStates.GetValueOrDefault(Session.AccountId)?.Accepted ?? 0;
        internal WsVisibleIncrementalCaptureState? ActiveState => _visibleIncrementalCapture?.State;
        public IReadOnlyCollection<WsCaptureScopeDto> AuthorityScopes => _wsCaptureProducers[View].Authorities.Keys;

        public Task<BridgeResponse> RunAction(string accountId, string action, string peer = "123@s.whatsapp.net")
            => HandleVisibleIncrementalActionAsync(Guid.NewGuid().ToString("N"), JsonSerializer.SerializeToElement(new
            {
                accountId, action, expectedConversationKey = peer, modulePurpose = WsAccountPurpose.Ordinary, workspaceRoute = "ws-workbench",
            }), accountId, CancellationToken.None);
        public Task Tick() => TickVisibleIncrementalCaptureAsync(CancellationToken.None);
        public Task Stop(string reason, string? accountId = null) => StopVisibleIncrementalCaptureAsync(reason, accountId: accountId);
        public Task Ack(WsIngestBatchRequestDto request, WsCaptureReceiptDto receipt)
            => AcknowledgeVisibleIncrementalCaptureAsync(request, receipt, CancellationToken.None);
        public Task Reject(WsIngestBatchRequestDto? request) => RejectVisibleIncrementalPacketAsync(request);
        public Task<bool> ValidateQueued(WsIngestBatchRequestDto request)
            => ValidateVisibleIncrementalQueuedPacketAsync(request, CancellationToken.None);
        public JsonElement? ReceiptStatus(WsIngestBatchRequestDto request) => VisibleIncrementalReceiptStatusFor(request);
        public JsonElement Status(string accountId = "account-a") => VisibleIncrementalStatusFor(accountId);
        public void SetPresented(bool value) => IsWsChatPresented = value;
        public void AdvanceRoute() => ++_routeGeneration;
        public void AdvanceShell() => ++_shellDocumentGeneration;
        public void AdvanceView() => ++_wsGeneration;
        public void ChangeReadyDocument() => ++_wsNavigation[View].ReadyNavigationId;
        public void ReplaceProducer() => _wsCaptureProducers[View] = new WsCaptureProducer(Session.Generation, 0);
        public void SetPurpose(string purpose) => _wsAccountPurposes[Session.AccountId] = purpose;
        public void SetPresentationAccount(string accountId) => _wsPresentationAccountId = accountId;
        public Task<bool> Invalidate(string token, string? accountId = null, long? generation = null, WebView2? view = null)
            => HandleVisibleIncrementalInvalidationAsync(accountId ?? Session.AccountId, generation ?? Session.Generation, view ?? View,
                JsonSerializer.Serialize(new { type = "zhike.ws.visible-incremental-invalidated", accountId = accountId ?? Session.AccountId, token }));

        public WsCaptureScopeDto AddAuthority(string kind, string peer, string? accountId = null)
        {
            var producer = _wsCaptureProducers[View];
            var scope = new WsCaptureScopeDto(accountId ?? Session.AccountId, WsAccountPurpose.Ordinary, kind, peer, producer.SessionId);
            producer.Authorities[scope] = new WsCaptureAuthorityDto(scope.AccountId, scope.ModulePurpose, scope.Kind,
                scope.ConversationKey, scope.SessionId, 1);
            return scope;
        }

        public static WsCaptureReceiptDto Receipt(WsIngestBatchRequestDto request, int accepted = 1, bool complete = true)
            => new(request.AccountId, request.ModulePurpose!, request.Kind!, request.ConversationKey!, request.SessionId!,
                request.AuthorityEpoch, request.ScanId!, request.ScanOrdinal, request.PacketId!, request.ChunkIndex,
                1, complete, accepted, 0, []);
        public static WsCaptureReceiptDto ReceiptFor(WsIngestBatchRequestDto request, bool complete = true, int accepted = 1)
            => Receipt(request, accepted, complete);

        private async Task<bool> HasPendingWsCaptureScopeAsync(WsCaptureScopeDto scope, CancellationToken cancellationToken)
        {
            if (PendingScopeAwait is { } hook) await hook();
            return HasPendingScope;
        }

        private async Task<string> ConfirmWsAccountPurposeAsync(string accountId, CancellationToken cancellationToken)
        {
            if (PurposeAwait is { } hook) await hook();
            return ConfirmedPurpose;
        }
        private async Task RevokeWsCaptureAuthoritiesAsync(IReadOnlyList<KeyValuePair<WsCaptureScopeDto, WsCaptureAuthorityDto>> scopes)
        {
            RevokedScopes.AddRange(scopes.Select(pair => pair.Key));
            if (RevokeAwait is { } hook) await hook();
        }
        private async Task<BridgeResponse> QueueVisibleWsCaptureAsync(string requestId, string accountId, string key, JsonElement payload,
            WsCaptureProducer producer, Func<bool> ownsSource, CancellationToken cancellationToken,
            Action<string>? reservePending = null, Action? queued = null)
        {
            if (!ownsSource()) return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_CONTEXT_CHANGED", "synthetic source changed");
            var scope = AddAuthority("direct-visible", key, accountId);
            var request = new WsIngestBatchRequestDto("test", "desktop-webview2", accountId, DateTimeOffset.UtcNow,
                "visible-authorized-content", [], [], ModulePurpose: WsAccountPurpose.Ordinary, Kind: "direct-visible",
                ConversationKey: key, SessionId: producer.SessionId, AuthorityEpoch: 1, ScanId: Guid.NewGuid().ToString("N"),
                PacketId: Guid.NewGuid().ToString("N"));
            reservePending?.Invoke(request.PacketId!);
            if (QueueAwait is { } hook) await hook();
            QueuedRequests.Add(request);
            QueuedPayloads.Add(payload.Clone());
            queued?.Invoke();
            if (ImmediateAck) await Ack(request, Receipt(request, ImmediateAckAccepted));
            return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, JsonSerializer.SerializeToElement(new { queued = true }));
        }

        private void PublishWsStatus(JsonElement value) => PublishedStatuses.Add(value.Clone());
        private static bool IsWorkbenchDocument(string? source) => source == "https://workbench.test/ws-workbench";
        private static bool IsAllowedWsPopupNavigation(string source)
            => Uri.TryCreate(source, UriKind.Absolute, out var uri) && uri.Scheme == "https" && uri.Host == "web.whatsapp.com";
        private static bool IsVisibleDirectJid(string value)
            => value.EndsWith("@s.whatsapp.net", StringComparison.Ordinal) && value.Split('@')[0].All(char.IsDigit)
                && value.Split('@')[0].Length > 0;
        private static bool SameVisibleDirectJid(string left, string right)
            => left.Replace("@c.us", "@s.whatsapp.net", StringComparison.Ordinal).Equals(right.Replace("@c.us", "@s.whatsapp.net", StringComparison.Ordinal), StringComparison.OrdinalIgnoreCase);
        private static string BuildWsVisibleCaptureScript(string accountId) => "function syntheticVisibleReader(){}";
        private static JsonElement ParseWebViewJsonResult(string raw)
        {
            using var parsed = JsonDocument.Parse(raw);
            if (parsed.RootElement.ValueKind != JsonValueKind.String) return parsed.RootElement.Clone();
            using var nested = JsonDocument.Parse(parsed.RootElement.GetString()!);
            return nested.RootElement.Clone();
        }
        private static string RawStringValue(JsonElement value, string property)
            => value.ValueKind == JsonValueKind.Object && value.TryGetProperty(property, out var child) && child.ValueKind == JsonValueKind.String ? child.GetString() ?? string.Empty : string.Empty;
        private static string StringValue(JsonElement value, string property) => RawStringValue(value, property).Trim();
        private static bool GetBool(JsonElement value, string property)
            => value.ValueKind == JsonValueKind.Object && value.TryGetProperty(property, out var child) && child.ValueKind == JsonValueKind.True;
    }
}
