import { pathToFileURL } from "node:url";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createClient } from "@libsql/client";

const normalizeTarget = value => {
  try {
    const url = new URL(value);
    return `${url.protocol.toLowerCase()}//${url.host.toLowerCase()}${url.pathname.replace(/\/+$/, "")}`;
  } catch { return null; }
};

async function probe({ url, token, clientFactory, now }) {
  if (!url || !token) return {
    endpointConfigured: Boolean(url), tokenConfigured: Boolean(token), connected: false,
    reason: "READONLY_CREDENTIALS_UNAVAILABLE", latencyMs: null,
  };
  let client;
  const started = now();
  try {
    client = clientFactory({ url, authToken: token });
    const result = await client.execute("SELECT 1 AS probe");
    if (result.rows?.length !== 1 || Number(result.rows[0]?.probe) !== 1)
      return { endpointConfigured: true, tokenConfigured: true, connected: false,
        reason: "INVALID_PROBE_RESPONSE", latencyMs: null };
    return { endpointConfigured: true, tokenConfigured: true, connected: true,
      query: "SELECT 1", rowsReturned: 1, latencyMs: Number((now() - started).toFixed(1)) };
  } catch {
    return { endpointConfigured: true, tokenConfigured: true, connected: false,
      reason: "AUTH_OR_CONNECTIVITY_FAILED", latencyMs: null };
  } finally {
    try { await client?.close(); } catch {}
  }
}

export async function probeTursoReadOnlyDestinations({
  env = process.env,
  clientFactory = createClient,
  now = () => performance.now(),
} = {}) {
  const publicUrl = env.TURSO_PUBLIC_DATABASE_URL || "";
  const privateUrl = env.TURSO_PRIVATE_DATABASE_URL || "";
  const [publicTarget, privateTarget] = await Promise.all([
    probe({ url: publicUrl, token: env.TURSO_PUBLIC_READ_AUTH_TOKEN || "", clientFactory, now }),
    probe({ url: privateUrl, token: env.TURSO_PRIVATE_READ_AUTH_TOKEN || "", clientFactory, now }),
  ]);
  const publicNormalized = normalizeTarget(publicUrl), privateNormalized = normalizeTarget(privateUrl);
  return {
    schemaVersion: 1,
    checkedAt: new Date().toISOString(),
    reference: {
      repository: env.GITHUB_REPOSITORY || null,
      ref: env.GITHUB_REF || null,
      sha: env.GITHUB_SHA || null,
      runId: env.GITHUB_RUN_ID || null,
    },
    execution: { mode: "turso-readonly-connectivity", execute: false, sqlIssued: "SELECT 1 only", mutationAttempted: false },
    destinationsSeparated: publicNormalized !== null && privateNormalized !== null && publicNormalized !== privateNormalized,
    public: publicTarget,
    private: privateTarget,
  };
}

async function main() {
  const report = await probeTursoReadOnlyDestinations();
  const output = process.env.TURSO_DESTINATIONS_REPORT_FILE;
  if (output) await writeFile(output, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  process.stdout.write(`${JSON.stringify({
    mode: report.execution.mode,
    execute: false,
    destinationsSeparated: report.destinationsSeparated,
    publicConnected: report.public.connected,
    privateConnected: report.private.connected,
    publicReason: report.public.reason || null,
    privateReason: report.private.reason || null,
    mutationAttempted: false,
  })}\n`);
  if (!report.destinationsSeparated || !report.public.connected || !report.private.connected) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { await main(); }
  catch (error) {
    process.stderr.write(`${/^[A-Z0-9_:-]{1,100}$/.test(error?.message || "") ? error.message : "TURSO_READONLY_CONNECTIVITY_FAILED"}\n`);
    process.exitCode = 1;
  }
}
