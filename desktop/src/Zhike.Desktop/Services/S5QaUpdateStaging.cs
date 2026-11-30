#if S5_QA_ISOLATED
using System.Globalization;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;

namespace Zhike.Desktop.Services;

internal sealed class S5QaUpdateStaging : IDisposable
{
    private const string InstallerName = "update.exe";
    private const string StagingRootName = "updates-staging";
    private const string HandoffMarkerName = ".s5-qa-update-handoff";
    private const string HandoffMarkerVersion = "zhike-s5-qa-updater-v1";
    private const string PathError = "staging-path-unverified";

    private bool _disposed;
    private bool _retained;
    internal S5QaDataBoundary Qa { get; }
    internal string AttemptDirectory { get; }
    public string InstallerPath { get; }

    private S5QaUpdateStaging(S5QaDataBoundary qa, string attempt)
    {
        Qa = qa;
        AttemptDirectory = attempt;
        InstallerPath = Path.Combine(attempt, InstallerName);
    }

    internal static S5QaDataBoundary RequireQaRoot(string qaRoot)
    {
        try
        {
            if (!Path.IsPathFullyQualified(qaRoot)) throw new S5QaUpdateException(PathError);
            var root = Path.TrimEndingDirectorySeparator(Path.GetFullPath(qaRoot));
            var local = Path.GetDirectoryName(root) ?? throw new S5QaUpdateException(PathError);
            var boundary = new S5QaDataBoundary(local);
            var pathComparison = OperatingSystem.IsWindows() ? StringComparison.OrdinalIgnoreCase : StringComparison.Ordinal;
            if (!string.Equals(root, boundary.Root, pathComparison)) throw new S5QaUpdateException(PathError);
            var marker = boundary.RequireOwnedPath(Path.Combine(root, ".s5-qa-data"));
            if (new FileInfo(marker).Length != "zhike-s5-qa-data-v1".Length
                || File.ReadAllText(marker) != "zhike-s5-qa-data-v1")
                throw new S5QaUpdateException(PathError);
            return boundary;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or ArgumentException
            || error is InvalidOperationException and not S5QaUpdateException)
        {
            throw new S5QaUpdateException(PathError);
        }
    }

    public static S5QaUpdateStaging Create(string qaRoot)
    {
        var qa = RequireQaRoot(qaRoot);
        try
        {
            var staging = qa.RequireOwnedPath(Path.Combine(qa.Root, StagingRootName));
            if (!Directory.Exists(staging)) CreatePrivateDirectory(staging);
            var attempt = qa.RequireOwnedPath(Path.Combine(staging, Guid.NewGuid().ToString("N")));
            if (File.Exists(attempt) || Directory.Exists(attempt)) throw new S5QaUpdateException(PathError);
            CreatePrivateDirectory(attempt);
            qa.RequireOwnedPath(attempt);
            if (Directory.EnumerateFileSystemEntries(attempt).Any()) throw new S5QaUpdateException(PathError);
            return new S5QaUpdateStaging(qa, attempt);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException
            || error is InvalidOperationException and not S5QaUpdateException)
        {
            throw new S5QaUpdateException(PathError);
        }
    }

    private static void CreatePrivateDirectory(string path)
    {
        if (OperatingSystem.IsWindows())
        {
            using var identity = WindowsIdentity.GetCurrent();
            var owner = identity.User ?? throw new S5QaUpdateException(PathError);
            var security = new DirectorySecurity();
            security.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
            security.SetOwner(owner);
            security.AddAccessRule(new FileSystemAccessRule(owner, FileSystemRights.FullControl,
                InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
            new DirectoryInfo(path).Create(security);
        }
        else
            Directory.CreateDirectory(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
    }

    internal FileStream OpenInstaller(FileShare share)
    {
        ObjectDisposedException.ThrowIf(_disposed, this);
        FileStream? file = null;
        try
        {
            var path = Qa.RequireOwnedPath(InstallerPath);
            if ((File.GetAttributes(path) & (FileAttributes.Directory | FileAttributes.ReparsePoint | FileAttributes.Device)) != 0)
                throw new S5QaUpdateException(PathError);
            file = new FileStream(path, FileMode.Open, FileAccess.Read, share, 64 * 1024,
                FileOptions.SequentialScan | FileOptions.Asynchronous);
            Qa.RequireOwnedPath(path);
            if (OperatingSystem.IsWindows() && (!GetFileInformationByHandle(file.SafeFileHandle, out var information)
                || information.NumberOfLinks != 1 || (information.FileAttributes & (uint)FileAttributes.ReparsePoint) != 0))
                throw new S5QaUpdateException(PathError);
            return file;
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidOperationException)
        {
            file?.Dispose();
            if (error is S5QaUpdateException) throw;
            throw new S5QaUpdateException(PathError);
        }
    }

    internal void RetainForInstaller() => _retained = true;

    internal void WriteHandoffMarker(S5QaUpdateManifest manifest)
    {
        var path = Qa.RequireOwnedPath(Path.Combine(AttemptDirectory, HandoffMarkerName));
        var run = manifest.WindowsRunId.ToString(CultureInfo.InvariantCulture);
        var contents = $"{HandoffMarkerVersion}\n{Path.GetFileName(AttemptDirectory)}\n{run}\n{manifest.SourceCommit}";
        if (File.Exists(path))
        {
            if (ReadHandoffMarker(path) != contents) throw new S5QaUpdateException(PathError);
            return;
        }
        using var file = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None);
        using var writer = new StreamWriter(file);
        writer.Write(contents);
    }

    public static void CleanupInstalled(string qaRoot, S5QaUpdateBundle installed)
    {
        var qa = RequireQaRoot(qaRoot);
        try
        {
            var staging = qa.RequireOwnedPath(Path.Combine(qa.Root, StagingRootName));
            if (!Directory.Exists(staging)) return;
            foreach (var attempt in Directory.EnumerateDirectories(staging).Take(64))
                TryCleanupAttempt(qa, attempt, installed);
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidOperationException)
        {
            // Cleanup is best effort and never widens the staging trust boundary.
        }
    }

    private static void TryCleanupAttempt(S5QaDataBoundary qa, string attempt, S5QaUpdateBundle installed)
    {
        try
        {
            var name = Path.GetFileName(attempt);
            if (!Guid.TryParseExact(name, "N", out var id) || id.ToString("N") != name) return;
            var path = qa.RequireOwnedPath(attempt);
            var marker = qa.RequireOwnedPath(Path.Combine(path, HandoffMarkerName));
            var contents = ReadHandoffMarker(marker)?.Split('\n');
            if (contents is not [HandoffMarkerVersion, var owner, var runString, var commit] || owner != name
                || !long.TryParse(runString, NumberStyles.None, CultureInfo.InvariantCulture, out var run) || run < 1
                || commit.Length != 40 || !commit.All(c => char.IsAsciiDigit(c) || c is >= 'a' and <= 'f')) return;

            var installedAtOrAfter = installed.WindowsRunId > run
                || (installed.WindowsRunId == run && installed.SourceCommit == commit);
            if (!installedAtOrAfter && File.GetLastWriteTimeUtc(marker) > DateTime.UtcNow.AddDays(-7)) return;
            if (Directory.EnumerateFileSystemEntries(path).Any(entry =>
                Path.GetFileName(entry) is not (HandoffMarkerName or InstallerName))) return;

            var installer = qa.RequireOwnedPath(Path.Combine(path, InstallerName));
            if (File.Exists(installer))
            {
                // Write access fails while Windows still has this installer mapped as an image.
                using (var idle = new FileStream(installer, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
                {
                    if (OperatingSystem.IsWindows() && (!GetFileInformationByHandle(idle.SafeFileHandle, out var information)
                        || information.NumberOfLinks != 1 || (information.FileAttributes & (uint)FileAttributes.ReparsePoint) != 0)) return;
                }
                File.Delete(qa.RequireOwnedPath(installer));
            }
            File.Delete(qa.RequireOwnedPath(marker));
            Directory.Delete(qa.RequireOwnedPath(path));
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidOperationException)
        {
            // Leave active, inaccessible, or unexpectedly changed attempts intact.
        }
    }

    private static string? ReadHandoffMarker(string path)
    {
        if ((File.GetAttributes(path) & (FileAttributes.Directory | FileAttributes.Device | FileAttributes.ReparsePoint)) != 0) return null;
        using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        if (file.Length is < 1 or > 160) return null;
        using var reader = new StreamReader(file);
        return reader.ReadToEnd();
    }

    public void Dispose()
    {
        if (_disposed) return;
        _disposed = true;
        if (_retained) return;
        try
        {
            RemoveFile(InstallerPath);
            RemoveFile(Path.Combine(AttemptDirectory, "channel-pending.json"));
            RemoveFile(Path.Combine(AttemptDirectory, HandoffMarkerName));
            Directory.Delete(Qa.RequireOwnedPath(AttemptDirectory));
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or InvalidOperationException)
        {
            // Do not follow a replaced path or remove unexpected contents.
        }
    }

    private void RemoveFile(string path)
    {
        Qa.RequireOwnedPath(path);
        File.Delete(path);
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct FileInformation
    {
        public uint FileAttributes;
        public System.Runtime.InteropServices.ComTypes.FILETIME CreationTime;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastAccessTime;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWriteTime;
        public uint VolumeSerialNumber;
        public uint FileSizeHigh;
        public uint FileSizeLow;
        public uint NumberOfLinks;
        public uint FileIndexHigh;
        public uint FileIndexLow;
    }

    [DllImport("kernel32.dll", SetLastError = true, ExactSpelling = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool GetFileInformationByHandle(SafeFileHandle file, out FileInformation information);
}
#endif
