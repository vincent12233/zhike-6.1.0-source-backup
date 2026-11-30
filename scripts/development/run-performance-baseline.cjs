'use strict';

const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { mkdtempSync, readFileSync, rmSync } = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { setTimeout: wait } = require('node:timers/promises');

const repo = path.resolve(__dirname, '../..');
const durationSeconds = Number(process.argv[2] || 30);
assert.ok(Number.isInteger(durationSeconds) && durationSeconds >= 1 && durationSeconds <= 86_400,
  'Provide the observation duration in seconds (1–86400).');

const rounded = value => Number(value.toFixed(2));
function summarize(samples) {
  const sorted = [...samples].sort((a, b) => a - b);
  const percentile = fraction => rounded(sorted[Math.ceil(fraction * sorted.length) - 1]);
  return { samples: sorted.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95), maxMs: rounded(sorted.at(-1)) };
}

async function startSidecar(dataDir) {
  const listener = net.createServer();
  listener.listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  const origin = 'http://127.0.0.1:' + port;
  const token = require('node:crypto').randomBytes(32).toString('hex');
  const headers = { origin, 'x-zhike-api-token': token };
  const started = performance.now();
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: path.join(repo, 'resources/app'),
    windowsHide: true,
    stdio: 'ignore',
    env: {
      ...process.env, ZHIKE_PORT: String(port), ZHIKE_DATA_DIR: dataDir, ZHIKE_API_TOKEN: token,
      ZHIKE_PARENT_PID: String(process.pid), ZHIKE_OPEN_BROWSER: '0', ZHIKE_FENCING_MODE: '',
      ZHIKE_GROUP_MANAGER_MODE: '', ZHIKE_AI_PIPELINE_MODE: '', ZHIKE_STAGE3_MOCK: '', ZHIKE_STAGE4_MOCK: '',
    },
  });
  const exited = once(child, 'exit');
  const request = async (route, options = {}) => {
    const response = await fetch(origin + route, { ...options, headers: { ...headers, ...options.headers }, signal: AbortSignal.timeout(5000) });
    assert.ok(response.ok, route + ' returned HTTP ' + response.status);
    return response.json();
  };
  const stop = async signal => {
    if (child.exitCode === null && child.signalCode === null) child.kill(signal);
    await exited;
  };
  try {
    while (performance.now() - started < 30_000) {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error('The isolated sidecar exited before health.');
      const health = await request('/api/health').catch(() => null);
      if (health?.ok && health.databaseStatus === 'queryable') {
        return { child, request, stop, startupMs: rounded(performance.now() - started), schemaVersion: health.schemaVersion };
      }
      await wait(20);
    }
    throw new Error('The isolated sidecar did not become healthy in 30 seconds.');
  } catch (error) {
    await stop('SIGKILL').catch(() => {});
    throw error;
  }
}

function readProcessCounters(pid) {
  if (process.platform !== 'linux') return null;
  const status = readFileSync('/proc/' + pid + '/status', 'utf8');
  const stat = readFileSync('/proc/' + pid + '/stat', 'utf8');
  const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
  const rssKib = Number(/^VmRSS:\s+(\d+) kB$/m.exec(status)?.[1]);
  const highWaterKib = Number(/^VmHWM:\s+(\d+) kB$/m.exec(status)?.[1]);
  const cpuTicks = Number(fields[11]) + Number(fields[12]);
  assert.ok([rssKib, highWaterKib, cpuTicks].every(Number.isFinite));
  return { rssKib, highWaterKib, cpuTicks };
}

async function measureSidecar() {
  const dataDir = mkdtempSync(path.join(os.tmpdir(), 'zhike-performance-'));
  let sidecar;
  try {
    sidecar = await startSidecar(dataDir);
    const { request } = sidecar;
    const coldStartupMs = sidecar.startupMs;
    const schemaVersion = sidecar.schemaVersion;
    const accountCount = 4;
    for (let i = 0; i < accountCount; i += 1) {
      await request('/api/ws/accounts', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'perf-account-' + i, displayName: 'Synthetic ' + i, purpose: 'ordinary' }),
      });
    }
    const customerCount = 10_000;
    const customers = Array.from({ length: customerCount }, (_, i) => ({
      id: 'perf-' + i, name: 'Synthetic ' + i, phone: String(9000000000 + i),
      deleted: false, source: '合成测量',
    }));
    const payload = JSON.stringify({ schemaVersion: 4, customers, settings: { operatingTasks: [] } });
    const initialVersion = await request('/api/state/version');
    const bulkStart = performance.now();
    await request('/api/state', {
      method: 'PUT', headers: { 'content-type': 'application/json', 'x-state-version': initialVersion.version }, body: payload,
    });
    const bulkWriteMs = performance.now() - bulkStart;
    const before = readProcessCounters(sidecar.child.pid);
    const addresses = ['/api/health', '/api/state/version', '/api/ws/ai-jobs?limit=50&accountId=perf-account-0'];
    const measurements = new Map(addresses.map(route => [route, []]));
    const observationStart = performance.now();
    while (performance.now() - observationStart < durationSeconds * 1000) {
      for (const route of addresses) {
        const start = performance.now();
        await request(route);
        measurements.get(route).push(performance.now() - start);
      }
      await wait(100);
    }
    const observationSeconds = rounded((performance.now() - observationStart) / 1000);
    const after = readProcessCounters(sidecar.child.pid);
    const clockTicks = process.platform === 'linux' ? Number(execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).trim()) : null;
    const resources = before && after && clockTicks > 0 ? {
      rssAtObservationStartKib: before.rssKib,
      rssAtObservationEndKib: after.rssKib,
      processLifetimePeakRssKib: after.highWaterKib,
      cpuTimeDuringObservationMs: rounded(1000 * (after.cpuTicks - before.cpuTicks) / clockTicks),
    } : { status: 'NotSupported', reason: 'Linux /proc counters unavailable.' };

    const crash = performance.now();
    await sidecar.stop('SIGKILL');
    sidecar = await startSidecar(dataDir);
    const crashRecoveryMs = rounded(performance.now() - crash);
    const reloaded = await sidecar.request('/api/state');
    assert.equal(reloaded.customers.length, customerCount);
    assert.equal(reloaded.customers.at(-1).id, 'perf-' + (customerCount - 1));

    return {
      schemaVersion, coldStartupMs, crashRecoveryMs, accountCount, customerCount, observationSeconds,
      bulkWriteMs: rounded(bulkWriteMs), bulkRowsPerSecond: rounded(1000 * customerCount / bulkWriteMs),
      resources, readLatency: Object.fromEntries([...measurements].map(([route, samples]) => [route, summarize(samples)])),
      dataRestoredAfterCrash: true,
    };
  } finally {
    if (sidecar) await sidecar.stop('SIGTERM').catch(() => {});
    rmSync(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
}

function runFixture(relativePath) {
  return execFileSync(process.execPath, [relativePath], { cwd: repo, encoding: 'utf8', timeout: 120_000 }).trim();
}

async function main() {
  const sqlite = JSON.parse(runFixture('scripts/stage5/performance.test.cjs'));
  const uiLogic = [
    'tests/performance-scale.test.cjs',
    'tests/customer-list-performance-contract.test.cjs',
    'tests/analytics-performance-contract.test.cjs',
  ].map(path => ({ path, output: runFixture(path) }));
  const sidecar = await measureSidecar();
  console.log(JSON.stringify({
    status: 'Passed',
    measuredAt: new Date().toISOString(),
    runtime: { platform: process.platform, architecture: process.arch, node: process.version, logicalCpuAvailable: os.availableParallelism() },
    workload: 'offline synthetic data',
    sqlite, sidecar, uiLogic,
    unmeasured: {
      winUiColdStartupAndInputLatency: 'NotTested',
      workerCpuAndMemory: 'NotTested',
      webView2MemoryAndMultiAccountNativeResources: 'NotTested',
      prolongedNativeSoak: 'NotTested',
    },
  }, null, 2));
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
