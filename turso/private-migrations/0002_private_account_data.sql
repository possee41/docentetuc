-- User-owned data for the private Turso database.
-- Catalog content is deliberately excluded. publication_id is a stable logical
-- reference resolved against the public catalog by the application.

CREATE TABLE IF NOT EXISTS profiles (
  user_id TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT 'Docente', email TEXT,
  level TEXT NOT NULL DEFAULT '', area TEXT NOT NULL DEFAULT '', subjects TEXT NOT NULL DEFAULT '',
  junta TEXT NOT NULL DEFAULT '', roles TEXT NOT NULL DEFAULT '', department TEXT NOT NULL DEFAULT '', locality TEXT NOT NULL DEFAULT '',
  shifts TEXT NOT NULL DEFAULT '', wants_interim INTEGER NOT NULL DEFAULT 1, wants_substitute INTEGER NOT NULL DEFAULT 1,
  training_interests TEXT NOT NULL DEFAULT '', characters TEXT NOT NULL DEFAULT '', circuits TEXT NOT NULL DEFAULT '',
  personal_match_threshold INTEGER NOT NULL DEFAULT 85, notify_new_trainings INTEGER NOT NULL DEFAULT 0,
  training_notify_scope TEXT NOT NULL DEFAULT 'relevant', training_match_threshold INTEGER NOT NULL DEFAULT 80,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS public_profiles (
  user_id TEXT PRIMARY KEY, display_name TEXT NOT NULL, avatar_id TEXT NOT NULL DEFAULT 'avatar_01',
  bio TEXT NOT NULL DEFAULT '', updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS account_installations (
  device_id TEXT PRIMARY KEY NOT NULL, source_user_id TEXT NOT NULL UNIQUE,
  account_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  linked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_account_installations_account ON account_installations(account_id);

CREATE TABLE IF NOT EXISTS installation_credentials (
  device_id TEXT PRIMARY KEY NOT NULL, secret_hash TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS saved_publications (
  user_id TEXT NOT NULL, publication_id TEXT NOT NULL,
  in_agenda INTEGER NOT NULL DEFAULT 0, followed INTEGER NOT NULL DEFAULT 0,
  agenda_at TEXT, agenda_notes TEXT NOT NULL DEFAULT '', agenda_reminder_at TEXT,
  agenda_reminder_notified INTEGER NOT NULL DEFAULT 0,
  saved_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY(user_id, publication_id)
);
CREATE INDEX IF NOT EXISTS idx_saved_user ON saved_publications(user_id);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL, publication_id TEXT NOT NULL,
  type TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, read INTEGER NOT NULL DEFAULT 0,
  dedupe_key TEXT NOT NULL DEFAULT '', scheduled_at TEXT, attempted_at TEXT, accepted_at TEXT, failure_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications(user_id, read);
CREATE UNIQUE INDEX IF NOT EXISTS idx_notifications_dedupe ON notifications(user_id, dedupe_key) WHERE dedupe_key<>'';
CREATE INDEX IF NOT EXISTS idx_notifications_scheduled ON notifications(scheduled_at, read);

CREATE TABLE IF NOT EXISTS training_reminders (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, training_id TEXT NOT NULL, publication_id TEXT NOT NULL,
  opens_at TEXT NOT NULL, precision TEXT NOT NULL, advance_minutes INTEGER, remind_at TEXT NOT NULL,
  notified INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_training_reminders_user ON training_reminders(user_id);
CREATE INDEX IF NOT EXISTS idx_training_reminders_due ON training_reminders(remind_at, notified);

CREATE TABLE IF NOT EXISTS designation_tracking (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, publication_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'GUARDADO', role TEXT NOT NULL DEFAULT '', subject TEXT NOT NULL DEFAULT '', school TEXT NOT NULL DEFAULT '',
  address TEXT NOT NULL DEFAULT '', locality TEXT NOT NULL DEFAULT '', applied_at TEXT, appointment_at TEXT,
  shift TEXT NOT NULL DEFAULT '', board TEXT NOT NULL DEFAULT '', documentation TEXT NOT NULL DEFAULT '',
  order_number TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', official_url TEXT NOT NULL DEFAULT '',
  reminder_at TEXT, reminder_notified INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_designation_tracking_user ON designation_tracking(user_id, appointment_at);
CREATE INDEX IF NOT EXISTS idx_designation_tracking_reminder ON designation_tracking(reminder_at, reminder_notified);

CREATE TABLE IF NOT EXISTS manual_events (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL, title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'Personal', starts_at TEXT NOT NULL, reminder_at TEXT,
  reminder_notified INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, all_day INTEGER NOT NULL DEFAULT 0,
  recurrence TEXT NOT NULL DEFAULT 'none', reminder_minutes INTEGER
);
CREATE INDEX IF NOT EXISTS idx_manual_events_user_date ON manual_events(user_id, starts_at);
CREATE INDEX IF NOT EXISTS idx_manual_events_reminder ON manual_events(reminder_at, reminder_notified);

CREATE TABLE IF NOT EXISTS manual_event_push_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT, user_id TEXT NOT NULL,
  event_id TEXT NOT NULL REFERENCES manual_events(id) ON DELETE CASCADE,
  title TEXT NOT NULL, occurrence_at TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  internal_notice INTEGER NOT NULL DEFAULT 0, internal_read INTEGER NOT NULL DEFAULT 0,
  UNIQUE(event_id, occurrence_at)
);
CREATE INDEX IF NOT EXISTS idx_manual_event_push_due ON manual_event_push_queue(created_at, user_id);

CREATE TABLE IF NOT EXISTS community_rules_acceptances (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  rules_version TEXT NOT NULL, accepted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS community_moderators (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  added_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  role TEXT NOT NULL DEFAULT 'moderator' CHECK(role IN ('moderator','admin'))
);
CREATE TABLE IF NOT EXISTS community_posts (
  id TEXT PRIMARY KEY NOT NULL,
  author_user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK(length(trim(body)) BETWEEN 1 AND 2000),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, edited_at TEXT,
  moderation_status TEXT NOT NULL DEFAULT 'visible' CHECK(moderation_status IN ('visible','hidden','removed')),
  moderated_at TEXT, moderation_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_community_posts_visible_created ON community_posts(moderation_status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_community_posts_author ON community_posts(author_user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS community_comments (
  id TEXT PRIMARY KEY NOT NULL,
  post_id TEXT NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
  author_user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  body TEXT NOT NULL CHECK(length(trim(body)) BETWEEN 1 AND 1000),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, edited_at TEXT,
  moderation_status TEXT NOT NULL DEFAULT 'visible' CHECK(moderation_status IN ('visible','hidden','removed')),
  moderated_at TEXT, moderation_reason TEXT
);
CREATE INDEX IF NOT EXISTS idx_community_comments_post_created ON community_comments(post_id, moderation_status, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_community_comments_author ON community_comments(author_user_id, created_at DESC);
CREATE TABLE IF NOT EXISTS community_reports (
  id TEXT PRIMARY KEY NOT NULL,
  reporter_user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  target_type TEXT NOT NULL CHECK(target_type IN ('post','comment')),
  post_id TEXT REFERENCES community_posts(id) ON DELETE CASCADE,
  comment_id TEXT REFERENCES community_comments(id) ON DELETE CASCADE,
  reason TEXT NOT NULL CHECK(reason IN ('off_topic','harassment','discrimination','personal_data','spam','illegal','other')),
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','reviewed','dismissed','actioned')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK((target_type='post' AND post_id IS NOT NULL AND comment_id IS NULL) OR
        (target_type='comment' AND comment_id IS NOT NULL AND post_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_community_reports_once_per_post ON community_reports(reporter_user_id, post_id) WHERE post_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_community_reports_once_per_comment ON community_reports(reporter_user_id, comment_id) WHERE comment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_community_reports_queue ON community_reports(status, created_at ASC);
CREATE TABLE IF NOT EXISTS community_blocks (
  id TEXT PRIMARY KEY NOT NULL,
  blocker_user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  blocked_user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK(blocker_user_id<>blocked_user_id), UNIQUE(blocker_user_id, blocked_user_id)
);
CREATE INDEX IF NOT EXISTS idx_community_blocks_blocked ON community_blocks(blocked_user_id, blocker_user_id);
CREATE TABLE IF NOT EXISTS community_moderation_events (
  id TEXT PRIMARY KEY NOT NULL, actor_user_id TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  target_type TEXT NOT NULL CHECK(target_type IN ('post','comment')),
  post_id TEXT REFERENCES community_posts(id) ON DELETE CASCADE,
  comment_id TEXT REFERENCES community_comments(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK(action IN ('hide','restore','remove')),
  reason TEXT NOT NULL CHECK(reason IN ('off_topic','harassment','discrimination','personal_data','spam','illegal','other')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK((target_type='post' AND post_id IS NOT NULL AND comment_id IS NULL) OR
        (target_type='comment' AND comment_id IS NOT NULL AND post_id IS NULL) OR (post_id IS NULL AND comment_id IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_community_moderation_target ON community_moderation_events(target_type, post_id, comment_id, created_at DESC);
CREATE TABLE IF NOT EXISTS community_rate_limits (
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  action TEXT NOT NULL CHECK(action IN ('post','comment','report')),
  window_key INTEGER NOT NULL, request_count INTEGER NOT NULL CHECK(request_count>0),
  PRIMARY KEY(user_id, action, window_key)
);
CREATE TABLE IF NOT EXISTS community_saved_posts (
  user_id TEXT NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  post_id TEXT NOT NULL REFERENCES community_posts(id) ON DELETE CASCADE,
  saved_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, PRIMARY KEY(user_id, post_id)
);
CREATE INDEX IF NOT EXISTS idx_community_saved_posts_user_saved ON community_saved_posts(user_id, saved_at DESC, post_id DESC);
CREATE INDEX IF NOT EXISTS idx_community_saved_posts_post ON community_saved_posts(post_id);
CREATE TABLE IF NOT EXISTS community_report_reviews (
  id TEXT PRIMARY KEY NOT NULL, report_id TEXT REFERENCES community_reports(id) ON DELETE SET NULL,
  actor_user_id TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  action TEXT NOT NULL CHECK(action IN ('resolve','dismiss')), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_community_report_reviews_recent ON community_report_reviews(created_at DESC);
CREATE TABLE IF NOT EXISTS community_pre_moderation (
  target_type TEXT NOT NULL CHECK(target_type IN ('post','comment')),
  post_id TEXT REFERENCES community_posts(id) ON DELETE CASCADE,
  comment_id TEXT REFERENCES community_comments(id) ON DELETE CASCADE,
  decision TEXT NOT NULL CHECK(decision IN ('approved','pending_review','rejected')),
  categories TEXT NOT NULL DEFAULT '[]', confidence REAL NOT NULL DEFAULT 0 CHECK(confidence BETWEEN 0 AND 1),
  reason TEXT NOT NULL DEFAULT '', decision_source TEXT NOT NULL CHECK(decision_source IN ('automatic','manual')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, reviewed_by TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  reviewed_at TEXT, PRIMARY KEY(target_type, post_id, comment_id),
  CHECK((target_type='post' AND post_id IS NOT NULL AND comment_id IS NULL) OR
        (target_type='comment' AND comment_id IS NOT NULL AND post_id IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_pre_moderation_post ON community_pre_moderation(post_id) WHERE post_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_pre_moderation_comment ON community_pre_moderation(comment_id) WHERE comment_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_pre_moderation_queue ON community_pre_moderation(decision, created_at);
CREATE TABLE IF NOT EXISTS community_pre_moderation_events (
  id TEXT PRIMARY KEY NOT NULL, target_type TEXT NOT NULL CHECK(target_type IN ('post','comment')),
  post_id TEXT REFERENCES community_posts(id) ON DELETE CASCADE,
  comment_id TEXT REFERENCES community_comments(id) ON DELETE CASCADE,
  actor_user_id TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  action TEXT NOT NULL CHECK(action IN ('approved','pending_review','rejected','manual_approved','manual_rejected')),
  reason TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CHECK((target_type='post' AND post_id IS NOT NULL AND comment_id IS NULL) OR
        (target_type='comment' AND comment_id IS NOT NULL AND post_id IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_pre_moderation_events_recent ON community_pre_moderation_events(created_at DESC);
CREATE TABLE IF NOT EXISTS community_user_restrictions (
  user_id TEXT PRIMARY KEY NOT NULL REFERENCES "user"(id) ON DELETE CASCADE,
  reason TEXT NOT NULL, actor_user_id TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS community_user_restriction_events (
  id TEXT PRIMARY KEY NOT NULL, user_id TEXT REFERENCES "user"(id) ON DELETE CASCADE,
  actor_user_id TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  action TEXT NOT NULL CHECK(action IN ('block','unblock')), reason TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_user_restriction_events_recent ON community_user_restriction_events(created_at DESC);

CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY, user_id TEXT NOT NULL, device_id TEXT NOT NULL,
  p256dh TEXT NOT NULL, auth TEXT NOT NULL, expiration_time INTEGER,
  user_agent TEXT NOT NULL DEFAULT '', active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  last_seen_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions(user_id, active);
CREATE TABLE IF NOT EXISTS push_preferences (
  user_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1, vacancies INTEGER NOT NULL DEFAULT 1,
  trainings INTEGER NOT NULL DEFAULT 1, commissions INTEGER NOT NULL DEFAULT 1, reminders INTEGER NOT NULL DEFAULT 1,
  date_changes INTEGER NOT NULL DEFAULT 1, closing_soon INTEGER NOT NULL DEFAULT 1, boards INTEGER NOT NULL DEFAULT 0,
  designation_exact INTEGER NOT NULL DEFAULT 1, designation_partial INTEGER NOT NULL DEFAULT 1, designation_roles INTEGER NOT NULL DEFAULT 1,
  quiet_start TEXT NOT NULL DEFAULT '22:00', quiet_end TEXT NOT NULL DEFAULT '07:00',
  timezone TEXT NOT NULL DEFAULT 'America/Argentina/Buenos_Aires', updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS push_deliveries (
  id INTEGER PRIMARY KEY AUTOINCREMENT, endpoint TEXT NOT NULL, notification_id INTEGER NOT NULL,
  event_key TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT, sent_at TEXT, next_attempt_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  scheduled_at TEXT, attempted_at TEXT, accepted_at TEXT, failure_reason TEXT,
  UNIQUE(endpoint, event_key)
);
CREATE INDEX IF NOT EXISTS idx_push_deliveries_retry ON push_deliveries(status, next_attempt_at);
CREATE TABLE IF NOT EXISTS push_rate_limits (
  user_bucket TEXT PRIMARY KEY, request_count INTEGER NOT NULL DEFAULT 0, expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ai_rate_limits (
  user_bucket TEXT PRIMARY KEY, request_count INTEGER NOT NULL DEFAULT 0, expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS admin_notices (
  id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
  priority TEXT NOT NULL CHECK(priority IN ('normal','importante','urgente')),
  starts_at TEXT, ends_at TEXT, url TEXT, active INTEGER NOT NULL DEFAULT 0 CHECK(active IN (0,1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_by TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  updated_by TEXT REFERENCES "user"(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_notices_active_window ON admin_notices(active, starts_at, ends_at);
CREATE TABLE IF NOT EXISTS admin_notice_events (
  id TEXT PRIMARY KEY NOT NULL, notice_id TEXT NOT NULL REFERENCES admin_notices(id),
  actor_user_id TEXT REFERENCES "user"(id) ON DELETE SET NULL,
  action TEXT NOT NULL CHECK(action IN ('create','edit')), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE INDEX IF NOT EXISTS idx_admin_notice_events_notice ON admin_notice_events(notice_id, created_at);
