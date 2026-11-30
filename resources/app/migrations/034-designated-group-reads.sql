CREATE TABLE ws_designated_group_messages (
  account_id TEXT NOT NULL REFERENCES ws_accounts(id) ON DELETE CASCADE,
  group_jid TEXT NOT NULL,
  message_id TEXT NOT NULL,
  sent_at TEXT NOT NULL,
  grant_key TEXT NOT NULL,
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  PRIMARY KEY(account_id,group_jid,message_id)
);
CREATE TABLE ws_designated_group_reads (
  account_id TEXT NOT NULL,
  group_jid TEXT NOT NULL,
  message_id TEXT NOT NULL,
  member_jid TEXT NOT NULL,
  customer_id TEXT NOT NULL DEFAULT '',
  read_at TEXT NOT NULL,
  PRIMARY KEY(account_id,group_jid,message_id,member_jid),
  FOREIGN KEY(account_id,group_jid,message_id) REFERENCES ws_designated_group_messages(account_id,group_jid,message_id) ON DELETE CASCADE
);
CREATE INDEX idx_designated_reads_customer ON ws_designated_group_reads(customer_id,read_at);
