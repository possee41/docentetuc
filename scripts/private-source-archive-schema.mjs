// Full source records retained privately; public tables remain filtered projections.
export const PRIVATE_SOURCE_ARCHIVE_SCHEMA = `
CREATE TABLE IF NOT EXISTS juntas_document_revisions (
  revision_id INTEGER PRIMARY KEY, publication_id TEXT NOT NULL,
  content_hash TEXT NOT NULL, recorded_at TEXT NOT NULL,
  snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json)),
  UNIQUE(publication_id, content_hash)
);
CREATE TABLE IF NOT EXISTS sync_state (
  source TEXT PRIMARY KEY NOT NULL, synced_at TEXT NOT NULL,
  item_count INTEGER NOT NULL DEFAULT 0, error TEXT,
  last_attempt_at TEXT, last_successful_sync_at TEXT, last_content_change_at TEXT,
  records_created INTEGER NOT NULL DEFAULT 0, records_updated INTEGER NOT NULL DEFAULT 0,
  records_removed INTEGER NOT NULL DEFAULT 0, sync_status TEXT NOT NULL DEFAULT 'UNKNOWN',
  error_code TEXT, error_message TEXT, parser_version TEXT NOT NULL DEFAULT '1',
  records_expired INTEGER NOT NULL DEFAULT 0
);`;
