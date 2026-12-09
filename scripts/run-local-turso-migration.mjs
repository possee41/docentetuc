import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { createHash, randomUUID } from "node:crypto";
import { execFile as execFileCallback } from "node:child_process";
import { promisify } from "node:util";
import { pathToFileURL } from "node:url";
import { resolve, sep } from "node:path";
import { createClient } from "@libsql/client";
import { openD1SqlExport } from "./d1-export-migration.mjs";
import { runD1TursoMigration } from "./d1-turso-migration-runner.mjs";
import { initializePrivateMigrationLedger, migrationReservation } from "./run-d1-turso-migration.mjs";
import { verifyD1WriterFreeze } from "./verify-d1-writer-freeze.mjs";
import { tursoUsageAllowsPreflight } from "./turso-plan.mjs";
import { D1_TABLE_GROUPS } from "./audit-d1-sql-export.mjs";
import { migrationStage, safeMigrationErrorReport } from "./migration-safe-error.mjs";

const execFile = promisify(execFileCallback);
const fail = code => { throw new Error(code); };
const required = (env, name) => env[name] || fail(`LOCAL_MIGRATION_${name}_REQUIRED`);
const positiveInteger = value => /^\d+$/.test(value || "") && Number.isSafeInteger(Number(value)) && Number(value) > 0;

// Never reopen by path after checking it: hash and parse the same file descriptor.
export async function openVerifiedLocalExport(path, expectedSha256, maxBytes) {
  if (!/^[a-f0-9]{64}$/.test(expectedSha256 || "") || !positiveInteger(String(maxBytes))) fail("LOCAL_EXPORT_CONFIG_INVALID");
  const [actual, cwd] = await Promise.all([realpath(path), realpath(process.cwd())]);
  if (actual === cwd || actual.startsWith(`${cwd}${sep}`)) fail("LOCAL_EXPORT_INSIDE_CHECKOUT");
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > maxBytes || stat.size < 1 ||
        (stat.mode & 0o077) !== 0 || (typeof process.getuid === "function" && stat.uid !== process.getuid()))
      fail("LOCAL_EXPORT_PERMISSIONS_OR_SIZE_INVALID");
    const bytes = await handle.readFile();
    if (bytes.length !== stat.size || createHash("sha256").update(bytes).digest("hex") !== expectedSha256)
      fail("LOCAL_EXPORT_SHA256_MISMATCH");
    return openD1SqlExport(bytes.toString("utf8"));
  } finally { await handle.close(); }
}

export function assertLocalTursoBudget(report, reservation) {
  if (report?.organization !== "possee41" || !tursoUsageAllowsPreflight(report) ||
      !Number.isFinite(report.maxPercent) || report.maxPercent > 75 ||
      new Set(report.metrics.map(metric => metric.name)).size !== 4)
    fail("LOCAL_TURSO_BUDGET_DENIED");
  for (const [name, minimum] of Object.entries(reservation)) {
    const metric = report.metrics.find(item => item.name === name);
    if (!metric || !Number.isSafeInteger(metric.reserved) || metric.reserved < minimum ||
        !Number.isSafeInteger(metric.used) || metric.used < 0 ||
        !Number.isSafeInteger(metric.limit) || metric.limit <= 0 ||
        metric.projectedUsed !== metric.used + metric.reserved ||
        metric.projectedUsed / metric.limit * 100 >= report.maxPercent)
      fail("LOCAL_TURSO_RESERVATION_DENIED");
  }
}

async function checkBudget(env, reservation) {
  const vars = { rows_read: "TURSO_USAGE_RESERVED_ROWS_READ", rows_written: "TURSO_USAGE_RESERVED_ROWS_WRITTEN",
    storage_bytes: "TURSO_USAGE_RESERVED_STORAGE_BYTES", bytes_synced: "TURSO_USAGE_RESERVED_BYTES_SYNCED" };
  const extra = {};
  for (const [metric, name] of Object.entries(vars)) {
    const prior = required(env, `LOCAL_PRIOR_${name}`);
    if (!/^\d+$/.test(prior) || !Number.isSafeInteger(Number(prior))) fail("LOCAL_TURSO_PRIOR_RESERVATION_INVALID");
    const total = reservation[metric] + Number(prior);
    if (!Number.isSafeInteger(total)) fail("LOCAL_TURSO_PRIOR_RESERVATION_INVALID");
    extra[name] = String(total);
  }
  const { stdout } = await execFile(process.execPath, [resolve("scripts/check-turso-free-usage.mjs")],
    { env: { ...env, ...extra, TURSO_USAGE_MAX_PERCENT: "75", TURSO_ORGANIZATION_SLUG: "possee41",
      TURSO_USAGE_REPORT_FILE: "", TURSO_DATABASE_STATS: "false" }, maxBuffer: 1024 * 1024, timeout: 60_000 });
  assertLocalTursoBudget(JSON.parse(stdout), reservation);
}

async function verifyRepository(env) {
  const expected = required(env, "CANDIDATE_SHA");
  if (!/^[a-f0-9]{40}$/.test(expected)) fail("LOCAL_MIGRATION_SHA_INVALID");
  const run = async args => (await execFile("git", args, { timeout: 30_000 })).stdout.trim();
  if (await run(["rev-parse", "HEAD"]) !== expected || await run(["status", "--porcelain"]) ||
      await run(["branch", "--show-current"]) !== "candidate/turso-stage7-consolidated-20261202")
    fail("LOCAL_MIGRATION_WORKTREE_INVALID");
  const remote = await run(["ls-remote", "https://github.com/possee41/docentetuc.git",
    "refs/heads/candidate/turso-stage7-consolidated-20261202"]);
  if (remote.split(/\s+/)[0] !== expected) fail("LOCAL_MIGRATION_REMOTE_SHA_MISMATCH");
}

export async function runLocalTursoMigration(env = process.env, dependencies = {}) {
  if (env.LOCAL_MIGRATION_APPROVED !== "true" || env.LOCAL_EXPORT_UNDER_FREEZE_CONFIRMED !== "true")
    fail("LOCAL_MIGRATION_APPROVAL_AND_FROZEN_EXPORT_REQUIRED");
  const file = required(env, "LOCAL_EXPORT_PATH"), sha = required(env, "LOCAL_EXPORT_SHA256");
  const operationId = required(env, "OPERATION_ID");
  if (!/^[A-Za-z0-9:_-]{6,100}$/.test(operationId) || !operationId.endsWith(sha.slice(0, 16)))
    fail("LOCAL_MIGRATION_OPERATION_ID_INVALID");
  const maxRows = required(env, "D1_TURSO_MAX_ROWS"), maxBytes = required(env, "D1_TURSO_MAX_BYTES");
  if (!positiveInteger(maxRows) || !positiveInteger(maxBytes)) fail("LOCAL_MIGRATION_LIMITS_INVALID");
  const publicUrl = required(env, "TURSO_PUBLIC_DATABASE_URL"), privateUrl = required(env, "TURSO_PRIVATE_DATABASE_URL");
  const publicHost = new URL(publicUrl), privateHost = new URL(privateUrl);
  if (publicHost.protocol !== "libsql:" || privateHost.protocol !== "libsql:" ||
      publicHost.hostname === privateHost.hostname) fail("LOCAL_MIGRATION_TARGETS_INVALID");
  const publicToken = required(env, "TURSO_PUBLIC_AUTH_TOKEN"), privateToken = required(env, "TURSO_PRIVATE_AUTH_TOKEN");
  if (publicToken === privateToken) fail("LOCAL_MIGRATION_TARGET_CREDENTIALS_NOT_SEPARATE");
  const source = await migrationStage("source_open", () => openVerifiedLocalExport(file, sha, Number(maxBytes)));
  let publicClient, privateClient;
  try {
    await migrationStage("repository", () => (dependencies.verifyRepository || verifyRepository)(env));
    const reservation = migrationReservation({ maxRows: Number(maxRows), maxBytes: Number(maxBytes) });
    const freezeEnv = { ...env, GITHUB_REPOSITORY: "possee41/docentetuc",
      GITHUB_REF: "refs/heads/candidate/turso-stage7-consolidated-20261202",
      GITHUB_SHA: env.CANDIDATE_SHA, GITHUB_RUN_ID: "0" };
    const freeze = () => (dependencies.verifyFreeze || verifyD1WriterFreeze)({ env: freezeEnv });
    const budget = () => (dependencies.checkBudget || checkBudget)(env, reservation);
    await migrationStage("turso_budget", budget);
    await migrationStage("writer_freeze", freeze);
    const client = dependencies.createClient || createClient;
    publicClient = client({ url: publicUrl, authToken: publicToken });
    privateClient = client({ url: privateUrl, authToken: privateToken });
    await migrationStage("public_connection", () => publicClient.execute("SELECT 1"));
    await migrationStage("private_connection", () => privateClient.execute("SELECT 1"));
    const publicNames = new Set((await migrationStage("public_schema", () => publicClient.execute("SELECT name FROM sqlite_master WHERE type='table'"))).rows.map(row => String(row.name)));
    const privateOnly = new Set([...D1_TABLE_GROUPS.identity, ...D1_TABLE_GROUPS.personal,
      ...D1_TABLE_GROUPS.community, ...D1_TABLE_GROUPS.editorial_private.filter(name => name !== "news_sync_status"),
      ...D1_TABLE_GROUPS.operational.filter(name => !["sync_state", "turso_catalog_transfer_state", "juntas_import_checkpoint"].includes(name)),
      "d1_migration_runs", "d1_migration_receipts"]);
    if ([...privateOnly].some(name => publicNames.has(name))) fail("LOCAL_MIGRATION_PUBLIC_PRIVATE_SCHEMA_COLLISION");
    const schema = await migrationStage("public_schema", () => publicClient.execute("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('news_items','news_sources')"));
    if (schema.rows.length !== 2) fail("LOCAL_MIGRATION_PUBLIC_SCHEMA_NOT_INITIALIZED");
    await migrationStage("private_initialization", () => initializePrivateMigrationLedger(privateClient));
    let lastCheck = Date.now();
    const guard = async () => {
      if (Date.now() - lastCheck >= 5 * 60_000) {
        await migrationStage("turso_budget", budget);
        await migrationStage("writer_freeze", freeze);
        lastCheck = Date.now();
      }
    };
    const result = await migrationStage("migration", () => runD1TursoMigration({ source, targets: { public: publicClient, private: privateClient },
      ledger: privateClient, operationId, owner: `local-${randomUUID()}`, authorized: true,
      maxCumulativeRows: Number(maxRows), maxCumulativeBytes: Number(maxBytes),
      authorizeBatch: guard, beforeReconcile: async () => {
        await migrationStage("turso_budget", budget);
        await migrationStage("writer_freeze", freeze);
      } }));
    return { status: result.status, rows: result.rows, bytes: result.bytes, pages: result.pages,
      sourceSha256: result.sourceSha256, credentialValuesIncluded: false };
  } finally { source.close(); publicClient?.close(); privateClient?.close(); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { console.log(JSON.stringify(await runLocalTursoMigration())); }
  catch (error) {
    console.error(JSON.stringify(safeMigrationErrorReport(error)));
    process.exitCode = 1;
  }
}
