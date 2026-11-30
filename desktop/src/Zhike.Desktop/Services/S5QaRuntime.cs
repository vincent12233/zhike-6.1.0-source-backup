#if S5_QA_ISOLATED
using Microsoft.Win32;
using Microsoft.Win32.SafeHandles;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;

namespace Zhike.Desktop.Services;

internal enum S5QaLaunchMode { Offline, Scan, CustomerWorkspace }

internal static class S5QaRuntime
{
    public const string AppUserModelId = "Zhike.S5.Acceptance";
    public const string LiveSwitch = "--enable-live-whatsapp";
    public const string CustomerSwitch = "--test-customer-workspace";
    public static bool CustomerWorkspaceEnabled { get; private set; }
    private static S5QaDataBoundary? _data;
    private static FileStream? _instanceLock;
    public static bool LiveWhatsAppAllowed { get; private set; }

    [SupportedOSPlatform("windows")]
    public static bool Initialize(string[] arguments)
    {
        var mode = ParseLaunchMode(arguments);
        if (_instanceLock is not null) throw new InvalidOperationException("S5 QA 已初始化。");
        var local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        var appId = ResolveAppUserModelId(AppContext.BaseDirectory, local, mode);
        if (SetCurrentProcessExplicitAppUserModelID(appId) < 0)
            throw new InvalidOperationException("无法设置 S5 QA 的独立 Windows 应用身份。");
        RejectWebViewPolicies();
        foreach (var key in Environment.GetEnvironmentVariables().Keys.OfType<string>()
                     .Where(key => key.StartsWith("WEBVIEW2_", StringComparison.OrdinalIgnoreCase)).ToArray())
            Environment.SetEnvironmentVariable(key, null);

        var customerWorkspace = mode == S5QaLaunchMode.CustomerWorkspace;
        if (customerWorkspace && MessageBoxW(IntPtr.Zero,
            "仅使用经授权的测试账号、测试群和测试成员。启用群监测后，身份已核实的新成员会登记到独立测试客户库。普通 WS 可依据已授权的一对一聊天补充测试资料。打开测试群可能更改已读状态。\n\n是否开启本次客户档案验收？",
            "知客 · 客户档案验收", 0x134) != 6) return false;

        var data = new S5QaDataBoundary(local, customerWorkspace);
        _instanceLock = data.Acquire();
        _data = data;
        CustomerWorkspaceEnabled = customerWorkspace;
        LiveWhatsAppAllowed = customerWorkspace || (mode == S5QaLaunchMode.Scan && MessageBoxW(IntPtr.Zero,
            "此操作将连接真实 WhatsApp 并显示扫码页。只使用经授权的测试账号、联系人及群组。打开测试群可能更新已读状态。\n\n是否启用此次 S5 QA 进程的真实测试连接？",
            "知客 S5 QA · 真实 WS 测试", 0x134) == 6);
        return true;
    }

    internal static S5QaLaunchMode ParseLaunchMode(IReadOnlyList<string> arguments) => arguments switch
    {
        [] => S5QaLaunchMode.Offline,
        [LiveSwitch] => S5QaLaunchMode.Scan,
        [CustomerSwitch] => S5QaLaunchMode.CustomerWorkspace,
        _ => throw new InvalidOperationException("S5 QA 启动参数无效，无法覆盖测试数据目录。")
    };

    internal static string ResolveAppUserModelId(string executableDirectory, string localAppData, S5QaLaunchMode mode)
    {
        const string recoveryDirectoryName = "ZhikeS5QaRecovery";
        var localDirectory = Path.TrimEndingDirectorySeparator(Path.GetFullPath(localAppData));
        var directory = Path.TrimEndingDirectorySeparator(Path.GetFullPath(executableDirectory));
        var recoverySuffix = string.Empty;
        var directoryName = Path.GetFileName(directory);
        if (string.Equals(Path.GetDirectoryName(directory), localDirectory, StringComparison.OrdinalIgnoreCase)
            && directoryName.StartsWith(recoveryDirectoryName, StringComparison.OrdinalIgnoreCase))
        {
            var slotName = directoryName[recoveryDirectoryName.Length..];
            if (slotName.Length == 0)
                recoverySuffix = ".Recovery";
            else if (int.TryParse(slotName, NumberStyles.None, CultureInfo.InvariantCulture, out var slot)
                && slot is >= 2 and <= 32 && slotName == slot.ToString(CultureInfo.InvariantCulture))
                recoverySuffix = ".Recovery" + slotName;
        }
        // Match the identity of the shortcut that launched this process even
        // if the operator declines the separate real-connection consent.
        return AppUserModelId + recoverySuffix + (mode switch
        {
            S5QaLaunchMode.Scan => ".Scan",
            S5QaLaunchMode.CustomerWorkspace => ".Customers",
            _ => string.Empty,
        });
    }

    public static string MapDataPath(string path)
        => (_data ?? throw new InvalidOperationException("S5 QA 数据目录尚未初始化。")).MapDataPath(path);

    public static string RequireOwnedPath(string path)
        => (_data ?? throw new InvalidOperationException("S5 QA 数据目录尚未初始化。")).RequireOwnedPath(path);

    public static void ValidateOwnedTree(string path)
        => (_data ?? throw new InvalidOperationException("S5 QA 数据目录尚未初始化。")).ValidateOwnedTree(path);

    public static void ReportLaunchFailure()
        => MessageBoxW(IntPtr.Zero,
            "无法验证 S5 QA 的独立 Windows 身份、启动参数、WebView2 策略或数据目录。请关闭其他 S5 QA 实例并核对测试配置。正式版不会被打开。",
            "知客 S5 QA · 启动受阻", 0x10);

    [SupportedOSPlatform("windows")]
    private static void RejectWebViewPolicies()
    {
        // Group policy can override the explicit UDF or browser arguments
        // before a Core exists. Refuse a QA launch before opening any browser.
        const string root = @"SOFTWARE\Policies\Microsoft\Edge\WebView2";
        var settings = new[] { "UserDataFolder", "BrowserExecutableFolder", "AdditionalBrowserArguments" };
        foreach (var hive in new[] { RegistryHive.CurrentUser, RegistryHive.LocalMachine })
        foreach (var view in new[] { RegistryView.Registry64, RegistryView.Registry32 })
        {
            using var registry = RegistryKey.OpenBaseKey(hive, view);
            foreach (var setting in settings)
            {
                using var key = registry.OpenSubKey($@"{root}\{setting}");
                if (key is not null && key.ValueCount > 0)
                    throw new InvalidOperationException("WebView2 策略可覆盖 S5 QA 的 Profile 隔离。");
            }
        }
    }

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int SetCurrentProcessExplicitAppUserModelID(string appId);

    [DllImport("user32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    private static extern int MessageBoxW(IntPtr owner, string text, string caption, uint style);
}

internal sealed class S5QaDataBoundary
{
    public const string DirectoryName = "Zhike6-S5QA";
    public const string CustomerDirectoryName = "Zhike6-V9QA";
    private readonly string _markerName;
    private readonly string _marker;
    private readonly bool _customerWorkspace;
    private const string LockName = ".s5-qa-instance.lock";
    private readonly string _productionRoot;
    public string Root { get; }

    public S5QaDataBoundary(string localAppData, bool customerWorkspace = false)
    {
        if (!Path.IsPathFullyQualified(localAppData) || localAppData.StartsWith(@"\\", StringComparison.Ordinal))
            throw new InvalidOperationException("S5 QA 要求本机测试数据目录。");
        var localRoot = Path.GetFullPath(localAppData);
        if (OperatingSystem.IsWindows() && new DriveInfo(Path.GetPathRoot(localRoot)!).DriveType == DriveType.Network)
            throw new InvalidOperationException("S5 QA 要求本机测试数据目录。");
        _productionRoot = Path.Combine(localRoot, "Zhike6");
        _customerWorkspace = customerWorkspace;
        _markerName = customerWorkspace ? ".v9-customer-qa" : ".s5-qa-data";
        _marker = customerWorkspace ? "zhike-v9-customer-qa-v1" : "zhike-s5-qa-data-v1";
        Root = Path.Combine(localRoot, customerWorkspace ? CustomerDirectoryName : DirectoryName);
    }

    public FileStream Acquire()
    {
        CheckPathChain(Root);
        Directory.CreateDirectory(Root);
        CheckPathChain(Root);
        var ownerLock = new FileStream(RequireOwnedPath(Path.Combine(Root, LockName)), FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
        try
        {
            var markerPath = RequireOwnedPath(Path.Combine(Root, _markerName));
            if (!File.Exists(markerPath))
            {
                if (Directory.EnumerateFileSystemEntries(Root).Any(path => !string.Equals(Path.GetFileName(path), LockName, StringComparison.OrdinalIgnoreCase)))
                    throw new InvalidOperationException("S5 QA 目录未标记且已有数据。");
                using var output = new FileStream(markerPath, FileMode.CreateNew, FileAccess.Write, FileShare.None);
                using var writer = new StreamWriter(output);
                writer.Write(_marker);
            }
            if (new FileInfo(markerPath).Length != _marker.Length || File.ReadAllText(markerPath) != _marker)
                throw new InvalidOperationException("S5 QA 数据目录标记不匹配。");
            CheckOwnedTree(Root, verifyFileLinks: _customerWorkspace && OperatingSystem.IsWindows());
            return ownerLock;
        }
        catch
        {
            ownerLock.Dispose();
            throw;
        }
    }

    public string MapDataPath(string path)
    {
        if (!Path.IsPathFullyQualified(path))
            throw new InvalidOperationException("S5 QA 需要绝对数据路径。");
        var full = Path.GetFullPath(path);
        if (IsAtOrUnder(_productionRoot, full))
            full = Path.Combine(Root, Path.GetRelativePath(_productionRoot, full));
        return RequireOwnedPath(full);
    }

    public string RequireOwnedPath(string path)
    {
        if (!Path.IsPathFullyQualified(path))
            throw new InvalidOperationException("S5 QA 需要绝对数据路径。");
        var full = Path.GetFullPath(path);
        if (!IsAtOrUnder(Root, full))
            throw new InvalidOperationException("S5 QA 不允许读写测试目录之外的数据。");
        CheckPathChain(full);
        return full;
    }

    public void ValidateOwnedTree(string path)
    {
        var full = RequireOwnedPath(path);
        if (Directory.Exists(full)) CheckOwnedTree(full);
    }

    private static bool IsAtOrUnder(string root, string path)
    {
        var relative = Path.GetRelativePath(root, path);
        return !Path.IsPathRooted(relative) && relative != ".."
            && !relative.StartsWith(".." + Path.DirectorySeparatorChar, StringComparison.Ordinal);
    }

    private static void CheckPathChain(string path)
    {
        for (string? entry = path; entry is not null; entry = Path.GetDirectoryName(entry))
        {
            try { RejectReparse(File.GetAttributes(entry)); }
            catch (FileNotFoundException) { }
            catch (DirectoryNotFoundException) { }
        }
    }

    private static void CheckOwnedTree(string root, bool verifyFileLinks = false)
    {
        foreach (var entry in Directory.EnumerateFileSystemEntries(root))
        {
            var attributes = File.GetAttributes(entry);
            RejectReparse(attributes);
            if ((attributes & FileAttributes.Directory) != 0) CheckOwnedTree(entry, verifyFileLinks);
            else if (verifyFileLinks) RequireSingleFileLink(entry);
        }
    }

    // File attributes detect junctions but cannot identify a hard link to a different
    // workspace. Query metadata without read/write access, including the open instance lock.
    private static void RequireSingleFileLink(string path)
    {
        const uint readAttributes = 0x80;
        const uint openExisting = 3;
        const uint openReparsePoint = 0x00200000;
        const int fileStandardInfo = 1;
        using var handle = CreateFileW(path, readAttributes, FileShare.Read | FileShare.Write | FileShare.Delete, IntPtr.Zero,
            openExisting, openReparsePoint, IntPtr.Zero);
        if (handle.IsInvalid || !GetFileInformationByHandleEx(handle, fileStandardInfo, out var info, (uint)Marshal.SizeOf<FileStandardInfo>())
            || info.NumberOfLinks != 1)
            throw new InvalidOperationException("客户档案验收目录含有无法确认归属的文件。");
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct FileStandardInfo
    {
        public long AllocationSize, EndOfFile;
        public uint NumberOfLinks;
        public byte DeletePending, Directory;
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern SafeFileHandle CreateFileW(string fileName, uint desiredAccess, FileShare shareMode,
        IntPtr securityAttributes, uint creationDisposition, uint flags, IntPtr templateFile);

    [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetFileInformationByHandleEx(SafeFileHandle file, int informationClass, out FileStandardInfo info, uint size);

    private static void RejectReparse(FileAttributes attributes)
    {
        if ((attributes & FileAttributes.ReparsePoint) != 0)
            throw new InvalidOperationException("S5 QA 数据目录不能通过链接或重定向打开。");
    }
}
#endif
