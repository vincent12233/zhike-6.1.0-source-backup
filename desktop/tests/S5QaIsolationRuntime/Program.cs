using System.Diagnostics;
using System.Runtime.InteropServices;
using Zhike.Desktop.Services;

static void Check(bool result, string message)
{
    if (!result) throw new InvalidOperationException(message);
}

static void Reject(Action action)
{
    try { action(); }
    catch (InvalidOperationException) { return; }
    catch (IOException) { return; }
    throw new InvalidOperationException("The QA data boundary accepted an unsafe operation.");
}

static void CreateDirectoryRedirection(string path, string target)
{
    if (!OperatingSystem.IsWindows())
    {
        Directory.CreateSymbolicLink(path, target);
        return;
    }
    // Junctions require no symbolic-link privilege and can be made under the
    // synthetic local test tree by an ordinary Windows account.
    var command = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "cmd.exe"))
    {
        UseShellExecute = false, CreateNoWindow = true,
        ArgumentList = { "/d", "/c", "mklink", "/J", path, target },
    };
    using var process = Process.Start(command) ?? throw new InvalidOperationException("Could not create the fixture junction.");
    if (!process.WaitForExit(10_000) || process.ExitCode != 0)
        throw new InvalidOperationException("Could not create the fixture junction.");
}

var root = Directory.CreateTempSubdirectory("zhike-s5-qa-");
try
{
    var prod = Directory.CreateDirectory(Path.Combine(root.FullName, "Zhike6"));
    var original = Path.Combine(prod.FullName, "workspace.sqlite");
    File.WriteAllText(original, "synthetic production marker");
    Check(S5QaRuntime.ParseLaunchMode([]) == S5QaLaunchMode.Offline, "The default shortcut must start offline.");
    Check(S5QaRuntime.ParseLaunchMode(["--enable-live-whatsapp"]) == S5QaLaunchMode.Scan, "The explicit live request was not recognized.");
    Reject(() => S5QaRuntime.ParseLaunchMode(["--qa-data-root", prod.FullName]));
    Reject(() => S5QaRuntime.ParseLaunchMode(["--enable-live-whatsapp", "--enable-live-whatsapp"]));
    Reject(() => S5QaRuntime.ParseLaunchMode(["--enable-live-whatsapp=true"]));

    Check(S5QaRuntime.ParseLaunchMode(["--test-customer-workspace"]) == S5QaLaunchMode.CustomerWorkspace, "The dedicated customer entry was not recognized.");
    Reject(() => S5QaRuntime.ParseLaunchMode(["--enable-live-whatsapp", "--test-customer-workspace"]));
    Reject(() => S5QaRuntime.ParseLaunchMode(["--test-customer-workspace=true"]));
    Reject(() => S5QaRuntime.ParseLaunchMode(["--test-customer-workspace", "--qa-data-root", prod.FullName]));

    var primaryInstall = Path.Combine(root.FullName, "Programs", "ZhikeS5Qa");
    var recoveryInstall = Path.Combine(root.FullName, "ZhikeS5QaRecovery");
    Check(S5QaRuntime.ResolveAppUserModelId(primaryInstall, root.FullName, S5QaLaunchMode.Offline) == "Zhike.S5.Acceptance", "The existing primary offline identity drifted.");
    Check(S5QaRuntime.ResolveAppUserModelId(primaryInstall, root.FullName, S5QaLaunchMode.Scan) == "Zhike.S5.Acceptance.Scan", "The primary scan shortcut needs its matching process identity.");
    Check(S5QaRuntime.ResolveAppUserModelId(recoveryInstall + Path.DirectorySeparatorChar, root.FullName, S5QaLaunchMode.Offline) == "Zhike.S5.Acceptance.Recovery", "The fixed repair copy must retain its separate offline shell identity.");
    Check(S5QaRuntime.ResolveAppUserModelId(recoveryInstall, root.FullName, S5QaLaunchMode.Scan) == "Zhike.S5.Acceptance.Recovery.Scan", "The repair scan shortcut needs its matching process identity.");
    Check(S5QaRuntime.ResolveAppUserModelId(Path.Combine(root.FullName, "other", "ZhikeS5QaRecovery"), root.FullName, S5QaLaunchMode.Scan) == "Zhike.S5.Acceptance.Scan", "A matching folder name alone must not acquire the repair identity.");
    Check(S5QaRuntime.ResolveAppUserModelId(recoveryInstall + "-copy", root.FullName, S5QaLaunchMode.Offline) == "Zhike.S5.Acceptance", "The repair identity must have an exact directory match.");
    Check(S5QaRuntime.ResolveAppUserModelId(primaryInstall, root.FullName, S5QaLaunchMode.CustomerWorkspace) == "Zhike.S5.Acceptance.Customers", "Customer acceptance needs a separate primary identity.");
    Check(S5QaRuntime.ResolveAppUserModelId(recoveryInstall, root.FullName, S5QaLaunchMode.CustomerWorkspace) == "Zhike.S5.Acceptance.Recovery.Customers", "The customer repair shortcut lost its own identity.");
    for (var slot = 2; slot <= 32; slot++)
    {
        var numberedInstall = recoveryInstall + slot;
        var numberedAppId = "Zhike.S5.Acceptance.Recovery" + slot;
        Check(S5QaRuntime.ResolveAppUserModelId(numberedInstall, root.FullName, S5QaLaunchMode.CustomerWorkspace) == numberedAppId + ".Customers", $"Customer repair slot {slot} has the wrong identity.");
        Check(S5QaRuntime.ResolveAppUserModelId(numberedInstall + Path.DirectorySeparatorChar, root.FullName, S5QaLaunchMode.Offline) == numberedAppId, $"Repair slot {slot} needs its own offline identity.");
        Check(S5QaRuntime.ResolveAppUserModelId(numberedInstall, root.FullName + Path.DirectorySeparatorChar, S5QaLaunchMode.Scan) == numberedAppId + ".Scan", $"Repair slot {slot} needs its own scan identity.");
    }
    foreach (var suffix in new[] { "0", "1", "02", "032", "33", "200", "-2", "+2", "2-copy", "2.Scan", "２" })
        Check(S5QaRuntime.ResolveAppUserModelId(recoveryInstall + suffix, root.FullName, S5QaLaunchMode.Offline) == "Zhike.S5.Acceptance", $"Unexpected repair identity for a noncanonical slot name ({suffix}).");
    Check(S5QaRuntime.ResolveAppUserModelId(Path.Combine(root.FullName, "Other", "ZhikeS5QaRecovery2"), root.FullName, S5QaLaunchMode.Scan) == "Zhike.S5.Acceptance.Scan", "A nested directory must not acquire the numbered repair identity.");
    Check(S5QaRuntime.ResolveAppUserModelId(Path.Combine(recoveryInstall + "2", "Other"), root.FullName, S5QaLaunchMode.Offline) == "Zhike.S5.Acceptance", "A child of a repair directory must not acquire the numbered repair identity.");
    Check(S5QaRuntime.ResolveAppUserModelId(Path.Combine(root.FullName + "-other", "ZhikeS5QaRecovery2"), root.FullName, S5QaLaunchMode.Offline) == "Zhike.S5.Acceptance", "A matching directory in another root must not acquire the numbered repair identity.");

    var qa = new S5QaDataBoundary(root.FullName);
    using (var owned = qa.Acquire())
    {
        Check(qa.Root == Path.Combine(root.FullName, "Zhike6-S5QA"), "QA data folder drifted.");
        foreach (var child in new[] { "workspace.sqlite", "ws-profiles", "ws-accounts", "queue", "window", "backups", "diagnostics", "host-startup.json" })
            Check(qa.MapDataPath(Path.Combine(prod.FullName, child)) == Path.Combine(qa.Root, child), "A path was not remapped exactly.");
        Reject(() => qa.RequireOwnedPath(original));
        Reject(() => qa.MapDataPath(Path.Combine(root.FullName, "Zhike6-S5QA-other", "workspace.sqlite")));
        Reject(() => qa.MapDataPath("workspace.sqlite"));
        Reject(() => { using var second = new S5QaDataBoundary(root.FullName).Acquire(); });

        var nested = Path.Combine(qa.Root, "ws-profiles");
        CreateDirectoryRedirection(nested, prod.FullName);
        try
        {
            Reject(() => qa.RequireOwnedPath(Path.Combine(nested, "workspace.sqlite")));
            Reject(() => qa.ValidateOwnedTree(qa.Root));
        }
        finally { Directory.Delete(nested); }
    }

    var pilot = new S5QaDataBoundary(root.FullName, customerWorkspace: true);
    Check(pilot.Root == Path.Combine(root.FullName, "Zhike6-V9QA"), "Customer QA directory drifted.");
    using (var s5 = qa.Acquire())
    using (var owned = pilot.Acquire())
    {
        Check(File.ReadAllText(Path.Combine(pilot.Root, ".v9-customer-qa")) == "zhike-v9-customer-qa-v1", "Missing pilot ownership marker.");
        Check(!File.Exists(Path.Combine(pilot.Root, ".s5-qa-data")), "Pilot accepted the S5 identity.");
        foreach (var child in new[] { "workspace.sqlite", "ws-profiles", "ws-accounts", "queue", "backups", "window", "diagnostics", "host-startup.json" })
        {
            Check(pilot.MapDataPath(Path.Combine(prod.FullName, child)) == Path.Combine(pilot.Root, child), "Pilot data escaped its root.");
            Reject(() => pilot.RequireOwnedPath(Path.Combine(qa.Root, child)));
            Reject(() => qa.RequireOwnedPath(Path.Combine(pilot.Root, child)));
        }
        Reject(() => { using var second = new S5QaDataBoundary(root.FullName, customerWorkspace: true).Acquire(); });
        File.WriteAllText(Path.Combine(pilot.Root, "workspace.sqlite"), "synthetic pilot marker");
    }
    using (var restarted = pilot.Acquire())
        Check(File.ReadAllText(Path.Combine(pilot.Root, "workspace.sqlite")) == "synthetic pilot marker", "Pilot lost its data across restarts.");

    if (OperatingSystem.IsWindows())
    {
        var shadow = Path.Combine(pilot.Root, "other.db");
        Check(CreateHardLinkW(shadow, original, IntPtr.Zero), "Could not construct a synthetic hard link.");
        try { Reject(() => { using var linked = pilot.Acquire(); }); }
        finally { File.Delete(shadow); }
    }
    var indirect = Path.Combine(pilot.Root, "redirected-profile");
    CreateDirectoryRedirection(indirect, qa.Root);
    try { Reject(() => { using var linked = pilot.Acquire(); }); }
    finally { Directory.Delete(indirect); }

    var wrongMarker = new S5QaDataBoundary(Path.Combine(root.FullName, "other-account"), customerWorkspace: true);
    Directory.CreateDirectory(wrongMarker.Root);
    File.WriteAllText(Path.Combine(wrongMarker.Root, ".s5-qa-data"), "zhike-s5-qa-data-v1");
    Reject(() => { using var foreign = wrongMarker.Acquire(); });
    File.WriteAllText(Path.Combine(wrongMarker.Root, ".v9-customer-qa"), "incorrect-pilot-marker");
    Reject(() => { using var foreign = wrongMarker.Acquire(); });

    var resident = new S5QaDataBoundary(Path.Combine(root.FullName, "resident"));
    Directory.CreateDirectory(resident.Root);
    File.WriteAllText(Path.Combine(resident.Root, "workspace.sqlite"), "unclaimed test file");
    Reject(() => { using var unowned = resident.Acquire(); });

    var redirectedRoot = new S5QaDataBoundary(Path.Combine(root.FullName, "redirected"));
    Directory.CreateDirectory(Path.GetDirectoryName(redirectedRoot.Root)!);
    CreateDirectoryRedirection(redirectedRoot.Root, prod.FullName);
    try { Reject(() => { using var redirected = redirectedRoot.Acquire(); }); }
    finally { Directory.Delete(redirectedRoot.Root); }

    using (var reopened = qa.Acquire())
    {
        var qaDb = qa.RequireOwnedPath(Path.Combine(qa.Root, "workspace.sqlite"));
        File.WriteAllText(qaDb, "synthetic QA marker");
        Check(File.ReadAllText(original) == "synthetic production marker", "QA modified the other workspace.");
    }
    using (qa.Acquire())
    {
        WsDedicatedRelinkGuard LoadGuard() => new(name => qa.RequireOwnedPath(Path.Combine(qa.Root, name)));
        int queries = 0;
        Task<bool> NoOlderUse(CancellationToken _) { queries++; return Task.FromResult(false); }
        static bool Current() => true;
        var guard = LoadGuard();
        for (var i = 0; i < 3; i++)
            Check(await guard.CheckAsync("first", true, false, NoOlderUse, Current, default), "Initial login QR must work.");
        Check(queries == 1 && !guard.Paused("FIRST"), "A stationary new-account QR repeated a history query.");
        Check(await guard.CheckAsync("first", false, true, NoOlderUse, Current, default), "First authenticated collection was denied.");
        guard = LoadGuard();
        Check(await guard.CheckAsync("first", false, true, NoOlderUse, Current, default), "An unbroken profile was locked on restart.");
        Check(!await guard.CheckAsync("first", true, false, NoOlderUse, Current, default), "Relogin in an actively used slot was accepted.");
        guard = LoadGuard();
        Check(!await guard.CheckAsync("FIRST", false, false, NoOlderUse, Current, default) && guard.Confirmed("first"), "Restart or manual resume bypassed relink.");
        Check(await guard.CheckAsync("second", true, false, NoOlderUse, Current, default), "Relink contaminated a different slot.");
        Check(!await guard.CheckAsync("legacy", true, false, _ => Task.FromResult(true), Current, default), "Legacy database history was ignored.");
        guard = LoadGuard();
        Check(!await guard.CheckAsync("legacy", false, true, NoOlderUse, Current, default), "Legacy account was unlocked after restart.");
        try
        {
            await guard.CheckAsync("pending", true, false, _ => throw new IOException("simulated sidecar outage"), Current, default);
            throw new InvalidOperationException("Unavailable slot history was accepted.");
        }
        catch (IOException) { }
        Check(guard.Paused("pending") && !guard.Confirmed("pending"), "Unresolved QR must pause writes without declaring a new identity.");
        guard = LoadGuard();
        Check(!await guard.CheckAsync("pending", false, true, _ => Task.FromResult(true), Current, default), "A restart during the failed history check bypassed relink.");
        Check(!await guard.CheckAsync("stale", true, false, _ => throw new Exception("Unreachable"), () => false, default), "Accepted obsolete QR observation.");
        Check(await guard.CheckAsync("stale", false, true, NoOlderUse, Current, default), "Obsolete observation contaminated the slot.");
    }
    Console.WriteLine("Dedicated relink boundary PASS (initial QR, same-profile restart, legacy, delayed history, stale observation, fresh slot).");
    Console.WriteLine("S5 QA linked filesystem/runtime boundary PASS (offline consent, shell identities, fixed root, ownership, lock, and reparse rejection).");
}
finally { root.Delete(recursive: true); }

[DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
[return: MarshalAs(UnmanagedType.Bool)]
static extern bool CreateHardLinkW(string fileName, string existingFileName, IntPtr securityAttributes);
