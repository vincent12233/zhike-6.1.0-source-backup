# Shared by the installed-app smoke and its isolated fault-injection tests.
function Invoke-InstallerSmokeLifecycle {
  param(
    [Parameter(Mandatory)][scriptblock]$Observe,
    [Parameter(Mandatory)][scriptblock]$Cleanup,
    [Parameter(Mandatory)][System.Collections.IDictionary]$Context,
    [Parameter(Mandatory)][System.Collections.IDictionary]$Outcome
  )
  $primaryFailure = $null
  $cleanupFailure = $null
  try {
    $null = & $Observe $Context
    $Outcome['observationStatus'] = 'passed'
  } catch {
    $primaryFailure = $_
    $Outcome['observationStatus'] = 'failed'
    $Outcome['primaryErrorType'] = $_.Exception.GetType().FullName
  }
  try {
    $null = & $Cleanup $Context
    $Outcome['cleanupStatus'] = 'passed'
  } catch {
    $cleanupFailure = $_
    $Outcome['cleanupStatus'] = 'failed'
    $Outcome['cleanupErrorType'] = $_.Exception.GetType().FullName
  }
  if ($primaryFailure -or $cleanupFailure) { $Outcome['status'] = 'failed' }
  # The original observation failure remains the thrown error. Cleanup still
  # fails the smoke when observation passed, and both outcomes remain visible.
  if ($primaryFailure) { throw $primaryFailure }
  if ($cleanupFailure) { throw $cleanupFailure }
}

function Get-InstallerSmokeLogSummary {
  param([Parameter(Mandatory)][System.Collections.IDictionary]$Result)
  # Uploads can fail independently of validation. Emit a bounded summary in
  # the job log without file paths, process IDs, exception text or user data.
  $summary = [ordered]@{ status = 'unknown'; checks = [ordered]@{} }
  if ($Result['status'] -cin @('passed', 'failed')) { $summary.status = $Result['status'] }
  $source = [string]$Result['sourceCommit']
  if ($source -cmatch '^[0-9a-f]{40}$') { $summary.sourceCommit = $source }
  $checks = $Result['checks']
  if ($checks -is [System.Collections.IDictionary]) {
    foreach ($name in @('shellStartup', 'nativeWindow')) {
      $check = $checks[$name]
      if ($check -isnot [System.Collections.IDictionary]) { continue }
      $safe = [ordered]@{}
      foreach ($field in @('status', 'stage', 'shutdown', 'observationStatus', 'cleanupStatus',
          'primaryErrorType', 'cleanupErrorType', 'failureStage', 'errorType', 'webErrorStatus')) {
        $value = [string]$check[$field]
        if ($value -cmatch '^[a-zA-Z0-9_.-]{1,96}$') { $safe[$field] = $value }
      }
      [long]$elapsed = 0
      if ([long]::TryParse([string]$check['elapsedMs'], [ref]$elapsed) -and $elapsed -ge 0 -and $elapsed -le 3600000) {
        $safe.elapsedMs = $elapsed
      }
      $summary.checks[$name] = $safe
    }
    foreach ($name in @('firstInstallExitCode', 'overwriteExitCode', 'uninstallExitCode')) {
      [int]$code = 0
      if ([int]::TryParse([string]$checks[$name], [ref]$code)) { $summary.checks[$name] = $code }
    }
    foreach ($name in @('overwriteExternalDataPreserved', 'uninstallExternalDataPreserved')) {
      if ($checks[$name] -is [bool]) { $summary.checks[$name] = $checks[$name] }
    }
  }
  return $summary
}
