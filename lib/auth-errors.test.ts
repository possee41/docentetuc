import assert from "node:assert/strict";
import test from "node:test";
import { authBackendUnavailable, authError, authStatus } from "./auth-errors.ts";

test("solo una sesión ausente se clasifica como no autenticada", () => {
  assert.equal(authError(new Error("UNAUTHENTICATED")), true);
  assert.equal(authStatus(new Error("UNAUTHENTICATED")), 401);
  for (const message of ["AUTH_BACKEND_UNAVAILABLE", "DATABASE_UNAVAILABLE", "D1_ERROR: quota exhausted", "SQLITE_BUSY", "network connection lost"]) {
    const error = new Error(message);
    assert.equal(authError(error), false, message);
    assert.equal(authBackendUnavailable(error), true, message);
    assert.equal(authStatus(error), 503, message);
  }
  assert.equal(authStatus(new Error("invalid input")), 500);
});
