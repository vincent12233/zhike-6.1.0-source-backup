-- WS capture authority and receipts are local execution state.
ALTER TABLE ws_group_monitor_targets ADD COLUMN target_grant_epoch INTEGER NOT NULL DEFAULT 1;

CREATE TABLE ws_capture_epoch (
  id INTEGER PRIMARY KEY CHECK(id=1), epoch INTEGER NOT NULL CHECK(epoch>=0)
) STRICT;
INSERT INTO ws_capture_epoch(id,epoch) VALUES(1,0);

CREATE TABLE ws_capture_authorities (
  id INTEGER PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES ws_accounts(id) ON DELETE CASCADE,
  module_purpose TEXT NOT NULL CHECK(module_purpose IN ('ordinary','group-monitor')),
  kind TEXT NOT NULL CHECK(kind IN ('direct-visible','direct-catalog','group-catalog','group-members')),
  conversation_key TEXT NOT NULL,
  session_id TEXT NOT NULL,
  profile_id TEXT NOT NULL DEFAULT '',
  target_id TEXT NOT NULL DEFAULT '',
  target_grant_epoch INTEGER NOT NULL DEFAULT 0,
  epoch INTEGER NOT NULL UNIQUE,
  active INTEGER NOT NULL CHECK(active IN (0,1)),
  latest_ordinal INTEGER,
  completed_ordinal INTEGER,
  UNIQUE(account_id,module_purpose,kind,conversation_key)
) STRICT;

CREATE TABLE ws_capture_retired_sessions (
  authority_id INTEGER NOT NULL REFERENCES ws_capture_authorities(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL,
  PRIMARY KEY(authority_id,session_id)
) STRICT;

CREATE TABLE ws_capture_scans (
  ordinal INTEGER PRIMARY KEY AUTOINCREMENT,
  authority_id INTEGER NOT NULL REFERENCES ws_capture_authorities(id) ON DELETE CASCADE,
  epoch INTEGER NOT NULL,
  scan_id TEXT NOT NULL,
  runtime_id TEXT NOT NULL,
  chunk_count INTEGER,
  watermark INTEGER NOT NULL DEFAULT -1,
  complete INTEGER NOT NULL DEFAULT 0 CHECK(complete IN (0,1)),
  UNIQUE(authority_id,epoch,scan_id)
) STRICT;

CREATE TABLE ws_capture_receipts (
  scan_ordinal INTEGER NOT NULL REFERENCES ws_capture_scans(ordinal) ON DELETE CASCADE,
  authority_id INTEGER NOT NULL REFERENCES ws_capture_authorities(id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL,
  packet_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  final INTEGER NOT NULL CHECK(final IN (0,1)),
  receipt_json TEXT NOT NULL CHECK(json_valid(receipt_json)),
  PRIMARY KEY(scan_ordinal,chunk_index),
  UNIQUE(authority_id,packet_id)
) STRICT;

CREATE TRIGGER ws_capture_account_invalidate AFTER UPDATE OF enabled,purpose ON ws_accounts
WHEN (OLD.enabled=1 AND NEW.enabled=0) OR OLD.purpose<>NEW.purpose
BEGIN
  UPDATE ws_capture_authorities SET active=0 WHERE account_id=OLD.id AND active=1;
  UPDATE ws_group_monitor_targets SET target_grant_epoch=target_grant_epoch+1 WHERE account_id=OLD.id;
END;

CREATE TRIGGER ws_capture_profile_invalidate AFTER UPDATE OF enabled ON ws_group_monitor_profiles
WHEN OLD.enabled=1 AND NEW.enabled=0
BEGIN
  UPDATE ws_capture_authorities SET active=0 WHERE profile_id=OLD.id AND active=1;
  UPDATE ws_group_monitor_targets SET target_grant_epoch=target_grant_epoch+1 WHERE profile_id=OLD.id;
END;

CREATE TRIGGER ws_capture_target_invalidate AFTER UPDATE OF enabled ON ws_group_monitor_targets
WHEN OLD.enabled=1 AND NEW.enabled=0
BEGIN
  UPDATE ws_capture_authorities SET active=0 WHERE target_id=OLD.id AND active=1;
  UPDATE ws_group_monitor_targets SET target_grant_epoch=target_grant_epoch+1 WHERE id=OLD.id;
END;
