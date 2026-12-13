import { aiSourceType } from "./ai.ts";
import { requireCommunityAdmin } from "./community-admin.ts";
import { CommunityError, type CommunityDatabase } from "./community.ts";
import { NEWS_SOURCES } from "./news-discovery.ts";
import { NEWS_AUTO_POLICY_VERSION, cleanAutoSummary, newsAutoPublishDecision, readNewsAutomation, writeNewsAutomation } from "./news-auto-publish.ts";
import { isNewsRelevance, isNewsSourceType, isNewsStatus, isNewsWindow, normalizeNewsImage, normalizeNewsSourceUrl } from "./news-editorial.ts";
import { bankImageFor } from "./news-bank.ts";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Row = Record<string, unknown>;
type NewsRow = Row & { id: string; status: string; updated_at: string; editorial_title: string; editorial_summary: string;
  relevance: string; valid_from: string | null; valid_until: string | null; origin_publication_id: string | null;
  editorial_body?: string | null; published_at?: string | null; approved_at?: string | null; topic: string | null;
  hero_image_url: string | null; hero_image_alt: string | null; hero_image_credit: string | null;
  hero_image_source_url: string | null; hero_image_rights_note: string | null; hero_image_rights_url: string | null };
type NewsAdminSource = Row & { id: string; publication_id: string | null; url: string; is_primary: number;
  source_published_at: string | null; source_removed_at?: string | null };
type Action = "create_candidate" | "create_draft" | "edit" | "approve" | "publish" | "reject" | "archive" | "reopen" | "feature" | "unfeature" | "source_add" | "source_remove";

function fail(code = "INVALID_NEWS", status: CommunityError["status"] = 400): never { throw new CommunityError(code, status); }
function id(value: unknown): string { if (typeof value !== "string" || !UUID.test(value)) fail(); return value as string; }
function bounded(value: unknown, max: number, required = false): string {
  if (typeof value !== "string") fail();
  const text = (value as string).normalize("NFC").trim();
  if (text.length > max || (required && !text)) fail();
  return text;
}
function nextTimestamp(previous: string): string {
  return new Date(Math.max(Date.now(), (Date.parse(previous) || 0) + 1)).toISOString();
}
function isConflict(error: unknown) { return error instanceof Error && /UNIQUE|FOREIGN KEY|CHECK constraint/iu.test(error.message); }

export async function listNewsAdmin(database: CommunityDatabase, params: URLSearchParams, publicDatabase: CommunityDatabase = database) {
  const status = params.get("status") || "candidate";
  if (status !== "all" && !isNewsStatus(status)) fail();
  const q = (params.get("q") || "").trim().slice(0, 100);
  const page = Math.min(100, Math.max(0, Number.parseInt(params.get("page") || "0", 10) || 0));
  const originMatches = q ? await publicDatabase.prepare("SELECT id FROM publications WHERE title LIKE ? ORDER BY updated_at DESC LIMIT 500")
    .bind("%" + q + "%").all<{ id: string }>() : { results: [] as { id: string }[] };
  const originIds = (originMatches.results || []).map(row => row.id);
  const originFilter = originIds.length ? " OR origin_publication_id IN (" + originIds.map(() => "?").join(",") + ")" : "";
  const [counts, rows] = await Promise.all([
    database.prepare("SELECT status, COUNT(*) AS count FROM news_items GROUP BY status").bind().all<{ status: string; count: number }>(),
    database.prepare("SELECT id,status,editorial_title,editorial_summary,topic,relevance,featured,valid_from,valid_until," +
      "updated_at,origin_publication_id FROM news_items WHERE (?='all' OR status=?) AND " +
      "(?='' OR editorial_title LIKE ? OR editorial_summary LIKE ?" + originFilter + ") " +
      "ORDER BY updated_at DESC,id DESC LIMIT 30 OFFSET ?")
      .bind(status, status, q, "%" + q + "%", "%" + q + "%", ...originIds, page * 30).all<Row>(),
  ]);
  const ids = [...new Set((rows.results || []).map(row => String(row.origin_publication_id || "")).filter(Boolean))];
  const catalog = new Map<string, Row>();
  for (let offset = 0; offset < ids.length; offset += 400) {
    const batch = ids.slice(offset, offset + 400);
    const result = await publicDatabase.prepare("SELECT id,title,removed_at FROM publications WHERE id IN (" + batch.map(() => "?").join(",") + ")")
      .bind(...batch).all<Row>();
    for (const row of result.results || []) catalog.set(String(row.id), row);
  }
  const items = (rows.results || []).map(row => ({
    ...row,
    origin_title: catalog.get(String(row.origin_publication_id))?.title ?? null,
    origin_removed_at: catalog.get(String(row.origin_publication_id))?.removed_at ?? null,
  }));
  return { counts: Object.fromEntries((counts.results || []).map((row) => [row.status, Number(row.count)])), items, page };
}
export async function searchNewsOrigins(database: CommunityDatabase, query: string, publicDatabase: CommunityDatabase = database) {
  const q = query.trim().slice(0, 100);
  if (q.length < 2) return [];
  const rows = await publicDatabase.prepare("SELECT id,title,summary,source,official_url,removed_at FROM publications " +
    "WHERE title LIKE ? OR summary LIKE ? OR source LIKE ? ORDER BY updated_at DESC LIMIT 25")
    .bind("%" + q + "%", "%" + q + "%", "%" + q + "%").all<Row>();
  const ids = (rows.results || []).map(row => String(row.id));
  const existing = new Map<string, string>();
  if (ids.length) {
    const registered = await database.prepare("SELECT id,origin_publication_id FROM news_items WHERE origin_publication_id IN (" +
      ids.map(() => "?").join(",") + ")").bind(...ids).all<Row>();
    for (const row of registered.results || []) existing.set(String(row.origin_publication_id), String(row.id));
  }
  return (rows.results || []).map(row => ({ ...row, existing_news_id: existing.get(String(row.id)) || null }));
}

export async function newsAdminDetail(database: CommunityDatabase, newsId: string, publicDatabase: CommunityDatabase = database) {
  const item = await database.prepare(`SELECT n.id,n.origin_publication_id,n.status,n.editorial_title,n.editorial_summary,
    n.editorial_body,n.hero_image_url,n.hero_image_alt,n.hero_image_credit,n.hero_image_source_url,
    n.hero_image_rights_note,n.hero_image_rights_url,n.topic,n.relevance,n.featured,n.valid_from,n.valid_until,
    n.approved_at,n.published_at,n.created_at,n.updated_at FROM news_items n WHERE n.id=?`)
    .bind(id(newsId)).first<NewsRow>();
  if (!item) fail("NOT_FOUND", 404);
  const [sources, events, duplicateRows] = await Promise.all([
    database.prepare(`SELECT id,publication_id,source_name,source_title,url,source_type,is_primary,position,
      source_published_at,created_at FROM news_sources WHERE news_item_id=? ORDER BY position,created_at`)
      .bind(newsId).all<NewsAdminSource>(),
    database.prepare(`SELECT e.actor_kind,e.action,e.previous_status,e.next_status,e.details,e.created_at,
      COALESCE(u.name,'Administrador ya no disponible') AS actor_name FROM news_events e
      LEFT JOIN "user" u ON u.id=e.actor_user_id WHERE e.news_item_id=? ORDER BY e.created_at DESC LIMIT 100`)
      .bind(newsId).all<Row>(),
    database.prepare(`SELECT s.id FROM news_sources s JOIN news_sources other
      ON other.news_item_id<>s.news_item_id AND (other.normalized_url=s.normalized_url
        OR (s.publication_id IS NOT NULL AND other.publication_id=s.publication_id)) WHERE s.news_item_id=? LIMIT 10`)
      .bind(newsId).all<{ id: string }>(),
  ]);
  const publicIds = [...new Set([item.origin_publication_id, ...(sources.results || []).map(row => String(row.publication_id || ""))]
    .filter((value): value is string => typeof value === "string" && Boolean(value)))];
  const catalog = new Map<string, Row>();
  if (publicIds.length) {
    const rows = await publicDatabase.prepare("SELECT id,title,official_url,removed_at FROM publications WHERE id IN (" +
      publicIds.map(() => "?").join(",") + ")").bind(...publicIds).all<Row>();
    for (const row of rows.results || []) catalog.set(String(row.id), row);
  }
  const origin = item.origin_publication_id ? catalog.get(item.origin_publication_id) : undefined;
  const hydratedItem = { ...item, origin_title: origin?.title ?? null, origin_url: origin?.official_url ?? null,
    origin_removed_at: origin?.removed_at ?? null };
  const hydratedSources = (sources.results || []).map(row => ({ ...row,
    source_removed_at: row.publication_id ? catalog.get(String(row.publication_id))?.removed_at ?? null : null }));
  return { item: hydratedItem, sources: hydratedSources, events: events.results || [],
    sharedSourceIds: [...new Set((duplicateRows.results || []).map((row) => row.id))] };
}
async function loadCurrent(database: CommunityDatabase, input: Record<string, unknown>) {
  const newsId = id(input.id), expected = bounded(input.updatedAt, 100, true);
  const current = await database.prepare(`SELECT id,status,updated_at,editorial_title,editorial_summary,topic,relevance,
    valid_from,valid_until,origin_publication_id,hero_image_url,hero_image_alt,hero_image_credit,
    hero_image_source_url,hero_image_rights_note,hero_image_rights_url FROM news_items WHERE id=?`).bind(newsId).first<NewsRow>();
  if (!current) fail("NOT_FOUND", 404);
  if (current.updated_at !== expected) fail("NEWS_STALE", 409);
  return current;
}

async function applyBatch(database: CommunityDatabase, statements: unknown[], eventIndex = 0) {
  try {
    const result = await database.batch(statements);
    if (Number(result[eventIndex]?.meta?.changes || 0) !== 1) fail("NEWS_STALE", 409);
  } catch (error) { if (isConflict(error)) fail("NEWS_CONFLICT", 409); throw error; }
}

function event(database: CommunityDatabase, eventId: string, item: NewsRow, actorId: string, action: Action,
  nextStatus: string | null, details: Record<string, unknown>, now: string) {
  return database.prepare(`INSERT INTO news_events(id,news_item_id,actor_user_id,actor_kind,action,previous_status,next_status,details,created_at)
    SELECT ?,id,?,'admin',?,?,?,?,? FROM news_items WHERE id=? AND updated_at=?`)
    .bind(eventId, actorId, action, item.status, nextStatus, JSON.stringify(details), now, item.id, item.updated_at);
}
export async function mutateNewsAdmin(database: CommunityDatabase, actorId: string, input: Record<string, unknown>, publicDatabase: CommunityDatabase = database) {
  await requireCommunityAdmin(database, actorId);
  const action = input.action;
  if (action === "create_draft") {
    const title = bounded(input.title, 160, true), summary = bounded(input.summary, 1200, true);
    const sourceName = bounded(input.sourceName, 120, true), url = normalizeNewsSourceUrl(input.url);
    const publishedAt = bounded(input.sourcePublishedAt ?? "", 10);
    if (!url || !isNewsSourceType(input.sourceType) ||
        publishedAt && (!/^\d{4}-\d{2}-\d{2}$/.test(publishedAt) ||
          Number.isNaN(Date.parse(publishedAt)) || new Date(publishedAt).toISOString().slice(0, 10) !== publishedAt)) fail();
    const now = new Date().toISOString(), newsId = crypto.randomUUID();
    await applyBatch(database, [
      database.prepare(`INSERT INTO news_items(id,status,editorial_title,editorial_summary,created_by_user_id,created_at,updated_at)
        VALUES(?,'candidate',?,?,?,?,?)`).bind(newsId, title, summary, actorId, now, now),
      database.prepare(`INSERT INTO news_sources(id,news_item_id,source_name,source_title,url,normalized_url,
        source_type,is_primary,source_published_at) VALUES(?,?,?,?,?,?,?,1,?)`)
        .bind(crypto.randomUUID(), newsId, sourceName, title, url, url, input.sourceType, publishedAt || null),
      database.prepare(`INSERT INTO news_events(id,news_item_id,actor_user_id,actor_kind,action,next_status,details,created_at)
        VALUES(?,?,?,'admin','create_candidate','candidate',?,?)`)
        .bind(crypto.randomUUID(), newsId, actorId, '{"manual":true}', now),
    ]);
    return { id: newsId };
  }
  if (action === "create_candidate") {
    const publicationId = bounded(input.publicationId, 240, true);
    const publication = await publicDatabase.prepare(`SELECT id,title,summary,source,official_url,source_published_at,removed_at
      FROM publications WHERE id=?`).bind(publicationId).first<Row>();
    if (!publication) fail("NOT_FOUND", 404);
    const now = new Date().toISOString(), newsId = crypto.randomUUID(), eventId = crypto.randomUUID();
    const url = normalizeNewsSourceUrl(publication.official_url);
    const statements: unknown[] = [database.prepare(`INSERT INTO news_items
      (id,origin_publication_id,status,editorial_title,editorial_summary,created_by_user_id,created_at,updated_at)
      VALUES(?,?,'candidate',?,?,?, ?,?)`).bind(newsId, publicationId, String(publication.title).slice(0, 160),
        String(publication.summary || "").slice(0, 1200), actorId, now, now)];
    if (url) statements.push(database.prepare(`INSERT INTO news_sources
      (id,news_item_id,publication_id,source_name,source_title,url,normalized_url,source_type,is_primary,source_published_at)
      VALUES(?,?,?,?,?,?,?,?,1,?)`).bind(crypto.randomUUID(), newsId, publicationId, String(publication.source).slice(0, 120),
      String(publication.title).slice(0, 160), url, url, aiSourceType(String(publication.source)), publication.source_published_at || null));
    statements.push(database.prepare(`INSERT INTO news_events(id,news_item_id,actor_user_id,actor_kind,action,next_status,details,created_at)
      VALUES(?,?,?,'admin','create_candidate','candidate',?,?)`).bind(eventId, newsId, actorId, JSON.stringify({ publicationId }), now));
    await applyBatch(database, statements, 0);
    return { id: newsId, warning: publication.removed_at ? "La publicación de origen fue retirada; revisá su vigencia." : null };
  }

  if (!(["edit", "approve", "publish", "reject", "archive", "reopen", "feature", "unfeature", "source_add", "source_remove"] as unknown[]).includes(action)) fail();
  const kind = action as Action, item = await loadCurrent(database, input);
  const now = nextTimestamp(item.updated_at), eventId = crypto.randomUUID();
  let nextStatus: string | null = null, details: Record<string, unknown> = {};
  let mutation: unknown[] = [], warning: string | null = null;

  if (kind === "edit") {
    if (!["candidate", "approved"].includes(item.status)) fail("NEWS_REVIEW_REQUIRED", 409);
    const title = bounded(input.title, 160), summary = bounded(input.summary, 1200), topic = bounded(input.topic ?? "", 80);
    const body = bounded(input.body ?? "", 20_000), image = normalizeNewsImage(input);
    if (image === undefined) fail("NEWS_IMAGE_RIGHTS_REQUIRED", 400);
    if (!isNewsRelevance(input.relevance) || typeof input.validFrom !== "string" && input.validFrom !== null ||
      typeof input.validUntil !== "string" && input.validUntil !== null || !isNewsWindow(input.validFrom, input.validUntil)) fail();
    nextStatus = item.status === "approved" ? "candidate" : item.status;
    mutation = [database.prepare(`UPDATE news_items SET editorial_title=?,editorial_summary=?,editorial_body=?,
      hero_image_url=?,hero_image_alt=?,hero_image_credit=?,hero_image_source_url=?,hero_image_rights_note=?,hero_image_rights_url=?,
      topic=?,relevance=?,valid_from=?,valid_until=?,status=?,approved_at=NULL,approved_by_user_id=NULL,updated_at=?
      WHERE id=? AND updated_at=? AND EXISTS(SELECT 1 FROM news_events WHERE id=?)`)
      .bind(title, summary, body || null, image?.url ?? null, image?.alt ?? null, image?.credit ?? null,
        image?.sourceUrl ?? null, image?.rightsNote ?? null, image?.rightsUrl ?? null,
        topic || null, input.relevance, input.validFrom, input.validUntil, nextStatus, now, item.id, item.updated_at, eventId)];
    details = { fields: ["editorial_title", "editorial_summary", "editorial_body", "hero_image", "topic", "relevance", "valid_from", "valid_until"] };
  } else if (kind === "source_add") {
    if (!["candidate", "approved", "published"].includes(item.status)) fail("NEWS_TRANSITION", 409);
    const url = normalizeNewsSourceUrl(input.url), sourceName = bounded(input.sourceName, 120, true);
    const sourceTitle = bounded(input.sourceTitle, 160, true), publicationId = input.publicationId == null ? null : bounded(input.publicationId, 240, true);
    if (!url || !isNewsSourceType(input.sourceType) || typeof input.isPrimary !== "boolean") fail();
    if (publicationId) {
      const linked = await publicDatabase.prepare("SELECT official_url FROM publications WHERE id=?").bind(publicationId).first<{ official_url: string }>();
      if (!linked || normalizeNewsSourceUrl(linked.official_url) !== url) fail();
    }
    const sourceId = crypto.randomUUID();
    const previousPrimary = input.isPrimary ? await database.prepare("SELECT id FROM news_sources WHERE news_item_id=? AND is_primary=1")
      .bind(item.id).first<{ id: string }>() : null;
    const reused = await database.prepare(`SELECT 1 AS found FROM news_sources WHERE news_item_id<>?
      AND (normalized_url=? OR (? IS NOT NULL AND publication_id=?)) LIMIT 1`)
      .bind(item.id, url, publicationId, publicationId).first();
    if (reused) warning = "Otra noticia ya cita esta publicación o URL. Revisá si trata el mismo hecho.";
    if (input.isPrimary) mutation.push(database.prepare(`UPDATE news_sources SET is_primary=0 WHERE news_item_id=?
      AND EXISTS(SELECT 1 FROM news_events WHERE id=?)`).bind(item.id, eventId));
    mutation.push(database.prepare(`INSERT INTO news_sources(id,news_item_id,publication_id,source_name,source_title,url,normalized_url,source_type,is_primary,position,created_at)
      SELECT ?,id,?,?,?,?,?,?,?,?,? FROM news_items WHERE id=? AND updated_at=? AND EXISTS(SELECT 1 FROM news_events WHERE id=?)`)
      .bind(sourceId, publicationId, sourceName, sourceTitle, url, url, input.sourceType, Number(input.isPrimary), 0, now,
        item.id, item.updated_at, eventId));
    mutation.push(database.prepare("UPDATE news_items SET updated_at=? WHERE id=? AND updated_at=? AND EXISTS(SELECT 1 FROM news_sources WHERE id=?)")
      .bind(now, item.id, item.updated_at, sourceId));
    details = { sourceId, previousPrimaryId: previousPrimary?.id || null };
  } else if (kind === "source_remove") {
    if (!["candidate", "approved", "published"].includes(item.status)) fail("NEWS_TRANSITION", 409);
    const sourceId = id(input.sourceId);
    const source = await database.prepare("SELECT is_primary,url FROM news_sources WHERE id=? AND news_item_id=?")
      .bind(sourceId, item.id).first<{ is_primary: number; url: string }>();
    if (!source) fail("NOT_FOUND", 404);
    if (item.status === "published" && source.is_primary) fail("NEWS_PRIMARY_REQUIRED", 409);
    mutation = [database.prepare(`DELETE FROM news_sources WHERE id=? AND news_item_id=? AND EXISTS(SELECT 1 FROM news_events WHERE id=?)`)
      .bind(sourceId, item.id, eventId), database.prepare("UPDATE news_items SET updated_at=? WHERE id=? AND updated_at=? AND EXISTS(SELECT 1 FROM news_events WHERE id=?)")
      .bind(now, item.id, item.updated_at, eventId)];
    details = { sourceId, url: source.url.slice(0, 500) };
  } else {
    const transitions: Partial<Record<Action, [string[], string]>> = {
      approve: [["candidate"], "approved"], publish: [["approved"], "published"],
      reject: [["candidate", "approved"], "rejected"], archive: [["candidate", "approved", "published"], "archived"],
      reopen: [["rejected", "archived"], "candidate"],
    };
    const transition = transitions[kind];
    if (transition && !transition[0].includes(item.status)) fail("NEWS_TRANSITION", 409);
    if ((kind === "feature" || kind === "unfeature") && item.status !== "published") fail("NEWS_TRANSITION", 409);
    nextStatus = transition?.[1] ?? item.status;
    if (kind === "approve" || kind === "publish") {
      if (!item.editorial_title.trim() || !item.editorial_summary.trim()) fail("NEWS_INCOMPLETE", 409);
      if (item.hero_image_url && !normalizeNewsImage({ imageUrl: item.hero_image_url, imageAlt: item.hero_image_alt,
        imageCredit: item.hero_image_credit, imageSourceUrl: item.hero_image_source_url,
        imageRightsNote: item.hero_image_rights_note, imageRightsUrl: item.hero_image_rights_url })) fail("NEWS_IMAGE_RIGHTS_REQUIRED", 409);
      if (kind === "approve" && item.hero_image_url) {
        if (input.confirmImageRights !== true) fail("NEWS_IMAGE_RIGHTS_UNREVIEWED", 409);
        details = { imageRightsReviewed: true };
      }
    }
    if (kind === "publish") {
      if (!isNewsWindow(item.valid_from, item.valid_until) || item.relevance === "urgente" && !item.valid_until) fail("NEWS_INCOMPLETE", 409);
      if (item.valid_until && item.valid_until <= now) fail("NEWS_INCOMPLETE", 409);
      const main = await database.prepare("SELECT url,publication_id FROM news_sources WHERE news_item_id=? AND is_primary=1")
        .bind(item.id).first<{ url: string; publication_id: string | null }>();
      if (!main || !normalizeNewsSourceUrl(main.url)) fail("NEWS_PRIMARY_REQUIRED", 409);
      const mainPublication = main.publication_id
        ? await publicDatabase.prepare("SELECT removed_at FROM publications WHERE id=?").bind(main.publication_id).first<{ removed_at: string | null }>()
        : null;
      const mainWithdrawn = Boolean(main.publication_id && (!mainPublication || mainPublication.removed_at));
      if (mainWithdrawn && input.confirmWithdrawnOrigin !== true) fail("NEWS_ORIGIN_WITHDRAWN", 409);
      if (mainWithdrawn) details = { withdrawnOriginReviewed: true };
      if (item.origin_publication_id) {
        const origin = await publicDatabase.prepare("SELECT removed_at FROM publications WHERE id=?")
          .bind(item.origin_publication_id).first<{ removed_at: string | null }>();
        if ((!origin || origin.removed_at) && input.confirmWithdrawnOrigin !== true) fail("NEWS_ORIGIN_WITHDRAWN", 409);
        if (!origin || origin.removed_at) details = { withdrawnOriginReviewed: true };
      }    }
    if (kind === "reject") details = { reason: bounded(input.reason ?? "", 300, true) };
    // Every approved/published item gets a stable AI illustration when the
    // editor did not choose an original authorized photo. The previous
    // published image is avoided so adjacent cards never repeat.
    const bank = (kind === "approve" || kind === "publish") && !item.hero_image_url
      ? bankImageFor({ id: item.id, title: item.editorial_title, summary: item.editorial_summary, topic: item.topic,
        avoidUrls: [(await database.prepare(`SELECT hero_image_url FROM news_items WHERE status='published'
          AND hero_image_url IS NOT NULL AND id<>? ORDER BY published_at DESC, updated_at DESC LIMIT 1`)
          .bind(item.id).first<{ hero_image_url: string }>())?.hero_image_url] })
      : null;
    if (bank) details = { ...details, bankImageId: bank.id };
    const assignment = kind === "feature" || kind === "unfeature" ? "featured=?" : "status=?";
    const assigned = kind === "feature" ? 1 : kind === "unfeature" ? 0 : nextStatus;
    const extra = kind === "approve" ? ",approved_at=?,approved_by_user_id=?" : kind === "publish" ? ",published_at=?"
      : kind === "reopen" ? ",approved_at=NULL,approved_by_user_id=NULL,published_at=NULL,featured=0" : "";
    const extraValues = kind === "approve" ? [now, actorId] : kind === "publish" ? [now] : [];
    const bankSql = bank ? ",hero_image_url=?,hero_image_alt=?,hero_image_credit=?,hero_image_source_url=?,hero_image_rights_note=?,hero_image_rights_url=?" : "";
    const bankValues = bank ? [bank.url, bank.alt, bank.credit, bank.sourceUrl, bank.rightsNote, bank.rightsUrl] : [];
    mutation = [database.prepare(`UPDATE news_items SET ${assignment}${extra}${bankSql},updated_at=? WHERE id=? AND updated_at=?
      AND EXISTS(SELECT 1 FROM news_events WHERE id=?)`)
      .bind(assigned, ...extraValues, ...bankValues, now, item.id, item.updated_at, eventId)];
  }

  const statements = [event(database, eventId, item, actorId, kind, nextStatus, details, now), ...mutation];
  await applyBatch(database, statements);
  return { id: item.id, updatedAt: now, warning };
}

export async function listNewsSources(database: CommunityDatabase) {
  try {
    const [rows, names] = await Promise.all([
      database.prepare("SELECT source_type, COUNT(*) AS source_count, COUNT(DISTINCT source_name) AS name_count FROM news_sources GROUP BY source_type ORDER BY source_type")
        .bind().all<Row>(),
      database.prepare("SELECT source_type, source_name, COUNT(*) AS count FROM news_sources GROUP BY source_type, source_name ORDER BY source_type, source_name")
        .bind().all<Row>(),
    ]);
    const result = new Map<string, { type: string; total: number; distinctNames: number; names: { name: string; count: number }[] }>();
    for (const row of rows.results || []) result.set(String(row.source_type), {
      type: String(row.source_type), total: Number(row.source_count), distinctNames: Number(row.name_count), names: [] });
    for (const row of names.results || []) {
      const entry = result.get(String(row.source_type));
      if (entry) entry.names.push({ name: String(row.source_name), count: Number(row.count) });
    }
    return [...result.values()];
  } catch (error) {
    if (error instanceof Error && /no such table/i.test(error.message)) return [];
    throw error;
  }
}

export async function getNewsAutomation(database: CommunityDatabase) {
  return readNewsAutomation(database);
}

export async function setNewsAutomation(database: CommunityDatabase, actorId: string, enabled: unknown) {
  await requireCommunityAdmin(database, actorId);
  if (typeof enabled !== "boolean") fail();
  try {
    return await writeNewsAutomation(database, enabled, actorId);
  } catch (error) {
    if (error instanceof Error && error.message === "NEWS_AUTOMATION_UNAVAILABLE") fail("NEWS_AUTOMATION_UNAVAILABLE", 503);
    throw error;
  }
}

// Controlled one-time promotion of existing candidates. It applies the same
// conservative policy as the importer and never publishes more than five.
export async function publishEligibleCandidates(database: CommunityDatabase, actorId: string) {
  await requireCommunityAdmin(database, actorId);
  const rows = await database.prepare(`SELECT n.id,n.editorial_title,n.editorial_summary,n.topic,n.hero_image_url,n.created_at,n.updated_at,
    s.source_name,s.source_type,s.url,s.source_published_at
    FROM news_items n JOIN news_sources s ON s.news_item_id=n.id AND s.is_primary=1
    WHERE n.status='candidate' ORDER BY n.created_at LIMIT 50`).bind().all<Row>();
  const publishedIds: string[] = [];
  let previousImage = (await database.prepare(`SELECT hero_image_url FROM news_items WHERE status='published'
    AND hero_image_url IS NOT NULL ORDER BY published_at DESC, updated_at DESC LIMIT 1`).bind().first<{ hero_image_url: string }>())?.hero_image_url;
  for (const row of rows.results || []) {
    if (publishedIds.length >= 5) break;
    const feed = NEWS_SOURCES.find((candidate) => candidate.name === row.source_name && candidate.type === row.source_type);
    if (!feed) continue;
    const decision = newsAutoPublishDecision({
      title: String(row.editorial_title ?? ""), url: String(row.url ?? ""),
      summary: String(row.editorial_summary ?? ""), publishedAt: row.source_published_at ? String(row.source_published_at) : null,
      sourceName: String(row.source_name ?? ""), sourceType: row.source_type as "official" | "public" | "union" | "media",
      host: feed.host, pathPrefix: "pathPrefix" in feed ? feed.pathPrefix : undefined,
    });
    if (!decision.publish) continue;
    const now = nextTimestamp(String(row.updated_at));
    const summary = cleanAutoSummary(row.editorial_summary) || decision.summary;
    const bank = row.hero_image_url ? null : bankImageFor({ id: String(row.id), title: String(row.editorial_title ?? ""),
      summary, topic: row.topic ? String(row.topic) : null, avoidUrls: [previousImage] });
    const bankSql = bank ? ",hero_image_url=?,hero_image_alt=?,hero_image_credit=?,hero_image_source_url=?,hero_image_rights_note=?,hero_image_rights_url=?" : "";
    const bankValues = bank ? [bank.url, bank.alt, bank.credit, bank.sourceUrl, bank.rightsNote, bank.rightsUrl] : [];
    if (bank) previousImage = bank.url;
    else if (row.hero_image_url) previousImage = String(row.hero_image_url);
    const eventId = crypto.randomUUID();
    const result = await database.batch([
      database.prepare(`UPDATE news_items SET status='published',editorial_summary=?,approved_at=?,approved_by_user_id=?,
        published_at=?${bankSql},updated_at=? WHERE id=? AND status='candidate' AND updated_at=?`)
        .bind(summary, now, actorId, now, ...bankValues, now, row.id, row.updated_at),
      database.prepare(`INSERT INTO news_events(id,news_item_id,actor_user_id,actor_kind,action,previous_status,next_status,details,created_at)
        SELECT ?,id,?,'admin','publish','candidate','published',?,? FROM news_items
        WHERE id=? AND status='published' AND updated_at=?`)
        .bind(eventId, actorId, JSON.stringify({ automatic: true, bulk: true, policy: NEWS_AUTO_POLICY_VERSION,
          sourceUrl: String(row.url ?? "").slice(0, 500) }), now, row.id, now),
    ]);
    if (Number(result?.[0]?.meta?.changes || 0) === 1) publishedIds.push(String(row.id));
  }
  return { examined: (rows.results || []).length, published: publishedIds.length, publishedIds,
    policyVersion: NEWS_AUTO_POLICY_VERSION };
}
