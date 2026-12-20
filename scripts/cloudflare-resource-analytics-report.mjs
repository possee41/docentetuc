import { pathToFileURL } from "node:url";
import { writeFile } from "node:fs/promises";
import { D1_FREE_LIMITS, DEFAULT_D1_GUARD_POLICY, d1GuardPolicyFromEnv, evaluateD1Budget, readD1AccountUsage } from "./check-d1-free-budget.mjs";

const DEFAULT_ACCOUNT = "6bbc3dae7e111660f0c835677ceffb69";
const GROUP_LIMIT = 10_000;
export const WORKER_FREE_LIMITS = Object.freeze({ requestsPerUtcDay: 100_000 });
export const DEFAULT_WORKER_GUARD_POLICY = Object.freeze({
  runRequests: 1_000,
  webReserveRequests: 20_000,
  concurrentReserveRequests: 10_000,
  analyticsLagReserveRequests: 5_000,
  maxMetricAgeMs: 30 * 60_000,
});
export function workerGuardPolicyFromEnv(env = process.env) {
  const policy = { ...DEFAULT_WORKER_GUARD_POLICY };
  for (const key of Object.keys(policy)) {
    const value = env[`WORKER_GUARD_${key.replace(/[A-Z]/g, letter => `_${letter}`).toUpperCase()}`];
    if (value !== undefined) policy[key] = /^\d+$/.test(value) ? Number(value) : Number.NaN;
  }
  return policy;
}

export function evaluateWorkersBudget({ requests, observedThrough, now = Date.now(),
  policy = DEFAULT_WORKER_GUARD_POLICY, limit = WORKER_FREE_LIMITS.requestsPerUtcDay }) {
  const count = nullableNumber(requests), observed = Date.parse(observedThrough || "");
  if (!Number.isSafeInteger(count) || count < 0 || !Number.isFinite(observed) || !Number.isFinite(now) ||
    !Number.isSafeInteger(limit) || limit <= 0 || !policy ||
    Object.values(policy).some(value => !Number.isFinite(value) || value < 0)) {
    return { ok: false, reason: "WORKERS_ANALYTICS_INVALID", requests: count };
  }
  const metricAgeMs = now - observed;
  if (metricAgeMs < 0) return { ok: false, reason: "WORKERS_ANALYTICS_FUTURE_TIMESTAMP", requests: count, metricAgeMs };
  if (metricAgeMs > policy.maxMetricAgeMs) return { ok: false, reason: "WORKERS_ANALYTICS_STALE", requests: count, metricAgeMs };
  const projectedRequests = count + policy.runRequests + policy.webReserveRequests +
    policy.concurrentReserveRequests + policy.analyticsLagReserveRequests;
  const ok = projectedRequests < limit;
  return { ok, ...(ok ? {} : { reason: "WORKERS_SHARED_BUDGET_INSUFFICIENT" }), requests: count,
    observedThrough: new Date(observed).toISOString(), metricAgeMs, projectedRequests,
    requestHeadroom: Math.max(0, limit - projectedRequests), limit, policy };
}
const nullableNumber = value => value === null || value === undefined || value === "" ? null : Number(value);

function parseTimestamp(value) {
  const timestamp = Date.parse(value || "");
  return Number.isFinite(timestamp) ? timestamp : null;
}

export function sumWorkersGroups(groups, { limit = GROUP_LIMIT } = {}) {
  if (!Array.isArray(groups) || groups.length === 0) throw Error("WORKERS_ANALYTICS_NO_DATA");
  if (groups.length >= limit) throw Error("WORKERS_ANALYTICS_GROUP_LIMIT_REACHED");
  const byScript = new Map();
  const total = { requests: 0, errors: 0, subrequests: 0, maxCpuTimeP99Raw: null, latestTimestamp: -Infinity };
  for (const group of groups) {
    const timestamp = parseTimestamp(group?.dimensions?.datetime);
    const scriptName = group?.dimensions?.scriptName;
    const requests = nullableNumber(group?.sum?.requests);
    const errors = nullableNumber(group?.sum?.errors);
    const subrequests = nullableNumber(group?.sum?.subrequests);
    const cpuP99 = nullableNumber(group?.quantiles?.cpuTimeP99);
    if (timestamp === null || typeof scriptName !== "string" || !scriptName ||
      ![requests, errors, subrequests].every(value => Number.isSafeInteger(value) && value >= 0) ||
      (cpuP99 !== null && (!Number.isFinite(cpuP99) || cpuP99 < 0))) throw Error("WORKERS_ANALYTICS_INVALID");
    total.requests += requests;
    total.errors += errors;
    total.subrequests += subrequests;
    if (![total.requests, total.errors, total.subrequests].every(Number.isSafeInteger)) throw Error("WORKERS_ANALYTICS_INVALID");
    if (cpuP99 !== null) total.maxCpuTimeP99Raw = Math.max(total.maxCpuTimeP99Raw ?? 0, cpuP99);
    total.latestTimestamp = Math.max(total.latestTimestamp, timestamp);
    const script = byScript.get(scriptName) || { requests: 0, errors: 0, subrequests: 0, maxCpuTimeP99Raw: null };
    script.requests += requests;
    script.errors += errors;
    script.subrequests += subrequests;
    if (cpuP99 !== null) script.maxCpuTimeP99Raw = Math.max(script.maxCpuTimeP99Raw ?? 0, cpuP99);
    byScript.set(scriptName, script);
  }
  return { ...total, observedThrough: new Date(total.latestTimestamp).toISOString(),
    byScript: Object.fromEntries([...byScript.entries()].sort(([a], [b]) => a.localeCompare(b))) };
}

export function aggregateOptionalGroups(groups, metric, { limit = GROUP_LIMIT } = {}) {
  if (!Array.isArray(groups)) throw Error("ANALYTICS_INVALID");
  if (groups.length >= limit) throw Error("ANALYTICS_GROUP_LIMIT_REACHED");
  if (!groups.length) return { status: "NO_DATA", value: null, observedThrough: null, groups: 0 };
  let value = 0, latest = -Infinity;
  for (const group of groups) {
    const number = nullableNumber(metric(group));
    if (!Number.isFinite(number) || number < 0) throw Error("ANALYTICS_INVALID");
    const timestamp = parseTimestamp(group?.dimensions?.datetimeFifteenMinutes || group?.dimensions?.datetime || group?.dimensions?.date);
    if (timestamp === null) throw Error("ANALYTICS_INVALID");
    value += number;
    if (!Number.isSafeInteger(value)) throw Error("ANALYTICS_INVALID");
    latest = Math.max(latest, timestamp);
  }
  return { status: "OK", value, observedThrough: new Date(latest).toISOString(), groups: groups.length };
}

async function analyticsQuery({ token, account, query, variables, fetcher }) {
  let response;
  try {
    response = await fetcher("https://api.cloudflare.com/client/v4/graphql", {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ query, variables }), signal: AbortSignal.timeout(20_000),
    });
  } catch { throw Error("ANALYTICS_FAILED"); }
  if (!response.ok) throw Error(response.status === 401 || response.status === 403 ? "ANALYTICS_AUTH_FAILED" : "ANALYTICS_FAILED");
  let payload;
  try { payload = await response.json(); } catch { throw Error("ANALYTICS_INVALID"); }
  if (payload?.errors?.length) throw Error("ANALYTICS_FAILED");
  const accounts = payload?.data?.viewer?.accounts;
  if (!Array.isArray(accounts) || accounts.length !== 1) throw Error("ANALYTICS_INVALID");
  return accounts[0];
}

const WORKERS_QUERY = `query($account:String!,$since:Time!,$until:Time!){viewer{accounts(filter:{accountTag:$account}){workersInvocationsAdaptive(limit:${GROUP_LIMIT},filter:{datetime_geq:$since,datetime_leq:$until}){sum{requests errors subrequests} quantiles{cpuTimeP99} dimensions{datetime scriptName}}}}}`;
const DO_QUERY = `query($account:String!,$since:Time!,$until:Time!){viewer{accounts(filter:{accountTag:$account}){durableObjectsInvocationsAdaptiveGroups(limit:${GROUP_LIMIT},filter:{datetime_geq:$since,datetime_leq:$until}){sum{requests} dimensions{datetime}} durableObjectsPeriodicGroups(limit:${GROUP_LIMIT},filter:{datetime_geq:$since,datetime_leq:$until}){sum{cpuTime} dimensions{datetime}}}}}`;
const STORAGE_QUERY = `query($account:String!,$since:Date!,$until:Date!){viewer{accounts(filter:{accountTag:$account}){d1StorageAdaptiveGroups(limit:${GROUP_LIMIT},filter:{date_geq:$since,date_leq:$until}){max{databaseSizeBytes} dimensions{databaseId date}}}}}`;

export async function createCloudflareUsageReport({ token, account = DEFAULT_ACCOUNT, now = Date.now(), fetcher = fetch, diagnostic = false }) {
  if (typeof token !== "string" || !token) throw Error("CLOUDFLARE_API_TOKEN_REQUIRED");
  const date = new Date(now);
  if (!Number.isFinite(date.getTime())) throw Error("CLOCK_INVALID");
  const since = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())).toISOString();
  const until = date.toISOString();
  const range = { account, since, until };
  const optional = async fn => {
    try { return { status: "OK", ...await fn() }; }
    catch (error) { return { status: "UNAVAILABLE", reason: /^(ANALYTICS_AUTH_FAILED|ANALYTICS_FAILED|ANALYTICS_INVALID|.*GROUP_LIMIT_REACHED|.*NO_DATA)$/.test(error?.message) ? error.message : "ANALYTICS_FAILED" }; }
  };
  const d1Usage = await optional(() => readD1AccountUsage({ token, account, now, fetcher }));
  const d1Budget = d1Usage.status === "OK" ? evaluateD1Budget({ ...d1Usage, now, policy: d1GuardPolicyFromEnv() })
    : { ok: false, reason: d1Usage.reason, rowsRead: null, rowsWritten: null };
  const compare = (start, end, daily) => optional(async () => {
    const filter = daily ? "date_geq:$start,date_leq:$end" : "datetime_geq:$start,datetime_leq:$end";
    const type = daily ? "Date" : "Time";
    const dimension = daily ? "date" : "datetimeFifteenMinutes";
    const query = `query($account:String!,$start:${type}!,$end:${type}!){viewer{accounts(filter:{accountTag:$account}){
      d1AnalyticsAdaptiveGroups(limit:10000,filter:{${filter}}){sum{rowsRead rowsWritten} dimensions{databaseId ${dimension}}}}}}`;
    const root = await analyticsQuery({token, fetcher, query, variables:{account,start,end}});
    const groups = root.d1AnalyticsAdaptiveGroups;
    if (!Array.isArray(groups) || groups.length >= GROUP_LIMIT) throw Error("ANALYTICS_INVALID");
    const rows = groups.map(({dimensions, sum}) => {
      const at = dimensions?.[dimension];
      if (!dimensions?.databaseId || !Number.isFinite(Date.parse(at)) ||
        ![sum?.rowsRead,sum?.rowsWritten].every(n => Number.isSafeInteger(n) && n >= 0))
        throw Error("ANALYTICS_INVALID");
      return {at, databaseId:dimensions.databaseId, rowsRead:sum.rowsRead, rowsWritten:sum.rowsWritten};
    });
    return {status: rows.length ? "OK" : "NO_DATA", start, end, rows};
  });
  const diagnostics = diagnostic ? {
    accountDay: await optional(async () => {
      const query = `query($account:String!,$day:Date!){viewer{accounts(filter:{accountTag:$account}){
        d1AnalyticsAdaptiveGroups(limit:2,filter:{date:$day}){sum{rowsRead rowsWritten}}}}}`;
      const root = await analyticsQuery({token,query,fetcher,variables:{account,day:since.slice(0,10)}});
      const groups = root.d1AnalyticsAdaptiveGroups;
      if (!Array.isArray(groups) || groups.length > 1) throw Error("ANALYTICS_INVALID");
      if (!groups.length) return {status:"NO_DATA", totals:null};
      const totals = groups[0]?.sum;
      if (![totals?.rowsRead,totals?.rowsWritten].every(n => Number.isSafeInteger(n) && n >= 0)) throw Error("ANALYTICS_INVALID");
      return {totals};
    }),
    dailyByDatabase: await compare(new Date(now - 6 * 86400000).toISOString().slice(0,10), until.slice(0,10), true),
    incidentWindow: await compare("2026-12-04T00:00:00Z", "2026-12-04T03:42:00Z", false)
  } : undefined;
  const workers = await optional(async () => {
    const root = await analyticsQuery({ token, account, query: WORKERS_QUERY, variables: range, fetcher });
    const usage = sumWorkersGroups(root.workersInvocationsAdaptive);
    const budget = evaluateWorkersBudget({ requests: usage.requests, observedThrough: usage.observedThrough,
      now, policy: workerGuardPolicyFromEnv() });
    return { usage, budget, metricAgeMs: now - usage.latestTimestamp, freeDailyRequestLimit: WORKER_FREE_LIMITS.requestsPerUtcDay,
      cpuTimeP99Unit: "Raw GraphQL value; not compared with the 10 ms per-invocation limit because unit conversion is not encoded in this report." };
  });
  const durableObjects = await optional(async () => {
    const root = await analyticsQuery({ token, account, query: DO_QUERY, variables: range, fetcher });
    const invocations = aggregateOptionalGroups(root.durableObjectsInvocationsAdaptiveGroups, group => group?.sum?.requests);
    const cpu = aggregateOptionalGroups(root.durableObjectsPeriodicGroups, group => group?.sum?.cpuTime);
    return { status: invocations.status === "OK" || cpu.status === "OK" ? "OK" : "NO_DATA",
      invocations, cpuTime: cpu, metricAgeMs: Math.max(
      invocations.observedThrough ? now - Date.parse(invocations.observedThrough) : 0,
      cpu.observedThrough ? now - Date.parse(cpu.observedThrough) : 0,
    ) };
  });
  const storage = await optional(async () => {
    const root = await analyticsQuery({ token, account, query: STORAGE_QUERY,
      variables: { account, since: since.slice(0, 10), until: until.slice(0, 10) }, fetcher });
    const groups = root.d1StorageAdaptiveGroups;
    if (!Array.isArray(groups) || !groups.length) return { status: "NO_DATA", byDatabase: null, totalBytes: null };
    if (groups.length >= GROUP_LIMIT) throw Error("ANALYTICS_GROUP_LIMIT_REACHED");
    const perDb = new Map();
    for (const group of groups) {
      const id = group?.dimensions?.databaseId;
      const bytes = nullableNumber(group?.max?.databaseSizeBytes);
      const day = group?.dimensions?.date;
      if (typeof id !== "string" || !id || !Number.isSafeInteger(bytes) || bytes < 0 || !/^\d{4}-\d{2}-\d{2}$/.test(day || "")) throw Error("ANALYTICS_INVALID");
      const old = perDb.get(id);
      if (!old || day > old.date) perDb.set(id, { databaseSizeBytes: bytes, date: day });
    }
    const byDatabase = Object.fromEntries([...perDb.entries()].sort(([a], [b]) => a.localeCompare(b)));
    return { byDatabase, totalBytes: Object.values(byDatabase).reduce((sum, db) => sum + db.databaseSizeBytes, 0),
      freeAccountLimitBytes: 5_000_000_000, freePerDatabaseLimitBytes: 500_000_000,
      observedDate: Object.values(byDatabase).map(db => db.date).sort().at(-1) };
  });
  return {
    diagnostics, generatedAt: new Date().toISOString(), utcDayStart: since, account, source: process.env.QUOTA_SOURCE || "manual-report",
    d1: { ...d1Budget, status: d1Usage.status === "OK" ? "OK" : "UNAVAILABLE",
      groups: d1Usage.groups ?? null, byDatabase: d1Usage.byDatabase ?? null,
      queryCompletedAt: d1Usage.queryCompletedAt, ingestionFreshness: d1Usage.ingestionFreshness,
      accountFreeStorageLimitBytes: 5 * 1024 ** 3, storage },
    workers: { ...workers, coverage: "Adaptive Analytics; metric coverage is subject to Cloudflare's sampling/ingestion window" },
    durableObjects,
    observability: { status: "NOT_QUERIED", detail: "Workers Observability log usage was not included in the datasets queried by this report." },
    limits: { d1: D1_FREE_LIMITS, workerRequestsPerUtcDay: WORKER_FREE_LIMITS.requestsPerUtcDay,
      workerCpuMsPerInvocation: 10, policy: { d1: d1GuardPolicyFromEnv(), workers: workerGuardPolicyFromEnv() } },
    safeToStart: d1Usage.status === "OK" && d1Budget.ok && workers.status === "OK" && workers.budget?.ok === true && storage.status === "OK",
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const report = await createCloudflareUsageReport({ token: process.env.CLOUDFLARE_API_TOKEN,
      diagnostic: process.argv.includes("--diagnose"), account: process.env.CLOUDFLARE_ACCOUNT_ID || DEFAULT_ACCOUNT });
    console.log(JSON.stringify(report));
    if (process.env.CLOUDFLARE_USAGE_REPORT_FILE) {
      await writeFile(process.env.CLOUDFLARE_USAGE_REPORT_FILE, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
    }
    if (!report.safeToStart) process.exitCode = 1;
  } catch (error) {
    console.error(error?.message || "ANALYTICS_REPORT_FAILED");
    process.exitCode = 2;
  }
}
