import { pathToFileURL } from "node:url";
import { resolve } from "node:path";
import { checkWorker, FREEZE_WORKERS } from "./diagnose-d1-turso-migration.mjs";
import { D1_WRITER_WORKFLOWS, listD1ActiveWorkflowRuns, verifyD1WriterBranchProtection, verifyD1WriterWorkflowGates } from "./d1-writer-workflow-gates.mjs";
export { D1_WRITER_WORKFLOWS };
const fail = code => { throw new Error(code); };
const required = (env, key) => { if (!env[key]) fail(`WRITER_FREEZE_${key}_REQUIRED`); return env[key]; };

export async function verifyD1WriterFreeze({ env = process.env, fetcher = fetch, now = Date.now } = {}) {
  const repo = required(env, "GITHUB_REPOSITORY");
  const runId = required(env, "GITHUB_RUN_ID");
  const candidateSha = required(env, "CANDIDATE_SHA");
  const operationId = required(env, "OPERATION_ID");
  const defaultBranch = required(env, "GITHUB_DEFAULT_BRANCH");
  if (repo !== "possee41/docentetuc" || env.GITHUB_REF !== "refs/heads/candidate/turso-stage7-consolidated-20261202" ||
      env.GITHUB_SHA !== candidateSha || !/^[a-f0-9]{40}$/.test(candidateSha) || !/^[A-Za-z0-9:_-]{6,100}$/.test(operationId) ||
      env.GITHUB_RUN_ATTEMPT !== "1" || !/^[A-Za-z0-9._/-]{1,100}$/.test(defaultBranch) || defaultBranch.includes(".."))
    fail("WRITER_FREEZE_IDENTITY_INVALID");
  if (env.D1_TURSO_MIGRATION_FREEZE !== "true") fail("WRITER_FREEZE_GITHUB_FLAG_NOT_SET");
  const ghToken = required(env, "GH_TOKEN");
  const accountId = required(env, "D1_ACCOUNT_ID");
  const cfToken = required(env, "CLOUDFLARE_API_TOKEN");
  const activeRuns = await listD1ActiveWorkflowRuns({ repo, token: ghToken, currentRunId: runId, fetcher });
  if (!activeRuns.available) fail(activeRuns.reason === "WORKFLOW_RUNS_INCOMPLETE"
    ? "WRITER_FREEZE_GITHUB_RUNS_INCOMPLETE" : "WRITER_FREEZE_GITHUB_RUNS_READ_FAILED");
  if (activeRuns.activeCount) fail("WRITER_FREEZE_ACTIONS_RUN_ACTIVE");

  const workflowGates = await verifyD1WriterWorkflowGates({ repo, defaultBranch, token: ghToken, fetcher });
  if (!workflowGates.verified) fail(workflowGates.reason === "WORKFLOW_SOURCE_UNAVAILABLE"
    ? "WRITER_FREEZE_WORKFLOW_SOURCE_READ_FAILED" : "WRITER_FREEZE_WORKFLOW_GATE_MISSING");
  const branchProtection = await verifyD1WriterBranchProtection({ repo, defaultBranch,
    candidateBranch: "candidate/turso-stage7-consolidated-20261202", token: ghToken, fetcher });
  if (!branchProtection.verified) fail(branchProtection.reason === "BRANCH_PROTECTION_READ_FAILED"
    ? "WRITER_FREEZE_BRANCH_PROTECTION_READ_FAILED" : "WRITER_FREEZE_BRANCH_PROTECTION_MISSING");

  const workerResults = [];
  for (const name of FREEZE_WORKERS) {
    try { workerResults.push(await checkWorker({ name, account: accountId, token: cfToken, fetcher })); }
    catch { workerResults.push({ name, settingsReadable: false, deploymentReadable: false, contentReadable: false,
      maintenanceBinding: { enabled: false, activeVersionEnabled: false }, deploymentVersionVerified: false,
      maintenanceGate: { implemented: false }, effectiveGateVerified: false, failedChecks: ["WORKER_CHECK_FAILED"] }); }
  }
  const checkedWorkers = workerResults.map(worker => ({ name: worker.name,
    maintenanceMode: worker.maintenanceBinding.enabled && worker.maintenanceBinding.activeVersionEnabled,
    activeVersionVerified: worker.deploymentVersionVerified,
    gateInCodeVerified: worker.maintenanceGate.implemented,
    effectiveGateVerified: worker.effectiveGateVerified,
    failedChecks: worker.failedChecks?.length ? worker.failedChecks : worker.effectiveGateVerified ? [] : ["EFFECTIVE_GATE_NOT_VERIFIED"] }));
  const failedWorkers = checkedWorkers.filter(worker => worker.failedChecks.length);
  if (failedWorkers.length) {
    const evidence = { freezeVerified: false, checkedAt: new Date(now()).toISOString(), githubFreeze: true,
      repository: repo, ref: env.GITHUB_REF, runAttempt: Number(env.GITHUB_RUN_ATTEMPT),
      runId, candidateSha, operationId, otherActiveRuns: activeRuns.activeCount,
      activeWorkflowStatusesChecked: activeRuns.checkedStatuses,
      writerWorkflowGates: { checked: workflowGates.checked, verified: workflowGates.verified },
      workers: checkedWorkers };
    const first = failedWorkers[0];
    const error = new Error(`WRITER_FREEZE_WORKER_GATE_NOT_EFFECTIVE:${first.name}:${first.failedChecks.join("+")}`);
    error.code = "WRITER_FREEZE_WORKER_GATE_NOT_EFFECTIVE";
    error.evidence = evidence;
    throw error;
  }
  return { freezeVerified: true, checkedAt: new Date(now()).toISOString(), githubFreeze: true,
    repository: repo, ref: env.GITHUB_REF, runAttempt: Number(env.GITHUB_RUN_ATTEMPT),
    runId, candidateSha, operationId, otherActiveRuns: activeRuns.activeCount,
    activeWorkflowStatusesChecked: activeRuns.checkedStatuses, branchProtection,
    writerWorkflowGates: { checked: workflowGates.checked, verified: workflowGates.verified }, workers: checkedWorkers };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { process.stdout.write(`${JSON.stringify(await verifyD1WriterFreeze())}\n`); }
  catch (error) {
    const failure = /^[A-Za-z0-9_:+-]{1,240}$/.test(error?.message || "") ? error.message : "WRITER_FREEZE_CHECK_FAILED";
    process.stdout.write(`${JSON.stringify(error?.evidence || { freezeVerified: false, failure })}\n`);
    process.stderr.write(`${failure}\n`);
    process.exitCode = 1;
  }
}
