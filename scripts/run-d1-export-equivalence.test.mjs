import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runD1ExportEquivalence } from "./run-d1-export-equivalence.mjs";
import { ACTIVE_RUN_STATUSES, D1_WRITER_WORKFLOWS } from "./d1-writer-workflow-gates.mjs";
import { FREEZE_WORKERS } from "./diagnose-d1-turso-migration.mjs";

const now = Date.parse("2026-12-09T16:00:00.000Z");
const runId = "48349999999";
const sha = "a".repeat(40);
const operationId = `d1-turso-export-verify-${runId}`;
const sql = `CREATE TABLE "user" (id TEXT PRIMARY KEY NOT NULL,name TEXT NOT NULL,email TEXT NOT NULL UNIQUE,
  emailVerified INTEGER NOT NULL DEFAULT 0,image TEXT,createdAt TEXT NOT NULL,updatedAt TEXT NOT NULL);
  INSERT INTO "user" VALUES ('private-id','Synthetic','private@example.invalid',1,NULL,'2026-01-01','2026-01-02');`;

function fixtures(root, { stale = false, organization = "possee41", sourceSchemaTables = ["user"] } = {}) {
  const observedAt = new Date(now - (stale ? 11 : 1) * 60_000).toISOString();
  const freeze = {
    freezeVerified: true, githubFreeze: true, repository: "possee41/docentetuc",
    ref: "refs/heads/candidate/turso-stage7-consolidated-20261202",
    runAttempt: 1, runId, candidateSha: sha, operationId, checkedAt: observedAt,
    otherActiveRuns: 0, activeWorkflowStatusesChecked: ACTIVE_RUN_STATUSES,
    writerWorkflowGates: { verified: true, checked: D1_WRITER_WORKFLOWS.length },
    branchProtection: { verified: true },
    workers: FREEZE_WORKERS.map(name => ({
      name, maintenanceMode: true, activeVersionVerified: true,
      gateInCodeVerified: true, effectiveGateVerified: true, failedChecks: [],
    })),
  };
  const turso = {
    provider: "turso", decision: "allow", operationId, candidateSha: sha, runId,
    runAttempt: 1, repository: "possee41/docentetuc",
    ref: "refs/heads/candidate/turso-stage7-consolidated-20261202", observedAt,
    organization, scope: "organization", organizationBudgetEnforced: true,
    freePlanConfirmed: true, overages: false,
    migrationReservationPrepared: true, migrationReservationCovered: true,
    metrics: [
      { name: "rows_read", limit: 500_000_000, projectedUsed: 4_000_000, reserved: 3_001_000, projectedPercent: 1 },
      { name: "rows_written", limit: 10_000_000, projectedUsed: 2_000_000, reserved: 1_501_000, projectedPercent: 35 },
      { name: "storage_bytes", limit: 5_000_000_000, projectedUsed: 100_000_000, reserved: 801_000_000, projectedPercent: 18 },
      { name: "bytes_synced", limit: 3_000_000_000, projectedUsed: 1, reserved: 801_000_000, projectedPercent: 27 },
    ],
  };
  const freezePath = join(root, "freeze.json");
  const attestationPath = join(root, "turso.json");
  const sourceSchemaPath = join(root, "source-schema.json");
  const manifestPath = join(root, "manifest.json");
  const sourceSchema = {
    schemaVersion: 1,
    checkedAt: observedAt,
    repository: "possee41/docentetuc",
    ref: "refs/heads/candidate/turso-stage7-consolidated-20261202",
    runId,
    runAttempt: 1,
    candidateSha: sha,
    operationId,
    ledgerOperationId: "second-migration-20261209-e5a26dc4d1525a9d",
    tables: [...new Set(sourceSchemaTables)].sort(),
    tablesSha256: createHash("sha256").update(JSON.stringify([...new Set(sourceSchemaTables)].sort())).digest("hex"),
    tableCount: new Set(sourceSchemaTables).size,
    unknownTables: [],
    queryCount: 1,
    rowsRead: sourceSchemaTables.length,
    rowsWritten: 0,
    metricsComplete: true,
    readOnlyQueryVerified: true,
    mutationAttempted: false,
    rowValuesIncluded: false,
    credentialValuesIncluded: false,
    exportStarted: false,
  };
  return Promise.all([
    writeFile(freezePath, JSON.stringify(freeze)),
    writeFile(attestationPath, JSON.stringify(turso)),
    writeFile(sourceSchemaPath, JSON.stringify(sourceSchema)),
  ]).then(() => ({ freezePath, attestationPath, sourceSchemaPath, manifestPath }));
}

function environment(paths) {
  return {
    GITHUB_REPOSITORY: "possee41/docentetuc",
    GITHUB_REF: "refs/heads/candidate/turso-stage7-consolidated-20261202",
    GITHUB_RUN_ID: runId,
    GITHUB_RUN_ATTEMPT: "1",
    GITHUB_SHA: sha,
    CANDIDATE_SHA: sha,
    OPERATION_ID: operationId,
    LEDGER_OPERATION_ID: "second-migration-20261209-e5a26dc4d1525a9d",
    D1_EXPORT_VERIFICATION_CONFIRMED: "true",
    D1_EXPORT_TOKEN: "synthetic-cloudflare-token",
    D1_ACCOUNT_ID: "a".repeat(32),
    D1_DATABASE_ID: "12345678-1234-1234-1234-123456789abc",
    D1_DATABASE_NAME: "docentetuc-db",
    D1_WRITER_FREEZE_REPORT_FILE: paths.freezePath,
    TURSO_ATTESTATION_FILE: paths.attestationPath,
    D1_EXPORT_SOURCE_SCHEMA_REPORT_FILE: paths.sourceSchemaPath,
    D1_EXPORT_VERIFICATION_MANIFEST_FILE: paths.manifestPath,
    D1_TURSO_MAX_ROWS: "750000",
    D1_TURSO_MAX_BYTES: "200000000",
  };
}

function successfulFetch({ changedBookmark = false, failStart = false } = {}) {
  const calls = [];
  let polls = 0;
  const fetcher = async (url, options = {}) => {
    calls.push({ url: String(url), method: options.method, body: options.body });
    if (String(url).endsWith("/user/tokens/verify"))
      return Response.json({ success: true, result: { status: "active" } });
    if (String(url).includes("/d1/database/") && !String(url).endsWith("/export"))
      return Response.json({ success: true, result: { uuid: "12345678-1234-1234-1234-123456789abc", name: "docentetuc-db" } });
    if (String(url).endsWith("/export")) {
      const body = JSON.parse(options.body);
      if (!body.current_bookmark) {
        if (failStart) throw new TypeError("ambiguous transport error");
        return new Response(JSON.stringify({
          success: true, result: { status: "active", at_bookmark: "bookmark-1" },
        }), { status: 202, headers: { "content-type": "application/json" } });
      }
      polls++;
      return Response.json({
        success: true,
        result: { status: "complete", success: true,
          at_bookmark: changedBookmark ? "bookmark-changed" : body.current_bookmark,
          result: { signed_url: "https://download.invalid/signed-export" } },
      });
    }
    if (String(url) === "https://download.invalid/signed-export") return new Response(sql);
    throw new Error("unexpected request");
  };
  return { fetcher, calls, get polls() { return polls; } };
}

test("official export verification starts exactly once, polls its bookmark, and emits no SQL or row values", async () => {
  const root = await mkdtemp(join(tmpdir(), "d1-export-equivalence-test-"));
  try {
    const paths = await fixtures(root);
    const network = successfulFetch();
    const report = await runD1ExportEquivalence({
      env: environment(paths), fetcher: network.fetcher, now: () => now, wait: async () => {},
    });
    const manifest = JSON.parse(await readFile(paths.manifestPath, "utf8"));
    const starts = network.calls.filter(call => call.method === "POST" && call.url.endsWith("/export") &&
      !JSON.parse(call.body).current_bookmark);
    const polls = network.calls.filter(call => call.method === "POST" && call.url.endsWith("/export") &&
      JSON.parse(call.body).current_bookmark);
    assert.equal(report.ok, true);
    assert.equal(manifest.export.requestCount, 1);
    assert.equal(starts.length, 1);
    assert.equal(polls.length, 1);
    assert.equal(network.polls, 1);
    assert.equal(JSON.stringify(manifest).includes("private@example.invalid"), false);
    assert.equal(JSON.stringify(manifest).includes("signed-export"), false);
    assert.equal(manifest.sensitiveRowsIncluded, false);
    assert.equal(manifest.exportSqlIncluded, false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("an ambiguous export-start failure is terminal and is never retried", async () => {
  const root = await mkdtemp(join(tmpdir(), "d1-export-equivalence-test-"));
  try {
    const paths = await fixtures(root);
    const network = successfulFetch({ failStart: true });
    await assert.rejects(runD1ExportEquivalence({
      env: environment(paths), fetcher: network.fetcher, now: () => now, wait: async () => {},
    }), /D1_EXPORT_START_FAILED_NO_RETRY/);
    assert.equal(network.calls.filter(call => call.method === "POST" && call.url.endsWith("/export")).length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a stale freeze attestation blocks before starting the export", async () => {
  const root = await mkdtemp(join(tmpdir(), "d1-export-equivalence-test-"));
  try {
    const paths = await fixtures(root, { stale: true });
    const network = successfulFetch();
    await assert.rejects(runD1ExportEquivalence({
      env: environment(paths), fetcher: network.fetcher, now: () => now, wait: async () => {},
    }), /CLOUDFLARE_EVIDENCE_STALE_OR_MISMATCHED/);
    assert.equal(network.calls.some(call => call.method === "POST" && call.url.endsWith("/export")), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a Turso attestation for another organization blocks before starting the export", async () => {
  const root = await mkdtemp(join(tmpdir(), "d1-export-equivalence-test-"));
  try {
    const paths = await fixtures(root, { organization: "another-org" });
    const network = successfulFetch();
    await assert.rejects(runD1ExportEquivalence({
      env: environment(paths), fetcher: network.fetcher, now: () => now, wait: async () => {},
    }), /TURSO_ATTESTATION_DENIED/);
    assert.equal(network.calls.some(call => call.method === "POST" && call.url.endsWith("/export")), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("an invalid source schema artifact blocks before starting the export", async () => {
  const root = await mkdtemp(join(tmpdir(), "d1-export-equivalence-test-"));
  try {
    const paths = await fixtures(root);
    await writeFile(paths.sourceSchemaPath, JSON.stringify({ schemaVersion: 1, tables: ["user"], tablesSha256: "0".repeat(64) }));
    const network = successfulFetch();
    await assert.rejects(runD1ExportEquivalence({
      env: environment(paths), fetcher: network.fetcher, now: () => now, wait: async () => {},
    }), /SOURCE_SCHEMA_INVALID/);
    assert.equal(network.calls.some(call => call.method === "POST" && call.url.endsWith("/export")), false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("an export whose table manifest differs from the read-only D1 schema is rejected", async () => {
  const root = await mkdtemp(join(tmpdir(), "d1-export-equivalence-test-"));
  try {
    const paths = await fixtures(root, { sourceSchemaTables: ["account", "user"] });
    const network = successfulFetch();
    await assert.rejects(runD1ExportEquivalence({
      env: environment(paths), fetcher: network.fetcher, now: () => now, wait: async () => {},
    }), /D1_EXPORT_VERIFICATION_SOURCE_SCHEMA_CHANGED/);
    assert.equal(network.calls.filter(call => call.method === "POST" && call.url.endsWith("/export") &&
      !JSON.parse(call.body).current_bookmark).length, 1);
    await assert.rejects(readFile(paths.manifestPath));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test("a changed export bookmark aborts without requesting a new export", async () => {
  const root = await mkdtemp(join(tmpdir(), "d1-export-equivalence-test-"));
  try {
    const paths = await fixtures(root);
    const network = successfulFetch({ changedBookmark: true });
    await assert.rejects(runD1ExportEquivalence({
      env: environment(paths), fetcher: network.fetcher, now: () => now, wait: async () => {},
    }), /D1_EXPORT_POLL_FAILED_NO_RETRY/);
    assert.equal(network.calls.filter(call => call.method === "POST" && call.url.endsWith("/export") &&
      !JSON.parse(call.body).current_bookmark).length, 1);
  } finally { await rm(root, { recursive: true, force: true }); }
});
