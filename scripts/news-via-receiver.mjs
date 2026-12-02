import { execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { createDailyGitStore, runDailyBatch, validateDailyState, sealDailyState } from "./daily-sync-state.mjs";
import { collectNewsFeeds, newsFeedStateStore, newsCollectionResult } from './news-feed-collection.mjs';
import { resolveGatewayConfig, verifyGatewayIdentity } from './import-via-gateway.mjs';
import { callGate } from './import-gate.mjs';
import { approvedOrigin, NEWS_CANARY_ORIGIN, NEWS_PRODUCTION_ORIGIN,
  NEWS_PRODUCTION_GATEWAY_ORIGIN, NEWS_CANARY_DATABASE, NEWS_PRODUCTION_DATABASE,
  NEWS_CANARY_ENVIRONMENT, NEWS_PRODUCTION_ENVIRONMENT } from './news-isolation-config.mjs';

const secretPattern = /^[A-Za-z0-9_-]{32,}$/;

// Canary and production are explicit environments, never inferred from a missing
// variable. The state branch and the gateway target both derive from this value.
// The legacy public Canary host (canary.docentetuc.com.ar) is deliberately not
// accepted: only the isolated Canary worker and the production domain are valid.
export function newsEnvironment(config) {
  const origin = approvedOrigin(config.NEWS_DISCOVERY_ORIGIN);
  if (origin === NEWS_CANARY_ORIGIN) return NEWS_CANARY_ENVIRONMENT;
  if (origin === NEWS_PRODUCTION_ORIGIN) return NEWS_PRODUCTION_ENVIRONMENT;
  throw Error("NEWS_TARGET_NOT_APPROVED");
}

// The public app origin only identifies the environment. The receiver endpoint is
// always the dedicated News gateway, so there is no Bearer-only import path.
export function newsTarget(config) {
  const environment = newsEnvironment(config);
  const gateway = approvedOrigin(config.IMPORT_GATEWAY_ORIGIN);
  const database = environment === NEWS_CANARY_ENVIRONMENT ? NEWS_CANARY_DATABASE : NEWS_PRODUCTION_DATABASE;
  const expectedGateway = environment === NEWS_CANARY_ENVIRONMENT ? NEWS_CANARY_ORIGIN : NEWS_PRODUCTION_GATEWAY_ORIGIN;
  const targetApproved = environment === NEWS_CANARY_ENVIRONMENT
    ? config.IMPORT_GATEWAY_TARGET === "canary"
    : config.IMPORT_GATEWAY_TARGET === "production" &&
      config.DAILY_PRODUCTION_APPROVED === "true" && config.NEWS_PRODUCTION_ENABLED === "true";
  if (!targetApproved || gateway !== expectedGateway ||
      config.IMPORT_GATEWAY_DATABASE_NAME !== database.name ||
      config.IMPORT_GATEWAY_DATABASE_ID !== database.id ||
      !secretPattern.test(config.NEWS_DISCOVERY_SECRET ?? "")) throw Error("NEWS_TARGET_NOT_APPROVED");
  return { environment, endpoint: expectedGateway + "/api/internal/news-discovery", secret: config.NEWS_DISCOVERY_SECRET };
}

export async function runDailyNews(config, codeSha, { store, sourceFetch = fetch, receiverFetch = fetch, now = new Date() } = {}) {
  if (config.DAILY_SOURCES_ENABLED !== "true") throw Error("DAILY_SOURCE_DISABLED");
  if (!/^[a-f0-9]{40}$/.test(codeSha ?? "")) throw Error("NEWS_TARGET_NOT_APPROVED");
  const target = newsTarget(config);
  const environment = target.environment;
  // Production also needs the News-specific switch; a general production approval
  // is not enough to enable this module.
  if (environment === NEWS_PRODUCTION_ENVIRONMENT && config.DAILY_APPROVED_SHA !== codeSha)
    throw Error("NEWS_TARGET_NOT_APPROVED");
  if (config.NEWS_DRY_RUN === "true") return { source: "news", environment, dryRun: true, sourceRequests: 0, writes: 0 };
  if (!store) throw Error("DAILY_STATE_REQUIRED");
  if (store.environment && store.environment !== environment) throw Error("DAILY_STATE_ENVIRONMENT_MISMATCH");
  // All registry feeds, parsed in Node. No remote HTML/XML processing in the Worker.
  let snapshot;
  const collect = async () => {
    // Validators come from the last sealed state. They are only sent, never stored here:
    // newsFeedStateStore persists them after the observed candidates are preserved.
    snapshot = await collectNewsFeeds(sourceFetch, now, { feedState: previous.state.data.newsFeeds ?? {} });
    if (!snapshot.usable) throw Error('NEWS_ALL_FEEDS_FAILED');
    return { complete: true, items: snapshot.items };
  };
  const owner = `${config.GITHUB_RUN_ID}-${config.GITHUB_RUN_ATTEMPT}`;
  const gate = { ...config, SYNC_SOURCE: 'news', NEWS_IMPORT_SECRET: target.secret, IMPORT_GATE_RUN_ID: owner, IMPORT_GATE_TTL_SECONDS: '600' };
  // Refuse to open a concession for a suspended or uncertain ledger.
  let previous = await store.load();
  validateDailyState(previous.state, 'news', codeSha);
  if (previous.state.data.halted || previous.state.data.inFlight) throw Error('DAILY_HALTED_REVIEW_REQUIRED');
  const day = now.toISOString().slice(0, 10);
  const priorBudget = previous.state.data.newsBudget?.day === day
    ? previous.state.data.newsBudget : { day, runs: 0, candidates: 0 };
  if (environment === NEWS_PRODUCTION_ENVIRONMENT && priorBudget.runs >= 2) throw Error('NEWS_DAILY_RUN_LIMIT');
  // Reserve before gateway identity checks and before any source request. Failed
  // invocations count too, so retries cannot bypass the daily cap.
  previous = await store.save(previous, sealDailyState({ ...previous.state.data,
    generation: previous.state.data.generation + 1,
    lastAttemptAt: now.toISOString(),
    newsBudget: { ...priorBudget, runs: priorBudget.runs + (environment === NEWS_PRODUCTION_ENVIRONMENT ? 1 : 0) } }));
  await verifyGatewayIdentity(resolveGatewayConfig(gate, codeSha), receiverFetch);
  const operation = async () => newsCollectionResult(await runDailyBatch({ source: "news", codeSha, store: newsFeedStateStore(store, () => snapshot), now, limit: 5,
    owner,
    collect,
    send: async payload => {
      if (payload.mode !== "batch") return { ok: true }; // News health persists in the Git ledger.
      const r = await receiverFetch(target.endpoint, { method: "POST", redirect: "error",
        headers: { Authorization: `Bearer ${target.secret}`, "Content-Type": "application/json", 'X-Import-Gate-Owner': owner },
        body: JSON.stringify({ articles: [payload.items[0].article], maxCandidates: 1 }), signal: AbortSignal.timeout(20_000) });
      if (!r.ok) throw Error(`NEWS_RECEIVER_HTTP_${r.status}`);
      const ack = await r.json(), result = ack.result, published = Number(result?.published ?? 0);
      if (ack.status !== "OK" || typeof ack.autoPublish !== "boolean" || ack.notifications !== false || ack.totalReceived !== 1 ||
          !result || result.skipped !== 0 || !Number.isSafeInteger(published) || published < 0 || published > 1 ||
          result.created + result.updated + result.unchanged !== 1 || published > result.created ||
          !ack.autoPublish && published !== 0 || published > 0 && result.created !== 1)
        throw Error("NEWS_RECEIVER_ACK_INVALID");
      return { ok: true, received: 1, created: result.created, updated: result.updated, unchanged: result.unchanged, published };
    } }), snapshot);
  let attempted = false;
  const writeStatus = async (status, pendingCandidates = 0) => {
    if (!snapshot) return;
    const sources = Object.entries(snapshot.feeds).map(([key, feed]) => ({ key, status: feed.status,
      articles: feed.articles, latestPublishedAt: feed.latestPublishedAt, errorType: feed.errorType }));
    const response = await receiverFetch(target.endpoint, { method: 'POST', redirect: 'error',
      headers: { Authorization: `Bearer ${target.secret}`, 'Content-Type': 'application/json', 'X-Import-Gate-Owner': owner },
      body: JSON.stringify({ mode: 'status', status, observedAt: now.toISOString(), sources, pendingCandidates }),
      signal: AbortSignal.timeout(20_000) });
    if (!response.ok || (await response.json()).status !== 'OK') throw Error('NEWS_STATUS_WRITE_FAILED');
  };
  try {
    attempted = true;
    await callGate('open', gate, receiverFetch, codeSha);
    const result = await operation();
    await writeStatus(snapshot?.complete ? 'success' : 'partial', result.pending ?? 0);
    return result;
  } catch (error) {
    try { await writeStatus('failed'); } catch { /* Keep the original collection error. */ }
    throw error;
  }
  finally { if (attempted) try { await callGate('close', gate, receiverFetch, codeSha); }
    catch { const p = await store.load(); await store.save(p, sealDailyState({...p.state.data, generation:p.state.data.generation+1, halted:true})); throw Error('NEWS_GATE_CLOSE_FAILED'); } }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const c = process.env, sha = c.DAILY_APPROVED_SHA, environment = newsEnvironment(c);
    if (c.GITHUB_REPOSITORY !== "possee41/docentetuc" || c.GITHUB_RUN_ATTEMPT !== "1" ||
        c.GITHUB_REF !== (environment === NEWS_CANARY_ENVIRONMENT ? 'refs/heads/release/news-canary' : `refs/heads/${c.DAILY_DEFAULT_BRANCH}`) ||
        environment === NEWS_CANARY_ENVIRONMENT && c.GITHUB_SHA !== sha || !/^\d+$/.test(c.GITHUB_RUN_ID ?? "") ||
        !/^[a-f0-9]{40}$/.test(sha ?? "") || execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim() !== sha)
      throw Error("DAILY_EXECUTION_NOT_APPROVED");
    const store = c.NEWS_DRY_RUN === "true" ? null : createDailyGitStore({ source: "news", codeSha: sha, token: c.GH_TOKEN, environment });
    console.log(JSON.stringify(await runDailyNews(c, sha, { store })));
  } catch (error) {
    console.error(/^[A-Z0-9_]+$/.test(error?.message ?? "") ? error.message : "NEWS_DAILY_FAILED"); process.exitCode = 1;
  }
}
