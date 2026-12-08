import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { spawnSync } from "node:child_process";
import { recordD1Receipt, verifyFreshD1BatchBudget } from "./run-d1-batch-extraction.mjs";

test("batch execution and unknown recovery reject reruns before accessing D1", () => {
  for (const command of ["--execute", "--resolve-unknown"]) {
    const result = spawnSync(process.execPath, ["scripts/run-d1-batch-extraction.mjs", command], {
      env: { ...process.env, D1_TURSO_EXECUTE: "true", D1_BATCH_EXTRACTION_APPROVED: "true",
        D1_TURSO_MIGRATION_FREEZE: "true", GITHUB_RUN_ATTEMPT: "2" }, encoding: "utf8",
    });
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /D1_BATCH_FIRST_ATTEMPT_REQUIRED/);
  }
});

test("unknown D1 outcomes preserve observed metrics and label the remaining allowance as estimated", async () => {
  const directory = await mkdtemp(join(tmpdir(), "docentetuc-d1-receipt-"));
  const path = join(directory, "receipt.json");
  try {
    await recordD1Receipt(path, { runId: "123", operationId: "synthetic-operation", rowsRead: 1_000, rowsWritten: 0,
      responseBytes: 90_000, requests: 3, status: "unknown", meteringComplete: false,
      estimatedRowsRead: 99_000, estimatedResponseBytes: 12_000_000 });
    const receipt = JSON.parse(await readFile(path, "utf8"));
    assert.equal(receipt.meteringComplete, false);
    assert.equal(receipt.unknownOutcome, true);
    assert.equal(receipt.rowsRead, 1_000);
    assert.equal(receipt.estimatedRowsRead, 99_000);
    assert.equal(receipt.d1ResponseBytes, 90_000);
    assert.equal(receipt.privateRowsIncluded, false);
    assert.equal(JSON.stringify(receipt).includes("synthetic-operation"), false);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("receipt writer rejects invented estimates on a metered result", async () => {
  const directory = await mkdtemp(join(tmpdir(), "docentetuc-d1-receipt-"));
  try {
    await assert.rejects(recordD1Receipt(join(directory, "receipt.json"), { runId: "123", operationId: "synthetic-operation",
      rowsRead: 1, rowsWritten: 0, responseBytes: 10, requests: 1, status: "paused", meteringComplete: true,
      estimatedRowsRead: 1 }), /D1_BATCH_RECEIPT_INVALID/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("cada página de extracción exige una atestación Cloudflare vigente y ligada a la operación", async () => {
  const directory = await mkdtemp(join(tmpdir(), "docentetuc-d1-budget-"));
  const path = join(directory, "attestation.json");
  const checkedAt = Date.parse("2026-12-07T12:00:00.000Z");
  const operationId = "migration-budget-test";
  const candidateSha = "a".repeat(40);
  try {
    await writeFile(path, JSON.stringify({
      provider: "cloudflare", decision: "allow", d1BudgetOk: true,
      candidateSha, sourceSha: candidateSha, operationId, repository: "possee41/docentetuc",
      ref: "refs/heads/candidate/turso-stage7-consolidated-20261202",
      d1Day: "2026-12-07", runRowsRead: 100_000, d1PriorRowsRead: 0, d1PriorRowsWritten: 0,
      observedAt: new Date(checkedAt).toISOString(),
    }));
    const firstPage = await verifyFreshD1BatchBudget({ path, operationId, candidateSha, runRowsRead: 100_000, now: checkedAt + 30_000 });
    assert.equal(firstPage.decision, "allow");
    await assert.rejects(verifyFreshD1BatchBudget({
      path, operationId, candidateSha, runRowsRead: 100_000, now: checkedAt + 10 * 60_000 + 1,
    }), /D1_BATCH_PROOF_STALE_OR_MISMATCHED/);
    await assert.rejects(verifyFreshD1BatchBudget({
      path, operationId: "another-operation", candidateSha, runRowsRead: 100_000, now: checkedAt + 30_000,
    }), /D1_BATCH_PROOF_STALE_OR_MISMATCHED/);
    await assert.rejects(verifyFreshD1BatchBudget({
      path, operationId, candidateSha, runRowsRead: 100_001, now: checkedAt + 30_000,
    }), /D1_BATCH_CLOUDFLARE_BUDGET_NOT_APPROVED/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
