import assert from "node:assert/strict";
import test from "node:test";
import { observeD1Analytics } from "./observe-d1-analytics.mjs";

const accountId = "6bbc3dae7e111660f0c835677ceffb69";
const databaseId = "baaf5886-0123-4948-96da-aa7106424549";
const now = Date.parse("2026-12-08T05:00:00.000Z");
const token = "synthetic-cloudflare-analytics-token";

test("observation reads one D1 Analytics dataset and distinguishes target metrics", async () => {
  const requests = [];
  const report = await observeD1Analytics({ token, accountId, databaseId, now, fetcher: async (url, init) => {
    requests.push({ url: String(url), init });
    return Response.json({ data: { viewer: { accounts: [{ d1AnalyticsAdaptiveGroups: [{
      sum: { rowsRead: 3, rowsWritten: 2 },
      dimensions: { databaseId, datetimeFifteenMinutes: "2026-12-08T04:45:00Z" },
    }] }] } } });
  } });

  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, "https://api.cloudflare.com/client/v4/graphql");
  assert.equal(requests[0].init.method, "POST");
  assert.equal(JSON.parse(requests[0].init.body).variables.account, accountId);
  assert.match(JSON.parse(requests[0].init.body).query, /d1AnalyticsAdaptiveGroups/);
  assert.doesNotMatch(JSON.parse(requests[0].init.body).query, /\bmutation\b/i);
  assert.equal(report.status, "available");
  assert.equal(report.query.graphqlRequests, 1);
  assert.equal(report.query.start, "2026-12-08T00:00:00.000Z");
  assert.equal(report.accountUsage.rowsRead, 3);
  assert.deepEqual(report.targetDatabase, {
    observed: true, rowsRead: 3, rowsWritten: 2, groups: 1, observedThrough: "2026-12-08T04:45:00.000Z",
  });
  assert.equal(report.execution.sqlStatements, 0);
  assert.equal(report.execution.mutationAttempted, false);
  assert.equal(JSON.stringify(report).includes(token), false);
});

test("empty Analytics remains unknown and never becomes zero usage", async () => {
  let requests = 0;
  const report = await observeD1Analytics({ token, accountId, databaseId, now, fetcher: async () => {
    requests++;
    return Response.json({ data: { viewer: { accounts: [{ d1AnalyticsAdaptiveGroups: [] }] } } });
  } });

  assert.equal(requests, 1);
  assert.equal(report.status, "unknown");
  assert.equal(report.reason, "ANALYTICS_NO_DATA");
  assert.equal(report.query.graphqlRequests, 1);
  assert.equal(report.accountUsage, null);
  assert.equal(report.targetDatabase.rowsRead, null);
  assert.equal(report.execution.mutationAttempted, false);
});

test("observation refuses any account or database other than the fixed D1 target without a request", async () => {
  let requests = 0;
  const report = await observeD1Analytics({ token, accountId: "b".repeat(32), databaseId, now,
    fetcher: async () => { requests++; throw new Error("must not send request"); },
  });

  assert.equal(requests, 0);
  assert.equal(report.status, "unavailable");
  assert.equal(report.reason, "D1_ANALYTICS_OBSERVATION_TARGET_MISMATCH");
  assert.equal(report.query.graphqlRequests, 0);
});

test("missing credentials remain unavailable without claiming a GraphQL request", async () => {
  let requests = 0;
  const report = await observeD1Analytics({ token: "", accountId, databaseId, now,
    fetcher: async () => { requests++; throw new Error("must not send request"); },
  });

  assert.equal(requests, 0);
  assert.equal(report.status, "unknown");
  assert.equal(report.reason, "CLOUDFLARE_API_TOKEN_REQUIRED");
  assert.equal(report.query.graphqlRequests, 0);
});
