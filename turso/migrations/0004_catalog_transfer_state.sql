-- Durable resumable cursor for bounded bootstrap and inverse reconciliation.
CREATE TABLE IF NOT EXISTS turso_catalog_transfer_state (
  operation_id TEXT NOT NULL,
  direction TEXT NOT NULL CHECK(direction IN ('d1-to-turso','turso-to-d1')),
  entity_type TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT '',
  cursor TEXT NOT NULL DEFAULT '',
  rows_copied INTEGER NOT NULL DEFAULT 0 CHECK(rows_copied>=0),
  bytes_copied INTEGER NOT NULL DEFAULT 0 CHECK(bytes_copied>=0),
  rolling_hash TEXT NOT NULL CHECK(length(rolling_hash)=64),
  status TEXT NOT NULL CHECK(status IN ('running','reconciling','complete')),
  updated_at TEXT NOT NULL,
  PRIMARY KEY(operation_id,direction,entity_type,source)
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_turso_juntas_revision_public_hash
  ON juntas_document_revisions(publication_id,content_hash);
