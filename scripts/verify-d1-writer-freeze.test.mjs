import assert from "node:assert/strict";
import test from "node:test";
import { verifyD1WriterFreeze } from "./verify-d1-writer-freeze.mjs";

const env = { GITHUB_REPOSITORY: "possee41/docentetuc", GITHUB_REF: "refs/heads/candidate/turso-stage7-consolidated-20261202",
  GITHUB_RUN_ID: "9", GITHUB_SHA: "a".repeat(40),
  CANDIDATE_SHA: "a".repeat(40), OPERATION_ID: "freeze-test-1", GH_TOKEN: "gh-test",
  D1_ACCOUNT_ID: "account", CLOUDFLARE_API_TOKEN: "cf-test" };
function fetcher({ paused = true, busy = false, denyCloudflare = false, freeze = true, automationEnabled = false } = {}) {
  return async url => {
    if (url.includes("actions/variables?")) return Response.json({ total_count: automationEnabled ? 1 : 0,
      variables: automationEnabled ? [{ name: "NEWS_DAILY_ENABLED", value: "true" }] : [] });
    if (url.includes("actions/variables/")) return Response.json({ value: String(freeze) });
    if (url.includes("actions/runs")) return Response.json({ total_count: busy ? 2 : 1,
      workflow_runs: busy ? [{ id: 9 }, { id: 10 }] : [{ id: 9 }] });
    if (denyCloudflare) return new Response("", { status: 403 });
    return Response.json({ success: true, result: { id: "version", bindings: [{ name: "DOCENTETUC_MAINTENANCE_MODE",
      type: "plain_text", text: String(paused) }] } });
  };
}

test("el freeze requiere flag Github, ausencia de escritores activos y mantenimiento en cada Worker", async () => {
  const result = await verifyD1WriterFreeze({ env, fetcher: fetcher(), now: () => 1_798_000_000_000 });
  assert.equal(result.freezeVerified, true);
  assert.equal(result.otherActiveRuns, 0);
  assert.equal(result.workers.length, 5);
  await assert.rejects(verifyD1WriterFreeze({ env, fetcher: fetcher({ freeze: false }) }), /GITHUB_FLAG_NOT_SET/);
  await assert.rejects(verifyD1WriterFreeze({ env, fetcher: fetcher({ busy: true }) }), /ACTIONS_RUN_ACTIVE/);
  await assert.rejects(verifyD1WriterFreeze({ env, fetcher: fetcher({ automationEnabled: true }) }), /AUTOMATION_FLAG_ACTIVE/);
  await assert.rejects(verifyD1WriterFreeze({ env, fetcher: fetcher({ paused: false }) }), /WORKER_NOT_MAINTAINED/);
});

test("falla cerrado cuando el token Cloudflare no puede leer metadata de Workers", async () => {
  await assert.rejects(verifyD1WriterFreeze({ env, fetcher: fetcher({ denyCloudflare: true }) }), /CLOUDFLARE_SETTINGS_READ_FAILED/);
});
