import assert from "node:assert/strict";
import test from "node:test";
import { detectMaintenanceGate, diagnoseD1Turso } from "./diagnose-d1-turso-migration.mjs";
import { ACTIVE_RUN_STATUSES, D1_WRITER_WORKFLOW_JOBS } from "./d1-writer-workflow-gates.mjs";

const gate = `if(env.DOCENTETUC_MAINTENANCE_MODE==="true")return Response.json({error:"MAINTENANCE_MODE"},{status:503});`;
const mainGate = `if(env.DOCENTETUC_MAINTENANCE_MODE==="true"&&url.pathname.startsWith("/api/"))return Response.json({error:"MAINTENANCE_MODE"},{status:503});`;
const env = {
  D1_TURSO_DIAGNOSE_MODE: "true", D1_TURSO_EXECUTE: "false", D1_TURSO_MAX_ROWS: "750000", D1_TURSO_MAX_BYTES: "200000000",
  D1_ACCOUNT_ID: "account", D1_DATABASE_ID: "database-id", D1_DATABASE_NAME: "docentetuc-db", D1_EXPORT_TOKEN: "synthetic-cf-token",
  CLOUDFLARE_API_TOKEN: "synthetic-cf-token", GH_TOKEN: "synthetic-gh-token", GITHUB_REPOSITORY: "possee41/docentetuc",
  GITHUB_REF: "refs/heads/candidate/turso-stage7-consolidated-20261202", GITHUB_SHA: "a".repeat(40), GITHUB_RUN_ID: "123",
  TURSO_PUBLIC_DATABASE_URL: "libsql://public.example.invalid", TURSO_PUBLIC_AUTH_TOKEN: "synthetic-public-token",
  TURSO_PRIVATE_DATABASE_URL: "libsql://private.example.invalid", TURSO_PRIVATE_AUTH_TOKEN: "synthetic-private-token",
  CLOUDFLARE_USAGE_REPORT_FILE: "cloudflare-usage.json", TURSO_USAGE_REPORT_FILE: "turso-usage.json",
  GITHUB_DEFAULT_BRANCH: "main",
  TURSO_RESERVATION_SETUP: "success", CLOUDFLARE_PREFLIGHT_RESULT: "success", TURSO_PREFLIGHT_RESULT: "success",
};

function workflowSource(file) {
  return `jobs:\n${D1_WRITER_WORKFLOW_JOBS[file].map(job => `  ${job}:\n    if: github.repository == 'possee41/docentetuc' && vars.D1_TURSO_MIGRATION_FREEZE != 'true'\n    steps:\n      - run: echo test`).join("\n")}`;
}

function apiFetcher({ missingJuntasGate = true, fileSize = 54_000_000, runsCount = 0, busyStatus = null,
  malformedStatus = null, moduleVersionMismatch = null } = {}) {
  return async (url, options = {}) => {
    assert.equal(options.method, "GET", "diagnose uses only GET for Cloudflare and GitHub APIs");
    if (url.endsWith("/user/tokens/verify")) return Response.json({ success: true, result: { status: "active" } });
    if (url.includes("/d1/database/")) return Response.json({ success: true, result: { uuid: "database-id", name: "docentetuc-db", file_size: fileSize } });
    if (url.includes("/actions/variables/D1_TURSO_MIGRATION_FREEZE")) return Response.json({ value: "false" });
    if (url.includes("/actions/variables?")) return Response.json({ total_count: variablesCount, variables: [] });
    if (url.includes("/actions/runs?")) {
      const status = new URL(url).searchParams.get("status");
      if (status === malformedStatus) return Response.json({ workflow_runs: [] });
      const runs = runsCount > 100 ? [] : status === busyStatus ? [{ id: 987, status }] : [];
      return Response.json({ total_count: runsCount > 100 ? runsCount : runs.length, workflow_runs: runs });
    }
    if (url.includes("/contents/.github/workflows/")) {
      const file = url.split("/contents/.github/workflows/")[1].split("?")[0];
      return new Response(workflowSource(file), { status: 200 });
    }
    const worker = ["docentetuc", "docentetuc-import-1-2", "docentetuc-juntas-1-2", "docentetuc-news-production-1-2", "docentetuc-notices-1-2", "docentetuc-sources-1-2", "docentetuc-fdci-receiver-1-1"]
      .find(name => url.includes(`/workers/scripts/${name}/`) || url.includes(`/workers/workers/${name}/`));
    if (!worker) throw Error(`unexpected GET ${url}`);
    if (url.endsWith("/settings")) return Response.json({ success: true, result: { bindings: [
      { name: "DOCENTETUC_MAINTENANCE_MODE", type: "plain_text", text: "true" },
    ] } });
    if (url.endsWith("/deployments")) return Response.json({ success: true, result: { deployments: [
      { id: "deployment", created_on: "2026-12-05T00:00:00.000Z", versions: [{ version_id: `version-${worker}`, percentage: 100 }] },
    ] } });
    if (url.endsWith(`/versions/version-${worker}`)) return Response.json({ success: true,
      result: { id: `version-${worker}`, number: 7, resources: { script: { etag: `etag-${worker}` }, bindings: [
        { name: "DOCENTETUC_MAINTENANCE_MODE", type: "plain_text", text: "true" },
      ] } } });
    if (url.includes(`/workers/workers/${worker}/versions/`)) {
      assert.match(url, /\?include=modules$/);
      const versionId = moduleVersionMismatch === worker ? "version-from-another-upload" : `version-${worker}`;
      const moduleSource = worker === "docentetuc-juntas-1-2" && missingJuntasGate ? "export default { fetch() { return new Response('ok') } }"
        : worker === "docentetuc"
          ? 'if(env.DOCENTETUC_MAINTENANCE_MODE==="true"&&url.pathname.startsWith("/api/"))' + gate
          : 'if(env.DOCENTETUC_MAINTENANCE_MODE==="true")' + gate;
      return Response.json({ success: true, result: { id: versionId, number: 7, main_module: "index.js",
        modules: [{ name: "index.js", content_type: "application/javascript+module",
          content_base64: Buffer.from(moduleSource).toString("base64") }],
        bindings: [{ name: "DOCENTETUC_MAINTENANCE_MODE", type: "plain_text", text: "true" }] } });
    }
    if (url.endsWith("/content/v2")) {
      const body = worker === "docentetuc-juntas-1-2" && missingJuntasGate ? "export default { fetch() { return new Response('ok') } }"
        : `${worker === "docentetuc" ? `if(env.DOCENTETUC_MAINTENANCE_MODE===\"true\"&&url.pathname.startsWith(\"/api/\"))` : "if(env.DOCENTETUC_MAINTENANCE_MODE===\"true\")"}${gate}`;
      const boundary = `cf-${worker}-boundary`;
      const multipart = `--${boundary}\r\nContent-Disposition: form-data; name="${worker}.js"; filename="${worker}.js"\r\nContent-Type: application/javascript+module\r\n\r\n${body}\r\n--${boundary}--\r\n`;
      return new Response(multipart, { headers: { "content-type": `multipart/form-data; boundary=${boundary}`, etag: `"latest-content-${worker}"` } });
    }
    throw Error(`unexpected worker GET ${url}`);
  };
}

function budgetReports({ cloudflareAllowed = true } = {}) {
  return {
    cloudflare: { safeToStart: cloudflareAllowed, d1: { rowsRead: 10, rowsWritten: 2, activityAgeMs: 5,
      readHeadroom: 800_000, policy: { runRowsRead: 750_000 }, storage: { status: "OK", totalBytes: 54_000_000 } },
      workers: { status: "OK", budget: { ok: true } } },
    turso: { scope: "organization", organizationBudgetEnforced: true, maxPercent: 75,
      subscription: { plan: "starter", freePlanConfirmed: true, overages: false },
      metrics: [
        { name: "rows_read", used: 10, reserved: 3_001_000, projectedUsed: 3_001_010, limit: 500_000_000, projectedPercent: 0.7 },
        { name: "rows_written", used: 10, reserved: 1_501_000, projectedUsed: 1_501_010, limit: 10_000_000, projectedPercent: 15.1 },
        { name: "storage_bytes", used: 10, reserved: 801_000_000, projectedUsed: 801_000_010, limit: 5_000_000_000, projectedPercent: 16.1 },
        { name: "bytes_synced", used: 10, reserved: 801_000_000, projectedUsed: 801_000_010, limit: 3_000_000_000, projectedPercent: 26.8 },
      ] },
  };
}

test("active-worker gate detection requires the maintenance flag, 503 response, and main-API scope", () => {
  assert.equal(detectMaintenanceGate(mainGate, "docentetuc").implemented, true);
  assert.equal(detectMaintenanceGate(gate, "docentetuc").implemented, false);
  assert.equal(detectMaintenanceGate("if(env.DOCENTETUC_MAINTENANCE_MODE===\"true\")return new Response('ok')", "docentetuc-import-1-2").implemented, false);
  assert.equal(detectMaintenanceGate(`if(env.DOCENTETUC_MAINTENANCE_MODE==="true")return reply({error:"Mantenimiento."},503);`, "docentetuc-import-1-2").implemented, true);
  assert.equal(detectMaintenanceGate(`if(env.DOCENTETUC_MAINTENANCE_MODE==="true")return reply(503,"MAINTENANCE_MODE"); if(path.startsWith("/api/")) return reply(200);`, "docentetuc").implemented, false);
  assert.equal(detectMaintenanceGate(`if(path.startsWith("/api/"))return reply(503,"MAINTENANCE_MODE"); if(env.DOCENTETUC_MAINTENANCE_MODE==="true")return reply(200);`, "docentetuc").implemented, false);
  assert.equal(detectMaintenanceGate(`// if(env.DOCENTETUC_MAINTENANCE_MODE==="true")return reply(503,"MAINTENANCE_MODE");`, "docentetuc-import-1-2").implemented, false);
});

test("syntax diagnostics identify malformed deployed Worker code", () => {
  const malformed = detectMaintenanceGate("if (env.DOCENTETUC_MAINTENANCE_MODE === 'true') { return ;", "docentetuc-import-1-2");
  assert.equal(malformed.syntaxValid, false);
  assert.ok(malformed.failedChecks.includes("SOURCE_SYNTAX_INVALID"));
});

test("Cloudflare version modules verify deployed code identity without content/v2 ETag", async () => {
  const multipart = await apiFetcher({ missingJuntasGate: false })(
    "https://api.cloudflare.com/client/v4/accounts/account/workers/scripts/docentetuc-import-1-2/content/v2", { method: "GET" });
  assert.match(multipart.headers.get("content-type"), /^multipart\/form-data; boundary=/);
  assert.match(await multipart.text(), /Content-Disposition: form-data; name="docentetuc-import-1-2\.js"/);
  assert.equal(multipart.headers.get("etag"), '"latest-content-docentetuc-import-1-2"');

  const calls = [];
  const fetcher = async (url, options) => { calls.push(url); return apiFetcher({ missingJuntasGate: false })(url, options); };
  const report = await diagnoseD1Turso({ env, fetcher,
    clientFactory: () => ({ execute: async () => ({ rows: [{ probe: 1 }] }), close() {} }),
    reportReader: async path => path.includes("cloudflare") ? budgetReports().cloudflare : budgetReports().turso });
  assert.equal(report.workers.length, 7);
  assert.equal(report.workers.every(worker => worker.effectiveGateVerified), true);
  assert.ok(calls.some(url => url.includes("/workers/workers/docentetuc-import-1-2/versions/version-docentetuc-import-1-2?include=modules")));
  assert.equal(calls.some(url => url.endsWith("/content/v2")), false);

  const mismatch = await diagnoseD1Turso({ env, fetcher: apiFetcher({ missingJuntasGate: false,
    moduleVersionMismatch: "docentetuc-import-1-2" }),
    clientFactory: () => ({ execute: async () => ({ rows: [{ probe: 1 }] }), close() {} }),
    reportReader: async path => path.includes("cloudflare") ? budgetReports().cloudflare : budgetReports().turso });
  const importer = mismatch.workers.find(worker => worker.name === "docentetuc-import-1-2");
  assert.equal(importer.deploymentVersionVerified, false);
  assert.ok(importer.failedChecks.includes("ACTIVE_VERSION_ID_MISMATCH"));
});

test("diagnose returns partial budgets and identifies a configured-but-unimplemented Worker gate", async () => {
  const calls = [];
  const fetcher = async (url, options) => { calls.push({ url, method: options.method }); return apiFetcher()(url, options); };
  const queries = [];
  const clientFactory = () => ({ execute: async sql => { queries.push(sql); assert.equal(sql, "SELECT 1 AS probe"); return { rows: [{ probe: 1 }] }; }, close() {} });
  const budgets = budgetReports({ cloudflareAllowed: false });
  const report = await diagnoseD1Turso({ env, fetcher, clientFactory, now: () => 1, wallClock: () => 1_798_000_000_000,
    reportReader: async path => path.includes("cloudflare") ? budgets.cloudflare : budgets.turso });
  assert.equal(report.decision, "BLOCKED");
  assert.equal(report.d1.fileSizeBytes, 54_000_000);
  assert.equal(report.d1.exportTokenActive, true);
  assert.equal(report.destinations.separated, true);
  assert.equal(report.destinations.public.connected, true);
  assert.equal(report.destinations.private.connected, true);
  assert.equal(report.budgets.cloudflare.allowed, false);
  assert.equal(report.budgets.turso.allowed, true);
  assert.equal(report.limits.rows.matches, true);
  assert.equal(report.limits.bytes.matches, true);
  assert.equal(report.workers.length, 7);
  assert.equal(report.workers.find(worker => worker.name === "docentetuc-juntas-1-2").effectiveGateVerified, false);
  assert.equal(report.freezeVerifierPermissions.githubReadEffective, true);
  assert.equal(report.freezeVerifierPermissions.githubVariableRestReadRequired, false);
  assert.equal(report.freezeVerifierPermissions.githubVariablesRead, null);
  assert.equal(report.freezeVerifierPermissions.writerWorkflowFreezeGatesVerified, true);
  assert.equal(report.freezeVerifierPermissions.writerWorkflowFreezeGateFilesChecked, 15);
  assert.deepEqual(report.freezeVerifierPermissions.githubWorkflowRunStatusesChecked, ACTIVE_RUN_STATUSES);
  assert.equal(report.freezeVerifierPermissions.cloudflareReadEffective, true);
  assert.deepEqual(queries, ["SELECT 1 AS probe", "SELECT 1 AS probe"]);
  assert.ok(calls.every(call => call.method === "GET"));
  assert.deepEqual(report.execution, { mode: "diagnose", execute: false, databaseMutationAttempted: false,
    sqlIssuedToD1: false, d1ExportStarted: false });
});

test("diagnose rejects execute=true before making any provider request", async () => {
  let calls = 0;
  await assert.rejects(diagnoseD1Turso({ env: { ...env, D1_TURSO_EXECUTE: "true" }, fetcher: async () => { calls++; },
    clientFactory: () => { calls++; } }), /DIAGNOSE_READ_ONLY_GUARD_REQUIRED/);
  assert.equal(calls, 0);
});

test("diagnose reports both providers even when configuration limits or budget reservations fail", async () => {
  const reports = budgetReports();
  const report = await diagnoseD1Turso({ env: { ...env, D1_TURSO_MAX_ROWS: "1" }, fetcher: apiFetcher(),
    clientFactory: () => ({ execute: async () => ({ rows: [{ probe: 1 }] }), close() {} }),
    reportReader: async path => path.includes("cloudflare") ? reports.cloudflare : reports.turso });
  assert.equal(report.limits.rows.matches, false);
  assert.equal(report.budgets.cloudflare.available, true);
  assert.equal(report.budgets.turso.available, true);
  assert.equal(report.budgets.turso.allowed, true);
});

test("diagnose blocks an oversized D1 image and incomplete GitHub workflow-run listings", async () => {
  const report = await diagnoseD1Turso({ env, fetcher: apiFetcher({ fileSize: 200_000_001, missingJuntasGate: false, runsCount: 101 }),
    clientFactory: () => ({ execute: async () => ({ rows: [{ probe: 1 }] }), close() {} }),
    reportReader: async path => path.includes("cloudflare") ? budgetReports().cloudflare : budgetReports().turso });
  assert.equal(report.limits.d1MetadataWithinByteCap, false);
  assert.equal(report.decision, "BLOCKED");
  assert.equal(report.freezeVerifierPermissions.githubReadEffective, false);
  assert.equal(report.freezeVerifierPermissions.otherActiveRuns, null);
});

test("diagnose checks queued and waiting runs and fails closed on a missing count", async () => {
  const reports = budgetReports();
  const run = async fetcher => diagnoseD1Turso({ env: { ...env, D1_TURSO_MIGRATION_FREEZE: "true" }, fetcher,
    clientFactory: () => ({ execute: async () => ({ rows: [{ probe: 1 }] }), close() {} }),
    reportReader: async path => path.includes("cloudflare") ? reports.cloudflare : reports.turso });
  const waiting = await run(apiFetcher({ busyStatus: "waiting" }));
  assert.equal(waiting.freezeVerifierPermissions.otherActiveRuns, 1);
  assert.equal(waiting.freezeVerifierPermissions.readyToFreeze, false);
  assert.deepEqual(waiting.freezeVerifierPermissions.githubWorkflowRunStatusesChecked, ACTIVE_RUN_STATUSES);
  const incomplete = await run(apiFetcher({ malformedStatus: "pending" }));
  assert.equal(incomplete.freezeVerifierPermissions.githubWorkflowRunsRead, false);
  assert.equal(incomplete.freezeVerifierPermissions.otherActiveRuns, null);
  assert.equal(incomplete.freezeVerifierPermissions.readyToFreeze, false);
});

test("diagnose treats UUID as authoritative when the optional database name is unset and reports missing credentials safely", async () => {
  const reports = budgetReports();
  const report = await diagnoseD1Turso({ env: { ...env, D1_DATABASE_NAME: "", TURSO_PUBLIC_AUTH_TOKEN: "" },
    fetcher: apiFetcher(), clientFactory: () => ({ execute: async () => ({ rows: [{ probe: 1 }] }), close() {} }),
    reportReader: async path => path.includes("cloudflare") ? reports.cloudflare : reports.turso });
  assert.equal(report.d1.metadataUuidMatches, true);
  assert.equal(report.d1.metadataNameMatches, null);
  assert.equal(report.d1.metadataIdentityMatches, true);
  assert.equal(report.d1.databaseNameConfigured, false);
  assert.equal(report.destinations.public.endpointConfigured, true);
  assert.equal(report.destinations.public.tokenConfigured, false);
  assert.equal(report.destinations.public.reason, "CREDENTIALS_UNAVAILABLE");
  assert.equal(report.destinations.private.tokenConfigured, true);
  assert.equal(report.freezeVerifierPermissions.githubTokenAvailable, true);

  const wrongName = await diagnoseD1Turso({ env: { ...env, D1_DATABASE_NAME: "wrong-name" },
    fetcher: apiFetcher(), clientFactory: () => ({ execute: async () => ({ rows: [{ probe: 1 }] }), close() {} }),
    reportReader: async path => path.includes("cloudflare") ? reports.cloudflare : reports.turso });
  assert.equal(wrongName.d1.metadataUuidMatches, true);
  assert.equal(wrongName.d1.metadataNameMatches, false);
  assert.equal(wrongName.d1.metadataIdentityMatches, false);
});

test("diagnose does not call the GitHub variables endpoint and reports direct freeze context status", async () => {
  const reports = budgetReports();
  const calls = [];
  const fetcher = async (url, options) => { calls.push(url); return apiFetcher()(url, options); };
  const report = await diagnoseD1Turso({ env: { ...env, D1_TURSO_MIGRATION_FREEZE: "true" }, fetcher,
    clientFactory: () => ({ execute: async () => ({ rows: [{ probe: 1 }] }), close() {} }),
    reportReader: async path => path.includes("cloudflare") ? reports.cloudflare : reports.turso });
  assert.equal(report.freezeVerifierPermissions.githubTokenAvailable, true);
  assert.equal(report.freezeVerifierPermissions.githubVariablesRead, null);
  assert.equal(report.freezeVerifierPermissions.githubVariableRestReadRequired, false);
  assert.equal(report.freezeVerifierPermissions.freezeFlagContextAvailable, true);
  assert.equal(report.freezeVerifierPermissions.freezeFlagContextStatus, "available");
  assert.equal(report.freezeVerifierPermissions.freezeFlagEnabled, true);
  assert.equal(calls.some(url => url.includes("/actions/variables")), false);
  assert.equal(JSON.stringify(report).includes("synthetic-gh-token"), false);

  const missing = await diagnoseD1Turso({ env, fetcher,
    clientFactory: () => ({ execute: async () => ({ rows: [{ probe: 1 }] }), close() {} }),
    reportReader: async path => path.includes("cloudflare") ? reports.cloudflare : reports.turso });
  assert.equal(missing.freezeVerifierPermissions.freezeFlagContextAvailable, false);
  assert.equal(missing.freezeVerifierPermissions.freezeFlagContextStatus, "unavailable_or_invalid");
});
