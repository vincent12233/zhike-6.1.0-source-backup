using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Reflection;
using System.Text;
using System.Text.Json;

namespace Zhike.Desktop.Services;

public sealed record LocalServiceInfo(Uri BaseAddress, string ApiToken, int Port);
internal sealed record LocalServiceStartupFailure(string Reason, int? ChildExitCode = null);

/// <summary>
/// Owns the desktop-local SQLite service. It deliberately has no Docker or
/// remote-server branch: the WinUI shell always talks to this loopback service.
/// </summary>
public sealed class LocalServiceManager : IAsyncDisposable
{
    private static readonly string ExpectedAppVersion =
        (typeof(LocalServiceManager).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion
            ?? typeof(LocalServiceManager).Assembly.GetName().Version?.ToString(3)
            ?? "6.1.0").Split('+', 2)[0];
    private readonly string _resourceRoot;
    private readonly string _dataRoot;
    private readonly string _captureToken = Convert.ToHexString(RandomNumberGenerator.GetBytes(32));
    // The sidecar endpoint is an owned loopback process. A system or
    // environment proxy or HTTP redirect must not redirect owner requests.
    private readonly HttpClient _http = new(new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false })
    {
        Timeout = TimeSpan.FromSeconds(2),
        MaxResponseContentBufferSize = 16 * 1024,
    };
    private readonly SemaphoreSlim _gate = new(1, 1);
    private Process? _process;
    private LocalServiceInfo? _info;
    private volatile bool _ready;

    public LocalServiceManager(string resourceRoot, string dataRoot)
    {
        _resourceRoot = Path.GetFullPath(resourceRoot);
        _dataRoot = Path.GetFullPath(dataRoot);
#if STAGE51_ISOLATED_UI
        // Fail closed before StartAsync can create any caller-supplied path.
        _dataRoot = Stage51Isolation.MapDataPath(_dataRoot);
#elif S5_QA_ISOLATED
        _dataRoot = S5QaRuntime.RequireOwnedPath(_dataRoot);
#endif
    }

    public LocalServiceInfo? Info => _ready ? _info : null;
    public bool IsRunning
    {
        get
        {
            var process = _process;
            try { return _ready && process is { HasExited: false } && ReferenceEquals(process, _process) && _info is not null; }
            catch (InvalidOperationException) { return false; }
        }
    }
    internal LocalServiceStartupFailure? StartupFailure { get; private set; }

    public async Task<LocalServiceInfo> StartAsync(CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken).ConfigureAwait(false);
        try
        {
            if (IsRunning) return _info!;
            if (_process is not null) await StopCoreAsync(cancellationToken).ConfigureAwait(false);
            StartupFailure = null;
#if S5_QA_ISOLATED
            S5QaRuntime.RequireOwnedPath(_dataRoot);
#endif
            Directory.CreateDirectory(_dataRoot);
            EnsureResources();

            // Finding a free port and then starting Node is inherently racy: another
            // process can claim the port in between.  The sidecar deliberately fails
            // fast on EADDRINUSE (rather than silently moving to another port), so the
            // owner must retry the complete start/health handshake with a fresh port.
            Exception? lastError = null;
            const int maxAttempts = 3;
            for (var attempt = 1; attempt <= maxAttempts; attempt++)
            {
                cancellationToken.ThrowIfCancellationRequested();
                var port = FindFreePort();
                var token = Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();
                try
                {
                    return await StartProcessAsync(port, token, cancellationToken).ConfigureAwait(false);
                }
                catch (Exception error) when (error is not OperationCanceledException)
                {
                    lastError = error;
                    await StopCoreAsync(CancellationToken.None).ConfigureAwait(false);
                    if (attempt == maxAttempts) throw;
                    await Task.Delay(TimeSpan.FromMilliseconds(150 * attempt), cancellationToken).ConfigureAwait(false);
                }
            }

            throw lastError ?? new InvalidOperationException("无法启动本机数据服务。");
        }
        finally { _gate.Release(); }
    }

    public async Task<LocalServiceInfo> RestartAsync(CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken);
        try
        {
            StartupFailure = null;
            var previous = _info;
            if (previous is null) throw new InvalidOperationException("本机数据服务尚未启动。");
            using var stopTimeout = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
            stopTimeout.CancelAfter(TimeSpan.FromSeconds(5));
            await StopCoreAsync(stopTimeout.Token);
            EnsureResources();
            // Prefer the previous endpoint for existing clients, then retry
            // the complete process/health handshake with a fresh port if a
            // competing local process wins the race during restart. The token
            // remains stable so the recovered client keeps the same session.
            Exception? lastError = null;
            for (var attempt = 0; attempt < 3; attempt++)
            {
                cancellationToken.ThrowIfCancellationRequested();
                var port = attempt == 0 ? previous.Port : FindFreePort();
                try { return await StartProcessAsync(port, previous.ApiToken, cancellationToken); }
                catch (Exception error) when (error is not OperationCanceledException)
                {
                    lastError = error;
                    await StopCoreAsync(CancellationToken.None);
                    if (attempt < 2) await Task.Delay(TimeSpan.FromMilliseconds(150 * (attempt + 1)), cancellationToken);
                }
            }
            throw lastError ?? new InvalidOperationException("无法恢复本机数据服务。");
        }
        finally { _gate.Release(); }
    }

    public async Task<bool> HealthAsync(CancellationToken cancellationToken = default)
    {
        var info = Info;
        return info is not null && string.Equals(
            await ReadHealthVersionAsync(info, cancellationToken).ConfigureAwait(false),
            ExpectedAppVersion, StringComparison.Ordinal);
    }

    private async Task<string?> ReadHealthVersionAsync(LocalServiceInfo info, CancellationToken cancellationToken)
    {
        var process = _process;
        try
        {
            if (process is null || process.HasExited || !ReferenceEquals(info, _info)) return null;
            // A free port is not reserved until Node binds it. Send a fresh
            // challenge instead of disclosing a session token to that port.
            var nonce = Convert.ToHexString(RandomNumberGenerator.GetBytes(16)).ToLowerInvariant();
            using var request = new HttpRequestMessage(HttpMethod.Get, new Uri(info.BaseAddress, "api/health"));
            request.Headers.Add("X-Zhike-Health-Nonce", nonce);
            using var response = await _http.SendAsync(request, cancellationToken).ConfigureAwait(false);
            if (!response.IsSuccessStatusCode) return null;
            var payload = await response.Content.ReadAsStringAsync(cancellationToken).ConfigureAwait(false);
            using var document = JsonDocument.Parse(payload);
            var root = document.RootElement;
            var version = root.GetProperty("appVersion").GetString();
            var proof = root.GetProperty("instanceProof").GetString();
            if (version is null || !ProofMatches(info.ApiToken, process.Id, nonce, version, proof)) return null;
            // Stop/restart can retire this child while the response is in flight.
            return ReferenceEquals(process, _process) && ReferenceEquals(info, _info) && !process.HasExited ? version : null;
        }
        catch { return null; }
    }

    internal static bool ProofMatches(string token, int processId, string nonce, string version, string? proof)
    {
        if (proof is null || proof.Length != 64) return false;
        var input = FormattableString.Invariant($"zhike.sidecar.health.v1:{processId}:{nonce}:{version}");
        var expected = HMACSHA256.HashData(Encoding.UTF8.GetBytes(token), Encoding.UTF8.GetBytes(input));
        try { return CryptographicOperations.FixedTimeEquals(expected, Convert.FromHexString(proof)); }
        catch (FormatException) { return false; }
    }

    public ApiClient CreateApiClient()
    {
        var info = Info ?? throw new InvalidOperationException("本机数据服务尚未启动。");
        var client = new ApiClient(new HttpClient(new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false })
        {
            BaseAddress = info.BaseAddress,
            Timeout = TimeSpan.FromMinutes(5.5),
        });
        client.SetSessionToken(info.ApiToken);
        client.SetCaptureToken(_captureToken);
        client.ConfigureLocalSidecar();
        return client;
    }

    public async Task StopAsync(CancellationToken cancellationToken = default)
    {
        await _gate.WaitAsync(cancellationToken);
        try { await StopCoreAsync(cancellationToken); }
        finally { _gate.Release(); }
    }

    private async Task StopCoreAsync(CancellationToken cancellationToken)
    {
        var process = _process;
        var info = _info;
        var wasReady = _ready;
        _ready = false;
        _process = null;
        _info = null;
        if (process is null) return;
        using var stopBudget = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        stopBudget.CancelAfter(TimeSpan.FromSeconds(5));
        try
        {
            if (wasReady && info is not null && !process.HasExited)
            {
                using var request = new HttpRequestMessage(HttpMethod.Post, new Uri(info.BaseAddress, "api/shutdown"));
                request.Headers.Add("X-Zhike-Api-Token", info.ApiToken);
                request.Headers.Add("X-Zhike-Shutdown-Token", info.ApiToken);
                using var response = await _http.SendAsync(request, stopBudget.Token).ConfigureAwait(false);
            }
        }
        catch { }
        try
        {
            // Before readiness only the retained process handle is trusted.
            if (!wasReady) KillOwnedProcess(process);
            await process.WaitForExitAsync(stopBudget.Token).ConfigureAwait(false);
        }
        catch (OperationCanceledException)
        {
            // The process reference was created and retained by this owner;
            // never look up or terminate a different process by name or port.
            KillOwnedProcess(process);
            using var killBudget = new CancellationTokenSource(TimeSpan.FromSeconds(2));
            await process.WaitForExitAsync(killBudget.Token).ConfigureAwait(false);
        }
        finally { process.Dispose(); }
        cancellationToken.ThrowIfCancellationRequested();
    }

    private static void KillOwnedProcess(Process process)
    {
        try { if (!process.HasExited) process.Kill(entireProcessTree: true); }
        catch (Exception error) when ((error is InvalidOperationException or System.ComponentModel.Win32Exception) && process.HasExited) { }
    }

    private async Task WaitForHealthAsync(LocalServiceInfo info, CancellationToken cancellationToken)
    {
        var deadline = DateTimeOffset.UtcNow.AddSeconds(15);
        while (DateTimeOffset.UtcNow < deadline)
        {
            cancellationToken.ThrowIfCancellationRequested();
            if (_process is { HasExited: true } child)
            {
                int? exitCode = null;
                try { exitCode = child.ExitCode; }
                catch (Exception error) when (error is InvalidOperationException or System.ComponentModel.Win32Exception) { }
                StartupFailure = new("early-exit", exitCode);
                throw new InvalidOperationException("本机数据服务启动后立即退出，请检查安装资源或数据目录权限。");
            }
            var version = await ReadHealthVersionAsync(info, cancellationToken).ConfigureAwait(false);
            if (version is not null)
            {
                if (string.Equals(version, ExpectedAppVersion, StringComparison.Ordinal)) return;
                StartupFailure = new("health-version");
                throw new InvalidOperationException($"检测到知客安装文件混装：桌面程序 {ExpectedAppVersion} 与本机资源 {version} 不一致。请使用同一版本的安装包修复安装，程序不会回退到旧资源。");
            }
            await Task.Delay(150, cancellationToken).ConfigureAwait(false);
        }
        StartupFailure = new("health-timeout");
        throw new TimeoutException("本机数据服务启动超时，请重试或检查本机数据目录。");
    }

    private void EnsureResources()
    {
        if (!File.Exists(Path.Combine(_resourceRoot, "node.exe")) || !File.Exists(Path.Combine(_resourceRoot, "server.mjs")))
        {
            StartupFailure = new("resource-missing");
            throw new InvalidOperationException("本机数据服务资源不完整，请重新安装知客。");
        }
    }

    private async Task<LocalServiceInfo> StartProcessAsync(int port, string token, CancellationToken cancellationToken)
    {
        StartupFailure = null;
#if S5_QA_ISOLATED
        try { S5QaRuntime.ValidateOwnedTree(_dataRoot); }
        catch
        {
            StartupFailure = new("data-boundary");
            throw;
        }
#endif
        var startInfo = new ProcessStartInfo
        {
            FileName = Path.Combine(_resourceRoot, "node.exe"),
            WorkingDirectory = _resourceRoot,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardOutput = true,
            RedirectStandardError = true,
        };
        startInfo.ArgumentList.Add(Path.Combine(_resourceRoot, "server.mjs"));
        // Environment variables are configuration input, not authority. Normal
        // builds must never inherit development/test gates from the parent.
        // Retain Windows/runtime environment; rebuild only our own namespace.
        foreach (var key in startInfo.Environment.Keys.Where(key =>
                     key.StartsWith("ZHIKE_", StringComparison.OrdinalIgnoreCase)).ToArray())
            startInfo.Environment.Remove(key);
        startInfo.Environment["ZHIKE_DATA_DIR"] = _dataRoot;
        startInfo.Environment["ZHIKE_PORT"] = port.ToString(System.Globalization.CultureInfo.InvariantCulture);
        startInfo.Environment["ZHIKE_API_TOKEN"] = token;
        startInfo.Environment["ZHIKE_WS_CAPTURE_TOKEN"] = _captureToken;
        startInfo.Environment["ZHIKE_SHUTDOWN_TOKEN"] = token;
        startInfo.Environment["ZHIKE_PARENT_PID"] = Environment.ProcessId.ToString(System.Globalization.CultureInfo.InvariantCulture);
        startInfo.Environment["ZHIKE_STORAGE_MODE"] = "local";
#if !S5_QA_ISOLATED && !STAGE51_ISOLATED_UI
        if (File.Exists(Path.Combine(_resourceRoot, "..", "dedicated-directory", "inline-archive-service.mjs")))
            startInfo.Environment["ZHIKE_INLINE_PRIVATE_ARCHIVE"] = "1";
#endif
#if S5_QA_ISOLATED
        // Node must not preload scripts or modules from a developer or
        // production environment in this separate package.
        startInfo.Environment.Remove("NODE_OPTIONS");
        startInfo.Environment.Remove("NODE_PATH");
        if (S5QaRuntime.CustomerWorkspaceEnabled)
        {
            startInfo.Environment["LOCALAPPDATA"] = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            startInfo.Environment["ZHIKE_V9_CUSTOMER_QA"] = "1";
        }
        startInfo.Environment["ZHIKE_S5_QA"] = "1";
        if (S5QaRuntime.LiveWhatsAppAllowed && !S5QaRuntime.CustomerWorkspaceEnabled)
            startInfo.Environment["ZHIKE_S5_PRIVATE_ARCHIVE"] = "1";
#endif
#if STAGE51_ISOLATED_UI
        if (!string.Equals(Path.GetFullPath(_dataRoot), Stage51Isolation.DataRoot, StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException("Isolated sidecar data root mismatch.");
        startInfo.Environment["ZHIKE_GROUP_MANAGER_MODE"] = "isolated";
        startInfo.Environment["ZHIKE_STAGE3_MOCK"] = "1";
        startInfo.Environment["ZHIKE_FENCING_MODE"] = "isolated";
        startInfo.Environment["ZHIKE_AI_PIPELINE_MODE"] = "isolated";
        startInfo.Environment["ZHIKE_STAGE4_MOCK"] = "1";
#endif
        Process process;
        try { process = Process.Start(startInfo) ?? throw new InvalidOperationException("无法启动本机数据服务。"); }
        catch
        {
            StartupFailure = new("process-start");
            throw;
        }
        _process = process;
        _info = new LocalServiceInfo(new Uri($"http://127.0.0.1:{port}/"), token, port);
        try
        {
            process.OutputDataReceived += (_, e) => { if (!string.IsNullOrWhiteSpace(e.Data)) Debug.WriteLine($"[ZhikeLocal] {e.Data}"); };
            process.ErrorDataReceived += (_, e) => { if (!string.IsNullOrWhiteSpace(e.Data)) Debug.WriteLine($"[ZhikeLocal:error] {e.Data}"); };
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
#if STAGE51_ISOLATED_UI
            Stage51Isolation.PublishConnection(_info);
#endif
            await WaitForHealthAsync(_info, cancellationToken).ConfigureAwait(false);
            cancellationToken.ThrowIfCancellationRequested();
            _ready = true;
#if STAGE51_ISOLATED_UI
            Stage51Isolation.Record("sidecar-ready", new { _info.Port });
#endif
            return _info;
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            // A startup cancelled before health must not leave an owned process
            // published as the next attempt's endpoint.
            try { await StopCoreAsync(CancellationToken.None).ConfigureAwait(false); }
            catch (Exception error) { Debug.WriteLine($"[ZhikeLocal] Cancelled startup cleanup failed: {error.GetType().Name}"); }
            throw;
        }
        catch (Exception error) when (error is not OperationCanceledException)
        {
            StartupFailure ??= new("process-initialization");
            throw;
        }
    }

    private static int FindFreePort()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        return ((IPEndPoint)listener.LocalEndpoint).Port;
    }

    public async ValueTask DisposeAsync()
    {
        try { await StopAsync(); } catch { }
        _http.Dispose();
        _gate.Dispose();
    }
}
