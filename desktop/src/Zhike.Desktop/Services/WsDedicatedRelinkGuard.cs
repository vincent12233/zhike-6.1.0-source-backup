using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;

namespace Zhike.Desktop.Services;

// A slot identifies a local account, not the WhatsApp user behind a new QR login.
// The S5 sidecar observes the same .qr marker at its SQLite write boundary.
internal sealed class WsDedicatedRelinkGuard(Func<string, string> ownedPath)
{
    internal const string Reason = "此专用账号已退出，原账号的群组和监测记录已保留。请点「登录新号码」使用独立账号。";
    private readonly ConcurrentDictionary<string, SemaphoreSlim> _locks = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, byte> _paused = new(StringComparer.OrdinalIgnoreCase);

    private readonly ConcurrentDictionary<string, byte> _freshQr = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, byte> _confirmed = new(StringComparer.OrdinalIgnoreCase);

    internal bool Confirmed(string accountId) => _confirmed.ContainsKey(accountId);
    internal bool Paused(string accountId) => _paused.ContainsKey(accountId);

    private string Marker(string accountId, string suffix)
    {
        var key = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(accountId.ToLowerInvariant())));
        return ownedPath($"dedicated-relink-{key}.{suffix}");
    }

    private static bool Exists(string path)
    {
        try { _ = File.GetAttributes(path); return true; }
        catch (FileNotFoundException) { return false; }
    }

    private static void Mark(string path)
    {
        if (Exists(path)) return;
        using var file = new FileStream(path, FileMode.OpenOrCreate, FileAccess.Write, FileShare.Read);
        file.Flush(flushToDisk: true);
    }

    internal async Task<bool> CheckAsync(string accountId, bool observedQr, bool startCollection,
        Func<CancellationToken, Task<bool>> hasOlderUse, Func<bool> current, CancellationToken cancellationToken)
    {
        var gate = _locks.GetOrAdd(accountId, _ => new SemaphoreSlim(1, 1));
        await gate.WaitAsync(cancellationToken);
        try
        {
            if (!current()) return false;
            if (Confirmed(accountId)) return false;
            var qr = Marker(accountId, "qr");
            var used = Marker(accountId, "used");
            if (observedQr && _freshQr.ContainsKey(accountId) && !Exists(used) && !Exists(qr)) return true;
            if (observedQr)
            {
                _paused[accountId] = 1;
                Mark(qr);
            }
            if (Exists(qr))
            {
                _paused[accountId] = 1;
                // Retain both markers even after a restart. A failed legacy check
                // leaves the pending QR on disk and can be retried without capture.
                if (Exists(used) || await hasOlderUse(cancellationToken))
                {
                    Mark(used);
                    _confirmed[accountId] = 1;
                    return false;
                }
                if (!current()) return false;
                File.Delete(qr);
                _freshQr[accountId] = 1;
            }
            if (startCollection)
            {
                Mark(used);
                _freshQr.TryRemove(accountId, out _);
            }
            _paused.TryRemove(accountId, out _);
            return true;
        }
        finally { gate.Release(); }
    }
}
