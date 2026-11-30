namespace Zhike.Desktop.Services;

/// <summary>
/// Tracks one explicitly authorized visible conversation capture session.
/// A queued snapshot becomes the deduplication baseline only after its matching
/// complete server acknowledgement. Reauthorization requires a new instance.
/// </summary>
internal sealed class WsVisibleIncrementalCaptureState
{
    private readonly object _sync = new();
    private string _state = "running";
    private string _reason = string.Empty;
    private string _pendingPacketId = string.Empty;
    private string _pendingFingerprint = string.Empty;
    private string? _lastCommittedFingerprint;
    private DateTimeOffset? _lastCommittedAt;
    private int _accepted;

    public WsVisibleIncrementalCaptureState(string accountId, string conversationKey, string sessionId)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(accountId);
        ArgumentException.ThrowIfNullOrWhiteSpace(conversationKey);
        ArgumentException.ThrowIfNullOrWhiteSpace(sessionId);
        AccountId = accountId;
        ConversationKey = conversationKey;
        SessionId = sessionId;
    }

    public string AccountId { get; }
    public string ConversationKey { get; }
    public string SessionId { get; }
    public string State { get { lock (_sync) return _state; } }
    public string Reason { get { lock (_sync) return _reason; } }
    public string PendingPacketId { get { lock (_sync) return _pendingPacketId; } }
    public DateTimeOffset? LastCommittedAt { get { lock (_sync) return _lastCommittedAt; } }
    public int Accepted { get { lock (_sync) return _accepted; } }

    public bool ShouldQueue(string fingerprint)
    {
        lock (_sync) return ShouldQueueCore(fingerprint);
    }

    public bool Queued(string packetId, string fingerprint)
    {
        lock (_sync)
        {
            if (string.IsNullOrWhiteSpace(packetId) || !ShouldQueueCore(fingerprint)) return false;
            _pendingPacketId = packetId;
            _pendingFingerprint = fingerprint;
            return true;
        }
    }

    public bool Commit(string sessionId, string packetId, bool complete, int accepted, DateTimeOffset committedAt)
    {
        lock (_sync)
        {
            if (_state != "running" || !complete || _pendingPacketId.Length == 0
                || !string.Equals(SessionId, sessionId, StringComparison.Ordinal)
                || !string.Equals(_pendingPacketId, packetId, StringComparison.Ordinal)
                || accepted < 0 || accepted > int.MaxValue - _accepted)
                return false;

            _lastCommittedFingerprint = _pendingFingerprint;
            _lastCommittedAt = committedAt;
            _accepted += accepted;
            ClearPending();
            return true;
        }
    }

    public void Stop(string reason, bool error = false)
    {
        lock (_sync)
        {
            _state = error ? "error" : "paused";
            _reason = reason ?? string.Empty;
            ClearPending();
        }
    }

    private bool ShouldQueueCore(string fingerprint)
        => _state == "running"
            && _pendingPacketId.Length == 0
            && !string.IsNullOrWhiteSpace(fingerprint)
            && !string.Equals(_lastCommittedFingerprint, fingerprint, StringComparison.Ordinal);

    private void ClearPending()
    {
        _pendingPacketId = string.Empty;
        _pendingFingerprint = string.Empty;
    }
}
