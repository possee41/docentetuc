import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createClient } from "@libsql/client";
import { automationRequest } from "./fdci-automation.mjs";
import fdciWorker from "./fdci-receiver.mjs";

test("el receptor FDCI autenticado acepta el modo Turso sin binding D1", async () => {
  const secret = "I".repeat(32);
  const response = await fdciWorker.fetch(new Request("https://worker.invalid/api/internal/fdci-import", {
    method: "POST", headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
    body: JSON.stringify({ mode: "batch", items: [] }),
  }), {
    TURSO_PUBLIC_OWNER_ENABLED: "true", TURSO_PUBLIC_OWNER_SOURCES: "Capacitación Docente",
    FDCI_IMPORT_SECRET: secret, FDCI_EXTERNAL_ENABLED: "true",
  });

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "Lote inválido." });
});

test("la automatización FDCI valida estado en Turso privado sin D1", async () => {
  const client = createClient({ url: "file::memory:" });
  const keepOpen = new Proxy(client, { get(target, property) {
    if (property === "close") return () => {};
    const value = Reflect.get(target, property, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  for (const migration of ["0001_auth_identity.sql", "0002_private_account_data.sql", "0003_private_news_editorial.sql"])
    await client.executeMultiple(await readFile(new URL(`../turso/private-migrations/${migration}`, import.meta.url), "utf8"));
  const from = Math.floor(Date.now() / 7_200_000) * 7_200_000;
  await client.execute({ sql: `UPDATE fdci_automation_control SET approved_sha=?,not_before=?,not_after=?,status='IDLE' WHERE id=1`,
    args: ["a".repeat(40), new Date(from).toISOString(), new Date(from + 7_200_000).toISOString()] });
  const request = new Request("https://worker.invalid/api/internal/fdci-automation/identity", {
    headers: { "x-import-gate-owner": "12345-1", "x-fdci-automation-sha": "a".repeat(40) },
  });
  const response = await automationRequest(request, {
    AUTH_DATABASE_BACKEND: "turso", TURSO_PRIVATE_DATABASE_URL: "libsql://private.synthetic.invalid",
    TURSO_PRIVATE_AUTH_TOKEN: "synthetic", FDCI_AUTOMATION_ENABLED: "true", FDCI_AUTOMATION_SECRET: "A".repeat(32),
    FDCI_IMPORT_SECRET: "I".repeat(32), IMPORT_GATE_ALLOWED_SOURCE: "fdci",
  }, async () => true, async () => Response.json({ name: "synthetic", id: "synthetic-id" }), {
    createClient: () => keepOpen, checkResourceBudget: async () => ({ ok: true }),
  });

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { name: "synthetic", id: "synthetic-id" });
  await client.close();
});
