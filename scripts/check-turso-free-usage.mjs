const token = process.env.TURSO_PLATFORM_READ_TOKEN;
const organization = process.env.TURSO_ORGANIZATION_SLUG || "possee41";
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
const response = await fetch(`https://api.turso.tech/v1/organizations/${organization}/usage`, {
  headers: { Authorization: `Bearer ${token}`, Accept: "application/json" },
});
if (!response.ok) throw new Error(`TURSO_USAGE_API_HTTP_${response.status}`);
const payload = await response.json();
const usage = payload?.organization?.usage;
if (!usage || typeof usage !== "object") throw new Error("TURSO_USAGE_RESPONSE_INVALID");

const metrics = Object.entries(limits).map(([name, limit]) => {
  const value = Number(usage[name]);
  if (!Number.isFinite(value) || value < 0) throw new Error(`TURSO_USAGE_METRIC_MISSING_${name}`);
  return { name, used: value, limit, percent: Number((value / limit * 100).toFixed(3)) };
});
console.log(JSON.stringify({ organization, planAssumption: "Free", maxPercent, metrics }));
const exceeded = metrics.filter(metric => metric.percent >= maxPercent);
if (exceeded.length) {
  console.error(`TURSO_USAGE_HEADROOM_LOW: ${exceeded.map(metric => metric.name).join(",")}`);
  process.exitCode = 2;
}
