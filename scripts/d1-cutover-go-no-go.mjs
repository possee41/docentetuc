import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { D1_TRANSITION_WORKERS } from "./d1-transition-manifest.mjs";
import { isTursoFreePlan } from "./turso-plan.mjs";

const required = [
  ["approval.humanApproved", true],
  ["approval.authorityChangeApproved", true],
  ["migration.complete", true],
  ["integrity.countsMatch", true],
  ["integrity.hashesMatch", true],
  ["integrity.foreignKeysValid", true],
  ["sessions.usersAccountsAndSessionsMatch", true],
  ["sessions.activeSessionProbePassed", true],
  ["privacy.publicStoreIsolated", true],
];

function at(object, path) {
  return path.split(".").reduce((value, key) => value && typeof value === "object" ? value[key] : undefined, object);
}

function containsSensitiveEvidence(value) {
  if (Array.isArray(value)) return value.some(containsSensitiveEvidence);
  if (!value || typeof value !== "object") return false;
  return Object.entries(value).some(([key, child]) =>
    /(token|secret|password|cookie|authorization|database.?url|email|session.?id|user.?id|private.?key|dump|sql)/i.test(key)
      || containsSensitiveEvidence(child));
}

function tursoAttestationReasons(attestation, freeze, now) {
  const reasons = [];
  if (!attestation || attestation.provider !== "turso") return ["TURSO_ATTESTATION_MISSING"];
  const identity = freeze?.[0];
  if (!identity || attestation.operationId !== identity.operationId ||
      attestation.candidateSha !== identity.candidateSha || String(attestation.runId) !== String(identity.runId) ||
      Number(attestation.runAttempt) !== Number(identity.runAttempt) ||
      attestation.repository !== identity.repository || attestation.ref !== identity.ref) {
    reasons.push("TURSO_ATTESTATION_IDENTITY_MISMATCH");
  }
  const observedAt = Date.parse(attestation.observedAt || "");
  if (!Number.isFinite(observedAt) || observedAt > now + 30_000 || now - observedAt > 10 * 60_000) {
    reasons.push("TURSO_ATTESTATION_STALE");
  }
  if (attestation.decision !== "allow") reasons.push("TURSO_GUARD_DENIED");

  const maxPercent = Number(attestation.maxPercent);
  const metricNames = ["rows_read", "rows_written", "storage_bytes", "bytes_synced"];
  const metrics = attestation.metrics;
  const metricsValid = Array.isArray(metrics) && metrics.length === metricNames.length &&
    new Set(metrics.map(metric => metric?.name)).size === metricNames.length &&
    metricNames.every(name => metrics.some(metric => metric?.name === name)) &&
    metrics.every(metric => {
      const { used, reserved, projectedUsed, limit, remaining } = metric || {};
      const projectedPercent = Number(metric?.projectedPercent ?? metric?.percent);
      return [used, reserved, projectedUsed, limit, remaining].every(Number.isSafeInteger) &&
        used >= 0 && reserved >= 0 && limit > 0 && projectedUsed === used + reserved &&
        remaining === limit - projectedUsed && Number.isFinite(projectedPercent) &&
        projectedPercent >= 0 && projectedPercent < maxPercent;
    });
  if (attestation.organization !== "possee41" || attestation.scope !== "organization" ||
      attestation.organizationBudgetEnforced !== true || attestation.freePlanConfirmed !== true ||
      !isTursoFreePlan(attestation.plan) || attestation.overages !== false ||
      !Number.isFinite(maxPercent) || maxPercent <= 0 || maxPercent > 75 || !metricsValid ||
      attestation.migrationReservationPrepared !== true || attestation.migrationReservationCovered !== true) {
    reasons.push("TURSO_BUDGET_NOT_VERIFIED");
  }
  return reasons;
}

export function evaluateD1TursoCutover(evidence) {
  const reasons = [];
  if (!evidence || evidence.schemaVersion !== 1) reasons.push("EVIDENCE_SCHEMA_UNSUPPORTED");
  if (containsSensitiveEvidence(evidence)) reasons.push("EVIDENCE_NOT_SANITIZED");
  if (!new Set(["d1-to-turso", "turso-to-d1"]).has(evidence?.direction)) reasons.push("DIRECTION_INVALID");
  const expected = evidence?.direction === "d1-to-turso"
    ? ["d1", "turso"] : ["turso", "d1"];
  if (evidence?.authorityBefore !== expected[0] || evidence?.authorityAfter !== expected[1]) reasons.push("AUTHORITY_SEQUENCE_INVALID");
  for (const [path, value] of required) if (at(evidence, path) !== value) reasons.push(`CHECK_FAILED_${path.replaceAll(".", "_").toUpperCase()}`);
  const sourceFingerprint = evidence?.migration?.sourceFingerprintSha256;
  const snapshotFingerprint = evidence?.migration?.snapshotFingerprintSha256;
  if (!/^[a-f0-9]{64}$/.test(sourceFingerprint || "") ||
      !/^[a-f0-9]{64}$/.test(snapshotFingerprint || "") || sourceFingerprint !== snapshotFingerprint) {
    reasons.push("SNAPSHOT_SOURCE_FINGERPRINT_MISMATCH");
  }
  const freeze = evidence?.writers?.freezeAttestations;
  const budgetRequirements = evidence?.direction === "d1-to-turso"
    ? [["preflight.tursoAttestation", null]]
    : [["preflight.pairVerified", true], ["preflight.fresh", true], ["preflight.freePlanConfirmed", true],
      ["preflight.overagesDisabled", true], ["preflight.withinReservedBudget", true]];
  for (const [path, value] of budgetRequirements) {
    if (path === "preflight.tursoAttestation") {
      reasons.push(...tursoAttestationReasons(at(evidence, path), freeze, Date.now()));
      continue;
    }
    if (at(evidence, path) !== value) reasons.push(`CHECK_FAILED_${path.replaceAll(".", "_").toUpperCase()}`);
  }

  const stages = evidence?.direction === "turso-to-d1"
    ? ["before-export", "before-reverse-reconciliation"] : ["before-export", "before-reconciliation"];
  const expectedWorkers = D1_TRANSITION_WORKERS;
  if (!Array.isArray(freeze) || freeze.length !== stages.length || freeze.some((proof, index) => {
    const names = (proof?.workers || []).map(worker => worker.name).sort();
    const checkedAt = Date.parse(proof?.checkedAt);
    return proof?.stage !== stages[index] || proof.freezeVerified !== true || proof.githubFreeze !== true || proof.enabledAutomationFlags !== 0 || proof.otherActiveRuns !== 0 ||
      !/^\d+$/.test(String(proof.runId || "")) || !/^[a-f0-9]{40}$/.test(proof.candidateSha || "") || !/^[A-Za-z0-9:_-]{6,100}$/.test(proof.operationId || "") ||
      !Number.isFinite(checkedAt) || checkedAt > Date.now() + 30_000 || index === stages.length - 1 && Date.now() - checkedAt > 5 * 60_000 || proof.workers?.length !== expectedWorkers.length ||
      names.join("|") !== [...expectedWorkers].sort().join("|") || proof.workers.some(worker => worker.maintenanceMode !== true);
  }) || freeze?.length === stages.length && (Date.parse(freeze[1].checkedAt) < Date.parse(freeze[0].checkedAt) ||
    freeze[0].runId !== freeze[1].runId || freeze[0].candidateSha !== freeze[1].candidateSha || freeze[0].operationId !== freeze[1].operationId))
    reasons.push("WRITER_FREEZE_NOT_VERIFIED_DURING_OPERATION");

  if (evidence?.direction === "turso-to-d1") {
    const count = evidence?.postCutoverWrites?.count;
    if (evidence?.postCutoverWrites?.known !== true || !Number.isSafeInteger(count) || count < 0) {
      reasons.push("POST_CUTOVER_WRITES_UNKNOWN");
    } else if (count > 0) {
      for (const key of ["complete", "conflictFree", "hashesMatch", "sessionsMatch"])
        if (evidence?.reverseSync?.[key] !== true) reasons.push(`REVERSE_SYNC_NOT_VERIFIED_${key.toUpperCase()}`);
    }
  }

  return { decision: reasons.length === 0 ? "GO" : "NO-GO", direction: evidence?.direction || null,
    reasons: [...new Set(reasons)].sort(), evidenceContainsCredentials: false };
}

async function main() {
  const path = process.argv[2];
  if (!path || path.startsWith("-")) {
    process.stdout.write(`${JSON.stringify({ decision: "NO-GO", direction: null,
      reasons: ["SANITIZED_EVIDENCE_FILE_REQUIRED"], evidenceContainsCredentials: false })}\n`);
    process.exitCode = 2;
    return;
  }
  try {
    const evidence = JSON.parse(await readFile(path, "utf8"));
    const result = evaluateD1TursoCutover(evidence);
    process.stdout.write(`${JSON.stringify(result)}\n`);
    if (result.decision !== "GO") process.exitCode = 1;
  } catch {
    process.stdout.write(`${JSON.stringify({ decision: "NO-GO", direction: null,
      reasons: ["SANITIZED_EVIDENCE_INVALID"], evidenceContainsCredentials: false })}\n`);
    process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) await main();
