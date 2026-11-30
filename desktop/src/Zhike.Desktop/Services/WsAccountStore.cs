using System.Collections.Concurrent;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Zhike.Desktop.Services;

public sealed record StoredWsAccount(string Id, string DisplayName, string Status, DateTimeOffset? LastSeen = null, string? LastKnownStatus = null, string Purpose = "ordinary", WsNativeAccountSettings? Settings = null, bool Enabled = true);

public sealed record WsNativeAccountSettings(bool AutoAnalysisEnabled = false, bool AiEnabled = true);

[JsonConverter(typeof(JsonStringEnumConverter<WsAuthProfileKind>))]
internal enum WsAuthProfileKind
{
    Unknown,
    Foreground,
    IndependentCollectorV2,
}

internal sealed record WsAuthProfileLocator(string AccountId, WsAuthProfileKind Kind, string ProfileName = "Default")
{
    internal string GetSharedProfileId()
    {
        if (!IsBusinessAccountId(AccountId) || ProfileName != "Default"
            || Kind is not (WsAuthProfileKind.Foreground or WsAuthProfileKind.IndependentCollectorV2))
            throw new WsSharedAuthProfileException("WS_SHARED_PROFILE_INVALID_LOCATOR");

        var safeId = SafeId(AccountId);
        if (safeId.Equals("workbench-ui", StringComparison.OrdinalIgnoreCase)
            || (Kind == WsAuthProfileKind.Foreground && IsReservedForegroundId(safeId)))
            throw new WsSharedAuthProfileException("WS_SHARED_PROFILE_INVALID_LOCATOR");
        return safeId;
    }

    internal static bool IsBusinessAccountId(string? id) => id is { Length: > 0 and <= 120 }
        && char.IsAsciiLetterOrDigit(id[0])
        && id.All(c => char.IsAsciiLetterOrDigit(c) || c is '.' or '_' or ':' or '-');

    private static bool IsReservedForegroundId(string safeId)
    {
        if (safeId.EndsWith("-collector", StringComparison.OrdinalIgnoreCase)) return true;
        var upper = safeId.ToUpperInvariant();
        return upper is "CON" or "PRN" or "AUX" or "NUL"
            || (upper.Length == 4 && upper[3] is >= '1' and <= '9'
                && (upper.StartsWith("COM", StringComparison.Ordinal) || upper.StartsWith("LPT", StringComparison.Ordinal)));
    }

    internal static string SafeId(string? accountId)
    {
        var raw = (accountId ?? string.Empty).Trim();
        if (raw.Length == 0) return string.Empty;
        var normalized = string.Concat(raw.Select(character => char.IsLetterOrDigit(character) || character is '-' or '_' ? character : '_'));
        if (normalized == raw && raw.Length <= 64) return normalized;
        var hash = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(raw))).ToLowerInvariant()[..10];
        return $"{normalized[..Math.Min(normalized.Length, 52)]}-{hash}";
    }
}

internal sealed record WsSharedAuthProfile(string OrdinaryAccountId, string GroupMonitorAccountId, WsAuthProfileLocator Locator,
    string IdentityFingerprint, DateTimeOffset? RevokedAt = null)
{
    internal bool Revoked => RevokedAt.HasValue;

    internal bool Includes(string accountId) => OrdinaryAccountId.Equals(accountId, StringComparison.OrdinalIgnoreCase)
        || GroupMonitorAccountId.Equals(accountId, StringComparison.OrdinalIgnoreCase);
}

// Produced by a trusted native identity evaluator after explicit authorization.
// These opaque fingerprints may never come from web messages or business row labels.
internal sealed record WsSharedAuthProfileVerification(string OrdinaryAccountId, string GroupMonitorAccountId, WsAuthProfileLocator Locator,
    string SelectedIdentityFingerprint, string OrdinaryIdentityFingerprint, string GroupMonitorIdentityFingerprint, DateTimeOffset VerifiedAt)
{
    internal static bool IsFingerprint(string? value) => value is { Length: 64 }
        && value.All(c => c is >= '0' and <= '9' or >= 'a' and <= 'f');
}

internal sealed class WsSharedAuthProfileException(string code) : InvalidOperationException(code);

public static class WsAccountPurpose
{
    public const string Ordinary = "ordinary";
    public const string GroupMonitor = "group-monitor";

    public static bool IsSupported(string? purpose) => purpose is Ordinary or GroupMonitor;
}

/// <summary>
/// Small local account index used before/without the API.  It stores only
/// display metadata and profile ids; WebView2 owns the actual session data in
/// its account-scoped profile directory.
/// </summary>
public sealed class WsAccountStore
{
    private static readonly ConcurrentDictionary<string, SemaphoreSlim> Gates = new(StringComparer.OrdinalIgnoreCase);
    private readonly string _path;
    private readonly string _bindingPath;
    private readonly SemaphoreSlim _gate;
    private readonly JsonSerializerOptions _options = new(JsonSerializerDefaults.Web) { WriteIndented = true };

    public WsAccountStore(string? root = null)
    {
        var basePath = root ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Zhike6", "ws-accounts");
#if STAGE51_ISOLATED_UI
        basePath = Stage51Isolation.MapDataPath(basePath);
#elif S5_QA_ISOLATED
        basePath = S5QaRuntime.MapDataPath(basePath);
#endif
        basePath = Path.GetFullPath(basePath);
        Directory.CreateDirectory(basePath);
        _path = Path.Combine(basePath, "accounts.json");
        // The pre-sharing app rewrites accounts.json on account changes. Keeping
        // pair metadata beside it preserves binding/revocation across those writes.
        _bindingPath = Path.Combine(basePath, "shared-auth-profiles.json");
        _gate = Gates.GetOrAdd(_path, _ => new SemaphoreSlim(1, 1));
    }

    private string CollectorRemovalPath(string id)
    {
        if (!WsAuthProfileLocator.IsBusinessAccountId(id)) throw new ArgumentException("账号标识无效。", nameof(id));
        return Path.Combine(Path.GetDirectoryName(_path)!, "collector-removed-" + WsAuthProfileLocator.SafeId(id) + ".flag");
    }

    internal bool IsCollectorRemoved(string id) => File.Exists(CollectorRemovalPath(id));

    internal void SetCollectorRemoved(string id, bool removed)
    {
        var path = CollectorRemovalPath(id);
        if (removed) File.WriteAllBytes(path, []);
        else File.Delete(path);
    }

    public async Task<IReadOnlyList<StoredWsAccount>> LoadAsync(CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken);
        try
        {
            return await ReadAsync(cancellationToken);
        }
        catch (JsonException)
        {
            // Keep a corrupt file for diagnostics rather than deleting a
            // user's account index or profile data.
            return [];
        }
        finally { _gate.Release(); }
    }

    public async Task SaveAsync(IEnumerable<StoredWsAccount> accounts, CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken);
        try { await WriteAsync(Normalize(accounts), cancellationToken); }
        finally { _gate.Release(); }
    }

    internal Task<WsSharedAuthProfile?> GetSharedAuthProfileAsync(string accountId, CancellationToken cancellationToken = default)
        => ReadSharedAuthProfileAsync(accountId, forAdministration: false, cancellationToken);

    // Administrative lookup can revoke a stale relationship without opening it.
    internal Task<WsSharedAuthProfile?> GetSharedAuthProfileForAdministrationAsync(string accountId, CancellationToken cancellationToken = default)
        => ReadSharedAuthProfileAsync(accountId, forAdministration: true, cancellationToken);

    private async Task<WsSharedAuthProfile?> ReadSharedAuthProfileAsync(string accountId, bool forAdministration, CancellationToken cancellationToken)
    {
        await _gate.WaitAsync(cancellationToken);
        try
        {
            var pair = (await ReadSharedAuthProfilesAsync(cancellationToken)).SingleOrDefault(pair => pair.Includes(accountId));
            if (pair is null) return null;
            if (pair.OrdinaryAccountId != accountId && pair.GroupMonitorAccountId != accountId)
                throw new WsSharedAuthProfileException("WS_SHARED_PROFILE_REAUTH_REQUIRED");
            if (!forAdministration)
            {
                if (pair.Revoked) throw new WsSharedAuthProfileException("WS_SHARED_PROFILE_REAUTH_REQUIRED");
                await ValidateLocalPairAsync(pair, cancellationToken);
            }
            return pair;
        }
        finally { _gate.Release(); }
    }

    internal async Task SetSharedAuthProfileAsync(string ordinaryAccountId, string groupMonitorAccountId,
        WsAuthProfileLocator locator, WsSharedAuthProfileVerification verification, CancellationToken cancellationToken = default)
    {
        if (verification.OrdinaryAccountId != ordinaryAccountId || verification.GroupMonitorAccountId != groupMonitorAccountId
            || verification.Locator != locator || verification.VerifiedAt <= DateTimeOffset.UnixEpoch || verification.VerifiedAt > DateTimeOffset.UtcNow
            || !WsSharedAuthProfileVerification.IsFingerprint(verification.SelectedIdentityFingerprint)
            || verification.SelectedIdentityFingerprint != verification.OrdinaryIdentityFingerprint
            || verification.SelectedIdentityFingerprint != verification.GroupMonitorIdentityFingerprint)
            throw new WsSharedAuthProfileException("WS_SHARED_PROFILE_IDENTITY_UNCONFIRMED");

        var pair = new WsSharedAuthProfile(ordinaryAccountId, groupMonitorAccountId, locator, verification.SelectedIdentityFingerprint);
        ValidatePair(pair);
        await _gate.WaitAsync(cancellationToken);
        try
        {
            await using var writer = LockSharedAuthProfileWriter();
            var pairs = await ReadSharedAuthProfilesAsync(cancellationToken);
            await ValidateLocalPairAsync(pair, cancellationToken);
            var existing = pairs.Where(item => item.Includes(ordinaryAccountId) || item.Includes(groupMonitorAccountId)
                || item.IdentityFingerprint == pair.IdentityFingerprint).ToArray();
            if (existing.Length == 0) pairs.Add(pair);
            else if (existing is [var match] && (match with { RevokedAt = null }) == pair)
            {
                if (match.RevokedAt is not { } revokedAt) return;
                if (verification.VerifiedAt <= revokedAt) throw new WsSharedAuthProfileException("WS_SHARED_PROFILE_REAUTH_REQUIRED");
                pairs[pairs.IndexOf(match)] = pair;
            }
            else throw new WsSharedAuthProfileException("WS_SHARED_PROFILE_BINDING_CONFLICT");

            await WriteAsync(_bindingPath, new SharedAuthProfileIndex(1, pairs), cancellationToken);
        }
        finally { _gate.Release(); }
    }

    internal async Task RevokeSharedAuthProfileAsync(string ordinaryAccountId, string groupMonitorAccountId, CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken);
        try
        {
            await using var writer = LockSharedAuthProfileWriter();
            var pairs = await ReadSharedAuthProfilesAsync(cancellationToken);
            var index = pairs.FindIndex(pair => pair.OrdinaryAccountId == ordinaryAccountId && pair.GroupMonitorAccountId == groupMonitorAccountId);
            if (index < 0) throw new WsSharedAuthProfileException("WS_SHARED_PROFILE_BINDING_CONFLICT");
            if (pairs[index].Revoked) return;
            pairs[index] = pairs[index] with { RevokedAt = DateTimeOffset.UtcNow };
            await WriteAsync(_bindingPath, new SharedAuthProfileIndex(1, pairs), cancellationToken);
        }
        finally { _gate.Release(); }
    }

    private sealed record SharedAuthProfileIndex(int Version, List<WsSharedAuthProfile> Pairs);

    private FileStream LockSharedAuthProfileWriter()
        => File.Open($"{_bindingPath}.lock", FileMode.OpenOrCreate, FileAccess.Write, FileShare.None);

    private async Task<List<WsSharedAuthProfile>> ReadSharedAuthProfilesAsync(CancellationToken cancellationToken)
    {
        FileStream stream;
        try { stream = File.OpenRead(_bindingPath); }
        catch (FileNotFoundException) { return []; }
        catch (IOException) { throw new WsSharedAuthProfileException("WS_SHARED_PROFILE_REAUTH_REQUIRED"); }
        catch (UnauthorizedAccessException) { throw new WsSharedAuthProfileException("WS_SHARED_PROFILE_REAUTH_REQUIRED"); }

        using (stream)
        {
            try
            {
                var index = await JsonSerializer.DeserializeAsync<SharedAuthProfileIndex>(stream, _options, cancellationToken);
                if (index is not { Version: 1, Pairs: { } pairs })
                    throw new WsSharedAuthProfileException("WS_SHARED_PROFILE_REAUTH_REQUIRED");
                var accounts = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                var identities = new HashSet<string>(StringComparer.Ordinal);
                foreach (var pair in pairs)
                {
                    ValidatePair(pair);
                    if (!accounts.Add(pair.OrdinaryAccountId) || !accounts.Add(pair.GroupMonitorAccountId) || !identities.Add(pair.IdentityFingerprint))
                        throw new WsSharedAuthProfileException("WS_SHARED_PROFILE_BINDING_CONFLICT");
                }
                return pairs;
            }
            catch (JsonException) { throw new WsSharedAuthProfileException("WS_SHARED_PROFILE_REAUTH_REQUIRED"); }
            catch (IOException) { throw new WsSharedAuthProfileException("WS_SHARED_PROFILE_REAUTH_REQUIRED"); }
        }
    }

    private static void ValidatePair(WsSharedAuthProfile? pair)
    {
        if (pair is not { Locator: { } locator }
            || !WsAuthProfileLocator.IsBusinessAccountId(pair.OrdinaryAccountId)
            || !WsAuthProfileLocator.IsBusinessAccountId(pair.GroupMonitorAccountId)
            || pair.OrdinaryAccountId.Equals(pair.GroupMonitorAccountId, StringComparison.OrdinalIgnoreCase)
            || (locator.AccountId != pair.OrdinaryAccountId && locator.AccountId != pair.GroupMonitorAccountId)
            || !WsSharedAuthProfileVerification.IsFingerprint(pair.IdentityFingerprint))
            throw new WsSharedAuthProfileException("WS_SHARED_PROFILE_BINDING_CONFLICT");
        locator.GetSharedProfileId();
    }

    private async Task ValidateLocalPairAsync(WsSharedAuthProfile pair, CancellationToken cancellationToken)
    {
        IReadOnlyList<StoredWsAccount> rows;
        try { rows = await ReadAsync(cancellationToken); }
        catch (JsonException) { throw new WsSharedAuthProfileException("WS_SHARED_PROFILE_REAUTH_REQUIRED"); }
        catch (IOException) { throw new WsSharedAuthProfileException("WS_SHARED_PROFILE_REAUTH_REQUIRED"); }
        catch (UnauthorizedAccessException) { throw new WsSharedAuthProfileException("WS_SHARED_PROFILE_REAUTH_REQUIRED"); }
        ValidateMember(pair.OrdinaryAccountId, WsAccountPurpose.Ordinary);
        ValidateMember(pair.GroupMonitorAccountId, WsAccountPurpose.GroupMonitor);

        void ValidateMember(string id, string purpose)
        {
            var safeId = WsAuthProfileLocator.SafeId(id);
            if (safeId.Equals("workbench-ui", StringComparison.OrdinalIgnoreCase)
                || !rows.Any(row => row?.Id == id && row.Purpose == purpose)
                || rows.Count(row => string.Equals(WsAuthProfileLocator.SafeId(row?.Id), safeId, StringComparison.OrdinalIgnoreCase)) != 1)
                throw new WsSharedAuthProfileException("WS_SHARED_PROFILE_BINDING_CONFLICT");
        }
    }

    public async Task<IReadOnlyList<StoredWsAccount>> UpdateAsync(
        Func<IReadOnlyList<StoredWsAccount>, IEnumerable<StoredWsAccount>> change,
        CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken);
        try
        {
            // Keep read, mutation, and atomic replacement within the same gate.
            // Invalid JSON propagates instead of replacing the unreadable index.
            var current = await ReadAsync(cancellationToken);
            var updated = Normalize(change(current));
            if (!current.SequenceEqual(updated)) await WriteAsync(updated, cancellationToken);
            return updated;
        }
        finally { _gate.Release(); }
    }

    private async Task<IReadOnlyList<StoredWsAccount>> ReadAsync(CancellationToken cancellationToken)
    {
        if (!File.Exists(_path)) return [];
        await using var stream = File.OpenRead(_path);
        return await JsonSerializer.DeserializeAsync<List<StoredWsAccount>>(stream, _options, cancellationToken) ?? [];
    }

    private static StoredWsAccount[] Normalize(IEnumerable<StoredWsAccount> accounts) => accounts
        .Where(item => !string.IsNullOrWhiteSpace(item.Id))
        .GroupBy(item => item.Id.Trim(), StringComparer.OrdinalIgnoreCase)
        .Select(group => group.Last() with { Id = group.Key })
        .OrderBy(item => item.DisplayName, StringComparer.OrdinalIgnoreCase)
        .ToArray();

    private async Task WriteAsync(StoredWsAccount[] accounts, CancellationToken cancellationToken)
        => await WriteAsync(_path, accounts, cancellationToken);

    private async Task WriteAsync<T>(string path, T value, CancellationToken cancellationToken)
    {
        var temporary = $"{path}.{Guid.NewGuid():N}.tmp";
        try
        {
            await File.WriteAllTextAsync(temporary, JsonSerializer.Serialize(value, _options), cancellationToken);
            File.Move(temporary, path, true);
        }
        finally
        {
            File.Delete(temporary);
        }
    }
}
