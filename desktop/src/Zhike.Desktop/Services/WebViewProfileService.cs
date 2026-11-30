using Microsoft.Web.WebView2.Core;
using System.Collections.Concurrent;

namespace Zhike.Desktop.Services;

public sealed class WebViewProfileService(string? root = null)
{
#if STAGE51_ISOLATED_UI
    private readonly string _root = Stage51Isolation.MapDataPath(root ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Zhike6", "ws-profiles"));
#elif S5_QA_ISOLATED
    private readonly string _root = S5QaRuntime.MapDataPath(root ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Zhike6", "ws-profiles"));
#else
    private readonly string _root = root ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Zhike6", "ws-profiles");
#endif
    // Foreground accounts retain their existing account-scoped environment.
    // Collector profiles are independently signed in by the user and never
    // read, clone or bootstrap from the foreground or historical collector.
    private readonly ConcurrentDictionary<string, Lazy<Task<CoreWebView2Environment>>> _environments = new(StringComparer.OrdinalIgnoreCase);

    public async Task<CoreWebView2Environment> GetOrCreateProfileAsync(string accountId)
        => await GetOrCreateEnvironmentAsync(accountId).ConfigureAwait(true);

    /// <summary>Independent profile; authentication requires its own user login.</summary>
    public Task<CoreWebView2Environment> GetOrCreateCollectorProfileAsync(string accountId)
        => GetOrCreateEnvironmentAsync(accountId, collector: true);

    /// <summary>The retired authenticated-copy API remains permanently denied.</summary>
    public Task PrepareCollectorProfileAsync(string accountId, CancellationToken cancellationToken = default)
        => Task.FromException(WsCollectionCapability.Denied());

    private async Task<CoreWebView2Environment> GetOrCreateEnvironmentAsync(string accountId, bool collector = false)
    {
        var safeId = WsAuthProfileLocator.SafeId(accountId);
        if (string.IsNullOrWhiteSpace(safeId)) throw new ArgumentException("accountId is required", nameof(accountId));
        var (profileId, profilePath) = GetLocation(safeId, collector);
        return await GetOrCreateEnvironmentAsync(profileId, profilePath, createDirectory: true).ConfigureAwait(true);
    }

    // Pure resolution uses the same locations and keys as the legacy entry points.
    internal (string CacheKey, string DirectoryPath) ResolveSharedAuthProfile(WsAuthProfileLocator locator)
        => GetLocation(locator.GetSharedProfileId(), locator.Kind == WsAuthProfileKind.IndependentCollectorV2);

    // Only call after validating the selected official identity. A missing or
    // redirected profile must not open a different account or a QR in a new path.
    internal Task<CoreWebView2Environment> GetSharedEnvironmentAsync(WsAuthProfileLocator locator, CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var (profileId, profilePath) = ResolveSharedAuthProfile(locator);
        RequireExistingLocalDirectory(profilePath);
        return GetOrCreateEnvironmentAsync(profileId, profilePath, createDirectory: false).WaitAsync(cancellationToken);
    }

    private async Task<CoreWebView2Environment> GetOrCreateEnvironmentAsync(string profileId, string profilePath, bool createDirectory)
    {
        var lazy = _environments.GetOrAdd(profileId, id => new Lazy<Task<CoreWebView2Environment>>(
            () => CreateEnvironmentAsync(profilePath, createDirectory), LazyThreadSafetyMode.ExecutionAndPublication));
        try { return await lazy.Value.ConfigureAwait(true); }
        catch
        {
            _environments.TryRemove(new KeyValuePair<string, Lazy<Task<CoreWebView2Environment>>>(profileId, lazy));
            throw;
        }
    }

    // V2 has a reserved location and cache namespace disjoint from foreground accounts.
    private (string CacheKey, string DirectoryPath) GetLocation(string safeId, bool collector)
        => collector ? ($"collector:{safeId}", CollectorPath(safeId)) : (safeId, Path.Combine(_root, safeId));

    private string CollectorPath(string safeId)
        => Path.Combine(_root, ".independent-collectors-v2", $"{safeId}-collector-v2");

#if S5_QA_ISOLATED
    internal static string PrepareS5QaProfileDirectory(string profilePath, bool createDirectory)
    {
        profilePath = S5QaRuntime.RequireOwnedPath(profilePath);
        S5QaRuntime.ValidateOwnedTree(profilePath);
        if (createDirectory) Directory.CreateDirectory(profilePath);
        else RequireExistingLocalDirectory(profilePath);
        return S5QaRuntime.RequireOwnedPath(profilePath);
    }
#endif

    private static async Task<CoreWebView2Environment> CreateEnvironmentAsync(string profilePath, bool createDirectory)
    {
#if S5_QA_ISOLATED
        profilePath = PrepareS5QaProfileDirectory(profilePath, createDirectory);
#else
        if (createDirectory) Directory.CreateDirectory(profilePath);
        else RequireExistingLocalDirectory(profilePath);
#endif
        var environment = await CoreWebView2Environment.CreateWithOptionsAsync(null, profilePath, new CoreWebView2EnvironmentOptions());
#if S5_QA_ISOLATED
        RequireS5QaEnvironmentDirectory(environment, profilePath);
#endif
        return environment;
    }

#if S5_QA_ISOLATED
    internal static void RequireS5QaEnvironmentDirectory(CoreWebView2Environment environment, string profilePath)
    {
        if (!string.Equals(S5QaRuntime.RequireOwnedPath(environment.UserDataFolder), profilePath, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("WebView2 未使用指定的 S5 QA 配置目录。");
    }
#endif

    private static void RequireExistingLocalDirectory(string profilePath)
    {
        var root = Path.GetPathRoot(profilePath);
        if (!Path.IsPathFullyQualified(profilePath) || root?.StartsWith("\\\\", StringComparison.Ordinal) == true)
            throw new WsSharedAuthProfileException("WS_SHARED_PROFILE_REAUTH_REQUIRED");

        try
        {
            if (OperatingSystem.IsWindows() && new DriveInfo(root!).DriveType == DriveType.Network)
                throw new WsSharedAuthProfileException("WS_SHARED_PROFILE_REAUTH_REQUIRED");

            var ancestors = new Stack<DirectoryInfo>();
            for (var directory = new DirectoryInfo(profilePath); directory is not null; directory = directory.Parent)
                ancestors.Push(directory);
            foreach (var directory in ancestors)
            {
                var attributes = File.GetAttributes(directory.FullName);
                if ((attributes & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != FileAttributes.Directory)
                    throw new WsSharedAuthProfileException("WS_SHARED_PROFILE_REAUTH_REQUIRED");
            }
        }
        catch (IOException) { throw new WsSharedAuthProfileException("WS_SHARED_PROFILE_REAUTH_REQUIRED"); }
        catch (UnauthorizedAccessException) { throw new WsSharedAuthProfileException("WS_SHARED_PROFILE_REAUTH_REQUIRED"); }
    }

    public async Task<bool> ClearProfileAsync(string accountId)
    {
        var safeId = WsAuthProfileLocator.SafeId(accountId);
        if (string.IsNullOrWhiteSpace(safeId)) return false;
        var profileIds = new[] { safeId, $"{safeId}-collector", $"collector:{safeId}" };
        foreach (var profileId in profileIds) _environments.TryRemove(profileId, out _);
        var profilePaths = new[] { Path.Combine(_root, safeId), Path.Combine(_root, $"{safeId}-collector"), CollectorPath(safeId) };
        if (profilePaths.All(path => !Directory.Exists(path))) return true;
        // WebView2 may release profile files slightly after Close(). Retry a
        // bounded number of times and report failure to the caller so the UI
        // cannot claim that a session was cleared when it was not.
        for (var attempt = 0; attempt < 5; attempt++)
        {
            try
            {
                foreach (var profilePath in profilePaths)
                    if (Directory.Exists(profilePath)) Directory.Delete(profilePath, true);
                if (profilePaths.All(path => !Directory.Exists(path))) return true;
            }
            catch (IOException) when (attempt < 4)
            {
                await Task.Delay(100 * (attempt + 1));
            }
            catch (UnauthorizedAccessException) when (attempt < 4)
            {
                await Task.Delay(100 * (attempt + 1));
            }
        }
        return profilePaths.All(path => !Directory.Exists(path));
    }
}
