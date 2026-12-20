import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { chmod, lstat, mkdir, open, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { basename, dirname, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const fail = code => { throw new Error(code); };
const MAGIC = Buffer.from("D1SPOOL1");
const HEADER_BYTES = MAGIC.length + 12 + 8;
const FILES = [{ name: "spool.sqlite", encrypted: "spool.sqlite.enc" },
  { name: "ledger.sqlite", encrypted: "ledger.sqlite.enc" }];
const inside = (root, path) => {
  const rel = relative(resolve(root), resolve(path));
  return rel === "" || rel !== ".." && !rel.startsWith(`..${sep}`) && !/^[A-Za-z]:/.test(rel) && !rel.startsWith(sep);
};
const operationHash = operationId => createHash("sha256").update(operationId).digest("hex").slice(0, 20);
const validIdentity = (operationId, candidateSha) => /^[A-Za-z0-9:_-]{6,100}$/.test(operationId || "") && /^[a-f0-9]{40}$/.test(candidateSha || "");

export function d1BatchCheckpointArtifactName(operationId, candidateSha) {
  if (!validIdentity(operationId, candidateSha)) fail("D1_BATCH_CHECKPOINT_IDENTITY_INVALID");
  return `d1-batch-${operationHash(operationId)}-${candidateSha.slice(0, 12)}`;
}

function keyFromSecret(token, operationId, candidateSha) {
  if (typeof token !== "string" || token.length < 32 || !validIdentity(operationId, candidateSha))
    fail("D1_BATCH_CHECKPOINT_KEY_UNAVAILABLE");
  return Buffer.from(hkdfSync("sha256", Buffer.from(token), Buffer.from("docentetuc-d1-batch-checkpoint-v1"),
    Buffer.from(`${operationId}\n${candidateSha}`), 32));
}

function assertPrivatePath(path, root, repoRoot) {
  const absolute = resolve(path || "");
  if (!path || !root || !inside(root, absolute) || resolve(root) === absolute || !repoRoot || inside(repoRoot, absolute))
    fail("D1_BATCH_CHECKPOINT_PATH_INVALID");
  return absolute;
}

async function privateDirectory(path, root, repoRoot) {
  const absolute = assertPrivatePath(path, root, repoRoot);
  await mkdir(absolute, { recursive: true, mode: 0o700 });
  const info = await lstat(absolute);
  if (!info.isDirectory() || info.isSymbolicLink()) fail("D1_BATCH_CHECKPOINT_PATH_INVALID");
  if (process.platform !== "win32") await chmod(absolute, 0o700);
  return absolute;
}

function aad(operationId, candidateSha, logicalName, size) {
  return Buffer.from(`DocenteTuc D1 batch spool v1\n${operationId}\n${candidateSha}\n${logicalName}\n${size}`);
}

async function encryptFile(sourcePath, destinationPath, logicalName, key, operationId, candidateSha, maxFileBytes) {
  const source = await lstat(sourcePath);
  if (!source.isFile() || source.isSymbolicLink() || !Number.isSafeInteger(source.size) || source.size < 1 || source.size > maxFileBytes)
    fail("D1_BATCH_CHECKPOINT_INPUT_INVALID");
  const iv = randomBytes(12), cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad(operationId, candidateSha, logicalName, source.size));
  const header = Buffer.alloc(HEADER_BYTES);
  MAGIC.copy(header, 0);
  iv.copy(header, MAGIC.length);
  header.writeBigUInt64BE(BigInt(source.size), MAGIC.length + iv.length);
  const temporary = `${destinationPath}.${process.pid}.tmp`;
  const handle = await open(temporary, "wx", 0o600);
  try { await handle.writeFile(header); await handle.sync(); }
  finally { await handle.close(); }
  try {
    await pipeline(createReadStream(sourcePath), cipher, createWriteStream(temporary, { flags: "a", mode: 0o600 }));
    const trailer = await open(temporary, "a", 0o600);
    try { await trailer.writeFile(cipher.getAuthTag()); await trailer.sync(); }
    finally { await trailer.close(); }
    if (process.platform !== "win32") await chmod(temporary, 0o600);
    await rename(temporary, destinationPath);
    return { name: basename(destinationPath), bytes: (await stat(destinationPath)).size };
  } catch (error) {
    await rm(temporary, { force: true });
    throw error;
  }
}

async function decryptFile(sourcePath, destinationPath, logicalName, key, operationId, candidateSha, maxFileBytes) {
  const encrypted = await lstat(sourcePath);
  if (!encrypted.isFile() || encrypted.isSymbolicLink() || encrypted.size < HEADER_BYTES + 17)
    fail("D1_BATCH_CHECKPOINT_ENVELOPE_INVALID");
  const handle = await open(sourcePath, "r");
  const header = Buffer.alloc(HEADER_BYTES), tag = Buffer.alloc(16);
  try {
    if ((await handle.read(header, 0, HEADER_BYTES, 0)).bytesRead !== HEADER_BYTES ||
        (await handle.read(tag, 0, tag.length, encrypted.size - tag.length)).bytesRead !== tag.length) fail("D1_BATCH_CHECKPOINT_ENVELOPE_INVALID");
  } finally { await handle.close(); }
  if (!header.subarray(0, MAGIC.length).equals(MAGIC)) fail("D1_BATCH_CHECKPOINT_ENVELOPE_INVALID");
  const size = Number(header.readBigUInt64BE(MAGIC.length + 12));
  if (!Number.isSafeInteger(size) || size < 1 || size > maxFileBytes || encrypted.size !== HEADER_BYTES + size + tag.length)
    fail("D1_BATCH_CHECKPOINT_ENVELOPE_INVALID");
  const iv = header.subarray(MAGIC.length, MAGIC.length + 12), decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAAD(aad(operationId, candidateSha, logicalName, size));
  decipher.setAuthTag(tag);
  const temporary = `${destinationPath}.${process.pid}.tmp`;
  try {
    await pipeline(createReadStream(sourcePath, { start: HEADER_BYTES, end: HEADER_BYTES + size - 1 }), decipher,
      createWriteStream(temporary, { flags: "wx", mode: 0o600 }));
    if (process.platform !== "win32") await chmod(temporary, 0o600);
    await rename(temporary, destinationPath);
    return size;
  } catch {
    await rm(temporary, { force: true });
    fail("D1_BATCH_CHECKPOINT_AUTHENTICATION_FAILED");
  }
}

export async function sealD1BatchCheckpoint({ dataPath, ledgerPath, checkpointDir, operationId, candidateSha,
  token, runnerTemp, repoRoot, maxFileBytes = 1_000_000_000, status = "paused" }) {
  if (!validIdentity(operationId, candidateSha) || !Number.isSafeInteger(maxFileBytes) || maxFileBytes < 1 ||
      !["paused", "complete", "unknown"].includes(status)) fail("D1_BATCH_CHECKPOINT_CONFIG_INVALID");
  const root = await privateDirectory(checkpointDir, runnerTemp, repoRoot);
  const safeDataPath = assertPrivatePath(dataPath, runnerTemp, repoRoot), safeLedgerPath = assertPrivatePath(ledgerPath, runnerTemp, repoRoot);
  if (safeDataPath === safeLedgerPath) fail("D1_BATCH_CHECKPOINT_PATH_INVALID");
  const key = keyFromSecret(token, operationId, candidateSha);
  try {
    const encryptedFiles = [];
    for (const [index, file] of FILES.entries()) {
      encryptedFiles.push(await encryptFile(resolve(index === 0 ? safeDataPath : safeLedgerPath), resolve(root, file.encrypted), file.name,
        key, operationId, candidateSha, maxFileBytes));
    }
    const manifest = { version: 1, operationHash: operationHash(operationId), candidateSha,
      state: status, createdAt: new Date().toISOString(), files: encryptedFiles };
    const tempManifest = resolve(root, "checkpoint.json.tmp"), manifestPath = resolve(root, "checkpoint.json");
    await writeFile(tempManifest, `${JSON.stringify(manifest)}\n`, { flag: "w", mode: 0o600 });
    await rename(tempManifest, manifestPath);
    return { artifactName: d1BatchCheckpointArtifactName(operationId, candidateSha), state: status,
      encryptedFiles: encryptedFiles.length, plaintextIncluded: false };
  } finally { key.fill(0); }
}

export async function restoreD1BatchCheckpoint({ checkpointDir, dataPath, ledgerPath, operationId, candidateSha,
  token, runnerTemp, repoRoot, maxFileBytes = 1_000_000_000 }) {
  if (!validIdentity(operationId, candidateSha) || !Number.isSafeInteger(maxFileBytes) || maxFileBytes < 1)
    fail("D1_BATCH_CHECKPOINT_CONFIG_INVALID");
  const bundle = assertPrivatePath(checkpointDir, runnerTemp, repoRoot);
  const bundleInfo = await lstat(bundle);
  if (!bundleInfo.isDirectory() || bundleInfo.isSymbolicLink()) fail("D1_BATCH_CHECKPOINT_PATH_INVALID");
  const outputParent = await privateDirectory(dirname(resolve(dataPath || "")), runnerTemp, repoRoot);
  if (dirname(resolve(dataPath)) !== outputParent || dirname(resolve(ledgerPath)) !== outputParent || resolve(dataPath) === resolve(ledgerPath))
    fail("D1_BATCH_CHECKPOINT_PATH_INVALID");
  const entries = await readdir(bundle);
  if (entries.length !== 3 || entries.some(name => !new Set(["checkpoint.json", ...FILES.map(file => file.encrypted)]).has(name)))
    fail("D1_BATCH_CHECKPOINT_ENVELOPE_INVALID");
  const manifest = JSON.parse(await readFile(resolve(bundle, "checkpoint.json"), "utf8"));
  if (manifest.version !== 1 || manifest.operationHash !== operationHash(operationId) || manifest.candidateSha !== candidateSha ||
      !["paused", "complete", "unknown"].includes(manifest.state) || !Array.isArray(manifest.files) || manifest.files.length !== FILES.length ||
      manifest.files.some((item, index) => item.name !== FILES[index].encrypted || !Number.isSafeInteger(item.bytes) || item.bytes < HEADER_BYTES + 17))
    fail("D1_BATCH_CHECKPOINT_IDENTITY_MISMATCH");
  for (const file of FILES) {
    const info = await lstat(resolve(bundle, file.encrypted));
    const expected = manifest.files.find(item => item.name === file.encrypted);
    if (!info.isFile() || info.isSymbolicLink() || info.size !== expected.bytes) fail("D1_BATCH_CHECKPOINT_ENVELOPE_INVALID");
  }
  const existing = await Promise.all([dataPath, ledgerPath].map(async path => {
    try { await lstat(path); return true; } catch (error) { if (error.code === "ENOENT") return false; throw error; }
  }));
  if (existing.some(Boolean)) fail("D1_BATCH_CHECKPOINT_OUTPUT_EXISTS");
  const key = keyFromSecret(token, operationId, candidateSha);
  const restored = [];
  try {
    for (const [index, file] of FILES.entries()) {
      const output = resolve(index === 0 ? dataPath : ledgerPath);
      await decryptFile(resolve(bundle, file.encrypted), output, file.name, key, operationId, candidateSha, maxFileBytes);
      restored.push(output);
    }
    return { state: manifest.state, restoredFiles: restored.length, plaintextIncludedInArtifact: false };
  } catch (error) {
    await Promise.all(restored.map(path => rm(path, { force: true })));
    throw error;
  } finally { key.fill(0); }
}

export async function findD1BatchCheckpoint({ repo, operationId, candidateSha, ref, token, currentRunId,
  fetcher = fetch, apiUrl = "https://api.github.com" }) {
  const artifactName = d1BatchCheckpointArtifactName(operationId, candidateSha);
  if (!/^[-A-Za-z0-9_.]+\/[A-Za-z0-9_.-]+$/.test(repo || "") || !token ||
      !/^refs\/heads\/[A-Za-z0-9._/-]+$/.test(ref || "") || !/^\d+$/.test(currentRunId || "")) fail("D1_BATCH_CHECKPOINT_LOOKUP_CONFIG_INVALID");
  const branch = ref.slice("refs/heads/".length), matches = [];
  for (let page = 1; page <= 100; page++) {
    let response, body;
    try {
      response = await fetcher(`${apiUrl}/repos/${repo}/actions/artifacts?per_page=100&page=${page}`, {
        headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
        signal: AbortSignal.timeout(15_000),
      });
      body = await response.json();
    } catch { fail("D1_BATCH_CHECKPOINT_LOOKUP_FAILED"); }
    if (!response.ok || !Number.isSafeInteger(body?.total_count) || !Array.isArray(body?.artifacts)) fail("D1_BATCH_CHECKPOINT_LOOKUP_FAILED");
    for (const artifact of body.artifacts) {
      const run = artifact.workflow_run;
      if (artifact.name === artifactName && artifact.expired !== true && String(run?.id || "") !== currentRunId &&
          run?.head_sha === candidateSha && run?.head_branch === branch) matches.push(artifact);
    }
    if (body.artifacts.length < 100 || page * 100 >= body.total_count) break;
    if (page === 100) fail("D1_BATCH_CHECKPOINT_LOOKUP_LIMIT");
  }
  matches.sort((a, b) => Date.parse(b.created_at || 0) - Date.parse(a.created_at || 0));
  const artifact = matches[0];
  return artifact ? { found: true, runId: String(artifact.workflow_run.id), artifactId: String(artifact.id), artifactName,
    state: "checkpoint" } : { found: false, runId: "", artifactId: "", artifactName, state: "new-operation" };
}

async function writeOutputs(values, path = process.env.GITHUB_OUTPUT) {
  if (!path) return;
  const output = Object.entries(values).map(([key, value]) => {
    if (!/^[a-z_]+$/.test(key) || !/^[A-Za-z0-9_.:-]*$/.test(String(value))) fail("D1_BATCH_CHECKPOINT_OUTPUT_INVALID");
    return `${key}=${value}`;
  }).join("\n") + "\n";
  await writeFile(path, output, { flag: "a", mode: 0o600 });
}

async function main() {
  const command = process.argv[2];
  const env = process.env, operationId = env.OPERATION_ID, candidateSha = env.CANDIDATE_SHA;
  const repoRoot = resolve(env.GITHUB_WORKSPACE || process.cwd()), runnerTemp = resolve(env.RUNNER_TEMP || "");
  if (command === "--find") {
    const result = await findD1BatchCheckpoint({ repo: env.GITHUB_REPOSITORY, operationId, candidateSha,
      ref: env.GITHUB_REF, token: env.GH_TOKEN, currentRunId: env.GITHUB_RUN_ID, apiUrl: env.GITHUB_API_URL || "https://api.github.com" });
    await writeOutputs({ found: String(result.found), run_id: result.runId, artifact_name: result.artifactName });
    process.stdout.write(`${JSON.stringify({ found: result.found, artifactName: result.artifactName, state: result.state })}\n`);
    return;
  }
  const common = { operationId, candidateSha, token: env.TURSO_PRIVATE_AUTH_TOKEN, runnerTemp, repoRoot,
    maxFileBytes: Number(env.D1_BATCH_CHECKPOINT_MAX_FILE_BYTES || 1_000_000_000) };
  if (command === "--seal") {
    const result = await sealD1BatchCheckpoint({ ...common, dataPath: env.D1_BATCH_OUTPUT_FILE,
      ledgerPath: env.D1_BATCH_LEDGER_PATH, checkpointDir: env.D1_BATCH_CHECKPOINT_DIR, status: env.D1_BATCH_CHECKPOINT_STATE || "paused" });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }
  if (command === "--restore") {
    const result = await restoreD1BatchCheckpoint({ ...common, checkpointDir: env.D1_BATCH_CHECKPOINT_DOWNLOAD_DIR,
      dataPath: env.D1_BATCH_OUTPUT_FILE, ledgerPath: env.D1_BATCH_LEDGER_PATH });
    await writeOutputs({ restored_state: result.state });
    process.stdout.write(`${JSON.stringify(result)}\n`);
    return;
  }
  fail("D1_BATCH_CHECKPOINT_COMMAND_INVALID");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { await main(); }
  catch (error) {
    process.stderr.write(`${/^[A-Z0-9_:-]{1,120}$/.test(error?.message || "") ? error.message : "D1_BATCH_CHECKPOINT_FAILED"}\n`);
    process.exitCode = 1;
  }
}
