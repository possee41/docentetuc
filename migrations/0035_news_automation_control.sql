-- Per-module automatic publication switch. Disabled by default: a deploy alone
-- never publishes anything until an administrator enables it.
CREATE TABLE IF NOT EXISTS news_automation_control (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  auto_publish_enabled INTEGER NOT NULL DEFAULT 0 CHECK(auto_publish_enabled IN (0, 1)),
  policy_version TEXT NOT NULL DEFAULT 'news-auto-v1',
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_by_user_id TEXT REFERENCES "user"(id) ON DELETE SET NULL
);

INSERT OR IGNORE INTO news_automation_control(id, auto_publish_enabled, policy_version)
VALUES(1, 0, 'news-auto-v1');
