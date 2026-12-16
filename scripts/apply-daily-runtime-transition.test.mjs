import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { createDailyGitStore, initialDailyState, sealDailyState } from "./daily-sync-state-legacy.mjs";
import { prepareDailyRuntimeTransition } from "./prepare-daily-runtime-transition.mjs";

const script = fileURLToPath(new URL("./apply-daily-runtime-transition.mjs", import.meta.url));
const oldSha = "a".repeat(40), newSha = "b".repeat(40), token = "synthetic-github-token";
const run = (args, env = { PATH: process.env.PATH }) =>
  spawnSync(process.execPath, ["--experimental-strip-types", script, ...args], { encoding: "utf8", timeout: 10000, env });

test("el aplicador de transición falla cerrado sin token, acción o fuente válida", () => {
  assert.equal(run(["apply", "sime", "a".repeat(40), "b".repeat(40), "/tmp/x.json"], { PATH: process.env.PATH }).stderr.trim(),
    "DAILY_TRANSITION_INPUT_REQUIRED");
  assert.equal(run(["apply", "juntas", "a".repeat(40), "b".repeat(40), "/tmp/x.json"],
    { PATH: process.env.PATH, GH_TOKEN: "synthetic" }).stderr.trim(), "DAILY_TRANSITION_SOURCE_INVALID");
  assert.equal(run(["noop"], { PATH: process.env.PATH, GH_TOKEN: "synthetic" }).stderr.trim(),
    "DAILY_TRANSITION_INPUT_REQUIRED");
});

test("el guardado de transición valida previo con oldSha, propuesta con newSha y confirma por CAS", async () => {
  const source = "sime", branch = `daily-state-production-${source}`, path = `${source}.json`;
  let stored = `${JSON.stringify(initialDailyState(source, oldSha, "production"))}\n`;
  const blob = bytes => createHash("sha1").update(`blob ${Buffer.byteLength(bytes)}\0`).update(bytes).digest("hex");
  let revision = blob(stored);
  let writes = 0;
  const fetcher = async (url, init = {}) => {
    if (!String(url).endsWith(`/contents/${path}?ref=${branch}`) && init.method !== "PUT") throw Error("UNEXPECTED_REQUEST");
    if (init.method === "PUT") {
      const body = JSON.parse(String(init.body));
      assert.equal(body.branch, branch);
      if (body.sha !== revision) return Response.json({ message: "conflict" }, { status: 409 });
      stored = Buffer.from(body.content, "base64").toString("utf8");
      revision = blob(stored); writes++;
      return Response.json({ content: { sha: revision } });
    }
    const content = Buffer.from(stored, "utf8");
    return Response.json({ type: "file", path, size: content.length, encoding: "base64", sha: revision, content: content.toString("base64") });
  };
  const oldStore = createDailyGitStore({ source, codeSha: oldSha, environment: "production", token, fetcher });
  const previous = await oldStore.load();
  const proposal = prepareDailyRuntimeTransition(previous.state, source, oldSha, newSha);
  await assert.rejects(oldStore.save(previous, proposal), /DAILY_STATE_INVALID/);
  assert.equal(writes, 0);
  const nextStore = createDailyGitStore({ source, codeSha: newSha, environment: "production", token, fetcher });
  const saved = await nextStore.save(previous, proposal, { previousCodeSha: oldSha });
  assert.equal(saved.state.data.codeSha, newSha);
  assert.equal(saved.state.data.generation, 1);
  assert.equal(saved.state.data.pending, 0);
  assert.equal(saved.state.data.halted, false);
  assert.equal(saved.state.data.runtimeTransitions.length, 1);
  assert.equal(saved.state.data.runtimeTransitions[0].previousCodeSha, oldSha);
  assert.equal(writes, 1);
  // Un segundo guardado con la misma revisión previa no puede duplicar la transición.
  await assert.rejects(nextStore.save(previous, proposal, { previousCodeSha: oldSha }), /DAILY_STATE/);
  assert.equal(writes, 1);
  // El CAS ante un conflicto real no escribe ni inventa confirmación.
  const other = createDailyGitStore({ source, codeSha: newSha, environment: "production", token, fetcher: async () => Response.json({}, { status: 409 }) });
  await assert.rejects(other.save(saved, sealDailyState({ ...saved.state.data, generation: 2 }), { previousCodeSha: newSha }), /DAILY_STATE_CONFLICT/);
  assert.equal(writes, 1);
});
