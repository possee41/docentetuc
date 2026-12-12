import { officialMetadata, readMetadata, type CollectedPublication } from "./official-publication.ts";
import { publicationLifecycle } from "./publication-lifecycle.ts";
import { trainingCourseFinished } from "./training.ts";
import { hashSourceSnapshot } from "./sync-diff.ts";
import { abbreviateNoticeSummary } from "./notice-summary.ts";
import type { PublicTraining } from "./external-trainings.ts";

// Public catalog payloads never carry personal contact data. Source documents
// sometimes include an email or identity/phone number inside a notice body;
// redact it before hashing and before the public receiver validates the row.
const PRIVATE_CONTACT_TEXT = /\b[\w.+-]+@[\w.-]+\.[A-Z]{2,}\b|\b(?:dni|cuil|cuit|tel(?:éfono)?|celular)\s*(?:n[º°o]?\s*)?[:#-]?\s*\d{7,}\b/gi;
const redactPrivateContacts = (value: string) => value.replace(PRIVATE_CONTACT_TEXT, "[dato personal redactado]");
const redactMetadataValue = (value: unknown): unknown => typeof value === "string" ? redactPrivateContacts(value)
  : Array.isArray(value) ? value.map(redactMetadataValue)
  : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, child]) => [key, redactMetadataValue(child)]))
  : value;
const redactMetadata = (raw: string) => {
  try { return JSON.stringify(redactMetadataValue(JSON.parse(raw))); }
  catch { return redactPrivateContacts(raw); }
};

export async function prepareJuntaImport(item: CollectedPublication, now = new Date()) {
  if (item.source !== "Padrones y Comunicados" || !/^(?:padrones|drive|notice):/.test(item.id)) throw new Error("JUNTA_ITEM_INVALID");
  const official = officialMetadata(item);
  if (!official?.sources.some((source) => source.url === item.officialUrl)) throw new Error("JUNTA_EVIDENCE_MISSING");
  const registrationOpenAt = official.facts.registrationStart?.value || null;
  const registrationCloseAt = official.facts.registrationEnd?.value || null;
  const publicTitle = redactPrivateContacts(item.title);
  const publicSummary = redactPrivateContacts(item.summary);
  const publicMetadata = redactMetadata(item.metadata || "{}");
  const contentHash = await hashSourceSnapshot(item.id, { title: publicTitle, summary: publicSummary, status: item.status,
    startsAt: item.startsAt, endsAt: item.endsAt, sourceUpdatedAt: item.sourceUpdatedAt, metadata: readMetadata(publicMetadata) });
  return { id: item.id, source: item.source, externalId: item.externalId, kind: "junta", category: item.category,
    title: publicTitle, summary: abbreviateNoticeSummary(publicSummary), level: item.level, area: item.area, junta: item.junta,
    location: item.location, shift: item.shift, character: item.character, startsAt: item.startsAt,
    endsAt: item.endsAt, status: item.status, officialUrl: item.officialUrl, metadata: publicMetadata,
    contentHash, sourceUpdatedAt: item.sourceUpdatedAt, sourcePublishedAt: item.sourcePublishedAt || null,
    registrationOpenAt, registrationCloseAt, expiresAt: registrationCloseAt,
    normalizedStatus: official.entity === "opportunity" && registrationCloseAt
      ? publicationLifecycle({ registrationOpenAt, registrationCloseAt, dateStatus: "confirmed", now }) : "UNKNOWN" };
}

export async function prepareTrainingImport(item: PublicTraining, source: "CeNET / INET" | "INFoD / AulaS-TIC", now = new Date()) {
  if ((source === "CeNET / INET" && !item.id.startsWith("cenet:")) ||
      (source === "INFoD / AulaS-TIC" && !item.id.startsWith("infd:"))) throw new Error("TRAINING_ITEM_INVALID");
  const m = item.metadata, registrationOpenAt = m.registrationOpensAt || null, registrationCloseAt = m.registrationClosesAt || null;
  const contentHash = await hashSourceSnapshot(item.id, { title: item.title, summary: item.summary, status: item.status,
    startsAt: item.startsAt, endsAt: item.endsAt, metadata: m });
  return { id: item.id, source, externalId: item.externalId, kind: "capacitacion", category: m.category || source,
    title: item.title, summary: item.summary, level: item.level, area: item.area, junta: "", location: "Online",
    shift: "", character: item.modality, startsAt: item.startsAt, endsAt: m.courseEndsAt || null, status: item.status,
    officialUrl: item.officialUrl, metadata: JSON.stringify(m), contentHash, sourceUpdatedAt: null,
    sourcePublishedAt: null, registrationOpenAt, registrationCloseAt, expiresAt: m.courseEndsAt || null,
    normalizedStatus: trainingCourseFinished(m, now) ? "EXPIRED" : publicationLifecycle({ sourceStatus: item.status, sourceStatusIsExplicit: true,
      registrationOpenAt, registrationCloseAt, expiresAt: m.courseEndsAt || null, dateStatus: m.dateStatus, now }) };
}
