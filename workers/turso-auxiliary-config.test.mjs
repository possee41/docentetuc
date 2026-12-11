import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const configs = [
  "wrangler.1.2-import-production.jsonc",
  "wrangler.juntas-production.jsonc",
  "wrangler.news-production.json",
  "wrangler.1.2-notices-production.jsonc",
  "wrangler.sources-production.jsonc",
  "wrangler.fdci-receiver-production.jsonc",
];
test("los seis candidatos auxiliares cierran D1, cron y automatizaciones", () => {
  for (const name of configs) {
    const config = JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), "utf8"));
    assert.equal(config.d1_databases, undefined, name);
    assert.equal(config.vars.AUTH_DATABASE_BACKEND, "turso", name);
    assert.equal(config.preview_urls, false, name);
    assert.deepEqual(config.routes, [], name);
    assert.deepEqual(config.triggers.crons, [], name);
    for (const [key, value] of Object.entries(config.vars))
      if (key.endsWith("_ENABLED")) assert.equal(value, "false", `${name}:${key}`);
  }
});

test("los dos candidatos sin inventario de versión permanecen en mantenimiento", () => {
  for (const name of ["wrangler.sources-production.jsonc", "wrangler.fdci-receiver-production.jsonc"]) {
    const config = JSON.parse(readFileSync(new URL(`../${name}`, import.meta.url), "utf8"));
    assert.equal(config.vars.DOCENTETUC_MAINTENANCE_MODE, "true", name);
    assert.equal(config.vars.IMPORT_GATE_LEASE_REQUIRED, "true", name);
  }
});
