using System.Diagnostics;
using System.Text.Json;

namespace Zhike.Desktop.Services;

internal sealed record WsGroupFilterFailure(string Source, string Stage, string Code, string Reason, int ElapsedMs, string? Observation = null);

internal readonly record struct WsGroupFilterPollResult(JsonElement Reply, WsGroupFilterFailure? Failure, int ElapsedMs);

internal static class WsGroupFilterPolling
{
    internal static TimeSpan Budget(bool manual) => TimeSpan.FromSeconds(manual ? 50 : 8);

    internal static WsGroupFilterFailure ScopeChanged(int elapsedMs) =>
        new("native", "scope", "native-scope-changed", "group-filter-interrupted", elapsedMs);

    internal static async Task<WsGroupFilterPollResult> RunAsync(Func<CancellationToken, Task<string>> execute,
        Func<bool> ownsScope, TimeSpan budget, CancellationToken cancellationToken)
    {
        var clock = Stopwatch.StartNew();
        var stage = "unknown";
        int Elapsed() => (int)Math.Clamp(clock.ElapsedMilliseconds, 0, 60_000);
        WsGroupFilterPollResult Failed(string at, string code, string reason = "group-filter-unverified")
        {
            var elapsed = Elapsed();
            return new(default, new WsGroupFilterFailure("native", at, code, reason, elapsed), elapsed);
        }
        WsGroupFilterPollResult LostScope()
        {
            var elapsed = Elapsed();
            return new(default, ScopeChanged(elapsed), elapsed);
        }

        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(budget);
        try
        {
            while (ownsScope())
            {
                deadline.Token.ThrowIfCancellationRequested();
                var raw = await execute(deadline.Token);
                if (!ownsScope()) return LostScope();
                deadline.Token.ThrowIfCancellationRequested();
                if (!TryParseReply(raw, out var envelope)) return Failed("webview", "invalid-adapter-response");
                var bridgeState = ReadString(envelope, "bridgeState");
                if (bridgeState == "capture-replaced") return LostScope();
                if (bridgeState == "entry-missing") return Failed("webview", "adapter-entry-unavailable", "group-filter-unavailable");
                if (bridgeState != "adapter-reply" || !envelope.TryGetProperty("reply", out var reply) || reply.ValueKind != JsonValueKind.Object
                    || !reply.TryGetProperty("supported", out var supported) || supported.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
                    return Failed("webview", "invalid-adapter-response");
                var hasPending = reply.TryGetProperty("switchPending", out var pending);
                if (hasPending && pending.ValueKind is not (JsonValueKind.True or JsonValueKind.False)) return Failed("webview", "invalid-adapter-response");
                if (supported.ValueKind == JsonValueKind.False)
                {
                    var reason = ReadString(reply, "reason");
                    if ((hasPending && pending.GetBoolean()) || reason is not ("group-filter-unavailable" or "group-filter-unverified" or "group-filter-interrupted"))
                        return Failed("webview", "invalid-adapter-response");
                    var elapsed = Elapsed();
                    return new(reply, AdapterFailure(reply, reason, stage, elapsed), elapsed);
                }
                if (!hasPending || !pending.GetBoolean()) return new(reply, null, Elapsed());
                var phase = ReadString(reply, "filterPhase");
                if (IsAdapterStage(phase)) stage = phase;
                else if (reply.TryGetProperty("waitingForMonitorVisit", out var monitor) && monitor.ValueKind == JsonValueKind.True) stage = "waiting-monitor";
                else if (stage is "unknown" or "waiting-monitor") stage = "switching-filter";
                await Task.Delay(120, deadline.Token);
            }
            return LostScope();
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
        catch (OperationCanceledException) when (deadline.IsCancellationRequested)
        {
            return !ownsScope() ? LostScope() : Failed(stage, "poll-deadline", stage == "waiting-monitor" ? "group-filter-interrupted" : "group-filter-unverified");
        }
        catch (TimeoutException)
        {
            return !ownsScope() ? LostScope() : Failed("webview", "webview-response-timeout");
        }
        catch (Exception) when (!cancellationToken.IsCancellationRequested)
        {
            return !ownsScope() ? LostScope() : Failed("webview", "webview-response-failed");
        }
    }

    private static bool TryParseReply(string raw, out JsonElement envelope)
    {
        envelope = default;
        try
        {
            using var document = JsonDocument.Parse(raw);
            if (document.RootElement.ValueKind == JsonValueKind.String)
            {
                using var nested = JsonDocument.Parse(document.RootElement.GetString() ?? string.Empty);
                envelope = nested.RootElement.Clone();
            }
            else envelope = document.RootElement.Clone();
            return envelope.ValueKind == JsonValueKind.Object;
        }
        catch (JsonException) { return false; }
    }

    private static WsGroupFilterFailure AdapterFailure(JsonElement reply, string reason, string stage, int elapsedMs)
    {
        var code = "adapter-rejected";
        string? observation = null;
        if (reply.TryGetProperty("filterFailure", out var detail) && detail.ValueKind == JsonValueKind.Object)
        {
            var proposedStage = ReadString(detail, "stage");
            var proposedCode = ReadString(detail, "code");
            if ((proposedStage, proposedCode) is ("waiting-monitor", "monitor-visit-busy")
                or ("switching-filter", "active-groups-unconfirmed" or "search-editor-unavailable" or "render-not-attested" or "groups-list-still-loading")
                or ("probing-search", "search-editor-unavailable" or "search-no-empty-results" or "search-no-restored-results" or "search-ownership-lost")
                or ("scope", "list-scope-changed" or "document-hidden"))
                (stage, code) = (proposedStage, proposedCode);
            var observed = ReadString(detail, "observation");
            if ((stage, code) == ("switching-filter", "render-not-attested")
                && observed is ("awaiting-all-view" or "filter-selection-unknown" or "other-filter-selected"
                    or "groups-render-unsettled" or "groups-search-observed" or "groups-search-unconfirmed"
                    or "groups-no-visible-candidate" or "groups-search-field-unavailable" or "groups-search-focus-unconfirmed"))
                observation = observed;
        }
        return new("adapter", stage, code, reason, elapsedMs, observation);
    }

    private static bool IsAdapterStage(string stage) => stage is "waiting-monitor" or "switching-filter" or "probing-search" or "verifying-rows" or "scope";

    private static string ReadString(JsonElement value, string property) =>
        value.TryGetProperty(property, out var field) && field.ValueKind == JsonValueKind.String ? field.GetString() ?? string.Empty : string.Empty;
}
