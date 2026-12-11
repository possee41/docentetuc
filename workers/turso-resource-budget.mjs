export const TURSO_FREE_RESOURCE_LIMITS = Object.freeze({
  rows_read: 500_000_000,
  rows_written: 10_000_000,
  storage_bytes: 5_000_000_000,
  bytes_synced: 3_000_000_000,
});

export async function checkTursoFreeResourceBudget(env, fetcher = fetch) {
  const token = env.TURSO_PLATFORM_READ_TOKEN;
  const organization = env.TURSO_ORGANIZATION_SLUG || "possee41";
  const maxPercent = Number(env.TURSO_USAGE_MAX_PERCENT || 75);
  if (!token) return { ok: false, reason: "PLATFORM_TOKEN_REQUIRED" };
  if (!/^[A-Za-z0-9_-]+$/.test(organization) || !Number.isFinite(maxPercent) || maxPercent <= 0 || maxPercent >= 100)
    return { ok: false, reason: "BUDGET_CONFIGURATION_INVALID" };
  let apiBase = "https://api.turso.tech";
  if (env.TURSO_PLATFORM_API_BASE) {
    try {
      const requested = new URL(env.TURSO_PLATFORM_API_BASE);
      const syntheticLoopback = env.TURSO_LOCAL_SYNTHETIC_MODE === "true" && requested.protocol === "http:"
        && ["localhost", "127.0.0.1"].includes(requested.hostname) && !requested.username && !requested.password
        && !requested.search && !requested.hash && (requested.pathname === "/" || requested.pathname === "");
      if (!syntheticLoopback) return { ok: false, reason: "BUDGET_CONFIGURATION_INVALID" };
      apiBase = requested.origin;
    } catch { return { ok: false, reason: "BUDGET_CONFIGURATION_INVALID" }; }
  }

  const headers = { Authorization: `Bearer ${token}`, Accept: "application/json" };
  try {
    const usageResponse = await fetcher(`${apiBase}/v1/organizations/${organization}/usage`, {
      headers, signal: AbortSignal.timeout(10_000),
    });
    if (!usageResponse.ok) return { ok: false, reason: usageResponse.status === 403 ? "ORG_USAGE_FORBIDDEN" : "USAGE_API_UNAVAILABLE" };
    const usagePayload = await usageResponse.json();
    const usage = usagePayload?.organization?.usage;
    if (!usage || typeof usage !== "object") return { ok: false, reason: "USAGE_RESPONSE_INVALID" };

    const subscriptionResponse = await fetcher(`${apiBase}/v1/organizations/${organization}/subscription`, {
      headers, signal: AbortSignal.timeout(10_000),
    });
    if (!subscriptionResponse.ok) return { ok: false, reason: "SUBSCRIPTION_API_UNAVAILABLE" };
    const subscriptionPayload = await subscriptionResponse.json();
    const subscription = subscriptionPayload?.subscription;
    if (!subscription || typeof subscription.plan !== "string" || typeof subscription.overages !== "boolean")
      return { ok: false, reason: "SUBSCRIPTION_RESPONSE_INVALID" };
    const plan = subscription.plan.toLowerCase();
    if (plan !== "free" && plan !== "starter") return { ok: false, reason: "FREE_PLAN_REQUIRED" };
    if (subscription.overages) return { ok: false, reason: "OVERAGES_MUST_BE_DISABLED" };

    const metrics = Object.entries(TURSO_FREE_RESOURCE_LIMITS).map(([name, limit]) => {
      const value = Number(usage[name]);
      if (!Number.isFinite(value) || value < 0) return null;
      return { name, used: value, limit, remaining: Math.max(0, limit - value), percent: value / limit * 100 };
    });
    if (metrics.some(metric => metric === null)) return { ok: false, reason: "USAGE_METRIC_MISSING" };
    const low = metrics.filter(metric => metric.percent >= maxPercent);
    if (low.length) return { ok: false, reason: "USAGE_HEADROOM_LOW", metrics: low };
    return { ok: true, organization, plan, freeTier: true, overages: false, maxPercent, metrics };
  } catch {
    return { ok: false, reason: "USAGE_API_UNAVAILABLE" };
  }
}
