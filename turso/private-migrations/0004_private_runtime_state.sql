-- Private operational state carried by the D1 export. Public publication rows
-- stay in the public database; event IDs/cursors are retained here without a
-- cross-database foreign key.
CREATE TABLE IF NOT EXISTS board_crawl_state (
  root_id TEXT PRIMARY KEY, queue_json TEXT NOT NULL, visited_json TEXT NOT NULL,
  working_json TEXT NOT NULL, snapshot_json TEXT NOT NULL, completed_at TEXT,
  last_attempt_at TEXT NOT NULL, error TEXT
);

CREATE TABLE IF NOT EXISTS external_publication_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, publication_id TEXT NOT NULL,
  content_hash TEXT NOT NULL, change TEXT NOT NULL CHECK(change IN ('created','updated')),
  profile_cursor TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','done','superseded')),
  lease_owner TEXT, lease_until TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_external_publication_events_pending
  ON external_publication_events(status,lease_until,id);

CREATE TABLE IF NOT EXISTS external_event_sources (
  source TEXT PRIMARY KEY CHECK(source IN ('Capacitación Docente','SIME','Padrones y Comunicados','CeNET / INET','INFoD / AulaS-TIC')),
  enabled_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS external_notice_cycle (
  id INTEGER PRIMARY KEY CHECK(id=1), cycle_at TEXT NOT NULL DEFAULT '',
  profile_cursor TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'done' CHECK(status IN ('pending','done')),
  lease_owner TEXT, lease_until TEXT, completed_at TEXT
);
INSERT OR IGNORE INTO external_notice_cycle(id) VALUES (1);

-- Historial acotado de diagnósticos y operaciones administrativas (misma forma que migración D1 0040).
CREATE TABLE IF NOT EXISTS admin_operations (
  id TEXT PRIMARY KEY NOT NULL,
  kind TEXT NOT NULL,
  target TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK(status IN ('running', 'success', 'no_change', 'warning', 'failed')),
  resolved INTEGER NOT NULL DEFAULT 0 CHECK(resolved IN (0, 1)),
  idempotency_key TEXT,
  result_json TEXT NOT NULL DEFAULT '{}' CHECK(length(result_json) <= 16000),
  actor_user_id TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_operations_idempotency
  ON admin_operations(idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_admin_operations_created
  ON admin_operations(created_at DESC);

-- Bloqueo de ejecuciones simultáneas por automatización en el historial administrativo.
CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_operations_active_automation
  ON admin_operations(target)
  WHERE status = 'running' AND kind IN ('trigger_automation_sync', 'retry_automation');
