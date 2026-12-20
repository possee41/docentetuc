import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { evaluateD1TursoCutover } from "./d1-cutover-go-no-go.mjs";
import { D1_TRANSITION_WORKERS } from "./d1-transition-manifest.mjs";

function evidence(direction = "d1-to-turso") {
  const workerNames = D1_TRANSITION_WORKERS;
  const start = Date.now();
  const runId = "47270000000";
  const candidateSha = "a".repeat(40);
  const operationId = "test-operation";
  const repository = "possee41/docentetuc";
  const ref = "refs/heads/candidate/turso-stage7-consolidated-20261202";
  const freeze = (stage, checkedAt) => ({ stage, freezeVerified: true, githubFreeze: true, enabledAutomationFlags: 0, otherActiveRuns: 0,
    runId, runAttempt: 1, repository, ref,
    candidateSha, operationId, checkedAt: new Date(checkedAt).toISOString(),
    workers: workerNames.map(name => ({ name, maintenanceMode: true })) });
  const tursoAttestation = {
    provider: "turso", decision: "allow", operationId, candidateSha, runId, runAttempt: 1, repository, ref,
    observedAt: new Date(start).toISOString(),
    organization: "possee41", scope: "organization", organizationBudgetEnforced: true, plan: "starter",
    freePlanConfirmed: true, overages: false, maxPercent: 75,
    migrationReservationPrepared: true, migrationReservationCovered: true,
    metrics: [
      ["rows_read", 100, 3001000, 500000000],
      ["rows_written", 100, 1501000, 10000000],
      ["storage_bytes", 100, 801000000, 5000000000],
      ["bytes_synced", 0, 801000000, 3000000000],
    ].map(([name, used, reserved, limit]) => ({
      name, used, reserved, projectedUsed: used + reserved, limit, remaining: limit - used - reserved,
      projectedPercent: ((used + reserved) / limit) * 100,
    })),
  };
  const preflight = {
    pairVerified: direction === "turso-to-d1",
    fresh: true,
    freePlanConfirmed: direction === "turso-to-d1",
    overagesDisabled: direction === "turso-to-d1",
    withinReservedBudget: direction === "turso-to-d1",
    tursoAttestation,
  };
  return {
    schemaVersion: 1,
    direction,
    authorityBefore: direction === "d1-to-turso" ? "d1" : "turso",
    authorityAfter: direction === "d1-to-turso" ? "turso" : "d1",
    preflight,
    approval: { humanApproved: true, authorityChangeApproved: true },
    writers: { freezeAttestations: [freeze("before-export", start),
      freeze(direction === "turso-to-d1" ? "before-reverse-reconciliation" : "before-reconciliation", start + 1_000)] },
    migration: { complete: true, sourceFingerprintSha256: "b".repeat(64), snapshotFingerprintSha256: "b".repeat(64) },
    integrity: { countsMatch: true, hashesMatch: true, foreignKeysValid: true },
    sessions: { usersAccountsAndSessionsMatch: true, activeSessionProbePassed: true },
    privacy: { publicStoreIsolated: true },
    postCutoverWrites: { known: true, count: 0 },
  };
}

test("el corte D1→Turso usa attestation Turso vinculada y no exige budget D1", () => {
  const migration = evidence();
  assert.deepEqual(evaluateD1TursoCutover(evidence()), {
    decision: "GO", direction: "d1-to-turso", reasons: [], evidenceContainsCredentials: false,
  });
  migration.preflight.pairVerified = false;
  migration.preflight.fresh = false;
  migration.preflight.freePlanConfirmed = false;
  migration.preflight.overagesDisabled = false;
  migration.preflight.withinReservedBudget = false;
  assert.deepEqual(evaluateD1TursoCutover(migration), {
    decision: "GO", direction: "d1-to-turso", reasons: [], evidenceContainsCredentials: false,
  });
  const incomplete = evidence();
  incomplete.sessions.activeSessionProbePassed = false;
  incomplete.preflight.tursoAttestation.metrics[0].projectedPercent = 75;
  assert.equal(evaluateD1TursoCutover(incomplete).decision, "NO-GO");
  assert.deepEqual(evaluateD1TursoCutover(incomplete).reasons, [
    "CHECK_FAILED_SESSIONS_ACTIVESESSIONPROBEPASSED", "TURSO_BUDGET_NOT_VERIFIED",
  ]);
});

test("Turso preflight must be fresh and tied to the same freeze run, candidate and operation", () => {
  const stale = evidence();
  stale.preflight.tursoAttestation.observedAt = new Date(Date.now() - 11 * 60_000).toISOString();
  assert.ok(evaluateD1TursoCutover(stale).reasons.includes("TURSO_ATTESTATION_STALE"));

  for (const [key, value] of [["runId", "47270000001"], ["runAttempt", 2],
    ["candidateSha", "c".repeat(40)], ["operationId", "another-operation"],
    ["repository", "another/repo"], ["ref", "refs/heads/main"]]) {
    const mismatched = evidence();
    mismatched.preflight.tursoAttestation[key] = value;
    assert.ok(evaluateD1TursoCutover(mismatched).reasons.includes("TURSO_ATTESTATION_IDENTITY_MISMATCH"), key);
  }

  const diagnosticOnly = evidence();
  diagnosticOnly.preflight.tursoAttestation = {
    available: true, checkedAt: new Date().toISOString(), scope: "organization", organizationBudgetEnforced: true,
    plan: "starter", freePlanConfirmed: true, overages: false, maxPercent: 75,
    metrics: evidence().preflight.tursoAttestation.metrics,
  };
  assert.ok(evaluateD1TursoCutover(diagnosticOnly).reasons.includes("TURSO_ATTESTATION_MISSING"));
});

test("el corte compara los fingerprints del ledger fuente y del snapshot exacto", () => {
  const incomplete = evidence();
  incomplete.migration.snapshotFingerprintSha256 = "c".repeat(64);
  assert.ok(evaluateD1TursoCutover(incomplete).reasons.includes("SNAPSHOT_SOURCE_FINGERPRINT_MISMATCH"));
  delete incomplete.migration.snapshotFingerprintSha256;
  assert.ok(evaluateD1TursoCutover(incomplete).reasons.includes("SNAPSHOT_SOURCE_FINGERPRINT_MISMATCH"));
});

test("el retorno a D1 conserva el preflight pareado que sí puede consumir D1", () => {
  const rollback = evidence("turso-to-d1");
  assert.equal(evaluateD1TursoCutover(rollback).decision, "GO");
  rollback.preflight.fresh = false;
  assert.ok(evaluateD1TursoCutover(rollback).reasons.includes("CHECK_FAILED_PREFLIGHT_FRESH"));
  rollback.preflight.fresh = true;
  rollback.preflight.pairVerified = false;
  assert.ok(evaluateD1TursoCutover(rollback).reasons.includes("CHECK_FAILED_PREFLIGHT_PAIRVERIFIED"));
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
