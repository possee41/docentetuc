import assert from "node:assert/strict";
import test from "node:test";
import juntasProduction from "./juntas-production.mjs";

const base = "https://docentetuc-juntas-1-2.possee41.workers.dev";

test("el freeze global rechaza las rutas Juntas antes de tocar gateways o D1", async () => {
  const env = { DOCENTETUC_MAINTENANCE_MODE: "true" };
  for (const [path, method] of [["/api/internal/import-identity?source=juntas", "GET"], ["/api/internal/public-source-import/juntas", "POST"]]) {
    const response = await juntasProduction.fetch(new Request(`${base}${path}`, { method }), env);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "MAINTENANCE_MODE" });
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
});

test("sin freeze, Juntas conserva su compuerta de producción cerrada", async () => {
  const response = await juntasProduction.fetch(new Request(`${base}/api/internal/public-source-import/juntas`, { method: "POST" }), {});
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "JUNTAS_CLOSED" });
});

test("Juntas de producción rechaza backend o identidad D1 antes de abrir la base", async () => {
  const request = () => new Request(`${base}/api/internal/import-identity?source=juntas`);
  const db = { prepare() { throw new Error("D1_MUST_NOT_BE_OPENED"); } };
  const settings = {
    DB: db, AUTH_DATABASE_BACKEND: "turso", IMPORT_DATABASE_NAME: "docentetuc-private-prod",
    IMPORT_DATABASE_ID: "01a2452c-0001-7f7d-b98b-1f14f978b606",
    IMPORT_GATE_ALLOWED_SOURCE: "juntas", IMPORT_GATE_ENABLED: "false", IMPORT_GATE_LEASE_REQUIRED: "true",
  };
  for (const env of [
    { ...settings, AUTH_DATABASE_BACKEND: "d1" },
    { ...settings, IMPORT_DATABASE_NAME: "docentetuc-db", IMPORT_DATABASE_ID: "baaf5886-0123-4948-96da-aa7106424549" },
  ]) {
    const response = await juntasProduction.fetch(request(), env);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "JUNTAS_CLOSED" });
  }
});
