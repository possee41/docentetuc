import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { summarizeD1TursoDiagnostic } from "./summarize-d1-turso-diagnostic.mjs";

test("summary preserves ANALYTICS_NO_DATA as unknown and never establishes a strict freeze", async t => {
  const reportDir = await mkdtemp(join(tmpdir(), "d1-turso-summary-"));
  t.after(() => rm(reportDir, { recursive: true, force: true }));
  await writeFile(join(reportDir, "cloudflare-usage.json"), JSON.stringify({
    generatedAt: "2026-12-08T01:00:00.000Z",
    utcDayStart: "2026-12-08T00:00:00.000Z",
    safeToStart: false,
    d1: {
      reason: "ANALYTICS_NO_DATA",
      groups: null,
      rowsRead: null,
      rowsWritten: null,
      readHeadroom: null,
      writeHeadroom: null,
    },
    diagnostics: { dailyByDatabase: { status: "OK", rows: [] } },
  }));
  const report = await summarizeD1TursoDiagnostic({
    reportDir,
    now: Date.parse("2026-12-08T01:01:00.000Z"),
    env: {
      OPERATION_ID: "d1-turso-diagnose-123456",
      GITHUB_SHA: "a".repeat(40),
      GITHUB_RUN_ID: "123456",
      GITHUB_REPOSITORY: "possee41/docentetuc",
      GITHUB_REF: "refs/heads/candidate/turso-stage7-consolidated-20261202",
      D1_TURSO_MIGRATION_FREEZE: "true",
    },
  });
  assert.equal(report.budgets.cloudflare.d1Reason, "ANALYTICS_NO_DATA");
  assert.equal(report.budgets.cloudflare.d1RowsRead, null);
  assert.equal(report.budgets.cloudflare.d1ReadHeadroom, null);
  assert.deepEqual(report.budgets.cloudflare.historicalD1Days, { status: "NO_DATA", rows: null });
  assert.equal(report.workers.strictFreeze.verified, false);
  assert.equal(report.workers.strictFreeze.effective, null);
  assert.equal(report.readiness.readyForReview, false);
  assert.equal(report.readiness.decision, "DIAGNOSTIC_ONLY_NO_MIGRATION_AUTHORIZATION");
  assert.equal(report.execution.databaseMutationAttempted, false);
});
