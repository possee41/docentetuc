import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createD1BatchQuerySource, createSqliteD1BatchSpool, runD1BatchExtraction } from "./d1-batch-extraction.mjs";

const fail = code => { throw new Error(code); };
const required = key => { const value = process.env[key]; if (!value) fail(`D1_BATCH_${key}_REQUIRED`); return value; };
const positive = key => {
  const value = required(key);
  if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 1) fail(`D1_BATCH_${key}_INVALID`);
  return Number(value);
};

async function proof(path, operationId, candidateSha, now = Date.now()) {
  let value;
  try { value = JSON.parse(await readFile(path, "utf8")); } catch { fail("D1_BATCH_PROOF_UNAVAILABLE"); }
  const age = now - Date.parse(value.checkedAt || value.observedAt || "");
  if (value.operationId !== operationId || value.candidateSha !== candidateSha || !Number.isFinite(age) || age < 0 || age > 10 * 60_000)
    fail("D1_BATCH_PROOF_STALE_OR_MISMATCHED");
  return value;
}

async function main() {
  const args = process.argv.slice(2).filter(arg => arg !== "--");
  const command = args[0];
  if (args.length !== 1 || !new Set(["--execute", "--resolve-unknown"]).has(command) || process.env.D1_TURSO_EXECUTE !== "true" ||
      process.env.D1_BATCH_EXTRACTION_APPROVED !== "true" || process.env.D1_TURSO_MIGRATION_FREEZE !== "true") {
    fail("D1_BATCH_EXPLICIT_APPROVAL_REQUIRED");
  }
  const operationId = required("OPERATION_ID"), candidateSha = required("CANDIDATE_SHA");
  if (!/^[A-Za-z0-9:_-]{6,100}$/.test(operationId) || !/^[a-f0-9]{40}$/.test(candidateSha)) fail("D1_BATCH_IDENTITY_INVALID");
  const freezePath = required("D1_WRITER_FREEZE_REPORT_FILE"), budgetPath = required("D1_BATCH_CLOUDFLARE_ATTESTATION_FILE");
  const checkFreeze = async () => {
    const report = await proof(freezePath, operationId, candidateSha);
    if (report.freezeVerified !== true || report.githubFreeze !== true || report.otherActiveRuns !== 0 ||
        report.writerWorkflowGates?.verified !== true || !Array.isArray(report.workers) || report.workers.some(worker =>
          worker.maintenanceMode !== true || worker.activeVersionVerified !== true || worker.gateInCodeVerified !== true)) {
      fail("D1_BATCH_WRITER_FREEZE_NOT_VERIFIED");
    }
  };
  const checkBudget = async () => {
    const report = await proof(budgetPath, operationId, candidateSha);
    if (report.provider !== "cloudflare" || report.decision !== "allow" || report.d1BudgetOk !== true ||
        report.sourceSha !== candidateSha || report.repository !== "possee41/docentetuc" ||
        report.ref !== "refs/heads/candidate/turso-stage7-consolidated-20261202" || report.d1Day !== new Date().toISOString().slice(0, 10)) {
      fail("D1_BATCH_CLOUDFLARE_BUDGET_NOT_APPROVED");
    }
  };
  await checkFreeze();
  await checkBudget();

  const spool = await createSqliteD1BatchSpool({ dataPath: required("D1_BATCH_OUTPUT_FILE") });
  if (command === "--resolve-unknown") {
    try {
      const report = spool.quarantineUnknownOutcome(operationId, { authorized: true, decision: "abandon-and-charge-remaining-budget" });
      process.stdout.write(`${JSON.stringify({ ...report, observedMetrics: false, privateDumpIncludedInOutput: false })}\n`);
    } finally { spool.close(); }
    return;
  }

  const source = createD1BatchQuerySource({ accountId: required("D1_ACCOUNT_ID"), databaseId: required("D1_DATABASE_ID"), token: required("D1_READ_TOKEN") });
  try {
    const report = await runD1BatchExtraction({
      source, spool, operationId,
      sourceDatabaseId: required("D1_DATABASE_ID"), candidateSha,
      maxRows: positive("D1_BATCH_MAX_ROWS"), maxBytes: positive("D1_BATCH_MAX_BYTES"), maxRowsRead: positive("D1_BATCH_MAX_ROWS_READ"),
      maxRowsThisRun: positive("D1_BATCH_RUN_MAX_ROWS"), maxBytesThisRun: positive("D1_BATCH_RUN_MAX_BYTES"),
      maxRowsReadThisRun: positive("D1_BATCH_RUN_MAX_ROWS_READ"), pageRows: positive("D1_BATCH_PAGE_ROWS"),
      maxRequests: positive("D1_BATCH_RUN_MAX_REQUESTS"), readReservePerQuery: positive("D1_BATCH_READ_RESERVE_PER_QUERY"),
      responseReserveBytes: positive("D1_BATCH_RESPONSE_RESERVE_BYTES"),
      assertWritersFrozen: checkFreeze, authorizeBatch: checkBudget,
    });
    process.stdout.write(`${JSON.stringify({ status: report.status, reason: report.reason || null, operationId,
      rows: report.usage?.rows ?? report.reconciliation?.rows ?? 0, rowsRead: report.usage?.rowsRead ?? 0,
      rowsWritten: report.usage?.rowsWritten ?? 0, responseBytes: report.usage?.bytes ?? 0,
      requests: report.usage?.requests ?? 0, reconciliation: report.reconciliation || null, privateDumpIncludedInOutput: false })}\n`);
    if (report.status !== "complete") process.exitCode = 2;
  } finally { spool.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(); }
  catch (error) {
    process.stderr.write(`${/^[A-Z0-9_:-]{1,120}$/.test(error?.message || "") ? error.message : "D1_BATCH_EXTRACTION_FAILED"}\n`);
    process.exitCode = 1;
  }
}
