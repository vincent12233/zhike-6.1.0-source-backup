using Microsoft.UI.Xaml.Controls;
using Microsoft.Web.WebView2.Core;
using static Zhike.Desktop.Services.WsProfileInitializationException;

namespace Zhike.Desktop.Services;

internal sealed class WsProfileInitializationException(string code, string message) : InvalidOperationException(message)
{
    public string Code { get; } = code;
    public const string IdentityUnsupportedCode = "WS_SHARED_PROFILE_IDENTITY_UNSUPPORTED";
    public const string IdentityUnsupportedReason = "当前 WhatsApp Web 连接没有可核验的账号身份来源，暂不支持绑定共享登录。";
    public const string ReauthenticationCode = "WS_SHARED_PROFILE_REAUTH_REQUIRED";
    public const string ReauthenticationReason = "共享登录需要重新核验，现有登录资料已保留。";
    public const string ProfileConflictCode = "WS_ACCOUNT_PROFILE_CONFLICT";
    public const string ProfileConflictReason = "此账号编号与保留的本机 Profile 冲突，未打开会话。";
}

/// <summary>
/// Initializes the app's independent controllers. A shared persistent profile
/// requires verification from a trusted native provider before opening it.
/// </summary>
internal sealed class WsProfileInitializationService(
    WsAccountStore accounts,
    WebViewProfileService profiles,
    Func<WsSharedAuthProfile, CancellationToken, Task<bool>>? verifySharedIdentity = null)
{
    public async Task<bool> InitializeAsync(WebView2 view, string accountId, string purpose, bool collector,
        CancellationToken cancellationToken, Action? assertCurrent = null)
    {
        cancellationToken.ThrowIfCancellationRequested();
        if (!WsAccountPurpose.IsSupported(purpose)) throw new ArgumentOutOfRangeException(nameof(purpose));
        var shared = await ResolveSharedAsync(accountId, purpose, collector, cancellationToken);
        assertCurrent?.Invoke();
        if (shared is null)
        {
            var locator = new WsAuthProfileLocator(accountId, collector ? WsAuthProfileKind.IndependentCollectorV2 : WsAuthProfileKind.Foreground);
            try { locator.GetSharedProfileId(); }
            catch (WsSharedAuthProfileException) { throw new WsProfileInitializationException(ProfileConflictCode, ProfileConflictReason); }
            var accountEnvironment = await (collector ? profiles.GetOrCreateCollectorProfileAsync(accountId) : profiles.GetOrCreateProfileAsync(accountId))
                .WaitAsync(TimeSpan.FromSeconds(25), cancellationToken);
            assertCurrent?.Invoke();
            await view.EnsureCoreWebView2Async(accountEnvironment).AsTask().WaitAsync(TimeSpan.FromSeconds(25), cancellationToken);
            cancellationToken.ThrowIfCancellationRequested();
            assertCurrent?.Invoke();
            return false;
        }

        CoreWebView2Environment environment;
        try
        {
            environment = await profiles.GetSharedEnvironmentAsync(shared.Locator, cancellationToken)
                .WaitAsync(TimeSpan.FromSeconds(25), cancellationToken);
        }
        catch (WsSharedAuthProfileException) { throw new WsProfileInitializationException(ReauthenticationCode, ReauthenticationReason); }
        assertCurrent?.Invoke();
        var options = environment.CreateCoreWebView2ControllerOptions();
        options.ProfileName = shared.Locator.ProfileName;
        options.IsInPrivateModeEnabled = false;
        await view.EnsureCoreWebView2Async(environment, options).AsTask().WaitAsync(TimeSpan.FromSeconds(25), cancellationToken);
        cancellationToken.ThrowIfCancellationRequested();
        assertCurrent?.Invoke();
        var profile = view.CoreWebView2?.Profile;
        if (profile is null || profile.IsInPrivateModeEnabled
            || !string.Equals(profile.ProfileName, shared.Locator.ProfileName, StringComparison.OrdinalIgnoreCase))
            throw new WsProfileInitializationException(ReauthenticationCode, ReauthenticationReason);
        return true;
    }

    private async Task<WsSharedAuthProfile?> ResolveSharedAsync(string accountId, string purpose, bool collector, CancellationToken cancellationToken)
    {
        try
        {
            var binding = await accounts.GetSharedAuthProfileAsync(accountId, cancellationToken);
            if (binding is null) return null;
            if (purpose != (collector ? WsAccountPurpose.GroupMonitor : WsAccountPurpose.Ordinary))
                throw new WsProfileInitializationException(ReauthenticationCode, ReauthenticationReason);
            var assignedAccount = collector ? binding.GroupMonitorAccountId : binding.OrdinaryAccountId;
            if (!string.Equals(accountId, assignedAccount, StringComparison.Ordinal))
                throw new WsProfileInitializationException(ReauthenticationCode, ReauthenticationReason);
            if (verifySharedIdentity is null)
                throw new WsProfileInitializationException(IdentityUnsupportedCode, IdentityUnsupportedReason);
            if (!await verifySharedIdentity(binding, cancellationToken)
                || await accounts.GetSharedAuthProfileAsync(accountId, cancellationToken) != binding)
                throw new WsProfileInitializationException(ReauthenticationCode, ReauthenticationReason);
            return binding;
        }
        catch (WsSharedAuthProfileException) { throw new WsProfileInitializationException(ReauthenticationCode, ReauthenticationReason); }
    }
}
