import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

const columns = `id TEXT PRIMARY KEY,source TEXT,external_id TEXT,kind TEXT,category TEXT,title TEXT,summary TEXT,level TEXT,area TEXT,junta TEXT,location TEXT,shift TEXT,character TEXT,starts_at TEXT,ends_at TEXT,status TEXT,official_url TEXT,content_hash TEXT,source_updated_at TEXT,first_seen_at TEXT,updated_at TEXT,metadata TEXT,circuit TEXT,source_circuit_raw TEXT,circuit_inference_source TEXT,last_seen_at TEXT,last_changed_at TEXT,source_published_at TEXT,registration_open_at TEXT,registration_close_at TEXT,expires_at TEXT,source_status TEXT,normalized_status TEXT,removed_at TEXT,circuit_confidence REAL`;

test("D1 outbox triggers publish stable public IDs and tombstones in the source transaction", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE publications(${columns});`);
    db.exec(readFileSync(new URL("../migrations/0036_turso_public_catalog_outbox.sql", import.meta.url), "utf8"));
    const insert = db.prepare(`INSERT INTO publications(id,source,kind,category,title,content_hash,metadata,removed_at)
      VALUES(?,?,?,?,?,?,?,NULL)`);
    insert.run("sime:1", "SIME", "vacante", "SIME", "Vacante sintética", "a", "{}");
    let events = db.prepare("SELECT * FROM turso_public_catalog_outbox ORDER BY id").all();
    assert.equal(events.length, 1);
    assert.equal(events[0].entity_id, "sime:1");
    assert.equal(events[0].operation, "upsert");
    assert.equal(JSON.parse(events[0].payload_json).id, "sime:1");

    db.prepare("UPDATE publications SET content_hash='b',title='Vacante actualizada' WHERE id='sime:1'").run();
    db.prepare("UPDATE publications SET removed_at='2026-12-02' WHERE id='sime:1'").run();
    events = db.prepare("SELECT * FROM turso_public_catalog_outbox ORDER BY id").all();
    assert.deepEqual(events.map(row => row.operation), ["upsert", "upsert", "delete"]);
    assert.equal(events.at(-1).payload_json, null);

    insert.run("private:1", "private", "private", "private", "Private synthetic", "a", "{}");
    insert.run("official:1", "SIME", "vacante", "SIME", "Official canonical", "a", JSON.stringify({ official: { canonicalId: "x" } }));
    assert.equal(db.prepare("SELECT COUNT(*) count FROM turso_public_catalog_outbox").get().count, 3);
  } finally { db.close(); }
});
