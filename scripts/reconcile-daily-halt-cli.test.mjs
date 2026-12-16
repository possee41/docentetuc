import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { applyHaltReconciliation, probeHaltEvidence } from "./reconcile-daily-halt-cli.mjs";
import { createDailyGitStore, initialDailyState, sealDailyState } from "./daily-sync-state-legacy.mjs";
import { prepareDailyHaltReconciliation } from "./reconcile-daily-halt.mjs";
import { TURSO_PRODUCTION_TARGETS } from "../workers/turso-target-identity.mjs";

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

test("el guardado de reconciliación valida oldSha/newSha y confirma el CAS", async () => {
  const oldSha = "a".repeat(40), newSha = "b".repeat(40), source = "infd";
  const branch = "daily-state-production-infd", path = "infd.json";
  const blob = content => createHash("sha1").update(`blob ${Buffer.byteLength(content)}\0`).update(content).digest("hex");
  const prior = initialDailyState(source, oldSha, "production");
  const current = sealDailyState({ ...prior.data, generation: 1, halted: true });
  let stored = `${JSON.stringify(current)}\n`, revision = blob(stored), writes = 0;
  const fetcher = async (url, init = {}) => {
    if (init.method === "PUT") {
      const body = JSON.parse(String(init.body));
      assert.equal(body.branch, branch);
      if (body.sha !== revision) return Response.json({ message: "conflict" }, { status: 409 });
      stored = Buffer.from(body.content, "base64").toString("utf8"); revision = blob(stored); writes++;
      return Response.json({ content: { sha: revision } });
    }
    assert.equal(String(url).endsWith(`/contents/${path}?ref=${branch}`), true);
    const bytes = Buffer.from(stored, "utf8");
    return Response.json({ type: "file", path, size: bytes.length, encoding: "base64", sha: revision, content: bytes.toString("base64") });
  };
  const target = TURSO_PRODUCTION_TARGETS.private;
  const evidence = { checkedAt: "2026-12-11T12:00:00Z", readOnly: true, databaseId: target.id,
    databaseName: target.name, leaseCount: 0, identity: { id: target.id, name: target.name, host: target.host } };
  const oldStore = createDailyGitStore({ source, codeSha: oldSha, environment: "production", token: "synthetic", fetcher });
  const loaded = await oldStore.load();
  const proposal = prepareDailyHaltReconciliation({ previous: prior, current: loaded.state, source,
    oldSha, newSha, evidence, now: new Date("2026-12-11T12:01:00Z") });
  await assert.rejects(oldStore.save(loaded, proposal), /DAILY_STATE_INVALID/);
  assert.equal(writes, 0);
  const nextStore = createDailyGitStore({ source, codeSha: newSha, environment: "production", token: "synthetic", fetcher });
  const saved = await nextStore.save(loaded, proposal, { previousCodeSha: oldSha });
  assert.equal(saved.state.data.halted, false);
  assert.equal(saved.state.data.codeSha, newSha);
  assert.equal(saved.state.data.generation, 2);
  assert.equal(writes, 1);
});

test("applyHaltReconciliation valida el estado sellado, aplica un único CAS y rechaza evidencia vencida", async () => {
  const oldSha = "c".repeat(40), newSha = "d".repeat(40), source = "infd";
  const branch = "daily-state-production-infd", path = "infd.json";
  const blob = content => createHash("sha1").update(`blob ${Buffer.byteLength(content)}\0`).update(content).digest("hex");
  const prior = initialDailyState(source, oldSha, "production");
  const current = sealDailyState({ ...prior.data, generation: 1, halted: true });
  let stored = `${JSON.stringify(current)}\n`, revision = blob(stored), writes = 0;
  const fetcher = async (url, init = {}) => {
    if (init.method === "PUT") {
      const body = JSON.parse(String(init.body));
      if (body.sha !== revision) return Response.json({ message: "conflict" }, { status: 409 });
      stored = Buffer.from(body.content, "base64").toString("utf8"); revision = blob(stored); writes++;
      return Response.json({ content: { sha: revision } });
    }
    assert.equal(String(url).endsWith(`/contents/${path}?ref=${branch}`), true);
    const bytes = Buffer.from(stored, "utf8");
    return Response.json({ type: "file", path, size: bytes.length, encoding: "base64", sha: revision, content: bytes.toString("base64") });
  };
  const target = TURSO_PRODUCTION_TARGETS.private;
  const evidence = { checkedAt: "2026-12-11T12:00:00Z", readOnly: true, databaseId: target.id,
    databaseName: target.name, leaseCount: 0, identity: { id: target.id, name: target.name, host: target.host } };
  await assert.rejects(applyHaltReconciliation({ source, oldSha, newSha, prior, evidence, token: "synthetic", fetcher,
    now: new Date("2026-12-11T12:31:00Z") }), /DAILY_HALT_RECONCILIATION_EVIDENCE_INVALID/);
  assert.equal(writes, 0);
  const { proposal, saved } = await applyHaltReconciliation({ source, oldSha, newSha, prior, evidence,
    token: "synthetic", fetcher, now: new Date("2026-12-11T12:01:00Z") });
  assert.equal(saved.state.data.halted, false);
  assert.equal(saved.state.data.codeSha, newSha);
  assert.equal(saved.state.data.generation, 2);
  assert.equal(proposal.sha256, saved.state.sha256);
  assert.equal(writes, 1);
});
