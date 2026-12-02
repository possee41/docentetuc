import { writeFile } from "node:fs/promises";

const token = process.env.TURSO_PLATFORM_READ_TOKEN;
const organization = process.env.TURSO_ORGANIZATION_SLUG || "possee41";
const database = process.env.TURSO_DATABASE_NAME || "";
const maxPercent = Number(process.env.TURSO_USAGE_MAX_PERCENT || 75);
if (!token) throw new Error("TURSO_PLATFORM_READ_TOKEN_REQUIRED");
if (!/^[a-zA-Z0-9_-]+$/.test(organization)) throw new Error("TURSO_ORGANIZATION_SLUG_INVALID");
if (!Number.isFinite(maxPercent) || maxPercent <= 0 || maxPercent >= 100) throw new Error("TURSO_USAGE_MAX_PERCENT_MUST_BE_0_TO_100");

const limits = {
  rows_read: 500_000_000,
  rows_written: 10_000_000,
  storage_bytes: 5_000_000_000,
  bytes_synced: 3_000_000_000,
};
const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
let response = await fetch(`https://api.turso.tech/v1/organizations/${organization}/usage`, {
  headers,
});
let scope = "organization";
let payload;
if (response.status === 403 && database) {
  scope = "database-only";
  const now = new Date();
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const url = new URL(`https://api.turso.tech/v1/organizations/${organization}/databases/${encodeURIComponent(database)}/usage`);
  url.searchParams.set("from", from.toISOString());
  url.searchParams.set("to", new Date().toISOString());
  response = await fetch(url, { headers });
}
if (!response.ok) throw new Error(`TURSO_USAGE_API_HTTP_${response.status}`);
payload = await response.json();
const usage = scope === "organization" ? payload?.organization?.usage
  : payload?.total || payload?.database?.total || payload?.database?.usage;
if (!usage || typeof usage !== "object") {
  const safeShape = { topLevel: Object.keys(payload || {}), database: Object.keys(payload?.database || {}),
    total: Object.keys(payload?.total || payload?.database?.total || {}), usage: Object.keys(payload?.database?.usage || {}) };
  console.error(`TURSO_USAGE_RESPONSE_SHAPE ${JSON.stringify(safeShape)}`);
  throw new Error("TURSO_USAGE_RESPONSE_INVALID");
}

const metrics = Object.entries(limits).map(([name, limit]) => {
  const value = Number(usage[name]);
  if (!Number.isFinite(value) || value < 0) throw new Error(`TURSO_USAGE_METRIC_MISSING_${name}`);
  return { name, used: value, limit, remaining: Math.max(0, limit - value), percent: Number((value / limit * 100).toFixed(3)) };
});
const checkedAt = new Date();
const monthStart = new Date(Date.UTC(checkedAt.getUTCFullYear(), checkedAt.getUTCMonth(), 1)).toISOString().slice(0, 10);
const transferUsage = payload?.database?.usage || usage;
const report = { checkedAt: checkedAt.toISOString(), organization, database: scope === "database-only" ? database : undefined,
  scope, billingPeriod: `calendar month from ${monthStart} UTC through check time`,
  planAssumption: "Free", maxPercent, metrics,
  transfer: Object.fromEntries(["input_bytes_count", "output_bytes_count"].filter(key => Number.isFinite(Number(transferUsage[key])))
    .map(key => [key, Number(transferUsage[key])])),
  organizationBudgetEnforced: scope === "organization" };
const json = `${JSON.stringify(report, null, 2)}\n`;
console.log(json.trimEnd());
if (process.env.TURSO_USAGE_REPORT_FILE) await writeFile(process.env.TURSO_USAGE_REPORT_FILE, json, { mode: 0o600 });
const exceeded = metrics.filter(metric => metric.percent >= maxPercent);
if (exceeded.length) {
  console.error(`TURSO_USAGE_HEADROOM_LOW: ${exceeded.map(metric => metric.name).join(",")}`);
  process.exitCode = 2;
}
if (scope !== "organization") {
  console.error("TURSO_USAGE_ORG_SCOPE_REQUIRED: database-only metrics cannot enforce the organization-wide budget");
  process.exitCode = 3;
}
