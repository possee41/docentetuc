import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createClient } from "@libsql/client";
import { privateDatabaseFor } from "../lib/private-database-factory.ts";
import { createNewsOnlyGateway } from "./news-only-gateway.mjs";

test("el freeze operativo bloquea también el gateway editorial", async () => {
  const gateway = createNewsOnlyGateway();
  const response = await gateway.fetch(new Request("https://worker.invalid/api/internal/import-identity?source=news"),
    { DOCENTETUC_MAINTENANCE_MODE: "true" });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "MAINTENANCE_MODE" });
});

test("el gateway News valida identidad y lease en Turso privado sin binding D1", async () => {
  const client = createClient({ url: "file::memory:" });
  await client.executeMultiple(await readFile(new URL("../turso/private-migrations/0001_auth_identity.sql", import.meta.url), "utf8"));
  await client.executeMultiple(await readFile(new URL("../turso/private-migrations/0002_private_account_data.sql", import.meta.url), "utf8"));
  await client.executeMultiple(await readFile(new URL("../turso/private-migrations/0003_private_news_editorial.sql", import.meta.url), "utf8"));
  await client.execute({ sql: "INSERT INTO import_gateway_identity(id,database_name,database_id) VALUES(1,?,?)",
    args: ["synthetic-private", "synthetic-id"] });
  const gateway = createNewsOnlyGateway({ createClient: () => client, privateDatabaseFor,
    checkResourceBudget: async () => ({ ok: true }),
    verifyTursoTargets: async () => ({ verified: true, targets: { private: { name: "synthetic-private", id: "synthetic-id" } } }) });
  const secret = "A".repeat(32);
  const request = new Request("https://worker.invalid/api/internal/import-identity?source=news", {
    headers: { authorization: `Bearer ${secret}` },
  });
  const response = await gateway.fetch(request, {
    AUTH_DATABASE_BACKEND: "turso", TURSO_PRIVATE_DATABASE_URL: "libsql://private.synthetic.invalid", TURSO_PRIVATE_AUTH_TOKEN: "synthetic",
    IMPORT_GATE_LEASE_REQUIRED: "true", IMPORT_DATABASE_NAME: "synthetic-private", IMPORT_DATABASE_ID: "synthetic-id",
    NEWS_IMPORT_SECRET: secret,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { name: "synthetic-private", id: "synthetic-id" });
  await client.close();
});
