using Zhike.Desktop.Services;

static void Check(bool value, string message)
{
    if (!value) throw new InvalidOperationException(message);
}

var committedAt = new DateTimeOffset(2026, 11, 27, 0, 0, 0, TimeSpan.Zero);
var capture = new WsVisibleIncrementalCaptureState("account-a", "conversation-a", "session-a");
Check(capture.AccountId == "account-a" && capture.ConversationKey == "conversation-a" && capture.SessionId == "session-a",
    "capture identity must remain bound to its authorization");
Check(capture.State == "running" && capture.Reason == string.Empty && capture.PendingPacketId == string.Empty
    && capture.LastCommittedAt is null && capture.Accepted == 0, "new authorization must start without committed progress");
Check(capture.ShouldQueue("first") && capture.ShouldQueue("first"), "observing a snapshot must not mark it as committed");
Check(!capture.ShouldQueue("") && !capture.Queued("", "first") && !capture.Queued("packet-a", " "),
    "empty packet identities and fingerprints cannot reserve a snapshot");
Check(!capture.Commit("session-a", "", true, 1, committedAt), "a commit requires an actual pending packet");
Check(capture.Queued("packet-a", "first"), "first visible snapshot must reserve the pending slot");
Check(capture.PendingPacketId == "packet-a" && !capture.ShouldQueue("first") && !capture.ShouldQueue("second")
    && !capture.Queued("packet-b", "second"), "one pending acknowledgement must block all further snapshots");

Check(!capture.Commit("session-old", "packet-a", true, 99, committedAt), "an old authorization cannot commit");
Check(!capture.Commit("session-a", "packet-other", true, 99, committedAt), "a different packet cannot commit");
Check(!capture.Commit("session-a", "packet-a", false, 99, committedAt), "an incomplete acknowledgement cannot commit");
Check(!capture.Commit("session-a", "packet-a", true, -1, committedAt), "negative accepted counts cannot commit");
Check(capture.LastCommittedAt is null && capture.Accepted == 0 && capture.PendingPacketId == "packet-a",
    "rejected acknowledgements must preserve pending work without reporting progress");
Check(capture.Commit("session-a", "packet-a", true, 2, committedAt), "matching complete acknowledgement must commit");
Check(capture.LastCommittedAt == committedAt && capture.Accepted == 2 && capture.PendingPacketId == string.Empty,
    "committed timestamp and accepted count must reflect the acknowledgement");
Check(!capture.ShouldQueue("first") && !capture.Queued("packet-duplicate", "first"),
    "unchanged snapshots must be suppressed after successful commit");
Check(!capture.Commit("session-a", "packet-a", true, 2, committedAt.AddSeconds(1))
    && capture.Accepted == 2 && capture.LastCommittedAt == committedAt, "duplicate acknowledgements cannot double-count progress");

Check(capture.ShouldQueue("second") && capture.Queued("packet-b", "second"), "a changed snapshot must become eligible");
Check(capture.Commit("session-a", "packet-b", true, 3, committedAt.AddSeconds(2)), "second complete snapshot must commit");
Check(capture.Accepted == 5 && capture.LastCommittedAt == committedAt.AddSeconds(2)
    && !capture.ShouldQueue("second") && capture.ShouldQueue("first"), "only the latest committed fingerprint is the baseline");
Check(capture.Queued("packet-c", "third") && capture.Commit("session-a", "packet-c", true, 0, committedAt.AddSeconds(3)),
    "a complete acknowledgement with zero new records must still advance the observed snapshot");
Check(!capture.ShouldQueue("third") && capture.Accepted == 5, "server deduplication must not cause repeated unchanged snapshots");

Check(capture.Queued("packet-pending-at-stop", "fourth"), "prepare an in-flight callback at revocation");
capture.Stop("account_changed");
Check(capture.State == "paused" && capture.Reason == "account_changed" && capture.PendingPacketId == string.Empty,
    "stop must revoke the pending packet and record its reason");
Check(!capture.ShouldQueue("fourth") && !capture.Queued("packet-after-stop", "fourth")
    && !capture.Commit("session-a", "packet-pending-at-stop", true, 9, committedAt.AddSeconds(4)),
    "stopped sessions cannot queue or accept a late callback");
Check(capture.Accepted == 5 && capture.LastCommittedAt == committedAt.AddSeconds(3),
    "stopping must retain only previously acknowledged progress");

var reauthorized = new WsVisibleIncrementalCaptureState("account-a", "conversation-a", "session-b");
Check(reauthorized.ShouldQueue("third") && reauthorized.Queued("packet-new-session", "third"),
    "new explicit authorization must have independent pending and fingerprint state");
Check(!reauthorized.Commit("session-a", "packet-new-session", true, 2, committedAt.AddSeconds(5)),
    "an old session cannot acknowledge a newly authorized packet");
reauthorized.Stop("capture_failed", error: true);
Check(reauthorized.State == "error" && reauthorized.Reason == "capture_failed" && reauthorized.PendingPacketId == string.Empty
    && !reauthorized.ShouldQueue("third") && !reauthorized.Queued("packet-after-error", "third")
    && !reauthorized.Commit("session-b", "packet-new-session", true, 2, committedAt.AddSeconds(6)),
    "error stops must also reject further work and late callbacks");

Console.WriteLine("WS visible incremental capture: commit acknowledgement, unchanged suppression, pending isolation and session revocation pass");
AccumulatorTests.Run();
await HostOrchestrationTests.RunAsync();
