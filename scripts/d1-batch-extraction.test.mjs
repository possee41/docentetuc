import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createClient } from "@libsql/client";
import { runD1TursoMigration } from "./d1-turso-migration-runner.mjs";
import { PRIVATE_SOURCE_ARCHIVE_SCHEMA } from "./private-source-archive-schema.mjs";
import { buildD1BatchPageQuery, createD1BatchQuerySource, createSqliteD1BatchSpool, openCompletedD1BatchSnapshot, runD1BatchExtraction } from "./d1-batch-extraction.mjs";

const limits = { maxRows: 20, maxBytes: 100_000, maxRowsRead: 500, maxRowsThisRun: 20, maxBytesThisRun: 100_000,
  maxRowsReadThisRun: 500, pageRows: 2, maxRequests: 100, readReservePerQuery: 20, responseReserveBytes: 10_000,
  authorizeBatch: async () => {}, assertWritersFrozen: async () => {} };

class SyntheticD1 {
  constructor() {
    this.data = {
      publications: [
        { id: "p-001", title: "Vacante uno" },
        { id: "p-002", title: "Vacante dos" },
        { id: "p-003", title: "Vacante tres" },
      ],
      user: [
        { id: "u-001", email: "teacher1@example.invalid" },
        { id: "u-002", email: "teacher2@example.invalid" },
      ],
    };
    this.schemas = {
      publications: [{ cid: 0, name: "id", type: "TEXT", notnull: 1, pk: 1 }, { cid: 1, name: "title", type: "TEXT", notnull: 1, pk: 0 }],
      user: [{ cid: 0, name: "id", type: "TEXT", notnull: 1, pk: 1 }, { cid: 1, name: "email", type: "TEXT", notnull: 1, pk: 0 }],
    };
    this.calls = [];
    this.pageCalls = [];
  }
  async query(sql, params = []) {
    this.calls.push({ sql, params });
    let results;
    if (sql.includes("FROM sqlite_master")) results = Object.keys(this.data).sort().map(name => ({ name }));
    else if (/^PRAGMA table_info/.test(sql)) {
      const name = sql.match(/table_info\("([a-z_]+)"\)/)?.[1];
      results = this.schemas[name] || [];
    } else if (/^EXPLAIN QUERY PLAN/.test(sql)) {
      const name = sql.match(/FROM "([a-z_]+)"/)?.[1];
      results = [{ detail: sql.includes(" WHERE ") ? `SEARCH ${name} USING PRIMARY KEY` : `SCAN ${name} USING PRIMARY KEY` }];
    } else {
      const name = sql.match(/FROM "([a-z_]+)"/)?.[1];
      assert.ok(name, `recognized synthetic page query: ${sql}`);
      const limit = params.at(-1);
      const cursor = sql.includes(" WHERE ") ? params[0] : null;
      this.pageCalls.push({ table: name, cursor, limit });
      results = this.data[name].filter(row => cursor === null || row.id > cursor).slice(0, limit);
    }
    const result = { results, meta: { rows_read: Math.max(1, results.length + 1), rows_written: 0, changed_db: false },
      responseBytes: Buffer.byteLength(JSON.stringify(results)), latencyMs: 2 };
    return result;
  }
}

async function withSpool(run) {
  const dir = await mkdtemp(join(tmpdir(), "docentetuc-d1-batch-"));
  const dataPath = join(dir, "extract.sqlite");
  let spool = await createSqliteD1BatchSpool({ dataPath });
  try { await run({ dir, dataPath, spool }); }
  finally {
    spool.close();
    await new Promise(resolve => setTimeout(resolve, 250));
    for (let attempt = 0; ; attempt++) {
      try { await rm(dir, { recursive: true, force: true }); break; }
      catch (error) {
        if (!new Set(["EBUSY", "EPERM", "EACCES"]).has(error.code)) throw error;
        // Windows sandboxed temp volumes can retain SQLite delete locks until the test worker exits.
        if (process.platform === "win32" && attempt >= 10) break;
        if (attempt >= 10) throw error;
        await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1)));
      }
    }
  }
}

test("uses lexicographic keyset pagination for composite primary keys", () => {
  const query = buildD1BatchPageQuery({ table: "publications", columns: ["id", "source"], primaryKey: ["id", "source"], cursor: ["p-1", "SIME"], limit: 100 });
  assert.equal(query.sql, 'SELECT * FROM "publications" WHERE ("id">?) OR ("id"=? AND "source">?) ORDER BY "id","source" LIMIT ?');
  assert.deepEqual(query.params, ["p-1", "p-1", "SIME", 100]);
  assert.throws(() => buildD1BatchPageQuery({ table: "news_items", columns: ["id"], primaryKey: ["id"], cursor: null, limit: 101 }), /D1_BATCH_QUERY_CONFIG_INVALID/);
});

test("D1 query transport is read-only and parses official physical counters", async () => {
  const calls = [];
  const source = createD1BatchQuerySource({ accountId: "a".repeat(32), databaseId: "11111111-2222-3333-4444-555555555555",
    token: "synthetic-token-long-enough", fetcher: async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ success: true, result: [{ success: true, results: [{ id: "p1" }],
        meta: { rows_read: 7, rows_written: 0, changed_db: false } }] }), { status: 200 });
    } });
  const result = await source.query('SELECT * FROM "publications" WHERE "id">? ORDER BY "id" LIMIT ?', ["p0", 3]);
  assert.equal(result.meta.rows_read, 7);
  assert.equal(result.meta.rows_written, 0);
  assert.equal(calls[0].init.method, "POST");
  assert.match(calls[0].url, /\/accounts\/[a]{32}\/d1\/database\/11111111-2222-3333-4444-555555555555\/query$/);
  assert.deepEqual(JSON.parse(calls[0].init.body).params, ['"p0"', "3"]);
  await assert.rejects(source.query("DELETE FROM publications", []), /D1_BATCH_READ_QUERY_REQUIRED/);
  const unmetered = createD1BatchQuerySource({ accountId: "a".repeat(32), databaseId: "11111111-2222-3333-4444-555555555555",
    token: "synthetic-token-long-enough", fetcher: async () => new Response(JSON.stringify({ success: true, result: [{ success: true, results: [] }] }), { status: 200 }) });
  await assert.rejects(unmetered.query("SELECT 1", []), /D1_BATCH_METERING_UNAVAILABLE/);
});

test("persists checkpoints, meters D1, resumes after interruption and reconciles without rereading source tables", async () => {
  await withSpool(async ({ dataPath, spool }) => {
    const source = new SyntheticD1();
    const options = { ...limits, source, spool, operationId: "synthetic-batch-op-v1" };
    let interrupted = false;
    await assert.rejects(runD1BatchExtraction({ ...options, afterPage: async () => {
      if (!interrupted) { interrupted = true; throw new Error("SIMULATED_INTERRUPT"); }
    } }), /SIMULATED_INTERRUPT/);
    const first = spool.tableStates(options.operationId).find(item => item.name === "publications");
    assert.deepEqual(first.cursor, ["p-002"]);
    assert.equal(first.rows, 2);
    const callsBeforeResume = source.calls.length;
    spool.close();
    spool = await createSqliteD1BatchSpool({ dataPath });
    const resumed = await runD1BatchExtraction({ ...options, spool });
    assert.equal(resumed.status, "complete");
    assert.equal(resumed.reconciliation.ok, true);
    assert.equal(resumed.reconciliation.rows, 5);
    assert.equal(resumed.usage.rowsWritten, 0);
    assert.ok(resumed.usage.rowsRead > resumed.usage.rows, "ledger accumulates physical rowsRead, including metadata and indexes");
    assert.equal(source.pageCalls.filter(call => call.table === "publications" && call.cursor === null).length, 1,
      "resumption starts after the durable last key");
    assert.ok(source.calls.length > callsBeforeResume);
    assert.equal(source.calls.filter(call => call.sql.includes("FROM sqlite_master")).length, 2,
      "one initial discovery and one metered live schema verification on resume");
    assert.ok(source.calls.some(call => call.sql.startsWith("EXPLAIN QUERY PLAN") && call.sql.includes(" WHERE ")),
      "resumed keyset queries verify an indexed search plan");
    assert.equal(JSON.stringify(resumed).includes("teacher1@example.invalid"), false, "receipts and report do not contain row values");
    assert.equal(resumed.receipts.length, resumed.usage.requests);
    assert.equal(resumed.reconciliation.integrity, "ok");
    spool.close();
  });
});

test("completed batch snapshot opens as the same isolated SQLite source for public/private migration", async () => {
  await withSpool(async ({ dataPath, spool }) => {
    const operationId = "synthetic-batch-source-v1", candidateSha = "a".repeat(40);
    const source = new SyntheticD1();
    const report = await runD1BatchExtraction({ ...limits, source, spool, operationId,
      sourceDatabaseId: "11111111-2222-3333-4444-555555555555", candidateSha });
    assert.equal(report.status, "complete");
    spool.close();
    spool = await createSqliteD1BatchSpool({ dataPath });
    const snapshot = await openCompletedD1BatchSnapshot({ dataPath, operationId,
      sourceDatabaseId: "11111111-2222-3333-4444-555555555555", candidateSha });
    try {
      assert.equal(snapshot.manifest.operationId, operationId);
      assert.equal(snapshot.manifest.sourceRows, 5);
      assert.equal(snapshot.manifest.observedMetricsComplete, true);
      assert.equal(snapshot.source.prepare('SELECT COUNT(*) AS n FROM "publications"').get().n, 3);
      assert.equal(snapshot.source.prepare('SELECT COUNT(*) AS n FROM "user"').get().n, 2);
      assert.throws(() => snapshot.source.prepare('SELECT COUNT(*) AS n FROM "d1_migration_runs"').get(), /no such table/i,
        "the extraction ledger is attached separately and is not exposed as source data");
    } finally { snapshot.close(); }
    await assert.rejects(openCompletedD1BatchSnapshot({ dataPath, operationId,
      sourceDatabaseId: "22222222-2222-3333-4444-555555555555", candidateSha }), /D1_BATCH_SNAPSHOT_IDENTITY_MISMATCH/);
  });
});

test("completed snapshot rejects a ledger whose cumulative counters disagree with metered receipts", async () => {
  await withSpool(async ({ dataPath, spool }) => {
    const operationId = "synthetic-batch-ledger-v1", candidateSha = "b".repeat(40);
    const report = await runD1BatchExtraction({ ...limits, source: new SyntheticD1(), spool, operationId,
      sourceDatabaseId: "11111111-2222-3333-4444-555555555555", candidateSha });
    assert.equal(report.status, "complete");
    spool.db.prepare("UPDATE ledger.d1_batch_operation SET cumulative_bytes=cumulative_bytes+1 WHERE operation_id=?").run(operationId);
    spool.close();
    await assert.rejects(openCompletedD1BatchSnapshot({ dataPath, operationId,
      sourceDatabaseId: "11111111-2222-3333-4444-555555555555", candidateSha }), /D1_BATCH_RECEIPT_ACCOUNTING_MISMATCH/);
  });
});

test("batch extraction feeds the reanudable importer for both stores without copying private rows publicly", async t => {
  const folder = await mkdtemp(join(tmpdir(), "docentetuc-batch-migration-"));
  const dataPath = join(folder, "source.sqlite");
  const privateDb = createClient({ url: "file::memory:" }), publicDb = createClient({ url: "file::memory:" });
  const privateMigrations = ["0001_auth_identity.sql", "0002_private_account_data.sql", "0003_private_news_editorial.sql",
    "0004_private_runtime_state.sql", "0005_d1_migration_control.sql", "0006_admin_operations.sql"];
  const publicMigrations = ["0001_public_catalog.sql", "0002_full_public_catalog.sql", "0002_public_news_sync_status.sql",
    "0003_public_catalog_source_health.sql", "0004_catalog_transfer_state.sql"];
  const root = new URL("../", import.meta.url);
  t.after(async () => {
    await Promise.all([privateDb.close(), publicDb.close()]);
    await new Promise(resolve => setTimeout(resolve, 100));
    await rm(folder, { recursive: true, force: true });
  });
  for (const file of privateMigrations) await privateDb.executeMultiple(await readFile(new URL(`turso/private-migrations/${file}`, root), "utf8"));
  await privateDb.executeMultiple(PRIVATE_SOURCE_ARCHIVE_SCHEMA);
  for (const file of publicMigrations) await publicDb.executeMultiple(await readFile(new URL(`turso/migrations/${file}`, root), "utf8"));

  const sourceRows = {
    user: [{ id: "u-private", name: "Synthetic User", email: "private@example.invalid", emailVerified: 1, image: null,
      createdAt: "2026-12-05", updatedAt: "2026-12-05" }],
    sync_state: [{ source: "SIME", synced_at: "2026-12-05T00:00:00Z", last_attempt_at: "2026-12-05T00:00:00Z",
      last_successful_sync_at: "2026-12-05T00:00:00Z", sync_status: "OK" }],
  };
  const schemas = {
    user: [{ cid: 0, name: "id", type: "TEXT", notnull: 1, pk: 1 }, { cid: 1, name: "name", type: "TEXT", notnull: 1, pk: 0 },
      { cid: 2, name: "email", type: "TEXT", notnull: 1, pk: 0 }, { cid: 3, name: "emailVerified", type: "INTEGER", notnull: 1, pk: 0 },
      { cid: 4, name: "image", type: "TEXT", notnull: 0, pk: 0 }, { cid: 5, name: "createdAt", type: "DATE", notnull: 1, pk: 0 },
      { cid: 6, name: "updatedAt", type: "DATE", notnull: 1, pk: 0 }],
    sync_state: [{ cid: 0, name: "source", type: "TEXT", notnull: 0, pk: 1 }, { cid: 1, name: "synced_at", type: "TEXT", notnull: 1, pk: 0 },
      { cid: 2, name: "last_attempt_at", type: "TEXT", notnull: 0, pk: 0 }, { cid: 3, name: "last_successful_sync_at", type: "TEXT", notnull: 0, pk: 0 },
      { cid: 4, name: "sync_status", type: "TEXT", notnull: 1, pk: 0 }],
  };
  const source = { async query(sql, params = []) {
    let results;
    if (sql.includes("FROM sqlite_master")) results = Object.keys(sourceRows).sort().map(name => ({ name }));
    else if (/^PRAGMA table_info/.test(sql)) results = schemas[sql.match(/table_info\("([A-Za-z_]+)"\)/)?.[1]] || [];
    else if (/^EXPLAIN QUERY PLAN/.test(sql)) {
      const name = sql.match(/FROM "([A-Za-z_]+)"/)?.[1];
      results = [{ detail: sql.includes(" WHERE ") ? `SEARCH ${name} USING PRIMARY KEY` : `SCAN ${name} USING PRIMARY KEY` }];
    } else {
      const name = sql.match(/FROM "([A-Za-z_]+)"/)?.[1], pk = schemas[name]?.find(column => column.pk)?.name;
      const cursor = sql.includes(" WHERE ") ? params[0] : null, limit = params.at(-1);
      results = sourceRows[name].filter(row => cursor === null || row[pk] > cursor).slice(0, limit);
    }
    return { results, meta: { rows_read: Math.max(1, results.length + 1), rows_written: 0, changed_db: false },
      responseBytes: Buffer.byteLength(JSON.stringify(results)), latencyMs: 1 };
  } };
  const operationId = "synthetic-batch-to-turso-v1", sourceDatabaseId = "11111111-2222-3333-4444-555555555555", candidateSha = "b".repeat(40);
  let spool = await createSqliteD1BatchSpool({ dataPath });
  try {
    const extracted = await runD1BatchExtraction({ source, spool, operationId, sourceDatabaseId, candidateSha,
      maxRows: 10, maxBytes: 100_000, maxRowsRead: 2_000, maxRowsThisRun: 10, maxBytesThisRun: 100_000,
      maxRowsReadThisRun: 2_000, pageRows: 2, maxRequests: 100, readReservePerQuery: 20, responseReserveBytes: 10_000,
      authorizeBatch: async () => {}, assertWritersFrozen: async () => {} });
    assert.equal(extracted.status, "complete");
    spool.close();
    const snapshot = await openCompletedD1BatchSnapshot({ dataPath, operationId, sourceDatabaseId, candidateSha });
    try {
      const migrated = await runD1TursoMigration({ source: snapshot.source, targets: { private: privateDb, public: publicDb },
        ledger: privateDb, operationId, owner: "synthetic-batch-migration", authorized: true, rowLimit: 1, byteLimit: 1024,
        maxCumulativeRows: 10, maxCumulativeBytes: 100_000, authorizeBatch: async () => {} });
      assert.equal(migrated.status, "reconciled");
      assert.equal(migrated.reconciliation.ok, true);
      assert.equal(Number((await privateDb.execute('SELECT count(*) AS n FROM "user"')).rows[0].n), 1);
      assert.equal(Number((await privateDb.execute("SELECT count(*) AS n FROM sync_state")).rows[0].n), 1);
      assert.equal(Number((await publicDb.execute("SELECT count(*) AS n FROM sync_state")).rows[0].n), 1);
      assert.equal((await publicDb.execute("SELECT name FROM sqlite_master WHERE type='table' AND name='user'")).rows.length, 0);
      assert.equal(JSON.stringify((await publicDb.execute("SELECT * FROM sync_state")).rows).includes("private@example.invalid"), false);
    } finally { snapshot.close(); }
  } finally {
    spool.close();
    await new Promise(resolve => setTimeout(resolve, 100));
    await rm(folder, { recursive: true, force: true });
  }
});

test("a new operation ID cannot reset the spool-wide cumulative budget", async () => {
  await withSpool(async ({ spool }) => {
    const source = new SyntheticD1();
    const sharedCaps = { ...limits, maxRows: 5, readReservePerQuery: 10, maxRowsReadThisRun: 500 };
    await runD1BatchExtraction({ ...sharedCaps, source, spool, operationId: "synthetic-first-budget-v1" });
    const total = spool.totalUsage(), pageCalls = source.pageCalls.length;
    assert.ok(total.rowsRead > 0);
    assert.equal(total.rows, 5);
    const second = await runD1BatchExtraction({ ...sharedCaps, source, spool, operationId: "synthetic-second-budget-v1" });
    assert.equal(second.status, "cumulative_budget_exhausted");
    assert.equal(source.pageCalls.length, pageCalls, "the second operation cannot copy data beyond the shared row cap");
    assert.equal(spool.totalUsage().rows, total.rows);
    await assert.rejects(runD1BatchExtraction({ ...sharedCaps, maxRowsRead: sharedCaps.maxRowsRead - 1,
      source, spool, operationId: "synthetic-third-budget-v1" }), /D1_BATCH_IMMUTABLE_LIMITS_CHANGED/);
  });
});

test("refuses a continuation scan before fetching the next batch", async () => {
  await withSpool(async ({ spool }) => {
    const source = new SyntheticD1();
    const original = source.query.bind(source);
    source.query = async (sql, params) => {
      if (/^EXPLAIN QUERY PLAN/.test(sql) && sql.includes(" WHERE ")) return {
        results: [{ detail: "SCAN publications" }], meta: { rows_read: 1, rows_written: 0 }, responseBytes: 32, latencyMs: 1,
      };
      return original(sql, params);
    };
    await assert.rejects(runD1BatchExtraction({ ...limits, source, spool, operationId: "synthetic-scan-plan-v1" }), /D1_BATCH_QUERY_PLAN_UNBOUNDED/);
    assert.equal(source.pageCalls.filter(call => call.table === "publications").length, 1,
      "only the initial page ran; no continuation scan was issued");
  });
});

test("provider denial or a physical-read reserve stops before the next D1 request", async () => {
  await withSpool(async ({ spool }) => {
    const source = new SyntheticD1();
    const denied = await runD1BatchExtraction({ ...limits, source, spool, operationId: "synthetic-budget-deny-v1",
      authorizeBatch: async () => { throw new Error("CLOUDFLARE_BUDGET_DENY"); } });
    assert.equal(denied.status, "paused");
    assert.equal(denied.reason, "CLOUDFLARE_BUDGET_DENY");
    assert.equal(source.calls.length, 0);
  });
  await withSpool(async ({ spool }) => {
    const source = new SyntheticD1();
    const denied = await runD1BatchExtraction({ ...limits, maxRowsRead: 1, source, spool, operationId: "synthetic-read-reserve-v1" });
    assert.equal(denied.status, "cumulative_budget_exhausted");
    assert.equal(source.calls.length, 0);
  });
});

test("records physical overrun and pauses before issuing another D1 query", async () => {
  await withSpool(async ({ spool }) => {
    const source = new SyntheticD1();
    const original = source.query.bind(source);
    source.query = async (sql, params) => {
      const result = await original(sql, params);
      return { ...result, meta: { ...result.meta, rows_read: 21 } };
    };
    const report = await runD1BatchExtraction({ ...limits, source, spool, operationId: "synthetic-reserve-overrun-v1" });
    assert.equal(report.status, "paused");
    assert.equal(report.reason, "D1_BATCH_RESERVE_OVERRUN");
    assert.equal(report.usage.rowsRead, 21, "actual provider counter is retained");
    assert.equal(report.usage.requests, 1);
    assert.equal(source.calls.length, 1, "no retry follows the over-budget request");
    assert.equal(report.usage.inFlight, false, "the metered response was durably recorded");
  });
});

test("an unmetered interrupted request is never retried automatically", async () => {
  await withSpool(async ({ dataPath, spool }) => {
    let calls = 0;
    const source = { query: async () => { calls++; return { results: [{ name: "publications" }], meta: { rows_written: 0 }, responseBytes: 20, latencyMs: 1 }; } };
    await assert.rejects(runD1BatchExtraction({ ...limits, source, spool, operationId: "synthetic-unknown-outcome-v1" }), /D1_BATCH_METERING_UNAVAILABLE/);
    spool.close();
    spool = await createSqliteD1BatchSpool({ dataPath });
    await assert.rejects(runD1BatchExtraction({ ...limits, source, spool, operationId: "synthetic-unknown-outcome-v1" }), /D1_BATCH_OUTCOME_UNKNOWN/);
    assert.throws(() => spool.quarantineUnknownOutcome("synthetic-unknown-outcome-v1", { authorized: false,
      decision: "abandon-and-charge-remaining-budget" }), /D1_BATCH_UNKNOWN_OUTCOME_APPROVAL_REQUIRED/);
    const quarantined = spool.quarantineUnknownOutcome("synthetic-unknown-outcome-v1", { authorized: true,
      decision: "abandon-and-charge-remaining-budget" });
    assert.deepEqual({ status: quarantined.status, observedMetrics: quarantined.observedMetrics,
      chargedRowsRead: quarantined.chargedRowsRead, chargedBytes: quarantined.chargedBytes }, {
      status: "unknown_outcome_quarantined", observedMetrics: false, chargedRowsRead: limits.maxRowsRead, chargedBytes: limits.maxBytes,
    });
    assert.equal(spool.totalUsage().rowsRead, limits.maxRowsRead);
    const nextOperation = await runD1BatchExtraction({ ...limits, source, spool, operationId: "synthetic-no-budget-left-v1" });
    assert.equal(nextOperation.status, "cumulative_budget_exhausted");
    assert.equal(calls, 1, "neither re-opening nor quarantining the request retries it");
    spool.close();
  });
});

test("local spool refuses paths inside the repository", async () => {
  await assert.rejects(createSqliteD1BatchSpool({ dataPath: resolve(dirname(fileURLToPath(import.meta.url)), "../outputs/unsafe-d1-spool.sqlite") }),
    /D1_BATCH_OUTPUT_MUST_BE_OUTSIDE_REPOSITORY/);
});

test("CLI does not connect or write without explicit execution and approval flags", () => {
  const script = fileURLToPath(new URL("./run-d1-batch-extraction.mjs", import.meta.url));
  const env = { SystemRoot: process.env.SystemRoot, PATH: process.env.PATH, TEMP: process.env.TEMP, TMP: process.env.TMP,
    D1_TURSO_EXECUTE: "false", D1_BATCH_EXTRACTION_APPROVED: "false", D1_TURSO_MIGRATION_FREEZE: "false" };
  const result = spawnSync(process.execPath, [script], { env, encoding: "utf8" });
  assert.equal(result.status, 1);
  assert.equal(result.stderr.trim(), "D1_BATCH_EXPLICIT_APPROVAL_REQUIRED");
  assert.equal(result.stdout, "");
});
