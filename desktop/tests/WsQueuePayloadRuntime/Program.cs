using System.Net;
using System.Text;
using System.Text.Json;
using Zhike.Desktop.Services;

var queueRoot = Path.Combine(Path.GetTempPath(), $"zhike-ws-queue-runtime-{Guid.NewGuid():N}");
Directory.CreateDirectory(queueRoot);
try
{
    const string accountId = "account-non-default-runtime";
    const string conversationKey = "conversation-runtime-42";
    const string originalBody = "第一行  保留空格\nsecond line\n第三行";
    var observedAt = new DateTimeOffset(2026, 11, 13, 4, 40, 0, TimeSpan.Zero);
    var request = new WsIngestBatchRequestDto(
        "zhike.ws.v1",
        "native-webview2",
        accountId,
        observedAt,
        "read-history",
        [new WsMessageEnvelopeDto("native-webview2", accountId, conversationKey, "message-runtime-1", observedAt.AddMinutes(-2), "outgoing", originalBody, false, observedAt, "cursor-runtime-1", 17, "上午10:38, 2026年11月4日", "whatsapp-preamble", "wa-row-legacyruntime", "class-message-out")],
        [new WsCheckpointDto(accountId, conversationKey, "cursor-runtime-checkpoint", "fingerprint-runtime", observedAt, "运行时客户", "preview", observedAt.ToString("O"), 0, "read-history", true, "completed", 1, 4, 0)]);

    var queue = new LocalQueue(queueRoot);
    await queue.EnqueueAsync("api/ws/ingest/batch", request);
    var queued = (await queue.PeekAsync()).Single();
    using (var queueDocument = JsonDocument.Parse(queued.PayloadJson))
    {
        if (!queueDocument.RootElement.TryGetProperty("accountId", out var camelAccount) || camelAccount.GetString() != accountId)
            throw new Exception("queue payload was not serialized with the Web camelCase contract");
        if (queueDocument.RootElement.TryGetProperty("AccountId", out _))
            throw new Exception("queue payload unexpectedly used PascalCase");
    }

    var restored = LocalQueue.DeserializePayload<WsIngestBatchRequestDto>(queued.PayloadJson)
        ?? throw new Exception("queue payload did not deserialize");
    if (restored.AccountId != accountId) throw new Exception("non-default account was lost");
    if (restored.Messages.Count != 1 || restored.Messages[0].Body != originalBody) throw new Exception("message body changed in queue roundtrip");
    if (restored.Messages[0].TimestampText != "上午10:38, 2026年11月4日" || restored.Messages[0].TimestampSource != "whatsapp-preamble") throw new Exception("message timestamp metadata changed in queue roundtrip");
    if (restored.Messages[0].LegacyExternalMessageId != "wa-row-legacyruntime" || restored.Messages[0].DirectionSource != "class-message-out") throw new Exception("direction alias/evidence changed in queue roundtrip");
    if (restored.Checkpoints.Count != 1 || restored.Checkpoints[0].Coverage != "read-history") throw new Exception("checkpoint coverage was lost");
    if (restored.Checkpoints[0].DirectionVersion != 4 || restored.Checkpoints[0].DirectionUnresolvedCount != 0) throw new Exception("direction checkpoint version was lost");

    var handler = new CaptureHandler();
    using var http = new HttpClient(handler) { BaseAddress = new Uri("http://127.0.0.1:48080/") };
    var api = new ApiClient(http);
    var response = await api.IngestWsBatchAsync(restored);
    if (response?.Accepted != 1 || handler.RequestCount != 1) throw new Exception("API ingest roundtrip did not complete once");
    using var apiDocument = JsonDocument.Parse(handler.Body ?? throw new Exception("API request body missing"));
    var apiRoot = apiDocument.RootElement;
    if (apiRoot.GetProperty("accountId").GetString() != accountId) throw new Exception("API request lost the account");
    if (apiRoot.GetProperty("messages")[0].GetProperty("body").GetString() != originalBody) throw new Exception("API request changed the message body");
    if (apiRoot.GetProperty("messages")[0].GetProperty("timestampText").GetString() != "上午10:38, 2026年11月4日") throw new Exception("API request lost timestamp metadata");
    if (apiRoot.GetProperty("messages")[0].GetProperty("legacyExternalMessageId").GetString() != "wa-row-legacyruntime" || apiRoot.GetProperty("messages")[0].GetProperty("directionSource").GetString() != "class-message-out") throw new Exception("API request lost direction alias/evidence");
    if (apiRoot.GetProperty("checkpoints")[0].GetProperty("coverage").GetString() != "read-history") throw new Exception("API request lost checkpoint coverage");
    if (apiRoot.GetProperty("checkpoints")[0].GetProperty("directionVersion").GetInt32() != 4) throw new Exception("API request lost direction checkpoint version");

    var rosterRow = JsonSerializer.SerializeToElement(new { memberName = "测试成员", memberRole = "admin" });
    var rosterFields = WsGroupMembershipEventDto.ReadRosterFields(rosterRow, "observed");
    if (rosterFields != ("测试成员", "admin") || WsGroupMembershipEventDto.ReadRosterFields(rosterRow, "left") != (null, null)
        || WsGroupMembershipEventDto.ReadRosterFields(JsonSerializer.SerializeToElement(new { memberName = new string('a', 121), memberRole = "unspecified" }), "observed") != (null, null)
        || WsGroupMembershipEventDto.ReadRosterFields(JsonSerializer.SerializeToElement(new { memberName = new[] { "alias" }, memberRole = 1 }), "observed") != (null, null))
        throw new Exception("Roster metadata must come from a bounded, typed roster observation.");
    var observation = new WsGroupMembershipEventDto(
        "monitor-account", "monitor-profile", "monitor-target", "123456@g.us",
        "919876543210@s.whatsapp.net", "9876543210", "observed", ObservedAt: observedAt,
        SourceEventId: "group-member-observation", Confidence: 0.92, Source: "ws-native-group-monitor",
        MemberName: rosterFields.Name, MemberRole: rosterFields.Role);
    var groupBatch = new WsIngestBatchRequestDto("zhike.ws.v1", "native-webview2", observation.AccountId, observedAt, "background-group-monitor", [], [], [observation]);
    await queue.EnqueueAsync("api/ws/ingest/batch", groupBatch);
    var queuedGroup = (await queue.PeekAsync()).Single(item => item.Id != queued.Id);
    var restoredGroup = LocalQueue.DeserializePayload<WsIngestBatchRequestDto>(queuedGroup.PayloadJson)
        ?? throw new Exception("group batch did not deserialize");
    await api.IngestWsBatchAsync(restoredGroup);
    using var groupDocument = JsonDocument.Parse(handler.Body ?? throw new Exception("group API request body missing"));
    var groupEvent = groupDocument.RootElement.GetProperty("groupEvents")[0];
    if (groupEvent.GetProperty("type").GetString() != "observed"
        || groupEvent.GetProperty("sourceEventId").GetString() != observation.SourceEventId
        || groupEvent.GetProperty("targetId").GetString() != observation.TargetId
        || groupEvent.GetProperty("memberName").GetString() != rosterFields.Name
        || groupEvent.GetProperty("memberRole").GetString() != rosterFields.Role)
        throw new Exception("API request lost the dedicated group observation identity");

    var invalid = new WsIngestBatchRequestDto("zhike.ws.v1", "native-webview2", "", observedAt, "read-history", [], []);
    try
    {
        await api.IngestWsBatchAsync(invalid);
        throw new Exception("invalid empty batch was sent as success");
    }
    catch (InvalidDataException)
    {
        if (handler.RequestCount != 2) throw new Exception("invalid empty batch reached the API");
        await queue.MarkFailureAsync(queued.Id, new InvalidDataException("invalid queue payload"));
        var preserved = (await queue.PeekAsync()).SingleOrDefault(item => item.Id == queued.Id);
        if (preserved is null || preserved.Attempts != 1) throw new Exception("failed batch was removed instead of retained for retry");
    }

    var corruptQueueRoot = Path.Combine(queueRoot, "corrupt-queue");
    var corruptQueue = new LocalQueue(corruptQueueRoot);
    var corruptBytes = Encoding.UTF8.GetBytes("{\"synthetic-queue-corruption\":");
    await File.WriteAllBytesAsync(Path.Combine(corruptQueueRoot, "pending.json"), corruptBytes);
    await corruptQueue.EnqueueAsync("api/ws/ingest/batch", groupBatch);

    var quarantined = Directory.GetFiles(corruptQueueRoot, "pending.json.corrupt-*.json").Single();
    var preservedBytes = await File.ReadAllBytesAsync(quarantined);
    if (!corruptBytes.SequenceEqual(preservedBytes))
        throw new Exception("Corrupt pending queue bytes must be preserved for recovery.");
    var replacementItem = (await new LocalQueue(corruptQueueRoot).PeekAsync()).Single();
    var replacement = LocalQueue.DeserializePayload<WsIngestBatchRequestDto>(replacementItem.PayloadJson);
    if (replacement?.AccountId != observation.AccountId || replacement.GroupEvents?.SingleOrDefault()?.SourceEventId != observation.SourceEventId)
        throw new Exception("A newly enqueued group event must survive reopening the recovered queue.");

    foreach (var (fileName, invalidJson) in new[] {
        ("null-entry", "[null]"),
        ("missing-route", "[{\"id\":\"legacy\",\"payloadJson\":\"{}\"}]"),
        ("duplicate-ids", """[{"id":"same","route":"api/ws/ingest/batch","payloadJson":"{\"sample\":1}"},{"id":"same","route":"api/ws/ingest/batch","payloadJson":"{\"sample\":2}"}]"""),
    })
    {
        var malformedRoot = Path.Combine(queueRoot, fileName);
        var malformedQueue = new LocalQueue(malformedRoot);
        var malformedBytes = Encoding.UTF8.GetBytes(invalidJson);
        await File.WriteAllBytesAsync(Path.Combine(malformedRoot, "pending.json"), malformedBytes);
        await malformedQueue.EnqueueAsync("api/ws/ingest/batch", groupBatch);
        var remaining = (await new LocalQueue(malformedRoot).PeekAsync()).Single();
        var originalFile = Directory.GetFiles(malformedRoot, "pending.json.corrupt-*.json").Single();
        var originalBytes = await File.ReadAllBytesAsync(originalFile);
        if (!malformedBytes.SequenceEqual(originalBytes)
            || LocalQueue.DeserializePayload<WsIngestBatchRequestDto>(remaining.PayloadJson)?.AccountId != observation.AccountId)
            throw new Exception("Structurally malformed pending entries must preserve original bytes and permit recovery.");
    }

    await queue.QuarantineAsync(queued.Id, "WS_CAPTURE_V2_REQUIRED");
    using var quarantineDocument = JsonDocument.Parse(await File.ReadAllBytesAsync(Path.Combine(queueRoot, "quarantine.json")));
    var rejected = quarantineDocument.RootElement.EnumerateArray().Single();
    if (rejected.GetProperty("payloadJson").GetString() != queued.PayloadJson
        || rejected.GetProperty("lastError").GetString() != "WS_CAPTURE_V2_REQUIRED"
        || (await new LocalQueue(queueRoot).PeekAsync()).Any(item => item.Id == queued.Id))
        throw new Exception("Quarantine must preserve exact legacy payload bytes without retaining them for replay.");

    var captureRoot = Path.Combine(queueRoot, "v2");
    var captureQueue = new LocalQueue(captureRoot);
    var scope = new WsCaptureScopeDto("default", "ordinary", "direct-catalog", "", Guid.NewGuid().ToString("N"));
    var isolatedOrigin = Environment.GetEnvironmentVariable("ZHIKE_WS_CAPTURE_FIXTURE_ORIGIN");
    using var realApi = isolatedOrigin is null ? null : OpenIsolatedCaptureSidecar(isolatedOrigin);
    var authorityEpoch = realApi is null ? 1 : (await realApi.AcquireWsCaptureAuthorityAsync(scope)).AuthorityEpoch;
    var draft = new WsIngestBatchRequestDto(ApiClient.AuthenticatedWsCaptureProtocol, "desktop-webview2", scope.AccountId,
        observedAt, "background-collector", [], [new WsCheckpointDto(scope.AccountId, "918888800001@s.whatsapp.net", "fixture-cursor", "fixture-hash",
            observedAt, "Synthetic list row", "Synthetic preview", UnreadCount: 1, Coverage: "rendered-list-only", ConversationType: "direct", IsGroup: false)],
        ModulePurpose: scope.ModulePurpose, Kind: scope.Kind, ConversationKey: scope.ConversationKey, SessionId: scope.SessionId,
        AuthorityEpoch: authorityEpoch, ScanId: Guid.NewGuid().ToString("N"), PacketId: Guid.NewGuid().ToString("N"));
    ApiClient.ValidateWsCaptureBatch(draft, allowUnregisteredScan: true);
    await captureQueue.EnqueueAsync("api/ws/ingest/batch", draft);
    var queuedV2 = (await new LocalQueue(captureRoot).PeekAsync()).Single();
    if (queuedV2.ReceiptJson is not null) throw new Exception("Enqueue cannot supply a Sidecar receipt.");
    var authorizedDraft = LocalQueue.DeserializePayload<WsIngestBatchRequestDto>(queuedV2.PayloadJson)!;
    var toSend = authorizedDraft with { ScanOrdinal = realApi is null ? 2 : await realApi.RegisterWsCaptureScanAsync(authorizedDraft) };
    var committed = realApi is null ? new WsCaptureReceiptDto(scope.AccountId, scope.ModulePurpose, scope.Kind, scope.ConversationKey,
        scope.SessionId, authorityEpoch, toSend.ScanId!, toSend.ScanOrdinal, toSend.PacketId!, 0, 0, true, 0, 0, [])
        : (await realApi.IngestWsBatchAsync(toSend))?.Receipt ?? throw new Exception("Expected a real Sidecar receipt.");
    foreach (var mismatched in new[] { committed with { SessionId = "another-capture-session" },
                                       committed with { AccountId = "another-synthetic-account" } })
    {
        try
        {
            ApiClient.RequireMatchingWsCaptureReceipt(toSend, mismatched);
            throw new Exception("Mismatched native receipt was accepted.");
        }
        catch (InvalidDataException) { }
    }
    if ((await captureQueue.PeekAsync()).Single().ReceiptJson is not null)
        throw new Exception("A mismatched result must leave the original queue entry unacknowledged.");

    ApiClient.RequireMatchingWsCaptureReceipt(toSend, committed);
    using (File.Open(Path.Combine(captureRoot, "pending.json"), FileMode.Open, FileAccess.ReadWrite, FileShare.None))
    {
        try
        {
            await captureQueue.StoreReceiptAsync(queuedV2.Id, committed);
            throw new Exception("An unavailable queue reported receipt persistence.");
        }
        catch (IOException) { }
    }
    var retry = (await new LocalQueue(captureRoot).PeekAsync()).Single();
    if (retry.Id != queuedV2.Id || retry.PayloadJson != queuedV2.PayloadJson || retry.ReceiptJson is not null)
        throw new Exception("A failed receipt save must leave the full original packet pending on restart.");
    if (realApi is not null)
    {
        var retried = await realApi.IngestWsBatchAsync(toSend);
        ApiClient.RequireMatchingWsCaptureReceipt(toSend, retried?.Receipt);
        if (retried?.Replay != true) throw new Exception("Retry after a failed local save must replay the Sidecar commit.");
        committed = retried.Receipt!;
    }
    if (!await captureQueue.StoreReceiptAsync(queuedV2.Id, committed)) throw new Exception("Failed to persist matched receipt.");
    var persisted = (await new LocalQueue(captureRoot).PeekAsync()).Single();
    if (persisted.PayloadJson != queuedV2.PayloadJson || persisted.ReceiptJson is null)
        throw new Exception("Restart must retain the original queued payload alongside the complete receipt.");
    var storedReceipt = LocalQueue.DeserializePayload<WsCaptureReceiptDto>(persisted.ReceiptJson)!;
    var reopenedDraft = LocalQueue.DeserializePayload<WsIngestBatchRequestDto>(persisted.PayloadJson)!;
    var replayRequest = reopenedDraft with { ScanOrdinal = storedReceipt.ScanOrdinal };
    ApiClient.RequireMatchingWsCaptureReceipt(replayRequest, storedReceipt);
    var revoked = new WsCaptureRevocation(scope, authorityEpoch);
    await captureQueue.EnqueueCaptureRevocationsAsync([revoked, revoked]);
    var reopened = await new LocalQueue(captureRoot).PeekAsync();
    var marker = reopened.Single(item => item.Route == LocalQueue.CaptureRevocationRoute);
    if (LocalQueue.DeserializePayload<WsCaptureRevocation>(marker.PayloadJson) != revoked
        || reopened.Single(item => item.Id == persisted.Id).PayloadJson != queuedV2.PayloadJson)
        throw new Exception("An offline revocation must survive reopen without rewriting the captured data.");
    if (realApi is not null)
    {
        var repeatedScan = await realApi.RegisterWsCaptureScanAsync(authorizedDraft);
        if (repeatedScan != toSend.ScanOrdinal) throw new Exception("Registering an authorized scan after a lost reply changed its ordinal.");
        var replay = await realApi.IngestWsBatchAsync(replayRequest, requireExistingReceipt: true);
        ApiClient.RequireMatchingWsCaptureReceipt(replayRequest, replay?.Receipt);
        if (replay?.Replay != true) throw new Exception("Sidecar failed to recognize authenticated replay.");
        await realApi.RevokeWsCaptureAuthorityAsync(scope, authorityEpoch);
        try
        {
            await realApi.IngestWsBatchAsync(toSend);
            throw new Exception("Revoked authority could resubmit a queued packet.");
        }
        catch (WsCaptureRequestException error) when (error.Code == "WS_CAPTURE_STALE_AUTHORITY") { }

        var localVisibleKey = toSend.Checkpoints[0].ConversationKey;
        var visibleKey = localVisibleKey.Replace("@s.whatsapp.net", "@c.us", StringComparison.Ordinal);
        var visibleScope = scope with { Kind = "direct-visible", ConversationKey = visibleKey };
        var visibleAuthority = await realApi.AcquireWsCaptureAuthorityAsync(visibleScope);
        var visible = draft with
        {
            Scope = "visible-authorized-content", Kind = "direct-visible", ConversationKey = visibleKey,
            AuthorityEpoch = visibleAuthority.AuthorityEpoch, ScanId = Guid.NewGuid().ToString("N"), PacketId = Guid.NewGuid().ToString("N"),
            Messages = [
                new WsMessageEnvelopeDto("desktop-webview2", scope.AccountId, visibleKey, "native-in-fixture", observedAt,
                    "incoming", originalBody, false, observedAt, DirectionSource: "class-message-in", ConversationType: "direct"),
                new WsMessageEnvelopeDto("desktop-webview2", scope.AccountId, visibleKey, "native-out-fixture", observedAt.AddMinutes(1),
                    "outgoing", "Synthetic operator reply", false, observedAt.AddMinutes(1), Order: 2, DirectionSource: "class-message-out", ConversationType: "direct"),
            ],
            Checkpoints = [new WsCheckpointDto(scope.AccountId, visibleKey, "", "", observedAt,
                Coverage: "visible-authorized-content", ConversationType: "direct", IsGroup: false)],
        };
        await captureQueue.EnqueueAsync("api/ws/ingest/batch", visible);
        var queuedVisible = (await new LocalQueue(captureRoot).PeekAsync()).Single(item => item.Route == "api/ws/ingest/batch" && item.Id != queuedV2.Id);
        var visibleDraft = LocalQueue.DeserializePayload<WsIngestBatchRequestDto>(queuedVisible.PayloadJson)!;
        var visibleToSend = visibleDraft with { ScanOrdinal = await realApi.RegisterWsCaptureScanAsync(visibleDraft) };
        var visibleCommitted = (await realApi.IngestWsBatchAsync(visibleToSend))?.Receipt;
        ApiClient.RequireMatchingWsCaptureReceipt(visibleToSend, visibleCommitted);
        if (visibleCommitted!.Accepted != 2 || !await captureQueue.StoreReceiptAsync(queuedVisible.Id, visibleCommitted))
            throw new Exception("The scoped visible request did not persist both messages with its receipt.");
        var conversations = await realApi.SendJsonAsync("api/ws/conversations?accountId=default", HttpMethod.Get);
        var visibleConversations = conversations.Data!.Value.GetProperty("conversations").EnumerateArray().ToArray();
        var visibleConversation = visibleConversations.Single(row => row.GetProperty("externalId").GetString() == localVisibleKey);
        if (visibleCommitted.ConversationKey != visibleKey || visibleConversations.Any(row => row.GetProperty("externalId").GetString() == visibleKey))
            throw new Exception("The receipt must keep the observed JID while storage uses the existing proven numeric alias.");
        if (visibleConversation.GetProperty("data").TryGetProperty("historyLoaded", out var historyLoaded) && historyLoaded.GetBoolean())
            throw new Exception("Visible partial capture claimed complete history.");
        var localId = visibleConversation.GetProperty("id").GetString();
        var verifiedMessages = await realApi.SendJsonAsync($"api/ws/messages?accountId=default&conversationId={Uri.EscapeDataString(localId!)}", HttpMethod.Get);
        var storedMessages = verifiedMessages.Data!.Value.GetProperty("messages").EnumerateArray().ToArray();
        var incoming = storedMessages.Single(row => row.GetProperty("externalId").GetString() == "native-in-fixture");
        var outgoing = storedMessages.Single(row => row.GetProperty("externalId").GetString() == "native-out-fixture");
        if (incoming.GetProperty("direction").GetString() != "receive" || incoming.GetProperty("originalText").GetString() != originalBody
            || outgoing.GetProperty("direction").GetString() != "send")
            throw new Exception("Visible capture changed the verified message IDs, directions or original body.");
        await captureQueue.RemoveAsync(queuedVisible.Id);
    }
    await captureQueue.RemoveAsync(persisted.Id);
    await captureQueue.RemoveAsync(marker.Id);
    if ((await captureQueue.PeekAsync()).Count != 0) throw new Exception("Completed packet did not leave the queue.");

    Console.WriteLine("WS queue Web JSON/API roundtrip passed: account, bidirectional evidence, checkpoint coverage and original body preserved");
    Console.WriteLine("WS corrupt pending queue: original bytes quarantined and new group event preserved across reopen");
    Console.WriteLine($"WS v2 native queue: legacy quarantine, matching receipt and replay handoff passed; isolated Sidecar visible/cached alias roundtrip={realApi is not null}");
}
finally
{
    try { Directory.Delete(queueRoot, true); } catch { }
}

static ApiClient OpenIsolatedCaptureSidecar(string origin)
{
    if (!Uri.TryCreate(origin, UriKind.Absolute, out var address) || address.Scheme != "http" || !address.IsLoopback
        || address.AbsolutePath != "/" || address.UserInfo.Length != 0 || address.Query.Length != 0 || address.Fragment.Length != 0)
        throw new InvalidOperationException("Synthetic capture verification requires the temporary loopback Sidecar.");
    var client = new ApiClient(new HttpClient(new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false }) { BaseAddress = address });
    client.SetSessionToken(Environment.GetEnvironmentVariable("ZHIKE_WS_CAPTURE_FIXTURE_API_TOKEN") ?? throw new InvalidOperationException("Fixture API token missing."));
    client.SetCaptureToken(Environment.GetEnvironmentVariable("ZHIKE_WS_CAPTURE_FIXTURE_NATIVE_TOKEN") ?? throw new InvalidOperationException("Fixture capture token missing."));
    return client;
}

sealed class CaptureHandler : HttpMessageHandler
{
    public int RequestCount { get; private set; }
    public string? Body { get; private set; }

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        RequestCount += 1;
        Body = request.Content is null ? null : await request.Content.ReadAsStringAsync(cancellationToken);
        return new HttpResponseMessage(HttpStatusCode.OK)
        {
            Content = new StringContent("{\"accepted\":1,\"deduplicated\":0,\"messageIds\":[\"message-runtime-1\"],\"processedAt\":\"2026-11-13T04:40:00Z\"}", Encoding.UTF8, "application/json"),
        };
    }
}

namespace Zhike.Desktop
{
    // The queue test injects its own HTTP handler and has no application host.
    internal static class App
    {
        public static LocalServiceStub? LocalService => null;
    }

    internal sealed class LocalServiceStub
    {
        public bool IsRunning => false;
        public ApiClient CreateApiClient() => throw new InvalidOperationException("This test uses its isolated HTTP handler.");
    }
}
