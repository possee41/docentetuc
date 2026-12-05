import assert from "node:assert/strict";
import test from "node:test";
import { checkScheduledTursoBudget, scheduledBudgetUnavailableResponse } from "./turso-scheduled-budget.mjs";

test("no consulta Turso cuando la tarea permanece en backend privado D1", async () => {
  let checks = 0;
  assert.deepEqual(await checkScheduledTursoBudget({}, "retention", async () => { checks++; }),
    { ok: true, skipped: "private-backend-not-turso" });
  assert.equal(checks, 0);
});

test("retención consulta el guard organizacional antes de operar en Turso", async () => {
  let received;
  const result = await checkScheduledTursoBudget({ AUTH_DATABASE_BACKEND: "turso", TURSO_PLATFORM_READ_TOKEN: "synthetic" },
    "retention", async env => { received = env; return { ok: true, metrics: [] }; });
  assert.equal(received.TURSO_PLATFORM_READ_TOKEN, "synthetic");
  assert.deepEqual(result, { ok: true });
});

test("push aplica el guard si Turso es backend privado o público", async () => {
  let checks = 0;
  const check = async () => { checks++; return { ok: true }; };
  assert.equal((await checkScheduledTursoBudget({ AUTH_DATABASE_BACKEND: "turso", PUBLIC_APP_BACKEND: "d1" }, "push", check)).ok, true);
  assert.equal((await checkScheduledTursoBudget({ AUTH_DATABASE_BACKEND: "d1", PUBLIC_APP_BACKEND: "turso" }, "push", check)).ok, true);
  assert.equal(checks, 2);
  assert.deepEqual(await checkScheduledTursoBudget({ AUTH_DATABASE_BACKEND: "d1", PUBLIC_APP_BACKEND: "d1" }, "push", check),
    { ok: true, skipped: "turso-not-used" });
});

test("presupuesto indisponible queda bloqueado con respuesta genérica y no-store", async () => {
  const result = await checkScheduledTursoBudget({ AUTH_DATABASE_BACKEND: "turso", PUBLIC_APP_BACKEND: "turso" },
    "push", async () => ({ ok: false, reason: "USAGE_API_UNAVAILABLE" }));
  assert.deepEqual(result, { ok: false, reason: "USAGE_API_UNAVAILABLE" });
  const response = scheduledBudgetUnavailableResponse();
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { error: "Proceso pausado por el control de recursos." });
});
