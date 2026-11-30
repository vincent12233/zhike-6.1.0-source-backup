using System.Text.Encodings.Web;
using System.Text.Json;

namespace Zhike.Desktop.Services;

/// <summary>
/// In-memory union of the exact message text observed during one authorized
/// visible capture. This is neither history coverage nor durable storage.
/// </summary>
internal sealed class WsVisibleCaptureAccumulator
{
    public const int MaxMessages = 1000;
    public const int MaxMessageCharacters = 128000;
    // Serialized-content upper-bound budget, not a measurement of raw UTF-8.
    public const int MaxMessageBytes = 900000;
    private const string InvalidCode = "WS_VISIBLE_CAPTURE_INVALID";
    private const string ConflictCode = "WS_VISIBLE_MESSAGE_CONFLICT";
    private const string BudgetCode = "WS_VISIBLE_CAPTURE_BUDGET";
    private static readonly string[] MessageFields =
        ["externalMessageId", "direction", "directionSource", "body", "timestampText", "bodyAttribution", "previousQuestionExternalId"];
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping,
    };

    private readonly object _sync = new();
    private readonly Dictionary<string, JsonElement> _messages = new(StringComparer.Ordinal);
    private readonly List<string> _messageIds = [];
    private int _messageBytes;
    private bool _capacityReached;

    public int Count { get { lock (_sync) return _messages.Count; } }
    public int RemainingMessages { get { lock (_sync) return MaxMessages - _messages.Count; } }
    public int RemainingBytes { get { lock (_sync) return MaxMessageBytes - _messageBytes; } }
    public bool CapacityReached { get { lock (_sync) return _capacityReached; } }
    public IReadOnlyList<string> MessageIds { get { lock (_sync) return _messageIds.ToArray(); } }

    /// <summary>
    /// Validates the entire observed window before merging it. Returns whether
    /// any new identity was added. Conflicts and exceeded budgets retain every
    /// previously observed row and all counters unchanged.
    /// </summary>
    public bool Observe(JsonElement payload)
    {
        lock (_sync)
        {
            if (payload.ValueKind != JsonValueKind.Object
                || !payload.TryGetProperty("messages", out var rows) || rows.ValueKind != JsonValueKind.Array)
                throw new InvalidDataException(InvalidCode);
            var reached = false;
            if (payload.TryGetProperty("capacityReached", out var capacity))
            {
                if (capacity.ValueKind is not (JsonValueKind.True or JsonValueKind.False))
                    throw new InvalidDataException(InvalidCode);
                reached = capacity.GetBoolean();
            }

            var additions = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
            var additionalIds = new List<string>();
            var additionalBytes = 0;
            foreach (var row in rows.EnumerateArray())
            {
                var normalized = Normalize(row);
                var id = normalized.GetProperty("externalMessageId").GetString()!;
                if (_messages.TryGetValue(id, out var existing) || additions.TryGetValue(id, out existing))
                {
                    if (!SameMessage(existing, normalized)) throw new InvalidDataException(ConflictCode);
                    continue;
                }
                ValidateObservedMessage(normalized);
                if (normalized.GetProperty("body").GetString()!.Length > MaxMessageCharacters)
                    throw new InvalidDataException(BudgetCode);
                var budget = NormalizedBudgetBytes(normalized);
                if (_messages.Count + additions.Count >= MaxMessages
                    || budget > MaxMessageBytes - _messageBytes - additionalBytes)
                    throw new InvalidDataException(BudgetCode);
                additions.Add(id, normalized);
                additionalIds.Add(id);
                additionalBytes += budget;
            }

            foreach (var id in additionalIds)
            {
                _messages.Add(id, additions[id]);
                _messageIds.Add(id);
            }
            _messageBytes += additionalBytes;
            _capacityReached |= reached || _messages.Count == MaxMessages || _messageBytes == MaxMessageBytes;
            return additions.Count > 0;
        }
    }

    public JsonElement Snapshot(string accountId, string conversationKey)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(accountId);
        ArgumentException.ThrowIfNullOrWhiteSpace(conversationKey);
        lock (_sync)
        {
            var messages = _messageIds.Select((id, index) =>
            {
                var row = _messages[id];
                return new
                {
                    externalMessageId = row.GetProperty("externalMessageId").GetString(),
                    direction = row.GetProperty("direction").GetString(),
                    directionSource = row.GetProperty("directionSource").GetString(),
                    body = row.GetProperty("body").GetString(),
                    timestampText = row.GetProperty("timestampText").GetString(),
                    bodyAttribution = row.GetProperty("bodyAttribution").GetString(),
                    previousQuestionExternalId = row.GetProperty("previousQuestionExternalId").GetString(),
                    order = index + 1,
                };
            }).ToArray();
            return JsonSerializer.SerializeToElement(new { supported = true, accountId, conversationKey, messages }, JsonOptions);
        }
    }

    /// <summary>Releases retained raw text when its owning capture stops.</summary>
    public void Clear()
    {
        lock (_sync)
        {
            _messages.Clear();
            _messageIds.Clear();
            _messageBytes = 0;
            _capacityReached = false;
        }
    }

    /// <summary>
    /// Shared JavaScript/.NET conservative accounting: 256 bytes for property
    /// names, separators and the worst-case order, plus six bytes per UTF-16
    /// code unit across externalMessageId, direction, directionSource, body,
    /// timestampText, bodyAttribution and previousQuestionExternalId. Six covers a JSON \uXXXX escape even
    /// for controls, separators or surrogate pairs; no other fields are kept.
    /// </summary>
    public static int MessageBudgetBytes(JsonElement row) => NormalizedBudgetBytes(Normalize(row));

    private static int NormalizedBudgetBytes(JsonElement row)
    {
        long units = 0;
        foreach (var field in MessageFields) units += row.GetProperty(field).GetString()!.Length;
        var budget = 256L + 6L * units;
        if (budget > int.MaxValue) throw new InvalidDataException(BudgetCode);
        return (int)budget;
    }

    private static JsonElement Normalize(JsonElement row)
    {
        if (row.ValueKind != JsonValueKind.Object) throw new InvalidDataException(InvalidCode);
        foreach (var field in MessageFields)
        {
            if (!row.TryGetProperty(field, out var value))
            {
                if (field is "bodyAttribution" or "previousQuestionExternalId") continue;
                throw new InvalidDataException(InvalidCode);
            }
            if (value.ValueKind != JsonValueKind.String) throw new InvalidDataException(InvalidCode);
        }
        var id = row.GetProperty("externalMessageId").GetString()!;
        var direction = row.GetProperty("direction").GetString()!;
        if (string.IsNullOrWhiteSpace(id) || direction is not ("incoming" or "outgoing"))
            throw new InvalidDataException(InvalidCode);
        return JsonSerializer.SerializeToElement(new
        {
            externalMessageId = id,
            direction,
            directionSource = row.GetProperty("directionSource").GetString(),
            body = row.GetProperty("body").GetString(),
            timestampText = row.GetProperty("timestampText").GetString(),
            previousQuestionExternalId = row.TryGetProperty("previousQuestionExternalId", out var previous) ? previous.GetString() : string.Empty,
            bodyAttribution = row.TryGetProperty("bodyAttribution", out var attribution) ? attribution.GetString() : string.Empty,
        }, JsonOptions);
    }

    private static void ValidateObservedMessage(JsonElement row)
    {
        var id = row.GetProperty("externalMessageId").GetString()!;
        var direction = row.GetProperty("direction").GetString()!;
        var source = row.GetProperty("directionSource").GetString()!;
        if (id.Length > 200 || id.Any(char.IsWhiteSpace) || string.IsNullOrWhiteSpace(row.GetProperty("body").GetString())
            || (direction, source) is not (("outgoing", "class-message-out" or "data-id-outgoing")
                or ("incoming", "class-message-in" or "data-id-incoming")))
            throw new InvalidDataException(InvalidCode);
    }

    private static bool SameMessage(JsonElement left, JsonElement right)
        => MessageFields.All(field => (field == "previousQuestionExternalId" &&
            (left.GetProperty(field).GetString() == "" || right.GetProperty(field).GetString() == "")) || string.Equals(left.GetProperty(field).GetString(), right.GetProperty(field).GetString(), StringComparison.Ordinal));
}
