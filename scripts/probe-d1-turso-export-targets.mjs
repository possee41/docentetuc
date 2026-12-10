import { createHash } from "node:crypto";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";
import { D1_EXPORT_PRIVATE_TABLES, D1_EXPORT_PUBLIC_TABLES } from "./d1-export-migration.mjs";

const rowsOf = result => result?.rows || result?.results || [];
const fail = (code, evidence) => {
  const error = new Error(code);
  if (evidence) error.evidence = evidence;
  throw error;
};
const quote = value => `"${String(value).replaceAll('"', '""')}"`;
const required = (env, name) => {
  if (!env[name]) fail(`D1_TURSO_TARGET_PROBE_${name}_REQUIRED`);
  return env[name];
};
const normalizedTarget = value => {
  try {
    const url = new URL(value);
    return `${url.protocol.toLowerCase()}//${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, "")}`;
  } catch { return null; }
};
const tableSetHash = tables => createHash("sha256").update(JSON.stringify(tables)).digest("hex");
const sourceTableForPublicProjection = table =>
  table === "fdci_import_checkpoint_public" ? "fdci_import_checkpoint" : table;

function readOnlyClient(client) {
  return {
    async execute(statement, ...args) {
      const sql = typeof statement === "string" ? statement : statement?.sql;
      if (typeof sql !== "string" || !/^\s*(?:SELECT\b|PRAGMA\s+table_info\s*\()/i.test(sql))
        fail("D1_TURSO_TARGET_PROBE_WRITE_SQL_BLOCKED");
      return client.execute(statement, ...args);
    },
    batch() { fail("D1_TURSO_TARGET_PROBE_BATCH_BLOCKED"); },
    executeMultiple() { fail("D1_TURSO_TARGET_PROBE_MULTIPLE_SQL_BLOCKED"); },
    close() { return client.close(); },
  };
}

async function persistReport(env, report) {
  const path = resolve(required(env, "D1_TURSO_TARGET_PROBE_REPORT_FILE"));
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  await chmod(path, 0o600);
}

async function readSourceSchema(env, identity) {
  const path = required(env, "D1_EXPORT_SOURCE_SCHEMA_REPORT_FILE");
  let schema;
  try { schema = JSON.parse(await readFile(path, "utf8")); }
  catch { fail("D1_TURSO_TARGET_PROBE_SOURCE_SCHEMA_UNAVAILABLE"); }
  const tables = schema?.tables;
  if (schema?.schemaVersion !== 1 || schema.repository !== identity.repository ||
      schema.ref !== identity.ref || schema.runId !== identity.runId ||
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
    fail("D1_TURSO_TARGET_PROBE_SOURCE_SCHEMA_INVALID");
  }
  return schema;
}

async function tableNames(target) {
  const result = await target.execute("SELECT name FROM sqlite_master WHERE type='table'");
  const names = rowsOf(result).map(row => row?.name);
  if (names.some(name => typeof name !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)))
    fail("D1_TURSO_TARGET_PROBE_SCHEMA_RESPONSE_INVALID");
  return new Set(names);
}

async function probeQueryAccess(target, table) {
  const result = await target.execute(`SELECT 1 AS probe FROM ${quote(table)} LIMIT 0`);
  return rowsOf(result).length === 0;
}

async function targetHasAnyRow(target, table) {
  const result = await target.execute(`SELECT 1 AS probe FROM ${quote(table)} LIMIT 1`);
  return rowsOf(result).length > 0;
}

function validateReceiptGroups(receiptRows) {
  if (!Array.isArray(receiptRows)) fail("D1_TURSO_TARGET_PROBE_LEDGER_RECEIPTS_UNAVAILABLE");
  const receiptGroups = [];
  const seen = new Set();
  for (const row of receiptRows) {
    const owner = row?.owner;
    const table = row?.table_name;
    const insertedRows = Number(row?.inserted_rows);
    const allowed = owner === "private" ? D1_EXPORT_PRIVATE_TABLES :
      owner === "public" ? D1_EXPORT_PUBLIC_TABLES : [];
    if (!allowed.includes(table) || !Number.isSafeInteger(insertedRows) || insertedRows < 1 ||
        seen.has(`${owner}:${table}`)) {
      fail("D1_TURSO_TARGET_PROBE_LEDGER_RECEIPTS_INVALID");
    }
    seen.add(`${owner}:${table}`);
    receiptGroups.push({ owner, table, insertedRows });
  }
  return receiptGroups.sort((left, right) =>
    `${left.owner}:${left.table}`.localeCompare(`${right.owner}:${right.table}`));
}

export async function probeD1TursoExportTargets({
  env = process.env,
  clientFactory = createClient,
  now = () => new Date().toISOString(),
} = {}) {
  const repository = required(env, "GITHUB_REPOSITORY");
  const ref = required(env, "GITHUB_REF");
  const sha = required(env, "GITHUB_SHA");
  const runId = required(env, "GITHUB_RUN_ID");
  const candidateSha = required(env, "CANDIDATE_SHA");
  const operationId = required(env, "OPERATION_ID");
  const ledgerOperationId = required(env, "LEDGER_OPERATION_ID");
  if (repository !== "possee41/docentetuc" ||
      ref !== "refs/heads/candidate/turso-stage7-consolidated-20261202" ||
      !/^[a-f0-9]{40}$/.test(sha) || sha !== candidateSha ||
      !/^\d+$/.test(runId) || operationId !== `d1-turso-export-verify-${runId}` ||
      ledgerOperationId !== "second-migration-20261209-e5a26dc4d1525a9d" ||
      env.GITHUB_RUN_ATTEMPT !== "1") fail("D1_TURSO_TARGET_PROBE_IDENTITY_INVALID");
  const identity = { repository, ref, runId, candidateSha, operationId, ledgerOperationId };
  let report = {
    schemaVersion: 1,
    checkedAt: now(),
    ...identity,
    runAttempt: 1,
    destinationsSeparated: false,
    requiredPublicTables: [],
    requiredPrivateTables: [],
    optionalAbsentPublicTables: [],
    optionalAbsentPrivateTables: [],
    effectivelyMigratedTables: [],
    missingRequiredPublicTables: [],
    missingRequiredPrivateTables: [],
    missingReceiptTables: [],
    receiptTablesMissingFromCurrentSource: [],
    emptyTargetOnlyTables: [],
    targetDataWithoutCurrentSource: [],
    inaccessibleTargetOnlyTables: [],
    ledgerReconciled: false,
    ledgerFingerprintPresent: false,
    insertedReceiptCount: null,
    readOnlyQueriesVerified: false,
    mutationAttempted: false,
    rowValuesIncluded: false,
    credentialValuesIncluded: false,
    exportStarted: false,
  };
  let reportPersisted = false;
  const saveReport = async () => {
    await persistReport(env, report);
    reportPersisted = true;
  };
  let sourceSchema;
  try { sourceSchema = await readSourceSchema(env, identity); }
  catch (error) {
    report.sourceSchemaValid = false;
    report.failureCode = /^[A-Z0-9_:-]{1,160}$/.test(error?.message || "")
      ? error.message : "D1_TURSO_TARGET_PROBE_SOURCE_SCHEMA_INVALID";
    try { await saveReport(); error.evidence = report; } catch {}
    throw error;
  }
  const sourceTables = new Set(sourceSchema.tables);
  const expectedPrivateTables = D1_EXPORT_PRIVATE_TABLES.filter(table => sourceTables.has(table)).sort();
  const expectedPublicTables = D1_EXPORT_PUBLIC_TABLES
    .filter(table => sourceTables.has(sourceTableForPublicProjection(table))).sort();

  const publicUrl = required(env, "TURSO_PUBLIC_READ_DATABASE_URL");
  const privateUrl = required(env, "TURSO_PRIVATE_READ_DATABASE_URL");
  const publicToken = required(env, "TURSO_PUBLIC_READ_AUTH_TOKEN");
  const privateToken = required(env, "TURSO_PRIVATE_READ_AUTH_TOKEN");
  const publicTargetIdentity = normalizedTarget(publicUrl);
  const privateTargetIdentity = normalizedTarget(privateUrl);
  report.sourceSchemaValid = true;
  report.sourceSchemaTables = sourceSchema.tableCount;
  report.sourceSchemaTablesSha256 = sourceSchema.tablesSha256;
  if (!publicTargetIdentity || !privateTargetIdentity || publicTargetIdentity === privateTargetIdentity) {
    report.failureCode = "D1_TURSO_TARGET_PROBE_TARGETS_NOT_SEPARATE";
    await saveReport();
    fail("D1_TURSO_TARGET_PROBE_TARGETS_NOT_SEPARATE", report);
  }
  report.destinationsSeparated = true;

  let publicRaw, privateRaw;
  try {
    publicRaw = clientFactory({ url: publicUrl, authToken: publicToken });
    privateRaw = clientFactory({ url: privateUrl, authToken: privateToken });
    const publicTarget = readOnlyClient(publicRaw), privateTarget = readOnlyClient(privateRaw);
    const [publicNames, privateNames] = await Promise.all([
      tableNames(publicTarget),
      tableNames(privateTarget),
    ]);
    const currentSourcePlan = new Set([
      ...expectedPrivateTables.map(table => `private:${table}`),
      ...expectedPublicTables.map(table => `public:${table}`),
    ]);
    report.publicSchemaTables = publicNames.size;
    report.privateSchemaTables = privateNames.size;
    report.requiredPublicTables = expectedPublicTables;
    report.requiredPrivateTables = expectedPrivateTables;
    report.missingRequiredPublicTables = expectedPublicTables
      .filter(table => !publicNames.has(table)).sort();
    report.missingRequiredPrivateTables = expectedPrivateTables
      .filter(table => !privateNames.has(table)).sort();

    const ledgerRows = rowsOf(await privateTarget.execute({
      sql: `SELECT operation_id,source_sha256,status,cumulative_rows,cumulative_bytes
        FROM d1_migration_runs WHERE operation_id=?`,
      args: [ledgerOperationId],
    }));
    const ledger = ledgerRows[0] || null;
    if (!ledger || ledger.status !== "reconciled" ||
        !/^[a-f0-9]{64}$/.test(String(ledger.source_sha256 || ""))) {
      fail("D1_TURSO_TARGET_PROBE_LEDGER_NOT_RECONCILED");
    }
    const receiptRows = rowsOf(await privateTarget.execute({
      sql: "SELECT COUNT(*) AS count FROM d1_migration_receipts WHERE operation_id=? AND inserted=1",
      args: [ledgerOperationId],
    }));
    const receiptCount = Number(receiptRows[0]?.count);
    if (!Number.isSafeInteger(receiptCount) || receiptCount < 0)
      fail("D1_TURSO_TARGET_PROBE_LEDGER_RECEIPTS_UNAVAILABLE");
    const receiptGroupRows = rowsOf(await privateTarget.execute({
      sql: `SELECT owner,table_name,COUNT(*) AS inserted_rows FROM d1_migration_receipts
        WHERE operation_id=? AND inserted=1 GROUP BY owner,table_name ORDER BY owner,table_name`,
      args: [ledgerOperationId],
    }));
    const receiptGroups = validateReceiptGroups(receiptGroupRows);
    if (receiptGroups.reduce((sum, item) => sum + item.insertedRows, 0) !== receiptCount)
      fail("D1_TURSO_TARGET_PROBE_LEDGER_RECEIPTS_INCONSISTENT");

    const sourceMissingFromCurrent = receiptGroups.filter(item => {
      const sourceTable = item.owner === "public" ? sourceTableForPublicProjection(item.table) : item.table;
      return !sourceTables.has(sourceTable);
    });
    const required = new Set(currentSourcePlan);
    for (const item of receiptGroups) required.add(`${item.owner}:${item.table}`);
    const missingPrivateTables = [...required]
      .filter(key => key.startsWith("private:") && !privateNames.has(key.slice("private:".length)))
      .map(key => key.slice("private:".length)).sort();
    const missingPublicTables = [...required]
      .filter(key => key.startsWith("public:") && !publicNames.has(key.slice("public:".length)))
      .map(key => key.slice("public:".length)).sort();
    const missingReceiptTables = receiptGroups.filter(item =>
      !(item.owner === "public" ? publicNames : privateNames).has(item.table));
    const optionalAbsentPrivateTables = D1_EXPORT_PRIVATE_TABLES
      .filter(table => !sourceTables.has(table) && !privateNames.has(table) &&
        !receiptGroups.some(item => item.owner === "private" && item.table === table)).sort();
    const optionalAbsentPublicTables = D1_EXPORT_PUBLIC_TABLES
      .filter(table => !sourceTables.has(sourceTableForPublicProjection(table)) &&
        !publicNames.has(table) &&
        !receiptGroups.some(item => item.owner === "public" && item.table === table)).sort();
    const receiptKeys = new Set(receiptGroups.map(item => `${item.owner}:${item.table}`));
    const targetOnlyTables = [
      ...D1_EXPORT_PRIVATE_TABLES
        .filter(table => !sourceTables.has(table) && privateNames.has(table) && !receiptKeys.has(`private:${table}`))
        .map(table => ({ owner: "private", table, target: privateTarget })),
      ...D1_EXPORT_PUBLIC_TABLES
        .filter(table => !sourceTables.has(sourceTableForPublicProjection(table)) &&
          publicNames.has(table) && !receiptKeys.has(`public:${table}`))
        .map(table => ({ owner: "public", table, target: publicTarget })),
    ];

    Object.assign(report, {
      publicSchemaTables: publicNames.size,
      privateSchemaTables: privateNames.size,
      requiredPublicTables: expectedPublicTables,
      requiredPrivateTables: expectedPrivateTables,
      optionalAbsentPublicTables,
      optionalAbsentPrivateTables,
      effectivelyMigratedTables: receiptGroups,
      missingRequiredPublicTables: missingPublicTables,
      missingRequiredPrivateTables: missingPrivateTables,
      missingReceiptTables,
      receiptTablesMissingFromCurrentSource: sourceMissingFromCurrent,
      emptyTargetOnlyTables: [],
      targetDataWithoutCurrentSource: [],
      inaccessibleTargetOnlyTables: [],
      ledgerReconciled: true,
      ledgerFingerprintPresent: true,
      insertedReceiptCount: receiptCount,
    });

    if (sourceMissingFromCurrent.length) {
      report.failureCode = "D1_TURSO_TARGET_PROBE_LEDGER_SOURCE_SCHEMA_MISMATCH";
      await saveReport();
      fail("D1_TURSO_TARGET_PROBE_LEDGER_SOURCE_SCHEMA_MISMATCH", report);
    }
    if (missingPublicTables.length || missingPrivateTables.length || missingReceiptTables.length) {
      report.failureCode = "D1_TURSO_TARGET_PROBE_SCHEMA_INCOMPLETE";
      await saveReport();
      fail("D1_TURSO_TARGET_PROBE_SCHEMA_INCOMPLETE", report);
    }

    const inaccessible = [];
    for (const table of expectedPublicTables) {
      try { await probeQueryAccess(publicTarget, table); }
      catch { inaccessible.push(`public:${table}`); }
    }
    for (const table of expectedPrivateTables) {
      try { await probeQueryAccess(privateTarget, table); }
      catch { inaccessible.push(`private:${table}`); }
    }
    for (const item of receiptGroups) {
      if (currentSourcePlan.has(`${item.owner}:${item.table}`)) continue;
      const target = item.owner === "public" ? publicTarget : privateTarget;
      try { await probeQueryAccess(target, item.table); }
      catch { inaccessible.push(`${item.owner}:${item.table}`); }
    }
    for (const item of targetOnlyTables) {
      try {
        if (await targetHasAnyRow(item.target, item.table))
          report.targetDataWithoutCurrentSource.push(`${item.owner}:${item.table}`);
        else report.emptyTargetOnlyTables.push(`${item.owner}:${item.table}`);
      } catch {
        report.inaccessibleTargetOnlyTables.push(`${item.owner}:${item.table}`);
      }
    }
    report.emptyTargetOnlyTables.sort();
    report.targetDataWithoutCurrentSource.sort();
    report.inaccessibleTargetOnlyTables.sort();
    if (inaccessible.length) {
      report.inaccessibleRequiredTables = inaccessible.sort();
      report.failureCode = "D1_TURSO_TARGET_PROBE_REQUIRED_TABLE_READ_FAILED";
      await saveReport();
      fail("D1_TURSO_TARGET_PROBE_REQUIRED_TABLE_READ_FAILED", report);
    }
    if (report.inaccessibleTargetOnlyTables.length) {
      report.failureCode = "D1_TURSO_TARGET_PROBE_OPTIONAL_TABLE_READ_FAILED";
      await saveReport();
      fail("D1_TURSO_TARGET_PROBE_OPTIONAL_TABLE_READ_FAILED", report);
    }
    if (report.targetDataWithoutCurrentSource.length) {
      report.failureCode = "D1_TURSO_TARGET_PROBE_TARGET_DATA_WITHOUT_SOURCE";
      await saveReport();
      fail("D1_TURSO_TARGET_PROBE_TARGET_DATA_WITHOUT_SOURCE", report);
    }
    report.readOnlyQueriesVerified = true;
    report.inaccessibleRequiredTables = [];
    report.failureCode = null;
    await saveReport();
  } catch (error) {
    if (!reportPersisted) {
      report.failureCode = /^[A-Z0-9_:-]{1,160}$/.test(error?.message || "")
        ? error.message : "D1_TURSO_TARGET_PROBE_FAILED";
      try { await saveReport(); error.evidence = report; } catch {}
    }
    throw error;
  } finally {
    await Promise.allSettled([publicRaw?.close?.(), privateRaw?.close?.()]);
  }

  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const report = await probeD1TursoExportTargets();
    process.stdout.write(`${JSON.stringify({
      destinationsSeparated: report.destinationsSeparated,
      ledgerReconciled: report.ledgerReconciled,
      requiredPublicTables: report.requiredPublicTables,
      requiredPrivateTables: report.requiredPrivateTables,
      optionalAbsentPublicTables: report.optionalAbsentPublicTables,
      optionalAbsentPrivateTables: report.optionalAbsentPrivateTables,
      effectivelyMigratedTables: report.effectivelyMigratedTables,
      emptyTargetOnlyTables: report.emptyTargetOnlyTables,
      targetDataWithoutCurrentSource: report.targetDataWithoutCurrentSource,
      readOnlyQueriesVerified: report.readOnlyQueriesVerified,
      mutationAttempted: false,
      exportStarted: false,
      rowValuesIncluded: false,
      credentialValuesIncluded: false,
    })}\n`);
  } catch (error) {
    const code = /^[A-Z0-9_:-]{1,160}$/.test(error?.message || "")
      ? error.message : "D1_TURSO_TARGET_PROBE_FAILED";
    if (error?.evidence) process.stdout.write(`${JSON.stringify(error.evidence)}\n`);
    process.stderr.write(`${code}\n`);
    process.exitCode = 1;
  }
}
