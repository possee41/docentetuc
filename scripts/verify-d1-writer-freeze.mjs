import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const WORKERS = ["docentetuc", "docentetuc-import-1-2", "docentetuc-juntas-1-2", "docentetuc-news-production-1-2", "docentetuc-notices-1-2"];
const fail = code => { throw new Error(code); };
const required = (env, key) => { if (!env[key]) fail(`WRITER_FREEZE_${key}_REQUIRED`); return env[key]; };

export async function verifyD1WriterFreeze({ env = process.env, fetcher = fetch, now = Date.now } = {}) {
  const repo = required(env, "GITHUB_REPOSITORY");
  const runId = required(env, "GITHUB_RUN_ID");
  const candidateSha = required(env, "CANDIDATE_SHA");
  const operationId = required(env, "OPERATION_ID");
  if (repo !== "possee41/docentetuc" || env.GITHUB_REF !== "refs/heads/candidate/turso-stage7-consolidated-20261202" ||
      env.GITHUB_SHA !== candidateSha || !/^[a-f0-9]{40}$/.test(candidateSha) || !/^[A-Za-z0-9:_-]{6,100}$/.test(operationId)) fail("WRITER_FREEZE_IDENTITY_INVALID");
  const ghToken = required(env, "GH_TOKEN");
  const accountId = required(env, "D1_ACCOUNT_ID");
  const cfToken = required(env, "CLOUDFLARE_API_TOKEN");
  const headers = { Accept: "application/vnd.github+json", Authorization: `Bearer ${ghToken}`, "X-GitHub-Api-Version": "2022-11-28" };
  const api = async (url, auth, code) => {
    let response;
    try { response = await fetcher(url, { headers: auth, signal: AbortSignal.timeout(15_000) }); } catch { fail(code); }
    if (!response.ok) fail(code);
    try { return await response.json(); } catch { fail(code); }
  };
  const variable = await api(`https://api.github.com/repos/${repo}/actions/variables/D1_TURSO_MIGRATION_FREEZE`, headers, "WRITER_FREEZE_GITHUB_READ_FAILED");
  if (variable?.value !== "true") fail("WRITER_FREEZE_GITHUB_FLAG_NOT_SET");
  const variables = await api(`https://api.github.com/repos/${repo}/actions/variables?per_page=100`, headers, "WRITER_FREEZE_GITHUB_READ_FAILED");
  if (!Array.isArray(variables?.variables) || Number(variables.total_count) > 100) fail("WRITER_FREEZE_GITHUB_VARIABLES_INCOMPLETE");
  if (variables.variables.some(item => /_ENABLED$/.test(item.name) && String(item.value).toLowerCase() === "true"))
    fail("WRITER_FREEZE_AUTOMATION_FLAG_ACTIVE");
  const runs = await api(`https://api.github.com/repos/${repo}/actions/runs?status=in_progress&per_page=100`, headers, "WRITER_FREEZE_GITHUB_RUNS_READ_FAILED");
  const active = (runs.workflow_runs || []).filter(run => String(run.id) !== String(runId));
  if (!Array.isArray(runs.workflow_runs) || Number(runs.total_count) > 100 || active.length) fail("WRITER_FREEZE_ACTIONS_RUN_ACTIVE");

  const cloudflareHeaders = { Authorization: `Bearer ${cfToken}`, Accept: "application/json" };
  const workers = [];
  for (const name of WORKERS) {
    const settings = await api(`https://api.cloudflare.com/client/v4/accounts/${accountId}/workers/scripts/${encodeURIComponent(name)}/settings`, cloudflareHeaders,
      "WRITER_FREEZE_CLOUDFLARE_SETTINGS_READ_FAILED");
    if (settings?.success !== true) fail("WRITER_FREEZE_CLOUDFLARE_SETTINGS_READ_FAILED");
    const bindings = settings.result?.bindings || [];
    const maintenance = bindings.find(binding => binding.name === "DOCENTETUC_MAINTENANCE_MODE");
    if (maintenance?.type !== "plain_text" || maintenance.text !== "true") fail("WRITER_FREEZE_WORKER_NOT_MAINTAINED");
    workers.push({ name, maintenanceMode: true, version: settings.result?.id || null });
  }
  return { freezeVerified: true, checkedAt: new Date(now()).toISOString(), githubFreeze: true, enabledAutomationFlags: 0,
    runId, candidateSha, operationId,
    otherActiveRuns: 0, workers };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { process.stdout.write(`${JSON.stringify(await verifyD1WriterFreeze())}\n`); }
  catch (error) { process.stderr.write(`${/^[A-Z0-9_:-]{1,120}$/.test(error?.message || "") ? error.message : "WRITER_FREEZE_CHECK_FAILED"}\n`); process.exitCode = 1; }
}
