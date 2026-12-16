import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { D1_TABLE_GROUPS } from "./audit-d1-sql-export.mjs";
import { probeD1ExportSourceSchema } from "./probe-d1-export-source-schema.mjs";

const runId = "48440000123";
const sha = "a".repeat(40);
const ledgerOperationId = "second-migration-20261209-e5a26dc4d1525a9d";
const sourceTables = [...new Set([...Object.values(D1_TABLE_GROUPS).flat(), "d1_migrations", "__drizzle_migrations"])].sort();

function env(reportPath) {
  return {
    GITHUB_REPOSITORY: "possee41/docentetuc",
    GITHUB_REF: "refs/heads/candidate/turso-stage7-consolidated-20261202",
    GITHUB_RUN_ID: runId,
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_SHA: sha,
    CANDIDATE_SHA: sha,
    OPERATION_ID: `d1-turso-export-verify-${runId}`,
    LEDGER_OPERATION_ID: ledgerOperationId,
    D1_ACCOUNT_ID: "b".repeat(32),
    D1_DATABASE_ID: "12345678-1234-4234-8234-123456789abc",
    D1_READ_TOKEN: "read-only-token-that-is-never-reported",
    D1_EXPORT_SOURCE_SCHEMA_REPORT_FILE: reportPath,
  };
}

function response(names, { rowsRead = names.length, rowsWritten = 0 } = {}) {
  return {
    ok: true,
    async json() {
      return {
        success: true,
        result: [{
          success: true,
          results: names.map(name => ({ name })),
          meta: { rows_read: rowsRead, rows_written: rowsWritten },
        }],
      };
    },
  };
}

test("source schema probe issues one read-only metadata SELECT and emits only sanitized table names", async () => {
  const directory = await mkdtemp(join(tmpdir(), "d1-source-schema-"));
  try {
    const output = join(directory, "source-schema.json");
    const requests = [];
    const report = await probeD1ExportSourceSchema({
      env: env(output),
      fetcher: async (url, init) => {
        requests.push({ url, init });
        return response(sourceTables);
      },
      now: () => "2026-12-10T00:30:00.000Z",
    });
    const persisted = JSON.parse(await readFile(output, "utf8"));
    assert.equal(requests.length, 1);
    assert.equal(requests[0].init.method, "POST");
    assert.match(requests[0].url, /\/d1\/database\/12345678-1234-4234-8234-123456789abc\/query$/);
    const body = JSON.parse(requests[0].init.body);
    assert.match(body.sql, /^\s*SELECT name FROM sqlite_master WHERE type='table'/i);
    assert.doesNotMatch(body.sql, /\b(?:INSERT|UPDATE|DELETE|CREATE|DROP|ALTER|EXPORT)\b/i);
    assert.deepEqual(body.params, []);
    assert.deepEqual(report.tables, sourceTables);
    assert.deepEqual(persisted.tables, sourceTables);
    assert.equal(report.queryCount, 1);
    assert.equal(report.rowsWritten, 0);
    assert.equal(report.mutationAttempted, false);
    assert.equal(report.exportStarted, false);
    assert.equal(JSON.stringify(persisted).includes("read-only-token"), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("source schema probe preserves exact unknown table names in its sanitized failure report", async () => {
  const directory = await mkdtemp(join(tmpdir(), "d1-source-schema-"));
  try {
    const output = join(directory, "source-schema.json");
    await assert.rejects(probeD1ExportSourceSchema({
      env: env(output),
      fetcher: async () => response(["user", "new unclassified table"]),
    }), /D1_EXPORT_SOURCE_SCHEMA_UNKNOWN_TABLES/);
    const report = JSON.parse(await readFile(output, "utf8"));
    assert.deepEqual(report.unknownTables, ["new unclassified table"]);
    assert.equal(report.exportStarted, false);
    assert.equal(report.rowValuesIncluded, false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("source schema probe fails closed if the single SELECT reports any writes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "d1-source-schema-"));
  try {
    const output = join(directory, "source-schema.json");
    await assert.rejects(probeD1ExportSourceSchema({
      env: env(output),
      fetcher: async () => response(["user"], { rowsRead: 1, rowsWritten: 1 }),
    }), /D1_EXPORT_SOURCE_SCHEMA_READ_ONLY_CHECK_FAILED/);
    const report = JSON.parse(await readFile(output, "utf8"));
    assert.equal(report.rowsWritten, 1);
    assert.equal(report.exportStarted, false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("source schema probe persists sanitized evidence when the read-only query fails", async () => {
  const directory = await mkdtemp(join(tmpdir(), "d1-source-schema-"));
  try {
    const output = join(directory, "source-schema.json");
    await assert.rejects(probeD1ExportSourceSchema({
      env: env(output),
      fetcher: async () => ({ ok: false, status: 503 }),
    }), /D1_EXPORT_SOURCE_SCHEMA_QUERY_FAILED/);
    const report = JSON.parse(await readFile(output, "utf8"));
    assert.equal(report.failureCode, "D1_EXPORT_SOURCE_SCHEMA_QUERY_FAILED");
    assert.equal(report.queryCount, 1);
    assert.equal(report.metricsComplete, false);
    assert.equal(report.exportStarted, false);
    assert.equal(report.credentialValuesIncluded, false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("source schema probe binds the read to the immutable verify-export run identity", async () => {
  const requests = [];
  await assert.rejects(probeD1ExportSourceSchema({
    env: { ...env("unused.json"), GITHUB_RUN_ATTEMPT: "2" },
    fetcher: async (...args) => {
      requests.push(args);
      return response(["user"]);
    },
  }), /D1_EXPORT_SOURCE_SCHEMA_IDENTITY_INVALID/);
  assert.equal(requests.length, 0);
});
