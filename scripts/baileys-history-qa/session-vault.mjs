import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { BufferJSON, initAuthCreds, proto } from 'baileys';

function dpapi(operation, bytes) {
  const command = `$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Security; ` +
    `$b=[Convert]::FromBase64String([Console]::In.ReadToEnd()); ` +
    `$r=[Security.Cryptography.ProtectedData]::${operation}($b,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser); ` +
    `[Console]::Write([Convert]::ToBase64String($r))`;
  const shell = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const result = spawnSync(shell, ['-NoProfile', '-NonInteractive', '-Command', command], {
    input: bytes.toString('base64'), encoding: 'utf8', windowsHide: true, timeout: 10000,
  });
  if (result.status !== 0 || !result.stdout?.trim()) throw new Error('Windows account could not unlock the isolated session vault');
  return Buffer.from(result.stdout.trim(), 'base64');
}

function writeAtomically(path, data) {
  const temporary = path + '.tmp';
  const handle = openSync(temporary, 'wx');
  try {
    writeFileSync(handle, data);
    fsyncSync(handle);
  } finally {
    closeSync(handle);
  }
  try {
    renameSync(temporary, path);
  } catch (error) {
    unlinkSync(temporary);
    throw error;
  }
}

export function openSessionVault(path, { freshPairing = false } = {}) {
  if (process.platform !== 'win32') throw new Error('This isolated session vault requires Windows');
  const aad = Buffer.from('zhike-baileys-qa-v1');
  let key;
  let wrapped;
  let snapshot;
  if (!freshPairing && existsSync(path)) {
    const file = JSON.parse(readFileSync(path, 'utf8'));
    if (file.version !== 1) throw new Error('Unsupported isolated session vault version');
    wrapped = Buffer.from(file.key, 'base64');
    key = dpapi('Unprotect', wrapped);
    const cipher = createDecipheriv('aes-256-gcm', key, Buffer.from(file.iv, 'base64'));
    cipher.setAAD(aad);
    cipher.setAuthTag(Buffer.from(file.tag, 'base64'));
    snapshot = JSON.parse(Buffer.concat([cipher.update(Buffer.from(file.data, 'base64')), cipher.final()]).toString(), BufferJSON.reviver);
    if (!snapshot.creds || !Array.isArray(snapshot.keys)) throw new Error('Invalid isolated session vault');
  } else {
    key = randomBytes(32);
    wrapped = dpapi('Protect', key);
    snapshot = { creds: initAuthCreds(), keys: [] };
  }
  const creds = snapshot.creds;
  const keys = new Map(snapshot.keys);
  let deferred = freshPairing;
  function save() {
    if (deferred) return;
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(aad);
    const raw = JSON.stringify({ creds, keys: [...keys], historyAnchor: snapshot.historyAnchor }, BufferJSON.replacer);
    const data = Buffer.concat([cipher.update(raw, 'utf8'), cipher.final()]);
    writeAtomically(path, JSON.stringify({
      version: 1, key: wrapped.toString('base64'), iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64'),
    }));
  }
  return {
    restored: Boolean(creds.me?.id),
    confirmPairing() { if (deferred) { deferred = false; save(); } },
    get historyAnchor() { return snapshot.historyAnchor; },
    storeHistoryAnchor(anchor) {
      snapshot.historyAnchor = anchor;
      save();
    },
    auth: {
      creds,
      keys: {
        async get(type, ids) {
          return Object.fromEntries(ids.filter(id => keys.has(type + ':' + id)).map(id => {
            const value = keys.get(type + ':' + id);
            return [id, type === 'app-state-sync-key' ? proto.Message.AppStateSyncKeyData.fromObject(value) : value];
          }));
        },
        async set(data) {
          for (const [type, entries] of Object.entries(data)) {
            for (const [id, value] of Object.entries(entries)) {
              if (value == null) keys.delete(type + ':' + id);
              else keys.set(type + ':' + id, value);
            }
          }
          save();
        },
      },
    },
    updateCreds(update) {
      Object.assign(creds, update);
      save();
    },
  };
}
