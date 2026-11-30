#requires -Version 7.2
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$InstallerPath,
  [Parameter(Mandatory)][string]$OutputDir,
  [Parameter(Mandatory)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ExpectedInstallerSha256,
  [Parameter(Mandatory)][string]$ExpectedInstallPath,
  [ValidateRange(2,32)][int]$FreshNumberedRepairSlot
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$work = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../work/s5-qa')) + [IO.Path]::DirectorySeparatorChar
function Get-OwnedFinishPath([string]$Path) {
  $full = [IO.Path]::GetFullPath($Path)
  if (!$full.StartsWith($work, [StringComparison]::OrdinalIgnoreCase) -or $full -match '["\r\n]') {
    throw 'Wizard smoke paths must stay under work/s5-qa.'
  }
  for ($cursor = $full; $cursor; $cursor = [IO.Path]::GetDirectoryName($cursor)) {
    $entry = Get-Item -LiteralPath $cursor -Force -ErrorAction SilentlyContinue
    if ($entry -and ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'A wizard smoke path is redirected.' }
  }
  return $full
}

$evidence = [ordered]@{
  status = 'Failed'; stage = 'runner-preflight'; windowStationVisible = 'unknown'; wizardObserved = $false
  checkboxFound = $false; checkboxVisible = $false; checkboxUnchecked = $false
  qaProcessLaunched = $false; noRunEntry = $false; exitCode = $null; finishLog = $null
  errorType = 'none'; cleanupErrorType = 'none'
}
$setup = $null
$evidencePath = $null

try {
  if (-not $IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
    throw 'Run this wizard check only on a disposable GitHub-hosted Windows runner.'
  }
  $evidence.stage = 'artifact-preflight'
  $installer = Get-OwnedFinishPath $InstallerPath
  $output = Get-OwnedFinishPath $OutputDir
  $localData = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
  $expectedChoice = '打开知客 S5 扫码验收'
  $evidenceName = 'installer-finish-evidence.json'
  if ($PSBoundParameters.ContainsKey('FreshNumberedRepairSlot')) {
    $number = $FreshNumberedRepairSlot.ToString([Globalization.CultureInfo]::InvariantCulture)
    $fixed = Join-Path $localData "ZhikeS5QaRecovery$number"
    if ([IO.Path]::GetFullPath($ExpectedInstallPath) -ne $fixed -or (Test-Path -LiteralPath $fixed)) {
      throw 'The numbered wizard check requires a fresh fixed S5 QA repair location.'
    }
    $expectedChoice = "打开知客 S5 扫码验收（修复 $number）"
    $evidenceName = "installer-finish-repair-$number-evidence.json"
  } else {
    $primary = Join-Path $localData 'Programs\ZhikeS5Qa'
    if ([IO.Path]::GetFullPath($ExpectedInstallPath) -ne $primary -or
        !(Test-Path -LiteralPath (Join-Path $primary 'Zhike.S5.Acceptance.exe') -PathType Leaf)) {
      throw 'The wizard check requires the existing primary S5 QA installation.'
    }
  }
  if ((Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash -ne $ExpectedInstallerSha256) { throw 'Wizard artifact digest mismatch.' }
  if (Get-Process -Name 'Zhike*' -ErrorAction SilentlyContinue) { throw 'Close the smoke-owned S5 QA application before the wizard check.' }
  New-Item -ItemType Directory -Path $output -Force | Out-Null
  $evidencePath = Get-OwnedFinishPath (Join-Path $output $evidenceName)
  $log = Join-Path $output ('installer-finish-' + [Guid]::NewGuid().ToString('N') + '.log')
  $evidence.finishLog = [IO.Path]::GetFileName($log)

  $evidence.stage = 'load-native-probe'
  # Inno Setup 7.1.1 exposes its checklist through WM_GETOBJECT and IAccessible.
  # List selection (LB_GETSEL) does not report whether a checkbox is checked.
  if (-not ('ZhikeS5FinishProbe' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;

public static class ZhikeS5FinishProbe
{
    private delegate bool WindowCallback(IntPtr window, IntPtr data);
    [StructLayout(LayoutKind.Sequential)] private struct Rect { public int Left, Top, Right, Bottom; }
    [StructLayout(LayoutKind.Sequential)] private struct ObjectFlags { public int Inherit, Reserved; public uint Flags; }
    [DllImport("user32.dll")] private static extern bool EnumWindows(WindowCallback callback, IntPtr data);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, WindowCallback callback, IntPtr data);
    [DllImport("user32.dll")] private static extern bool IsChild(IntPtr parent, IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll")] private static extern bool GetWindowRect(IntPtr window, out Rect bounds);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out int processId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder text, int capacity);
    [DllImport("user32.dll", SetLastError = true)] private static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] private static extern IntPtr GetProcessWindowStation();
    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern bool GetUserObjectInformation(IntPtr handle, int index, out ObjectFlags flags, int size, out int needed);
    [DllImport("oleacc.dll")]
    private static extern int AccessibleObjectFromWindow(IntPtr window, uint objectId, ref Guid iid, out Accessible item);

    // Initial methods of the documented IAccessible dual interface, in vtable order.
    [ComImport, Guid("618736E0-3C3D-11CF-810C-00AA00389B71"), InterfaceType(ComInterfaceType.InterfaceIsDual)]
    private interface Accessible
    {
        [PreserveSig] int GetParent([MarshalAs(UnmanagedType.IDispatch)] out object parent);
        [PreserveSig] int GetChildCount(out int count);
        [PreserveSig] int GetChild([MarshalAs(UnmanagedType.Struct)] object child, [MarshalAs(UnmanagedType.IDispatch)] out object accessible);
        [PreserveSig] int GetName([MarshalAs(UnmanagedType.Struct)] object child, [MarshalAs(UnmanagedType.BStr)] out string name);
        [PreserveSig] int GetValue([MarshalAs(UnmanagedType.Struct)] object child, [MarshalAs(UnmanagedType.BStr)] out string value);
        [PreserveSig] int GetDescription([MarshalAs(UnmanagedType.Struct)] object child, [MarshalAs(UnmanagedType.BStr)] out string description);
        [PreserveSig] int GetRole([MarshalAs(UnmanagedType.Struct)] object child, [MarshalAs(UnmanagedType.Struct)] out object role);
        [PreserveSig] int GetState([MarshalAs(UnmanagedType.Struct)] object child, [MarshalAs(UnmanagedType.Struct)] out object state);
    }

    public static bool StationVisible()
    {
        if (!GetUserObjectInformation(GetProcessWindowStation(), 1, out var flags, Marshal.SizeOf<ObjectFlags>(), out _))
            throw new Win32Exception(Marshal.GetLastWin32Error());
        return (flags.Flags & 1) != 0;
    }

    public static IntPtr[] FindWizards(int[] processIds)
    {
        var owned = new HashSet<int>(processIds);
        var wizards = new List<IntPtr>();
        EnumWindows((window, _) => {
            GetWindowThreadProcessId(window, out var pid);
            if (owned.Contains(pid) && Visible(window) && ClassName(window) == "TWizardForm") wizards.Add(window);
            return true;
        }, IntPtr.Zero);
        return wizards.ToArray();
    }

    public static IntPtr FindButton(IntPtr wizard, string caption)
    {
        if (!Visible(wizard) || !IsWindowEnabled(wizard)) return IntPtr.Zero;
        IntPtr button = IntPtr.Zero;
        foreach (var child in Children(wizard)) {
            if (!IsWindowEnabled(child) || (ClassName(child) != "TNewButton" && ClassName(child) != "Button")) continue;
            // GetWindowText cannot read another process's child control caption.
            var text = new StringBuilder(128);
            if (SendMessageTimeout(child, 0x000D, new IntPtr(text.Capacity), text, 2, 1000, out _) == IntPtr.Zero || text.ToString() != caption) continue;
            if (button != IntPtr.Zero) throw new InvalidOperationException("Ambiguous installer navigation button.");
            button = child;
        }
        return button;
    }

    [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wParam, [Out] StringBuilder text, uint flags, uint timeout, out IntPtr result);

    public static int OwnerProcessId(IntPtr window)
    {
        GetWindowThreadProcessId(window, out var processId);
        return processId;
    }

    public static void ClickButton(IntPtr wizard, int expectedOwner, string caption)
    {
        var button = FindButton(wizard, caption);
        if (button == IntPtr.Zero || expectedOwner <= 0 || OwnerProcessId(wizard) != expectedOwner ||
            OwnerProcessId(button) != expectedOwner || !IsChild(wizard, button) ||
            !PostMessage(button, 0x00F5, IntPtr.Zero, IntPtr.Zero))
            throw new InvalidOperationException("The scoped installer navigation button could not be invoked.");
    }

    // Return null while the finish checklist is being mounted. Once mounted,
    // an unknown, extra, hidden, checked, or mixed row is a safety failure.
    public static bool? IsUncheckedLaunchChoice(IntPtr wizard, string name, out bool found)
    {
        found = false;
        var rows = new List<bool>();
        foreach (var child in Children(wizard)) {
            if (ClassName(child) != "TNewCheckListBox") continue;
            var iid = typeof(Accessible).GUID;
            Marshal.ThrowExceptionForHR(AccessibleObjectFromWindow(child, 0xFFFFFFFC, ref iid, out var accessible));
            try {
                Marshal.ThrowExceptionForHR(accessible.GetChildCount(out var count));
                if (count < 0 || count > 16) throw new InvalidOperationException("Unexpected installer finish choice count.");
                for (var id = 1; id <= count; id++) {
                    var hr = accessible.GetName(id, out var label);
                    Marshal.ThrowExceptionForHR(hr);
                    Marshal.ThrowExceptionForHR(accessible.GetRole(id, out var role));
                    bool matches = hr == 0 && label == name && role is int kind && kind == 0x2C;
                    found |= matches;
                    Marshal.ThrowExceptionForHR(accessible.GetState(id, out var state));
                    rows.Add(matches &&
                        state is int flags && (flags & (0x1 | 0x10 | 0x20 | 0x8000 | 0x10000)) == 0);
                }
            } finally { Marshal.ReleaseComObject(accessible); }
        }
        if (rows.Count == 0) return null;
        return rows.Count == 1 && rows[0];
    }

    public static void FinishUnchecked(IntPtr wizard, int expectedOwner, string caption, string name)
    {
        if (OwnerProcessId(wizard) != expectedOwner || IsUncheckedLaunchChoice(wizard, name, out _) != true)
            throw new InvalidOperationException("The unchecked finish choice changed before finishing.");
        ClickButton(wizard, expectedOwner, caption);
    }

    private static IEnumerable<IntPtr> Children(IntPtr wizard)
    {
        var children = new List<IntPtr>();
        EnumChildWindows(wizard, (window, _) => { if (Visible(window)) children.Add(window); return true; }, IntPtr.Zero);
        return children;
    }

    private static bool Visible(IntPtr window)
        => IsWindowVisible(window) && GetWindowRect(window, out var bounds) && bounds.Left < bounds.Right && bounds.Top < bounds.Bottom;

    private static string ClassName(IntPtr window)
    {
        var name = new StringBuilder(100);
        GetClassName(window, name, name.Capacity);
        return name.ToString();
    }
}
'@
  }

  function Get-OwnedSetupIds([Diagnostics.Process]$Process) {
    $ids = [Collections.Generic.List[int]]::new()
    $ids.Add($Process.Id)
    for ($index = 0; $index -lt $ids.Count; $index++) {
      foreach ($child in Get-CimInstance -ClassName Win32_Process -Filter "ParentProcessId = $($ids[$index])" -OperationTimeoutSec 3) {
        if ($child.SessionId -eq $Process.SessionId -and !$ids.Contains([int]$child.ProcessId)) { $ids.Add([int]$child.ProcessId) }
      }
      if ($ids.Count -gt 12) { throw 'Unexpected size of the installer process tree.' }
    }
    return $ids.ToArray()
  }

  try { $evidence.windowStationVisible = [ZhikeS5FinishProbe]::StationVisible() }
  catch { $evidence.windowStationVisible = 'unknown' }
  $evidence.stage = 'launch-installer'
  $setup = Start-Process -FilePath $installer -ArgumentList @('/SP-', '/LANG=chinesesimp', '/NORESTART', ('/LOG="{0}"' -f $log)) -PassThru
  $null = $setup.Handle
  $evidence.stage = 'locate-owned-wizard'
  $clock = [Diagnostics.Stopwatch]::StartNew()
  $wizard = [IntPtr]::Zero
  do {
    if ($setup.HasExited) { throw 'The installer exited before opening its interactive wizard.' }
    $found = @([ZhikeS5FinishProbe]::FindWizards(@(Get-OwnedSetupIds $setup)))
    if ($found.Count -gt 1) { throw 'The installer owns multiple visible setup wizards.' }
    if ($found.Count -eq 1) { $wizard = $found[0]; break }
    Start-Sleep -Milliseconds 250
  } while ($clock.Elapsed.TotalSeconds -lt 15)
  if ($wizard -eq [IntPtr]::Zero) {
    $evidence.stage = 'verify-window-station'
    $evidence.windowStationVisible = [ZhikeS5FinishProbe]::StationVisible()
    if ($evidence.windowStationVisible) { throw 'The installer did not open a visible wizard in the current window station.' }
    $evidence.status = 'NotTested'
    $evidence.stage = 'no-accessible-window-before-installation'
    return [pscustomobject]$evidence
  }
  $evidence.wizardObserved = $true
  $evidence.stage = 'verify-wizard-owner'
  $wizardOwner = [ZhikeS5FinishProbe]::OwnerProcessId($wizard)
  if ($wizardOwner -notin @(Get-OwnedSetupIds $setup)) { throw 'The observed wizard lost its owned process identity.' }

  $evidence.stage = 'navigate-to-install'
  $advanced = $false
  while ([ZhikeS5FinishProbe]::FindButton($wizard, '安装(&I)') -eq [IntPtr]::Zero) {
    if ($setup.HasExited -or $clock.Elapsed.TotalSeconds -ge 30) { throw 'The installer did not reach its expected installation button.' }
    if (!$advanced -and [ZhikeS5FinishProbe]::FindButton($wizard, '下一步(&N) >') -ne [IntPtr]::Zero) {
      [ZhikeS5FinishProbe]::ClickButton($wizard, $wizardOwner, '下一步(&N) >')
      $advanced = $true
    }
    Start-Sleep -Milliseconds 250
  }
  $evidence.stage = 'invoke-install'
  [ZhikeS5FinishProbe]::ClickButton($wizard, $wizardOwner, '安装(&I)')

  $evidence.stage = 'wait-for-finish-page'
  $clock.Restart()
  do {
    if ($setup.HasExited -or $clock.Elapsed.TotalSeconds -ge 120 -or [ZhikeS5FinishProbe]::OwnerProcessId($wizard) -ne $wizardOwner) {
      throw 'The installer did not reach a verifiable finish page.'
    }
    if ([ZhikeS5FinishProbe]::FindButton($wizard, '完成(&F)') -ne [IntPtr]::Zero) {
      $evidence.stage = 'inspect-finish-choice'
      $found = $false
      $unchecked = [ZhikeS5FinishProbe]::IsUncheckedLaunchChoice($wizard, $expectedChoice, [ref]$found)
      $evidence.checkboxFound = $found
      if ($null -ne $unchecked) { break }
    }
    Start-Sleep -Milliseconds 250
  } while ($true)
  if (!$unchecked) { throw 'The only expected setup finish choice is missing, ambiguous, hidden, or not unchecked.' }
  $evidence.checkboxVisible = $true
  $evidence.checkboxUnchecked = $true
  $evidence.stage = 'invoke-unchecked-finish'
  [ZhikeS5FinishProbe]::FinishUnchecked($wizard, $wizardOwner, '完成(&F)', $expectedChoice)

  $evidence.stage = 'verify-no-launch'
  if (!$setup.WaitForExit(20000)) { throw 'The verified unchecked installer did not exit after Finish.' }
  $evidence.exitCode = $setup.ExitCode
  if ($setup.ExitCode -ne 0) { throw 'The interactive S5 installer reported failure.' }
  $evidence.qaProcessLaunched = [bool](Get-Process -Name 'Zhike.S5.Acceptance' -ErrorAction SilentlyContinue)
  $evidence.noRunEntry = (Test-Path -LiteralPath $log -PathType Leaf) -and
    !(Select-String -LiteralPath $log -SimpleMatch '-- Run entry --' -Quiet)
  if ($evidence.qaProcessLaunched -or !$evidence.noRunEntry) { throw 'Finishing with the launch checkbox unchecked did not preserve the no-launch boundary.' }
  $evidence.status = 'Passed'
  $evidence.stage = 'complete'
  return [pscustomobject]$evidence
} catch {
  $evidence.errorType = $_.Exception.GetBaseException().GetType().Name
  throw
} finally {
  try {
    if ($setup) {
      # Do not close a wizard through its UI if the finish state wasn't verified.
      if (!$setup.HasExited) {
        $setup.Kill($true)
        if (!$setup.WaitForExit(5000)) { throw 'The owned installer did not exit during cleanup.' }
      }
      $setup.Dispose()
    }
  } catch {
    $evidence.status = 'Failed'
    $evidence.cleanupErrorType = $_.Exception.GetBaseException().GetType().Name
    throw
  } finally {
    Write-Host ('S5 finish wizard status={0} stage={1} stationVisible={2} wizardObserved={3} checkboxFound={4} checkboxUnchecked={5} exception={6} cleanupException={7}' -f
      $evidence.status, $evidence.stage, $evidence.windowStationVisible, $evidence.wizardObserved, $evidence.checkboxFound,
      $evidence.checkboxUnchecked, $evidence.errorType, $evidence.cleanupErrorType)
    if ($evidencePath) { $evidence | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath $evidencePath -Encoding UTF8 }
  }
}
