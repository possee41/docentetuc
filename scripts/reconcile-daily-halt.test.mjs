import assert from "node:assert/strict";
import test from "node:test";
import { initialDailyState, sealDailyState } from "./daily-sync-state-legacy.mjs";
import { prepareDailyHaltReconciliation, validateReconciledLedger } from "./reconcile-daily-halt.mjs";
import { TURSO_PRODUCTION_TARGETS } from "../workers/turso-target-identity.mjs";

const oldSha = "a".repeat(40), newSha = "b".repeat(40);
const clean = source => initialDailyState(source, oldSha, "production");
const halted = (source, patch = {}) => {
  const base = clean(source);
  return sealDailyState({ ...base.data, generation: 1, halted: true, ...patch });
};
const privateTarget = TURSO_PRODUCTION_TARGETS.private;
const evidence = (patch = {}) => ({ checkedAt: "2026-12-11T12:00:00Z", readOnly: true,
  databaseId: privateTarget.id, databaseName: privateTarget.name, leaseCount: 0,
  identity: { id: privateTarget.id, name: privateTarget.name, host: privateTarget.host }, ...patch });
const now = new Date("2026-12-11T12:10:00Z");

for (const source of ["infd", "cenet"]) {
  test(`reconcilia ${source} solo con evidencia Turso fresca y sin lease`, () => {
    const proposal = prepareDailyHaltReconciliation({ previous: clean(source), current: halted(source),
      source, oldSha, newSha, evidence: evidence(), now });
    assert.equal(proposal.data.halted, false);
    assert.equal(proposal.data.codeSha, newSha);
    assert.equal(proposal.data.generation, 2);
    assert.deepEqual(proposal.data.confirmed, {});
    validateReconciledLedger(proposal, source, newSha);
  });
}

test("rechaza evidencia vencida, de D1, con lease o de solo lectura falsa", () => {
  const run = bad => () => prepareDailyHaltReconciliation({ previous: clean("infd"), current: halted("infd"),
    source: "infd", oldSha, newSha, evidence: evidence(bad), now });
  assert.throws(run({ checkedAt: "2026-12-11T11:00:00Z" }), /EVIDENCE_INVALID/);
  assert.throws(run({ databaseId: "baaf5886-0123-4948-96da-aa7106424549", databaseName: "docentetuc-db" }), /EVIDENCE_INVALID/);
  assert.throws(run({ leaseCount: 1 }), /EVIDENCE_INVALID/);
  assert.throws(run({ readOnly: false }), /EVIDENCE_INVALID/);
  assert.throws(run({ identity: { ...evidence().identity, host: "evil.example" } }), /EVIDENCE_INVALID/);
});

test("no levanta un halt con cola, cambios o una transición no limpia", () => {
  const base = clean("cenet");
  const dirty = sealDailyState({ ...halted("cenet").data, queue: { x: { id: "x", contentHash: "c".repeat(64) } }, pending: 1 });
  assert.throws(() => prepareDailyHaltReconciliation({ previous: base, current: dirty,
    source: "cenet", oldSha, newSha, evidence: evidence(), now }), /UNRESOLVED|QUEUE_PRESENT/);
  const withProgress = sealDailyState({ ...halted("infd").data, confirmed: { x: "c".repeat(64) } });
  assert.throws(() => prepareDailyHaltReconciliation({ previous: clean("infd"), current: withProgress,
    source: "infd", oldSha, newSha, evidence: evidence(), now }), /UNRESOLVED/);
});

test("no aplica a SIME ni a Juntas/News", () => {
  for (const source of ["sime", "juntas", "news"])
    assert.throws(() => prepareDailyHaltReconciliation({ previous: clean(source), current: halted(source),
      source, oldSha, newSha, evidence: evidence(), now }), /RECONCILIATION_INVALID|UNRESOLVED|SOURCE/);
});
