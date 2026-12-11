import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createClient } from "@libsql/client";
import { privateDatabaseFor } from "../lib/private-database-factory.ts";
import { createSourceImportGateway } from "./source-import-gateway.mjs";

test("FDCI lease y checkpoint sobreviven reintentos en Turso privado sin binding D1", async t => {
  const client = createClient({ url: "file::memory:" });
  t.after(() => client.close());
  for (const migration of ["0001_auth_identity.sql", "0002_private_account_data.sql", "0003_private_news_editorial.sql"])
    await client.executeMultiple(await readFile(new URL(`../turso/private-migrations/${migration}`, import.meta.url), "utf8"));
  const from = Math.floor(Date.now() / 7_200_000) * 7_200_000;
  const sha = "a".repeat(40), secret = "synthetic_automation_secret_1234567890", owner = "123-1";
  await client.execute({
    sql: "INSERT INTO import_gateway_identity(id,database_name,database_id) VALUES(1,?,?)",
    args: ["synthetic-private", "synthetic-id"],
  });
  await client.execute({
    sql: "UPDATE fdci_automation_control SET status='IDLE',approved_sha=?,not_before=?,not_after=? WHERE id=1",
    args: [sha, new Date(from).toISOString(), new Date(from + 86_400_000).toISOString()],
  });

  let budgetChecks = 0, clientCreations = 0;
  const keepOpen = new Proxy(client, { get(target, property) {
    if (property === "close") return () => {};
    const value = Reflect.get(target, property, target);
    return typeof value === "function" ? value.bind(target) : value;
  } });
  const gateway = createSourceImportGateway({
    createClient: () => { clientCreations++; return keepOpen; },
    privateDatabaseFor,
    checkResourceBudget: async () => { budgetChecks++; return { ok: true }; },
    verifyTursoTargets: async () => ({ verified: true, targets: { private: { name: "synthetic-private", id: "synthetic-id" } } }),
  });
  const env = {
    AUTH_DATABASE_BACKEND: "turso",
    TURSO_PRIVATE_DATABASE_URL: "libsql://private.synthetic.invalid",
    TURSO_PRIVATE_AUTH_TOKEN: "synthetic-token",
    IMPORT_DATABASE_NAME: "synthetic-private",
    IMPORT_DATABASE_ID: "synthetic-id",
    IMPORT_GATE_ALLOWED_SOURCE: "fdci",
    IMPORT_GATE_ENABLED: "false",
    IMPORT_GATE_LEASE_REQUIRED: "true",
    FDCI_AUTOMATION_ENABLED: "true",
    FDCI_AUTOMATION_SECRET: secret,
    FDCI_IMPORT_SECRET: "synthetic_manual_import_secret_123456",
  };
  const send = (op, body, runOwner = owner) => gateway.fetch(new Request(
    `https://worker.invalid/api/internal/fdci-automation/${op}`,
    { method: "POST", headers: {
      authorization: `Bearer ${secret}`,
      "content-type": "application/json",
      "x-import-gate-owner": runOwner,
      "x-fdci-automation-sha": sha,
    }, body: JSON.stringify(body) },
  ), env);

  const opened = await send("start", { source: "fdci", action: "open", owner, ttlSeconds: 600 });
  assert.equal(opened.status, 200);
  const initialLease = await client.execute("SELECT source,opened_by,expires_at FROM import_gate_lease WHERE id=1");
  assert.equal(initialLease.rows[0].source, "fdci");
  assert.equal(initialLease.rows[0].opened_by, owner);

  assert.equal((await send("start", { source: "fdci", action: "open", owner, ttlSeconds: 600 })).status, 200);
  assert.equal((await send("start", { source: "fdci", action: "open", owner: "124-1", ttlSeconds: 600 }, "124-1")).status, 409);
  assert.equal((await client.execute("SELECT expires_at FROM import_gate_lease WHERE id=1")).rows[0].expires_at,
    initialLease.rows[0].expires_at, "same-owner retry does not extend the lease");

  const checkpoint = op => send("checkpoint", op);
  assert.equal((await checkpoint({ op: "get" })).status, 200);
  const upper = "000000000001:000000000001";
  const started = await (await checkpoint({ op: "start", revision: 0, upper })).json();
  assert.equal(started.state.revision, 1);
  const advanced = await (await checkpoint({ op: "advance", revision: 1, after: upper, failed: false, code: null })).json();
  assert.equal(advanced.state.revision, 2);
  const finishResponse = await checkpoint({ op: "finish", revision: 2 });
  assert.equal(finishResponse.status, 200);
  const finished = await finishResponse.json();
  assert.equal(finished.state.cycle, 2);
  assert.equal(finished.state.last_cycle_status, "OK");

  assert.equal((await send("close", { source: "fdci", action: "close", owner })).status, 200);
  assert.equal((await send("finish", { success: true, reason: "COMPLETE" })).status, 200);
  const finalControl = (await client.execute("SELECT status,last_slot,publication_attempts FROM fdci_automation_control WHERE id=1")).rows[0];
  assert.equal(finalControl.status, "IDLE");
  assert.notEqual(finalControl.last_slot, -1);
  assert.equal(finalControl.publication_attempts, 0);
  assert.equal((await client.execute("SELECT id FROM import_gate_lease")).rows.length, 0);

  assert.equal(clientCreations, budgetChecks, "one client and one resource preflight per external operation; delegated operations reuse them");
  assert.equal(clientCreations, 9);
});

test("fallo del control de presupuesto bloquea la automatización antes de abrir Turso", async () => {
  let openedConnections = 0;
  const gateway = createSourceImportGateway({
    createClient: () => { openedConnections++; throw new Error("connection must not open"); },
    checkResourceBudget: async () => ({ ok: false, reason: "USAGE_HEADROOM_LOW" }),
  });
  const response = await gateway.fetch(new Request("https://worker.invalid/api/internal/import-gate", {
    method: "POST", headers: { authorization: `Bearer ${"S".repeat(32)}`, "content-type": "application/json" },
    body: JSON.stringify({ source: "sime", action: "open", owner: "test-owner", ttlSeconds: 60 }),
  }), {
    AUTH_DATABASE_BACKEND: "turso",
    TURSO_PRIVATE_DATABASE_URL: "libsql://private.synthetic.invalid",
    TURSO_PRIVATE_AUTH_TOKEN: "synthetic-token",
    IMPORT_DATABASE_NAME: "synthetic-private", IMPORT_DATABASE_ID: "synthetic-id",
    IMPORT_GATE_LEASE_REQUIRED: "true", IMPORT_GATE_ALLOWED_SOURCE: "sime", SIME_IMPORT_SECRET: "S".repeat(32),
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "TURSO_RESOURCE_BUDGET_BLOCKED" });
  assert.equal(openedConnections, 0);
});
