import { createClient } from "@libsql/client";
import { createD1Rest } from "./d1-rest.mjs";
import { priorD1Usage } from "./news-d1-usage-ledger.mjs";
import { verifyProviderPreflightPair } from "./verify-provider-preflight-pair.mjs";
import { createTursoPublicDatabase } from "../workers/turso-public-owner.mjs";
import { PUBLIC_CATALOG_MIGRATION_PLANS, runPublicCatalogBootstrap } from "../workers/turso-catalog-transfer.mjs";
import { readFile, writeFile } from "node:fs/promises";

const env = process.env;
const fail = code => { throw new Error(code); };
const catalog = env.PUBLIC_CATALOG_NAME || "";
const operationId = `public-catalog-${catalog}-v1`;
const candidateSha = env.CANDIDATE_SHA || "";
const day = new Date().toISOString().slice(0, 10);
let d1;
let outcome = "failed";

if (env.GITHUB_REPOSITORY !== "possee41/docentetuc" || env.GITHUB_REF !== "refs/heads/candidate/turso-stage7-consolidated-20261202") fail("CATALOG_TRANSFER_REF_NOT_AUTHORIZED");
if (!PUBLIC_CATALOG_MIGRATION_PLANS[catalog] || env.GITHUB_SHA !== candidateSha || !/^[a-f0-9]{40}$/.test(candidateSha)) fail("CATALOG_TRANSFER_IDENTITY_INVALID");
if (env.TURSO_CATALOG_APPLY_APPROVED !== "true") fail("CATALOG_TRANSFER_ENVIRONMENT_APPROVAL_REQUIRED");
if (!env.CLOUDFLARE_PREFLIGHT_REPORT || !env.TURSO_PREFLIGHT_REPORT) fail("CATALOG_TRANSFER_PREFLIGHT_REQUIRED");

const [cloudflare, turso] = await Promise.all([env.CLOUDFLARE_PREFLIGHT_REPORT, env.TURSO_PREFLIGHT_REPORT]
  .map(async path => JSON.parse(await readFile(path, "utf8"))));
const identity = { operationId, candidateSha, runId: env.GITHUB_RUN_ID, repository: env.GITHUB_REPOSITORY, ref: env.GITHUB_REF };
const checkPair = () => verifyProviderPreflightPair({ cloudflare, turso, ...identity });
if (!checkPair().ok) fail("CATALOG_TRANSFER_PAIRED_PREFLIGHT_DENIED");
if (cloudflare.d1Day !== day || env.GITHUB_RUN_ATTEMPT !== "1") fail("CATALOG_TRANSFER_DAY_INVALID");

const previous = priorD1Usage({ runId: env.GITHUB_RUN_ID, day, workflows: [
  { file: "turso-news-canary.yml", jobName: "transfer-page", stepName: "Copy one resumable public News page" },
  { file: "turso-public-catalog-migrate.yml", jobName: "catalog-transfer", stepName: "Transfer bounded catalog batch" },
] });
const readLimit = Math.min(cloudflare.runRowsRead, 25_000, cloudflare.readHeadroom - previous.rowsRead);
const writeLimit = Math.min(cloudflare.runRowsWritten, cloudflare.writeHeadroom - previous.rowsWritten);
if (![readLimit, writeLimit].every(value => Number.isSafeInteger(value) && value >= 0) || readLimit < 1 || writeLimit < 0) fail("CATALOG_TRANSFER_CUMULATIVE_BUDGET_DENIED");

for (const key of ["D1_READ_TOKEN", "D1_ACCOUNT_ID", "D1_DATABASE_ID", "TURSO_DATABASE_URL", "TURSO_SYNC_AUTH_TOKEN"])
  if (!env[key]) fail("CATALOG_TRANSFER_CONFIGURATION_MISSING");

const guard = () => {
  const current = checkPair();
  return { ok: current.ok, reason: current.ok ? undefined : "PAIRED_PREFLIGHT_EXPIRED" };
};
d1 = createD1Rest({ accountId: env.D1_ACCOUNT_ID, databaseId: env.D1_DATABASE_ID, token: env.D1_READ_TOKEN,
  minRequestIntervalMs: 100, maxRequests: 25, checkBudget: metrics => {
    if (!guard().ok || metrics.rowsRead > readLimit || metrics.rowsWritten > writeLimit) fail("CATALOG_TRANSFER_D1_BUDGET_EXHAUSTED");
  } });
const client = createClient({ url: env.TURSO_DATABASE_URL, authToken: env.TURSO_SYNC_AUTH_TOKEN });
const targetDb = createTursoPublicDatabase(client);
const runBudget = { rowsCopied: 0, bytesCopied: 0, pagesProcessed: 0, maxRows: 2_500, maxBytes: 10 * 1024 * 1024 };

try {
  const result = await runPublicCatalogBootstrap({ direction: "d1-to-turso", operationId, sourceDb: d1, targetDb,
    plan: PUBLIC_CATALOG_MIGRATION_PLANS[catalog], pageSize: 100, maxPagesPerRun: 25,
    maxRows: 50_000, maxBytes: 100_000_000, runBudget, checkSourceBudget: guard, checkTargetBudget: guard });
  outcome = result.runStatus;
  console.log(JSON.stringify({ operationId, catalog, runStatus: result.runStatus, pagesProcessed: result.pagesProcessed,
    rowsCopiedThisRun: runBudget.rowsCopied, bytesCopiedThisRun: runBudget.bytesCopied, entities: result.entities,
    d1Metrics: d1.metrics(), credentialValuesIncluded: false }));
} catch (error) {
  console.error(/^[A-Z0-9_:-]{1,120}$/.test(error?.message || "") ? error.message : "CATALOG_TRANSFER_FAILED");
  process.exitCode = 1;
} finally {
  const metrics = d1?.metrics() || { requests: 0, rowsRead: 0, rowsWritten: 0 };
  await writeFile("d1-receipt.json", JSON.stringify({ runId: env.GITHUB_RUN_ID, day, complete: outcome === "complete",
    meteringComplete: d1 ? d1.metricsAreComplete() : metrics.requests === 0, outcome, operationId,
    tursoRowsReserved: runBudget.rowsCopied * 12,
    tursoRowsReadReserved: runBudget.rowsCopied * 4 + runBudget.pagesProcessed * 100,
    tursoStorageBytesReserved: runBudget.bytesCopied * 4,
    tursoBytesSyncedReserved: runBudget.bytesCopied * 4,
    ...metrics }), { mode: 0o600 });
  client.close();
}
