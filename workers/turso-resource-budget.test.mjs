import assert from "node:assert/strict";
import test from "node:test";
import { checkTursoFreeResourceBudget } from "./turso-resource-budget.mjs";

const usage = { rows_read: 100, rows_written: 20, storage_bytes: 1024, bytes_synced: 0 };

test("presupuesto Turso acepta plan Free local sintético con métricas completas y sobrecuotas apagadas", async () => {
  const calls = [];
  const fetcher = async url => {
    calls.push(String(url));
    return String(url).endsWith("/usage")
      ? Response.json({ organization: { usage } })
      : Response.json({ subscription: { plan: "free", overages: false } });
  };
  const result = await checkTursoFreeResourceBudget({ TURSO_PLATFORM_READ_TOKEN: "synthetic",
    TURSO_PLATFORM_API_BASE: "http://127.0.0.1:8890", TURSO_LOCAL_SYNTHETIC_MODE: "true" }, fetcher);
  assert.equal(result.ok, true);
  assert.deepEqual(calls, ["http://127.0.0.1:8890/v1/organizations/possee41/usage",
    "http://127.0.0.1:8890/v1/organizations/possee41/subscription"]);
});

test("API de presupuesto solo admite HTTP local en modo explícitamente sintético", async () => {
  let calls = 0;
  const fetcher = async () => { calls++; return Response.json({}); };
  const remote = await checkTursoFreeResourceBudget({ TURSO_PLATFORM_READ_TOKEN: "synthetic",
    TURSO_PLATFORM_API_BASE: "http://api.example.test", TURSO_LOCAL_SYNTHETIC_MODE: "true" }, fetcher);
  assert.deepEqual(remote, { ok: false, reason: "BUDGET_CONFIGURATION_INVALID" });
  assert.equal(calls, 0);
});

test("métricas ausentes y sobrecuotas activadas bloquean el presupuesto", async () => {
  const env = { TURSO_PLATFORM_READ_TOKEN: "synthetic", TURSO_PLATFORM_API_BASE: "http://localhost:8890",
    TURSO_LOCAL_SYNTHETIC_MODE: "true" };
  const missing = await checkTursoFreeResourceBudget(env, async url => String(url).endsWith("/usage")
    ? Response.json({ organization: { usage: { rows_read: 0 } } })
    : Response.json({ subscription: { plan: "free", overages: false } }));
  assert.deepEqual(missing, { ok: false, reason: "USAGE_METRIC_MISSING" });
  const overages = await checkTursoFreeResourceBudget(env, async url => String(url).endsWith("/usage")
    ? Response.json({ organization: { usage } }) : Response.json({ subscription: { plan: "free", overages: true } }));
  assert.deepEqual(overages, { ok: false, reason: "OVERAGES_MUST_BE_DISABLED" });
});
