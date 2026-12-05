import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { evaluateD1TursoCutover } from "./d1-cutover-go-no-go.mjs";

function evidence(direction = "d1-to-turso") {
  const workerNames = ["docentetuc", "docentetuc-import-1-2", "docentetuc-juntas-1-2", "docentetuc-news-production-1-2", "docentetuc-notices-1-2"];
  const start = Date.now();
  const freeze = (stage, checkedAt) => ({ stage, freezeVerified: true, githubFreeze: true, enabledAutomationFlags: 0, otherActiveRuns: 0,
    runId: "47270000000", candidateSha: "a".repeat(40), operationId: "test-operation", checkedAt: new Date(checkedAt).toISOString(),
    workers: workerNames.map(name => ({ name, maintenanceMode: true })) });
  return {
    schemaVersion: 1,
    direction,
    authorityBefore: direction === "d1-to-turso" ? "d1" : "turso",
    authorityAfter: direction === "d1-to-turso" ? "turso" : "d1",
    preflight: { pairVerified: true, fresh: true, freePlanConfirmed: true, overagesDisabled: true, withinReservedBudget: true },
    approval: { humanApproved: true, authorityChangeApproved: true },
    writers: { freezeAttestations: [freeze("before-export", start),
      freeze(direction === "turso-to-d1" ? "before-reverse-reconciliation" : "before-reconciliation", start + 1_000)] },
    migration: { complete: true },
    integrity: { countsMatch: true, hashesMatch: true, foreignKeysValid: true },
    sessions: { usersAccountsAndSessionsMatch: true, activeSessionProbePassed: true },
    privacy: { publicStoreIsolated: true },
    postCutoverWrites: { known: true, count: 0 },
  };
}

test("GO exige preflight pareado, FREE, escritores pausados, integridad, sesiones y aislamiento", () => {
  assert.deepEqual(evaluateD1TursoCutover(evidence()), {
    decision: "GO", direction: "d1-to-turso", reasons: [], evidenceContainsCredentials: false,
  });
  const incomplete = evidence();
  incomplete.sessions.activeSessionProbePassed = false;
  incomplete.preflight.withinReservedBudget = false;
  assert.equal(evaluateD1TursoCutover(incomplete).decision, "NO-GO");
  assert.deepEqual(evaluateD1TursoCutover(incomplete).reasons, [
    "CHECK_FAILED_PREFLIGHT_WITHINRESERVEDBUDGET", "CHECK_FAILED_SESSIONS_ACTIVESESSIONPROBEPASSED",
  ]);
});

test("volver a D1 se permite sin escrituras posteriores solo con reconciliación exacta", () => {
  const rollback = evidence("turso-to-d1");
  rollback.integrity.hashesMatch = true;
  rollback.postCutoverWrites = { known: true, count: 0 };
  assert.equal(evaluateD1TursoCutover(rollback).decision, "GO");
  rollback.integrity.hashesMatch = false;
  assert.equal(evaluateD1TursoCutover(rollback).decision, "NO-GO");
});

test("escrituras aceptadas en Turso bloquean el retorno hasta reverse-sync y conciliación", () => {
  const rollback = evidence("turso-to-d1");
  rollback.postCutoverWrites = { known: true, count: 3 };
  assert.equal(evaluateD1TursoCutover(rollback).decision, "NO-GO");
  assert.ok(evaluateD1TursoCutover(rollback).reasons.includes("REVERSE_SYNC_NOT_VERIFIED_COMPLETE"));
  rollback.reverseSync = { complete: true, conflictFree: true, hashesMatch: true, sessionsMatch: true };
  assert.equal(evaluateD1TursoCutover(rollback).decision, "GO");
  rollback.postCutoverWrites.known = false;
  assert.equal(evaluateD1TursoCutover(rollback).decision, "NO-GO");
});

test("rechaza una autodeclaración sin atestaciones de congelamiento verificadas", () => {
  const candidate = evidence();
  candidate.writers = { paused: true };
  assert.ok(evaluateD1TursoCutover(candidate).reasons.includes("WRITER_FREEZE_NOT_VERIFIED_DURING_OPERATION"));
});

test("la aprobación de importación no sustituye la aprobación independiente de cambio de autoridad", () => {
  const candidate = evidence();
  candidate.approval.authorityChangeApproved = false;
  assert.ok(evaluateD1TursoCutover(candidate).reasons.includes("CHECK_FAILED_APPROVAL_AUTHORITYCHANGEAPPROVED"));
});

test("el CLI sin evidencia produce NO-GO sanitizado y no intenta conectarse", () => {
  const result = spawnSync(process.execPath, ["scripts/d1-cutover-go-no-go.mjs"], { encoding: "utf8" });
  assert.equal(result.status, 2);
  assert.deepEqual(JSON.parse(result.stdout), { decision: "NO-GO", direction: null,
    reasons: ["SANITIZED_EVIDENCE_FILE_REQUIRED"], evidenceContainsCredentials: false });
  assert.equal(result.stderr, "");
});

test("el CLI acepta un recibo sanitizado y rechaza claves de credenciales sin imprimir su contenido", async t => {
  const folder = await mkdtemp(join(tmpdir(), "d1-turso-gate-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const path = join(folder, "evidence.json");
  await writeFile(path, JSON.stringify(evidence()), { mode: 0o600 });
  const accepted = spawnSync(process.execPath, ["scripts/d1-cutover-go-no-go.mjs", path], { encoding: "utf8" });
  assert.equal(accepted.status, 0);
  assert.equal(JSON.parse(accepted.stdout).decision, "GO");
  const privateEvidence = { ...evidence(), accessToken: "must-never-be-echoed" };
  await writeFile(path, JSON.stringify(privateEvidence), { mode: 0o600 });
  const rejected = spawnSync(process.execPath, ["scripts/d1-cutover-go-no-go.mjs", path], { encoding: "utf8" });
  assert.equal(rejected.status, 1);
  assert.deepEqual(JSON.parse(rejected.stdout).reasons, ["EVIDENCE_NOT_SANITIZED"]);
  assert.doesNotMatch(rejected.stdout + rejected.stderr, /must-never-be-echoed/);
});
