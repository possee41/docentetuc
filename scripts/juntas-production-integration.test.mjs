import assert from "node:assert/strict";
import test from "node:test";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { runJuntasCheckpoint } from "./import-juntas-checkpoint.mjs";
import { juntasProductionConfig, runJuntasProduction, JUNTAS_PRODUCTION_ORIGIN } from "./juntas-production.mjs";

const root = ["pad-test", "Padrones", "Inicial y Primaria",
  "https://drive.google.com/drive/folders/123456789012345678901234567890?resourcekey=0-synthetic"];
const docRoot = ["com-test", "Comunicados", "Inicial y Primaria",
  "https://docs.google.com/document/d/345678901234567890123456789012/edit"];
const key = "synthetic_drive_key_1234567890";
const now = new Date("2026-10-25T12:00:00Z");

function isolatedD1() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(`CREATE TABLE publications (
    id TEXT PRIMARY KEY, source TEXT NOT NULL, external_id TEXT NOT NULL, kind TEXT NOT NULL,
    category TEXT NOT NULL, title TEXT NOT NULL, summary TEXT NOT NULL DEFAULT '', level TEXT NOT NULL DEFAULT '',
    area TEXT NOT NULL DEFAULT '', junta TEXT NOT NULL DEFAULT '', location TEXT NOT NULL DEFAULT '',
    shift TEXT NOT NULL DEFAULT '', character TEXT NOT NULL DEFAULT '', starts_at TEXT, ends_at TEXT,
    status TEXT NOT NULL, official_url TEXT NOT NULL, metadata TEXT NOT NULL, content_hash TEXT NOT NULL,
    source_updated_at TEXT, source_published_at TEXT, registration_open_at TEXT, registration_close_at TEXT,
    expires_at TEXT, source_status TEXT NOT NULL DEFAULT 'UNKNOWN', normalized_status TEXT NOT NULL DEFAULT 'UNKNOWN',
    removed_at TEXT, last_seen_at TEXT NOT NULL DEFAULT '', last_changed_at TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP);
    CREATE TABLE sync_state(source TEXT PRIMARY KEY,synced_at TEXT NOT NULL DEFAULT '',item_count INTEGER NOT NULL DEFAULT 0,
      sync_status TEXT NOT NULL DEFAULT 'UNKNOWN',last_attempt_at TEXT,last_successful_sync_at TEXT,error_code TEXT);
    CREATE TABLE juntas_import_checkpoint(root_id TEXT PRIMARY KEY,category TEXT NOT NULL,state_json TEXT NOT NULL CHECK (json_valid(state_json)),
      status TEXT NOT NULL CHECK(status IN ('PARTIAL','OK')),last_attempt_at TEXT,last_success_at TEXT,error_code TEXT,lease_owner TEXT,lease_until TEXT);
    CREATE TABLE juntas_import_applied(root_id TEXT NOT NULL,file_id TEXT NOT NULL,signature TEXT NOT NULL,PRIMARY KEY(root_id,file_id));`);
  const metrics = { queries: 0, rowsRead: 0, rowsWritten: 0 };
  const prepare = (sql) => ({ bind: (...values) => ({
    all: async () => { metrics.queries++; const results = sqlite.prepare(sql).all(...values);
      metrics.rowsRead += results.length; return { results, meta: { rows_read: results.length } }; },
    first: async () => { metrics.queries++; const row = sqlite.prepare(sql).get(...values) || null;
      metrics.rowsRead += Number(Boolean(row)); return row; },
    run: async () => { metrics.queries++; const result = sqlite.prepare(sql).run(...values);
      metrics.rowsWritten += Number(result.changes); return { meta: { changes: Number(result.changes), rows_written: Number(result.changes) } }; },
  }) });
  const db = { prepare, metrics: () => ({ ...metrics }), batch: async (statements) => {
    sqlite.exec("BEGIN");
    try { const results = []; for (const statement of statements) results.push(await statement.run()); sqlite.exec("COMMIT"); return results; }
    catch (error) { sqlite.exec("ROLLBACK"); throw error; }
  } };
  return { sqlite, db };
}

const notice = "COMUNICADO\n24/10/2026\nACTO DE DESIGNACIÓN\nFECHA DE DESIGNACIÓN: 27/10/2026 09:00\nLUGAR: Escuela Central";
const streamResponse = (chunks, delayMs) => {
  const encoder = new TextEncoder();
  let index = 0;
  return new Response(new ReadableStream({
    async pull(controller) {
      if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
      if (index < chunks.length) controller.enqueue(encoder.encode(chunks[index++]));
      else controller.close();
    },
  }));
};

test("documento grande con flujo continuo supera la ventana total sin falso timeout y registra progreso", async () => {
  const h = isolatedD1();
  try {
    const chunks = [notice.slice(0, 20), notice.slice(20, 45), notice.slice(45, 70), notice.slice(70)];
    const options = { db: h.db, now, sources: [docRoot], maxRequests: 2, maxPublicationWrites: 5,
      documentTimeoutMs: 1000, maxSteps: 4, sourceFetch: async () => streamResponse(chunks, 300) };
    const started = Date.now();
    const result = await runJuntasCheckpoint(options);
    assert.ok(Date.now() - started >= 1100, "la transferencia superó el límite total de 1 s");
    assert.ok(result.created >= 2);
    const row = h.sqlite.prepare("SELECT status,error_code,state_json,lease_owner FROM juntas_import_checkpoint WHERE root_id='com-test'").get();
    assert.equal(row.status, "OK");
    assert.equal(row.error_code, null);
    assert.equal(row.lease_owner, null);
    assert.ok(JSON.parse(row.state_json).lastProgressAt, "el checkpoint registra el avance real");
  } finally { h.sqlite.close(); }
});

test("documento estancado falla por inactividad con JUNTAS_SOURCE_TIMEOUT sin ocultar progreso previo", async () => {
  const h = isolatedD1();
  try {
    const first = { db: h.db, now, sources: [docRoot], maxRequests: 2, maxPublicationWrites: 1,
      documentTimeoutMs: 1000, maxSteps: 4, sourceFetch: async () => new Response(notice) };
    const partial = await runJuntasCheckpoint(first);
    assert.equal(partial.completed, false);
    const before = JSON.parse(h.sqlite.prepare("SELECT state_json FROM juntas_import_checkpoint WHERE root_id='com-test'").get().state_json);
    assert.ok(before.lastProgressAt);
    const encoder = new TextEncoder();
    const stalled = { ...first, now: new Date(now.getTime() + 60_000),
      sourceFetch: async () => new Response(new ReadableStream({
        start(controller) { controller.enqueue(encoder.encode("COMUNICADO\n24/10/2026\n")); }, cancel() {},
      })) };
    const result = await runJuntasCheckpoint(stalled);
    assert.deepEqual(result.failures.map((item) => item.code), ["JUNTAS_SOURCE_TIMEOUT"]);
    const row = h.sqlite.prepare("SELECT status,error_code,state_json,lease_owner,lease_until FROM juntas_import_checkpoint WHERE root_id='com-test'").get();
    assert.equal(row.status, "PARTIAL");
    assert.equal(row.error_code, "JUNTAS_SOURCE_TIMEOUT");
    assert.equal(row.lease_owner, null);
    assert.equal(row.lease_until, null);
    const after = JSON.parse(row.state_json);
    assert.equal(after.docIndex, before.docIndex);
    assert.equal(after.lastProgressAt, before.lastProgressAt, "un intento fallido no simula progreso");
  } finally { h.sqlite.close(); }
});

test("tope absoluto ligado al lease corta un flujo interminable sin perder el lease ni el checkpoint", async () => {
  const h = isolatedD1();
  try {
    let calls = 0;
    const clock = () => { calls += 1; return new Date(now.getTime() + (calls === 1 ? 0 : 100_000)); };
    const sourceFetch = async () => streamResponse(Array(40).fill("a"), 200);
    const started = Date.now();
    const result = await runJuntasCheckpoint({ db: h.db, now, clock, sources: [docRoot], maxRequests: 2,
      maxPublicationWrites: 5, documentTimeoutMs: 1000, maxSteps: 4, sourceFetch });
    assert.ok(Date.now() - started < 2600, "el tope absoluto debe cortar antes de iterar indefinidamente");
    assert.deepEqual(result.failures.map((item) => item.code), ["JUNTAS_SOURCE_TIMEOUT"]);
    const row = h.sqlite.prepare("SELECT status,error_code,lease_owner,lease_until FROM juntas_import_checkpoint WHERE root_id='com-test'").get();
    assert.equal(row.status, "PARTIAL");
    assert.equal(row.error_code, "JUNTAS_SOURCE_TIMEOUT");
    assert.equal(row.lease_owner, null);
    assert.equal(row.lease_until, null);
  } finally { h.sqlite.close(); }
});

test("documento que supera 2 MB falla durante el streaming con formato inválido y libera el lease", async () => {
  const h = isolatedD1();
  try {
    const big = "x".repeat(2_100_000);
    const result = await runJuntasCheckpoint({ db: h.db, now, sources: [docRoot], maxRequests: 2,
      maxPublicationWrites: 5, documentTimeoutMs: 1000, maxSteps: 4, sourceFetch: async () => new Response(big) });
    assert.deepEqual(result.failures.map((item) => item.code), ["JUNTAS_DOCUMENT_FORMAT_INVALID"]);
    const row = h.sqlite.prepare("SELECT status,error_code,lease_owner FROM juntas_import_checkpoint WHERE root_id='com-test'").get();
    assert.equal(row.status, "PARTIAL");
    assert.equal(row.error_code, "JUNTAS_DOCUMENT_FORMAT_INVALID");
    assert.equal(row.lease_owner, null);
  } finally { h.sqlite.close(); }
});

test("vencimiento de ventana conserva progreso parcial y permite continuar sin duplicados", async () => {
  const h = isolatedD1();
  try {
    const first = await runJuntasCheckpoint({ db: h.db, now, sources: [docRoot], maxRequests: 2,
      maxPublicationWrites: 1, documentTimeoutMs: 1000, maxSteps: 4, sourceFetch: async () => new Response(notice) });
    assert.equal(first.completed, false);
    const before = h.sqlite.prepare("SELECT state_json,status,error_code FROM juntas_import_checkpoint WHERE root_id='com-test'").get();
    assert.ok(JSON.parse(before.state_json).docIndex > 0);
    const expired = await runJuntasCheckpoint({ db: h.db, now: new Date(now.getTime() + 60_000), sources: [docRoot],
      maxRequests: 2, maxPublicationWrites: 5, documentTimeoutMs: 1000, maxSteps: 4,
      sourceFetch: async () => { throw new Error("JUNTAS_WINDOW_EXPIRED"); } });
    assert.equal(expired.failures.length, 0);
    const saved = h.sqlite.prepare("SELECT state_json,status,error_code,lease_owner FROM juntas_import_checkpoint WHERE root_id='com-test'").get();
    assert.equal(saved.status, "PARTIAL");
    assert.equal(saved.error_code, null);
    assert.equal(saved.lease_owner, null);
    assert.equal(JSON.parse(saved.state_json).docIndex, JSON.parse(before.state_json).docIndex);
    const resumed = await runJuntasCheckpoint({ db: h.db, now: new Date(now.getTime() + 120_000), sources: [docRoot],
      maxRequests: 2, maxPublicationWrites: 5, documentTimeoutMs: 1000, maxSteps: 4, sourceFetch: async () => new Response(notice) });
    assert.equal(resumed.completed, true);
    const once = h.sqlite.prepare("SELECT count(*) n FROM publications").get().n;
    assert.equal(once, first.created + resumed.created);
    const again = await runJuntasCheckpoint({ db: h.db, now: new Date(now.getTime() + 180_000), sources: [docRoot],
      maxRequests: 2, maxPublicationWrites: 5, documentTimeoutMs: 1000, maxSteps: 4, sourceFetch: async () => new Response(notice) });
    assert.equal(again.created, 0);
    assert.equal(h.sqlite.prepare("SELECT count(*) n FROM publications").get().n, once);
  } finally { h.sqlite.close(); }
});

const sha = "a".repeat(40), secret = "synthetic_juntas_only_".padEnd(48, "x");
const config = { JUNTAS_APPROVED_SHA: sha, JUNTAS_PRODUCTION_ENABLED: "true", JUNTAS_SCHEMA_READY: "true",
  JUNTAS_DATABASE_BACKEND: "turso", JUNTAS_DATABASE_ID: "01a2452c-0001-7f7d-b98b-1f14f978b606",
  JUNTAS_DATABASE_NAME: "docentetuc-private-prod", JUNTAS_RECEIVER_ORIGIN: JUNTAS_PRODUCTION_ORIGIN,
  JUNTAS_IMPORT_SECRET: secret, GOOGLE_DRIVE_API_KEY: "synthetic_drive_key", GITHUB_EVENT_NAME: "workflow_dispatch",
  GITHUB_REPOSITORY: "possee41/docentetuc", GITHUB_RUN_ATTEMPT: "1", GITHUB_RUN_ID: "123" };

test("diff productivo de Juntas limitado a la corrección de timeout sobre el runtime aprobado", () => {
  const base = "1f58fcf8a29ac69fdfb690b34d4f1752402fa897";
  const allowed = new Set(["scripts/import-juntas-checkpoint.mjs", "scripts/juntas-production.mjs", "scripts/juntas-production-integration.test.mjs"]);
  const changed = execFileSync("git", ["diff", base, "--name-only"], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
  for (const file of changed) assert.ok(allowed.has(file), `Cambio fuera del alcance Juntas: ${file}`);
  const untracked = execFileSync("git", ["ls-files", "--others", "--exclude-standard"], { encoding: "utf8" }).trim().split("\n").filter(Boolean);
  for (const file of untracked) assert.ok(allowed.has(file), `Archivo nuevo fuera del alcance Juntas: ${file}`);
});

test("configuración productiva falla cerrada antes de HTTP y permite cierre autenticado", async () => {
  for (const patch of [{ JUNTAS_APPROVED_SHA: "b".repeat(40) }, { JUNTAS_RECEIVER_ORIGIN: "https://docentetuc.com.ar" },
    { JUNTAS_PRODUCTION_ENABLED: "True" }, { JUNTAS_SCHEMA_READY: "false" }, { GITHUB_RUN_ATTEMPT: "2" },
    { GITHUB_EVENT_NAME: "push" }, { GITHUB_EVENT_NAME: "schedule" }, { JUNTAS_IMPORT_SECRET: "" }]) {
    let calls = 0;
    await assert.rejects(runJuntasProduction({ ...config, ...patch }, sha, { fetcher: async () => { calls++; throw Error(); } }));
    assert.equal(calls, 0);
  }
  assert.doesNotThrow(() => juntasProductionConfig({ ...config, GITHUB_EVENT_NAME: "schedule", JUNTAS_DAILY_ENABLED: "true" }, sha));
});

test("cierre de limpieza puede liberar lease dentro del margen posterior al deadline pero no escribir trabajo nuevo", async () => {
  let now = Date.now();
  const calls = [];
  const gateExpiry = now + 60_000;
  const fetcher = async (input, init = {}) => {
    const url = String(input);
    assert.equal(new URL(url).origin, JUNTAS_PRODUCTION_ORIGIN);
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer " + secret);
    if (url.includes("import-identity")) return Response.json({ id: config.JUNTAS_DATABASE_ID, name: config.JUNTAS_DATABASE_NAME });
    if (url.includes("import-gate")) {
      const body = JSON.parse(init.body);
      calls.push(`gate:${body.action}`);
      return Response.json({ ok: true, source: "juntas", owner: "juntas-123", closed: body.action === "close",
        expiresAt: new Date(gateExpiry).toISOString() });
    }
    const body = JSON.parse(init.body);
    calls.push(`checkpoint:${body.op}`);
    return Response.json({ ok: true, result: { meta: { changes: 1 }, results: [] } });
  };
  const result = await runJuntasProduction(config, sha, {
    fetcher, clock: () => now,
    maintenance: async (options) => {
      now += 35_000; // después del deadline (30 s antes del cierre), antes del vencimiento de la puerta
      await options.receiverOverride.receiverFetch(JUNTAS_PRODUCTION_ORIGIN + "/api/internal/juntas-checkpoint",
        { method: "POST", body: JSON.stringify({ op: "release", args: ["pad-test", "owner"] }) });
      await assert.rejects(options.receiverOverride.receiverFetch(JUNTAS_PRODUCTION_ORIGIN + "/api/internal/juntas-checkpoint",
        { method: "POST", body: JSON.stringify({ op: "save", args: ["state"] }) }), /JUNTAS_WINDOW_EXPIRED/);
      return { created: 0, updated: 0, unchanged: 0, publicationAttempts: 0, sourceRequests: 0, completed: false, coverage: [] };
    },
  });
  assert.equal(result.closed, true);
  assert.equal(result.status, "PARTIAL");
  assert.ok(calls.includes("checkpoint:release"));
  assert.ok(!calls.includes("checkpoint:save"));
  assert.deepEqual(calls.filter((item) => item.startsWith("gate:")), ["gate:open", "gate:close"]);
});
