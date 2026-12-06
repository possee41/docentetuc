import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { recordD1Receipt } from "./run-d1-batch-extraction.mjs";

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
