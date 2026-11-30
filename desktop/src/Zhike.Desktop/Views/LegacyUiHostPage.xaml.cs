using Microsoft.UI.Dispatching;
using Microsoft.UI.Xaml.Input;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Microsoft.Web.WebView2.Core;
using Windows.ApplicationModel.DataTransfer;
using System.Diagnostics;
using System.Globalization;
using System.Net.Http;
using System.Text;
using System.Text.Json;
using System.Runtime.InteropServices.WindowsRuntime;
using System.Collections.Concurrent;
using Zhike.Desktop.Services;

namespace Zhike.Desktop.Views;

public sealed partial class LegacyUiHostPage : Page
{
    private static string ArchiveHostPath => Path.Combine(AppContext.BaseDirectory, "resources", "dedicated-directory", "inline-archive-service.mjs");
    private static readonly Uri WorkbenchUri = new("https://zhike.local/index.html?desktop=1");
    private const int MaxBridgeMessageChars = 50 * 1024 * 1024;
    private const int MaxBridgePayloadChars = 48 * 1024 * 1024;
    private readonly WebViewProfileService _profiles = new();
    private readonly WebViewProfileService _wsProfiles = new();
    private readonly WsAccountStore _wsAccountStore = new();
#if S5_QA_ISOLATED
    private readonly WsDedicatedRelinkGuard _dedicatedRelink = new(name => S5QaRuntime.MapDataPath(
        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Zhike6", name)));
#endif
    private readonly WsProfileInitializationService _wsProfileInitialization;
    private readonly LocalQueue _wsQueue = new();
    private readonly SemaphoreSlim _wsGate = new(1, 1);
    private readonly SemaphoreSlim _wsAccountMutationGate = new(1, 1);
    private readonly SemaphoreSlim _wsFlushGate = new(1, 1);
    private readonly SemaphoreSlim _wsMessageGate = new(1, 1);
    private readonly SemaphoreSlim _wsDeferredDrainGate = new(1, 1);
    private readonly SemaphoreSlim _wsStatusGate = new(1, 1);
    private readonly SemaphoreSlim _initializeGate = new(1, 1);
    private readonly WsSendOperationGuard _wsSendGuard = new();
    private readonly AiBridgeService _ai = new();
    private readonly DesktopToolsService _desktopTools = new();
    private ApiClient? _api;
    private DesktopBridgeService? _bridge;
    private ApiClient? _bridgeApi;
    private WebView2? _webView;
#if STAGE51_ISOLATED_UI
    private IDisposable? _stage53DragDiagnostics;
    private int _stage51PreviewCount;
    private bool _stage51PreviewInProgress;
#endif
    private WebView2? _wsView;
    private DispatcherQueueTimer? _wsResizeTimer;
    private DispatcherQueueTimer? _desktopBackupTimer;
    private string _wsViewAccountId = "";
    private long _wsGeneration;
    private bool _initialized;
    private bool _resetShellOnRetry;
    private HostStartupStatus _hostStartup = new("local-service");
    private ulong? _workbenchNavigationId;
    private long _shellDocumentGeneration;
    private string _currentRoute = "home";
    private bool _wsChatPageActive;
    private bool _wsGroupMonitorPageActive;
    private bool _wsGroupDirectoryPageActive;
    private const int GroupAdapterVersion = 1;
    private string _wsPresentationAccountId = string.Empty;
    private long _routeGeneration;
    private bool _hostWindowRenderable = true;
    private int _wsBoundsRefreshInFlight;
    private bool _wsBoundsRefreshPending;
    private string _wsBoundsDocumentId = string.Empty;
    private long _wsBoundsShellGeneration = -1;
    private long _lastWsBoundsSequence;
    // The shell is redrawn when collection/AI state changes. During that
    // synchronous redraw #wsBrowserHost can report a transient 0x0 or a
    // fractional geometry for one frame. Applying every sample directly to
    // the native WebView makes the visible WhatsApp surface shiver. Keep the
    // last stable rectangle and only touch WinUI when a meaningful change is
    // observed.
    private bool _wsOverlayGeometryApplied;
    private double _lastWsOverlayX;
    private double _lastWsOverlayY;
    private double _lastWsOverlayWidth;
    private double _lastWsOverlayHeight;
    // Heartbeats are account-scoped. A single timestamp used to suppress a
    // newly selected account for the remainder of the 15-second probe window,
    // which made multi-account login/collector startup appear stuck.
    private readonly ConcurrentDictionary<string, DateTimeOffset> _lastForegroundWsHeartbeatAtByAccount = new(StringComparer.OrdinalIgnoreCase);
    private bool _wsRuntimeBound;
    private EventHandler? _wsSessionsChangedHandler;
    private readonly ConcurrentDictionary<string, long> _wsStatusSequence = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<WebView2, WsNavigationLifecycle> _wsNavigation = new();
    private readonly Dictionary<WebView2, Action> _wsCollectorCleanup = new();
    private readonly Dictionary<WebView2, SemaphoreSlim> _wsCollectorGates = new();
    private readonly HashSet<WebView2> _wsCollectorStarted = new();
    private readonly Dictionary<WebView2, long> _wsCollectorEpoch = new();
    private readonly Dictionary<WebView2, WsCaptureProducer> _wsCaptureProducers = new();
    private readonly ConcurrentDictionary<long, WsCaptureRevocation> _wsPendingCaptureRevocations = new();
    private readonly ConcurrentDictionary<string, string> _wsAccountPurposes = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, JsonElement> _wsCollectorMonitor = new(StringComparer.OrdinalIgnoreCase);
    private readonly HashSet<string> _wsCollectorMonitorRunning = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, JsonElement> _wsCollectorMonitorStatus = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, WsWebViewSession> _wsCollectorLoginRequests = new(StringComparer.Ordinal);
    private sealed record DedicatedLoginIntent(WsOpenScope Scope, string RequestId, WsDedicatedLoginHandoff Confirmation);
    private DedicatedLoginIntent? _dedicatedLoginIntent;
#if S5_QA_ISOLATED
    private WsOpenScope? _pendingGroupCollectorOpen;
#endif
    private readonly ConcurrentQueue<DeferredWsMessage> _wsDeferredMessages = new();
    private int _wsDeferredMessageCount;
    private const int MaxDeferredWsMessages = 128;

    private sealed class WsCaptureProducer(long generation, long epoch)
    {
        public string SessionId { get; } = Guid.NewGuid().ToString("N");
        public long Generation { get; } = generation;
        public long Epoch { get; } = epoch;
        public string ReadVisitStatus { get; set; } = "正在检查会话列表";
        public string LastReadReceiptId { get; set; } = "";
        public Dictionary<WsCaptureScopeDto, WsCaptureAuthorityDto> Authorities { get; } = new();
        public string GroupDiscoveryScanId { get; set; } = string.Empty;
        public JsonElement GroupDiscoveryProgress { get; set; }
        public WsGroupFilterScope? GroupFilterScope { get; set; }
        public long GroupDirectoryLayoutRevision { get; set; } = 1;
    }

    private sealed record WsGroupFilterScope(string Token, long RouteGeneration, long ShellGeneration, bool VerifyGroupIdentities = false,
        string? AutomaticGeneration = null);

    private sealed record DeferredWsMessage(
        string AccountId,
        long Generation,
        long SourceEpoch,
        WebView2 SourceView,
        CoreWebView2 Sender,
        CoreWebView2WebMessageReceivedEventArgs Args,
        string RawMessage);

    private sealed record HostStartupStatus(string Stage, string? FailureStage = null, string? ErrorType = null,
        string? Hresult = null, string? WebErrorStatus = null)
    {
        public int Pid => Environment.ProcessId;
#if S5_QA_ISOLATED
        public string Distribution => "s5-qa";
        public bool LiveWhatsApp => S5QaRuntime.LiveWhatsAppAllowed;
        public string? SidecarStartupReason { get; init; }
        public int? SidecarStartupExitCode { get; init; }
#endif
    }

    public LegacyUiHostPage()
    {
        // WhatsApp Web does not expose a supported verified identity provider
        // for this app. No renderer input can enable shared authentication.
        _wsProfileInitialization = new(_wsAccountStore, _wsProfiles);
        InitializeComponent();
        // The 6.0 workbench shell always uses the guarded local SQLite service.
        // There is one production storage path; old connection profiles are
        // intentionally ignored instead of creating a second data source.
        _api = null;
        Loaded += OnLoaded;
        Unloaded += OnUnloaded;
        _wsResizeTimer = DispatcherQueue.GetForCurrentThread()?.CreateTimer();
        if (_wsResizeTimer is not null)
        {
            _wsResizeTimer.Interval = TimeSpan.FromMilliseconds(150);
            _wsResizeTimer.IsRepeating = false;
            _wsResizeTimer.Tick += async (_, _) =>
            {
                _wsResizeTimer.Stop();
                await ResizeWsOverlayFromDomAsync();
            };
        }
        _desktopTools.CustomerNotificationInvoked += customerId =>
        {
            _ = DispatcherQueue.TryEnqueue(() =>
            {
                try
                {
                    App.MainWindowInstance?.Activate();
                    GetBridge().Publish("open.customer", JsonSerializer.SerializeToElement(new { id = customerId }));
                }
                catch { }
            });
        };
        _desktopBackupTimer = DispatcherQueue.GetForCurrentThread()?.CreateTimer();
        if (_desktopBackupTimer is not null)
        {
            _desktopBackupTimer.Interval = TimeSpan.FromMinutes(1);
            _desktopBackupTimer.Tick += async (_, _) =>
            {
                try
                {
                    if (_api is not null)
                    {
                        await _desktopTools.TryRunScheduledBackupAsync(_api, SelectedWsAccountOrDefault());
                        await _desktopTools.PollDueRemindersAsync(_api);
                    }
                }
                catch { /* status retains the actionable error for Settings */ }
            };
        }
    }

    public async Task NavigateRouteAsync(string route, CancellationToken cancellationToken = default)
    {
        var requestedRoute = string.IsNullOrWhiteSpace(route) ? "home" : route;
        if (!string.Equals(requestedRoute, _currentRoute, StringComparison.OrdinalIgnoreCase))
        {
            SetCollectorBoardPage(false, "");
            _wsSendGuard.Invalidate();
            if (_wsChatPageActive) _wsCollectorLoginRequests.Remove(WsAccountPurpose.Ordinary);
            if (_wsGroupMonitorPageActive) LeaveDedicatedLoginPresentation();
            _wsChatPageActive = false;
            _wsGroupMonitorPageActive = false;
            _wsGroupDirectoryPageActive = false;
            _wsPresentationAccountId = string.Empty;
            HideWsOverlay();
        }
        var generation = Interlocked.Increment(ref _routeGeneration);
        _currentRoute = requestedRoute;
        if (!IsWsWorkspaceRoute(requestedRoute))
            App.MainWindowInstance?.NotifyWorkspaceRouteVisibility(this, false);
#if STAGE51_ISOLATED_UI
        Stage51Isolation.Record("host-route-request", new { route = requestedRoute, routeGeneration = generation });
#endif
        // MainWindow requests its initial route before activation. Attach the
        // WebView only once the page is loaded into the XAML tree.
        if (!IsLoaded) return;
        try { await EnsureInitializedAsync(cancellationToken); }
        catch { return; }
        if (_hostStartup.Stage != "ready") return;
        if (_webView?.CoreWebView2 is null || generation != Volatile.Read(ref _routeGeneration)) return;

        var selector = requestedRoute == "gpt"
            ? "#gptAssistantNav"
            : $"[data-view=\"{EscapeJs(requestedRoute)}\"]";
        var script = $"document.querySelector({JsonSerializer.Serialize(selector)})?.click(); void 0;";
        await _webView.CoreWebView2.ExecuteScriptAsync(script);
        if (!IsWsWorkspaceRoute(requestedRoute))
        {
            // Route changes only hide the native surface. The isolated WS
            // WebView, login session, durable collector and queue stay alive
            // so switching to customers/tasks does not interrupt collection.
            // Explicit Close WS and desktop shutdown still
            // call CloseWsOverlayAsync and remain the only stop boundaries.
            App.WsService.HideForeground();
            HideWsOverlay();
        }
        else
        {
            // Route presentation never opens/recreates an account. The
            // trusted shell observer selects the existing chat presentation;
            // explicit WS Open remains the session-creation boundary.
            RequestWsOverlayResize();
            _ = ResizeWsOverlayFromDomAsync();
        }
    }

    public async Task<bool> TryReloadAsync(CancellationToken cancellationToken = default)
    {
        try
        {
            ShowHostLoading(_api is null ? "知客页面正在连接本机服务。" : "正在加载知客页面。");
            await EnsureInitializedAsync(cancellationToken, retry: true);
            return true;
        }
        catch
        {
            return false;
        }
    }

    private async void OnLoaded(object sender, RoutedEventArgs args)
    {
#if STAGE51_ISOLATED_UI
        Stage51Isolation.Record("host-loaded", new { route = _currentRoute });
#endif
        try { await EnsureInitializedAsync(); }
        catch { /* EnsureInitializedAsync displays the failed startup phase. */ }
    }

    public async Task<bool> FlushBeforeCloseAsync(bool snapshot, bool requireAcknowledgement = false)
    {
        _wsSendGuard.Invalidate();
        using var closeTimeout = new CancellationTokenSource(TimeSpan.FromSeconds(5));
        var wsClosed = true;
        try { await App.WsService.ShutdownAsync(closeTimeout.Token); }
        catch (OperationCanceledException) when (closeTimeout.IsCancellationRequested)
        {
            wsClosed = false;
            Debug.WriteLine("WS overlay close timed out during desktop shutdown.");
        }
        catch (Exception error)
        {
            wsClosed = false;
            Debug.WriteLine($"WS overlay close failed during desktop shutdown: {error.GetType().Name}");
        }
        if (!wsClosed) return false;
        var webView = _webView;
        if (webView?.CoreWebView2 is not { } core) return !requireAcknowledgement;
        if (requireAcknowledgement && !IsWorkbenchDocument(core.Source)) return false;
        var shellGeneration = Volatile.Read(ref _shellDocumentGeneration);
        try
        {
            var options = snapshot ? "{snapshot:true}" : "{snapshot:false}";
            var missingHandlerResult = requireAcknowledgement ? "false" : "true";
            // ExecuteScriptAsync serializes the immediate JavaScript return
            // value; it does not reliably await a returned Promise. Start the
            // async flush and publish a small boolean acknowledgement instead.
            var startScript = "(()=>{window.__zhikeFlushResult=null;Promise.resolve().then(async()=>{try{const fn=window.__flushLocalWrites;if(typeof fn!=='function'){window.__zhikeFlushResult=" + missingHandlerResult + ";return;}const result=await fn(" + options + ");window.__zhikeFlushResult=result!==false;}catch{window.__zhikeFlushResult=false;}});return true;})()";
            var started = await ExecuteScriptBoundedAsync(core, startScript, TimeSpan.FromSeconds(1), closeTimeout.Token);
            if (!string.Equals(started, "true", StringComparison.OrdinalIgnoreCase))
            {
                Debug.WriteLine("Legacy page flush could not start before desktop shutdown.");
                return false;
            }
            var deadline = DateTimeOffset.UtcNow.AddSeconds(4);
            while (DateTimeOffset.UtcNow < deadline && !closeTimeout.IsCancellationRequested)
            {
                var result = await ExecuteScriptBoundedAsync(core, "window.__zhikeFlushResult === null ? null : Boolean(window.__zhikeFlushResult)", TimeSpan.FromSeconds(1), closeTimeout.Token);
                if (requireAcknowledgement && (!ReferenceEquals(_webView, webView) || shellGeneration != Volatile.Read(ref _shellDocumentGeneration)
                    || !IsWorkbenchDocument(core.Source))) return false;
                if (result is null) return false;
                if (string.Equals(result, "true", StringComparison.OrdinalIgnoreCase)) return true;
                if (string.Equals(result, "false", StringComparison.OrdinalIgnoreCase)) return false;
                await Task.Delay(50, closeTimeout.Token);
            }
            Debug.WriteLine("Legacy page flush did not complete before desktop shutdown.");
            return false;
        }
        catch
        {
            return false;
        }
    }

    private static async Task<string?> ExecuteScriptBoundedAsync(CoreWebView2 core, string script, TimeSpan timeout, CancellationToken cancellationToken)
    {
        try
        {
            return await core.ExecuteScriptAsync(script).AsTask().WaitAsync(timeout, cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            return null;
        }
        catch (TimeoutException)
        {
            return null;
        }
        catch
        {
            return null;
        }
    }

    private async void OnUnloaded(object sender, RoutedEventArgs args)
    {
        _wsSendGuard.Invalidate();
#if STAGE51_ISOLATED_UI
        Stage51Isolation.Record("host-unloaded", new { route = _currentRoute });
        _stage53DragDiagnostics?.Dispose();
        _stage53DragDiagnostics = null;
#endif
        // Route navigation unloads this XAML host temporarily. It is not a
        // desktop shutdown boundary: closing the process-owned WS runtime here
        // used to stop background collection every time the operator opened
        // Customers, Tasks or Settings. The main window invokes
        // FlushBeforeCloseAsync explicitly during its real close path.
        await Task.CompletedTask;
        // Keep the WebView/profile/session alive for fast route changes, but
        // stop page-level events so a hidden route cannot mutate the UI.
        if (_webView?.CoreWebView2 is not null)
        {
            _webView.CoreWebView2.WebMessageReceived -= OnWebMessageReceived;
            _webView.CoreWebView2.NavigationStarting -= OnLegacyNavigationStarting;
            _webView.CoreWebView2.NewWindowRequested -= OnLegacyNewWindowRequested;
            _webView.CoreWebView2.NavigationCompleted -= OnLegacyNavigationCompleted;
            _webView.CoreWebView2.ProcessFailed -= OnLegacyProcessFailed;
        }
        _wsResizeTimer?.Stop();
        _desktopBackupTimer?.Stop();
        _desktopTools.UnregisterNotifications();
        if (_wsRuntimeBound && _wsSessionsChangedHandler is not null)
        {
            App.WsService.SessionsChanged -= _wsSessionsChangedHandler;
            _wsSessionsChangedHandler = null;
            _wsRuntimeBound = false;
        }
        HideWsOverlay();
        LeaveDedicatedLoginPresentation();
        _wsChatPageActive = false;
        _wsGroupMonitorPageActive = false;
        _wsGroupDirectoryPageActive = false;
        App.MainWindowInstance?.NotifyWorkspaceRouteVisibility(this, false);
    }

    private void OnWebViewHostSizeChanged(object sender, SizeChangedEventArgs args)
        => RequestWsOverlayResize();

    public void NotifyHostWindowState(bool renderable, bool refreshBounds = false)
    {
        if (_hostWindowRenderable && !renderable) _wsSendGuard.Invalidate();
        _hostWindowRenderable = renderable;
        if (!renderable)
        {
            HideWsOverlay();
            return;
        }
        if (!IsWsOverlayPresentationActive) HideWsOverlay();
        if (refreshBounds)
        {
            RequestWsOverlayResize();
            _ = ResizeWsOverlayFromDomAsync();
        }
    }

    private void RequestWsOverlayResize()
    {
        // A fresh shell snapshot establishes presentation state. Requiring
        // that state here prevents recovery when the Core and route arrive
        // in the opposite order, or a previous layout sample hid the layer.
        if (!_hostWindowRenderable || _webView?.CoreWebView2 is null
            || _wsView?.CoreWebView2 is null)
            return;
        _wsResizeTimer?.Stop();
        _wsResizeTimer?.Start();
    }

    private void ForceDetachWsOverlay()
    {
        _wsSendGuard.Invalidate();
        App.WsService.Abort();
        _wsView = null;
        _wsViewAccountId = string.Empty;
        Interlocked.Increment(ref _wsGeneration);
        WsOverlayHost.Children.Clear();
        HideWsOverlay();
    }

    private async Task EnsureInitializedAsync(CancellationToken cancellationToken = default, bool retry = false)
    {
#if STAGE51_ISOLATED_UI
        Stage51Isolation.Record("shell-initialize-requested");
#endif
        await _initializeGate.WaitAsync(cancellationToken);
        try
        {
            if (_resetShellOnRetry) ResetLegacyWebView();
            if (_api is null)
            {
                RecordHostStartup(new("local-service"));
#if STAGE51_ISOLATED_UI
                Stage51Isolation.Record("shell-service-wait-started");
#endif
                await App.EnsureLocalServiceAsync(cancellationToken);
                _api = App.LocalService?.CreateApiClient() ?? throw new InvalidOperationException("本机数据服务不可用。");
#if STAGE51_ISOLATED_UI
                Stage51Isolation.Record("shell-service-client-ready");
#endif
            }
            _desktopBackupTimer?.Start();
            if (_initialized && _webView?.CoreWebView2 is not null)
            {
#if STAGE51_ISOLATED_UI
                _stage53DragDiagnostics ??= Stage53DragDiagnostics.Attach(_webView, Root);
#endif
                AttachLegacyHandlers(_webView.CoreWebView2);
                BindWsRuntime();
                if (retry)
                {
                    RecordHostStartup(new("workbench-navigation"));
                    _webView.CoreWebView2.Navigate(WorkbenchUri.AbsoluteUri);
                }
                return;
            }
            ShowHostLoading("正在加载知客页面。");
            RecordHostStartup(new("webview-profile"));
            _webView ??= new WebView2
            {
                HorizontalAlignment = HorizontalAlignment.Stretch,
                VerticalAlignment = VerticalAlignment.Stretch,
            };
            if (!WebViewHost.Children.Contains(_webView)) WebViewHost.Children.Insert(0, _webView);
            Canvas.SetZIndex(_webView, 0);
            Canvas.SetZIndex(WsOverlayLayer, 20);

            var environment = await _profiles.GetOrCreateProfileAsync("workbench-ui");
#if STAGE51_ISOLATED_UI
            Stage51Isolation.Record("shell-profile-created");
#endif
            cancellationToken.ThrowIfCancellationRequested();
            RecordHostStartup(new("webview-initialize"));
            await _webView.EnsureCoreWebView2Async(environment);
            var core = _webView.CoreWebView2;
            RecordHostStartup(new("workbench-setup"));
#if STAGE51_ISOLATED_UI
            _stage53DragDiagnostics?.Dispose();
            _stage53DragDiagnostics = Stage53DragDiagnostics.Attach(_webView, Root);
            ConfigureIsolatedCore(core, "shell", "workbench-ui");
            await core.Profile.ClearBrowsingDataAsync(CoreWebView2BrowsingDataKinds.DiskCache | CoreWebView2BrowsingDataKinds.CacheStorage);
            await core.AddScriptToExecuteOnDocumentCreatedAsync(Stage51Isolation.ShellScript);
#endif
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = true;
#if S5_QA_ISOLATED
            core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
            core.WebResourceRequested += (_, args) =>
            {
                if (!IsTrustedWorkbenchOrigin(args.Request.Uri))
                    args.Response = core.Environment.CreateWebResourceResponse(null!, 403, "S5 QA external resource blocked", "");
            };
#endif
            AttachLegacyHandlers(core);
            await core.AddScriptToExecuteOnDocumentCreatedAsync(LegacyBridgeScript.Build(true));
#if S5_QA_ISOLATED
            if (S5QaRuntime.LiveWhatsAppAllowed && !S5QaRuntime.CustomerWorkspaceEnabled)
            {
                // WinUI serves the installed index from a virtual host, bypassing the HTTP index template.
                var panel = await File.ReadAllTextAsync(Path.Combine(ResolveResourcesRoot(), "modules", "private-archive-ui.js"));
                await core.AddScriptToExecuteOnDocumentCreatedAsync(
                    "if (window === window.top && location.origin === 'https://zhike.local' && location.pathname === '/index.html') {" + panel + "}");
            }
            if (!S5QaRuntime.CustomerWorkspaceEnabled && S5QaUpdateVerifier.IsInstalledDirectory(AppContext.BaseDirectory, Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData)))
                await core.AddScriptToExecuteOnDocumentCreatedAsync("""
                    if (window === window.top && location.origin === 'https://zhike.local' && location.pathname === '/index.html')
                      Object.defineProperty(window, '__ZHIKE_S5_UPDATE__', { value: Object.freeze({ supported: true }) });
                    """);
#elif !STAGE51_ISOLATED_UI
            if (File.Exists(ArchiveHostPath))
            {
                var panel = await File.ReadAllTextAsync(Path.Combine(ResolveResourcesRoot(), "modules", "inline-archive-ui.js"));
                if (Environment.GetCommandLineArgs().Skip(1).SequenceEqual(new[] { "--account-archive" }))
                    panel = "window.__ZHIKE_OPEN_COLLECTION__=true;" + panel;
                await core.AddScriptToExecuteOnDocumentCreatedAsync(
                    "if (window === window.top && location.origin === 'https://zhike.local' && location.pathname === '/index.html') {" + panel + "}");
            }
#endif
            await core.AddScriptToExecuteOnDocumentCreatedAsync(BuildWsBoundsObserverScript());
            core.SetVirtualHostNameToFolderMapping("zhike.local", ResolveResourcesRoot(), CoreWebView2HostResourceAccessKind.Allow);
            BindWsRuntime();
            RecordHostStartup(new("workbench-navigation"));
            _webView.Source = WorkbenchUri;
            _initialized = true;
        }
        catch (Exception error) when (!cancellationToken.IsCancellationRequested)
        {
            _resetShellOnRetry = _webView is not null;
            ReportHostStartupFailure(_hostStartup.Stage, error);
            throw;
        }
        finally
        {
            _initializeGate.Release();
        }
    }

    private void ResetLegacyWebView()
    {
        LeaveDedicatedLoginPresentation();
        _resetShellOnRetry = false;
        _initialized = false;
        _workbenchNavigationId = null;
        Interlocked.Increment(ref _shellDocumentGeneration);
        var view = _webView;
        _webView = null;
        if (view is null) return;
        if (view.CoreWebView2 is { } core) DetachLegacyHandlers(core);
        WebViewHost.Children.Remove(view);
        try { view.Close(); }
        catch (Exception error) { Debug.WriteLine($"Workbench WebView close failed: {error.GetType().Name}"); }
    }

    private void BindWsRuntime()
    {
        if (_wsRuntimeBound) return;
        _wsRuntimeBound = true;
        App.WsService.BindHost(DispatcherQueue, CreatePooledWsSessionAsync, HeartbeatPooledWsSessionAsync,
            cancellationToken => FlushWsQueueAsync(cancellationToken),
            (id, generation, token) => CreatePooledWsSessionAsync(id, generation, token, backgroundOnly: true));
        _wsSessionsChangedHandler = (_, _) => DispatcherQueue.TryEnqueue(SyncPooledWsPresentation);
        App.WsService.SessionsChanged += _wsSessionsChangedHandler;
        SyncPooledWsPresentation();
    }

#if S5_QA_ISOLATED
    internal void ResumeAfterS5UpdateFailure(bool serviceWasStopped)
    {
        if (_wsRuntimeBound)
            App.WsService.BindHost(DispatcherQueue, CreatePooledWsSessionAsync, HeartbeatPooledWsSessionAsync,
                cancellationToken => FlushWsQueueAsync(cancellationToken),
            (id, generation, token) => CreatePooledWsSessionAsync(id, generation, token, backgroundOnly: true));
        if (!serviceWasStopped) return;
        _api = null;
        _ = TryReloadAsync();
    }
#endif

    private Task<WsWebViewSessionRegistration> CreatePooledWsSessionAsync(string accountId, long generation, CancellationToken cancellationToken)
        => CreatePooledWsSessionAsync(accountId, generation, cancellationToken, backgroundOnly: false);

    private async Task<WsWebViewSessionRegistration> CreatePooledWsSessionAsync(string accountId, long generation, CancellationToken cancellationToken, bool backgroundOnly)
    {
#if STAGE51_ISOLATED_UI
        Stage51Isolation.MaybeFailWsInitialization(accountId, generation);
        Stage51Isolation.Record("ws-initialize", new { accountId, generation, phase = "starting" });
#endif
        var view = new WebView2
        {
            DefaultBackgroundColor = Windows.UI.Color.FromArgb(255, 8, 18, 37),
            HorizontalAlignment = HorizontalAlignment.Stretch,
            VerticalAlignment = VerticalAlignment.Stretch,
            IsHitTestVisible = false,
            IsTabStop = false,
            Opacity = 0d,
        };
        // The independent collector has no environment, login or navigation
        // until the operator explicitly opens its own QR login surface.
        var collector = new WebView2
        {
            HorizontalAlignment = HorizontalAlignment.Stretch,
            VerticalAlignment = VerticalAlignment.Stretch,
            IsHitTestVisible = false,
            IsTabStop = false,
        };
        _wsCollectorGates[collector] = new SemaphoreSlim(1, 1);
        var purpose = _wsAccountPurposes.GetValueOrDefault(accountId, WsAccountPurpose.Ordinary);
        if (purpose == WsAccountPurpose.GroupMonitor)
        {
            WsCollectorHost.Children.Add(collector);
            return new WsWebViewSessionRegistration(view, _ => ReleaseCollector(accountId, collector), collector, purpose);
        }
        var surface = GetOrCreateCollectorTile(accountId).Surface;
        surface.Children.Add(collector);
        Action? detachForeground = null;
        bool released = false;
        async Task PrepareForeground(CancellationToken cancellationToken)
        {
            if (released) throw new WsOpenContextChangedException();
            if (detachForeground is not null) return;
            if (!WsOverlayHost.Children.Contains(view)) WsOverlayHost.Children.Add(view);
            await _wsProfileInitialization.InitializeAsync(view, accountId, purpose, collector: false, cancellationToken);
            cancellationToken.ThrowIfCancellationRequested();
            if (released) throw new WsOpenContextChangedException();
            var core = view.CoreWebView2;
            if (core is null) throw new InvalidOperationException("WS visible WebView 初始化失败。");
            var visibleNavigation = new WsNavigationLifecycle(accountId, generation, "visible");
            _wsNavigation[view] = visibleNavigation;
            visibleNavigation.Request("initial");
#if STAGE51_ISOLATED_UI
            ConfigureIsolatedCore(core, "ws-visible", accountId);
#endif
            core.Settings.AreDevToolsEnabled = false;
            core.Settings.AreDefaultContextMenusEnabled = true;
            void MessageReceived(CoreWebView2 sender, CoreWebView2WebMessageReceivedEventArgs args)
                => OnWsWebMessageReceived(accountId, generation, view, sender, args);
            void NavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs args)
            {
                if (ReferenceEquals(_wsView, view)) _wsSendGuard.Invalidate();
                OnWsNavigationStarting(null, args);
                visibleNavigation.Starting(args.NavigationId, args.Cancel, args.IsUserInitiated && !args.IsRedirected);
                if (!args.Cancel) _ = RetireWsCaptureProducerAsync(view);
#if STAGE51_ISOLATED_UI
                Stage51Isolation.Record("navigation-starting", new { accountId, generation, surface = visibleNavigation.Surface, navigationId = args.NavigationId, cancelled = args.Cancel, source = visibleNavigation.RequestSource, cycle = visibleNavigation.Cycle, request = visibleNavigation.RequestSequence });
#endif
            }
            async void NavigationCompleted(object? sender, CoreWebView2NavigationCompletedEventArgs navigation)
            {
                if (!App.WsSessions.IsCurrent(accountId, generation, view)) return;
                var completion = visibleNavigation.Completed(navigation.NavigationId, navigation.IsSuccess, navigation.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled,
                    string.Equals(core.Source, "about:blank", StringComparison.OrdinalIgnoreCase));
#if STAGE51_ISOLATED_UI
                Stage51Isolation.Record("navigation-completed", new { accountId, generation, surface = visibleNavigation.Surface, navigationId = navigation.NavigationId, success = navigation.IsSuccess, outcome = completion.Outcome, retries = visibleNavigation.RecoveryCount, cycle = visibleNavigation.Cycle, request = visibleNavigation.RequestSequence });
#endif
                if (completion.Outcome is "policy-cancelled" or "operation-cancelled" or "stale-navigation" or "ignored-duplicate-or-disposed" or "isolated-document") return;
                if (!navigation.IsSuccess)
                {
                    if (completion.Recovery is { } recovery)
                    {
                        try
                        {
                            // Retry navigation only. Cache and site data may
                            // be used by the other module on a shared Profile.
                            if (!App.WsSessions.IsCurrent(accountId, generation, view) || !visibleNavigation.CanApply(recovery)) return;
                            visibleNavigation.Request("automatic-failure-recovery");
                            core.Navigate("https://web.whatsapp.com/");
                            return;
                        }
                        catch { }
                    }
                    App.WsRuntime.RecordFailure(accountId, $"navigation:{navigation.WebErrorStatus}");
                    await SetWsStatusAsync(accountId, "连接失败", CancellationToken.None);
                    return;
                }
                await ProbeWsLoginStateAsync(accountId, view, generation);
            }
            void NewWindowRequested(object? sender, CoreWebView2NewWindowRequestedEventArgs args)
                => OnWsNewWindowRequested(sender, args);
            core.WebMessageReceived += MessageReceived;
            core.NavigationStarting += NavigationStarting;
            core.NavigationCompleted += NavigationCompleted;
            core.NewWindowRequested += NewWindowRequested;
            // Foreground and collector are separate controls. Initializing
            // the collector still requires an explicit user action.
            detachForeground = () =>
            {
                visibleNavigation.Dispose();
                _ = RetireWsCaptureProducerAsync(view);
                _wsNavigation.Remove(view);
                if (view.CoreWebView2 is not null)
                {
                    view.CoreWebView2.WebMessageReceived -= MessageReceived;
                    view.CoreWebView2.NavigationStarting -= NavigationStarting;
                    view.CoreWebView2.NavigationCompleted -= NavigationCompleted;
                    view.CoreWebView2.NewWindowRequested -= NewWindowRequested;
                    try { view.CoreWebView2.Navigate("about:blank"); } catch { }
                }
            };
        }
        void Release(WebView2 foreground)
        {
            released = true;
            detachForeground?.Invoke();
            ReleaseCollector(accountId, collector);
            if (WsOverlayHost.Children.Contains(foreground)) WsOverlayHost.Children.Remove(foreground);
        }
        try
        {
            if (!backgroundOnly) await PrepareForeground(cancellationToken);
            return new WsWebViewSessionRegistration(view, Release, collector, purpose, PrepareForeground);
        }
        catch
        {
            if (_wsNavigation.Remove(view, out var failedNavigation)) failedNavigation.Dispose();
            Release(view);
            try { collector.Close(); } catch { }
            try { view.Close(); } catch { }
            throw;
        }
    }

    private void ReleaseCollector(string sessionAccountId, WebView2 collector)
    {
        if (_wsCollectorCleanup.Remove(collector, out var cleanup)) cleanup();
        _wsCollectorStarted.Remove(collector);
        _wsCollectorGates.Remove(collector);
        if (_collectorTiles.TryGetValue(sessionAccountId, out var tile) && tile.Surface.Children.Contains(collector))
            tile.Surface.Children.Remove(collector);
        else if (collector.Parent is Panel parent) parent.Children.Remove(collector);
        _wsCollectorMonitor.Remove(sessionAccountId);
        _wsCollectorMonitorStatus.Remove(sessionAccountId);
        _wsCollectorMonitorRunning.Remove(sessionAccountId);
        foreach (var request in _wsCollectorLoginRequests.ToArray())
            if (ReferenceEquals(request.Value.CollectorView, collector))
                _wsCollectorLoginRequests.Remove(request.Key);
    }

    private static void OnWsNewWindowRequested(object? sender, CoreWebView2NewWindowRequestedEventArgs args)
    {
        args.Handled = true;
        if (sender is not CoreWebView2 core || !IsAllowedWsPopupNavigation(args.Uri)) return;
        try { core.Navigate(args.Uri); } catch { }
    }

    private static bool IsAllowedWsPopupNavigation(string? uriText)
    {
#if S5_QA_ISOLATED
        if (!S5QaRuntime.LiveWhatsAppAllowed) return false;
#endif
        if (!Uri.TryCreate(uriText, UriKind.Absolute, out var uri)) return false;
        return string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase)
            && string.Equals(uri.Host, "web.whatsapp.com", StringComparison.OrdinalIgnoreCase);
    }

    private async Task HeartbeatPooledWsSessionAsync(WsWebViewSession session, bool driveCollection, CancellationToken cancellationToken)
    {
        if (driveCollection)
        {
            var collector = session.CollectorView;
            if (collector?.CoreWebView2 is null || !_wsCollectorGates.TryGetValue(collector, out var gate)
                || !await gate.WaitAsync(0, cancellationToken)) return;
            var probeEpoch = _wsCollectorEpoch.GetValueOrDefault(collector);
            try
            {
                if (!App.WsSessions.IsCurrent(session.AccountId, session.Generation, collector)) return;
                if (!session.CollectorHeartbeatEnabled) return;
                var groupMonitor = session.Purpose == WsAccountPurpose.GroupMonitor;
                var readiness = groupMonitor
                    ? await ProbeWsGroupCollectorReadinessAsync(session, collector, cancellationToken)
                    : (await ProbeWsLoginStateAsync(session.AccountId, collector, session.Generation, cancellationToken, publishStatus: false)).status;
                if (!session.CollectorHeartbeatEnabled || !App.WsSessions.IsCurrent(session.AccountId, session.Generation, collector)
                    || probeEpoch != _wsCollectorEpoch.GetValueOrDefault(collector) || readiness == "context-changed") return;
                if (readiness == "relink-blocked")
                {
                    await RetireDedicatedRelinkSessionAsync(session);
                    return;
                }
                if (session.CollectorState == "login-visible")
                {
                    await TryCompleteDedicatedLoginAsync(session, collector, probeEpoch, readiness, cancellationToken);
                    return;
                }
                // A temporarily unmounted list does not prove logout. Skip
                // this tick and keep an existing virtual list scan intact.
                if (groupMonitor && readiness == "loading") return;
                if (!groupMonitor && readiness == "unobserved" && session.CollectorState == "awaiting-login") return;
                if (readiness != (groupMonitor ? "available" : "已连接"))
                {
                    var next = groupMonitor
                        ? (readiness is "unobserved" or "连接失败" ? "error" : "awaiting-login")
                        : (readiness == "等待登录" ? "awaiting-login" : "reconnecting");
                    if (session.CollectorState != next) await StopWsCollectorAsync(session, next);
                    return;
                }
                await StartWsCollectorAsync(session, cancellationToken);
                if (session.CollectorState == "running" && App.WsSessions.IsCurrent(session.AccountId, session.Generation, collector))
                {
                    var epoch = _wsCollectorEpoch.GetValueOrDefault(collector);
                    var producer = _wsCaptureProducers.GetValueOrDefault(collector);
                    if (groupMonitor && producer?.GroupFilterScope is { } filter
                        && !OwnsGroupFilterScope(session, collector, producer, filter))
                        await CancelCollectorGroupFilterAsync(session, producer, filter);
                    var pickerScan = producer?.GroupFilterScope is { VerifyGroupIdentities: false } pickerFilter
                        && OwnsGroupFilterScope(session, collector, producer, pickerFilter)
                        ? JsonSerializer.Serialize(new { scanId = producer.GroupDiscoveryScanId, token = pickerFilter.Token }) : "null";
                    var raw = await ExecuteCollectorScriptAsync(session, $"JSON.stringify(window.__zhikeWsBackgroundTick?.({pickerScan}));", cancellationToken);
                    if (!groupMonitor && producer is not null && producer.Epoch == epoch && _api is { } webApi &&
                        CaptureProducerCurrent(session, collector, producer) && session.Purpose == WsAccountPurpose.Ordinary)
                    {
                        var tick = ParseWebViewJsonResult(raw);
                        if (tick.ValueKind == JsonValueKind.Object &&
                            tick.TryGetProperty("webReadSnapshot", out var snapshot) && snapshot.ValueKind == JsonValueKind.Object)
                        {
                            bool OwnsSnapshot() => CaptureProducerCurrent(session, collector, producer)
                                && session.Purpose == WsAccountPurpose.Ordinary;
                            var scope = new WsCaptureScopeDto(session.AccountId, session.Purpose, "direct-catalog", "", producer.SessionId);
                            try
                            {
                                var authority = await GetCollectorAuthorityAsync(webApi, scope, producer, OwnsSnapshot, cancellationToken);
                                if (authority is not null && OwnsSnapshot())
                                {
                                    await webApi.ObserveOrdinaryWebRowsAsync(authority, snapshot, cancellationToken);
                                    if (BackgroundReadVisitsEnabled && OwnsSnapshot())
                                        await CollectReadRowAsync(session, collector, producer, snapshot, GetInt(tick, "titleOnlyCount"), cancellationToken);
                                }
                                else SetReadVisitStatus(session, collector, producer, "等待本机采集授权");
                            }
                            catch (HttpRequestException) { SetReadVisitStatus(session, collector, producer, "本机采集服务暂未响应，等待重试"); }
                            catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
                            { SetReadVisitStatus(session, collector, producer, "本机采集请求超时，等待重试"); }
                        }
                        else SetReadVisitStatus(session, collector, producer, "等待后台网页提供会话列表");
                    }
                    if (groupMonitor && producer is not null && producer.Epoch == epoch
                        && _wsAccountPurposes.GetValueOrDefault(session.AccountId) == session.Purpose
                        && CaptureProducerCurrent(session, collector, producer))
                    {
                        var tick = ParseWebViewJsonResult(raw);
                        if (tick.ValueKind == JsonValueKind.Object)
                        {
                            if (tick.TryGetProperty("groupMonitor", out var monitor)) _wsCollectorMonitorStatus[session.AccountId] = monitor;
                            if (tick.TryGetProperty("groupDiscovery", out var discovery)) PublishGroupDiscoveryProgress(session, producer, discovery, tick);
                            if (tick.TryGetProperty("groupDirectoryLayoutRevision", out var revisionValue)
                                && revisionValue.ValueKind == JsonValueKind.Number && revisionValue.TryGetInt32(out var layoutRevision)
                                && layoutRevision > producer.GroupDirectoryLayoutRevision)
                            {
                                producer.GroupDirectoryLayoutRevision = layoutRevision;
                                PublishWsStatus(JsonSerializer.SerializeToElement(new
                                {
                                    accountId = session.AccountId, eventName = "group-directory-layout-changed", collectorOnly = true, background = true,
                                }));
                            }
                        }
                    }
                }
            }
            catch
            {
                if (!session.CollectorHeartbeatEnabled || probeEpoch != _wsCollectorEpoch.GetValueOrDefault(collector)) return;
                await StopWsCollectorAsync(session, session.Purpose == WsAccountPurpose.Ordinary ? "reconnecting" : "error");
                throw;
            }
            finally { gate.Release(); }
            return;
        }
#if S5_QA_ISOLATED
        if (ReferenceEquals(session.View, _wsView)) await TickVisibleIncrementalCaptureAsync(cancellationToken);
#endif
        var view = session.View;
        if (!App.WsSessions.IsCurrent(session.AccountId, session.Generation, view) || view.CoreWebView2 is null) return;
        var now = DateTimeOffset.UtcNow;
        var lastHeartbeat = _lastForegroundWsHeartbeatAtByAccount.TryGetValue(session.AccountId, out var recorded)
            ? recorded : DateTimeOffset.MinValue;
        if (now - lastHeartbeat < TimeSpan.FromSeconds(15)) return;
        _lastForegroundWsHeartbeatAtByAccount[session.AccountId] = now;
        var capturedProducer = _wsCaptureProducers.GetValueOrDefault(view);
        var foregroundStatus = await ProbeWsLoginStateAsync(session.AccountId, view, session.Generation, cancellationToken);
        if (foregroundStatus.status != "已连接" && capturedProducer is not null
            && App.WsSessions.IsCurrent(session.AccountId, session.Generation, view)
            && _wsCaptureProducers.GetValueOrDefault(view) == capturedProducer)
            await RetireWsCaptureProducerAsync(view);
    }

    private JsonElement CollectionCapabilityFor(string accountId)
    {
        App.WsService.TryGetSession(accountId, out var session);
        var capability = new WsCollectionCapability(session?.Purpose ?? _wsAccountPurposes.GetValueOrDefault(accountId, string.Empty));
        var fields = JsonSerializer.SerializeToElement(capability).EnumerateObject()
            .ToDictionary(property => property.Name, property => property.Value.Clone());
        fields["collectorState"] = JsonSerializer.SerializeToElement(session?.CollectorState ?? "not-started");
        fields["visibleIncrementalCapture"] = VisibleIncrementalStatusFor(accountId);
        fields["backgroundReadVisits"] = JsonSerializer.SerializeToElement(BackgroundReadVisitsEnabled && capability.CollectorBoard);
        var discoveryGeneration = string.Empty;
        var automaticVerification = false;
        if (session is { CollectorView: { } collector } && _wsCaptureProducers.TryGetValue(collector, out var producer)
            && IsGroupDiscoveryReady(session, collector, producer))
        {
            discoveryGeneration = FormattableString.Invariant($"{session.Generation}:{producer.Epoch}");
            fields["groupDirectoryLayoutRevision"] = JsonSerializer.SerializeToElement(producer.GroupDirectoryLayoutRevision);
            automaticVerification = CanAutomaticallyVerifyGroups(session, collector);
        }
        fields["groupDiscoveryReady"] = JsonSerializer.SerializeToElement(discoveryGeneration.Length > 0);
        fields["groupDiscoveryGeneration"] = JsonSerializer.SerializeToElement(discoveryGeneration);
        fields["automaticGroupIdentityVerification"] = JsonSerializer.SerializeToElement(automaticVerification);
#if S5_QA_ISOLATED
        fields["groupIdentityVerification"] = JsonSerializer.SerializeToElement(S5QaRuntime.LiveWhatsAppAllowed && discoveryGeneration.Length > 0);
        if (_dedicatedRelink.Confirmed(accountId))
            fields["reauthenticationBlocked"] = JsonSerializer.SerializeToElement(true);
#else
        fields["groupIdentityVerification"] = JsonSerializer.SerializeToElement(false);
#endif
        if ((session?.Purpose ?? _wsAccountPurposes.GetValueOrDefault(accountId)) == WsAccountPurpose.GroupMonitor)
            fields["adaptiveGroup"] = JsonSerializer.SerializeToElement(new
            {
                version = GroupAdapterVersion, surface = "whatsapp-web", dom = discoveryGeneration.Length > 0 ? "ready" : "unknown",
                accessibility = "dom-semantics-only", officialApi = "unsupported", officialApiReason = "no-configured-official-connector",
                windowsAccessibility = "unsupported", ocr = "unsupported", ocrReason = "unpackaged-windows", visualModel = "unsupported",
                members = "visible-authorized-only", fullMembership = "unsupported", receipts = "unsupported", platformVersion = "unknown",
            });
        if ((session?.Purpose ?? _wsAccountPurposes.GetValueOrDefault(accountId)) == WsAccountPurpose.GroupMonitor)
            fields["groupMonitor"] = GroupMonitorRuntimeStatusFor(accountId, session?.CollectorState == "running");
        return JsonSerializer.SerializeToElement(fields);
    }

    private JsonElement GroupMonitorRuntimeStatusFor(string accountId, bool collectorRunning)
    {
        var configured = _wsCollectorMonitor.TryGetValue(accountId, out var config);
        var count = configured ? config.GetProperty("targets").GetArrayLength() : 0;
        var interval = configured ? Math.Clamp(GetInt(config, "intervalSec"), 15, 3600) : 45;
        var observed = _wsCollectorMonitorStatus.GetValueOrDefault(accountId);
        var running = configured && collectorRunning && _wsCollectorMonitorRunning.Contains(accountId)
            && observed.ValueKind == JsonValueKind.Object && StringValue(observed, "status") == "running";
        var scheduled = running ? Math.Clamp(GetInt(observed, "scheduledTargetCount"), 0, count) : 0;
        return JsonSerializer.SerializeToElement(new
        {
            status = running ? "running" : configured ? "paused" : "recovery-required",
            capacity = 500, targetCount = count, configuredTargetCount = count, scheduledTargetCount = scheduled,
            intervalSec = interval, estimatedCycleSec = scheduled * interval,
            recoveryRequired = !configured,
            targets = running && observed.TryGetProperty("targets", out var targets) && targets.ValueKind == JsonValueKind.Array
                ? targets : JsonSerializer.SerializeToElement(Array.Empty<object>()),
        });
    }

    private bool IsGroupDiscoveryReady(WsWebViewSession session, WebView2 collector, WsCaptureProducer producer)
        => session.Purpose == WsAccountPurpose.GroupMonitor && _wsAccountPurposes.GetValueOrDefault(session.AccountId) == session.Purpose
            && _wsCollectorStarted.Contains(collector) && !ReferenceEquals(collector, _wsView)
            && IsAllowedWsPopupNavigation(collector.CoreWebView2?.Source) && CaptureProducerCurrent(session, collector, producer);

    private void PublishCollectorState(WsWebViewSession session, string state, string? detail = null)
    {
        if (!App.WsSessions.IsCurrent(session.AccountId, session.Generation, session.CollectorView)) return;
        var changed = !string.Equals(session.CollectorState, state, StringComparison.Ordinal);
        if (!App.WsService.SetCollectorState(session.AccountId, state) || !changed && detail is null) return;
        // Never report foreground "已连接" based on the independent login.
        PublishWsStatus(JsonSerializer.SerializeToElement(new
        {
            accountId = session.AccountId, collectorState = state, collectorOnly = true,
            detail = detail ?? (state == "running" ? "独立采集会话正在后台运行。" : "独立采集会话状态已更新。"),
        }));
    }

    private async Task TryCompleteDedicatedLoginAsync(WsWebViewSession session, WebView2 collector, long epoch,
        string readiness, CancellationToken cancellationToken)
    {
        var intent = _dedicatedLoginIntent;
        if (intent is null) return;
        var groupMonitor = session.Purpose == WsAccountPurpose.GroupMonitor;
        bool OwnsLogin() => ReferenceEquals(_dedicatedLoginIntent, intent) && IsWsOpenCurrent(intent.Scope)
            && intent.Scope.Request.AccountId == session.AccountId && (groupMonitor ? _wsGroupMonitorPageActive : _wsChatPageActive) && _hostWindowRenderable
            && intent.Scope.Request.Purpose == session.Purpose && session.CollectorState == "login-visible"
            && App.WsSessions.IsCurrent(session.AccountId, session.Generation, collector)
            && ReferenceEquals(App.WsService.SelectedSession(session.Purpose), session)
            && ReferenceEquals(_wsCollectorLoginRequests.GetValueOrDefault(session.Purpose), session)
            && ReferenceEquals(_wsView, collector) && _wsCollectorEpoch.GetValueOrDefault(collector) == epoch
            && IsAllowedWsPopupNavigation(collector.CoreWebView2?.Source);
        if (!OwnsLogin()) return;

        var ready = !groupMonitor && readiness == "已连接";
        if (groupMonitor && readiness == "available")
        {
            try { ready = await ExecuteCollectorScriptAsync(session, BuildDedicatedLoginSurfaceProbeScript(), cancellationToken) == "true"; }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
            catch (Exception error) when (error is TimeoutException or System.Runtime.InteropServices.COMException or InvalidOperationException) { }
        }
        if (!OwnsLogin() || !intent.Confirmation.Observe(session.Generation, epoch, ready, Environment.TickCount64)) return;
        _dedicatedLoginIntent = null;
        _wsCollectorLoginRequests.Remove(session.Purpose);
        SyncPooledWsPresentation();
        RequestWsOverlayResize();
        PublishCollectorState(session, "awaiting-login");
        await StartWsCollectorAsync(session, cancellationToken);
        if (groupMonitor && IsWsOpenCurrent(intent.Scope) && App.WsSessions.IsCurrent(session.AccountId, session.Generation, collector)
            && session.CollectorState == "running" && _wsCollectorStarted.Contains(collector)
            && _wsCollectorEpoch.GetValueOrDefault(collector) == epoch)
            PublishWsStatus(JsonSerializer.SerializeToElement(new
            {
                accountId = session.AccountId, collectorOnly = true, collectorState = session.CollectorState,
                dedicatedLoginCompleted = true, dedicatedLoginRequestId = intent.RequestId,
            }));
    }

    internal static string BuildDedicatedLoginSurfaceProbeScript() => """
        (() => {
          if (location.origin !== 'https://web.whatsapp.com' || !navigator.onLine || document.visibilityState !== 'visible') return false;
          const visible = node => node?.getClientRects().length > 0 && !node.closest('[hidden], [inert], [aria-hidden="true"]')
            && (node.checkVisibility ? node.checkVisibility({checkOpacity:true, checkVisibilityCSS:true}) : getComputedStyle(node).visibility === 'visible');
          if ([...document.querySelectorAll('[role="dialog"], [role="alertdialog"], [aria-modal="true"], [data-testid="qrcode"], canvas[aria-label*="QR" i], [data-ref] canvas')].some(visible)) return false;
          const lists = [...document.querySelectorAll('#pane-side, [data-testid="chat-list"], [data-testid="chatlist"], [aria-label="Chat list" i], [aria-label="聊天列表"], [aria-label="聊天清單"]')]
            .filter(node => visible(node) && !node.closest('#main'));
          const outer = lists.filter(node => !lists.some(other => other !== node && other.contains(node)));
          if (outer.length !== 1) return false;
          const list = outer[0];
          const sidebar = list.closest('#side, aside, [role="complementary"], [data-testid="chat-list-panel"]');
          if (!sidebar || !visible(sidebar)) return false;
          // A visible conversation list and its separate sidebar controls show
          // that the dedicated profile is ready. No account or chat text is read.
          const controls = sidebar.querySelectorAll('input:not([type]), input[type="text"], input[type="search"], [role="searchbox"], [role="textbox"], [contenteditable="true"], [role="tab"], [role="tablist"], [aria-pressed], [data-testid="chat-list-search"]');
          return [...controls].some(node => visible(node) && !list.contains(node) && !node.closest('#main'));
        })()
        """;

    private async Task EnsureWsCollectorInitializedAsync(WsWebViewSession session, CancellationToken cancellationToken, Func<bool> openCurrent)
    {
#if STAGE51_ISOLATED_UI
        await Task.CompletedTask;
        throw new InvalidOperationException("隔离验收环境不连接采集会话。");
#else
        var view = session.CollectorView ?? throw new InvalidOperationException("独立采集容器不存在。");
        if (view.CoreWebView2 is not null && _wsCollectorCleanup.ContainsKey(view)) return;
        await _wsProfileInitialization.InitializeAsync(view, session.AccountId, session.Purpose, collector: true, cancellationToken,
            assertCurrent: () =>
            {
                if (!openCurrent() || !App.WsSessions.IsCurrent(session.AccountId, session.Generation, view)) throw new WsOpenContextChangedException();
            });
        cancellationToken.ThrowIfCancellationRequested();
        if (!openCurrent() || !App.WsSessions.IsCurrent(session.AccountId, session.Generation, view)) throw new WsOpenContextChangedException();
        var core = view.CoreWebView2 ?? throw new InvalidOperationException("独立采集页面初始化失败。");
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.AreDefaultContextMenusEnabled = true;
        var navigation = new WsNavigationLifecycle(session.AccountId, session.Generation, "collector");
        _wsNavigation[view] = navigation;
        _wsCollectorEpoch[view] = 0;
        void MessageReceived(CoreWebView2 sender, CoreWebView2WebMessageReceivedEventArgs args)
            => OnWsWebMessageReceived(session.AccountId, session.Generation, view, sender, args);
        void NavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs args)
        {
            OnWsNavigationStarting(sender, args);
            navigation.Starting(args.NavigationId, args.Cancel, args.IsUserInitiated && !args.IsRedirected);
            if (args.Cancel || !App.WsSessions.IsCurrent(session.AccountId, session.Generation, view)) return;
            _wsCollectorStarted.Remove(view);
            _ = RetireWsCaptureProducerAsync(view);
            _wsCollectorEpoch[view] = _wsCollectorEpoch.GetValueOrDefault(view) + 1;
            if (session.CollectorHeartbeatEnabled && session.CollectorState != "login-visible") PublishCollectorState(session, "awaiting-login");
        }
        async void NavigationCompleted(object? sender, CoreWebView2NavigationCompletedEventArgs args)
        {
            try
            {
                if (!App.WsSessions.IsCurrent(session.AccountId, session.Generation, view)) return;
                var completion = navigation.Completed(args.NavigationId, args.IsSuccess,
                    args.WebErrorStatus == CoreWebView2WebErrorStatus.OperationCanceled,
                    string.Equals(core.Source, "about:blank", StringComparison.OrdinalIgnoreCase));
                if (!session.CollectorHeartbeatEnabled) return;
                if (completion.Outcome is "policy-cancelled" or "operation-cancelled" or "stale-navigation" or "ignored-duplicate-or-disposed" or "isolated-document") return;
                if (!args.IsSuccess)
                {
                    PublishCollectorState(session, "error", "独立采集页面加载失败，请重新打开采集登录。");
                    return;
                }
                await HeartbeatPooledWsSessionAsync(session, true, CancellationToken.None);
            }
            catch
            {
                if (session.CollectorHeartbeatEnabled && session.CollectorState != "reconnecting")
                    PublishCollectorState(session, "error", "独立采集页面初始化失败，请重新打开采集登录。");
            }
        }
        void NewWindowRequested(object? sender, CoreWebView2NewWindowRequestedEventArgs args) => OnWsNewWindowRequested(sender, args);
        // Transport diagnostics belong to this specific collector generation.
        // Only publish first observations. URLs, headers and frames are never persisted.
        CoreWebView2DevToolsProtocolEventReceiver? wsCreated = null;
        bool httpsObserved = false, wssObserved = false;
        bool OwnsNetworkObservation() => session.Purpose == WsAccountPurpose.GroupMonitor
            && App.WsSessions.IsCurrent(session.AccountId, session.Generation, view)
            && IsAllowedWsPopupNavigation(core.Source);
        void ReportNetworkObservation() => PublishWsStatus(JsonSerializer.SerializeToElement(new
        {
            accountId = session.AccountId, collectorOnly = true, collectorState = session.CollectorState,
            detail = $"专用群组会话网络观察 · HTTPS {(httpsObserved ? "已收到响应" : "待观察")} · WebSocket {(wssObserved ? "已请求连接" : "待观察")}"
        }));
        void ObserveHttps(CoreWebView2 sender, CoreWebView2WebResourceResponseReceivedEventArgs args)
        {
            if (httpsObserved || !OwnsNetworkObservation() || !IsAllowedWsPopupNavigation(args.Request.Uri)) return;
            httpsObserved = true;
            ReportNetworkObservation();
        }
        void ObserveSocket(object? sender, CoreWebView2DevToolsProtocolEventReceivedEventArgs args)
        {
            if (wssObserved || !OwnsNetworkObservation()) return;
            using var parameters = JsonDocument.Parse(args.ParameterObjectAsJson);
            if (!Uri.TryCreate(StringValue(parameters.RootElement, "url"), UriKind.Absolute, out var uri)
                || uri.Scheme != "wss" || uri.Host != "web.whatsapp.com") return;
            wssObserved = true;
            ReportNetworkObservation();
        }
        if (session.Purpose == WsAccountPurpose.GroupMonitor)
        {
            await core.CallDevToolsProtocolMethodAsync("Network.enable", "{}");
            cancellationToken.ThrowIfCancellationRequested();
            if (!App.WsSessions.IsCurrent(session.AccountId, session.Generation, view)) throw new WsOpenContextChangedException();
            wsCreated = core.GetDevToolsProtocolEventReceiver("Network.webSocketCreated");
            wsCreated.DevToolsProtocolEventReceived += ObserveSocket;
            core.WebResourceResponseReceived += ObserveHttps;
        }
        core.WebMessageReceived += MessageReceived;
        core.NavigationStarting += NavigationStarting;
        core.NavigationCompleted += NavigationCompleted;
        core.NewWindowRequested += NewWindowRequested;
        _wsCollectorCleanup[view] = () =>
        {
            if (wsCreated is not null) wsCreated.DevToolsProtocolEventReceived -= ObserveSocket;
            core.WebResourceResponseReceived -= ObserveHttps;
            navigation.Dispose();
            _ = RetireWsCaptureProducerAsync(view);
            _wsNavigation.Remove(view);
            _wsCollectorEpoch.Remove(view);
            core.WebMessageReceived -= MessageReceived;
            core.NavigationStarting -= NavigationStarting;
            core.NavigationCompleted -= NavigationCompleted;
            core.NewWindowRequested -= NewWindowRequested;
        };
        navigation.Request("explicit-collector-login", explicitBoundary: true);
        core.Navigate("https://web.whatsapp.com/");
#endif
    }

    private static async Task<string> ExecuteCollectorScriptAsync(WsWebViewSession session, string script, CancellationToken cancellationToken = default)
    {
        var core = session.CollectorView?.CoreWebView2 ?? throw new InvalidOperationException("独立采集页面尚未打开。");
        return await core.ExecuteScriptAsync(script).AsTask().WaitAsync(TimeSpan.FromSeconds(12), cancellationToken);
    }

    private bool OwnsGroupFilterScope(WsWebViewSession session, WebView2 collector, WsCaptureProducer producer, WsGroupFilterScope filter)
        => producer.GroupFilterScope == filter && session.Purpose == WsAccountPurpose.GroupMonitor
            && _wsAccountPurposes.GetValueOrDefault(session.AccountId) == session.Purpose
            && filter.RouteGeneration == Volatile.Read(ref _routeGeneration) && filter.ShellGeneration == Volatile.Read(ref _shellDocumentGeneration)
            && (filter.AutomaticGeneration is { } generation
                ? filter.VerifyGroupIdentities && OwnsAutomaticGroupGeneration(session, collector, producer, generation)
                : (_wsGroupMonitorPageActive || _wsGroupDirectoryPageActive) && _currentRoute == "ws-group-workbench"
                    && (!filter.VerifyGroupIdentities || IsGroupIdentityVerificationContext(session, collector)))
            && string.Equals(_wsPresentationAccountId, session.AccountId, StringComparison.OrdinalIgnoreCase)
            && !ReferenceEquals(collector, _wsView) && IsAllowedWsPopupNavigation(collector.CoreWebView2?.Source)
            && CaptureProducerCurrent(session, collector, producer);

    private bool IsGroupIdentityVerificationContext(WsWebViewSession session, WebView2 collector)
        => _wsGroupDirectoryPageActive && _currentRoute == "ws-group-workbench" && session.Purpose == WsAccountPurpose.GroupMonitor
            && string.Equals(_wsPresentationAccountId, session.AccountId, StringComparison.OrdinalIgnoreCase)
            && ReferenceEquals(collector.Parent, WsCollectorHost) && !collector.IsHitTestVisible;

    private bool CanAutomaticallyVerifyGroups(WsWebViewSession session, WebView2 collector)
    {
#if S5_QA_ISOLATED
        // The shell's account selection is independent of the last account that opened a login page.
        return S5QaRuntime.LiveWhatsAppAllowed && _currentRoute == "ws-group-workbench" && _workbenchNavigationId is null
            && _wsBoundsShellGeneration == Volatile.Read(ref _shellDocumentGeneration)
            && _wsPresentationAccountId == session.AccountId && session.Purpose == WsAccountPurpose.GroupMonitor
            && _pendingGroupCollectorOpen is null && !_wsCollectorLoginRequests.ContainsKey(session.Purpose)
            && !ReferenceEquals(collector, _wsView) && ReferenceEquals(collector.Parent, WsCollectorHost) && !collector.IsHitTestVisible;
#else
        return false;
#endif
    }

    private bool OwnsAutomaticGroupGeneration(WsWebViewSession session, WebView2 collector, WsCaptureProducer producer, string generation)
        => generation == FormattableString.Invariant($"{session.Generation}:{producer.Epoch}")
            && IsGroupDiscoveryReady(session, collector, producer) && CanAutomaticallyVerifyGroups(session, collector);

    private static async Task CancelCollectorGroupFilterAsync(WsWebViewSession session, WsCaptureProducer producer, WsGroupFilterScope filter)
    {
        if (producer.GroupFilterScope != filter) return;
        producer.GroupFilterScope = null;
        try
        {
            if (session.CollectorView?.CoreWebView2 is not { } core || !IsAllowedWsPopupNavigation(core.Source)) return;
            var sessionId = JsonSerializer.Serialize(producer.SessionId);
            var token = JsonSerializer.Serialize(filter.Token);
            await ExecuteScriptBoundedAsync(core, $"if(window.__zhikeWsCaptureSession==={sessionId})window.__zhikeWsCancelGroupFilter?.({token}); void 0;",
                TimeSpan.FromSeconds(1), CancellationToken.None);
        }
        catch (Exception exception)
        {
            Debug.WriteLine($"Group filter cleanup lost its WebView: {exception.GetType().Name}.");
        }
    }

    private Task<WsGroupFilterPollResult> ExecuteCollectorGroupFilterAsync(WsWebViewSession session, WebView2 collector, WsCaptureProducer producer,
        WsGroupFilterScope filter, CancellationToken cancellationToken)
    {
        var sessionId = JsonSerializer.Serialize(producer.SessionId);
        var token = JsonSerializer.Serialize(filter.Token);
        var verify = filter.VerifyGroupIdentities ? "true" : "false";
        var script = $$"""
            JSON.stringify((() => {
              if (window.__zhikeWsCaptureSession !== {{sessionId}}) return { bridgeState:'capture-replaced' };
              if (typeof window.__zhikeWsDiscoverGroupFilter !== 'function') return { bridgeState:'entry-missing' };
              return { bridgeState:'adapter-reply', reply:window.__zhikeWsDiscoverGroupFilter({{token}}, {{verify}}) };
            })())
            """;
        return WsGroupFilterPolling.RunAsync(deadline => ExecuteCollectorScriptAsync(session, script, deadline),
            () => OwnsGroupFilterScope(session, collector, producer, filter), WsGroupFilterPolling.Budget(filter.VerifyGroupIdentities), cancellationToken);
    }

    private async Task RetireDedicatedRelinkSessionAsync(WsWebViewSession session)
    {
        if (session.Purpose != WsAccountPurpose.GroupMonitor || session.CollectorView is not { } collector
            || !App.WsSessions.IsCurrent(session.AccountId, session.Generation, collector)) return;
        if (_dedicatedLoginIntent?.Scope.Request.AccountId == session.AccountId) _dedicatedLoginIntent = null;
        if (ReferenceEquals(_wsCollectorLoginRequests.GetValueOrDefault(session.Purpose), session))
            _wsCollectorLoginRequests.Remove(session.Purpose);
        SyncPooledWsPresentation();
        RequestWsOverlayResize();
        await StopWsCollectorAsync(session, "paused");
        PublishCollectorState(session, "paused", WsDedicatedRelinkGuard.Reason);
    }

    private async Task StopWsCollectorAsync(WsWebViewSession session, string state)
    {
        var view = session.CollectorView;
        if (view is null || !App.WsSessions.IsCurrent(session.AccountId, session.Generation, view)) return;
        // Revoke host ingress first; callbacks queued before pause cannot write.
        _wsCollectorMonitorStatus.Remove(session.AccountId);
        PublishCollectorState(session, state);
        _wsCollectorEpoch[view] = _wsCollectorEpoch.GetValueOrDefault(view) + 1;
        _wsCollectorStarted.Remove(view);
        var retire = RetireWsCaptureProducerAsync(view);
        if (view.CoreWebView2 is not null)
            try { await ExecuteCollectorScriptAsync(session, "window.__zhikeStopCapture?.(); void 0;"); } catch { }
        await retire;
    }

    // Caller owns the collector operation gate and has independently probed login.
    private async Task StartWsCollectorAsync(WsWebViewSession session, CancellationToken cancellationToken)
    {
#if STAGE51_ISOLATED_UI
        await Task.CompletedTask;
#else
        var view = session.CollectorView;
        if (view?.CoreWebView2 is null || !App.WsSessions.IsCurrent(session.AccountId, session.Generation, view)
            || session.CollectorState is "paused" or "login-visible" or "not-started" or "error") return;
        if (!IsAllowedWsPopupNavigation(view.CoreWebView2.Source)) return;
        var epoch = _wsCollectorEpoch.GetValueOrDefault(view);
        cancellationToken.ThrowIfCancellationRequested();
#if S5_QA_ISOLATED
        if (session.Purpose == WsAccountPurpose.GroupMonitor && S5QaRuntime.LiveWhatsAppAllowed)
        {
            bool Current() => App.WsSessions.IsCurrent(session.AccountId, session.Generation, view)
                && _wsCollectorEpoch.GetValueOrDefault(view) == epoch;
            if (!await CheckDedicatedSlotAsync(session.AccountId, false, true, Current, cancellationToken))
            {
                if (Current())
                {
                    await RetireDedicatedRelinkSessionAsync(session);
                }
                return;
            }
            if (!Current()) return;
        }
#endif
        if (_wsCollectorStarted.Contains(view)) { PublishCollectorState(session, "running"); return; }
        PublishCollectorState(session, "running");
        try
        {
            var producer = new WsCaptureProducer(session.Generation, epoch);
            _wsCaptureProducers[view] = producer;
            var installed = ParseWebViewJsonResult(await ExecuteCollectorScriptAsync(session,
                $"window.__zhikeWsCollectorRole='background';window.__zhikeWsCollectorPurpose={JsonSerializer.Serialize(session.Purpose)};window.__zhikeWsCaptureSession={JsonSerializer.Serialize(producer.SessionId)};\n" + BuildWsCollectorScript(session.AccountId)
                + "\nJSON.stringify({supported:typeof window.__zhikeWsDiscoverAll==='function' && typeof window.__zhikeWsBackgroundTick==='function' && (window.__zhikeWsCollectorPurpose!=='group-monitor' || typeof window.__zhikeWsDiscoverGroupFilter==='function')});", cancellationToken));
            if (installed.ValueKind != JsonValueKind.Object || !GetBool(installed, "supported"))
                throw new InvalidOperationException("独立采集脚本未就绪。");
            cancellationToken.ThrowIfCancellationRequested();
            if (!App.WsSessions.IsCurrent(session.AccountId, session.Generation, view)
                || _wsCollectorEpoch.GetValueOrDefault(view) != epoch || session.CollectorState != "running") return;
            if (_wsCollectorMonitor.TryGetValue(session.AccountId, out var monitor))
                await ExecuteCollectorScriptAsync(session, $"window.__zhikeWsConfigureGroupMonitor?.({monitor.GetRawText()}); void 0;");
            if (_wsCollectorMonitorRunning.Contains(session.AccountId))
                await ExecuteCollectorScriptAsync(session, "window.__zhikeWsGroupMonitorStart?.(); void 0;");
            if (!CaptureProducerCurrent(session, view, producer)) return;
            _wsCollectorStarted.Add(view);
            if (IsGroupDiscoveryReady(session, view, producer)) PublishCollectorState(session, "running", "独立群组采集会话已就绪。");
        }
        catch when (!session.CollectorHeartbeatEnabled || epoch != _wsCollectorEpoch.GetValueOrDefault(view))
        {
            // The failure belongs to the prior document or a cancelled start.
            return;
        }
#endif
    }

    private async Task<WsCaptureAuthorityDto?> GetCollectorAuthorityAsync(ApiClient api, WsCaptureScopeDto scope,
        WsCaptureProducer producer, Func<bool> ownsSource, CancellationToken cancellationToken)
    {
        if (!ownsSource()) return null;
        if (producer.Authorities.TryGetValue(scope, out var cached)) return cached;
        // Both the heartbeat and a queued scan use the same session and epoch.
        // Recover outstanding work before acquiring a lease for a new producer.
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(TimeSpan.FromSeconds(15));
        await FlushWsQueueAsync(deadline.Token, waitForTurn: true);
        if (!ownsSource() || await HasPendingWsCaptureScopeAsync(scope, deadline.Token) || !ownsSource()) return null;
        if (producer.Authorities.TryGetValue(scope, out cached)) return cached;
        var authority = await api.AcquireWsCaptureAuthorityAsync(scope, deadline.Token);
        if (!ownsSource())
        {
            await RevokeWsCaptureAuthoritiesAsync([new(scope, authority)]);
            return null;
        }
        producer.Authorities[scope] = authority;
        return authority;
    }

    private async Task RetireWsCaptureProducerAsync(WebView2 view)
    {
#if S5_QA_ISOLATED
        if (_visibleIncrementalCapture?.Session.View == view)
            await StopVisibleIncrementalCaptureAsync("当前会话已关闭、导航或退出登录。");
#endif
        if (!_wsCaptureProducers.Remove(view, out var producer)) return;
        await RevokeWsCaptureAuthoritiesAsync(producer.Authorities.ToArray());
    }

    private async Task RevokeWsCaptureAuthoritiesAsync(IReadOnlyList<KeyValuePair<WsCaptureScopeDto, WsCaptureAuthorityDto>> authorizations)
    {
        var revocations = authorizations.Select(pair => new WsCaptureRevocation(pair.Key, pair.Value.AuthorityEpoch)).ToArray();
        if (revocations.Length == 0) return;
        // Block already-peeked queue entries before the first await. Persist
        // the marker even if Sidecar is offline so restart cannot replay them.
        foreach (var revocation in revocations)
            _wsPendingCaptureRevocations.TryAdd(revocation.AuthorityEpoch, revocation);
        await _wsQueue.EnqueueCaptureRevocationsAsync(revocations);
        _ = FlushWsQueueAsync();
    }

    private async Task FlushWsCaptureRevocationsAsync(ApiClient api, IReadOnlyList<QueueItem> items,
        CancellationToken cancellationToken)
    {
        var pending = new List<(string Id, WsCaptureRevocation Revocation)>();
        foreach (var item in items.Where(item => item.Route == LocalQueue.CaptureRevocationRoute))
        {
            var revocation = LocalQueue.DeserializePayload<WsCaptureRevocation>(item.PayloadJson);
            if (revocation is null || revocation.Scope is null || revocation.AuthorityEpoch <= 0)
                throw new InvalidDataException("WS 采集授权撤销记录无法验证。");
            var registered = _wsPendingCaptureRevocations.GetOrAdd(revocation.AuthorityEpoch, revocation);
            if (registered != revocation) throw new InvalidDataException("WS 采集授权撤销范围不一致。");
            pending.Add((item.Id, revocation));
        }
        foreach (var (id, revocation) in pending)
        {
            using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            deadline.CancelAfter(TimeSpan.FromSeconds(3));
            try { await api.RevokeWsCaptureAuthorityAsync(revocation.Scope, revocation.AuthorityEpoch, deadline.Token); }
            catch (WsCaptureRequestException error) when (error.Code == "WS_CAPTURE_STALE_AUTHORITY") { }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
            catch (Exception error) when (error is HttpRequestException or OperationCanceledException or ObjectDisposedException) { break; }

            await _wsQueue.RemoveAsync(id, cancellationToken);
            _wsPendingCaptureRevocations.TryRemove(new KeyValuePair<long, WsCaptureRevocation>(revocation.AuthorityEpoch, revocation));
        }
    }

    private bool HasPendingWsCaptureRevocation(WsIngestBatchRequestDto request)
        => _wsPendingCaptureRevocations.TryGetValue(request.AuthorityEpoch, out var revocation)
            && revocation.Scope.SessionId == request.SessionId;

    private void ForgetWsCaptureAuthority(WsIngestBatchRequestDto request)
    {
        var producer = _wsCaptureProducers.Values.FirstOrDefault(candidate => candidate.SessionId == request.SessionId);
        if (producer is null) return;
        var obsolete = producer.Authorities.FirstOrDefault(entry => entry.Value.AuthorityEpoch == request.AuthorityEpoch);
        if (obsolete.Key is not null) producer.Authorities.Remove(obsolete.Key);
    }

    private static bool CanArmDedicatedLogin(string collectorState, string purpose, string loginRequestId)
    {
        if (collectorState is not ("not-started" or "awaiting-login" or "error")
            || loginRequestId.Length != 32 || !Guid.TryParseExact(loginRequestId, "N", out _)) return false;
#if S5_QA_ISOLATED
        return S5QaRuntime.LiveWhatsAppAllowed && purpose == WsAccountPurpose.GroupMonitor;
#else
        return false;
#endif
    }

    private bool CancelDedicatedSignIn(WsWebViewSession session)
    {
        if (_dedicatedLoginIntent is not { } intent || intent.Scope.Request.AccountId != session.AccountId) return false;
        _dedicatedLoginIntent = null;
        return ReferenceEquals(_wsCollectorLoginRequests.GetValueOrDefault(session.Purpose), session)
            && App.WsService.IsCurrent(intent.Scope.Request);
    }

    private void LeaveDedicatedLoginPresentation()
    {
        if (!_wsCollectorLoginRequests.TryGetValue(WsAccountPurpose.GroupMonitor, out var session)) return;
        var interruptedSignIn = CancelDedicatedSignIn(session);
        _wsCollectorLoginRequests.Remove(WsAccountPurpose.GroupMonitor);
        if (session.CollectorState == "login-visible")
            PublishCollectorState(session, interruptedSignIn ? "not-started" : "paused");
    }

    private async Task<BridgeResponse> HandleCollectorActionAsync(string requestId, string accountId, string action,
        WsOpenScope? openScope, string loginRequestId, CancellationToken cancellationToken)
    {
#if STAGE51_ISOLATED_UI
        await Task.CompletedTask;
        return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "COLLECTOR_ISOLATED_PREVIEW", "隔离验收环境不会连接 WhatsApp 采集会话。");
#else
        if (openScope is not null) await OpenWsOverlayAsync(openScope, collector: true, cancellationToken: cancellationToken);
        if (!App.WsService.TryGetSession(accountId, out var session) || session?.CollectorView is not { } collector
            || !_wsCollectorGates.TryGetValue(collector, out var gate))
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "COLLECTOR_NOT_STARTED", "请先打开独立采集登录并扫码。");
        var interruptedSignIn = CancelDedicatedSignIn(session);
        if (action == "pause-collector")
        {
            PublishCollectorState(session, "paused");
            _wsCollectorEpoch[collector] = _wsCollectorEpoch.GetValueOrDefault(collector) + 1;
        }
        if (!await gate.WaitAsync(TimeSpan.FromSeconds(15), cancellationToken))
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "COLLECTOR_BUSY", "独立采集页面正在响应，请稍后重试。");
        try
        {
            if (!App.WsSessions.IsCurrent(accountId, session.Generation, collector))
                return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "COLLECTOR_NOT_STARTED", "采集会话已关闭，请重新打开。");
#if S5_QA_ISOLATED
            if (session.Purpose == WsAccountPurpose.GroupMonitor && S5QaRuntime.LiveWhatsAppAllowed
                && (action == "open-collector" || action == "resume-collector")
                && !await CheckDedicatedSlotAsync(accountId, false, false,
                    () => App.WsSessions.IsCurrent(accountId, session.Generation, collector), cancellationToken))
            {
                if (!App.WsSessions.IsCurrent(accountId, session.Generation, collector)) throw new WsOpenContextChangedException();
                await RetireDedicatedRelinkSessionAsync(session);
                return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_DEDICATED_RELINK_REQUIRED", WsDedicatedRelinkGuard.Reason);
            }
#endif
            if (action == "open-collector")
            {
                if (openScope is null || !IsWsOpenCurrent(openScope)) throw new WsOpenContextChangedException();
                var wasError = session.CollectorState == "error";
                var armLogin = CanArmDedicatedLogin(session.CollectorState, session.Purpose, loginRequestId);
                await EnsureWsCollectorInitializedAsync(session, cancellationToken, () => IsWsOpenCurrent(openScope));
                if (!IsWsOpenCurrent(openScope)) throw new WsOpenContextChangedException();
                if (session.CollectorState is "paused" or "running") armLogin = false;
                await StopWsCollectorAsync(session, "login-visible");
                if (!IsWsOpenCurrent(openScope))
                {
                    await StopWsCollectorAsync(session, "paused");
                    throw new WsOpenContextChangedException();
                }
                if (wasError && collector.CoreWebView2 is not null)
                {
                    if (_wsNavigation.TryGetValue(collector, out var navigation)) navigation.Request("explicit-collector-reconnect", explicitBoundary: true);
                    collector.CoreWebView2.Reload();
                }
                if (armLogin && session.CollectorState == "login-visible")
                    _dedicatedLoginIntent = new(openScope, loginRequestId, new(session.Generation));
                _wsCollectorLoginRequests[session.Purpose] = session;
                SyncPooledWsPresentation();
                await ResizeWsOverlayFromDomAsync(cancellationToken);
                RequestWsOverlayResize();
                return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, JsonSerializer.SerializeToElement(new
                {
                    accountId, collectorState = session.CollectorState, loginVisible = true,
                    detail = _dedicatedLoginIntent?.Scope == openScope
                        ? (session.Purpose == WsAccountPurpose.GroupMonitor
                            ? "请登录专用账号。登录完成后会自动识别群组，核实过的群会保存到此账号的目录。"
                            : "请扫码登录独立采集会话。连接后自动开始同步可见列表。")
                        : "已打开独立采集会话。",
                }));
            }
            if (collector.CoreWebView2 is null)
                return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "COLLECTOR_NOT_STARTED", "请先打开独立采集登录并扫码。");
            if (ReferenceEquals(_wsCollectorLoginRequests.GetValueOrDefault(session.Purpose), session))
                _wsCollectorLoginRequests.Remove(session.Purpose);
            if (action == "pause-collector" || (action == "hide-collector" && session.CollectorState == "login-visible"))
                await StopWsCollectorAsync(session, action == "hide-collector" && interruptedSignIn ? "not-started" : "paused");
            else if (action == "resume-collector")
            {
                var groupMonitor = session.Purpose == WsAccountPurpose.GroupMonitor;
                if (groupMonitor) SyncPooledWsPresentation();
                var epoch = _wsCollectorEpoch.GetValueOrDefault(collector);
                var readiness = groupMonitor
                    ? await ProbeWsGroupCollectorReadinessAsync(session, collector, cancellationToken)
                    : (await ProbeWsLoginStateAsync(accountId, collector, session.Generation, cancellationToken, publishStatus: false)).status;
                if (!App.WsSessions.IsCurrent(accountId, session.Generation, collector)
                    || epoch != _wsCollectorEpoch.GetValueOrDefault(collector) || readiness == "context-changed")
                    return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "COLLECTOR_CONTEXT_CHANGED", "采集页面已改变，请重试。");
                if (readiness == "relink-blocked")
                {
                    await RetireDedicatedRelinkSessionAsync(session);
                    return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_DEDICATED_RELINK_REQUIRED", WsDedicatedRelinkGuard.Reason);
                }
                PublishCollectorState(session, readiness is "unobserved" or "连接失败" ? "error" : "awaiting-login");
                if (readiness == (groupMonitor ? "available" : "已连接")) await StartWsCollectorAsync(session, cancellationToken);
            }
            SyncPooledWsPresentation();
            await ResizeWsOverlayFromDomAsync(cancellationToken);
            RequestWsOverlayResize();
            return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion,
                JsonSerializer.SerializeToElement(new { accountId, collectorState = session.CollectorState, loginVisible = false }));
        }
        catch (WsProfileInitializationException)
        {
            await CloseWsOverlayAsync(session.AccountId, CancellationToken.None);
            throw;
        }
        catch (WsOpenContextChangedException) { throw; }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            await StopWsCollectorAsync(session, "paused");
            throw;
        }
        catch
        {
            await StopWsCollectorAsync(session, "error");
            throw;
        }
        finally { gate.Release(); }
#endif
    }

    private async Task<BridgeResponse> ExecuteCollectorCommandAsync(string requestId, string accountId, string script, CancellationToken cancellationToken,
        bool explicitGroupDiscovery = false, bool groupFilterDiscovery = false, bool verifyGroupIdentities = false, string? automaticGeneration = null)
    {
        if (!App.WsService.TryGetSession(accountId, out var session) || session?.CollectorView is not { } collector
            || collector.CoreWebView2 is null || !_wsCollectorGates.TryGetValue(collector, out var gate))
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "COLLECTOR_NOT_STARTED", "请先打开独立采集登录并扫码。");
        var requestRoute = Volatile.Read(ref _routeGeneration);
        var requestShell = Volatile.Read(ref _shellDocumentGeneration);
        if (!await gate.WaitAsync(TimeSpan.FromSeconds(verifyGroupIdentities ? 2 : 15), cancellationToken))
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "COLLECTOR_BUSY", "独立采集页面正在响应，请稍后重试。");
        WsCaptureProducer? discoveryProducer = null;
        WsGroupFilterScope? groupFilter = null;
        var retainGroupFilter = false;
        try
        {
            if (!App.WsSessions.IsCurrent(accountId, session.Generation, collector) || session.CollectorState != "running"
                || _wsAccountPurposes.GetValueOrDefault(accountId) != session.Purpose)
                return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "COLLECTOR_NOT_READY", "独立采集会话尚未运行，请完成登录并恢复采集。");
            var source = collector.CoreWebView2?.Source;
            if (!IsAllowedWsPopupNavigation(source))
                return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "COLLECTOR_NOT_READY", "独立采集页面尚未就绪，请稍后重试。");
            var epoch = _wsCollectorEpoch.GetValueOrDefault(collector);
            if (explicitGroupDiscovery)
            {
                if (!_wsCaptureProducers.TryGetValue(collector, out discoveryProducer) || !IsGroupDiscoveryReady(session, collector, discoveryProducer))
                    return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "COLLECTOR_NOT_READY", "独立采集页面尚未就绪，请稍后重试。");
                if (verifyGroupIdentities && (requestRoute != Volatile.Read(ref _routeGeneration) || requestShell != Volatile.Read(ref _shellDocumentGeneration)))
                    return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "COLLECTOR_CONTEXT_CHANGED", "群组工作区已切换。");
                if (automaticGeneration is not null && !OwnsAutomaticGroupGeneration(session, collector, discoveryProducer, automaticGeneration))
                    return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "COLLECTOR_CONTEXT_CHANGED", "当前专用账号或采集会话已切换，等待下一次自动核实。");
                if (verifyGroupIdentities && automaticGeneration is null && !IsGroupIdentityVerificationContext(session, collector))
                    return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "GROUP_IDENTITY_VERIFICATION_UNAVAILABLE", "请在群组管理页选择当前已启动的专用后台账号后重试。");
                discoveryProducer.GroupDiscoveryScanId = string.Empty;
                discoveryProducer.GroupDiscoveryProgress = default;
            }
            if (groupFilterDiscovery && discoveryProducer is not null)
            {
                if (discoveryProducer.GroupFilterScope is { } previousFilter)
                    await CancelCollectorGroupFilterAsync(session, discoveryProducer, previousFilter);
                groupFilter = new(Guid.NewGuid().ToString("N"), requestRoute, requestShell, verifyGroupIdentities, automaticGeneration);
                discoveryProducer.GroupFilterScope = groupFilter;
            }
            WsGroupFilterPollResult? poll = groupFilter is not null && discoveryProducer is not null
                ? await ExecuteCollectorGroupFilterAsync(session, collector, discoveryProducer, groupFilter, cancellationToken)
                : null;
            var result = poll?.Reply ?? ParseWebViewJsonResult(await ExecuteCollectorScriptAsync(session, script, cancellationToken));
            cancellationToken.ThrowIfCancellationRequested();
            var contextChanged = !App.WsSessions.IsCurrent(accountId, session.Generation, collector) || session.CollectorState != "running"
                || _wsAccountPurposes.GetValueOrDefault(accountId) != session.Purpose
                || epoch != _wsCollectorEpoch.GetValueOrDefault(collector) || source != collector.CoreWebView2?.Source
                || (discoveryProducer is not null && !CaptureProducerCurrent(session, collector, discoveryProducer));
            if (poll is { } groupPoll && groupFilter is not null && discoveryProducer is not null)
            {
                var filterFailure = contextChanged || !OwnsGroupFilterScope(session, collector, discoveryProducer, groupFilter)
                    ? WsGroupFilterPolling.ScopeChanged(groupPoll.ElapsedMs) : groupPoll.Failure;
                if (filterFailure is not null)
                {
                    var failure = new Dictionary<string, object>
                    {
                        ["supported"] = false,
                        ["reason"] = filterFailure.Reason,
                        ["filterFailure"] = new { source = filterFailure.Source, stage = filterFailure.Stage, code = filterFailure.Code, elapsedMs = filterFailure.ElapsedMs, observation = filterFailure.Observation },
                    };
                    var filterDiagnostic = filterFailure is { Source: "adapter", Reason: "group-filter-unavailable" }
                        ? StringValue(result, "filterDiagnostic") : string.Empty;
                    if (filterDiagnostic is "list-unavailable" or "sidebar-unavailable" or "filter-bar-unverified" or "group-control-unavailable")
                        failure["filterDiagnostic"] = filterDiagnostic;
                    if (filterDiagnostic == "filter-bar-unverified")
                    {
                        var detail = StringValue(result, "filterToolbarDetail");
                        if (detail is "toolbar-not-found" or "control-family-unverified" or "active-unobserved" or "active-conflicting" or "controls-conflicting")
                            failure["filterToolbarDetail"] = detail;
                    }
                    return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, JsonSerializer.SerializeToElement(failure));
                }
            }
            else if (contextChanged)
                return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "COLLECTOR_CONTEXT_CHANGED", "采集页面已改变，请重试。");
            if (result.ValueKind != JsonValueKind.Object || result.TryGetProperty("supported", out var supported) && supported.ValueKind == JsonValueKind.False)
                return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "COLLECTOR_NOT_READY", "独立采集页面尚未就绪，请稍后重试。");
            if (verifyGroupIdentities && StringValue(result, "coverage") != "page-list-limit")
                return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "GROUP_IDENTITY_VERIFICATION_UNAVAILABLE", "本次未取得群组身份核实结果，请重新核实。");
            if (StringValue(result, "coverage") == "verified-visible-sidebar")
            {
                if (groupFilter is null || discoveryProducer is null || !OwnsGroupFilterScope(session, collector, discoveryProducer, groupFilter)
                    || ProjectVisibleSidebarDiscovery(result) is not { } sidebar)
                    return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "COLLECTOR_NOT_READY", "独立采集页面尚未就绪，请稍后重试。");
                discoveryProducer.GroupDiscoveryScanId = StringValue(sidebar.GetProperty("groupDiscovery"), "scanId");
                retainGroupFilter = true;
                return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, sidebar);
            }
            if (groupFilter is not null && discoveryProducer is not null && StringValue(result, "coverage") == "opened-group-only")
            {
                if (!OwnsGroupFilterScope(session, collector, discoveryProducer, groupFilter)
                    || ProjectOpenedGroupDiscovery(result) is not { } openedGroup)
                    return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "COLLECTOR_NOT_READY", "独立采集页面尚未就绪，请稍后重试。");
                discoveryProducer.GroupDiscoveryScanId = StringValue(openedGroup.GetProperty("groupDiscovery"), "scanId");
                retainGroupFilter = true;
                return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, openedGroup);
            }
            if (discoveryProducer is not null)
            {
                var allowRowStructure = groupFilter is not null && OwnsGroupFilterScope(session, collector, discoveryProducer, groupFilter);
                if (!result.TryGetProperty("groupDiscovery", out var discovery)
                    || ProjectGroupDiscovery(discovery, allowRowStructure, allowRowStructure && verifyGroupIdentities) is not { } groupDiscovery)
                    return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "COLLECTOR_NOT_READY", "本次未取得群组身份核实结果，请重新核实。");
                var coverage = StringValue(groupDiscovery, "coverage");
                var groupConversations = ProjectGroupDiscoveryRows(result, coverage, allowBoundOpenedEvidence: allowRowStructure && verifyGroupIdentities);
                if (verifyGroupIdentities && (!groupDiscovery.TryGetProperty("verification", out _)
                    || groupConversations.Length != GetInt(groupDiscovery, "verifiedGroupCount")
                    || groupConversations.Any(row => StringValue(row, "adapterId") != "web-dom-opened-group")))
                    return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "GROUP_IDENTITY_VERIFICATION_UNAVAILABLE", "本次未取得有效的批量核实结果，请重试。");
                discoveryProducer.GroupDiscoveryScanId = StringValue(groupDiscovery, "scanId");
                retainGroupFilter = groupFilter is not null;
                result = JsonSerializer.SerializeToElement(new
                {
                    supported = true, scanned = GetBool(result, "scanned"), scanning = GetBool(result, "scanning"), coverage,
                    groupDiscovery, groupConversations,
                    unverifiedGroupNames = verifyGroupIdentities ? [] : ProjectUnverifiedGroupNames(result),
                    unverifiedGroupNamesTruncated = !verifyGroupIdentities && GetBool(result, "unverifiedGroupNamesTruncated"),
                });
            }
            else if (result.TryGetProperty("unverifiedGroupNames", out _) || result.TryGetProperty("unverifiedGroupNamesTruncated", out _))
            {
                result = JsonSerializer.SerializeToElement(result.EnumerateObject().Where(property => property.Name is not ("unverifiedGroupNames" or "unverifiedGroupNamesTruncated"))
                    .ToDictionary(property => property.Name, property => property.Value));
            }
            return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, result);
        }
        finally
        {
            try
            {
                if (!retainGroupFilter && groupFilter is not null && discoveryProducer is not null)
                    await CancelCollectorGroupFilterAsync(session, discoveryProducer, groupFilter);
            }
            finally { gate.Release(); }
        }
    }

    private void SyncPooledWsPresentation()
    {
        var purpose = _wsChatPageActive ? WsAccountPurpose.Ordinary
            : _wsGroupMonitorPageActive ? WsAccountPurpose.GroupMonitor : string.Empty;
        var selected = App.WsService.SelectedSession(purpose);
        WebView2? presented = null;
        if (selected is not null
            && _wsAccountPurposes.GetValueOrDefault(_wsPresentationAccountId) == purpose
            && string.Equals(selected.AccountId, _wsPresentationAccountId, StringComparison.OrdinalIgnoreCase))
        {
            if (purpose == WsAccountPurpose.GroupMonitor && ReferenceEquals(_wsCollectorLoginRequests.GetValueOrDefault(purpose), selected))
                presented = selected.CollectorView;
            else if (purpose == WsAccountPurpose.Ordinary)
                presented = selected.View;
        }
        if (presented?.CoreWebView2 is null) presented = null;
        if (!ReferenceEquals(_wsView, presented))
        {
            _wsView = presented;
            _wsViewAccountId = presented is null ? string.Empty : selected!.AccountId;
            Interlocked.Increment(ref _wsGeneration);
            HideWsOverlay();
        }
        var acceptsInput = _hostWindowRenderable && WsOverlayLayer.IsHitTestVisible;
        foreach (var session in App.WsService.Sessions())
        {
            if (session.IsReady && session.Purpose == WsAccountPurpose.Ordinary)
            {
                if (session.View.Parent is Panel prior && !ReferenceEquals(prior, WsOverlayHost)) prior.Children.Remove(session.View);
                if (!WsOverlayHost.Children.Contains(session.View)) WsOverlayHost.Children.Add(session.View);
            }
            var showChat = ReferenceEquals(session.View, presented);
            session.View.Visibility = Visibility.Visible;
            session.View.Opacity = showChat ? 1d : 0d;
            session.View.IsHitTestVisible = showChat && acceptsInput;
            session.View.IsTabStop = showChat && acceptsInput;
            Canvas.SetZIndex(session.View, showChat ? 20 : 0);
            if (session.CollectorView is { } collector)
            {
                if (session.Purpose == WsAccountPurpose.Ordinary)
                {
                    PresentBoardCollector(session, collector);
                    continue;
                }
                var showCollector = ReferenceEquals(collector, presented);
                var target = showCollector ? WsOverlayHost : WsCollectorHost;
                if (collector.Parent is Panel priorCollector && !ReferenceEquals(priorCollector, target)) priorCollector.Children.Remove(collector);
                if (!target.Children.Contains(collector)) target.Children.Add(collector);
                collector.Visibility = Visibility.Visible;
                collector.Opacity = 1d;
                collector.IsHitTestVisible = showCollector && acceptsInput;
                collector.IsTabStop = showCollector && acceptsInput;
                Canvas.SetZIndex(collector, showCollector ? 30 : 0);
            }
        }
    }

    private void AttachLegacyHandlers(CoreWebView2 core)
    {
        DetachLegacyHandlers(core);
        core.WebMessageReceived += OnWebMessageReceived;
        core.NavigationStarting += OnLegacyNavigationStarting;
        core.NewWindowRequested += OnLegacyNewWindowRequested;
        core.NavigationCompleted += OnLegacyNavigationCompleted;
        core.ProcessFailed += OnLegacyProcessFailed;
    }

    private void DetachLegacyHandlers(CoreWebView2 core)
    {
        core.WebMessageReceived -= OnWebMessageReceived;
        core.NavigationStarting -= OnLegacyNavigationStarting;
        core.NewWindowRequested -= OnLegacyNewWindowRequested;
        core.NavigationCompleted -= OnLegacyNavigationCompleted;
        core.ProcessFailed -= OnLegacyProcessFailed;
    }

    private void OnLegacyNavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs args)
    {
        args.Cancel = !IsAllowedNavigation(args.Uri, "zhike.local");
        if (!args.Cancel && IsWorkbenchDocument(args.Uri))
        {
            Interlocked.Increment(ref _shellDocumentGeneration);
            _workbenchNavigationId = args.NavigationId;
            SetCollectorBoardPage(false, "");
            _wsChatPageActive = false;
            _wsGroupMonitorPageActive = false;
            _wsGroupDirectoryPageActive = false;
            _wsPresentationAccountId = string.Empty;
            LeaveDedicatedLoginPresentation();
            _wsCollectorLoginRequests.Clear();
            HideWsOverlay();
#if STAGE51_ISOLATED_UI
            Stage51Isolation.Record("shell-workbench-navigation-started", new { navigationId = args.NavigationId });
#endif
        }
    }

    private void OnLegacyNewWindowRequested(object? sender, CoreWebView2NewWindowRequestedEventArgs args)
    {
        // The product has one in-app surface.  Same-origin links stay inside
        // that surface; everything else is explicitly blocked instead of
        // silently starting a browser or an older desktop client.
        args.Handled = true;
        if (sender is CoreWebView2 core && IsAllowedNavigation(args.Uri, "zhike.local"))
        {
            core.Navigate(args.Uri);
            return;
        }
        ShowStatus("知客已阻止页面打开外部窗口；WS 与业务操作请在当前工作台内完成。", InfoBarSeverity.Warning);
    }

    private static void OnWsNavigationStarting(object? sender, CoreWebView2NavigationStartingEventArgs args)
    {
#if S5_QA_ISOLATED
        if (!S5QaRuntime.LiveWhatsAppAllowed)
        {
            args.Cancel = !string.Equals(args.Uri, "about:blank", StringComparison.OrdinalIgnoreCase);
            return;
        }
#endif
#if STAGE51_ISOLATED_UI
        if (!string.Equals(args.Uri, "about:blank", StringComparison.OrdinalIgnoreCase))
        {
            args.Cancel = true;
            Stage51Isolation.Record("ws-navigation-blocked", new { navigationId = args.NavigationId, target = "external-blocked" });
        }
        return;
#else
        args.Cancel = !IsAllowedNavigation(args.Uri, "web.whatsapp.com");
#endif
    }

#if STAGE51_ISOLATED_UI
    private static void ConfigureIsolatedCore(CoreWebView2 core, string role, string accountId)
    {
        Stage51Isolation.Record("webview-created", new { role, accountId, browserProcessId = core.BrowserProcessId });
        core.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All);
        core.WebResourceRequested += (_, request) =>
        {
            if (Uri.TryCreate(request.Request.Uri, UriKind.Absolute, out var uri)
                && uri.Scheme is "http" or "https"
                && !(string.Equals(uri.Host, "zhike.local", StringComparison.OrdinalIgnoreCase)
                    || string.Equals(uri.Host, "127.0.0.1", StringComparison.OrdinalIgnoreCase)))
            {
                request.Response = core.Environment.CreateWebResourceResponse(null!, 451, "Isolated acceptance blocks external network", "Content-Type: text/plain");
                Stage51Isolation.Record("external-request-blocked", new { role });
            }
        };
        core.NavigationCompleted += (_, args) => Stage51Isolation.Record("webview-navigation", new { role, accountId, success = args.IsSuccess, target = core.Source.StartsWith("about:blank", StringComparison.OrdinalIgnoreCase) ? "about:blank" : "isolated-local" });
        core.SourceChanged += (_, args) => Stage51Isolation.Record("webview-source-changed", new { role, accountId, newDocument = args.IsNewDocument, target = core.Source.StartsWith("about:blank", StringComparison.OrdinalIgnoreCase) ? "about:blank" : "isolated-local" });
    }
#endif

    private static bool IsAllowedNavigation(string? uriText, string host)
    {
        if (string.Equals(uriText, "about:blank", StringComparison.OrdinalIgnoreCase)) return true;
        if (!Uri.TryCreate(uriText, UriKind.Absolute, out var uri)) return false;
        return string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase)
            && string.Equals(uri.Host, host, StringComparison.OrdinalIgnoreCase);
    }

    private static bool IsTrustedWorkbenchOrigin(string? source)
        => Uri.TryCreate(source, UriKind.Absolute, out var uri)
            && string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase)
            && string.Equals(uri.Host, "zhike.local", StringComparison.OrdinalIgnoreCase)
            && uri.IsDefaultPort && string.IsNullOrEmpty(uri.UserInfo);

    private static bool IsWorkbenchDocument(string? source)
        => IsTrustedWorkbenchOrigin(source) && new Uri(source!).AbsolutePath == "/index.html";

    private async void OnLegacyNavigationCompleted(object? sender, CoreWebView2NavigationCompletedEventArgs args)
    {
        if (_workbenchNavigationId != args.NavigationId) return;
        _workbenchNavigationId = null;
        var routeToRestore = _currentRoute;
        var core = sender as CoreWebView2;
        var success = args.IsSuccess && core is not null && IsWorkbenchDocument(core.Source);
#if STAGE51_ISOLATED_UI
        Stage51Isolation.Record("shell-workbench-navigation-completed", new { navigationId = args.NavigationId, success });
#endif
        if (success)
        {
            var generation = Volatile.Read(ref _shellDocumentGeneration);
            const string check = "Boolean(document.getElementById('viewContainer') && typeof window.__flushLocalWrites === 'function')";
            var result = await ExecuteScriptBoundedAsync(core!, check, TimeSpan.FromSeconds(5), CancellationToken.None);
            if (generation != Volatile.Read(ref _shellDocumentGeneration) || _resetShellOnRetry) return;
            if (result != "true")
            {
                ReportHostStartupFailure("workbench-page", webErrorStatus: "ScriptNotReady");
                return;
            }
            RecordHostStartup(new("ready"));
            if (HostActions.Visibility == Visibility.Collapsed && HostStatus.Severity == InfoBarSeverity.Informational)
                HostStatus.IsOpen = false;
            var readyRoute = _currentRoute == "legacy-background" ? routeToRestore : _currentRoute;
            if (!string.Equals(readyRoute, "home", StringComparison.OrdinalIgnoreCase))
                await NavigateRouteAsync(readyRoute);
            return;
        }
        ReportHostStartupFailure("workbench-navigation", webErrorStatus: args.IsSuccess ? "UnexpectedDocument" : args.WebErrorStatus.ToString());
    }

    private void OnLegacyProcessFailed(object? sender, CoreWebView2ProcessFailedEventArgs args)
    {
        _resetShellOnRetry = true;
        ReportHostStartupFailure("webview-process", webErrorStatus: args.ProcessFailedKind.ToString());
    }

    private async void OnWebMessageReceived(CoreWebView2 sender, CoreWebView2WebMessageReceivedEventArgs args)
    {
        var bridgeRequestId = string.Empty;
        var bridgeMethod = string.Empty;
        try
        {
            // WebView2 can surface a different managed wrapper for the same
            // native CoreWebView2 in event callbacks. This handler is attached
            // only to the legacy WebView and the source origin is validated
            // below, so reference equality can reject valid bridge requests.
            if (_webView?.CoreWebView2 is null) return;
            if (!IsAllowedNavigation(args.Source, "zhike.local"))
            {
                Debug.WriteLine("Desktop bridge message rejected: source origin is not allowed.");
                return;
            }
            var rawMessage = args.TryGetWebMessageAsString();
            if (rawMessage.Length > MaxBridgeMessageChars) return;
            using var document = JsonDocument.Parse(rawMessage);
            var root = document.RootElement;
            var messageType = root.TryGetProperty("type", out var type) ? type.GetString() : null;
#if STAGE51_ISOLATED_UI
            if (messageType == "stage52.workspace")
            {
                var page = StringValue(root, "page");
                var phase = StringValue(root, "phase");
                if (page is "overview" or "accounts" or "chat" or "group-reading" or "groups" or "members" or "collection" or "contacts" or "ai" or "crm" or "tasks" or "logs" or "settings"
                    && phase is "enter" or "exit") Stage51Isolation.Record("workspace-page", new { page, phase });
                return;
            }
            if (messageType is "stage51.input.layout" or "stage51.input.wheel" or "stage51.input.wheel-arrival"
                or "stage51.input.wheel-settled" or "stage51.input.wheel-limit" or "stage51.input.frame")
            {
                if (!Stage51InputDiagnostics.Enabled || rawMessage.Length > 4096 || !IsTrustedWorkbenchOrigin(args.Source)
                    || App.MainWindowInstance?.ObserveStage51DomInput(root, messageType["stage51.input.".Length..]) != true)
                    return;
                if (messageType == "stage51.input.frame" && Stage51InputDiagnostics.PreviewEnabled
                    && root.TryGetProperty("frameCount", out var frame) && frame.ValueKind == JsonValueKind.Number
                    && frame.TryGetInt32(out var frameCount) && frameCount is >= 1 and <= 128)
                    await CaptureStage51ShellPreviewAsync(frameCount);
                return;
            }
#endif
            if (string.Equals(messageType, "zhike.ws.bounds", StringComparison.Ordinal))
            {
                // about:blank is a permitted lifecycle navigation, but it is
                // never a trusted source of workspace/window commands.
                if (!IsTrustedWorkbenchOrigin(args.Source)) return;
#if STAGE51_ISOLATED_UI
                var accepted = ApplyTrustedWsRouteVisibility(root);
                if (accepted) ApplyWsBounds(root);
                RecordIsolatedWsBoundsDecision(root, accepted);
#else
                if (!ApplyTrustedWsRouteVisibility(root)) return;
                ApplyWsBounds(root);
#endif
                return;
            }
            if (!string.Equals(messageType, "zhike.bridge.request", StringComparison.Ordinal)) return;
            var requestId = root.TryGetProperty("requestId", out var request) ? request.GetString() ?? string.Empty : string.Empty;
            var method = root.TryGetProperty("method", out var methodValue) ? methodValue.GetString() ?? string.Empty : string.Empty;
            bridgeRequestId = requestId;
            bridgeMethod = method;
            var bridgeVersion = StringValue(root, "bridgeVersion");
            using var emptyPayload = JsonDocument.Parse("{}");
            var payload = root.TryGetProperty("payload", out var payloadValue) ? payloadValue : emptyPayload.RootElement;
            var identityPreview = method.Equals("ws.identify-visible-direct", StringComparison.OrdinalIgnoreCase)
                || (method == "ws" && payload.ValueKind == JsonValueKind.Object
                    && StringValue(payload, "action").Equals("identify-visible-direct", StringComparison.OrdinalIgnoreCase));
            var requestShell = Volatile.Read(ref _shellDocumentGeneration);
            if (method == "s5-update" && !IsWorkbenchDocument(args.Source)) return;
            if (identityPreview && !IsWorkbenchDocument(args.Source)) return;
            if (payload.ValueKind == JsonValueKind.Object && payload.TryGetProperty("presentation", out _)
                && !IsWorkbenchDocument(args.Source)) return;
            if (requestId.Length > 128 || string.IsNullOrWhiteSpace(method) || method.Length > 128 || payload.GetRawText().Length > MaxBridgePayloadChars)
            {
                var invalid = BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "INVALID_REQUEST", "bridge request is invalid");
                sender.PostWebMessageAsJson(JsonSerializer.Serialize(new
                {
                    type = "zhike.bridge.response",
                    requestId = invalid.RequestId,
                    bridgeVersion = invalid.BridgeVersion,
                    ok = invalid.Ok,
                    errorCode = invalid.ErrorCode,
                    message = invalid.Message,
                    data = invalid.Data,
                }));
                return;
            }
            var timeout = root.TryGetProperty("timeoutMs", out var timeoutValue) && timeoutValue.TryGetInt32(out var parsedTimeout) ? parsedTimeout : 15000;
            var accountId = root.TryGetProperty("accountId", out var account) ? account.GetString() : null;
            var bridge = method == "s5-update" ? null : GetBridge();
            BridgeResponse? response;
            if (!string.Equals(bridgeVersion, DesktopBridgeService.CurrentVersion, StringComparison.Ordinal))
            {
                response = BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "UNSUPPORTED_VERSION", "desktop bridge version is not supported");
            }
            else
            {
                using var requestCts = new CancellationTokenSource(TimeSpan.FromMilliseconds(Math.Clamp(timeout, 250, 300000)));
                try
                {
                    response = await HandleNativeBridgeAsync(requestId, method, payload, timeout, accountId, requestCts.Token)
                        .WaitAsync(requestCts.Token);
                }
                catch (OperationCanceledException)
                {
                    response = BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "TIMEOUT", "desktop bridge request timed out");
                }
                if (response is null)
                {
                    try
                    {
                        response = await (bridge ?? GetBridge()).InvokeAsync(requestId, method, payload, timeout, accountId, bridgeVersion: bridgeVersion, cancellationToken: requestCts.Token);
                    }
                    catch (OperationCanceledException)
                    {
                        response = BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "TIMEOUT", "desktop bridge request timed out");
                    }
                }
            }
            if (identityPreview && (requestShell != Volatile.Read(ref _shellDocumentGeneration)
                || !IsWorkbenchDocument(_webView?.CoreWebView2?.Source))) return;
            var message = new
            {
                type = "zhike.bridge.response",
                requestId = response.RequestId,
                bridgeVersion = response.BridgeVersion,
                ok = response.Ok,
                errorCode = response.ErrorCode,
                message = response.Message,
                data = response.Data,
            };
            sender.PostWebMessageAsJson(JsonSerializer.Serialize(message));
        }
        catch (Exception error)
        {
            Debug.WriteLine($"Desktop bridge message failed: method={bridgeMethod}; error={error.GetType().Name}.");
            if (sender is null || string.IsNullOrWhiteSpace(bridgeRequestId)) return;
            try
            {
                var failure = BridgeResponse.Failure(bridgeRequestId, DesktopBridgeService.CurrentVersion, "BRIDGE_ERROR", "桌面操作未完成，请重试；本机数据未更改。");
                sender.PostWebMessageAsJson(JsonSerializer.Serialize(new
                {
                    type = "zhike.bridge.response",
                    requestId = failure.RequestId,
                    bridgeVersion = failure.BridgeVersion,
                    ok = failure.Ok,
                    errorCode = failure.ErrorCode,
                    message = failure.Message,
                    data = failure.Data,
                }));
            }
            catch { }
        }
    }

    private DesktopBridgeService GetBridge()
    {
        _api ??= App.LocalService?.IsRunning == true ? App.LocalService.CreateApiClient() : null;
        if (_api is null) throw new InvalidOperationException("本机数据服务尚未就绪，请稍后重试。");
        // The local service can restart on a new port/token after a crash or
        // a transient startup race. Reusing the cached adapter in that case
        // sends WS/API calls to the dead HttpClient and surfaces only the
        // generic “WS 本机数据服务暂不可用” message. Rebind the bridge to the
        // current ApiClient whenever the service endpoint changes.
        if (_bridge is null || !ReferenceEquals(_bridgeApi, _api))
        {
            if (_bridge is not null) _bridge.EventPublished -= OnBridgeEventPublished;
            _bridgeApi = _api;
            _bridge = new DesktopBridgeService(new LegacyApiAdapter(_api));
        }
        _bridge.EventPublished -= OnBridgeEventPublished;
        _bridge.EventPublished += OnBridgeEventPublished;
        return _bridge;
    }

    private void OnBridgeEventPublished(object? sender, BridgeEvent eventData)
    {
        var message = new
        {
            type = "zhike.bridge.event",
            name = eventData.Name,
            payload = eventData.Payload,
            publishedAt = eventData.PublishedAt,
        };
        _ = DispatcherQueue.TryEnqueue(() =>
        {
            try { _webView?.CoreWebView2?.PostWebMessageAsJson(JsonSerializer.Serialize(message)); }
            catch { }
        });
    }

    private async Task<BridgeResponse?> HandleNativeBridgeAsync(
        string requestId,
        string method,
        JsonElement payload,
        int timeout,
        string? accountId,
        CancellationToken cancellationToken)
    {
        try
        {
            cancellationToken.ThrowIfCancellationRequested();
            return method switch
            {

                "s5-update" => OpenS5UpdateWindow(requestId, payload),
                "ws.accounts" => await HandleWsAccountsAsync(requestId, payload, cancellationToken),
                "legacy.api" => await HandleLegacyApiAsync(requestId, payload, cancellationToken),
                "ws" => await HandleWsActionAsync(requestId, payload, accountId, cancellationToken),
                "tools" => await HandleToolsAsync(requestId, payload, cancellationToken),
                "ai" => await HandleAiBridgeAsync(requestId, "request", payload, timeout, cancellationToken),
                _ when method.StartsWith("ws.", StringComparison.OrdinalIgnoreCase) => await HandleWsActionAsync(requestId, WithAction(payload, method[3..]), accountId, cancellationToken),
                _ when method.StartsWith("tools.", StringComparison.OrdinalIgnoreCase) => await HandleToolsAsync(requestId, WithAction(payload, method[6..]), cancellationToken),
                _ when method.StartsWith("ai.", StringComparison.OrdinalIgnoreCase) => await HandleAiBridgeAsync(requestId, method[3..], payload, timeout, cancellationToken),
                _ => null,
            };
        }
        catch (OperationCanceledException)
        {
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "TIMEOUT", "desktop bridge request timed out");
        }
        catch
        {
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "BRIDGE_ERROR", "desktop WS operation failed");
        }
    }



    private BridgeResponse OpenS5UpdateWindow(string requestId, JsonElement payload)
    {
#if S5_QA_ISOLATED
        if (payload.ValueKind == JsonValueKind.Object && !payload.EnumerateObject().Any())
        {
            try
            {
                if (App.MainWindowInstance?.TryOpenS5UpdateWindow(this) == true)
                    return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, JsonSerializer.SerializeToElement(new { opened = true }));
            }
            catch (Exception error) { Debug.WriteLine($"S5 update window unavailable: {error.GetType().Name}."); }
        }
#endif
        return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "S5_UPDATE_UNAVAILABLE", "当前工作台无法打开 S5 测试更新。");
    }

    private async Task<BridgeResponse> HandleLegacyApiAsync(string requestId, JsonElement payload, CancellationToken cancellationToken)
    {
        // Route all legacy fetch calls through the same adapter used by the
        // central desktop bridge. The adapter forwards browser paths to the
        // bundled loopback SQLite service so the legacy UI and WS collector
        // share one transaction boundary.
        var result = await GetBridge().InvokeAsync(
            requestId,
            "legacy.api",
            payload,
            timeoutMs: 300000,
            bridgeVersion: DesktopBridgeService.CurrentVersion,
            cancellationToken: cancellationToken);
        var requestMethod = StringValue(payload, "method");
        var requestHeaders = payload.TryGetProperty("headers", out var requestHeadersValue)
            && requestHeadersValue.ValueKind == JsonValueKind.Object
            ? requestHeadersValue.EnumerateObject().ToDictionary(item => item.Name, item => item.Value.ToString(), StringComparer.OrdinalIgnoreCase)
            : new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        var retrySafe = requestMethod.Equals("GET", StringComparison.OrdinalIgnoreCase)
            || requestMethod.Equals("HEAD", StringComparison.OrdinalIgnoreCase)
            || requestHeaders.ContainsKey("x-idempotency-key");
        if (retrySafe && !result.Ok && string.Equals(result.ErrorCode, "SERVICE_UNAVAILABLE", StringComparison.OrdinalIgnoreCase))
        {
            // Recover a sidecar that exited or changed its loopback endpoint,
            // then retry the same read/idempotent bridge request once. This keeps
            // WS account/list requests usable without forcing the user to
            // reload the entire workbench.
            try
            {
                await App.RecoverLocalServiceAsync(cancellationToken);
                _bridge = null;
                _bridgeApi = null;
                ReplaceApiClient(App.LocalService?.CreateApiClient());
                result = await GetBridge().InvokeAsync(
                    requestId,
                    "legacy.api",
                    payload,
                    timeoutMs: 300000,
                    bridgeVersion: DesktopBridgeService.CurrentVersion,
                    cancellationToken: cancellationToken);
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
            catch { /* return the original actionable service error */ }
        }
        return result;
    }

    private void ReplaceApiClient(ApiClient? next)
    {
        if (ReferenceEquals(_api, next)) return;
        var previous = _api;
        _api = next;
        previous?.Dispose();
    }

    private async Task<BridgeResponse> HandleToolsAsync(string requestId, JsonElement payload, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var action = StringValue(payload, "action");
        if (string.Equals(action, "status", StringComparison.OrdinalIgnoreCase))
        {
            var config = await _desktopTools.GetStatusAsync(cancellationToken);
            return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, JsonSerializer.SerializeToElement(new { supported = true, directory = config.Directory, minutes = config.Minutes, keep = config.Keep, enabled = config.Enabled, lastAt = config.LastAt, lastError = config.LastError }));
        }
        if (string.Equals(action, "notify", StringComparison.OrdinalIgnoreCase))
        {
            var result = _desktopTools.Notify(StringValue(payload, "id"), StringValue(payload, "body"));
            return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, JsonSerializer.SerializeToElement(new { supported = result.Supported, reason = result.Reason }));
        }
        if (string.Equals(action, "directory", StringComparison.OrdinalIgnoreCase))
        {
            if (App.MainWindowInstance is null)
                return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WINDOW_UNAVAILABLE", "当前窗口不可用，请稍后重试。");
            var config = await _desktopTools.SelectDirectoryAsync(App.MainWindowInstance, cancellationToken);
            return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, JsonSerializer.SerializeToElement(new { directory = config.Directory }));
        }
        if (string.Equals(action, "configure", StringComparison.OrdinalIgnoreCase))
        {
            var minutes = int.TryParse(StringValue(payload, "minutes"), out var parsedMinutes) ? parsedMinutes : 60;
            var keep = int.TryParse(StringValue(payload, "keep"), out var parsedKeep) ? parsedKeep : 10;
            var config = await _desktopTools.ConfigureAsync(minutes, keep, GetBool(payload, "enabled"), cancellationToken);
            return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, JsonSerializer.SerializeToElement(new { directory = config.Directory, minutes = config.Minutes, keep = config.Keep, enabled = config.Enabled }));
        }
        if (string.Equals(action, "backup", StringComparison.OrdinalIgnoreCase))
        {
            _api ??= App.LocalService?.CreateApiClient();
            if (_api is null)
                return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "SERVICE_UNAVAILABLE", "本机数据服务不可用，未生成备份。");
            var result = await _desktopTools.CreateBackupAsync(_api, SelectedWsAccountOrDefault(), cancellationToken);
            return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, JsonSerializer.SerializeToElement(new { skipped = result.Skipped, path = result.Path, createdAt = result.CreatedAt, bytes = result.Bytes, reason = result.Reason }));
        }
        if (!string.Equals(action, "copy", StringComparison.OrdinalIgnoreCase))
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "UNSUPPORTED", $"unsupported tools action: {action}");
        var value = StringValue(payload, "text");
        if (string.IsNullOrWhiteSpace(value))
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "INVALID_REQUEST", "copy text is required");
        cancellationToken.ThrowIfCancellationRequested();
        var package = new DataPackage();
        package.SetText(value);
        Clipboard.SetContent(package);
        return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, JsonSerializer.SerializeToElement(new { copied = true }));
    }

    private async Task<BridgeResponse> HandleAiBridgeAsync(string requestId, string action, JsonElement payload, int timeoutMs, CancellationToken cancellationToken)
    {
        try
        {
            using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            timeout.CancelAfter(Math.Clamp(timeoutMs, 250, 120000));
            var result = await _ai.InvokeAsync(action, payload, timeout.Token);
            return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, result);
        }
        catch (OperationCanceledException)
        {
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "TIMEOUT", "AI 请求超时或已取消，请重试。" );
        }
        catch (Exception error)
        {
            var message = error.Message.Contains("Key", StringComparison.OrdinalIgnoreCase) || error.Message.Contains("API", StringComparison.OrdinalIgnoreCase) || error.Message.Contains("请求失败", StringComparison.OrdinalIgnoreCase) || error.Message.Contains("额度", StringComparison.OrdinalIgnoreCase) || error.Message.Contains("不可用", StringComparison.OrdinalIgnoreCase)
                ? error.Message
                : "AI 服务暂时不可用，请检查配置或网络后重试。";
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "AI_ERROR", message);
        }
    }

    private static JsonElement WithAction(JsonElement payload, string action)
    {
        var map = new Dictionary<string, JsonElement>(StringComparer.OrdinalIgnoreCase);
        if (payload.ValueKind == JsonValueKind.Object)
            foreach (var property in payload.EnumerateObject()) map[property.Name] = property.Value.Clone();
        map["action"] = JsonSerializer.SerializeToElement(action);
        return JsonSerializer.SerializeToElement(map);
    }

    private async Task<BridgeResponse> HandleWsAccountsAsync(string requestId, JsonElement payload, CancellationToken cancellationToken)
    {
        await _wsAccountMutationGate.WaitAsync(cancellationToken);
        try { return await HandleWsAccountsCoreAsync(requestId, payload, cancellationToken); }
        finally { _wsAccountMutationGate.Release(); }
    }

    private async Task<BridgeResponse> HandleWsAccountsCoreAsync(string requestId, JsonElement payload, CancellationToken cancellationToken)
    {
        var action = StringValue(payload, "action").ToLowerInvariant();
        if (action == "list" || string.IsNullOrWhiteSpace(action))
        {
            var accounts = await LoadWsAccountsAsync(cancellationToken);
            return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, JsonSerializer.SerializeToElement(new
            {
                accounts = accounts.Select(ToWsAccountDto).ToArray(),
#if S5_QA_ISOLATED
                s5QaOffline = !S5QaRuntime.LiveWhatsAppAllowed,
                customerQaWorkspace = S5QaRuntime.CustomerWorkspaceEnabled,
#endif
                sharedProfilePairing = new
                {
                    supported = false, code = WsProfileInitializationException.IdentityUnsupportedCode,
                    reason = WsProfileInitializationException.IdentityUnsupportedReason,
                },
            }));
        }
        if (action == "pair-profile")
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion,
                WsProfileInitializationException.IdentityUnsupportedCode, WsProfileInitializationException.IdentityUnsupportedReason);
        if (action == "revoke-profile-pairing")
            return await RevokeWsSharedProfileAsync(requestId, payload, cancellationToken);
        if (action == "set-purpose")
        {
            var accountId = StringValue(payload, "accountId");
            var updatedPurpose = StringValue(payload, "purpose");
            if (string.IsNullOrWhiteSpace(accountId) || !WsAccountPurpose.IsSupported(updatedPurpose))
                return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "INVALID_REQUEST", "账号及有效用途为必填项。");
            var purposeApi = _api;
            if (purposeApi is null) return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_ACCOUNT_SYNC_FAILED", "本机数据服务不可用。");
            var before = await ConfirmWsAccountPurposeAsync(accountId, cancellationToken);
            if (before.Length == 0)
                return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_ACCOUNT_UNAVAILABLE", "本机数据服务未确认该账号。");
            if (before != updatedPurpose)
            {
                var blocked = await RequireUnboundWsAccountAsync(requestId, accountId, cancellationToken);
                if (blocked is not null) return blocked;
                await ReleaseForgottenWsAccountAsync(accountId, cancellationToken);
            }
            var changedAccount = await purposeApi.UpdateWsAccountPurposeAsync(accountId, updatedPurpose, cancellationToken);
            _wsAccountPurposes[changedAccount.Id] = changedAccount.Purpose;
            var rows = await _wsAccountStore.UpdateAsync(current => MergeWsAccounts(current, [changedAccount]), cancellationToken);
            App.WsRuntime.RegisterAccounts(rows);
            var updatedAccount = rows.First(item => item.Id == accountId);
            return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, JsonSerializer.SerializeToElement(new { account = ToWsAccountDto(updatedAccount) }));
        }
        if (action == "forget")
        {
            // Restore rollback removes only a newly added local account index.
            // The caller separately removes the matching newly created server
            // account; existing server data and WebView profiles are untouched.
            var forgottenId = StringValue(payload, "accountId");
            if (string.IsNullOrWhiteSpace(forgottenId) || forgottenId.Equals("default", StringComparison.OrdinalIgnoreCase))
                return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "INVALID_REQUEST", "only a non-default account can be forgotten");
            var blocked = await RequireUnboundWsAccountAsync(requestId, forgottenId, cancellationToken);
            if (blocked is not null) return blocked;
            await LoadWsAccountsAsync(cancellationToken);
            // Forget is a destructive runtime boundary, not just a list edit.
            // Close the pooled foreground/collector WebViews first so a
            // forgotten account cannot keep collecting or retain handlers.
            await ReleaseForgottenWsAccountAsync(forgottenId, cancellationToken);
            await _wsAccountStore.UpdateAsync(rows => rows.Where(item => !item.Id.Equals(forgottenId, StringComparison.OrdinalIgnoreCase)), cancellationToken);
            App.WsRuntime.RemoveAccount(forgottenId);
            return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion,
                JsonSerializer.SerializeToElement(new { accountId = forgottenId, forgotten = true }));
        }
        if (action != "create")
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "UNSUPPORTED", $"unsupported WS account action: {action}");

        if (!payload.TryGetProperty("account", out var accountValue) || accountValue.ValueKind != JsonValueKind.Object)
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "INVALID_REQUEST", "account is required");
        var id = StringValue(accountValue, "id");
        var displayName = StringValue(accountValue, "displayName");
        if (string.IsNullOrWhiteSpace(id) || string.IsNullOrWhiteSpace(displayName))
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "INVALID_REQUEST", "account id and display name are required");
        if (id.Length > 96 || displayName.Length > 80)
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "INVALID_REQUEST", "account field is too long");
        var local = await _wsAccountStore.LoadAsync(cancellationToken);
        var existing = local.FirstOrDefault(item => string.Equals(item.Id, id, StringComparison.OrdinalIgnoreCase));
        var requestedPurpose = StringValue(accountValue, "purpose");
        var purpose = requestedPurpose.Length == 0 ? WsAccountPurpose.Ordinary : requestedPurpose;
        if (!WsAccountPurpose.IsSupported(purpose))
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "INVALID_REQUEST", "WS 账号用途无效。");
        var request = new WsAccountRequest(existing?.Id ?? id, existing?.DisplayName ?? displayName, Purpose: purpose);
        var api = _api;
        WsAccountDto confirmed;
        try
        {
            if (api is null) throw new InvalidOperationException("本机数据服务不可用。");
            confirmed = await api.EnsureWsAccountAsync(request, cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
        catch
        {
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion,
                "WS_ACCOUNT_SYNC_FAILED", "本机数据服务未确认账号写入，请重试创建。");
        }

        if (requestedPurpose.Length > 0 && confirmed.Purpose != purpose)
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_ACCOUNT_PURPOSE_CONFLICT", "该账号已存在并绑定了其他用途。");
        _wsAccountPurposes[confirmed.Id] = confirmed.Purpose;

        IReadOnlyList<StoredWsAccount> updated;
        try
        {
            updated = await _wsAccountStore.UpdateAsync(rows => rows.Any(item => item.Id == request.Id)
                ? rows.Select(item => item.Id == request.Id ? item with { Purpose = confirmed.Purpose, Settings = confirmed.Settings } : item)
                : MergeWsAccounts(rows, [confirmed]), cancellationToken);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
        catch
        {
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion,
                "WS_ACCOUNT_INDEX_WRITE_FAILED", "账号已写入本机数据服务，桌面账号索引尚未确认保存。请刷新账号列表恢复。");
        }
        var account = updated.First(item => string.Equals(item.Id, request.Id, StringComparison.Ordinal));
        App.WsRuntime.RegisterAccounts(updated);
        return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, JsonSerializer.SerializeToElement(new { account = ToWsAccountDto(account) }));
    }

    private async Task<BridgeResponse?> RequireUnboundWsAccountAsync(string requestId, string accountId, CancellationToken cancellationToken)
    {
        try
        {
            if (await _wsAccountStore.GetSharedAuthProfileForAdministrationAsync(accountId, cancellationToken) is null or { Revoked: true }) return null;
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_SHARED_PROFILE_REVOKE_REQUIRED", "请先解除此账号的共享登录绑定。");
        }
        catch (WsSharedAuthProfileException)
        {
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion,
                WsProfileInitializationException.ReauthenticationCode, WsProfileInitializationException.ReauthenticationReason);
        }
    }

    private async Task<BridgeResponse> RevokeWsSharedProfileAsync(string requestId, JsonElement payload, CancellationToken cancellationToken)
    {
        var accountId = StringValue(payload, "accountId");
        if (string.IsNullOrWhiteSpace(accountId) || !GetBool(payload, "confirmed"))
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "CONFIRMATION_REQUIRED",
                "解除绑定会关闭两个模块在本应用中的对应会话，请确认操作。");
        try
        {
            var binding = await _wsAccountStore.GetSharedAuthProfileForAdministrationAsync(accountId, cancellationToken);
            if (binding is null)
                return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_SHARED_PROFILE_NOT_BOUND", "此账号没有共享登录绑定。");
            if (!binding.Revoked) await ReleaseAndRevokeWsSharedProfileAsync(binding, cancellationToken);
            return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion,
                JsonSerializer.SerializeToElement(new { accountId, revoked = true, requiresReauthentication = true }));
        }
        catch (WsSharedAuthProfileException)
        {
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion,
                WsProfileInitializationException.ReauthenticationCode, WsProfileInitializationException.ReauthenticationReason);
        }
    }

    private async Task ReleaseAndRevokeWsSharedProfileAsync(WsSharedAuthProfile binding, CancellationToken cancellationToken)
    {
        App.WsService.CancelPendingAccountOpen(binding.OrdinaryAccountId);
        App.WsService.CancelPendingAccountOpen(binding.GroupMonitorAccountId);
        await ReleaseForgottenWsAccountAsync(binding.OrdinaryAccountId, cancellationToken);
        await ReleaseForgottenWsAccountAsync(binding.GroupMonitorAccountId, cancellationToken);
        await _wsAccountStore.RevokeSharedAuthProfileAsync(binding.OrdinaryAccountId, binding.GroupMonitorAccountId, cancellationToken);
    }

    private async Task ReleaseForgottenWsAccountAsync(string accountId, CancellationToken cancellationToken)
    {
        var normalized = accountId.Trim();
        App.WsService.CancelPendingAccountOpen(normalized);
        if (App.WsRuntime.Snapshot().Accounts.Any(item => string.Equals(item.AccountId, normalized, StringComparison.OrdinalIgnoreCase)))
            await App.WsService.CloseAccountAsync(normalized, cancellationToken);
        _wsStatusSequence.TryRemove(normalized, out _);
        _wsAccountPurposes.TryRemove(normalized, out _);
        _lastForegroundWsHeartbeatAtByAccount.TryRemove(normalized, out _);
        // A collector gate may still be completing its final callback. Remove
        // the dictionary entry now, but leave disposal to GC after that
        // callback releases it; disposing a live SemaphoreSlim would make its
        // finally block throw and obscure the original forget operation.
        if (string.Equals(_wsViewAccountId, normalized, StringComparison.OrdinalIgnoreCase))
        {
            _wsView = null;
            _wsViewAccountId = string.Empty;
            Interlocked.Increment(ref _wsGeneration);
            HideWsOverlay();
        }
        SyncPooledWsPresentation();
    }

    private async Task<BridgeResponse> HandleWsActionAsync(string requestId, JsonElement payload, string? requestAccountId, CancellationToken cancellationToken)
    {
        var action = StringValue(payload, "action").ToLowerInvariant();
#if S5_QA_ISOLATED
        if (action is "send-text" or "send-media" or "broadcast-text")
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "S5_QA_SEND_DISABLED", "S5 QA 禁用应用内发送和群发。");
        if (!S5QaRuntime.LiveWhatsAppAllowed && action is ("open" or "open-collector" or "reload" or "reconnect" or "resume-collector" or "discover-group-filter"))
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "S5_QA_LIVE_WS_DISABLED", "S5 QA 当前为离线验收模式。");
        if (action == "verify-group-identities" && !S5QaRuntime.LiveWhatsAppAllowed)
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "GROUP_IDENTITY_VERIFICATION_UNAVAILABLE", "批量核实需要 S5 扫码验收会话。");
#else
        if (action == "verify-group-identities")
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "GROUP_IDENTITY_VERIFICATION_UNAVAILABLE", "批量核实目前仅在 S5 扫码验收中可用。");
#endif
        if (action is "start-visible-incremental" or "pause-visible-incremental")
        {
#if S5_QA_ISOLATED
            return await HandleVisibleIncrementalActionAsync(requestId, payload, requestAccountId, cancellationToken);
#else
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "UNSUPPORTED", "持续私聊采集仅在客户档案验收工作区可用。");
#endif
        }
        if (action == "identify-visible-direct")
        {
#if S5_QA_ISOLATED
            if (S5QaRuntime.CustomerWorkspaceEnabled && S5QaRuntime.LiveWhatsAppAllowed)
            {
                var explicitAccount = StringValue(payload, "accountId");
                if (explicitAccount.Length == 0 || (requestAccountId is { Length: > 0 } && requestAccountId != explicitAccount)
                    || StringValue(payload, "modulePurpose") != WsAccountPurpose.Ordinary || StringValue(payload, "workspaceRoute") != "ws-workbench")
                    return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_ACCOUNT_PURPOSE_BLOCKED", "请在普通 WS 当前账号的前台聊天中确认会话。");
                return await IdentifyVisibleDirectAsync(requestId, explicitAccount, cancellationToken);
            }
#endif
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "UNSUPPORTED", "此操作仅在客户档案验收工作区可用。");
        }
        if (action == "clear-session")
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_PROFILE_CLEAR_DISABLED", "当前版本保留本机登录资料，无法清除登录会话。");
        if (action == "collect-all-read")
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, WsCollectionCapability.HistoryUnsupportedCode, WsCollectionCapability.HistoryUnsupportedReason);
        var accountId = StringValue(payload, "accountId");
        if (string.IsNullOrWhiteSpace(accountId)) accountId = requestAccountId ?? string.Empty;
        var requestedPurpose = StringValue(payload, "modulePurpose");
        if (action == "verify-group-identities" && !IsValidGroupVerificationRequest(payload, requestAccountId))
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "COLLECTOR_CONTEXT_CHANGED", "自动群组核实需要当前专用账号的采集会话。");
        var purpose = requestedPurpose.Length > 0 ? requestedPurpose
            : _wsAccountPurposes.GetValueOrDefault(accountId, WsAccountPurpose.Ordinary);
        if (!WsAccountPurpose.IsSupported(purpose))
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_ACCOUNT_PURPOSE_BLOCKED", "无效的 WS 工作区。");
        if (string.IsNullOrWhiteSpace(accountId)) accountId = SelectedWsAccountOrDefault(purpose);
        var expectedRoute = purpose == WsAccountPurpose.Ordinary ? "ws-workbench" : "ws-group-workbench";
        var requestedRoute = StringValue(payload, "workspaceRoute");
        if ((requestedRoute.Length > 0 && requestedRoute != expectedRoute)
            || (_wsAccountPurposes.TryGetValue(accountId, out var knownPurpose) && knownPurpose != purpose))
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_ACCOUNT_PURPOSE_BLOCKED", "WS 账号与当前工作区不匹配。");
        BridgeResponse response;
        WsOpenScope? openScope = null;
        try
        {
            if (action is "open" or "reload" or "reconnect" || (action == "open-collector" && purpose == WsAccountPurpose.GroupMonitor))
                openScope = BeginWsOpenScope(payload, accountId, purpose, expectedRoute);
            else if (action == "close")
                App.WsService.CancelPendingAccountOpen(accountId);
#if S5_QA_ISOLATED
            if (action == "open-collector" && purpose == WsAccountPurpose.GroupMonitor)
            {
                // Give the user the collector before waiting for the operation gate held by a scan.
                _pendingGroupCollectorOpen = openScope;
                foreach (var current in App.WsService.Sessions())
                    if (current.CollectorView is { } view && _wsCaptureProducers.GetValueOrDefault(view) is
                        { GroupFilterScope: { AutomaticGeneration: not null } filter } producer)
                        _ = CancelCollectorGroupFilterAsync(current, producer, filter);
            }
#endif
            if (action is "open" or "open-collector" or "reload" or "reconnect" or "close")
            {
                await _wsAccountMutationGate.WaitAsync(cancellationToken);
                try { response = await HandleWsActionCoreAsync(requestId, payload, accountId, purpose, openScope, cancellationToken); }
                finally { _wsAccountMutationGate.Release(); }
            }
            else response = await HandleWsActionCoreAsync(requestId, payload, accountId, purpose, openScope, cancellationToken);
        }
        catch (WsProfileInitializationException error) { response = BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, error.Code, error.Message); }
        catch (WsSharedAuthProfileException) { response = BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, WsProfileInitializationException.ReauthenticationCode, WsProfileInitializationException.ReauthenticationReason); }
        catch (WsOpenContextChangedException error) { response = BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_CONTEXT_CHANGED", error.Message); }
        catch (WsSessionCapacityException error) { response = BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_SESSION_CAPACITY", error.Message); }
        catch (OperationCanceledException) { response = BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "TIMEOUT", "desktop bridge request timed out"); }
        catch { response = BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "BRIDGE_ERROR", "desktop WS operation failed"); }
        finally
        {
#if S5_QA_ISOLATED
            if (openScope is not null && ReferenceEquals(_pendingGroupCollectorOpen, openScope)) _pendingGroupCollectorOpen = null;
#endif
        }
        var fields = response.Data is { ValueKind: JsonValueKind.Object } data
            ? data.EnumerateObject().ToDictionary(property => property.Name, property => property.Value.Clone())
            : new Dictionary<string, JsonElement>();
        fields["accountId"] = JsonSerializer.SerializeToElement(accountId);
        fields["collectionCapability"] = CollectionCapabilityFor(accountId);
        fields["authIdentity"] = UnverifiedWsIdentity;
        return response with { Data = JsonSerializer.SerializeToElement(fields) };
    }

    private static readonly JsonElement UnverifiedWsIdentity = JsonSerializer.SerializeToElement(new
    {
        state = "unsupported", verified = false, code = WsProfileInitializationException.IdentityUnsupportedCode,
    });

    private sealed record WsOpenScope(WsAccountOpenRequest Request, long RouteGeneration, long ShellGeneration);

    private static bool IsValidGroupVerificationRequest(JsonElement payload, string? requestAccountId)
    {
        var hasLease = payload.TryGetProperty("groupDiscoveryGeneration", out var lease);
        if (!payload.TryGetProperty("automatic", out var automatic) || automatic.ValueKind == JsonValueKind.False) return !hasLease;
        var accountId = StringValue(payload, "accountId");
        return automatic.ValueKind == JsonValueKind.True && accountId.Length > 0
            && (string.IsNullOrEmpty(requestAccountId) || requestAccountId == accountId)
            && StringValue(payload, "modulePurpose") == WsAccountPurpose.GroupMonitor && StringValue(payload, "workspaceRoute") == "ws-group-workbench"
            && hasLease && lease.ValueKind == JsonValueKind.String && lease.GetString()!.Length is > 0 and <= 41;
    }

    private string SelectedWsAccountOrDefault(string purpose = WsAccountPurpose.Ordinary)
    {
        var selected = App.WsService.SelectedAccountId(purpose);
        return selected.Length > 0 || purpose != WsAccountPurpose.Ordinary ? selected : "default";
    }

    private WsOpenScope BeginWsOpenScope(JsonElement payload, string accountId, string purpose, string expectedRoute)
    {
        var expectedPage = purpose == WsAccountPurpose.Ordinary ? "chat" : "group-monitor";
        if (payload.TryGetProperty("presentation", out var presentation) && presentation.ValueKind != JsonValueKind.Null)
        {
            if (presentation.ValueKind != JsonValueKind.Object || StringValue(presentation, "type") != "zhike.ws.bounds" || !GetBool(presentation, "routeActive")
                || StringValue(presentation, "route") != expectedRoute || StringValue(presentation, "workspacePage") != expectedPage
                || !string.Equals(StringValue(presentation, "accountId"), accountId, StringComparison.OrdinalIgnoreCase))
                throw new WsOpenContextChangedException();
            var sequence = GetLong(presentation, "sequence");
            var documentId = StringValue(presentation, "documentId");
            // Out-of-order observations from the same document cannot turn a
            // superseded interactive request into the current route again.
            if (sequence <= 0 || string.IsNullOrWhiteSpace(documentId)
                || (documentId == _wsBoundsDocumentId && sequence <= _lastWsBoundsSequence))
                throw new WsOpenContextChangedException();
            if (ApplyTrustedWsRouteVisibility(presentation)) ApplyWsBounds(presentation);
            if (documentId != _wsBoundsDocumentId || sequence != _lastWsBoundsSequence
                || _wsBoundsShellGeneration != Volatile.Read(ref _shellDocumentGeneration))
                throw new WsOpenContextChangedException();
        }
        return new WsOpenScope(App.WsService.BeginAccountOpen(purpose, accountId),
            Volatile.Read(ref _routeGeneration), Volatile.Read(ref _shellDocumentGeneration));
    }

    private bool IsWsOpenCurrent(WsOpenScope scope)
        => App.WsService.IsCurrent(scope.Request) && scope.ShellGeneration == Volatile.Read(ref _shellDocumentGeneration)
            && scope.RouteGeneration == Volatile.Read(ref _routeGeneration);

    private async Task<BridgeResponse> HandleWsActionCoreAsync(string requestId, JsonElement payload, string id, string requestedPurpose,
        WsOpenScope? openScope, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var action = StringValue(payload, "action").ToLowerInvariant();
        var verifyRoute = action == "verify-group-identities" ? Volatile.Read(ref _routeGeneration) : -1;
        var verifyShell = action == "verify-group-identities" ? Volatile.Read(ref _shellDocumentGeneration) : -1;
        if (openScope is not null && !IsWsOpenCurrent(openScope)) throw new WsOpenContextChangedException();
        var purpose = _wsAccountPurposes.GetValueOrDefault(id, string.Empty);
        if (action is not ("resize" or "hide" or "close" or "pause-collector" or "pause-group-monitor" or "stop-group-monitor")
            && (action is not ("status" or "probe") || string.IsNullOrWhiteSpace(purpose)))
        {
            purpose = await ConfirmWsAccountPurposeAsync(id, cancellationToken);
            if (!WsAccountPurpose.IsSupported(purpose))
                return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_ACCOUNT_UNAVAILABLE", "本机数据服务未确认该账号及用途。");
        }
        if (WsAccountPurpose.IsSupported(purpose) && purpose != requestedPurpose)
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_ACCOUNT_PURPOSE_BLOCKED", "WS 账号与当前工作区不匹配。");
        if (action is "configure-vip-groups" or "configure-ws-groups")
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "UNSUPPORTED", "VIP 是客户标签，群组请在专用账号中配置。");
        if (purpose != WsAccountPurpose.GroupMonitor && action is ("configure-group-monitor" or "start-group-monitor" or "discover-group-filter" or "verify-group-identities"))
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_ACCOUNT_PURPOSE_BLOCKED", "此操作需要群组监测专用账号。");
        if (purpose == WsAccountPurpose.GroupMonitor && action is ("open" or "reload" or "reconnect"
            or "capture-visible-messages" or "capture-selection" or "send-text" or "send-media" or "broadcast-text"))
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_ACCOUNT_PURPOSE_BLOCKED", "群组监测专用账号仅运行独立的群组采集会话。");
        if (action is ("open" or "close" or "reload" or "reconnect") && requestedPurpose == WsAccountPurpose.Ordinary
            && (action != "close" || string.Equals(id, _wsViewAccountId, StringComparison.OrdinalIgnoreCase)))
            _wsSendGuard.Invalidate();
        switch (action)
        {
            case "board-account-added" when purpose == WsAccountPurpose.Ordinary:
                if (_collectorBoardPage) await LoadCollectorBoardAsync(++_collectorBoardRevision);
                return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, JsonSerializer.SerializeToElement(new { accountId = id }));
            case "open-collector" when purpose == WsAccountPurpose.Ordinary:
                if (!_collectorBoardPage && _webView?.CoreWebView2 is { } shell && IsWorkbenchDocument(shell.Source))
                {
                    var bounds = ParseWebViewJsonResult(await shell.ExecuteScriptAsync("JSON.stringify(window.__zhikeWsNativeBoundsSnapshot?.() ?? null)").AsTask(cancellationToken));
                    if (bounds.ValueKind == JsonValueKind.Object) ApplyTrustedWsRouteVisibility(bounds);
                }
                return await OpenBoardCollectorAsync(requestId, id, cancellationToken);
            case "open-collector":
            case "hide-collector":
            case "pause-collector":
            case "resume-collector":
                var loginRequestId = action == "open-collector" && payload.TryGetProperty("autoResumeAfterLogin", out var autoResume)
                    && autoResume.ValueKind == JsonValueKind.True ? StringValue(payload, "dedicatedLoginRequestId") : string.Empty;
                return await HandleCollectorActionAsync(requestId, id, action, openScope, loginRequestId, cancellationToken);
            case "open":
                await OpenWsOverlayAsync(openScope!, cancellationToken: cancellationToken);
                return await WsStatusResponseAsync(requestId, id, cancellationToken);
            case "resize":
                await ResizeWsOverlayFromDomAsync(cancellationToken);
                // Resize is called from ResizeObserver while the user is
                // scrolling or the layout is settling.  Do not probe the
                // entire WhatsApp DOM here: ExecuteScriptAsync on every
                // bounds update serializes with WebView2 and causes visible
                // frame drops.  The explicit status/probe actions remain the
                // single source of truth for login detection.
                return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, JsonSerializer.SerializeToElement(new
                {
                    accountId = id,
#if STAGE51_ISOLATED_UI
                    status = "未连接",
#else
                    status = _wsView?.CoreWebView2 is not null ? "已连接" : "未连接",
#endif
                }));
            case "hide":
                // Legacy geometry requests can arrive after a newer route
                // transition. Read the current trusted shell instead of
                // allowing an old hide to cover the user's current chat.
                await ResizeWsOverlayFromDomAsync(cancellationToken);
                return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, JsonSerializer.SerializeToElement(new
                {
                    accountId = id,
#if STAGE51_ISOLATED_UI
                    status = "未连接",
#else
                    status = "已连接",
#endif
                }));
            case "close":
                await CloseWsOverlayAsync(id, cancellationToken);
                await SetWsStatusAsync(id, "未连接", cancellationToken);
                return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, JsonSerializer.SerializeToElement(new { accountId = id, status = "未连接" }));
            case "reload":
            case "reconnect":
                await OpenWsOverlayAsync(openScope!, reload: true, cancellationToken: cancellationToken);
                return await WsStatusResponseAsync(requestId, id, cancellationToken);
            case "status":
                return await WsStatusResponseAsync(requestId, id, cancellationToken);
            case "probe":
                return await ProbeExistingCollectorStatusAsync(requestId, id, cancellationToken);
            case "configure-group-monitor":
                return await ConfigureGroupMonitorAsync(requestId, id, payload, cancellationToken);
            case "start-group-monitor":
                return await SetGroupMonitorStateAsync(requestId, id, "start", cancellationToken);
            case "pause-group-monitor":
                return await SetGroupMonitorStateAsync(requestId, id, "pause", cancellationToken);
            case "stop-group-monitor":
                return await SetGroupMonitorStateAsync(requestId, id, "stop", cancellationToken);
            case "discover-conversations":
                return await ExecuteWsCaptureAsync(requestId, id, "discover", cancellationToken);
            case "discover-group-filter":
                return await ExecuteCollectorCommandAsync(requestId, id, string.Empty, cancellationToken,
                    explicitGroupDiscovery: true, groupFilterDiscovery: true);
            case "verify-group-identities":
                if (verifyRoute != Volatile.Read(ref _routeGeneration) || verifyShell != Volatile.Read(ref _shellDocumentGeneration))
                    return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "COLLECTOR_CONTEXT_CHANGED", "群组工作区已切换，请重新核实。");
                return await ExecuteCollectorCommandAsync(requestId, id, string.Empty, cancellationToken,
                    explicitGroupDiscovery: true, groupFilterDiscovery: true, verifyGroupIdentities: true,
                    automaticGeneration: GetBool(payload, "automatic") ? payload.GetProperty("groupDiscoveryGeneration").GetString() : null);
            case "capture-visible-messages":
                return await ExecuteWsCaptureAsync(requestId, id, "messages", cancellationToken, StringValue(payload, "expectedConversationKey"));
            case "capture-selection":
                return await ExecuteWsCaptureAsync(requestId, id, "selection", cancellationToken);
            case "send-text":
                return await SendWsTextAsync(requestId, id, payload, cancellationToken);
            case "send-media":
                return await SendWsMediaAsync(requestId, id, payload, cancellationToken);
            case "broadcast-text":
                return await BroadcastWsTextAsync(requestId, id, payload, cancellationToken);
            default:
                return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "UNSUPPORTED", $"unsupported WS action: {action}");
        }
    }

    private static BridgeResponse WsSendFailure(string requestId, string code, string message)
        => new(false, code, message, JsonSerializer.SerializeToElement(new
        {
            ok = false, deliveryState = "failed", dispatchAttempted = false, notAttempted = true, phase = "preflight",
            platformMessageId = (string?)null, code, error = message,
        }), requestId, DesktopBridgeService.CurrentVersion);

    private static BridgeResponse WsSendUnknown(string requestId)
        => BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, JsonSerializer.SerializeToElement(new
        {
            ok = true, deliveryState = "unknown", dispatchAttempted = true,
            platformMessageId = (string?)null, code = "SEND_RESULT_UNKNOWN",
            error = "已调用页面发送流程，平台结果未核实；请核对原会话，不要直接重试。",
        }));

    private bool IsWsSendCurrent(WsSendOperationTicket ticket)
    {
        try
        {
            if (!App.WsService.TryGetSession(ticket.AccountId, out var current) || current is null) return false;
            return _wsSendGuard.IsCurrent(ticket, App.WsService.SelectedAccountId(WsAccountPurpose.Ordinary), current.Generation,
                current, current.View, current.View.CoreWebView2,
                IsWsChatPresented && ReferenceEquals(_wsView, current.View)
                    && string.Equals(App.WsRuntime.Snapshot().ForegroundAccountId, ticket.AccountId, StringComparison.OrdinalIgnoreCase));
        }
        catch (ObjectDisposedException) { return false; }
    }

    private async Task<BridgeResponse> ExecuteWsSendScriptAsync(string requestId, WsSendOperationTicket ticket,
        Func<Task<string>> dispatch, CancellationToken cancellationToken)
    {
        // This check is immediately adjacent to the invocation on the UI
        // thread: no await or page mutation occurs between check and dispatch.
        if (cancellationToken.IsCancellationRequested) return WsSendFailure(requestId, "CANCELLED", "发送已取消，未调用页面发送流程。");
        if (!IsWsSendCurrent(ticket)) return WsSendFailure(requestId, "SEND_CONTEXT_CHANGED", "WS 账号、会话或前台资格已改变；未发送。");
        string raw;
        try { raw = await dispatch().WaitAsync(cancellationToken); }
        catch { return WsSendUnknown(requestId); }
        // Once ExecuteScriptAsync was invoked, cancellation/lost response is
        // not evidence that a click did not happen. Never label it retryable.
        if (cancellationToken.IsCancellationRequested || !IsWsSendCurrent(ticket)) return WsSendUnknown(requestId);
        var result = ParseWebViewJsonResult(raw);
        if (result.ValueKind != JsonValueKind.Object) return WsSendUnknown(requestId);
        var deliveryState = StringValue(result, "deliveryState");
        var attempted = GetBool(result, "dispatchAttempted");
        if (deliveryState == "failed" && !attempted && result.TryGetProperty("dispatchAttempted", out var attemptValue)
            && attemptValue.ValueKind == JsonValueKind.False && !GetBool(result, "ok"))
            return WsSendFailure(requestId, StringValue(result, "code") is { Length: > 0 } code ? code : "SEND_PRE_DISPATCH_FAILED",
                StringValue(result, "error") is { Length: > 0 } error ? error : "页面拒绝发送；未执行发送点击。");
        if (deliveryState != "local_attempted" || !attempted || !GetBool(result, "ok")) return WsSendUnknown(requestId);
        var output = new Dictionary<string, object?>
        {
            ["ok"] = true, ["deliveryState"] = "local_attempted", ["dispatchAttempted"] = true,
            ["platformMessageId"] = null,
        };
        foreach (var name in new[] { "method", "chars", "mediaId", "fileName", "mimeType", "captionChars" })
            if (result.TryGetProperty(name, out var value)) output[name] = value.Clone();
        return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, JsonSerializer.SerializeToElement(output));
    }

    private async Task<BridgeResponse> SendWsTextAsync(string requestId, string accountId, JsonElement payload, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!GetBool(payload, "confirmed"))
            return WsSendFailure(requestId, "CONFIRMATION_REQUIRED", "发送前需要用户确认；未执行任何页面操作。");
        var text = StringValue(payload, "text");
        if (string.IsNullOrWhiteSpace(text))
            return WsSendFailure(requestId, "INVALID_REQUEST", "发送内容不能为空。");
        if (text.Length > 12000)
            return WsSendFailure(requestId, "INVALID_REQUEST", "发送内容超过 12000 字符。");
        if (!string.Equals(App.WsService.SelectedAccountId(WsAccountPurpose.Ordinary), accountId, StringComparison.OrdinalIgnoreCase))
            return WsSendFailure(requestId, "NOT_FOREGROUND", "发送只允许当前前台 WS 账号执行；后台监测席位不会发送消息。");
        if (!App.WsService.TryGetSession(accountId, out var session) || session?.View.CoreWebView2 is null)
            return WsSendFailure(requestId, "NOT_CONNECTED", "WS 页面尚未打开。");
        var core = session.View.CoreWebView2;
        var ticket = _wsSendGuard.Capture(accountId, session.Generation, session, session.View, core);
        if (!IsWsSendCurrent(ticket)) return WsSendFailure(requestId, "NOT_FOREGROUND", "WS 聊天未处于当前前台；未发送。");
        var expected = StringValue(payload, "conversationKey");
        if (string.IsNullOrWhiteSpace(expected)) expected = StringValue(payload, "conversationId");
        if (string.IsNullOrWhiteSpace(expected)) return WsSendFailure(requestId, "TARGET_REQUIRED", "发送缺少目标会话标识；未调用页面发送流程。");
        var script = BuildWsSendTextScript(expected, text);
        return await ExecuteWsSendScriptAsync(requestId, ticket, async () => await core.ExecuteScriptAsync(script), cancellationToken);
    }

    /// <summary>
    /// Sends one already selected media item through the foreground WS page.
    /// This is deliberately separate from <c>send-text</c>: a missing or
    /// unsupported WhatsApp file input is a hard, safe refusal and never falls
    /// back to sending the caption as a text message. The renderer keeps the
    /// uploaded media id for the audit/broadcast API; when its byte cache is
    /// gone, the native bridge resolves that id from the local sidecar. No
    /// account switch, conversation navigation or scrolling is performed here.
    /// </summary>
    private async Task<BridgeResponse> SendWsMediaAsync(string requestId, string accountId, JsonElement payload, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!GetBool(payload, "confirmed"))
            return WsSendFailure(requestId, "CONFIRMATION_REQUIRED", "媒体发送前需要用户确认；未执行任何页面操作。");
        if (!string.Equals(App.WsService.SelectedAccountId(WsAccountPurpose.Ordinary), accountId, StringComparison.OrdinalIgnoreCase))
            return WsSendFailure(requestId, "NOT_FOREGROUND", "媒体发送只允许当前前台 WS 账号执行；后台监测席位不会发送消息。");
        if (!App.WsService.TryGetSession(accountId, out var session) || session?.View.CoreWebView2 is null)
            return WsSendFailure(requestId, "NOT_CONNECTED", "WS 页面尚未打开。");
        var core = session.View.CoreWebView2;
        var ticket = _wsSendGuard.Capture(accountId, session.Generation, session, session.View, core);
        if (!IsWsSendCurrent(ticket)) return WsSendFailure(requestId, "NOT_FOREGROUND", "WS 聊天未处于当前前台；未发送媒体。");

        var mediaId = StringValue(payload, "mediaId");
        var fileName = StringValue(payload, "fileName");
        var mimeType = StringValue(payload, "mimeType");
        var caption = StringValue(payload, "caption");
        var dataBase64 = StringValue(payload, "dataBase64");
        var expected = StringValue(payload, "conversationKey");
        if (string.IsNullOrWhiteSpace(expected)) expected = StringValue(payload, "conversationId");
        if (string.IsNullOrWhiteSpace(expected)) return WsSendFailure(requestId, "TARGET_REQUIRED", "媒体发送缺少目标会话标识；未调用页面发送流程。");
        if (string.IsNullOrWhiteSpace(mediaId) && string.IsNullOrWhiteSpace(dataBase64))
            return WsSendFailure(requestId, "MEDIA_BYTES_UNAVAILABLE", "媒体没有可发送的内容；请重新选择附件。未发送。");
        if (string.IsNullOrWhiteSpace(dataBase64) && !string.IsNullOrWhiteSpace(mediaId))
        {
            _api ??= App.LocalService?.IsRunning == true ? App.LocalService.CreateApiClient() : null;
            if (_api is null)
                return WsSendFailure(requestId, "MEDIA_BYTES_UNAVAILABLE", "本机媒体服务尚未就绪；未发送。");
            var mediaPath = $"api/ws/media/{Uri.EscapeDataString(mediaId)}?accountId={Uri.EscapeDataString(accountId)}";
            BinaryApiResponse binary;
            try { binary = await _api.GetBytesAsync(mediaPath, cancellationToken, 24 * 1024 * 1024); }
            catch (OperationCanceledException) { return WsSendFailure(requestId, "CANCELLED", "媒体读取已取消；未调用页面发送流程。"); }
            catch { return WsSendFailure(requestId, "MEDIA_BYTES_UNAVAILABLE", "媒体读取失败；未调用页面发送流程。"); }
            if (cancellationToken.IsCancellationRequested) return WsSendFailure(requestId, "CANCELLED", "媒体读取已取消；未调用页面发送流程。");
            if (!IsWsSendCurrent(ticket)) return WsSendFailure(requestId, "SEND_CONTEXT_CHANGED", "媒体读取期间 WS 账号、会话或前台资格已改变；未发送。");
            if (!binary.Ok || binary.Data.Length == 0)
                return WsSendFailure(requestId, "MEDIA_BYTES_UNAVAILABLE", "媒体文件不可用或已过期；未发送。");
            dataBase64 = Convert.ToBase64String(binary.Data);
            if (string.IsNullOrWhiteSpace(mimeType) && !string.IsNullOrWhiteSpace(binary.ContentType)) mimeType = binary.ContentType;
        }
        if (dataBase64.Length > 34 * 1024 * 1024)
            return WsSendFailure(requestId, "INVALID_REQUEST", "媒体过大，单个附件最多 24 MB。未发送。");
        if (fileName.Length > 240 || mimeType.Length > 160 || caption.Length > 12000)
            return WsSendFailure(requestId, "INVALID_REQUEST", "媒体文件名、类型或说明超过允许长度。未发送。");
        if (string.IsNullOrWhiteSpace(fileName)) fileName = "attachment";
        if (string.IsNullOrWhiteSpace(mimeType)) mimeType = "application/octet-stream";

        // Only the active foreground view is touched.  BuildWsSendMediaScript
        // performs a second DOM-level conversation guard and returns a
        // structured refusal for unsupported page structures.
        var script = BuildWsSendMediaScript(expected, mediaId, fileName, mimeType, caption, dataBase64);
        return await ExecuteWsSendScriptAsync(requestId, ticket, async () => await core.ExecuteScriptAsync(script), cancellationToken);
    }

    private async Task<BridgeResponse> BroadcastWsTextAsync(string requestId, string accountId, JsonElement payload, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!GetBool(payload, "confirmed"))
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "CONFIRMATION_REQUIRED", "群发前需要用户确认；未执行任何页面操作。");
        if (!payload.TryGetProperty("recipients", out var recipients) || recipients.ValueKind != JsonValueKind.Array)
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "INVALID_REQUEST", "群发缺少会话列表。");
        var values = recipients.EnumerateArray().ToArray();
        if (values.Length > 50)
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "INVALID_REQUEST", "单次群发最多 50 个目标；未执行任何发送。");
        var results = new List<object>(values.Length);
        foreach (var recipient in values)
        {
            cancellationToken.ThrowIfCancellationRequested();
            var childPayload = new Dictionary<string, JsonElement>(StringComparer.OrdinalIgnoreCase);
            if (recipient.ValueKind == JsonValueKind.Object)
                foreach (var item in recipient.EnumerateObject()) childPayload[item.Name] = item.Value.Clone();
            if (!childPayload.ContainsKey("conversationKey") && !childPayload.ContainsKey("conversationId"))
                return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "INVALID_REQUEST", "群发队列项缺少目标会话标识；未继续发送。");
            childPayload["confirmed"] = JsonSerializer.SerializeToElement(true);
            if (!childPayload.ContainsKey("text") && payload.TryGetProperty("text", out var broadcastText)) childPayload["text"] = broadcastText.Clone();
            var response = await SendWsTextAsync(requestId, accountId, JsonSerializer.SerializeToElement(childPayload), cancellationToken);
            results.Add(new { ok = response.Ok, errorCode = response.ErrorCode, message = response.Message, data = response.Data });
            // Keep a visible pacing boundary between recipients.  This is a
            // native safety net in addition to the sidecar's per-account rate
            // limiter, and it prevents a fast loop from flooding the page.
            if (values.Length > 1) await Task.Delay(TimeSpan.FromMilliseconds(850), cancellationToken);
        }
        return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, JsonSerializer.SerializeToElement(new { accountId, count = results.Count, results }));
    }

    private static string BuildWsSendTextScript(string expectedConversation, string text)
    {
        var expectedJson = JsonSerializer.Serialize(expectedConversation ?? string.Empty);
        var textJson = JsonSerializer.Serialize(text ?? string.Empty);
        return $$"""
(() => {
  const expected = {{expectedJson}};
  const value = {{textJson}};
  const failed = (code, error) => ({ ok:false, deliveryState:'failed', dispatchAttempted:false, notAttempted:true, phase:'preflight', platformMessageId:null, code, error });
  const clean = input => String(input ?? '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
  const comparable = input => clean(input).replace(/^\+/, '').replace(/[^\p{L}\p{N}]+/gu, '');
  const header = document.querySelector('[data-testid="conversation-header"], [data-testid*="conversation-header" i], [data-testid*="chat-header" i], #main header, #main [role="heading"]');
  const observed = [header?.getAttribute?.('data-id'), header?.getAttribute?.('data-chat-id'), header?.getAttribute?.('aria-label'), header?.innerText, header?.textContent].map(clean).filter(Boolean);
  const target = comparable(expected);
  if (!value.trim()) return failed('INVALID_REQUEST', '发送内容不能为空。');
  if (target && !observed.some(item => comparable(item) === target || (comparable(item).length >= 7 && target.length >= 7 && (comparable(item).endsWith(target) || target.endsWith(comparable(item))))))
    return failed('WRONG_CONVERSATION', '当前 WS 会话与目标不一致；未发送。');
  const composer = [...document.querySelectorAll('[contenteditable="true"], [role="textbox"]')].find(node => {
    const aria = clean(node.getAttribute?.('aria-label'));
    return node.isConnected && !node.closest?.('#pane-side') && (!aria || !/search|搜索/i.test(aria));
  });
  if (!composer) return failed('COMPOSER_NOT_FOUND', '当前 WS 页面未找到消息输入框；未发送。');
  try { composer.focus(); } catch {}
  let inserted = false;
  try { inserted = document.execCommand('insertText', false, value); } catch {}
  if (!inserted) {
    try { composer.textContent = value; composer.dispatchEvent(new InputEvent('input', { bubbles:true, inputType:'insertText', data:value })); inserted = true; } catch {}
  }
  if (!inserted) return failed('COMPOSER_WRITE_FAILED', '消息输入框写入失败；未发送。');
  const send = [...document.querySelectorAll('button,[role="button"]')].find(node => {
    const label = clean(node.getAttribute?.('aria-label') || node.getAttribute?.('title') || node.getAttribute?.('data-testid'));
    return /send|发送|message-send/.test(label);
  });
  if (!send) return failed('SEND_BUTTON_NOT_FOUND', '当前 WS 页面未找到发送按钮；文本已留在输入框，未发送。');
  try { send.click(); } catch { return { ok:true, deliveryState:'unknown', dispatchAttempted:true, platformMessageId:null, code:'SEND_RESULT_UNKNOWN', error:'已调用 WS 发送按钮，结果未核实；请勿直接重试。' }; }
  return { ok:true, deliveryState:'local_attempted', dispatchAttempted:true, platformMessageId:null, method:'dom-composer', chars:value.length };
})()
""";
    }

    private static string BuildWsSendMediaScript(string expectedConversation, string mediaId, string fileName, string mimeType, string caption, string dataBase64)
    {
        var expectedJson = JsonSerializer.Serialize(expectedConversation ?? string.Empty);
        var mediaIdJson = JsonSerializer.Serialize(mediaId ?? string.Empty);
        var fileNameJson = JsonSerializer.Serialize(fileName ?? "attachment");
        var mimeJson = JsonSerializer.Serialize(mimeType ?? "application/octet-stream");
        var captionJson = JsonSerializer.Serialize(caption ?? string.Empty);
        var bytesJson = JsonSerializer.Serialize(dataBase64 ?? string.Empty);
        return $$"""
(() => {
  const expected = {{expectedJson}};
  const mediaId = {{mediaIdJson}};
  const fileName = {{fileNameJson}} || 'attachment';
  const mimeType = {{mimeJson}} || 'application/octet-stream';
  const caption = {{captionJson}};
  const encoded = {{bytesJson}};
  const failed = (code, error) => ({ ok:false, deliveryState:'failed', dispatchAttempted:false, notAttempted:true, phase:'preflight', platformMessageId:null, code, error });
  const clean = input => String(input ?? '').replace(/\s+/g, ' ').trim().toLocaleLowerCase();
  const comparable = input => clean(input).replace(/^\+/, '').replace(/[^\p{L}\p{N}]+/gu, '');
  const header = document.querySelector('[data-testid="conversation-header"], [data-testid*="conversation-header" i], [data-testid*="chat-header" i], #main header, #main [role="heading"]');
  const observed = [header?.getAttribute?.('data-id'), header?.getAttribute?.('data-chat-id'), header?.getAttribute?.('aria-label'), header?.innerText, header?.textContent].map(clean).filter(Boolean);
  const target = comparable(expected);
  if (target && !observed.some(item => comparable(item) === target || (comparable(item).length >= 7 && target.length >= 7 && (comparable(item).endsWith(target) || target.endsWith(comparable(item))))))
    return failed('WRONG_CONVERSATION', '当前 WS 会话与目标不一致；未发送媒体。');
  if (!encoded) return failed('MEDIA_BYTES_UNAVAILABLE', '当前页面没有可用的媒体字节；未发送。');
  let bytes;
  try {
    const binary = atob(encoded);
    const output = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) output[index] = binary.charCodeAt(index);
    bytes = output;
  } catch { return failed('MEDIA_DECODE_FAILED', '媒体内容无法解码；未发送。'); }
  const input = [...document.querySelectorAll('input[type="file"]')].find(node => node.isConnected && !node.disabled);
  if (!input) return failed('MEDIA_INPUT_NOT_FOUND', '当前 WS 页面未提供附件输入控件；未发送媒体。');
  try {
    const transfer = new DataTransfer();
    transfer.items.add(new File([bytes], fileName, { type: mimeType }));
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles:true }));
  } catch { return failed('MEDIA_INPUT_ASSIGN_FAILED', 'WS 附件输入控件拒绝该文件；未发送。'); }
  if (caption.trim()) {
    const composer = [...document.querySelectorAll('[contenteditable="true"], [role="textbox"]')].find(node => {
      const aria = clean(node.getAttribute?.('aria-label'));
      return node.isConnected && !node.closest?.('#pane-side') && (!aria || !/search|搜索/i.test(aria));
    });
    if (!composer) return failed('COMPOSER_NOT_FOUND', '当前 WS 页面未找到媒体说明输入框；媒体已保留在附件预览，未发送。');
    try { composer.focus(); } catch {}
    let inserted = false;
    try { inserted = document.execCommand('insertText', false, caption); } catch {}
    if (!inserted) {
      try { composer.textContent = caption; composer.dispatchEvent(new InputEvent('input', { bubbles:true, inputType:'insertText', data:caption })); inserted = true; } catch {}
    }
    if (!inserted) return failed('COMPOSER_WRITE_FAILED', '媒体说明写入失败；媒体已保留在附件预览，未发送。');
  }
  const send = [...document.querySelectorAll('button,[role="button"]')].find(node => {
    const label = clean(node.getAttribute?.('aria-label') || node.getAttribute?.('title') || node.getAttribute?.('data-testid'));
    return /send|发送|message-send/.test(label);
  });
  if (!send) return failed('MEDIA_SEND_BUTTON_NOT_FOUND', '当前 WS 页面未找到媒体发送按钮；附件已保留，未发送。');
  try { send.click(); } catch { return { ok:true, deliveryState:'unknown', dispatchAttempted:true, platformMessageId:null, code:'SEND_RESULT_UNKNOWN', error:'已调用 WS 媒体发送按钮，结果未核实；请勿直接重试。' }; }
  return { ok:true, deliveryState:'local_attempted', dispatchAttempted:true, platformMessageId:null, method:'dom-media', mediaId, fileName, mimeType, captionChars:caption.length };
})()
""";
    }

    private async Task<BridgeResponse> ConfigureGroupMonitorAsync(string requestId, string accountId, JsonElement payload, CancellationToken cancellationToken)
    {
        var profileId = StringValue(payload, "profileId");
        if (profileId.Length == 0 || _api is null)
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "INVALID_REQUEST", "请先保存群组监测配置。");
        var profilePath = $"api/ws/group-monitors/{Uri.EscapeDataString(profileId)}?accountId={Uri.EscapeDataString(accountId)}";
        var saved = await _api.SendJsonAsync(profilePath, HttpMethod.Get, cancellationToken: cancellationToken);
        if (!saved.Ok || saved.Data is not { ValueKind: JsonValueKind.Object } data
            || !data.TryGetProperty("profile", out var profile) || StringValue(profile, "accountId") != accountId
            || !profile.TryGetProperty("targets", out var targets) || targets.ValueKind != JsonValueKind.Array)
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "GROUP_MONITOR_CONFIG_UNAVAILABLE", "本机数据服务未确认群组配置。");
        var enabledTargets = targets.EnumerateArray().Where(item => item.ValueKind == JsonValueKind.Object && GetBool(item, "enabled")).ToArray();
        if (enabledTargets.Length > 500)
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "GROUP_MONITOR_TARGET_LIMIT", "每个监测配置最多启用 500 个群组；本次配置未应用，原有效配置保持不变。");
        var interval = GetInt(profile, "pollIntervalSec");
        var config = JsonSerializer.SerializeToElement(new
        {
            profileId,
            intervalSec = Math.Clamp(interval > 0 ? interval : 45, 15, 3600),
            enabled = GetBool(profile, "enabled"),
            targets = enabledTargets.Where(item => GetLong(item, "targetGrantEpoch") > 0)
                .Select(item => new { targetId = StringValue(item, "id"), groupJid = StringValue(item, "groupJid"), createdAt = StringValue(item, "createdAt"), targetGrantEpoch = GetLong(item, "targetGrantEpoch"), enabled = true }).ToArray(),
        });
        var response = await ExecuteCollectorCommandAsync(requestId, accountId,
            $"JSON.stringify(window.__zhikeWsConfigureGroupMonitor?.({config.GetRawText()}) ?? {{supported:false}})", cancellationToken);
        if (response.Ok)
        {
            _wsCollectorMonitor[accountId] = config;
            _wsCollectorMonitorStatus.Remove(accountId);
            if (!GetBool(config, "enabled") || config.GetProperty("targets").GetArrayLength() == 0)
                _wsCollectorMonitorRunning.Remove(accountId);
        }
        return response;
    }

    private async Task<BridgeResponse> SetGroupMonitorStateAsync(string requestId, string accountId, string action, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var stopping = action is "pause" or "stop";
        if (stopping) _wsCollectorMonitorRunning.Remove(accountId);
        else if (!_wsCollectorMonitor.TryGetValue(accountId, out var config) || !GetBool(config, "enabled")
            || config.GetProperty("targets").GetArrayLength() == 0)
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "GROUP_MONITOR_TARGETS_REQUIRED", "请为此监测账号启用至少一个群组。");
        var method = action switch { "start" => "Start", "pause" => "Pause", _ => "Stop" };
        var response = await ExecuteCollectorCommandAsync(requestId, accountId,
            $"JSON.stringify(window.__zhikeWsGroupMonitor{method}?.() ?? {{supported:false}})", cancellationToken);
        if (response.Ok && action == "start") _wsCollectorMonitorRunning.Add(accountId);
        if (stopping && App.WsService.TryGetSession(accountId, out var session)
            && session?.CollectorView is { } collector && _wsCaptureProducers.TryGetValue(collector, out var producer))
        {
            var groupScopes = producer.Authorities.Where(pair => pair.Key.Kind == "group-members").ToArray();
            foreach (var (scope, _) in groupScopes) producer.Authorities.Remove(scope);
            await RevokeWsCaptureAuthoritiesAsync(groupScopes);
        }
        return response;
    }

    private async Task<List<StoredWsAccount>> LoadWsAccountsAsync(CancellationToken cancellationToken = default)
    {
        var local = (await _wsAccountStore.LoadAsync(cancellationToken)).ToList();
        if (local.Count == 0)
        {
            // The default row is a configuration anchor, not demo business
            // data. It keeps the original page from rendering an empty
            // account rail on first launch.
            local = (await _wsAccountStore.UpdateAsync(rows => rows.Count == 0
                ? [new StoredWsAccount("default", "默认账号", "未连接")] : rows, cancellationToken)).ToList();
        }
        if (_api is null)
        {
            App.WsRuntime.RegisterAccounts(local);
            return local;
        }
        var conflictingIds = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        try
        {
            var remote = await _api.GetWsAccountsAsync(cancellationToken);
            if (remote is not null)
            {
                // SQLite preserves raw case-sensitive IDs. Reject ambiguous
                // IDs before merging into the case-insensitive native index.
                foreach (var conflict in remote.GroupBy(account => account.Id, StringComparer.OrdinalIgnoreCase).Where(group => group.Count() > 1))
                    conflictingIds.Add(conflict.Key);
                foreach (var accountId in conflictingIds)
                {
                    if (App.WsService.TryGetSession(accountId, out _))
                        await ReleaseForgottenWsAccountAsync(accountId, cancellationToken);
                    _wsAccountPurposes.TryRemove(accountId, out _);
                }
                var unambiguous = remote.Where(account => !conflictingIds.Contains(account.Id)).ToArray();
                foreach (var account in unambiguous)
                {
                    if (App.WsService.TryGetSession(account.Id, out var session)
                        && (!account.Enabled || session?.Purpose != account.Purpose))
                        await ReleaseForgottenWsAccountAsync(account.Id, cancellationToken);
                    if (account.Enabled) _wsAccountPurposes[account.Id] = account.Purpose;
                    else _wsAccountPurposes.TryRemove(account.Id, out _);
                }
                local = (await _wsAccountStore.UpdateAsync(rows => MergeWsAccounts(rows, unambiguous), cancellationToken)).ToList();
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
        catch { /* local account index is the offline fallback */ }
        local.RemoveAll(account => conflictingIds.Contains(account.Id));
        App.WsRuntime.RegisterAccounts(local);
        return local;
    }

    private async Task<string> ConfirmWsAccountPurposeAsync(string accountId, CancellationToken cancellationToken)
    {
        if (_api is null) return string.Empty;
        var accounts = await _api.GetWsAccountsAsync(cancellationToken);
        var matches = accounts?.Where(item => string.Equals(item.Id, accountId, StringComparison.OrdinalIgnoreCase)).Take(2).ToArray();
        var account = matches is [var candidate] && candidate.Id == accountId ? candidate : null;
        if (account is null || !account.Enabled)
        {
            _wsAccountPurposes.TryRemove(accountId, out _);
            if (App.WsService.TryGetSession(accountId, out _)) await ReleaseForgottenWsAccountAsync(accountId, cancellationToken);
            return string.Empty;
        }

        if (App.WsService.TryGetSession(accountId, out var session) && session?.Purpose != account.Purpose)
            await ReleaseForgottenWsAccountAsync(accountId, cancellationToken);
        _wsAccountPurposes[accountId] = account.Purpose;
        return account.Purpose;
    }

    private static List<StoredWsAccount> MergeWsAccounts(IReadOnlyList<StoredWsAccount> rows, IEnumerable<WsAccountDto> remote)
    {
        var accounts = rows.ToList();
        foreach (var item in remote)
        {
            var index = accounts.FindIndex(row => string.Equals(row.Id, item.Id, StringComparison.OrdinalIgnoreCase));
            var status = string.IsNullOrWhiteSpace(item.RuntimeStatus) ? item.Status : item.RuntimeStatus;
            if (index < 0)
            {
                accounts.Add(new StoredWsAccount(item.Id, item.DisplayName, status, item.LastSeen, item.LastKnownStatus, item.Purpose, item.Settings, item.Enabled));
                continue;
            }
            var existing = accounts[index];
            accounts[index] = existing with
            {
                DisplayName = string.IsNullOrWhiteSpace(item.DisplayName) ? existing.DisplayName : item.DisplayName,
                Status = string.IsNullOrWhiteSpace(status) ? existing.Status : status,
                LastSeen = item.LastSeen ?? existing.LastSeen,
                LastKnownStatus = string.IsNullOrWhiteSpace(item.LastKnownStatus) ? existing.LastKnownStatus : item.LastKnownStatus,
                Purpose = item.Purpose,
                Settings = item.Settings,
                Enabled = item.Enabled,
            };
        }
        return accounts;
    }

    private static object ToWsAccountDto(StoredWsAccount account)
    {
        var status = account.Status;
#if S5_QA_ISOLATED
        if (!S5QaRuntime.LiveWhatsAppAllowed) status = "离线验收";
#endif
        return new { id = account.Id, displayName = account.DisplayName, enabled = account.Enabled, status, runtimeStatus = status, lastSeen = account.LastSeen, lastKnownStatus = account.LastKnownStatus, purpose = account.Purpose, settings = account.Settings };
    }

    private async Task OpenWsOverlayAsync(WsOpenScope scope, bool reload = false, bool collector = false, CancellationToken cancellationToken = default)
    {
        await _wsGate.WaitAsync(cancellationToken);
        try
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (!IsWsOpenCurrent(scope)) throw new WsOpenContextChangedException();
            BindWsRuntime();
            var request = scope.Request;
            var accountId = request.AccountId;
            var acquired = await App.WsService.ShowAccountAsync(accountId, cancellationToken, request.Purpose, request,
                () => IsWsOpenCurrent(scope));
#if STAGE51_ISOLATED_UI
            Stage51Isolation.Record("ws-account-selected", new { accountId, generation = acquired.Session.Generation, created = acquired.Created, reload });
#endif
            if (!collector) _wsCollectorLoginRequests.Remove(request.Purpose);
            SyncPooledWsPresentation();
            if (reload)
            {
                if (_wsNavigation.TryGetValue(acquired.Session.View, out var visibleNavigation)) visibleNavigation.Request("explicit-refresh-or-reconnect", explicitBoundary: true);
                if (acquired.Session.View.CoreWebView2 is not null) acquired.Session.View.CoreWebView2.Reload();
            }
            await ResizeWsOverlayFromDomAsync(cancellationToken);
            RequestWsOverlayResize();
#if !STAGE51_ISOLATED_UI
            if (acquired.Created) await SetWsStatusAsync(accountId, "连接中", cancellationToken);
#endif
        }
        finally { _wsGate.Release(); }
    }

    private async Task<bool> CloseWsOverlayAsync(string accountId, CancellationToken cancellationToken = default)
    {
        await _wsGate.WaitAsync(cancellationToken);
        try
        {
            var removed = await App.WsService.CloseAccountAsync(accountId, cancellationToken, cancelPendingOpen: false);
            SyncPooledWsPresentation();
            return removed;
        }
        finally { _wsGate.Release(); }
    }

    private void HideWsOverlay()
    {
#if S5_QA_ISOLATED
        _ = StopVisibleIncrementalCaptureAsync("当前私聊已隐藏，请重新授权。 ");
#endif
        if (WsOverlayLayer.IsHitTestVisible) _wsSendGuard.Invalidate();
        if (App.WsRuntime.Snapshot().ForegroundAccountId is not null) App.WsService.HideForeground();
        if (_wsView is not null)
        {
            _wsView.IsHitTestVisible = false;
            _wsView.IsTabStop = false;
        }
        _wsOverlayGeometryApplied = false;
        WsOverlayLayer.Opacity = 0d;
        WsOverlayLayer.IsHitTestVisible = false;
        if (_wsView?.CoreWebView2 is null)
        {
            WsOverlayLayer.Visibility = Visibility.Collapsed;
            return;
        }
        // Collapsing the parent also collapses WebView2's viewport. WhatsApp
        // then has no rendered list geometry and a background retry cannot
        // discover or open the next conversation even though JS still runs.
        // Keep its viewport laid out, but make the whole surface transparent:
        // placing it behind a translucent shell alone lets the login QR bleed
        // through the shell's placeholder. It cannot receive pointer input.
        // Opening can finish after the user has already left the WS route.
        // In that case no visible bounds have ever been applied to the view.
        if (!double.IsFinite(WsOverlayBorder.Width) || WsOverlayBorder.Width < 40d)
            WsOverlayBorder.Width = Math.Clamp(WebViewHost.ActualWidth, 820d, 1440d);
        if (!double.IsFinite(WsOverlayBorder.Height) || WsOverlayBorder.Height < 40d)
            WsOverlayBorder.Height = Math.Clamp(WebViewHost.ActualHeight, 540d, 900d);
        Canvas.SetZIndex(WsOverlayLayer, -1);
        WsOverlayLayer.Visibility = Visibility.Visible;
    }

    private void ShowWsOverlay()
    {
        // Restore presentation even when the accepted rectangle is unchanged.
        // Avoid redundant property writes during ordinary geometry polling.
        if (_wsView is null) return;
        if (_wsView.Opacity != 1d) _wsView.Opacity = 1d;
        if (!_wsView.IsHitTestVisible) _wsView.IsHitTestVisible = true;
        if (!_wsView.IsTabStop) _wsView.IsTabStop = true;
        if (WsOverlayLayer.Opacity != 1d) WsOverlayLayer.Opacity = 1d;
        if (Canvas.GetZIndex(WsOverlayLayer) != 20) Canvas.SetZIndex(WsOverlayLayer, 20);
        if (WsOverlayLayer.Visibility != Visibility.Visible) WsOverlayLayer.Visibility = Visibility.Visible;
        if (!WsOverlayLayer.IsHitTestVisible) WsOverlayLayer.IsHitTestVisible = true;
        if (IsWsChatPresented && !string.Equals(App.WsRuntime.Snapshot().ForegroundAccountId, _wsViewAccountId, StringComparison.OrdinalIgnoreCase))
            App.WsRuntime.SetForegroundAccount(_wsViewAccountId);
    }

    private bool IsWsOverlayPresentationActive
        => _wsView?.CoreWebView2 is not null
            && string.Equals(_wsPresentationAccountId, _wsViewAccountId, StringComparison.OrdinalIgnoreCase)
            && (_wsChatPageActive && _currentRoute == "ws-workbench"
                || _wsGroupMonitorPageActive && _currentRoute == "ws-group-workbench");

    private bool IsWsChatPresented
        => _hostWindowRenderable && WsOverlayLayer.IsHitTestVisible && _wsChatPageActive
            && IsWsOverlayPresentationActive
            && ReferenceEquals(_wsView, App.WsService.SelectedSession(WsAccountPurpose.Ordinary)?.View);

#if STAGE51_ISOLATED_UI
    private async Task CaptureStage51ShellPreviewAsync(int frameCount)
    {
        const string operation = "CoreWebView2.CapturePreviewAsync";
        const string surface = "shell-webview";
        var core = _webView?.CoreWebView2;
        var status = _stage51PreviewInProgress ? "busy"
            : _stage51PreviewCount >= 128 ? "limit"
            : !_hostWindowRenderable || core is null || !IsTrustedWorkbenchOrigin(core.Source) ? "unavailable" : null;
        if (status is not null)
        {
            Stage51Isolation.Record("stage51-preview-skipped", new { frameCount, operation, surface, status });
            return;
        }

        _stage51PreviewInProgress = true;
        var sequence = ++_stage51PreviewCount;
        var tick = Environment.TickCount64;
        var filename = $"stage51-preview-{Environment.ProcessId}-{sequence:D3}-{Guid.NewGuid():N}.png";
        try
        {
            Stage51Isolation.Record("stage51-preview-start", new { frameCount, sequence, tick, operation, surface, filename });
            using var preview = new Windows.Storage.Streams.InMemoryRandomAccessStream();
            await core!.CapturePreviewAsync(CoreWebView2CapturePreviewImageFormat.Png, preview);
            var capturedTick = Environment.TickCount64;
            preview.Seek(0);
            using var source = preview.AsStreamForRead();
            await using (var target = new FileStream(Path.Combine(Stage51Isolation.Root, filename), FileMode.CreateNew,
                FileAccess.Write, FileShare.None, 8192, useAsync: true))
                await source.CopyToAsync(target);
            Stage51Isolation.Record("stage51-preview-complete", new
            {
                frameCount, sequence, tick, capturedTick, completedTick = Environment.TickCount64,
                operation, surface, filename, bytes = preview.Size,
            });
        }
        catch (Exception error)
        {
            Stage51Isolation.Record("stage51-preview-failed", new
            {
                frameCount, sequence, tick, completedTick = Environment.TickCount64, operation, surface, filename, error.HResult,
            });
        }
        finally { _stage51PreviewInProgress = false; }
    }

    // WinUI exposes the composition control and its arranged geometry, not
    // the WebView2 controller's Bounds, BoundsMode, scale or ZoomFactor.
    internal object ReadStage51WebViewLayout(bool includeCoreCounts) => new
    {
        host = Stage51InputDiagnostics.Bounds(WebViewHost),
        shell = Stage51InputDiagnostics.Bounds(_webView),
        wsOverlay = Stage51InputDiagnostics.Bounds(WsOverlayBorder),
        wsForeground = Stage51InputDiagnostics.Bounds(_wsView),
        controllerMetrics = "unavailable",
        cores = includeCoreCounts ? ReadStage51CoreCounts() : null,
    };

    private object ReadStage51CoreCounts()
    {
        var sessions = App.WsService.Sessions();
        var shell = _webView?.CoreWebView2 is null ? 0 : 1;
        var visibleWs = sessions.Count(session => session.IsReady);
        var collector = sessions.Count(session => session.CollectorView?.CoreWebView2 is not null);
        return new { shell, visibleWs, collector, total = shell + visibleWs + collector };
    }

    private void RecordIsolatedWsBoundsDecision(JsonElement payload, bool accepted)
    {
        var hasBounds = payload.TryGetProperty("bounds", out var bounds) && bounds.ValueKind == JsonValueKind.Object;
        Stage51Isolation.Record("ws-bounds-decision", new
        {
            page = StringValue(payload, "workspacePage"),
            accountId = StringValue(payload, "accountId"),
            routeActive = GetBool(payload, "routeActive"),
            routeVisible = GetBool(payload, "routeVisible"),
            sequence = GetLong(payload, "sequence"),
            lastAcceptedSequence = _lastWsBoundsSequence,
            currentRoute = _currentRoute,
            nativeViewAccountId = _wsViewAccountId,
            activeAccountId = App.WsService.SelectedAccountId(_wsGroupMonitorPageActive ? WsAccountPurpose.GroupMonitor : WsAccountPurpose.Ordinary),
            presentationAccountId = _wsPresentationAccountId,
            accepted,
            chatActive = IsWsChatPresented,
            hostRenderable = _hostWindowRenderable,
            hasNativeCore = _wsView?.CoreWebView2 is not null,
            hasBounds,
            hidden = hasBounds && GetBool(bounds, "hidden"),
            x = hasBounds ? GetDouble(bounds, "x") : 0,
            y = hasBounds ? GetDouble(bounds, "y") : 0,
            width = hasBounds ? GetDouble(bounds, "width") : 0,
            height = hasBounds ? GetDouble(bounds, "height") : 0,
            overlayGeometryApplied = _wsOverlayGeometryApplied,
            overlayHitTestVisible = WsOverlayLayer.IsHitTestVisible,
            overlayZIndex = Canvas.GetZIndex(WsOverlayLayer),
        });
    }
#endif

    private static bool IsWsWorkspaceRoute(string route) => route is "ws-workbench" or "ws-group-workbench";

    private bool ApplyTrustedWsRouteVisibility(JsonElement payload)
    {
        if (_workbenchNavigationId is not null) return false;
        if (!payload.TryGetProperty("routeActive", out var activeValue)
            || activeValue.ValueKind is not (JsonValueKind.True or JsonValueKind.False)) return false;
        var routeActive = activeValue.GetBoolean();
        var route = StringValue(payload, "route");
        if (!IsWsWorkspaceRoute(route) && (route != "legacy-background" || routeActive)) return false;
        var workspacePage = StringValue(payload, "workspacePage");
        if (routeActive && !(route switch
        {
            "ws-workbench" => workspacePage is "overview" or "accounts" or "chat" or "collection"
                or "contacts" or "ai" or "crm" or "tasks" or "logs" or "settings",
            "ws-group-workbench" => workspacePage is "group-monitor" or "group-reading" or "groups" or "members" or "accounts" or "logs" or "settings",
            _ => false,
        })) return false;
        var presentationAccountId = StringValue(payload, "accountId");
        if (presentationAccountId.Length > 200) return false;
        var documentId = StringValue(payload, "documentId");
        var sequence = GetLong(payload, "sequence");
        if (string.IsNullOrWhiteSpace(documentId) || documentId.Length > 128 || sequence <= 0) return false;
        var shellGeneration = Volatile.Read(ref _shellDocumentGeneration);
        var documentChanged = _wsBoundsShellGeneration != shellGeneration;
        if (documentChanged)
        {
            if (documentId == _wsBoundsDocumentId) return false;
            _wsSendGuard.Invalidate();
            _wsBoundsDocumentId = documentId;
            _wsBoundsShellGeneration = shellGeneration;
            _lastWsBoundsSequence = 0;
        }
        else if (documentId != _wsBoundsDocumentId) return false;
        if (sequence <= _lastWsBoundsSequence) return false;
        _lastWsBoundsSequence = sequence;

        var wasChatActive = _wsChatPageActive;
        var wasGroupMonitorActive = _wsGroupMonitorPageActive;
        var wasGroupDirectoryActive = _wsGroupDirectoryPageActive;
        var previousPresentationAccountId = _wsPresentationAccountId;
        _wsChatPageActive = routeActive && route == "ws-workbench" && workspacePage == "chat";
        #if !S5_QA_ISOLATED && !STAGE51_ISOLATED_UI
        SetCollectorBoardPage(!File.Exists(ArchiveHostPath) && routeActive && route == "ws-workbench" && workspacePage == "collection", presentationAccountId);
#else
        SetCollectorBoardPage(routeActive && route == "ws-workbench" && workspacePage == "collection", presentationAccountId);
#endif
        ApplyCollectorBoardBounds(payload);
        _wsGroupMonitorPageActive = routeActive && route == "ws-group-workbench" && workspacePage == "group-monitor";
        _wsGroupDirectoryPageActive = routeActive && route == "ws-group-workbench" && workspacePage == "groups";
        _wsPresentationAccountId = routeActive ? presentationAccountId : string.Empty;
        var presentationRoute = routeActive ? route : "legacy-background";
        var routeChanged = _currentRoute != presentationRoute;
        _currentRoute = presentationRoute;
        if (documentChanged || routeChanged || wasChatActive != _wsChatPageActive || wasGroupMonitorActive != _wsGroupMonitorPageActive
            || wasGroupDirectoryActive != _wsGroupDirectoryPageActive
            || !string.Equals(previousPresentationAccountId, _wsPresentationAccountId, StringComparison.OrdinalIgnoreCase))
        {
            if (wasChatActive && (documentChanged || !_wsChatPageActive
                || !string.Equals(previousPresentationAccountId, _wsPresentationAccountId, StringComparison.OrdinalIgnoreCase)))
                _wsCollectorLoginRequests.Remove(WsAccountPurpose.Ordinary);
            if (wasGroupMonitorActive) LeaveDedicatedLoginPresentation();
            _wsSendGuard.Invalidate();
            Interlocked.Increment(ref _routeGeneration);
            foreach (var session in App.WsService.Sessions())
            {
                if (session.CollectorView is { } collector && _wsCaptureProducers.GetValueOrDefault(collector) is { GroupFilterScope: { } filter } producer
                    && !OwnsGroupFilterScope(session, collector, producer, filter))
                    _ = CancelCollectorGroupFilterAsync(session, producer, filter);
            }
            HideWsOverlay();
            SyncPooledWsPresentation();
        }
        App.MainWindowInstance?.NotifyWorkspaceRouteVisibility(this, routeActive);
        return IsWsOverlayPresentationActive;
    }

    private void ApplyWsBounds(JsonElement payload)
    {
        if (!_hostWindowRenderable
            || !IsWsOverlayPresentationActive
            || _wsView?.CoreWebView2 is null)
        {
            HideWsOverlay();
            return;
        }
        if (!payload.TryGetProperty("bounds", out var bounds) || bounds.ValueKind != JsonValueKind.Object)
        {
            HideWsOverlay();
            return;
        }
        if (GetBool(bounds, "hidden"))
        {
            // Do not collapse a live foreground WebView for a single transient
            // hidden sample during a shell redraw. The bounds observer already
            // debounces hidden samples; this native guard is the final safety
            // net for WebView2 layout races.
            if (_wsOverlayGeometryApplied
                && IsWsOverlayPresentationActive)
                return;
            HideWsOverlay();
            return;
        }
        var hostWidth = Math.Max(0d, WebViewHost.ActualWidth);
        var hostHeight = Math.Max(0d, WebViewHost.ActualHeight);
        if (hostWidth < 40 || hostHeight < 40)
        {
            if (_wsOverlayGeometryApplied
                && IsWsOverlayPresentationActive)
                return;
            HideWsOverlay();
            return;
        }
        var viewportWidth = GetDouble(bounds, "viewportWidth");
        var viewportHeight = GetDouble(bounds, "viewportHeight");
        var scaleX = viewportWidth > 0 ? hostWidth / viewportWidth : 1d;
        var scaleY = viewportHeight > 0 ? hostHeight / viewportHeight : 1d;
        if (!double.IsFinite(scaleX) || scaleX is < 0.25d or > 4d) scaleX = 1d;
        if (!double.IsFinite(scaleY) || scaleY is < 0.25d or > 4d) scaleY = 1d;
        var rawLeft = GetDouble(bounds, "x") * scaleX;
        var rawTop = GetDouble(bounds, "y") * scaleY;
        var rawRight = rawLeft + GetDouble(bounds, "width") * scaleX;
        var rawBottom = rawTop + GetDouble(bounds, "height") * scaleY;
        var x = Math.Clamp(rawLeft, 0d, hostWidth);
        var y = Math.Clamp(rawTop, 0d, hostHeight);
        var right = Math.Clamp(rawRight, 0d, hostWidth);
        var bottom = Math.Clamp(rawBottom, 0d, hostHeight);
        if (right - x < 40d || bottom - y < 40d)
        {
            if (_wsOverlayGeometryApplied
                && IsWsOverlayPresentationActive)
                return;
            HideWsOverlay();
            return;
        }
        var rasterScale = Math.Max(0.1d, WebViewHost.XamlRoot?.RasterizationScale ?? 1d);
        x = SnapToRaster(x, rasterScale);
        y = SnapToRaster(y, rasterScale);
        var width = SnapToRaster(right - x, rasterScale);
        var height = SnapToRaster(bottom - y, rasterScale);
        if (_wsOverlayGeometryApplied
            && Math.Abs(x - _lastWsOverlayX) < 2d
            && Math.Abs(y - _lastWsOverlayY) < 2d
            && Math.Abs(width - _lastWsOverlayWidth) < 2d
            && Math.Abs(height - _lastWsOverlayHeight) < 2d)
        {
            // Fractional layout changes do not need another measure, but a
            // matching rectangle must still recover a hidden presentation.
            ShowWsOverlay();
            return;
        }
        _wsOverlayGeometryApplied = true;
        _lastWsOverlayX = x;
        _lastWsOverlayY = y;
        _lastWsOverlayWidth = width;
        _lastWsOverlayHeight = height;
        WsOverlayBorder.Width = width;
        WsOverlayBorder.Height = height;
        Canvas.SetLeft(WsOverlayBorder, x);
        Canvas.SetTop(WsOverlayBorder, y);
        ShowWsOverlay();
    }

    private async Task ResizeWsOverlayFromDomAsync(CancellationToken cancellationToken = default)
    {
        var shell = _webView;
        if (shell?.CoreWebView2 is null || _wsView?.CoreWebView2 is null
            || !_hostWindowRenderable || !IsWorkbenchDocument(shell.CoreWebView2.Source))
            return;
        if (Interlocked.Exchange(ref _wsBoundsRefreshInFlight, 1) != 0)
        {
            _wsBoundsRefreshPending = true;
            return;
        }
        _wsBoundsRefreshPending = false;
        var routeGeneration = Volatile.Read(ref _routeGeneration);
        var wsGeneration = Volatile.Read(ref _wsGeneration);
        var shellGeneration = Volatile.Read(ref _shellDocumentGeneration);
        try
        {
            var json = await shell.CoreWebView2.ExecuteScriptAsync(
                "JSON.stringify(window.__zhikeWsNativeBoundsSnapshot?.() ?? null)")
                .AsTask().WaitAsync(TimeSpan.FromSeconds(3), cancellationToken);
            if (routeGeneration != Volatile.Read(ref _routeGeneration)
                || wsGeneration != Volatile.Read(ref _wsGeneration)
                || shellGeneration != Volatile.Read(ref _shellDocumentGeneration)
                || !ReferenceEquals(shell, _webView)
                || !IsWorkbenchDocument(shell.CoreWebView2?.Source)
                || !_hostWindowRenderable
                || _wsView?.CoreWebView2 is null)
                return;
            var payload = ParseWebViewJsonResult(json);
            if (payload.ValueKind != JsonValueKind.Object) return;
            var accepted = ApplyTrustedWsRouteVisibility(payload);
            if (accepted) ApplyWsBounds(payload);
#if STAGE51_ISOLATED_UI
            RecordIsolatedWsBoundsDecision(payload, accepted);
#endif
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
        catch { }
        finally
        {
            Interlocked.Exchange(ref _wsBoundsRefreshInFlight, 0);
            if (_wsBoundsRefreshPending) RequestWsOverlayResize();
        }
    }

    private static double SnapToRaster(double value, double rasterScale)
        => Math.Round(value * rasterScale) / rasterScale;

    private void PublishWsStatus(JsonElement payload)
    {
        var fields = payload.EnumerateObject().ToDictionary(property => property.Name, property => property.Value.Clone());
        var accountId = StringValue(payload, "accountId");
        fields["collectionCapability"] = CollectionCapabilityFor(accountId);
        fields["authIdentity"] = UnverifiedWsIdentity;
        GetBridge().Publish("ws.status", JsonSerializer.SerializeToElement(fields));
    }

    private void PublishGroupDiscoveryProgress(WsWebViewSession session, WsCaptureProducer producer, JsonElement discovery, JsonElement tick)
    {
        var filter = producer.GroupFilterScope;
        var allowRowStructure = filter is not null && session.CollectorView is { } collector
            && OwnsGroupFilterScope(session, collector, producer, filter);
        if (ProjectGroupDiscovery(discovery, allowRowStructure, allowRowStructure && filter?.VerifyGroupIdentities == true) is not { } groupDiscovery
            || StringValue(groupDiscovery, "scanId") != producer.GroupDiscoveryScanId) return;
        var verifiedOnly = filter?.VerifyGroupIdentities == true || StringValue(groupDiscovery, "coverage") is "verified-visible-sidebar" or "opened-group-only";
        var progress = JsonSerializer.SerializeToElement(new
        {
            accountId = session.AccountId, eventName = "group-discovery-progress", collectorOnly = true, background = true, groupDiscovery,
            liveGroupRows = allowRowStructure && !verifiedOnly && tick.TryGetProperty("groupConversations", out _)
                ? ProjectGroupDiscoveryRows(tick, StringValue(groupDiscovery, "coverage"))
                    .Where(row => StringValue(row, "identityEvidence").Length != 0)
                    .Select(row => new { groupJid = StringValue(row, "groupJid"), displayName = StringValue(row, "displayName") }).ToArray() : null,
            unverifiedGroupNames = verifiedOnly ? [] : ProjectUnverifiedGroupNames(tick),
            unverifiedGroupNamesTruncated = !verifiedOnly && GetBool(tick, "unverifiedGroupNamesTruncated"),
        });
        if (producer.GroupDiscoveryProgress.ValueKind == JsonValueKind.Object && JsonElement.DeepEquals(producer.GroupDiscoveryProgress, progress)) return;
        producer.GroupDiscoveryProgress = progress;
        PublishWsStatus(progress);
    }

    private static string[] ProjectUnverifiedGroupNames(JsonElement snapshot)
    {
        if (!snapshot.TryGetProperty("unverifiedGroupNames", out var candidates) || candidates.ValueKind != JsonValueKind.Array) return [];
        var names = new List<string>();
        foreach (var candidate in candidates.EnumerateArray().Take(30))
        {
            if (candidate.ValueKind != JsonValueKind.String || candidate.GetString()?.Trim() is not { Length: > 0 } name) continue;
            if (name.Length > 100) name = name[..(char.IsHighSurrogate(name[99]) ? 99 : 100)].TrimEnd();
            if (name.EnumerateRunes().Any(rune => rune.Value == 0xfffd || Rune.GetUnicodeCategory(rune) is UnicodeCategory.Control
                or UnicodeCategory.Format or UnicodeCategory.LineSeparator or UnicodeCategory.ParagraphSeparator
                or UnicodeCategory.PrivateUse or UnicodeCategory.OtherNotAssigned)) continue;
            if (name.Contains("://", StringComparison.Ordinal) || name.Contains("chat.whatsapp.com", StringComparison.OrdinalIgnoreCase)
                || System.Text.RegularExpressions.Regex.IsMatch(name, @"@(?:g\.us|c\.us|s\.whatsapp\.net|lid)\b|\A\+?[0-9 ().-]{8,}\z", System.Text.RegularExpressions.RegexOptions.IgnoreCase)) continue;
            if (!names.Contains(name, StringComparer.Ordinal)) names.Add(name);
        }
        return names.ToArray();
    }

    private static JsonElement? ProjectGroupDiscovery(JsonElement discovery, bool allowRowStructure = false, bool allowManualVerification = false)
    {
        if (discovery.ValueKind != JsonValueKind.Object) return null;
        string Field(string name) => discovery.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String
            ? value.GetString() ?? string.Empty : string.Empty;
        int Count(string name) => discovery.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.Number
            && value.TryGetInt32(out var count) ? Math.Clamp(count, 0, 50_000) : 0;
        var scanId = Field("scanId");
        var state = Field("state");
        var coverage = Field("coverage");
        if (!IsGroupDiscoveryScanId(scanId) || state is not ("scanning" or "awaiting-commit" or "complete")
            || coverage is not ("scan-started" or "scan-in-progress" or "page-list-scanned" or "page-list-limit"
                or "page-list-interrupted" or "rendered-list-only" or "monitor-visit-in-progress" or "opened-group-only" or "verified-visible-sidebar")) return null;
        var verifiedGroupCount = Count("verifiedGroupCount");
        if (coverage == "verified-visible-sidebar" && (state == "scanning" || verifiedGroupCount is < 1 or > 200)) return null;
        var observedRows = Count("observedRows");
        var listRoot = Field("listRoot");
        var zeroReason = Field("zeroReason");
        var openedPane = Field("openedPane");
        var rowIdentityIssue = Field("rowIdentityIssue");
        var adapter = discovery.TryGetProperty("adapter", out var profile) ? ProjectGroupAdapter(profile, coverage, listRoot) : null;
        var projected = JsonSerializer.SerializeToElement(new
        {
            scanId, state, coverage, verifiedGroupCount, adapter,
            hasUnidentifiedGroups = GetBool(discovery, "hasUnidentifiedGroups"),
            listReady = GetBool(discovery, "listReady"),
            observedRows,
            unidentifiedGroupRows = Math.Min(Count("unidentifiedGroupRows"), observedRows),
            rowIdentityIssue = rowIdentityIssue is "conflicting" or "unusable-field" or "missing-field" ? rowIdentityIssue : string.Empty,
            listRoot = listRoot is "none" or "pane-side" or "semantic" ? listRoot : string.Empty,
            zeroReason = verifiedGroupCount == 0 && zeroReason is ("list-unavailable" or "no-rendered-rows" or "group-id-unverified" or "no-group-evidence")
                ? zeroReason : string.Empty,
            openedPane = openedPane is "not-checked" or "no-visible-pane" or "missing-header" or "missing-binding" or "conflicting-binding" or "verified"
                ? openedPane : string.Empty,
        });
        var id = adapter is { } projectedAdapter ? StringValue(projectedAdapter, "id") : string.Empty;
        var rowStructure = allowRowStructure && !allowManualVerification && coverage is ("scan-started" or "scan-in-progress" or "page-list-scanned" or "page-list-limit")
            && id is ("web-dom-controls" or "web-dom-group-search") && discovery.TryGetProperty("rowStructure", out var rawSample)
            ? ProjectGroupRowStructure(rawSample) : null;
        var verification = allowManualVerification && coverage == "page-list-limit" && state is ("awaiting-commit" or "complete") && id == "web-dom-opened-group"
            && discovery.TryGetProperty("verification", out var rawVerification) ? ProjectManualGroupVerification(rawVerification) : null;
        if (rowStructure is null && verification is null) return projected;
        var fields = projected.EnumerateObject().ToDictionary(property => property.Name, property => property.Value);
        if (rowStructure is { } sample) fields["rowStructure"] = sample;
        if (verification is { } stats) fields["verification"] = stats;
        return JsonSerializer.SerializeToElement(fields);
    }

    private static JsonElement? ProjectGroupRowStructure(JsonElement sample)
    {
        if (sample.ValueKind != JsonValueKind.Object) return null;
        bool TryCount(string name, out int count)
        {
            count = 0;
            return sample.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out count) && count >= 0;
        }
        if (!TryCount("sampledRows", out var sampledRows) || sampledRows is < 1 or > 6
            || !TryCount("neutralPeerRows", out var neutralPeerRows) || neutralPeerRows > sampledRows
            || !TryCount("nestedPeerRows", out var nestedPeerRows) || nestedPeerRows > sampledRows
            || !TryCount("conflictingPeerRows", out var conflictingPeerRows) || conflictingPeerRows > sampledRows
            || !sample.TryGetProperty("truncated", out var truncated) || truncated.ValueKind is not (JsonValueKind.True or JsonValueKind.False)) return null;
        var outcome = neutralPeerRows > 0 ? "neutral-peer" : conflictingPeerRows > 0 ? "conflict" : nestedPeerRows > 0 ? "nested-peer-only" : "no-peer-observed";
        return JsonSerializer.SerializeToElement(new { sampledRows, truncated = truncated.GetBoolean(), neutralPeerRows, nestedPeerRows, conflictingPeerRows, outcome });
    }

    private static JsonElement? ProjectManualGroupVerification(JsonElement verification)
    {
        if (verification.ValueKind != JsonValueKind.Object) return null;
        int Count(string name) => verification.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.Number
            && value.TryGetInt32(out var count) && count is >= 0 and <= 24 ? count : -1;
        var visitedRows = Count("visitedRows");
        var unconfirmedTypeRows = Count("unconfirmedTypeRows");
        var unverifiedPaneRows = Count("unverifiedPaneRows");
        if (visitedRows < 0 || unconfirmedTypeRows < 0 || unverifiedPaneRows < 0 || unverifiedPaneRows > visitedRows
            || !verification.TryGetProperty("limited", out var limited) || limited.ValueKind is not (JsonValueKind.True or JsonValueKind.False)) return null;
        if (verification.TryGetProperty("reasons", out var reasons) && reasons.ValueKind == JsonValueKind.Object)
        {
            var allowed = new Dictionary<string, int>();
            foreach (var name in new[] { "actionUnconfirmed", "paneUnconfirmed", "identityMissing", "identityConflict", "evidenceUnstable" })
            {
                if (!reasons.TryGetProperty(name, out var value) || value.ValueKind != JsonValueKind.Number
                    || !value.TryGetInt32(out var n) || n < 0 || n > unverifiedPaneRows) break;
                allowed.Add(name, n);
            }
            if (allowed.Count == 5 && allowed.Values.Sum() == unverifiedPaneRows)
                return JsonSerializer.SerializeToElement(new { visitedRows, unconfirmedTypeRows, unverifiedPaneRows, limited = limited.GetBoolean(), reasons = allowed });
        }
        return JsonSerializer.SerializeToElement(new { visitedRows, unconfirmedTypeRows, unverifiedPaneRows, limited = limited.GetBoolean() });
    }

    private static bool IsGroupDiscoveryScanId(string scanId)
        => System.Text.RegularExpressions.Regex.IsMatch(scanId, @"\Aws-scan-[0-9]{1,16}-[0-9]{1,16}\z");

    private static string GroupAdapterForCoverage(string id, string coverage)
    {
        var listScan = coverage is "scan-started" or "scan-in-progress" or "page-list-scanned" or "page-list-limit" or "page-list-interrupted";
        return id switch
        {
            "web-dom-controls" or "web-dom-group-search" when listScan => id,
            "web-dom-visible-list" when listScan || coverage is "rendered-list-only" or "verified-visible-sidebar" or "monitor-visit-in-progress" => id,
            "web-dom-opened-group" when listScan || coverage is "opened-group-only" or "rendered-list-only" => id,
            "web-dom-incremental-list" when coverage == "rendered-list-only" => id,
            _ => string.Empty,
        };
    }

    private static string ProjectGroupIdentityEvidence(string id, string value)
        => (id, value) switch
        {
            ("web-dom-opened-group", "opened-pane-jid" or "selected-row-pane" or OpenedMessageQuorumEvidence or OpenedTitledMessageQuorumEvidence or OpenedOwnedHeaderEvidence or OpenedTitledOwnedHeaderEvidence) => value,
            ("web-dom-controls" or "web-dom-group-search" or "web-dom-visible-list" or "web-dom-incremental-list", "owned-row-jid" or "owned-row-envelope") => value,
            ("web-dom-controls" or "web-dom-group-search" or "web-dom-visible-list", "scoped-preview-envelope") => value,
            _ => string.Empty,
        };

    private static bool HasGroupAdapterFields(JsonElement value)
        => value.TryGetProperty("adapterId", out _) || value.TryGetProperty("adapterVersion", out _) || value.TryGetProperty("identityEvidence", out _);

    private static JsonElement? ProjectGroupAdapter(JsonElement profile, string coverage, string listRoot)
    {
        if (profile.ValueKind != JsonValueKind.Object) return null;
        var id = GroupAdapterForCoverage(StringValue(profile, "id"), coverage);
        if (id.Length == 0) return null;
        var locale = StringValue(profile, "locale");
        return JsonSerializer.SerializeToElement(new
        {
            id, version = GroupAdapterVersion,
            locale = locale is "en" or "zh-hans" or "zh-hant" or "zh" or "es" or "pt" or "fr" or "de" or "other" ? locale : "unknown",
            edition = StringValue(profile, "edition") == "business-observed" ? "business-observed" : "unknown",
            layout = listRoot is "pane-side" or "semantic" ? listRoot : "none",
            evidence = id is "web-dom-controls" or "web-dom-group-search" ? "dom-accessibility" : "dom-owned-jid",
            confidence = id is "web-dom-controls" or "web-dom-group-search" ? "scope-verified" : "bounded-observation",
        });
    }

    private const string OpenedMessageQuorumEvidence = "opened-pane-message-quorum";
    private const string OpenedTitledMessageQuorumEvidence = "opened-pane-message-quorum-titled";
    private const string OpenedOwnedHeaderEvidence = "opened-pane-owned-header";
    private const string OpenedTitledOwnedHeaderEvidence = "opened-pane-owned-header-titled";

    private static JsonElement[] ProjectGroupDiscoveryRows(JsonElement result, string coverage, bool allowBoundOpenedEvidence = false)
    {
        if (!result.TryGetProperty("groupConversations", out var rows) || rows.ValueKind != JsonValueKind.Array) return [];
        var groups = new List<JsonElement>();
        var ids = new HashSet<string>(StringComparer.Ordinal);
        foreach (var row in rows.EnumerateArray().Take(5000))
        {
            if (row.ValueKind != JsonValueKind.Object || StringValue(row, "conversationType") != "group" || !GetBool(row, "isGroup")) continue;
            var groupJid = StringValue(row, "groupJid");
            if (!System.Text.RegularExpressions.Regex.IsMatch(groupJid, @"\A[a-z0-9._-]{1,195}@g\.us\z") || !ids.Add(groupJid)) continue;
            var name = StringValue(row, "displayName");
            var displayName = name.Length is < 1 or > 100 || name.EnumerateRunes().Any(rune => Rune.GetUnicodeCategory(rune) is
                UnicodeCategory.Control or UnicodeCategory.Format or UnicodeCategory.LineSeparator or UnicodeCategory.ParagraphSeparator)
                ? groupJid : name;
            var requestedAdapter = StringValue(row, "adapterId");
            var requestedEvidence = StringValue(row, "identityEvidence");
            var isBoundOpenedEvidence = requestedEvidence is OpenedMessageQuorumEvidence or OpenedTitledMessageQuorumEvidence or OpenedOwnedHeaderEvidence or OpenedTitledOwnedHeaderEvidence;
            if (allowBoundOpenedEvidence && coverage == "page-list-limit" && !isBoundOpenedEvidence) continue;
            if (isBoundOpenedEvidence && (!allowBoundOpenedEvidence || coverage is not ("opened-group-only" or "page-list-limit")
                || !IsBoundOpenedGroupRow(row, "groupJid", manual: coverage == "page-list-limit"))) continue;
            var id = GroupAdapterForCoverage(requestedAdapter, coverage);
            var identityEvidence = ProjectGroupIdentityEvidence(id, requestedEvidence);
            if (identityEvidence.Length == 0 && HasGroupAdapterFields(row)) continue;
            groups.Add(JsonSerializer.SerializeToElement(new
            {
                groupJid, conversationKey = groupJid, externalId = groupJid, groupName = displayName, displayName,
                conversationType = "group", isGroup = true, adapterId = identityEvidence.Length > 0 ? id : string.Empty,
                adapterVersion = identityEvidence.Length > 0 ? GroupAdapterVersion : 0, identityEvidence,
            }));
        }
        return groups.ToArray();
    }

    private static JsonElement? ProjectVisibleSidebarDiscovery(JsonElement result)
    {
        const string coverage = "verified-visible-sidebar";
        var filterDiagnostic = StringValue(result, "filterDiagnostic");
        if (!GetBool(result, "supported") || filterDiagnostic is not ("filter-bar-unverified" or "group-control-unavailable")
            || !result.TryGetProperty("groupDiscovery", out var discovery) || ProjectGroupDiscovery(discovery) is not { } groupDiscovery
            || StringValue(groupDiscovery, "coverage") != coverage || StringValue(groupDiscovery, "state") != "awaiting-commit"
            || !result.TryGetProperty("groupConversations", out var rows) || rows.ValueKind != JsonValueKind.Array
            || rows.GetArrayLength() != GetInt(groupDiscovery, "verifiedGroupCount")) return null;
        var groupConversations = ProjectGroupDiscoveryRows(result, coverage);
        if (groupConversations.Length != rows.GetArrayLength()) return null;
        return JsonSerializer.SerializeToElement(new { supported = true, scanned = false, scanning = false, coverage, filterDiagnostic, groupDiscovery, groupConversations });
    }

    private static JsonElement? ProjectOpenedGroupDiscovery(JsonElement result)
    {
        const string coverage = "opened-group-only";
        var filterDiagnostic = StringValue(result, "filterDiagnostic");
        if (!GetBool(result, "supported")
            || !result.TryGetProperty("groupDiscovery", out var discovery) || ProjectGroupDiscovery(discovery) is not { } groupDiscovery
            || StringValue(groupDiscovery, "coverage") != coverage || StringValue(groupDiscovery, "state") != "awaiting-commit"
            || StringValue(groupDiscovery, "openedPane") != "verified" || GetInt(groupDiscovery, "verifiedGroupCount") != 1
            || !result.TryGetProperty("groupConversations", out var rows) || rows.ValueKind != JsonValueKind.Array || rows.GetArrayLength() != 1
            || !IsOpenedGroupJidOnlyRow(rows[0], "groupJid")) return null;
        var usesMessageQuorum = StringValue(rows[0], "identityEvidence") == OpenedMessageQuorumEvidence;
        if (usesMessageQuorum ? filterDiagnostic.Length != 0
            : filterDiagnostic is not ("list-unavailable" or "sidebar-unavailable" or "filter-bar-unverified" or "group-control-unavailable")) return null;
        var groupConversations = ProjectGroupDiscoveryRows(result, coverage, allowBoundOpenedEvidence: usesMessageQuorum);
        if (groupConversations.Length != 1) return null;
        return JsonSerializer.SerializeToElement(new { supported = true, scanned = false, scanning = false, coverage, filterDiagnostic, groupDiscovery, groupConversations });
    }

    private static bool IsOpenedGroupJidOnlyRow(JsonElement row, string jidField)
    {
        if (row.ValueKind != JsonValueKind.Object) return false;
        var jid = StringValue(row, jidField);
        var evidence = StringValue(row, "identityEvidence");
        if (evidence == OpenedMessageQuorumEvidence) return IsBoundOpenedGroupRow(row, jidField, manual: false);
        return System.Text.RegularExpressions.Regex.IsMatch(jid, @"\A[a-z0-9._-]{1,195}@g\.us\z")
            && StringValue(row, "conversationKey") == jid && StringValue(row, "displayName") == jid
            && StringValue(row, "conversationType") == "group" && GetBool(row, "isGroup")
            && StringValue(row, "adapterId") == "web-dom-opened-group" && evidence == "opened-pane-jid";
    }

    private static bool IsBoundOpenedGroupRow(JsonElement row, string jidField, bool manual)
    {
        if (row.ValueKind != JsonValueKind.Object || !row.TryGetProperty(jidField, out var id) || id.ValueKind != JsonValueKind.String
            || !row.TryGetProperty("displayName", out var name) || name.ValueKind != JsonValueKind.String) return false;
        var jid = id.GetString() ?? string.Empty;
        if (!System.Text.RegularExpressions.Regex.IsMatch(jid, @"\A[0-9]{5,20}(?:-[0-9]{1,20})?@g\.us\z")
            || StringValue(row, "conversationKey") != jid || StringValue(row, "conversationType") != "group"
            || !GetBool(row, "isGroup") || StringValue(row, "adapterId") != "web-dom-opened-group") return false;
        var evidence = StringValue(row, "identityEvidence");
        var displayName = name.GetString() ?? string.Empty;
        var titleMatches = !row.TryGetProperty("title", out var title) || (title.ValueKind == JsonValueKind.String && title.GetString() == displayName);
        return evidence switch
        {
            OpenedMessageQuorumEvidence => displayName == jid,
            OpenedOwnedHeaderEvidence => manual && displayName == jid && titleMatches,
            OpenedTitledMessageQuorumEvidence or OpenedTitledOwnedHeaderEvidence => manual && IsSafeOpenedGroupTitle(displayName) && titleMatches,
            _ => false,
        };
    }

    private static bool IsSafeOpenedGroupTitle(string value)
        => value.Length is > 0 and <= 100 && value == value.Trim()
            && !value.EnumerateRunes().Any(rune => rune.Value == 0xfffd || Rune.GetUnicodeCategory(rune) is UnicodeCategory.Control
                or UnicodeCategory.Format or UnicodeCategory.LineSeparator or UnicodeCategory.ParagraphSeparator or UnicodeCategory.PrivateUse
                or UnicodeCategory.OtherNotAssigned)
            && !value.Contains("://", StringComparison.Ordinal) && !value.Contains("chat.whatsapp.com", StringComparison.OrdinalIgnoreCase)
            && !value.Equals("WhatsApp", StringComparison.OrdinalIgnoreCase)
            && !System.Text.RegularExpressions.Regex.IsMatch(value, @"@(?:g\.us|c\.us|s\.whatsapp\.net|lid)\b|\A\+?[0-9 ().-]{7,}\z",
                System.Text.RegularExpressions.RegexOptions.IgnoreCase);

    private async Task<BridgeResponse> ProbeExistingCollectorStatusAsync(string requestId, string accountId, CancellationToken cancellationToken)
    {
        App.WsService.TryGetSession(accountId, out var session);
        if (session is not { Purpose: WsAccountPurpose.GroupMonitor, CollectorView: { } collector }
            || !IsAllowedWsPopupNavigation(collector.CoreWebView2?.Source))
            return await WsStatusResponseAsync(requestId, accountId, cancellationToken);

        var state = await ProbeWsGroupCollectorReadinessAsync(session, collector, cancellationToken);
        if (state == "context-changed")
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_CONTEXT_CHANGED", "采集页面已切换，请重新检测。");
        var (status, detail) = state switch
        {
            "available" => ("已连接", "当前采集页面可用，登录身份仍待独立验证。"),
            "offline" => ("未连接", "采集页面提示断线或正在重连，请恢复网络后重试。"),
            "login" => ("等待登录", "请在采集登录页面完成扫码。"),
            "relink-blocked" => ("已暂停", WsDedicatedRelinkGuard.Reason),
            "loading" => ("待检测", "采集页面尚未呈现可用的聊天列表或可核实的当前群组。"),
            _ => ("连接失败", "无法检测当前采集页面，请重试。"),
        };
        return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, JsonSerializer.SerializeToElement(new
        {
            accountId, session.CollectorState, status, detail,
            connectionObserved = state is "available" or "offline" or "login" or "loading", connectionVerified = state == "available",
        }));
    }

    private async Task<string> ProbeWsGroupCollectorReadinessAsync(WsWebViewSession session, WebView2 collector, CancellationToken cancellationToken)
    {
        if (!App.WsSessions.IsCurrent(session.AccountId, session.Generation, collector)
            || collector.CoreWebView2 is not { } core || !IsAllowedWsPopupNavigation(core.Source)) return "context-changed";
        var epoch = _wsCollectorEpoch.GetValueOrDefault(collector);
        var source = core.Source;
        string state;
        try
        {
            cancellationToken.ThrowIfCancellationRequested();
            var json = await core.ExecuteScriptAsync(BuildWsCollectorConnectionProbeScript()).AsTask().WaitAsync(TimeSpan.FromSeconds(3), cancellationToken);
            state = JsonSerializer.Deserialize<string>(json) ?? "unobserved";
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
        catch { state = "unobserved"; }
        cancellationToken.ThrowIfCancellationRequested();
        bool Current() => App.WsSessions.IsCurrent(session.AccountId, session.Generation, collector)
            && epoch == _wsCollectorEpoch.GetValueOrDefault(collector) && source == collector.CoreWebView2?.Source;
#if S5_QA_ISOLATED
        if (Current() && _dedicatedRelink.Confirmed(session.AccountId)) return "relink-blocked";
        if (Current() && S5QaRuntime.LiveWhatsAppAllowed && state == "login")
        {
            // The broad readiness probe can also see a QR in a chat or dialog.
            // Only a rendered platform login surface can retire an already used slot.
            var qr = await core.ExecuteScriptAsync(BuildDedicatedRelinkQrProbeScript()).AsTask().WaitAsync(TimeSpan.FromSeconds(3), cancellationToken);
            if (qr == "true" && Current() && !await CheckDedicatedSlotAsync(session.AccountId, true, false, Current, cancellationToken))
                return Current() ? "relink-blocked" : "context-changed";
        }
#endif
        return Current() ? state : "context-changed";
    }

#if S5_QA_ISOLATED
    private Task<bool> CheckDedicatedSlotAsync(string accountId, bool qr, bool start, Func<bool> current, CancellationToken cancellationToken)
        => _dedicatedRelink.CheckAsync(accountId, qr, start,
            token => (_api ?? throw new InvalidOperationException("暂时无法核对专用账号的既有记录。")).DedicatedSlotHasOlderUseAsync(accountId, token),
            current, cancellationToken);
#endif

    internal static string BuildDedicatedRelinkQrProbeScript() => """
        (() => {
          if (location.origin !== 'https://web.whatsapp.com' || !navigator.onLine || document.visibilityState !== 'visible') return false;
          const visible = node => node.getClientRects().length && !node.closest('[hidden], [inert], [aria-hidden="true"]')
            && (node.checkVisibility ? node.checkVisibility({checkOpacity:true, checkVisibilityCSS:true}) : getComputedStyle(node).visibility === 'visible');
          const presented = selector => [...document.querySelectorAll(selector)].some(visible);
          if (presented('#main, #pane-side, [data-testid="chat-list"], [data-testid="chatlist"], [aria-label="Chat list" i], [aria-label="聊天列表"], [role="grid"], [role="dialog"], [role="alertdialog"], [aria-modal="true"]')) return false;
          return [...document.querySelectorAll('[data-testid="qrcode"]:is(canvas,img,svg), [data-testid="qrcode"] :is(canvas,img,svg), [data-ref] canvas')]
            .some(node => visible(node) && !node.closest('[role="row"], [role="listitem"], [data-testid="msg-container"], aside, nav')
              && node.closest('[data-testid="qrcode"], [data-ref]'));
        })()
        """;

    internal static string BuildWsCollectorConnectionProbeScript() => """
        (() => {
          if (navigator.onLine !== true) return 'offline';
          if (document.visibilityState === 'hidden') return 'loading';
          const visible = node => {
            if (!node?.getClientRects().length || node.closest('[hidden], [aria-hidden="true"]')) return false;
            const style = getComputedStyle(node);
            return style.visibility === 'visible' && style.opacity !== '0';
          };
          const anyVisible = selector => [...document.querySelectorAll(selector)].some(visible);
          const connectionBanner = /(?:computer|phone) not connected|no internet connection|you(?:'re| are) offline|check your internet connection|connecting to whatsapp|trying to (?:re)?connect|reconnecting|电脑未连接|手机未连接|网络连接已断开|没有网络连接|检查您的网络连接|正在重连|正在重新连接/i;
          const alerts = document.querySelectorAll('[role="alert"], [role="status"], [aria-live="assertive"], [data-testid*="connection" i]');
          if (anyVisible('[data-testid="alert-computer"], [data-testid="alert-phone"], [data-testid="alert-offline"], [data-testid="connection-lost"]')) return 'offline';
          if ([...alerts].some(node => visible(node) && connectionBanner.test((node.innerText || '').slice(0, 300)))) return 'offline';
          if (anyVisible('[data-testid="qrcode"], canvas[aria-label*="QR" i], [data-ref] canvas')) return 'login';
          const lists = document.querySelectorAll('#pane-side, [data-testid="chat-list"], [data-testid="chatlist"], [aria-label="Chat list" i], [aria-label="聊天列表"], [aria-label="聊天清單"]');
          if ([...lists].some(list => visible(list) && !list.closest('#main, [role="dialog"]'))) return 'available';
          // A narrow layout can hide the list while a manually opened group
          // remains visible. Check only the current pane's rendered header and owners.
          const excludedPane = '[role="dialog"], [role="menu"], [data-testid*="quoted" i], [data-testid*="reply-preview" i], [data-testid*="link-preview" i], [data-testid*="action" i], [data-testid*="participant" i], [data-testid*="member" i], .message-in, .message-out, [data-testid="msg-container"], [data-testid="message-container"]';
          const panes = [...document.querySelectorAll('#main')].filter(node => visible(node) && !node.closest(excludedPane));
          if (panes.length !== 1) return 'loading';
          const main = panes[0];
          const headers = [...main.querySelectorAll('header, [data-testid*="conversation-header" i], [data-testid*="chat-header" i], [data-testid="conversation-info-header" i]')]
            .filter(node => visible(node) && !node.closest(excludedPane));
          const primaryHeaders = headers.filter(node => !headers.some(parent => parent !== node && parent.contains(node)));
          if (primaryHeaders.length !== 1) return 'loading';
          const owners = [...main.querySelectorAll('[data-testid="conversation-panel-wrapper"], [data-testid="conversation-panel-body"], [data-testid="conversation-panel-messages"]')]
            .filter(node => visible(node) && !node.closest(excludedPane));
          const ids = new Set();
          for (const node of [main, ...headers, ...owners]) {
            const valueOf = attribute => (node.getAttribute(attribute) || '').trim().toLowerCase();
            if (['data-chat-type', 'data-conversation-type', 'data-thread-type'].some(attribute =>
                /^(?:direct|private|individual|contact|user|one-to-one|1:1)$/.test(valueOf(attribute))) || valueOf('data-is-group') === 'false') return 'loading';
            for (const attribute of ['data-chat-id', 'data-jid', 'data-group-id', 'data-id', 'data-contact-id']) {
              const value = valueOf(attribute);
              if (/@(?:c\.us|s\.whatsapp\.net|lid)$/.test(value) || (attribute === 'data-contact-id' && /^\d{5,25}$/.test(value))) return 'loading';
              if (attribute !== 'data-contact-id' && /^[a-z0-9._-]{1,195}@g\.us$/.test(value)) ids.add(value);
              else if (attribute === 'data-group-id' && /^(?:\d{5,195}|\d{5,20}-\d{1,20})$/.test(value)) ids.add(`${value}@g.us`);
            }
          }
          return ids.size === 1 ? 'available' : 'loading';
        })()
        """;

    private async Task<BridgeResponse> WsStatusResponseAsync(string requestId, string accountId, CancellationToken cancellationToken = default)
    {
        App.WsService.TryGetSession(accountId, out var session);
#if STAGE51_ISOLATED_UI
        cancellationToken.ThrowIfCancellationRequested();
        // The build hosts an unauthenticated about:blank preview. Status must
        // neither inspect a WhatsApp login DOM nor write a connection state.
        var isolatedPreview = session is not null
            && App.WsSessions.IsCurrent(accountId, session.Generation, session.View)
            && session.View.CoreWebView2 is not null;
        Stage51Isolation.Record("ws-isolated-status", new { generation = session?.Generation ?? 0, isolatedPreview });
        return await Task.FromResult(BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, JsonSerializer.SerializeToElement(new
        {
            accountId,
            status = "未连接",
            detail = isolatedPreview ? "隔离验收会话容器已打开，未连接 WhatsApp。" : "隔离验收会话容器尚未打开。",
            isolatedPreview,
            collectionCapability = CollectionCapabilityFor(accountId),
        })));
#else
        if (session?.Purpose == WsAccountPurpose.GroupMonitor || _wsAccountPurposes.GetValueOrDefault(accountId) == WsAccountPurpose.GroupMonitor)
        {
            var collectorState = session?.CollectorState ?? "not-started";
            return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, JsonSerializer.SerializeToElement(new
            {
                accountId, collectorState, status = collectorState == "running" ? "待检测" : "未连接",
                connectionObserved = false, connectionVerified = false,
                collectionCapability = CollectionCapabilityFor(accountId),
            }));
        }
        var status = await ProbeWsLoginStateAsync(accountId, session?.View, session?.Generation ?? 0, cancellationToken);
        return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, JsonSerializer.SerializeToElement(new { accountId, status.status, detail = status.detail, collectionCapability = CollectionCapabilityFor(accountId), visibleIncrementalCapture = VisibleIncrementalStatusFor(accountId) }));
#endif
    }

    private async Task<(string status, string detail)> ProbeWsLoginStateAsync(
        string accountId,
        WebView2? view,
        long generation,
        CancellationToken cancellationToken = default,
        bool publishStatus = true)
    {
        if (view?.CoreWebView2 is null) return ("未连接", "WS 页面尚未打开。");
        try
        {
            cancellationToken.ThrowIfCancellationRequested();
            var json = await view.CoreWebView2.ExecuteScriptAsync("(() => { const body=document.body; const text=(body?.innerText||'').slice(0,6000); const login=!!document.querySelector('[data-testid=\\\"qrcode\\\"], canvas[aria-label*=\\\"QR\\\" i], [data-ref]'); const chat=!!document.querySelector('#pane-side') || (!!document.querySelector('[data-testid=\\\"chat-list\\\"], [aria-label=\\\"Chat list\\\"], [aria-label=\\\"聊天列表\\\"], [role=\\\"grid\\\"]') && !!document.querySelector('[data-testid=\\\"search-input\\\"], [contenteditable=\\\"true\\\"], [role=\\\"textbox\\\"]')); const problem=/此页面存在问题|page has a problem|update your browser|更新浏览器/i.test(text); return JSON.stringify({login,chat,problem,text:text.slice(0,2000)}); })()").AsTask().WaitAsync(TimeSpan.FromSeconds(3), cancellationToken).ConfigureAwait(false);
            cancellationToken.ThrowIfCancellationRequested();
            var probeText = JsonSerializer.Deserialize<string>(json) ?? "{}";
            using var probe = JsonDocument.Parse(probeText);
            var root = probe.RootElement;
            var login = root.TryGetProperty("login", out var loginValue) && loginValue.ValueKind == JsonValueKind.True;
            var chat = root.TryGetProperty("chat", out var chatValue) && chatValue.ValueKind == JsonValueKind.True;
            var problem = root.TryGetProperty("problem", out var problemValue) && problemValue.ValueKind == JsonValueKind.True;
            var text = root.TryGetProperty("text", out var textValue) ? textValue.ToString() : string.Empty;
            var status = problem ? "连接失败" : chat ? "已连接" : login || text.Contains("Scan to log in", StringComparison.OrdinalIgnoreCase) || text.Contains("扫码", StringComparison.OrdinalIgnoreCase) ? "等待登录" : "连接中";
            var detail = status == "已连接" ? "已检测到 WS 主界面。" : status == "连接失败" ? "WS 页面提示浏览器或页面异常，请刷新后重试。" : "请在 WS 页面自行扫码或登录。";
            var isCurrent = App.WsSessions.IsCurrent(accountId, generation, view);
            if (publishStatus && isCurrent)
            {
                await SetWsStatusAsync(accountId, status, cancellationToken);
                PublishWsStatus(JsonSerializer.SerializeToElement(new { accountId, status, detail }));
            }
            return (status, detail);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch
        {
            return ("连接失败", "WS 页面状态检测失败，请重试。");
        }
    }

    private async Task SetWsStatusAsync(string accountId, string status, CancellationToken cancellationToken = default)
    {
        cancellationToken.ThrowIfCancellationRequested();
        var sequence = _wsStatusSequence.AddOrUpdate(accountId, 1, static (_, current) => current + 1);
        await _wsStatusGate.WaitAsync(cancellationToken);
        try
        {
            // Older async probes must not overwrite a newer connection state.
            if (!_wsStatusSequence.TryGetValue(accountId, out var currentSequence) || currentSequence != sequence) return;
            var rows = await _wsAccountStore.LoadAsync(cancellationToken);
            var existing = rows.FirstOrDefault(item => string.Equals(item.Id, accountId, StringComparison.OrdinalIgnoreCase));
            if (existing is null) return;
            var statusChanged = !string.Equals(existing.Status, status, StringComparison.OrdinalIgnoreCase)
                || !string.Equals(existing.LastKnownStatus, status, StringComparison.OrdinalIgnoreCase);
            // Always advance the process runtime state, even when the value
            // persisted on disk is unchanged. A background lease temporarily
            // marks an account as Collecting; without this transition a
            // repeated "等待登录" probe would leave the scheduler believing
            // the account was still collecting forever.
            App.WsRuntime.RegisterAccount(accountId, existing.DisplayName, WsRuntimeCoordinator.FromDisplayStatus(status));
            App.WsRuntime.UpdateConnectionState(accountId, WsRuntimeCoordinator.FromDisplayStatus(status));
            if (!statusChanged) return;
            await _wsAccountStore.UpdateAsync(current => current.Select(item => item.Id.Equals(accountId, StringComparison.OrdinalIgnoreCase) ? item with { Status = status, LastKnownStatus = status == "未连接" ? item.LastKnownStatus : status, LastSeen = status == "已连接" ? DateTimeOffset.UtcNow : item.LastSeen } : item), cancellationToken);
            if (_api is not null && _wsStatusSequence.TryGetValue(accountId, out currentSequence) && currentSequence == sequence)
            {
                try { await _api.UpdateWsAccountStatusAsync(accountId, status, cancellationToken); } catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; } catch { }
            }
        }
        finally { _wsStatusGate.Release(); }
    }

#if S5_QA_ISOLATED
    private async Task<BridgeResponse> IdentifyVisibleDirectAsync(string requestId, string accountId, CancellationToken cancellationToken)
    {
        BridgeResponse ContextChanged() => BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion,
            "WS_CONTEXT_CHANGED", "普通 WS 前台账号或页面已改变，请在当前私聊中重试。");
        if (!App.WsService.TryGetSession(accountId, out var session) || session is null || session.Purpose != WsAccountPurpose.Ordinary
            || session.View.CoreWebView2 is not { } core || !_wsNavigation.TryGetValue(session.View, out var navigation)
            || navigation.ReadyNavigationId == 0) return ContextChanged();
        var document = navigation.ReadyNavigationId;
        var shell = Volatile.Read(ref _shellDocumentGeneration);
        var route = Volatile.Read(ref _routeGeneration);
        var viewGeneration = Volatile.Read(ref _wsGeneration);
        bool Current() => S5QaRuntime.CustomerWorkspaceEnabled && S5QaRuntime.LiveWhatsAppAllowed && IsWsChatPresented
            && shell == Volatile.Read(ref _shellDocumentGeneration) && route == Volatile.Read(ref _routeGeneration)
            && viewGeneration == Volatile.Read(ref _wsGeneration) && navigation.ReadyNavigationId == document
            && IsWorkbenchDocument(_webView?.CoreWebView2?.Source) && IsAllowedWsPopupNavigation(core.Source)
            && Uri.TryCreate(core.Source, UriKind.Absolute, out var uri) && uri.IsDefaultPort && uri.UserInfo.Length == 0
            && _wsPresentationAccountId == accountId && ReferenceEquals(_wsView, session.View)
            && App.WsSessions.IsCurrent(accountId, session.Generation, session.View);
        if (!Current()) return ContextChanged();
        if (await ConfirmWsAccountPurposeAsync(accountId, cancellationToken) != WsAccountPurpose.Ordinary || !Current())
            return ContextChanged();
        cancellationToken.ThrowIfCancellationRequested();
        var raw = await core.ExecuteScriptAsync($"({BuildWsVisibleCaptureScript(accountId)})('', false, true)");
        cancellationToken.ThrowIfCancellationRequested();
        if (!Current()) return ContextChanged();
        var result = ParseWebViewJsonResult(raw);
        if (result.ValueKind != JsonValueKind.Object || !GetBool(result, "supported") || StringValue(result, "accountId") != accountId
            || !IsVisibleDirectJid(RawStringValue(result, "conversationKey")))
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_DIRECT_CHAT_REQUIRED", "当前前台私聊没有可确认的唯一会话标识。");
        var conversationKey = RawStringValue(result, "conversationKey");
        return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, JsonSerializer.SerializeToElement(new { supported = true, accountId, conversationKey }));
    }
#endif

    private async Task<BridgeResponse> ExecuteWsCaptureAsync(string requestId, string accountId, string kind,
        CancellationToken cancellationToken = default, string expectedConversationKey = "")
    {
#if S5_QA_ISOLATED
        if (kind == "messages" && _visibleIncrementalCapture is { } active && active.Session.AccountId == accountId)
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_VISIBLE_INCREMENTAL_RUNNING", "当前私聊已在持续采集，请先暂停再手动采集。");
#endif
        if (kind == "discover")
        {
            // Explicit dedicated discovery may also use the current manually
            // opened group header. The ordinary collector never requests it.
            var explicitGroupDiscovery = _wsAccountPurposes.GetValueOrDefault(accountId) == WsAccountPurpose.GroupMonitor;
            return await ExecuteCollectorCommandAsync(requestId, accountId, explicitGroupDiscovery
                ? "JSON.stringify(window.__zhikeWsDiscoverAll?.(true) ?? {supported:false})"
                : "JSON.stringify(window.__zhikeWsDiscoverAll?.() ?? {supported:false})", cancellationToken, explicitGroupDiscovery);
        }
        cancellationToken.ThrowIfCancellationRequested();
        if (!App.WsService.TryGetSession(accountId, out var session) || session is null || session.View.CoreWebView2 is null)
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "NOT_CONNECTED", "WS 页面尚未打开。");
        // Only explicitly requested, one-shot foreground import remains.
        // Automatic discovery/history never falls back to this surface.
        if (kind is not ("messages" or "selection"))
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "UNSUPPORTED", "不支持的手动导入类型。");
        if (kind == "messages" && !IsVisibleDirectJid(expectedConversationKey))
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_DIRECT_CHAT_REQUIRED", "请先选择已验证会话标识的一对一聊天。");
        var executionView = session.View;
        if (session.Purpose != WsAccountPurpose.Ordinary || !IsWsChatPresented
            || !string.Equals(accountId, _wsPresentationAccountId, StringComparison.OrdinalIgnoreCase)
            || !ReferenceEquals(executionView, _wsView) || !IsAllowedWsPopupNavigation(executionView.CoreWebView2.Source))
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "NOT_FOREGROUND", "仅可手动读取当前前台一对一会话。");
        var route = Volatile.Read(ref _routeGeneration);
        bool OwnsVisibleView() => route == Volatile.Read(ref _routeGeneration)
            && App.WsSessions.IsCurrent(accountId, session.Generation, executionView)
            && IsWsChatPresented && _wsPresentationAccountId.Equals(accountId, StringComparison.OrdinalIgnoreCase)
            && ReferenceEquals(executionView, _wsView);
        if (!_wsCaptureProducers.TryGetValue(executionView, out var producer))
            _wsCaptureProducers[executionView] = producer = new WsCaptureProducer(session.Generation, 0);
        bool OwnsCaptureSource() => OwnsVisibleView() && _wsCaptureProducers.GetValueOrDefault(executionView) == producer;
        // ExecuteScriptAsync serializes the immediate return value.  Keep the
        // collector contract synchronous at this boundary, but normalize
        // missing functions, undefined results and thrown DOM errors into a
        // structured payload instead of allowing an empty/invalid JSON result
        // to look like a successful scan with zero rows.
        var expectedJson = JsonSerializer.Serialize(expectedConversationKey);
        var selectionJson = JsonSerializer.Serialize(kind == "selection");
#if S5_QA_ISOLATED
        var strictCapture = JsonSerializer.Serialize(S5QaRuntime.CustomerWorkspaceEnabled);
#else
        const string strictCapture = "false";
#endif
        var script = $"({BuildWsVisibleCaptureScript(accountId)})({expectedJson}, {selectionJson}, false, {strictCapture})";
        var json = await executionView.CoreWebView2.ExecuteScriptAsync(script);
        cancellationToken.ThrowIfCancellationRequested();
        // WebView2 returns the JSON-encoded result of ExecuteScriptAsync. The
        // collector intentionally calls JSON.stringify so both branches have
        // the same shape, which means the first parse can be a JSON string.
        // Unwrap that layer before handing the payload to the page bridge;
        // otherwise `visible.supported`/`messages` are silently unavailable.
        if (!OwnsCaptureSource())
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_CONTEXT_CHANGED", "会话已切换，请重新读取。");
        var payload = ParseWebViewJsonResult(json);
        if (payload.ValueKind != JsonValueKind.Object || !GetBool(payload, "supported"))
        {
            var code = payload.ValueKind == JsonValueKind.Object ? StringValue(payload, "code") : "";
            return code switch
            {
                "WS_CAPTURE_TARGET_MISMATCH" => BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, code, "渲染消息与当前聊天身份不符，未采集。"),
                "WS_CAPTURE_MESSAGE_ID_UNRESOLVED" => BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, code, "部分消息标识无法确认，未采集。"),
                "WS_CAPTURE_MESSAGE_ID_CONFLICT" => BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, code, "同一消息标识对应不同内容，未采集。"),
                "WS_CAPTURE_DIRECTION_UNRESOLVED" => BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, code, "部分消息方向无法确认，未采集。"),
                _ => BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_DIRECT_CHAT_REQUIRED", "当前页面无法确认为一对一会话。"),
            };
        }
        if (kind == "selection") return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion, payload);
        var observedConversationKey = StringValue(payload, "conversationKey").ToLowerInvariant().Replace("@c.us", "@s.whatsapp.net", StringComparison.Ordinal);
        if (!SameVisibleDirectJid(expectedConversationKey, observedConversationKey))
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_CAPTURE_TARGET_MISMATCH", "前台聊天与本机选择的会话不同，未采集。");
        return await QueueVisibleWsCaptureAsync(requestId, accountId, observedConversationKey, payload, producer, OwnsCaptureSource, cancellationToken);
    }

    private static bool IsVisibleDirectJid(string key)
        => System.Text.RegularExpressions.Regex.IsMatch(key, @"\A[0-9]{5,25}@(s\.whatsapp\.net|c\.us|lid)\z", System.Text.RegularExpressions.RegexOptions.IgnoreCase);

    private static bool SameVisibleDirectJid(string? expected, string? actual)
        => expected is not null && actual is not null && IsVisibleDirectJid(expected) && IsVisibleDirectJid(actual)
            && expected.Replace("@c.us", "@s.whatsapp.net", StringComparison.OrdinalIgnoreCase)
                .Equals(actual.Replace("@c.us", "@s.whatsapp.net", StringComparison.OrdinalIgnoreCase), StringComparison.OrdinalIgnoreCase);

    private async Task<BridgeResponse> QueueVisibleWsCaptureAsync(string requestId, string accountId, string key, JsonElement payload,
        WsCaptureProducer producer, Func<bool> ownsSource, CancellationToken cancellationToken, Action<string>? reserve = null, Action? queued = null)
    {
        if (!payload.TryGetProperty("messages", out var rows) || rows.ValueKind != JsonValueKind.Array || rows.GetArrayLength() == 0)
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_CAPTURE_EMPTY", "当前聊天没有可采集的已渲染消息。");
        var capturedAt = DateTimeOffset.UtcNow;
        var messages = rows.EnumerateArray().Select(row => new WsMessageEnvelopeDto("desktop-webview2", accountId, key,
            StringValue(row, "externalMessageId"), null, StringValue(row, "direction"), RawStringValue(row, "body"), false, capturedAt,
            Order: GetLong(row, "order"), TimestampText: RawStringValue(row, "timestampText"), DirectionSource: StringValue(row, "directionSource"),
            ConversationType: "direct", BodyAttribution: StringValue(row, "bodyAttribution"), PreviousQuestionExternalId: StringValue(row, "previousQuestionExternalId"))).ToArray();
        var scope = new WsCaptureScopeDto(accountId, WsAccountPurpose.Ordinary, "direct-visible", key, producer.SessionId);
        try
        {
            if (!producer.Authorities.TryGetValue(scope, out var authority))
            {
                using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                deadline.CancelAfter(TimeSpan.FromSeconds(15));
                await FlushWsQueueAsync(deadline.Token, waitForTurn: true);
                if (!ownsSource()) return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_CONTEXT_CHANGED", "会话已切换，请重新读取。");
                if (_api is not { } api || await HasPendingWsCaptureScopeAsync(scope, deadline.Token))
                    return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_CAPTURE_UNAVAILABLE", "尚未取得采集授权，请稍后重试。");
                authority = await api.AcquireWsCaptureAuthorityAsync(scope, deadline.Token);
                if (!ownsSource())
                {
                    await RevokeWsCaptureAuthoritiesAsync([new(scope, authority)]);
                    return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_CONTEXT_CHANGED", "会话已切换，请重新读取。");
                }
                producer.Authorities[scope] = authority;
            }
            var request = new WsIngestBatchRequestDto(ApiClient.AuthenticatedWsCaptureProtocol, "desktop-webview2", accountId,
                capturedAt, "visible-authorized-content", messages, [new WsCheckpointDto(accountId, key, "", "", capturedAt,
                    Coverage: "visible-authorized-content", ConversationType: "direct", IsGroup: false)],
                ModulePurpose: scope.ModulePurpose, Kind: scope.Kind, ConversationKey: key, SessionId: producer.SessionId,
                AuthorityEpoch: authority.AuthorityEpoch, ScanId: Guid.NewGuid().ToString("N"), PacketId: Guid.NewGuid().ToString("N"));
            ApiClient.ValidateWsCaptureBatch(request, allowUnregisteredScan: true);
            if (!ownsSource()) return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_CONTEXT_CHANGED", "会话已切换，请重新读取。");
            // Reserve before the durable enqueue can become visible to another
            // flush. A fast receipt must already have a matching pending slot.
            reserve?.Invoke(request.PacketId!);
            await _wsQueue.EnqueueAsync("api/ws/ingest/batch", request, cancellationToken);
            if (!ownsSource())
            {
                producer.Authorities.Remove(scope);
                await RevokeWsCaptureAuthoritiesAsync([new(scope, authority)]);
                return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_CONTEXT_CHANGED", "会话已切换，本次队列授权已撤销。");
            }
            queued?.Invoke();
            _ = FlushWsQueueAsync();
            return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion,
                JsonSerializer.SerializeToElement(new { supported = true, queued = true, accountId, conversationKey = key,
                    packetId = request.PacketId, count = messages.Length }));
        }
        catch (Exception) when (!cancellationToken.IsCancellationRequested)
        {
            return BridgeResponse.Failure(requestId, DesktopBridgeService.CurrentVersion, "WS_CAPTURE_UNAVAILABLE", "未能将本次采集安全写入队列，请稍后重试。");
        }
    }

    private static JsonElement ParseWebViewJsonResult(string json)
    {
        try
        {
            using var document = JsonDocument.Parse(json);
            var root = document.RootElement;
            if (root.ValueKind == JsonValueKind.String)
            {
                var nested = root.GetString();
                if (!string.IsNullOrWhiteSpace(nested))
                {
                    using var nestedDocument = JsonDocument.Parse(nested);
                    return nestedDocument.RootElement.Clone();
                }
            }
            return root.Clone();
        }
        catch (JsonException)
        {
            return JsonSerializer.SerializeToElement(new { supported = false, error = "WS 页面返回了无法识别的采集结果。" });
        }
    }

    private async void OnWsWebMessageReceived(string sessionAccountId, long sessionGeneration, WebView2 sourceView,
        CoreWebView2 sender, CoreWebView2WebMessageReceivedEventArgs args)
        => await ProcessWsWebMessageAsync(sessionAccountId, sessionGeneration, sourceView,
            _wsCollectorEpoch.GetValueOrDefault(sourceView), sender, args);

    private async Task ProcessWsWebMessageAsync(
        string sessionAccountId,
        long sessionGeneration,
        WebView2 sourceView,
        long sourceEpoch,
        CoreWebView2 sender,
        CoreWebView2WebMessageReceivedEventArgs args,
        string? deferredRawMessage = null,
        bool gateAlreadyHeld = false)
    {
        var fromBackgroundCollector = false;
        var gateEntered = gateAlreadyHeld;
        string rawMessage;
        try
        {
            // Validate and snapshot the raw payload before waiting on the
            // serial gate. WebView2 event args are not a durable queue; if a
            // history packet arrives while another packet is being persisted,
            // retaining this exact string lets the deferred worker replay it
            // without scrolling or reopening the foreground chat.
            if (!IsAllowedWsPopupNavigation(args.Source)) return;
            rawMessage = deferredRawMessage ?? args.TryGetWebMessageAsString();
            if (rawMessage.Length > 1_200_000) return;
#if S5_QA_ISOLATED
            if (await HandleVisibleIncrementalInvalidationAsync(sessionAccountId, sessionGeneration, sourceView, rawMessage)) return;
#endif
            if (!gateAlreadyHeld)
                gateEntered = await _wsMessageGate.WaitAsync(TimeSpan.FromSeconds(8));
            if (!gateEntered)
            {
                var queued = EnqueueDeferredWsMessage(new DeferredWsMessage(sessionAccountId, sessionGeneration, sourceEpoch, sourceView, sender, args, rawMessage));
                try { PublishWsStatus(JsonSerializer.SerializeToElement(new { accountId = sessionAccountId, status = queued ? "已排队" : "暂存失败", detail = queued ? "WS 消息处理暂时繁忙，原文已排队等待重试。" : "WS 消息暂存队列已满，请稍后重试。", retryable = true, background = false, observedAt = DateTimeOffset.UtcNow })); } catch { }
                return;
            }
            // This handler is attached only to the isolated WhatsApp WebView.
            // WebView2 may surface a different managed wrapper for the same
            // native CoreWebView2 in callbacks, so reference equality can drop
            // valid full-history packets while synchronous list discovery
            // continues to work.  Trust the handler attachment and validate
            // the source origin plus the claimed isolated account below.
            if (!App.WsSessions.IsCurrent(sessionAccountId, sessionGeneration, sourceView)
                || _wsCollectorEpoch.GetValueOrDefault(sourceView) != sourceEpoch
                || !App.WsService.TryGetSession(sessionAccountId, out var sourceSession) || sourceSession is null) return;
            using var document = JsonDocument.Parse(rawMessage);
            var root = document.RootElement;
            if (!string.Equals(StringValue(root, "type"), "zhike.ws.capture", StringComparison.Ordinal)) return;
            var claimedAccountId = StringValue(root, "accountId");
            var accountId = sessionAccountId;
            if (string.IsNullOrWhiteSpace(accountId) || (!string.IsNullOrWhiteSpace(claimedAccountId) && !string.Equals(claimedAccountId, accountId, StringComparison.Ordinal))) return;
            var collectorRole = StringValue(root, "collectorRole").ToLowerInvariant();
            if (!WsCollectorIngress.TryAuthorize(sourceSession, sessionGeneration, sourceView, claimedAccountId, collectorRole,
                out fromBackgroundCollector)) return;
            if (!fromBackgroundCollector || !_wsCaptureProducers.TryGetValue(sourceView, out var producer)
                || producer.Generation != sessionGeneration || producer.Epoch != sourceEpoch
                || StringValue(root, "captureSessionId") != producer.SessionId) return;
            var groupMonitorOnly = sourceSession.Purpose == WsAccountPurpose.GroupMonitor;
            if (!WsAccountPurpose.IsSupported(sourceSession.Purpose)
                || _wsAccountPurposes.GetValueOrDefault(accountId) != sourceSession.Purpose) return;
            var filterToken = StringValue(root, "groupFilterToken");
            var monitorBindingToken = StringValue(root, "monitorBindingToken");
            if (monitorBindingToken.Length != 0 && filterToken.Length != 0) return;
            bool OwnsFilteredPacket() => (filterToken.Length == 0 || (producer.GroupFilterScope is { } filter && filter.Token == filterToken
                && OwnsGroupFilterScope(sourceSession, sourceView, producer, filter)))
                && (monitorBindingToken.Length == 0 || (groupMonitorOnly
                    && producer.GroupFilterScope is { VerifyGroupIdentities: true } bindingScope && bindingScope.Token == monitorBindingToken
                    && OwnsGroupFilterScope(sourceSession, sourceView, producer, bindingScope)));
            if (!OwnsFilteredPacket()) return;
            var manualVerification = filterToken.Length != 0 && producer.GroupFilterScope?.VerifyGroupIdentities == true;
            if (manualVerification && (!groupMonitorOnly || StringValue(root, "coverage") != "page-list-limit"
                || !IsGroupDiscoveryScanId(StringValue(root, "scanId")) || GetBool(root, "historyPacket")
                || GetInt(root, "chunkIndex") != 0 || GetInt(root, "chunkCount") != 1
                || !root.TryGetProperty("conversations", out var verificationRows) || verificationRows.ValueKind != JsonValueKind.Array
                || verificationRows.GetArrayLength() is < 1 or > 16
                || !root.TryGetProperty("messages", out var verificationMessages) || verificationMessages.ValueKind != JsonValueKind.Array
                || verificationMessages.GetArrayLength() != 0 || root.TryGetProperty("groupEvents", out _))) return;
            if (StringValue(root, "coverage") == "verified-visible-sidebar" && (!groupMonitorOnly || filterToken.Length == 0)) return;
            if (filterToken.Length != 0 && StringValue(root, "coverage") == "opened-group-only"
                && (!groupMonitorOnly || !IsGroupDiscoveryScanId(StringValue(root, "scanId"))
                    || GetBool(root, "scanned") || GetBool(root, "historyPacket") || GetInt(root, "chunkIndex") != 0 || GetInt(root, "chunkCount") != 1
                    || !root.TryGetProperty("conversations", out var openedRows) || openedRows.ValueKind != JsonValueKind.Array || openedRows.GetArrayLength() != 1
                    || !IsOpenedGroupJidOnlyRow(openedRows[0], "conversationKey") || StringValue(openedRows[0], "coverage") != "opened-group-only"
                    || !root.TryGetProperty("messages", out var openedMessages) || openedMessages.ValueKind != JsonValueKind.Array || openedMessages.GetArrayLength() != 0
                    || root.TryGetProperty("groupEvents", out _))) return;
            var capturedAt = DateTimeOffset.TryParse(StringValue(root, "capturedAt"), out var parsedCaptured) ? parsedCaptured : DateTimeOffset.UtcNow;
            var eventName = StringValue(root, "eventName");
            if (filterToken.Length != 0 && eventName.Length != 0) return;
            var inventoryOnly = fromBackgroundCollector && !groupMonitorOnly;
            if (inventoryOnly && (GetBool(root, "historyPacket") || !string.IsNullOrEmpty(eventName))) return;
            if (!string.IsNullOrWhiteSpace(eventName))
            {
                if (string.Equals(eventName, "direction-unresolved-structure", StringComparison.Ordinal))
                {
                    if (root.TryGetProperty("directionSignals", out var directionSignals))
                        await WsCollectorDiagnosticLog.WriteDirectionStructureAsync(directionSignals, capturedAt);
                    return;
                }
                await WsCollectorDiagnosticLog.WriteAsync(
                    eventName,
                    StringValue(root, "coverage"),
                    StringValue(root, "reason"),
                    GetInt(root, "discovered"),
                    GetInt(root, "processed"),
                    GetInt(root, "attempted"),
                    GetInt(root, "retryable"),
                    GetInt(root, "skippedUnreadCount"),
                    GetInt(root, "rowCount"),
                    GetInt(root, "readCount"),
                    GetInt(root, "skipCount"),
                    GetInt(root, "pendingCount"),
                    GetInt(root, "domNodeKnownCount"),
                    capturedAt);
                // Per-window/attempt events are diagnostics, not product
                // notifications. Broadcasting them caused the workbench to
                // refresh continuously and exposed implementation event names
                // in the main status bar.
                if (eventName is "collection-window" or "collection-attempt" or "collection-run-finish") return;
                var isComplete = string.Equals(eventName, "collection-complete", StringComparison.Ordinal);
                var detail = eventName switch
                {
                    "collection-run-start" => $"WS 历史采集已开始，已发现 {GetInt(root, "discovered")} 个会话。",
                    "collection-paused" => "检测到手动操作，自动采集已暂停，稍后会从断点继续。",
                    "collection-retry-scheduled" => $"WS 历史采集仍有 {GetInt(root, "retryable")} 个会话待重试，将从断点继续。",
                    "history-retryable" => "当前会话尚未完整采集，已保留断点并等待重试。",
                    "collection-complete" => $"WS 历史采集已完成：处理 {GetInt(root, "processed")} 个，会话 {GetInt(root, "discovered")} 个，待重试 {GetInt(root, "retryable")} 个。",
                    _ => "WS 自动采集状态已更新。",
                };
                if (fromBackgroundCollector)
                    PublishWsStatus(JsonSerializer.SerializeToElement(new { accountId, collectorOnly = true, collectorState = sourceSession.CollectorState, detail, eventName, background = true, observedAt = capturedAt }));
                else
                    PublishWsStatus(JsonSerializer.SerializeToElement(new { accountId, status = "已连接", detail, eventName, background = false, observedAt = capturedAt }));
                if (isComplete)
                    GetBridge().Publish("ws.message", JsonSerializer.SerializeToElement(new { accountId, eventName, collectionComplete = true, background = fromBackgroundCollector, observedAt = capturedAt }));
                return;
            }
            var messages = new List<WsMessageEnvelopeDto>();
            if (!groupMonitorOnly && !inventoryOnly && root.TryGetProperty("messages", out var messageArray) && messageArray.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in messageArray.EnumerateArray())
                {
                    var conversationKey = StringValue(item, "conversationKey");
                    var body = RawStringValue(item, "body");
                    if (string.IsNullOrWhiteSpace(conversationKey) || string.IsNullOrWhiteSpace(body)
                        || StringValue(item, "conversationType") != "direct" || GetBool(item, "isGroup") || GetBool(item, "vipGroup")) continue;
                    messages.Add(new WsMessageEnvelopeDto(
                        "desktop-webview2", accountId, conversationKey, StringValue(item, "externalMessageId"),
                        DateTimeOffset.TryParse(StringValue(item, "sentAt"), out var sent) ? sent : null,
                        StringValue(item, "direction"), body, false, capturedAt, StringValue(item, "cursor"), GetLong(item, "order"),
                        RawStringValue(item, "timestampText"), StringValue(item, "timestampSource"), StringValue(item, "legacyExternalMessageId"),
                        StringValue(item, "directionSource"), StringValue(item, "conversationType"), GetBool(item, "vipGroup"),
                        StringValue(item, "senderId"), StringValue(item, "senderName"), StringValue(item, "senderPhone"),
                        StringValue(item, "senderIdentitySource"), GetBool(item, "senderIdentityTrusted")));
                }
            }
            var checkpoints = new List<WsCheckpointDto>();
            if (root.TryGetProperty("conversations", out var conversationArray) && conversationArray.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in conversationArray.EnumerateArray())
                {
                    var key = StringValue(item, "conversationKey");
                    if (!string.IsNullOrWhiteSpace(key))
                    {
                        var preview = StringValue(item, "lastMessagePreview");
                        if (string.IsNullOrWhiteSpace(preview)) preview = StringValue(item, "previewText");
                        if (string.IsNullOrWhiteSpace(preview)) preview = StringValue(item, "preview");
                        int? unreadCount = null;
                        if (item.TryGetProperty("unreadCount", out var unread) && unread.TryGetInt32(out var parsedUnread) && parsedUnread >= 0)
                            unreadCount = parsedUnread;
                        var historyLoaded = GetBool(item, "historyLoaded");
                        var historyMessageCount = GetInt(item, "historyMessageCount");
                        var directionVersion = GetInt(item, "directionVersion");
                        var directionUnresolvedCount = GetInt(item, "directionUnresolvedCount");
                        var vipGroup = GetBool(item, "vipGroup");
                        var conversationType = StringValue(item, "conversationType").ToLowerInvariant();
                        bool? isGroup = item.TryGetProperty("isGroup", out var groupValue) && groupValue.ValueKind is JsonValueKind.True or JsonValueKind.False
                            ? groupValue.GetBoolean()
                            : null;
                        var isGroupKey = key.EndsWith("@g.us", StringComparison.OrdinalIgnoreCase);
                        if (groupMonitorOnly)
                        {
                            if (!isGroupKey || conversationType != "group") continue;
                            preview = string.Empty;
                            unreadCount = null;
                            historyLoaded = false;
                            historyMessageCount = 0;
                        }
                        else if (conversationType != "direct" || isGroup == true || vipGroup || isGroupKey) continue;
                        if (inventoryOnly)
                        {
                            historyLoaded = false;
                            historyMessageCount = 0;
                            directionVersion = 0;
                            directionUnresolvedCount = 0;
                        }
                        var coverage = inventoryOnly ? "rendered-list-only" : StringValue(item, "coverage");
                        var requestedAdapter = groupMonitorOnly ? StringValue(item, "adapterId") : string.Empty;
                        var requestedEvidence = groupMonitorOnly ? StringValue(item, "identityEvidence") : string.Empty;
                        var isBoundOpenedEvidence = requestedEvidence is OpenedMessageQuorumEvidence or OpenedTitledMessageQuorumEvidence or OpenedOwnedHeaderEvidence or OpenedTitledOwnedHeaderEvidence;
                        if (manualVerification && !isBoundOpenedEvidence) return;
                        if (isBoundOpenedEvidence && (filterToken.Length == 0
                            || coverage != (manualVerification ? "page-list-limit" : "opened-group-only")
                            || StringValue(root, "coverage") != coverage || !IsBoundOpenedGroupRow(item, "conversationKey", manualVerification))) return;
                        var adapterId = GroupAdapterForCoverage(requestedAdapter, coverage);
                        if (filterToken.Length == 0 && adapterId is ("web-dom-controls" or "web-dom-group-search")) adapterId = string.Empty;
                        var identityEvidence = ProjectGroupIdentityEvidence(adapterId, requestedEvidence);
                        if (groupMonitorOnly && identityEvidence.Length == 0 && HasGroupAdapterFields(item)) continue;
                        checkpoints.Add(new WsCheckpointDto(
                            accountId,
                            key,
                            StringValue(item, "cursor"),
                            StringValue(item, "lastMessageFingerprint"),
                            capturedAt,
                            StringValue(item, "displayName"),
                            preview,
                            groupMonitorOnly ? string.Empty : StringValue(item, "lastMessageAt"),
                            unreadCount,
                            coverage,
                            historyLoaded,
                            inventoryOnly ? string.Empty : StringValue(item, "collectionStatus"),
                            historyMessageCount,
                            directionVersion,
                            directionUnresolvedCount,
                            conversationType,
                            isGroup,
                            vipGroup,
                            AdapterId: identityEvidence.Length > 0 ? adapterId : null,
                            AdapterVersion: identityEvidence.Length > 0 ? GroupAdapterVersion : 0,
                            IdentityEvidence: identityEvidence.Length > 0 ? identityEvidence : null,
                            ExplicitDirectoryRead: !groupMonitorOnly && unreadCount == 0 && GetBool(item,"explicitDirectoryRead")));
                    }
                }
            }
            var groupEvents = new List<WsGroupMembershipEventDto>();
            var targetGrantEpoch = GetLong(root, "targetGrantEpoch");
            // Membership events are a collector-only channel. A foreground
            // page must never be able to inject group rows into the durable
            // ingest queue, even if a page script is compromised.
            if (groupMonitorOnly && fromBackgroundCollector && targetGrantEpoch > 0
                && _wsCollectorMonitorRunning.Contains(accountId)
                && root.TryGetProperty("groupEvents", out var groupEventArray) && groupEventArray.ValueKind == JsonValueKind.Array)
            {
                foreach (var item in groupEventArray.EnumerateArray())
                {
                    var type = StringValue(item, "type").ToLowerInvariant();
                    var groupJid = StringValue(item, "groupJid");
                    var memberId = StringValue(item, "memberId");
                    var sourceEventId = StringValue(item, "sourceEventId");
                    var source = StringValue(item, "source");
                    var profileId = StringValue(item, "profileId");
                    var targetId = StringValue(item, "targetId");
                    if (type is not ("joined" or "left" or "removed" or "observed")
                        || !_wsCollectorMonitor.TryGetValue(accountId, out var configuredMonitor)
                        || profileId != StringValue(configuredMonitor, "profileId")
                        || !configuredMonitor.GetProperty("targets").EnumerateArray().Any(target => target.ValueKind == JsonValueKind.Object
                            && StringValue(target, "targetId") == targetId
                            && StringValue(target, "groupJid").Equals(groupJid, StringComparison.OrdinalIgnoreCase)
                            && GetLong(target, "targetGrantEpoch") == targetGrantEpoch
                            && (!target.TryGetProperty("enabled", out var enabled) || enabled.ValueKind != JsonValueKind.False))
                        || !groupJid.EndsWith("@g.us", StringComparison.OrdinalIgnoreCase)
                        || string.IsNullOrWhiteSpace(targetId)
                        || string.IsNullOrWhiteSpace(memberId)
                        || string.IsNullOrWhiteSpace(sourceEventId)
                        || !string.Equals(source, "ws-native-group-monitor", StringComparison.OrdinalIgnoreCase)) continue;
                    var eventAt = DateTimeOffset.TryParse(StringValue(item, "eventAt"), out var parsedEventAt) ? parsedEventAt : (DateTimeOffset?)null;
                    var observedAt = DateTimeOffset.TryParse(StringValue(item, "observedAt"), out var parsedObservedAt) ? parsedObservedAt : capturedAt;
                    var confidence = Math.Clamp(GetDouble(item, "confidence"), 0, 1);
                    var (memberName, memberRole) = WsGroupMembershipEventDto.ReadRosterFields(item, type);
                    groupEvents.Add(new WsGroupMembershipEventDto(
                        accountId,
                        profileId,
                        targetId,
                        groupJid.ToLowerInvariant(),
                        memberId,
                        StringValue(item, "memberPhone"),
                        type,
                        eventAt,
                        observedAt,
                        sourceEventId,
                        confidence,
                        source,
                        memberName,
                        memberRole));
                }
            }
            var allowedConversationKeys = checkpoints
                .Where(item => string.Equals(item.ConversationType, "direct", StringComparison.OrdinalIgnoreCase))
                .Select(item => item.ConversationKey)
                .ToHashSet(StringComparer.OrdinalIgnoreCase);
            messages.RemoveAll(item => !allowedConversationKeys.Contains(item.ConversationKey));
            if (messages.Count == 0 && checkpoints.Count == 0 && groupEvents.Count == 0) return;
            var firstEvent = groupEvents.FirstOrDefault();
            var kind = firstEvent is not null ? "group-members" : groupMonitorOnly ? "group-catalog" : "direct-catalog";
            if (filterToken.Length != 0 && kind != "group-catalog") return;
            if (monitorBindingToken.Length != 0 && kind != "group-members") return;
            var scope = new WsCaptureScopeDto(accountId, sourceSession.Purpose, kind, firstEvent?.GroupJid ?? "", producer.SessionId,
                firstEvent?.ProfileId, firstEvent?.TargetId, firstEvent is null ? 0 : targetGrantEpoch);
            var scanId = StringValue(root, "scanId");
            if (kind == "group-members") scanId = Guid.NewGuid().ToString("N");
            var chunkCount = Math.Max(1, GetInt(root, "chunkCount"));
            var chunkIndex = GetInt(root, "chunkIndex");
            if (_api is not { } api) return;
            bool OwnsPacket() => CaptureProducerCurrent(sourceSession, sourceView, producer) && OwnsFilteredPacket();
            var authority = await GetCollectorAuthorityAsync(api, scope, producer, OwnsPacket, CancellationToken.None);
            if (authority is null || !OwnsPacket()) return;
            var request = new WsIngestBatchRequestDto(ApiClient.AuthenticatedWsCaptureProtocol, "desktop-webview2", accountId,
                capturedAt, "background-collector", messages, checkpoints, groupEvents, scope.ModulePurpose, kind, scope.ConversationKey,
                producer.SessionId, authority.AuthorityEpoch, scanId, PacketId: Guid.NewGuid().ToString("N"),
                ChunkIndex: chunkIndex, ChunkCount: chunkCount, Final: chunkIndex == chunkCount - 1,
                ProfileId: scope.ProfileId, TargetId: scope.TargetId, TargetGrantEpoch: scope.TargetGrantEpoch);
            ApiClient.ValidateWsCaptureBatch(request, allowUnregisteredScan: true);
            if (!CaptureProducerCurrent(sourceSession, sourceView, producer) || !OwnsFilteredPacket()) return;
            await _wsQueue.EnqueueAsync("api/ws/ingest/batch", request);
            _ = FlushWsQueueAsync();
        }
        catch (Exception error)
        {
            // The packet stays unacknowledged so the collector will retry it;
            // surface the durable-queue failure instead of silently implying
            // that a customer's history was saved.
            var detail = string.Join(" ", (error.Message ?? error.GetType().Name).Split(new[] { '\r', '\n', '\t' }, StringSplitOptions.RemoveEmptyEntries));
            if (detail.Length > 240) detail = detail[..240];
            try { PublishWsStatus(JsonSerializer.SerializeToElement(new { accountId = sessionAccountId, status = "暂存失败", detail, retryable = true, background = fromBackgroundCollector, observedAt = DateTimeOffset.UtcNow })); } catch { }
        }
        finally { if (gateEntered && !gateAlreadyHeld) _wsMessageGate.Release(); }
    }

    private bool CaptureProducerCurrent(WsWebViewSession session, WebView2 view, WsCaptureProducer producer)
        =>
#if S5_QA_ISOLATED
            !(session.Purpose == WsAccountPurpose.GroupMonitor && _dedicatedRelink.Paused(session.AccountId)) &&
#endif
            App.WsSessions.IsCurrent(session.AccountId, producer.Generation, view) && session.CollectorState == "running"
            && _wsCollectorEpoch.GetValueOrDefault(view) == producer.Epoch
            && _wsCaptureProducers.GetValueOrDefault(view) == producer;

    private async Task<bool> HasPendingWsCaptureScopeAsync(WsCaptureScopeDto scope, CancellationToken cancellationToken)
    {
        foreach (var item in await _wsQueue.PeekAsync(cancellationToken))
        {
            if (item.Route != "api/ws/ingest/batch" || item.ReceiptJson is not null) continue;
            try
            {
                var request = LocalQueue.DeserializePayload<WsIngestBatchRequestDto>(item.PayloadJson);
                if (request?.Protocol == ApiClient.AuthenticatedWsCaptureProtocol && request.AccountId == scope.AccountId
                    && request.ModulePurpose == scope.ModulePurpose && request.Kind == scope.Kind
                    && (scope.Kind == "direct-visible" ? SameVisibleDirectJid(request.ConversationKey, scope.ConversationKey) : request.ConversationKey == scope.ConversationKey))
                    return true;
            }
            catch (JsonException) { }
        }
        return false;
    }

    private bool EnqueueDeferredWsMessage(DeferredWsMessage deferred)
    {
        // Keep a bounded in-process backlog so a slow SQLite/API write cannot
        // grow memory without limit. The raw WebView2 payload is retained
        // verbatim and replayed by the dispatcher worker in arrival order.
        var count = Interlocked.Increment(ref _wsDeferredMessageCount);
        if (count > MaxDeferredWsMessages)
        {
            Interlocked.Decrement(ref _wsDeferredMessageCount);
            return false;
        }
        _wsDeferredMessages.Enqueue(deferred);
        _ = DrainDeferredWsMessagesAsync();
        return true;
    }

    private async Task DrainDeferredWsMessagesAsync()
    {
        if (!await _wsDeferredDrainGate.WaitAsync(0)) return;
        try
        {
            while (_wsDeferredMessages.TryDequeue(out var deferred))
            {
                Interlocked.Decrement(ref _wsDeferredMessageCount);
                // Wait without a timeout once a packet is durably retained in
                // memory. This worker never touches the visible WebView DOM;
                // it only re-enters the same serialized ingest path after the
                // current packet releases the gate.
                await _wsMessageGate.WaitAsync();
                try
                {
                    await ProcessWsWebMessageAsync(
                        deferred.AccountId,
                        deferred.Generation,
                        deferred.SourceView,
                        deferred.SourceEpoch,
                        deferred.Sender,
                        deferred.Args,
                        deferred.RawMessage,
                        gateAlreadyHeld: true);
                }
                finally { _wsMessageGate.Release(); }
            }
        }
        catch (Exception error)
        {
            var detail = string.Join(" ", (error.Message ?? error.GetType().Name).Split(new[] { '\r', '\n', '\t' }, StringSplitOptions.RemoveEmptyEntries));
            if (detail.Length > 240) detail = detail[..240];
            try { PublishWsStatus(JsonSerializer.SerializeToElement(new { status = "暂存失败", detail, retryable = true, background = false, observedAt = DateTimeOffset.UtcNow })); } catch { }
        }
        finally
        {
            _wsDeferredDrainGate.Release();
            if (!_wsDeferredMessages.IsEmpty) _ = DrainDeferredWsMessagesAsync();
        }
    }

    private async Task QuarantineWsCaptureAsync(string itemId, string code, WsIngestBatchRequestDto? request, CancellationToken cancellationToken)
    {
#if S5_QA_ISOLATED
        await RejectVisibleIncrementalPacketAsync(request);
#endif
        await _wsQueue.QuarantineAsync(itemId, code, cancellationToken);
    }

    private async Task FlushWsQueueAsync(CancellationToken cancellationToken = default, bool waitForTurn = false)
    {
        if (_api is not { } api) return;
        if (waitForTurn) await _wsFlushGate.WaitAsync(cancellationToken);
        else if (!await _wsFlushGate.WaitAsync(0, cancellationToken)) return;
        try
        {
            await _wsQueue.EnqueueCaptureRevocationsAsync(_wsPendingCaptureRevocations.Values.ToArray(), cancellationToken);
            var items = await _wsQueue.PeekAsync(cancellationToken);
            await FlushWsCaptureRevocationsAsync(api, items, cancellationToken);
            foreach (var item in items)
            {
                cancellationToken.ThrowIfCancellationRequested();
                if (!string.Equals(item.Route, "api/ws/ingest/batch", StringComparison.Ordinal)) continue;
                WsIngestBatchRequestDto? request = null;
                try
                {
                    request = LocalQueue.DeserializePayload<WsIngestBatchRequestDto>(item.PayloadJson)
                        ?? throw new InvalidDataException("WS 待同步数据无法反序列化。");
                    if (request.Protocol != ApiClient.AuthenticatedWsCaptureProtocol)
                    { await QuarantineWsCaptureAsync(item.Id, "WS_CAPTURE_V2_REQUIRED", request, cancellationToken); continue; }
                    ApiClient.ValidateWsCaptureBatch(request, allowUnregisteredScan: true);
#if S5_QA_ISOLATED
                    if (!await ValidateVisibleIncrementalQueuedPacketAsync(request, cancellationToken))
                    { await QuarantineWsCaptureAsync(item.Id, "WS_CONTEXT_CHANGED", request, cancellationToken); continue; }
#endif
                    if (HasPendingWsCaptureRevocation(request))
                    { await QuarantineWsCaptureAsync(item.Id, "WS_CAPTURE_REVOKED_LOCALLY", request, cancellationToken); continue; }
                    using var timeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
                    timeout.CancelAfter(TimeSpan.FromSeconds(15));
                    WsCaptureReceiptDto? receipt;
                    if (item.ReceiptJson is { } storedReceipt)
                    {
                        receipt = LocalQueue.DeserializePayload<WsCaptureReceiptDto>(storedReceipt);
                        if (request.ScanOrdinal == 0 && receipt is not null) request = request with { ScanOrdinal = receipt.ScanOrdinal };
                        ApiClient.ValidateWsCaptureBatch(request);
                        ApiClient.RequireMatchingWsCaptureReceipt(request, receipt);
                        // A restore can invalidate a receipt while the app
                        // is closed. Confirm it against the current Sidecar
                        // before emitting a new acknowledgement or sync event.
                        var revalidated = await api.IngestWsBatchAsync(request, timeout.Token, requireExistingReceipt: true);
                        ApiClient.RequireMatchingWsCaptureReceipt(request, revalidated?.Receipt);
                        if (revalidated?.Replay != true)
                            throw new InvalidDataException("本机采集回执无法重新确认。");
                        receipt = revalidated.Receipt;
                    }
                    else
                    {
                        if (request.ScanOrdinal == 0)
                            request = request with { ScanOrdinal = await api.RegisterWsCaptureScanAsync(request, timeout.Token) };
                        if (HasPendingWsCaptureRevocation(request))
                        { await QuarantineWsCaptureAsync(item.Id, "WS_CAPTURE_REVOKED_LOCALLY", request, cancellationToken); continue; }
#if S5_QA_ISOLATED
                        if (!await ValidateVisibleIncrementalQueuedPacketAsync(request, timeout.Token) || HasPendingWsCaptureRevocation(request))
                        { await QuarantineWsCaptureAsync(item.Id, "WS_CONTEXT_CHANGED", request, cancellationToken); continue; }
#endif
                        receipt = (await api.IngestWsBatchAsync(request, timeout.Token))?.Receipt;
                        ApiClient.RequireMatchingWsCaptureReceipt(request, receipt);
                        if (!await _wsQueue.StoreReceiptAsync(item.Id, receipt!, cancellationToken)) continue;
                    }
                    if (receipt is null) continue;
                    if (request.Kind == "direct-visible" && receipt.Complete && request.PacketId is { } receivedId
                        && _wsCaptureProducers.Values.FirstOrDefault(p => p.SessionId == request.SessionId) is { } owner)
                        owner.LastReadReceiptId = receivedId;
                    await AcknowledgeWsCaptureAsync(request, receipt, timeout.Token);
                    await _wsQueue.RemoveAsync(item.Id, cancellationToken);
                    GetBridge().Publish("sync.updated", JsonSerializer.SerializeToElement(new
                    {
                        accountId = request.AccountId,
                        packetId = request.PacketId,
                        conversationKey = request.ConversationKey,
                        captureKind = request.Kind,
                        modulePurpose = request.ModulePurpose,
                        scanId = request.ScanId,
                        complete = receipt.Complete,
                        visibleIncrementalCapture = VisibleIncrementalReceiptStatusFor(request),
                        accepted = receipt.Accepted,
                        visibleMessageIds = request.Kind == "direct-visible" && request.ModulePurpose == "ordinary"
                            ? request.Messages.Where(m => !m.PreviewOnly && !string.IsNullOrEmpty(m.ExternalMessageId))
                                .Select(m => m.ExternalMessageId).Distinct().ToArray()
                            : Array.Empty<string>(),
                        deduplicated = receipt.Deduplicated,
                        background = string.Equals(request.Scope, "background-collector", StringComparison.Ordinal),
                        sharedState = receipt.AcknowledgedEventIds.Count > 0,
                    }));
                }
                catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
                catch (OperationCanceledException)
                {
                    // Request timeouts preserve the durable head for the next tick.
                    break;
                }
                catch (WsCaptureRequestException error) when (error.Code is "WS_CAPTURE_STALE_AUTHORITY" or "WS_CAPTURE_STALE_SCAN"
                    or "WS_CAPTURE_PACKET_CONFLICT" or "WS_CAPTURE_INVALID" or "WS_CAPTURE_V2_REQUIRED" or "WS_CAPTURE_RECEIPT_MISSING")
                {
                    if (error.Code == "WS_CAPTURE_STALE_AUTHORITY" && request is not null)
                        ForgetWsCaptureAuthority(request);
                    await QuarantineWsCaptureAsync(item.Id, error.Code, request, cancellationToken);
                }
                catch (Exception error) when (error is JsonException or InvalidDataException)
                {
                    await QuarantineWsCaptureAsync(item.Id, "WS_CAPTURE_QUEUE_OR_RECEIPT_INVALID", request, cancellationToken);
                }
                catch (HttpRequestException error) when (error.StatusCode is null || (int)error.StatusCode is 401 or 403 or 408 or 425 or 429 or >= 500)
                {
                    if (error.StatusCode is null or System.Net.HttpStatusCode.Unauthorized or System.Net.HttpStatusCode.Forbidden)
                    {
                        try
                        {
                            await App.RecoverLocalServiceAsync(cancellationToken);
                            ReplaceApiClient(App.LocalService?.CreateApiClient());
                            _bridge = null;
                            _bridgeApi = null;
                        }
                        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
                        catch { }
                    }
                    break;
                }
                catch (Exception error)
                {
                    await _wsQueue.MarkFailureAsync(item.Id, error, cancellationToken);
                    break;
                }
            }
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
        catch { }
        finally { _wsFlushGate.Release(); }
    }

    private async Task AcknowledgeWsCaptureAsync(WsIngestBatchRequestDto request, WsCaptureReceiptDto receipt, CancellationToken cancellationToken)
    {
#if S5_QA_ISOLATED
        await AcknowledgeVisibleIncrementalCaptureAsync(request, receipt, cancellationToken);
#endif
        if (!receipt.Complete
            || !App.WsService.TryGetSession(request.AccountId, out var session) || session?.CollectorView is not { } view
            || !_wsCaptureProducers.TryGetValue(view, out var producer) || producer.SessionId != request.SessionId
            || session.Purpose != request.ModulePurpose || !CaptureProducerCurrent(session, view, producer)) return;
        var sessionJson = JsonSerializer.Serialize(producer.SessionId);
        if (request.Kind is "direct-catalog" or "group-catalog")
        {
            var scanJson = JsonSerializer.Serialize(request.ScanId);
            await ExecuteCollectorScriptAsync(session, $"if(window.__zhikeWsCaptureSession==={sessionJson}) window.__zhikeWsAcknowledgeCatalog?.({scanJson}); void 0;", cancellationToken);
            return;
        }
        if (request.Kind != "group-members" || receipt.AcknowledgedEventIds.Count == 0 || !_wsCollectorMonitorRunning.Contains(request.AccountId)
            || !_wsCollectorMonitor.TryGetValue(request.AccountId, out var config) || StringValue(config, "profileId") != request.ProfileId
            || !config.GetProperty("targets").EnumerateArray().Any(target => StringValue(target, "targetId") == request.TargetId
                && StringValue(target, "groupJid").Equals(request.ConversationKey, StringComparison.OrdinalIgnoreCase)
                && GetLong(target, "targetGrantEpoch") == request.TargetGrantEpoch)) return;
        var ackJson = JsonSerializer.Serialize(receipt.AcknowledgedEventIds);
        await ExecuteCollectorScriptAsync(session, $"if(window.__zhikeWsCaptureSession==={sessionJson}) window.__zhikeWsAcknowledgeGroupEvents?.({ackJson}); void 0;", cancellationToken);
    }

    internal static string BuildWsVisibleCaptureScript(string accountId)
    {
        var encodedAccount = JsonSerializer.Serialize(accountId);
        return $$"""
(expectedConversationKey, selectionOnly, identityOnly = false, strictCapture = false, incrementalToken = '', installIncrementalGuard = false, captureBudget = null) => {
  // One synchronous view of the open conversation. Identity reads never
  // traverse the message list, inspect selected text or navigate the page.
  const accountId = {{encodedAccount}};
  const refused = () => JSON.stringify({ supported:false, code:'WS_DIRECT_CHAT_REQUIRED' });
  const directJid = /^\d{5,25}@(s\.whatsapp\.net|c\.us|lid)$/i;
  const canonical = value => String(value || '').toLowerCase().replace(/@c\.us$/, '@s.whatsapp.net');
  const main = document.querySelector('#main');
  if (!main) return refused();
  const strict = identityOnly || strictCapture || Boolean(incrementalToken);
  let owners;
  if (strict) {
    if (window !== window.top || location.origin !== 'https://web.whatsapp.com' || document.visibilityState !== 'visible'
        || document.querySelectorAll('#main').length !== 1) return refused();
    const visible = node => {
      if (!node.getClientRects().length || node.closest('[hidden], [aria-hidden="true"], [inert]')) return false;
      if (node.checkVisibility) return node.checkVisibility({checkOpacity:true, checkVisibilityCSS:true});
      for (let element = node; element; element = element.parentElement) {
        const style = getComputedStyle(element);
        if (style.display === 'none' || style.visibility !== 'visible' || style.opacity === '0') return false;
      }
      return true;
    };
    if (!visible(main)) return refused();
    const foreign = 'aside, article, dialog, [role="complementary"], [role="row"], [role="grid"], [role="listbox"], [data-testid="conversation-panel-messages"], [role="dialog"], [role="list"], [role="listitem"], blockquote, q, [data-testid*="participant" i], [data-testid*="member" i], [data-testid*="preview" i], [data-testid*="quoted" i], [data-testid*="reply" i], [data-testid*="contact-card" i], [data-testid="msg-container"], .message-in, .message-out';
    const headerSelector = 'header, [data-testid="conversation-info-header"], [data-testid="conversation-header"], [data-testid="chat-header"]';
    const headers = [...main.querySelectorAll(headerSelector)].filter(node => !node.closest(foreign)
      && !node.parentElement.closest(headerSelector));
    if (headers.length !== 1 || !visible(headers[0])) return refused();
    const header = headers[0];
    const bounds = header.getBoundingClientRect();
    const left = Math.max(0, bounds.left), right = Math.min(innerWidth, bounds.right);
    const top = Math.max(0, bounds.top), bottom = Math.min(innerHeight, bounds.bottom);
    if (right <= left || bottom <= top || !header.contains(document.elementFromPoint((left + right) / 2, (top + bottom) / 2))) return refused();
    const titles = [...header.querySelectorAll('[data-testid="conversation-info-header-chat-title"], [data-testid="conversation-header-title"], [data-testid="chat-header-title"]')]
      .filter(node => visible(node) && !node.closest(foreign));
    owners = [main, header, ...titles];
    if (owners.some(node => node.hasAttribute('data-group-id') || node.hasAttribute('data-group-jid')
        || /^(?:group|community|newsletter|channel|broadcast)$/i.test(node.getAttribute('data-chat-type') || ''))) return refused();
  } else {
    // Existing S5/production import uses its prior rendered header contract.
    const header = main.querySelector('header, [data-testid*="conversation-header" i], [data-testid*="chat-header" i]');
    owners = [main, header, header?.querySelector('[data-chat-id], [data-jid]')].filter(Boolean);
  }
  const ownerAttributes = incrementalToken ? ['data-chat-id','data-jid','data-contact-id','data-id'] : ['data-chat-id','data-jid','data-id'];
  const machineValues = owners.flatMap(node => ownerAttributes.map(attribute => node.getAttribute(attribute))).filter(Boolean);
  const directKeys = machineValues.filter(key => directJid.test(key) && key === key.trim());
  const conversationKey = directKeys[0];
  if (!conversationKey || machineValues.some(key => /@g\.us$/i.test(key) || (strict && key.includes('@') && !directKeys.includes(key)))
      || directKeys.some(key => canonical(key) !== canonical(conversationKey))) return refused();
  if (incrementalToken) {
    const denied = code => JSON.stringify({ supported:false, code });
    if (!directJid.test(expectedConversationKey) || canonical(expectedConversationKey) !== canonical(conversationKey))
      return denied('WS_CAPTURE_TARGET_MISMATCH');
    // Positive machine-readable evidence is required. Absence of a badge,
    // a selected row, a cached unread count or a display name is not proof.
    const lists = [...document.querySelectorAll('#pane-side')];
    if (lists.length !== 1) return denied('WS_CAPTURE_READ_STATE_UNCONFIRMED');
    const rows = [...lists[0].querySelectorAll('[role="row"], [role="listitem"], [data-testid="cell-frame-container"], [data-testid="chat-list-item"]')]
      .filter(row => !row.parentElement.closest('[role="row"], [role="listitem"], [data-testid="cell-frame-container"], [data-testid="chat-list-item"]'));
    const rowIdentity = (row, name) => {
      const value = row.getAttribute(name) || '';
      const peer = name === 'data-id' ? /^(?:true|false)_(\d{5,25}@(?:lid|c\.us|s\.whatsapp\.net))_[a-f0-9]{16,128}$/i.exec(value)?.[1] : '';
      return canonical(peer || value);
    };
    const matches = rows.filter(row => ownerAttributes.some(name => rowIdentity(row, name) === canonical(conversationKey)));
    if (matches.length !== 1) return denied('WS_CAPTURE_READ_STATE_UNCONFIRMED');
    const row = matches[0];
    if (!row.getClientRects().length || row.closest('[hidden], [aria-hidden="true"], [inert]')) return denied('WS_CAPTURE_READ_STATE_UNCONFIRMED');
    const style = getComputedStyle(row);
    if (style.display === 'none' || style.visibility !== 'visible' || style.opacity === '0') return denied('WS_CAPTURE_READ_STATE_UNCONFIRMED');
    const ids = ownerAttributes.map(name => rowIdentity(row, name)).filter(Boolean);
    if (ids.some(value => value.includes('@') && canonical(value) !== canonical(conversationKey))) return denied('WS_CAPTURE_TARGET_MISMATCH');
    const unreadSelectors = '[aria-label], [title], [data-testid], [data-icon]';
    const unreadEvidence = (node, previousAttribute = '', previousValue = null) => {
      const attribute = name => String(name === previousAttribute ? previousValue || '' : node.getAttribute?.(name) || '').trim();
      const testId = attribute('data-testid'), icon = attribute('data-icon');
      const actionPattern = /^(?:mark\s+(?:as\s+)?unread|标(?:记|為|为)未读|標(?:記|示)為未讀|未読にする|marcar\s+como\s+no\s+le[ií]do|marcar\s+como\s+n[aã]o\s+lido)/i;
      const semantics = [attribute('aria-label'), attribute('title')].filter(Boolean);
      const counts = semantics.filter(value => !actionPattern.test(value));
      if (/(?:^|[-_:])(?:mark|mi)[-_:].*unread|unread.*(?:action|menu)/i.test(testId)
          || (semantics.length > 0 && counts.length === 0)) return false;
      if (/^(?:(?:icon|cell-frame)[-_:])?unread(?:[-_:]count)?$/i.test(testId)
          || testId === 'unread-message-count' || icon === 'unread-count') return true;
      const patterns = [/(?:^|[,，]\s*)(\d{1,6})\s*(?:unread\s+messages?|条未读消息|條未讀訊息|則未讀訊息)(?:$|[,，.。])/i,
        /(?:^|[,，]\s*)(?:unread\s+messages?|未读消息|未讀訊息)\s*[:：]?\s*(\d{1,6})(?:$|[,，.。])/i];
      return counts.some(value => patterns.some(pattern => Number(value.match(pattern)?.[1] || 0) > 0));
    };
    const unreadTree = node => Boolean(node.nodeType === 1 && (unreadEvidence(node)
      || [...node.querySelectorAll(unreadSelectors)].some(child => unreadEvidence(child))));
    const count = row.getAttribute('data-unread-count');
    const flag = row.getAttribute('data-unread');
    if ((count !== null && count !== '0') || (flag !== null && flag !== 'false') || unreadTree(row))
      return denied('WS_CAPTURE_UNREAD');
    const zeroLabel = value => /^(?:0 unread messages?|0\s*条未读消息)$/i.test(value || '');
    if (count !== '0' && flag !== 'false' && !zeroLabel(row.getAttribute('aria-label'))) return denied('WS_CAPTURE_READ_STATE_UNCONFIRMED');
    const key = '__zhikeVisibleIncrementalGuard';
    if (installIncrementalGuard) {
      window[key]?.dispose?.();
      const guard = { token:incrementalToken, valid:true, main, row, header:owners[1] };
      const invalidate = () => {
        if (!guard.valid) return;
        guard.valid = false;
        try { window.chrome.webview.postMessage(JSON.stringify({ type:'zhike.ws.visible-incremental-invalidated', accountId, token:incrementalToken })); } catch {}
      };
      const unreadAttributes = new Set(['aria-label','title','data-testid','data-icon']);
      const identityAttributes = new Set([...ownerAttributes,'data-chat-type']);
      const readAttributes = new Set(['data-unread-count','data-unread','aria-selected','aria-hidden','hidden']);
      const observer = new MutationObserver(records => {
        // Message previews and online/typing labels may change continuously.
        // Identity/read transitions still invalidate even for A -> B -> A in
        // one mutation batch: inspecting only the final DOM would miss them.
        const relevant = records.some(record => {
          if (record.type === 'attributes') {
            if (record.target === row && record.attributeName === 'aria-label' && zeroLabel(record.oldValue)) return true;
            if (unreadAttributes.has(record.attributeName) && (record.target === row || row.contains(record.target)))
              return unreadEvidence(record.target) || unreadEvidence(record.target, record.attributeName, record.oldValue);
            if (identityAttributes.has(record.attributeName))
              return record.target === main || record.target === row || owners.includes(record.target);
            return readAttributes.has(record.attributeName) && (record.target === row || record.target === main || owners.includes(record.target));
          }
          return [...record.removedNodes].some(node => [...owners, row].some(owner => node === owner || node.contains?.(owner)))
            || ((record.target === row || row.contains(record.target)) && [...record.addedNodes, ...record.removedNodes].some(unreadTree));
        });
        if (relevant || !main.isConnected || !guard.header.isConnected || !row.isConnected) invalidate();
      });
      const watchedAttributes = [...identityAttributes, ...readAttributes, ...unreadAttributes];
      observer.observe(main, { attributes:true, childList:true, attributeFilter:watchedAttributes });
      observer.observe(guard.header, { attributes:true, childList:true, subtree:true, attributeFilter:watchedAttributes });
      observer.observe(row, { attributes:true, attributeOldValue:true, childList:true, subtree:true, attributeFilter:watchedAttributes });
      // Track owner detach/replace even when an ancestor is removed and
      // restored before the observer microtask. Records are structural only;
      // unrelated page changes never traverse or read their message text.
      observer.observe(document.documentElement, { childList:true, subtree:true });
      const visibility = () => { if (document.visibilityState !== 'visible') invalidate(); };
      document.addEventListener('visibilitychange', visibility);
      window.addEventListener('pagehide', invalidate);
      guard.dispose = () => { guard.valid = false; observer.disconnect(); document.removeEventListener('visibilitychange', visibility); window.removeEventListener('pagehide', invalidate); };
      window[key] = guard;
    }
    const guard = window[key];
    if (!guard || guard.token !== incrementalToken || !guard.valid || guard.main !== main || guard.header !== owners[1] || guard.row !== row)
      return denied('WS_CONTEXT_CHANGED');
  }
  if (identityOnly) return JSON.stringify({ supported:true, accountId, conversationKey });
  if (!selectionOnly && (!directJid.test(expectedConversationKey) || canonical(expectedConversationKey) !== canonical(conversationKey)))
    return JSON.stringify({ supported:false, code:'WS_CAPTURE_TARGET_MISMATCH' });
  if (selectionOnly) {
    const selection = window.getSelection?.();
    const text = selection && main.contains(selection.anchorNode) && main.contains(selection.focusNode)
      ? String(selection.toString()).slice(0, 60000) : '';
    return JSON.stringify({ supported:true, accountId, conversationKey, text });
  }
  // Keep the original message for chat. Only a single plain body owned by
  // this incoming bubble may support customer facts. An unlabelled forward
  // banner or reply header also changes the visible text outside that body.
  const foreignContent = 'blockquote, q, [data-testid*="quoted" i], [data-testid*="reply" i], [data-testid*="forwarded" i], [data-icon*="forwarded" i], [aria-label*="forwarded" i], [aria-label*="已转发"], [aria-label*="已轉發"], [data-testid*="preview" i], [data-testid*="contact-card" i], video, audio, figure';
  const isPlainPeerBody = (wrapper, bodyNodes, body) => {
    if (bodyNodes.length !== 1) return false;
    const leaf = bodyNodes[0];
    const bubble = wrapper.closest?.('.message-in') || wrapper.closest?.('[data-id]') || wrapper;
    if (!bubble.contains?.(leaf) || !leaf.getClientRects?.().length || bubble.closest?.(foreignContent) || bubble.querySelector?.(foreignContent)
        || leaf.closest?.('[hidden], [aria-hidden="true"], [inert]')) return false;
    const style = getComputedStyle(leaf);
    if (style.visibility !== 'visible' || style.opacity === '0') return false;
    const compact = text => text.replace(/\s+/gu, ' ').trim();
    const source = compact(body);
    const visible = compact(bubble.innerText || '');
    if (!source || !visible.startsWith(source)) return false;
    const suffix = visible.slice(source.length);
    return !suffix || /^\s*(?:(?:上午|下午|中午|晚上|凌晨)\s*)?\d{1,2}[:：]\d{2}(?:\s*[AP]M)?$/iu.test(suffix);
  };
  const bounded = Boolean(incrementalToken && captureBudget);
  if (bounded && (!Number.isInteger(captureBudget.remainingMessages) || captureBudget.remainingMessages < 0 || captureBudget.remainingMessages > 1000
      || !Number.isInteger(captureBudget.remainingBytes) || captureBudget.remainingBytes < 0 || captureBudget.remainingBytes > 900000
      || !Array.isArray(captureBudget.knownMessageIds) || captureBudget.knownMessageIds.length > 1000
      || captureBudget.knownMessageIds.some(value => typeof value !== 'string' || !value || value.length > 200)))
    return JSON.stringify({ supported:false, code:'WS_VISIBLE_CAPTURE_BUDGET' });
  const known = new Set(bounded ? captureBudget.knownMessageIds : []);
  let remainingMessages = bounded ? captureBudget.remainingMessages : 1000;
  let remainingBytes = bounded ? captureBudget.remainingBytes : 900000;
  let capacityReached = bounded && (remainingMessages === 0 || remainingBytes === 0);
  const messages = [];
  const seen = new Map();
  function previousBubble(row) {
    // WebView 可能把 data-id 放在气泡本身，也可能放在单子节点包装层内。
    let branch = row;
    while (!branch.previousElementSibling && branch.parentElement !== main && branch.parentElement?.childElementCount === 1) {
      branch = branch.parentElement;
    }
    const sibling = branch.previousElementSibling;
    if (!sibling) return null;
    if (sibling.hasAttribute('data-id')) return sibling;
    const ids = sibling.querySelectorAll('[data-id]');
    return ids.length === 1 ? ids[0] : null;
  }
  for (const node of main.querySelectorAll('[data-testid="msg-container"], [data-pre-plain-text]')) {
    const wrapper = node.closest?.('[data-testid="msg-container"], .message-in, .message-out') || node;
    if (wrapper.getClientRects && wrapper.getClientRects().length === 0) continue;
    if (wrapper.closest?.('[hidden], [aria-hidden="true"]')) continue;
    const style = getComputedStyle(wrapper);
    if (style.display === 'none' || style.visibility === 'hidden' || style.visibility === 'collapse' || style.opacity === '0') continue;
    // Determine capacity from the stable ID before reading a new original.
    // Once the budget is exhausted, later bodies remain unobserved.
    const budgetRow = node.closest?.('[data-id]') || wrapper;
    const budgetId = wrapper.getAttribute?.('data-id') || budgetRow.getAttribute?.('data-id') || node.getAttribute?.('data-message-id') || '';
    if (bounded && !known.has(budgetId) && !seen.has(budgetId) && (remainingMessages === 0 || remainingBytes < 256)) { capacityReached = true; break; }
    const bodyNodes = [...(wrapper.querySelectorAll?.('span.selectable-text') || [])];
    const readText = element => String(element.innerText ?? element.textContent ?? '');
    const body = bodyNodes.length ? bodyNodes.map(readText).filter(value => value.trim()).join('\n') : readText(wrapper);
    if (!body.trim()) continue;
    if (bounded && body.length > 128000) {
      if (known.has(budgetId) || seen.has(budgetId)) return JSON.stringify({ supported:false, code:'WS_CAPTURE_MESSAGE_ID_CONFLICT' });
      capacityReached = true; break;
    }
    const preamble = String(node.getAttribute?.('data-pre-plain-text') || wrapper.querySelector?.('[data-pre-plain-text]')?.getAttribute?.('data-pre-plain-text') || '');
    const row = node.closest?.('[data-id]') || wrapper;
    const externalMessageId = wrapper.getAttribute?.('data-id') || row.getAttribute?.('data-id') || node.getAttribute?.('data-message-id') || '';
    if (!externalMessageId || externalMessageId.length > 200 || /\s/.test(externalMessageId) || externalMessageId === conversationKey)
      return JSON.stringify({ supported:false, code:'WS_CAPTURE_MESSAGE_ID_UNRESOLVED' });
    const idDirection = /^(true|false)_([^_]+)_/i.exec(externalMessageId);
    if (idDirection && (!directJid.test(idDirection[2]) || canonical(idDirection[2]) !== canonical(conversationKey)))
      return JSON.stringify({ supported:false, code:'WS_CAPTURE_TARGET_MISMATCH' });
    const isSend = Boolean(wrapper.closest?.('.message-out') || wrapper.matches?.('.message-out'));
    const isReceive = Boolean(wrapper.closest?.('.message-in') || wrapper.matches?.('.message-in'));
    const encoding = idDirection && (idDirection[1].toLowerCase() === 'true' ? 'outgoing' : 'incoming');
    const direction = isSend ? 'outgoing' : isReceive ? 'incoming' : encoding;
    if (!direction || (isSend && isReceive) || (encoding && encoding !== direction))
      return JSON.stringify({ supported:false, code:'WS_CAPTURE_DIRECTION_UNRESOLVED' });
    const directAuthor = direction === 'incoming' && isPlainPeerBody(wrapper, bodyNodes, body);
    const previous = seen.get(externalMessageId);
    if (previous) {
      if (!directAuthor) delete previous.bodyAttribution;
      if (previous.body !== body || previous.direction !== direction)
        return JSON.stringify({ supported:false, code:'WS_CAPTURE_MESSAGE_ID_CONFLICT' });
      continue;
    }
    const directionSource = isSend ? 'class-message-out' : isReceive ? 'class-message-in' : `data-id-${direction}`;
    const message = { externalMessageId, body, direction, directionSource, timestampText:preamble, order:messages.length + 1 };
    if (directAuthor) {
      message.bodyAttribution = 'direct-author';
      // 同一帧内紧邻的两个原生消息行才能证明短答的提问来源。翻页累积顺序不能作证。
      const before = previousBubble(row);
      const beforeId = before?.getAttribute?.('data-id');
      const previousTurn = seen.get(beforeId);
      const precedingTurn = before && seen.get(previousBubble(before)?.getAttribute('data-id'));
      if (row.getAttribute?.('data-id') === externalMessageId && previousTurn?.direction === 'outgoing' &&
          precedingTurn?.direction !== 'outgoing' && !(before.closest?.('.message-out') || before).querySelector?.(foreignContent)) {
        message.previousQuestionExternalId = beforeId;
      }
    }
    if (bounded && !known.has(externalMessageId)) {
      // Shared with WsVisibleCaptureAccumulator.MessageBudgetBytes: every
      // UTF-16 code unit may need six JSON bytes; 256 covers fixed fields/order.
      const cost = 256 + 6 * [externalMessageId, direction, directionSource, body, preamble, message.bodyAttribution || '', message.previousQuestionExternalId || '']
        .reduce((sum, value) => sum + value.length, 0);
      if (cost > remainingBytes) { capacityReached = true; break; }
      remainingBytes -= cost;
      remainingMessages -= 1;
    }
    messages.push(message);
    seen.set(externalMessageId, message);
  }
  return JSON.stringify({ supported:true, collectorRole:'foreground-on-demand', accountId, conversationKey, messages,
    ...(bounded && { capacityReached:capacityReached || remainingMessages === 0 || remainingBytes === 0 }) });
}
""";
    }

    internal static string BuildWsCollectorScript(string accountId)
    {
        var encodedAccount = JsonSerializer.Serialize(accountId);
        return $$"""
(() => {
  // Stop the previous injected collector before installing a new one. Without
  // this hand-off reconnects accumulate observers, timers and wheel handlers.
  try { window.__zhikeStopCapture?.(); } catch {}
  const accountId = {{encodedAccount}};
  const captureSessionId = String(window.__zhikeWsCaptureSession || '');
  // The ordinary collector can inspect the rendered list. Only the dedicated
  // group collector can navigate its virtualized list or visit authorized groups.
  const backgroundCollectorRole = String(window.__zhikeWsCollectorRole || 'background').toLocaleLowerCase() === 'background';
  const groupMonitorOnly = backgroundCollectorRole && window.__zhikeWsCollectorPurpose === 'group-monitor';
  // Honor the engine's own Page Visibility signal even when a retained
  // XAML viewport still has geometry or a host heartbeat is available.
  const dedicatedDocumentHidden = () => groupMonitorOnly && document.visibilityState === 'hidden';
  const hiddenGroupReply = () => ({ supported:false, reason:'collector-document-hidden' });
  const automaticHistoryEnabled = false;
  const inventoryOnly = backgroundCollectorRole && !groupMonitorOnly && !automaticHistoryEnabled;
  const collectibleConversationType = value => !groupMonitorOnly && value === 'direct';
  const groupCatalogJid = /^[a-z0-9._-]{1,195}@g\.us$/i;
  const isDiscoverableGroup = row => row?.conversationType === 'group' && groupCatalogJid.test(String(row.conversationKey || ''));
  const groupRowAdapter = (row, id) => row.discoverySource === 'opened-group' ? 'web-dom-opened-group' : id;
  const groupSummary = row => ({ groupJid:row.conversationKey, conversationKey:row.conversationKey,
    externalId:row.conversationKey, groupName:row.displayName, displayName:row.displayName,
    conversationType:'group', isGroup:true, ...(row.discoverySource ? { discoverySource:row.discoverySource } : {}),
    ...(row.identityEvidence ? { identityEvidence:row.identityEvidence } : {}) });
  const discoveryRows = (rows, adapterId = '') => ({
    conversations:groupMonitorOnly ? [] : rows.filter(row => collectibleConversationType(row.conversationType)),
    excludedConversations:[],
    groupConversations:groupMonitorOnly ? rows.filter(isDiscoverableGroup).map(row => ({ ...groupSummary(row),
      ...(adapterId && row.identityEvidence ? { adapterId:groupRowAdapter(row, adapterId) } : {}) })) : [],
  });
  // Read only the current group pane. Never infer departures from an absent
  // member or a group that was outside the rendered WhatsApp view.
  const groupMonitorState = { profileId:'', intervalSec:45, targets:[], status:'stopped', enabled:false,
    timer:0, seen:new Set(), nextTarget:0, visit:null, positions:new Map(), seekOffsets:new Map(), observations:new Map() };
  const participantRootSelector = '[data-testid="group-participants"], [data-testid="group-participants-list"], [data-testid="group-members-list"]';
  const infoPaneSelector = 'aside, [role="dialog"], [role="region"], [role="complementary"], [data-testid="group-info-drawer"]';
  const participantExcluded = '#pane-side, [data-testid="chat-list"], [role="menu"], [role="listbox"], [contenteditable="true"], blockquote, .message-in, .message-out, [data-testid="msg-container"], [data-testid="conversation-panel-messages"]';
  const infoLabel = /^(?:group info(?:rmation)?|group details|群组信息|群组资料|群聊信息|群組資訊|群組資料)$/iu;
  const memberListLabel = /^(?:(?:[\d,.]+\s*(?:名|位|个|個)?\s*)?(?:群(?:组|組)?)?(?:成员|成員)|(?:[\d,.]+\s+)?(?:group )?(?:participants|members))(?:\s*[（(]?[\d,.]+[)）]?)?$/iu;
  const participantNodeVisible = node => {
    if (!node || node.isConnected === false || node.closest?.('[hidden], [inert], [aria-hidden="true"]')) return false;
    if (node.checkVisibility && !node.checkVisibility({ opacityProperty:true, visibilityProperty:true })) return false;
    if (!node.getBoundingClientRect) return true;
    const rect = node.getBoundingClientRect();
    let left = Math.max(0, rect.left), top = Math.max(0, rect.top);
    let right = Math.min(innerWidth, rect.right), bottom = Math.min(innerHeight, rect.bottom);
    for (let parent = node.parentElement; parent && left < right && top < bottom; parent = parent.parentElement) {
      const style = getComputedStyle(parent);
      if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
      const clip = parent.getBoundingClientRect();
      if (style.overflowX !== 'visible') { left = Math.max(left, clip.left); right = Math.min(right, clip.right); }
      if (style.overflowY !== 'visible') { top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom); }
    }
    return left < right && top < bottom;
  };
  const participantLabel = (node, scope) => {
    const refs = clean(node.getAttribute?.('aria-labelledby'));
    if (!refs) return clean(node.getAttribute?.('aria-label'));
    const labels = refs.split(/\s+/).map(id => document.getElementById(id));
    if (!labels.every(label => scope.contains(label) && participantNodeVisible(label))) return '';
    return clean(labels.map(label => label.innerText).join(' '));
  };
  const participantInfoPane = node => {
    for (let pane = node.closest?.(infoPaneSelector); pane; pane = pane.parentElement?.closest(infoPaneSelector)) {
      if (pane.getAttribute('data-testid') === 'group-info-drawer' || infoLabel.test(participantLabel(pane, pane))) return pane;
      if (pane.matches('[role="dialog"], [aria-modal="true"]')) return null;
    }
    return null;
  };
  const participantPanel = () => {
    const rosters = new Set(document.querySelectorAll(participantRootSelector));
    for (const pane of document.querySelectorAll(infoPaneSelector)) {
      if (participantInfoPane(pane) !== pane) continue;
      for (const list of pane.querySelectorAll('[role="list"], [role="grid"], ul, ol')) {
        if (memberListLabel.test(participantLabel(list, pane))) rosters.add(list);
      }
    }
    return rosters;
  };
  const groupInfoControl = header => {
    const controls = header?.querySelectorAll?.('button, [role="button"]') || [];
    const candidates = [...controls].filter(control => discoveryNodeVisible(control) && !control.closest?.('[role="menu"]')
      && (['group-info','conversation-info-header'].includes(control.getAttribute('data-testid'))
        || infoLabel.test(participantLabel(control, header))));
    return candidates.length === 1 ? candidates[0] : null;
  };
  const participantListForTarget = (target, header, opened) => {
    const rosters = [];
    const control = groupInfoControl(header);
    const controlsId = clean(control?.getAttribute('aria-controls'));
    const controlTargets = controlsId && controlsId.length <= 160 && !/\s/.test(controlsId)
      ? document.querySelectorAll('#' + CSS.escape(controlsId)) : [];
    const controlledPane = controlTargets.length === 1 ? controlTargets[0] : null;
    for (const roster of participantPanel()) {
      if (!participantNodeVisible(roster) || roster.closest?.(participantExcluded)) continue;
      const modal = roster.closest?.('[role="dialog"], [aria-modal="true"]');
      if (modal && participantInfoPane(roster) !== modal) continue;
      let matchesGroup = false, conflict = false;
      for (let owner = roster; owner; owner = owner.parentElement) {
        for (const key of ['data-group-id','data-chat-id','data-conversation-id']) {
          const id = clean(owner.getAttribute?.(key)).toLowerCase();
          if (!id) continue;
          if ((key === 'data-group-id' && /^\d{5,}$/.test(id) ? id + '@g.us' : id) === target.groupJid.toLowerCase()) matchesGroup = true;
          else conflict = true;
        }
      }
      if (conflict) continue;
      const withinFreshPane = opened && opened.header === header && opened.main?.contains(header) && opened.main.contains(roster)
        && roster.matches(participantRootSelector) && !opened.previous.has(roster);
      if (matchesGroup || withinFreshPane || (controlledPane && (controlledPane === roster || controlledPane === participantInfoPane(roster)))) rosters.push(roster);
    }
    // A drawer may have both a machine-labelled wrapper and a semantic member
    // list. Prefer its narrowest roster. Two disjoint matches are ambiguous.
    const inner = rosters.filter(roster => !rosters.some(other => other !== roster && roster.contains(other)));
    return inner.length === 1 ? inner[0] : null;
  };
  const groupMonitorTarget = groupJid => groupMonitorState.targets.find(item => item.enabled
    && item.groupJid.toLowerCase() === String(groupJid || '').toLowerCase()) || null;
  let verifiedMonitorRowLease = null;
  const clearVerifiedMonitorRows = (token = '') => {
    const lease = verifiedMonitorRowLease;
    if (!lease || (token && lease.token !== token)) return;
    verifiedMonitorRowLease = null;
    lease.observer.disconnect();
    lease.container.removeEventListener('scroll', lease.onScroll);
  };
  const monitorRowLeaseCurrent = lease => {
    if (verifiedMonitorRowLease !== lease || window.__zhikeWsCaptureSession !== captureSessionId
        || !groupVerificationOnline() || performance.now() >= lease.expiresAt
        || listContainer() !== lease.container || groupListSide(lease.container) !== lease.side
        || Math.abs(Number(lease.container.scrollTop || 0) - lease.scroll) > 1) return false;
    if (lease.searchWitness && !groupSearchProbeCurrent(lease.searchWitness, '')) return false;
    const state = groupFilterScope(lease.container, lease.side, null, Boolean(lease.searchWitness));
    if (state?.key !== 'groups' || state.bar !== lease.bar || !openedGroupQuorumScope(lease.container)) return false;
    lease.markChanged(lease.observer.takeRecords());
    if (verifiedMonitorRowLease !== lease) return false;
    const rows = rowNodes(lease.container);
    return rows.length === lease.rows.length && rows.every((row, index) => row === lease.rows[index]);
  };
  const rememberVerifiedMonitorRow = (row, jid, { container, side, token, sample, searchWitness }) => {
    if (!groupMonitorOnly || !groupFilterRun?.verifyCandidates || groupFilterRun.token !== token
        || sample?.row !== row || sample.jid !== jid || !groupCatalogJid.test(jid) || !openedGroupQuorumScope(container)) return;
    const candidate = groupVerificationCandidate(row, container);
    if (searchWitness && !groupSearchProbeCurrent(searchWitness, '')) return;
    const state = groupFilterScope(container, side, null, Boolean(searchWitness));
    if (!candidate || (candidate.jid && candidate.jid !== jid) || state?.key !== 'groups') return;
    let lease = verifiedMonitorRowLease;
    if (lease?.token !== token) {
      clearVerifiedMonitorRows();
      const rows = rowNodes(container);
      if (!rows.includes(row) || rows.length > 250) return;
      const rowSet = new Set(rows);
      lease = { token, container, side, bar:state.bar, searchWitness, rows, scroll:Number(container.scrollTop || 0), expiresAt:performance.now() + 10 * 60 * 1000,
        bindings:new Map(), disputed:new Set() };
      lease.onScroll = () => {
        if (Math.abs(Number(container.scrollTop || 0) - lease.scroll) > 1) clearVerifiedMonitorRows(token);
      };
      lease.markChanged = records => {
        for (const record of records) {
          let node = record.target.nodeType === 1 ? record.target : record.target.parentElement;
          while (node && node !== container && !rowSet.has(node)) node = node.parentElement;
          if (!rowSet.has(node)) { clearVerifiedMonitorRows(token); return; }
          for (const [key, binding] of lease.bindings) {
            if (binding.row === node) {
              lease.bindings.delete(key);
              lease.disputed.add(key);
            }
          }
        }
      };
      lease.observer = new MutationObserver(lease.markChanged);
      lease.observer.observe(container, { subtree:true, childList:true, characterData:true, attributes:true,
        attributeFilter:[...groupPeerAttributes, ...groupRowAlternatePeerAttributes, 'data-message-id', 'data-is-group', 'data-chat-type',
          'data-conversation-type', 'data-thread-type', 'data-testid', 'role', 'title', 'hidden', 'aria-hidden', 'aria-label',
          'src', 'srcset', 'href', 'alt', 'style'] });
      verifiedMonitorRowLease = lease;
      container.addEventListener('scroll', lease.onScroll, { passive:true });
    }
    if (!monitorRowLeaseCurrent(lease) || lease.disputed.has(jid)) return;
    const bound = lease.bindings.get(jid);
    if (bound && bound.row !== row) {
      lease.bindings.delete(jid);
      lease.disputed.add(jid);
      return;
    }
    for (const [key, binding] of lease.bindings) {
      if (key !== jid && binding.row === row) {
        lease.bindings.delete(key);
        lease.disputed.add(key);
        lease.disputed.add(jid);
        return;
      }
    }
    lease.bindings.set(jid, { lease, row, control:candidate.control, pane:sample, allowOwnedHeader:sample.ownedHeader === true });
  };
  const verifiedMonitorRow = jid => {
    const lease = verifiedMonitorRowLease;
    if (!lease || !monitorRowLeaseCurrent(lease)) { clearVerifiedMonitorRows(); return null; }
    const binding = lease.bindings.get(jid);
    if (!binding) return null;
    const candidate = groupVerificationCandidate(binding.row, lease.container);
    return candidate?.control === binding.control && (!candidate.jid || candidate.jid === jid) ? binding : null;
  };
  const verifyReopenedMonitorRow = (reopen, jid) => {
    if (verifiedMonitorRow(jid) !== reopen.binding) return null;
    const sample = sampleOpenedGroupProof(reopen.binding.lease.container, reopen.binding.allowOwnedHeader, reopen.binding);
    if (sample?.row !== reopen.binding.row || sample.jid !== jid || !(isFreshOpenedGroupProof(reopen.before, sample)
        || witnessedGroupPaneTransition(reopen.before, sample, reopen.transition))) {
      reopen.sample = null;
      return null;
    }
    const now = Date.now();
    if (!sameOpenedGroupProof(reopen.sample, sample)) {
      Object.assign(reopen, { sample, count:1, firstAt:now, lastAt:now });
      return null;
    }
    if (now - reopen.lastAt >= 100) { reopen.lastAt = now; reopen.count += 1; }
    if (reopen.count < 3 || now - reopen.firstAt < 300) return null;
    reopen.binding.pane = sample;
    return sample;
  };
  const groupMonitorCurrentIdentity = (visit = groupMonitorState.visit) => {
    const unverified = { jid:'', header:null };
    const target = visit?.target;
    const jid = String(target?.groupJid || '').toLowerCase();
    if (window.__zhikeWsCaptureSession !== captureSessionId || !groupCatalogJid.test(jid)
        || !Number.isSafeInteger(target?.targetGrantEpoch) || target.targetGrantEpoch < 1
        || groupMonitorTarget(jid) !== target) return unverified;
    if (visit.reopen) {
      const pane = verifyReopenedMonitorRow(visit.reopen, jid);
      return pane ? { jid, header:pane.header } : unverified;
    }
    const { main, header, headers, owningHeader, groupJid } = currentGroupPaneProof();
    if (!main) {
      verifiedCurrentOpenedGroupMessageQuorum();
      return unverified;
    }
    if (groupJid && groupJid !== jid) return unverified;
    const verifiedPane = () => {
      const exact = verifiedCurrentOpenedGroupMessageQuorum();
      if (exact?.jid === jid) return { jid, header:exact.header };
      // A previously visited row need not be reopened just to verify the
      // same still-selected pane. Recheck the exact witnessed owners and IDs.
      const binding = verifiedMonitorRow(jid);
      if (!binding) return unverified;
      const sample = sampleOpenedGroupProof(binding.lease.container, binding.allowOwnedHeader, binding);
      if (!sameOpenedGroupProof(binding.pane, sample)) return unverified;
      visit.bindingScope = binding.lease.token;
      return { jid, header:sample.header };
    };
    const selected = rowNodes().filter(row => groupRowOwners(row).some(owner =>
      owner.getAttribute('aria-selected') === 'true' || owner.getAttribute('aria-current') === 'true'));
    if (selected.length > 1) return unverified;
    if (selected.length) {
      const binding = groupRowBinding(selected[0]);
      if (binding.direct || binding.groups.size > 1 || (binding.groups.size && !binding.groups.has(jid))) return unverified;
      if (!binding.groups.size) return verifiedPane();
    } else if (!groupJid) return verifiedPane();
    const remotes = currentGroupMessageRemotes(main);
    if (remotes.size && (remotes.size !== 1 || !remotes.has(jid))) return unverified;
    // Without an owning header ID, the selected row or enclosing pane must
    // agree with the live message envelopes and the visible header's group type.
    if (!owningHeader && (!remotes.size || !headers.some(node => conversationTypeFromNode(node).source === 'dom-group')))
      return unverified;
    return { jid, header };
  };
  const groupMonitorEventType = body => {
    const value = clean(body).toLocaleLowerCase();
    // WhatsApp renders join requests and approval states as system rows too.
    // They are not membership changes: do not turn them into `joined` events
    // until the member is actually shown as present in the group.
    if (/(?:申请加入|请求加入|加入申请|等待审核|待审核|审核中|申请中|等待批准|审批中|pending|requested to join|join request|request to join|join approval|awaiting approval|approval pending|被拒绝|拒绝加入|rejected)/i.test(value)) return '';
    if (/(?:\bjoined\b|\badded\b|\bentered\b|加入了群|加入群组|加入群聊|进群|已加入)/i.test(value)) return 'joined';
    if (/(?:\bwas removed\b|\bremoved\b|\bkicked\b|被移出|被移除|移出了群|移除成员)/i.test(value)) return 'removed';
    if (/(?:\bleft\b|\bexited\b|退出群|退群|离开了群|离开群组)/i.test(value)) return 'left';
    return '';
  };
  const groupMonitorMemberIdentity = (node, fields) => {
    const ids = new Set();
    const phones = new Set();
    const canonicalPhone = value => value.replace(/^00/, '').replace(/^91(?=\d{10}$)/, '');
    for (const current of fields || [node, ...(node?.querySelectorAll?.('[data-member-id], [data-participant], [data-jid], [data-phone]') || [])]) {
      for (const key of ['data-member-id','data-participant','data-jid']) {
        const value = clean(current?.getAttribute?.(key));
        const numeric = /^(\d{8,15})(?:(?::\d{1,6})?@(?:s\.whatsapp\.net|c\.us))?$/i.exec(value);
        if (numeric) {
          const phone = canonicalPhone(numeric[1]);
          if (phone.length >= 8) ids.add(phone);
        } else if (/^\d{5,25}@lid$/i.test(value)) {
          ids.add(value.toLowerCase());
        } else if (/^[a-z]{2}\.(?:ENT\.)?[a-z0-9]{1,128}$/i.test(value)) {
          ids.add(value);
        }
      }
      const phone = clean(current?.getAttribute?.('data-phone'));
      const digits = canonicalPhone(phone.replace(/\D/g, ''));
      if (/^\+?[\d ().-]+$/.test(phone) && digits.length >= 8 && digits.length <= 15) phones.add(digits);
    }
    if (ids.size !== 1) return { value:'', phone:'' };
    const value = [...ids][0];
    if (!/^\d{8,15}$/.test(value)) return { value, phone:'' };
    if (phones.size && (phones.size !== 1 || !phones.has(value))) return { value:'', phone:'' };
    return { value, phone:value };
  };
  const groupMonitorHash = value => { let hash = 2166136261; for (const char of String(value || '')) { hash ^= char.codePointAt(0); hash = Math.imul(hash, 16777619); } return (hash >>> 0).toString(36); };
  const rosterFieldSelector = '[data-member-id], [data-participant], [data-jid], [data-phone]';
  const participantRowSelector = '[role="listitem"], [role="row"], li, [data-testid="participant-row"], [data-testid="member-row"]';
  const memberFieldOwner = (field, roster) => {
    if (!participantNodeVisible(field) || field.closest?.('a, [role="link"], [role="menu"], blockquote, [data-testid="contact-card"]')) return null;
    const list = field.parentElement?.closest('[role="list"], [role="grid"], ul, ol');
    if (list && list !== roster && roster.contains(list)) {
      if (roster.matches('[role="list"], [role="grid"], ul, ol') || list.parentElement?.closest(participantRowSelector)) return null;
      const label = participantLabel(list, participantInfoPane(list) || roster);
      if (label && !memberListLabel.test(label)) return null;
    }
    const row = field.closest?.(participantRowSelector);
    if (row && roster.contains(row)) {
      const parentRow = row.parentElement?.closest(participantRowSelector);
      return parentRow && roster.contains(parentRow) ? null : row;
    }
    // Older roster layouts render a member as an unlabelled direct child.
    let owner = field;
    while (owner.parentElement && owner.parentElement !== roster) owner = owner.parentElement;
    return owner;
  };
  const groupMonitorMemberRows = roster => {
    const rows = new Map();
    for (const field of roster?.querySelectorAll?.(rosterFieldSelector) || []) {
      const row = memberFieldOwner(field, roster);
      if (!row) continue;
      if (!rows.has(row)) rows.set(row, []);
      rows.get(row).push(field);
    }
    return rows;
  };
  const memberDescription = (row, roster) => {
    const labels = selector => [...(row.querySelectorAll?.(selector) || [])]
      .filter(field => memberFieldOwner(field, roster) === row)
      .map(field => clean(field.innerText || field.getAttribute('aria-label')));
    const names = new Set(labels('[data-testid="participant-name"], [data-testid="member-name"], [data-testid="cell-frame-title"]')
      .filter(value => value && value.length <= 120));
    const roles = new Set();
    for (const label of labels('[data-testid="participant-role"], [data-testid="member-role"], [data-testid="group-admin"], [data-testid="group-owner"]')) {
      if (/^(?:group admin|admin|群组管理员|群組管理員|管理员|管理員)$/iu.test(label)) roles.add('admin');
      if (/^(?:group owner|owner|群主|群组所有者|群組擁有者)$/iu.test(label)) roles.add('owner');
      if (/^(?:group member|member|群成员|群成員|成员|成員)$/iu.test(label)) roles.add('member');
    }
    return { ...(names.size === 1 ? { memberName:[...names][0] } : {}), ...(roles.size === 1 ? { memberRole:[...roles][0] } : {}) };
  };
  const collectGroupMonitorEvents = (identity, roster, passiveSeen = null) => {
    const target = groupMonitorTarget(identity.jid);
    const events = new Map();
    let readableMembers = false, readableEvents = false;
    const observedAt = new Date().toISOString();
    const add = (member, type, sourceKey, eventAt = '') => {
      if (!member.value || !sourceKey) return;
      if (type === 'observed') readableMembers = true;
      else readableEvents = true;
      if (events.size >= 200) return;
      const sourceEventId = 'wsg-' + groupMonitorHash([identity.jid, member.value, type, sourceKey].join('|'));
      if (groupMonitorState.seen.has(sourceEventId) || passiveSeen?.has(sourceEventId)) return;
      events.set(sourceEventId, { profileId:groupMonitorState.profileId, targetId:target.targetId,
        groupJid:identity.jid, memberId:member.value, memberPhone:member.phone, type,
        eventAt, observedAt, sourceEventId, ...(type === 'observed' ? member.description : {}), confidence:member.phone ? 0.92 : 0.82, source:'ws-native-group-monitor' });
    };
    const systemRows = passiveSeen ? [] : document.querySelectorAll('#main [data-testid*="notification" i], #main [data-testid*="system" i]');
    for (const node of systemRows) {
      if (!discoveryNodeVisible(node) || node.closest?.('blockquote, [data-testid*="quoted" i], [data-testid*="reply-preview" i]')) continue;
      const type = groupMonitorEventType(text(node));
      if (!type) continue;
      const explicitId = clean(node.getAttribute?.('data-event-id') || node.getAttribute?.('data-id') || '');
      const sourceTime = clean(node.querySelector?.('time[datetime]')?.getAttribute?.('datetime') || node.getAttribute?.('data-timestamp') || '');
      const parsedTime = /^\d{10,13}$/.test(sourceTime)
        ? Number(sourceTime) * (sourceTime.length === 10 ? 1000 : 1) : (/^\d{4}-\d{2}-\d{2}T/.test(sourceTime) ? Date.parse(sourceTime) : NaN);
      const eventAt = Number.isFinite(parsedTime) && parsedTime > 0 && parsedTime < 8640000000000000 ? new Date(parsedTime).toISOString() : '';
      if (!eventAt || !Number.isFinite(target.createdAt) || parsedTime < target.createdAt) continue;
      add(groupMonitorMemberIdentity(node), type, explicitId || eventAt, eventAt);
    }
    // Re-observe still-visible members on a bounded cadence so changes to the
    // local exclusion list are respected. Timestamped system IDs stay stable.
    const observationWindow = Math.floor(Date.now() / (5 * 60 * 1000));
    for (const [row, fields] of groupMonitorMemberRows(roster)) {
      const member = groupMonitorMemberIdentity(row, fields);
      if (member.value) {
        member.description = memberDescription(row, roster);
        add(member, 'observed', `visible-member:${observationWindow}`);
      }
    }
    return { events:[...events.values()], coverage:readableMembers ? 'rendered-members' : readableEvents ? 'rendered-events-only' : 'no-readable-members' };
  };
  window.__zhikeWsAcknowledgeGroupEvents = ids => {
    for (const id of (Array.isArray(ids) ? ids : [])) groupMonitorState.seen.add(id);
    if (groupMonitorState.seen.size > 10000)
      groupMonitorState.seen = new Set([...groupMonitorState.seen].slice(-5000));
  };
  const observationKey = target => JSON.stringify([target.targetId, target.groupJid.toLowerCase(), target.targetGrantEpoch]);
  const recordGroupCoverage = (target, coverage) => {
    const key = observationKey(target);
    const prior = groupMonitorState.observations.get(key);
    const membersRead = coverage === 'rendered-members';
    const lastObservedAt = membersRead || coverage === 'rendered-events-only' ? new Date().toISOString() : prior?.lastObservedAt || '';
    groupMonitorState.observations.set(key, { coverage, lastObservedAt,
      lastMemberObservedAt:membersRead ? lastObservedAt : prior?.lastMemberObservedAt || '' });
  };
  const groupMonitorStatus = () => ({
    status:groupMonitorState.status,
    targetCount:groupMonitorState.targets.length,
    capacity:500, configuredTargetCount:groupMonitorState.targets.length,
    scheduledTargetCount:groupMonitorState.enabled && groupMonitorState.status === 'running'
      ? groupMonitorState.targets.filter(target => target.enabled && groupCatalogJid.test(target.groupJid.toLowerCase())
        && Number.isSafeInteger(target.targetGrantEpoch) && target.targetGrantEpoch > 0).length : 0,
    intervalSec:groupMonitorState.intervalSec,
    targets:groupMonitorState.targets.map(target => ({ targetId:target.targetId, groupJid:target.groupJid, targetGrantEpoch:target.targetGrantEpoch,
      coverage:'not-observed', lastObservedAt:'', lastMemberObservedAt:'', ...groupMonitorState.observations.get(observationKey(target)) })),
  });
  let visibleRosterWatch = null;
  const stopVisibleRosterWatch = () => {
    const watch = visibleRosterWatch;
    visibleRosterWatch = null;
    if (!watch) return;
    watch.observer.disconnect();
    if (watch.task) cancelCollectorTask(watch.task);
  };
  const watchVisibleRoster = (roster, refresh) => {
    stopVisibleRosterWatch();
    if (!roster?.isConnected || typeof MutationObserver !== 'function') return;
    const watch = { observer:null, task:0 };
    watch.observer = new MutationObserver(() => {
      if (visibleRosterWatch !== watch || watch.task) return;
      watch.task = scheduleCollectorTask(() => {
        watch.task = 0;
        if (visibleRosterWatch === watch && !refresh()) stopVisibleRosterWatch();
      }, 500);
    });
    visibleRosterWatch = watch;
    watch.observer.observe(roster, { subtree:true, childList:true, attributes:true,
      attributeFilter:['data-member-id','data-participant','data-jid','data-id','data-phone',
        'data-group-id','aria-hidden','hidden','role','aria-label','data-testid','class','style','href'] });
  };
  const groupMonitorTick = () => {
    if (!groupMonitorOnly) return { supported:false, reason:'group-monitor-only' };
    if (dedicatedDocumentHidden()) return hiddenGroupReply();
    if (!groupMonitorState.enabled || groupMonitorState.status !== 'running' || window.__zhikeWsCaptureSession !== captureSessionId
        || groupMonitorState.visit || allScan || groupFilterRun)
      return { supported:true, ...groupMonitorStatus() };
    const targets = groupMonitorState.targets.filter(target => target.enabled && groupCatalogJid.test(target.groupJid.toLowerCase())
      && Number.isSafeInteger(target.targetGrantEpoch) && target.targetGrantEpoch > 0);
    if (!targets.length) return { supported:true, ...groupMonitorStatus() };
    stopVisibleRosterWatch();
    const target = targets[groupMonitorState.nextTarget++ % targets.length];
    const visit = { target, restoreList:null };
    groupMonitorState.visit = visit;
    const ownsVisit = () => groupMonitorState.visit === visit && groupMonitorState.enabled
      && window.__zhikeWsCaptureSession === captureSessionId
      && groupMonitorTarget(target.groupJid) === target;
    const destinationMatches = () => groupMonitorCurrentIdentity().jid.toLowerCase() === target.groupJid.toLowerCase();
    const finish = (coverage, restoreList = true) => {
      if (!ownsVisit()) return;
      recordGroupCoverage(target, coverage);
      groupMonitorState.visit = null;
      if (restoreList) visit.restoreList?.();
    };
    const active = () => {
      if (!ownsVisit()) return false;
      if (groupVerificationOnline()) return true;
      // A disconnected or signed-out page may still paint the prior roster.
      // Retire this visit without navigating or recording fresh presence.
      finish('group-not-verified', false);
      return false;
    };
    if (!active()) return { supported:true, ...groupMonitorStatus() };
    const groupRoster = header => participantListForTarget(target, header, visit.opened);
    const postEvents = events => {
      const monitorBindingToken = visit.reopen?.binding.lease.token || visit.bindingScope;
      if (events.length && window.chrome?.webview)
        window.chrome.webview.postMessage(JSON.stringify({ type:'zhike.ws.capture', accountId, captureSessionId, targetGrantEpoch: target.targetGrantEpoch,
          capturedAt:new Date().toISOString(), collectorRole:'background', groupEvents:events,
          ...(monitorBindingToken ? { monitorBindingToken } : {}) }));
    };
    const observe = knownIdentity => {
      if (!active()) return;
      const identity = knownIdentity ?? groupMonitorCurrentIdentity();
      if (identity.jid !== groupJid) return finish('group-not-verified');
      const roster = groupRoster(identity.header);
      const { events, coverage } = collectGroupMonitorEvents(identity, roster);
      postEvents(events);
      finish(coverage);
      if (!roster) return;
      // A passive observation stays with this exact target, pane and grant.
      // Navigation and retries remain the responsibility of the normal poll.
      const sentHere = new Set(events.filter(event => event.type === 'observed').map(event => event.sourceEventId));
      watchVisibleRoster(roster, () => {
        if (groupMonitorState.visit || groupFilterRun || allScan || !groupMonitorState.enabled
            || groupMonitorState.status !== 'running' || !roster.isConnected || dedicatedDocumentHidden()
            || window.__zhikeWsCollectorRole !== 'background' || window.__zhikeWsCollectorPurpose !== 'group-monitor'
            || window.__zhikeWsCaptureSession !== captureSessionId || groupMonitorTarget(groupJid) !== target
            || !groupVerificationOnline()) return false;
        const current = groupMonitorCurrentIdentity(visit);
        if (current.jid !== groupJid || current.header !== identity.header || groupRoster(current.header) !== roster) return false;
        const delta = collectGroupMonitorEvents(current, roster, sentHere);
        if (delta.events.length) {
          postEvents(delta.events);
          for (const event of delta.events) sentHere.add(event.sourceEventId);
          // Keep transient delivery suppression bounded. SQLite's event key
          // and the normal acknowledgement path handle later redelivery.
          while (sentHere.size > 2000) sentHere.delete(sentHere.values().next().value);
        }
        if (delta.coverage === 'rendered-members') recordGroupCoverage(target, delta.coverage);
        // The next scheduled poll replays unacknowledged deliveries.
        return true;
      });
    };
    const observeDestination = (retries = 2) => {
      if (!active()) return;
      const identity = groupMonitorCurrentIdentity();
      if (identity.jid !== groupJid) {
        if (retries > 0) scheduleCollectorTask(() => observeDestination(retries - 1), 600);
        else finish('group-not-verified');
        return;
      }
      if (groupRoster(identity.header)) return observe(identity);
      const { header } = identity;
      const control = groupInfoControl(header);
      if (typeof control?.click !== 'function' || control.getAttribute('aria-expanded') === 'true') return observe(identity);
      // A drawer without an ID relationship is attributable only when the
      // exact verified chat mounts a new roster under its own pane.
      visit.opened = { header, main:header.closest?.('#main'), previous:new Set(document.querySelectorAll(participantRootSelector)) };
      try { control.click(); }
      catch { return observe(); }
      scheduleCollectorTask(observe, 600);
    };
    const groupJid = target.groupJid.toLowerCase();
    const reopenVerifiedTarget = () => {
      const binding = verifiedMonitorRow(groupJid);
      const before = binding && snapshotOpenedGroupMessagePane(true);
      if (!active() || !before || before.jid === groupJid) return false;
      const transition = captureGroupPaneTransition(binding.lease.container, binding.row, before);
      visit.reopen = { binding, before, transition, sample:null, count:0, firstAt:0, lastAt:0 };
      try { binding.control.click(); }
      catch { finish('group-not-verified'); return true; }
      scheduleCollectorTask(observeDestination, 400);
      return true;
    };
    const findTarget = container => readRows(container).find(item => isDiscoverableGroup(item) && item.conversationKey === groupJid);
    const openTarget = row => {
      if (!active()) return false;
      const node = row?.__node;
      if (!node || !discoveryNodeVisible(node) || conversationIdentityFromRow(node).toLowerCase() !== groupJid) return false;
      // A restored grant can open a known peer without a prior verification visit.
      // A click on its gridcell does not reach a handler on the nested chat button.
      let control;
      if (node.querySelector?.(`:scope :is(${groupRowActionSelector}, ${groupRovingChatActionSelector}) [data-testid="cell-frame-title"]`)) {
        const candidate = groupVerificationCandidate(node, listContainer());
        if (!candidate || candidate.jid !== groupJid) return false;
        control = candidate.control;
      } else {
        control = node.querySelector?.('[role="gridcell"], [data-testid="cell-frame-container"], [tabindex="0"]') || node;
      }
      if (typeof control.click !== 'function') return false;
      try { control.click(); }
      catch { return false; }
      scheduleCollectorTask(observeDestination, 400);
      return true;
    };
    if (destinationMatches()) observeDestination();
    else if (sampleOpenedGroupMessageQuorum()?.jid === groupJid) {
      // A possible already-open destination needs the shared stability proof
      // before any member read. Wait here without changing the selected chat.
      scheduleCollectorTask(observeDestination, 400);
    } else if (!reopenVerifiedTarget()) {
      const container = listContainer();
      if (container && !openTarget(findTarget(container))) {
        const initial = Number(container.scrollTop || 0);
        const filter = groupFilterState(container)?.key || '';
        const currentList = () => listContainer() === container && discoveryNodeVisible(container)
          && (groupFilterState(container)?.key || '') === filter;
        const maxOffset = () => Math.max(0, Number(container.scrollHeight || 0) - Number(container.clientHeight || 0));
        const prior = groupMonitorState.seekOffsets.get(target.targetId);
        const start = prior?.container === container && prior.filter === filter && prior.grant === target.targetGrantEpoch
          ? Math.min(maxOffset(), prior.offset) : 0;
        const hint = groupMonitorState.positions.get(groupJid);
        let hinted = start === 0 && Number.isFinite(hint) && hint > 0 && hint <= maxOffset() && Math.abs(hint - initial) > 1;
        let expectedTop = initial;
        let windows = 0, bottomSamples = 0;
        const deadline = Date.now() + 10000;
        const move = top => {
          try {
            container.scrollTop = top;
            expectedTop = Number(container.scrollTop || 0);
            container.dispatchEvent(new Event('scroll', { bubbles:true }));
            return true;
          } catch { return false; }
        };
        const scrollStillOwned = () => currentList() && Math.abs(Number(container.scrollTop || 0) - expectedTop) <= 1;
        visit.restoreList = () => { if (scrollStillOwned() && Math.abs(expectedTop - initial) > 1) move(initial); };
        const seek = () => {
          if (!active()) return;
          if (!scrollStillOwned()) return finish('target-not-visible');
          if (openTarget(findTarget(container))) {
            groupMonitorState.positions.set(groupJid, expectedTop);
            groupMonitorState.seekOffsets.delete(target.targetId);
            return;
          }
          if (hinted) {
            hinted = false;
            if (move(start)) return scheduleCollectorTask(seek, 350);
            return finish('target-not-visible');
          }
          const max = maxOffset();
          const next = Math.min(max, expectedTop + Math.max(1, Math.floor(Number(container.clientHeight || 0) * 0.8)));
          if (max - expectedTop <= 1) {
            if (++bottomSamples < 2) return scheduleCollectorTask(seek, 350);
            groupMonitorState.seekOffsets.delete(target.targetId);
            return finish('target-not-visible');
          }
          bottomSamples = 0;
          if (++windows >= 24 || Date.now() >= deadline) {
            groupMonitorState.seekOffsets.set(target.targetId, { container, filter, grant:target.targetGrantEpoch, offset:next });
            return finish('target-not-visible');
          }
          if (move(next)) scheduleCollectorTask(seek, 350);
          else finish('target-not-visible');
        };
        const first = hinted ? hint : start;
        if (maxOffset() <= 1 || !currentList() || !move(first)) finish('target-not-visible');
        else scheduleCollectorTask(seek, 350);
      } else if (!container) finish('target-not-visible');
    }
    return { supported:true, ...groupMonitorStatus() };
  };
  const scheduleGroupMonitorTick = () => {
    if (!groupMonitorState.enabled || groupMonitorState.status !== 'running') return;
    if (groupMonitorState.timer) cancelCollectorTask(groupMonitorState.timer);
    groupMonitorState.timer = scheduleCollectorTask(() => { groupMonitorState.timer = 0; groupMonitorTick(); scheduleGroupMonitorTick(); }, Math.max(15000, groupMonitorState.intervalSec * 1000));
  };
  window.__zhikeWsConfigureGroupMonitor = config => {
    if (!groupMonitorOnly) return { supported:false, reason:'group-monitor-only' };
    const source = config && typeof config === 'object' ? config : {};
    const requestedTargets = Array.isArray(source.targets) ? source.targets : [];
    if (requestedTargets.filter(item => item?.enabled !== false).length > 500) return { supported:false, reason:'group-monitor-target-limit', code:'GROUP_MONITOR_TARGET_LIMIT', capacity:500 };
    stopVisibleRosterWatch();
    const newProfile = clean(source.profileId).slice(0, 160);
    if (newProfile !== groupMonitorState.profileId) {
      groupMonitorState.observations.clear();
      groupMonitorState.seen.clear();
      groupMonitorState.nextTarget = 0;
      groupMonitorState.seekOffsets.clear();
    }
    groupMonitorState.visit = null;
    groupMonitorState.profileId = newProfile;
    groupMonitorState.intervalSec = Math.max(15, Math.min(3600, Number(source.intervalSec) || 45));
    groupMonitorState.targets = requestedTargets
      .map(item => ({ targetId:clean(item?.targetId).slice(0, 160), groupJid:clean(item?.groupJid).slice(0, 240),
        createdAt:Date.parse(clean(item?.createdAt)), targetGrantEpoch:Number(item?.targetGrantEpoch || 0), enabled:item?.enabled !== false }))
      .filter(item => item.targetId && /@g\.us$/i.test(item.groupJid));
    const activeGrants = new Set(source.enabled === false ? [] : groupMonitorState.targets.filter(item => item.enabled).map(observationKey));
    for (const key of groupMonitorState.observations.keys()) {
      if (!activeGrants.has(key)) groupMonitorState.observations.delete(key);
    }
    if (source.enabled === false || !groupMonitorState.targets.some(item => item.enabled)) window.__zhikeWsGroupMonitorPause();
    return { supported:true, configured:groupMonitorState.targets.length, status:groupMonitorState.status };
  };
  window.__zhikeWsGroupMonitorStart = () => {
    if (!groupMonitorOnly || !groupMonitorState.profileId || !groupMonitorState.targets.some(item => item.enabled))
      return { supported:false, reason:'configured-target-required' };
    groupMonitorState.enabled = true;
    groupMonitorState.status = 'running';
    if (groupMonitorState.timer) cancelCollectorTask(groupMonitorState.timer);
    groupMonitorState.timer = scheduleCollectorTask(() => {
      groupMonitorState.timer = 0;
      groupMonitorTick();
      scheduleGroupMonitorTick();
    }, 250);
    return { supported:true, status:'running' };
  };
  window.__zhikeWsGroupMonitorPause = () => { stopVisibleRosterWatch(); groupMonitorState.enabled = false; groupMonitorState.visit = null; groupMonitorState.status = 'paused'; if (groupMonitorState.timer) { cancelCollectorTask(groupMonitorState.timer); groupMonitorState.timer = 0; } return { supported:groupMonitorOnly, status:groupMonitorState.status }; };
  window.__zhikeWsGroupMonitorStop = () => { window.__zhikeWsGroupMonitorPause(); groupMonitorState.status = 'stopped'; return { supported:groupMonitorOnly, status:groupMonitorState.status }; };
  window.__zhikeWsGroupMonitorTick = groupMonitorTick;
  // WebView2 may stop delivering requestAnimationFrame and heavily throttle
  // page-owned timers while the desktop window is hidden or minimized. Keep
  // collector scheduling private: normal rendering uses paint frames, while
  // the native heartbeat can drain due tasks without replacing window APIs.
  const collectorTasks = new Map();
  let collectorTaskSequence = 0;
  const scheduleCollectorTask = (callback, delay = 0) => {
    const id = ++collectorTaskSequence;
    const wait = Math.max(0, Number(delay) || 0);
    const entry = { id, due:Date.now() + wait, timer:0, callback, run:null };
    entry.run = () => {
      if (collectorTasks.get(id) !== entry || dedicatedDocumentHidden()) return;
      try { callback(); }
      finally { if (collectorTasks.get(id) === entry) collectorTasks.delete(id); }
    };
    collectorTasks.set(id, entry);
    try { entry.timer = setTimeout(entry.run, wait); } catch {}
    return id;
  };
  const cancelCollectorTask = id => {
    const entry = collectorTasks.get(id);
    if (!entry) return;
    collectorTasks.delete(id);
    try { clearTimeout(entry.timer); } catch {}
  };
  const cancelAllCollectorTasks = () => {
    for (const entry of collectorTasks.values()) { try { clearTimeout(entry.timer); } catch {} }
    collectorTasks.clear();
  };
  const drainDueCollectorTasks = (limit = 24) => {
    if (dedicatedDocumentHidden()) return 0;
    let drained = 0;
    while (drained < limit) {
      const now = Date.now();
      const next = [...collectorTasks.values()].filter(entry => entry.due <= now).sort((a, b) => a.due - b.due || a.id - b.id)[0];
      if (!next) break;
      next.run();
      drained += 1;
    }
    return drained;
  };
  const scheduleCollectorPaint = callback => {
    let settled = false;
    let fallbackTask = 0;
    const once = () => {
      if (settled || !collectorTasks.has(fallbackTask) || dedicatedDocumentHidden()) return;
      settled = true;
      cancelCollectorTask(fallbackTask);
      callback();
    };
    fallbackTask = scheduleCollectorTask(once, 250);
    try { requestAnimationFrame(() => requestAnimationFrame(once)); } catch {}
    return fallbackTask;
  };
  const clean = value => String(value ?? '').replace(/\s+/g, ' ').trim();
  const text = node => clean(node?.innerText || node?.textContent || '');
  const rawText = node => String(node?.innerText ?? node?.textContent ?? '');
  const messageBodyText = wrapper => {
    let blocks = [];
    try { blocks = [...(wrapper?.querySelectorAll?.('span.selectable-text') || [])]; } catch {}
    const topLevel = blocks.filter(node => !node?.parentElement?.closest?.('span.selectable-text'));
    const values = topLevel.map(rawText).filter(value => value.trim().length > 0);
    return values.length ? values.join('\n') : rawText(wrapper);
  };
  const HISTORY_BODY_LIMIT = 128000;
  const encodedJsonSize = payload => {
    const value = typeof payload === 'string' ? payload : JSON.stringify(payload);
    try { return typeof TextEncoder === 'function' ? new TextEncoder().encode(value).byteLength : value.length * 3; }
    catch { return value.length * 3; }
  };
  const rowSelectors = [
    '#pane-side [role="listitem"]', '[data-testid="chat-list"] [role="row"]',
    '[data-testid="chatlist"] [role="row"]', '[aria-label*="Chat list"] [role="row"]',
    '[aria-label*="聊天列表"] [role="row"]', '[role="grid"] [role="row"]',
    '[role="listitem"]', '[data-testid="cell-frame-container"]',
    '#pane-side [data-jid][tabindex], #pane-side [data-chat-id][tabindex], #pane-side [data-group-id][tabindex]',
    '[data-testid="chat-list"] [data-jid][tabindex], [data-testid="chat-list"] [data-chat-id][tabindex], [data-testid="chat-list"] [data-group-id][tabindex]',
    '[data-testid="chatlist"] [data-jid][tabindex], [data-testid="chatlist"] [data-chat-id][tabindex], [data-testid="chatlist"] [data-group-id][tabindex]'
  ];
  const scopedRowSelectors = [
    '[role="listitem"]', '[role="row"]', '[data-testid="cell-frame-container"]',
    '[data-jid][tabindex]', '[data-chat-id][tabindex]', '[data-group-id][tabindex]'
  ];
  const groupListRowSelectors = [...scopedRowSelectors, '[data-testid="chat-list-item"]', '[data-testid="chat-row"]', '[role="gridcell"]'];
  const groupListRowSelector = groupListRowSelectors.join(', ');
  const chatListAnchors = '#pane-side, [data-testid="chat-list"], [data-testid="chatlist"]';
  const listSelector = groupMonitorOnly
    ? chatListAnchors + ', [aria-label="Chat list" i], [aria-label="聊天列表"], [aria-label="聊天清單"]'
    : chatListAnchors + ', [aria-label="Chat list"], [aria-label="聊天列表"], [role="grid"]';
  const discoveryNodeVisible = node => {
    if (!node || node.isConnected === false || node.closest?.('[hidden], [aria-hidden="true"], [role="dialog"], [aria-modal="true"]')) return false;
    if (node.getClientRects && !node.getClientRects().length) return false;
    const style = typeof getComputedStyle === 'function' ? getComputedStyle(node) : null;
    return !style || (style.display !== 'none' && style.visibility !== 'hidden' && style.visibility !== 'collapse' && style.opacity !== '0');
  };
  const listContainer = () => {
    const candidates = [], seen = new Set();
    const add = node => {
      if (!node || seen.has(node) || (groupMonitorOnly && (!discoveryNodeVisible(node) || node.closest?.('#main')))) return;
      seen.add(node); candidates.push(node);
    };
    try { for (const node of document.querySelectorAll(listSelector)) add(node); } catch {}
    if (!candidates.length) { try { add(document.querySelector(listSelector)); } catch {} }
    // A nested widget can be scrollable without owning the conversation rows.
    for (const root of [...candidates]) {
      if (!root.querySelectorAll) continue;
      const descendants = ['[role="grid"]', '[data-testid="chat-list"]', '[data-testid="chatlist"]'];
      if (groupMonitorOnly) descendants.push('[role="list"]');
      for (const selector of descendants) {
        try {
          for (const node of root.querySelectorAll(selector)) {
            if (groupMonitorOnly && node.closest?.(groupListRowSelector)) continue;
            add(node);
          }
        } catch {}
      }
    }
    const depth = node => { let value = 0, parent = node?.parentElement; while (parent && value < 32) { value += 1; parent = parent.parentElement; } return value; };
    const scrollable = candidates.filter(node => Number(node.scrollHeight || 0) > Number(node.clientHeight || 0) + 4);
    scrollable.sort((left, right) => depth(right) - depth(left));
    if (!groupMonitorOnly) return scrollable[0] || candidates[0] || null;
    const containsRows = node => Array.from(node.querySelectorAll?.(groupListRowSelector) || []).some(discoveryNodeVisible);
    return scrollable.find(containsRows) || candidates.find(containsRows) || scrollable[0] || candidates[0] || null;
  };
  const compactId = value => { let hash = 2166136261; for (const char of String(value || '')) { hash ^= char.codePointAt(0); hash = Math.imul(hash, 16777619); } return `row-${(hash >>> 0).toString(36)}`; };
  const isMessagePaneBoundary = node => {
    const testId = clean(node?.getAttribute?.('data-testid') || '').toLowerCase();
    return node?.id === 'main' || ['conversation-panel-messages', 'conversation-panel-body', 'conversation-panel-wrapper'].includes(testId);
  };
  const directionStructureSignal = (node, depth) => {
    const closed = (value, allowed, fallback) => allowed.includes(value) ? value : fallback;
    const icon = name => {
      try { return Boolean(node?.matches?.(`[data-icon="${name}"]`) || node?.querySelector?.(`[data-icon="${name}"]`)); } catch { return false; }
    };
    const colorChannels = value => {
      const raw = clean(value).toLowerCase();
      const rgb = raw.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(0|1|0?\.\d+))?\s*\)$/i);
      if (rgb) return [Math.max(0, Math.min(255, Number(rgb[1]) || 0)), Math.max(0, Math.min(255, Number(rgb[2]) || 0)), Math.max(0, Math.min(255, Number(rgb[3]) || 0)), Math.max(0, Math.min(255, Math.round(Number(rgb[4] ?? 1) * 255)))];
      const hex = raw.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
      if (!hex) return [0,0,0,0];
      const expanded = hex[1].length === 3 ? [...hex[1]].map(char => char + char).join('') : hex[1];
      return [Number.parseInt(expanded.slice(0,2),16), Number.parseInt(expanded.slice(2,4),16), Number.parseInt(expanded.slice(4,6),16), 255];
    };
    const tag = closed(String(node?.tagName || '').toLowerCase(), ['div','span','li','article','section','main'], 'other');
    const role = closed(clean(node?.getAttribute?.('role') || '').toLowerCase(), ['row','gridcell','listitem','presentation','application','button','group'], 'none');
    const hasOut = Boolean(node?.classList?.contains?.('message-out'));
    const hasIn = Boolean(node?.classList?.contains?.('message-in'));
    const classDirection = hasOut && hasIn ? 'both' : hasOut ? 'out' : hasIn ? 'in' : 'none';
    const rawId = clean(node?.getAttribute?.('data-id') || node?.getAttribute?.('data-message-id') || '');
    const dataPrefix = /^true_/i.test(rawId) ? 'true' : /^false_/i.test(rawId) ? 'false' : rawId ? 'other' : 'none';
    let align = 'none', bg = [0,0,0,0], outBg = [0,0,0,0], inBg = [0,0,0,0];
    try {
      const style = globalThis.getComputedStyle?.(node);
      const rawAlign = clean(style?.alignSelf || style?.textAlign || '').toLowerCase();
      align = closed(rawAlign, ['left','right','start','end','center','normal','auto','stretch','self-start','self-end','flex-start','flex-end'], rawAlign ? 'other' : 'none');
      bg = colorChannels(style?.backgroundColor || '');
      outBg = colorChannels(style?.getPropertyValue?.('--outgoing-background') || '');
      inBg = colorChannels(style?.getPropertyValue?.('--incoming-background') || '');
    } catch {}
    return {
      depth, tag, role, classDirection, dataPrefix, align,
      hasMsgCheck:icon('msg-check'), hasMsgDblcheck:icon('msg-dblcheck'), hasMsgTime:icon('msg-time'), hasTailOut:icon('tail-out'), hasTailIn:icon('tail-in'),
      bgR:bg[0], bgG:bg[1], bgB:bg[2], bgA:bg[3], outBgR:outBg[0], outBgG:outBg[1], outBgB:outBg[2], outBgA:outBg[3], inBgR:inBg[0], inBgG:inBg[1], inBgB:inBg[2], inBgA:inBg[3],
    };
  };
  const directionStructureSignals = node => {
    const result = [];
    let current = node;
    for (let depth = 0; current && depth < 12; depth += 1) {
      result.push(directionStructureSignal(current, depth));
      if (isMessagePaneBoundary(current)) break;
      current = current.parentElement;
    }
    return result;
  };
  let lastDirectionDiagnosticAt = 0;
  const postDirectionDiagnostic = node => {
    if (!window.chrome?.webview || Date.now() - lastDirectionDiagnosticAt < 15000) return;
    lastDirectionDiagnosticAt = Date.now();
    try {
      window.chrome.webview.postMessage(JSON.stringify({
        type:'zhike.ws.capture', accountId, eventName:'direction-unresolved-structure', capturedAt:new Date().toISOString(),
        directionSignals:directionStructureSignals(node),
      }));
    } catch {}
  };
  const hasDirectionIcon = (node, name) => {
    try { return Boolean(node?.matches?.(`[data-icon="${name}"]`) || node?.querySelector?.(`[data-icon="${name}"]`)); } catch { return false; }
  };
  const strictCssColor = value => {
    const raw = clean(value).toLowerCase();
    const rgb = raw.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})(?:\s*,\s*(0|1|0?\.\d+))?\s*\)$/i);
    if (rgb) return [Math.max(0, Math.min(255, Number(rgb[1]) || 0)), Math.max(0, Math.min(255, Number(rgb[2]) || 0)), Math.max(0, Math.min(255, Number(rgb[3]) || 0)), Math.max(0, Math.min(255, Math.round(Number(rgb[4] ?? 1) * 255)))];
    const hex = raw.match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/i);
    if (!hex) return null;
    const expanded = hex[1].length === 3 ? [...hex[1]].map(char => char + char).join('') : hex[1];
    return [Number.parseInt(expanded.slice(0,2),16), Number.parseInt(expanded.slice(2,4),16), Number.parseInt(expanded.slice(4,6),16), 255];
  };
  const sameRgb = (left, right) => Boolean(left && right && left[0] === right[0] && left[1] === right[1] && left[2] === right[2]);
  const paletteDirectionEvidence = node => {
    let anchor = null;
    try { anchor = node?.matches?.('[data-pre-plain-text]') ? node : node?.querySelector?.('[data-pre-plain-text]'); } catch {}
    if (!anchor) return null;
    let container = null, current = anchor;
    for (let depth = 0; current && depth < 12; depth += 1) {
      if (clean(current?.getAttribute?.('data-testid') || '').toLowerCase() === 'msg-container') { container = current; break; }
      if (clean(current?.getAttribute?.('role') || '').toLowerCase() === 'row' || isMessagePaneBoundary(current)) break;
      current = current.parentElement;
    }
    if (!container) return null;
    let paletteStyle = null;
    try { paletteStyle = globalThis.getComputedStyle?.(anchor); } catch {}
    const outgoing = strictCssColor(paletteStyle?.getPropertyValue?.('--outgoing-background') || '');
    const incoming = strictCssColor(paletteStyle?.getPropertyValue?.('--incoming-background') || '');
    if (!outgoing || !incoming || outgoing[3] <= 0 || incoming[3] <= 0 || sameRgb(outgoing, incoming)) return null;
    current = anchor;
    for (let depth = 0; current && depth < 12; depth += 1) {
      let background = null;
      try { background = strictCssColor(globalThis.getComputedStyle?.(current)?.backgroundColor || ''); } catch {}
      if (background && background[3] > 0) {
        if (sameRgb(background, outgoing)) return { direction:'outgoing', source:'palette-outgoing', wrapper:container };
        if (sameRgb(background, incoming)) return { direction:'incoming', source:'palette-incoming', wrapper:container };
        return null;
      }
      if (current === container) break;
      current = current.parentElement;
    }
    return null;
  };
  const geometryDirectionEvidence = node => {
    // Recent WhatsApp builds removed message-in/message-out classes and the
    // true_/false_ data-id prefix.  The bubble still has a stable horizontal
    // position inside the message viewport, so use that as a conservative
    // fallback only after explicit class/id/tail evidence is absent.
    let pane = null;
    try {
      pane = document.querySelector('#main [data-testid="conversation-panel-messages"], #main [data-testid="conversation-panel-body"], #main [data-scroll-capture], #main .copyable-area, #main [role="application"]');
    } catch {}
    if (!pane) return null;
    let paneRect = null;
    try { paneRect = pane.getBoundingClientRect?.(); } catch {}
    if (!paneRect || !Number.isFinite(paneRect.left) || !Number.isFinite(paneRect.width) || paneRect.width < 160) return null;
    const candidates = [];
    const seen = new Set();
    let current = node;
    for (let depth = 0; current && depth < 14; depth += 1, current = current.parentElement) {
      if (!seen.has(current)) { seen.add(current); candidates.push(current); }
      if (isMessagePaneBoundary(current)) break;
    }
    // Prefer the smallest rendered ancestor that is materially narrower than
    // the full message pane.  Full-width rows are layout containers, not
    // message bubbles, and are deliberately ignored.
    const paneCenter = paneRect.left + paneRect.width / 2;
    let best = null;
    for (const candidate of candidates) {
      let rect = null, style = null;
      try { rect = candidate.getBoundingClientRect?.(); style = globalThis.getComputedStyle?.(candidate); } catch {}
      if (!rect || !Number.isFinite(rect.left) || !Number.isFinite(rect.width) || rect.width < 8 || rect.width >= paneRect.width * 0.96) continue;
      const center = rect.left + rect.width / 2;
      const ratio = (center - paneRect.left) / paneRect.width;
      const marginLeft = clean(style?.marginLeft || '').toLowerCase();
      const marginRight = clean(style?.marginRight || '').toLowerCase();
      const align = clean(`${style?.alignSelf || ''} ${style?.justifySelf || ''} ${style?.textAlign || ''}`).toLowerCase();
      const explicitOutgoing = marginLeft === 'auto' || /(?:right|flex-end|end)/.test(align);
      const explicitIncoming = marginRight === 'auto' || /(?:left|flex-start|start)/.test(align);
      let score = Math.abs(ratio - 0.5);
      if (explicitOutgoing || explicitIncoming) score += 0.25;
      if (!best || score > best.score) best = { ratio, score, explicitOutgoing, explicitIncoming };
    }
    if (!best) return null;
    if (best.explicitOutgoing || best.ratio >= 0.64) return { direction:'outgoing', source:best.explicitOutgoing ? 'geometry-align-outgoing' : 'geometry-right', wrapper:node };
    if (best.explicitIncoming || best.ratio <= 0.36) return { direction:'incoming', source:best.explicitIncoming ? 'geometry-align-incoming' : 'geometry-left', wrapper:node };
    return null;
  };
  const resolveMessageDirection = node => {
    let current = node, fallbackWrapper = null, classEvidence = null, idEvidence = null, idAmbiguous = false, tailEvidence = null, tailAmbiguous = false;
    for (let depth = 0; current && depth < 12; depth += 1) {
      const testId = clean(current?.getAttribute?.('data-testid') || '').toLowerCase();
      const role = clean(current?.getAttribute?.('role') || '').toLowerCase();
      if (!fallbackWrapper && testId === 'msg-container') fallbackWrapper = current;
      const hasOut = Boolean(current?.classList?.contains?.('message-out'));
      const hasIn = Boolean(current?.classList?.contains?.('message-in'));
      if (hasOut !== hasIn) {
        const direction = hasOut ? 'outgoing' : 'incoming';
        if (!classEvidence) classEvidence = { direction, source:hasOut ? 'class-message-out' : 'class-message-in', wrapper:current };
        else if (classEvidence.direction !== direction) classEvidence = null;
      }
      const explicitId = clean(current?.getAttribute?.('data-id') || current?.getAttribute?.('data-message-id') || '');
      if (/^(?:true|false)_/i.test(explicitId)) {
        const direction = /^true_/i.test(explicitId) ? 'outgoing' : 'incoming';
        if (!idEvidence) idEvidence = { direction, source:direction === 'outgoing' ? 'data-id-outgoing' : 'data-id-incoming', wrapper:current, externalMessageId:explicitId };
        else if (idEvidence.direction !== direction) idAmbiguous = true;
      }
      const hasTailOut = hasDirectionIcon(current, 'tail-out');
      const hasTailIn = hasDirectionIcon(current, 'tail-in');
      if (hasTailOut && hasTailIn) tailAmbiguous = true;
      else if (hasTailOut || hasTailIn) {
        const direction = hasTailOut ? 'outgoing' : 'incoming';
        if (!tailEvidence) tailEvidence = { direction, source:hasTailOut ? 'icon-tail-out' : 'icon-tail-in', wrapper:current };
        else if (tailEvidence.direction !== direction) tailAmbiguous = true;
      }
      // A WhatsApp message role=row is the last safe boundary for icon
      // evidence. Never continue into the conversation pane where a sibling
      // message's tail could be borrowed by the current message.
      if (role === 'row' || isMessagePaneBoundary(current)) break;
      current = current.parentElement;
    }
    if (classEvidence) return { ...classEvidence, externalMessageId:idAmbiguous ? '' : clean(idEvidence?.externalMessageId) };
    if (idEvidence && !idAmbiguous) return idEvidence;
    if (tailEvidence && !tailAmbiguous) return tailEvidence;
    const paletteEvidence = paletteDirectionEvidence(node);
    if (paletteEvidence) return paletteEvidence;
    const geometryEvidence = geometryDirectionEvidence(node);
    if (geometryEvidence) return geometryEvidence;
    try { fallbackWrapper = fallbackWrapper || node?.closest?.('[data-testid="msg-container"]') || null; } catch {}
    return { direction:'', source:'', wrapper:fallbackWrapper || node, externalMessageId:'' };
  };
  const messageExternalId = (node, wrapper) => {
    const candidates = [wrapper, node];
    try { candidates.push(node?.closest?.('[data-id], [data-message-id]')); } catch {}
    try { candidates.push(wrapper?.querySelector?.('[data-id], [data-message-id]')); } catch {}
    for (const candidate of candidates) {
      const value = clean(candidate?.getAttribute?.('data-id') || candidate?.getAttribute?.('data-message-id') || '');
      if (value) return value;
    }
    return '';
  };
  const legacyMessageExternalId = (node, conversationKey, rawPreamble, canonicalExternalMessageId) => {
    // Compatibility only: reproduce the v3 wrapper/direction/id algorithm so
    // the server can locate and repair the exact old row. This value never
    // decides the new semantic direction.
    let legacyWrapper = node;
    try { legacyWrapper = node?.closest?.('.message-in, .message-out, [data-testid="msg-container"]') || node; } catch {}
    const legacyBody = messageBodyText(legacyWrapper);
    const legacyDirection = /message-out|data-pre-plain-text="\[.*\] you:/i.test(legacyWrapper?.outerHTML || '') ? 'outgoing' : 'incoming';
    const legacyId = `wa-${compactId(`${conversationKey}|${clean(rawPreamble)}|${legacyDirection}|${legacyBody}`)}`;
    return legacyId === canonicalExternalMessageId ? '' : legacyId;
  };
  // v7 preserves the direct/VIP-group boundary in every durable checkpoint.
  // Ordinary groups and unresolved rows can never become acknowledged work.
  const checkpointStorageKey = `zhike.ws.history.v7.${compactId(accountId)}`;
  const readCheckpointState = () => {
    try {
      const value = JSON.parse(localStorage.getItem(checkpointStorageKey) || '{}');
      return value && typeof value === 'object' && value.version === 7 && value.completed && typeof value.completed === 'object'
        ? value
        : { version:7, completed:{} };
    } catch { return { version:7, completed:{} }; }
  };
  let checkpointState = readCheckpointState();
  const checkpointKey = row => compactId(`${accountId}|${clean(row?.conversationKey || row?.externalId || '')}`);
  const checkpointFingerprint = row => clean(row?.lastMessageFingerprint || row?.cursor || '');
  const checkpointMatches = row => {
    const conversationType = clean(row?.conversationType).toLocaleLowerCase();
    if (!collectibleConversationType(conversationType)) return false;
    const entry = checkpointState.completed?.[checkpointKey(row)];
    const fingerprint = checkpointFingerprint(row);
    return Boolean(entry && fingerprint && entry.fingerprint === fingerprint && entry.conversationType === conversationType);
  };
  const saveCheckpointState = () => {
    try {
      const entries = Object.entries(checkpointState.completed || {}).sort((a, b) => Number(b[1]?.acknowledgedAt || 0) - Number(a[1]?.acknowledgedAt || 0)).slice(0, 20000);
      checkpointState = { version:7, completed:Object.fromEntries(entries) };
      localStorage.setItem(checkpointStorageKey, JSON.stringify(checkpointState));
    } catch {}
  };
  window.__zhikeWsAcknowledgeHistory = rows => {
    for (const row of Array.isArray(rows) ? rows : []) {
      const key = clean(row?.conversationKey);
      const fingerprint = clean(row?.fingerprint);
      const conversationType = clean(row?.conversationType).toLocaleLowerCase();
      if (!key || !fingerprint || !collectibleConversationType(conversationType)) continue;
      checkpointState.completed[compactId(`${accountId}|${key}`)] = {
        fingerprint,
        conversationType,
        historyMessageCount:Math.max(0, Number(row?.historyMessageCount || 0)),
        acknowledgedAt:Date.now(),
      };
    }
    saveCheckpointState();
    return true;
  };
  const postCollectorEvent = (event, detail = {}) => {
    if (!window.chrome?.webview) return;
    window.chrome.webview.postMessage(JSON.stringify({ type:'zhike.ws.capture', accountId, capturedAt:new Date().toISOString(), collectorRole:backgroundCollectorRole ? 'background' : 'foreground', eventName:event, ...detail }));
  };
  const stripSystem = value => clean(value).replace(/\s*此聊天中的新消息将在发送(?:7|90)天后自动消失(?:（除非消息已保留）)?。?\s*$/g, '').replace(/\s*\d+\s*条未读消息\s*/g, ' ').trim();
  const rowNodes = (container = listContainer()) => {
    const seen = new Set(), rows = [];
    if (groupMonitorOnly && !container?.querySelectorAll) return rows;
    // Prefer the actual chat-list root so broad [role=listitem] matches from
    // the navigation rail or modal dialogs cannot be mistaken for chats.
    // Fallback to the historical global selectors only when the page variant
    // does not expose a recognizable root yet (for login/transition states).
    const selectors = groupMonitorOnly ? groupListRowSelectors : scopedRowSelectors;
    const roots = container?.querySelectorAll ? [{ root:container, selectors }] : [{ root:document, selectors:rowSelectors }];
    for (const entry of roots) for (const selector of entry.selectors) for (const node of entry.root.querySelectorAll(selector)) { if (!seen.has(node) && (!groupMonitorOnly || discoveryNodeVisible(node))) { seen.add(node); rows.push(node); } }
    if (!groupMonitorOnly && !rows.length && container) for (const selector of rowSelectors) for (const node of document.querySelectorAll(selector)) { if (!seen.has(node)) { seen.add(node); rows.push(node); } }
    return groupMonitorOnly ? rows.filter(node => !seen.has(node.parentElement?.closest?.(groupListRowSelector))) : rows;
  };
   const unreadState = row => {
     if (!row || typeof row !== 'object') return { unread:false, uncertainUnread:true, unreadMarker:'' };
     if (row.unread === true || Number(row.unreadCount || 0) > 0) return { unread:true, uncertainUnread:false, unreadMarker:clean(row.unreadMarker || '') };
     // unreadMarker is produced only from a verified badge/count element.
     // Never re-interpret listText here: it contains customer message previews
     // and hidden actions such as “Mark as unread”.
     const marker = clean(row.unreadMarker || '');
     const unread = /(?:unread|未读|new message|条未读消息|未讀|अनपढ़|غير مقروء|غير مقروءة|未確認)/i.test(marker);
     // An explicit count of zero is a positive read signal. If the DOM exposes
     // neither a count nor accessible list metadata, do not click the row: a
     // layout change must fail closed rather than marking a customer's chat read.
     const hasExplicitReadSignal = (row.unread === false || row.unreadStateKnown === true) && row.unreadCount === 0 && Boolean(clean(row.displayName || row.title || row.conversationKey || row.externalId));
     return { unread, uncertainUnread:!unread && (row.uncertainUnread === true || !hasExplicitReadSignal), unreadMarker:marker.slice(0, 500) };
   };
   const readHistoryCandidates = rows => {
     const read = [], skipped = [];
     for (const row of Array.isArray(rows) ? rows : []) {
        const conversationType = clean(row?.conversationType || 'unknown').toLocaleLowerCase();
        if (!collectibleConversationType(conversationType)) {
          skipped.push({ ...row, conversationType, isGroup:conversationType === 'group', status:conversationType === 'group' ? 'skipped-group' : 'conversation-type-unresolved' });
          continue;
        }
       const signal = unreadState(row);
       const normalized = { ...row, unread:signal.unread, uncertainUnread:signal.uncertainUnread, unreadMarker:signal.unreadMarker, status:signal.unread || signal.uncertainUnread ? 'skipped_unread' : 'queued' };
       if (signal.unread || signal.uncertainUnread) skipped.push(normalized); else read.push(normalized);
     }
     return { read, skipped };
   };
   const isNavigationRow = (row, identity = '') => {
     const role = clean(row?.getAttribute?.('role')).toLocaleLowerCase();
     const dataTestId = clean(row?.getAttribute?.('data-testid')).toLocaleLowerCase();
     const ownTitle = clean(row?.getAttribute?.('title'));
     const ownLabel = clean(row?.getAttribute?.('aria-label'));
     const titledChild = row?.querySelector?.('[title]');
     const childTitle = clean(titledChild?.getAttribute?.('title'));
     const semanticTitles = [ownTitle, ownLabel, childTitle].filter(Boolean);
     // Use structural/accessibility semantics only. Never inspect innerText or
     // message previews here: a real customer may legitimately send words such
     // as “archived”, and that conversation must not disappear.
     // WhatsApp appends a numeric archived-chat count to this navigation
     // title in some locales (for example an accessible title ending in “2”).
     // The match remains restricted to semantic attributes on an identity-less
     // row; message preview/body text is deliberately never considered.
     const archiveTitle = /^(?:archived(?: chats?)?|已归档(?:的聊天)?|歸檔(?:的對話)?|已封存(?:的對話)?|archivados?|arquivados?|archivierte chats?|アーカイブ済み|संग्रहित चैट|المحادثات المؤرشفة)(?:\s*[(（]?\d{1,6}[)）]?)?$/i;
     const machineArchive = /(?:^|[-_:])archiv(?:e|ed)?(?:[-_:]|$)/i.test(`${dataTestId} ${identity}`);
     const titleArchive = !identity && semanticTitles.some(value => archiveTitle.test(value));
     const explicitNavigationRole = !identity && /^(?:navigation|menuitem|menuitemradio|menuitemcheckbox|tab|button|link|separator|presentation)$/.test(role);
     return machineArchive || titleArchive || explicitNavigationRole;
   };
   const unreadBadgeState = row => {
     const candidates = [row];
     try { candidates.push(...row.querySelectorAll('[aria-label], [data-testid]')); } catch {}
     const actionPattern = /^(?:mark\s+as\s+unread|mark\s+unread|标(?:记|為|为)未读|標(?:記|示)為未讀|未読にする|marcar\s+como\s+no\s+le[ií]do|marcar\s+como\s+n[aã]o\s+lido)/i;
     const actionTestId = /(?:^|[-_:])(?:mark|mi)[-_:].*unread|unread.*(?:action|menu)/i;
     const badgeTestId = /^(?:(?:icon|cell-frame)[-_:])?unread(?:[-_:]count)?$/i;
     const countPatterns = [
       /(?:^|[,，]\s*)(\d{1,6})\s*(?:unread\s+messages?|条未读消息|條未讀訊息|則未讀訊息)(?:$|[,，.。])/i,
       /(?:^|[,，]\s*)(?:unread\s+messages?|未读消息|未讀訊息)\s*[:：]?\s*(\d{1,6})(?:$|[,，.。])/i,
     ];
     for (const node of candidates) {
       const testId = clean(node?.getAttribute?.('data-testid')).toLocaleLowerCase();
       const aria = clean(node?.getAttribute?.('aria-label'));
       const title = clean(node?.getAttribute?.('title'));
       const semantic = aria || title;
       if (actionTestId.test(testId) || actionPattern.test(semantic)) continue;
       const explicitCount = countPatterns.map(pattern => semantic.match(pattern)).find(Boolean);
       if (explicitCount && Number(explicitCount[1])===0) continue;
       const knownBadge = badgeTestId.test(testId);
       if (!knownBadge && !explicitCount) continue;
       const rawCount = explicitCount?.[1] || clean(node?.textContent).match(/^\d{1,6}$/)?.[0] || aria.match(/\d{1,6}/)?.[0] || '0';
       return { unread:true, unreadCount:Math.max(1, Number(rawCount || 0)), unreadMarker:clean(`${testId} ${aria}`).slice(0, 300) };
     }
     return { unread:false, unreadCount:0, unreadMarker:'' };
   };
   const primaryConversationTitles = root => {
     if (!root) return [];
     const nodes = [], seenNodes = new Set(), values = [], seenValues = new Set();
     const addNode = node => { if (node && !seenNodes.has(node)) { seenNodes.add(node); nodes.push(node); } };
     try { if (root.matches?.('span[dir="auto"][title], [data-testid*="cell-frame-title" i], [data-testid*="conversation-info-header" i] span[title]')) addNode(root); } catch {}
     for (const selector of [
       '[data-testid*="cell-frame-title" i] span[title]',
       '[data-testid*="cell-frame-title" i][title]',
       '[data-testid*="conversation-info-header" i] span[title]',
       'span[dir="auto"][title]',
     ]) {
       try { for (const node of root.querySelectorAll?.(selector) || []) addNode(node); } catch {}
     }
     for (const node of nodes) {
       try {
         if (node.closest?.('button, [role="button"], [data-testid*="menu" i], [data-testid*="last-msg" i], [data-testid*="preview" i], time')) continue;
       } catch {}
       const value = stripSystem(clean(node.getAttribute?.('title') || node.textContent || '')).slice(0, 200);
       const comparable = value.toLocaleLowerCase();
       if (value && !seenValues.has(comparable)) { seenValues.add(comparable); values.push(value); }
     }
     return values;
   };
    const conversationTypeFromNode = (root, identity = '', displayName = '') => {
      if (!root) return { conversationType:'unknown', isGroup:false, source:'none' };
      const identifiers = [identity];
      const semanticValues = [];
      const inspect = node => {
        if (!node) return;
        for (const name of ['data-id','data-chat-id','data-jid','data-group-id','data-contact-id']) {
          const value = clean(node.getAttribute?.(name));
          if (value) identifiers.push(value);
        }
        for (const name of ['data-chat-type','data-conversation-type','data-thread-type','data-is-group']) {
          const value = clean(node.getAttribute?.(name)).toLocaleLowerCase();
          if (value) semanticValues.push(value);
        }
        const testId = clean(node.getAttribute?.('data-testid')).toLocaleLowerCase();
        if (testId) semanticValues.push(testId);
        const dataIcon = clean(node.getAttribute?.('data-icon')).toLocaleLowerCase();
        if (dataIcon) semanticValues.push(dataIcon);
      };
      inspect(root);
      try {
        for (const node of root.querySelectorAll?.('[data-id], [data-chat-id], [data-jid], [data-group-id], [data-contact-id], [data-chat-type], [data-conversation-type], [data-thread-type], [data-is-group], [data-testid*="group-chat" i], [data-testid*="group-info" i], [data-testid*="group-avatar" i], [data-testid*="community" i], [data-icon="default-group" i], [data-icon="default-community" i]') || []) {
          if (groupMonitorOnly && (!discoveryNodeVisible(node) || node.closest?.('[data-testid*="preview" i], [data-testid*="last-msg" i], [data-testid*="quoted" i]'))) continue;
          inspect(node);
        }
      } catch {}
      if (identifiers.some(value => /@g\.us(?:\b|$)/i.test(value))) {
        return { conversationType:'group', isGroup:true, source:'jid-g.us' };
      }
      if (semanticValues.some(value => /^(?:true|group|group-chat|groupchat|community|default-group|default-community|multi-user|multiuser)$/.test(value) || /(?:^|[-_:])(?:group-chat|group-info|group-avatar|community)(?:[-_:]|$)/.test(value))) {
        return { conversationType:'group', isGroup:true, source:'dom-group' };
      }
      if (identifiers.some(value => /@(?:s\.whatsapp\.net|c\.us|lid)(?:\b|$)/i.test(value))) return { conversationType:'direct', isGroup:false, source:'jid-direct' };
      if (semanticValues.some(value => /^(?:false|direct|private|individual|contact|user|one-to-one|1:1)$/.test(value))) return { conversationType:'direct', isGroup:false, source:'dom-direct' };
      const visibleIdentity = clean(displayName);
      const digits = visibleIdentity.replace(/\D/g, '');
      if (digits.length >= 8 && digits.length <= 15 && /^\+?[\d\s().-]+$/.test(visibleIdentity))
        return { conversationType:'direct', isGroup:false, source:'visible-phone' };
      return { conversationType:'unknown', isGroup:false, source:'unresolved' };
    };
   const conversationIdentityFromRow = (row, dedicatedBinding) => {
     if (!row) return '';
     if (groupMonitorOnly) {
       const { direct, groups } = dedicatedBinding || groupRowBinding(row);
       return !direct && groups.size === 1 ? [...groups][0] : '';
     }
     const candidates = [];
     const attributes = ['data-group-id', 'data-jid', 'data-chat-id', 'data-contact-id', 'data-id'];
     const add = (node, direct) => {
       if (!node?.getAttribute) return;
       for (const attribute of attributes) {
         const value = clean(node.getAttribute(attribute));
         if (!value) continue;
         // Only the row's own message key can establish the other party's identity.
         const peer = inventoryOnly && direct && attribute === 'data-id' &&
           node.matches?.('[role="row"],[role="listitem"],[data-testid="cell-frame-container"],[data-testid="chat-list-item"]') &&
           !node.parentElement?.closest?.('[role="row"],[role="listitem"],[data-testid="cell-frame-container"],[data-testid="chat-list-item"]')
           ? /^(?:true|false)_(\d{5,25}@(?:lid|c\.us|s\.whatsapp\.net))_[a-f0-9]{16,128}$/i.exec(value)?.[1] : '';
         candidates.push({ attribute, value:peer || value, direct });
       }
     };
     // Inspect the row first so a group id on the row wins over member/contact
     // identifiers nested inside the row.  Some WhatsApp builds put the
     // conversation identity only on a child cell, so inspect those as well.
     add(row, true);
     try {
       for (const node of row.querySelectorAll?.('[data-group-id], [data-jid], [data-chat-id], [data-contact-id], [data-id]') || []) add(node, false);
     } catch {}
     const directGroup = candidates.find(item => item.direct && item.attribute === 'data-group-id');
     const directJid = candidates.find(item => item.direct && /@(?:g\.us|s\.whatsapp\.net|c\.us|lid)(?:\b|$)/i.test(item.value));
     const nestedJid = candidates.find(item => /@(?:g\.us|s\.whatsapp\.net|c\.us|lid)(?:\b|$)/i.test(item.value));
     const nestedGroup = candidates.find(item => !item.direct && item.attribute === 'data-group-id');
     const directIdentity = candidates.find(item => item.direct);
     const selected = directGroup || directJid || nestedJid || nestedGroup || directIdentity || candidates[0];
     if (!selected) return '';
     // Native group rows occasionally expose only the numeric group id.  The
     // server and group monitor use WhatsApp's canonical @g.us form.
     if (selected.attribute === 'data-group-id' && /^(?:\d{5,195}|\d{5,20}-\d{1,20})$/.test(selected.value)) return `${selected.value}@g.us`;
     return selected.value.slice(0, 240);
   };
  const groupFilterLabels = {
    all:['all','全部','所有','全部聊天','todos','todas','tous','toutes','alle'],
    unread:['unread','未读','未讀','no leídos','não lidas','non lus','non lues','ungelesen'],
    favorites:['favorites','favourites','收藏','最爱','最愛','特别关注','特別關注','favoritos','favoritas','favoris','favoriten'],
    groups:['groups','group chats','群组','群組','群聊','grupos','groupes','gruppen'],
  };
  const groupFilterKeys = Object.keys(groupFilterLabels);
  const groupFilterText = value => clean(String(value ?? '').replace(/[\u200b-\u200f\ufeff]/g, '')).toLowerCase();
  // The optional badge is an unread indicator. It identifies neither a group nor the size of the directory.
  const groupFilterUnreadBadge = /^(?:\p{Nd}+|\p{Nd}{1,3}(?:[,，\s]\p{Nd}{3})+)[+＋]?$/u;
  const groupFilterLabelKey = value => {
    const label = groupFilterText(value);
    return groupFilterKeys.find(key => groupFilterLabels[key].some(name => {
      if (label === name) return true;
      if ((key !== 'groups' && key !== 'unread') || !label.startsWith(name)) return false;
      let badge = label.slice(name.length).trim();
      if ((badge.startsWith('(') && badge.endsWith(')')) || (badge.startsWith('（') && badge.endsWith('）')))
        badge = badge.slice(1, -1).trim();
      return groupFilterUnreadBadge.test(badge);
    }));
  };
  const groupFilterLabelMark = '[data-testid^="chat_list_filter_button_pill_label_item_"], [data-testid="label-icon"], [data-icon="label"], [data-icon="label-filled"], [data-color], .label-swatch';
  const groupFilterMachineKeys = chip => {
    const machine = [chip.id, chip.getAttribute('data-testid')].filter(Boolean).map(value => value.toLowerCase());
    return groupFilterKeys.filter(key => [key, key.replace(/s$/, '')].some(stem =>
      machine.includes(stem + '-filter') || machine.includes('chat-list-filter-' + stem)));
  };
  const groupFilterReferencedLabel = chip => {
    const refs = chip.getAttribute('aria-labelledby')?.trim();
    if (!refs || refs.length > 256) return '';
    const ids = refs.split(/\s+/);
    if (ids.length > 4 || new Set(ids).size !== ids.length) return '';
    const parts = [];
    for (const id of ids) {
      const label = chip.ownerDocument?.getElementById(id);
      if (!label || !label.matches('span, label') || label.childElementCount || label.textContent.length > 80
          || label.closest(groupFilterLabelMark)) return '';
      if (!chip.contains(label)) {
        const wrapper = chip.parentElement;
        if (!wrapper || label.parentElement !== wrapper || wrapper.querySelectorAll(groupFilterControlSelector).length !== 1
            || !discoveryNodeVisible(label) || label.closest(groupListRowSelector)
            || label.closest('nav, a, [role="menu"], [role="dialog"]')) return '';
      }
      parts.push(label.textContent);
    }
    return parts.join(' ');
  };
  const groupFilterKey = chip => {
    if (chip.matches?.(groupFilterLabelMark) || chip.querySelector?.(groupFilterLabelMark)) return null;
    const candidates = new Set(groupFilterMachineKeys(chip));
    for (const value of [chip.getAttribute('aria-label'), groupFilterReferencedLabel(chip), chip.getAttribute('title'), chip.innerText ?? chip.textContent]) {
      const key = groupFilterLabelKey(value);
      if (key) candidates.add(key);
    }
    // Known labels and machine markers must agree. Ignore a custom-label pill
    // even when its visible name and count resemble the built-in Groups chip.
    return candidates.size === 1 ? [...candidates][0] : null;
  };
  const groupListSide = container => {
    const side = container?.closest?.('#side');
    if (side) return side;
    for (let root = container?.closest?.(listSelector), depth = 0; root && depth < 3; root = root.parentElement?.closest?.(listSelector), depth++) {
      const siblings = Array.from(root.parentElement?.children || []).filter(node => node.id === 'side' && discoveryNodeVisible(node));
      if (siblings.length) return siblings.length === 1 ? siblings[0] : null;
    }
    return null;
  };
  const groupFilterButtonSelector = 'button, [role="tab"], [role="button"], [role="radio"]';
  const groupFilterControlSelector = groupFilterButtonSelector + ', div[tabindex="0"], div[tabindex="-1"], span[tabindex="0"], span[tabindex="-1"], div[data-state][id], div[data-state][data-testid]';
  const groupFilterControlNodes = (root, scoped) => {
    const nodes = [...root.querySelectorAll(groupFilterControlSelector)].filter(scoped);
    if (nodes.length > 64) return [];
    return nodes.filter(node => {
      const semantic = node.matches(groupFilterButtonSelector);
      if (!semantic && !node.matches('[tabindex]') && groupFilterMachineKeys(node).length !== 1) return false;
      return !nodes.some(other => other !== node && other.matches(groupFilterButtonSelector)
        && (node.contains(other) || (!semantic && other.contains(node))));
    });
  };
  const groupFilterSelection = (chip, bar, chips) => {
    const flags = new Set();
    let conflictingKey = false;
    const key = groupFilterKey(chip);
    const record = (value, on, off) => {
      if (on.includes(value)) flags.add(true);
      else if (off.includes(value)) flags.add(false);
    };
    // A pill can own the selection marker on a wrapper. Do not inherit state
    // from the shared toolbar or a wrapper that owns another interactive pill.
    for (let node = chip, depth = 0; node && node !== bar && depth < 4; node = node.parentElement, depth++) {
      if (node !== chip && chips.some(other => other !== chip && node.contains(other))) break;
      if (node !== chip && key) {
        const label = groupFilterLabelKey(node.getAttribute('aria-label'));
        if ((label && label !== key) || groupFilterMachineKeys(node).some(marker => marker !== key)) conflictingKey = true;
      }
      for (const attribute of ['aria-selected', 'aria-pressed', 'data-selected', 'data-active'])
        record(node.getAttribute(attribute), ['true'], ['false']);
      record(node.getAttribute('aria-current'), ['true', 'page'], ['false']);
      if (node.matches('[role="radio"]')) record(node.getAttribute('aria-checked'), ['true'], ['false']);
      record(node.getAttribute('data-state'), ['active', 'selected', 'checked', 'on'], ['inactive', 'unselected', 'unchecked', 'off']);
    }
    return { selected:flags.has(true), conflicting:flags.size > 1, known:flags.size > 0, conflictingKey, key };
  };
  const groupFilterEditorSelector = 'input:not([type]), input[type="text"], input[type="search"], [role="searchbox"], [role="textbox"][contenteditable="true"]';
  const groupFilterSearchLabel = label => {
    const value = groupFilterText(label);
    if (/^(?:search group chats|搜索群聊|搜索群组(?:聊天|对话)?|搜尋群組(?:聊天|對話)?|buscar chats de grupo|pesquisar conversas em grupo|rechercher des discussions de groupe|gruppenchats durchsuchen)$/.test(value)) return 'groups';
    if (/^(?:search or start a new chat|搜索或开始新(?:的)?(?:聊天|对话)|搜尋或開始新(?:的)?(?:聊天|對話))$/.test(value)) return 'all';
    return '';
  };
  const foreignGroupSearchContext = '#main, nav, form, [inert], [role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"], [role="tablist"], [role="toolbar"], [role="combobox"]';
  const searchNodePainted = node => {
    for (let ancestor = node; ancestor; ancestor = ancestor.parentElement) {
      if (getComputedStyle(ancestor).opacity === '0') return false;
    }
    return true;
  };
  const groupFilterEditorModes = (input, side, list, bar, includeGeneric = false) => {
    const readMode = label => groupFilterSearchLabel(label)
      || (includeGeneric && /^(?:search|搜索|搜尋)$/.test(groupFilterText(label)) ? 'all' : '');
    const modes = new Set(['placeholder', 'aria-label', 'aria-placeholder', 'data-placeholder'].map(attribute =>
      readMode(input.getAttribute(attribute))).filter(Boolean));
    // The empty contenteditable can paint its hint in a nearby aria-hidden
    // label. Read only a rendered leaf in this editor's own small wrapper.
    for (let node = input.parentElement, depth = 0; node && node !== side && depth < 3; node = node.parentElement, depth++) {
      if ((bar && node.contains(bar)) || node.contains(list) || node.querySelectorAll(groupFilterEditorSelector).length !== 1) break;
      for (const leaf of node.querySelectorAll('span, label, div')) {
        if (leaf.children.length || leaf.closest('[hidden], [inert], button, [role="button"], [role="tab"]')
            || !leaf.getClientRects().length) continue;
        if (input.contains(leaf) || leaf.closest(foreignGroupSearchContext) || leaf.closest(groupListRowSelector)
            || leaf.closest('input, textarea, select, a[href], [contenteditable], [role="status"], [role="alert"], [aria-live]') || !searchNodePainted(leaf)) continue;
        const style = getComputedStyle(leaf);
        if (style.visibility !== 'visible' || style.opacity === '0') continue;
        const mode = readMode(leaf.textContent);
        if (mode) modes.add(mode);
      }
    }
    return modes;
  };
  const groupFilterSearchMode = (side, bar, list, inToolbarRegion) => {
    const matching = [];
    for (const input of side.querySelectorAll(groupFilterEditorSelector)) {
      if (!inToolbarRegion(input) || !discoveryNodeVisible(input) || bar.contains?.(input)
          || !(input.compareDocumentPosition?.(bar) & 4) || clean(input.value || (input.isContentEditable ? input.textContent : ''))) continue;
      const modes = groupFilterEditorModes(input, side, list, bar);
      if (modes.size > 1) return '';
      if (modes.size === 1) matching.push([...modes][0]);
    }
    return matching.length === 1 ? matching[0] : '';
  };
  const plainSearchField = 'input:is([type="text"], :not([type])):is([role="textbox"], :not([role])):not([list])';
  const semanticSearchEditor = editor => editor.matches('input[type="search"], input[role="searchbox"]:not([type]), input[type="text"][role="searchbox"]')
    || (editor.isContentEditable && editor.matches('[role="searchbox"], [role="textbox"]'));
  const explicitlySelectedFilter = (state, mode) => {
    const control = state?.options?.get(mode);
    if (!control || state.key !== mode || state.selected !== control) return null;
    const signal = groupFilterSelection(control, state.bar, [...state.options.values()]);
    return signal.known && signal.selected && !signal.conflicting && !signal.conflictingKey ? control : null;
  };
  const ownedGroupsSearch = (container, side, probe = null, expectedMode = 'groups', textFilter = null) => {
    const visibleOwned = node => discoveryNodeVisible(node) && !node.closest(foreignGroupSearchContext)
      && !node.closest(groupListRowSelector) && searchNodePainted(node);
    if (!visibleOwned(container)) return null;
    let root = container.closest(listSelector);
    for (let depth = 0; root && !side.contains(root) && root.parentElement !== side.parentElement && depth < 3; depth++)
      root = root.parentElement?.closest(listSelector);
    if (!visibleOwned(root) || root === side || !root.contains(container)) return null;
    const inSidebar = side.contains(root);
    const listRoots = inSidebar ? [...side.querySelectorAll(listSelector)]
      : Array.from(side.parentElement?.children || []).filter(node => node.matches(listSelector));
    if ((!inSidebar && root.parentElement !== side.parentElement) || listRoots.some(other => visibleOwned(other) && !other.contains(root) && !root.contains(other))) return null;
    const firstRow = rowNodes(container)[0];
    const inputs = [...side.querySelectorAll(groupFilterEditorSelector)].filter(input => {
      if (!visibleOwned(input) || input.contains(root)) return false;
      return root.contains(input) ? (firstRow ? !input.contains(firstRow) && (input.compareDocumentPosition(firstRow) & 4)
        : input === probe?.editor && root === probe.root)
        : input.compareDocumentPosition(root) & 4;
    });
    if (inputs.length !== 1) return null;
    const editor = inputs[0];
    // A plain field needs its own mode-specific hint and an independently
    // selected control. All is a read-only witness during filter reselection.
    const placeholder = editor.getAttribute('placeholder');
    const plainField = textFilter && editor.matches(plainSearchField) && (groupFilterSearchLabel(placeholder) === expectedMode
      || (expectedMode === 'groups' && probe?.expectedText && !placeholder));
    const value = editor.isContentEditable ? editor.textContent : editor.value;
    if ((!semanticSearchEditor(editor) && !plainField) || editor.disabled || editor.readOnly || editor.form || editor.closest('[aria-disabled="true"], [aria-readonly="true"]')
        || (probe ? editor !== probe.editor || value !== probe.expectedText : clean(value))) return null;
    const modes = groupFilterEditorModes(editor, side, root, null, expectedMode === 'all');
    // A painted hint normally disappears while the field contains our probe.
    // Keep its original owner and refuse any newly observed non-group mode.
    return ((modes.size === 1 && modes.has(expectedMode)) || (probe?.expectedText && modes.size === 0)) ? { editor, root, textFilter:plainField ? textFilter : null } : null;
  };
  const groupSearchControlsAgree = (side, scoped) => {
    const markers = '[aria-selected], [aria-pressed], [aria-current], [aria-checked], [data-state], [data-selected], [data-active]';
    const raw = [...side.querySelectorAll(groupFilterControlSelector + ', ' + markers)].filter(scoped);
    if (raw.length > 64) return false;
    const controls = groupFilterControlNodes(side, scoped);
    // Keep state-only controls, but let their interactive child own any
    // enclosing wrapper signal so one actual pill cannot become two.
    const chips = [...controls, ...raw.filter(node => node.matches(markers) && !controls.some(control =>
      node === control || node.contains(control) || control.contains(node)))];
    const keys = new Set();
    const business = chips.some(chip => chip.id === 'additional-filters')
      && chips.some(chip => chip.id === 'all-filter' && chip.hasAttribute('data-tab'));
    for (const chip of chips) {
      if (chip.id === 'additional-filters') continue;
      const { key, known, selected, conflicting, conflictingKey } = groupFilterSelection(chip, side, chips);
      const custom = chip.closest(groupFilterLabelMark) || chip.querySelector(groupFilterLabelMark);
      const labeledGroups = groupFilterLabelKey(chip.innerText ?? chip.textContent) === 'groups'
        || groupFilterLabelKey(chip.getAttribute('aria-label')) === 'groups';
      if (conflicting || conflictingKey || (selected && (key !== 'groups' || custom)) || (key === 'groups' && known && !selected)) return false;
      if ((custom && labeledGroups) || (business && key === 'groups' && !groupFilterMachineKeys(chip).includes('groups'))) return false;
      if (!key || custom) continue;
      if (keys.has(key)) return false;
      keys.add(key);
    }
    return true;
  };
  const groupFilterState = (container = listContainer(), details, allowSearchOnly = false, searchProbe = null, allowUnknownStart = false) => {
    if (!groupMonitorOnly || !container?.closest) return null;
    const side = groupListSide(container);
    if (!side) return null;
    const machineBars = '[role="tablist"], #chat-list-filters, [data-testid="chat-list-filters"], [data-testid="chatlist-filter"], [data-testid="chat-list-filter"], [data-testid="chat-list-filter-bar"]';
    const namedBars = '[role="toolbar"][aria-label], [role="group"][aria-label], [role="radiogroup"][aria-label]';
    const filterLabels = ['chat filters', '聊天筛选', '聊天筛选条件', '筛选聊天', '聊天篩選', '對話篩選',
      'filtres de discussion', 'chatfilter', 'filtros de chat', 'filtros de conversa'];
    const barSelector = machineBars + ', ' + namedBars;
    const isDeclaredBar = node => node && (node.matches?.(machineBars) || filterLabels.includes(groupFilterText(node.getAttribute('aria-label'))));
    // Some sidebar variants label the entire search, filter and list shell as
    // the chat list. Keep these controls before its rows. An empty shell may
    // still contain its explicitly declared toolbar so it can be restored.
    const broadList = container.matches?.(listSelector);
    const firstRow = broadList ? rowNodes(container)[0] : null;
    const inToolbarRegion = node => !node.closest(groupListRowSelector)
      && !node.closest('#main, [inert], [role="dialog"], [role="menu"]')
      && (!container.contains(node) || (broadList && node !== container && (firstRow
        ? !node.contains(firstRow) && (node.compareDocumentPosition(firstRow) & 4)
        : isDeclaredBar(node.closest(barSelector)))));
    const scoped = node => inToolbarRegion(node) && !node.closest('a[href]') && discoveryNodeVisible(node);
    const declaredBars = [...side.querySelectorAll(barSelector)].filter(isDeclaredBar);
    const bars = new Set(declaredBars);
    // The Business build provides native #all-filter and #additional-filters
    // within an otherwise unnamed bar, with each pill potentially wrapped.
    for (const chip of groupFilterControlNodes(side, scoped)) {
      if (declaredBars.some(bar => bar.contains(chip)) || !['all', 'groups'].includes(groupFilterKey(chip))) continue;
      for (let bar = chip.parentElement, depth = 0; bar && bar !== side && depth < 5; bar = bar.parentElement, depth++) {
        if (bar.contains(container) || !inToolbarRegion(bar)) break;
        const peers = groupFilterControlNodes(bar, scoped);
        const keys = peers.map(groupFilterKey);
        const officialOverflow = peers.some(node => node.id === 'additional-filters');
        if (keys.includes('all') && (officialOverflow || keys.includes('unread') || keys.includes('favorites'))) {
          bars.add(bar);
          break;
        }
      }
    }
    const matches = [];
    let unknownStart = null;
    const families = [];
    const issues = new Set();
    for (const bar of bars) {
      if (!scoped(bar) || bar.contains(container)) continue;
      const chips = groupFilterControlNodes(bar, scoped);
      const all = chips.find(chip => chip.id === 'all-filter' && chip.hasAttribute('data-tab') && groupFilterKey(chip) === 'all');
      const extras = chips.filter(chip => chip.id === 'additional-filters' && chip.matches('button, [role="button"]'));
      const overflow = extras.length === 1 ? extras[0] : null;
      const options = new Map(), active = [];
      let ambiguous = extras.length > 1, conflictingState = false, observedSelection = false;
      for (const chip of chips) {
        if (chip === overflow) continue;
        const { selected, conflicting, known, conflictingKey, key: signalKey } = groupFilterSelection(chip, bar, chips);
        const machineKeys = groupFilterMachineKeys(chip);
        let key = signalKey;
        if (known) observedSelection = true;
        if (chip.closest(groupFilterLabelMark)) key = null;
        if (conflictingKey) ambiguous = true;
        // Built-in native chips may use a generated pill-label-filter ID.
        // Business custom labels instead carry their label test ID or glyph.
        if (all && key === 'groups' && !machineKeys.includes('groups')
            && !((known || (allowUnknownStart && isDeclaredBar(bar) && chip.matches(groupFilterButtonSelector)))
              && chip.getAttribute('data-tab') === all.getAttribute('data-tab')
              && !chip.hasAttribute('data-testid'))) key = null;
        if (!chip.matches(groupFilterButtonSelector) && !machineKeys.length && (!known || !declaredBars.includes(bar))) key = null;
        if (conflicting) conflictingState = true;
        if (selected) active.push(key);
        if (!key) continue;
        if (options.has(key)) ambiguous = true;
        options.set(key, chip);
      }
      const groups = options.get('groups');
      const knownPeers = options.has('all') && (options.has('unread') || options.has('favorites'));
      if (ambiguous) { issues.add('controls-conflicting'); continue; }
      if (!(groups && options.size > 1 || all && overflow || knownPeers)) { issues.add('control-family-unverified'); continue; }
      if (families.some(candidate => candidate.overflow === overflow && options.size === candidate.options.size
          && [...options].every(([key, chip]) => candidate.options.get(key) === chip))) continue;
      families.push({options, overflow});
      if (conflictingState || active.length > 1) { issues.add('active-conflicting'); continue; }
      const searchMode = groupFilterSearchMode(side, bar, container, inToolbarRegion);
      // Without selection attributes, a generic field never identifies the
      // selected filter. A manual request may only press a proven Groups control.
      const key = !observedSelection && groups && (searchMode === 'groups' || hasLinkedGroupFilterPanel(groups, container, side))
        ? 'groups' : active[0];
      if (!options.has(key)) {
        const stateMarkers = '[aria-selected], [aria-pressed], [aria-current], [aria-checked], [data-state], [data-selected], [data-active]';
        if (allowUnknownStart && !observedSelection && active.length === 0 && groups && options.has('all') && options.has('unread')
            && (isDeclaredBar(bar) || (all && groupFilterMachineKeys(groups).includes('groups')))
            && !bar.matches(stateMarkers) && !bar.querySelector(stateMarkers + ', ' + groupFilterLabelMark)
            && ['all', 'groups', 'unread'].every(kind => options.get(kind)?.matches(groupFilterButtonSelector) && canClickGroupFilter(options.get(kind)))) {
          const editor = ownedGroupsSearch(container, side, null, 'all');
          if (editor && groupSearchProbeValue(editor.editor) === '') unknownStart = { bar, options, groups, searchMode:'all', key:'unknown' };
        }
        issues.add('active-unobserved');
        continue;
      }
      matches.push({bar, options, groups, overflow, searchMode,
        business:Boolean(all && overflow), selected:options.get(key), key});
    }
    if (matches.length === 1 && families.length === 1 && !issues.has('controls-conflicting')) {
      const state = matches[0];
      if (!allowSearchOnly || state.key === 'groups' || (state.searchMode !== 'groups' && !ownedGroupsSearch(container, side, searchProbe))) return state;
      if (details) details.filterToolbarDetail = 'active-conflicting';
      return null;
    }
    if (unknownStart && !matches.length && families.length === 1 && !issues.has('controls-conflicting') && !issues.has('active-conflicting')) return unknownStart;
    if (allowSearchOnly && families.length <= 1 && !issues.has('controls-conflicting') && !issues.has('active-conflicting')) {
      const searchOnly = ownedGroupsSearch(container, side, searchProbe);
      if (searchOnly && groupSearchControlsAgree(side, scoped)) return { key:'groups', searchMode:'groups', searchOnly };
    }
    if (details) details.filterToolbarDetail = families.length > 1 ? 'controls-conflicting'
      : ['controls-conflicting', 'active-conflicting', 'active-unobserved', 'control-family-unverified'].find(issue => issues.has(issue)) || 'toolbar-not-found';
    return null;
  };
  const groupSearchProbeValue = editor => editor.isContentEditable ? editor.textContent : editor.value;
  const groupSearchProbeEditorOwned = lease => Boolean(lease && !lease.userEdited && groupMonitorOnly && backgroundCollectorRole
    && !inventoryOnly && window.__zhikeWsCaptureSession === captureSessionId && lease.editor.ownerDocument === document
    && lease.editor.isConnected && lease.side.isConnected && lease.editor.parentElement === lease.editorParent
    && lease.side.contains(lease.editor) && discoveryNodeVisible(lease.editor) && searchNodePainted(lease.editor)
    && !lease.editor.disabled && !lease.editor.readOnly && !lease.editor.form
    && !lease.editor.closest(`${foreignGroupSearchContext}, [aria-disabled="true"], [aria-readonly="true"], [inert]`)
    && (lease.textFilter
      ? lease.editor.matches(plainSearchField) && explicitlySelectedFilter(groupFilterScope(lease.container, lease.side), 'groups') === lease.textFilter
      : semanticSearchEditor(lease.editor)));
  const prepareGroupSearchProbe = (container, side) => {
    if (!groupMonitorOnly || !backgroundCollectorRole || inventoryOnly || navigator.onLine === false
        || window.__zhikeWsCaptureSession !== captureSessionId || !container || !side) return null;
    const scope = groupFilterScope(container, side, null, true);
    const textFilter = explicitlySelectedFilter(scope, 'groups');
    const search = scope?.key === 'groups' && ownedGroupsSearch(container, side, null, 'groups', textFilter);
    if (!search || groupSearchProbeValue(search.editor) !== '') return null;
    const lease = { ...search, side, container, editorParent:search.editor.parentElement,
      priorFocus:document.activeElement, probeText:null, focused:false, userEdited:false };
    return groupSearchProbeEditorOwned(lease) ? lease : null;
  };
  const groupSearchProbeCurrent = (lease, expectedText) => {
    if (!groupSearchProbeEditorOwned(lease) || navigator.onLine === false || groupSearchProbeValue(lease.editor) !== expectedText
        || (expectedText && (lease.probeText !== expectedText || document.activeElement !== lease.editor))) return false;
    const container = listContainer();
    if (!container) return false;
    const probe = { ...lease, expectedText };
    const search = ownedGroupsSearch(container, lease.side, probe, 'groups', lease.textFilter);
    const state = groupFilterScope(container, lease.side, null, true, probe);
    return state?.key === 'groups' && search?.editor === lease.editor && search.root === lease.root;
  };
  const mutateGroupSearchProbe = (lease, previous, next) => {
    const { editor } = lease;
    if (!groupSearchProbeEditorOwned(lease) || groupSearchProbeValue(editor) !== previous) return false;
    const view = editor.ownerDocument.defaultView;
    if (!view?.InputEvent) return false;
    const inputType = next ? 'insertText' : 'deleteContentBackward';
    const input = { inputType, data:next || null, bubbles:true, composed:true };
    const allowed = editor.dispatchEvent(new view.InputEvent('beforeinput', { ...input, cancelable:true }));
    if (!groupSearchProbeEditorOwned(lease)) return false;
    if (!allowed) return groupSearchProbeValue(editor) === next;
    if (groupSearchProbeValue(editor) !== previous || (next && lease.textFilter && !groupSearchProbeCurrent(lease, previous))) return false;
    if (editor.matches('input')) {
      // The native setter leaves React's tracked value to be updated by the
      // input event in the same order as keyboard input.
      const setter = Object.getOwnPropertyDescriptor(view.HTMLInputElement.prototype, 'value')?.set;
      if (!setter) return false;
      setter.call(editor, next);
    } else if (next) {
      const caret = document.createRange();
      caret.selectNodeContents(editor);
      caret.collapse(false);
      const node = editor.ownerDocument.createTextNode(next);
      caret.insertNode(node);
      caret.setStartAfter(node);
      caret.collapse(true);
      document.getSelection()?.removeAllRanges();
      document.getSelection()?.addRange(caret);
    } else {
      // React may rewrap the text during the probe. Remove only the exact
      // synthetic text, preserving its latest editor structure.
      const tree = document.createTreeWalker(editor, view.NodeFilter.SHOW_TEXT);
      for (let node = tree.nextNode(); node; node = tree.nextNode()) node.replaceData(0, node.length, '');
    }
    editor.dispatchEvent(new view.InputEvent('input', input));
    return groupSearchProbeEditorOwned(lease) && groupSearchProbeValue(editor) === next;
  };
  const restoreGroupSearchProbe = (lease, keepFocus = false) => {
    if (!lease) return false;
    const { editor, priorFocus } = lease;
    let restored = groupSearchProbeEditorOwned(lease) && groupSearchProbeValue(editor) === '';
    try {
      if (!restored && lease.probeText && groupSearchProbeValue(editor) === lease.probeText)
        restored = mutateGroupSearchProbe(lease, lease.probeText, '');
    } finally {
      if (!keepFocus || !restored) {
        if (lease.onUserEdit) editor.removeEventListener('input', lease.onUserEdit, true);
        lease.onUserEdit = null;
        if (lease.focused && groupSearchProbeEditorOwned(lease) && document.activeElement === editor) {
          if (priorFocus?.isConnected && priorFocus !== document.body && typeof priorFocus.focus === 'function')
            priorFocus.focus({ preventScroll:true });
          else editor.blur();
        }
        lease.focused = false;
      }
    }
    return restored;
  };
  const focusGroupSearchProbe = lease => {
    if (!groupSearchProbeCurrent(lease, '')) return false;
    const { editor } = lease;
    if (lease.onUserEdit) return document.activeElement === editor;
    if (document.activeElement !== lease.priorFocus && document.activeElement !== editor) return false;
    lease.onUserEdit = event => { if (event.isTrusted) lease.userEdited = true; };
    editor.addEventListener('input', lease.onUserEdit, true);
    if (document.activeElement !== editor) {
      lease.focused = true;
      editor.focus({ preventScroll:true });
    }
    if (document.activeElement === editor && groupSearchProbeCurrent(lease, '')) return true;
    restoreGroupSearchProbe(lease);
    return false;
  };
  const writeGroupSearchProbe = (lease, probeText) => {
    if (!lease || lease.probeText || typeof probeText !== 'string' || !/^zhike-group-probe-[0-9a-f]{16,32}$/.test(probeText)
        || !focusGroupSearchProbe(lease)) return false;
    lease.probeText = probeText;
    if (mutateGroupSearchProbe(lease, '', probeText)) return true;
    restoreGroupSearchProbe(lease);
    return false;
  };
  // A visible group name is an operator aid for this scan, never a peer ID.
  let unverifiedGroupNames = null;
  let unverifiedGroupNamesTruncated = false;
  const groupUnreadBadgeSelector = '[data-testid="unread-count"], [data-testid="cell-frame-unread-count"]';
  const groupUnreadLabel = input => String(input || '').trim().match(/^([0-9０-９]{1,6})\s*(?:条未读消息|條未讀訊息|則未讀訊息)\s*[，,:：]?\s*(.*)$/u);
  const groupAccessibleLabelTitle = input => {
    const value = String(input || '').trim();
    const decoration = groupUnreadLabel(value);
    return decoration ? decoration[2].trim() : value;
  };
  const groupRowActionSelector = 'div[tabindex="0"], [role="button"][tabindex="0"]';
  const groupRowLabelOwners = (row, cell) => {
    if (!cell) return [row];
    // Use the primary chat cell or its immediate conversation controls.
    // Descendant actions, preview labels and unread badges are separate owners.
    return [...new Set([row, cell, ...Array.from(cell.children || []).filter(node =>
      node.matches?.(groupRowActionSelector) && groupRowSourceVisible(node, row)
      && !node.closest?.(groupRowPreviewContext + ', [data-testid*="action" i], [aria-haspopup]'))])];
  };
  const checkedGroupVisibleTitle = input => {
    const value = String(input || '').trim().normalize('NFC');
    return value && value.length <= 100 && !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(value)
      && !/(?:https?:\/\/|@(?:g\.us|c\.us|s\.whatsapp\.net|lid)\b)/i.test(value) && !/^\+?[\d ().-]{7,}$/.test(value) ? value : '';
  };
  const visibleGroupTitle = owner => {
    const ignored = '[role="menu"], time, [data-testid*="last-msg" i], [data-testid*="preview" i], [data-testid*="quoted" i], [data-testid*="participant" i], [data-testid*="member" i], [data-testid*="action" i], .message-in, .message-out';
    const cell = groupRowPrimaryCell(owner);
    for (const selector of ['[data-testid="cell-frame-title"] span[dir="auto"][title]', '[data-testid="cell-frame-title"]', 'span[dir="auto"][title]']) {
      for (const node of owner.querySelectorAll?.(selector) || []) {
        if (!groupRowSourceVisible(node, owner) || !groupRowCellOwned(node, owner, cell)
            || node.closest?.(ignored + ', ' + groupUnreadBadgeSelector)) continue;
        const control = node.closest?.('button, [role="button"]');
        // A chat row can itself be focusable. Skip nested action buttons,
        // unless the named title sits in the primary conversation cell.
        if (control && !control.contains?.(owner) && !control.matches?.(groupRowOwnerSelector)
            && !(node.closest?.('[data-testid="cell-frame-title"]') && control.matches?.('[role="button"]')
              && owner.contains?.(control) && control.closest(groupRowOwnerSelector))) continue;
        const value = String(node.textContent || '').trim();
        const literal = node.getAttribute('title');
        const decoration = groupUnreadLabel(value);
        const badge = decoration && Array.from(node.children || []).some(child => {
          const label = groupUnreadLabel(child.getAttribute('aria-label') || child.textContent);
          return label && !label[2] && label[1] === decoration[1]
            && (child.matches?.(groupUnreadBadgeSelector) || (child.matches?.('span[aria-label]:not([title])')
              && !child.children.length && child.textContent.trim() === label[0]));
        });
        // A separately owned literal title wins, even if it starts with the
        // same characters as a localized unread badge.
        const title = checkedGroupVisibleTitle(badge && (!literal || literal === value) ? decoration[2] : literal || value);
        if (title) return title;
      }
    }
    const labels = new Set(groupRowLabelOwners(owner, cell)
      .filter(node => groupRowSourceVisible(node, owner))
      .map(node => checkedGroupVisibleTitle(groupAccessibleLabelTitle(node.getAttribute('aria-label')))).filter(Boolean));
    return labels.size === 1 ? labels.values().next().value : '';
  };
  const observeGroupTitle = owner => {
    if (!unverifiedGroupNames || unverifiedGroupNamesTruncated) return;
    const name = visibleGroupTitle(owner);
    if (!name || unverifiedGroupNames.has(name)) return;
    if (unverifiedGroupNames.size === 30) unverifiedGroupNamesTruncated = true;
    else unverifiedGroupNames.add(name);
  };
  const groupNamePreview = () => groupMonitorOnly && unverifiedGroupNames
    ? { unverifiedGroupNames:[...unverifiedGroupNames], unverifiedGroupNamesTruncated } : {};
  const readConversationRow = (row, index, observeNames, filteredGroups, collectStructure) => {
    const binding = groupMonitorOnly ? groupRowBinding(row, filteredGroups && groupFilterRun?.phase === 'scanning', Boolean(collectStructure)) : null;
    const identity = conversationIdentityFromRow(row, binding);
    if (isNavigationRow(row, identity)) return null;
    if (groupMonitorOnly) {
      if (!groupCatalogJid.test(identity)) {
        // A recognized direct peer never becomes a group name preview, even
        // when the row also exposes a group peer. Count that disagreement.
        if (binding.groups.size > 1 || (binding.direct && binding.groups.size)) {
          collectStructure?.(row, binding);
          return { unverifiedGroup:true, conversationKey:'', rowIdentityIssue:'conflicting' };
        }
        if (binding.direct) return null;
        const type = conversationTypeFromNode(row);
        if (type.conversationType === 'direct') return null;
        collectStructure?.(row, binding);
        if (!type.isGroup && !filteredGroups) return null;
        if (observeNames && (filteredGroups || type.source === 'dom-group')) observeGroupTitle(row);
        return { unverifiedGroup:true, conversationKey:'', rowIdentityIssue:binding.identityFieldPresent ? 'unusable-field' : 'missing-field' };
      }
      const name = visibleGroupTitle(row) || primaryConversationTitles(row)[0] || identity;
      const group = { index, conversationKey:identity, externalId:identity, displayName:name, title:name, conversationType:'group', isGroup:true,
        identityEvidence:binding.identityEvidence };
      Object.defineProperty(group, '__node', { value:row, enumerable:false });
      return group;
    }
    const primaryTitles = primaryConversationTitles(row);
    const labels = [row, ...row.querySelectorAll('[aria-label], [aria-description], [title], [data-pre-plain-text]')].map(node => clean(node.getAttribute?.('aria-label') || node.getAttribute?.('aria-description') || node.getAttribute?.('title') || node.getAttribute?.('data-pre-plain-text') || '')).filter(Boolean);
    const pageText = labels.join(' ').slice(0, 2000);
    const displayName = stripSystem(clean(primaryTitles[0] || row.querySelector('[title], span[dir="auto"]')?.getAttribute('title') || row.querySelector('span[dir="auto"]')?.textContent || labels[0] || '')).slice(0, 200);
    const previewNode = row.querySelector('[data-testid*="last-msg"], [data-testid*="message"], [data-testid*="preview"], [aria-description], span[title]');
    const preview = stripSystem(previewNode?.getAttribute?.('aria-label') || previewNode?.getAttribute?.('aria-description') || previewNode?.getAttribute?.('title') || previewNode?.textContent || text(row)).slice(-500);
    const externalId = (identity || compactId(displayName || pageText)).slice(0, 200);
    const timeNode = row.querySelector('time, [data-testid*="time"], [aria-label*="AM"], [aria-label*="PM"]');
    const lastMessageAt = clean(timeNode?.getAttribute?.('datetime') || timeNode?.getAttribute?.('aria-label') || timeNode?.getAttribute?.('title') || '').slice(0, 100);
     const badge = unreadBadgeState(row);
     const rowRole = clean(row.getAttribute?.('role')).toLocaleLowerCase();
     const rowTestId = clean(row.getAttribute?.('data-testid')).toLocaleLowerCase();
     const unreadStateKnown = Boolean(identity || /^(?:cell-frame-container|chat-list-item|chat-row)$/.test(rowTestId) || (/^(?:row|listitem)$/.test(rowRole) && displayName));
     const unreadCount = badge.unreadCount;
     const unread = unreadState({ unreadCount, unreadMarker:badge.unreadMarker, unread:badge.unread, unreadStateKnown, displayName:unreadStateKnown ? displayName : '', title:unreadStateKnown ? displayName : '', conversationKey:unreadStateKnown ? externalId : '', externalId:unreadStateKnown ? externalId : '' });
      const typeEvidence = conversationTypeFromNode(row, identity, displayName);
      const rowFingerprint = compactId(`timestamp-v4-direction-v4-type-v1|${externalId}|${preview}|${lastMessageAt}|${unreadCount}|${typeEvidence.conversationType}`);
      const typeStatus = typeEvidence.conversationType === 'group' ? 'skipped-group' : typeEvidence.conversationType === 'unknown' ? 'retryable' : '';
      const result = { index, conversationKey: externalId, externalId, displayName, title:displayName, lastMessagePreview:preview, previewText:preview, preview, lastMessageAt, unreadCount, unread:unread.unread, uncertainUnread:unread.uncertainUnread, unreadStateKnown, unreadMarker:unread.unreadMarker, conversationType:typeEvidence.conversationType, isGroup:typeEvidence.isGroup, vipGroup:typeEvidence.vipGroup === true, conversationTypeSource:typeEvidence.source, status:typeStatus || (unread.unread || unread.uncertainUnread ? 'skipped_unread' : 'queued'), coverage:typeEvidence.conversationType === 'group' ? 'excluded-group' : typeEvidence.conversationType === 'unknown' ? 'conversation-type-unresolved' : '', cursor:rowFingerprint, lastMessageFingerprint:rowFingerprint, listText:pageText, previewOnly:true, visibleOnly:true };
     if (inventoryOnly && typeEvidence.conversationType === 'direct' && row.closest?.('#pane-side') && row.getClientRects?.().length) {
       const pn = value => /^(\d+)@(c\.us|s\.whatsapp\.net)$/.test(value || '') ? value.replace('@c.us','@s.whatsapp.net') : '';
       const fields = ['data-jid','data-chat-id','data-contact-id','data-id'].map(k => row.getAttribute(k) || '');
       const identities = fields.map(v=>/^(?:true|false)_(\d+@(?:lid|c\.us|s\.whatsapp\.net))_[a-f0-9]{16,128}$/i.exec(v)?.[1] || v);
       const phones = [...new Set(identities.map(pn).filter(Boolean))];
       const lids = [...new Set(identities.filter(v => /^\d+@lid$/.test(v)))];
       const stable = identities.some(v=>v===externalId || (pn(v) && pn(v)===pn(externalId))) && (pn(externalId) || /^\d+@lid$/.test(externalId));
       if (stable && phones.length <= 1 && lids.length <= 1 && !fields.some(v=>v.endsWith('@g.us'))) {
         const owner = pn(document.querySelector('#app')?.getAttribute('data-self-jid'));
         const outboundKey = fields.find(v=>/^true_\d+@(?:c\.us|s\.whatsapp\.net)_[A-F\d]{16,128}$/i.test(v)) || '';
         const count = row.getAttribute('data-unread-count');
         const flag = row.getAttribute('data-unread');
         const positive = unread.unread || flag === 'true' || (/^\d+$/.test(count || '') && Number(count) > 0);
         const zero = (count === null || count === '0') && (flag === null || flag === 'false') &&
           (count === '0' || flag === 'false' || /^(?:0 unread messages?|0\s*条未读消息)$/i.test(row.getAttribute('aria-label') || ''));
         Object.defineProperty(result, 'webRow', {value:{owner,lid:lids[0] || '',phone:phones[0] || '',outboundKey,
           state:positive ? 'unread' : zero && !unread.uncertainUnread ? 'read' : 'unknown'} });
       }
     }
     try {
       Object.defineProperty(result, '__node', { value:row, enumerable:false });
       Object.defineProperty(result, '__identityTitles', { value:primaryTitles, enumerable:false });
     } catch {}
     return result;
  };
  const groupRowStructureSampleLimit = 6;
  const groupRowStructureScanCurrent = (container, diagnostics) => {
    const run = groupFilterRun;
    if (!groupMonitorOnly || !diagnostics || diagnostics.rowStructure || run?.phase !== 'scanning' || (run.bindingsOnly && !run.searchOnly)
        || !/^[0-9a-f]{32}$/.test(run.token)
        || window.__zhikeWsCaptureSession !== captureSessionId || listContainer() !== container || typeof document.createTreeWalker !== 'function') return false;
    const state = groupFilterScope(container, run.side, null, Boolean(run.searchOnly));
    if (run.searchOnly) return sameGroupsSearch(state?.searchOnly, run.searchOnly);
    return state?.key === 'groups' && (!state.business || state.searchMode !== 'all' || hasLinkedGroupFilterPanel(state.groups, container, run.side));
  };
  const groupRowInSampleViewport = (row, viewport) => {
    const rect = row.getBoundingClientRect();
    return Math.min(rect.right, viewport.right, window.innerWidth) > Math.max(rect.left, viewport.left, 0)
      && Math.min(rect.bottom, viewport.bottom, window.innerHeight) > Math.max(rect.top, viewport.top, 0)
      && searchNodePainted(row);
  };
  const readRows = (container, diagnostics) => {
    const nodes = rowNodes(container);
    const observeNames = Boolean(groupMonitorOnly && diagnostics && unverifiedGroupNames);
    const filteredGroups = observeNames && groupFilterState(container)?.key === 'groups';
    const sampled = groupRowStructureScanCurrent(container, diagnostics) ? [] : null;
    const sampleViewport = sampled ? container.getBoundingClientRect() : null;
    const collectStructure = sampled && ((row, binding) => sampled.push({ row, binding }));
    const rows = nodes.map((row, index) => readConversationRow(row, index, observeNames, filteredGroups,
      sampled && sampled.length <= groupRowStructureSampleLimit && groupRowInSampleViewport(row, sampleViewport) ? collectStructure : null))
      .filter(row => row && (row.unverifiedGroup || row.displayName || row.externalId || row.lastMessagePreview));
    if (diagnostics) {
      diagnostics.observedRows = Math.max(diagnostics.observedRows, Math.min(50000, nodes.length));
      const unidentified = rows.filter(row => row.unverifiedGroup).length;
      diagnostics.unidentifiedGroupRows = Math.max(diagnostics.unidentifiedGroupRows, Math.min(50000, unidentified));
      diagnostics.hasUnidentifiedGroups = diagnostics.unidentifiedGroupRows > 0;
      if (sampled?.length) diagnostics.rowStructure = sampleGroupRowStructure(sampled);
      if (unidentified && (filteredGroups || sampled?.length)) {
        // One bounded diagnostic per scan. Prefer conflicts even when an earlier viewport had only titles.
        for (const issue of ['conflicting', 'unusable-field', 'missing-field']) {
          if (diagnostics.rowIdentityIssue === issue) break;
          if (rows.some(row => row.rowIdentityIssue === issue)) { diagnostics.rowIdentityIssue = issue; break; }
        }
      }
    }
    return rows;
  };
  const groupDiscoveryHeaderSelector = 'header, [data-testid*="conversation-header" i], [data-testid*="chat-header" i], [data-testid="conversation-info-header"]';
  const groupDiscoveryPaneSelector = '[data-testid="conversation-panel-wrapper"], [data-testid="conversation-panel-body"], [data-testid="conversation-panel-messages"]';
  const groupDiscoveryOtherContext = '[role="menu"], [data-testid*="quoted" i], [data-testid*="reply-preview" i], [data-testid*="link-preview" i], [data-testid*="action" i], [data-testid*="participant" i], [data-testid*="member" i], .message-in, .message-out, [data-testid="msg-container"], [data-testid="message-container"]';
  const groupDiscoveryOwnerVisible = node => discoveryNodeVisible(node) && !node.closest?.(groupDiscoveryOtherContext);
  const bareDirectPeer = /^[a-z0-9._-]{1,195}(?::\d{1,6})?@(?:c\.us|s\.whatsapp\.net|lid)$/i;
  const groupPeerAttributes = ['data-group-id', 'data-chat-id', 'data-jid', 'data-id', 'data-contact-id'];
  const groupDiscoveryBinding = nodes => {
    const groups = new Set();
    let direct = false;
    for (const node of nodes) {
      for (const attribute of groupPeerAttributes) {
        const value = clean(node.getAttribute(attribute)).toLowerCase();
        if (attribute === 'data-id' && /^(?:true|false)_/.test(value)) continue;
        if (bareDirectPeer.test(value) || (attribute === 'data-contact-id' && /^\d{5,25}$/.test(value))) direct = true;
        else if (attribute !== 'data-contact-id' && groupCatalogJid.test(value)) groups.add(value);
        else if (attribute === 'data-group-id' && /^(?:\d{5,195}|\d{5,20}-\d{1,20})$/.test(value)) groups.add(`${value}@g.us`);
      }
      if (['data-chat-type', 'data-conversation-type', 'data-thread-type'].some(attribute =>
        /^(?:direct|private|individual|contact|user|one-to-one|1:1)$/i.test(clean(node.getAttribute(attribute))))
        || clean(node.getAttribute('data-is-group')).toLowerCase() === 'false') direct = true;
    }
    return { groups, direct };
  };
  const groupRowCellSelector = '[role="gridcell"], [data-testid="cell-frame-container"]';
  const groupRowOwnerSelector = groupRowCellSelector + ', [data-testid="chat-list-item"], [data-testid="chat-row"]';
  const groupRowBoundarySelector = '[role="row"], [role="listitem"], [data-testid="chat-list-item"], [data-testid="chat-row"]';
  const groupRowPreviewFrameSelector = '[data-testid="last-msg"], [data-testid="last-msg-container"], [data-testid="cell-frame-secondary"], [data-testid="message-preview"]';
  const groupRowPreviewContext = groupRowPreviewFrameSelector + ', [data-testid*="preview" i], [data-testid*="last-msg" i]';
  const groupRowAlternatePeerAttributes = ['id', 'data-row-id', 'data-chat-jid', 'data-conversation-jid', 'data-conversation-id'];
  const groupRowPeerShape = /@(?:g\.us|c\.us|s\.whatsapp\.net|lid)(?:$|\b)|^(?:true|false)_/i;
  const exactGroupRowPeer = /^\d{5,20}(?:-\d{1,20})?@g\.us$/i;
  const groupRowSourceVisible = (node, row) => {
    if (!groupDiscoveryOwnerVisible(node) || node.closest?.('blockquote, [inert], [role="alertdialog"], [data-testid*="forward" i], [data-testid*="avatar" i], .selectable-text')) return false;
    const anchor = node.closest?.('a, [role="link"]');
    const foreignRow = node.closest?.(groupRowBoundarySelector);
    return (!anchor || anchor === row) && (!foreignRow || foreignRow === row || !row.contains(foreignRow));
  };
  const groupRowPrimaryCell = row => {
    if (row.matches?.(groupRowCellSelector) && !row.closest?.(groupRowPreviewContext)) return row;
    const cells = Array.from(row.querySelectorAll?.(groupRowCellSelector) || []).filter(cell =>
      cell.matches?.(groupRowCellSelector) && groupRowSourceVisible(cell, row) && !cell.closest?.(groupRowPreviewContext));
    const roots = cells.filter(cell => !cells.some(other => other !== cell && other.contains(cell)));
    if (roots.length === 1) return roots[0];
    const titled = roots.filter(cell => Array.from(cell.querySelectorAll('[data-testid="cell-frame-title"]')).some(title => groupRowSourceVisible(title, row)));
    return titled.length === 1 ? titled[0] : null;
  };
  const groupRowCellOwned = (node, row, primaryCell) => {
    const cell = node.closest?.(groupRowCellSelector);
    return !cell || cell === row || !row.contains(cell) || Boolean(primaryCell?.contains(cell));
  };
  const groupRowOwnAction = (node, row) => {
    if (!node.matches?.('div[data-chat-id][tabindex], button[data-chat-id][tabindex], [role="button"][data-chat-id][tabindex]')
        || !node.querySelector?.('[data-testid="cell-frame-title"]')) return false;
    const cell = node.parentElement?.closest?.('[role="gridcell"], [data-testid="cell-frame-container"]');
    return Boolean(cell && (cell === row || row.contains(cell)));
  };
  const groupRowOwners = (row, primaryCell = groupRowPrimaryCell(row)) => {
    const identityOwners = Array.from(row.querySelectorAll?.(
      '[data-group-id], [data-jid], [data-chat-id], [data-contact-id], [data-id], [data-message-id], [id], [data-row-id], [data-chat-jid], [data-conversation-jid], [data-conversation-id], [data-chat-type], [data-conversation-type], [data-thread-type], [data-is-group], [aria-selected="true"], [aria-current="true"]') || []).filter(node =>
      (node.parentElement === row || node.matches?.(groupRowOwnerSelector) || groupRowOwnAction(node, row)) && groupRowSourceVisible(node, row)
      && groupRowCellOwned(node, row, primaryCell));
    return [row, ...identityOwners].filter(node => !node.closest?.(groupRowPreviewContext));
  };
  // On some versions the list item's own last-message envelope is the only
  // machine-readable peer. Only the remote field identifies the conversation.
  // A nested quote, sender ID, preview text or link cannot supply this binding.
  const listEnvelopePeer = /^(?:true|false)_(\d{5,20}(?:-\d{1,20})?@g\.us|\d{1,20}(?::\d{1,6})?@(?:c\.us|s\.whatsapp\.net|lid))_[a-z0-9.-]{1,160}(?:_\d{1,25}(?::\d{1,6})?@(?:c\.us|s\.whatsapp\.net|lid))?$/i;
  const groupRowBinding = (row, confirmedFilter = false, inspectStructure = false) => {
    const primaryCell = inspectStructure ? groupRowPrimaryCell(row) : undefined;
    const owners = groupRowOwners(row, primaryCell).filter(node => groupRowSourceVisible(node, row));
    const binding = groupDiscoveryBinding(owners);
    const coreOwners = new Set(owners.filter(node => node === row || node.matches?.(groupRowOwnerSelector) || groupRowOwnAction(node, row)));
    binding.identityFieldPresent = owners.some(node => groupPeerAttributes.some(attribute => {
      const value = clean(node.getAttribute(attribute));
      return value && (attribute !== 'data-id' || groupRowPeerShape.test(value));
    }));
    // A generic DOM ID is useful only when the entire value is an actual
    // scoped machine peer. Position IDs and numeric row indices are not JIDs.
    for (const owner of coreOwners) {
      for (const attribute of groupRowAlternatePeerAttributes) {
        const value = clean(owner.getAttribute(attribute)).toLowerCase();
        if (value && (!['id', 'data-row-id'].includes(attribute) || groupRowPeerShape.test(value))) binding.identityFieldPresent = true;
        if (exactGroupRowPeer.test(value)) binding.groups.add(value);
        else if (bareDirectPeer.test(value)) binding.direct = true;
      }
    }
    binding.identityEvidence = binding.groups.size === 1 ? 'owned-row-jid' : '';
    const envelopeGroups = new Set();
    let rowOwnsEnvelope = false;
    const frames = Array.from(row.querySelectorAll?.(groupRowPreviewFrameSelector) || []).filter(node => node.matches?.(groupRowPreviewFrameSelector));
    const frameCell = frames.length ? (inspectStructure ? primaryCell : groupRowPrimaryCell(row)) : null;
    const envelopeOwners = new Set([...coreOwners, ...frames]);
    if (inspectStructure) binding.structureSources = { primaryCell, checked: new Set(owners) };
    for (const owner of envelopeOwners) {
      if (!groupRowSourceVisible(owner, row) || owner.closest?.('a, [data-testid*="reply" i]')
          || (!coreOwners.has(owner) && !groupRowCellOwned(owner, row, frameCell))) continue;
      binding.structureSources?.checked.add(owner);
      // The marker must be on the frame itself. Never descend into its payload.
      for (const attribute of ['data-id', 'data-message-id']) {
        const value = clean(owner.getAttribute(attribute));
        if (value && (attribute === 'data-message-id' || groupRowPeerShape.test(value))) binding.identityFieldPresent = true;
        const match = listEnvelopePeer.exec(value);
        if (!match) continue;
        const peer = match[1].toLowerCase();
        if (!groupCatalogJid.test(peer)) { binding.direct = true; continue; }
        envelopeGroups.add(peer);
        if (coreOwners.has(owner)) rowOwnsEnvelope = true;
      }
    }
    if (!envelopeGroups.size) return binding;
    const groupMarker = owners.some(node => node.getAttribute('data-is-group') === 'true'
      || ['data-chat-type', 'data-conversation-type', 'data-thread-type'].some(key => /^(?:group|group-chat)$/i.test(node.getAttribute(key) || '')));
    // A previously approved target may be off-screen in the restored All
    // list. An active visit can match only its exact peer on the owned frame.
    const target = groupMonitorState.visit?.target;
    const matchesVisit = target && groupMonitorState.enabled && Number.isSafeInteger(target.targetGrantEpoch)
      && target.targetGrantEpoch > 0 && groupMonitorTarget(target.groupJid) === target && envelopeGroups.has(target.groupJid.toLowerCase());
    if (rowOwnsEnvelope || binding.groups.size || groupMarker || confirmedFilter || matchesVisit) {
      for (const peer of envelopeGroups) binding.groups.add(peer);
      if (!binding.identityEvidence && binding.groups.size === 1)
        binding.identityEvidence = rowOwnsEnvelope ? 'owned-row-envelope' : 'scoped-preview-envelope';
    }
    return binding;
  };
  const groupRowStructureAttributes = [...groupPeerAttributes, ...groupRowAlternatePeerAttributes, 'data-message-id'];
  const sampleGroupRowStructure = candidates => {
    const sampledRows = Math.min(candidates.length, groupRowStructureSampleLimit);
    const maxNodesPerRow = 40;
    let truncated = candidates.length > sampledRows;
    let neutralPeerRows = 0, nestedPeerRows = 0, conflictingPeerRows = 0;
    for (const { row, binding } of candidates.slice(0, sampledRows)) {
      const { primaryCell, checked } = binding.structureSources;
      const peers = new Set(binding.groups);
      let direct = binding.direct, neutralPeer = false, nestedPeer = false;
      const walker = document.createTreeWalker(row, NodeFilter.SHOW_ELEMENT);
      let node = walker.nextNode();
      for (let seen = 0; node && seen < maxNodesPerRow; seen++, node = walker.nextNode()) {
        if (checked.has(node) || !discoveryNodeVisible(node)) continue;
        const action = node.closest('button, [role="button"]');
        const nested = !groupRowSourceVisible(node, row) || !groupRowCellOwned(node, row, primaryCell)
          || Boolean(node.closest(groupRowPreviewContext)) || Boolean(action && action !== row && !checked.has(action));
        if (!nested && !node.matches('div:not([role], [tabindex]), span:not([role], [tabindex])')) continue;
        for (const attribute of groupRowStructureAttributes) {
          const raw = node.getAttribute(attribute);
          if (!raw || raw.length > 320) continue;
          const value = raw.trim().toLowerCase();
          const remote = attribute === 'data-id' || attribute === 'data-message-id' ? listEnvelopePeer.exec(value)?.[1] : null;
          const peer = remote || value;
          const group = attribute !== 'data-contact-id' && (attribute !== 'data-message-id' || remote) && exactGroupRowPeer.test(peer);
          if (nested) { if (group) nestedPeer = true; continue; }
          if (group) { peers.add(peer); neutralPeer = true; }
          else if (bareDirectPeer.test(peer)) direct = true;
        }
      }
      truncated ||= Boolean(node);
      if (nestedPeer) nestedPeerRows++;
      if (peers.size > 1 || (direct && peers.size)) conflictingPeerRows++;
      else if (neutralPeer) neutralPeerRows++;
    }
    // This result is display-only. No sampled values or DOM nodes leave the
    // function, and the catalog continues to use only groupRowBinding.
    return { sampledRows, truncated, neutralPeerRows, nestedPeerRows, conflictingPeerRows };
  };
  const secondaryGroupPane = 'aside, [role="complementary"], [role="dialog"], [role="alertdialog"], [data-testid="drawer-right"], [data-testid="group-info-drawer"]';
  const currentGroupPaneProof = () => {
    const main = document.querySelector('#main');
    if (!groupDiscoveryOwnerVisible(main)) return { openedPane:'no-visible-pane' };
    if (Array.from(document.querySelectorAll('#main')).some(node => node !== main && groupDiscoveryOwnerVisible(node)))
      return { openedPane:'conflicting-binding' };
    // A secondary information drawer can keep its previous group while the conversation changes.
    const primaryOwner = node => groupDiscoveryOwnerVisible(node)
      && !node.closest?.(`${secondaryGroupPane}, blockquote, [inert]`);
    const headers = Array.from(main.querySelectorAll(groupDiscoveryHeaderSelector)).filter(primaryOwner);
    if (!headers.length) return { openedPane:'missing-header' };
    const headerRoots = headers.filter(node => !headers.some(parent => parent !== node && parent.contains?.(node)));
    const headerProof = groupDiscoveryBinding(headers);
    const paneProof = groupDiscoveryBinding([main, ...Array.from(main.querySelectorAll(groupDiscoveryPaneSelector)).filter(primaryOwner)]);
    const proven = new Set([...headerProof.groups, ...paneProof.groups]);
    if (headerRoots.length !== 1 || headerProof.direct || paneProof.direct || proven.size > 1) return { openedPane:'conflicting-binding' };
    const groupJid = [...proven][0];
    const owningHeader = groupJid && headers.find(node => groupDiscoveryBinding([node]).groups.has(groupJid));
    return { main, header:headerRoots[0], headers, groupJid, owningHeader };
  };
  const currentGroupMessageRemotes = main => {
    // A header and its message rows can change on different frames. Read
    // only the envelope's remote identity.
    const envelope = /^(?:true|false)_([a-z0-9._:-]{1,195}@(g\.us|c\.us|s\.whatsapp\.net|lid))_[a-z0-9._:-]{1,160}(?:_(?:\d{5,25}@lid|\d{5,25}(?::\d{1,6})?@(?:c\.us|s\.whatsapp\.net)))?$/i;
    const remotes = new Set();
    for (const node of main.querySelectorAll('[data-id], [data-message-id]')) {
      const matches = [node.getAttribute('data-id'), node.getAttribute('data-message-id')].map(value => envelope.exec(value || '')).filter(Boolean);
      if (!matches.length || !discoveryNodeVisible(node) || node.closest(openedPaneForeignMessage) || !primaryOpenedMessageOwner(node, main)) continue;
      const ancestor = node.parentElement?.closest('[data-id], [data-message-id]');
      if (ancestor && main.contains(ancestor) && [ancestor.getAttribute('data-id'), ancestor.getAttribute('data-message-id')].some(value => envelope.test(value || ''))) continue;
      for (const match of matches) remotes.add(match[1].toLowerCase());
    }
    return remotes;
  };
  const taggedMessagesLane = '[data-testid="conversation-panel-messages"], [data-testid="conversation-panel-body"], [data-testid="conversation-panel-wrapper"], [data-scroll-capture], .copyable-area';
  const semanticMessagesLane = '[role="application"], [role="log"]';
  const openedPaneMessagesSelector = taggedMessagesLane + ', ' + semanticMessagesLane;
  const openedPaneMessageBubble = '.message-in, .message-out, [data-testid="msg-container"], [data-testid="message-container"]';
  const openedPaneForeignMessage = `${secondaryGroupPane}, blockquote, [inert], [role="menu"], [data-testid*="quoted" i], [data-testid*="reply-preview" i], [data-testid*="link-preview" i], [data-testid*="forwarded" i]`;
  const ownsOpenedMessageBubble = node => {
    if (node.matches(openedPaneMessageBubble)) return true;
    // Follow only a single, visible layout chain. A quote, attachment, or nested
    // message envelope cannot lend its bubble to an outer identity attribute.
    for (let depth = 0; depth <= 3; depth++) {
      const direct = Array.from(node.children).filter(child => child.matches(openedPaneMessageBubble));
      if (direct.length) return direct.length === 1 && discoveryNodeVisible(direct[0])
        && !direct[0].matches(openedPaneForeignMessage) && !direct[0].matches('[data-id], [data-message-id]');
      if (node.childElementCount !== 1) return false;
      node = node.firstElementChild;
      if (!node.matches('div, span') || node.matches('[data-id], [data-message-id], [data-testid], [aria-label], [tabindex], [contenteditable]')
          || (node.hasAttribute('role') && !node.matches('[role="presentation"], [role="none"]'))
          || node.matches(openedPaneForeignMessage) || !discoveryNodeVisible(node)) return false;
    }
    return false;
  };
  const primaryOpenedMessageOwner = (node, root) => {
    if (!ownsOpenedMessageBubble(node)) return false;
    const shell = node.parentElement?.closest(openedPaneMessageBubble);
    if (!shell || !root.contains(shell)) return true;
    // Some rendered bubbles keep direction on the outside and the serialized
    // envelope on the only message container inside. Never use a nested reply.
    if (!node.matches('[data-testid="msg-container"], [data-testid="message-container"]') || shell.childElementCount !== 1
        || !shell.matches('.message-in, .message-out') || shell.matches('.message-in.message-out, [data-id], [data-message-id]')
        || shell.parentElement?.closest(openedPaneMessageBubble)) return false;
    let parent = node.parentElement;
    for (let depth = 0; parent !== shell; depth++, parent = parent.parentElement) {
      if (depth >= 3 || parent.childElementCount !== 1 || !parent.matches('div, span') || !discoveryNodeVisible(parent)
          || parent.matches('[class*="quoted" i], [class*="reply-preview" i], [class*="link-preview" i], [class*="forwarded" i]')
          || parent.getAttributeNames().some(key => !['class','style','dir','role'].includes(key))
          || (parent.hasAttribute('role') && !parent.matches('[role="presentation"], [role="none"]'))) return false;
    }
    return true;
  };
  const openedPanePrimaryHeader = 'header, [data-testid="conversation-header"], [data-testid="chat-header"], [data-testid="conversation-info-header"]';
  const openedPaneForeignHeader = `${openedPaneForeignMessage}, [role="alertdialog"], [role="search"], [role="toolbar"], nav, form, article, a, [role="link"]`;
  const openedPaneMessageEnvelope = /^(?:true|false)_(\d{5,20}(?:-\d{1,20})?@g\.us|\d{1,25}(?::\d{1,6})?@(?:c\.us|s\.whatsapp\.net|lid))_([a-z0-9.-]{1,160})(?:_\d{1,25}(?::\d{1,6})?@(?:c\.us|s\.whatsapp\.net|lid))?$/i;
  const isNamedPrimaryTranscript = (node, main, header) => {
    if (node.contains(header) || !(header.compareDocumentPosition(node) & 4)
        || !/^(?:message list|chat messages|消息列表|聊天消息|訊息列表|訊息清單|聊天訊息)$/u.test(groupFilterText(node.getAttribute('aria-label')))) return false;
    // A secondary application (for example a media viewer) may itself show
    // messages. Accept this fallback only in the chat's own layout wrappers.
    for (let owner = node; owner !== main; owner = owner.parentElement) {
      if (!owner.matches('div, section') || owner.matches('[contenteditable], [data-id], [data-message-id], [aria-haspopup]')
          || (owner !== node && (owner.hasAttribute('data-testid')
            || (owner.hasAttribute('role') && !owner.matches('[role="presentation"], [role="none"]'))))) return false;
    }
    return true;
  };
  const openedGroupMessagePaneOwners = () => {
    const { main, header, headers, groupJid } = currentGroupPaneProof();
    if (!main) return null;
    const primary = node => groupDiscoveryOwnerVisible(node) && !node.closest(openedPaneForeignMessage) && !header.contains(node);
    const candidates = Array.from(main.querySelectorAll(taggedMessagesLane)).filter(primary);
    const lanes = candidates.filter(node => !candidates.some(child => child !== node && node.contains(child)));
    const semantic = Array.from(main.querySelectorAll(semanticMessagesLane)).filter(node => primary(node) && isNamedPrimaryTranscript(node, main, header));
    if (!lanes.length && semantic.length === 1) {
      // The accessible message viewport can stand in for a platform-tagged
      // lane only if the current conversation has no other primary bubbles.
      const bubbles = main.querySelectorAll(openedPaneMessageBubble);
      if (bubbles.length > 512 || Array.from(bubbles).some(bubble => !semantic[0].contains(bubble)
          && !bubble.closest(openedPaneForeignMessage) && discoveryNodeVisible(bubble))) return null;
      lanes.push(semantic[0]);
    }
    if (lanes.length !== 1 || semantic.some(node => node !== lanes[0] && !node.contains(lanes[0]) && !lanes[0].contains(node))) return null;
    const headerJid = candidates.length && exactGroupRowPeer.test(groupJid || '') && header.matches(openedPanePrimaryHeader)
      && !header.closest(openedPaneForeignHeader) && groupDiscoveryBinding([header]).groups.has(groupJid) ? groupJid : '';
    return { main, header, headers, messages:lanes[0], groupJid, headerJid };
  };
  const snapshotOpenedGroupMessagePane = (capturePredecessor = false, observation = null) => {
    const conflict = () => {
      if (observation) observation.reason = 'identityConflict';
      return null;
    };
    const owners = openedGroupMessagePaneOwners();
    if (!owners) return null;
    const { header, messages, groupJid } = owners;
    const typedHeaderNodes = Array.from(header.querySelectorAll('[data-chat-type], [data-conversation-type], [data-thread-type], [data-is-group]'))
      .filter(node => groupDiscoveryOwnerVisible(node) && !node.closest(openedPaneForeignMessage));
    const headerBinding = groupDiscoveryBinding(typedHeaderNodes);
    if (headerBinding.direct || headerBinding.groups.size > 1) return conflict();
    const nodes = messages.querySelectorAll('[data-id], [data-message-id]');
    if (nodes.length > 256) return null;
    const witnesses = new Map();
    const ownerIds = new Map();
    let jid = groupJid || [...headerBinding.groups][0] || '';
    if (groupJid && headerBinding.groups.size && !headerBinding.groups.has(groupJid)) return conflict();
    for (const node of nodes) {
      if (!discoveryNodeVisible(node) || node.closest(openedPaneForeignMessage) || !primaryOpenedMessageOwner(node, messages)) continue;
      const envelopeWrapper = node.parentElement?.closest('[data-id], [data-message-id]');
      if (envelopeWrapper && envelopeWrapper !== messages && messages.contains(envelopeWrapper)
          && [envelopeWrapper.getAttribute('data-id'), envelopeWrapper.getAttribute('data-message-id')]
            .some(value => /^(?:true|false)_/i.test(value || ''))) continue;
      for (const value of [node.getAttribute('data-id'), node.getAttribute('data-message-id')]) {
        if (!/^(?:true|false)_/i.test(value || '')) continue;
        const envelope = openedPaneMessageEnvelope.exec(value);
        const remote = envelope?.[1].toLowerCase();
        if (!remote) return null;
        if (!exactGroupRowPeer.test(remote) || (jid && jid !== remote)) return conflict();
        jid = remote;
        const id = envelope[2].toLowerCase();
        if ((witnesses.has(id) && witnesses.get(id) !== node) || (ownerIds.has(node) && ownerIds.get(node) !== id)) return conflict();
        witnesses.set(id, node);
        ownerIds.set(node, id);
      }
    }
    if (witnesses.size >= 2) return { ...owners, jid, witnesses };
    // An empty or sparsely rendered pane can rule out stale owners on a
    // later visit. It can never establish the current group's identity.
    return capturePredecessor ? { ...owners, jid, witnesses, predecessorNodes:new Set(nodes) } : null;
  };
  const openedGroupQuorumScope = container => {
    const side = groupListSide(container);
    const state = groupFilterScope(container, side, null, true);
    return state?.key === 'groups' && !groupFilterLoading(container, side)
      && (state.searchMode !== 'all' || hasLinkedGroupFilterPanel(state.groups, container, side));
  };
  const openedGroupSelectionMark = '[aria-selected="true"], [aria-current="true"]';
  const groupRowHasOwnedSelection = (row, control) => groupRowOwners(row).some(owner => owner.matches(openedGroupSelectionMark))
    || Boolean(control?.matches(openedGroupSelectionMark));
  const hasCompetingChatActionSelection = row => {
    const cell = groupRowPrimaryCell(row);
    return Array.from(cell?.querySelectorAll(openedGroupSelectionMark) || []).some(node =>
      node.matches('button, [role="button"], [tabindex]') && groupRowSourceVisible(node, row)
      && !node.closest(`${groupRowPreviewContext}, [role="menu"], [role="dialog"], [role="listbox"]`)
      && Array.from(node.querySelectorAll('[data-testid="cell-frame-title"]')).some(title => groupRowSourceVisible(title, row)));
  };
  const openedGroupQuorumSelection = (container, verification) => {
    if (!openedGroupQuorumScope(container)) return null;
    const rows = rowNodes(container).filter(row => {
      if (row.closest('[inert], [role="dialog"], [role="menu"], [role="toolbar"], [role="search"], nav')
          || !(row.matches(openedGroupSelectionMark) || row.querySelector(openedGroupSelectionMark))) return false;
      if (groupRowHasOwnedSelection(row)) return true;
      if (!verification) return false;
      if (row !== verification.row) return hasCompetingChatActionSelection(row);
      // The explicit batch or its verified monitor lease owns this exact
      // action. Focus and unread indicators cannot supply selection evidence.
      const control = groupVerificationCandidate(row, container)?.control;
      return Boolean(control && control === verification.control && control.matches(openedGroupSelectionMark)
        && (verification.position === undefined || groupVerificationPosition(row, container) === verification.position));
    });
    if (rows.length !== 1 || isNavigationRow(rows[0]) || !groupVerificationPartitionAllows(rows[0], container)) return null;
    const row = rows[0];
    const area = container.getBoundingClientRect();
    const rect = row.getBoundingClientRect();
    if (Math.min(rect.right, area.right, window.innerWidth) <= Math.max(rect.left, area.left, 0)
        || Math.min(rect.bottom, area.bottom, window.innerHeight) <= Math.max(rect.top, area.top, 0)) return null;
    const binding = groupRowBinding(row, true);
    return !binding.direct && binding.groups.size <= 1 ? { row, binding } : null;
  };
  const sampleOpenedGroupProof = (container, allowOwnedHeader = false, verification = null, observation = null) => {
    if (!groupMonitorOnly || !backgroundCollectorRole || inventoryOnly || navigator.onLine === false
        || window.__zhikeWsCaptureSession !== captureSessionId) return null;
    const selected = openedGroupQuorumSelection(container, verification);
    if (!selected) return null;
    const observedCandidate = observation && selected.row === verification?.row ? observation : null;
    if (observedCandidate) observedCandidate.reason = 'paneUnconfirmed';
    const pane = snapshotOpenedGroupMessagePane(allowOwnedHeader, observedCandidate);
    if (!pane) return null;
    const independentlyBound = selected.binding.groups.has(pane.jid);
    if (selected.binding.groups.size && !independentlyBound) {
      if (observedCandidate && pane.jid) observedCandidate.reason = 'identityConflict';
      return null;
    }
    const sample = { ...pane, row:selected.row, independentlyBound, rowIdentityEvidence:selected.binding.identityEvidence };
    if (pane.witnesses.size >= 2) return sample;
    if (!pane.headerJid || pane.headerJid !== pane.jid) {
      // Selection and a corroborating visible title explain where the attempt
      // stopped. They never provide an identifier or authorize monitoring.
      if (observedCandidate && safeOpenedGroupTitle(sample, selected.row, true))
        observedCandidate.reason = 'identityMissing';
      return null;
    }
    const matchingTitle = safeOpenedGroupTitle(sample, selected.row);
    return independentlyBound || matchingTitle ? { ...sample, ownedHeader:true, matchingTitle } : null;
  };
  const sampleOpenedGroupMessageQuorum = (container = listContainer()) => sampleOpenedGroupProof(container);
  const sameOpenedGroupProof = (before, now) => Boolean(before && now && before.row === now.row
    && before.main === now.main && before.header === now.header && before.messages === now.messages && before.jid === now.jid
    && before.ownedHeader === now.ownedHeader && (now.ownedHeader
      ? before.matchingTitle === now.matchingTitle && before.witnesses.size === now.witnesses.size
        && [...now.witnesses].every(([id, owner]) => before.witnesses.get(id) === owner)
      : [...now.witnesses].filter(([id, owner]) => before.witnesses.get(id) === owner).length >= 2));
  const openedGroupTitleOwners = (header, requireOwnedHeaderTitle) => Array.from(header.querySelectorAll(
    '[data-testid="conversation-info-header-chat-title"], [data-testid="conversation-title"], [data-testid="chat-title"], span[dir="auto"][title]'))
    .filter(node => groupDiscoveryOwnerVisible(node) && !node.closest(openedPaneForeignMessage)
      && (!requireOwnedHeaderTitle || (node.closest(openedPanePrimaryHeader) === header
        && !node.closest(`${openedPaneForeignHeader}, [role="menuitem"], [aria-haspopup], [data-testid*="action" i], [data-testid*="avatar" i]`))));
  const safeOpenedGroupTitle = (sample, expectedRow, requireOwnedHeaderTitle = false) => {
    if (!sample || sample.row !== expectedRow) return '';
    const safeName = input => {
      const value = String(input || '').trim().normalize('NFC');
      return value && value.length <= 100 && !/[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}\ufffd]/u.test(value)
        && !/(?:^whatsapp$|:\/\/|chat\.whatsapp\.com|@(?:g\.us|c\.us|s\.whatsapp\.net|lid)\b|^\+?[\d ().-]{7,}$)/i.test(value) ? value : '';
    };
    const rowTitle = safeName(visibleGroupTitle(expectedRow));
    if (!rowTitle) return '';
    const headerTitles = new Set(openedGroupTitleOwners(sample.header, requireOwnedHeaderTitle)
      .map(node => safeName(node.getAttribute('title') || node.textContent)));
    return headerTitles.size === 1 && headerTitles.has(rowTitle) ? rowTitle : '';
  };
  // The web app can reuse the pane, header and message lane across chats.
  // Capture the exact previous selection and mounted envelopes before our own click.
  const captureGroupPaneTransition = (container, target, before) => {
    if (!before || before.witnesses.size < 2) return null;
    const previous = openedGroupQuorumSelection(container, { row:target });
    if (!previous || previous.row === target || (previous.binding.groups.size && !previous.binding.groups.has(before.jid))) return null;
    const title = safeOpenedGroupTitle({ ...before, row:previous.row }, previous.row, true);
    const owners = openedGroupTitleOwners(before.header, true);
    if (!title || owners.length !== 1) return null;
    return { container, target, previousRow:previous.row, title, titleOwner:owners[0],
      envelopes:new Set(before.messages.querySelectorAll('[data-id], [data-message-id]')) };
  };
  const witnessedGroupPaneTransition = (before, now, transition) => {
    if (!transition || !now || now.ownedHeader || now.witnesses.size < 2 || now.jid === before.jid
        || before.main !== now.main || transition.target !== now.row
        || !transition.container.contains(transition.previousRow) || !transition.container.contains(now.row)) return false;
    const title = safeOpenedGroupTitle(now, now.row, true);
    const owners = openedGroupTitleOwners(now.header, true);
    if (!title || owners.length !== 1 || (title === transition.title && owners[0] === transition.titleOwner)
        || [...before.witnesses.values()].some(node => node.isConnected)) return false;
    return [...now.witnesses].every(([id, node]) => !before.witnesses.has(id) && !transition.envelopes.has(node));
  };
  const isFreshOpenedGroupMessagePane = (before, now) => Boolean(before && now && before.jid !== now.jid
    && (before.main !== now.main || (before.header !== now.header && before.messages !== now.messages))
    && [...now.witnesses].every(([id]) => !before.witnesses.has(id))
    && (!before.predecessorNodes || (before.header !== now.header && before.messages !== now.messages
      && [...now.witnesses.values()].every(node => !before.predecessorNodes.has(node)))));
  const isFreshOpenedGroupProof = (before, now) => isFreshOpenedGroupMessagePane(before, now) && (!now.ownedHeader
    || (before.jid && (before.headerJid === before.jid || before.witnesses.size >= 2)
      && before.header !== now.header && before.messages !== now.messages));
  const collectDormantOpenedGroupOwners = (owners = new WeakSet()) => {
    // A closed pane may keep its old owners mounted. Observe only the nodes,
    // so revealing an old pane cannot stand in for a visit to another row.
    for (const node of document.querySelectorAll(`#main :is(${groupDiscoveryHeaderSelector}, ${openedPaneMessagesSelector})`)) {
      if (!discoveryNodeVisible(node)) owners.add(node);
    }
    return owners;
  };
  const revealedDormantOpenedGroupOwner = (sample, owners) => Boolean(sample && owners
    && (owners.has(sample.header) || owners.has(sample.messages)));
  const hasReliableOpenedRowBinding = sample => sample?.independentlyBound
    && ['owned-row-jid', 'owned-row-envelope'].includes(sample.rowIdentityEvidence);
  const openedGroupQuorum = { row:null, baseline:null, sawClosed:false, dormantOwners:null, sample:null, accepted:null,
    firstAt:0, lastAt:0, paints:0, rowObserver:null };
  const resetOpenedGroupQuorum = (sawClosed = false) => {
    openedGroupQuorum.rowObserver?.disconnect();
    Object.assign(openedGroupQuorum, { row:null, baseline:null, sawClosed, dormantOwners:null, sample:null, accepted:null, paints:0 });
  };
  const openedQuorumRowChanged = records => records.some(record => record.type === 'attributes'
    ? !record.target.closest(groupRowPreviewContext)
    : !record.target.parentElement?.closest(groupRowPreviewContext) && !record.target.closest?.(groupRowPreviewContext));
  const invalidateOpenedQuorumRow = () => {
    const tracker = openedGroupQuorum;
    Object.assign(tracker, { baseline:tracker.sample || tracker.baseline, sawClosed:false, sample:null, accepted:null, paints:0 });
  };
  const verifiedCurrentOpenedGroupMessageQuorum = () => {
    const tracker = openedGroupQuorum;
    if (!groupMonitorOnly || !backgroundCollectorRole || inventoryOnly || navigator.onLine === false
        || window.__zhikeWsCaptureSession !== captureSessionId) {
      resetOpenedGroupQuorum();
      return null;
    }
    // Closed workbenches must stay on the incremental scheduler's idle path.
    // Check only the conversation pane before reading any sidebar controls.
    const main = document.querySelector('#main');
    const dormantOwners = main ? collectDormantOpenedGroupOwners(tracker.dormantOwners || undefined) : tracker.dormantOwners;
    if (!groupDiscoveryOwnerVisible(main) || (!main.querySelector?.(groupDiscoveryHeaderSelector) && !main.querySelector?.(openedPaneMessagesSelector))) {
      const baseline = tracker.sample || tracker.baseline;
      resetOpenedGroupQuorum(true);
      Object.assign(tracker, { baseline, dormantOwners });
      return null;
    }
    const container = listContainer();
    if (!openedGroupQuorumScope(container)) {
      resetOpenedGroupQuorum();
      return null;
    }
    tracker.dormantOwners = dormantOwners;
    const sample = sampleOpenedGroupMessageQuorum(container);
    const row = sample?.row || openedGroupQuorumSelection(container)?.row || null;
    if (tracker.row !== row) {
      const baseline = tracker.sample || tracker.baseline;
      tracker.rowObserver?.disconnect();
      Object.assign(tracker, { row, baseline, sawClosed:tracker.sawClosed && !baseline, sample:null, accepted:null, paints:0 });
      if (row && typeof MutationObserver === 'function') {
        tracker.rowObserver ||= new MutationObserver(records => {
          if (openedQuorumRowChanged(records)) invalidateOpenedQuorumRow();
        });
        tracker.rowObserver.observe(row, { subtree:true, childList:true, characterData:true, attributes:true,
          attributeFilter:['aria-selected', 'aria-current', 'aria-hidden', 'title', 'data-chat-id', 'data-jid', 'data-chat-type'] });
      }
    } else if (tracker.rowObserver && openedQuorumRowChanged(tracker.rowObserver.takeRecords())) {
      invalidateOpenedQuorumRow();
    }
    if (!sample) {
      tracker.paints = 0;
      tracker.accepted = null;
      return null;
    }
    const now = Date.now();
    if (!sameOpenedGroupProof(tracker.sample, sample) || !tracker.paints) {
      if (tracker.sample && tracker.sample.jid !== sample.jid) {
        tracker.baseline = tracker.sample;
        tracker.sawClosed = false;
      }
      Object.assign(tracker, { sample, firstAt:now, lastAt:now, paints:1 });
      return null;
    }
    if (now - tracker.lastAt >= 100) { tracker.lastAt = now; tracker.paints += 1; }
    const fresh = revealedDormantOpenedGroupOwner(sample, tracker.dormantOwners) ? hasReliableOpenedRowBinding(sample)
      : sample.independentlyBound || tracker.sawClosed || sameOpenedGroupProof(tracker.accepted, sample)
        || isFreshOpenedGroupMessagePane(tracker.baseline, sample);
    if (!fresh || tracker.paints < 3 || now - tracker.firstAt < 300) return null;
    tracker.sawClosed = false;
    tracker.accepted = sample;
    return sample;
  };
  const openedGroupForDiscovery = (includeName = true) => {
    if (groupMonitorState.visit) return { openedPane:'not-checked' };
    const { main, headers, openedPane, owningHeader, groupJid: currentGroupJid } = currentGroupPaneProof();
    if (openedPane) return { openedPane };
    let groupJid = currentGroupJid;
    const remotes = currentGroupMessageRemotes(main);
    const selected = rowNodes().map(row => groupRowOwners(row)).filter(owners => owners.some(node =>
      node.getAttribute('aria-selected') === 'true' || node.getAttribute('aria-current') === 'true'));
    const selectedProof = groupDiscoveryBinding(selected.flat());
    if (selected.length > 1 || selectedProof.direct || selectedProof.groups.size > 1
        || (groupJid && selectedProof.groups.size && !selectedProof.groups.has(groupJid))) return { openedPane:'conflicting-binding' };
    if (!groupJid) {
      if (!headers.some(header => conversationTypeFromNode(header).isGroup) || !selectedProof.groups.size || !remotes.size)
        return { openedPane:'missing-binding' };
      groupJid = [...selectedProof.groups][0];
    }
    if (remotes.size && (remotes.size !== 1 || !remotes.has(groupJid))) return { openedPane:'conflicting-binding' };
    const name = includeName && owningHeader
      ? primaryConversationTitles(owningHeader)[0] || clean(owningHeader.getAttribute('title')).slice(0, 200) || groupJid
      : groupJid;
    return { openedPane:'verified', row:{ conversationKey:groupJid, externalId:groupJid, displayName:name, title:name,
      conversationType:'group', isGroup:true, discoverySource:'opened-group', identityEvidence:currentGroupJid ? 'opened-pane-jid' : 'selected-row-pane' } };
  };
   window.__zhikeWsReadHistoryCandidates = readHistoryCandidates;
  const discover = () => {
     if (dedicatedDocumentHidden()) return hiddenGroupReply();
     if (groupMonitorOnly) {
       const rows = readRows();
       return { supported:true, ...discoveryRows(rows), hasUnidentifiedGroups:rows.some(row => row.unverifiedGroup) };
     }
     const conversations = [], excludedConversations = [], seen = new Set();
     for (const row of readRows()) {
       if (!row.conversationKey || seen.has(row.conversationKey)) continue;
       seen.add(row.conversationKey);
       if (collectibleConversationType(row.conversationType)) conversations.push(row);
       else excludedConversations.push(row);
     }
     const groupConversations = [...conversations, ...excludedConversations]
       .filter(row => row?.conversationType === 'group');
     return {
       supported: conversations.length > 0 || excludedConversations.length > 0,
       conversations,
       excludedConversations,
       groupConversations,
       excludedGroupCount:excludedConversations.filter(row => row.conversationType === 'group').length,
       conversationTypeUnresolvedCount:excludedConversations.filter(row => row.conversationType === 'unknown').length,
     };
  };
  // WhatsApp virtualizes the chat list.  A synchronous scroll loop reads the
  // same DOM window repeatedly because React applies virtualization on the next
  // frame.  Use a bounded frame-by-frame scanner instead: the manual bridge
  // call returns the current window immediately, while the completed scan posts
  // one full-list capture back through WebView2.  The user's scroll position is
  // restored only after the final frame has rendered.
  let allScan = null;
  let groupDiscovery = null;
  let completedPickerScan = null;
  let groupFilterRun = null;
  let retainedGroupVerificationFilter = null;
  let groupVerificationContinuation = null;
  let lastGroupFilterToken = '';
  let allScanTimer = null;
  let allScanGeneration = 0;
  let lastAllScanAt = 0;
  let lastListInteractionAt = 0;
  const maxConversationCount = () => {
    const configured = Number(window.__zhikeWsMaxConversations);
    return Number.isFinite(configured) && configured >= 1000
      ? Math.min(50000, Math.floor(configured))
      : 50000;
  };
  // This deadline only yields the virtual-list discovery pass. It never marks
  // unread/read-history work complete; the next incremental pass resumes from
  // durable per-conversation fingerprints.
  const LIST_SCAN_DEADLINE_MS = 10 * 60 * 1000;
  const LIST_SCAN_STALL_MS = 30 * 1000;
  const markListInteraction = event => {
    // processNext dispatches synthetic pointer/mouse events to make WhatsApp
    // honor a row click. Those events bubble through this capture listener but
    // are not user intent and must not cancel the collector itself.
    if (event?.isTrusted === false) return;
    if (groupFilterRun) return;
    if (!event.target?.closest?.(listSelector)) return;
    groupVerificationContinuation = null;
    lastListInteractionAt = Date.now();
    if (allScan) {
      const run = allScan;
      allScanGeneration += 1;
      allScan = null;
      try { run.container.scrollTop = run.initial; } catch {}
      if (groupMonitorOnly) finishGroupDiscovery([...run.seen.values()], 'page-list-interrupted');
    }
    if (readHistoryScan) {
      const run = readHistoryScan;
      readHistoryScan = null;
      try { run.container.scrollTop = run.initial; } catch {}
      postCollectorEvent('collection-paused', { event:'collection-paused', scanId:run.id, coverage:'read-history-paused', reason:'user-interaction', processed:run.processed.size, discovered:run.seen.size, attempted:run.attempted.size, retryable:run.retryable.length, skippedUnreadCount:run.skipped.length });
      // Yield immediately to the user, then resume from acknowledged
      // per-conversation checkpoints after the list has been idle.
      scheduleIncrementalReadHistory(3500);
    }
  };
  const mergeRows = (target, rows, limit = Number.MAX_SAFE_INTEGER) => {
    for (const row of rows) {
      if (target.size >= limit) break;
      if (groupMonitorOnly && !isDiscoverableGroup(row)) continue;
      const key = row.conversationKey || `${row.displayName}|${row.lastMessagePreview}`;
      if (key && !target.has(key)) target.set(key, { ...row, index: target.size });
    }
  };
   let catalogScanSequence = 0;
   const nextCatalogScanId = () => `ws-scan-${Date.now()}-${++catalogScanSequence}`;
   const postAllScan = (conversations, coverage = 'page-list-scanned', messageOverride = null, requestedScanId = '', groupFilterToken = '', adapterId = '') => {
    if (!window.chrome?.webview) return;
     const capturedMessages = (groupMonitorOnly ? [] : Array.isArray(messageOverride) ? messageOverride : capture().messages).map(item => ({
      conversationKey:clean(item.conversationKey).slice(0, 200),
      externalMessageId:clean(item.externalMessageId).slice(0, 200),
      legacyExternalMessageId:clean(item.legacyExternalMessageId).slice(0, 200),
      body:String(item.body ?? ''),
      direction:clean(item.direction).slice(0, 20),
      directionSource:clean(item.directionSource).slice(0, 40),
       conversationType:clean(item.conversationType || 'direct').slice(0, 20), isGroup:item.isGroup === true, vipGroup:item.vipGroup === true,
      senderId:clean(item.senderId).slice(0, 200), senderName:clean(item.senderName).slice(0, 200),
      senderPhone:clean(item.senderPhone).slice(0, 40), senderIdentitySource:clean(item.senderIdentitySource).slice(0, 40),
      senderIdentityTrusted:item.senderIdentityTrusted === true,
      sentAt:clean(item.sentAt).slice(0, 80),
      timestampText:String(item.timestampText ?? '').slice(0, 500),
      timestampSource:clean(item.timestampSource).slice(0, 40),
      cursor:clean(item.cursor).slice(0, 240),
      order:Number(item.order || 0),
    })).filter(item => item.body.length <= HISTORY_BODY_LIMIT);
    // Keep each bridge payload comfortably below the native 1.2 MB guard.
    // A single JSON document containing 5,000 rows can exceed that limit even
    // after field trimming (especially for non-ASCII names/previews).  Split
    // the completed virtual-list scan into bounded, idempotent chunks instead
    // of dropping the entire scan at the native boundary.
    const messageCounts = new Map();
    for (const item of capturedMessages) {
      const key = clean(item.conversationKey);
      if (key) messageCounts.set(key, Number(messageCounts.get(key) || 0) + 1);
    }
    const compact = conversations.filter(item => groupMonitorOnly ? isDiscoverableGroup(item) : collectibleConversationType(item.conversationType))
      .slice(0, maxConversationCount()).map(item => ({
      index:item.index, conversationKey:item.conversationKey, externalId:item.externalId,
      displayName:clean(item.displayName).slice(0, 120),
      title:clean(item.title || item.displayName).slice(0, 120),
      // Keep one canonical preview field; the old three aliases multiplied
      // payload size without adding information to the checkpoint protocol.
      previewText:groupMonitorOnly ? '' : clean(item.previewText || item.lastMessagePreview || item.preview).slice(0, 180),
      lastMessageAt:groupMonitorOnly ? '' : clean(item.lastMessageAt).slice(0, 80),
      unreadCount:groupMonitorOnly ? 0 : Number(item.unreadCount || 0),
      ...(inventoryOnly && !groupMonitorOnly && item.webRow?.state === 'read' ? { explicitDirectoryRead:true } : {}),
      cursor:groupMonitorOnly ? '' : clean(item.cursor).slice(0, 240),
      lastMessageFingerprint:groupMonitorOnly ? '' : clean(item.lastMessageFingerprint).slice(0, 240),
       conversationType:clean(item.conversationType || 'unknown').slice(0, 20),
       isGroup:item.conversationType === 'group',
       vipGroup:false,
       ...(groupMonitorOnly && adapterId && item.identityEvidence ? { adapterId:groupRowAdapter(item, adapterId), identityEvidence:item.identityEvidence } : {}),
       previewOnly:item.previewOnly !== false, visibleOnly:item.visibleOnly !== false,
       historyLoaded:item.historyLoaded === true, historyMessageCount:Number(item.historyMessageCount || messageCounts.get(clean(item.conversationKey)) || 0), coverage:clean(item.coverage || coverage).slice(0, 40), collectionStatus:clean(item.status || '').slice(0, 30),
    }));
    const MAX_BYTES = 600000;
    const capturedAt = new Date().toISOString();
    const scanId = requestedScanId || nextCatalogScanId();
    const scanned = coverage !== 'rendered-list-only' && coverage !== 'verified-visible-sidebar' && coverage !== 'opened-group-only';
    const envelope = { type:'zhike.ws.capture', accountId, captureSessionId, capturedAt, collectorRole:backgroundCollectorRole ? 'background' : 'foreground', scanned, coverage, scanId };
    if (groupFilterToken) envelope.groupFilterToken = groupFilterToken;
    const serializedSize = payload => encodedJsonSize(payload);
    const splitWithinLimit = (items, field) => {
      const chunks = [];
      let current = [];
      for (const item of items) {
        const candidate = [...current, item];
        const probe = { ...envelope, conversations: field === 'conversations' ? candidate : [], messages: field === 'messages' ? candidate : [] };
        if (current.length && (current.length >= 250 || serializedSize(probe) > MAX_BYTES)) { chunks.push(current); current = [item]; }
        else current = candidate;
      }
      if (current.length || !chunks.length) chunks.push(current);
      return chunks;
    };
    const rowChunks = splitWithinLimit(compact, 'conversations');
    const messageChunks = splitWithinLimit(capturedMessages, 'messages');
    const packets = rowChunks.map(rows => ({ ...envelope, conversations:rows, messages:[] }));
    // Attach the first message chunk to the first row chunk when it still fits;
    // otherwise send message-only chunks.  Ingest is idempotent, so chunk order
    // and retries are safe even when WebView2 delivers them asynchronously.
    if (messageChunks.length && packets.length) {
      const candidate = { ...packets[0], messages:messageChunks[0] };
      if (serializedSize(candidate) <= MAX_BYTES) { packets[0] = candidate; messageChunks.shift(); }
    }
    for (const messages of messageChunks) packets.push({ ...envelope, conversations:[], messages });
    packets.forEach((packet, index) => window.chrome.webview.postMessage(JSON.stringify({ ...packet, chunkIndex:index, chunkCount:packets.length })));
    return scanId;
  };
  const finishGroupDiscovery = (rows, coverage, groupFilterToken = '') => {
    groupDiscovery.coverage = coverage;
    groupDiscovery.verifiedGroupCount = rows.length;
    groupDiscovery.state = rows.length ? 'awaiting-commit' : 'complete';
    if (!rows.length) {
      if (groupDiscovery.unidentifiedGroupRows) groupDiscovery.zeroReason = 'group-id-unverified';
      else if (!groupDiscovery.listReady) groupDiscovery.zeroReason = 'list-unavailable';
      else groupDiscovery.zeroReason = groupDiscovery.observedRows ? 'no-group-evidence' : 'no-rendered-rows';
    }
    // Keep only a scoped shortlist of the live scan for a single host handoff.
    // The first reply may precede scrolling to the later rows of this scan.
    completedPickerScan = groupFilterToken && !groupFilterRun?.verifyCandidates && ['page-list-scanned', 'page-list-limit'].includes(coverage)
      ? { scanId:groupDiscovery.scanId, token:groupFilterToken, rows:discoveryRows(rows.slice(0, 500), groupDiscovery.adapter?.id).groupConversations } : null;
    if (rows.length) postAllScan(rows, coverage, [], groupDiscovery.scanId, groupFilterToken, groupDiscovery.adapter?.id);
  };
  const groupAdapterProfile = id => {
    const lang = String(document.documentElement?.lang || '').trim().toLowerCase();
    const locale = /^zh-(?:hans|cn|sg)(?:-|$)/.test(lang) ? 'zh-hans' : /^zh-(?:hant|tw|hk|mo)(?:-|$)/.test(lang) ? 'zh-hant'
      : /^(zh|en|es|pt|fr|de)(?:-|$)/.exec(lang)?.[1] || (lang ? 'other' : 'unknown');
    const edition = /^(?:\([0-9]{1,6}\)\s+)?WhatsApp Business(?: Web)?$/i.test(document.title || '') ? 'business-observed' : 'unknown';
    return { id, locale, edition };
  };
  const discoveryReply = (rows, scanned, scanning, coverage) => ({ supported:true, ...discoveryRows(rows, groupDiscovery?.adapter?.id), scanned, scanning, coverage,
    ...groupNamePreview(),
    ...(groupMonitorOnly && groupDiscovery ? { groupDiscovery:{ ...groupDiscovery } } : {}) });
  const groupFilterEvents = ['pointerdown', 'click', 'keydown', 'wheel'];
  const groupFilterUnavailable = (reason, filterDiagnostic = '') => ({ supported:false, reason, ...(filterDiagnostic ? { filterDiagnostic } : {}) });
  const groupFilterScope = (container, side, details, allowSearchOnly = false, searchProbe = null, allowUnknownStart = false) => {
    if (!container || !side || groupListSide(container) !== side || !discoveryNodeVisible(side)) return null;
    const state = groupFilterState(container, details, allowSearchOnly, searchProbe, allowUnknownStart);
    return state && (state.searchOnly || side.contains(state.bar)) ? state : null;
  };
  const sameGroupsSearch = (actual, expected) => Boolean(actual && expected && actual.editor === expected.editor
    && actual.root === expected.root && (!expected.textFilter || actual.textFilter));
  const groupFilterRows = container => {
    const nodes = rowNodes(container);
    // Recycled DOM nodes can keep their layout while switching chat titles.
    // The bounded local fingerprints never leave this filter operation.
    const fingerprints = nodes.slice(0, 200).map(node => compactId([visibleGroupTitle(node), ...groupRowOwners(node)
      .flatMap(owner => [...groupPeerAttributes, ...groupRowAlternatePeerAttributes, 'data-message-id', 'data-chat-type'].map(attribute => owner.getAttribute(attribute)))].join('|'))).sort();
    return { container, count:nodes.length, fingerprints };
  };
  const sameGroupFilterContent = (left, right) => Boolean(left && right && left.count === right.count
    && left.fingerprints.every((fingerprint, index) => fingerprint === right.fingerprints[index]));
  const sameGroupFilterRows = (left, right) => left?.container === right?.container && sameGroupFilterContent(left, right);
  const groupFilterLoading = (container, side, { listOnly = false } = {}) => {
    const busy = container.closest?.('[aria-busy="true"]');
    const root = container.closest?.(chatListAnchors) || container;
    if (busy && (root.contains?.(busy) || (!listOnly && (side.contains(busy) || busy.contains(side))))) return true;
    return Array.from(container.querySelectorAll?.('[data-testid="chat-list-loading"], [role="progressbar"]') || [])
      .some(node => !node.closest?.(groupListRowSelector) && discoveryNodeVisible(node));
  };
  const discoverVisibleSidebarGroups = (container, side, token, filterDiagnostic) => {
    const root = container.closest(listSelector);
    if (!discoveryNodeVisible(root) || groupFilterLoading(container, side)) return null;
    const adjacent = root.id === 'pane-side' && root.parentElement === side.parentElement
      && Array.from(root.parentElement.children).filter(node => node.id === 'pane-side' || node.id === 'side').length === 2;
    if (!side.contains(root) && !adjacent) return null;

    // The official group filter did not establish a group-only list. Read one
    // viewport without moving it, requiring a unique peer owned by each row.
    const excluded = 'nav, form, #main, [role="toolbar"], [role="tablist"], [role="search"], [role="searchbox"], [role="menu"], [role="listbox"]';
    const candidates = rowNodes(container).filter(row => groupDiscoveryOwnerVisible(row) && !row.closest(excluded));
    const clipsOverflow = value => /^(?:auto|hidden|clip|scroll|overlay)$/.test(value);
    let viewport = container;
    if (!root.matches(chatListAnchors)) {
      // An exact accessible list label may wrap its toolbar and a separate
      // anonymous scrolling viewport. Honor that viewport when attributed.
      const areas = new Set();
      for (const row of candidates) {
        let area = null;
        for (let node = row.parentElement; node && node !== container; node = node.parentElement) {
          if (node.matches('[role="grid"], [role="list"]') || clipsOverflow(getComputedStyle(node).overflowY)) area = node;
        }
        if (area) areas.add(area);
      }
      if (areas.size > 1) return null;
      if (areas.size === 1) [viewport] = areas;
    }
    const viewportBounds = { left:0, top:0, right:window.innerWidth, bottom:window.innerHeight };
    const clips = new Map();
    const clipFor = node => {
      if (!node) return viewportBounds;
      if (clips.has(node)) return clips.get(node);
      const bounds = { ...clipFor(node.parentElement) };
      const style = getComputedStyle(node);
      const force = node === side || node === root || node === viewport;
      const horizontal = force || clipsOverflow(style.overflowX), vertical = force || clipsOverflow(style.overflowY);
      if (horizontal || vertical) {
        const rect = node.getBoundingClientRect();
        if (horizontal) { bounds.left = Math.max(bounds.left, rect.left); bounds.right = Math.min(bounds.right, rect.right); }
        if (vertical) { bounds.top = Math.max(bounds.top, rect.top); bounds.bottom = Math.min(bounds.bottom, rect.bottom); }
      }
      if (style.opacity === '0') bounds.bottom = bounds.top;
      clips.set(node, bounds);
      return bounds;
    };
    const visible = candidates.filter(row => {
      if (!viewport.contains(row)) return false;
      const { left, top, right, bottom } = clipFor(row.parentElement);
      const rect = row.getBoundingClientRect();
      return Math.min(rect.right, right) > Math.max(rect.left, left)
        && Math.min(rect.bottom, bottom) > Math.max(rect.top, top);
    }).slice(0, 200);
    const groups = new Map();
    for (const row of visible) {
      const binding = groupRowBinding(row);
      if (binding.direct || binding.groups.size !== 1) continue;
      const [jid] = binding.groups;
      if (groups.has(jid) || isNavigationRow(row, jid)) continue;
      const name = visibleGroupTitle(row) || jid;
      groups.set(jid, { index:groups.size, conversationKey:jid, externalId:jid, displayName:name, title:name, conversationType:'group', isGroup:true,
        identityEvidence:binding.identityEvidence });
    }
    if (!groups.size) return null;

    const coverage = 'verified-visible-sidebar';
    const rows = [...groups.values()];
    unverifiedGroupNames = null;
    unverifiedGroupNamesTruncated = false;
    groupDiscovery = { scanId:nextCatalogScanId(), listReady:true, listRoot:root.id === 'pane-side' ? 'pane-side' : 'semantic',
      adapter:groupAdapterProfile('web-dom-visible-list'),
      observedRows:visible.length, hasUnidentifiedGroups:false, unidentifiedGroupRows:0, zeroReason:'', openedPane:'not-checked' };
    finishGroupDiscovery(rows, coverage, token);
    return { ...discoveryReply(rows, false, false, coverage), filterDiagnostic };
  };
  const discoverVerifiedOpenedGroup = (container, token, filterDiagnostic, quorum = null) => {
    const { openedPane, row } = quorum ? { openedPane:'verified', row:{ conversationKey:quorum.jid, externalId:quorum.jid,
      displayName:quorum.jid, title:quorum.jid, conversationType:'group', isGroup:true,
      discoverySource:'opened-group', identityEvidence:'opened-pane-message-quorum' } } : openedGroupForDiscovery(false);
    if (openedPane !== 'verified' || (!quorum && row?.identityEvidence !== 'opened-pane-jid')) return null;
    const coverage = 'opened-group-only';
    const rows = [row];
    unverifiedGroupNames = null;
    unverifiedGroupNamesTruncated = false;
    groupDiscovery = { scanId:nextCatalogScanId(), listReady:Boolean(container), listRoot:container ? (container.closest('#pane-side') ? 'pane-side' : 'semantic') : 'none',
      adapter:groupAdapterProfile('web-dom-opened-group'), observedRows:0, hasUnidentifiedGroups:false, unidentifiedGroupRows:0, zeroReason:'', openedPane };
    finishGroupDiscovery(rows, coverage, token);
    return { ...discoveryReply(rows, false, false, coverage), filterDiagnostic };
  };
  const hasLinkedGroupFilterPanel = (button, container, side) => {
    const panelId = button?.getAttribute('aria-controls');
    const panel = panelId && document.getElementById?.(panelId);
    return Boolean(button?.id && panel && panel.getAttribute('role') === 'tabpanel'
      && panel.getAttribute('aria-labelledby') === button.id && discoveryNodeVisible(panel) && side.contains(panel)
      && (container === panel || panel.contains(container)));
  };
  const canClickGroupFilter = chip => discoveryNodeVisible(chip) && !chip.disabled
    && chip.getAttribute('aria-disabled') !== 'true' && !chip.closest?.('[aria-disabled="true"], [inert]') && typeof chip.click === 'function';
  const businessGroupMenuSelector = '[role="menu"], [role="listbox"], [data-animate-dropdown-menu="true"], [data-testid="dropdown-menu"]';
  const businessGroupMenuItemSelector = 'button, [role="button"], [role="menuitem"], [role="menuitemradio"], [role="menuitemcheckbox"], [role="option"], li[tabindex], [data-animate-dropdown-item="true"]';
  const businessGroupLabelMarker = '[data-testid*="pill_label" i], [data-testid="label-icon"], [data-icon="label"], [data-icon="label-filled"], [data-color], .label-swatch, [style*="background-color"]';
  const businessGroupMenuItemKey = item => {
    const label = groupFilterText(item.getAttribute('aria-label') || item.getAttribute('title') || item.textContent);
    if (groupFilterLabels.groups.includes(label)) return 'groups';
    if (groupFilterLabels.favorites.includes(label)) return 'favorites';
    return '';
  };
  const businessGroupMenuItems = menu => Array.from(menu.querySelectorAll(businessGroupMenuItemSelector)).filter(item =>
    canClickGroupFilter(item) && !item.querySelector(businessGroupMenuItemSelector)
    && (!item.closest(businessGroupMenuSelector) || item.closest(businessGroupMenuSelector) === menu));
  const businessGroupMenuItemIsLabel = item => item.matches(businessGroupLabelMarker) || item.querySelector(businessGroupLabelMarker);
  const businessGroupMenuGlyph = (item, kind) => {
    if (businessGroupMenuItemIsLabel(item)) return '';
    const icon = kind === 'groups' ? /^(?:group|groups|group-filled|people|users)$/i : /^(?:heart|favorites|favourites|heart-filled)$/i;
    if (Array.from(item.querySelectorAll('[data-icon]')).some(node => icon.test(node.getAttribute('data-icon')))) return kind;
    const svgs = item.querySelectorAll('svg');
    if (svgs.length !== 1 || !svgs[0].getClientRects().length || item.querySelector('img, svg circle, svg rect')) return '';
    const drawing = Array.from(svgs[0].querySelectorAll('path')).map(path => path.getAttribute('d') || '').join(' ').trim();
    return drawing.length >= 24 && /[acqs]/i.test(drawing) && /[lqcsvh]/i.test(drawing) ? drawing : '';
  };
  const businessGroupMenuChoice = menu => {
    const items = businessGroupMenuItems(menu);
    const groups = items.filter(item => businessGroupMenuItemKey(item) === 'groups' && groupFilterKey(item) === 'groups'
      && !businessGroupMenuItemIsLabel(item));
    if (groups.length !== 1) return null;
    const group = groups[0];
    if (groupFilterMachineKeys(group).includes('groups')) return group;
    const favorite = items.at(-2);
    if (items.at(-1) !== group || !favorite || businessGroupMenuItemKey(favorite) !== 'favorites') return null;
    const heart = businessGroupMenuGlyph(favorite, 'favorites'), people = businessGroupMenuGlyph(group, 'groups');
    return heart && people && heart !== people ? group : null;
  };
  const businessGroupMenuReferences = node => clean(`${node.getAttribute('aria-controls') || ''} ${node.getAttribute('aria-owns') || ''}`).split(/\s+/).filter(Boolean);
  const businessGroupPopupCandidates = run => {
    const list = listContainer();
    const outsideChats = node => discoveryNodeVisible(node) && !list?.contains(node)
      && !node.closest('#main, #pane-side, [role="dialog"], [role="alertdialog"]');
    const menus = new Set(Array.from(document.querySelectorAll(businessGroupMenuSelector)).filter(outsideChats));
    const { button, bar } = run.overflow;
    for (const id of businessGroupMenuReferences(button)) {
      const popup = document.getElementById(id);
      if (popup && !popup.contains(button) && outsideChats(popup) && businessGroupMenuItems(popup).length) menus.add(popup);
    }
    // Some Business builds render the popup without menu roles. Discover that
    // shape only inside the sidebar and outside the toolbar and conversation list.
    for (const item of run.side.querySelectorAll(businessGroupMenuItemSelector)) {
      if (!outsideChats(item) || item.closest(businessGroupMenuSelector) || bar.contains(item)
          || item.closest(groupListRowSelector) || businessGroupMenuItemKey(item) !== 'groups') continue;
      let candidate = item.parentElement;
      for (let depth = 0; candidate && candidate !== run.side && depth < 4; depth++, candidate = candidate.parentElement) {
        if (candidate.contains(list) || candidate.contains(bar)) break;
        if (businessGroupMenuChoice(candidate) === item) { menus.add(candidate); break; }
      }
    }
    return [...menus].filter(menu => ![...menus].some(inner => inner !== menu && menu.contains(inner)));
  };
  const ownedBusinessGroupPopup = run => {
    const operation = run.overflow, button = operation.button;
    if (!discoveryNodeVisible(button) || !run.side.contains(button) || button.getAttribute('aria-expanded') === 'false') return null;
    const menus = businessGroupPopupCandidates(run);
    if (menus.length !== 1) return null;
    const menu = menus[0], labelled = clean(menu.getAttribute('aria-labelledby'));
    if (menu.id && Array.from(document.querySelectorAll('[aria-controls], [aria-owns]')).some(node => node !== button && businessGroupMenuReferences(node).includes(menu.id))) return null;
    const declared = businessGroupMenuReferences(button);
    if (declared.length && (!menu.id || !declared.includes(menu.id) || document.getElementById(menu.id) !== menu)) return null;
    if (labelled && !labelled.split(/\s+/).includes(button.id)) return null;
    if (declared.length || labelled || button.contains(menu)) return menu;
    // Unlabelled portals must be a single fresh menu adjacent to the toolbar
    // control. The active run proved that All and this overflow share that bar.
    if (menu.closest('#side') && !run.side.contains(menu)) return null;
    if (operation.attributed !== menu && Date.now() - operation.openedAt > 800) return null;
    const rect = menu.getBoundingClientRect(), anchor = button.getBoundingClientRect();
    const center = (anchor.left + anchor.right) / 2;
    const adjacent = Math.min(Math.abs(rect.top - anchor.bottom), Math.abs(rect.bottom - anchor.top)) <= 28;
    if (!adjacent || center < rect.left - 20 || center > rect.right + 20) return null;
    operation.attributed = menu;
    return menu;
  };
  const openBusinessGroupOverflow = (run, state) => {
    run.overflow = { button:state.overflow, bar:state.bar, opened:false, selected:false };
    if (businessGroupPopupCandidates(run).length || state.overflow.getAttribute('aria-expanded') === 'true') return false;
    run.overflow.opened = true;
    run.overflow.openedAt = Date.now();
    state.overflow.click();
    return true;
  };
  const advanceBusinessGroupOverflow = run => {
    const operation = run.overflow;
    if (operation.selected) return !discoveryNodeVisible(operation.menu);
    const menu = ownedBusinessGroupPopup(run);
    const group = menu && businessGroupMenuChoice(menu);
    if (!group) return false;
    operation.selected = true;
    operation.menu = menu;
    group.click();
    return !discoveryNodeVisible(menu);
  };
  const closeBusinessGroupOverflow = run => {
    const operation = run.overflow;
    if (!operation?.opened || !canClickGroupFilter(operation.button) || !run.side.contains(operation.button)) return false;
    if (operation.button.getAttribute('aria-expanded') !== 'true' && !ownedBusinessGroupPopup(run)) return false;
    operation.opened = false;
    operation.button.click();
    return true;
  };
  const clearRetainedGroupVerificationFilter = () => {
    const retained = retainedGroupVerificationFilter;
    if (retained) for (const event of groupFilterEvents) window.removeEventListener(event, retained.onUserInput, true);
    retainedGroupVerificationFilter = null;
  };
  const retainGroupVerificationFilter = run => {
    clearRetainedGroupVerificationFilter();
    const { token, side, priorKey, priorScroll, before } = run;
    const { container, bar } = run.verification;
    const onUserInput = event => { if (event.isTrusted) clearRetainedGroupVerificationFilter(); };
    retainedGroupVerificationFilter = { token, side, priorKey, priorScroll, before, container, bar, onUserInput };
    for (const event of groupFilterEvents) window.addEventListener(event, onUserInput, true);
  };
  const releaseGroupFilter = run => {
    if (groupFilterRun !== run) return;
    clearTimeout(run.restoreTimer);
    if (run.searchProbe) restoreGroupSearchProbe(run.searchProbe.lease);
    run.verification?.observer?.disconnect();
    if (run.onUserInput) for (const event of groupFilterEvents) window.removeEventListener(event, run.onUserInput, true);
    groupFilterRun = null;
  };
  const finishGroupFilter = (run, restore = true) => {
    if (groupFilterRun !== run) return;
    if (!restore || !run.side || run.priorKey === 'unknown' || (run.priorKey === 'groups' && !run.reselect)) { releaseGroupFilter(run); return; }
    if (run.phase === 'restoring') return;
    run.phase = 'restoring';
    const restoreBy = Date.now() + 2500;
    let beforeRestore = null, last = null, stable = 0;
    const tick = () => {
      if (groupFilterRun !== run) return;
      if (window.__zhikeWsCaptureSession !== captureSessionId || Date.now() >= restoreBy || !discoveryNodeVisible(run.side)) {
        releaseGroupFilter(run);
        return;
      }
      const container = listContainer();
      const state = groupFilterScope(container, run.side);
      const temporary = run.reselect ? 'all' : 'groups';
      if (state && (state.key !== temporary && state.key !== run.priorKey || run.reselect && state.bar !== run.reselect.bar)) {
        releaseGroupFilter(run);
        return;
      }
      if (run.overflow) {
        try {
          if (closeBusinessGroupOverflow(run)) { run.restoreTimer = setTimeout(tick, 100); return; }
        } catch { releaseGroupFilter(run); return; }
      }
      if (run.reselect && state?.key === run.priorKey && !beforeRestore && !groupFilterLoading(container, run.side)) {
        container.scrollTop = run.priorScroll;
        try { container.dispatchEvent(new Event('scroll', { bubbles:true })); } catch {}
        releaseGroupFilter(run);
        return;
      }
      if (state?.key === temporary && !beforeRestore && canClickGroupFilter(state.options.get(run.priorKey))) {
        beforeRestore = groupFilterRows(container);
        try { state.options.get(run.priorKey).click(); } catch { releaseGroupFilter(run); return; }
      } else if (state?.key === run.priorKey && beforeRestore) {
        const sample = groupFilterRows(container);
        stable = sameGroupFilterRows(last, sample) ? stable + 1 : 1;
        last = sample;
        if (stable >= 2 && (!sameGroupFilterContent(beforeRestore, sample) || sameGroupFilterContent(run.before, sample)
            || hasLinkedGroupFilterPanel(state.selected, container, run.side))) {
          container.scrollTop = run.priorScroll;
          try { container.dispatchEvent(new Event('scroll', { bubbles:true })); } catch {}
          releaseGroupFilter(run);
          return;
        }
      }
      run.restoreTimer = setTimeout(tick, 100);
    };
    tick();
  };
  const cancelGroupFilter = (token = '', restore = true) => {
    clearVerifiedMonitorRows(token);
    const run = groupFilterRun;
    if (!token || (run?.verifyCandidates && token === run.token && run.phase !== 'restoring'))
      groupVerificationContinuation = null;
    const retained = retainedGroupVerificationFilter;
    if (retained && (!token || token === retained.token)) {
      clearRetainedGroupVerificationFilter();
      const current = listContainer();
      const state = groupFilterScope(current, retained.side);
      if (!run && restore && !groupMonitorState.visit && current === retained.container && state?.key === 'groups' && state.bar === retained.bar
          && window.__zhikeWsCaptureSession === captureSessionId && groupVerificationOnline()) {
        groupFilterRun = retained;
        finishGroupFilter(retained);
      }
    }
    if (!run || (token && token !== run.token)) return;
    if (run.searchProbe) restoreGroupSearchProbe(run.searchProbe.lease);
    if (allScan?.groupFilter === run) {
      const container = allScan.container;
      if (restore && run.priorKey === 'groups' && listContainer() === container) {
        const state = groupFilterScope(container, run.side, null, Boolean(run.searchOnly));
        if (state?.key === 'groups' && (!run.searchOnly || sameGroupsSearch(state.searchOnly, run.searchOnly)))
          container.scrollTop = run.priorScroll;
      }
      allScanGeneration += 1;
      allScan = null;
      unverifiedGroupNames = null;
      unverifiedGroupNamesTruncated = false;
      finishGroupDiscovery([], 'page-list-interrupted');
    }
    finishGroupFilter(run, restore);
  };
  const groupVerificationRowLimit = 16;
  const groupVerificationWindowLimit = 4;
  const groupVerificationSwitchPending = { supported:true, switchPending:true, filterPhase:'switching-filter' };
  const groupVerificationPending = { supported:true, switchPending:true, filterPhase:'verifying-rows' };
  const groupSearchProbePending = { supported:true, switchPending:true, filterPhase:'probing-search' };
  const groupVerificationFailure = (stage, code, reason = 'group-filter-unverified') =>
    ({ ...groupFilterUnavailable(reason), filterFailure:{ stage, code } });
  const groupVerificationRender = container => {
    const rows = rowNodes(container);
    return { container, count:rows.length, rows:rows.slice(0, 200) };
  };
  // List sorting can move the same owners while the filter or owned search
  // resolves. Individual clicks still recheck exact order, position and type.
  const sameGroupVerificationOwners = (previous, next) => {
    if (previous?.length !== next.length) return false;
    const owners = new Set(previous);
    return next.every(row => owners.has(row));
  };
  const groupVerificationRenderStable = (previous, next) => previous?.container === next.container && previous.count === next.count
    && sameGroupVerificationOwners(previous.rows, next.rows);
  const groupVerificationRenderReplaced = (before, after) => {
    if (!before || !after) return false;
    if (before.container !== after.container) return true;
    if (!before.count || before.count > before.rows.length || !after.count || after.count > after.rows.length) return false;
    return after.rows.every(row => !before.rows.includes(row));
  };
  const groupVerificationListProof = (run, container, state, rendered, render) => {
    if (state?.key !== 'groups' || !state.groups || !state.bar || state.searchOnly || run.reselect?.requireProbe) return false;
    if (hasLinkedGroupFilterPanel(state.groups, container, run.side)) return true;
    if (run.priorKey === 'groups' && run.reselect?.phase !== 'groups') return false;
    const changed = !sameGroupFilterContent(run.before, rendered);
    return (changed && (container !== run.beforeContainer || state.searchMode === 'groups'))
      || (state.searchMode === 'groups' && run.beforeSearchMode === 'all' && groupVerificationRenderReplaced(run.beforeRender, render));
  };
  const ownsGroupReselectionControls = (state, reselect) => state?.bar === reselect.bar
    && state.groups === reselect.groups && state.options.get('all') === reselect.all;
  // The renderer may replace only the filter toolbar after pressing a chip.
  // Rebind once per requested transition, inside the original DOM slot. The
  // new toolbar never attests results: the original Groups search must still
  // empty and restore this same list before a candidate can be opened.
  const rebindGroupReselectionBar = (run, container, state) => {
    const reselect = run.reselect;
    if (!reselect?.barSearch || window.__zhikeWsCaptureSession !== captureSessionId || reselect.bar.isConnected
        || !state?.bar || state.key !== reselect.phase
        || state.searchMode !== reselect.phase || !state.groups || !state.options?.get('all')
        || container !== run.beforeContainer || reselect.reboundPhase === reselect.phase
        || state.bar.parentElement !== reselect.barParent || state.bar.previousElementSibling !== reselect.previousSibling
        || state.bar.nextElementSibling !== reselect.nextSibling) return false;
    const search = ownedGroupsSearch(container, run.side, null, reselect.phase, explicitlySelectedFilter(state, reselect.phase));
    if (!sameGroupsSearch(search, reselect.barSearch) || groupSearchProbeValue(search.editor) !== '') return false;
    Object.assign(reselect, { bar:state.bar, all:state.options.get('all'), groups:state.groups, reboundPhase:reselect.phase, requireProbe:true });
    return true;
  };
  const clickOwnedGroupFilter = (run, state, container) => {
    if (run.verifyCandidates && !run.replacementParent && run.beforeRender.count === run.beforeRender.rows.length
        && document.querySelectorAll('#side').length === 1
        && run.side.contains(state.bar) && state.bar.contains(state.groups) && groupListSide(container) === run.side) {
      run.sidebarBeforeGroups = { parent:run.side.parentElement, container, rows:run.beforeRender.rows };
    }
    state.groups.click();
  };
  const groupReplacementScopeCurrent = (side, parent, container) => {
    if (!container || !discoveryNodeVisible(side) || side.parentElement !== parent
        || document.querySelectorAll('#side').length !== 1 || groupListSide(container) !== side) return false;
    return !Array.from(document.querySelectorAll(listSelector)).some(root => discoveryNodeVisible(root)
      && groupListSide(root) === side && !root.contains(container) && !container.contains(root));
  };
  const reattestGroupVerificationSidebar = (run, container) => {
    const previous = run.sidebarBeforeGroups;
    if (!previous?.parent?.isConnected || previous.container.isConnected || run.replacementParent) return 'refused';
    const sidebars = document.querySelectorAll('#side');
    if (sidebars.length > 1) return 'refused';
    const side = sidebars[0];
    if (!side || !container) return 'waiting';
    if (!groupReplacementScopeCurrent(side, previous.parent, container) || previous.rows.some(row => container.contains(row))) return 'refused';
    const state = groupFilterScope(container, side);
    if (state?.key !== 'groups' || !state.groups || state.searchMode === 'all') return 'waiting';
    // The previous filter, list and scroll belong to detached nodes. This
    // sidebar still needs independent evidence from its current panel or search.
    Object.assign(run, { side, replacementParent:previous.parent, sidebarBeforeGroups:null, priorKey:'unknown', priorScroll:0,
      before:null, beforeContainer:null, beforeRender:null, beforeSearchMode:'', reselect:null, unknownStartBar:null,
      searchOnly:null, last:null, lastRender:null, selectedAt:0, emptySince:0, stable:0 });
    groupVerificationContinuation = null;
    return 'adopted';
  };
  const groupVerificationLinkedPanel = (run, state, container) => hasLinkedGroupFilterPanel(state?.groups, container, run.side)
    && (!run.replacementParent || [state.groups.id, state.groups.getAttribute('aria-controls')].every(id => id.length <= 128
      && document.querySelectorAll('#' + CSS.escape(id)).length === 1));
  const settleGroupVerificationReselection = (run, container, state) => {
    const reselect = run.reselect;
    const sameControls = ownsGroupReselectionControls(state, reselect);
    const unknownAll = state?.key === 'unknown' && sameControls;
    if ((!unknownAll && state?.key !== 'all') || state.bar !== reselect.bar || groupFilterLoading(container, run.side)) return groupVerificationSwitchPending;
    const next = groupFilterRows(container);
    const render = groupVerificationRender(container);
    const changed = !sameGroupFilterContent(reselect.initial, next) || (state.searchMode === 'all'
      && groupVerificationRenderReplaced(reselect.initialRender, render));
    const stable = sameGroupFilterRows(reselect.last, next) && groupVerificationRenderStable(reselect.lastRender, render);
    reselect.stable = changed ? (stable ? reselect.stable + 1 : 1) : 0;
    reselect.last = next;
    reselect.lastRender = render;
    const readyForProbe = (state.searchMode === 'all' || sameControls) && Date.now() >= reselect.fallbackAt;
    if (reselect.stable < 3 && !readyForProbe) return groupVerificationSwitchPending;
    if (!canClickGroupFilter(state.groups)) {
      finishGroupFilter(run);
      return groupVerificationFailure('switching-filter', 'active-groups-unconfirmed');
    }
    Object.assign(run, { before:next, beforeContainer:container, beforeRender:render, beforeSearchMode:state.searchMode, last:null, stable:0, selectedAt:0 });
    // Returning through the original control can restore Groups, but an
    // unverified All render cannot certify that list. Require the owned
    // Groups search to clear and restore its results before any row opens.
    reselect.requireProbe ||= unknownAll || (reselect.stable < 3 && state.searchMode !== 'all');
    reselect.phase = 'groups';
    try { clickOwnedGroupFilter(run, state, container); }
    catch { finishGroupFilter(run); return groupVerificationFailure('switching-filter', 'active-groups-unconfirmed'); }
    return groupVerificationSwitchPending;
  };
  const groupVerificationOnline = () => navigator.onLine !== false && !Array.from(document.querySelectorAll(
    '[data-testid="alert-computer"], [data-testid="alert-phone"], [data-testid="alert-offline"], [data-testid="connection-lost"], [data-testid="qrcode"], canvas[aria-label*="QR" i]'
  )).some(discoveryNodeVisible);
  const groupResultHeadingSelector = 'h1, h2, h3, h4, h5, h6, [role="heading"], [data-testid="search-section-header"], [data-testid="search-results-section-title"]';
  const groupResultSectionLabel = text => {
    const label = groupFilterText(text).normalize('NFKC').replace(/:$/, '').trim();
    if (/^(?:groups|group chats|群组|群組|群聊|群组聊天|群組聊天|groupes|discussions de groupe|gruppen|gruppenchats|grupos|chats de grupo|conversas em grupo|グループ|グループチャット)$/.test(label))
      return 'groups';
    if (/^(?:contacts?|messages?|channels?|communities|status|calls|files|media|links|联系人|聯絡人|聯繫人|消息|訊息|信息|频道|頻道|社群|动态|通话|通話|文件|媒体|媒體|链接|連結|contactos|contatos|mensajes|mensagens|canales|canais|chaînes|communautés|kontakte|nachrichten|kanäle|連絡先|メッセージ|チャンネル)$/.test(label))
      return 'other';
    return '';
  };
  const groupResultSectionHeading = node => {
    if (!node || node.closest(`${foreignGroupSearchContext}, [role="search"], [role="navigation"]`)) return '';
    const heading = node.matches(groupResultHeadingSelector);
    const row = node.closest(groupListRowSelector);
    if (row && (row !== node || !heading)) return '';
    const child = node.firstElementChild;
    const plain = node.matches('div, span') && discoveryNodeVisible(node)
      && (!child || (node.children.length === 1 && child.matches('span') && !child.children.length));
    if (!heading && !plain) return '';
    const label = groupResultSectionLabel(node.getAttribute('aria-label') || node.textContent);
    return label || (heading ? 'other' : '');
  };
  const groupVerificationPartitionAllows = (row, container) => {
    if (groupRowOwners(row).some(owner => ['data-chat-type', 'data-conversation-type', 'data-thread-type'].some(attribute =>
      /^(?:channels?|status|broadcasts?|newsletters?)$/i.test(owner.getAttribute(attribute) || ''))
      || [...groupPeerAttributes, ...groupRowAlternatePeerAttributes, 'data-message-id'].some(attribute =>
        /^(?:true_|false_)?[a-z0-9.:-]+@(?:broadcast|newsletter)(?:$|_[a-z0-9.-]+)/i.test(owner.getAttribute(attribute) || '')))) return false;
    const root = container.closest('#pane-side') || container.closest(listSelector) || container;
    const side = groupListSide(container);
    const boundary = side?.contains(root) ? side : root.parentElement;
    let groupSection = false, searchResults = false;
    for (let node = row; node && node !== boundary; node = node.parentElement) {
      const testId = groupFilterText(node.getAttribute('data-testid')).replace(/_/g, '-');
      const resultType = groupFilterText(node.getAttribute('data-search-result-type') || node.getAttribute('data-result-type'));
      const machine = /^(?:search-(?:results?|section|category)-(groups?|group-chats|contacts?|messages?|channels?|status|communities)|search-(groups?|group-chats|contacts?|messages?|channels?|status|communities)-(?:results?|section))$/.exec(testId);
      const machineType = machine?.[1] || machine?.[2] || resultType;
      if (machineType && !/^(?:groups?|group-chats)$/.test(machineType)) return false;
      groupSection ||= Boolean(machineType);
      if (!machine && !node.matches(groupResultHeadingSelector) && /^search[-:](?:results?|sections?)(?:[-:]|$)/.test(testId)) {
        if (!/^search[-:]results?$/.test(testId)) return false;
        searchResults = true;
      }
      if (node !== row) {
        const semantic = node !== root && node.matches('section, [role="group"], [role="region"]');
        const labels = node.getAttribute('aria-labelledby')?.trim().split(/\s+/).map(id => {
          const label = document.getElementById(id);
          return label && root.contains(label) && !label.closest(groupListRowSelector) ? groupResultSectionLabel(label.textContent) : '';
        }) || [];
        labels.push(groupResultSectionLabel(node.getAttribute('aria-label')));
        const headings = semantic ? Array.from(node.children).map(groupResultSectionHeading).filter(Boolean) : [];
        const partition = semantic && (headings.length > 0 || node.matches('[role="group"], [role="region"], [aria-label], [aria-labelledby]'));
        labels.push(...headings);
        if (labels.includes('other') || (partition && !machineType && !labels.includes('groups'))) return false;
        groupSection ||= labels.includes('groups');
      }
      if (!root.contains(node.parentElement)) continue;
      // WhatsApp can render category headings as peers of its chat rows.
      // Only a standalone heading at the same DOM level can partition them.
      for (let peer = node.previousElementSibling, seen = 0; peer; peer = peer.previousElementSibling) {
        if (++seen > 250) return false;
        const section = groupResultSectionHeading(peer);
        if (!section) continue;
        if (section !== 'groups') return false;
        groupSection = true;
        break;
      }
    }
    return !searchResults || groupSection;
  };
  const visibleGroupVerificationRow = (row, container) => {
    if (!groupRowSourceVisible(row, row) || !container.contains(row) || row.closest('nav, form, #main, [role="toolbar"], [role="tablist"], [role="search"], [role="searchbox"], [role="menu"], [role="listbox"]')) return false;
    const rect = row.getBoundingClientRect(), viewport = container.getBoundingClientRect();
    const left = Math.max(rect.left, viewport.left, 0), right = Math.min(rect.right, viewport.right, window.innerWidth);
    const top = Math.max(rect.top, viewport.top, 0), bottom = Math.min(rect.bottom, viewport.bottom, window.innerHeight);
    if (left >= right || top >= bottom) return false;
    const hit = document.elementFromPoint((left + right) / 2, (top + bottom) / 2);
    return Boolean(hit && row.contains(hit));
  };
  const groupSemanticChatButton = 'div[role="button"]:not([tabindex]), div[role="button"][tabindex="-1"]';
  const groupRovingChatActionSelector = groupSemanticChatButton + ', div[tabindex="-1"]:not([role])';
  const groupVerificationCandidate = (row, container) => {
    if (!visibleGroupVerificationRow(row, container) || !groupVerificationPartitionAllows(row, container)) return null;
    const binding = groupRowBinding(row, true);
    const jid = binding.groups.size === 1 ? [...binding.groups][0] : '';
    if (binding.direct || binding.groups.size > 1 || isNavigationRow(row, jid)
        || conversationTypeFromNode(row, jid).conversationType === 'direct') return null;
    const cell = groupRowPrimaryCell(row);
    if (!cell || !cell.matches(groupRowCellSelector) || !groupRowSourceVisible(cell, row)) return null;
    const actions = new Set(Array.from(cell.querySelectorAll('[data-testid="cell-frame-title"]'))
      .filter(title => groupRowSourceVisible(title, row) && !title.closest(groupRowPreviewContext))
      .map(title => {
        const action = title.closest(groupRowActionSelector + ', ' + groupSemanticChatButton);
        if (action && action !== cell && cell.contains(action)) return action;
        return title.closest(groupRovingChatActionSelector) || action;
      })
      .filter(action => action && cell.contains(action) && groupRowSourceVisible(action, row)));
    const title = visibleGroupTitle(row);
    if (!actions.size && title) {
      for (const owner of groupRowLabelOwners(row, cell)) {
        if (owner === row || owner === cell) continue;
        const label = groupUnreadLabel(owner.getAttribute('aria-label'));
        if (label && checkedGroupVisibleTitle(label[2]) === title) actions.add(owner);
      }
    }
    if (actions.size > 1) return null;
    const control = actions.values().next().value || cell;
    if (control !== cell && control.matches(groupRovingChatActionSelector)) {
      // An inactive roving tab stop can still own the click handler. Require
      // the primary cell's direct child and its own visible conversation title.
      const interactive = control.hasAttribute('role') ? 'button, [role="button"]' : 'button, [role="button"], [tabindex]';
      if (control.parentElement !== cell || control.closest('[aria-disabled="true"], [aria-haspopup]:not([aria-haspopup="false"]), [role="toolbar"], [role="menuitem"]')
          || !Array.from(control.querySelectorAll('[data-testid="cell-frame-title"]')).some(node =>
            groupRowSourceVisible(node, row) && !node.closest(groupRowPreviewContext)
            && node.closest(interactive) === control)) return null;
      const buttonBinding = groupRowBinding(control, true);
      if (buttonBinding.direct || [...buttonBinding.groups].some(peer => peer !== jid)) return null;
    }
    if (typeof control.click !== 'function') return null;
    return { row, control, jid, title };
  };
  const groupVerificationVisibleRows = container => rowNodes(container).filter(row => visibleGroupVerificationRow(row, container));
  const groupVerificationObservableRows = container => rowNodes(container).filter(row =>
    container.contains(row) && groupRowSourceVisible(row, row));
  const startGroupVerificationSearchProbe = (run, container, scope) => {
    const blocked = observation => {
      run.blockedProbe = { container, scope, observation };
      return null;
    };
    if (!groupVerificationVisibleRows(container).length) return blocked('groups-no-visible-candidate');
    const lease = prepareGroupSearchProbe(container, run.side);
    if (!lease || (run.reselect?.reboundPhase && !sameGroupsSearch(lease, run.reselect.barSearch))) return blocked('groups-search-field-unavailable');
    const probeText = 'zhike-group-probe-' + Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2, '0')).join('');
    if (!focusGroupSearchProbe(lease)) {
      restoreGroupSearchProbe(lease);
      return blocked('groups-search-focus-unconfirmed');
    }
    run.blockedProbe = null;
    run.searchProbe = { lease, probeText, phase:'focused', until:Math.min(run.startedAt + 10000, Date.now() + 2400), stable:0, last:null };
    run.phase = 'probing-search';
    return groupSearchProbePending;
  };
  const abortGroupVerificationSearchProbe = (run, code, interrupted = false) => {
    restoreGroupSearchProbe(run.searchProbe.lease);
    run.searchProbe = null;
    finishGroupFilter(run, !interrupted);
    return groupVerificationFailure('probing-search', code, interrupted ? 'group-filter-interrupted' : 'group-filter-unverified');
  };
  const continueGroupVerificationSearchProbe = run => {
    const probe = run.searchProbe;
    const { lease } = probe;
    const expected = probe.phase === 'empty' ? probe.probeText : '';
    if (!groupVerificationOnline() || !groupSearchProbeEditorOwned(lease) || groupSearchProbeValue(lease.editor) !== expected)
      return abortGroupVerificationSearchProbe(run, 'search-ownership-lost', true);
    const container = listContainer();
    if (run.replacementParent && !groupReplacementScopeCurrent(run.side, run.replacementParent, container))
      return abortGroupVerificationSearchProbe(run, 'search-ownership-lost', true);
    const originalList = container === lease.container;
    const outerList = container === lease.root && lease.root.contains(lease.container) && lease.container.isConnected
      && groupVerificationObservableRows(container).length === 0;
    if ((!originalList && !outerList) || (probe.phase === 'empty' && !groupSearchProbeCurrent(lease, expected)))
      return abortGroupVerificationSearchProbe(run, 'search-ownership-lost', true);
    if (Date.now() >= probe.until) {
      const code = probe.phase === 'focused' ? 'search-editor-unavailable'
        : probe.phase === 'empty' ? 'search-no-empty-results' : 'search-no-restored-results';
      return abortGroupVerificationSearchProbe(run, code);
    }
    const state = probe.phase === 'released' ? groupFilterScope(container, run.side, null, true) : null;
    const visible = groupVerificationObservableRows(container);
    const done = !groupFilterLoading(container, run.side);
    const hasResults = originalList && visible.length > 0 && groupVerificationVisibleRows(container).length > 0;
    const expectedResults = probe.phase === 'empty' ? visible.length === 0 : hasResults && (probe.phase === 'released'
      ? state?.key === 'groups' && state.searchMode === 'groups' && groupSearchProbeCurrent(lease, '')
      : groupSearchProbeCurrent(lease, ''));
    // A virtualized neighbor can remount on each update. During nonempty
    // phases require at least one row owner to survive the entire sample
    // window. The empty phase must still clear every observable row.
    if (done && expectedResults) {
      const visibleOwners = new Set(visible);
      const retained = probe.last?.filter(row => visibleOwners.has(row));
      const stable = probe.last && (probe.phase === 'empty' || retained.length > 0);
      probe.stable = stable ? probe.stable + 1 : 1;
      probe.last = stable ? retained : visible.slice(0, 200);
    } else {
      probe.stable = 0;
      probe.last = null;
    }
    if (probe.stable < 3) return groupSearchProbePending;
    if (probe.phase === 'focused') {
      if (!writeGroupSearchProbe(lease, probe.probeText))
        return abortGroupVerificationSearchProbe(run, 'search-editor-unavailable');
      Object.assign(probe, { phase:'empty', until:Math.min(run.startedAt + 15000, Date.now() + 3800), stable:0, last:null });
      return groupSearchProbePending;
    }
    if (probe.phase === 'empty') {
      if (!restoreGroupSearchProbe(lease, true))
        return abortGroupVerificationSearchProbe(run, 'search-ownership-lost', true);
      Object.assign(probe, { phase:'restored', until:Math.min(run.startedAt + 19500, Date.now() + 4400), stable:0, last:null });
      return groupSearchProbePending;
    }
    if (probe.phase === 'restored') {
      if (!restoreGroupSearchProbe(lease)) return abortGroupVerificationSearchProbe(run, 'search-ownership-lost', true);
      Object.assign(probe, { phase:'released', until:Math.min(run.startedAt + 22500, Date.now() + 2600), stable:0, last:null });
      return groupSearchProbePending;
    }
    run.searchWitness = lease;
    run.searchProbe = null;
    return startGroupIdentityVerification(run, container, state);
  };
  // Recycled row nodes can represent a different logical position after a
  // scroll. These coordinates schedule visits and never attest an identity.
  const groupVerificationPosition = (row, container) => {
    const index = row.getAttribute('aria-rowindex') || '';
    const offset = row.getBoundingClientRect().top - container.getBoundingClientRect().top + container.scrollTop;
    return `${/^[1-9]\d{0,6}$/.test(index) ? index : ''}:${Math.round(offset)}`;
  };
  const setGroupVerificationWindow = (batch, visible, resumeIndex = 0) => {
    batch.observed = Math.max(batch.observed, visible.length);
    const candidates = [];
    for (let windowIndex = resumeIndex; windowIndex < visible.length; windowIndex++) {
      const row = visible[windowIndex];
      const candidate = groupVerificationCandidate(row, batch.container);
      if (!candidate) {
        if (!batch.skipped.has(row)) {
          batch.skipped.add(row);
          batch.unconfirmedTypeRows = Math.min(24, batch.unconfirmedTypeRows + 1);
        }
        continue;
      }
      const position = groupVerificationPosition(row, batch.container);
      const visitKey = `${position}:${candidate.jid}`;
      if (batch.visited.has(visitKey)) continue;
      if (candidate.jid && batch.seen.has(candidate.jid)) continue;
      candidates.push({ ...candidate, position, visitKey, windowIndex });
    }
    const room = groupVerificationRowLimit - batch.visitedRows;
    batch.rows = candidates.slice(0, room);
    batch.index = 0;
    batch.nextWindowIndex = candidates[room]?.windowIndex ?? visible.length;
    batch.limited ||= candidates.length > room;
    batch.ownedRows = new Set(batch.rows.map(item => item.row));
    batch.changed.clear();
  };
  const moveGroupVerificationWindow = (batch, nextScroll, resumeIndex = 0) => {
    const previous = batch.scroll;
    try {
      batch.container.scrollTop = nextScroll;
      batch.scroll = Number(batch.container.scrollTop || 0);
      batch.container.dispatchEvent(new Event('scroll', { bubbles:true }));
    } catch { return false; }
    if (batch.scroll <= previous + 1) return false;
    const index = Math.abs(batch.scroll - nextScroll) <= 1 ? resumeIndex : 0;
    batch.waitForWindow = { last:[], count:0, after:Date.now() + 300, resumeIndex:index };
    return true;
  };
  const startGroupIdentityVerification = (run, container, state) => {
    const scroll = Number(container.scrollTop || 0);
    const batch = { container, bar:state.bar, linkedPanel:groupVerificationLinkedPanel(run, state, container),
      scroll, initialScroll:scroll, windows:1, waitForWindow:null, observed:0, unconfirmedTypeRows:0, unverifiedPaneRows:0, visitedRows:0,
      reasons:{ actionUnconfirmed:0, paneUnconfirmed:0, identityMissing:0, identityConflict:0, evidenceUnstable:0 },
      limited:false, seen:new Map(), conflictingTitles:new Set(), changed:new Set(), skipped:new WeakSet(), visited:new Set(),
      by:Math.min(run.startedAt + 41500, Date.now() + 24500), pending:null };
    const saved = groupVerificationContinuation;
    groupVerificationContinuation = null;
    // A new explicit request must re-prove the Groups view before reusing
    // its physical position. This cursor belongs only to this capture script.
    const resume = saved && saved.side === run.side && saved.container === container && saved.bar === state.bar
      && saved.width === container.clientWidth && saved.height === container.clientHeight
      && Math.abs(saved.initialScroll - scroll) <= 1 && saved.scroll <= container.scrollHeight - container.clientHeight + 1 ? saved : null;
    if (!resume || resume.scroll <= scroll + 1 || !moveGroupVerificationWindow(batch, resume.scroll, resume.index)) {
      const index = resume && Math.abs(resume.scroll - batch.scroll) <= 1 ? resume.index : 0;
      setGroupVerificationWindow(batch, groupVerificationVisibleRows(container), index);
    }
    batch.markChanged = records => {
      for (const record of records) {
        let node = record.target.nodeType === 1 ? record.target : record.target.parentElement;
        while (node && node !== container) {
          if (batch.ownedRows.has(node)) {
            const previous = record.oldValue;
            const label = record.attributeName === 'aria-label' && record.target.getAttribute('aria-label');
            const onlyUnreadCount = label && previous && (groupUnreadLabel(previous) || groupUnreadLabel(label))
              && groupAccessibleLabelTitle(previous) === groupAccessibleLabelTitle(label)
              && groupRowLabelOwners(node, groupRowPrimaryCell(node)).includes(record.target);
            if (!onlyUnreadCount) batch.changed.add(node);
            break;
          }
          node = node.parentElement;
        }
      }
    };
    batch.observer = new MutationObserver(batch.markChanged);
    batch.observer.observe(container, { subtree:true, childList:true, characterData:true, attributes:true, attributeOldValue:true,
      attributeFilter:[...groupPeerAttributes, ...groupRowAlternatePeerAttributes, 'data-message-id', 'data-is-group', 'data-chat-type',
        'data-conversation-type', 'data-thread-type', 'data-testid', 'role', 'title', 'hidden', 'aria-hidden', 'aria-label', 'aria-rowindex'] });
    run.verification = batch;
    run.phase = 'verifying';
    return groupVerificationPending;
  };
  const advanceGroupVerificationWindow = batch => {
    const { container, scroll } = batch;
    const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
    if (maxScroll <= scroll + 1) return false;
    if (batch.windows >= groupVerificationWindowLimit || batch.visitedRows >= groupVerificationRowLimit || Date.now() >= batch.by) {
      batch.limited = true;
      return false;
    }
    const next = Math.min(maxScroll, scroll + Math.max(1, Math.floor(container.clientHeight * 0.85)));
    if (!moveGroupVerificationWindow(batch, next)) { batch.limited = true; return false; }
    batch.windows += 1;
    return true;
  };
  const finishGroupIdentityVerification = run => {
    const batch = run.verification;
    batch.observer.disconnect();
    const rows = [...batch.seen.values()];
    const coverage = 'page-list-limit';
    const limited = batch.limited || batch.index < batch.rows.length;
    if (limited) groupVerificationContinuation = {
      side:run.side, container:batch.container, bar:batch.bar,
      width:batch.container.clientWidth, height:batch.container.clientHeight,
      initialScroll:batch.initialScroll, scroll:batch.scroll,
      index:batch.waitForWindow?.resumeIndex ?? batch.rows[batch.index]?.windowIndex ?? batch.nextWindowIndex,
    };
    unverifiedGroupNames = null;
    unverifiedGroupNamesTruncated = false;
    groupDiscovery = { scanId:nextCatalogScanId(), listReady:true, listRoot:batch.container.closest('#pane-side') ? 'pane-side' : 'semantic',
      adapter:groupAdapterProfile('web-dom-opened-group'), observedRows:batch.observed, hasUnidentifiedGroups:batch.unconfirmedTypeRows + batch.unverifiedPaneRows > 0,
      unidentifiedGroupRows:batch.unconfirmedTypeRows + batch.unverifiedPaneRows, zeroReason:'', openedPane:rows.length ? 'verified' : 'not-checked',
      verification:{ visitedRows:batch.visitedRows, unconfirmedTypeRows:batch.unconfirmedTypeRows, unverifiedPaneRows:batch.unverifiedPaneRows,
        ...(batch.unverifiedPaneRows ? { reasons:batch.reasons } : {}), limited } };
    finishGroupDiscovery(rows, coverage, run.token);
    if (batch.scroll !== batch.initialScroll) {
      batch.container.scrollTop = batch.initialScroll;
      try { batch.container.dispatchEvent(new Event('scroll', { bubbles:true })); } catch {}
    }
    if (rows.length && run.priorKey !== 'groups' && run.priorKey !== 'unknown') {
      retainGroupVerificationFilter(run);
      releaseGroupFilter(run);
    } else finishGroupFilter(run);
    return discoveryReply(rows, false, false, coverage);
  };
  const continueGroupIdentityVerification = run => {
    const batch = run.verification;
    const container = listContainer();
    const state = groupFilterScope(container, run.side, null, Boolean(run.searchWitness || run.searchOnly));
    if (!groupVerificationOnline() || container !== batch.container || state?.key !== 'groups' || state.bar !== batch.bar
        || (run.replacementParent && !groupReplacementScopeCurrent(run.side, run.replacementParent, container))
        || (run.searchWitness && !groupSearchProbeCurrent(run.searchWitness, ''))
        || (batch.linkedPanel ? !groupVerificationLinkedPanel(run, state, container) : state.searchMode === 'all')
        || Math.abs(Number(container.scrollTop || 0) - batch.scroll) > 1) {
      cancelGroupFilter(run.token, false);
      return groupVerificationFailure('scope', 'list-scope-changed', 'group-filter-interrupted');
    }
    batch.markChanged(batch.observer.takeRecords());
    if (batch.waitForWindow) {
      if (Date.now() >= batch.by) { batch.limited = true; return finishGroupIdentityVerification(run); }
      const waiting = batch.waitForWindow;
      const visible = groupVerificationVisibleRows(container);
      const settled = !groupFilterLoading(container, run.side) && Date.now() >= waiting.after;
      waiting.count = settled ? (visible.length === waiting.last.length && visible.every((node, index) => node === waiting.last[index]) ? waiting.count + 1 : 1) : 0;
      waiting.last = visible;
      if (waiting.count < 3) return groupVerificationPending;
      setGroupVerificationWindow(batch, visible, waiting.resumeIndex);
      batch.waitForWindow = null;
    }
    if (batch.pending) {
      const pending = batch.pending;
      const observation = { reason:'actionUnconfirmed' };
      const sample = sampleOpenedGroupProof(container, true, pending, observation);
      const revealedDormantOwner = revealedDormantOpenedGroupOwner(sample, pending.dormantOwners);
      const rowAlreadyBound = hasReliableOpenedRowBinding(sample) && pending.jid === sample.jid;
      const sameRow = pending.control.isConnected && pending.row.contains(pending.control)
        && groupVerificationPosition(pending.row, container) === pending.position && visibleGroupTitle(pending.row) === pending.title;
      const paneTransition = sameRow && witnessedGroupPaneTransition(pending.before, sample, pending.transition);
      const fresh = sameRow && sample && sample.row === pending.row && (!pending.jid || pending.jid === sample.jid)
        && (!revealedDormantOwner || rowAlreadyBound)
        && (pending.previouslySelected ? (sample.independentlyBound || verifiedCurrentOpenedGroupMessageQuorum()?.row === pending.row)
          : (sample.ownedHeader ? pending.noPriorHeader : pending.noPriorPane) || isFreshOpenedGroupProof(pending.before, sample) || paneTransition);
      const sameSample = fresh && sameOpenedGroupProof(pending.sample, sample);
      pending.sampleCount = fresh ? (sameSample ? pending.sampleCount + 1 : 1) : 0;
      if (!sameSample) pending.firstSampleAt = Date.now();
      const title = fresh && !revealedDormantOwner && !pending.previouslySelected && (pending.noPriorPane || pending.before?.header !== sample.header || paneTransition)
        ? safeOpenedGroupTitle(sample, pending.row, sample.ownedHeader) : '';
      const sameTitle = sameSample && title && title === pending.sampleTitle;
      pending.titleCount = title ? (sameTitle ? pending.titleCount + 1 : 1) : 0;
      if (!sameTitle) pending.firstTitleAt = Date.now();
      pending.sampleTitle = title;
      if (fresh) pending.by = Math.max(pending.by, Math.min(Date.now() + 600, pending.hardBy));
      if (pending.sampleCount >= 3 && Date.now() - pending.firstSampleAt >= 300) {
        const jid = sample.jid;
        const confirmedTitle = pending.titleCount >= 3 && Date.now() - pending.firstTitleAt >= 300 ? title : '';
        rememberVerifiedMonitorRow(sample.row, jid, { container, side:run.side, token:run.token, sample, searchWitness:run.searchWitness || null });
        const earlier = batch.seen.get(jid);
        const titleConflict = confirmedTitle && earlier && earlier.displayName !== jid && earlier.displayName !== confirmedTitle;
        if (titleConflict) batch.conflictingTitles.add(jid);
        if (!earlier || titleConflict || (confirmedTitle && earlier.displayName === jid && !batch.conflictingTitles.has(jid))) {
          const acceptedTitle = titleConflict ? '' : confirmedTitle;
          const evidence = sample.ownedHeader ? 'opened-pane-owned-header' : 'opened-pane-message-quorum';
          batch.seen.set(jid, { conversationKey:jid, externalId:jid, displayName:acceptedTitle || jid, title:acceptedTitle || jid,
            conversationType:'group', isGroup:true, discoverySource:'opened-group',
            identityEvidence:acceptedTitle ? evidence + '-titled' : evidence });
        }
        batch.pending = null;
        return groupVerificationPending;
      }
      pending.sample = fresh ? sample : null;
      if (Date.now() < pending.by && Date.now() < batch.by) return groupVerificationPending;
      if (sameRow && sample?.row === pending.row) {
        if (pending.jid && sample.jid !== pending.jid) observation.reason = 'identityConflict';
        else observation.reason = fresh ? 'evidenceUnstable' : 'paneUnconfirmed';
      } else if (sameRow && observation.reason === 'paneUnconfirmed' && currentGroupPaneProof().openedPane === 'conflicting-binding') {
        observation.reason = 'identityConflict';
      }
      batch.reasons[sameRow ? observation.reason : 'actionUnconfirmed'] += 1;
      batch.unverifiedPaneRows += 1;
      batch.pending = null;
    }
    if (batch.index >= batch.rows.length || Date.now() >= batch.by)
      return advanceGroupVerificationWindow(batch) ? groupVerificationPending : finishGroupIdentityVerification(run);
    const candidate = batch.rows[batch.index++];
    const { row, control, jid, title } = candidate;
    const current = !batch.changed.has(row) && rowNodes(container).includes(row) && groupVerificationCandidate(row, container);
    if (!current || current.control !== control || current.jid !== jid || current.title !== title
        || groupVerificationPosition(row, container) !== candidate.position) {
      batch.unconfirmedTypeRows = Math.min(24, batch.unconfirmedTypeRows + 1);
      return groupVerificationPending;
    }
    const selected = groupRowHasOwnedSelection(row, control);
    const previousPane = document.querySelector('#main');
    const before = snapshotOpenedGroupMessagePane(true);
    const transition = !selected && captureGroupPaneTransition(container, row, before);
    const noPriorHeader = !discoveryNodeVisible(previousPane);
    const noPriorPane = noPriorHeader || (!previousPane.querySelector(groupDiscoveryHeaderSelector)
      && !previousPane.querySelector(openedPaneMessagesSelector));
    const dormantOwners = previousPane ? collectDormantOpenedGroupOwners() : null;
    batch.visitedRows += 1;
    const startedAt = Date.now();
    batch.visited.add(candidate.visitKey);
    batch.pending = { row, control, jid, title, position:candidate.position, before, transition, noPriorPane, noPriorHeader, dormantOwners, previouslySelected:selected, sample:null, sampleCount:0, firstSampleAt:0,
      sampleTitle:'', titleCount:0, firstTitleAt:0, by:startedAt + 2900, hardBy:startedAt + 4200 };
    if (!selected) {
      try { control.click(); }
      catch {
        batch.reasons.actionUnconfirmed += 1;
        batch.unverifiedPaneRows += 1;
        batch.pending = null;
      }
    }
    return groupVerificationPending;
  };
  const discoverGroupFilter = (token, verifyCandidates = false) => {
    if (!backgroundCollectorRole || !groupMonitorOnly || inventoryOnly || window.__zhikeWsCaptureSession !== captureSessionId
        || !/^[0-9a-f]{32}$/.test(token)) return groupFilterUnavailable('group-filter-unavailable');
    if (dedicatedDocumentHidden()) return groupVerificationFailure('scope', 'document-hidden', 'group-filter-interrupted');
    let run = groupFilterRun;
    if (run && (run.token !== token || run.verifyCandidates !== verifyCandidates || !['waiting', 'switching', 'probing-search', 'verifying'].includes(run.phase)))
      return groupFilterUnavailable('group-filter-interrupted');
    if (!run) {
      if (lastGroupFilterToken === token) return groupFilterUnavailable('group-filter-interrupted');
      lastGroupFilterToken = token;
      const queuedAt = Date.now();
      groupFilterRun = run = { token, verifyCandidates, queuedAt, phase:'waiting' };
    }
    if (verifyCandidates && !groupVerificationOnline()) {
      cancelGroupFilter(token, false);
      return groupVerificationFailure('scope', 'list-scope-changed', 'group-filter-interrupted');
    }
    if (run.phase === 'probing-search') return continueGroupVerificationSearchProbe(run);
    if (run.phase === 'verifying') return continueGroupIdentityVerification(run);
    if (run.phase === 'waiting') {
      if (groupMonitorState.visit || allScan) {
        if (Date.now() >= run.queuedAt + 7000) {
          cancelGroupFilter(token);
          return verifyCandidates ? groupVerificationFailure('waiting-monitor', 'monitor-visit-busy', 'group-filter-interrupted') : groupFilterUnavailable('group-filter-interrupted');
        }
        // Give an existing authorized visit or scan its current paint turn.
        // Reserving the token above stops the heartbeat from starting another.
        drainDueCollectorTasks(4);
        return { supported:true, switchPending:true, waitingForMonitorVisit:true, ...(verifyCandidates ? { filterPhase:'waiting-monitor' } : {}) };
      }
      // An explicit verification may spend up to 7s waiting for the previous
      // scan before starting its own bounded work (41.5s under the 50s host deadline).
      // The shorter read-only operation shares its original 8s host budget.
      run.startedAt ??= verifyCandidates ? Date.now() : run.queuedAt;
      run.switchBy = run.startedAt + 7000;
      const container = listContainer();
      const side = groupListSide(container);
      const details = {};
      const state = groupFilterScope(container, side, details, true, null, verifyCandidates);
      const businessOverflow = state?.key === 'all' && state.searchMode === 'all' && !state.groups && canClickGroupFilter(state.overflow);
      const unavailable = !container ? 'list-unavailable' : !discoveryNodeVisible(side) ? 'sidebar-unavailable' : !state ? 'filter-bar-unverified'
        : state.key !== 'groups' && !canClickGroupFilter(state.groups) && !businessOverflow ? 'group-control-unavailable' : '';
      if (unavailable) {
        run.readyBy ||= Math.min(run.switchBy, Date.now() + 1200);
        if (Date.now() < run.readyBy) return { supported:true, switchPending:true };
        const sidebarFallback = !verifyCandidates && (unavailable === 'filter-bar-unverified' || unavailable === 'group-control-unavailable')
          ? discoverVisibleSidebarGroups(container, side, token, unavailable) : null;
        const fallback = sidebarFallback || (!verifyCandidates && discoverVerifiedOpenedGroup(container, token, unavailable));
        releaseGroupFilter(run);
        if (fallback) return fallback;
        const failure = groupFilterUnavailable('group-filter-unavailable', unavailable);
        if (unavailable === 'filter-bar-unverified' && details.filterToolbarDetail) failure.filterToolbarDetail = details.filterToolbarDetail;
        return failure;
      }
      Object.assign(run, { side, priorKey:state.key, priorScroll:Number(container.scrollTop || 0), beforeContainer:container, before:groupFilterRows(container),
        phase:'switching', stable:0, last:null, searchOnly:state.searchOnly || null });
      if (state.key === 'unknown') run.unknownStartBar = state.bar;
      if (verifyCandidates) Object.assign(run, { beforeRender:groupVerificationRender(container), beforeSearchMode:state.searchMode });
      run.onUserInput = event => {
        if (!event.isTrusted || !(verifyCandidates || run.side.contains(event.target) || run.searchOnly?.root.contains(event.target))) return;
        if (run.searchProbe) run.searchProbe.lease.focused = false;
        cancelGroupFilter(token, false);
      };
      groupFilterRun = run;
      for (const event of groupFilterEvents) window.addEventListener(event, run.onUserInput, true);
      if (verifyCandidates && state.key === 'groups' && !hasLinkedGroupFilterPanel(state.groups, container, side)) {
        const all = state.options?.get('all');
        const selected = state.groups && groupFilterSelection(state.groups, state.bar, [...state.options.values()]);
        if (!state.searchOnly && selected?.selected && canClickGroupFilter(all) && canClickGroupFilter(state.groups)) {
          run.reselect = { phase:'all', bar:state.bar, all, groups:state.groups, initial:run.before, initialRender:run.beforeRender, last:null, lastRender:null, stable:0,
            barSearch:ownedGroupsSearch(container, side, null, 'groups', explicitlySelectedFilter(state, 'groups')), barParent:state.bar.parentElement,
            previousSibling:state.bar.previousElementSibling, nextSibling:state.bar.nextElementSibling,
            fallbackAt:Date.now() + 1250 };
          try { all.click(); }
          catch { finishGroupFilter(run); return groupVerificationFailure('switching-filter', 'active-groups-unconfirmed'); }
        }
      }
      if (state.key !== 'groups') {
        try {
          if (businessOverflow) {
            if (!openBusinessGroupOverflow(run, state)) { releaseGroupFilter(run); return groupFilterUnavailable('group-filter-unavailable', 'group-control-unavailable'); }
          } else clickOwnedGroupFilter(run, state, container);
        } catch { finishGroupFilter(run); return groupFilterUnavailable('group-filter-unavailable', 'group-control-unavailable'); }
      }
    }
    const container = listContainer();
    if (verifyCandidates && !run.side.isConnected) {
      const replacement = Date.now() < run.switchBy ? reattestGroupVerificationSidebar(run, container) : 'refused';
      if (replacement === 'waiting') return { supported:true, switchPending:true, filterPhase:'switching-filter' };
      if (replacement === 'refused') {
        cancelGroupFilter(token, false);
        return groupVerificationFailure('scope', 'list-scope-changed', 'group-filter-interrupted');
      }
    }
    if (run.replacementParent && !groupReplacementScopeCurrent(run.side, run.replacementParent, container)) {
      cancelGroupFilter(token, false);
      return groupVerificationFailure('scope', 'list-scope-changed', 'group-filter-interrupted');
    }
    const reselectingAll = run.reselect?.phase === 'all';
    // A responsive toolbar can omit selection attributes for both views
    // during its round trip. The owned Groups search still has to attest it.
    const state = groupFilterScope(container, run.side, null, Boolean(run.searchOnly || run.unknownStartBar), null, Boolean(run.reselect));
    const unknownReselection = reselectingAll && state?.key === 'unknown' && ownsGroupReselectionControls(state, run.reselect);
    if (run.searchOnly ? !sameGroupsSearch(state?.searchOnly, run.searchOnly) : state
        && (state.key !== 'groups' && !unknownReselection && state.key !== (run.reselect || run.unknownStartBar ? 'all' : run.priorKey)
          || run.reselect && state.bar !== run.reselect.bar && !rebindGroupReselectionBar(run, container, state)
          || run.unknownStartBar && state.bar && state.bar !== run.unknownStartBar)) {
      cancelGroupFilter(token, false);
      return groupFilterUnavailable('group-filter-interrupted');
    }
    if (run.reselect?.phase === 'all' && Date.now() < run.switchBy) return settleGroupVerificationReselection(run, container, state);
    let overflowReady = !run.overflow;
    if (run.overflow && Date.now() < run.switchBy) {
      try { overflowReady = advanceBusinessGroupOverflow(run); }
      catch { finishGroupFilter(run); return groupFilterUnavailable('group-filter-unverified'); }
    }
    if (overflowReady && state?.key === 'groups' && (!run.overflow || state.searchMode === 'groups')) {
      run.selectedAt ||= Date.now();
      const current = groupFilterRows(container);
      const loading = groupFilterLoading(container, run.side);
      if (verifyCandidates) {
        // Sidebar-wide busy indicators can block the run without proving the list is loading.
        const listLoading = loading && state.groups && state.bar && groupFilterLoading(container, run.side, { listOnly:true });
        const last = run.switchLoading;
        if (!listLoading) run.switchLoading = null;
        else if (last?.container === container && last.bar === state.bar && last.control === state.groups) last.samples += 1;
        else run.switchLoading = { container, bar:state.bar, control:state.groups, since:Date.now(), samples:1 };
      }
      const checkOpenPane = !verifyCandidates && run.priorKey === 'groups' && !loading;
      const openedQuorum = checkOpenPane ? verifiedCurrentOpenedGroupMessageQuorum() : null;
      if (current.count || loading) run.emptySince = 0;
      else if (!run.emptySince) run.emptySince = Date.now();
      const settled = !loading && (current.count || Date.now() - run.emptySince >= 850);
      const transition = hasLinkedGroupFilterPanel(state.groups, container, run.side)
        || (!(state.business && state.searchMode === 'all') && (run.priorKey === 'groups' || state.searchMode === 'groups'
          || !sameGroupFilterContent(run.before, current)));
      const render = verifyCandidates ? groupVerificationRender(container) : null;
      const stableRender = !verifyCandidates || groupVerificationRenderStable(run.lastRender, render);
      const sameContent = sameGroupFilterRows(run.last, current);
      run.stable = settled ? (sameContent && stableRender ? run.stable + 1 : 1) : 0;
      if (verifyCandidates) {
        const scope = state.bar || state.searchOnly?.editor;
        const groupsPaint = settled && current.count > 0 && state.searchMode === 'groups' && scope;
        run.searchPaints = groupsPaint ? (sameContent && run.searchPaintScope === scope ? run.searchPaints + 1 : 1) : 0;
        run.searchPaintScope = groupsPaint ? scope : null;
      }
      run.last = current;
      run.lastRender = render;
      if (run.stable >= 3) {
        if (checkOpenPane && openedGroupQuorum.sample && Date.now() - run.selectedAt < 500 && !openedQuorum)
          return { supported:true, switchPending:true };
        if (openedQuorum && !rowNodes(container).some(row => {
          const { groups, direct } = groupRowBinding(row, true);
          return !direct && groups.size === 1;
        })) {
          const proof = discoverVerifiedOpenedGroup(container, token, '', openedQuorum);
          releaseGroupFilter(run);
          return proof;
        }
        if (verifyCandidates) {
          const proved = run.replacementParent ? groupVerificationLinkedPanel(run, state, container)
            : groupVerificationListProof(run, container, state, current, render);
          if (proved) return startGroupIdentityVerification(run, container, state);
        }
        // All and Groups can contain the same rows, and some versions retain
        // the All search hint. The selected direct chip cannot identify a
        // name-only row without stronger proof of a Group-specific viewport.
        const bindingsOnly = !transition && !run.overflow && Date.now() - run.selectedAt >= 850 && rowNodes(container).some(row => {
          const { groups, direct } = groupRowBinding(row);
          return !direct && groups.size === 1 && !isNavigationRow(row, [...groups][0]);
        });
        if (!verifyCandidates && (transition || bindingsOnly)) {
          run.bindingsOnly = Boolean(run.searchOnly) || bindingsOnly;
          run.phase = 'scanning';
          return discoverAll(true, run);
        }
      }
      if (verifyCandidates && !loading && Date.now() < run.switchBy && Date.now() >= run.selectedAt + 420) {
        // The search challenge attests the current list independently. Waiting
        // for every row to retain its DOM identity can starve it on a live list.
        if (run.searchPaints >= 3) {
          const probing = startGroupVerificationSearchProbe(run, container, state.bar || state.searchOnly?.editor);
          if (probing) return probing;
        }
        if (run.stable >= 3 && ((run.priorKey === 'groups' && !run.reselect) || run.searchOnly)) {
          finishGroupFilter(run);
          return groupVerificationFailure('switching-filter', 'search-editor-unavailable');
        }
      }
    } else { run.stable = 0; run.last = null; run.selectedAt = 0; run.switchLoading = null; }
    if (Date.now() >= run.switchBy) {
      const loading = run.switchLoading;
      const code = loading?.samples >= 3 && Date.now() - loading.since >= 500 ? 'groups-list-still-loading' : 'render-not-attested';
      const failure = verifyCandidates ? groupVerificationFailure('switching-filter', code) : groupFilterUnavailable('group-filter-unverified');
      if (verifyCandidates && code === 'render-not-attested') {
        // Snapshot the last observed state before cancellation restores the previous filter.
        let observation;
        if (reselectingAll) observation = 'awaiting-all-view';
        else if (!state || state.key === 'unknown') observation = 'filter-selection-unknown';
        else if (state.key !== 'groups') observation = 'other-filter-selected';
        else if (run.stable < 3) observation = 'groups-render-unsettled';
        else if (state.searchMode !== 'groups') observation = 'groups-search-unconfirmed';
        else if (run.blockedProbe?.container === container && run.blockedProbe.scope === (state.bar || state.searchOnly?.editor))
          observation = run.blockedProbe.observation;
        else observation = 'groups-search-observed';
        failure.filterFailure.observation = observation;
      }
      cancelGroupFilter(token);
      return failure;
    }
    return { supported:true, switchPending:true, ...(verifyCandidates ? { filterPhase:'switching-filter' } : {}) };
  };
  const interruptAllScanForHistoryRetry = () => {
    const run = allScan;
    if (!run) return false;
    allScanGeneration += 1;
    allScan = null;
    lastAllScanAt = Date.now();
    try {
      run.container.scrollTop = run.initial;
      run.container.dispatchEvent(new Event('scroll', { bubbles:true }));
    } catch {}
    // Preserve the partial, idempotent list result before yielding to durable
    // history retry. This is a scheduling interruption, never a completed scan.
    postAllScan([...run.seen.values()], 'page-list-interrupted');
    return true;
  };
  const discoverAll = (includeOpenedGroup = false, filterRun = null) => {
    if (dedicatedDocumentHidden()) return hiddenGroupReply();
    if (inventoryOnly) {
      const { conversations } = discover();
      return { supported:true, conversations, scanned:false, scanning:false, coverage:'rendered-list-only' };
    }
    if (!backgroundCollectorRole) {
      // Foreground callers receive a read-only snapshot. They must never
      // scroll the user's chat list just to discover a virtualized window.
      const snapshot = discover();
      return { ...snapshot, scanned:false, scanning:false, coverage:'foreground-visible-only' };
    }
    if (groupFilterRun && groupFilterRun !== filterRun) return groupFilterUnavailable('group-filter-interrupted');
    const container = groupMonitorOnly && allScan ? allScan.container : listContainer();
    if (groupMonitorOnly && !allScan) {
      const paneSide = container?.id === 'pane-side' || container?.closest?.('#pane-side');
      unverifiedGroupNames = null;
      unverifiedGroupNamesTruncated = false;
      groupDiscovery = { scanId:nextCatalogScanId(), state:'scanning', coverage:'scan-started', verifiedGroupCount:0,
        hasUnidentifiedGroups:false, listReady:Boolean(container), observedRows:0, unidentifiedGroupRows:0,
        listRoot:container ? (paneSide ? 'pane-side' : 'semantic') : 'none', zeroReason:'', openedPane:'not-checked',
        adapter:groupAdapterProfile(filterRun?.searchOnly ? 'web-dom-group-search' : filterRun ? 'web-dom-controls'
          : container ? 'web-dom-visible-list' : 'web-dom-opened-group') };
    }
    const includeNamePreview = includeOpenedGroup && !filterRun?.bindingsOnly;
    if (groupMonitorOnly && includeNamePreview && !unverifiedGroupNames) unverifiedGroupNames = new Set();
    const groupWindow = groupMonitorOnly ? readRows(container, groupDiscovery) : [];
    if (groupMonitorOnly && includeOpenedGroup && groupDiscovery.openedPane === 'not-checked') {
      const { openedPane, row } = openedGroupForDiscovery();
      groupDiscovery.openedPane = openedPane;
      if (row && !filterRun?.bindingsOnly) groupWindow.push(row);
      if (openedPane === 'missing-binding' && includeNamePreview) {
        const { header } = currentGroupPaneProof();
        if (header && conversationTypeFromNode(header).source === 'dom-group') observeGroupTitle(header);
      }
    }
    if (groupMonitorOnly && !allScan) {
      if (!container || groupMonitorState.visit) {
        const rows = new Map();
        mergeRows(rows, groupWindow);
        const coverage = groupMonitorState.visit ? 'monitor-visit-in-progress'
          : rows.size ? 'opened-group-only' : 'rendered-list-only';
        const confirmed = [...rows.values()];
        finishGroupDiscovery(confirmed, coverage);
        return discoveryReply(confirmed, false, false, coverage);
      }
    }
    if (!container) return discoveryReply(readRows(), false, false, 'rendered-list-only');
    if (readHistoryScan) return { supported:true, ...discoveryRows(readRows()), scanned:true, scanning:true, coverage:'read-history-in-progress' };
    const maxConversations = maxConversationCount();
    const current = new Map();
    if (allScan) {
      // A second status/manual read must observe the scan owner's accumulated
      // window, not a new empty map. It remains read-only and never replaces,
      // cancels or advances the active scan.
      if (groupMonitorOnly) {
        mergeRows(allScan.seen, groupWindow, allScan.maxConversations);
        groupDiscovery.verifiedGroupCount = allScan.seen.size;
        groupDiscovery.coverage = 'scan-in-progress';
      }
      const values = [...allScan.seen.values()];
      return discoveryReply(values, true, true, 'scan-in-progress');
    }
    const generation = ++allScanGeneration;
    const initial = Number(container.scrollTop || 0);
    const run = { generation, container, initial, groupFilter:filterRun, seen: current, rounds: 0, stable: 0, previous: current.size, maxConversations, maxRounds: 0, startedAt: Date.now(), lastProgressAt:Date.now(), lastProgressSignature:'', lastScrollTop:initial, lastMax:0, bottomStable:0, lastBottomSignature:'' };
    if (groupMonitorOnly) {
      mergeRows(current, groupWindow, maxConversations);
      groupDiscovery.verifiedGroupCount = current.size;
      for (const row of groupWindow.filter(isDiscoverableGroup)) if (row.__node)
        groupMonitorState.positions.set(row.conversationKey, initial);
    }
    allScan = run;
    // Always discover from the physical top. Starting from the user's current
    // scroll position permanently omitted every conversation above it.
    container.scrollTop = 0;
    try { container.dispatchEvent(new Event('scroll', { bubbles:true })); } catch {}
    const filterCurrent = () => {
      if (!filterRun) return true;
      if (groupFilterRun !== filterRun || window.__zhikeWsCaptureSession !== captureSessionId || listContainer() !== container) return false;
      const state = groupFilterScope(container, filterRun.side, null, Boolean(filterRun.searchOnly));
      if (filterRun.searchOnly) return sameGroupsSearch(state?.searchOnly, filterRun.searchOnly);
      return state?.key === 'groups' && (filterRun.bindingsOnly || !state.business || state.searchMode !== 'all'
        || hasLinkedGroupFilterPanel(state.groups, container, filterRun.side));
    };
    const finish = (coverageOverride = '') => {
      if (allScan !== run || run.generation !== allScanGeneration) return;
      if (!filterCurrent()) { cancelGroupFilter(filterRun.token); return; }
      container.scrollTop = run.initial;
      scheduleCollectorPaint(() => {
        if (allScan !== run || run.generation !== allScanGeneration) return;
        if (!filterCurrent()) { cancelGroupFilter(filterRun.token); return; }
        allScan = null; lastAllScanAt = Date.now();
        const rows = [...run.seen.values()];
        if (groupMonitorOnly) finishGroupDiscovery(rows, coverageOverride || 'page-list-scanned', filterRun?.token);
        else postAllScan(rows, coverageOverride || (run.seen.size ? 'page-list-scanned' : 'none'));
        if (filterRun) finishGroupFilter(filterRun);
      });
    };
    const step = () => {
      if (allScan !== run || run.generation !== allScanGeneration) return;
      if (!filterCurrent()) { cancelGroupFilter(filterRun.token); return; }
      if (groupMonitorOnly && !discoveryNodeVisible(container)) {
        finish('page-list-interrupted');
        return;
      }
      if (filterRun && groupFilterLoading(container, filterRun.side)) {
        run.loadingSince ||= Date.now();
        if (Date.now() - run.loadingSince >= 7000) finish('page-list-interrupted');
        else scheduleCollectorPaint(step);
        return;
      }
      run.loadingSince = 0;
      const windowRows = groupMonitorOnly ? readRows(container, groupDiscovery) : readRows();
      mergeRows(run.seen, windowRows, run.maxConversations);
      if (groupMonitorOnly) {
        groupDiscovery.verifiedGroupCount = run.seen.size;
        groupDiscovery.coverage = 'scan-in-progress';
        for (const row of windowRows.filter(isDiscoverableGroup)) groupMonitorState.positions.set(row.conversationKey, Number(container.scrollTop || 0));
      }
      const before = Number(container.scrollTop || 0);
      const max = Math.max(0, Number(container.scrollHeight || 0) - Number(container.clientHeight || 0));
      const viewportStep = Number(container.clientHeight || 420) * 0.85;
      // A short dedicated viewport must overlap the next virtual window.
      const stepSize = Math.max(groupMonitorOnly ? 1 : 420, viewportStep);
      const next = Math.min(max, before + stepSize);
      run.rounds += 1;
      run.lastScrollTop = before;
      run.lastMax = max;
      const progressSignature = `${run.seen.size}|${Math.round(before)}|${Math.round(max)}`;
      if (progressSignature !== run.lastProgressSignature) {
        run.lastProgressSignature = progressSignature;
        run.lastProgressAt = Date.now();
      }
      const estimatedRounds = Math.max(240, Math.ceil(max / Math.max(stepSize, 1)) + 8);
      run.maxRounds = Math.min(5000, Math.max(run.maxRounds || 0, estimatedRounds));
      // A freshly mounted page can report zero scroll extent for a couple of
      // frames. Give layout/virtualization time to measure before concluding
      // that the list has no more pages.
      if (max <= 1 && run.rounds < 3) { scheduleCollectorPaint(step); return; }
      // The bottom window has only been scanned once it is already rendered at
      // the physical bottom. Finishing merely because next === max skips the
      // final virtualized viewport.
      const atBottom = max <= 1 || before >= max - 1;
      if (atBottom) {
        // A virtualized chat list can keep the old scroll extent for several
        // frames after the final scroll event.  Do not finish the discovery
        // pass on the first bottom sample or the last mounted window is lost.
        // The bounded dwell also lets newly mounted rows update the seen map.
        const visibleCount = groupMonitorOnly ? windowRows.length : readRows().length;
        const signature = `${run.seen.size}|${Math.round(max)}|${Math.round(before)}|${visibleCount}`;
        run.bottomStable = run.lastBottomSignature === signature ? run.bottomStable + 1 : 1;
        run.lastBottomSignature = signature;
        if (run.bottomStable < 4) {
          try { container.scrollTop = max; container.dispatchEvent(new Event('scroll', { bubbles:true })); } catch {}
          scheduleCollectorPaint(step);
          return;
        }
      } else {
        run.bottomStable = 0;
        run.lastBottomSignature = '';
      }
      // Hitting the configured cap at the physical bottom is still a complete
      // scan (for example, exactly 50,000 chats); only report truncation when
      // there is demonstrably more scroll extent left to inspect.
      const reachedLimit = run.seen.size >= run.maxConversations && !atBottom;
      const deadlineReached = Date.now() - run.startedAt > LIST_SCAN_DEADLINE_MS;
      const stalled = Date.now() - Number(run.lastProgressAt || run.startedAt) >= LIST_SCAN_STALL_MS;
      const safetyYield = run.rounds >= run.maxRounds;
      if (reachedLimit || atBottom || safetyYield || deadlineReached || stalled) {
        finish(reachedLimit ? 'page-list-limit' : deadlineReached || safetyYield || stalled ? 'page-list-interrupted' : '');
        return;
      }
      container.scrollTop = next;
      container.dispatchEvent(new Event('scroll', { bubbles:true }));
      // Two frames let the virtualized list unmount/mount its next window.
      scheduleCollectorPaint(step);
    };
    scheduleCollectorPaint(step);
    return discoveryReply([...current.values()], true, true, 'scan-started');
  };
   const waitForMessagePane = () => {
     const selectors = [
       '#main [data-testid="conversation-panel-messages"]',
       '#main [data-testid="conversation-panel-body"]',
       '#main [data-scroll-capture]',
       '#main .copyable-area',
       '#main [aria-label*="Messages" i]',
       '#main [aria-label*="消息"]',
       '#main [role="application"]'
     ];
     const candidates = [], seen = new Set();
     const add = node => { if (node && !seen.has(node)) { seen.add(node); candidates.push(node); } };
     for (const selector of selectors) { try { for (const node of document.querySelectorAll(selector)) add(node); } catch {} }
     // Current WhatsApp builds frequently remove the historical data-testid
     // attributes.  Derive the scroll viewport from a rendered message's
     // ancestors so full-history collection survives those markup changes.
     let sample = null;
     try { sample = document.querySelector('#main [data-pre-plain-text], #main .message-in, #main .message-out, #main span.selectable-text'); } catch {}
     for (let node = sample?.parentElement, depth = 0; node && depth < 16; node = node.parentElement, depth += 1) {
       add(node);
       if (node.id === 'main') break;
     }
     const scrollable = candidates.filter(node => Number(node.scrollHeight || 0) > Number(node.clientHeight || 0) + 4);
     scrollable.sort((left, right) => Number(right.scrollHeight || 0) - Number(left.scrollHeight || 0));
     const populated = candidates.find(node => {
       try { return Boolean(node.querySelector?.('[data-pre-plain-text], .message-in, .message-out, [data-testid="msg-container"], span.selectable-text')); }
       catch { return false; }
     });
     return scrollable[0] || populated || candidates[0] || null;
   };
   const currentConversationIdentity = () => {
     // WhatsApp has shipped the conversation title under several non-semantic
     // containers.  The old selector only matched a literal <header>, which
     // made the collector time out even after a successful row click.  Keep
     // the scope under #main and prefer explicit conversation-info markers so
     // a sidebar title can never be mistaken for the active chat.
     const header = document.querySelector('[data-testid="conversation-header"], [data-testid*="conversation-header" i], [data-testid*="conversation-info-header" i], [data-testid*="chat-header" i], #main header, #main [role="heading"]');
     if (!header) return { key:'', title:'', values:[] };
     const primaryTitles = primaryConversationTitles(header);
     const values = [
       header.getAttribute?.('data-id'), header.getAttribute?.('data-chat-id'), header.getAttribute?.('aria-label'),
       header.querySelector?.('[data-id]')?.getAttribute?.('data-id'), header.querySelector?.('[data-chat-id]')?.getAttribute?.('data-chat-id'),
       ...primaryTitles, header.querySelector?.('[title]')?.getAttribute?.('title'), text(header),
     ].map(clean).filter(Boolean);
     return { key:values[0] || '', title:values.at(-1) || '', values };
   };
    const currentConversationType = row => {
      const rowType = clean(row?.conversationType || 'unknown').toLocaleLowerCase();
      const header = document.querySelector('[data-testid="conversation-header"], [data-testid*="conversation-header" i], [data-testid*="conversation-info-header" i], [data-testid*="chat-header" i], #main header, #main [role="heading"]');
      const identity = currentConversationIdentity();
      const headerEvidence = header ? conversationTypeFromNode(header, identity.key, identity.title) : { conversationType:'unknown', isGroup:false, source:'none' };
      if (rowType === 'group' || headerEvidence.conversationType === 'group') return { conversationType:'group', isGroup:true, vipGroup:false, source:rowType === 'group' ? clean(row?.conversationTypeSource || 'row') : headerEvidence.source };
      if (rowType === 'direct' && headerEvidence.conversationType !== 'group') return { conversationType:'direct', isGroup:false, source:clean(row?.conversationTypeSource || 'row-direct') };
      if (rowType === 'unknown' && headerEvidence.conversationType === 'direct') return headerEvidence;
      return { conversationType:'unknown', isGroup:false, source:'unresolved' };
    };
   const currentConversationKey = fallback => currentConversationIdentity().key || clean(fallback || 'visible');
   const comparableIdentity = value => clean(value).toLocaleLowerCase().replace(/^\+/, '').replace(/[^\p{L}\p{N}]+/gu, '');
   const machineIdentity = value => {
     const raw = clean(value).toLocaleLowerCase();
     const digits = raw.replace(/\D+/g, '');
     return raw.includes('@') || /^(?:true|false)_/i.test(raw) || digits.length >= 7 && /^[+\d\s().-]+$/.test(raw);
   };
   const matchesCurrentConversation = row => {
     const expected = [row?.conversationKey, row?.externalId, ...(Array.isArray(row?.__identityTitles) ? row.__identityTitles : []), row?.displayName, row?.title].map(value => ({ raw:clean(value), comparable:comparableIdentity(value) })).filter(item => item.comparable);
     const observed = currentConversationIdentity().values.map(value => ({ raw:clean(value), comparable:comparableIdentity(value) })).filter(item => item.comparable);
     return expected.some(left => observed.some(right => left.comparable === right.comparable || (
       machineIdentity(left.raw) && machineIdentity(right.raw) && left.comparable.length >= 7 && right.comparable.length >= 7
       && (right.comparable.endsWith(left.comparable) || left.comparable.endsWith(right.comparable))
     )));
   };
   const waitForConversationIdentity = (row, onReady, onFailure, startedAt = Date.now()) => {
     if (!readHistoryScan) return;
     if (matchesCurrentConversation(row)) { onReady(); return; }
     if (Date.now() - startedAt >= 8000) { onFailure(); return; }
     scheduleCollectorTask(() => waitForConversationIdentity(row, onReady, onFailure, startedAt), 160);
   };
   const timestampTextFromPreamble = preamble => {
     const raw = String(preamble ?? '');
     const bracket = raw.match(/\[([^\]]+)\]/);
     return String(bracket?.[1] ?? raw).trim().slice(0, 500);
   };
   const parseMessageTimestamp = preamble => {
     const ascii = String(preamble ?? '').replace(/[０-９]/g, value => String(value.charCodeAt(0) - 0xFEE0));
     const source = timestampTextFromPreamble(ascii).replace(/：/g, ':').trim();
     const time = source.match(/(?:(上午|下午|晚上|中午|凌晨|am|pm)\s*)?(\d{1,2})\s*:\s*(\d{2})(?::\d{2})?\s*(上午|下午|晚上|中午|凌晨|am|pm)?/i);
     if (!time) return '';
     let hour = Number(time[2]);
     const minute = Number(time[3]);
     const meridiem = String(time[1] || time[4] || '').toLowerCase();
     if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) return '';
     if ((meridiem === 'pm' || meridiem === '下午' || meridiem === '晚上' || meridiem === '中午') && hour < 12) hour += 12;
     if ((meridiem === 'am' || meridiem === '上午' || meridiem === '凌晨') && hour === 12) hour = 0;
     let year = 0, month = 0, day = 0;
     let date = source.match(/(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/);
     if (date) [year, month, day] = [Number(date[1]), Number(date[2]), Number(date[3])];
     if (!date) {
       date = source.match(/(?:^|\D)(\d{4})[\/.\-](\d{1,2})[\/.\-](\d{1,2})(?:\D|$)/);
       if (date) [year, month, day] = [Number(date[1]), Number(date[2]), Number(date[3])];
     }
     if (!date) {
       date = source.match(/(?:^|\D)(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})(?:\D|$)/);
       if (date) {
         const first = Number(date[1]), second = Number(date[2]);
         year = Number(date[3]); if (year < 100) year += 2000;
         const locale = clean(globalThis.navigator?.language || '').toLowerCase();
         const monthFirst = second > 12 || (first <= 12 && second <= 12 && /^en-us\b/.test(locale));
         [month, day] = monthFirst ? [first, second] : [second, first];
       }
     }
     if (!year || !month || !day) return '';
     const result = new Date(year, month - 1, day, hour, minute, 0, 0);
     if (!Number.isFinite(result.getTime()) || result.getFullYear() !== year || result.getMonth() !== month - 1 || result.getDate() !== day || result.getHours() !== hour || result.getMinutes() !== minute) return '';
     return result.toISOString();
   };
   const resolveMessageSender = direction => direction === 'outgoing'
     ? { senderId:`self:${accountId}`, senderName:'我', senderPhone:'', senderIdentitySource:'account-self', senderIdentityTrusted:true }
     : { senderId:'', senderName:'', senderPhone:'', senderIdentitySource:'direct-peer', senderIdentityTrusted:false };
   const captureHistory = (row, captureRound = 0) => {
     const conversationKey = clean(row?.conversationKey || row?.externalId || '');
     const conversationType = clean(row?.conversationType || 'unknown').toLocaleLowerCase();
     const messages = [], unresolvedDirectionKeys = new Set(), seen = new Set(), root = waitForMessagePane() || document;
      let unresolvedDiagnosticNode = null;
     let nodes = [];
     for (const selector of ['[data-testid="msg-container"]', '.message-in', '.message-out', '[data-pre-plain-text]', '[data-id*="message"]']) { try { nodes.push(...root.querySelectorAll(selector)); } catch {} }
     if (!nodes.length && root === document) { try { nodes = [...document.querySelectorAll('#main [data-testid="msg-container"], #main .message-in, #main .message-out, #main [data-pre-plain-text]')]; } catch {} }
     nodes.forEach((node, domIndex) => {
       const evidence = resolveMessageDirection(node);
       const wrapper = evidence.wrapper || node;
       if (seen.has(wrapper)) return;
       seen.add(wrapper);
       const body = messageBodyText(wrapper);
       if (!body.trim() || /scan to log in|扫码登录/i.test(clean(body))) return;
       const rawPreamble = String(node.getAttribute?.('data-pre-plain-text') || wrapper.querySelector?.('[data-pre-plain-text]')?.getAttribute?.('data-pre-plain-text') || '');
       const preamble = clean(rawPreamble);
       const direction = evidence.direction;
       if (!direction) {
         unresolvedDirectionKeys.add(compactId(`${conversationKey}|${preamble}|${body}`));
          unresolvedDiagnosticNode = unresolvedDiagnosticNode || node;
         return;
       }
       const explicitExternalMessageId = clean(evidence.externalMessageId) || messageExternalId(node, wrapper);
       const sender = resolveMessageSender(direction);
       const syntheticId = `wa-${compactId(`${conversationKey}|${sender.senderId || sender.senderPhone || sender.senderName}|${preamble}|${direction}|${body}`)}`;
       const externalMessageId = explicitExternalMessageId || syntheticId;
       const legacyExternalMessageId = legacyMessageExternalId(node, conversationKey, rawPreamble, externalMessageId);
       const sentAt = parseMessageTimestamp(rawPreamble);
       messages.push({ conversationKey, externalMessageId, legacyExternalMessageId, directionSource:evidence.source, conversationType, isGroup:false, vipGroup:false, ...sender, body, direction, sentAt, timestampText:timestampTextFromPreamble(rawPreamble), timestampSource:sentAt ? 'whatsapp-preamble' : 'unparsed', cursor:externalMessageId, preamble, captureRound, domIndex });
     });
      if (unresolvedDiagnosticNode) postDirectionDiagnostic(unresolvedDiagnosticNode);
     return { root, messages, unresolvedDirectionKeys };
   };
   const orderedHistoryMessages = run => [...run.currentMessages.values()].sort((left, right) => {
     const time = clean(left.sentAt).localeCompare(clean(right.sentAt));
     if (left.sentAt && right.sentAt && time) return time;
     return Number(right.captureRound || 0) - Number(left.captureRound || 0) || Number(left.domIndex || 0) - Number(right.domIndex || 0) || clean(left.externalMessageId).localeCompare(clean(right.externalMessageId));
   }).map((item, index) => ({ ...item, order:index + 1 }));
   const postHistoryPackets = (row, sourceItems, complete, coverage, metadata = {}) => {
     if (!window.chrome?.webview) return;
     const items = sourceItems.map(item => ({
       conversationKey:clean(item.conversationKey).slice(0, 200), externalMessageId:clean(item.externalMessageId).slice(0, 200),
       legacyExternalMessageId:clean(item.legacyExternalMessageId).slice(0, 200), directionSource:clean(item.directionSource).slice(0, 40),
       body:String(item.body ?? ''), direction:clean(item.direction).slice(0, 20), sentAt:clean(item.sentAt).slice(0, 80),
        conversationType:clean(item.conversationType || row.conversationType || 'unknown').slice(0, 20),
        isGroup:false, vipGroup:false,
       senderId:clean(item.senderId).slice(0, 200), senderName:clean(item.senderName).slice(0, 200),
       senderPhone:clean(item.senderPhone).slice(0, 40), senderIdentitySource:clean(item.senderIdentitySource).slice(0, 40),
       senderIdentityTrusted:item.senderIdentityTrusted === true,
       timestampText:String(item.timestampText ?? '').slice(0, 500), timestampSource:clean(item.timestampSource).slice(0, 40),
       cursor:clean(item.cursor).slice(0, 240), order:Number(item.order || 0),
     }));
     const capturedAt = new Date().toISOString();
     const scanId = readHistoryScan?.id || `ws-history-${Date.now()}`;
     const chunks = [];
     let current = [];
     for (const item of items) {
       const candidate = [...current, item];
       const probe = JSON.stringify(candidate);
       if (current.length && (current.length >= 250 || encodedJsonSize(probe) > 600000)) { chunks.push(current); current = [item]; }
       else current = candidate;
     }
     if (current.length || !chunks.length) chunks.push(current);
     chunks.forEach((messages, chunkIndex) => {
       const isFinal = complete && chunkIndex === chunks.length - 1;
       const checkpoint = {
         index:row.index, conversationKey:row.conversationKey, externalId:row.externalId,
         displayName:clean(row.displayName).slice(0, 120), title:clean(row.title || row.displayName).slice(0, 120),
         previewText:clean(row.previewText || row.lastMessagePreview || row.preview).slice(0, 180), lastMessageAt:clean(row.lastMessageAt).slice(0, 80),
         unreadCount:Number(row.unreadCount || 0), cursor:clean(row.cursor).slice(0, 240), lastMessageFingerprint:checkpointFingerprint(row),
          conversationType:clean(row.conversationType || 'unknown').slice(0, 20), isGroup:row.conversationType === 'group',
         vipGroup:false,
         directionVersion:4,
         previewOnly:!isFinal, visibleOnly:!isFinal, historyLoaded: isFinal, historyMessageCount:Math.max(items.length, Number(metadata.historyMessageCount || 0)),
         oversizedMessageCount:Math.max(0, Number(metadata.oversizedMessageCount || 0)), maxCapturedBodyLength:Math.max(0, Number(metadata.maxCapturedBodyLength || 0)),
         directionUnresolvedCount:Math.max(0, Number(metadata.directionUnresolvedCount || 0)),
          coverage:clean(row.conversationType === 'group' ? 'excluded-group' : isFinal ? coverage : complete ? 'read-history-chunk' : coverage).slice(0, 40),
          collectionStatus:row.conversationType === 'group' ? 'skipped-group' : isFinal ? 'completed' : complete ? 'collecting' : 'retryable',
       };
       const packet = { type:'zhike.ws.capture', accountId, capturedAt, collectorRole:backgroundCollectorRole ? 'background' : 'foreground', scanned:true, coverage:checkpoint.coverage, scanId, historyPacket:true, historyFinal:isFinal, chunkIndex, chunkCount:chunks.length, conversations:[checkpoint], messages };
       window.chrome.webview.postMessage(JSON.stringify(packet));
     });
   };
    let readHistoryScan = null;
    let incrementalHistoryTimer = null;
    let highPriorityHistoryRetryPending = false;
   const HISTORY_ATTEMPT_DEADLINE_MS = 4 * 60 * 1000;
   const HISTORY_TOP_QUIET_MS = 4000;
   const isHistoryTopBusy = pane => {
     if (!pane) return false;
     if (clean(pane.getAttribute?.('aria-busy')).toLocaleLowerCase() === 'true') return true;
     // Only accept an explicit history-loading indicator near the top of this
     // message pane. Media/audio progress controls inside a message bubble must
     // never hold the whole conversation open indefinitely.
     let indicators = [];
     try {
       indicators = [...pane.querySelectorAll?.('[data-testid*="history" i][role="progressbar"], [data-testid*="history" i][aria-busy="true"], [data-testid*="loading-messages" i][role="progressbar"]') || []];
     } catch {}
     let paneRect = null;
     try { paneRect = pane.getBoundingClientRect?.() || null; } catch {}
     for (const indicator of indicators) {
       try {
         if (indicator.closest?.('[data-testid="msg-container"], .message-in, .message-out, [data-pre-plain-text]')) continue;
         if (!paneRect) return true;
         const rect = indicator.getBoundingClientRect?.();
         const topLimit = paneRect.top + Math.min(160, Math.max(72, Number(paneRect.height || 0) * 0.18));
         if (rect && rect.bottom >= paneRect.top && rect.top <= topLimit) return true;
       } catch {}
     }
     return false;
   };
   const collectAllRead = () => {
     if (!automaticHistoryEnabled) return { supported:false, started:false, code:'WS_UNOPENED_HISTORY_UNSUPPORTED' };
     if (groupMonitorOnly) return { supported:false, reason:'ordinary-account-only' };
     if (!backgroundCollectorRole)
       return { supported:false, started:false, deferred:true, error:'前台 WS 仅允许实时采集，完整历史由后台采集视图处理。' };
     if (readHistoryScan) return { supported:true, started:true, scanning:true, scanId:readHistoryScan.id, skippedUnread:readHistoryScan.skipped.map(item => ({ conversationKey:item.conversationKey, displayName:item.displayName, unreadCount:item.unreadCount, status:'skipped_unread' })) };
     const container = listContainer();
     if (!container) return { supported:false, error:'当前 WS 页面未找到会话列表。' };
     if (allScan) {
       allScanGeneration += 1;
       allScan = null;
     }
     if (allScanTimer) { cancelCollectorTask(allScanTimer); allScanTimer = null; }
     const initialIdentity = currentConversationIdentity();
     const run = { id:`ws-read-${Date.now()}-${compactId(`${accountId}|${Date.now()}`)}`, container, initial:Number(container.scrollTop || 0), initialIdentity, seen:new Map(), pending:[], attempted:new Set(), processed:new Set(), skipped:[], retryable:[], excludedGroups:new Set(), unresolvedTypes:new Set(), current:null, currentMessages:new Map(), currentDirectionUnresolved:new Set(), captureRound:0, rounds:0, bottomStable:0, lastBottomSignature:'', startedAt:Date.now() };
     readHistoryScan = run;
     postCollectorEvent('collection-run-start', { event:'collection-run-start', coverage:'read-history-start', reason:'', discovered:0, processed:0, attempted:0, retryable:0, skippedUnreadCount:0 });
     const skippedByKey = new Set();
     const addWindowRows = () => {
       const windowRows = readRows();
       let readCount = 0, skipCount = 0, domNodeKnownCount = 0;
       for (const row of windowRows) {
         if (row.__node) domNodeKnownCount += 1;
         const key = row.conversationKey || `${row.displayName}|${row.lastMessagePreview}`;
         if (!key) continue;
          if (row.conversationType === 'group') {
            run.excludedGroups.add(key);
            run.seen.set(key, { ...row, historyLoaded:false, previewOnly:true, visibleOnly:true, coverage:'excluded-group', status:'skipped-group' });
            continue;
          }
          if (!collectibleConversationType(row.conversationType)) {
            run.unresolvedTypes.add(key);
            run.seen.set(key, { ...row, historyLoaded:false, previewOnly:true, visibleOnly:true, coverage:'conversation-type-unresolved', status:'retryable' });
            continue;
          }
         const signal = unreadState(row);
         if (signal.unread || signal.uncertainUnread) {
           skipCount += 1;
           if (!skippedByKey.has(key)) { skippedByKey.add(key); run.skipped.push({ ...row, status:'skipped_unread' }); }
           run.seen.set(key, { ...row, status:'skipped_unread' });
           continue;
         }
         readCount += 1;
         if (!run.seen.has(key)) run.seen.set(key, row);
         if (checkpointMatches(row)) {
           const acknowledged = checkpointState.completed?.[checkpointKey(row)];
           run.processed.add(key);
           run.seen.set(key, { ...row, historyLoaded:true, historyMessageCount:Math.max(0, Number(acknowledged?.historyMessageCount || 0)), previewOnly:false, visibleOnly:false, coverage:'read-history-checkpoint', status:'completed' });
           continue;
         }
         if (!run.attempted.has(key) && !run.processed.has(key) && !run.pending.some(item => item.conversationKey === key)) run.pending.push(row);
       }
       const diagnosticSignature = `${windowRows.length}|${readCount}|${skipCount}|${run.pending.length}|${domNodeKnownCount}|${run.seen.size}|${run.processed.size}|${run.attempted.size}`;
       if (run.lastWindowDiagnostic !== diagnosticSignature) {
         run.lastWindowDiagnostic = diagnosticSignature;
          postCollectorEvent('collection-window', { event:'collection-window', coverage:'read-history-window', reason:'', rowCount:windowRows.length, readCount, skipCount, pendingCount:run.pending.length, domNodeKnownCount, discovered:run.seen.size, processed:run.processed.size, attempted:run.attempted.size, retryable:run.retryable.length, skippedUnreadCount:run.skipped.length, excludedGroupCount:run.excludedGroups.size, conversationTypeUnresolvedCount:run.unresolvedTypes.size });
       }
     };
     const finishRun = (complete = true, reason = '') => {
       if (readHistoryScan !== run) return;
       readHistoryScan = null;
       try { run.container.scrollTop = run.initial; run.container.dispatchEvent(new Event('scroll', { bubbles:true })); } catch {}
       scheduleCollectorPaint(() => {
         const restore = readRows().find(row => run.initialIdentity.values.some(value => comparableIdentity(value) === comparableIdentity(row.conversationKey) || comparableIdentity(value) === comparableIdentity(row.displayName)) && !unreadState(row).unread);
         try { restore?.__node?.click?.(); } catch {}
       });
       postAllScan([...run.seen.values()], complete ? 'read-history-list' : 'read-history-interrupted', []);
       const needsRetry = !complete || run.retryable.length > 0;
        highPriorityHistoryRetryPending = needsRetry;
       const finishReason = reason || (needsRetry ? 'retryable-pending' : 'completed');
        const eventDetail = { scanId:run.id, coverage:complete ? 'read-history-complete' : 'read-history-interrupted', reason:finishReason, processed:run.processed.size, discovered:run.seen.size, attempted:run.attempted.size, retryable:run.retryable.length, skippedUnreadCount:run.skipped.length, excludedGroupCount:run.excludedGroups.size, conversationTypeUnresolvedCount:run.unresolvedTypes.size, skippedUnread:run.skipped.map(item => ({ conversationKey:item.conversationKey, displayName:item.displayName, unreadCount:item.unreadCount, status:'skipped_unread' })) };
       postCollectorEvent('collection-run-finish', { event:'collection-run-finish', ...eventDetail });
       if (needsRetry) postCollectorEvent('collection-retry-scheduled', { event:'collection-retry-scheduled', ...eventDetail });
       else postCollectorEvent('collection-complete', { event:'collection-complete', ...eventDetail });
       // Re-evaluate the restored top window after the pass. A message sent on
       // the phone while a lower list window was being scanned then produces a
       // fresh fingerprint and starts an incremental pass. Failed identities
       // and interrupted passes resume from durable checkpoints.
       scheduleCollectorTask(() => emit(false), 500);
        if (needsRetry) scheduleIncrementalReadHistory(3500, true);
     };
     const finishCurrent = (row, complete, coverage) => {
        if (!collectibleConversationType(row.conversationType)) {
          const key = row.conversationKey;
          const isGroup = row.conversationType === 'group';
          const blockedCoverage = isGroup ? 'excluded-group' : 'conversation-type-unresolved';
          postHistoryPackets(row, [], false, blockedCoverage, { historyMessageCount:0, directionUnresolvedCount:0 });
          run.seen.set(key, { ...row, historyLoaded:false, previewOnly:true, visibleOnly:true, coverage:blockedCoverage, status:isGroup ? 'skipped-group' : 'retryable' });
          if (isGroup) run.excludedGroups.add(key); else run.unresolvedTypes.add(key);
          run.current = null; run.currentMessages = new Map(); run.currentDirectionUnresolved = new Set(); run.captureRound = 0;
          scheduleCollectorTask(processNext, 0);
          return;
        }
       const items = orderedHistoryMessages(run);
       const oversizedItems = items.filter(item => String(item.body ?? '').length > HISTORY_BODY_LIMIT);
       const directionUnresolvedCount = run.currentDirectionUnresolved.size;
       const packetComplete = complete && oversizedItems.length === 0 && directionUnresolvedCount === 0;
       const packetCoverage = oversizedItems.length ? 'read-history-body-too-large' : directionUnresolvedCount ? 'read-history-direction-unresolved' : coverage;
       const transportItems = oversizedItems.length ? items.filter(item => String(item.body ?? '').length <= HISTORY_BODY_LIMIT) : items;
       postHistoryPackets(row, transportItems, packetComplete, packetCoverage, { historyMessageCount:items.length + directionUnresolvedCount, oversizedMessageCount:oversizedItems.length, maxCapturedBodyLength:items.reduce((max, item) => Math.max(max, String(item.body ?? '').length), 0), directionUnresolvedCount });
       const key = row.conversationKey;
       const observed = run.seen.get(key) || row;
       run.seen.set(key, { ...observed, historyLoaded:packetComplete, historyMessageCount:items.length, previewOnly:!packetComplete, visibleOnly:!packetComplete, coverage:packetCoverage, status:packetComplete ? 'completed' : 'retryable' });
       if (packetComplete) run.processed.add(key); else run.retryable.push({ conversationKey:key, coverage:packetCoverage, historyMessageCount:items.length + directionUnresolvedCount, oversizedMessageCount:oversizedItems.length, directionUnresolvedCount, status:'retryable' });
       run.current = null; run.currentMessages = new Map(); run.currentDirectionUnresolved = new Set(); run.captureRound = 0;
       scheduleCollectorTask(processNext, packetComplete ? 100 : 300);
     };
     const collectMessageFrames = (row, pane, state = { startedAt:Date.now(), topReachedAt:0, lastHistoryGrowthAt:Date.now(), lastHistorySignature:'' }) => {
       if (readHistoryScan !== run || run.current?.conversationKey !== row.conversationKey) return;
       if (!matchesCurrentConversation(row)) { finishCurrent(row, false, 'read-history-identity-lost'); return; }
       const captured = captureHistory(row, run.captureRound++);
       for (const key of captured.unresolvedDirectionKeys || []) run.currentDirectionUnresolved.add(key);
       for (const item of captured.messages) {
         const key = item.externalMessageId || `${item.conversationKey}\u001f${item.preamble}\u001f${item.direction}\u001f${item.body}`;
         if (key && !run.currentMessages.has(key)) run.currentMessages.set(key, item);
       }
       pane = pane || captured.root;
       const paneKnown = Boolean(pane && pane !== document && typeof pane.scrollTop === 'number');
       if (!paneKnown) { finishCurrent(row, false, 'read-history-pane-unresolved'); return; }
       const count = run.currentMessages.size;
       const height = Number(pane.scrollHeight || 0);
       const before = Number(pane.scrollTop || 0);
       const noScrollableHistory = height <= Number(pane.clientHeight || 0) + 4;
       const atTop = before <= 1 || noScrollableHistory;
       const now = Date.now();
       const historySignature = `${count}|${height}`;
       const historyGrew = !state.lastHistorySignature || historySignature !== state.lastHistorySignature;
       const topReachedAt = atTop ? (Number(state.topReachedAt || 0) || now) : 0;
       let lastHistoryGrowthAt = historyGrew ? now : Number(state.lastHistoryGrowthAt || state.startedAt || now);
       const historyTopBusy = atTop && isHistoryTopBusy(pane);
       // Clearing an explicit loader starts a fresh quiet window; otherwise a
       // loader that disappeared between polls could make us finalize early.
       if (historyTopBusy) lastHistoryGrowthAt = now;
       if (now - state.startedAt > HISTORY_ATTEMPT_DEADLINE_MS) {
         finishCurrent(row, false, 'read-history-retryable');
         postCollectorEvent('history-retryable', { event:'history-retryable', scanId:run.id, coverage:'read-history-retryable', reason:'attempt-deadline', messageCount:count, discovered:run.seen.size, processed:run.processed.size, attempted:run.attempted.size, retryable:run.retryable.length, skippedUnreadCount:run.skipped.length });
         return;
       }
       const quietSince = Math.max(topReachedAt, lastHistoryGrowthAt);
       if (atTop && !historyTopBusy && now - quietSince >= HISTORY_TOP_QUIET_MS) { finishCurrent(row, true, 'read-history'); return; }
       const next = atTop ? 0 : Math.max(0, before - Math.max(360, Number(pane.clientHeight || 480) * 0.82));
       try { pane.scrollTop = next; pane.dispatchEvent(new Event('scroll', { bubbles:true })); } catch {}
       scheduleCollectorTask(() => collectMessageFrames(row, pane, { startedAt:state.startedAt, topReachedAt, lastHistoryGrowthAt, lastHistorySignature:historySignature }), atTop ? 350 : 140);
     };
     const processNext = () => {
       if (readHistoryScan !== run) return;
       addWindowRows();
       const row = run.pending.shift();
       if (row) {
         const currentRow = readRows().find(item => item.conversationKey === row.conversationKey);
         if (!currentRow || currentRow.__node?.isConnected === false) {
           scheduleCollectorTask(processNext, 0);
           return;
         }
          if (!collectibleConversationType(currentRow.conversationType)) {
            const key = currentRow.conversationKey;
            if (currentRow.conversationType === 'group') {
              run.excludedGroups.add(key);
              run.seen.set(key, { ...currentRow, historyLoaded:false, coverage:'excluded-group', status:'skipped-group' });
            } else {
              run.unresolvedTypes.add(key);
              run.seen.set(key, { ...currentRow, historyLoaded:false, coverage:'conversation-type-unresolved', status:'retryable' });
            }
            scheduleCollectorTask(processNext, 0); return;
          }
         const signal = unreadState(currentRow);
         if (signal.unread || signal.uncertainUnread || !currentRow.__node) {
           if (!skippedByKey.has(currentRow.conversationKey)) { skippedByKey.add(currentRow.conversationKey); run.skipped.push({ ...currentRow, status:'skipped_unread' }); }
           scheduleCollectorTask(processNext, 0); return;
         }
         if (checkpointMatches(currentRow)) {
           const acknowledged = checkpointState.completed?.[checkpointKey(currentRow)];
           run.processed.add(currentRow.conversationKey);
           run.seen.set(currentRow.conversationKey, { ...currentRow, historyLoaded:true, historyMessageCount:Math.max(0, Number(acknowledged?.historyMessageCount || 0)), previewOnly:false, visibleOnly:false, coverage:'read-history-checkpoint', status:'completed' });
           scheduleCollectorTask(processNext, 0); return;
         }
         if (run.attempted.has(currentRow.conversationKey)) { scheduleCollectorTask(processNext, 0); return; }
         // Mark before clicking. A failed identity/pane/click is retryable in a
         // later pass, but it must never be reinserted ahead of later customers
         // forever during the current pass.
         run.attempted.add(currentRow.conversationKey);
         postCollectorEvent('collection-attempt', { event:'collection-attempt', coverage:'read-history-attempt', reason:'', discovered:run.seen.size, processed:run.processed.size, attempted:run.attempted.size, retryable:run.retryable.length, skippedUnreadCount:run.skipped.length });
         run.current = currentRow; run.currentMessages = new Map(); run.currentDirectionUnresolved = new Set(); run.captureRound = 0;
         try {
           const candidates = [currentRow.__node, ...(currentRow.__node.querySelectorAll?.('[role="gridcell"], [data-testid="cell-frame-container"], [tabindex="0"]') || [])];
           const isAuxiliary = node => {
             const role = clean(node?.getAttribute?.('role')).toLowerCase();
             const label = clean(node?.getAttribute?.('aria-label') || node?.getAttribute?.('title') || node?.getAttribute?.('data-testid')).toLowerCase();
             return role === 'menuitem' || role === 'checkbox' || /menu|avatar|profile|more|context|select|菜单|头像|更多|选择/.test(label);
           };
           const wantedName = comparableIdentity(currentRow.displayName || currentRow.title);
           const namedLeaf = [...(currentRow.__node.querySelectorAll?.('[title], span[dir="auto"]') || [])].find(node => {
             const value = comparableIdentity(node?.getAttribute?.('title') || text(node));
             return wantedName && value === wantedName;
           });
           const namedTarget = namedLeaf?.closest?.('[role="gridcell"], [data-testid="cell-frame-container"], [tabindex="0"]') || namedLeaf;
           const target = (namedTarget && !isAuxiliary(namedTarget) ? namedTarget : null)
             || candidates.find(node => node?.getAttribute?.('tabindex') === '0' && !isAuxiliary(node))
             || candidates.find(node => !isAuxiliary(node))
             || currentRow.__node;
           target.scrollIntoView?.({ block:'nearest' });
           target.focus?.({ preventScroll:true });
           if (typeof target.dispatchEvent === 'function') {
             const rect = target.getBoundingClientRect?.();
             const clientX = rect && Number.isFinite(rect.left) && Number.isFinite(rect.width) ? rect.left + rect.width / 2 : 0;
             const clientY = rect && Number.isFinite(rect.top) && Number.isFinite(rect.height) ? rect.top + rect.height / 2 : 0;
             const down = { bubbles:true, cancelable:true, composed:true, view:window, button:0, buttons:1, detail:1, clientX, clientY, pointerType:'mouse', isPrimary:true };
             const up = { ...down, buttons:0 };
             const PointerCtor = typeof PointerEvent === 'function' ? PointerEvent : MouseEvent;
             if (typeof PointerCtor === 'function') target.dispatchEvent(new PointerCtor('pointerdown', down));
             if (typeof MouseEvent === 'function') target.dispatchEvent(new MouseEvent('mousedown', down));
             if (typeof PointerCtor === 'function') target.dispatchEvent(new PointerCtor('pointerup', up));
             if (typeof MouseEvent === 'function') target.dispatchEvent(new MouseEvent('mouseup', up));
           }
           target.click?.();
         } catch { finishCurrent(currentRow, false, 'read-history-click-failed'); return; }
         waitForConversationIdentity(currentRow,
            () => {
              const typeEvidence = currentConversationType(currentRow);
              if (!collectibleConversationType(typeEvidence.conversationType)) {
                finishCurrent({ ...currentRow, conversationType:typeEvidence.conversationType, isGroup:typeEvidence.isGroup, vipGroup:typeEvidence.vipGroup === true, conversationTypeSource:typeEvidence.source }, false, typeEvidence.conversationType === 'group' ? 'excluded-group' : 'conversation-type-unresolved');
                return;
              }
              collectMessageFrames({ ...currentRow, conversationType:typeEvidence.conversationType, isGroup:typeEvidence.isGroup, vipGroup:typeEvidence.vipGroup === true }, waitForMessagePane());
            },
           () => finishCurrent(currentRow, false, 'read-history-identity-unconfirmed'));
         return;
       }
       const before = Number(run.container.scrollTop || 0);
       const max = Math.max(0, Number(run.container.scrollHeight || 0) - Number(run.container.clientHeight || 0));
       const next = Math.min(max, before + Math.max(420, Number(run.container.clientHeight || 420) * 0.85));
       run.rounds += 1;
       const atBottom = max <= 1 || before >= max - 1;
       if (atBottom) {
         // WhatsApp virtualizes the list and often reports the old scroll
         // extent for one or two frames after the last scroll event.  A
         // single at-bottom sample therefore used to finish at the first
         // viewport (the live session showed 177 discovered but only 85
         // histories).  Hold the physical bottom for a short, bounded quiet
         // window so newly mounted rows can enter the queue before finishing.
         const visibleCount = readRows().length;
         const signature = `${run.seen.size}|${Math.round(max)}|${Math.round(before)}|${visibleCount}`;
         run.bottomStable = run.lastBottomSignature === signature ? run.bottomStable + 1 : 1;
         run.lastBottomSignature = signature;
         if (run.bottomStable < 4) {
           try { run.container.scrollTop = max; run.container.dispatchEvent(new Event('scroll', { bubbles:true })); } catch {}
           scheduleCollectorTask(processNext, 220);
           return;
         }
         finishRun(true); return;
       }
       run.bottomStable = 0;
       run.lastBottomSignature = '';
       if (run.seen.size >= maxConversationCount()) { finishRun(false, 'conversation-limit'); return; }
       run.container.scrollTop = next;
       try { run.container.dispatchEvent(new Event('scroll', { bubbles:true })); } catch {}
       scheduleCollectorPaint(processNext);
     };
     // A restart always scans from the top, but durable fingerprints prevent
     // reopening completed unchanged chats. This is slower than a fragile DOM
     // cursor and guarantees that rows above the last viewport are not lost.
     run.container.scrollTop = 0;
     try { run.container.dispatchEvent(new Event('scroll', { bubbles:true })); } catch {}
     scheduleCollectorPaint(processNext);
     return { supported:true, started:true, scanning:true, scanId:run.id, resumed:Object.keys(checkpointState.completed || {}).length > 0, skippedUnread:[] };
   };
   window.__zhikeWsCollectAllRead = collectAllRead;
   window.__zhikeWsCollectorDiagnostics = Object.freeze({ matchesCurrentConversation, parseMessageTimestamp, checkpointMatches, isHistoryTopBusy });
    const scheduleIncrementalReadHistory = (delay = 1800, highPriority = false) => {
      if (!automaticHistoryEnabled || !backgroundCollectorRole || groupMonitorOnly) return;
      if (highPriority) highPriorityHistoryRetryPending = true;
      if (readHistoryScan || incrementalHistoryTimer) return;
     incrementalHistoryTimer = scheduleCollectorTask(() => {
       incrementalHistoryTimer = null;
        const retryPriority = highPriorityHistoryRetryPending;
        if (allScan) {
          if (!retryPriority) { scheduleIncrementalReadHistory(1200); return; }
          interruptAllScanForHistoryRetry();
        }
        if (Date.now() - lastListInteractionAt < 1500) { scheduleIncrementalReadHistory(1500, retryPriority); return; }
        highPriorityHistoryRetryPending = false;
        const started = collectAllRead();
        if (retryPriority && started?.started !== true) {
          highPriorityHistoryRetryPending = true;
          scheduleIncrementalReadHistory(1500, true);
        }
     }, delay);
   };
  const scheduleAllScan = (delay = 80) => {
     if (!backgroundCollectorRole || inventoryOnly) return;
     if (highPriorityHistoryRetryPending || allScan || allScanTimer || Date.now() - lastAllScanAt < 30000) return;
    allScanTimer = scheduleCollectorTask(() => {
      allScanTimer = null;
       if (highPriorityHistoryRetryPending) return;
      if (Date.now() - lastListInteractionAt < 1200) { scheduleAllScan(1200); return; }
      discoverAll();
    }, delay);
  };
  const capture = () => {
    const messages = [], seen = new Set();
    // Message bubbles have their own data-id. That value identifies a message,
    // never the customer conversation. Resolve the selected conversation once
    // from the verified scan row or the visible header; if identity cannot be
    // established, wait for full-history collection instead of creating one
    // fake conversation per bubble.
    const scanRow = readHistoryScan?.current;
    let currentRow = scanRow && matchesCurrentConversation(scanRow) ? scanRow : null;
    if (!currentRow) {
      try { currentRow = readRows().find(row => matchesCurrentConversation(row)) || null; } catch {}
    }
    const conversationKey = clean(currentRow?.conversationKey || currentConversationIdentity().key);
    if (!conversationKey) return { supported:true, messages:[] };
    const typeEvidence = currentConversationType(currentRow);
    if (!collectibleConversationType(typeEvidence.conversationType)) {
      const identity = currentConversationIdentity();
      return {
        supported:true, messages:[], conversationKey,
        displayName:clean(currentRow?.displayName || identity.title).slice(0, 200),
        conversationType:typeEvidence.conversationType, isGroup:typeEvidence.isGroup, blocked:true,
      };
    }
    [...document.querySelectorAll('[data-testid="msg-container"], [data-pre-plain-text]')].forEach((node, order) => {
      const evidence = resolveMessageDirection(node);
      const wrapper = evidence.wrapper || node;
       if (!evidence.direction) { postDirectionDiagnostic(node); return; }
      const body = messageBodyText(wrapper);
      if (!body.trim() || body.length > HISTORY_BODY_LIMIT || /scan to log in|扫码登录/i.test(clean(body))) return;
      const rawPreamble = String(node.getAttribute?.('data-pre-plain-text') || wrapper.querySelector?.('[data-pre-plain-text]')?.getAttribute?.('data-pre-plain-text') || '');
      const preamble = clean(rawPreamble);
      const explicitExternalMessageId = clean(evidence.externalMessageId) || messageExternalId(node, wrapper);
      const sender = resolveMessageSender(evidence.direction);
      const syntheticId = `wa-${compactId(`${conversationKey}|${sender.senderId || sender.senderPhone || sender.senderName}|${preamble}|${evidence.direction}|${body}`)}`;
      const externalMessageId = explicitExternalMessageId || syntheticId;
      const legacyExternalMessageId = legacyMessageExternalId(node, conversationKey, rawPreamble, externalMessageId);
      const key = externalMessageId + '\u001f' + conversationKey + '\u001f' + body;
      if (seen.has(key)) return;
      seen.add(key);
      const sentAt = parseMessageTimestamp(rawPreamble);
      messages.push({ conversationKey, externalMessageId, legacyExternalMessageId, directionSource:evidence.source, conversationType:typeEvidence.conversationType, isGroup:false, vipGroup:false, ...sender, body, direction:evidence.direction, sentAt, timestampText:timestampTextFromPreamble(rawPreamble), timestampSource:sentAt ? 'whatsapp-preamble' : 'unparsed', cursor:externalMessageId, preamble, order:order + 1 });
    });
    return {
      supported:true, messages, conversationKey,
      displayName:clean(currentRow?.displayName || currentConversationIdentity().title).slice(0, 200),
      conversationType:typeEvidence.conversationType, isGroup:false, vipGroup:false,
    };
  };
  window.__zhikeWsDiscover = discover;
  window.__zhikeWsDiscoverAll = discoverAll;
  window.__zhikeWsDiscoverGroupFilter = discoverGroupFilter;
  window.__zhikeWsCancelGroupFilter = cancelGroupFilter;
  window.__zhikeWsCapture = capture;
  let lastFingerprint = '';
  let lastListFingerprint = '';
  let pendingCatalog = null;
  const directoryRowLimit = 200;
  const directoryBatchSize = 48;
  const directoryIdentityAttributes = [...groupPeerAttributes, ...groupRowAlternatePeerAttributes, 'data-message-id', 'data-chat-type',
    'data-conversation-type', 'data-thread-type', 'data-is-group'];
  const directoryTitleSelector = '[data-testid="cell-frame-title"], [data-testid="conversation-title"], span[dir="auto"][title]';
  const directoryAvatarSelector = '[data-testid="chat-avatar"], [data-testid="cell-frame-avatar"], [data-testid="group-avatar"], [data-icon="default-group"], [data-icon="default-community"]';
  const directoryForeignContext = 'nav, form, #main, [role="toolbar"], [role="tablist"], [role="search"], [role="menu"], [role="dialog"], blockquote, '
    + '[data-testid*="unread" i], ' + groupDiscoveryOtherContext;
  const directoryIgnored = directoryForeignContext + ', ' + groupRowPreviewContext;
  const directory = { active:false, scope:null, bound:null, rebind:true, seed:false, duringScan:false, timer:0,
    listObserver:null, structureObserver:null, rows:new Set(), saved:new Map(), disputes:new Map(), unresolvedCounts:new Map(), recheckUnresolved:false, pending:null,
    dirtySince:0, dueAt:0, lastPostedAt:0, revision:1, revisionDue:0, revisionAt:0 };
  const directoryLeaseCurrent = () => directory.active && captureSessionId !== '' && window.__zhikeWsCaptureSession === captureSessionId
    && window.__zhikeWsCollectorPurpose === 'group-monitor' && window.__zhikeWsCollectorRole === 'background';
  const directoryListBusy = () => allScan || groupFilterRun || groupMonitorState.visit;
  const directoryLocale = () => clean(document.documentElement?.lang || '').slice(0, 32).toLowerCase();
  const directoryScopeCurrent = scope => scope && scope.path.every(([node, parent]) => node.isConnected && node.parentElement === parent);
  const resolveDirectoryScope = () => {
    const container = listContainer();
    const side = groupListSide(container);
    const root = container?.closest?.(listSelector);
    if (!side || !root || !discoveryNodeVisible(container) || !discoveryNodeVisible(side)) return null;
    const adjacent = root.id === 'pane-side' && root.parentElement === side.parentElement
      && Array.from(root.parentElement?.children || []).filter(node => node.id === 'side' || node.id === 'pane-side').length === 2;
    if (!side.contains(root) && !adjacent) return null;
    if (Array.from(side.querySelectorAll(listSelector)).some(other => discoveryNodeVisible(other)
        && !other.contains(root) && !root.contains(other))) return null;
    const path = new Map();
    for (const start of [container, side]) {
      for (let node = start, depth = 0; node && node !== document.documentElement && depth < 12; node = node.parentElement, depth++)
        path.set(node, node.parentElement);
    }
    return { container, side, root, path:[...path], locale:directoryLocale() };
  };
  const noteDirectoryChange = () => {
    const now = Date.now();
    directory.dirtySince ||= now;
    directory.dueAt = Math.min(directory.dirtySince + 2000, now + 450);
    scheduleDirectoryWork(450);
  };
  const queueDirectoryRow = row => {
    if (!row) return;
    if (directory.rows.size >= directoryRowLimit) { directory.seed = true; return; }
    directory.rows.add(row);
  };
  const directoryRowOwner = (node, scope, frameIdentityChange = false) => {
    const element = node?.nodeType === 3 ? node.parentElement : node;
    if (!element?.closest || element.closest(frameIdentityChange ? directoryForeignContext : directoryIgnored)) return null;
    let row = element.closest(groupListRowSelector);
    while (row && scope.container.contains(row)) {
      const parent = row.parentElement?.closest?.(groupListRowSelector);
      if (!parent || !scope.container.contains(parent)) return row;
      row = parent;
    }
    return null;
  };
  const rememberUnresolvedDirectoryRows = (scope, rearm = false) => {
    const counts = new Map();
    const filteredGroups = groupFilterState(scope.container)?.key === 'groups';
    for (const row of rowNodes(scope.container).slice(0, directoryRowLimit)) {
      if (!groupDiscoveryOwnerVisible(row) || row.closest(directoryIgnored)) continue;
      const binding = groupRowBinding(row);
      const type = conversationTypeFromNode(row);
      const title = visibleGroupTitle(row);
      if (binding.direct || binding.groups.size || type.conversationType === 'direct' || !title || isNavigationRow(row, '')
          || (!type.isGroup && !filteredGroups)) continue;
      // Names only detect a changed candidate set. Verified JIDs still own catalog identity.
      const fingerprint = compactId(title);
      counts.set(fingerprint, (counts.get(fingerprint) || 0) + 1);
    }
    const added = [...counts].some(([key, count]) => count > (directory.unresolvedCounts.get(key) || 0));
    directory.unresolvedCounts = counts;
    if (rearm && added && !directory.revisionDue) {
      const now = Date.now();
      directory.revisionDue = Math.max(now + 1000, directory.revisionAt + 15000);
    }
  };
  const noteDirectoryMutations = (scope, records) => {
    if (!directoryLeaseCurrent() || directory.scope !== scope) return;
    if (dedicatedDocumentHidden()) {
      directory.rebind = true;
      directory.seed = true;
      return;
    }
    if (directoryListBusy()) { directory.duringScan = true; directory.seed = true; directory.recheckUnresolved = false; noteDirectoryChange(); return; }
    let relevant = false;
    if (records.length > 240) { directory.seed = true; relevant = true; }
    for (const record of Array.from(records).slice(-240)) {
      const target = record.target?.nodeType === 3 ? record.target.parentElement : record.target;
      if (record.type === 'attributes' && ['data-id', 'data-message-id'].includes(record.attributeName)
          && target?.matches?.(groupRowPreviewFrameSelector)) {
        const row = directoryRowOwner(target, scope, true);
        if (row && groupRowSourceVisible(target, row) && groupRowCellOwned(target, row, groupRowPrimaryCell(row))
            && !target.closest('a, [data-testid*="reply" i]')) {
          queueDirectoryRow(row);
          relevant = true;
        }
        continue;
      }
      if (!target?.closest || target.closest(directoryIgnored)) continue;
      if (record.type === 'attributes' && (target === scope.container || target === scope.root)) {
        directory.rebind = true;
        relevant = true;
        continue;
      }
      const row = directoryRowOwner(target, scope);
      const metadata = target.closest(directoryTitleSelector + ', ' + directoryAvatarSelector);
      if (record.type === 'attributes') {
        if (['id', 'data-row-id'].includes(record.attributeName) && !groupRowPeerShape.test(clean(target.getAttribute(record.attributeName)))) continue;
        if (!row || (record.attributeName === 'aria-label' && !metadata)
            || (!directoryIdentityAttributes.includes(record.attributeName) && !metadata
            && target !== row && !target.matches(groupRowOwnerSelector))) continue;
        queueDirectoryRow(row);
        relevant = true;
      } else if (record.type === 'characterData') {
        if (!row || !metadata) continue;
        queueDirectoryRow(row);
        relevant = true;
      } else if (record.type === 'childList') {
        const changed = [...record.addedNodes, ...record.removedNodes].slice(0, 100).filter(node => node.nodeType === 1 && !node.matches(directoryIgnored));
        const selector = groupListRowSelector + ', ' + directoryTitleSelector + ', ' + directoryAvatarSelector;
        if (row && (metadata || changed.some(node => node.matches(selector) || node.querySelector(selector)))) {
          queueDirectoryRow(row);
          relevant = true;
        } else if (!row) {
          if (changed.some(node => node.matches(groupListRowSelector))) relevant = true;
          if (record.addedNodes.length > 100 || changed.some(node => !node.matches(groupListRowSelector) && node.querySelector(groupListRowSelector))) {
            directory.seed = true;
            relevant = true;
          }
          for (const node of changed) if (node.matches(groupListRowSelector) && scope.container.contains(node)) {
            queueDirectoryRow(directoryRowOwner(node, scope));
            relevant = true;
          }
        }
      }
    }
    if (directory.disputes.size && records.some(record => record.type === 'childList' && record.removedNodes.length)) {
      for (const [jid, disputed] of directory.disputes) {
        const present = disputed.filter(row => scope.container.contains(row));
        if (!present.length) directory.disputes.delete(jid);
        else if (present.length < disputed.length) {
          for (const row of present) queueDirectoryRow(row);
          relevant = true;
        }
      }
    }
    if (relevant) {
      directory.recheckUnresolved = true;
      noteDirectoryChange();
    }
  };
  const refreshGroupDirectory = () => {
    if (dedicatedDocumentHidden()) return;
    if (!directoryLeaseCurrent()) { if (directory.active) stopGroupDirectory(); return; }
    if (directoryListBusy()) { directory.duringScan = true; return; }
    const duringScan = directory.duringScan;
    directory.duringScan = false;
    const current = directory.scope;
    if (directory.rebind || !directoryScopeCurrent(current) || current.locale !== directoryLocale()) {
      const scope = resolveDirectoryScope();
      const prior = directory.bound;
      directory.rebind = false;
      directory.listObserver?.disconnect();
      directory.structureObserver?.disconnect();
      directory.rows.clear();
      directory.disputes.clear();
      directory.scope = scope;
      if (scope) {
        const changed = prior && (prior.container !== scope.container || prior.side !== scope.side || prior.root !== scope.root
          || prior.path.some(([node, parent]) => node.parentElement !== parent));
        const localeChanged = prior && prior.locale !== scope.locale;
        const now = Date.now();
        if (!prior) directory.revisionAt = now;
        else if (localeChanged || (changed && !duringScan)) directory.revisionDue = Math.max(now + 1000, directory.revisionAt + 15000);
        directory.bound = scope;
        directory.seed = true;
        directory.listObserver = new MutationObserver(records => noteDirectoryMutations(scope, records));
        directory.listObserver.observe(scope.container, { subtree:true, childList:true, characterData:true, attributes:true,
          attributeFilter:[...directoryIdentityAttributes, 'title', 'aria-label', 'dir', 'aria-hidden', 'hidden', 'src', 'srcset', 'data-icon', 'data-testid', 'role'] });
        directory.structureObserver = new MutationObserver(records => {
          if (!directoryLeaseCurrent() || directory.scope !== scope) return;
          if (directoryScopeCurrent(scope) && scope.locale === directoryLocale() && !records.some(record =>
            record.target === scope.side && record.type === 'attributes'
            || Array.from(record.addedNodes || []).slice(0, 30).some(node => node.matches?.(listSelector) || node.querySelector?.(listSelector)))) return;
          directory.rebind = true;
          noteDirectoryChange();
        });
        for (const [node] of scope.path) if (node !== scope.container)
          directory.structureObserver.observe(node, node === scope.side ? { childList:true, attributes:true, attributeFilter:['id', 'hidden', 'aria-hidden'] } : { childList:true });
        if (document.documentElement) directory.structureObserver.observe(document.documentElement, { attributes:true, attributeFilter:['lang'] });
      }
    }
    if (directory.scope && directory.revisionDue && Date.now() >= directory.revisionDue) {
      directory.revision += 1;
      directory.revisionAt = Date.now();
      directory.revisionDue = 0;
    }
    if (directory.scope && (directory.seed || directory.rows.size || directory.pending)) scheduleDirectoryWork(0);
  };
  const directoryRowObservation = (row, scope) => {
    if (!scope.container.contains(row) || !groupDiscoveryOwnerVisible(row) || row.closest(directoryIgnored)) return null;
    const binding = groupRowBinding(row);
    if (binding.direct || binding.groups.size !== 1 || !['owned-row-jid', 'owned-row-envelope'].includes(binding.identityEvidence)) return null;
    const [jid] = binding.groups;
    if (isNavigationRow(row, jid)) return null;
    const title = visibleGroupTitle(row) || jid;
    // Avatar changes trigger a local re-observation. Its URL and raw markup
    // never leave the renderer or become identity evidence.
    const avatar = Array.from(row.querySelectorAll(`${directoryAvatarSelector}, :is(${directoryAvatarSelector}) img`))
      .filter(node => !node.closest(directoryIgnored) && discoveryNodeVisible(node))
      .slice(0, 8).map(node => [node.getAttribute('src'), node.getAttribute('srcset'), node.getAttribute('data-icon'), node.getAttribute('data-testid')]);
    const fingerprint = compactId(JSON.stringify([title, binding.identityEvidence, avatar]));
    return { row, fingerprint, item:{ conversationKey:jid, externalId:jid, displayName:title, title,
      conversationType:'group', isGroup:true, identityEvidence:binding.identityEvidence || '' } };
  };
  const rememberDirectoryDispute = (jid, competing) => {
    const rows = directory.disputes.get(jid) || [];
    directory.disputes.set(jid, [...new Set([...rows, ...competing])].slice(-8));
    if (directory.disputes.size > 32) directory.disputes.delete(directory.disputes.keys().next().value);
  };
  const runDirectoryWork = () => {
    directory.timer = 0;
    if (!directoryLeaseCurrent()) { if (directory.active) stopGroupDirectory(); return; }
    const now = Date.now();
    const listBusy = directoryListBusy();
    if (listBusy || now - lastListInteractionAt < 1200) {
      directory.duringScan ||= Boolean(listBusy);
      if (listBusy) directory.recheckUnresolved = false;
      scheduleDirectoryWork(750);
      return;
    }
    if (directory.rebind || !directoryScopeCurrent(directory.scope)) { refreshGroupDirectory(); return; }
    const next = Math.max(directory.dueAt, directory.lastPostedAt + 300, directory.pending?.retryAt || 0);
    if (next > now) { scheduleDirectoryWork(next - now); return; }
    if (directory.pending) {
      for (const observation of directory.pending.observations) queueDirectoryRow(observation.row);
      directory.pending = null;
    }
    const inspectUnresolved = directory.seed || directory.recheckUnresolved;
    if (directory.seed) {
      directory.seed = false;
      for (const row of rowNodes(directory.scope.container).slice(0, directoryRowLimit)) {
        if (directory.rows.size >= directoryRowLimit) break;
        directory.rows.add(row);
      }
    }
    if (inspectUnresolved) rememberUnresolvedDirectoryRows(directory.scope, directory.recheckUnresolved);
    directory.recheckUnresolved = false;
    const observed = new Map();
    for (const row of Array.from(directory.rows).slice(0, directoryBatchSize)) {
      directory.rows.delete(row);
      const candidate = directoryRowObservation(row, directory.scope);
      if (!candidate) continue;
      const jid = candidate.item.conversationKey;
      const entry = observed.get(jid);
      if (!entry) observed.set(jid, { candidate, rows:[row], conflicting:false });
      else {
        entry.rows.push(row);
        entry.conflicting ||= entry.candidate.item.displayName !== candidate.item.displayName;
      }
    }
    const observations = [];
    for (const [jid, { candidate, rows, conflicting }] of observed) {
      const saved = directory.saved.get(jid);
      const savedRow = saved?.row.deref();
      const competing = [...(directory.disputes.get(jid) || []), savedRow].filter(row => row && !rows.includes(row));
      const disagrees = competing.some(row => {
        const peer = directoryRowObservation(row, directory.scope)?.item;
        return peer?.conversationKey === jid && peer.displayName !== candidate.item.displayName;
      });
      if (conflicting || disagrees) {
        rememberDirectoryDispute(jid, [...rows, ...competing]);
        continue;
      }
      directory.disputes.delete(jid);
      if (saved?.fingerprint !== candidate.fingerprint) observations.push(candidate);
    }
    directory.dirtySince = 0;
    directory.dueAt = 0;
    if (observations.length) {
      const scanId = postAllScan(observations.map(({ item }, index) => ({ ...item, index })), 'rendered-list-only', [], '', '', 'web-dom-incremental-list');
      if (scanId) { directory.lastPostedAt = now; directory.pending = { scanId, observations, retryAt:now + 30000 }; }
    }
    if (directory.rows.size || directory.pending) scheduleDirectoryWork(directory.pending ? 30000 : 300);
  };
  function scheduleDirectoryWork(delay) {
    if (!directory.active || directory.timer) return;
    directory.timer = scheduleCollectorTask(runDirectoryWork, delay);
  }
  function stopGroupDirectory() {
    directory.active = false;
    if (directory.timer) cancelCollectorTask(directory.timer);
    directory.timer = 0;
    directory.listObserver?.disconnect();
    directory.structureObserver?.disconnect();
    directory.listObserver = directory.structureObserver = null;
    directory.scope = directory.bound = directory.pending = null;
    directory.rows.clear();
    directory.saved.clear();
    directory.disputes.clear();
    directory.unresolvedCounts.clear();
    directory.recheckUnresolved = false;
  }
  window.__zhikeWsAcknowledgeCatalog = scanId => {
    if (groupDiscovery?.scanId === scanId && groupDiscovery.state === 'awaiting-commit') groupDiscovery.state = 'complete';
    if (directoryLeaseCurrent() && directory.pending?.scanId === scanId) {
      for (const { item, fingerprint, row } of directory.pending.observations) {
        directory.saved.delete(item.conversationKey);
        directory.saved.set(item.conversationKey, { fingerprint, row:new WeakRef(row) });
        if (directory.saved.size > 2048) directory.saved.delete(directory.saved.keys().next().value);
      }
      directory.pending = null;
      if (directory.timer) cancelCollectorTask(directory.timer);
      directory.timer = 0;
      if (directory.rows.size || directory.seed) scheduleDirectoryWork(0);
    }
    if (pendingCatalog?.scanId !== scanId) return;
    lastListFingerprint = pendingCatalog.fingerprint;
    pendingCatalog = null;
  };
  const emitCatalog = (rows, fingerprint, force) => {
    if (!rows.length || (!force && fingerprint === lastListFingerprint)) return;
    if (pendingCatalog?.fingerprint === fingerprint && Date.now() - pendingCatalog.queuedAt < 30000) return;
    const scanId = postAllScan(rows, 'rendered-list-only', []);
    if (scanId) pendingCatalog = { scanId, fingerprint, queuedAt: Date.now() };
  };
  let emitTimer = null;
  let observer = null;
  const fingerprint = payload => JSON.stringify({ c: payload.conversations.map(item => [item.conversationKey, item.displayName, item.lastMessagePreview, item.unreadCount, item.conversationType]), m: payload.messages.map(item => [item.conversationKey, item.externalMessageId, item.body, item.direction]), g: (payload.groupEvents || []).map(item => [item.groupJid, item.memberId, item.type, item.sourceEventId]) });
  let webReadSnapshot, titleOnlyCount = 0;
  const emit = (force = false) => {
    if (!window.chrome?.webview || !document.body || dedicatedDocumentHidden()) return;
    // The dedicated state machine owns mutations while it opens chats and
    // scrolls both virtualized panes. finishRun performs one authoritative
    // comparison after restoring the list, avoiding feedback-loop scans.
    if (readHistoryScan && !force) return;
    if (groupMonitorOnly) {
      refreshGroupDirectory();
      return;
    }
    const list = discover();
    if (inventoryOnly) {
      titleOnlyCount = list.conversations.filter(row => !row.webRow && row.conversationTypeSource === 'visible-phone' && row.conversationKey.startsWith('row-')).length;
      webReadSnapshot={observedAt:Date.now(),rows:list.conversations.filter(row=>row.webRow).slice(0,250)
        .map(row=>({conversationKey:row.conversationKey,revision:row.lastMessageFingerprint,webRow:row.webRow}))};
      const next = JSON.stringify(list.conversations.map(row => [row.conversationKey, row.lastMessageFingerprint]));
      emitCatalog(list.conversations, next, force);
      return;
    }
    const messages = capture();
    const checkpointRows = list.conversations;
    if (messages.conversationKey && collectibleConversationType(messages.conversationType) && !checkpointRows.some(item => item.conversationKey === messages.conversationKey)) {
      const isGroup = messages.conversationType === 'group';
      const isCollectible = collectibleConversationType(messages.conversationType);
      checkpointRows.push({
        conversationKey:messages.conversationKey, externalId:messages.conversationKey,
        displayName:messages.displayName || '', conversationType:messages.conversationType || 'unknown', isGroup, vipGroup:false,
        status:isGroup ? 'skipped-group' : isCollectible ? 'captured' : 'retryable',
        coverage:isGroup ? 'excluded-group' : isCollectible ? 'visible-chat' : 'conversation-type-unresolved',
        historyLoaded:false, historyMessageCount:0, directionVersion:4, directionUnresolvedCount:0,
        previewOnly:true, visibleOnly:true, unreadCount:0, unread:false, uncertainUnread:false,
      });
    }
    // The foreground view is a realtime-only producer. It never publishes
    // list checkpoints that could downgrade a background full-history row;
    // the collector view is the sole owner of durable conversation metadata.
    const visibleCheckpoint = messages.conversationKey ? [{
      conversationKey:messages.conversationKey,
      externalId:messages.conversationKey,
      displayName:messages.displayName || '',
      conversationType:messages.conversationType || 'unknown',
      isGroup:messages.isGroup === true,
      vipGroup:messages.vipGroup === true,
      coverage:'visible-chat',
      collectionStatus:'captured',
      unreadCount:0,
    }] : [];
    const payload = {
      type:'zhike.ws.capture', accountId, capturedAt:new Date().toISOString(),
      collectorRole:backgroundCollectorRole ? 'background' : 'foreground',
      conversations:backgroundCollectorRole ? checkpointRows : visibleCheckpoint,
      messages:messages.messages,
      groupEvents:[],
    };
    const nextFingerprint = fingerprint(payload);
    if (!force && nextFingerprint === lastFingerprint) return;
    const nextListFingerprint = JSON.stringify(payload.conversations.map(item => [item.conversationKey, item.lastMessageFingerprint, item.unreadCount, item.conversationType]));
    const listChanged = Boolean(lastListFingerprint && nextListFingerprint !== lastListFingerprint);
    lastListFingerprint = nextListFingerprint;
    lastFingerprint = nextFingerprint;
    window.chrome.webview.postMessage(JSON.stringify(payload));
    // Keep background collection independent of the currently rendered list
    // window.  The full scan is throttled and non-blocking; only its completed
    // payload is sent to the native host.
    if (backgroundCollectorRole) {
      scheduleAllScan(force ? 120 : 900);
      if (force || listChanged) scheduleIncrementalReadHistory(force ? 1200 : 1800);
    }
  };
  window.__zhikeWsBackgroundTick = pickerRequest => {
    if (dedicatedDocumentHidden()) return hiddenGroupReply();
    if (!document.body) return { supported:false };
    if (groupMonitorOnly && !groupFilterRun && !allScan && !groupMonitorState.visit) verifiedCurrentOpenedGroupMessageQuorum();
    // The role is fixed at document creation; a visible view cannot be
    // elevated into a mutating collector by a page call.
    webReadSnapshot=undefined;
    const advanced = drainDueCollectorTasks();
    // The dedicated cohort's monitoring interval drives passive observations.
    // Its heartbeat does not schedule an ordinary history or chat scan.
    const groupMonitor = groupMonitorOnly ? groupMonitorStatus() : { supported:false, reason:'group-monitor-only' };
    emit(false);
    if (automaticHistoryEnabled && backgroundCollectorRole && !groupMonitorOnly) scheduleIncrementalReadHistory(80);
    let listReady = false;
    try { listReady = groupMonitorOnly ? Boolean(directory.scope) : Boolean(listContainer()); } catch {}
    let liveGroups;
    if (completedPickerScan && pickerRequest && pickerRequest.scanId === groupDiscovery?.scanId && pickerRequest.scanId === completedPickerScan.scanId
        && pickerRequest.token === completedPickerScan.token && window.__zhikeWsCaptureSession === captureSessionId) {
      liveGroups = completedPickerScan.rows;
      completedPickerScan = null;
    }
    return {
      ...(liveGroups ? { groupConversations:liveGroups } : {}),
      supported:true, scanning:Boolean(readHistoryScan), allScanning:Boolean(allScan),
      retryScheduled:Boolean(incrementalHistoryTimer || highPriorityHistoryRetryPending), highPriorityRetryPending:Boolean(highPriorityHistoryRetryPending), listReady,
      allRounds:Number(allScan?.rounds || 0), allSeen:Number(allScan?.seen?.size || 0),
      allScrollTop:Math.max(0, Math.round(Number(allScan?.lastScrollTop || 0))), allMax:Math.max(0, Math.round(Number(allScan?.lastMax || 0))),
      allAgeMs:allScan ? Math.max(0, Date.now() - Number(allScan.startedAt || Date.now())) : 0,
      allNoProgressMs:allScan ? Math.max(0, Date.now() - Number(allScan.lastProgressAt || allScan.startedAt || Date.now())) : 0,
      ...(inventoryOnly && webReadSnapshot ? {webReadSnapshot, titleOnlyCount} : {}),
      advanced, queuedTasks:collectorTasks.size, groupMonitor, groupDiscovery:groupDiscovery ? { ...groupDiscovery } : null,
      ...(directoryLeaseCurrent() ? { groupDirectoryLayoutRevision:directory.revision, groupDirectoryDisputedGroups:directory.disputes.size } : {}),
      ...groupNamePreview(),
    };
  };
  const schedule = () => {
    if (emitTimer) return;
    emitTimer = scheduleCollectorTask(() => { emitTimer = null; emit(false); }, 350);
  };
  const onGroupVisibilityChanged = () => {
    if (!dedicatedDocumentHidden()) return;
    stopVisibleRosterWatch();
    groupMonitorState.visit = null;
    if (groupFilterRun?.searchProbe) groupFilterRun.searchProbe.lease.focused = false;
    cancelGroupFilter('', false);
  };
  window.__zhikeStopCapture = () => {
    if (groupMonitorOnly) document.removeEventListener?.('visibilitychange', onGroupVisibilityChanged);
    stopGroupDirectory();
    resetOpenedGroupQuorum();
    cancelGroupFilter();
    if (window.__zhikeCaptureTimer) { clearInterval(window.__zhikeCaptureTimer); window.__zhikeCaptureTimer = null; }
    if (emitTimer) { cancelCollectorTask(emitTimer); emitTimer = null; }
    if (allScanTimer) { cancelCollectorTask(allScanTimer); allScanTimer = null; }
    if (incrementalHistoryTimer) { cancelCollectorTask(incrementalHistoryTimer); incrementalHistoryTimer = null; }
    highPriorityHistoryRetryPending = false;
    window.__zhikeWsGroupMonitorPause?.();
    cancelAllCollectorTasks();
    allScanGeneration += 1;
    allScan = null;
    groupDiscovery = null;
    unverifiedGroupNames = null;
    unverifiedGroupNamesTruncated = false;
    if (readHistoryScan) {
      try { readHistoryScan.container.scrollTop = readHistoryScan.initial; } catch {}
      readHistoryScan = null;
    }
    if (observer) { observer.disconnect(); observer = null; }
    try { window.removeEventListener('wheel', markListInteraction, { capture:true }); } catch {}
    try { window.removeEventListener('pointerdown', markListInteraction, { capture:true }); } catch {}
  };
  window.__zhikeStopCapture();
  window.addEventListener('wheel', markListInteraction, { passive:true, capture:true });
  window.addEventListener('pointerdown', markListInteraction, { passive:true, capture:true });
  if (groupMonitorOnly) {
    directory.active = true;
    document.addEventListener?.('visibilitychange', onGroupVisibilityChanged);
  } else {
    observer = new MutationObserver(schedule);
    if (document.body) observer.observe(document.body, {
      childList: true, subtree: true, characterData: true,
      // WhatsApp can update a badge in place through its accessible label.
      attributes: inventoryOnly,
      ...(inventoryOnly ? { attributeFilter: ['aria-label', 'title', 'data-testid'] } : {}),
    });
    window.__zhikeCaptureTimer = setInterval(() => emit(false), 4500);
  }
  emit(true);
})();
""";
    }

    private static string StringValue(JsonElement element, string name)
        => element.TryGetProperty(name, out var value) && value.ValueKind is not JsonValueKind.Null and not JsonValueKind.Undefined ? value.ToString().Trim() : string.Empty;

    private static string RawStringValue(JsonElement element, string name)
        => element.TryGetProperty(name, out var value) && value.ValueKind is not JsonValueKind.Null and not JsonValueKind.Undefined
            ? value.ValueKind == JsonValueKind.String ? value.GetString() ?? string.Empty : value.ToString()
            : string.Empty;

    private static double GetDouble(JsonElement element, string name)
        => element.TryGetProperty(name, out var value)
            && value.TryGetDouble(out var result)
            && double.IsFinite(result)
            ? result
            : 0;

    private static int GetInt(JsonElement element, string name)
        => element.TryGetProperty(name, out var value)
            && value.TryGetInt32(out var result)
            && result >= 0
            ? result
            : 0;

    private static long GetLong(JsonElement element, string name)
        => element.TryGetProperty(name, out var value)
            && value.TryGetInt64(out var result)
            && result >= 0
            ? result
            : 0;

    private static bool GetBool(JsonElement element, string name)
        => element.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.True;

    private static string ResolveResourcesRoot()
    {
        var packaged = Path.Combine(AppContext.BaseDirectory, "resources", "app");
        if (Directory.Exists(packaged)) return packaged;
#if S5_QA_ISOLATED
        throw new DirectoryNotFoundException("S5 QA resources/app is missing from the acceptance bundle.");
#else
        if (!string.Equals(Environment.GetEnvironmentVariable("ZHIKE_ALLOW_DEV_RESOURCES"), "1", StringComparison.Ordinal))
            throw new DirectoryNotFoundException("resources/app is missing from the signed desktop bundle");
        var candidates = new[]
        {
            Path.GetFullPath(Path.Combine(AppContext.BaseDirectory, "..", "..", "..", "..", "resources", "app")),
            Path.GetFullPath(Path.Combine(Environment.CurrentDirectory, "resources", "app")),
        };
        return candidates.FirstOrDefault(Directory.Exists)
            ?? throw new DirectoryNotFoundException("development resources/app path is not available");
#endif
    }

    private void ShowStatus(string message, InfoBarSeverity severity)
    {
        HostStatus.Message = message;
        HostStatus.Severity = severity;
        HostStatus.IsOpen = true;
    }

    private void ShowHostLoading(string message)
    {
        _workbenchNavigationId = null;
        HostActions.Visibility = Visibility.Collapsed;
        ShowStatus(message, InfoBarSeverity.Informational);
    }

    private void ShowHostLoadError(string message)
    {
        _workbenchNavigationId = null;
        ShowStatus(message, InfoBarSeverity.Error);
        HostActions.Visibility = Visibility.Visible;
    }

    private static string HostStartupPhase(string? stage) => stage switch
    {
        "local-service" => "启动本机数据服务",
        "webview-profile" => "创建 WebView2 用户环境",
        "webview-initialize" => "初始化 WebView2",
        "workbench-setup" => "配置工作台资源",
        "workbench-navigation" => "打开工作台页面",
        "workbench-page" => "加载工作台脚本",
        "webview-process" => "运行 WebView2 进程",
        "ready" => "工作台已打开",
        _ => "加载工作台",
    };

    private void ReportHostStartupFailure(string stage, Exception? error = null, string? webErrorStatus = null)
    {
        var phase = stage == "error" ? _hostStartup.FailureStage : stage;
        var status = new HostStartupStatus("error", phase, error?.GetType().Name,
            error is null ? null : $"0x{error.HResult:X8}", webErrorStatus);
#if S5_QA_ISOLATED
        if (phase == "local-service" && App.LocalService?.StartupFailure is { } failure)
            status = status with { SidecarStartupReason = failure.Reason, SidecarStartupExitCode = failure.ChildExitCode };
#endif
        RecordHostStartup(status);
        ShowHostLoadError($"{HostStartupPhase(phase)}失败。可重试加载或查看诊断。");
    }

    private void RecordHostStartup(HostStartupStatus status)
    {
        _hostStartup = status;
        try
        {
            var root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Zhike6");
#if STAGE51_ISOLATED_UI
            root = Stage51Isolation.MapDataPath(root);
#elif S5_QA_ISOLATED
            root = S5QaRuntime.MapDataPath(root);
#endif
            Directory.CreateDirectory(root);
            var path = Path.Combine(root, "host-startup.json");
            var temporary = $"{path}.{Environment.ProcessId}.tmp";
            File.WriteAllText(temporary, JsonSerializer.Serialize(status, JsonSerializerOptions.Web));
            File.Move(temporary, path, overwrite: true);
        }
        catch (Exception error)
        {
            Debug.WriteLine($"Workbench startup status unavailable: {error.GetType().Name}");
        }
    }

    private async void RetryHost(object sender, RoutedEventArgs args)
        => await TryReloadAsync();

    private void ShowHostDiagnostics(object sender, RoutedEventArgs args)
    {
        var phase = HostStartupPhase(_hostStartup.FailureStage ?? _hostStartup.Stage);
        var code = string.Join(" ", new[] { _hostStartup.ErrorType, _hostStartup.Hresult, _hostStartup.WebErrorStatus }
            .Where(value => !string.IsNullOrEmpty(value)));
        var directory = Path.Combine(AppContext.BaseDirectory, "resources", "app");
        var runtime = _webView?.CoreWebView2 is null ? "未初始化" : "已初始化";
        ShowStatus($"启动阶段：{phase}。错误：{(code.Length == 0 ? "无" : code)}。WebView2：{runtime}。资源根目录：{directory}", InfoBarSeverity.Informational);
    }

    internal static string BuildWsBoundsObserverScript() => """
(() => {
  if (window.__zhikeWsBoundsObserverInstalled) return;
  window.__zhikeWsBoundsObserverInstalled = true;
  let frame = 0;
  let observed = null;
  let resizeObserver = null;
  let mutationRoot = null;
  let mutationObserver = null;
  let workspaceRoot = null;
  let workspaceObserver = null;
  let sequence = 0;
  let lastSignature = '';
  let lastRouteContext = '';
  let pendingSignature = '';
  let pendingTimer = 0;
  const clearPending = () => {
    if (!pendingTimer) return;
    try { clearTimeout(pendingTimer); } catch {}
    pendingTimer = 0;
    pendingSignature = '';
  };
  const documentId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
  const bounds = () => {
    const workspace = document.querySelector('.ws-workbench-page');
    const shellRoute = document.documentElement?.dataset?.view;
    const route = shellRoute === 'ws-workbench' || shellRoute === 'ws-group-workbench' ? shellRoute : 'legacy-background';
    const modulePurpose = workspace?.dataset?.wsModule;
    const routeActive = workspace?.dataset?.wsWorkspaceRoute === route
      && (route === 'ws-workbench' && modulePurpose === 'ordinary'
        || route === 'ws-group-workbench' && modulePurpose === 'group-monitor');
    const workspacePage = routeActive ? String(document.querySelector('.ws-workspace-nav-item[aria-current="page"]')?.dataset?.wsWorkspaceView || '') : '';
    const accountId = routeActive ? String(workspace?.dataset?.wsAccountId || '') : '';
    const context = { route, routeActive, workspacePage, accountId };
    if (routeActive && route === 'ws-workbench' && workspacePage === 'collection') {
      const anchor = workspace.querySelector('[data-ordinary-collector-windows]');
      const modalVisible = anchor && Array.from(document.querySelectorAll('[aria-modal="true"],dialog[open]'))
        .some(dialog => dialog.getClientRects().length > 0 && getComputedStyle(dialog).visibility === 'visible');
      if (anchor && !modalVisible) {
        const r = anchor.getBoundingClientRect();
        let left=Math.max(0,r.left), top=Math.max(0,r.top), right=Math.min(innerWidth,r.right), bottom=Math.min(innerHeight,r.bottom);
        for (let el=anchor.parentElement; el; el=el.parentElement) {
          const css=getComputedStyle(el), box=el.getBoundingClientRect();
          if (/auto|scroll|hidden|clip/.test(css.overflowY)) { top=Math.max(top,box.top); bottom=Math.min(bottom,box.bottom); }
          if (/auto|scroll|hidden|clip/.test(css.overflowX)) { left=Math.max(left,box.left); right=Math.min(right,box.right); }
        }
        if (right>left && bottom>top) context.collectorBoard={x:r.left,y:r.top,w:r.width,h:r.height,left,top,right,bottom};
      }
    }
    const node = workspace?.querySelector('#wsBrowserHost');
    const viewportWidth = window.innerWidth || document.documentElement?.clientWidth || 0;
    const viewportHeight = window.innerHeight || document.documentElement?.clientHeight || 0;
    if (!node) return { ...context, hidden:true, viewportWidth, viewportHeight };
    const rect = node.getBoundingClientRect();
    const style = getComputedStyle(node);
    const loginPage = route === 'ws-workbench' ? 'chat' : 'group-monitor';
    return {
      ...context,
      hidden:!routeActive || workspacePage !== loginPage || style.display === 'none' || style.visibility === 'hidden' || rect.width < 40 || rect.height < 40,
      x:rect.left, y:rect.top, width:rect.width, height:rect.height,
      viewportWidth, viewportHeight,
    };
  };
  const signatureOf = next => {
    const number = value => Number.isFinite(Number(value)) ? Number(value).toFixed(1) : '0.0';
    return [
      next.hidden ? '1' : '0', number(next.x), number(next.y),
      number(next.width), number(next.height),
      number(next.viewportWidth), number(next.viewportHeight),
      next.route, next.routeActive ? '1' : '0', next.workspacePage, next.accountId, JSON.stringify(next.collectorBoard || null),
    ].join('|');
  };
  const snapshot = next => {
    const { route, routeActive, workspacePage, accountId, ...bounds } = next;
    return {
      type:'zhike.ws.bounds', route, routeVisible:!next.hidden,
      routeActive, workspacePage, accountId, documentId, sequence:++sequence, bounds,
    };
  };
  // Native reconciliation reads the same document/account/route authority as
  // observer pushes. An explicit pull must work even when geometry is unchanged.
  Object.defineProperty(window, '__zhikeWsNativeBoundsSnapshot', {
    value:() => snapshot(bounds()), writable:false, configurable:false,
  });
  const publishNow = next => {
    const signature = signatureOf(next);
    if (signature === lastSignature) return;
    lastSignature = signature;
    lastRouteContext = JSON.stringify([next.route, next.routeActive, next.workspacePage, next.accountId]);
    window.chrome?.webview?.postMessage(JSON.stringify(snapshot(next)));
  };
  const publish = () => {
    frame = 0;
    try {
      const next = bounds();
      const signature = signatureOf(next);
      if (signature === lastSignature) { clearPending(); return; }
      if (next.workspacePage === 'collection') { clearPending(); publishNow(next); return; }
      // Route/subpage/account transitions are authoritative even if both
      // pages have hidden anchors. Only geometry changes are debounced.
      if (!lastSignature || JSON.stringify([next.route, next.routeActive, next.workspacePage, next.accountId]) !== lastRouteContext) {
        clearPending(); publishNow(next); return;
      }
      // A shell redraw briefly removes/reinserts the host. Do not publish a
      // one-frame hidden rectangle; it would hide and then re-show the native
      // WebView and looks like a violent blink. Real route changes remain
      // observable after the short stability window.
      if (next.hidden) {
        if (lastSignature.startsWith('1|')) { clearPending(); return; }
        // The production browser always provides setTimeout. Keep the
        // observer deterministic in the minimal native contract harness too.
        if (typeof setTimeout !== 'function') { publishNow(next); return; }
        pendingSignature = signature;
        if (!pendingTimer) {
          pendingTimer = setTimeout(() => {
            pendingTimer = 0;
            pendingSignature = '';
            try {
              const stable = bounds();
              if (stable.hidden) publishNow(stable);
              else schedule();
            } catch {}
          }, 180);
        }
        return;
      }
      clearPending();
      if (!lastSignature) { publishNow(next); return; }
      // Wait for one quiet layout sample before applying a visible geometry
      // change. This absorbs fractional grid/scrollbar rounding without
      // delaying the initial WebView mount.
      pendingSignature = signature;
      if (typeof setTimeout !== 'function') { publishNow(next); return; }
      if (!pendingTimer) {
        pendingTimer = setTimeout(() => {
          pendingTimer = 0;
          pendingSignature = '';
          try {
            const stable = bounds();
            if (!stable.hidden && signatureOf(stable) === signature) publishNow(stable);
            else schedule();
          } catch {}
        }, 80);
      }
    } catch {}
  };
  const schedule = () => {
    if (frame) return;
    frame = requestAnimationFrame(publish);
  };
  const bind = () => {
    const next = document.querySelector('[data-ordinary-collector-windows]') || document.querySelector('#wsBrowserHost');
    if (next !== observed) {
      resizeObserver?.disconnect?.();
      observed = next;
      if (typeof ResizeObserver === 'function') {
        resizeObserver = new ResizeObserver(schedule);
        if (observed) resizeObserver.observe(observed);
      }
      schedule();
    }
    const nextRoot = document.querySelector('#viewContainer');
    if (nextRoot !== mutationRoot) {
      mutationObserver?.disconnect?.();
      mutationRoot = nextRoot;
      if (mutationRoot && typeof MutationObserver === 'function') {
        mutationObserver = new MutationObserver(() => { bind(); schedule(); });
        mutationObserver.observe(mutationRoot, { childList:true });
      }
    }
    // Incremental WS rendering preserves the native anchor and changes only
    // its page class/account attributes. Observe that one owned element,
    // without watching chat text or the whole application subtree.
    const nextWorkspace = document.querySelector('.ws-workbench-page');
    if (nextWorkspace !== workspaceRoot) {
      workspaceObserver?.disconnect?.();
      workspaceRoot = nextWorkspace;
      if (workspaceRoot && typeof MutationObserver === 'function') {
        workspaceObserver = new MutationObserver(schedule);
        workspaceObserver.observe(workspaceRoot, { attributes:true, attributeFilter:['class','data-ws-account-id','data-ws-workspace-route','data-ws-module'] });
      }
    }
  };
  window.addEventListener('resize', schedule, { passive:true });
  document.addEventListener?.('scroll', schedule, {capture:true, passive:true});
  const install = () => {
    bind();
    const backdrop = document.querySelector('#modalBackdrop');
    if (backdrop && typeof MutationObserver === 'function') {
      new MutationObserver(schedule).observe(backdrop, { attributes:true, attributeFilter:['class','hidden','style'] });
    }
    document.addEventListener?.('toggle', schedule, true);
    document.addEventListener?.('close', schedule, true);
    document.querySelector('#viewContainer')?.addEventListener('scroll', schedule, { passive:true });
    schedule();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install, { once:true });
  else install();
})();
""";

    private static string EscapeJs(string value) => value.Replace("\\", "\\\\").Replace("\"", "\\\"");
}
