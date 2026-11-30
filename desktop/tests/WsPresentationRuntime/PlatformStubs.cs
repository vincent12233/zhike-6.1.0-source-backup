// These are value-only adapters for XAML and the session owner. The actual
// visibility, opacity, bounds and account decisions are extracted unchanged
// from LegacyUiHostPage.xaml.cs at each test invocation.
using System.Collections.ObjectModel;
using Zhike.Desktop.Services;

enum Visibility { Visible, Collapsed }
sealed class XamlRoot { public double RasterizationScale { get; set; } = 1; }
class FrameworkElement
{
    public object? Parent { get; internal set; }
    public Visibility Visibility { get; set; } = Visibility.Visible;
    public bool IsHitTestVisible { get; set; }
    public double Opacity { get; set; } = 1;
    public double Width { get; set; } = double.NaN;
    public double Height { get; set; } = double.NaN;
    public double ActualWidth { get; set; }
    public double ActualHeight { get; set; }
    public XamlRoot? XamlRoot { get; set; } = new();
    internal int ZIndex { get; set; }
    internal double Left { get; set; }
    internal double Top { get; set; }
}
class Panel : FrameworkElement
{
    public ElementCollection Children { get; }
    public Panel() => Children = new(this);
}
sealed class ElementCollection(Panel owner) : Collection<FrameworkElement>
{
    protected override void InsertItem(int index, FrameworkElement item)
    {
        if (item.Parent is not null) throw new InvalidOperationException("Element already has a parent.");
        base.InsertItem(index, item); item.Parent = owner;
    }
    protected override void RemoveItem(int index) { this[index].Parent = null; base.RemoveItem(index); }
}
sealed class Grid : Panel { }
sealed class Border : FrameworkElement { }
sealed class Canvas : Panel
{
    public static void SetZIndex(FrameworkElement element, int value) => element.ZIndex = value;
    public static int GetZIndex(FrameworkElement element) => element.ZIndex;
    public static void SetLeft(FrameworkElement element, double value) => element.Left = value;
    public static void SetTop(FrameworkElement element, double value) => element.Top = value;
}
sealed class WebView2 : FrameworkElement
{
    public bool IsTabStop { get; set; } = true;
    public CoreWebView2? CoreWebView2 { get; set; } = new();
    public Uri? Source { get; set; } = new("about:blank");
    public bool Closed { get; private set; }
    public void Close() { Closed = true; CoreWebView2 = null; }

}
sealed class CoreWebView2
{
    public string Source { get; init; } = "https://zhike.local/index.html?desktop=1";
    public List<string> Scripts { get; } = [];
    public Task<string>? ScriptResult { get; set; }
    public ValueTask<string> ExecuteScriptAsync(string script)
    {
        Scripts.Add(script);
        return new(ScriptResult ?? Task.FromResult("null"));
    }
}
sealed class CoreWebView2NavigationStartingEventArgs(string uri, ulong navigationId)
{
    public string Uri { get; } = uri;
    public ulong NavigationId { get; } = navigationId;
    public bool Cancel { get; set; }
}
sealed record CoreWebView2NavigationCompletedEventArgs(ulong NavigationId, bool IsSuccess, string WebErrorStatus);
sealed record CoreWebView2ProcessFailedEventArgs(string ProcessFailedKind);
enum InfoBarSeverity { Informational }
sealed class InfoBar { public InfoBarSeverity Severity { get; set; } public bool IsOpen { get; set; } }
sealed record HostStartupStatus(string Stage);
sealed class FixtureTile
{
    public Grid Surface { get; } = new();
    public FixtureLabel Status { get; } = new();
    public FixtureLabel Action { get; } = new();
    public FixtureTile(WebView2? view)
    {
        if (view is not null) Surface.Children.Add(view);
    }
}
sealed class FixtureLabel
{
    public string Text { get; set; } = "";
    public string Content { get; set; } = "";
}
sealed class FixtureTiles
{
    public bool TryGetValue(string id, out FixtureTile tile)
    {
        tile = App.WsService.Stored.FirstOrDefault(session => session.AccountId == id)?.BoardTile!;
        return tile is not null;
    }
}
sealed record Session(string AccountId, long Generation, WebView2 View, WebView2? CollectorView = null, string Purpose = "ordinary")
{
    public FixtureTile? BoardTile { get; } = Purpose == "ordinary" ? new FixtureTile(CollectorView) : null;
    public bool IsReady => View.CoreWebView2 is not null;
    public string CollectorState { get; set; } = "running";
}
static class S5QaRuntime
{
    public static bool LiveWhatsAppAllowed { get; set; } = true;
    public static string MapDataPath(string _) => throw new InvalidOperationException("Presentation tests must not access an account store.");
}
sealed class Runtime
{
    public string? ForegroundAccountId { get; private set; }
    public Runtime Snapshot() => this;
    public void SetForegroundAccount(string? account) => ForegroundAccountId = account;
}
sealed record WsAccountOpenRequest(string Purpose, string AccountId, long Sequence);
sealed class SessionOwner
{
    public List<Session> Stored { get; } = [];
    public WsAccountOpenRequest? OpenRequest { get; set; }
    public bool IsCurrent(WsAccountOpenRequest request) => request == OpenRequest;
    private readonly Dictionary<string, string> _selected = [];
    public string SelectedAccountId(string purpose) => _selected.GetValueOrDefault(purpose, string.Empty);
    public Session? SelectedSession(string purpose)
        => Stored.FirstOrDefault(session => session.AccountId == SelectedAccountId(purpose) && session.Purpose == purpose);
    public void Select(string account, string purpose = WsAccountPurpose.Ordinary) => _selected[purpose] = account;
    public IReadOnlyList<Session> Sessions() => Stored;
    public bool IsCurrent(string account, long generation, WebView2 view) => Stored.Any(session =>
        session.AccountId == account && session.Generation == generation
        && (ReferenceEquals(session.View, view) || ReferenceEquals(session.CollectorView, view)));
    public bool TryGetSession(string account, out Session? session)
    {
        session = Stored.FirstOrDefault(item => item.AccountId == account); return session is not null;
    }
    public void HideForeground() => App.WsRuntime.SetForegroundAccount(null);
}
sealed class MainWindow
{
    public bool RouteActive { get; private set; }
    public void NotifyWorkspaceRouteVisibility(object host, bool active) => RouteActive = active;
}
sealed class SendGuard
{
    public int Invalidations { get; private set; }
    public void Invalidate() => Invalidations++;
}
static class App
{
    public static SessionOwner WsService { get; private set; } = new();
    public static SessionOwner WsSessions => WsService;
    public static Runtime WsRuntime { get; private set; } = new();
    public static MainWindow? MainWindowInstance { get; private set; } = new();
    public static void Reset() { WsService = new(); WsRuntime = new(); MainWindowInstance = new(); }
}
