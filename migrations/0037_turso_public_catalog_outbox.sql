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

CREATE TRIGGER trg_turso_public_catalog_insert AFTER INSERT ON publications
WHEN NEW.kind IN ('informacion','vacante','capacitacion','junta') AND NEW.removed_at IS NULL
  AND (CASE WHEN json_valid(NEW.metadata) THEN json_extract(NEW.metadata,'$.official.canonicalId') IS NULL ELSE 1 END)
BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  VALUES('publication',NEW.id,'upsert',json_object(
    'id',NEW.id,'source',NEW.source,'external_id',NEW.external_id,'kind',NEW.kind,'category',NEW.category,
    'title',NEW.title,'summary',NEW.summary,'level',NEW.level,'area',NEW.area,'junta',NEW.junta,
    'location',NEW.location,'shift',NEW.shift,'character',NEW.character,'starts_at',NEW.starts_at,
    'ends_at',NEW.ends_at,'status',NEW.status,'official_url',NEW.official_url,'content_hash',NEW.content_hash,
    'source_updated_at',NEW.source_updated_at,'first_seen_at',NEW.first_seen_at,'updated_at',NEW.updated_at,
    'metadata',NEW.metadata,'circuit',NEW.circuit,'source_circuit_raw',NEW.source_circuit_raw,
    'circuit_inference_source',NEW.circuit_inference_source,'last_seen_at',NEW.last_seen_at,
    'last_changed_at',NEW.last_changed_at,'source_published_at',NEW.source_published_at,
    'registration_open_at',NEW.registration_open_at,'registration_close_at',NEW.registration_close_at,
    'expires_at',NEW.expires_at,'source_status',NEW.source_status,'normalized_status',NEW.normalized_status,
    'removed_at',NEW.removed_at,'circuit_confidence',NEW.circuit_confidence));
END;

CREATE TRIGGER trg_turso_public_catalog_update AFTER UPDATE OF source,external_id,kind,category,title,summary,level,area,junta,location,shift,character,starts_at,ends_at,status,official_url,content_hash,source_updated_at,first_seen_at,updated_at,metadata,circuit,source_circuit_raw,circuit_inference_source,last_seen_at,last_changed_at,source_published_at,registration_open_at,registration_close_at,expires_at,source_status,normalized_status,removed_at,circuit_confidence ON publications
WHEN (NEW.kind IN ('informacion','vacante','capacitacion','junta') AND NEW.removed_at IS NULL
  AND (CASE WHEN json_valid(NEW.metadata) THEN json_extract(NEW.metadata,'$.official.canonicalId') IS NULL ELSE 1 END))
  OR (OLD.kind IN ('informacion','vacante','capacitacion','junta') AND OLD.removed_at IS NULL
  AND (CASE WHEN json_valid(OLD.metadata) THEN json_extract(OLD.metadata,'$.official.canonicalId') IS NULL ELSE 1 END))
BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  VALUES('publication',NEW.id,
    CASE WHEN NEW.kind IN ('informacion','vacante','capacitacion','junta') AND NEW.removed_at IS NULL
      AND (CASE WHEN json_valid(NEW.metadata) THEN json_extract(NEW.metadata,'$.official.canonicalId') IS NULL ELSE 1 END)
    THEN 'upsert' ELSE 'delete' END,
    CASE WHEN NEW.kind IN ('informacion','vacante','capacitacion','junta') AND NEW.removed_at IS NULL
      AND (CASE WHEN json_valid(NEW.metadata) THEN json_extract(NEW.metadata,'$.official.canonicalId') IS NULL ELSE 1 END)
    THEN json_object(
      'id',NEW.id,'source',NEW.source,'external_id',NEW.external_id,'kind',NEW.kind,'category',NEW.category,
      'title',NEW.title,'summary',NEW.summary,'level',NEW.level,'area',NEW.area,'junta',NEW.junta,
      'location',NEW.location,'shift',NEW.shift,'character',NEW.character,'starts_at',NEW.starts_at,
      'ends_at',NEW.ends_at,'status',NEW.status,'official_url',NEW.official_url,'content_hash',NEW.content_hash,
      'source_updated_at',NEW.source_updated_at,'first_seen_at',NEW.first_seen_at,'updated_at',NEW.updated_at,
      'metadata',NEW.metadata,'circuit',NEW.circuit,'source_circuit_raw',NEW.source_circuit_raw,
      'circuit_inference_source',NEW.circuit_inference_source,'last_seen_at',NEW.last_seen_at,
      'last_changed_at',NEW.last_changed_at,'source_published_at',NEW.source_published_at,
      'registration_open_at',NEW.registration_open_at,'registration_close_at',NEW.registration_close_at,
      'expires_at',NEW.expires_at,'source_status',NEW.source_status,'normalized_status',NEW.normalized_status,
      'removed_at',NEW.removed_at,'circuit_confidence',NEW.circuit_confidence)
    ELSE NULL END);
END;

CREATE TRIGGER trg_turso_public_catalog_delete AFTER DELETE ON publications
WHEN OLD.kind IN ('informacion','vacante','capacitacion','junta')
BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  VALUES('publication',OLD.id,'delete',NULL);
END;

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

-- Public Junta revisions are immutable history. Their JSON is checked again by
-- the consumer before it leaves D1.
CREATE TRIGGER trg_turso_public_junta_revision_insert AFTER INSERT ON juntas_document_revisions
WHEN EXISTS(SELECT 1 FROM publications p WHERE p.id=NEW.publication_id AND p.source='Padrones y Comunicados'
  AND p.kind='junta' AND p.removed_at IS NULL
  AND (CASE WHEN json_valid(p.metadata) THEN json_extract(p.metadata,'$.official.canonicalId') IS NULL ELSE 1 END))
BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  VALUES('junta_revision',CAST(NEW.revision_id AS TEXT),'upsert',json_object('revision_id',NEW.revision_id,
    'publication_id',NEW.publication_id,'content_hash',NEW.content_hash,'recorded_at',NEW.recorded_at,'snapshot_json',NEW.snapshot_json));
END;

-- Only public coverage state is projected. The serialized crawl checkpoint,
-- lease owner and internal error details remain in D1.
CREATE TRIGGER trg_turso_public_junta_checkpoint_insert AFTER INSERT ON juntas_import_checkpoint
WHEN NEW.category='Padrones' OR NEW.category='Comunicados' OR NEW.category='Llamados abiertos'
BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  VALUES('junta_checkpoint',NEW.root_id,'upsert',json_object('root_id',NEW.root_id,'category',NEW.category,'status',NEW.status,
    'last_attempt_at',NEW.last_attempt_at,'last_success_at',NEW.last_success_at));
END;

CREATE TRIGGER trg_turso_public_junta_checkpoint_update AFTER UPDATE OF category,status,last_attempt_at,last_success_at ON juntas_import_checkpoint
WHEN NEW.category='Padrones' OR NEW.category='Comunicados' OR NEW.category='Llamados abiertos'
BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  VALUES('junta_checkpoint',NEW.root_id,'upsert',json_object('root_id',NEW.root_id,'category',NEW.category,'status',NEW.status,
    'last_attempt_at',NEW.last_attempt_at,'last_success_at',NEW.last_success_at));
END;

CREATE TRIGGER trg_turso_public_junta_checkpoint_delete AFTER DELETE ON juntas_import_checkpoint
WHEN OLD.category='Padrones' OR OLD.category='Comunicados' OR OLD.category='Llamados abiertos'
BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  VALUES('junta_checkpoint',OLD.root_id,'delete',NULL);
END;

-- Source freshness is public; source error messages are intentionally excluded.
CREATE TRIGGER trg_turso_public_sync_state_insert AFTER INSERT ON sync_state
WHEN NEW.source IN ('SIME','Capacitación Docente','CeNET / INET','INFoD / AulaS-TIC','Padrones','Comunicados','Llamados abiertos')
BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  VALUES('sync_state',NEW.source,'upsert',json_object('source',NEW.source,'synced_at',NEW.synced_at,
    'last_attempt_at',NEW.last_attempt_at,'last_successful_sync_at',NEW.last_successful_sync_at,'sync_status',NEW.sync_status));
END;

CREATE TRIGGER trg_turso_public_sync_state_update AFTER UPDATE OF synced_at,last_attempt_at,last_successful_sync_at,sync_status ON sync_state
WHEN NEW.source IN ('SIME','Capacitación Docente','CeNET / INET','INFoD / AulaS-TIC','Padrones','Comunicados','Llamados abiertos')
BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  VALUES('sync_state',NEW.source,'upsert',json_object('source',NEW.source,'synced_at',NEW.synced_at,
    'last_attempt_at',NEW.last_attempt_at,'last_successful_sync_at',NEW.last_successful_sync_at,'sync_status',NEW.sync_status));
END;

CREATE TRIGGER trg_turso_public_sync_state_delete BEFORE DELETE ON sync_state
WHEN OLD.source IN ('SIME','Capacitación Docente','CeNET / INET','INFoD / AulaS-TIC','Padrones','Comunicados','Llamados abiertos')
BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  VALUES('sync_state',OLD.source,'delete',NULL);
END;

-- FDCI's internal cursor, lease, failure count and error code stay private.
-- Only a stable, public freshness summary is emitted when a source cycle ends.
CREATE TRIGGER trg_turso_public_fdci_checkpoint_update AFTER UPDATE OF revision,last_cycle_status,last_completed_at ON fdci_import_checkpoint
WHEN NEW.last_cycle_status IN ('OK','PARTIAL')
BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  VALUES('fdci_checkpoint','1','upsert',json_object('id',NEW.id,'revision',NEW.revision,'cycle',NEW.cycle,
    'last_cycle_status',NEW.last_cycle_status,'last_completed_at',NEW.last_completed_at));
END;
