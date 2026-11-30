using Microsoft.UI.Xaml.Controls;
using Microsoft.Web.WebView2.Core;
using Zhike.Desktop.Services;
using static Zhike.Desktop.Services.WsProfileInitializationException;

static void Check(bool result, string message)
{
    if (!result) throw new InvalidOperationException(message);
}

static async Task ExpectProfileError(Func<Task> action, string expected)
{
    try
    {
        await action();
        throw new InvalidOperationException("A profile without the required authority opened.");
    }
    catch (WsProfileInitializationException error) when (error.Code == expected) { }
    catch (WsSharedAuthProfileException error) when (error.Message == expected) { }
}

var root = Directory.CreateTempSubdirectory("zhike-s4-profile-init-");
try
{
    var accounts = new WsAccountStore(Path.Combine(root.FullName, "accounts"));
    var profiles = new WebViewProfileService(Path.Combine(root.FullName, "profiles"));
    var production = new WsProfileInitializationService(accounts, profiles);
    var ordinary = new StoredWsAccount("ordinary", "Synthetic ordinary", "未连接");
    var monitor = new StoredWsAccount("monitor", "Synthetic monitor", "未连接", Purpose: WsAccountPurpose.GroupMonitor);
    var remaining = new StoredWsAccount("unpaired", "Synthetic unrelated", "未连接");
    await accounts.SaveAsync([ordinary, monitor, remaining]);

    var ordinaryView = new WebView2();
    var monitorView = new WebView2();
    Check(!await production.InitializeAsync(ordinaryView, ordinary.Id, ordinary.Purpose, false, default), "Unpaired ordinary view misreported sharing.");
    Check(!await production.InitializeAsync(monitorView, monitor.Id, monitor.Purpose, true, default), "Unpaired monitor view misreported sharing.");
    Check(ordinaryView.Environment is not null && monitorView.Environment is not null
        && !ReferenceEquals(ordinaryView.Environment, monitorView.Environment), "Different registrations shared an environment without a binding.");
    Check(ordinaryView.ControllerOptions is null && monitorView.ControllerOptions is null, "Independent login options changed.");
    var ordinaryFolder = ordinaryView.Environment!.UserDataFolder;
    var monitorFolder = monitorView.Environment!.UserDataFolder;
    var shellEnvironment = await profiles.GetOrCreateProfileAsync("workbench-ui");
    foreach (var (accountId, purpose, collector) in new[]
    {
        ("workbench-ui", WsAccountPurpose.Ordinary, false),
        ("WORKBENCH-UI", WsAccountPurpose.GroupMonitor, true),
        ("legacy-collector", WsAccountPurpose.Ordinary, false),
    })
    {
        var view = new WebView2();
        await ExpectProfileError(() => production.InitializeAsync(view, accountId, purpose, collector, default), ProfileConflictCode);
        Check(view.CoreWebView2 is null, "A reserved ID initialized a business WS view.");
    }
    Check(ReferenceEquals(shellEnvironment, await profiles.GetOrCreateProfileAsync("workbench-ui")), "The WS isolation fence affected the shell profile.");
    Check(!Directory.Exists(Path.Combine(root.FullName, "profiles", "legacy-collector")), "Reserved foreground allocation changed the retired collector path.");
    File.WriteAllText(Path.Combine(ordinaryFolder, "ordinary.fixture"), "synthetic storage marker");
    File.WriteAllText(Path.Combine(monitorFolder, "monitor.fixture"), "synthetic storage marker");

    var fingerprint = new string('a', 64);
    var locator = new WsAuthProfileLocator(ordinary.Id, WsAuthProfileKind.Foreground);
    await accounts.SetSharedAuthProfileAsync(ordinary.Id, monitor.Id, locator,
        new(ordinary.Id, monitor.Id, locator, fingerprint, fingerprint, fingerprint, DateTimeOffset.UtcNow));
    var denied = new WebView2();
    await ExpectProfileError(() => production.InitializeAsync(denied, monitor.Id, monitor.Purpose, true, default),
        IdentityUnsupportedCode);
    Check(denied.CoreWebView2 is null, "A persisted binding alone initialized a controller without trusted provider evidence.");

    var mismatch = new WsProfileInitializationService(accounts, profiles, (_, _) => Task.FromResult(false));
    await ExpectProfileError(() => mismatch.InitializeAsync(denied, ordinary.Id, ordinary.Purpose, false, default),
        ReauthenticationCode);
    Check(denied.CoreWebView2 is null, "Provider rejection initialized a controller.");

    // This identity provider is entirely synthetic. The shipped application
    // never accepts an identity fingerprint from the renderer.
    var verified = new WsProfileInitializationService(accounts, profiles,
        (binding, _) => Task.FromResult(binding.IdentityFingerprint == fingerprint));
    var sharedOrdinary = new WebView2();
    var sharedMonitor = new WebView2();
    Check(await verified.InitializeAsync(sharedOrdinary, ordinary.Id, ordinary.Purpose, false, default), "Ordinary binding was not used.");
    Check(await verified.InitializeAsync(sharedMonitor, monitor.Id, monitor.Purpose, true, default), "Group binding was not used.");
    Check(ReferenceEquals(ordinaryView.Environment, sharedOrdinary.Environment)
        && ReferenceEquals(sharedOrdinary.Environment, sharedMonitor.Environment), "Both controllers must target the existing canonical environment.");
    Check(!ReferenceEquals(sharedOrdinary.CoreWebView2, sharedMonitor.CoreWebView2)
        && !ReferenceEquals(sharedOrdinary.ControllerOptions, sharedMonitor.ControllerOptions), "Shared authentication reused a controller.");
    Check(new[] { sharedOrdinary, sharedMonitor }.All(view => view.ControllerOptions is { ProfileName: "Default", IsInPrivateModeEnabled: false }),
        "Both controllers must use the verified persistent profile name.");
    var inventory = new WebView2();
    await ExpectProfileError(() => verified.InitializeAsync(inventory, ordinary.Id, ordinary.Purpose, true, default), ReauthenticationCode);
    Check(inventory.CoreWebView2 is null, "An unrelated inventory controller silently opened a third login surface for a bound account.");

    var wrongCore = new WebView2 { OverrideProfile = new CoreWebView2Profile("Other", false) };
    await ExpectProfileError(() => verified.InitializeAsync(wrongCore, ordinary.Id, ordinary.Purpose, false, default),
        ReauthenticationCode);
    var privateCore = new WebView2 { OverrideProfile = new CoreWebView2Profile("Default", true) };
    await ExpectProfileError(() => verified.InitializeAsync(privateCore, monitor.Id, monitor.Purpose, true, default),
        ReauthenticationCode);

    var verificationStarted = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
    var verificationResult = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
    var slowVerifier = new WsProfileInitializationService(accounts, profiles, (_, _) =>
    {
        verificationStarted.SetResult();
        return verificationResult.Task;
    });
    var lateView = new WebView2();
    var pendingOpen = ExpectProfileError(() => slowVerifier.InitializeAsync(lateView, monitor.Id, monitor.Purpose, true, default),
        ReauthenticationCode);
    await verificationStarted.Task.WaitAsync(TimeSpan.FromSeconds(10));
    await accounts.RevokeSharedAuthProfileAsync(ordinary.Id, monitor.Id);
    verificationResult.SetResult(true);
    await pendingOpen;
    Check(lateView.CoreWebView2 is null, "A delayed positive verification revived a revoked pair.");
    foreach (var account in new[] { ordinary, monitor })
    {
        var view = new WebView2();
        await ExpectProfileError(() => verified.InitializeAsync(view, account.Id, account.Purpose, account == monitor, default),
            ReauthenticationCode);
        Check(view.CoreWebView2 is null, "A revoked account silently opened a fallback profile.");
    }
    Check(File.ReadAllText(Path.Combine(ordinaryFolder, "ordinary.fixture")) == "synthetic storage marker"
        && File.ReadAllText(Path.Combine(monitorFolder, "monitor.fixture")) == "synthetic storage marker",
        "Shared initialization or revocation changed an existing profile.");
    Check(!await production.InitializeAsync(new WebView2(), remaining.Id, remaining.Purpose, false, default),
        "Revoking a shared pair interfered with independent account initialization.");
    Console.WriteLine("S4 production-linked Profile initialization PASS: independent environments, trusted same-profile controllers, verification and revocation fences; synthetic WebView2 only.");
}
finally
{
    root.Delete(recursive: true);
}
