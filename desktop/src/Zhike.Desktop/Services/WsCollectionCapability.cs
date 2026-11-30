using System.Text.Json.Serialization;

namespace Zhike.Desktop.Services;

/// <summary>
/// Background collection uses a separately authenticated, account-scoped
/// WebView. Foreground login never grants collector authentication.
/// </summary>
public sealed class WsCollectionCapability
{
    public WsCollectionCapability(string purpose)
    {
        Purpose = purpose;
    }

    public static WsCollectionCapability Current { get; } = new("ordinary");
    [JsonPropertyName("purpose")] public string Purpose { get; }
    [JsonPropertyName("collectorBoard")] public bool CollectorBoard => Purpose == WsAccountPurpose.Ordinary;
    public const string ErrorCode = "COLLECTION_CAPABILITY_BLOCKED";
    public const string HistoryUnsupportedCode = "WS_UNOPENED_HISTORY_UNSUPPORTED";
    public const string HistoryUnsupportedReason = "当前不支持采集未打开私聊的消息。可手动采集您已打开的一对一聊天中可见的消息。";
    [JsonPropertyName("state")] public string State => BackgroundCollection ? "available" : "blocked";
    [JsonPropertyName("code")] public string Code => BackgroundCollection ? "COLLECTION_INDEPENDENT_SESSION" : ErrorCode;
    [JsonPropertyName("provider")] public string Provider => "native-independent-session";
    [JsonPropertyName("protocolVersion")] public int ProtocolVersion => 1;
    [JsonPropertyName("reason")] public string Reason => Purpose == "ordinary"
        ? "独立会话仅同步已渲染的私聊列表。" + HistoryUnsupportedReason
        : "后台采集使用独立会话，请打开采集登录并单独扫码；前台聊天保持独立。";
    [JsonPropertyName("backgroundCollection")] public bool BackgroundCollection => Purpose is "ordinary" or "group-monitor";
    [JsonPropertyName("automaticHistory")] public bool AutomaticHistory => false;
    [JsonPropertyName("discoveryCoverage")] public string DiscoveryCoverage => Purpose == "ordinary" ? "rendered-list-only" : string.Empty;
    [JsonPropertyName("groupMonitoring")] public bool GroupMonitoring => Purpose == "group-monitor";
    [JsonPropertyName("automaticAi")] public bool AutomaticAi => false;
    [JsonPropertyName("foregroundFallback")] public bool ForegroundFallback => false;
    [JsonPropertyName("manualVisibleImport")] public bool ManualVisibleImport => Purpose == "ordinary";

    public static InvalidOperationException Denied()
        => new($"{ErrorCode}: 不支持复制认证会话，请使用独立采集登录。");

}
