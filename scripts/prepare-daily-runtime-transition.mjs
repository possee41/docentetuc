// Offline proposal only: this module never contacts GitHub or changes a ledger.
import { sealDailyState, validateDailyState } from "./daily-sync-state-legacy.mjs";

export function prepareDailyRuntimeTransition(state, source, oldSha, newSha) {
  if (!["sime", "infd", "cenet"].includes(source) || !/^[a-f0-9]{40}$/.test(oldSha ?? "") ||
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
