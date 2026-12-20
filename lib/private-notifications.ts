// Both arms are scoped to the authenticated owner. Public publication fields
// are hydrated separately so this query never joins across privacy boundaries.
export const PRIVATE_NOTIFICATIONS_QUERY = `
  SELECT n.id AS id,n.user_id,n.publication_id,n.type,n.created_at,n.read,n.dedupe_key,n.scheduled_at,n.attempted_at,n.accepted_at,n.failure_reason,
    NULL AS title,NULL AS kind,NULL AS manual_event_id,NULL AS occurrence_at
  FROM notifications n WHERE n.user_id=?
  UNION ALL
  SELECT -q.id,q.user_id,'manual:' || q.event_id,'AGENDA_RECORDATORIO',q.created_at,q.internal_read,
    'manual-reminder:' || q.event_id || ':' || q.occurrence_at,q.created_at,NULL,NULL,NULL,
    q.title,'manual_event',q.event_id,q.occurrence_at
  FROM manual_event_push_queue q JOIN manual_events e ON e.id=q.event_id AND e.user_id=q.user_id
  WHERE q.user_id=? AND q.internal_notice=1
  ORDER BY created_at DESC,id DESC LIMIT 100`;

type Database = { prepare(sql: string): { bind(...values: (string | number)[]): {
  all(): Promise<{ results: unknown[] }>; run(): Promise<unknown>;
} }; batch(statements: unknown[]): Promise<Array<{ meta?: { changes?: number } }>> };

type Catalog = { prepare(sql: string): { bind(...values: string[]): { all<T>(): Promise<{ results: T[] }> } } };

function confirmedOpening(row: { normalized_status?: unknown; metadata?: unknown }, reminder: { opens_at: string }, now: Date) {
  if (["CLOSED", "EXPIRED", "REMOVED_FROM_SOURCE"].includes(String(row.normalized_status))) return false;
  let metadata: Record<string, unknown>;
  try { metadata = JSON.parse(String(row.metadata || "{}")) as Record<string, unknown>; } catch { return false; }
  const date = (value: unknown) => value == null ? null : Date.parse(String(value));
  const courseEnds = date(metadata.courseEndsAt), registrationCloses = date(metadata.registrationClosesAt);
  return metadata.dateStatus === "confirmed" && metadata.registrationHasTime === true
    && metadata.registrationOpensAt === reminder.opens_at
    && Number(metadata.availablePreCapacity ?? 1) > 0
    && (courseEnds == null || Number.isFinite(courseEnds) && courseEnds >= now.getTime())
    && (registrationCloses == null || Number.isFinite(registrationCloses) && registrationCloses >= now.getTime());
}

/** Queue this owner's confirmed openings using private reminders and a separate public catalogue. */
export async function queueConfirmedTrainingReminders(db: Database, publicDb: Catalog, userId: string, now = new Date()) {
  const due = await db.prepare(`SELECT id,publication_id,opens_at,advance_minutes,remind_at FROM training_reminders
    WHERE user_id=? AND notified=0 AND datetime(remind_at)<=datetime(?) ORDER BY remind_at,id LIMIT 100`)
    .bind(userId, now.toISOString()).all() as { results: Array<{ id: string; publication_id: string; opens_at: string; advance_minutes: number | null; remind_at: string }> };
  const ids = [...new Set(due.results.map(row => row.publication_id))];
  const publications = new Map<string, { normalized_status: unknown; metadata: unknown }>();
  for (let offset = 0; offset < ids.length; offset += 400) {
    const batch = ids.slice(offset, offset + 400);
    const rows = await publicDb.prepare(`SELECT id,normalized_status,metadata FROM publications WHERE kind='capacitacion' AND id IN (${batch.map(() => "?").join(",")})`)
      .bind(...batch).all<{ id: string; normalized_status: unknown; metadata: unknown }>();
    for (const row of rows.results) publications.set(row.id, row);
  }
  const eligible = due.results.filter(row => {
    const publication = publications.get(row.publication_id);
    return Boolean(publication && confirmedOpening(publication, row, now));
  });
  if (!eligible.length) return { considered: 0, queued: 0 };
  const statements = eligible.flatMap(row => {
    const key = `training-reminder:${row.id}:${row.opens_at}:${row.advance_minutes ?? 0}`;
    return [
      db.prepare(`INSERT OR IGNORE INTO notifications(user_id,publication_id,type,dedupe_key,scheduled_at)
        SELECT user_id,publication_id,'CAPACITACION_ABRE',?,? FROM training_reminders
        WHERE id=? AND user_id=? AND notified=0 AND remind_at=? AND opens_at=?`)
        .bind(key, now.toISOString(), row.id, userId, row.remind_at, row.opens_at),
      db.prepare(`UPDATE training_reminders SET notified=1,updated_at=CURRENT_TIMESTAMP
        WHERE id=? AND user_id=? AND notified=0 AND remind_at=? AND opens_at=?
        AND EXISTS(SELECT 1 FROM notifications WHERE user_id=? AND dedupe_key=?)`)
        .bind(row.id, userId, row.remind_at, row.opens_at, userId, key),
    ];
  });
  const results = await db.batch(statements);
  return { considered: eligible.length, queued: results.filter((_, index) => index % 2 === 0).reduce((sum, result) => sum + Number(result.meta?.changes || 0), 0) };
}

export async function privateNotifications(db: Database, userId: string, publicDb: Catalog = db as unknown as Catalog) {
  const result = await db.prepare(PRIVATE_NOTIFICATIONS_QUERY).bind(userId, userId).all();
  const rows = result.results as Array<Record<string, unknown>>;
  const ids = [...new Set(rows.map(row => row.publication_id).filter((id): id is string =>
    typeof id === "string" && !id.startsWith("manual:")))];
  const catalog = new Map<string, { title?: string; kind?: string }>();
  for (let offset = 0; offset < ids.length; offset += 400) {
    const batch = ids.slice(offset, offset + 400);
    const publications = await publicDb.prepare(`SELECT id,title,kind FROM publications WHERE id IN (${batch.map(() => "?").join(",")})`)
      .bind(...batch).all<{ id: string; title: string; kind: string }>();
    for (const publication of publications.results) catalog.set(publication.id, { title: publication.title, kind: publication.kind });
  }
  return { ...result, results: rows.map(row => ({ ...row, ...(catalog.get(String(row.publication_id)) || {}) })) };
}

export async function readPrivateNotification(db: Database, userId: string, id: number) {
  if (!Number.isSafeInteger(id) || id === 0) throw new Error("INVALID_NOTIFICATION_ID");
  if (id > 0) return db.prepare("UPDATE notifications SET read=1 WHERE id=? AND user_id=? AND read=0").bind(id, userId).run();
  return db.prepare(`UPDATE manual_event_push_queue SET internal_read=1 WHERE id=? AND user_id=? AND internal_notice=1 AND internal_read=0
    AND EXISTS (SELECT 1 FROM manual_events e WHERE e.id=manual_event_push_queue.event_id AND e.user_id=manual_event_push_queue.user_id)`)
    .bind(-id, userId).run();
}
