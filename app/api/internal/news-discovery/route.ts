import { getD1 } from "@/db";
import { importNewsCandidates, NEWS_SOURCES, type DiscoveredArticle } from "@/lib/news-discovery";
import type { CommunityDatabase } from "@/lib/community";
import { reserveNewsCandidateQuota } from "@/lib/news-quota";
import { env } from "cloudflare:workers";
import { isPrivateOrLoopbackHost, normalizeNewsSourceUrl } from "@/lib/news-editorial";

export const dynamic = "force-dynamic";

// Authenticated internal endpoint for RSS news discovery.
// Receives pre-parsed articles from GitHub Actions (processing happens there).
// Validates and persists candidates only; never fetches feeds, parses XML,
// publishes, approves or notifies.
// Requires NEWS_DISCOVERY_SECRET in env and Bearer token in Authorization header.

const MAX_CANDIDATES = 5;
const MAX_ARTICLES_PER_REQUEST = 5;

type ArticleInput = {
  feedKey?: unknown;
  title?: unknown;
  url?: unknown;
  publishedAt?: unknown;
  updatedAt?: unknown;
  fingerprint?: unknown;
  summary?: unknown;
};

function validateArticle(input: ArticleInput): DiscoveredArticle | null {
  if (!input || typeof input !== "object") return null;
  const feed = NEWS_SOURCES.find((f) => f.key === input.feedKey);
  if (!feed) return null;
  if (typeof input.title !== "string" || !input.title.trim() || input.title.length > 160) return null;
  const url = normalizeNewsSourceUrl(input.url);
  if (!url) return null;
  try { if (isPrivateOrLoopbackHost(new URL(url).hostname)) return null; } catch { return null; }
  if (new URL(url).hostname !== feed.host) return null;
  if (typeof input.publishedAt !== "string" || Number.isNaN(Date.parse(input.publishedAt))) return null;
  if (typeof input.updatedAt !== "string" || Number.isNaN(Date.parse(input.updatedAt))) return null;
  if (typeof input.fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(input.fingerprint)) return null;
  if (input.summary != null && (typeof input.summary !== "string" || input.summary.length > 600)) return null;
  return {
    feed,
    title: input.title.trim(),
    url,
    publishedAt: new Date(input.publishedAt).toISOString(),
    updatedAt: new Date(input.updatedAt).toISOString(),
    fingerprint: input.fingerprint,
    ...(typeof input.summary === "string" && input.summary.trim() ? { summary: input.summary.trim() } : {}),
  };
}

export async function POST(request: Request) {
  const secret = ((env as { NEWS_DISCOVERY_SECRET?: string }).NEWS_DISCOVERY_SECRET
    || (typeof process !== "undefined" ? process.env?.NEWS_DISCOVERY_SECRET : undefined))?.trim();
  const auth = request.headers.get("authorization") || "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
  if (!secret || !token || token !== secret) {
    return Response.json({ error: "No autorizado." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }

  const database = getD1() as unknown as CommunityDatabase;
  try { await database.prepare("SELECT 1 FROM news_items LIMIT 1").bind().first(); }
  catch { return Response.json({ error: "Esquema de noticias no disponible." }, { status: 503, headers: { "Cache-Control": "no-store" } }); }

  let body: { articles?: unknown; maxCandidates?: unknown };
  try { body = await request.json(); }
  catch { return Response.json({ error: "JSON inválido." }, { status: 400, headers: { "Cache-Control": "no-store" } }); }

  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json({ error: "Cuerpo inválido." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  if (body && (body as { mode?: unknown }).mode === "status") {
    const input = body as { mode: "status"; observedAt?: unknown; status?: unknown; sources?: unknown; pendingCandidates?: unknown };
    const observedAt = typeof input.observedAt === "string" && Number.isFinite(Date.parse(input.observedAt)) ? new Date(input.observedAt).toISOString() : null;
    if (!observedAt || !["success", "partial", "failed"].includes(String(input.status)) || !Array.isArray(input.sources) ||
        !Number.isSafeInteger(input.pendingCandidates) || Number(input.pendingCandidates) < 0 || input.pendingCandidates > 10_000 || input.sources.length > 20)
      return Response.json({ error: "Estado de sincronización inválido." }, { status: 400, headers: { "Cache-Control": "no-store" } });
    const sources = [];
    for (const raw of input.sources) {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return Response.json({ error: "Fuente inválida." }, { status: 400 });
      const source = raw as Record<string, unknown>;
      const key = String(source.key ?? "");
      if (!/^[a-z0-9_-]{1,40}$/.test(key) || !["OK", "ERROR"].includes(String(source.status)) ||
          !Number.isSafeInteger(source.articles) || Number(source.articles) < 0 || Number(source.articles) > 1000 ||
          source.latestPublishedAt != null && (typeof source.latestPublishedAt !== "string" || !Number.isFinite(Date.parse(source.latestPublishedAt))))
        return Response.json({ error: "Estado de fuente inválido." }, { status: 400 });
      sources.push({ key, status: source.status, articles: Number(source.articles),
        latestPublishedAt: source.latestPublishedAt ? new Date(String(source.latestPublishedAt)).toISOString() : null,
        errorType: typeof source.errorType === "string" && /^[A-Z_]{1,40}$/.test(source.errorType) ? source.errorType : null });
    }
    const status = input.status as "success" | "partial" | "failed";
    const lastSuccess = status === "success" ? observedAt : null;
    try {
      await database.prepare(`INSERT INTO news_sync_status(id,last_attempt_at,last_successful_at,status,sources_json,pending_candidates,updated_at)
        VALUES(1,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET last_attempt_at=excluded.last_attempt_at,
        last_successful_at=COALESCE(excluded.last_successful_at,news_sync_status.last_successful_at),status=excluded.status,
        sources_json=excluded.sources_json,pending_candidates=excluded.pending_candidates,updated_at=excluded.updated_at`)
        .bind(observedAt, lastSuccess, status, JSON.stringify(sources), Number(input.pendingCandidates), observedAt).run();
      return Response.json({ status: "OK" }, { headers: { "Cache-Control": "no-store" } });
    } catch (error) {
      console.error("[news-discovery] status write failed", error);
      return Response.json({ error: "No pudimos guardar el estado de Noticias." }, { status: 503, headers: { "Cache-Control": "no-store" } });
    }
  }
  if (!Array.isArray(body.articles)) {
    return Response.json({ error: "Se requiere 'articles' (array)." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  if (body.articles.length > MAX_ARTICLES_PER_REQUEST) {
    return Response.json({ error: "Demasiados artículos." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }

  const articles = [];
  for (const raw of body.articles) {
    const validated = validateArticle(raw as ArticleInput);
    if (!validated) {
      return Response.json({ error: "Artículo inválido o no autorizado." }, { status: 400, headers: { "Cache-Control": "no-store" } });
    }
    articles.push(validated);
  }

  const rawMax = Number(body.maxCandidates);
  const maxCandidates = Math.min(MAX_CANDIDATES, Math.max(1, Number.isFinite(rawMax) ? rawMax : MAX_CANDIDATES));
  const reserved = articles.length;
  if (reserved > 0) {
    try {
      const reservation = await reserveNewsCandidateQuota(database, reserved);
      if (!reservation) return Response.json({ error: "Límite diario de candidatas alcanzado.", code: "NEWS_DAILY_QUOTA" },
        { status: 429, headers: { "Cache-Control": "no-store", "Retry-After": "3600" } });
    } catch (error) {
      console.error("[news-discovery] daily quota reservation failed", error);
      return Response.json({ error: "No pudimos reservar la cuota diaria de Noticias." },
        { status: 503, headers: { "Cache-Control": "no-store" } });
    }
  }

  try {
    const result = await importNewsCandidates(database, articles, new Date(), maxCandidates);
    return Response.json({
      status: "OK",
      maxCandidates,
      totalReceived: articles.length,
      capped: Math.min(articles.length, maxCandidates),
      result,
      autoPublish: false,
      notifications: false,
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[news-discovery] import failed", error);
    return Response.json({ error: "Error al importar candidatas." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}

export async function GET() {
  return Response.json({ error: "Método no permitido." }, { status: 405, headers: { "Cache-Control": "no-store" } });
}
