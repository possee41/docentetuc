import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createClient } from "@libsql/client";
import { privateDatabaseFor } from "../lib/private-database-factory.ts";
import { createNewsOnlyGateway } from "./news-only-gateway.mjs";
import { storeNewsStatus, validNewsStatus } from "./news-source-receiver.mjs";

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

test("News persiste un estado acotado y conserva el último éxito", async () => {
  const client = createClient({ url: "file::memory:" });
  await client.executeMultiple(await readFile(new URL("../turso/private-migrations/0001_auth_identity.sql", import.meta.url), "utf8"));
  await client.executeMultiple(await readFile(new URL("../turso/private-migrations/0002_private_account_data.sql", import.meta.url), "utf8"));
  await client.executeMultiple(await readFile(new URL("../turso/private-migrations/0003_private_news_editorial.sql", import.meta.url), "utf8"));
  const database = privateDatabaseFor({ AUTH_DATABASE_BACKEND: "turso",
    TURSO_PRIVATE_DATABASE_URL: "libsql://private.synthetic.invalid", TURSO_PRIVATE_AUTH_TOKEN: "synthetic" }, () => client);
  const env = { AUTH_DATABASE_BACKEND: "turso", __NEWS_PRIVATE_DATABASE: database };
  const body = { mode: "status", status: "partial", observedAt: "2026-12-11T12:00:00Z", pendingCandidates: 3,
    sources: [{ key: "feed", status: "OK", articles: 2, latestPublishedAt: "2026-12-11T11:00:00Z", errorType: null }] };
  assert.equal(validNewsStatus(body), true);
  assert.equal(validNewsStatus({ ...body, pendingCandidates: -1 }), false);
  assert.equal(validNewsStatus({ ...body, mode: "batch" }), false);
  await storeNewsStatus(env, body);
  let row = await client.execute("SELECT status,pending_candidates,last_successful_at FROM news_sync_status WHERE id=1");
  assert.equal(row.rows[0].status, "partial");
  assert.equal(row.rows[0].pending_candidates, 3);
  assert.equal(row.rows[0].last_successful_at, null);
  await storeNewsStatus(env, { ...body, status: "success", observedAt: "2026-12-11T13:00:00Z" });
  row = await client.execute("SELECT status,last_successful_at FROM news_sync_status WHERE id=1");
  assert.equal(row.rows[0].status, "success");
  assert.equal(row.rows[0].last_successful_at, "2026-12-11T13:00:00.000Z");
  await client.close();
});
