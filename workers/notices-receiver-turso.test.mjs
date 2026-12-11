import assert from "node:assert/strict";
import test from "node:test";
import { createNoticesReceiver } from "./notices-receiver.mjs";

const secret = "s".repeat(32);
const env = { AUTH_DATABASE_BACKEND: "turso", NOTICES_ENABLED: "true", NOTICES_IMPORT_SECRET: secret };
const request = authorization => new Request("https://notices.invalid/api/internal/notices/reminders", {
  method: "POST", headers: { authorization, "content-type": "application/json" },
  body: JSON.stringify({ mode: "reminders", limit: 1 }),
});

test("unauthed reminder calls never touch a database or budget", async () => {
  let checks = 0;
  const worker = createNoticesReceiver({ checkResourceBudget: async () => { checks++; throw Error("MUST_NOT_RUN"); } });
  const response = await worker.fetch(request("Bearer " + "x".repeat(32)), env);
  assert.equal(response.status, 401);
  assert.equal(checks, 0);
});

test("identity or budget failure prevents private database access", async () => {
  let opened = 0;
  const base = {
    createClient: () => { opened++; throw Error("MUST_NOT_OPEN"); },
    privateDatabaseFor: () => { throw Error("MUST_NOT_OPEN"); },
  };
  const budgetDenied = createNoticesReceiver({ ...base, checkResourceBudget: async () => ({ ok: false }) });
  assert.equal((await budgetDenied.fetch(request("Bearer " + secret), env)).status, 503);
  const identityDenied = createNoticesReceiver({ ...base, checkResourceBudget: async () => ({ ok: true }),
    verifyTursoTargets: async () => { throw Error("IDENTITY_MISMATCH"); } });
  assert.equal((await identityDenied.fetch(request("Bearer " + secret), env)).status, 503);
  assert.equal(opened, 0);
});
