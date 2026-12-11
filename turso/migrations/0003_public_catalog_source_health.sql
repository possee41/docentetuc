-- Safe public freshness summary only; the active cursor, lease, failures and
-- internal error code stay in D1.
CREATE TABLE IF NOT EXISTS fdci_import_checkpoint_public (
  id INTEGER PRIMARY KEY CHECK(id=1),
  revision INTEGER NOT NULL CHECK(revision>=0),
  cycle INTEGER NOT NULL CHECK(cycle>=1),
  last_cycle_status TEXT NOT NULL CHECK(last_cycle_status IN ('OK','PARTIAL')),
  last_completed_at TEXT
);
