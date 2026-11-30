using System.Diagnostics;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using Zhike.Desktop.Services;

if (args is ["--stage-windows-fixture", var installer, var bundle, var fixtureRoot])
{
    await StageWindowsFixtureAsync(installer, bundle, fixtureRoot);
    return;
}
Assert(args.Length == 0, "unknown updater test arguments");

var scratch = Directory.CreateTempSubdirectory("zhike-updater-runtime-").FullName;
try
{
    await VerifyRuntimeAsync(scratch);
    Console.WriteLine("S5 updater verifier, QA-only staging and process handoff passed.");
    Console.WriteLine(JsonSerializer.Serialize(new
    {
        passed = true, hashMismatchRejected = true, rollbackRejected = true, productionBundleRejected = true,
        unboundDownloadRejected = true, retainedInstallerCleanupChecked = true, windowsProcessStartChecked = OperatingSystem.IsWindows(),
    }));
}
finally { Directory.Delete(scratch, recursive: true); }

static JsonObject Channel(string version, string commit, long windowsRunId, long bytes, string hash)
{
    const string prefix = "https://github.com/vincent12233/zhike-4.2-ws-workbench/releases/";
    const string slug = "untagged-a185543839c0855d257b";
    var assetName = $"zhike-{version}-s5-qa-win-x64-setup.exe";
    return new JsonObject
    {
        ["schemaVersion"] = 1, ["channel"] = "s5-qa", ["sequence"] = 2, ["sourceCommit"] = commit,
        ["version"] = version, ["publishedAtUtc"] = "2026-11-24T20:00:00.000Z", ["linuxRunId"] = "101",
        ["windowsRunId"] = windowsRunId.ToString(CultureInfo.InvariantCulture), ["releaseId"] = "303", ["assetId"] = "404",
        ["assetName"] = assetName, ["sha256"] = hash, ["bytes"] = bytes, ["signingStatus"] = "unsigned",
        ["downloadUrl"] = prefix + "download/" + slug + "/" + assetName, ["draftUrl"] = prefix + "tag/" + slug,
    };
}

static async Task VerifyRuntimeAsync(string scratch)
{
    var qa = new S5QaDataBoundary(scratch);
    using var owner = qa.Acquire();
    var commit = new string('a', 40);
    var earlier = new string('b', 40);
    var payload = "synthetic QA installer bytes"u8.ToArray();
    var hash = Convert.ToHexStringLower(SHA256.HashData(payload));
    var channel = Channel("6.1.0", commit, 45475842677, payload.LongLength, hash);
    var json = channel.ToJsonString();
    var manifest = S5QaUpdateVerifier.ParseManifest(json);
    Assert(manifest.Sequence == 2 && manifest.WindowsRunId == 45475842677, "official private draft metadata");
    VerifyDownloadBoundary(manifest.AssetUri);
    var tagged = json.Replace("untagged-a185543839c0855d257b", "windows-recovery-45475842677-1", StringComparison.Ordinal);
    Assert(S5QaUpdateVerifier.ParseManifest(tagged).AssetId == manifest.AssetId, "exact CI run tag accepted");
    Reject("channel-url-unapproved", () => S5QaUpdateVerifier.ParseManifest(tagged.Replace("45475842677-1", "444-1", StringComparison.Ordinal)));
    Reject("channel-url-unapproved", () => S5QaUpdateVerifier.ParseManifest(json.Replace("https://github.com/", "https://github.com.attacker.invalid/", StringComparison.Ordinal)));
    Reject("channel-url-unapproved", () => S5QaUpdateVerifier.ParseManifest(json.Replace("/releases/download/", "/releases/download/%2e%2e/", StringComparison.Ordinal)));
    var withQuery = channel.DeepClone().AsObject();
    withQuery["downloadUrl"] = manifest.AssetUri + "?private=x";
    Reject("channel-url-unapproved", () => S5QaUpdateVerifier.ParseManifest(withQuery.ToJsonString()));
    Reject("channel-invalid", () => S5QaUpdateVerifier.ParseManifest(json.Replace("\"sequence\":2", "\"sequence\":2,\"sequence\":2", StringComparison.Ordinal)));
    foreach (var (field, value) in new (string, JsonNode)[]
    {
        ("sequence", JsonValue.Create(0)!), ("sequence", JsonValue.Create(9_007_199_254_740_992L)!),
        ("schemaVersion", JsonValue.Create(2)!), ("channel", JsonValue.Create("production")!),
        ("sourceCommit", JsonValue.Create(commit.ToUpperInvariant())!), ("sha256", JsonValue.Create(new string('z', 64))!),
        ("bytes", JsonValue.Create(S5QaUpdateVerifier.MaxInstallerBytes + 1)!), ("windowsRunId", JsonValue.Create(17)!),
        ("windowsRunId", JsonValue.Create("015")!), ("linuxRunId", JsonValue.Create("0")!),
        ("signingStatus", JsonValue.Create("unknown")!), ("publishedAtUtc", JsonValue.Create("yesterday")!),
        ("assetName", JsonValue.Create("zhike-6.1.0-win-x64-setup.exe")!),
    })
    {
        var bad = channel.DeepClone().AsObject();
        bad[field] = value;
        Reject("channel-invalid", () => S5QaUpdateVerifier.ParseManifest(bad.ToJsonString()));
    }

    var bundlePath = Path.Combine(scratch, "bundle-manifest.json");
    var installedJson = JsonSerializer.Serialize(new
    {
        sourceCommit = earlier, distribution = "s5-qa", runtime = "win-x64", releaseGate = "passed",
        sourceCommitIsBase = true, sourceWorktreeDirty = false, version = "6.1.0", windowsRunId = "45475842676",
    });
    await File.WriteAllTextAsync(bundlePath, installedJson);
    var installed = S5QaUpdateVerifier.LoadCurrentBundle(bundlePath);
    Assert(S5QaUpdateVerifier.InstalledBuildLabel(installed) == "当前 S5 安装版本 · 6.1.0 · bbbbbbbbbbbb", "verified installed version displays the short current commit locally");
    Assert(S5QaUpdateVerifier.InstalledBuildLabel(null) == "当前 S5 安装版本 · 未核实", "unverified installation does not display version or source labels");
    Assert(S5QaUpdateVerifier.Evaluate(manifest, installed) == S5QaUpdateDecision.Available, "same version newer CI commit available");
    Assert(S5QaUpdateVerifier.Evaluate(manifest, installed with { SourceCommit = commit }) == S5QaUpdateDecision.Current, "same commit current");
    Reject("channel-downgrade", () => S5QaUpdateVerifier.Evaluate(manifest, installed with { WindowsRunId = manifest.WindowsRunId }));
    Reject("channel-downgrade", () => S5QaUpdateVerifier.Evaluate(manifest, installed with { Version = "6.1.1" }));
    var stamp = S5QaUpdateStamp.From(manifest);
    Assert(S5QaUpdateVerifier.Evaluate(manifest, installed, stamp) == S5QaUpdateDecision.Available, "exact accepted retry available");
    Reject("channel-downgrade", () => S5QaUpdateVerifier.Evaluate(manifest with { Sequence = stamp.Sequence - 1 }, installed, stamp));
    Reject("channel-conflict", () => S5QaUpdateVerifier.Evaluate(manifest with { AssetId = stamp.AssetId + 1 }, installed, stamp));
    Reject("channel-conflict", () => S5QaUpdateVerifier.Evaluate(manifest with { LinuxRunId = stamp.LinuxRunId + 1 }, installed, stamp));
    foreach (var badBundle in new[]
    {
        installedJson.Replace("s5-qa", "production", StringComparison.Ordinal),
        installedJson.Replace("passed", "development-snapshot", StringComparison.Ordinal),
        installedJson.Replace("\"sourceWorktreeDirty\":false", "\"sourceWorktreeDirty\":true", StringComparison.Ordinal),
        installedJson.Replace(earlier, new string('z', 40), StringComparison.Ordinal),
        installedJson.Replace(",\"windowsRunId\":\"45475842676\"", "", StringComparison.Ordinal),
    })
    {
        await File.WriteAllTextAsync(bundlePath, badBundle);
        Reject("installed-bundle-unverified", () => S5QaUpdateVerifier.LoadCurrentBundle(bundlePath));
    }
    Assert(S5QaUpdateVerifier.IsInstalledDirectory(Path.Combine(scratch, "Programs", "ZhikeS5Qa"), scratch), "primary installed path");
    Assert(S5QaUpdateVerifier.IsInstalledDirectory(Path.Combine(scratch, "ZhikeS5QaRecovery32"), scratch), "numbered installed path");
    Assert(!S5QaUpdateVerifier.IsInstalledDirectory(Path.Combine(scratch, "ZhikeS5QaRecovery02"), scratch), "lookalike install path rejected");
    Reject("installed-bundle-unverified", () => S5QaUpdateVerifier.LoadInstalledBundle());
    var production = Path.Combine(scratch, "Zhike6");
    Directory.CreateDirectory(production);
    var productionMarker = Path.Combine(production, "untouched");
    await File.WriteAllTextAsync(productionMarker, "private synthetic production sentinel");
    Reject("staging-path-unverified", () => S5QaUpdateStaging.Create(production));

    using (var staging = S5QaUpdateStaging.Create(qa.Root))
    {
        Assert(staging.InstallerPath.StartsWith(qa.Root + Path.DirectorySeparatorChar, StringComparison.Ordinal)
            && Path.GetFileName(staging.InstallerPath) == "update.exe" && !File.Exists(staging.InstallerPath), "fixed owned empty staging");
        await File.WriteAllBytesAsync(staging.InstallerPath, [..payload, 0]);
        await RejectAsync("installer-size-mismatch", () => S5QaUpdateVerifier.VerifyDownloadAsync(staging, manifest));
        await File.WriteAllBytesAsync(staging.InstallerPath, new byte[payload.Length]);
        await RejectAsync("installer-hash-mismatch", () => S5QaUpdateVerifier.VerifyDownloadAsync(staging, manifest));
        await File.WriteAllBytesAsync(staging.InstallerPath, payload);
        var verified = await S5QaUpdateVerifier.VerifyDownloadAsync(staging, manifest);
        Assert(S5QaUpdateVerifier.ReadStamp(qa.Root) is null, "download does not commit install state");
        await File.WriteAllBytesAsync(staging.InstallerPath, new byte[payload.Length]);
        var invoked = false;
        await RejectAsync("installer-hash-mismatch", () => S5QaUpdateVerifier.LaunchVerifiedCoreAsync(verified, _ => invoked = true));
        Assert(!invoked && S5QaUpdateVerifier.ReadStamp(qa.Root) is null, "replaced file neither launched nor recorded");
        await File.WriteAllBytesAsync(staging.InstallerPath, payload);
        await RejectAsync("installer-start-failed", () => S5QaUpdateVerifier.LaunchVerifiedCoreAsync(verified, start =>
        {
            AssertStart(start, staging.InstallerPath);
            return false;
        }));
        Assert(S5QaUpdateVerifier.ReadStamp(qa.Root) == stamp, "accepted sequence persisted, retry permitted after failed launch");
        await S5QaUpdateVerifier.LaunchVerifiedCoreAsync(verified, start =>
        {
            AssertStart(start, staging.InstallerPath);
            if (OperatingSystem.IsWindows())
            {
                try
                {
                    using var noWrite = new FileStream(staging.InstallerPath, FileMode.Open, FileAccess.Write, FileShare.ReadWrite);
                    throw new Exception("handoff permitted file replacement");
                }
                catch (IOException) { }
            }
            invoked = true;
            return true;
        });
        Assert(invoked, "valid native handoff requested");
        staging.Dispose();
        Assert(File.Exists(staging.InstallerPath), "staging retained until installer takes ownership");
        S5QaUpdateStaging.CleanupInstalled(qa.Root, installed);
        Assert(File.Exists(staging.InstallerPath), "uninstalled recent attempt retained");
        var completed = installed with { WindowsRunId = manifest.WindowsRunId, SourceCommit = manifest.SourceCommit };
        using (var running = new FileStream(staging.InstallerPath, FileMode.Open, FileAccess.Read, FileShare.None))
        {
            S5QaUpdateStaging.CleanupInstalled(qa.Root, completed);
            Assert(File.Exists(staging.InstallerPath), "still-open installer retained");
        }
        var foreign = Path.Combine(staging.AttemptDirectory, "foreign-file");
        File.WriteAllText(foreign, "leave intact");
        S5QaUpdateStaging.CleanupInstalled(qa.Root, completed);
        Assert(File.Exists(staging.InstallerPath) && File.Exists(foreign), "unexpected contents block cleanup");
        File.Delete(foreign);
        S5QaUpdateStaging.CleanupInstalled(qa.Root, completed);
        Assert(!Directory.Exists(staging.AttemptDirectory), "completed owned installer removed after process release");
    }

    using (var staging = S5QaUpdateStaging.Create(qa.Root))
    {
        await File.WriteAllBytesAsync(staging.InstallerPath, payload);
        var verified = await S5QaUpdateVerifier.VerifyDownloadAsync(staging, manifest);
        await S5QaUpdateVerifier.LaunchVerifiedCoreAsync(verified, _ => true);
        File.SetLastWriteTimeUtc(Directory.EnumerateFiles(staging.AttemptDirectory).Single(file => file != staging.InstallerPath),
            DateTime.UtcNow.AddDays(-8));
        S5QaUpdateStaging.CleanupInstalled(qa.Root, installed);
        Assert(!Directory.Exists(staging.AttemptDirectory), "only marked stale package removed");
    }

    using (var linkAttempt = S5QaUpdateStaging.Create(qa.Root))
    {
        if (!OperatingSystem.IsWindows())
        {
            File.CreateSymbolicLink(linkAttempt.InstallerPath, productionMarker);
            await RejectAsync("staging-path-unverified", () => S5QaUpdateVerifier.VerifyDownloadAsync(linkAttempt, manifest));
        }
        else
        {
            Assert(CreateHardLinkW(linkAttempt.InstallerPath, productionMarker, IntPtr.Zero), "synthetic hardlink created");
            await RejectAsync("staging-path-unverified", () => S5QaUpdateVerifier.VerifyDownloadAsync(linkAttempt, manifest));
        }
    }
    Assert(await File.ReadAllTextAsync(productionMarker) == "private synthetic production sentinel", "production lookalike intact");
    if (OperatingSystem.IsWindows()) await VerifyWindowsProcessStartAsync(qa, manifest.WindowsRunId + 1);
}

static void VerifyDownloadBoundary(Uri asset)
{
    const string redirect = "https://release-assets.githubusercontent.com/github-production-release-asset/test?candidate=exact";
    const string competing = "https://objects.githubusercontent.com/github-production-release-asset-2e65be/other?candidate=exact";
    var gate = new S5QaUpdateDownloadGate(asset);
    Assert(!gate.AcceptDownload(asset.AbsoluteUri) && !gate.AcceptNavigation(redirect, 4, true),
        "download or redirect before exact asset navigation rejected");
    Assert(gate.AcceptNavigation(asset.AbsoluteUri, 4, false), "exact owned initial navigation accepted");
    Assert(!gate.AcceptNavigation(redirect, 5, true) && !gate.AcceptDownload(redirect), "unrelated navigation cannot bind redirect");
    Assert(gate.AcceptNavigation(redirect, 4, true) && gate.AcceptDownload(redirect), "exact bound redirect and signed query accepted");
    Assert(!gate.AcceptDownload(redirect.Replace("candidate=exact", "candidate=other", StringComparison.Ordinal))
        && !gate.AcceptDownload(competing), "same CDN path with another query and unobserved CDN both rejected");
    var lookalike = redirect.Replace("release-assets.githubusercontent.com/", "release-assets.githubusercontent.com.attacker.invalid/", StringComparison.Ordinal);
    Assert(!gate.AcceptNavigation(lookalike, 4, true) && !gate.AcceptDownload(asset.AbsoluteUri)
        && !gate.AcceptNavigation(redirect, 4, true), "unapproved redirect permanently rejects current transfer");
}

static async Task VerifyWindowsProcessStartAsync(S5QaDataBoundary qa, long windowsRunId)
{
    using var staging = S5QaUpdateStaging.Create(qa.Root);
    var systemExecutable = Path.Combine(Environment.SystemDirectory, "where.exe");
    File.Copy(systemExecutable, staging.InstallerPath);
    await using var input = File.OpenRead(systemExecutable);
    var hash = Convert.ToHexStringLower(await SHA256.HashDataAsync(input));
    var channel = Channel("6.1.0", new string('f', 40), windowsRunId, input.Length, hash);
    channel["sequence"] = 3;
    var manifest = S5QaUpdateVerifier.ParseManifest(channel.ToJsonString());
    var checkedUpdate = await S5QaUpdateVerifier.VerifyDownloadAsync(staging, manifest);
    await S5QaUpdateVerifier.LaunchVerifiedCoreAsync(checkedUpdate, start =>
    {
        AssertStart(start, staging.InstallerPath);
        start.CreateNoWindow = true;
        start.RedirectStandardOutput = true;
        start.RedirectStandardError = true;
        using var process = Process.Start(start) ?? throw new Exception("Windows process loader rejected checked handle");
        if (!process.WaitForExit(5000))
        {
            process.Kill();
            throw new Exception("Synthetic Windows loader process did not exit promptly.");
        }
        return true;
    });
    S5QaUpdateStaging.CleanupInstalled(qa.Root, new S5QaUpdateBundle(manifest.SourceCommit, manifest.Version, windowsRunId));
    Assert(!Directory.Exists(staging.AttemptDirectory), "released executable eligible for cleanup after Windows process exits");
}

static async Task StageWindowsFixtureAsync(string installer, string bundlePath, string fixtureRoot)
{
    var bundle = S5QaUpdateVerifier.LoadCurrentBundle(bundlePath);
    Assert(bundle.WindowsRunId > 1, "Windows CI fixture needs a real bundle run id");
    Assert(!Directory.Exists(fixtureRoot) && !File.Exists(fixtureRoot), "fixture must have a fresh unrelated root");
    var qa = new S5QaDataBoundary(fixtureRoot);
    using var owner = qa.Acquire();
    await using var input = File.OpenRead(installer);
    Assert(input.Length is > 0 and <= S5QaUpdateVerifier.MaxInstallerBytes, "fixture has a bounded installer");
    var hash = Convert.ToHexStringLower(await SHA256.HashDataAsync(input));
    input.Position = 0;
    var candidate = S5QaUpdateVerifier.ParseManifest(Channel(bundle.Version, bundle.SourceCommit,
        bundle.WindowsRunId, input.Length, hash).ToJsonString());
    var currentRejected = S5QaUpdateVerifier.Evaluate(candidate, bundle) == S5QaUpdateDecision.Current;
    Assert(currentRejected, "same commit is blocked before download");
    var older = bundle with { SourceCommit = new string(bundle.SourceCommit[0] == 'a' ? 'b' : 'a', 40), WindowsRunId = bundle.WindowsRunId - 1 };
    Assert(S5QaUpdateVerifier.Evaluate(candidate, older) == S5QaUpdateDecision.Available, "candidate is newer than synthetic installed floor");
    var staging = S5QaUpdateStaging.Create(qa.Root);
    await using (var output = new FileStream(staging.InstallerPath, FileMode.CreateNew, FileAccess.Write, FileShare.None))
        await input.CopyToAsync(output);
    var verified = await S5QaUpdateVerifier.VerifyDownloadAsync(staging, candidate);
    Console.WriteLine(JsonSerializer.Serialize(new { installerPath = staging.InstallerPath, currentRejected, verified = true, downloaded = 1,
        sha256 = verified.Manifest.Sha256, bytes = verified.Manifest.Bytes }));
}

static void AssertStart(ProcessStartInfo start, string path)
{
    string[] expected = [$"/S5UPDATEPARENT={Environment.ProcessId}", "/S5REOPEN", "/SILENT", "/SUPPRESSMSGBOXES", "/NORESTART"];
    Assert(start.FileName == path && start.WorkingDirectory == Path.GetDirectoryName(path)
        && !start.UseShellExecute && string.IsNullOrEmpty(start.Verb) && start.ArgumentList.SequenceEqual(expected), "fixed non-shell Inno handoff");
}

static void Reject(string code, Action action)
{
    try { action(); }
    catch (S5QaUpdateException rejected) when (rejected.Code == code) { return; }
    throw new Exception($"Expected controlled rejection {code}.");
}

static async Task RejectAsync(string code, Func<Task> action)
{
    try { await action(); }
    catch (S5QaUpdateException rejected) when (rejected.Code == code) { return; }
    throw new Exception($"Expected controlled rejection {code}.");
}

static void Assert(bool value, string detail)
{
    if (!value) throw new Exception(detail);
}

[DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
[return: MarshalAs(UnmanagedType.Bool)]
static extern bool CreateHardLinkW(string fileName, string existingFileName, IntPtr securityAttributes);
