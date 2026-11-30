#requires -Version 7.2
[CmdletBinding()]
param(
  [Parameter(Mandatory)][string]$InstallerPath,
  [Parameter(Mandatory)][string]$OutputDir,
  [Parameter(Mandatory)][string]$PrimaryInstallPath,
  [Parameter(Mandatory)][ValidatePattern('^[0-9a-f]{40}$')][string]$ExpectedSourceCommit,
  [Parameter(Mandatory)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ExpectedInstallerSha256,
  [Parameter(Mandatory)][scriptblock]$ResolveShortcut,
  [Parameter(Mandatory)][scriptblock]$AssertProtectedState
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
if (-not $IsWindows -or $env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') {
  throw 'Run this installer recovery smoke only on a disposable GitHub-hosted Windows runner.'
}

function Assert-NoReparsePath([string]$Path) {
  $cursor = $Path
  while ($cursor) {
    $entry = Get-Item -LiteralPath $cursor -Force -ErrorAction SilentlyContinue
    if ($entry -and ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
      throw 'A recovery smoke file or directory is a reparse point.'
    }
    $cursor = [IO.Path]::GetDirectoryName($cursor)
  }
}

$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$work = (Join-Path $repo 'work\s5-qa') + '\'
$installer = [IO.Path]::GetFullPath($InstallerPath, $repo)
$out = [IO.Path]::GetFullPath($OutputDir, $repo)
foreach ($path in @($installer, $out)) {
  if (-not $path.StartsWith($work, [StringComparison]::OrdinalIgnoreCase) -or $path -match '["\r\n]') {
    throw 'Recovery smoke inputs and evidence must stay under work/s5-qa.'
  }
  Assert-NoReparsePath $path
}
$local = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
$desktop = [Environment]::GetFolderPath([Environment+SpecialFolder]::DesktopDirectory)
$programs = [Environment]::GetFolderPath([Environment+SpecialFolder]::Programs)
if (!$local -or !$desktop -or !$programs) { throw 'The recovery smoke requires a local Windows desktop profile.' }
$primary = Join-Path $local 'Programs\ZhikeS5Qa'
if ([IO.Path]::GetFullPath($PrimaryInstallPath) -ne $primary) { throw 'The primary smoke path must be the fixed S5 QA install path.' }
$primaryId = '{FBB12D6E-1FA9-4C86-96C9-1A2BFE3A9CD0}_is1'
$uninstallRegistry = 'SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall'

function Get-SmokeShortcuts([string]$Suffix, [string]$AppId) {
  foreach ($folder in @($desktop, $programs)) {
    [pscustomobject]@{ path = (Join-Path $folder "知客 S5 隔离测试$Suffix.lnk"); arguments = ''; appId = $AppId }
    [pscustomobject]@{ path = (Join-Path $folder "知客 S5 扫码验收$Suffix.lnk"); arguments = '--enable-live-whatsapp'; appId = "$AppId.Scan" }
    [pscustomobject]@{ path = (Join-Path $folder "知客 客户档案验收$Suffix.lnk"); arguments = '--test-customer-workspace'; appId = "$AppId.Customers" }
  }
}

function New-SmokeRecoverySlot([int]$Number) {
  if ($Number -eq 1) {
    $directory = Join-Path $local 'ZhikeS5QaRecovery'
    $id = '{D34885AB-C1BC-4FD9-8631-083E560F2172}_is1'
    $shortcuts = @(Get-SmokeShortcuts '（修复）' 'Zhike.S5.Acceptance.Recovery')
  } else {
    $directory = Join-Path $local "ZhikeS5QaRecovery$Number"
    $id = '{ABD3E3B7-0E11-414A-BB53-53D0120000' + $Number.ToString('00') + '}_is1'
    $shortcuts = @(Get-SmokeShortcuts "（修复 $Number）" "Zhike.S5.Acceptance.Recovery$Number")
  }
  return [pscustomobject]@{
    directory = $directory; id = $id; key = "Registry::HKEY_CURRENT_USER\$uninstallRegistry\$id"
    exe = (Join-Path $directory 'Zhike.S5.Acceptance.exe'); shortcuts = $shortcuts
    keepMarker = (Join-Path $directory 'synthetic-user-file.txt'); ownsInstall = $false; ownsKeepMarker = $false
  }
}

$primaryShortcuts = @(Get-SmokeShortcuts '' 'Zhike.S5.Acceptance').path
$legacy = New-SmokeRecoverySlot 1
$numbered = New-SmokeRecoverySlot 2
$primaryMarker = Join-Path $primary 'synthetic-primary-residue.txt'
$blockerMarker = Join-Path $legacy.directory 'synthetic-recovery-residue.txt'
$recoveryFixtureNonce = [Guid]::NewGuid().ToString('N')
$phase = 'preflight'
$proof = [ordered]@{
  status = 'failed'; sourceCommit = $ExpectedSourceCommit; installerSha256 = $null
  usedDefaultDestination = $false; recoveryAppIdVerified = $false
  payloadVerified = $false; scanShortcutVerified = $false; recoveryUpgradeVerified = $false
  ownedUninstallVerified = $false; primaryFixturePreserved = $false; protectedStatePreserved = $false
  numberedSlot = 2; numberedInteractiveFinish = $null; bothOldPositionsPreserved = $false; numberedAppIdVerified = $false
  numberedPayloadVerified = $false; numberedShortcutsVerified = $false; numberedUpgradeReusedWithPrimaryAvailable = $false
  numberedUpgradeEvidence = $null
  numberedTamperedShortcutRefused = $false; numberedOwnedUninstallVerified = $false
  exitCodes = [ordered]@{}
}

function Test-UninstallKey([string]$Id) {
  foreach ($hive in @([Microsoft.Win32.RegistryHive]::CurrentUser, [Microsoft.Win32.RegistryHive]::LocalMachine)) {
    foreach ($view in @([Microsoft.Win32.RegistryView]::Registry64, [Microsoft.Win32.RegistryView]::Registry32)) {
      $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey($hive, $view)
      try {
        $key = $base.OpenSubKey("$uninstallRegistry\$Id")
        if ($key) { $key.Dispose(); return $true }
      } finally { $base.Dispose() }
    }
  }
  return $false
}

function Invoke-RecoverySetup([string]$Executable, [string]$Step) {
  $log = Join-Path $out "s5-recovery-$Step.log"
  Assert-NoReparsePath $log
  # No /DIR. This exercises the same slot selection as ordinary setup launch.
  $arguments = @('/VERYSILENT', '/SUPPRESSMSGBOXES', '/NORESTART', ('/LOG="{0}"' -f $log))
  $process = Start-Process -FilePath $Executable -ArgumentList $arguments -Wait -PassThru
  try { $proof.exitCodes[$Step] = $process.ExitCode; return $process.ExitCode }
  finally { $process.Dispose() }
}

function Read-RecoverySetupDecision([string]$Step) {
  $log = Join-Path $out "s5-recovery-$Step.log"
  $decision = [ordered]@{ logPresent = $false; selectedSlot = $null; rejections = @(); shortcutRejections = @() }
  Assert-NoReparsePath $log
  if (-not (Test-Path -LiteralPath $log -PathType Leaf)) { return $decision }
  $decision.logPresent = $true
  $prefix = '^\s*(?:[0-9]{4}-[0-9]{2}-[0-9]{2}\s+[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?\s+)?S5 QA: '
  $selection = $prefix + 'selected (?:independent recovery )?installation slot (?<slot>[0-9]{1,2})\.'
  $rejection = $prefix + 'skipped (?:installation|registered repair) slot (?<slot>[0-9]{1,2})\.\s*(?<reason>QA-DIR-0[0-9])\b'
  $shortcut = $prefix + 'shortcut ownership rejected \((?<reason>load|target-unavailable|target-mismatch|arguments)\)\.'
  foreach ($line in [IO.File]::ReadLines($log)) {
    if ($line -match $selection -and [int]$Matches.slot -in (0..32)) {
      $decision.selectedSlot = [int]$Matches.slot
    } elseif ($line -match $rejection -and [int]$Matches.slot -in (0..32) -and $decision.rejections.Count -lt 66) {
      $decision.rejections += [ordered]@{ slot = [int]$Matches.slot; reason = $Matches.reason }
    } elseif ($line -match $shortcut -and $Matches.reason -notin $decision.shortcutRejections) {
      $decision.shortcutRejections += $Matches.reason
    }
  }
  return $decision
}

function Assert-Marker([string]$Path) {
  Assert-NoReparsePath $Path
  if (-not (Test-Path -LiteralPath $Path -PathType Leaf) -or (Get-Item -LiteralPath $Path).Length -ne $recoveryFixtureNonce.Length -or
      [IO.File]::ReadAllText($Path) -cne $recoveryFixtureNonce) { throw 'A synthetic recovery smoke sentinel changed.' }
}

function Assert-PrimaryFixture {
  Assert-Marker $primaryMarker
  foreach ($path in $primaryShortcuts) { Assert-Marker $path }
  if (@(Get-ChildItem -LiteralPath $primary -Force).Count -ne 1 -or (Test-UninstallKey $primaryId)) {
    throw 'Recovery setup changed the unregistered primary installation.'
  }
  $null = & $AssertProtectedState
}

function Assert-LegacyBlocker {
  Assert-Marker $blockerMarker
  foreach ($link in $legacy.shortcuts) { Assert-Marker $link.path }
  if (@(Get-ChildItem -LiteralPath $legacy.directory -Force).Count -ne 1 -or (Test-UninstallKey $legacy.id)) {
    throw 'Numbered recovery changed the unregistered legacy repair location.'
  }
}

function Get-RecoveryUninstaller($Slot) {
  $record = Get-ItemProperty -LiteralPath $Slot.key -ErrorAction SilentlyContinue
  if (!$record -or $record.'Inno Setup: App Path' -ne $Slot.directory -or
      $record.UninstallString -notmatch '^"([^"\r\n]+\\unins\d{3}\.exe)"$') {
    throw 'The independent recovery AppId was not registered at its fixed path.'
  }
  $executable = [IO.Path]::GetFullPath($Matches[1])
  Assert-NoReparsePath $executable
  if ([IO.Path]::GetDirectoryName($executable) -ne $Slot.directory -or -not (Test-Path -LiteralPath $executable -PathType Leaf)) {
    throw 'The recovery uninstaller is outside the owned recovery installation.'
  }
  return $executable
}

function Assert-RecoveryPayload($Slot) {
  $manifestPath = Join-Path $Slot.directory 'bundle-manifest.json'
  Assert-NoReparsePath $manifestPath
  $manifest = Get-Content -LiteralPath $manifestPath -Raw | ConvertFrom-Json
  if ($manifest.sourceCommit -cne $ExpectedSourceCommit -or $manifest.distribution -cne 's5-qa' -or $manifest.releaseGate -cne 'passed') {
    throw 'The recovery payload does not match the gated S5 installer source.'
  }
  foreach ($relative in @('Zhike.S5.Acceptance.exe', 'resources/app/node.exe', 'resources/app/server.mjs')) {
    $entry = @($manifest.files | Where-Object { $_.path -ceq $relative })
    $file = Join-Path $Slot.directory $relative
    Assert-NoReparsePath $file
    if ($entry.Count -ne 1 -or (Get-Item -LiteralPath $file).Length -ne $entry[0].bytes -or
        (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $entry[0].sha256) {
      throw 'A fixed-path recovery executable or Sidecar file differs from its bundle entry.'
    }
  }
  foreach ($expected in $Slot.shortcuts) {
    Assert-NoReparsePath $expected.path
    if (-not (Test-Path -LiteralPath $expected.path -PathType Leaf)) { throw 'A recovery shortcut is missing.' }
    $shortcut = & $ResolveShortcut $expected.path
    if (!$shortcut -or $shortcut.target -ne $Slot.exe -or $shortcut.arguments -cne $expected.arguments -or $shortcut.appUserModelId -cne $expected.appId) {
      throw 'A recovery shortcut has a different target, arguments, or shell identity.'
    }
  }
}

function Assert-RecoveryRemoved($Slot) {
  if ((Test-UninstallKey $Slot.id) -or @($Slot.shortcuts.path | Where-Object { Test-Path -LiteralPath $_ }).Count -or
      @(Get-ChildItem -LiteralPath $Slot.directory -Force).Count -ne 1) {
    throw 'Recovery uninstall left its registered files or did not preserve the unowned fixture.'
  }
  Assert-Marker $Slot.keepMarker
}

function Remove-SmokeMarker([string]$Path) {
  if (Test-Path -LiteralPath $Path) {
    Assert-Marker $Path
    Remove-Item -LiteralPath $Path
  }
}

function Remove-EmptySmokeDirectory([string]$Path) {
  Assert-NoReparsePath $Path
  if ((Test-Path -LiteralPath $Path -PathType Container) -and @(Get-ChildItem -LiteralPath $Path -Force).Count -eq 0) {
    Remove-Item -LiteralPath $Path
  }
}

$null = New-Item -ItemType Directory -Force -Path $out
$resultPath = Join-Path $out 'installer-recovery-smoke-result.json'
Assert-NoReparsePath $resultPath
$ownsPrimary = $false
$createdPrimaryDirectory = $false
$ownsBlocker = $false
try {
  Assert-NoReparsePath $primary
  if ((Test-Path -LiteralPath $primary) -and (-not (Test-Path -LiteralPath $primary -PathType Container) -or
      @(Get-ChildItem -LiteralPath $primary -Force).Count)) {
    throw 'The fixed primary smoke directory must be absent or empty before preparing the synthetic residue.'
  }
  foreach ($path in $primaryShortcuts) {
    Assert-NoReparsePath $path
    if (Test-Path -LiteralPath $path) { throw 'A primary smoke shortcut preexists.' }
  }
  if (Test-UninstallKey $primaryId) { throw 'A primary use of the S5 AppId preexists.' }
  foreach ($index in 1..32) {
    $candidate = New-SmokeRecoverySlot $index
    foreach ($path in (@($candidate.directory) + $candidate.shortcuts.path)) {
      Assert-NoReparsePath $path
      if (Test-Path -LiteralPath $path) { throw 'A reserved repair program directory or shortcut preexists.' }
    }
    if (Test-UninstallKey $candidate.id) { throw 'A recovery use of the S5 AppId preexists.' }
  }
  $commit = git -C $repo rev-parse HEAD
  $proof.installerSha256 = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash
  if ($LASTEXITCODE -ne 0 -or $commit -cne $ExpectedSourceCommit -or $proof.installerSha256 -ne $ExpectedInstallerSha256) {
    throw 'Recovery smoke provenance differs from the installer verified by the primary smoke.'
  }
  $null = & $AssertProtectedState

  $phase = 'prepare-primary-residue'
  if (-not (Test-Path -LiteralPath $primary)) {
    $null = New-Item -ItemType Directory -Path $primary
    $createdPrimaryDirectory = $true
  }
  $ownsPrimary = $true
  [IO.File]::WriteAllText($primaryMarker, $recoveryFixtureNonce)
  foreach ($path in $primaryShortcuts) { [IO.File]::WriteAllText($path, $recoveryFixtureNonce) }

  $phase = 'default-fallback'
  if ((Invoke-RecoverySetup $installer 'default-fallback') -ne 0) { throw 'Default setup did not select the S5 recovery installation.' }
  $uninstaller = Get-RecoveryUninstaller $legacy
  $legacy.ownsInstall = $true
  $proof.usedDefaultDestination = $true
  $proof.recoveryAppIdVerified = $true
  Assert-RecoveryPayload $legacy
  Assert-PrimaryFixture
  $proof.payloadVerified = $true
  $proof.scanShortcutVerified = $true

  $phase = 'recovery-upgrade'
  [IO.File]::WriteAllText($legacy.keepMarker, $recoveryFixtureNonce)
  $legacy.ownsKeepMarker = $true
  if ((Invoke-RecoverySetup $installer 'recovery-upgrade') -ne 0) { throw 'Default setup could not upgrade the existing recovery installation.' }
  $uninstaller = Get-RecoveryUninstaller $legacy
  Assert-RecoveryPayload $legacy
  Assert-PrimaryFixture
  Assert-Marker $legacy.keepMarker
  $proof.recoveryUpgradeVerified = $true

  $phase = 'recovery-uninstall'
  if ((Invoke-RecoverySetup $uninstaller 'recovery-uninstall') -ne 0) { throw 'Recovery uninstall failed.' }
  $legacy.ownsInstall = $false
  Assert-RecoveryRemoved $legacy
  Assert-PrimaryFixture
  $proof.ownedUninstallVerified = $true
  Remove-SmokeMarker $legacy.keepMarker
  $legacy.ownsKeepMarker = $false

  $phase = 'numbered-default-double-residue'
  $ownsBlocker = $true
  [IO.File]::WriteAllText($blockerMarker, $recoveryFixtureNonce)
  foreach ($link in $legacy.shortcuts) { [IO.File]::WriteAllText($link.path, $recoveryFixtureNonce) }
  Assert-PrimaryFixture
  Assert-LegacyBlocker
  $finish = & "$PSScriptRoot/test-s5-installer-finish.ps1" -InstallerPath $installer -OutputDir $out `
    -ExpectedInstallerSha256 $ExpectedInstallerSha256 -ExpectedInstallPath $numbered.directory -FreshNumberedRepairSlot 2
  $proof.numberedInteractiveFinish = $finish
  if ($finish.status -eq 'NotTested') {
    if ((Invoke-RecoverySetup $installer 'numbered-default-fallback') -ne 0) { throw 'Default setup did not select the numbered repair position.' }
  } elseif ($finish.status -ne 'Passed' -or !$finish.checkboxFound -or !$finish.checkboxVisible -or !$finish.checkboxUnchecked -or
      $finish.qaProcessLaunched -or !$finish.noRunEntry -or $finish.exitCode -ne 0) {
    throw 'The numbered installer finish-page verification failed.'
  }
  $uninstaller = Get-RecoveryUninstaller $numbered
  $numbered.ownsInstall = $true
  $proof.numberedAppIdVerified = $true
  Assert-RecoveryPayload $numbered
  $proof.numberedPayloadVerified = $true
  $proof.numberedShortcutsVerified = $true
  Assert-PrimaryFixture
  Assert-LegacyBlocker

  $phase = 'numbered-upgrade-with-primary-available'
  [IO.File]::WriteAllText($numbered.keepMarker, $recoveryFixtureNonce)
  $numbered.ownsKeepMarker = $true
  Remove-SmokeMarker $primaryMarker
  foreach ($path in $primaryShortcuts) { Remove-SmokeMarker $path }
  $upgradeLog = Join-Path $out 's5-recovery-numbered-upgrade.log'
  Assert-NoReparsePath $upgradeLog
  if (Test-Path -LiteralPath $upgradeLog) { throw 'The numbered upgrade decision log must be fresh.' }
  $upgradeEvidence = [ordered]@{
    setupExitCode = $null; primaryRegistrationPresent = $null; primaryShortcutPresent = $null
    primaryFilesPresent = $null; installerDecision = $null; decisionErrorType = $null
  }
  $proof.numberedUpgradeEvidence = $upgradeEvidence
  try {
    $upgradeEvidence.setupExitCode = Invoke-RecoverySetup $installer 'numbered-upgrade'
    if ($upgradeEvidence.setupExitCode -ne 0) { throw 'Default setup could not upgrade the existing numbered repair installation.' }
    $uninstaller = Get-RecoveryUninstaller $numbered
    Assert-RecoveryPayload $numbered
    Assert-Marker $numbered.keepMarker
    Assert-LegacyBlocker
    $upgradeEvidence.primaryRegistrationPresent = Test-UninstallKey $primaryId
    $upgradeEvidence.primaryShortcutPresent = @($primaryShortcuts | Where-Object { Test-Path -LiteralPath $_ }).Count -gt 0
    $upgradeEvidence.primaryFilesPresent = @(Get-ChildItem -LiteralPath $primary -Force).Count -gt 0
    if ($upgradeEvidence.primaryRegistrationPresent -or $upgradeEvidence.primaryShortcutPresent -or $upgradeEvidence.primaryFilesPresent) {
      throw 'Numbered repair upgrade selected the now-available primary position.'
    }
  } finally {
    try { $upgradeEvidence.installerDecision = Read-RecoverySetupDecision 'numbered-upgrade' }
    catch { $upgradeEvidence.decisionErrorType = $_.Exception.GetBaseException().GetType().Name }
    Write-Host ('S5 numbered upgrade evidence ' + ($upgradeEvidence | ConvertTo-Json -Depth 5 -Compress))
  }
  if ($null -eq $upgradeEvidence.installerDecision -or $upgradeEvidence.installerDecision.selectedSlot -ne $proof.numberedSlot) {
    throw 'The numbered repair upgrade did not report selecting its existing registered slot.'
  }
  $null = & $AssertProtectedState
  $proof.numberedUpgradeReusedWithPrimaryAvailable = $true
  [IO.File]::WriteAllText($primaryMarker, $recoveryFixtureNonce)
  foreach ($path in $primaryShortcuts) { [IO.File]::WriteAllText($path, $recoveryFixtureNonce) }

  $phase = 'numbered-tampered-shortcut-uninstall'
  $shortcutPath = ($numbered.shortcuts | Where-Object arguments -eq '--enable-live-whatsapp' | Select-Object -First 1).path
  $shortcutBackup = Join-Path $out ('numbered-owned-shortcut-' + [Guid]::NewGuid().ToString('N') + '.lnk')
  $tamperLog = Join-Path $out "s5-recovery-$phase.log"
  Assert-NoReparsePath $shortcutPath
  Assert-NoReparsePath $shortcutBackup
  Assert-NoReparsePath $tamperLog
  if (Test-Path -LiteralPath $tamperLog) { throw 'The numbered uninstall refusal log must be fresh.' }
  $shortcutHash = (Get-FileHash -LiteralPath $shortcutPath -Algorithm SHA256).Hash
  [IO.File]::Move($shortcutPath, $shortcutBackup)
  try {
    $markerBytes = [Text.Encoding]::UTF8.GetBytes($recoveryFixtureNonce)
    $file = [IO.File]::Open($shortcutPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
    try { $file.Write($markerBytes, 0, $markerBytes.Length) }
    finally { $file.Dispose() }
    if ((Invoke-RecoverySetup $uninstaller $phase) -eq 0 -or
        -not (Select-String -LiteralPath $tamperLog -Pattern 'QA-DIR-09.*QA-DIR-06' -Quiet) -or
        (Get-RecoveryUninstaller $numbered) -ne $uninstaller) {
      throw 'Numbered recovery did not refuse to uninstall after its shortcut was replaced.'
    }
    Assert-Marker $shortcutPath
  } finally {
    Remove-SmokeMarker $shortcutPath
    Assert-NoReparsePath $shortcutBackup
    if ((Get-FileHash -LiteralPath $shortcutBackup -Algorithm SHA256).Hash -ne $shortcutHash) {
      throw 'The saved owned numbered shortcut changed before restoration.'
    }
    [IO.File]::Move($shortcutBackup, $shortcutPath)
  }
  Assert-RecoveryPayload $numbered
  Assert-Marker $numbered.keepMarker
  Assert-PrimaryFixture
  Assert-LegacyBlocker
  $proof.numberedTamperedShortcutRefused = $true

  $phase = 'numbered-owned-uninstall'
  if ((Invoke-RecoverySetup $uninstaller 'numbered-uninstall') -ne 0) { throw 'Numbered recovery uninstall failed.' }
  $numbered.ownsInstall = $false
  Assert-RecoveryRemoved $numbered
  Assert-PrimaryFixture
  Assert-LegacyBlocker
  $proof.numberedOwnedUninstallVerified = $true
  $proof.bothOldPositionsPreserved = $true
  $proof.primaryFixturePreserved = $true
  $proof.protectedStatePreserved = $true
  $proof.status = 'passed'
} catch {
  $proof.failureStage = $phase
  $proof.failureLine = $_.InvocationInfo.ScriptLineNumber
  $proof.errorType = $_.Exception.GetType().Name
  Write-Warning "S5 repair smoke failed at $phase (line $($proof.failureLine), $($proof.errorType))."
  throw
} finally {
  foreach ($slot in @($numbered, $legacy)) {
    if ($slot.ownsInstall) {
      try { $null = Invoke-RecoverySetup (Get-RecoveryUninstaller $slot) ('cleanup-' + [IO.Path]::GetFileName($slot.directory)) }
      catch { Write-Warning 'Owned S5 recovery uninstall cleanup could not run.' }
    }
    if ($slot.ownsKeepMarker) {
      try {
        Remove-SmokeMarker $slot.keepMarker
        Remove-EmptySmokeDirectory $slot.directory
      } catch { Write-Warning 'Owned S5 recovery marker cleanup could not finish.' }
    }
  }
  try {
    if ($ownsBlocker) {
      Remove-SmokeMarker $blockerMarker
      foreach ($link in $legacy.shortcuts) { Remove-SmokeMarker $link.path }
      Remove-EmptySmokeDirectory $legacy.directory
    }
    if ($ownsPrimary) {
      Remove-SmokeMarker $primaryMarker
      foreach ($path in $primaryShortcuts) { Remove-SmokeMarker $path }
      if ($createdPrimaryDirectory) { Remove-EmptySmokeDirectory $primary }
    }
  } catch { Write-Warning 'Synthetic recovery fixture cleanup could not finish.' }
  $proof | ConvertTo-Json -Depth 7 | Set-Content -LiteralPath $resultPath -Encoding UTF8
}
return [pscustomobject]$proof
