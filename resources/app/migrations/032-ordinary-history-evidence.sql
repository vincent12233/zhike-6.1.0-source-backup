CREATE TABLE ws_ordinary_history_boundaries (
  account_id TEXT NOT NULL REFERENCES ws_accounts(id) ON DELETE CASCADE,
  peer TEXT NOT NULL,
  phone_peer TEXT NOT NULL DEFAULT '',
  anchor_key TEXT NOT NULL DEFAULT '',
  anchor_at TEXT NOT NULL DEFAULT '',
  history_sync_completed INTEGER NOT NULL CHECK(history_sync_completed=1),
  history_eof_receipt_id TEXT NOT NULL UNIQUE,
  protocol_end_type INTEGER NOT NULL CHECK(protocol_end_type=1),
  received_at TEXT NOT NULL,
  PRIMARY KEY(account_id,peer)
);

ALTER TABLE ai_customer_field_evidence ADD COLUMN source_msg_id TEXT NOT NULL DEFAULT '';
ALTER TABLE ai_customer_field_evidence ADD COLUMN evidence_tag TEXT NOT NULL DEFAULT '';
