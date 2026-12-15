-- Historial acotado de diagnósticos y operaciones administrativas.
-- Aditiva: no modifica tablas existentes, automatizaciones ni datos productivos.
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
