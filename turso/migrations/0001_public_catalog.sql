CREATE TABLE IF NOT EXISTS publications (
  id TEXT PRIMARY KEY,
  source TEXT NOT NULL,
  external_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  category TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  level TEXT NOT NULL DEFAULT '',
  area TEXT NOT NULL DEFAULT '',
  junta TEXT NOT NULL DEFAULT '',
  location TEXT NOT NULL DEFAULT '',
  shift TEXT NOT NULL DEFAULT '',
  character TEXT NOT NULL DEFAULT '',
  circuit TEXT NOT NULL DEFAULT 'UNKNOWN',
  source_circuit_raw TEXT NOT NULL DEFAULT '',
  circuit_inference_source TEXT NOT NULL DEFAULT 'unknown',
  starts_at TEXT,
  ends_at TEXT,
  status TEXT NOT NULL DEFAULT 'vigente',
  official_url TEXT NOT NULL,
  metadata TEXT NOT NULL DEFAULT '{}',
  content_hash TEXT NOT NULL,
  source_updated_at TEXT,
  first_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at TEXT NOT NULL DEFAULT '',
  last_changed_at TEXT NOT NULL DEFAULT '',
  source_published_at TEXT,
  registration_open_at TEXT,
  registration_close_at TEXT,
  expires_at TEXT,
  source_status TEXT NOT NULL DEFAULT 'UNKNOWN',
  normalized_status TEXT NOT NULL DEFAULT 'UNKNOWN',
  removed_at TEXT,
  circuit_confidence INTEGER NOT NULL DEFAULT 0,
  projection_hash TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_publications_kind_ends ON publications(kind, ends_at);
CREATE INDEX IF NOT EXISTS idx_publications_kind_id ON publications(kind, id);
CREATE INDEX IF NOT EXISTS idx_publications_kind_updated_id ON publications(kind, updated_at DESC, id DESC);

CREATE TABLE IF NOT EXISTS sync_state (
  source TEXT PRIMARY KEY,
  synced_at TEXT NOT NULL,
  last_attempt_at TEXT,
  last_successful_sync_at TEXT,
  sync_status TEXT NOT NULL DEFAULT 'UNKNOWN'
);

CREATE TABLE IF NOT EXISTS turso_catalog_sync_lock (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  owner TEXT NOT NULL DEFAULT '',
  lease_until INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO turso_catalog_sync_lock (id, owner, lease_until) VALUES (1, '', 0);

CREATE TABLE IF NOT EXISTS turso_catalog_sync_budget (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  utc_day TEXT NOT NULL,
  d1_rows_read INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO turso_catalog_sync_budget (id, utc_day, d1_rows_read)
VALUES (1, '1970-01-01', 0);
