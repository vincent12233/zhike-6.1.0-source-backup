using System.Text.Json;
using System.Text;
using System.Text.Encodings.Web;
using System.Collections.Concurrent;

namespace Zhike.Desktop.Services;

public sealed record QueueItem(string Id, string Route, string PayloadJson, DateTimeOffset CreatedAt, int Attempts = 0,
    DateTimeOffset? LastAttemptAt = null, string LastError = "", string? ReceiptJson = null);

internal sealed record WsCaptureRevocation(WsCaptureScopeDto Scope, long AuthorityEpoch);

public sealed class LocalQueue
{
    internal const string CaptureRevocationRoute = "ws.capture.revoke";
    private const int MaxItems = 5000;
    private const int MaxAttempts = 8;
    private const int MaxItemBytes = 2 * 1024 * 1024;
    private const long MaxQueueBytes = 64L * 1024 * 1024;
    private readonly string _path;
    private readonly string _deadLetterPath;
    private readonly string _quarantinePath;
    private static readonly ConcurrentDictionary<string, SemaphoreSlim> SharedGates = new(StringComparer.OrdinalIgnoreCase);
    private readonly SemaphoreSlim _gate;
    // Queue files are private local JSON, not HTML. Avoid expanding every CJK
    // character to a six-byte \uXXXX escape; otherwise a bridge packet that is
    // safely below WebView2's limit can unexpectedly exceed the disk-item cap.
    private static readonly JsonSerializerOptions PayloadJsonOptions = new(JsonSerializerDefaults.Web)
    {
        WriteIndented = true,
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };
    private readonly JsonSerializerOptions _options = PayloadJsonOptions;

    public LocalQueue(string? root = null)
    {
        var basePath = root ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Zhike6", "queue");
#if STAGE51_ISOLATED_UI
        basePath = Stage51Isolation.MapDataPath(basePath);
#elif S5_QA_ISOLATED
        basePath = S5QaRuntime.MapDataPath(basePath);
#endif
        Directory.CreateDirectory(basePath);
        _path = Path.Combine(basePath, "pending.json");
        _deadLetterPath = Path.Combine(basePath, "dead-letter.json");
        _quarantinePath = Path.Combine(basePath, "quarantine.json");
        _gate = SharedGates.GetOrAdd(Path.GetFullPath(_path), _ => new SemaphoreSlim(1, 1));
    }

    public async Task EnqueueAsync(string route, object payload, CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken);
        try
        {
            var items = await ReadAsync(cancellationToken);
            var json = JsonSerializer.Serialize(payload, _options);
            var itemBytes = Encoding.UTF8.GetByteCount(json);
            if (itemBytes > MaxItemBytes) throw new InvalidOperationException("离线队列单条数据超过 2 MB，已拒绝写入；原有待同步数据未受影响。");
            if (items.Count >= MaxItems || QueueSizeBytes(items) + itemBytes > MaxQueueBytes)
                throw new InvalidOperationException("离线队列容量已满，未写入本次数据；请先恢复本机服务完成同步，原有待同步数据已完整保留。");
            items.Add(new QueueItem(Guid.NewGuid().ToString("N"), route, json, DateTimeOffset.UtcNow));
            await WriteAsync(items, cancellationToken);
        }
        finally { _gate.Release(); }
    }

    internal async Task EnqueueCaptureRevocationsAsync(IReadOnlyCollection<WsCaptureRevocation> revocations,
        CancellationToken cancellationToken = default)
    {
        if (revocations.Count == 0) return;
        await _gate.WaitAsync(cancellationToken);
        try
        {
            var items = await ReadAsync(cancellationToken);
            var recorded = items.Where(item => item.Route == CaptureRevocationRoute)
                .Select(item => item.PayloadJson).ToHashSet(StringComparer.Ordinal);
            var initialCount = items.Count;
            foreach (var revocation in revocations)
            {
                var payload = JsonSerializer.Serialize(revocation, _options);
                if (recorded.Add(payload))
                    items.Add(new QueueItem(Guid.NewGuid().ToString("N"), CaptureRevocationRoute, payload, DateTimeOffset.UtcNow));
            }
            // A queue filled by captured data must still be able to record
            // a revocation. Each marker is bounded by a native capture scope.
            if (items.Count != initialCount) await WriteAsync(items, cancellationToken);
        }
        finally { _gate.Release(); }
    }

    /// <summary>
    /// Reads an application payload using the exact Web JSON contract used by
    /// <see cref="EnqueueAsync"/>. QueueItem.PayloadJson is camelCase; using
    /// the parameterless JsonSerializer overload here silently constructs
    /// records with null/default members because that overload is
    /// case-sensitive.
    /// </summary>
    public static T? DeserializePayload<T>(string payloadJson)
    {
        if (string.IsNullOrWhiteSpace(payloadJson))
            throw new InvalidDataException("离线队列数据为空。");
        return JsonSerializer.Deserialize<T>(payloadJson, PayloadJsonOptions);
    }

    public async Task<IReadOnlyList<QueueItem>> PeekAsync(CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken);
        try { return await ReadAsync(cancellationToken); }
        finally { _gate.Release(); }
    }

    public async Task RemoveAsync(string id, CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken);
        try
        {
            var items = (await ReadAsync(cancellationToken)).Where(item => item.Id != id).ToList();
            await WriteAsync(items, cancellationToken);
        }
        finally { _gate.Release(); }
    }

    public async Task<bool> StoreReceiptAsync(string id, object receipt, CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken);
        try
        {
            var items = await ReadAsync(cancellationToken);
            var index = items.FindIndex(item => item.Id == id);
            if (index < 0) return false;
            var receiptJson = JsonSerializer.Serialize(receipt, _options);
            if (items[index].ReceiptJson is { } previous)
            {
                if (!string.Equals(receiptJson, previous, StringComparison.Ordinal))
                    throw new InvalidDataException("待同步项已有另一份持久化回执。");
                return true;
            }
            items[index] = items[index] with { ReceiptJson = receiptJson };
            await WriteAsync(items, cancellationToken);
            return true;
        }
        finally { _gate.Release(); }
    }

    public async Task QuarantineAsync(string id, string reason, CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken);
        try
        {
            var items = await ReadAsync(cancellationToken);
            var index = items.FindIndex(item => item.Id == id);
            if (index < 0) return;
            var quarantined = await ReadFileAsync(_quarantinePath, cancellationToken);
            quarantined.RemoveAll(item => item.Id == id);
            quarantined.Add(items[index] with { LastError = reason });
            // Keep the entire original payload and any receipt. If pending
            // removal fails, replaying this move deduplicates by queue id.
            await WriteFileAsync(_quarantinePath, quarantined, cancellationToken);
            items.RemoveAt(index);
            await WriteAsync(items, cancellationToken);
        }
        finally { _gate.Release(); }
    }

    /// <summary>
    /// Records a failed delivery without losing ordering. Callers stop their
    /// current flush after this method; the next timer retries the same head
    /// item. After repeated failures it is moved to a recoverable dead-letter
    /// file so one permanently malformed packet cannot block every later WS
    /// message forever.
    /// </summary>
    public async Task MarkFailureAsync(string id, Exception error, CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken);
        try
        {
            var items = await ReadAsync(cancellationToken);
            var index = items.FindIndex(item => item.Id == id);
            if (index < 0) return;
            var current = items[index];
            var updated = current with
            {
                Attempts = current.Attempts + 1,
                LastAttemptAt = DateTimeOffset.UtcNow,
                LastError = SanitizeError(error),
            };
            if (updated.Attempts >= MaxAttempts)
            {
                var deadLetters = await ReadFileAsync(_deadLetterPath, cancellationToken);
                deadLetters.RemoveAll(item => item.Id == updated.Id);
                deadLetters.Add(updated);
                await WriteFileAsync(_deadLetterPath, deadLetters, cancellationToken);
                items.RemoveAt(index);
            }
            else items[index] = updated;
            await WriteAsync(items, cancellationToken);
        }
        finally { _gate.Release(); }
    }

    private Task<List<QueueItem>> ReadAsync(CancellationToken cancellationToken)
        => ReadFileAsync(_path, cancellationToken);

    private async Task<List<QueueItem>> ReadFileAsync(string path, CancellationToken cancellationToken)
    {
        if (!File.Exists(path)) return [];
        try
        {
            await using var stream = File.OpenRead(path);
            var entries = await JsonSerializer.DeserializeAsync<List<QueueItem>>(stream, _options, cancellationToken)
                ?? throw new JsonException("队列文件必须包含待同步项数组。");
            var ids = new HashSet<string>(StringComparer.Ordinal);
            if (entries.Any(item => item is null || string.IsNullOrWhiteSpace(item.Id) || string.IsNullOrWhiteSpace(item.Route)
                || string.IsNullOrWhiteSpace(item.PayloadJson) || !ids.Add(item.Id)))
                throw new JsonException("队列文件包含缺字段或标识重复的待同步项。");
            return entries;
        }
        catch (JsonException)
        {
            var preserved = $"{path}.corrupt-{DateTimeOffset.UtcNow:yyyyMMddHHmmss}-{Guid.NewGuid():N}.json";
            // A failed preservation move propagates so the caller cannot
            // overwrite the only remaining copy of a damaged queue.
            File.Move(path, preserved, false);
            return [];
        }
    }

    private async Task WriteAsync(List<QueueItem> items, CancellationToken cancellationToken)
    {
        var temp = $"{_path}.{Guid.NewGuid():N}.tmp";
        await SerializeFileAsync(temp, items, cancellationToken);
        File.Move(temp, _path, true);
    }

    private async Task WriteFileAsync(string path, List<QueueItem> items, CancellationToken cancellationToken)
    {
        var temp = $"{path}.{Guid.NewGuid():N}.tmp";
        await SerializeFileAsync(temp, items, cancellationToken);
        File.Move(temp, path, true);
    }

    private async Task SerializeFileAsync(string temp, List<QueueItem> items, CancellationToken cancellationToken)
    {
        await using (var stream = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None, 64 * 1024, useAsync: true))
        {
            await JsonSerializer.SerializeAsync(stream, items, _options, cancellationToken);
            await stream.FlushAsync(cancellationToken);
            stream.Flush(flushToDisk: true);
        }
    }

    private static string SanitizeError(Exception error)
    {
        var value = String.Join(" ", (error.Message ?? error.GetType().Name).Split(new[] { '\r', '\n', '\t' }, StringSplitOptions.RemoveEmptyEntries));
        return value.Length <= 500 ? value : value[..500];
    }

    private static long QueueSizeBytes(IEnumerable<QueueItem> source)
        => source.Sum(item => (long)Encoding.UTF8.GetByteCount(item.PayloadJson ?? string.Empty));
}
