import assert from "node:assert/strict";
import test from "node:test";
import { assertMigrationExecutionAuthorized, assertPairedBudget, initializePrivateMigrationLedger, migrationReservation, verifyCloudflareExportToken, runOfficialD1ExportMigration } from "./run-d1-turso-migration.mjs";
import { addTursoMigrationReservation } from "./write-d1-turso-migration-reservation.mjs";

test("migration and recovery reject reruns before reading attestations or connecting", async () => {
  const sha = "a".repeat(40);
  for (const mode of ["migrate", "rollback-before-cutover", "rollback-after-cutover"]) {
    await assert.rejects(runOfficialD1ExportMigration({ env: {
      D1_TURSO_APPLY_APPROVED: "true", D1_TURSO_EXECUTE: "true", D1_TURSO_MODE: mode,
      GITHUB_REPOSITORY: "possee41/docentetuc", GITHUB_REF: "refs/heads/candidate/turso-stage7-consolidated-20261202",
      GITHUB_SHA: sha, CANDIDATE_SHA: sha, OPERATION_ID: "synthetic-operation", GITHUB_RUN_ATTEMPT: "2",
    } }), /D1_TURSO_FIRST_ATTEMPT_REQUIRED/);
  }
});

test("toda migración y rollback exige execute=true explícito", () => {
  for (const mode of ["migrate", "rollback-before-cutover", "rollback-after-cutover"]) {
    assert.throws(() => assertMigrationExecutionAuthorized({ mode, execute: false }), /D1_TURSO_EXECUTE_REQUIRED/);
    assert.doesNotThrow(() => assertMigrationExecutionAuthorized({ mode, execute: true }));
  }
  assert.throws(() => assertMigrationExecutionAuthorized({ mode: "cutover", execute: true }), /D1_TURSO_MODE_INVALID/);
});
import { createClient } from "@libsql/client";

const cloudflare = { decision: "allow", safeToStart: true, d1BudgetOk: true, workersBudgetOk: true, storageStatus: "OK",
  readHeadroom: 100_000, writeHeadroom: 10_000, runRowsRead: 100_000, runRowsWritten: 10_000,
  d1QueryCompletedAt: "2026-12-05T12:00:00.000Z" };
const turso = { decision: "allow", organizationBudgetEnforced: true, freePlanConfirmed: true, overages: false,
  metrics: [
    { name: "rows_read", limit: 500_000_000, projectedUsed: 100 },
    { name: "rows_written", limit: 10_000_000, projectedUsed: 100 },
    { name: "storage_bytes", limit: 5_000_000_000, projectedUsed: 100 },
    { name: "bytes_synced", limit: 3_000_000_000, projectedUsed: 100 },
  ] };

test("full migration reserves cumulative D1 and Turso budgets before export", () => {
  assert.deepEqual(migrationReservation({ maxRows: 1000, maxBytes: 10_000 }), {
    rows_read: 5000, rows_written: 3000, storage_bytes: 1_040_000, bytes_synced: 1_040_000,
  });
  assert.equal(assertPairedBudget(cloudflare, turso, { maxRows: 1000, maxBytes: 10_000 }).rows_read, 5000);
  assert.throws(() => assertPairedBudget({ ...cloudflare, readHeadroom: 0 }, turso, { maxRows: 1000, maxBytes: 10_000 }), /MIGRATION_CLOUDFLARE_RESERVATION_DENIED/);
  assert.throws(() => assertPairedBudget({ ...cloudflare, readHeadroom: undefined }, turso,
    { maxRows: 1000, maxBytes: 10_000, d1RowsReserved: 0 }), /MIGRATION_CLOUDFLARE_RESERVATION_DENIED/);
  assert.throws(() => assertPairedBudget({ ...cloudflare, runRowsRead: "unknown" }, turso,
    { maxRows: 1000, maxBytes: 10_000, d1RowsReserved: 0 }), /MIGRATION_CLOUDFLARE_RESERVATION_DENIED/);
  assert.throws(() => assertPairedBudget(cloudflare, { ...turso, metrics: turso.metrics.map(metric => metric.name === "rows_written" ? { ...metric, projectedUsed: metric.limit - 1 } : metric) }, { maxRows: 1000, maxBytes: 10_000 }), /MIGRATION_TURSO_RESERVATION_DENIED_ROWS_WRITTEN/);
});

test("D1 run allowance is counted once because preflight headroom already includes it", () => {
  const report = { ...cloudflare, runRowsRead: 750_000, readHeadroom: 100_000 };
  assert.doesNotThrow(() => assertPairedBudget(report, turso,
    { maxRows: 750_000, maxBytes: 200_000_000 }));
  assert.throws(() => assertPairedBudget({ ...report, runRowsRead: 749_999 }, turso,
    { maxRows: 750_000, maxBytes: 200_000_000 }), /MIGRATION_CLOUDFLARE_RESERVATION_DENIED/);
  assert.throws(() => assertPairedBudget({ ...report, readHeadroom: undefined }, turso,
    { maxRows: 750_000, maxBytes: 200_000_000 }), /MIGRATION_CLOUDFLARE_RESERVATION_DENIED/);
});

test("batch-spool mode reserves one bounded D1 run while retaining full-operation Turso reservation", () => {
  assert.doesNotThrow(() => assertPairedBudget(cloudflare, turso, { maxRows: 1000, maxBytes: 10_000, d1RowsReserved: 100_000 }));
  assert.throws(() => assertPairedBudget({ ...cloudflare, runRowsRead: 99_999 }, turso,
    { maxRows: 1000, maxBytes: 10_000, d1RowsReserved: 100_000 }), /MIGRATION_CLOUDFLARE_RESERVATION_DENIED/);
  assert.throws(() => assertPairedBudget({ ...cloudflare, readHeadroom: null }, turso,
    { maxRows: 1000, maxBytes: 10_000, d1RowsReserved: 100_000 }), /MIGRATION_CLOUDFLARE_RESERVATION_DENIED/);
});

test("full migration reservation adds to prior receipts while usage ingestion is delayed", () => {
  const existing = ["TURSO_USAGE_RESERVED_ROWS_READ=12", "TURSO_USAGE_RESERVED_ROWS_WRITTEN=5",
    "TURSO_USAGE_RESERVED_STORAGE_BYTES=200", "TURSO_USAGE_RESERVED_BYTES_SYNCED=300"].join("\n");
  const migration = migrationReservation({ maxRows: 100, maxBytes: 1024 });
  assert.deepEqual(addTursoMigrationReservation(existing, {
    TURSO_USAGE_RESERVED_ROWS_READ: migration.rows_read,
    TURSO_USAGE_RESERVED_ROWS_WRITTEN: migration.rows_written,
    TURSO_USAGE_RESERVED_STORAGE_BYTES: migration.storage_bytes,
    TURSO_USAGE_RESERVED_BYTES_SYNCED: migration.bytes_synced,
  }), {
    TURSO_USAGE_RESERVED_ROWS_READ: 1412,
    TURSO_USAGE_RESERVED_ROWS_WRITTEN: 1205,
    TURSO_USAGE_RESERVED_STORAGE_BYTES: 1_004_296,
    TURSO_USAGE_RESERVED_BYTES_SYNCED: 1_004_396,
  });
});

test("Cloudflare token check is read-only and never emits the token", async () => {
  let request;
  const result = await verifyCloudflareExportToken("synthetic-token", async (url, options) => {
    request = { url, options };
    return Response.json({ success: true, result: { status: "active", id: "synthetic-id" } });
  });
  assert.equal(request.options.method, "GET");
  assert.match(request.url, /user\/tokens\/verify$/);
  assert.equal(JSON.stringify(result).includes("synthetic-token"), false);
  await assert.rejects(verifyCloudflareExportToken("synthetic-token", async () => Response.json({ success: true, result: { status: "expired" } })), /D1_EXPORT_TOKEN_NOT_ACTIVE/);
});

test("private target initialization is additive, complete on an empty database, and rejects partial schemas", async () => {
  const empty = createClient({ url: "file::memory:" });
  const initialized = await initializePrivateMigrationLedger(empty);
  assert.deepEqual(initialized, { initialized: true, mode: "new-private-target" });
  assert.equal((await empty.execute("SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name='admin_operations'")).rows[0].n, 1);
  assert.equal((await empty.execute("SELECT count(*) AS n FROM sqlite_master WHERE type='index' AND name='idx_admin_operations_active_automation'")).rows[0].n, 1);
  for (const table of ["news_automation_control", "fdci_import_checkpoint", "fdci_automation_control", "fdci_delta_state", "external_notice_cycle"])
    assert.equal((await empty.execute(`SELECT count(*) AS n FROM "${table}"`)).rows[0].n, 0, `${table} defaults are supplied by D1 export`);
  const ready = await initializePrivateMigrationLedger(empty);
  assert.deepEqual(ready, { initialized: false, mode: "already-ready" });
  await empty.close();

  const partial = createClient({ url: "file::memory:" });
  await partial.execute("CREATE TABLE user(id TEXT PRIMARY KEY)");
  await assert.rejects(initializePrivateMigrationLedger(partial), /D1_MIGRATION_PRIVATE_SCHEMA_PARTIAL/);
  await partial.close();
});
