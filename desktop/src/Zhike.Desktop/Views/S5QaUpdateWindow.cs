#if S5_QA_ISOLATED
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Automation;
using Microsoft.UI.Xaml.Controls;
using Microsoft.Web.WebView2.Core;
using Zhike.Desktop.Services;

namespace Zhike.Desktop.Views;

internal sealed class S5QaUpdateWindow : Window
{
    private readonly string _qaRoot = S5QaRuntime.RequireOwnedPath(Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), S5QaDataBoundary.DirectoryName));
    private readonly Func<S5QaVerifiedUpdate, CancellationToken, Task> _install;
    private readonly CancellationTokenSource _lifetime = new();
    private readonly Grid _root = new() { RowSpacing = 12, Padding = new Thickness(18) };
    private readonly Grid _browserHost = new();
    private readonly TextBlock _installedBuild = new() { Text = S5QaUpdateVerifier.InstalledBuildLabel(null), TextWrapping = TextWrapping.Wrap };
    private readonly TextBlock _status = new() { TextWrapping = TextWrapping.Wrap };
    private readonly Button _signIn = new() { Content = "登录 GitHub", IsEnabled = false };
    private readonly Button _check = new() { Content = "检查更新", IsEnabled = false };
    private readonly Button _download = new() { Content = "更新并重新打开 S5", IsEnabled = false };
    private readonly Button _retry = new() { Content = "重试启动浏览器", Visibility = Visibility.Collapsed, IsEnabled = false };
    private readonly HyperlinkButton _manualDownload = new()
    {
        Content = "用系统浏览器下载 S5",
        NavigateUri = S5GitHubChannelSource.ManualDownloadPageUri,
        HorizontalAlignment = HorizontalAlignment.Left,
    };
    private WebView2? _browser;
    private S5QaUpdateBundle? _currentBundle;
    private S5QaUpdateManifest? _candidate;
    private Transfer? _transfer;
    private bool _initializing;
    private bool _startupFailed;
    private bool _browserReady;
    private bool _busy;
    private bool _closed;
    private readonly S5QaUpdateNavigation _navigation = new();
    private CancellationTokenSource? _manifestRead;

    private enum BrowserStage { InstalledBundle, Cleanup, ProfilePath, Environment, EnvironmentScope, VisualAttach, CoreConnect, CoreScope, CoreSettings }

    private sealed class Transfer(S5QaUpdateManifest manifest, string installerPath)
    {
        internal S5QaUpdateManifest Manifest { get; } = manifest;
        internal string InstallerPath { get; } = installerPath;
        internal S5QaUpdateDownloadGate Gate { get; } = new(manifest.AssetUri);
        internal CoreWebView2DownloadOperation? Operation { get; set; }
        internal TaskCompletionSource<bool> Completion { get; } = new(TaskCreationOptions.RunContinuationsAsynchronously);
    }

    internal S5QaUpdateWindow(Func<S5QaVerifiedUpdate, CancellationToken, Task> install)
    {
        _install = install;
        Title = "知客 S5 QA · 更新";
        _root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        _root.RowDefinitions.Add(new RowDefinition { Height = new GridLength(1, GridUnitType.Star) });
        _root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        _root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        _root.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        var buttons = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 12 };
        AutomationProperties.SetAutomationId(_installedBuild, "S5UpdateInstalledBuild");
        AutomationProperties.SetAutomationId(_status, "S5UpdateBrowserStatus");
        AutomationProperties.SetAutomationId(_signIn, "S5UpdateGitHubSignIn");
        AutomationProperties.SetAutomationId(_check, "S5UpdateCheck");
        AutomationProperties.SetAutomationId(_download, "S5UpdateInstall");
        AutomationProperties.SetAutomationId(_retry, "S5UpdateBrowserRetry");
        AutomationProperties.SetAutomationId(_manualDownload, "S5UpdateManualDownload");
        buttons.Children.Add(_signIn);
        buttons.Children.Add(_check);
        buttons.Children.Add(_download);
        buttons.Children.Add(_retry);
        Grid.SetRow(_browserHost, 1);
        Grid.SetRow(_status, 2);
        Grid.SetRow(buttons, 3);
        Grid.SetRow(_manualDownload, 4);
        _root.Children.Add(_installedBuild);
        _root.Children.Add(_browserHost);
        _root.Children.Add(_status);
        _root.Children.Add(buttons);
        _root.Children.Add(_manualDownload);
        Content = _root;
        _status.Text = "正在打开 GitHub 更新频道…";
        _root.Loaded += OnRootLoaded;
        _signIn.Click += (_, _) => NavigateToSignIn();
        _check.Click += (_, _) => NavigateToManifest();
        _download.Click += async (_, _) => await DownloadAndInstallAsync();
        _retry.Click += async (_, _) => await InitializeAsync();
        Closed += OnClosed;
    }

    private async void OnRootLoaded(object sender, RoutedEventArgs args)
    {
        _root.Loaded -= OnRootLoaded;
        await InitializeAsync();
    }

    private async Task InitializeAsync()
    {
        if (_closed || _initializing || _busy || _browserReady) return;
        _initializing = true;
        _startupFailed = false;
        _currentBundle = null;
        _installedBuild.Text = S5QaUpdateVerifier.InstalledBuildLabel(null);
        SetStatus("正在启动独立更新浏览器…");
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(_lifetime.Token);
        deadline.CancelAfter(TimeSpan.FromSeconds(30));
        var stage = BrowserStage.InstalledBundle;
        try
        {
            _currentBundle = S5QaUpdateVerifier.LoadInstalledBundle();
            _installedBuild.Text = S5QaUpdateVerifier.InstalledBuildLabel(_currentBundle);
            stage = BrowserStage.Cleanup;
            S5QaUpdateStaging.CleanupInstalled(_qaRoot, _currentBundle);
            stage = BrowserStage.ProfilePath;
            var profile = WebViewProfileService.PrepareS5QaProfileDirectory(Path.Combine(_qaRoot, "update-webview2"), createDirectory: true);
            stage = BrowserStage.Environment;
            var environment = await CoreWebView2Environment.CreateWithOptionsAsync(null, profile, new CoreWebView2EnvironmentOptions()).AsTask(deadline.Token);
            deadline.Token.ThrowIfCancellationRequested();
            stage = BrowserStage.EnvironmentScope;
            WebViewProfileService.RequireS5QaEnvironmentDirectory(environment, profile);
            stage = BrowserStage.VisualAttach;
            var browser = new WebView2();
            _browser = browser;
            await AttachBrowserAsync(browser, deadline.Token);
            deadline.Token.ThrowIfCancellationRequested();
            if (!browser.IsLoaded || browser.XamlRoot is null || !ReferenceEquals(_browser, browser))
                throw new InvalidOperationException("The updater browser is not attached to the active window.");
            stage = BrowserStage.CoreConnect;
            await browser.EnsureCoreWebView2Async(environment).AsTask(deadline.Token);
            deadline.Token.ThrowIfCancellationRequested();
            var core = browser.CoreWebView2 ?? throw new InvalidOperationException("The updater browser core is unavailable.");
            stage = BrowserStage.CoreScope;
            WebViewProfileService.RequireS5QaEnvironmentDirectory(core.Environment, profile);
            stage = BrowserStage.CoreSettings;
            ConfigureBrowser(browser, core);
            _browserReady = true;
            NavigateToManifest();
        }
        catch (OperationCanceledException) when (_closed) { }
        catch (Exception error)
        {
            RetireBrowser();
            var (code, label) = StartupStage(stage);
            var hresult = error is OperationCanceledException && deadline.IsCancellationRequested ? unchecked((int)0x800705B4) : error.HResult;
            var detail = error is S5QaUpdateException verification ? VerificationMessage(verification.Code) : "请在本窗口重试。";
            _startupFailed = true;
            SetStatus($"独立更新浏览器启动失败 · {label} · {code} · 0x{hresult:X8}。{detail}");
        }
        finally
        {
            _initializing = false;
            RefreshButtons();
        }
    }

    private async Task AttachBrowserAsync(WebView2 browser, CancellationToken cancellationToken)
    {
        var loaded = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        void OnLoaded(object sender, RoutedEventArgs args)
        {
            if (browser.XamlRoot is not null) loaded.TrySetResult();
        }
        browser.Loaded += OnLoaded;
        try
        {
            _browserHost.Children.Add(browser);
            if (!browser.IsLoaded || browser.XamlRoot is null) await loaded.Task.WaitAsync(cancellationToken);
        }
        finally { browser.Loaded -= OnLoaded; }
    }

    private void ConfigureBrowser(WebView2 browser, CoreWebView2 core)
    {
        core.Settings.IsWebMessageEnabled = false;
        core.Settings.AreHostObjectsAllowed = false;
        core.Settings.AreDevToolsEnabled = false;
        core.Settings.AreDefaultContextMenusEnabled = false;
        core.Settings.IsPasswordAutosaveEnabled = false;
        core.NewWindowRequested += (_, args) => args.Handled = true;
        core.LaunchingExternalUriScheme += (_, args) => args.Cancel = true;
        core.NavigationStarting += (_, args) =>
        {
            if (OwnsBrowser(browser)) OnNavigationStarting(browser, args);
            else args.Cancel = true;
        };
        core.NavigationCompleted += (_, args) => OnNavigationCompleted(browser, core, args);
        core.DownloadStarting += (_, args) =>
        {
            if (OwnsBrowser(browser)) OnDownloadStarting(core, args);
            else args.Cancel = true;
        };
        core.ProcessFailed += (_, args) =>
        {
            if (!OwnsBrowser(browser) || args.ProcessFailedKind is not (CoreWebView2ProcessFailedKind.BrowserProcessExited
                or CoreWebView2ProcessFailedKind.RenderProcessExited or CoreWebView2ProcessFailedKind.RenderProcessUnresponsive)) return;
            _transfer?.Completion.TrySetResult(false);
            RetireBrowser();
            _startupFailed = true;
            SetStatus("独立更新浏览器连接中断 · BROWSER-PROCESS。请在本窗口重试。");
        };
    }

    private void RetireBrowser()
    {
        var browser = _browser;
        _browser = null;
        _browserReady = false;
        InvalidateManifest();
        _navigation.Reset();
        if (browser is null) return;
        try { browser.Close(); } catch { }
        try { _browserHost.Children.Remove(browser); } catch { }
    }

    private bool OwnsBrowser(WebView2 browser) => !_closed && _browserReady && ReferenceEquals(_browser, browser);

    private static (string Code, string Label) StartupStage(BrowserStage stage) => stage switch
    {
        BrowserStage.InstalledBundle => ("INSTALLATION", "核对本机安装"),
        BrowserStage.Cleanup => ("STAGING", "准备本机更新目录"),
        BrowserStage.ProfilePath => ("PROFILE-PATH", "准备独立登录资料目录"),
        BrowserStage.Environment => ("ENVIRONMENT", "创建 WebView2 环境"),
        BrowserStage.EnvironmentScope => ("ENVIRONMENT-SCOPE", "核对独立浏览器环境"),
        BrowserStage.VisualAttach => ("VISUAL-ATTACH", "加载更新窗口控件"),
        BrowserStage.CoreConnect => ("CORE-CONNECT", "启动 WebView2 控件"),
        BrowserStage.CoreScope => ("CORE-SCOPE", "核对独立浏览器控件"),
        _ => ("CORE-SETTINGS", "配置更新浏览器"),
    };

    private void NavigateToManifest(bool afterAuthPath = false)
    {
        if (!_browserReady || _browser?.CoreWebView2 is not { } core || _closed || _busy) return;
        InvalidateManifest();
        _navigation.BeginChannel(afterAuthPath);
        SetStatus(afterAuthPath ? "已拦截未识别的 GitHub 登录跳转 · AUTH-PATH。正在重新检查私有更新频道…" : "正在检查 GitHub 私有更新频道…");
        try { core.Navigate(S5GitHubChannelSource.ManifestUri.AbsoluteUri); }
        catch
        {
            SetChannelCheckStatus("未能发起更新频道导航 · CHANNEL-START。请重新检查。");
            _navigation.Reset();
        }
    }

    private void NavigateToSignIn()
    {
        if (!_browserReady || _browser?.CoreWebView2 is not { } core || _closed || _busy) return;
        InvalidateManifest();
        _navigation.BeginSignIn();
        SetStatus("请在 GitHub 完成登录及账号验证，然后检查更新。");
        try { core.Navigate(S5GitHubChannelSource.SignInUri.AbsoluteUri); }
        catch
        {
            _navigation.Reset();
            SetStatus("未能发起 GitHub 登录导航 · AUTH-START。请重新登录。");
        }
    }

    private void OnNavigationStarting(WebView2 browser, CoreWebView2NavigationStartingEventArgs args)
    {
        if (_transfer is { } transfer)
        {
            if (transfer.Gate.AcceptNavigation(args.Uri, args.NavigationId, args.IsRedirected)) return;
            args.Cancel = true;
            if (transfer.Gate.NavigationId == args.NavigationId) transfer.Completion.TrySetResult(false);
            return;
        }
        var action = _navigation.Start(args.Uri, args.NavigationId, args.IsRedirected, args.IsUserInitiated);
        args.Cancel = action != S5QaUpdateNavigationAction.Allow;
        if (action == S5QaUpdateNavigationAction.Block) return;
        InvalidateManifest();
        switch (action)
        {
            case S5QaUpdateNavigationAction.Allow when S5GitHubChannelSource.IsInteractiveAuthUri(args.Uri):
                SetStatus("正在加载 GitHub 登录或验证页面…");
                break;
            case S5QaUpdateNavigationAction.BlockAuthPath:
                SetStatus("更新窗口拦截了尚未支持的 GitHub 登录页面 · AUTH-PATH。若已在 GitHub 完成验证，可直接检查更新。");
                break;
            case S5QaUpdateNavigationAction.BlockAuthPathRecheck:
                var navigationId = args.NavigationId;
                // Cancel the unrecognized navigation first, then replace it
                // with a new pinned request outside the WebView event.
                if (!DispatcherQueue.TryEnqueue(() =>
                {
                    if (!OwnsBrowser(browser) || _busy || !_navigation.ConsumeAuthPathRecheck(navigationId)) return;
                    NavigateToManifest(afterAuthPath: true);
                }))
                {
                    _navigation.ConsumeAuthPathRecheck(navigationId);
                    SetStatus("更新窗口拦截了未识别的 GitHub 登录跳转 · AUTH-PATH。完成验证后可点击“检查更新”。");
                }
                break;
            case S5QaUpdateNavigationAction.BlockAuthOrigin:
                SetStatus("更新窗口拦截了离开 GitHub 的登录跳转 · AUTH-ORIGIN。请使用 GitHub 账号直接登录。");
                break;
            case S5QaUpdateNavigationAction.BlockChannel:
                SetChannelCheckStatus("更新频道返回了未经核实的跳转 · CHANNEL-ROUTE。请重新检查。");
                break;
        }
        RefreshButtons();
    }

    private async void OnNavigationCompleted(WebView2 browser, CoreWebView2 core, CoreWebView2NavigationCompletedEventArgs args)
    {
        if (!OwnsBrowser(browser)) return;
        if (_transfer is { } transfer)
        {
            if (transfer.Gate.NavigationId == args.NavigationId && transfer.Operation is null
                && (args.IsSuccess || args.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled))
                transfer.Completion.TrySetResult(false);
            return;
        }
        var httpStatus = ReadNavigationHttpStatus(args);
        var webError = args.WebErrorStatus;
        var result = _navigation.Complete(core.Source, args.NavigationId, args.IsSuccess,
            webError == CoreWebView2WebErrorStatus.OperationCanceled, httpStatus);
        switch (result)
        {
            case S5QaUpdateNavigationResult.ReadManifest:
                await ReadManifestAsync(browser, core, args.NavigationId);
                break;
            case S5QaUpdateNavigationResult.RecheckChannel:
                NavigateToManifest();
                break;
            case S5QaUpdateNavigationResult.AuthPage:
                SetStatus("请在 GitHub 页面继续登录。如要求二次验证，请在页面内完成。");
                break;
            case S5QaUpdateNavigationResult.AuthNetwork:
                SetStatus(webError == CoreWebView2WebErrorStatus.Unknown
                    ? "GitHub 登录页面未完成加载 · AUTH-LOAD。可重新登录或检查更新。"
                    : "GitHub 登录页面连接失败 · AUTH-NETWORK。请检查网络后重试。");
                break;
            case S5QaUpdateNavigationResult.AuthHttp:
                SetStatus($"GitHub 登录页面返回 HTTP {httpStatus} · AUTH-HTTP。请查看 GitHub 页面中的提示。");
                break;
            case S5QaUpdateNavigationResult.AuthCanceled:
                SetStatus("GitHub 登录导航已中止 · AUTH-CANCELED。可重新登录或检查更新。");
                break;
            case S5QaUpdateNavigationResult.ChannelNetwork:
                SetChannelCheckStatus(webError == CoreWebView2WebErrorStatus.Unknown
                    ? "更新频道未完成加载 · CHANNEL-LOAD。请重新检查。"
                    : "更新频道连接失败 · CHANNEL-NETWORK。请检查网络后重试。");
                break;
            case S5QaUpdateNavigationResult.ChannelAccess:
                SetChannelCheckStatus($"本次无法读取私有更新频道 · CHANNEL-ACCESS · HTTP {httpStatus}。请确认当前 GitHub 账号和访问权限。");
                break;
            case S5QaUpdateNavigationResult.ChannelCanceled:
                SetChannelCheckStatus("更新频道导航已中止 · CHANNEL-CANCELED。请重新检查。");
                break;
            case S5QaUpdateNavigationResult.UnverifiedSource:
                SetChannelCheckStatus("未能核对导航返回的页面 · NAVIGATION-SOURCE。可重新检查更新。");
                break;
        }
    }

    private static int ReadNavigationHttpStatus(CoreWebView2NavigationCompletedEventArgs args)
    {
        // Older WebView2 runtimes may not implement the extended event args.
        try
        {
            var status = args.HttpStatusCode;
            return status is >= 100 and <= 599 ? status : 0;
        }
        catch { return 0; }
    }

    private async Task ReadManifestAsync(WebView2 browser, CoreWebView2 core, ulong navigationId)
    {
        if (_busy || _manifestRead is not null || !OwnsManifestRead(browser, core, navigationId) || _currentBundle is not { } current) return;
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(_lifetime.Token);
        _manifestRead = deadline;
        RefreshButtons();
        try
        {
            deadline.CancelAfter(TimeSpan.FromSeconds(8));
            var script = S5GitHubChannelSource.BuildReadScript();
            S5GitHubChannelPage page;
            do
            {
                var result = await core.ExecuteScriptAsync(script).AsTask().WaitAsync(deadline.Token);
                if (!OwnsManifestRead(browser, core, navigationId)) return;
                page = S5GitHubChannelSource.ReadPageResult(result);
                if (page.State == S5GitHubChannelPageState.Pending) await Task.Delay(250, deadline.Token);
            } while (page.State == S5GitHubChannelPageState.Pending && OwnsManifestRead(browser, core, navigationId));
            if (!OwnsManifestRead(browser, core, navigationId)) return;
            if (page.ManifestText is not { } manifestText)
            {
                SetChannelCheckStatus(page.State == S5GitHubChannelPageState.SignInRequired
                    ? "请先登录有权访问私有更新频道的 GitHub 账号。"
                    : "更新频道未返回可验证的清单。请确认访问权限，再选择检查更新重试。");
                return;
            }
            var manifest = S5QaUpdateVerifier.ParseManifest(manifestText);
            var decision = S5QaUpdateVerifier.Evaluate(manifest, current, S5QaUpdateVerifier.ReadStamp(_qaRoot));
            if (decision == S5QaUpdateDecision.Current)
            {
                SetStatus("当前已安装频道中的版本。");
                return;
            }
            _candidate = manifest;
            SetStatus($"可更新到 {manifest.Version} · {manifest.SourceCommit[..12]} · {manifest.Bytes / (1024.0 * 1024.0):F1} MB。点击后下载并核对安装包，保存本机更改后退出。安装后将以离线模式重新打开 S5，继续使用现有测试资料。");
        }
        catch (OperationCanceledException) when (!OwnsManifestRead(browser, core, navigationId)) { }
        catch (S5QaUpdateException error) { if (OwnsManifestRead(browser, core, navigationId)) SetStatus(VerificationMessage(error.Code)); }
        catch { if (OwnsManifestRead(browser, core, navigationId)) SetChannelCheckStatus("本次更新检查未完成 · CHANNEL-READ。请重新检查。"); }
        finally
        {
            if (ReferenceEquals(_manifestRead, deadline)) _manifestRead = null;
            RefreshButtons();
        }
    }

    private bool OwnsManifestRead(WebView2 browser, CoreWebView2 core, ulong navigationId)
        => OwnsBrowser(browser) && _navigation.OwnsManifest(navigationId) && S5GitHubChannelSource.IsManifestUri(core.Source);

    private void InvalidateManifest()
    {
        _candidate = null;
        var read = _manifestRead;
        _manifestRead = null;
        read?.Cancel();
    }

    private async Task DownloadAndInstallAsync()
    {
        if (!_browserReady || _busy || _closed || _candidate is not { } manifest || _browser is not { CoreWebView2: { } core } browser
            || !S5GitHubChannelSource.IsManifestUri(core.Source)) return;
        _busy = true;
        RefreshButtons();
        try
        {
            using var staging = S5QaUpdateStaging.Create(_qaRoot);
            var transfer = new Transfer(manifest, staging.InstallerPath);
            _transfer = transfer;
            SetStatus("正在从 GitHub 下载已验证更新渠道的安装包…");
            try
            {
                core.Navigate(manifest.AssetUri.AbsoluteUri);
                var downloaded = await transfer.Completion.Task.WaitAsync(TimeSpan.FromMinutes(8), _lifetime.Token);
                if (!OwnsBrowser(browser)) return;
                if (!downloaded)
                {
                    SetStatus("GitHub 未完成下载安装包。请确认账号有权下载该私有版本，然后重试。");
                    return;
                }
            }
            finally
            {
                _transfer = null;
                CancelTransfer(transfer);
            }
            SetStatus("下载完成，正在核对安装包大小和 SHA-256…");
            var verified = await S5QaUpdateVerifier.VerifyDownloadAsync(staging, manifest, _lifetime.Token);
            if (!OwnsBrowser(browser)) return;
            SetStatus("正在保存本机更改并准备安装…");
            await _install(verified, _lifetime.Token);
        }
        catch (OperationCanceledException) when (_closed) { }
        catch (TimeoutException) { if (OwnsBrowser(browser)) SetStatus("等待下载安装包超时。请检查网络后重试。"); }
        catch (S5QaUpdateException error) { if (OwnsBrowser(browser)) SetStatus(VerificationMessage(error.Code)); }
        catch (S5QaUpdateShutdownException error) { if (OwnsBrowser(browser)) SetStatus(error.Message); }
        catch { if (OwnsBrowser(browser)) SetStatus("更新未启动。请重新检查或使用已验证的 S5 安装包。"); }
        finally
        {
            _busy = false;
            RefreshButtons();
        }
    }

    private void OnDownloadStarting(CoreWebView2 core, CoreWebView2DownloadStartingEventArgs args)
    {
        args.Handled = true;
        var operation = args.DownloadOperation;
        if (_closed || _transfer is not { Operation: null } transfer || !transfer.Gate.AcceptDownload(operation.Uri))
        {
            args.Cancel = true;
            return;
        }
        try
        {
            S5QaRuntime.RequireOwnedPath(transfer.InstallerPath);
            if (File.Exists(transfer.InstallerPath) || Directory.Exists(transfer.InstallerPath)
                || (operation.TotalBytesToReceive >= 0 && operation.TotalBytesToReceive != transfer.Manifest.Bytes))
            {
                args.Cancel = true;
                transfer.Completion.TrySetResult(false);
                return;
            }
            args.ResultFilePath = transfer.InstallerPath;
            transfer.Operation = operation;
            operation.StateChanged += (_, _) =>
            {
                if (operation.State == CoreWebView2DownloadState.Completed)
                    transfer.Completion.TrySetResult(operation.BytesReceived == transfer.Manifest.Bytes);
                else if (operation.State == CoreWebView2DownloadState.Interrupted) transfer.Completion.TrySetResult(false);
            };
            operation.BytesReceivedChanged += (_, _) =>
            {
                if (operation.BytesReceived > transfer.Manifest.Bytes)
                {
                    transfer.Completion.TrySetResult(false);
                    CancelTransfer(transfer);
                }
                else if (_transfer == transfer)
                    SetStatus($"正在下载安装包 · {100 * operation.BytesReceived / transfer.Manifest.Bytes}%");
            };
        }
        catch
        {
            args.Cancel = true;
            transfer.Completion.TrySetResult(false);
        }
    }

    private static void CancelTransfer(Transfer transfer)
    {
        try { if (transfer.Operation is { State: CoreWebView2DownloadState.InProgress } operation) operation.Cancel(); }
        catch { }
    }

    private void OnClosed(object sender, WindowEventArgs args)
    {
        _closed = true;
        _lifetime.Cancel();
        if (_transfer is { } transfer) CancelTransfer(transfer);
        RetireBrowser();
    }

    private void SetStatus(string message)
    {
        if (_closed) return;
        _status.Text = message;
        RefreshButtons();
    }

    private void SetChannelCheckStatus(string message) => SetStatus(_navigation.IsAuthPathRecheck
        ? message + "GitHub 登录可能还需要完成验证。若仍无法读取频道，可点“用系统浏览器下载 S5”，使用有访问权限的账号查看私有更新。"
        : message);

    private void RefreshButtons()
    {
        if (_closed) return;
        var ready = _browserReady && !_busy && !_initializing && _manifestRead is null;
        _signIn.IsEnabled = ready;
        _check.IsEnabled = ready;
        _download.IsEnabled = ready && _candidate is not null && S5GitHubChannelSource.IsManifestUri(_browser?.CoreWebView2?.Source);
        _retry.Visibility = _startupFailed ? Visibility.Visible : Visibility.Collapsed;
        _retry.IsEnabled = _startupFailed && !_busy && !_initializing;
        _manualDownload.IsEnabled = !_busy;
    }

    private static string VerificationMessage(string code) => code switch
    {
        "channel-downgrade" => "频道版本早于已安装或已接受的测试版本，更新已停止。",
        "installed-bundle-unverified" => "无法核对当前 S5 的安装版本。请用已验证的 S5 安装包完成一次覆盖更新。",
        "installer-hash-mismatch" or "installer-size-mismatch" => "安装包完整性核对失败，未启动安装。请重新检查更新。",
        "installer-start-failed" => "无法启动已核对的安装进程。请重新检查或使用已验证的 S5 安装包。",
        _ => "更新来源、安装版本或文件校验未通过，未启动安装。",
    };
}

internal sealed class S5QaUpdateShutdownException(string message) : InvalidOperationException(message);
#endif
