import { matchesCharacter, matchesJunta, OFFICIAL_CHARACTERS, OFFICIAL_JUNTAS } from "./juntas.ts";
import { hasOfficialTopic } from "./official-publication.ts";
import { publicationLifecycle } from "./publication-lifecycle.ts";
import type { Publication } from "./types.ts";

export type SimeCatalogFilters = { query: string; junta: string; character: string; view: "todas" | "finalizadas" };
export const SIME_CATALOG_SCAN_SIZE = 120;
export const SIME_CATALOG_PAGE_SIZE = 20;
export const SIME_CATALOG_SQL = `SELECT * FROM publications WHERE kind='vacante' AND source='SIME' AND id<? ORDER BY id DESC LIMIT ${SIME_CATALOG_SCAN_SIZE + 1}`;
const normalize = (value: string) => value.toLocaleLowerCase("es").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim().replace(/\s+/g, " ");

export function parseSimeCatalogFilters(params: URLSearchParams): SimeCatalogFilters {
  const filters = { query: params.get("query") || "", junta: params.get("junta") || "todas", character: params.get("character") || "todos", view: params.get("view") === "finalizadas" ? "finalizadas" as const : "todas" as const };
  if (filters.query.length > 120 || !["todas", ...OFFICIAL_JUNTAS.map(item => item.id)].includes(filters.junta)
    || !["todos", ...OFFICIAL_CHARACTERS].includes(filters.character)
    || ![null, "todas", "finalizadas"].includes(params.get("view"))) throw new Error("Filtros inválidos.");
  return filters;
}

function lifecycle(item: Publication, now: Date) {
  return publicationLifecycle({ normalizedStatus: item.normalized_status, sourceStatus: item.source_status || item.status, sourceStatusIsExplicit: true,
    registrationOpenAt: item.registration_open_at || item.starts_at, registrationCloseAt: item.registration_close_at || item.ends_at,
    expiresAt: item.expires_at || item.ends_at, dateStatus: "confirmed", now });
}

export function passesSimeCatalogFilters(item: Publication, filters: SimeCatalogFilters, now = new Date()) {
  if ((item.removed_at && filters.view !== "finalizadas") || (!hasOfficialTopic(item, "INSCRIPCION_SIME") && !hasOfficialTopic(item, "CLASIFICACION_PENDIENTE"))) return false;
  const state = lifecycle(item, now), finished = ["CLOSED", "EXPIRED", "REMOVED_FROM_SOURCE"].includes(state);
  const searchable = normalize([item.title, item.summary, item.area, item.junta, item.level, item.location, item.character, item.metadata].join(" "));
  const terms = normalize(filters.query).split(" ").filter(Boolean);
  return (filters.view === "finalizadas" ? finished : !finished)
    && (filters.junta === "todas" || matchesJunta(item, filters.junta as typeof OFFICIAL_JUNTAS[number]["id"]))
    && (filters.character === "todos" || matchesCharacter(item.character, filters.character as typeof OFFICIAL_CHARACTERS[number]))
    && terms.every(term => searchable.includes(term));
}

type CatalogDB = { prepare(sql: string): { bind(...values: string[]): { all<T>(): Promise<{ results: T[]; meta?: { rows_read?: number } }> } } };
export async function simeCatalogPage(db: CatalogDB, filters: SimeCatalogFilters, cursor = "", now = new Date()) {
  if (cursor && !/^sime:\d+$/.test(cursor)) throw new Error("Cursor inválido.");
  const result = await db.prepare(SIME_CATALOG_SQL).bind(cursor || "\uffff").all<Publication>();
  const items: Publication[] = []; let scanned = 0;
  for (const item of result.results.slice(0, SIME_CATALOG_SCAN_SIZE)) {
    scanned++;
    if (passesSimeCatalogFilters(item, filters, now)) items.push(item);
    if (items.length === SIME_CATALOG_PAGE_SIZE) break;
  }
  return { items, nextCursor: scanned < result.results.length ? result.results[scanned - 1]?.id || null : null };
}
