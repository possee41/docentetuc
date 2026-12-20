-- Evita ejecuciones simultáneas de la misma automatización desde Administración.
-- Índice parcial aditivo sobre admin_operations (Turso/SQLite compatible).
CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_operations_active_automation
  ON admin_operations(target)
  WHERE status = 'running' AND kind IN ('trigger_automation_sync', 'retry_automation');
