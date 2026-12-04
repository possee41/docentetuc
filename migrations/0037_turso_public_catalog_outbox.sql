-- Additive bridge for incremental public-catalog delivery. Do not apply to a
-- production D1 until both provider preflights and the migration runbook pass.
-- Existing importers need no protocol change: these triggers enqueue the same
-- committed publication rows and stable IDs in the write transaction.
CREATE TABLE turso_public_catalog_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL CHECK(entity_type IN ('publication','news_item','news_source','junta_revision','junta_checkpoint','fdci_checkpoint','sync_state')),
  entity_id TEXT NOT NULL,
  operation TEXT NOT NULL CHECK(operation IN ('upsert','delete')),
  payload_json TEXT CHECK(payload_json IS NULL OR json_valid(payload_json)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK((operation='upsert' AND payload_json IS NOT NULL) OR (operation='delete' AND payload_json IS NULL))
);
CREATE INDEX idx_turso_public_catalog_outbox_id ON turso_public_catalog_outbox(id);

-- Published editorial records only. Drafts, authors, approvers and audit events
-- remain in D1; changing publication status creates an explicit tombstone.
CREATE TRIGGER trg_turso_public_news_insert AFTER INSERT ON news_items
WHEN NEW.status='published' AND NEW.published_at IS NOT NULL
BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  VALUES('news_item',NEW.id,'upsert',json_object(
    'id',NEW.id,'origin_publication_id',NEW.origin_publication_id,'status',NEW.status,
    'editorial_title',NEW.editorial_title,'editorial_summary',NEW.editorial_summary,'editorial_body',NEW.editorial_body,
    'topic',NEW.topic,'relevance',NEW.relevance,'featured',NEW.featured,'valid_from',NEW.valid_from,
    'valid_until',NEW.valid_until,'published_at',NEW.published_at,'replaced_by_news_id',NEW.replaced_by_news_id,
    'hero_image_url',NEW.hero_image_url,'hero_image_alt',NEW.hero_image_alt,'hero_image_credit',NEW.hero_image_credit,
    'hero_image_source_url',NEW.hero_image_source_url,'hero_image_rights_note',NEW.hero_image_rights_note,
    'hero_image_rights_url',NEW.hero_image_rights_url,'created_at',NEW.created_at,'updated_at',NEW.updated_at));
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  SELECT 'news_source',s.id,'upsert',json_object('id',s.id,'news_item_id',s.news_item_id,'publication_id',s.publication_id,
    'source_name',s.source_name,'source_title',s.source_title,'url',s.url,'normalized_url',s.normalized_url,
    'source_type',s.source_type,'is_primary',s.is_primary,'position',s.position,'source_published_at',s.source_published_at,'created_at',s.created_at)
  FROM news_sources s WHERE s.news_item_id=NEW.id;
END;

CREATE TRIGGER trg_turso_public_news_update AFTER UPDATE ON news_items
WHEN (OLD.status='published' AND OLD.published_at IS NOT NULL)
  OR (NEW.status='published' AND NEW.published_at IS NOT NULL)
BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  VALUES('news_item',NEW.id,
    CASE WHEN NEW.status='published' AND NEW.published_at IS NOT NULL THEN 'upsert' ELSE 'delete' END,
    CASE WHEN NEW.status='published' AND NEW.published_at IS NOT NULL THEN json_object(
      'id',NEW.id,'origin_publication_id',NEW.origin_publication_id,'status',NEW.status,
      'editorial_title',NEW.editorial_title,'editorial_summary',NEW.editorial_summary,'editorial_body',NEW.editorial_body,
      'topic',NEW.topic,'relevance',NEW.relevance,'featured',NEW.featured,'valid_from',NEW.valid_from,
      'valid_until',NEW.valid_until,'published_at',NEW.published_at,'replaced_by_news_id',NEW.replaced_by_news_id,
      'hero_image_url',NEW.hero_image_url,'hero_image_alt',NEW.hero_image_alt,'hero_image_credit',NEW.hero_image_credit,
      'hero_image_source_url',NEW.hero_image_source_url,'hero_image_rights_note',NEW.hero_image_rights_note,
      'hero_image_rights_url',NEW.hero_image_rights_url,'created_at',NEW.created_at,'updated_at',NEW.updated_at) ELSE NULL END);
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  SELECT 'news_source',s.id,'upsert',json_object('id',s.id,'news_item_id',s.news_item_id,'publication_id',s.publication_id,
    'source_name',s.source_name,'source_title',s.source_title,'url',s.url,'normalized_url',s.normalized_url,
    'source_type',s.source_type,'is_primary',s.is_primary,'position',s.position,'source_published_at',s.source_published_at,'created_at',s.created_at)
  FROM news_sources s WHERE s.news_item_id=NEW.id AND NEW.status='published' AND NEW.published_at IS NOT NULL;
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  SELECT 'news_source',s.id,'delete',NULL FROM news_sources s
    WHERE s.news_item_id=NEW.id AND (NEW.status<>'published' OR NEW.published_at IS NULL);
END;

CREATE TRIGGER trg_turso_public_news_source_insert AFTER INSERT ON news_sources
WHEN EXISTS(SELECT 1 FROM news_items n WHERE n.id=NEW.news_item_id AND n.status='published' AND n.published_at IS NOT NULL)
BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  VALUES('news_source',NEW.id,'upsert',json_object('id',NEW.id,'news_item_id',NEW.news_item_id,'publication_id',NEW.publication_id,
    'source_name',NEW.source_name,'source_title',NEW.source_title,'url',NEW.url,'normalized_url',NEW.normalized_url,
    'source_type',NEW.source_type,'is_primary',NEW.is_primary,'position',NEW.position,'source_published_at',NEW.source_published_at,'created_at',NEW.created_at));
END;

CREATE TRIGGER trg_turso_public_news_source_update AFTER UPDATE ON news_sources
WHEN EXISTS(SELECT 1 FROM news_items n WHERE n.id=NEW.news_item_id AND n.status='published' AND n.published_at IS NOT NULL)
  OR EXISTS(SELECT 1 FROM news_items n WHERE n.id=OLD.news_item_id AND n.status='published' AND n.published_at IS NOT NULL)
BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  VALUES('news_source',NEW.id,
    CASE WHEN EXISTS(SELECT 1 FROM news_items n WHERE n.id=NEW.news_item_id AND n.status='published' AND n.published_at IS NOT NULL)
      THEN 'upsert' ELSE 'delete' END,
    CASE WHEN EXISTS(SELECT 1 FROM news_items n WHERE n.id=NEW.news_item_id AND n.status='published' AND n.published_at IS NOT NULL)
      THEN json_object('id',NEW.id,'news_item_id',NEW.news_item_id,'publication_id',NEW.publication_id,
        'source_name',NEW.source_name,'source_title',NEW.source_title,'url',NEW.url,'normalized_url',NEW.normalized_url,
        'source_type',NEW.source_type,'is_primary',NEW.is_primary,'position',NEW.position,'source_published_at',NEW.source_published_at,'created_at',NEW.created_at)
      ELSE NULL END);
END;

CREATE TRIGGER trg_turso_public_news_source_delete AFTER DELETE ON news_sources
WHEN EXISTS(SELECT 1 FROM news_items n WHERE n.id=OLD.news_item_id AND n.status='published' AND n.published_at IS NOT NULL)
BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  VALUES('news_source',OLD.id,'delete',NULL);
END;

CREATE TRIGGER trg_turso_public_news_delete BEFORE DELETE ON news_items
WHEN OLD.status='published' AND OLD.published_at IS NOT NULL
BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  SELECT 'news_source',s.id,'delete',NULL FROM news_sources s WHERE s.news_item_id=OLD.id;
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  VALUES('news_item',OLD.id,'delete',NULL);
END;
