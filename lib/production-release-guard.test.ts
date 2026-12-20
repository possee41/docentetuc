import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const root = new URL("..", import.meta.url);

test("el manifiesto concilia las migraciones históricas y fija solo adiciones sin colisiones", () => {
  const manifest = JSON.parse(readFileSync(new URL("config/production-release.json", root), "utf8"));
  const baseline = manifest.migrationBaseline;
  assert.equal(baseline.ref, manifest.integrationRef);
  const tree = execFileSync("git", ["ls-tree", "-r", baseline.ref, "--", "migrations"],
    { cwd: fileURLToPath(root), encoding: "utf8" }).trim().split(/\r?\n/).filter(Boolean).map(line => {
    const [object, path] = line.split("\t");
    return { blob: object.split(" ")[2], path };
  }).filter(item => item.path.endsWith(".sql")).sort((a, b) => a.path.localeCompare(b.path));
  assert.equal(tree.length, baseline.count);
  for (const entry of tree) {
    const candidateBlob = execFileSync("git", ["rev-parse", `HEAD:${entry.path}`],
      { cwd: fileURLToPath(root), encoding: "utf8" }).trim();
    assert.equal(candidateBlob, entry.blob, `historical migration changed: ${entry.path}`);
  }
  const digest = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
  const readMigration = (ref: string, name: string) => execFileSync("git", ["show", `${ref}:migrations/${name}`],
    { cwd: fileURLToPath(root) });
  const inventoryDigest = (names: string[], ref = "HEAD") => digest(names.map(name => `${name}:${digest(readMigration(ref, name))}`).join("\n"));
  const baselineNamesFromTree = tree.map(item => item.path.slice("migrations/".length));
  assert.equal(inventoryDigest(baselineNamesFromTree, baseline.ref), baseline.digest);
  const baselineNames = new Set(tree.map(item => item.path));
  const currentNames = readdirSync(new URL("migrations", root)).filter(name => name.endsWith(".sql")).sort();
  const additions = currentNames.filter(name => !baselineNames.has(`migrations/${name}`)).map(name => ({
    path: `migrations/${name}`,
    sha256: createHash("sha256").update(readMigration("HEAD", name)).digest("hex"),
  }));
  assert.deepEqual(additions, manifest.migrationAdditions);
  assert.equal(currentNames.length, manifest.migrationCount);
  assert.equal(inventoryDigest(currentNames, "HEAD"), manifest.migrationDigest);
  assert.equal(new Set(currentNames.map(name => /^(\d+)_/.exec(name)?.[1]).filter(Boolean)).size,
    currentNames.length, "migration sequence prefixes must be unique");
});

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
