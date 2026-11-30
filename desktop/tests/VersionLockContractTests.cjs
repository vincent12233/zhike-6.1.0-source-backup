'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repo = path.resolve(__dirname, '..', '..');
const { version } = require(path.join(repo, 'resources/app/package.json'));
const manager = fs.readFileSync(path.join(repo, 'desktop/src/Zhike.Desktop/Services/LocalServiceManager.cs'), 'utf8');
const project = fs.readFileSync(path.join(repo, 'desktop/src/Zhike.Desktop/Zhike.Desktop.csproj'), 'utf8');
const server = fs.readFileSync(path.join(repo, 'resources/app/server.mjs'), 'utf8');

assert.equal(project.match(/<InformationalVersion>([^<]+)<\/InformationalVersion>/)?.[1], version,
  'desktop assembly informational version must match the app package');
assert.equal(server.match(/const APP_VERSION\s*=\s*'([^']+)'/)?.[1], version,
  'sidecar version must match the app package');
assert.match(manager, /ExpectedAppVersion/);
const probe = manager.match(/private async Task<string\?> ReadHealthVersionAsync[\s\S]*?(?=\n    internal static bool ProofMatches)/)?.[0];
assert.ok(probe, 'readiness must verify a response from the loopback Sidecar');
assert.match(probe, /var version = root\.GetProperty\("appVersion"\)\.GetString\(\);\s+var proof = root\.GetProperty\("instanceProof"\)\.GetString\(\);\s+if \(version is null \|\| !ProofMatches\(info\.ApiToken, process\.Id, nonce, version, proof\)\) return null;/);
assert.match(probe, /return ReferenceEquals\(process, _process\) && ReferenceEquals\(info, _info\) && !process\.HasExited \? version : null;/);
const startup = manager.match(/private async Task WaitForHealthAsync[\s\S]*?(?=\n    private void EnsureResources)/)?.[0];
assert.ok(startup, 'startup must wait for authenticated version agreement before marking the Sidecar ready');
assert.match(startup, /var version = await ReadHealthVersionAsync\(info, cancellationToken\)\.ConfigureAwait\(false\);\s+if \(version is not null\)\s+\{\s+if \(string\.Equals\(version, ExpectedAppVersion, StringComparison\.Ordinal\)\) return;\s+StartupFailure = new\("health-version"\);/);
assert.match(startup, /安装文件混装/);
assert.match(startup, /程序不会回退到旧资源/);

console.log(`version lock contract: desktop and local resources must match ${version} and cannot silently roll back`);
