'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const repo = path.resolve(__dirname, '..', '..');
const source = fs.readFileSync(path.join(repo, 'desktop', 'src', 'Zhike.Desktop', 'Services', 'ApiClient.cs'), 'utf8');

assert.doesNotMatch(source, /api\/v2\//, 'native fallback must not depend on the retired remote API');
for (const route of ['api/health', 'api/state', 'api/ws/accounts', 'api/ws/ingest/batch']) assert.match(source, new RegExp(route.replace('/', '\\/')));
assert.match(source, /GetCustomersAsync[\s\S]*GetStateDocumentAsync/);
assert.match(source, /GetBusinessRecordsAsync[\s\S]*AddTicketRows/);
// Import writes use the workbench's reviewed, snapshot-backed import flow.
// The native client forwards that flow through the authenticated local bridge.
const adapter = fs.readFileSync(path.join(repo, 'desktop/src/Zhike.Desktop/Services/LegacyApiAdapter.cs'), 'utf8');
assert.match(adapter, /_api\.SendJsonAsync\(path, method/);
assert.doesNotMatch(source, /PreviewImportAsync|CommitImportAsync|_localImportBatches/,
  'native client must not maintain a second, uncalled CRM import implementation');

console.log('desktop ApiClient local-only contract passed');
