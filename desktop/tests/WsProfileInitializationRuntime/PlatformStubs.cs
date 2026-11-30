using Microsoft.Web.WebView2.Core;

namespace Microsoft.Web.WebView2.Core
{
    public sealed class CoreWebView2EnvironmentOptions;
    public sealed class CoreWebView2Environment(string userDataFolder)
    {
        public string UserDataFolder { get; } = userDataFolder;
        public static Task<CoreWebView2Environment> CreateWithOptionsAsync(string? executable, string folder, CoreWebView2EnvironmentOptions options)
            => Task.FromResult(new CoreWebView2Environment(folder));
        public CoreWebView2ControllerOptions CreateCoreWebView2ControllerOptions() => new();
    }
    public sealed class CoreWebView2ControllerOptions
    {
        public string ProfileName { get; set; } = string.Empty;
        public bool IsInPrivateModeEnabled { get; set; } = true;
    }
    public sealed record CoreWebView2Profile(string ProfileName, bool IsInPrivateModeEnabled);
    public sealed record CoreWebView2(CoreWebView2Profile Profile);
}

namespace Microsoft.UI.Xaml.Controls
{
    public sealed class WebView2
    {
        public CoreWebView2? CoreWebView2 { get; private set; }
        public CoreWebView2Environment? Environment { get; private set; }
        public CoreWebView2ControllerOptions? ControllerOptions { get; private set; }
        public CoreWebView2Profile? OverrideProfile { get; init; }
        public SyntheticAsyncAction EnsureCoreWebView2Async(CoreWebView2Environment environment, CoreWebView2ControllerOptions? options = null)
        {
            Environment = environment;
            ControllerOptions = options;
            CoreWebView2 = new(OverrideProfile ?? new(options?.ProfileName ?? "Default", options?.IsInPrivateModeEnabled ?? false));
            return new SyntheticAsyncAction(Task.CompletedTask);
        }
    }

    // Matches the WinRT action conversion used by WinUI's EnsureCoreWebView2Async.
    public sealed class SyntheticAsyncAction(Task operation)
    {
        public Task AsTask() => operation;
    }
}
