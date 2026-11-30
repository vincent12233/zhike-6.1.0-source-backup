#requires -Version 7.2
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../scripts/diagnostics/installer-smoke.ps1')

function Assert-True([bool]$Condition, [string]$Message) {
  if (-not $Condition) { throw $Message }
}

foreach ($scenario in @('passed', 'primary', 'cleanup', 'both')) {
  $context = @{ calls = [Collections.Generic.List[string]]::new(); scenario = $scenario }
  $diagnostic = [ordered]@{ status = 'passed' }
  $failure = $null
  try {
    Invoke-InstallerSmokeLifecycle -Context $context -Outcome $diagnostic -Observe {
      param($state)
      $state.calls.Add('observe')
      if ($state.scenario -in @('primary', 'both')) { throw [InvalidOperationException]::new('original-startup-failure') }
    } -Cleanup {
      param($state)
      $state.calls.Add('cleanup')
      if ($state.scenario -in @('cleanup', 'both')) { throw [TimeoutException]::new('owned-process-cleanup-timeout') }
    }
  } catch { $failure = $_ }
  Assert-True (($context.calls -join ',') -ceq 'observe,cleanup') 'Observation and owned cleanup must each run exactly once.'
  Assert-True ($diagnostic.observationStatus -ceq $(if ($scenario -in @('primary', 'both')) { 'failed' } else { 'passed' })) 'Observation result was lost.'
  Assert-True ($diagnostic.cleanupStatus -ceq $(if ($scenario -in @('cleanup', 'both')) { 'failed' } else { 'passed' })) 'Cleanup result was lost.'
  if ($scenario -eq 'passed') {
    Assert-True ($null -eq $failure -and $diagnostic.status -ceq 'passed') 'Successful smoke failed.'
  } else {
    $expected = if ($scenario -in @('primary', 'both')) { 'original-startup-failure' } else { 'owned-process-cleanup-timeout' }
    Assert-True ($failure.Exception.Message -ceq $expected -and $diagnostic.status -ceq 'failed') 'Cleanup masked the primary error or incorrectly passed.'
  }
  if ($scenario -eq 'both') {
    Assert-True ($diagnostic.primaryErrorType -ceq 'System.InvalidOperationException') 'Primary exception type was not retained.'
    Assert-True ($diagnostic.cleanupErrorType -ceq 'System.TimeoutException') 'Cleanup exception type was not retained.'
  }
}

$result = @{
  status = 'failed'; sourceCommit = 'a' * 40; error = 'PRIVATE customer/path/token'; installDirectory = 'PRIVATE path'
  checks = @{
    shellStartup = @{ status = 'failed'; stage = 'ready'; observationStatus = 'passed'; cleanupStatus = 'failed'; cleanupErrorType = 'System.TimeoutException'; elapsedMs = 75000; error = 'PRIVATE'; pid = 1234 }
    nativeWindow = @{ status = 'Passed'; stage = 'PRIVATE invalid stage'; errorType = 'PRIVATE invalid type' }
    firstInstallExitCode = 0; overwriteExternalDataPreserved = $true; privateData = 'PRIVATE'
  }
}
$summary = Get-InstallerSmokeLogSummary $result
$json = $summary | ConvertTo-Json -Depth 5 -Compress
Assert-True ($json -notmatch 'PRIVATE|installDirectory|"pid"|"error"') 'Job summary exposed unapproved diagnostic content.'
Assert-True ($summary.checks.shellStartup.observationStatus -ceq 'passed' -and $summary.checks.shellStartup.cleanupStatus -ceq 'failed') 'Job summary cannot distinguish startup from cleanup.'
Assert-True ($summary.checks.firstInstallExitCode -eq 0 -and $summary.checks.overwriteExternalDataPreserved) 'Installer result was omitted.'
Assert-True ($json.Length -lt 2048) 'Job summary exceeded its diagnostic budget.'
Write-Output 'Installer diagnostics: primary/cleanup failures remain distinct; bounded job summary is redacted (5 cases passed).'

# Load the real function bodies, without running installer entry-point code.
# Only the runner profile path, process I/O and optional UI probe are replaced;
# diagnostic parsing, readiness checks, lifecycle callbacks and cleanup run as
# shipped. This catches PowerShell scope/return bugs that helper-only tests miss.
$sourcePath = Join-Path $PSScriptRoot '../scripts/verify-winui-installer.ps1'
$tokens = $null
$parseErrors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($sourcePath, [ref]$tokens, [ref]$parseErrors)
Assert-True ($parseErrors.Count -eq 0) 'The production installer smoke has parse errors.'
foreach ($name in @('Assert-NoLinks', 'Assert-NoApplicationProcess', 'Assert-InstalledShellStartup')) {
  $definitions = @($ast.EndBlock.Statements | Where-Object {
    $_ -is [Management.Automation.Language.FunctionDefinitionAst] -and $_.Name -ceq $name
  })
  Assert-True ($definitions.Count -eq 1) "Cannot uniquely load production function $name."
  . ([scriptblock]::Create($definitions[0].Extent.Text))
}

class InstallerSmokeFakeProcess {
  [int]$Id = 12345
  [int]$ExitCode = 73
  [bool]$HasExited = $false
  [bool]$CloseAccepted = $true
  [bool]$GracefulExit = $true
  [bool]$KillExit = $true
  [Collections.Generic.List[string]]$Calls = [Collections.Generic.List[string]]::new()

  [bool] CloseMainWindow() {
    $this.Calls.Add('close')
    return $this.CloseAccepted
  }
  [bool] WaitForExit([int]$milliseconds) {
    $this.Calls.Add("wait:$milliseconds")
    $exited = switch ($milliseconds) {
      10000 { $this.GracefulExit }
      5000 { $this.KillExit }
      default { throw "Unexpected shutdown deadline: $milliseconds" }
    }
    if ($exited) { $this.HasExited = $true }
    return $exited
  }
  [void] Kill([bool]$entireProcessTree) {
    if (-not $entireProcessTree) { throw 'Owned shutdown must include the process tree.' }
    $this.Calls.Add('kill-tree')
  }
  [void] Dispose() { $this.Calls.Add('dispose') }
}

function Invoke-InstalledStartupCase([string]$Scenario, [string]$FixtureRoot) {
  # These caller locals intentionally have the same shape as the production
  # script. Observe/Cleanup must update these exact dictionaries via the helper.
  $install = Join-Path $FixtureRoot 'installed'
  $fakeProfile = Join-Path $FixtureRoot 'profile'
  $localApplicationData = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)
  $result = [ordered]@{ applicationLaunched = $false; checks = [ordered]@{} }
  $flaUiProbe = 'synthetic-ui-probe'
  $state = @{
    process = [InstallerSmokeFakeProcess]::new()
    calls = [Collections.Generic.List[string]]::new()
  }
  if ($Scenario -in @('cleanup', 'both', 'forced-stop')) { $state.process.GracefulExit = $false }
  if ($Scenario -in @('cleanup', 'both')) { $state.process.KillExit = $false }
  if ($Scenario -eq 'already-exited') { $state.process.HasExited = $true }
  if ($Scenario -eq 'no-window') { $state.process.CloseAccepted = $false }

  function Join-Path([string]$Path, [string]$ChildPath) {
    if ($Path -ceq $localApplicationData -and $ChildPath -ceq 'Zhike6') { return $fakeProfile }
    Microsoft.PowerShell.Management\Join-Path -Path $Path -ChildPath $ChildPath
  }
  function Get-Process {
    [CmdletBinding()]
    param([string]$Name)
    Assert-True ($Name -ceq 'Zhike*') 'Startup must check for pre-existing application processes.'
    $state.calls.Add('check-existing-processes')
  }
  function Start-Process {
    param([string]$FilePath, [string]$WorkingDirectory, [switch]$PassThru)
    Assert-True ($FilePath -ceq (Join-Path $install 'Zhike.Desktop.exe')) 'Startup launched the wrong executable.'
    Assert-True ($WorkingDirectory -ceq $install -and $PassThru) 'Startup did not retain its own process handle.'
    $state.calls.Add('launch')
    if ($Scenario -eq 'launch-failure') { throw [InvalidOperationException]::new('synthetic-launch-failure') }
    $null = New-Item -ItemType Directory -Path $fakeProfile
    $diagnosticPath = Join-Path $fakeProfile 'host-startup.json'
    $payload = @{
      pid = $state.process.Id; stage = 'ready'; failureStage = 'webview-load'
      errorType = 'System.InvalidOperationException'; webErrorStatus = 'ConnectionAborted'; hresult = '0x80004005'
    }
    if ($Scenario -in @('primary', 'both')) { $payload.stage = 'error' }
    if ($Scenario -eq 'wrong-pid') { $payload.pid++ }
    $json = if ($Scenario -eq 'oversized') { ' ' * 16385 } else { $payload | ConvertTo-Json -Compress }
    [IO.File]::WriteAllText($diagnosticPath, $json)
    return $state.process
  }
  function Assert-FlaUiInstalledWindow($Process, [string]$Desktop) {
    Assert-True ([object]::ReferenceEquals($Process, $state.process)) 'The UI probe received a different process.'
    Assert-True ($Desktop -ceq (Join-Path $install 'Zhike.Desktop.exe')) 'The UI probe received a different executable.'
    $state.calls.Add('ui-probe')
    if ($Scenario -eq 'ui-failure') { throw [InvalidOperationException]::new('synthetic-ui-probe-failure') }
    # Unexpected success-stream output must not escape the lifecycle helper.
    Write-Output 'synthetic-probe-output'
  }
  function Start-Sleep {
    param([int]$Milliseconds)
    throw "A terminal synthetic diagnostic did not terminate observation ($Milliseconds ms sleep)."
  }

  $failure = $null
  $output = @()
  try { $output = @(Assert-InstalledShellStartup) } catch { $failure = $_ }
  return @{ result = $result; state = $state; failure = $failure; output = $output }
}

$fixtureRoot = Join-Path ([IO.Path]::GetTempPath()) ('zhike installer startup ' + [Guid]::NewGuid().ToString('N'))
$scenarios = @('ready', 'primary', 'cleanup', 'both', 'forced-stop', 'no-window', 'already-exited',
  'launch-failure', 'wrong-pid', 'oversized', 'ui-failure')
try {
  foreach ($scenario in $scenarios) {
    $caseRoot = Join-Path $fixtureRoot $scenario
    $null = New-Item -ItemType Directory -Path $caseRoot -Force
    $actual = Invoke-InstalledStartupCase $scenario $caseRoot
    $check = $actual.result.checks.shellStartup
    $observedPassed = $scenario -in @('ready', 'cleanup', 'forced-stop', 'no-window')
    $cleanupPassed = $scenario -notin @('cleanup', 'both')
    $expectedError = switch ($scenario) {
      { $_ -in @('primary', 'both') } { 'The installed workbench reported a shell startup error.' }
      'cleanup' { 'Unable to stop the smoke-owned application.' }
      'already-exited' { 'The installed application exited before the workbench was ready.' }
      'launch-failure' { 'synthetic-launch-failure' }
      'wrong-pid' { 'The shell startup diagnostic did not come from the installed application process.' }
      'oversized' { 'Invalid shell startup diagnostic size.' }
      'ui-failure' { 'synthetic-ui-probe-failure' }
      default { $null }
    }
    Assert-True ($check.observationStatus -ceq $(if ($observedPassed) { 'passed' } else { 'failed' })) "$scenario lost the production observation result."
    Assert-True ($check.cleanupStatus -ceq $(if ($cleanupPassed) { 'passed' } else { 'failed' })) "$scenario lost the production cleanup result."
    Assert-True ($check.status -ceq $(if ($expectedError) { 'failed' } else { 'passed' })) "$scenario did not fail closed."
    Assert-True ($null -ne $check.elapsedMs -and $check.elapsedMs -ge 0) "$scenario did not execute cleanup timing."
    Assert-True ($actual.output.Count -eq 0) "$scenario leaked callback output or returned before the helper completed."
    if ($expectedError) {
      Assert-True ($null -ne $actual.failure -and $actual.failure.Exception.Message -ceq $expectedError) "$scenario masked or swallowed the original error."
    } else { Assert-True ($null -eq $actual.failure) "$scenario unexpectedly failed." }
    Assert-True ($actual.result.applicationLaunched -eq ($scenario -ne 'launch-failure')) "$scenario lost the caller's launch state."
    $expectedCalls = 'check-existing-processes,launch'
    if ($observedPassed -or $scenario -eq 'ui-failure') { $expectedCalls += ',ui-probe' }
    Assert-True (($actual.state.calls -join ',') -ceq $expectedCalls) "$scenario repeated or bypassed launch/UI checks."

    $expectedShutdownCalls = switch ($scenario) {
      'launch-failure' { '' }
      'already-exited' { 'dispose' }
      { $_ -in @('cleanup', 'both', 'forced-stop') } { 'close,wait:10000,kill-tree,wait:5000,dispose' }
      'no-window' { 'close,kill-tree,wait:5000,dispose' }
      default { 'close,wait:10000,dispose' }
    }
    Assert-True (($actual.state.process.Calls -join ',') -ceq $expectedShutdownCalls) "$scenario changed owned shutdown order, timeout or disposal."
    $expectedShutdown = switch ($scenario) {
      { $_ -in @('launch-failure', 'cleanup', 'both') } { $null }
      'already-exited' { 'already-exited' }
      { $_ -in @('forced-stop', 'no-window') } { 'terminated' }
      default { 'closed' }
    }
    Assert-True ($check.shutdown -ceq $expectedShutdown) "$scenario misreported the shutdown result."
    if ($scenario -in @('primary', 'both')) {
      Assert-True ($check.stage -ceq 'error' -and $check.failureStage -ceq 'webview-load' -and
        $check.errorType -ceq 'System.InvalidOperationException' -and $check.hresult -ceq '0x80004005') "$scenario lost the real diagnostic fields."
    }
    if ($scenario -eq 'both') {
      Assert-True ($check.primaryErrorType -ceq 'System.Management.Automation.RuntimeException' -and
        $check.cleanupErrorType -ceq 'System.Management.Automation.RuntimeException') 'The production double failure did not preserve both errors.'
    }
    Write-Output "PASS installed startup: $scenario"
  }
  Write-Output "Passed $($scenarios.Count) production installed-startup integration cases (synthetic process and temporary profile)."
} finally {
  if (Test-Path -LiteralPath $fixtureRoot) { Remove-Item -LiteralPath $fixtureRoot -Recurse -Force }
}
