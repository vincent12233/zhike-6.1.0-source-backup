'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repo = path.resolve(__dirname, '..');
const installer = fs.readFileSync(path.join(repo, 'scripts/build-winui-installer.ps1'), 'utf8');
const bundle = fs.readFileSync(path.join(repo, 'scripts/build-winui-bundle.ps1'), 'utf8');

assert.match(installer, /\[switch\]\$ReleaseGate/);
assert.ok(installer.includes('if ($ReleaseGate) {'));
assert.match(installer, /if \(\$S5Qa -and -not \$ReleaseGate\) \{ throw 'The S5 QA installer requires -ReleaseGate\.' \}/);
const defaultOutput = installer.match(/\$OutputDir = if \(\[string\]::IsNullOrWhiteSpace\(\$OutputDir\)\) \{[\s\S]*?(?=\n\$stageInput)/)?.[0];
assert.ok(defaultOutput, 'installer must resolve configured and default destinations before staging');
assert.match(defaultOutput, /if \(\$S5Qa\) \{ Join-Path \$repo 'work\\s5-qa\\installer' \}\s+elseif \(\$ReleaseGate\) \{ Join-Path \$repo 'releases' \}\s+else \{ Join-Path \$repo 'work\\winui-installer-output' \}\s+\} else \{\s+\$OutputDir\s+\}/,
  'S5 QA, production release and development builds must have separate defaults');
assert.match(installer, /-not \$out\.StartsWith\(\$qaWork, \[StringComparison\]::OrdinalIgnoreCase\)\) \{ throw 'S5 QA stage and output must stay below work\/s5-qa\.' \}/);
assert.ok(installer.includes("-\\d+\\.\\d+\\.\\d+-WinUI"));
assert.match(installer, /release-output-manifest\.json/);
assert.match(installer, /formal release output must contain exactly one versioned installer/);
assert.match(installer, /releaseGate\s*=\s*'passed'/);
assert.match(installer, /version\s*=\s*\$AppVersion/);
assert.match(installer, /sha256\s*=\s*\$installerHash/);
assert.match(installer, /recovery\s*=.*不重新启用旧客户端/);
assert.doesNotMatch(installer, /rollback\s*=.*上一版安装包/);

assert.match(bundle, /Assert-ChildPath \$out \(Join-Path \$repo 'work'\)/);
assert.match(bundle, /releaseGate = if \(\$ReleaseGate\) \{ 'passed' \}/);
assert.match(bundle, /zhike-winui-\$Version-\$RuntimeIdentifier/);

console.log('release output contract: the formal output is manifest-backed and contains one current 6.0 installer only');
