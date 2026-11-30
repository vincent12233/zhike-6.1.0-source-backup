using System.Text.Json;
using Zhike.Desktop.Services;

if (args is ["--script"])
{
    Console.WriteLine(JsonSerializer.Serialize(new
    {
        manifestUri = S5GitHubChannelSource.ManifestUri.AbsoluteUri,
        signInUri = S5GitHubChannelSource.SignInUri.AbsoluteUri,
        script = S5GitHubChannelSource.BuildReadScript(),
    }));
    return;
}

static void Assert(bool condition)
{
    if (!condition) throw new InvalidOperationException("The GitHub channel source contract failed.");
}

var manifestUri = S5GitHubChannelSource.ManifestUri.AbsoluteUri;
Assert(manifestUri == "https://github.com/vincent12233/zhike-4.2-ws-workbench/blob/codex/s5-qa-updates/channel.json");
var manualPage = S5GitHubChannelSource.ManualDownloadPageUri.AbsoluteUri;
Assert(manualPage == "https://github.com/vincent12233/zhike-4.2-ws-workbench/blob/codex/s5-qa-updates/download.md");
Assert(!S5GitHubChannelSource.IsManifestUri(manualPage) && !S5GitHubChannelSource.IsInteractiveAuthUri(manualPage)
    && !S5GitHubChannelSource.IsSignInLandingUri(manualPage));
Assert(S5GitHubChannelSource.IsManifestUri(manifestUri));
foreach (var rejected in new[] { manifestUri + "?synthetic=secret", manifestUri + "#extra", manifestUri + "/",
    manifestUri.Replace("s5-qa-updates", "main"), manifestUri.Replace("/blob/", "/raw/"), manifestUri.Replace("https:", "http:"),
    manifestUri.Replace("github.com", "github.com.invalid"), manifestUri.Replace("github.com", "github.com:443") })
    Assert(!S5GitHubChannelSource.IsManifestUri(rejected));

var signInUri = S5GitHubChannelSource.SignInUri;
Assert(signInUri.GetLeftPart(UriPartial.Path) == "https://github.com/login");
Assert(signInUri.Query == "?return_to=" + Uri.EscapeDataString(S5GitHubChannelSource.ManifestUri.AbsolutePath));
Assert(S5GitHubChannelSource.IsInteractiveAuthUri(signInUri.AbsoluteUri));
foreach (var accepted in new[] { "https://github.com/login", "https://github.com/session",
    "https://github.com/sessions/two-factor?synthetic-challenge=opaque", "https://github.com/session/verified-device",
    "https://github.com/sessions/two-factor/app", "https://github.com/sessions/two-factor/recovery" })
    Assert(S5GitHubChannelSource.IsInteractiveAuthUri(accepted));
foreach (var rejected in new[] { "https://github.com/login/oauth/authorize", "https://api.github.com/login", "https://github.com.invalid/login",
    "https://github.com/settings", "https://github.com/other/../login", "https://github.com/login#private",
    "https://github.com/account/choose", "https://github.com/\\invalid.example/login", "http://github.com/login" })
    Assert(!S5GitHubChannelSource.IsInteractiveAuthUri(rejected));

Assert(S5GitHubChannelSource.IsSignInLandingUri("https://github.com/"));
Assert(S5GitHubChannelSource.IsSignInLandingUri("https://github.com/dashboard"));
foreach (var landing in new[] { "https://github.com/?synthetic=fixture", "https://github.com/dashboard?from=login#home",
    manifestUri + "?synthetic=fixture", manifestUri + "#file" })
{
    Assert(S5GitHubChannelSource.IsGitHubOrigin(landing));
    Assert(S5GitHubChannelSource.IsSignInLandingUri(landing));
    Assert(!S5GitHubChannelSource.IsManifestUri(landing));
}
Assert(!S5GitHubChannelSource.IsSignInLandingUri(manifestUri));
Assert(!S5GitHubChannelSource.IsSignInLandingUri("https://github.com/settings?return_to=/dashboard"));
foreach (var rejected in new[] { "https://github.com.invalid/?test=1", "http://github.com/",
    "https://name@github.com/dashboard", "https://github.com:443/dashboard", "https://github.com/other/../dashboard" })
{
    Assert(!S5GitHubChannelSource.IsGitHubOrigin(rejected));
    Assert(!S5GitHubChannelSource.IsSignInLandingUri(rejected));
}

var signIn = S5GitHubChannelSource.ReadPageResult("""{"status":"signin-required","manifest":"never forward","href":"https://github.com/login?synthetic=secret"}""");
Assert(signIn == new S5GitHubChannelPage(S5GitHubChannelPageState.SignInRequired));
Assert(S5GitHubChannelSource.ReadPageResult("""{"status":"source-mismatch"}""") == new S5GitHubChannelPage(S5GitHubChannelPageState.SourceMismatch));
Assert(S5GitHubChannelSource.ReadPageResult("""{"status":"pending"}""").State == S5GitHubChannelPageState.Pending);
Assert(S5GitHubChannelSource.ReadPageResult("""{"status":"manifest","manifest":"{\"schemaVersion\":1}"}""").ManifestText == """{"schemaVersion":1}""");
var oversize = JsonSerializer.Serialize(new { status = "manifest", manifest = new string('验', S5GitHubChannelSource.MaxManifestBytes) });
Assert(S5GitHubChannelSource.ReadPageResult(oversize).State == S5GitHubChannelPageState.Unavailable);
foreach (var invalid in new[] { "null", "{", "[]", "42", """{"status":"manifest","manifest":{"value":"x"}}""", """{"status":"manifest","manifest":""}""" })
    Assert(S5GitHubChannelSource.ReadPageResult(invalid) == new S5GitHubChannelPage(S5GitHubChannelPageState.Unavailable));

var navigation = new S5QaUpdateNavigation();
navigation.BeginSignIn();
Assert(navigation.Start(signInUri.AbsoluteUri, 1, false, false) == S5QaUpdateNavigationAction.Allow);
Assert(navigation.Complete(signInUri.AbsoluteUri, 1, true, false, 200) == S5QaUpdateNavigationResult.AuthPage);
Assert(navigation.Start("https://github.com/session", 2, false, true) == S5QaUpdateNavigationAction.Allow);
Assert(navigation.Start("https://github.com/sessions/two-factor/app", 2, true, false) == S5QaUpdateNavigationAction.Allow);
var landingUri = "https://github.com/dashboard?from=login";
Assert(navigation.Start(landingUri, 3, false, true) == S5QaUpdateNavigationAction.Allow);
Assert(navigation.Complete(signInUri.AbsoluteUri, 2, false, true, 0) == S5QaUpdateNavigationResult.Ignore);
Assert(navigation.Complete(landingUri, 3, true, false, 200) == S5QaUpdateNavigationResult.RecheckChannel);
Assert(!navigation.OwnsManifest(3));
navigation.BeginChannel();
Assert(navigation.Start(manifestUri, 4, false, false) == S5QaUpdateNavigationAction.Allow);
Assert(navigation.Complete(manifestUri, 4, true, false, 200) == S5QaUpdateNavigationResult.ReadManifest);
Assert(navigation.OwnsManifest(4));
navigation.BeginSignIn();
Assert(!navigation.OwnsManifest(4));
Assert(navigation.Start(signInUri.AbsoluteUri, 5, false, false) == S5QaUpdateNavigationAction.Allow);
Assert(navigation.Start("https://github.com/settings", 6, false, true) == S5QaUpdateNavigationAction.BlockAuthPath);
Assert(!navigation.ConsumeAuthPathRecheck(6));
Assert(navigation.Complete(signInUri.AbsoluteUri, 5, false, true, 0) == S5QaUpdateNavigationResult.Ignore);
Assert(navigation.Start("https://example.invalid/login", 7, false, true) == S5QaUpdateNavigationAction.BlockAuthOrigin);
Assert(!navigation.ConsumeAuthPathRecheck(7));
Assert(navigation.Complete(signInUri.AbsoluteUri, 7, false, true, 0) == S5QaUpdateNavigationResult.Ignore);
navigation.BeginSignIn();
Assert(navigation.Start(signInUri.AbsoluteUri, 8, false, false) == S5QaUpdateNavigationAction.Allow);
Assert(navigation.Complete(signInUri.AbsoluteUri, 8, false, false, 0) == S5QaUpdateNavigationResult.AuthNetwork);
navigation.BeginSignIn();
Assert(navigation.Start(signInUri.AbsoluteUri, 9, false, false) == S5QaUpdateNavigationAction.Allow);
Assert(navigation.Complete(signInUri.AbsoluteUri, 9, true, false, 403) == S5QaUpdateNavigationResult.AuthHttp);

const string unexpectedAuthPath = "https://github.com/account/confirm?synthetic=opaque";
foreach (var inheritedGesture in new[] { false, true })
{
    navigation.BeginSignIn();
    Assert(navigation.Start(signInUri.AbsoluteUri, 10, false, false) == S5QaUpdateNavigationAction.Allow);
    Assert(navigation.Complete(signInUri.AbsoluteUri, 10, true, false, 200) == S5QaUpdateNavigationResult.AuthPage);
    Assert(navigation.Start("https://github.com/session", 11, false, true) == S5QaUpdateNavigationAction.Allow);
    Assert(navigation.Start(landingUri, 11, true, inheritedGesture) == S5QaUpdateNavigationAction.Allow);
    Assert(navigation.Start(unexpectedAuthPath, 10, true, inheritedGesture) == S5QaUpdateNavigationAction.Block);
    Assert(navigation.Start(unexpectedAuthPath, 11, true, inheritedGesture) == S5QaUpdateNavigationAction.BlockAuthPathRecheck);
    Assert(navigation.Complete(unexpectedAuthPath, 11, true, false, 200) == S5QaUpdateNavigationResult.Ignore);
    Assert(navigation.Complete(signInUri.AbsoluteUri, 11, false, true, 0) == S5QaUpdateNavigationResult.Ignore);
    Assert(!navigation.OwnsManifest(11));
    Assert(!navigation.ConsumeAuthPathRecheck(10));
    Assert(navigation.ConsumeAuthPathRecheck(11));
    Assert(!navigation.ConsumeAuthPathRecheck(11));
    navigation.BeginChannel(afterAuthPath: true);
    Assert(navigation.IsAuthPathRecheck);
    Assert(navigation.Start(unexpectedAuthPath, 12, false, false) == S5QaUpdateNavigationAction.Block);
    Assert(navigation.Start(manifestUri, 12, false, false) == S5QaUpdateNavigationAction.Allow);
    if (inheritedGesture)
    {
        Assert(navigation.Start(signInUri.AbsoluteUri, 12, true, false) == S5QaUpdateNavigationAction.BlockChannel);
        Assert(navigation.Complete(signInUri.AbsoluteUri, 12, false, true, 0) == S5QaUpdateNavigationResult.Ignore);
    }
    else
    {
        Assert(navigation.Complete(manifestUri, 12, false, false, 404) == S5QaUpdateNavigationResult.ChannelAccess);
    }
    Assert(!navigation.ConsumeAuthPathRecheck(12));
}

navigation.BeginSignIn();
Assert(navigation.Start(signInUri.AbsoluteUri, 13, false, false) == S5QaUpdateNavigationAction.Allow);
Assert(navigation.Start(unexpectedAuthPath, 13, true, false) == S5QaUpdateNavigationAction.BlockAuthPathRecheck);
navigation.BeginSignIn();
Assert(!navigation.ConsumeAuthPathRecheck(13));
Assert(navigation.Start(signInUri.AbsoluteUri, 14, false, false) == S5QaUpdateNavigationAction.Allow);
Assert(navigation.Start("https://github.com:443/account/confirm", 14, true, false) == S5QaUpdateNavigationAction.BlockAuthOrigin);
Assert(!navigation.ConsumeAuthPathRecheck(14));

navigation.BeginChannel();
Assert(!navigation.IsAuthPathRecheck);
Assert(navigation.Start(manifestUri, 15, false, false) == S5QaUpdateNavigationAction.Allow);
Assert(navigation.Start(unexpectedAuthPath, 15, true, false) == S5QaUpdateNavigationAction.BlockChannel);
Assert(!navigation.ConsumeAuthPathRecheck(15));
navigation.BeginChannel();
Assert(navigation.Start(manifestUri, 16, false, false) == S5QaUpdateNavigationAction.Allow);
Assert(navigation.Start(signInUri.AbsoluteUri, 16, true, false) == S5QaUpdateNavigationAction.Allow);
Assert(navigation.Start(unexpectedAuthPath, 16, true, false) == S5QaUpdateNavigationAction.BlockAuthPath);
Assert(!navigation.ConsumeAuthPathRecheck(16));

navigation.BeginSignIn();
Assert(navigation.Start(signInUri.AbsoluteUri, 17, false, false) == S5QaUpdateNavigationAction.Allow);
Assert(navigation.Complete(signInUri.AbsoluteUri, 17, false, true, 0) == S5QaUpdateNavigationResult.AuthCanceled);
Assert(navigation.Start(unexpectedAuthPath, 17, true, false) == S5QaUpdateNavigationAction.Block);
Assert(!navigation.ConsumeAuthPathRecheck(17));

navigation.BeginSignIn();
Assert(navigation.Start(signInUri.AbsoluteUri, 18, false, false) == S5QaUpdateNavigationAction.Allow);
Assert(navigation.Complete(signInUri.AbsoluteUri, 18, true, false, 200) == S5QaUpdateNavigationResult.AuthPage);
Assert(navigation.Start(landingUri, 19, false, true) == S5QaUpdateNavigationAction.Allow);
Assert(navigation.Start(unexpectedAuthPath, 19, true, true) == S5QaUpdateNavigationAction.BlockAuthPath);
Assert(!navigation.ConsumeAuthPathRecheck(19));

navigation.BeginSignIn();
Assert(navigation.Start(signInUri.AbsoluteUri, 20, false, false) == S5QaUpdateNavigationAction.Allow);
Assert(navigation.Start(unexpectedAuthPath, 20, true, false) == S5QaUpdateNavigationAction.BlockAuthPathRecheck);
Assert(navigation.ConsumeAuthPathRecheck(20));
navigation.BeginChannel(afterAuthPath: true);
Assert(navigation.Start(manifestUri, 21, false, false) == S5QaUpdateNavigationAction.Allow);
Assert(navigation.Complete(manifestUri, 21, true, false, 200) == S5QaUpdateNavigationResult.ReadManifest);
Assert(navigation.OwnsManifest(21));
Console.WriteLine("S5 GitHub channel exact source, interactive authentication paths and redacted WebView results passed.");
