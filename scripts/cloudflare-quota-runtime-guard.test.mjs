import test from "node:test";
import assert from "node:assert/strict";
import { assertBoundDirectD1Query, createQuotaGuardedFetch } from "./cloudflare-quota-runtime-guard.mjs";

const env = overrides => ({ D1_RUNTIME_MAX_ROWS_READ: "10000", D1_RUNTIME_MAX_ROWS_WRITTEN: "1000",
  WORKER_RUNTIME_MAX_REQUESTS: "50", D1_RUNTIME_MAX_ROWS_PER_REQUEST: "5000",
  D1_RUNTIME_MAX_WRITES_PER_REQUEST: "100", ...overrides });
const url = "https://docentetuc-sources-1-2.possee41.workers.dev/api/internal/public-source-import/cenet";

test("cuenta métricas D1 por respuesta y bloquea al alcanzar el presupuesto previo", async () => {
  let calls = 0;
  const guard = createQuotaGuardedFetch(async () => { calls++; return Response.json({ ok: true, rowsRead: 4000, rowsWritten: 1 }); }, env());
  const request = { method: "POST", body: JSON.stringify({ mode: "batch", items: [{}] }) };
  await guard.fetch(url, request);
  assert.deepEqual(guard.metrics(), { workerRequests: 1, rowsRead: 4000, rowsWritten: 1 });
  await guard.fetch(url, request);
  assert.deepEqual(guard.metrics(), { workerRequests: 2, rowsRead: 8000, rowsWritten: 2 });
  await assert.rejects(guard.fetch(url, request), /D1_RUNTIME_BUDGET_EXHAUSTED/);
  assert.equal(calls, 2);
});

test("bloquea ACKs sin métricas, respuestas demasiado costosas y valores no configurados", async () => {
  const request = { method: "POST", body: JSON.stringify({ mode: "batch", items: [{}] }) };
  const missing = createQuotaGuardedFetch(async () => Response.json({ ok: true }), env());
  await assert.rejects(missing.fetch(url, request), /D1_GUARD_METRICS_MISSING/);
  const tooLarge = createQuotaGuardedFetch(async () => Response.json({ ok: true, rowsRead: 5001, rowsWritten: 1 }), env());
  await assert.rejects(tooLarge.fetch(url, request), /D1_GUARD_SINGLE_REQUEST_LIMIT_EXCEEDED/);
  assert.throws(() => createQuotaGuardedFetch(fetch, env({ D1_RUNTIME_MAX_ROWS_READ: "" })), /D1_RUNTIME_MAX_ROWS_READ_REQUIRED/);
});

test("News queda acotado a cinco candidatos y cuenta cada llamada interna", async () => {
  const guard = createQuotaGuardedFetch(async () => Response.json({ status: "OK" }), env());
  const news = "https://docentetuc-news.possee41.workers.dev/api/internal/news-discovery";
  await guard.fetch(news, { method: "POST", body: JSON.stringify({ articles: [{}], maxCandidates: 1 }) });
  assert.deepEqual(guard.metrics(), { workerRequests: 1, rowsRead: 1000, rowsWritten: 100 });
  await assert.rejects(guard.fetch(news, { method: "POST", body: JSON.stringify({ articles: Array(2).fill({}), maxCandidates: 2 }) }), /D1_GUARD_NEWS_BATCH_INVALID/);
});

test("aplica el mismo techo a las respuestas de Cloudflare D1 REST", async () => {
  const guard = createQuotaGuardedFetch(async () => Response.json({ success: true,
    result: [{ success: true, results: [], meta: { rows_read: 12, rows_written: 1, changes: 1 } }] }), env());
  const d1 = "https://api.cloudflare.com/client/v4/accounts/6bbc3dae7e111660f0c835677ceffb69/d1/database/baaf5886-0123-4948-96da-aa7106424549/query";
  await guard.fetch(d1, { method: "POST", body: JSON.stringify({ sql: "SELECT id FROM publications WHERE id = ? LIMIT 1", params: ["doc:1"] }) });
  assert.deepEqual(guard.metrics(), { workerRequests: 0, rowsRead: 12, rowsWritten: 1 });
});

test("rechaza consultas REST sin selector acotado antes de llamar a Cloudflare", async () => {
  let calls = 0;
  const guard = createQuotaGuardedFetch(async () => { calls++; return Response.json({}); }, env());
  const d1 = "https://api.cloudflare.com/client/v4/accounts/6bbc3dae7e111660f0c835677ceffb69/d1/database/baaf5886-0123-4948-96da-aa7106424549/query";
  await assert.rejects(guard.fetch(d1, { method: "POST", body: JSON.stringify({ sql: "SELECT * FROM publications", params: [] }) }), /D1_GUARD_QUERY_UNBOUNDED/);
  assert.equal(calls, 0);
  assert.doesNotThrow(() => assertBoundDirectD1Query("SELECT id FROM publications WHERE id>? ORDER BY id LIMIT 100"));
  assert.doesNotThrow(() => assertBoundDirectD1Query("SELECT root_id,category FROM juntas_import_checkpoint ORDER BY root_id"));
  assert.throws(() => assertBoundDirectD1Query("SELECT id FROM training_reminders WHERE notified=0 ORDER BY remind_at LIMIT 25"), /D1_GUARD_QUERY_UNBOUNDED/);
});
