using System.Security.Cryptography;
using System.Text;

namespace Zhike.Desktop.Services;

internal sealed class S5QaUpdateDownloadGate(Uri assetUri)
{
    private readonly string _asset = assetUri.AbsoluteUri;
    private byte[]? _redirectDigest;
    private bool _rejected;
    internal ulong? NavigationId { get; private set; }

    internal bool AcceptNavigation(string uri, ulong navigationId, bool isRedirected)
    {
        if (NavigationId is null && !isRedirected && string.Equals(uri, _asset, StringComparison.Ordinal))
        {
            NavigationId = navigationId;
            return true;
        }
        if (_rejected || !isRedirected || NavigationId != navigationId) return false;
        _redirectDigest = ReleaseAssetRedirectDigest(uri);
        _rejected = _redirectDigest is null;
        return !_rejected;
    }

    internal bool AcceptDownload(string uri) => !_rejected && NavigationId is not null
        && (string.Equals(uri, _asset, StringComparison.Ordinal) || (_redirectDigest is { } expected
            && ReleaseAssetRedirectDigest(uri) is { } actual && CryptographicOperations.FixedTimeEquals(expected, actual)));

    private static byte[]? ReleaseAssetRedirectDigest(string value)
    {
        if (value.Length > 16_384 || !Uri.TryCreate(value, UriKind.Absolute, out var uri) || uri.Scheme != Uri.UriSchemeHttps
            || !uri.IsDefaultPort || uri.UserInfo.Length != 0 || uri.Fragment.Length != 0) return null;
        var allowed = (uri.IdnHost, uri.AbsolutePath) switch
        {
            ("release-assets.githubusercontent.com", var path) => path.StartsWith("/github-production-release-asset/", StringComparison.Ordinal),
            ("objects.githubusercontent.com", var path) => path.StartsWith("/github-production-release-asset-2e65be/", StringComparison.Ordinal),
            _ => false,
        };
        // Bind the download event to this actual redirect without retaining
        // the temporary authorization query returned by GitHub.
        return allowed ? SHA256.HashData(Encoding.UTF8.GetBytes(uri.AbsoluteUri)) : null;
    }
}
