param([Parameter(Mandatory)][string]$Stage,[switch]$PrivateArchiveOnly)
$ErrorActionPreference = 'Stop'
$repo = Split-Path $PSScriptRoot
$source = Join-Path $repo 'scripts/baileys-history-qa'
$workRoot = [IO.Path]::GetFullPath((Join-Path $repo 'work'))
$cache = Join-Path $workRoot ('directory-deps-' + [guid]::NewGuid().ToString('N'))
$dest = Join-Path $Stage 'resources/dedicated-directory'
New-Item -ItemType Directory -Force -Path $workRoot,$dest | Out-Null
New-Item -ItemType Directory -Path $cache | Out-Null
$pushed = $false
try {
  Copy-Item -LiteralPath "$source/package.json","$source/pnpm-lock.yaml" -Destination $cache
  Push-Location $cache
  $pushed = $true
  $flags = @('install','--prod','--frozen-lockfile','--ignore-scripts','--config.node-linker=hoisted')
  if ($env:ZHIKE_PNPM_OFFLINE_STORE) { $flags += @('--offline','--store-dir',$env:ZHIKE_PNPM_OFFLINE_STORE) }
  & pnpm @flags
  if ($LASTEXITCODE) { throw 'Locked directory dependencies could not be installed' }
  $deps = Join-Path $cache 'node_modules'
  if (Get-ChildItem $deps -Recurse -Force -Attributes ReparsePoint | Select-Object -First 1) { throw 'Expected standalone dependency files' }
  & robocopy $deps "$dest/node_modules" /E /XD .bin .pnpm /XF .* /NFL /NDL /NJH /NJS /NP
  if ($LASTEXITCODE -ge 8) { throw 'Directory dependency copy failed' }
  Copy-Item -LiteralPath "$source/session-vault.mjs","$source/history-records.mjs","$source/ordinary-history.mjs" -Destination $dest
  Copy-Item -LiteralPath "$source/account-archive.mjs","$source/account-archive-live.mjs","$repo/resources/dedicated-directory/private-archive-controller.mjs" -Destination $dest
  Copy-Item -LiteralPath "$repo/resources/dedicated-directory/archive-provider.mjs","$repo/resources/dedicated-directory/archive-analysis.mjs","$repo/resources/dedicated-directory/inline-archive-service.mjs" -Destination $dest
  if ($PrivateArchiveOnly) {
    & "$Stage/resources/app/node.exe" --check "$dest/account-archive-live.mjs"
    if ($LASTEXITCODE) { throw 'Packaged private archive failed validation' }
    return
  }
  Copy-Item -LiteralPath "$source/read-history-probe.mjs","$source/dedicated-groups.mjs","$repo/resources/dedicated-directory/service.mjs","$repo/resources/dedicated-directory/group-reading.mjs","$repo/resources/dedicated-directory/vip-chat.mjs" -Destination $dest
  & "$Stage/resources/app/node.exe" --input-type=module -e "await import(requireUrl()) ; function requireUrl(){ return new URL('file:///' + process.argv[1].replaceAll(String.fromCharCode(92), '/')).href }" "$dest/service.mjs"
  if ($LASTEXITCODE) { throw 'Packaged directory service failed import' }
} finally {
  if ($pushed) { Pop-Location }
  $created = Get-Item -LiteralPath $cache -Force
  if ($created.Parent.FullName -ne $workRoot -or $created.Name -notmatch '^directory-deps-[0-9a-f]{32}$' -or
      ($created.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected dependency staging directory' }
  Remove-Item -LiteralPath $created.FullName -Recurse -Force
}

