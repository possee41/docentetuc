-- Public-only projections. No creator/approver IDs, events, drafts, leases or
-- private account/session tables are copied to Turso.
CREATE TABLE IF NOT EXISTS news_items (
  id TEXT PRIMARY KEY, origin_publication_id TEXT, status TEXT NOT NULL,
  editorial_title TEXT NOT NULL DEFAULT '', editorial_summary TEXT NOT NULL DEFAULT '',
  editorial_body TEXT, topic TEXT, relevance TEXT NOT NULL DEFAULT 'informativa', featured INTEGER NOT NULL DEFAULT 0,
  valid_from TEXT, valid_until TEXT, published_at TEXT, replaced_by_news_id TEXT,
  hero_image_url TEXT, hero_image_alt TEXT, hero_image_credit TEXT, hero_image_source_url TEXT,
  hero_image_rights_note TEXT, hero_image_rights_url TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  projection_hash TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_turso_news_public_window ON news_items(status,valid_from,valid_until,published_at DESC);

CREATE TABLE IF NOT EXISTS news_sources (
  id TEXT PRIMARY KEY, news_item_id TEXT NOT NULL, publication_id TEXT,
  source_name TEXT NOT NULL, source_title TEXT NOT NULL, url TEXT NOT NULL,
  normalized_url TEXT NOT NULL, source_type TEXT NOT NULL, is_primary INTEGER NOT NULL DEFAULT 0,
  position INTEGER NOT NULL DEFAULT 0, source_published_at TEXT, created_at TEXT NOT NULL,
  projection_hash TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_turso_news_sources_item ON news_sources(news_item_id,is_primary DESC,position,created_at);

CREATE TABLE IF NOT EXISTS juntas_document_revisions (
  revision_id INTEGER PRIMARY KEY, publication_id TEXT NOT NULL, content_hash TEXT NOT NULL,
  recorded_at TEXT NOT NULL, snapshot_json TEXT NOT NULL CHECK(json_valid(snapshot_json)),
  projection_hash TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_turso_juntas_revisions_publication ON juntas_document_revisions(publication_id,revision_id DESC);

CREATE TABLE IF NOT EXISTS juntas_import_checkpoint (
  root_id TEXT PRIMARY KEY, category TEXT NOT NULL, status TEXT NOT NULL,
  last_attempt_at TEXT, last_success_at TEXT, projection_hash TEXT NOT NULL DEFAULT ''
);
