import assert from "node:assert/strict";
import test from "node:test";
import { passesSimeCatalogFilters, simeCatalogPage, SIME_CATALOG_SQL } from "./sime-catalog.ts";
import type { Publication } from "./types.ts";

const vacancy = (id: string, junta = "Secundaria", title = "PROFESOR DE MATEMÁTICA EN ESCUELA") => ({
  id: `sime:${id}`, source: "SIME", external_id: id, kind: "vacante", category: "Procedimiento pendiente de verificar", title, summary: "Inscripción oficial docente", level: junta, area: title, junta,
  location: "", shift: "MAÑANA", character: "SUPLENTE", starts_at: "2026-11-29T08:00:00-03:00", ends_at: "2026-12-02T08:00:00-03:00", registration_open_at: "2026-11-29T08:00:00-03:00", registration_close_at: "2026-12-02T08:00:00-03:00",
  status: "vigente", source_status: "vigente", normalized_status: "ACTIVE", official_url: "https://sime.educaciontuc.gov.ar/Vacantes/Detalle/1", metadata: '{"official":{"version":1,"entity":"opportunity","topics":["CLASIFICACION_PENDIENTE"]}}', removed_at: null,
} as Publication);

test("el catálogo aplica filtros por junta, estado y todas las palabras sin depender del límite global", async () => {
  const item = vacancy("123", "Secundaria", "ESCUELA CENTRAL - PROFESOR DE MATEMÁTICA");
  const filters = { query: "profesor matematica", junta: "secundaria", character: "Suplente", view: "todas" as const };
  assert.equal(passesSimeCatalogFilters(item, filters, new Date("2026-11-29T12:00:00-03:00")), true);
  assert.equal(passesSimeCatalogFilters(item, { ...filters, query: "profesor inexistente" }), false);
  assert.equal(passesSimeCatalogFilters(item, { ...filters, junta: "tecnica" }), false);
  assert.match(SIME_CATALOG_SQL, /source='SIME'[\s\S]*LIMIT 121/);
  const seen: string[] = [];
  const db = { prepare(sql: string) { assert.equal(sql, SIME_CATALOG_SQL); return { bind(cursor: string) { seen.push(cursor); return { async all<T>() { return { results: [item] as T[] }; } }; } }; } };
  const page = await simeCatalogPage(db, filters);
  assert.deepEqual(seen, ["\uffff"]);
  assert.deepEqual(page.items.map(row => row.id), [item.id]);
  assert.equal(page.nextCursor, null);
  assert.equal("scanned" in page, false);
  assert.equal("rowsRead" in page, false);
});

test("el cursor rechaza entradas fuera del namespace SIME", async () => {
  const db = { prepare() { return { bind() { return { async all() { return { results: [] }; } }; } }; } };
  await assert.rejects(() => simeCatalogPage(db, { query: "", junta: "todas", character: "todos", view: "todas" }, "infd:1"), /Cursor inválido/);
});

test("la falta de fechas queda desconocida y no se reclasifica como finalizada", () => {
  const item = { ...vacancy("124"), normalized_status: "UNKNOWN", source_status: "sin verificar", status: "sin verificar", starts_at: null, ends_at: null, registration_open_at: null, registration_close_at: null };
  assert.equal(passesSimeCatalogFilters(item, { query: "", junta: "todas", character: "todos", view: "todas" }), true);
  assert.equal(passesSimeCatalogFilters(item, { query: "", junta: "todas", character: "todos", view: "finalizadas" }), false);
});

test("las páginas continúan estrictamente antes del cursor sin repetir oportunidades", async () => {
  const rows = Array.from({ length: 121 }, (_, index) => vacancy(String(200 - index)));
  const db = { prepare() { return { bind(cursor: string) { const ceiling = cursor === "\uffff" ? Infinity : Number(cursor.slice(5)); return { async all<T>() { return { results: rows.filter(row => Number(row.external_id) < ceiling) as T[] }; } }; } }; } };
  const filters = { query: "", junta: "todas", character: "todos", view: "todas" as const };
  const first = await simeCatalogPage(db, filters);
  assert.equal(first.items.length, 20);
  assert.equal(first.nextCursor, "sime:181");
  const second = await simeCatalogPage(db, filters, first.nextCursor!);
  assert.equal(second.items[0].id, "sime:180");
  assert.equal(first.items.some(row => second.items.some(next => next.id === row.id)), false);
});
