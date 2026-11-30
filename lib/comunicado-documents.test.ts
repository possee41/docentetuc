import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { COMUNICADO_PAGE_QUERY, COMUNICADOS_PAGE_QUERY, comunicadoDocuments } from "./comunicado-documents.ts";

test("consulta paginada no pierde comunicados fuera del límite general de 1500", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE publications (id TEXT PRIMARY KEY, source TEXT, kind TEXT, category TEXT, title TEXT, metadata TEXT)");
  const insert = db.prepare("INSERT INTO publications VALUES (?, 'Padrones y Comunicados', 'junta', 'Comunicados', ?, '{}')");
  db.exec("BEGIN");
  for (let index = 0; index < 1601; index++) insert.run(`notice:com:${String(index).padStart(4, "0")}`, `Comunicado ${index}`);
  db.exec("COMMIT");
  let cursor = "", count = 0;
  for (;;) {
    const page = db.prepare(COMUNICADO_PAGE_QUERY).all(cursor) as { id: string }[];
    const batch = page.slice(0, 200);
    count += batch.length;
    if (page.length <= 200) break;
    cursor = batch.at(-1)!.id;
  }
  assert.equal(count, 1601);
  db.close();
});

test("el alias plural usa la misma consulta", () => {
  assert.equal(COMUNICADOS_PAGE_QUERY, COMUNICADO_PAGE_QUERY);
});

test("filtra comunicados sin mezclar padrones", () => {
  const items = [
    { id: "a", kind: "junta", category: "Comunicados" },
    { id: "b", kind: "junta", category: "Padrones" },
  ] as any;
  assert.deepEqual(comunicadoDocuments(items).map((item) => item.id), ["a"]);
});
