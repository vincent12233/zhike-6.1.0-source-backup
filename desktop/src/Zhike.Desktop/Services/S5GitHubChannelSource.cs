#if S5_QA_ISOLATED
using System.Text;
using System.Text.Json;

namespace Zhike.Desktop.Services;

internal enum S5GitHubChannelPageState
{
    Pending,
    SignInRequired,
    Manifest,
    Unavailable,
    SourceMismatch,
}

internal readonly record struct S5GitHubChannelPage(S5GitHubChannelPageState State, string? ManifestText = null);

internal static class S5GitHubChannelSource
{
    private const string Origin = "https://github.com";
    private const string Owner = "vincent12233";
    private const string Repository = "zhike-4.2-ws-workbench";
    private const string Branch = "codex/s5-qa-updates";
    private const string FileName = "channel.json";
    private const string ChannelDirectory = "/" + Owner + "/" + Repository + "/blob/" + Branch + "/";
    private const string ManifestPath = ChannelDirectory + FileName;
    internal const int MaxManifestBytes = 16 * 1024;

    internal static Uri ManifestUri { get; } = new(Origin + ManifestPath);
    internal static Uri ManualDownloadPageUri { get; } = new(Origin + ChannelDirectory + "download.md");
    internal static Uri SignInUri { get; } = new(Origin + "/login?return_to=" + Uri.EscapeDataString(ManifestPath));

    internal static bool IsManifestUri(string? value)
        => string.Equals(value, ManifestUri.AbsoluteUri, StringComparison.Ordinal);

    internal static bool IsGitHubOrigin(string? value)
        => CanonicalGitHubPath(value) is not null;

    private static string? CanonicalGitHubPath(string? value)
    {
        if (value is null || value.Length > 4096 || !value.StartsWith(Origin + "/", StringComparison.Ordinal)
            || !Uri.TryCreate(value, UriKind.Absolute, out var uri) || uri.Scheme != Uri.UriSchemeHttps || uri.IdnHost != "github.com"
            || !uri.IsDefaultPort || uri.UserInfo.Length != 0) return null;
        var suffix = value.IndexOfAny(['?', '#']);
        return string.Equals(suffix >= 0 ? value[..suffix] : value, Origin + uri.AbsolutePath, StringComparison.Ordinal)
            ? uri.AbsolutePath : null;
    }

    internal static bool IsSignInLandingUri(string? value)
    {
        // A redirect here can trigger a fresh request for the pinned file. Only
        // IsManifestUri authorizes reading a document or starting a download.
        return CanonicalGitHubPath(value) switch
        {
            "/" or "/dashboard" => true,
            ManifestPath => !IsManifestUri(value),
            _ => false,
        };
    }

    internal static bool IsInteractiveAuthUri(string? value)
    {
        if (value is null || value.Contains('#')) return false;
        // These are browser-owned GitHub login and verification pages.
        // Query parameters stay with navigation inside the authentication WebView.
        return CanonicalGitHubPath(value) is "/login" or "/session" or "/session/verified-device"
            or "/sessions/verified-device" or "/sessions/two-factor" or "/sessions/two-factor/app"
            or "/sessions/two-factor/sms" or "/sessions/two-factor/recovery" or "/sessions/two-factor/webauthn"
            or "/sessions/two-factor/verified-device" or "/sessions/two-factor/recovery-code";
    }

    internal static string BuildReadScript() => $$"""
        (() => {
          const path = {{JsonSerializer.Serialize(ManifestPath)}};
          const url = {{JsonSerializer.Serialize(ManifestUri.AbsoluteUri)}};
          const maxBytes = {{MaxManifestBytes}};
          if (window.location.href !== url || window.top !== window) return { status:'source-mismatch' };
          if (document.readyState === 'loading') return { status:'pending' };
          const apps = document.querySelectorAll('react-app[app-name="code-view"]');
          if (!apps.length) {
            // GitHub can display a 404 for private content while logged out.
            // Only the first-party sign-in affordance is consulted here.
            const signIn = document.querySelector('header a[href="/login"], header a[href^="/login?return_to="]');
            return { status:signIn ? 'signin-required' : 'unavailable' };
          }
          if (apps.length !== 1 || apps[0].getAttribute('initial-path') !== path) return { status:'source-mismatch' };
          const app = apps[0];
          const embedded = app.querySelectorAll(':scope > script[type="application/json"][data-target="react-app.embeddedData"]');
          if (embedded.length > 1) return { status:'source-mismatch' };
          let lines;
          if (embedded.length) {
            // The first-party code view provides the complete file even if its
            // painted lines are virtualized. Read only code view metadata and
            // raw file lines. The browser retains all other page data.
            const source = embedded[0].textContent || '';
            if (source.length > 2 * 1024 * 1024) return { status:'unavailable' };
            let payload;
            try { payload = JSON.parse(source).payload; }
            catch { return { status:'unavailable' }; }
            const layout = payload?.codeViewLayoutRoute;
            const blob = payload?.codeViewBlobLayoutRoute;
            const owner = {{JsonSerializer.Serialize(Owner)}}, repository = {{JsonSerializer.Serialize(Repository)}};
            const branch = {{JsonSerializer.Serialize(Branch)}}, file = {{JsonSerializer.Serialize(FileName)}};
            if (layout?.repo?.ownerLogin !== owner || layout.repo.name !== repository || layout.repo.private !== true
                || layout.path !== file || layout.refInfo?.name !== branch || blob?.path !== file || blob.refInfo?.name !== branch
                || blob.refInfo.refType !== 'branch' || !/^[0-9a-f]{40}$/.test(layout.refInfo.currentOid || '')
                || blob.refInfo.currentOid !== layout.refInfo.currentOid || blob.blob?.displayName !== file) return { status:'source-mismatch' };
            if (blob.blob.large !== false || blob.blob.truncated !== false || blob.blob.viewable !== true) return { status:'unavailable' };
            lines = payload['codeViewBlobLayoutRoute.StyledBlob']?.rawLines;
            if (!Array.isArray(lines)) return { status:'pending' };
          } else {
            const rendered = node => node.getClientRects().length !== 0 && !node.closest('[hidden], [inert], [aria-hidden="true"]');
            const code = Array.from(app.querySelectorAll('.react-code-lines')).filter(rendered);
            if (code.length !== 1) return { status:'unavailable' };
            const cells = Array.from(code[0].querySelectorAll('[data-testid="code-cell"][data-line-number]'));
            if (cells.length > 256 || !cells.every((line, index) => rendered(line)
                && line.getAttribute('data-line-number') === String(index + 1) && line.id === 'LC' + String(index + 1))) return { status:'unavailable' };
            lines = cells.map(cell => cell.textContent || '');
          }
          if (!lines.length || lines.length > 256) return { status:'unavailable' };
          let length = 0;
          for (const value of lines) {
            if (typeof value !== 'string') return { status:'unavailable' };
            length += value.length + 1;
            if (length > maxBytes || /[\r\n\u0000]/.test(value)) return { status:'unavailable' };
          }
          const manifest = lines.join('\n');
          if (new TextEncoder().encode(manifest).byteLength > maxBytes) return { status:'unavailable' };
          try {
            const value = JSON.parse(manifest);
            if (value?.schemaVersion !== 1 || value.channel !== 's5-qa') return { status:'unavailable' };
          } catch { return { status:'unavailable' }; }
          return { status:'manifest', manifest };
        })();
        """;

    internal static S5GitHubChannelPage ReadPageResult(string? raw)
    {
        if (string.IsNullOrEmpty(raw) || raw.Length > MaxManifestBytes * 6 + 512) return new(S5GitHubChannelPageState.Unavailable);
        try
        {
            using var document = JsonDocument.Parse(raw, new JsonDocumentOptions { MaxDepth = 4 });
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("status", out var status) || status.ValueKind != JsonValueKind.String)
                return new(S5GitHubChannelPageState.Unavailable);
            return status.GetString() switch
            {
                "pending" => new(S5GitHubChannelPageState.Pending),
                "signin-required" => new(S5GitHubChannelPageState.SignInRequired),
                "source-mismatch" => new(S5GitHubChannelPageState.SourceMismatch),
                "manifest" when root.TryGetProperty("manifest", out var payload) && payload.ValueKind == JsonValueKind.String
                    && payload.GetString() is { Length: > 0 } manifest && Encoding.UTF8.GetByteCount(manifest) <= MaxManifestBytes
                    => new(S5GitHubChannelPageState.Manifest, manifest),
                _ => new(S5GitHubChannelPageState.Unavailable),
            };
        }
        catch (JsonException)
        {
            return new(S5GitHubChannelPageState.Unavailable);
        }
    }
}
#endif
