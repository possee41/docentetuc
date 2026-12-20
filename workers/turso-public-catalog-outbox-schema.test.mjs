import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { NEWS_OUTBOX_WATERMARK_QUERY } from "../scripts/news-reconcile-policy.mjs";

const columns = `id TEXT PRIMARY KEY,source TEXT,external_id TEXT,kind TEXT,category TEXT,title TEXT,summary TEXT,level TEXT,area TEXT,junta TEXT,location TEXT,shift TEXT,character TEXT,starts_at TEXT,ends_at TEXT,status TEXT,official_url TEXT,content_hash TEXT,source_updated_at TEXT,first_seen_at TEXT,updated_at TEXT,metadata TEXT,circuit TEXT,source_circuit_raw TEXT,circuit_inference_source TEXT,last_seen_at TEXT,last_changed_at TEXT,source_published_at TEXT,registration_open_at TEXT,registration_close_at TEXT,expires_at TEXT,source_status TEXT,normalized_status TEXT,removed_at TEXT,circuit_confidence REAL`;

test("D1 news outbox emits public stable IDs and tombstones without queueing other catalogs", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec(`CREATE TABLE publications(${columns});
      CREATE TABLE news_items(id TEXT PRIMARY KEY,origin_publication_id TEXT,status TEXT,editorial_title TEXT,editorial_summary TEXT,editorial_body TEXT,topic TEXT,relevance TEXT,featured INTEGER,valid_from TEXT,valid_until TEXT,published_at TEXT,replaced_by_news_id TEXT,hero_image_url TEXT,hero_image_alt TEXT,hero_image_credit TEXT,hero_image_source_url TEXT,hero_image_rights_note TEXT,hero_image_rights_url TEXT,created_at TEXT,updated_at TEXT,created_by_user_id TEXT,approved_by_user_id TEXT);
      CREATE TABLE news_sources(id TEXT PRIMARY KEY,news_item_id TEXT,publication_id TEXT,source_name TEXT,source_title TEXT,url TEXT,normalized_url TEXT,source_type TEXT,is_primary INTEGER,position INTEGER,source_published_at TEXT,created_at TEXT);
      CREATE TABLE juntas_document_revisions(revision_id INTEGER PRIMARY KEY,publication_id TEXT,content_hash TEXT,recorded_at TEXT,snapshot_json TEXT);
      CREATE TABLE juntas_import_checkpoint(root_id TEXT PRIMARY KEY,category TEXT,state_json TEXT,status TEXT,last_attempt_at TEXT,last_success_at TEXT,error_code TEXT,lease_owner TEXT,lease_until TEXT);
      CREATE TABLE fdci_import_checkpoint(id INTEGER PRIMARY KEY,revision INTEGER,cycle INTEGER,after_key TEXT,upper_key TEXT,failures INTEGER,last_error_code TEXT,last_cycle_status TEXT,last_completed_at TEXT);
      CREATE TABLE sync_state(source TEXT PRIMARY KEY,synced_at TEXT,last_attempt_at TEXT,last_successful_sync_at TEXT,sync_status TEXT,error_code TEXT,error_message TEXT);`);
    const migration37=readFileSync(new URL("../migrations/0037_turso_public_catalog_outbox.sql", import.meta.url), "utf8").replace(/\r\n/g,"\n");
    const migration38=readFileSync(new URL("../migrations/0038_turso_catalog_transfer_state.sql", import.meta.url), "utf8");
    const migration39=readFileSync(new URL("../migrations/0039_turso_news_outbox_only.sql", import.meta.url), "utf8");
    assert.equal(createHash("sha256").update(migration37).digest("hex"),"b21ce2a0d66fa2fdfedf080063cbb1da43326ba89ba8295d83185740f23bf5a7");
    assert.doesNotMatch(migration39,/DROP\s+TABLE|DELETE\s+FROM/i);
    db.exec(migration37);
    db.exec(migration38);
    db.exec(migration39);
    const watermarkPlan=db.prepare(`EXPLAIN QUERY PLAN ${NEWS_OUTBOX_WATERMARK_QUERY}`).all().map(row=>row.detail).join(" ");
    assert.match(watermarkPlan,/idx_turso_public_catalog_outbox_entity_id/);
    const insert = db.prepare(`INSERT INTO publications(id,source,kind,category,title,content_hash,metadata,removed_at)
      VALUES(?,?,?,?,?,?,?,NULL)`);
    insert.run("sime:1", "SIME", "vacante", "SIME", "Vacante sintética", "a", "{}");
    let events = db.prepare("SELECT * FROM turso_public_catalog_outbox ORDER BY id").all();
    assert.equal(events.length, 0);

    db.prepare("UPDATE publications SET content_hash='b',title='Vacante actualizada' WHERE id='sime:1'").run();
    db.prepare("UPDATE publications SET removed_at='2026-12-02' WHERE id='sime:1'").run();
    events = db.prepare("SELECT * FROM turso_public_catalog_outbox ORDER BY id").all();
    assert.equal(events.length, 0);

    insert.run("private:1", "private", "private", "private", "Private synthetic", "a", "{}");
    insert.run("official:1", "SIME", "vacante", "SIME", "Official canonical", "a", JSON.stringify({ official: { canonicalId: "x" } }));
    db.prepare(`INSERT INTO news_items(id,status,editorial_title,editorial_summary,published_at,created_at,updated_at,created_by_user_id)
      VALUES('news:1','candidate','Private candidate','Hidden',NULL,'now','now','user-secret')`).run();
    db.prepare("UPDATE news_items SET status='published',published_at='2026-12-02',editorial_title='Public story' WHERE id='news:1'").run();
    db.prepare(`INSERT INTO news_sources(id,news_item_id,source_name,source_title,url,normalized_url,source_type,is_primary,position,created_at)
      VALUES('source:1','news:1','Ministerio','Public source','https://example.gov/noticia','https://example.gov/noticia','official',1,0,'now')`).run();
    db.prepare("DELETE FROM news_items WHERE id='news:1'").run();
    db.prepare("INSERT INTO juntas_import_checkpoint(root_id,category,state_json,status,last_attempt_at,last_success_at,lease_owner) VALUES('pad-primaria','Padrones','{\"private_cursor\":\"secret\"}','PARTIAL','now',NULL,'lease-secret')").run();
    db.prepare("UPDATE juntas_import_checkpoint SET lease_owner='new-lease' WHERE root_id='pad-primaria'").run();
    db.prepare("UPDATE juntas_import_checkpoint SET status='OK',last_success_at='now' WHERE root_id='pad-primaria'").run();
    db.prepare("INSERT INTO sync_state(source,synced_at,sync_status,error_message) VALUES('SIME','','PARTIAL','private error')").run();
    db.prepare("INSERT INTO fdci_import_checkpoint(id,revision,cycle,after_key,upper_key,failures) VALUES(1,0,1,'private-cursor','private-upper',0)").run();
    db.prepare("UPDATE fdci_import_checkpoint SET revision=2,last_cycle_status='OK',last_completed_at='now',last_error_code='PRIVATE' WHERE id=1").run();
    db.prepare("DELETE FROM juntas_import_checkpoint WHERE root_id='pad-primaria'").run();
    db.prepare("DELETE FROM sync_state WHERE source='SIME'").run();
    const allEvents = db.prepare("SELECT entity_type,entity_id,operation,payload_json FROM turso_public_catalog_outbox ORDER BY id").all();
    assert.deepEqual(allEvents.map(row => [row.entity_type,row.entity_id,row.operation]), [
      ["news_item","news:1","upsert"],["news_source","source:1","upsert"],
      ["news_source","source:1","delete"],["news_item","news:1","delete"],
    ]);
  } finally { db.close(); }
});
