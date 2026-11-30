namespace Zhike.Desktop.Services;

// One confirmation belongs to one explicit scan request in one account's WebView.
internal sealed class WsDedicatedLoginHandoff(long sessionGeneration)
{
    private long _documentEpoch = -1;
    private long? _firstReadyAt;
    private bool _completed;

    internal bool Observe(long generation, long documentEpoch, bool ready, long nowMilliseconds)
    {
        if (_completed || generation != sessionGeneration || documentEpoch < _documentEpoch) return false;
        if (_documentEpoch != documentEpoch || !ready)
        {
            _documentEpoch = documentEpoch;
            _firstReadyAt = null;
        }
        if (!ready) return false;
        _firstReadyAt ??= nowMilliseconds;
        if (nowMilliseconds - _firstReadyAt < 500) return false;
        _completed = true;
        return true;
    }
}
