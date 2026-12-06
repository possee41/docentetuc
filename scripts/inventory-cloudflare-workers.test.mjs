import assert from "node:assert/strict";
import test from "node:test";
import { D1_TRANSITION_WORKERS } from "./d1-transition-manifest.mjs";
import { inventoryCloudflareWorkers } from "./inventory-cloudflare-workers.mjs";

const account = "a".repeat(32);

test("el manifiesto inventaría los siete Workers con GET y sanitiza valores de bindings", async () => {
  const requests = [];
  const report = await inventoryCloudflareWorkers({ account, token: "synthetic-cloudflare-token-long-enough", now: () => "2026-12-05T00:00:00.000Z",
    fetcher: async (input, init) => {
      const url = new URL(input);
      requests.push({ url, method: init.method });
      if (url.pathname === "/client/v4/zones") return Response.json({ success: true, result: [{ id: "zone-id", name: "docentetuc.com.ar" }] });
      if (url.pathname.endsWith("/workers/routes")) return Response.json({ success: true, result: [
        { script: "docentetuc", pattern: "docentetuc.com.ar/*" },
      ] });
      if (url.pathname.endsWith("/settings")) return Response.json({ success: true, result: {
        bindings: [{ name: "DOCENTETUC_MAINTENANCE_MODE", type: "plain_text", text: "false" },
          { name: "TURSO_PRIVATE_AUTH_TOKEN", type: "secret_text", text: "must-not-leak" }],
        compatibility_date: "2026-12-05", compatibility_flags: [], usage_model: "standard", limits: { cpu_ms: 50 },
      } });
      if (url.pathname.endsWith("/schedules")) return Response.json({ success: true, result: { schedules: [{ cron: "*/5 * * * *" }] } });
      if (url.pathname.endsWith("/deployments")) return Response.json({ success: true, result: { deployments: [{
        created_on: "2026-12-05T00:00:00.000Z", versions: [{ number: 12, percentage: 100 }],
      }] } });
      if (url.pathname.endsWith("/subdomain")) return Response.json({ success: true, result: { enabled: false, previews_enabled: false } });
      throw new Error(`unexpected endpoint ${url.pathname}`);
    },
  });

  assert.deepEqual(report.workers.map(worker => worker.name), D1_TRANSITION_WORKERS);
  assert.equal(report.execution.execute, false);
  assert.equal(report.execution.d1Queries, 0);
  assert.equal(report.execution.tursoQueries, 0);
  assert.equal(report.execution.mutationAttempted, false);
  assert.ok(report.workers.every(worker => worker.configuration && worker.routes && worker.cron && worker.deployment));
  assert.ok(report.workers.every(worker => worker.apiStatus.settings === 200 && worker.apiStatus.routes === 200 &&
    worker.apiStatus.schedules === 200 && worker.apiStatus.deployments === 200 && worker.apiStatus.subdomain === 200));
  assert.deepEqual(report.workers[0].routes, [{ zone: "docentetuc.com.ar", pattern: "docentetuc.com.ar/*" }]);
  assert.deepEqual(report.workers[1].routes, []);
  assert.equal(requests.length, 2 + D1_TRANSITION_WORKERS.length * 4);
  assert.ok(requests.every(request => request.method === "GET"));
  assert.equal(JSON.stringify(report).includes("must-not-leak"), false);
});

test("un endpoint incompleto deja inventario NO acreditado", async () => {
  const report = await inventoryCloudflareWorkers({ account, token: "synthetic-cloudflare-token-long-enough", fetcher: async input => {
    const url = new URL(input);
    if (url.pathname === "/client/v4/zones") return Response.json({ success: true, result: [{ id: "zone-id", name: "docentetuc.com.ar" }] });
    if (url.pathname.endsWith("/workers/routes")) return Response.json({ success: true, result: [] });
    if (url.pathname.endsWith("/settings")) return new Response("forbidden", { status: 403 });
    if (url.pathname.endsWith("/schedules")) return Response.json({ success: true, result: { schedules: [] } });
    if (url.pathname.endsWith("/deployments")) return Response.json({ success: true, result: { deployments: [] } });
    if (url.pathname.endsWith("/subdomain")) return Response.json({ success: true, result: { enabled: false } });
    throw new Error("unexpected endpoint");
  } });
  assert.equal(report.workers.length, 7);
  assert.equal(report.workers.some(worker => worker.configuration === null), true);
  assert.equal(report.workers.find(worker => worker.apiStatus.settings === 403).configuration, null);
});
