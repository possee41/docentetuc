// Read-only publication guard: before changing an approved runtime SHA variable,
// it proves the repository has a compatible persisted-state mechanism and that
// ledger-backed importers will not drift from the approved codeSha.
import { readFileSync } from "node:fs";
import { validateDailyState } from "./daily-sync-state-legacy.mjs";

export const RUNTIME_PUBLICATION_MECHANISMS = Object.freeze(JSON.parse(
  readFileSync(new URL("../config/runtime-publication-mechanisms.json", import.meta.url), "utf8")));

const SHA = /^[a-f0-9]{40}$/;
export function mechanismFor(source) {
  const entry = RUNTIME_PUBLICATION_MECHANISMS.sources?.[source];
  if (!entry) throw Error("RUNTIME_PUBLICATION_SOURCE_INVALID");
  return entry;
}
export function evaluateRuntimePublication({ source, approvedSha, commitAvailable = false, ledgerState = null, reviewedCheckpoint = false }) {
  const mechanism = mechanismFor(source);
  if (!SHA.test(approvedSha || "")) throw Error("RUNTIME_PUBLICATION_SHA_INVALID");
  if (commitAvailable !== true) return { status: "blocked", code: "APPROVED_SHA_UNAVAILABLE", source, approvedSha, mechanism };
  if (mechanism.state.kind === "daily-ledger") {
    if (!ledgerState || !mechanism.state.shaField) return { status: "blocked", code: "LEDGER_STATE_REQUIRED", source, approvedSha, mechanism };
    const current = ledgerState?.data?.codeSha;
    if (!SHA.test(current || "")) return { status: "blocked", code: "LEDGER_STATE_INVALID", source, approvedSha, mechanism };
    try { validateDailyState(ledgerState, source, current); }
    catch { return { status: "blocked", code: "LEDGER_STATE_INVALID", source, approvedSha, mechanism }; }
    const transitionRequired = current !== approvedSha;
    const stateBlocked = ledgerState.data.halted === true || ledgerState.data.owner !== null ||
      ledgerState.data.inFlight !== null || ledgerState.data.pending !== Object.keys(ledgerState.data.queue || {}).length;
    if (transitionRequired) {
      if (mechanism.transition.supported !== true) return { status: "blocked", code: "LEDGER_TRANSITION_UNSUPPORTED", source, approvedSha, currentCodeSha: current, mechanism };
      if (stateBlocked) return { status: "blocked", code: "LEDGER_REQUIRES_RECONCILIATION", source, approvedSha, currentCodeSha: current,
        halted: ledgerState.data.halted === true, owner: ledgerState.data.owner !== null, inFlight: ledgerState.data.inFlight !== null,
        pendingMatchesQueue: ledgerState.data.pending === Object.keys(ledgerState.data.queue || {}).length, mechanism };
      return { status: "transition-required", code: "LEDGER_RUNTIME_TRANSITION_REQUIRED", source, approvedSha, currentCodeSha: current,
        branch: mechanism.state.branch, path: mechanism.state.path, generation: ledgerState.data.generation,
        command: `GH_TOKEN=... node --experimental-strip-types ${mechanism.transition.script} apply ${source} ${current} ${approvedSha} proposal.json`, mechanism };
    }
    if (stateBlocked) return { status: "blocked", code: "LEDGER_RUNTIME_COHERENT_BUT_SUSPENDED", source, approvedSha, mechanism };
    return { status: "coherent", code: "LEDGER_RUNTIME_COHERENT", source, approvedSha, currentCodeSha: current,
      generation: ledgerState.data.generation, mechanism };
  }
  // Checkpoints/Turso controls do not pin the Git ledger codeSha, but changing
  // runtime code still requires schema/lease/control compatibility review.
  if (reviewedCheckpoint !== true) return { status: "review-required", code: "CHECKPOINT_COMPATIBILITY_REVIEW_REQUIRED",
    source, approvedSha, requirement: mechanism.transition.requirement, isolated: mechanism.transition.isolated === true, mechanism };
  return { status: "coherent", code: "CHECKPOINT_REVIEW_RECORDED", source, approvedSha,
    requirement: mechanism.transition.requirement, isolated: mechanism.transition.isolated === true, mechanism };
}

export async function preflightRuntimePublication({ source, approvedSha, token, fetcher = fetch, ledgerState = null }) {
  const mechanism = mechanismFor(source);
  if (!SHA.test(approvedSha || "")) throw Error("RUNTIME_PUBLICATION_SHA_INVALID");
  if (!token) throw Error("RUNTIME_PUBLICATION_TOKEN_REQUIRED");
  const base = `https://api.github.com/repos/${RUNTIME_PUBLICATION_MECHANISMS.repository}`;
  const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "DocenteTuc-runtime-publication-preflight" };
  const commitResponse = await fetcher(`${base}/commits/${approvedSha}`, { headers, redirect: "manual", signal: AbortSignal.timeout(15_000) });
  const commitAvailable = commitResponse.ok;
  let state = ledgerState;
  if (mechanism.state.kind === "daily-ledger" && !state) {
    const response = await fetcher(`${base}/contents/${mechanism.state.path}?ref=${mechanism.state.branch}`, { headers, redirect: "manual", signal: AbortSignal.timeout(15_000) });
    if (!response.ok) return { status: "blocked", code: response.status === 404 ? "LEDGER_STATE_MISSING_NO_RESET" : `LEDGER_READ_${response.status}`,
      source, approvedSha, mechanism };
    const item = await response.json();
    if (item.type !== "file" || item.path !== mechanism.state.path || item.encoding !== "base64" || typeof item.content !== "string")
      return { status: "blocked", code: "LEDGER_STATE_PROVENANCE_INVALID", source, approvedSha, mechanism };
    state = JSON.parse(Buffer.from(item.content, "base64").toString("utf8"));
  }
  return evaluateRuntimePublication({ source, approvedSha, commitAvailable, ledgerState: state });
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replaceAll("\\", "/").split("/").pop())) {
  const [source, approvedSha, ...flags] = process.argv.slice(2);
  try {
    const result = await preflightRuntimePublication({ source, approvedSha, token: process.env.GH_TOKEN,
      ledgerState: null });
    if (result.status === "review-required" && flags.includes("--reviewed-checkpoint"))
      Object.assign(result, evaluateRuntimePublication({ source, approvedSha, commitAvailable: true,
        ledgerState: result.mechanism.state.kind === "daily-ledger" ? undefined : null, reviewedCheckpoint: true }));
    console.log(JSON.stringify(result, null, 2));
    if (result.status === "blocked" || result.status === "transition-required" || result.status === "review-required") process.exitCode = 2;
  } catch (error) {
    console.error(/^[A-Z0-9_]+$/.test(error?.message || "") ? error.message : "RUNTIME_PUBLICATION_PREFLIGHT_FAILED");
    process.exitCode = 1;
  }
}
