-- Private operational state carried by the D1 export. Public publication rows
-- stay in the public database; event IDs/cursors are retained here without a
-- cross-database foreign key.
CREATE TABLE IF NOT EXISTS board_crawl_state (
  root_id TEXT PRIMARY KEY, queue_json TEXT NOT NULL, visited_json TEXT NOT NULL,
  working_json TEXT NOT NULL, snapshot_json TEXT NOT NULL, completed_at TEXT,
  last_attempt_at TEXT NOT NULL, error TEXT
);

CREATE TABLE IF NOT EXISTS external_publication_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, publication_id TEXT NOT NULL,
  content_hash TEXT NOT NULL, change TEXT NOT NULL CHECK(change IN ('created','updated')),
  profile_cursor TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','done','superseded')),
  lease_owner TEXT, lease_until TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_external_publication_events_pending
  ON external_publication_events(status,lease_until,id);

CREATE TABLE IF NOT EXISTS external_event_sources (
  source TEXT PRIMARY KEY CHECK(source IN ('Capacitación Docente','SIME','Padrones y Comunicados','CeNET / INET','INFoD / AulaS-TIC')),
  enabled_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS external_notice_cycle (
  id INTEGER PRIMARY KEY CHECK(id=1), cycle_at TEXT NOT NULL DEFAULT '',
  profile_cursor TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'done' CHECK(status IN ('pending','done')),
  lease_owner TEXT, lease_until TEXT, completed_at TEXT
);
INSERT OR IGNORE INTO external_notice_cycle(id) VALUES (1);
