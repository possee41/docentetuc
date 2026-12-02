import { pathToFileURL } from "node:url";
import { D1_FREE_LIMITS, DEFAULT_D1_GUARD_POLICY, evaluateD1Budget, readD1AccountUsage } from "./check-d1-free-budget.mjs";

const DEFAULT_ACCOUNT = "6bbc3dae7e111660f0c835677ceffb69";
const GROUP_LIMIT = 10_000;
const nullableNumber = value => value === null || value === undefined || value === "" ? null : Number(value);

function parseTimestamp(value) {
  const timestamp = Date.parse(value || "");
  return Number.isFinite(timestamp) ? timestamp : null;
}

export function sumWorkersGroups(groups, { limit = GROUP_LIMIT } = {}) {
  if (!Array.isArray(groups) || groups.length === 0) throw Error("WORKERS_ANALYTICS_NO_DATA");
  if (groups.length >= limit) throw Error("WORKERS_ANALYTICS_GROUP_LIMIT_REACHED");
  const byScript = new Map();
  const total = { requests: 0, errors: 0, subrequests: 0, maxCpuTimeP99Ms: null, latestTimestamp: -Infinity };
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
    if (cpuP99 !== null) total.maxCpuTimeP99Ms = Math.max(total.maxCpuTimeP99Ms ?? 0, cpuP99);
    total.latestTimestamp = Math.max(total.latestTimestamp, timestamp);
    const script = byScript.get(scriptName) || { requests: 0, errors: 0, subrequests: 0 };
    script.requests += requests;
    script.errors += errors;
    script.subrequests += subrequests;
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
    if (!Number.isSafeInteger(number) || number < 0) throw Error("ANALYTICS_INVALID");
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

export async function createCloudflareUsageReport({ token, account = DEFAULT_ACCOUNT, now = Date.now(), fetcher = fetch }) {
  if (typeof token !== "string" || !token) throw Error("CLOUDFLARE_API_TOKEN_REQUIRED");
  const date = new Date(now);
  if (!Number.isFinite(date.getTime())) throw Error("CLOCK_INVALID");
  const since = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate())).toISOString();
  const until = date.toISOString();
  const d1Usage = await readD1AccountUsage({ token, account, now, fetcher });
  const d1Budget = evaluateD1Budget({ ...d1Usage, now });
  const range = { account, since, until };
  const optional = async fn => {
    try { return { status: "OK", ...await fn() }; }
    catch (error) { return { status: "UNAVAILABLE", reason: /^(ANALYTICS_AUTH_FAILED|ANALYTICS_FAILED|ANALYTICS_INVALID|.*GROUP_LIMIT_REACHED|.*NO_DATA)$/.test(error?.message) ? error.message : "ANALYTICS_FAILED" }; }
  };
  const workers = await optional(async () => {
    const root = await analyticsQuery({ token, account, query: WORKERS_QUERY, variables: range, fetcher });
    const usage = sumWorkersGroups(root.workersInvocationsAdaptive);
    return { usage, metricAgeMs: now - usage.latestTimestamp, freeDailyRequestLimit: 100_000,
      requestHeadroom: Math.max(0, 100_000 - usage.requests), cpuLimitPerInvocationMs: 10,
      cpuLimitSource: "Cloudflare Workers Free plan limit" };
  });
  const durableObjects = await optional(async () => {
    const root = await analyticsQuery({ token, account, query: DO_QUERY, variables: range, fetcher });
    const invocations = aggregateOptionalGroups(root.durableObjectsInvocationsAdaptiveGroups, group => group?.sum?.requests);
    const cpu = aggregateOptionalGroups(root.durableObjectsPeriodicGroups, group => group?.sum?.cpuTime);
    return { invocations, cpuTime: cpu, metricAgeMs: Math.max(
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
      freeAccountLimitBytes: 5 * 1024 ** 3, observedDate: Object.values(byDatabase).map(db => db.date).sort().at(-1) };
  });
  return {
    generatedAt: until, utcDayStart: since, account,
    d1: { ...d1Budget, groups: d1Usage.groups, byDatabase: d1Usage.byDatabase,
      accountFreeStorageLimitBytes: 5 * 1024 ** 3, storage },
    workers: { ...workers, coverage: "Adaptive Analytics; metric coverage is subject to Cloudflare's sampling/ingestion window" },
    durableObjects,
    observability: { status: "NOT_EXPOSED_BY_THIS_REPORT", detail: "No account quota dataset is currently queried." },
    limits: { d1: D1_FREE_LIMITS, workerRequestsPerUtcDay: 100_000,
      workerCpuMsPerInvocation: 10, policy: DEFAULT_D1_GUARD_POLICY },
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const report = await createCloudflareUsageReport({ token: process.env.CLOUDFLARE_API_TOKEN,
      account: process.env.CLOUDFLARE_ACCOUNT_ID || DEFAULT_ACCOUNT });
    console.log(JSON.stringify(report));
    if (!report.d1.ok) process.exitCode = 1;
  } catch (error) {
    console.error(error?.message || "ANALYTICS_REPORT_FAILED");
    process.exitCode = 2;
  }
}
