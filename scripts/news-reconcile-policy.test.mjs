import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { compareNewsRows, countNewsSourceOrphans, newsReconcileBudgets, NEWS_OUTBOX_WATERMARK_QUERY } from "./news-reconcile-policy.mjs";

const cloudflare = { runRowsRead: 20_000, readHeadroom: 100_000, writeHeadroom: 10_000 };
const turso = { maxPercent: 75, metrics: [{ name: "rows_read", used: 100, limit: 500_000_000 }] };

test("conciliación respeta el menor entre el presupuesto de corrida, margen acumulado y límite local", () => {
  assert.deepEqual(newsReconcileBudgets(cloudflare, turso, { rowsRead: 85_000, rowsWritten: 0, tursoRowsReserved: 0 }),
    { d1Reads: 15_000, tursoReads: 100_000 });
});

test("métricas incompletas y margen consumido bloquean la conciliación", () => {
  assert.throws(() => newsReconcileBudgets(cloudflare, { ...turso, metrics: [] }, { rowsRead: 0, rowsWritten: 0, tursoRowsReserved: 0 }), /BUDGET_INVALID/);
  assert.throws(() => newsReconcileBudgets(cloudflare, turso, { rowsRead: 100_000, rowsWritten: 0, tursoRowsReserved: 0 }), /BUDGET_EXHAUSTED/);
  assert.throws(() => newsReconcileBudgets(cloudflare, turso, { rowsRead: 0, rowsWritten: 0, tursoRowsReserved: 375_000_000 }), /BUDGET_EXHAUSTED/);
});

test("los huérfanos se calculan por la relación news_item_id", () => {
  assert.equal(countNewsSourceOrphans([
    { news_item_id: "n1" }, { news_item_id: "n2" }, { news_item_id: "missing" },
  ], new Set(["n1", "n2"])), 1);
});

test("la conciliación distingue IDs faltantes, sobrantes y contenido con hash distinto", () => {
  assert.deepEqual(compareNewsRows(new Map([["a", "h1"], ["b", "h2"]]),
    new Map([["a", "changed"], ["c", "h3"]])),
  { missing: ["b"], extra: ["c"], contentHashMismatches: ["a"] });
});

test("el probe del outbox usa una búsqueda limitada y detecta cola pendiente", () => {
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("CREATE TABLE turso_public_catalog_outbox(id INTEGER PRIMARY KEY AUTOINCREMENT,entity_type TEXT)");
    assert.deepEqual({ ...db.prepare(NEWS_OUTBOX_WATERMARK_QUERY).get() }, { watermark: 0, pending: null });
    db.prepare("INSERT INTO turso_public_catalog_outbox(entity_type) VALUES (?)").run("news_item");
    assert.deepEqual({ ...db.prepare(NEWS_OUTBOX_WATERMARK_QUERY).get() }, { watermark: 1, pending: 1 });
    assert.match(NEWS_OUTBOX_WATERMARK_QUERY, /sqlite_sequence/);
    assert.match(NEWS_OUTBOX_WATERMARK_QUERY, /entity_type,id LIMIT 1/);
    assert.doesNotMatch(NEWS_OUTBOX_WATERMARK_QUERY, /COUNT\s*\(/i);
    db.prepare("DELETE FROM turso_public_catalog_outbox").run();
    assert.equal(db.prepare(NEWS_OUTBOX_WATERMARK_QUERY).get().watermark, 1);
    db.prepare("INSERT INTO turso_public_catalog_outbox(entity_type) VALUES (?)").run("publication");
    assert.equal(db.prepare(NEWS_OUTBOX_WATERMARK_QUERY).get().pending, null);
    db.prepare("DELETE FROM turso_public_catalog_outbox").run();
    assert.equal(db.prepare(NEWS_OUTBOX_WATERMARK_QUERY).get().watermark, 2);
  } finally { db.close(); }
});
