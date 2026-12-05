import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { auditD1Independence } from "./d1-independence-audit.mjs";
import { getPublicApp } from "../lib/public-app.ts";
import { runScheduledTask } from "./scheduled-task.mjs";

const report = auditD1Independence();
const baseline = JSON.parse(readFileSync(new URL("../config/d1-independence-baseline.json", import.meta.url), "utf8"));

function fingerprint(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

test("route, binding, cron, workflow, importer and permission inventory stays reviewed", () => {
  const inventory = {
    routes: report.routes,
    workerBindings: report.workerBindings,
    resourceWorkflows: report.resourceWorkflows,
    databaseScripts: report.databaseScripts,
    importerComponents: report.importerComponents,
    databaseWorkers: report.databaseWorkers,
    hostingDatabaseBinding: report.hostingDatabaseBinding,
  };
  assert.equal(report.routes.length, baseline.routeCount, "API route inventory changed; review D1-independence classification");
  assert.equal(report.d1DependentRoutes.length, baseline.d1RouteCount, "D1-dependent route set changed; review before updating baseline");
  assert.equal(fingerprint(inventory), baseline.inventorySha256, "D1 access, Cron, importer, binding, workflow or permission footprint changed");
  assert.equal(report.independentBlockers.includes("hosting.d1=DB"), true);
  assert.equal(report.workerBindings.find((item) => item.config === "wrangler.cloudflare.jsonc")?.databaseBindings[0]?.database_name,
    baseline.productionDatabaseName);
  assert.deepEqual(report.workerBindings.find((item) => item.config === "wrangler.cloudflare.jsonc")?.crons, baseline.productionCrons);
});

test("public catalogue reports dependency loss without exposing or fabricating data", async (t) => {
  const errors = [];
  const originalError = console.error;
  console.error = (...values) => errors.push(values.join(" "));
  t.after(() => { console.error = originalError; });
  const response = await getPublicApp(new Request("https://local.invalid/api/public-app"), () => {
    throw new Error("D1_BINDING_MISSING");
  }, { PUBLIC_APP_CACHE_ENABLED: "false" });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "No se pudo cargar la información pública." });
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.match(errors.join(" "), /D1_BINDING_MISSING/);
});

test("disabled scheduled dispatch performs no internal request and cannot reach D1", async () => {
  let requests = 0;
  const result = await runScheduledTask("*/5 * * * *", "synthetic-cron-secret", async () => {
    requests++;
    throw new Error("INDEPENDENT_MODE_MUST_NOT_DISPATCH");
  }, true, "disabled");
  assert.equal(result, "push-disabled");
  assert.equal(requests, 0);
});

test("strict independent mode fails closed while D1 is bound", () => {
  assert.equal(report.hostingDatabaseBinding, "DB");
  assert.ok(report.d1DependentRoutes.length > 0);
  assert.ok(report.independentBlockers.some((blocker) => blocker.includes("wrangler.cloudflare.jsonc:D1_BINDING")));
});
