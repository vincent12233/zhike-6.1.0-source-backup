using System.Text.Json;
using Zhike.Desktop.Services;

await GroupMonitorHost.Run();

partial class GroupMonitorHost
{
    private readonly FakeApi _api = new();
    private readonly Dictionary<string, JsonElement> _wsCollectorMonitor = new();
    private readonly Dictionary<string, JsonElement> _wsCollectorMonitorStatus = new();
    private readonly HashSet<string> _wsCollectorMonitorRunning = new();
    private int commandCalls;
    private bool commandSucceeds = true;
    private Task<BridgeResponse> ExecuteCollectorCommandAsync(string requestId, string accountId, string script, CancellationToken token)
    {
        commandCalls++;
        Check(accountId == "monitor-a", "exact account survives the native bridge");
        return Task.FromResult(commandSucceeds ? BridgeResponse.Success(requestId, "1")
            : BridgeResponse.Failure(requestId, "1", "COLLECTOR_NOT_READY", "synthetic denial"));
    }
    private Task<BridgeResponse> Configure(int count, string account = "monitor-a")
    {
        _api.Profile = JsonSerializer.SerializeToElement(new { profile = new { accountId = account, pollIntervalSec = 45, enabled = true,
            targets = Enumerable.Range(0, count).Select(index => new { id = $"target-{index}", groupJid = $"120363{index}@g.us", enabled = true, targetGrantEpoch = 9 }) } });
        return ConfigureGroupMonitorAsync("request", "monitor-a", JsonSerializer.SerializeToElement(new { profileId = "profile-a" }), CancellationToken.None);
    }
    private static void Check(bool condition, string message) { if (!condition) throw new Exception(message); }
    public static async Task Run()
    {
        var host = new GroupMonitorHost();
        var cold = host.GroupMonitorRuntimeStatusFor("monitor-a", false);
        Check(GetBool(cold, "recoveryRequired") && StringValue(cold, "status") == "recovery-required" && GetInt(cold, "scheduledTargetCount") == 0, "cold host cannot imply automatic recovery");
        Check((await host.Configure(500)).Ok && host._wsCollectorMonitor["monitor-a"].GetProperty("targets").GetArrayLength() == 500, "the boundary must schedule all 500 targets without truncation");
        host._wsCollectorMonitorRunning.Add("monitor-a");
        host._wsCollectorMonitorStatus["monitor-a"] = JsonSerializer.SerializeToElement(new { status = "running", scheduledTargetCount = 500, targets = new[] { new { targetId = "target-0", coverage = "not-observed" } } });
        var previousConfig = host._wsCollectorMonitor["monitor-a"].GetRawText();
        var live = host.GroupMonitorRuntimeStatusFor("monitor-a", true);
        Check(GetInt(live, "configuredTargetCount") == 500 && GetInt(live, "scheduledTargetCount") == 500 && GetInt(live, "estimatedCycleSec") == 22500 && !GetBool(live, "recoveryRequired"), "a 500-group round is at least 6h15m at 45 seconds per target");
        var rejected = await host.Configure(501);
        Check(!rejected.Ok && rejected.ErrorCode == "GROUP_MONITOR_TARGET_LIMIT" && host.commandCalls == 1
            && host._wsCollectorMonitor["monitor-a"].GetRawText() == previousConfig
            && host.GroupMonitorRuntimeStatusFor("monitor-a", true).GetRawText() == live.GetRawText(), "over-capacity input must leave configuration and live scheduling untouched");
        Check(!(await host.Configure(2, "monitor-b")).Ok && host.commandCalls == 1, "foreign profile cannot be configured");
        host.commandSucceeds = false;
        Check(!(await host.Configure(2)).Ok && host._wsCollectorMonitor["monitor-a"].GetRawText() == previousConfig, "collector denial cannot replace the prior config");
        var paused = host.GroupMonitorRuntimeStatusFor("monitor-a", false);
        Check(GetInt(paused, "scheduledTargetCount") == 0 && GetInt(paused, "estimatedCycleSec") == 0
            && paused.GetProperty("targets").GetArrayLength() == 0, "stopped collector cannot report old coverage as current scheduling");
        host.commandSucceeds = true;
        Check((await host.Configure(2)).Ok && !host._wsCollectorMonitorStatus.ContainsKey("monitor-a")
            && GetInt(host.GroupMonitorRuntimeStatusFor("monitor-a", true), "scheduledTargetCount") == 0, "new configuration waits for a new matching heartbeat");
        Console.WriteLine("group monitor configuration: 8 production cases passed");
    }
}

sealed class FakeApi
{
    public JsonElement Profile { get; set; }
    public Task<RawApiResponse> SendJsonAsync(string path, HttpMethod method, CancellationToken cancellationToken)
        => Task.FromResult(new RawApiResponse(true, 200, "ok", Profile));
}
static class DesktopBridgeService { public const string CurrentVersion = "1"; }
