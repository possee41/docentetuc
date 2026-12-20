import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { buildSimeReconciliationQueries, SIME_RECONCILE_QUERY_MAX_IDS } from "../scripts/sime-reconciliation-query.mjs";

test("reconciliation SQL is read-only, exact-key, index-forced, and capped at 50 IDs", () => {
  const ids = Array.from({ length: 113 }, (_, index) => `sime:${1000 + index}`);
  const batches = buildSimeReconciliationQueries(ids);
  assert.deepEqual(batches.map(batch => batch.count), [50, 50, 13]);
  assert.ok(batches.every(batch => batch.count <= SIME_RECONCILE_QUERY_MAX_IDS));
  assert.deepEqual(batches.flatMap(batch => batch.ids), ids);
  for (const batch of batches) {
    assert.match(batch.sql, /^SELECT /u);
    assert.match(batch.sql, /INDEXED BY idx_publications_source_external/u);
    assert.match(batch.sql, /WHERE source='SIME' AND external_id IN \(/u);
    assert.doesNotMatch(batch.sql, /\b(?:WITH|INSERT|UPDATE|DELETE|DROP|ALTER|COUNT)\b/iu);
  }

  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE publications(id TEXT,external_id TEXT,source TEXT,kind TEXT,category TEXT,title TEXT,summary TEXT,level TEXT,area TEXT,junta TEXT,location TEXT,shift TEXT,character TEXT,starts_at TEXT,ends_at TEXT,status TEXT,official_url TEXT,metadata TEXT,content_hash TEXT,normalized_status TEXT,removed_at TEXT); CREATE INDEX idx_publications_source_external ON publications(source,external_id)");
  const insert = db.prepare("INSERT INTO publications(id,external_id,source,kind,category,title,summary,level,area,junta,location,shift,character,starts_at,ends_at,status,official_url,metadata,content_hash,normalized_status,removed_at) VALUES(?,?,?,'vacante','','','','','','','','','','','','','','','','','')");
  for (const id of ids.slice(0, 60)) insert.run(id, id.slice("sime:".length), "SIME");
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${batches[0].sql}`).all() as { detail: string }[];
  assert.ok(plan.some(row => row.detail.includes("idx_publications_source_external")), JSON.stringify(plan));
  const rows = db.prepare(batches[0].sql).all() as { id: string }[];
  assert.equal(rows.length, 50);
  assert.throws(() => buildSimeReconciliationQueries([]), /SIME_RECONCILE_IDS_INVALID/u);
  assert.throws(() => buildSimeReconciliationQueries(["sime:1", "sime:1"]), /SIME_RECONCILE_IDS_DUPLICATED/u);
  assert.throws(() => buildSimeReconciliationQueries(["sime:1; DROP TABLE publications"]), /SIME_RECONCILE_IDS_INVALID/u);
  db.close();
});
