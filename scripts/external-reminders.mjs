// Runs in Node against isolated D1. A failed insert never marks its reminder sent.
const sources = [
  {
    table: "training_reminders", flag: "notified", touch: true, type: "CAPACITACION_ABRE",
    select: "SELECT id,user_id,publication_id,opens_at,advance_minutes,remind_at FROM training_reminders WHERE notified=0 AND datetime(remind_at)<=datetime(?) ORDER BY remind_at,id LIMIT ?",
    key: (row) => `training-reminder:${row.id}:${row.opens_at}:${row.advance_minutes ?? 0}`,
    where: "id=? AND remind_at=? AND notified=0",
    args: (row) => [row.id, row.remind_at],
    confirmedTraining: true,
  },
  {
    table: "designation_tracking", flag: "reminder_notified", touch: true, type: "DESIGNACION_RECORDATORIO",
    select: "SELECT id,user_id,publication_id,reminder_at FROM designation_tracking WHERE reminder_notified=0 AND reminder_at IS NOT NULL AND datetime(reminder_at)<=datetime(?) ORDER BY reminder_at,id LIMIT ?",
    key: (row) => `designation-reminder:${row.id}:${row.reminder_at}`,
    where: "id=? AND reminder_at=? AND reminder_notified=0",
    args: (row) => [row.id, row.reminder_at],
  },
  {
    table: "saved_publications", flag: "agenda_reminder_notified", touch: false, type: "AGENDA_RECORDATORIO",
    select: "SELECT user_id,publication_id,agenda_reminder_at FROM saved_publications WHERE in_agenda=1 AND agenda_reminder_notified=0 AND agenda_reminder_at IS NOT NULL AND datetime(agenda_reminder_at)<=datetime(?) ORDER BY agenda_reminder_at,user_id,publication_id LIMIT ?",
    key: (row) => `agenda-reminder:${row.user_id}:${row.publication_id}:${row.agenda_reminder_at}`,
    where: "user_id=? AND publication_id=? AND agenda_reminder_at=? AND in_agenda=1 AND agenda_reminder_notified=0",
    args: (row) => [row.user_id, row.publication_id, row.agenda_reminder_at],
  },
];

function nextOccurrence(value, recurrence) {
  const date = new Date(value);
  if (recurrence === "daily") date.setTime(date.getTime() + 86_400_000);
  else if (recurrence === "weekly") date.setTime(date.getTime() + 7 * 86_400_000);
  else if (recurrence === "monthly") {
    const day = date.getUTCDate();
    date.setUTCDate(1); date.setUTCMonth(date.getUTCMonth() + 1);
    const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    date.setUTCDate(Math.min(day, last));
  }
  return date.toISOString();
}

function changedRows(result) {
  // rows_written includes index writes; changes counts logical records.
  const changes = result.meta?.changes;
  if (!Number.isSafeInteger(changes) || changes < 0) throw new Error("EXTERNAL_REMINDER_WRITE_UNCONFIRMED");
  return changes;
}

export async function materializeExternalReminderBatch(db, { limit = 10, now = new Date(), catalogDb = db } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 10 || !(now instanceof Date) || !Number.isFinite(now.getTime()))
    throw new Error("EXTERNAL_REMINDERS_INVALID");
  let remaining = limit, inserted = 0, processed = 0;
  const writes = [];
  for (const source of sources) {
    if (!remaining) break;
    const due = await db.prepare(source.select).bind(now.toISOString(), source.confirmedTraining ? Math.min(100, remaining * 10) : remaining).all();
    let rows = due.results || [];
    if (source.confirmedTraining && rows.length) {
      const ids = [...new Set(rows.map(row => row.publication_id))];
      const publications = await catalogDb.prepare(`SELECT id,normalized_status,metadata FROM publications WHERE id IN (${ids.map(() => "?").join(",")})`)
        .bind(...ids).all();
      const current = new Map((publications.results || []).map(row => [row.id, row]));
      rows = rows.filter(row => {
        const publication = current.get(row.publication_id);
        if (!publication || ["CLOSED", "EXPIRED", "REMOVED_FROM_SOURCE"].includes(publication.normalized_status)) return false;
        let metadata;
        try { metadata = JSON.parse(publication.metadata || "{}"); } catch { return false; }
        const dateValue = value => value == null ? null : Date.parse(value);
        const ends = dateValue(metadata.courseEndsAt), closes = dateValue(metadata.registrationClosesAt), at = now.getTime();
        return metadata.dateStatus === "confirmed" && metadata.registrationHasTime === true
          && metadata.registrationOpensAt === row.opens_at
          && Number(metadata.availablePreCapacity ?? 1) > 0
          && (ends == null || Number.isFinite(ends) && ends >= at)
          && (closes == null || Number.isFinite(closes) && closes >= at);
      }).slice(0, remaining);
    }
    for (const row of rows) {
      const key = source.key(row);
      const args = source.args(row, now.toISOString());
      const notice = db.prepare(`INSERT OR IGNORE INTO notifications (user_id,publication_id,type,dedupe_key,scheduled_at)
        SELECT user_id,publication_id,?,?,? FROM ${source.table} WHERE ${source.where}`)
        .bind(source.type, key, now.toISOString(), ...args);
      // A retry can find an already inserted notice. Mark only that exact due version.
      const done = db.prepare(`UPDATE ${source.table} SET ${source.flag}=1${source.touch ? ",updated_at=CURRENT_TIMESTAMP" : ""} WHERE ${source.where}
        AND EXISTS (SELECT 1 FROM notifications WHERE user_id=? AND dedupe_key=?)`)
        .bind(...args, row.user_id, key);
      writes.push(notice, done);
    }
    remaining -= rows.length;
  }
  if (remaining) {
    const due = await db.prepare("SELECT id,user_id,title,starts_at,reminder_at,recurrence,reminder_minutes FROM manual_events WHERE reminder_notified=0 AND reminder_at IS NOT NULL AND datetime(reminder_at)<=datetime(?) ORDER BY reminder_at,id LIMIT ?")
      .bind(now.toISOString(), remaining).all();
    for (const row of due.results || []) {
      // The same private row backs the internal notice and the future push.
      // A still-pending pre-migration row may be promoted; completed events are never selected.
      const queued = db.prepare(`INSERT INTO manual_event_push_queue (user_id,event_id,title,occurrence_at,internal_notice)
        SELECT user_id,id,title,starts_at,1 FROM manual_events WHERE id=? AND starts_at=? AND reminder_at=? AND reminder_notified=0
        ON CONFLICT(event_id,occurrence_at) DO UPDATE SET internal_notice=1
        WHERE manual_event_push_queue.user_id=excluded.user_id AND manual_event_push_queue.internal_notice=0`)
        .bind(row.id, row.starts_at, row.reminder_at);
      let completed;
      if (["daily", "weekly", "monthly"].includes(row.recurrence) && row.reminder_minutes != null) {
        const starts = nextOccurrence(row.starts_at, row.recurrence);
        const remind = new Date(new Date(starts).getTime() - Number(row.reminder_minutes) * 60_000).toISOString();
        completed = db.prepare(`UPDATE manual_events SET starts_at=?,reminder_at=?,reminder_notified=0,updated_at=CURRENT_TIMESTAMP
          WHERE id=? AND starts_at=? AND reminder_at=? AND reminder_notified=0
          AND EXISTS (SELECT 1 FROM manual_event_push_queue WHERE event_id=? AND occurrence_at=? AND user_id=manual_events.user_id AND internal_notice=1)`)
          .bind(starts, remind, row.id, row.starts_at, row.reminder_at, row.id, row.starts_at);
      } else {
        completed = db.prepare(`UPDATE manual_events SET reminder_notified=1,updated_at=CURRENT_TIMESTAMP
          WHERE id=? AND starts_at=? AND reminder_at=? AND reminder_notified=0
          AND EXISTS (SELECT 1 FROM manual_event_push_queue WHERE event_id=? AND occurrence_at=? AND user_id=manual_events.user_id AND internal_notice=1)`)
          .bind(row.id, row.starts_at, row.reminder_at, row.id, row.starts_at);
      }
      writes.push(queued, completed);
    }
    remaining -= (due.results || []).length;
  }
  if (writes.length) {
    // At most 20 statements. Native D1 batches atomically in one RPC; Node
    // adapters without batch retain the existing guarded, replay-safe order.
    let results;
    if (typeof db.batch === "function") results = await db.batch(writes);
    else {
      results = [];
      for (const statement of writes) results.push(await statement.run());
    }
    if (!Array.isArray(results) || results.length !== writes.length) throw new Error("EXTERNAL_REMINDER_WRITE_UNCONFIRMED");
    for (let index = 0; index < results.length; index += 2) {
      inserted += changedRows(results[index]);
      processed += changedRows(results[index + 1]);
    }
  }
  return { considered: limit - remaining, inserted, processed };
}
