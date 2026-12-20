import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createClient } from "@libsql/client";
import { materializeScheduledNotifications } from "./push.ts";
import { createPrivateD1Adapter } from "./private-d1-adapter.ts";
import { privateNotifications, queueConfirmedTrainingReminders, readPrivateNotification } from "./private-notifications.ts";
import { acceptCommunityRules, blockAuthorFromPost, createCommunityComment, createCommunityPost, listCommunityPosts } from "./community.ts";
import { materializeExternalReminderBatch } from "../scripts/external-reminders.mjs";
import { mutateNewsAdmin, newsAdminDetail } from "./news-admin.ts";

async function privateDb() {
  const client = createClient({ url: "file::memory:" });
  for (const migration of ["0001_auth_identity.sql", "0002_private_account_data.sql", "0003_private_news_editorial.sql"]) {
    await client.executeMultiple(await readFile(new URL(`../turso/private-migrations/${migration}`, import.meta.url), "utf8"));
  }
  return { client, db: createPrivateD1Adapter(client) };
}

test("adaptador privado soporta lecturas, escrituras y aislamiento por usuario sin D1", async () => {
  const { client, db } = await privateDb();
  await db.batch([
    db.prepare(`INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)`)
      .bind("user-a", "A", "a@example.invalid", 1, "2026-12-04", "2026-12-04"),
    db.prepare(`INSERT INTO "user" (id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,?,?,?)`)
      .bind("user-b", "B", "b@example.invalid", 1, "2026-12-04", "2026-12-04"),
    db.prepare("INSERT INTO profiles(user_id,name,area) VALUES (?,?,?)").bind("user-a", "Docente A", "Inicial"),
    db.prepare("INSERT INTO profiles(user_id,name,area) VALUES (?,?,?)").bind("user-b", "Docente B", "Primaria"),
    db.prepare("INSERT INTO saved_publications(user_id,publication_id,followed) VALUES (?,?,1)").bind("user-a", "pub-stable-1"),
    db.prepare("INSERT INTO saved_publications(user_id,publication_id,followed) VALUES (?,?,1)").bind("user-b", "pub-stable-2"),
    db.prepare("INSERT INTO community_posts(id,author_user_id,body) VALUES (?,?,?)").bind("post-a", "user-a", "sintético"),
  ]);
  const profile = await db.prepare("SELECT name,area FROM profiles WHERE user_id=?").bind("user-a").first<{ name: string; area: string }>();
  assert.deepEqual(profile, { name: "Docente A", area: "Inicial" });
  const saved = await db.prepare("SELECT publication_id FROM saved_publications WHERE user_id=?").bind("user-a").all<{ publication_id: string }>();
  assert.deepEqual(saved.results, [{ publication_id: "pub-stable-1" }]);
  assert.deepEqual(await db.prepare("SELECT publication_id FROM saved_publications WHERE user_id=?").bind("user-b").raw<[string]>(), [["pub-stable-2"]]);
  assert.equal((await db.prepare("SELECT COUNT(*) count FROM sqlite_master WHERE type='table' AND name='publications'").bind().first<{ count: number }>())?.count, 0);
  const written = await db.prepare("UPDATE profiles SET area=? WHERE user_id=?").bind("Secundaria", "user-a").run();
  assert.equal(written.meta.changes, 1);
  await client.close();
});

test("una escritura inválida en batch revierte todas las escrituras anteriores", async () => {
  const { client, db } = await privateDb();
  await db.prepare(`INSERT INTO "user" (id,name,email,createdAt,updatedAt) VALUES (?,?,?,?,?)`)
    .bind("user-a", "A", "a@example.invalid", "now", "now").run();
  await assert.rejects(db.batch([
    db.prepare("INSERT INTO profiles(user_id,name) VALUES (?,?)").bind("user-a", "changed"),
    db.prepare("INSERT INTO community_posts(id,author_user_id,body) VALUES (?,?,?)").bind("post-bad", "missing-user", "will rollback"),
  ]));
  assert.equal((await db.prepare("SELECT COUNT(*) count FROM profiles").bind().first<{ count: number }>())?.count, 0);
  await client.close();
});

test("notificaciones privadas se hidratan desde el catálogo separado y conservan el aislamiento", async () => {
  const { client, db } = await privateDb();
  const publicClient = createClient({ url: "file::memory:" });
  const publicDb = createPrivateD1Adapter(publicClient);
  await publicClient.execute("CREATE TABLE publications(id TEXT PRIMARY KEY,title TEXT,kind TEXT)");
  await publicClient.execute({ sql: "INSERT INTO publications VALUES(?,?,?)", args: ["pub-1", "Aviso público sintético", "vacante"] });
  await db.prepare(`INSERT INTO "user" (id,name,email,createdAt,updatedAt) VALUES (?,?,?,?,?)`)
    .bind("owner", "Owner", "owner@example.invalid", "now", "now").run();
  await db.prepare("INSERT INTO notifications(user_id,publication_id,type) VALUES (?,?,?)")
    .bind("owner", "pub-1", "NUEVA_PUBLICACION").run();
  await db.prepare("INSERT INTO notifications(user_id,publication_id,type) VALUES (?,?,?)")
    .bind("other", "pub-1", "NUEVA_PUBLICACION").run();
  const notifications = await privateNotifications(db, "owner", publicDb);
  assert.equal(notifications.results.length, 1);
  assert.equal((notifications.results[0] as { title: string }).title, "Aviso público sintético");
  await readPrivateNotification(db, "owner", Number((notifications.results[0] as { id: number }).id));
  assert.equal((await db.prepare("SELECT read FROM notifications WHERE user_id=?").bind("owner").first<{ read: number }>())?.read, 1);
  assert.equal((await db.prepare("SELECT read FROM notifications WHERE user_id=?").bind("other").first<{ read: number }>())?.read, 0);
  await client.close();
  await publicClient.close();
});

test("la materialización de avisos privados consulta capacitaciones en el catálogo separado", async () => {
  const { client, db } = await privateDb();
  const publicClient = createClient({ url: "file::memory:" });
  const publicDb = createPrivateD1Adapter(publicClient);
  await publicClient.execute(`CREATE TABLE publications(id TEXT,kind TEXT,title TEXT,summary TEXT,level TEXT,area TEXT,junta TEXT,
    location TEXT,shift TEXT,character TEXT,circuit TEXT,source_circuit_raw TEXT,starts_at TEXT,ends_at TEXT,status TEXT,
    normalized_status TEXT,metadata TEXT)`);
  await db.prepare(`INSERT INTO "user" (id,name,email,createdAt,updatedAt) VALUES (?,?,?,?,?)`)
    .bind("owner", "Owner", "owner@example.invalid", "now", "now").run();
  await db.prepare("INSERT INTO profiles(user_id,notify_new_trainings) VALUES (?,1)").bind("owner").run();
  const result = await materializeScheduledNotifications(db, new Date("2026-12-04T12:00:00Z"), publicDb);
  assert.deepEqual(result, { considered: 0, rowsWritten: 0 });
  assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='publications'")
    .bind().first<{ count: number }>())?.count, 0);
  await client.close();
  await publicClient.close();
});

test("esquema privado incluye colas personales, permisos y datos de push sin catálogo", async () => {
  const { client, db } = await privateDb();
  await db.prepare(`INSERT INTO "user" (id,name,email,createdAt,updatedAt) VALUES (?,?,?,?,?)`)
    .bind("owner", "Owner", "owner@example.invalid", "now", "now").run();
  await db.prepare("INSERT INTO community_moderators(user_id,role) VALUES (?,?)").bind("owner", "admin").run();
  await db.prepare("INSERT INTO manual_events(id,user_id,title,starts_at) VALUES (?,?,?,?)")
    .bind("event-1", "owner", "Agenda privada", "2026-12-10T12:00:00Z").run();
  await db.prepare("INSERT INTO manual_event_push_queue(user_id,event_id,title,occurrence_at,internal_notice) VALUES (?,?,?,?,1)")
    .bind("owner", "event-1", "Recordatorio privado", "2026-12-10T11:00:00Z").run();
  await db.prepare("INSERT INTO push_preferences(user_id,enabled) VALUES (?,1)").bind("owner").run();
  const admin = await db.prepare("SELECT role FROM community_moderators WHERE user_id=?").bind("owner").first<{ role: string }>();
  const queued = await db.prepare("SELECT internal_notice,internal_read FROM manual_event_push_queue WHERE user_id=?")
    .bind("owner").first<{ internal_notice: number; internal_read: number }>();
  assert.equal(admin?.role, "admin");
  assert.deepEqual(queued, { internal_notice: 1, internal_read: 0 });
  assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='publications'").bind().first<{ count: number }>())?.count, 0);
  await client.close();
});

test("Noticias editoriales quedan privadas y el outbox expone solo publicaciones aprobadas", async () => {
  const { client, db } = await privateDb();
  const adminId = "550e8400-e29b-41d4-a716-446655440000";
  await db.prepare(`INSERT INTO "user" (id,name,email,createdAt,updatedAt) VALUES (?,?,?,?,?)`)
    .bind(adminId, "Admin", "admin@example.invalid", "now", "now").run();
  await db.prepare("INSERT INTO community_moderators(user_id,role) VALUES (?,?)").bind(adminId, "admin").run();
  const draft = await mutateNewsAdmin(db as never, adminId, { action: "create_draft", title: "Noticia privada sintética",
    summary: "Resumen sintético", sourceName: "Fuente", sourceType: "official", url: "https://example.test/news/1" });
  assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM turso_public_catalog_outbox").bind().first<{ count: number }>())?.count, 0);
  let item = (await newsAdminDetail(db as never, draft.id)).item;
  await mutateNewsAdmin(db as never, adminId, { action: "approve", id: draft.id, updatedAt: item.updated_at });
  item = (await newsAdminDetail(db as never, draft.id)).item;
  await mutateNewsAdmin(db as never, adminId, { action: "publish", id: draft.id, updatedAt: item.updated_at });
  const upserts = await db.prepare("SELECT entity_type,operation FROM turso_public_catalog_outbox ORDER BY id").bind()
    .all<{ entity_type: string; operation: string }>();
  assert.deepEqual(upserts.results, [{ entity_type: "news_item", operation: "upsert" }, { entity_type: "news_source", operation: "upsert" }]);
  item = (await newsAdminDetail(db as never, draft.id)).item;
  await mutateNewsAdmin(db as never, adminId, { action: "archive", id: draft.id, updatedAt: item.updated_at });
  const deletes = await db.prepare("SELECT operation FROM turso_public_catalog_outbox WHERE id>2 ORDER BY id").bind()
    .all<{ operation: string }>();
  assert.deepEqual(deletes.results.map(row => row.operation), ["delete", "delete"]);
  assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='publications'")
    .bind().first<{ count: number }>())?.count, 0);
  await client.close();
});

test("el estado de Noticias se proyecta sin candidatos, URLs internas ni mensajes libres", async () => {
  const { client, db } = await privateDb();
  const sources = [{ key: "ministry", status: "OK", articles: 3, latestPublishedAt: "2026-12-04T10:00:00Z", errorType: null }];
  await db.prepare(`INSERT INTO news_sync_status(id,last_attempt_at,last_successful_at,status,sources_json,pending_candidates,updated_at)
    VALUES(1,?,?,'success',?,17,?)`).bind("2026-12-04T10:01:00Z", "2026-12-04T10:01:00Z", JSON.stringify(sources), "2026-12-04T10:01:00Z").run();
  const result = await db.prepare("SELECT entity_type,payload_json FROM turso_public_catalog_outbox").bind()
    .first<{ entity_type: string; payload_json: string }>();
  assert.equal(result?.entity_type, "news_sync_status");
  assert.deepEqual(JSON.parse(result!.payload_json), { id: 1, last_attempt_at: "2026-12-04T10:01:00Z",
    last_successful_at: "2026-12-04T10:01:00Z", status: "success", sources_json: JSON.stringify(sources),
    pending_candidates: 17, updated_at: "2026-12-04T10:01:00Z" });
  await client.close();
});

test("el editor de Noticias combina metadatos públicos separados sin unir ni copiar el catálogo", async () => {
  const { client, db } = await privateDb();
  const publicClient = createClient({ url: "file::memory:" }), publicDb = createPrivateD1Adapter(publicClient);
  const adminId = "550e8400-e29b-41d4-a716-446655440010";
  await db.prepare(`INSERT INTO "user" (id,name,email,createdAt,updatedAt) VALUES (?,?,?,?,?)`)
    .bind(adminId, "Admin", "admin2@example.invalid", "now", "now").run();
  await db.prepare("INSERT INTO community_moderators(user_id,role) VALUES (?,?)").bind(adminId, "admin").run();
  await publicClient.execute(`CREATE TABLE publications(id TEXT PRIMARY KEY,title TEXT,summary TEXT,source TEXT,official_url TEXT,
    source_published_at TEXT,removed_at TEXT,updated_at TEXT)`);
  await publicClient.execute({ sql: "INSERT INTO publications VALUES (?,?,?,?,?,?,?,?)", args: ["pub:synthetic", "Título público",
    "Resumen público", "SIME", "https://sime.educaciontuc.gov.ar/convocatoria/1", null, null, "2026-12-04"] });
  const draft = await mutateNewsAdmin(db as never, adminId, { action: "create_candidate", publicationId: "pub:synthetic" }, publicDb as never);
  const hydrated = await newsAdminDetail(db as never, draft.id, publicDb as never);
  assert.equal(hydrated.item.origin_title, "Título público");
  assert.equal(hydrated.sources[0].publication_id, "pub:synthetic");
  assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type='table' AND name='publications'")
    .bind().first<{ count: number }>())?.count, 0);
  await client.close();
  await publicClient.close();
});

test("comunidad privada conserva roles, aislamiento entre usuarios, interacciones y bloqueos", async () => {
  const { client, db } = await privateDb();
  const a = "550e8400-e29b-41d4-a716-446655440001", b = "550e8400-e29b-41d4-a716-446655440002";
  await db.batch([a, b].map((id, index) => db.prepare(`INSERT INTO "user" (id,name,email,createdAt,updatedAt) VALUES (?,?,?,?,?)`)
    .bind(id, `Docente ${index}`, `docente${index}@example.invalid`, "now", "now")));
  await db.batch([
    db.prepare("INSERT INTO public_profiles(user_id,display_name,avatar_id) VALUES (?,?,?)").bind(a, "Docente A", "avatar_01"),
    db.prepare("INSERT INTO public_profiles(user_id,display_name,avatar_id) VALUES (?,?,?)").bind(b, "Docente B", "avatar_02"),
    db.prepare("INSERT INTO community_moderators(user_id,role) VALUES (?,?)").bind(a, "admin"),
  ]);
  await acceptCommunityRules(db as never, a, true, Date.parse("2026-12-04T12:00:00Z"));
  await acceptCommunityRules(db as never, b, true, Date.parse("2026-12-04T12:00:00Z"));
  const post = await createCommunityPost(db as never, a, "Mensaje sintético", Date.parse("2026-12-04T12:00:00Z"));
  await createCommunityComment(db as never, b, post.id, "Respuesta sintética", Date.parse("2026-12-04T12:01:00Z"));
  const beforeBlock = await listCommunityPosts(db as never, b);
  assert.equal(beforeBlock.length, 1);
  assert.equal(beforeBlock[0].commentCount, 1);
  assert.equal(beforeBlock[0].isMine, false);
  await blockAuthorFromPost(db as never, b, post.id, Date.parse("2026-12-04T12:02:00Z"));
  assert.deepEqual(await listCommunityPosts(db as never, b), []);
  assert.equal((await db.prepare("SELECT role FROM community_moderators WHERE user_id=?").bind(a).first<{ role: string }>())?.role, "admin");
  assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM community_blocks WHERE blocker_user_id=?").bind(b).first<{ count: number }>())?.count, 1);
  await client.close();
});

test("el worker privado confirma recordatorios desde el catálogo público separado", async () => {
  const { client, db } = await privateDb();
  const publicClient = createClient({ url: "file::memory:" }), publicDb = createPrivateD1Adapter(publicClient);
  const now = new Date("2026-12-04T12:00:00Z"), opensAt = "2026-12-05T12:00:00Z";
  await publicClient.execute("CREATE TABLE publications(id TEXT PRIMARY KEY,kind TEXT,normalized_status TEXT,metadata TEXT)");
  await publicClient.execute({ sql: "INSERT INTO publications VALUES(?,?,?,?)", args: ["course:1", "capacitacion", "UPCOMING", JSON.stringify({
    dateStatus: "confirmed", registrationHasTime: true, registrationOpensAt: opensAt,
    registrationClosesAt: "2026-12-06T12:00:00Z", courseEndsAt: "2026-12-20T12:00:00Z", availablePreCapacity: 4,
  })] });
  await db.prepare(`INSERT INTO training_reminders(id,user_id,training_id,publication_id,opens_at,precision,advance_minutes,remind_at)
    VALUES (?,?,?,?,?,?,?,?)`).bind("reminder:1", "owner", "course:1", "course:1", opensAt, "datetime", 0, "2026-12-04T11:00:00Z").run();
  const first = await materializeExternalReminderBatch(db as never, { limit: 1, now, catalogDb: publicDb as never });
  assert.deepEqual(first, { considered: 1, inserted: 1, processed: 1 });
  assert.equal((await db.prepare("SELECT notified FROM training_reminders WHERE id=?").bind("reminder:1").first<{ notified: number }>())?.notified, 1);
  await db.prepare("DELETE FROM notifications").bind().run();
  await db.prepare("UPDATE training_reminders SET notified=0 WHERE id=?").bind("reminder:1").run();
  assert.deepEqual(await queueConfirmedTrainingReminders(db as never, publicDb as never, "owner", now), { considered: 1, queued: 1 });
  await publicClient.execute("UPDATE publications SET normalized_status='CLOSED'");
  await db.prepare("DELETE FROM notifications").bind().run();
  await db.prepare("UPDATE training_reminders SET notified=0 WHERE id=?").bind("reminder:1").run();
  assert.deepEqual(await materializeExternalReminderBatch(db as never, { limit: 1, now, catalogDb: publicDb as never }),
    { considered: 0, inserted: 0, processed: 0 });
  assert.equal((await db.prepare("SELECT notified FROM training_reminders WHERE id=?").bind("reminder:1").first<{ notified: number }>())?.notified, 0);
  await client.close();
  await publicClient.close();
});

test("los errores del cliente se propagan como fallo del almacén y no activan fallback", async () => {
  const client = {
    execute: async () => { throw new Error("SQLITE_IOERR synthetic unavailable"); },
    batch: async () => { throw new Error("SQLITE_IOERR synthetic unavailable"); },
    executeMultiple: async () => { throw new Error("SQLITE_IOERR synthetic unavailable"); },
  } as unknown as Parameters<typeof createPrivateD1Adapter>[0];
  const db = createPrivateD1Adapter(client);
  await assert.rejects(db.prepare("SELECT 1").bind().first(), /SQLITE_IOERR/);
});
