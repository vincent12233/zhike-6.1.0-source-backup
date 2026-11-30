'use strict';

const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { join } = require('node:path');
const { createWsCaptureSidecar } = require('./helpers/ws-capture-sidecar-fixture.cjs');

(async () => {
  const repo = join(__dirname, '..');
  const fixture = await createWsCaptureSidecar();
  try {
    const dotnet = process.env.ZHIKE_TEST_DOTNET || join(repo, '.tools', 'dotnet10', 'dotnet.exe');
    const project = join(repo, 'desktop/tests/WsQueuePayloadRuntime/WsQueuePayloadRuntime.csproj');
    const child = spawn(dotnet, ['run', '--project', project, '-c', 'Release'], {
      cwd: repo, stdio: 'inherit', windowsHide: true, signal: AbortSignal.timeout(45_000),
      env: { ...process.env, ZHIKE_WS_CAPTURE_FIXTURE_ORIGIN: fixture.origin,
        ZHIKE_WS_CAPTURE_FIXTURE_API_TOKEN: fixture.token, ZHIKE_WS_CAPTURE_FIXTURE_NATIVE_TOKEN: fixture.captureToken },
    });
    const [code] = await once(child, 'exit');
    if (code !== 0) throw new Error('Native queue and Sidecar receipt integration failed.');
  } finally {
    await fixture.close();
  }
})().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
