CREATE TABLE ws_ordinary_peer_aliases (
  account_id TEXT NOT NULL REFERENCES ws_accounts(id) ON DELETE CASCADE,
  lid TEXT NOT NULL,
  pn TEXT NOT NULL,
  PRIMARY KEY(account_id,lid,pn)
);
