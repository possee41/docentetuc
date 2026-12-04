-- Preserve migration 0037 and narrow its triggers in a forward-only migration.
-- Run this immediately after 0037 under the protected migration workflow; do
-- not enable any outbox consumer until this migration has completed.
DROP TRIGGER IF EXISTS trg_turso_public_catalog_insert;
DROP TRIGGER IF EXISTS trg_turso_public_catalog_update;
DROP TRIGGER IF EXISTS trg_turso_public_catalog_delete;
DROP TRIGGER IF EXISTS trg_turso_public_junta_revision_insert;
DROP TRIGGER IF EXISTS trg_turso_public_junta_checkpoint_insert;
DROP TRIGGER IF EXISTS trg_turso_public_junta_checkpoint_update;
DROP TRIGGER IF EXISTS trg_turso_public_junta_checkpoint_delete;
DROP TRIGGER IF EXISTS trg_turso_public_sync_state_insert;
DROP TRIGGER IF EXISTS trg_turso_public_sync_state_update;
DROP TRIGGER IF EXISTS trg_turso_public_sync_state_delete;
DROP TRIGGER IF EXISTS trg_turso_public_fdci_checkpoint_update;

CREATE INDEX IF NOT EXISTS idx_turso_public_catalog_outbox_entity_id
  ON turso_public_catalog_outbox(entity_type,id);
