import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { historyRecordKey, normalizeHistoryText } from './history-records.mjs';

export function openHistoryInbox(databasePath = ':memory:') {
  const db = new DatabaseSync(databasePath);
  db.exec(`
    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY, account TEXT NOT NULL, peer TEXT NOT NULL,
      body TEXT NOT NULL, direction TEXT NOT NULL, sent_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS receipts (
      account TEXT NOT NULL, peer TEXT NOT NULL, digest TEXT NOT NULL,
      inserted INTEGER NOT NULL, duplicates INTEGER NOT NULL,
      PRIMARY KEY (account, peer, digest)
    );
  `);
  const permissions = new Map();
  const existing = db.prepare('SELECT body, direction, sent_at FROM messages WHERE id = ?');
  const save = db.prepare('INSERT INTO messages VALUES (?, ?, ?, ?, ?, ?)');
  const history = db.prepare('SELECT id AS messageId, peer AS conversationKey, body, direction, sent_at AS sentAt FROM messages WHERE account = ? AND peer = ? ORDER BY sent_at, id');
  const receipt = db.prepare('SELECT inserted, duplicates FROM receipts WHERE account = ? AND peer = ? AND digest = ?');
  const saveReceipt = db.prepare('INSERT INTO receipts VALUES (?, ?, ?, ?, ?)');

  return {
    authorize(account, peer) {
      if (typeof account !== 'string' || !account.trim() || !/^\d{5,25}@s\.whatsapp\.net$/.test(peer)) {
        throw new Error('A test account and a verified numeric peer are required');
      }
      const token = randomUUID();
      permissions.set(token, { account, peer });
      return token;
    },
    revoke(token) {
      permissions.delete(token);
    },
    read(token) {
      const permission = permissions.get(token);
      if (!permission) throw new Error('History authorization required');
      return history.all(permission.account, permission.peer);
    },
    ingest(token, batch) {
      const permission = permissions.get(token);
      if (!permission) throw new Error('History authorization required');
      if (!Array.isArray(batch) || batch.length > 1000) throw new Error('Invalid history batch');
      const { account, peer } = permission;
      const rows = batch.map(item => normalizeHistoryText(account, item))
        .filter(row => row?.conversationKey === peer);
      if (!rows.length) return { inserted: 0, duplicates: 0, replayed: false };
      const identities = rows.map(row => JSON.stringify([historyRecordKey(row), row.body, row.sentAt])).sort();
      const digest = createHash('sha256').update(JSON.stringify(identities)).digest('hex');
      db.exec('BEGIN IMMEDIATE');
      try {
        const prior = receipt.get(account, peer, digest);
        if (prior) {
          db.exec('COMMIT');
          return { inserted: 0, duplicates: prior.inserted + prior.duplicates, replayed: true };
        }
        let inserted = 0;
        let duplicates = 0;
        for (const row of rows) {
          const id = historyRecordKey(row);
          const saved = existing.get(id);
          if (saved) {
            if (saved.body !== row.body || saved.direction !== row.direction || saved.sent_at !== row.sentAt) {
              throw new Error('Conflicting history message');
            }
            duplicates += 1;
          } else {
            save.run(id, account, peer, row.body, row.direction, row.sentAt);
            inserted += 1;
          }
        }
        saveReceipt.run(account, peer, digest, inserted, duplicates);
        db.exec('COMMIT');
        return { inserted, duplicates, replayed: false };
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    close() {
      permissions.clear();
      db.close();
    },
  };
}
