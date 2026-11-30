using System.Text.Json;
using Zhike.Desktop.Services;
using Zhike.Desktop.Views;

internal static class HostOrchestrationTests
{
    private const string Account = "account-a";
    private const string Peer = "123@s.whatsapp.net";

    private static void Check(bool value, string message)
    {
        if (!value) throw new InvalidOperationException(message);
    }

    private sealed class AwaitGate
    {
        private readonly TaskCompletionSource _entered = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly TaskCompletionSource _release = new(TaskCreationOptions.RunContinuationsAsynchronously);
        public Task Entered => _entered.Task.WaitAsync(TimeSpan.FromSeconds(10));
        public async Task Wait()
        {
            _entered.TrySetResult();
            await _release.Task;
        }
        public void Release() => _release.TrySetResult();
    }

    public static async Task RunAsync()
    {
        await PauseDuringPurposeAsync();
        await PauseDuringPriorRevocationAsync();
        await ContextChangesDuringPurposeAsync();
        await PauseDuringPendingScopeAsync();
        await PendingManualScopeBlocksStartAsync();
        await PendingStillChecksIdentityAsync();
        await ReceiptRegistrationAndDeduplicationAsync();
        await QueueStatusWaitsForDurabilityAsync();
        await ReceiptRequiresExactPendingIdentityAsync();
        await StopDuringReceiptProofAsync();
        await StopRevokesOnlyOwnedPeerAsync();
        await QuarantineBindsToPendingPacketAsync();
        await QueuedPacketRequiresCurrentIdentityAsync();
        await InvalidationRequiresCurrentTokenAsync();
        await ObservedWindowsAccumulateWithoutCachedHistoryAsync();
        await CapacityRetainsProofAndStopsBodyReadsAsync();
        await ConflictingObservedIdentityStopsCaptureAsync();
        Console.WriteLine("WS visible incremental host: linked production start/pause races, pending identity, receipts, scoped revocation and quarantine pass");
    }

    private static JsonElement Window(params string[] ids) => JsonSerializer.SerializeToElement(new
    {
        supported = true,
        messages = ids.Select(id => new { externalMessageId = id, direction = "incoming", directionSource = "class-message-in",
            body = "original-" + id, timestampText = "10:00", bodyAttribution = "direct-author" }).ToArray(),
    });

    private static string[] PayloadIds(JsonElement payload)
        => payload.GetProperty("messages").EnumerateArray().Select(row => row.GetProperty("externalMessageId").GetString()!).ToArray();

    private static async Task ObservedWindowsAccumulateWithoutCachedHistoryAsync()
    {
        var host = new LegacyUiHostPage { ImmediateAck = true, ReadResult = Window("b", "c") };
        await host.RunAction(Account, "start-visible-incremental");
        Check(host.Status().GetProperty("observedCount").GetInt32() == 2
            && host.Status().GetProperty("committedObservedCount").GetInt32() == 2, "first committed window has honest observed counts");
        host.ReadResult = Window("a", "b");
        await host.Tick();
        Check(PayloadIds(host.QueuedPayloads.Last()).Order().SequenceEqual(new[] { "a", "b", "c" }),
            "later observed windows retain exact earlier originals in the same authorization snapshot");
        Check(host.Status().GetProperty("committedObservedCount").GetInt32() == 3, "complete receipt confirms all three observed originals");
        var count = host.QueuedRequests.Count;
        host.ReadResult = Window("c");
        await host.Tick();
        Check(host.QueuedRequests.Count == count, "shrinking viewport must not replace cumulative proof or enqueue an unchanged union");
        Check(!host.Status().GetProperty("historyComplete").GetBoolean(), "observed window union never claims full platform history");
        await host.Stop("user paused");
        host.ReadResult = Window("d");
        await host.RunAction(Account, "start-visible-incremental");
        Check(PayloadIds(host.QueuedPayloads.Last()).SequenceEqual(new[] { "d" })
            && host.Status().GetProperty("observedCount").GetInt32() == 1, "new authorization never inherits an earlier watch's text");
    }

    private static async Task CapacityRetainsProofAndStopsBodyReadsAsync()
    {
        var host = new LegacyUiHostPage { ImmediateAck = true };
        var window = Window("last-admitted");
        host.ReadResult = JsonSerializer.SerializeToElement(new { supported = true, capacityReached = true, messages = window.GetProperty("messages") });
        await host.RunAction(Account, "start-visible-incremental");
        Check(host.Active && host.Status().GetProperty("capacityReached").GetBoolean()
            && host.Status().GetProperty("committedObservedCount").GetInt32() == 1 && host.RevokedScopes.Count == 0,
            "reaching a bounded window commits admitted originals and retains the exact watch analysis grant");
        var queued = host.QueuedRequests.Count;
        host.Core.Execute = script =>
        {
            Check(script.Contains(", false, true, true,", StringComparison.Ordinal), "at capacity every subsequent probe must be identity-only");
            return Task.FromResult("{\"supported\":true}");
        };
        await host.Tick();
        Check(host.QueuedRequests.Count == queued && host.Active, "capacity stops new original reads without silently expanding the proof");
        host.Core.Execute = _ => Task.FromResult("{\"supported\":false,\"code\":\"WS_CAPTURE_UNREAD\"}");
        await host.Tick();
        Check(!host.Active && host.RevokedScopes.Count > 0, "capacity never bypasses unread or ownership revocation");
    }

    private static async Task ConflictingObservedIdentityStopsCaptureAsync()
    {
        var host = new LegacyUiHostPage { ImmediateAck = true, ReadResult = Window("stable") };
        await host.RunAction(Account, "start-visible-incremental");
        host.ReadResult = JsonSerializer.SerializeToElement(new { supported = true, messages = new[] {
            new { externalMessageId = "stable", direction = "incoming", directionSource = "class-message-in",
                body = "conflicting original", timestampText = "10:00", bodyAttribution = "direct-author" } } });
        await host.Tick();
        Check(!host.Active && host.Status().GetProperty("state").GetString() == "error" && host.QueuedRequests.Count == 1,
            "same message identity with a different original stops without overwriting or sending a misleading cumulative proof");
        Check(host.Status().GetProperty("committedObservedCount").GetInt32() == 1, "already confirmed coverage remains visible after a conflict");
    }

    private static async Task PauseDuringPurposeAsync()
    {
        var host = new LegacyUiHostPage();
        var purpose = new AwaitGate();
        host.PurposeAwait = purpose.Wait;
        var start = host.RunAction(Account, "start-visible-incremental");
        await purpose.Entered;
        Check((await host.RunAction(Account, "pause-visible-incremental")).Ok, "pause must succeed before a watcher exists");
        purpose.Release();
        var result = await start;
        Check(!result.Ok && result.ErrorCode == "WS_CONTEXT_CHANGED" && !host.Active && host.QueuedRequests.Count == 0,
            "pause during purpose verification must permanently cancel the in-flight authorization");
    }

    private static async Task PauseDuringPriorRevocationAsync()
    {
        var host = new LegacyUiHostPage();
        Check((await host.RunAction(Account, "start-visible-incremental")).Ok && host.Active, "initial watcher must start");
        var revocation = new AwaitGate();
        host.RevokeAwait = revocation.Wait;
        var replacement = host.RunAction(Account, "start-visible-incremental");
        await revocation.Entered;
        Check(!host.Active, "old watcher must be detached before revocation awaits");
        await host.RunAction(Account, "pause-visible-incremental");
        revocation.Release();
        var result = await replacement;
        Check(!result.Ok && result.ErrorCode == "WS_CONTEXT_CHANGED" && !host.Active && host.QueuedRequests.Count == 1,
            "pause while replacement awaits old-scope revocation must prevent the replacement from starting");
    }

    private static async Task ContextChangesDuringPurposeAsync()
    {
        foreach (var change in new Action<LegacyUiHostPage>[]
        {
            host => host.AdvanceRoute(), host => host.AdvanceShell(),
            host => host.AdvanceView(), host => host.ChangeReadyDocument(),
        })
        {
            var host = new LegacyUiHostPage();
            var purpose = new AwaitGate();
            host.PurposeAwait = purpose.Wait;
            var start = host.RunAction(Account, "start-visible-incremental");
            await purpose.Entered;
            change(host);
            purpose.Release();
            Check(!(await start).Ok && !host.Active && host.QueuedRequests.Count == 0,
                "a route, shell, WebView or document change during purpose verification must reject authorization");
        }
    }

    private static async Task PauseDuringPendingScopeAsync()
    {
        var host = new LegacyUiHostPage();
        var scope = new AwaitGate();
        host.PendingScopeAwait = scope.Wait;
        var start = host.RunAction(Account, "start-visible-incremental");
        await scope.Entered;
        await host.RunAction(Account, "pause-visible-incremental");
        scope.Release();
        Check(!(await start).Ok && !host.Active && host.QueuedRequests.Count == 0,
            "pause during the durable pending-scope lookup must invalidate authorization");
    }

    private static async Task PendingManualScopeBlocksStartAsync()
    {
        var host = new LegacyUiHostPage { HasPendingScope = true };
        var response = await host.RunAction(Account, "start-visible-incremental");
        Check(!response.Ok && response.ErrorCode == "WS_CAPTURE_BUSY" && !host.Active && host.QueuedRequests.Count == 0,
            "a pending manual packet must prevent a watcher from acquiring its scope");
    }

    private static async Task PendingStillChecksIdentityAsync()
    {
        var host = new LegacyUiHostPage();
        await host.RunAction(Account, "start-visible-incremental");
        Check(host.Status().GetProperty("queued").GetBoolean(), "first snapshot must wait for its receipt");
        await host.Tick();
        Check(host.Active && host.QueuedRequests.Count == 1, "an unchanged pending snapshot must not queue a second packet");
        Check(host.View.CoreWebView2.Scripts.Any(script => script.Contains(", false, true, true,", StringComparison.Ordinal)),
            "a pending snapshot must still execute an identity-only read");
        host.View.CoreWebView2.Execute = _ => Task.FromResult("{\"supported\":false,\"code\":\"WS_CAPTURE_TARGET_MISMATCH\"}");
        await host.Tick();
        Check(!host.Active && host.Status().GetProperty("state").GetString() == "paused" && host.QueuedRequests.Count == 1,
            "identity loss while awaiting a receipt must stop the watcher without another packet");
    }

    private static async Task ReceiptRegistrationAndDeduplicationAsync()
    {
        var host = new LegacyUiHostPage { ImmediateAck = true };
        await host.RunAction(Account, "start-visible-incremental");
        Check(host.Status().GetProperty("accepted").GetInt32() == 1 && !host.Status().GetProperty("queued").GetBoolean(),
            "a receipt during queue completion must see the reserved pending packet and commit");
        await host.Tick();
        Check(host.QueuedRequests.Count == 1, "a successfully committed unchanged snapshot must be suppressed by the real host fingerprint");
        host.View.CoreWebView2.Execute = _ => Task.FromResult(JsonSerializer.Serialize(new
        {
            supported = true,
            messages = new[] { new { externalMessageId = "m2", direction = "incoming", directionSource = "class-message-in", body = "changed", bodyAttribution = "direct-author", timestampText = "today" } },
        }));
        await host.Tick();
        Check(host.QueuedRequests.Count == 2 && host.Status().GetProperty("accepted").GetInt32() == 2,
            "changed visible message content must produce and acknowledge a new snapshot");
    }

    private static async Task StopRevokesOnlyOwnedPeerAsync()
    {
        var host = new LegacyUiHostPage();
        await host.RunAction(Account, "start-visible-incremental");
        var alias = host.AddAuthority("direct-visible", "123@c.us");
        var otherPeer = host.AddAuthority("direct-visible", "456@s.whatsapp.net");
        var catalog = host.AddAuthority("conversation-catalog", Peer);
        var group = host.AddAuthority("group-membership", Peer);
        await host.Stop("another account must not stop this watcher", accountId: "account-b");
        Check(host.Active && host.RevokedScopes.Count == 0, "an account-scoped pause must not revoke another account's watcher");
        await host.Stop("operator pause", accountId: Account);
        Check(!host.Active && host.RevokedScopes.Any(scope => scope.ConversationKey == Peer)
            && host.RevokedScopes.Contains(alias), "stop must revoke this direct-visible peer including its canonical alias");
        Check(host.AuthorityScopes.Contains(otherPeer) && host.AuthorityScopes.Contains(catalog) && host.AuthorityScopes.Contains(group)
            && !host.RevokedScopes.Contains(otherPeer) && !host.RevokedScopes.Contains(catalog) && !host.RevokedScopes.Contains(group),
            "stopping a visible watcher must preserve catalog, group and independent manual-peer authorities");
    }

    private static async Task QueueStatusWaitsForDurabilityAsync()
    {
        var host = new LegacyUiHostPage();
        var enqueue = new AwaitGate();
        host.QueueAwait = enqueue.Wait;
        var start = host.RunAction(Account, "start-visible-incremental");
        await enqueue.Entered;
        Check(host.PendingPacketId.Length > 0 && host.PublishedStatuses.Count == 0 && host.QueuedRequests.Count == 0,
            "packet identity must be reserved before the queue await without publishing a durable queued event");
        enqueue.Release();
        await start;
        Check(host.QueuedRequests.Count == 1 && host.PublishedStatuses.Count == 1
            && host.PublishedStatuses[0].GetProperty("visibleIncrementalCapture").GetProperty("queued").GetBoolean(),
            "the queued event must be published after durable enqueue completes");
    }

    private static async Task ReceiptRequiresExactPendingIdentityAsync()
    {
        var host = new LegacyUiHostPage();
        await host.RunAction(Account, "start-visible-incremental");
        var request = host.QueuedRequests.Single();
        var reads = host.Core.Scripts.Count;
        foreach (var unrelated in new[]
        {
            request with { Kind = "group-membership" }, request with { AccountId = "account-b" },
            request with { SessionId = "old-session" }, request with { PacketId = "old-packet" },
        })
            await host.Ack(unrelated, LegacyUiHostPage.ReceiptFor(unrelated));
        Check(host.Accepted == 0 && host.Core.Scripts.Count == reads && host.ReceiptStatus(request) is null,
            "unrelated receipts cannot trigger proof reads, commit progress or expose receipt status");
        await host.Ack(request, LegacyUiHostPage.ReceiptFor(request, complete: false));
        Check(host.Accepted == 0 && host.PendingPacketId == request.PacketId && host.ReceiptStatus(request) is null,
            "an incomplete receipt cannot advance host progress or become receipt status");
        await host.Ack(request, LegacyUiHostPage.ReceiptFor(request, accepted: 2));
        Check(host.Accepted == 2 && host.PendingPacketId.Length == 0 && host.ReceiptStatus(request) is not null
            && host.ReceiptStatus(request with { PacketId = "old-packet" }) is null,
            "only the matching complete receipt may publish current committed status");
        await host.Ack(request, LegacyUiHostPage.ReceiptFor(request, accepted: 2));
        Check(host.Accepted == 2, "duplicate complete receipts cannot double-count host progress");
        await host.Stop("operator pause");
        Check(host.ReceiptStatus(request) is null, "a paused watcher cannot annotate later receipt events with active capture state");
    }

    private static async Task StopDuringReceiptProofAsync()
    {
        var host = new LegacyUiHostPage();
        await host.RunAction(Account, "start-visible-incremental");
        var request = host.QueuedRequests.Single();
        var proof = new AwaitGate();
        host.Core.Execute = async script =>
        {
            if (script.Contains(".dispose()", StringComparison.Ordinal)) return "null";
            await proof.Wait();
            return host.ReadResult.GetRawText();
        };
        var acknowledgement = host.Ack(request, LegacyUiHostPage.ReceiptFor(request));
        await proof.Entered;
        await host.Stop("operator revoked while receipt proof was in flight");
        proof.Release();
        await acknowledgement;
        Check(!host.Active && host.Accepted == 0 && host.Status().GetProperty("lastCommittedAt").ValueKind == JsonValueKind.Null,
            "a proof read completed after revocation must not commit the pending receipt");
    }

    private static async Task QuarantineBindsToPendingPacketAsync()
    {
        var host = new LegacyUiHostPage();
        await host.RunAction(Account, "start-visible-incremental");
        var request = host.QueuedRequests.Single();
        await host.Reject(null);
        await host.Reject(request with { Kind = "group-membership" });
        await host.Reject(request with { AccountId = "account-b" });
        await host.Reject(request with { SessionId = "stale-session" });
        await host.Reject(request with { PacketId = "stale-packet" });
        Check(host.Active && host.Status().GetProperty("queued").GetBoolean(), "unrelated quarantines cannot stop the active pending watcher");
        await host.Reject(request);
        Check(!host.Active && host.Status().GetProperty("state").GetString() == "error"
            && !host.Status().GetProperty("queued").GetBoolean() && host.Status().GetProperty("accepted").GetInt32() == 0,
            "quarantine of the exact pending packet must stop with error and never report committed progress");
    }

    private static async Task QueuedPacketRequiresCurrentIdentityAsync()
    {
        var host = new LegacyUiHostPage();
        await host.RunAction(Account, "start-visible-incremental");
        var request = host.QueuedRequests.Single();
        host.View.CoreWebView2.Execute = _ => Task.FromResult("{\"supported\":false,\"code\":\"WS_CAPTURE_UNREAD\"}");
        Check(await host.ValidateQueued(request with { PacketId = "unrelated-packet" }) && host.Active,
            "the watcher must not apply its identity guard to unrelated queued packets");
        Check(!await host.ValidateQueued(request) && !host.Active && host.Status().GetProperty("accepted").GetInt32() == 0,
            "a pending packet must be refused before ingestion when its visible read evidence is lost");
    }

    private static async Task InvalidationRequiresCurrentTokenAsync()
    {
        var host = new LegacyUiHostPage();
        await host.RunAction(Account, "start-visible-incremental");
        var token = host.ActiveToken!;
        await host.Invalidate("old-token");
        Check(host.Active, "an old document token must not revoke current authorization");
        await host.Invalidate(token);
        Check(!host.Active, "the current document token must stop capture immediately");
    }
}
