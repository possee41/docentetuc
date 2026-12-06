import assert from "node:assert/strict";
import test from "node:test";
import { getConfiguredAuth, type AuthBindings } from "./auth-factory.ts";
import type { AuthConfiguration } from "./auth-config.ts";

test("auth rechaza un selector privado desconocido antes de consultar D1", async () => {
  let d1Touched = false, tursoClientCreated = false;
  const bindings: AuthBindings = {
    AUTH_DATABASE_BACKEND: "tursoo",
    DB: { prepare() { d1Touched = true; throw new Error("D1_MUST_NOT_BE_TOUCHED"); } } as unknown as D1Database,
  };
  const config: AuthConfiguration = {
    baseURL: "https://docentetuc.example.invalid", origin: "https://docentetuc.example.invalid",
    secret: "synthetic-auth-secret-long-enough-for-this-test", googleClientId: "synthetic", googleClientSecret: "synthetic",
    secureCookies: true,
  };

  await assert.rejects(getConfiguredAuth(bindings, config, (() => {
    tursoClientCreated = true;
    throw new Error("TURSO_CLIENT_MUST_NOT_BE_CREATED");
  }) as never), /AUTH_BACKEND_UNAVAILABLE/);
  assert.equal(d1Touched, false);
  assert.equal(tursoClientCreated, false);
});
