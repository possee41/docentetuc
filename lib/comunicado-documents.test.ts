import assert from "node:assert/strict";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import { COMUNICADO_PAGE_SIZE, buildComunicadoPageQuery, comunicadoDocuments } from "./comunicado-documents.ts";
import { boardItems } from "./board-view.ts";
import { newOfficial, withOfficial } from "./official-publication.ts";
import type { BoardPublication } from "./board-view.ts";

function setupDatabase() {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE publications (id TEXT PRIMARY KEY, source TEXT, kind TEXT, category TEXT, title TEXT, summary TEXT, junta TEXT, metadata TEXT, source_published_at TEXT, updated_at TEXT)");
  return db;
}

test("la consulta real pagina 20 registros sin omisiones ni duplicados", () => {
  const db = setupDatabase();
  const insert = db.prepare("INSERT INTO publications VALUES (?, 'Padrones y Comunicados', 'junta', 'Comunicados', ?, ?, ?, ?, ?, ?)");
  db.exec("BEGIN");
  for (let index = 0; index < 45; index++) {
    const day = String(20 - Math.floor(index / 3)).padStart(2, "0");
    insert.run(`notice:${index}`, `Comunicado ${index}`, `Resumen ${index}`, index % 2 === 0 ? "Secundaria" : "Inicial y Primaria", "{}", `2026-10-${day}`, "2026-10-11");
  }
  db.exec("COMMIT");

  const seen = new Set();
  let cursor = "";
  let total = 0;
  for (;;) {
    const { sql, params } = buildComunicadoPageQuery({ cursor, range: "all" });
    const rows = db.prepare(sql).all(...params) as { id: string; source_published_at: string | null }[];
    const page = rows.slice(0, COMUNICADO_PAGE_SIZE);
    assert.ok(page.length <= COMUNICADO_PAGE_SIZE);
    for (const row of page) {
      assert.equal(seen.has(row.id), false);
      seen.add(row.id);
    }
    total += page.length;
    if (rows.length <= COMUNICADO_PAGE_SIZE) break;
    cursor = `${page[page.length - 1].source_published_at}|${page[page.length - 1].id}`;
  }
  assert.equal(total, 45);
  assert.equal(seen.size, 45);
  db.close();
});

test("el filtro de 7 días excluye registros antiguos", () => {
  const db = setupDatabase();
  const insert = db.prepare("INSERT INTO publications VALUES (?, 'Padrones y Comunicados', 'junta', 'Comunicados', ?, '', ?, '{}', ?, '2026-10-11')");
  insert.run("recent", "Reciente", "Secundaria", new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString());
  insert.run("old", "Antiguo", "Secundaria", new Date(Date.now() - 31 * 24 * 60 * 60 * 1000).toISOString());
  const { sql, params } = buildComunicadoPageQuery({ range: "7" });
  const rows = db.prepare(sql).all(...params) as { id: string }[];
  assert.deepEqual(rows.map((row) => row.id), ["recent"]);
  db.close();
});

test("la búsqueda ignora mayúsculas y conserva tildes", () => {
  const db = setupDatabase();
  const insert = db.prepare("INSERT INTO publications VALUES (?, 'Padrones y Comunicados', 'junta', 'Comunicados', ?, ?, ?, '{}', ?, '2026-10-11')");
  insert.run("a", "Comunicado Técnica", "Detalle", "Técnica, Agrotécnica y No Formal", "2026-10-10");
  insert.run("b", "Otro aviso", "Detalle", "Secundaria", "2026-10-10");
  const { sql, params } = buildComunicadoPageQuery({ q: "técnica" });
  const rows = db.prepare(sql).all(...params) as { id: string }[];
  assert.deepEqual(rows.map((row) => row.id), ["a"]);
  db.close();
});

test("los registros sin fecha quedan disponibles en Todos", () => {
  const db = setupDatabase();
  const insert = db.prepare("INSERT INTO publications VALUES (?, 'Padrones y Comunicados', 'junta', 'Comunicados', ?, '', ?, '{}', NULL, '2026-10-11')");
  insert.run("undated", "Sin fecha", "Secundaria");
  const { sql, params } = buildComunicadoPageQuery({ range: "all" });
  const rows = db.prepare(sql).all(...params) as { id: string }[];
  assert.deepEqual(rows.map((row) => row.id), ["undated"]);
  db.close();
});

test("el filtro por Junta usa portalPlacements", () => {
  const db = setupDatabase();
  const metadata = JSON.stringify({ official: { portalPlacements: [{ junta: "Secundaria" }] } });
  const insert = db.prepare("INSERT INTO publications VALUES (?, 'Padrones y Comunicados', 'junta', 'Comunicados', ?, '', 'Inicial y Primaria', ?, ?, '2026-10-11')");
  insert.run("placed", "Con placement", metadata, "2026-10-10");
  const { sql, params } = buildComunicadoPageQuery({ junta: "Secundaria" });
  const rows = db.prepare(sql).all(...params) as { id: string }[];
  assert.deepEqual(rows.map((row) => row.id), ["placed"]);
  db.close();
});

test("boardItems conserva avisos históricos solo con allComunicados", () => {
  const metadata = newOfficial("notice", "Inicial", []);
  metadata.topics = ["OTRO_COMUNICADO"];
  const item: BoardPublication = { id: "old", kind: "junta", category: "Comunicados", source_published_at: "2020-01-01",
    metadata: withOfficial("{}", metadata), updated_at: "2026-10-08", starts_at: null, ends_at: null, removed_at: null, normalized_status: "ACTIVE" };
  const now = new Date("2026-10-09T12:00:00Z");
  assert.deepEqual(boardItems([item], "comunicados", now).map((x) => x.id), []);
  assert.deepEqual(boardItems([item], "comunicados", now, { allComunicados: true }).map((x) => x.id), ["old"]);
});

test("filtra comunicados sin mezclar padrones", () => {
  const items = [
    { id: "a", kind: "junta", category: "Comunicados" },
    { id: "b", kind: "junta", category: "Padrones" },
  ] as unknown as Parameters<typeof comunicadoDocuments>[0];
  assert.deepEqual(comunicadoDocuments(items).map((item) => item.id), ["a"]);
});
