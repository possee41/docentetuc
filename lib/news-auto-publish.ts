// Conservative automatic publication policy for authorized News sources.
//
// It only decides on newly discovered articles. Existing candidates are never
// promoted implicitly: they stay for manual review unless an administrator runs
// the controlled bulk action.
import type { CommunityDatabase } from "./community.ts";
import { isPrivateOrLoopbackHost, normalizeNewsSourceUrl } from "./news-editorial.ts";

export const NEWS_AUTO_POLICY_VERSION = "news-auto-v1";
export const NEWS_AUTO_MAX_AGE_DAYS = 30;
export const NEWS_AUTO_MAX_FUTURE_MS = 0;
export const NEWS_AUTO_MAX_SUMMARY = 600;

export type NewsAutomationSetting = {
  enabled: boolean;
  policyVersion: string;
  updatedAt: string | null;
  available: boolean;
};

export type NewsAutoPublishInput = {
  title: string;
  url: string;
  summary?: string | null;
  publishedAt?: string | null;
  updatedAt?: string | null;
  sourceName: string;
  sourceType: "official" | "public" | "union" | "media";
  host: string;
  pathPrefix?: string;
  // Internal callers that already applied canonical() may skip the second URL parse.
  urlValidated?: boolean;
};

export type NewsAutoPublishDecision = {
  publish: boolean;
  reason: string;
  summary: string;
};

const fold = (value: string) => value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const PLACEHOLDER = /\b(prueba|test|fictici[oa]|lorem|demo|no publicar|ejemplo sintetico)\b/i;
// Union sources are broader than the education section: require an explicit
// education or teaching term before publishing them automatically.
const UNION_TERMS = /\b(docente|educacion|escuela|aula|formacion|seminario|capacitacion|jornada|paritaria|salario|sueldo|cargo|junta|designacion|estudiante|universidad|instituto|ninez|infancia|ensenanza|didactic|curricul|lectura|alfabetizacion|gremial)\b/;

export function cleanAutoSummary(value: unknown): string {
  if (typeof value !== "string") return "";
  const text = value.normalize("NFC").replace(/<[^>]*>/g, " ").replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ").trim().slice(0, NEWS_AUTO_MAX_SUMMARY);
  return text.length >= 40 ? text : "";
}

export function attributionSummary(sourceName: string): string {
  const name = sourceName.normalize("NFC").replace(/\s+/g, " ").trim().slice(0, 120) || "la fuente original";
  return `Información publicada por ${name}. Consultá la nota completa en la fuente original.`.slice(0, NEWS_AUTO_MAX_SUMMARY);
}

export function newsAutoPublishDecision(input: NewsAutoPublishInput, now = new Date()): NewsAutoPublishDecision {
  const summary = cleanAutoSummary(input.summary);
  const title = String(input.title ?? "").normalize("NFC").replace(/\s+/g, " ").trim();
  const sourceName = String(input.sourceName ?? "").normalize("NFC").trim();
  const url = input.urlValidated ? input.url : normalizeNewsSourceUrl(input.url);
  const fallback = attributionSummary(sourceName);

  if (!title || title.length < 10 || title.length > 160 || !/\p{L}/u.test(title))
    return { publish: false, reason: "TITLE_INVALID", summary: fallback };
  if (PLACEHOLDER.test(title))
    return { publish: false, reason: "TITLE_PLACEHOLDER", summary: fallback };
  if (!sourceName || sourceName.length > 120)
    return { publish: false, reason: "SOURCE_INVALID", summary: fallback };
  if (!url) return { publish: false, reason: "URL_INVALID", summary: fallback };
  if (!input.urlValidated) {
    const parsed = new URL(url);
    if (parsed.hostname !== input.host || isPrivateOrLoopbackHost(input.host) ||
        (input.pathPrefix && !parsed.pathname.startsWith(input.pathPrefix)))
      return { publish: false, reason: "URL_INVALID", summary: fallback };
  }

  const published = Date.parse(String(input.publishedAt ?? ""));
  if (!Number.isFinite(published)) return { publish: false, reason: "DATE_INVALID", summary: fallback };
  if (published > now.getTime() + NEWS_AUTO_MAX_FUTURE_MS) return { publish: false, reason: "DATE_FUTURE", summary: fallback };
  if (published < now.getTime() - NEWS_AUTO_MAX_AGE_DAYS * 86_400_000) return { publish: false, reason: "DATE_STALE", summary: fallback };
  if (input.updatedAt != null && !Number.isFinite(Date.parse(String(input.updatedAt))))
    return { publish: false, reason: "DATE_INVALID", summary: fallback };

  // Official and public feeds are education sections by registry. Union feeds need
  // an explicit education/work term so general political statements stay in review.
  if (input.sourceType !== "official" && input.sourceType !== "public" &&
      !UNION_TERMS.test(fold(`${title} ${summary}`)))
    return { publish: false, reason: "NOT_EDUCATIONAL", summary: fallback };

  return { publish: true, reason: "ELIGIBLE", summary: summary || fallback };
}

export async function readNewsAutomation(database: CommunityDatabase): Promise<NewsAutomationSetting> {
  try {
    const row = await database.prepare("SELECT auto_publish_enabled,policy_version,updated_at FROM news_automation_control WHERE id=1")
      .bind().first<{ auto_publish_enabled: number; policy_version: string; updated_at: string }>();
    return { enabled: Number(row?.auto_publish_enabled) === 1,
      policyVersion: row?.policy_version || NEWS_AUTO_POLICY_VERSION,
      updatedAt: row?.updated_at || null, available: true };
  } catch {
    // Fail closed: before the migration exists, nothing is published automatically.
    return { enabled: false, policyVersion: NEWS_AUTO_POLICY_VERSION, updatedAt: null, available: false };
  }
}

export async function writeNewsAutomation(database: CommunityDatabase, enabled: boolean, actorId: string, now = new Date()) {
  if (typeof enabled !== "boolean") throw new Error("NEWS_AUTOMATION_INVALID");
  try {
    await database.prepare(`INSERT INTO news_automation_control(id,auto_publish_enabled,policy_version,updated_at,updated_by_user_id)
      VALUES(1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET auto_publish_enabled=excluded.auto_publish_enabled,
      policy_version=excluded.policy_version,updated_at=excluded.updated_at,updated_by_user_id=excluded.updated_by_user_id`)
      .bind(Number(enabled), NEWS_AUTO_POLICY_VERSION, now.toISOString(), actorId).run();
  } catch {
    throw new Error("NEWS_AUTOMATION_UNAVAILABLE");
  }
  return readNewsAutomation(database);
}
