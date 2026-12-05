import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createClient } from "@libsql/client";
import { privateDatabaseFor } from "../lib/private-database-factory.ts";
import { createJuntasCheckpointGateway } from "./juntas-checkpoint-gateway.mjs";

test("Juntas guarda estado operativo privado y publica salud en Turso sin binding D1", async () => {
  const privateClient = createClient({ url: "file::memory:" }), publicClient = createClient({ url: "file::memory:" });
  for (const migration of ["0001_auth_identity.sql", "0002_private_account_data.sql", "0003_private_news_editorial.sql"])
    await privateClient.executeMultiple(await readFile(new URL(`../turso/private-migrations/${migration}`, import.meta.url), "utf8"));
  await publicClient.executeMultiple(await readFile(new URL("../turso/migrations/0001_public_catalog.sql", import.meta.url), "utf8"));
  await publicClient.executeMultiple(await readFile(new URL("../turso/migrations/0002_public_news_sync_status.sql", import.meta.url), "utf8"));
  const keepOpen = client => new Proxy(client, { get(target, property) {
    if (property === "close") return () => {};
    const value = Reflect.get(target, property, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const gateway = createJuntasCheckpointGateway({ createClient: ({ url }) => url.includes("public") ? keepOpen(publicClient) : keepOpen(privateClient),
    privateDatabaseFor, checkResourceBudget: async () => ({ ok: true }) });
  const request = new Request("https://worker.invalid/checkpoint", { method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ op: "syncSave", args: ["Comunicados", "2026-12-04T10:00:00Z", "2026-12-04T10:00:00Z", "OK", null] }) });
  const response = await gateway.fetch(request, {
    AUTH_DATABASE_BACKEND: "turso", TURSO_PRIVATE_DATABASE_URL: "libsql://private.synthetic.invalid",
    TURSO_PRIVATE_AUTH_TOKEN: "private", TURSO_DATABASE_URL: "libsql://public.synthetic.invalid",
    TURSO_SYNC_AUTH_TOKEN: "write", TURSO_PLATFORM_READ_TOKEN: "read", TURSO_PUBLIC_OWNER_ENABLED: "true",
    TURSO_PUBLIC_OWNER_SOURCES: "Padrones y Comunicados",
  });
  assert.equal(response.status, 200);
  const checkpoint = await privateClient.execute("SELECT status FROM juntas_import_checkpoint");
  assert.equal(checkpoint.rows.length, 0);
  const health = await publicClient.execute("SELECT sync_status,last_successful_sync_at FROM sync_state WHERE source='Comunicados'");
  assert.equal(health.rows[0].sync_status, "OK");
  assert.equal(health.rows[0].last_successful_sync_at, "2026-12-04T10:00:00Z");
  await privateClient.close();
  await publicClient.close();
});
