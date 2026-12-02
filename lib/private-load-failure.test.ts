import assert from "node:assert/strict";
import test from "node:test";
import type { PrivateAppData } from "./app-data.ts";
import { privateLoadFailure } from "./private-load-failure.ts";

test("una indisponibilidad conserva datos privados previamente autorizados", () => {
  const previous = { profile: { user_id: "user-1" }, saved: [{ publication_id: "sime:1" }] } as unknown as PrivateAppData;
  const result = privateLoadFailure(previous);
  assert.equal(result.access, "ready");
  assert.equal(result.data, previous);
});

test("una indisponibilidad inicial marca error reintentable, no sesión no autorizada", () => {
  assert.deepEqual(privateLoadFailure(null), { access: "error", data: null });
});
