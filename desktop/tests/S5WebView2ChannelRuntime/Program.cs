using System.Text;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Zhike.Desktop.Services;

internal static class Program
{
    [STAThread]
    private static int Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using var fixture = new ChannelFixture();
        Application.Run(fixture);
        return fixture.Passed ? 0 : 1;
    }
}

internal sealed class ChannelFixture : Form
{
    private const string Repository = "https://github.com/vincent12233/zhike-4.2-ws-workbench";
    private const string Session = "https://github.com/session";
    private const string Verification = "https://github.com/sessions/two-factor?fixture=verification";
    private const string Landing = "https://github.com/dashboard?fixture=landing";
    private const string UnknownAuthentication = "https://github.com/fixture-auth-continuation?fixture=opaque";
    private const string ForeignAuthenticationHost = "auth-fixture.invalid";
    private const string ForeignAuthentication = "https://" + ForeignAuthenticationHost + "/return";
    private const string Asset = Repository + "/releases/download/s5-qa-channel-fixture/fixture.exe";
    private const string BlockedAsset = Repository + "/releases/download/s5-qa-channel-fixture/forbidden.exe";
    private const string Redirect = "https://release-assets.githubusercontent.com/github-production-release-asset/fixture?fixture=opaque";
    private const string BlockedRedirectHost = "redirect.invalid";
    private const string BlockedRedirect = "https://" + BlockedRedirectHost + "/fixture?fixture=opaque";
    private const string Manifest = """{"schemaVersion":1,"channel":"s5-qa","sequence":1}""";
    private const string Payload = "Synthetic updater bytes, never executable.";
    private static readonly TimeSpan Deadline = TimeSpan.FromSeconds(8);

    private readonly WebView2 _view = new() { Dock = DockStyle.Fill };
    private readonly string _workspace = Path.Combine(Path.GetTempPath(), "zhike-s5-webview2-fixture-" + Guid.NewGuid().ToString("N"));
    private readonly TaskCompletionSource<bool> _authorizedDownload = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource<bool> _foreignRedirect = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly S5QaUpdateNavigation _channelNavigation = new();
    private readonly TaskCompletionSource<AuthenticationRedirect> _foreignAuthentication = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private S5QaUpdateDownloadGate? _gate;
    private event Action<ChannelCompletion>? ChannelCompleted;
    private SessionCancellation _cancelSession;
    private AuthPathScenario _authPathScenario;
    private AuthenticationRedirect? _authPathRedirect;
    private AuthenticationRedirect? _recheckRedirect;
    private ulong? _canceledSessionId;
    private ulong? _refusedAttachmentNavigationId;
    private ChannelCompletion? _lastChannelCompletion;
    private bool _signedIn;
    private bool _redirectAuthenticationOutside;
    private int _sessionPosts;
    private int _verificationPosts;
    private int _landingRequests;
    private int _channelRechecks;
    private int _authPathRechecks;
    private int _manifestRequests;
    private int _allowedSignIns;
    private int _attachmentRequests;
    private int _downloadStarts;
    private int _foreignAuthenticationInterceptions;
    private int _foreignAttachmentInterceptions;
    private int _foreignDocumentsLoaded;
    private int _refusedAuthPathDocumentsLoaded;
    private int _unexpectedRequests;
    private string _stage = "webview-bootstrap";

    private enum SessionCancellation { None, Current, Superseded }
    private enum AuthPathScenario { None, SignedIn, SignedOut, RedirectToLogin }
    private readonly record struct AuthenticationRedirect(ulong Id, S5QaUpdateNavigationAction Action, bool Canceled);
    private sealed record ClickPoint(double X, double Y);
    private readonly record struct ChannelCompletion(ulong Id, string? Source, bool Success, CoreWebView2WebErrorStatus Error,
        int HttpStatus, S5QaUpdateNavigationResult Result)
    {
        internal bool Canceled => !Success && Error == CoreWebView2WebErrorStatus.OperationCanceled;
    }

    internal bool Passed { get; private set; }

    internal ChannelFixture()
    {
        Text = "S5 WebView2 测试";
        ShowInTaskbar = false;
        Width = 720;
        Height = 500;
        Controls.Add(_view);
        Shown += RunAsync;
    }

    private async void RunAsync(object? sender, EventArgs args)
    {
        try
        {
            Directory.CreateDirectory(_workspace);
            var options = new CoreWebView2EnvironmentOptions("--disable-background-networking --disable-component-update");
            var environment = await CoreWebView2Environment.CreateAsync(userDataFolder: Path.Combine(_workspace, "browser"), options: options).WaitAsync(Deadline);
            await _view.EnsureCoreWebView2Async(environment).WaitAsync(Deadline);
            var core = _view.CoreWebView2;
            core.Settings.AreHostObjectsAllowed = false;
            core.Settings.IsWebMessageEnabled = false;
            core.Settings.IsPasswordAutosaveEnabled = false;
            core.Settings.IsGeneralAutofillEnabled = false;
            core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All, CoreWebView2WebResourceRequestSourceKinds.All);
            core.WebResourceRequested += (_, eventArgs) => Respond(environment, eventArgs);
            core.NewWindowRequested += (_, eventArgs) => eventArgs.Handled = true;
            core.ContentLoading += (_, eventArgs) =>
            {
                var refusedNavigation = eventArgs.NavigationId == _refusedAttachmentNavigationId
                    || (_foreignAuthentication.Task.IsCompletedSuccessfully && eventArgs.NavigationId == _foreignAuthentication.Task.Result.Id);
                if (!eventArgs.IsErrorPage && (refusedNavigation || HttpHost(core.Source) is ForeignAuthenticationHost or BlockedRedirectHost))
                    _foreignDocumentsLoaded += 1;
                if (!eventArgs.IsErrorPage && (eventArgs.NavigationId == _authPathRedirect?.Id || eventArgs.NavigationId == _recheckRedirect?.Id))
                    _refusedAuthPathDocumentsLoaded += 1;
            };
            core.NavigationStarting += (_, eventArgs) =>
            {
                if (_gate is { } gate)
                {
                    eventArgs.Cancel = !gate.AcceptNavigation(eventArgs.Uri, eventArgs.NavigationId, eventArgs.IsRedirected);
                    if (eventArgs.Cancel && eventArgs.IsRedirected && eventArgs.Uri == BlockedRedirect)
                    {
                        _refusedAttachmentNavigationId = eventArgs.NavigationId;
                        _stage = "foreign-redirect-completion";
                    }
                    return;
                }
                var action = _channelNavigation.Start(eventArgs.Uri, eventArgs.NavigationId, eventArgs.IsRedirected, eventArgs.IsUserInitiated);
                eventArgs.Cancel = action != S5QaUpdateNavigationAction.Allow;
                if (!eventArgs.Cancel && eventArgs.Uri == S5GitHubChannelSource.SignInUri.AbsoluteUri) _allowedSignIns += 1;
                if (!eventArgs.Cancel && eventArgs.Uri == Session && !eventArgs.IsRedirected && _cancelSession != SessionCancellation.None)
                {
                    // WebView2 reports OperationCanceled for navigation canceled in this event.
                    // There is no competing HTTP response to complete the canceled request.
                    _canceledSessionId = eventArgs.NavigationId;
                    var superseded = _cancelSession == SessionCancellation.Superseded;
                    _stage = superseded ? "github-authentication-stale-completion" : "github-authentication-active-cancel-completion";
                    if (superseded) _channelNavigation.BeginSignIn();
                    eventArgs.Cancel = true;
                }
                if (eventArgs.IsRedirected && eventArgs.Uri == ForeignAuthentication)
                {
                    _stage = "github-authentication-foreign-redirect-completion";
                    _foreignAuthentication.TrySetResult(new(eventArgs.NavigationId, action, eventArgs.Cancel));
                }
                if (eventArgs.IsRedirected && eventArgs.Uri == UnknownAuthentication)
                    _authPathRedirect = new(eventArgs.NavigationId, action, eventArgs.Cancel);
                if (_channelNavigation.IsAuthPathRecheck && eventArgs.IsRedirected && eventArgs.Uri == S5GitHubChannelSource.SignInUri.AbsoluteUri)
                    _recheckRedirect = new(eventArgs.NavigationId, action, eventArgs.Cancel);
                if (action == S5QaUpdateNavigationAction.BlockAuthPathRecheck)
                {
                    var id = eventArgs.NavigationId;
                    BeginInvoke(() =>
                    {
                        if (!_channelNavigation.ConsumeAuthPathRecheck(id)) return;
                        _authPathRechecks += 1;
                        BeginChannel(core, afterAuthPath: true);
                    });
                }
            };
            core.NavigationCompleted += (_, eventArgs) =>
            {
                if (_gate is not null)
                {
                    if (eventArgs.NavigationId == _refusedAttachmentNavigationId) _foreignRedirect.TrySetResult(true);
                    return;
                }
                var canceled = eventArgs.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled;
                var result = _channelNavigation.Complete(core.Source, eventArgs.NavigationId, eventArgs.IsSuccess, canceled, eventArgs.HttpStatusCode);
                var completion = new ChannelCompletion(eventArgs.NavigationId, core.Source, eventArgs.IsSuccess, eventArgs.WebErrorStatus, eventArgs.HttpStatusCode, result);
                _lastChannelCompletion = completion;
                ChannelCompleted?.Invoke(completion);
                if (result == S5QaUpdateNavigationResult.RecheckChannel)
                {
                    _channelRechecks += 1;
                    BeginChannel(core);
                }
            };
            core.DownloadStarting += (_, eventArgs) =>
            {
                _downloadStarts += 1;
                eventArgs.Handled = true;
                eventArgs.Cancel = _gate?.AcceptDownload(eventArgs.DownloadOperation.Uri) != true;
                if (eventArgs.Cancel) return;
                eventArgs.ResultFilePath = Path.Combine(_workspace, "verified-fixture.bin");
                var operation = eventArgs.DownloadOperation;
                void Observe()
                {
                    if (operation.State == CoreWebView2DownloadState.Completed) _authorizedDownload.TrySetResult(true);
                    else if (operation.State == CoreWebView2DownloadState.Interrupted) _authorizedDownload.TrySetResult(false);
                }
                operation.StateChanged += (_, _) => Observe();
                Observe();
            };

            _stage = "anonymous-404";
            await ObserveChannelAsync(result => S5GitHubChannelSource.IsManifestUri(result.Source)
                && result.Result == S5QaUpdateNavigationResult.ChannelAccess, () => BeginChannel(core));
            Require(await ReadAsync(core) == new S5GitHubChannelPage(S5GitHubChannelPageState.SignInRequired));

            await ExerciseAuthenticationAsync(core);
            await ExerciseAuthPathRecoveryAsync(core, AuthPathScenario.SignedIn);
            await ExerciseAuthPathRecoveryAsync(core, AuthPathScenario.SignedOut);
            await ExerciseAuthPathRecoveryAsync(core, AuthPathScenario.RedirectToLogin);

            _stage = "attachment-redirect-and-download";
            _gate = new S5QaUpdateDownloadGate(new Uri(Asset));
            core.Navigate(Asset);
            Require(await _authorizedDownload.Task.WaitAsync(Deadline));
            Require(await File.ReadAllTextAsync(Path.Combine(_workspace, "verified-fixture.bin")) == Payload);
            Require(_attachmentRequests == 1 && _downloadStarts == 1);

            _stage = "foreign-redirect-refused";
            _gate = new S5QaUpdateDownloadGate(new Uri(BlockedAsset));
            core.Navigate(BlockedAsset);
            Require(await _foreignRedirect.Task.WaitAsync(Deadline));
            _stage = "foreign-redirect-effects";
            Require(_attachmentRequests == 1 && _downloadStarts == 1 && _foreignDocumentsLoaded == 0 && _unexpectedRequests == 0);
            Passed = true;
            Console.WriteLine(JsonSerializer.Serialize(new { passed = true, realWebView2 = true, githubFixture = true,
                signedInManifest = true, authenticationPost = true, verificationPost = true, queryLandingRechecked = true,
                activeCancellationObserved = true, staleCompletionIgnored = true, foreignAuthenticationRefused = true,
                sameOriginAuthRedirectRechecked = true, signedOutAuthRecheckStopped = true, authRecheckLoginRedirectRefused = true,
                attachmentRedirect = true, foreignRedirectRefused = true,
                foreignAuthenticationInterceptions = _foreignAuthenticationInterceptions,
                foreignAttachmentInterceptions = _foreignAttachmentInterceptions }));
        }
        catch (Exception exception)
        {
            var refused = _foreignAuthentication.Task.IsCompletedSuccessfully ? _foreignAuthentication.Task.Result : (AuthenticationRedirect?)null;
            Console.WriteLine(JsonSerializer.Serialize(new { passed = false, stage = _stage, error = exception.GetType().Name,
                sessionPosts = _sessionPosts, verificationPosts = _verificationPosts, landingRequests = _landingRequests, channelRechecks = _channelRechecks,
                authPathRechecks = _authPathRechecks, manifestRequests = _manifestRequests, allowedSignIns = _allowedSignIns,
                refusedAuthPathDocumentsLoaded = _refusedAuthPathDocumentsLoaded,
                authPathNavigationAction = _authPathRedirect?.Action.ToString(), authPathNavigationCanceled = _authPathRedirect?.Canceled,
                foreignAuthenticationInterceptions = _foreignAuthenticationInterceptions, foreignAttachmentInterceptions = _foreignAttachmentInterceptions,
                foreignDocumentsLoaded = _foreignDocumentsLoaded, unexpectedRequests = _unexpectedRequests,
                foreignNavigationAction = refused?.Action.ToString(), foreignNavigationCanceled = refused?.Canceled,
                lastNavigationResult = _lastChannelCompletion?.Result.ToString(), lastWebError = _lastChannelCompletion?.Error.ToString(),
                lastHttpStatus = _lastChannelCompletion?.HttpStatus }));
        }
        finally { Close(); }
    }

    private async Task ExerciseAuthenticationAsync(CoreWebView2 core)
    {
        _stage = "github-authentication-active-cancel-open";
        await OpenSignInAsync(core);
        await CancelAuthenticationAsync(core, SessionCancellation.Current);
        Require(_sessionPosts == 0 && _channelRechecks == 0);

        _stage = "github-authentication-stale-open";
        await OpenSignInAsync(core);
        await CancelAuthenticationAsync(core, SessionCancellation.Superseded);
        _stage = "github-authentication-stale-reopen";
        await ObserveChannelAsync(IsSignInCompletion, () => core.Navigate(S5GitHubChannelSource.SignInUri.AbsoluteUri));
        Require(_sessionPosts == 0 && _channelRechecks == 0);

        _stage = "github-authentication-foreign-redirect-open";
        await OpenSignInAsync(core);
        _stage = "github-authentication-foreign-redirect-submit";
        _redirectAuthenticationOutside = true;
        var blocked = await ObserveChannelAsync(result => _foreignAuthentication.Task.IsCompletedSuccessfully && result.Id == _foreignAuthentication.Task.Result.Id,
            () => SubmitForm(core));
        var redirect = await _foreignAuthentication.Task;
        _stage = "github-authentication-foreign-redirect-decision";
        Require(redirect.Action == S5QaUpdateNavigationAction.BlockAuthOrigin);
        _stage = "github-authentication-foreign-redirect-cancel-flag";
        Require(redirect.Canceled);
        _stage = "github-authentication-foreign-redirect-result";
        Require(blocked.Id == redirect.Id && blocked.Result == S5QaUpdateNavigationResult.Ignore);
        _stage = "github-authentication-foreign-redirect-no-recheck";
        Require(_channelRechecks == 0 && !_channelNavigation.OwnsManifest(blocked.Id));
        _stage = "github-authentication-foreign-redirect-document";
        Require(_foreignDocumentsLoaded == 0);
        _stage = "github-authentication-foreign-redirect-requests";
        Require(_unexpectedRequests == 0);
        _redirectAuthenticationOutside = false;

        _stage = "github-authentication-session-post";
        await OpenSignInAsync(core);
        await ObserveChannelAsync(result => result.Source == Verification && result.Result == S5QaUpdateNavigationResult.AuthPage, () => SubmitForm(core));

        _stage = "github-authentication-verification-and-channel-return";
        var manifest = await ObserveChannelAsync(IsManifestCompletion, () => SubmitForm(core));
        Require(_channelNavigation.OwnsManifest(manifest.Id));
        Require(_sessionPosts == 2 && _verificationPosts == 1 && _landingRequests == 1 && _channelRechecks == 1);
        Require(await ReadAsync(core) == new S5GitHubChannelPage(S5GitHubChannelPageState.Manifest, Manifest));
    }

    private async Task CancelAuthenticationAsync(CoreWebView2 core, SessionCancellation cancellation)
    {
        var superseded = cancellation == SessionCancellation.Superseded;
        _stage = superseded ? "github-authentication-stale-submit" : "github-authentication-active-cancel-submit";
        _cancelSession = cancellation;
        _canceledSessionId = null;
        try
        {
            var canceled = await ObserveChannelAsync(result => result.Id == _canceledSessionId, () => SubmitForm(core));
            Require(canceled.Canceled && canceled.Result == (superseded ? S5QaUpdateNavigationResult.Ignore : S5QaUpdateNavigationResult.AuthCanceled));
        }
        finally
        {
            _cancelSession = SessionCancellation.None;
            _canceledSessionId = null;
        }
    }

    private async Task ExerciseAuthPathRecoveryAsync(CoreWebView2 core, AuthPathScenario scenario)
    {
        var stage = scenario switch
        {
            AuthPathScenario.SignedIn => "github-auth-path-signed-in",
            AuthPathScenario.SignedOut => "github-auth-path-signed-out",
            _ => "github-auth-path-login-redirect",
        };
        _stage = stage + "-open";
        _authPathScenario = scenario;
        _authPathRedirect = null;
        _recheckRedirect = null;
        _signedIn = false;
        var priorPosts = _sessionPosts;
        var priorManifestRequests = _manifestRequests;
        var priorAllowedSignIns = _allowedSignIns;
        var priorRechecks = _authPathRechecks;
        await OpenSignInAsync(core);
        _stage = stage + "-submit";
        var completion = await ObserveChannelAsync(result => _channelNavigation.IsAuthPathRecheck && (scenario switch
        {
            AuthPathScenario.SignedIn => IsManifestCompletion(result),
            AuthPathScenario.SignedOut => result.Result == S5QaUpdateNavigationResult.ChannelAccess && result.HttpStatus == 404,
            _ => _recheckRedirect?.Id == result.Id && result.Result == S5QaUpdateNavigationResult.Ignore,
        }), () => ClickSignInAsync(core));
        _stage = stage + "-proof";
        Require(_authPathRedirect is { Action: S5QaUpdateNavigationAction.BlockAuthPathRecheck, Canceled: true } authRedirect
            && authRedirect.Id != completion.Id && !_channelNavigation.ConsumeAuthPathRecheck(authRedirect.Id));
        Require(_sessionPosts == priorPosts + 1 && _manifestRequests == priorManifestRequests + 1
            && _allowedSignIns == priorAllowedSignIns + 1 && _authPathRechecks == priorRechecks + 1 && _refusedAuthPathDocumentsLoaded == 0);
        Require(_channelNavigation.OwnsManifest(completion.Id) == (scenario == AuthPathScenario.SignedIn));
        if (scenario == AuthPathScenario.RedirectToLogin)
            Require(_recheckRedirect is { Action: S5QaUpdateNavigationAction.BlockChannel, Canceled: true });
        else
        {
            Require(S5GitHubChannelSource.IsManifestUri(completion.Source));
            Require(await ReadAsync(core) == (scenario == AuthPathScenario.SignedIn
                ? new S5GitHubChannelPage(S5GitHubChannelPageState.Manifest, Manifest)
                : new S5GitHubChannelPage(S5GitHubChannelPageState.SignInRequired)));
        }
        _authPathScenario = AuthPathScenario.None;
    }

    private Task<ChannelCompletion> OpenSignInAsync(CoreWebView2 core)
        => ObserveChannelAsync(IsSignInCompletion, () =>
        {
            _channelNavigation.BeginSignIn();
            core.Navigate(S5GitHubChannelSource.SignInUri.AbsoluteUri);
        });

    private static bool IsSignInCompletion(ChannelCompletion completion)
        => completion.Source == S5GitHubChannelSource.SignInUri.AbsoluteUri && completion.Result == S5QaUpdateNavigationResult.AuthPage;

    private void BeginChannel(CoreWebView2 core, bool afterAuthPath = false)
    {
        _channelNavigation.BeginChannel(afterAuthPath);
        core.Navigate(S5GitHubChannelSource.ManifestUri.AbsoluteUri);
    }

    private static bool IsManifestCompletion(ChannelCompletion completion)
        => S5GitHubChannelSource.IsManifestUri(completion.Source) && completion.Result == S5QaUpdateNavigationResult.ReadManifest;

    private static void SubmitForm(CoreWebView2 core)
        => _ = core.ExecuteScriptAsync("document.getElementById('fixture-auth').requestSubmit()");

    private static async Task ClickSignInAsync(CoreWebView2 core)
    {
        // Actual browser input exercises user-initiated form navigation as well as its HTTP redirect.
        var point = JsonSerializer.Deserialize<ClickPoint>(await core.ExecuteScriptAsync("""
            (() => { const r = document.getElementById('fixture-submit').getBoundingClientRect();
              return { X:r.left + r.width / 2, Y:r.top + r.height / 2 }; })()
            """).WaitAsync(Deadline)) ?? throw new InvalidOperationException();
        foreach (var type in new[] { "mousePressed", "mouseReleased" })
            await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent",
                JsonSerializer.Serialize(new { type, x = point.X, y = point.Y, button = "left", clickCount = 1 })).WaitAsync(Deadline);
    }

    private Task<ChannelCompletion> ObserveChannelAsync(Func<ChannelCompletion, bool> matches, Action navigate)
        => ObserveChannelAsync(matches, () => { navigate(); return Task.CompletedTask; });

    private async Task<ChannelCompletion> ObserveChannelAsync(Func<ChannelCompletion, bool> matches, Func<Task> navigate)
    {
        var completion = new TaskCompletionSource<ChannelCompletion>(TaskCreationOptions.RunContinuationsAsynchronously);
        void Observe(ChannelCompletion value)
        {
            if (matches(value)) completion.TrySetResult(value);
        }
        ChannelCompleted += Observe;
        try { await navigate(); return await completion.Task.WaitAsync(Deadline); }
        finally { ChannelCompleted -= Observe; }
    }

    private static async Task<S5GitHubChannelPage> ReadAsync(CoreWebView2 core)
        => S5GitHubChannelSource.ReadPageResult(await core.ExecuteScriptAsync(S5GitHubChannelSource.BuildReadScript()).WaitAsync(Deadline));

    private void Respond(CoreWebView2Environment environment, CoreWebView2WebResourceRequestedEventArgs args)
    {
        void Reply(int status, string reason, string headers, string body = "")
        {
            var bytes = Encoding.UTF8.GetBytes(body);
            args.Response = environment.CreateWebResourceResponse(new MemoryStream(bytes), status, reason,
                headers + $"\r\nCache-Control: no-store\r\nContent-Length: {bytes.Length}");
        }
        var address = args.Request.Uri;
        if (address == S5GitHubChannelSource.ManifestUri.AbsoluteUri)
        {
            _manifestRequests += 1;
            if (_authPathScenario == AuthPathScenario.RedirectToLogin)
            {
                Reply(303, "See Other", "Location: " + S5GitHubChannelSource.SignInUri.AbsoluteUri);
                return;
            }
            var markup = _signedIn ? RenderManifest() : "<header><a href='/login'>Sign in</a></header>";
            Reply(_signedIn ? 200 : 404, _signedIn ? "OK" : "Not Found", "Content-Type: text/html; charset=utf-8", markup);
        }
        else if (address == S5GitHubChannelSource.SignInUri.AbsoluteUri)
        {
            // A canceled redirect can still produce a speculative resource request.
            if (_authPathScenario == AuthPathScenario.RedirectToLogin && _channelNavigation.IsAuthPathRecheck)
            {
                Reply(403, "Fixture only", "Content-Type: text/plain");
                return;
            }
            Reply(200, "OK", "Content-Type: text/html; charset=utf-8", "<form id='fixture-auth' method='post' action='/session'><input name='login'><input name='password' type='password'><button id='fixture-submit'>Sign in</button></form>");
        }
        else if (address == Session && args.Request.Method == "POST")
        {
            _sessionPosts += 1;
            if (_authPathScenario == AuthPathScenario.None)
                Reply(302, "Found", "Location: " + (_redirectAuthenticationOutside ? ForeignAuthentication : Verification));
            else
            {
                _signedIn = _authPathScenario == AuthPathScenario.SignedIn;
                Reply(303, "See Other", "Location: " + UnknownAuthentication);
            }
        }
        else if (address == Verification && args.Request.Method == "GET")
            Reply(200, "OK", "Content-Type: text/html; charset=utf-8", "<form id='fixture-auth' method='post' action='/sessions/two-factor?fixture=verification'><input name='code'></form>");
        else if (address == Verification && args.Request.Method == "POST")
        {
            _verificationPosts += 1;
            _signedIn = true;
            Reply(303, "See Other", "Location: " + Landing);
        }
        else if (address == Landing && args.Request.Method == "GET")
        {
            _landingRequests += 1;
            Reply(200, "OK", "Content-Type: text/html; charset=utf-8", "<title>Synthetic GitHub dashboard</title>");
        }
        else if (address == Asset) Reply(302, "Found", "Location: " + Redirect);
        else if (address == BlockedAsset) Reply(302, "Found", "Location: " + BlockedRedirect);
        else if (address == Redirect)
        {
            _attachmentRequests += 1;
            Reply(200, "OK", "Content-Type: application/octet-stream\r\nContent-Disposition: attachment; filename=fixture.bin", Payload);
        }
        // WebView2 may prepare a GET during NavigationStarting. Terminate any
        // such fixture-origin request locally without making a network request.
        else if (HttpHost(address) == ForeignAuthenticationHost)
        {
            Reply(403, "Fixture origin refused", "Content-Type: text/plain");
            _foreignAuthenticationInterceptions += 1;
        }
        else if (address == BlockedRedirect)
        {
            Reply(403, "Fixture asset redirect refused", "Content-Type: text/plain");
            _foreignAttachmentInterceptions += 1;
        }
        else if (address == UnknownAuthentication) Reply(403, "Fixture only", "Content-Type: text/plain");
        else
        {
            // An internal browser error page is not an HTTP request to the refused origin.
            if (HttpHost(address) is not null && address != "https://github.com/favicon.ico") _unexpectedRequests += 1;
            Reply(403, "Fixture only", "Content-Type: text/plain");
        }
    }

    private static string? HttpHost(string? address)
        => Uri.TryCreate(address, UriKind.Absolute, out var url) && (url.Scheme == Uri.UriSchemeHttps || url.Scheme == Uri.UriSchemeHttp)
            ? url.IdnHost : null;

    private static string RenderManifest()
    {
        var oid = new string('b', 40);
        var route = JsonSerializer.Serialize(new { payload = new Dictionary<string, object>
        {
            ["codeViewLayoutRoute"] = new { repo = new { ownerLogin = "vincent12233", name = "zhike-4.2-ws-workbench", @private = true },
                path = "channel.json", refInfo = new { name = "codex/s5-qa-updates", currentOid = oid } },
            ["codeViewBlobLayoutRoute"] = new { path = "channel.json", refInfo = new { name = "codex/s5-qa-updates", currentOid = oid, refType = "branch" },
                blob = new { displayName = "channel.json", large = false, truncated = false, viewable = true } },
            ["codeViewBlobLayoutRoute.StyledBlob"] = new { rawLines = new[] { Manifest } },
        } });
        return $"<react-app app-name='code-view' initial-path='{S5GitHubChannelSource.ManifestUri.AbsolutePath}'>"
            + $"<script type='application/json' data-target='react-app.embeddedData'>{route}</script></react-app>";
    }

    private static void Require(bool condition)
    {
        if (!condition) throw new InvalidOperationException("The native updater channel fixture assertion failed.");
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        if (!disposing) return;
        try { if (Directory.Exists(_workspace)) Directory.Delete(_workspace, recursive: true); }
        catch (IOException) { }
        catch (UnauthorizedAccessException) { }
    }
}
