import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { DatabaseSync } from "node:sqlite";
import type { CommunityDatabase } from "./community.ts";
import { importNewsCandidates, NEWS_FEEDS, parseNewsFeed } from "./news-discovery.ts";
import { isNewsOlderThanRetention, NEWS_RETENTION_MS, purgeExpiredNews } from "./news-retention.ts";

const NOW = new Date("2026-12-19T12:00:00.000Z");
const CUTOFF = new Date(NOW.getTime() - NEWS_RETENTION_MS).toISOString();
type SqlValue = null | number | bigint | string | Uint8Array;

function fixture() {
  const raw = new DatabaseSync(":memory:");
  raw.exec(`PRAGMA foreign_keys=ON; CREATE TABLE "user"(id TEXT PRIMARY KEY);`);
  raw.exec(readFileSync(new URL("../turso/private-migrations/0003_private_news_editorial.sql", import.meta.url), "utf8"));
  const database = {
    prepare(sql: string) {
      let args: SqlValue[] = [];
      const statement = {
        bind(...values: unknown[]) { args = values as SqlValue[]; return statement; },
        first: async <T>() => (raw.prepare(sql).get(...args) as T | undefined) ?? null,
        all: async <T>() => ({ results: raw.prepare(sql).all(...args) as T[] }),
        run: async () => ({ meta: { changes: Number(raw.prepare(sql).run(...args).changes) } }),
        runSync: () => ({ meta: { changes: Number(raw.prepare(sql).run(...args).changes) } }),
      };
      return statement;
    },
    async batch(statements: unknown[]) {
      raw.exec("BEGIN");
      try {
        const results = statements.map((statement) => (statement as { runSync(): { meta: { changes: number } } }).runSync());
        raw.exec("COMMIT");
        return results;
      } catch (error) { raw.exec("ROLLBACK"); throw error; }
    },
  } as unknown as CommunityDatabase;
  return { raw, database };
}

function addItem(raw: DatabaseSync, id: string, options: {
  status?: string; publishedAt?: string | null; sourcePublishedAt?: string | null; createdAt?: string;
  sources?: Array<{ id: string; sourcePublishedAt?: string | null; primary?: boolean }>; events?: number;
} = {}) {
  const stamp = options.createdAt ?? NOW.toISOString();
  raw.prepare(`INSERT INTO news_items(id,status,editorial_title,editorial_summary,topic,relevance,published_at,created_at,updated_at)
    VALUES(?,?,?,?,?,?,?,?,?)`).run(id, options.status ?? "published", `Nota ${id}`, "Resumen editorial sintético", "Educación",
    "informativa", options.publishedAt ?? null, stamp, stamp);
  for (const [index, source] of (options.sources ?? [{ id: `source-${id}`, sourcePublishedAt: options.sourcePublishedAt ?? null }]).entries()) {
    raw.prepare(`INSERT INTO news_sources(id,news_item_id,source_name,source_title,url,normalized_url,source_type,is_primary,position,source_published_at,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?)`).run(source.id, id, "Organismo sintético", `Nota ${id}`,
      `https://example.invalid/${source.id}`, `https://example.invalid/${source.id}`, "official",
      source.primary === false ? 0 : 1, index, source.sourcePublishedAt ?? null, stamp);
  }
  for (let index = 0; index < (options.events ?? 1); index++) {
    raw.prepare(`INSERT INTO news_events(id,news_item_id,actor_kind,action,previous_status,next_status,details,created_at)
      VALUES(?,?,?,?,?,?,?,?)`).run(`event-${id}-${index}`, id, "system", "create_candidate", null, "candidate", "{}", stamp);
  }
}

test("límite de 48 horas: exactamente 48 h se conserva, 1 ms más se elimina", () => {
  const now = NOW.getTime();
  assert.equal(isNewsOlderThanRetention(new Date(now - NEWS_RETENTION_MS).toISOString(), NOW), false);
  assert.equal(isNewsOlderThanRetention(new Date(now - NEWS_RETENTION_MS - 1).toISOString(), NOW), true);
  assert.equal(isNewsOlderThanRetention(new Date(now - 1000).toISOString(), NOW), false);
  assert.equal(isNewsOlderThanRetention(null, NOW), false);
  assert.equal(isNewsOlderThanRetention("fecha inválida", NOW), false);
});

test("purga física respeta el límite, borra dependientes y encola deletes públicos solo para publicadas", async () => {
  const { raw, database } = fixture();
  try {
    addItem(raw, "expired-published", { publishedAt: "2026-12-18T12:00:00.000Z",
      sourcePublishedAt: new Date(Date.parse(CUTOFF) - 1).toISOString(),
      sources: [
        { id: "src-old-primary", sourcePublishedAt: new Date(Date.parse(CUTOFF) - 1).toISOString() },
        { id: "src-old-secondary", sourcePublishedAt: "2026-12-16T12:00:00.000Z", primary: false },
      ], events: 2 });
    addItem(raw, "fresh-boundary", { publishedAt: "2026-12-18T12:00:00.000Z", sourcePublishedAt: CUTOFF, events: 2 });
    addItem(raw, "fresh-newer", { publishedAt: "2026-12-19T11:00:00.000Z", sourcePublishedAt: null });
    addItem(raw, "expired-candidate", { status: "candidate", sourcePublishedAt: "2026-12-16T12:00:00.000Z", events: 1 });
    addItem(raw, "expired-approved-created", { status: "approved", createdAt: "2026-12-16T12:00:00.000Z", events: 1 });
    raw.exec("DELETE FROM turso_public_catalog_outbox");

    const result = await purgeExpiredNews(database, NOW);
    assert.equal(result.cutoff, CUTOFF);
    assert.equal(result.deletedItems, 3);
    assert.equal(result.deletedSources, 4);
    assert.equal(result.deletedEvents, 4);
    assert.equal(result.hasMore, false);
    assert.equal(result.batches, 1);
    assert.deepEqual(raw.prepare("SELECT id FROM news_items ORDER BY id").all().map((row) => row.id), ["fresh-boundary", "fresh-newer"]);
    assert.deepEqual(raw.prepare("SELECT id FROM news_sources WHERE news_item_id IN ('expired-published','expired-candidate','expired-approved-created')").all(), []);
    assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM news_events WHERE news_item_id IN ('expired-published','expired-candidate','expired-approved-created')").get()!.n, 0);
    assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM news_sources WHERE news_item_id='fresh-boundary'").get()!.n, 1);
    assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM news_events WHERE news_item_id='fresh-boundary'").get()!.n, 2);
    const events = raw.prepare("SELECT entity_type,entity_id,operation FROM turso_public_catalog_outbox ORDER BY id").all()
      .map((row) => `${row.entity_type}:${row.entity_id}:${row.operation}`);
    assert.deepEqual(events.sort(), ["news_item:expired-published:delete", "news_source:src-old-primary:delete", "news_source:src-old-secondary:delete"].sort());
    const again = await purgeExpiredNews(database, NOW);
    assert.equal(again.deletedItems, 0);
    assert.equal(again.deletedSources, 0);
    assert.equal(again.deletedEvents, 0);
    assert.equal(again.queries, 1);
  } finally { raw.close(); }
});

test("purga acotada informa hasMore y drena en llamadas sucesivas", async () => {
  const { raw, database } = fixture();
  try {
    for (let index = 0; index < 3; index++) addItem(raw, `old-${index}`, {
      publishedAt: "2026-12-15T12:00:00.000Z", sourcePublishedAt: "2026-12-15T12:00:00.000Z", events: 0,
    });
    addItem(raw, "fresh", { publishedAt: "2026-12-19T10:00:00.000Z", sourcePublishedAt: "2026-12-19T10:00:00.000Z", events: 0 });
    const first = await purgeExpiredNews(database, NOW, { maxItems: 2, batchSize: 1 });
    assert.equal(first.deletedItems, 2);
    assert.equal(first.batches, 2);
    assert.equal(first.hasMore, true);
    assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM news_items").get()!.n, 2);
    const second = await purgeExpiredNews(database, NOW, { maxItems: 2, batchSize: 1 });
    assert.equal(second.deletedItems, 1);
    assert.equal(second.hasMore, false);
    assert.deepEqual(raw.prepare("SELECT id FROM news_items").all().map((row) => row.id), ["fresh"]);
  } finally { raw.close(); }
});

test("la resincronización no reinserta una noticia eliminada de más de 48 h", async () => {
  const { raw, database } = fixture();
  try {
    addItem(raw, "old", { publishedAt: "2026-12-17T11:59:59.999Z", sourcePublishedAt: "2026-12-17T11:59:59.999Z", events: 0 });
    assert.equal((await purgeExpiredNews(database, NOW)).deletedItems, 1);
    const feed = NEWS_FEEDS[0];
    const oldArticle = { feed, title: "Nota vieja que no debe reaparecer", url: "https://www.educaciontuc.gov.ar/2026/12/17/reaparece/",
      publishedAt: "2026-12-17T11:59:59.999Z", updatedAt: "2026-12-17T11:59:59.999Z", fingerprint: "a".repeat(64) };
    const skipped = await importNewsCandidates(database, [oldArticle], NOW);
    assert.deepEqual({ created: skipped.created, updated: skipped.updated, unchanged: skipped.unchanged, skipped: skipped.skipped },
      { created: 0, updated: 0, unchanged: 0, skipped: 1 });
    assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM news_items").get()!.n, 0);
    assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM news_events").get()!.n, 0);

    const boundaryArticle = { ...oldArticle, url: "https://www.educaciontuc.gov.ar/2026/12/17/limite/",
      title: "Nota en el límite exacto de retención", publishedAt: CUTOFF, updatedAt: CUTOFF, fingerprint: "b".repeat(64) };
    const accepted = await importNewsCandidates(database, [boundaryArticle], NOW);
    assert.equal(accepted.created, 1);
    assert.equal(raw.prepare("SELECT COUNT(*) AS n FROM news_items").get()!.n, 1);
  } finally { raw.close(); }
});

test("el parser RSS descarta noticias de más de 48 horas y conserva el límite exacto", () => {
  const feed = NEWS_FEEDS[0];
  const item = (title: string, date: Date) => `<item><title>${title}</title><link>https://${feed.host}/2026/12/${title}</link><pubDate>${date.toUTCString()}</pubDate></item>`;
  const xml = `<rss><channel>${item("limite", new Date(CUTOFF))}${item("vieja", new Date(Date.parse(CUTOFF) - 1000))}</channel></rss>`;
  const articles = parseNewsFeed(xml, feed, NOW);
  assert.deepEqual(articles.map((article) => article.title), ["limite"]);
  assert.equal(articles[0].publishedAt, CUTOFF);
});
