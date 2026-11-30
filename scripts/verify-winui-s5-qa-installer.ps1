#requires -Version 7.2
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$InstallerPath,
  [Parameter(Mandatory)][string]$StageDir,
  [Parameter(Mandatory)][string]$OutputDir,
  [Parameter(Mandatory)][string]$FlaUiProbePath
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
  throw 'Run the S5 QA installer smoke only on a disposable GitHub-hosted Windows runner.'
}

$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$work = (Join-Path $repo 'work\s5-qa') + '\'
$localAppData = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
$desktop = [Environment]::GetFolderPath([Environment+SpecialFolder]::DesktopDirectory)
$programs = [Environment]::GetFolderPath([Environment+SpecialFolder]::Programs)
if (!$localAppData -or !$desktop -or !$programs) { throw 'The test runner needs a local desktop profile.' }
$install = Join-Path $localAppData 'Programs\ZhikeS5Qa'
$data = Join-Path $localAppData 'Zhike6-S5QA'
$customerData = Join-Path $localAppData 'Zhike6-V9QA'
$productionInstall = Join-Path $localAppData 'Programs\ZhikeNative'
$productionData = Join-Path $localAppData 'Zhike6'
$appName = 'Zhike.S5.Acceptance.exe'
$shortcutName = '知客 S5 隔离测试.lnk'
$productionShortcut = Join-Path $desktop '知客工作台.lnk'
$offlineDesktopShortcut = Join-Path $desktop $shortcutName
$customerShortcut = Join-Path $desktop '知客 客户档案验收.lnk'
$qaShortcuts = @(
  [pscustomobject]@{ path = $customerShortcut; location = 'desktop-customers'; expectedArguments = '--test-customer-workspace'; appId = 'Zhike.S5.Acceptance.Customers' }
  [pscustomobject]@{ path = (Join-Path $programs '知客 客户档案验收.lnk'); location = 'start-menu-customers'; expectedArguments = '--test-customer-workspace'; appId = 'Zhike.S5.Acceptance.Customers' }
  [pscustomobject]@{ path = $offlineDesktopShortcut; location = 'desktop'; expectedArguments = ''; appId = 'Zhike.S5.Acceptance' }
  [pscustomobject]@{ path = (Join-Path $programs $shortcutName); location = 'start-menu'; expectedArguments = ''; appId = 'Zhike.S5.Acceptance' }
  [pscustomobject]@{ path = (Join-Path $desktop '知客 S5 扫码验收.lnk'); location = 'desktop-scan'; expectedArguments = '--enable-live-whatsapp'; appId = 'Zhike.S5.Acceptance.Scan' }
  [pscustomobject]@{ path = (Join-Path $programs '知客 S5 扫码验收.lnk'); location = 'start-menu-scan'; expectedArguments = '--enable-live-whatsapp'; appId = 'Zhike.S5.Acceptance.Scan' }
)
$uninstallKey = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall'
$productionId = '{8A2E0A65-B5C8-4F74-9DD9-7AC4CE0A50B3}_is1'
$qaId = '{FBB12D6E-1FA9-4C86-96C9-1A2BFE3A9CD0}_is1'
$legacyId = '{C3EDBD10-E7B9-4C06-A297-6184F7DDE410}_is1'

function Assert-NoLinks([string]$Path) {
  $cursor = [IO.Path]::GetFullPath($Path)
  while ($cursor) {
    $entry = Get-Item -LiteralPath $cursor -Force -ErrorAction SilentlyContinue
    if ($entry -and ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'A smoke directory or file is a reparse point.' }
    $cursor = [IO.Path]::GetDirectoryName($cursor)
  }
}

function Get-WorkPath([string]$Path) {
  $full = [IO.Path]::GetFullPath($Path, $repo)
  if (-not $full.StartsWith($work, [StringComparison]::OrdinalIgnoreCase) -or $full -match '["\r\n]') {
    throw 'S5 smoke paths must stay under work/s5-qa.'
  }
  Assert-NoLinks $full
  return $full
}

function Get-CanonicalShortcutPath([string]$Path) {
  $pathText = [Environment]::ExpandEnvironmentVariables($Path.Trim())
  if ($pathText.Length -ge 2 -and $pathText[0] -eq '"' -and $pathText[-1] -eq '"') {
    $pathText = $pathText.Substring(1, $pathText.Length - 2)
  }
  if ($pathText.StartsWith('\\?\', [StringComparison]::Ordinal)) { $pathText = $pathText.Substring(4) }
  if ($pathText.Length -gt 4096 -or $pathText -notmatch '^[a-z]:\\[^"<>|?*\x00-\x1f]+$') { return $null }
  $full = [IO.Path]::GetFullPath($pathText)
  if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { return $null }
  Assert-NoLinks $full
  $buffer = [Text.StringBuilder]::new(4097)
  $size = [ZhikeS5QaShortcutPaths]::GetLongPathNameW($full, $buffer, [uint32]$buffer.Capacity)
  if ($size -eq 0 -or $size -ge $buffer.Capacity) { return $null }
  return $buffer.ToString()
}

function Get-OwnedUninstaller {
  $registration = Get-ItemProperty -LiteralPath "$currentUserUninstall\$qaId" -ErrorAction SilentlyContinue
  if (!$registration -or $registration.'Inno Setup: App Path' -ne $install -or $registration.DisplayVersion -ne [string]$manifest.version -or
      $registration.UninstallString -notmatch '^"([^"\r\n]+\\unins\d{3}\.exe)"$') { throw 'S5 QA uninstall registration does not match this installation.' }
  $uninstaller = [IO.Path]::GetFullPath($Matches[1])
  if ([IO.Path]::GetDirectoryName($uninstaller) -ne $install -or -not (Test-Path -LiteralPath $uninstaller -PathType Leaf)) {
    throw 'S5 QA uninstaller is outside the QA installation.'
  }
  Assert-NoLinks $uninstaller
  return $uninstaller
}

function Invoke-Inno([string]$Executable, [string]$LogName, [switch]$Setup, [string]$Destination, [string]$LoadInf) {
  $log = Join-Path $out $LogName
  $arguments = @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', ('/LOG="{0}"' -f $log))
  if (($Destination -or $LoadInf) -and -not $Setup) { throw 'Only installation may select a destination or read saved setup settings.' }
  if ($Setup) {
    $arguments += @('/SP-', '/CURRENTUSER', '/NOCLOSEAPPLICATIONS', '/NORESTARTAPPLICATIONS')
    if ($Destination) { $arguments += ('/DIR="{0}"' -f $Destination) }
    if ($LoadInf) { $arguments += ('/LOADINF="{0}"' -f (Get-WorkPath $LoadInf)) }
  }
  $process = Start-Process -FilePath $Executable -ArgumentList $arguments -Wait -PassThru
  try { return $process.ExitCode } finally { $process.Dispose() }
}

function Assert-ProductionSentinels {
  foreach ($file in $sentinelHashes.Keys) {
    if (-not (Test-Path -LiteralPath $file -PathType Leaf) -or
        (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -cne $sentinelHashes[$file]) { throw 'A production sentinel changed.' }
  }
  foreach ($directory in @($productionInstall, $productionData)) {
    foreach ($entry in Get-ChildItem -LiteralPath $directory -File -Recurse -Force) {
      if (-not $sentinelHashes.ContainsKey($entry.FullName)) { throw 'S5 QA wrote an unexpected production file.' }
    }
  }
  $registration = Get-ItemProperty -LiteralPath "$currentUserUninstall\$productionId"
  if ($registration.'Inno Setup: App Path' -ne $productionInstall -or $registration.ZhikeS5SmokeSentinel -cne $nonce -or
      $registration.DisplayName -cne '知客工作台' -or $registration.UninstallString -ne ('"{0}"' -f $productionUninstaller)) {
    throw 'The synthetic production uninstall registration changed.'
  }
}

function Assert-InstalledPayload {
  $installedManifest = Join-Path $install 'bundle-manifest.json'
  if ((Get-FileHash -LiteralPath $installedManifest -Algorithm SHA256).Hash -cne $manifestHash) { throw 'The installed manifest differs from staging.' }
  $paths = @{}
  foreach ($entry in $manifest.files) {
    $relative = [string]$entry.path
    if ([IO.Path]::IsPathRooted($relative) -or $relative -match '[\\<>:"|?*\x00-\x1f]' -or
        @($relative.Split('/') | Where-Object { $_ -in @('', '.', '..') -or $_ -match '[. ]$' }).Count -or
        $relative -eq 'bundle-manifest.json' -or $paths.ContainsKey($relative)) { throw 'Unsafe or duplicate installed file entry.' }
    $paths[$relative] = $true
    $file = Join-Path $install $relative
    if ((Get-Item -LiteralPath $file).Length -ne [long]$entry.bytes -or
        (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne [string]$entry.sha256) { throw 'The installed payload differs from staging.' }
  }
  if (-not $paths.ContainsKey($appName) -or $paths.ContainsKey('Zhike.Desktop.exe')) { throw 'The staged executable identity is invalid.' }
  foreach ($file in Get-ChildItem -LiteralPath $install -File -Recurse -Force) {
    $name = [IO.Path]::GetRelativePath($install, $file.FullName).Replace('\', '/')
    if (($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        (-not $paths.ContainsKey($name) -and $name -ne 'bundle-manifest.json' -and $name -notmatch '^unins\d{3}\.(exe|dat|msg)$')) {
      throw 'The S5 QA install contains unexpected files.'
    }
  }
}

function Assert-QaShortcuts([string]$ExpectedTarget, [string]$EvidenceName) {
  $shortcutEvidence = [Collections.Generic.List[object]]::new()
  $isolation[$EvidenceName] = $shortcutEvidence
  foreach ($shortcut in $qaShortcuts) {
    $path = $shortcut.path
    if (-not (Test-Path -LiteralPath $path -PathType Leaf)) { throw 'A QA shortcut was not created.' }
    Assert-NoLinks $path
    $rawTarget, $arguments, $appUserModelId, $appUserModelIdEncoding = [ZhikeS5QaShortcutPaths]::ReadShortcut($path)
    $linkEvidence = [ordered]@{
      location = $shortcut.location
      targetLength = [Math]::Min($rawTarget.Length, 4096)
      drivePath = $rawTarget -match '^[a-z]:\\'
      hasEnvironmentReference = $rawTarget -match '%[^%]+%'
      quoted = $rawTarget.StartsWith('"', [StringComparison]::Ordinal)
      extendedPath = $rawTarget.StartsWith('\\?\', [StringComparison]::Ordinal)
      shortName = $rawTarget -match '~\d+(?:\.|\\|$)'
      argumentLength = [Math]::Min($arguments.Length, 4096)
      hasArguments = -not [string]::IsNullOrWhiteSpace($arguments)
      argumentsMatched = if ($shortcut.expectedArguments) { $arguments -ceq $shortcut.expectedArguments } else { [string]::IsNullOrWhiteSpace($arguments) }
      appUserModelIdMatched = $appUserModelId -ceq $shortcut.appId
      appUserModelIdEncoding = $appUserModelIdEncoding
      targetResolved = $false
      targetMatched = $false
    }
    $shortcutEvidence.Add($linkEvidence)
    $target = Get-CanonicalShortcutPath $rawTarget
    $linkEvidence.targetResolved = [bool]$target
    $linkEvidence.targetMatched = [string]::Equals($target, $ExpectedTarget, [StringComparison]::OrdinalIgnoreCase)
    Write-Host ($linkEvidence | ConvertTo-Json -Compress)
    if (-not $linkEvidence.targetMatched -or -not $linkEvidence.argumentsMatched -or -not $linkEvidence.appUserModelIdMatched) {
      throw 'An S5 QA shortcut does not match the expected executable, launch arguments, or shell identity.'
    }
  }
}

function Get-QaSidecarChildren([int]$ParentId) {
  Get-CimInstance -ClassName Win32_Process -Filter "Name = 'node.exe' AND ParentProcessId = $ParentId" -OperationTimeoutSec 5
}

function Assert-NoQaActiveSidecar([string]$ExpectedSidecar) {
  if (@(Get-CimInstance -ClassName Win32_Process -Filter "Name = 'node.exe'" -OperationTimeoutSec 5 |
      Where-Object { $_.ExecutablePath -eq $ExpectedSidecar }).Count) { throw 'An installed QA Sidecar is still running.' }
}

function Get-QaWorkspaceRecordPresence([string]$Workspace = $data) {
  $record = Join-Path $Workspace '.workbench.lock'
  $recovery = "$record.recovery"
  return [ordered]@{
    ownerRecordPresent = [IO.File]::Exists($record) -or [IO.Directory]::Exists($record)
    recoveryRecordPresent = [IO.File]::Exists($recovery) -or [IO.Directory]::Exists($recovery)
  }
}

function Test-QaWorkspaceRecord([int]$ExpectedOwnerId, [switch]$Required, [string]$Workspace = $data) {
  $recordPath = Join-Path $Workspace '.workbench.lock'
  $recoveryPath = "$recordPath.recovery"
  Assert-NoLinks $recordPath
  Assert-NoLinks $recoveryPath
  if (Test-Path -LiteralPath $recoveryPath) { throw 'An unresolved QA workspace recovery record exists.' }
  if (-not (Test-Path -LiteralPath $recordPath)) {
    if ($Required) { throw 'The running QA Sidecar did not register a workspace owner.' }
    return $false
  }
  $stream = [IO.File]::Open($recordPath, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
  try {
    if ($stream.Length -lt 1 -or $stream.Length -gt 4096) { throw 'The QA workspace record is outside its size bound.' }
    $reader = [IO.StreamReader]::new($stream)
    try { $record = $reader.ReadToEnd() | ConvertFrom-Json -AsHashtable }
    finally { $reader.Dispose() }
  } finally { $stream.Dispose() }
  if ($record -isnot [Collections.IDictionary] -or $record['pid'] -ne $ExpectedOwnerId -or
      $record['host'] -isnot [string] -or
      $record['host'] -notin @([Environment]::MachineName, [Net.Dns]::GetHostName())) {
    throw 'The QA workspace record does not belong to the verified local Sidecar.'
  }
  return $true
}

function Assert-QaSidecarWorkspaceMode([Diagnostics.Process]$Sidecar, [bool]$CustomerWorkspace) {
  $listeners = @(Get-NetTCPConnection -LocalAddress '127.0.0.1' -OwningProcess $Sidecar.Id -State Listen -ErrorAction Stop)
  if ($Sidecar.HasExited -or $listeners.Count -ne 1) { throw 'The installed Sidecar does not own a unique loopback listener.' }
  $port = [int]$listeners[0].LocalPort
  $health = Invoke-RestMethod -Method Get -Uri "http://127.0.0.1:$port/api/health" -NoProxy -MaximumRedirection 0 -TimeoutSec 5
  $stillOwned = @(Get-NetTCPConnection -LocalAddress '127.0.0.1' -LocalPort $port -State Listen -OwningProcess $Sidecar.Id -ErrorAction Stop)
  $flag = $health.PSObject.Properties['customerWorkspace']
  if ($Sidecar.HasExited -or $stillOwned.Count -ne 1 -or $health.ok -ne $true -or $health.databaseStatus -cne 'queryable' -or
      ($CustomerWorkspace -and (!$flag -or $flag.Value -isnot [bool] -or !$flag.Value)) -or
      (!$CustomerWorkspace -and $flag -and ($flag.Value -isnot [bool] -or $flag.Value))) {
    throw 'The installed Sidecar did not attest the requested customer-write mode.'
  }
}

function Wait-QaShortcutProcess([string]$Name, [string]$ExpectedTarget, [Diagnostics.Stopwatch]$Timer, [Collections.Specialized.OrderedDictionary]$Launch) {
  $observedId = 0
  try {
    do {
      $started = @(Get-Process -Name $Name -ErrorAction SilentlyContinue)
      $Launch.candidateCount = [Math]::Min($started.Count, 32)
      if ($started.Count -gt 1) {
        foreach ($candidate in $started) { $candidate.Dispose() }
        $Launch.reason = 'ambiguous-processes'
        break
      }
      if (!$started.Count) {
        if ($observedId) { $Launch.reason = 'candidate-exited'; break }
      } else {
        $candidate = $started[0]
        try {
          if ($observedId -and $candidate.Id -ne $observedId) { $Launch.reason = 'candidate-changed'; break }
          $observedId = $candidate.Id
          $exited = $false
          try { $exited = $candidate.HasExited } catch { }
          if ($exited) { $Launch.reason = 'candidate-exited'; break }
          $Launch.reason = 'path-unavailable'
          $rawPath = $null
          try { $rawPath = $candidate.Path } catch { }
          $Launch.pathAvailable = -not [string]::IsNullOrWhiteSpace($rawPath)
          if ($Launch.pathAvailable) {
            try { $candidatePath = Get-CanonicalShortcutPath $rawPath }
            catch { $Launch.reason = 'invalid-path'; break }
            $Launch.pathResolved = [bool]$candidatePath
            if ($Launch.pathResolved) {
              $Launch.pathMatched = [string]::Equals($candidatePath, $ExpectedTarget, [StringComparison]::OrdinalIgnoreCase)
              if (!$Launch.pathMatched) { $Launch.reason = 'foreign-path'; break }
              try { $exited = $candidate.HasExited } catch { $exited = $true }
              if ($exited) { $Launch.reason = 'candidate-exited'; break }
              $Launch.status = 'passed'
              $Launch.reason = 'verified'
              return $candidate
            }
          }
        } finally {
          if ($Launch.status -ne 'passed') { $candidate.Dispose() }
        }
      }
      Start-Sleep -Milliseconds 150
    } while ($Timer.Elapsed.TotalSeconds -lt 10)
    throw 'The verified desktop shortcut did not launch the installed QA application.'
  } finally {
    $Launch.elapsedMs = $Timer.ElapsedMilliseconds
    Write-Host ($Launch | ConvertTo-Json -Compress)
  }
}

function Invoke-QaWorkspaceStartup(
  [string]$PhaseName,
  [Collections.Specialized.OrderedDictionary]$startup,
  [string]$ExpectedSidecar,
  [ref]$FailurePhase,
  [int]$PreviousDesktopId = 0,
  [int]$PreviousSidecarId = 0,
  [scriptblock]$BeforeShutdown,
  [switch]$AlreadyLaunched,
  [Collections.IDictionary]$UpdateBrowserEvidence,
  [ValidateSet('offline','accept','decline')][string]$CustomerConsent = 'offline',
  [switch]$ExistingCustomerWorkspace
) {
  $FailurePhase.Value = $PhaseName
  $customerLaunch = $CustomerConsent -ne 'offline'
  $workspace = if ($customerLaunch) { $customerData } else { $data }
  $launchShortcut = if ($customerLaunch) { $customerShortcut } else { $offlineDesktopShortcut }
  $diagnostic = Join-Path $workspace 'host-startup.json'
  $qaDb = Join-Path $workspace 'workspace.sqlite'
  $qaProfile = Join-Path $workspace 'ws-profiles\workbench-ui'
  if ($ExistingCustomerWorkspace) {
    $marker = Join-Path $workspace '.v9-customer-qa'
    Assert-NoLinks $marker
    if ($CustomerConsent -ne 'accept' -or [IO.File]::ReadAllText($marker) -cne 'zhike-v9-customer-qa-v1') {
      throw 'The relaunch requires the original customer workspace marker.'
    }
  } elseif ($customerLaunch -and (Test-Path -LiteralPath $workspace)) { throw 'The customer launch probe requires a fresh, unused customer workspace.' }
  $startup['lockBeforeLaunch'] = Get-QaWorkspaceRecordPresence $workspace
  if (!$AlreadyLaunched) { Assert-NoQaActiveSidecar $ExpectedSidecar }
  $timer = [Diagnostics.Stopwatch]::StartNew()
  if (!$AlreadyLaunched) { Start-Process -FilePath $launchShortcut -WorkingDirectory $install }
  $executableName = [IO.Path]::GetFileNameWithoutExtension($appName)
  $startup.shortcutLaunch = [ordered]@{
    status = 'failed'; reason = 'candidate-not-observed'; candidateCount = 0; pathAvailable = $false
    pathResolved = $false; pathMatched = $false; elapsedMs = $null
  }
  $process = Wait-QaShortcutProcess $executableName $expectedTarget $timer $startup.shortcutLaunch
  $desktopPid = $process.Id
  $sidecar = $null
  try {
    if ($desktopPid -eq $PreviousDesktopId) { throw 'The relaunched desktop must have a fresh process identity.' }
    if ($customerLaunch) {
      $answered = $false
      while (!$process.HasExited -and $timer.Elapsed.TotalSeconds -lt 30) {
        $process.Refresh()
        if ([CustomerWorkspaceSmokeWindows]::Answer($process.MainWindowHandle, $desktopPid, ($CustomerConsent -eq 'accept'))) {
          $answered = $true
          break
        }
        Start-Sleep -Milliseconds 150
      }
      if (!$answered) { throw 'The installed customer shortcut did not show its own consent dialog.' }
      $startup['consent'] = $CustomerConsent
      if ($CustomerConsent -eq 'decline') {
        if (!$process.WaitForExit(15000) -or (Test-Path -LiteralPath $workspace)) {
          throw 'Declining the customer workspace must exit without creating its data directory.'
        }
        Assert-NoQaActiveSidecar $ExpectedSidecar
        $startup.status = 'passed'
        return
      }
    }
    while ($timer.Elapsed.TotalSeconds -lt 75) {
      if ($process.HasExited) { throw 'The QA application exited before its workbench was ready.' }
      if (Test-Path -LiteralPath $diagnostic -PathType Leaf) {
        Assert-NoLinks $diagnostic
        $share = [IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete
        try { $stream = [IO.File]::Open($diagnostic, [IO.FileMode]::Open, [IO.FileAccess]::Read, $share) }
        catch [IO.FileNotFoundException] { Start-Sleep -Milliseconds 200; continue }
        try {
          if ($stream.Length -gt 16384) { throw 'QA startup evidence exceeds its size bound.' }
          $reader = [IO.StreamReader]::new($stream)
          try { $state = $reader.ReadToEnd() | ConvertFrom-Json -AsHashtable }
          finally { $reader.Dispose() }
        } finally { $stream.Dispose() }
        # After reinstall, only the exact previous desktop may have left an
        # older ready record. Wait for the new process to replace it.
        if ($PreviousDesktopId -and $state['pid'] -eq $PreviousDesktopId) { Start-Sleep -Milliseconds 250; continue }
        if ($state['pid'] -ne $desktopPid -or $state['distribution'] -cne 's5-qa' -or $state['liveWhatsApp'] -ne $customerLaunch) {
          throw 'The QA startup evidence does not match the selected workspace and connection mode.'
        }
        if ([string]$state['stage'] -cmatch '^[a-z][a-z0-9-]{0,50}$') { $startup.stage = [string]$state['stage'] }
        if ($startup.stage -ceq 'error') {
          foreach ($field in @('failureStage', 'errorType', 'hresult', 'webErrorStatus')) {
            if ([string]$state[$field] -cmatch '^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$') { $startup[$field] = [string]$state[$field] }
          }
          $reason = [string]$state['sidecarStartupReason']
          if ($reason -cin @('resource-missing', 'data-boundary', 'process-start', 'process-initialization', 'early-exit', 'health-version', 'health-timeout')) {
            $startup['sidecarStartupReason'] = $reason
            $code = $state['sidecarStartupExitCode']
            if ($reason -ceq 'early-exit' -and ($code -is [int] -or $code -is [long]) -and
                $code -ge [int]::MinValue -and $code -le [int]::MaxValue) {
              $startup['sidecarStartupExitCode'] = [int]$code
            }
          }
          $startup['lockAtFailure'] = Get-QaWorkspaceRecordPresence $workspace
          Write-Warning ('S5 native startup failed. ' + ($startup | ConvertTo-Json -Compress))
          throw 'The QA shell reported a startup failure.'
        }
        if ($startup.stage -ceq 'ready') { break }
      }
      Start-Sleep -Milliseconds 250
    }
    if ($startup.stage -cne 'ready') { throw 'The QA shell did not reach ready.' }
    $startup.elapsedMs = $timer.ElapsedMilliseconds
    Assert-NoLinks $qaDb
    Assert-NoLinks $qaProfile
    if (-not (Test-Path -LiteralPath $qaDb -PathType Leaf) -or -not (Test-Path -LiteralPath $qaProfile -PathType Container)) {
      throw 'The QA shell did not create its separate SQLite database and WebView2 profile.'
    }
    $databaseStream = [IO.File]::Open($qaDb, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::ReadWrite)
    try {
      $header = [byte[]]::new(16)
      if ($databaseStream.Read($header, 0, $header.Length) -ne $header.Length -or
          [Text.Encoding]::ASCII.GetString($header) -cne "SQLite format 3`0") { throw 'The isolated database does not have a SQLite header.' }
    } finally { $databaseStream.Dispose() }
    $startup['qaDatabase'] = $true
    $startup['qaWebView2'] = $true
    $startup['offline'] = !$customerLaunch
    if ($customerLaunch) {
      $marker = Join-Path $workspace '.v9-customer-qa'
      Assert-NoLinks $marker
      if ([IO.File]::ReadAllText($marker) -cne 'zhike-v9-customer-qa-v1') { throw 'The customer data marker is invalid.' }
      $profiles = @(Get-ChildItem -LiteralPath (Split-Path -Parent $qaProfile) -Directory -Force)
      if ($profiles.Count -ne 1 -or $profiles[0].Name -cne 'workbench-ui') { throw 'A WhatsApp profile was opened during the empty customer workspace smoke.' }
    }
    $FailurePhase.Value = "$PhaseName-sidecar-shutdown"
    $children = @(Get-QaSidecarChildren $process.Id)
    if (!$ExpectedSidecar -or $children.Count -ne 1 -or
        (Get-CanonicalShortcutPath $children[0].ExecutablePath) -ne $ExpectedSidecar) {
      throw 'The application did not own exactly one installed QA Sidecar.'
    }
    $sidecar = Get-Process -Id $children[0].ProcessId
    $null = $sidecar.Handle
    $sidecarPid = $sidecar.Id
    if ($sidecarPid -eq $PreviousSidecarId) { throw 'The relaunched Sidecar must have a fresh process identity.' }
    if ((Get-CanonicalShortcutPath $sidecar.Path) -ne $ExpectedSidecar) { throw 'The QA Sidecar process identity changed.' }
    $null = Test-QaWorkspaceRecord $sidecarPid -Workspace $workspace -Required
    Assert-QaSidecarWorkspaceMode $sidecar $customerLaunch
    $startup['customerWorkspaceEnabled'] = $customerLaunch
    if ($null -ne $UpdateBrowserEvidence) {
      $FailurePhase.Value = "$PhaseName-update-browser"
      $browser = Invoke-QaUpdateWindowProbe $process 's5-update' $UpdateBrowserEvidence
      Assert-QaUpdateBrowserReady $browser
    }
    if ($BeforeShutdown) {
      $FailurePhase.Value = "$PhaseName-before-shutdown"
      & $BeforeShutdown $process $sidecar
    }
    $FailurePhase.Value = "$PhaseName-sidecar-shutdown"
    if ($customerLaunch) {
      # MainWindowHandle was read while the consent dialog was the main window.
      # Ask the current desktop for the verified running workbench before sending WM_CLOSE.
      $FailurePhase.Value = "$PhaseName-find-workbench"
      $posted = [CustomerWorkspaceSmokeWindows]::RequestClose($desktopPid)
      $startup['workbenchClose'] = $posted
      Write-Host "$PhaseName customer workbench close request: $posted"
      if ($posted -cne 'posted') { throw 'The visible workbench of the verified customer process could not be closed.' }
    } elseif (!$process.CloseMainWindow()) { throw 'The QA shell could not receive the close request.' }
    $FailurePhase.Value = "$PhaseName-wait-desktop-exit"
    if (!$process.WaitForExit(25000)) { throw 'The QA desktop did not exit after the close request.' }
    $FailurePhase.Value = "$PhaseName-wait-sidecar-exit"
    if (-not $sidecar.WaitForExit(15000) -or @(Get-QaSidecarChildren $process.Id).Count) { throw 'The owned QA Sidecar did not exit.' }
    $startup['qaSidecarExitCode'] = $sidecar.ExitCode
    $startup['lockAfterClose'] = Get-QaWorkspaceRecordPresence $workspace
    if ($PhaseName -ceq 'shell-startup') {
      Write-Host ('S5 first owned Sidecar close. ' + ([ordered]@{
        exitCode = $startup['qaSidecarExitCode']; lockAfterClose = $startup['lockAfterClose']
      } | ConvertTo-Json -Compress))
    }
    $recordRetained = $null
    if (!$BeforeShutdown) {
      Assert-NoQaActiveSidecar $ExpectedSidecar
      $recordRetained = Test-QaWorkspaceRecord $sidecarPid -Workspace $workspace
      $startup['workspaceRecordRetained'] = $recordRetained
    }
    $startup['qaSidecarExited'] = $true
    $startup.status = 'passed'
    return [pscustomobject]@{ desktopPid = $desktopPid; sidecarPid = $sidecarPid; workspaceRecordRetained = $recordRetained }
  } finally {
    if ($sidecar) { $sidecar.Dispose() }
    if (-not $process.HasExited) { $process.Kill($true); $null = $process.WaitForExit(5000) }
    $process.Dispose()
  }
}

function Invoke-QaUpdateWindowProbe(
  [Diagnostics.Process]$DesktopProcess,
  [ValidateSet('s5-update', 's5-update-profile-conflict', 's5-update-retry')][string]$Mode,
  [Collections.IDictionary]$Evidence,
  [string]$ExpectedWindowHandle
) {
  $probeOut = Join-Path $out "$Mode.json"
  Assert-NoLinks $probeOut
  if (Test-Path -LiteralPath $probeOut) { throw 'The native update probe requires fresh evidence.' }
  $culture = [Globalization.CultureInfo]::InvariantCulture
  $arguments = @($DesktopProcess.Id.ToString($culture), $DesktopProcess.StartTime.ToUniversalTime().Ticks.ToString($culture),
    ('"{0}"' -f $appPath), $Mode)
  if ($Mode -ceq 's5-update-retry') {
    if ($ExpectedWindowHandle -cnotmatch '^[1-9][0-9]{0,18}$') { throw 'The update retry requires the observed native window identity.' }
    $arguments += $ExpectedWindowHandle
  }
  $probe = Start-Process -FilePath $flaUiProbe -ArgumentList $arguments -WorkingDirectory $out -RedirectStandardOutput $probeOut -PassThru
  try {
    if (!$probe.WaitForExit(115000)) {
      if (!$probe.HasExited) { $probe.Kill($true) }
      $Evidence[$Mode] = [ordered]@{ status = 'Failed'; stage = 'native-update-probe-timeout' }
      throw 'The installed S5 update window probe timed out.'
    }
    Assert-NoLinks $probeOut
    if ((Get-Item -LiteralPath $probeOut).Length -gt 4096) { throw 'The native update evidence exceeds its size bound.' }
    $observed = Get-Content -LiteralPath $probeOut -Raw | ConvertFrom-Json -AsHashtable
    if ($observed -isnot [Collections.IDictionary]) { throw 'The native update evidence is malformed.' }
    $summary = [ordered]@{}
    foreach ($field in @('status', 'stage', 'failureStage')) {
      if ([string]$observed[$field] -cmatch '^[A-Za-z][a-z0-9-]{0,60}$') { $summary[$field] = [string]$observed[$field] }
    }
    if ([string]$observed['browserPhase'] -cmatch '^[A-Z][A-Z0-9-]{0,31}$') { $summary['browserPhase'] = [string]$observed['browserPhase'] }
    if ([string]$observed['browserHresult'] -cmatch '^0x[0-9A-Fa-f]{8}$') { $summary['browserHresult'] = [string]$observed['browserHresult'] }
    foreach ($field in @('nativeUpdateBrowserReady', 'signInEnabled', 'checkEnabled', 'installDisabled', 'signInDisabled', 'checkDisabled', 'retryEnabled', 'installedBuildVerified')) {
      if ($observed[$field] -is [bool]) { $summary[$field] = $observed[$field] }
    }
    $controlStates = @('missing', 'ambiguous', 'wrong-control-type', 'name-mismatch', 'offscreen', 'outside-window',
      'enabled-state-unavailable', 'disabled', 'actionable', 'invoke-unavailable')
    foreach ($field in @('signInControl', 'checkControl', 'installControl', 'retryControl')) {
      if ([string]$observed[$field] -cin $controlStates) { $summary[$field] = [string]$observed[$field] }
    }
    if ([string]$observed['installedBuildControl'] -cin ($controlStates + 'visible')) {
      $summary['installedBuildControl'] = [string]$observed['installedBuildControl']
    }
    if ([string]$observed['lookupView'] -cin @('window-descendants', 'raw-view-checked', 'raw-view-empty', 'raw-view-limit')) {
      $summary['lookupView'] = [string]$observed['lookupView']
    }
    if ([string]$observed['browserStatus'] -cin ($controlStates + @('initializing', 'checking-channel', 'channel-unavailable',
          'browser-fault', 'other-native-status', 'visible'))) {
      $summary['browserStatus'] = [string]$observed['browserStatus']
    }
    if ([string]$observed['errorType'] -cmatch '^[A-Za-z][a-zA-Z0-9]{0,60}$') { $summary['errorType'] = [string]$observed['errorType'] }
    if ($summary['status'] -ceq 'Passed' -and $probe.ExitCode -eq 0) {
      Write-Host ('S5 installed update browser probe. ' + ($summary | ConvertTo-Json -Compress))
    } else {
      Write-Warning ('S5 installed update browser probe failed. ' + ($summary | ConvertTo-Json -Compress))
    }
    $Evidence[$Mode] = $summary
    $verification = $summary + @{ exitCode = $probe.ExitCode }
    if ([string]$observed['windowHandle'] -cmatch '^[1-9][0-9]{0,18}$') {
      $verification['windowHandle'] = [string]$observed['windowHandle']
    }
    return $verification
  } finally { $probe.Dispose() }
}

function Assert-QaUpdateBrowserReady([Collections.IDictionary]$Observed, [string]$ExpectedWindowHandle) {
  if ($Observed['exitCode'] -ne 0 -or $Observed['status'] -cne 'Passed' -or
      $Observed['stage'] -cne 'installed-s5-update-browser-ready' -or $Observed['nativeUpdateBrowserReady'] -ne $true -or
      $Observed['signInEnabled'] -ne $true -or $Observed['checkEnabled'] -ne $true -or
      $Observed['installDisabled'] -ne $true -or $Observed['retryEnabled'] -ne $false -or $Observed['installedBuildVerified'] -ne $true -or
      ($ExpectedWindowHandle -and [string]$Observed['windowHandle'] -cne $ExpectedWindowHandle)) {
    throw 'Installed S5 did not prove an initialized updater with actionable login and check controls.'
  }
}

function Assert-QaUpdateBrowserRetry([Diagnostics.Process]$DesktopProcess, [Collections.IDictionary]$Update) {
  # Preflight requires an absent QA data root on this disposable runner.
  # A newly created regular file blocks only the dedicated updater profile.
  $profileConflict = Join-Path $data 'update-webview2'
  Assert-NoLinks $profileConflict
  if (!(Test-Path -LiteralPath $data -PathType Container) -or (Test-Path -LiteralPath $profileConflict)) {
    throw 'The update retry probe requires an unused updater profile.'
  }
  $owned = [IO.File]::Open($profileConflict, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read)
  $fixtureHash = $null
  try {
    $bytes = [Text.Encoding]::ASCII.GetBytes([guid]::NewGuid().ToString('N'))
    $owned.Write($bytes, 0, $bytes.Length)
    $owned.Flush($true)
    $fixtureHash = [Convert]::ToHexString([Security.Cryptography.SHA256]::HashData($bytes))
    $fault = Invoke-QaUpdateWindowProbe $DesktopProcess 's5-update-profile-conflict' $Update['nativeUpdateBrowserEvidence']
    if ($fault['exitCode'] -ne 0 -or $fault['status'] -cne 'Passed' -or
        $fault['stage'] -cne 'installed-s5-update-profile-conflict' -or
        $fault['failureStage'] -cne 's5-update-browser-initialization-failed' -or $fault['browserPhase'] -cne 'PROFILE-PATH' -or
        [string]$fault['browserHresult'] -cnotmatch '^0x[0-9A-Fa-f]{8}$' -or $fault['nativeUpdateBrowserReady'] -ne $false -or
        $fault['signInDisabled'] -ne $true -or $fault['checkDisabled'] -ne $true -or
        $fault['installDisabled'] -ne $true -or $fault['retryEnabled'] -ne $true -or $fault['installedBuildVerified'] -ne $true -or
        [string]$fault['windowHandle'] -cnotmatch '^[1-9][0-9]{0,18}$') {
      throw 'The installed updater did not fail closed and offer retry when its isolated browser profile was blocked.'
    }
    $Update['nativeUpdateBrowserFailureReproduced'] = $true
  } finally {
    $owned.Dispose()
    Assert-NoLinks $profileConflict
    if (!$fixtureHash -or !(Test-Path -LiteralPath $profileConflict -PathType Leaf) -or
        (Get-FileHash -LiteralPath $profileConflict -Algorithm SHA256).Hash -cne $fixtureHash) {
      throw 'The test-owned updater profile blocker changed before cleanup.'
    }
    [IO.File]::Delete($profileConflict)
  }
  $retry = Invoke-QaUpdateWindowProbe $DesktopProcess 's5-update-retry' $Update['nativeUpdateBrowserEvidence'] ([string]$fault['windowHandle'])
  Assert-QaUpdateBrowserReady $retry ([string]$fault['windowHandle'])
  $Update['nativeUpdateBrowserRetryReady'] = $true
}

function Invoke-QaUpdateTransportFixture {
  $evidence = [ordered]@{ status = 'failed'; stage = 'fixture-launch' }
  try {
    $project = Join-Path $repo 'desktop/tests/S5WebView2ChannelRuntime/S5WebView2ChannelRuntime.csproj'
    # The fixture emits its bounded diagnostic JSON before exiting nonzero.
    $PSNativeCommandUseErrorActionPreference = $false
    $line = & dotnet run --project $project -c Release -r win-x64 | Select-Object -Last 1
    $exitCode = $LASTEXITCODE
    $evidence.stage = 'fixture-evidence-malformed'
    if ($line -isnot [string] -or !$line.Length -or $line.Length -gt 4096) { return $evidence }
    $reported = $line | ConvertFrom-Json -AsHashtable
    if ($reported -isnot [Collections.IDictionary]) { return $evidence }
    if ($exitCode -ne 0 -or $reported['passed'] -isnot [bool] -or !$reported['passed']) {
      $evidence.stage = 'fixture-run-failed'
      if ([string]$reported['stage'] -cmatch '^[a-z][a-z0-9-]{0,64}$') { $evidence.stage = [string]$reported['stage'] }
      if ([string]$reported['error'] -cmatch '^[A-Za-z][a-zA-Z0-9]{0,60}$') { $evidence['errorType'] = [string]$reported['error'] }
      foreach ($field in @('sessionPosts', 'verificationPosts', 'landingRequests', 'channelRechecks',
            'authPathRechecks', 'manifestRequests', 'allowedSignIns', 'refusedAuthPathDocumentsLoaded',
            'foreignAuthenticationInterceptions', 'foreignAttachmentInterceptions', 'foreignDocumentsLoaded', 'unexpectedRequests')) {
        $count = $reported[$field]
        if (($count -is [int] -or $count -is [long]) -and $count -ge 0 -and $count -le 1000) { $evidence[$field] = $count }
      }
      if ([string]$reported['foreignNavigationAction'] -cin @('Allow', 'Block', 'BlockAuthPath', 'BlockAuthOrigin', 'BlockChannel')) {
        $evidence['foreignNavigationAction'] = [string]$reported['foreignNavigationAction']
      }
      if ($reported['foreignNavigationCanceled'] -is [bool]) {
        $evidence['foreignNavigationCanceled'] = $reported['foreignNavigationCanceled']
      }
      if ([string]$reported['authPathNavigationAction'] -cin @('Allow', 'Block', 'BlockAuthPath', 'BlockAuthPathRecheck', 'BlockAuthOrigin', 'BlockChannel')) {
        $evidence['authPathNavigationAction'] = [string]$reported['authPathNavigationAction']
      }
      if ($reported['authPathNavigationCanceled'] -is [bool]) {
        $evidence['authPathNavigationCanceled'] = $reported['authPathNavigationCanceled']
      }
      if ([string]$reported['lastNavigationResult'] -cin @('Ignore', 'ReadManifest', 'AuthPage', 'RecheckChannel',
            'AuthNetwork', 'AuthHttp', 'AuthCanceled', 'ChannelNetwork', 'ChannelAccess', 'ChannelCanceled', 'UnverifiedSource')) {
        $evidence['lastNavigationResult'] = [string]$reported['lastNavigationResult']
      }
      if ([string]$reported['lastWebError'] -cin @('Unknown', 'OperationCanceled', 'ConnectionAborted',
            'ConnectionReset', 'CannotConnect', 'Disconnected', 'HostNameNotResolved', 'RedirectFailed', 'UnexpectedError', 'ErrorHttpInvalidServerResponse')) {
        $evidence['lastWebError'] = [string]$reported['lastWebError']
      }
      $status = $reported['lastHttpStatus']
      if (($status -is [int] -or $status -is [long]) -and ($status -eq 0 -or ($status -ge 100 -and $status -le 599))) {
        $evidence['lastHttpStatus'] = $status
      }
      return $evidence
    }
    $evidence.stage = 'fixture-proof-missing'
    foreach ($proof in @('realWebView2', 'githubFixture', 'signedInManifest', 'attachmentRedirect', 'foreignRedirectRefused',
        'authenticationPost', 'verificationPost', 'queryLandingRechecked', 'activeCancellationObserved',
        'staleCompletionIgnored', 'foreignAuthenticationRefused', 'sameOriginAuthRedirectRechecked',
        'signedOutAuthRecheckStopped', 'authRecheckLoginRedirectRefused')) {
      if ($reported[$proof] -isnot [bool] -or !$reported[$proof]) {
        $evidence['missingProof'] = $proof
        return $evidence
      }
    }
    return [ordered]@{ status = 'passed'; stage = 'fixture-complete' }
  } catch {
    $evidence['errorType'] = $_.Exception.GetType().Name
    return $evidence
  }
}

function Invoke-QaUpdateDataCheck([string]$Mode) {
  Assert-NoQaActiveSidecar $expectedSidecar
  Assert-NoLinks $qaDb
  $script = @'
const { DatabaseSync } = require('node:sqlite');
const [path, mode, value] = process.argv.slice(1);
const db = new DatabaseSync(path, { readOnly: mode === 'check' });
try {
  if (mode === 'seed') {
    db.exec('CREATE TABLE s5_update_acceptance_fixture (key INTEGER PRIMARY KEY, value TEXT NOT NULL)');
    db.prepare('INSERT INTO s5_update_acceptance_fixture VALUES (1, ?)').run(value);
  } else if (mode !== 'check') process.exitCode = 1;
  const result = db.prepare('SELECT value FROM s5_update_acceptance_fixture WHERE key=1').get();
  const integrity = db.prepare('PRAGMA quick_check').all();
  if (result?.value !== value || integrity.length !== 1 || integrity[0].quick_check !== 'ok') process.exitCode = 1;
} finally { db.close(); }
'@
  & $expectedSidecar --disable-warning=ExperimentalWarning -e $script -- $qaDb $Mode $nonce
  if ($LASTEXITCODE -ne 0) { throw 'The synthetic S5 update database record did not survive.' }
}

function Get-QaDataHash([string]$Path) {
  $timer = [Diagnostics.Stopwatch]::StartNew()
  while ($true) {
    Assert-NoLinks $Path
    try {
      # Read sharing permits other readers while excluding an active writer.
      $stream = [IO.File]::Open($Path, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read)
      try {
        $algorithm = [Security.Cryptography.SHA256]::Create()
        try { return [Convert]::ToHexString($algorithm.ComputeHash($stream)) }
        finally { $algorithm.Dispose() }
      } finally { $stream.Dispose() }
    } catch {
      $cause = $_.Exception.GetBaseException()
      if ($cause -isnot [IO.IOException] -or $cause.HResult -notin @(-2147024864, -2147024863) -or
          $timer.Elapsed.TotalSeconds -ge 5) { throw }
      # Only ERROR_SHARING_VIOLATION (32) and ERROR_LOCK_VIOLATION (33) may clear.
      Start-Sleep -Milliseconds 250
    }
  }
}

function Get-QaDataSnapshot([string[]]$Paths, [pscustomobject]$Launch) {
  Assert-NoQaActiveSidecar $expectedSidecar
  if ((Test-QaWorkspaceRecord $Launch.sidecarPid) -ne $Launch.workspaceRecordRetained) {
    throw 'The QA workspace record changed before the installer operation.'
  }
  $hashes = @{}
  if ($Launch.workspaceRecordRetained) { $Paths += Join-Path $data '.workbench.lock' }
  foreach ($path in $Paths) { $hashes[$path] = Get-QaDataHash $path }
  return $hashes
}

function Assert-QaDataRetained([pscustomobject]$Launch) {
  Assert-NoQaActiveSidecar $expectedSidecar
  if ((Test-QaWorkspaceRecord $Launch.sidecarPid) -ne $Launch.workspaceRecordRetained) {
    throw 'An installer operation changed the QA workspace record state.'
  }
  foreach ($path in $dataHashes.Keys) {
    if ((Get-QaDataHash $path) -cne $dataHashes[$path]) { throw 'S5 QA user data changed during installer operations.' }
  }
  if (-not (Test-Path -LiteralPath $qaProfile -PathType Container)) { throw 'An installer operation removed the QA WebView2 profile.' }
}

$installer = Get-WorkPath $InstallerPath
$stage = Get-WorkPath $StageDir
$out = Get-WorkPath $OutputDir
$flaUiProbe = Get-WorkPath $FlaUiProbePath
if ([IO.Path]::GetFileName($flaUiProbe) -cne 'FlaUiInstalledWindowProbe.exe' -or !(Test-Path -LiteralPath $flaUiProbe -PathType Leaf)) {
  throw 'The S5 smoke requires the built native GUI probe.'
}
if (($out.TrimEnd('\') + '\').StartsWith($stage.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase) -or
    ($stage.TrimEnd('\') + '\').StartsWith($out.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) { throw 'Stage and smoke output must be distinct.' }
New-Item -ItemType Directory -Force -Path $out | Out-Null
$resultPath = Join-Path $out 'installer-smoke-result.json'
Assert-NoLinks $resultPath
$result = [ordered]@{ status = 'failed'; sourceCommit = $null; installerSha256 = $null; distribution = 's5-qa'; checks = [ordered]@{} }
$isolation = [ordered]@{
  status = 'failed'; productionSentinelsPreserved = $false; refusedProductionDestination = $false
  refusedLinkedQaDestination = $false; qaDataRetained = $false
  refusedSavedProductionDestination = $false; refusedWrongRegistration = $false
  preservedUnregisteredDirectory = $false; defaultPathFreshInstall = $false; defaultPathUpgrade = $false
  equivalentRegisteredPathUpgrade = $false
  reinstallRetainedQaData = $false; scanShortcutVerified = $false; qaRelaunchVerified = $false
}
$result.checks.installIsolation = $isolation
$phase = 'preflight'
$uninstalled = $false
$registrationOwned = $false
$failed = $false
$updateProcess = [ordered]@{ installer = $null }

try {
  $currentUserUninstall = "Registry::HKEY_CURRENT_USER\$uninstallKey"
  foreach ($path in (@($install, $data, $customerData, $productionInstall, $productionData, (Join-Path $localAppData 'Zhike'), $productionShortcut) + $qaShortcuts.path)) {
    Assert-NoLinks $path
    if (Test-Path -LiteralPath $path) { throw 'A Zhike installation, data directory or shortcut preexists.' }
  }
  foreach ($hive in @([Microsoft.Win32.RegistryHive]::CurrentUser, [Microsoft.Win32.RegistryHive]::LocalMachine)) {
    foreach ($view in @([Microsoft.Win32.RegistryView]::Registry64, [Microsoft.Win32.RegistryView]::Registry32)) {
      $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, $view)
      try {
        foreach ($id in @($productionId, $qaId, $legacyId)) {
          $key = $base.OpenSubKey("$uninstallKey\$id")
          if ($key) { $key.Dispose(); throw 'A Zhike uninstall registration preexists.' }
        }
      } finally { $base.Dispose() }
    }
  }
  if (Get-Process -Name 'Zhike*' -ErrorAction SilentlyContinue) { throw 'A Zhike process preexists.' }

  $releasePath = Join-Path (Split-Path -Parent $installer) 'release-output-manifest.json'
  $manifestPath = Join-Path $stage 'bundle-manifest.json'
  Assert-NoLinks $releasePath
  Assert-NoLinks $manifestPath
  $release = Get-Content -LiteralPath $releasePath -Raw | ConvertFrom-Json
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  $manifestHash = (Get-FileHash -LiteralPath $manifestPath -Algorithm SHA256).Hash
  $head = git rev-parse HEAD
  if ($LASTEXITCODE -ne 0 -or $head -cnotmatch '^[0-9a-f]{40}$' -or $manifest.sourceCommit -cne $head -or
      $release.sourceCommit -cne $head -or $manifest.distribution -cne 's5-qa' -or $release.distribution -cne 's5-qa' -or
      $manifest.releaseGate -cne 'passed' -or $release.releaseGate -cne 'passed' -or $manifest.version -cne $release.version -or
      $release.installer -cne [IO.Path]::GetFileName($installer) -or $release.releaseAsset -cne "zhike-$($manifest.version)-s5-qa-win-x64-setup.exe") {
    throw 'S5 QA installer provenance does not match the current gated stage.'
  }
  $installerHash = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash
  if ($release.sha256 -ne $installerHash -or $release.bytes -ne (Get-Item -LiteralPath $installer).Length) { throw 'S5 QA installer digest mismatch.' }
  $result.sourceCommit = $head
  $result.installerSha256 = $installerHash

  $phase = 'production-fixture'
  $nonce = [Guid]::NewGuid().ToString('N')
  $productionExe = Join-Path $productionInstall 'Zhike.Desktop.exe'
  $productionUninstaller = Join-Path $productionInstall 'unins000.exe'
  $productionDb = Join-Path $productionData 'workspace.sqlite'
  $productionProfile = Join-Path $productionData 'ws-profiles\synthetic-profile\marker.txt'
  $sentinelHashes = @{}
  foreach ($path in @($productionExe, $productionUninstaller, $productionDb, $productionProfile, $productionShortcut)) {
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $path) | Out-Null
    [IO.File]::WriteAllText($path, $nonce)
    $sentinelHashes[$path] = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash
  }
  New-Item -Path "$currentUserUninstall\$productionId" | Out-Null
  New-ItemProperty -LiteralPath "$currentUserUninstall\$productionId" -Name 'Inno Setup: App Path' -Value $productionInstall | Out-Null
  New-ItemProperty -LiteralPath "$currentUserUninstall\$productionId" -Name 'DisplayName' -Value '知客工作台' | Out-Null
  New-ItemProperty -LiteralPath "$currentUserUninstall\$productionId" -Name 'UninstallString' -Value ('"{0}"' -f $productionUninstaller) | Out-Null
  New-ItemProperty -LiteralPath "$currentUserUninstall\$productionId" -Name 'ZhikeS5SmokeSentinel' -Value $nonce | Out-Null

  $phase = 'refuse-production-destination'
  if ((Invoke-Inno $installer 'rejected-production-destination.log' -Setup -Destination $productionInstall) -eq 0 -or
      (Test-Path -LiteralPath "$currentUserUninstall\$qaId") -or (Test-Path -LiteralPath $install)) { throw 'S5 QA accepted a production installation destination.' }
  Assert-ProductionSentinels
  $isolation.refusedProductionDestination = $true

  $phase = 'refuse-saved-production-destination'
  $savedSettings = Join-Path $out "saved-install-directory-$nonce.inf"
  Assert-NoLinks $savedSettings
  [IO.File]::WriteAllText($savedSettings, "[Setup]`r`nDir=$productionInstall`r`n", [Text.Encoding]::Unicode)
  if ((Invoke-Inno $installer 'rejected-saved-production-destination.log' -Setup -LoadInf $savedSettings) -eq 0 -or
      (Test-Path -LiteralPath "$currentUserUninstall\$qaId") -or (Test-Path -LiteralPath $install)) { throw 'S5 QA accepted a production destination from saved setup settings.' }
  Assert-ProductionSentinels
  $isolation.refusedSavedProductionDestination = $true

  $phase = 'refuse-linked-qa-destination'
  New-Item -ItemType Junction -Path $install -Target $productionInstall | Out-Null
  try {
    if ((Invoke-Inno $installer 'rejected-linked-destination.log' -Setup -Destination $install) -eq 0 -or (Test-Path -LiteralPath "$currentUserUninstall\$qaId")) {
      throw 'S5 QA accepted a linked installation destination.'
    }
    Assert-ProductionSentinels
    $isolation.refusedLinkedQaDestination = $true
  } finally {
    $junction = Get-Item -LiteralPath $install -Force
    if ($junction.LinkType -ne 'Junction' -or $junction.Target -ne $productionInstall) { throw 'The owned QA fixture junction changed.' }
    [IO.Directory]::Delete($install)
  }

  $phase = 'refuse-wrong-registration'
  $qaRegistration = "$currentUserUninstall\$qaId"
  New-Item -Path $qaRegistration | Out-Null
  try {
    New-ItemProperty -LiteralPath $qaRegistration -Name 'Inno Setup: App Path' -Value $productionInstall | Out-Null
    New-ItemProperty -LiteralPath $qaRegistration -Name 'ZhikeS5SmokeSentinel' -Value $nonce | Out-Null
    if ((Invoke-Inno $installer 'rejected-wrong-registration.log' -Setup -Destination $install) -eq 0 -or (Test-Path -LiteralPath $install)) {
      throw 'S5 QA accepted a conflicting prior program registration for the explicitly requested primary path.'
    }
    Assert-ProductionSentinels
  } finally {
    $wrongRegistration = Get-ItemProperty -LiteralPath $qaRegistration
    if ($wrongRegistration.'Inno Setup: App Path' -ne $productionInstall -or $wrongRegistration.ZhikeS5SmokeSentinel -cne $nonce) {
      throw 'The synthetic conflicting registration changed.'
    }
    Remove-Item -LiteralPath $qaRegistration
  }
  $isolation.refusedWrongRegistration = $true

  $phase = 'preserve-unregistered-directory'
  New-Item -ItemType Directory -Path $install | Out-Null
  $unownedFile = Join-Path $install 'unowned-smoke-marker.txt'
  [IO.File]::WriteAllText($unownedFile, $nonce)
  try {
    if ((Invoke-Inno $installer 'rejected-unregistered-directory.log' -Setup -Destination $install) -eq 0 -or (Test-Path -LiteralPath $qaRegistration)) {
      throw 'S5 QA accepted an explicitly requested nonempty unregistered primary directory.'
    }
    Assert-ProductionSentinels
  } finally {
    Assert-NoLinks $unownedFile
    if (([IO.File]::ReadAllText($unownedFile) -cne $nonce) -or @(Get-ChildItem -LiteralPath $install -Force).Count -ne 1) {
      throw 'The nonempty unregistered fixture changed.'
    }
    [IO.File]::Delete($unownedFile)
    [IO.Directory]::Delete($install)
  }
  $isolation.preservedUnregisteredDirectory = $true

  $phase = 'default-path-install'
  $exitCode = Invoke-Inno $installer 'install-s5-qa.log' -Setup
  $registrationOwned = $true
  if ($exitCode -ne 0) { throw 'S5 QA installation failed.' }
  $uninstaller = Get-OwnedUninstaller
  Assert-InstalledPayload
  Assert-ProductionSentinels
  if (Test-Path -LiteralPath $data) { throw 'The installer initialized QA data before the first explicit application start.' }
  $isolation.defaultPathFreshInstall = $true
  $appPath = Join-Path $install $appName
  $phase = 'shortcuts'
  Add-Type -TypeDefinition @'
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
using System;

// Only act on the consent dialog belonging to the verified disposable test process.
public static class CustomerWorkspaceSmokeWindows
{
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out uint owner);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder buffer, int size);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetWindowText(IntPtr window, StringBuilder buffer, int size);
    [DllImport("user32.dll")] private static extern IntPtr GetDlgItem(IntPtr dialog, int id);
    [DllImport("user32.dll")] private static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);

    private delegate bool WindowCallback(IntPtr window, IntPtr state);
    [DllImport("user32.dll")] private static extern bool EnumWindows(WindowCallback callback, IntPtr state);
    [DllImport("user32.dll")] private static extern IntPtr GetWindow(IntPtr window, uint command);
    private const uint GW_OWNER = 4;
    private const uint WM_CLOSE = 0x0010;
    private const string CustomerTitle = "知客 · 客户档案验收";

    private static bool IsCustomerWorkbench(IntPtr window, int pid)
    {
        // EnumWindows supplies top-level handles. Ignore owned auxiliary windows and the dismissed consent dialog.
        if (!IsWindowVisible(window) || !IsWindowEnabled(window) || GetWindow(window, GW_OWNER) != IntPtr.Zero ||
            GetWindowThreadProcessId(window, out uint owner) == 0 || owner != pid) return false;
        var value = new StringBuilder(128);
        if (GetClassName(window, value, value.Capacity) == 0 || value.ToString() == "#32770") return false;
        if (GetWindowText(window, value, value.Capacity) == 0) return false;
        var title = value.ToString();
        return title == CustomerTitle || title == "WS 工作台 · " + CustomerTitle;
    }

    private static string FindWorkbench(int pid, out IntPtr result)
    {
        result = IntPtr.Zero;
        int matches = 0;
        IntPtr shell = IntPtr.Zero;
        if (!EnumWindows((window, _) => {
            if (IsCustomerWorkbench(window, pid)) { matches++; shell = window; }
            return true;
        }, IntPtr.Zero)) return "enumeration-failed";
        if (matches == 0) return "unavailable";
        if (matches > 1) return "ambiguous";
        result = shell;
        return "found";
    }

    public static string RequestClose(int pid)
    {
        string status = FindWorkbench(pid, out IntPtr shell);
        if (status != "found") return status;
        if (!IsCustomerWorkbench(shell, pid)) return "window-changed";
        return PostMessage(shell, WM_CLOSE, IntPtr.Zero, IntPtr.Zero) ? "posted" : "post-failed";
    }

    public static bool Answer(IntPtr dialog, int pid, bool accept)
    {
        if (dialog == IntPtr.Zero || !IsWindowVisible(dialog) || GetWindowThreadProcessId(dialog, out uint owner) == 0 || owner != pid) return false;
        var text = new StringBuilder(128);
        if (GetClassName(dialog, text, text.Capacity) == 0 || text.ToString() != "#32770") return false;
        if (GetWindowText(dialog, text, text.Capacity) == 0 || text.ToString() != CustomerTitle) return false;
        // Exercise the negative case on the installed native dialog before dismissing it.
        if (FindWorkbench(pid, out _) != "unavailable") throw new InvalidOperationException("Unexpected workbench while consent is pending.");
        int id = accept ? 6 : 7;
        var button = GetDlgItem(dialog, id);
        if (button == IntPtr.Zero || !IsWindowEnabled(button) || !IsWindowVisible(button)) return false;
        return PostMessage(dialog, 0x0111, (IntPtr)id, button);
    }
}

public static class ZhikeS5QaShortcutPaths
{
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    public static extern uint GetLongPathNameW(string path, StringBuilder buffer, uint capacity);

    [DllImport("shell32.dll", CharSet = CharSet.Unicode, ExactSpelling = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static extern bool SHGetPathFromIDListEx(IntPtr idList, StringBuilder path, uint capacity, uint options);

    [DllImport("ole32.dll", ExactSpelling = true)]
    private static extern int PropVariantClear(ref PropertyValue value);

    [StructLayout(LayoutKind.Sequential)]
    private struct PropertyKey
    {
        public Guid Format;
        public uint Id;
    }

    [StructLayout(LayoutKind.Explicit, Size = 24)]
    private struct PropertyValue
    {
        [FieldOffset(0)] public ushort Type;
        [FieldOffset(8)] public IntPtr Pointer;
    }

    [ComImport, Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IPropertyStore
    {
        [PreserveSig] int GetCount(out uint count);
        [PreserveSig] int GetAt(uint index, out PropertyKey key);
        [PreserveSig] int GetValue(ref PropertyKey key, out PropertyValue value);
    }

    private static (string Id, string Encoding) DecodeAppUserModelId(ushort type, IntPtr pointer)
    {
        // Inno Setup writes a BSTR. The Windows property system can expose
        // the same string key as LPWSTR, so use the matching native decoder.
        return (VarEnum)type switch
        {
            VarEnum.VT_BSTR => (pointer == IntPtr.Zero ? string.Empty : Marshal.PtrToStringBSTR(pointer), "bstr"),
            VarEnum.VT_LPWSTR => (pointer == IntPtr.Zero ? string.Empty : Marshal.PtrToStringUni(pointer), "lpwstr"),
            VarEnum.VT_EMPTY => (string.Empty, "empty"),
            _ => (string.Empty, "unsupported"),
        };
    }

    [ComImport, Guid("000214F9-0000-0000-C000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
    private interface IShellLinkW
    {
        [PreserveSig] int GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder path, int capacity, IntPtr findData, uint flags);
        void GetIdList(out IntPtr idList);
        void SetIdList(IntPtr idList);
        void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder description, int capacity);
        void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string description);
        void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder directory, int capacity);
        void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string directory);
        [PreserveSig] int GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder arguments, int capacity);
    }

    public static string[] ReadShortcut(string file)
    {
        var type = Type.GetTypeFromCLSID(new Guid("00021401-0000-0000-C000-000000000046"), true);
        var instance = Activator.CreateInstance(type);
        try
        {
            ((IPersistFile)instance).Load(file, 0);
            var link = (IShellLinkW)instance;
            var path = new StringBuilder(4097);
            var args = new StringBuilder(32768);
            // SLGP_RAWPATH preserves an environment-based target if the link uses one.
            var status = link.GetPath(path, path.Capacity, IntPtr.Zero, 4);
            if (status != 0 || path.Length == 0)
            {
                path.Clear();
                status = link.GetPath(path, path.Capacity, IntPtr.Zero, 0);
                if (status != 0 || path.Length == 0)
                {
                    link.GetIdList(out var idList);
                    try
                    {
                        path.Clear();
                        if (idList != IntPtr.Zero && !SHGetPathFromIDListEx(idList, path, (uint)path.Capacity, 0)) path.Clear();
                    }
                    finally { Marshal.FreeCoTaskMem(idList); }
                }
            }
            Marshal.ThrowExceptionForHR(link.GetArguments(args, args.Capacity));
            // PKEY_AppUserModel_ID on the actual .lnk, without opening its target.
            var key = new PropertyKey { Format = new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"), Id = 5 };
            Marshal.ThrowExceptionForHR(((IPropertyStore)instance).GetValue(ref key, out var value));
            try
            {
                var (appId, encoding) = DecodeAppUserModelId(value.Type, value.Pointer);
                return new[] { path.ToString(), args.ToString(), appId, encoding };
            }
            finally { PropVariantClear(ref value); }
        }
        finally { Marshal.FinalReleaseComObject(instance); }
    }
}
'@
  $expectedTarget = Get-CanonicalShortcutPath $appPath
  if (!$expectedTarget) { throw 'The installed QA executable path could not be resolved.' }
  Assert-QaShortcuts $expectedTarget 'shortcuts'

  $diagnostic = Join-Path $data 'host-startup.json'
  $qaDb = Join-Path $data 'workspace.sqlite'
  $qaProfile = Join-Path $data 'ws-profiles\workbench-ui'
  $expectedSidecar = Get-CanonicalShortcutPath (Join-Path $install 'resources\app\node.exe')
  if (!$expectedSidecar) { throw 'The installed QA Sidecar executable path could not be resolved.' }
  $startup = [ordered]@{ status = 'failed'; stage = 'launching'; elapsedMs = $null }
  $result.checks.shellStartup = $startup
  $firstLaunch = Invoke-QaWorkspaceStartup 'shell-startup' $startup $expectedSidecar ([ref]$phase)

  $dataHashes = Get-QaDataSnapshot @($diagnostic, $qaDb, (Join-Path $data '.s5-qa-data')) $firstLaunch
  $phase = 'customer-workspace-shortcut'
  $customerProof = [ordered]@{ declined = [ordered]@{ status = 'failed' }; accepted = [ordered]@{ status = 'failed'; stage = 'launching' }
    reopened = [ordered]@{ status = 'failed'; stage = 'launching' } }
  $result.checks.customerWorkspace = $customerProof
  Invoke-QaWorkspaceStartup 'customer-decline' $customerProof.declined $expectedSidecar ([ref]$phase) -CustomerConsent decline
  $firstCustomerLaunch = Invoke-QaWorkspaceStartup 'customer-accept' $customerProof.accepted $expectedSidecar ([ref]$phase) -CustomerConsent accept
  Assert-ProductionSentinels
  Assert-QaDataRetained $firstLaunch

  $phase = 'default-path-reinstall'
  $profileSentinel = Join-Path $qaProfile '.s5-smoke-retained'
  [IO.File]::WriteAllText($profileSentinel, $nonce)
  $retainedData = @($diagnostic, $qaDb, (Join-Path $data '.s5-qa-data'), $profileSentinel)
  $pilotProfileSentinel = Join-Path $customerData 'ws-profiles\workbench-ui\.customer-smoke-retained'
  [IO.File]::WriteAllText($pilotProfileSentinel, $nonce)
  $retainedData += @((Join-Path $customerData 'workspace.sqlite'), (Join-Path $customerData '.v9-customer-qa'), $pilotProfileSentinel)
  $dataHashes = Get-QaDataSnapshot $retainedData $firstLaunch
  $finish = & "$PSScriptRoot/test-s5-installer-finish.ps1" -InstallerPath $installer -OutputDir $out -ExpectedInstallerSha256 $installerHash -ExpectedInstallPath $install
  $isolation.interactiveFinish = $finish
  if ($finish.status -eq 'NotTested') {
    if ((Invoke-Inno $installer 'reinstall-s5-qa.log' -Setup) -ne 0) { throw 'S5 QA reinstallation failed.' }
  } elseif ($finish.status -ne 'passed' -or !$finish.checkboxVisible -or !$finish.checkboxUnchecked -or
      $finish.qaProcessLaunched -or $finish.exitCode -ne 0) { throw 'The S5 installer finish-page checks did not pass.' }
  $uninstaller = Get-OwnedUninstaller
  Assert-InstalledPayload
  Assert-QaShortcuts $expectedTarget 'reinstallShortcuts'
  Assert-ProductionSentinels
  Assert-QaDataRetained $firstLaunch
  $isolation.defaultPathUpgrade = $true

  $phase = 'equivalent-registered-path-reinstall'
  $extendedInstall = '\\?\' + $install
  $extendedExecutable = [IO.Path]::Combine($extendedInstall, $appName)
  if (-not [IO.File]::Exists($extendedExecutable) -or (Get-CanonicalShortcutPath $extendedExecutable) -ne $expectedTarget) {
    throw 'The smoke could not verify the equivalent Win32 path of the owned QA installation.'
  }
  Set-ItemProperty -LiteralPath $qaRegistration -Name 'Inno Setup: App Path' -Value $extendedInstall
  try {
    if ((Invoke-Inno $installer 'reinstall-s5-qa-equivalent-path.log' -Setup) -ne 0) {
      throw 'S5 QA rejected the equivalent registered path during default-path reinstallation.'
    }
    $uninstaller = Get-OwnedUninstaller
    Assert-InstalledPayload
    Assert-QaShortcuts $expectedTarget 'equivalentPathReinstallShortcuts'
    Assert-ProductionSentinels
    Assert-QaDataRetained $firstLaunch
    $isolation.equivalentRegisteredPathUpgrade = $true
  } finally {
    # The smoke may need to uninstall its owned fixture after a refused upgrade.
    # Undo only the synthetic value we installed, after checking the result.
    $current = Get-ItemProperty -LiteralPath $qaRegistration -ErrorAction SilentlyContinue
    if ($current -and $current.'Inno Setup: App Path' -ceq $extendedInstall) {
      Set-ItemProperty -LiteralPath $qaRegistration -Name 'Inno Setup: App Path' -Value $install
    }
  }
  $isolation.reinstallRetainedQaData = $true
  $isolation.scanShortcutVerified = $true

  $phase = 'customer-workspace-reopen'
  $null = Invoke-QaWorkspaceStartup 'customer-reopen' $customerProof.reopened $expectedSidecar ([ref]$phase) `
    $firstCustomerLaunch.desktopPid $firstCustomerLaunch.sidecarPid -CustomerConsent accept -ExistingCustomerWorkspace
  # Startup may legitimately update the customer database. Keep all other fingerprints from the first launch.
  $customerDatabase = Join-Path $customerData 'workspace.sqlite'
  $dataHashes[$customerDatabase] = Get-QaDataHash $customerDatabase
  Assert-QaDataRetained $firstLaunch
  Assert-ProductionSentinels

  $relaunch = [ordered]@{ status = 'failed'; stage = 'launching'; elapsedMs = $null }
  $result.checks.relaunch = $relaunch
  $secondLaunch = Invoke-QaWorkspaceStartup 'relaunch' $relaunch $expectedSidecar ([ref]$phase) $firstLaunch.desktopPid $firstLaunch.sidecarPid
  if ((Get-QaDataHash $profileSentinel) -cne $dataHashes[$profileSentinel]) { throw 'The QA profile sentinel changed during relaunch.' }
  $isolation.qaRelaunchVerified = $true

  $phase = 's5-update-prepare'
  $update = [ordered]@{
    status = 'failed'; transport = 'synthetic-official-fixture'; liveGitHubSignIn = 'NotTested'; windowsHostRestart = 'NotTested'
    nativeUpdateBrowserReady = $false; nativeUpdateBrowserFailureReproduced = $false; nativeUpdateBrowserRetryReady = $false
    nativeUpdateBrowserEvidence = [ordered]@{}
  }
  $result.checks.s5Update = $update
  if ([string]$manifest.windowsRunId -cnotmatch '^[1-9][0-9]{0,17}$' -or [long]$manifest.windowsRunId -le 1 -or
      [string]$manifest.windowsRunId -cne $env:GITHUB_RUN_ID) { throw 'The S5 update requires the exact gated Windows run identity.' }
  $transportEvidence = Invoke-QaUpdateTransportFixture
  $update['nativeWebView2TransportEvidence'] = $transportEvidence
  $transportPassed = $transportEvidence['status'] -ceq 'passed'
  $update['nativeWebView2Transport'] = $transportPassed
  $update['nativeSignInRoundTripFixture'] = $transportPassed
  if (!$transportPassed) {
    Write-Warning ('S5 WebView2 transport fixture failed. ' + ($transportEvidence | ConvertTo-Json -Compress))
  }
  $updaterProject = Join-Path $repo 'desktop/tests/S5QaUpdaterRuntime/S5QaUpdaterRuntime.csproj'
  $verifierOutput = & dotnet run --project $updaterProject -c Release
  if ($LASTEXITCODE -ne 0 -or !$verifierOutput) { throw 'The compiled S5 verifier regression failed.' }
  $cases = ($verifierOutput | Select-Object -Last 1) | ConvertFrom-Json -AsHashtable
  if ($cases.passed -ne $true -or $cases.hashMismatchRejected -ne $true -or $cases.rollbackRejected -ne $true -or
      $cases.productionBundleRejected -ne $true -or $cases.unboundDownloadRejected -ne $true -or
      $cases.retainedInstallerCleanupChecked -ne $true -or $cases.windowsProcessStartChecked -ne $true) {
    throw 'The verifier did not demonstrate the required Windows process and negative authorization cases.'
  }
  foreach ($case in @('hashMismatchRejected', 'rollbackRejected', 'productionBundleRejected', 'windowsProcessStartChecked')) {
    $update[$case] = $true
  }
  $fixtureRoot = Get-WorkPath (Join-Path $out ('update-transport-' + $nonce))
  if (Test-Path -LiteralPath $fixtureRoot) { throw 'The synthetic update staging root already exists.' }
  $fixtureOutput = & dotnet run --project $updaterProject --no-build -c Release -- --stage-windows-fixture $installer $manifestPath $fixtureRoot
  if ($LASTEXITCODE -ne 0 -or !$fixtureOutput) { throw 'The compiled updater fixture did not verify and download the real candidate.' }
  $fixture = ($fixtureOutput | Select-Object -Last 1) | ConvertFrom-Json -AsHashtable
  if ($fixture.verified -ne $true -or $fixture.currentRejected -ne $true -or $fixture.downloaded -ne 1) {
    throw 'The isolated update verifier did not prove eligibility and exactly one download.'
  }
  $verifiedInstaller = Get-WorkPath ([string]$fixture.installerPath)
  if (!$verifiedInstaller.StartsWith($fixtureRoot.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase) -or
      (Get-FileHash -LiteralPath $verifiedInstaller -Algorithm SHA256).Hash -cne $installerHash -or
      (Get-Item -LiteralPath $verifiedInstaller).Length -ne [long]$release.bytes) { throw 'The verified update does not match the gated installer.' }
  $update['downloadVerified'] = $true
  $update['downloadCount'] = 1
  $update['currentRejected'] = $true
  $update['windowsRunId'] = [string]$manifest.windowsRunId
  Invoke-QaUpdateDataCheck 'seed'

  # Only the disposable installed fixture is made older. The installer,
  # staged bundle and production sentinels stay at their gated hashes.
  $installedManifest = Join-Path $install 'bundle-manifest.json'
  Assert-NoLinks $installedManifest
  $priorManifest = Get-Content -LiteralPath $installedManifest -Raw | ConvertFrom-Json -AsHashtable
  if ([string]$priorManifest.windowsRunId -cne [string]$manifest.windowsRunId) { throw 'The installed S5 provenance differs before the update fixture.' }
  $priorManifest.windowsRunId = ([long]$manifest.windowsRunId - 1).ToString([Globalization.CultureInfo]::InvariantCulture)
  $priorManifest.sourceCommit = if ([string]$manifest.sourceCommit -clike 'a*') { 'b' * 40 } else { 'a' * 40 }
  $priorManifest | ConvertTo-Json -Depth 9 | Set-Content -LiteralPath $installedManifest -Encoding utf8
  $olderManifestHash = (Get-FileHash -LiteralPath $installedManifest -Algorithm SHA256).Hash
  if ($olderManifestHash -ceq $manifestHash) { throw 'The synthetic installed baseline cannot be distinguished from the update.' }

  $updateStartup = [ordered]@{ status = 'failed'; stage = 'launching'; elapsedMs = $null }
  $update['updateParentStartup'] = $updateStartup
  $updateParent = Invoke-QaWorkspaceStartup 's5-update-parent' $updateStartup $expectedSidecar ([ref]$phase) $secondLaunch.desktopPid $secondLaunch.sidecarPid -BeforeShutdown {
    param([Diagnostics.Process]$DesktopProcess, [Diagnostics.Process]$SidecarProcess)
    Assert-QaUpdateBrowserRetry $DesktopProcess $update
    if ($DesktopProcess.HasExited -or $SidecarProcess.HasExited -or
        (Get-FileHash -LiteralPath $verifiedInstaller -Algorithm SHA256).Hash -cne $installerHash) {
      throw 'The exact application, owned Sidecar and verified installer must be ready at handoff.'
    }
    $updateLog = Join-Path $out 's5-verified-update.log'
    Assert-NoLinks $updateLog
    if (Test-Path -LiteralPath $updateLog) { throw 'The update parent proof needs a fresh installer log.' }
    $arguments = @('/SILENT', '/SUPPRESSMSGBOXES', '/NORESTART', '/S5REOPEN', ('/S5UPDATEPARENT={0}' -f $DesktopProcess.Id), ('/LOG="{0}"' -f $updateLog))
    $updateProcess.installer = Start-Process -FilePath $verifiedInstaller -ArgumentList $arguments -WorkingDirectory $fixtureRoot -PassThru
    $waitingForParent = $false
    $updateWait = [Diagnostics.Stopwatch]::StartNew()
    while ($updateWait.Elapsed.TotalSeconds -lt 25 -and !$updateProcess.installer.HasExited -and !$DesktopProcess.HasExited -and !$SidecarProcess.HasExited) {
      if (Test-Path -LiteralPath $updateLog -PathType Leaf) {
        Assert-NoLinks $updateLog
        if ((Get-Content -LiteralPath $updateLog -Raw -ErrorAction SilentlyContinue) -cmatch 'S5 QA: waiting for update parent\.') {
          $waitingForParent = $true
          break
        }
      }
      Start-Sleep -Milliseconds 150
    }
    if (!$waitingForParent -or $updateProcess.installer.HasExited -or $DesktopProcess.HasExited -or $SidecarProcess.HasExited -or
        (Get-FileHash -LiteralPath $installedManifest -Algorithm SHA256).Hash -cne $olderManifestHash) {
      throw 'The update did not wait for the still-running installed S5 desktop and Sidecar.'
    }
    $update['parentWaitVerified'] = $true
  }

  $phase = 's5-update-install'
  if (!$updateProcess.installer.WaitForExit(120000) -or $updateProcess.installer.ExitCode -ne 0) {
    throw 'The actual verified update installer did not complete after the installed app exited.'
  }
  $uninstaller = Get-OwnedUninstaller
  Assert-InstalledPayload
  Assert-QaShortcuts $expectedTarget 'updateShortcuts'
  Assert-ProductionSentinels
  $update['installedAndVerified'] = $true
  $update['ownedSidecarShutdown'] = $updateStartup.qaSidecarExited
  $updatedStartup = [ordered]@{ status = 'failed'; stage = 'launching'; elapsedMs = $null }
  $update['reopenedStartup'] = $updatedStartup
  $updated = Invoke-QaWorkspaceStartup 's5-update-reopened' $updatedStartup $expectedSidecar ([ref]$phase) $updateParent.desktopPid $updateParent.sidecarPid `
    -AlreadyLaunched -UpdateBrowserEvidence $update['nativeUpdateBrowserEvidence']
  $update['nativeSettingsWindow'] = $true
  $update['nativeUpdateBrowserReady'] = $true
  Invoke-QaUpdateDataCheck 'check'
  if ((Get-QaDataHash $profileSentinel) -cne $dataHashes[$profileSentinel]) { throw 'The QA WebView2 profile sentinel changed during the verified update.' }
  $update['qaDataAndProfileRetained'] = $true
  # Collect installed-window evidence independently, then enforce both gates.
  if (!$transportPassed) {
    $phase = 's5-update-transport'
    throw 'The actual WebView2 update transport fixture did not complete successfully.'
  }
  $update['status'] = 'passed'

  # The application may write legitimate startup data on relaunch. Compare
  # pre/post fingerprints separately for each installer operation.
  $phase = 'uninstall'
  $dataHashes = Get-QaDataSnapshot $retainedData $updated
  if ((Invoke-Inno $uninstaller 'uninstall-s5-qa.log') -ne 0) { throw 'S5 QA uninstall failed.' }
  $uninstalled = $true
  if ((Test-Path -LiteralPath "$currentUserUninstall\$qaId") -or (Test-Path -LiteralPath $appPath) -or
      @($qaShortcuts.path | Where-Object { Test-Path -LiteralPath $_ }).Count) { throw 'S5 QA uninstall left application files, shortcuts, or registration.' }
  if ((Test-Path -LiteralPath $install) -and @(Get-ChildItem -LiteralPath $install -Force).Count) { throw 'S5 QA uninstall left payload files.' }
  Assert-QaDataRetained $updated
  $isolation.qaDataRetained = $true
  Assert-ProductionSentinels
  $phase = 'side-by-side-recovery'
  $isolation.sideBySideRecovery = & "$PSScriptRoot/test-s5-installer-recovery.ps1" -InstallerPath $installer -OutputDir $out -PrimaryInstallPath $install -ExpectedSourceCommit $head -ExpectedInstallerSha256 $installerHash -ResolveShortcut {
    param($path)
    $raw, $arguments, $appUserModelId, $encoding = [ZhikeS5QaShortcutPaths]::ReadShortcut($path)
    [pscustomobject]@{ target = Get-CanonicalShortcutPath $raw; arguments = $arguments; appUserModelId = $appUserModelId; appUserModelIdEncoding = $encoding }
  } -AssertProtectedState {
    Assert-ProductionSentinels
    Assert-QaDataRetained $updated
  }
  $isolation.productionSentinelsPreserved = $true
  $isolation.status = 'passed'
  $result.status = 'passed'
} catch {
  $failed = $true
  $result['failureStage'] = $phase
  $result['errorType'] = $_.Exception.GetType().Name
  $result['failureLine'] = $_.InvocationInfo.ScriptLineNumber
  $result['hresult'] = '0x{0:X8}' -f $_.Exception.GetBaseException().HResult
  Write-Warning "S5 QA installer check failed at $phase (line $($result.failureLine), $($result.errorType), $($result.hresult))."
} finally {
  if ($updateProcess.installer) {
    try {
      if (!$updateProcess.installer.HasExited) { $updateProcess.installer.Kill($true); $null = $updateProcess.installer.WaitForExit(5000) }
    } finally { $updateProcess.installer.Dispose() }
  }
  if ($registrationOwned -and -not $uninstalled -and (Test-Path -LiteralPath "$currentUserUninstall\$qaId")) {
    try { $null = Invoke-Inno (Get-OwnedUninstaller) 'cleanup-s5-qa.log' }
    catch { Write-Warning 'S5 QA cleanup could not uninstall the owned test registration.' }
  }
  $result | ConvertTo-Json -Depth 7 | Set-Content -LiteralPath $resultPath -Encoding UTF8
}
Write-Output $resultPath
if ($failed) { throw 'The S5 QA installer did not pass the isolation checks.' }
