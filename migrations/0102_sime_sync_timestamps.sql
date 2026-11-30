ALTER TABLE sync_state ADD COLUMN last_official_query_success_at TEXT;
ALTER TABLE sync_state ADD COLUMN last_partial_sync_at TEXT;
CREATE INDEX IF NOT EXISTS idx_publications_source_kind_id ON publications(source, kind, id);
