using System.Text.Json;
using Zhike.Desktop.Services;

await QueueHost.RunCases();

// Only external queue and authority I/O are controlled. The handoff method,
// capture DTOs and acknowledgement state compile from production sources.
partial class QueueHost
{
    private readonly ApiClient _api = new();
    private readonly ControlledQueue _wsQueue = new();
    private readonly WsCaptureProducer producer = new();
    private readonly WsVisibleIncrementalCaptureState state;
    private bool owns = true;
    private int revoked;
    private int durableNotifications;
    private QueueHost() { state = new("ordinary", "919900000001@s.whatsapp.net", producer.SessionId); }
    private sealed class WsCaptureProducer
    {
        public string SessionId { get; } = Guid.NewGuid().ToString("N");
        public Dictionary<WsCaptureScopeDto, WsCaptureAuthorityDto> Authorities { get; } = new();
    }
    private static JsonElement Payload => JsonSerializer.SerializeToElement(new
    {
        messages = new[] { new { externalMessageId = "message-1", direction = "in", body = "original", order = 1,
            timestampText = "10:00", directionSource = "bubble", bodyAttribution = "peer-plain-body" } }
    });
    private Task<BridgeResponse> Capture() => QueueVisibleWsCaptureAsync("request", state.AccountId, state.ConversationKey,
        Payload, producer, () => owns, CancellationToken.None,
        reserve: packetId => { Check(state.Queued(packetId, "fingerprint"), "reserve exactly one pending packet"); },
        queued: () => { durableNotifications++; });
    private Task FlushWsQueueAsync(CancellationToken token = default, bool waitForTurn = false) => Task.CompletedTask;
    private Task<bool> HasPendingWsCaptureScopeAsync(WsCaptureScopeDto scope, CancellationToken token) => Task.FromResult(false);
    private Task RevokeWsCaptureAuthoritiesAsync(IEnumerable<KeyValuePair<WsCaptureScopeDto, WsCaptureAuthorityDto>> authorities)
    { revoked += authorities.Count(); return Task.CompletedTask; }
    private static string StringValue(JsonElement value, string key) => RawStringValue(value, key).Trim();
    private static string RawStringValue(JsonElement value, string key)
        => value.TryGetProperty(key, out var row) && row.ValueKind == JsonValueKind.String ? row.GetString() ?? "" : "";
    private static long GetLong(JsonElement value, string key)
        => value.TryGetProperty(key, out var row) && row.TryGetInt64(out var result) ? result : 0;
    private static void Check(bool condition, string message)
    { if (!condition) throw new InvalidOperationException(message); }

    public static async Task RunCases()
    {
        var early = new QueueHost();
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var continuation = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var reservedBeforePersistence = false;
        var acknowledgedBeforeContinuation = false;
        early._wsQueue.OnEnqueue = async request =>
        {
            reservedBeforePersistence = early.state.PendingPacketId == request.PacketId;
            acknowledgedBeforeContinuation = early.state.Commit(request.SessionId!, request.PacketId!, true, 1, DateTimeOffset.UtcNow);
            entered.SetResult();
            await continuation.Task;
        };
        var capture = early.Capture();
        await entered.Task.WaitAsync(TimeSpan.FromSeconds(5));
        Check(reservedBeforePersistence && acknowledgedBeforeContinuation, "reserve packet before persistence so an early exact receipt commits");
        Check(early.durableNotifications == 0, "durable publication awaits queue completion");
        continuation.SetResult();
        Check((await capture).Ok && early.state.Accepted == 1 && early.state.PendingPacketId == "", "early ACK stays committed");
        Check(!early.state.ShouldQueue("fingerprint") && early.durableNotifications == 1, "same snapshot stays deduplicated");

        var authority = new QueueHost();
        var acquired = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var releaseAuthority = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        authority._api.BeforeAcquire = async () => { acquired.SetResult(); await releaseAuthority.Task; };
        var acquiring = authority.Capture();
        await acquired.Task.WaitAsync(TimeSpan.FromSeconds(5));
        authority.owns = false;
        releaseAuthority.SetResult();
        Check(!(await acquiring).Ok && authority.revoked == 1 && authority._wsQueue.Enqueues == 0,
            "authority acquired after context loss is revoked before enqueue");

        var lost = new QueueHost();
        lost._wsQueue.OnEnqueue = _ => { lost.owns = false; lost.state.Stop("context changed"); return Task.CompletedTask; };
        Check(!(await lost.Capture()).Ok && lost.revoked == 1 && lost.producer.Authorities.Count == 0,
            "context lost while persisting revokes only its capture authority");
        Check(lost.durableNotifications == 0 && lost.state.PendingPacketId == "", "late queue completion does not restart capture");

        var failed = new QueueHost();
        failed._wsQueue.OnEnqueue = _ => throw new IOException("synthetic queue persistence failure");
        Check(!(await failed.Capture()).Ok && failed.state.LastCommittedAt is null && failed.durableNotifications == 0,
            "failed persistence cannot advance committed watermark or publish durable status");

        var manual = new QueueHost();
        var response = await manual.QueueVisibleWsCaptureAsync("manual", manual.state.AccountId, manual.state.ConversationKey,
            Payload, manual.producer, () => true, CancellationToken.None);
        Check(response.Ok && manual._wsQueue.Enqueues == 1, "existing manual caller works without reservation callbacks");
        Console.WriteLine("visible capture queue: 5 production handoff cases passed");
    }
}

sealed class ControlledQueue
{
    public int Enqueues;
    public Func<WsIngestBatchRequestDto, Task> OnEnqueue = _ => Task.CompletedTask;
    public Task EnqueueAsync(string route, WsIngestBatchRequestDto request, CancellationToken token)
    { Enqueues++; return OnEnqueue(request); }
}
sealed class ApiClient
{
    public const string AuthenticatedWsCaptureProtocol = "test-only-protocol";
    public Func<Task> BeforeAcquire = () => Task.CompletedTask;
    public async Task<WsCaptureAuthorityDto> AcquireWsCaptureAuthorityAsync(WsCaptureScopeDto scope, CancellationToken token)
    {
        await BeforeAcquire();
        return new(scope.AccountId, scope.ModulePurpose, scope.Kind, scope.ConversationKey, scope.SessionId, 1);
    }
    // Payload validation itself is exercised by the real Sidecar/ApiClient
    // suites. This fixture controls ordering of already-valid capture data.
    public static void ValidateWsCaptureBatch(WsIngestBatchRequestDto request, bool allowUnregisteredScan) { }
}
static class DesktopBridgeService { public const string CurrentVersion = "6.0"; }
static class WsAccountPurpose { public const string Ordinary = "ordinary"; }
