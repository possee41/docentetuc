import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { d1BatchCheckpointArtifactName, findD1BatchCheckpoint, restoreD1BatchCheckpoint, sealD1BatchCheckpoint } from "./d1-batch-checkpoint.mjs";

const operationId = "synthetic-private-migration-v1";
const candidateSha = "a".repeat(40);
const token = "synthetic-private-turso-token-with-enough-entropy";
const repoRoot = resolve(fileURLToPath(new URL("..", import.meta.url)));

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "docentetuc-batch-checkpoint-"));
  const runnerTemp = join(root, "runner"), work = join(runnerTemp, "work");
  const upload = join(runnerTemp, "upload"), download = join(runnerTemp, "download"), restored = join(runnerTemp, "restored");
  await Promise.all([mkdir(work, { recursive: true }), mkdir(download, { recursive: true }), mkdir(restored, { recursive: true })]);
  const dataPath = join(work, "spool.sqlite"), ledgerPath = join(work, "ledger.sqlite");
  return { root, runnerTemp, work, upload, download, restored, dataPath, ledgerPath };
}

test("resumable spool checkpoints publish ciphertext only and restore byte-for-byte", async () => {
  const f = await fixture();
  try {
    const privateBytes = Buffer.from("synthetic-private-row:alice@example.invalid\n".repeat(80));
    const ledgerBytes = Buffer.from("checkpoint cursor and physical metering\n".repeat(20));
    await writeFile(f.dataPath, privateBytes, { mode: 0o600 });
    await writeFile(f.ledgerPath, ledgerBytes, { mode: 0o600 });
    const sealed = await sealD1BatchCheckpoint({ ...f, checkpointDir: f.upload, operationId, candidateSha, token, repoRoot, status: "paused" });
    assert.equal(sealed.plaintextIncluded, false);
    assert.equal(sealed.artifactName, d1BatchCheckpointArtifactName(operationId, candidateSha));
    for (const name of ["spool.sqlite.enc", "ledger.sqlite.enc", "checkpoint.json"]) {
      const content = await readFile(join(f.upload, name));
      assert.equal(content.includes(Buffer.from("alice@example.invalid")), false);
    }
    const restored = await restoreD1BatchCheckpoint({ ...f, checkpointDir: f.upload,
      dataPath: join(f.restored, "spool.sqlite"), ledgerPath: join(f.restored, "ledger.sqlite"),
      operationId, candidateSha, token, repoRoot });
    assert.deepEqual(restored, { state: "paused", restoredFiles: 2, plaintextIncludedInArtifact: false });
    assert.deepEqual(await readFile(join(f.restored, "spool.sqlite")), privateBytes);
    assert.deepEqual(await readFile(join(f.restored, "ledger.sqlite")), ledgerBytes);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("checkpoint identity, key changes, and tampering fail closed", async () => {
  const f = await fixture();
  try {
    await writeFile(f.dataPath, "private spool", { mode: 0o600 });
    await writeFile(f.ledgerPath, "private ledger", { mode: 0o600 });
    await sealD1BatchCheckpoint({ ...f, checkpointDir: f.upload, operationId, candidateSha, token, repoRoot, status: "complete" });
    await assert.rejects(restoreD1BatchCheckpoint({ ...f, checkpointDir: f.upload, dataPath: join(f.restored, "wrong.sqlite"),
      ledgerPath: join(f.restored, "wrong-ledger.sqlite"), operationId, candidateSha: "b".repeat(40), token, repoRoot }),
    /D1_BATCH_CHECKPOINT_IDENTITY_MISMATCH/);
    await assert.rejects(restoreD1BatchCheckpoint({ ...f, checkpointDir: f.upload, dataPath: join(f.restored, "wrong.sqlite"),
      ledgerPath: join(f.restored, "wrong-ledger.sqlite"), operationId, candidateSha, token: `${token}-rotated`, repoRoot }),
    /D1_BATCH_CHECKPOINT_AUTHENTICATION_FAILED/);
    const encrypted = join(f.upload, "spool.sqlite.enc");
    const bytes = await readFile(encrypted);
    bytes[bytes.length - 20] ^= 0xff;
    await writeFile(encrypted, bytes);
    await assert.rejects(restoreD1BatchCheckpoint({ ...f, checkpointDir: f.upload, dataPath: join(f.restored, "tampered.sqlite"),
      ledgerPath: join(f.restored, "tampered-ledger.sqlite"), operationId, candidateSha, token, repoRoot }),
    /D1_BATCH_CHECKPOINT_AUTHENTICATION_FAILED/);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test("checkpoint lookup chooses the newest non-expired artifact from the exact branch and SHA", async () => {
  const calls = [];
  const fetcher = async (url, init) => {
    calls.push({ url: String(url), auth: init.headers.Authorization });
    return Response.json({ total_count: 4, artifacts: [
      { id: 1, name: d1BatchCheckpointArtifactName(operationId, candidateSha), expired: true, created_at: "2026-12-06T10:00:00Z",
        workflow_run: { id: 100, head_branch: "candidate/turso-stage7-consolidated-20261202", head_sha: candidateSha } },
      { id: 2, name: d1BatchCheckpointArtifactName(operationId, candidateSha), expired: false, created_at: "2026-12-06T09:00:00Z",
        workflow_run: { id: 101, head_branch: "candidate/turso-stage7-consolidated-20261202", head_sha: candidateSha } },
      { id: 3, name: d1BatchCheckpointArtifactName(operationId, candidateSha), expired: false, created_at: "2026-12-06T11:00:00Z",
        workflow_run: { id: 102, head_branch: "candidate/turso-stage7-consolidated-20261202", head_sha: "c".repeat(40) } },
      { id: 4, name: d1BatchCheckpointArtifactName(operationId, candidateSha), expired: false, created_at: "2026-12-06T08:00:00Z",
        workflow_run: { id: 103, head_branch: "other-branch", head_sha: candidateSha } },
    ] });
  };
  const found = await findD1BatchCheckpoint({ repo: "possee41/docentetuc", operationId, candidateSha,
    ref: "refs/heads/candidate/turso-stage7-consolidated-20261202", token: "synthetic-gh-token", currentRunId: "999", fetcher });
  assert.equal(found.found, true);
  assert.equal(found.runId, "101");
  assert.equal(JSON.stringify(found).includes("synthetic-gh-token"), false);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].auth, "Bearer synthetic-gh-token");
});
