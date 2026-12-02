// Bounded HTML extractor for the provincial education section. It is intentionally
// isolated from the RSS/Atom path: no XML parser, no DOM implementation, no browser.
// It stores only the listing metadata (title, date and canonical link); it never
// downloads images or copies article bodies.
import { createHash } from 'node:crypto';
import { NEWS_HTML_FEEDS } from '../lib/news-discovery.ts';

export const NEWS_HTML_MAX_BYTES = 300_000;
export const NEWS_HTML_MAX_ARTICLES = 20;
export const NEWS_HTML_WINDOW_DAYS = 45;
export const NEWS_HTML_TIMEOUT_MS = 15_000;

const MONTHS = { ene: 0, feb: 1, mar: 2, abr: 3, may: 4, jun: 5, jul: 6, ago: 7, sep: 8, set: 8, oct: 9, nov: 10, dic: 11 };
const hash = value => createHash('sha256').update(value).digest('hex');

const decode = text => text
  .replace(/&#(x[0-9a-f]+|\d+);|&([a-z]+);/gi, (value, number, named) => {
    if (number) {
      const hex = number[0].toLowerCase() === 'x';
      const point = Number.parseInt(hex ? number.slice(1) : number, hex ? 16 : 10);
      return point > 0 && point <= 0x10ffff ? String.fromCodePoint(point) : '';
    }
    return ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' })[named.toLowerCase()] ?? value;
  });

const clean = value => decode(value).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();

// "27 Nov 2026" -> 2026-11-27T12:00:00.000Z. A timezone-free listing date is anchored
// at noon UTC so it cannot drift into the previous/next day in local time.
export function parseListingDate(value) {
  const match = /(\d{1,2})\s+([a-záéíóú]{3,})\.?\s+(\d{4})/i.exec(clean(value));
  if (!match) return null;
  const month = MONTHS[match[2].slice(0, 3).toLowerCase()];
  if (month === undefined) return null;
  const day = Number(match[1]), year = Number(match[3]);
  const date = new Date(Date.UTC(year, month, day, 12));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month && date.getUTCDate() === day
    ? date.toISOString() : null;
}

export function canonicalArticleUrl(value, feed) {
  let url;
  try { url = new URL(value); } catch { return null; }
  const pathPrefix = feed.pathPrefix;
  const escapedPrefix = pathPrefix?.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (url.protocol !== 'https:' || url.hostname !== feed.host || url.username || url.password ||
      url.search || url.hash || !pathPrefix || !url.pathname.startsWith(pathPrefix) ||
      !new RegExp(`^${escapedPrefix}\\d{1,10}\\/[a-z0-9-]{1,120}$`, 'i').test(url.pathname))
    return null;
  return url.origin + url.pathname;
}

export function extractComTucumanArticles(html, feed, now = new Date()) {
  if (html.length > NEWS_HTML_MAX_BYTES) throw Error('NEWS_HTML_TOO_LARGE');
  // The listing must still expose article titles and dates. A page that answers 200
  // with a different layout is a format failure, never an empty-success result.
  const blocks = [...html.matchAll(/<h2[^>]*class="[^"]*\bpost-title\b[^"]*"[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi)];
  if (!blocks.length) throw Error('NEWS_HTML_FORMAT');
  const windowStart = now.getTime() - NEWS_HTML_WINDOW_DAYS * 86_400_000;
  const windowEnd = now.getTime() + 86_400_000;
  const seen = new Set(), articles = [];
  let structural = 0, latest = 0;
  for (const [index, block] of blocks.entries()) {
    const url = canonicalArticleUrl(decode(block[1]).trim(), feed);
    const title = clean(block[2]).slice(0, 160);
    const nextBlock = blocks[index + 1]?.index ?? block.index + block[0].length + 900;
    const tail = html.slice(block.index, Math.min(nextBlock, block.index + block[0].length + 900));
    const dateBlock = /<span[^>]*class="[^"]*\bpost-date\b[^"]*"[^>]*>([\s\S]*?)<\/span>/i.exec(tail);
    const publishedAt = parseListingDate(dateBlock?.[1] ?? tail);
    if (!url || !title || !publishedAt) continue;
    structural++;
    const time = Date.parse(publishedAt);
    if (time > latest) latest = time;
    if (!relevantToFeed(title, feed.key)) continue;
    if (time < windowStart || time > windowEnd || seen.has(url)) continue;
    seen.add(url);
    articles.push({ feed, title, url, publishedAt, updatedAt: publishedAt,
      fingerprint: hash(`${title}|${publishedAt}|${publishedAt}|`) });
  }
  if (!structural) throw Error('NEWS_HTML_FORMAT');
  return { articles: articles.slice(0, NEWS_HTML_MAX_ARTICLES), latestPublishedAt: latest ? new Date(latest).toISOString() : null };
}

const fold = value => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
const EDUCATION_TERMS = /\b(docent|educacion|escuela|maestr|profesor|ensenanza|aula|alumn|estudiant|formacion|pedagog|clase|instituto)\w*/;
const PAY_TERMS = /\b(paritaria|salari|sueldo|haber|remuneracion|cronograma|pago|incentivo|recomposicion|liquidacion)\w*/;
function relevantToFeed(title, key) {
  if (key === 'comtucuman') return true;
  if (key === 'economia') return EDUCATION_TERMS.test(fold(title)) || PAY_TERMS.test(fold(title));
  if (key === 'govtucuman') return EDUCATION_TERMS.test(fold(title)) || PAY_TERMS.test(fold(title));
  return false;
}

async function readBounded(response) {
  const reader = response.body?.getReader();
  if (!reader) {
    const declared = Number(response.headers.get('content-length') || 0);
    if (Number.isFinite(declared) && declared > NEWS_HTML_MAX_BYTES) throw Error('NEWS_HTML_TOO_LARGE');
    const text = await response.text();
    if (text.length > NEWS_HTML_MAX_BYTES) throw Error('NEWS_HTML_TOO_LARGE');
    return text;
  }
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > NEWS_HTML_MAX_BYTES) { await reader.cancel(); throw Error('NEWS_HTML_TOO_LARGE'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  const text = new TextDecoder('utf-8').decode(bytes);
  if (text.length > NEWS_HTML_MAX_BYTES) throw Error('NEWS_HTML_TOO_LARGE');
  return text;
}

export async function extractNewsHtml(feed, fetcher = fetch, now = new Date()) {
  if (!NEWS_HTML_FEEDS.includes(feed)) throw Error('NEWS_HTML_SOURCE_INVALID');
  let listing;
  try { listing = new URL(feed.url); } catch { throw Error('NEWS_HTML_URL_INVALID'); }
  if (listing.protocol !== 'https:' || listing.hostname !== feed.host || listing.username || listing.password ||
      listing.search || listing.hash || !/^\/secciones\/(6\/educacion|1\/gobernacion\/pagina\/1|4\/economia-produccion\/pagina\/1)$/.test(listing.pathname))
    throw Error('NEWS_HTML_URL_INVALID');
  let response;
  try {
    response = await fetcher(listing.href, {
      signal: AbortSignal.timeout(NEWS_HTML_TIMEOUT_MS),
      redirect: 'error',
      headers: { Accept: 'text/html,application/xhtml+xml' },
    });
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') throw Error('NEWS_HTML_TIMEOUT', { cause: error });
    throw Error('NEWS_HTML_NETWORK', { cause: error });
  }
  if (!response.ok) throw Error(`NEWS_HTML_HTTP_${response.status}`);
  const contentType = response.headers.get('content-type') || '';
  if (contentType && !/text\/html|application\/xhtml\+xml/i.test(contentType)) throw Error('NEWS_HTML_CONTENT_TYPE_INVALID');
  const html = await readBounded(response);
  return extractComTucumanArticles(html, feed, now);
}
