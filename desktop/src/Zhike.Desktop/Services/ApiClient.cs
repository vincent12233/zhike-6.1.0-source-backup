using System.Net.Http.Json;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;

namespace Zhike.Desktop.Services;

public sealed record HealthDto(string AppVersion, int SchemaVersion, string DatabaseStatus, string WorkerStatus);
public sealed record CustomerDto(string Id, string Name, string Phone, string Country, string Language, string Source, string Stage, string Status, string IntentLevel, string Occupation, int? Age, string Budget, string ProductInterest, string Notes, string AiSummary, DateTimeOffset UpdatedAt);
public sealed record BusinessRecordDto(string Id, string CustomerId, string RecordType, string ProductCode, string Direction, string? RegisteredAt, string? BusinessDate, string? NextFollowupAt, string Channel, string Status, string VipCode, string Note, string BusinessKey, DateTimeOffset UpdatedAt);
public sealed record WsAccountDto(string Id, string DisplayName, string Status, DateTimeOffset? LastSeen, string? RuntimeStatus = null, DateTimeOffset? UpdatedAt = null, string? LastKnownStatus = null, string Purpose = "ordinary", bool Enabled = true, WsNativeAccountSettings? Settings = null);
public sealed record FollowupDto(string Id, string CustomerId, string ReasonKey, string Title, string Detail, DateTimeOffset? DueAt, string Priority, string State);
public sealed record AiJobDto(string Id, string JobType, string State, int Attempts, DateTimeOffset AvailableAt, string LastError, DateTimeOffset UpdatedAt);
public sealed record AiPipelineLeaseDto(string ScopeKey, string LeaseId, string OwnerId, long FencingToken);
public sealed record AiPipelineRequestResult(bool Ok, int StatusCode, JsonElement? Data, string Message);
public sealed record WsAccountRequest(string Id, string DisplayName, string Status = "未连接", string Purpose = "ordinary");
public sealed record WsMessageEnvelopeDto(
    string ConnectorId,
    string AccountId,
    string ConversationKey,
    string? ExternalMessageId,
    DateTimeOffset? SentAt,
    string Direction,
    string Body,
    bool PreviewOnly,
    DateTimeOffset ObservedAt,
    string? Cursor = null,
    long Order = 0,
    string TimestampText = "",
    string TimestampSource = "",
    string LegacyExternalMessageId = "",
    string DirectionSource = "",
    string ConversationType = "",
    bool VipGroup = false,
    string SenderId = "",
    string SenderName = "",
    string SenderPhone = "",
    string SenderIdentitySource = "",
    bool SenderIdentityTrusted = false,
    string BodyAttribution = "", string PreviousQuestionExternalId = "");
// Checkpoints are list-level observations. Optional preview/time/unread fields
// let a virtualized WS list update the conversation summary without creating a
// fake message row; old callers that only send identity/cursor remain valid.
public sealed record WsCheckpointDto(
    string AccountId,
    string ConversationKey,
    string Cursor,
    string LastMessageFingerprint,
    DateTimeOffset UpdatedAt,
    string DisplayName = "",
    string LastMessagePreview = "",
    string LastMessageAt = "",
    int? UnreadCount = null,
    string Coverage = "",
    bool HistoryLoaded = false,
    string CollectionStatus = "",
    int HistoryMessageCount = 0,
    int DirectionVersion = 0,
    int DirectionUnresolvedCount = 0,
    string ConversationType = "",
    bool? IsGroup = null,
    bool VipGroup = false,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? AdapterId = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] int AdapterVersion = 0,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? IdentityEvidence = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool ExplicitDirectoryRead = false);
public sealed record WsGroupMembershipEventDto(
    string AccountId,
    string ProfileId,
    string TargetId,
    string GroupJid,
    string MemberId,
    string MemberPhone,
    string Type,
    DateTimeOffset? EventAt = null,
    DateTimeOffset? ObservedAt = null,
    string SourceEventId = "",
    double Confidence = 0,
    string Source = "ws-native",
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? MemberName = null,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingNull)] string? MemberRole = null)
{
    internal static (string? Name, string? Role) ReadRosterFields(JsonElement row, string eventType)
    {
        if (eventType != "observed" || row.ValueKind != JsonValueKind.Object) return (null, null);
        var name = row.TryGetProperty("memberName", out var nameField) && nameField.ValueKind == JsonValueKind.String
            ? nameField.GetString()?.Trim() : null;
        var role = row.TryGetProperty("memberRole", out var roleField) && roleField.ValueKind == JsonValueKind.String
            ? roleField.GetString() : null;
        if (name is not { Length: > 0 and <= 120 } || name.Any(char.IsControl)) name = null;
        return (name, role is "member" or "admin" or "owner" ? role : null);
    }
}
public sealed record WsIngestBatchRequestDto(
    string Protocol,
    string ConnectorId,
    string AccountId,
    DateTimeOffset CapturedAt,
    string Scope,
    IReadOnlyList<WsMessageEnvelopeDto> Messages,
    IReadOnlyList<WsCheckpointDto> Checkpoints,
    IReadOnlyList<WsGroupMembershipEventDto>? GroupEvents = null,
    string? ModulePurpose = null,
    string? Kind = null,
    string? ConversationKey = null,
    string? SessionId = null,
    long AuthorityEpoch = 0,
    string? ScanId = null,
    long ScanOrdinal = 0,
    string? PacketId = null,
    int ChunkIndex = 0,
    int ChunkCount = 1,
    bool Final = true,
    string? ProfileId = null,
    string? TargetId = null,
    long TargetGrantEpoch = 0);
public sealed record WsCaptureScopeDto(string AccountId, string ModulePurpose, string Kind, string ConversationKey,
    string SessionId, string? ProfileId = null, string? TargetId = null, long TargetGrantEpoch = 0);
public sealed record WsCaptureAuthorityDto(string AccountId, string ModulePurpose, string Kind, string ConversationKey,
    string SessionId, long AuthorityEpoch, string? ProfileId = null, string? TargetId = null, long TargetGrantEpoch = 0);
public sealed record WsCaptureScanDto(string AccountId, string ModulePurpose, string Kind, string ConversationKey,
    string SessionId, long AuthorityEpoch, string ScanId, long ScanOrdinal);
public sealed record WsCaptureReceiptDto(string AccountId, string ModulePurpose, string Kind, string ConversationKey,
    string SessionId, long AuthorityEpoch, string ScanId, long ScanOrdinal, string PacketId, int ChunkIndex,
    int Watermark, bool Complete, int Accepted, int Deduplicated, IReadOnlyList<string> AcknowledgedEventIds, bool Historical = false);
public sealed record WsIngestBatchResponseDto(int Accepted, int Deduplicated, IReadOnlyList<string> MessageIds,
    DateTimeOffset ProcessedAt, WsCaptureReceiptDto? Receipt = null, bool Replay = false);
public sealed class WsCaptureRequestException(string code, System.Net.HttpStatusCode statusCode)
    : HttpRequestException("WS 采集请求未获本机数据服务确认。", null, statusCode)
{
    public string Code { get; } = code;
}

public sealed class ApiClient(HttpClient http) : IDisposable
{
    public const string AuthenticatedWsCaptureProtocol = "zhike.ws.ingest.batch.v2";
    private static readonly JsonSerializerOptions JsonOptions = new(JsonSerializerDefaults.Web);
    private string? _sessionToken;
    private string? _captureToken;
    /// <summary>
    /// True when this client talks to the bundled loopback SQLite sidecar.
    /// The local sidecar intentionally exposes a small, non-versioned route
    /// set; the desktop build has no remote-server fallback.
    /// </summary>
    public bool IsLocalSidecar { get; private set; }

    public void Dispose()
    {
        http.Dispose();
        GC.SuppressFinalize(this);
    }

    public void ConfigureLocalSidecar() => IsLocalSidecar = true;

    public static ApiClient? TryCreateFromEnvironment()
    {
        // Native fallback pages use the same loopback SQLite service as the
        // WebView shell.  Do not return null merely because the old remote
        // connection profile is absent; that was the source of blank native
        // pages and misleading "未配置服务器" errors after the local-only
        // migration.
        if (Zhike.Desktop.App.LocalService?.IsRunning == true)
            return Zhike.Desktop.App.LocalService.CreateApiClient();
        return null;
    }

    public void SetSessionToken(string? token)
    {
        _sessionToken = string.IsNullOrWhiteSpace(token) ? null : token.Trim();
        http.DefaultRequestHeaders.Authorization = string.IsNullOrWhiteSpace(_sessionToken)
            ? null
            : new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", _sessionToken);
        // The local SQLite sidecar uses a per-launch loopback token rather
        // than a generic bearer credential. Keep Authorization for legacy
        // compatibility, but always send the explicit sidecar header too.
        http.DefaultRequestHeaders.Remove("X-Zhike-Api-Token");
        if (!string.IsNullOrWhiteSpace(_sessionToken))
            http.DefaultRequestHeaders.TryAddWithoutValidation("X-Zhike-Api-Token", _sessionToken);
    }

    public string? SessionToken => _sessionToken;
    internal void SetCaptureToken(string token) => _captureToken = token;

    public async Task<RawApiResponse> SendJsonAsync(
        string path,
        HttpMethod method,
        JsonElement? payload = null,
        CancellationToken cancellationToken = default,
        IReadOnlyDictionary<string, string>? headers = null,
        byte[]? rawBody = null)
    {
        try
        {
            using var request = new HttpRequestMessage(method, path);
            if (rawBody is not null && method != HttpMethod.Get && method != HttpMethod.Head)
                request.Content = new ByteArrayContent(rawBody);
            else if (payload.HasValue && method != HttpMethod.Get && method != HttpMethod.Head)
                request.Content = JsonContent.Create(payload.Value, options: JsonOptions);
            if (headers is not null)
                foreach (var header in headers)
                    if (!request.Headers.TryAddWithoutValidation(header.Key, header.Value))
                        request.Content?.Headers.TryAddWithoutValidation(header.Key, header.Value);
            using var response = await http.SendAsync(request, cancellationToken);
            var text = await response.Content.ReadAsStringAsync(cancellationToken);
            JsonElement? data = null;
            if (!string.IsNullOrWhiteSpace(text))
            {
                try { data = JsonDocument.Parse(text).RootElement.Clone(); }
                catch { /* preserve the status/error without exposing response text */ }
            }
            return response.IsSuccessStatusCode
                ? new RawApiResponse(true, (int)response.StatusCode, "ok", data)
                : new RawApiResponse(false, (int)response.StatusCode, "upstream request failed", data);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return new RawApiResponse(false, 0, "upstream request timed out", null);
        }
        catch
        {
            return new RawApiResponse(false, 0, "upstream request unavailable", null);
        }
    }

    public async Task<BinaryApiResponse> GetBytesAsync(
        string path,
        CancellationToken cancellationToken = default,
        int maxBytes = 64 * 1024 * 1024)
    {
        if (string.IsNullOrWhiteSpace(path) || !path.StartsWith("api/ws/media/", StringComparison.OrdinalIgnoreCase))
            return new(false, 400, "invalid binary path", [], string.Empty, string.Empty);
        if (maxBytes < 1) return new(false, 400, "invalid binary size limit", [], string.Empty, string.Empty);
        try
        {
            using var request = new HttpRequestMessage(HttpMethod.Get, path);
            using var response = await http.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken);
            await using var stream = await response.Content.ReadAsStreamAsync(cancellationToken);
            await using var output = new MemoryStream();
            var buffer = new byte[64 * 1024];
            var total = 0;
            while (true)
            {
                var read = await stream.ReadAsync(buffer.AsMemory(), cancellationToken);
                if (read <= 0) break;
                total += read;
                if (total > maxBytes)
                    return new(false, 413, "binary response exceeds the configured limit", [], string.Empty, string.Empty);
                await output.WriteAsync(buffer.AsMemory(0, read), cancellationToken);
            }
            var bytes = output.ToArray();
            var contentType = response.Content.Headers.ContentType?.MediaType ?? string.Empty;
            var disposition = response.Content.Headers.ContentDisposition?.ToString() ?? string.Empty;
            return response.IsSuccessStatusCode
                ? new(true, (int)response.StatusCode, "ok", bytes, contentType, disposition)
                : new(false, (int)response.StatusCode, "binary request failed", [], contentType, disposition);
        }
        catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
        {
            return new(false, 0, "binary request timed out", [], string.Empty, string.Empty);
        }
        catch
        {
            return new(false, 0, "binary request unavailable", [], string.Empty, string.Empty);
        }
    }

    public async Task<HealthDto?> GetHealthAsync(CancellationToken cancellationToken = default)
        => await http.GetFromJsonAsync<HealthDto>("api/health", JsonOptions, cancellationToken);

    public async Task<IReadOnlyList<CustomerDto>?> GetCustomersAsync(string? search = null, string? cursor = null, CancellationToken cancellationToken = default)
    {
        using var state = await GetStateDocumentAsync(cancellationToken);
        if (!state.RootElement.TryGetProperty("customers", out var rows) || rows.ValueKind != JsonValueKind.Array) return [];
        var needle = search?.Trim() ?? string.Empty;
        return rows.EnumerateArray()
            .Where(row => !Bool(row, "deleted") && (string.IsNullOrWhiteSpace(needle) || string.Join(" ", Text(row, "name"), Text(row, "phone"), Text(row, "rawPhone"), Text(row, "source"), Text(row, "status"), Text(row, "phase")).Contains(needle, StringComparison.OrdinalIgnoreCase)))
            .Select(row => new CustomerDto(Text(row, "id"), Text(row, "name"), Text(row, "phone", "rawPhone"), Text(row, "country", "countryRegion"), Text(row, "language", "customerLanguage"), Text(row, "source", "channel"), Text(row, "phase", "stage"), Text(row, "status"), Text(row, "intentLevel", "intent"), Text(row, "occupation", "job"), NullableInt(row, "age"), Text(row, "budget"), Text(row, "productInterest", "interest"), Text(row, "note", "notes"), Text(row, "aiSummary", "profileSummary"), Date(row, "updatedAt", "createdAt")))
            .ToArray();
    }

    public async Task<IReadOnlyList<BusinessRecordDto>?> GetBusinessRecordsAsync(string? productCode = null, string? recordType = null, string? direction = null, string? cursor = null, CancellationToken cancellationToken = default)
    {
        using var state = await GetStateDocumentAsync(cancellationToken);
        var result = new List<BusinessRecordDto>();
        if (state.RootElement.TryGetProperty("tickets", out var tickets) && tickets.ValueKind == JsonValueKind.Array)
            foreach (var row in tickets.EnumerateArray())
                AddTicketRows(result, row, productCode, recordType, direction);
        if (state.RootElement.TryGetProperty("deposits", out var deposits) && deposits.ValueKind == JsonValueKind.Array)
            foreach (var row in deposits.EnumerateArray())
                AddDepositRow(result, row, productCode, recordType, direction);
        return result;
    }

    public async Task<FollowupDto[]?> GetFollowupsAsync(string? state = null, CancellationToken cancellationToken = default)
    {
        using var document = await GetStateDocumentAsync(cancellationToken);
        if (!document.RootElement.TryGetProperty("followups", out var rows) || rows.ValueKind != JsonValueKind.Array) return [];
        return rows.EnumerateArray()
            .Where(row => string.IsNullOrWhiteSpace(state) || Text(row, "state", "status").Equals(state, StringComparison.OrdinalIgnoreCase))
            .Select(row => new FollowupDto(Text(row, "id"), Text(row, "customerId"), Text(row, "reasonKey", "reason"), Text(row, "title"), Text(row, "detail", "note", "result"), DateOrNull(row, "dueAt", "nextDate", "due"), Text(row, "priority"), Text(row, "state", "status")))
            .ToArray();
    }

    public async Task<AiJobDto[]?> GetAiJobsAsync(string? state = null, CancellationToken cancellationToken = default)
    {
        // Keep this method on the legacy queue route for existing native
        // callers.  The route remains the production authority while the
        // Stage 4 pipeline is behind its isolated feature gate.
        var query = "api/ws/ai-jobs?accountId=default";
        if (!string.IsNullOrWhiteSpace(state)) query += "&status=" + Uri.EscapeDataString(state.Trim());
        using var response = await http.GetAsync(query, cancellationToken);
        response.EnsureSuccessStatusCode();
        using var document = await JsonDocument.ParseAsync(await response.Content.ReadAsStreamAsync(cancellationToken), cancellationToken: cancellationToken);
        if (!document.RootElement.TryGetProperty("jobs", out var rows) || rows.ValueKind != JsonValueKind.Array) return [];
        return rows.EnumerateArray().Select(ParseLegacyAiJob).ToArray();
    }

    public async Task<int> RetryAiJobsAsync(IReadOnlyList<string> ids, CancellationToken cancellationToken = default)
    {
        if (ids is null || ids.Count == 0) return 0;
        throw new InvalidOperationException("AI 重试需要隔离队列的 fencing lease；请调用 RetryAiPipelineJobsAsync。 ");
    }

    /// <summary>
    /// Reads the Stage 4 queue without enabling it. A 404 response is returned
    /// as data instead of being hidden so the UI can truthfully show that the
    /// production gate is still frozen.
    /// </summary>
    public Task<AiPipelineRequestResult> GetAiPipelineJobsAsync(
        string accountId = "default",
        string? state = null,
        CancellationToken cancellationToken = default)
    {
        var query = $"api/ws/ai-pipeline/jobs?accountId={Uri.EscapeDataString(accountId)}";
        if (!string.IsNullOrWhiteSpace(state)) query += "&state=" + Uri.EscapeDataString(state.Trim());
        return SendAiPipelineRequestAsync(HttpMethod.Get, query, null, cancellationToken);
    }

    public Task<AiPipelineRequestResult> GetAiPipelineJobAsync(
        string jobId,
        string accountId = "default",
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(jobId)) throw new ArgumentException("任务编号不能为空。", nameof(jobId));
        var path = $"api/ws/ai-pipeline/jobs/{Uri.EscapeDataString(jobId)}?accountId={Uri.EscapeDataString(accountId)}";
        return SendAiPipelineRequestAsync(HttpMethod.Get, path, null, cancellationToken);
    }

    public Task<AiPipelineRequestResult> GetAiCrmSuggestionsAsync(
        string accountId = "default",
        string? status = null,
        CancellationToken cancellationToken = default)
    {
        var query = $"api/ws/ai-pipeline/suggestions?accountId={Uri.EscapeDataString(accountId)}";
        if (!string.IsNullOrWhiteSpace(status)) query += "&status=" + Uri.EscapeDataString(status.Trim());
        return SendAiPipelineRequestAsync(HttpMethod.Get, query, null, cancellationToken);
    }

    public Task<AiPipelineRequestResult> AcquireAiPipelineLeaseAsync(
        string scopeKey,
        string ownerId,
        int leaseMs = 120_000,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(scopeKey)) throw new ArgumentException("租约作用域不能为空。", nameof(scopeKey));
        if (string.IsNullOrWhiteSpace(ownerId)) throw new ArgumentException("租约所有者不能为空。", nameof(ownerId));
        return SendAiPipelineRequestAsync(HttpMethod.Post, "api/ws/fencing", new
        {
            action = "acquire",
            scopeKey,
            ownerId,
            leaseMs = Math.Clamp(leaseMs, 10_000, 600_000),
        }, cancellationToken);
    }

    public Task<AiPipelineRequestResult> SendAiPipelineJobActionAsync(
        string jobId,
        string action,
        AiPipelineLeaseDto lease,
        string accountId = "default",
        object? fields = null,
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(jobId)) throw new ArgumentException("任务编号不能为空。", nameof(jobId));
        if (string.IsNullOrWhiteSpace(action)) throw new ArgumentException("任务操作不能为空。", nameof(action));
        var body = BuildStage4Body(accountId, fields);
        body["jobId"] = jobId;
        body["action"] = action.Trim().ToLowerInvariant();
        body["lease"] = JsonSerializer.SerializeToNode(lease, JsonOptions);
        var path = $"api/ws/ai-pipeline/jobs/{Uri.EscapeDataString(jobId)}?accountId={Uri.EscapeDataString(accountId)}";
        return SendAiPipelineRequestAsync(HttpMethod.Post, path, body, cancellationToken);
    }

    public async Task<int> RetryAiPipelineJobsAsync(
        IReadOnlyList<string> ids,
        AiPipelineLeaseDto lease,
        string accountId = "default",
        CancellationToken cancellationToken = default)
    {
        if (ids is null || ids.Count == 0) return 0;
        var retried = 0;
        foreach (var id in ids.Where(value => !string.IsNullOrWhiteSpace(value)).Distinct(StringComparer.Ordinal))
        {
            var result = await SendAiPipelineJobActionAsync(id, "retry", lease, accountId, cancellationToken: cancellationToken);
            if (result.Ok && result.Data is { } data && data.ValueKind == JsonValueKind.Object && data.TryGetProperty("retried", out var value) && value.ValueKind == JsonValueKind.True)
                retried++;
        }
        return retried;
    }

    public Task<AiPipelineRequestResult> ApproveAiCrmSuggestionAsync(
        string suggestionId,
        AiPipelineLeaseDto lease,
        string stateVersion,
        string accountId = "default",
        string actor = "operator",
        CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(suggestionId)) throw new ArgumentException("候选编号不能为空。", nameof(suggestionId));
        if (string.IsNullOrWhiteSpace(stateVersion)) throw new ArgumentException("审核必须带客户资料版本。", nameof(stateVersion));
        var body = BuildStage4Body(accountId, new { actor });
        body["action"] = "approve";
        body["suggestionId"] = suggestionId;
        body["lease"] = JsonSerializer.SerializeToNode(lease, JsonOptions);
        var path = $"api/ws/ai-pipeline/suggestions/{Uri.EscapeDataString(suggestionId)}/approve?accountId={Uri.EscapeDataString(accountId)}";
        return SendAiPipelineRequestAsync(HttpMethod.Post, path, body, cancellationToken, new Dictionary<string, string> { ["X-State-Version"] = stateVersion });
    }

    private async Task<AiPipelineRequestResult> SendAiPipelineRequestAsync(
        HttpMethod method,
        string path,
        object? payload,
        CancellationToken cancellationToken,
        IReadOnlyDictionary<string, string>? headers = null)
    {
        JsonElement? element = payload is null ? null : JsonSerializer.SerializeToElement(payload, JsonOptions);
        var response = await SendJsonAsync(path, method, element, cancellationToken, headers);
        return new AiPipelineRequestResult(response.Ok, response.StatusCode, response.Data, response.Message);
    }

    private static JsonObject BuildStage4Body(string accountId, object? fields)
    {
        var body = fields is null
            ? new JsonObject()
            : JsonSerializer.SerializeToNode(fields, JsonOptions)?.AsObject() ?? new JsonObject();
        body["accountId"] = accountId;
        return body;
    }

    private static AiJobDto ParseLegacyAiJob(JsonElement row)
    {
        var availableAt = DateTimeOffset.TryParse(Text(row, "nextAttemptAt", "createdAt", "updatedAt"), out var parsed)
            ? parsed
            : DateTimeOffset.UtcNow;
        return new AiJobDto(
            Text(row, "id"),
            Text(row, "jobType") is { Length: > 0 } type ? type : "ws.ai.analysis",
            Text(row, "status", "state"),
            int.TryParse(Text(row, "attempts"), out var attempts) ? attempts : 0,
            availableAt,
            Text(row, "lastError", "error"),
            DateTimeOffset.TryParse(Text(row, "updatedAt", "createdAt"), out var updated) ? updated : availableAt);
    }

    private async Task<JsonDocument> GetStateDocumentAsync(CancellationToken cancellationToken)
    {
        using var response = await http.GetAsync("api/state", cancellationToken);
        response.EnsureSuccessStatusCode();
        var body = await response.Content.ReadAsStringAsync(cancellationToken);
        return JsonDocument.Parse(body);
    }

    private static string Text(JsonElement row, params string[] names)
        => names.Select(name => row.TryGetProperty(name, out var value) ? value.ToString() : string.Empty).FirstOrDefault(value => !string.IsNullOrWhiteSpace(value)) ?? string.Empty;

    private static bool Bool(JsonElement row, string name)
        => row.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.True;

    private static int? NullableInt(JsonElement row, params string[] names)
        => int.TryParse(Text(row, names), out var value) ? value : null;

    private static DateTimeOffset Date(JsonElement row, params string[] names)
        => DateTimeOffset.TryParse(Text(row, names), out var value) ? value : DateTimeOffset.UtcNow;

    private static DateTimeOffset? DateOrNull(JsonElement row, params string[] names)
        => DateTimeOffset.TryParse(Text(row, names), out var value) ? value : null;

    private static void AddTicketRows(List<BusinessRecordDto> result, JsonElement row, string? productCode, string? recordType, string? direction)
    {
        if (!string.IsNullOrWhiteSpace(recordType) && !recordType.Equals("ticket", StringComparison.OrdinalIgnoreCase)) return;
        var products = row.TryGetProperty("products", out var values) && values.ValueKind == JsonValueKind.Array ? values.EnumerateArray().Select(item => item.ToString()).Where(item => !string.IsNullOrWhiteSpace(item)).ToArray() : [Text(row, "product", "productCode", "symbol")];
        foreach (var product in products.DefaultIfEmpty("未指定"))
        {
            if (!string.IsNullOrWhiteSpace(productCode) && !product.Contains(productCode.Trim(), StringComparison.OrdinalIgnoreCase)) continue;
            var side = Text(row, "direction", "side") ?? string.Empty;
            if (!string.IsNullOrWhiteSpace(direction) && !side.Equals(direction, StringComparison.OrdinalIgnoreCase)) continue;
            result.Add(new BusinessRecordDto(Text(row, "id"), Text(row, "customerId"), "ticket", product, side, Text(row, "registeredAt"), Text(row, "businessDate", "date", "buyDate", "sellDate"), Text(row, "nextFollowupAt", "nextDate"), Text(row, "channel", "source"), Text(row, "status"), Text(row, "vipCode", "vipNumber"), Text(row, "note"), Text(row, "businessKey"), Date(row, "updatedAt", "createdAt")));
        }
    }

    private static void AddDepositRow(List<BusinessRecordDto> result, JsonElement row, string? productCode, string? recordType, string? direction)
    {
        if (!string.IsNullOrWhiteSpace(recordType) && !recordType.Equals("deposit", StringComparison.OrdinalIgnoreCase)) return;
        if (!string.IsNullOrWhiteSpace(productCode)) return;
        result.Add(new BusinessRecordDto(Text(row, "id"), Text(row, "customerId"), "deposit", string.Empty, direction ?? string.Empty, Text(row, "registeredAt"), Text(row, "businessDate", "date"), Text(row, "nextFollowupAt", "nextDate"), Text(row, "channel", "source"), Text(row, "status"), Text(row, "vipCode", "vipNumber"), Text(row, "note"), Text(row, "businessKey"), Date(row, "updatedAt", "createdAt")));
    }

    public async Task<WsAccountDto[]?> GetWsAccountsAsync(CancellationToken cancellationToken = default)
    {
        using var response = await http.GetAsync("api/ws/accounts", cancellationToken);
        response.EnsureSuccessStatusCode();
        var payload = await response.Content.ReadFromJsonAsync<JsonElement>(JsonOptions, cancellationToken);
        if (payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty("accounts", out var accounts))
            return accounts.Deserialize<WsAccountDto[]>(JsonOptions) ?? [];
        return payload.Deserialize<WsAccountDto[]>(JsonOptions) ?? [];
    }

    public async Task<WsAccountDto?> UpsertWsAccountAsync(WsAccountRequest request, CancellationToken cancellationToken = default)
    {
        using var response = await http.PostAsJsonAsync("api/ws/accounts", request, JsonOptions, cancellationToken);
        response.EnsureSuccessStatusCode();
        var payload = await response.Content.ReadFromJsonAsync<JsonElement>(JsonOptions, cancellationToken);
        if (payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty("account", out var account))
            return account.Deserialize<WsAccountDto>(JsonOptions);
        return payload.Deserialize<WsAccountDto>(JsonOptions);
    }

    public async Task<WsAccountDto> EnsureWsAccountAsync(WsAccountRequest request, CancellationToken cancellationToken = default)
    {
        async Task<WsAccountDto?> FindExistingAsync()
        {
            var accounts = await GetWsAccountsAsync(cancellationToken) ?? throw new InvalidDataException("本机账号列表未返回。");
            var existing = accounts.FirstOrDefault(account => string.Equals(account.Id, request.Id, StringComparison.Ordinal));
            if (existing is not null) return existing;
            if (accounts.Any(account => string.Equals(account.Id, request.Id, StringComparison.OrdinalIgnoreCase)))
                throw new InvalidDataException("本机账号编号大小写不一致，无法确认原账号。");
            return null;
        }

        var existing = await FindExistingAsync();
        if (existing is not null) return existing;

        WsAccountDto? confirmed;
        try { confirmed = await UpsertWsAccountAsync(request, cancellationToken); }
        catch (HttpRequestException error) when (error.StatusCode == System.Net.HttpStatusCode.Conflict)
        {
            confirmed = await FindExistingAsync();
        }
        if (confirmed is null || !string.Equals(confirmed.Id, request.Id, StringComparison.Ordinal))
            throw new InvalidDataException("本机数据服务未确认原账号编号。");
        return confirmed;
    }

    public async Task<WsAccountDto> UpdateWsAccountPurposeAsync(string accountId, string purpose, CancellationToken cancellationToken = default)
    {
        using var response = await http.PatchAsJsonAsync($"api/ws/accounts/{Uri.EscapeDataString(accountId)}", new { Purpose = purpose }, JsonOptions, cancellationToken);
        response.EnsureSuccessStatusCode();
        var payload = await response.Content.ReadFromJsonAsync<JsonElement>(JsonOptions, cancellationToken);
        var account = payload.GetProperty("account").Deserialize<WsAccountDto>(JsonOptions);
        if (account is null || account.Id != accountId || account.Purpose != purpose)
            throw new InvalidDataException("本机数据服务未确认账号用途修改。");
        return account;
    }

    public async Task<bool> UpdateWsAccountStatusAsync(string accountId, string status, CancellationToken cancellationToken = default)
    {
        using var response = await http.PatchAsJsonAsync($"api/ws/accounts/{Uri.EscapeDataString(accountId)}", new { Status = status }, JsonOptions, cancellationToken);
        return response.IsSuccessStatusCode;
    }

    public async Task<WsIngestBatchResponseDto?> IngestWsBatchAsync(WsIngestBatchRequestDto request,
        CancellationToken cancellationToken = default, bool requireExistingReceipt = false)
    {
        ValidateWsIngestBatch(request);
        if (request.Protocol == AuthenticatedWsCaptureProtocol)
        {
            var path = requireExistingReceipt ? "api/ws/ingest/batch?receiptOnly=1" : "api/ws/ingest/batch";
            var data = await SendCaptureRequestAsync(path, request, cancellationToken);
            return data.Deserialize<WsIngestBatchResponseDto>(JsonOptions)
                ?? throw new InvalidDataException("WS 采集批次未返回持久化回执。");
        }
        if (requireExistingReceipt) throw new InvalidDataException("旧采集批次没有可验证的持久回执。");
        using var response = await http.PostAsJsonAsync("api/ws/ingest/batch", request, JsonOptions, cancellationToken);
        response.EnsureSuccessStatusCode();
        return await response.Content.ReadFromJsonAsync<WsIngestBatchResponseDto>(JsonOptions, cancellationToken);
    }

#if S5_QA_ISOLATED
    public async Task<bool> DedicatedSlotHasOlderUseAsync(string accountId, CancellationToken cancellationToken)
    {
        var result = await SendCaptureRequestAsync("api/ws/ingest/dedicated-slot-history", new { accountId }, cancellationToken);
        if (result.GetProperty("accountId").GetString() != accountId) throw new InvalidDataException("专用账号历史范围已改变。");
        return result.GetProperty("used").GetBoolean();
    }
#endif

    public async Task<WsCaptureAuthorityDto> AcquireWsCaptureAuthorityAsync(WsCaptureScopeDto scope, CancellationToken cancellationToken = default)
    {
        var result = await UpdateWsCaptureAuthorityAsync("acquire", scope, null, cancellationToken);
        var authority = result.GetProperty("authority").Deserialize<WsCaptureAuthorityDto>(JsonOptions);
        if (authority is null || authority.AuthorityEpoch <= 0 || authority.AccountId != scope.AccountId
            || authority.ModulePurpose != scope.ModulePurpose || authority.Kind != scope.Kind
            || authority.ConversationKey != scope.ConversationKey || authority.SessionId != scope.SessionId
            || (scope.Kind == "group-members" && (authority.ProfileId != scope.ProfileId
                || authority.TargetId != scope.TargetId || authority.TargetGrantEpoch != scope.TargetGrantEpoch)))
            throw new InvalidDataException("WS 采集授权响应与请求范围不一致。");
        return authority;
    }

    public async Task RevokeWsCaptureAuthorityAsync(WsCaptureScopeDto scope, long authorityEpoch, CancellationToken cancellationToken = default)
        => _ = await UpdateWsCaptureAuthorityAsync("revoke", scope, authorityEpoch, cancellationToken);

    private Task<JsonElement> UpdateWsCaptureAuthorityAsync(string action, WsCaptureScopeDto scope, long? authorityEpoch, CancellationToken cancellationToken)
        => SendCaptureRequestAsync("api/ws/ingest/authority", new
        {
            action, scope.AccountId, scope.ModulePurpose, scope.Kind, scope.ConversationKey, scope.SessionId,
            scope.ProfileId, scope.TargetId, scope.TargetGrantEpoch, authorityEpoch,
        }, cancellationToken);

    public async Task<long> RegisterWsCaptureScanAsync(WsIngestBatchRequestDto request, CancellationToken cancellationToken = default)
    {
        ValidateWsCaptureBatch(request, allowUnregisteredScan: true);
        var result = await SendCaptureRequestAsync("api/ws/ingest/scan", new
        {
            request.AccountId, request.ModulePurpose, request.Kind, request.ConversationKey, request.SessionId,
            request.ProfileId, request.TargetId, request.TargetGrantEpoch, request.AuthorityEpoch, request.ScanId,
        }, cancellationToken);
        var scan = result.GetProperty("scan").Deserialize<WsCaptureScanDto>(JsonOptions);
        if (scan is null || scan.ScanOrdinal <= 0 || scan.AccountId != request.AccountId
            || scan.ModulePurpose != request.ModulePurpose || scan.Kind != request.Kind || scan.ConversationKey != request.ConversationKey
            || scan.SessionId != request.SessionId || scan.AuthorityEpoch != request.AuthorityEpoch || scan.ScanId != request.ScanId)
            throw new InvalidDataException("WS 采集扫描响应与待提交批次不一致。");
        return scan.ScanOrdinal;
    }

    public Task<JsonElement> ObserveOrdinaryWebRowsAsync(WsCaptureAuthorityDto authority, JsonElement snapshot, CancellationToken token)
        => SendCaptureRequestAsync("api/ws/ordinary-history/web-rows", new { authority.AccountId, authority.SessionId, authority.AuthorityEpoch, snapshot }, token);

    private async Task<JsonElement> SendCaptureRequestAsync<T>(string path, T payload, CancellationToken cancellationToken)
    {
        if (string.IsNullOrWhiteSpace(_captureToken))
            throw new InvalidOperationException("桌面尚未配置本机 WS 采集授权。");
        using var request = new HttpRequestMessage(HttpMethod.Post, path) { Content = JsonContent.Create(payload, options: JsonOptions) };
        request.Headers.Add("X-Zhike-Capture-Token", _captureToken);
        using var response = await http.SendAsync(request, cancellationToken);
        if (!response.IsSuccessStatusCode)
        {
            var code = string.Empty;
            try
            {
                var data = await response.Content.ReadFromJsonAsync<JsonElement>(JsonOptions, cancellationToken);
                if (data.ValueKind == JsonValueKind.Object && data.TryGetProperty("code", out var field) && field.ValueKind == JsonValueKind.String)
                    code = field.GetString() ?? string.Empty;
            }
            catch (JsonException) { }
            throw new WsCaptureRequestException(code, response.StatusCode);
        }
        return await response.Content.ReadFromJsonAsync<JsonElement>(JsonOptions, cancellationToken);
    }

    public static void ValidateWsCaptureBatch(WsIngestBatchRequestDto request, bool allowUnregisteredScan = false)
    {
        if (request.Protocol != AuthenticatedWsCaptureProtocol || request.Scope != (request.Kind == "direct-visible" ? "visible-authorized-content" : "background-collector")
            || request.ConnectorId != "desktop-webview2" || string.IsNullOrWhiteSpace(request.AccountId)
            || request.Messages is null || request.Checkpoints is null || string.IsNullOrWhiteSpace(request.SessionId)
            || request.AuthorityEpoch <= 0 || string.IsNullOrWhiteSpace(request.ScanId) || string.IsNullOrWhiteSpace(request.PacketId)
            || request.ScanOrdinal < (allowUnregisteredScan ? 0 : 1) || request.ChunkCount is < 1 or > 4096
            || request.ChunkIndex < 0 || request.ChunkIndex >= request.ChunkCount
            || request.Final != (request.ChunkIndex == request.ChunkCount - 1))
            throw new InvalidDataException("WS 待同步数据缺少有效的采集授权或批次编号。");
        if (request.Kind == "direct-visible")
        {
            if (request.ModulePurpose != "ordinary" || string.IsNullOrWhiteSpace(request.ConversationKey)
                || request.ChunkCount != 1 || request.Messages.Count is < 1 or > 1000 || request.GroupEvents is { Count: > 0 }
                || !string.IsNullOrEmpty(request.ProfileId) || !string.IsNullOrEmpty(request.TargetId) || request.TargetGrantEpoch != 0
                || request.Checkpoints.Count != 1 || request.Checkpoints.Any(item => item is null || item.AccountId != request.AccountId
                    || item.ConversationKey != request.ConversationKey || item.HistoryLoaded || item.ConversationType != "direct" || item.IsGroup == true)
                || request.Messages.Any(item => item is null || item.AccountId != request.AccountId || item.ConversationKey != request.ConversationKey
                    || item.ConversationType != "direct" || item.VipGroup || item.PreviewOnly || string.IsNullOrWhiteSpace(item.Body)
                    || string.IsNullOrWhiteSpace(item.ExternalMessageId) || item.ExternalMessageId.Length > 200
                    || (item.Direction, item.DirectionSource) is not (("outgoing", "class-message-out" or "data-id-outgoing")
                        or ("incoming", "class-message-in" or "data-id-incoming"))))
                throw new InvalidDataException("可见私聊批次缺少可确认的会话、消息标识或方向。");
            return;
        }
        if (request.Messages.Count != 0)
            throw new InvalidDataException("此原生采集入口不允许提交聊天正文。");
        if (request.Kind == "group-members")
        {
            if (request.ModulePurpose != "group-monitor" || request.TargetGrantEpoch <= 0
                || string.IsNullOrWhiteSpace(request.ProfileId) || string.IsNullOrWhiteSpace(request.TargetId)
                || request.ConversationKey?.EndsWith("@g.us", StringComparison.OrdinalIgnoreCase) != true
                || request.Checkpoints.Count != 0 || request.GroupEvents is not { Count: > 0 }
                || request.GroupEvents.Count > 1000 || request.GroupEvents.Any(item => item is null || item.AccountId != request.AccountId || item.GroupJid != request.ConversationKey
                    || item.ProfileId != request.ProfileId || item.TargetId != request.TargetId || string.IsNullOrWhiteSpace(item.SourceEventId)))
                throw new InvalidDataException("WS 群组事件缺少匹配的目标授权。");
        }
        else if (request.ConversationKey != string.Empty || request.GroupEvents is { Count: > 0 }
            || request.Checkpoints.Count == 0 || !string.IsNullOrWhiteSpace(request.ProfileId)
            || !string.IsNullOrWhiteSpace(request.TargetId) || request.TargetGrantEpoch != 0
            || (request.Kind, request.ModulePurpose) is not (("direct-catalog", "ordinary") or ("group-catalog", "group-monitor"))
            || request.Checkpoints.Count > 5000 || request.Checkpoints.Any(item => item is null || item.AccountId != request.AccountId || item.HistoryLoaded
                || item.ConversationType != (request.Kind == "direct-catalog" ? "direct" : "group")))
            throw new InvalidDataException("WS 列表批次超出对应模块的采集范围。");
    }

    public static void RequireMatchingWsCaptureReceipt(WsIngestBatchRequestDto request, WsCaptureReceiptDto? receipt)
    {
        if (receipt is null || receipt.AccountId != request.AccountId || receipt.ModulePurpose != request.ModulePurpose
            || receipt.Kind != request.Kind || receipt.ConversationKey != request.ConversationKey || receipt.SessionId != request.SessionId
            || receipt.AuthorityEpoch != request.AuthorityEpoch || receipt.ScanId != request.ScanId || receipt.ScanOrdinal != request.ScanOrdinal
            || receipt.PacketId != request.PacketId || receipt.ChunkIndex != request.ChunkIndex || receipt.Watermark < -1
            || receipt.Watermark >= request.ChunkCount || (receipt.Complete && receipt.Watermark != request.ChunkCount - 1)
            || receipt.Accepted < 0 || receipt.Deduplicated < 0 || receipt.AcknowledgedEventIds is null
            || receipt.AcknowledgedEventIds.Except(request.GroupEvents?.Select(item => item.SourceEventId) ?? [], StringComparer.Ordinal).Any())
            throw new InvalidDataException("本机回执与 WS 待同步批次不一致，未推进检查点。");
    }

    public static void ValidateWsIngestBatch(WsIngestBatchRequestDto? request)
    {
        if (request is null) throw new InvalidDataException("WS 待同步数据无法反序列化。");
        if (string.IsNullOrWhiteSpace(request.AccountId)) throw new InvalidDataException("WS 待同步数据缺少账号标识。");
        if (request.Messages is null) throw new InvalidDataException("WS 待同步数据缺少消息集合。");
        if (request.Checkpoints is null) throw new InvalidDataException("WS 待同步数据缺少会话检查点集合。");
        if (request.GroupEvents is not null && request.GroupEvents.Count > 1000)
            throw new InvalidDataException("WS 群组事件批次超过 1000 条，已保留等待重试。");
        if (request.Messages.Count == 0 && request.Checkpoints.Count == 0 && (request.GroupEvents is null || request.GroupEvents.Count == 0))
            throw new InvalidDataException("WS 待同步数据为空，已保留等待修复，未误报同步成功。");
        if (request.Protocol == AuthenticatedWsCaptureProtocol) ValidateWsCaptureBatch(request);
    }

    public async Task<bool> TryRotateSessionAsync(CancellationToken cancellationToken = default)
    {
        // Loopback tokens are generated per launch and never need remote
        // session rotation. Keep the method for the native WS timer contract.
        await Task.CompletedTask;
        return false;
    }
}
