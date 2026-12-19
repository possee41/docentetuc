import type { CommunityDatabase } from "./community.ts";

// Editorial News is retained for 48 hours. The same window is shared by the
// discovery input, the receiver and the Turso purge so an old article cannot
// be deleted and then silently re-inserted by the next feed synchronization.
export const NEWS_RETENTION_MS = 48 * 60 * 60_000;
export const NEWS_RETENTION_BATCH_SIZE = 50;
export const NEWS_RETENTION_MAX_ITEMS_PER_RUN = 200;

export type NewsRetentionResult = {
  cutoff: string;
  deletedItems: number;
  deletedSources: number;
  deletedEvents: number;
  batches: number;
  queries: number;
  hasMore: boolean;
};

export function newsRetentionCutoff(now: Date = new Date()): string {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new Error("NEWS_RETENTION_NOW_INVALID");
  return new Date(now.getTime() - NEWS_RETENTION_MS).toISOString();
}

// Invalid or missing dates are never evidence of age: retain those rows in the
// fail-safe path instead of deleting something that cannot be verified.
export function isNewsOlderThanRetention(value: string | null | undefined, now: Date = new Date()): boolean {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) return false;
  const time = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T00:00:00.000Z` : text);
  if (!Number.isFinite(time)) return false;
  return time < now.getTime() - NEWS_RETENTION_MS;
}

function changes(result: { meta?: { changes?: unknown; rows_written?: unknown } } | undefined): number {
  const value = result?.meta?.changes ?? result?.meta?.rows_written ?? 0;
  return Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0;
}

const REFERENCE_TIME_SQL = `COALESCE(
  (SELECT s.source_published_at FROM news_sources s
    WHERE s.news_item_id=n.id AND s.is_primary=1 LIMIT 1),
  n.published_at,
  n.created_at
)`;

/**
 * Physically deletes News items older than 48 hours from the private Turso
 * database. Bounded batches keep reads and writes predictable. Deleting a
 * published item fires the existing News outbox triggers, so the public
 * projection receives the matching tombstones through the existing worker.
 *
 * Deletion order respects the RESTRICT foreign keys:
 * news_events -> news_sources -> news_items. News events are audit rows tied
 * to the item and are removed with it; unrelated items are never touched.
 */
export async function purgeExpiredNews(
  database: CommunityDatabase,
  now: Date = new Date(),
  options: { batchSize?: number; maxItems?: number } = {},
): Promise<NewsRetentionResult> {
  const cutoff = newsRetentionCutoff(now);
  const maxItems = Math.max(1, Math.min(NEWS_RETENTION_MAX_ITEMS_PER_RUN, Math.trunc(options.maxItems ?? NEWS_RETENTION_MAX_ITEMS_PER_RUN)));
  const batchSize = Math.max(1, Math.min(NEWS_RETENTION_BATCH_SIZE, Math.trunc(options.batchSize ?? NEWS_RETENTION_BATCH_SIZE)));
  const rows = await database.prepare(
    `WITH candidates AS (
       SELECT n.id AS id,
         strftime('%Y-%m-%dT%H:%M:%fZ', ${REFERENCE_TIME_SQL}) AS reference_at
       FROM news_items n
     )
     SELECT id, reference_at FROM candidates
     WHERE reference_at IS NOT NULL AND reference_at < ?
     ORDER BY reference_at ASC, id ASC
     LIMIT ?`,
  ).bind(cutoff, maxItems + 1).all<{ id: string; reference_at: string }>();
  const results = rows.results || [];
  const hasMore = results.length > maxItems;
  const ids = results.slice(0, maxItems).map((row) => String(row.id)).filter(Boolean);
  let deletedItems = 0, deletedSources = 0, deletedEvents = 0, batches = 0, queries = 1;
  for (let offset = 0; offset < ids.length; offset += batchSize) {
    const chunk = ids.slice(offset, offset + batchSize);
    const placeholders = chunk.map(() => "?").join(",");
    const batch = [
      database.prepare(`DELETE FROM news_events WHERE news_item_id IN (${placeholders})`).bind(...chunk),
      database.prepare(`DELETE FROM news_sources WHERE news_item_id IN (${placeholders})`).bind(...chunk),
      database.prepare(`DELETE FROM news_items WHERE id IN (${placeholders})`).bind(...chunk),
    ];
    const applied = await database.batch(batch);
    deletedEvents += changes(applied[0]);
    deletedSources += changes(applied[1]);
    deletedItems += changes(applied[2]);
    batches++;
    queries += batch.length;
  }
  return { cutoff, deletedItems, deletedSources, deletedEvents, batches, queries, hasMore };
}
