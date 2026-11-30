'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { renderWsWorkbenchFixture } = require('../../tests/helpers/ws-workbench-render-fixture.cjs');

const root = path.resolve(__dirname, '..', '..');
const source = fs.readFileSync(path.join(root, 'resources', 'app', 'modules', 'ws-workbench.js'), 'utf8');
const css = fs.readFileSync(path.join(root, 'resources', 'app', 'modules', 'ws-workbench.css'), 'utf8');
const ordinaryViews = ['overview', 'accounts', 'chat', 'collection', 'contacts', 'ai', 'crm', 'tasks', 'logs', 'settings'];
const monitorViews = ['accounts', 'group-monitor', 'group-reading', 'groups', 'members', 'logs', 'settings'];

for (const view of new Set([...ordinaryViews, ...monitorViews])) assert.match(source, new RegExp(`['\"]${view}['\"]`), `missing WS workspace view: ${view}`);
assert.match(source, /wsWorkspaceView/, 'WS workspace view state must be explicit');
assert.match(source, /renderWsWorkspaceNav/, 'WS workspace navigation must be rendered by a dedicated function');
assert.match(source, /data-ws-workspace-view/, 'navigation items must use a stable data attribute');
assert.match(source, /renderWsWorkspacePage/, 'each workspace page must have a dedicated render boundary');
assert.match(source, /ws-workspace-nav/, 'WS workspace navigation needs its own layout class');
assert.match(source, /ws-workspace-nav\.is-collapsed|ws-workspace-shell/, 'WS workspace navigation must support collapse without rebuilding the WebView');
assert.match(source, /wsBrowserHost/, 'navigation must preserve the existing browser host');
assert.match(source, /自动分析/, 'the AI controls disclose the ordinary account opt-in');
for (const [modulePurpose, view, expected] of [['ordinary', 'overview', ordinaryViews], ['group-monitor', 'group-monitor', monitorViews]]) {
  const html = renderWsWorkbenchFixture({ modulePurpose, view });
  const nav = html.match(/<aside class="ws-workspace-nav[^>]*>[\s\S]*?<\/aside>/)?.[0];
  assert.ok(nav, `${modulePurpose} must render its own navigation`);
  assert.deepEqual(Array.from(nav.matchAll(/data-ws-workspace-view="([^"]+)"/g), match => match[1]), expected,
    `${modulePurpose} must expose only its own pages, once each`);
}
assert.match(css, /ws-workspace-nav/, 'workspace navigation styles are missing');
assert.match(css, /ws-workspace-nav.*collapsed|is-collapsed/, 'workspace navigation collapse styles are missing');
console.log('stage3 WS workspace navigation contract: pass');
