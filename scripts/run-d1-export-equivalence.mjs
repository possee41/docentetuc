import { createHash } from "node:crypto";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { auditD1SqlExport } from "./audit-d1-sql-export.mjs";
import { fingerprintD1Export, fingerprintD1ExportProjections, openD1SqlExport } from "./d1-export-migration.mjs";
import { ACTIVE_RUN_STATUSES, D1_WRITER_WORKFLOWS } from "./d1-writer-workflow-gates.mjs";
import { FREEZE_WORKERS } from "./diagnose-d1-turso-migration.mjs";

const API = "https://api.cloudflare.com/client/v4";
const MAX_PREFLIGHT_AGE_MS = 10 * 60_000;
const DEFAULT_MAX_ROWS = 750_000;
const DEFAULT_MAX_BYTES = 200_000_000;
const POLL_INTERVAL_MS = 3_000;
const MAX_EXPORT_DURATION_MS = 25 * 60_000;
const fail = code => { throw new Error(code); };
const required = (env, name) => {
  if (!env[name]) fail(`D1_EXPORT_VERIFICATION_${name}_REQUIRED`);
  return env[name];
};
const safeEqual = (left, right) => typeof left === "string" && left === right;
const tableSetHash = tables => createHash("sha256").update(JSON.stringify(tables)).digest("hex");

function assertIdentity(env) {
  const runId = required(env, "GITHUB_RUN_ID");
  const sha = required(env, "GITHUB_SHA");
  const operationId = required(env, "OPERATION_ID");
  const ledgerOperationId = required(env, "LEDGER_OPERATION_ID");
  if (env.GITHUB_REPOSITORY !== "possee41/docentetuc" ||
      env.GITHUB_REF !== "refs/heads/candidate/turso-stage7-consolidated-20261202" ||
      !/^\d+$/.test(runId) || !/^[a-f0-9]{40}$/.test(sha) ||
      !safeEqual(sha, env.CANDIDATE_SHA) ||
      !new RegExp(`^d1-turso-export-verify-${runId}$`).test(operationId) ||
      ledgerOperationId !== "second-migration-20261209-e5a26dc4d1525a9d" ||
      env.GITHUB_RUN_ATTEMPT !== "1" ||
      env.D1_EXPORT_VERIFICATION_CONFIRMED !== "true") fail("D1_EXPORT_VERIFICATION_IDENTITY_OR_CONFIRMATION_INVALID");
  return { runId, candidateSha: sha, operationId, ledgerOperationId,
    repository: env.GITHUB_REPOSITORY, ref: env.GITHUB_REF };
}

function assertFresh(report, { identity, now, provider }) {
  const observed = Date.parse(provider === "cloudflare" ? report?.checkedAt : report?.observedAt);
  if (!Number.isFinite(observed) || now - observed < -30_000 || now - observed > MAX_PREFLIGHT_AGE_MS ||
      String(report?.runId) !== identity.runId ||
      report?.candidateSha !== identity.candidateSha ||
      report?.operationId !== identity.operationId ||
      report?.repository !== identity.repository || report?.ref !== identity.ref ||
      Number(report?.runAttempt) !== 1) fail(`D1_EXPORT_VERIFICATION_${provider.toUpperCase()}_EVIDENCE_STALE_OR_MISMATCHED`);
}

function assertFreezeEvidence(report, identity, now) {
  assertFresh(report, { identity, now, provider: "cloudflare" });
  if (report.freezeVerified !== true || report.githubFreeze !== true ||
      Number(report.otherActiveRuns) !== 0 ||
      report.writerWorkflowGates?.verified !== true ||
      report.writerWorkflowGates?.checked !== D1_WRITER_WORKFLOWS.length ||
      report.branchProtection?.verified !== true ||
      JSON.stringify(report.activeWorkflowStatusesChecked) !== JSON.stringify(ACTIVE_RUN_STATUSES) ||
      !Array.isArray(report.workers) ||
      JSON.stringify(report.workers.map(worker => worker.name)) !== JSON.stringify(FREEZE_WORKERS) ||
      report.workers.some(worker => worker.maintenanceMode !== true ||
        worker.activeVersionVerified !== true || worker.gateInCodeVerified !== true ||
        worker.effectiveGateVerified !== true || worker.failedChecks?.length)) {
    fail("D1_EXPORT_VERIFICATION_WRITER_FREEZE_NOT_VERIFIED");
  }
}

function assertTursoAttestation(attestation, identity, now, env) {
  assertFresh(attestation, { identity, now, provider: "turso" });
  const maxRows = Number(env.D1_TURSO_MAX_ROWS || DEFAULT_MAX_ROWS);
  const maxBytes = Number(env.D1_TURSO_MAX_BYTES || DEFAULT_MAX_BYTES);
  const expected = {
    rows_read: maxRows * 4 + 1_000,
    rows_written: maxRows * 2 + 1_000,
    storage_bytes: maxBytes * 4 + 1_000_000,
    bytes_synced: maxBytes * 4 + 1_000_000,
  };
  if (![maxRows, maxBytes, ...Object.values(expected)].every(Number.isSafeInteger) ||
      maxRows < 1 || maxBytes < 1) fail("D1_EXPORT_VERIFICATION_TURSO_RESERVATION_INVALID");
  const metrics = new Map((attestation.metrics || []).map(metric => [metric.name, metric]));
  if (attestation.provider !== "turso" || attestation.decision !== "allow" ||
      attestation.organization !== "possee41" || attestation.scope !== "organization" ||
      attestation.organizationBudgetEnforced !== true || attestation.freePlanConfirmed !== true ||
      attestation.overages !== false || attestation.migrationReservationPrepared !== true ||
      attestation.migrationReservationCovered !== true ||
      Object.entries(expected).some(([name, minimum]) => {
        const metric = metrics.get(name);
        return !metric || !Number.isSafeInteger(metric.limit) || !Number.isSafeInteger(metric.projectedUsed) ||
          !Number.isSafeInteger(metric.reserved) || metric.reserved < minimum ||
          metric.limit - metric.projectedUsed < 0 || !Number.isFinite(metric.projectedPercent) ||
          metric.projectedPercent > 75;
      })) fail("D1_EXPORT_VERIFICATION_TURSO_ATTESTATION_DENIED");
}

function assertSourceSchema(schema, identity) {
  const tables = schema?.tables;
  if (schema?.schemaVersion !== 1 || schema.repository !== identity.repository ||
      schema.ref !== identity.ref || String(schema.runId) !== identity.runId ||
      schema.runAttempt !== 1 || schema.candidateSha !== identity.candidateSha ||
      schema.operationId !== identity.operationId ||
      schema.ledgerOperationId !== identity.ledgerOperationId ||
      schema.tableCount !== tables?.length || schema.queryCount !== 1 ||
      !Number.isSafeInteger(schema.rowsRead) || schema.rowsRead < 0 ||
      schema.rowsWritten !== 0 || schema.metricsComplete !== true ||
      schema.readOnlyQueryVerified !== true || schema.mutationAttempted !== false ||
      schema.exportStarted !== false || !Array.isArray(tables) || !tables.length ||
      tables.some(table => typeof table !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(table)) ||
      JSON.stringify(tables) !== JSON.stringify([...new Set(tables)].sort()) ||
      tableSetHash(tables) !== schema.tablesSha256 ||
      !Array.isArray(schema.unknownTables) || schema.unknownTables.length) {
    fail("D1_EXPORT_VERIFICATION_SOURCE_SCHEMA_INVALID");
  }
  return schema;
}

function assertExportSchemaMatches(audit, sourceSchema) {
  const exportedTables = (audit.tables || []).map(table => table.name).sort();
  if (JSON.stringify(exportedTables) !== JSON.stringify(sourceSchema.tables))
    fail("D1_EXPORT_VERIFICATION_SOURCE_SCHEMA_CHANGED");
}

async function jsonResponse(response, code) {
  let payload;
  try { payload = await response.json(); } catch { fail(code); }
  if (!response.ok || payload?.success !== true) fail(code);
  return payload;
}

async function verifyExportToken(token, fetcher) {
  let response;
  try {
    response = await fetcher(`${API}/user/tokens/verify`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(20_000),
    });
  } catch { fail("D1_EXPORT_VERIFICATION_TOKEN_CHECK_FAILED"); }
  const payload = await jsonResponse(response, "D1_EXPORT_VERIFICATION_TOKEN_CHECK_FAILED");
  if (payload.result?.status !== "active") fail("D1_EXPORT_VERIFICATION_TOKEN_NOT_ACTIVE");
}

async function verifyDatabaseIdentity({ accountId, databaseId, databaseName, token, fetcher }) {
  let response;
  try {
    response = await fetcher(`${API}/accounts/${encodeURIComponent(accountId)}/d1/database/${encodeURIComponent(databaseId)}?fields=uuid,name`,
      { method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
        signal: AbortSignal.timeout(20_000) });
  } catch { fail("D1_EXPORT_VERIFICATION_DATABASE_IDENTITY_FAILED"); }
  const payload = await jsonResponse(response, "D1_EXPORT_VERIFICATION_DATABASE_IDENTITY_FAILED");
  if (payload.result?.uuid !== databaseId || payload.result?.name !== databaseName)
    fail("D1_EXPORT_VERIFICATION_DATABASE_IDENTITY_MISMATCH");
}

async function startAndPollExport({ url, token, fetcher, wait, now }) {
  // This is the only export-start request. A transport error or failed response
  // is terminal; only polls carrying the returned bookmark may follow it.
  const startedAt = now();
  let response;
  try {
    response = await fetcher(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ output_format: "polling", dump_options: { compatibility: "d1" } }),
      signal: AbortSignal.timeout(30_000),
    });
  } catch { fail("D1_EXPORT_START_FAILED_NO_RETRY"); }

  let payload;
  try { payload = await response.json(); } catch { fail("D1_EXPORT_START_FAILED_NO_RETRY"); }
  if (![200, 202].includes(response.status) || payload?.success !== true ||
      !["active", "complete", "error"].includes(payload.result?.status))
    fail("D1_EXPORT_START_FAILED_NO_RETRY");
  const bookmark = payload.result.at_bookmark;
  if (typeof bookmark !== "string" || !bookmark) fail("D1_EXPORT_BOOKMARK_MISSING_NO_RETRY");
  let result = payload.result;

  while (result.status === "active") {
    if (now() - startedAt >= MAX_EXPORT_DURATION_MS) fail("D1_EXPORT_POLL_DEADLINE_EXCEEDED_NO_RETRY");
    await wait(POLL_INTERVAL_MS);
    try {
      response = await fetcher(url, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json", "Content-Type": "application/json" },
        body: JSON.stringify({ output_format: "polling", current_bookmark: bookmark }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch { fail("D1_EXPORT_POLL_FAILED_NO_RETRY"); }
    try { payload = await response.json(); } catch { fail("D1_EXPORT_POLL_FAILED_NO_RETRY"); }
    if (![200, 202].includes(response.status) || payload?.success !== true ||
        !["active", "complete", "error"].includes(payload.result?.status) ||
        payload.result?.at_bookmark !== bookmark) fail("D1_EXPORT_POLL_FAILED_NO_RETRY");
    result = payload.result;
  }
  if (result.status !== "complete" || result.success !== true ||
      typeof result.result?.signed_url !== "string") fail("D1_EXPORT_TASK_FAILED_NO_RETRY");
  return { bookmark, signedUrl: result.result.signed_url, startedAt, completedAt: now() };
}

async function downloadExport(signedUrl, { fetcher, outputPath }) {
  let url;
  try { url = new URL(signedUrl); } catch { fail("D1_EXPORT_DOWNLOAD_URL_INVALID"); }
  if (url.protocol !== "https:") fail("D1_EXPORT_DOWNLOAD_URL_INVALID");
  let response;
  try { response = await fetcher(url, { method: "GET", signal: AbortSignal.timeout(120_000) }); }
  catch { fail("D1_EXPORT_DOWNLOAD_FAILED_NO_RETRY"); }
  if (!response.ok) fail("D1_EXPORT_DOWNLOAD_FAILED_NO_RETRY");
  let bytes;
  try { bytes = Buffer.from(await response.arrayBuffer()); } catch { fail("D1_EXPORT_DOWNLOAD_FAILED_NO_RETRY"); }
  if (!bytes.length) fail("D1_EXPORT_DOWNLOAD_EMPTY");
  await writeFile(outputPath, bytes, { mode: 0o600, flag: "wx" });
  await chmod(outputPath, 0o600);
  return { bytes, sha256: createHash("sha256").update(bytes).digest("hex") };
}

export async function runD1ExportEquivalence({
  env = process.env,
  fetcher = fetch,
  now = Date.now,
  wait = ms => new Promise(resolvePromise => setTimeout(resolvePromise, ms)),
} = {}) {
  const identity = assertIdentity(env);
  const exportToken = required(env, "D1_EXPORT_TOKEN");
  const accountId = required(env, "D1_ACCOUNT_ID");
  const databaseId = required(env, "D1_DATABASE_ID");
  const databaseName = required(env, "D1_DATABASE_NAME");
  const freezePath = required(env, "D1_WRITER_FREEZE_REPORT_FILE");
  const tursoAttestationPath = required(env, "TURSO_ATTESTATION_FILE");
  const sourceSchemaPath = required(env, "D1_EXPORT_SOURCE_SCHEMA_REPORT_FILE");
  const manifestPath = required(env, "D1_EXPORT_VERIFICATION_MANIFEST_FILE");
  if (!/^[a-f0-9]{32}$/i.test(accountId) || !/^[a-f0-9-]{36}$/i.test(databaseId))
    fail("D1_EXPORT_VERIFICATION_DATABASE_CONFIGURATION_INVALID");

  let freeze, turso, sourceSchema;
  try {
    [freeze, turso, sourceSchema] = await Promise.all([
      readFile(freezePath, "utf8").then(JSON.parse),
      readFile(tursoAttestationPath, "utf8").then(JSON.parse),
      readFile(sourceSchemaPath, "utf8").then(JSON.parse),
    ]);
  } catch { fail("D1_EXPORT_VERIFICATION_PREFLIGHT_ARTIFACTS_UNAVAILABLE"); }
  assertFreezeEvidence(freeze, identity, now());
  assertTursoAttestation(turso, identity, now(), env);
  assertSourceSchema(sourceSchema, identity);
  await verifyExportToken(exportToken, fetcher);
  await verifyDatabaseIdentity({ accountId, databaseId, databaseName, token: exportToken, fetcher });

  const exportUrl = `${API}/accounts/${encodeURIComponent(accountId)}/d1/database/${encodeURIComponent(databaseId)}/export`;
  const operation = await startAndPollExport({ url: exportUrl, token: exportToken, fetcher, wait, now });
  const tempDir = await mkdtemp(join(tmpdir(), "docentetuc-d1-equivalence-"));
  await chmod(tempDir, 0o700);
  const dumpPath = join(tempDir, "d1-export.sql");
  try {
    const downloaded = await downloadExport(operation.signedUrl, { fetcher, outputPath: dumpPath });
    const sql = downloaded.bytes.toString("utf8");
    const audit = auditD1SqlExport(sql);
    if (!audit.readyForReview || audit.foreignKeyViolations !== 0) fail("D1_EXPORT_AUDIT_REJECTED");
    assertExportSchemaMatches(audit, sourceSchema);
    const source = openD1SqlExport(sql);
    try {
      const manifest = {
        schemaVersion: 1,
        generatedAt: new Date(now()).toISOString(),
        repository: identity.repository,
        ref: identity.ref,
        runId: identity.runId,
        runAttempt: 1,
        candidateSha: identity.candidateSha,
        operationId: identity.operationId,
        ledgerOperationId: required(env, "LEDGER_OPERATION_ID"),
        export: {
          requestCount: 1,
          atBookmark: operation.bookmark,
          startedAt: new Date(operation.startedAt).toISOString(),
          completedAt: new Date(operation.completedAt).toISOString(),
          sqlBytes: downloaded.bytes.length,
          sqlSha256: downloaded.sha256,
        },
        audit: {
          tableCount: audit.tableCount,
          rowCount: audit.rowCount,
          localSqliteBytes: audit.localSqliteBytes,
          schemaSha256: audit.schemaSha256,
          foreignKeyViolations: audit.foreignKeyViolations,
        },
        sourceSchema: {
          tableCount: sourceSchema.tableCount,
          tablesSha256: sourceSchema.tablesSha256,
          queryCount: sourceSchema.queryCount,
          rowsRead: sourceSchema.rowsRead,
          rowsWritten: sourceSchema.rowsWritten,
        },
        sourceFingerprint: fingerprintD1Export(source),
        projectionManifest: fingerprintD1ExportProjections(source),
        sensitiveRowsIncluded: false,
        exportSqlIncluded: false,
      };
      if (manifest.sourceFingerprint !== manifest.projectionManifest.sourceFingerprint)
        fail("D1_EXPORT_FINGERPRINT_INCONSISTENT");
      await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o600, flag: "wx" });
      await chmod(manifestPath, 0o600);
      return { ok: true, manifest, credentialValuesIncluded: false };
    } finally { source.close(); }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const report = await runD1ExportEquivalence();
    process.stdout.write(`${JSON.stringify({
      ok: report.ok,
      runId: report.manifest.runId,
      operationId: report.manifest.operationId,
      requestCount: report.manifest.export.requestCount,
      sourceFingerprint: report.manifest.sourceFingerprint,
      tableCount: report.manifest.projectionManifest.tables.length,
      rowCount: report.manifest.audit.rowCount,
      sensitiveRowsIncluded: false,
      exportSqlIncluded: false,
      credentialValuesIncluded: false,
    })}\n`);
  } catch (error) {
    const code = /^[A-Z0-9_:-]{1,160}$/.test(error?.message || "")
      ? error.message : "D1_EXPORT_VERIFICATION_FAILED";
    process.stderr.write(`${code}\n`);
    process.exitCode = 1;
  }
}
