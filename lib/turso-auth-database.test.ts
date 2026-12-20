import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createClient } from "@libsql/client";
import { betterAuth } from "better-auth";
import { getConfiguredAuth, type AuthBindings } from "./auth-factory.ts";
import { readAuthConfiguration } from "./auth-config.ts";
import { createPrivateAuthDatabase, readPrivateAuthDatabaseSettings } from "./turso-auth-database.ts";

const settings = {
  url: "file::memory:",
  authToken: "synthetic-only",
};

test("Better Auth usa una base libSQL aislada, guarda y recupera una sesión sin D1", async () => {
  const client = createClient(settings);
  const schema = await readFile(new URL("../turso/private-migrations/0001_auth_identity.sql", import.meta.url), "utf8");
  await client.executeMultiple(schema);
  const store = createPrivateAuthDatabase(settings, () => client);
  assert.equal(await store.hasSchema(), true);

  const bindings: AuthBindings = {
    AUTH_DATABASE_BACKEND: "turso",
    TURSO_PRIVATE_DATABASE_URL: "libsql://private.synthetic.invalid",
    TURSO_PRIVATE_AUTH_TOKEN: "synthetic-only",
    BETTER_AUTH_URL: "http://localhost:5173",
    BETTER_AUTH_SECRET: "local-only-auth-test-secret-with-enough-length",
    GOOGLE_CLIENT_ID: "synthetic.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "synthetic-only",
  };
  const config = readAuthConfiguration(bindings, "development");
  assert.equal(config.configured, true);
  if (!config.configured) return;
  const routedAuth = await getConfiguredAuth(bindings, config.value, () => store);
  assert.ok(routedAuth);
  const oauthStart = await routedAuth.handler(new Request("http://localhost:5173/api/auth/sign-in/social", {
    method: "POST",
    headers: { origin: "http://localhost:5173", "content-type": "application/json" },
    body: JSON.stringify({ provider: "google", callbackURL: "http://localhost:5173/" }),
  }));
  assert.equal(oauthStart.status, 200);
  const oauthBody = await oauthStart.json() as { url: string };
  assert.match(oauthBody.url, /^https:\/\/accounts\.google\.com\//);

  const testConfig = {
    appName: "DocenteTuc test",
    database: store.adapter,
    baseURL: "http://localhost:5173",
    secret: "local-only-auth-test-secret-with-enough-length",
    emailAndPassword: { enabled: true },
    rateLimit: { enabled: false },
    session: { cookieCache: { enabled: false } },
    advanced: { database: { generateId: "uuid" }, useSecureCookies: false, cookiePrefix: "docentetuc-private-test" },
  } as const;
  const auth = betterAuth(testConfig);
  const signup = await auth.handler(new Request("http://localhost:5173/api/auth/sign-up/email", {
    method: "POST",
    headers: { origin: "http://localhost:5173", "content-type": "application/json" },
    body: JSON.stringify({ email: "private-test@example.invalid", password: "synthetic-password-123", name: "Synthetic User" }),
  }));
  assert.equal(signup.status, 200, await signup.clone().text());
  const cookie = signup.headers.get("set-cookie")?.split(";")[0];
  assert.ok(cookie);
  const session = await auth.api.getSession({ headers: new Headers({ cookie }) });
  assert.equal(session?.user.email, "private-test@example.invalid");

  const users = await client.execute("SELECT id, email FROM user");
  const sessions = await client.execute("SELECT id, token, userId FROM session");
  assert.equal(users.rows.length, 1);
  assert.equal(sessions.rows.length, 1);
  assert.equal(users.rows[0].id, sessions.rows[0].userId);

  const restartedAuth = betterAuth(testConfig);
  const persistedSession = await restartedAuth.api.getSession({ headers: new Headers({ cookie }) });
  assert.equal(persistedSession?.user.id, session?.user.id);

  const targetClient = createClient(settings);
  await targetClient.executeMultiple(schema);
  for (const table of ["user", "account", "session", "verification"]) {
    const exported = await client.execute(`SELECT * FROM "${table}"`);
    if (!exported.rows.length) continue;
    const columns = exported.columns.map((column) => `"${column.replaceAll('"', '""')}"`).join(",");
    const placeholders = exported.columns.map(() => "?").join(",");
    for (const row of exported.rows) {
      await targetClient.execute({
        sql: `INSERT INTO "${table}" (${columns}) VALUES (${placeholders})`,
        args: Object.values(row) as (string | number | null | Uint8Array)[],
      });
    }
  }
  const targetStore = createPrivateAuthDatabase(settings, () => targetClient);
  const migratedAuth = betterAuth({ ...testConfig, database: targetStore.adapter });
  const migratedSession = await migratedAuth.api.getSession({ headers: new Headers({ cookie }) });
  assert.equal(migratedSession?.user.id, session?.user.id);
  assert.equal(migratedSession?.user.email, session?.user.email);

  await client.close();
  await targetClient.close();
});

test("el backend Turso opt-in requiere URL y token y no hace fallback implícito", () => {
  assert.equal(readPrivateAuthDatabaseSettings({ AUTH_DATABASE_BACKEND: "turso" }), null);
  assert.equal(readPrivateAuthDatabaseSettings({
    AUTH_DATABASE_BACKEND: "turso",
    TURSO_PRIVATE_DATABASE_URL: "https://user:pass@example.invalid",
    TURSO_PRIVATE_AUTH_TOKEN: "synthetic",
  }), null);
  assert.deepEqual(readPrivateAuthDatabaseSettings({
    AUTH_DATABASE_BACKEND: "turso",
    TURSO_PRIVATE_DATABASE_URL: "libsql://private.example.invalid",
    TURSO_PRIVATE_AUTH_TOKEN: "synthetic",
  }), { url: "libsql://private.example.invalid", authToken: "synthetic" });
  assert.deepEqual(readPrivateAuthDatabaseSettings({
    AUTH_DATABASE_BACKEND: "turso",
    TURSO_PRIVATE_DATABASE_URL: "http://127.0.0.1:8890/private",
    TURSO_PRIVATE_AUTH_TOKEN: "synthetic-local-only",
  }), { url: "http://127.0.0.1:8890/private", authToken: "synthetic-local-only" });
  assert.equal(readPrivateAuthDatabaseSettings({
    AUTH_DATABASE_BACKEND: "turso",
    TURSO_PRIVATE_DATABASE_URL: "http://private.example.invalid",
    TURSO_PRIVATE_AUTH_TOKEN: "synthetic",
  }), null);
  assert.equal(readPrivateAuthDatabaseSettings({ AUTH_DATABASE_BACKEND: "d1", ...settings }), null);
});

test("una base vacía o inaccesible no habilita autenticación", async () => {
  const client = createClient(settings);
  const store = createPrivateAuthDatabase(settings, () => client);
  assert.equal(await store.hasSchema(), false);
  await client.close();
});

test("el backend Turso seleccionado rechaza un esquema sin credenciales y nunca cae a D1", async () => {
  let d1Touched = false;
  const bindings = {
    AUTH_DATABASE_BACKEND: "turso",
    DB: { prepare() { d1Touched = true; throw new Error("D1 must not be touched"); } } as unknown as D1Database,
    BETTER_AUTH_URL: "http://localhost:5173",
    BETTER_AUTH_SECRET: "local-only-auth-test-secret-with-enough-length",
    GOOGLE_CLIENT_ID: "synthetic.apps.googleusercontent.com",
    GOOGLE_CLIENT_SECRET: "synthetic-only",
  };
  const config = readAuthConfiguration(bindings, "development");
  assert.equal(config.configured, true);
  if (!config.configured) return;
  await assert.rejects(getConfiguredAuth(bindings, config.value), /AUTH_BACKEND_UNAVAILABLE/);
  assert.equal(d1Touched, false);
});

test("el esquema privado conserva columnas y restricciones de la migración D1 existente", async () => {
  const privateSql = await readFile(new URL("../turso/private-migrations/0001_auth_identity.sql", import.meta.url), "utf8");
  const d1Sql = await readFile(new URL("../migrations/0013_auth_identity.sql", import.meta.url), "utf8");
  const normalize = (sql: string) => sql.replace(/^\s*--.*$/gm, "").replace(/\s+/g, " ").trim();
  assert.equal(normalize(privateSql), normalize(d1Sql));
});
