-- Add the exact opened-header proof while preserving verified group evidence and aliases.
CREATE TABLE ws_group_index_next (
  account_id TEXT NOT NULL,
  group_jid TEXT NOT NULL,
  verified_name TEXT NOT NULL DEFAULT '',
  operator_alias TEXT NOT NULL DEFAULT '',
  aliases_json TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(aliases_json) AND json_type(aliases_json)='array' AND json_array_length(aliases_json) <= 16),
  first_verified_at TEXT NOT NULL,
  last_verified_at TEXT NOT NULL CHECK(last_verified_at >= first_verified_at),
  scan_ordinal INTEGER NOT NULL CHECK(scan_ordinal > 0),
  name_scan_ordinal INTEGER NOT NULL CHECK(name_scan_ordinal BETWEEN 0 AND scan_ordinal),
  evidence_source TEXT NOT NULL CHECK(evidence_source IN ('native-catalog','web-dom-controls','web-dom-group-search','web-dom-visible-list','web-dom-opened-group','web-dom-incremental-list')),
  identity_evidence TEXT NOT NULL CHECK(identity_evidence IN ('','owned-row-jid','owned-row-envelope','scoped-preview-envelope','opened-pane-jid','selected-row-pane','opened-pane-message-quorum','opened-pane-message-quorum-titled','opened-pane-owned-header')),
  adapter_version INTEGER NOT NULL CHECK(adapter_version IN (0,1)),
  coverage TEXT NOT NULL,
  completeness TEXT NOT NULL CHECK(completeness IN ('partial','bounded-scan-complete')),
  anomaly TEXT NOT NULL CHECK(anomaly IN ('','title-conflict','list-limit','scan-interrupted')),
  PRIMARY KEY(account_id, group_jid),
  FOREIGN KEY(account_id, group_jid) REFERENCES ws_group_catalog(account_id, group_jid) ON DELETE CASCADE
) STRICT;

INSERT INTO ws_group_index_next (
  account_id, group_jid, verified_name, operator_alias, aliases_json, first_verified_at,
  last_verified_at, scan_ordinal, name_scan_ordinal, evidence_source, identity_evidence,
  adapter_version, coverage, completeness, anomaly
) SELECT
  account_id, group_jid, verified_name, operator_alias, aliases_json, first_verified_at,
  last_verified_at, scan_ordinal, name_scan_ordinal, evidence_source, identity_evidence,
  adapter_version, coverage, completeness, anomaly
FROM ws_group_index;

DROP TABLE ws_group_index;
ALTER TABLE ws_group_index_next RENAME TO ws_group_index;

CREATE INDEX idx_ws_group_index_account_scan ON ws_group_index(account_id, scan_ordinal DESC);
