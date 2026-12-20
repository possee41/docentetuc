import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { createD1Rest } from "./d1-rest.mjs";

export const D1_ANALYTICS_PROBE_SQL = "SELECT 1 AS analytics_probe";
const EXPECTED_ACCOUNT_ID = "6bbc3dae7e111660f0c835677ceffb69";
const EXPECTED_DATABASE_ID = "baaf5886-0123-4948-96da-aa7106424549";

export async function probeD1Analytics({ accountId, databaseId, token, fetcher = fetch,
  now = () => new Date().toISOString() }) {
  if (accountId !== EXPECTED_ACCOUNT_ID || databaseId !== EXPECTED_DATABASE_ID) {
    throw Error("D1_ANALYTICS_PROBE_TARGET_MISMATCH");
  }
  const db = createD1Rest({ accountId, databaseId, token, fetcher, maxRequests: 1, maxBatchStatements: 1 });
  const reply = await db.prepare(D1_ANALYTICS_PROBE_SQL).all();
  const metering = db.metrics();
  const row = reply.results?.[0];
  if (reply.success !== true || reply.results?.length !== 1 || row?.analytics_probe !== 1 ||
      !db.metricsAreComplete() || metering.requests !== 1) {
    throw Error("D1_ANALYTICS_PROBE_RESULT_INVALID");
  }
  const checkedAt = now();
  if (!Number.isFinite(Date.parse(checkedAt))) throw Error("D1_ANALYTICS_PROBE_CLOCK_INVALID");
  return {
    schemaVersion: 1,
    status: metering.rowsWritten !== 0 ? "unexpected-write-metric" :
      metering.rowsRead > 1 ? "read-reservation-exceeded" : "ok",
    checkedAt,
    targetDatabaseId: databaseId,
    query: { sql: D1_ANALYTICS_PROBE_SQL, rowsReturned: 1, value: 1 },
    metering: { requests: metering.requests, rowsRead: metering.rowsRead, rowsWritten: metering.rowsWritten,
      rowsReadReserved: 1 },
    execution: { mode: "d1-analytics-probe", readOnly: true, d1Queries: 1, tursoQueries: 0,
      sqlStatements: 1, mutationAttempted: false },
  };
}

async function main() {
  if (process.env.D1_TURSO_EXECUTE !== "false" || process.env.D1_ANALYTICS_PROBE_CONFIRMED !== "true") {
    throw Error("D1_ANALYTICS_PROBE_CONFIRMATION_REQUIRED");
  }
  const report = await probeD1Analytics({
    accountId: process.env.D1_READ_ACCOUNT_ID,
    databaseId: process.env.D1_READ_DATABASE_ID,
    token: process.env.CLOUDFLARE_API_TOKEN,
  });
  const outputPath = process.env.D1_ANALYTICS_PROBE_REPORT_FILE;
  if (outputPath) await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  process.stdout.write(`${JSON.stringify(report)}\n`);
  if (report.status !== "ok") process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    console.error(error?.message || "D1_ANALYTICS_PROBE_FAILED");
    process.exitCode = 1;
  });
}
