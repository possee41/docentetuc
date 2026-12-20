import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import receiver from "./news-source-receiver.mjs";
import { NEWS_RETENTION_MS } from "../lib/news-retention.ts";

const NOW = new Date("2026-12-19T12:00:00.000Z");
const CUTOFF = new Date(NOW.getTime() - NEWS_RETENTION_MS).toISOString();

function fixture() {
  const raw = new DatabaseSync(":memory:");
  raw.exec(`PRAGMA foreign_keys=ON; CREATE TABLE "user"(id TEXT PRIMARY KEY);`);
  raw.exec(readFileSync(new URL("../turso/private-migrations/0003_private_news_editorial.sql", import.meta.url), "utf8"));
  const database = {
    prepare(sql) {
      let args = [];
      const statement = {
        bind(...values) { args = values; return statement; },
        first: async () => raw.prepare(sql).get(...args) ?? null,
        all: async () => ({ results: raw.prepare(sql).all(...args) }),
        run: async () => ({ meta: { changes: Number(raw.prepare(sql).run(...args).changes) } }),
        runSync: () => ({ meta: { changes: Number(raw.prepare(sql).run(...args).changes) } }),
      };
      return statement;
    },
    async batch(statements) {
      raw.exec("BEGIN");
      try {
        const results = statements.map((statement) => statement.runSync());
        raw.exec("COMMIT"); return results;
      } catch (error) { raw.exec("ROLLBACK"); throw error; }
    },
  };
  return { raw, database };
}

function addItem(raw, id, sourcePublishedAt) {
  const stamp = NOW.toISOString();
  raw.prepare(`INSERT INTO news_items(id,status,editorial_title,editorial_summary,topic,relevance,published_at,created_at,updated_at)
    VALUES(?,'published',?,'Resumen editorial sintético','Educación','informativa',?,?,?)`)
    .run(id, `Nota ${id}`, stamp, stamp, stamp);
  raw.prepare(`INSERT INTO news_sources(id,news_item_id,source_name,source_title,url,normalized_url,source_type,is_primary,source_published_at,created_at)
    VALUES(?,?,?,?,?,?, 'official',1,?,?)`)
    .run(`source-${id}`, id, "Organismo sintético", `Nota ${id}`, `https://example.invalid/${id}`, `https://example.invalid/${id}`, sourcePublishedAt, stamp);
}

test("el cierre de estado del receptor purga noticias de más de 48 h automáticamente", async () => {
  const { raw, database } = fixture();
  try {
    addItem(raw, "old", new Date(Date.parse(CUTOFF) - 1).toISOString());
    addItem(raw, "fresh", CUTOFF);
    raw.exec("DELETE FROM turso_public_catalog_outbox");
    const response = await receiver.fetch(new Request("https://worker.invalid/api/internal/news-discovery", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "status", status: "success", observedAt: NOW.toISOString(), sources: [], pendingCandidates: 0 }),
    }), { AUTH_DATABASE_BACKEND: "d1", DB: database });
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.status, "OK");
    assert.equal(body.retention.cutoff, CUTOFF);
    assert.equal(body.retention.deletedItems, 1);
    assert.deepEqual(raw.prepare("SELECT id FROM news_items ORDER BY id").all().map((row) => row.id), ["fresh"]);
    assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM news_sources WHERE news_item_id='old'").get().n, 0);
    const status = raw.prepare("SELECT last_attempt_at,last_successful_at,status,pending_candidates FROM news_sync_status WHERE id=1").get();
    assert.equal(status.last_attempt_at, NOW.toISOString());
    assert.equal(status.last_successful_at, NOW.toISOString());
    assert.equal(status.status, "success");
    assert.equal(status.pending_candidates, 0);
    const events = raw.prepare("SELECT entity_type,entity_id,operation FROM turso_public_catalog_outbox WHERE operation='delete' ORDER BY id").all()
      .map((row) => `${row.entity_type}:${row.entity_id}:${row.operation}`).sort();
    assert.deepEqual(events, ["news_item:old:delete", "news_source:source-old:delete"].sort());
  } finally { raw.close(); }
});

test("el receptor rechaza estado inválido sin ejecutar la purga", async () => {
  const { raw, database } = fixture();
  try {
    addItem(raw, "old", new Date(Date.parse(CUTOFF) - 1).toISOString());
    const response = await receiver.fetch(new Request("https://worker.invalid/api/internal/news-discovery", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "status", status: "invented", observedAt: "invalid", sources: [], pendingCandidates: -1 }),
    }), { AUTH_DATABASE_BACKEND: "d1", DB: database });
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: "INVALID_STATUS" });
    assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM news_items").get().n, 1);
  } finally { raw.close(); }
});


test("un error de purga se registra como fallo y nunca como sincronización exitosa", async () => {
  const { raw, database } = fixture();
  try {
    addItem(raw, "old", new Date(Date.parse(CUTOFF) - 1).toISOString());
    raw.prepare("INSERT INTO news_sync_status(id,last_attempt_at,last_successful_at,status,sources_json,pending_candidates,updated_at) VALUES(1,?,?,'success','[]',0,?)")
      .run("2026-12-18T10:00:00.000Z", "2026-12-18T10:00:00.000Z", "2026-12-18T10:00:00.000Z");
    const failing = { ...database, async batch() { throw new Error("DELETE_FAILED"); } };
    const response = await receiver.fetch(new Request("https://worker.invalid/api/internal/news-discovery", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: "status", status: "success", observedAt: NOW.toISOString(), sources: [], pendingCandidates: 0 }),
    }), { AUTH_DATABASE_BACKEND: "d1", DB: failing });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "NEWS_RETENTION_FAILED" });
    const status = raw.prepare("SELECT last_attempt_at,last_successful_at,status FROM news_sync_status WHERE id=1").get();
    assert.equal(status.status, "failed");
    assert.equal(status.last_attempt_at, NOW.toISOString());
    assert.equal(status.last_successful_at, "2026-12-18T10:00:00.000Z");
    assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM news_items").get().n, 1);
  } finally { raw.close(); }
});
