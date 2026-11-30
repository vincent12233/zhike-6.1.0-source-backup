'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const repo = path.resolve(__dirname, '../..');
const read = file => fs.readFileSync(path.join(repo, file), 'utf8');
const host = read('desktop/src/Zhike.Desktop/Views/LegacyUiHostPage.xaml.cs');
const api = read('desktop/src/Zhike.Desktop/Services/ApiClient.cs');
const start = host.indexOf('    private async Task<BridgeResponse> QueueVisibleWsCaptureAsync(');
const end = host.indexOf('    private static JsonElement ParseWebViewJsonResult(', start);
assert.ok(start >= 0 && end > start, 'Compile the actual queue handoff method');
const dtoStart = api.indexOf('public sealed record WsMessageEnvelopeDto(');
const dtoEnd = api.indexOf('public sealed class WsCaptureRequestException', dtoStart);
assert.ok(dtoStart >= 0 && dtoEnd > dtoStart, 'Compile the production capture DTOs');
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'zhike-visible-queue-'));
try {
  const generated = path.join(temporary, 'QueueHost.generated.cs');
  fs.writeFileSync(generated, '#nullable enable\nusing System.Text.Json;\nusing System.Text.Json.Serialization;\nusing Zhike.Desktop.Services;\n'
    + 'namespace Zhike.Desktop.Services {\n' + api.slice(dtoStart, dtoEnd) + '\n}\n'
    + 'partial class QueueHost {\n' + host.slice(start, end) + '\n}\n');
  const dotnet = process.env.ZHIKE_TEST_DOTNET || 'dotnet';
  let output;
  try {
    output = execFileSync(dotnet, ['run', '--project', path.join(__dirname, 'WsVisibleCaptureQueueRuntime/WsVisibleCaptureQueueRuntime.csproj'),
      '-c', 'Release', '-p:VisibleQueueGeneratedHost=' + generated],
    { cwd: repo, encoding: 'utf8', timeout: 90000, maxBuffer: 1024 * 1024 });
  } catch (error) {
    if (error.stdout) process.stdout.write(error.stdout);
    if (error.stderr) process.stderr.write(error.stderr);
    throw error;
  }
  process.stdout.write(output);
  assert.match(output, /visible capture queue: 5 production handoff cases passed/);
} finally {
  fs.rmSync(temporary, { recursive: true, force: true });
}
