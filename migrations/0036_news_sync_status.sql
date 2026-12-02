-- One compact operational row for the public News freshness indicator.
CREATE TABLE IF NOT EXISTS news_sync_status (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  last_attempt_at TEXT NOT NULL,
  last_successful_at TEXT,
  status TEXT NOT NULL CHECK(status IN ('success','partial','failed')),
  sources_json TEXT NOT NULL CHECK(length(sources_json) <= 12000),
  pending_candidates INTEGER NOT NULL DEFAULT 0 CHECK(pending_candidates >= 0),
  daily_candidate_day TEXT NOT NULL DEFAULT '1970-01-01',
  daily_candidate_attempts INTEGER NOT NULL DEFAULT 0 CHECK(daily_candidate_attempts BETWEEN 0 AND 10),
  updated_at TEXT NOT NULL
);
