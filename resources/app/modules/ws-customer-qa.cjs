'use strict';

const { lstatSync, readFileSync, readdirSync, realpathSync } = require('node:fs');
const { dirname, isAbsolute, join, relative, resolve } = require('node:path');

const markerName = '.v9-customer-qa';
const markerValue = 'zhike-v9-customer-qa-v1';

function invalidWorkspace() {
  return new Error('无法验证客户档案验收的独立桌面进程、数据目录或目录标记。');
}

function checkSidecarPath(path) {
  const info = lstatSync(path);
  if (info.isFile() && info.nlink === 1) return;
  if (!info.isDirectory() || info.isSymbolicLink()) throw invalidWorkspace();
  for (const child of readdirSync(path)) checkSidecarPath(join(path, child));
}

// The host owns its exclusive instance lock and validates the WebView profile
// tree. Validate the files that Node/SQLite can open before taking any lock,
// including journal sidecars, the migration backup tree and export staging.
function customerQaWorkspaceEnabled(env, parentPid) {
  if (!env.ZHIKE_V9_CUSTOMER_QA) return false;
  if (env.ZHIKE_V9_CUSTOMER_QA !== '1' || env.ZHIKE_S5_QA !== '1' ||
      !Number.isSafeInteger(parentPid) || parentPid < 1 || Number(env.ZHIKE_PARENT_PID) !== parentPid ||
      !env.ZHIKE_API_TOKEN || env.ZHIKE_API_TOKEN.length < 32 || !env.ZHIKE_WS_CAPTURE_TOKEN ||
      env.ZHIKE_WS_CAPTURE_TOKEN.length < 32 || env.ZHIKE_WS_CAPTURE_TOKEN === env.ZHIKE_API_TOKEN) throw invalidWorkspace();
  const local = env.LOCALAPPDATA;
  const data = env.ZHIKE_DATA_DIR;
  if (!local || !data || !isAbsolute(local) || !isAbsolute(data) || /^[/\\]{2}/.test(local) || /^[/\\]{2}/.test(data) ||
      [local, data].some(path => path.split(/[/\\]/).includes('..'))) throw invalidWorkspace();
  const expected = join(local, 'Zhike6-V9QA');
  if (relative(expected, data) || relative(realpathSync.native(expected), realpathSync.native(data))) throw invalidWorkspace();
  for (let path = resolve(data); ; path = dirname(path)) {
    const info = lstatSync(path);
    if (!info.isDirectory() || info.isSymbolicLink()) throw invalidWorkspace();
    if (path === dirname(path)) break;
  }
  const marker = join(data, markerName);
  const markerInfo = lstatSync(marker);
  if (!markerInfo.isFile() || markerInfo.nlink !== 1 || markerInfo.size !== Buffer.byteLength(markerValue) ||
      readFileSync(marker, 'utf8') !== markerValue) throw invalidWorkspace();
  for (const name of readdirSync(data)) {
    if (/^(workspace\.sqlite($|-)|\.workbench\.lock($|\.)|\.migration\.lock($|\.)|\.backups$|ws-media$|exports$)|\.json\.part$/i.test(name)) {
      checkSidecarPath(join(data, name));
    }
  }
  return true;
}

function pilotGroupCatalogVerified(db, scope, runtimeId) {
  return Boolean(db.prepare(`SELECT 1 FROM ws_group_index i
    JOIN ws_capture_scans s ON s.ordinal=i.scan_ordinal AND s.complete=1 AND s.watermark=s.chunk_count-1
    JOIN ws_capture_authorities a ON a.id=s.authority_id AND a.epoch=s.epoch AND a.active=1
    WHERE i.account_id=? AND i.group_jid=? AND i.adapter_version=1 AND i.identity_evidence<>''
      AND a.account_id=i.account_id AND a.module_purpose='group-monitor' AND a.kind='group-catalog'
      AND a.session_id=? AND s.runtime_id=?`).get(scope.accountId, scope.conversationKey, scope.sessionId, runtimeId));
}

module.exports = { customerQaWorkspaceEnabled, pilotGroupCatalogVerified };
