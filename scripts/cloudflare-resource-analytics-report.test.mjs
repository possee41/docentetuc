import test from "node:test";
import assert from "node:assert/strict";
import { aggregateOptionalGroups, createCloudflareUsageReport, evaluateWorkersBudget, sumWorkersGroups, workerGuardPolicyFromEnv } from "./cloudflare-resource-analytics-report.mjs";

const now = Date.parse("2026-12-02T12:00:00.000Z");
const worker = (scriptName, requests, minutesAgo = 5) => ({
  sum: { requests, errors: 2, subrequests: requests * 3 },
  quantiles: { cpuTimeP99: 7.5 },
  dimensions: { datetime: new Date(now - minutesAgo * 60_000).toISOString(), scriptName },
});

test("Workers aggregates requests, errors and subrequests by script with a freshness timestamp", () => {
  const usage = sumWorkersGroups([worker("docentetuc", 100), worker("docentetuc-sources-1-2", 20, 10)]);
  assert.equal(usage.requests, 120);
  assert.equal(usage.errors, 4);
  assert.equal(usage.subrequests, 360);
  assert.equal(usage.maxCpuTimeP99Raw, 7.5);
  assert.equal(usage.latestTimestamp, now - 5 * 60_000);
  assert.equal(usage.byScript.docentetuc.requests, 100);
  assert.equal(usage.byScript.docentetuc.maxCpuTimeP99Raw, 7.5);
});

test("missing or incomplete Workers data never becomes zero", () => {
  assert.throws(() => sumWorkersGroups([]), /WORKERS_ANALYTICS_NO_DATA/);
  assert.throws(() => sumWorkersGroups([worker("", 1)]), /WORKERS_ANALYTICS_INVALID/);
  assert.throws(() => sumWorkersGroups([worker("docentetuc", 1)], { limit: 1 }), /GROUP_LIMIT_REACHED/);
});

test("optional dataset totals are timestamped and no data is explicit", () => {
  const rows = [{ sum: { cpuTime: 120 }, dimensions: { datetime: "2026-12-02T11:45:00Z" } }];
  assert.deepEqual(aggregateOptionalGroups(rows, group => group.sum.cpuTime), {
    status: "OK", value: 120, observedThrough: "2026-12-02T11:45:00.000Z", groups: 1,
  });
  assert.equal(aggregateOptionalGroups([], () => 0).status, "NO_DATA");
  assert.throws(() => aggregateOptionalGroups([{ sum: { cpuTime: null }, dimensions: { datetime: "2026-12-02T11:45:00Z" } }], g => g.sum.cpuTime), /ANALYTICS_INVALID/);
});

test("Workers quota fails closed for stale data and includes run, web, concurrency and lag reserves", () => {
  const safe = evaluateWorkersBudget({ requests: 832, observedThrough: new Date(now - 5 * 60_000).toISOString(), now });
  assert.equal(safe.ok, true);
  assert.equal(safe.projectedRequests, 36_832);
  assert.equal(safe.requestHeadroom, 63_168);
  assert.equal(evaluateWorkersBudget({ requests: 1, observedThrough: new Date(now - 31 * 60_000).toISOString(), now }).reason,
    "WORKERS_ANALYTICS_STALE");
  assert.equal(workerGuardPolicyFromEnv({ WORKER_GUARD_RUN_REQUESTS: "bad" }).runRequests, Number.NaN);
});

test("full report queries daily account D1, Workers, DO and storage without exposing token", async () => {
  let calls = 0;
  const fetcher = async (_url, init) => {
    calls++;
    assert.equal(init.headers.Authorization, "Bearer hidden");
    const query = JSON.parse(init.body).query;
    if (query.includes("d1AnalyticsAdaptiveGroups")) return Response.json({ data: { viewer: { accounts: [{
      d1AnalyticsAdaptiveGroups: [{ sum: { rowsRead: 100, rowsWritten: 5 }, dimensions: { databaseId: "db", datetimeFifteenMinutes: "2026-12-02T11:45:00Z" } }],
    }] } } });
    if (query.includes("workersInvocationsAdaptive")) return Response.json({ data: { viewer: { accounts: [{ workersInvocationsAdaptive: [worker("site", 20)] }] } } });
    if (query.includes("durableObjectsInvocationsAdaptiveGroups")) return Response.json({ data: { viewer: { accounts: [{
      durableObjectsInvocationsAdaptiveGroups: [{ sum: { requests: 4 }, dimensions: { datetime: "2026-12-02T11:45:00Z" } }],
      durableObjectsPeriodicGroups: [{ sum: { cpuTime: 8 }, dimensions: { datetime: "2026-12-02T11:45:00Z" } }],
    }] } } });
    return Response.json({ data: { viewer: { accounts: [{ d1StorageAdaptiveGroups: [
      { max: { databaseSizeBytes: 1024 }, dimensions: { databaseId: "db", date: "2026-12-02" } },
    ] }] } } });
  };
  const report = await createCloudflareUsageReport({ token: "hidden", account: "acct", now,
    fetcher: async (...args) => {
      if (calls === 0) {
        const original = fetcher;
        return original(...args);
      }
      return fetcher(...args);
    },
  });
  assert.equal(calls, 4);
  assert.equal(report.utcDayStart, "2026-12-02T00:00:00.000Z");
  assert.equal(report.d1.rowsRead, 100);
  assert.equal(report.workers.usage.requests, 20);
  assert.equal(report.durableObjects.invocations.value, 4);
  assert.equal(report.durableObjects.cpuTime.value, 8);
  assert.equal(report.d1.storage.totalBytes, 1024);
});


test("D1 Analytics gaps are explicit while Workers and storage diagnostics continue", async () => {
  for (const d1Response of [
    Response.json({ data: { viewer: { accounts: [{ d1AnalyticsAdaptiveGroups: [] }] } } }),
    new Response("provider unavailable", { status: 503 }),
  ]) {
    let calls = 0;
    const fetcher = async (_url, init) => {
      calls++;
      assert.equal(init.headers.Authorization, "Bearer hidden");
      const query = JSON.parse(init.body).query;
      if (query.includes("d1AnalyticsAdaptiveGroups")) return d1Response;
      if (query.includes("workersInvocationsAdaptive")) return Response.json({ data: { viewer: { accounts: [{
        workersInvocationsAdaptive: [worker("site", 20)],
      }] } } });
      if (query.includes("durableObjectsInvocationsAdaptiveGroups")) return Response.json({ data: { viewer: { accounts: [{
        durableObjectsInvocationsAdaptiveGroups: [], durableObjectsPeriodicGroups: [],
      }] } } });
      return Response.json({ data: { viewer: { accounts: [{ d1StorageAdaptiveGroups: [
        { max: { databaseSizeBytes: 1024 }, dimensions: { databaseId: "db", date: "2026-12-02" } },
      ] }] } } });
    };
    const report = await createCloudflareUsageReport({ token: "hidden", account: "acct", now, fetcher });
    assert.equal(calls, 4);
    assert.equal(report.d1.status, "UNAVAILABLE");
    assert.equal(report.d1.ok, false);
    assert.equal(report.d1.rowsRead, null);
    assert.equal(report.d1.rowsWritten, null);
    assert.equal(report.d1.reason, d1Response.status === 503 ? "ANALYTICS_FAILED" : "ANALYTICS_NO_DATA");
    assert.equal(report.workers.status, "OK");
    assert.equal(report.d1.storage.status, "OK");
    assert.equal(report.d1.storage.totalBytes, 1024);
    assert.equal(report.safeToStart, false);
    assert.equal(JSON.stringify(report).includes("hidden"), false);
  }
});
