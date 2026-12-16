// Read-only evidence probe and explicit CAS apply for INFoD/CeNET ledgers.
// `probe` only reads Turso. `apply` writes one reviewed ledger commit.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createDailyGitStore } from "./daily-sync-state-legacy.mjs";
import { prepareDailyHaltReconciliation } from "./reconcile-daily-halt.mjs";
import { TURSO_PRODUCTION_TARGETS } from "../workers/turso-target-identity.mjs";

const privateTarget = TURSO_PRODUCTION_TARGETS.private;

export async function probeHaltEvidence({ fetcher = fetch, now = new Date() } = {}) {
  const url = process.env.TURSO_PRIVATE_DATABASE_URL?.trim();
  const token = process.env.TURSO_PRIVATE_AUTH_TOKEN?.trim();
  if (!url || !token) throw Error("TURSO_PROBE_CREDENTIALS_MISSING");
  // The probe is read-only and pins the expected production host before sending
  // the token, so credentials cannot be replayed against another database.
  let host;
  try { host = new URL(url.replace(/^libsql:/, "https:")).hostname; } catch { throw Error("TURSO_PROBE_URL_INVALID"); }
  if (host !== privateTarget.host) throw Error("TURSO_PROBE_TARGET_MISMATCH");
  const response = await fetcher(`${url.replace(/^libsql:/, "https:").replace(/\/$/, "")}/v2/pipeline`, {
    method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ requests: [
      { type: "execute", stmt: { sql: "SELECT COUNT(*) AS n FROM import_gate_lease" } },
      { type: "close" },
    ] }), redirect: "error", signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw Error(`TURSO_PROBE_HTTP_${response.status}`);
  const payload = await response.json();
  const result = payload?.results?.[0];
  if (result?.type !== "ok" || result?.response?.type !== "execute") throw Error("TURSO_PROBE_RESPONSE_INVALID");
  const value = result.response.result?.rows?.[0]?.[0]?.value;
  if (!/^\d+$/.test(value ?? "")) throw Error("TURSO_PROBE_COUNT_INVALID");
  return { checkedAt: now.toISOString(), readOnly: true, databaseId: privateTarget.id,
    databaseName: privateTarget.name, leaseCount: Number(value),
    identity: { id: privateTarget.id, name: privateTarget.name, host: privateTarget.host } };
}

export async function applyHaltReconciliation({ source, oldSha, newSha, prior, evidence, token, fetcher, now = new Date() }) {
  if (!token) throw Error("RECONCILE_APPLY_INPUT_REQUIRED");
  const oldStore = createDailyGitStore({ source, codeSha: oldSha, environment: "production", token, fetcher });
  const nextStore = createDailyGitStore({ source, codeSha: newSha, environment: "production", token, fetcher });
  const loaded = await oldStore.load();
  // `loaded` is the Git CAS envelope; the reconciler validates the sealed state.
  const proposal = prepareDailyHaltReconciliation({ previous: prior, current: loaded.state, source, oldSha, newSha, evidence, now });
  // Validación explícita: estado actual con oldSha, propuesta reconciliada
  // con newSha y relectura CAS posterior con newSha. No se omite ninguna.
  const saved = await nextStore.save(loaded, proposal, { previousCodeSha: oldSha });
  return { proposal, saved };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // probe <output> | apply <source> <oldSha> <newSha> <priorLedger> <evidence> <output>
  const [mode, ...args] = process.argv.slice(2);
  try {
    if (mode === "probe") {
      const [output] = args;
      if (!output) throw Error("RECONCILE_OUTPUT_REQUIRED");
      const evidence = await probeHaltEvidence();
      writeFileSync(output, JSON.stringify(evidence) + "\n", { flag: "wx" });
      console.log(JSON.stringify({ localOnly: true, evidence: output, leaseCount: evidence.leaseCount }));
    } else if (mode === "apply") {
      const [source, oldSha, newSha, priorPath, evidencePath, output] = args;
      if (!process.env.GH_TOKEN || !source || !oldSha || !newSha || !priorPath || !evidencePath || !output)
        throw Error("RECONCILE_APPLY_INPUT_REQUIRED");
      const prior = JSON.parse(readFileSync(priorPath, "utf8"));
      const evidence = JSON.parse(readFileSync(evidencePath, "utf8"));
      const { proposal, saved } = await applyHaltReconciliation({ source, oldSha, newSha, prior, evidence,
        token: process.env.GH_TOKEN });
      writeFileSync(output, JSON.stringify(proposal) + "\n", { flag: "wx" });
      console.log(JSON.stringify({ applied: true, source, generation: saved.state.data.generation, checksum: proposal.sha256 }));
    } else throw Error("RECONCILE_ACTION_INVALID");
  } catch (error) {
    console.error(/^[A-Z_0-9]+$/.test(error?.message ?? "") ? error.message : "RECONCILE_FAILED");
    process.exitCode = 1;
  }
}
