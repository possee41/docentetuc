import { createClient } from "@libsql/client";
import { createD1Rest } from "./d1-rest.mjs";
import { verifyProviderPreflightPair } from "./verify-provider-preflight-pair.mjs";
import { createTursoPublicDatabase } from "../workers/turso-public-owner.mjs";
import { NEWS_CANARY_LIMITS, reconcilePublicNewsFromTurso, runPublicCatalogTransfer } from "../workers/turso-catalog-transfer.mjs";
import { readFile, writeFile } from "node:fs/promises";
import { priorD1Usage } from "./news-d1-usage-ledger.mjs";

const fail = code => { throw new Error(code); };
const env = process.env;
const operationId = env.OPERATION_ID || "";
const candidateSha = env.CANDIDATE_SHA || "";
const entityType = env.NEWS_CANARY_ENTITY || "";
const direction = env.NEWS_CANARY_DIRECTION || "d1-to-turso";
if (env.GITHUB_REPOSITORY !== "possee41/docentetuc" || env.GITHUB_REF !== "refs/heads/candidate/turso-stage7-consolidated-20261202") fail("NEWS_CANARY_REF_NOT_AUTHORIZED");
if (env.GITHUB_SHA !== candidateSha || !/^[a-f0-9]{40}$/.test(candidateSha)) fail("NEWS_CANARY_SHA_MISMATCH");
if (env.TURSO_NEWS_CANARY_REVIEWED_SHA !== candidateSha) fail("NEWS_CANARY_SHA_NOT_APPROVED");
if (operationId !== "news-prod-canary-v1" || !["news_item", "news_source", "news_reconcile"].includes(entityType) ||
    !["d1-to-turso", "turso-to-d1"].includes(direction) || (entityType === "news_reconcile" && direction !== "turso-to-d1")) fail("NEWS_CANARY_INPUT_INVALID");
if (direction === "d1-to-turso" && env.TURSO_CANARY_APPLY_APPROVED !== "true") fail("NEWS_CANARY_ENVIRONMENT_APPROVAL_REQUIRED");
if (direction === "turso-to-d1" && env.TURSO_CANARY_ROLLBACK_APPROVED !== "true") fail("NEWS_CANARY_ROLLBACK_APPROVAL_REQUIRED");
if (!env.CLOUDFLARE_PREFLIGHT_REPORT || !env.TURSO_PREFLIGHT_REPORT) fail("NEWS_CANARY_PREFLIGHT_REPORTS_REQUIRED");

const [cloudflare, turso] = await Promise.all([
  env.CLOUDFLARE_PREFLIGHT_REPORT, env.TURSO_PREFLIGHT_REPORT,
].map(async path => JSON.parse(await readFile(path, "utf8"))));
const pair = verifyProviderPreflightPair({ cloudflare, turso, operationId, candidateSha,
  runId: env.GITHUB_RUN_ID, repository: env.GITHUB_REPOSITORY, ref: env.GITHUB_REF });
if (!pair.ok) fail(`NEWS_CANARY_PREFLIGHT_DENIED:${pair.failures.join(",")}`);

const d1Token = direction === "d1-to-turso" ? env.D1_READ_TOKEN : env.D1_WRITE_TOKEN;
for (const [key,value] of [["D1 access token",d1Token],["D1_ACCOUNT_ID",env.D1_ACCOUNT_ID],["D1_DATABASE_ID",env.D1_DATABASE_ID],
  ["TURSO_DATABASE_URL",env.TURSO_DATABASE_URL],["TURSO_SYNC_AUTH_TOKEN",env.TURSO_SYNC_AUTH_TOKEN]])
  if (!value) fail(`NEWS_CANARY_CONFIGURATION_MISSING:${key}`);

const day = new Date().toISOString().slice(0,10);
if (cloudflare.d1Day !== day || env.GITHUB_RUN_ATTEMPT !== "1") fail("D1_OPERATION_DAY_INVALID");
const previous = priorD1Usage({runId:env.GITHUB_RUN_ID, day});
if (![cloudflare.readHeadroom,cloudflare.writeHeadroom,cloudflare.runRowsRead,cloudflare.runRowsWritten]
    .every(n => Number.isSafeInteger(n) && n >= 0) ||
    previous.rowsRead >= cloudflare.readHeadroom || previous.rowsWritten >= cloudflare.writeHeadroom)
  fail("D1_CUMULATIVE_BUDGET_DENIED");
// The query shape bounds work before HTTP. Reject anomalous provider accounting
// after the response and before any payload is committed to Turso.
const forward = direction === "d1-to-turso";
const readLimit = forward ? Math.min(cloudflare.runRowsRead, NEWS_CANARY_LIMITS.forwardD1ReadLimit) : cloudflare.runRowsRead;
const writeLimit = forward ? 0 : cloudflare.runRowsWritten;
const d1Db = createD1Rest({ accountId: env.D1_ACCOUNT_ID, databaseId: env.D1_DATABASE_ID, token: d1Token, minRequestIntervalMs: 100,
  // Forward: one source page. Inverse: at most two prerequisites, state read/init, page and batch.
  maxRequests:direction === "d1-to-turso" ? 1 : 6,
  maxBatchStatements: 2 * NEWS_CANARY_LIMITS.rowsPerRun + 1,
  checkBudget: metrics => {
    if (new Date().toISOString().slice(0,10) !== day || !verifyProviderPreflightPair({cloudflare,turso,operationId,candidateSha,
      runId:env.GITHUB_RUN_ID,repository:env.GITHUB_REPOSITORY,ref:env.GITHUB_REF}).ok ||
      metrics.rowsRead > readLimit || metrics.rowsWritten > writeLimit)
      fail("D1_OPERATION_BUDGET_EXHAUSTED");
  } });
const client = createClient({ url: env.TURSO_DATABASE_URL, authToken: env.TURSO_SYNC_AUTH_TOKEN });
const tursoDb = createTursoPublicDatabase(client);
const sourceDb = direction === "d1-to-turso" ? d1Db : tursoDb;
const targetDb = direction === "d1-to-turso" ? tursoDb : d1Db;
const guard = async () => {
  const current=verifyProviderPreflightPair({cloudflare,turso,operationId,candidateSha,runId:env.GITHUB_RUN_ID,
    repository:env.GITHUB_REPOSITORY,ref:env.GITHUB_REF,now:Date.now()});
  return {ok:current.ok,reason:current.ok?undefined:`PAIRED_PREFLIGHT_DENIED:${current.failures.join(",")}`};
};
try {
  if (entityType === "news_source" || entityType === "news_reconcile") {
    const items = await targetDb.prepare("SELECT status FROM turso_catalog_transfer_state WHERE operation_id=? AND direction=? AND entity_type='news_item' AND source=''")
      .bind(operationId,direction).first();
    if (!items || items.status !== "complete") fail("NEWS_CANARY_NEWS_ITEMS_MUST_COMPLETE_FIRST");
  }
  if (entityType === "news_reconcile") {
    const sources = await targetDb.prepare("SELECT status FROM turso_catalog_transfer_state WHERE operation_id=? AND direction='turso-to-d1' AND entity_type='news_source' AND source=''")
      .bind(operationId).first();
    if (!sources || sources.status !== "complete") fail("NEWS_CANARY_NEWS_SOURCES_MUST_COMPLETE_FIRST");
    const result=await reconcilePublicNewsFromTurso({operationId,sourceDb,targetDb,pageSize:NEWS_CANARY_LIMITS.rowsPerRun,
      maxRows:NEWS_CANARY_LIMITS.rowsTotal,maxBytes:NEWS_CANARY_LIMITS.bytesTotal,checkSourceBudget:guard,checkTargetBudget:guard});
    console.log(JSON.stringify({operationId,direction,entityType,status:result.status,rowsScanned:result.rowsScanned,
      archived:result.archived,cursor:result.cursor,bytesScanned:result.bytesScanned,rollingHash:result.rollingHash,credentialValuesIncluded:false}));
  } else {
    const result=await runPublicCatalogTransfer({direction,entityType,operationId,sourceDb,targetDb,
      pageSize:NEWS_CANARY_LIMITS.rowsPerRun,maxRows:NEWS_CANARY_LIMITS.rowsTotal,maxBytes:NEWS_CANARY_LIMITS.bytesTotal,
      maxPagesPerRun:1,newsCanary:true,checkSourceBudget:guard,checkTargetBudget:guard});
    console.log(JSON.stringify({operationId,direction,entityType,runStatus:result.runStatus,status:result.status,
      pagesProcessed:result.pagesProcessed,rowsCopied:result.rowsCopied,bytesCopied:result.bytesCopied,cursor:result.cursor,
      rollingHash:result.rollingHash,d1Metrics:d1Db.metrics(),credentialValuesIncluded:false}));
  }
} catch(error) {
  console.error(/^[A-Z0-9_:-]{1,120}$/.test(error?.message||"")?error.message:"NEWS_CANARY_OPERATION_FAILED");
  process.exitCode=1;
} finally {
  client.close();
  await writeFile("d1-receipt.json", JSON.stringify({runId:env.GITHUB_RUN_ID, day, previous,
    complete:!process.exitCode,...d1Db.metrics()}));
}
