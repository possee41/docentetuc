import assert from "node:assert/strict";
import test from "node:test";
import { probeHaltEvidence } from "./reconcile-daily-halt-cli.mjs";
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
