import assert from "node:assert/strict";
import test from "node:test";
import { initialDailyState, runDailyBatch, sealDailyState, validateDailyState } from "./daily-sync-state-legacy.mjs";
import { runDailySource } from "./daily-sources.mjs";
import { verifyGatewayIdentity } from "./import-via-gateway.mjs";

const sha = "a".repeat(40);
const now = new Date("2026-12-11T12:00:00Z");
function memory() {
  let state = initialDailyState("sime", sha, "production");
  return {
    load: async () => ({ state: structuredClone(state), revision: "a".repeat(40) }),
    save: async (previous, next) => {
      assert.equal(previous.state.data.generation, state.data.generation);
      assert.equal(next.data.generation, state.data.generation + 1);
      state = structuredClone(next);
      return { state: structuredClone(state), revision: "a".repeat(40) };
    },
  };
}

test("el ledger histórico rechaza pendientes inconsistentes y SHA ajeno", () => {
  const state = initialDailyState("sime", sha, "production");
  assert.throws(() => validateDailyState(state, "sime", "b".repeat(40)), /DAILY_STATE_INVALID/);
  assert.throws(() => validateDailyState(sealDailyState({ ...state.data, pending: 1 }), "sime", sha),
    /DAILY_SIME_PROGRESS_INVALID/);
});

test("un barrido SIME incompleto no escribe al receptor", async () => {
  const store = memory();
  let sends = 0;
  await assert.rejects(runDailyBatch({ store, source: "sime", codeSha: sha, owner: "1-1", now,
    collect: async () => ({ complete: false, items: [] }),
    send: async () => { sends++; throw Error("UNEXPECTED_SEND"); } }), /DAILY_SOURCE_INCOMPLETE/);
  assert.equal(sends, 0);
  const { state } = await store.load();
  assert.equal(state.data.inFlight, null);
  assert.equal(state.data.owner, null);
});

test("el runner diario rechaza identidad D1 antes de cargar ledger o abrir lease", async () => {
  let reads = 0;
  const config = { DAILY_SOURCES_ENABLED: "true", SYNC_SOURCE: "sime", IMPORT_GATEWAY_TARGET: "production",
    IMPORT_GATEWAY_ORIGIN: "https://docentetuc-sources-1-2.possee41.workers.dev",
    IMPORT_GATEWAY_DATABASE_NAME: "docentetuc-db", IMPORT_GATEWAY_DATABASE_ID: "baaf5886-0123-4948-96da-aa7106424549",
    DAILY_IMPORT_SECRET: "s".repeat(32) };
  await assert.rejects(runDailySource(config, sha, { store: { load: async () => { reads++; } } }), /GATEWAY_TARGET_FORBIDDEN/);
  assert.equal(reads, 0);
});

function infdMemory() {
  let ledger = initialDailyState("infd", sha, "production");
  let saves = 0;
  return {
    get saves() { return saves; }, get state() { return ledger; },
    store: {
      load: async () => ({ state: structuredClone(ledger), revision: "a".repeat(40) }),
      save: async (previous, next) => {
        assert.equal(next.data.generation, previous.state.data.generation + 1);
        saves++; ledger = structuredClone(next);
        return { state: structuredClone(ledger), revision: "a".repeat(40) };
      },
    },
  };
}
function infdConfig() {
  return { DAILY_SOURCES_ENABLED: "true", SYNC_SOURCE: "infd", IMPORT_GATEWAY_TARGET: "production",
    IMPORT_GATEWAY_ORIGIN: "https://docentetuc-sources-1-2.possee41.workers.dev",
    IMPORT_GATEWAY_DATABASE_NAME: "docentetuc-private-prod",
    IMPORT_GATEWAY_DATABASE_ID: "01a2452c-0001-7f7d-b98b-1f14f978b606",
    IMPORT_GATEWAY_PRODUCTION_ENABLED: "true", IMPORT_GATEWAY_APPROVED_SHA: sha,
    DAILY_STATE_ENVIRONMENT: "production", INFD_IMPORT_SECRET: "s".repeat(32) };
}

test("INFoD: 503 transitorio en identidad reintenta acotado y no suspende el ledger sin operación", async () => {
  const memory = infdMemory();
  let identityCalls = 0, sourceCalls = 0;
  await assert.rejects(runDailySource(infdConfig(), sha, {
    store: memory.store, now: new Date("2026-12-16T12:00:00Z"),
    receiverFetch: async () => { identityCalls++; return new Response(null, { status: 503 }); },
    sourceFetch: async () => { sourceCalls++; throw Error("SOURCE_MUST_NOT_BE_CALLED"); },
  }), /GATEWAY_IDENTITY_HTTP_503/);
  assert.equal(identityCalls, 2);
  assert.equal(sourceCalls, 0);
  assert.equal(memory.saves, 0);
  assert.equal(memory.state.data.halted, false);
  assert.equal(memory.state.data.generation, 0);
});

test("INFoD: una identidad distinta sigue suspendiendo el ledger para revisión", async () => {
  const memory = infdMemory();
  let identityCalls = 0;
  await assert.rejects(runDailySource(infdConfig(), sha, {
    store: memory.store, now: new Date("2026-12-16T12:00:00Z"),
    receiverFetch: async () => { identityCalls++; return Response.json({ id: "other", name: "other" }); },
  }), /GATEWAY_IDENTITY_MISMATCH/);
  assert.equal(identityCalls, 1);
  assert.equal(memory.saves, 1);
  assert.equal(memory.state.data.halted, true);
  assert.equal(memory.state.data.generation, 1);
});

test("verifyGatewayIdentity reintenta 503 y nunca acepta identidad distinta", async () => {
  const target = { origin: "https://docentetuc-sources-1-2.possee41.workers.dev", source: "infd",
    secret: "s".repeat(32), id: "expected-id", name: "expected-name" };
  let calls = 0, slept = 0;
  const fetcher = async () => {
    calls++;
    if (calls === 1) return new Response(null, { status: 503 });
    return Response.json({ id: target.id, name: target.name });
  };
  await verifyGatewayIdentity(target, fetcher, { sleep: async ms => { slept += ms; } });
  assert.equal(calls, 2);
  assert.equal(slept, 250);
  let mismatchCalls = 0;
  await assert.rejects(verifyGatewayIdentity(target, async () => {
    mismatchCalls++; return Response.json({ id: "other", name: target.name });
  }, { sleep: async () => {} }), /GATEWAY_IDENTITY_MISMATCH/);
  assert.equal(mismatchCalls, 1);
});
