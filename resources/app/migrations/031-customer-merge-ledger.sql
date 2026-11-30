-- Explicit customer correction; no historical rows or original identities removed.
CREATE TABLE customer_merge_previews (
  token_hash TEXT PRIMARY KEY,
  operation TEXT NOT NULL CHECK(operation IN ('merge','undo')),
  merge_id TEXT NOT NULL,
  state_version TEXT NOT NULL,
  plan_json TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  committed_at TEXT NOT NULL DEFAULT ''
);
CREATE TABLE customer_merges (
  id TEXT PRIMARY KEY,
  survivor_id TEXT NOT NULL,
  duplicate_id TEXT NOT NULL,
  canonical_phone TEXT NOT NULL,
  reason TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('committed','undone')),
  changes_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  undone_at TEXT NOT NULL DEFAULT ''
);
CREATE INDEX idx_customer_merges_customer ON customer_merges(survivor_id,duplicate_id,created_at);
CREATE UNIQUE INDEX idx_customer_merges_duplicate_active ON customer_merges(duplicate_id) WHERE status='committed';
-- Authorization is never revived by a compensating undo.
CREATE TABLE customer_merge_job_invalidations (
  job_id TEXT PRIMARY KEY,
  merge_id TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE ws_group_exclusion_audit (
  id TEXT PRIMARY KEY,
  phone TEXT NOT NULL,
  action TEXT NOT NULL CHECK(action IN ('add','remove')),
  actor TEXT NOT NULL DEFAULT 'local-user',
  created_at TEXT NOT NULL
);
CREATE INDEX idx_ws_group_exclusion_audit_created ON ws_group_exclusion_audit(created_at,id);
