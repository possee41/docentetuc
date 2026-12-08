import test from "node:test";
import assert from "node:assert/strict";
import { verifyProviderPreflightPair } from "./verify-provider-preflight-pair.mjs";

const operationId = "migration:catalog:sime:2026-12-02";
const candidateSha = "a".repeat(40);
const now = Date.parse("2026-12-02T12:00:00.000Z");
const common = { operationId, candidateSha, runId: "123456", repository: "possee41/docentetuc",
  ref: "refs/heads/feat/turso-secondary-db", observedAt: new Date(now - 30_000).toISOString(), decision: "allow" };
const cloudflare = { ...common, provider: "cloudflare", safeToStart: true, d1BudgetOk: true,
  d1ActivityAgeMs: 3 * 60 * 60_000, d1UnobservedIntervals: 12, d1TrailingUnobservedIntervals: 12, d1GapBudgetApplied: true,
  d1GapReserveRowsRead: 625_008, d1GapReserveRowsWritten: 12_504, d1MaximumUnobservedGapMs: 6 * 60 * 60_000,
  d1QueryCompletedAt: new Date(now - 30_000).toISOString(), workersBudgetOk: true, storageStatus: "OK",
  runRowsRead:100_000,readHeadroom:100_000 };
const turso = { ...common, provider: "turso", organization: "possee41", scope: "organization", plan: "free", organizationBudgetEnforced: true,
  freePlanConfirmed: true, overages: false, maxPercent: 75,
  metrics: ["rows_read", "rows_written", "storage", "bytes_synced"].map(name => ({ name, percent: 10 })) };
const verify = (cf = cloudflare, ts = turso, extra = {}) => verifyProviderPreflightPair({
  cloudflare: cf, turso: ts, operationId, candidateSha, runId: "123456", repository: "possee41/docentetuc",
  ref: common.ref, now, expectedD1RunRowsRead:100_000, ...extra,
});

test("accepts two fresh allow attestations bound to one operation and workflow run", () => {
  assert.deepEqual(verify().failures, []);
  assert.equal(verify().ok, true);
});

test("accepts Turso's starter label when the Free tier is confirmed", () => {
  assert.equal(verify(cloudflare, { ...turso, plan: "starter" }).ok, true);
});

test("rejects mismatched operation identity and stale evidence", () => {
  assert.ok(verify(cloudflare, { ...turso, operationId: "other-operation" }).failures.includes("TURSO_ATTESTATION_MISMATCH"));
  assert.ok(verify(cloudflare, { ...turso, observedAt: new Date(now - 11 * 60_000).toISOString() }).failures.includes("TURSO_ATTESTATION_STALE"));
});

test("rejects a denied provider or a Cloudflare budget without complete gap accounting", () => {
  assert.ok(verify(cloudflare, { ...turso, decision: "deny" }).failures.includes("TURSO_GUARD_DENIED"));
  assert.ok(verify({ ...cloudflare, d1GapBudgetApplied: false }).failures.includes("CLOUDFLARE_BUDGET_INVALID"));
  assert.ok(verify({ ...cloudflare, d1GapReserveRowsRead: 1 }).failures.includes("CLOUDFLARE_BUDGET_INVALID"));
  assert.ok(verify({ ...cloudflare, d1QueryCompletedAt: new Date(now - 11 * 60_000).toISOString() }).failures.includes("CLOUDFLARE_BUDGET_INVALID"));
  assert.ok(verify({ ...cloudflare, safeToStart: false }).failures.includes("CLOUDFLARE_BUDGET_INVALID"));
});

test("rejects a paired report that does not reserve the exact physical D1 run allowance",()=>{
  assert.ok(verify({...cloudflare,runRowsRead:99_999}).failures.includes("CLOUDFLARE_RUN_RESERVATION_INVALID"));
  assert.ok(verify(cloudflare,turso,{expectedD1RunRowsRead:750_000}).failures.includes("CLOUDFLARE_RUN_RESERVATION_INVALID"));
  assert.ok(verify({...cloudflare,readHeadroom:0}).failures.includes("CLOUDFLARE_BUDGET_INVALID"));
});

test("rejects non-free Turso budget, missing metrics, and invalid run identity", () => {
  assert.ok(verify(cloudflare, { ...turso, overages: true }).failures.includes("TURSO_BUDGET_INVALID"));
  assert.ok(verify(cloudflare, { ...turso, metrics: [] }).failures.includes("TURSO_BUDGET_INVALID"));
  assert.ok(verify(cloudflare, turso, { runId: "" }).failures.includes("OPERATION_IDENTITY_INVALID"));
});
