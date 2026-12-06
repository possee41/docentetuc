import assert from "node:assert/strict";
import test from "node:test";
import { privateDatabaseFor } from "./private-database-factory.ts";

test("D1 queda como modo de compatibilidad explícito por omisión", () => {
  const d1 = {} as D1Database;
  assert.equal(privateDatabaseFor({ DB: d1 }, () => { throw new Error("unexpected client"); }), d1);
  assert.equal(privateDatabaseFor({ AUTH_DATABASE_BACKEND: "d1", DB: d1 }, () => { throw new Error("unexpected client"); }), d1);
});

test("selector privado explícito desconocido falla cerrado y no toca D1", () => {
  let d1Touched = false;
  const d1 = { prepare() { d1Touched = true; throw new Error("D1_MUST_NOT_BE_TOUCHED"); } } as unknown as D1Database;
  for (const backend of ["tursoo", ""]) {
    assert.throws(() => privateDatabaseFor({ AUTH_DATABASE_BACKEND: backend, DB: d1 }, () => { throw new Error("unexpected client"); }), /DATABASE_UNAVAILABLE/);
  }
  assert.equal(d1Touched, false);
});

test("Turso seleccionado falla cerrado y no vuelve a D1 si falta configuración", () => {
  const d1 = {} as D1Database;
  let calls = 0;
  assert.throws(() => privateDatabaseFor({ AUTH_DATABASE_BACKEND: "turso", DB: d1 }, () => {
    calls++;
    throw new Error("unexpected client");
  }), /DATABASE_UNAVAILABLE/);
  assert.equal(calls, 0);
});

test("la configuración Turso construye y reutiliza el adaptador por entorno", () => {
  const bindings = { AUTH_DATABASE_BACKEND: " Turso ", TURSO_PRIVATE_DATABASE_URL: "libsql://private.test", TURSO_PRIVATE_AUTH_TOKEN: "synthetic" };
  let calls = 0;
  const createClient = () => {
    calls++;
    return { execute: async () => ({ columns: [], rows: [] }), batch: async () => [], executeMultiple: async () => undefined } as never;
  };
  const first = privateDatabaseFor(bindings, createClient);
  assert.equal(privateDatabaseFor(bindings, createClient), first);
  assert.equal(calls, 1);
});
