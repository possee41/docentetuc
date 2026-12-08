import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The workflow holds cloudflare-account-resource-writes for the entire run.
// Charge even confirmed rows that may already be included in Analytics.
export function priorD1Usage({ runId, day, workflows = [
  { file: "turso-news-canary.yml", jobName: "transfer-page", stepName: "Copy one resumable public News page" },
  { file: "turso-public-catalog-migrate.yml", jobs: [
    { jobName: "catalog-transfer", stepName: "Transfer bounded catalog batch", receiptKind: "resource" },
    { jobName: "full-d1-migration", stepName: "Extract or resume bounded D1 pages", receiptKind: "resource" },
    { jobName: "d1-analytics-probe", stepName: "Issue exactly one fixed read-only D1 query", receiptKind: "probe" },
  ] },
], gh = args => execFileSync("gh", args, {encoding:"utf8"}) }) {
  const repo = "possee41/docentetuc";
  const api = path => JSON.parse(gh(["api", `repos/${repo}/${path}`]));
  const since = new Date(Date.parse(day) - 86400000).toISOString().slice(0,10);
  if (!Array.isArray(workflows) || !workflows.length) throw Error("D1_OPERATION_HISTORY_INVALID");
  const configsByFile = new Map();
  for (const item of workflows) {
    const configs = item.jobs || [{ jobName: item.jobName, stepName: item.stepName }];
    if (!/^[a-z0-9-]+\.yml$/.test(item.file) || !Array.isArray(configs) || !configs.length || configs.some(config =>
      !/^[a-z0-9-]+$/.test(config.jobName || "") || typeof config.stepName !== "string" ||
      config.receiptKind !== undefined && !["resource", "probe"].includes(config.receiptKind))) throw Error("D1_OPERATION_HISTORY_INVALID");
    configsByFile.set(item.file, [...(configsByFile.get(item.file) || []), ...configs]);
  }
  const runGroups = [...configsByFile.entries()].map(([file, configs]) => {
    const runs = api(`actions/workflows/${file}/runs?created=%3E%3D${since}&per_page=100`);
    if (runs.total_count !== runs.workflow_runs.length || runs.total_count >= 100) throw Error("D1_OPERATION_HISTORY_INCOMPLETE");
    return { file, configs, workflowRuns: runs.workflow_runs };
  });
  const current = runGroups.flatMap(group => group.workflowRuns).find(r => String(r.id) === runId);
  if (current?.created_at?.slice(0,10) !== day || current.run_attempt !== 1) throw Error("D1_OPERATION_DAY_INVALID");
  const total = {rowsRead:0, rowsWritten:0, tursoRowsReserved:0, tursoRowsReadReserved:0,
    tursoStorageBytesReserved:0, tursoBytesSyncedReserved:0};
  const seen = new Set();
  for (const { file, configs, workflowRuns } of runGroups) for (const r of workflowRuns) {
    if (seen.has(String(r.id))) continue;
    seen.add(String(r.id));
    if (String(r.id) === runId || r.status === "queued" || r.status === "pending") continue;
    if (r.status !== "completed" || !Number.isFinite(Date.parse(r.updated_at))) throw Error("D1_OPERATION_HISTORY_AMBIGUOUS");
    if (r.updated_at.slice(0,10) < day) continue;
    if (!Number.isSafeInteger(r.run_attempt) || r.run_attempt < 1) throw Error("D1_OPERATION_HISTORY_AMBIGUOUS");
    // Older versions of the full-migration executor did not reject reruns.
    // Their later attempts cannot safely be inferred from attempt 1 receipts.
    if (file === "turso-public-catalog-migrate.yml" && r.run_attempt !== 1) throw Error("D1_OPERATION_HISTORY_AMBIGUOUS");
    // The runner rejects GITHUB_RUN_ATTEMPT !== 1 before constructing D1 REST.
    // Account only for attempt 1; later retries cannot consume D1.
    const jobs = api(`actions/runs/${r.id}/attempts/1/jobs?per_page=100`);
    if (jobs.total_count !== jobs.jobs.length) throw Error("D1_OPERATION_HISTORY_INCOMPLETE");
    // A completed run with no jobs never executed a step that could query D1.
    // Keep failing closed when the endpoint reports jobs but omits the expected apply job.
    if (jobs.total_count === 0) continue;
    const querySteps = [];
    for (const config of configs) {
      const apply = jobs.jobs.find(j => j.name === config.jobName);
      // The dedicated Analytics probe job was added after older workflow runs.
      // A complete jobs listing without that job proves it could not have issued
      // the probe; keep those historical runs from blocking receipt accounting.
      if (!apply && config.receiptKind === "probe") continue;
      if (!apply) throw Error("D1_OPERATION_HISTORY_INCOMPLETE");
      if (apply.conclusion === "skipped") continue;
      const step = apply.steps?.find(s => s.name === config.stepName);
      if (!step || step.conclusion === "skipped") continue;
      querySteps.push({ config, step });
    }
    if (!querySteps.length) continue;
    if (querySteps.length > 1) throw Error("D1_OPERATION_HISTORY_AMBIGUOUS");
    const dir = mkdtempSync(join(tmpdir(),"news-d1-"));
    try {
      let receipt;
      const { config } = querySteps[0];
      const receiptKind = config.receiptKind || "resource";
      const artifactName = receiptKind === "probe" ? `d1-analytics-probe-${r.id}` : "d1-resource-receipt";
      const receiptFile = receiptKind === "probe" ? "d1-analytics-probe.json" : "d1-receipt.json";
      try {
        gh(["run","download",String(r.id),"--repo",repo,"--name",artifactName,"--dir",dir]);
        receipt = JSON.parse(readFileSync(join(dir,receiptFile),"utf8"));
      } catch {
        throw Error("D1_OPERATION_COST_UNKNOWN");
      }
      if (receiptKind === "probe") {
        const metering = receipt?.metering, execution = receipt?.execution;
        if (receipt.schemaVersion !== 1 || !["ok", "read-reservation-exceeded"].includes(receipt.status) ||
            !Number.isFinite(Date.parse(receipt.checkedAt || "")) || receipt.checkedAt.slice(0,10) !== day ||
            receipt.targetDatabaseId !== "baaf5886-0123-4948-96da-aa7106424549" ||
            receipt.query?.sql !== "SELECT 1 AS analytics_probe" || receipt.query?.rowsReturned !== 1 ||
            receipt.query?.value !== 1 || metering?.requests !== 1 ||
            !Number.isSafeInteger(metering.rowsRead) || metering.rowsRead < 0 ||
            !Number.isSafeInteger(metering.rowsWritten) || metering.rowsWritten !== 0 ||
            metering.rowsReadReserved !== 1 || execution?.mode !== "d1-analytics-probe" ||
            execution.readOnly !== true || execution.d1Queries !== 1 || execution.tursoQueries !== 0 ||
            execution.sqlStatements !== 1 || execution.mutationAttempted !== false) {
          throw Error("D1_OPERATION_RECEIPT_INVALID");
        }
        total.rowsRead += Math.max(metering.rowsRead, metering.rowsReadReserved);
        if (!Number.isSafeInteger(total.rowsRead)) throw Error("D1_OPERATION_RECEIPT_INVALID");
        continue;
      }
      const meteringComplete = receipt.meteringComplete === true || receipt.meteringComplete === undefined && receipt.complete === true;
      const meteringUnknown = receipt.meteringComplete === false && receipt.unknownOutcome === true &&
        Number.isSafeInteger(receipt.estimatedRowsRead) && receipt.estimatedRowsRead >= 0 &&
        Number.isSafeInteger(receipt.estimatedResponseBytes) && receipt.estimatedResponseBytes >= 0 &&
        Number.isSafeInteger(receipt.rowsRead) && receipt.rowsRead >= 0 &&
        Number.isSafeInteger(receipt.rowsWritten) && receipt.rowsWritten >= 0 &&
        Number.isSafeInteger(receipt.d1ResponseBytes) && receipt.d1ResponseBytes >= 0 &&
        Number.isSafeInteger(receipt.d1Requests) && receipt.d1Requests >= 1;
      if (receipt.runId !== String(r.id) || receipt.day !== day || !meteringComplete && !meteringUnknown)
        throw Error("D1_OPERATION_RECEIPT_INVALID");
      for (const key of Object.keys(total)) {
        const legacyValue = key === "tursoRowsReserved" ? receipt.tursoWriteReservation ?? receipt.tursoRowsReserved ?? 0
          : key === "tursoRowsReadReserved" ? receipt.tursoReadReservation ?? 0 : 0;
        const value = key === "rowsRead" && meteringUnknown
          ? receipt.rowsRead + receipt.estimatedRowsRead
          : receipt[key] ?? legacyValue;
        if (!Number.isSafeInteger(value) || value < 0 || !Number.isSafeInteger(total[key] + value)) throw Error("D1_OPERATION_RECEIPT_INVALID");
        total[key] += value;
      }
    } finally { rmSync(dir,{recursive:true,force:true}); }
  }
  return total;
}
