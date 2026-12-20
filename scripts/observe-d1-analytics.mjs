import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { readD1AccountUsage } from "./check-d1-free-budget.mjs";

const EXPECTED_ACCOUNT_ID = "6bbc3dae7e111660f0c835677ceffb69";
const EXPECTED_DATABASE_ID = "baaf5886-0123-4948-96da-aa7106424549";
const SAFE_REASONS = new Set([
  "ANALYTICS_AUTH_FAILED",
  "ANALYTICS_FAILED",
  "ANALYTICS_INVALID",
  "ANALYTICS_NO_DATA",
  "ANALYTICS_GROUP_LIMIT_REACHED",
  "CLOUDFLARE_API_TOKEN_REQUIRED",
]);
const isAccountId = value => /^[a-f0-9]{32}$/i.test(value || "");
const isDatabaseId = value => /^[a-f0-9-]{36}$/i.test(value || "");

export async function observeD1Analytics({ token, accountId, databaseId, now = Date.now(), fetcher = fetch }) {
  const checkedAt = new Date(now).toISOString();
  if (!Number.isFinite(Date.parse(checkedAt))) throw new Error("CLOCK_INVALID");
  if (!isAccountId(accountId) || accountId !== EXPECTED_ACCOUNT_ID ||
      !isDatabaseId(databaseId) || databaseId !== EXPECTED_DATABASE_ID) {
    return {
      schemaVersion: 1,
      status: "unavailable",
      checkedAt,
      reason: "D1_ANALYTICS_OBSERVATION_TARGET_MISMATCH",
      query: { graphqlRequests: 0, dataset: "d1AnalyticsAdaptiveGroups" },
      target: { accountId: EXPECTED_ACCOUNT_ID, databaseId: EXPECTED_DATABASE_ID },
      execution: { mode: "d1-analytics-observe", readOnly: true, sqlStatements: 0, mutationAttempted: false },
    };
  }
  if (typeof token !== "string" || token.length === 0) {
    return {
      schemaVersion: 1,
      status: "unknown",
      checkedAt,
      reason: "CLOUDFLARE_API_TOKEN_REQUIRED",
      query: { graphqlRequests: 0, dataset: "d1AnalyticsAdaptiveGroups" },
      target: { accountId, databaseId },
      accountUsage: null,
      targetDatabase: { observed: false, rowsRead: null, rowsWritten: null, groups: null, observedThrough: null },
      execution: { mode: "d1-analytics-observe", readOnly: true, sqlStatements: 0, mutationAttempted: false },
    };
  }

  const start = new Date(Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate())).toISOString();
  const end = checkedAt;
  try {
    const usage = await readD1AccountUsage({ token, account: accountId, now, fetcher });
    const targetUsage = usage.byDatabase[databaseId];
    return {
      schemaVersion: 1,
      status: "available",
      checkedAt,
      target: { accountId, databaseId },
      query: { graphqlRequests: 1, dataset: "d1AnalyticsAdaptiveGroups", start, end },
      accountUsage: {
        rowsRead: usage.rowsRead,
        rowsWritten: usage.rowsWritten,
        groups: usage.groups,
        databases: usage.databases.size,
        observedThrough: new Date(usage.latestTimestamp).toISOString(),
      },
      targetDatabase: targetUsage ? {
        observed: true,
        rowsRead: targetUsage.rowsRead,
        rowsWritten: targetUsage.rowsWritten,
        groups: targetUsage.groups,
        observedThrough: targetUsage.observedThrough,
      } : {
        observed: false,
        rowsRead: null,
        rowsWritten: null,
        groups: null,
        observedThrough: null,
      },
      execution: { mode: "d1-analytics-observe", readOnly: true, sqlStatements: 0, mutationAttempted: false },
    };
  } catch (error) {
    return {
      schemaVersion: 1,
      status: "unknown",
      checkedAt,
      reason: SAFE_REASONS.has(error?.message) ? error.message : "ANALYTICS_FAILED",
      target: { accountId, databaseId },
      query: { graphqlRequests: 1, dataset: "d1AnalyticsAdaptiveGroups", start, end },
      accountUsage: null,
      targetDatabase: { observed: false, rowsRead: null, rowsWritten: null, groups: null, observedThrough: null },
      execution: { mode: "d1-analytics-observe", readOnly: true, sqlStatements: 0, mutationAttempted: false },
    };
  }
}

async function main() {
  if (process.env.D1_TURSO_EXECUTE !== "false" || process.env.D1_ANALYTICS_OBSERVATION_CONFIRMED !== "true") {
    throw new Error("READ_ONLY_ANALYTICS_OBSERVATION_CONFIRMATION_REQUIRED");
  }
  const report = await observeD1Analytics({
    token: process.env.CLOUDFLARE_API_TOKEN,
    accountId: process.env.D1_READ_ACCOUNT_ID,
    databaseId: process.env.D1_READ_DATABASE_ID,
  });
  const outputPath = process.env.D1_ANALYTICS_OBSERVATION_REPORT_FILE;
  if (outputPath) await writeFile(outputPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  process.stdout.write(`${JSON.stringify(report)}\n`);
  if (report.query.graphqlRequests === 0) process.exitCode = 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(error => {
    process.stderr.write(`${error?.message || "D1_ANALYTICS_OBSERVATION_FAILED"}\n`);
    process.exitCode = 1;
  });
}
