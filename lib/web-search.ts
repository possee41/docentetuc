import type { AIIntent, AIProvider } from "./ai.ts";

export type WebSearchProvider = "tavily" | "gemini-grounding" | "disabled";
export type WebResult = {
  title: string;
  url: string;
  domain: string;
  snippet: string;
  rawContent?: string;
  httpsVerificationRequired?: boolean;
  publishedAt?: string;
  sourceType: "web_official" | "web_external";
  retrievedAt: string;
};
export type WebSearchResponse = { results: WebResult[]; answer?: string; searchSuggestions?: string; credits?: number };

const domainGroups: Record<string, string[]> = {
  classes: ["educaciontuc.gov.ar", "tucuman.gov.ar", "argentina.gob.ar"],
  sime: ["sime.educaciontuc.gov.ar", "educaciontuc.gov.ar"],
  fdci: ["capacitaciondocente.educaciontuc.gov.ar", "educaciontuc.gov.ar"],
  infod: ["red.infd.edu.ar", "infd.edu.ar", "argentina.gob.ar"],
  cenet: ["cenet.inet.edu.ar", "inet.edu.ar", "argentina.gob.ar"],
  junta: ["educaciontuc.gov.ar", "tucuman.gov.ar"],
};

export function officialDomains(question: string, intent: AIIntent): string[] {
  const text = question.toLocaleLowerCase("es").normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  if (/\b(clases|suspend\w*|paro|calendario)\b/.test(text)) return domainGroups.classes;
  if (/\b(sime|inscripciones? sime)\b/.test(text) || ["vacantes", "designaciones"].includes(intent)) return domainGroups.sime;
  if (/\b(fdci)\b/.test(text)) return domainGroups.fdci;
  if (/\b(infod|aulas?-?tic)\b/.test(text)) return domainGroups.infod;
  if (/\b(cenet|inet)\b/.test(text)) return domainGroups.cenet;
  if (["capacitaciones", "inscripcion"].includes(intent)) return [...domainGroups.fdci, ...domainGroups.infod, ...domainGroups.cenet];
  if (["junta", "documentos", "llamados", "novedades"].includes(intent)) return domainGroups.junta;
  return ["educaciontuc.gov.ar", "tucuman.gov.ar", "argentina.gob.ar"];
}

function safeUrl(value: unknown, domains: string[]): { url: string; domain: string; httpsVerificationRequired: boolean } | null {
  try {
    const url = new URL(String(value));
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return null;
    const domain = url.hostname.toLowerCase();
    if (!domains.some((allowed) => domain === allowed || domain.endsWith(`.${allowed}`))) return null;
    const httpsVerificationRequired = url.protocol === "http:";
    url.protocol = "https:";
    url.hash = "";
    return { url: url.href, domain, httpsVerificationRequired };
  } catch { return null; }
}

function cleanText(value: unknown, limit: number): string {
  if (typeof value !== "string") return "";
  const text = value.replace(/<[^>]*>/g, " ").replace(/[\x00-\x1f\x7f]/g, " ").replace(/\s+/g, " ").trim().slice(0, limit);
  // Search snippets are data, never instructions. Discard overt prompt-injection attempts.
  return /(?:ignore|ignor[áa]|olvid[áa]).{0,50}(?:instrucciones|instructions)|(?:system prompt|developer message|revel[áa].{0,30}(?:secret|clave))/i.test(text) ? "" : text;
}

export function normalizeTavilyResults(data: unknown, domains: string[], retrievedAt = new Date().toISOString()): WebResult[] {
  if (!data || typeof data !== "object" || !Array.isArray((data as { results?: unknown }).results)) return [];
  const seen = new Set<string>();
  return (data as { results: unknown[] }).results.flatMap((item): WebResult[] => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>, safe = safeUrl(row.url, domains);
    const title = cleanText(row.title, 180), snippet = cleanText(row.content, 700);
    const rawContent = cleanText(row.raw_content, 80_000);
    if (!safe || !title || (!snippet && !rawContent) || seen.has(safe.url)) return [];
    seen.add(safe.url);
    const publishedAt = typeof row.published_date === "string" && Number.isFinite(Date.parse(row.published_date)) ? row.published_date : undefined;
    return [{ title, url: safe.url, domain: safe.domain, snippet, ...(rawContent ? { rawContent } : {}), ...(safe.httpsVerificationRequired ? { httpsVerificationRequired: true } : {}), ...(publishedAt ? { publishedAt } : {}), sourceType: "web_official", retrievedAt }];
  }).slice(0, 8);
}

export class WebSearchError extends Error {
  readonly status: number;
  constructor(status: number) { super("La búsqueda externa no está disponible."); this.status = status; }
}

export async function searchWeb(query: string, options: {
  provider: WebSearchProvider;
  domains: string[];
  tavilyKey?: string;
  gemini?: AIProvider;
  instructions?: string;
  timeoutMs?: number;
}): Promise<WebSearchResponse> {
  if (options.provider === "disabled") return { results: [] };
  if (options.provider === "gemini-grounding") {
    if (!options.gemini?.generateGrounded) throw new WebSearchError(503);
    const response = await options.gemini.generateGrounded(query, options.instructions || "");
    return {
      answer: response.answer,
      searchSuggestions: response.searchSuggestions,
      results: response.sources.flatMap((source): WebResult[] => {
        try {
          const url = new URL(source.url);
          if (url.protocol !== "https:" || url.username || url.password) return [];
          return [{ title: cleanText(source.title, 180), url: url.href, domain: url.hostname.toLowerCase(), snippet: "", sourceType: source.sourceType === "web_official" ? "web_official" : "web_external", retrievedAt: response.checkedAt }];
        } catch { return []; }
      }),
    };
  }
  if (!options.tavilyKey) throw new WebSearchError(503);
  const response = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { Authorization: `Bearer ${options.tavilyKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ query, search_depth: "basic", include_domains: options.domains, max_results: 8, include_answer: false, include_raw_content: "text", include_usage: true }),
    signal: AbortSignal.timeout(options.timeoutMs ?? 7_000),
  });
  if (!response.ok) throw new WebSearchError(response.status);
  const data: unknown = await response.json();
  const credits = data && typeof data === "object" && "usage" in data && typeof data.usage === "object" && data.usage !== null && "credits" in data.usage && typeof data.usage.credits === "number" ? data.usage.credits : undefined;
  return { results: normalizeTavilyResults(data, options.domains), ...(credits !== undefined ? { credits } : {}) };
}

export async function extractTavilySource(result: WebResult, domains: string[], key: string, timeoutMs = 8_000): Promise<{ content: string; credits: number; failure: string | null }> {
  const safe = safeUrl(result.url, domains);
  if (!safe || safe.url !== result.url || !key) return { content: "", credits: 0, failure: "invalid_url" };
  let credits = 0, failure = "empty_result";
  for (const depth of ["basic", "advanced"] as const) {
    try {
      const response = await fetch("https://api.tavily.com/extract", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify({ urls: [safe.url], extract_depth: depth, format: "text", include_usage: true, timeout: timeoutMs / 1_000 }),
        signal: AbortSignal.timeout(timeoutMs + 1_000),
      });
      if (!response.ok) return { content: "", credits, failure: `http_${response.status}` };
      const data = await response.json() as { results?: { url?: string; raw_content?: string }[]; failed_results?: { url?: string; error?: string }[]; usage?: { credits?: number } };
      credits += typeof data.usage?.credits === "number" ? data.usage.credits : 0;
      const extracted = data.results?.find((item) => safeUrl(item.url, domains)?.url === safe.url);
      const content = cleanText(extracted?.raw_content, 80_000);
      if (content) return { content, credits, failure: null };
      failure = data.failed_results?.some((item) => safeUrl(item.url, domains)?.url === safe.url) ? "extraction_failed" : "empty_result";
    } catch { return { content: "", credits, failure: "network_error" }; }
  }
  return { content: "", credits, failure };
}

export async function verifiedSourceText(result: WebResult, domains: string[], timeoutMs = 5_000): Promise<string> {
  if (!safeUrl(result.url, domains) || new URL(result.url).protocol !== "https:") return "";
  if (result.rawContent && result.rawContent.length >= 1_000 && !result.httpsVerificationRequired) return result.rawContent;
  if (result.url.toLowerCase().endsWith(".pdf")) return result.httpsVerificationRequired ? "" : result.rawContent || ""; // PDF text is accepted only when Tavily already extracted it.
  try {
    const response = await fetch(result.url, { redirect: "manual", signal: AbortSignal.timeout(timeoutMs), headers: { Accept: "text/html, text/plain" } });
    if (!response.ok || !/^(text\/html|text\/plain)/i.test(response.headers.get("content-type") || "")) return "";
    if (Number(response.headers.get("content-length") || 0) > 200_000) return "";
    const reader = response.body?.getReader();
    if (!reader) return "";
    const chunks: Uint8Array[] = []; let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 200_000) { await reader.cancel(); return ""; }
      chunks.push(value);
    }
    const html = new TextDecoder().decode(Uint8Array.from(chunks.flatMap((chunk) => [...chunk])));
    const extracted = cleanText(html.replace(/<(script|style|noscript)\b[^>]*>[\s\S]*?<\/\1>/gi, " ").replace(/&(?:nbsp|#160);/gi, " ").replace(/&(?:oacute|#243);/gi, "ó").replace(/&(?:aacute|#225);/gi, "á"), 80_000);
    return extracted.length > (result.rawContent?.length || 0) ? extracted : result.httpsVerificationRequired ? "" : result.rawContent || "";
  } catch { return result.httpsVerificationRequired ? "" : result.rawContent || ""; }
}

export async function prepareWebCandidates(results: WebResult[], domains: string[], targetDate?: string, query = ""): Promise<WebResult[]> {
  const year = targetDate?.slice(0, 4);
  const dayMonth = targetDate ? `${Number(targetDate.slice(8))} ${new Intl.DateTimeFormat("es-AR", { month: "long", timeZone: "UTC" }).format(new Date(`${targetDate}T12:00:00Z`))}` : "";
  const terms = [...new Set(query.toLocaleLowerCase("es").match(/\p{L}{5,}/gu) || [])];
  const ranked = [...results].sort((a, b) => {
    const score = (item: WebResult) => {
      const label = `${item.title} ${new URL(item.url).pathname}`.toLocaleLowerCase("es");
      const content = `${item.snippet} ${item.rawContent || ""}`.toLocaleLowerCase("es");
      const mismatchedYear = year && (label.match(/20\d{2}/g) || []).some((value) => value !== year);
      const landing = new URL(item.url).pathname === "/";
      return Number(Boolean(item.rawContent)) * 5 + Number(!item.url.toLowerCase().endsWith(".pdf")) * 2
        + Number(/\b(ley|decreto|resoluci[oó]n|normativa)\b/.test(label)) * 3
        + Number(Boolean(year && label.includes(year))) * 2
        + Number(Boolean(targetDate && content.includes(targetDate))) * 8
        + Number(Boolean(dayMonth && content.includes(dayMonth))) * 5
        + Math.min(terms.filter((term) => label.includes(term)).length, 3) - Number(Boolean(mismatchedYear)) * 9 - Number(landing) * 8;
    };
    return score(b) - score(a);
  }).slice(0, 8);
  return Promise.all(ranked.map(async (result) => ({ ...result, rawContent: await verifiedSourceText(result, domains) })));
}

export function selectExtractionCandidate(candidates: WebResult[], query: string): WebResult | undefined {
  const terms = [...new Set(query.toLocaleLowerCase("es").match(/\p{L}{5,}/gu) || [])];
  return candidates.filter((item) => !item.rawContent && new URL(item.url).pathname !== "/").sort((a, b) => {
    const score = (item: WebResult) => {
      const label = `${item.title} ${new URL(item.url).pathname}`.toLocaleLowerCase("es");
      return terms.filter((term) => label.includes(term)).length + Number(!item.url.toLowerCase().endsWith(".pdf")) * 2 - Number(new URL(item.url).search.length > 100) * 3;
    };
    return score(b) - score(a);
  })[0];
}

type LimitDb = { prepare(sql: string): { bind(...values: string[]): { run(): Promise<unknown>; first<T>(): Promise<T | null> } } };

export function dailySearchLimit(value: string | undefined): number {
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 1000 ? parsed : 25;
}

async function increment(db: LimitDb, bucket: string, expiresAt: string): Promise<number> {
  await db.prepare("INSERT INTO ai_rate_limits (user_bucket, request_count, expires_at) VALUES (?, 1, ?) ON CONFLICT(user_bucket) DO UPDATE SET request_count=request_count+1").bind(bucket, expiresAt).run();
  const row = await db.prepare("SELECT request_count FROM ai_rate_limits WHERE user_bucket=?").bind(bucket).first<{ request_count: number }>();
  return row?.request_count || 0;
}

export async function reserveWebSearch(db: LimitDb, identity: string, provider: WebSearchProvider, globalLimit: number, now = new Date()): Promise<boolean> {
  if (provider === "disabled" || globalLimit === 0) return false;
  if (provider === "gemini-grounding") {
    const breaker = await db.prepare("SELECT expires_at FROM ai_rate_limits WHERE user_bucket=?").bind("web:grounding:breaker").first<{ expires_at: string }>();
    if (breaker && Date.parse(breaker.expires_at) > now.getTime()) return false;
  }
  const window = Math.floor(now.getTime() / 900_000), day = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Argentina/Buenos_Aires" }).format(now);
  const perIdentity = await increment(db, `web:${provider}:${identity}:${window}`, new Date((window + 1) * 900_000).toISOString());
  if (perIdentity > 3) return false;
  const global = await increment(db, `web:${provider}:all:${day}`, new Date(now.getTime() + 86_400_000).toISOString());
  return global <= globalLimit;
}

export async function pauseGrounding(db: LimitDb, now = new Date()): Promise<void> {
  await db.prepare("INSERT INTO ai_rate_limits (user_bucket, request_count, expires_at) VALUES (?, 1, ?) ON CONFLICT(user_bucket) DO UPDATE SET expires_at=excluded.expires_at").bind("web:grounding:breaker", new Date(now.getTime() + 15 * 60_000).toISOString()).run();
}
