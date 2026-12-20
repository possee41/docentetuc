import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { normalizeSimeVacancy } from "./sime-publications.ts";
import { applySimeDetail } from "./sime-publications.ts";
import { parseSimeCatalogFilters, passesSimeCatalogFilters, simeCatalogPage, SIME_CATALOG_ACTIVE_SQL, type SimeCatalogFilters } from "./sime-catalog.ts";
import { officialMetadata } from "./official-publication.ts";
import type { Publication } from "./types.ts";

const now = new Date("2026-10-22T15:00:00Z");
const boardNames = ["Inicial y Primaria", "Secundaria", "Técnica, Agrotécnica y No Formal", "Superior, Especial y Artística"];
const filters: SimeCatalogFilters = { query: "", junta: "todas", character: "todos", view: "todas" };

test("recorre SIME por junta, palabras y estado sin duplicados ni tope oculto", async () => {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("CREATE TABLE publications(id TEXT PRIMARY KEY,source TEXT,external_id TEXT,kind TEXT,title TEXT,summary TEXT,level TEXT,area TEXT,junta TEXT,location TEXT,shift TEXT,character TEXT,metadata TEXT,status TEXT,normalized_status TEXT,starts_at TEXT,ends_at TEXT,updated_at TEXT); CREATE INDEX idx_publications_source_external ON publications(source,external_id)");
  const insert = sqlite.prepare("INSERT INTO publications VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
  sqlite.exec("BEGIN");
  for (let n = 1; n <= 501; n++) {
    const juntaId = n % 4 + 1;
    const vacancy = { id: n, codigo: `PDVC-20261022-${n}`, caracter: n % 2 ? "SUPLENTE" : "INTERINO", fechaPublicacionInicio: "22/10/2026 08:00", fechaPublicacionFin: n === 1 ? "22/10/2026 09:00" : "23/10/2026 18:00", cargos: n === 2 || n === 500 ? "[9000306/00] ESC. 172 - MAESTRO DE JARDIN" : "[9000306/00] ESC. 172 - PRECEPTOR", abierto: true };
    let item = normalizeSimeVacancy(vacancy, boardNames[juntaId - 1], juntaId, undefined, now);
    applySimeDetail(item, { descripcion: "Inscripción online por SIME" }, now.toISOString());
    item = normalizeSimeVacancy(vacancy, boardNames[juntaId - 1], juntaId, item.metadata, now);
    insert.run(item.id, item.source, item.externalId, item.kind, item.title, item.summary, item.level, item.area, item.junta, item.location, item.shift, item.character, item.metadata || "{}", item.status, item.status, item.startsAt, item.endsAt, now.toISOString());
  }
  sqlite.exec("COMMIT");
  const db = { prepare: (sql: string) => ({ bind: (...values: string[]) => ({ all: async <T>() => ({ results: sqlite.prepare(sql).all(...values) as T[] }) }) }) };
  async function collect(selected: SimeCatalogFilters) {
    let cursor = "";
    const ids: string[] = [];
    let scanned = 0;
    do {
      const page = await simeCatalogPage(db, selected, cursor, now);
      ids.push(...page.items.map(item => item.id));
      scanned += page.scanned;
      cursor = page.nextCursor || "";
    } while (cursor);
    assert.equal(new Set(ids).size, ids.length);
    return { ids, scanned };
  }
  assert.deepEqual((await collect({ ...filters, query: "jardin maestro", junta: "inicial-primaria", character: "Interino" })).ids, ["sime:500"]);
  assert.deepEqual((await collect({ ...filters, view: "finalizadas" })).ids, ["sime:1"]);
  const all = await collect(filters);
  assert.equal(all.ids.length, 500);
  assert.equal(all.scanned, 501);
  assert.ok(all.ids.includes("sime:2"));
  assert.ok(all.ids.includes("sime:500"));
  const plan = sqlite.prepare(`EXPLAIN QUERY PLAN ${"SELECT * FROM publications WHERE source='SIME' AND kind='vacante' AND external_id<? ORDER BY external_id DESC LIMIT 121"}`).all("\uffff") as { detail: string }[];
  assert.ok(plan.some(row => row.detail.includes("idx_publications_source_external")), JSON.stringify(plan));
  for (const junta of ["inicial-primaria", "secundaria", "tecnica", "superior-especial-artistica"]) {
    assert.ok((await collect({ ...filters, junta })).ids.length > 100, junta);
  }
  assert.throws(() => parseSimeCatalogFilters(new URLSearchParams("junta=otra")));
  await assert.rejects(simeCatalogPage(db, filters, "bad-cursor", now));
  sqlite.close();
});

test("la vista activa omite historial finalizado estandarizado sin páginas vacías", async () => {
  const sqlite = new DatabaseSync(":memory:");
  try {
    sqlite.exec(`CREATE TABLE publications(id TEXT PRIMARY KEY,source TEXT,external_id TEXT,kind TEXT,category TEXT,title TEXT,summary TEXT,level TEXT,area TEXT,junta TEXT,location TEXT,shift TEXT,character TEXT,status TEXT,normalized_status TEXT,starts_at TEXT,ends_at TEXT,metadata TEXT,updated_at TEXT);
      CREATE INDEX idx_publications_source_external ON publications(source,external_id)`);
    const insert = sqlite.prepare("INSERT INTO publications VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
    const observation = new Date("2026-12-22T12:00:00-03:00");
    const add = (n: number, juntaId: number, normalized: string, start: string, end: string) => {
      const vacancy = { id: n, codigo: `PDVC-20261222-${n}`, caracter: "INTERINO", fechaPublicacionInicio: start,
        fechaPublicacionFin: end, cargos: `[9000306/00] ESC. 172 - MAESTRO DE JARDIN ${n}`, abierto: true };
      const item = normalizeSimeVacancy(vacancy, boardNames[juntaId - 1], juntaId, undefined, observation);
      insert.run(item.id, item.source, item.externalId, item.kind, item.category, item.title, item.summary, item.level,
        item.area, item.junta, item.location, item.shift, item.character, item.status, normalized,
        item.startsAt, item.endsAt, item.metadata || "{}", observation.toISOString());
    };
    sqlite.exec("BEGIN");
    for (let n = 1; n <= 3000; n++) add(n, n % 4 + 1, "EXPIRED", "01/10/2026 08:00", "02/10/2026 18:00");
    for (let n = 5000; n < 5025; n++) add(n, n % 4 + 1, "ACTIVE", "22/12/2026 08:00", "23/12/2026 18:00");
    sqlite.exec("COMMIT");
    const db = { prepare: (sql: string) => ({ bind: (...values: string[]) => ({ all: async <T>() => ({ results: sqlite.prepare(sql).all(...values) as T[] }) }) }) };
    const pages: Array<{ items: number; scanned: number; nextCursor: string | null }> = [];
    const ids: string[] = [];
    let cursor = "";
    do {
      const page = await simeCatalogPage(db, filters, cursor, observation);
      pages.push({ items: page.items.length, scanned: page.scanned, nextCursor: page.nextCursor });
      ids.push(...page.items.map(item => item.id!));
      cursor = page.nextCursor || "";
    } while (cursor);
    assert.equal(pages.length, 2);
    assert.deepEqual(pages.map(page => page.items), [20, 5]);
    assert.ok(pages.every(page => page.items > 0));
    assert.equal(pages[1].nextCursor, null);
    assert.equal(pages.reduce((total, page) => total + page.scanned, 0), 25);
    assert.equal(ids.length, 25);
    assert.equal(new Set(ids).size, 25);
    const plan = sqlite.prepare(`EXPLAIN QUERY PLAN ${SIME_CATALOG_ACTIVE_SQL}`).all("\uffff", observation.toISOString()) as { detail: string }[];
    assert.ok(plan.some(row => row.detail.includes("idx_publications_source_external")), JSON.stringify(plan));
    const filtered = await simeCatalogPage(db, { ...filters, query: "inexistente" }, "", observation);
    assert.deepEqual(filtered, { items: [], scanned: 25, nextCursor: null });
  } finally { sqlite.close(); }
});

test("SIME con procedimiento pendiente se clasifica por sus fechas oficiales y no por abierto", () => {
  const vacancy = { id: 146553, codigo: "PDVC-20261210-147498", caracter: "INTERINO",
    fechaPublicacionInicio: "14/12/2026 16:00", fechaPublicacionFin: "16/12/2026 16:00", abierto: false,
    cargos: "[9000340/00] INSTITUTO DE ENSEÑANZA SUPERIOR AGUILARES - 2HS. DE DIDACTICA DE LAS CIENCIAS SOCIALES [3 / A # TURNO NOCHE] - 239820, [9000340/00] INSTITUTO DE ENSEÑANZA SUPERIOR AGUILARES - 1HS. DE DIDACTICA DE LAS CIENCIAS SOCIALES [3 / A # TURNO NOCHE] - 426165" };
  const during = new Date("2026-12-16T16:08:00Z");
  let item = normalizeSimeVacancy(vacancy, boardNames[3], 4, undefined, during);
  applySimeDetail(item, { descripcion: "DESIGNACIÓN PRESENCIAL" }, "2026-12-16T04:15:14.922Z");
  item = normalizeSimeVacancy(vacancy, boardNames[3], 4, item.metadata, during);
  assert.deepEqual(officialMetadata(item)?.topics, ["CLASIFICACION_PENDIENTE"]);
  assert.equal(officialMetadata(item)?.positions?.length, 2);
  const stored = item as unknown as Publication;
  assert.equal(passesSimeCatalogFilters(stored, filters, during), true);
  assert.equal(passesSimeCatalogFilters(stored, { ...filters, view: "finalizadas" }, during), false);
  const closed = new Date("2026-12-16T19:00:00Z");
  assert.equal(passesSimeCatalogFilters(stored, filters, closed), false);
  assert.equal(passesSimeCatalogFilters(stored, { ...filters, view: "finalizadas" }, closed), true);
});

test("el endpoint SIME usa el lector público seleccionable y no abre D1 al elegir Turso", () => {
  const route = readFileSync(new URL("../app/api/sime/route.ts", import.meta.url), "utf8");
  assert.match(route, /getPublicReadDatabase\(getD1, env as PublicAppSettings\)/);
});
