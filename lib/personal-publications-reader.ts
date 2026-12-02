import { PERSONAL_PUBLICATIONS_QUERY } from "./personal-publications.ts";
import type { PublicAppSettings } from "./public-app.ts";
import type { Publication } from "./types.ts";

type Result<T> = { results: T[] };
type Database = { prepare(sql: string): { bind(...values: unknown[]): { all<T>(): Promise<Result<T>> } } };

/** Hydrate private publication references from the selected public catalogue. */
export async function readPersonalPublications(
  privateDb: Database,
  publicDb: Database,
  settings: PublicAppSettings,
  userId: string,
) {
  if (settings.PUBLIC_APP_BACKEND !== "turso") {
    return privateDb.prepare(PERSONAL_PUBLICATIONS_QUERY)
      .bind(userId, userId, userId, userId).all<Publication>();
  }

  const references = await privateDb.prepare(`SELECT publication_id FROM saved_publications WHERE user_id=?
    UNION SELECT publication_id FROM training_reminders WHERE user_id=?
    UNION SELECT publication_id FROM designation_tracking WHERE user_id=?
    UNION SELECT publication_id FROM notifications WHERE user_id=?`)
    .bind(userId, userId, userId, userId).all<{ publication_id: string }>();
  const ids = [...new Set(references.results.map(({ publication_id }) => publication_id).filter(Boolean))];
  const publications: Publication[] = [];
  // Stay below SQLite's bind parameter limit and avoid unbounded request payloads.
  for (let offset = 0; offset < ids.length; offset += 400) {
    const batch = ids.slice(offset, offset + 400);
    const rows = await publicDb.prepare(`SELECT * FROM publications WHERE id IN (${batch.map(() => "?").join(",")})`)
      .bind(...batch).all<Publication>();
    publications.push(...rows.results);
  }
  return { results: publications };
}
