using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.RegularExpressions;
using FlaUI.Core.AutomationElements;
using FlaUI.Core.Conditions;
using FlaUI.Core.Definitions;
using FlaUI.Core.Exceptions;
using FlaUI.Core.Input;
using FlaUI.Core.Patterns;
using FlaUI.UIA3;

internal static class Program
{
    private const string UpdateTitle = "知客 S5 QA · 更新";
    private const string UpdateEntry = "检查 S5 更新";
    private const string WorkspaceTitlePrefix = "WS 工作台 · ";
    private const string SignInId = "S5UpdateGitHubSignIn";
    private const string CheckId = "S5UpdateCheck";
    private const string InstallId = "S5UpdateInstall";
    private const string RetryId = "S5UpdateBrowserRetry";
    private const string StatusId = "S5UpdateBrowserStatus";
    private const string InstalledBuildId = "S5UpdateInstalledBuild";
    private const string ManualDownloadId = "S5UpdateManualDownload";
    private static readonly string[] UpdateControlIds = [SignInId, CheckId, InstallId, RetryId, StatusId, InstalledBuildId, ManualDownloadId];
    private static readonly long Started = Stopwatch.GetTimestamp();

    [DllImport("user32.dll")]
    private static extern uint GetWindowThreadProcessId(IntPtr handle, out uint processId);

    [DllImport("user32.dll")]
    private static extern IntPtr WindowFromPoint(Point point);

    [DllImport("user32.dll")]
    private static extern IntPtr GetAncestor(IntPtr window, uint flags);

    [STAThread]
    private static int Main(string[] args)
    {
        if (!OperatingSystem.IsWindows() || !Environment.UserInteractive ||
            Environment.GetEnvironmentVariable("GITHUB_ACTIONS") != "true" ||
            Environment.GetEnvironmentVariable("RUNNER_ENVIRONMENT") != "github-hosted")
        {
            return Report("NotTested", "interactive-disposable-windows-required");
        }

        try
        {
            using var current = Process.GetCurrentProcess();
            if (current.SessionId == 0) return Report("NotTested", "interactive-desktop-required");
            if (args.Length is < 3 or > 5 || !int.TryParse(args[0], NumberStyles.None, CultureInfo.InvariantCulture, out var pid) ||
                !long.TryParse(args[1], NumberStyles.None, CultureInfo.InvariantCulture, out var startTicks))
            {
                return Report("Failed", "invalid-process-identity");
            }

            var workspace = Environment.GetEnvironmentVariable("GITHUB_WORKSPACE");
            if (string.IsNullOrWhiteSpace(workspace)) return Report("Failed", "missing-runner-workspace");
            var work = Path.GetFullPath(Path.Combine(workspace, "work")) + Path.DirectorySeparatorChar;
            var expectedExe = Path.GetFullPath(args[2]);
            var mode = args.Length >= 4 ? args[3] : "window";
            if (mode is not ("window" or "s5-update" or "s5-update-profile-conflict" or "s5-update-retry" or "production-no-update"))
                return Report("Failed", "invalid-probe-mode");
            var updateHandle = 0L;
            if (mode == "s5-update-retry"
                ? args.Length != 5 || !long.TryParse(args[4], NumberStyles.None, CultureInfo.InvariantCulture, out updateHandle) || updateHandle <= 0
                : args.Length > 4)
                return Report("Failed", "invalid-update-window-identity");
            var expectedQa = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "Programs", "ZhikeS5Qa", "Zhike.S5.Acceptance.exe");
            var allowedPath = mode.StartsWith("s5-update", StringComparison.Ordinal)
                ? string.Equals(expectedExe, expectedQa, StringComparison.OrdinalIgnoreCase)
                : expectedExe.StartsWith(work, StringComparison.OrdinalIgnoreCase)
                    && string.Equals(Path.GetFileName(expectedExe), "Zhike.Desktop.exe", StringComparison.OrdinalIgnoreCase);
            if (!allowedPath)
            {
                return Report("Failed", "invalid-installed-executable");
            }

            using var process = Process.GetProcessById(pid);
            if (process.HasExited || process.SessionId != current.SessionId ||
                process.StartTime.ToUniversalTime().Ticks != startTicks ||
                !string.Equals(process.MainModule?.FileName, expectedExe, StringComparison.OrdinalIgnoreCase))
            {
                return Report("Failed", "installed-process-mismatch");
            }

            var s5Update = mode.StartsWith("s5-update", StringComparison.Ordinal);
            var expectedBuild = s5Update ? ReadExpectedInstalledBuild(expectedExe) : null;
            if (s5Update && expectedBuild is null) return Report("Failed", "s5-update-installed-build-metadata-unavailable");
            using var automation = new UIA3Automation();
            if (mode == "s5-update-retry") return RetryUpdateBrowser(automation, pid, new IntPtr(updateHandle), expectedBuild!);

            process.Refresh();
            var handle = process.MainWindowHandle;
            if (handle == IntPtr.Zero) return Report("Failed", "missing-main-window");
            var homeTitle = WaitFor(() => FindMainWindow(automation, handle, pid)?.Title);
            if (homeTitle is null) return Report("Failed", "main-window-not-projected");

            return mode == "window" ? Report("Passed", "native-window-visible")
                : VerifyUpdateEntry(automation, handle, pid, mode, homeTitle, expectedBuild);
        }
        catch (Exception error)
        {
            return Report("Failed", "uia3-error", error.GetType().Name);
        }
    }

    private static string? ReadExpectedInstalledBuild(string executable)
    {
        try
        {
            var manifest = Path.Combine(Path.GetDirectoryName(executable)!, "bundle-manifest.json");
            using var file = File.OpenRead(manifest);
            if (file.Length is < 1 or > 4 * 1024 * 1024) return null;
            using var json = JsonDocument.Parse(file);
            var root = json.RootElement;
            if (root.ValueKind != JsonValueKind.Object
                || !root.TryGetProperty("version", out var versionField) || versionField.ValueKind != JsonValueKind.String
                || !root.TryGetProperty("sourceCommit", out var commitField) || commitField.ValueKind != JsonValueKind.String) return null;
            var version = versionField.GetString()!;
            var commit = commitField.GetString()!;
            if (!Regex.IsMatch(version, @"\A[0-9]{1,5}\.[0-9]{1,5}\.[0-9]{1,5}\z")
                || !Regex.IsMatch(commit, @"\A[0-9a-f]{40}\z")) return null;
            return $"当前 S5 安装版本 · {version} · {commit[..12]}";
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or JsonException)
        {
            return null;
        }
    }

    private static Window? FindMainWindow(UIA3Automation automation, IntPtr handle, int owner, string? homeTitle = null)
    {
        if (!IsOwnedWindowHandle(handle, owner)) return null;
        var window = automation.FromHandle(handle);
        return window.ControlType == ControlType.Window && window.Properties.NativeWindowHandle.Value == handle &&
            MatchesMainWindowTitle(window.Name, homeTitle) && IsVisibleOwned(window, owner)
            ? window.AsWindow() : null;
    }

    private static bool MatchesMainWindowTitle(string title, string? homeTitle) => homeTitle is null
        ? title.StartsWith("知客 ", StringComparison.Ordinal)
        : string.Equals(title, homeTitle, StringComparison.Ordinal) ||
            string.Equals(title, WorkspaceTitlePrefix + homeTitle, StringComparison.Ordinal);

    private static int VerifyUpdateEntry(UIA3Automation automation, IntPtr handle, int owner, string mode, string homeTitle, string? expectedBuild)
    {
        var expectUpdate = expectedBuild is not null;
        T? ReadMain<T>(Func<Window, T?> read) where T : class =>
            FindMainWindow(automation, handle, owner, homeTitle) is { } window ? read(window) : null;
        var focused = WaitFor(() => ReadMain(window =>
        {
            window.Focus();
            return window;
        }));
        if (focused is null) return Report("Failed", "ws-main-window-not-focusable");
        if (ClickFixedControl(() => ReadMain(FindWorkspaceSwitcherEntry)) is { } switchFailure)
            return Report("Failed", "ws-navigation-unavailable", switchFailure);

        var settings = WaitFor(() => ReadMain(FindWorkspaceSettings));
        if (settings is null) return Report("Failed", "ws-settings-unavailable");
        var requested = TryNavigateToSettings(automation, handle, settings, preferInvoke: false);
        var ready = WaitFor(() => ReadMain(window => FindSettingsPageAction(window, expectUpdate)), 5);
        if (ready is null && WaitFor(() => ReadMain(FindWorkspaceSettings), 5) is { } refreshed)
        {
            requested |= TryNavigateToSettings(automation, handle, refreshed, preferInvoke: true);
            ready = WaitFor(() => ReadMain(window => FindSettingsPageAction(window, expectUpdate)), 6);
        }
        if (ready is null) return Report("Failed", requested ? "ws-settings-not-rendered" : "ws-settings-not-actionable");
        var startupDialog = WaitFor(() => new Observation<bool>(FindUpdateWindow(automation, owner) is not null), 5);
        if (startupDialog is null) return Report("Failed", "update-startup-window-not-observable");
        if (startupDialog.Value) return Report("Failed", "update-opened-without-action");
        if (expectedBuild is null)
        {
            var actionPresent = WaitFor(() => ReadMain(window => new Observation<bool>(
                window.FindAllDescendants(cf => cf.ByControlType(ControlType.Button).And(cf.ByName(UpdateEntry))).Length > 0)), 5);
            if (actionPresent is null) return Report("Failed", "production-update-entry-not-observable");
            return !actionPresent.Value
                ? Report("Passed", "production-update-entry-disabled") : Report("Failed", "production-update-entry-present");
        }
        if (ClickFixedControl(() => ReadMain(window => FindVisibleButton(window, UpdateEntry))) is { } updateFailure)
            return Report("Failed", "s5-update-entry-unavailable", updateFailure);
        var updater = WaitFor(() => FindUpdateWindow(automation, owner) is { } window
            ? new Observation<IntPtr>(window.Properties.NativeWindowHandle.Value) : null);
        if (updater is null) return Report("Failed", "s5-update-window-unavailable");
        return VerifyUpdateBrowser(automation, owner, updater.Value, expectedBuild,
            expectProfileConflict: mode == "s5-update-profile-conflict");
    }

    // The switcher and update action are fixed, uniquely named controls in the
    // verified main window. WebView2 can project their child document through a
    // different UIA provider than FromPoint. Use the control's own clickable
    // point, then require the destination page/window in VerifyUpdateEntry.
    private static string? ClickFixedControl(Func<AutomationElement?> find)
    {
        var reason = "NoUniqueVisibleButton";
        var point = WaitFor(() =>
        {
            reason = "NoUniqueVisibleButton";
            if (find() is not { } button) return null;
            if (!button.Properties.IsEnabled.Value)
            {
                reason = "ButtonDisabled";
                return null;
            }
            reason = "NoClickablePoint";
            return button.TryGetClickablePoint(out var target) ? new Observation<Point>(target) : null;
        });
        if (point is null) return reason;
        Mouse.Click(point.Value);
        return null;
    }

    private static bool ClickProjectedButton(UIA3Automation automation, IntPtr main, AutomationElement button)
    {
        if (!button.TryGetClickablePoint(out var point) || GetAncestor(WindowFromPoint(point), 2 /* GA_ROOT */) != main)
            return false;
        // A scrolled-out button can still project screen coordinates over the
        // footer. Its text or icon may own the point, but another button may not.
        var walker = automation.TreeWalkerFactory.GetRawViewWalker();
        var hit = automation.FromPoint(point);
        for (var depth = 0; hit is not null && depth < 16; depth++)
        {
            if (automation.Compare(hit, button))
            {
                Mouse.Click(point);
                return true;
            }
            if (hit.Properties.NativeWindowHandle.ValueOrDefault == main) break;
            hit = walker.GetParent(hit);
        }
        return false;
    }

    private static int RetryUpdateBrowser(UIA3Automation automation, int owner, IntPtr expectedHandle, string expectedBuild)
    {
        UpdateControls? observed = null;
        var windowProjected = false;
        var invoke = WaitFor<IInvokePattern>(() =>
        {
            if (FindVerifiedUpdateHandle(automation, owner, expectedHandle) is not { } updater) return null;
            windowProjected = true;
            observed = ObserveUpdateControls(automation, updater, owner, expectedBuild);
            return observed.ProfileConflict && observed.Retry.Element is { } retry && retry.Patterns.Invoke.TryGetPattern(out var pattern)
                ? pattern : null;
        }, 6);
        if (!windowProjected) return Report("Failed", UnavailableUpdateWindow(expectedHandle, owner));
        if (invoke is null) return Report("Failed", "s5-update-retry-unavailable", controls: observed);
        try { invoke.Invoke(); }
        catch (Exception error) when (IsStaleUiaElement(error))
        {
            // The provider may have received the request before removing the retry control.
            // The verifier below requires a new ready state without invoking twice.
        }
        return VerifyUpdateBrowser(automation, owner, expectedHandle, expectedBuild, expectProfileConflict: false, afterRetry: true);
    }

    private static int VerifyUpdateBrowser(UIA3Automation automation, int owner, IntPtr expectedHandle, string expectedBuild,
        bool expectProfileConflict, bool afterRetry = false)
    {
        if (expectedHandle == IntPtr.Zero) return Report("Failed", "invalid-update-window-identity");
        UpdateControls? observed = null;
        Window? updater = null;
        var consecutiveReady = 0;
        string? staleStage = null;
        string? staleError = null;
        var terminal = WaitFor<object>(() =>
        {
            if (!IsOwnedWindowHandle(expectedHandle, owner))
            {
                updater = null;
                return new object();
            }
            staleStage = null;
            staleError = null;
            var readingStage = "s5-update-window-rebind-stale";
            try
            {
                updater = FindVerifiedUpdateHandle(automation, owner, expectedHandle);
                if (updater is null)
                {
                    consecutiveReady = 0;
                    return null;
                }
                readingStage = "s5-update-controls-observation-stale";
                observed = ObserveUpdateControls(automation, updater, owner, expectedBuild);
            }
            catch (Exception error) when (IsStaleUiaElement(error))
            {
                // WebView2 can replace accessibility elements while connecting to the window.
                staleStage = readingStage;
                staleError = error.GetType().Name;
                consecutiveReady = 0;
                return null;
            }
            consecutiveReady = observed.BrowserReady && observed.InstalledBuildVerified ? consecutiveReady + 1 : 0;
            if (observed.BrowserReady)
                return consecutiveReady >= 2 ? new object() : null;
            if (expectProfileConflict && observed.ProfileConflict && observed.InstalledBuildVerified) return new object();
            // The prior profile failure can remain temporarily observable after Invoke.
            if (!expectProfileConflict && !afterRetry && observed.FailureStage is not null)
                return new object();
            return null;
        }, seconds: 36);
        if (terminal is null && staleStage is not null)
            return Report("Failed", staleStage, staleError, controls: observed);
        if (updater is null)
            return Report("Failed", UnavailableUpdateWindow(expectedHandle, owner), controls: observed);
        if (observed is { InstalledBuildVerified: false } && (observed.BrowserReady || observed.ProfileConflict))
            return Report("Failed", "s5-update-installed-build-not-verified", controls: observed);
        if (expectProfileConflict && terminal is not null && observed?.ProfileConflict == true)
            return Report("Passed", "installed-s5-update-profile-conflict", controls: observed, windowHandle: expectedHandle);
        if (expectProfileConflict)
            return Report("Failed", "s5-update-profile-conflict-not-observed", controls: observed);
        if (terminal is null || observed?.BrowserReady != true || consecutiveReady < 2)
            return Report("Failed", observed?.FailureStage ?? "s5-update-browser-controls-not-ready", controls: observed);

        try { updater.Close(); }
        catch (Exception error) when (IsStaleUiaElement(error))
        {
            // Close may already have reached the native window.
        }
        if (WaitFor<object>(() => !IsOwnedWindowHandle(expectedHandle, owner) && FindUpdateWindow(automation, owner) is null
            ? new object() : null) is null)
            return Report("Failed", "s5-update-window-did-not-close");
        return Report("Passed", "installed-s5-update-browser-ready", controls: observed, windowHandle: expectedHandle);
    }

    private static Window? FindVerifiedUpdateHandle(UIA3Automation automation, int owner, IntPtr handle)
    {
        if (!IsOwnedWindowHandle(handle, owner)) return null;
        try
        {
            var updater = automation.FromHandle(handle);
            if (updater.ControlType == ControlType.Window && updater.Properties.NativeWindowHandle.Value == handle &&
                string.Equals(updater.Name, UpdateTitle, StringComparison.Ordinal) && IsVisibleOwned(updater, owner))
                return updater.AsWindow();
        }
        catch (Exception error) when (IsStaleUiaElement(error))
        {
            // The desktop tree may still provide the same verified native HWND.
        }
        var desktopRoot = FindUpdateWindow(automation, owner);
        return desktopRoot?.Properties.NativeWindowHandle.Value == handle ? desktopRoot : null;
    }

    private static bool IsOwnedWindowHandle(IntPtr handle, int owner) =>
        GetWindowThreadProcessId(handle, out var nativeOwner) != 0 && nativeOwner == owner;

    private static string UnavailableUpdateWindow(IntPtr handle, int owner) => IsOwnedWindowHandle(handle, owner)
        ? "s5-update-window-not-projected" : "s5-update-window-ownership-changed";

    private static UpdateControls ObserveUpdateControls(UIA3Automation automation, Window updater, int owner, string expectedBuild)
    {
        var candidates = updater.FindAllDescendants(cf => cf.ByProcessId(owner)
            .And(new OrCondition(UpdateControlIds.Select(id => cf.ByAutomationId(id)).ToArray())));
        var signIn = InspectUpdateControl(updater, candidates, SignInId, ControlType.Button, "登录 GitHub");
        var check = InspectUpdateControl(updater, candidates, CheckId, ControlType.Button, "检查更新");
        var install = InspectUpdateControl(updater, candidates, InstallId, ControlType.Button, "更新并重新打开 S5");
        var retry = InspectUpdateControl(updater, candidates, RetryId, ControlType.Button, "重试启动浏览器");
        var status = InspectUpdateControl(updater, candidates, StatusId, ControlType.Text);
        var installedBuild = InspectUpdateControl(updater, candidates, InstalledBuildId, ControlType.Text, expectedBuild);
        var manualDownload = InspectUpdateControl(updater, candidates, ManualDownloadId, ControlType.Hyperlink, "用系统浏览器下载 S5");
        var view = "window-descendants";
        if (signIn.State == "missing" || check.State == "missing" || install.State == "missing" || status.State == "missing" || installedBuild.State == "missing" || manualDownload.State == "missing")
        {
            var (raw, complete) = FindRawUpdateControls(automation, updater, owner);
            if (signIn.State == "missing") signIn = InspectUpdateControl(updater, raw, SignInId, ControlType.Button, "登录 GitHub");
            if (check.State == "missing") check = InspectUpdateControl(updater, raw, CheckId, ControlType.Button, "检查更新");
            if (install.State == "missing") install = InspectUpdateControl(updater, raw, InstallId, ControlType.Button, "更新并重新打开 S5");
            if (retry.State == "missing") retry = InspectUpdateControl(updater, raw, RetryId, ControlType.Button, "重试启动浏览器");
            if (status.State == "missing") status = InspectUpdateControl(updater, raw, StatusId, ControlType.Text);
            if (installedBuild.State == "missing") installedBuild = InspectUpdateControl(updater, raw, InstalledBuildId, ControlType.Text, expectedBuild);
            if (manualDownload.State == "missing") manualDownload = InspectUpdateControl(updater, raw, ManualDownloadId, ControlType.Hyperlink, "用系统浏览器下载 S5");
            view = complete ? (raw.Length > 0 ? "raw-view-checked" : "raw-view-empty") : "raw-view-limit";
        }
        var failure = status.Element?.Name.Trim() ?? string.Empty;
        // Keep only the known diagnostic code and HRESULT from the native text.
        var fault = Regex.Match(failure, @"\A独立更新浏览器启动失败\s*·\s*[^·\r\n]{1,80}\s*·\s*"
            + @"(?<phase>INSTALLATION|STAGING|PROFILE-PATH|ENVIRONMENT|ENVIRONMENT-SCOPE|VISUAL-ATTACH|CORE-CONNECT|CORE-SCOPE|CORE-SETTINGS)"
            + @"\s*·\s*(?<hresult>0x[0-9A-F]{8})。[^\r\n]{1,160}\z");
        var phase = fault.Success ? fault.Groups["phase"].Value : null;
        var hresult = fault.Success ? fault.Groups["hresult"].Value : null;
        if (string.Equals(failure, "独立更新浏览器连接中断 · BROWSER-PROCESS。请在本窗口重试。", StringComparison.Ordinal))
            phase = "BROWSER-PROCESS";
        var failureStage = phase switch
        {
            "BROWSER-PROCESS" => "s5-update-browser-process-failed",
            not null => "s5-update-browser-initialization-failed",
            _ => failure.Length == 0 ? ObserveLegacyUpdateFault(updater, owner) : null
        };
        var browserStatus = failure switch
        {
            "正在打开 GitHub 更新频道…" or "正在启动独立更新浏览器…" => "initializing",
            "正在检查 GitHub 私有更新频道…" => "checking-channel",
            "无法打开 GitHub 更新频道。请检查网络后重试。" or
                "无法读取更新频道。请登录有访问权限的 GitHub 账号，或检查网络后重试。" => "channel-unavailable",
            "" => status.State,
            _ => failureStage is not null ? "browser-fault" : "other-native-status"
        };
        return new(signIn, check, install, retry, installedBuild, manualDownload, view, browserStatus, failureStage, phase, hresult);
    }

    private static string? ObserveLegacyUpdateFault(Window updater, int owner)
    {
        const string legacyInitializationFailure = "无法初始化独立更新浏览器，请确认已安装 WebView2 后重试。";
        return updater.FindAllDescendants(cf => cf.ByControlType(ControlType.Text).And(cf.ByName(legacyInitializationFailure)))
            .Any(element => IsVisibleOwned(element, owner)) ? "s5-update-browser-initialization-failed" : null;
    }

    private static (AutomationElement[] Controls, bool Complete) FindRawUpdateControls(UIA3Automation automation, Window window, int owner)
    {
        var walker = automation.TreeWalkerFactory.GetRawViewWalker();
        var pending = new Queue<AutomationElement>();
        var matches = new List<AutomationElement>();
        if (walker.GetFirstChild(window) is { } first) pending.Enqueue(first);
        var inspected = 0;
        while (pending.Count > 0 && inspected++ < 64)
        {
            var element = pending.Dequeue();
            if (walker.GetNextSibling(element) is { } sibling) pending.Enqueue(sibling);
            if (element.Properties.ProcessId.ValueOrDefault != owner || element.ControlType == ControlType.Document) continue;
            if (UpdateControlIds.Contains(element.Properties.AutomationId.ValueOrDefault, StringComparer.Ordinal)) matches.Add(element);
            if (walker.GetFirstChild(element) is { } child) pending.Enqueue(child);
        }
        // A bounded traversal cannot establish uniqueness if it was cut off.
        return pending.Count == 0 ? (matches.ToArray(), true) : ([], false);
    }

    private static NativeControl InspectUpdateControl(Window window, AutomationElement[] elements, string id,
        ControlType controlType, string? name = null)
    {
        var candidates = elements.Where(element => string.Equals(element.Properties.AutomationId.ValueOrDefault, id, StringComparison.Ordinal)).ToArray();
        if (candidates.Length == 0) return new("missing");
        if (candidates.Length != 1) return new("ambiguous");
        var element = candidates[0];
        if (element.ControlType != controlType) return new("wrong-control-type");
        if (name is not null && !string.Equals(element.Name, name, StringComparison.Ordinal)) return new("name-mismatch");
        if (element.Properties.IsOffscreen.ValueOrDefault) return new("offscreen");
        var bounds = element.BoundingRectangle;
        if (bounds.IsEmpty || !window.BoundingRectangle.IntersectsWith(bounds)) return new("outside-window");
        if (controlType is not (ControlType.Button or ControlType.Hyperlink)) return new("visible", element);
        if (!element.Properties.IsEnabled.TryGetValue(out var enabled)) return new("enabled-state-unavailable");
        if (!enabled) return new("disabled", element);
        return element.Patterns.Invoke.IsSupported ? new("actionable", element) : new("invoke-unavailable");
    }

    private static bool IsVisibleOwned(AutomationElement element, int owner) =>
        element.Properties.ProcessId.Value == owner && !element.Properties.IsOffscreen.Value && !element.BoundingRectangle.IsEmpty;

    private static AutomationElement? FindWorkspaceSwitcherEntry(Window window)
    {
        var navigation = window.FindAllDescendants(cf => cf.ByName("工作台切换"));
        if (navigation.Length != 1) return null;
        var candidates = VisibleButtons(navigation[0], "WS 工作台");
        return candidates.Length == 1 ? candidates[0] : null;
    }

    private static AutomationElement? FindWorkspaceSettings(Window window)
    {
        var navigation = window.FindAllDescendants(cf => cf.ByName("WS 工作台 功能导航"));
        if (navigation.Length != 1) return null;
        var candidates = navigation[0].FindAllDescendants(cf => cf.ByControlType(ControlType.Button))
            .Where(button => button.Properties.IsEnabled.Value && Regex.Replace(button.Name, @"\s+", string.Empty) is
                ("工具与设置" or "工具与设置翻译、导入、导出与安全开关" or "工具与设置·翻译、导入、导出与安全开关")).ToArray();
        return candidates.Length == 1 ? candidates[0] : null;
    }

    private static bool TryNavigateToSettings(UIA3Automation automation, IntPtr main, AutomationElement settings, bool preferInvoke)
    {
        try
        {
            if (settings.Patterns.ScrollItem.TryGetPattern(out var scroll)) scroll.ScrollIntoView();
            else if (settings.Properties.IsKeyboardFocusable.ValueOrDefault) settings.Focus();
            if (preferInvoke && settings.Patterns.Invoke.TryGetPattern(out var invoke))
            {
                invoke.Invoke();
                return true;
            }
            return ClickProjectedButton(automation, main, settings);
        }
        catch (Exception error) when (IsStaleUiaElement(error))
        {
            // The WebView can redraw the navigation between discovery and activation.
            return false;
        }
    }

    private static AutomationElement? FindSettingsPageAction(Window window, bool expectUpdate)
    {
        // These exact buttons belong to the ordinary WS settings body. The
        // corresponding heading is not always a separate UIA element.
        return FindVisibleButton(window, "打开翻译设置") ?? (expectUpdate ? FindVisibleButton(window, UpdateEntry) : null);
    }

    private static AutomationElement? FindVisibleButton(Window window, string name)
    {
        var candidates = VisibleButtons(window, name);
        return candidates.Length == 1 ? candidates[0] : null;
    }

    private static AutomationElement[] VisibleButtons(AutomationElement scope, string name)
    {
        return scope.FindAllDescendants(cf => cf.ByControlType(ControlType.Button).And(cf.ByName(name)))
            .Where(element => !element.Properties.IsOffscreen.Value && !element.BoundingRectangle.IsEmpty).ToArray();
    }

    private static Window? FindUpdateWindow(UIA3Automation automation, int owner)
    {
        var candidates = automation.GetDesktop().FindAllChildren(cf => cf.ByControlType(ControlType.Window).And(cf.ByName(UpdateTitle)))
            .Where(element => IsVisibleOwned(element, owner)).ToArray();
        return candidates.Length == 1 ? candidates[0].AsWindow() : null;
    }

    private static T? WaitFor<T>(Func<T?> find, int seconds = 12) where T : class
    {
        var elapsed = Stopwatch.StartNew();
        // Keep the sum of sequential waits inside the runner's process timeout.
        while (elapsed.Elapsed < TimeSpan.FromSeconds(seconds) && Stopwatch.GetElapsedTime(Started) < TimeSpan.FromSeconds(108))
        {
            try
            {
                if (find() is { } result) return result;
            }
            catch (Exception error) when (IsStaleUiaElement(error))
            {
                // Reacquire the exact owned window and control on the next poll.
            }
            Thread.Sleep(150);
        }
        return null;
    }

    private static bool IsStaleUiaElement(Exception error) => error is ElementNotAvailableException ||
        error is COMException && unchecked((uint)error.HResult) == 0x80040201;

    private static int Report(string status, string stage, string? errorType = null, UpdateControls? controls = null,
        IntPtr windowHandle = default)
    {
        Console.WriteLine(JsonSerializer.Serialize(new
        {
            status, stage, errorType,
            nativeUpdateBrowserReady = status == "Passed" && controls?.BrowserReady == true,
            signInEnabled = controls?.SignInEnabled,
            checkEnabled = controls?.CheckEnabled,
            installDisabled = controls?.InstallDisabled,
            signInDisabled = controls?.SignInDisabled,
            checkDisabled = controls?.CheckDisabled,
            retryEnabled = controls?.RetryEnabled,
            installedBuildVerified = controls?.InstalledBuildVerified,
            installedBuildControl = controls?.InstalledBuild.State,
            manualDownloadControl = controls?.ManualDownload.State,
            signInControl = controls?.SignIn.State,
            checkControl = controls?.Check.State,
            installControl = controls?.Install.State,
            retryControl = controls?.Retry.State,
            lookupView = controls?.LookupView,
            browserStatus = controls?.BrowserStatus,
            failureStage = controls?.FailureStage,
            browserPhase = controls?.FailurePhase,
            browserHresult = controls?.Hresult,
            windowHandle = windowHandle != IntPtr.Zero ? windowHandle.ToInt64().ToString(CultureInfo.InvariantCulture) : null
        }));
        return status == "Passed" ? 0 : 1;
    }

    private sealed record NativeControl(string State, AutomationElement? Element = null);
    private sealed record Observation<T>(T Value);

    private sealed record UpdateControls(NativeControl SignIn, NativeControl Check, NativeControl Install, NativeControl Retry, NativeControl InstalledBuild, NativeControl ManualDownload,
        string LookupView, string BrowserStatus, string? FailureStage, string? FailurePhase, string? Hresult)
    {
        public bool SignInEnabled => SignIn.State == "actionable";
        public bool CheckEnabled => Check.State == "actionable";
        public bool InstallDisabled => Install.State == "disabled";
        public bool SignInDisabled => SignIn.State == "disabled";
        public bool CheckDisabled => Check.State == "disabled";
        public bool RetryEnabled => Retry.State == "actionable";
        public bool InstalledBuildVerified => InstalledBuild.State == "visible";
        public bool BrowserReady => FailureStage is null && SignInEnabled && CheckEnabled && InstallDisabled && !RetryEnabled && ManualDownload.State == "actionable";
        public bool ProfileConflict => FailureStage == "s5-update-browser-initialization-failed" && FailurePhase == "PROFILE-PATH" &&
            Hresult is not null && RetryEnabled && SignInDisabled && CheckDisabled && InstallDisabled && ManualDownload.State == "actionable";
    }
}
