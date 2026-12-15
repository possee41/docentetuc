import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, chmod, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";
import { auditD1SqlExport } from "./audit-d1-sql-export.mjs";
import { fingerprintD1Export, openD1SqlExport } from "./d1-export-migration.mjs";
import { openCompletedD1BatchSnapshot } from "./d1-batch-extraction.mjs";
import { verifyProviderPreflightPair } from "./verify-provider-preflight-pair.mjs";
import { markD1TursoCutover, readD1MigrationState, rollbackAfterCutover, rollbackBeforeCutover, runD1TursoMigration } from "./d1-turso-migration-runner.mjs";
import { createD1Rest } from "./d1-rest.mjs";
import { verifyD1WriterFreeze } from "./verify-d1-writer-freeze.mjs";
import { PRIVATE_SOURCE_ARCHIVE_SCHEMA } from "./private-source-archive-schema.mjs";
import { migrationStage } from "./migration-safe-error.mjs";

const fail = code => { throw new Error(code); };
const required = (name, env = process.env) => { const value = env[name]; if (!value) fail(`MIGRATION_CONFIG_MISSING_${name}`); return value; };

export function migrationReservation({ maxRows, maxBytes }) {
  if (!Number.isSafeInteger(maxRows) || maxRows < 1 || !Number.isSafeInteger(maxBytes) || maxBytes < 1) fail("MIGRATION_CAP_INVALID");
  const reservation = { rows_read: maxRows * 4 + 1000, rows_written: maxRows * 2 + 1000,
    storage_bytes: maxBytes * 4 + 1_000_000, bytes_synced: maxBytes * 4 + 1_000_000 };
  if (Object.values(reservation).some(value => !Number.isSafeInteger(value))) fail("MIGRATION_CAP_INVALID");
  return reservation;
}

export function assertMigrationExecutionAuthorized({ mode, execute }) {
  if (!new Set(["migrate", "rollback-before-cutover", "rollback-after-cutover"]).has(mode)) fail("D1_TURSO_MODE_INVALID");
  if (execute !== true) fail("D1_TURSO_EXECUTE_REQUIRED");
}

export function assertPairedBudget(cloudflare, turso, { maxRows, maxBytes, d1RowsReserved = maxRows }) {
  const reserved = migrationReservation({ maxRows, maxBytes });
  if (cloudflare.decision !== "allow" || cloudflare.safeToStart !== true || cloudflare.d1BudgetOk !== true ||
      cloudflare.workersBudgetOk !== true || cloudflare.storageStatus !== "OK" ||
      !Number.isSafeInteger(d1RowsReserved) || d1RowsReserved < 0 ||
      !Number.isSafeInteger(cloudflare.readHeadroom) || cloudflare.readHeadroom <= 0 ||
      !Number.isSafeInteger(cloudflare.writeHeadroom) || cloudflare.writeHeadroom <= 0 ||
      !Number.isSafeInteger(cloudflare.runRowsRead) || cloudflare.runRowsRead < d1RowsReserved ||
      !Number.isSafeInteger(cloudflare.runRowsWritten) || cloudflare.runRowsWritten < 0 ||
      typeof cloudflare.d1QueryCompletedAt !== "string" || !Number.isFinite(Date.parse(cloudflare.d1QueryCompletedAt))) fail("MIGRATION_CLOUDFLARE_RESERVATION_DENIED");
  if (turso.decision !== "allow" || turso.organizationBudgetEnforced !== true || turso.freePlanConfirmed !== true || turso.overages !== false) fail("MIGRATION_TURSO_RESERVATION_DENIED");
  const remaining = new Map((turso.metrics || []).map(metric => [metric.name, Number(metric.limit) - Number(metric.projectedUsed)]));
  for (const [metric, amount] of Object.entries(reserved)) if (!Number.isFinite(remaining.get(metric)) || remaining.get(metric) < amount) fail(`MIGRATION_TURSO_RESERVATION_DENIED_${metric.toUpperCase()}`);
  return reserved;
}

export async function verifyCloudflareExportToken(token, fetcher = fetch) {
  let response;
  try { response = await fetcher("https://api.cloudflare.com/client/v4/user/tokens/verify", {
    method: "GET", headers: { Authorization: `Bearer ${token}`, Accept: "application/json" }, signal: AbortSignal.timeout(15_000),
  }); } catch { fail("D1_EXPORT_TOKEN_CHECK_FAILED"); }
  let body;
  try { body = await response.json(); } catch { fail("D1_EXPORT_TOKEN_CHECK_FAILED"); }
  if (!response.ok || body?.success !== true || body?.result?.status !== "active") fail("D1_EXPORT_TOKEN_NOT_ACTIVE");
  return { active: true, credentialValueIncluded: false };
}

export async function initializePrivateMigrationLedger(client, readMigration = path => readFile(new URL(`../turso/private-migrations/${path}`, import.meta.url), "utf8")) {
  const names = new Set((await client.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")).rows.map(row => String(row.name)));
  const core = ["user", "session", "account", "profiles", "news_items", "news_sources", "turso_public_catalog_outbox"];
  if (names.has("d1_migration_runs")) {
    const triggers = await client.execute("SELECT sql FROM sqlite_master WHERE type='trigger' AND name LIKE 'trg_private_news_%'");
    if (!core.every(name => names.has(name)) || !names.has("d1_migration_receipts") || !triggers.rows.length ||
      triggers.rows.some(row => !String(row.sql || "").includes("d1_migration_runs WHERE status='importing'"))) fail("D1_MIGRATION_PRIVATE_SCHEMA_PARTIAL");
    let upgraded = false;
    if (!names.has("juntas_document_revisions") || !names.has("sync_state")) {
      await migrationStage("private_archive_schema", () => client.executeMultiple(PRIVATE_SOURCE_ARCHIVE_SCHEMA));
      upgraded = true;
    }
    if (!names.has("admin_operations")) {
      await migrationStage("private_admin_operations", async () => client.executeMultiple(await readMigration("0006_admin_operations.sql")));
      upgraded = true;
    }
    if (upgraded) {
      const archiveUpgrade = !names.has("juntas_document_revisions") || !names.has("sync_state");
      return { initialized: true, mode: !names.has("admin_operations") && !archiveUpgrade ? "additive-admin-upgrade"
        : archiveUpgrade && names.has("admin_operations") ? "additive-archive-upgrade" : "additive-schema-upgrade" };
    }
    return { initialized: false, mode: "already-ready" };
  }
  const migrations = names.size === 0 ? ["0001_auth_identity.sql", "0002_private_account_data.sql", "0003_private_news_editorial.sql", "0004_private_runtime_state.sql", "0005_d1_migration_control.sql", "0006_admin_operations.sql"]
    : core.every(name => names.has(name)) ? ["0005_d1_migration_control.sql", "0006_admin_operations.sql"] : null;
  if (!migrations) fail("D1_MIGRATION_PRIVATE_SCHEMA_PARTIAL");
  for (const file of migrations) await migrationStage("private_schema_migrations",
    async () => client.executeMultiple(await readMigration(file)));
  await migrationStage("private_archive_schema", () => client.executeMultiple(PRIVATE_SOURCE_ARCHIVE_SCHEMA));
  if (names.size === 0) {
    // These rows are migration defaults, not imported account state. Removing
    // them only on a newly empty destination lets the source snapshot supply
    // the exact singleton state and keeps reconciliation exact.
    for (const table of ["news_automation_control", "fdci_import_checkpoint", "fdci_automation_control", "fdci_delta_state", "external_notice_cycle"])
      await migrationStage("private_default_cleanup", () => client.execute(`DELETE FROM "${table}" WHERE id=1`));
  }
  const after = new Set((await client.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")).rows.map(row => String(row.name)));
  if (!core.every(name => after.has(name)) || !after.has("d1_migration_runs") || !after.has("d1_migration_receipts")) fail("D1_MIGRATION_PRIVATE_SCHEMA_INIT_FAILED");
  return { initialized: true, mode: names.size === 0 ? "new-private-target" : "additive-ledger-upgrade" };
}

export async function runOfficialD1ExportMigration({ env = process.env, spawnExport = spawn, now = Date.now } = {}) {
  if (env.D1_TURSO_APPLY_APPROVED !== "true") fail("D1_MIGRATION_APPROVAL_REQUIRED");
  if (env.GITHUB_REPOSITORY !== "possee41/docentetuc" || env.GITHUB_REF !== "refs/heads/candidate/turso-stage7-consolidated-20261202" ||
      !/^[a-f0-9]{40}$/.test(env.GITHUB_SHA || "") || env.GITHUB_SHA !== env.CANDIDATE_SHA) fail("D1_MIGRATION_REF_NOT_AUTHORIZED");
  const operationId = required("OPERATION_ID", env);
  const mode = env.D1_TURSO_MODE || "migrate";
  const sourceMode = env.D1_TURSO_SOURCE_MODE || "official-export";
  if (!new Set(["official-export", "batch-spool"]).has(sourceMode)) fail("D1_TURSO_SOURCE_MODE_INVALID");
  assertMigrationExecutionAuthorized({ mode, execute: env.D1_TURSO_EXECUTE === "true" });
  if (env.GITHUB_RUN_ATTEMPT !== "1") fail("D1_TURSO_FIRST_ATTEMPT_REQUIRED");
  const identity = { operationId, candidateSha: env.GITHUB_SHA, runId: env.GITHUB_RUN_ID, repository: env.GITHUB_REPOSITORY, ref: env.GITHUB_REF };
  const [cloudflare, turso] = await Promise.all([env.CLOUDFLARE_PREFLIGHT_REPORT, env.TURSO_PREFLIGHT_REPORT].map(async path => {
    if (!path) fail("MIGRATION_PAIRED_PREFLIGHT_REQUIRED");
    return JSON.parse(await readFile(path, "utf8"));
  }));
  const pair = verifyProviderPreflightPair({ cloudflare, turso, ...identity, now: now() });
  if (!pair.ok) fail("MIGRATION_PAIRED_PREFLIGHT_DENIED");
  const maxRows = Number(required("D1_TURSO_MAX_ROWS", env));
  const maxBytes = Number(required("D1_TURSO_MAX_BYTES", env));
  const d1RowsReserved = sourceMode === "batch-spool" ? 100_000 : maxRows;
  const reserved = assertPairedBudget(cloudflare, turso, { maxRows, maxBytes, d1RowsReserved });

  const exportToken = env.D1_EXPORT_TOKEN || null;
  if ((sourceMode === "official-export" || mode === "rollback-after-cutover") && !exportToken) fail("MIGRATION_CONFIG_MISSING_D1_EXPORT_TOKEN");
  const publicUrl = required("TURSO_PUBLIC_DATABASE_URL", env), publicToken = required("TURSO_PUBLIC_AUTH_TOKEN", env);
  const privateUrl = required("TURSO_PRIVATE_DATABASE_URL", env), privateToken = required("TURSO_PRIVATE_AUTH_TOKEN", env);
  const publicClient = createClient({ url: publicUrl, authToken: publicToken });
  const privateClient = createClient({ url: privateUrl, authToken: privateToken });
  let source;
  let batchSnapshot;
  let audit;
  let tempDir;
  const writerFreezeEvidence = [];
  const assertWritersFrozen = async stage => {
    if (!verifyProviderPreflightPair({ cloudflare, turso, ...identity, now: now() }).ok) fail("MIGRATION_PAIRED_PREFLIGHT_EXPIRED");
    const evidence = await verifyD1WriterFreeze();
    const report = { stage, ...evidence };
    writerFreezeEvidence.push(report);
    if (env.D1_WRITER_FREEZE_REPORT_FILE) await writeFile(env.D1_WRITER_FREEZE_REPORT_FILE,
      `${JSON.stringify(writerFreezeEvidence, null, 2)}\n`, { mode: 0o600 });
  };
  try {
    if (exportToken) await verifyCloudflareExportToken(exportToken);
    else if (env.D1_READ_TOKEN) await verifyCloudflareExportToken(env.D1_READ_TOKEN);
    // Credential and schema checks are read-only and happen before D1 export.
    await publicClient.execute("SELECT 1");
    await privateClient.execute("SELECT 1");
    if (publicUrl === privateUrl) fail("D1_MIGRATION_TARGETS_MUST_BE_SEPARATE");
    await assertWritersFrozen("before-private-ledger-initialization");
    await initializePrivateMigrationLedger(privateClient);
    const publicSchema = await publicClient.execute("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('news_items','news_sources')");
    if (publicSchema.rows.length !== 2) fail("D1_MIGRATION_PUBLIC_SCHEMA_NOT_INITIALIZED");
    await assertWritersFrozen(sourceMode === "official-export" ? "before-export" : "before-batch-snapshot-use");
    if (sourceMode === "official-export") {
      tempDir = await mkdtemp(join(tmpdir(), "docentetuc-d1-export-"));
      await chmod(tempDir, 0o700);
      const dumpPath = join(tempDir, "d1-export.sql");
      const args = ["exec", "wrangler", "d1", "export", env.D1_DATABASE_NAME || "docentetuc-db", "--remote", "--output", dumpPath,
        "--skip-confirmation", "--config", "wrangler.cloudflare.jsonc"];
      await assertWritersFrozen("before-export");
      await new Promise((resolvePromise, reject) => {
        const child = spawnExport("pnpm", args, { cwd: env.GITHUB_WORKSPACE || process.cwd(), env: { ...env, CLOUDFLARE_API_TOKEN: exportToken, CI: "1" }, stdio: "ignore", shell: process.platform === "win32" });
        child.once("error", () => reject(new Error("D1_EXPORT_PROCESS_FAILED")));
        child.once("exit", code => code === 0 ? resolvePromise(code) : reject(new Error("D1_EXPORT_FAILED")));
      });
      await chmod(dumpPath, 0o600);
      const sql = await readFile(dumpPath, "utf8");
      audit = auditD1SqlExport(sql);
      if (!audit.readyForReview) fail("D1_EXPORT_AUDIT_REJECTED");
      if (audit.rowCount > maxRows || Buffer.byteLength(sql) > maxBytes) fail("D1_MIGRATION_CAP_EXCEEDED");
      source = openD1SqlExport(sql);
    } else {
      batchSnapshot = await openCompletedD1BatchSnapshot({ dataPath: required("D1_BATCH_SPOOL_PATH", env),
        ledgerPath: env.D1_BATCH_LEDGER_PATH || undefined, operationId,
        sourceDatabaseId: required("D1_DATABASE_ID", env), candidateSha: env.CANDIDATE_SHA });
      if (batchSnapshot.manifest.sourceRows > maxRows || batchSnapshot.manifest.sourceResponseBytes > maxBytes)
        fail("D1_MIGRATION_CAP_EXCEEDED");
      const preflightAt = Date.parse(cloudflare.d1QueryCompletedAt), snapshotAt = Date.parse(batchSnapshot.manifest.completedAt || "");
      if (!Number.isFinite(preflightAt) || !Number.isFinite(snapshotAt) || preflightAt < snapshotAt)
        fail("MIGRATION_BATCH_SNAPSHOT_AFTER_CLOUDFLARE_PREFLIGHT");
      source = batchSnapshot.source;
      audit = { readyForReview: true, tableCount: batchSnapshot.manifest.tableCount, rowCount: batchSnapshot.manifest.sourceRows,
        localSqliteBytes: batchSnapshot.manifest.snapshotFilesBytes, schemaSha256: batchSnapshot.manifest.schemaSha256 };
    }
    const targets = { public: publicClient, private: privateClient };
    if (mode === "rollback-before-cutover") {
      await assertWritersFrozen("before-rollback");
      const state = await readD1MigrationState(privateClient, operationId, { maxReceipts: maxRows });
      if (state.run?.source_sha256 !== fingerprintD1Export(source)) fail("D1_MIGRATION_SOURCE_CHANGED");
      const result = await rollbackBeforeCutover({ source, targets, ledger: privateClient, operationId, approved: true });
      return { operationId, status: "rolled_back", deletedRows: result.deletedRows, alreadyAbsent: result.alreadyAbsent,
        writerFreezeEvidence, audit: { tableCount: audit.tableCount, rowCount: audit.rowCount, localSqliteBytes: audit.localSqliteBytes,
          schemaSha256: audit.schemaSha256 }, reserved, credentialValuesIncluded: false };
    }
    let result;
    if (mode === "rollback-after-cutover") {
      const d1Writer = createD1Rest({ accountId: required("D1_ACCOUNT_ID", env), databaseId: required("D1_DATABASE_ID", env),
        token: exportToken, maxRequests: 10_000, maxBatchStatements: 100,
        checkBudget: (metrics, request = {}) => {
          const readLimit = cloudflare.runRowsRead;
          const writeLimit = cloudflare.runRowsWritten;
          if (metrics.rowsRead + (request.phase === "before" ? request.estimatedRead || 0 : 0) > readLimit ||
              metrics.rowsWritten + (request.phase === "before" ? request.estimatedWrite || 0 : 0) > writeLimit) fail("D1_ROLLBACK_CUMULATIVE_BUDGET_EXHAUSTED");
        } });
      try {
        result = await rollbackAfterCutover({ source, targets, d1Writer, ledger: privateClient, operationId, approved: true,
          maxRowsScanned: maxRows, authorizeBudget: async budget => {
            if (!verifyProviderPreflightPair({ cloudflare, turso, ...identity, now: now() }).ok) fail("MIGRATION_PAIRED_PREFLIGHT_EXPIRED");
            if (budget.rowsReadMax > maxRows || budget.rowsScanned > maxRows || budget.d1ReadsMax > maxRows || budget.d1WritesMax > maxRows)
              fail("D1_ROLLBACK_CUMULATIVE_BUDGET_EXHAUSTED");
          }, beforeReconcile: () => assertWritersFrozen("before-reverse-reconciliation") });
      } finally { d1Writer.close?.(); }
      return { operationId, status: result.status, changes: result.changes, applied: result.applied,
        alreadyCurrent: result.alreadyCurrent, d1Metrics: result.d1Metrics,
        writerFreezeEvidence, audit: { tableCount: audit.tableCount, rowCount: audit.rowCount, localSqliteBytes: audit.localSqliteBytes,
          schemaSha256: audit.schemaSha256 }, reserved, credentialValuesIncluded: false };
    }
    result = await runD1TursoMigration({ source, targets, ledger: privateClient, operationId,
      owner: `github-${env.GITHUB_RUN_ID}-${env.GITHUB_RUN_ATTEMPT || 1}`, authorized: env.D1_TURSO_APPLY_APPROVED === "true",
      rowLimit: 100, byteLimit: 10 * 1024 * 1024, maxCumulativeRows: maxRows, maxCumulativeBytes: maxBytes,
      beforeReconcile: () => assertWritersFrozen("before-reconciliation"),
      authorizeBatch: async current => {
        if (!verifyProviderPreflightPair({ cloudflare, turso, ...identity, now: now() }).ok) fail("MIGRATION_PAIRED_PREFLIGHT_EXPIRED");
        if (current.cumulativeRows + current.nextRowsMax > maxRows || current.cumulativeBytes + current.nextBytesMax > maxBytes) fail("MIGRATION_CUMULATIVE_CAP_EXHAUSTED");
      } });
    return { operationId, status: result.status, rows: result.rows, bytes: result.bytes, pages: result.pages,
      sourceSha256: result.sourceSha256, audit: { tableCount: audit.tableCount, rowCount: audit.rowCount,
        localSqliteBytes: audit.localSqliteBytes, schemaSha256: audit.schemaSha256 }, writerFreezeEvidence, reserved, credentialValuesIncluded: false };
  } finally {
      source?.close?.();
      batchSnapshot?.close?.();
    publicClient.close(); privateClient.close();
    if (tempDir) await rm(tempDir, { recursive: true, force: true });
  }
}

export { markD1TursoCutover };

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const result = await runOfficialD1ExportMigration();
    const sanitized = Object.fromEntries(Object.entries(result).filter(([key]) => key !== "sourceSha256"));
    console.log(JSON.stringify(sanitized));
  }
  catch (error) { console.error(/^[A-Z0-9_:-]{1,120}$/.test(error?.message || "") ? error.message : "D1_TURSO_MIGRATION_FAILED"); process.exitCode = 1; }
}
