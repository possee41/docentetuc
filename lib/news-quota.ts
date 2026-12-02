import type { CommunityDatabase } from "./community";

export const NEWS_DAILY_CANDIDATE_LIMIT = 10;

/** Reserve the request's maximum possible new candidates atomically before import. */
export async function reserveNewsCandidateQuota(database: CommunityDatabase, count: number, now = new Date()) {
  if (!Number.isSafeInteger(count) || count < 1 || count > 5) throw new Error("NEWS_QUOTA_RESERVATION_INVALID");
  const stamp = now.toISOString();
  const day = stamp.slice(0, 10);
  return database.prepare(`INSERT INTO news_sync_status
    (id,last_attempt_at,last_successful_at,status,sources_json,pending_candidates,updated_at,daily_candidate_day,daily_candidate_attempts)
    VALUES(1,?,NULL,'partial','[]',0,?,?,?)
    ON CONFLICT(id) DO UPDATE SET
      last_attempt_at=excluded.last_attempt_at,status='partial',updated_at=excluded.updated_at,
      daily_candidate_attempts=CASE WHEN news_sync_status.daily_candidate_day=excluded.daily_candidate_day
        THEN news_sync_status.daily_candidate_attempts+excluded.daily_candidate_attempts ELSE excluded.daily_candidate_attempts END,
      daily_candidate_day=excluded.daily_candidate_day
    WHERE (CASE WHEN news_sync_status.daily_candidate_day=excluded.daily_candidate_day
      THEN news_sync_status.daily_candidate_attempts ELSE 0 END)+excluded.daily_candidate_attempts<=${NEWS_DAILY_CANDIDATE_LIMIT}
    RETURNING daily_candidate_attempts`)
    .bind(stamp, stamp, day, count).first<{ daily_candidate_attempts: number }>();
}
