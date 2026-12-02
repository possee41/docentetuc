-- Additive bridge for incremental public-catalog delivery. Do not apply to a
-- production D1 until both provider preflights and the migration runbook pass.
-- Existing importers need no protocol change: these triggers enqueue the same
-- committed publication rows and stable IDs in the write transaction.
CREATE TABLE turso_public_catalog_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL CHECK(entity_type='publication'),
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

CREATE TRIGGER trg_turso_public_catalog_update AFTER UPDATE OF content_hash,removed_at,kind,metadata ON publications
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
