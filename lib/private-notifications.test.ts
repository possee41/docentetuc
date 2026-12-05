import assert from "node:assert/strict";
import test from "node:test";
import { privateNotifications, readPrivateNotification } from "./private-notifications.ts";

test("las notificaciones propagan la indisponibilidad sin fallback silencioso", async () => {
  let queries = 0;
  const db = { batch: async () => [], prepare() { queries++; return { bind: (...args: (string | number)[]) => ({
    all: async () => { assert.deepEqual(args, ["owner", "owner"]); return { results: [] }; },
    run: async () => ({}),
  }) }; } };
  assert.deepEqual(await privateNotifications(db, "owner"), { results: [] });
  assert.equal(queries, 1);
  for (const message of ["DATABASE_UNAVAILABLE", "SQLITE_IOERR", "AUTH_DENIED"]) {
    const failed = { prepare: () => { throw Error(message); } } as unknown as Parameters<typeof privateNotifications>[0];
    await assert.rejects(privateNotifications(failed, "owner"), new RegExp(message));
  }
  for (const id of [0, NaN, 1.2, Infinity]) await assert.rejects(readPrivateNotification(db, "owner", id), /INVALID_NOTIFICATION_ID/);
});
