import { appendFile, readFile, stat, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { pathToFileURL } from "node:url";
import { createD1BatchQuerySource, createSqliteD1BatchSpool, runD1BatchExtraction } from "./d1-batch-extraction.mjs";
import { verifyD1WriterFreeze } from "./verify-d1-writer-freeze.mjs";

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

export async function recordD1Receipt(path, { runId, rowsRead, rowsWritten, responseBytes, requests, status, operationId,
  meteringComplete = true, estimatedRowsRead = 0, estimatedResponseBytes = 0 }) {
  if (!path) return;
  if (!/^\d+$/.test(runId || "") || typeof meteringComplete !== "boolean" ||
      ![rowsRead, rowsWritten, responseBytes, requests, estimatedRowsRead, estimatedResponseBytes].every(Number.isSafeInteger) ||
      [rowsRead, rowsWritten, responseBytes, requests, estimatedRowsRead, estimatedResponseBytes].some(value => value < 0) ||
      meteringComplete && (estimatedRowsRead !== 0 || estimatedResponseBytes !== 0) ||
      meteringComplete !== (status !== "unknown")) fail("D1_BATCH_RECEIPT_INVALID");
  const receipt = { runId, day: new Date().toISOString().slice(0, 10), meteringComplete, complete: status === "complete",
    unknownOutcome: status === "unknown", rowsRead, estimatedRowsRead, rowsWritten, d1ResponseBytes: responseBytes,
    estimatedResponseBytes, d1Requests: requests, operationHash: createHash("sha256").update(operationId).digest("hex").slice(0, 20),
    tursoRowsReserved: 0, tursoRowsReadReserved: 0, tursoStorageBytesReserved: 0, tursoBytesSyncedReserved: 0,
    credentialValuesIncluded: false, privateRowsIncluded: false };
  await writeFile(path, `${JSON.stringify(receipt, null, 2)}\n`, { mode: 0o600 });
}

function validBudget(report, operationId, candidateSha, runRowsRead, now = Date.now()) {
  return report.provider === "cloudflare" && report.decision === "allow" && report.d1BudgetOk === true &&
    report.sourceSha === candidateSha && report.operationId === operationId && report.repository === "possee41/docentetuc" &&
    report.ref === "refs/heads/candidate/turso-stage7-consolidated-20261202" &&
    report.d1Day === new Date(now).toISOString().slice(0, 10) && Number.isSafeInteger(report.runRowsRead) && report.runRowsRead >= runRowsRead &&
    Number.isSafeInteger(report.d1PriorRowsRead) && report.d1PriorRowsRead >= 0 &&
    Number.isSafeInteger(report.d1PriorRowsWritten) && report.d1PriorRowsWritten >= 0;
}

export async function verifyFreshD1BatchBudget({ path, operationId, candidateSha, runRowsRead, now = Date.now() } = {}) {
  const report = await proof(path, operationId, candidateSha, now);
  if (!validBudget(report, operationId, candidateSha, runRowsRead, now)) fail("D1_BATCH_CLOUDFLARE_BUDGET_NOT_APPROVED");
  return report;
}

async function main() {
  const args = process.argv.slice(2).filter(arg => arg !== "--");
  const command = args[0];
  if (args.length !== 1 || !new Set(["--execute", "--resolve-unknown"]).has(command) || process.env.D1_TURSO_EXECUTE !== "true" ||
      process.env.D1_BATCH_EXTRACTION_APPROVED !== "true" || process.env.D1_TURSO_MIGRATION_FREEZE !== "true") {
    fail("D1_BATCH_EXPLICIT_APPROVAL_REQUIRED");
  }
  if (process.env.GITHUB_RUN_ATTEMPT !== "1") fail("D1_BATCH_FIRST_ATTEMPT_REQUIRED");
  const operationId = required("OPERATION_ID"), candidateSha = required("CANDIDATE_SHA");
  if (!/^[A-Za-z0-9:_-]{6,100}$/.test(operationId) || !/^[a-f0-9]{40}$/.test(candidateSha)) fail("D1_BATCH_IDENTITY_INVALID");
  const freezePath = required("D1_WRITER_FREEZE_REPORT_FILE"), budgetPath = required("D1_BATCH_CLOUDFLARE_ATTESTATION_FILE");
  const maxRowsReadThisRun = positive("D1_BATCH_RUN_MAX_ROWS_READ");
  await verifyFreshD1BatchBudget({ path: budgetPath, operationId, candidateSha, runRowsRead: maxRowsReadThisRun });
  let freezeCache = null;
  const freezeChecks = [];
  const checkFreeze = async () => {
    if (freezeCache && Date.now() - freezeCache.time < 60_000) return freezeCache.report;
    const live = await verifyD1WriterFreeze();
    const report = { ...live, operationId, candidateSha };
    if (report.freezeVerified !== true || report.githubFreeze !== true || report.otherActiveRuns !== 0 ||
        report.writerWorkflowGates?.verified !== true || !Array.isArray(report.workers) || report.workers.some(worker =>
          worker.maintenanceMode !== true || worker.activeVersionVerified !== true || worker.gateInCodeVerified !== true)) {
      fail("D1_BATCH_WRITER_FREEZE_NOT_VERIFIED");
    }
    freezeCache = { time: Date.now(), report };
    freezeChecks.push({ checkedAt: report.checkedAt, verified: true });
    await writeFile(freezePath, `${JSON.stringify({ ...report, checks: freezeChecks }, null, 2)}\n`, { mode: 0o600 });
    return report;
  };
  const checkBudget = async () => verifyFreshD1BatchBudget({
    path: budgetPath, operationId, candidateSha, runRowsRead: maxRowsReadThisRun,
  });
  await checkFreeze();
  await checkBudget();

  const spool = await createSqliteD1BatchSpool({ dataPath: required("D1_BATCH_OUTPUT_FILE"),
    ledgerPath: process.env.D1_BATCH_LEDGER_PATH || undefined });
  if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, "spool_ready=true\n");
  if (command === "--resolve-unknown") {
    try {
      const report = spool.quarantineUnknownOutcome(operationId, { authorized: true, decision: "abandon-and-charge-remaining-budget" });
      await recordD1Receipt(envReceiptPath(), { runId: process.env.GITHUB_RUN_ID, rowsRead: 0,
        estimatedRowsRead: report.chargedRowsRead, rowsWritten: 0, responseBytes: 0,
        estimatedResponseBytes: report.chargedBytes, requests: 1, status: "unknown", operationId, meteringComplete: false });
      if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT, "status=unknown\nreason=D1_BATCH_UNKNOWN_OUTCOME_QUARANTINED\nrows=0\n");
      process.stdout.write(`${JSON.stringify({ ...report, observedMetrics: false, privateDumpIncludedInOutput: false })}\n`);
    } finally { spool.close(); }
    return;
  }

  const before = spool.operation(operationId) ? spool.usage(operationId) : { rows: 0, rowsRead: 0, rowsWritten: 0, bytes: 0, requests: 0 };
  try {
    const source = createD1BatchQuerySource({ accountId: required("D1_ACCOUNT_ID"), databaseId: required("D1_DATABASE_ID"), token: required("D1_READ_TOKEN") });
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
    await recordD1Receipt(envReceiptPath(), { runId: process.env.GITHUB_RUN_ID, rowsRead: report.run.rowsRead,
      rowsWritten: report.run.rowsWritten, responseBytes: report.run.bytes, requests: report.run.requests,
      status: report.status, operationId });
    if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT,
      `status=${report.status}\nreason=${report.reason || "none"}\nrows=${report.usage?.rows ?? report.reconciliation?.rows ?? 0}\n`);
    process.stdout.write(`${JSON.stringify({ status: report.status, reason: report.reason || null, operationId,
      rows: report.usage?.rows ?? report.reconciliation?.rows ?? 0, rowsRead: report.usage?.rowsRead ?? 0,
      rowsWritten: report.usage?.rowsWritten ?? 0, responseBytes: report.usage?.bytes ?? 0,
      requests: report.usage?.requests ?? 0, reconciliation: report.reconciliation || null, privateDumpIncludedInOutput: false })}\n`);
    if (report.status !== "complete") process.exitCode = 2;
  } catch (error) {
    const operation = spool.operation(operationId);
    const current = operation ? spool.usage(operationId) : before;
    const rowsRead = Math.max(0, current.rowsRead - before.rowsRead);
    const rowsWritten = Math.max(0, current.rowsWritten - before.rowsWritten);
    const responseBytes = Math.max(0, current.bytes - before.bytes);
    const requests = Math.max(0, current.requests - before.requests);
    const unknown = current.inFlight;
    const estimatedRowsRead = unknown ? Math.max(0, positive("D1_BATCH_RUN_MAX_ROWS_READ") - rowsRead) : 0;
    const estimatedResponseBytes = unknown ? Math.max(0, positive("D1_BATCH_RUN_MAX_BYTES") - responseBytes) : 0;
    if (operation && !unknown) spool.setStatus(operationId, "paused");
    await recordD1Receipt(envReceiptPath(), { runId: process.env.GITHUB_RUN_ID, rowsRead, rowsWritten, responseBytes,
      requests: requests + Number(unknown), status: unknown ? "unknown" : "paused", operationId,
      meteringComplete: !unknown, estimatedRowsRead, estimatedResponseBytes });
    const reason = /^[A-Z0-9_:-]{1,120}$/.test(error?.message || "") ? error.message : "D1_BATCH_EXTRACTION_INTERRUPTED";
    if (process.env.GITHUB_OUTPUT) await appendFile(process.env.GITHUB_OUTPUT,
      `status=${unknown ? "unknown" : "error"}\ncheckpoint_state=${unknown ? "unknown" : "paused"}\nreason=${unknown ? "D1_BATCH_OUTCOME_UNKNOWN" : reason}\nrows=${current.rows}\n`);
    process.stdout.write(`${JSON.stringify({ status: unknown ? "unknown" : "error", reason: unknown ? "D1_BATCH_OUTCOME_UNKNOWN" : reason,
      rowsRead, estimatedRowsRead, rowsWritten, responseBytes, estimatedResponseBytes, requests: requests + Number(unknown),
      meteringComplete: !unknown, privateDumpIncludedInOutput: false })}\n`);
    process.exitCode = unknown ? 2 : 1;
  } finally { spool.close(); }
}

function envReceiptPath() { return process.env.D1_BATCH_RESOURCE_RECEIPT_FILE || ""; }

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await main(); }
  catch (error) {
    const receiptPath = process.env.D1_BATCH_RESOURCE_RECEIPT_FILE;
    if (process.argv.includes("--execute") && receiptPath && /^\d+$/.test(process.env.GITHUB_RUN_ID || "") &&
        /^[A-Za-z0-9:_-]{6,100}$/.test(process.env.OPERATION_ID || "")) {
      let spoolCreated = false;
      try { await stat(process.env.D1_BATCH_OUTPUT_FILE); spoolCreated = true; } catch {}
      try {
        await readFile(receiptPath);
      } catch {
        if (!spoolCreated) {
          try {
            await recordD1Receipt(receiptPath, { runId: process.env.GITHUB_RUN_ID, operationId: process.env.OPERATION_ID,
              rowsRead: 0, rowsWritten: 0, responseBytes: 0, requests: 0, status: "paused" });
          } catch {}
        }
      }
    }
    process.stderr.write(`${/^[A-Z0-9_:-]{1,120}$/.test(error?.message || "") ? error.message : "D1_BATCH_EXTRACTION_FAILED"}\n`);
    process.exitCode = 1;
  }
}
