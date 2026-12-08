import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import test from "node:test";
import { createUnavailableProviderAttestation } from "./create-provider-preflight-unavailable-attestation.mjs";

const creator = resolve("scripts/create-provider-preflight-attestation.mjs");
const sha = "a".repeat(40);
const commonEnv = {
  ...process.env,
  OPERATION_ID: "d1-turso-diagnose-123456",
  CANDIDATE_SHA: sha,
  GITHUB_SHA: sha,
  GITHUB_RUN_ID: "123456",
  GITHUB_RUN_ATTEMPT: "1",
  GITHUB_REPOSITORY: "possee41/docentetuc",
  GITHUB_REF: "refs/heads/candidate/turso-stage7-consolidated-20261202",
};

async function runCreator(t, provider, report, extraEnv = {}) {
  const dir = await mkdtemp(join(tmpdir(), "d1-turso-attestation-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const reportPath = join(dir, "report.json");
  const outputPath = join(dir, "attestation.json");
  await writeFile(reportPath, JSON.stringify(report));
  execFileSync(process.execPath, [
    creator, "--provider", provider, "--report", reportPath, "--output", outputPath,
  ], { env: { ...commonEnv, ...extraEnv }, stdio: "pipe" });
  return JSON.parse(await readFile(outputPath, "utf8"));
}

test("Cloudflare attestation denies when prior same-day usage reservation failed", async t => {
  const attestation = await runCreator(t, "cloudflare", {
    generatedAt: "2026-12-08T01:00:00.000Z",
    safeToStart: true,
    d1: { ok: true },
    workers: { budget: { ok: true } },
    limits: { policy: { d1: { maxUnobservedGapMs: 3600000 } } },
  }, {
    REQUIRE_CLOUDFLARE_PRIOR_RESERVATION: "true",
    CLOUDFLARE_PRIOR_RESERVATION_SETUP: "failure",
  });
  assert.equal(attestation.decision, "deny");
  assert.equal(attestation.priorUsageReservationPrepared, false);
});

test("Turso attestation requires all four full-migration reserves", async t => {
  const report = {
    checkedAt: "2026-12-08T01:00:00.000Z",
    organization: "possee41",
    scope: "organization",
    organizationBudgetEnforced: true,
    maxPercent: 75,
    subscription: { plan: "starter", freePlanConfirmed: true, overages: false },
    metrics: [
      { name: "rows_read", used: 100, reserved: 3_001_000, projectedUsed: 3_001_100, limit: 500_000_000, remaining: 496_998_900, projectedPercent: 1 },
      { name: "rows_written", used: 100, reserved: 1_501_000, projectedUsed: 1_501_100, limit: 10_000_000, remaining: 8_498_900, projectedPercent: 16 },
      { name: "storage_bytes", used: 100, reserved: 801_000_000, projectedUsed: 801_000_100, limit: 5_000_000_000, remaining: 4_198_999_900, projectedPercent: 17 },
      { name: "bytes_synced", used: 100, reserved: 801_000_000, projectedUsed: 801_000_100, limit: 3_000_000_000, remaining: 2_198_999_900, projectedPercent: 27 },
    ],
  };
  const attestation = await runCreator(t, "turso", report, {
    REQUIRE_TURSO_MIGRATION_RESERVATION: "true",
    TURSO_MIGRATION_RESERVATION_SETUP: "success",
    D1_TURSO_MAX_ROWS: "750000",
    D1_TURSO_MAX_BYTES: "200000000",
  });
  assert.equal(attestation.decision, "allow");
  assert.equal(attestation.migrationReservationPrepared, true);
  assert.equal(attestation.migrationReservationCovered, true);

  const denied = await runCreator(t, "turso", {
    ...report,
    metrics: report.metrics.map(metric => metric.name === "rows_read" ? { ...metric, reserved: 0 } : metric),
  }, {
    REQUIRE_TURSO_MIGRATION_RESERVATION: "true",
    TURSO_MIGRATION_RESERVATION_SETUP: "success",
    D1_TURSO_MAX_ROWS: "750000",
    D1_TURSO_MAX_BYTES: "200000000",
  });
  assert.equal(denied.decision, "deny");
  assert.equal(denied.migrationReservationCovered, false);

  const missingCaps = await runCreator(t, "turso", report, {
    REQUIRE_TURSO_MIGRATION_RESERVATION: "true",
    TURSO_MIGRATION_RESERVATION_SETUP: "success",
    D1_TURSO_MAX_ROWS: "",
    D1_TURSO_MAX_BYTES: "",
  });
  assert.equal(missingCaps.decision, "deny");
  assert.equal(missingCaps.migrationReservationCovered, false);
});

test("missing provider reports still produce identity-bound deny attestations without secrets", async t => {
  const dir = await mkdtemp(join(tmpdir(), "d1-turso-unavailable-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const output = join(dir, "cloudflare-attestation.json");
  const attestation = await createUnavailableProviderAttestation({
    provider: "cloudflare",
    reason: "CLOUDFLARE_REPORT_UNAVAILABLE",
    output,
    env: {
      OPERATION_ID: "d1-turso-diagnose-123456",
      CANDIDATE_SHA: sha,
      GITHUB_SHA: sha,
      GITHUB_RUN_ID: "123456",
      GITHUB_REPOSITORY: "possee41/docentetuc",
      GITHUB_REF: "refs/heads/candidate/turso-stage7-consolidated-20261202",
      CLOUDFLARE_API_TOKEN: "must-not-be-copied",
    },
  });
  assert.equal(attestation.decision, "deny");
  assert.equal(attestation.provider, "cloudflare");
  assert.equal(JSON.stringify(attestation).includes("must-not-be-copied"), false);
  assert.equal(JSON.stringify(JSON.parse(await readFile(output, "utf8"))).includes("must-not-be-copied"), false);
});
