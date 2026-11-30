// QA cache schema. The caller supplies an already-open account-scoped database.
// Both cursors share one read-only transaction so their snapshots are consistent.
export function readCachedPrivateTexts(db, accountId) {
  if (typeof accountId !== 'string' || !accountId.trim()) throw new TypeError('Missing account');
  const texts = [];
  const tx = db.transaction(['chats', 'messages'], 'readonly');
  const done = new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve(texts);
    tx.onabort = () => reject(tx.error ?? new Error('Cache read aborted'));
  });
  const chats = tx.objectStore('chats').index('accountId');
  const messages = tx.objectStore('messages').index('accountPeer');
  const scan = chats.openCursor(IDBKeyRange.only(accountId));
  scan.onsuccess = () => {
    const cursor = scan.result;
    if (!cursor) return;
    const chat = cursor.value;
    if (chat.accountId === accountId && chat.kind === 'direct' && chat.unreadCount === 0
        && chat.markedUnread === false && chat.readStateKnown === true
        && /^\d+@(s\.whatsapp\.net|lid)$/.test(chat.peer)) {
      const rows = messages.openCursor(IDBKeyRange.only([accountId, chat.peer]));
      rows.onsuccess = () => {
        const row = rows.result;
        if (!row) return;
        const m = row.value;
        if (m.accountId === accountId && m.peer === chat.peer && m.id && typeof m.text === 'string') {
          texts.push({ accountId, peer: chat.peer, id: m.id, text: m.text });
        }
        row.continue();
      };
    }
    cursor.continue();
  };
  return done;
}
