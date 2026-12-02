import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  assert.equal(config.vars.BETTER_AUTH_URL, manifest.expectedAuthUrl);
  assert.ok(/^[^\s]+\.apps\.googleusercontent\.com$/.test(config.vars.GOOGLE_CLIENT_ID));
  assert.deepEqual(config.secrets.required, ["BETTER_AUTH_SECRET", "GOOGLE_CLIENT_SECRET"]);
  assert.equal(config.durable_objects, undefined);
  assert.equal(config.migrations, undefined);
  const output = execFileSync(process.execPath, ["scripts/verify-production-release.mjs", "--json"],
    { cwd: fileURLToPath(root), encoding: "utf8" });
  assert.equal(JSON.parse(output).ok, true);
});

test("el preflight de promoción exige SHA exacto y metadatos OAuth de la versión", () => {
  const result = spawnSync(process.execPath, ["scripts/verify-production-release.mjs", "--json", "--skip-tests",
    "--deploy-sha", "0000000000000000000000000000000000000000"],
  { cwd: fileURLToPath(root), encoding: "utf8" });
  assert.equal(result.status, 1);
  const failures = JSON.parse(result.stdout).failures as string[];
  assert.ok(failures.includes("DEPLOY_SHA_MISMATCH"));
  assert.ok(failures.includes("AUTH_VERSION_METADATA_REQUIRED"));
});

test("acepta promoción solo cuando bindings, tag y SHA coinciden exactamente", () => {
  const dir = mkdtempSync(join(tmpdir(), "docentetuc-release-"));
  const metadataPath = join(dir, "version.json");
  try {
    const head = execFileSync("git", ["rev-parse", "HEAD"], { cwd: fileURLToPath(root), encoding: "utf8" }).trim();
    writeFileSync(metadataPath, JSON.stringify({
      annotations: { "workers/tag": head },
      resources: { bindings: ["DB", "BETTER_AUTH_SECRET", "BETTER_AUTH_URL", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"].map((name) => ({ name })) },
    }));
    const output = execFileSync(process.execPath, ["scripts/verify-production-release.mjs", "--json", "--skip-tests",
      "--authorized-sha", head,
      "--deploy-sha", head,
      "--auth-version-metadata", metadataPath],
    { cwd: fileURLToPath(root), encoding: "utf8" });
    assert.equal(JSON.parse(output).ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
