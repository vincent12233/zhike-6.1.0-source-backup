#if S5_QA_ISOLATED
using System.Diagnostics;
using System.Globalization;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.RegularExpressions;

namespace Zhike.Desktop.Services;

internal sealed class S5QaUpdateException(string code) : InvalidOperationException(code)
{
    public string Code { get; } = code;
}

internal enum S5QaUpdateDecision { Current, Available }

internal sealed record S5QaUpdateBundle(string SourceCommit, string Version, long WindowsRunId);

internal sealed record S5QaUpdateManifest(
    long Sequence, string SourceCommit, string Version, long WindowsRunId, long LinuxRunId,
    long ReleaseId, long AssetId, string AssetName, long Bytes, string Sha256,
    string SigningStatus, DateTimeOffset PublishedAtUtc, Uri AssetUri, Uri DraftUri);

internal sealed record S5QaUpdateStamp(long Sequence, string SourceCommit, string Version,
    long WindowsRunId, long LinuxRunId, long ReleaseId, long AssetId, long Bytes, string Sha256,
    string SigningStatus, DateTimeOffset PublishedAtUtc, string DownloadUrl, string DraftUrl)
{
    public static S5QaUpdateStamp From(S5QaUpdateManifest manifest) => new(manifest.Sequence,
        manifest.SourceCommit, manifest.Version, manifest.WindowsRunId, manifest.LinuxRunId, manifest.ReleaseId,
        manifest.AssetId, manifest.Bytes, manifest.Sha256, manifest.SigningStatus, manifest.PublishedAtUtc,
        manifest.AssetUri.AbsoluteUri, manifest.DraftUri.AbsoluteUri);
}

internal sealed class S5QaVerifiedUpdate
{
    internal S5QaVerifiedUpdate(S5QaUpdateStaging staging, S5QaUpdateManifest manifest)
    {
        Staging = staging;
        Manifest = manifest;
    }

    public S5QaUpdateManifest Manifest { get; }
    internal S5QaUpdateStaging Staging { get; }
}

internal static class S5QaUpdateVerifier
{
    private const string Repository = "vincent12233/zhike-4.2-ws-workbench";
    private const string GithubRoot = "https://github.com/" + Repository + "/releases/";
    private const int ChannelLimit = 64 * 1024;
    private const int BundleLimit = 4 * 1024 * 1024;
    private const long MaxSequence = 9_007_199_254_740_991;
    internal const long MaxInstallerBytes = 512L * 1024L * 1024L;
    private const string StampFile = ".s5-qa-update-channel.json";
    private static readonly object StampLock = new();

    public static S5QaUpdateManifest ParseManifest(string json)
    {
        const string invalid = "channel-invalid";
        if (json.Length > ChannelLimit) throw new S5QaUpdateException(invalid);
        var fields = ParseObject(json, invalid);
        if (fields.Count != 16 || Integer(fields, "schemaVersion", invalid) != 1
            || String(fields, "channel", invalid) != "s5-qa")
            throw new S5QaUpdateException(invalid);

        var sequence = Integer(fields, "sequence", invalid);
        var bytes = Integer(fields, "bytes", invalid);
        var commit = String(fields, "sourceCommit", invalid);
        var sha256 = String(fields, "sha256", invalid);
        var version = String(fields, "version", invalid);
        var assetName = String(fields, "assetName", invalid);
        var signing = String(fields, "signingStatus", invalid);
        var time = String(fields, "publishedAtUtc", invalid);
        if (sequence is < 1 or > MaxSequence || bytes is < 1 or > MaxInstallerBytes
            || !ValidHex(commit, 40) || !ValidHex(sha256, 64) || !ValidVersion(version)
            || assetName != $"zhike-{version}-s5-qa-win-x64-setup.exe"
            || signing is not ("unsigned" or "signed-and-verified")
            || !DateTimeOffset.TryParseExact(time, "yyyy-MM-dd'T'HH:mm:ss.fff'Z'",
                CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal, out var published))
            throw new S5QaUpdateException(invalid);

        var releaseId = PositiveId(String(fields, "releaseId", invalid), invalid);
        var assetId = PositiveId(String(fields, "assetId", invalid), invalid);
        var windowsRunId = PositiveId(String(fields, "windowsRunId", invalid), invalid);
        var asset = String(fields, "downloadUrl", invalid);
        var draft = String(fields, "draftUrl", invalid);
        ValidateReleaseUrls(asset, draft, assetName, windowsRunId);
        return new S5QaUpdateManifest(sequence, commit, version,
            windowsRunId, PositiveId(String(fields, "linuxRunId", invalid), invalid),
            releaseId, assetId, assetName, bytes, sha256, signing, published,
            new Uri(asset), new Uri(draft));
    }

    private static void ValidateReleaseUrls(string asset, string draft, string assetName, long windowsRunId,
        string invalid = "channel-url-unapproved")
    {
        var assetPrefix = GithubRoot + "download/";
        var assetSuffix = "/" + assetName;
        if (!asset.StartsWith(assetPrefix, StringComparison.Ordinal)
            || !asset.EndsWith(assetSuffix, StringComparison.Ordinal)
            || asset.Length <= assetPrefix.Length + assetSuffix.Length)
            throw new S5QaUpdateException(invalid);
        var tag = asset[assetPrefix.Length..^assetSuffix.Length];
        var windowsTagPrefix = "windows-recovery-" + windowsRunId.ToString(CultureInfo.InvariantCulture) + "-";
        if (draft != GithubRoot + "tag/" + tag || (!Regex.IsMatch(tag, @"\Auntagged-[0-9a-f]{20}\z", RegexOptions.CultureInvariant)
            && !(tag.StartsWith(windowsTagPrefix, StringComparison.Ordinal)
                && Regex.IsMatch(tag[windowsTagPrefix.Length..], @"\A[1-9][0-9]{0,18}\z", RegexOptions.CultureInvariant))))
            throw new S5QaUpdateException(invalid);
    }

    public static S5QaUpdateBundle LoadCurrentBundle(string bundleManifestPath)
    {
        const string invalid = "installed-bundle-unverified";
        var fields = ParseObject(ReadBounded(bundleManifestPath, BundleLimit, invalid), invalid);
        var commit = String(fields, "sourceCommit", invalid);
        var version = String(fields, "version", invalid);
        if (!ValidHex(commit, 40) || !ValidVersion(version)
            || String(fields, "distribution", invalid) != "s5-qa"
            || String(fields, "runtime", invalid) != "win-x64"
            || String(fields, "releaseGate", invalid) != "passed"
            || !fields.TryGetValue("sourceCommitIsBase", out var isBase) || isBase.ValueKind != JsonValueKind.True
            || !fields.TryGetValue("sourceWorktreeDirty", out var dirty) || dirty.ValueKind != JsonValueKind.False)
            throw new S5QaUpdateException(invalid);
        return new S5QaUpdateBundle(commit, version,
            PositiveId(String(fields, "windowsRunId", invalid), invalid));
    }

    public static S5QaUpdateBundle LoadInstalledBundle()
    {
        var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        if (!OperatingSystem.IsWindows() || !IsInstalledDirectory(AppContext.BaseDirectory, local)
            || !string.Equals(Path.GetFileName(Environment.ProcessPath), "Zhike.S5.Acceptance.exe", StringComparison.OrdinalIgnoreCase))
            throw new S5QaUpdateException("installed-bundle-unverified");
        return LoadCurrentBundle(Path.Combine(AppContext.BaseDirectory, "bundle-manifest.json"));
    }

    internal static string InstalledBuildLabel(S5QaUpdateBundle? installed) => installed is null
        ? "当前 S5 安装版本 · 未核实"
        : $"当前 S5 安装版本 · {installed.Version} · {installed.SourceCommit[..12]}";

    public static S5QaUpdateDecision Evaluate(S5QaUpdateManifest manifest, S5QaUpdateBundle current,
        S5QaUpdateStamp? previous = null)
    {
        if (previous is not null) CheckAcceptedFloor(manifest, previous);
        if (manifest.SourceCommit == current.SourceCommit) return S5QaUpdateDecision.Current;
        if (manifest.WindowsRunId <= current.WindowsRunId
            || Version.Parse(manifest.Version) < Version.Parse(current.Version))
            throw new S5QaUpdateException("channel-downgrade");
        return S5QaUpdateDecision.Available;
    }

    public static S5QaUpdateStamp? ReadStamp(string qaRoot)
    {
        lock (StampLock) return ReadStamp(S5QaUpdateStaging.RequireQaRoot(qaRoot));
    }

    private static S5QaUpdateStamp? ReadStamp(S5QaDataBoundary qa)
    {
        const string invalid = "channel-state-invalid";
        try
        {
            var path = qa.RequireOwnedPath(Path.Combine(qa.Root, StampFile));
            try { File.GetAttributes(path); }
            catch (FileNotFoundException) { return null; }
            var stamp = JsonSerializer.Deserialize<S5QaUpdateStamp>(ReadBounded(path, ChannelLimit, invalid));
            if (stamp is null || stamp.Sequence is < 1 or > MaxSequence || stamp.WindowsRunId < 1 || stamp.LinuxRunId < 1
                || stamp.ReleaseId < 1 || stamp.AssetId < 1 || stamp.Bytes is < 1 or > MaxInstallerBytes
                || !ValidHex(stamp.SourceCommit, 40) || !ValidHex(stamp.Sha256, 64) || !ValidVersion(stamp.Version)
                || stamp.SigningStatus is not ("unsigned" or "signed-and-verified")
                || stamp.PublishedAtUtc == default || stamp.DownloadUrl is null || stamp.DraftUrl is null)
                throw new S5QaUpdateException(invalid);
            ValidateReleaseUrls(stamp.DownloadUrl, stamp.DraftUrl, $"zhike-{stamp.Version}-s5-qa-win-x64-setup.exe",
                stamp.WindowsRunId, invalid);
            return stamp;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException
            || error is InvalidOperationException and not S5QaUpdateException)
        {
            throw new S5QaUpdateException(invalid);
        }
    }

    private static void CheckAcceptedFloor(S5QaUpdateManifest manifest, S5QaUpdateStamp previous)
    {
        if (manifest.Sequence < previous.Sequence || manifest.WindowsRunId < previous.WindowsRunId
            || Version.Parse(manifest.Version) < Version.Parse(previous.Version))
            throw new S5QaUpdateException("channel-downgrade");
        if ((manifest.Sequence == previous.Sequence || manifest.WindowsRunId == previous.WindowsRunId)
            && S5QaUpdateStamp.From(manifest) != previous)
            throw new S5QaUpdateException("channel-conflict");
    }

    private static void RecordAccepted(S5QaVerifiedUpdate verified)
    {
        const string invalid = "channel-state-invalid";
        var qa = verified.Staging.Qa;
        lock (StampLock)
        {
            var previous = ReadStamp(qa);
            var stamp = S5QaUpdateStamp.From(verified.Manifest);
            if (previous == stamp) return;
            if (previous is not null) CheckAcceptedFloor(verified.Manifest, previous);

            try
            {
                var pending = qa.RequireOwnedPath(Path.Combine(verified.Staging.AttemptDirectory, "channel-pending.json"));
                using (var output = new FileStream(pending, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    JsonSerializer.Serialize(output, stamp);
                    output.Flush(flushToDisk: true);
                }
                var target = qa.RequireOwnedPath(Path.Combine(qa.Root, StampFile));
                File.Move(pending, target, overwrite: true);
            }
            catch (Exception error) when (error is IOException or UnauthorizedAccessException
                || error is InvalidOperationException and not S5QaUpdateException)
            {
                throw new S5QaUpdateException(invalid);
            }
        }
    }

    public static async Task<S5QaVerifiedUpdate> VerifyDownloadAsync(S5QaUpdateStaging staging,
        S5QaUpdateManifest manifest, CancellationToken cancellationToken = default)
    {
        await using var file = staging.OpenInstaller(FileShare.None);
        await CheckBytesAsync(file, manifest, cancellationToken);
        return new S5QaVerifiedUpdate(staging, manifest);
    }

    public static Task LaunchVerifiedAsync(S5QaVerifiedUpdate verified, CancellationToken cancellationToken = default)
    {
        var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        if (!string.Equals(verified.Staging.Qa.Root, Path.Combine(local, S5QaDataBoundary.DirectoryName),
                StringComparison.OrdinalIgnoreCase))
            throw new S5QaUpdateException("installed-bundle-unverified");
        var current = LoadInstalledBundle();
        if (Evaluate(verified.Manifest, current, ReadStamp(verified.Staging.Qa.Root)) != S5QaUpdateDecision.Available)
            throw new S5QaUpdateException("channel-current");
        return LaunchVerifiedCoreAsync(verified, startInfo =>
        {
            using var process = Process.Start(startInfo);
            return process is not null;
        }, cancellationToken);
    }

    internal static async Task LaunchVerifiedCoreAsync(S5QaVerifiedUpdate verified,
        Func<ProcessStartInfo, bool> startProcess, CancellationToken cancellationToken = default)
    {
        await using var file = verified.Staging.OpenInstaller(FileShare.Read);
        await CheckBytesAsync(file, verified.Manifest, cancellationToken);
        var start = new ProcessStartInfo(verified.Staging.InstallerPath)
        {
            UseShellExecute = false,
            WorkingDirectory = verified.Staging.AttemptDirectory,
        };
        start.ArgumentList.Add("/S5UPDATEPARENT=" + Environment.ProcessId.ToString(CultureInfo.InvariantCulture));
        start.ArgumentList.Add("/S5REOPEN");
        start.ArgumentList.Add("/SILENT");
        start.ArgumentList.Add("/SUPPRESSMSGBOXES");
        start.ArgumentList.Add("/NORESTART");

        cancellationToken.ThrowIfCancellationRequested();
        RecordAccepted(verified);
        cancellationToken.ThrowIfCancellationRequested();
        try
        {
            verified.Staging.WriteHandoffMarker(verified.Manifest);
            if (!startProcess(start)) throw new S5QaUpdateException("installer-start-failed");
            verified.Staging.RetainForInstaller();
        }
        catch (Exception error) when (error is System.ComponentModel.Win32Exception or IOException or UnauthorizedAccessException
            || error is InvalidOperationException and not S5QaUpdateException)
        {
            throw new S5QaUpdateException("installer-start-failed");
        }
    }

    internal static bool IsInstalledDirectory(string directory, string localAppData)
    {
        if (!Path.IsPathFullyQualified(directory) || !Path.IsPathFullyQualified(localAppData)) return false;
        var comparison = StringComparison.OrdinalIgnoreCase;
        var full = Path.TrimEndingDirectorySeparator(Path.GetFullPath(directory));
        var local = Path.TrimEndingDirectorySeparator(Path.GetFullPath(localAppData));
        if (string.Equals(full, Path.Combine(local, "Programs", "ZhikeS5Qa"), comparison)) return true;
        var name = Path.GetFileName(full);
        const string prefix = "ZhikeS5QaRecovery";
        if (!string.Equals(Path.GetDirectoryName(full), local, comparison) || !name.StartsWith(prefix, comparison)) return false;
        var suffix = name[prefix.Length..];
        return suffix.Length == 0 || (int.TryParse(suffix, NumberStyles.None, CultureInfo.InvariantCulture, out var slot)
            && slot is >= 2 and <= 32 && suffix == slot.ToString(CultureInfo.InvariantCulture));
    }

    private static async Task CheckBytesAsync(FileStream file, S5QaUpdateManifest manifest, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (manifest.Bytes is < 1 or > MaxInstallerBytes || file.Length != manifest.Bytes)
            throw new S5QaUpdateException("installer-size-mismatch");
        var hash = await SHA256.HashDataAsync(file, cancellationToken);
        if (file.Length != manifest.Bytes || !ValidHex(manifest.Sha256, 64)
            || !CryptographicOperations.FixedTimeEquals(hash, Convert.FromHexString(manifest.Sha256)))
            throw new S5QaUpdateException("installer-hash-mismatch");
    }

    private static string ReadBounded(string path, int limit, string invalid)
    {
        try
        {
            if ((File.GetAttributes(path) & (FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0)
                throw new S5QaUpdateException(invalid);
            using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
            if (file.Length is < 1 || file.Length > limit) throw new S5QaUpdateException(invalid);
            var bytes = new byte[(int)file.Length];
            file.ReadExactly(bytes);
            if (file.ReadByte() != -1) throw new S5QaUpdateException(invalid);
            var text = new System.Text.UTF8Encoding(false, true).GetString(bytes);
            return text.TrimStart('\uFEFF');
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or ArgumentException)
        {
            throw new S5QaUpdateException(invalid);
        }
    }

    private static Dictionary<string, JsonElement> ParseObject(string json, string invalid)
    {
        try
        {
            using var document = JsonDocument.Parse(json, new JsonDocumentOptions { MaxDepth = 16 });
            if (document.RootElement.ValueKind != JsonValueKind.Object) throw new S5QaUpdateException(invalid);
            var fields = new Dictionary<string, JsonElement>(StringComparer.Ordinal);
            foreach (var value in document.RootElement.EnumerateObject())
                if (!fields.TryAdd(value.Name, value.Value.Clone())) throw new S5QaUpdateException(invalid);
            return fields;
        }
        catch (JsonException) { throw new S5QaUpdateException(invalid); }
    }

    private static string String(Dictionary<string, JsonElement> fields, string name, string invalid)
        => fields.TryGetValue(name, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString()! : throw new S5QaUpdateException(invalid);

    private static long Integer(Dictionary<string, JsonElement> fields, string name, string invalid)
        => fields.TryGetValue(name, out var value) && value.ValueKind == JsonValueKind.Number && value.TryGetInt64(out var integer)
            ? integer : throw new S5QaUpdateException(invalid);

    private static long PositiveId(string value, string invalid) => value.Length is > 0 and <= 19
        && value[0] is >= '1' and <= '9' && value.All(char.IsAsciiDigit)
        && long.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out var result)
        ? result : throw new S5QaUpdateException(invalid);

    private static bool ValidHex(string? value, int length) => value?.Length == length
        && value.All(c => char.IsAsciiDigit(c) || c is >= 'a' and <= 'f');

    private static bool ValidVersion(string? value) => value is { Length: > 0 and <= 17 }
        && Regex.IsMatch(value, @"\A(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){2}\z", RegexOptions.CultureInvariant)
        && Version.TryParse(value, out var version) && version.Major <= 65535
        && version.Minor <= 65535 && version.Build <= 65535;
}
#endif
