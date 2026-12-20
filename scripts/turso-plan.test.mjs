import test from "node:test";
import assert from "node:assert/strict";
import { isTursoFreePlan, tursoUsageAllowsPreflight } from "./turso-plan.mjs";

test("Turso Free accepts the API plan labels free and starter only", () => {
  assert.equal(isTursoFreePlan("free"), true);
  assert.equal(isTursoFreePlan("starter"), true);
  assert.equal(isTursoFreePlan("STARTER"), true);
  assert.equal(isTursoFreePlan("pro"), false);
  assert.equal(isTursoFreePlan(undefined), false);
});

test("organization starter subscription allows preflight only with complete safe metrics", () => {
  const report = { scope: "organization", organizationBudgetEnforced: true, maxPercent: 75,
    subscription: { plan: "starter", freePlanConfirmed: true, overages: false },
    metrics: Array.from({ length: 4 }, () => ({ percent: 20 })) };
  assert.equal(tursoUsageAllowsPreflight(report), true);
  assert.equal(tursoUsageAllowsPreflight({ ...report, subscription: { ...report.subscription, plan: "pro" } }), false);
  assert.equal(tursoUsageAllowsPreflight({ ...report, metrics: report.metrics.slice(1) }), false);
  assert.equal(tursoUsageAllowsPreflight({ ...report, subscription: { ...report.subscription, overages: true } }), false);
  assert.equal(tursoUsageAllowsPreflight({ ...report, metrics: report.metrics.map((metric, index) => index === 0
    ? { ...metric, percent: 74, projectedPercent: 75 } : metric) }), false);
});
