import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { inventoryD1Account } from "./d1-account-inventory.mjs";

const account = "a".repeat(32), token = "synthetic-token-not-for-output";
const db = "baaf5886-0123-4948-96da-aa7106424549", version = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
function fixture({ denied = "", invalidDb = false, split = false, incomplete = false } = {}) {
  const calls = [];
  const fetcher = async (input, init) => {
    const url = new URL(input);
    calls.push({ path: url.pathname, method: init.method });
    if (url.pathname.endsWith(denied) && denied) return new Response("", { status: 403 });
    if (url.pathname.endsWith("/d1/database")) return Response.json({ success: true,
      result: [{ uuid: db, name: "docentetuc-db" }],
      result_info: { page: 1, per_page: 100, total_count: incomplete ? 2 : 1 } });
    if (url.pathname.endsWith("/workers/scripts")) return Response.json({ success: true,
      result: [{ id: "docentetuc" }, { id: "test-canary" }] });
    if (url.pathname.endsWith("/settings")) return Response.json({ success: true,
      result: { bindings: [{ name: "SECRET", type: "secret_text", text: "must-not-leak" }] } });
    if (url.pathname.endsWith("/deployments")) return Response.json({ success: true, result: { deployments: [{
      created_on: "2026-12-08T00:00:00Z", versions: [{ version_id: version, percentage: split ? 50 : 100 }],
    }] } });
    if (url.pathname.endsWith("/subdomain")) return Response.json({ success: true,
      result: { enabled: true, previews_enabled: false } });
    if (url.pathname.endsWith("/schedules")) return Response.json({ success: true, result: { schedules: [] } });
    if (url.pathname.includes("/versions/")) return Response.json({ success: true,
      result: { id: version, bindings: [{ type: "d1", database_id: invalidDb ? "not-a-db" : db },
        { type: "secret_text", name: "SECRET", text: "must-not-leak" }] } });
    throw Error("unexpected");
  };
  return { calls, fetcher };
}

test("inventory reads all workers and D1 bindings but does not declare exclusivity", async () => {
  const { calls, fetcher } = fixture();
  const report = await inventoryD1Account({ account, token, fetcher });
  assert.equal(report.exclusive, false);
  assert.equal(report.workers.length, 2);
  assert.deepEqual(report.workers[0].databaseIds, [db]);
  assert.equal(report.workers[1].knownTransitionWorker, false);
  assert.ok(calls.every(call => call.method === "GET"));
  assert.equal(JSON.stringify(report).includes(token), false);
  assert.equal(JSON.stringify(report).includes("must-not-leak"), false);
});

test("denied, incomplete, unrecognized bindings and split deployments fail closed", async () => {
  for (const [options, reason] of [
    [{ denied: "/settings" }, /D1_ACCOUNT_INVENTORY_HTTP_403/],
    [{ invalidDb: true }, /D1_ACCOUNT_INVENTORY_BINDINGS_INVALID/],
    [{ split: true }, /D1_ACCOUNT_INVENTORY_WORKER_AMBIGUOUS/],
    [{ incomplete: true }, /D1_ACCOUNT_INVENTORY_DATABASES_INVALID|D1_ACCOUNT_INVENTORY_DATABASES_INCOMPLETE/],
  ]) await assert.rejects(inventoryD1Account({ account, token, fetcher: fixture(options).fetcher }), reason);
});

test("CLI refuses execution mode before reading configuration or contacting Cloudflare", () => {
  const result = spawnSync(process.execPath, ["scripts/d1-account-inventory.mjs"], {
    env: { ...process.env, D1_TURSO_EXECUTE: "true", CLOUDFLARE_API_TOKEN: token }, encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /D1_ACCOUNT_INVENTORY_READ_ONLY_REQUIRED/);
  assert.equal(result.stdout.includes(token), false);
  assert.equal(result.stderr.includes(token), false);
});
