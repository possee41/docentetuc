import assert from "node:assert/strict";
import test from "node:test";
import worker from "./public-source-receiver.mjs";

test("el receptor de catálogos públicos se bloquea durante mantenimiento", async () => {
  const response = await worker.fetch(new Request("https://worker.invalid/api/internal/public-source-import/juntas", { method: "POST" }), {
    DOCENTETUC_MAINTENANCE_MODE: "true",
  });

  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "MAINTENANCE_MODE" });
});

test("el receptor autenticado de catálogos públicos permite modo Turso sin binding D1", async () => {
  const secret = "P".repeat(32);
  const response = await worker.fetch(new Request("https://worker.invalid/api/internal/public-source-import/cenet", {
    method: "POST",
    headers: { authorization: `Bearer ${secret}`, "content-type": "application/json" },
    body: JSON.stringify({ mode: "batch", items: [] }),
  }), {
    TURSO_PUBLIC_OWNER_ENABLED: "true",
    TURSO_PUBLIC_OWNER_SOURCES: "CeNET / INET",
    CENET_IMPORT_SECRET: secret,
  });

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "Lote inválido." });
});
