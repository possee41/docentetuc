import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { resolve } from "node:path";

const arg = key => {
  const index = process.argv.indexOf(key);
  return index < 0 ? "" : process.argv[index + 1] || "";
};

export async function createUnavailableProviderAttestation({
  provider,
  reason,
  output,
  env = process.env,
  now = () => new Date().toISOString(),
} = {}) {
  const operationId = env.OPERATION_ID || "";
  const candidateSha = env.CANDIDATE_SHA || "";
  if (!["cloudflare", "turso"].includes(provider) || !output ||
      !/^[A-Z0-9_:-]{3,100}$/.test(reason || "") ||
      !/^[A-Za-z0-9:_-]{6,100}$/.test(operationId) ||
      !/^[a-f0-9]{40}$/.test(candidateSha) ||
      (env.GITHUB_SHA && env.GITHUB_SHA !== candidateSha)) {
    throw new Error("PREFLIGHT_UNAVAILABLE_ATTESTATION_ARGUMENTS_INVALID");
  }
  const observedAt = now();
  if (!Number.isFinite(Date.parse(observedAt))) throw new Error("PREFLIGHT_REPORT_TIMESTAMP_INVALID");
  const attestation = {
    provider,
    operationId,
    candidateSha,
    runId: env.GITHUB_RUN_ID || "",
    runAttempt: Number(env.GITHUB_RUN_ATTEMPT || 0),
    repository: env.GITHUB_REPOSITORY || "",
    ref: env.GITHUB_REF || "",
    observedAt: new Date(observedAt).toISOString(),
    decision: "deny",
    unavailableReason: reason,
    credentialValuesIncluded: false,
  };
  await writeFile(output, `${JSON.stringify(attestation, null, 2)}\n`, { mode: 0o600 });
  return attestation;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const attestation = await createUnavailableProviderAttestation({
      provider: arg("--provider"),
      reason: arg("--reason"),
      output: arg("--output"),
    });
    process.stdout.write(`${JSON.stringify({
      provider: attestation.provider,
      decision: attestation.decision,
      unavailableReason: attestation.unavailableReason,
      credentialValuesIncluded: false,
    })}\n`);
  } catch (error) {
    process.stderr.write(`${/^[A-Z0-9_:-]{1,100}$/.test(error?.message || "")
      ? error.message : "PREFLIGHT_UNAVAILABLE_ATTESTATION_FAILED"}\n`);
    process.exitCode = 1;
  }
}
