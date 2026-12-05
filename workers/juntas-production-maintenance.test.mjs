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
