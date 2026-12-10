import assert from "node:assert/strict";
import test from "node:test";
import { verifyD1WriterFreeze } from "./verify-d1-writer-freeze.mjs";
import { ACTIVE_RUN_STATUSES, D1_WRITER_WORKFLOW_JOBS, verifyD1WriterBranchProtection } from "./d1-writer-workflow-gates.mjs";

const env = { GITHUB_REPOSITORY: "possee41/docentetuc", GITHUB_REF: "refs/heads/candidate/turso-stage7-consolidated-20261202",
  GITHUB_RUN_ID: "9", GITHUB_RUN_ATTEMPT: "1", GITHUB_SHA: "a".repeat(40), CANDIDATE_SHA: "a".repeat(40), OPERATION_ID: "freeze-test-1",
  GH_TOKEN: "gh-test", D1_ACCOUNT_ID: "account", CLOUDFLARE_API_TOKEN: "cf-test", D1_TURSO_MIGRATION_FREEZE: "true",
  GITHUB_DEFAULT_BRANCH: "fix/navigation-community-1.1" };

function workflowSource(file, omitGate = false) {
  const jobs = D1_WRITER_WORKFLOW_JOBS[file];
  return `jobs:\n${jobs.map(job => `  ${job}:\n    if: github.repository == 'possee41/docentetuc'${omitGate ? "" : " && vars.D1_TURSO_MIGRATION_FREEZE != 'true'"}\n    steps:\n      - run: echo test`).join("\n")}`;
}

function fetcher({ busy = false, busyStatus = "in_progress", malformedStatus = null, denyCloudflare = false,
  denyBranchProtection = false, missingGateWorker = null, missingWorkflowGate = false, mismatchVersionWorker = null,
  maintenanceEnabled = true, branchRules = {} } = {}) {
  return async (url, options = {}) => {
    assert.equal(options.method, "GET");
    if (url.includes("api.github.com")) {
      if (url.includes("/actions/runs?")) {
        const status = new URL(url).searchParams.get("status");
        if (status === malformedStatus) return Response.json({ workflow_runs: [] });
        const runs = status === busyStatus && busy ? [{ id: 10, status }] : [];
        return Response.json({ total_count: runs.length, workflow_runs: runs });
      }
      if (url.includes("/contents/.github/workflows/")) {
        const file = url.split("/contents/.github/workflows/")[1].split("?")[0];
        return new Response(workflowSource(file, missingWorkflowGate && file === "daily-production-sources.yml"), { status: 200 });
      }
      if (url.includes("/rules/branches/")) {
        if (denyBranchProtection) return Response.json({ message: "forbidden" }, { status: 403 });
        const branch = decodeURIComponent(url.split("/rules/branches/")[1]);
        const defaults = [
          { type: "deletion" }, { type: "non_fast_forward" },
          { type: "pull_request", parameters: { required_approving_review_count:
            branch === "candidate/turso-stage7-consolidated-20261202" ? 0 : 1,
          dismiss_stale_reviews_on_push: branch !== "candidate/turso-stage7-consolidated-20261202",
          require_extra_approval_for_unattributed_changes: true } },
        ];
        if (branch === "candidate/turso-stage7-consolidated-20261202") defaults.push({
          type: "required_status_checks", parameters: {
            strict_required_status_checks_policy: true, required_status_checks: [{ context: "audit", integration_id: 15368 }],
          },
        });
        return Response.json(branchRules[branch] || (branch === "fix/navigation-community-1.1" ||
          branch === "candidate/turso-stage7-consolidated-20261202" ? defaults : []));
      }
      throw Error(`unexpected GitHub GET ${url}`);
    }
    if (denyCloudflare) return new Response("", { status: 403 });
    const worker = ["docentetuc", "docentetuc-import-1-2", "docentetuc-juntas-1-2", "docentetuc-news-production-1-2", "docentetuc-notices-1-2", "docentetuc-sources-1-2", "docentetuc-fdci-receiver-1-1"]
      .find(name => url.includes(`/workers/scripts/${name}/`) || url.includes(`/workers/workers/${name}/`));
    assert.ok(worker, `unexpected GET ${url}`);
    const bindings = [{ name: "DOCENTETUC_MAINTENANCE_MODE", type: "plain_text", text: maintenanceEnabled ? "true" : "false" }];
    if (url.endsWith("/settings")) return Response.json({ success: true, result: { bindings } });
    if (url.endsWith("/deployments")) return Response.json({ success: true, result: { deployments: [
      { id: "deployment", created_on: "2026-12-05T00:00:00.000Z", versions: [{ version_id: `version-${worker}`, percentage: 100 }] },
    ] } });
    if (url.endsWith(`/versions/version-${worker}`)) return Response.json({ success: true,
      result: { id: `version-${worker}`, number: 7, resources: { script: { etag: `etag-${worker}` }, bindings } } });
    if (url.includes(`/workers/workers/${worker}/versions/`)) {
      assert.match(url, /\?include=modules$/);
      const source = missingGateWorker === worker ? "export default { fetch() { return new Response('ok') } }" : worker === "docentetuc"
        ? 'if(env.DOCENTETUC_MAINTENANCE_MODE==="true"&&url.pathname.startsWith("/api/"))return Response.json({error:"MAINTENANCE_MODE"},{status:503});'
        : 'if(env.DOCENTETUC_MAINTENANCE_MODE==="true")return reply(503,"MAINTENANCE_MODE");';
      const id = mismatchVersionWorker === worker ? "another-version" : `version-${worker}`;
      return Response.json({ success: true, result: { id, number: 7, main_module: "worker.js",
        modules: [{ name: "worker.js", content_type: "application/javascript+module",
          content_base64: Buffer.from(source).toString("base64") }], bindings } });
    }
    if (url.endsWith("/content/v2")) {
      const source = worker === missingGateWorker ? "export default { fetch() { return new Response('ok') } }" :
        worker === "docentetuc"
          ? `if(env.DOCENTETUC_MAINTENANCE_MODE==="true"&&url.pathname.startsWith("/api/"))return Response.json({error:"MAINTENANCE_MODE"},{status:503});`
          : `if(env.DOCENTETUC_MAINTENANCE_MODE==="true")return reply(503,"MAINTENANCE_MODE");`;
      const boundary = `cf-${worker}-boundary`;
      const multipart = `--${boundary}\r\nContent-Disposition: form-data; name="${worker}.js"; filename="${worker}.js"\r\nContent-Type: application/javascript+module\r\n\r\n${source}\r\n--${boundary}--\r\n`;
      return new Response(multipart, { headers: { "content-type": `multipart/form-data; boundary=${boundary}`, etag: `"latest-content-${worker}"` } });
    }
    throw Error(`unexpected GET ${url}`);
  };
}

test("el freeze requiere la variable directa, ausencia de otras ejecuciones y gates efectivos en siete Workers", async () => {
  const calls = [];
  const observe = async (url, options) => { calls.push(url); return fetcher()(url, options); };
  const result = await verifyD1WriterFreeze({ env, fetcher: observe, now: () => 1_798_000_000_000 });
  assert.equal(result.freezeVerified, true);
  assert.equal(result.otherActiveRuns, 0);
  assert.equal(result.workers.length, 7);
  assert.ok(result.workers.every(worker => worker.effectiveGateVerified && worker.failedChecks.length === 0));
  assert.equal(calls.some(url => url.endsWith("/content/v2")), false);
  assert.equal(result.branchProtection.verified, true);
  assert.deepEqual(result.branchProtection.branches.map(branch => branch.branch),
    ["fix/navigation-community-1.1", "candidate/turso-stage7-consolidated-20261202"]);
  assert.deepEqual(result.branchProtection.branches.map(branch => branch.approvals), [1, 0]);
  assert.deepEqual(result.branchProtection.branches[1].requiredChecks, ["audit"]);
  assert.equal(result.branchProtection.branches[1].strictRequiredStatusChecks, true);
  assert.deepEqual(result.activeWorkflowStatusesChecked, ACTIVE_RUN_STATUSES);
  await assert.rejects(verifyD1WriterFreeze({ env: { ...env, D1_TURSO_MIGRATION_FREEZE: "false" }, fetcher: fetcher() }), /GITHUB_FLAG_NOT_SET/);
  await assert.rejects(verifyD1WriterFreeze({ env: { ...env, D1_TURSO_MIGRATION_FREEZE: undefined }, fetcher: fetcher() }), /GITHUB_FLAG_NOT_SET/);
  await assert.rejects(verifyD1WriterFreeze({ env, fetcher: fetcher({ busy: true }) }), /ACTIONS_RUN_ACTIVE/);
  await assert.rejects(verifyD1WriterFreeze({ env, fetcher: fetcher({ busy: true, busyStatus: "waiting" }) }), /ACTIONS_RUN_ACTIVE/);
  await assert.rejects(verifyD1WriterFreeze({ env, fetcher: fetcher({ malformedStatus: "pending" }) }), /GITHUB_RUNS_INCOMPLETE/);
  await assert.rejects(verifyD1WriterFreeze({ env, fetcher: fetcher({ missingGateWorker: "docentetuc-juntas-1-2" }) }),
    error => error.message.includes("docentetuc-juntas-1-2") && error.message.includes("MAINTENANCE_FLAG_CHECK_MISSING") &&
      error.evidence.freezeVerified === false && error.evidence.workers.some(worker =>
        worker.name === "docentetuc-juntas-1-2" && worker.failedChecks.includes("MAINTENANCE_FLAG_CHECK_MISSING")));
  await assert.rejects(verifyD1WriterFreeze({ env, fetcher: fetcher({ mismatchVersionWorker: "docentetuc-import-1-2" }) }),
    error => error.message.includes("docentetuc-import-1-2") && error.message.includes("ACTIVE_VERSION_ID_MISMATCH") &&
      error.evidence.workers.length === 7);
  await assert.rejects(verifyD1WriterFreeze({ env, fetcher: fetcher({ maintenanceEnabled: false }) }),
    /WORKER_GATE_NOT_EFFECTIVE/);
  await assert.rejects(verifyD1WriterFreeze({ env, fetcher: fetcher({ missingWorkflowGate: true }) }), /WORKFLOW_GATE_MISSING/);
  const unprotectedDefault = async (url, options) => {
    if (url.includes("/rules/branches/fix%2Fnavigation-community-1.1")) return Response.json([]);
    return fetcher()(url, options);
  };
  await assert.rejects(verifyD1WriterFreeze({ env, fetcher: unprotectedDefault }), /BRANCH_PROTECTION_MISSING/);
  await assert.rejects(verifyD1WriterFreeze({ env, fetcher: fetcher({ denyBranchProtection: true }) }), /BRANCH_PROTECTION_READ_FAILED/);
});

test("la protección diferencia default y candidata sin aceptar aprobación extra incompatible", async () => {
  const verify = branchRules => verifyD1WriterBranchProtection({
    repo: "possee41/docentetuc", defaultBranch: "fix/navigation-community-1.1",
    candidateBranch: "candidate/turso-stage7-consolidated-20261202", token: "gh-test",
    fetcher: fetcher({ branchRules }),
  });
  const candidate = "candidate/turso-stage7-consolidated-20261202";
  const defaultBranch = "fix/navigation-community-1.1";
  const rules = [
    { type: "deletion" }, { type: "non_fast_forward" },
    { type: "pull_request", parameters: {
      required_approving_review_count: 0, require_extra_approval_for_unattributed_changes: true,
    } },
    { type: "required_status_checks", parameters: {
      strict_required_status_checks_policy: true, required_status_checks: [{ context: "audit" }],
    } },
  ];
  const missingStatus = rules.filter(rule => rule.type !== "required_status_checks");
  const noAudit = rules.map(rule => rule.type === "required_status_checks"
    ? { ...rule, parameters: { ...rule.parameters, required_status_checks: [{ context: "build" }] } } : rule);
  const staleBranchAllowed = rules.map(rule => rule.type === "required_status_checks"
    ? { ...rule, parameters: { ...rule.parameters, strict_required_status_checks_policy: false } } : rule);
  const noDeletion = rules.filter(rule => rule.type !== "deletion");
  const noForcePushProtection = rules.filter(rule => rule.type !== "non_fast_forward");

  assert.equal((await verify({})).verified, true);
  assert.equal((await verify({ [candidate]: rules.map(rule => rule.type === "pull_request"
    ? { ...rule, parameters: { ...rule.parameters, required_approving_review_count: 1 } } : rule) })).verified, false);
  assert.equal((await verify({ [defaultBranch]: [
    { type: "deletion" }, { type: "non_fast_forward" },
    { type: "pull_request", parameters: { required_approving_review_count: 0,
      dismiss_stale_reviews_on_push: true, require_extra_approval_for_unattributed_changes: true } },
  ] })).verified, false);
  assert.equal((await verify({ [candidate]: missingStatus })).verified, false);
  assert.equal((await verify({ [candidate]: noAudit })).verified, false);
  assert.equal((await verify({ [candidate]: staleBranchAllowed })).verified, false);
  assert.equal((await verify({ [candidate]: noDeletion })).verified, false);
  assert.equal((await verify({ [candidate]: noForcePushProtection })).verified, false);
  assert.equal((await verify({ [candidate]: rules.map(rule => rule.type === "pull_request"
    ? { ...rule, parameters: {} } : rule) })).verified, false);
  assert.equal((await verify({ [candidate]: rules.map(rule => rule.type === "pull_request"
    ? { ...rule, parameters: { ...rule.parameters, required_approving_review_count: "0" } } : rule) })).verified, false);
  assert.equal((await verify({ [defaultBranch]: [
    { type: "deletion" }, { type: "non_fast_forward" },
    { type: "pull_request", parameters: { required_approving_review_count: 1,
      dismiss_stale_reviews_on_push: false, require_extra_approval_for_unattributed_changes: true } },
  ] })).verified, false);
  assert.equal((await verify({ [candidate]: rules.map(rule => rule.type === "pull_request"
    ? { ...rule, parameters: { ...rule.parameters, require_extra_approval_for_unattributed_changes: false } } : rule) })).verified, false);
});

test("no requiere ni consulta el endpoint de Variables de GitHub", async () => {
  let variablesCalls = 0;
  const base = fetcher();
  const observe = async (url, options) => {
    if (url.includes("/actions/variables")) variablesCalls++;
    return base(url, options);
  };
  const result = await verifyD1WriterFreeze({ env, fetcher: observe });
  assert.equal(result.freezeVerified, true);
  assert.equal(variablesCalls, 0);
});

test("falla cerrado cuando no hay permiso para verificar metadata de Workers", async () => {
  await assert.rejects(verifyD1WriterFreeze({ env, fetcher: fetcher({ denyCloudflare: true }) }), /CLOUDFLARE_SETTINGS_READ_FAILED|WORKER_GATE_NOT_EFFECTIVE/);
});
