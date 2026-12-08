import assert from "node:assert/strict";
import test from "node:test";
import { D1_TRANSITION_WORKERS } from "./d1-transition-manifest.mjs";
import { inventoryCloudflareWorkerDomains, inventoryCloudflareWorkers } from "./inventory-cloudflare-workers.mjs";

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

test("consulta Custom Domains por Worker en todas las zonas y sanitiza la respuesta", async () => {
  const requests = [];
  const report = await inventoryCloudflareWorkerDomains({ account, token: "synthetic-cloudflare-token-long-enough",
    now: () => "2026-12-06T05:08:11.337Z", fetcher: async (input, init) => {
      const url = new URL(input);
      requests.push({ url, method: init.method });
      const service = url.searchParams.get("service");
      const hasDomain = service === D1_TRANSITION_WORKERS[0];
      const result = hasDomain ? [{ hostname: "www.docentetuc.com.ar", service, zone_name: "docentetuc.com.ar",
        enabled: true, previews_enabled: false, zone_id: "must-not-leak", cert_id: "must-not-leak" }] : [];
      return Response.json({ success: true, result, result_info: { page: 1, per_page: 100,
        count: result.length, total_pages: result.length ? 1 : 0 } });
    },
  });

  assert.equal(report.complete, true);
  assert.equal(report.execution.execute, false);
  assert.equal(report.execution.d1Queries, 0);
  assert.equal(report.execution.tursoQueries, 0);
  assert.equal(report.execution.mutationAttempted, false);
  assert.deepEqual(report.workers.map(worker => worker.name), D1_TRANSITION_WORKERS);
  assert.deepEqual(report.workers[0].domains, [{ hostname: "www.docentetuc.com.ar", zoneName: "docentetuc.com.ar",
    enabled: true, previewsEnabled: false }]);
  assert.ok(report.workers.slice(1).every(worker => worker.domains.length === 0));
  assert.equal(requests.length, D1_TRANSITION_WORKERS.length);
  assert.ok(requests.every(({ url, method }) => method === "GET" && url.pathname.endsWith("/workers/domains") &&
    url.searchParams.get("service") && url.searchParams.get("page") === "1"));
  assert.ok(requests.every(({ url }) => url.origin === "https://api.cloudflare.com" &&
    url.pathname === `/client/v4/accounts/${account}/workers/domains`));
  assert.equal(JSON.stringify(report).includes("must-not-leak"), false);
  assert.equal(JSON.stringify(report).includes("synthetic-cloudflare-token-long-enough"), false);
});

test("Custom Domains paginates successfully and fails closed on denied pages", async () => {
  const calls = [];
  const report = await inventoryCloudflareWorkerDomains({ account, token: "synthetic-cloudflare-token-long-enough",
    workers: ["docentetuc"], fetcher: async input => {
      const url = new URL(input);
      const page = Number(url.searchParams.get("page"));
      calls.push(page);
      const hostname = page === 1 ? "app.docentetuc.com.ar" : "www.docentetuc.com.ar";
      return Response.json({ success: true, result: [{ hostname, service: "docentetuc",
        zone_name: page === 1 ? "docentetuc.com.ar" : "example.org", enabled: true, previews_enabled: false,
      }], result_info: { page, count: 2, total_pages: 2 } });
    },
  });
  assert.deepEqual(calls, [1, 2]);
  assert.equal(report.complete, true);
  assert.deepEqual(report.workers[0].domains.map(domain => domain.hostname), ["app.docentetuc.com.ar", "www.docentetuc.com.ar"]);
  assert.deepEqual(report.workers[0].domains.map(domain => domain.zoneName), ["docentetuc.com.ar", "example.org"]);
});

test("Custom Domains paginates when metadata is absent and fails closed on denied or repeated pages", async () => {
  const denied = await inventoryCloudflareWorkerDomains({ account, token: "synthetic-cloudflare-token-long-enough",
    workers: ["docentetuc"], fetcher: async input => new URL(input).searchParams.get("page") === "2"
      ? new Response("forbidden", { status: 403 })
      : Response.json({ success: true, result: [{ hostname: "app.docentetuc.com.ar", service: "docentetuc",
        zone_name: "docentetuc.com.ar", enabled: true, previews_enabled: false }],
      result_info: { page: 1, total_pages: 2 } }) });
  assert.equal(denied.complete, false);
  assert.equal(denied.workers[0].status, 403);
  assert.equal(denied.workers[0].failureCode, "HTTP_STATUS_NOT_OK");
  assert.equal(denied.workers[0].domains, null);

  const withoutMetadata = await inventoryCloudflareWorkerDomains({ account, token: "synthetic-cloudflare-token-long-enough",
    workers: ["docentetuc"], fetcher: async input => {
      const page = Number(new URL(input).searchParams.get("page"));
      return Response.json({ success: true, result: page === 1 ? [{
        hostname: "app.docentetuc.com.ar", service: "docentetuc", zone_name: "docentetuc.com.ar",
        enabled: true, previews_enabled: false,
      }] : [] });
    } });
  assert.equal(withoutMetadata.complete, true);
  assert.equal(withoutMetadata.workers[0].pagesRead, 2);
  assert.deepEqual(withoutMetadata.workers[0].domains.map(domain => domain.hostname), ["app.docentetuc.com.ar"]);

  const repeatedPage = await inventoryCloudflareWorkerDomains({ account, token: "synthetic-cloudflare-token-long-enough",
    workers: ["docentetuc"], fetcher: async () => Response.json({ success: true, result: [{
      hostname: "app.docentetuc.com.ar", service: "docentetuc", zone_name: "docentetuc.com.ar",
      enabled: true, previews_enabled: false,
    }] }) });
  assert.equal(repeatedPage.complete, false);
  assert.equal(repeatedPage.workers[0].failureCode, "DUPLICATE_DOMAIN_ON_PAGE");
  assert.equal(repeatedPage.workers[0].domains, null);
});
