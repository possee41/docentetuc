import assert from "node:assert/strict";
import test from "node:test";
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
