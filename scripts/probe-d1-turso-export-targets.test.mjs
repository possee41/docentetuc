import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { D1_EXPORT_PRIVATE_TABLES, D1_EXPORT_PUBLIC_TABLES } from "./d1-export-migration.mjs";
import { probeD1TursoExportTargets } from "./probe-d1-turso-export-targets.mjs";

const runId = "48347777777";
const sha = "c".repeat(40);
const ledgerOperationId = "second-migration-20261209-e5a26dc4d1525a9d";
const ledgerHash = "d".repeat(64);

function env(reportPath) {
  return {
    GITHUB_REPOSITORY: "possee41/docentetuc",
    GITHUB_REF: "refs/heads/candidate/turso-stage7-consolidated-20261202",
    GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: "1", GITHUB_SHA: sha, CANDIDATE_SHA: sha,
    OPERATION_ID: `d1-turso-export-verify-${runId}`, LEDGER_OPERATION_ID: ledgerOperationId,
    TURSO_PUBLIC_READ_DATABASE_URL: "libsql://public.invalid",
    TURSO_PRIVATE_READ_DATABASE_URL: "libsql://private.invalid",
    TURSO_PUBLIC_READ_AUTH_TOKEN: "public-read-only",
    TURSO_PRIVATE_READ_AUTH_TOKEN: "private-read-only",
    D1_TURSO_TARGET_PROBE_REPORT_FILE: reportPath,
  };
}

function clientFactory({ missingTable = null, ledgerStatus = "reconciled" } = {}) {
  const statements = [];
  const factory = ({ url }) => ({
    async execute(statement) {
      const query = typeof statement === "string" ? statement : statement.sql;
      statements.push(query);
      assert.match(query, /^\s*(?:SELECT|PRAGMA)\b/i);
      if (query.includes("sqlite_master")) {
        const names = url.includes("private") ? D1_EXPORT_PRIVATE_TABLES : D1_EXPORT_PUBLIC_TABLES;
        return { rows: names.filter(name => !(url.includes("private") && name === missingTable))
          .map(name => ({ name })) };
      }
      if (query.includes("FROM d1_migration_runs WHERE")) return { rows: [{
        operation_id: ledgerOperationId, source_sha256: ledgerHash, status: ledgerStatus,
        cumulative_rows: 15769, cumulative_bytes: 33829040,
      }] };
      if (query.includes("FROM d1_migration_receipts")) return { rows: [{ count: 15769 }] };
      if (query.startsWith("SELECT 1 AS probe")) return { rows: [] };
      throw new Error("unexpected query");
    },
    batch() { throw new Error("batch must not be called"); },
    executeMultiple() { throw new Error("executeMultiple must not be called"); },
    async close() {},
  });
  return { factory, statements };
}

test("read-only target probe verifies both full schemas and the reconciled ledger before export", async () => {
  const directory = await mkdtemp(join(tmpdir(), "d1-turso-target-probe-"));
  try {
    const reportPath = join(directory, "probe.json");
    const client = clientFactory();
    const report = await probeD1TursoExportTargets({
      env: env(reportPath), clientFactory: client.factory, now: () => "2026-12-09T16:00:00.000Z",
    });
    const persisted = JSON.parse(await readFile(reportPath, "utf8"));
    assert.equal(report.ledgerReconciled, true);
    assert.equal(report.readOnlyQueriesVerified, true);
    assert.equal(report.requiredPrivateTables, D1_EXPORT_PRIVATE_TABLES.length);
    assert.equal(report.requiredPublicTables, D1_EXPORT_PUBLIC_TABLES.length);
    assert.ok(client.statements.every(statement => /^\s*(?:SELECT|PRAGMA)\b/i.test(statement)));
    assert.equal(JSON.stringify(persisted).includes(ledgerHash), false);
    assert.equal(persisted.mutationAttempted, false);
    assert.equal(persisted.rowValuesIncluded, false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("target schema or ledger mismatch blocks before any D1 export can be requested", async () => {
  const directory = await mkdtemp(join(tmpdir(), "d1-turso-target-probe-"));
  try {
    await assert.rejects(probeD1TursoExportTargets({
      env: env(join(directory, "schema.json")), clientFactory: clientFactory({ missingTable: D1_EXPORT_PRIVATE_TABLES[0] }).factory,
      now: () => "2026-12-09T16:00:00.000Z",
    }), /SCHEMA_INCOMPLETE/);
    await assert.rejects(probeD1TursoExportTargets({
      env: env(join(directory, "ledger.json")), clientFactory: clientFactory({ ledgerStatus: "importing" }).factory,
      now: () => "2026-12-09T16:00:00.000Z",
    }), /LEDGER_NOT_RECONCILED/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("target probe rejects URLs that normalize to the same Turso destination", async () => {
  await assert.rejects(probeD1TursoExportTargets({
    env: {
      ...env("unused.json"),
      TURSO_PRIVATE_READ_DATABASE_URL: "libsql://public.invalid/",
    },
    clientFactory: clientFactory().factory,
  }), /TARGETS_NOT_SEPARATE/);
});
