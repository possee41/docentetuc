-- Private, durable control plane for resumable D1-to-Turso migration.
-- Receipt keys can contain account identifiers; keep these tables private.
CREATE TABLE IF NOT EXISTS d1_migration_runs (
  operation_id TEXT PRIMARY KEY NOT NULL,
  source_sha256 TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('importing','reconciled','cutover','rolled_back')),
  cursor TEXT,
  cumulative_rows INTEGER NOT NULL DEFAULT 0 CHECK (cumulative_rows >= 0),
  cumulative_bytes INTEGER NOT NULL DEFAULT 0 CHECK (cumulative_bytes >= 0),
  lease_owner TEXT,
  lease_until TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS d1_migration_receipts (
  operation_id TEXT NOT NULL REFERENCES d1_migration_runs(operation_id) ON DELETE CASCADE,
  owner TEXT NOT NULL CHECK (owner IN ('public','private')),
  table_name TEXT NOT NULL,
  row_key TEXT NOT NULL,
  row_sha256 TEXT NOT NULL CHECK (length(row_sha256) = 64),
  inserted INTEGER NOT NULL DEFAULT 1 CHECK (inserted IN (0,1)),
  created_at TEXT NOT NULL,
  PRIMARY KEY (operation_id, owner, table_name, row_key)
);

-- Enforce one active full migration even if two dispatches race past the
-- application-level check (for example, a local recovery and a workflow).
CREATE UNIQUE INDEX IF NOT EXISTS idx_d1_migration_single_active
  ON d1_migration_runs(status)
  WHERE status = 'importing';

CREATE INDEX IF NOT EXISTS idx_d1_migration_receipts_operation
  ON d1_migration_receipts(operation_id, owner, table_name);

-- Preserve the normal outbox triggers, but pause them while a frozen D1
-- snapshot is being copied. The exported outbox itself is imported verbatim.
DROP TRIGGER IF EXISTS trg_private_news_insert;
CREATE TRIGGER trg_private_news_insert AFTER INSERT ON news_items
WHEN NOT EXISTS(SELECT 1 FROM d1_migration_runs WHERE status='importing') AND NEW.status='published' AND NEW.published_at IS NOT NULL BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json) VALUES('news_item',NEW.id,'upsert',json_object(
    'id',NEW.id,'origin_publication_id',NEW.origin_publication_id,'status',NEW.status,'editorial_title',NEW.editorial_title,
    'editorial_summary',NEW.editorial_summary,'editorial_body',NEW.editorial_body,'topic',NEW.topic,'relevance',NEW.relevance,
    'featured',NEW.featured,'valid_from',NEW.valid_from,'valid_until',NEW.valid_until,'published_at',NEW.published_at,
    'replaced_by_news_id',NEW.replaced_by_news_id,'hero_image_url',NEW.hero_image_url,'hero_image_alt',NEW.hero_image_alt,
    'hero_image_credit',NEW.hero_image_credit,'hero_image_source_url',NEW.hero_image_source_url,
    'hero_image_rights_note',NEW.hero_image_rights_note,'hero_image_rights_url',NEW.hero_image_rights_url,
    'created_at',NEW.created_at,'updated_at',NEW.updated_at));
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  SELECT 'news_source',id,'upsert',json_object('id',id,'news_item_id',news_item_id,'publication_id',publication_id,
    'source_name',source_name,'source_title',source_title,'url',url,'normalized_url',normalized_url,'source_type',source_type,
    'is_primary',is_primary,'position',position,'source_published_at',source_published_at,'created_at',created_at)
  FROM news_sources WHERE news_item_id=NEW.id;
END;

DROP TRIGGER IF EXISTS trg_private_news_update;
CREATE TRIGGER trg_private_news_update AFTER UPDATE ON news_items
WHEN NOT EXISTS(SELECT 1 FROM d1_migration_runs WHERE status='importing') AND
  (OLD.status='published' AND OLD.published_at IS NOT NULL OR NEW.status='published' AND NEW.published_at IS NOT NULL) BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  VALUES('news_item',NEW.id,CASE WHEN NEW.status='published' AND NEW.published_at IS NOT NULL THEN 'upsert' ELSE 'delete' END,
    CASE WHEN NEW.status='published' AND NEW.published_at IS NOT NULL THEN json_object(
      'id',NEW.id,'origin_publication_id',NEW.origin_publication_id,'status',NEW.status,'editorial_title',NEW.editorial_title,
      'editorial_summary',NEW.editorial_summary,'editorial_body',NEW.editorial_body,'topic',NEW.topic,'relevance',NEW.relevance,
      'featured',NEW.featured,'valid_from',NEW.valid_from,'valid_until',NEW.valid_until,'published_at',NEW.published_at,
      'replaced_by_news_id',NEW.replaced_by_news_id,'hero_image_url',NEW.hero_image_url,'hero_image_alt',NEW.hero_image_alt,
      'hero_image_credit',NEW.hero_image_credit,'hero_image_source_url',NEW.hero_image_source_url,
      'hero_image_rights_note',NEW.hero_image_rights_note,'hero_image_rights_url',NEW.hero_image_rights_url,
      'created_at',NEW.created_at,'updated_at',NEW.updated_at) ELSE NULL END);
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  SELECT 'news_source',id,CASE WHEN NEW.status='published' AND NEW.published_at IS NOT NULL THEN 'upsert' ELSE 'delete' END,
    CASE WHEN NEW.status='published' AND NEW.published_at IS NOT NULL THEN json_object('id',id,'news_item_id',news_item_id,
      'publication_id',publication_id,'source_name',source_name,'source_title',source_title,'url',url,'normalized_url',normalized_url,
      'source_type',source_type,'is_primary',is_primary,'position',position,'source_published_at',source_published_at,'created_at',created_at)
      ELSE NULL END FROM news_sources WHERE news_item_id=NEW.id;
END;

DROP TRIGGER IF EXISTS trg_private_news_source_insert;
CREATE TRIGGER trg_private_news_source_insert AFTER INSERT ON news_sources
WHEN NOT EXISTS(SELECT 1 FROM d1_migration_runs WHERE status='importing') AND
  EXISTS(SELECT 1 FROM news_items WHERE id=NEW.news_item_id AND status='published' AND published_at IS NOT NULL) BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json) VALUES('news_source',NEW.id,'upsert',json_object(
    'id',NEW.id,'news_item_id',NEW.news_item_id,'publication_id',NEW.publication_id,'source_name',NEW.source_name,
    'source_title',NEW.source_title,'url',NEW.url,'normalized_url',NEW.normalized_url,'source_type',NEW.source_type,
    'is_primary',NEW.is_primary,'position',NEW.position,'source_published_at',NEW.source_published_at,'created_at',NEW.created_at));
END;

DROP TRIGGER IF EXISTS trg_private_news_source_update;
CREATE TRIGGER trg_private_news_source_update AFTER UPDATE ON news_sources
WHEN NOT EXISTS(SELECT 1 FROM d1_migration_runs WHERE status='importing') AND
  (EXISTS(SELECT 1 FROM news_items WHERE id=NEW.news_item_id AND status='published' AND published_at IS NOT NULL)
   OR EXISTS(SELECT 1 FROM news_items WHERE id=OLD.news_item_id AND status='published' AND published_at IS NOT NULL)) BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  VALUES('news_source',NEW.id,CASE WHEN EXISTS(SELECT 1 FROM news_items WHERE id=NEW.news_item_id AND status='published' AND published_at IS NOT NULL) THEN 'upsert' ELSE 'delete' END,
    CASE WHEN EXISTS(SELECT 1 FROM news_items WHERE id=NEW.news_item_id AND status='published' AND published_at IS NOT NULL) THEN json_object(
      'id',NEW.id,'news_item_id',NEW.news_item_id,'publication_id',NEW.publication_id,'source_name',NEW.source_name,
      'source_title',NEW.source_title,'url',NEW.url,'normalized_url',NEW.normalized_url,'source_type',NEW.source_type,
      'is_primary',NEW.is_primary,'position',NEW.position,'source_published_at',NEW.source_published_at,'created_at',NEW.created_at) ELSE NULL END);
END;

DROP TRIGGER IF EXISTS trg_private_news_source_delete;
CREATE TRIGGER trg_private_news_source_delete AFTER DELETE ON news_sources
WHEN NOT EXISTS(SELECT 1 FROM d1_migration_runs WHERE status='importing') AND
  EXISTS(SELECT 1 FROM news_items WHERE id=OLD.news_item_id AND status='published' AND published_at IS NOT NULL) BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json) VALUES('news_source',OLD.id,'delete',NULL);
END;

DROP TRIGGER IF EXISTS trg_private_news_delete;
CREATE TRIGGER trg_private_news_delete BEFORE DELETE ON news_items
WHEN NOT EXISTS(SELECT 1 FROM d1_migration_runs WHERE status='importing') AND OLD.status='published' AND OLD.published_at IS NOT NULL BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
    SELECT 'news_source',id,'delete',NULL FROM news_sources WHERE news_item_id=OLD.id;
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json) VALUES('news_item',OLD.id,'delete',NULL);
END;

DROP TRIGGER IF EXISTS trg_private_news_sync_insert;
CREATE TRIGGER trg_private_news_sync_insert AFTER INSERT ON news_sync_status
WHEN NOT EXISTS(SELECT 1 FROM d1_migration_runs WHERE status='importing') BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  VALUES('news_sync_status','1','upsert',json_object('id',NEW.id,'last_attempt_at',NEW.last_attempt_at,
    'last_successful_at',NEW.last_successful_at,'status',NEW.status,'sources_json',NEW.sources_json,
    'pending_candidates',NEW.pending_candidates,'updated_at',NEW.updated_at));
END;

DROP TRIGGER IF EXISTS trg_private_news_sync_update;
CREATE TRIGGER trg_private_news_sync_update AFTER UPDATE ON news_sync_status
WHEN NOT EXISTS(SELECT 1 FROM d1_migration_runs WHERE status='importing') BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  VALUES('news_sync_status','1','upsert',json_object('id',NEW.id,'last_attempt_at',NEW.last_attempt_at,
    'last_successful_at',NEW.last_successful_at,'status',NEW.status,'sources_json',NEW.sources_json,
    'pending_candidates',NEW.pending_candidates,'updated_at',NEW.updated_at));
END;

DROP TRIGGER IF EXISTS trg_private_news_sync_delete;
CREATE TRIGGER trg_private_news_sync_delete BEFORE DELETE ON news_sync_status
WHEN NOT EXISTS(SELECT 1 FROM d1_migration_runs WHERE status='importing') BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json) VALUES('news_sync_status','1','delete',NULL);
END;
