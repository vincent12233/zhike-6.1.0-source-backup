using Microsoft.UI.Dispatching;
using System.Collections.Concurrent;

namespace Zhike.Desktop.Services;

public sealed record WsAccountOpenRequest(string Purpose, string AccountId, long Sequence);

public sealed class WsOpenContextChangedException()
    : InvalidOperationException("WS 工作区或账号已切换，请在当前页面重试。")
{ }

/// <summary>
/// Process-level owner of the finite WebView session pool and its scheduler.
/// A XAML host supplies only UI-thread factories/heartbeat adapters; account
/// selection, foreground protection, LRU rotation and lifetime live here.
/// </summary>
public sealed class WsRuntimeService
{
    private sealed record AccountSelection(string AccountId, long Generation);

    private readonly WsRuntimeCoordinator _coordinator;
    private readonly WsWebViewSessionPool _pool;
    private readonly ConcurrentDictionary<(long Generation, bool Collector), byte> _activeHeartbeats = new();
    private Func<string, long, CancellationToken, Task<WsWebViewSessionRegistration>>? _factory;
    private Func<string, long, CancellationToken, Task<WsWebViewSessionRegistration>>? _collectorFactory;
    private Func<WsWebViewSession, bool, CancellationToken, Task>? _heartbeat;
    private Func<CancellationToken, Task>? _flush;
    private DispatcherQueueTimer? _timer;
    private readonly ConcurrentDictionary<string, WsAccountOpenRequest> _openRequests = new(StringComparer.Ordinal);
    private readonly ConcurrentDictionary<string, long> _collectorOpenRequests = new(StringComparer.OrdinalIgnoreCase);
    private readonly ConcurrentDictionary<string, AccountSelection> _selectedAccounts = new(StringComparer.Ordinal);
    private long _openSequence;

    public WsRuntimeService(WsRuntimeCoordinator coordinator, WsWebViewSessionPool pool)
    {
        _coordinator = coordinator ?? throw new ArgumentNullException(nameof(coordinator));
        _pool = pool ?? throw new ArgumentNullException(nameof(pool));
    }

    public string SelectedAccountId(string purpose) => _selectedAccounts.GetValueOrDefault(purpose)?.AccountId ?? string.Empty;
    public WsWebViewSession? SelectedSession(string purpose)
        => _selectedAccounts.TryGetValue(purpose, out var selected) && _pool.TryGet(selected.AccountId, out var session)
            && session?.Generation == selected.Generation && session.Purpose == purpose ? session : null;

    public WsAccountOpenRequest BeginAccountOpen(string purpose, string accountId)
    {
        if (!WsAccountPurpose.IsSupported(purpose)) throw new ArgumentOutOfRangeException(nameof(purpose));
        var request = new WsAccountOpenRequest(purpose, accountId, Interlocked.Increment(ref _openSequence));
        _openRequests[purpose] = request;
        return request;
    }

    public bool IsCurrent(WsAccountOpenRequest request) => _openRequests.GetValueOrDefault(request.Purpose) == request;

    public void CancelPendingAccountOpen(string accountId)
    {
        _collectorOpenRequests.TryRemove(accountId, out _);
        foreach (var request in _openRequests)
            if (string.Equals(request.Value.AccountId, accountId, StringComparison.OrdinalIgnoreCase))
                _openRequests.TryRemove(request);
    }

    public event EventHandler? SessionsChanged;

    public bool SetCollectorState(string accountId, string state)
    {
        if (state is not ("not-started" or "awaiting-login" or "login-visible" or "running" or "reconnecting" or "paused" or "error"))
            throw new ArgumentOutOfRangeException(nameof(state));
        if (!_pool.TryGet(accountId, out var session) || session is null) return false;
        if (string.Equals(session.CollectorState, state, StringComparison.Ordinal)) return true;
        session.CollectorState = state;
        session.CollectorStateRevision++;
        SessionsChanged?.Invoke(this, EventArgs.Empty);
        return true;
    }

    public void BindHost(
        DispatcherQueue dispatcher,
        Func<string, long, CancellationToken, Task<WsWebViewSessionRegistration>> factory,
        Func<WsWebViewSession, bool, CancellationToken, Task> heartbeat,
        Func<CancellationToken, Task> flush,
        Func<string, long, CancellationToken, Task<WsWebViewSessionRegistration>>? collectorFactory = null)
    {
        ArgumentNullException.ThrowIfNull(dispatcher);
        _factory = factory ?? throw new ArgumentNullException(nameof(factory));
        _collectorFactory = collectorFactory;
        _heartbeat = heartbeat ?? throw new ArgumentNullException(nameof(heartbeat));
        _flush = flush ?? throw new ArgumentNullException(nameof(flush));
        if (_timer is not null) return;
        _timer = dispatcher.CreateTimer();
        _timer.Interval = TimeSpan.FromSeconds(10);
        // DispatcherQueueTimer has an async-void event surface. Never allow a
        // transient WebView/service exception to escape the event handler and
        // tear down the dispatcher pump (which used to look like periodic WS
        // flicker or a frozen workbench).
        _timer.Tick += async (_, _) =>
        {
            try { await TickAsync(); }
            catch (OperationCanceledException) { }
            catch (Exception error)
            {
                System.Diagnostics.Debug.WriteLine($"WS runtime tick failed: {error.GetType().Name}: {error.Message}");
            }
        };
        _timer.Start();
    }

    public async Task<WsWebViewSessionAcquireResult> ShowAccountAsync(string accountId, CancellationToken cancellationToken = default,
        string purpose = WsAccountPurpose.Ordinary, WsAccountOpenRequest? request = null, Func<bool>? presentationCurrent = null)
    {
#if S5_QA_ISOLATED
        if (!S5QaRuntime.LiveWhatsAppAllowed) throw new InvalidOperationException("S5 QA 离线模式未授权真实 WS。");
#endif
        var factory = _factory ?? throw new InvalidOperationException("WS runtime host is not bound.");
        request ??= BeginAccountOpen(purpose, accountId);
        if (request.Purpose != purpose || !string.Equals(request.AccountId, accountId, StringComparison.OrdinalIgnoreCase))
            throw new WsOpenContextChangedException();
        bool CanPublish() => IsCurrent(request) && (presentationCurrent?.Invoke() ?? true);
        var otherPurpose = purpose == WsAccountPurpose.Ordinary ? WsAccountPurpose.GroupMonitor : WsAccountPurpose.Ordinary;
        var result = await _pool.GetOrCreateAsync(accountId, factory, cancellationToken, CanPublish, SelectedAccountId(otherPurpose), retainExisting: true);
        if (!CanPublish() || result.Session.Purpose != purpose) throw new WsOpenContextChangedException();
        if (purpose == WsAccountPurpose.Ordinary && result.Session.PrepareForeground is { } prepare)
        {
            await prepare(cancellationToken);
            if (!CanPublish() || !_pool.IsCurrent(accountId, result.Session.Generation)) throw new WsOpenContextChangedException();
        }
        _coordinator.RegisterAccount(accountId, accountId, WsAccountRuntimeState.Connecting);
        // An explicit Close WS disables background recreation. Opening the
        // same account is the equally explicit resume boundary.
        _coordinator.SetAccountEnabled(accountId, true);
        if (purpose == WsAccountPurpose.Ordinary && (result.Created || result.Session.View.Source is null))
        {
#if STAGE51_ISOLATED_UI
            // This build has no WS authorization. A local blank entry is
            // not a failed network login and must not enter recovery.
            result.Session.View.Source = new Uri("about:blank");
#else
            result.Session.View.Source = new Uri("https://web.whatsapp.com/");
#endif
        }
        _selectedAccounts[purpose] = new AccountSelection(result.Session.AccountId, result.Session.Generation);
        SessionsChanged?.Invoke(this, EventArgs.Empty);
        return result;
    }

    public void HideForeground()
    {
        _coordinator.SetForegroundAccount(null);
        SessionsChanged?.Invoke(this, EventArgs.Empty);
    }

    public async Task<WsWebViewSession> AcquireCollectorAsync(string accountId, Func<bool> current, CancellationToken cancellationToken)
    {
        var factory = _collectorFactory ?? throw new InvalidOperationException("采集宿主尚未就绪。");
        var sequence = Interlocked.Increment(ref _openSequence);
        _collectorOpenRequests[accountId] = sequence;
        bool CanPublish() => _collectorOpenRequests.GetValueOrDefault(accountId) == sequence && current();
        try
        {
            var acquired = await _pool.GetOrCreateAsync(accountId, factory, cancellationToken, CanPublish,
                SelectedAccountId(WsAccountPurpose.Ordinary), retainExisting: true);
            if (!CanPublish() || acquired.Session.Purpose != WsAccountPurpose.Ordinary) throw new WsOpenContextChangedException();
            _coordinator.RegisterAccount(accountId, accountId, WsAccountRuntimeState.Connecting);
            _coordinator.SetAccountEnabled(accountId, true);
            return acquired.Session;
        }
        finally { _collectorOpenRequests.TryRemove(new KeyValuePair<string, long>(accountId, sequence)); }
    }

    public async Task<bool> CloseAccountAsync(string accountId, CancellationToken cancellationToken = default, bool cancelPendingOpen = true)
    {
        if (cancelPendingOpen) CancelPendingAccountOpen(accountId);
        _pool.TryGet(accountId, out var closing);
        var selections = _selectedAccounts.Where(item =>
            string.Equals(item.Value.AccountId, accountId, StringComparison.OrdinalIgnoreCase)).ToArray();
        // Disable before releasing the WebView so the next scheduler tick
        // cannot immediately lease and recreate an account the user just
        // closed. HideForeground is the non-destructive route-change path.
        _coordinator.SetAccountEnabled(accountId, false);
        if (string.Equals(_coordinator.Snapshot().ForegroundAccountId, accountId, StringComparison.OrdinalIgnoreCase))
            _coordinator.SetForegroundAccount(null);
        var removed = closing is not null && await _pool.RemoveAsync(accountId, cancellationToken, closing.Generation);
        foreach (var selection in selections) _selectedAccounts.TryRemove(selection);
        if (removed) SessionsChanged?.Invoke(this, EventArgs.Empty);
        return removed;
    }

    public async Task TickAsync(CancellationToken cancellationToken = default)
    {
#if STAGE51_ISOLATED_UI
        // The native UI acceptance process never drives a WhatsApp collector.
        await Task.CompletedTask;
        return;
#else
        var heartbeat = _heartbeat;
        if (heartbeat is null) return;
        var enabled = _coordinator.Snapshot().Accounts.Where(account => account.Enabled)
            .Select(account => account.AccountId).ToHashSet(StringComparer.OrdinalIgnoreCase);
        var tasks = new List<Task>();
        foreach (var session in _pool.Sessions())
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (!enabled.Contains(session.AccountId)) continue;
            if (session.Purpose == WsAccountPurpose.Ordinary && session.View.Source is not null && session.IsReady)
                tasks.Add(RunHeartbeatAsync(session, false, heartbeat, cancellationToken));
            if (session.IsCollectorReady && session.CollectorHeartbeatEnabled
                && _pool.IsCurrent(session.AccountId, session.Generation, session.CollectorView))
                tasks.Add(RunHeartbeatAsync(session, true, heartbeat, cancellationToken));
        }
        if (_flush is not null) tasks.Add(_flush(cancellationToken));
        await Task.WhenAll(tasks);
#endif
    }

    public async Task ShutdownAsync(CancellationToken cancellationToken = default)
    {
        _collectorOpenRequests.Clear();
        _openRequests.Clear();
        _timer?.Stop();
        _timer = null;
        _coordinator.SetForegroundAccount(null);
        await _pool.ReleaseAllAsync(cancellationToken);
        _selectedAccounts.Clear();
        SessionsChanged?.Invoke(this, EventArgs.Empty);
    }

    public void Abort()
    {
        _collectorOpenRequests.Clear();
        _openRequests.Clear();
        _timer?.Stop();
        _timer = null;
        _coordinator.SetForegroundAccount(null);
        _pool.ReleaseAll();
        _selectedAccounts.Clear();
        SessionsChanged?.Invoke(this, EventArgs.Empty);
    }

    public IReadOnlyList<WsWebViewSession> Sessions() => _pool.Sessions();
    public bool TryGetSession(string accountId, out WsWebViewSession? session) => _pool.TryGet(accountId, out session);

    private async Task RunHeartbeatAsync(
        WsWebViewSession session,
        bool driveCollection,
        Func<WsWebViewSession, bool, CancellationToken, Task> heartbeat,
        CancellationToken cancellationToken)
    {
        var key = (session.Generation, driveCollection);
        if (!_activeHeartbeats.TryAdd(key, 0)) return;
        var collectorRevision = session.CollectorStateRevision;
        try
        {
            await heartbeat(session, driveCollection, cancellationToken);
            if (!driveCollection && _pool.IsCurrent(session.AccountId, session.Generation))
                _coordinator.RecordHeartbeat(session.AccountId);
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested) { throw; }
        catch (Exception error)
        {
            if (!_pool.IsCurrent(session.AccountId, session.Generation)) return;
            // A separate collector may expire or fail while the user's chat
            // remains connected. Keep these two connection states independent.
            if (driveCollection && (!session.CollectorHeartbeatEnabled || session.CollectorStateRevision != collectorRevision)) return;
            if (driveCollection) SetCollectorState(session.AccountId, session.Purpose == WsAccountPurpose.Ordinary ? "reconnecting" : "error");
            else _coordinator.RecordFailure(session.AccountId, error.Message);
        }
        finally { _activeHeartbeats.TryRemove(key, out _); }
    }
}
