import assert from "node:assert/strict";
import test from "node:test";
import { readPersonalPublications } from "./personal-publications-reader.ts";

function db(handler: (sql: string, args: unknown[]) => unknown[]) {
  return {
    prepare(sql: string) {
      let args: unknown[] = [];
      return { bind(...values: unknown[]) { args = values; return { async all<T>() { return { results: handler(sql, args) as T[] }; } }; } };
    },
  };
}

test("Turso hidrata publicaciones solo por IDs privados y no envía relaciones personales", async () => {
  const privateSql: string[] = [], publicSql: string[] = [];
  const privateDb = db((sql) => { privateSql.push(sql); return [{ publication_id: "sime:1" }, { publication_id: "sime:1" }, { publication_id: "fdci:2" }]; });
  const publicDb = db((sql, args) => { publicSql.push(sql); return args.map(id => ({ id, kind: "vacante" })); });
  const result = await readPersonalPublications(privateDb, publicDb, { PUBLIC_APP_BACKEND: "turso" }, "user-private-1");

  assert.equal(privateSql.length, 1);
  assert.match(privateSql[0], /saved_publications/);
  assert.doesNotMatch(privateSql[0], /profiles|email|account|sessions/i);
  assert.equal(publicSql.length, 1);
  assert.match(publicSql[0], /WHERE id IN \(\?,\?\)/);
  assert.deepEqual(result.results.map(row => row.id), ["sime:1", "fdci:2"]);
});

test("modo D1 también separa relaciones privadas de la consulta de publicaciones", async () => {
  let privateQuery = "", publicQuery = "";
  const privateDb = db(sql => { privateQuery = sql; return [{ publication_id: "sime:1" }]; });
  const publicDb = db(sql => { publicQuery = sql; return [{ id: "sime:1" }]; });
  const result = await readPersonalPublications(privateDb, publicDb, { PUBLIC_APP_BACKEND: "d1" }, "user-1");
  assert.match(privateQuery, /UNION SELECT publication_id FROM training_reminders/);
  assert.match(publicQuery, /FROM publications WHERE id IN/);
  assert.deepEqual(result.results, [{ id: "sime:1" }]);
});
