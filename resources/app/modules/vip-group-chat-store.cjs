'use strict';
const { DatabaseSync } = require('node:sqlite');

const isGroup = jid => typeof jid === 'string' && /^[0-9]+(?:-[0-9]+)?@g\.us$/.test(jid) && jid.length <= 100;

function openVipStore(path) {
  const db = new DatabaseSync(path);
  db.exec(`PRAGMA foreign_keys=ON;
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS accounts(phone TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE IF NOT EXISTS groups(phone TEXT NOT NULL REFERENCES accounts(phone), jid TEXT NOT NULL,
      title TEXT NOT NULL DEFAULT '', selected INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(phone,jid));
    CREATE TABLE IF NOT EXISTS messages(phone TEXT NOT NULL, jid TEXT NOT NULL, id TEXT NOT NULL,
      from_me INTEGER NOT NULL, sender TEXT NOT NULL, sent_at INTEGER NOT NULL, body TEXT NOT NULL,
      PRIMARY KEY(phone,jid,id,from_me), FOREIGN KEY(phone,jid) REFERENCES groups(phone,jid));
    CREATE INDEX IF NOT EXISTS vip_message_time ON messages(phone,jid,sent_at DESC);`);
  const note = db.prepare(`INSERT INTO groups(phone,jid,title) VALUES(?,?,?)
    ON CONFLICT(phone,jid) DO UPDATE SET title=excluded.title WHERE excluded.title<>'' AND title<>excluded.title`);
  const add = db.prepare(`INSERT INTO messages(phone,jid,id,from_me,sender,sent_at,body)
    SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM groups JOIN accounts USING(phone)
      WHERE phone=? AND jid=? AND selected=1 AND enabled=1) ON CONFLICT DO NOTHING`);
  function discover(phone, jid, name) {
    if (isGroup(jid)) note.run(phone,jid,typeof name === 'string' && name.trim() ? name.slice(0,200) : '');
  }
  return {
    discover,
    selectedTitle: (phone,jid) => db.prepare('SELECT title FROM groups WHERE phone=? AND jid=? AND selected=1').get(phone,jid)?.title || '',
    accounts: () => db.prepare('SELECT phone, enabled FROM accounts ORDER BY rowid').all(),
    ensure: phone => db.prepare('INSERT OR IGNORE INTO accounts(phone) VALUES(?)').run(phone),
    enable: (phone,yes) => db.prepare('UPDATE accounts SET enabled=? WHERE phone=?').run(Number(yes),phone),
    selectedGroups: phone => db.prepare('SELECT jid FROM groups WHERE phone=? AND selected=1').all(phone).map(r=>r.jid),
    selectedGroupJids: () => db.prepare('SELECT DISTINCT jid FROM groups WHERE selected=1').all().map(r=>r.jid),
    selected: (phone,jid) => Boolean(db.prepare('SELECT selected FROM groups WHERE phone=? AND jid=?').get(phone,jid)?.selected),
    select(phone,jid,yes) {
      if (!isGroup(jid)) throw new Error('请输入有效的 WhatsApp 群组标识（以 @g.us 结尾）');
      discover(phone,jid,'');
      db.prepare('UPDATE groups SET selected=? WHERE phone=? AND jid=?').run(Number(yes),phone,jid);
    },
    groups: phone => db.prepare(`SELECT g.jid,g.title,g.selected,
      (SELECT count(*) FROM messages m WHERE m.phone=g.phone AND m.jid=g.jid) AS total
      FROM groups g WHERE phone=? ORDER BY selected DESC,title,jid`).all(phone),
    recent: (phone,jid) => db.prepare(`SELECT from_me,sender,sent_at,body FROM messages
      WHERE phone=? AND jid=? ORDER BY sent_at DESC,rowid DESC LIMIT 50`).all(phone,jid),
    receive(phone, chats, messages) {
      let added = 0;
      db.exec('BEGIN IMMEDIATE');
      try {
        for (const chat of chats) discover(phone,chat?.id,chat?.subject || chat?.name || chat?.displayName);
        for (const message of messages) {
          const key=message?.key;
          if (!isGroup(key?.remoteJid) || typeof key.id!=='string' || !key.id || key.id.length>256 || typeof key.fromMe!=='boolean') continue;
          discover(phone,key.remoteJid,'');
          const content=message.message?.ephemeralMessage?.message || message.message;
          const body=content?.conversation ?? content?.extendedTextMessage?.text ?? content?.imageMessage?.caption ?? content?.videoMessage?.caption;
          const time=Number(message.messageTimestamp);
          if (typeof body!=='string' || !body.trim() || !Number.isSafeInteger(time) || time<=0 || time>253402300799) continue;
          added += Number(add.run(phone,key.remoteJid,key.id,Number(key.fromMe),String(key.participant||'').slice(0,160),time,body,phone,key.remoteJid).changes);
        }
        db.exec('COMMIT');
        return added;
      } catch(error) { db.exec('ROLLBACK'); throw error; }
    },
    close: () => db.close(),
  };
}
module.exports={openVipStore,isGroup};
