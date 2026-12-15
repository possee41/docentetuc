import { designationFacts } from "./designations.ts";
import { isEligibleMatchResult, profileMatch, type MatchProfile, type MatchPublication } from "./matching.ts";
import { hasOfficialTopic, officialLifecycle, officialMetadata } from "./official-publication.ts";
import { publicationLifecycle } from "./publication-lifecycle.ts";
import { enrollmentState, parseTrainingMetadata, trainingCourseFinished } from "./training.ts";
import { isPublicTrainingRecord } from "./training-publication.ts";
import type { Profile, Publication } from "./types.ts";

export type PersonalKind = "vacante" | "capacitacion";
export const PERSONAL_SCAN_SIZE = 120;
export const PERSONAL_PAGE_SIZE = 20;

export function matchProfileFromUser(profile: Profile): MatchProfile {
  return { levels: profile.levels, areas: profile.areas, subjects: profile.subjects, boards: profile.boards,
    roles: profile.roles, department: profile.department, locality: profile.locality, shifts: profile.shifts,
    characters: profile.characters, circuits: profile.circuits, personalMatchThreshold: profile.personal_match_threshold,
    wantsInterim: Boolean(profile.wants_interim), wantsSubstitute: Boolean(profile.wants_substitute), trainingInterests: profile.training_interests };
}

export function hasPersonalCriteria(profile: Profile, kind: PersonalKind) {
  const fields = kind === "vacante"
    ? [profile.levels, profile.boards, profile.areas, profile.subjects, profile.roles, profile.shifts, profile.characters, profile.circuits, profile.locality, profile.department]
    : [profile.levels, profile.boards, profile.areas, profile.subjects, profile.training_interests, profile.shifts, profile.circuits, profile.locality, profile.department];
  return fields.some(value => Array.isArray(value) ? value.some(Boolean) : Boolean(value));
}

export function publicationForMatch(publication: Publication): MatchPublication {
  const training = publication.kind === "capacitacion" ? parseTrainingMetadata(publication.metadata) : null;
  const positions = publication.source === "SIME" ? officialMetadata(publication)?.positions?.filter(position => position.role || position.subject).map(position => ({ area: position.subject || position.role || "", role: position.role || "", shift: position.shift || "" })) : undefined;
  return { kind: publication.kind, title: publication.title, summary: publication.summary, level: publication.level,
    area: publication.area, role: publication.kind === "vacante" ? designationFacts(publication).role : undefined,
    junta: publication.junta, location: publication.location, shift: publication.shift, character: publication.character,
    circuit: publication.source === "SIME" ? undefined : publication.circuit, sourceCircuitRaw: publication.source === "SIME" ? "" : publication.source_circuit_raw || (training ? [training.recipients, training.content].filter(Boolean).join(" ") : ""),
    circuitInferenceSource: publication.source === "SIME" ? "unavailable" : publication.circuit_inference_source,
    recipients: training?.recipients, positions: positions && positions.length > 1 ? positions : undefined };
}

export function publicationLifecycleForDisplay(item: Publication, now = new Date()) {
  if (item.kind === "capacitacion") {
    if (item.normalized_status === "REMOVED_FROM_SOURCE" || item.source_status === "REMOVED_FROM_SOURCE") return "REMOVED_FROM_SOURCE";
    if (trainingCourseFinished(parseTrainingMetadata(item.metadata), now)) return "EXPIRED";
    const state = enrollmentForDisplay(item, now);
    return state === "ABIERTA" ? "ACTIVE" : state === "PROXIMAMENTE" || state === "ABRE_HOY" ? "UPCOMING" : state === "CERRADA" ? "CLOSED" : "UNKNOWN";
  }
  const official = officialLifecycle(item, now);
  if (official) return official;
  const metadata = parseTrainingMetadata(item.metadata);
  const designation = item.kind === "vacante";
  return publicationLifecycle({ normalizedStatus: item.normalized_status, sourceStatus: item.source_status || item.status,
    sourceStatusIsExplicit: true, registrationOpenAt: designation ? item.starts_at : metadata?.registrationOpensAt,
    registrationCloseAt: designation ? item.ends_at : metadata?.registrationClosesAt,
    expiresAt: designation ? item.ends_at : metadata?.courseEndsAt, dateStatus: designation ? "confirmed" : metadata?.dateStatus, now });
}

export function enrollmentForDisplay(item: Publication, now = new Date()) {
  return enrollmentState(parseTrainingMetadata(item.metadata), item.source_status || item.status, item.normalized_status, now);
}

export function isFinishedTrainingForDisplay(item: Publication, now = new Date()) {
  return item.kind === "capacitacion" && trainingCourseFinished(parseTrainingMetadata(item.metadata), now);
}

export function eligiblePersonalPublication(item: Publication, profile: Profile, kind: PersonalKind, now = new Date()) {
  if (item.kind !== kind || officialMetadata(item)?.canonicalId) return false;
  if (kind === "capacitacion" && !isPublicTrainingRecord(item, now)) return false;
  if (kind === "vacante" && (!hasOfficialTopic(item, "INSCRIPCION_SIME") || !["ACTIVE", "UPCOMING"].includes(publicationLifecycleForDisplay(item, now)))) return false;
  if (kind === "capacitacion" && (trainingCourseFinished(parseTrainingMetadata(item.metadata), now) || !["ABRE_HOY", "PROXIMAMENTE", "ABIERTA"].includes(enrollmentForDisplay(item, now)))) return false;
  const match = profileMatch(publicationForMatch(item), matchProfileFromUser(profile));
  if (isEligibleMatchResult(match, profile.personal_match_threshold)) return true;
  // SIME often omits territory/shift. Keep two supported preferences visible in
  // the catalog as uncertain, while an explicit conflict still excludes them.
  return kind === "vacante" && item.source === "SIME" && match.outcome === "UNKNOWN"
    && match.score >= Math.min(100, Math.max(0, profile.personal_match_threshold))
    && match.criteria.filter(criterion => criterion.outcome === "MATCH").length >= 2
    && match.criteria.some(criterion => ["area", "role"].includes(criterion.key) && criterion.outcome === "MATCH")
    && match.criteria.every(criterion => criterion.outcome !== "NO_MATCH");
}

export const PERSONAL_CATALOG_SQL = `SELECT * FROM publications WHERE kind=? AND id>? ORDER BY id LIMIT ${PERSONAL_SCAN_SIZE + 1}`;

type CatalogDB = { prepare(sql: string): { bind(...values: string[]): { all<T>(): Promise<{ results: T[]; meta?: { rows_read?: number } }> } } };

export async function personalizedCatalogPage(db: CatalogDB, profile: Profile, kind: PersonalKind, cursor = "", now = new Date(), accepts: (item: Publication) => boolean = () => true) {
  const result = await db.prepare(PERSONAL_CATALOG_SQL).bind(kind, cursor).all<Publication>();
  const items: Publication[] = [];
  let scanned = 0;
  for (const item of result.results.slice(0, PERSONAL_SCAN_SIZE)) {
    scanned++;
    if (eligiblePersonalPublication(item, profile, kind, now) && accepts(item)) items.push(item);
    if (items.length === PERSONAL_PAGE_SIZE) break;
  }
  const nextCursor = (scanned < result.results.length || result.results.length > PERSONAL_SCAN_SIZE)
    ? result.results[scanned - 1]?.id || null : null;
  return { items, nextCursor, scanned, rowsRead: result.meta?.rows_read ?? null };
}
