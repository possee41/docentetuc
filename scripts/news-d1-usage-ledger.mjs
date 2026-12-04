import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// The workflow holds cloudflare-account-resource-writes for the entire run.
// Charge even confirmed rows that may already be included in Analytics.
export function priorD1Usage({ runId, day, gh = args => execFileSync("gh", args, {encoding:"utf8"}) }) {
  const repo = "possee41/docentetuc";
  const api = path => JSON.parse(gh(["api", `repos/${repo}/${path}`]));
  const since = new Date(Date.parse(day) - 86400000).toISOString().slice(0,10);
  const runs = api(`actions/workflows/turso-news-canary.yml/runs?created=%3E%3D${since}&per_page=100`);
  if (runs.total_count !== runs.workflow_runs.length || runs.total_count >= 100)
    throw Error("D1_OPERATION_HISTORY_INCOMPLETE");
  const current = runs.workflow_runs.find(r => String(r.id) === runId);
  if (current?.created_at?.slice(0,10) !== day || current.run_attempt !== 1) throw Error("D1_OPERATION_DAY_INVALID");
  const total = {rowsRead:0, rowsWritten:0, tursoRowsReserved:0};
  for (const r of runs.workflow_runs) {
    if (String(r.id) === runId || r.status === "queued" || r.status === "pending") continue;
    if (r.status !== "completed" || !Number.isFinite(Date.parse(r.updated_at))) throw Error("D1_OPERATION_HISTORY_AMBIGUOUS");
    if (r.updated_at.slice(0,10) < day) continue;
    if (!Number.isSafeInteger(r.run_attempt) || r.run_attempt < 1) throw Error("D1_OPERATION_HISTORY_AMBIGUOUS");
    // The runner rejects GITHUB_RUN_ATTEMPT !== 1 before constructing D1 REST.
    // Account only for attempt 1; later retries cannot consume D1.
    const jobs = api(`actions/runs/${r.id}/attempts/1/jobs?per_page=100`);
    if (jobs.total_count !== jobs.jobs.length) throw Error("D1_OPERATION_HISTORY_INCOMPLETE");
    const apply = jobs.jobs.find(j => j.name === "transfer-page");
    if (!apply) throw Error("D1_OPERATION_HISTORY_INCOMPLETE");
    if (apply.conclusion === "skipped") continue;
    const step = apply.steps?.find(s => s.name === "Copy one resumable public News page");
    // A missing copy step means the runner never reached the only step that can query D1.
    if (!step) continue;
    if (step?.conclusion === "skipped") continue;
    const dir = mkdtempSync(join(tmpdir(),"news-d1-"));
    try {
      gh(["run","download",String(r.id),"--repo",repo,"--name","d1-resource-receipt","--dir",dir]);
      const receipt = JSON.parse(readFileSync(join(dir,"d1-receipt.json"),"utf8"));
      if (receipt.runId !== String(r.id) || receipt.day !== day || receipt.complete !== true)
        throw Error("D1_OPERATION_RECEIPT_INVALID");
      for (const key of Object.keys(total)) {
        const value=key==="tursoRowsReserved"&&receipt.tursoReadReservation===undefined?0:
          key==="tursoRowsReserved"?receipt.tursoReadReservation:receipt[key];
        if (!Number.isSafeInteger(value) || value < 0 || !Number.isSafeInteger(total[key] + value)) throw Error("D1_OPERATION_RECEIPT_INVALID");
        total[key] += value;
      }
    } finally { rmSync(dir,{recursive:true,force:true}); }
  }
  return total;
}
