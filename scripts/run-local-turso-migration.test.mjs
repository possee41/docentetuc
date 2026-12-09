import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, chmod, symlink, rm, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { createClient } from "@libsql/client";
import { openVerifiedLocalExport, assertLocalTursoBudget, runLocalTursoMigration } from "./run-local-turso-migration.mjs";
import { initializePrivateMigrationLedger } from "./run-d1-turso-migration.mjs";
import { migrationStage, safeMigrationErrorReport } from "./migration-safe-error.mjs";

test("local source requires private regular file, correct hash and audit", async () => {
  const dir = await mkdtemp(join(tmpdir(), "local-export-test-"));
  try {
    const path = join(dir, "source.sql"), link = join(dir, "link.sql");
    const sql = "CREATE TABLE user(id TEXT PRIMARY KEY);";
    const sha = createHash("sha256").update(sql).digest("hex");
    await writeFile(path, sql, { mode: 0o600 });
    const source = await openVerifiedLocalExport(path, sha, 10000);
    source.close();
    await assert.rejects(openVerifiedLocalExport(path, "0".repeat(64), 10000), /LOCAL_EXPORT_SHA256_MISMATCH/);
    await assert.rejects(openVerifiedLocalExport(path, sha, 1), /LOCAL_EXPORT_PERMISSIONS_OR_SIZE_INVALID/);
    await symlink(path, link);
    await assert.rejects(openVerifiedLocalExport(link, sha, 10000));
    await chmod(path, 0o644);
    await assert.rejects(openVerifiedLocalExport(path, sha, 10000), /LOCAL_EXPORT_PERMISSIONS_OR_SIZE_INVALID/);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("local Turso budget demands real organization metrics and a full reservation", () => {
  const reserve = { rows_read: 1000, rows_written: 1000, storage_bytes: 1000, bytes_synced: 1000 };
  const report = { organization: "possee41", scope: "organization", organizationBudgetEnforced: true,
    maxPercent: 75, subscription: { freePlanConfirmed: true, plan: "starter", overages: false },
    metrics: Object.keys(reserve).map(name => ({ name, used: 100, reserved: 1000, projectedUsed: 1100,
      limit: 10000, projectedPercent: 11 })) };
  assert.doesNotThrow(() => assertLocalTursoBudget(report, reserve));
  assert.throws(() => assertLocalTursoBudget({ ...report, scope: "database-only" }, reserve), /LOCAL_TURSO_BUDGET_DENIED/);
  assert.throws(() => assertLocalTursoBudget({ ...report, subscription: { ...report.subscription, overages: true } }, reserve), /LOCAL_TURSO_BUDGET_DENIED/);
  assert.throws(() => assertLocalTursoBudget({ ...report, metrics: report.metrics.map(m => ({ ...m, reserved: 0 })) }, reserve), /LOCAL_TURSO_RESERVATION_DENIED/);
  assert.throws(() => assertLocalTursoBudget({ ...report, metrics: report.metrics.map(m => ({ ...m, projectedUsed: 9999 })) }, reserve), /LOCAL_TURSO_RESERVATION_DENIED/);
});

test("local migration fails before accessing a source or network without explicit approval", async () => {
  await assert.rejects(runLocalTursoMigration({}), /LOCAL_MIGRATION_APPROVAL_AND_FROZEN_EXPORT_REQUIRED/);
});

test("local source uses the durable importer and fails closed on a denied freeze", async () => {
  const dir = await mkdtemp(join(tmpdir(), "local-migration-test-"));
  try {
    const file = join(dir, "source.sql");
    const sql = `CREATE TABLE "user" (id TEXT PRIMARY KEY NOT NULL,name TEXT NOT NULL,email TEXT NOT NULL UNIQUE,
      emailVerified INTEGER NOT NULL DEFAULT 0,image TEXT,createdAt DATE NOT NULL,updatedAt DATE NOT NULL);
      INSERT INTO "user" (id,name,email,createdAt,updatedAt) VALUES ('synthetic','Synthetic','synthetic@example.invalid','2026-01-01','2026-01-01');`;
    await writeFile(file, sql, { mode: 0o600 });
    const sha = createHash("sha256").update(sql).digest("hex");
    const env = { LOCAL_MIGRATION_APPROVED: "true", LOCAL_EXPORT_UNDER_FREEZE_CONFIRMED: "true",
      LOCAL_EXPORT_PATH: file, LOCAL_EXPORT_SHA256: sha, OPERATION_ID: `synthetic-${sha.slice(0, 16)}`,
      D1_TURSO_MAX_ROWS: "10000", D1_TURSO_MAX_BYTES: "10000000",
      TURSO_PUBLIC_DATABASE_URL: "libsql://public.example.invalid", TURSO_PRIVATE_DATABASE_URL: "libsql://private.example.invalid",
      TURSO_PUBLIC_AUTH_TOKEN: "synthetic-public", TURSO_PRIVATE_AUTH_TOKEN: "synthetic-private" };
    let connections = 0;
    const base = { verifyRepository: async () => {}, checkBudget: async () => {},
      createClient: () => { connections++; return createClient({ url: "file::memory:" }); } };
    await assert.rejects(runLocalTursoMigration(env, { ...base, verifyFreeze: async () => { throw new Error("FREEZE_DENIED"); } }), /FREEZE_DENIED/);
    assert.equal(connections, 0);
    const publicDb = createClient({ url: "file::memory:" }), privateDb = createClient({ url: "file::memory:" });
    for (const file of ["0001_public_catalog.sql", "0002_full_public_catalog.sql", "0002_public_news_sync_status.sql",
      "0003_public_catalog_source_health.sql", "0004_catalog_transfer_state.sql"])
      await publicDb.executeMultiple(await readFile(new URL(`../turso/migrations/${file}`, import.meta.url), "utf8"));
    assert.equal((await initializePrivateMigrationLedger(privateDb)).mode, "new-private-target");
    assert.equal((await initializePrivateMigrationLedger(privateDb)).mode, "already-ready");
    let freezes = 0, budgets = 0;
    const result = await runLocalTursoMigration(env, { verifyRepository: async () => {},
      checkBudget: async () => { budgets++; }, verifyFreeze: async () => { freezes++; },
      createClient: ({ url }) => url.includes("public.") ? publicDb : privateDb });
    assert.equal(result.status, "reconciled");
    assert.equal(result.rows, 1);
    assert.equal(freezes, 2);
    assert.equal(budgets, 2);
  } finally { await rm(dir, { recursive: true, force: true }); }
});

test("migration diagnostics report stages and allowed codes without provider messages or values", async () => {
  const secret = "private-token-abc";
  const provider = Object.assign(new Error(`SQL ${secret}`), { code: "SQLITE_CONSTRAINT" });
  await assert.rejects(migrationStage("ledger_claim", async () => { throw provider; }), error => {
    const report = safeMigrationErrorReport(error);
    assert.deepEqual(report, { status: "failed", stage: "ledger_claim", category: "provider",
      code: "SQLITE_CONSTRAINT", providerCode: "SQLITE_CONSTRAINT", credentialValuesIncluded: false });
    assert.equal(JSON.stringify(report).includes(secret), false);
    return true;
  });
  await assert.rejects(migrationStage("import_page", async () => {
    throw new Error(`D1_EXPORT_TARGET_COLUMN_MISSING_${secret}`);
  }), error => {
    const report = safeMigrationErrorReport(error);
    assert.equal(report.code, "D1_EXPORT_TARGET_COLUMN_MISSING");
    assert.equal(JSON.stringify(report).includes(secret), false);
    return true;
  });
});

test("private initialization reports the failing step without exposing provider details", async () => {
  const secret = "synthetic-credential-must-not-appear";
  const client = {
    execute: async () => ({ rows: [] }),
    executeMultiple: async () => { throw Object.assign(new Error(`provider payload ${secret}`), { code: "SQLITE_BUSY" }); },
  };
  await assert.rejects(initializePrivateMigrationLedger(client), error => {
    const report = safeMigrationErrorReport(error);
    assert.equal(report.stage, "private_schema_migrations");
    assert.equal(report.category, "provider");
    assert.equal(report.code, "SQLITE_BUSY");
    assert.equal(JSON.stringify(report).includes(secret), false);
    return true;
  });
});
