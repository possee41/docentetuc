import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The workflow holds cloudflare-account-resource-writes for the entire run.
// Charge even confirmed rows that may already be included in Analytics.
export function priorD1Usage({ runId, day, workflows = [
  { file: "turso-news-canary.yml", jobName: "transfer-page", stepName: "Copy one resumable public News page" },
  { file: "turso-public-catalog-migrate.yml", jobName: "catalog-transfer", stepName: "Transfer bounded catalog batch" },
], gh = args => execFileSync("gh", args, {encoding:"utf8"}) }) {
  const repo = "possee41/docentetuc";
  const api = path => JSON.parse(gh(["api", `repos/${repo}/${path}`]));
  const since = new Date(Date.parse(day) - 86400000).toISOString().slice(0,10);
  if (!Array.isArray(workflows) || !workflows.length || workflows.some(w => !/^[a-z0-9-]+\.yml$/.test(w.file) ||
    !/^[a-z0-9-]+$/.test(w.jobName) || typeof w.stepName !== "string")) throw Error("D1_OPERATION_HISTORY_INVALID");
  const runGroups = workflows.map(config => {
    const runs = api(`actions/workflows/${config.file}/runs?created=%3E%3D${since}&per_page=100`);
    if (runs.total_count !== runs.workflow_runs.length || runs.total_count >= 100) throw Error("D1_OPERATION_HISTORY_INCOMPLETE");
    return { config, workflowRuns: runs.workflow_runs };
  });
  const current = runGroups.flatMap(group => group.workflowRuns).find(r => String(r.id) === runId);
  if (current?.created_at?.slice(0,10) !== day || current.run_attempt !== 1) throw Error("D1_OPERATION_DAY_INVALID");
  const total = {rowsRead:0, rowsWritten:0, tursoRowsReserved:0, tursoRowsReadReserved:0,
    tursoStorageBytesReserved:0, tursoBytesSyncedReserved:0};
  const seen = new Set();
  for (const { config, workflowRuns } of runGroups) for (const r of workflowRuns) {
    if (seen.has(String(r.id))) continue;
    seen.add(String(r.id));
    if (String(r.id) === runId || r.status === "queued" || r.status === "pending") continue;
    if (r.status !== "completed" || !Number.isFinite(Date.parse(r.updated_at))) throw Error("D1_OPERATION_HISTORY_AMBIGUOUS");
    if (r.updated_at.slice(0,10) < day) continue;
    if (!Number.isSafeInteger(r.run_attempt) || r.run_attempt < 1) throw Error("D1_OPERATION_HISTORY_AMBIGUOUS");
    // The runner rejects GITHUB_RUN_ATTEMPT !== 1 before constructing D1 REST.
    // Account only for attempt 1; later retries cannot consume D1.
    const jobs = api(`actions/runs/${r.id}/attempts/1/jobs?per_page=100`);
    if (jobs.total_count !== jobs.jobs.length) throw Error("D1_OPERATION_HISTORY_INCOMPLETE");
    // A completed run with no jobs never executed a step that could query D1.
    // Keep failing closed when the endpoint reports jobs but omits the expected apply job.
    if (jobs.total_count === 0) continue;
    const apply = jobs.jobs.find(j => j.name === config.jobName);
    if (!apply) throw Error("D1_OPERATION_HISTORY_INCOMPLETE");
    if (apply.conclusion === "skipped") continue;
    const step = apply.steps?.find(s => s.name === config.stepName);
    // A missing copy step means the runner never reached the only step that can query D1.
    if (!step) continue;
    if (step?.conclusion === "skipped") continue;
    const dir = mkdtempSync(join(tmpdir(),"news-d1-"));
    try {
      gh(["run","download",String(r.id),"--repo",repo,"--name","d1-resource-receipt","--dir",dir]);
      const receipt = JSON.parse(readFileSync(join(dir,"d1-receipt.json"),"utf8"));
      const meteringComplete = receipt.meteringComplete === true || receipt.meteringComplete === undefined && receipt.complete === true;
      if (receipt.runId !== String(r.id) || receipt.day !== day || !meteringComplete)
        throw Error("D1_OPERATION_RECEIPT_INVALID");
      for (const key of Object.keys(total)) {
        const legacyValue = key === "tursoRowsReserved" ? receipt.tursoWriteReservation ?? receipt.tursoRowsReserved ?? 0
          : key === "tursoRowsReadReserved" ? receipt.tursoReadReservation ?? 0 : 0;
        const value=receipt[key] ?? legacyValue;
        if (!Number.isSafeInteger(value) || value < 0 || !Number.isSafeInteger(total[key] + value)) throw Error("D1_OPERATION_RECEIPT_INVALID");
        total[key] += value;
      }
    } finally { rmSync(dir,{recursive:true,force:true}); }
  }
  return total;
}
