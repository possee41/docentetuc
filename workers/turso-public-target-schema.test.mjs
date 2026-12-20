import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

test("las migraciones locales Turso crean los destinos públicos incrementales sin tablas de identidad", () => {
  const db = new DatabaseSync(":memory:");
  try {
    for (const migration of ["0001_public_catalog.sql", "0002_full_public_catalog.sql", "0003_public_catalog_source_health.sql", "0004_catalog_transfer_state.sql"]) {
      db.exec(readFileSync(new URL(`../turso/migrations/${migration}`, import.meta.url), "utf8"));
    }
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map(row => row.name));
    for (const table of ["publications", "sync_state", "news_items", "news_sources", "juntas_document_revisions", "juntas_import_checkpoint", "fdci_import_checkpoint_public", "turso_catalog_transfer_state"]) {
      assert.ok(tables.has(table), `missing ${table}`);
    }
    for (const table of tables) assert.doesNotMatch(table, /user|account|session|profile|favorite|agenda/i);
    const fdci = db.prepare("PRAGMA table_info(fdci_import_checkpoint_public)").all().map(row => row.name);
    assert.deepEqual(fdci, ["id", "revision", "cycle", "last_cycle_status", "last_completed_at"]);
    db.prepare("INSERT INTO fdci_import_checkpoint_public VALUES(1,5,2,'OK','2026-12-02T12:00:00Z')").run();
    assert.throws(() => db.prepare("INSERT INTO fdci_import_checkpoint_public VALUES(1,6,3,'OK','now')").run(), /UNIQUE|PRIMARY KEY/i);
    assert.equal(db.prepare("PRAGMA table_info(turso_catalog_transfer_state)").all().length, 10);
  } finally { db.close(); }
});
