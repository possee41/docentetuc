// Applies one reviewed runtime transition to a daily ledger via Compare-And-Swap.
// It never changes queue, confirmations, cursors or halt flags.
import { writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createDailyGitStore } from "./daily-sync-state-legacy.mjs";
import { prepareDailyRuntimeTransition } from "./prepare-daily-runtime-transition.mjs";

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // apply <source> <oldSha> <newSha> <output>
  const [mode, source, oldSha, newSha, output] = process.argv.slice(2);
  try {
    if (mode !== "apply" || !process.env.GH_TOKEN || !output) throw Error("DAILY_TRANSITION_INPUT_REQUIRED");
    if (!["sime", "infd", "cenet"].includes(source)) throw Error("DAILY_TRANSITION_SOURCE_INVALID");
    const store = createDailyGitStore({ source, codeSha: oldSha, environment: "production", token: process.env.GH_TOKEN });
    const previous = await store.load();
    // A suspended ledger must use the reconciliation CLI; this path never clears a halt.
    if (previous.state.data.halted) throw Error("DAILY_TRANSITION_HALT_REQUIRES_RECONCILIATION");
    const proposal = prepareDailyRuntimeTransition(previous.state, source, oldSha, newSha);
    const saved = await store.saveTransition(previous, proposal);
    writeFileSync(output, JSON.stringify(proposal) + "\n", { flag: "wx" });
    console.log(JSON.stringify({ applied: true, source, generation: saved.state.data.generation,
      pending: proposal.data.pending, checksum: proposal.sha256 }));
  } catch (error) {
    console.error(/^[A-Z_0-9]+$/.test(error?.message ?? "") ? error.message : "DAILY_TRANSITION_FAILED");
    process.exitCode = 1;
  }
}
