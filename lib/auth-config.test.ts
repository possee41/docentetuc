import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { missingAuthVersionBindings, readAuthConfiguration, REQUIRED_AUTH_VERSION_BINDINGS, REQUIRED_TURSO_AUTH_VERSION_BINDINGS } from "./auth-config.ts";

const complete = {
  BETTER_AUTH_SECRET: "a-secure-test-secret-that-is-long-enough-for-auth",
  BETTER_AUTH_URL: "https://docentetuc.example.com",
  GOOGLE_CLIENT_ID: "public-client-id.apps.googleusercontent.com",
  GOOGLE_CLIENT_SECRET: "test-only-oauth-client-secret",
};

test("no considera configurada la autenticación sin secretos/credenciales", () => {
  const result = readAuthConfiguration({}, "production");
  assert.equal(result.configured, false);
  if (!result.configured) assert.deepEqual(result.missing, ["BETTER_AUTH_SECRET", "GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET"]);
});

test("acepta HTTPS y limita cookies seguras al origen configurado", () => {
  const result = readAuthConfiguration(complete, "production");
  assert.equal(result.configured, true);
  if (result.configured) {
    assert.equal(result.value.baseURL, "https://docentetuc.example.com");
    assert.equal(result.value.origin, "https://docentetuc.example.com");
    assert.equal(result.value.secureCookies, true);
  }
});

test("en producción falta BETTER_AUTH_URL se resuelve al origen propio fijado; en desarrollo sigue siendo obligatorio", () => {
  const { BETTER_AUTH_URL: _url, ...withoutUrl } = complete;
  const production = readAuthConfiguration(withoutUrl, "production");
  assert.equal(production.configured, true);
  if (production.configured) assert.equal(production.value.baseURL, "https://docentetuc.com.ar");
  const development = readAuthConfiguration(withoutUrl, "development");
  assert.equal(development.configured, false);
  if (!development.configured) assert.ok(development.missing.includes("BETTER_AUTH_URL"));
});

test("permite HTTP solamente en localhost de desarrollo", () => {
  const result = readAuthConfiguration({ ...complete, BETTER_AUTH_URL: "http://localhost:5173" }, "development");
  assert.equal(result.configured, true);
  assert.equal(readAuthConfiguration({ ...complete, BETTER_AUTH_URL: "http://docentetuc.example.com" }, "development").configured, false);
  assert.equal(readAuthConfiguration({ ...complete, BETTER_AUTH_URL: "http://localhost:5173" }, "production").configured, false);
});

test("rechaza hosts compartidos de Cloudflare para producción OAuth", () => {
  assert.equal(readAuthConfiguration({ ...complete, BETTER_AUTH_URL: "https://docentetuc.workers.dev" }, "production").configured, false);
  assert.equal(readAuthConfiguration({ ...complete, BETTER_AUTH_URL: "https://docentetuc.pages.dev" }, "production").configured, false);
});

test("la barrera de versión detecta bindings OAuth ausentes sin leer sus valores", () => {
  const activeVersionNames = [
    { name: "DB", type: "d1" },
    { name: "BETTER_AUTH_SECRET", type: "secret_text" },
    { name: "BETTER_AUTH_URL", type: "plain_text" },
    { name: "GOOGLE_CLIENT_SECRET", type: "secret_text" },
  ];
  assert.deepEqual(missingAuthVersionBindings(activeVersionNames), ["GOOGLE_CLIENT_ID"]);
  assert.deepEqual(missingAuthVersionBindings([
    ...activeVersionNames,
    { name: "BETTER_AUTH_URL", type: "plain_text" },
    { name: "GOOGLE_CLIENT_ID", type: "secret_text" },
  ]), []);
  assert.deepEqual(missingAuthVersionBindings(null), [...REQUIRED_AUTH_VERSION_BINDINGS]);
});

test("la barrera de versión permite auth Turso sin binding D1", () => {
  const metadata = (names: readonly string[]) => names.map((name) => ({ name, type: "secret_text" }));
  assert.deepEqual(missingAuthVersionBindings(metadata(REQUIRED_TURSO_AUTH_VERSION_BINDINGS), "turso"), []);
  assert.deepEqual(missingAuthVersionBindings(metadata(["DB", ...REQUIRED_AUTH_VERSION_BINDINGS]), "turso"), [
    "AUTH_DATABASE_BACKEND", "TURSO_PRIVATE_DATABASE_URL", "TURSO_PRIVATE_AUTH_TOKEN",
  ]);
});

test("la configuración web consolidada fija el URL canónico y recupera el identificador OAuth histórico", () => {
  const config = JSON.parse(readFileSync(new URL("../wrangler.cloudflare.jsonc", import.meta.url), "utf8"));
  assert.equal(config.keep_vars, true);
  assert.equal(config.vars.BETTER_AUTH_URL, "https://docentetuc.com.ar");
  assert.ok(/^[^\s]+\.apps\.googleusercontent\.com$/.test(config.vars.GOOGLE_CLIENT_ID));
});

test("la configuración web de producción preserva variables y bindings existentes", () => {
  const config = JSON.parse(readFileSync(new URL("../wrangler.1.2-web-production.jsonc", import.meta.url), "utf8"));
  assert.equal(config.keep_vars, true);
  assert.equal(config.name, "docentetuc");
});

test("rechaza secretos cortos y base URLs con rutas", () => {
  assert.equal(readAuthConfiguration({ ...complete, BETTER_AUTH_SECRET: "too-short" }, "production").configured, false);
  assert.equal(readAuthConfiguration({ ...complete, BETTER_AUTH_URL: "https://docentetuc.example.com/login" }, "production").configured, false);
});
