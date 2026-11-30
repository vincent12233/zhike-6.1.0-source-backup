'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const repo = path.resolve(__dirname, '../..');
const source = fs.readFileSync(path.join(repo, 'desktop/src/Zhike.Desktop/Views/LegacyUiHostPage.xaml.cs'), 'utf8');
function between(first, last) {
  const begin = source.indexOf(first), end = source.indexOf(last, begin);
  assert.ok(begin >= 0 && end > begin, 'Compile the exact production monitor method');
  return source.slice(begin, end);
}
const methods = between('    private async Task<BridgeResponse> ConfigureGroupMonitorAsync(', '    private async Task<BridgeResponse> SetGroupMonitorStateAsync(')
  + between('    private JsonElement GroupMonitorRuntimeStatusFor(', '    private bool IsGroupDiscoveryReady(')
  + between('    private static string StringValue(', '    private static string ResolveResourcesRoot(');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'zhike-group-config-'));
try {
  const generated = path.join(temporary, 'GroupMonitorHost.generated.cs');
  fs.writeFileSync(generated, 'using System.Text.Json;\nusing Zhike.Desktop.Services;\npartial class GroupMonitorHost {\n' + methods + '\n}\n');
  const output = execFileSync(process.env.ZHIKE_TEST_DOTNET || 'dotnet', ['run', '--project',
    path.join(__dirname, 'WsGroupMonitorConfigurationRuntime/WsGroupMonitorConfigurationRuntime.csproj'), '-c', 'Release',
    '-p:GroupMonitorGeneratedHost=' + generated], { cwd: repo, encoding: 'utf8', timeout: 90000, maxBuffer: 1024 * 1024 });
  process.stdout.write(output);
  assert.match(output, /group monitor configuration: 8 production cases passed/);
} finally { fs.rmSync(temporary, { recursive: true, force: true }); }
