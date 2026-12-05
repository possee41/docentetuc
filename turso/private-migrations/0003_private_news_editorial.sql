-- Editorial records, discovery state and the durable public projection queue.
-- Publication IDs remain opaque references; catalog rows stay in the public DB.
CREATE TABLE news_items (
  id TEXT PRIMARY KEY NOT NULL,
  origin_publication_id TEXT,
  status TEXT NOT NULL DEFAULT 'candidate' CHECK(status IN ('candidate','approved','published','rejected','archived')),
  editorial_title TEXT NOT NULL DEFAULT '', editorial_summary TEXT NOT NULL DEFAULT '', editorial_body TEXT,
  topic TEXT, relevance TEXT NOT NULL DEFAULT 'informativa' CHECK(relevance IN ('informativa','importante','urgente')),
  featured INTEGER NOT NULL DEFAULT 0 CHECK(featured IN (0,1)), valid_from TEXT, valid_until TEXT,
  approved_at TEXT, published_at TEXT, created_by_user_id TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  approved_by_user_id TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  replaced_by_news_id TEXT REFERENCES news_items(id) ON DELETE SET NULL,
  hero_image_url TEXT CHECK(hero_image_url IS NULL OR length(hero_image_url)<=2048),
  hero_image_alt TEXT CHECK(hero_image_alt IS NULL OR length(hero_image_alt)<=240),
  hero_image_credit TEXT CHECK(hero_image_credit IS NULL OR length(hero_image_credit)<=160),
  hero_image_source_url TEXT CHECK(hero_image_source_url IS NULL OR length(hero_image_source_url)<=2048),
  hero_image_rights_note TEXT CHECK(hero_image_rights_note IS NULL OR length(hero_image_rights_note)<=500),
  hero_image_rights_url TEXT CHECK(hero_image_rights_url IS NULL OR length(hero_image_rights_url)<=2048),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK(valid_from IS NULL OR valid_until IS NULL OR valid_until>valid_from),
  CHECK(replaced_by_news_id IS NULL OR replaced_by_news_id<>id)
);
CREATE UNIQUE INDEX idx_private_news_origin ON news_items(origin_publication_id) WHERE origin_publication_id IS NOT NULL;
CREATE INDEX idx_private_news_status_updated ON news_items(status,updated_at DESC);
CREATE INDEX idx_private_news_window ON news_items(valid_from,valid_until,published_at DESC) WHERE status='published';

CREATE TABLE news_sources (
  id TEXT PRIMARY KEY NOT NULL, news_item_id TEXT NOT NULL REFERENCES news_items(id) ON DELETE RESTRICT,
  publication_id TEXT, source_name TEXT NOT NULL, source_title TEXT NOT NULL,
  url TEXT NOT NULL CHECK(url LIKE 'https://%' AND length(url)<=2048),
  normalized_url TEXT NOT NULL CHECK(normalized_url LIKE 'https://%' AND length(normalized_url)<=2048),
  source_type TEXT NOT NULL CHECK(source_type IN ('official','public','union','media')),
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK(is_primary IN (0,1)), position INTEGER NOT NULL DEFAULT 0 CHECK(position>=0),
  source_published_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE UNIQUE INDEX idx_private_news_source_primary ON news_sources(news_item_id) WHERE is_primary=1;
CREATE UNIQUE INDEX idx_private_news_source_publication ON news_sources(news_item_id,publication_id) WHERE publication_id IS NOT NULL;
CREATE UNIQUE INDEX idx_private_news_source_url ON news_sources(news_item_id,normalized_url);
CREATE INDEX idx_private_news_source_publication_lookup ON news_sources(publication_id) WHERE publication_id IS NOT NULL;
CREATE INDEX idx_private_news_source_url_lookup ON news_sources(normalized_url);

CREATE TABLE news_events (
  id TEXT PRIMARY KEY NOT NULL, news_item_id TEXT NOT NULL REFERENCES news_items(id) ON DELETE RESTRICT,
  actor_user_id TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  actor_kind TEXT NOT NULL CHECK(actor_kind IN ('admin','system')),
  action TEXT NOT NULL CHECK(action IN ('create_candidate','edit','approve','publish','reject','archive','reopen','feature','unfeature','source_add','source_remove')),
  previous_status TEXT, next_status TEXT,
  details TEXT NOT NULL DEFAULT '{}' CHECK(json_valid(details) AND length(details)<=2048),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX idx_private_news_events_item_created ON news_events(news_item_id,created_at DESC);

CREATE TABLE news_automation_control (
  id INTEGER PRIMARY KEY CHECK(id=1), auto_publish_enabled INTEGER NOT NULL DEFAULT 0 CHECK(auto_publish_enabled IN (0,1)),
  policy_version TEXT NOT NULL DEFAULT 'news-auto-v1', updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by_user_id TEXT REFERENCES "user"(id) ON DELETE SET NULL
);
INSERT OR IGNORE INTO news_automation_control(id,auto_publish_enabled,policy_version) VALUES(1,0,'news-auto-v1');
CREATE TABLE news_sync_status (
  id INTEGER PRIMARY KEY CHECK(id=1), last_attempt_at TEXT NOT NULL, last_successful_at TEXT,
  status TEXT NOT NULL CHECK(status IN ('success','partial','failed')), sources_json TEXT NOT NULL CHECK(length(sources_json)<=12000),
  pending_candidates INTEGER NOT NULL DEFAULT 0 CHECK(pending_candidates>=0), updated_at TEXT NOT NULL
);

-- The News-only import gateway keeps its identity and expiring lease in the
-- private store when AUTH_DATABASE_BACKEND=turso. Identity is seeded only
-- after that private database has been verified for the environment.
CREATE TABLE import_gateway_identity (
  id INTEGER PRIMARY KEY CHECK(id=1), database_name TEXT NOT NULL, database_id TEXT NOT NULL
);
CREATE TABLE import_gate_lease (
  id INTEGER PRIMARY KEY CHECK(id=1), source TEXT NOT NULL, expires_at TEXT NOT NULL,
  opened_at TEXT NOT NULL, opened_by TEXT NOT NULL
);

-- Import coordination stays in the private control store; catalogue payloads
-- continue to be written directly to the public Turso database by owners.
CREATE TABLE juntas_import_checkpoint (
  root_id TEXT PRIMARY KEY, category TEXT NOT NULL, state_json TEXT NOT NULL CHECK(json_valid(state_json)),
  status TEXT NOT NULL CHECK(status IN ('PARTIAL','OK')), last_attempt_at TEXT, last_success_at TEXT,
  error_code TEXT, lease_owner TEXT, lease_until TEXT
);
CREATE TABLE juntas_import_applied (
  root_id TEXT NOT NULL, file_id TEXT NOT NULL, signature TEXT NOT NULL, PRIMARY KEY(root_id,file_id)
);
CREATE TABLE fdci_import_checkpoint (
  id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0),
  cycle INTEGER NOT NULL DEFAULT 1 CHECK(cycle>=1), after_key TEXT NOT NULL DEFAULT '', upper_key TEXT NOT NULL DEFAULT '',
  failures INTEGER NOT NULL DEFAULT 0 CHECK(failures>=0), last_error_code TEXT,
  last_cycle_status TEXT CHECK(last_cycle_status IN ('OK','PARTIAL')), last_completed_at TEXT
);
INSERT OR IGNORE INTO fdci_import_checkpoint(id) VALUES(1);
CREATE TABLE fdci_automation_control (
  id INTEGER PRIMARY KEY CHECK(id=1), status TEXT NOT NULL DEFAULT 'HALTED' CHECK(status IN ('IDLE','RUNNING','HALTED')),
  approved_sha TEXT, not_before TEXT, not_after TEXT, last_slot INTEGER NOT NULL DEFAULT -1,
  owner TEXT NOT NULL DEFAULT '', grant_id TEXT NOT NULL DEFAULT '', lease_until TEXT,
  publication_attempts INTEGER NOT NULL DEFAULT 0 CHECK(publication_attempts BETWEEN 0 AND 2), last_result TEXT, halt_reason TEXT
);
INSERT OR IGNORE INTO fdci_automation_control(id) VALUES(1);
CREATE TABLE fdci_delta_state (
  id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER NOT NULL DEFAULT 0 CHECK(revision>=0),
  stage_token TEXT NOT NULL DEFAULT '', stage_owner TEXT NOT NULL DEFAULT '', last_staged_id TEXT NOT NULL DEFAULT '',
  last_complete_scan_at TEXT, detail_after TEXT NOT NULL DEFAULT '', detail_upper TEXT NOT NULL DEFAULT '',
  detail_cycle INTEGER NOT NULL DEFAULT 1 CHECK(detail_cycle>0)
);
INSERT OR IGNORE INTO fdci_delta_state(id) VALUES(1);
CREATE TABLE fdci_delta_queue (
  seq INTEGER PRIMARY KEY AUTOINCREMENT, publication_id TEXT NOT NULL UNIQUE,
  content_hash TEXT NOT NULL CHECK(length(content_hash)=64), payload TEXT NOT NULL CHECK(json_valid(payload)),
  version INTEGER NOT NULL DEFAULT 1 CHECK(version>0)
);

CREATE TABLE turso_public_catalog_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL CHECK(entity_type IN ('news_item','news_source','news_sync_status','sync_state')),
  entity_id TEXT NOT NULL, operation TEXT NOT NULL CHECK(operation IN ('upsert','delete')),
  payload_json TEXT CHECK(payload_json IS NULL OR json_valid(payload_json)), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK((operation='upsert' AND payload_json IS NOT NULL) OR (operation='delete' AND payload_json IS NULL))
);
CREATE INDEX idx_private_news_outbox_id ON turso_public_catalog_outbox(id);
CREATE INDEX idx_private_news_outbox_type_id ON turso_public_catalog_outbox(entity_type,id);

CREATE TRIGGER trg_private_news_insert AFTER INSERT ON news_items WHEN NEW.status='published' AND NEW.published_at IS NOT NULL BEGIN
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
CREATE TRIGGER trg_private_news_update AFTER UPDATE ON news_items
WHEN OLD.status='published' AND OLD.published_at IS NOT NULL OR NEW.status='published' AND NEW.published_at IS NOT NULL BEGIN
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
CREATE TRIGGER trg_private_news_source_insert AFTER INSERT ON news_sources
WHEN EXISTS(SELECT 1 FROM news_items WHERE id=NEW.news_item_id AND status='published' AND published_at IS NOT NULL) BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json) VALUES('news_source',NEW.id,'upsert',json_object(
    'id',NEW.id,'news_item_id',NEW.news_item_id,'publication_id',NEW.publication_id,'source_name',NEW.source_name,
    'source_title',NEW.source_title,'url',NEW.url,'normalized_url',NEW.normalized_url,'source_type',NEW.source_type,
    'is_primary',NEW.is_primary,'position',NEW.position,'source_published_at',NEW.source_published_at,'created_at',NEW.created_at));
END;
CREATE TRIGGER trg_private_news_source_update AFTER UPDATE ON news_sources
WHEN EXISTS(SELECT 1 FROM news_items WHERE id=NEW.news_item_id AND status='published' AND published_at IS NOT NULL)
  OR EXISTS(SELECT 1 FROM news_items WHERE id=OLD.news_item_id AND status='published' AND published_at IS NOT NULL) BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  VALUES('news_source',NEW.id,CASE WHEN EXISTS(SELECT 1 FROM news_items WHERE id=NEW.news_item_id AND status='published' AND published_at IS NOT NULL) THEN 'upsert' ELSE 'delete' END,
    CASE WHEN EXISTS(SELECT 1 FROM news_items WHERE id=NEW.news_item_id AND status='published' AND published_at IS NOT NULL) THEN json_object(
      'id',NEW.id,'news_item_id',NEW.news_item_id,'publication_id',NEW.publication_id,'source_name',NEW.source_name,
      'source_title',NEW.source_title,'url',NEW.url,'normalized_url',NEW.normalized_url,'source_type',NEW.source_type,
      'is_primary',NEW.is_primary,'position',NEW.position,'source_published_at',NEW.source_published_at,'created_at',NEW.created_at) ELSE NULL END);
END;
CREATE TRIGGER trg_private_news_source_delete AFTER DELETE ON news_sources
WHEN EXISTS(SELECT 1 FROM news_items WHERE id=OLD.news_item_id AND status='published' AND published_at IS NOT NULL) BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json) VALUES('news_source',OLD.id,'delete',NULL);
END;
CREATE TRIGGER trg_private_news_delete BEFORE DELETE ON news_items WHEN OLD.status='published' AND OLD.published_at IS NOT NULL BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
    SELECT 'news_source',id,'delete',NULL FROM news_sources WHERE news_item_id=OLD.id;
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json) VALUES('news_item',OLD.id,'delete',NULL);
END;

CREATE TRIGGER trg_private_news_sync_insert AFTER INSERT ON news_sync_status BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  VALUES('news_sync_status','1','upsert',json_object('id',NEW.id,'last_attempt_at',NEW.last_attempt_at,
    'last_successful_at',NEW.last_successful_at,'status',NEW.status,'sources_json',NEW.sources_json,
    'pending_candidates',NEW.pending_candidates,'updated_at',NEW.updated_at));
END;
CREATE TRIGGER trg_private_news_sync_update AFTER UPDATE ON news_sync_status BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json)
  VALUES('news_sync_status','1','upsert',json_object('id',NEW.id,'last_attempt_at',NEW.last_attempt_at,
    'last_successful_at',NEW.last_successful_at,'status',NEW.status,'sources_json',NEW.sources_json,
    'pending_candidates',NEW.pending_candidates,'updated_at',NEW.updated_at));
END;
CREATE TRIGGER trg_private_news_sync_delete BEFORE DELETE ON news_sync_status BEGIN
  INSERT INTO turso_public_catalog_outbox(entity_type,entity_id,operation,payload_json) VALUES('news_sync_status','1','delete',NULL);
END;
