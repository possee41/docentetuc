import assert from "node:assert/strict";
import test from "node:test";
import { verifyD1OperationalReadiness } from "./verify-d1-operational-readiness.mjs";

test("operational readiness retains the diagnose-only guard before provider access", async () => {
  let providerCalls = 0;
  await assert.rejects(verifyD1OperationalReadiness({
    env: { D1_TURSO_DIAGNOSE_MODE: "true", D1_TURSO_EXECUTE: "true" },
    fetcher: async () => { providerCalls++; },
    clientFactory: () => { providerCalls++; },
  }), /DIAGNOSE_READ_ONLY_GUARD_REQUIRED/);
  assert.equal(providerCalls, 0);
});
