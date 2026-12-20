import assert from "node:assert/strict";
import test from "node:test";
import { diagnoseCloudflareReadOnly } from "./diagnose-cloudflare-readonly.mjs";
import { D1_TRANSITION_WORKERS } from "./d1-transition-manifest.mjs";

test("Cloudflare diagnostic only makes GET requests and separates gate preparation from enabled maintenance", async () => {
  const methods = [];
  const fetcher = async (url, init = {}) => {
    methods.push(init.method);
    const parsed = new URL(url);
    let payload = { success: true, result: {} };
    if (parsed.pathname.endsWith("/d1/database/db-id")) {
      payload.result = { uuid: "db-id", name: "docentetuc", file_size: 10 };
    } else if (parsed.pathname.endsWith("/settings")) {
      payload.result = { bindings: [{ name: "DOCENTETUC_MAINTENANCE_MODE", type: "plain_text", text: "false" }] };
    } else if (parsed.pathname.endsWith("/deployments")) {
      payload.result = { deployments: [{ created_on: "2026-12-08T00:00:00Z", versions: [] }] };
    } else if (parsed.pathname.endsWith("/domains")) {
      payload.result = [];
      payload.result_info = { page: 1, total_pages: 0 };
    }
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  };
  const report = await diagnoseCloudflareReadOnly({
    env: {
      CLOUDFLARE_API_TOKEN: "synthetic-token-that-must-not-be-reported-0123456789",
      D1_ACCOUNT_ID: "a".repeat(32),
      D1_DATABASE_ID: "db-id",
      D1_DATABASE_NAME: "docentetuc",
      GITHUB_SHA: "b".repeat(40),
    },
    fetcher,
  });

  assert.equal(methods.length > 0, true);
  assert.deepEqual(new Set(methods), new Set(["GET"]));
  assert.deepEqual(report.workers.items.map(worker => worker.name), D1_TRANSITION_WORKERS);
  assert.equal(report.execution.mutationAttempted, false);
  assert.equal(report.d1.metadata.identityMatches, true);
  assert.equal(report.workers.maintenanceEnabledEverywhere, false);
  assert.equal(report.workers.strictGlobalFreeze.verified, false);
  assert.equal(report.workers.strictGlobalFreeze.effective, null);
  assert.equal(JSON.stringify(report).includes("synthetic-token-that-must-not-be-reported"), false);
});

test("Cloudflare diagnostic does not infer readiness when read credentials/config are unavailable", async () => {
  let calls = 0;
  const report = await diagnoseCloudflareReadOnly({ env: {}, fetcher: async () => { calls++; } });
  assert.equal(calls, 0);
  assert.equal(report.d1.metadata.identityMatches, false);
  assert.equal(report.workers.preparationGatesVerified, false);
  assert.equal(report.customDomains.complete, false);
  assert.equal(report.workers.strictGlobalFreeze.verified, false);
  assert.equal(report.workers.strictGlobalFreeze.effective, null);
});
