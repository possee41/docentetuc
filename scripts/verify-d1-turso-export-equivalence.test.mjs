import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openD1SqlExport, fingerprintD1ExportProjections } from "./d1-export-migration.mjs";
import { verifyD1TursoExportEquivalence } from "./verify-d1-turso-export-equivalence.mjs";

const now = Date.parse("2026-12-09T16:00:00.000Z");
const sha = "b".repeat(40);
const runId = "48348888888";
const ledgerOperationId = "second-migration-20261209-e5a26dc4d1525a9d";
const sql = `CREATE TABLE "user" (id TEXT PRIMARY KEY NOT NULL,name TEXT NOT NULL,email TEXT NOT NULL UNIQUE,
  emailVerified INTEGER NOT NULL DEFAULT 0,image TEXT,createdAt TEXT NOT NULL,updatedAt TEXT NOT NULL);
  INSERT INTO "user" VALUES ('private-id','Synthetic','private@example.invalid',1,NULL,'2026-01-01','2026-01-02');`;

function targetFactory({ mismatch = false } = {}) {
  const statements = [];
  const source = openD1SqlExport(sql);
  const sourceFingerprint = fingerprintD1ExportProjections(source).sourceFingerprint;
  source.close();
  return {
    sourceFingerprint,
    statements,
    factory: ({ url }) => ({
      async execute(statement) {
        const query = typeof statement === "string" ? statement : statement.sql;
        statements.push(query);
        assert.match(query, /^\s*(?:SELECT|PRAGMA)\b/i);
        if (query.includes("FROM d1_migration_runs")) return { rows: [{
          operation_id: ledgerOperationId, source_sha256: sourceFingerprint, status: "reconciled",
          cumulative_rows: 1, cumulative_bytes: 100,
        }] };
        if (query.includes("FROM d1_migration_receipts")) return { rows: [{ count: 1 }] };
        if (query.startsWith("PRAGMA table_info")) return { rows: [
          { name: "id", pk: 1 }, { name: "name", pk: 0 }, { name: "email", pk: 0 },
          { name: "emailVerified", pk: 0 }, { name: "image", pk: 0 },
          { name: "createdAt", pk: 0 }, { name: "updatedAt", pk: 0 },
        ] };
        if (query.startsWith('SELECT "id"')) return { rows: [{
          id: "private-id", name: "Synthetic", email: mismatch ? "different@example.invalid" : "private@example.invalid",
          emailVerified: 1, image: null, createdAt: "2026-01-01", updatedAt: "2026-01-02",
        }] };
        throw new Error(`Unexpected safe query on ${url}`);
      },
      batch() { throw new Error("batch must not be called"); },
      executeMultiple() { throw new Error("executeMultiple must not be called"); },
      async close() {},
    }),
  };
}

async function manifestFile(directory) {
  const source = openD1SqlExport(sql);
  try {
    const projectionManifest = fingerprintD1ExportProjections(source);
    const manifest = {
      schemaVersion: 1, generatedAt: new Date(now).toISOString(),
      repository: "possee41/docentetuc",
      ref: "refs/heads/candidate/turso-stage7-consolidated-20261202",
      runId, runAttempt: 1, candidateSha: sha,
      operationId: `d1-turso-export-verify-${runId}`, ledgerOperationId,
      export: { requestCount: 1, atBookmark: "bookmark-current", sqlBytes: 1024, sqlSha256: "c".repeat(64) },
      audit: { tableCount: 1, rowCount: 1, foreignKeyViolations: 0, schemaSha256: "d".repeat(64) },
      sourceFingerprint: projectionManifest.sourceFingerprint,
      projectionManifest, sensitiveRowsIncluded: false, exportSqlIncluded: false,
    };
    const path = join(directory, "manifest.json");
    await writeFile(path, JSON.stringify(manifest));
    return path;
  } finally { source.close(); }
}

function env(manifestPath, reportPath) {
  return {
    GITHUB_REPOSITORY: "possee41/docentetuc",
    GITHUB_REF: "refs/heads/candidate/turso-stage7-consolidated-20261202",
    GITHUB_RUN_ID: runId, GITHUB_RUN_ATTEMPT: "1", GITHUB_SHA: sha, CANDIDATE_SHA: sha,
    OPERATION_ID: `d1-turso-export-verify-${runId}`, LEDGER_OPERATION_ID: ledgerOperationId,
    D1_EXPORT_VERIFICATION_MANIFEST_FILE: manifestPath,
    D1_TURSO_EQUIVALENCE_REPORT_FILE: reportPath,
    TURSO_PUBLIC_READ_DATABASE_URL: "libsql://public.invalid",
    TURSO_PRIVATE_READ_DATABASE_URL: "libsql://private.invalid",
    TURSO_PUBLIC_READ_AUTH_TOKEN: "public-read-only",
    TURSO_PRIVATE_READ_AUTH_TOKEN: "private-read-only",
  };
}

test("read-only Turso comparison matches the ledger and reports only sanitized hashes", async () => {
  const directory = await mkdtemp(join(tmpdir(), "d1-turso-equivalence-test-"));
  try {
    const path = await manifestFile(directory);
    const reportPath = join(directory, "comparison.json");
    const fake = targetFactory();
    const report = await verifyD1TursoExportEquivalence({
      env: env(path, reportPath), clientFactory: fake.factory, now: () => now,
    });
    const persisted = JSON.parse(await readFile(reportPath, "utf8"));
    assert.equal(report.ok, true);
    assert.equal(report.ledger.sourceFingerprintMatched, true);
    assert.equal(report.tablesMatched, 1);
    assert.ok(fake.statements.every(statement => /^\s*(?:SELECT|PRAGMA)\b/i.test(statement)));
    assert.equal(JSON.stringify(persisted).includes("private@example.invalid"), false);
    assert.equal(persisted.credentialsIncluded, false);
    assert.equal(persisted.d1OrTursoWritesAttempted, false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("read-only Turso comparison detects changed target data and preserves a sanitized failure report", async () => {
  const directory = await mkdtemp(join(tmpdir(), "d1-turso-equivalence-test-"));
  try {
    const path = await manifestFile(directory);
    const reportPath = join(directory, "comparison.json");
    const fake = targetFactory({ mismatch: true });
    const report = await verifyD1TursoExportEquivalence({
      env: env(path, reportPath), clientFactory: fake.factory, now: () => now,
    });
    const persisted = JSON.parse(await readFile(reportPath, "utf8"));
    assert.equal(report.ok, false);
    assert.equal(report.tablesMatched, 0);
    assert.equal(persisted.tableResults[0].reason, "ROW_COUNT_OR_HASH_MISMATCH");
    assert.equal(JSON.stringify(persisted).includes("different@example.invalid"), false);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("read-only comparison refuses identical public and private destinations", async () => {
  const directory = await mkdtemp(join(tmpdir(), "d1-turso-equivalence-test-"));
  try {
    const path = await manifestFile(directory);
    await assert.rejects(verifyD1TursoExportEquivalence({
      env: { ...env(path, join(directory, "comparison.json")),
        TURSO_PRIVATE_READ_DATABASE_URL: "libsql://public.invalid" },
      clientFactory: targetFactory().factory,
      now: () => now,
    }), /TARGETS_NOT_SEPARATE/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
