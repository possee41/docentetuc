import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { auditD1Independence, classifyD1Route } from "./d1-independence-audit.mjs";
import { getPublicApp } from "../lib/public-app.ts";
import { runScheduledTask } from "./scheduled-task.mjs";

const report = auditD1Independence();
const baseline = JSON.parse(readFileSync(new URL("../config/d1-independence-baseline.json", import.meta.url), "utf8"));
const candidateConfig = JSON.parse(readFileSync(new URL("../wrangler.turso-independent.candidate.jsonc", import.meta.url), "utf8"));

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
  assert.equal(report.hostingDatabaseBinding, "DB", "production remains in D1 transition mode");
  assert.deepEqual(report.independentRuntimeConfig.databaseBindings, []);
  assert.equal(report.independentRuntimeConfig.authBackend, "turso");
  assert.equal(report.independentRuntimeConfig.publicBackend, "turso");
  assert.equal(report.routeClassifications.length, baseline.routeCount);
  assert.deepEqual(report.unclassifiedD1Routes, []);
  assert.equal(report.scheduledBudgetGuard, true);
  assert.deepEqual(report.independentBlockers, []);
  assert.equal(report.workerBindings.find((item) => item.config === "wrangler.cloudflare.jsonc")?.databaseBindings[0]?.database_name,
    baseline.productionDatabaseName);
  for (const config of ["wrangler.news-production.json", "wrangler.1.2-import-production.jsonc",
    "wrangler.1.2-notices-production.jsonc", "wrangler.juntas-production.jsonc"])
    assert.equal(report.workerBindings.some((item) => item.config === config), false,
      `${config} must not bind D1 or schedule cron`);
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

test("strict mode accepts only the classified Turso runtime and keeps D1 transition refs visible", () => {
  assert.equal(report.hostingDatabaseBinding, "DB");
  assert.ok(report.d1DependentRoutes.length > 0);
  assert.deepEqual(report.transitionAndHistoricalD1Bindings.find(item => item.config === "wrangler.cloudflare.jsonc")?.databaseBindings,
    [{ binding: "DB", database_name: baseline.productionDatabaseName }]);
  assert.deepEqual(report.independentBlockers, []);
});

test("candidate runtime has no D1, route, Cron or implicit worker.dev exposure", () => {
  assert.equal(candidateConfig.name, "docentetuc-turso-independent-candidate");
  assert.equal(candidateConfig.workers_dev, false);
  assert.equal(candidateConfig.d1_databases, undefined);
  assert.deepEqual(candidateConfig.triggers?.crons, []);
  assert.equal(candidateConfig.routes, undefined);
  assert.equal(candidateConfig.vars.AUTH_DATABASE_BACKEND, "turso");
  assert.equal(candidateConfig.vars.PUBLIC_APP_BACKEND, "turso");
  assert.equal(candidateConfig.vars.PUBLIC_NEWS_BACKEND, "turso");
  assert.equal(candidateConfig.vars.LEGACY_SYNC_PAUSED, "true");
  assert.ok(candidateConfig.secrets.required.includes("TURSO_PRIVATE_AUTH_TOKEN"));
});

test("un selector no oculta un acceso directo y las rutas sin clase bloquean", () => {
  assert.equal(classifyD1Route("getD1().prepare('SELECT 1')", ["lib/private-database-factory.ts"]), "operational-d1-required");
  assert.equal(classifyD1Route("getPrivateD1().prepare('SELECT 1')", ["lib/private-database-factory.ts"], ["lib/unreviewed-direct-d1.ts"]), "operational-d1-required");
  assert.equal(classifyD1Route("getPrivateD1().prepare('SELECT 1')", []), "conditional-backend-adapter");
  assert.equal(classifyD1Route("callDatabaseHelper()", []), "unclassified-d1-path");
  // Solo una clausura auditada sin módulos D1 puede declarar independencia;
  // un acceso directo o un módulo no revisado siguen bloqueando.
  assert.equal(classifyD1Route("return Response.json({ ok: true })", [], [], []), "database-independent");
  assert.equal(classifyD1Route("getD1().prepare('SELECT 1')", [], [], []), "operational-d1-required");
  assert.equal(classifyD1Route("callDatabaseHelper()", [], ["lib/unreviewed-direct-d1.ts"], []), "operational-d1-required");
  assert.equal(classifyD1Route("callDatabaseHelper()", [], [], ["lib/helper.ts"]), "unclassified-d1-path");
});

test("la auditoría clasifica /api/weather sin D1 por su clausura real y no por lista blanca", () => {
  const weather = report.routes.find((item) => item.route === "/api/weather");
  assert.ok(weather, "/api/weather must be in the route inventory");
  assert.deepEqual(weather.databaseDependentModules, []);
  assert.deepEqual(report.databaseIndependentRoutes, ["/api/weather"]);
  assert.deepEqual(report.unclassifiedD1Routes, []);
  assert.deepEqual(report.operationalD1Routes, []);
  assert.equal(report.d1DependentRoutes.includes("/api/weather"), false);
  assert.equal(report.routeClassifications.find((item) => item.route === "/api/weather")?.classification, "database-independent");
});
