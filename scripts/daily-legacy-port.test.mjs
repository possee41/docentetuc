import assert from "node:assert/strict";
import test from "node:test";
import { initialDailyState, runDailyBatch, sealDailyState, validateDailyState } from "./daily-sync-state-legacy.mjs";
import { runDailySource } from "./daily-sources.mjs";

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
