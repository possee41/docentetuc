import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createClient } from "@libsql/client";
import { privateDatabaseFor } from "../lib/private-database-factory.ts";
import { createSourceImportGateway } from "./source-import-gateway.mjs";

test("el freeze operativo bloquea el gateway compartido de importación antes de consultar bases", async () => {
  const gateway = createSourceImportGateway();
  const response = await gateway.fetch(new Request("https://worker.invalid/api/internal/import-identity?source=sime"),
    { DOCENTETUC_MAINTENANCE_MODE: "true" });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "MAINTENANCE_MODE" });
});

test("el gateway no acepta la identidad D1 migrada como identidad Turso", async () => {
  let opened = 0;
  const gateway = createSourceImportGateway({
    checkResourceBudget: async () => ({ ok: true }),
    verifyTursoTargets: async () => { throw new Error("TURSO_IDENTITY_PRIVATE_METADATA_MISMATCH"); },
    createClient: () => { opened++; throw new Error("must not open"); },
    privateDatabaseFor: () => { throw new Error("must not open"); },
  });
  const response = await gateway.fetch(new Request("https://worker.invalid/api/internal/import-identity?source=sime"), {
    AUTH_DATABASE_BACKEND: "turso", TURSO_PRIVATE_DATABASE_URL: "libsql://wrong.invalid",
    TURSO_PRIVATE_AUTH_TOKEN: "synthetic", IMPORT_GATE_LEASE_REQUIRED: "true",
    IMPORT_DATABASE_NAME: "docentetuc-db", IMPORT_DATABASE_ID: "baaf5886-0123-4948-96da-aa7106424549",
  });
  assert.equal(response.status, 503);
  assert.equal(opened, 0);
});

test("el gateway común valida identidad y almacenamiento de leases en Turso privado sin D1", async () => {
  const client = createClient({ url: "file::memory:" });
  for (const migration of ["0001_auth_identity.sql", "0002_private_account_data.sql", "0003_private_news_editorial.sql"])
    await client.executeMultiple(await readFile(new URL(`../turso/private-migrations/${migration}`, import.meta.url), "utf8"));
  await client.execute({ sql: "INSERT INTO import_gateway_identity(id,database_name,database_id) VALUES(1,?,?)",
    args: ["synthetic-private", "synthetic-id"] });
  const keepOpen = new Proxy(client, { get(target, property) {
    if (property === "close") return () => {};
    const value = Reflect.get(target, property, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const gateway = createSourceImportGateway({ createClient: () => keepOpen, privateDatabaseFor,
    checkResourceBudget: async () => ({ ok: true }),
    verifyTursoTargets: async () => ({ verified: true, targets: { private: { name: "synthetic-private", id: "synthetic-id" } } }) });
  const secret = "S".repeat(32);
  const response = await gateway.fetch(new Request("https://worker.invalid/api/internal/import-identity?source=sime", {
    headers: { authorization: `Bearer ${secret}` },
  }), {
    AUTH_DATABASE_BACKEND: "turso", TURSO_PRIVATE_DATABASE_URL: "libsql://private.synthetic.invalid",
    TURSO_PRIVATE_AUTH_TOKEN: "synthetic", IMPORT_GATE_LEASE_REQUIRED: "true", IMPORT_GATE_ALLOWED_SOURCE: "sime",
    IMPORT_DATABASE_NAME: "synthetic-private", IMPORT_DATABASE_ID: "synthetic-id", SIME_IMPORT_SECRET: secret,
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { name: "synthetic-private", id: "synthetic-id" });
  const legacyIdentity = await gateway.fetch(new Request("https://worker.invalid/api/internal/import-identity?source=sime", {
    headers: { authorization: `Bearer ${secret}` },
  }), {
    AUTH_DATABASE_BACKEND: "turso", TURSO_PRIVATE_DATABASE_URL: "libsql://private.synthetic.invalid",
    TURSO_PRIVATE_AUTH_TOKEN: "synthetic", IMPORT_GATE_LEASE_REQUIRED: "true", IMPORT_GATE_ALLOWED_SOURCE: "sime",
    IMPORT_DATABASE_NAME: "docentetuc-db", IMPORT_DATABASE_ID: "baaf5886-0123-4948-96da-aa7106424549",
    SIME_IMPORT_SECRET: secret,
  });
  assert.equal(legacyIdentity.status, 503);
  assert.deepEqual(await legacyIdentity.json(), { error: "DATABASE_IDENTITY_MISMATCH" });
  const noPublicOwner = await gateway.fetch(new Request("https://worker.invalid/api/internal/sime-import", {
    method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" }, body: "{}",
  }), {
    AUTH_DATABASE_BACKEND: "turso", TURSO_PRIVATE_DATABASE_URL: "libsql://private.synthetic.invalid",
    TURSO_PRIVATE_AUTH_TOKEN: "synthetic", IMPORT_GATE_LEASE_REQUIRED: "true", IMPORT_GATE_ALLOWED_SOURCE: "sime",
    IMPORT_DATABASE_NAME: "synthetic-private", IMPORT_DATABASE_ID: "synthetic-id", SIME_IMPORT_SECRET: secret,
  });
  assert.equal(noPublicOwner.status, 503);
  assert.deepEqual(await noPublicOwner.json(), { error: "PUBLIC_CATALOG_OWNER_REQUIRED" });
  const gateRequest = action => new Request("https://worker.invalid/api/internal/import-gate", {
    method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
    body: JSON.stringify({ source: "sime", action, owner: "local-owner", ttlSeconds: 60 }),
  });
  assert.equal((await gateway.fetch(gateRequest("open"), {
    AUTH_DATABASE_BACKEND: "turso", TURSO_PRIVATE_DATABASE_URL: "libsql://private.synthetic.invalid",
    TURSO_PRIVATE_AUTH_TOKEN: "synthetic", IMPORT_GATE_LEASE_REQUIRED: "true", IMPORT_GATE_ALLOWED_SOURCE: "sime",
    IMPORT_DATABASE_NAME: "synthetic-private", IMPORT_DATABASE_ID: "synthetic-id", SIME_IMPORT_SECRET: secret,
  })).status, 200);
  assert.equal((await client.execute("SELECT opened_by FROM import_gate_lease WHERE id=1")).rows[0].opened_by, "local-owner");
  assert.equal((await gateway.fetch(gateRequest("close"), {
    AUTH_DATABASE_BACKEND: "turso", TURSO_PRIVATE_DATABASE_URL: "libsql://private.synthetic.invalid",
    TURSO_PRIVATE_AUTH_TOKEN: "synthetic", IMPORT_GATE_LEASE_REQUIRED: "true", IMPORT_GATE_ALLOWED_SOURCE: "sime",
    IMPORT_DATABASE_NAME: "synthetic-private", IMPORT_DATABASE_ID: "synthetic-id", SIME_IMPORT_SECRET: secret,
  })).status, 200);
  assert.equal((await client.execute("SELECT id FROM import_gate_lease")).rows.length, 0);
  await client.close();
});
