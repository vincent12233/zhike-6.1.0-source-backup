using System.Collections.Concurrent;
using System.Text.Json;
using System.Diagnostics;
using System.Reflection;
using Zhike.Desktop.Services;

if (args.Length != 1) throw new ArgumentException("Explicit repository app resource root required.");
var root = Path.Combine(Path.GetTempPath(), "zhike-stage51-readiness-" + Guid.NewGuid().ToString("N"));
Directory.CreateDirectory(root);
// Poison only this test process, never the machine/user environment. A normal
// host must not turn inherited development toggles into sidecar authority.
var inheritedFlags = new Dictionary<string, string?>();
foreach (var entry in new Dictionary<string, string> {
    ["ZHIKE_FENCING_MODE"] = "isolated", ["ZHIKE_GROUP_MANAGER_MODE"] = "isolated",
    ["ZHIKE_STAGE3_MOCK"] = "1", ["ZHIKE_AI_PIPELINE_MODE"] = "isolated", ["ZHIKE_STAGE4_MOCK"] = "1" })
{
    inheritedFlags[entry.Key] = Environment.GetEnvironmentVariable(entry.Key);
    Environment.SetEnvironmentVariable(entry.Key, entry.Value);
}
var service = new LocalServiceManager(Path.GetFullPath(args[0]), root);
var paused = new PausedContext();
var watch = Stopwatch.StartNew();
Task<LocalServiceInfo> start;
SynchronizationContext.SetSynchronizationContext(paused);
try { start = service.StartAsync(); } finally { SynchronizationContext.SetSynchronizationContext(null); }
// Existing service budget: three 15s health attempts, each with bounded stop;
// this wait covers that budget without providing a UI message pump.
var readyWithoutUiPump = await Task.WhenAny(start, Task.Delay(75000)) == start && start.IsCompletedSuccessfully;
var startupMs = watch.ElapsedMilliseconds;
// Clean up the real isolated sidecar even when reproducing the old defect.
for (var n = 0; n < 400 && !start.IsCompleted; n++) { paused.Drain(); await Task.Delay(25); }
try
{
    if (!start.IsCompletedSuccessfully) throw new Exception("Isolated readiness probe failed to initialize.");
    if (!readyWithoutUiPump) throw new Exception("Sidecar readiness incorrectly depends on a running UI synchronization context.");
    var customers = await service.CreateApiClient().GetCustomersAsync();
    if (customers is null || customers.Count != 0)
        throw new Exception("Desktop API client did not read the empty local workspace.");
    using var authenticated = new HttpClient(new HttpClientHandler { UseProxy = false }) { Timeout = TimeSpan.FromSeconds(5) };
    authenticated.DefaultRequestHeaders.Add("X-Zhike-Api-Token", start.Result.ApiToken);
    foreach (var route in new[] { "api/ws/fencing", "api/ws/ai-pipeline/jobs" })
    {
        using var gateResponse = await authenticated.GetAsync(new Uri(start.Result.BaseAddress, route));
        if (gateResponse.StatusCode != System.Net.HttpStatusCode.NotFound)
            throw new Exception($"Normal host inherited isolated authority at {route}: HTTP {(int)gateResponse.StatusCode}.");
    }
    // Production can read its saved group catalog. This must not grant the
    // isolated mock mutations even when the parent carries both test flags.
    var groupRoute = new Uri(start.Result.BaseAddress, "api/ws/group-manager/groups?accountId=default");
    using var groupResponse = await authenticated.GetAsync(groupRoute);
    using var groups = JsonDocument.Parse(await groupResponse.Content.ReadAsStringAsync());
    if (!groupResponse.IsSuccessStatusCode || groups.RootElement.GetProperty("accountId").GetString() != "default"
        || groups.RootElement.GetProperty("groups").ValueKind != JsonValueKind.Array
        || groups.RootElement.GetProperty("groups").GetArrayLength() != 0)
        throw new Exception("Normal host must expose the empty isolated workspace's saved group catalog.");
    using var groupWrite = await authenticated.PostAsync(groupRoute, new StringContent("{}", System.Text.Encoding.UTF8, "application/json"));
    using var groupWriteResult = JsonDocument.Parse(await groupWrite.Content.ReadAsStringAsync());
    if (groupWrite.StatusCode != System.Net.HttpStatusCode.MethodNotAllowed
        || groupWriteResult.RootElement.GetProperty("code").GetString() != "GROUP_MANAGER_WRITE_DISABLED")
        throw new Exception("Normal host inherited isolated mock group-write authority.");
    using var healthResponse = await authenticated.GetAsync(new Uri(start.Result.BaseAddress, "api/health"));
    using var health = JsonDocument.Parse(await healthResponse.Content.ReadAsStringAsync());
    if (!healthResponse.IsSuccessStatusCode || health.RootElement.GetProperty("databaseStatus").GetString() != "queryable"
        || health.RootElement.GetProperty("workerStatus").GetString() != "unknown"
        || health.RootElement.GetProperty("databaseCheck").GetString() != "schema-read"
        || health.RootElement.GetProperty("sidecarStatus").GetString() != "running"
        || health.RootElement.TryGetProperty("instanceProof", out _))
        throw new Exception("Health must distinguish a successful SQLite query from integrity and unobserved Worker liveness.");
    using var unauthenticated = new HttpClient(new HttpClientHandler { UseProxy = false }) { Timeout = TimeSpan.FromSeconds(5) };
    await VerifyHealthProofAsync(unauthenticated, start.Result, GetOwnedSidecar(service).Id);
    using var invalidStop = new HttpRequestMessage(HttpMethod.Post, new Uri(start.Result.BaseAddress, "api/shutdown"));
    invalidStop.Headers.Add("X-Zhike-Shutdown-Token", start.Result.ApiToken);
    using var rejected = await unauthenticated.SendAsync(invalidStop);
    if (rejected.StatusCode != System.Net.HttpStatusCode.Unauthorized || !service.IsRunning) throw new Exception("Shutdown authorization boundary regression.");
    using var cancelled = new CancellationTokenSource(); cancelled.Cancel();
    var cancellationPropagated = false;
    try { await service.StopAsync(cancelled.Token); } catch (OperationCanceledException) { cancellationPropagated = true; }
    if (!cancellationPropagated || !service.IsRunning) throw new Exception("Caller cancellation was swallowed or stopped an unrequested process.");
    var owned = GetOwnedSidecar(service);
    using var observed = Process.GetProcessById(owned.Id);
    _ = observed.SafeHandle;
    await service.StopAsync();
    if (!observed.HasExited || observed.ExitCode != 0) throw new Exception("Sidecar failed authenticated graceful shutdown.");
    await VerifyCancelledStartupAsync(Path.GetFullPath(args[0]), Path.Combine(root, "cancelled-start"));
    await VerifyUnexpectedSidecarExitAsync(Path.GetFullPath(args[0]), Path.Combine(root, "abrupt-exit"));
    await VerifyStartupDiagnosisAsync(Path.GetFullPath(args[0]), Path.Combine(root, "startup-diagnosis"));
    Console.WriteLine(JsonSerializer.Serialize(new { ok = true, inheritedIsolationRejected = true, productionGroupReadsAvailable = true, mockGroupWritesRejected = true, healthScopeTruthful = true, healthProofBoundToOwnedProcess = true, concurrentLifecycleRetiredStaleHealth = true, readyWithoutUiPump, cancellationPropagated, unauthorizedShutdownRejected = true, authenticatedGracefulShutdown = true, exitCode = observed.ExitCode, cancelledStartAndRestartRetired = true, unexpectedSidecarExitRecovered = true, earlyStartupFailuresDiagnosed = true, startupMs, productionOpened = false, pendingUiCallbacks = paused.Count }));
}
finally {
    foreach (var entry in inheritedFlags) Environment.SetEnvironmentVariable(entry.Key, entry.Value);
    await service.DisposeAsync(); Directory.Delete(root, recursive: true);
}

static async Task VerifyHealthProofAsync(HttpClient client, LocalServiceInfo info, int childProcessId)
{
    const string nonce = "00112233445566778899aabbccddeeff";
    const string secondNonce = "ffeeddccbbaa99887766554433221100";
    const string proofVector = "4984df3cbad81145a07da5ffd244ff6898de06af2f26bcc7c89114a6ed391255";
    const string testKey = "synthetic-health-test-key";

    if (!LocalServiceManager.ProofMatches(testKey, 1729, nonce, "6.1.0", proofVector)
        || LocalServiceManager.ProofMatches(testKey, 1730, nonce, "6.1.0", proofVector)
        || LocalServiceManager.ProofMatches(testKey, 1729, secondNonce, "6.1.0", proofVector)
        || LocalServiceManager.ProofMatches(testKey, 1729, nonce, "6.0.0", proofVector)
        || LocalServiceManager.ProofMatches(testKey, 1729, nonce, "6.1.0", new string('z', 64))
        || LocalServiceManager.ProofMatches(testKey, 1729, nonce, "6.1.0", null))
        throw new Exception("Readiness proof did not bind the challenge, version and child identity.");

    async Task<string?> ReadProofAsync(string challenge)
    {
        using var request = new HttpRequestMessage(HttpMethod.Get, new Uri(info.BaseAddress, "api/health"));
        request.Headers.Add("X-Zhike-Health-Nonce", challenge);
        using var response = await client.SendAsync(request);
        response.EnsureSuccessStatusCode();
        using var payload = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
        return payload.RootElement.TryGetProperty("instanceProof", out var proof) ? proof.GetString() : null;
    }

    var first = await ReadProofAsync(nonce);
    var second = await ReadProofAsync(secondNonce);
    if (first == second || !LocalServiceManager.ProofMatches(info.ApiToken, childProcessId, nonce, "6.1.0", first)
        || !LocalServiceManager.ProofMatches(info.ApiToken, childProcessId, secondNonce, "6.1.0", second)
        || await ReadProofAsync(nonce + " " + secondNonce) is not null)
        throw new Exception("Owned sidecar readiness did not return the expected proof for each well formed challenge.");
}

static async Task VerifyStartupDiagnosisAsync(string resourceRoot, string dataRoot)
{
    static async Task AssertFaultAsync(string resources, string data, LocalServiceStartupFailure expected)
    {
        await using var faulted = new LocalServiceManager(resources, data);
        try { await faulted.StartAsync(); }
        catch (InvalidOperationException) when (faulted.StartupFailure == expected && !faulted.IsRunning) { return; }
        throw new Exception("Sidecar startup failure did not retain its exact bounded reason and observed child status.");
    }

    await AssertFaultAsync(Path.Combine(dataRoot, "missing-resources"), Path.Combine(dataRoot, "missing-data"), new("resource-missing"));

    var fixture = Path.Combine(dataRoot, "exit-resources");
    Directory.CreateDirectory(fixture);
    File.Copy(Path.Combine(resourceRoot, "node.exe"), Path.Combine(fixture, "node.exe"));
    await File.WriteAllTextAsync(Path.Combine(fixture, "server.mjs"), "process.exit(29);\n");
    await AssertFaultAsync(fixture, Path.Combine(dataRoot, "exit-data"), new("early-exit", 29));
}

static async Task VerifyUnexpectedSidecarExitAsync(string resourceRoot, string dataRoot)
{
    await using var service = new LocalServiceManager(resourceRoot, dataRoot);
    using var budget = new CancellationTokenSource(TimeSpan.FromSeconds(40));
    var ready = await service.StartAsync(budget.Token);
    var account = new WsAccountRequest("synthetic-sidecar-restart", "Synthetic restart fixture");
    using var beforeCrash = service.CreateApiClient();
    var committed = await beforeCrash.UpsertWsAccountAsync(account, budget.Token);
    if (committed?.Id != account.Id) throw new Exception("The isolated crash test could not commit its synthetic account.");

    var owned = GetOwnedSidecar(service);
    owned.Kill(entireProcessTree: true);
    await owned.WaitForExitAsync(budget.Token);
    if (service.IsRunning || await service.HealthAsync(budget.Token))
        throw new Exception("A terminated sidecar was still reported healthy.");

    var recovered = await service.RestartAsync(budget.Token);
    if (!service.IsRunning || service.Info != recovered || recovered.ApiToken != ready.ApiToken
        || !await service.HealthAsync(budget.Token))
        throw new Exception("Sidecar restart did not restore the owned, authenticated health endpoint.");
    using var afterCrash = service.CreateApiClient();
    var accounts = await afterCrash.GetWsAccountsAsync(budget.Token);
    if (accounts?.Count(item => item.Id == account.Id) != 1)
        throw new Exception("Committed synthetic account was lost or duplicated after abrupt exit and restart.");
    await service.StopAsync(budget.Token);
}

static Process GetOwnedSidecar(LocalServiceManager service)
    => (Process?)typeof(LocalServiceManager).GetField("_process", BindingFlags.Instance | BindingFlags.NonPublic)!.GetValue(service)
        ?? throw new Exception("Owned process missing.");

static async Task VerifyCancelledStartupAsync(string resourceRoot, string dataRoot)
{
    using var paused = new PauseNextHealthHandler();
    await using var service = new LocalServiceManager(resourceRoot, dataRoot);
    // The linked production service still owns a real Node child and its
    // isolated data directory. Hold only the first health request so cancellation
    // is deterministic even when the local fixture starts quickly.
    var httpField = typeof(LocalServiceManager).GetField("_http", BindingFlags.Instance | BindingFlags.NonPublic)!;
    var defaultClient = (HttpClient)httpField.GetValue(service)!;
    httpField.SetValue(service, new HttpClient(paused, disposeHandler: false) { Timeout = TimeSpan.FromSeconds(30) });
    defaultClient.Dispose();

    await CancelDuringHealthAsync(service, paused, restart: false);
    await service.StartAsync();
    await CancelDuringHealthAsync(service, paused, restart: true);
    await service.StartAsync();
    var crashed = GetOwnedSidecar(service);
    crashed.Kill(entireProcessTree: true);
    await crashed.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(10));
    await CancelDuringHealthAsync(service, paused, restart: false);
    var ready = await service.StartAsync();
    if (!service.IsRunning || service.Info != ready || !await service.HealthAsync())
        throw new Exception("A fresh start after cancelled readiness did not reach health.");
    var completedHealth = paused.PauseNextResponse();
    var pendingHealth = service.HealthAsync();
    try
    {
        await completedHealth.WaitAsync(TimeSpan.FromSeconds(10));
        await service.StopAsync();
        var concurrentStarts = await Task.WhenAll(service.StartAsync(), service.StartAsync());
        if (concurrentStarts[0] != concurrentStarts[1] || !await service.HealthAsync())
            throw new Exception("Concurrent requests did not share one healthy sidecar startup.");
    }
    finally { paused.ReleaseResponse(); }
    if (await pendingHealth || !paused.HeldResponseDelivered || !service.IsRunning)
        throw new Exception("A delayed health response accepted the retired sidecar after restart.");
    await Task.WhenAll(service.StopAsync(), service.StopAsync());
    if (service.IsRunning || service.Info is not null || File.Exists(Path.Combine(dataRoot, ".workbench.lock")))
        throw new Exception("Concurrent owners did not observe a clean shutdown.");
}

static async Task CancelDuringHealthAsync(LocalServiceManager service, PauseNextHealthHandler handler, bool restart)
{
    using var cancelled = new CancellationTokenSource();
    var enteredHealth = handler.PauseNextRequest();
    var start = restart ? service.RestartAsync(cancelled.Token) : service.StartAsync(cancelled.Token);
    await enteredHealth.WaitAsync(TimeSpan.FromSeconds(10));
    var owned = GetOwnedSidecar(service);
    using var observed = Process.GetProcessById(owned.Id);
    _ = observed.SafeHandle;
    var advertisedWhileWaiting = service.IsRunning || service.Info is not null;
    var shutdownsBeforeCancellation = handler.ShutdownRequests;
    cancelled.Cancel();
    try { await start.WaitAsync(TimeSpan.FromSeconds(12)); }
    catch (OperationCanceledException) when (cancelled.IsCancellationRequested)
    {
        if (!observed.HasExited || service.IsRunning || service.Info is not null || advertisedWhileWaiting
            || handler.ShutdownRequests != shutdownsBeforeCancellation)
            throw new Exception($"Cancelled {(restart ? "restart" : "start")} left an owned child alive or advertised its unvalidated endpoint.");
        return;
    }
    throw new Exception($"Cancelled {(restart ? "restart" : "start")} did not propagate caller cancellation.");
}

sealed class PauseNextHealthHandler() : DelegatingHandler(new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false })
{
    private TaskCompletionSource? _pending;
    private readonly TaskCompletionSource _responseReady = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource _releaseResponse = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private int _holdResponse;
    private int _shutdownRequests;
    public bool HeldResponseDelivered { get; private set; }
    public int ShutdownRequests => Volatile.Read(ref _shutdownRequests);

    public Task PauseNextRequest()
    {
        var entered = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        if (Interlocked.CompareExchange(ref _pending, entered, null) is not null)
            throw new InvalidOperationException("A controlled health request is already armed.");
        return entered.Task;
    }

    public Task PauseNextResponse()
    {
        Interlocked.Exchange(ref _holdResponse, 1);
        return _responseReady.Task;
    }

    public void ReleaseResponse() => _releaseResponse.TrySetResult();

    protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken cancellationToken)
    {
        var health = request.Method == HttpMethod.Get && request.RequestUri?.AbsolutePath == "/api/health";
        if (request.Method == HttpMethod.Post && request.RequestUri?.AbsolutePath == "/api/shutdown")
            Interlocked.Increment(ref _shutdownRequests);
        if (health && (request.Headers.Contains("X-Zhike-Api-Token") || request.Headers.Contains("X-Zhike-Shutdown-Token")))
            throw new Exception("Readiness must never transmit a reusable token.");
        if (health && Interlocked.Exchange(ref _pending, null) is { } entered)
        {
            entered.SetResult();
            await Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken);
        }
        if (health && Interlocked.Exchange(ref _holdResponse, 0) == 1)
        {
            var response = await base.SendAsync(request, cancellationToken);
            try
            {
                await response.Content.LoadIntoBufferAsync(cancellationToken);
                _responseReady.SetResult();
                await _releaseResponse.Task.WaitAsync(cancellationToken);
                HeldResponseDelivered = true;
            }
            catch { response.Dispose(); throw; }
            return response;
        }
        return await base.SendAsync(request, cancellationToken);
    }
}

sealed class PausedContext : SynchronizationContext
{
    private readonly ConcurrentQueue<(SendOrPostCallback callback, object? state)> queue = new();
    public int Count => queue.Count;
    public override void Post(SendOrPostCallback callback, object? state) => queue.Enqueue((callback, state));
    public void Drain() { while (queue.TryDequeue(out var item)) item.callback(item.state); }
}
namespace Zhike.Desktop { public static class App { public static LocalServiceManager? LocalService => null; } }
