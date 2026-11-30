using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.UI.Xaml.Controls;
using Zhike.Desktop.Services;

namespace Zhike.Desktop.Views;

public sealed partial class LegacyUiHostPage
{
    private JsonElement? VisibleIncrementalReceiptStatusFor(WsIngestBatchRequestDto request)
    {
#if S5_QA_ISOLATED
        if (_visibleIncrementalCapture is { } capture && capture.LastCommittedPacketId == request.PacketId
            && capture.Session.AccountId == request.AccountId && capture.Producer.SessionId == request.SessionId
            && OwnsVisibleIncrementalCapture(capture)) return VisibleIncrementalStatusFor(request.AccountId);
#endif
        return null;
    }

    private JsonElement VisibleIncrementalStatusFor(string accountId)
    {
#if S5_QA_ISOLATED
        var supported = S5QaRuntime.CustomerWorkspaceEnabled && S5QaRuntime.LiveWhatsAppAllowed
            && _wsAccountPurposes.GetValueOrDefault(accountId) == WsAccountPurpose.Ordinary;
        var state = _visibleIncrementalStates.GetValueOrDefault(accountId);
        var capture = _visibleIncrementalCapture?.Session.AccountId == accountId ? _visibleIncrementalCapture : null;
        var metrics = capture is null ? _visibleIncrementalMetrics.GetValueOrDefault(accountId)
            : new VisibleIncrementalMetrics(capture.Accumulator.Count, capture.CommittedObservedCount, capture.Accumulator.CapacityReached);
        return JsonSerializer.SerializeToElement(new
        {
            supported, state = state?.State ?? "idle", conversationKey = state?.ConversationKey ?? string.Empty,
            reason = capture?.Accumulator.CapacityReached == true
                ? "已达本次采集上限，新正文不再读取；已观察范围保存后仍可分析。继续采集请先暂停并重新授权。"
                : state?.Reason ?? string.Empty, queued = state?.PendingPacketId.Length > 0,
            observedCount = metrics?.ObservedCount ?? 0, committedObservedCount = metrics?.CommittedObservedCount ?? 0,
            capacityReached = metrics?.CapacityReached ?? false, maxMessages = WsVisibleCaptureAccumulator.MaxMessages,
            maxMessageBytes = WsVisibleCaptureAccumulator.MaxMessageBytes, maxMessageCharacters = WsVisibleCaptureAccumulator.MaxMessageCharacters, historyComplete = false,
            accepted = state?.Accepted ?? 0, lastCommittedAt = state?.LastCommittedAt,
            revision = _visibleIncrementalRevisions.GetValueOrDefault(accountId), sessionId = _visibleIncrementalTokens.GetValueOrDefault(accountId, ""), coverage = "visible-authorized-content",
        });
#else
        return JsonSerializer.SerializeToElement(new { supported = false, state = "idle", conversationKey = "", reason = "仅客户档案验收可用。", queued = false, accepted = 0, revision = 0 });
#endif
    }

#if S5_QA_ISOLATED
    private sealed class VisibleIncrementalCapture(WsWebViewSession session, WsCaptureProducer producer,
        ulong document, long shell, long route, long viewGeneration)
    {
        public WsWebViewSession Session { get; } = session;
        public WsCaptureProducer Producer { get; } = producer;
        public ulong Document { get; } = document;
        public long Shell { get; } = shell;
        public long Route { get; } = route;
        public long ViewGeneration { get; } = viewGeneration;
        public string Token { get; } = Guid.NewGuid().ToString("N");
        public required WsVisibleIncrementalCaptureState State { get; init; }
        public bool Busy { get; set; }
        public string LastCommittedPacketId { get; set; } = string.Empty;
        public WsVisibleCaptureAccumulator Accumulator { get; } = new();
        public int PendingObservedCount { get; set; }
        public int CommittedObservedCount { get; set; }
    }

    private sealed record VisibleIncrementalMetrics(int ObservedCount, int CommittedObservedCount, bool CapacityReached);
    private readonly Dictionary<string, VisibleIncrementalMetrics> _visibleIncrementalMetrics = new(StringComparer.Ordinal);
    private VisibleIncrementalCapture? _visibleIncrementalCapture;
    private readonly Dictionary<string, WsVisibleIncrementalCaptureState> _visibleIncrementalStates = new(StringComparer.Ordinal);
    private readonly Dictionary<string, long> _visibleIncrementalRevisions = new(StringComparer.Ordinal);
    private readonly Dictionary<string, string> _visibleIncrementalTokens = new(StringComparer.Ordinal);
    private long _visibleIncrementalStartEpoch;
    private long _visibleIncrementalRevision;

    private void PublishVisibleIncrementalStatus(string accountId)
    {
        _visibleIncrementalRevisions[accountId] = ++_visibleIncrementalRevision;
        PublishWsStatus(JsonSerializer.SerializeToElement(new
        {
            accountId, background = false, eventName = "visible-incremental-capture",
            visibleIncrementalCapture = VisibleIncrementalStatusFor(accountId),
        }));
    }

    private bool OwnsVisibleIncrementalCapture(VisibleIncrementalCapture capture)
        => ReferenceEquals(_visibleIncrementalCapture, capture) && capture.State.State == "running"
            && S5QaRuntime.CustomerWorkspaceEnabled && S5QaRuntime.LiveWhatsAppAllowed && IsWsChatPresented
            && capture.Shell == Volatile.Read(ref _shellDocumentGeneration)
            && capture.Route == Volatile.Read(ref _routeGeneration)
            && capture.ViewGeneration == Volatile.Read(ref _wsGeneration)
            && IsWorkbenchDocument(_webView?.CoreWebView2?.Source)
            && _wsPresentationAccountId == capture.Session.AccountId && ReferenceEquals(_wsView, capture.Session.View)
            && App.WsSessions.IsCurrent(capture.Session.AccountId, capture.Session.Generation, capture.Session.View)
            && _wsAccountPurposes.GetValueOrDefault(capture.Session.AccountId) == WsAccountPurpose.Ordinary
            && _wsCaptureProducers.GetValueOrDefault(capture.Session.View) == capture.Producer
            && _wsNavigation.TryGetValue(capture.Session.View, out var navigation) && navigation.ReadyNavigationId == capture.Document
            && capture.Session.View.CoreWebView2 is { } core && IsAllowedWsPopupNavigation(core.Source)
            && Uri.TryCreate(core.Source, UriKind.Absolute, out var uri) && uri.IsDefaultPort && uri.UserInfo.Length == 0;

    private async Task<BridgeResponse> HandleVisibleIncrementalActionAsync(string requestId, JsonElement payload,
        string? requestAccountId, CancellationToken cancellationToken)
    {
        var accountId = StringValue(payload, "accountId");
        if (!S5QaRuntime.CustomerWorkspaceEnabled || !S5QaRuntime.LiveWhatsAppAllowed)
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "UNSUPPORTED", "持续私聊采集仅在客户档案验收工作区可用。");
        if (accountId.Length == 0 || (requestAccountId is { Length: > 0 } && requestAccountId != accountId)
            || StringValue(payload, "modulePurpose") != WsAccountPurpose.Ordinary || StringValue(payload, "workspaceRoute") != "ws-workbench"
            || !IsWorkbenchDocument(_webView?.CoreWebView2?.Source))
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_ACCOUNT_PURPOSE_BLOCKED", "请从普通 WS 当前账号发起授权。");
        BridgeResponse Status() => BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion,
            JsonSerializer.SerializeToElement(new { accountId, visibleIncrementalCapture = VisibleIncrementalStatusFor(accountId) }));
        if (StringValue(payload, "action") == "pause-visible-incremental")
        {
            // Invalidate a start still awaiting account verification even when
            // it has not published a watcher yet.
            await StopVisibleIncrementalCaptureAsync("已暂停，可重新授权当前已读私聊。", accountId: accountId);
            return Status();
        }
        var peer = RawStringValue(payload, "expectedConversationKey").ToLowerInvariant().Replace("@c.us", "@s.whatsapp.net", StringComparison.Ordinal);
        if (!IsVisibleDirectJid(peer))
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_DIRECT_CHAT_REQUIRED", "请先确认当前一对一会话标识。");
        // Claim this start before the first await. A pause arriving while the
        // previous scope is being revoked must permanently cancel this request.
        var epoch = ++_visibleIncrementalStartEpoch;
        await StopVisibleIncrementalCaptureAsync("采集授权已由新请求替换。", invalidateStarts: false);
        if (epoch != _visibleIncrementalStartEpoch)
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_CONTEXT_CHANGED", "授权已暂停，请重新发起。");
        var route = Volatile.Read(ref _routeGeneration);
        var shell = Volatile.Read(ref _shellDocumentGeneration);
        if (!App.WsService.TryGetSession(accountId, out var session) || session is null || session.Purpose != WsAccountPurpose.Ordinary
            || !_wsNavigation.TryGetValue(session.View, out var navigation) || navigation.ReadyNavigationId == 0)
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_CONTEXT_CHANGED", "当前私聊尚未就绪。");
        var document = navigation.ReadyNavigationId;
        var viewGeneration = Volatile.Read(ref _wsGeneration);
        var purpose = await ConfirmWsAccountPurposeAsync(accountId, cancellationToken);
        cancellationToken.ThrowIfCancellationRequested();
        if (epoch != _visibleIncrementalStartEpoch || purpose != WsAccountPurpose.Ordinary || route != Volatile.Read(ref _routeGeneration)
            || shell != Volatile.Read(ref _shellDocumentGeneration) || document != navigation.ReadyNavigationId
            || viewGeneration != Volatile.Read(ref _wsGeneration))
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_CONTEXT_CHANGED", "授权期间页面已改变或已暂停，请重新授权。");
        if (!_wsCaptureProducers.TryGetValue(session.View, out var producer))
            _wsCaptureProducers[session.View] = producer = new WsCaptureProducer(session.Generation, 0);
        var scope = new WsCaptureScopeDto(accountId, WsAccountPurpose.Ordinary, "direct-visible", peer, producer.SessionId);
        if (await HasPendingWsCaptureScopeAsync(scope, cancellationToken))
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_CAPTURE_BUSY", "此私聊还有手动采集等待回执，请稍后授权。");
        if (epoch != _visibleIncrementalStartEpoch || route != Volatile.Read(ref _routeGeneration)
            || shell != Volatile.Read(ref _shellDocumentGeneration) || document != navigation.ReadyNavigationId
            || viewGeneration != Volatile.Read(ref _wsGeneration))
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_CONTEXT_CHANGED", "授权已暂停或页面改变，请重新发起。");
        var state = new WsVisibleIncrementalCaptureState(accountId, peer, producer.SessionId);
        var capture = new VisibleIncrementalCapture(session, producer, document, shell, route, viewGeneration) { State = state };
        _visibleIncrementalStates[accountId] = state;
        _visibleIncrementalTokens[accountId] = capture.Token;
        _visibleIncrementalCapture = capture;
        await CaptureVisibleIncrementalAsync(capture, install: true, cancellationToken);
        return Status();
    }

    private async Task StopVisibleIncrementalCaptureAsync(string reason, bool error = false, string? accountId = null, bool invalidateStarts = true)
    {
        if (invalidateStarts) ++_visibleIncrementalStartEpoch;
        var capture = _visibleIncrementalCapture;
        if (capture is null || (accountId is not null && capture.Session.AccountId != accountId)) return;
        _visibleIncrementalCapture = null;
        _visibleIncrementalMetrics[capture.Session.AccountId] = new(capture.Accumulator.Count, capture.CommittedObservedCount, capture.Accumulator.CapacityReached);
        capture.Accumulator.Clear();
        capture.State.Stop(reason, error);
        // Restrict revocation to this watcher's direct-visible peer scope.
        // Independent catalog/group producers and other manual peers survive.
        var scopes = capture.Producer.Authorities.Where(pair => pair.Key.Kind == "direct-visible"
            && SameVisibleDirectJid(pair.Key.ConversationKey, capture.State.ConversationKey)).ToArray();
        foreach (var pair in scopes) capture.Producer.Authorities.Remove(pair.Key);
        var revoke = RevokeWsCaptureAuthoritiesAsync(scopes);
        PublishVisibleIncrementalStatus(capture.Session.AccountId);
        await revoke;
        if (capture.Session.View.CoreWebView2 is { } core)
        {
            var token = JsonSerializer.Serialize(capture.Token);
            try { await core.ExecuteScriptAsync($"if(window.__zhikeVisibleIncrementalGuard?.token==={token}) window.__zhikeVisibleIncrementalGuard.dispose(); void 0;"); } catch { }
        }
    }

    private async Task TickVisibleIncrementalCaptureAsync(CancellationToken cancellationToken)
    {
        if (_visibleIncrementalCapture is { } capture)
            await CaptureVisibleIncrementalAsync(capture, install: false, cancellationToken);
    }

    private async Task<JsonElement> ReadVisibleIncrementalAsync(VisibleIncrementalCapture capture, bool identityOnly, bool install,
        CancellationToken cancellationToken)
    {
        if (!OwnsVisibleIncrementalCapture(capture)) return JsonSerializer.SerializeToElement(new { supported = false, code = "WS_CONTEXT_CHANGED" });
        cancellationToken.ThrowIfCancellationRequested();
        var budget = JsonSerializer.Serialize(new
        {
            remainingMessages = capture.Accumulator.RemainingMessages,
            remainingBytes = capture.Accumulator.RemainingBytes,
            knownMessageIds = capture.Accumulator.MessageIds,
        });
        var script = $"({BuildWsVisibleCaptureScript(capture.Session.AccountId)})({JsonSerializer.Serialize(capture.State.ConversationKey)}, false, {JsonSerializer.Serialize(identityOnly)}, true, {JsonSerializer.Serialize(capture.Token)}, {JsonSerializer.Serialize(install)}, {budget})";
        var raw = await capture.Session.View.CoreWebView2.ExecuteScriptAsync(script);
        cancellationToken.ThrowIfCancellationRequested();
        if (!OwnsVisibleIncrementalCapture(capture)) return JsonSerializer.SerializeToElement(new { supported = false, code = "WS_CONTEXT_CHANGED" });
        return ParseWebViewJsonResult(raw);
    }

    private static string VisibleIncrementalFailure(string code) => code switch
    {
        "WS_CAPTURE_READ_STATE_UNCONFIRMED" => "无法从平台确认当前私聊已读，持续采集已暂停。",
        "WS_CAPTURE_UNREAD" => "当前私聊出现未读或不确定已读信号，持续采集已暂停。",
        "WS_CAPTURE_MESSAGE_ID_CONFLICT" => "同一消息标识出现不同原文或方向，已停止；先前已确认保存的原文保留。",
        "WS_CONTEXT_CHANGED" or "WS_CAPTURE_TARGET_MISMATCH" or "WS_DIRECT_CHAT_REQUIRED" => "当前私聊、页面或可见状态已改变，请重新授权。",
        _ => "当前消息身份、方向或提交无法安全确认，持续采集已暂停。",
    };

    private async Task CaptureVisibleIncrementalAsync(VisibleIncrementalCapture capture, bool install, CancellationToken cancellationToken)
    {
        if (capture.Busy) return;
        capture.Busy = true;
        try
        {
            // Pending receipts do not bypass identity, visibility or read-state
            // checks. Pending commits and a full collection budget run only
            // that guard. They never read another body or expand authorization.
            var guardOnly = capture.State.PendingPacketId.Length > 0 || capture.Accumulator.CapacityReached;
            var packet = await ReadVisibleIncrementalAsync(capture, guardOnly, install, cancellationToken);
            if (packet.ValueKind != JsonValueKind.Object || !GetBool(packet, "supported"))
            {
                if (ReferenceEquals(_visibleIncrementalCapture, capture))
                    await StopVisibleIncrementalCaptureAsync(VisibleIncrementalFailure(StringValue(packet, "code")));
                return;
            }
            if (guardOnly) return;
            capture.Accumulator.Observe(packet);
            // Only originals observed during this exact live watch enter the
            // union. A shrinking viewport cannot remove prior evidence, and a
            // new authorization never reconstructs it from cached database rows.
            packet = capture.Accumulator.Snapshot(capture.Session.AccountId, capture.State.ConversationKey);
            if (!packet.TryGetProperty("messages", out var messages) || messages.ValueKind != JsonValueKind.Array || messages.GetArrayLength() == 0)
            {
                PublishVisibleIncrementalStatus(capture.Session.AccountId);
                return;
            }
            var content = messages.EnumerateArray().Select(row => new
            {
                id = RawStringValue(row, "externalMessageId"), direction = RawStringValue(row, "direction"),
                body = RawStringValue(row, "body"), attribution = RawStringValue(row, "bodyAttribution"),
                timestamp = RawStringValue(row, "timestampText"), previousQuestion = RawStringValue(row, "previousQuestionExternalId"),
            }).OrderBy(row => row.id, StringComparer.Ordinal).ToArray();
            var fingerprint = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(JsonSerializer.Serialize(content))));
            if (!capture.State.ShouldQueue(fingerprint))
            {
                if (capture.Accumulator.CapacityReached) PublishVisibleIncrementalStatus(capture.Session.AccountId);
                return;
            }
            var response = await QueueVisibleWsCaptureAsync(Guid.NewGuid().ToString("N"), capture.Session.AccountId,
                capture.State.ConversationKey, packet, capture.Producer, () => OwnsVisibleIncrementalCapture(capture), cancellationToken,
                packetId =>
                {
                    if (!capture.State.Queued(packetId, fingerprint)) throw new InvalidDataException("可见私聊授权已改变。");
                    capture.PendingObservedCount = capture.Accumulator.Count;
                }, () => PublishVisibleIncrementalStatus(capture.Session.AccountId));
            if (!response.Ok && ReferenceEquals(_visibleIncrementalCapture, capture))
                await StopVisibleIncrementalCaptureAsync(VisibleIncrementalFailure(response.ErrorCode), error: true);
        }
        catch (Exception error)
        {
            if (ReferenceEquals(_visibleIncrementalCapture, capture))
            {
                var reason = error is InvalidDataException && error.Message == "WS_VISIBLE_MESSAGE_CONFLICT"
                    ? "同一消息标识出现不同原文、方向或来源证据，已停止；先前已确认保存的原文保留。"
                    : "持续采集已中断，请重新授权；先前已确认保存的原文保留。";
                await StopVisibleIncrementalCaptureAsync(reason, error: true);
            }
            if (cancellationToken.IsCancellationRequested) throw;
        }
        finally { capture.Busy = false; }
    }

    private async Task<bool> HandleVisibleIncrementalInvalidationAsync(string accountId, long generation, WebView2 sourceView, string raw)
    {
        if (_visibleIncrementalCapture is not { } capture || capture.Session.AccountId != accountId
            || capture.Session.Generation != generation || !ReferenceEquals(capture.Session.View, sourceView)) return false;
        using var document = JsonDocument.Parse(raw);
        var root = document.RootElement;
        if (StringValue(root, "type") != "zhike.ws.visible-incremental-invalidated") return false;
        if (StringValue(root, "accountId") == accountId && StringValue(root, "token") == capture.Token)
            await StopVisibleIncrementalCaptureAsync("当前聊天、已读证据或页面已改变，请重新授权。");
        return true;
    }


    private async Task<bool> ValidateVisibleIncrementalQueuedPacketAsync(WsIngestBatchRequestDto request, CancellationToken cancellationToken)
    {
        if (_visibleIncrementalCapture is not { } capture || request.Kind != "direct-visible"
            || request.AccountId != capture.Session.AccountId || request.PacketId != capture.State.PendingPacketId
            || request.SessionId != capture.Producer.SessionId) return true;
        var proof = await ReadVisibleIncrementalAsync(capture, identityOnly: true, install: false, cancellationToken);
        if (proof.ValueKind == JsonValueKind.Object && GetBool(proof, "supported")) return true;
        if (ReferenceEquals(_visibleIncrementalCapture, capture))
            await StopVisibleIncrementalCaptureAsync(VisibleIncrementalFailure(StringValue(proof, "code")));
        return false;
    }

    private async Task RejectVisibleIncrementalPacketAsync(WsIngestBatchRequestDto? request)
    {
        if (request is not null && _visibleIncrementalCapture is { } capture && request.Kind == "direct-visible"
            && request.AccountId == capture.Session.AccountId && request.SessionId == capture.Producer.SessionId
            && request.PacketId == capture.State.PendingPacketId)
            await StopVisibleIncrementalCaptureAsync("本机服务未确认此采集批次，持续采集已停止，请重新授权。", error: true);
    }

    private async Task AcknowledgeVisibleIncrementalCaptureAsync(WsIngestBatchRequestDto request, WsCaptureReceiptDto receipt,
        CancellationToken cancellationToken)
    {
        if (_visibleIncrementalCapture is not { } capture || request.Kind != "direct-visible"
            || request.AccountId != capture.Session.AccountId || request.PacketId != capture.State.PendingPacketId
            || request.SessionId != capture.Producer.SessionId) return;
        var proof = await ReadVisibleIncrementalAsync(capture, identityOnly: true, install: false, cancellationToken);
        if (proof.ValueKind != JsonValueKind.Object || !GetBool(proof, "supported"))
        {
            if (ReferenceEquals(_visibleIncrementalCapture, capture))
                await StopVisibleIncrementalCaptureAsync(VisibleIncrementalFailure(StringValue(proof, "code")));
            return;
        }
        // The caller already validated the authenticated receipt against the
        // exact packet. This time records local confirmation, not a guessed
        // history coverage or the moment the WebView finished reading.
        if (capture.State.Commit(request.SessionId, request.PacketId, receipt.Complete, receipt.Accepted, DateTimeOffset.UtcNow))
        {
            capture.LastCommittedPacketId = request.PacketId;
            capture.CommittedObservedCount = capture.PendingObservedCount;
            PublishVisibleIncrementalStatus(capture.Session.AccountId);
        }
    }
#endif
}
