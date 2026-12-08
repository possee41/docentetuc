import test from "node:test";
import assert from "node:assert/strict";
import {
  D1_FREE_LIMITS, d1AccountUsageQuery, d1GuardPolicyFromEnv,
  evaluateD1Budget, readD1AccountUsage, sumD1AnalyticsGroups,
} from "./check-d1-free-budget.mjs";

const now = Date.parse("2026-12-02T12:00:00.000Z");
const freshGroup = (minutesAgo, rowsRead, rowsWritten, databaseId = "db-a") => ({
  sum: { rowsRead, rowsWritten },
  dimensions: { databaseId, datetimeFifteenMinutes: new Date(now - minutesAgo * 60_000).toISOString() },
});
const evalBudget = options => evaluateD1Budget({ unobservedIntervals: 0,
  trailingUnobservedIntervals: options.unobservedIntervals ?? 0, peakIntervalRowsRead: 0,
  peakIntervalRowsWritten: 0, ...options });

test("analytics cuenta todas las bases y conserva el timestamp de la última ventana", () => {
  const totals = sumD1AnalyticsGroups([
    freshGroup(15, 1000, 12, "db-a"),
    freshGroup(5, 2000, 8, "db-b"),
  ], { now });
  assert.equal(totals.rowsRead, 3000);
  assert.equal(totals.rowsWritten, 20);
  assert.equal(totals.latestTimestamp, now - 5 * 60_000);
  assert.equal(totals.elapsedIntervals, 48);
  assert.equal(totals.unobservedIntervals, 47);
  assert.equal(totals.peakIntervalRowsRead, 3000);
  assert.deepEqual([...totals.databases].sort(), ["db-a", "db-b"]);
  assert.equal(totals.groups, 2);
  assert.match(d1AccountUsageQuery(), /d1AnalyticsAdaptiveGroups/);
  assert.match(d1AccountUsageQuery(), /datetimeFifteenMinutes/);
  assert.doesNotMatch(d1AccountUsageQuery(), /databaseId:\$database/);
});

test("la guarda incorpora corrida, retraso, reserva web y consumidores concurrentes", () => {
  const result = evalBudget({ rowsRead: 100_000, rowsWritten: 2_000, observedThrough: now - 10 * 60_000, now });
  assert.equal(result.ok, true);
  assert.equal(result.projectedRead, 3_200_000);
  assert.equal(result.readHeadroom, 1_800_000);
  assert.equal(result.projectedWrite, 62_000);
  assert.equal(result.writeHeadroom, 38_000);
  assert.equal(result.policy.webReserveRowsRead, 1_500_000);
  assert.equal(result.policy.concurrentReserveRowsRead, 1_000_000);
});

test("la guarda suma recibos físicos de corridas previas al mismo día", () => {
  const policy = d1GuardPolicyFromEnv({ D1_GUARD_PRIOR_ROWS_READ: "750000", D1_GUARD_PRIOR_ROWS_WRITTEN: "3000" });
  const result = evalBudget({ rowsRead: 100_000, rowsWritten: 2_000, observedThrough: now - 10 * 60_000, now, policy });
  assert.equal(result.projectedRead, 3_950_000);
  assert.equal(result.projectedWrite, 65_000);
  assert.equal(result.policy.priorRowsRead, 750_000);
  assert.equal(result.policy.priorRowsWritten, 3_000);
  assert.equal(d1GuardPolicyFromEnv({ D1_GUARD_PRIOR_ROWS_READ: "-1" }).priorRowsRead, Number.NaN);
});

test("la brecha histórica no justifica una reducción sin margen de contingencia", () => {
  const baseline = d1GuardPolicyFromEnv({ D1_GUARD_PRIOR_ROWS_READ: "1" });
  const input = { rowsRead: 29_220, rowsWritten: 1, observedThrough: now - 30 * 60_000, now,
    unobservedIntervals: 38, trailingUnobservedIntervals: 1, peakIntervalRowsRead: 0, peakIntervalRowsWritten: 0 };
  const normal = evaluateD1Budget({ ...input, policy: baseline });
  assert.equal(normal.projectedRead, 5_108_413);
  assert.equal(normal.writeHeadroom, 403);
  assert.equal(normal.ok, false);
  const arithmeticOnly = evaluateD1Budget({ ...input, policy: {
    ...baseline, webReserveRowsRead: baseline.webReserveRowsRead - 108_414,
  } });
  assert.equal(arithmeticOnly.readHeadroom, 1);
  assert.equal(arithmeticOnly.ok, true);
  assert.equal(arithmeticOnly.gapReserveRowsRead, normal.gapReserveRowsRead);
  assert.equal(arithmeticOnly.gapReserveRowsWritten, normal.gapReserveRowsWritten);
  const hypothetical = evaluateD1Budget({ ...input, policy: {
    ...baseline, webReserveRowsRead: baseline.webReserveRowsRead - 250_000,
  } });
  assert.equal(hypothetical.projectedRead, 4_858_413);
  assert.equal(hypothetical.readHeadroom, 141_587);
  assert.equal(hypothetical.readHeadroom - 100_000, 41_587);
  assert.equal(hypothetical.writeHeadroom, 403);
});

test("datos sin timestamp, vacíos, inválidos o demasiado numerosos fallan cerrados", () => {
  assert.throws(() => sumD1AnalyticsGroups([]), /ANALYTICS_NO_DATA/);
  assert.throws(() => sumD1AnalyticsGroups([{ sum: { rowsRead: 1, rowsWritten: 0 } }]), /ANALYTICS_INVALID/);
  assert.throws(() => sumD1AnalyticsGroups([freshGroup(5, "NaN", 0)]), /ANALYTICS_INVALID/);
  assert.throws(() => sumD1AnalyticsGroups([freshGroup(5, Number.MAX_SAFE_INTEGER, 0), freshGroup(4, 1, 0)]), /ANALYTICS_INVALID/);
  assert.throws(() => sumD1AnalyticsGroups([freshGroup(5, 1, 0)], { limit: 1 }), /ANALYTICS_GROUP_LIMIT_REACHED/);
  assert.equal(evalBudget({ rowsRead: 0, rowsWritten: 0, observedThrough: null, now }).ok, false);
});

test("la edad de actividad no se confunde con frescura de ingestión y gaps grandes bloquean", () => {
  const stale = evalBudget({ rowsRead: 1, rowsWritten: 1, observedThrough: now - 6 * 60 * 60_000, unobservedIntervals: 25, now });
  const future = evalBudget({ rowsRead: 1, rowsWritten: 1, observedThrough: now + 1, now });
  assert.equal(stale.reason, "ANALYTICS_GAP_TOO_LARGE");
  assert.equal(future.reason, "ANALYTICS_FUTURE_TIMESTAMP");
});

test("la reserva cubre todos los intervalos diarios no observados, entre y después de ejecuciones", () => {
  const queryAt = Date.parse("2026-12-02T13:00:00.000Z");
  const groups = Array.from({ length: 10 }, (_, index) => ({
    sum: { rowsRead: index === 9 ? 31_768 : 28_000, rowsWritten: index === 9 ? 2 : 1 },
    dimensions: { databaseId: "prod", datetimeFifteenMinutes: new Date(Date.parse("2026-12-02T07:00:00Z") + index * 15 * 60_000).toISOString() },
  }));
  const usage = sumD1AnalyticsGroups(groups, { now: queryAt });
  const result = evaluateD1Budget({ ...usage, rowsRead: 283_768, rowsWritten: 11,
    observedThrough: usage.latestInterval, now: queryAt });
  assert.equal(usage.unobservedIntervals, 42);
  assert.equal(usage.trailingUnobservedIntervals, 14);
  assert.equal(usage.activityAgeMs, 3.75 * 60 * 60_000);
  assert.equal(result.gapReserveRowsRead, 2_187_528);
  assert.equal(result.gapReserveRowsWritten, 43_764);
  assert.equal(result.projectedRead, 5_571_296);
  assert.equal(result.projectedWrite, 103_775);
  assert.equal(result.reason, "D1_SHARED_BUDGET_INSUFFICIENT");
  assert.equal(result.ok, false);
  assert.equal(result.gapBudgetApplied, true);
});

test("el pico observado por intervalo aumenta la reserva y la política de gap es configurable", () => {
  const result = evalBudget({ rowsRead: 100, rowsWritten: 10, observedThrough: now - 2 * 60 * 60_000, now,
    unobservedIntervals: 7, peakIntervalRowsRead: 80_000, peakIntervalRowsWritten: 2_000 });
  assert.equal(result.gapReserveRowsRead, 560_000);
  assert.equal(result.gapReserveRowsWritten, 14_000);
  assert.equal(evaluateD1Budget({ rowsRead: 1, rowsWritten: 1, observedThrough: now, now }).reason, "ANALYTICS_INVALID");
  assert.equal(d1GuardPolicyFromEnv({ D1_GUARD_MAX_UNOBSERVED_GAP_MS: "7200000" }).maxUnobservedGapMs, 7_200_000);
});

test("presupuesto insuficiente y valores malformados detienen el pase", () => {
  const reads = evalBudget({ rowsRead: 2_000_000, rowsWritten: 0, observedThrough: now - 1, now });
  const writes = evalBudget({ rowsRead: 0, rowsWritten: 50_000, observedThrough: now - 1, now });
  assert.equal(reads.reason, "D1_SHARED_BUDGET_INSUFFICIENT");
  assert.equal(writes.reason, "D1_SHARED_BUDGET_INSUFFICIENT");
  assert.equal(evalBudget({ rowsRead: "bad", rowsWritten: 0, observedThrough: now, now }).reason, "ANALYTICS_INVALID");
  assert.equal(D1_FREE_LIMITS.rowsRead, 5_000_000);
  assert.equal(D1_FREE_LIMITS.rowsWritten, 100_000);
});

test("lectura de API usa límite de inicio del día UTC, autentica sin filtrar token y valida respuesta", async () => {
  let request;
  const result = await readD1AccountUsage({ token: "never-print-this-token", account: "acct", now,
    fetcher: async (url, init) => {
      request = { url, init, body: JSON.parse(init.body) };
      return Response.json({ data: { viewer: { accounts: [{ d1AnalyticsAdaptiveGroups: [freshGroup(5, 10, 2)] }] } } });
    },
  });
  assert.equal(request.url, "https://api.cloudflare.com/client/v4/graphql");
  assert.equal(request.init.headers.Authorization, "Bearer never-print-this-token");
  assert.equal(request.body.variables.since, "2026-12-02T00:00:00.000Z");
  assert.equal(request.body.variables.until, new Date(now).toISOString());
  assert.equal(result.rowsRead, 10);
  assert.ok(Number.isFinite(Date.parse(result.queryCompletedAt)));
  assert.equal(result.ingestionFreshness, "NOT_EXPOSED_BY_ACTIVITY_GROUPS");
  assert.doesNotMatch(d1AccountUsageQuery(), /orderBy:\[datetime_ASC\]/,
    "D1 GraphQL analytics can't order by its unaggregated fifteen-minute dimension");
  await assert.rejects(readD1AccountUsage({ token: "", account: "acct", now, fetcher: async () => { throw Error("must not fetch"); } }), /CLOUDFLARE_API_TOKEN_REQUIRED/);
});

test("errores HTTP, GraphQL, falta de grupos y grupos incompletos nunca equivalen a cero", async () => {
  await assert.rejects(readD1AccountUsage({ token: "secret", account: "acct", now,
    fetcher: async () => new Response("", { status: 403 }),
  }), /ANALYTICS_AUTH_FAILED/);
  await assert.rejects(readD1AccountUsage({ token: "secret", account: "acct", now,
    fetcher: async () => Response.json({ errors: [{ message: "sensitive raw API details" }] }),
  }), /ANALYTICS_FAILED/);
  await assert.rejects(readD1AccountUsage({ token: "secret", account: "acct", now,
    fetcher: async () => Response.json({ data: { viewer: { accounts: [{ d1AnalyticsAdaptiveGroups: [] }] } } }),
  }), /ANALYTICS_NO_DATA/);
});
