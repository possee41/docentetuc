import assert from "node:assert/strict";
import test from "node:test";
import { tursoActivationResponse, tursoScheduledActivationClosed } from "./turso-activation-gate.mjs";

const request = (path, method = "GET") => new Request(`https://docentetuc.test${path}`, { method });
const env = { AUTH_DATABASE_BACKEND: "turso", TURSO_PRODUCTION_ENABLED: "false" };

test("mantiene lectores públicos Turso accesibles mientras el corte está cerrado", () => {
  for (const path of ["/api/public-app", "/api/public-app/trainings", "/api/news", "/api/search", "/api/boards/padrones", "/api/sime", "/api/notices"]) {
    assert.equal(tursoActivationResponse(request(path), env), null, path);
  }
});

test("cierra autenticación, datos privados y todas las mutaciones hasta la activación explícita", async () => {
  for (const req of [request("/api/auth/status"), request("/api/app"), request("/api/community/posts"),
    request("/api/installations/current"), request("/api/public-app", "POST")]) {
    const response = tursoActivationResponse(req, env);
    assert.equal(response?.status, 503);
    assert.deepEqual(await response?.json(), { error: "TURSO_ACTIVATION_CLOSED" });
  }
  assert.equal(tursoScheduledActivationClosed(env), true);
});

test("el mantenimiento bloquea API y rutas no API antes de ejecutar la aplicación y pausa cron", async () => {
  const frozen = { ...env, TURSO_PRODUCTION_ENABLED: "true", DOCENTETUC_MAINTENANCE_MODE: "true" };
  for (const path of ["/api/public-app", "/", "/noticias", "/_next/data/example.json"]) {
    const response = tursoActivationResponse(request(path), frozen);
    assert.equal(response?.status, 503, path);
    assert.deepEqual(await response?.json(), { error: "MAINTENANCE_MODE" });
  }
  assert.equal(tursoScheduledActivationClosed(frozen), true);
});

test("tras habilitar Turso no conserva un fallback D1 del gate", () => {
  const active = { ...env, TURSO_PRODUCTION_ENABLED: "true" };
  assert.equal(tursoActivationResponse(request("/api/app"), active), null);
  assert.equal(tursoScheduledActivationClosed(active), false);
});

test("el gate de Turso no altera el runtime legado que todavía usa D1", () => {
  assert.equal(tursoActivationResponse(request("/api/app"), { DB: {}, AUTH_DATABASE_BACKEND: "d1" }), null);
});
