using System.Text.Json;
using Zhike.Desktop.Services;

var cases = new List<object>();
void Check(string name, Action action)
{
    App.Reset();
    try { action(); cases.Add(new { name, passed = true }); }
    catch (Exception error) { cases.Add(new { name, passed = false, error = error.Message }); }
}
void Assert(bool value, string message) { if (!value) throw new InvalidOperationException(message); }
JsonElement Envelope(string account = "a", long sequence = 1, string page = "chat", bool active = true,
    bool hidden = false, double width = 960, double height = 640, string route = "ws-workbench",
    string documentId = "test-shell-document") => JsonSerializer.SerializeToElement(new
{
    type = "zhike.ws.bounds", route, routeActive = active, routeVisible = active && page is ("chat" or "group-monitor") && !hidden,
    workspacePage = page, accountId = account, documentId, sequence,
    bounds = new { hidden, x = 120, y = 80, width, height, viewportWidth = 1440, viewportHeight = 900 },
});
Session AddSession(string account = "a", bool selected = true)
{
    var session = new Session(account, App.WsService.Stored.Count + 1,
        new WebView2 { Opacity = 0.01, IsHitTestVisible = false }, new WebView2());
    App.WsService.Stored.Add(session);
    if (selected) App.WsService.Select(account);
    return session;
}
void AssertShown(PresentationHost host, Session session)
{
    Assert(host.Layer.Opacity == 1, "Visible overlay must be fully opaque.");
    Assert(host.Layer.Visibility == Visibility.Visible && host.Layer.IsHitTestVisible, "Visible overlay must receive input.");
    Assert(Canvas.GetZIndex(host.Layer) == 20, "Visible overlay must be above the shell.");
    Assert(session.View.Opacity == 1 && session.View.IsHitTestVisible, "Selected foreground view must be opaque and clickable.");
    Assert(session.View.IsTabStop, "The visible chat must be keyboard accessible.");
    Assert(!session.CollectorView!.IsTabStop, "A parked collector must stay outside keyboard traversal.");
    Assert(ReferenceEquals(session.View.Parent, host.OverlayHost), "Foreground view must stay in overlay host.");
    Assert(host.Geometry.Width == 960 && host.Geometry.Height == 640, "DOM bounds must be applied to the overlay.");
}
void AssertHidden(PresentationHost host)
{
    Assert(host.Layer.Opacity == 0, "Hidden retained overlay must have zero opacity, not a faint live page.");
    Assert(!host.Layer.IsHitTestVisible, "Hidden retained overlay must not receive input.");
    Assert(App.WsService.Stored.All(session => !session.View.IsTabStop && session.CollectorView?.IsTabStop != true),
        "Account or collector view remains in keyboard traversal while the overlay is hidden.");
}

Check("Core opens before the first trusted chat bounds: hidden until the complete envelope arrives", () =>
{
    var host = new PresentationHost(); var a = AddSession();
    host.Sync(); AssertHidden(host);
    Assert(host.Accept(Envelope()), "Initial chat envelope should reveal the selected session.");
    AssertShown(host, a);
    Assert(a.View.Source!.AbsoluteUri == "about:blank", "Presentation must not navigate the session.");
});
Check("trusted chat bounds arrive before Core: later open promotes the new view from initial faint state", () =>
{
    var host = new PresentationHost();
    Assert(!host.Accept(Envelope()), "A route packet cannot create or select a session.");
    AssertHidden(host); Assert(App.WsService.Stored.Count == 0, "Bounds created a session.");
    var a = AddSession(); host.Sync(); host.Bounds(Envelope());
    AssertShown(host, a);
});
Check("unselected fallback layout anchor remains invisible and cannot claim foreground", () =>
{
    var host = new PresentationHost(); var a = AddSession(selected: false); host.Sync();
    AssertHidden(host);
    Assert(a.View.Opacity == 0 && !a.View.IsHitTestVisible, "Fallback anchor must be fully hidden, not faint.");
    Assert(!host.Accept(Envelope()), "Trusted bounds cannot activate the fallback account.");
    Assert(App.WsService.SelectedSession(WsAccountPurpose.Ordinary) is null && App.WsRuntime.ForegroundAccountId is null, "Bounds changed selection.");
    App.WsService.Select("a"); host.Sync(); host.Bounds(Envelope());
    AssertShown(host, a);
});
Check("hide then return to identical bounds restores opacity and input", () =>
{
    var host = new PresentationHost(); var a = AddSession(); host.Sync(); host.Accept(Envelope());
    var stopsBeforeHide = host.VisibleCaptureStops;
    host.Hide(); AssertHidden(host);
#if S5_QA_ISOLATED
    Assert(host.VisibleCaptureStops == stopsBeforeHide + 1, "Hiding the QA chat must stop its visible incremental capture.");
#else
    Assert(host.VisibleCaptureStops == stopsBeforeHide, "Production presentation must not start the QA capture path.");
#endif
    host.Bounds(Envelope()); AssertShown(host, a);
});
Check("unchanged geometry still repairs a hidden layer instead of returning before presentation", () =>
{
    var host = new PresentationHost(); var a = AddSession(); host.Sync(); host.Accept(Envelope());
    host.Layer.Opacity = 0; host.Layer.IsHitTestVisible = false; Canvas.SetZIndex(host.Layer, -1);
    host.Bounds(Envelope()); AssertShown(host, a);
});
Check("hidden subpage and stale sequence cannot reveal the overlay; fresh chat sequence can", () =>
{
    var host = new PresentationHost(); var a = AddSession(); host.Sync(); host.Accept(Envelope());
    Assert(!host.Accept(Envelope(sequence: 2, page: "collection")), "Collection must hide the native chat.");
    AssertHidden(host);
    Assert(!host.Accept(Envelope(sequence: 1)), "Stale bounds must be rejected."); AssertHidden(host);
    Assert(host.Accept(Envelope(sequence: 3)), "Fresh chat route should be accepted."); AssertShown(host, a);
});
Check("account switch hides the previous view and rejects its late bounds", () =>
{
    var host = new PresentationHost(); var a = AddSession(); host.Sync(); host.Accept(Envelope());
    var b = AddSession("b"); host.Sync(); AssertHidden(host);
    Assert(a.View.Opacity == 0 && !a.View.IsHitTestVisible, "Previous account remains faint or interactive.");
    Assert(!host.Accept(Envelope(sequence: 2)), "Late previous-account bounds must not reveal active account."); AssertHidden(host);
    Assert(host.Accept(Envelope("b", 3)), "Current account bounds should reveal B."); AssertShown(host, b);
    Assert(App.WsService.Stored.Count == 2, "Presentation changed the pool size.");
});
Check("ordinary collector login never replaces the foreground chat", () =>
{
    var host = new PresentationHost(); var a = AddSession(); host.Sync(); host.Accept(Envelope());
    host.Collector("a"); host.Bounds(Envelope());
    AssertShown(host, a);
    Assert(!a.CollectorView!.IsHitTestVisible && ReferenceEquals(a.CollectorView.Parent, a.BoardTile!.Surface), "Ordinary collector must stay out of foreground chat.");
    host.Collector(""); host.Bounds(Envelope()); AssertShown(host, a);
    Assert(!a.CollectorView.IsHitTestVisible && ReferenceEquals(a.CollectorView.Parent, a.BoardTile!.Surface), "Returning must keep the ordinary collector in its own tile.");
});
Check("minimize and restore with unchanged bounds restores child input as well as the layer", () =>
{
    var host = new PresentationHost(); var a = AddSession(); host.Sync(); host.Accept(Envelope());
    host.Renderable(false); host.Sync(); host.Bounds(Envelope()); AssertHidden(host);
    host.Renderable(true); host.Bounds(Envelope()); AssertShown(host, a);
});
Check("zero-size initial anchor stays hidden and later valid anchor restores opaque foreground", () =>
{
    var host = new PresentationHost(); var a = AddSession(); host.Sync();
    host.Accept(Envelope(hidden: true, width: 0, height: 0)); AssertHidden(host);
    host.Accept(Envelope(sequence: 2)); AssertShown(host, a);
});

Check("dedicated monitor QR uses the group's independent view and leaves chat unselected", () =>
{
    var host = new PresentationHost(); var ordinary = AddSession(); host.Sync(); host.Accept(Envelope());
    var group = new Session("group", 2, new WebView2 { CoreWebView2 = null }, new WebView2(), WsAccountPurpose.GroupMonitor);
    App.WsService.Stored.Add(group);
    App.WsService.Select("group", WsAccountPurpose.GroupMonitor);
    host.Purpose("group", WsAccountPurpose.GroupMonitor);
    host.Sync();
    AssertShown(host, ordinary);
    Assert(!host.Accept(Envelope("group", 2, "group-monitor", route: "ws-group-workbench")), "An unopened group collector cannot be shown.");
    host.Collector("group");
    Assert(host.Accept(Envelope("group", 3, "group-monitor", route: "ws-group-workbench")), "Group monitor route should display its selected login surface.");
    Assert(host.Layer.Opacity == 1 && host.Layer.IsHitTestVisible, "Selected group login must be opaque and interactive.");
    Assert(group.CollectorView!.Opacity == 1 && group.CollectorView.IsHitTestVisible && group.CollectorView.IsTabStop
        && ReferenceEquals(group.CollectorView.Parent, host.OverlayHost), "Wrong WebView in the group QR overlay.");
    Assert(group.View.CoreWebView2 is null && !group.View.IsHitTestVisible && group.View.Parent is null,
        "The dedicated group login must not initialize or present a foreground WhatsApp view.");
    Assert(ordinary.View.Opacity == 0 && !ordinary.View.IsHitTestVisible && !ordinary.View.IsTabStop, "Ordinary chat bled through the group login.");
    Assert(App.WsRuntime.ForegroundAccountId is null, "A monitor seat cannot become the foreground chat.");
    Assert(!host.Accept(Envelope("group", 4, "accounts", route: "ws-group-workbench")), "Leaving the monitor page must hide QR.");
    AssertHidden(host);
    Assert(!host.Accept(Envelope("group", 3, "group-monitor", route: "ws-group-workbench")), "Stale group bounds must stay hidden.");
    AssertHidden(host);
    Assert(!host.Accept(Envelope("group", 5, "group-monitor", route: "ws-group-workbench")),
        "Returning to the page cannot revive a prior QR presentation request.");
    host.Collector("group");
    Assert(host.Accept(Envelope("group", 6, "group-monitor", route: "ws-group-workbench")), "An explicit login request restores unchanged geometry.");
    Assert(host.Layer.Opacity == 1 && group.CollectorView.IsHitTestVisible, "Group QR did not recover its input.");
    host.Collector("");
    AssertHidden(host);
    Assert(ReferenceEquals(group.CollectorView.Parent, host.CollectorHost) && !group.CollectorView.IsHitTestVisible,
        "An active group collector must return to its hidden host when the operator hides the QR.");
});

Check("the two top-level workspace routes cannot present each other's page or select pooled accounts", () =>
{
    var host = new PresentationHost(); var ordinary = AddSession(); host.Sync(); host.Accept(Envelope());
    var group = new Session("group", 2, new WebView2 { CoreWebView2 = null }, new WebView2(), WsAccountPurpose.GroupMonitor);
    App.WsService.Stored.Add(group);
    host.Purpose(group.AccountId, group.Purpose);
    Assert(!host.Accept(Envelope("a", 9, "chat", route: "ws-group-workbench")), "The dedicated route must reject chat.");
    AssertShown(host, ordinary);
    Assert(!host.Accept(Envelope("group", 9, "group-monitor")), "The ordinary route must reject dedicated login.");
    AssertShown(host, ordinary);
    Assert(!host.Accept(Envelope("group", 2, "group-monitor", route: "ws-group-workbench")), "A valid route cannot select another account.");
    AssertHidden(host);
    Assert(App.WsService.SelectedAccountId(WsAccountPurpose.Ordinary) == ordinary.AccountId && App.WsService.Stored.Count == 2,
        "Changing module routes released a pooled session or changed account selection.");
    Assert(App.WsRuntime.ForegroundAccountId is null && App.MainWindowInstance!.RouteActive,
        "Dedicated page must keep window presentation without retaining ordinary foreground authority.");
    Assert(host.Accept(Envelope(sequence: 3)), "Returning to the already selected ordinary account must restore the chat.");
    AssertShown(host, ordinary);
    Assert(!host.Accept(Envelope(sequence: 4, active: false, route: "legacy-background")), "Leaving both modules must hide the overlay.");
    AssertHidden(host);
    Assert(!App.MainWindowInstance!.RouteActive, "The home route must exit workspace window presentation.");
});

Check("injected shell WebView2 process failure retires only its controller before retry", () =>
{
    var host = new PresentationHost();
    var ordinary = AddSession();
    var monitor = new Session("monitor", 2, new WebView2 { CoreWebView2 = null }, new WebView2(), WsAccountPurpose.GroupMonitor);
    App.WsService.Stored.Add(monitor);
    host.Purpose(monitor.AccountId, monitor.Purpose);
    host.Sync();
    var failedWindow = host.MountShell();
    var previousCore = failedWindow.CoreWebView2;

    host.FailShell("BrowserProcessExited");
    Assert(host.ShellNeedsReset && host.ShellFailure == ("webview-process", "BrowserProcessExited"),
        "Process failure must preserve its failure kind and mark the shell for a reset.");
    host.ResetShell();
    Assert(failedWindow.Closed && failedWindow.Parent is null && ReferenceEquals(host.DetachedCore, previousCore),
        "Retry must detach the failed shell handlers, remove its control, and close it.");
    Assert(!host.ShellNeedsReset && !host.ShellInitialized && host.ShellNavigationId is null && host.ShellGeneration == 2,
        "Reset must invalidate the failed document and its navigation.");
    Assert(App.WsService.Stored.Count == 2 && ReferenceEquals(App.WsService.SelectedSession(WsAccountPurpose.Ordinary), ordinary)
        && !ordinary.View.Closed && !monitor.CollectorView!.Closed,
        "Resetting the shell must leave both foreground and independent collector lifetimes intact.");
    Assert(!ReferenceEquals(host.MountShell(), failedWindow), "A replacement shell must use a fresh control.");
});

Check("releasing a hidden dedicated session leaves the shown ordinary surface and geometry intact", () =>
{
    var host = new PresentationHost(); var ordinary = AddSession(); host.Sync(); host.Accept(Envelope());
    var group = new Session("group", 2, new WebView2 { CoreWebView2 = null }, new WebView2(), WsAccountPurpose.GroupMonitor);
    App.WsService.Stored.Add(group);
    App.WsService.Select(group.AccountId, group.Purpose);
    host.Purpose(group.AccountId, group.Purpose);
    host.Sync();
    AssertShown(host, ordinary);
    App.WsService.Stored.Remove(group);
    host.Sync();
    AssertShown(host, ordinary);
    Assert(App.WsRuntime.ForegroundAccountId == ordinary.AccountId, "Hidden close took away physical chat authority.");
});

Check("cold home after shell reload restores the intended workspace and retires its old document", () =>
{
    var host = new PresentationHost(); var ordinary = AddSession(); host.Sync(); host.Accept(Envelope());
    host.BeginShellNavigation();
    AssertHidden(host);
    Assert(!host.Accept(Envelope(sequence: 8)), "Old document advanced the sequence during navigation.");
    host.CompleteShellNavigation();
    Assert(!host.Accept(Envelope(sequence: 9)), "Old document took over the fresh shell generation.");
    Assert(!host.Accept(Envelope(active: false, route: "legacy-background", documentId: "fresh-shell-document")),
        "Cold home cannot show the prior surface.");
    host.FinishShellReadiness();
    Assert(host.RestoredRoute.WaitAsync(TimeSpan.FromSeconds(2)).GetAwaiter().GetResult() == "ws-workbench",
        "Cold home replaced the workspace selected before navigation completed.");
    Assert(host.Accept(Envelope(sequence: 2, documentId: "fresh-shell-document")), "Restored workspace could not show its retained session.");
    AssertShown(host, ordinary);
    Assert(!host.Accept(Envelope(sequence: 100, route: "legacy-background", active: false)), "A retired document took over after restoring.");
    AssertShown(host, ordinary);
});

Check("an accepted account or route change cancels only the prior dedicated filter scope", () =>
{
    const string route = "ws-group-workbench", source = "https://web.whatsapp.com/";
    var host = new PresentationHost();
    var a = new Session("group-a", 1, new WebView2(), new WebView2 { CoreWebView2 = new() { Source = source } }, WsAccountPurpose.GroupMonitor);
    var b = new Session("group-b", 2, new WebView2(), new WebView2 { CoreWebView2 = new() { Source = source } }, WsAccountPurpose.GroupMonitor);
    App.WsService.Stored.AddRange([a, b]);
    host.Purpose(a.AccountId, a.Purpose); host.Purpose(b.AccountId, b.Purpose);
    var coreA = a.CollectorView!.CoreWebView2!;
    var coreB = b.CollectorView!.CoreWebView2!;
    host.Accept(Envelope(a.AccountId, 1, "group-monitor", hidden: true, route: route));
    var producerA = host.StartFilter(a, "filter-a");
    host.Accept(Envelope(a.AccountId, 2, "group-monitor", hidden: true, route: route));
    Assert(coreA.Scripts.Count == 0, "The current scope was cancelled on unchanged trusted bounds.");

    host.Accept(Envelope(b.AccountId, 3, "group-monitor", hidden: true, route: route));
    Assert(coreA.Scripts.Single().Contains($"window.__zhikeWsCaptureSession===\"{producerA}\")window.__zhikeWsCancelGroupFilter?.(\"filter-a\")"),
        "Changing accounts must cancel the previous filter with its original scope and token.");
    Assert(coreB.Scripts.Count == 0, "The account change cancelled the unrelated collector.");
    var producerB = host.StartFilter(b, "filter-b");
    host.Accept(Envelope(a.AccountId, 2, "group-monitor", hidden: true, route: route));
    Assert(coreB.Scripts.Count == 0, "Stale bounds cancelled the current account's filter.");

    host.Accept(Envelope(b.AccountId, 4, "accounts", route: route));
    Assert(coreB.Scripts.Single().Contains($"window.__zhikeWsCaptureSession===\"{producerB}\")window.__zhikeWsCancelGroupFilter?.(\"filter-b\")")
        && coreA.Scripts.Count == 1, "Leaving the monitor page must retire the last scope exactly once.");
    Assert(!a.CollectorView.Closed && !b.CollectorView.Closed, "Scope cleanup must leave both dedicated controls alive.");
});

Check("the group directory permits discovery without QR presentation and cancels when left", () =>
{
    const string route = "ws-group-workbench";
    var host = new PresentationHost();
    var session = new Session("groups", 1, new WebView2(),
        new WebView2 { CoreWebView2 = new() { Source = "https://web.whatsapp.com/" } }, WsAccountPurpose.GroupMonitor);
    App.WsService.Stored.Add(session);
    App.WsService.Select(session.AccountId, session.Purpose);
    host.Purpose(session.AccountId, session.Purpose);
    host.Accept(Envelope(session.AccountId, 1, "groups", hidden: true, route: route));
    host.StartFilter(session, "directory-filter");
    Assert(host.OwnsFilter(session), "The selected dedicated groups route should allow discovery.");
    host.Collector(session.AccountId);
    AssertHidden(host);
    host.Accept(Envelope(session.AccountId, 2, "members", hidden: true, route: route));
    Assert(!host.OwnsFilter(session) && session.CollectorView!.CoreWebView2!.Scripts.Count == 1,
        "Leaving groups must cancel discovery without closing its collector.");
});

Check("manual group identity verification only owns the hidden groups collector", () =>
{
    const string route = "ws-group-workbench";
    var host = new PresentationHost();
    var core = new CoreWebView2
    {
        Source = "https://web.whatsapp.com/",
        ScriptResult = Task.FromResult(WebViewGroupReply(new { supported = true, coverage = "page-list-limit" })),
    };
    var session = new Session("groups", 1, new WebView2(), new WebView2 { CoreWebView2 = core }, WsAccountPurpose.GroupMonitor);
    App.WsService.Stored.Add(session);
    App.WsService.Select(session.AccountId, session.Purpose);
    host.Purpose(session.AccountId, session.Purpose);
    host.Accept(Envelope(session.AccountId, 1, "group-monitor", hidden: true, route: route));
    host.StartFilter(session, "not-directory", verifyGroupIdentities: true);
    Assert(!host.OwnsFilter(session) && host.PollFilter(session).Failure is { Code: "native-scope-changed" } && core.Scripts.Count == 0,
        "The monitor page cannot run manual group identity visits.");
    host.Accept(Envelope(session.AccountId, 2, "groups", hidden: true, route: route));
    host.StartFilter(session, "owned-directory", verifyGroupIdentities: true);
    Assert(host.OwnsFilter(session), "The selected hidden collector should own this explicit directory request.");
    var beforePoll = core.Scripts.Count;
    Assert(host.PollFilter(session).Failure is null && core.Scripts.Count == beforePoll + 1
        && core.Scripts[^1].Contains("__zhikeWsDiscoverGroupFilter(\"owned-directory\", true)", StringComparison.Ordinal)
        && core.Scripts[^1].Contains("__zhikeWsCaptureSession !== \"producer-groups\"", StringComparison.Ordinal),
        "The host did not poll the exact current producer, verification mode and token.");
    session.CollectorView!.IsHitTestVisible = true;
    Assert(!host.OwnsFilter(session) && host.PollFilter(session).Failure is { Code: "native-scope-changed" } && core.Scripts.Count == beforePoll + 1,
        "A visible or interactive collector must not run a background identity visit.");
    session.CollectorView.IsHitTestVisible = false;
    host.Accept(Envelope("other", 3, "groups", hidden: true, route: route));
    Assert(!host.OwnsFilter(session), "Changing the selected account must retire the manual filter scope.");
});

Check("automatic verification requires an explicit dedicated account and collector generation", () =>
{
    var request = new Dictionary<string, object> { ["automatic"] = true, ["accountId"] = "test-A", ["modulePurpose"] = "group-monitor",
        ["workspaceRoute"] = "ws-group-workbench", ["groupDiscoveryGeneration"] = "2:14" };
    bool Accepted(string? outer = null) => PresentationHost.ValidVerification(JsonSerializer.SerializeToElement(request), outer);
    Assert(Accepted() && Accepted("test-A") && !Accepted("test-B"), "The outer and inner account must agree.");
    foreach (var (field, value) in new (string, object)[] { ("accountId", ""), ("modulePurpose", "ordinary"),
        ("workspaceRoute", "ws-workbench"), ("automatic", "true"), ("automatic", false), ("groupDiscoveryGeneration", ""), ("groupDiscoveryGeneration", 14) })
    {
        var original = request[field]; request[field] = value;
        Assert(!Accepted(), $"Accepted invalid automatic field {field}.");
        request[field] = original;
    }
    request.Remove("groupDiscoveryGeneration");
    Assert(!Accepted(), "An automatic request without a collector generation must not fall back to manual verification.");
    request.Remove("automatic");
    Assert(Accepted(), "Existing manual requests must still reach their directory-only validation.");
});

Check("automatic group visits follow the dedicated account across subpages and yield to takeover, pause and revocation", () =>
{
    const string route = "ws-group-workbench";
    var host = new PresentationHost();
    var core = new CoreWebView2 { Source = "https://web.whatsapp.com/",
        ScriptResult = Task.FromResult(WebViewGroupReply(new { supported = true, coverage = "page-list-limit" })) };
    var session = new Session("account-A", 8, new WebView2(), new WebView2 { CoreWebView2 = core }, WsAccountPurpose.GroupMonitor);
    var other = new Session("account-B", 9, new WebView2(), new WebView2(), WsAccountPurpose.GroupMonitor);
    App.WsService.Stored.AddRange([session, other]);
    App.WsService.Select(other.AccountId, other.Purpose); // Last opened login is not necessarily the account chosen in the shell.
    host.Purpose(session.AccountId, session.Purpose);
    host.Purpose(other.AccountId, other.Purpose);
    long seq = 0;
    void Scan(string lease = "8:1") => host.StartFilter(session, "auto", verifyGroupIdentities: true, automaticGeneration: lease);
    foreach (var page in new[] { "accounts", "logs", "settings", "members", "groups", "group-monitor" })
    {
        host.Accept(Envelope(session.AccountId, ++seq, page, hidden: true, route: route));
        host.ConfirmCollectorAdapter(session);
        Scan();
#if S5_QA_ISOLATED
        Assert(host.OwnsFilter(session) && host.PollFilter(session).Failure is null
            && core.Scripts[^1].Contains("__zhikeWsDiscoverGroupFilter(\"auto\", true)"), $"Automatic visits did not reach the hidden adapter from {page}.");
#else
        Assert(!host.OwnsFilter(session) && host.PollFilter(session).Failure is { Code: "native-scope-changed" }
            && !core.Scripts.Any(script => script.Contains("__zhikeWsDiscoverGroupFilter")),
            $"The production build performed an automatic visit on {page}.");
#endif
    }
#if S5_QA_ISOLATED
    Scan("7:1"); Assert(!host.OwnsFilter(session), "A lease minted for an earlier session must be rejected.");
    Scan("8:0"); Assert(!host.OwnsFilter(session), "A lease minted before a collector restart must be rejected.");
    Scan();
    host.PendingGroupInput(true);
    Assert(!host.OwnsFilter(session), "A pending user open must reject automation while it waits for the gate.");
    host.PendingGroupInput(false);
    host.Collector(session.AccountId);
    Assert(!host.OwnsFilter(session), "The user's interactive collector must not be scanned.");
    host.Collector("");
    session.CollectorState = "paused";
    Assert(!host.OwnsFilter(session), "Paused accounts cannot continue or enqueue filtered packets.");
    session.CollectorState = "running";
    S5QaRuntime.LiveWhatsAppAllowed = false;
    Assert(!host.OwnsFilter(session), "Offline QA must reject automatic visits.");
    S5QaRuntime.LiveWhatsAppAllowed = true;
    host.Accept(Envelope(other.AccountId, ++seq, "members", hidden: true, route: route));
    Assert(!host.OwnsFilter(session), "Switching accounts must retire the prior collector token.");
    host.Accept(Envelope(session.AccountId, ++seq, "members", hidden: true, route: route));
    Assert(!host.OwnsFilter(session), "Reselecting the account must not revive the cancelled token.");
    Scan();
    Assert(host.OwnsFilter(session), "Reselecting a running account should accept a fresh request.");
    host.Accept(Envelope("ordinary", ++seq, "chat"));
    Scan();
    Assert(!host.OwnsFilter(session), "No dedicated visits may start in the ordinary workspace.");
    host.Accept(Envelope(session.AccountId, ++seq, "accounts", hidden: true, route: route));
    Scan();
    host.Purpose(session.AccountId, "");
    Assert(!host.OwnsFilter(session), "Revoking the dedicated account must invalidate its latest packet.");
#endif
});

Check("the native projection exposes bounded redacted structure and manual totals under their exact scopes", () =>
{
    static JsonElement Read(string coverage, string adapter, int rows, int neutral, object? reasons = null) => JsonSerializer.SerializeToElement(new
    {
        scanId = "ws-scan-5-16", coverage, state = "complete", adapter = new { id = adapter }, listRoot = "pane-side",
        rowStructure = new { sampledRows = rows, truncated = true, neutralPeerRows = neutral, nestedPeerRows = 1,
            conflictingPeerRows = 1, outcome = "unauthorized raw reason", page = "must not leave projection" },
        verification = new { visitedRows = 4, unconfirmedTypeRows = 2, unverifiedPaneRows = 1, limited = true, reasons, preview = "drop" },
    });
    var visibleGroups = Read("page-list-scanned", "web-dom-controls", 3, 2);
    Assert(!PresentationHost.ProjectAdaptiveDiscovery(visibleGroups)!.Value.TryGetProperty("rowStructure", out _),
        "An unscoped projection must not forward structure diagnostics.");
    var scoped = PresentationHost.ProjectAdaptiveDiscovery(visibleGroups, allowRowStructure: true)!.Value;
    var sample = scoped.GetProperty("rowStructure");
    Assert(sample.EnumerateObject().Count() == 6 && sample.GetProperty("outcome").GetString() == "neutral-peer"
        && !scoped.TryGetProperty("verification", out _), "Only fixed structural fields and the native-derived outcome may cross the bridge.");
    Assert(!PresentationHost.ProjectAdaptiveDiscovery(Read("page-list-scanned", "web-dom-controls", 7, 1), true)!.Value.TryGetProperty("rowStructure", out _)
        && !PresentationHost.ProjectAdaptiveDiscovery(Read("page-list-scanned", "web-dom-controls", 3, 4), true)!.Value.TryGetProperty("rowStructure", out _)
        && !PresentationHost.ProjectAdaptiveDiscovery(Read("page-list-interrupted", "web-dom-controls", 3, 2), true)!.Value.TryGetProperty("rowStructure", out _)
        && !PresentationHost.ProjectAdaptiveDiscovery(Read("rendered-list-only", "web-dom-visible-list", 3, 2), true)!.Value.TryGetProperty("rowStructure", out _),
        "Reject oversized or incoherent data, interrupted scans, and passive views.");
    var manual = PresentationHost.ProjectAdaptiveDiscovery(Read("page-list-limit", "web-dom-opened-group", 3, 2), true, true)!.Value;
    Assert(!manual.TryGetProperty("rowStructure", out _) && manual.GetProperty("verification").EnumerateObject().Count() == 4,
        "Manual verification forwards exact bounded totals and no structure or preview fields.");
    static JsonElement Report(int missing) => Read("page-list-limit", "web-dom-opened-group", 3, 2, new {
        actionUnconfirmed = 0, paneUnconfirmed = 0, identityMissing = missing, identityConflict = 0, evidenceUnstable = 0, privatePreview = "drop" });
    var counts = PresentationHost.ProjectAdaptiveDiscovery(Report(1), true, true)!.Value.GetProperty("verification").GetProperty("reasons");
    Assert(counts.GetProperty("identityMissing").GetInt32() == 1 && counts.EnumerateObject().Count() == 5
        && !counts.TryGetProperty("privatePreview", out _), "Only five bounded counters may cross the bridge.");
    foreach (var invalidCount in new[] { -1, 0, 2 })
        Assert(!PresentationHost.ProjectAdaptiveDiscovery(Report(invalidCount), true, true)!.Value.GetProperty("verification").TryGetProperty("reasons", out _),
            "Negative or mismatched counters must not become a diagnostic.");

});

Check("adaptive discovery projects a bounded native version and rejects visual or mismatched identity evidence", () =>
{
    using var discovery = JsonDocument.Parse("""
      {"scanId":"ws-scan-1-2","state":"awaiting-commit","coverage":"page-list-scanned","listRoot":"semantic",
       "adapter":{"id":"web-dom-group-search","version":999,"locale":"zh-hans","edition":"private text","privateField":"secret"}}
      """);
    var projected = PresentationHost.ProjectAdaptiveDiscovery(discovery.RootElement)!.Value.GetProperty("adapter");
    Assert(projected.GetProperty("id").GetString() == "web-dom-group-search" && projected.GetProperty("version").GetInt32() == 1,
        "The page must not supply its own adapter version.");
    Assert(projected.GetProperty("locale").GetString() == "zh-hans" && projected.GetProperty("edition").GetString() == "unknown"
        && projected.GetProperty("evidence").GetString() == "dom-accessibility" && !projected.TryGetProperty("privateField", out _),
        "The profile must carry only allowlisted locale, structure and evidence fields.");
    using var rows = JsonDocument.Parse("""
      {"groupConversations":[
       {"groupJid":"12035551001@g.us","isGroup":true,"conversationType":"group","adapterId":"web-dom-group-search","identityEvidence":"owned-row-jid"},
       {"groupJid":"12035551002@g.us","isGroup":true,"conversationType":"group","adapterId":"native-ocr","identityEvidence":"owned-row-jid"},
       {"groupJid":"12035551003@g.us","isGroup":true,"conversationType":"group","adapterId":"web-dom-group-search","identityEvidence":"visual-text"},
       {"groupJid":"12035551004@g.us","isGroup":true,"conversationType":"group","adapterId":"web-dom-opened-group","identityEvidence":"owned-row-envelope"},
       {"groupJid":"12035551005@g.us","isGroup":true,"conversationType":"group"},
       {"groupJid":"12035551006@g.us","isGroup":true,"conversationType":"group","adapterId":"web-dom-opened-group","identityEvidence":"opened-pane-jid"},
       {"groupJid":"12035551007@g.us","isGroup":true,"conversationType":"group","adapterVersion":999}]}
      """);
    var groups = PresentationHost.ProjectAdaptiveRows(rows.RootElement, "page-list-scanned");
    Assert(groups.Select(row => row.GetProperty("groupJid").GetString()).SequenceEqual(new[] { "12035551001@g.us", "12035551005@g.us", "12035551006@g.us" }),
        "Reject visual or inconsistent identity and allow old canonical rows and an independent open pane in a list scan.");
    Assert(groups[0].GetProperty("adapterVersion").GetInt32() == 1 && groups[1].GetProperty("adapterVersion").GetInt32() == 0,
        "A legacy row must not be assigned a new proof version.");
});

Check("open group discovery only projects a single bound group identifier", () =>
{
    const string jid = "12035551008@g.us";
    const string raw = """
      {"supported":true,"scanned":false,"scanning":false,"coverage":"opened-group-only","filterDiagnostic":"filter-bar-unverified",
       "groupDiscovery":{"scanId":"ws-scan-1-8","state":"awaiting-commit","coverage":"opened-group-only","verifiedGroupCount":1,
        "openedPane":"verified","adapter":{"id":"web-dom-opened-group"}},
       "groupConversations":[{"groupJid":"12035551008@g.us","conversationKey":"12035551008@g.us","displayName":"12035551008@g.us",
        "isGroup":true,"conversationType":"group","adapterId":"web-dom-opened-group","identityEvidence":"opened-pane-jid"}],
       "unverifiedGroupNames":["Private title"],"messages":[{"body":"Private text"}]}
      """;
    static JsonElement? Reply(string input)
    {
        using var document = JsonDocument.Parse(input);
        return PresentationHost.ProjectOpenedReply(document.RootElement);
    }
    var reply = Reply(raw)!.Value;
    Assert(reply.GetProperty("groupConversations")[0].GetProperty("displayName").GetString() == jid
        && !reply.TryGetProperty("unverifiedGroupNames", out _) && !reply.TryGetProperty("messages", out _),
        "The reply contains the known group identifier and has no names preview or messages.");
    foreach (var invalid in new[] {
        raw.Replace("\"displayName\":\"12035551008@g.us\"", "\"displayName\":\"Unbound title\""),
        raw.Replace("opened-pane-jid", "selected-row-pane"),
        raw.Replace("awaiting-commit", "complete"),
        raw.Replace("ws-scan-1-8", "unscoped-id"),
        raw.Replace("\"verifiedGroupCount\":1", "\"verifiedGroupCount\":2"),
        raw.Replace("filter-bar-unverified", "untrusted text") })
        Assert(Reply(invalid) is null, "Reject inconsistent evidence, safe shape violations and unproven completion.");
});

Check("only manual opened group evidence can project a safe bound title", () =>
{
    const string jid = "12035551008@g.us";
    const string titled = "opened-pane-message-quorum-titled";
    const string unnamed = "opened-pane-message-quorum";
    const string header = "opened-pane-owned-header";
    const string titledHeader = "opened-pane-owned-header-titled";
    static JsonElement Read(object name, string evidence, string jid) => JsonSerializer.SerializeToElement(new
    {
        groupConversations = new[] { new { groupJid = jid, conversationKey = jid, displayName = name, title = name,
            isGroup = true, conversationType = "group", adapterId = "web-dom-opened-group", identityEvidence = evidence } },
    });
    foreach (var evidence in new[] { titled, titledHeader })
    {
        var group = Read("同名展示群", evidence, jid);
        var projected = PresentationHost.ProjectAdaptiveRows(group, "page-list-limit", true)[0];
        Assert(projected.GetProperty("displayName").GetString() == "同名展示群"
            && projected.GetProperty("identityEvidence").GetString() == evidence,
            "A manually witnessed name can be returned with its own exact proof.");
        Assert(PresentationHost.ProjectAdaptiveRows(group, "page-list-limit").Length == 0
            && PresentationHost.ProjectAdaptiveRows(group, "opened-group-only", true).Length == 0,
            "A passive or single-open projection cannot confer a bound title.");
        foreach (object invalid in new object[] { 12345, " https://example.invalid", "Group\u202e", "+12345678901", jid, new string('x', 101) })
            Assert(PresentationHost.ProjectAdaptiveRows(Read(invalid, evidence, jid), "page-list-limit", true).Length == 0,
                "Reject wrong types, untrusted links, peer text and non-displayable names.");
    }
    Assert(PresentationHost.ProjectAdaptiveRows(Read("Unbound name", unnamed, jid), "page-list-limit", true).Length == 0
        && PresentationHost.ProjectAdaptiveRows(Read(jid, unnamed, jid), "page-list-limit", true).Length == 1,
        "A JID-only proof cannot import a title.");
    Assert(PresentationHost.ProjectAdaptiveRows(Read(jid, header, jid), "page-list-limit", true).Length == 1
        && PresentationHost.ProjectAdaptiveRows(Read(jid, header, jid), "page-list-limit").Length == 0
        && PresentationHost.ProjectAdaptiveRows(Read(jid, header, jid), "opened-group-only", true).Length == 0
        && PresentationHost.ProjectAdaptiveRows(Read("Visible name", header, jid), "page-list-limit", true).Length == 0,
        "A stable header verifies only its JID through the explicitly authorized manual projection.");
});

Check("dedicated discovery is ready only for a current installed hidden collector", () =>
{
    const string route = "ws-group-workbench";
    var host = new PresentationHost();
    var session = new Session("group", 1, new WebView2 { CoreWebView2 = null },
        new WebView2 { CoreWebView2 = new() { Source = "https://web.whatsapp.com/" } }, WsAccountPurpose.GroupMonitor);
    App.WsService.Stored.Add(session);
    App.WsService.Select(session.AccountId, session.Purpose);
    host.Purpose(session.AccountId, session.Purpose);
    host.Accept(Envelope(session.AccountId, 1, "group-monitor", hidden: true, route: route));
    host.StartFilter(session, "filter");
    Assert(!host.DiscoveryReady(session), "A running state and producer alone do not prove installation.");
    host.ConfirmCollectorAdapter(session);
    Assert(host.DiscoveryReady(session), "The installed, owned hidden dedicated collector must report ready.");
    host.Collector(session.AccountId);
    Assert(host.Accept(Envelope(session.AccountId, 2, "group-monitor", route: route)), "The login view should now present.");
    Assert(!host.DiscoveryReady(session), "The presented collector must not advertise background discovery readiness.");
    host.Collector("");
    host.Purpose(session.AccountId, WsAccountPurpose.Ordinary);
    Assert(!host.DiscoveryReady(session), "A changed authoritative role must revoke readiness.");
});

string WebViewGroupReply(object reply) => JsonSerializer.Serialize(JsonSerializer.Serialize(new { bridgeState = "adapter-reply", reply }));

Check("native polling grants fourteen synthetic rows their settling turns within the explicit verification budget", () =>
{
    const int settlingTurns = 14 * 3;
    var calls = 0;
    var active = 0;
    var result = WsGroupFilterPolling.RunAsync(async cancellation =>
    {
        Assert(Interlocked.Increment(ref active) == 1, "Two WebView polls overlap.");
        await Task.Delay(5, cancellation);
        var turn = Interlocked.Increment(ref calls);
        Interlocked.Decrement(ref active);
        return turn <= settlingTurns
            ? WebViewGroupReply(new { supported = true, switchPending = true, filterPhase = "verifying-rows" })
            : WebViewGroupReply(new { supported = true, coverage = "page-list-limit", visitedRows = 14 });
    }, () => true, TimeSpan.FromSeconds(15), CancellationToken.None).GetAwaiter().GetResult();
    Assert(result.Failure is null && result.Reply.GetProperty("visitedRows").GetInt32() == 14 && calls == settlingTurns + 1,
        "The final synthetic outcome was lost instead of reaching the host.");
    Assert(WsGroupFilterPolling.Budget(true) == TimeSpan.FromSeconds(50) && WsGroupFilterPolling.Budget(false) == TimeSpan.FromSeconds(8),
        "Native must leave the 42-second explicit adapter budget room while retaining the passive deadline.");
});

Check("native timeout distinguishes the last verification phase, a monitor wait, and a stalled WebView call", () =>
{
    WsGroupFilterPollResult Poll(Func<CancellationToken, Task<string>> source, int milliseconds = 55)
        => WsGroupFilterPolling.RunAsync(source, () => true, TimeSpan.FromMilliseconds(milliseconds), CancellationToken.None).GetAwaiter().GetResult();
    var verifying = Poll(_ => Task.FromResult(WebViewGroupReply(new { supported = true, switchPending = true, filterPhase = "verifying-rows" })));
    Assert(verifying.Failure is { Source: "native", Stage: "verifying-rows", Code: "poll-deadline", Reason: "group-filter-unverified" },
        "An expired verification should identify the phase where the host timed out.");
    var waiting = Poll(_ => Task.FromResult(WebViewGroupReply(new { supported = true, switchPending = true, waitingForMonitorVisit = true })));
    Assert(waiting.Failure is { Source: "native", Stage: "waiting-monitor", Code: "poll-deadline", Reason: "group-filter-interrupted" },
        "The legacy monitor wait should keep its separate interruption semantics.");
    var timeout = Poll(_ => Task.FromException<string>(new TimeoutException("private runtime message")));
    Assert(timeout.Failure is { Source: "native", Stage: "webview", Code: "webview-response-timeout" },
        "Per-call execution timeout was conflated with the operation or application timeout.");
    var failed = Poll(_ => Task.FromException<string>(new InvalidOperationException("private runtime message")));
    Assert(failed.Failure is { Source: "native", Stage: "webview", Code: "webview-response-failed" }, "Failed WebView execution was not classified.");
});

Check("native polling distinguishes invalid WebView JSON from a redacted adapter decision", () =>
{
    WsGroupFilterPollResult Poll(string payload) => WsGroupFilterPolling.RunAsync(_ => Task.FromResult(payload),
        () => true, TimeSpan.FromSeconds(1), CancellationToken.None).GetAwaiter().GetResult();
    foreach (var invalid in new[] { "null", "{", "{}", WebViewGroupReply(new { supported = true, switchPending = "yes" }) })
        Assert(Poll(invalid).Failure is { Source: "native", Stage: "webview", Code: "invalid-adapter-response" }, "Malformed reply reached the application projection.");
    var entry = Poll("{\"bridgeState\":\"entry-missing\"}");
    Assert(entry.Failure is { Source: "native", Code: "adapter-entry-unavailable", Reason: "group-filter-unavailable" }, "Missing injected entry became an adapter denial.");
    var adapter = Poll(WebViewGroupReply(new { supported = false, reason = "group-filter-unverified",
        filterFailure = new { source = "native", stage = "probing-search", code = "search-no-empty-results", elapsedMs = 98765, raw = "private test data" } }));
    Assert(adapter.Failure is { Source: "adapter", Stage: "probing-search", Code: "search-no-empty-results", ElapsedMs: >= 0 and < 98765 },
        "The host failed to stamp the source and elapsed time itself.");
    Assert(!JsonSerializer.Serialize(adapter.Failure).Contains("private test data", StringComparison.Ordinal), "Sensitive adapter data appeared in the projected failure.");
    var editor = Poll(WebViewGroupReply(new { supported = false, reason = "group-filter-unverified",
        filterFailure = new { stage = "probing-search", code = "search-editor-unavailable" } }));
    Assert(editor.Failure is { Source: "adapter", Stage: "probing-search", Code: "search-editor-unavailable" },
        "A search input that refused the verification probe lost its diagnostic.");
    var loading = Poll(WebViewGroupReply(new { supported = false, reason = "group-filter-unverified",
        filterFailure = new { stage = "switching-filter", code = "groups-list-still-loading" } }));
    Assert(loading.Failure is { Source: "adapter", Stage: "switching-filter", Code: "groups-list-still-loading" },
        "Repeated loading on the scoped Groups list lost its diagnostic.");
    foreach (var detail in new[] { "awaiting-all-view", "filter-selection-unknown", "other-filter-selected",
        "groups-render-unsettled", "groups-search-observed", "groups-search-unconfirmed", "groups-no-visible-candidate",
        "groups-search-field-unavailable", "groups-search-focus-unconfirmed", "private test data" })
    {
        var rendered = Poll(WebViewGroupReply(new { supported = false, reason = "group-filter-unverified",
            filterFailure = new { stage = "switching-filter", code = "render-not-attested", observation = detail } }));
        Assert(rendered.Failure is { Stage: "switching-filter", Code: "render-not-attested" }
            && rendered.Failure.Observation == (detail == "private test data" ? null : detail), "Only known list observations may reach the UI.");
    }
    var hidden = Poll(WebViewGroupReply(new { supported = false, reason = "group-filter-interrupted",
        filterFailure = new { stage = "scope", code = "document-hidden" } }));
    Assert(hidden.Failure is { Source: "adapter", Stage: "scope", Code: "document-hidden" },
        "Browser visibility loss during verification must remain distinct from a missing group ID.");
    var mismatchedLoading = Poll(WebViewGroupReply(new { supported = false, reason = "group-filter-unverified",
        filterFailure = new { stage = "verifying-rows", code = "groups-list-still-loading", observation = "groups-render-unsettled" } }));
    Assert(mismatchedLoading.Failure is { Source: "adapter", Stage: "unknown", Code: "adapter-rejected", Observation: null },
        "A loading code outside the switching stage could be mistaken for proof of zero attempts.");
    var unknown = Poll(WebViewGroupReply(new { supported = false, reason = "group-filter-unverified", filterFailure = new { stage = "private", code = "private" } }));
    Assert(unknown.Failure is { Source: "adapter", Stage: "unknown", Code: "adapter-rejected" }, "Unknown adapter detail was trusted.");
});

Check("native polling rechecks route after script execution and honors caller cancellation", () =>
{
    var current = true;
    var polls = 0;
    var stale = WsGroupFilterPolling.RunAsync(_ =>
    {
        polls++;
        current = false;
        return Task.FromResult(WebViewGroupReply(new { supported = true, coverage = "page-list-limit" }));
    }, () => current, TimeSpan.FromSeconds(1), CancellationToken.None).GetAwaiter().GetResult();
    Assert(stale.Failure is { Source: "native", Stage: "scope", Code: "native-scope-changed" } && polls == 1 && stale.Reply.ValueKind == JsonValueKind.Undefined,
        "A completed reply survived retirement of its native scope.");
    using var caller = new CancellationTokenSource();
    var propagated = false;
    try
    {
        WsGroupFilterPolling.RunAsync(token =>
        {
            caller.Cancel();
            return Task.FromCanceled<string>(token);
        }, () => true, TimeSpan.FromSeconds(1), caller.Token).GetAwaiter().GetResult();
    }
    catch (OperationCanceledException) { propagated = true; }
    Assert(propagated, "Native caller cancellation was misreported as an adapter refusal.");
});

Check("a stale sign-in intent cannot override an already paused, running or manually visible collector", () =>
{
    var requestId = Guid.NewGuid().ToString("N");
    foreach (var state in new[] { "paused", "running", "login-visible", "unknown" })
        Assert(!PresentationHost.MayArmLogin(state, WsAccountPurpose.GroupMonitor, requestId), $"An old login request overrode {state}.");
    Assert(!PresentationHost.MayArmLogin("not-started", WsAccountPurpose.Ordinary, requestId)
        && !PresentationHost.MayArmLogin("not-started", WsAccountPurpose.GroupMonitor, "wrong"), "Login request origin or format was ignored.");
    foreach (var state in new[] { "not-started", "awaiting-login", "error" })
    {
#if S5_QA_ISOLATED
        Assert(PresentationHost.MayArmLogin(state, WsAccountPurpose.GroupMonitor, requestId), $"An explicit authorized login from {state} must be able to start.");
#else
        Assert(!PresentationHost.MayArmLogin(state, WsAccountPurpose.GroupMonitor, requestId), "Production cannot arm a login handoff.");
#endif
    }
    S5QaRuntime.LiveWhatsAppAllowed = false;
    try { Assert(!PresentationHost.MayArmLogin("not-started", WsAccountPurpose.GroupMonitor, requestId), "Offline QA accepted a login."); }
    finally { S5QaRuntime.LiveWhatsAppAllowed = true; }
});

Check("dedicated login hands off once after stable readiness on the same document", () =>
{
    var handoff = new WsDedicatedLoginHandoff(7);
    Assert(!handoff.Observe(7, 3, true, 1000), "One sample must leave the QR surface under user control.");
    Assert(!handoff.Observe(7, 3, true, 1499), "Two samples inside 500 ms cannot hand off.");
    Assert(handoff.Observe(7, 3, true, 1500), "A stable, dated pair must hand off.");
    Assert(!handoff.Observe(7, 3, true, 2500), "A late tick triggered the same handoff twice.");
    Assert(!handoff.Observe(7, 4, false, 3500) && !handoff.Observe(7, 4, true, 4500)
        && !handoff.Observe(7, 4, true, 5100), "Another navigation rearmed a consumed user request.");
});

Check("QR, reconnect and unavailable surfaces clear previously sampled readiness", () =>
{
    var handoff = new WsDedicatedLoginHandoff(8);
    Assert(!handoff.Observe(8, 4, true, 1000), "The first ready observation should only start sampling.");
    Assert(!handoff.Observe(8, 4, false, 1600), "An ineligible surface cannot finish a pending handoff.");
    Assert(!handoff.Observe(8, 4, true, 2200), "Pre-disconnect readiness incorrectly counted after recovery.");
    Assert(handoff.Observe(8, 4, true, 2700), "Fresh stable observations after recovery should suffice.");
});

Check("a rebuilt collector cannot inherit an earlier document or session's readiness", () =>
{
    var handoff = new WsDedicatedLoginHandoff(9);
    Assert(!handoff.Observe(9, 6, true, 1000), "First document already eligible.");
    Assert(!handoff.Observe(9, 7, true, 1700), "A reload inherited its predecessor's first sample.");
    Assert(!handoff.Observe(10, 7, true, 2300), "A superseding session used the old armed request.");
    Assert(!handoff.Observe(9, 6, false, 2400), "A stale document completed a new handoff.");
    Assert(handoff.Observe(9, 7, true, 2450), "An old QR callback cleared a valid newer document sample.");
    var replacement = new WsDedicatedLoginHandoff(10);
    Assert(!replacement.Observe(9, 7, true, 2500), "A stale session armed a new handoff.");
    Assert(!replacement.Observe(10, 7, true, 3100), "New session inherited ready state on the same document epoch.");
    Assert(replacement.Observe(10, 7, true, 3600), "Replacement can hand off using its own samples.");
});

(PresentationHost Host, Session Session) PresentDedicatedLogin()
{
    var host = new PresentationHost();
    var core = new CoreWebView2 { Source = "https://web.whatsapp.com/", ScriptResult = Task.FromResult("true") };
    var session = new Session("group", 3, new WebView2 { CoreWebView2 = null },
        new WebView2 { CoreWebView2 = core }, WsAccountPurpose.GroupMonitor) { CollectorState = "login-visible" };
    App.WsService.Stored.Add(session);
    App.WsService.Select(session.AccountId, session.Purpose);
    host.Purpose(session.AccountId, session.Purpose);
    host.Collector(session.AccountId);
    Assert(host.Accept(Envelope(session.AccountId, 1, "group-monitor", route:"ws-group-workbench")), "The explicit login must be presented.");
    return (host, session);
}

Check("only an explicitly armed dedicated login parks its current view before starting collection and issuing a receipt", () =>
{
    var (host, session) = PresentDedicatedLogin();
    var collector = session.CollectorView!;
    host.LoginHeartbeat(session).GetAwaiter().GetResult();
    Assert(collector.CoreWebView2!.Scripts.Count == 0 && host.HandoffStarts == 0, "An ordinary manual QR view was taken over.");
    var intent = host.ArmLogin(session);
    host.LoginHeartbeat(session).GetAwaiter().GetResult();
    Assert(collector.IsHitTestVisible && host.HandoffStarts == 0 && host.HandoffReceipt is null, "One sample prematurely closed login.");
    Thread.Sleep(550);
    host.LoginHeartbeat(session).GetAwaiter().GetResult();
    Assert(host.HandoffStarts == 1 && session.CollectorState == "running" && !collector.IsHitTestVisible
        && ReferenceEquals(collector.Parent, host.CollectorHost), "Collection started without moving the collector back to its own host.");
    var receipt = host.HandoffReceipt;
    Assert(receipt is not null && receipt.Value.GetProperty("dedicatedLoginRequestId").GetString() == intent
        && receipt.Value.GetProperty("accountId").GetString() == session.AccountId && receipt.Value.GetProperty("dedicatedLoginCompleted").GetBoolean(),
        "Completion must identify only the successful scoped request.");
    host.LoginHeartbeat(session).GetAwaiter().GetResult();
    Assert(host.HandoffStarts == 1, "Consumed intent started the collector twice.");
});

Check("leaving an owner-controlled dedicated view preserves pause and never re-arms login", () =>
{
    foreach (var initial in new[] { "login-visible", "paused" })
    {
        var (host, session) = PresentDedicatedLogin();
        session.CollectorState = initial;
        host.Accept(Envelope(session.AccountId, 2, "members", route:"ws-group-workbench"));
        host.Accept(Envelope(session.AccountId, 3, "group-monitor", route:"ws-group-workbench"));
        host.LoginHeartbeat(session).GetAwaiter().GetResult();
        Assert(session.CollectorState == "paused" && !session.CollectorView!.IsHitTestVisible && host.HandoffStarts == 0
            && !PresentationHost.MayArmLogin(session.CollectorState, session.Purpose, Guid.NewGuid().ToString("N")),
            "Leaving a manual view or an explicitly paused session must require an explicit resume.");
    }
});

Check("an outstanding dedicated login check cannot hand off after a route change", () =>
{
    var (host, session) = PresentDedicatedLogin();
    var collector = session.CollectorView!;
    host.ArmLogin(session);
    host.LoginHeartbeat(session).GetAwaiter().GetResult();
    var pending = new TaskCompletionSource<string>(TaskCreationOptions.RunContinuationsAsynchronously);
    collector.CoreWebView2!.ScriptResult = pending.Task;
    var tick = host.LoginHeartbeat(session);
    Assert(!tick.IsCompleted, "Expected a real pending WebView script result.");
    host.Accept(Envelope(session.AccountId, 2, "accounts", route:"ws-group-workbench"));
    Thread.Sleep(550);
    pending.SetResult("true");
    tick.GetAwaiter().GetResult();
    Assert(host.HandoffStarts == 0 && host.HandoffReceipt is null && session.CollectorState == "not-started",
        "An interrupted sign-in must be stopped and available for a fresh login when the user returns.");
    host.Accept(Envelope(session.AccountId, 3, "group-monitor", route:"ws-group-workbench"));
    host.LoginHeartbeat(session).GetAwaiter().GetResult();
    Assert(host.HandoffStarts == 0 && host.HandoffReceipt is null && !collector.IsHitTestVisible,
        "Returning to the page must not revive the old login or expose its collector.");
#if S5_QA_ISOLATED
    Assert(PresentationHost.MayArmLogin(session.CollectorState, session.Purpose, Guid.NewGuid().ToString("N")),
        "An explicit new sign-in on the same account should arm independently.");
#endif
});

var failed = cases.Count(row => !(bool)row.GetType().GetProperty("passed")!.GetValue(row)!);
Console.WriteLine(JsonSerializer.Serialize(new { suite = "actual native presentation methods", passed = cases.Count - failed, failed, cases }));
return failed == 0 ? 0 : 1;

partial class PresentationHost
{
    public int VisibleCaptureStops { get; private set; }
    private Task StopVisibleIncrementalCaptureAsync(string reason)
    {
        VisibleCaptureStops++;
        return Task.CompletedTask;
    }
#if S5_QA_ISOLATED
    private readonly WsDedicatedRelinkGuard _dedicatedRelink = new(_ => throw new InvalidOperationException("Presentation may not write slot markers."));
#endif
    public static bool MayArmLogin(string state, string purpose, string requestId) => CanArmDedicatedLogin(state, purpose, requestId);
    private WebView2? _webView;
    private bool _resetShellOnRetry, _initialized;
    private ulong? _workbenchNavigationId;
    private long _shellDocumentGeneration;
    private WebView2? _wsView;
    private string _wsViewAccountId = "", _currentRoute = "home", _wsPresentationAccountId = "", _wsBoundsDocumentId = "";
    private long _wsGeneration, _routeGeneration, _lastWsBoundsSequence, _wsBoundsShellGeneration = -1;
    private bool _wsChatPageActive, _wsGroupMonitorPageActive, _wsGroupDirectoryPageActive, _wsOverlayGeometryApplied, _hostWindowRenderable = true;
    private readonly Dictionary<string, string> _wsAccountPurposes = new() { ["a"] = WsAccountPurpose.Ordinary, ["b"] = WsAccountPurpose.Ordinary };
    private readonly Dictionary<string, Session> _wsCollectorLoginRequests = [];
    private readonly Dictionary<WebView2, long> _wsCollectorEpoch = [];
    private readonly Dictionary<WebView2, WsCaptureProducer> _wsCaptureProducers = [];
    private readonly HashSet<WebView2> _wsCollectorStarted = [];
    private object? _pendingGroupCollectorOpen;
    public void PendingGroupInput(bool pending) => _pendingGroupCollectorOpen = pending ? new object() : null;
    public static bool ValidVerification(JsonElement payload, string? account) => IsValidGroupVerificationRequest(payload, account);
    private sealed record WsGroupFilterScope(string Token, long RouteGeneration, long ShellGeneration, bool VerifyGroupIdentities = false,
        string? AutomaticGeneration = null);
    private sealed record WsCaptureProducer(string SessionId, long Generation, long Epoch)
    {
        public string ReadVisitStatus { get; set; } = "正在检查会话列表";
        public WsGroupFilterScope? GroupFilterScope { get; set; }
    }
    private double _lastWsOverlayX, _lastWsOverlayY, _lastWsOverlayWidth, _lastWsOverlayHeight;
    private readonly SendGuard _wsSendGuard = new();
    private readonly Canvas WsOverlayLayer = new() { Opacity = 0, Visibility = Visibility.Collapsed, IsHitTestVisible = false };
    private readonly Border WsOverlayBorder = new();
    private readonly Grid WsOverlayHost = new();
    private readonly Grid WsCollectorHost = new() { Opacity = 0, IsHitTestVisible = false };
    private readonly Grid WebViewHost = new() { ActualWidth = 1440, ActualHeight = 900 };
    private readonly Grid HostActions = new() { Visibility = Visibility.Collapsed };
    private readonly InfoBar HostStatus = new();
    private readonly TaskCompletionSource<string> _readyProbe = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource<string> _restoredRoute = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly CoreWebView2 _shellCore;
    public PresentationHost() => _shellCore = new() { ScriptResult = _readyProbe.Task };
    public bool ShellNeedsReset => _resetShellOnRetry;
    public bool ShellInitialized => _initialized;
    public ulong? ShellNavigationId => _workbenchNavigationId;
    public long ShellGeneration => _shellDocumentGeneration;
    public (string Stage, string? Kind) ShellFailure { get; private set; }
    public object? DetachedCore { get; private set; }
    public WebView2 MountShell()
    {
        _webView = new WebView2();
        WebViewHost.Children.Add(_webView);
        _initialized = true;
        _workbenchNavigationId = 42;
        _shellDocumentGeneration++;
        return _webView;
    }
    public void FailShell(string kind) => OnLegacyProcessFailed(_webView?.CoreWebView2, new(kind));
    public Task<string> RestoredRoute => _restoredRoute.Task;
    public void BeginShellNavigation() => OnLegacyNavigationStarting(_shellCore, new(_shellCore.Source, 43));
    public void CompleteShellNavigation() => OnLegacyNavigationCompleted(_shellCore, new(43, true, ""));
    public void FinishShellReadiness() => _readyProbe.SetResult("true");
    private static Task<string> ExecuteScriptBoundedAsync(CoreWebView2 core, string script, TimeSpan timeout, CancellationToken token)
    {
        core.Scripts.Add(script);
        return core.ScriptResult ?? Task.FromResult("null");
    }
    private void RecordHostStartup(HostStartupStatus status) { }
    private Task NavigateRouteAsync(string route) { _restoredRoute.SetResult(route); return Task.CompletedTask; }
    public void ResetShell() => ResetLegacyWebView();
    private void ReportHostStartupFailure(string stage, Exception? error = null, string? webErrorStatus = null)
        => ShellFailure = (stage, webErrorStatus);
    private void DetachLegacyHandlers(object core) => DetachedCore = core;
    public Canvas Layer => WsOverlayLayer;
    public Border Geometry => WsOverlayBorder;
    public Grid OverlayHost => WsOverlayHost;
    public Grid CollectorHost => WsCollectorHost;
    public void Sync() => SyncPooledWsPresentation();
    private readonly FixtureTiles _collectorTiles = new();
    private bool _collectorBoardPage;
    private void SetCollectorBoardPage(bool active, string account) => _collectorBoardPage = active;
    private void ApplyCollectorBoardBounds(JsonElement payload) { }
    public void Hide() => HideWsOverlay();
    public void Bounds(JsonElement payload) => ApplyWsBounds(payload);
    public void Collector(string account)
    {
        if (string.IsNullOrEmpty(account)) _wsCollectorLoginRequests.Clear();
        else if (App.WsService.TryGetSession(account, out var session) && session is not null)
            _wsCollectorLoginRequests[session.Purpose] = session;
        SyncPooledWsPresentation();
    }
    public void Renderable(bool renderable) => _hostWindowRenderable = renderable;
    public void Purpose(string account, string purpose) => _wsAccountPurposes[account] = purpose;
    public void ConfirmCollectorAdapter(Session session) => _wsCollectorStarted.Add(session.CollectorView!);
    private DedicatedLoginIntent? _dedicatedLoginIntent;
    public int HandoffStarts { get; private set; }
    public JsonElement? HandoffReceipt { get; private set; }
    public string ArmLogin(Session session)
    {
        var request = App.WsService.OpenRequest = new(session.Purpose, session.AccountId, 1);
        var id = Guid.NewGuid().ToString("N");
        _dedicatedLoginIntent = new(new(request, _routeGeneration, _shellDocumentGeneration), id, new(session.Generation));
        return id;
    }
    public Task LoginHeartbeat(Session session) =>
        TryCompleteDedicatedLoginAsync(session, session.CollectorView!, _wsCollectorEpoch.GetValueOrDefault(session.CollectorView!), "available", CancellationToken.None);
    private void RequestWsOverlayResize() { }
    private static void PublishCollectorState(Session session, string state) => session.CollectorState = state;
    private void PublishWsStatus(JsonElement status) => HandoffReceipt = status;
    private Task StartWsCollectorAsync(Session session, CancellationToken cancellationToken)
    {
        if (_wsCollectorLoginRequests.ContainsKey(session.Purpose) || session.CollectorView!.IsHitTestVisible || session.CollectorState != "awaiting-login")
            throw new InvalidOperationException("Start was called before the QR surface was retired.");
        HandoffStarts++;
        session.CollectorState = "running";
        ConfirmCollectorAdapter(session);
        return Task.CompletedTask;
    }
    public bool DiscoveryReady(Session session) => session.CollectorView is { } collector
        && _wsCaptureProducers.TryGetValue(collector, out var producer) && IsGroupDiscoveryReady(session, collector, producer);
    public bool OwnsFilter(Session session) => session.CollectorView is { } collector
        && _wsCaptureProducers.TryGetValue(collector, out var producer) && producer.GroupFilterScope is { } filter
        && OwnsGroupFilterScope(session, collector, producer, filter);
    public WsGroupFilterPollResult PollFilter(Session session)
    {
        var collector = session.CollectorView!;
        var producer = _wsCaptureProducers[collector];
        return ExecuteCollectorGroupFilterAsync(session, collector, producer, producer.GroupFilterScope!, CancellationToken.None).GetAwaiter().GetResult();
    }
    public static JsonElement? ProjectAdaptiveDiscovery(JsonElement discovery, bool allowRowStructure = false, bool allowManualVerification = false)
        => ProjectGroupDiscovery(discovery, allowRowStructure, allowManualVerification);
    public static JsonElement[] ProjectAdaptiveRows(JsonElement result, string coverage, bool allowOpenedMessageQuorum = false)
        => ProjectGroupDiscoveryRows(result, coverage, allowOpenedMessageQuorum);
    public static JsonElement? ProjectOpenedReply(JsonElement result) => ProjectOpenedGroupDiscovery(result);
    public string StartFilter(Session session, string token, bool verifyGroupIdentities = false, string? automaticGeneration = null)
    {
        var collector = session.CollectorView!;
        var producer = new WsCaptureProducer($"producer-{session.AccountId}", session.Generation, 1)
        {
            GroupFilterScope = new(token, _routeGeneration, _shellDocumentGeneration, verifyGroupIdentities, automaticGeneration),
        };
        _wsCollectorEpoch[collector] = producer.Epoch;
        _wsCaptureProducers[collector] = producer;
        return producer.SessionId;
    }
    public bool Accept(JsonElement payload)
    {
        var accepted = ApplyTrustedWsRouteVisibility(payload);
        if (accepted) ApplyWsBounds(payload);
        return accepted;
    }
}
