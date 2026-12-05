// Pre-deployment guard for the consolidated production release.
// It fails before any deploy when an endpoint or feature disappears, a migration
// changes, the Worker bindings/DO policy drifts, or a deployment commit is not a
// descendant of the integration branch.
//
// Usage:
//   node scripts/verify-production-release.mjs [--deploy-sha <sha>] [--integration-ref <ref>] [--json]
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const manifest = JSON.parse(readFileSync(resolve(root, "config/production-release.json"), "utf8"));
const deploySha = option("--deploy-sha", process.env.DEPLOY_SHA || "");
const authorizedSha = option("--authorized-sha", process.env.AUTHORIZED_SHA || "");
const authMetadataPath = option("--auth-version-metadata", "");
const authMetadataStdin = args.includes("--auth-version-metadata-stdin");
const integrationRef = option("--integration-ref", process.env.INTEGRATION_REF || manifest.integrationRef);
const shouldFetch = args.includes("--fetch");
const shouldTest = !args.includes("--skip-tests");
const failures = [];
const digest = (buffer) => createHash("sha256").update(buffer).digest("hex");
const git = (...command) => execFileSync("git", command, { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

const head = git("rev-parse", "HEAD");
if (authorizedSha && authorizedSha !== head) failures.push("HEAD_SHA_MISMATCH");
if (deploySha && deploySha !== head) failures.push("DEPLOY_SHA_MISMATCH");
if (git("status", "--porcelain", "--untracked-files=no")) failures.push("WORKTREE_DIRTY");
if (authMetadataPath && authMetadataStdin) failures.push("AUTH_VERSION_METADATA_INPUT_CONFLICT");
if (deploySha && !authMetadataPath && !authMetadataStdin) failures.push("AUTH_VERSION_METADATA_REQUIRED");
if (shouldFetch) {
  try { git("fetch", "origin", integrationRef.replace(/^origin\//, "")); }
  catch { failures.push("INTEGRATION_FETCH_FAILED"); }
}
try { git("rev-parse", "--verify", integrationRef); }
catch { failures.push("INTEGRATION_REF_MISSING"); }

for (const file of [...manifest.requiredEndpoints, ...manifest.requiredFeatures, manifest.webConfig])
  if (!existsSync(resolve(root, file))) failures.push(`MISSING_FILE:${file}`);

const config = JSON.parse(readFileSync(resolve(root, manifest.webConfig), "utf8"));
if (config.name !== "docentetuc") failures.push("WEB_NAME_CHANGED");
if (config.keep_vars !== true) failures.push("WEB_KEEP_VARS_MISSING");
if (config.vars?.BETTER_AUTH_URL !== manifest.expectedAuthUrl) failures.push("WEB_AUTH_URL_MISSING_OR_CHANGED");
if (!/^[^\s]+\.apps\.googleusercontent\.com$/.test(config.vars?.GOOGLE_CLIENT_ID || ""))
  failures.push("WEB_GOOGLE_CLIENT_ID_MISSING_OR_INVALID");
const database = config.d1_databases?.[0];
if (database?.database_name !== manifest.expectedDatabaseName || database?.database_id !== manifest.expectedDatabaseId)
  failures.push("WEB_DATABASE_BINDING_CHANGED");
if (config.durable_objects) failures.push("DURABLE_OBJECT_BINDING_PRESENT");
if (config.migrations) failures.push("DURABLE_OBJECT_MIGRATION_PRESENT");
if (JSON.stringify(config.triggers?.crons) !== JSON.stringify(manifest.expectedCrons)) failures.push("WEB_CRONS_CHANGED");

const migrationFiles = readdirSync(resolve(root, "migrations")).filter((name) => name.endsWith(".sql")).sort();
const inventoryDigest = (names, readMigration = name => readFileSync(resolve(root, "migrations", name))) =>
  digest(names.map(name => `${name}:${digest(readMigration(name))}`).join("\n"));
const migrationDigest = inventoryDigest(migrationFiles);
if (migrationFiles.length !== manifest.migrationCount || migrationDigest !== manifest.migrationDigest)
  failures.push("UNAUTHORIZED_MIGRATION_CHANGE");

// Reconcile the release baseline separately from the candidate's additive
// migrations. This lets the guard accept an explicitly reviewed extension
// while continuing to detect edits/deletions of every migration in the base.
const migrationBaseline = manifest.migrationBaseline;
if (!migrationBaseline || migrationBaseline.ref !== integrationRef || !Number.isSafeInteger(migrationBaseline.count) ||
    !/^[a-f0-9]{64}$/.test(migrationBaseline.digest || "") || !Array.isArray(manifest.migrationAdditions)) {
  failures.push("MIGRATION_RECONCILIATION_MANIFEST_INVALID");
} else {
  try {
    const baselinePaths = git("ls-tree", "-r", "--name-only", integrationRef, "--", "migrations")
      .split("\n").filter(path => /^migrations\/.+\.sql$/.test(path)).sort();
    const baselineNames = baselinePaths.map(path => path.slice("migrations/".length));
    const readBaselineMigration = name => execFileSync("git", ["show", `${integrationRef}:migrations/${name}`],
      { cwd: root, maxBuffer: 32 * 1024 * 1024 });
    if (baselineNames.length !== migrationBaseline.count || baselineNames.some(name => !migrationFiles.includes(name)) ||
        inventoryDigest(baselineNames, readBaselineMigration) !== migrationBaseline.digest) failures.push("MIGRATION_BASELINE_CHANGED");

    for (const name of baselineNames) {
      const baselineBlob = git("rev-parse", `${integrationRef}:migrations/${name}`);
      const candidateBlob = git("hash-object", "--", `migrations/${name}`);
      if (candidateBlob !== baselineBlob) failures.push(`MIGRATION_BASELINE_FILE_CHANGED:${name}`);
    }

    const baselineSet = new Set(baselineNames);
    const additions = migrationFiles.filter(name => !baselineSet.has(name)).map(name => ({
      path: `migrations/${name}`, sha256: digest(readFileSync(resolve(root, "migrations", name))),
    }));
    const expectedAdditions = manifest.migrationAdditions.slice().sort((a, b) => String(a.path).localeCompare(String(b.path)));
    if (JSON.stringify(additions) !== JSON.stringify(expectedAdditions)) failures.push("MIGRATION_ADDITIONS_UNRECONCILED");

    const prefixes = new Set();
    for (const name of migrationFiles) {
      const prefix = /^(\d+)_/.exec(name)?.[1];
      if (prefix && prefixes.has(prefix)) failures.push("MIGRATION_SEQUENCE_COLLISION");
      if (prefix) prefixes.add(prefix);
    }
  } catch { failures.push("MIGRATION_BASELINE_UNAVAILABLE"); }
}

const artifact = { files: 0, bytes: 0, paths: {} };
for (const entry of manifest.requiredArtifact) {
  const absolute = resolve(root, entry);
  if (!existsSync(absolute)) { failures.push(`MISSING_ARTIFACT:${entry}`); continue; }
  const stats = statSync(absolute);
  if (stats.isFile()) {
    artifact.files += 1; artifact.bytes += stats.size; artifact.paths[entry] = stats.size;
  } else {
    const nested = readdirSync(absolute, { recursive: true, withFileTypes: true }).filter((item) => item.isFile());
    const bytes = nested.reduce((total, item) => total + statSync(join(item.parentPath || absolute, item.name)).size, 0);
    artifact.files += nested.length; artifact.bytes += bytes; artifact.paths[entry] = { files: nested.length, bytes };
  }
}
if (artifact.files === 0) failures.push("EMPTY_ARTIFACT");

if (authMetadataPath || authMetadataStdin) {
  try {
    const raw = authMetadataStdin ? readFileSync(0, "utf8") : readFileSync(resolve(root, authMetadataPath), "utf8");
    const version = JSON.parse(raw);
    const names = new Set(Array.isArray(version?.resources?.bindings)
      ? version.resources.bindings.flatMap((binding) => typeof binding?.name === "string" ? [binding.name] : [])
      : []);
    const required = ["DB", "BETTER_AUTH_SECRET", "BETTER_AUTH_URL", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"];
    const missing = required.filter((name) => !names.has(name));
    if (missing.length) failures.push(`AUTH_VERSION_INCOMPLETE:${missing.join(",")}`);
    if (deploySha) {
      const annotations = version?.annotations || {};
      if (annotations["workers/commit_sha"] !== deploySha && annotations["workers/tag"] !== deploySha)
        failures.push("VERSION_COMMIT_TRACE_MISMATCH");
    }
  } catch {
    failures.push("AUTH_VERSION_METADATA_INVALID");
  }
}

if (shouldTest) {
  try {
    execFileSync(process.execPath, ["--experimental-strip-types", "--test", ...manifest.functionalTests],
      { cwd: root, stdio: "pipe" });
  } catch { failures.push("FUNCTIONAL_TESTS_FAILED"); }
}

// Any workflow that can deploy must opt into an explicit concurrency group.
const workflowDir = resolve(root, ".github/workflows");
for (const name of readdirSync(workflowDir).filter((entry) => /\.ya?ml$/.test(entry))) {
  const text = readFileSync(resolve(workflowDir, name), "utf8");
  if (/wrangler\s+deploy|wrangler\.js["']?\s+deploy/.test(text) && !/^concurrency:/m.test(text))
    failures.push(`DEPLOY_WITHOUT_CONCURRENCY:${name}`);
}

if (deploySha) {
  if (!/^[a-f0-9]{40}$/i.test(deploySha)) failures.push("DEPLOY_SHA_INVALID");
  else {
    try {
      execFileSync("git", ["merge-base", "--is-ancestor", integrationRef, deploySha], { cwd: root, stdio: "ignore" });
    } catch { failures.push(`DEPLOY_SHA_NOT_DESCENDANT:${integrationRef}`); }
  }
}

const result = { ok: failures.length === 0, head, authorizedSha: authorizedSha || null, integrationRef, deploySha: deploySha || null,
  requiredFiles: manifest.requiredEndpoints.length + manifest.requiredFeatures.length,
  migrations: migrationFiles.length, artifact, functionalTests: shouldTest ? manifest.functionalTests : [], failures };
if (args.includes("--json")) console.log(JSON.stringify(result, null, 2));
else if (result.ok) console.log(`PRODUCTION_RELEASE_OK ${manifest.requiredEndpoints.length + manifest.requiredFeatures.length} files, ${migrationFiles.length} migrations`);
else console.error(JSON.stringify(result, null, 2));
if (!result.ok) process.exitCode = 1;
