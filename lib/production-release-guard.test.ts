import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = new URL("..", import.meta.url);

test("el control previo de release exige endpoints, features, bindings y migraciones conocidas", () => {
  const manifest = JSON.parse(readFileSync(new URL("config/production-release.json", root), "utf8"));
  for (const endpoint of ["app/api/news/route.ts", "app/api/admin/news/route.ts", "app/api/boards/comunicados/route.ts"]) {
    assert.ok(manifest.requiredEndpoints.includes(endpoint), endpoint);
  }
  for (const feature of ["components/news-admin-panel.tsx", "components/padrones-section.tsx", "lib/recent-comunicados.ts"]) {
    assert.ok(manifest.requiredFeatures.includes(feature), feature);
  }
  const config = JSON.parse(readFileSync(new URL("wrangler.cloudflare.jsonc", root), "utf8"));
  assert.equal(config.keep_vars, true);
  assert.equal(config.durable_objects, undefined);
  assert.equal(config.migrations, undefined);
  const output = execFileSync(process.execPath, ["scripts/verify-production-release.mjs", "--json"],
    { cwd: fileURLToPath(root), encoding: "utf8" });
  assert.equal(JSON.parse(output).ok, true);
});
