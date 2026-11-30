'use strict';
// Compile and execute the actual native presentation methods. XAML controls
// and the session owner are value-only stubs; visibility logic is never copied
// into a test-side model. This does not claim Windows compositor acceptance.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const repo = path.resolve(__dirname, '../..');
const source = ['LegacyUiHostPage.xaml.cs', 'LegacyUiHostPage.CollectorBoard.cs'].map(file =>
  fs.readFileSync(path.join(repo, 'desktop/src/Zhike.Desktop/Views', file), 'utf8')).join('\n');

function member(name, optional = false) {
  const match = new RegExp('^    private (?:static )?(?:async )?(?:void|bool|double|string|int|long|Task(?:<\\w+>)?|JsonElement(?:\\?|\\[\\])?)\\s+' + name + '\\b', 'm').exec(source);
  if (!match && optional) return null;
  assert.ok(match, 'Production member must exist: ' + name);
  const begin = match.index;
  const brace = source.indexOf('{', begin), arrow = source.indexOf('=>', begin);
  if (arrow >= 0 && (brace < 0 || arrow < brace)) return source.slice(begin, source.indexOf(';', arrow) + 1);
  let depth = 0, mode = 'code';
  for (let i = brace; i < source.length; i++) {
    const ch = source[i], next = source[i + 1];
    if (mode === 'line') { if (ch === '\n') mode = 'code'; continue; }
    if (mode === 'block') { if (ch === '*' && next === '/') { mode = 'code'; i++; } continue; }
    if (mode === 'string' || mode === 'char') {
      if (ch === '\\') { i++; continue; }
      if (ch === (mode === 'string' ? '"' : "'")) mode = 'code';
      continue;
    }
    if (ch === '/' && next === '/') { mode = 'line'; i++; continue; }
    if (ch === '/' && next === '*') { mode = 'block'; i++; continue; }
    if (ch === '"') { mode = 'string'; continue; }
    if (ch === "'") { mode = 'char'; continue; }
    if (ch === '{') depth++;
    if (ch === '}' && --depth === 0) return source.slice(begin, i + 1);
  }
  assert.fail('Could not find end of production member: ' + name);
}
const names = ['ArchiveHostPath', 'SyncPooledWsPresentation', 'HideWsOverlay', 'IsWsChatPresented', 'IsWsOverlayPresentationActive',
  'OnLegacyNavigationStarting', 'OnLegacyNavigationCompleted', 'IsAllowedNavigation', 'IsTrustedWorkbenchOrigin', 'IsWorkbenchDocument',
  'OnLegacyProcessFailed', 'ResetLegacyWebView', 'IsWsWorkspaceRoute', 'ApplyTrustedWsRouteVisibility', 'ApplyWsBounds', 'SnapToRaster', 'StringValue', 'GetDouble', 'GetLong', 'GetBool',
  'IsGroupDiscoveryReady', 'OwnsGroupFilterScope', 'IsGroupIdentityVerificationContext', 'CanAutomaticallyVerifyGroups', 'OwnsAutomaticGroupGeneration',
  'IsValidGroupVerificationRequest', 'CancelCollectorGroupFilterAsync', 'CaptureProducerCurrent', 'IsAllowedWsPopupNavigation',
  'ExecuteCollectorGroupFilterAsync', 'ExecuteCollectorScriptAsync', 'CanArmDedicatedLogin', 'TryCompleteDedicatedLoginAsync', 'IsWsOpenCurrent',
  'CancelDedicatedSignIn', 'LeaveDedicatedLoginPresentation',
  'ProjectGroupDiscovery', 'ProjectGroupRowStructure', 'ProjectManualGroupVerification', 'IsGroupDiscoveryScanId', 'GroupAdapterForCoverage', 'ProjectGroupIdentityEvidence', 'HasGroupAdapterFields', 'ProjectGroupAdapter', 'ProjectGroupDiscoveryRows',
  'GetInt', 'ProjectOpenedGroupDiscovery', 'IsOpenedGroupJidOnlyRow', 'IsBoundOpenedGroupRow', 'IsSafeOpenedGroupTitle'];
const extracted = names.map(name => ({ name, code: member(name) }));
for (const [name, pattern] of [
  ['BuildDedicatedLoginSurfaceProbeScript', /^    internal static string BuildDedicatedLoginSurfaceProbeScript\(\) => """[\s\S]*?^        """;/m],
  ['WsOpenScope', /^    private sealed record WsOpenScope\([^;]+\);$/m],
  ['DedicatedLoginIntent', /^    private sealed record DedicatedLoginIntent\([^;]+\);$/m],
]) {
  const code = source.match(pattern)?.[0];
  assert.ok(code, 'Execute native login handoff with production declarations: ' + name);
  extracted.push({name, code});
}
assert.match(source, /var armLogin = CanArmDedicatedLogin\(session\.CollectorState, session\.Purpose, loginRequestId\);\s*await EnsureWsCollectorInitializedAsync[\s\S]{1,500}?if \(session\.CollectorState is "paused" or "running"\) armLogin = false;\s*await StopWsCollectorAsync\(session, "login-visible"\)[\s\S]{1,1000}?if \(armLogin && session\.CollectorState == "login-visible"\)\s*_dedicatedLoginIntent = new\(openScope, loginRequestId, new\(session\.Generation\)\);/,
  'check native state before opening the login view can overwrite a paused or running collector');
assert.match(source, /action == "open-collector" && payload\.TryGetProperty\("autoResumeAfterLogin"[\s\S]{0,280}autoResume\.ValueKind == JsonValueKind\.True/);
assert.match(source, /var interruptedSignIn = CancelDedicatedSignIn\(session\);[\s\S]*?if \(action == "pause-collector" \|\| \(action == "hide-collector" && session\.CollectorState == "login-visible"\)\)\s*await StopWsCollectorAsync\(session, action == "hide-collector" && interruptedSignIn \? "not-started" : "paused"\);/,
  'an explicit pause must win even when a QR login is still armed');
const adapterVersion = source.match(/^    private const int GroupAdapterVersion = \d+;$/m)?.[0];
const openedEvidence = [...source.matchAll(/^    private const string Opened(?:Titled)?(?:MessageQuorum|OwnedHeader)Evidence = "[a-z-]+";$/gm)].map(match => match[0]);
assert.ok(adapterVersion, 'The adapter version comes from the native host');
assert.equal(openedEvidence.length, 4, 'Opened-pane evidence literals come from the native host');
for (const name of ['ShowWsOverlay', 'RestoreWsOverlayPresentation', 'PresentBoardCollector']) {
  const code = member(name, true); if (code) extracted.push({ name, code });
}
const temporary = fs.mkdtempSync(path.join(os.tmpdir(), 'zhike-ws-presentation-'));
try {
  const generated = path.join(temporary, 'PresentationHost.generated.cs');
  fs.writeFileSync(generated, '#nullable enable\nusing System.Diagnostics;\nusing System.Globalization;\nusing System.Text;\nusing System.Text.Json;\nusing Zhike.Desktop.Services;\nusing WsWebViewSession = Session;\npartial class PresentationHost {\n' + adapterVersion + '\n' + openedEvidence.join('\n') + '\n' + extracted.map(row => row.code).join('\n\n') + '\n}\n');
  const bundledDotnet = path.join(repo, '.tools/dotnet-linux/dotnet');
  const dotnet = process.env.ZHIKE_TEST_DOTNET || (process.platform !== 'win32' && fs.existsSync(bundledDotnet) ? bundledDotnet : 'dotnet');
  for (const s5 of ['false', 'true']) {
    let output;
    try {
      output = execFileSync(dotnet, ['run', '--project', path.join(__dirname, 'WsPresentationRuntime/WsPresentationRuntime.csproj'),
        '-c', 'Release', '-p:PresentationGeneratedHost=' + generated, '-p:WsPresentationS5=' + s5],
      { cwd: repo, encoding: 'utf8', timeout: 90000, maxBuffer: 2 * 1024 * 1024, windowsHide: true });
    } catch (error) {
      if (error.stdout) process.stdout.write(error.stdout);
      if (error.stderr) process.stderr.write(error.stderr);
      throw error;
    }
    process.stdout.write(output);
    assert.match(output, /"passed":36,"failed":0/, 'All native presentation, projection and polling cases must pass with S5=' + s5);
  }
  console.log(JSON.stringify({ suite: 'WS presentation runtime', source: 'actual extracted production C#', realWinUI: false,
    realWhatsApp: false, methods: extracted.map(({ name, code }) => ({ name, sha256: crypto.createHash('sha256').update(code).digest('hex') })) }));
} finally { fs.rmSync(temporary, { recursive: true, force: true }); }
