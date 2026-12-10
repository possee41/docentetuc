import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { D1_EXPORT_PRIVATE_TABLES, D1_EXPORT_PUBLIC_TABLES } from "./d1-export-migration.mjs";
import { probeD1TursoExportTargets } from "./probe-d1-turso-export-targets.mjs";

const runId = "48347777777";
const sha = "c".repeat(40);
const ledgerOperationId = "second-migration-20261209-e5a26dc4d1525a9d";
const ledgerHash = "d".repeat(64);
const sourceTableForPublic = table => table === "fdci_import_checkpoint_public" ? "fdci_import_checkpoint" : table;
const allSourceTables = [...new Set([
  ...D1_EXPORT_PRIVATE_TABLES,
  ...D1_EXPORT_PUBLIC_TABLES.map(sourceTableForPublic),
])].sort();
const tablesHash = tables => createHash("sha256").update(JSON.stringify(tables)).digest("hex");

function sourceSchema(tables = allSourceTables) {
  const sorted = [...new Set(tables)].sort();
  return {
    schemaVersion: 1,
    repository: "possee41/docentetuc",
    ref: "refs/heads/candidate/turso-stage7-consolidated-20261202",
    runId,
    runAttempt: 1,
    candidateSha: sha,
    operationId: `d1-turso-export-verify-${runId}`,
    ledgerOperationId,
    tables: sorted,
    tablesSha256: tablesHash(sorted),
    tableCount: sorted.length,
    unknownTables: [],
    queryCount: 1,
    rowsRead: sorted.length,
    rowsWritten: 0,
    metricsComplete: true,
    readOnlyQueryVerified: true,
    mutationAttempted: false,
    exportStarted: false,
  };
}

function env(reportPath, sourceSchemaPath) {
  return {
    GITHUB_REPOSITORY: "possee41/docentetuc",
    GITHUB_REF: "refs/heads/candidate/turso-stage7-consolidated-20261202",
    GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: "1", GITHUB_SHA: sha, CANDIDATE_SHA: sha,
    OPERATION_ID: `d1-turso-export-verify-${runId}`, LEDGER_OPERATION_ID: ledgerOperationId,
    TURSO_PUBLIC_READ_DATABASE_URL: "libsql://public.invalid",
    TURSO_PRIVATE_READ_DATABASE_URL: "libsql://private.invalid",
    TURSO_PUBLIC_READ_AUTH_TOKEN: "public-read-only",
    TURSO_PRIVATE_READ_AUTH_TOKEN: "private-read-only",
    D1_EXPORT_SOURCE_SCHEMA_REPORT_FILE: sourceSchemaPath,
    D1_TURSO_TARGET_PROBE_REPORT_FILE: reportPath,
  };
}

function clientFactory({
  sourceTables = allSourceTables,
  missingPublicTables = [],
  missingPrivateTables = [],
  extraPublicTables = [],
  extraPrivateTables = [],
  nonEmptyTargetTables = [],
  receipts = [{ owner: "private", table_name: D1_EXPORT_PRIVATE_TABLES[0], inserted_rows: 2 }],
  ledgerStatus = "reconciled",
} = {}) {
  const statements = [];
  const factory = ({ url }) => ({
    async execute(statement) {
      const query = typeof statement === "string" ? statement : statement.sql;
      statements.push(query);
      assert.match(query, /^\s*(?:SELECT|PRAGMA)\b/i);
      if (query.includes("sqlite_master")) {
        const isPrivate = url.includes("private");
        const listed = isPrivate
          ? D1_EXPORT_PRIVATE_TABLES.filter(name => sourceTables.includes(name))
          : D1_EXPORT_PUBLIC_TABLES.filter(name => sourceTables.includes(sourceTableForPublic(name)));
        const missing = isPrivate ? missingPrivateTables : missingPublicTables;
        const extra = isPrivate ? extraPrivateTables : extraPublicTables;
        const targetTables = [...listed.filter(name => !missing.includes(name)), ...extra];
        if (isPrivate) targetTables.push("d1_migration_runs", "d1_migration_receipts");
        return { rows: [...new Set(targetTables)].map(name => ({ name })) };
      }
      if (query.includes("FROM d1_migration_runs WHERE")) return { rows: [{
        operation_id: ledgerOperationId, source_sha256: ledgerHash, status: ledgerStatus,
        cumulative_rows: 15769, cumulative_bytes: 33829040,
      }] };
      if (query.includes("COUNT(*) AS count FROM d1_migration_receipts"))
        return { rows: [{ count: receipts.reduce((sum, row) => sum + Number(row.inserted_rows), 0) }] };
      if (query.includes("GROUP BY owner,table_name")) return { rows: receipts };
      if (query.startsWith("SELECT 1 AS probe")) {
        const table = query.match(/FROM "([^"]+)"\s+LIMIT 1$/)?.[1];
        return { rows: table && nonEmptyTargetTables.includes(table) ? [{ probe: 1 }] : [] };
      }
      throw new Error("unexpected query");
    },
    batch() { throw new Error("batch must not be called"); },
    executeMultiple() { throw new Error("executeMultiple must not be called"); },
    async close() {},
  });
  return { factory, statements };
}

async function files(directory, source = sourceSchema()) {
  const sourceSchemaPath = join(directory, "source-schema.json");
  await writeFile(sourceSchemaPath, JSON.stringify(source));
  return { sourceSchemaPath, reportPath: join(directory, "target-probe.json") };
}

test("read-only target probe verifies tables in the current D1 schema and the reconciled ledger", async () => {
  const directory = await mkdtemp(join(tmpdir(), "d1-turso-target-probe-"));
  try {
    const paths = await files(directory);
    const client = clientFactory();
    const report = await probeD1TursoExportTargets({
      env: env(paths.reportPath, paths.sourceSchemaPath),
      clientFactory: client.factory,
      now: () => "2026-12-09T16:00:00.000Z",
    });
    const persisted = JSON.parse(await readFile(paths.reportPath, "utf8"));
    assert.equal(report.ledgerReconciled, true);
    assert.equal(report.readOnlyQueriesVerified, true);
    assert.deepEqual(report.requiredPrivateTables, [...D1_EXPORT_PRIVATE_TABLES].sort());
    assert.deepEqual(report.requiredPublicTables, [...D1_EXPORT_PUBLIC_TABLES].sort());
    assert.deepEqual(report.effectivelyMigratedTables, [{
      owner: "private", table: D1_EXPORT_PRIVATE_TABLES[0], insertedRows: 2,
    }]);
    assert.ok(client.statements.every(statement => /^\s*(?:SELECT|PRAGMA)\b/i.test(statement)));
    assert.equal(JSON.stringify(persisted).includes(ledgerHash), false);
    assert.equal(persisted.mutationAttempted, false);
    assert.equal(persisted.exportStarted, false);
    assert.equal(persisted.rowValuesIncluded, false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("tables absent from the current D1 source are optional only when not effectively migrated", async () => {
  const directory = await mkdtemp(join(tmpdir(), "d1-turso-target-probe-"));
  try {
    const missingPrivate = D1_EXPORT_PRIVATE_TABLES[0];
    const missingPublic = D1_EXPORT_PUBLIC_TABLES[0];
    const sourceTables = allSourceTables.filter(table =>
      table !== missingPrivate && table !== sourceTableForPublic(missingPublic));
    const paths = await files(directory, sourceSchema(sourceTables));
    const report = await probeD1TursoExportTargets({
      env: env(paths.reportPath, paths.sourceSchemaPath),
      clientFactory: clientFactory({
        sourceTables,
        missingPrivateTables: [missingPrivate],
        missingPublicTables: [missingPublic],
        receipts: [],
      }).factory,
      now: () => "2026-12-09T16:00:00.000Z",
    });
    assert.equal(report.readOnlyQueriesVerified, true);
    assert.ok(report.optionalAbsentPrivateTables.includes(missingPrivate));
    assert.ok(report.optionalAbsentPublicTables.includes(missingPublic));
    assert.ok(!report.requiredPrivateTables.includes(missingPrivate));
    assert.ok(!report.requiredPublicTables.includes(missingPublic));
    assert.deepEqual(report.effectivelyMigratedTables, []);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("an empty target-only optional table is reported but is not treated as migrated data", async () => {
  const directory = await mkdtemp(join(tmpdir(), "d1-turso-target-probe-"));
  try {
    const optionalTable = D1_EXPORT_PRIVATE_TABLES[0];
    const sourceTables = allSourceTables.filter(table => table !== optionalTable);
    const paths = await files(directory, sourceSchema(sourceTables));
    const report = await probeD1TursoExportTargets({
      env: env(paths.reportPath, paths.sourceSchemaPath),
      clientFactory: clientFactory({
        sourceTables,
        extraPrivateTables: [optionalTable],
        receipts: [],
      }).factory,
    });
    assert.ok(report.emptyTargetOnlyTables.includes(`private:${optionalTable}`));
    assert.deepEqual(report.targetDataWithoutCurrentSource, []);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("target-only optional tables with rows block instead of escaping equivalence checks", async () => {
  const directory = await mkdtemp(join(tmpdir(), "d1-turso-target-probe-"));
  try {
    const unexpectedTable = D1_EXPORT_PRIVATE_TABLES[0];
    const sourceTables = allSourceTables.filter(table => table !== unexpectedTable);
    const paths = await files(directory, sourceSchema(sourceTables));
    await assert.rejects(probeD1TursoExportTargets({
      env: env(paths.reportPath, paths.sourceSchemaPath),
      clientFactory: clientFactory({
        sourceTables,
        extraPrivateTables: [unexpectedTable],
        nonEmptyTargetTables: [unexpectedTable],
        receipts: [],
      }).factory,
    }), /D1_TURSO_TARGET_PROBE_TARGET_DATA_WITHOUT_SOURCE/);
    const report = JSON.parse(await readFile(paths.reportPath, "utf8"));
    assert.deepEqual(report.targetDataWithoutCurrentSource, [`private:${unexpectedTable}`]);
    assert.equal(report.exportStarted, false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("missing target tables present in the source fail with exact names in a sanitized report", async () => {
  const directory = await mkdtemp(join(tmpdir(), "d1-turso-target-probe-"));
  try {
    const missingTable = D1_EXPORT_PRIVATE_TABLES[0];
    const paths = await files(directory);
    await assert.rejects(probeD1TursoExportTargets({
      env: env(paths.reportPath, paths.sourceSchemaPath),
      clientFactory: clientFactory({ missingPrivateTables: [missingTable], receipts: [] }).factory,
    }), /D1_TURSO_TARGET_PROBE_SCHEMA_INCOMPLETE/);
    const report = JSON.parse(await readFile(paths.reportPath, "utf8"));
    assert.deepEqual(report.missingRequiredPrivateTables, [missingTable]);
    assert.deepEqual(report.missingRequiredPublicTables, []);
    assert.equal(report.exportStarted, false);
    assert.equal(report.rowValuesIncluded, false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("a table recorded in reconciled migration receipts remains required even if absent from the source", async () => {
  const directory = await mkdtemp(join(tmpdir(), "d1-turso-target-probe-"));
  try {
    const missingTable = D1_EXPORT_PRIVATE_TABLES[0];
    const sourceTables = allSourceTables.filter(table => table !== missingTable);
    const paths = await files(directory, sourceSchema(sourceTables));
    await assert.rejects(probeD1TursoExportTargets({
      env: env(paths.reportPath, paths.sourceSchemaPath),
      clientFactory: clientFactory({
        sourceTables,
        missingPrivateTables: [missingTable],
        receipts: [{ owner: "private", table_name: missingTable, inserted_rows: 3 }],
      }).factory,
    }), /D1_TURSO_TARGET_PROBE_LEDGER_SOURCE_SCHEMA_MISMATCH/);
    const report = JSON.parse(await readFile(paths.reportPath, "utf8"));
    assert.deepEqual(report.receiptTablesMissingFromCurrentSource, [{
      owner: "private", table: missingTable, insertedRows: 3,
    }]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("target probe refuses an unreconciled ledger and preserves read-only behavior", async () => {
  const directory = await mkdtemp(join(tmpdir(), "d1-turso-target-probe-"));
  try {
    const paths = await files(directory);
    await assert.rejects(probeD1TursoExportTargets({
      env: env(paths.reportPath, paths.sourceSchemaPath),
      clientFactory: clientFactory({ ledgerStatus: "importing" }).factory,
    }), /D1_TURSO_TARGET_PROBE_LEDGER_NOT_RECONCILED/);
    const report = JSON.parse(await readFile(paths.reportPath, "utf8"));
    assert.equal(report.failureCode, "D1_TURSO_TARGET_PROBE_LEDGER_NOT_RECONCILED");
    assert.equal(report.ledgerReconciled, false);
    assert.equal(report.exportStarted, false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("target probe rejects URL aliases to the same Turso destination", async () => {
  const directory = await mkdtemp(join(tmpdir(), "d1-turso-target-probe-"));
  try {
    const paths = await files(directory);
    await assert.rejects(probeD1TursoExportTargets({
      env: {
        ...env(paths.reportPath, paths.sourceSchemaPath),
        TURSO_PRIVATE_READ_DATABASE_URL: "libsql://public.invalid/",
      },
      clientFactory: clientFactory().factory,
    }), /D1_TURSO_TARGET_PROBE_TARGETS_NOT_SEPARATE/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
