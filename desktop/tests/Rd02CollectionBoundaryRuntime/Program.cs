using System.Security.Cryptography;
using System.Text.Json;
using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml.Controls;
using Microsoft.Web.WebView2.Core;
using Zhike.Desktop.Services;

// Actual profile, scheduler, pool and coordinator with synthetic platform APIs.
// The test never starts a browser or reads an existing account/profile.
var root = Path.Combine(Path.GetTempPath(), "zhike-rd02-native-" + Guid.NewGuid().ToString("N"));
Directory.CreateDirectory(root);
var failures = new List<string>(); var passed = 0;
void Assert(bool valid, string message) { if (!valid) throw new InvalidOperationException(message); }
async Task Check(string name, Func<Task> test)
{
    try { await test(); passed++; Console.WriteLine("[PASS] " + name); }
    catch (Exception error) { failures.Add(name); Console.WriteLine("[FAIL] " + name + ": " + error.Message); }
}
string Digest(string folder) => string.Join("|", Directory.Exists(folder) ? Directory.GetFiles(folder, "*", SearchOption.AllDirectories).Order().Select(file => Path.GetRelativePath(folder, file) + ":" + Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(file)))) : []);
async Task Blocked(Func<Task> invoke)
{
    try { await invoke(); } catch (InvalidOperationException error) when (error.Message.Contains("COLLECTION_CAPABILITY_BLOCKED", StringComparison.Ordinal)) { return; }
    throw new InvalidOperationException("Retired profile preparation did not reject authenticated copying");
}
async Task SharedProfileRejected(string code, Func<Task> invoke)
{
    try { await invoke(); }
    catch (WsSharedAuthProfileException error) when (error.Message == code) { return; }
    throw new InvalidOperationException("Expected shared profile failure: " + code);
}

WsSharedAuthProfileVerification ProvenIdentity(string ordinary, string monitor, WsAuthProfileLocator locator, char marker = 'a')
{
    var fingerprint = new string(marker, 64);
    return new(ordinary, monitor, locator, fingerprint, fingerprint, fingerprint, DateTimeOffset.UtcNow);
}
try
{
    var existing = Path.Combine(root, "profiles");
    Directory.CreateDirectory(Path.Combine(existing, "visible-a", "IndexedDB"));
    File.WriteAllText(Path.Combine(existing, "visible-a", "IndexedDB", "synthetic-marker.txt"), "synthetic fixture only; not authentication data");
    Directory.CreateDirectory(Path.Combine(existing, "visible-a-collector"));
    File.WriteAllText(Path.Combine(existing, "visible-a-collector", "preserve-existing.txt"), "synthetic prior collector must remain untouched");
    var profiles = new WebViewProfileService(existing);
    await Check("retired preparation rejects before copying, replacing or creating profiles", async () =>
    {
        var before = Digest(existing); var count = CoreWebView2Environment.Created;
        await Blocked(() => profiles.PrepareCollectorProfileAsync("visible-a"));
        await Blocked(() => profiles.PrepareCollectorProfileAsync("visible-a", new CancellationToken(true)));
        var missing = Path.Combine(root, "must-not-be-created");
        await Blocked(() => new WebViewProfileService(missing).PrepareCollectorProfileAsync("missing"));
        Assert(Digest(existing) == before && CoreWebView2Environment.Created == count && !Directory.Exists(missing), "Retired copy API changed files or environments");
    });
    await Check("independent collector starts empty and never copies foreground or legacy authentication", async () =>
    {
        var before = Digest(existing);
        var foreground = await profiles.GetOrCreateProfileAsync("visible-a");
        var collector = await profiles.GetOrCreateCollectorProfileAsync("visible-a");
        Assert(!ReferenceEquals(foreground, collector), "Collector inherited the foreground environment");
        Assert(foreground.ProfilePath == Path.Combine(existing, "visible-a"), "Foreground profile location changed");
        Assert(collector.ProfilePath == Path.Combine(existing, ".independent-collectors-v2", "visible-a-collector-v2"), "Collector must use its reserved independent namespace");
        Assert(!Directory.EnumerateFileSystemEntries(collector.ProfilePath).Any(), "Independent profile was populated from another session");
        Assert(Digest(existing) == before, "Opening collector changed foreground/legacy files");
        Assert(ReferenceEquals(foreground, await profiles.GetOrCreateProfileAsync("visible-a")), "Foreground cache was replaced");
        Assert(ReferenceEquals(collector, await profiles.GetOrCreateCollectorProfileAsync("visible-a")), "Collector cache was not retained");
    });
    await Check("account suffixes and unsafe identifiers cannot collide with collector paths or cache", async () =>
    {
        var collector = await profiles.GetOrCreateCollectorProfileAsync("visible-a");
        var suffixAccount = await profiles.GetOrCreateProfileAsync("visible-a-collector-v2");
        var otherCollector = await profiles.GetOrCreateCollectorProfileAsync("visible-b");
        var unsafeCollector = await profiles.GetOrCreateCollectorProfileAsync("../visible-a");
        Assert(new[] { collector.ProfilePath, suffixAccount.ProfilePath, otherCollector.ProfilePath, unsafeCollector.ProfilePath }.Distinct().Count() == 4, "Account or role profiles collided");
        Assert(Path.GetDirectoryName(unsafeCollector.ProfilePath) == Path.Combine(existing, ".independent-collectors-v2"), "Unsafe account escaped collector root");
        Assert(!ReferenceEquals(collector, suffixAccount) && !ReferenceEquals(collector, otherCollector), "Environment cache crossed an account or role boundary");
    });
    await Check("old WS account metadata and verified pair survive native restart and old index format", async () =>
    {
        var index = Path.Combine(root, "shared-auth-index");
        var store = new WsAccountStore(index);
        var accountFile = Path.Combine(index, "accounts.json");
        const string oldIndex = """
            [{"id":"ordinary-a","displayName":"Ordinary A","status":"未连接"},
             {"id":"monitor-a","displayName":"Monitor A","status":"未连接","purpose":"group-monitor"}]
            """;
        await File.WriteAllTextAsync(accountFile, oldIndex);
        Assert(await store.GetSharedAuthProfileAsync("ordinary-a") is null, "Legacy account unexpectedly has shared auth");
        Assert((await store.LoadAsync()).Single(row => row.Id == "ordinary-a").Purpose == WsAccountPurpose.Ordinary, "Legacy purpose default changed");
        var locator = new WsAuthProfileLocator("ordinary-a", WsAuthProfileKind.Foreground);
        var proof = ProvenIdentity("ordinary-a", "monitor-a", locator);
        await store.SetSharedAuthProfileAsync("ordinary-a", "monitor-a", locator, proof);
        await store.SetSharedAuthProfileAsync("ordinary-a", "monitor-a", locator, proof);
        Assert(await File.ReadAllTextAsync(accountFile) == oldIndex, "Setting the pair rewrote the legacy account index");
        await File.WriteAllTextAsync(accountFile, oldIndex.Replace("Ordinary A", "Old binary edited name", StringComparison.Ordinal));
        var reopened = new WsAccountStore(index);
        var ordinary = await reopened.GetSharedAuthProfileAsync("ordinary-a");
        var monitor = await reopened.GetSharedAuthProfileAsync("monitor-a");
        Assert(ordinary == monitor && ordinary?.Locator == locator && ordinary.IdentityFingerprint == proof.SelectedIdentityFingerprint,
            "Restart or legacy index rewrite lost the verified pairing");
        Assert(await reopened.GetSharedAuthProfileAsync("unrelated") is null, "Binding crossed into unrelated account");
    });
    await Check("shared auth resolves exact legacy environments and rejects missing or redirected directories", async () =>
    {
        var profileRoot = Path.Combine(root, "shared-profile-paths");
        var service = new WebViewProfileService(profileRoot);
        var source = new WsAuthProfileLocator("profile-owner", WsAuthProfileKind.Foreground);
        var count = CoreWebView2Environment.Created;
        var location = service.ResolveSharedAuthProfile(source);
        Assert(location == ("profile-owner", Path.Combine(profileRoot, "profile-owner")), "Foreground path changed");
        await SharedProfileRejected("WS_SHARED_PROFILE_REAUTH_REQUIRED", () => service.GetSharedEnvironmentAsync(source));
        Assert(!Directory.Exists(profileRoot) && CoreWebView2Environment.Created == count, "Missing profile opened a replacement environment");
        var independent = await service.GetOrCreateProfileAsync("profile-owner");
        Assert(ReferenceEquals(independent, await service.GetSharedEnvironmentAsync(source)), "Sharing did not reuse exact foreground environment");

        var v2 = new WsAuthProfileLocator("profile-owner", WsAuthProfileKind.IndependentCollectorV2);
        var v2Location = service.ResolveSharedAuthProfile(v2);
        Assert(v2Location == ("collector:profile-owner", Path.Combine(profileRoot, ".independent-collectors-v2", "profile-owner-collector-v2")), "V2 path changed");
        await SharedProfileRejected("WS_SHARED_PROFILE_REAUTH_REQUIRED", () => service.GetSharedEnvironmentAsync(v2));
        var collector = await service.GetOrCreateCollectorProfileAsync("profile-owner");
        Assert(ReferenceEquals(collector, await service.GetSharedEnvironmentAsync(v2)) && !ReferenceEquals(collector, independent), "V2 did not reuse its exact isolated environment");
        if (OperatingSystem.IsLinux())
        {
            var redirected = new WsAuthProfileLocator("redirected", WsAuthProfileKind.Foreground);
            Directory.CreateSymbolicLink(service.ResolveSharedAuthProfile(redirected).DirectoryPath, location.DirectoryPath);
            await SharedProfileRejected("WS_SHARED_PROFILE_REAUTH_REQUIRED", () => service.GetSharedEnvironmentAsync(redirected));
            var redirectedRoot = Path.Combine(root, "shared-profile-root-redirect");
            Directory.CreateSymbolicLink(redirectedRoot, profileRoot);
            await SharedProfileRejected("WS_SHARED_PROFILE_REAUTH_REQUIRED", () => new WebViewProfileService(redirectedRoot).GetSharedEnvironmentAsync(source));
        }
    });
    await Check("shared auth refuses retired, reserved, unverified and conflicting account identities", async () =>
    {
        var index = Path.Combine(root, "invalid-shared-auth-index");
        var store = new WsAccountStore(index);
        await store.SaveAsync([new("ordinary", "Ordinary", "未连接"), new("ordinary-collector", "Retired alias", "未连接"),
            new("workbench-ui", "Reserved shell", "未连接"), new("CON", "Reserved device", "未连接"),
            new("monitor", "Monitor", "未连接", Purpose: WsAccountPurpose.GroupMonitor)]);
        var locator = new WsAuthProfileLocator("ordinary", WsAuthProfileKind.Foreground);
        var proof = ProvenIdentity("ordinary", "monitor", locator);
        var rejected = proof with { GroupMonitorIdentityFingerprint = new string('b', 64) };
        await SharedProfileRejected("WS_SHARED_PROFILE_IDENTITY_UNCONFIRMED", () => store.SetSharedAuthProfileAsync("ordinary", "monitor", locator, rejected));
        await SharedProfileRejected("WS_SHARED_PROFILE_IDENTITY_UNCONFIRMED", () => store.SetSharedAuthProfileAsync("ordinary-collector", "monitor", locator, proof));
        foreach (var (account, candidate) in new (string, WsAuthProfileLocator)[]
        {
            ("ordinary-collector", new("ordinary-collector", WsAuthProfileKind.Foreground)),
            ("CON", new("CON", WsAuthProfileKind.Foreground)),
            ("ordinary", new("ordinary", WsAuthProfileKind.Unknown)),
        })
            await AssertRejectedProposal("WS_SHARED_PROFILE_INVALID_LOCATOR", account, "monitor", candidate);
        await AssertRejectedProposal("WS_SHARED_PROFILE_INVALID_LOCATOR", "ordinary", "monitor", locator with { ProfileName = "Other" });
        await AssertRejectedProposal("WS_SHARED_PROFILE_BINDING_CONFLICT", "workbench-ui", "monitor", new("monitor", WsAuthProfileKind.IndependentCollectorV2));
        await AssertRejectedProposal("WS_SHARED_PROFILE_BINDING_CONFLICT", "ordinary", "monitor", new("../ordinary", WsAuthProfileKind.Foreground));
        await AssertRejectedProposal("WS_SHARED_PROFILE_BINDING_CONFLICT", "monitor", "ordinary", locator);

        var accountFile = Path.Combine(index, "accounts.json");
        var ambiguous = JsonSerializer.Serialize(new StoredWsAccount[]
        {
            new("ordinary", "Ordinary", "未连接"), new("ORDINARY", "Case alias", "未连接"),
            new("monitor", "Monitor", "未连接", Purpose: WsAccountPurpose.GroupMonitor),
        }, new JsonSerializerOptions(JsonSerializerDefaults.Web));
        await File.WriteAllTextAsync(accountFile, ambiguous);
        await AssertRejectedProposal("WS_SHARED_PROFILE_BINDING_CONFLICT", "ordinary", "monitor", locator);
        Assert(await File.ReadAllTextAsync(accountFile) == ambiguous && await store.GetSharedAuthProfileAsync("ordinary") is null,
            "Rejected proposal silently resolved a case conflict or published a pair");

        Task AssertRejectedProposal(string code, string ordinary, string monitor, WsAuthProfileLocator target)
            => SharedProfileRejected(code, () => store.SetSharedAuthProfileAsync(ordinary, monitor, target, ProvenIdentity(ordinary, monitor, target)));
    });
    await Check("pair enrollment and revocation stay exclusive across stores, restarts and previous index writes", async () =>
    {
        var index = Path.Combine(root, "exclusive-shared-auth-index");
        var store = new WsAccountStore(index);
        await store.SaveAsync([new("one", "One", "未连接"), new("two", "Two", "未连接"),
            new("monitor", "Monitor", "未连接", Purpose: WsAccountPurpose.GroupMonitor)]);
        var both = await Task.WhenAll(Enroll("one"), Enroll("two"));
        var winner = both.Single(id => id is not null)!;
        Assert(both.Count(id => id is null) == 1, "Concurrent enrollment published two bindings");
        var locator = new WsAuthProfileLocator(winner, WsAuthProfileKind.Foreground);
        var before = Digest(existing);
        var proof = ProvenIdentity(winner, "monitor", locator);
        var restart = new WsAccountStore(index);
        await SharedProfileRejected("WS_SHARED_PROFILE_REAUTH_REQUIRED", () => restart.GetSharedAuthProfileAsync(winner.ToUpperInvariant()));
        await restart.RevokeSharedAuthProfileAsync(winner, "monitor");
        await restart.RevokeSharedAuthProfileAsync(winner, "monitor");
        await store.SaveAsync(await store.LoadAsync());
        await SharedProfileRejected("WS_SHARED_PROFILE_REAUTH_REQUIRED", () => store.GetSharedAuthProfileAsync(winner));
        await SharedProfileRejected("WS_SHARED_PROFILE_REAUTH_REQUIRED", () => store.GetSharedAuthProfileAsync("monitor"));
        Assert((await store.GetSharedAuthProfileForAdministrationAsync("monitor"))?.Revoked == true, "Administrative lookup lost the revocation");
        await SharedProfileRejected("WS_SHARED_PROFILE_REAUTH_REQUIRED", () => store.SetSharedAuthProfileAsync(winner, "monitor", locator, proof));
        await SharedProfileRejected("WS_SHARED_PROFILE_BINDING_CONFLICT", () => store.SetSharedAuthProfileAsync(winner, "monitor", locator,
            ProvenIdentity(winner, "monitor", locator, 'b')));
        await restart.SetSharedAuthProfileAsync(winner, "monitor", locator, ProvenIdentity(winner, "monitor", locator));
        Assert((await store.GetSharedAuthProfileAsync("monitor"))?.Locator == locator, "Fresh matching proof did not restore binding");
        Assert(Digest(existing) == before, "Revoking access changed Profile files");

        async Task<string?> Enroll(string id)
        {
            try
            {
                var target = new WsAuthProfileLocator(id, WsAuthProfileKind.Foreground);
                await new WsAccountStore(index).SetSharedAuthProfileAsync(id, "monitor", target, ProvenIdentity(id, "monitor", target));
                return id;
            }
            catch (WsSharedAuthProfileException error) when (error.Message == "WS_SHARED_PROFILE_BINDING_CONFLICT") { return null; }
        }
    });
    await Check("purpose changes and corrupt pair metadata do not fall back to independent auth", async () =>
    {
        var index = Path.Combine(root, "stale-shared-auth-index");
        var store = new WsAccountStore(index);
        await store.SaveAsync([new("ordinary", "Ordinary", "未连接"), new("monitor", "Monitor", "未连接", Purpose: WsAccountPurpose.GroupMonitor)]);
        var locator = new WsAuthProfileLocator("monitor", WsAuthProfileKind.IndependentCollectorV2);
        await store.SetSharedAuthProfileAsync("ordinary", "monitor", locator, ProvenIdentity("ordinary", "monitor", locator));
        await store.UpdateAsync(rows => rows.Select(row => row.Id == "monitor" ? row with { Purpose = WsAccountPurpose.Ordinary } : row));
        await SharedProfileRejected("WS_SHARED_PROFILE_BINDING_CONFLICT", () => store.GetSharedAuthProfileAsync("ordinary"));
        await SharedProfileRejected("WS_SHARED_PROFILE_BINDING_CONFLICT", () => store.GetSharedAuthProfileAsync("monitor"));
        var pairFile = Path.Combine(index, "shared-auth-profiles.json");
        const string damaged = "{incomplete";
        await File.WriteAllTextAsync(pairFile, damaged);
        await SharedProfileRejected("WS_SHARED_PROFILE_REAUTH_REQUIRED", () => store.GetSharedAuthProfileAsync("monitor"));
        Assert(await File.ReadAllTextAsync(pairFile) == damaged, "Lookup rewrote corrupt pair metadata");
    });
    await Check("failed collector environment is evicted so explicit retry can recover", async () =>
    {
        CoreWebView2Environment.FailNext = true;
        try { await profiles.GetOrCreateCollectorProfileAsync("retry"); throw new InvalidOperationException("Expected synthetic failure"); }
        catch (IOException error) when (error.Message == "synthetic environment failure") { }
        var recovered = await profiles.GetOrCreateCollectorProfileAsync("retry");
        Assert(ReferenceEquals(recovered, await profiles.GetOrCreateCollectorProfileAsync("retry")), "Retry did not cache recovered collector");
    });
    await Check("explicit account clearing removes its independent profile but preserves other accounts", async () =>
    {
        var selected = await profiles.GetOrCreateCollectorProfileAsync("clear-me");
        var neighbor = await profiles.GetOrCreateProfileAsync("clear-me-collector-v2");
        File.WriteAllText(Path.Combine(selected.ProfilePath, "synthetic.txt"), "selected");
        File.WriteAllText(Path.Combine(neighbor.ProfilePath, "synthetic.txt"), "neighbor");
        Assert(await profiles.ClearProfileAsync("clear-me"), "Selected profile did not clear");
        Assert(!Directory.Exists(selected.ProfilePath), "Selected independent profile remains");
        Assert(File.ReadAllText(Path.Combine(neighbor.ProfilePath, "synthetic.txt")) == "neighbor", "Unrelated suffix account was cleared");
        Assert(!ReferenceEquals(selected, await profiles.GetOrCreateCollectorProfileAsync("clear-me")), "Cleared environment remained cached");
    });
    await Check("ordinary ticks never create, navigate or authenticate unopened collectors", async () =>
    {
        var coordinator = new WsRuntimeCoordinator(); var pool = new WsWebViewSessionPool(coordinator);
        var runtime = new WsRuntimeService(coordinator, pool); var factories = 0; var driven = new List<bool>(); var flushed = 0;
        runtime.BindHost(new DispatcherQueue(), (id, generation, token) => { factories++; return Task.FromResult(new WsWebViewSessionRegistration(new WebView2(), null, new WebView2 { CoreWebView2 = null })); }, (session, drive, token) => { driven.Add(drive); return Task.CompletedTask; }, token => { flushed++; return Task.CompletedTask; });
        coordinator.RegisterAccount("a", "Synthetic A", WsAccountRuntimeState.Connected);
        coordinator.RegisterAccount("b", "Synthetic B", WsAccountRuntimeState.Connected);
        var a = await runtime.ShowAccountAsync("a");
        coordinator.SetForegroundAccount("a");
        for (var index = 0; index < 4; index++) await runtime.TickAsync();
        Assert(factories == 1 && driven.Count == 4 && driven.All(drive => !drive), "Foreground authentication implicitly activated a collector");
        Assert(a.Session.CollectorView?.CoreWebView2 is null && a.Session.CollectorView?.Source is null, "Tick initialized/navigated collector");
        Assert(flushed == 4, "Local flush lifecycle changed");
        await runtime.ShutdownAsync();
    });
    await Check("running independent collector is driven while the same account chats in foreground", async () =>
    {
        var coordinator = new WsRuntimeCoordinator(); var pool = new WsWebViewSessionPool(coordinator);
        var runtime = new WsRuntimeService(coordinator, pool); var driven = new List<(string account, bool collect)>();
        runtime.BindHost(new DispatcherQueue(), (id, generation, token) => Task.FromResult(new WsWebViewSessionRegistration(new WebView2(), null, new WebView2())), (session, drive, token) => { driven.Add((session.AccountId, drive)); return Task.CompletedTask; }, token => Task.CompletedTask);
        var a = await runtime.ShowAccountAsync("a");
        coordinator.SetForegroundAccount("a");
        Assert(runtime.SetCollectorState("a", "running"), "Failed to set running state");
        await runtime.TickAsync();
        Assert(driven.Contains(("a", false)) && driven.Contains(("a", true)), "Foreground account did not keep simultaneous independent collection");
        Assert(coordinator.Snapshot().ForegroundAccountId == "a" && runtime.SelectedAccountId(WsAccountPurpose.Ordinary) == "a", "Background tick changed foreground selection");
        Assert(a.Session.View.Source?.AbsoluteUri == "https://web.whatsapp.com/", "Background tick navigated foreground view");
        driven.Clear(); runtime.SetCollectorState("a", "paused"); await runtime.TickAsync();
        Assert(driven.All(item => !item.collect), "Paused collector still received driving heartbeat");
        runtime.SetCollectorState("a", "running"); runtime.HideForeground(); driven.Clear(); await runtime.TickAsync();
        Assert(driven.Contains(("a", true)) && driven.Contains(("a", false)), "Hiding foreground stopped the independent running collector");

        var b = await runtime.ShowAccountAsync("b");
        var c = await runtime.ShowAccountAsync("c");
        coordinator.SetForegroundAccount("c");
        Assert(runtime.SetCollectorState("b", "running") && runtime.SetCollectorState("c", "awaiting-login"), "Expected active collector seats");
        await runtime.ShowAccountAsync("d");
        driven.Clear();
        await runtime.TickAsync();
        foreach (var id in new[] { "a", "b", "c", "d" })
            Assert(driven.Contains((id, false)), "An existing foreground login stopped receiving heartbeats");
        Assert(driven.Contains(("a", true)) && driven.Contains(("b", true)) && driven.Contains(("c", true)),
            "Adding a fourth account interrupted an existing collector");
        await runtime.ShutdownAsync();
    });
    await Check("removing a collector window is reversible across restarts and scoped to one account", () =>
    {
        var store = new WsAccountStore(root);
        store.SetCollectorRemoved("ordinary-a", true);
        var reopened = new WsAccountStore(root);
        Assert(reopened.IsCollectorRemoved("ordinary-a") && !reopened.IsCollectorRemoved("ordinary-b"), "Removal lost its account scope");
        reopened.SetCollectorRemoved("ordinary-a", false);
        Assert(!store.IsCollectorRemoved("ordinary-a"), "Restored account still hidden");
        return Task.CompletedTask;
    });
    await Check("slow collection does not delay the next heartbeat of another login", async () =>
    {
        var coordinator = new WsRuntimeCoordinator();
        var runtime = new WsRuntimeService(coordinator, new WsWebViewSessionPool(coordinator));
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        int slow = 0, fast = 0;
        runtime.BindHost(new DispatcherQueue(), (_, _, _) => Task.FromResult(
            new WsWebViewSessionRegistration(new WebView2(), null, new WebView2())), async (session, collect, _) => {
                if (session.AccountId == "slow" && collect) { slow++; await release.Task; }
                if (session.AccountId == "fast" && !collect) fast++;
            }, _ => Task.CompletedTask);
        await runtime.ShowAccountAsync("slow");
        await runtime.ShowAccountAsync("fast");
        runtime.SetCollectorState("slow", "running");
        var first = runtime.TickAsync();
        await runtime.TickAsync().WaitAsync(TimeSpan.FromSeconds(2));
        Assert(slow == 1 && fast == 2, "Heartbeats overlapped or another account was starved");
        release.SetResult();
        await first;
        await runtime.ShutdownAsync();
    });
    await Check("closing an account cancels its pending collector open without touching foreground chat", async () =>
    {
        var coordinator = new WsRuntimeCoordinator();
        var runtime = new WsRuntimeService(coordinator, new WsWebViewSessionPool(coordinator));
        var ready = new TaskCompletionSource<WsWebViewSessionRegistration>(TaskCreationOptions.RunContinuationsAsynchronously);
        var view = new WebView2(); var collector = new WebView2();
        runtime.BindHost(new DispatcherQueue(), (_, _, _) => Task.FromResult(new WsWebViewSessionRegistration(new WebView2())),
            (_, _, _) => Task.CompletedTask, _ => Task.CompletedTask, (_, _, _) => ready.Task);
        var chat = (await runtime.ShowAccountAsync("chat")).Session;
        coordinator.SetForegroundAccount("chat");
        var originalUri = chat.View.Source;
        coordinator.RegisterAccount("pending", "Pending");
        var open = runtime.AcquireCollectorAsync("pending", () => true, CancellationToken.None);
        await runtime.CloseAccountAsync("pending");
        ready.SetResult(new(view, null, collector));
        try { await open; throw new InvalidOperationException("Closed account published the pending collector"); }
        catch (WsOpenContextChangedException) { }
        await runtime.TickAsync();
        Assert(view.Closed && collector.Closed && runtime.Sessions().Single() == chat, "Cancelled collector controls survived close");
        Assert(!coordinator.Snapshot().Accounts.Single(account => account.AccountId == "pending").Enabled, "Late collector re-enabled a closed account");
        Assert(runtime.SelectedSession(WsAccountPurpose.Ordinary) == chat && coordinator.Snapshot().ForegroundAccountId == "chat"
            && chat.View.Source == originalUri, "Closing a pending collector changed foreground chat");
        await runtime.ShutdownAsync();
    });
    await Check("late heartbeat failures cannot reactivate stopped collectors", async () =>
    {
        foreach (var stoppedState in new[] { "not-started", "paused", "error", "resumed" })
        {
            var coordinator = new WsRuntimeCoordinator();
            var runtime = new WsRuntimeService(coordinator, new WsWebViewSessionPool(coordinator));
            var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var visits = 0;
            runtime.BindHost(new DispatcherQueue(), (_, _, _) => Task.FromResult(
                new WsWebViewSessionRegistration(new WebView2(), null, new WebView2())), async (_, collect, _) =>
                {
                    if (!collect) return;
                    visits++;
                    if (visits > 1) return;
                    await release.Task;
                    throw new IOException("late synthetic collector failure");
                }, _ => Task.CompletedTask);
            var session = (await runtime.ShowAccountAsync("a")).Session;
            runtime.SetCollectorState("a", "running");
            var tick = runtime.TickAsync();
            runtime.SetCollectorState("a", stoppedState == "resumed" ? "paused" : stoppedState);
            if (stoppedState == "resumed") runtime.SetCollectorState("a", "running");
            release.SetResult();
            await tick;
            await runtime.TickAsync();
            if (stoppedState == "resumed")
                Assert(session.CollectorState == "running" && visits == 2, "Old failure overwrote an explicit resume");
            else
                Assert(session.CollectorState == stoppedState && visits == 1, $"Late failure restarted a {stoppedState} collector");
            await runtime.ShutdownAsync();
        }
    });
    await Check("collector-only open and heartbeat leave independent foreground chat untouched", async () =>
    {
        var coordinator = new WsRuntimeCoordinator();
        var runtime = new WsRuntimeService(coordinator, new WsWebViewSessionPool(coordinator));
        var probes = new List<(string account, bool drive)>();
        var chatOpens = 0; var collectorOpens = 0;
        runtime.BindHost(new DispatcherQueue(), (_, _, _) =>
        {
            chatOpens++;
            return Task.FromResult(new WsWebViewSessionRegistration(new WebView2()));
        }, (session, drive, _) => { probes.Add((session.AccountId, drive)); return Task.CompletedTask; },
        _ => Task.CompletedTask, (_, _, _) =>
        {
            collectorOpens++;
            return Task.FromResult(new WsWebViewSessionRegistration(new WebView2 { CoreWebView2 = null }, null, new WebView2()));
        });
        var chat = (await runtime.ShowAccountAsync("chat")).Session;
        coordinator.SetForegroundAccount("chat");
        var originalUri = chat.View.Source;
        coordinator.RegisterAccount("unopened", "Unopened");
        var independent = await runtime.AcquireCollectorAsync("collector", () => true, CancellationToken.None);
        runtime.SetCollectorState("collector", "reconnecting");
        await runtime.TickAsync();
        Assert(probes.SequenceEqual(new[] { ("chat", false), ("collector", true) }), "Wrong account or surface received a heartbeat");
        Assert(chatOpens == 1 && collectorOpens == 1 && independent.View.Source is null && !independent.IsReady,
            "Background acquisition or timer opened an extra foreground view");
        Assert(runtime.SelectedSession(WsAccountPurpose.Ordinary) == chat && coordinator.Snapshot().ForegroundAccountId == "chat"
            && chat.View.Source == originalUri, "Collector-only operation changed foreground selection or navigation");
        runtime.BindHost(new DispatcherQueue(), (_, _, _) =>
        {
            chatOpens++;
            return Task.FromResult(new WsWebViewSessionRegistration(new WebView2()));
        }, (_, _, _) => Task.CompletedTask, _ => Task.CompletedTask);
        try { await runtime.AcquireCollectorAsync("no-collector-host", () => true, CancellationToken.None); }
        catch (InvalidOperationException) { }
        Assert(chatOpens == 1 && !runtime.TryGetSession("no-collector-host", out _),
            "Missing collector factory fell back to foreground initialization");
        await runtime.ShutdownAsync();
    });
    await Check("module selections remain independent while the physical foreground is ordinary", async () =>
    {
        var coordinator = new WsRuntimeCoordinator(); var pool = new WsWebViewSessionPool(coordinator, capacity: 2);
        var runtime = new WsRuntimeService(coordinator, pool);
        var driven = new List<(string Account, bool Collector)>();
        runtime.BindHost(new DispatcherQueue(), (id, generation, token) => Task.FromResult(
            new WsWebViewSessionRegistration(new WebView2(), null, new WebView2(), id.EndsWith("monitor") ? WsAccountPurpose.GroupMonitor : WsAccountPurpose.Ordinary)),
            (session, drive, token) => { driven.Add((session.AccountId, drive)); return Task.CompletedTask; }, token => Task.CompletedTask);
        var ordinary = (await runtime.ShowAccountAsync("ordinary")).Session;
        coordinator.SetForegroundAccount("ordinary");
        var monitor = (await runtime.ShowAccountAsync("monitor", purpose: WsAccountPurpose.GroupMonitor)).Session;
        runtime.SetCollectorState("monitor", "running");
        await runtime.TickAsync();
        Assert(ReferenceEquals(runtime.SelectedSession(WsAccountPurpose.Ordinary), ordinary)
            && ReferenceEquals(runtime.SelectedSession(WsAccountPurpose.GroupMonitor), monitor), "One open replaced the other module selection");
        Assert(driven.Contains(("ordinary", false)) && driven.Contains(("monitor", true)), "The two modules were not driven independently");
        runtime.HideForeground();
        await runtime.ShowAccountAsync("another-monitor", purpose: WsAccountPurpose.GroupMonitor);
        Assert(ReferenceEquals(runtime.SelectedSession(WsAccountPurpose.Ordinary), ordinary) && !ordinary.View.Closed,
            "The ordinary selection lost its view while temporarily hidden");
        coordinator.SetForegroundAccount("ordinary");
        await runtime.CloseAccountAsync("monitor");
        Assert(!ordinary.View.Closed && monitor.CollectorView!.Closed
            && coordinator.Snapshot().ForegroundAccountId == "ordinary"
            && ReferenceEquals(runtime.SelectedSession(WsAccountPurpose.Ordinary), ordinary), "Closing the hidden module changed the ordinary presentation");
        await runtime.ShutdownAsync();
    });
    await Check("superseded A to B to A and stale route factories cannot publish or evict healthy controls", async () =>
    {
        var coordinator = new WsRuntimeCoordinator(); var pool = new WsWebViewSessionPool(coordinator, capacity: 2);
        var runtime = new WsRuntimeService(coordinator, pool);
        var staleForeground = new WebView2(); var staleCollector = new WebView2();
        var releaseFactory = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var delayed = true;
        runtime.BindHost(new DispatcherQueue(), async (id, generation, token) =>
        {
            if (id == "late" && delayed)
            {
                delayed = false;
                await releaseFactory.Task;
                return new WsWebViewSessionRegistration(staleForeground, null, staleCollector);
            }
            return new WsWebViewSessionRegistration(new WebView2(), null, new WebView2());
        }, (_, _, _) => Task.CompletedTask, _ => Task.CompletedTask);
        var a = (await runtime.ShowAccountAsync("a")).Session;
        var b = (await runtime.ShowAccountAsync("b")).Session;
        var initial = runtime.BeginAccountOpen(WsAccountPurpose.Ordinary, "late");
        var old = runtime.ShowAccountAsync("late", request: initial);
        runtime.BeginAccountOpen(WsAccountPurpose.Ordinary, "a");
        var newest = runtime.BeginAccountOpen(WsAccountPurpose.Ordinary, "late");
        releaseFactory.SetResult();
        try { await old; throw new InvalidOperationException("Superseded A opened as the newest A"); }
        catch (WsOpenContextChangedException) { }
        Assert(staleForeground.Closed && staleCollector.Closed && pool.IsCurrent("a", a.Generation)
            && pool.IsCurrent("b", b.Generation), "Stale acquisition evicted a healthy controller or leaked its own views");
        try
        {
            await runtime.ShowAccountAsync("late", request: newest, presentationCurrent: () => false);
            throw new InvalidOperationException("A stale shell route published a view");
        }
        catch (WsOpenContextChangedException) { }
        Assert(runtime.SelectedAccountId(WsAccountPurpose.Ordinary) == "b", "A stale route replaced the ordinary selection");
        await runtime.ShutdownAsync();
    });
    await Check("close racing a same-account reopen preserves the new generation and the other module", async () =>
    {
        var coordinator = new WsRuntimeCoordinator(); var pool = new WsWebViewSessionPool(coordinator);
        var runtime = new WsRuntimeService(coordinator, pool);
        runtime.BindHost(new DispatcherQueue(), (id, generation, token) => Task.FromResult(
            new WsWebViewSessionRegistration(new WebView2(), null, new WebView2(), id.EndsWith("monitor") ? WsAccountPurpose.GroupMonitor : WsAccountPurpose.Ordinary)),
            (_, _, _) => Task.CompletedTask, _ => Task.CompletedTask);
        var old = (await runtime.ShowAccountAsync("a")).Session;
        var monitor = (await runtime.ShowAccountAsync("monitor", purpose: WsAccountPurpose.GroupMonitor)).Session;
        runtime.SetCollectorState("monitor", "running");
        var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var inFlight = pool.GetOrCreateAsync("temporary", async (_, _, _) =>
        {
            await release.Task;
            return new WsWebViewSessionRegistration(new WebView2());
        });
        var close = runtime.CloseAccountAsync("a");
        var reopen = runtime.ShowAccountAsync("a");
        Assert(!close.IsCompleted && !reopen.IsCompleted, "The close and reopen did not contend at the pool");
        release.SetResult();
        await inFlight;
        Assert(await close, "The prior generation was not released");
        var fresh = (await reopen).Session;
        Assert(old.View.Closed && fresh.Generation > old.Generation && !fresh.View.Closed, "Close released a newly reopened generation");
        Assert(!await pool.RemoveAsync("a", expectedGeneration: old.Generation), "A late removal could clear the new generation");
        Assert(ReferenceEquals(runtime.SelectedSession(WsAccountPurpose.Ordinary), fresh)
            && ReferenceEquals(runtime.SelectedSession(WsAccountPurpose.GroupMonitor), monitor) && monitor.CollectorState == "running",
            "A prior close cleared a new selection or stopped the other module");
        await runtime.ShutdownAsync();
    });
    await Check("collector lifecycle states are account scoped, validated and deduplicated", async () =>
    {
        var coordinator = new WsRuntimeCoordinator(); var pool = new WsWebViewSessionPool(coordinator);
        var runtime = new WsRuntimeService(coordinator, pool); var changes = 0;
        runtime.BindHost(new DispatcherQueue(), (id, generation, token) => Task.FromResult(new WsWebViewSessionRegistration(new WebView2(), null, new WebView2())), (session, drive, token) => Task.CompletedTask, token => Task.CompletedTask);
        var a = await runtime.ShowAccountAsync("a"); var b = await runtime.ShowAccountAsync("b");
        runtime.SessionsChanged += (_, _) => changes++;
        Assert(runtime.SetCollectorState("a", "awaiting-login"), "Known state rejected");
        Assert(a.Session.CollectorState == "awaiting-login" && b.Session.CollectorState == "not-started", "Collector state crossed accounts");
        runtime.SetCollectorState("a", "awaiting-login");
        Assert(changes == 1, "Duplicate heartbeat emitted redundant state changes");
        Assert(!runtime.SetCollectorState("missing", "running"), "Unknown account was created by state update");
        try { runtime.SetCollectorState("a", "invented-state"); throw new InvalidOperationException("Invalid state accepted"); }
        catch (ArgumentOutOfRangeException) { }
        Assert(a.Session.CollectorState == "awaiting-login", "Invalid state mutated session");
        await runtime.ShutdownAsync();
    });
    await Check("close and reopen fence old collector identity and stop collection without recreation", async () =>
    {
        var coordinator = new WsRuntimeCoordinator(); var pool = new WsWebViewSessionPool(coordinator);
        var runtime = new WsRuntimeService(coordinator, pool); var factories = 0; var driven = 0;
        runtime.BindHost(new DispatcherQueue(), (id, generation, token) => { factories++; var collector = new WebView2(); return Task.FromResult(new WsWebViewSessionRegistration(new WebView2(), view => { view.Close(); collector.Close(); }, collector)); }, (session, drive, token) => { if (drive) driven++; return Task.CompletedTask; }, token => Task.CompletedTask);
        var old = (await runtime.ShowAccountAsync("a")).Session; runtime.SetCollectorState("a", "running");
        Assert(pool.IsCurrent("a", old.Generation, old.CollectorView), "Current collector view not recognized");
        await runtime.CloseAccountAsync("a"); await runtime.TickAsync();
        Assert(factories == 1 && driven == 0 && old.View.Closed && old.CollectorView!.Closed, "Close leaked/recreated/driven old session");
        var replacement = (await runtime.ShowAccountAsync("a")).Session;
        Assert(replacement.Generation > old.Generation && replacement.CollectorState == "not-started", "Reopen inherited old generation/collector state");
        Assert(!pool.IsCurrent("a", old.Generation, old.CollectorView) && !pool.IsCurrent("a", replacement.Generation, old.CollectorView), "Retired collector identity remained valid");
        await runtime.ShutdownAsync();
    });
    await Check("collector failure is isolated from foreground connection and other account collection", async () =>
    {
        var coordinator = new WsRuntimeCoordinator(); var pool = new WsWebViewSessionPool(coordinator);
        var runtime = new WsRuntimeService(coordinator, pool); var driven = new List<string>();
        runtime.BindHost(new DispatcherQueue(), (id, generation, token) => Task.FromResult(new WsWebViewSessionRegistration(new WebView2(), null, new WebView2())), (session, drive, token) =>
        {
            if (drive && session.AccountId == "a") throw new IOException("synthetic collector failure");
            if (drive) driven.Add(session.AccountId);
            return Task.CompletedTask;
        }, token => Task.CompletedTask);
        await runtime.ShowAccountAsync("a"); await runtime.ShowAccountAsync("b");
        runtime.SetCollectorState("a", "running"); runtime.SetCollectorState("b", "running");
        coordinator.UpdateConnectionState("a", WsAccountRuntimeState.Connected);
        await runtime.TickAsync();
        Assert(runtime.Sessions().Single(session => session.AccountId == "a").CollectorState == "reconnecting", "A transient collector failure must remain eligible for retry");
        Assert(coordinator.Snapshot().Accounts.Single(account => account.AccountId == "a").State == WsAccountRuntimeState.Connected, "Collector error changed foreground connection state");
        Assert(driven.SequenceEqual(new[] { "b" }), "One collector failure prevented another account heartbeat");
        await runtime.ShutdownAsync();
    });
    await Check("cancellation after factory completion releases both unpublished views", async () =>
    {
        var coordinator = new WsRuntimeCoordinator(); var pool = new WsWebViewSessionPool(coordinator);
        using var cancellation = new CancellationTokenSource();
        var foreground = new WebView2(); var collector = new WebView2();
        try
        {
            await pool.GetOrCreateAsync("cancelled", (id, generation, token) =>
            {
                cancellation.Cancel();
                return Task.FromResult(new WsWebViewSessionRegistration(foreground, null, collector));
            }, cancellation.Token);
            throw new InvalidOperationException("Expected cancelled factory publication");
        }
        catch (OperationCanceledException) { }
        Assert(pool.Sessions().Count == 0 && foreground.Closed && collector.Closed, "Cancellation leaked an unpublished foreground or collector view");
    });
    await Check("host-owned collector identity rejects forged roles, accounts, stale views and paused packets", async () =>
    {
        var coordinator = new WsRuntimeCoordinator(); var pool = new WsWebViewSessionPool(coordinator);
        var runtime = new WsRuntimeService(coordinator, pool);
        runtime.BindHost(new DispatcherQueue(), (id, generation, token) => Task.FromResult(new WsWebViewSessionRegistration(new WebView2(), null, new WebView2())), (session, drive, token) => Task.CompletedTask, token => Task.CompletedTask);
        var session = (await runtime.ShowAccountAsync("a")).Session;
        var other = (await runtime.ShowAccountAsync("b")).Session;
        runtime.SetCollectorState("a", "running");
        bool Authorize(WebView2 view, string account = "a", string role = "background", long? generation = null)
            => WsCollectorIngress.TryAuthorize(session, generation ?? session.Generation, view, account, role, out _);
        Assert(WsCollectorIngress.TryAuthorize(session, session.Generation, session.CollectorView!, "a", "background", out var collector) && collector, "Genuine running collector rejected");
        Assert(!Authorize(session.View), "Foreground page granted itself collector authority");
        Assert(!Authorize(other.CollectorView!) && !Authorize(new WebView2()), "An unrelated control gained collector authority");
        Assert(!Authorize(session.CollectorView!, "b") && !Authorize(session.CollectorView!, ""), "Collector packet crossed or omitted account identity");
        Assert(!Authorize(session.CollectorView!, role: "foreground"), "Collector packet hid its source role");
        Assert(!Authorize(session.CollectorView!, generation: session.Generation + 1), "Stale generation packet accepted");
        foreach (var state in new[] { "not-started", "awaiting-login", "login-visible", "paused", "error" })
        {
            runtime.SetCollectorState("a", state);
            Assert(!Authorize(session.CollectorView!), "Non-running collector accepted a packet: " + state);
        }
        runtime.SetCollectorState("a", "running");
        session.CollectorView!.CoreWebView2 = null;
        Assert(!Authorize(session.CollectorView), "Uninitialized collector accepted a packet");
        Assert(WsCollectorIngress.TryAuthorize(session, session.Generation, session.View, "a", "foreground", out collector) && !collector, "Legitimate foreground/manual source rejected");
        await runtime.ShutdownAsync();
    });
    await Check("capability reports independent support without implying login or automatic AI", () =>
    {
        var capability = JsonSerializer.SerializeToElement(WsCollectionCapability.Current);
        Assert(capability.GetProperty("state").GetString() == "available" && capability.GetProperty("code").GetString() == "COLLECTION_INDEPENDENT_SESSION", "Capability protocol differs");
        Assert(capability.GetProperty("provider").GetString() == "native-independent-session" && capability.GetProperty("protocolVersion").GetInt32() == 1, "Capability provider/version differs");
        foreach (var field in new[] { "manualVisibleImport", "backgroundCollection" }) Assert(capability.GetProperty(field).GetBoolean(), "Supported function disabled: " + field);
        foreach (var field in new[] { "automaticHistory", "foregroundFallback", "automaticAi", "groupMonitoring" }) Assert(!capability.GetProperty(field).GetBoolean(), "Unrequested automatic capability enabled: " + field);
        Assert(capability.GetProperty("discoveryCoverage").GetString() == "rendered-list-only", "Ordinary collector must advertise partial rendered inventory only");
        Assert(!capability.TryGetProperty("status", out _), "Foreground connection status was replaced");
        var monitoring = JsonSerializer.SerializeToElement(new WsCollectionCapability("group-monitor"));
        Assert(monitoring.GetProperty("groupMonitoring").GetBoolean(), "Dedicated account requires group monitoring capability");
        Assert(!monitoring.GetProperty("automaticHistory").GetBoolean() && !monitoring.GetProperty("manualVisibleImport").GetBoolean(),
            "Dedicated account must refuse direct chat capture");
        Assert(typeof(WsCollectionCapability).GetProperties().All(property => !property.CanWrite), "Capability must remain immutable");
        return Task.CompletedTask;
    });
}
finally
{
    var resolved = Path.GetFullPath(root);
    Assert(Path.GetDirectoryName(resolved) == Path.GetFullPath(Path.GetTempPath()).TrimEnd(Path.DirectorySeparatorChar) && Path.GetFileName(resolved).StartsWith("zhike-rd02-native-", StringComparison.Ordinal), "Refuse cleanup outside exact synthetic root");
    Directory.Delete(resolved, recursive: true);
}
Console.WriteLine(JsonSerializer.Serialize(new { suite = "independent collector linked production C# boundaries", passed, failed = failures.Count, syntheticDirectoriesOnly = true, platformAdapters = "synthetic; not native WinUI acceptance", realProfile = false, realWhatsApp = false, realSqlite = false }));
return failures.Count == 0 ? 0 : 1;
