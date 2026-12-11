// Offline reconciliation proposal for a suspended INFoD/CeNET daily ledger.
// It lifts a halt only when the suspension was a clean preflight transition and
// fresh evidence proves the Turso gateway identity is reachable with no lease.
import { sealDailyState, validateDailyState } from "./daily-sync-state-legacy.mjs";
import { inspectDailyHaltTransition } from "./prepare-daily-runtime-transition.mjs";
import { TURSO_PRODUCTION_TARGETS } from "../workers/turso-target-identity.mjs";

const SOURCES = new Set(["infd", "cenet"]);

export function prepareDailyHaltReconciliation({ previous, current, source, oldSha, newSha, evidence, now = new Date() }) {
  if (!SOURCES.has(source) || !/^[a-f0-9]{40}$/.test(newSha ?? "") || newSha === oldSha)
    throw Error("DAILY_HALT_RECONCILIATION_INVALID");
  // The current ledger must be exactly one clean step from the prior revision:
  // generation +1 and halted flipped, with no queue, confirmation or in-flight change.
  inspectDailyHaltTransition(previous, current, source, oldSha);
  if (current.data.codeSha !== oldSha) throw Error("DAILY_HALT_RECONCILIATION_INVALID");
  const checkedAt = Date.parse(evidence?.checkedAt);
  const privateTarget = TURSO_PRODUCTION_TARGETS.private;
  if (!Number.isFinite(checkedAt) || checkedAt > now.getTime() || now.getTime() - checkedAt > 1_800_000 ||
      evidence?.databaseId !== privateTarget.id || evidence?.databaseName !== privateTarget.name ||
      evidence?.identity?.id !== privateTarget.id || evidence?.identity?.name !== privateTarget.name ||
      evidence?.identity?.host !== privateTarget.host || evidence?.leaseCount !== 0 || evidence?.readOnly !== true)
    throw Error("DAILY_HALT_RECONCILIATION_EVIDENCE_INVALID");
  if (current.data.pending !== 0 || Object.keys(current.data.queue).length !== 0)
    throw Error("DAILY_HALT_RECONCILIATION_QUEUE_PRESENT");
  return sealDailyState({ ...structuredClone(current.data), codeSha: newSha, generation: current.data.generation + 1,
    halted: false, reconciliationReview: { previousChecksum: current.sha256, priorChecksum: previous.sha256,
      previousCodeSha: oldSha, evidenceAt: evidence.checkedAt, leaseCount: 0 } });
}

export function validateReconciledLedger(state, source, newSha) {
  validateDailyState(state, source, newSha);
  if (state.data.halted !== false || state.data.inFlight !== null || state.data.owner !== null ||
      state.data.codeSha !== newSha) throw Error("DAILY_HALT_RECONCILIATION_INVALID");
  return state;
}
