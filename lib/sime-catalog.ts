import { matchesCharacter, matchesJunta, OFFICIAL_CHARACTERS, OFFICIAL_JUNTAS } from "./juntas.ts";
import { hasOfficialTopic } from "./official-publication.ts";
import { publicationLifecycleForDisplay } from "./personalized-catalog.ts";
import { publicationMatchesQuery } from "./personalized-filters.ts";
import type { Publication } from "./types.ts";

export type SimeCatalogFilters = { query: string; junta: string; character: string; view: "todas" | "finalizadas" };
export const SIME_CATALOG_SCAN_SIZE = 120;
export const SIME_CATALOG_PAGE_SIZE = 20;
// The (source, external_id) index bounds this cursor walk to SIME rows.
export const SIME_CATALOG_SQL = `SELECT * FROM publications WHERE source='SIME' AND kind='vacante' AND external_id<? ORDER BY external_id DESC LIMIT ${SIME_CATALOG_SCAN_SIZE + 1}`;
// Standardized import statuses plus an already elapsed official end date prove
// that a row can only belong to "finalizadas". Keeping this coarse predicate in
// SQL avoids transferring and parsing thousands of historical rows while the
// exact lifecycle/query rules still run below for the returned candidates.
export const SIME_CATALOG_ACTIVE_FILTER_SQL = `NOT (
  COALESCE(normalized_status,'') IN ('CLOSED','EXPIRED','REMOVED_FROM_SOURCE')
  AND ends_at IS NOT NULL
  AND COALESCE(julianday(ends_at) < julianday(?), 0) = 1
)`;
export const SIME_CATALOG_ACTIVE_SQL = `SELECT * FROM publications WHERE source='SIME' AND kind='vacante' AND external_id<? AND ${SIME_CATALOG_ACTIVE_FILTER_SQL} ORDER BY external_id DESC LIMIT ${SIME_CATALOG_SCAN_SIZE + 1}`;

export function parseSimeCatalogFilters(params: URLSearchParams) {
  const filters: SimeCatalogFilters = { query: params.get("query") || "", junta: params.get("junta") || "todas", character: params.get("character") || "todos", view: params.get("view") === "finalizadas" ? "finalizadas" : "todas" };
  if (filters.query.length > 120 || !["todas", ...OFFICIAL_JUNTAS.map(item => item.id)].includes(filters.junta)
    || !["todos", ...OFFICIAL_CHARACTERS].includes(filters.character)
    || ![null, "todas", "finalizadas"].includes(params.get("view"))) throw new Error("Filtros inválidos.");
  return filters;
}

export function passesSimeCatalogFilters(item: Publication, filters: SimeCatalogFilters, now = new Date()) {
  if (!hasOfficialTopic(item, "INSCRIPCION_SIME") && !hasOfficialTopic(item, "CLASIFICACION_PENDIENTE")) return false;
  const lifecycle = publicationLifecycleForDisplay(item, now);
  const finished = ["CLOSED", "EXPIRED", "REMOVED_FROM_SOURCE"].includes(lifecycle);
  return (filters.view === "finalizadas" ? finished : !finished)
    && (filters.junta === "todas" || matchesJunta(item, filters.junta as typeof OFFICIAL_JUNTAS[number]["id"]))
    && (filters.character === "todos" || matchesCharacter(item.character, filters.character as typeof OFFICIAL_CHARACTERS[number]))
    && publicationMatchesQuery(item, filters.query, now);
}

type CatalogDB = { prepare(sql: string): { bind(...values: string[]): { all<T>(): Promise<{ results: T[] }> } } };

export async function simeCatalogPage(db: CatalogDB, filters: SimeCatalogFilters, cursor = "", now = new Date()) {
  if (cursor && !/^sime:\d+$/.test(cursor)) throw new Error("Cursor inválido.");
  const activeView = filters.view !== "finalizadas";
  const statement = db.prepare(activeView ? SIME_CATALOG_ACTIVE_SQL : SIME_CATALOG_SQL);
  const rows = await statement.bind(cursor ? cursor.slice("sime:".length) : "\uffff", ...(activeView ? [now.toISOString()] : [])).all<Publication>();
  const items: Publication[] = [];
  let scanned = 0;
  for (const item of rows.results.slice(0, SIME_CATALOG_SCAN_SIZE)) {
    scanned++;
    if (item.kind === "vacante" && passesSimeCatalogFilters(item, filters, now)) items.push(item);
    if (items.length === SIME_CATALOG_PAGE_SIZE) break;
  }
  return { items, scanned, nextCursor: scanned < rows.results.length ? rows.results[scanned - 1].id : null };
}
