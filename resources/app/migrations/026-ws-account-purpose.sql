ALTER TABLE ws_accounts ADD COLUMN purpose TEXT NOT NULL DEFAULT 'ordinary'
  CHECK(purpose IN ('ordinary', 'group-monitor'));

CREATE TABLE ws_group_exclusions (
  phone TEXT PRIMARY KEY NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
