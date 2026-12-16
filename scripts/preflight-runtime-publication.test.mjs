import assert from "node:assert/strict";
import test from "node:test";
import { prepareDailyRuntimeTransition } from "./prepare-daily-runtime-transition.mjs";
import { initialDailyState, sealDailyState } from "./daily-sync-state-legacy.mjs";
import {
  RUNTIME_PUBLICATION_MECHANISMS, evaluateRuntimePublication, mechanismFor, preflightRuntimePublication,
} from "./preflight-runtime-publication.mjs";

const oldSha = "a".repeat(40), newSha = "b".repeat(40);

test("el manifiesto clasifica ledger, checkpoints y control separado por importador", () => {
  for (const source of ["sime", "infd", "cenet", "news"]) {
    const mechanism = mechanismFor(source);
    assert.equal(mechanism.state.kind, "daily-ledger");
    assert.equal(mechanism.transition.supported, true);
    assert.equal(mechanism.transition.script, "scripts/apply-daily-runtime-transition.mjs");
    assert.equal(mechanism.state.branch, `daily-state-production-${source}`);
  }
  for (const source of ["juntas", "comunicados"]) {
    assert.equal(mechanismFor(source).state.kind, "turso-checkpoint");
    assert.equal(mechanismFor(source).transition.supported, false);
  }
  assert.equal(mechanismFor("fdci").state.kind, "turso-fdci-control");
  assert.equal(mechanismFor("fdci").transition.isolated, true);
  assert.throws(() => mechanismFor("inexistente"), /RUNTIME_PUBLICATION_SOURCE_INVALID/);
  assert.equal(Object.keys(RUNTIME_PUBLICATION_MECHANISMS.sources).length, 7);
});

test("un ledger coherente pasa; un SHA distinto exige transición y un ledger sucio bloquea", () => {
  const state = initialDailyState("sime", oldSha, "production");
  assert.equal(evaluateRuntimePublication({ source: "sime", approvedSha: oldSha, commitAvailable: true, ledgerState: state }).status, "coherent");
  const mismatch = evaluateRuntimePublication({ source: "sime", approvedSha: newSha, commitAvailable: true, ledgerState: state });
  assert.equal(mismatch.status, "transition-required");
  assert.equal(mismatch.code, "LEDGER_RUNTIME_TRANSITION_REQUIRED");
  assert.equal(mismatch.currentCodeSha, oldSha);
  assert.match(mismatch.command, /apply sime a{40} b{40} proposal\.json/);
  for (const patch of [{ halted: true }, { owner: "1-1", expiresAt: "2026-12-17T12:00:00Z" },
    { inFlight: { mode: "batch", id: "sime:1" } }]) {
    const blocked = evaluateRuntimePublication({ source: "sime", approvedSha: newSha, commitAvailable: true,
      ledgerState: sealDailyState({ ...state.data, generation: state.data.generation + 1, ...patch }) });
    assert.equal(blocked.status, "blocked", JSON.stringify(patch));
    assert.equal(blocked.code, "LEDGER_REQUIRES_RECONCILIATION", JSON.stringify(patch));
  }
  assert.equal(evaluateRuntimePublication({ source: "sime", approvedSha: newSha, commitAvailable: false, ledgerState: state }).code, "APPROVED_SHA_UNAVAILABLE");
  assert.throws(() => evaluateRuntimePublication({ source: "sime", approvedSha: "short", commitAvailable: true, ledgerState: state }), /RUNTIME_PUBLICATION_SHA_INVALID/);
});

test("News también soporta transición de ledger sin tocar su estado persistido", () => {
  const state = initialDailyState("news", oldSha, "production");
  const proposal = prepareDailyRuntimeTransition(state, "news", oldSha, newSha);
  assert.equal(proposal.data.codeSha, newSha);
  assert.equal(proposal.data.generation, 1);
  assert.equal(evaluateRuntimePublication({ source: "news", approvedSha: newSha, commitAvailable: true, ledgerState: proposal }).status, "coherent");
});

test("Juntas, Comunicados y FDCI exigen revisión de checkpoint/control y no simulan transición Git", () => {
  for (const source of ["juntas", "comunicados", "fdci"]) {
    const pending = evaluateRuntimePublication({ source, approvedSha: newSha, commitAvailable: true });
    assert.equal(pending.status, "review-required");
    assert.equal(pending.code, "CHECKPOINT_COMPATIBILITY_REVIEW_REQUIRED");
    const reviewed = evaluateRuntimePublication({ source, approvedSha: newSha, commitAvailable: true, reviewedCheckpoint: true });
    assert.equal(reviewed.status, "coherent");
    assert.equal(reviewed.code, "CHECKPOINT_REVIEW_RECORDED");
  }
});

test("el preflight remoto lee el ledger real y no consulta D1/Turso ni secretos", async () => {
  const state = initialDailyState("sime", oldSha, "production");
  let calls = 0;
  const fetcher = async (url) => {
    calls++;
    if (url.endsWith(`/commits/${newSha}`)) return Response.json({ sha: newSha });
    if (url.includes("/contents/sime.json?ref=daily-state-production-sime"))
      return Response.json({ type: "file", path: "sime.json", encoding: "base64", content: Buffer.from(JSON.stringify(state)).toString("base64") });
    return Response.json({}, { status: 404 });
  };
  const result = await preflightRuntimePublication({ source: "sime", approvedSha: newSha, token: "synthetic-token", fetcher });
  assert.equal(result.status, "transition-required");
  assert.equal(calls, 2);
  await assert.rejects(preflightRuntimePublication({ source: "sime", approvedSha: newSha, fetcher }), /RUNTIME_PUBLICATION_TOKEN_REQUIRED/);
});
