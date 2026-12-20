import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createDailyGitStore, initialDailyState, sealDailyState } from "./daily-sync-state.mjs";

const sha = "a".repeat(40);
const revision = content => createHash("sha1").update(`blob ${Buffer.byteLength(content)}\0`).update(content).digest("hex");

for (const committed of [true, false]) {
  test(`a 5xx state write is confirmed by read only (committed=${committed})`, async () => {
    const oldState = initialDailyState("sime", sha, "production");
    const oldContent = JSON.stringify(oldState) + "\n";
    const nextState = sealDailyState({ ...oldState.data, generation: 1 });
    let saved = oldContent, writes = 0, reads = 0;
    const fetcher = async (_url, init) => {
      if (init.method === "PUT") {
        writes++;
        if (committed) saved = Buffer.from(JSON.parse(init.body).content, "base64").toString();
        return new Response(null, { status: 503 });
      }
      reads++;
      return Response.json({ sha: revision(saved), path: "sime.json", type: "file",
        size: Buffer.byteLength(saved), encoding: "base64", content: Buffer.from(saved).toString("base64") });
    };
    const store = createDailyGitStore({ source: "sime", codeSha: sha, environment: "production", token: "synthetic", fetcher });
    const previous = { state: oldState, revision: revision(oldContent) };
    if (committed) assert.equal((await store.save(previous, nextState)).state.data.generation, 1);
    else await assert.rejects(store.save(previous, nextState), /DAILY_STATE_WRITE_UNCERTAIN/);
    assert.equal(writes, 1);
    assert.equal(reads, 1);
  });
}
