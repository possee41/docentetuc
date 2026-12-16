// Offline proposal only: this module never contacts GitHub or changes a ledger.
import { sealDailyState, validateDailyState } from "./daily-sync-state-legacy.mjs";

// Identifies a single-field halt, but cannot establish its cause or prove that
// the gateway lease is closed. Never use this result alone to clear a halt.
export function inspectDailyHaltTransition(previous, current, source, codeSha) {
  if (!["infd", "cenet"].includes(source)) throw Error("DAILY_HALT_SOURCE_INVALID");
  validateDailyState(previous, source, codeSha);
  validateDailyState(current, source, codeSha);
  const before = previous.data, after = current.data;
  if (before.environment !== "production" || after.environment !== "production" ||
      before.halted !== false || after.halted !== true || before.owner !== null || after.owner !== null ||
      before.expiresAt !== null || after.expiresAt !== null || before.inFlight !== null || after.inFlight !== null ||
      before.pending !== Object.keys(before.queue).length || after.pending !== Object.keys(after.queue).length ||
      after.generation !== before.generation + 1)
    throw Error("DAILY_HALT_TRANSITION_UNRESOLVED");
  const expected = sealDailyState({ ...structuredClone(before), generation: before.generation + 1, halted: true });
  if (expected.sha256 !== current.sha256) throw Error("DAILY_HALT_TRANSITION_UNRESOLVED");
  return { source, generation: after.generation, previousChecksum: previous.sha256, currentChecksum: current.sha256,
    requiresCauseAndLeaseReview: true };
}

export function prepareDailyRuntimeTransition(state, source, oldSha, newSha) {
  if (!["sime", "infd", "cenet", "news"].includes(source) || !/^[a-f0-9]{40}$/.test(oldSha ?? "") ||
      !/^[a-f0-9]{40}$/.test(newSha ?? "") || oldSha === newSha)
    throw Error("DAILY_RUNTIME_TRANSITION_INVALID");
  validateDailyState(state, source, oldSha);
  const previous = state.data;
  if (previous.environment !== "production" || previous.owner !== null || previous.expiresAt !== null ||
      previous.inFlight !== null || previous.halted || previous.pending !== Object.keys(previous.queue).length)
    throw Error("DAILY_RUNTIME_TRANSITION_REVIEW_REQUIRED");
  if (previous.runtimeTransitions !== undefined && !Array.isArray(previous.runtimeTransitions))
    throw Error("DAILY_RUNTIME_TRANSITION_HISTORY_INVALID");
  const proposal = sealDailyState({ ...structuredClone(previous), codeSha: newSha, generation: previous.generation + 1,
    runtimeTransitions: [...(previous.runtimeTransitions ?? []), { previousCodeSha: oldSha, previousChecksum: state.sha256 }] });
  validateDailyState(proposal, source, newSha);
  return proposal;
}
