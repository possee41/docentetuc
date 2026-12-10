import { chmod, readFile, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";
import { fingerprintD1ProjectionRows } from "./d1-export-migration.mjs";

const fail = code => { throw new Error(code); };
const rowsOf = result => result?.rows || result?.results || [];
const quote = value => `"${String(value).replaceAll('"', '""')}"`;
const required = (env, name) => {
  if (!env[name]) fail(`D1_TURSO_EQUIVALENCE_${name}_REQUIRED`);
  return env[name];
};

function assertIdentity(manifest, env, now) {
  const runId = required(env, "GITHUB_RUN_ID");
  const sha = required(env, "GITHUB_SHA");
  const operationId = required(env, "OPERATION_ID");
  const ledgerOperationId = required(env, "LEDGER_OPERATION_ID");
  if (env.GITHUB_REPOSITORY !== "possee41/docentetuc" ||
      env.GITHUB_REF !== "refs/heads/candidate/turso-stage7-consolidated-20261202" ||
      !/^\d+$/.test(runId) || !/^[a-f0-9]{40}$/.test(sha) || env.CANDIDATE_SHA !== sha ||
      operationId !== `d1-turso-export-verify-${runId}` || env.GITHUB_RUN_ATTEMPT !== "1" ||
      manifest?.schemaVersion !== 1 || manifest.runId !== runId || manifest.runAttempt !== 1 ||
       manifest.candidateSha !== sha || manifest.operationId !== operationId ||
       manifest.ledgerOperationId !== ledgerOperationId || manifest.repository !== env.GITHUB_REPOSITORY ||
       manifest.ref !== env.GITHUB_REF || manifest.export?.requestCount !== 1 ||
       typeof manifest.export?.atBookmark !== "string" || !manifest.export.atBookmark ||
       !Number.isSafeInteger(manifest.export?.sqlBytes) || manifest.export.sqlBytes < 1 ||
       !/^[a-f0-9]{64}$/.test(manifest.export?.sqlSha256 || "") ||
       !Number.isSafeInteger(manifest.audit?.tableCount) || manifest.audit.tableCount < 1 ||
       !Number.isSafeInteger(manifest.audit?.rowCount) || manifest.audit.rowCount < 1 ||
       manifest.audit.foreignKeyViolations !== 0 ||
       !/^[a-f0-9]{64}$/.test(manifest.audit?.schemaSha256 || "") ||
       manifest.sensitiveRowsIncluded !== false || manifest.exportSqlIncluded !== false ||
       !/^[a-f0-9]{64}$/.test(manifest.sourceFingerprint || "") ||
       manifest.projectionManifest?.sourceFingerprint !== manifest.sourceFingerprint ||
       !Array.isArray(manifest.projectionManifest?.tables) || !manifest.projectionManifest.tables.length)
    fail("D1_TURSO_EQUIVALENCE_IDENTITY_INVALID");
  const generatedAt = Date.parse(manifest.generatedAt || "");
  if (!Number.isFinite(generatedAt) || now - generatedAt < -30_000 || now - generatedAt > 30 * 60_000)
    fail("D1_TURSO_EQUIVALENCE_EXPORT_MANIFEST_STALE");
  return { runId, candidateSha: sha, operationId, ledgerOperationId };
}

function readOnlyClient(client) {
  const assertRead = statement => {
    const sql = typeof statement === "string" ? statement : statement?.sql;
    if (typeof sql !== "string" || !/^\s*(?:SELECT\b|PRAGMA\s+table_info\s*\()/i.test(sql))
      fail("D1_TURSO_EQUIVALENCE_WRITE_SQL_BLOCKED");
  };
  return {
    execute(statement, ...args) {
      assertRead(statement);
      return client.execute(statement, ...args);
    },
    batch() { fail("D1_TURSO_EQUIVALENCE_BATCH_BLOCKED"); },
    executeMultiple() { fail("D1_TURSO_EQUIVALENCE_MULTIPLE_SQL_BLOCKED"); },
    close() { return client.close(); },
  };
}

async function readMigrationRun(ledger, operationId) {
  const result = await ledger.execute({
    sql: `SELECT operation_id,source_sha256,status,cumulative_rows,cumulative_bytes
      FROM d1_migration_runs WHERE operation_id=?`,
    args: [operationId],
  });
  const run = rowsOf(result)[0] || null;
  if (!run) return { run: null, receiptCount: 0 };
  const receipts = await ledger.execute({
    sql: "SELECT COUNT(*) AS count FROM d1_migration_receipts WHERE operation_id=? AND inserted=1",
    args: [operationId],
  });
  return { run, receiptCount: Number(rowsOf(receipts)[0]?.count ?? 0) };
}

function validateTableManifest(item) {
  if (!item || !["public", "private"].includes(item.owner) ||
      typeof item.table !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(item.table) ||
      !Array.isArray(item.columns) || !item.columns.length ||
      item.columns.some(column => typeof column !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(column)) ||
      !Array.isArray(item.primaryKey) || !item.primaryKey.length ||
      item.primaryKey.some(column => !item.columns.includes(column)) ||
      !Number.isSafeInteger(item.rowCount) || item.rowCount < 0 ||
      !/^[a-f0-9]{64}$/.test(item.sha256 || "")) fail("D1_TURSO_EQUIVALENCE_TABLE_MANIFEST_INVALID");
}

async function compareTargetTable(target, expected) {
  validateTableManifest(expected);
  const info = rowsOf(await target.execute(`PRAGMA table_info(${quote(expected.table)})`));
  const actualColumns = new Set(info.map(column => String(column.name)));
  const actualPrimaryKey = info.filter(column => Number(column.pk) > 0)
    .sort((left, right) => Number(left.pk) - Number(right.pk)).map(column => String(column.name));
  if (expected.columns.some(column => !actualColumns.has(column)) ||
      JSON.stringify(actualPrimaryKey) !== JSON.stringify(expected.primaryKey))
    return { owner: expected.owner, table: expected.table, rowCount: null, sha256: null, matched: false,
      reason: "TARGET_SCHEMA_MISMATCH" };
  const sql = `SELECT ${expected.columns.map(quote).join(",")} FROM ${quote(expected.table)}`;
  const targetRows = rowsOf(await target.execute(sql));
  const actual = fingerprintD1ProjectionRows(targetRows, expected.columns);
  const matched = actual.rowCount === expected.rowCount && actual.sha256 === expected.sha256;
  return { owner: expected.owner, table: expected.table, rowCount: actual.rowCount,
    sourceSha256: expected.sha256, targetSha256: actual.sha256, matched,
    reason: matched ? null : "ROW_COUNT_OR_HASH_MISMATCH" };
}

export async function verifyD1TursoExportEquivalence({
  env = process.env,
  clientFactory = createClient,
  now = Date.now,
} = {}) {
  const manifestPath = required(env, "D1_EXPORT_VERIFICATION_MANIFEST_FILE");
  const reportPath = required(env, "D1_TURSO_EQUIVALENCE_REPORT_FILE");
  let manifest;
  try { manifest = JSON.parse(await readFile(manifestPath, "utf8")); }
  catch { fail("D1_TURSO_EQUIVALENCE_EXPORT_MANIFEST_UNAVAILABLE"); }
  const identity = assertIdentity(manifest, env, now());
  const publicUrl = required(env, "TURSO_PUBLIC_READ_DATABASE_URL");
  const privateUrl = required(env, "TURSO_PRIVATE_READ_DATABASE_URL");
  const publicToken = required(env, "TURSO_PUBLIC_READ_AUTH_TOKEN");
  const privateToken = required(env, "TURSO_PRIVATE_READ_AUTH_TOKEN");
  if (publicUrl === privateUrl) fail("D1_TURSO_EQUIVALENCE_TARGETS_NOT_SEPARATE");

  const publicRaw = clientFactory({ url: publicUrl, authToken: publicToken });
  const privateRaw = clientFactory({ url: privateUrl, authToken: privateToken });
  const targets = { public: readOnlyClient(publicRaw), private: readOnlyClient(privateRaw) };
  let report;
  try {
    const ledgerState = await readMigrationRun(targets.private, identity.ledgerOperationId);
    const run = ledgerState.run;
    const ledgerMatched = run?.status === "reconciled" &&
      run.source_sha256 === manifest.sourceFingerprint &&
      Number.isSafeInteger(Number(run.cumulative_rows)) &&
      Number.isSafeInteger(Number(run.cumulative_bytes));
    const tableResults = [];
    for (const expected of manifest.projectionManifest.tables) {
      try { tableResults.push(await compareTargetTable(targets[expected.owner], expected)); }
      catch {
        tableResults.push({ owner: expected?.owner || "unknown", table: expected?.table || "unknown",
          rowCount: null, sha256: null, matched: false, reason: "TARGET_READ_FAILED" });
      }
    }
    const destinationsSeparated = publicUrl !== privateUrl;
    const tablesMatched = tableResults.length === manifest.projectionManifest.tables.length &&
      tableResults.every(result => result.matched);
    report = {
      schemaVersion: 1,
      generatedAt: new Date(now()).toISOString(),
      repository: identity && env.GITHUB_REPOSITORY,
      ref: env.GITHUB_REF,
      runId: identity.runId,
      runAttempt: 1,
      candidateSha: identity.candidateSha,
      operationId: identity.operationId,
      ledgerOperationId: identity.ledgerOperationId,
      exportBookmark: manifest.export.atBookmark,
      exportRequestCount: manifest.export.requestCount,
      sourceFingerprint: manifest.sourceFingerprint,
      ledger: {
        found: Boolean(run),
        status: run?.status || null,
        sourceFingerprint: run?.source_sha256 || null,
        sourceFingerprintMatched: ledgerMatched,
        cumulativeRows: run ? Number(run.cumulative_rows) : null,
        cumulativeBytes: run ? Number(run.cumulative_bytes) : null,
        insertedReceiptCount: ledgerState.receiptCount,
      },
      destinationsSeparated,
      tablesExpected: manifest.projectionManifest.tables.length,
      tablesMatched: tableResults.filter(result => result.matched).length,
      sourceProjectionRows: manifest.projectionManifest.tables.reduce((sum, item) => sum + item.rowCount, 0),
      destinationProjectionRows: tableResults.reduce((sum, item) => sum + (item.rowCount || 0), 0),
      tableResults,
      ok: ledgerMatched && destinationsSeparated && tablesMatched,
      sensitiveRowsIncluded: false,
      credentialsIncluded: false,
      exportSqlIncluded: false,
      d1OrTursoWritesAttempted: false,
    };
  } catch (error) {
    const code = /^[A-Z0-9_:-]{1,160}$/.test(error?.message || "")
      ? error.message : "D1_TURSO_EQUIVALENCE_FAILED";
    report = {
      schemaVersion: 1,
      generatedAt: new Date(now()).toISOString(),
      repository: env.GITHUB_REPOSITORY,
      ref: env.GITHUB_REF,
      runId: identity.runId,
      runAttempt: 1,
      candidateSha: identity.candidateSha,
      operationId: identity.operationId,
      ledgerOperationId: identity.ledgerOperationId,
      ok: false,
      failure: code,
      sensitiveRowsIncluded: false,
      credentialsIncluded: false,
      exportSqlIncluded: false,
      d1OrTursoWritesAttempted: false,
    };
  } finally {
    await Promise.allSettled([publicRaw.close(), privateRaw.close()]);
  }

  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600, flag: "w" });
  await chmod(reportPath, 0o600);
  return report;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const report = await verifyD1TursoExportEquivalence();
    process.stdout.write(`${JSON.stringify({
      ok: report.ok,
      runId: report.runId,
      operationId: report.operationId,
      ledgerStatus: report.ledger?.status || null,
      sourceFingerprintMatched: report.ledger?.sourceFingerprintMatched === true,
      tablesMatched: report.tablesMatched ?? 0,
      tablesExpected: report.tablesExpected ?? 0,
      sensitiveRowsIncluded: false,
      credentialsIncluded: false,
      exportSqlIncluded: false,
      d1OrTursoWritesAttempted: false,
    })}\n`);
    if (!report.ok) process.exitCode = 1;
  } catch (error) {
    const code = /^[A-Z0-9_:-]{1,160}$/.test(error?.message || "")
      ? error.message : "D1_TURSO_EQUIVALENCE_FAILED";
    process.stderr.write(`${code}\n`);
    process.exitCode = 1;
  }
}
