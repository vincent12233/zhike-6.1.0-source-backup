'use strict';

const inputLimit = 16 * 1024;
const versionPattern = /^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$/;

async function main() {
  if (process.argv.length !== 2) throw new Error('unexpected argument');
  const chunks = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    if (size > inputLimit) throw new Error('input too large');
    chunks.push(chunk);
  }
  const health = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  if (health?.ok !== true || typeof health.appVersion !== 'string' || !versionPattern.test(health.appVersion)
    || !Number.isInteger(health.schemaVersion) || health.schemaVersion < 0 || health.schemaVersion > 999) {
    throw new Error('invalid health response');
  }
  const schemaRead = health.databaseStatus === 'queryable' && health.databaseCheck === 'schema-read';
  const summary = {
    format: 'zhike.sidecar-health.v1',
    module: 'sidecar',
    appVersion: health.appVersion,
    schemaVersion: health.schemaVersion,
    sidecarStatus: health.sidecarStatus === 'running' ? 'running' : 'unknown',
    databaseStatus: schemaRead ? 'queryable' : 'unknown',
    databaseCheck: schemaRead ? 'schema-read' : 'unknown',
    workerStatus: 'unknown',
  };
  process.stdout.write(JSON.stringify(summary, null, 2) + '\n');
}

main().catch(() => {
  process.stderr.write('Expected one local /api/health JSON response (up to 16 KiB) on stdin. No report written.\n');
  process.exitCode = 1;
});
