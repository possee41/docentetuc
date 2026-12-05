import { writeFile } from "node:fs/promises";

const token = process.env.TURSO_PLATFORM_READ_TOKEN;
const organization = process.env.TURSO_ORGANIZATION_SLUG || "possee41";
const database = process.env.TURSO_DATABASE_NAME || "";
const tokenName = process.env.TURSO_PLATFORM_TOKEN_NAME || "docentetuc-analytics-org-readcombo-20261202";
const maxPercent = Number(process.env.TURSO_USAGE_MAX_PERCENT || 75);
const reservedByMetric = { rows_read: process.env.TURSO_USAGE_RESERVED_ROWS_READ,
  rows_written: process.env.TURSO_USAGE_RESERVED_ROWS_WRITTEN, storage_bytes: process.env.TURSO_USAGE_RESERVED_STORAGE_BYTES,
  bytes_synced: process.env.TURSO_USAGE_RESERVED_BYTES_SYNCED };
if (!token) throw new Error("TURSO_PLATFORM_READ_TOKEN_REQUIRED");
if (!/^[a-zA-Z0-9_-]+$/.test(organization)) throw new Error("TURSO_ORGANIZATION_SLUG_INVALID");
if (!Number.isFinite(maxPercent) || maxPercent <= 0 || maxPercent >= 100) throw new Error("TURSO_USAGE_MAX_PERCENT_MUST_BE_0_TO_100");
if (Object.values(reservedByMetric).some(value => value !== undefined && (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)))))
  throw new Error("TURSO_USAGE_RESERVATION_INVALID");

const limits = {
  rows_read: 500_000_000,
  rows_written: 10_000_000,
  storage_bytes: 5_000_000_000,
  bytes_synced: 3_000_000_000,
};
const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
async function get(url) {
  try {
    const response = await fetch(url, { headers });
    return { status: response.status, payload: response.ok ? await response.json() : null };
  } catch {
    return { status: "unavailable", payload: null };
  }
}

// Validate the protected secret without returning claims or token material.
const tokenValidation = await get("https://api.turso.tech/v1/auth/validate");
const tokenListRequest = await get(`https://api.turso.tech/v1/organizations/${organization}/api-tokens`);
const configuredToken = Array.isArray(tokenListRequest.payload?.tokens)
  ? tokenListRequest.payload.tokens.find(item => item?.name === tokenName) : null;
const tokenMetadata = { status: tokenListRequest.status, expectedName: tokenName, targetTokenPresent: Boolean(configuredToken),
  organization: configuredToken?.organization,
  groupRestricted: Boolean(configuredToken?.group), scopes: Array.isArray(configuredToken?.scopes) ? configuredToken.scopes : undefined };
const organizationUsageRequest = await get(`https://api.turso.tech/v1/organizations/${organization}/usage`);
let databaseUsageRequest = { status: "not-requested", payload: null };
let scope = organizationUsageRequest.payload?.organization?.usage && typeof organizationUsageRequest.payload.organization.usage === "object"
  ? "organization" : "unavailable";
let usagePayload = organizationUsageRequest.payload;
let usage = usagePayload?.organization?.usage;
let databasePeriod;
if (organizationUsageRequest.status === 403 && database) {
  scope = "unavailable";
  const now = new Date();
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const to = now;
  const url = new URL(`https://api.turso.tech/v1/organizations/${organization}/databases/${encodeURIComponent(database)}/usage`);
  url.searchParams.set("from", from.toISOString());
  url.searchParams.set("to", to.toISOString());
  databasePeriod = { from: from.toISOString(), to: to.toISOString() };
  databaseUsageRequest = await get(url);
  if (databaseUsageRequest.payload) {
    usagePayload = databaseUsageRequest.payload;
    usage = usagePayload?.total || usagePayload?.database?.total || usagePayload?.database?.usage;
    if (usage) scope = "database-only";
  }
}

const subscriptionRequest = await get(`https://api.turso.tech/v1/organizations/${organization}/subscription`);
const subscriptionValue = subscriptionRequest.payload?.subscription;
const subscription = subscriptionValue && typeof subscriptionValue.plan === "string" && typeof subscriptionValue.overages === "boolean"
  ? { status: "ok", plan: subscriptionValue.plan.toLowerCase(), overages: subscriptionValue.overages,
    timeline: subscriptionValue.timeline, billingPeriodStart: subscriptionValue.current_billing_period_start,
    billingPeriodEnd: subscriptionValue.current_billing_period_end }
  : { status: subscriptionRequest.payload ? "invalid-response" : `http-${subscriptionRequest.status}` };

const metrics = usage && typeof usage === "object"
  ? Object.entries(limits).map(([name, limit]) => {
      const value = Number(usage[name]);
      if (!Number.isFinite(value) || value < 0) throw new Error(`TURSO_USAGE_METRIC_MISSING_${name}`);
      const reserved = Number(reservedByMetric[name] || 0);
      const projectedUsed = value + reserved;
      if (!Number.isSafeInteger(projectedUsed)) throw new Error("TURSO_USAGE_RESERVATION_INVALID");
      return { name, used: value, reserved, projectedUsed, limit, remaining: Math.max(0, limit - projectedUsed),
        percent: Number((value / limit * 100).toFixed(3)), projectedPercent: Number((projectedUsed / limit * 100).toFixed(3)) };
    })
  : [];
let databaseStats = { status: "not-requested" };
// Database statistics are a separate read-only endpoint and remain useful when
// organization usage is available; do not silently skip top-query attribution.
if (database && process.env.TURSO_DATABASE_STATS === "true") {
  const statsResponse = await get(`https://api.turso.tech/v1/organizations/${organization}/databases/${encodeURIComponent(database)}/stats`);
  if (statsResponse.payload) {
    const groups = new Map();
    for (const item of Array.isArray(statsResponse.payload?.top_queries) ? statsResponse.payload.top_queries : []) {
      const sql = String(item?.query || "").trim().replace(/\s+/g, " ");
      const operation = /^(SELECT|INSERT|UPDATE|DELETE|REPLACE|CREATE|ALTER|DROP)\b/i.exec(sql)?.[1]?.toUpperCase() || "OTHER";
      const table = operation === "INSERT" ? /\bINTO\s+([\w.]+)/i.exec(sql)?.[1]
        : operation === "UPDATE" ? /^UPDATE\s+([\w.]+)/i.exec(sql)?.[1]
        : operation === "DELETE" ? /\bFROM\s+([\w.]+)/i.exec(sql)?.[1]
        : operation === "SELECT" ? /\bFROM\s+([\w.]+)/i.exec(sql)?.[1] : undefined;
      const key = `${operation}${table ? ` ${table}` : ""}`;
      const current = groups.get(key) || { operation, ...(table ? { table } : {}), rowsRead: 0, rowsWritten: 0, queryVariants: 0 };
      current.rowsRead += Number(item?.rows_read) || 0;
      current.rowsWritten += Number(item?.rows_written) || 0;
      current.queryVariants++;
      groups.set(key, current);
    }
    databaseStats = { status: "ok", topQueryGroups: [...groups.values()].sort((a, b) =>
      (b.rowsRead + b.rowsWritten) - (a.rowsRead + a.rowsWritten)) };
  } else databaseStats = { status: `http-${statsResponse.status}` };
}

const checkedAt = new Date();
const billingPeriod = subscription.status === "ok" && subscription.billingPeriodStart && subscription.billingPeriodEnd
  ? { from: subscription.billingPeriodStart, to: subscription.billingPeriodEnd }
  : databasePeriod || null;
const transferUsage = usagePayload?.database?.usage || usage;
const freePlanConfirmed = subscription.status === "ok" && ["free", "starter"].includes(subscription.plan);
const report = { checkedAt: checkedAt.toISOString(), organization, database: scope === "database-only" ? database : undefined,
  scope, billingPeriod, maxPercent, tokenValidation: { status: tokenValidation.status }, tokenMetadata,
  access: { organizationUsage: organizationUsageRequest.status, databaseUsage: databaseUsageRequest.status,
    subscription: subscriptionRequest.status },
  metrics,
  transfer: Object.fromEntries(["input_bytes_count", "output_bytes_count"].filter(key => Number.isFinite(Number(transferUsage?.[key])))
    .map(key => [key, Number(transferUsage[key])])),
  databaseStats, subscription: { ...subscription, freePlanConfirmed },
  organizationBudgetEnforced: scope === "organization" && metrics.length === Object.keys(limits).length };
const json = `${JSON.stringify(report, null, 2)}\n`;
console.log(json.trimEnd());
if (process.env.TURSO_USAGE_REPORT_FILE) await writeFile(process.env.TURSO_USAGE_REPORT_FILE, json, { mode: 0o600 });
const exceeded = metrics.filter(metric => metric.projectedPercent >= maxPercent);
if (exceeded.length) {
  console.error(`TURSO_USAGE_HEADROOM_LOW: ${exceeded.map(metric => metric.name).join(",")}`);
  process.exitCode = 2;
}
if (scope !== "organization") {
  console.error("TURSO_USAGE_ORG_SCOPE_REQUIRED: only organization usage can enforce the shared budget");
  process.exitCode = 3;
}
if (scope === "organization" && !freePlanConfirmed) {
  console.error("TURSO_ZERO_COST_PLAN_NOT_CONFIRMED");
  process.exitCode = 4;
}
if (scope === "organization" && subscription.overages !== false) {
  console.error("TURSO_OVERAGES_NOT_DISABLED_OR_UNCONFIRMED");
  process.exitCode = 5;
}
