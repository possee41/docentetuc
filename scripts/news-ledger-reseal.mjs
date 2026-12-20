// Preserves the production News ledger while changing the approved runtime SHA.
// Dry-run by default; --apply writes once through the GitHub Contents API.
// Usage: GH_TOKEN=... node --experimental-strip-types scripts/news-ledger-reseal.mjs <newSha> <previousSha> [--apply]
import { createHash } from "node:crypto";
import { sealDailyState } from "./daily-sync-state.mjs";

const repository = "possee41/docentetuc";
const branch = "daily-state-production-news";
const path = "news.json";
const newSha = process.argv[2];
const previousSha = process.argv[3];
const apply = process.argv.includes("--apply");
const token = process.env.GH_TOKEN || "";

if (!/^[a-f0-9]{40}$/.test(newSha ?? "")) throw new Error("NEW_SHA_INVALID");
if (!/^[a-f0-9]{40}$/.test(previousSha ?? "")) throw new Error("PREVIOUS_SHA_REQUIRED");
if (!token) throw new Error("GH_TOKEN_REQUIRED");
const headers = { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "docentetuc-news-ledger" };
const api = `https://api.github.com/repos/${repository}/contents/${path}`;

const current = await fetch(`${api}?ref=${branch}`, { headers });
if (!current.ok) throw new Error(`LEDGER_READ_${current.status}`);
const remote = await current.json();
const state = JSON.parse(Buffer.from(remote.content, "base64").toString("utf8"));
const digest = createHash("sha256").update(JSON.stringify(state?.data)).digest("hex");
if (state?.sha256 !== digest) throw new Error("LEDGER_INTEGRITY_MISMATCH");
if (state?.data?.environment !== "production" || state?.data?.source !== "news") throw new Error("LEDGER_ENVIRONMENT_MISMATCH");
if (state.data.codeSha !== previousSha) throw new Error("LEDGER_PREVIOUS_SHA_MISMATCH");
if (state.data.halted || state.data.inFlight) throw new Error("LEDGER_REQUIRES_REVIEW");
if (state.data.owner !== null || state.data.expiresAt !== null) throw new Error("LEDGER_HAS_OWNER");
if (!Number.isSafeInteger(state.data.generation) || !Number.isSafeInteger(state.data.pending) ||
    typeof state.data.confirmed !== "object" || Array.isArray(state.data.confirmed) ||
    typeof state.data.queue !== "object" || Array.isArray(state.data.queue)) throw new Error("LEDGER_SHAPE_INVALID");
if (state.data.codeSha === newSha) {
  console.log(JSON.stringify({ changed: false, branch, codeSha: newSha, generation: state.data.generation }));
  process.exit(0);
}

const sealed = sealDailyState({ ...state.data, codeSha: newSha });
const result = { branch, previousCodeSha: state.data.codeSha, codeSha: newSha, generation: sealed.data.generation,
  pending: sealed.data.pending, confirmed: Object.keys(sealed.data.confirmed ?? {}).length,
  queue: Object.keys(sealed.data.queue ?? {}).length };
if (!apply) {
  console.log(JSON.stringify({ ...result, applied: false, hint: "add --apply" }, null, 2));
  process.exit(0);
}

const updated = await fetch(api, { method: "PUT", headers: { ...headers, "Content-Type": "application/json" },
  body: JSON.stringify({ message: `Reseal News production ledger for ${newSha.slice(0, 12)}`,
    content: Buffer.from(JSON.stringify(sealed)).toString("base64"), branch, sha: remote.sha }) });
if (!updated.ok) throw new Error(`LEDGER_WRITE_${updated.status}`);
const commit = await updated.json();
console.log(JSON.stringify({ ...result, applied: true, commit: commit.commit?.sha ?? null }, null, 2));
