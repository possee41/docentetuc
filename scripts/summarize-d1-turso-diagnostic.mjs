import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { verifyProviderPreflightPair } from "./verify-provider-preflight-pair.mjs";

function positiveCount(value) {
  if (!/^\d+$/.test(String(value ?? ""))) return null;
  const count = Number(value);
  return Number.isSafeInteger(count) && count > 0 ? count : null;
}

async function json(path) {
  if (!path) return null;
  try { return JSON.parse(await readFile(path, "utf8")); } catch { return null; }
}

function historicalD1Days(report) {
  const rows = report?.diagnostics?.dailyByDatabase?.rows;
  if (!Array.isArray(rows)) return { status: "UNAVAILABLE", rows: null };
  const byDay = new Map();
  for (const row of rows) {
    const day = String(row.at || "").slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) ||
        ![row.rowsRead, row.rowsWritten].every(Number.isSafeInteger)) continue;
    const total = byDay.get(day) || { rowsRead: 0, rowsWritten: 0, databasesObserved: 0 };
    total.rowsRead += row.rowsRead;
    total.rowsWritten += row.rowsWritten;
    total.databasesObserved++;
    byDay.set(day, total);
  }
  const totals = [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b))
    .map(([day, values]) => ({ day, ...values }));
  return { status: totals.length ? "OK" : "NO_DATA", rows: totals.length ? totals : null };
}

function summarizeTurso(report) {
  if (!report) return { available: false, reason: "REPORT_UNAVAILABLE", metrics: [] };
  return {
    available: true,
    checkedAt: report.checkedAt || null,
    scope: report.scope || "unknown",
    organizationBudgetEnforced: report.organizationBudgetEnforced === true,
    plan: report.subscription?.plan || "unknown",
    freePlanConfirmed: report.subscription?.freePlanConfirmed === true,
    overages: typeof report.subscription?.overages === "boolean" ? report.subscription.overages : null,
    maxPercent: Number.isFinite(report.maxPercent) ? report.maxPercent : null,
    metrics: Array.isArray(report.metrics) ? report.metrics.map(metric => ({
      name: metric.name,
      used: Number.isSafeInteger(metric.used) ? metric.used : null,
      reserved: Number.isSafeInteger(metric.reserved) ? metric.reserved : null,
      projectedUsed: Number.isSafeInteger(metric.projectedUsed) ? metric.projectedUsed : null,
      limit: Number.isSafeInteger(metric.limit) ? metric.limit : null,
      remaining: Number.isSafeInteger(metric.remaining) ? metric.remaining : null,
      projectedPercent: Number.isFinite(metric.projectedPercent) ? metric.projectedPercent : null,
    })) : [],
  };
}

export async function summarizeD1TursoDiagnostic({
  env = process.env,
  reportDir = env.D1_TURSO_PROVIDER_REPORT_DIR || "provider-reports",
  now = Date.now(),
} = {}) {
  const [cloudflareUsage, tursoUsage, cloudflareAttestation, tursoAttestation,
    cloudflareDiagnostic, tursoConnectivity] = await Promise.all([
    json(resolve(reportDir, "cloudflare-usage.json")),
    json(resolve(reportDir, "turso-usage.json")),
    json(resolve(reportDir, "cloudflare-attestation.json")),
    json(resolve(reportDir, "turso-attestation.json")),
    json(resolve(reportDir, "cloudflare-diagnostic.json")),
    json(resolve(reportDir, "turso-destinations.json")),
  ]);

  const operationId = env.OPERATION_ID || "";
  const candidateSha = env.GITHUB_SHA || "";
  const runId = env.GITHUB_RUN_ID || "";
  const repository = env.GITHUB_REPOSITORY || "";
  const ref = env.GITHUB_REF || "";
  const pair = cloudflareAttestation && tursoAttestation
    ? verifyProviderPreflightPair({ cloudflare: cloudflareAttestation, turso: tursoAttestation,
      operationId, candidateSha, runId, repository, ref, now })
    : { ok: false, operationId, candidateSha, runId, repository, ref,
      checkedAt: new Date(now).toISOString(), failures: [
        ...(!cloudflareAttestation ? ["CLOUDFLARE_ATTESTATION_MISSING"] : []),
        ...(!tursoAttestation ? ["TURSO_ATTESTATION_MISSING"] : []),
      ] };

  const d1 = cloudflareUsage?.d1 || {};
  const workers = cloudflareDiagnostic?.workers;
  const maintenanceAll = workers?.maintenanceEnabledEverywhere === true;
  const strictFreeze = {
    verified: false,
    effective: null,
    reason: "ACTIVE_WRITER_RUNS_AND_WORKFLOW_GATES_NOT_VERIFIED_HERE",
  };
  const turso = summarizeTurso(tursoUsage);
  const destinationConnectivity = {
    available: Boolean(tursoConnectivity),
    separated: tursoConnectivity?.destinationsSeparated === true,
    publicConnected: tursoConnectivity?.public?.connected === true,
    publicReason: tursoConnectivity?.public?.reason || null,
    publicLatencyMs: tursoConnectivity?.public?.latencyMs ?? null,
    privateConnected: tursoConnectivity?.private?.connected === true,
    privateReason: tursoConnectivity?.private?.reason || null,
    privateLatencyMs: tursoConnectivity?.private?.latencyMs ?? null,
  };
  const configuredRowsCap = positiveCount(env.D1_TURSO_MAX_ROWS);
  const configuredBytesCap = positiveCount(env.D1_TURSO_MAX_BYTES);
  const report = {
    schemaVersion: 1,
    checkedAt: new Date(now).toISOString(),
    reference: { repository, ref, sha: candidateSha, runId },
    execution: { mode: "diagnose", execute: false, databaseMutationAttempted: false,
      sqlIssuedToD1: false, d1ExportStarted: false, tursoProbe: "SELECT 1 only" },
    budgets: {
      cloudflare: {
        available: Boolean(cloudflareUsage),
        safeToStart: cloudflareUsage?.safeToStart === true,
        d1Reason: d1.reason || "REPORT_UNAVAILABLE",
        d1Groups: Number.isSafeInteger(d1.groups) ? d1.groups : null,
        d1RowsRead: Number.isSafeInteger(d1.rowsRead) ? d1.rowsRead : null,
        d1RowsWritten: Number.isSafeInteger(d1.rowsWritten) ? d1.rowsWritten : null,
        d1ReadHeadroom: Number.isSafeInteger(d1.readHeadroom) ? d1.readHeadroom : null,
        d1WriteHeadroom: Number.isSafeInteger(d1.writeHeadroom) ? d1.writeHeadroom : null,
        d1QueryCompletedAt: d1.queryCompletedAt || null,
        priorUsageReservationPrepared: env.CLOUDFLARE_PRIOR_RESERVATION_SETUP === "success",
        currentUtcDay: cloudflareUsage?.utcDayStart?.slice(0, 10) || null,
        historicalD1Days: historicalD1Days(cloudflareUsage),
        workersBudgetOk: cloudflareUsage?.workers?.budget?.ok === true,
        workerRequests: Number.isSafeInteger(cloudflareUsage?.workers?.usage?.requests)
          ? cloudflareUsage.workers.usage.requests : null,
        workerRequestHeadroom: Number.isSafeInteger(cloudflareUsage?.workers?.budget?.requestHeadroom)
          ? cloudflareUsage.workers.budget.requestHeadroom : null,
      },
      turso,
      pair,
    },
    d1: cloudflareDiagnostic?.d1 || { available: false },
    workers: {
      available: Boolean(workers),
      expected: workers?.expected ?? 7,
      preparationGatesVerified: workers?.preparationGatesVerified === true,
      maintenanceEnabledEverywhere: maintenanceAll,
      repositoryFreezeFlag: env.D1_TURSO_MIGRATION_FREEZE === "true",
      strictFreeze,
      items: workers?.items || [],
    },
    customDomains: cloudflareDiagnostic?.customDomains || { complete: false, workers: [] },
    destinations: destinationConnectivity,
    window: {
      configuredRowsCap,
      configuredBytesCap,
      maxRowsPerExtractionRun: 100_000,
      minimumExtractionRunsAtRowsCap: configuredRowsCap === null ? null : Math.ceil(configuredRowsCap / 100_000),
      importPageRows: 100,
      minimumImportPagesAtRowsCap: configuredRowsCap === null ? null : Math.ceil(configuredRowsCap / 100),
      durationEstimable: false,
      reason: "NO_CURRENT_D1_ROW_COUNT_OR_MEASURED_END_TO_END_THROUGHPUT",
    },
  };
  report.readiness = {
    readyForReview: pair.ok && cloudflareUsage?.safeToStart === true &&
      workers?.preparationGatesVerified === true && cloudflareDiagnostic?.d1?.metadata?.identityMatches === true &&
      cloudflareDiagnostic?.customDomains?.complete === true && destinationConnectivity.separated &&
      destinationConnectivity.publicConnected && destinationConnectivity.privateConnected &&
      turso.metrics.length === 4 && turso.metrics.every(metric =>
        metric.projectedPercent !== null && metric.projectedPercent < Number(turso.maxPercent)),
    decision: "DIAGNOSTIC_ONLY_NO_MIGRATION_AUTHORIZATION",
  };
  return report;
}

async function main() {
  const report = await summarizeD1TursoDiagnostic();
  const output = process.env.D1_TURSO_DIAGNOSTIC_REPORT_FILE;
  if (output) await import("node:fs/promises").then(({ writeFile }) =>
    writeFile(output, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 }));
  process.stdout.write(`${JSON.stringify({
    decision: report.readiness.decision,
    readyForReview: report.readiness.readyForReview,
    cloudflareD1Reason: report.budgets.cloudflare.d1Reason,
    pairedBudgetOk: report.budgets.pair.ok,
    tursoPublicConnected: report.destinations.publicConnected,
    tursoPrivateConnected: report.destinations.privateConnected,
    workerPreparationGatesVerified: report.workers.preparationGatesVerified,
    maintenanceEnabledEverywhere: report.workers.maintenanceEnabledEverywhere,
    strictFreezeEffective: report.workers.strictFreeze.effective,
    customDomainsComplete: report.customDomains.complete,
    mutationAttempted: false,
  })}\n`);
  if (!report.readiness.readyForReview) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { await main(); }
  catch (error) {
    process.stderr.write(`${/^[A-Z0-9_:-]{1,100}$/.test(error?.message || "") ? error.message : "D1_TURSO_DIAGNOSTIC_SUMMARY_FAILED"}\n`);
    process.exitCode = 1;
  }
}
