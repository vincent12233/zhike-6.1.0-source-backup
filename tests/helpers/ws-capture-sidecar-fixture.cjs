'use strict';

const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { mkdirSync, mkdtempSync, rmSync, writeFileSync } = require('node:fs');
const { createServer } = require('node:net');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { observeSidecarStartup, requestWithStartupDiagnostics } = require('./sidecar-startup-observer.cjs');

async function createWsCaptureSidecar({ captureEnabled = true, legacyFixture = false, s5Qa = false, legacyMocks = false,
  groupCrmFixture = false, nativeParent = false, customerQa = false } = {}) {
  const listener = createServer();
  await new Promise((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', resolve);
  });
  const port = listener.address().port;
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  const origin = `http://127.0.0.1:${port}`;
  const sandbox = mkdtempSync(join(tmpdir(), 'zhike-ws-capture-'));
  const dataDir = customerQa ? join(sandbox, 'Zhike6-V9QA') : sandbox;
  if (customerQa) {
    mkdirSync(dataDir);
    writeFileSync(join(dataDir, '.v9-customer-qa'), 'zhike-v9-customer-qa-v1');
  }
  const token = randomBytes(24).toString('hex');
  const captureToken = captureEnabled ? randomBytes(32).toString('hex') : '';
  let child, closed;

  async function request(route, { method = 'GET', body, native = false, headers } = {}) {
    const response = await fetch(origin + route, {
      method, signal: AbortSignal.timeout(5000), body: body === undefined ? undefined : JSON.stringify(body),
      headers: { 'content-type': 'application/json', 'x-zhike-api-token': token,
        ...(native && captureToken ? { 'x-zhike-capture-token': captureToken } : {}), ...headers },
    });
    return { status: response.status, body: await response.json() };
  }

  async function start() {
    child = spawn(process.env.ZHIKE_TEST_NODE || process.execPath, ['server.mjs'], {
      cwd: join(__dirname, '../../resources/app'), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
      env: { ...process.env, ZHIKE_DATA_DIR: dataDir, ZHIKE_PORT: String(port), ZHIKE_PARENT_PID: s5Qa || customerQa || nativeParent ? String(process.pid) : '',
        ZHIKE_API_TOKEN: token, ZHIKE_SHUTDOWN_TOKEN: token, ZHIKE_WS_CAPTURE_TOKEN: captureToken,
        ZHIKE_S5_QA: s5Qa || customerQa ? '1' : '', ZHIKE_V9_CUSTOMER_QA: customerQa ? '1' : '',
        ...(customerQa && { LOCALAPPDATA: sandbox }),
        ZHIKE_WS_LEGACY_FIXTURE: legacyFixture ? '1' : '', ZHIKE_WS_GROUP_CRM_FIXTURE: groupCrmFixture ? '1' : '',
        ZHIKE_GROUP_MANAGER_MODE: legacyMocks ? 'isolated' : '',
        ZHIKE_STAGE3_MOCK: legacyMocks ? '1' : '', ZHIKE_AI_PIPELINE_MODE: legacyMocks ? 'isolated' : '',
        ZHIKE_STAGE4_MOCK: legacyMocks ? '1' : '', ZHIKE_FENCING_MODE: legacyMocks ? 'isolated' : '' },
    });
    closed = new Promise(resolve => child.once('close', resolve));
    const observation = observeSidecarStartup(child, { secrets: [token, captureToken] });
    await requestWithStartupDiagnostics(async () => {
      const health = await request('/api/health');
      if (health.status !== 200) throw new Error('Sidecar fixture has not opened SQLite');
    }, observation);
  }

  async function stop() {
    if (!child) return;
    if (child.exitCode === null && child.signalCode === null) {
      await request('/api/shutdown', { method: 'POST', headers: { 'x-zhike-shutdown-token': token } }).catch(() => {});
      let timer;
      try {
        await Promise.race([closed, new Promise(resolve => { timer = setTimeout(resolve, 2000); })]);
      } finally { clearTimeout(timer); }
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }
    await closed;
    child = undefined;
  }

  async function close() {
    await stop();
    rmSync(sandbox, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }

  try { await start(); } catch (error) { await close(); throw error; }
  return { origin, token, captureToken, databasePath: join(dataDir, 'workspace.sqlite'), request, close,
    async restart() { await stop(); await start(); } };
}

module.exports = { createWsCaptureSidecar };
