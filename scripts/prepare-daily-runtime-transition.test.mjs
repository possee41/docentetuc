import assert from "node:assert/strict";
import test from "node:test";
import { initialDailyState, sealDailyState } from "./daily-sync-state-legacy.mjs";
import { inspectDailyHaltTransition, prepareDailyRuntimeTransition } from "./prepare-daily-runtime-transition.mjs";

const oldSha = "a".repeat(40), newSha = "b".repeat(40), hash = "c".repeat(64);

for (const source of ["sime", "infd", "cenet", "news"]) {
  test(`la propuesta ${source} conserva cola y progreso sin modificar el original`, () => {
    const initial = initialDailyState(source, oldSha, "production");
    const original = sealDailyState({ ...initial.data, confirmed: { old: hash },
      queue: { pending: { id: "pending", contentHash: hash } }, pending: 1,
      runtimeTransitions: [{ previousCodeSha: "d".repeat(40), previousChecksum: hash }] });
    const before = structuredClone(original);
    const proposal = prepareDailyRuntimeTransition(original, source, oldSha, newSha);
    assert.deepEqual(original, before);
    assert.deepEqual(proposal.data.queue, before.data.queue);
    assert.deepEqual(proposal.data.confirmed, before.data.confirmed);
    assert.equal(proposal.data.pending, 1);
    assert.equal(proposal.data.generation, before.data.generation + 1);
    assert.deepEqual(proposal.data.runtimeTransitions.at(-1),
      { previousCodeSha: oldSha, previousChecksum: before.sha256 });
  });
}

test("el cambio de SHA no libera suspensiones ni operaciones inciertas", () => {
  const original = initialDailyState("infd", oldSha, "production");
  for (const patch of [{ halted: true }, { inFlight: { mode: "batch", id: "x" } },
    { owner: "1-1", expiresAt: "2026-12-11T12:00:00Z" }, { pending: 1 }]) {
    assert.throws(() => prepareDailyRuntimeTransition(sealDailyState({ ...original.data, ...patch }), "infd", oldSha, newSha),
      /DAILY_RUNTIME_TRANSITION_REVIEW_REQUIRED/);
  }
});

test("se rechazan ledger alterado, ambiente canary y revisiones incorrectas", () => {
  const original = initialDailyState("sime", oldSha, "production");
  assert.throws(() => prepareDailyRuntimeTransition({ ...original, sha256: hash }, "sime", oldSha, newSha), /DAILY_STATE_INVALID/);
  assert.throws(() => prepareDailyRuntimeTransition(initialDailyState("sime", oldSha), "sime", oldSha, newSha),
    /DAILY_RUNTIME_TRANSITION_REVIEW_REQUIRED/);
  assert.throws(() => prepareDailyRuntimeTransition(original, "sime", oldSha, oldSha), /DAILY_RUNTIME_TRANSITION_INVALID/);
});

test("un halt aislado se identifica sin levantar la suspensión ni inferir su causa", () => {
  const before = initialDailyState("infd", oldSha, "production");
  const after = sealDailyState({ ...before.data, halted: true, generation: 1 });
  assert.equal(inspectDailyHaltTransition(before, after, "infd", oldSha).requiresCauseAndLeaseReview, true);
  assert.equal(after.data.halted, true);
  const changed = sealDailyState({ ...after.data, confirmed: { x: hash } });
  assert.throws(() => inspectDailyHaltTransition(before, changed, "infd", oldSha), /DAILY_HALT_TRANSITION_UNRESOLVED/);
  assert.throws(() => inspectDailyHaltTransition(before, after, "sime", oldSha), /DAILY_HALT_SOURCE_INVALID/);
});
