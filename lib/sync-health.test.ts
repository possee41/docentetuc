import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { publicSyncHealth, simeSyncTimestampColumnsAvailable, syncStateUpdateStatement } from "./sync-health.ts";

test("la respuesta de sincronización tolera la migración pendiente y limita los campos públicos", () => {
  const before = publicSyncHealth([{ source: "SIME", last_successful_sync_at: "2026-10-11", sync_status: "PARTIAL", error_message: "interno" }])[0];
  assert.equal(before.last_official_query_success_at, "2026-10-11");
  assert.equal(before.last_partial_sync_at, null);
  assert.equal("error_message" in before, false);

  const after = publicSyncHealth([{ source: "SIME", last_successful_sync_at: "2026-10-11", last_official_query_success_at: "2026-11-29", last_partial_sync_at: "2026-11-29", sync_status: "PARTIAL" }])[0];
  assert.equal(after.last_official_query_success_at, "2026-11-29");
  assert.equal(after.last_partial_sync_at, "2026-11-29");
});

test("el probe y el writer del cron funcionan antes y después de la migración SIME", async () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE sync_state (source TEXT PRIMARY KEY, synced_at TEXT NOT NULL, item_count INTEGER NOT NULL DEFAULT 0, error TEXT, last_successful_sync_at TEXT, last_content_change_at TEXT, records_created INTEGER NOT NULL DEFAULT 0, records_updated INTEGER NOT NULL DEFAULT 0, records_removed INTEGER NOT NULL DEFAULT 0, records_expired INTEGER NOT NULL DEFAULT 0, sync_status TEXT NOT NULL DEFAULT 'UNKNOWN', error_code TEXT, error_message TEXT, parser_version TEXT NOT NULL DEFAULT '1'); INSERT INTO sync_state(source,synced_at) VALUES ('SIME','before');");
    const adapter = { prepare: (sql: string) => db.prepare(sql) };
    assert.equal(await simeSyncTimestampColumnsAvailable(adapter), false);
    const input = { source: "SIME", status: "PARTIAL", at: "2026-11-29", itemCount: 2, errorMessage: "partial", changedCount: 0, recordsCreated: 2, recordsUpdated: 0, recordsRemoved: 0, recordsExpired: 0, errorCode: "PARTIAL" };
    const before = syncStateUpdateStatement({ ...input, hasSimeTimestampColumns: false });
    db.prepare(before.sql).run(...before.bindings);
    assert.equal(db.prepare("SELECT sync_status,last_successful_sync_at FROM sync_state WHERE source='SIME'").get()!.sync_status, "PARTIAL");

    db.exec("ALTER TABLE sync_state ADD COLUMN last_official_query_success_at TEXT; ALTER TABLE sync_state ADD COLUMN last_partial_sync_at TEXT;");
    assert.equal(await simeSyncTimestampColumnsAvailable(adapter), true);
    const after = syncStateUpdateStatement({ ...input, at: "2026-11-30", hasSimeTimestampColumns: true });
    db.prepare(after.sql).run(...after.bindings);
    const row = db.prepare("SELECT last_official_query_success_at,last_partial_sync_at FROM sync_state WHERE source='SIME'").get()!;
    assert.equal(row.last_official_query_success_at, "2026-11-30");
    assert.equal(row.last_partial_sync_at, "2026-11-30");
  } finally { db.close(); }
});

test("el cron usa el probe y el writer compatibles con el esquema actual", () => {
  const route = readFileSync(new URL("../app/api/sync/route.ts", import.meta.url), "utf8");
  assert.match(route, /simeSyncTimestampColumnsAvailable\(db\)/);
  assert.match(route, /syncStateUpdateStatement\(/);
});

test("ambas APIs usan lectura adaptable y serialización acotada de sync_state", () => {
  for (const file of ["../app/api/app/route.ts", "../app/api/public-app/route.ts"]) {
    const route = readFileSync(new URL(file, import.meta.url), "utf8");
    assert.match(route, /SELECT \* FROM sync_state ORDER BY source/);
    assert.match(route, /publicSyncHealth\(sync\.results\)/);
  }
});
