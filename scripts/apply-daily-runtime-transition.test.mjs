import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createDailyGitStore, initialDailyState, sealDailyState } from "./daily-sync-state-legacy.mjs";
import { prepareDailyRuntimeTransition } from "./prepare-daily-runtime-transition.mjs";

const script = fileURLToPath(new URL("./apply-daily-runtime-transition.mjs", import.meta.url));
const run = (args, env = { PATH: process.env.PATH }) =>
  spawnSync(process.execPath, ["--experimental-strip-types", script, ...args], { encoding: "utf8", timeout: 10000, env });

const oldSha = "a".repeat(40), newSha = "b".repeat(40), hash = "c".repeat(64);
const blob = content => createHash("sha1").update(`blob ${Buffer.byteLength(content)}\0`).update(content).digest("hex");

test("el aplicador de transición falla cerrado sin token, acción o fuente válida", () => {
  assert.equal(run(["apply", "sime", "a".repeat(40), "b".repeat(40), "/tmp/x.json"], { PATH: process.env.PATH }).stderr.trim(),
    "DAILY_TRANSITION_INPUT_REQUIRED");
  assert.equal(run(["apply", "juntas", "a".repeat(40), "b".repeat(40), "/tmp/x.json"],
    { PATH: process.env.PATH, GH_TOKEN: "synthetic" }).stderr.trim(), "DAILY_TRANSITION_SOURCE_INVALID");
  assert.equal(run(["noop"], { PATH: process.env.PATH, GH_TOKEN: "synthetic" }).stderr.trim(),
    "DAILY_TRANSITION_INPUT_REQUIRED");
});

test("una transición revisada se guarda con CAS y conserva cola y confirmados", async () => {
  const seed = initialDailyState("sime", oldSha, "production");
  const before = sealDailyState({ ...seed.data, generation: 7, confirmed: { old: hash },
    queue: { pending: { id: "pending", contentHash: hash } }, pending: 1 });
  const proposal = prepareDailyRuntimeTransition(before, "sime", oldSha, newSha);
  const previous = { revision: blob(JSON.stringify(before) + "\n"), state: before };
  const expected = JSON.stringify(proposal) + "\n";
  let putBody;
  const fetcher = async (_url, init = {}) => {
    assert.equal(init.method, "PUT");
    putBody = JSON.parse(init.body);
    return Response.json({ content: { sha: blob(expected) } });
  };
  const store = createDailyGitStore({ source: "sime", codeSha: oldSha, environment: "production",
    token: "synthetic", fetcher });
  const saved = await store.saveTransition(previous, proposal);
  assert.deepEqual(saved.state.data.queue, before.data.queue);
  assert.deepEqual(saved.state.data.confirmed, before.data.confirmed);
  assert.equal(saved.state.data.codeSha, newSha);
  assert.equal(saved.revision, blob(expected));
  assert.equal(putBody.sha, previous.revision);
  assert.equal(Buffer.from(putBody.content, "base64").toString("utf8"), expected);
  await assert.rejects(store.save(previous, proposal), /DAILY_STATE_INVALID/);
});

test("una transición no enlazada al ledger anterior se rechaza", async () => {
  const seed = initialDailyState("cenet", oldSha, "production");
  const before = sealDailyState({ ...seed.data, generation: 3 });
  const proposal = prepareDailyRuntimeTransition(before, "cenet", oldSha, newSha);
  const unlinked = sealDailyState({ ...proposal.data, runtimeTransitions: [] });
  const previous = { revision: blob(JSON.stringify(before) + "\n"), state: before };
  const store = createDailyGitStore({ source: "cenet", codeSha: oldSha, environment: "production",
    token: "synthetic", fetcher: async () => { throw Error("MUST_NOT_WRITE"); } });
  await assert.rejects(store.saveTransition(previous, unlinked), /DAILY_STATE_TRANSITION_INVALID/);
});
