import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { probeHaltEvidence } from "./reconcile-daily-halt-cli.mjs";
import { createDailyGitStore, initialDailyState, sealDailyState } from "./daily-sync-state-legacy.mjs";
import { prepareDailyHaltReconciliation } from "./reconcile-daily-halt.mjs";
import { TURSO_PRODUCTION_TARGETS } from "../workers/turso-target-identity.mjs";

const blob = content => createHash("sha1").update(`blob ${Buffer.byteLength(content)}\0`).update(content).digest("hex");

const host = TURSO_PRODUCTION_TARGETS.private.host;
const original = { ...process.env };

function restore() { for (const key of ["TURSO_PRIVATE_DATABASE_URL", "TURSO_PRIVATE_AUTH_TOKEN"])
  if (original[key] === undefined) delete process.env[key]; else process.env[key] = original[key]; }

test("la sonda de evidencia es de solo lectura y falla cerrada ante host ajeno", async () => {
  process.env.TURSO_PRIVATE_DATABASE_URL = "libsql://evil.example";
  process.env.TURSO_PRIVATE_AUTH_TOKEN = "s".repeat(32);
  await assert.rejects(probeHaltEvidence({ fetcher: async () => { throw Error("MUST_NOT_FETCH"); } }),
    /TURSO_PROBE_TARGET_MISMATCH/);
  restore();
});

test("la sonda envía una única consulta de conteo y valida la respuesta", async () => {
  process.env.TURSO_PRIVATE_DATABASE_URL = `libsql://${host}`;
  process.env.TURSO_PRIVATE_AUTH_TOKEN = "s".repeat(32);
  let calls = 0;
  const evidence = await probeHaltEvidence({ now: new Date("2026-12-11T12:00:00Z"), fetcher: async (url, init) => {
    calls++;
    assert.equal(new URL(url).hostname, host);
    assert.equal(new URL(url).pathname, "/v2/pipeline");
    const body = JSON.parse(init.body);
    assert.equal(body.requests[0].stmt.sql, "SELECT COUNT(*) AS n FROM import_gate_lease");
    return Response.json({ results: [{ type: "ok", response: { type: "execute",
      result: { rows: [[{ type: "integer", value: "0" }]] } } }] });
  } });
  assert.equal(calls, 1);
  assert.equal(evidence.leaseCount, 0);
  assert.equal(evidence.readOnly, true);
  assert.equal(evidence.databaseId, TURSO_PRODUCTION_TARGETS.private.id);
  restore();
  await assert.rejects(probeHaltEvidence({}), /CREDENTIALS_MISSING/);
});

test("una reconciliación revisada se guarda con el estado actual y el SHA nuevo", async () => {
  const oldSha = "a".repeat(40), newSha = "b".repeat(40);
  const prior = initialDailyState("infd", oldSha, "production");
  const current = sealDailyState({ ...prior.data, generation: 1, halted: true });
  const target = TURSO_PRODUCTION_TARGETS.private;
  const evidence = { checkedAt: "2026-12-11T12:00:00Z", readOnly: true, databaseId: target.id,
    databaseName: target.name, leaseCount: 0, identity: { id: target.id, name: target.name, host: target.host } };
  const proposal = prepareDailyHaltReconciliation({ previous: prior, current, source: "infd",
    oldSha, newSha, evidence, now: new Date("2026-12-11T12:01:00Z") });
  const previous = { revision: blob(JSON.stringify(current) + "\n"), state: current };
  const expected = JSON.stringify(proposal) + "\n";
  let putBody;
  const store = createDailyGitStore({ source: "infd", codeSha: oldSha, environment: "production",
    token: "synthetic", fetcher: async (_url, init = {}) => {
      assert.equal(init.method, "PUT");
      putBody = JSON.parse(init.body);
      return Response.json({ content: { sha: blob(expected) } });
    } });
  const saved = await store.saveTransition(previous, proposal);
  assert.equal(saved.state.data.halted, false);
  assert.equal(saved.state.data.codeSha, newSha);
  assert.equal(saved.state.data.generation, 2);
  assert.equal(putBody.sha, previous.revision);
  assert.equal(Buffer.from(putBody.content, "base64").toString("utf8"), expected);
});
