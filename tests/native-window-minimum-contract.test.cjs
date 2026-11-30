'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const desktop = path.join(__dirname, '../desktop/src/Zhike.Desktop');
const read = filename => fs.readFileSync(path.join(desktop, filename), 'utf8').replace(/\r\n/g, '\n');
const markup = read('MainWindow.xaml');
const source = read('MainWindow.xaml.cs');

function method(name) {
  const start = source.indexOf(name + '\n    {');
  assert.ok(start >= 0, 'Missing native sizing method ' + name);
  return source.slice(start, source.indexOf('\n    }', start) + 6);
}

test('the shared WinUI executable manifest opts into PerMonitorV2 before window creation', () => {
  const project = read('Zhike.Desktop.csproj');
  assert.match(project, /<ApplicationManifest>app\.manifest<\/ApplicationManifest>/);
  const manifest = read('app.manifest');
  const application = manifest.match(/<application xmlns="urn:schemas-microsoft-com:asm\.v3">([\s\S]*?)<\/application>/);
  assert.ok(application, 'Windows process DPI awareness belongs under the asm.v3 application element');
  assert.match(application[1], /<windowsSettings>\s*<dpiAwareness xmlns="http:\/\/schemas\.microsoft\.com\/SMI\/2016\/WindowsSettings">PerMonitorV2<\/dpiAwareness>\s*<\/windowsSettings>/);
});

test('native tracking minima translate the existing XAML client minima into outer window pixels', () => {
  const scope = markup.match(/x:Name="RootShell"\s+MinWidth="(\d+)"\s+MinHeight="(\d+)"/);
  assert.ok(scope);
  const [, width, height] = scope.map(Number);
  const sizing = method('MinimumWindowSize(AppWindow window)');
  assert.match(sizing, /scale = CurrentRasterizationScale\(\)/);
  assert.match(sizing, /outer = window\.Size/);
  assert.match(sizing, /client = window\.ClientSize/);
  assert.match(sizing, /frameWidth = client\.Width > 0 \? Math\.Max\(0, outer\.Width - client\.Width\) : 0/);
  assert.match(sizing, /frameHeight = client\.Height > 0 \? Math\.Max\(0, outer\.Height - client\.Height\) : 0/);
  assert.match(sizing, /Math\.Ceiling\(RootShell\.MinWidth \* scale\) \+ frameWidth/);
  assert.match(sizing, /Math\.Ceiling\(RootShell\.MinHeight \* scale\) \+ frameHeight/);
  const setTracking = method('ApplyMinimumWindowSize(AppWindow? window)');
  assert.match(setTracking, /if \(presenter\.PreferredMinimumWidth != minimum\.Width\) presenter\.PreferredMinimumWidth = minimum\.Width/);
  assert.match(setTracking, /if \(presenter\.PreferredMinimumHeight != minimum\.Height\) presenter\.PreferredMinimumHeight = minimum\.Height/);
  const examples = [
    [1, [820, 540]], [1.25, [1025, 675]], [1.5, [1230, 810]], [2, [1640, 1080]],
  ];
  for (const [scale, expected] of examples) assert.deepEqual([Math.ceil(width * scale), Math.ceil(height * scale)], expected);
  assert.ok(942 < Math.ceil(width * 1.25), 'Reported outer width was already smaller than the required client area');
});

test('initial native size, XAML DPI changes and presenter changes share the same calculation', () => {
  assert.match(method('SetBrandTitle()'), /ApplyMinimumWindowSize\(_appWindow\)/);
  assert.match(method('CurrentRasterizationScale()'), /RootShell\.XamlRoot is \{ RasterizationScale: > 0 \} root\) return root\.RasterizationScale/);
  assert.match(method('CurrentRasterizationScale()'), /GetDpiForWindow\(WindowNative\.GetWindowHandle\(this\)\)[\s\S]*dpi \/ 96d/);
  assert.match(source, /RootShell\.Loaded \+= OnShellLoaded/);
  assert.match(method('OnShellLoaded(object sender, RoutedEventArgs args)'), /root\.Changed \+= OnSizingRootChanged/);
  assert.match(source, /OnSizingRootChanged\(XamlRoot sender, XamlRootChangedEventArgs args\)\s*=> ApplyMinimumWindowSize\(_appWindow\)/);
  assert.match(method('OnAppWindowChanged(AppWindow sender, AppWindowChangedEventArgs args)'), /if \(args\.DidPresenterChange\) ApplyMinimumWindowSize\(sender\)/);
  const close = method('OnClosed(object sender, WindowEventArgs args)');
  assert.match(close, /RootShell\.Loaded -= OnShellLoaded/);
  assert.match(close, /_sizingRoot\.Changed -= OnSizingRootChanged/);
});

test('saved physical bounds clamp to the same native minimum when the work area can accommodate it', () => {
  const restore = method('RestoreLayoutAsync()');
  assert.match(restore, /minimum = MinimumWindowSize\(_appWindow\)/);
  assert.match(restore, /if \(work\.Width < minimum\.Width \|\| work\.Height < minimum\.Height\) return/);
  assert.match(restore, /Math\.Clamp\(Math\.Round\(saved\.Width\), minimum\.Width, work\.Width\)/);
  assert.match(restore, /Math\.Clamp\(Math\.Round\(saved\.Height\), minimum\.Height, work\.Height\)/);
  assert.doesNotMatch(restore, /saved\.Width < 820|saved\.Height < 540/);
  assert.match(restore, /_appWindow\.MoveAndResize/);
});

test('normal native close awaits the owned service shutdown while its window is alive', () => {
  const closing = method('OnAppWindowClosing(AppWindow sender, AppWindowClosingEventArgs args)');
  assert.match(closing, /args\.Cancel = true;[\s\S]*if \(_flushBeforeCloseInProgress\) return;[\s\S]*_flushBeforeCloseInProgress = true;[\s\S]*FlushThenCloseAsync\(\)/);
  const close = method('FlushThenCloseAsync()');
  assert.match(close, /await host\.FlushBeforeCloseAsync\(snapshot: true\)[\s\S]*finally[\s\S]*await App\.StopLocalServiceAsync\(\)\.WaitAsync\(TimeSpan\.FromSeconds\(\d+\)\);[\s\S]*catch \(Exception error\)[\s\S]*_allowCloseAfterFlush = true;[\s\S]*_flushBeforeCloseInProgress = false;[\s\S]*DispatcherQueue\.TryEnqueue\(Close\)/);
  assert.equal(close.match(/_flushBeforeCloseInProgress = false/g)?.length, 1, 'A second Close cannot overlap the pending service shutdown');
  assert.match(method('OnClosed(object sender, WindowEventArgs args)'), /if \(_allowCloseAfterFlush\) return;[\s\S]*finally \{ await App\.StopLocalServiceAsync\(\); \}/, 'Forced closure retains best-effort cleanup');

  const app = read('App.xaml.cs');
  const [stop, ensure, recover] = app.split(/public static async Task(?:<LocalServiceInfo>)? (?:StopLocalServiceAsync|EnsureLocalServiceAsync|RecoverLocalServiceAsync)\(/).slice(1);
  assert.match(stop, /_localServiceStopping = true;[\s\S]*await LocalServiceRecoveryGate\.WaitAsync\(\)[\s\S]*await LocalService\.StopAsync\(\)[\s\S]*finally \{ LocalServiceRecoveryGate\.Release\(\); \}/);
  for (const entry of [ensure, recover]) assert.match(entry, /await LocalServiceRecoveryGate\.WaitAsync\(cancellationToken\);\s*try\s*\{\s*if \(_localServiceStopping\) throw[\s\S]*LocalService\.StartAsync/);
});

test('an S5 update can start only after the current workbench acknowledges a flush and owned services stop', () => {
  const update = method('InstallS5UpdateAsync(S5QaVerifiedUpdate update, CancellationToken cancellationToken)');
  assert.match(update, /_flushBeforeCloseInProgress = true;\s*ContentFrame\.IsEnabled = false/);
  assert.match(update, /if \(!await host\.FlushBeforeCloseAsync\(snapshot: true, requireAcknowledgement: true\)\)\s*throw new S5QaUpdateShutdownException[\s\S]*await App\.StopLocalServiceForS5UpdateAsync\(stopBudget\.Token\);[\s\S]*await S5QaUpdateVerifier\.LaunchVerifiedAsync\(update, cancellationToken\)/);
  assert.match(update, /catch[\s\S]*await App\.RestoreLocalServiceAfterS5UpdateFailureAsync[\s\S]*ContentFrame\.IsEnabled = true;\s*_flushBeforeCloseInProgress = false;[\s\S]*throw;[\s\S]*_allowCloseAfterFlush = true;[\s\S]*DispatcherQueue\.TryEnqueue\(Close\)/);
  const host = read('Views/LegacyUiHostPage.xaml.cs');
  assert.match(host, /if \(webView\?\.CoreWebView2 is not \{ \} core\) return !requireAcknowledgement;/);
  assert.match(host, /requireAcknowledgement \? "false" : "true"[\s\S]*shellGeneration != Volatile\.Read\(ref _shellDocumentGeneration\)[\s\S]*!IsWorkbenchDocument\(core\.Source\)\)\) return false;/);
  const app = read('App.xaml.cs');
  const start = app.indexOf('internal static async Task StopLocalServiceForS5UpdateAsync');
  const strictStop = app.slice(start, app.indexOf('internal static async Task RestoreLocalServiceAfterS5UpdateFailureAsync', start));
  assert.match(strictStop, /await LocalServiceRecoveryGate\.WaitAsync\(cancellationToken\)[\s\S]*_localServiceStopping = true;[\s\S]*await LocalService\.StopAsync\(cancellationToken\)/);
  assert.doesNotMatch(strictStop, /catch/);
});

test('the native updater is opened only by the trusted empty workbench request and uses an independent browser', () => {
  const host = read('Views/LegacyUiHostPage.xaml.cs');
  const updater = read('Views/S5QaUpdateWindow.cs');
  assert.match(host, /#if S5_QA_ISOLATED\s*if \(!S5QaRuntime\.CustomerWorkspaceEnabled\)\s*await core\.AddScriptToExecuteOnDocumentCreatedAsync\("""\s*if \(window === window\.top && location\.origin === 'https:\/\/zhike\.local' && location\.pathname === '\/index\.html'\)/);
  assert.match(host, /if \(method == "s5-update" && !IsWorkbenchDocument\(args\.Source\)\) return;/);
  assert.match(host, /private BridgeResponse OpenS5UpdateWindow[\s\S]*?#if S5_QA_ISOLATED\s*if \(payload\.ValueKind == JsonValueKind\.Object && !payload\.EnumerateObject\(\)\.Any\(\)\)[\s\S]*?#endif\s*return BridgeResponse\.Failure\([^\n]*"S5_UPDATE_UNAVAILABLE"/);
  assert.match(updater, /^#if S5_QA_ISOLATED[\s\S]*?WebViewProfileService\.PrepareS5QaProfileDirectory\(Path\.Combine\(_qaRoot, "update-webview2"\), createDirectory: true\)[\s\S]*?CoreWebView2Environment\.CreateWithOptionsAsync\(null, profile,[\s\S]*?core\.Settings\.IsWebMessageEnabled = false;\s*core\.Settings\.AreHostObjectsAllowed = false;/);
  assert.doesNotMatch(updater, /CookieManager|WebMessageReceived|AddHostObject|SetVirtualHostNameToFolderMapping|Process\.Start/);
  assert.match(updater, /transfer\.Gate\.AcceptNavigation\(args\.Uri, args\.NavigationId, args\.IsRedirected\)/);
  assert.match(updater, /!transfer\.Gate\.AcceptDownload\(operation\.Uri\)[\s\S]*args\.ResultFilePath = transfer\.InstallerPath/);
  assert.match(updater, /await S5QaUpdateVerifier\.VerifyDownloadAsync\(staging, manifest, _lifetime\.Token\)[\s\S]*if \(!OwnsBrowser\(browser\)\) return;[\s\S]*await _install\(verified, _lifetime\.Token\)/);
});

test('a failed S5 updater can retry with a fresh attached controller and the same isolated folder', () => {
  const updater = read('Views/S5QaUpdateWindow.cs');
  const profile = read('Services/WebViewProfileService.cs');
  assert.match(profile, /PrepareS5QaProfileDirectory[\s\S]*?RequireOwnedPath\(profilePath\);\s*S5QaRuntime\.ValidateOwnedTree\(profilePath\);\s*if \(createDirectory\) Directory\.CreateDirectory\(profilePath\);/);
  assert.match(profile, /RequireS5QaEnvironmentDirectory\(CoreWebView2Environment environment, string profilePath\)[\s\S]*?RequireOwnedPath\(environment\.UserDataFolder\), profilePath, StringComparison\.OrdinalIgnoreCase/);
  const initialization = updater.slice(updater.indexOf('private async Task InitializeAsync()'), updater.indexOf('private async Task AttachBrowserAsync'));
  assert.match(initialization, /if \(_closed \|\| _initializing \|\| _busy \|\| _browserReady\) return;\s*_initializing = true/);
  assert.match(initialization, /RequireS5QaEnvironmentDirectory\(environment, profile\);[\s\S]*?var browser = new WebView2\(\);[\s\S]*?await AttachBrowserAsync\(browser, deadline\.Token\);[\s\S]*?browser\.IsLoaded[\s\S]*?await browser\.EnsureCoreWebView2Async\(environment\)[\s\S]*?RequireS5QaEnvironmentDirectory\(core\.Environment, profile\);[\s\S]*?ConfigureBrowser\(browser, core\);\s*_browserReady = true;/);
  assert.doesNotMatch(updater, /ValidateOwnedTree/);
  assert.match(updater, /browser\.Loaded \+= OnLoaded;[\s\S]*?_browserHost\.Children\.Add\(browser\);[\s\S]*?loaded\.Task\.WaitAsync\(cancellationToken\)/);
  assert.match(initialization, /catch \(Exception error\)\s*\{\s*RetireBrowser\(\);[\s\S]*?StartupStage\(stage\)[\s\S]*?error\.HResult;[\s\S]*?0x\{hresult:X8\}/);
  assert.doesNotMatch(initialization, /error\.Message|error\.ToString\(/);
  assert.match(updater, /SetAutomationId\(_retry, "S5UpdateBrowserRetry"\)/);
  assert.match(updater, /_retry\.Click \+= async \(_, _\) => await InitializeAsync\(\);/);
  assert.match(updater, /_retry\.IsEnabled = _startupFailed && !_busy && !_initializing;/);
  assert.match(updater, /OwnsBrowser\(WebView2 browser\) => !_closed && _browserReady && ReferenceEquals\(_browser, browser\);/);
});
