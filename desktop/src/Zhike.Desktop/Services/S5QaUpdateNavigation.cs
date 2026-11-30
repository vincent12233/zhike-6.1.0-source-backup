#if S5_QA_ISOLATED
namespace Zhike.Desktop.Services;

internal enum S5QaUpdateNavigationAction { Allow, Block, BlockAuthPath, BlockAuthPathRecheck, BlockAuthOrigin, BlockChannel }
internal enum S5QaUpdateNavigationResult
{
    Ignore, ReadManifest, AuthPage, RecheckChannel, AuthNetwork, AuthHttp, AuthCanceled,
    ChannelNetwork, ChannelAccess, ChannelCanceled, UnverifiedSource,
}

internal sealed class S5QaUpdateNavigation
{
    private enum Page { Channel, Authentication, Landing, Blocked }
    private sealed record Navigation(ulong Id, Page Page, bool Completed = false, bool ManifestReadable = false, bool FromAuthRedirect = false);

    private Page? _expected;
    private Navigation? _current;
    private bool _authFlow;
    private bool _canRecheckAuthPath;
    private ulong? _queuedAuthPathRecheck;
    internal bool IsAuthPathRecheck { get; private set; }

    internal void BeginChannel(bool afterAuthPath = false)
    {
        Begin(Page.Channel);
        IsAuthPathRecheck = afterAuthPath;
    }

    internal void BeginSignIn()
    {
        Begin(Page.Authentication);
        _canRecheckAuthPath = true;
    }

    private void Begin(Page page)
    {
        Reset();
        _expected = page;
        _authFlow = page == Page.Authentication;
    }

    internal void Reset()
    {
        _expected = null;
        _current = null;
        _authFlow = false;
        _canRecheckAuthPath = false;
        _queuedAuthPathRecheck = null;
        IsAuthPathRecheck = false;
    }

    internal S5QaUpdateNavigationAction Start(string? uri, ulong id, bool redirected, bool userInitiated)
    {
        if (_expected is { } expected)
        {
            var expectedUri = expected == Page.Channel ? S5GitHubChannelSource.ManifestUri : S5GitHubChannelSource.SignInUri;
            if (redirected || !string.Equals(uri, expectedUri.AbsoluteUri, StringComparison.Ordinal))
                return S5QaUpdateNavigationAction.Block;
            _expected = null;
        }
        else if (redirected && (_current is not { Completed: false } pending || pending.Id != id))
        {
            return S5QaUpdateNavigationAction.Block;
        }

        // The one-shot recovery checks only the fixed file. Following another
        // authentication or channel redirect here could restart the flow.
        if (redirected && IsAuthPathRecheck)
        {
            _current = new(id, Page.Blocked, Completed: true);
            return S5QaUpdateNavigationAction.BlockChannel;
        }
        // A server redirect retains the current navigation ID and can also
        // inherit the gesture flag from the original sign-in submission.
        var ownedAuthRedirect = redirected && (_current is { Page: Page.Authentication } or { FromAuthRedirect: true });

        if (S5GitHubChannelSource.IsManifestUri(uri))
        {
            _authFlow = false;
            _current = new(id, Page.Channel);
        }
        else if (S5GitHubChannelSource.IsInteractiveAuthUri(uri)
            && (_authFlow || (_current?.Page == Page.Channel && (redirected || userInitiated))))
        {
            _authFlow = true;
            _current = new(id, Page.Authentication);
        }
        else if (_authFlow && S5GitHubChannelSource.IsSignInLandingUri(uri))
        {
            _current = new(id, Page.Landing, FromAuthRedirect: ownedAuthRedirect);
        }
        else if (_authFlow)
        {
            var sameOrigin = S5GitHubChannelSource.IsGitHubOrigin(uri);
            var recheck = sameOrigin && ownedAuthRedirect && _canRecheckAuthPath;
            _current = new(id, Page.Blocked, Completed: true);
            if (recheck)
            {
                _canRecheckAuthPath = false;
                _queuedAuthPathRecheck = id;
                return S5QaUpdateNavigationAction.BlockAuthPathRecheck;
            }
            return sameOrigin ? S5QaUpdateNavigationAction.BlockAuthPath : S5QaUpdateNavigationAction.BlockAuthOrigin;
        }
        else if (redirected && _current?.Page == Page.Channel)
        {
            _current = new(id, Page.Blocked, Completed: true);
            return S5QaUpdateNavigationAction.BlockChannel;
        }
        else return S5QaUpdateNavigationAction.Block;

        return S5QaUpdateNavigationAction.Allow;
    }

    internal bool ConsumeAuthPathRecheck(ulong id)
    {
        if (_queuedAuthPathRecheck != id || _current is not { Page: Page.Blocked } blocked || blocked.Id != id) return false;
        _queuedAuthPathRecheck = null;
        return true;
    }

    internal S5QaUpdateNavigationResult Complete(string? source, ulong id, bool success, bool canceled, int httpStatus)
    {
        if (_current is not { Completed: false } navigation || navigation.Id != id) return S5QaUpdateNavigationResult.Ignore;
        _current = navigation with { Completed = true };
        var channel = navigation.Page == Page.Channel;
        if (canceled) return channel ? S5QaUpdateNavigationResult.ChannelCanceled : S5QaUpdateNavigationResult.AuthCanceled;
        if (httpStatus is >= 400 and <= 599)
            return channel ? S5QaUpdateNavigationResult.ChannelAccess : S5QaUpdateNavigationResult.AuthHttp;
        if (!success) return channel ? S5QaUpdateNavigationResult.ChannelNetwork : S5QaUpdateNavigationResult.AuthNetwork;

        if (channel && S5GitHubChannelSource.IsManifestUri(source))
        {
            _current = navigation with { Completed = true, ManifestReadable = true };
            return S5QaUpdateNavigationResult.ReadManifest;
        }
        if (navigation.Page == Page.Authentication && S5GitHubChannelSource.IsInteractiveAuthUri(source))
            return S5QaUpdateNavigationResult.AuthPage;
        if (navigation.Page == Page.Landing && S5GitHubChannelSource.IsSignInLandingUri(source))
            return S5QaUpdateNavigationResult.RecheckChannel;
        return S5QaUpdateNavigationResult.UnverifiedSource;
    }

    internal bool OwnsManifest(ulong id) => _current is { ManifestReadable: true } navigation && navigation.Id == id;
}
#endif
