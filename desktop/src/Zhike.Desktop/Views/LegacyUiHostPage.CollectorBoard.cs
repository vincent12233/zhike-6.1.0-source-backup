using System.Text.Json;
using Microsoft.UI.Xaml;
using Microsoft.UI.Xaml.Controls;
using Zhike.Desktop.Services;

namespace Zhike.Desktop.Views;

public sealed partial class LegacyUiHostPage
{
    private sealed record CollectorTile(Grid Card, Grid Surface, TextBlock Name, TextBlock Status, Button Action);
    private readonly Dictionary<string, CollectorTile> _collectorTiles = new(StringComparer.OrdinalIgnoreCase);
    private readonly HashSet<string> _collectorMembershipBusy = new(StringComparer.OrdinalIgnoreCase);
    private bool _collectorBoardPage;
    private string _collectorBoardAccount = "";
    private long _collectorBoardRevision;
    private long _collectorBoardPageEpoch;

    private void SetCollectorBoardPage(bool visible, string selected)
    {
        if (_collectorBoardPage == visible && (!visible || selected == _collectorBoardAccount)) return;
        if (_collectorBoardPage != visible) ++_collectorBoardPageEpoch;
        _collectorBoardPage = visible;
        _collectorBoardAccount = selected;
        var revision = ++_collectorBoardRevision;
        ParkCollectorBoard();
        if (visible) _ = LoadCollectorBoardAsync(revision);
        SyncPooledWsPresentation();
    }

    private void ApplyCollectorBoardBounds(JsonElement payload)
    {
        if (!_collectorBoardPage || !payload.TryGetProperty("bounds", out var bounds) || bounds.ValueKind != JsonValueKind.Object
            || !bounds.TryGetProperty("collectorBoard", out var area) || area.ValueKind != JsonValueKind.Object
            || !bounds.TryGetProperty("viewportWidth", out var vw) || !bounds.TryGetProperty("viewportHeight", out var vh)
            || !vw.TryGetDouble(out var width) || !vh.TryGetDouble(out var height) || width <= 0 || height <= 0)
        {
            ParkCollectorBoard();
            return;
        }
        double Value(string name) => area.TryGetProperty(name, out var v) && v.TryGetDouble(out var n) && double.IsFinite(n) ? n : 0;
        var sx=WebViewHost.ActualWidth/width;
        var sy=WebViewHost.ActualHeight/height;
        var left=Value("left"); var top=Value("top"); var right=Value("right"); var bottom=Value("bottom");
        if (right<=left || bottom<=top || sx<=0 || sy<=0 || Value("w")<=0 || Value("h")<=0)
        {
            ParkCollectorBoard();
            return;
        }
        CollectorBoard.Margin = new Thickness(Value("x")*sx, Value("y")*sy, 0, 0);
        CollectorBoard.Width=Value("w")*sx;
        CollectorBoard.Height=Value("h")*sy;
        CollectorBoard.Clip=new Microsoft.UI.Xaml.Media.RectangleGeometry { Rect=new Windows.Foundation.Rect((left-Value("x"))*sx,(top-Value("y"))*sy,(right-left)*sx,(bottom-top)*sy) };
        CollectorBoard.IsEnabled = true;
        CollectorBoard.Opacity = 1;
        CollectorBoard.IsHitTestVisible = true;
        CollectorBoard.Visibility=Visibility.Visible;
    }

    private async Task LoadCollectorBoardAsync(long revision)
    {
        if (_api is null) return;
        try
        {
            var accounts = await _api.GetWsAccountsAsync(CancellationToken.None);
            if (!_collectorBoardPage || revision != _collectorBoardRevision || accounts is null) return;
            var enabled = accounts.Where(a => a.Enabled && a.Purpose == WsAccountPurpose.Ordinary).ToArray();
            foreach (var stale in _collectorTiles.Keys.Except(enabled.Select(a => a.Id), StringComparer.OrdinalIgnoreCase).ToArray())
            {
                CollectorTiles.Children.Remove(_collectorTiles[stale].Card);
                _collectorTiles.Remove(stale);
            }
            var restoreMenu = new MenuFlyout();
            var index = 0;
            foreach (var account in enabled)
            {
                var tile = GetOrCreateCollectorTile(account.Id);
                tile.Name.Text = account.DisplayName;
                bool removed = _wsAccountStore.IsCollectorRemoved(account.Id);
                tile.Card.Visibility = removed ? Visibility.Collapsed : Visibility.Visible;
                if (removed)
                {
                    var restore = new MenuFlyoutItem { Text = account.DisplayName };
                    restore.Click += async (_, _) => await ChangeCollectorMembershipAsync(account.Id, false);
                    restoreMenu.Items.Add(restore);
                    continue;
                }
                if (CollectorTiles.RowDefinitions.Count <= index)
                    CollectorTiles.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
                Grid.SetRow(tile.Card, index++);
            }
            while (CollectorTiles.RowDefinitions.Count > index)
                CollectorTiles.RowDefinitions.RemoveAt(CollectorTiles.RowDefinitions.Count - 1);
            RestoreCollectorButton.Flyout = restoreMenu;
            RestoreCollectorButton.Visibility = restoreMenu.Items.Count == 0 ? Visibility.Collapsed : Visibility.Visible;
            SyncPooledWsPresentation();
        }
        catch (Exception e) { System.Diagnostics.Debug.WriteLine($"Collector board: {e.GetType().Name}"); }
    }

    private async Task ChangeCollectorMembershipAsync(string id, bool remove)
    {
        if (!_collectorBoardPage || !_collectorTiles.TryGetValue(id, out var tile) || !_collectorMembershipBusy.Add(id)) return;
        tile.Card.IsHitTestVisible = false;
        try
        {
            if (remove && App.WsService.TryGetSession(id, out var session) && session?.CollectorView is not null
                && session.CollectorState is not ("paused" or "not-started"))
            {
                var paused = await HandleCollectorActionAsync("collector-board", id, "pause-collector", null, "", CancellationToken.None);
                if (!paused.Ok) { tile.Status.Text = "暂停失败，请重试移除"; return; }
            }
            _wsAccountStore.SetCollectorRemoved(id, remove);
            await LoadCollectorBoardAsync(++_collectorBoardRevision);
        }
        catch (Exception e)
        {
            tile.Status.Text = "未能更新采集窗口，请重试";
            System.Diagnostics.Debug.WriteLine($"Collector membership: {e.GetType().Name}");
        }
        finally { _collectorMembershipBusy.Remove(id); tile.Card.IsHitTestVisible = true; }
    }

    private void ParkCollectorBoard()
    {
        CollectorBoard.IsHitTestVisible = false;
        CollectorBoard.IsEnabled = false;
        CollectorBoard.Opacity = 0;
        // Keep the attached browser viewports measured for background work.
        if (double.IsNaN(CollectorBoard.Width)) CollectorBoard.Width = 1280;
        if (double.IsNaN(CollectorBoard.Height)) CollectorBoard.Height = 800;
        CollectorBoard.Visibility = _collectorTiles.Count == 0 ? Visibility.Collapsed : Visibility.Visible;
    }

    private CollectorTile GetOrCreateCollectorTile(string id)
    {
        if (_collectorTiles.TryGetValue(id, out var existing)) return existing;
        var tile = CreateCollectorTile(id);
        if (_wsAccountStore.IsCollectorRemoved(id)) tile.Card.Visibility = Visibility.Collapsed;
        _collectorTiles.Add(id, tile);
        CollectorTiles.Children.Add(tile.Card);
        if (!_collectorBoardPage) ParkCollectorBoard();
        return tile;
    }

    private CollectorTile CreateCollectorTile(string id)
    {
        var card = new Grid
        {
            Height = 500, Padding = new Thickness(12), RowSpacing = 10,
            BorderThickness = new Thickness(1), CornerRadius = new CornerRadius(12),
            BorderBrush = Application.Current.Resources["ZhikeLineBrush"] as Microsoft.UI.Xaml.Media.Brush,
            Background = Application.Current.Resources["ZhikeSurfaceBrush"] as Microsoft.UI.Xaml.Media.Brush,
        };
        card.RowDefinitions.Add(new RowDefinition { Height = GridLength.Auto });
        card.RowDefinitions.Add(new RowDefinition());
        var heading = new Grid { ColumnSpacing = 8 };
        heading.ColumnDefinitions.Add(new ColumnDefinition());
        heading.ColumnDefinitions.Add(new ColumnDefinition { Width = GridLength.Auto });
        var name = new TextBlock { FontSize = 16, FontWeight = Microsoft.UI.Text.FontWeights.SemiBold,
            TextTrimming = TextTrimming.CharacterEllipsis };
        var status = new TextBlock { Text = "待登录", FontSize = 12 };
        var labels = new StackPanel { Spacing = 2, VerticalAlignment = VerticalAlignment.Center };
        labels.Children.Add(name);
        labels.Children.Add(status);
        heading.Children.Add(labels);
        var action = new Button { Content = "采集登录", VerticalAlignment = VerticalAlignment.Center };
#if S5_QA_ISOLATED
        if (!S5QaRuntime.LiveWhatsAppAllowed) { status.Text = "离线验收"; action.IsEnabled = false; }
#endif
        var remove = new Button { Content = "移除", VerticalAlignment = VerticalAlignment.Center };
        var confirm = new MenuFlyoutItem { Text = "停止采集并移除此窗口" };
        confirm.Click += async (_, _) => await ChangeCollectorMembershipAsync(id, true);
        var menu = new MenuFlyout();
        menu.Items.Add(confirm);
        remove.Flyout = menu;
        var controls = new StackPanel { Orientation = Orientation.Horizontal, Spacing = 8 };
        controls.Children.Add(action);
        controls.Children.Add(remove);
        Grid.SetColumn(controls, 1);
        heading.Children.Add(controls);
        var surface = new Grid
        {
            Background = Application.Current.Resources["ZhikeSurfaceMutedBrush"] as Microsoft.UI.Xaml.Media.Brush,
            CornerRadius = new CornerRadius(8),
        };
        surface.Children.Add(new TextBlock
        {
            Text = "在此窗口扫码登录", FontSize = 14,
            HorizontalAlignment = HorizontalAlignment.Center, VerticalAlignment = VerticalAlignment.Center,
            IsHitTestVisible = false,
        });
        Grid.SetRow(surface, 1);
        card.Children.Add(heading);
        card.Children.Add(surface);
        action.Click += async (_, _) =>
        {
            action.IsEnabled = false;
            try
            {
                if (App.WsService.TryGetSession(id, out var session) && session?.CollectorState is ("running" or "reconnecting"))
                {
                    var result = await HandleCollectorActionAsync("collector-board", id, "pause-collector", null, "", CancellationToken.None);
                    if (!result.Ok) status.Text = "暂停失败";
                }
                else await StartBoardSessionAsync(id, CancellationToken.None);
            }
            catch (Exception e) { status.Text = e is WsOpenContextChangedException ? "页面已切换" : "后台连接失败"; }
            finally { action.IsEnabled = true; }
        };
        return new(card, surface, name, status, action);
    }

    private void SetReadVisitStatus(WsWebViewSession session, WebView2 view, WsCaptureProducer producer, string status)
    {
        if (!CaptureProducerCurrent(session, view, producer)) return;
        producer.ReadVisitStatus = status;
        if (_collectorTiles.TryGetValue(session.AccountId, out var tile)) tile.Status.Text = status;
    }

    private void PresentBoardCollector(WsWebViewSession session, WebView2 view)
    {
        if (!_collectorTiles.TryGetValue(session.AccountId, out var tile)) return;
        var state = session.CollectorState;
        tile.Status.Text = state switch { "running" => _wsCaptureProducers.GetValueOrDefault(view)?.ReadVisitStatus ?? "正在检查会话列表", "reconnecting" => "等待连接恢复", "paused" => "已暂停", "error" => "连接异常", "awaiting-login" or "login-visible" => "等待扫码", _ => "待登录" };
        tile.Action.Content = state switch { "running" or "reconnecting" => "暂停", "paused" => "继续采集", "error" => "重试连接", _ => "采集登录" };
        view.Visibility = Visibility.Visible;
        view.Opacity = 1;
        view.IsHitTestVisible = view.IsTabStop = _collectorBoardPage && _hostWindowRenderable && state is ("awaiting-login" or "login-visible");
    }

    private async Task StartBoardSessionAsync(string id, CancellationToken cancellationToken)
    {
#if STAGE51_ISOLATED_UI
        await Task.CompletedTask;
        throw new InvalidOperationException("此预览未启用真实连接。");
#else
#if S5_QA_ISOLATED
        if (!S5QaRuntime.LiveWhatsAppAllowed) throw new InvalidOperationException("当前验收会话未启用真实连接。");
#endif
        var epoch = _collectorBoardPageEpoch;
        bool Current() => _collectorBoardPage && epoch == _collectorBoardPageEpoch && !_collectorMembershipBusy.Contains(id) && !_wsAccountStore.IsCollectorRemoved(id);
        if (!Current() || await ConfirmWsAccountPurposeAsync(id, cancellationToken) != WsAccountPurpose.Ordinary || !Current())
            throw new WsOpenContextChangedException();
        BindWsRuntime();
        var session = await App.WsService.AcquireCollectorAsync(id, Current, cancellationToken);
        var view = session.CollectorView ?? throw new WsOpenContextChangedException();
        var gate = _wsCollectorGates[view];
        await gate.WaitAsync(cancellationToken);
        try
        {
            if (!Current() || !App.WsSessions.IsCurrent(id, session.Generation, view)) throw new WsOpenContextChangedException();
            await EnsureWsCollectorInitializedAsync(session, cancellationToken, Current);
            if (!Current() || !App.WsSessions.IsCurrent(id, session.Generation, view)) throw new WsOpenContextChangedException();
            if (session.CollectorState != "running") PublishCollectorState(session, "awaiting-login");
            SyncPooledWsPresentation();
        }
        finally { gate.Release(); }
#endif
    }

    private async Task<BridgeResponse> OpenBoardCollectorAsync(string requestId, string id, CancellationToken cancellationToken)
    {
        await StartBoardSessionAsync(id, cancellationToken);
        return BridgeResponse.Success(requestId, DesktopBridgeService.CurrentVersion,
            JsonSerializer.SerializeToElement(new { accountId = id, collectorState = App.WsService.TryGetSession(id, out var s) ? s?.CollectorState : null }));
    }
}
