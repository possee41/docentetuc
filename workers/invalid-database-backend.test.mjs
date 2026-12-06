import assert from "node:assert/strict";
import test from "node:test";
import { NEWS_SOURCES } from "../lib/news-discovery.ts";
import { syncPublicCatalog } from "./turso-public-catalog-sync.mjs";
import { syncPublicCatalogOutbox } from "./turso-public-catalog-outbox.mjs";
import { withTursoPublicOwner } from "./turso-public-owner.mjs";
import fdciReceiver from "./fdci-receiver.mjs";
import newsOnly from "./news-only-gateway.mjs";
import sourceImport from "./source-import-gateway.mjs";
import juntasCheckpoint from "./juntas-checkpoint-gateway.mjs";
import newsReceiver from "./news-source-receiver.mjs";
import noticesReceiver from "./notices-receiver.mjs";
import publicSourceReceiver from "./public-source-receiver.mjs";
import simeReceiver from "./sime-receiver.mjs";
import { checkScheduledTursoBudget } from "../lib/turso-scheduled-budget.mjs";
import { tursoActivationResponse, tursoScheduledActivationClosed } from "../scripts/turso-activation-gate.mjs";

function sentinelEnv() {
  let reads = 0;
  const env = { AUTH_DATABASE_BACKEND: "sqlite" };
  Object.defineProperty(env, "DB", { get() { reads++; throw new Error("D1_SENTINEL_ACCESSED"); } });
  return { env, reads: () => reads };
}

async function assertServiceRejects(fetch, request) {
  const { env, reads } = sentinelEnv();
  const response = await fetch(request, env);
  assert.equal(response.status, 503);
  assert.equal(reads(), 0, "an unknown backend must not inspect D1");
}

test("gateways y receivers rechazan backend desconocido antes de acceder al binding D1", async () => {
  await assertServiceRejects((request, env) => newsOnly.fetch(request, env),
    new Request("https://worker.invalid/api/internal/import-identity?source=news"));
  await assertServiceRejects((request, env) => sourceImport.fetch(request, env),
    new Request("https://worker.invalid/api/internal/import-identity?source=sime"));
  await assertServiceRejects((request, env) => juntasCheckpoint.fetch(request, env),
    new Request("https://worker.invalid/checkpoint", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }));
  await assertServiceRejects((request, env) => fdciReceiver.fetch(request, env),
    new Request("https://worker.invalid/api/internal/fdci-import", { method: "POST" }));
  await assertServiceRejects((request, env) => simeReceiver.fetch(request, env),
    new Request("https://worker.invalid/api/internal/sime-import"));
  await assertServiceRejects((request, env) => publicSourceReceiver.fetch(request, env),
    new Request("https://worker.invalid/api/internal/public-source-import/juntas"));

  const feed = NEWS_SOURCES[0];
  const article = { feedKey: feed.key, url: `https://${feed.host}/synthetic-story`, title: "Noticia sintética",
    fingerprint: "a".repeat(64), publishedAt: "2026-12-06T12:00:00Z", updatedAt: "2026-12-06T12:00:00Z" };
  await assertServiceRejects((request, env) => newsReceiver.fetch(request, env),
    new Request("https://worker.invalid/api/internal/news-discovery", { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ articles: [article], maxCandidates: 1 }) }));
  await assertServiceRejects((request, env) => noticesReceiver.fetch(request, env),
    new Request("https://worker.invalid/api/internal/notices/reminders", { method: "POST",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ mode: "reminders", limit: 1 }) }));
});

test("owner, puente y outbox rechazan backend desconocido antes de presupuesto o acceso D1", async () => {
  for (const operation of [
    env => withTursoPublicOwner(env, "SIME", async () => assert.fail("must not write")),
    env => syncPublicCatalog(env),
    env => syncPublicCatalogOutbox(env),
  ]) {
    const { env, reads } = sentinelEnv();
    env.TURSO_OUTBOX_SYNC_ENABLED = "true";
    await assert.rejects(operation(env), /DATABASE_UNAVAILABLE/);
    assert.equal(reads(), 0, "an unknown backend must not inspect D1");
  }
});

test("backend desconocido bloquea la compuerta de activación y el preflight programado", async () => {
  const unknown = { AUTH_DATABASE_BACKEND: "sqlite", PUBLIC_APP_BACKEND: "d1" };
  const response = tursoActivationResponse(new Request("https://worker.invalid/api/app"), unknown);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "DATABASE_UNAVAILABLE" });
  assert.equal(tursoScheduledActivationClosed(unknown), true);

  let checks = 0;
  assert.deepEqual(await checkScheduledTursoBudget(unknown, "retention", async () => { checks++; return { ok: true }; }),
    { ok: false, reason: "DATABASE_UNAVAILABLE" });
  assert.equal(checks, 0);
  assert.deepEqual(await checkScheduledTursoBudget({ AUTH_DATABASE_BACKEND: "d1", PUBLIC_APP_BACKEND: "postgres" },
    "push", async () => { checks++; return { ok: true }; }), { ok: false, reason: "DATABASE_UNAVAILABLE" });
  assert.equal(checks, 0);
});
