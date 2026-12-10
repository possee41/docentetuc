import { createHash } from "node:crypto";
import { chmod, mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createD1Rest } from "./d1-rest.mjs";
import { D1_TABLE_GROUPS } from "./audit-d1-sql-export.mjs";

const SCHEMA_SQL = "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name";
const MIGRATION_METADATA_TABLES = new Set(["d1_migrations", "__drizzle_migrations"]);
const SOURCE_TABLES = new Set([...Object.values(D1_TABLE_GROUPS).flat(), ...MIGRATION_METADATA_TABLES]);
const fail = (code, evidence) => {
  const error = new Error(code);
  if (evidence) error.evidence = evidence;
  throw error;
};
const required = (env, key) => {
  if (!env[key]) fail(`D1_EXPORT_SOURCE_SCHEMA_${key}_REQUIRED`);
  return env[key];
};
const tableSetHash = tables => createHash("sha256").update(JSON.stringify(tables)).digest("hex");

async function persistReport(env, report) {
  const path = resolve(required(env, "D1_EXPORT_SOURCE_SCHEMA_REPORT_FILE"));
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  await chmod(path, 0o600);
}

export async function probeD1ExportSourceSchema({
  env = process.env,
  fetcher = fetch,
  clientFactory = createD1Rest,
  now = () => new Date().toISOString(),
} = {}) {
  const repository = required(env, "GITHUB_REPOSITORY");
  const ref = required(env, "GITHUB_REF");
  const sha = required(env, "GITHUB_SHA");
  const candidateSha = required(env, "CANDIDATE_SHA");
  const runId = required(env, "GITHUB_RUN_ID");
  const operationId = required(env, "OPERATION_ID");
  const ledgerOperationId = required(env, "LEDGER_OPERATION_ID");
  if (repository !== "possee41/docentetuc" ||
      ref !== "refs/heads/candidate/turso-stage7-consolidated-20261202" ||
      !/^[a-f0-9]{40}$/.test(sha) || sha !== candidateSha ||
      !/^\d+$/.test(runId) || operationId !== `d1-turso-export-verify-${runId}` ||
      ledgerOperationId !== "second-migration-20261209-e5a26dc4d1525a9d" ||
      env.GITHUB_RUN_ATTEMPT !== "1") {
    fail("D1_EXPORT_SOURCE_SCHEMA_IDENTITY_INVALID");
  }

  const accountId = required(env, "D1_ACCOUNT_ID");
  const databaseId = required(env, "D1_DATABASE_ID");
  const token = required(env, "D1_READ_TOKEN");
  const reportPath = required(env, "D1_EXPORT_SOURCE_SCHEMA_REPORT_FILE");
  let db, result;
  try {
    db = clientFactory({
      accountId,
      databaseId,
      token,
      fetcher,
      maxRequests: 1,
    });
    result = await db.prepare(SCHEMA_SQL).all();
  } catch {
    const metrics = db?.metrics?.() || { requests: 0, rowsRead: 0, rowsWritten: 0 };
    const report = {
      schemaVersion: 1,
      checkedAt: now(),
      repository,
      ref,
      runId,
      runAttempt: 1,
      candidateSha,
      operationId,
      ledgerOperationId,
      tables: [],
      tablesSha256: tableSetHash([]),
      tableCount: 0,
      unknownTables: [],
      invalidTableNameCount: 0,
      queryCount: metrics.requests,
      rowsRead: metrics.rowsRead,
      rowsWritten: metrics.rowsWritten,
      metricsComplete: db?.metricsAreComplete?.() ?? false,
      readOnlyQueryVerified: false,
      mutationAttempted: false,
      credentialValuesIncluded: false,
      rowValuesIncluded: false,
      exportStarted: false,
      failureCode: "D1_EXPORT_SOURCE_SCHEMA_QUERY_FAILED",
    };
    await persistReport({ ...env, D1_EXPORT_SOURCE_SCHEMA_REPORT_FILE: reportPath }, report);
    fail("D1_EXPORT_SOURCE_SCHEMA_QUERY_FAILED", report);
  }
  const metrics = db.metrics();
  const tables = Array.isArray(result?.results)
    ? result.results.map(row => row?.name)
    : [];
  const validNames = tables.every(name =>
    typeof name === "string" && name.length > 0 && name.length <= 256 &&
    !/[\u0000-\u001f\u007f]/.test(name));
  const normalizedTables = validNames ? [...new Set(tables)].sort() : [];
  const unknownTables = normalizedTables.filter(name => !SOURCE_TABLES.has(name));
  const report = {
    schemaVersion: 1,
    checkedAt: now(),
    repository,
    ref,
    runId,
    runAttempt: 1,
    candidateSha,
    operationId,
    ledgerOperationId,
    tables: normalizedTables,
    tablesSha256: tableSetHash(normalizedTables),
    tableCount: normalizedTables.length,
    unknownTables,
    invalidTableNameCount: validNames ? 0 : tables.filter(name =>
      typeof name !== "string" || !name.length || name.length > 256 ||
      /[\u0000-\u001f\u007f]/.test(name)).length,
    queryCount: metrics.requests,
    rowsRead: metrics.rowsRead,
    rowsWritten: metrics.rowsWritten,
    metricsComplete: db.metricsAreComplete(),
    readOnlyQueryVerified: result?.meta?.rows_written === 0,
    mutationAttempted: false,
    rowValuesIncluded: false,
    credentialValuesIncluded: false,
    exportStarted: false,
    failureCode: null,
  };

  if (!validNames || !normalizedTables.length || metrics.requests !== 1 ||
      !db.metricsAreComplete() || metrics.rowsWritten !== 0 || result?.meta?.rows_written !== 0) {
    await persistReport(env, report);
    fail("D1_EXPORT_SOURCE_SCHEMA_READ_ONLY_CHECK_FAILED", report);
  }
  if (unknownTables.length) {
    await persistReport(env, report);
    fail("D1_EXPORT_SOURCE_SCHEMA_UNKNOWN_TABLES", report);
  }
  await persistReport(env, report);
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const report = await probeD1ExportSourceSchema();
    process.stdout.write(`${JSON.stringify({
      tableCount: report.tableCount,
      tables: report.tables,
      rowsRead: report.rowsRead,
      rowsWritten: report.rowsWritten,
      queryCount: report.queryCount,
      mutationAttempted: false,
      exportStarted: false,
      rowValuesIncluded: false,
      credentialValuesIncluded: false,
    })}\n`);
  } catch (error) {
    const code = /^[A-Z0-9_:-]{1,160}$/.test(error?.message || "")
      ? error.message : "D1_EXPORT_SOURCE_SCHEMA_FAILED";
    if (error?.evidence) process.stdout.write(`${JSON.stringify(error.evidence)}\n`);
    process.stderr.write(`${code}\n`);
    process.exitCode = 1;
  }
}
