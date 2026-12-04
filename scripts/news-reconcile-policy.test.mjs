import test from "node:test";
import assert from "node:assert/strict";
import { compareNewsRows, countNewsSourceOrphans, newsReconcileBudgets } from "./news-reconcile-policy.mjs";

const cloudflare = { runRowsRead: 20_000, readHeadroom: 100_000, writeHeadroom: 10_000 };
const turso = { maxPercent: 75, metrics: [{ name: "rows_read", used: 100, limit: 500_000_000 }] };

test("conciliación respeta el menor entre el presupuesto de corrida, margen acumulado y límite local", () => {
  assert.deepEqual(newsReconcileBudgets(cloudflare, turso, { rowsRead: 85_000, rowsWritten: 0 }),
    { d1Reads: 15_000, tursoReads: 100_000 });
});

test("métricas incompletas y margen consumido bloquean la conciliación", () => {
  assert.throws(() => newsReconcileBudgets(cloudflare, { ...turso, metrics: [] }, { rowsRead: 0, rowsWritten: 0 }), /BUDGET_INVALID/);
  assert.throws(() => newsReconcileBudgets(cloudflare, turso, { rowsRead: 100_000, rowsWritten: 0 }), /BUDGET_EXHAUSTED/);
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
