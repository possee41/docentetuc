import type { Publication } from "./types.ts";
import { PUBLICATION_VISIBILITY_SQL, isPublicPublication } from "./publication-visibility.ts";
import { officialMetadata, type OfficialMetadata } from "./official-publication.ts";

export type PublicBoardDb = {
  prepare: (sql: string) => { bind: (...args: unknown[]) => { all: <T>() => Promise<{ results: T[] }> } };
};

const parseDate = (value: string | null | undefined): number => {
  if (!value) return NaN;
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value) ? `${value.replace(" ", "T")}Z` : value;
  return Date.parse(normalized);
};

const formatIso = (value: string | null | undefined): string | null => {
  const parsed = parseDate(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
};

export async function readLastUpdatedAt(db: PublicBoardDb,
  sources: string[] = ["SIME", "Llamados abiertos", "Padrones", "Comunicados"]): Promise<string | null> {
  const rows = (await db.prepare(`SELECT source,last_attempt_at,last_successful_sync_at FROM sync_state
    WHERE source IN (${sources.map(() => "?").join(",")})`).bind(...sources).all<{
      source: string; last_attempt_at: string | null; last_successful_sync_at: string | null }>()).results;
  let latest = 0;
  for (const row of rows) for (const value of [row.last_successful_sync_at, row.last_attempt_at]) {
    const parsed = parseDate(value);
    if (Number.isFinite(parsed) && parsed > latest) latest = parsed;
  }
  return latest ? new Date(latest).toISOString() : null;
}

function simeEvent(row: Publication, facts: OfficialMetadata): Publication | null {
  const designation = facts.facts.designation;
  if (!designation || designation.status !== "reported") return null;
  const startsAt = designation.precision === "datetime" ? designation.value : `${designation.value.slice(0, 10)}T00:00:00-03:00`;
  if (!Number.isFinite(Date.parse(startsAt))) return null;
  const official: OfficialMetadata = { ...facts, entity: "event", topics: ["ACTO_DESIGNACION"],
    relatedIds: [...new Set([...facts.relatedIds, row.id])], facts: { ...facts.facts } };
  const metadata = { ...JSON.parse(row.metadata || "{}"), official };
  return { ...row, id: `acto:${row.id}`, external_id: `acto:${row.external_id}`, kind: "junta",
    category: "Actos de designación", title: `Acto de designación · ${row.title}`.slice(0, 500),
    summary: official.facts.instructions?.value || row.summary, location: official.facts.location?.value || row.location,
    starts_at: startsAt, ends_at: null, status: "Fecha informada por fuente oficial", normalized_status: "UPCOMING",
    source_published_at: null, metadata: JSON.stringify(metadata) };
}

export function simeActoFromPublication(row: Publication, now = new Date()): Publication | null {
  if (row.source !== "SIME" || row.removed_at || !isPublicPublication(row)) return null;
  const facts = officialMetadata(row);
  if (!facts || facts.entity !== "opportunity") return null;
  const act = simeEvent(row, facts);
  return act && Date.parse(act.starts_at || "") >= now.getTime() ? act : null;
}

export function simeCallFromPublication(row: Publication, now = new Date()): Publication | null {
  if (row.source !== "SIME" || row.category !== "Llamado abierto" || row.removed_at || !isPublicPublication(row)) return null;
  const close = Math.max(parseDate(row.registration_close_at), parseDate(row.ends_at));
  if (!Number.isFinite(close) || close < now.getTime()) return null;
  return { ...row, category: "Llamados abiertos", normalized_status: close > now.getTime() ? "ACTIVE" : "CLOSED" };
}

export async function actosPage(request: Request, readDb: () => PublicBoardDb) {
  const url = new URL(request.url);
  const junta = url.searchParams.get("junta") || "todas";
  try {
    const db = readDb(), now = new Date();
    const juntas = (await db.prepare(`SELECT * FROM publications WHERE source='Padrones y Comunicados'
      AND kind='junta' AND category='Actos de designación' AND removed_at IS NULL AND ${PUBLICATION_VISIBILITY_SQL}
      ORDER BY starts_at DESC, id LIMIT 200`).bind().all<Publication>()).results;
    const sime = (await db.prepare(`SELECT * FROM publications WHERE source='SIME' AND removed_at IS NULL
      AND json_valid(metadata) AND json_extract(metadata,'$.official.facts.designation.value') IS NOT NULL
      AND ${PUBLICATION_VISIBILITY_SQL} ORDER BY updated_at DESC LIMIT 200`).bind().all<Publication>()).results;
    const items = [...juntas.filter((row) => row.starts_at && Date.parse(row.starts_at) >= now.getTime()),
      ...sime.map((row) => simeActoFromPublication(row, now)).filter((row): row is Publication => Boolean(row))]
      .filter((row) => junta === "todas" || matchesJunta(row, junta))
      .sort((a, b) => (Date.parse(a.starts_at || "") || Number.MAX_SAFE_INTEGER) - (Date.parse(b.starts_at || "") || Number.MAX_SAFE_INTEGER))
      .slice(0, 50);
    return Response.json({ items, nextCursor: null, lastUpdatedAt: await readLastUpdatedAt(db, ["SIME", "Comunicados", "Llamados abiertos"]) },
      { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[api/boards/actos] GET failed", error);
    return Response.json({ error: "No pudimos consultar los actos de designación." }, { status: 503 });
  }
}

const juntaTerms: Record<string, string[]> = {
  "inicial-primaria": ["inicial", "primaria"],
  secundaria: ["secundaria", "secundario"],
  tecnica: ["tecnica", "tecnica", "agrotecnica", "no formal", "etp"],
  "superior-especial-artistica": ["superior", "especial", "artistica"],
};

export function matchesJunta(row: { junta?: string | null; level?: string | null }, junta: string): boolean {
  if (junta === "todas") return true;
  const terms = juntaTerms[junta];
  if (!terms) return false;
  const text = `${row.junta || ""} ${row.level || ""}`.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  return terms.some((term) => text.includes(term));
}

export function simeCallsForBoard(rows: Publication[], now = new Date()): Publication[] {
  return rows.map((row) => simeCallFromPublication(row, now)).filter((row): row is Publication => Boolean(row));
}

export async function lastUpdatedAtFor(db: PublicBoardDb): Promise<string | null> {
  return readLastUpdatedAt(db);
}
