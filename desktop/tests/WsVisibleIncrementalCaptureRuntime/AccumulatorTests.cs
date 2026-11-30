using System.Text.Json;
using Zhike.Desktop.Services;

internal static class AccumulatorTests
{
    private static readonly string[] RequiredFields =
    [
        "externalMessageId", "body", "direction", "directionSource", "timestampText",
    ];
    private static readonly string[] BudgetFields = [.. RequiredFields, "bodyAttribution"];

    public static void Run()
    {
        EmptyAndOverlappingSnapshots();
        ConflictsAreAtomic();
        MalformedRowsAreAtomic();
        IgnoredFieldsDoNotChangeIdentityOrBudget();
        CountBound();
        ByteBound();
        SingleOriginalLimit();
        CapacitySignal();
        ClearRetainedText();
        Console.WriteLine("WS visible accumulation: overlapping windows, immutable message evidence, atomic bounds and capacity signals pass");
    }

    private static void EmptyAndOverlappingSnapshots()
    {
        var capture = new WsVisibleCaptureAccumulator();
        Check(capture.Count == 0 && capture.RemainingMessages == WsVisibleCaptureAccumulator.MaxMessages
            && capture.RemainingBytes == WsVisibleCaptureAccumulator.MaxMessageBytes
            && !capture.CapacityReached && !capture.MessageIds.Any(), "new accumulator must have its full independent budget");
        var empty = capture.Snapshot("account-a", "123@s.whatsapp.net");
        Check(empty.GetProperty("accountId").GetString() == "account-a"
            && empty.GetProperty("conversationKey").GetString() == "123@s.whatsapp.net"
            && empty.GetProperty("messages").GetArrayLength() == 0, "empty snapshot must retain its requested scope");
        Check(!capture.Observe(Packet([])), "empty observations must not create a change");

        var b = Row("b", "first b");
        var c = Row("c", "first c", direction: "outgoing");
        var a = Row("a", "earlier a", timestamp: string.Empty);
        Check(capture.Observe(Packet([b, c])) && capture.Observe(Packet([a, b])),
            "overlapping windows must add newly observed messages");
        Check(capture.MessageIds.SequenceEqual(["b", "c", "a"]), "message identifiers must retain first-observed order");
        var rows = capture.Snapshot("account-a", "123@s.whatsapp.net").GetProperty("messages").EnumerateArray().ToArray();
        Check(rows.Select(row => row.GetProperty("externalMessageId").GetString()).SequenceEqual(["b", "c", "a"])
            && rows.Select(row => row.GetProperty("order").GetInt32()).SequenceEqual([1, 2, 3]),
            "snapshot order must be stable across overlapping windows");
        Check(rows[0].GetProperty("body").GetString() == "first b"
            && rows[1].GetProperty("direction").GetString() == "outgoing"
            && rows[2].GetProperty("timestampText").GetString() == string.Empty,
            "snapshot must preserve original message evidence, including an empty timestamp");
        var remaining = capture.RemainingBytes;
        Check(!capture.Observe(Packet([c, b, a, b])) && capture.Count == 3 && capture.RemainingBytes == remaining,
            "repeated messages must consume no additional budget");
        var independent = new WsVisibleCaptureAccumulator();
        Check(independent.Count == 0 && independent.RemainingBytes == WsVisibleCaptureAccumulator.MaxMessageBytes,
            "new authorization must not inherit another accumulator's history or budget");
    }

    private static void ConflictsAreAtomic()
    {
        var original = Row("stable", "original body");
        foreach (var field in new[] { "body", "direction", "directionSource", "timestampText", "bodyAttribution" })
        {
            var capture = new WsVisibleCaptureAccumulator();
            capture.Observe(Packet([original]));
            var before = capture.Snapshot("account-a", "123@s.whatsapp.net").GetRawText();
            var remaining = capture.RemainingBytes;
            var changed = Change(original, field, field == "direction" ? "outgoing" : "changed evidence");
            Reject(() => capture.Observe(Packet([Row("new", "must not merge"), changed], capacityReached: true)),
                $"conflicting {field} must reject the complete observation", "WS_VISIBLE_MESSAGE_CONFLICT");
            Check(capture.Count == 1 && capture.RemainingBytes == remaining && !capture.CapacityReached
                && capture.Snapshot("account-a", "123@s.whatsapp.net").GetRawText() == before,
                $"conflicting {field} must not partially append, consume budget or change capacity");
        }

        var samePacket = new WsVisibleCaptureAccumulator();
        Reject(() => samePacket.Observe(Packet([Row("fresh", "first"), Row("fresh", "conflict")])),
            "conflicting duplicates in a single packet must reject atomically", "WS_VISIBLE_MESSAGE_CONFLICT");
        Check(samePacket.Count == 0 && samePacket.RemainingBytes == WsVisibleCaptureAccumulator.MaxMessageBytes,
            "a conflicting first packet must leave an empty accumulator");
        Check(samePacket.Observe(Packet([Row("fresh", "first"), Row("fresh", "first")])) && samePacket.Count == 1,
            "identical duplicates in a first packet must merge once");
    }

    private static void MalformedRowsAreAtomic()
    {
        var original = Row("existing", "retained");
        var capture = new WsVisibleCaptureAccumulator();
        capture.Observe(Packet([original]));
        var remaining = capture.RemainingBytes;
        foreach (var field in RequiredFields)
        {
            Reject(() => capture.Observe(Packet([Row("new", "not retained"), Remove(Row("invalid", "body"), field)])),
                $"missing {field} must reject", "WS_VISIBLE_CAPTURE_INVALID");
            Reject(() => capture.Observe(Packet([Change(Row("invalid", "body"), field, 42)])),
                $"non-string {field} must reject", "WS_VISIBLE_CAPTURE_INVALID");
            Check(capture.Count == 1 && capture.RemainingBytes == remaining && capture.MessageIds.SequenceEqual(["existing"]),
                $"malformed {field} must leave all existing state unchanged");
        }
        Reject(() => capture.Observe(Packet([Change(Row("invalid", "body"), "bodyAttribution", 42)])),
            "optional attribution must be a string when present", "WS_VISIBLE_CAPTURE_INVALID");
        Reject(() => capture.Observe(Packet([Row("invalid", "body", direction: "unknown")])), "unknown message direction must reject");
        Reject(() => capture.Observe(Packet([Row(" ", "body")])), "blank message identifiers must reject");
        foreach (var malformed in new[]
        {
            Row(new string('x', 201), "body"), Row("contains space", "body"), Row("contains\twhitespace", "body"),
            Row("empty-body", string.Empty), Row("blank-body", " \n\t"),
            Row("missing-source", "body", source: string.Empty), Row("unknown-source", "body", source: "synthetic"),
            Row("incoming-mismatch", "body", source: "class-message-out"),
            Row("outgoing-mismatch", "body", direction: "outgoing", source: "data-id-incoming"),
        })
        {
            Reject(() => capture.Observe(Packet([Row("new", "must not merge"), malformed], capacityReached: true)),
                "invalid new message evidence must reject atomically", "WS_VISIBLE_CAPTURE_INVALID");
            Check(capture.Count == 1 && capture.RemainingBytes == remaining && !capture.CapacityReached,
                "invalid semantic evidence must preserve prior state, budgets and capacity");
        }
        Reject(() => capture.Observe(JsonSerializer.SerializeToElement(new { messages = "not-an-array" })), "messages must be an array");
        Reject(() => capture.Observe(Packet([JsonSerializer.SerializeToElement("not-an-object")])), "message rows must be objects");
        Reject(() => capture.Observe(Change(Packet([Row("new", "not retained")]), "capacityReached", "true")),
            "capacity signals must use a boolean without partially merging messages");
        Check(capture.Count == 1 && capture.RemainingBytes == remaining, "invalid packet shapes must not alter existing state");
        var validEmptyStrings = new WsVisibleCaptureAccumulator();
        var emptyOptional = Row("empty-fields", "body", timestamp: string.Empty, attribution: string.Empty);
        Check(validEmptyStrings.Observe(Packet([Remove(emptyOptional, "bodyAttribution")]))
            && !validEmptyStrings.Observe(Packet([emptyOptional])),
            "missing optional attribution must normalize to empty and match an explicit empty attribution");
        var normalized = validEmptyStrings.Snapshot("account-a", "123@s.whatsapp.net").GetProperty("messages")[0];
        Check(normalized.GetProperty("bodyAttribution").GetString() == string.Empty
            && normalized.GetProperty("timestampText").GetString() == string.Empty,
            "empty timestamp and normalized attribution must survive snapshots");
        Check(WsVisibleCaptureAccumulator.MessageBudgetBytes(emptyOptional)
            == WsVisibleCaptureAccumulator.MessageBudgetBytes(Remove(emptyOptional, "bodyAttribution")),
            "missing optional attribution must have the same budget as an empty attribution");
        Check(validEmptyStrings.Observe(Packet([Row(new string('x', 200), "body", source: "data-id-incoming"),
            Row("outgoing-data", "body", direction: "outgoing", source: "data-id-outgoing")])),
            "the exact identifier length limit and both trusted data-id direction sources must be accepted");
    }

    private static void IgnoredFieldsDoNotChangeIdentityOrBudget()
    {
        var capture = new WsVisibleCaptureAccumulator();
        var original = Row("stable", "preserved exactly");
        var decorated = Change(Change(original, "order", 999), "irrelevant", new { text = new string('x', 10000), nested = true });
        Check(WsVisibleCaptureAccumulator.MessageBudgetBytes(original) == WsVisibleCaptureAccumulator.MessageBudgetBytes(decorated),
            "unknown metadata and adapter order must not consume the retained message budget");
        Check(capture.Observe(Packet([decorated])), "first row with extra metadata must be accepted");
        Check(!capture.Observe(Packet([Change(decorated, "order", 1), original])),
            "changes to extra metadata and adapter order must not become evidence conflicts");
        var row = capture.Snapshot("account-a", "123@s.whatsapp.net").GetProperty("messages")[0];
        Check(!row.TryGetProperty("irrelevant", out _) && row.GetProperty("order").GetInt32() == 1,
            "snapshot must contain canonical message fields and native first-observed order");
    }

    private static void CountBound()
    {
        var capture = new WsVisibleCaptureAccumulator();
        var rows = Enumerable.Range(0, WsVisibleCaptureAccumulator.MaxMessages).Select(index => Row($"id-{index}", "message")).ToArray();
        Check(capture.Observe(Packet(rows)) && capture.Count == WsVisibleCaptureAccumulator.MaxMessages
            && capture.RemainingMessages == 0 && capture.CapacityReached, "the exact message-count bound must be accepted and reported");
        var remaining = capture.RemainingBytes;
        Check(!capture.Observe(Packet([rows[0], rows[^1]])) && capture.RemainingBytes == remaining,
            "duplicates at the count limit must remain harmless");
        Reject(() => capture.Observe(Packet([rows[0], Row("one-too-many", "message")])), "one new row beyond the count bound must reject");
        Check(capture.Count == WsVisibleCaptureAccumulator.MaxMessages && capture.RemainingBytes == remaining,
            "count overflow must not mutate committed observations");

        var empty = new WsVisibleCaptureAccumulator();
        Reject(() => empty.Observe(Packet(rows.Append(Row("one-too-many", "message")).ToArray())),
            "a first observation beyond the count bound must reject atomically");
        Check(empty.Count == 0 && empty.RemainingBytes == WsVisibleCaptureAccumulator.MaxMessageBytes,
            "oversized first observation must retain no partial message history");
    }

    private static void SingleOriginalLimit()
    {
        var capture = new WsVisibleCaptureAccumulator();
        var exact = Row("largest-supported", new string('x', WsVisibleCaptureAccumulator.MaxMessageCharacters));
        Check(capture.Observe(Packet([exact])), "the server's exact per-original character limit remains supported");
        var empty = new WsVisibleCaptureAccumulator();
        var oversized = Row("oversized", new string('x', WsVisibleCaptureAccumulator.MaxMessageCharacters + 1));
        Check(WsVisibleCaptureAccumulator.MessageBudgetBytes(oversized) < WsVisibleCaptureAccumulator.MaxMessageBytes,
            "per-original limit must be checked independently from aggregate budget");
        Reject(() => empty.Observe(Packet([Row("first-valid", "preserve only after complete validation"), oversized])),
            "an original over the server limit must reject atomically before enqueue", "WS_VISIBLE_CAPTURE_BUDGET");
        Check(empty.Count == 0, "no partial window is retained after a malformed overlength native payload");
    }

    private static void ByteBound()
    {
        // Six UTF-16 string lengths plus 256 bytes of fixed headroom form a
        // cross-runtime upper bound, including JSON escaping and surrogate pairs.
        var unicode = Row("emoji-🙂", "🙂界\u2028\n\t\"\\", source: "dom-方向", timestamp: "", attribution: "verified");
        var expected = 256 + 6 * BudgetFields.Sum(field => unicode.GetProperty(field).GetString()!.Length);
        Check(WsVisibleCaptureAccumulator.MessageBudgetBytes(unicode) == expected,
            "budget must charge UTF-16 code units consistently for emoji, line separators, controls and escapes");
        Check(WsVisibleCaptureAccumulator.MessageBudgetBytes(Row("baseline", string.Empty, source: "custom-source")) > 0,
            "structural budget accounting must allow empty body and custom source without accepting them for observation");

        // Every row costs 256 + 6*n, so three rows can fill the 900000 limit
        // exactly; a single-row charge cannot equal that limit.
        var first = Row("first", new string('x', 50000) + "🙂");
        var second = Row("second", new string('x', 50000) + "界\u2028");
        var thirdBudget = WsVisibleCaptureAccumulator.MaxMessageBytes
            - WsVisibleCaptureAccumulator.MessageBudgetBytes(first) - WsVisibleCaptureAccumulator.MessageBudgetBytes(second);
        var third = RowWithBudget("third", thirdBudget);
        Check(WsVisibleCaptureAccumulator.MessageBudgetBytes(first) + WsVisibleCaptureAccumulator.MessageBudgetBytes(second)
            + WsVisibleCaptureAccumulator.MessageBudgetBytes(third) == WsVisibleCaptureAccumulator.MaxMessageBytes,
            "the exact byte-limit fixture must match the configured budget");
        var capture = new WsVisibleCaptureAccumulator();
        Check(capture.Observe(Packet([first, second, third])) && capture.RemainingBytes == 0
            && capture.Count == 3 && capture.CapacityReached, "the exact serialized upper-bound budget must be accepted");
        Check(!capture.Observe(Packet([third, first])), "duplicates must remain accepted without a change at the byte limit");
        Reject(() => capture.Observe(Packet([Row("extra", "x")])), "a new row after byte-budget exhaustion must reject",
            "WS_VISIBLE_CAPTURE_BUDGET");
        Check(capture.Count == 3 && capture.RemainingBytes == 0, "byte overflow must leave retained rows and budget unchanged");

        // Charges are even, making MaxMessageBytes + 1 impossible. A single
        // row costs 4 modulo 6, so +4 is its first representable excess.
        var excessive = RowWithBudget("too-large", WsVisibleCaptureAccumulator.MaxMessageBytes + 4);
        var empty = new WsVisibleCaptureAccumulator();
        Reject(() => empty.Observe(Packet([excessive])), "the smallest representable single-row budget excess must reject");
        Check(empty.Count == 0 && empty.RemainingBytes == WsVisibleCaptureAccumulator.MaxMessageBytes && !empty.CapacityReached,
            "an over-budget first row must leave the new accumulator unchanged");
        var secondAtSmallestExcess = RowWithBudget("second-too-large", WsVisibleCaptureAccumulator.MaxMessageBytes + 2
            - WsVisibleCaptureAccumulator.MessageBudgetBytes(first));
        Reject(() => empty.Observe(Packet([first, secondAtSmallestExcess])),
            "the smallest representable two-row budget excess must reject atomically");
        Check(empty.Count == 0 && empty.RemainingBytes == WsVisibleCaptureAccumulator.MaxMessageBytes,
            "a two-row budget excess cannot retain the first row");
        var atomic = new WsVisibleCaptureAccumulator();
        atomic.Observe(Packet([first]));
        var before = atomic.RemainingBytes;
        Reject(() => atomic.Observe(Packet([second, excessive], capacityReached: true)),
            "a later oversized row must roll back earlier new rows in the same observation");
        Check(atomic.Count == 1 && atomic.RemainingBytes == before && !atomic.CapacityReached,
            "an over-budget packet cannot partially add rows or latch a capacity signal");
    }

    private static void CapacitySignal()
    {
        var capture = new WsVisibleCaptureAccumulator();
        var first = Row("first", "original");
        capture.Observe(Packet([first]));
        Check(!capture.Observe(Packet([first], capacityReached: true)) && capture.CapacityReached,
            "an adapter capacity signal must latch without inventing new messages");
        Check(!capture.Observe(Packet([first], capacityReached: false)) && capture.CapacityReached,
            "a later packet cannot clear the latched capacity signal");
        Check(capture.Observe(Packet([Row("second", "within budget")])) && capture.Count == 2 && capture.CapacityReached,
            "a capacity signal must preserve evidence merging within the remaining hard bounds");
        var empty = new WsVisibleCaptureAccumulator();
        Check(!empty.Observe(Packet([], capacityReached: true)) && empty.CapacityReached && empty.Count == 0,
            "a capacity-only observation must preserve an empty message history");
    }

    private static void ClearRetainedText()
    {
        var capture = new WsVisibleCaptureAccumulator();
        capture.Observe(Packet([Row("private-id", "retained private text")], capacityReached: true));
        capture.Clear();
        Check(capture.Count == 0 && !capture.MessageIds.Any() && !capture.CapacityReached
            && capture.RemainingMessages == WsVisibleCaptureAccumulator.MaxMessages
            && capture.RemainingBytes == WsVisibleCaptureAccumulator.MaxMessageBytes
            && capture.Snapshot("account-a", "123@s.whatsapp.net").GetProperty("messages").GetArrayLength() == 0,
            "clear must release all retained message text, identifiers, budgets and capacity state");
        capture.Clear();
        Check(capture.Observe(Packet([Row("private-id", "fresh observation")])) && capture.Count == 1,
            "cleared accumulators must not retain previous evidence conflicts");
    }

    private static JsonElement Row(string id, string body, string direction = "incoming", string? source = null,
        string timestamp = "today", string attribution = "direct-author") => JsonSerializer.SerializeToElement(new
        {
            externalMessageId = id, body, direction, directionSource = source ?? (direction == "outgoing" ? "class-message-out" : "class-message-in"),
            timestampText = timestamp, bodyAttribution = attribution,
        });

    private static JsonElement RowWithBudget(string id, int budget)
    {
        var baseline = WsVisibleCaptureAccumulator.MessageBudgetBytes(Row(id, string.Empty));
        Check(budget >= baseline && (budget - baseline) % 6 == 0, "requested budget must be representable by a canonical row");
        var units = (budget - baseline) / 6;
        var body = string.Concat(Enumerable.Repeat("🙂", units / 2)) + (units % 2 == 0 ? string.Empty : "x");
        var row = Row(id, body);
        Check(WsVisibleCaptureAccumulator.MessageBudgetBytes(row) == budget, "budget fixture must contain the expected UTF-16 length");
        return row;
    }

    private static JsonElement Packet(IReadOnlyList<JsonElement> rows, bool capacityReached = false)
        => JsonSerializer.SerializeToElement(new { messages = rows, capacityReached });

    private static JsonElement Change(JsonElement row, string field, object value)
    {
        var fields = row.EnumerateObject().ToDictionary(property => property.Name, property => property.Value.Clone());
        fields[field] = JsonSerializer.SerializeToElement(value);
        return JsonSerializer.SerializeToElement(fields);
    }

    private static JsonElement Remove(JsonElement row, string field)
        => JsonSerializer.SerializeToElement(row.EnumerateObject().Where(property => property.Name != field)
            .ToDictionary(property => property.Name, property => property.Value.Clone()));

    private static void Reject(Action action, string message, string? expectedCode = null)
    {
        try { action(); }
        catch (InvalidDataException exception)
        {
            Check(expectedCode is null || exception.Message == expectedCode,
                $"{message}: expected {expectedCode}, received {exception.Message}");
            return;
        }
        throw new InvalidOperationException(message);
    }

    private static void Check(bool value, string message)
    {
        if (!value) throw new InvalidOperationException(message);
    }
}
