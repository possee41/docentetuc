import { chmod, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";
import { D1_EXPORT_PRIVATE_TABLES, D1_EXPORT_PUBLIC_TABLES } from "./d1-export-migration.mjs";

const rowsOf = result => result?.rows || result?.results || [];
const fail = code => { throw new Error(code); };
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

async function tableNames(target) {
  const result = await target.execute("SELECT name FROM sqlite_master WHERE type='table'");
  return new Set(rowsOf(result).map(row => String(row.name)));
}

async function probeQueryAccess(target, table) {
  const result = await target.execute(`SELECT 1 AS probe FROM ${quote(table)} LIMIT 0`);
  return rowsOf(result).length === 0;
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
      env.GITHUB_RUN_ATTEMPT !== "1") fail("D1_TURSO_TARGET_PROBE_IDENTITY_INVALID");
  const publicUrl = required(env, "TURSO_PUBLIC_READ_DATABASE_URL");
  const privateUrl = required(env, "TURSO_PRIVATE_READ_DATABASE_URL");
  const publicToken = required(env, "TURSO_PUBLIC_READ_AUTH_TOKEN");
  const privateToken = required(env, "TURSO_PRIVATE_READ_AUTH_TOKEN");
  const publicTargetIdentity = normalizedTarget(publicUrl);
  const privateTargetIdentity = normalizedTarget(privateUrl);
  if (!publicTargetIdentity || !privateTargetIdentity || publicTargetIdentity === privateTargetIdentity)
    fail("D1_TURSO_TARGET_PROBE_TARGETS_NOT_SEPARATE");

  const publicRaw = clientFactory({ url: publicUrl, authToken: publicToken });
  const privateRaw = clientFactory({ url: privateUrl, authToken: privateToken });
  const publicTarget = readOnlyClient(publicRaw), privateTarget = readOnlyClient(privateRaw);
  let report;
  try {
    const [publicNames, privateNames] = await Promise.all([tableNames(publicTarget), tableNames(privateTarget)]);
    const missingPublic = D1_EXPORT_PUBLIC_TABLES.filter(table => !publicNames.has(table));
    const missingPrivate = D1_EXPORT_PRIVATE_TABLES.filter(table => !privateNames.has(table));
    if (missingPublic.length || missingPrivate.length) fail("D1_TURSO_TARGET_PROBE_SCHEMA_INCOMPLETE");

    const ledgerRows = rowsOf(await privateTarget.execute({
      sql: `SELECT operation_id,source_sha256,status,cumulative_rows,cumulative_bytes
        FROM d1_migration_runs WHERE operation_id=?`,
      args: [ledgerOperationId],
    }));
    const ledger = ledgerRows[0] || null;
    if (!ledger || ledger.status !== "reconciled" || !/^[a-f0-9]{64}$/.test(String(ledger.source_sha256 || "")))
      fail("D1_TURSO_TARGET_PROBE_LEDGER_NOT_RECONCILED");
    const receiptRows = rowsOf(await privateTarget.execute({
      sql: "SELECT COUNT(*) AS count FROM d1_migration_receipts WHERE operation_id=? AND inserted=1",
      args: [ledgerOperationId],
    }));
    const receiptCount = Number(receiptRows[0]?.count);
    if (!Number.isSafeInteger(receiptCount) || receiptCount < 0) fail("D1_TURSO_TARGET_PROBE_LEDGER_RECEIPTS_UNAVAILABLE");

    for (const table of D1_EXPORT_PUBLIC_TABLES) await probeQueryAccess(publicTarget, table);
    for (const table of D1_EXPORT_PRIVATE_TABLES) await probeQueryAccess(privateTarget, table);

    report = {
      schemaVersion: 1,
      checkedAt: now(),
      repository,
      ref,
      runId,
      runAttempt: 1,
      candidateSha,
      operationId,
      ledgerOperationId,
      destinationsSeparated: true,
      publicSchemaTables: publicNames.size,
      privateSchemaTables: privateNames.size,
      requiredPublicTables: D1_EXPORT_PUBLIC_TABLES.length,
      requiredPrivateTables: D1_EXPORT_PRIVATE_TABLES.length,
      ledgerReconciled: true,
      ledgerFingerprintPresent: true,
      insertedReceiptCount: receiptCount,
      readOnlyQueriesVerified: true,
      mutationAttempted: false,
      rowValuesIncluded: false,
      credentialValuesIncluded: false,
    };
  } finally {
    await Promise.allSettled([publicRaw.close(), privateRaw.close()]);
  }

  const output = required(env, "D1_TURSO_TARGET_PROBE_REPORT_FILE");
  await writeFile(output, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600, flag: "w" });
  await chmod(output, 0o600);
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const report = await probeD1TursoExportTargets();
    process.stdout.write(`${JSON.stringify({
      destinationsSeparated: report.destinationsSeparated,
      ledgerReconciled: report.ledgerReconciled,
      publicTables: report.requiredPublicTables,
      privateTables: report.requiredPrivateTables,
      readOnlyQueriesVerified: report.readOnlyQueriesVerified,
      mutationAttempted: false,
      rowValuesIncluded: false,
      credentialValuesIncluded: false,
    })}\n`);
  } catch (error) {
    const code = /^[A-Z0-9_:-]{1,160}$/.test(error?.message || "")
      ? error.message : "D1_TURSO_TARGET_PROBE_FAILED";
    process.stderr.write(`${code}\n`);
    process.exitCode = 1;
  }
}
