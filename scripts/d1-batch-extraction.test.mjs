import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { buildD1BatchPageQuery, createD1BatchQuerySource, createSqliteD1BatchSpool, runD1BatchExtraction } from "./d1-batch-extraction.mjs";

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
    const source = { query: async () => ({ results: [{ name: "publications" }], meta: { rows_written: 0 }, responseBytes: 20, latencyMs: 1 }) };
    await assert.rejects(runD1BatchExtraction({ ...limits, source, spool, operationId: "synthetic-unknown-outcome-v1" }), /D1_BATCH_METERING_UNAVAILABLE/);
    spool.close();
    spool = await createSqliteD1BatchSpool({ dataPath });
    await assert.rejects(runD1BatchExtraction({ ...limits, source, spool, operationId: "synthetic-unknown-outcome-v1" }), /D1_BATCH_OUTCOME_UNKNOWN/);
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
