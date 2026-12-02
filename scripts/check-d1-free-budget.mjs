import { pathToFileURL } from "node:url";

// Fail-closed D1 account quota preflight. It only reads Cloudflare GraphQL
// Analytics; the token is deliberately never included in output or errors.
export const D1_FREE_LIMITS = Object.freeze({ rowsRead: 5_000_000, rowsWritten: 100_000 });
export const DEFAULT_D1_GUARD_POLICY = Object.freeze({
  runRowsRead: 100_000,
  runRowsWritten: 10_000,
  webReserveRowsRead: 1_500_000,
  webReserveRowsWritten: 20_000,
  concurrentReserveRowsRead: 1_000_000,
  concurrentReserveRowsWritten: 20_000,
  analyticsLagReserveRowsRead: 500_000,
  analyticsLagReserveRowsWritten: 10_000,
  maxMetricAgeMs: 30 * 60_000,
});
export function d1GuardPolicyFromEnv(env = process.env) {
  const policy = { ...DEFAULT_D1_GUARD_POLICY };
  const keys = ["runRowsRead", "runRowsWritten", "webReserveRowsRead", "webReserveRowsWritten",
    "concurrentReserveRowsRead", "concurrentReserveRowsWritten", "analyticsLagReserveRowsRead",
    "analyticsLagReserveRowsWritten", "maxMetricAgeMs"];
  for (const key of keys) {
    const value = env[`D1_GUARD_${key.replace(/[A-Z]/g, letter => `_${letter}`).toUpperCase()}`];
    if (value !== undefined) policy[key] = /^\d+$/.test(value) ? Number(value) : Number.NaN;
  }
  return policy;
}
const DEFAULT_ACCOUNT = "6bbc3dae7e111660f0c835677ceffb69";
const GROUP_LIMIT = 10_000;
const validCount = value => {
  if (value === null || value === undefined || value === "") return null;
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= 0 ? number : null;
};

export function sumD1AnalyticsGroups(groups, { limit = GROUP_LIMIT } = {}) {
  if (!Array.isArray(groups) || groups.length === 0) throw Error("ANALYTICS_NO_DATA");
  if (!Number.isInteger(limit) || limit <= 0 || groups.length >= limit) throw Error("ANALYTICS_GROUP_LIMIT_REACHED");
  const total = groups.reduce((total, group) => {
    const rowsRead = validCount(group?.sum?.rowsRead);
    const rowsWritten = validCount(group?.sum?.rowsWritten);
    const timestamp = Date.parse(group?.dimensions?.datetimeFifteenMinutes || "");
    const databaseId = group?.dimensions?.databaseId;
    if (rowsRead === null || rowsWritten === null || !Number.isFinite(timestamp) || typeof databaseId !== "string" || !databaseId) {
      throw Error("ANALYTICS_INVALID");
    }
    if (!Number.isSafeInteger(total.rowsRead + rowsRead) || !Number.isSafeInteger(total.rowsWritten + rowsWritten)) {
      throw Error("ANALYTICS_INVALID");
    }
    total.rowsRead += rowsRead;
    total.rowsWritten += rowsWritten;
    total.latestTimestamp = Math.max(total.latestTimestamp, timestamp);
    total.databases.add(databaseId);
    const database = total.byDatabase.get(databaseId) || {
      rowsRead: 0, rowsWritten: 0, latestTimestamp: -Infinity, groups: 0,
    };
    if (!Number.isSafeInteger(database.rowsRead + rowsRead) || !Number.isSafeInteger(database.rowsWritten + rowsWritten)) {
      throw Error("ANALYTICS_INVALID");
    }
    database.rowsRead += rowsRead;
    database.rowsWritten += rowsWritten;
    database.latestTimestamp = Math.max(database.latestTimestamp, timestamp);
    database.groups++;
    total.byDatabase.set(databaseId, database);
    total.groups++;
    return total;
  }, { rowsRead: 0, rowsWritten: 0, latestTimestamp: -Infinity, databases: new Set(), byDatabase: new Map(), groups: 0 });
  total.byDatabase = Object.fromEntries([...total.byDatabase.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([databaseId, usage]) => [databaseId, {
      ...usage,
      observedThrough: new Date(usage.latestTimestamp).toISOString(),
    }]));
  return total;
}

export function evaluateD1Budget({
  rowsRead, rowsWritten, observedThrough, now = Date.now(),
  policy = DEFAULT_D1_GUARD_POLICY, limits = D1_FREE_LIMITS,
}) {
  const read = validCount(rowsRead), write = validCount(rowsWritten);
  const observed = typeof observedThrough === "number" ? observedThrough : Date.parse(observedThrough || "");
  if (read === null || write === null || !Number.isFinite(observed) || !Number.isFinite(now) ||
      !policy || !limits || Object.values(policy).some(value => !Number.isFinite(value) || value < 0) ||
      Object.values(limits).some(value => !Number.isSafeInteger(value) || value <= 0)) {
    return { ok: false, reason: "ANALYTICS_INVALID", rowsRead: read, rowsWritten: write };
  }
  const metricAgeMs = now - observed;
  if (metricAgeMs < 0) return { ok: false, reason: "ANALYTICS_FUTURE_TIMESTAMP", rowsRead: read, rowsWritten: write, metricAgeMs };
  if (metricAgeMs > policy.maxMetricAgeMs) return { ok: false, reason: "ANALYTICS_STALE", rowsRead: read, rowsWritten: write, metricAgeMs };

  // Analytics is aggregated in 15-minute buckets. The fixed lag reserve is
  // independent of observed data and covers the blind interval plus late data.
  // Web, unrelated concurrent consumers, and this run are held back separately.
  const projectedRead = read + policy.runRowsRead + policy.analyticsLagReserveRowsRead +
    policy.webReserveRowsRead + policy.concurrentReserveRowsRead;
  const projectedWrite = write + policy.runRowsWritten + policy.analyticsLagReserveRowsWritten +
    policy.webReserveRowsWritten + policy.concurrentReserveRowsWritten;
  const ok = projectedRead < limits.rowsRead && projectedWrite < limits.rowsWritten;
  return {
    ok,
    ...(ok ? {} : { reason: "D1_SHARED_BUDGET_INSUFFICIENT" }),
    rowsRead: read,
    rowsWritten: write,
    observedThrough: new Date(observed).toISOString(),
    metricAgeMs,
    projectedRead,
    projectedWrite,
    readHeadroom: Math.max(0, limits.rowsRead - projectedRead),
    writeHeadroom: Math.max(0, limits.rowsWritten - projectedWrite),
    limits,
    policy,
  };
}

function utcDayStart(now) {
  const date = new Date(now);
  if (!Number.isFinite(date.getTime())) throw Error("CLOCK_INVALID");
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())).toISOString();
}

export function d1AccountUsageQuery() {
  return `query($account:String!,$since:Time!,$until:Time!){
    viewer { accounts(filter:{accountTag:$account}) {
      d1AnalyticsAdaptiveGroups(limit:${GROUP_LIMIT}, filter:{datetime_geq:$since,datetime_leq:$until}) {
        sum { rowsRead rowsWritten }
        dimensions { databaseId datetimeFifteenMinutes }
      }
    } }
  }`;
}

export async function readD1AccountUsage({ token, account, now = Date.now(), fetcher = fetch }) {
  if (typeof token !== "string" || !token) throw Error("CLOUDFLARE_API_TOKEN_REQUIRED");
  const until = new Date(now).toISOString();
  const since = utcDayStart(now);
  const response = await fetcher("https://api.cloudflare.com/client/v4/graphql", {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query: d1AccountUsageQuery(), variables: { account, since, until } }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw Error(response.status === 401 || response.status === 403 ? "ANALYTICS_AUTH_FAILED" : "ANALYTICS_FAILED");
  const payload = await response.json();
  if (payload?.errors?.length) throw Error("ANALYTICS_FAILED");
  const accounts = payload?.data?.viewer?.accounts;
  if (!Array.isArray(accounts) || accounts.length !== 1) throw Error("ANALYTICS_INVALID");
  const totals = sumD1AnalyticsGroups(accounts[0]?.d1AnalyticsAdaptiveGroups);
  return { ...totals, observedThrough: totals.latestTimestamp };
}

const args = process.argv.slice(2);
const option = (name, fallback) => { const index = args.indexOf(name); return index >= 0 && args[index + 1] ? args[index + 1] : fallback; };
const account = option("--account", process.env.CLOUDFLARE_ACCOUNT_ID || DEFAULT_ACCOUNT);

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const now = Date.now();
    const usage = await readD1AccountUsage({ token: process.env.CLOUDFLARE_API_TOKEN, account, now });
    const result = evaluateD1Budget({ ...usage, now, policy: d1GuardPolicyFromEnv() });
    console.log(JSON.stringify({ ...result, groups: usage.groups, databases: usage.databases.size,
      byDatabase: usage.byDatabase }));
    if (!result.ok) process.exitCode = 1;
  } catch (error) {
    // Never echo raw API messages, request payloads, or credentials.
    console.error(error?.message || "D1_BUDGET_CHECK_FAILED");
    process.exitCode = 2;
  }
}
