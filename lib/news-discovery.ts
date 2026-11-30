import { createHash } from "node:crypto";
import type { CommunityDatabase } from "./community.ts";
import { isPrivateOrLoopbackHost, normalizeNewsSourceUrl } from "./news-editorial.ts";
import { NEWS_AUTO_POLICY_VERSION, newsAutoPublishDecision } from "./news-auto-publish.ts";

export const NEWS_FEEDS = [
  { key: "ministry", name: "Ministerio de Educación de Tucumán", type: "official", topic: "Educación", url: "https://www.educaciontuc.gov.ar/feed/", host: "www.educaciontuc.gov.ar", format: "rss" },
  { key: "atep", name: "ATEP Tucumán", type: "union", topic: "Actualidad gremial", url: "https://atep-delosdocentestucumanos.blogspot.com/feeds/posts/default?alt=atom&max-results=10", host: "atep-delosdocentestucumanos.blogspot.com", format: "atom" },
  { key: "infod", name: "INFoD / AulaS-TIC", type: "public", topic: "Formación docente", url: "https://red.infd.edu.ar/feed/", host: "red.infd.edu.ar", format: "rss" },
  { key: "ctera", name: "CTERA", type: "union", topic: "Actualidad gremial", url: "https://ctera.org.ar/feed/", host: "ctera.org.ar", format: "rss" },
] as const;

export type Feed = typeof NEWS_FEEDS[number];

// HTML sources are a separate registry and a separate extractor. They are never
// parsed by the RSS/Atom parser, and the RSS feeds never go through the HTML path.
// Listing pages are server-rendered; no browser automation is involved.
export const NEWS_HTML_FEEDS = [
  { key: "comtucuman", name: "Comunicación Tucumán", type: "official", topic: "Educación",
    url: "https://www.comunicaciontucuman.gob.ar/secciones/6/educacion",
    host: "www.comunicaciontucuman.gob.ar", format: "html", pathPrefix: "/noticia/educacion/" },
] as const;

export type HtmlFeed = typeof NEWS_HTML_FEEDS[number];
export type NewsSource = Feed | HtmlFeed;
export const NEWS_SOURCES: readonly NewsSource[] = [...NEWS_FEEDS, ...NEWS_HTML_FEEDS];

export type DiscoveredArticle = { feed: NewsSource; title: string; url: string; publishedAt: string; updatedAt: string; fingerprint: string; summary?: string };

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const uuid = (text: string) => {
  const h = hash(text);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const decode = (text: string) => text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
  .replace(/&#(x[0-9a-f]+|\d+);|&([a-z]+);/gi, (value, number, named) => {
    if (number) {
      const point = Number.parseInt(number.slice(0, 1).toLowerCase() === "x" ? number.slice(1) : number, number[0]?.toLowerCase() === "x" ? 16 : 10);
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : "";
    }
    return ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " } as Record<string, string>)[named.toLowerCase()] ?? value;
  });
const tag = (xml: string, name: string) => new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${name}>`, "i").exec(xml)?.[1] ?? "";
const cleanTitle = (value: string) => decode(value).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 160);
const cleanExcerpt = (value: string) => decode(value).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim().slice(0, 600);
const canonical = (value: string, host: string, pathPrefix?: string) => {
  const normalized = normalizeNewsSourceUrl(decode(value).trim());
  if (!normalized) return null;
  const url = new URL(normalized);
  return url.hostname === host && url.pathname !== "/" &&
    (!pathPrefix || url.pathname.startsWith(pathPrefix)) ? normalized : null;
};

export const NEWS_DISCOVERY_MAX_ARTICLES = 20;

// Newest publication actually present in the feed, including entries outside the
// 45-day discovery window. Old archives must still be reported as obsolete, not unknown.
export function latestFeedPublication(xml: string, feed: Feed): string | null {
  const root = feed.format === "rss" ? "item" : "entry";
  let latest = 0;
  for (const [, block] of xml.matchAll(new RegExp(`<${root}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${root}>`, "gi"))) {
    const text = feed.format === "rss" ? tag(block, "pubDate") : tag(block, "published") || tag(block, "updated");
    const time = Date.parse(decode(text).trim());
    if (Number.isFinite(time) && time > latest) latest = time;
  }
  return latest ? new Date(latest).toISOString() : null;
}

export function parseNewsFeed(xml: string, feed: Feed, now = new Date(), maxArticles = NEWS_DISCOVERY_MAX_ARTICLES): DiscoveredArticle[] {
  if (xml.length > 300_000) throw new Error("NEWS_FEED_TOO_LARGE");
  const root = feed.format === "rss" ? "item" : "entry";
  const blocks = [...xml.matchAll(new RegExp(`<${root}(?:\\s[^>]*)?>([\\s\\S]*?)<\\/${root}>`, "gi"))].slice(0, maxArticles);
  if (!blocks.length) throw new Error("NEWS_FEED_EMPTY");
  const seen = new Set<string>(), articles: DiscoveredArticle[] = [];
  for (const [, block] of blocks) {
    const title = cleanTitle(tag(block, "title"));
    const rawLink = feed.format === "rss" ? tag(block, "link") : /<link\b(?=[^>]*\brel=["']alternate["'])[^>]*\bhref=["']([^"']+)["']/i.exec(block)?.[1] ?? "";
    const url = canonical(rawLink, feed.host);
    const published = new Date(decode(tag(block, feed.format === "rss" ? "pubDate" : "published")).trim());
    const updatedText = feed.format === "atom" ? tag(block, "updated") : tag(block, "pubDate");
    const updated = new Date(decode(updatedText).trim());
    if (!title || !url || Number.isNaN(published.getTime()) || Number.isNaN(updated.getTime()) || seen.has(url)) continue;
    // Discovery is for current articles. Old source archives remain accessible at their source.
    if (published.getTime() > now.getTime() + 86_400_000 || published.getTime() < now.getTime() - 45 * 86_400_000) continue;
    seen.add(url);
    const excerpt = tag(block, feed.format === "rss" ? "description" : "content");
    const summary = cleanExcerpt(excerpt);
    articles.push({ feed, title, url, publishedAt: published.toISOString(), updatedAt: updated.toISOString(),
      ...(summary.length >= 40 ? { summary } : {}),
      fingerprint: hash(`${title}|${published.toISOString()}|${updated.toISOString()}|${excerpt}`) });
  }
  return articles;
}

export const NEWS_FEED_MAX_BYTES = 300_000;
// A feed that answers correctly but has not published for this long is "obsolete",
// not "unchanged": the distinction is persisted by the News ledger.
export const NEWS_FEED_STALE_DAYS = 90;

export type FeedValidators = { etag?: string | null; lastModified?: string | null };
export type FeedFetchOutcome = { notModified: boolean; etag: string | null; lastModified: string | null; latestPublishedAt: string | null; articles: DiscoveredArticle[] };

// Validators are echoed back as request headers, so only printable single-line values survive.
function headerValue(value: unknown, max: number): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > max) return null;
  return /^[\x20-\x7e]+$/.test(value) ? value : null;
}

async function readFeedBody(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) {
    const contentLength = Number(response.headers.get("content-length") || 0);
    if (Number.isFinite(contentLength) && contentLength > NEWS_FEED_MAX_BYTES) throw new Error("NEWS_FEED_TOO_LARGE");
    const xml = await response.text();
    if (xml.length > NEWS_FEED_MAX_BYTES) throw new Error("NEWS_FEED_TOO_LARGE");
    return xml;
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > NEWS_FEED_MAX_BYTES) { await reader.cancel(); throw new Error("NEWS_FEED_TOO_LARGE"); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const xml = new TextDecoder().decode(concatBytes(chunks));
  if (xml.length > NEWS_FEED_MAX_BYTES) throw new Error("NEWS_FEED_TOO_LARGE");
  return xml;
}

// Conditional GET: nothing is written here. The caller decides whether the validators
// may become durable, so a 304 can never discard candidates it has not stored yet.
export async function fetchNewsFeedConditional(feed: Feed, validators: FeedValidators = {},
  fetcher: typeof fetch = fetch, now = new Date()): Promise<FeedFetchOutcome> {
  let host: string;
  try { host = new URL(feed.url).hostname; } catch { throw new Error("NEWS_FEED_URL_INVALID"); }
  if (isPrivateOrLoopbackHost(host)) throw new Error("NEWS_FEED_HOST_BLOCKED");
  const etag = headerValue(validators.etag, 512);
  const lastModified = headerValue(validators.lastModified, 128);
  const headers: Record<string, string> = { Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml" };
  if (etag) headers["If-None-Match"] = etag;
  if (lastModified) headers["If-Modified-Since"] = lastModified;
  const response = await fetcher(feed.url, {
    signal: AbortSignal.timeout(15_000),
    redirect: "error",
    headers,
  });
  const responseEtag = headerValue(response.headers.get("etag"), 512);
  const responseLastModified = headerValue(response.headers.get("last-modified"), 128);
  if (response.status === 304) {
    // A 304 is only meaningful as the answer to a conditional request.
    if (!etag && !lastModified) throw new Error("NEWS_FEED_HTTP_304");
    return { notModified: true, etag: responseEtag ?? etag, lastModified: responseLastModified ?? lastModified, latestPublishedAt: null, articles: [] };
  }
  if (!response.ok) throw new Error(`NEWS_FEED_HTTP_${response.status}`);
  const contentType = response.headers.get("content-type") || "";
  if (contentType && !/xml|rss|atom|text\/plain/i.test(contentType)) throw new Error("NEWS_FEED_CONTENT_TYPE_INVALID");
  const xml = await readFeedBody(response);
  return { notModified: false, etag: responseEtag, lastModified: responseLastModified,
    latestPublishedAt: latestFeedPublication(xml, feed), articles: parseNewsFeed(xml, feed, now) };
}

export async function fetchNewsFeed(feed: Feed, fetcher: typeof fetch = fetch, now = new Date()) {
  const outcome = await fetchNewsFeedConditional(feed, {}, fetcher, now);
  if (outcome.notModified) throw new Error("NEWS_FEED_HTTP_304");
  return outcome.articles;
}

function concatBytes(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const result = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { result.set(chunk, offset); offset += chunk.byteLength; }
  return result;
}

export async function importNewsCandidates(database: CommunityDatabase, articles: DiscoveredArticle[], now = new Date(), maxCandidates = 20,
  { autoPublish = false }: { autoPublish?: boolean } = {}) {
  if (articles.length > 100) throw new Error("NEWS_TOO_MANY_ARTICLES");
  let created = 0, updated = 0, unchanged = 0, skipped = 0, published = 0;
  const statements: unknown[] = [];
  const stamp = now.toISOString();

  for (const article of articles) {
    const pathPrefix = "pathPrefix" in article.feed ? article.feed.pathPrefix : undefined;
    const url = canonical(article.url, article.feed.host, pathPrefix);
    if (!url || !article.title.trim() || article.title.length > 160 || !/^[0-9a-f]{64}$/.test(article.fingerprint))
      throw new Error("NEWS_ARTICLE_INVALID");
    const itemId = uuid(`news:${article.feed.key}:${url}`);
    const sourceId = uuid(`source:${article.feed.key}:${url}`);
    const probe = await database.prepare(`SELECT
      (SELECT news_item_id FROM news_sources WHERE normalized_url=? LIMIT 1) AS existing_item_id,
      (SELECT status FROM news_items WHERE id=?) AS item_status,
      (SELECT editorial_title FROM news_items WHERE id=?) AS item_title,
      (SELECT updated_at FROM news_items WHERE id=?) AS item_updated_at`)
      .bind(url, itemId, itemId, itemId)
      .first<{ existing_item_id: string | null; item_status: string | null; item_title: string | null; item_updated_at: string | null }>();
    const existing = probe?.existing_item_id ? { news_item_id: probe.existing_item_id } : null;
    // A manually curated article may cite this URL; discovery never takes it over.
    if (existing && existing.news_item_id !== itemId) { unchanged++; continue; }
    const item = probe?.item_status ? { status: probe.item_status, editorial_title: probe.item_title ?? "",
      updated_at: probe.item_updated_at ?? "" } : null;
    // Limit new candidates: if we've already created maxCandidates, skip new ones
    // (already-registered articles are still processed for updates).
    if (!item && created >= maxCandidates) { skipped++; continue; }
    const decision = !item && autoPublish ? newsAutoPublishDecision({
      title: article.title, url, summary: article.summary, publishedAt: article.publishedAt,
      updatedAt: article.updatedAt, sourceName: article.feed.name, sourceType: article.feed.type,
      host: article.feed.host, pathPrefix, urlValidated: true }, now) : null;
    const publish = Boolean(decision?.publish);
    if (!item) {
      if (publish) {
        statements.push(database.prepare(`INSERT OR IGNORE INTO news_items
          (id,status,editorial_title,editorial_summary,topic,relevance,approved_at,published_at,created_at,updated_at)
          VALUES(?,'published',?,?,?,'informativa',?,?,?,?)`)
          .bind(itemId, article.title, decision!.summary, article.feed.topic, stamp, stamp, stamp, stamp));
      } else {
        statements.push(database.prepare(`INSERT OR IGNORE INTO news_items(id,status,editorial_title,editorial_summary,topic,relevance,created_at,updated_at)
          VALUES(?,'candidate',?,'',?,'informativa',?,?)`).bind(itemId, article.title, article.feed.topic, stamp, stamp));
      }
    }
    // A new id cannot already have a source row or system events. Skip both reads
    // and keep the two lookups only for previously seen items.
    let source: { source_title: string; source_published_at: string | null; source_type: string; source_name: string } | null = null;
    let previous: { details: string } | null = null;
    if (item) {
      source = await database.prepare("SELECT source_title,source_published_at,source_type,source_name FROM news_sources WHERE id=?")
        .bind(sourceId).first<{ source_title: string; source_published_at: string | null; source_type: string; source_name: string }>();
      previous = await database.prepare("SELECT details FROM news_events WHERE news_item_id=? AND actor_kind='system' ORDER BY rowid DESC LIMIT 1")
        .bind(itemId).first<{ details: string }>();
    }
    const previousEvidence = previous ? JSON.parse(previous.details) as { digest?: string; feed?: string } : null;
    const repairCategory = Boolean(source && item?.status === "candidate" && source.source_type !== article.feed.type &&
      source.source_name === article.feed.name && previousEvidence?.feed === article.feed.url &&
      !await database.prepare("SELECT 1 AS present FROM news_events WHERE news_item_id=? AND actor_kind<>'system' LIMIT 1").bind(itemId).first());
    const changed = !source || source.source_title !== article.title || source.source_published_at !== article.publishedAt || repairCategory;
    if (!source) {
      statements.push(database.prepare(`INSERT OR IGNORE INTO news_sources(id,news_item_id,source_name,source_title,url,normalized_url,source_type,is_primary,source_published_at)
        VALUES(?,?,?,?,?,?,?,1,?)`).bind(sourceId, itemId, article.feed.name, article.title, url, url, article.feed.type, article.publishedAt));
    } else if (changed) {
      statements.push(database.prepare("UPDATE news_sources SET source_title=?,source_published_at=?,source_type=? WHERE id=?")
        .bind(article.title, article.publishedAt, repairCategory ? article.feed.type : source.source_type, sourceId));
      if (item?.status === "candidate" && item.editorial_title === source.source_title) {
        statements.push(database.prepare("UPDATE news_items SET editorial_title=?,updated_at=? WHERE id=? AND status='candidate' AND editorial_title=?")
          .bind(article.title, stamp, itemId, source.source_title));
      }
    }
    const evidence = { feed: article.feed.url, url, publishedAt: article.publishedAt, updatedAt: article.updatedAt,
      title: article.title, digest: article.fingerprint };
    const previousDigest = previousEvidence?.digest ?? null;
    if (!item && publish) {
      const eventId = uuid(`event:publish:${itemId}:${evidence.digest}`);
      statements.push(database.prepare(`INSERT OR IGNORE INTO news_events(id,news_item_id,actor_kind,action,previous_status,next_status,details,created_at)
        VALUES(?,?,'system','publish','candidate','published',?,?)`)
        .bind(eventId, itemId, JSON.stringify({ ...evidence, automatic: true, policy: NEWS_AUTO_POLICY_VERSION }), stamp));
    } else if (previousDigest !== evidence.digest || repairCategory) {
      const eventId = uuid(previous ? `event:update:${itemId}:${evidence.digest}${repairCategory ? ':category:'+article.feed.type : ''}` : `event:create:${itemId}`);
      statements.push(database.prepare(`INSERT OR IGNORE INTO news_events(id,news_item_id,actor_kind,action,previous_status,next_status,details,created_at)
        VALUES(?,?,'system',?,?,?,?,?)`).bind(eventId, itemId, previous ? "edit" : "create_candidate", previous ? item?.status ?? "candidate" : null, item?.status ?? "candidate",
          JSON.stringify({ ...evidence, ...(repairCategory ? { categoryCorrection: { from: source!.source_type, to: article.feed.type } } : {}) }), stamp));
    }
    if (!item) { created++; if (publish) published++; } else if (changed || previousDigest !== evidence.digest) updated++; else unchanged++;
  }

  // Execute all writes atomically via batch (single transaction).
  if (statements.length > 0) {
    try {
      await database.batch(statements);
    } catch (error) {
      if (error instanceof Error && /UNIQUE|FOREIGN KEY|CHECK constraint/iu.test(error.message)) throw new Error("NEWS_CONFLICT");
      throw error;
    }
  }
  return { created, updated, unchanged, skipped, published };}
